import * as THREE from 'three';
import { City } from '../world/City';
import { signalAt } from '../world/Props';
import { globalUniforms } from '../render/Gfx';
import type { Vehicle } from '../entities/Vehicle';
import { RuralNav, NR, type RRoad, type RLink } from './RuralNav';
import { gridCost, gridSearch } from './GridRoute';
import { pierOnLine } from './MedianPiers';

const HPI = Math.PI / 2;
/** distance from the car centre to the junction centre at which a stopped car sits (stop line ~11 m + half car length). */
const STOP_D = 13.3;
const COP = /police|swat|sheriff|cop|army|tank/i;
const MAXV = 256;

/** Per-physics-step kinematic snapshot of every vehicle, shared by all drivers (avoids per-driver allocation). */
const S = {
  stamp: -1, n: 0, v: [] as Vehicle[],
  x: new Float32Array(MAXV), z: new Float32Array(MAXV), fx: new Float32Array(MAXV), fz: new Float32Array(MAXV),
  sp: new Float32Array(MAXV), long: new Float32Array(MAXV), siren: new Uint8Array(MAXV), dead: new Uint8Array(MAXV), blk: new Uint8Array(MAXV),
};
const _snapF = new THREE.Vector3(); // forward() scratch: refreshSnap reads f.x / f.z only
function refreshSnap(vs: Vehicle[]) {
  const n = Math.min(vs.length, MAXV);
  S.n = n; S.v.length = n;
  for (let i = 0; i < n; i++) {
    const v = vs[i], t = v.position, f = v.forward(_snapF);
    const l = Math.hypot(f.x, f.z) || 1;
    S.v[i] = v; S.x[i] = t.x; S.z[i] = t.z; S.fx[i] = f.x / l; S.fz[i] = f.z / l;
    S.long[i] = Math.max(0, v.spec.hz - 2.4); // half length beyond a car's: the gaps below are centre to centre for cars
    S.sp[i] = v.speed; S.siren[i] = v.siren ? 1 : 0; S.dead[i] = v.destroyed ? 1 : 0; S.blk[i] = (v as any)._blk ? 1 : 0;
  }
}

/** Intersection reservations: which axis currently owns a junction (timeout-protected, so no deadlock). */
const claims = new Map<number, { ax: number; n: number; t: number }>();
const clock = () => globalUniforms.uTime.value as number;

/**
 * Lane-following AI driver for the grid city (right-hand traffic).
 * A route state is: which road line we are on (axis + line coord), travel direction and lane offset.
 * Steering is pure-pursuit toward a look-ahead point on the lane (or a quarter-circle arc through a junction);
 * turns are chosen at intersections. Obeys signals (obeySignals), yields to sirens, passes stopped cars, honks, panics.
 */
export class Driver {
  /** set by Traffic: honk callback (position is a fresh clone) */
  static onHorn: ((p: THREE.Vector3) => void) | null = null;
  /** incremented once per physics step by Traffic so the vehicle snapshot refreshes */
  static stepId = 0;

  axis: 'x' | 'z' = 'z'; // direction of travel axis
  line = 0; // coordinate of road centre on the other axis
  dir: 1 | -1 = 1;
  lane = 2.2;
  cruise = 12;
  aggression = 0; // 0 = law-abiding, 1 = maniac
  /** stop for red / amber lights (default off; Traffic.adopt turns it on). Aggression >= 0.5 and panic ignore lights. */
  obeySignals = false;
  /** ordinary civilian: reacts to shots / explosions / collisions (set by Traffic) */
  civilian = false;
  stuckTime = 0;
  /** When set, turns are chosen to approach this point (pursuit / GPS routing) instead of randomly. */
  goal: THREE.Vector3 | null = null;
  /** line buses: pass `goal` in this direction (the stop is on the right-hand side), by the shortest way round the blocks */
  goalWay: { axis: 'x' | 'z'; dir: 1 | -1 } | null = null;
  /** the hero of a filmed scene: never waits for a crossing that cross traffic has reserved (it stood there for up to 6 s, 14 m before the junction) */
  express = false;
  /** hold the car stationary (parked / fled / pulled over by a script) */
  hold = false;
  // reaction timers (s)
  panicT = 0; rageT = 0; pullT = 0; yieldT = 0;
  rageTarget: THREE.Vector3 | null = null;
  hitCd = 0;
  /** seconds spent blocked by a stationary obstacle */
  blockedT = 0;
  /** rural stuck watchdog: seconds stopped with an obstacle within 6 m (Traffic despawns > 20 s when out of view) */
  deadT = 0;
  private freeStillT = 0; private forceGoT = 0;
  // ---- bus route (grid city): loop of 3x3 blocks, x0->x1 on z0, z0->z1 on x1, x1->x0 on z1, z1->z0 on x0; stop at every corner (every 3 blocks)
  busRoute: { x0: number; x1: number; z0: number; z1: number } | null = null;
  private busStopKey = ''; private busDwellT = Number.NaN;

  // ---- polyline (outskirts) mode ----
  /** when set the driver follows this rural road polyline instead of the city grid */
  rural: RRoad | null = null;
  rIdx = 0; rDir: 1 | -1 = 1; rOff = 2.5;
  /** personality multiplier on the road's posted speed */
  rFactor = 1;
  /** beyond the grid and not on any rural road: drives straight at `goal` (cops) or stops */
  offroad = false;
  private rOffEff = 2.5; private rChk = 0; private rLinkDone = -1; private rTurn: RLink | null = null; private rTurnDir: 1 | -1 = 1;

  private laneEff = 2.2;
  private homeLane = 2.2;
  private passing = false; private passT = 0; private chkT = 0;
  private decidedAt = Number.NaN;
  private nextTurn: 'straight' | 'left' | 'right' = 'straight';
  private reverseTime = 0;
  private honkCd = 0;
  private waitT = 0;
  // junction reservation
  private claimKey = -1; private claimT = 0; private claimCx = 0; private claimCz = 0;
  // turn arc
  private arcOn = false; private arcT = 0; private arcR = 8;
  private aOx = 0; private aOz = 0; private aS0x = 0; private aS0z = 0; private aDx = 0; private aDz = 0;
  private arcAxis: 'x' | 'z' = 'z'; private arcLine = 0; private arcDir: 1 | -1 = 1;

  constructor(public car: Vehicle) {
    this.snapToNearestLane();
  }

  /** Make the driver panic: flee faster, ignore lights, for `secs`. */
  panic(secs = 10) { this.panicT = Math.max(this.panicT, secs); this.pullT = 0; this.yieldT = 0; }
  /** Road rage: chase / ram `target` for `secs`. */
  /** the goal changed in the middle of a block: decide the next crossing again */
  replan() { if (!this.arcOn) this.decidedAt = Number.NaN; }
  rage(target: THREE.Vector3, secs = 12) { this.rageT = secs; this.rageTarget = target; this.goal = target; this.pullT = 0; }

