import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../../core/Game';
import type { Vehicle } from '../../entities/Vehicle';
import { RuralNav } from '../../ai/RuralNav';
import { pierShift } from '../../ai/MedianPiers';
import { bearing, type Keys, type LandState, type P } from './pilots';

const STEP = 3, MAXN = 1600;
/** comfortable braking and cornering (m/s²) of an ordinary car driven with care */
const BRAKE = 5, LAT = 6;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export interface CarOpts {
  cruise: number;
  /** come to a halt here */
  stop: P | null; stopR: number;
  /** keep this distance (m) behind the target instead of driving up to it; `vt` = its speed */
  gap?: number; vt?: number;
  /** ram it: the target's own car is no obstacle */
  hit?: boolean;
  /** the police are after us: no queueing, past slow and standing cars at once (people are never at risk) */
  rush?: boolean;
  dt: number; s: LandState;
}

/**
 * The mission bot's road driver: right-hand lane along the RuralNav route, brakes in time for every bend, keeps its distance to
 * traffic, crossing cars, people and things on the road, and goes round what stands still. It presses the same keys as a
 * player (landPilot conventions) and knows nothing a player cannot see. No allocations per frame; a new route now and then.
 */
export class CarPilot {
  private x = new Float32Array(MAXN); private z = new Float32Array(MAXN); private v = new Float32Array(MAXN);
  private n = 0; private i = 0; private tx = NaN; private tz = NaN; private age = 0;
  private shift = 0; private shiftWant = 0; private shiftT = 0; private waitT = 0; private jamT = 0; private jams = 0; private holdT = 0; private creepT = 0; private kCd = 0; private rayT = 0; private solid = Infinity;
  private o = { x: 0, y: 0, z: 0 }; private d = { x: 0, y: 0, z: 0 };
  private ray = new RAPIER.Ray(this.o, this.d);
  /** what slows the car right now (tests) */
  why = '';

  reset() { this.n = 0; this.tx = NaN; this.shift = this.shiftWant = this.waitT = this.shiftT = this.jamT = this.creepT = this.jams = this.holdT = 0; }

