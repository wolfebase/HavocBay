import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { buildPlane, charPlane, type PlaneId, type PlaneModel, type Livery } from './PlaneModels';
import { waterHeight } from './Boat';

// =====================================================================================================================
//  FLIGHT MODEL TUNING — everything you may want to tweak lives in this block (world gravity is 22 m/s^2, see Game.ts)
// =====================================================================================================================
export const FM = {
  G: 22,
  /** lift coefficient at zero AoA and lift slope per radian (stall AoA = (clMax - CL0) / CLA) */
  CL0: 0.25, CLA: 5.0,
  /** induced drag as a fraction of lift acceleration */
  INDUCED: 0.06,
  /** sideslip: lateral velocity kill rate (1/s per 30 m/s) and weathervane yaw gain (rad/s per rad) */
  SIDE: 1.8, KBETA: 1.8,
  /** pitch is an AoA command: gain (rad/s per rad of AoA error); PUSH = fraction of the stall AoA reachable with full forward stick */
  KP: 5, PUSH: 0.45,
  /** keyboard pitch ramp (stick units per second up / back to centre) */
  KB_RAMP: 1.3, KB_CENTER: 3,
  /** coordinated-turn feed-forward (0 = off, 1 = nose follows the lift-vector turn exactly) */
  COORD: 0.8,
  /** flight-path-angle convergence rate (1/s) toward the throttle-determined climb angle when the stick is released */
  GAMMA_K: 0.5,
  /** extra drag coefficient while SPACE (airbrake) is held in the air */
  AIRBRAKE: 0.0012,
  /** auto-level roll gain when no roll input (rad/s per rad of bank) */
  LEVEL: 2.0,
  /** bank angle (rad) reached with A/D held */
  MAX_BANK: 1.0,
  /** landing gear: spring (1/s^2 per m of compression), damper (1/s), rest compression (m) */
  SPRING: 100, DAMP: 14, REST: 0.22,
  LAT_FRIC: 10, ROLL_RES: 0.6, BRAKE: 16, NOSE_STEER: 0.5,
  /** float buoyancy: spring, damper, rest draft */
  BUOY_K: 88, BUOY_C: 10, BUOY_REST: 0.25,
  /** impact: per-step velocity change (minus 2 m/s of normal accel) above FREE starts hurting; KILL = instant wreck */
  IMPACT_FREE: 10, IMPACT_DMG: 6.5, IMPACT_KILL: 34,
  RESPAWN_S: 90, MAX_ALT: 650,
  MOUSE_SENS: 0.0035,
  /** ArrowDown / mouse back = pull up (flight-sim style). Set false to flip. */
  INVERT_PITCH: true,
};

