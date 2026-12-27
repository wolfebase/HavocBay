import type RAPIER from '@dimforge/rapier3d-compat';

/**
 * How the car under the PLAYER drives. (AI cars keep the plain model in Vehicle.fixedUpdate: grip on rails, cheap, what Driver.ts is tuned for.)
 * Rapier still does the suspension and the tyre forces; this decides, 60 times a second, what each axle can hold:
 *  - tyres: sideways force builds up with slip and saturates (soft side stiffness + a friction limit), so a car leans on its tyres,
 *    runs wide when it is too fast and lets go gradually. Weight transfer comes from the suspension load on each wheel.
 *  - drift: handbrake + steer (or power in a tail-happy car) puts the rear in a slide. In a slide the steering sets the ANGLE of the
 *    car: hold it, deepen it with gas, steer the other way to link the next one, let go of the stick or the gas to catch it.
 *  - character: one profile per class (ladder below), scaled by spec.grip, so tyre upgrades still count.
 * Off: ?feel=0 (old handling). Numbers: node tools/drive-bench/run.mjs. See docs/ARCHITECTURE.md "Driving".
 */
type Spec = { mass: number; hx: number; hz: number; grip: number; topSpeed: number; enginePower: number; wheelZf: number; wheelZr: number };

export interface FeelProfile {
  name: string;
  /** sideways grip as a share of spec.grip (front), rear bonus on top */ side: number; rear: number;
  /** how quickly the tyres bite: 0.05 soft .. 0.3 kart */ bite: number;
  /** grip left in a slide, share of the front grip */ slide: number;
  /** drift angle at full steer, rad */ angle: number;
  /** how much full gas in a bend loosens the rear, 0..1 */ power: number;
  /** steering speed, 1/s */ quick: number;
  /** brakes, x the plain model */ brake: number;
  /** extra body roll / dive (torque per m/s2 and kg) */ lean: number;
}
const P = (name: string, side: number, rear: number, bite: number, slide: number, angle: number, power: number, quick: number, brake: number, lean: number): FeelProfile => ({ name, side, rear, bite, slide, angle, power, quick, brake, lean });
const COMPACT = P('compact', 0.62, 1.12, 0.17, 0.62, 0.52, 0, 8, 0.95, 0.03);
const SPORT = P('sport', 0.6, 1.08, 0.19, 0.66, 0.62, 0.22, 8, 1.0, 0.01);
const MUSCLE = P('muscle', 0.62, 1.0, 0.12, 0.62, 0.72, 0.45, 6, 0.85, 0.06);
const RACE = P('race', 0.6, 1.15, 0.26, 0.7, 0.5, 0.1, 9.5, 1.1, 0);
const STANDARD = P('standard', 0.62, 1.1, 0.13, 0.64, 0.55, 0.1, 6.5, 0.9, 0.05);
const SUV = P('suv', 0.58, 1.12, 0.11, 0.64, 0.48, 0.05, 5.5, 0.85, 0.05);
const HEAVY = P('heavy', 0.54, 1.18, 0.08, 0.7, 0.36, 0, 4.5, 0.75, 0.03);
const BY_KIND: Record<string, FeelProfile> = {
  sports: SPORT, 'sedan-sports': SPORT, police: SPORT, 'hatchback-sports': COMPACT, muscle: MUSCLE, race: RACE, 'race-future': RACE, suv: SUV, 'suv-luxury': SUV, van: SUV,
};
export function feelProfile(kind: string, mass: number): FeelProfile { return BY_KIND[kind] ?? (mass >= 3000 ? HEAVY : STANDARD); }

export const FEEL = {
  on: (() => { try { return new URLSearchParams(location.search).get('feel') !== '0'; } catch { return true; } })(),
  /** the autopilot is at the wheel (set by Autopilot): more grip, no power slides */
  auto: false,
  /** 0 dry .. 1 soaked road */
  wet: 0,
  /** drift help for the player (HandlingAssist switch); off = a slide can spin you */
  assist: true,
};

