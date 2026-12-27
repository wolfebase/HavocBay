import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// One-Wheel Hold: lean a car onto one side's wheels and balance it there.
// Vehicle.ts has no tilt / wheel-lift fields, so lean is read as a roll proxy:
// the body's local +X (right) axis dipping below horizontal, plus which pair of
// wheels Rapier reports in contact (ctrl.wheelIsInContact), plus lateral slip.
// Steering into a turn / handbrake drift leans it in; full throttle knocks it flat.
const CX = -328; // road centre (x = -328 is a grid road, running north-south)
const CZ = -123; // block line the Show spot films from
const SX = CX + 11; // -317: sidewalk strip, 11 m off the road centre
const NEAR = 300;
const OPEN_FROM = 12, OPEN_TO = 20;
const GOAL = 20; // cumulative seconds on one side's wheels to bank
const WINDOW = 90; // seconds a single attempt may run before it expires
const DROP_PENALTY = 10;
const _m = new THREE.Matrix4();
const _right = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class OneWheelHold implements System {
  static anchor = { x: -328, z: -123, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private cones: InstBatch | null = null;
  private car: Vehicle | null = null; // the one parked demo car
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: CZ, color: '#ff4fa3', size: 9 };
  private disposed = false;
  private active = false;
  private holdCar: Vehicle | null = null;
  private held = 0; // cumulative seconds on one side
  private sides = 0; // bitmask: 1 = +x side, 2 = -x side
  private attemptT = 0;
  private checkAcc = 0;
  private leaning = false;
  private leanSide = 0;
  private leanStreak = 0;
  private flatT = 0;
  private lastLeanRoll = 0;
  private crashed = false;
  private lastCrashT = -99;
  private waitingEnter = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).oneWheelHold = this;
    this.group.name = 'one-wheel-hold';
    game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-one-wheel-best') ?? 0) || 0; } catch { /* first run */ }
    this.build();
    this.spawnDemoCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Gantry over the road itself, LEAN neon + stall on the sidewalk 11 m east.
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: 0, text: 'LEAN', color: 0xff4fa3 });
    props.add(this.group, 'neon', { x: SX + 0.5, y: 4.2, z: CZ + 7, rotY: -Math.PI / 2, text: 'LEAN', color: 0xff4fa3 });
    props.add(this.group, 'stall', { x: SX + 1, z: CZ - 7, rotY: -Math.PI / 2, text: 'LEAN HOLD', color: 0xff4fa3 });
    props.add(this.group, 'lamp', { x: SX + 3, z: CZ - 4 });
    props.add(this.group, 'lamp', { x: SX + 3, z: CZ + 4 });
    props.add(this.group, 'crates', { x: SX + 4.5, z: CZ - 9, rotY: 0.35, color: 0xd8a13a });
    props.add(this.group, 'barrels', { x: SX + 4.5, z: CZ + 9, rotY: -0.2, color: 0x2f8f5b });
    // One cone batch along the sidewalk edge, clear of the lanes (x = -316.2).
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.65, 0.32) });
    for (let i = 0; i < 10; i++) {
      _m.makeTranslation(SX + 0.8, 0, CZ - 13.5 + i * 3);
      this.cones.setMatrixAt(i, _m);
    }
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: CZ, scale: 2.6, color: 0xff4fa3, owner: this.group });
    this.beam = inst.add('beam', { x: SX, y: 0, z: CZ, sx: 1.4, sy: 7, sz: 1.4, color: 0xff4fa3, owner: this.group, visible: false });
  }

  private spawnDemoCar() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(SX, 0.9, CZ), 0, 0xff4fa3);
      if (!v) throw new Error('no vehicle');
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) this.begin(v);
    else {
      if (!this.car || this.car.destroyed || !this.game.vehicles.includes(this.car)) this.spawnDemoCar();
      if (!this.car) return;
      this.active = true; this.holdCar = this.car; this.waitingEnter = true;
      this.held = 0; this.sides = 0; this.attemptT = 0; this.leaning = false;
      this.game.hud.toast('ONE-WHEEL HOLD', 'Get in the pink car to start leaning');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(SX, 1, CZ) });
    }
  }

  private begin(v: Vehicle) {
    this.active = true;
    this.holdCar = v;
    this.held = 0; this.sides = 0; this.attemptT = 0;
    this.leaning = false; this.leanSide = 0; this.leanStreak = 0; this.flatT = 0;
    this.crashed = false; this.lastCrashT = -99;
    this.game.bus.emit('mission', { kind: 'start', id: 'one-wheel-hold', text: 'Lean and hold 20 seconds on one side' });
    this.game.hud.toast('LEAN IT', 'Steer hard to lean - ease off throttle to hold it');
  }

  stop() { this.end(false, 'Hold ended'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.holdCar = null;
    this.waitingEnter = false;
    this.leaning = false;
    this.beam?.setVisible(false);
    if (won) {
      if (this.held > this.best) {
        this.best = Math.floor(this.held);
        try { localStorage.setItem('havocbay-one-wheel-best', String(this.best)); } catch { /* private mode */ }
      }
      const pay = this.sides === 3 ? PAY.gig * 2 : PAY.gig;
      this.game.bus.emit('cash', { amount: pay, reason: 'one-wheel hold' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'one-wheel-hold', text: `Held ${GOAL}s - +${pay} dollars` });
      this.game.hud.toast(this.sides === 3 ? 'BOTH SIDES - DOUBLE!' : 'HELD ON ONE SIDE', `+${pay} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(SX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'one-wheel-hold', text: why });
      this.game.hud.toast('HOLD OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  /** 10 Hz lean read. Returns true while the car rides on one side's wheels. */
  private readLean(v: Vehicle): boolean {
    try {
      if (v.destroyed || !v.body.isValid()) return false;
      _q.copy(v.quaternion);
      _right.set(1, 0, 0).applyQuaternion(_q);
      const roll = -_right.y; // >0: +x side low, <0: -x side low
      const up = v.upright;
      let pos = 0, neg = 0;
      for (let i = 0; i < 4; i++) {
        if (!v.ctrl.wheelIsInContact(i)) continue;
        if (i % 2 === 0) pos++; else neg++;
      }
      const oneSide = (pos === 2 && neg === 0) || (neg === 2 && pos === 0);
      const side = oneSide ? (pos === 2 ? 1 : -1) : roll >= 0 ? 1 : -1;
      const speed = Math.abs(v.speed);
      // Full throttle knocks the lean out: demand a much bigger roll to count.
      const need = Math.abs(v.input.throttle) > 0.65 ? 0.3 : 0.13;
      const lean = oneSide && Math.abs(roll) > 0.08
        || Math.abs(roll) > need
        || (v.slip > 0.45 && Math.abs(roll) > 0.09 && Math.abs(v.input.steer) > 0.35 && speed > 4);
      if (lean && up < 0.45 && speed > 8 && this.game.time - this.lastCrashT > 5) {
        this.lastCrashT = this.game.time;
        this.crashed = true;
        this.game.wanted.addHeat(10);
        this.game.hud.toast('LAID IT DOWN', 'Crash over 8 m/s - heat +10');
      }
      this.lastLeanRoll = roll;
      return lean ? (this.leanSide = side, true) : false;
    } catch { return false; }
  }

  private stepHold(d: number) {
    const v = this.holdCar;
    if (!this.active || !v || v.destroyed) { if (this.active) this.end(false, 'Car lost'); return; }
    if (this.waitingEnter) {
      if (this.game.player.vehicle === v) { this.waitingEnter = false; this.game.hud.toast('LEAN IT', 'Steer hard to lean - ease off throttle to hold it'); }
      else this.setHud('ONE-WHEEL HOLD - get in the pink car');
      return;
    }
    if (this.game.player.vehicle !== v) { this.end(false, 'Out of the car'); return; }
    this.attemptT += d;
    if (this.attemptT > WINDOW) { this.end(false, 'Attempt expired'); return; }
    const wasLeaning = this.leaning;
    this.leaning = this.readLean(v);
    if (this.crashed) { this.crashed = false; this.end(false, 'Laid it down'); return; }
    if (this.leaning) {
      this.leanStreak += d; this.flatT = 0;
      this.sides |= this.leanSide > 0 ? 1 : 2;
      this.held += d;
      if (this.held >= GOAL) { this.end(true, ''); return; }
    } else if (wasLeaning && this.leanStreak > 0.5) {
      // Dropped back to flat wheels: lose 10 s of hold.
      this.flatT += d;
      if (this.flatT > 0.4) {
        this.held = Math.max(0, this.held - DROP_PENALTY);
        this.leanStreak = 0; this.flatT = 0;
        this.game.hud.toast('FLAT WHEELS', `-${DROP_PENALTY}s - lean it again`);
      }
    } else {
      this.leanStreak = 0; this.flatT = 0;
    }
    // Feedback: ring + beam follow the car only while leaning.
    if (this.leaning) {
      const p = v.position;
      this.ring?.set(p.x, 0.06, p.z, 2.2);
      this.ring?.setColor(this.leanSide > 0 ? 0xff4fa3 : 0x35e0ff);
      this.beam?.setTRS(p.x, 0, p.z, 1.4, 7, 1.4);
      this.beam?.setColor(this.leanSide > 0 ? 0xff4fa3 : 0x35e0ff);
      this.beam?.setVisible(true);
    } else {
      this.beam?.setVisible(false);
      this.ring?.set(SX, 0.06, CZ, 2.6);
    }
    const throttleWarn = this.leaning && Math.abs(v.input.throttle) > 0.65 ? ' - EASE OFF THROTTLE!' : '';
    this.setHud(`LEAN HOLD ${Math.floor(this.held)}/${GOAL}s - ${this.sides === 3 ? 'BOTH SIDES' : this.leaning ? (this.leanSide > 0 ? 'RIGHT SIDE' : 'LEFT SIDE') : 'STEER HARD TO LEAN'}${throttleWarn}`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    this.game.frameBlips.push(this.blip);
    const nearSpot = (() => {
      const p = this.game.player.position;
      return (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 144;
    })();
    const interact = (this.game as any).interact;
    if (!this.active && interact && !this.game.dead && this.isOpen()) {
      interact.offer({
        id: 'one-wheel-hold-start', x: SX, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
        label: `One-Wheel Hold - lean it, 20s pays ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    } else if (!this.active && interact && !this.game.dead && nearSpot) {
      interact.offer({
        id: 'one-wheel-hold-closed', x: SX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
        label: `One-Wheel Hold opens ${OPEN_FROM}:00 - ${OPEN_TO}:00`,
        act: () => {},
      });
    }
    if (this.active) {
      const v = this.holdCar;
      if (v && interact && !v.destroyed) {
        const p = v.position;
        interact.offer({
          id: 'one-wheel-hold-stop', x: p.x, y: 1, z: p.z, r: 6, priority: 6, vehicleOk: true,
          label: `Bank early - ${Math.floor(this.held)}/${GOAL}s held`,
          act: () => this.stop(),
        });
      }
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { // lean check 10 Hz only, while a hold is live
        this.checkAcc = 0;
        this.stepHold(0.1);
      }
    } else {
      this.setHud(nearSpot && this.isOpen() ? `LEAN HOLD - steer hard to lean, 20s pays ${PAY.gig} dollars` : '');
      void hour;
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, held: Math.floor(this.held), goal: GOAL, sides: this.sides, leaning: this.leaning, roll: Number(this.lastLeanRoll.toFixed(3)), open: this.isOpen(), best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && this.game.vehicles.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove(); this.beam?.remove();
    this.cones?.dispose();
    this.ring = null; this.beam = null; this.cones = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).oneWheelHold;
  }
}
