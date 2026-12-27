/**
 * S484 — Air shuttle: airport (833, 200) to Fortuna Airstrip (-450, 1982).
 * The real Plane/Planes physics stack is for free flight; this is a
 * scripted landplane shuttle so boarding, fares and the gate course stay
 * deterministic and cheap: 2 planes on one InstancedMesh following a
 * climb/cruise/descend polyline, passengers as 1 InstancedMesh, gates
 * as 1 InstancedMesh, terminals as 1 merged mesh (4 draw calls total).
 * Boarding uses game.interact.offer (offerOrLegacy fallback); charter
 * flight is a simple throttle/heading model on the dwelling plane.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { offerOrLegacy } from './InteractCompat';
import { mats } from '../render/Mats';

const AIRPORT: [number, number] = [818, 200];
const FORTUNA: [number, number] = [-450, 2012];
const FARE = 10, CHARTER_COST = 25, DWELL = 12, SPEED = 34;
const CHARTER_TIME = 300, GATE_R = 7, MIN_ALT = 40;

interface Pt { x: number; y: number; z: number }
interface Plane {
  idx: number; seg: number; dir: 1 | -1; dwellT: number;
  pos: THREE.Vector3; yaw: number; pitch: number;
  mode: 'schedule' | 'charter'; pax: number; phase: number;
  resumeSeg: number; resumeDir: 1 | -1;
}
const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _v = new THREE.Vector3(); const _s = new THREE.Vector3();

function colored(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class AirShuttle implements System {
  private group = new THREE.Group();
  private planes: Plane[] = [];
  private path: Pt[] = [];
  private gates: Pt[] = [];
  private gateHit: boolean[] = [];
  private shuttleMesh!: THREE.InstancedMesh;
  private paxMesh!: THREE.InstancedMesh;
  private gateMesh!: THREE.InstancedMesh;
  private riding: Plane | null = null;
  private rideFrom: number = -1;
  private charter: Plane | null = null;
  private chT = 0; private chThr = 0.6; private chScore = 0; private chBonus = 0;
  private visible = false;

  constructor(private game: Game) {
    (game as any).airShuttle = this;
    this.buildPath();
    this.buildPlanes();
    this.buildKit();
    this.buildGates();
    for (const p of this.planes) this.posePlane(p, 0);
    this.game.gfx.scene.add(this.group);
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch {}
    return 0;
  }

  private buildPath() {
    const ay = this.groundY(AIRPORT[0], AIRPORT[1]);
    const fy = this.groundY(FORTUNA[0], FORTUNA[1]);
    this.path = [
      { x: AIRPORT[0], y: ay + 1.2, z: AIRPORT[1] },
      { x: 760, y: ay + 45, z: 260 },
      { x: 480, y: 130, z: 420 },
      { x: 120, y: 145, z: 800 },
      { x: -180, y: 150, z: 1250 },
      { x: -380, y: 140, z: 1650 },
      { x: -450, y: fy + 45, z: 2000 },
      { x: FORTUNA[0], y: fy + 1.2, z: FORTUNA[1] },
    ];
    // gates at fractions along the polyline, at cruise altitude
    const total = this.pathTotal();
    let acc = 0;
    for (const f of [0.22, 0.38, 0.54, 0.7, 0.86]) {
      const target = total * f;
      let i = 0;
      while (i < this.path.length - 2 && acc + this.segLen(i) < target) { acc += this.segLen(i); i++; }
      const t = this.segLen(i) > 0 ? (target - acc) / this.segLen(i) : 0;
      const a = this.path[i], b = this.path[i + 1];
      this.gates.push({ x: a.x + (b.x - a.x) * t, y: 95, z: a.z + (b.z - a.z) * t });
    }
    this.gateHit = this.gates.map(() => false);
  }
  private segLen(i: number): number { const a = this.path[i], b = this.path[i + 1]; return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z); }
  private pathTotal(): number { let t = 0; for (let i = 0; i < this.path.length - 1; i++) t += this.segLen(i); return t; }

  private planeGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => parts.push(colored(g, hex));
    add(new THREE.CylinderGeometry(1.1, 1.1, 11, 10).rotateX(Math.PI / 2).translate(0, 0, 0), 0xf2f4f6); // fuselage
    add(new THREE.CylinderGeometry(1.15, 0.7, 3.2, 10).rotateX(Math.PI / 2).translate(0, 0, -6.5), 0xe8ecf0); // tail taper
    add(new THREE.BoxGeometry(14, 0.18, 2.6).translate(0, -0.2, 1.2), 0x2fb8c8); // main wing
    add(new THREE.BoxGeometry(5.4, 0.15, 1.6).translate(0, 0.4, -7.4), 0x2fb8c8); // tailplane
    add(new THREE.BoxGeometry(0.15, 2.4, 1.6).translate(0, 1.2, -7.4), 0x2fb8c8); // fin
    add(new THREE.BoxGeometry(2.2, 1.4, 3.4).translate(0, 0.6, 3.6), 0x9ad1ff); // cockpit glazing
    add(new THREE.CylinderGeometry(1.3, 1.3, 0.3, 12).rotateX(Math.PI / 2).translate(0, 0, 5.6), 0x39404a); // prop disc
    add(new THREE.CylinderGeometry(0.45, 0.45, 1.2, 8).rotateX(Math.PI / 2).translate(0, 0, 5.0), 0x39404a); // spinner
    add(new THREE.BoxGeometry(0.35, 1.0, 0.35).translate(-1.1, -1.3, 2.2), 0x39404a);
    add(new THREE.BoxGeometry(0.35, 1.0, 0.35).translate(1.1, -1.3, 2.2), 0x39404a);
    const merged = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
    if (!merged) throw new Error('air shuttle geometry merge failed');
    return merged;
  }

  private buildPlanes() {
    this.shuttleMesh = new THREE.InstancedMesh(this.planeGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.25 }), 2);
    this.shuttleMesh.frustumCulled = false; this.shuttleMesh.name = 'air-shuttle-planes';
    this.group.add(this.shuttleMesh);
    const mk = (seg: number, dir: 1 | -1, phase: number): Plane => ({
      idx: this.planes.length, seg, dir, dwellT: DWELL * 0.6 + phase * 3,
      pos: new THREE.Vector3(), yaw: 0, pitch: 0, mode: 'schedule',
      pax: 2 + ((this.planes.length * 2) % 3), phase, resumeSeg: seg, resumeDir: dir,
    });
    this.planes.push(mk(0, 1, 0));
    this.planes.push(mk(this.path.length - 2, -1, 0.5));
    for (const p of this.planes) p.pos.copy(this.path[p.seg]);
    // passenger impostors: capsule-ish boxes, one per seat (4 per plane)
    const paxGeo = new THREE.CapsuleGeometry(0.32, 0.7, 2, 6).translate(0, 0.55, 0);
    this.paxMesh = new THREE.InstancedMesh(paxGeo, mats.std({ roughness: 0.8 }), 8);
    this.paxMesh.frustumCulled = false; this.paxMesh.name = 'air-shuttle-passengers';
    this.group.add(this.paxMesh);
    const c = new THREE.Color();
    for (let i = 0; i < 8; i++) this.paxMesh.setColorAt(i, c.setHSL((i * 0.13) % 1, 0.65, 0.55));
    if (this.paxMesh.instanceColor) this.paxMesh.instanceColor.needsUpdate = true;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      parts.push(colored(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex));
    };
    for (const [tx, tz, yaw] of [[AIRPORT[0], AIRPORT[1], 0], [FORTUNA[0], FORTUNA[1], 0]] as [number, number, number][]) {
      const gy = this.groundY(tx, tz);
      box(16, 3.2, 4, tx, gy + 1.6, tz + 12, 0x3a4a5a); // shelter / sign board
      box(16.4, 0.4, 4.4, tx, gy + 3.4, tz + 12, 0xffd45a); // sign trim
      box(0.4, 3.6, 0.4, tx - 7, gy + 1.8, tz + 12, 0x39404a);
      box(0.4, 3.6, 0.4, tx + 7, gy + 1.8, tz + 12, 0x39404a);
      for (const s of [-1, 1]) for (let k = -2; k <= 2; k++) {
        box(0.3, 0.3, 0.3, tx + s * 8, gy + 2.6, tz + k * 4, 0xffe9a0); // lamp heads
        box(0.25, 2.6, 0.25, tx + s * 8, gy + 1.3, tz + k * 4, 0x39404a);
      }
      for (let k = -3; k <= 3; k++) box(0.45, 0.45, 0.45, tx + k * 3, gy + 0.3, tz + 6, 0xd8262c); // cones
    }
    const merged = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'air-shuttle-terminals'; mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  private buildGates() {
    const geo = new THREE.TorusGeometry(6, 0.35, 6, 20);
    this.gateMesh = new THREE.InstancedMesh(geo, mats.basic({ color: 0xffd45a, transparent: true, opacity: 0.85 }), this.gates.length);
    this.gateMesh.frustumCulled = false; this.gateMesh.name = 'air-shuttle-gates';
    this.group.add(this.gateMesh);
    this.poseGates(0);
  }

  private poseGates(scale: number) {
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      const a = this.path[Math.max(0, Math.min(this.path.length - 2, i))];
      const b = this.path[Math.min(this.path.length - 1, i + 1)];
      _e.set(0, Math.atan2(b.x - a.x, b.z - a.z), 0); _q.setFromEuler(_e);
      _m.compose(_v.set(g.x, g.y, g.z), _q, _s.setScalar(scale * (this.gateHit[i] ? 0.2 : 1)));
      this.gateMesh.setMatrixAt(i, _m);
    }
    this.gateMesh.instanceMatrix.needsUpdate = true;
  }

  private posePlane(p: Plane, t: number) {
    _e.set(-p.pitch, p.yaw, 0); _q.setFromEuler(_e);
    _m.compose(p.pos, _q, _s.set(1, 1, 1));
    this.shuttleMesh.setMatrixAt(p.idx, _m);
    // passengers ride inside the fuselage
    for (let k = 0; k < 4; k++) {
      const on = k < p.pax && (p.mode === 'schedule' || this.charter === p);
      const lx = k % 2 === 0 ? -0.55 : 0.55, lz = 1.4 - Math.floor(k / 2) * 1.7;
      const wx = p.pos.x + Math.sin(p.yaw) * lz + Math.cos(p.yaw) * lx;
      const wz = p.pos.z + Math.cos(p.yaw) * lz - Math.sin(p.yaw) * lx;
      const bob = on ? Math.sin(t * 2.2 + p.phase * 6 + k) * 0.03 : 0;
      _e.set(0, p.yaw, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(wx, p.pos.y + 0.35 + bob, wz), _q, _s.setScalar(on ? 1 : 0.001));
      this.paxMesh.setMatrixAt(p.idx * 4 + k, _m);
    }
    this.shuttleMesh.instanceMatrix.needsUpdate = true;
    this.paxMesh.instanceMatrix.needsUpdate = true;
  }

  private moveAlong(p: Plane, dist: number) {
    let d = dist;
    while (d > 0) {
      const len = this.segLen(p.seg);
      if (d < len) {
        const a = this.path[p.seg], b = this.path[p.seg + p.dir];
        const t = d / len;
        p.pos.lerpVectors(a, b, t);
        p.yaw = Math.atan2(b.x - a.x, b.z - a.z);
        p.pitch = Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z));
        return;
      }
      p.pos.copy(this.path[p.seg + p.dir]);
      d -= len;
      if (p.seg + p.dir === this.path.length - 1 || p.seg + p.dir === 0) {
        p.seg += p.dir;
        p.dir = p.dir === 1 ? -1 : 1;
        p.dwellT = DWELL;
        if (this.riding === p && p.seg !== this.rideFrom) this.arrive(p);
        return;
      }
      p.seg += p.dir;
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 20; }

  private updatePlane(p: Plane, dt: number) {
    if (p.mode === 'charter') return;
    if (!this.inHours()) { p.pos.copy(this.path[p.seg]); p.yaw = p.dir === 1 ? Math.PI / 2 : -Math.PI / 2; p.pitch = 0; return; }
    if (p.dwellT > 0) {
      p.dwellT -= dt;
      if (p.dwellT <= 0 && this.riding === p) this.game.bus.emit('toast', { big: 'TAKE OFF', small: p.dir === 1 ? 'Bound for Fortuna' : 'Bound for the airport' });
      return;
    }
    this.moveAlong(p, SPEED * dt);
  }

  private arrive(p: Plane) {
    this.riding = null;
    const pad = p.dir === 1 ? this.path[0] : this.path[this.path.length - 1];
    const dest = pad === this.path[0] ? 'the airport' : 'Fortuna Airstrip';
    this.game.bus.emit('toast', { big: 'ARRIVED', small: `Docked at ${dest} - step off` });
    const g = this.game;
    g.player.frozen = false;
    g.player.teleport(new THREE.Vector3(p.pos.x + 6, this.groundY(p.pos.x + 6, p.pos.z) + 0.2, p.pos.z));
  }

  private board(p: Plane, padIdx: number) {
    const g = this.game;
    if (g.player.cash < FARE) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Shuttle fare is ${FARE} dollars` }); return; }
    g.bus.emit('cash', { amount: -FARE, reason: 'air shuttle fare' });
    this.riding = p; this.rideFrom = padIdx; p.pax = Math.min(4, p.pax + 1);
    g.player.frozen = true;
    g.bus.emit('toast', { big: 'ALL ABOARD', small: p.dir === 1 ? 'Bound for Fortuna' : 'Bound for the airport' });
  }

  private startCharter(p: Plane) {
    const g = this.game;
    if (g.player.cash < CHARTER_COST) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Charter is ${CHARTER_COST} dollars` }); return; }
    g.bus.emit('cash', { amount: -CHARTER_COST, reason: 'air shuttle charter' });
    p.mode = 'charter'; p.resumeSeg = p.seg; p.resumeDir = p.dir;
    this.charter = p; this.chT = CHARTER_TIME; this.chThr = 0.6; this.chScore = 0; this.chBonus = 0;
    this.gateHit = this.gates.map(() => false);
    this.poseGates(1);
    g.player.frozen = true;
    g.bus.emit('toast', { big: 'CHARTER STARTED', small: 'W/S throttle, A/D turn - fly all 5 gold gates. Stay above 40 m.' });
  }

  private endCharter(ok: boolean, reason: string) {
    const p = this.charter; if (!p) return;
    this.charter = null;
    const g = this.game;
    g.player.frozen = false;
    p.mode = 'schedule'; p.seg = p.resumeSeg; p.dir = p.resumeDir; p.dwellT = 5;
    p.pos.copy(this.path[p.seg]);
    this.poseGates(0);
    g.player.teleport(new THREE.Vector3(p.pos.x + 6, this.groundY(p.pos.x + 6, p.pos.z) + 0.2, p.pos.z));
    if (ok) {
      const pay = Math.min(450, 200 + Math.round(this.chT) * 2 + this.chBonus);
      g.bus.emit('cash', { amount: pay, reason: 'air shuttle gate course' });
      g.bus.emit('toast', { big: 'COURSE COMPLETE', small: `+${pay} dollars - ${this.chScore}/5 gates` });
    } else {
      g.bus.emit('toast', { big: 'CHARTER OVER', small: reason });
    }
  }

  private updateCharter(dt: number) {
    const p = this.charter; if (!p) return;
    const g = this.game, inp = g.input;
    this.chThr = THREE.MathUtils.clamp(this.chThr + inp.axis('KeyS', 'KeyW') * 0.7 * dt, 0.15, 1);
    p.yaw += inp.axis('KeyA', 'KeyD') * 0.9 * dt;
    const speed = 16 + 40 * this.chThr;
    p.pos.x += Math.sin(p.yaw) * speed * dt;
    p.pos.z += Math.cos(p.yaw) * speed * dt;
    // altitude: low throttle sinks, high throttle climbs, else hold ~95 m
    const target = this.chThr < 0.35 ? 30 : this.chThr > 0.85 ? 130 : 95;
    p.pos.y += THREE.MathUtils.clamp(target - p.pos.y, -9 * dt, 7 * dt);
    p.pitch = THREE.MathUtils.clamp((target - p.pos.y) * 0.02, -0.15, 0.15);
    this.chT -= dt;
    for (let i = 0; i < this.gates.length; i++) {
      if (this.gateHit[i]) continue;
      const gt = this.gates[i];
      if (Math.hypot(p.pos.x - gt.x, p.pos.y - gt.y, p.pos.z - gt.z) < GATE_R) {
        this.gateHit[i] = true; this.chScore++;
        if (this.chThr < 0.4) { this.chBonus += 25; g.bus.emit('toast', { big: 'GATE ' + this.chScore, small: 'Low throttle bonus +25 dollars' }); }
        else g.bus.emit('toast', { big: 'GATE ' + this.chScore, small: `${this.chScore} of 5` });
        this.poseGates(1);
        g.shake = Math.max(g.shake, 0.02);
      }
    }
    if (p.pos.y < MIN_ALT) { this.endCharter(false, 'Flew below 40 m - flight ended'); return; }
    if (this.chScore >= this.gates.length) { this.endCharter(true, ''); return; }
    if (this.chT <= 0) { this.endCharter(false, `Out of time - ${this.chScore}/5 gates`); return; }
    if (inp.pressed('KeyF')) this.endCharter(false, 'Charter abandoned');
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, cam = g.gfx.camera.position;
    let near = false;
    for (const p of this.planes) if (Math.hypot(cam.x - p.pos.x, cam.z - p.pos.z) < 600) near = true;
    this.visible = near || !!this.riding || !!this.charter;
    if (!this.visible) return;
    const t = g.time;
    for (const p of this.planes) { this.updatePlane(p, dt); this.posePlane(p, t); }
    if (this.riding) {
      const p = this.riding;
      g.player.teleport(new THREE.Vector3(p.pos.x, p.pos.y + 0.4, p.pos.z));
    }
    this.updateCharter(dt);
    // boarding / charter offers at either pad while a plane dwells
    const px = g.player.position.x, pz = g.player.position.z;
    if (!g.player.vehicle && !this.riding && !this.charter && this.inHours()) {
      for (const p of this.planes) {
        if (p.mode !== 'schedule' || p.dwellT <= 0) continue;
        const pad = this.path[p.seg];
        if (Math.hypot(px - pad.x, pz - pad.z) > 9) continue;
        const padIdx = p.seg;
        if (offerOrLegacy(g, { id: 'air-shuttle-board-' + p.idx, x: pad.x, y: pad.y, z: pad.z, r: 9, label: `Air shuttle - ${FARE} dollars`, act: () => this.board(p, padIdx) })) this.board(p, padIdx);
        if (!this.riding && offerOrLegacy(g, { id: 'air-shuttle-charter-' + p.idx, x: pad.x + 4, y: pad.y, z: pad.z, r: 9, label: `Charter gate course - ${CHARTER_COST} dollars`, act: () => this.startCharter(p) })) this.startCharter(p);
        break;
      }
    }
  }

  debug() {
    return {
      active: this.inHours() || !!this.riding || !!this.charter,
      visible: this.visible,
      planes: this.planes.map((p) => ({ x: +p.pos.x.toFixed(1), y: +p.pos.y.toFixed(1), z: +p.pos.z.toFixed(1), seg: p.seg, dir: p.dir, mode: p.mode, dwell: +Math.max(0, p.dwellT).toFixed(1), pax: p.pax })),
      riders: this.riding ? 1 : 0,
      charter: !!this.charter, gates: this.chScore, charterTime: this.charter ? +this.chT.toFixed(0) : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
}
