import * as THREE from 'three';
import type { Game } from '../../core/Game';

/**
 * Mission test-bot pilots: each turns "go to this point" into the same keys a player presses (game.input.virtual,
 * analog values through duty-cycle PWM on the key pair). Conventions (verified against the systems that read them):
 *  - yaw = atan2(fx, fz); a vehicle's right = (-cos yaw, sin yaw); D / steer +1 turns right (cars, boats, chute).
 *  - on foot + heli: W moves along (-sin camYaw, -cos camYaw), D along (cos camYaw, -sin camYaw); heli faces camYaw + π.
 *  - plane: A/D = bank-angle command (+ right), ArrowDown = nose up (FM.INVERT_PITCH), W/S ramp the throttle.
 *  - parachute: A/D turn, W glide faster, S brake (flare < 40 m), Space deploys in free fall.
 */
export type P = { x: number; y?: number; z: number };
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** the bot's key state for one frame + PWM accumulators */
export class Keys {
  set = new Set<string>();
  private acc = new Map<string, number>();
  hold(k: string) { this.set.add(k); }
  /** analog -1..1 on a key pair (neg / pos) */
  axis(neg: string, pos: string, v: number) {
    v = clamp(v, -1, 1);
    const id = neg + pos;
    let a = (this.acc.get(id) ?? 0) + Math.abs(v);
    if (a >= 1) { a -= 1; this.set.add(v > 0 ? pos : neg); }
    this.acc.set(id, Math.min(a, 1.5));
  }
  clear() { this.set.clear(); }
}

/** signed angle (rad, + = right) from heading yaw to the point */
export function bearing(x: number, z: number, yaw: number, t: P): { d: number; ang: number } {
  const dx = t.x - x, dz = t.z - z, d = Math.hypot(dx, dz) || 1e-6;
  const fwd = dx * Math.sin(yaw) + dz * Math.cos(yaw), lat = -dx * Math.cos(yaw) + dz * Math.sin(yaw);
  return { d, ang: Math.atan2(lat, fwd) };
}

export interface LandState { stuck: number; rev: number; revDir: number; side: number; sideT: number }
export const landState = (): LandState => ({ stuck: 0, rev: 0, revDir: 1, side: 1, sideT: 0 });

/**
 * Car / bike / boat: steer to the carrot, speed from curvature and (optionally) the distance to a stop point.
 * Wedged (throttle held, < 0.8 m/s for 2.5 s) → reverse 1.6 s with opposite lock.
 */
export function landPilot(k: Keys, x: number, z: number, yaw: number, speed: number, carrot: P, o: { cruise: number; stop: P | null; stopR: number; dt: number; s: LandState; boat?: boolean }) {
  const s = o.s, { ang } = bearing(x, z, yaw, carrot);
  if (s.rev > 0) {
    s.rev -= o.dt;
    k.hold('KeyS');
    k.axis('KeyA', 'KeyD', -s.revDir);
    return;
  }
  let want = o.cruise * (1 - Math.min(0.8, Math.abs(ang) * 0.85));
  if (o.stop) {
    const ds = Math.hypot(o.stop.x - x, o.stop.z - z);
    want = Math.min(want, Math.sqrt(Math.max(0, 2 * (o.boat ? 1.6 : 4.5) * Math.max(0, ds - o.stopR * 0.45))));
  }
  k.axis('KeyA', 'KeyD', ang * 2.4);
  if (speed < want - 0.6) k.hold('KeyW');
  else if (speed > want + 1.2 && speed > 0.8) k.hold('KeyS');
  if (want < 0.4 && Math.abs(speed) < 1.2) k.hold('Space');
  if (k.set.has('KeyW') && Math.abs(speed) < 0.8) {
    s.stuck += o.dt;
    if (s.stuck > 2.5) { s.stuck = 0; s.rev = 1.6; s.revDir = ang >= 0 ? 1 : -1; }
  } else s.stuck = 0;
}