export interface Gear { x: number; y: number; z: number; L: number; kind: 'wheel' | 'float'; steer?: boolean; brake?: boolean; share?: number }
export interface PlaneDef {
  id: PlaneId; name: string; sound: 'prop' | 'jet';
  /** stall speed (m/s) at max lift, top speed (m/s), static thrust (m/s^2), max lift coeff */
  vs: number; vmax: number; thrust: number; clMax: number;
  /** control rates (rad/s) at full authority */
  pitch: number; roll: number; yaw: number;
  colliders: { h: [number, number, number]; at: [number, number, number] }[];
  density: number;
  gear: Gear[];
  camDist: number;
  cannon: boolean; seaplane: boolean;
  /** lateral distance from the centreline where the pilot steps out */
  exitX: number;
  /** vertical offset from body origin to the ground contact points at rest (for spawning) */
  restY: number;
}
const wheel = (x: number, y: number, z: number, L: number, o: Partial<Gear> = {}): Gear => ({ x, y, z, L, kind: 'wheel', ...o });
export const PLANE_DEFS: Record<PlaneId, PlaneDef> = {
  kestrel: {
    id: 'kestrel', name: 'Kestrel', sound: 'prop', vs: 30, vmax: 80, thrust: 15, clMax: 1.4, pitch: 1.7, roll: 3.4, yaw: 0.9,
    colliders: [{ h: [0.5, 0.5, 2.6], at: [0, 0, -0.6] }, { h: [4.3, 0.1, 0.85], at: [0, -0.2, -0.6] }],
    density: 65, gear: [wheel(0, -0.45, 1.6, 0.75, { steer: true }), wheel(-1.0, -0.45, -1.0, 0.75, { brake: true }), wheel(1.0, -0.45, -1.0, 0.75, { brake: true })],
    camDist: 9, cannon: false, seaplane: false, exitX: 5.4, restY: 0.98,
  },
  pelican: {
    id: 'pelican', name: 'Pelican', sound: 'prop', vs: 29, vmax: 62, thrust: 9, clMax: 1.5, pitch: 1.1, roll: 1.7, yaw: 0.7,
    colliders: [{ h: [0.9, 0.85, 4.8], at: [0, 0, -0.3] }, { h: [7.5, 0.14, 1.3], at: [0, 1.3, 0.4] }, { h: [0.35, 0.4, 2.8], at: [-2.6, -1.15, 0] }, { h: [0.35, 0.4, 2.8], at: [2.6, -1.15, 0] }],
    density: 45,
    gear: [-2.0, 2.0].flatMap((z) => [-2.6, 2.6].map((x) => ({ x, y: -1.0, z, L: 0.78, kind: 'float' as const, share: 0.25 }))),
    camDist: 12, cannon: false, seaplane: true, exitX: 8.8, restY: 1.56,
  },
  arrow: {
    id: 'arrow', name: 'Arrow', sound: 'jet', vs: 44, vmax: 125, thrust: 13, clMax: 1.25, pitch: 2.0, roll: 4.2, yaw: 0.8,
    colliders: [{ h: [0.7, 0.65, 4.6], at: [0, 0, 0] }, { h: [4.0, 0.1, 1.8], at: [0, -0.2, -1.3] }],
    density: 55, gear: [wheel(0, -0.6, 2.3, 0.88, { steer: true }), wheel(-1.2, -0.6, -1.6, 0.88, { brake: true }), wheel(1.2, -0.6, -1.6, 0.88, { brake: true })],
    camDist: 10, cannon: true, seaplane: false, exitX: 5.0, restY: 1.26,
  },
};

// =====================================================================================================================
//  procedural engine audio (no assets): looped AudioBuffers fed to the shared AudioEngine
// =====================================================================================================================
const bufs: Partial<Record<'prop' | 'jet' | 'wind', AudioBuffer>> = {};
function makeBuf(ctx: AudioContext, secs: number, fn: (t: number, i: number) => number) {
  const sr = ctx.sampleRate, n = Math.floor(secs * sr), f = Math.floor(0.05 * sr);
  const b = ctx.createBuffer(1, n, sr), d = b.getChannelData(0), tmp = new Float32Array(n + f);
  for (let i = 0; i < n + f; i++) tmp[i] = fn(i / sr, i);
  for (let i = 0; i < n; i++) d[i] = i < f ? tmp[i] * (i / f) + tmp[n + i] * (1 - i / f) : tmp[i];
  return b;
}
export function loopBuffer(ctx: AudioContext, kind: 'prop' | 'jet' | 'wind'): AudioBuffer {
  let b = bufs[kind];
  if (b) return b;
  let lp = 0, lp2 = 0;
  if (kind === 'prop') {
    const f0 = 44;
    b = makeBuf(ctx, 0.5, (t) => {
      let s = 0; for (let h = 1; h <= 9; h++) s += Math.sin(2 * Math.PI * h * f0 * t + h * 0.7) / Math.pow(h, 1.15);
      lp += (Math.random() * 2 - 1 - lp) * 0.2;
      return (s * 0.5 + lp * 0.45) * (0.8 + 0.2 * Math.sin(2 * Math.PI * 2 * f0 * t));
    });
  } else if (kind === 'jet') {
    b = makeBuf(ctx, 1.5, (t) => { lp += (Math.random() * 2 - 1 - lp) * 0.35; lp2 += (lp - lp2) * 0.5; return lp * 0.6 + lp2 * 0.6 + Math.sin(2 * Math.PI * 62 * t) * 0.12; });
  } else b = makeBuf(ctx, 1.2, () => { lp += (Math.random() * 2 - 1 - lp) * 0.7; return lp; });
  return (bufs[kind] = b);
}
/** positional (or ambient) procedural loop with the same retry pattern as RotorSound */
export class LoopSound {
  private h: any = null;
  private retry = 0;
  constructor(private kind: 'prop' | 'jet' | 'wind', private positional = true, private filter = 0) {}
  update(game: Game, pos: THREE.Vector3 | null, vol: number, rate: number, dt: number, filterHz = 0) {
    const eng = (game as any).audio?.eng;
    if (!eng?.loop || !eng.ctx || eng.ctx.state !== 'running') return;
    if (!this.h?.alive) {
      if (vol < 0.01) return;
      this.retry -= dt;
      if (this.retry > 0) return;
      this.retry = 1;
      this.h = eng.loop(loopBuffer(eng.ctx, this.kind), { volume: 0, rate, position: this.positional && pos ? pos : undefined, filter: this.filter || undefined });
      if (!this.h?.alive) return;
    }
    if (pos && this.positional) this.h.setPosition(pos);
    this.h.setVolume(vol, 0.12);
    this.h.setRate(rate, 0.12);
    if (filterHz) this.h.setFilter(filterHz, 0.12);
  }
  stop() { this.h?.stop?.(); this.h = null; }
}

