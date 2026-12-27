import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { pierAhead } from './MedianPiers';

type Phase = 'close' | 'squeeze' | 'done';
interface Slot { car: Vehicle; side: number; back: number; out: number; cruise: number; aggression: number; lane: number; crumb: number }
/** the lead car's path: one point every 2 m, the last 128 m */
const TRAIL = 64;
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The boxing-in move for a filmed chase: police cars pull up left, right and behind the lead car, one leans on its door, gets shoved off and
 * rolls over; the rest drop back into the normal pursuit. Works on any cars, no wanted level. The cars are flown on their slots by velocity
 * (always on the ground, never through a wall: a car whose way is blocked falls in behind instead).
 *   game.boxIn.start(lead, cars, onHit?)   cars 1..3, already within ~45 m behind; onHit(victim) = the moment of the hit (camera, slow motion)
 *   game.boxIn.stop()                      on a cut; also stops by itself (hit done, 13 s over, lead gone or stuck for 3 s)
 */
export class BoxIn {
  phase: Phase = 'done';
  victim: Vehicle | null = null;
  runs = 0; hits = 0; why = '';
  private lead: Vehicle | null = null;
  private slots: Slot[] = [];
  private t = 0; private pt = 0; private lastYaw = 0; private turn = 0; private slow = 0; private care = 0; private waited = 0;
  private trail = new Float32Array(TRAIL * 2); private trailN = 0; private trailOf: Vehicle | null = null;
  private onHit: ((v: Vehicle) => void) | null = null;

  constructor(private game: Game) { (game as any).boxIn = this; }

  get active() { return this.phase !== 'done'; }

  /** remembers where the lead car drove, so cars further back take the same corners instead of cutting through a house */
  private mark(v: Vehicle | null) {
    if (v !== this.trailOf) { this.trailOf = v; this.trailN = 0; }
    if (!v) return;
    const t = this.trail, p = v.position, j = ((this.trailN - 1) % TRAIL) * 2;
    if (this.trailN) { const d = Math.hypot(p.x - t[j], p.z - t[j + 1]); if (d < 2) return; if (d > 15) this.trailN = 0; }
    const i = (this.trailN++ % TRAIL) * 2; t[i] = p.x; t[i + 1] = p.z;
  }

  start(lead: Vehicle, cars: Vehicle[], onHit?: (v: Vehicle) => void): boolean {
    if (this.active || lead.destroyed || Math.abs(lead.speed) < 9) return false;
    const near = cars.filter((c) => c !== lead && !c.destroyed && c.position.distanceTo(lead.position) < 45).slice(0, 3);
    if (!near.length || !this.laneFree(lead, Math.sin(lead.yaw), Math.cos(lead.yaw), 40, near)) return false; // the show asks again on the next free stretch
    // whoever is further left takes the left side
    const rx = -Math.cos(lead.yaw), rz = Math.sin(lead.yaw), lat = (c: Vehicle) => (c.position.x - lead.position.x) * rx + (c.position.z - lead.position.z) * rz;
    near.sort((a, b) => lat(a) - lat(b));
    const sides = near.length === 3 ? [-1, 0, 1] : near.length === 2 ? [-1, 1] : [-1], tr = this.game.traffic;
    this.slots = near.map((car, i) => {
      const d = tr.drivers.get(car) as any;
      const s: Slot = { car, side: sides[i], back: sides[i] ? 0.6 : 7.5, out: 0, cruise: d?.cruise ?? 23, aggression: d?.aggression ?? 0.6, lane: d?.homeLane ?? 2.2, crumb: -1 };
      tr.release(car); car.driver = 'ai'; car.health = Math.max(car.health, 70); // a long chase leaves them near scrap: they must last through the move
      return s;
    });
    this.lead = lead; this.onHit = onHit ?? null; this.victim = null; this.phase = 'close'; this.t = this.pt = this.turn = this.slow = this.care = this.waited = 0; this.lastYaw = lead.yaw; this.runs++; this.why = '';
    return true;
  }

