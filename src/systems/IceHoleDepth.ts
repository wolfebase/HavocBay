// clearing: 40
/**
 * S2594 - Ice Hole Depth: catch it at the right depth.
 * A fish depth that will not sit still: four fish oscillate up and down a
 * single ice hole, and a cast only lands when the hook depth matches the
 * fish depth at that instant - ride the swing, do not guess. Pay PAY.petty
 * at the tent for 4 minutes; W/S (or the stick) sets hook depth, hold E
 * casts. 4 fish pays PAY.job, 4 fish with no miss pays PAY.score; a miss
 * costs PAY.petty. Flat plot at (1960, 550), ground y 65.7, open 08:00-16:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1960, CZ = 550, GY = 65.7, NEAR = 300, RUN_TIME = 240;
const HOLE_X = -6, HOLE_Z = 0;                 // local to the group
const TENT_X = -13, TENT_Z = -12;
const HOLE_WX = CX + HOLE_X, HOLE_WZ = CZ + HOLE_Z;
const TENT_WX = CX + TENT_X, TENT_WZ = CZ + TENT_Z;
const DEPTH_M = 4.2;                           // visual depth of the hole
const TOL = 0.13;                              // hook/fish depth match window
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0): void {
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  gg.scale(sx, sy, sz); gg.translate(x, y, z);
  list.push(tint(gg, hex));
}

interface Fish { phase: number; speed: number; caught: boolean; off: number }

export class IceHoleDepth implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private fish!: InstBatch;
  private ring!: InstHandle;
  private hook!: InstHandle;
  private line!: InstHandle;
  private iceMesh: THREE.Mesh | null = null;
  private skinMesh: THREE.Mesh | null = null;
  private iceMat: THREE.MeshStandardMaterial | null = null;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private caught = 0;
  private misses = 0;
  private hookDepth = 0.5;
  private castCd = 0;
  private checkAcc = 0;
  private aligned = false;
  private lastRingCol = -1;
  private fishList: Fish[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HOLE_WX, z: HOLE_WZ, color: '#7adfff', size: 9 };

  constructor(private game: Game) {
    (game as any).iceHoleDepth = this;
    this.group.name = 'ice-hole-depth';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.fishList = [
      { phase: 0.0, speed: 0.85, caught: false, off: -0.45 },
      { phase: 1.7, speed: 1.05, caught: false, off: -0.15 },
      { phase: 3.4, speed: 0.75, caught: false, off: 0.15 },
      { phase: 5.1, speed: 1.2, caught: false, off: 0.45 },
    ];
    this.build();
    this.ring = inst.add('ring', { x: HOLE_WX, y: GY + 0.08, z: HOLE_WZ, scale: 2.1, color: 0x7adfff, owner: this.group });
    this.hook = inst.add('sphere', { x: HOLE_WX, y: GY - 2.1, z: HOLE_WZ, scale: 0.22, color: 0xff8a2a, owner: this.group });
    this.line = inst.add('beam', { x: HOLE_WX, y: GY - 2.1, z: HOLE_WZ, sx: 0.05, sy: 2.1, sz: 0.05, color: 0xffd23f, owner: this.group });
    this.fish = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.38, 0.38), color: 0xffe066 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'icehole', name: 'ICE HOLE', glyph: 'I', bg: '#2a7fa8',
        rows: () => [
          { t: 'Ice Hole Depth', s: this.running ? `${this.caught}/4 fish - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 08:00-16:00 - entry ${PAY.petty} dollars` : 'Closed - opens 08:00', c: '#7adfff' },
          { t: 'Start fishing', s: `4 fish pays ${PAY.job} dollars, no miss pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 16; }
  busy(): boolean { return this.running; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.CylinderGeometry(7, 7.4, 0.25, 26), 0xbfe6f2, HOLE_X, 0.12, HOLE_Z);
    part(parts, new THREE.CylinderGeometry(6.2, 6.2, 0.27, 26), 0xd8f2fa, HOLE_X, 0.14, HOLE_Z);
    part(parts, new THREE.CylinderGeometry(1.6, 1.6, 0.32, 20), 0x0d3a55, HOLE_X, 0.16, HOLE_Z);
    part(parts, new THREE.TorusGeometry(1.7, 0.09, 8, 24), 0xeafaff, HOLE_X, 0.3, HOLE_Z, 1, 1, 1, -Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      part(parts, new THREE.BoxGeometry(0.55, 0.16, 0.14), 0xffffff, HOLE_X + Math.cos(a) * 2.3, 0.3, HOLE_Z + Math.sin(a) * 2.3, 1, 1, 1, 0, -a, 0);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.iceMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.1 }));
      this.iceMesh.castShadow = false; this.iceMesh.receiveShadow = true;
      this.iceMesh.matrixAutoUpdate = false; this.iceMesh.updateMatrix();
      this.group.add(this.iceMesh);
    }
    // See-through ice skin over the dark water so the fish can be watched.
    this.iceMat = mats.unique({ color: 0x9fd8ee, roughness: 0.2, metalness: 0.2, transparent: true, opacity: 0.45 });
    const skin = new THREE.Mesh(new THREE.CircleGeometry(1.55, 24).rotateX(-Math.PI / 2), this.iceMat);
    skin.position.set(HOLE_X, 0.34, HOLE_Z); skin.castShadow = false; skin.receiveShadow = false;
    skin.matrixAutoUpdate = false; skin.updateMatrix();
    this.group.add(skin); this.skinMesh = skin;
    props.add(this.group, 'tent', { x: TENT_X, z: TENT_Z, rotY: 0.5, color: 0x2a7fa8 });
    props.add(this.group, 'stall', { x: -15, z: -9, rotY: 0.3, text: 'ICE HOLE\nDEPTH', color: 0x2a7fa8 });
    props.add(this.group, 'lamp', { x: -11, z: 12 });
    props.add(this.group, 'floodlight', { x: -17, z: 11, rotY: 0.7 });
    props.add(this.group, 'crates', { x: -11, z: -14, rotY: 0.4, color: 0x2a7fa8 });
  }

  private fishDepth(f: Fish, t: number): number { return 0.5 + 0.5 * Math.sin(t * f.speed + f.phase); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('ICE HOLE CLOSED', 'Opens 08:00 - 16:00'); return; }
    if (!charge(this.game, PAY.petty, 'ice hole entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    for (const f of this.fishList) f.caught = false;
    this.running = true; this.timeLeft = RUN_TIME; this.caught = 0; this.misses = 0;
    this.hookDepth = 0.5; this.castCd = 0; this.checkAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-hole-depth', text: 'Catch 4 fish at the right depth' });
    this.game.hud.toast('ICE HOLE DEPTH', 'Match the fish depth, then hold E to cast');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
    for (let i = 0; i < this.fishList.length; i++) this.fish.handles[i].setVisible(true);
  }

  private tryCast() {
    if (!this.running || this.castCd > 0) return;
    this.castCd = 0.8;
    let best = -1, bestDiff = TOL;
    for (let i = 0; i < this.fishList.length; i++) {
      const f = this.fishList[i]; if (f.caught) continue;
      const d = Math.abs(this.fishDepth(f, this.game.time) - this.hookDepth);
      if (d <= bestDiff) { best = i; bestDiff = d; }
    }
    if (best >= 0) {
      this.fishList[best].caught = true; this.caught++;
      this.fish.handles[best].setVisible(false);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HOLE_WX, GY + 1, HOLE_WZ) });
      if (this.caught >= 4) this.finish();
      else this.game.hud.toast(`FISH LANDED ${this.caught}/4`, 'Nice depth match');
    } else {
      this.misses++;
      takeUpTo(this.game, PAY.petty, 'ice hole miss');
      this.game.hud.toast('MISS', `Wrong depth - ${PAY.petty} dollars lost`);
    }
  }

  private finish() {
    const perfect = this.misses === 0;
    const pay = perfect ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'ice hole depth' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ice-hole-depth' });
    this.game.hud.toast(perfect ? 'PERFECT DEPTH' : '4 FISH LANDED', `+${pay} dollars`);
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    // Fish always swim, so the swing is visible from the Show spot.
    for (let i = 0; i < this.fishList.length; i++) {
      const f = this.fishList[i];
      if (!f.caught) {
        _m.compose(_p.set(HOLE_X + f.off, -0.4 - this.fishDepth(f, t) * DEPTH_M, HOLE_Z), _q.identity(), _s.set(1, 1, 1));
        this.fish.setMatrixAt(i, _m);
        this.fish.setColorAt(i, _col.setHex(this.running && Math.abs(this.fishDepth(f, t) - this.hookDepth) <= TOL ? 0x3cdc5a : 0xffe066));
      }
    }
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'ice-hole-depth' });
        this.game.hud.toast('TIME UP', `${this.caught}/4 fish landed`);
        this.stop();
      } else {
        const ax = this.game.input.axis('KeyS', 'KeyW');
        this.hookDepth += ax * d * 0.9;
        if (this.game.input.stickY) this.hookDepth += this.game.input.stickY * d * 0.7;
        this.hookDepth = Math.max(0, Math.min(1, this.hookDepth));
        if (this.castCd > 0) this.castCd -= d;
        this.checkAcc += d;
        if (this.checkAcc >= 0.1) { // 10 Hz depth check, not every frame
          this.checkAcc = 0;
          let any = false;
          for (const f of this.fishList) if (!f.caught && Math.abs(this.fishDepth(f, t) - this.hookDepth) <= TOL) { any = true; break; }
          this.aligned = any;
        }
        const col = this.aligned ? 0x3cdc5a : 0x7adfff;
        if (col !== this.lastRingCol) { this.lastRingCol = col; this.ring.setColor(col); }
        this.setHud(`FISH ${this.caught}/4 - ${Math.round(this.hookDepth * 100)}% deep - ${Math.ceil(this.timeLeft)}s left`);
      }
    }
    // Hook and its line ride the chosen depth, in world space.
    const hy = GY - 0.4 - this.hookDepth * DEPTH_M;
    this.hook.set(HOLE_WX, hy, HOLE_WZ, 0.22);
    this.line.setTRS(HOLE_WX, hy, HOLE_WZ, 0.05, Math.max(0.3, GY - hy), 0.05);
    this.hook.setVisible(true);
    const p = this.game.player.position;
    const pd = (p.x - HOLE_WX) * (p.x - HOLE_WX) + (p.z - HOLE_WZ) * (p.z - HOLE_WZ);
    const pt = (p.x - TENT_WX) * (p.x - TENT_WX) + (p.z - TENT_WZ) * (p.z - TENT_WZ);
    if (!this.running && this.open() && !this.game.player.vehicle && !this.game.dead && pt < 36) {
      (this.game as any).interact?.offer({
        id: 'ice-hole-depth', x: TENT_WX, y: GY + 1, z: TENT_WZ, r: 5, priority: 3,
        label: `Ice Hole Depth - entry ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running && !this.game.player.vehicle && !this.game.dead && pd < 36) {
      (this.game as any).interact?.offer({
        id: 'ice-hole-cast', x: HOLE_WX, y: GY + 1, z: HOLE_WZ, r: 5, priority: 4, hold: 1.0,
        label: this.aligned ? 'Cast - fish at your depth!' : 'Cast - match the fish depth',
        act: () => this.tryCast(),
      });
    }
    if (!this.running) this.setHud('');
    this.game.frameBlips.push(this.blip);
  }

  /** Depth (0 = surface, 1 = bottom) of the first uncaught fish, or -1 when all are landed. */
  private nearestFishDepth(): number {
    for (const f of this.fishList) if (!f.caught) return this.fishDepth(f, this.game.time);
    return -1;
  }

  /** True when the hook is inside the catch window of any uncaught fish right now. */
  private isAligned(): boolean {
    for (const f of this.fishList) if (!f.caught && Math.abs(this.fishDepth(f, this.game.time) - this.hookDepth) <= TOL) return true;
    return false;
  }

  debug() {
    return { active: this.running, visible: this.group.visible, caught: this.caught, misses: this.misses, hookDepth: Math.round(this.hookDepth * 100) / 100, fishDepth: this.nearestFishDepth(), aligned: this.isAligned(), open: this.open(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)) };
  }

  dispose() {
    this.disposed = true; this.running = false; this.setHud('');
    this.game.gfx.scene.remove(this.group);
    if (this.iceMesh) this.iceMesh.geometry.dispose();
    if (this.skinMesh) this.skinMesh.geometry.dispose();
    if (this.iceMat) this.iceMat.dispose();
    try { this.ring.remove(); this.hook.remove(); this.line.remove(); this.fish.dispose(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).iceHoleDepth;
  }
}