  /** resampled, moved into the right-hand lane, corners rounded, speed limit per point (backward pass) */
  private plan(px: number, pz: number, t: P, follow = false, rush = false): boolean {
    const lat = rush ? 11 : LAT, brake = rush ? 8 : BRAKE;
    let r: P[] | null | undefined = RuralNav.get()?.route(px, pz, t.x, t.z);
    this.tx = t.x; this.tz = t.z; this.age = 0; this.i = 0; this.n = 0;
    if (!r || r.length < 2) return false;
    const X = this.x, Z = this.z, V = this.v;
    let k0 = 1; // the first nodes can lie behind us and lead straight back past the car: skip them, or it turns round for nothing
    while (k0 < r.length - 1 && Math.hypot(r[k0].x - r[0].x, r[k0].z - r[0].z) < 25 && (r[k0].x - r[0].x) * (r[k0 + 1].x - r[k0].x) + (r[k0].z - r[0].z) * (r[k0 + 1].z - r[k0].z) < 0) k0++;
    let n = 0, total = 0;
    for (let k = k0; k < r.length; k++) { const q = k === k0 ? r[0] : r[k - 1]; total += Math.hypot(r[k].x - q.x, r[k].z - q.z); }
    // somebody we follow is just ahead, but the way by the map goes round the block (split carriageways, bridges): simply go after them
    const direct = Math.hypot(t.x - px, t.z - pz);
    if (follow && direct < 90 && total > direct * 1.7 + 8) { r = [{ x: px, z: pz }, { x: t.x, z: t.z }]; k0 = 1; total = direct; }
    let run = 0;
    for (let k = k0; k < r.length && n < MAXN - 2; k++) {
      const q0 = k === k0 ? r[0] : r[k - 1], ax = q0.x, az = q0.z, dx = r[k].x - ax, dz = r[k].z - az, L = Math.hypot(dx, dz);
      if (L < 0.4) continue;
      const m = Math.max(1, Math.round(L / STEP));
      for (let q = 0; q < m && n < MAXN - 2; q++) {
        const u = (q + 0.5) / m, s = run + L * u, off = 2.4 * clamp(Math.min(s - 4, total - s - 10) / 10, 0, 1); // out from the kerb, and in to it at the end
        X[n] = ax + dx * u - (dz / L) * off; Z[n] = az + dz * u + (dx / L) * off; n++;
      }
      run += L;
    }
    if (n < 2) return false;
    for (let pass = 0; pass < 6; pass++) { // round the corners (about a 9 m radius at a crossing)
      let lx = X[0], lz = Z[0];
      for (let k = 1; k < n - 1; k++) { const cx = X[k], cz = Z[k]; X[k] = (lx + 2 * cx + X[k + 1]) / 4; Z[k] = (lz + 2 * cz + Z[k + 1]) / 4; lx = cx; lz = cz; }
    }
    for (let k = 0; k < n; k++) { // the way starts on the middle line: keep right of a monorail pier that stands there
      const a = Math.max(0, k - 1), b = Math.min(n - 1, k + 1), L = Math.hypot(X[b] - X[a], Z[b] - Z[a]) || 1, tx = (X[b] - X[a]) / L, tz = (Z[b] - Z[a]) / L;
      const s = pierShift(X[k], Z[k], tx, tz, 2.3);
      if (s > 0) { X[k] -= tz * s; Z[k] += tx * s; }
    }
    X[n] = t.x; Z[n] = t.z; n++;
    V[n - 1] = 40;
    for (let k = n - 2; k >= 0; k--) {
      const a = Math.max(0, k - 2), b = Math.min(n - 1, k + 2);
      const h = turn(X[k] - X[a], Z[k] - Z[a], X[b] - X[k], Z[b] - Z[k]), len = (Math.hypot(X[k] - X[a], Z[k] - Z[a]) + Math.hypot(X[b] - X[k], Z[b] - Z[k])) / 2;
      const cap = Math.abs(h) < 0.03 ? 60 : Math.max(5, Math.sqrt((lat * len) / Math.abs(h)));
      V[k] = Math.min(cap, Math.sqrt(V[k + 1] * V[k + 1] + 2 * brake * Math.hypot(X[k + 1] - X[k], Z[k + 1] - Z[k])));
    }
    this.n = n;
    return true;
  }