  stop(why = 'stopped') {
    if (!this.active) return;
    this.phase = 'done'; this.why = why;
    const g = this.game, lead = this.lead;
    for (const s of this.slots) {
      if (s.car === this.victim || s.car.destroyed || !g.vehicles.includes(s.car)) continue;
      const d = g.traffic.adopt(s.car, s.aggression);
      d.civilian = false; d.obeySignals = false; d.cruise = s.cruise; d.snapToNearestLane?.();
      if (!(d as any).rural) d.setLane?.(s.lane);
      if (lead && !lead.destroyed) d.goal = lead.position;
    }
    this.slots.length = 0; this.lead = null; this.onHit = null;
  }

  /** something solid or another car in the way within `far` metres of travel */
  private blocked(s: Slot, dx: number, dz: number, far: number): boolean {
    const g = this.game, p = s.car.position;
    for (const v of g.vehicles) {
      if (v === s.car || v === this.lead || this.slots.some((o) => o.car === v)) continue;
      const x = v.position.x - p.x, z = v.position.z - p.z, a = x * dx + z * dz;
      if (a > 0 && a < far && Math.abs(x * dz - z * dx) < 2.3) return true;
    }
    return this.wall(s.car, dx, dz, far);
  }

  /** a house or another fixed thing within `far` metres straight ahead */
  private wall(v: Vehicle, dx: number, dz: number, far: number, up = 0.35): boolean {
    const p = v.position;
    _ray.origin.x = p.x; _ray.origin.y = p.y + up; _ray.origin.z = p.z; _ray.dir.x = dx; _ray.dir.y = 0; _ray.dir.z = dz;
    return !!this.game.world.castRay(_ray, far, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, undefined, undefined, v.body);
  }

  /** nobody in the lead's lane within `far` metres that it would run into: that it would reach within 2.4 s, and nobody right in front */
  private laneFree(L: Vehicle, dx: number, dz: number, far: number, own?: Vehicle[]): boolean {
    for (const v of this.game.vehicles) {
      if (v === L || own?.includes(v) || this.slots.some((s) => s.car === v)) continue;
      const x = v.position.x - L.position.x, z = v.position.z - L.position.z, a = x * dx + z * dz;
      if (a <= 0 || a > far + v.spec.hz || Math.abs(x * dz - z * dx) > 1.4 + v.spec.hx) continue;
      const w = v.body.linvel();
      if (own && v.kind === 'police' && this.game.traffic.drivers.get(v)?.civilian === false) continue; // clearOwn() moves that one over
      const gap = a - v.spec.hz - L.spec.hz, closing = L.speed - (w.x * dx + w.z * dz);
      if (gap < 8 ? closing > -2 : closing > 1 && gap < closing * 2.4) return false; // reached within 2.4 s (a standing bus at 17 m/s: 40 m)
    }
    return true;
  }

  /** police of this chase that got in front of the lead pull over to the side and keep rolling (never the parked cars of a roadblock: they have no driver) */
  private clearOwn(L: Vehicle, dx: number, dz: number, dt: number) {
    const tr = this.game.traffic;
    for (const v of this.game.vehicles) {
      if (v === L || v.kind !== 'police' || v.destroyed || v.grounded < 2 || this.slots.some((s) => s.car === v)) continue;
      const d = tr.drivers.get(v);
      if (!d || d.civilian) continue;
      const x = v.position.x - L.position.x, z = v.position.z - L.position.z, a = x * dx + z * dz, la = -x * dz + z * dx, need = L.spec.hx + v.spec.hx + 0.6;
      if (a <= 0 || a > 40 || Math.abs(la) > need + 1.5) continue;
      const o = la >= 0 ? 1 : -1, w = v.body.linvel(), f = w.x * dx + w.z * dz, k = Math.min(1, 5 * dt);
      const side = Math.abs(la) > need || this.wall(v, -dz * o, dx * o, v.spec.hx + 1.2) ? 0 : 4 * o, vf = Math.min(L.speed + 1, f + 9 * dt), s = -w.x * dz + w.z * dx, ns = s + (side - s) * k;
      v.body.setLinvel({ x: dx * vf - dz * ns, y: w.y, z: dz * vf + dx * ns }, true);
    }
  }