  /** Put this (grid-mode) driver on a looped bus route that contains its current road segment. Returns false when the loop would leave the city. */
  setBusRoute(): boolean {
    const P = City.PITCH, L = 3 * P, E = City.EXTENT - P, p = this.car.position, al = this.axis === 'z' ? p.z : p.x;
    let x0: number, z0: number;
    if (this.axis === 'x' && this.dir > 0) { x0 = (Math.floor(al / P) - 1) * P; z0 = this.line; }
    else if (this.axis === 'z' && this.dir > 0) { x0 = this.line - L; z0 = (Math.floor(al / P) + 2) * P - L; }
    else if (this.axis === 'x') { x0 = (Math.ceil(al / P) + 1) * P - L; z0 = this.line - L; }
    else { x0 = this.line; z0 = (Math.ceil(al / P) - 2) * P; }
    const R = { x0, x1: x0 + L, z0, z1: z0 + L };
    if (Math.abs(R.x0) > E || Math.abs(R.x1) > E || Math.abs(R.z0) > E || Math.abs(R.z1) > E || this.rural || this.offroad) return false;
    this.busRoute = R; this.civilian = false; this.cruise = Math.min(this.cruise, 11);
    return true;
  }
  /** corner turn required by the bus loop at the junction `nextI` ahead ('straight' elsewhere) */
  private busTurn(nextI: number, leftSign: number): 'straight' | 'left' | 'right' {
    const R = this.busRoute!, eq = (a: number, b: number) => Math.abs(a - b) < 1;
    let cd = 0;
    if (this.axis === 'x' && this.dir > 0 && eq(nextI, R.x1)) cd = 1;
    else if (this.axis === 'z' && this.dir > 0 && eq(nextI, R.z1)) cd = -1;
    else if (this.axis === 'x' && this.dir < 0 && eq(nextI, R.x0)) cd = -1;
    else if (this.axis === 'z' && this.dir < 0 && eq(nextI, R.z0)) cd = 1;
    return cd === 0 ? 'straight' : cd === leftSign ? 'left' : 'right';
  }

  /** Adopt the lane that best matches the car's current position and heading. */
  snapToNearestLane() {
    const p = this.car.position, f = this.car.forward();
    this.rural = null; this.offroad = false;
    if (RuralNav.offGrid(p.x, p.z, 12)) {
      if (this.trySnapRural(p.x, p.z, f.x, f.z)) return;
      this.offroad = true; return;
    }
    if (Math.abs(f.z) >= Math.abs(f.x)) { this.axis = 'z'; this.dir = f.z >= 0 ? 1 : -1; this.line = City.snapRoad(p.x); }
    else { this.axis = 'x'; this.dir = f.x >= 0 ? 1 : -1; this.line = City.snapRoad(p.z); }
    this.lane = Math.random() < 0.5 ? 2.2 : 6.4;
    this.laneEff = this.homeLane = this.lane;
    this.passing = false; this.arcOn = false;
    this.decidedAt = Number.NaN;
    this.releaseClaim();
  }

  /** Re-adopt the nearest lane if the car has ended up far from its route (after a crash / pursuit). */
  snapIfLost() {
    const p = this.car.position;
    if (this.rural) { const r = this.rural; if ((r.x[this.rIdx] - p.x) ** 2 + (r.z[this.rIdx] - p.z) ** 2 > 22 * 22) { const g = this.goal; this.snapToNearestLane(); this.goal = g; } return; }
    if (this.offroad) { if (!RuralNav.offGrid(p.x, p.z, 12)) { const g = this.goal; this.snapToNearestLane(); this.goal = g; } return; }
    const cross = this.axis === 'z' ? p.x : p.z;
    if (Math.abs(cross - this.line) > 16) { const g = this.goal; this.snapToNearestLane(); this.goal = g; this.lane = 2.2; this.laneEff = 2.2; this.homeLane = 2.2; }
  }

  /** Join the nearest rural road (within 18 m) in the direction we are facing. */
  trySnapRural(px: number, pz: number, fx: number, fz: number): boolean {
    const nav = RuralNav.get();
    if (!nav || !nav.nearest(px, pz, 18)) return false;
    const r = nav.roads[NR.road], i = NR.idx;
    const dir: 1 | -1 = fx * r.tx[i] + fz * r.tz[i] >= 0 ? 1 : -1;
    const side = (px - r.x[i]) * (-r.tz[i] * dir) + (pz - r.z[i]) * (r.tx[i] * dir);
    this.setRural(r, i, dir, r.kind === 'highway' && Math.abs(side) > 4 ? r.laneOff2 : r.laneOff);
    return true;
  }

  /** Place the driver on a rural road polyline (idx, travel direction, lane offset right of centre). */
  setRural(r: RRoad, idx: number, dir: 1 | -1, off: number) {
    this.rural = r; this.rIdx = idx; this.rDir = dir; this.rOff = this.rOffEff = off;
    this.offroad = false; this.arcOn = false; this.passing = false; this.rTurn = null; this.rLinkDone = -1;
    this.releaseClaim();
  }

  /** Set the lane offset immediately (no glide). */
  setLane(l: number) { this.lane = this.laneEff = this.homeLane = l; }
  /** The kerb lane is closed ahead (Roadworks): glide over to the inner lane and stay there. */
  useInnerLane() { this.lane = this.homeLane = 2.2; this.passing = false; }

  private releaseClaim() {
    if (this.claimKey < 0) return;
    const c = claims.get(this.claimKey);
    if (c) { c.n--; if (c.n <= 0) claims.delete(this.claimKey); }
    this.claimKey = -1;
  }

  /** World-space lane centre coordinate on the cross axis for a lane offset. */
  private laneCoordFor(l: number): number {
    // Facing +z the right-hand side is -x; facing +x the right-hand side is +z.
    return this.axis === 'z' ? this.line - this.dir * l : this.line + this.dir * l;
  }

  /** Is the lane at offset `l` free of vehicles from 9 m behind to `reach` m ahead? */
  private laneFree(l: number, along: number, reach: number, side = 2.5): boolean {
    const lc = this.laneCoordFor(l), car = this.car, z = this.axis === 'z';
    for (let i = 0; i < S.n; i++) {
      if (S.v[i] === car) continue;
      const cross = z ? S.x[i] : S.z[i], al = z ? S.z[i] : S.x[i];
      const rel = (al - along) * this.dir;
      if (Math.abs(cross - lc) < side && rel > -9 - S.long[i] && rel < reach + S.long[i]) return false;
    }
    return true;
  }

  /** nothing within 8 m behind the rear bumper */
  private rearFree(px: number, pz: number, fx: number, fz: number, rx: number, rz: number): boolean {
    for (let i = 0; i < S.n; i++) {
      if (S.v[i] === this.car) continue;
      const dx = S.x[i] - px, dz = S.z[i] - pz, ah = dx * fx + dz * fz;
      if (ah < 0 && ah > -8 - this.car.spec.hz - S.long[i] - 2.4 && Math.abs(dx * rx + dz * rz) < 2.3) return false;
    }
    return true;
  }

  private arcTheta(px: number, pz: number) {
    const qx = px - this.aOx, qz = pz - this.aOz;
    return Math.atan2(qx * this.aDx + qz * this.aDz, qx * this.aS0x + qz * this.aS0z);
  }

  // ---- cop pursuit sanity (goal unreachable by lane graph / no progress): approach the nearest lane point, stop, hold with lights on
  pursuit: 'none' | 'chase' | 'approach' | 'hold' = 'none';
  pReason = ''; pLpX = 0; pLpZ = 0; pLd = 0; pGoalD = 0; pNoProg = 0;
  private pAx = Infinity; private pAz = 0; private pAnchT = 0;
  private pChk = 0; private pBest = Infinity; private pHoldT = 0; private pLp = new THREE.Vector3();