// =====================================================================================================================
//  Plane: dynamic Rapier body + procedural model + flight model
// =====================================================================================================================
const UPV = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion();
const _f = new THREE.Vector3(), _u = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3(), _vh = new THREE.Vector3();
const _P = new THREE.Vector3(), _w = new THREE.Vector3(), _L = new THREE.Vector3(), _wf = new THREE.Vector3(), _sd = new THREE.Vector3();
const RAY = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
const FIXED_ONLY = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
const clamp = THREE.MathUtils.clamp;

/** pitch +1 = nose up; roll = continuous acro roll rate (+1 right); bank = bank-angle command (+1 = max bank right); yaw +1 = left */
export interface PlaneInput { pitch: number; roll: number; bank: number; yaw: number; brake: boolean; boost: boolean }

export class Plane {
  model: PlaneModel;
  body!: RAPIER.RigidBody;
  def: PlaneDef;
  health = 100;
  readonly maxHealth = 100;
  state: 'parked' | 'wreck' | 'gone' = 'parked';
  throttle = 0;
  rpm = 0;
  input: PlaneInput = { pitch: 0, roll: 0, bank: 0, yaw: 0, brake: false, boost: false };
  position = new THREE.Vector3();
  speed = 0; vspeed = 0; airspeed = 0;
  grounded = false; onWater = false;
  stall = 0; alpha = 0;
  wreckT = 0; respawnT = 0; fxT = 0;
  charred = false;
  /** flight telemetry for stunts: angular velocity in body axes (rad/s) */
  wLocal = new THREE.Vector3();
  euler = { pitch: 0, bank: 0 };
  private prevV = new THREE.Vector3();
  private hasPrev = false;
  private shares: number[] = [];
  private comLocalY = 0;
  private spin = 0; private wheelsUp = false;
  readonly sound: LoopSound;
  lastImpact = 0;
  holdHdg = 0;

  constructor(public game: Game, id: PlaneId, public home: THREE.Vector3, public homeYaw: number, public livery: Livery = 'red') {
    this.def = PLANE_DEFS[id];
    this.model = buildPlane(id, livery);
    this.sound = new LoopSound(this.def.sound, true, this.def.sound === 'jet' ? 2500 : 0);
    this.spawn();
  }
  get name() { return this.def.name; }
  get yaw() { _f.set(0, 0, 1).applyQuaternion(this.model.group.quaternion); return Math.atan2(_f.x, _f.z); }