  fixedUpdate(dt: number) {
    const L = this.lead;
    this.mark(L ?? this.game.player?.vehicle ?? null);
    if (!this.active || !L) return;
    this.t += dt; this.pt += dt;
    if (L.destroyed || !this.game.vehicles.includes(L)) { this.stop('lead gone'); return; }
    if (this.care > 0 && this.waited < 4) { this.waited += dt; this.t -= dt; } // waiting for a free stretch does not use up its time
    if (this.t > 13) { this.stop(`time (cars at ${this.slots.map((s) => Math.round(s.car.position.distanceTo(L.position))).join(' ')} m, lead ${L.speed.toFixed(0)} m/s)`); return; }
    // everybody left behind: give up at once, so the chase can bring its cars back
    let nearest = Infinity;
    for (const s of this.slots) if (!s.car.destroyed) nearest = Math.min(nearest, s.car.position.distanceTo(L.position));
    if (nearest > 60) { this.stop(`lost them (${Number.isFinite(nearest) ? Math.round(nearest) + ' m' : 'all wrecked'} after ${this.t.toFixed(1)} s, on the ground ${this.slots.map((s) => s.car.grounded).join(' ')}, crumb ${this.slots.map((s) => s.crumb).join(' ')} of ${this.trailN})`); return; }
    // turning at a crossing: everybody falls in behind until the road is straight again
    this.turn += (angle(L.yaw - this.lastYaw) / dt - this.turn) * Math.min(1, 5 * dt); this.lastYaw = L.yaw; // signed: road bumps cancel out
    const fx = Math.sin(L.yaw), fz = Math.cos(L.yaw), inp = L.input;
    this.clearOwn(L, fx, fz, dt);
    // its driver brakes or steers for a corner, or a wall is ahead: hands off, nobody pushes it or leans on it
    if (inp.throttle < 0 || Math.abs(inp.steer) > 0.3 || this.wall(L, fx, fz, 8 + Math.max(0, L.speed) * 1.4) || this.wall(L, fx, fz, 14, -0.2) || !this.laneFree(L, fx, fz, 40)) this.care = 0.6; else this.care -= dt;
    const turning = Math.abs(this.turn) > 0.35 || this.care > 0, rx = -fz, rz = fx, lv = L.body.linvel(), hx = L.spec.hx;
    // a slide or a bump may stop it for a moment; really stuck: finish with the crash if somebody is close enough
    this.slow = L.speed < 5 ? this.slow + dt : 0;
    if (this.slow > 1.2 && this.t > 2 && L.speed < 5 && this.clip(L, rx, rz, fx, fz, 1.5)) return;
    if (this.slow > 3) { this.stop(`lead slow (${L.speed.toFixed(1)} m/s after ${this.t.toFixed(1)} s)`); return; }
    // a car leaning on it drags it down: only then, and only while its driver is on the gas, give the speed back
    const want = 13;
    if (!turning && inp.throttle > 0.4 && L.speed < want && this.slots.some((s) => !s.car.destroyed && s.car.position.distanceTo(L.position) < 3.6) && L.grounded > 1 && !this.blocked({ car: L } as Slot, fx, fz, 9)) { const add = 8 * dt; L.body.setLinvel({ x: lv.x + fx * add, y: lv.y, z: lv.z + fz * add }, true); }
    if (this.t > 7.5 && !turning && this.clip(L, rx, rz, fx, fz)) return;
    let ready = 0, beside: Slot | null = null, order = 0;
    for (const s of this.slots) {
      const c = s.car;
      if (c.destroyed) continue;
      s.out = Math.max(0, s.out - dt);
      if (s.side && s.out <= 0 && (this.blocked(s, fx, fz, 6 + L.speed * 0.3) || pierAhead(L.position.x + rx * s.side * (hx + c.spec.hx + 0.3), L.position.z + rz * s.side * (hx + c.spec.hx + 0.3), fx, fz, 12 + L.speed, c.spec.hx + 0.9))) s.out = 1; // (or a monorail pier where it would drive)
      const side = turning || s.out > 0 ? 0 : s.side, gap = hx + c.spec.hx, lean = this.phase === 'squeeze' && beside === null && side ? -0.35 : 0.75;
      const back = side ? s.back : 7.5 + 6.5 * order++;
      const px = L.position.x + rx * side * (gap + lean) - fx * back, pz = L.position.z + rz * side * (gap + lean) - fz * back;
      const ex = px - c.position.x, ez = pz - c.position.z, al = ex * fx + ez * fz, la = ex * rx + ez * rz;
      if (this.follow(s, L, dt, side ? 8 : back)) continue;
      // never cut through the lead car: get beside it only once clear of its tail
      const behind = side && Math.abs((c.position.x - L.position.x) * rx + (c.position.z - L.position.z) * rz) < gap + 0.15 && (c.position.x - L.position.x) * fx + (c.position.z - L.position.z) * fz < 0;
      const room = L.spec.hz + c.spec.hz + 1.6 - s.back; // `al` with its nose 1.6 m off the lead's bumper: wait there until it is out to the side
      const here = (c.position.x - L.position.x) * fx + (c.position.z - L.position.z) * fz, tuck = !side && here > -(L.spec.hz + c.spec.hz + 0.6); // still beside it: brake first, then pull in
      const va = tuck ? -9 : THREE.MathUtils.clamp((behind ? al - room : al) * 1.4, -9, 11), vl = tuck ? 0 : THREE.MathUtils.clamp(la * 1.8, -4.5, 4.5), k = Math.min(1, 5 * dt), v = c.body.linvel();
      if (c.grounded > 1) {
        c.body.setLinvel({ x: v.x + (lv.x + fx * va + rx * vl - v.x) * k, y: v.y, z: v.z + (lv.z + fz * va + rz * vl - v.z) * k }, true);
        const w = c.body.angvel();
        c.body.setAngvel({ x: w.x, y: w.y + (THREE.MathUtils.clamp(angle(L.yaw - vl * 0.035 - c.yaw) * 4, -2, 2) - w.y) * Math.min(1, 8 * dt), z: w.z }, true);
      }
      c.input.throttle = 0.5; c.input.steer = 0; c.input.handbrake = false;
      if (side && Math.abs(al) < 2.2 && Math.abs(la) < 0.9) { ready++; beside ??= s; }
    }
    if (this.phase === 'close') { if (ready && this.pt > 3.2 && !turning) { this.phase = 'squeeze'; this.pt = 0; } }
    else if (this.phase === 'squeeze') {
      const s = beside as Slot | null, touching = !!s && Math.abs((s.car.position.x - L.position.x) * rx + (s.car.position.z - L.position.z) * rz) < hx + s.car.spec.hx + 0.28;
      if (s && (touching || this.pt > 1.4)) this.hit(L, s, rx, rz, fx, fz);
      else if (this.pt > 2.5) { this.phase = 'close'; this.pt = 0; }
    }
  }