  update(dt: number, others: Vehicle[]): void {
    const g = this.goal;
    if (!g || this.civilian || this.panicT > 0) { this.pursuit = 'none'; this.updateCore(dt, others); return; }
    this.pChk -= dt;
    if (this.pHoldT > 0) this.pHoldT -= dt;
    if (this.pChk <= 0) { this.pChk = 0.5; this.evalPursuit(g, 0.5); }
    if (this.pursuit === 'hold') { const i = this.car.input; i.throttle = this.car.speed > 1.5 ? -1 : 0; i.steer = 0; i.handbrake = Math.abs(this.car.speed) < 6; return; }
    if (this.pursuit === 'approach') {
      this.goal = this.pLp; this.updateCore(dt, others); this.goal = g;
      const p = this.car.position, lpD = Math.hypot(this.pLpX - p.x, this.pLpZ - p.z), i = this.car.input;
      if (lpD < 160 && this.car.speed > Math.sqrt(8 * Math.max(0, lpD - 8)) + 1.5) { i.throttle = Math.min(i.throttle, -0.7); i.handbrake = false; }
      return;
    }
    this.updateCore(dt, others);
  }

  private evalPursuit(g: THREE.Vector3, step: number) {
    const p = this.car.position, E = City.EXTENT;
    const gx = g.x, gz = g.z;
    let lx = gx, lz = gz, ld = Infinity;
    if (Math.abs(gx) <= E + 6 && Math.abs(gz) <= E + 6) {
      const nx = City.snapRoad(gx), nz = City.snapRoad(gz), dxv = Math.abs(gx - nx), dzv = Math.abs(gz - nz);
      if (dxv < dzv) { lx = nx; lz = Math.max(-E, Math.min(E, gz)); ld = dxv; } else { lx = Math.max(-E, Math.min(E, gx)); lz = nz; ld = dzv; }
    } else {
      const nav = RuralNav.get();
      if (nav && nav.nearest(gx, gz, 500)) { const r = nav.roads[NR.road], i = NR.idx; lx = r.x[i]; lz = r.z[i]; ld = Math.sqrt(NR.d2); }
    }
    this.pLpX = lx; this.pLpZ = lz; this.pLd = ld; this.pLp.set(lx, 0, lz);
    const goalD = Math.hypot(gx - p.x, gz - p.z), lpD = Math.hypot(lx - p.x, lz - p.z);
    this.pGoalD = goalD;
    const unreachable = ld > 28;
    if (this.pursuit === 'hold' && this.pHoldT <= 0 && this.pReason === 'stalled') { this.pursuit = 'chase'; this.pBest = Infinity; this.pNoProg = 0; }
    if (unreachable) {
      if (ld === Infinity) { this.pursuit = 'hold'; this.pReason = 'no lane near target'; return; }
      if (this.pursuit === 'hold' && lpD < 30) return; // stay parked until the target comes back to the road network
      if (lpD < 14) { this.pursuit = 'hold'; this.pReason = 'target ' + Math.round(ld) + ' m off-road: held at nearest lane point'; return; }
      if (this.pursuit !== 'approach') { this.pBest = Infinity; this.pNoProg = 0; }
      this.pursuit = 'approach'; this.pReason = 'target off-road: driving to nearest lane point';
      if (lpD < this.pBest - 10) { this.pBest = lpD; this.pNoProg = 0; } else this.pNoProg += step;
      if (this.pNoProg > 15) { this.pursuit = 'hold'; this.pReason = 'no route to lane point'; }
      return;
    }
    if (this.pursuit === 'hold' && this.pReason !== 'stalled') { this.pursuit = 'chase'; this.pBest = Infinity; this.pNoProg = 0; }
    if (this.pursuit === 'hold') return;
    this.pursuit = 'chase'; this.pReason = '';
    // stalled = the car itself barely moved over 10 s while still far from the target (ping-pong / wedged); a fast fleeing target does not count
    if (this.pAx === Infinity) { this.pAx = p.x; this.pAz = p.z; this.pAnchT = 0; }
    this.pAnchT += step; this.pNoProg = this.pAnchT;
    if (this.pAnchT >= 10) {
      const moved = Math.hypot(p.x - this.pAx, p.z - this.pAz); this.pAx = p.x; this.pAz = p.z; this.pAnchT = 0; this.pNoProg = 0;
      if (COP.test(this.car.kind) && moved < 20 && goalD > 45) { /* (buses, sweepers, vans: a red light is no reason to park in the lane) */ this.pursuit = 'hold'; this.pReason = 'stalled'; this.pHoldT = 12; }
    }
  }