  /** drive; false = no road route (the caller steers itself) */
  drive(g: Game, k: Keys, v: Vehicle, t: P, o: CarOpts): boolean {
    const p = v.position, sp = v.speed, asp = Math.abs(sp), s = o.s, X = this.x, Z = this.z;
    this.age += o.dt;
    const moved = Math.hypot(t.x - this.tx, t.z - this.tz);
    if (!this.n || !(moved < 1.5)) { if (!this.n || !(moved < (o.gap ? 14 : 25)) || (moved > 1.5 && this.age > 3)) if (!this.plan(p.x, p.z, t, !!o.gap, !!o.rush)) return false; }
    const n = this.n;
    let bd = 1e9, bi = this.i;
    for (let j = Math.max(0, this.i - 4); j < Math.min(n, this.i + 30); j++) { const d = (X[j] - p.x) ** 2 + (Z[j] - p.z) ** 2; if (d < bd) { bd = d; bi = j; } }
    this.i = bi;
    if (bd > 15 * 15 && this.age > 2.5) { if (!this.plan(p.x, p.z, t, !!o.gap, !!o.rush)) return false; }
    if (s.rev > 0 && this.behind(g, v, o.rush)) s.rev = 0;
    if (s.rev > 0) { s.rev -= o.dt; if (sp > -3.5) k.hold('KeyS'); k.axis('KeyA', 'KeyD', -s.revDir); this.why = 'reversing'; return true; }

    // the way lies behind us: turn on the spot like a driver (back with opposite lock, then forward), not in a wide circle over the lawn
    if ((this.kCd -= o.dt) <= 0 && asp < 4) {
      const j = Math.min(n - 1, bi + 3);
      CAR.x = X[j]; CAR.z = Z[j];
      const b = bearing(p.x, p.z, v.yaw, CAR);
      if (Math.abs(b.ang) > 1.5) { s.rev = 1.7; s.revDir = b.ang >= 0 ? 1 : -1; this.kCd = 7; }
    }

    // ---- how far is the way free?
    const hz = v.spec.hz, hx = v.spec.hx, reach = Math.min(n - 1, bi + Math.ceil((12 + asp * 2.4) / STEP));
    let cap = Math.min(o.cruise, this.v[bi]), still = false, seen = Infinity;
    this.why = cap < o.cruise ? 'bend' : '';
    const block = (ox: number, oz: number, vx: number, vz: number, r: number, len: number, what: string) => {
      if (Math.abs(ox - p.x) > 70 || Math.abs(oz - p.z) > 70) return;
      for (let j = bi; j <= reach; j++) {
        const jn = Math.min(n - 1, j + 1), jp = jn - 1, L = Math.hypot(X[jn] - X[jp], Z[jn] - Z[jp]) || 1, tx = (X[jn] - X[jp]) / L, tz = (Z[jn] - Z[jp]) / L;
        const qx = X[j] - tz * this.shift, qz = Z[j] + tx * this.shift, dist = (j - bi) * STEP, along = vx * tx + vz * tz;
        const T = along > 2 ? 0 : Math.min(2.2, dist / Math.max(5, asp)); // a car ahead in our direction: where it is; anything else: where it will be
        const ex = ox + vx * T - qx, ez = oz + vz * T - qz;
        if (ex * ex + ez * ez > r * r) continue;
        // behind the bumper it is somebody else's problem
        const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
        if ((ox - p.x) * fx + (oz - p.z) * fz < 0.5) return;
        const room = Math.max(0, Math.min(dist, Math.hypot(ox + vx * T - p.x, oz + vz * T - p.z)) - hz - len - 2), c = Math.max(0, along) + Math.sqrt(2 * BRAKE * room);
        if (room < seen) { seen = room; still = Math.hypot(vx, vz) < 1; }
        if (c < cap) { cap = c; this.why = what; }
        return;
      }
    };
    const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw), hunted = ((g as any).wanted?.level ?? 0) > 0;
    let empty = false; // a parked car right before the bumper: nobody in it who could make room
    let cop = false; // a police car beside us: whoever stands still there is arrested after 3 s (Wanted.arrest)
    for (const c of g.vehicles) {
      if (c === v) continue;
      const q = c.position;
      if (hunted && c.kind === 'police' && (q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 144) cop = true;
      if ((o.hit || o.gap || o.stop) && Math.hypot(q.x - t.x, q.z - t.z) < 3) continue;
      const lv = c.body.linvel(), along = lv.x * sy + lv.z * cy;
      const a = (q.x - p.x) * sy + (q.z - p.z) * cy - hz - c.spec.hz; // straight before the bumper: also while we are off the planned path
      if (a > -2 && a < 4 + asp * asp / 9 && Math.abs((q.x - p.x) * cy - (q.z - p.z) * sy) < hx + c.spec.hx + 0.3) {
        const w = Math.max(0, along) + Math.sqrt(2 * BRAKE * Math.max(0, a - 1.2));
        if (Math.max(0, a - 1.2) < seen) { seen = Math.max(0, a - 1.2); still = Math.hypot(lv.x, lv.z) < 1; }
        if (w < cap) { cap = w; this.why = c.kind; empty = c.driver === null && c.kind !== 'police'; }
      }
      block(q.x, q.z, lv.x, lv.z, hx + Math.max(c.spec.hx, 0.9) + 0.45 + (c.kind === 'police' ? 0.5 : 0), c.spec.hz, c.kind);
    }
    const G = g as any;
    /** somebody right in front of the bumper, wherever the path goes */
    const near = (x: number, z: number, what: string) => {
      const a = (x - p.x) * sy + (z - p.z) * cy - hz;
      if (a < -0.5 || a > 3 + asp * asp / 9 || Math.abs((x - p.x) * cy - (z - p.z) * sy) > hx + 1) return;
      const c = Math.sqrt(2 * 6 * Math.max(0, a - 1.4));
      if (c < cap) { cap = c; this.why = what; }
      if (Math.max(0, a) < seen) { seen = Math.max(0, a); still = true; } // somebody who stays there: go round (after the wait below)
    };
    for (const e of G.pedestrians?.peds ?? []) { if (e.alive && Math.abs(e.position.y - p.y) < 3 /* not the guests of a basement club */) { const q = e.position, w = e.cur || 0; near(q.x, q.z, 'person'); block(q.x, q.z, Math.sin(e.yaw) * w, Math.cos(e.yaw) * w, hx + 1.1, 0.4, 'person'); } }
    for (const e of G.footCops?.cops ?? []) if (e.alive) { near(e.position.x, e.position.z, 'officer'); block(e.position.x, e.position.z, 0, 0, hx + 1.4, 0.4, 'officer'); }
    if ((this.rayT -= o.dt) <= 0) { this.rayT = 0.15; this.solid = this.scan(g, v, bi, reach, this.shift); }
    if (this.solid < 1e3 && !(o.stop && Math.hypot(t.x - p.x, t.z - p.z) < this.solid + 6)) {
      const c = Math.sqrt(2 * BRAKE * Math.max(0, this.solid - hz - 1.5));
      if (this.solid < seen) { seen = this.solid; still = true; }
      if (c < cap) { cap = c; this.why = 'solid'; }
    }

    // ---- something stands in the lane: wait a moment, then go round it on the free side
    this.shiftT -= o.dt;
    if (still && seen < 9 && asp < 2.5) this.waitT += o.dt; else if (asp > 4) this.waitT = 0;
    if (o.rush ? seen < 12 + asp * 1.8 && cap < asp + 3 && this.why !== 'person' && this.why !== 'officer' && this.shiftT <= 0 : still && seen < 16 && (this.waitT > 1.6 || this.why === 'solid') && this.shiftT <= 0) {
      for (const w of [3.8, -4.7, -8.4, 1.8, -2.2]) {
        if (Math.abs(w - this.shift) < 0.6 || !this.freeLane(g, v, bi, w)) continue;
        this.shiftWant = w; this.shiftT = o.rush ? 1.5 : 5; this.waitT = 0; break;
      }
    } else if (o.cruise > 40 && !still && seen < 30 && this.shiftT <= 0) { // top-speed run: past slower traffic
      for (const w of [-4.7, 0, 3.8]) if (Math.abs(w - this.shift) > 0.6 && this.freeLane(g, v, bi, w)) { this.shiftWant = w; this.shiftT = 3; break; }
    } else if (this.shiftT <= 0 && this.shiftWant !== 0 && this.freeLane(g, v, bi, 0)) this.shiftWant = 0;
    this.shift += clamp(this.shiftWant - this.shift, -(o.rush ? 5 : 2.6) * o.dt, (o.rush ? 5 : 2.6) * o.dt);

    // boxed in and no lane free: back off, then nose past it at walking pace (never at people)
    // armed officers who stand before the bonnet and shoot never step aside: roll on at walking pace (no harm to them below 5 m/s), like any player would
    const armed = this.why === 'officer' && ((g as any).wanted?.level ?? 0) >= 2, person = this.why === 'person' || (this.why === 'officer' && !armed);
    this.jamT = asp < 0.8 && cap < 1.5 ? this.jamT + o.dt : asp > 3 ? 0 : this.jamT;
    if (armed && this.jamT > 0.7) { this.jamT = this.holdT = 0; this.creepT = 3; }
    if (empty && this.jamT > 2.5) { this.jamT = this.holdT = 0; this.creepT = 3; if (!this.behind(g, v)) { s.rev = 0.9; s.revDir = -s.revDir; return true; } } // wedged in at the kerb: back a little, then nudge it out of the way
    if (cop && this.jamT > 0.7) { // no waiting: back, then push past, until there is a way out
      this.jamT = this.shiftT = this.holdT = 0; this.creepT = 2.5; s.rev = 1.3; s.revDir = -s.revDir; return true;
    }
    if (o.rush && !person && this.jamT > 1.2) { this.jamT = this.shiftT = this.holdT = 0; this.creepT = 2.5; s.rev = 1.1; s.revDir = -s.revDir; return true; }
    if (this.jamT > (o.gap ? 6 : 4.5)) { this.jamT = 0; this.shiftT = 0; s.rev = 1.6 + Math.min(2, this.jams) * 0.7; s.revDir = -s.revDir; if (++this.jams > 1) this.holdT = 6; else this.creepT = 3.5; return true; } // (jammed again: give the other one room and time)
    if ((this.creepT -= o.dt) > 0 && !person && (cop || armed || empty || seen > 0.6)) { cap = Math.max(cap, 3); this.why += '+creep'; }

    if (asp > 7) this.jams = 0;
    if ((this.holdT -= o.dt) > 0) { cap = 0; this.why = 'letting it pass'; }

    // on the wrong side of the road: slowly, somebody may come the other way
    const pass = o.rush ? 17 : 8;
    if (this.shift < -3 && o.cruise < 40 && cap > pass) { cap = pass; this.why = 'passing'; }

    // ---- stop point, or a distance to keep
    const dT = Math.hypot(t.x - p.x, t.z - p.z);
    if (o.gap) { const c = Math.max(0, (o.vt ?? 0) + (dT - o.gap) * 0.45); if (c < cap) { cap = c; this.why = 'gap'; } }
    else if (o.stop) cap = Math.min(cap, Math.sqrt(2 * 4 * Math.max(0, Math.min(dT, (n - bi) * STEP + 2) - o.stopR * 0.45)));

    // they came closer than we want: roll back a little
    if (o.gap && dT < o.gap * 0.62 && asp < 3.5 && !this.behind(g, v)) { if (sp > -2.5) k.hold('KeyS'); this.why = 'too close'; return true; }

    // ---- steer (pure pursuit) and pedals
    const look = 5.5 + asp * 0.42;
    let j = bi, acc = 0;
    while (j < n - 1 && acc < look) { acc += STEP; j++; }
    const jp = Math.max(0, j - 1), L = Math.hypot(X[j] - X[jp], Z[j] - Z[jp]) || 1;
    CAR.x = X[j] - ((Z[j] - Z[jp]) / L) * this.shift; CAR.z = Z[j] + ((X[j] - X[jp]) / L) * this.shift;
    const { ang } = bearing(p.x, p.z, v.yaw, CAR);
    k.axis('KeyA', 'KeyD', ang * 2.2);
    let want = cap * (1 - Math.min(0.7, Math.max(0, Math.abs(ang) - 0.12) * 0.8));
    if (cap > 4) want = Math.max(want, 3.8);
    if (Math.abs(ang) > 1.7) want = Math.min(want, 4.5); // turning round
    if (sp < want - 0.5) k.hold('KeyW'); else if (sp > want + 0.8 && sp > 0.6) k.hold('KeyS');
    if (want < 0.4 && asp < 1.4) k.hold('Space');
    if (k.set.has('KeyW') && asp < 0.8) { if ((s.stuck += o.dt) > (o.rush ? 1 : 2.2)) { s.stuck = 0; s.rev = 1.7; s.revDir = ang >= 0 ? 1 : -1; } } else s.stuck = 0;
    return true;
  }

