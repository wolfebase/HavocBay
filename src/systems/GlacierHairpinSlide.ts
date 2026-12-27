import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 250, CZ = -1480;
const NEAR = 300;
const RUN_TIME = 300;
const GATE_SPEED = 22; // m/s entry limit: faster = wide slide
const LATE_DIST = 14; // brake first touched closer than this to a gate = late
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Pt { x: number; z: number; y: number }

export class GlacierHairpinSlide implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private pts: Pt[] = []; // hairpin apexes + start/finish
  private cum: number[] = []; // cumulative distance to each pt
  private gates: InstHandle[] = [];
  private cones!: InstBatch;
  private spray!: InstBatch;
  private startRing: InstHandle | null = null;
  private sled: THREE.Group | null = null;
  private sledGeos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private running = false;
  private runT = 0;
  private s = 0; // distance along course
  private prevS = 0;
  private posSpeed = 0;
  private lastX = 0; private lastZ = 0;
  private gateIdx = 0; // next gate to judge (0..3)
  private clean = 0;
  private braking = false;
  private brakeStartS = -1;
  private driftAcc = 0;
  private drifting = false;
  private gateDrift = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9fe8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).glacierHairpinSlide = this;
    this.group.name = 'glacier-hairpin-slide';
    this.game.gfx.scene.add(this.group);
    this.buildCourse();
    this.buildIce();
    this.buildDressing();
    this.buildSledFallback();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c9f2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 63;
  }

  busy(): boolean { return this.running; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildCourse() {
    const raw: [number, number][] = [
      [CX, CZ], [CX + 38, CZ - 62], [CX - 38, CZ - 124], [CX + 38, CZ - 186], [CX - 38, CZ - 248], [CX, CZ - 310],
    ];
    for (const [x, z] of raw) this.pts.push({ x, z, y: this.ground(x, z) });
    this.cum = [0];
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(this.pts[i].x - this.pts[i - 1].x, this.pts[i].z - this.pts[i - 1].z));
  }

  private buildIce() {
    // One merged icy ribbon: a 9 m strip sampled every 8 m along the course.
    const parts: THREE.BufferGeometry[] = [];
    const step = 8;
    const n = Math.max(2, Math.round(this.cum[this.cum.length - 1] / step));
    for (let i = 0; i < n; i++) {
      const a = this.at(i / n * this.cum[this.cum.length - 1]);
      const b = this.at((i + 1) / n * this.cum[this.cum.length - 1]);
      const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
      const px = -dz / len, pz = dx / len, hw = 4.5;
      const g = new THREE.PlaneGeometry(9, len + 0.4).toNonIndexed();
      g.rotateX(-Math.PI / 2);
      // PlaneGeometry lies in XY after rotateX: width along X, length along Z. Lay it across the segment.
      g.rotateY(Math.atan2(dx, dz));
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      g.translate(mx, Math.max(a.y, b.y) + 0.06, mz);
      void px; void pz; void hw;
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.sledGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x9fd8ef, roughness: 0.15, metalness: 0.1, emissive: 0x1a4a66, emissiveIntensity: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Gate rings at the 4 hairpin apexes + start/finish rings, all through SharedInst.
    for (let i = 1; i <= 4; i++) {
      const p = this.pts[i];
      this.gates.push(inst.add('ring', { x: p.x, y: p.y + 0.1, z: p.z, scale: 5, color: 0x9fe8ff, owner: this.group }));
    }
    const f = this.pts[this.pts.length - 1];
    this.startRing = inst.add('ring', { x: CX, y: this.pts[0].y + 0.1, z: CZ, scale: 4, color: 0x3cdc5a, owner: this.group });
    this.gates.push(inst.add('ring', { x: f.x, y: f.y + 0.1, z: f.z, scale: 5, color: 0x3cdc5a, owner: this.group }));
    // Snow-bank cones along the outside of each hairpin.
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.group, color: 0xff7a2a });
    let ci = 0;
    for (let i = 1; i <= 4 && ci < 16; i++) {
      const p = this.pts[i];
      for (let k = 0; k < 4 && ci < 16; k++) {
        const a = k / 4 * Math.PI * 2 + i * 0.7;
        _p.set(p.x + Math.cos(a) * 6.5, this.ground(p.x + Math.cos(a) * 6.5, p.z + Math.sin(a) * 6.5), p.z + Math.sin(a) * 6.5);
        _s.set(0.45, 0.9, 0.45); _q.identity();
        _m.compose(_p, _q, _s); this.cones.setMatrixAt(ci++, _m);
      }
    }
    this.spray = inst.batch('sphere', 8, { owner: this.group, color: 0xeaf8ff });
    this.spray.visible = false;
  }

  private buildDressing() {
    // Dressing 12 m off the ridge track (east side), facing the start.
    const dx = CX + 12, dz = CZ;
    props.add(this.group, 'gantry', { x: dx, y: this.ground(dx, dz), z: dz, rotY: -Math.PI / 2, text: 'ICE HAIRPINS', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: dx, y: this.ground(dx, dz) + 4.2, z: dz - 4, rotY: -Math.PI / 2, text: 'ICE', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: dx + 2, y: this.ground(dx + 2, dz + 4), z: dz + 4, rotY: 0.2 });
    props.add(this.group, 'cones', { x: dx - 1, y: this.ground(dx - 1, dz - 5), z: dz - 5, rotY: -0.15 });
    props.add(this.group, 'crates', { x: dx + 4, y: this.ground(dx + 4, dz - 3), z: dz - 3, rotY: 0.35 });
    props.add(this.group, 'lamp', { x: dx - 3, y: this.ground(dx - 3, dz + 3), z: dz + 3 });
    props.add(this.group, 'barrels', { x: dx + 5, y: this.ground(dx + 5, dz + 5), z: dz + 5, rotY: 0.5 });
  }

  private buildSledFallback() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.5, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.4, 0.6, 1.8).toNonIndexed(); cabin.translate(0, 1.05, -0.5); parts.push(cabin);
    for (const sx of [-0.85, 0.85]) for (const sz of [-1.4, 1.4]) {
      const wheel = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).toNonIndexed();
      wheel.rotateZ(Math.PI / 2); wheel.translate(sx, 0.42, sz); parts.push(wheel);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.sledGeos.push(geo);
    this.sled = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x35e0ff, roughness: 0.4, metalness: 0.3, emissive: 0x0a3a4a, emissiveIntensity: 0.4 }));
    mesh.castShadow = false;
    this.sled.add(mesh);
    this.sled.position.set(CX, this.pts[0].y, CZ);
    this.sled.rotation.y = Math.PI;
    this.sled.name = 'glacier-sled-fallback';
    this.group.add(this.sled);
  }

  private at(dist: number): Pt {
    const c = this.cum;
    if (dist <= 0) return this.pts[0];
    for (let i = 1; i < c.length; i++) {
      if (dist <= c[i]) {
        const t = (dist - c[i - 1]) / Math.max(0.001, c[i] - c[i - 1]);
        const a = this.pts[i - 1], b = this.pts[i];
        return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t };
      }
    }
    return this.pts[this.pts.length - 1];
  }

  private nearestS(x: number, z: number): number {
    let best = 0, bestD = Infinity;
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.pts[i - 1], b = this.pts[i];
      const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
      const px = a.x + dx * t, pz = a.z + dz * t;
      const d = (x - px) ** 2 + (z - pz) ** 2;
      if (d < bestD) { bestD = d; best = this.cum[i - 1] + Math.hypot(dx, dz) * t; }
    }
    return best;
  }

  start() {
    if (this.running || !this.open()) return;
    if (!this.game.player || (this.game as any).dead) return;
    // One sled car at the start (real Vehicle when spawnVehicle exists, else the fallback mesh).
    this.car = null;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
        this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, this.pts[0].y + 1, CZ), Math.PI, 0x35e0ff);
        if (this.car) this.car.input.handbrake = true;
      }
    } catch { this.car = null; }
    if (this.sled && !this.car) this.sled.visible = true;
    if (this.sled && this.car) this.sled.visible = false;
    this.running = true; this.runT = RUN_TIME; this.s = 0; this.prevS = 0;
    this.gateIdx = 0; this.clean = 0; this.braking = false; this.brakeStartS = -1; this.driftAcc = 0; this.drifting = false; this.gateDrift = false;
    const p = this.game.player.position;
    this.lastX = p.x; this.lastZ = p.z;
    this.gates.forEach((g) => g.setColor(0x9fe8ff));
    try { this.game.bus.emit('mission', { kind: 'start', id: 'glacier-hairpin-slide', text: 'Brake early, drift 4 hairpins' }); } catch { /* optional */ }
    this.game.hud.toast('GLACIER HAIRPIN SLIDE', `4 hairpins in 5 minutes - pays ${PAY.big} dollars. Brake early`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.pts[0].y + 1, CZ) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.spray.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    if (this.sled) this.sled.visible = true;
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'glacier-hairpin-slide' }); } catch { /* optional */ }
  }

  private finish(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.spray.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    if (win) {
      const pay = this.clean >= 4 ? PAY.big : PAY.gig;
      this.game.bus.emit('cash', { amount: pay, reason: 'glacier hairpin slide' });
      this.game.hud.toast('HAIRPINS DONE', `+${pay} dollars - ${this.clean} of 4 clean`);
      try { this.game.bus.emit('mission', { kind: 'pass', id: 'glacier-hairpin-slide' }); } catch { /* optional */ }
    } else {
      this.game.hud.toast('GLACIER HAIRPIN SLIDE', 'Out of time on the ice');
      try { this.game.bus.emit('mission', { kind: 'fail', id: 'glacier-hairpin-slide' }); } catch { /* optional */ }
    }
  }

  private judgeGate(entrySpeed: number) {
    const i = this.gateIdx;
    const late = this.brakeStartS >= 0 && (this.cum[i + 1] - this.brakeStartS) < LATE_DIST && entrySpeed > 15;
    const wide = entrySpeed > GATE_SPEED;
    if (wide) {
      this.runT -= 10;
      this.gates[i].setColor(0xff4444);
      this.game.hud.toast('SLID WIDE', `Hairpin ${i + 1} - too hot on entry, costs 10 s`);
    } else if (late) {
      this.runT -= 10;
      this.gates[i].setColor(0xffc833);
      this.game.hud.toast('LATE BRAKE', `Hairpin ${i + 1} - brake earlier next time, costs 10 s`);
    } else {
      this.clean++;
      this.gates[i].setColor(0x3cdc5a);
      this.game.hud.toast(`HAIRPIN ${i + 1} CLEAN`, this.gateDrift ? 'Drifted round, ice did the steering' : 'Slow in, ice round the bend');
    }
    this.brakeStartS = -1; this.gateDrift = false;
    this.gateIdx++;
  }

  private driftCheck() {
    const v = this.game.player.vehicle;
    this.drifting = !!v && !v.destroyed && v.slip > 0.35 && v.speedKmh > 25;
    if (this.drifting) this.gateDrift = true;
    // Spray at the driven wheels while drifting.
    this.spray.visible = this.drifting;
    if (this.drifting && v) {
      for (let k = 0; k < 8; k++) {
        const a = this.game.time * 5 + k * 1.3;
        _p.set(v.position.x + Math.cos(a) * 1.4, v.position.y + 0.5, v.position.z + Math.sin(a) * 1.4);
        _s.set(0.35 + (k % 3) * 0.12, 0.3, 0.35 + (k % 3) * 0.12); _q.identity();
        _m.compose(_p, _q, _s); this.spray.setMatrixAt(k, _m);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);
    const p = this.game.player;
    if (!p || (this.game as any).dead) { if (this.running) this.stop(); else this.setHud(''); return; }

    if (!this.running) {
      if (this.open() && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'glacier-hairpin-start', x: CX, y: this.pts[0].y + 1, z: CZ, r: 7, priority: 3,
          label: `Slide the hairpins - 4 clean pay ${PAY.big} dollars`, act: () => this.start(), vehicleOk: true,
        });
        this.setHud('GLACIER HAIRPINS 09:00-17:00 - brake early, ice drifts round');
      } else this.setHud('');
      return;
    }

    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) { this.finish(false); return; }

    const v = p.vehicle;
    const braking = !!v && !v.destroyed && (v.input.handbrake || v.input.throttle < -0.2);
    if (braking && !this.braking && this.gateIdx < 4) this.brakeStartS = this.s;
    this.braking = braking;

    this.prevS = this.s;
    this.s = this.nearestS(p.position.x, p.position.z);
    if (v && !v.destroyed) this.posSpeed = v.speedKmh / 3.6;
    else this.posSpeed = Math.hypot(p.position.x - this.lastX, p.position.z - this.lastZ) / Math.max(d, 0.001);
    this.lastX = p.position.x; this.lastZ = p.position.z;

    // Drift check 10 Hz only while a slide is live.
    this.driftAcc += d;
    if (this.driftAcc >= 0.1) { this.driftAcc = 0; this.driftCheck(); }

    while (this.gateIdx < 4 && this.prevS < this.cum[this.gateIdx + 1] && this.s >= this.cum[this.gateIdx + 1]) this.judgeGate(this.posSpeed);
    if (this.s >= this.cum[this.cum.length - 1]) { this.finish(true); return; }
    const kmh = Math.round(this.posSpeed * 3.6);
    this.setHud(`HAIRPINS ${this.clean}/4 clean - ${this.gateIdx}/4 done - ${Math.ceil(this.runT)}s - ${kmh} km/h`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, clean: this.clean, gatesDone: this.gateIdx, open: this.open(), runT: Math.max(0, Math.ceil(this.runT)), speedKmh: Math.round(this.posSpeed * 3.6), dist: Math.round(this.s), hasCar: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.gates.forEach((g) => g.remove()); this.gates.length = 0;
    this.startRing?.remove(); this.startRing = null;
    this.cones?.dispose(); this.spray?.dispose();
    for (const g of this.sledGeos) g.dispose();
    this.sledGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).glacierHairpinSlide;
  }
}
