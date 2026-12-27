import type { Game, System } from '../core/Game';
import { HALF, PITCH } from '../world/Layout';
import { signalAt, SIGNAL_CYCLE, type SignalLight } from '../world/Props';
import { globalUniforms } from '../render/Gfx';

/**
 * S2499/S2706 - TrafficSignalConsolidated: one 1 Hz pass for signals,
 * trams and spawn points. Replaces TrafficLightFarDiet (deleted: it was
 * an unregistered shim), TramFarDiet and TrafficSpawnDiet.
 *
 * Signals - this file is now the ONE decider. It owns the frozen-phase
 * store itself (was duplicated in LightConsolidated 350/300 and
 * TrafficIncidentSleep 300/250, so a light could freeze in one pass and
 * tick in another). One rule per intersection, applied once per second:
 * freeze the phase only beyond SIG_FREEZE_M (350 m) from the camera,
 * resume within SIG_WAKE_M (300 m) - the 50 m hysteresis band stops
 * flicker on approach - and NEVER freeze (and resume immediately if
 * held) within SIG_GUARD_M (60 m) of the camera, the player or the ride
 * (player.vehicle ?? flying). A light is written only when its frozen
 * state flips, and a future TrafficLights owner is told only on a flip.
 * frozenSignalAt / isFrozen / frozenState read this store, falling back
 * to the live cycle while unfrozen. The shader cycle itself still runs
 * from globalUniforms.uTime; the store is the logical truth for
 * consumers (drivers read signalAt live, so near lights keep cycling).
 *  - Trams are frozen by RailAirConsolidated (350/300 m, 60 m guard,
 *    matrix snap-back). This file NEVER writes tram state either: it
 *    buckets the TramLine list by camera distance and reports;
 *    RailAir does the dormancy. The tramFarDiet game prop points here
 *    and debug() forwards to RailAir's debugKind('tram').
 *  - Spawns: it only moves trafficSys.target between the adopted
 *    baseline (24) and 0, so Traffic's own tick returns early.
 *    Emergency spawns (spawnOnRoad) and foreign fleets bypass the
 *    target, untouched.
 *
 * One pass, one set of positions: camera, player and ride are read once
 * per second. Spawn buckets: near < 60 m, mid 60-200 m, far > 200 m.
 * Nothing within GUARD_M (20 m) of the camera, the player or the ride
 * is ever classified or gated, and the ride is never touched. Perf: 1 Hz
 * scan only (169 intersections, <= 2 trams, driver diff against a reused
 * Set), no per-frame allocation, no scene.traverse, no HUD writes except
 * when the gated text changes. Worldwide: no static anchor.
 */

export const TSC_NEAR_M = 60; // under this: full (signal guard too)
export const TSC_FAR_M = 200; // over this: dormant (spawn buckets)
export const TSC_GUARD_M = 20; // never classify/gate anything within this of camera/player/ride
export const TSC_SIG_FREEZE_M = 350; // freeze a signal only beyond this
export const TSC_SIG_WAKE_M = 300; // resume a frozen signal within this
export const TSC_SIG_GUARD_M = 60; // never freeze a signal within this of camera/player/ride
const NEAR_D2 = TSC_NEAR_M * TSC_NEAR_M;
const FAR_D2 = TSC_FAR_M * TSC_FAR_M;
const GUARD_D2 = TSC_GUARD_M * TSC_GUARD_M;
const SIG_FREEZE_D2 = TSC_SIG_FREEZE_M * TSC_SIG_FREEZE_M;
const SIG_WAKE_D2 = TSC_SIG_WAKE_M * TSC_SIG_WAKE_M;
const SIG_GUARD_D2 = TSC_SIG_GUARD_M * TSC_SIG_GUARD_M;
const PASS_S = 1;
const WINDOW_S = 60;
const BASE_TARGET = 24; // Traffic.MAX_AI default
const TRAM_Z = -82; // TramLine's track line

interface Bucket {
  cap: number; // spawns per minute
  interval: number; // seconds per token
  phase: number; // refill-clock offset, desyncs buckets from each other
  tokens: number;
  nextAt: number; // game.time of next refill
  seen: number; // spawns detected in the current minute window
  total: number; // spawns detected ever
}
interface TramLike { x: number; dir?: number; speed?: number; dwell?: number; station?: number; next?: number }
interface TrafficLightsLike { setFrozen?: (ix: number, iz: number, frozen: boolean) => void }

