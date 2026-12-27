/**
 * S203 — The Bayline Seaplane Harbour. Two original flying boats serve the
 * jetty (196, 640), which you reach on foot from the beach at (196, 545), and Puerto Fortuna. Press E at the
 * ticket hut for a 20 dollar scheduled ride (player seated, scripted
 * pier-to-Fortuna loop, fare toast on arrival, E again at the far hut to
 * return); press E at the pilot for a 25 dollar charter: W/S throttle,
 * A/D bank, 5 air gates in 4 minutes, full-bank gate bonus, dropping below
 * 30 m ends the flight unpaid. A second boat keeps looping the bay so the
 * harbour is always alive. Kit is one merged mesh, boats and gates are
 * InstancedMesh, people are one InstancedMesh. 08:00-19:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { QUAY_SEAPLANE } from './FerryStops';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const PIER = { x: 196, z: 640 };
const HUT = { x: 192, z: 640 };
/** The jetty: a ramp from the sand (z 544) to the deck (z 551), a 4 m walkway, and a wide end (z 630-654). Top of the deck: DECK. SeaplaneMail.ts uses the same numbers. */
const DECK = 0.7;
const FORT_HUT = QUAY_SEAPLANE; // on the quay of Puerto Fortuna
const PILOT = { x: 204, z: 650 };
const BOAT = { x: 196, y: -0.05, z: 662 }; // moored across the end of the jetty, floats in the water (sea level -0.6)
const OPEN_FROM = 8, OPEN_TO = 19;
const RIDE_TIME = 360, CHARTER_TIME = 240, RIDE_COST = 20, CHARTER_COST = 25;
const ROUTE = [
  { x: 196, z: 664, y: 1.6 }, { x: 320, z: 780, y: 52 }, { x: 60, z: 1080, y: 68 },
  { x: -260, z: 1480, y: 34 }, { x: -360, z: 1570, y: 6 }, { x: -460, z: 1612, y: 4 }, { x: -550, z: 1645, y: 1.6 }, // under the bridge deck, down in the roads
];
const GATES: { x: number; y: number; z: number }[] = [
  { x: 330, y: 45, z: 770 }, { x: 210, y: 55, z: 960 }, { x: 0, y: 50, z: 1180 },
  { x: -210, y: 55, z: 1440 }, { x: -350, y: 48, z: 1640 },
];
const SHIRTS = [0xf2b705, 0x38a8d8, 0xffffff, 0xff7a1a, 0x3cdc5a, 0xff4d6d, 0x9b7ede];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
}

