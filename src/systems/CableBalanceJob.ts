// clearing: 60
/**
 * Cable Balance Job - one car up, one car down.
 * Two cars hang from one cable: load the lower car too heavy and the upper one stalls.
 * Start a shift at the gantry, A/D picks a car, hold to load a crate into it.
 * Balanced (both cars loaded, loads within one crate) and the trip banks PAY.petty.
 * Four trips pays PAY.job, four with no stall pays PAY.score; a stall costs PAY.petty.
 * Open 10:00-18:00, 4 minutes per shift.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1293, CZ = 290, NEAR = 300;
const RUN_TIME = 240;
const HOME = 14;                 // station offset from centre
const LOAD_HOLD = 1.0;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) { if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); }
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class CableBalanceJob implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cableGroup = new THREE.Group();
  private cars: THREE.Group[] = [];
  private crates!: InstBatch;
  private selRing: InstHandle | null = null;
  private riders: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 14.4;
  private active = false;
  private phase: 'load' | 'run' = 'load';
  private timeLeft = RUN_TIME;
  private runT = 0;              // 0..1 across the line during a trip
  private selected = 0;          // 0 = west car, 1 = east car
  private loads = [0, 0];        // crates on each car, 0..2
  private crateCar = [-1, -1, -1, -1];
  private trips = 0;
  private stalled = false;
  private prevAxis = 0;
  private axisCool = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).cableBalanceJob = this;
    this.group.name = 'cable-balance-job';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.crates = inst.batch(prop('crateUnit'), 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15) });
    this.poseCrates();
    this.selRing = inst.add('ring', { x: CX - HOME, y: this.gy + 0.08, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'cablebalance', name: 'CABLE JOB', glyph: 'C', bg: '#0f6f7a',
      rows: () => [
        { t: 'Cable Balance', s: this.active ? `${this.trips}/4 trips - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open 10:00-18:00 - shift ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
        { t: 'Start a shift', s: `${PAY.petty} dollars shift fee`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active; }

  private build() {
    this.group.position.set(CX, this.gy, CZ);
    // Ground pad + painted centre strip, one merged mesh.
    const pad: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(40, 0.22, 11), 0, 0.11, 0),
      part(new THREE.BoxGeometry(34, 0.06, 0.5), 0, 0.25, 2.6),
      part(new THREE.BoxGeometry(34, 0.06, 0.5), 0, 0.25, -2.6),
    ];
    const padMesh = merged(pad, mats.std({ color: 0x8d8a80, roughness: 0.95 })); if (padMesh) this.group.add(padMesh);
    // End towers + crossarms, one merged steel mesh.
    const steel: THREE.BufferGeometry[] = [];
    for (const end of [-17.5, 17.5]) {
      steel.push(part(new THREE.CylinderGeometry(0.28, 0.34, 10.4, 7), end, 5.2, -1.1));
      steel.push(part(new THREE.CylinderGeometry(0.28, 0.34, 10.4, 7), end, 5.2, 1.1));
      steel.push(part(new THREE.BoxGeometry(0.3, 0.35, 3.4), end, 10.2, 0));
      steel.push(part(new THREE.BoxGeometry(1.4, 0.5, 0.5), end, 9.9, 0));
      steel.push(part(new THREE.BoxGeometry(1.1, 0.9, 1.1), end, 0.45, 0));
    }
    const towers = merged(steel, mats.std({ color: 0x4d5b66, roughness: 0.45, metalness: 0.7 })); if (towers) this.group.add(towers);
    // Cable (pivots gently with the load imbalance) + sheave wheels at the ends.
    this.cableGroup.position.set(0, 9.7, 0);
    const cable = merged([
      part(new THREE.CylinderGeometry(0.07, 0.07, 35.5, 6), 0, 0, 0, 0, 0, Math.PI / 2),
      part(new THREE.CylinderGeometry(0.55, 0.55, 0.22, 10), -17.5, 0, 0, Math.PI / 2),
      part(new THREE.CylinderGeometry(0.55, 0.55, 0.22, 10), 17.5, 0, 0, Math.PI / 2),
    ], mats.std({ color: 0x22262b, roughness: 0.35, metalness: 0.8 }));
    if (cable) this.cableGroup.add(cable);
    this.group.add(this.cableGroup);
    // Two cars: cabin, roof, hanger arms, wheels.
    const colors = [0xd84a2a, 0x2a8fd8];
    for (let i = 0; i < 2; i++) {
      const car = new THREE.Group();
      const body = merged([
        part(new THREE.BoxGeometry(2.3, 1.05, 1.5), 0, 0.85, 0),
        part(new THREE.BoxGeometry(1.9, 0.7, 1.35), 0, 1.65, 0),
        part(new THREE.BoxGeometry(2.34, 0.12, 1.54), 0, 1.35, 0),
      ], mats.std({ color: colors[i], roughness: 0.5, metalness: 0.25 }));
      if (body) car.add(body);
      const dark = merged([
        part(new THREE.CylinderGeometry(0.07, 0.07, 2.6, 6), -0.7, 3.2, 0),
        part(new THREE.CylinderGeometry(0.07, 0.07, 2.6, 6), 0.7, 3.2, 0),
        part(new THREE.BoxGeometry(1.7, 0.1, 0.1), 0, 4.45, 0),
        part(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 9), -0.85, 0.32, 0.8, Math.PI / 2),
        part(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 9), 0.85, 0.32, 0.8, Math.PI / 2),
        part(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 9), -0.85, 0.32, -0.8, Math.PI / 2),
        part(new THREE.CylinderGeometry(0.32, 0.32, 0.16, 9), 0.85, 0.32, -0.8, Math.PI / 2),
      ], mats.std({ color: 0x2b2f34, roughness: 0.6, metalness: 0.5 }));
      if (dark) car.add(dark);
      const glow = merged([part(new THREE.BoxGeometry(1.9, 0.14, 0.1), 0, 1.85, 0.68)], mats.basic({ color: 0xffe9a0 }));
      if (glow) car.add(glow);
      this.cars.push(car);
      this.group.add(car);
    }
    // Dressing: gantry at the front (the offer point), stall, lamp, floodlight, bench, barrels.
    props.add(this.group, 'gantry', { x: 0, z: -7.5, rotY: Math.PI, text: 'CABLE BALANCE', color: 0x2fd8c8 });
    props.add(this.group, 'stall', { x: -8.5, z: -9.5, rotY: Math.PI * 0.92, text: 'CABLE CREW', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: 10, z: -9.5 });
    props.add(this.group, 'floodlight', { x: -11, z: 9.5, rotY: 0.6 });
    props.add(this.group, 'bench', { x: 9, z: 9.5, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: 12.5, z: 9.5, rotY: 0.4, color: 0xd84a2a });
    // Four waiting riders: two by each station, idling.
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.23 + i * 0.13));
        m.object.position.set(i < 2 ? -HOME + 1.6 : HOME - 1.6, 0, i % 2 ? 2.4 : -2.4);
        m.object.rotation.y = i < 2 ? Math.PI * 0.5 : -Math.PI * 0.5;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.riders.push(m);
      } catch { /* procedural place still stands */ }
    }
  }

  private diff(): number { return this.loads[0] - this.loads[1]; }
  private canRun(): boolean { return this.loads[0] >= 1 && this.loads[1] >= 1 && Math.abs(this.diff()) <= 1; }

  private carX(i: number): number {
    if (this.phase === 'run') return i === 0 ? -HOME + 2 * HOME * this.runT : HOME - 2 * HOME * this.runT;
    return i === 0 ? -HOME : HOME;
  }
  private carY(i: number): number {
    const d = this.diff();
    let y = 6.6;
    if (d > 0) y -= i === 0 ? 0.35 * d : 0;
    if (d < 0) y -= i === 1 ? -0.35 * d : 0;
    if (this.phase === 'run') y += Math.sin(this.game.time * 2.2 + i * 2) * 0.05;
    return y;
  }

  private poseCrates() {
    for (let i = 0; i < 4; i++) {
      const car = this.crateCar[i];
      if (car < 0) {
        const x = -3.3 + i * 2.2;
        _m.compose(_p.set(x, 0.58, 6.4), _q.identity(), _s.set(1, 1, 1));
      } else {
        const slot = i === 0 || i === 2 ? -0.55 : 0.55; // spread two crates on a car
        const x = this.carX(car) + (car === 0 ? slot : -slot);
        _m.compose(_p.set(x, this.carY(car) + 1.45, 0), _q.identity(), _s.set(1, 1, 1));
      }
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _col.setHex(car === 0 ? 0xd84a2a : car === 1 ? 0x2a8fd8 : 0xb98a4a));
    }
  }

  start() { this.tryStart(false); } // on-air test calls this with no arguments
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('CABLE JOB CLOSED', 'Opens 10:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'cable balance shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars shift fee needed`); return; }
    }
    this.active = true; this.phase = 'load'; this.timeLeft = RUN_TIME; this.runT = 0;
    this.loads = [0, 0]; this.crateCar = [-1, -1, -1, -1]; this.trips = 0; this.stalled = false;
    this.selected = 0; this.prevAxis = 0; this.axisCool = 0;
    this.poseCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'cable-balance-job', text: 'Load both cars evenly, then run the cable' });
    this.game.hud.toast('CABLE SHIFT', `A/D pick a car, hold to load - ${RUN_TIME / 60} minutes, 4 trips to finish`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.phase = 'load'; this.runT = 0;
    this.loads = [0, 0]; this.crateCar = [-1, -1, -1, -1];
    this.poseCrates();
    this.setHud('');
  }

  private loadSelected() {
    if (!this.active || this.phase !== 'load') return;
    const car = this.selected;
    if (this.loads[car] >= 2) { this.game.hud.toast('CAR FULL', 'Switch cars with A/D - keep both loaded'); return; }
    for (let i = 0; i < 4; i++) if (this.crateCar[i] < 0) {
      this.crateCar[i] = car; this.loads[car]++;
      this.game.hud.toast(`CAR ${car === 0 ? 'WEST' : 'EAST'} LOADED`, `${this.loads[0]} / ${this.loads[1]} crates - ${Math.abs(this.diff()) === 0 ? 'level' : Math.abs(this.diff()) === 1 ? 'one crate off' : 'too heavy on one side!'}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
      this.poseCrates();
      return;
    }
    this.game.hud.toast('NO CRATES LEFT', 'All four crates are on the cars');
  }

  private tryRun() {
    if (!this.active || this.phase !== 'load') return;
    if (this.loads[0] === 0 || this.loads[1] === 0) { this.game.hud.toast('BOTH CARS NEED CRATES', 'Load at least one crate on each car'); return; }
    if (Math.abs(this.diff()) > 1) { this.stall(); return; }
    this.phase = 'run'; this.runT = 0;
    this.game.bus.emit('mission', { kind: 'objective', id: 'cable-balance-job', text: 'Cable running - watch the tilt' });
  }

  private stall() {
    const lost = takeUpTo(this.game, PAY.petty, 'cable stall');
    this.stalled = true;
    this.game.hud.toast('CABLE STALLED!', lost > 0 ? `-${lost} dollars - unload and rebalance` : 'Unload and rebalance the cars');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
    this.loads = [0, 0]; this.crateCar = [-1, -1, -1, -1]; this.phase = 'load';
    this.poseCrates();
  }

  private finishTrip() {
    this.trips++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'balanced cable trip' });
    this.game.hud.toast(`TRIP ${this.trips}/4`, `+${PAY.petty} dollars - both cars moved`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) });
    this.loads = [0, 0]; this.crateCar = [-1, -1, -1, -1]; this.phase = 'load'; this.runT = 0;
    this.poseCrates();
    if (this.trips >= 4) {
      const pay = this.stalled ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount: pay, reason: 'cable shift complete' });
      this.game.hud.toast(this.stalled ? 'SHIFT DONE!' : 'FLAWLESS SHIFT!', `4 trips - +${pay} dollars${this.stalled ? ' (a stall cost the bonus)' : ' - no stalls'}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'cable-balance-job' });
      this.stop();
    }
  }

  private finishShift() {
    this.active = false; this.phase = 'load'; this.runT = 0;
    this.loads = [0, 0]; this.crateCar = [-1, -1, -1, -1];
    this.poseCrates();
    this.game.bus.emit('mission', { kind: 'fail', id: 'cable-balance-job' });
    this.game.hud.toast('SHIFT OVER', `${this.trips}/4 trips - start a new shift at the gantry`);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // A/D (keyboard or stick axis) picks a car, once per press.
    this.axisCool -= d;
    const ax = this.game.input.axis('KeyA', 'KeyD');
    if (ax !== 0 && ax !== this.prevAxis && this.axisCool <= 0) { this.selected = ax > 0 ? 1 : 0; this.axisCool = 0.35; }
    this.prevAxis = ax;
    if (this.active) {
      this.timeLeft -= d;
      if (this.phase === 'run') {
        const speed = Math.abs(this.diff()) === 0 ? 0.14 : 0.1; // one crate off: slower, and it shows
        this.runT += d * speed;
        if (this.runT >= 1) this.finishTrip();
      }
      if (this.active && this.timeLeft <= 0) this.finishShift();
    }
    // Pose cars + cable from load imbalance; gentle idle sway when nobody is working.
    const tilt = this.active ? this.diff() * 0.045 : Math.sin(this.game.time * 0.7) * 0.012;
    this.cableGroup.rotation.z = tilt;
    for (let i = 0; i < 2; i++) {
      const car = this.cars[i];
      car.position.set(this.carX(i), this.carY(i), 0);
      car.rotation.z = tilt * 2.2 + (this.phase === 'run' ? Math.sin(this.game.time * 3 + i) * 0.01 : 0);
    }
    if (this.active && this.phase !== 'run') this.poseCrates(); // cars sway with the cable while loading
    if (this.selRing) this.selRing.set(CX + this.carX(this.selected), this.gy + 0.08, CZ, 2.2);
    for (const r of this.riders) if (dx * dx + dz * dz < 14400) r.update(d);
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - (CZ - 7.5)) ** 2 < 42) {
        const inter = (this.game as any).interact;
        if (!this.active) {
          if (this.open()) inter?.offer({
            id: 'cable-balance-start', x: CX, y: this.gy + 1, z: CZ - 7.5, r: 6.5, priority: 3,
            label: `Work the cable shift - ${PAY.petty} dollars fee`,
            act: () => this.tryStart(true),
          });
        } else if (this.phase === 'load') {
          if (this.loads[0] >= 1 && this.loads[1] >= 1) inter?.offer({
            id: 'cable-balance-run', x: CX, y: this.gy + 1, z: CZ - 7.5, r: 6.5, priority: 6,
            label: this.canRun() ? `Run the cable - balanced ${this.loads[0]} / ${this.loads[1]}` : `Run the cable - ${this.loads[0]} / ${this.loads[1]} - risky!`,
            act: () => this.tryRun(),
          });
          else inter?.offer({
            id: 'cable-balance-load', x: CX, y: this.gy + 1, z: CZ - 7.5, r: 6.5, priority: 5, hold: LOAD_HOLD,
            label: `Hold to load car ${this.selected === 0 ? 'WEST' : 'EAST'} (${this.loads[this.selected]}/2)`,
            act: () => this.loadSelected(),
          });
        }
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      if (this.phase === 'run') this.setHud(`CABLE RUNNING - ${this.trips}/4 trips - ${clock} left`);
      else this.setHud(`LOAD WEST ${this.loads[0]}/2 - EAST ${this.loads[1]}/2 - car ${this.selected === 0 ? 'WEST' : 'EAST'} - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, loads: [...this.loads], trips: this.trips, stalled: this.stalled, selected: this.selected, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.crates?.dispose();
    this.selRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).cableBalanceJob;
  }
}