  /** further back, or behind it in a turn: drive the lead car's own path. false = close enough for the formation */
  private follow(s: Slot, L: Vehicle, dt: number, back: number): boolean {
    const c = s.car, t = this.trail, n = this.trailN, d = c.position.distanceTo(L.position);
    if (d < 13 || n < 3) { s.crumb = -1; return false; }
    const first = Math.max(0, n - TRAIL);
    if (s.crumb < first) { // join at the nearest point
      let bd = Infinity;
      for (let i = first; i < n; i++) { const j = (i % TRAIL) * 2, q = Math.hypot(t[j] - c.position.x, t[j + 1] - c.position.z); if (q < bd) { bd = q; s.crumb = i; } }
    }
    let j = (s.crumb % TRAIL) * 2;
    while (s.crumb < n - 1 && Math.hypot(t[j] - c.position.x, t[j + 1] - c.position.z) < 6) { s.crumb++; j = (s.crumb % TRAIL) * 2; }
    const dx = t[j] - c.position.x, dz = t[j + 1] - c.position.z, m = Math.hypot(dx, dz) || 1;
    c.input.throttle = 0.5; c.input.steer = 0; c.input.handbrake = false;
    if (c.grounded <= 1) return true;
    const sp = Math.max(4, L.speed + THREE.MathUtils.clamp((d - back) * 1.2, -9, 11)), k = Math.min(1, 6 * dt), v = c.body.linvel(), w = c.body.angvel();
    c.body.setLinvel({ x: v.x + (dx / m * sp - v.x) * k, y: v.y, z: v.z + (dz / m * sp - v.z) * k }, true);
    c.body.setAngvel({ x: w.x, y: w.y + (THREE.MathUtils.clamp(angle(Math.atan2(dx, dz) - c.yaw) * 5, -2.6, 2.6) - w.y) * Math.min(1, 9 * dt), z: w.z }, true);
    return true;
  }