  private updateCore(dt: number, others: Vehicle[]): void {
    if (S.stamp !== Driver.stepId) { refreshSnap(others); S.stamp = Driver.stepId; }
    const car = this.car, pp = car.position;
    const px = pp.x, pz = pp.z;
    const f = car.forward();
    let fx = f.x, fz = f.z; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    const rx = -fz, rz = fx; // right of forward
    const sp = Math.abs(car.speed);
    const now = clock();

    if (this.panicT > 0) this.panicT -= dt;
    if (this.pullT > 0) this.pullT -= dt;
    if (this.hitCd > 0) this.hitCd -= dt;
    if (this.honkCd > 0) this.honkCd -= dt;
    if (this.yieldT > 0) this.yieldT -= dt;
    if (this.rageT > 0) { this.rageT -= dt; if (this.rageT <= 0) { if (this.goal === this.rageTarget) this.goal = null; this.rageTarget = null; } }
    const ag = Math.max(this.aggression, this.panicT > 0 || this.rageT > 0 ? 0.8 : 0);

    if (this.hold) {
      car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true; this.stuckTime = 0; this.idleT = 0; (car as any)._yld = false;
      return;
    }

    // ---- road rage: ram the player directly once close
    if (this.rageT > 0 && this.rageTarget) {
      const tx = this.rageTarget.x - px, tz = this.rageTarget.z - pz, dist = Math.hypot(tx, tz);
      if (dist < 55) {
        const ang = Math.atan2(fz * tx - fx * tz, fx * tx + fz * tz);
        let steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
        let throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1;
        if (throttle < 0) steer = -steer;
        if (Math.abs(ang) > 0.6 && sp > 14) throttle = 0.2;
        if (dist < 5 && sp > 4) throttle = 0.3;
        car.input.throttle = throttle; car.input.steer = steer; car.input.handbrake = false;
        if (sp < 0.8 && throttle > 0) this.stuckTime += dt; else this.stuckTime = Math.max(0, this.stuckTime - dt);
        if (this.stuckTime > 1.6) { car.input.throttle = -1; car.input.steer = -steer; if (this.stuckTime > 3) this.stuckTime = 0; }
        return;
      }
    }

    // ---- outskirts: rural polyline mode / off-grid fallback
    if (!this.rural) {
      this.rChk -= dt;
      if (this.rChk <= 0 && RuralNav.offGrid(px, pz, 12)) { this.rChk = 0.4; this.offroad = !this.trySnapRural(px, pz, fx, fz); }
      else if (this.offroad && !RuralNav.offGrid(px, pz, 12)) { this.offroad = false; this.snapToNearestLane(); }
    }
    car.hazards = false; car.doorsOpen = false; // (re)set by the bus-stop logic below
    car.indicator = 0; // turn intent for the lamps (set below when approaching / taking a junction turn)
    if (this.rural) { this.updateRural(dt, px, pz, fx, fz, rx, rz, sp, ag, pp); return; }
    if (this.offroad) { this.updateOffroad(dt, px, pz, fx, fz, sp); return; }

    // ---- finish a turn arc
    if (this.arcOn) {
      this.arcT += dt;
      if (this.arcTheta(px, pz) > HPI - 0.07 || this.arcT > 7) {
        this.arcOn = false;
        this.axis = this.arcAxis; this.line = this.arcLine; this.dir = this.arcDir;
        this.nextTurn = 'straight'; this.decidedAt = Number.NaN;
      }
    }

    const P = City.PITCH;
    const along = this.axis === 'z' ? pz : px;
    // Next intersection centre ahead of us.
    const nextI = (this.dir > 0 ? Math.floor(along / P + 1e-3) + 1 : Math.ceil(along / P - 1e-3) - 1) * P;
    const distI = Math.abs(nextI - along);

    // ---- keep lane target / smooth lane changes
    if (this.goalWay) { this.homeLane = 2.2; if (!this.passing) this.lane = 2.2; } // a bus does not fit between the lanes and the cars at the kerb
    let tl = this.lane;
    if (this.yieldT > 0 || this.pullT > 0) tl = 6.4;
    // monorail piers on the middle line: stay on this side of them, with 1.2 m of air, and change sides only where the gap is long enough
    const keep = car.spec.hx + 1.22;
    if ((tl < keep || this.laneEff < keep) && pierOnLine(this.axis, this.line, along, this.dir, car.spec.hz + 1.5, 10 + sp * 1.2)) {
      const side = Math.abs(this.laneEff) >= keep - 0.3 ? Math.sign(this.laneEff) : tl < 0 ? -1 : 1;
      tl = side * Math.max(keep, tl * side);
    }
    const dl = tl - this.laneEff, ls = 2.4 * dt;
    this.laneEff += Math.abs(dl) < ls ? dl : Math.sign(dl) * ls;

    // ---- decide what to do at the upcoming intersection (once per intersection)
    const leftSign = this.axis === 'z' ? this.dir : -this.dir; // sign of cross-axis travel when turning left
    if (!this.arcOn && this.decidedAt !== nextI) {
      this.decidedAt = nextI;
      if (this.passing || this.lane < 0) { this.lane = this.homeLane; this.passing = false; }
      const opts: ('straight' | 'left' | 'right')[] = [];
      const E = City.EXTENT;
      const canStraight = Math.abs(nextI + this.dir * P) <= E + 1 || (Math.abs(nextI) >= E - 1 && (RuralNav.get()?.hasExit(this.axis, this.line, this.dir) ?? false));
      const crossPos = this.line;
      if (canStraight) opts.push('straight', 'straight');
      if (Math.abs(crossPos + leftSign * P) <= E + 1) opts.push('left');
      if (Math.abs(crossPos - leftSign * P) <= E + 1) opts.push('right');
      this.nextTurn = opts.length ? opts[Math.floor(Math.random() * opts.length)] : 'straight';
      if (!opts.length) this.nextTurn = 'left';
      let gtx = 0, gtz = 0, exitHere = false;
      if (this.goal && opts.length && !this.busRoute) {
        gtx = this.goal.x; gtz = this.goal.z;
        if (RuralNav.offGrid(gtx, gtz, 14)) { // goal outside the city: head for the nearest grid exit road first (no corner ping-pong)
          const ex = RuralNav.get()?.exitFor(px, pz, gtx, gtz);
          if (ex) { gtx = ex.x; gtz = ex.z; exitHere = canStraight && Math.abs((this.axis === 'z' ? this.line : nextI) - ex.x) < 1 && Math.abs((this.axis === 'z' ? nextI : this.line) - ex.z) < 1; }
        }
      }
      if (this.busRoute) this.nextTurn = this.busTurn(nextI, leftSign); // bus: follow the loop
      else if (exitHere) this.nextTurn = 'straight';
      else if (this.goal && opts.length) {
        // Greedy routing: pick the exit whose next intersection is closest to the goal.
        let best = Infinity; const way = this.goalWay;
        if (way) gridSearch(gtx, gtz, way.axis, way.dir);
        for (const o of new Set(opts)) {
          let x: number, z: number;
          const step = o === 'straight' ? this.dir * P : (o === 'left' ? leftSign : -leftSign) * P;
          if (this.axis === 'z') { x = this.line + (o === 'straight' ? 0 : step); z = nextI + (o === 'straight' ? step : 0); }
          else { z = this.line + (o === 'straight' ? 0 : step); x = nextI + (o === 'straight' ? step : 0); }
          const d = way ? gridCost(x, z, o === 'straight' ? this.axis : this.axis === 'z' ? 'x' : 'z', step) : Math.abs(x - gtx) + Math.abs(z - gtz);
          if (d < best) { best = d; this.nextTurn = o; }
        }
      }
    }

    // ---- begin a quarter-circle through the junction
    if (!this.arcOn && this.nextTurn !== 'straight') {
      const right = this.nextTurn === 'right';
      const a = THREE.MathUtils.clamp(this.laneEff, 1.6, 7), R = right ? 8.5 : 10;
      const startD = right ? a + R : R - a;
      if (distI <= startD) {
        const cx = this.axis === 'z' ? this.line : nextI, cz = this.axis === 'z' ? nextI : this.line;
        const dx = this.axis === 'z' ? 0 : this.dir, dz = this.axis === 'z' ? this.dir : 0;
        const rrx = -dz, rrz = dx, sg = right ? 1 : -1;
        const Xx = cx + rrx * a - dx * a * sg, Xz = cz + rrz * a - dz * a * sg;
        const Ex = Xx - dx * R, Ez = Xz - dz * R;
        this.aOx = Ex + rrx * R * sg; this.aOz = Ez + rrz * R * sg;
        this.aS0x = -rrx * sg; this.aS0z = -rrz * sg; this.aDx = dx; this.aDz = dz; this.arcR = R;
        this.arcAxis = this.axis === 'z' ? 'x' : 'z';
        this.arcLine = nextI;
        this.arcDir = (right ? -leftSign : leftSign) as 1 | -1;
        this.arcOn = true; this.arcT = 0;
      }
    }

    // ---- pursuit target
    let tx: number, tz: number, turning = false, arcCap = Infinity;
    if (this.arcOn) {
      const R = this.arcR, th = THREE.MathUtils.clamp(this.arcTheta(px, pz), 0, HPI);
      const tt = th + (3.2 + sp * 0.45) / R;
      if (tt <= HPI) {
        const c = Math.cos(tt), s = Math.sin(tt);
        tx = this.aOx + R * (c * this.aS0x + s * this.aDx); tz = this.aOz + R * (c * this.aS0z + s * this.aDz);
      } else {
        const ex = this.aOx + R * this.aDx, ez = this.aOz + R * this.aDz, extra = (tt - HPI) * R;
        tx = ex - this.aS0x * extra; tz = ez - this.aS0z * extra;
      }
      arcCap = 5.2 + R * 0.28 + ag * 4;
    } else {
      const look = 7 + sp * 0.55, lc = this.laneCoordFor(this.laneEff);
      if (this.axis === 'z') { tx = lc; tz = along + this.dir * look; } else { tx = along + this.dir * look; tz = lc; }
      if (this.nextTurn !== 'straight' && distI < 24) turning = true;
      if (this.nextTurn !== 'straight' && (distI < 40 || this.arcOn)) car.indicator = this.nextTurn === 'right' ? 1 : -1;
    }
    const tvx = tx - px, tvz = tz - pz;
    // signed angle from forward to target; positive = target is to the car's left (+x when facing +z)
    const ang = Math.atan2(fz * tvx - fx * tvz, fx * tvx + fz * tvz);
    let steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);

