/** Paper Boat Eddies - boat maker at (152, 446), 09:00-17:00, on foot.
 * Workbench of five paper boats, a zinc tub, a flagpole (tub boats + flags on one InstancedMesh).
 * 4 gates: inside a spinning eddy pays double, nudging against the spin costs 10 s. All 4 pay PAY.gig. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
const CX = 152, CZ = 448;
const NEAR = 300;
const DURATION = 180;
const OPEN_H = 9, CLOSE_H = 17;
const PENALTY = 10;
const GATE_R = 4;
const COOLDOWN = 20;
const CANAL_X0 = 138, CANAL_X1 = 152;
const START_X = 145;
const Z_MIN = 418, Z_MAX = 450;
const START_Z = 447;
const GATES: readonly (readonly [number, number])[] = [[145, 440], [148, 433], [142, 426], [145, 420]];
const EDDIES: readonly (readonly [number, number, number, number])[] = [
  [145, 440, 9, 1], [148, 433, 9, -1], [142, 426, 9, 1], [145, 420, 9, -1],
];
const GATE_COLORS = [0xffd23f, 0x3cdc5a, 0x3aa0ff, 0xff5a8a];
const FLAG_COLS = [0xd9705a, 0x5f9a94, 0xdcb878, 0x24384e, 0xf2ece0];
const TUB_X = 152, TUB_Z = 449, TUB_Y = 0.58;
const POLE_X = 151, POLE_Z = 450.5;
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
interface BoatState { x: number; z: number; h: number; spin: number; latX: number; latZ: number; grace: number; inEddy: boolean; eddyDir: number; fought: boolean }
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
export class PaperBoatEddies implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private runGroup = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private eddyRings: InstBatch | null = null;
  private gateHoops: InstBatch | null = null;
  private tubMesh: THREE.InstancedMesh | null = null;
  private tubGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private runT = 0;
  private pollT = 0;
  private cooldown = 0;
  private capsizes = 0;
  private wins = 0;
  private boostT = 0;
  private curX = 0;
  private curZ = -0.6;
  private boat: BoatState = { x: START_X, z: START_Z, h: Math.PI, spin: 0, latX: 0, latZ: 0, grace: 0, inEddy: false, eddyDir: 1, fought: false };
  private rival: BoatState = { x: START_X - 4, z: START_Z, h: Math.PI, spin: 0, latX: 0, latZ: 0, grace: 0, inEddy: false, eddyDir: 1, fought: false };
  private rivalIdx = 0;
  private boatMesh: THREE.Mesh | null = null;
  private rivalMesh: THREE.Mesh | null = null;
  private disposed = false;
  constructor(private game: Game) {
    (game as any).paperBoatEddies = this;
    this.group.name = 'paper-boat-eddies';
    this.dyn.name = 'paper-boat-eddies-dyn';
    this.runGroup.name = 'paper-boat-eddies-run';
    this.runGroup.visible = false;
    this.buildStatic();
    this.buildRunWater();
    this.buildGatePosts();
    this.buildTubInstanced();
    this.boatMesh = this.makeBoat(0xffd23f);
    this.rivalMesh = this.makeBoat(0xc8372a);
    this.boatMesh.visible = false; this.rivalMesh.visible = false;
    this.dyn.add(this.boatMesh, this.rivalMesh);
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    game.gfx.scene.add(this.runGroup);
    this.eddyRings = inst.batch('ring', EDDIES.length, { owner: this.dyn });
    this.eddyRings.visible = false;
    for (let i = 0; i < EDDIES.length; i++) {
      const [x, z, r] = EDDIES[i];
      _m.makeScale(r, r, 1); _m.setPosition(x, 0.06, z);
      this.eddyRings.setMatrixAt(i, _m);
      this.eddyRings.setColorAt(i, _c.setHex(i % 2 ? 0x3aa0ff : 0x3cdc5a));
    }
    this.gateHoops = inst.batch('hoop', GATES.length, { owner: this.dyn, base: new THREE.Matrix4().makeScale(4, 4, 4) });
    for (let i = 0; i < GATES.length; i++) {
      _m.makeTranslation(GATES[i][0], 2.2, GATES[i][1]);
      this.gateHoops.setMatrixAt(i, _m);
      this.gateHoops.setColorAt(i, _c.setHex(GATE_COLORS[i]));
    }
    this.gateHoops.visible = false;
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'paper-boat-eddies', name: 'PAPER EDDIES', glyph: 'P', bg: '#2a7fb8',
        rows: () => [
          { t: 'Paper Boat Eddies', s: this.state === 'active' ? `Gate ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, 4 gates, finish pays ${PAY.gig}`, c: '#ffd23f' },
          { t: 'Launch a run', s: this.state === 'active' ? 'Run live' : `Finish pays ${PAY.gig} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
  }
  busy(): boolean { return this.state === 'active'; }
  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      gate: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      capsizes: this.capsizes,
      wins: this.wins,
      hoursOpen: this.hoursOpen(),
      boatsFeature: !!this.game.feature('Boats'),
      boatX: Math.round(this.boat.x), boatZ: Math.round(this.boat.z),
      inEddy: this.boat.inEddy,
    };
  }
  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, target: THREE.Group = this.group) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    target.add(mesh);
  }
  // One strong shape: workbench (five paper-white boats, biggest 1.6 m),
  // zinc tub with water, flagpole. One material (vertex colours).
  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.1, 0.9, 6.5), 152, 0.45, 440, 0x9a7b58));
    parts.push(part(new THREE.BoxGeometry(1.3, 0.08, 6.7), 152, 0.93, 440, 0xdcb878));
    for (let i = 0; i < 5; i++) {
      const len = 0.6 + i * 0.25, w = 0.2 + i * 0.04, z = 437.1 + i * 1.45;
      parts.push(part(new THREE.BoxGeometry(w, 0.09, len), 152, 1.0, z, 0xf2ece0)); // hull
      parts.push(part(new THREE.BoxGeometry(w * 0.7, 0.1, len * 0.55), 152, 1.1, z - len * 0.1, 0xf2ece0, 0, 0, 0.35)); // folded sail
      parts.push(part(new THREE.BoxGeometry(w * 0.7, 0.1, len * 0.55), 152, 1.1, z - len * 0.1, 0xf2ece0, 0, 0, -0.35));
      parts.push(part(new THREE.BoxGeometry(0.05, 0.16, 0.05), 152, 1.16, z, 0x24384e)); // mast tip
    }
    parts.push(part(new THREE.CylinderGeometry(1.15, 1.0, 0.55, 14), TUB_X, 0.28, TUB_Z, 0x8c9096));
    parts.push(part(new THREE.CylinderGeometry(1.05, 1.05, 0.06, 14), TUB_X, 0.52, TUB_Z, 0x5f9a94));
    parts.push(part(new THREE.CylinderGeometry(1.2, 1.2, 0.08, 14), TUB_X, 0.58, TUB_Z, 0xf2ece0));
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 4.2, 7), POLE_X, 2.1, POLE_Z, 0x8c9096));
    parts.push(part(new THREE.SphereGeometry(0.16, 8, 6), POLE_X, 4.25, POLE_Z, 0xd9705a));
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    // Six PropKit props, all on the pavement west of the road (x <= 154.5).
    props.add(this.group, 'stall', { x: 153.5, z: 434.5, rotY: Math.PI / 2, text: 'PAPER BOATS', color: 0x1f7a6d });
    props.add(this.group, 'sign', { x: 154, z: 438.5, rotY: Math.PI / 2, text: 'PAPER BOATS', color: 0x5f9a94 });
    props.add(this.group, 'lamp', { x: 154.5, z: 452 });
    props.add(this.group, 'desk', { x: 151.5, z: 433.5, rotY: 0.4, text: 'BOATS' });
    props.add(this.group, 'barrels', { x: 153.2, z: 453.5, color: 0xd9705a });
    props.add(this.group, 'cones', { x: 154, z: 441, rotY: Math.PI / 2, color: 0xf0621c });
  }
  // Run-only: canal water sheet and raised banks.
  private buildRunWater() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(14, 0.2, 32), START_X, -0.1, 434, 0x5f9a94));
    parts.push(part(new THREE.BoxGeometry(3, 0.5, 32), CANAL_X0 - 1.5, 0.15, 434, 0x9a7b58));
    parts.push(part(new THREE.BoxGeometry(3, 0.5, 32), CANAL_X1 + 1.5, 0.15, 434, 0x9a7b58));
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }), this.runGroup);
  }
  // Run-only: shown by start(), hidden again by stop()/finish().
  private buildGatePosts() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [gx, gz] of GATES) {
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 7), gx - 4.4, 1.2, gz, 0x39434e));
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 7), gx + 4.4, 1.2, gz, 0x39434e));
      parts.push(part(new THREE.SphereGeometry(0.3, 8, 6), gx - 4.4, 2.5, gz, 0xffd23f));
      parts.push(part(new THREE.SphereGeometry(0.3, 8, 6), gx + 4.4, 2.5, gz, 0xffd23f));
    }
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }), this.runGroup);
  }
  // ONE InstancedMesh (indices 0-1: tub boats, 2-6: signal flags on the
  // string from the pole). Unit paper-boat geometry, tinted per instance;
  // flags use it squashed flat. Same shared vertex-colour material.
  private buildTubInstanced() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.55, 0.16, 1.0), 0, 0, 0, 0xf2ece0));
    parts.push(part(new THREE.BoxGeometry(0.55, 0.16, 0.35), 0, 0, 0.6, 0xf2ece0, 0, Math.PI / 4, 0));
    parts.push(part(new THREE.BoxGeometry(0.4, 0.1, 0.55), 0, 0.17, -0.1, 0xf2ece0, 0, 0, 0.35));
    parts.push(part(new THREE.BoxGeometry(0.4, 0.1, 0.55), 0, 0.17, -0.1, 0xf2ece0, 0, 0, -0.35));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.tubGeo = geo;
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), 7);
    mesh.name = 'paper-boat-tub';
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, _c.setHex(0xd9705a));
    mesh.setColorAt(1, _c.setHex(0x5f9a94));
    for (let i = 0; i < 5; i++) mesh.setColorAt(2 + i, _c.setHex(FLAG_COLS[i]));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.tubMesh = mesh;
    this.group.add(mesh);
  }
  private makeBoat(hex: number): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.1, 0.22, 2.4), 0, 0, 0, hex));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.14, 1.1), 0, 0.2, -0.4, 0xffffff, 0, 0, 0.35));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.14, 1.1), 0, 0.2, -0.4, 0xffffff, 0, 0, -0.35));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return new THREE.Mesh(new THREE.BoxGeometry(1, 0.2, 2), mats.std({ color: hex }));
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false;
    mesh.position.set(this.boat.x, 0.25, this.boat.z);
    return mesh;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private placeBoat(b: BoatState, x: number, z: number) {
    b.x = x; b.z = z; b.h = Math.PI; b.spin = 0; b.latX = 0; b.latZ = 0; b.grace = 3; b.inEddy = false; b.fought = false;
  }
  start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CANAL CLOSED', `Paper boats run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.runT = 0;
    this.pollT = 0; this.capsizes = 0; this.boostT = 0; this.rivalIdx = 0;
    this.placeBoat(this.boat, START_X, START_Z);
    this.placeBoat(this.rival, START_X - 4, START_Z);
    this.runGroup.visible = true;
    this.eddyRings && (this.eddyRings.visible = true);
    this.gateHoops && (this.gateHoops.visible = true);
    if (this.boatMesh) this.boatMesh.visible = true;
    if (this.rivalMesh) this.rivalMesh.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-boat-eddies', text: 'Steer the paper boat through 4 eddies - ride the spin, nudge from the dock' });
    this.game.hud.toast('PAPER BOAT EDDIES', 'Tap the nudge prompts - ride an eddy for double, never fight its spin');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }
  stop() {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.eddyRings && (this.eddyRings.visible = false);
    this.gateHoops && (this.gateHoops.visible = false);
    if (this.boatMesh) this.boatMesh.visible = false;
    if (this.rivalMesh) this.rivalMesh.visible = false;
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.eddyRings && (this.eddyRings.visible = false);
    this.gateHoops && (this.gateHoops.visible = false);
    if (this.boatMesh) this.boatMesh.visible = false;
    if (this.rivalMesh) this.rivalMesh.visible = false;
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper boat eddies complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-boat-eddies' });
      this.game.hud.toast('ALL 4 GATES!', `+${PAY.gig} dollars - you rode the eddies, not the boat`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-boat-eddies' });
      this.game.hud.toast('RUN OVER', why || 'Out of time');
    }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }
  private nudge(dir: number) {
    if (this.state !== 'active') return;
    if (this.boat.inEddy && Math.sign(dir) !== Math.sign(this.boat.eddyDir)) this.boat.fought = true;
    this.boat.h += dir * 0.5;
    this.boat.spin = 0;
    this.boat.grace = Math.max(this.boat.grace, 0.4);
  }
  private boost() {
    if (this.state !== 'active') return;
    this.boostT = 2;
  }
  private sampleCurrent() {
    this.curX = Math.sin(this.runT * 0.45) * 1.3 + Math.sin(this.runT * 0.13 + 1.7) * 0.5;
    this.curZ = -0.6 - Math.sin(this.runT * 0.3) * 0.3;
    for (let i = 0; i < EDDIES.length; i++) {
      const [x, z, r] = EDDIES[i];
      const s = r * (0.92 + Math.sin(this.runT * 1.2 + i * 1.7) * 0.08);
      _m.makeScale(s, s, 1); _m.setPosition(x, 0.06, z);
      this.eddyRings?.setMatrixAt(i, _m);
    }
  }
  private stepBoat(b: BoatState, dt: number, speed: number, steerTo: number | null) {
    b.grace = Math.max(0, b.grace - dt);
    b.spin = 0; b.inEddy = false;
    let fall = 0, spinDir = 1, ox = 0, oz = 0;
    for (const [ex, ez, r, dir] of EDDIES) {
      const dx = b.x - ex, dz = b.z - ez;
      const d = Math.hypot(dx, dz);
      if (d < r && d > 0.01) { fall = 1 - d / r; spinDir = dir; ox = dx / d; oz = dz / d; break; }
    }
    if (fall > 0) {
      b.inEddy = true; b.eddyDir = spinDir;
      b.h += spinDir * 0.75 * fall * dt;
      b.spin = spinDir * 0.75 * fall;
      b.latX += -oz * spinDir * 2.4 * fall;
      b.latZ += ox * spinDir * 2.4 * fall;
    }
    if (steerTo !== null) {
      const off = angDiff(steerTo, b.h);
      b.h += off * Math.min(1, dt * 1.3);
    } else {
      const off = angDiff(Math.PI, b.h);
      b.h += off * Math.min(1, dt * 0.35);
    }
    b.latX *= Math.max(0, 1 - dt * 1.2);
    b.latZ *= Math.max(0, 1 - dt * 1.2);
    const vx = Math.sin(b.h) * speed + this.curX + b.latX;
    const vz = Math.cos(b.h) * speed + this.curZ + b.latZ;
    b.x += vx * dt; b.z += vz * dt;
    if (b.x < CANAL_X0) { b.x = CANAL_X0; b.latX = 0; }
    if (b.x > CANAL_X1) { b.x = CANAL_X1; b.latX = 0; }
    if (b.z < Z_MIN) b.z = Z_MIN;
    if (b.z > Z_MAX) b.z = Z_MAX;
  }
  private syncMesh(mesh: THREE.Mesh | null, b: BoatState, t: number) {
    if (!mesh) return;
    mesh.position.set(b.x, 0.25 + Math.sin(t * 2.1 + b.x) * 0.06, b.z);
    mesh.rotation.set(b.spin * 0.25, b.h, -b.spin * 0.25);
  }
  // Tub boats orbit slowly; signal flags hang on a sagging string off the
  // pole and turn. One InstancedMesh, matrices written only when near.
  private syncTub(t: number) {
    const mesh = this.tubMesh; if (!mesh) return;
    for (let i = 0; i < 2; i++) {
      const a = t * (i ? 0.35 : 0.5) + (i ? 2 : 0);
      _e.set(0, a + Math.PI / 2, 0);
      _q.setFromEuler(_e);
      _m.compose(_p.set(TUB_X + Math.cos(a) * 0.55, TUB_Y, TUB_Z + Math.sin(a) * 0.55), _q, _s.set(0.9, 0.9, 0.9));
      mesh.setMatrixAt(i, _m);
    }
    for (let i = 0; i < 5; i++) {
      const x = POLE_X + 0.4 + i * 0.5, y = 4.05 - Math.sin((i + 0.5) * 0.7) * 0.12;
      _e.set(Math.sin(t * 1.4 + i) * 0.25, t * 0.45 + i * 0.9, Math.cos(t * 1.1 + i) * 0.18);
      _q.setFromEuler(_e);
      _m.compose(_p.set(x, y, POLE_Z), _q, _s.set(0.55, 0.35, 0.04));
      mesh.setMatrixAt(2 + i, _m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  private capsizePlayer() {
    this.capsizes++;
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    const prev = this.idx === 0 ? [START_X, START_Z] as const : GATES[this.idx - 1];
    this.placeBoat(this.boat, prev[0], prev[1]);
    this.game.hud.toast('CAPSIZED!', `Spun past 90 degrees - -${PENALTY} seconds, back to the last gate`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false, 'Capsized out of time');
  }
  // Gate clear: inside a spinning eddy pays double (EDDY RIDE); a gate
  // cleared after nudging against the eddy's spin costs 10 s instead.
  private clearGate() {
    const inEddy = this.boat.inEddy, fought = this.boat.fought;
    this.boat.fought = false;
    let pay = PAY.petty, note = '';
    if (inEddy && fought) {
      pay = PAY.petty;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      note = `against the spin - -${PENALTY} seconds`;
    } else if (inEddy) {
      pay = PAY.petty * 2;
      note = 'EDDY RIDE - double';
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'paper boat gate' });
    this.game.hud.toast(`GATE ${this.idx + 1}/4`, `+${pay} dollars${note ? ` - ${note}` : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.timeLeft <= 0) { this.finish(false, 'Against the spin cost the run'); return; }
    if (this.idx >= GATES.length) this.finish(true);
  }
  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    if (!nearCam && this.state !== 'active') { this.setHud(''); return; }
    if (nearCam) this.syncTub(this.game.time);
    if (this.state !== 'active') {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625) {
        this.setHud(this.hoursOpen()
          ? (this.cooldown > 0 ? `PAPER BOAT EDDIES - next run in ${Math.ceil(this.cooldown)}s` : `PAPER BOAT EDDIES - ride the eddy, finish pays ${PAY.gig} dollars`)
          : `PAPER BOAT EDDIES ${OPEN_H}:00-${CLOSE_H}:00`);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 6) {
          inter.offer({
            id: 'paper-boat-eddies-start', x: CX, y: 1, z: CZ, r: 6, priority: 8,
            label: this.hoursOpen() ? `Launch an eddy run - 4 gates, ${PAY.gig} dollars` : `Paper boats ${OPEN_H}:00-${CLOSE_H}:00`,
            act: () => this.start(),
          });
        }
      } else this.setHud('');
      return;
    }
    if (this.game.player.vehicle) { this.finish(false, 'Stay on foot at the dock'); return; }
    this.timeLeft -= d; this.runT += d;
    if (this.boostT > 0) this.boostT -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    this.pollT -= d;
    if (this.pollT <= 0) { this.pollT = 1; this.sampleCurrent(); }
    const speed = 4.2 + (this.boostT > 0 ? 1.6 : 0);
    this.stepBoat(this.boat, d, speed, null);
    const rivalTarget = this.rivalIdx < GATES.length ? GATES[this.rivalIdx] : GATES[GATES.length - 1];
    this.stepBoat(this.rival, d, 3.6, Math.atan2(rivalTarget[0] - this.rival.x, rivalTarget[1] - this.rival.z));
    if (this.boat.grace <= 0 && Math.abs(angDiff(this.boat.h, Math.PI)) > Math.PI / 2) this.capsizePlayer();
    if (this.state === 'active' && this.rival.grace <= 0 && Math.abs(angDiff(this.rival.h, Math.PI)) > Math.PI / 2) {
      const prev = this.rivalIdx === 0 ? [START_X - 4, START_Z] as const : GATES[this.rivalIdx - 1];
      this.placeBoat(this.rival, prev[0], prev[1]);
    }
    if (this.state === 'active' && this.rivalIdx < GATES.length) {
      const [gx, gz] = GATES[this.rivalIdx];
      if ((this.rival.x - gx) ** 2 + (this.rival.z - gz) ** 2 < GATE_R * GATE_R) this.rivalIdx++;
    }
    const [gx, gz] = GATES[this.idx];
    if ((this.boat.x - gx) ** 2 + (this.boat.z - gz) ** 2 < GATE_R * GATE_R) { this.clearGate(); if (this.state !== 'active') return; }
    this.syncMesh(this.boatMesh, this.boat, this.runT);
    this.syncMesh(this.rivalMesh, this.rival, this.runT);
    this.blip.x = GATES[this.idx][0]; this.blip.z = GATES[this.idx][1];
    this.game.frameBlips.push(this.blip);
    const secs = Math.ceil(this.timeLeft);
    const dev = Math.round((Math.abs(angDiff(this.boat.h, Math.PI)) * 180 / Math.PI));
    this.setHud(`EDDIES ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - heading off ${dev} deg${this.boat.inEddy ? ' - IN EDDY, ride the spin' : ''} - rival ${this.rivalIdx}/4`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      inter.offer({ id: 'paper-boat-eddies-left', x: CX, y: 1, z: CZ, r: 6, priority: 9, label: 'Nudge boat left', act: () => this.nudge(1) });
      inter.offer({ id: 'paper-boat-eddies-right', x: CX, y: 1, z: CZ, r: 6, priority: 9, label: 'Nudge boat right', act: () => this.nudge(-1) });
      inter.offer({ id: 'paper-boat-eddies-boost', x: CX, y: 1, z: CZ, r: 6, priority: 9, label: 'Push boat forward', act: () => this.boost() });
      inter.offer({ id: 'paper-boat-eddies-stop', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: 'End the run', act: () => this.stop() });
    }
  }
  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.gateHoops && (this.gateHoops.visible = false);
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.game.gfx.scene.remove(this.runGroup);
    for (const g of this.geos) g.dispose();
    this.tubGeo?.dispose();
    this.eddyRings?.dispose();
    this.gateHoops?.dispose();
    this.hud?.remove();
    delete (this.game as any).paperBoatEddies;
  }
}