  /** no clean contact in time: whoever is closest clips the lead car and loses it, so the scene always gets its crash */
  private clip(L: Vehicle, rx: number, rz: number, fx: number, fz: number, min = 6): boolean {
    let best: Slot | null = null, bd = 11;
    for (const s of this.slots) { const d = s.car.position.distanceTo(L.position); if (!s.car.destroyed && s.car.grounded > 1 && s.car.speed > min && d < bd) { bd = d; best = s; } }
    if (!best) return false;
    if (!best.side) best.side = (best.car.position.x - L.position.x) * rx + (best.car.position.z - L.position.z) * rz >= 0 ? 1 : -1;
    this.hit(L, best, rx, rz, fx, fz); return true;
  }

  /** the lead car shoves the one beside it off: a bang, sparks, and it rolls away from the lead, never into it */
  private hit(L: Vehicle, s: Slot, rx: number, rz: number, fx: number, fz: number) {
    const g = this.game, c = s.car, v = c.body.linvel(), o = s.side;
    const at = new THREE.Vector3((L.position.x + c.position.x) / 2, L.position.y, (L.position.z + c.position.z) / 2);
    c.body.setLinvel({ x: v.x + rx * o * 5, y: 5.6, z: v.z + rz * o * 5 }, true);
    c.body.setAngvel({ x: fx * 5.4 * o, y: -1.3 * o, z: fz * 5.4 * o }, true);
    const lv = L.body.linvel();
    L.body.setLinvel({ x: lv.x - rx * o * 0.9, y: lv.y, z: lv.z - rz * o * 0.9 }, true);
    (g as any).fx?.emit?.('sparks', at, { intensity: 1.2, dir: new THREE.Vector3(-fx, 0.4, -fz), vel: new THREE.Vector3(v.x, 0, v.z) });
    try { (g as any).audio?.eng?.play?.(`/assets/audio/kenney-impact-sounds/impactMetal_heavy_00${(Math.random() * 5) | 0}.ogg`, { volume: 0.8, position: at }); } catch { /* silent */ }
    g.shake += 0.05;
    this.victim = c; this.hits++;
    const cb = this.onHit; this.stop('hit');
    try { cb?.(c); } catch (e) { console.warn('[boxIn]', e); }
  }

  debug() { return { active: this.active, visible: this.active, phase: this.phase, cars: this.slots.length, runs: this.runs, hits: this.hits, why: this.why }; }
}
