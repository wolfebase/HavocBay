/**
 * S1368 - Needle Gap: thread the breathing gap between two cars.
 * Two scripted cars hold opposite lanes on the street at (-164, -41) and
 * ping-pong the block. Their target speeds breathe on a 6 s clock (one
 * quickens as the other eases), so the gap between them swells and pinches:
 * slip through only when it is wide. Drive across the road through 6 ground
 * rings in a vehicle. Clean pass PAY.petty, near-miss (inside ~1.5 m of a
 * bumper) pays double, touching a car ends the run with +25 heat. All 6
 * inside 3 minutes pays PAY.gig; each pass tightens the next ring by 1 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -164, CZ = -41;
const SX = -150, SZ = CZ; // start ring on the pavement, 14 m off the x=-164 street; course dressing/cars show only during a run
const WEST = -202, EAST = -26;
const LANE_A = CZ - 1.2, LANE_B = CZ + 1.2;
const COUNT = 6, RUN_S = 180, TOUCH_M = 2.0, NEAR_M = 3.5;
const NEAR = 320;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _s2 = new THREE.Vector3();
const _f = new THREE.Vector3();
const _c = new THREE.Color();

interface CarSlot { v: Vehicle | null; lane: number; targetX: number; }

export class NeedleGapChase implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // road dressing + gates: visible only while a run is on
  private startRing!: InstHandle;
  private gates!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private passed = 0;
  private timeLeft = 0;
  private acc = 0;
  private prevZ = 0;
  private gap = 0;
  private breath = 0.5;
  private cars: CarSlot[] = [];
  private done: boolean[] = [];
  private gateX: number[] = [];
  private wins = 0;

  constructor(private game: Game) {
    (game as any).needleGapChase = this;
    this.group.name = 'needle-gap-chase';
    this.runGroup.name = 'needle-gap-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.runGroup);
    for (let i = 0; i < COUNT; i++) { this.gateX.push(WEST + 34 + i * 26); this.done.push(false); }
    this.buildDressing();
    this.startRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3.4, color: 0xffd23f, owner: this.group });
    this.gates = inst.batch('ring', COUNT, { owner: this.runGroup, color: 0x3cdc5a });
    this.layoutGates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'Wrecked - run over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'needle-gap', name: 'NEEDLE GAP', glyph: 'N', bg: '#7a5a10',
        rows: () => [
          { t: 'Needle Gap', s: this.active ? `Gate ${this.passed}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : `6 gates, finish pays ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : 'Drive to the ring', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy() { return this.active; }

  private buildDressing() {
    const posts: THREE.BufferGeometry[] = [], rails: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    for (let i = 0; i <= 8; i++) { const x = WEST + i * 22; box(posts, x, 0.55, CZ - 6.5, 0.35, 1.1, 0.35); box(posts, x, 0.55, CZ + 6.5, 0.35, 1.1, 0.35); }
    box(rails, CX, 1.15, CZ - 6.5, EAST - WEST, 0.18, 0.18); box(rails, CX, 1.15, CZ + 6.5, EAST - WEST, 0.18, 0.18);
    box(posts, CX - 2.6, 1.1, CZ - 3.2, 0.3, 2.2, 0.3); box(posts, CX + 2.6, 1.1, CZ - 3.2, 0.3, 2.2, 0.3);
    box(posts, CX - 2.6, 1.1, CZ + 3.2, 0.3, 2.2, 0.3); box(posts, CX + 2.6, 1.1, CZ + 3.2, 0.3, 2.2, 0.3);
    box(rails, CX, 2.3, CZ, 5.6, 0.22, 0.22);
    const mk = (parts: THREE.BufferGeometry[], color: number) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 0.7 })); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.runGroup.add(mesh);
    };
    mk(posts, 0x2a2e36); mk(rails, 0xffd23f);
  }

  private layoutGates() {
    for (let i = 0; i < COUNT; i++) {
      _m.compose(_s.set(this.gateX[i], 0.06, CZ), _q.identity(), _s2.setScalar(this.done[i] ? 1.2 : this.tolerance() + 1));
      this.gates.setMatrixAt(i, _m);
      this.gates.setColorAt(i, _c.setHex(this.done[i] ? 0x3cdc5a : 0xffd23f));
    }
  }

  private spawnCars() {
    if (this.cars.length) return;
    this.cars.length = 0;
    const spawn = typeof (this.game as any).spawnVehicle === 'function' ? (this.game as any).spawnVehicle.bind(this.game) : null;
    if (!spawn) return;
    const mk = (kind: string, x: number, lane: number, yaw: number, targetX: number, color: number) => {
      try {
        const v: Vehicle = spawn(kind, new THREE.Vector3(x, 0.9, lane), yaw, color);
        v.driver = 'ai'; v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        this.cars.push({ v, lane, targetX });
      } catch { /* spawn optional */ }
    };
    mk('sedan', WEST + 8, LANE_A, Math.PI / 2, EAST, 0xd8262c);
    mk('sedan', EAST - 8, LANE_B, -Math.PI / 2, WEST, 0x2a6fd8);
  }

  private parkCars() {
    for (const s of this.cars) if (s.v && !s.v.destroyed) { try { s.v.input.throttle = 0; s.v.input.steer = 0; s.v.input.handbrake = true; } catch { /* gone */ } }
  }

  private clearCars() {
    for (const s of this.cars) if (s.v && !s.v.destroyed && this.game.player.vehicle !== s.v) {
      try { s.v.input.throttle = 0; s.v.input.steer = 0; s.v.input.handbrake = true; this.game.removeVehicle(s.v); } catch { /* gone */ }
    }
    this.cars.length = 0;
  }

  start() {
    if (this.disposed || this.active) return;
    this.active = true; this.passed = 0; this.timeLeft = RUN_S; this.acc = 0;
    this.spawnCars(); this.runGroup.visible = true;
    this.done = this.done.map(() => false);
    const p = this.game.player.position; this.prevZ = p.z;
    for (const s of this.cars) if (s.v && !s.v.destroyed) { try { s.v.input.handbrake = false; } catch { /* gone */ } }
    if (!this.game.player.vehicle) this.game.hud.toast('NEEDLE GAP', 'Get in a car, then cross each ring between the two cars');
    this.game.bus.emit('mission', { kind: 'start', id: 'needle-gap-chase', text: 'Thread 6 breathing gaps - finish pays a gig' });
    this.game.hud.toast('NEEDLE GAP', `Cross 6 rings in ${RUN_S / 60}:00 - clean ${PAY.petty} dollars, near-miss double`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { if (this.active) this.endRun(false, 'Run stopped'); }

  private endRun(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false; this.parkCars(); this.clearCars(); this.layoutGates(); this.setHud('');
    if (win) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'needle gap gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'needle-gap-chase', text: `All 6 gaps threaded - +${PAY.gig} dollars` });
      this.game.hud.toast('NEEDLE GAP BANKED!', `All 6 gaps - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'needle-gap-chase', text: why });
      this.game.hud.toast('NEEDLE GAP OVER', `${why} - ${this.passed}/${COUNT} gates`);
    }
  }

  private tolerance() { return Math.max(1.5, 4 - this.passed); }

  private driveCar(s: CarSlot, targetSpeed: number) {
    const v = s.v; if (!v || v.destroyed || this.game.player.vehicle === v) return;
    const dx = s.targetX - v.position.x, dz = s.lane - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4) s.targetX = s.targetX === EAST ? WEST : EAST;
    const f = v.forward(_f);
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.14, -1, 1);
    v.input.handbrake = false;
    v.input.throttle = THREE.MathUtils.clamp((targetSpeed - v.speed) * 0.18, 0.12, 1);
  }

  private nearestCarDist(px: number, pz: number) {
    let best = 1e9;
    for (const s of this.cars) if (s.v && !s.v.destroyed && this.game.player.vehicle !== s.v) {
      const d = Math.hypot(px - s.v.position.x, pz - s.v.position.z);
      if (d < best) best = d;
    }
    return best;
  }

  private onCross() {
    const p = this.game.player.position;
    const near = this.nearestCarDist(p.x, p.z);
    if (near < TOUCH_M) { try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ } this.endRun(false, 'Touched a car - +25 heat'); return; }
    let bi = -1, bd = 1e9;
    for (let i = 0; i < COUNT; i++) if (!this.done[i]) { const d = Math.abs(p.x - this.gateX[i]); if (d < bd) { bd = d; bi = i; } }
    if (bi < 0 || bd > this.tolerance()) return;
    this.done[bi] = true; this.passed++;
    const nearMiss = near < NEAR_M;
    const pay = nearMiss ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: nearMiss ? 'needle gap near-miss' : 'needle gap pass' });
    this.game.hud.toast(nearMiss ? `NEAR MISS ${this.passed}/${COUNT}` : `GAP ${this.passed}/${COUNT}`, `+${pay} dollars - next ring ${this.tolerance().toFixed(1)} m`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.passed >= COUNT) this.endRun(true, 'All gaps threaded');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    const breathPhase = (this.game.time % 6) / 6;
    this.breath = 0.5 + 0.5 * Math.sin(breathPhase * Math.PI * 2);
    if (this.cars.length === 2 && this.cars[0].v && this.cars[1].v) {
      this.gap = Math.abs(this.cars[0].v.position.x - this.cars[1].v.position.x);
    }
    // 1 Hz: breathing readout + gap tightening re-layout is cheap and DOM-safe
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active) {
        this.layoutGates();
        const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
        this.setHud(`NEEDLE GAP ${this.passed}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} - gap ${Math.round(this.gap)} m (breathing ${this.breath > 0.75 ? 'WIDE' : this.breath < 0.25 ? 'PINCHED' : 'mid'}) - next ring ${this.tolerance().toFixed(1)} m`);
      } else {
        this.setHud(`${(cam.x - SX) ** 2 + (cam.z - SZ) ** 2 < 100 ? 'NEEDLE GAP - 6 gates, finish pays ' + PAY.gig + ' dollars, wins ' + this.wins : ''}`);
      }
    }
    if (!this.active) {
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'needle-gap-start', x: SX, y: 1, z: SZ, r: 7, priority: 4, vehicleOk: true,
          label: `Thread the Needle Gap - 6 gates, finish pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.blip.x = SX; this.blip.z = SZ; this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Time up'); return; }
    // Drive the two scripted cars on their lanes; speeds breathe in opposite phase.
    if (this.cars[0]) this.driveCar(this.cars[0], 8 + 3.5 * Math.sin(breathPhase * Math.PI * 2));
    if (this.cars[1]) this.driveCar(this.cars[1], 8 - 3.5 * Math.sin(breathPhase * Math.PI * 2));
    const p = this.game.player.position;
    if (this.game.player.vehicle && (this.prevZ - CZ) * (p.z - CZ) <= 0 && this.prevZ !== p.z) this.onCross();
    this.prevZ = p.z;
    // Touching a car between gates also ends the run (cheap, only when close).
    if (this.game.player.vehicle && this.nearestCarDist(p.x, p.z) < TOUCH_M) {
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.endRun(false, 'Touched a car - +25 heat');
    }
    // One blip: the next undone gate.
    for (let i = 0; i < COUNT; i++) if (!this.done[i]) { this.blip.x = this.gateX[i]; this.blip.z = CZ; break; }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, passed: this.passed, gates: COUNT, gap: Math.round(this.gap), breath: Number(this.breath.toFixed(2)), cars: this.cars.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.clearCars();
    this.startRing.remove(); this.gates.dispose();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    for (const g of [this.group, this.runGroup]) g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).needleGapChase;
  }
}