  /** something or somebody right behind the car? (`people`: only somebody; pinned by a police car we push it back) */
  private behind(g: Game, v: Vehicle, people = false): boolean {
    const p = v.position, fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), hz = v.spec.hz, len = hz + 1.2 + Math.max(0, -v.speed) * 0.45;
    this.d.x = -fx; this.d.y = 0; this.d.z = -fz;
    for (let q = -1; q <= 1 && !people; q++) {
      const s = q * v.spec.hx * 0.95;
      this.o.x = p.x - fz * s; this.o.y = p.y + 0.1; this.o.z = p.z + fx * s;
      const h = g.world.castRay(this.ray, len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, v.body);
      if (h) return true;
    }
    for (let l = 0; l < 2; l++) for (const e of (l ? (g as any).footCops?.cops : (g as any).pedestrians?.peds) ?? []) {
      if (!e.alive || Math.abs(e.position.y - p.y) > 3) continue;
      const a = -((e.position.x - p.x) * fx + (e.position.z - p.z) * fz);
      if (a > 0 && a < len + 1 && Math.abs((e.position.x - p.x) * fz - (e.position.z - p.z) * fx) < v.spec.hx + 0.7) return true;
    }
    return false;
  }

  /** metres to the first fixed or loose thing on the path (chords of the path, car width); Infinity = free */
  private scan(g: Game, v: Vehicle, bi: number, reach: number, shift: number): number {
    const X = this.x, Z = this.z, y = v.position.y + 0.1;
    let ax = v.position.x, az = v.position.z, dist = 0;
    for (let j = Math.min(this.n - 1, bi + 2); j <= reach; j += 3) {
      const jp = Math.max(0, j - 1), L0 = Math.hypot(X[j] - X[jp], Z[j] - Z[jp]) || 1;
      const bx = X[j] - ((Z[j] - Z[jp]) / L0) * shift, bz = Z[j] + ((X[j] - X[jp]) / L0) * shift;
      const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1;
      this.d.x = dx / L; this.d.y = 0; this.d.z = dz / L;
      for (let q = -1; q <= 1; q++) {
        const s = q * v.spec.hx * 0.95;
        this.o.x = ax - this.d.z * s; this.o.y = y; this.o.z = az + this.d.x * s;
        const h = g.world.castRayAndGetNormal(this.ray, L, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, v.body, (c) => !g.vehicleByCollider.has(c.handle) && c !== (g.player as any).collider);
        if (h && Math.abs(h.normal.y) < 0.6) return dist + h.timeOfImpact;
      }
      ax = bx; az = bz; dist += L;
    }
    return Infinity;
  }

  /** is the lane `w` metres right of ours free of cars and things for the next 26 m? */
  private freeLane(g: Game, v: Vehicle, bi: number, w: number): boolean {
    const X = this.x, Z = this.z, end = Math.min(this.n - 1, bi + 9), far = Math.min(this.n - 1, bi + (w < -3 ? 20 : 9));
    for (const c of g.vehicles) {
      if (c === v) continue;
      const q = c.position;
      if (Math.abs(q.x - v.position.x) > 65 || Math.abs(q.z - v.position.z) > 65) continue;
      for (let j = bi; j < far; j++) {
        const L = Math.hypot(X[j + 1] - X[j], Z[j + 1] - Z[j]) || 1;
        const ex = q.x - (X[j] - ((Z[j + 1] - Z[j]) / L) * w), ez = q.z - (Z[j] + ((X[j + 1] - X[j]) / L) * w);
        if (ex * ex + ez * ez < 2.6 * 2.6 && (j < end || w < -3 || Math.abs(c.speed) > 1)) return false;
      }
    }
    return this.scan(g, v, bi, end, w) > 20;
  }
}

const CAR: P = { x: 0, z: 0 };
/** signed angle between two directions */
function turn(ax: number, az: number, bx: number, bz: number): number { return Math.atan2(ax * bz - az * bx, ax * bx + az * bz); }