export class SeaplaneHarbour implements System {
  private root = new THREE.Group();
  readonly group: THREE.Group = this.root;
  /** follow target for the showreel: hero boat (index 0) position */
  readonly position = new THREE.Vector3(BOAT.x, BOAT.y, BOAT.z);
  private boats!: THREE.InstancedMesh;
  private gates!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private mode: 'ride' | 'charter' | null = null;
  private leg = 1; // 1: pier->fortuna, -1: fortuna->pier
  private t = 0; private px = PIER.x; private py = 2; private pz = PIER.z;
  private yaw = 0; private speed = 24; private nextGate = 0; private bonus = 0;
  private hutY = 4; private lastHud = ''; private hudT = 0;
  private personX = new Float32Array(7); private personZ = new Float32Array(7);
  private segLen: number[] = []; private totalLen = 1;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color(); private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).seaplaneHarbour = this;
    try { const y = game.city.heightAt(FORT_HUT.x, FORT_HUT.z); if (Number.isFinite(y)) this.hutY = y; } catch { /* fallback */ }
    for (let i = 1; i < ROUTE.length; i++) this.segLen.push(Math.hypot(ROUTE[i].x - ROUTE[i - 1].x, ROUTE[i].z - ROUTE[i - 1].z));
    this.totalLen = this.segLen.reduce((a, b) => a + b, 0);
    this.buildKit(); this.buildBoats(); this.buildGates(); this.buildPeople();
    this.root.name = 'seaplane-harbour';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8f2ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,14,24,.72);border:2px solid #38a8d8;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
  }

  debug() {
    return { active: this.mode !== null, visible: this.root.visible, flights: this.mode ? 1 : 0, gates: this.nextGate,
      mode: this.mode ?? 'idle', leg: this.leg, alt: Math.round(this.py), timeLeft: this.mode ? Math.max(0, Math.round((this.mode === 'ride' ? RIDE_TIME : CHARTER_TIME) - this.t)) : 0, open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private ground(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ } return 0; }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setPanel(text: string, show: boolean) { if (show && text !== this.lastHud) { this.lastHud = text; this.panel.textContent = text; } this.panel.style.opacity = show ? '1' : '0'; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }

  private routeAt(s: number): { x: number; y: number; z: number; yaw: number } {
    const d = THREE.MathUtils.clamp(s, 0, 1) * this.totalLen;
    let acc = 0;
    for (let i = 0; i < this.segLen.length; i++) {
      if (d <= acc + this.segLen[i] || i === this.segLen.length - 1) {
        const f = THREE.MathUtils.clamp((d - acc) / this.segLen[i], 0, 1);
        const a = ROUTE[i], b = ROUTE[i + 1];
        return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, yaw: Math.atan2(b.x - a.x, b.z - a.z) };
      }
      acc += this.segLen[i];
    }
    const l = ROUTE[ROUTE.length - 1]; return { x: l.x, y: l.y, z: l.z, yaw: 0 };
  }

  private hutKit(parts: THREE.BufferGeometry[], x: number, z: number, y: number, ry: number, sign: number) {
    parts.push(box(8, 3.4, 5, x, y + 1.7, z, 0xded4c0, ry));
    parts.push(box(8.8, 0.25, 5.8, x, y + 3.55, z, 0xb85a2e, ry));
    parts.push(box(2, 2.2, 0.15, x + Math.cos(ry) * -2.6, y + 1.1, z - Math.sin(ry) * 2.6, 0x4a3423, ry));
    parts.push(box(2.6, 1.3, 0.12, x + Math.cos(ry) * 2.2, y + 2, z - Math.sin(ry) * 2.6, 0xa8d8e8, ry));
    parts.push(box(5.4, 0.7, 0.14, x, y + 3.15, z - Math.sin(ry) * 0 - Math.cos(ry) * 2.95, sign, ry));
    parts.push(box(6, 0.9, 0.9, x, y + 0.45, z + Math.cos(ry) * 3.4, 0x8a6a44, ry));
    const alongX = Math.abs(Math.cos(ry)) > 0.5; // footprint halves swap when the hut is turned 90 deg
    this.solid(x, y, z, alongX ? 4 : 2.5, 1.7, alongX ? 2.5 : 4);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // The jetty: ramp, walkway, wide end, piles, rails, fuel drums, mast, beacon.
    const X = PIER.x, TOP = 0.16, plank = (w: number, x: number, z: number, i: number) => parts.push(box(w, TOP, 1.9, x, DECK - TOP / 2, z, i % 2 ? 0x9a7a4e : 0x8f7046));
    for (let z = 552, i = 0; z < 630; z += 2, i++) plank(4, X, z, i);
    for (let z = 631, i = 0; z < 655; z += 2, i++) plank(24, X, z, i);
    this.solid(X, DECK - 0.5, 590.5, 2, 0.25, 39.5); this.solid(X, DECK - 0.5, 642, 12, 0.25, 12);
    const run = 8, rise = DECK + 0.1, tilt = Math.atan2(rise, run), len = Math.hypot(run, rise);
    parts.push(part(new THREE.BoxGeometry(4, 0.2, len), X, DECK - rise / 2 - 0.1, 551 - run / 2, -tilt, 0, 0, 0x8a6a44));
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(2, 0.1, len / 2).setTranslation(X, DECK - rise / 2 - 0.1, 551 - run / 2).setRotation({ x: Math.sin(-tilt / 2), y: 0, z: 0, w: Math.cos(tilt / 2) }).setFriction(0.9));
    for (let z = 554; z < 630; z += 9.5) for (const e of [-1.85, 1.85]) parts.push(cyl(0.15, 0.15, 5.4, X + e, DECK - 1.6, z, 0x6a5232, 7));
    for (const z of [632, 642, 652]) for (const e of [-11.6, -4, 4, 11.6]) parts.push(cyl(0.18, 0.18, 6.4, X + e, DECK - 2.1, z, 0x6a5232, 7));
    for (const e of [-1.85, 1.85]) parts.push(box(0.09, 0.09, 78, X + e, DECK + 0.98, 591, 0xe8e2d4)); // rails on the piles
    for (const e of [-11.8, 11.8]) parts.push(box(0.09, 0.09, 24, X + e, DECK + 1, 642, 0xe8e2d4));
    for (const z of [566, 594, 622]) { parts.push(cyl(0.06, 0.08, 3.4, X + 1.85, DECK + 1.7, z, 0x3a4048, 7)); parts.push(box(0.4, 0.22, 0.4, X + 1.85, DECK + 3.4, z, 0xfff2c0)); }
    for (let i = 0; i < 4; i++) parts.push(cyl(0.45, 0.45, 1.15, X - 10.8, DECK + 0.58, 646 + i * 1.4, i % 2 ? 0xd84a3a : 0x3a7ad8, 10));
    parts.push(cyl(0.12, 0.16, 8, X + 11, DECK + 4, 653, 0x8a8f99, 8)); parts.push(box(1.1, 0.4, 0.3, X + 11, DECK + 8.1, 653, 0xfff2c0));
    parts.push(cyl(0.3, 0.3, 1.1, PILOT.x + 1, DECK + 0.55, PILOT.z + 1, 0xf2b705, 10));
    // a sign on the beach, beside the ramp
    for (const e of [-1.3, 1.3]) parts.push(cyl(0.07, 0.07, 2.6, X + 4.4 + e, 1.2, 543, 0x6a5232, 7));
    parts.push(box(3.4, 1, 0.12, X + 4.4, 2.1, 543, 0x38a8d8)); parts.push(box(1.7, 0.16, 0.14, X + 4.4, 2.2, 543, 0xffffff)); parts.push(box(0.4, 0.6, 0.14, X + 4.5, 2.1, 543, 0xffffff));
    this.hutKit(parts, HUT.x, HUT.z, DECK, 0, 0x38a8d8);
    // Puerto Fortuna: hut on the quay, crates + lamp behind it,
    // a short plank path and a start disc from its front face to the deck edge (all off the lanes).
    for (let i = 0; i < 3; i++) parts.push(box(1.2, 1.2, 1.2, FORT_HUT.x - 6 - i * 1.4, this.hutY + 0.6, FORT_HUT.z + 5, i % 2 ? 0xb85a2e : 0x3a7a5a));
    parts.push(cyl(0.12, 0.16, 7, FORT_HUT.x - 6, this.hutY + 3.5, FORT_HUT.z - 5, 0x8a8f99, 8));
    parts.push(box(1.1, 0.4, 0.3, FORT_HUT.x - 6, this.hutY + 7.1, FORT_HUT.z - 5, 0xfff2c0));
    this.hutKit(parts, FORT_HUT.x, FORT_HUT.z, this.hutY, -Math.PI / 2, 0xff7a1a);
    for (let i = 0; i < 4; i++) parts.push(box(1.4, 0.12, 1.1, FORT_HUT.x + 3.2 + i * 1.5, this.hutY + 0.08, FORT_HUT.z, 0x9a7a4e));
    parts.push(cyl(1.7, 1.7, 0.1, FORT_HUT.x + 3.2, this.hutY + 0.16, FORT_HUT.z, 0xff7a1a, 20));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2, side: THREE.DoubleSide }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'seaplane-kit';
    this.root.add(mesh);
  }

  private boatGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(2.6, 1.1, 9), 0, 0, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.ConeGeometry(1.1, 2.4, 4), 0, 0.1, 5.6, Math.PI / 2, Math.PI / 4, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(1.9, 1.5, 3.2), 0, 1.15, 0.6, 0, 0, 0, 0xd8dde2));
    parts.push(part(new THREE.BoxGeometry(1.7, 0.7, 2.6), 0, 1.6, 0.4, 0, 0, 0, 0x9ad1ff));
    parts.push(part(new THREE.BoxGeometry(11.5, 0.22, 2.4), 0, 1.05, -0.4, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.7, 0.2), 0, 1.3, -4.4, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.2, 1.9, 1.4), 0, 1.6, -4.6, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(1.1, 1.1, 0.3), -1.35, 0.75, 1.6, 0, 0, 0, 0x6a5232));
    parts.push(part(new THREE.BoxGeometry(1.1, 1.1, 0.3), 1.35, 0.75, 1.6, 0, 0, 0, 0x6a5232));
    parts.push(part(new THREE.CylinderGeometry(0.85, 0.85, 0.12, 12), 0, 0.75, 3.1, Math.PI / 2, 0, 0, 0x2b2f36));
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 7.6, 8), -1.55, -0.45, 0, 0, 0, Math.PI / 2, 0x8a5a2e));
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 7.6, 8), 1.55, -0.45, 0, 0, 0, Math.PI / 2, 0x8a5a2e));
    return mergeGeometries(parts, false)!;
  }

  private buildBoats() {
    this.boats = new THREE.InstancedMesh(this.boatGeometry(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.15 }), 2);
    this.boats.name = 'seaplane-boats'; this.boats.frustumCulled = false; this.boats.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.boats.setColorAt(0, this.tmp.setHex(0xff5a3c)); this.boats.setColorAt(1, this.tmp.setHex(0x18b8c8));
    if (this.boats.instanceColor) this.boats.instanceColor.needsUpdate = true;
    this.root.add(this.boats);
  }

  private buildGates() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.TorusGeometry(13, 0.6, 8, 28), 0, 0, 0, 0, 0, 0, 0x38d8ff),
      part(new THREE.OctahedronGeometry(1.7), 0, 0, 0, 0, 0, 0, 0xf2b705),
    ];
    this.gates = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.2, emissive: 0x114455, emissiveIntensity: 0.8 }), GATES.length);
    this.gates.name = 'seaplane-gates'; this.gates.frustumCulled = false; this.gates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < GATES.length; i++) this.refreshGate(i);
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;
    this.gates.visible = false; this.root.add(this.gates);
  }

  private refreshGate(i: number) {
    if (!this.mode) this.gates.setColorAt(i, this.tmp.setHex(0x557788));
    else if (i < this.nextGate) this.gates.setColorAt(i, this.tmp.setHex(0xffe14a));
    else if (i === this.nextGate) this.gates.setColorAt(i, this.tmp.setHex(0xffffff));
    else this.gates.setColorAt(i, this.tmp.setHex(0x557788));
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;
  }

  private buildPeople() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.34, 0.75, 0.34), -0.12, 0.38, 0, 0, 0, 0, 0x2b3a55),
      part(new THREE.BoxGeometry(0.34, 0.75, 0.34), 0.12, 0.38, 0, 0, 0, 0, 0x2b3a55),
      part(new THREE.BoxGeometry(0.62, 0.7, 0.36), 0, 1.1, 0, 0, 0, 0, 0xffffff),
      part(new THREE.BoxGeometry(0.18, 0.6, 0.18), -0.42, 1.1, 0, 0, 0, 0, 0xcccccc),
      part(new THREE.BoxGeometry(0.18, 0.6, 0.18), 0.42, 1.1, 0, 0, 0, 0, 0xcccccc),
      part(new THREE.SphereGeometry(0.19, 8, 6), 0, 1.62, 0, 0, 0, 0, 0xd8b08a),
      part(new THREE.SphereGeometry(0.22, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.68, 0, 0, 0, 0, 0xf2b705),
    ];
    this.people = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8 }), 7);
    this.people.name = 'seaplane-people'; this.people.frustumCulled = false; this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 7; i++) { this.personX[i] = HUT.x - 4 + i * 2; this.personZ[i] = HUT.z + 6.5; this.people.setColorAt(i, this.tmp.setHex(SHIRTS[i])); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.root.add(this.people);
  }

  private place(i: number, x: number, y: number, z: number, yaw: number, roll = 0, pitch = 0) {
    this.euler.set(pitch, yaw, roll); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
    this.boats.setMatrixAt(i, this.mat);
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private startRide(fromFort: boolean) {
    const g = this.game;
    if (!this.isOpen()) { this.toast('SEAPLANE HARBOUR CLOSED', 'Flights run 08:00-19:00'); return; }
    if (g.player.cash < RIDE_COST) { this.toast('NEED 20 DOLLARS', 'A scheduled ride costs 20 dollars'); return; }
    this.pay(-RIDE_COST, 'Seaplane ride');
    this.mode = 'ride'; this.leg = fromFort ? -1 : 1; this.t = 0;
    const r = this.routeAt(fromFort ? 1 : 0);
    this.px = r.x; this.py = r.y; this.pz = r.z; this.yaw = r.yaw;
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    this.toast(fromFort ? 'RETURN FLIGHT' : 'BOUND FOR FORTUNA', 'Sit back - the flying boat is on its way');
  }

  private startCharter() {
    const g = this.game;
    if (!this.isOpen()) { this.toast('SEAPLANE HARBOUR CLOSED', 'Flights run 08:00-19:00'); return; }
    if (g.player.cash < CHARTER_COST) { this.toast('NEED 25 DOLLARS', 'A charter flight costs 25 dollars'); return; }
    this.pay(-CHARTER_COST, 'Seaplane charter');
    this.mode = 'charter'; this.t = 0; this.nextGate = 0; this.bonus = 0; this.speed = 26;
    this.px = PIER.x; this.py = 42; this.pz = 680; this.yaw = Math.atan2(GATES[0].x - this.px, GATES[0].z - this.pz);
    for (let i = 0; i < GATES.length; i++) this.refreshGate(i);
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    this.toast('CHARTER FLIGHT', 'W/S throttle, A/D bank. Hit all 5 gates - stay above 30 m');
  }

  private endFlight() {
    const g = this.game;
    this.mode = null; this.setPanel('', false);
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    for (let i = 0; i < GATES.length; i++) this.refreshGate(i);
  }

  private updateRide(dt: number) {
    const g = this.game;
    if (g.player.vehicle || g.dead || g.player.health <= 0) { this.endFlight(); g.player.teleport(this.tmpV.set(PIER.x, DECK + 0.4, PIER.z + 6)); this.toast('FLIGHT ABORTED', 'Back on solid ground'); return; }
    this.t += dt;
    const s = THREE.MathUtils.clamp(this.t / RIDE_TIME, 0, 1);
    const r = this.routeAt(this.leg === 1 ? s : 1 - s);
    this.px = r.x; this.py = r.y; this.pz = r.z; this.yaw = r.yaw;
    g.player.teleport(this.tmpV.set(this.px, this.py, this.pz));
    g.player.facing = this.yaw;
    if (this.t >= RIDE_TIME) {
      const ax = this.leg === 1 ? FORT_HUT.x + 5.5 : HUT.x; // in front of the Fortuna hut, off the deck
      const az = this.leg === 1 ? FORT_HUT.z : HUT.z + 6;
      this.endFlight();
      g.player.teleport(this.tmpV.set(ax, (this.leg === 1 ? this.ground(ax, az) : DECK) + 0.2, az));
      this.toast('ARRIVED!', this.leg === 1 ? 'Fortuna jetty - fare paid' : 'Pier berth - fare paid');
    }
  }

  private updateCharter(dt: number) {
    const g = this.game;
    if (g.player.vehicle || g.dead || g.player.health <= 0) { this.endFlight(); g.player.teleport(this.tmpV.set(PIER.x, DECK + 0.4, PIER.z + 6)); this.toast('CHARTER ABORTED', 'Back on solid ground'); return; }
    this.t += dt;
    const ax = g.input.axis('KeyA', 'KeyD');
    this.yaw += ax * 1.25 * dt;
    const fullBank = Math.abs(ax) > 0.5;
    this.speed += (g.input.down('KeyW') ? 6 : g.input.down('KeyS') ? -6 : 0) * dt;
    this.speed = THREE.MathUtils.clamp(this.speed, 16, 42);
    const targetAlt = g.input.down('KeyW') ? 58 : g.input.down('KeyS') ? 36 : 46;
    this.py += (targetAlt - this.py) * Math.min(1, 0.5 * dt);
    this.px += Math.sin(this.yaw) * this.speed * dt;
    this.pz += Math.cos(this.yaw) * this.speed * dt;
    const r = Math.hypot(this.px, this.pz);
    if (r > 1900) { this.px *= 1900 / r; this.pz *= 1900 / r; }
    this.py = THREE.MathUtils.clamp(this.py, 14, 95);
    if (this.nextGate < GATES.length) {
      const gt = GATES[this.nextGate];
      if (Math.hypot(this.px - gt.x, this.py - gt.y, this.pz - gt.z) < 15) {
        const wasFull = fullBank;
        this.nextGate++;
        if (wasFull) { this.bonus += 25; this.toast('FULL-BANK GATE!', `Gate ${this.nextGate} of 5 - +25 dollars bonus`); }
        else this.toast('GATE!', `${this.nextGate} of 5`);
        this.refreshGate(this.nextGate - 1);
        if (this.nextGate < GATES.length) this.refreshGate(this.nextGate);
        g.shake = Math.max(g.shake, 0.008);
      }
    }
    if (this.t > 10 && this.py < 30) { this.endFlight(); g.player.teleport(this.tmpV.set(PIER.x, DECK + 0.4, PIER.z + 6)); this.toast('TOO LOW', 'Dropped below 30 m - no payout'); return; }
    if (this.t >= CHARTER_TIME) {
      const pay = this.nextGate >= GATES.length ? 200 + Math.round((1 - this.t / CHARTER_TIME) * 100) + this.bonus : 0;
      this.endFlight(); g.player.teleport(this.tmpV.set(PIER.x, DECK + 0.4, PIER.z + 6));
      if (pay > 0) { this.pay(pay, 'Seaplane charter gates'); this.toast('CHARTER COMPLETE!', `All 5 gates - +${pay} dollars`); }
      else this.toast('CHARTER OVER', `${this.nextGate} of 5 gates - no payout`);
      return;
    }
    g.player.teleport(this.tmpV.set(this.px, this.py, this.pz));
    g.player.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.setPanel(`SEAPLANE  ALT ${Math.round(this.py)} m  SPEED ${Math.round(this.speed)} m/s\nGATE ${Math.min(this.nextGate + 1, 5)}/5  BONUS ${this.bonus}  TIME ${Math.max(0, Math.ceil(CHARTER_TIME - this.t))} s\nA/D bank - W/S throttle`, true);
    }
  }

  private updatePeople(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < 7; i++) {
      let tx: number, tz: number, yaw: number;
      if (i === 6) { tx = PILOT.x; tz = PILOT.z; yaw = Math.atan2(BOAT.x - tx, BOAT.z - tz) + Math.sin(t * 0.4) * 0.3; }
      else {
        tx = HUT.x - 4 + i * 2.2 + Math.sin(t * 0.15 + i * 1.9) * 2.2;
        tz = HUT.z + 6.5 + Math.cos(t * 0.12 + i * 2.3) * 1.6;
        yaw = Math.atan2(Math.cos(t * 0.15 + i * 1.9), -Math.sin(t * 0.12 + i * 2.3));
      }
      const dx = tx - this.personX[i], dz = tz - this.personZ[i], d = Math.hypot(dx, dz);
      if (d > 0.15) { const s = Math.min(d, 1.4 * dt); this.personX[i] += dx / d * s; this.personZ[i] += dz / d * s; }
      this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.personX[i], DECK + Math.abs(Math.sin(t * 6 + i * 1.7)) * 0.04, this.personZ[i]);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const nearPier = Math.hypot(p.x - PIER.x, p.z - PIER.z) < 600;
    const nearFort = Math.hypot(p.x - FORT_HUT.x, p.z - FORT_HUT.z) < 600;
    const visible = nearPier || nearFort || this.mode !== null;
    if (this.root.visible !== visible) this.root.visible = visible;
    if (!visible) { this.setHint(''); return; }
    // Gates hang in the sky during a charter only; the live one pulses.
    this.gates.visible = this.mode === 'charter';
    if (this.gates.visible) for (let i = 0; i < GATES.length; i++) {
      const pulse = this.mode === 'charter' && i === this.nextGate ? 1 + Math.sin(g.time * 4) * 0.08 : 1;
      this.euler.set(0, Math.atan2(GATES[(i + 1) % GATES.length].x - GATES[i].x, GATES[(i + 1) % GATES.length].z - GATES[i].z), 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(GATES[i].x, GATES[i].y, GATES[i].z); this.scl.set(pulse, pulse, pulse);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.gates.setMatrixAt(i, this.mat);
    }
    if (this.gates.visible) this.gates.instanceMatrix.needsUpdate = true;
    if (nearPier && !this.mode) this.updatePeople(dt);
    // Ambient loop boat (index 1) unless chartering; boat 0 rides / bobs at pier.
    if (this.mode === 'charter') {
      this.place(1, this.px, this.py, this.pz, this.yaw, THREE.MathUtils.clamp(-g.input.axis('KeyA', 'KeyD') * 0.25, -0.25, 0.25));
      this.place(0, BOAT.x, BOAT.y + Math.sin(g.time * 1.1) * 0.08, BOAT.z, 1.57, Math.sin(g.time * 0.7) * 0.02);
    } else if (this.mode === 'ride') {
      this.place(0, this.px, this.py, this.pz, this.yaw);
      const r = this.routeAt((g.time * 0.0021 + 0.45) % 1);
      this.place(1, r.x, r.y + Math.sin(g.time * 1.3) * 0.3, r.z, r.yaw);
    } else {
      this.place(0, BOAT.x, BOAT.y + Math.sin(g.time * 1.1) * 0.08, BOAT.z, 1.57 + Math.sin(g.time * 0.1) * 0.03, Math.sin(g.time * 0.7) * 0.02);
      const r = this.routeAt((g.time * 0.0021 + 0.45) % 1);
      this.place(1, r.x, r.y + Math.sin(g.time * 1.3 + 2) * 0.3, r.z, r.yaw);
    }
    this.boats.instanceMatrix.needsUpdate = true;
    this.position.set(this.px, this.py, this.pz);
    if (this.mode === 'ride') this.updateRide(dt);
    else if (this.mode === 'charter') { this.updateCharter(dt); if (this.mode) g.frameBlips.push({ x: GATES[Math.min(this.nextGate, GATES.length - 1)].x, z: GATES[Math.min(this.nextGate, GATES.length - 1)].z, color: '#38d8ff', size: 1.6 }); }
    if (this.mode) return;
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dHut = Math.hypot(p.x - HUT.x, p.z - HUT.z);
    const dFort = Math.hypot(p.x - FORT_HUT.x, p.z - FORT_HUT.z);
    const dPilot = Math.hypot(p.x - PILOT.x, p.z - PILOT.z);
    if (dHut < 4.3) {
      this.setHint(this.isOpen() ? 'E - Scheduled ride to Fortuna (20 dollars)' : 'SEAPLANE HARBOUR CLOSED (08:00-19:00)');
      if (this.isOpen() && g.input.pressed('KeyE')) this.startRide(false);
    } else if (dFort < 3.5) {
      this.setHint(this.isOpen() ? 'E - Return ride to the pier (20 dollars)' : 'SEAPLANE HARBOUR CLOSED (08:00-19:00)');
      if (this.isOpen() && g.input.pressed('KeyE')) this.startRide(true);
    } else if (dPilot < 3.5) {
      this.setHint(this.isOpen() ? 'E - Charter flight (25 dollars, 5 gates)' : 'PILOT OFF DUTY (08:00-19:00)');
      if (this.isOpen() && g.input.pressed('KeyE')) this.startCharter();
    } else this.setHint('');
    if (nearPier && !nearFort) g.frameBlips.push({ x: HUT.x, z: HUT.z, color: '#38a8d8', size: 1.4 });
    if (nearFort && !nearPier) g.frameBlips.push({ x: FORT_HUT.x, z: FORT_HUT.z, color: '#ff7a1a', size: 1.4 });
  }
}