    // ---- speed control
    let want = this.cruise * (1 + ag * 1.6);
    if (turning) want = Math.min(want, 7.5 + ag * 5);
    want = Math.min(want, arcCap);
    want *= 1 - Math.min(0.6, Math.abs(ang) * 0.9);
    let waiting = false; // held by a signal / junction reservation (not an obstacle)

    // ---- traffic signals + junction reservation
    if (!this.arcOn) {
      const ix = Math.round((this.axis === 'z' ? this.line : nextI) / P), iz = Math.round((this.axis === 'z' ? nextI : this.line) / P);
      const dStop = distI - STOP_D;
      const brakeTo = (d: number) => Math.sqrt(2 * 3.2 * Math.max(0, d));
      if (this.obeySignals && ag < 0.5 && distI > 9.5 && Math.abs(ix) <= City.HALF && Math.abs(iz) <= City.HALF) {
        const sig = signalAt(this.axis, ix, iz);
        if (sig !== 'green') {
          const goOn = (sp > 2.5 && dStop < -1.5) || (sig === 'amber' && sp * sp / 8 > dStop);
          if (!goOn) { want = Math.min(want, brakeTo(dStop)); if (dStop < 0.6) want = 0; waiting = true; }
        }
      }
      // bus stop: before each loop corner, stop at the kerb, hazards + doors open for 6-9 s, then pull out once nothing fast is closing from behind
      if (this.busRoute && this.nextTurn !== 'straight' && distI < 70) {
        const key = this.axis + this.line + ':' + nextI;
        if (this.busStopKey !== key) {
          const d = distI - 24;
          want = Math.min(want, brakeTo(d)); waiting = true;
          if (d < 1.5 && sp < 0.8) {
            want = 0; car.hazards = true;
            if (Number.isNaN(this.busDwellT)) this.busDwellT = 6 + Math.random() * 3;
            if (this.busDwellT > 0) { this.busDwellT -= dt; car.doorsOpen = true; }
            else {
              let clear = true;
              for (let i = 0; i < S.n; i++) {
                if (S.v[i] === car) continue;
                const dx = S.x[i] - px, dz = S.z[i] - pz, ah = dx * fx + dz * fz, sd = dx * rx + dz * rz;
                if (ah < -1 && ah > -28 && Math.abs(sd) < 3.2 && S.sp[i] * (S.fx[i] * fx + S.fz[i] * fz) > 2) { clear = false; break; }
              }
              if (clear) { this.busStopKey = key; this.busDwellT = Number.NaN; } else car.hazards = true;
            }
          }
        }
      }
      // reservation: one axis at a time inside the junction (timeout avoids deadlock)
      if (distI < 16 && distI > 9.5 && ag < 0.8) {
        const key = (ix + 8) * 32 + (iz + 8), ax = this.axis === 'z' ? 1 : 2;
        const c = claims.get(key);
        const busy = !!c && c.ax !== ax && c.n > 0 && now - c.t < 6 && this.claimKey !== key;
        if (busy && this.waitT < 6 && !this.express) { want = Math.min(want, brakeTo(dStop)); if (dStop < 0.6) want = 0; waiting = true; this.waitT += dt; }
        else if (distI < 12.5 && !waiting && this.claimKey !== key) {
          this.releaseClaim();
          if (c && c.ax === ax && c.n > 0) { c.n++; c.t = now; } else claims.set(key, { ax, n: 1, t: now });
          this.claimKey = key; this.claimT = now;
          this.claimCx = ix * P; this.claimCz = iz * P; this.waitT = 0;
        } else if (this.claimKey === key && c) c.t = now;
      } else if (distI >= 16) this.waitT = 0;
    }
    if (this.claimKey >= 0) {
      const far = Math.max(Math.abs(px - this.claimCx), Math.abs(pz - this.claimCz)) > 15;
      if ((far && now - this.claimT > 0.5) || now - this.claimT > 8) this.releaseClaim();
      else { const c = claims.get(this.claimKey); if (c) c.t = now; }
    }

    // ---- scan other vehicles (lead car, sirens, head-on)
    let block = Infinity, blockI = -1, leadSp = 0, flinch = 0, sirenBehind = false;
    const reach = 9 + sp * 1.3, own = Math.max(0, car.spec.hz - 2.4);
    for (let i = 0; i < S.n; i++) {
      if (S.v[i] === car) continue;
      const dx = S.x[i] - px, dz = S.z[i] - pz;
      if (dx > 60 || dx < -60 || dz > 60 || dz < -60) continue;
      const ahead = dx * fx + dz * fz, side = dx * rx + dz * rz;
      if (ahead > 0.5 && ahead < reach + S.long[i] + own && Math.abs(side) < 1.9) {
        const a = Math.max(0.5, ahead - own - S.long[i] * Math.abs(S.fx[i] * fx + S.fz[i] * fz));
        if (a < block) { block = a; blockI = i; leadSp = Math.max(0, S.sp[i] * (S.fx[i] * fx + S.fz[i] * fz)); }
        if (S.sp[i] * (S.fx[i] * fx + S.fz[i] * fz) < -8 && ahead < 30) flinch = side > 0 ? -1 : 1;
      } else if (ahead > 3 && ahead < 34 && Math.abs(side) < 2.4 && (S.fx[i] * fx + S.fz[i] * fz) < -0.7 && Math.abs(S.sp[i]) > 6 && Math.abs(S.sp[i]) + sp > 15) {
        flinch = side > 0 ? -1 : 1; // fast car aimed at us head-on
      }
      if (S.siren[i] && ahead < 0 && ahead > -52 && Math.abs(side) < 14 && (S.fx[i] * fx + S.fz[i] * fz) > 0.3 && !car.siren && !this.goal) { sirenBehind = true; if (ahead > -14) this.yieldT = Math.max(this.yieldT, 1.5); }
    }
    if (sirenBehind) this.yieldT = Math.max(this.yieldT, 2.5);
    if (block < Infinity) {
      if (ag < 0.6) {
        const gap = 7 + sp * 0.35;
        want = Math.min(want, leadSp + Math.sqrt(2 * 3.5 * Math.max(0, block - gap)));
        if (block < gap - 1.5) want = Math.min(want, leadSp * 0.8);
      }
      // don't stop inside a junction box behind a stopped car
      if (leadSp < 1.5 && !this.arcOn && distI > 9.5 && block < distI + 16 && block > distI - 9 && distI < 40) want = Math.min(want, Math.sqrt(2 * 3.2 * Math.max(0, distI - STOP_D)));
    }
    if (flinch !== 0) { steer = THREE.MathUtils.clamp(steer + flinch * 0.7, -1, 1); want *= 0.5; }

