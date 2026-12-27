import RAPIER from '@dimforge/rapier3d-compat';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from './Driver';

/**
 * Far-car diet. Vehicles far from the camera skip the raycast-suspension step in Vehicle.fixedUpdate:
 *  - parked cars (no driver) become Fixed bodies (zero cost, they never slept before: addForce(wake) every step);
 *  - AI cars become velocity-kinematic bodies driven by a bicycle model fed by the Driver's input; velocities are written at 10 Hz and Rapier integrates in between;
 *  - their Driver runs at 15 Hz (dt x4, staggered).
 * Demote beyond DEMOTE m (unless in view within DEMOTE_VIEW), promote inside PROMOTE m / PROMOTE_VIEW in view, with velocity hand-off.
 * Never more than MAX_SWITCH body-type switches per 0.25 s pass.
 */
export const FAR = { DEMOTE: 120, DEMOTE_VIEW: 200, PROMOTE: 90, PROMOTE_VIEW: 190, MAX_SWITCH: 6 };

export interface FarState { kind: 'ai' | 'park'; sp: number; yOff: number; cnt: number; slot: number; yaw: number; }
type V = Vehicle & { _far?: FarState | null; _farWrapped?: boolean };

let SLOT = 0;

/** Wrap v.fixedUpdate once so far cars run the cheap path. Chains with anything that wrapped before. */
export function wrapVehicle(v: V, driverOf: (v: Vehicle) => Driver | undefined) {
  if (v._farWrapped) return;
  v._farWrapped = true;
  const orig = v.fixedUpdate.bind(v);
  v.fixedUpdate = (dt: number) => {
    const s = v._far;
    if (!s) { orig(dt); return; }
    if (s.kind === 'park') { v.speed = 0; v.impact = 0; return; }
    stepFarAI(v, s, dt, driverOf(v));
  };
}

/** One physics step of the cheap follower: integrate speed / yaw from the Driver's input; push velocities to the body at 10 Hz. */
export function stepFarAI(v: V, s: FarState, dt: number, d: Driver | undefined) {
  const spec = v.spec, inp = v.input;
  let sp = s.sp;
  const top = spec.topSpeed;
  if (inp.handbrake) sp -= Math.sign(sp) * Math.min(Math.abs(sp), 6 * dt);
  else if (inp.throttle > 0) sp += inp.throttle * Math.min(4.5, spec.enginePower / spec.mass * 0.45) * Math.max(0, 1 - sp / top) * dt;
  else if (inp.throttle < 0) { if (sp > 0.3) sp -= 8 * -inp.throttle * dt; else sp += 3 * inp.throttle * dt; }
  else sp -= Math.sign(sp) * Math.min(Math.abs(sp), 0.4 * dt);
  s.sp = sp;
  const sa = inp.steer * 0.58 / (1 + Math.abs(sp) * 0.11);
  const L = Math.max(2, spec.wheelZf + spec.wheelZr);
  const yawRate = -sp * Math.tan(sa) / L;
  s.yaw += yawRate * dt;
  v.speed = sp; v.impact = 0;
  if (--s.cnt > 0) return;
  s.cnt = 6;
  const b = v.body, t = b.translation(), q = b.rotation();
  const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  s.yaw = Math.atan2(fx, fz); // resync with the integrated body
  const ry = d && d.rural ? d.rural.y[Math.min(d.rural.n - 1, Math.max(0, d.rIdx))] : 0;
  const gy = ry + s.yOff;
  const vy = Math.max(-6, Math.min(6, (gy - t.y) / 0.25));
  const sx = Math.sin(s.yaw) * sp, sz = Math.cos(s.yaw) * sp;
  b.setLinvel({ x: sx, y: vy, z: sz }, true);
  b.setAngvel({ x: 0, y: yawRate, z: 0 }, true);
  const lv = (v as any).lastVel; if (lv) lv.set(sx, vy, sz);
}

export function demote(v: V, d: Driver | undefined) {
  const b = v.body, t = b.translation();
  if (d) {
    const ry = d.rural ? d.rural.y[Math.min(d.rural.n - 1, Math.max(0, d.rIdx))] : 0;
    const lv = b.linvel(), q = b.rotation();
    const fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    v._far = { kind: 'ai', sp: lv.x * fx + lv.z * fz, yOff: t.y - ry, cnt: 1 + (SLOT & 5), slot: SLOT++ & 3, yaw: Math.atan2(fx, fz) };
    b.setBodyType(RAPIER.RigidBodyType.KinematicVelocityBased, true);
  } else {
    v._far = { kind: 'park', sp: 0, yOff: 0, cnt: 0, slot: 0, yaw: 0 };
    b.setLinvel({ x: 0, y: 0, z: 0 }, false); b.setAngvel({ x: 0, y: 0, z: 0 }, false);
    b.setBodyType(RAPIER.RigidBodyType.Fixed, false);
  }
}

export function promote(v: V, d: Driver | undefined) {
  const s = v._far; if (!s) return;
  v._far = null;
  const b = v.body;
  b.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
  if (s.kind === 'ai') {
    const q = b.rotation(), fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    const l = Math.hypot(fx, fz) || 1, sx = fx / l * s.sp, sz = fz / l * s.sp;
    b.setLinvel({ x: sx, y: 0, z: sz }, true);
    b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    const lv = (v as any).lastVel; if (lv) lv.set(sx, 0, sz);
    const t = b.translation(), ry = d && d.rural ? d.rural.y[Math.min(d.rural.n - 1, Math.max(0, d.rIdx))] : 0;
    const gy = ry + s.yOff + 0.08;
    if (Math.abs(gy - t.y) > 0.05) b.setTranslation({ x: t.x, y: gy, z: t.z }, true);
    v.speed = s.sp;
  }
  v.impact = 0;
}

/** Eligibility: a plain civilian car or a parked car that nobody is using. */
export function farEligible(v: V, d: Driver | undefined, inAbandoned: boolean): boolean {
  if (v.destroyed || v.health < 90 || v.siren || v.driver === 'player') return false;
  if ((v as any).noFar) return false;
  if (d) {
    if (v.driver !== 'ai' || d.panicT > 0 || d.rageT > 0 || d.pullT > 0 || d.yieldT > 0 || d.hitCd > 0 || d.offroad) return false;
    if (d.civilian) return !d.goal && !d.hold;
    // perf: fleet vehicles other systems own (bus routes, sweepers, vans, tow trucks: non-civilian, goal-driven) used to stay
    // full raycast-suspension cars wherever they were. Far away they take the cheap follower too - never police / pursuits.
    return !/police|swat|sheriff|cop|army|tank/i.test(v.kind) && d.pursuit !== 'approach';
  }
  return v.driver === null && !inAbandoned;
}