const G = 22; // world gravity
const BAR = 0.06; // anti-roll bar, same unit as FeelProfile.lean
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const wrap = (a: number) => (a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a);
const _t = { x: 0, y: 0, z: 0 };

/** Per car state; made when the player first gets in. */
export class DriveFeel {
  readonly p: FeelProfile;
  /** 0 grip .. 1 full slide */ drift = 0;
  /** slip angle (rad): where the car travels minus where it points; + = travelling to its left */ beta = 0;
  /** m/s2, smoothed: along the car (+ = speeding up) and to its left */ accLong = 0; accLat = 0;
  /** yaw rate, rad/s, + = left */ yawRate = 0;
  /** how fast the way it travels turns, rad/s, + = left */ turnRate = 0;
  private course = 0; private lu = 0; private fresh = true;
  constructor(kind: string, mass: number) { this.p = feelProfile(kind, mass); }

  /** the player just got in, or the car was teleported */
  reset() { this.fresh = true; this.drift = 0; this.turnRate = 0; this.accLong = this.accLat = 0; }

  /** wheel angle (rad, + = right) the front axle wants for a steer input of -1..1 */
  steerFor(steer: number, u: number, s: Spec): number {
    const sp = Math.abs(u), L = s.wheelZf + s.wheelZr, a = this.p.side * s.grip * G;
    // the angle that asks for all the grip there is at this speed, plus the slip the tyre needs to give it: never more, so no dead plough at speed
    const need = Math.atan((L * a) / Math.max(20, sp * sp)) * 1.02 + a / (this.p.bite * 260 + sp * 6);
    let d = steer * Math.min(0.6, need);
    if (this.drift > 0.02 && u > 3) d = d * (1 - 0.55 * this.drift) - clamp(this.beta, -0.6, 0.6) * this.drift; // front wheels look where the car goes
    return clamp(d, -0.7, 0.7);
  }