    // ---- blocked: honk, then drive around
    const blockedNow = block < 11 && leadSp < 1.2 && sp < 1.5 && !waiting;
    if (blockedNow) this.blockedT += dt; else this.blockedT = Math.max(0, this.blockedT - dt * 2);
    if (this.blockedT > 3 && this.honkCd <= 0) { this.honkCd = 4 + Math.random() * 2.5; Driver.onHorn?.(pp.clone()); }
    // idle = standing for no good reason; a red light, a bus stop and the queue behind them are good reasons (Traffic clears long-idle cars out of view)
    const legit = waiting || (blockI >= 0 && block < 14 && !!(S.v[blockI] as any)._yld);
    (car as any)._yld = legit;
    if (sp < 0.5 && !legit) this.idleT += dt; else this.idleT = 0;
    // nose against something that stands there for good: back off a little to get room for the swerve
    if (this.blockedT > 10 && !legit && block < 6 && leadSp < 0.5 && this.reverseTime <= 0 && !this.arcOn) { this.blockedT = 4; if (this.rearFree(px, pz, fx, fz, rx, rz)) this.reverseTime = 1.8; }
    this.chkT -= dt;
    if (this.chkT <= 0 && !this.arcOn) {
      this.chkT = 0.3;
      if (!this.passing && block < 15 && leadSp < 3 && ((this.blockedT > 1.5 && distI > 30) || this.blockedT > 5 || (ag >= 0.6 && block < 14)) && this.yieldT <= 0 && this.pullT <= 0) {
        const alt = this.lane < 4.3 ? 6.4 : 2.2;
        if (this.laneFree(alt, along, 24)) { this.homeLane = this.lane; this.lane = alt; this.passing = true; this.passT = 0; }
        else if (car.spec.hx < 1.15 && this.laneFree(5, along, 24, 2.2)) { this.homeLane = this.lane; this.lane = 5; this.passing = true; this.passT = 0; } // between a bus and the cars at the kerb
        else if (this.blockedT > 7 && (distI > 30 || (this.blockedT > 12 && this.nextTurn === 'straight')) && this.laneFree(-2.2, along, 48) && !pierOnLine(this.axis, this.line, along, this.dir, car.spec.hz + 1.5, 15)) { this.homeLane = this.lane; this.lane = -2.2; this.passing = true; this.passT = 0; }
      } else if (this.passing) {
        if (this.passT > 2.8 && (this.laneFree(this.homeLane, along, 14) || this.passT > 10)) { this.lane = this.homeLane; this.passing = false; }
      }
    }
    if (this.passing) this.passT += dt;

    // ---- yield to sirens / pull over after a collision
    if (this.yieldT > 0) want = Math.min(want, sirenBehind ? 3 : 5);
    if (this.pullT > 0) { want = this.pullT > 5 ? Math.min(want, 5) : 0; }

    // ---- outputs
    let throttle = THREE.MathUtils.clamp((want - car.speed) * 0.45, -1, 1);
    if (throttle < 0 && car.speed < 0.8) throttle = 0;

    // Stuck recovery: reverse briefly with opposite lock.
    if (want > 2 && sp < 0.6) this.stuckTime += dt; else this.stuckTime = Math.max(0, this.stuckTime - dt * 2);
    if (this.stuckTime > 2.2 && block === Infinity) { this.reverseTime = 1.4; this.stuckTime = 0; }
    if (this.reverseTime > 0) { this.reverseTime -= dt; throttle = -0.8; steer = -steer; }