/** On foot: face the point with the camera, walk / sprint; hop when blocked. */
export function footPilot(g: Game, k: Keys, t: P, o: { stopR: number; dt: number; s: LandState; jump: () => void; sprint?: boolean; walk?: boolean; aim?: P }) {
  const p = g.player.position, dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
  if (d < o.stopR) { o.s.stuck = 0; return; }
  const a = o.aim ?? t, ax = a.x - p.x, az = a.z - p.z;
  g.camYaw = Math.hypot(ax, az) > 0.05 ? Math.atan2(-ax, -az) : Math.atan2(-dx, -dz);
  k.hold('KeyW');
  if (!o.walk && (o.sprint || d > 9)) k.hold('ShiftLeft');
  const v = (g.player as any).velocity;
  // metres really covered (smoothed), not only the velocity: against a wall that one keeps the wanted speed, so the sidestep never came
  const st = o.s as LandState & { lx?: number; lz?: number; real?: number; tries?: number; free?: number };
  if (st.lx !== undefined && o.dt > 0) st.real = (st.real ?? 2) + (Math.min(12, Math.hypot(p.x - st.lx, p.z - st.lz!) / o.dt) - (st.real ?? 2)) * Math.min(1, o.dt * 4);
  st.lx = p.x; st.lz = p.z;
  const hv = Math.min(v ? Math.hypot(v.x, v.z) : 1, st.real ?? 2);
  // blocked: hop, and sidestep along the obstacle for a moment (alternating sides)
  if (o.s.sideT > 0) { o.s.sideT -= o.dt; k.hold(o.s.side > 0 ? 'KeyD' : 'KeyA'); }
  if (hv < 0.6) { o.s.stuck += o.dt; if (o.s.stuck > 1.5) { o.s.stuck = 0; o.jump(); st.free = 0; st.tries = Math.min(4, (st.tries ?? 0) + 1); o.s.side = -o.s.side; o.s.sideT = 1.2 * st.tries; } } // a long wall: each try goes further along it
  else { o.s.stuck = 0; if (o.s.sideT <= 0 && (st.free = (st.free ?? 0) + o.dt) > 3) st.tries = 0; }
}

/** Heli: altitude hold (PD on Space / C), approach speed scaled with distance, side drift cancelled; land = sink onto the point. */
export function heliPilot(g: Game, k: Keys, c: any, t: P, o: { land: boolean; alt: number }) {
  const p = c.position, lv = c.body.linvel();
  const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz) || 1e-6;
  const gh = (x: number, z: number) => Math.max(-0.6, g.city.heightAt(x, z));
  const gHere = gh(p.x, p.z), gT = gh(t.x, t.z);
  let yWant: number;
  if (o.land) yWant = d < 14 ? gT + 0.6 : Math.max(gT + Math.min(o.alt, 8 + d * 0.25), gHere + 12);
  else if (t.y !== undefined) yWant = d > 80 ? Math.max(t.y, gHere + 25) : t.y;
  else yWant = Math.max(gHere, gT) + o.alt;
  const cy = Math.atan2(-dx, -dz);
  g.camYaw = cy;
  const fx = -Math.sin(cy), fz = -Math.cos(cy), sx = Math.cos(cy), sz = -Math.sin(cy);
  const vAlong = lv.x * fx + lv.z * fz, vSide = lv.x * sx + lv.z * sz;
  // don't charge in low: hold forward speed until most of the climb is done
  const low = p.y < yWant - 15 && d > 30;
  const vWant = low ? 2 : o.land ? clamp(d * 0.22, 0, 22) : clamp(d * 0.35, 0, 36);
  if (vAlong < vWant - 1) k.hold('KeyW'); else if (vAlong > vWant + 1.5) k.hold('KeyS');
  if (vSide > 1.2) k.hold('KeyA'); else if (vSide < -1.2) k.hold('KeyD');
  const u = (yWant - p.y) * 0.45 - lv.y * 0.7;
  if (u > 0.35) k.hold('Space'); else if (u < -0.35) k.hold('KeyC');
}