export class TrafficSignalConsolidated implements System {
  private acc = PASS_S;
  private windowStart = -1;
  private passes = 0;
  private disposed = false;
  private seenDrivers = new Set<unknown>();
  private primed = false;
  private baseline = BASE_TARGET;
  private gated = false;
  private gateEngages = 0;
  private lastTotal = 0;
  private totalSeen = 0;
  private buckets: Bucket[] = [
    { cap: 12, interval: 5, phase: 0, tokens: 2, nextAt: 5, seen: 0, total: 0 }, // near < 60 m
    { cap: 6, interval: 10, phase: 9, tokens: 1, nextAt: 19, seen: 0, total: 0 }, // mid 60-200 m
    { cap: 4, interval: 15, phase: 3, tokens: 1, nextAt: 18, seen: 0, total: 0 }, // far > 200 m
  ];
  private sigXs = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigZs = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigIxs = new Int32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigIzs = new Int32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigFrozenArr = new Uint8Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigPhase = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigNear = 0; private sigMid = 0; private sigFar = 0;
  private sigFrozen = 0; private sigNearFrozen = 0;
  private sigFreezes = 0; private sigResumes = 0;
  private tramNear = 0; private tramMid = 0; private tramFar = 0; private tramTotal = 0;
  private tramRiding = false; private tramSource: any = null;
  private protectedSpawns = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    // One object behind all three legacy names plus the new one.
    (game as any).trafficSignalConsolidated = this;
    (game as any).trafficLightFarDiet = this;
    (game as any).tramFarDiet = this;
    (game as any).trafficSpawnDiet = this;
    let n = 0;
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
      this.sigXs[n] = ix * PITCH; this.sigZs[n] = iz * PITCH;
      this.sigIxs[n] = ix; this.sigIzs[n] = iz; n++;
    }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 13px Rajdhani,sans-serif;color:#9fd8ff;text-shadow:0 1px 3px #000;pointer-events:none;text-align:center;opacity:.85';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  /** Ride position (vehicle or flying), if any. Never written to. */
  private ridePos(): { x: number; z: number } | null {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const p = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    return p && Number.isFinite(p.x) && Number.isFinite(p.z) ? p : null;
  }

  private sigIdx(ix: number, iz: number): number {
    return (ix + HALF) * (HALF * 2 + 1) + (iz + HALF);
  }

  /** True while THIS pass holds this intersection's phase. */
  isFrozen(ix: number, iz: number): boolean {
    return ix >= -HALF && ix <= HALF && iz >= -HALF && iz <= HALF && this.sigFrozenArr[this.sigIdx(ix, iz)] === 1;
  }

  /** Frozen snapshot while holding, live cycle otherwise (the former TrafficLightFarDiet truth). */
  frozenSignalAt(axis: 'x' | 'z', ix: number, iz: number, t?: number): SignalLight {
    if (this.isFrozen(ix, iz)) return signalAt(axis, ix, iz, this.sigPhase[this.sigIdx(ix, iz)]);
    return t === undefined ? signalAt(axis, ix, iz) : signalAt(axis, ix, iz, t);
  }

  frozenState(ix: number, iz: number): { x: SignalLight; z: SignalLight } {
    return { x: this.frozenSignalAt('x', ix, iz), z: this.frozenSignalAt('z', ix, iz) };
  }

  private traffic(): { target: number; drivers: Map<unknown, unknown> } | undefined {
    const t = (this.game as any).trafficSys;
    if (!t || typeof t.target !== 'number' || !(t.drivers instanceof Map)) return undefined;
    return t;
  }

  /** Refill one bucket's tokens up to its burst capacity; phase-offset clocks. */
  private refill(b: Bucket, now: number) {
    while (now >= b.nextAt) {
      b.nextAt += b.interval;
      if (b.tokens < 2) b.tokens++;
    }
  }

  /** Apply or release the target clamp. One counter check per call. */
  private applyGate() {
    const t = this.traffic();
    if (!t) return;
    if (this.gated) {
      if (t.target !== 0) t.target = 0;
    } else if (t.target !== this.baseline) {
      // While ungated, adopt any externally changed target as the baseline
      // rather than fighting another system; only restore our own clamp.
      if (t.target === 0) t.target = this.baseline;
      else this.baseline = t.target;
    }
  }

  /** Signals: the ONE decision. Freeze > 350 m, resume <= 300 m, never within
   *  60 m of camera/player/ride; write the store (and a TrafficLights owner,
   *  if one ever lands) only when the frozen state flips. */
  private passSignals(cam: { x: number; z: number }, player: { x: number; z: number }, ride: { x: number; z: number } | null) {
    const lights = this.game.feature<TrafficLightsLike>('TrafficLights');
    const clock = globalUniforms.uTime.value;
    this.sigNear = 0; this.sigMid = 0; this.sigFar = 0;
    this.sigFrozen = 0; this.sigNearFrozen = 0;
    for (let i = 0; i < this.sigXs.length; i++) {
      const dx = this.sigXs[i] - cam.x, dz = this.sigZs[i] - cam.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < NEAR_D2) this.sigNear++;
      else if (d2 <= FAR_D2) this.sigMid++;
      else this.sigFar++;
      const guarded = d2 <= SIG_GUARD_D2
        || (this.sigXs[i] - player.x) ** 2 + (this.sigZs[i] - player.z) ** 2 <= SIG_GUARD_D2
        || (ride !== null && (this.sigXs[i] - ride.x) ** 2 + (this.sigZs[i] - ride.z) ** 2 <= SIG_GUARD_D2);
      if (this.sigFrozenArr[i] === 1) {
        this.sigFrozen++;
        if (guarded || d2 < NEAR_D2) this.sigNearFrozen++; // invariant: must stay 0
        if (guarded || d2 <= SIG_WAKE_D2) {
          this.sigFrozenArr[i] = 0; this.sigFrozen--; this.sigResumes++;
          lights?.setFrozen?.(this.sigIxs[i], this.sigIzs[i], false);
        }
      } else if (!guarded && d2 > SIG_FREEZE_D2) {
        this.sigFrozenArr[i] = 1;
        this.sigPhase[i] = ((clock % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
        this.sigFrozen++; this.sigFreezes++;
        lights?.setFrozen?.(this.sigIxs[i], this.sigIzs[i], true);
      }
    }
  }

  /** Trams: bucket the TramLine list by camera distance. Read-only; RailAir freezes. */
  private passTrams(cam: { x: number; z: number }) {
    if (!this.tramSource) this.tramSource = (this.game as any).trams ?? this.game.feature('TramLine') ?? null;
    const list: TramLike[] | undefined = this.tramSource?.trams;
    this.tramNear = 0; this.tramMid = 0; this.tramFar = 0; this.tramTotal = 0;
    this.tramRiding = !!this.tramSource?.ride;
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t || !Number.isFinite(t.x)) continue;
      this.tramTotal++;
      const dx = t.x - cam.x, dz = TRAM_Z - cam.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < NEAR_D2) this.tramNear++;
      else if (d2 <= FAR_D2) this.tramMid++;
      else this.tramFar++;
    }
  }

  /** Spawns: roll the minute window, classify new drivers by camera distance. */
  private passSpawns(cam: { x: number; z: number }, player: { x: number; z: number }, ride: { x: number; z: number } | null) {
    const now = this.game.time;
    if (this.windowStart < 0 || now - this.windowStart >= WINDOW_S) {
      this.windowStart = now;
      for (const b of this.buckets) b.seen = 0;
    }
    const t = this.traffic();
    if (!t) return;
    this.lastTotal = t.drivers.size;
    for (const v of t.drivers.keys()) {
      if (this.seenDrivers.has(v)) continue;
      this.seenDrivers.add(v);
      if (!this.primed) continue; // first pass: existing traffic is not a spawn
      const p = (v as { position?: { x: number; z: number } }).position;
      if (!p) continue;
      // 20 m guard: never classify, count or spend on anything at the camera,
      // the player or the ride.
      if ((p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 <= GUARD_D2
        || (p.x - player.x) ** 2 + (p.z - player.z) ** 2 <= GUARD_D2
        || (ride !== null && (p.x - ride.x) ** 2 + (p.z - ride.z) ** 2 <= GUARD_D2)) {
        this.protectedSpawns++;
        continue;
      }
      const dx = p.x - cam.x, dz = p.z - cam.z;
      const d2 = dx * dx + dz * dz;
      const b = d2 < NEAR_D2 ? this.buckets[0] : d2 <= FAR_D2 ? this.buckets[1] : this.buckets[2];
      b.seen++; b.total++; this.totalSeen++;
      if (b.tokens > 0) b.tokens--; // external spawns spend a token too
    }
    for (const v of this.seenDrivers) if (!t.drivers.has(v)) this.seenDrivers.delete(v);
    this.primed = true;
  }

  /** The one 1 Hz pass: one position read, three buckets. */
  private pass() {
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const player = this.game.player.position;
    const ride = this.ridePos();
    this.passSignals(cam, player, ride);
    this.passTrams(cam);
    this.passSpawns(cam, player, ride);
    this.setHud();
  }

  private setHud() {
    const s = this.gated && this.lastTotal > 0
      ? `TRAFFIC DIET  near ${this.buckets[0].seen}/${this.buckets[0].cap}  mid ${this.buckets[1].seen}/${this.buckets[1].cap}  far ${this.buckets[2].seen}/${this.buckets[2].cap} per min - gated`
      : '';
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const now = this.game.time;
    for (const b of this.buckets) this.refill(b, now);
    // Gate: far spawns are the hitch (110-260 m ambient, rural 120-280 m).
    // Mid / near are only gated once their minute window is already full.
    const wasGated = this.gated;
    this.gated = this.buckets[2].tokens <= 0 || this.buckets[1].seen >= this.buckets[1].cap || this.buckets[0].seen >= this.buckets[0].cap;
    if (this.gated && !wasGated) this.gateEngages++;
    this.applyGate();
    this.acc += dt;
    if (this.acc < PASS_S) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep loaded while the gate holds, so the population is handed back. */
  busy(): boolean { return this.gated; }

  debug() {
    const rail: any = (this.game as any).railAirConsolidated;
    const tram = typeof rail?.debugKind === 'function'
      ? rail.debugKind('tram')
      : { active: false, visible: false, trams: 0, frozen: 0, nearestDist: -1, riding: false };
    return {
      active: this.passes > 0 && (this.lastTotal > 0 || this.tramTotal > 0 || this.sigFrozen > 0),
      visible: this.tramTotal > 0,
      passes: this.passes,
      nearM: TSC_NEAR_M, farM: TSC_FAR_M, guardM: TSC_GUARD_M,
      signals: {
        near: this.sigNear, mid: this.sigMid, far: this.sigFar, frozen: this.sigFrozen, nearFrozen: this.sigNearFrozen,
        freezes: this.sigFreezes, resumes: this.sigResumes,
        freezeM: TSC_SIG_FREEZE_M, wakeM: TSC_SIG_WAKE_M, guardM: TSC_SIG_GUARD_M,
      },
      trams: { near: this.tramNear, mid: this.tramMid, far: this.tramFar, total: this.tramTotal, riding: this.tramRiding, owner: tram },
      spawn: {
        gated: this.gated, gateEngages: this.gateEngages, drivers: this.lastTotal,
        totalSeen: this.totalSeen, protectedSpawns: this.protectedSpawns, baseline: this.baseline,
        near: { seen: this.buckets[0].seen, cap: this.buckets[0].cap, tokens: this.buckets[0].tokens },
        mid: { seen: this.buckets[1].seen, cap: this.buckets[1].cap, tokens: this.buckets[1].tokens },
        far: { seen: this.buckets[2].seen, cap: this.buckets[2].cap, tokens: this.buckets[2].tokens },
      },
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // Hand every held light back to the live clock.
    const lights = this.game.feature<TrafficLightsLike>('TrafficLights');
    for (let i = 0; i < this.sigFrozenArr.length; i++) {
      if (this.sigFrozenArr[i] !== 1) continue;
      this.sigFrozenArr[i] = 0;
      lights?.setFrozen?.(this.sigIxs[i], this.sigIzs[i], false);
    }
    this.sigFrozen = 0;
    const t = this.traffic();
    if (t && t.target === 0) t.target = this.baseline; // hand the population back
    this.hud?.remove(); this.hud = null;
    this.seenDrivers.clear();
    this.tramSource = null;
    delete (this.game as any).trafficSignalConsolidated;
    delete (this.game as any).trafficLightFarDiet;
    delete (this.game as any).tramFarDiet;
    delete (this.game as any).trafficSpawnDiet;
  }
}