    car.input.throttle = throttle;
    car.input.steer = steer;
    car.input.handbrake = want < 0.3 && sp < 1 && this.reverseTime <= 0;
  }

  /** Straight-line pursuit of `goal` (cops off the grid) or a gentle stop. */
  private updateOffroad(dt: number, px: number, pz: number, fx: number, fz: number, sp: number) {
    const car = this.car;
    if (!this.goal) { car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = sp < 1; return; }
    const tx = this.goal.x - px, tz = this.goal.z - pz, dist = Math.hypot(tx, tz);
    const ang = Math.atan2(fz * tx - fx * tz, fx * tx + fz * tz);
    let steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    let throttle = Math.abs(ang) > 2 && dist < 30 ? -0.7 : 1;
    if (throttle < 0) steer = -steer;
    const vmax = Math.max(10, Math.min(this.cruise * 1.2, 30)) * (1 - Math.min(0.6, Math.abs(ang) * 0.5));
    if (car.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 6) throttle = sp > 3 ? -0.5 : 0;
    if (sp < 0.8 && throttle > 0) this.stuckTime += dt; else this.stuckTime = Math.max(0, this.stuckTime - dt);
    if (this.stuckTime > 1.6) { throttle = -1; steer = -steer; if (this.stuckTime > 3) this.stuckTime = 0; }
    car.input.throttle = throttle; car.input.steer = steer; car.input.handbrake = false;
  }

  /** bus route stops (world x,z); set by Traffic for island buses */
  stops: { x: number; z: number; road: number; idx: number }[] | null = null;
  private stopT = 0; private stopKey = -1; private yieldWait = 0;
  private rPass = false; private rPassT = 0; private rHome = 2.5; private rChk2 = 0; private passV: Vehicle | null = null;
  /** seconds spent (nearly) stationary for no legitimate reason (signal, bus stop, yield); Traffic despawns long-idle cars out of view */
  idleT = 0;
  /** service vehicle whose owner puts a new one on the road when it vanishes: may be cleared out of a jam like ambient traffic */
  fleet = false;

  /** Is the lane `off` (right of the rural centreline, may be negative) free from 10 m behind to `reach` m ahead? */
  private ruralLaneFree(r: RRoad, i: number, rd: 1 | -1, off: number, px: number, pz: number, reach: number, back = 11): boolean {
    const tx = r.tx[i] * rd, tz = r.tz[i] * rd, rtx = -tz, rtz = tx;
    const cx = r.x[i] + rtx * off, cz = r.z[i] + rtz * off;
    for (let q = 0; q < S.n; q++) {
      if (S.v[q] === this.car || S.v[q] === this.passV) continue;
      const dx = S.x[q] - cx, dz = S.z[q] - cz, al = dx * tx + dz * tz, la = dx * rtx + dz * rtz;
      const pal = (px - cx) * tx + (pz - cz) * tz;
      void pal;
      if (Math.abs(la) < 2.4 && al > -back && al < reach) return false;
    }
    return true;
  }

  /** Follow a rural road polyline: pure pursuit on the lane, speed limit by kind + curvature, same obstacle logic. */
  private updateRural(dt: number, px: number, pz: number, fx: number, fz: number, rx: number, rz: number, sp: number, ag: number, pp: THREE.Vector3) {
    const car = this.car, nav = RuralNav.get()!;
    let r = this.rural!;
    const d2 = nav.advance(r, this.rIdx, px, pz, 12);
    this.rIdx = NR.idx;
    if (d2 > 28 * 28) { if (!this.trySnapRural(px, pz, fx, fz)) { this.rural = null; this.offroad = true; return; } r = this.rural!; }
    const dir = this.rDir, n = r.n;
    car.indicator = 0;

    // road end: hand over to the city grid, or turn around
    if ((dir > 0 && this.rIdx >= n - 3) || (dir < 0 && this.rIdx <= 2)) {
      const ge = r.endGrid[dir > 0 ? 1 : 0];
      if (ge) {
        this.rural = null; this.axis = ge.axis; this.line = ge.line; this.dir = ge.dir; this.lane = this.laneEff = this.homeLane = 2.2;
        this.nextTurn = 'straight'; this.decidedAt = Number.NaN; this.arcOn = false;
        return;
      }
      this.rDir = (dir > 0 ? -1 : 1); this.rTurn = null; this.rPass = false;
      this.rOff = this.rOffEff = r.laneOff;
    }

    // junction links: decide once per approach whether to turn onto the other road
    if (!this.rTurn) {
      for (let q = 0; q < r.links.length; q++) {
        const L = r.links[q], dd = (L.idx - this.rIdx) * dir, key = r.id * 8192 + L.idx;
        if (dd < 0 || dd > 11 || this.rLinkDone === key) continue;
        const forced = (dir > 0 ? L.idx >= n - 4 : L.idx <= 3);
        const o = nav.roads[L.other];
        const dA: 1 | -1 = L.oidx <= 3 ? 1 : L.oidx >= o.n - 4 ? -1 : (Math.random() < 0.5 ? 1 : -1);
        let take = forced, od = dA;
        if (this.goal && !forced) {
          const gx = this.goal.x - px, gz = this.goal.z - pz, gl = Math.hypot(gx, gz) || 1;
          const sc = (tx: number, tz: number) => (tx * gx + tz * gz) / gl;
          const cont = sc(r.tx[L.idx] * dir, r.tz[L.idx] * dir);
          let best = -9, bd: 1 | -1 = dA;
          for (const dd2 of (L.oidx <= 3 ? [1] : L.oidx >= o.n - 4 ? [-1] : [1, -1]) as (1 | -1)[]) { const v = sc(o.tx[L.oidx] * dd2, o.tz[L.oidx] * dd2); if (v > best) { best = v; bd = dd2; } }
          take = best > cont + 0.15; od = bd;
        } else if (!forced) take = Math.random() < 0.3 && o.density > 0;
        if (take) { this.rTurn = L; this.rTurnDir = od; this.yieldWait = 0; } else this.rLinkDone = key;
        break;
      }
    }
    let turnCap = 99, yieldStop = Infinity;
    if (this.rTurn) {
      const L = this.rTurn, dd = (L.idx - this.rIdx) * dir, o = nav.roads[L.other];
      turnCap = 8 + Math.max(0, dd) * 0.6;
      const o2 = o.tx[L.oidx] * this.rTurnDir, o3 = o.tz[L.oidx] * this.rTurnDir, c = r.tz[L.idx] * dir * o2 - r.tx[L.idx] * dir * o3;
      car.indicator = Math.abs(c) < 0.3 ? 0 : c > 0 ? -1 : 1;
      // T-junction onto a through road: give way to traffic already on it
      const through = L.oidx > 3 && L.oidx < o.n - 4;
      let wait = false;
      if (through && dd <= 9 && this.yieldWait < 8 && !this.express) {
        const jx = o.x[L.oidx], jz = o.z[L.oidx];
        for (let q = 0; q < S.n; q++) {
          if (S.v[q] === car) continue;
          const dx = S.x[q] - jx, dz = S.z[q] - jz;
          const dj = Math.hypot(dx, dz), vq = Math.abs(S.sp[q]);
          if (dj > 150 || vq < 1.5 || Math.abs(S.fx[q] * o.tx[L.oidx] + S.fz[q] * o.tz[L.oidx]) < 0.7) continue;
          const toward = -(dx * S.fx[q] + dz * S.fz[q]) > 0 && S.sp[q] > 0; // junction is ahead of that car
          if (toward ? dj / vq < 6.5 : dj < 22) { wait = true; break; } // arrives within ~6.5 s, or is still clearing the junction

        }
        if (wait) { this.yieldWait += dt; yieldStop = Math.max(0, dd * 4 - 12); }
      }
      if (dd <= (through ? 3 : 5) && !(wait && dd >= 2)) {
        this.rLinkDone = o.id * 8192 + L.oidx;
        this.rural = r = o; this.rIdx = L.oidx; this.rDir = this.rTurnDir; this.rOff = o.laneOff; this.rTurn = null; this.rPass = false;
        this.rOffEff = Math.max(this.rOffEff, o.laneOff);
      }
    }
    const rd = this.rDir, ri = this.rIdx;

    // lane offset (kerb lane while yielding / pulling over / passing)
    let want0 = this.rOff;
    if (this.yieldT > 0 || this.pullT > 0) want0 = r.kind === 'highway' ? r.laneOff2 : Math.min(r.width / 2 - 1.3, r.laneOff + 0.9);
    const dl = want0 - this.rOffEff, ls = 2.2 * dt;
    this.rOffEff += Math.abs(dl) < ls ? dl : Math.sign(dl) * ls;
    if (this.rPass) car.indicator = this.rOff < this.rHome ? -1 : 1;

    // pure pursuit target on the lane ahead
    const look = 8 + sp * 0.7, k = Math.max(2, Math.ceil(look / 4));
    const j = Math.max(0, Math.min(r.n - 1, ri + rd * k));
    const tx = r.x[j] - r.tz[j] * rd * this.rOffEff, tz = r.z[j] + r.tx[j] * rd * this.rOffEff;
    const tvx = tx - px, tvz = tz - pz, tl = Math.hypot(tvx, tvz) || 1, ux = tvx / tl, uz = tvz / tl;
    const ang = Math.atan2(fz * tvx - fx * tvz, fx * tvx + fz * tvz);
    let steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);

    // speed: posted limit * personality, capped by the car, curvature, junction turn
    const lim = Math.min(r.speed * this.rFactor, car.spec.topSpeed * 0.85);
    let want = (this.civilian ? lim : Math.max(lim, this.cruise)) * (1 + ag * 1.6);
    want = Math.min(want, nav.curveSpeed(r, ri, rd, 24 + sp * 3.5) * (1 + ag * 0.5), turnCap);
    want *= 1 - Math.min(0.6, Math.abs(ang) * 0.9);
    if (yieldStop < Infinity) want = Math.min(want, yieldStop < 0.5 ? 0 : Math.sqrt(2 * 3 * yieldStop));

    // ---- other vehicles (any vehicle incl. the player): lead in heading cone OR on our path, sirens, head-on
    let block = Infinity, leadSp = 0, flinch = 0, sirenBehind = false, far = Infinity, farSp = 0, blockI = -1;
    const reach = 9 + sp * 1.4 + sp * sp * 0.05;
    for (let i = 0; i < S.n; i++) {
      if (S.v[i] === car || (this.rPass && S.v[i] === this.passV)) continue; // the car being passed no longer blocks
      const dx = S.x[i] - px, dz = S.z[i] - pz;
      if (dx > 70 || dx < -70 || dz > 70 || dz < -70) continue;
      const ahead = dx * fx + dz * fz, side = dx * rx + dz * rz, rel = S.fx[i] * fx + S.fz[i] * fz;
      const ahead2 = dx * ux + dz * uz, side2 = -dx * uz + dz * ux;
      let a = Infinity;
      if (ahead > 0.5 && ahead < reach && Math.abs(side) < 1.9) a = ahead;
      if (ahead2 > 0.5 && ahead2 < reach && Math.abs(side2) < 2.1 && ahead2 < a) a = ahead2;
      if (dx * dx + dz * dz < 26 && ahead > -1 && Math.abs(side) < 2.3 && a > 1) a = Math.max(0.8, ahead); // about to touch (our own lane only)
      if (a < Infinity) {
        if (a < block) { block = a; leadSp = Math.max(0, S.sp[i] * rel); blockI = i; }
        if (S.sp[i] * rel < -8 && ahead < 30 && ahead > 0) flinch = side > 0 ? -1 : 1;
      } else if (ahead > 3 && ahead < 38 && Math.abs(side) < 2.4 && rel < -0.7 && Math.abs(S.sp[i]) > 6 && Math.abs(S.sp[i]) + sp > 15) flinch = side > 0 ? -1 : 1;
      if (ahead > 0.5 && ahead < 60 && Math.abs(side) < 1.9 && ahead < far) { far = ahead; farSp = Math.max(0, S.sp[i] * rel); }
      if (S.siren[i] && ahead < 0 && ahead > -60 && Math.abs(side) < 14 && rel > 0.3 && !car.siren && !this.goal) { sirenBehind = true; if (ahead > -16) this.yieldT = Math.max(this.yieldT, 1.5); }
    }
    if (sirenBehind) this.yieldT = Math.max(this.yieldT, 2.5);
    if (block < Infinity && ag < 0.95) {
      const gap = (ag < 0.6 ? 7 : 5) + sp * 0.4;
      want = Math.min(want, leadSp + Math.sqrt(2 * 4 * Math.max(0, block - gap)));
      if (block < gap - 1.5) want = Math.min(want, leadSp * 0.6);
      if (this.rTurn && this.blockedT > 6) { // stationary thing in a junction (e.g. a parked car): creep round it after 6 s instead of waiting forever
        want = Math.min(want, 2.5); if (block < 2.2 && leadSp < 2) want = 0;
      } else if (block < 4.5 && leadSp < 2) want = 0;
    }
    if (flinch !== 0) { steer = THREE.MathUtils.clamp(steer + flinch * 0.7, -1, 1); want *= 0.5; }
    if (this.yieldT > 0) want = Math.min(want, sirenBehind ? 4 : 7);
    if (this.pullT > 0) want = this.pullT > 5 ? Math.min(want, 6) : 0;

    // ---- bus stops (island buses): slow into the stop, dwell with hazards + doors open
    if (this.stops && this.stopT <= 0) {
      for (let q = 0; q < this.stops.length; q++) {
        const st = this.stops[q];
        if (st.road !== r.id) continue;
        const dd = (st.idx - ri) * rd;
        if (dd < -1 || dd > 14 || this.stopKey === q + 1000 * r.id) continue;
        const dist = Math.max(0, dd * 4 - 3);
        want = Math.min(want, Math.sqrt(2 * 2.2 * dist) + 0.4);
        if (dd <= 1 && sp < 1) { this.stopT = 7 + Math.random() * 3; this.stopKey = q + 1000 * r.id; }
        break;
      }
    }
    if (this.stopT > 0) { this.stopT -= dt; want = 0; car.hazards = true; car.doorsOpen = this.stopT > 0.8; if (this.stopT <= 0) { car.hazards = false; car.doorsOpen = false; } }
    else if (car.hazards) { car.hazards = false; car.doorsOpen = false; }

    // ---- blocked: queue, honk, then (first car only) go around; highway: change lane to pass slower traffic
    const stopped = block < 11 && leadSp < 1.2 && sp < 1.5 && this.stopT <= 0 && yieldStop === Infinity;
    if (stopped) this.blockedT += dt; else this.blockedT = Math.max(0, this.blockedT - dt * 2);
    (car as any)._yld = yieldStop < Infinity;
    // idle counts only when not queued behind a car that is legitimately yielding / stopped at a stop
    const legit = blockI >= 0 && block < 14 && !!(S.v[blockI] as any)._yld;
    if (sp < 0.5 && this.stopT <= 0 && yieldStop === Infinity && !legit) this.idleT += dt; else this.idleT = 0;
    (car as any)._blk = this.blockedT > 0.7;
    if (sp < 0.5 && block < 8) this.deadT += dt; else this.deadT = 0;
    if (this.blockedT > 3 && this.honkCd <= 0) { this.honkCd = 4 + Math.random() * 2.5; Driver.onHorn?.(pp.clone()); }
    this.rChk2 -= dt;
    const len = car.spec.hz * 2;
    const turnStuck = !!this.rTurn && this.blockedT > 4 && !this.rPass;
    if (this.rChk2 <= 0 && (!this.rTurn || turnStuck)) {
      this.rChk2 = 0.3;
      if (!this.rPass) {
        let nearJ = false;
        for (let q = 0; q < r.links.length; q++) if (Math.abs(r.links[q].idx - ri) <= 9) { nearJ = true; break; }
        const slowLead = far < 48 && farSp < Math.min(want, lim) - 3.5 && r.kind === 'highway' && this.yieldT <= 0 && this.pullT <= 0 && !nearJ;
        // only the head of a queue goes around (its obstacle is not itself waiting); long vehicles / junctions: queue unless stuck > 25 s
        const head = blockI >= 0 && !S.blk[blockI] && Math.abs(S.sp[blockI]) < 1.2;
        const forced = this.blockedT > 25;
        const okKind = car.kind !== 'bus' && len < 7.5 && (!nearJ || this.blockedT > 4);
        if (slowLead || (this.blockedT > 3 && head && okKind) || (this.blockedT > 12 && okKind && r.kind === 'highway') || forced) {
          const lens = len * 0.5;
          let alt = r.kind === 'highway' ? (this.rOff < 4 ? r.laneOff2 : r.laneOff) : -r.laneOff;
          const reachA = alt < 0 ? 150 + len : 55 + len, back = 11 + lens;
          let ok = this.ruralLaneFree(r, ri, rd, alt, px, pz, reachA, back);
          if (!ok && r.kind === 'highway' && this.blockedT > 3) { alt = -r.laneOff; ok = this.ruralLaneFree(r, ri, rd, alt, px, pz, 150 + len, back); }
          if (ok || (forced && alt > 0)) { this.rPass = true; this.rHome = this.rOff; this.rOff = alt; this.rPassT = 0; this.passV = blockI >= 0 ? S.v[blockI] : null; if (turnStuck) this.rTurn = null; }
        }
      } else {
        // return to the home lane once the passed car is well behind us and the home lane is clear
        let done = this.rPassT > 12;
        if (!done && this.passV) {
          const q = S.v.indexOf(this.passV);
          if (q < 0) done = true; else done = ((px - S.x[q]) * r.tx[ri] * rd + (pz - S.z[q]) * r.tz[ri] * rd) > 8 + this.passV.spec.hz;
        } else if (!this.passV) done = this.rPassT > 3;
        if (done && this.rPassT > 2.5 && (this.ruralLaneFree(r, ri, rd, this.rHome, px, pz, 14, 6) || this.rPassT > 12)) { this.rOff = this.rHome; this.rPass = false; this.passV = null; }
      }
    }
    if (this.rPass && this.rOff < 0 && this.passV) { // oncoming traffic appeared before we got alongside: back out behind the obstacle
      const q = S.v.indexOf(this.passV);
      if (q >= 0 && (S.x[q] - px) * r.tx[ri] * rd + (S.z[q] - pz) * r.tz[ri] * rd > 3 && !this.ruralLaneFree(r, ri, rd, this.rOff, px, pz, 85, 0)) { this.rOff = this.rHome; this.rPass = false; this.passV = null; this.blockedT = 0; this.rChk2 = 1.5; }
    }
    if (this.rPass) {
      this.rPassT += dt;
      if (Math.abs(this.rOffEff - this.rHome) < 2.3 && this.passV) want = Math.min(want, 3); // swing out first, then accelerate past
    }

    let throttle = THREE.MathUtils.clamp((want - car.speed) * 0.4, -1, 1);
    if (throttle < 0 && car.speed < 0.8) throttle = 0;
    if (want > 2 && sp < 0.6) this.stuckTime += dt; else this.stuckTime = Math.max(0, this.stuckTime - dt * 2);
    if (this.stuckTime > 2.4 && block === Infinity) { this.reverseTime = 1.4; this.stuckTime = 0; }
    if (this.reverseTime > 0) { this.reverseTime -= dt; throttle = -0.8; steer = -steer; }
    car.input.throttle = throttle;
    car.input.steer = steer;
    car.input.handbrake = want < 0.3 && sp < 1 && this.reverseTime <= 0;
  }
}
