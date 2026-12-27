import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 41, START_Z = 842, FAR_Z = 782, HALF = 15, LEN = START_Z - FAR_Z;
const DURATION = 240, CRATES = 4, ROPE = 7, MAX_DUR = 300;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _col = new THREE.Color();

function clamp(v: number, lo: number, hi: number) { return v < lo ? lo : v > hi ? hi : v; }

export class UndertowTug implements System {
  static anchor = { x: 41, z: 831, r: 140 };
  private group = new THREE.Group();
  private hull = new THREE.Group();
  private crateMesh = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 1.5), mats.std({ color: 0xc98a2e, roughness: 0.8 }));
  private ropeGeo = new THREE.BufferGeometry();
  private rope!: THREE.Line;
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: FAR_Z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = DURATION;
  private delivered = 0;
  private dirty = false;
  private penaltyCd = 0;
  private hx = CX; private hz = START_Z; private yaw = Math.PI; private hvx = 0; private hvz = 0;
  private cx = CX; private cz = START_Z + 8; private cvx = 0; private cvz = 0;
  private ownGeos: THREE.BufferGeometry[] = [];
  private ownMats: THREE.Material[] = [];
  private ringShown = false;
  private runGroup = new THREE.Group();
  private platform = new THREE.Group();
  private platformY = 0.35;

  constructor(private game: Game) {
    (game as any).undertowTug = this;
    this.group.name = 'undertow-tug';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hull.visible = false;
    this.crateMesh.visible = false;
    this.rope.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7deaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private wy(x: number, z: number): number { try { return this.game.city.waterLevel(x, z) ?? -0.6; } catch { return -0.6; } }

  private build() {
    // Swimming platform: 6 x 6 m, rounded corners, white rail with rope, slide, diving board, striped pole.
    const wood: THREE.BufferGeometry[] = [], white: THREE.BufferGeometry[] = [], rope: THREE.BufferGeometry[] = [], stripeA: THREE.BufferGeometry[] = [], stripeB: THREE.BufferGeometry[] = [];
    const put = (list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed(); if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z); list.push(g);
    };
    put(wood, new THREE.BoxGeometry(6, 0.35, 6), 0, 0.18, 0);
    for (const [cx, cz] of [[-3, -3], [3, -3], [3, 3], [-3, 3]] as const) put(wood, new THREE.CylinderGeometry(0.55, 0.55, 0.35, 8), cx, 0.18, cz);
    put(wood, new THREE.BoxGeometry(1.0, 0.12, 3.6), 0, -0.35, 4.1, -0.62); // slide into the water
    put(wood, new THREE.BoxGeometry(0.12, 0.3, 3.6), -0.55, -0.35, 4.1, -0.62);
    put(wood, new THREE.BoxGeometry(0.12, 0.3, 3.6), 0.55, -0.35, 4.1, -0.62);
    put(wood, new THREE.BoxGeometry(0.55, 0.12, 2.6), -3.9, 0.85, 0); // diving board, cantilevered off the west edge
    put(wood, new THREE.BoxGeometry(0.3, 0.7, 0.3), -3.2, 0.55, -0.8);
    put(wood, new THREE.BoxGeometry(0.3, 0.7, 0.3), -3.2, 0.55, 0.8);
    for (let i = 0; i <= 4; i++) { // ladder on the north edge
      put(white, new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6), -2.2 + i * 0.3, -0.2, -3.35);
      if (i < 4) put(white, new THREE.CylinderGeometry(0.04, 0.04, 0.3, 6), -2.05 + i * 0.3, -0.2, -3.35, 0, 0, Math.PI / 2);
    }
    const railY = 1.05;
    for (let i = 0; i <= 4; i++) {
      const t = -3 + i * 1.5;
      put(white, new THREE.CylinderGeometry(0.06, 0.06, railY, 6), t, railY / 2, -3);
      put(white, new THREE.CylinderGeometry(0.06, 0.06, railY, 6), t, railY / 2, 3);
      put(white, new THREE.CylinderGeometry(0.06, 0.06, railY, 6), -3, railY / 2, t);
      put(white, new THREE.CylinderGeometry(0.06, 0.06, railY, 6), 3, railY / 2, t);
    }
    for (let i = 0; i < 4; i++) { // rope between rail posts
      const t = -3 + i * 1.5 + 0.75;
      put(rope, new THREE.CylinderGeometry(0.035, 0.035, 1.5, 6), t, railY - 0.15, -3, 0, 0, Math.PI / 2);
      put(rope, new THREE.CylinderGeometry(0.035, 0.035, 1.5, 6), t, railY - 0.15, 3, 0, 0, Math.PI / 2);
      put(rope, new THREE.CylinderGeometry(0.035, 0.035, 1.5, 6), -3, railY - 0.15, t, Math.PI / 2, 0, 0);
      put(rope, new THREE.CylinderGeometry(0.035, 0.035, 1.5, 6), 3, railY - 0.15, t, Math.PI / 2, 0, 0);
    }
    for (let i = 0; i < 5; i++) put(i % 2 ? stripeB : stripeA, new THREE.CylinderGeometry(0.09, 0.09, 0.6, 8), 2.6, 0.35 + i * 0.6, -2.6); // striped pole
    const mk = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) return;
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; mesh.receiveShadow = true; this.platform.add(mesh);
    };
    mk(wood, mats.look('wood'));
    mk(white, mats.std({ color: 0xf2ece0, roughness: 0.6 }));
    mk(rope, mats.std({ color: 0xb09a6a, roughness: 0.95 }));
    mk(stripeA, mats.std({ color: 0xd9705a, roughness: 0.7 }));
    mk(stripeB, mats.std({ color: 0xf2ece0, roughness: 0.7 }));
    const poleLampGeo = new THREE.SphereGeometry(0.18, 10, 8); this.ownGeos.push(poleLampGeo);
    const poleLamp = new THREE.Mesh(poleLampGeo, mats.basic({ color: 0xffd98a }));
    poleLamp.position.set(2.6, 3.45, -2.6); this.platform.add(poleLamp);
    this.platformY = this.wy(CX, START_Z) + 0.45;
    this.platform.position.set(CX, this.platformY, START_Z);
    this.group.add(this.platform);
    // Run-only dressing (gantry, neon, lights, crates, barrels, lamps, cones): hidden until a tug starts.
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.runGroup, 'gantry', { x: CX, z: 831, text: 'UNDERTOW TUG', color: 0x5f9a94 });
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: 831, text: 'TUG', color: 0x5f9a94 });
    props.add(this.runGroup, 'floodlight', { x: CX - 8, z: 836, rotY: 0.5 });
    props.add(this.runGroup, 'floodlight', { x: CX + 8, z: 836, rotY: -0.5 });
    props.add(this.runGroup, 'crates', { x: CX - 8, z: 848, rotY: 0.2, color: 0xc98a2e });
    props.add(this.runGroup, 'barrels', { x: CX + 8, z: 848, rotY: -0.15, color: 0x2f8f5b });
    props.add(this.runGroup, 'lamp', { x: CX - 7, z: 843 });
    props.add(this.runGroup, 'lamp', { x: CX + 7, z: 843 });
    props.add(this.runGroup, 'cones', { x: CX - HALF - 2, z: START_Z - 18, rotY: Math.PI / 2, color: 0xff5533 });
    props.add(this.runGroup, 'cones', { x: CX + HALF + 2, z: START_Z - 18, rotY: Math.PI / 2, color: 0xff5533 });
    props.add(this.runGroup, 'cones', { x: CX - HALF - 2, z: START_Z - 42, rotY: Math.PI / 2, color: 0xff5533 });
    props.add(this.runGroup, 'cones', { x: CX + HALF + 2, z: START_Z - 42, rotY: Math.PI / 2, color: 0xff5533 });
    const hullGeo = new THREE.BoxGeometry(2.2, 0.9, 4.6);
    const hullMat = mats.std({ color: 0xb03a2e, roughness: 0.6, metalness: 0.3 });
    const hullMesh = new THREE.Mesh(hullGeo, hullMat);
    hullMesh.position.y = 0.55; this.ownGeos.push(hullGeo);
    const bowGeo = new THREE.BoxGeometry(1.4, 0.7, 1.2);
    const bow = new THREE.Mesh(bowGeo, hullMat); bow.position.set(0, 0.5, 2.7); this.ownGeos.push(bowGeo);
    const trimGeo = new THREE.BoxGeometry(2.3, 0.18, 4.7);
    const trim = new THREE.Mesh(trimGeo, mats.basic({ color: 0xffd23f })); trim.position.y = 1.0; this.ownGeos.push(trimGeo);
    const mastGeo = new THREE.CylinderGeometry(0.07, 0.07, 3.2, 6);
    const mast = new THREE.Mesh(mastGeo, mats.std({ color: 0x333333, roughness: 0.5, metalness: 0.7 })); mast.position.y = 2.6; this.ownGeos.push(mastGeo);
    const flagGeo = new THREE.BoxGeometry(1.1, 0.6, 0.05);
    const flagMat = mats.unique({ color: 0x35e0ff, emissive: 0x35e0ff, emissiveIntensity: 0.8 });
    const flag = new THREE.Mesh(flagGeo, flagMat); flag.position.set(0.55, 4.0, 0); this.ownGeos.push(flagGeo); this.ownMats.push(flagMat);
    this.hull.add(hullMesh, bow, trim, mast, flag);
    this.group.add(this.hull);
    this.crateMesh.position.y = 0.7; this.crateMesh.castShadow = false;
    this.ownGeos.push(this.crateMesh.geometry as THREE.BufferGeometry);
    this.group.add(this.crateMesh);
    const rp = new Float32Array(6);
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rope = new THREE.Line(this.ropeGeo, mats.basic({ color: 0xffd23f }));
    this.rope.frustumCulled = false;
    this.group.add(this.rope);
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0x5f9a94 });
    this.rings.visible = false;
    const zs = [START_Z, START_Z - 12, START_Z - 24, START_Z - 36, START_Z - 48, FAR_Z];
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(CX, 0.08, zs[i]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(i === 5 ? 0xffd23f : 0x35e0ff));
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private start() {
    if (this.active || !this.inHours()) return;
    const boats = this.game.feature<any>('Boats');
    let sx = CX, sz = START_Z, syaw = Math.PI;
    const b = boats?.active ?? boats?.boats?.[0];
    const bp = b?.position ?? b?.mesh?.position ?? b?.group?.position;
    if (bp && Math.abs(bp.x - CX) < 30 && Math.abs(bp.z - START_Z) < 40) { sx = clamp(bp.x, CX - 8, CX + 8); sz = clamp(bp.z, START_Z - 6, START_Z + 4); syaw = typeof b.yaw === 'number' ? b.yaw : syaw; }
    this.hx = sx; this.hz = sz; this.yaw = syaw; this.hvx = 0; this.hvz = 0;
    this.cx = sx; this.cz = sz + ROPE + 1; this.cvx = 0; this.cvz = 0;
    this.timeLeft = DURATION; this.delivered = 0; this.dirty = false; this.penaltyCd = 0;
    this.active = true;
    this.hull.visible = true; this.crateMesh.visible = true; this.rope.visible = true;
    this.runGroup.visible = true; this.rings.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'undertow-tug', text: 'Tow 4 crates against the current' });
    this.game.hud.toast('UNDERTOW TUG', 'Aim upstream - the current shoves sideways');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _to.set(CX, 1, START_Z) });
  }

  private stop(success: boolean) {
    if (!this.active) return;
    this.active = false;
    this.hull.visible = false; this.crateMesh.visible = false; this.rope.visible = false;
    this.runGroup.visible = false; this.rings.visible = false;
    this.setHud('');
    if (success) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'undertow-tug' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean undertow crossing' });
      this.game.hud.toast('CLEAN CROSSING', `+${PAY.gig} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'undertow-tug' });
      this.game.hud.toast('TUG ABANDONED', `Crates delivered: ${this.delivered}/${CRATES}`);
    }
  }

  private deliver() {
    this.delivered++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate towed against the current' });
    this.game.hud.toast(`CRATE ${this.delivered}/${CRATES}`, `+${PAY.job} dollars - next crate loaded`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _to.set(CX, 1, FAR_Z) });
    if (this.delivered >= CRATES) { this.stop(!this.dirty); return; }
    this.hx = CX; this.hz = START_Z; this.yaw = Math.PI; this.hvx = 0; this.hvz = 0;
    this.cx = CX; this.cz = START_Z + ROPE + 1; this.cvx = 0; this.cvz = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - 831;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.runGroup.visible = this.active; this.rings.visible = this.active;
    this.platform.position.y = this.platformY + Math.sin(this.game.time * 1.2) * 0.04;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); }
      const prog = clamp((START_Z - this.cz) / LEN, 0, 1);
      this.setHud(`TUG ${this.delivered}/${CRATES}  ${Math.ceil(this.timeLeft)}s  current ${prog < 0.5 ? 'rising' : 'strong'} - aim upstream`);
      this.blip.x = CX; this.blip.z = FAR_Z;
      this.game.frameBlips.push(this.blip);
      this.updateRope();
    } else {
      this.setHud('');
      if (this.inHours() && !this.game.player.vehicle && !this.game.dead && (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - START_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'undertow-tug-start', x: CX, y: 1, z: START_Z, r: 6, priority: 3,
          label: `Start the undertow tug - ${PAY.job} dollars per crate`,
          act: () => this.start(),
        });
      }
      if (this.inHours()) { this.game.frameBlips.push(this.blip); }
    }
  }

  private updateRope() {
    const p = this.ropeGeo.getAttribute('position') as THREE.BufferAttribute;
    const a = p.array as Float32Array;
    a[0] = this.hx; a[1] = 1.1; a[2] = this.hz;
    a[3] = this.cx; a[4] = 1.1; a[5] = this.cz;
    p.needsUpdate = true;
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - 831) ** 2 > 300 * 300) return;
    const d = Math.min(dt, 0.05);
    const steer = this.game.input.axis('KeyA', 'KeyD');
    const thrust = this.game.input.axis('KeyS', 'KeyW');
    const speed = Math.hypot(this.hvx, this.hvz);
    this.yaw += steer * 1.6 * (0.35 + Math.min(1, speed / 4)) * d;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    this.hvx += fx * thrust * 7 * d; this.hvz += fz * thrust * 7 * d;
    const prog = clamp((START_Z - this.hz) / LEN, 0, 1);
    const current = 1.7 + prog * 1.5 + Math.sin(this.game.time * 0.7) * 0.4;
    this.hvx += current * 1.1 * d; this.hvz += 0;
    this.hvx *= Math.exp(-0.35 * d); this.hvz *= Math.exp(-0.35 * d);
    const cap = 7;
    const hs = Math.hypot(this.hvx, this.hvz);
    if (hs > cap) { this.hvx *= cap / hs; this.hvz *= cap / hs; }
    this.hx += this.hvx * d; this.hz += this.hvz * d;
    const tx = this.hx - fx * ROPE, tz = this.hz - fz * ROPE;
    const dx = tx - this.cx, dz = tz - this.cz;
    const dist = Math.hypot(dx, dz);
    const k = dist > 0.01 ? 3.2 : 0;
    this.cvx += dx * k * d + current * 1.25 * d;
    this.cvz += dz * k * d;
    this.cvx *= Math.exp(-0.6 * d); this.cvz *= Math.exp(-0.6 * d);
    this.cx += this.cvx * d; this.cz += this.cvz * d;
    if (Math.abs(this.hx - CX) > HALF && this.penaltyCd <= 0) {
      this.penaltyCd = 3; this.dirty = true; this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DRIFTED OUT', '-10 seconds - aim upstream');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _to.set(this.hx, 1, this.hz) });
    }
    this.penaltyCd = Math.max(0, this.penaltyCd - d);
    if (this.cz <= FAR_Z + 2 && Math.abs(this.cx - CX) <= HALF + 2) this.deliver();
    const bob = Math.sin(this.game.time * 1.4) * 0.06;
    this.hull.position.set(this.hx, 0.15 + bob, this.hz);
    this.hull.rotation.set(Math.sin(this.game.time * 1.1) * 0.03, this.yaw, Math.cos(this.game.time * 1.3) * 0.03);
    this.crateMesh.position.set(this.cx, 0.7 + Math.sin(this.game.time * 1.7 + 1) * 0.05, this.cz);
    this.crateMesh.rotation.y = Math.sin(this.game.time * 0.6) * 0.2;
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, delivered: this.delivered, timeLeft: Math.round(this.timeLeft), hullX: Math.round(this.hx), hullZ: Math.round(this.hz) };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    for (const m of this.ownMats) m.dispose();
    this.ropeGeo.dispose();
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).undertowTug;
  }
}
