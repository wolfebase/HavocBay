/**
 * S589 - Quay Crane Operator: lift, swing, set it down.
 * One merged mast + one merged rotating jib at the quay pad (-631, 380), jib
 * pointing west over the water, one
 * InstancedMesh for the six containers. Start a 4-minute shift at the cab:
 * A/D (or arrows) swings the hook around the mast, hold to work 1 s to lift
 * the highlighted container, swing it onto the marked stack and hold to set
 * it down. Six set pays PAY.gig; releasing the grip mid-swing drops the load:
 * it bounces, puffs dust and costs one container. Built over the existing
 * docks only - Docks / DockYard are never touched.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -631, CZ = 380;
const RADIUS = 14;                 // hook orbit around the mast
const SHIFT_TIME = 240, TOTAL = 6, HOLD = 1;
const FREEZE_D = 150, WAKE_D = 120, SAFE_D = 60; // 1 Hz sleep scan: freeze past 150 m, restore inside 120 m, never hide within 60 m
const CON_W = 6, CON_H = 2.6, CON_D = 2.4; // long axis along local z
const COLORS = [0xa8382a, 0x1e5a9a, 0x2f7a4a, 0xd8742a, 0x8a8e92, 0xe8e6e0]; // Docks.ts container colours
const PICK_ANGLES = [-1.15, -0.69, -0.23, 0.23, 0.69, 1.15];
const JIB_H = 16, CABLE_MIN = 4, CABLE_MAX = 13.5;

export class QuayCrane implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private top = new THREE.Group();          // rotating jib / cab / counterweight
  private cable!: THREE.Mesh;
  private hookMesh!: THREE.Mesh;
  private containers!: THREE.InstancedMesh;
  private ring!: InstHandle;
  private dust!: THREE.Points;
  private dustMat!: THREE.PointsMaterial;
  private dustPos!: THREE.BufferAttribute;
  private dustVel: number[] = [];
  private dustLife = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = true;
  private frozen = false;
  private scanAcc = 0;
  private ringShown: boolean | null = null; // null: not yet written, first sync always writes
  private paintMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 });

  private shift = false;
  private shiftT = 0;
  private idx = 0;                 // next pickup, 0..TOTAL
  private set = 0;
  private dropped = 0;
  private carrying = false;
  private gripT = 0;               // how long the grip has been released
  private angle = 0;               // hook angle around the mast
  private cableLen = CABLE_MAX;
  private falling = -1;            // container index in a drop bounce, -1 none
  private fallY = 0;
  private fallVy = 0;
  private fallBounces = 0;
  private fallX = 0;
  private fallZ = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _up = new THREE.Vector3(0, 1, 0);
  private _one = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();
  private _lastHookAngle = NaN;
  private _lastCableLen = NaN;
  private _placeCache = new Float32Array(TOTAL * 4).fill(NaN);
  private _ringX = NaN; private _ringY = NaN; private _ringZ = NaN; private _ringScale = NaN; private _ringColor = -1;
  private _dustOpacity = -1;

  constructor(private game: Game) {
    (game as any).quayCrane = this;
    this.group.name = 'quay-crane';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildTop();
    this.buildContainers();
    this.buildDust();
    const hp = this.hookPos(0);
    this.ring = inst.add('ring', { x: hp.x, y: 0.35, z: hp.z, scale: 4, color: 0xffd23f, owner: this.group, visible: false }); // run only
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.resetContainers();
    game.bus.on('playerDied', () => { if (!this.disposed && this.shift) this.endShift(false); });
  }

  debug() {
    return { active: this.shift, visible: this.visible, shift: this.shift, set: this.set,
      dropped: this.dropped, carrying: this.carrying, next: this.idx,
      angle: +this.angle.toFixed(2), shiftLeft: Math.max(0, Math.ceil(this.shiftT)) };
  }

  busy() { return this.shift; }

  // ---- helpers -----------------------------------------------------------
  private hookPos(angle: number): { x: number; z: number } {
    // Angle 0 points west (-x), over the water; the swing runs either side of it.
    const w = angle - Math.PI / 2;
    return { x: CX + Math.sin(w) * RADIUS, z: CZ + Math.cos(w) * RADIUS };
  }
  private nearAngle(a: number, b: number) { return Math.abs(a - b) < 0.12; }
  private stackSlot(i: number): { x: number; y: number; z: number } {
    // 3 across the tangent (z, west-facing jib) x 2 layers, centred on the angle-0 orbit point
    const p = this.hookPos(0);
    return { x: p.x, y: 0.25 + CON_H / 2 + Math.floor(i / 3) * CON_H, z: p.z + (i % 3 - 1) * 3.4 };
  }
  private place(i: number, x: number, y: number, z: number, yaw = 0) {
    const o = i * 4;
    if (Math.abs(this._placeCache[o] - x) < 0.001 && Math.abs(this._placeCache[o + 1] - y) < 0.001 &&
        Math.abs(this._placeCache[o + 2] - z) < 0.001 && Math.abs(this._placeCache[o + 3] - yaw) < 0.001) return;
    this._placeCache[o] = x; this._placeCache[o + 1] = y; this._placeCache[o + 2] = z; this._placeCache[o + 3] = yaw;
    this._q.setFromAxisAngle(this._up, yaw);
    this._m.compose(this._v.set(x, y, z), this._q, this._one);
    this.containers.setMatrixAt(i, this._m);
    this.containers.instanceMatrix.needsUpdate = true;
  }
  private setRing(x: number, y: number, z: number, scale: number, color: number) {
    if (x === this._ringX && y === this._ringY && z === this._ringZ && scale === this._ringScale && color === this._ringColor) return;
    this._ringX = x; this._ringY = y; this._ringZ = z; this._ringScale = scale; this._ringColor = color;
    this.ring.set(x, y, z, scale); this.ring.setColor(color);
  }
  private resetContainers() {
    for (let i = 0; i < TOTAL; i++) {
      const p = this.hookPos(PICK_ANGLES[i]);
      this.place(i, p.x, 0.25 + CON_H / 2, p.z);
      this.containers.setColorAt(i, this._c.setHex(COLORS[i]));
    }
    if (this.containers.instanceColor) this.containers.instanceColor.needsUpdate = true;
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) });
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // ---- build --------------------------------------------------------------
  private boxParts(list: THREE.BufferGeometry[], w: number, h: number, d: number,
    x: number, y: number, z: number, yaw: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    list.push(g.toNonIndexed());
  }
  private tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = geo.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return geo;
  }
  private merged(list: THREE.BufferGeometry[], name: string, parent: THREE.Object3D) {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.paintMat);
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
    parent.add(mesh);
  }

  private buildStatic() {
    const p: THREE.BufferGeometry[] = [];
    // concrete pad + painted rail lines + a few static crates / barrels
    this.boxParts(p, 20, 0.25, 44, CX - 3, 0.12, CZ, 0, 0x7d7a72); // quay strip only, clear of the stacks at x -619
    for (const s of [-8, 8]) this.boxParts(p, 20, 0.04, 0.35, CX - 3, 0.28, CZ + s, 0, 0x8a7a3a); // faded rail lines
    this.boxParts(p, 1.6, 1.3, 1.6, CX - 8, 0.9, CZ + 12, 0.4, 0x8a6a40);
    this.boxParts(p, 1.6, 1.3, 1.6, CX - 8, 2.15, CZ + 12, 0.2, 0x6a5636);
    this.boxParts(p, 1.1, 1.1, 1.1, CX - 10, 0.8, CZ - 13, 0.7, 0x9a5a2a);
    this.boxParts(p, 0.9, 1.4, 0.9, CX - 11, 0.95, CZ - 12, 0.3, 0x3a5a8a);
    // mast: four legs + cross braces, lattice-style
    for (const [dx, dz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]] as const)
      this.boxParts(p, 0.55, JIB_H, 0.55, CX + dx, JIB_H / 2, CZ + dz, 0, 0xb8622a);
    for (let y = 2.4; y < JIB_H; y += 2.8) {
      this.boxParts(p, 3.3, 0.3, 0.3, CX, y, CZ - 1.4, 0, 0x9a4f1e);
      this.boxParts(p, 3.3, 0.3, 0.3, CX, y, CZ + 1.4, 0, 0x9a4f1e);
      this.boxParts(p, 0.3, 0.3, 3.3, CX - 1.4, y, CZ, 0, 0x9a4f1e);
      this.boxParts(p, 0.3, 0.3, 3.3, CX + 1.4, y, CZ, 0, 0x9a4f1e);
    }
    this.boxParts(p, 4.2, 0.5, 4.2, CX, 0.45, CZ, 0, 0x39424a);      // foot
    this.boxParts(p, 1.1, 1.6, 1.1, CX + 2.8, 1.0, CZ + 2.8, 0.3, 0x2a6ab0); // cab stair box
    // weathering: rust streaks + scuffs, merged into the same static mesh
    for (const [dx, dz, y] of [[-1.4, -1.14, 3.2], [1.14, 1.4, 6.8], [-1.14, 1.4, 10.5], [1.4, -1.14, 13.2]] as const)
      this.boxParts(p, 0.12, 2.6, 0.12, CX + dx, y, CZ + dz, 0, 0x7a3a14);
    this.boxParts(p, 2.6, 0.12, 1.8, CX - 1.2, 0.32, CZ + 4, 0.2, 0x6a5a42); // oil / tide scuff on pad
    this.boxParts(p, 1.4, 0.1, 0.9, CX + 3.4, 0.3, CZ - 5, -0.3, 0x9a8a6a);
    this.merged(p, 'quay-crane-static', this.group);
  }

  private buildTop() {
    // Rotating group: jib along local +z (hook orbit), counter-jib behind.
    this.top.position.set(CX, JIB_H, CZ);
    this.group.add(this.top);
    const p: THREE.BufferGeometry[] = [];
    // jib truss: two chords + diagonals, 18 m out
    for (const dx of [-0.7, 0.7]) {
      this.boxParts(p, 0.35, 0.35, 18, dx, 0.6, 9, 0, 0xb8622a);
      this.boxParts(p, 0.35, 0.35, 18, dx, -0.6, 9, 0, 0xb8622a);
    }
    for (let z = 1; z <= 17; z += 2.6) {
      this.boxParts(p, 1.75, 0.25, 0.25, 0, 0, z, 0, 0x9a4f1e);
      this.boxParts(p, 0.25, 1.45, 0.25, -0.7, 0, z + 1.3, 0.6, 0x9a4f1e);
      this.boxParts(p, 0.25, 1.45, 0.25, 0.7, 0, z + 1.3, -0.6, 0x9a4f1e);
    }
    this.boxParts(p, 1.2, 0.5, 2.2, 0, 1.4, 18, 0, 0x39424a);          // tip
    // counter-jib + counterweight
    this.boxParts(p, 1.6, 1.4, 7, 0, -0.3, -3.5, 0, 0xb8622a);
    this.boxParts(p, 3.4, 2.4, 1.2, 0, -0.8, -6.8, 0, 0x39424a);
    // operator cab
    this.boxParts(p, 2.2, 2.0, 2.2, 0, -1.6, 1.2, 0, 0x2a6ab0);
    this.boxParts(p, 2.0, 0.9, 0.15, 0, -1.2, 2.32, 0, 0x9adfff);       // cab window
    this.boxParts(p, 2.6, 0.3, 2.6, 0, -0.5, 1.2, 0, 0x39424a);
    // weathering on the jib: rust patches + darker chord wear, same merged mesh
    for (const z of [3.5, 8.5, 13.5]) this.boxParts(p, 0.12, 1.0, 2.2, 0.72, 0.6, z, 0, 0x7a3a14);
    this.boxParts(p, 1.6, 0.12, 3.0, 0, 0.72, 6, 0, 0x8a4a1c);
    this.boxParts(p, 1.4, 1.0, 0.12, 0, -0.3, -6.9, 0, 0x2a3138);       // counterweight grime
    this.merged(p, 'quay-crane-jib', this.top);
    // cable + hook: separate, their length changes with the lift
    this.cable = new THREE.Mesh(this.tint(new THREE.BoxGeometry(0.12, 1, 0.12), 0x222222), this.paintMat);
    this.cable.name = 'quay-crane-cable'; this.cable.castShadow = false;
    this.top.add(this.cable);
    this.hookMesh = new THREE.Mesh(this.tint(new THREE.BoxGeometry(0.9, 1.1, 0.9), 0xffd23f), this.paintMat);
    this.hookMesh.name = 'quay-crane-hook'; this.hookMesh.castShadow = false;
    this.top.add(this.hookMesh);
  }

  private buildContainers() {
    // One ribbed geometry for the whole InstancedMesh: shell + vertical ribs + rails.
    // Instance colour tints it, so all six share this one mesh and one material.
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    push(CON_W, CON_H, CON_D, 0, 0, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) push(0.18, CON_H, 0.18, sx * (CON_W / 2 - 0.12), 0, sz * (CON_D / 2 - 0.12));
    for (let i = -2; i <= 2; i++) push(0.16, CON_H, 0.12, i * 1.3, 0, CON_D / 2 + 0.04);
    for (let i = -2; i <= 2; i++) push(0.16, CON_H, 0.12, i * 1.3, 0, -CON_D / 2 - 0.04);
    for (const sy of [-1, 1]) push(CON_W + 0.12, 0.22, CON_D + 0.12, 0, sy * (CON_H / 2 - 0.11), 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.containers = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.55, metalness: 0.35 }), TOTAL);
    this.containers.name = 'quay-crane-containers';
    this.containers.castShadow = false; this.containers.receiveShadow = true;
    this.containers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.containers);
  }

  private buildDust() {
    const N = 42;
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) pos[i * 3 + 1] = -10;
    this.dustPos = new THREE.BufferAttribute(pos, 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.dustPos);
    this.dustMat = new THREE.PointsMaterial({ color: 0xcbbfa8, size: 1.4, transparent: true, opacity: 0, depthWrite: false });
    this.dust = new THREE.Points(geo, this.dustMat);
    this.dust.name = 'quay-crane-dust'; this.dust.frustumCulled = false;
    this.dustVel = new Array(N * 3).fill(0);
    this.group.add(this.dust);
  }

  private puff(x: number, y: number, z: number) {
    const N = this.dustVel.length / 3;
    for (let i = 0; i < N; i++) {
      this.dustPos.setXYZ(i, x + (Math.random() - 0.5) * 4, y + Math.random() * 0.5, z + (Math.random() - 0.5) * 4);
      this.dustVel[i * 3] = (Math.random() - 0.5) * 5;
      this.dustVel[i * 3 + 1] = 1.2 + Math.random() * 2.2;
      this.dustVel[i * 3 + 2] = (Math.random() - 0.5) * 5;
    }
    this.dustPos.needsUpdate = true;
    this.dustLife = 1;
    this.play('/assets/audio/kenney-impact-sounds/impactWood_medium_001.ogg', 0.4);
  }

  // ---- shift flow ---------------------------------------------------------
  private startShift() {
    this.shift = true; this.shiftT = SHIFT_TIME; this.idx = 0; this.set = 0;
    this.dropped = 0; this.carrying = false; this.falling = -1; this.gripT = 0;
    this.angle = PICK_ANGLES[0]; this.cableLen = CABLE_MAX;
    this.resetContainers();
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-crane', text: 'Lift 6 containers onto the stack' });
    this.game.hud.toast('CRANE SHIFT', `6 containers · ${Math.round(SHIFT_TIME / 60)} minutes · ${PAY.gig} dollars if all 6 land`, 4);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private endShift(success: boolean) {
    const was = this.shift;
    this.shift = false; this.carrying = false; this.falling = -1;
    this.setHud('');
    if (!was) return;
    if (this.set >= TOTAL) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'quay crane shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'quay-crane' });
      this.game.hud.toast('SHIFT COMPLETE', `All 6 set - +${PAY.gig} dollars`, 5);
    } else if (this.set > 0) {
      const pay = this.set * 40;
      this.game.bus.emit('cash', { amount: pay, reason: 'quay crane partial shift' });
      this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'quay-crane' });
      this.game.hud.toast('SHIFT OVER', `${this.set} / ${TOTAL} set - +${pay} dollars`, 4);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quay-crane' });
      this.game.hud.toast('SHIFT OVER', 'No containers landed on the stack', 4);
    }
    this.resetContainers();
  }

  private lift() {
    if (this.idx >= TOTAL || this.carrying) return;
    this.carrying = true; this.gripT = -1.2; // grace to re-grip before the drop rule bites
    this.cableLen = CABLE_MIN;
    this.game.hud.toast('LIFTED', `Container ${this.idx + 1} aboard - swing it to the green stack`, 2);
    this.play('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.5);
  }

  private setDown() {
    if (!this.carrying || this.idx >= TOTAL) return;
    const slot = this.stackSlot(this.set);
    this.place(this.idx, slot.x, slot.y, slot.z);
    this.containers.setColorAt(this.idx, this._c.setHex(0x2f7a4a));
    if (this.containers.instanceColor) this.containers.instanceColor.needsUpdate = true;
    this.set++; this.idx++; this.carrying = false;
    this.game.hud.toast('SET DOWN', `${this.set} / ${TOTAL} on the stack`, 2);
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
    if (this.set >= TOTAL) this.endShift(true);
  }

  private drop() {
    if (!this.carrying || this.idx >= TOTAL) return;
    this.carrying = false;
    const p = this.hookPos(this.angle);
    this.fallX = p.x; this.fallZ = p.z;
    this.falling = this.idx; this.fallY = JIB_H - this.cableLen + CON_H / 2; this.fallVy = 0; this.fallBounces = 0;
    this.dropped++;
    this.game.hud.toast('DROPPED', 'Grip slipped - one container lost', 3);
    this.play('/assets/audio/kenney-impact-sounds/impactWood_medium_001.ogg', 0.5);
  }

  private advanceAfterDrop() {
    this.falling = -1; this.idx++;
    if (this.idx >= TOTAL) this.endShift(false);
  }

  // ---- sleep: one 1 Hz scan, visibility written only on change -----------
  private syncRing() {
    const want = !this.frozen && this.shift;
    if (want === this.ringShown) return;
    this.ringShown = want;
    this.ring.setVisible(want);
  }
  private scanSleep() {
    const cam = this.game.gfx.camera.position;
    const camSq = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const within = (x: number, z: number) => (x - CX) ** 2 + (z - CZ) ** 2 < SAFE_D * SAFE_D;
    let safe = camSq < SAFE_D * SAFE_D;
    if (!safe) safe = within(this.game.player.position.x, this.game.player.position.z);
    if (!safe && this.game.player.vehicle?.position) safe = within(this.game.player.vehicle.position.x, this.game.player.vehicle.position.z);
    if (!safe) {
      const ride: any = (this.game as any).flying;
      const root = ride?.mesh ?? ride?.root ?? ride?.model?.group;
      if (root && Number.isFinite(root.position.x) && Number.isFinite(root.position.z)) safe = within(root.position.x, root.position.z);
    }
    let frozen = this.frozen;
    if (safe || this.shift) frozen = false;
    else if (!frozen && camSq > FREEZE_D * FREEZE_D) frozen = true;
    else if (frozen && camSq < WAKE_D * WAKE_D) frozen = false;
    if (frozen !== this.frozen) {
      this.frozen = frozen; this.visible = !frozen;
      this.group.visible = !frozen;
      if (frozen) this.setHud('');
    }
    this.syncRing();
  }

  // ---- per frame ----------------------------------------------------------
  private updateHookVisual() {
    if (Math.abs(this.angle - this._lastHookAngle) > 0.0001) {
      this._lastHookAngle = this.angle;
      this.top.rotation.y = this.angle - Math.PI / 2; // jib local +z points west at angle 0
    }
    if (Math.abs(this.cableLen - this._lastCableLen) > 0.001) {
      this._lastCableLen = this.cableLen;
      // cable hangs from the jib tip (local z = RADIUS), hook at its end
      this.cable.scale.y = this.cableLen;
      this.cable.position.set(0, 0.6 - this.cableLen / 2, RADIUS);
      this.hookMesh.position.set(0, 0.6 - this.cableLen - 0.5, RADIUS);
    }
    if (this.carrying) {
      const p = this.hookPos(this.angle);
      this.place(this.idx, p.x, JIB_H - this.cableLen - 1.1 - CON_H / 2, p.z);
    }
  }

  update(dt: number) {
    const _cam = this.game.gfx.camera.position;
    if (!this.shift && (_cam.x - CX) ** 2 + (_cam.z - CZ) ** 2 > 300 * 300) return; // idle: no work past 300 m, nothing is hidden
    if (this.disposed) return;
    this.scanAcc += dt;
    if (this.scanAcc >= 1) { this.scanAcc = 0; this.scanSleep(); }
    if (this.frozen) return;
    this.syncRing();

    // dust always animates while a puff is alive
    if (this.dustLife > 0) {
      this.dustLife -= dt / 0.9;
      for (let i = 0; i < this.dustVel.length; i += 3) {
        this.dustPos.setXYZ(i / 3, this.dustPos.getX(i / 3) + this.dustVel[i] * dt,
          this.dustPos.getY(i / 3) + this.dustVel[i + 1] * dt, this.dustPos.getZ(i / 3) + this.dustVel[i + 2] * dt);
        this.dustVel[i + 1] -= 2.5 * dt;
      }
      this.dustPos.needsUpdate = true;
      const op = Math.max(0, this.dustLife) * 0.85;
      if (op !== this._dustOpacity) { this._dustOpacity = op; this.dustMat.opacity = op; }
    }

    const p = this.game.player;
    const atCab = !p.vehicle && !this.game.dead &&
      Math.hypot(p.position.x - CX, p.position.z - CZ) < 6;

    if (!this.shift) {
      this.cableLen += (CABLE_MAX - this.cableLen) * Math.min(1, dt * 2);
      this.updateHookVisual();
      if (atCab) (this.game as any).interact?.offer({
        id: 'quay-crane-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Start crane shift - 6 containers · ${PAY.gig} dollars`,
        act: () => this.startShift(),
      });
      this.setHud('QUAY CRANE - start a shift at the mast');
      return;
    }

    this.shiftT -= dt;
    if (this.shiftT <= 0) { this.endShift(false); return; }

    // swing: A/D or arrows (phone stick feeds the same KeyA / KeyD)
    const swing = (this.game.input.down('KeyA') || this.game.input.down('ArrowLeft') ? -1 : 0) +
      (this.game.input.down('KeyD') || this.game.input.down('ArrowRight') ? 1 : 0);
    if (swing !== 0 && this.falling < 0) this.angle += swing * 1.05 * dt;
    this.angle = Math.max(-1.35, Math.min(1.35, this.angle));

    // cable ease: low over pickups / stack, high while travelling
    const want = this.carrying ? CABLE_MIN : CABLE_MAX;
    this.cableLen += (want - this.cableLen) * Math.min(1, dt * 3);

    // falling container: gravity + two bounces, then it is a loss
    if (this.falling >= 0) {
      this.fallVy -= 22 * dt; this.fallY += this.fallVy * dt;
      const ground = 0.25 + CON_H / 2;
      if (this.fallY <= ground) {
        this.fallY = ground;
        if (this.fallBounces < 2 && Math.abs(this.fallVy) > 3) {
          this.fallBounces++; this.fallVy = -this.fallVy * 0.38;
          this.puff(this.fallX, 0.4, this.fallZ);
        } else {
          this.place(this.falling, this.fallX + 3.5, ground, this.fallZ + 1.5, 0.4);
          this.puff(this.fallX + 3.5, 0.4, this.fallZ + 1.5);
          this.advanceAfterDrop();
        }
      }
      if (this.falling >= 0) this.place(this.falling, this.fallX, this.fallY, this.fallZ);
    }

    if (this.falling < 0) {
      if (this.carrying) {
        // grip: releasing E (prompt button on phones) mid-swing drops the load
        const overStack = this.nearAngle(this.angle, 0);
        if (overStack) {
          this.gripT = 0;
          if (atCab) (this.game as any).interact?.offer({
            id: 'quay-crane-set', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: HOLD,
            label: `Hold to set container ${this.set + 1} / ${TOTAL} on the stack`,
            act: () => this.setDown(),
          });
          const sp = this.hookPos(0);
          this.setRing(sp.x, 0.35, sp.z, 4.2, 0x3cdc5a);
        } else if (this.game.input.down('KeyE')) {
          this.gripT = 0;
        } else {
          this.gripT += dt;
          if (this.gripT > 0.35) this.drop();
        }
        this.setHud(`CARRYING ${this.idx + 1}/${TOTAL} · swing to the green stack · set ${this.set} · ${Math.ceil(this.shiftT)}s`);
      } else if (this.idx < TOTAL) {
        const overPick = this.nearAngle(this.angle, PICK_ANGLES[this.idx]);
        const pp = this.hookPos(PICK_ANGLES[this.idx]);
        this.setRing(pp.x, 0.35, pp.z, 4 + Math.sin(this.game.time * 5) * 0.4, 0xffd23f);
        this.blip.x = pp.x; this.blip.z = pp.z; this.game.frameBlips.push(this.blip);
        if (overPick && atCab) (this.game as any).interact?.offer({
          id: 'quay-crane-lift', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: HOLD,
          label: `Hold to lift container ${this.idx + 1} / ${TOTAL}`,
          act: () => this.lift(),
        });
        this.setHud(`SHIFT ${Math.ceil(this.shiftT)}s · swing to the lit container ${this.idx + 1}/${TOTAL} · set ${this.set}`);
      }
    }
    this.updateHookVisual();
  }

  dispose() {
    this.disposed = true;
    this.shift = false;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.dust?.geometry.dispose();
    this.dustMat?.dispose();
    delete (this.game as any).quayCrane;
  }
}