  /**
   * Before ctrl.updateVehicle(): sets the friction of all four wheels and turns the body. fx,fz = forward (flat), vx,vz = velocity.
   */
  step(dt: number, body: RAPIER.RigidBody, ctrl: RAPIER.DynamicRayCastVehicleController, s: Spec, fx: number, fz: number, vx: number, vz: number, steer: number, throttle: number, handbrake: boolean, grounded: number) {
    const p = this.p, u = vx * fx + vz * fz, w = vx * fz - vz * fx, sp = Math.hypot(vx, vz); // w: to the car's left (+X local)
    const av = body.angvel(), r = (this.yawRate = av.y);
    const course = sp > 2 ? Math.atan2(vx, vz) : this.course;
    if (this.fresh) { this.fresh = false; this.course = course; this.lu = u; }
    this.turnRate += (clamp(wrap(course - this.course) / dt, -4, 4) - this.turnRate) * 0.3; this.course = course;
    this.accLong += (clamp((u - this.lu) / dt, -40, 40) - this.accLong) * 0.15; this.lu = u;
    this.accLat += (this.turnRate * sp - this.accLat) * 0.3;
    const beta = (this.beta = u > 2 ? Math.atan2(w, u) : 0), ab = Math.abs(beta), as = Math.abs(steer);

    // ---- slide or grip?
    const roll = grounded >= 2 && u > 5;
    let want = 0;
    if (roll && !FEEL.auto) {
      if (handbrake && (as > 0.1 || ab > 0.15)) want = 1;
      else if (this.drift > 0.3 && throttle > 0.2 && (as > 0.15 || ab > 0.2)) want = 1; // held on the gas
      else if (p.power > 0 && throttle > 0.9 && as > 0.6 && u < s.topSpeed * 0.42 && this.drift + ab > 0.14 / (0.3 + p.power)) want = 1; // power slide
    } else if (roll && (p === SPORT || p === MUSCLE || p === RACE || p === COMPACT) && u > 7.5 && u < 12 && Math.abs(this.turnRate) > (this.drift > 0.2 ? 0.45 : 0.65)) want = 0.75; // the demo driver hangs the tail out a little in town corners
    this.drift += (want - this.drift) * Math.min(1, (want > this.drift ? 14 : 3.2) * dt);
    if (this.drift < 0.01) this.drift = 0;
    const D = this.drift;

    // ---- what each axle holds
    const auto = FEEL.auto ? 1.25 : 1; // the demo driver steers for grip: it gets a little more
    const front = s.grip * p.side * auto * (1 - 0.13 * FEEL.wet), loose = 1 - p.power * 0.35 * Math.max(0, throttle) * as * clamp(1 - u / (s.topSpeed * 0.6), 0, 1);
    const gF = front * (1 - 0.18 * D), gR = front * (p.rear * (FEEL.auto ? 1.05 : loose) * (1 - D) + (FEEL.auto ? 1 : p.slide) * D);
    const slow = clamp(1 - sp / 7, 0, 1); // parking speed: plain full bite, no creeping sideways on a slope
    const kF = p.bite + (1 - p.bite) * slow, kR = p.bite * 1.25 + (1 - p.bite * 1.25) * slow;
    // braking and pulling need the old hold along the car; only the sideways part gets the new limit
    for (let i = 0; i < 4; i++) {
      ctrl.setWheelFrictionSlip(i, (i < 2 ? gF : gR) + (s.grip - front) * slow);
      ctrl.setWheelSideFrictionStiffness(i, (i < 2 ? kF : kR) * (FEEL.auto ? 1 - 0.7 * D : 1));
    }
    if (!roll) return;

    // ---- turning the body
    const I = (s.mass / 3) * (s.hx * s.hx + s.hz * s.hz) * 1.1;
    let tq = 0;
    if (D > 0.02) {
      let aim = 0;
      if (FEEL.auto) aim = clamp(-this.turnRate * 0.32, -0.4, 0.4);
      else if (handbrake) aim = steer * (p.angle + 0.35);
      else if (throttle > 0.2) aim = as > 0.15 ? steer * p.angle * (0.8 + 0.2 * throttle) : clamp(beta, -0.2, 0.2);
      const k = handbrake ? 3.4 : 4.2, wantR = this.turnRate - clamp(k * (aim - beta), -3.2, 3.2);
      tq = clamp((wantR - r) * 9, -26, 26) * D * (FEEL.assist || handbrake ? 1 : 0.45);
    }
    // grip: the tail never comes round by itself
    if (FEEL.assist && ab > 0.12) tq += clamp((beta * 5 + (this.turnRate - r) * 3), -14, 14) * (1 - D);
    _t.x = 0; _t.y = tq * I * dt; _t.z = 0;
    // body lean: out of the bend, nose down on the brakes (the suspension takes it up)
    if (grounded >= 3) {
      // lean shows in ordinary bends, then an anti-roll bar takes over: unlimited, a hatchback leaned 13 degrees and sat 6 cm low (drive-bench lean)
      const al = this.accLat, roll = clamp(al, -10, 10) * p.lean - (al - clamp(al, -13, 13)) * BAR;
      const kr = -roll * s.mass * dt, kp = -clamp(this.accLong, -20, 20) * p.lean * s.mass * 1.2 * dt;
      _t.x += fx * kr * -1 + fz * kp; _t.z += fz * kr * -1 - fx * kp;
    }
    if (_t.x !== 0 || _t.y !== 0 || _t.z !== 0) body.applyTorqueImpulse(_t, true);
    // a slide on the gas keeps its speed: give back most of what the sideways tyres eat, less the faster it goes
    if (D > 0.3 && throttle > 0.3 && !handbrake && ab > 0.1) {
      const back = Math.min(1, Math.sin(ab) * 1.15) * front * p.slide * G * 0.8 * clamp(1.25 - sp / (s.topSpeed * 0.55), 0, 1) * D * throttle * s.mass * dt;
      _t.x = (vx / sp) * back; _t.y = 0; _t.z = (vz / sp) * back;
      body.applyImpulse(_t, true);
    }
  }
}