  spawn() {
    const g = this.game, w = g.world, d = this.def;
    if (this.charred) { g.gfx.scene.remove(this.model.group); this.model.dispose(); this.model = buildPlane(d.id, this.livery); this.charred = false; }
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(this.home.x, this.home.y + d.restY + 0.03, this.home.z)
      .setRotation({ x: 0, y: Math.sin(this.homeYaw / 2), z: 0, w: Math.cos(this.homeYaw / 2) }).setLinearDamping(0).setAngularDamping(0.6).setCanSleep(true));
    for (const c of d.colliders) w.createCollider(RAPIER.ColliderDesc.cuboid(...c.h).setTranslation(...c.at).setDensity(d.density).setFriction(0.5).setRestitution(0.05), this.body);
    // static load share per gear point: barycentric position of the centre of mass among 3 points, else explicit / equal
    const com = this.body.localCom(), gr = d.gear;
    this.comLocalY = com.y;
    this.shares = gr.map((x) => x.share ?? 1 / gr.length);
    if (gr.length === 3 && gr.every((x) => x.share === undefined)) {
      const [a, b, c] = gr, den = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      if (Math.abs(den) > 1e-4) {
        const s0 = ((b.z - c.z) * (com.x - c.x) + (c.x - b.x) * (com.z - c.z)) / den, s1 = ((c.z - a.z) * (com.x - c.x) + (a.x - c.x) * (com.z - c.z)) / den;
        const s = [Math.max(0.05, s0), Math.max(0.05, s1), Math.max(0.05, 1 - s0 - s1)], sum = s[0] + s[1] + s[2];
        this.shares = s.map((x) => x / sum);
      }
    }
    this.health = this.maxHealth; this.state = 'parked'; this.throttle = 0; this.rpm = 0; this.hasPrev = false; this.stall = 0;
    this.model.group.visible = true;
    g.gfx.scene.add(this.model.group);
    this.sync();
  }
  sync() {
    const t = this.body.translation(), r = this.body.rotation();
    this.position.set(t.x, t.y, t.z);
    this.model.group.position.copy(this.position);
    this.model.group.quaternion.set(r.x, r.y, r.z, r.w);
  }
  damage(n: number) { if (this.state === 'parked') this.health -= n; }
  wake() { this.body.wakeUp(); }
  removeBody() { this.game.world.removeRigidBody(this.body); }
  char() { charPlane(this.model); this.charred = true; this.sound.stop(); }
  dispose() { this.sound.stop(); this.game.gfx.scene.remove(this.model.group); this.model.dispose(); if (this.state !== 'gone') this.removeBody(); }

  // ------------------------------------------------------------------------------------------------ physics step
  step(dt: number, flown: boolean) {
    if (this.state !== 'parked') return;
    const g = this.game, b = this.body, d = this.def;
    if (!flown && b.isSleeping() && this.throttle < 0.02) { this.speed = 0; this.airspeed = 0; this.hasPrev = false; return; }
    const m = b.mass(), t = b.translation(), r = b.rotation(), lv = b.linvel(), av = b.angvel();
    _q.set(r.x, r.y, r.z, r.w);
    _f.set(0, 0, 1).applyQuaternion(_q); _u.set(0, 1, 0).applyQuaternion(_q); _r.set(-1, 0, 0).applyQuaternion(_q);
    _v.set(lv.x, lv.y, lv.z);
    const s = _v.length(), vf = _v.dot(_f), vu = _v.dot(_u), vr = _v.dot(_r);
    this.speed = s; this.airspeed = Math.max(0, vf); this.vspeed = lv.y;
    this.position.set(t.x, t.y, t.z);
    const inp = this.input, wake = flown;

    // ---- impact detection: sudden velocity change between consecutive steps
    if (this.hasPrev) {
      const dv = Math.max(0, _vh.copy(_v).sub(this.prevV).length() - 2);
      if (dv > FM.IMPACT_FREE) {
        const soft = this.onWater && d.seaplane ? 0.5 : 1;
        this.health -= dv >= FM.IMPACT_KILL ? 999 : (dv - FM.IMPACT_FREE) * FM.IMPACT_DMG * soft;
        this.lastImpact = dv; g.shake += Math.min(0.25, dv * 0.012);
      }
    }
    this.prevV.copy(_v); this.hasPrev = true;
    const alive = this.health > 0;
    if (!alive) this.throttle = 0;

    // ---- gear: springs + friction (+ float buoyancy). Computes grounded / onWater
    let contacts = 0, wet = 0;
    const comY = t.y + this.comLocalY;
    const steerAng = inp.yaw * FM.NOSE_STEER * clamp(1.3 - s / 45, 0.25, 1) * (flown ? 1 : 0);
    for (let i = 0; i < d.gear.length; i++) {
      const gr = d.gear[i], mw = m * this.shares[i];
      _P.set(gr.x, gr.y, gr.z).applyQuaternion(_q).add(_w.set(t.x, t.y, t.z));
      RAY.origin = { x: _P.x, y: _P.y, z: _P.z };
      const hit = g.world.castRay(RAY, gr.L, true, undefined, undefined, undefined, b, FIXED_ONLY);
      const vp = b.velocityAtPoint(_P);
      // wheel basis: forward flattened (+ nose steering), lateral
      _wf.set(_f.x, 0, _f.z); if (_wf.lengthSq() < 1e-4) _wf.set(_u.x, 0, _u.z); _wf.normalize();
      if (gr.steer && steerAng) _wf.applyAxisAngle(UPV, steerAng);
      _sd.set(_wf.z, 0, -_wf.x);
      const vlat = vp.x * _sd.x + vp.z * _sd.z, vlong = vp.x * _wf.x + vp.z * _wf.z;
      if (hit) {
        const comp = gr.L - hit.timeOfImpact;
        contacts++;
        const F = clamp(mw * (FM.SPRING * comp - FM.DAMP * vp.y), 0, mw * FM.G * 8);
        const cy = _P.y - hit.timeOfImpact;
        b.applyImpulseAtPoint({ x: 0, y: F * dt, z: 0 }, { x: _P.x, y: cy, z: _P.z }, wake);
        const grip = Math.min(1, FM.LAT_FRIC * dt);
        let jl = 0;
        if (gr.kind === 'float') jl = -clamp(vlong, -1.5 * dt, 1.5 * dt); // hull dragging on land
        else {
          jl = -clamp(vlong, -FM.ROLL_RES * dt, FM.ROLL_RES * dt);
          if (inp.brake && gr.brake) jl = -clamp(vlong, -FM.BRAKE * dt, FM.BRAKE * dt);
        }
        b.applyImpulseAtPoint({ x: (-vlat * grip * _sd.x + jl * _wf.x) * mw, y: 0, z: (-vlat * grip * _sd.z + jl * _wf.z) * mw }, { x: _P.x, y: comY, z: _P.z }, wake); // horizontal friction acts at CG height (no brake-dive / roll coupling)
      }
      if (gr.kind === 'float' && g.city.isWater(_P.x, _P.z)) {
        const bottom = _P.y - (gr.L - FM.REST);
        const depth = waterHeight(_P.x, _P.z, g.time) - bottom;
        if (depth > 0) {
          wet++;
          const F = clamp(mw * (FM.BUOY_K * clamp(depth, 0, 1.2) - FM.BUOY_C * vp.y), 0, mw * FM.G * 5);
          b.applyImpulseAtPoint({ x: 0, y: F * dt, z: 0 }, { x: _P.x, y: bottom, z: _P.z }, wake);
          const k = clamp(depth / FM.BUOY_REST, 0, 1), grip = Math.min(1, 3.5 * dt * k), dec = (1.2 + 0.04 * Math.abs(vlong)) * k * dt, dr = -clamp(vlong, -dec, dec);
          b.applyImpulseAtPoint({ x: (-vlat * grip * _sd.x + dr * _wf.x) * mw, y: 0, z: (-vlat * grip * _sd.z + dr * _wf.z) * mw }, { x: _P.x, y: comY, z: _P.z }, wake);
        }
      }
    }
    this.grounded = contacts > 0 || wet > 0; this.onWater = wet > 0;
    // non-floating planes in water are lost
    if (!d.seaplane && alive && t.y < -0.2 && g.city.isWater(t.x, t.z)) this.health = 0;

    // ---- aerodynamics
    const cd = 0.45 * d.thrust / (d.vmax * d.vmax), brk = inp.brake && !this.grounded ? FM.AIRBRAKE : 0;
    const aTnow = this.throttle * d.thrust * (inp.boost ? 1.35 : 1) * (1 - 0.55 * clamp(vf / d.vmax, 0, 1.3));
    const k = FM.G / (d.vs * d.vs * d.clMax), aS = (d.clMax - FM.CL0) / FM.CLA;
    const alpha = s > 4 ? Math.atan2(-vu, vf) : 0, beta = s > 4 ? Math.atan2(vr, vf) : 0;
    this.alpha = alpha;
    if (s > 0.5) {
      _vh.copy(_v).multiplyScalar(1 / s);
      let CL = clamp(FM.CL0 + FM.CLA * alpha, -d.clMax * 0.8, d.clMax);
      if (alpha > aS) CL *= 1 - clamp((alpha - aS) / 0.25, 0, 1) * 0.6;
      const stallK = 1 - 0.55 * this.stall;
      const aL = k * s * s * CL * stallK;
      _L.copy(_u).addScaledVector(_vh, -_u.dot(_vh));
      if (_L.lengthSq() > 1e-4) { _L.normalize(); b.applyImpulse({ x: _L.x * m * aL * dt, y: _L.y * m * aL * dt, z: _L.z * m * aL * dt }, wake); }
      const aD = (cd + brk) * s * s + FM.INDUCED * Math.abs(aL) * Math.abs(CL) * 0.5 + (s > d.vmax * 1.4 ? (s - d.vmax * 1.4) * 0.8 : 0);
      b.applyImpulse({ x: -_vh.x * m * aD * dt, y: -_vh.y * m * aD * dt, z: -_vh.z * m * aD * dt }, wake);
      // sideslip kill (fin side force)
      const ks = Math.min(1, FM.SIDE * (0.3 + s / 30) * dt);
      b.applyImpulse({ x: -vr * ks * m * _r.x, y: -vr * ks * m * _r.y, z: -vr * ks * m * _r.z }, wake);
    }
    // ---- thrust
    this.rpm += (this.throttle - this.rpm) * Math.min(1, 2.2 * dt);
    if (alive && this.throttle > 0.001) {
      const ceil = clamp(1 - (t.y - FM.MAX_ALT) / 150, 0, 1);
      const aT = aTnow * ceil;
      b.applyImpulse({ x: _f.x * m * aT * dt, y: _f.y * m * aT * dt, z: _f.z * m * aT * dt }, wake);
    }

    // ---- attitude control: build a target angular velocity in body axes, blend toward it, write back
    _qi.copy(_q).invert();
    const wl = _w.set(av.x, av.y, av.z).applyQuaternion(_qi);
    this.wLocal.copy(wl);
    const bank = Math.atan2(-_r.y, _u.y), pitchA = Math.asin(clamp(_f.y, -1, 1));
    this.euler.bank = bank; this.euler.pitch = pitchA;
    this.stall = !this.grounded && alive && s > 10 ? clamp((d.vs * 0.92 - vf) / (d.vs * 0.22), 0, 1) : 0;
    let wx = wl.x, wy = wl.y, wz = wl.z, kx = 0, ky = 0, kz = 0;
    if (this.grounded) {
      const auth = clamp((vf - 0.55 * d.vs) / (0.3 * d.vs), 0, 1);
      if (inp.pitch > 0.05 && auth > 0) { wx = -inp.pitch * 0.9 * auth; kx = 1 - Math.exp(-8 * dt); }
      if (this.onWater) { wy = inp.yaw * 0.9 * clamp(s / 6, 0.15, 1); ky = 1 - Math.exp(-4 * dt); }
      else if (Math.abs(inp.yaw) > 0.05 && this.throttle > 0.2) { wy = inp.yaw * 0.55 * this.throttle; ky = 1 - Math.exp(-3 * dt); }
      // nose-wheel centring: with no rudder input, hold the heading latched at the last steer / standstill
      const hdg = Math.atan2(_f.x, _f.z);
      if (!flown || s < 1.5 || Math.abs(inp.yaw) > 0.05) this.holdHdg = hdg;
      else if (!this.onWater) { let e = this.holdHdg - hdg; e = Math.atan2(Math.sin(e), Math.cos(e)); wy = clamp(e * 2.2, -0.5, 0.5) * clamp(s / 8, 0, 1); ky = 1 - Math.exp(-6 * dt); }
    } else if (s > 6 || flown) {
      const auth = clamp((vf - 0.3 * d.vs) / (0.7 * d.vs), 0.15, 1);
      const cosB = clamp(_u.y, 0.5, 1);
      const sRef = Math.max(vf, d.vs * 0.5);
      // trim = AoA that makes lift = weight component across the path, plus a gentle pull back toward level flight (GAMMA_K)
      // Throttle sets the speed the plane settles at (vStar) and the climb angle it holds when the stick is released (gRef:
      // energy-consistent climb from thrust - drag, nudged up when too fast / down when too slow). Idle = a glide, not a hover.
      const gamma = s > 5 ? Math.asin(clamp(_v.y / s, -1, 1)) : pitchA;
      const vStar = 1.25 * d.vs + Math.max(0, 0.85 * d.vmax - 1.25 * d.vs) * this.throttle;
      const gRef = clamp(Math.asin(clamp((aTnow - (cd + brk) * s * s) / FM.G, -0.6, 0.6)) + (s - vStar) * 0.5 / d.vmax, -0.5, 0.5);
      const need = Math.max(0.2, Math.cos(gamma) - FM.GAMMA_K * (gamma - gRef) * sRef / FM.G);
      const trim = clamp((d.clMax * (d.vs * d.vs) / (sRef * sRef) * need / cosB - FM.CL0) / FM.CLA, -0.04, aS * 0.92);
      // full back stick = max AoA (about 2.9 g at cruise), partial stick = proportionally less; forward stick down to -0.45 aS
      const alphaT = inp.pitch > 0 ? trim + inp.pitch * (aS * 0.97 - trim) : trim + inp.pitch * (trim + aS * FM.PUSH);
      let ew = (alphaT - alpha) * FM.KP;
      if (ew > 0 && alpha > aS * 0.97) ew *= clamp((aS * 1.08 - alpha) / (aS * 0.11), 0, 1);
      if (ew < 0 && alpha < -aS * 0.55) ew *= clamp((alpha + aS * 0.7) / (aS * 0.15), 0, 1);
      wx = -clamp(ew, -d.pitch, d.pitch) * auth;
      wx = wx * (1 - 0.7 * this.stall) + this.stall * 1.3;
      if (Math.abs(inp.roll) > 0.05) wz = inp.roll * d.roll * auth;                                           // acro: continuous roll
      else if (Math.abs(inp.bank) > 0.05) wz = clamp((inp.bank * FM.MAX_BANK - bank) * 3.5, -d.roll, d.roll) * auth; // hold a bank angle
      else if (Math.abs(_f.y) < 0.6) wz = clamp(-bank * FM.LEVEL, -1.2, 1.2) * auth;                           // auto-level
      else wz = 0;
      wz += (Math.random() - 0.5) * this.stall * 1.6;
      wy = inp.yaw * d.yaw * auth - FM.KBETA * beta * auth;
      // coordinated turn feed-forward: world yaw rate of the lift-vector turn, expressed in body axes
      let psi = 0;
      if (_u.y > 0.2 && vf > d.vs * 0.8 && this.stall < 0.2) psi = -clamp(FM.G * Math.tan(clamp(bank, -1.2, 1.2)) / Math.max(vf, 10), -1.3, 1.3) * FM.COORD;
      if (psi) { _L.set(0, psi, 0).applyQuaternion(_qi); wx += _L.x; wy += _L.y; wz += _L.z; }
      kx = 1 - Math.exp(-8 * dt); ky = 1 - Math.exp(-5 * dt); kz = 1 - Math.exp(-10 * dt);
    }
    if (kx || ky || kz) {
      _L.set(wl.x + (wx - wl.x) * kx, wl.y + (wy - wl.y) * ky, wl.z + (wz - wl.z) * kz).applyQuaternion(_q);
      b.setAngvel({ x: _L.x, y: _L.y, z: _L.z }, wake);
    }
  }

  // ------------------------------------------------------------------------------------------------ visuals / sound
  animate(dt: number, flown: boolean) {
    const m = this.model, g = this.game;
    this.sync();
    const rpm = this.state === 'parked' ? this.rpm : 0;
    if (m.gear && this.state === 'parked') { // wheels up after take-off, down again low and slow
      const alt = this.position.y - Math.max(0, g.city.heightAt(this.position.x, this.position.z));
      if (this.grounded || !flown || (alt < 28 && this.airspeed < this.def.vs * 1.5 && this.vspeed < 0.5)) this.wheelsUp = false; else if (alt > 7 && (this.vspeed > 1 || alt > 45)) this.wheelsUp = true;
      m.gear(this.wheelsUp, dt);
    }
    if (m.props.length) {
      this.spin += dt * (4 + rpm * 70);
      for (let i = 0; i < m.props.length; i++) m.props[i].rotation.z = this.spin * (i % 2 ? -1 : 1);
      if (m.propMat) m.propMat.opacity = 1 - 0.55 * clamp(rpm * 1.4, 0, 1);
    }
    if (m.burner) {
      const bm = m.burner.material as THREE.MeshBasicMaterial;
      const e = this.state === 'parked' ? (this.input.boost && flown ? 1 : this.rpm * 0.55) : 0;
      m.burner.scale.z = 0.01 + e * (2.0 + Math.random() * 0.4);
      bm.opacity = e > 0.05 ? 0.35 + e * 0.4 : 0;
    }
    // sound
    if (this.state === 'parked' && (flown || this.rpm > 0.02)) {
      const near = Math.max(0, 1 - this.position.distanceTo(g.gfx.camera.position) / 380);
      if (this.def.sound === 'prop') this.sound.update(g, this.position, (0.1 + 0.4 * this.rpm) * near * near, 0.55 + 0.9 * this.rpm + this.airspeed * 0.003, dt);
      else this.sound.update(g, this.position, (0.1 + 0.45 * this.rpm + (this.input.boost && flown ? 0.12 : 0)) * near * near, 0.6 + 0.5 * this.rpm, dt, 700 + 3400 * this.rpm);
    } else this.sound.stop();
    // engine smoke / fire at low health, wreck fire
    const fx = (g as any).fx, hp = this.health / this.maxHealth;
    this.fxT -= dt;
    if (this.state === 'parked' && hp < 0.45 && this.fxT <= 0) {
      this.fxT = hp < 0.2 ? 0.04 : 0.1;
      _P.copy(m.enginePos).applyMatrix4(m.group.matrixWorld);
      fx?.emit?.('engineSmoke', _P, { damage: 1 - hp });
      if (hp < 0.2) fx?.emit?.('fire', _P);
    } else if (this.state === 'wreck' && this.fxT <= 0 && this.wreckT < 60) {
      this.fxT = 0.12;
      _P.set(this.position.x + (Math.random() - 0.5) * 2, this.position.y + 0.8, this.position.z + (Math.random() - 0.5) * 2);
      fx?.emit?.('fire', _P, { intensity: 0.4 + Math.min(1, (60 - this.wreckT) / 40) * 0.6 });
      if (Math.random() < 0.5) fx?.emit?.('engineSmoke', _P, { damage: 1 });
    }
  }
}