/** Plane: take-off roll + rotate, then bank to the bearing and pitch for altitude; land = glide slope + brakes. */
export function planePilot(g: Game, k: Keys, c: any, t: P, o: { land: boolean; alt: number }) {
  const p = c.position, vs = c.def?.vs ?? 30;
  const gh = (x: number, z: number) => Math.max(-0.6, g.city.heightAt(x, z));
  const { d, ang } = bearing(p.x, p.z, c.yaw, t);
  if (c.grounded && !o.land) {
    k.hold('KeyW');
    if (c.airspeed > vs * 1.2) k.hold('ArrowDown');
    return;
  }
  if (c.grounded && o.land) { k.hold('KeyS'); k.hold('Space'); k.axis('KeyQ', 'KeyE', -ang); return; }
  const gT = gh(t.x, t.z), gHere = gh(p.x, p.z);
  let yWant = t.y !== undefined ? t.y : Math.max(gHere, gT) + o.alt;
  if (o.land) yWant = gT + Math.min(o.alt, 2 + d * 0.07);
  yWant = Math.max(yWant, gHere + (o.land && d < 250 ? 1.5 : 18));
  k.axis('KeyA', 'KeyD', clamp(ang * 1.6, -0.85, 0.85));
  const pitchWant = clamp((yWant - p.y) * 0.012 - (c.vspeed ?? 0) * 0.015, -0.22, 0.28);
  const pe = pitchWant - c.euler.pitch;
  if (pe > 0.025) k.hold('ArrowDown'); else if (pe < -0.025) k.hold('ArrowUp');
  const aWant = o.land ? vs * (d < 400 ? 1.15 : 1.5) : vs * 2.1;
  if (c.airspeed < aWant - 2) k.hold('KeyW'); else if (c.airspeed > aWant + 3) k.hold('KeyS');
}

/** Parachute: deploy when the glide fits, steer the canopy to the point, W when short / S when long (glide ratio ≈2). */
export function chutePilot(g: Game, k: Keys, t: P, o: { freeT: number; deploy: () => void }) {
  const ps = (g as any).parachute, p = g.player.position, v = (g.player as any).velocity;
  if (!ps) return;
  const agl = p.y - Math.max(-0.6, g.city.heightAt(p.x, p.z));
  if (ps.state === 'free') {
    const dx = t.x - p.x, dz = t.z - p.z;
    // open once the remaining distance fits the canopy's ≈2:1 glide (never below 110 m; base jumps open at once)
    if (o.freeT > 0.6 && (agl < Math.max(110, Math.hypot(dx, dz) / 2.2) || agl < 160 && o.freeT > 1.2)) o.deploy();
    g.camYaw = Math.atan2(-dx, -dz); k.hold('KeyW'); // drift toward it while falling
    return;
  }
  if (ps.state !== 'chute' || !v) return;
  const yaw = Math.hypot(v.x, v.z) > 1 ? Math.atan2(v.x, v.z) : 0;
  const { d, ang } = bearing(p.x, p.z, yaw, t);
  k.axis('KeyA', 'KeyD', ang * 1.8);
  const ratio = d / Math.max(1, agl);
  if (Math.abs(ang) < 0.5) { if (ratio > 3.2) k.hold('KeyW'); else if (ratio < 1.4) k.hold('KeyS'); }
}

/** Shooter: rotate the camera onto the target (feedback on the camera's own view direction), fire when on. */
export class Aim {
  private pSign = 1; private lastErr = 0; private grow = 0;
  /** returns the remaining angular error (rad) */
  step(g: Game, tx: number, ty: number, tz: number): number {
    const cam = g.gfx.camera, dx = tx - cam.position.x, dy = ty - cam.position.y, dz = tz - cam.position.z, h = Math.hypot(dx, dz) || 1e-6;
    const yawWant = Math.atan2(-dx, -dz);
    let ey = yawWant - g.camYaw; ey = Math.atan2(Math.sin(ey), Math.cos(ey));
    g.camYaw += ey * 0.35;
    const dir = cam.getWorldDirection(_dir);
    const elWant = Math.atan2(dy, h), elNow = Math.asin(clamp(dir.y, -1, 1));
    const ep = elWant - elNow;
    g.camPitch = clamp(g.camPitch - ep * 0.3 * this.pSign, -0.35, 1.25);
    // camPitch sign self-check: if the elevation error keeps growing, flip
    if (Math.abs(ep) > this.lastErr + 1e-4 && Math.abs(ep) > 0.05) { if (++this.grow > 12) { this.pSign = -this.pSign; this.grow = 0; } } else this.grow = 0;
    this.lastErr = Math.abs(ep);
    return Math.hypot(ey, ep);
  }
}
const _dir = new THREE.Vector3();
