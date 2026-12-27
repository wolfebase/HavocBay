import type { Game, System } from '../core/Game';

/**
 * S1725 - Traffic Life Consolidation: one traffic pass, no spawn fights.
 *
 * Replaces TrafficSpawnDiet (S656) and TrafficIncidentSleep (S1214), which
 * dieted ambient traffic on two different clocks. This single 1 Hz pass
 * takes one snapshot of the camera and the player's ride, then decides
 * both things from it:
 *
 *   1. Ambient spawn target. Traffic (src/ai/Traffic.ts) only spawns when
 *      ownCount() < round(target * densityK()); emergency spawns go through
 *      spawnOnRoad() and foreign fleets via adopt(), so moving `target`
 *      gates only ambient births. New drivers are classified by camera
 *      distance into the old buckets and keep the tightest caps: near
 *      (<=100 m) 12/min, mid (100-150 m) 6/min, far (>150 m) 4/min, each a
 *      phase-offset token bucket (refill 5/10/15 s, burst 2). When the far
 *      bucket is empty or any bucket's minute window is full the pass sets
 *      target to 0; otherwise it restores the adopted baseline (24, or
 *      whatever another system set while ungated). The gate is now
 *      decided once a second instead of every frame.
 *
 *   2. Incident sleep. TrafficIncidents owns the pile-ups and exposes
 *      setFrozen(); beyond 300 m from the camera an incident is frozen
 *      once (life/stage/fine timers snapshotted), inside 250 m it wakes
 *      and resumes from the snapshot - never a restart. Hysteresis
 *      300/250 keeps the boundary stable.
 *
 * Guards (both decisions): never touch anything within 60 m of the camera
 * or of the player's ride (game.player.vehicle ?? game.flying), and never
 * mutate a vehicle - only trafficSys.target and the frozen flag.
 *
 * Perf: one cached incident list, one reused driver Set, pre-allocated
 * decision objects keyed by kind, one pass per second, no allocation in
 * update(). Worldwide feature: no anchor, no meshes, no HUD.
 */

const PASS_S = 1;
const WINDOW_S = 60;
const BASE_TARGET = 24; // Traffic.MAX_AI default
const NEAR_D = 100; // <= this: near bucket
const FAR_D = 150; // > this: far bucket
const FREEZE_R2 = 300 * 300;
const RESTORE_R2 = 250 * 250;
const GUARD_R2 = 60 * 60; // camera / ride / player: never touch inside this

interface Bucket {
  cap: number; // spawns per minute
  interval: number; // seconds per token
  phase: number; // refill-clock offset, desyncs buckets from each other
  tokens: number;
  nextAt: number; // game.time of next refill
  seen: number; // spawns detected in the current minute window
  total: number; // spawns detected ever
}

interface Decision {
  gated: boolean; // spawn kinds: target clamped to 0
  frozen: number; // incident kind: incidents currently asleep
}

interface DriverLike { hold?: boolean }
interface IncidentLike {
  x: number; z: number; kind?: string;
  life?: number; stages?: number; lastFine?: number;
  frozen?: boolean;
  held?: Set<DriverLike>;
}
interface Snapshot { life: number; stages: number; lastFine: number }
interface TrafficLike { target: number; drivers: Map<unknown, unknown> }
interface IncidentOwner {
  incidents?: IncidentLike[];
  setFrozen?: (inc: IncidentLike, on: boolean) => void;
}
interface RideLike { position?: { x: number; z: number } }

export class TrafficLifeConsolidated implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private windowStart = -1;
  private buckets: Bucket[] = [
    { cap: 12, interval: 5, phase: 0, tokens: 2, nextAt: 5, seen: 0, total: 0 }, // near
    { cap: 6, interval: 10, phase: 9, tokens: 1, nextAt: 19, seen: 0, total: 0 }, // mid
    { cap: 4, interval: 15, phase: 3, tokens: 1, nextAt: 18, seen: 0, total: 0 }, // far
  ];
  // One cached decision per kind, mutated in place - never re-allocated.
  private decisions = new Map<string, Decision>([
    ['spawn-near', { gated: false, frozen: 0 }],
    ['spawn-mid', { gated: false, frozen: 0 }],
    ['spawn-far', { gated: false, frozen: 0 }],
    ['incident', { gated: false, frozen: 0 }],
  ]);
  private seenDrivers = new Set<unknown>();
  private primed = false;
  private baseline = BASE_TARGET;
  private gated = false;
  private gateEngages = 0;
  private totalSeen = 0;
  private passes = 0;
  private freezes = 0;
  private wakes = 0;
  private disposed = false;
  private frozen = new Map<IncidentLike, Snapshot>();
  private cachedList: IncidentLike[] | null = null;
  private liveCount = 0;
  private nearestD2 = Infinity;

  constructor(private game: Game) {}

  private traffic(): TrafficLike | undefined {
    const t = (this.game as any).trafficSys as TrafficLike | undefined;
    if (!t || typeof t.target !== 'number' || !(t.drivers instanceof Map)) return undefined;
    return t;
  }

  private owner(): IncidentOwner | null {
    const o = (this.game as any).trafficIncidents as IncidentOwner | undefined;
    if (!o || !Array.isArray(o.incidents)) return null;
    if (o.incidents !== this.cachedList) this.cachedList = o.incidents;
    return o;
  }

  private ride(): RideLike | undefined {
    return (this.game.player.vehicle ?? (this.game as any).flying) as RideLike | undefined;
  }

  /** Refill one bucket's tokens up to its burst capacity; phase-offset clocks. */
  private refill(b: Bucket, now: number) {
    while (now >= b.nextAt) {
      b.nextAt += b.interval;
      if (b.tokens < 2) b.tokens++;
    }
  }

  /** 1 Hz spawn half: classify new drivers, then decide the target once. */
  private spawnPass(now: number, cam: { x: number; z: number }) {
    for (const b of this.buckets) this.refill(b, now);
    if (this.windowStart < 0 || now - this.windowStart >= WINDOW_S) {
      this.windowStart = now;
      for (const b of this.buckets) b.seen = 0;
    }
    const t = this.traffic();
    if (!t) return;
    this.liveCount = t.drivers.size;
    for (const v of t.drivers.keys()) {
      if (this.seenDrivers.has(v)) continue;
      this.seenDrivers.add(v);
      if (!this.primed) continue; // first pass: existing traffic is not a spawn
      const p = (v as { position?: { x: number; z: number } }).position;
      if (!p) continue;
      const dx = p.x - cam.x, dz = p.z - cam.z;
      if (dx * dx + dz * dz <= GUARD_R2) continue; // never count a car hugging the camera
      const d = Math.sqrt(dx * dx + dz * dz);
      const b = d <= NEAR_D ? this.buckets[0] : d > FAR_D ? this.buckets[2] : this.buckets[1];
      b.seen++; b.total++; this.totalSeen++;
      if (b.tokens > 0) b.tokens--; // external spawns spend a token too
      this.decisions.get(d <= NEAR_D ? 'spawn-near' : d > FAR_D ? 'spawn-far' : 'spawn-mid')!.gated = b.seen >= b.cap;
    }
    for (const v of this.seenDrivers) if (!t.drivers.has(v)) this.seenDrivers.delete(v);
    this.primed = true;
    // Tightest cap wins: an empty far bucket or any full window gates all
    // ambient births until tokens refill / the window rolls.
    const wasGated = this.gated;
    this.gated = this.buckets[2].tokens <= 0
      || this.buckets[1].seen >= this.buckets[1].cap
      || this.buckets[0].seen >= this.buckets[0].cap;
    if (this.gated && !wasGated) this.gateEngages++;
    if (this.gated) {
      if (t.target !== 0) t.target = 0;
    } else if (t.target !== this.baseline) {
      // Ungated: adopt any externally changed target instead of fighting
      // another system; only restore our own clamp.
      if (t.target === 0) t.target = this.baseline;
      else this.baseline = t.target;
    }
  }

  private freeze(inc: IncidentLike, o: IncidentOwner | null): void {
    if (this.frozen.has(inc)) return;
    this.frozen.set(inc, {
      life: inc.life ?? 180, stages: inc.stages ?? 0, lastFine: inc.lastFine ?? -99,
    });
    if (o && typeof o.setFrozen === 'function') o.setFrozen(inc, true);
    else if (inc.held) for (const d of inc.held) d.hold = false; // fallback: free drivers now
    this.freezes++;
  }

  private wake(inc: IncidentLike, o: IncidentOwner | null): void {
    const snap = this.frozen.get(inc);
    if (!snap) return;
    if (o && typeof o.setFrozen === 'function') o.setFrozen(inc, false);
    // Resume from the stored timers - never restart the incident.
    inc.life = snap.life; inc.stages = snap.stages; inc.lastFine = snap.lastFine;
    this.frozen.delete(inc);
    this.wakes++;
  }

  private wakeAll(o: IncidentOwner | null): void {
    for (const inc of [...this.frozen.keys()]) this.wake(inc, o);
  }

  /** Fallback only (no setFrozen hook): re-assert snapshots so the life clock cannot run. */
  private reassert(inc: IncidentLike): void {
    const snap = this.frozen.get(inc);
    if (!snap) return;
    inc.life = Math.max(snap.life, 2);
    inc.stages = snap.stages; inc.lastFine = snap.lastFine;
    if (inc.held) {
      for (const d of inc.held) d.hold = false;
      inc.held.clear();
    }
  }

  /** 1 Hz incident half: same camera snapshot as the spawn half. */
  private incidentPass(cam: { x: number; z: number }, player: { x: number; z: number }) {
    const o = this.owner();
    const list = this.cachedList;
    if (!o || !list || list.length === 0) {
      if (this.frozen.size) this.wakeAll(o);
      this.nearestD2 = Infinity;
      return;
    }
    const ride = this.ride()?.position;
    this.nearestD2 = Infinity;
    for (let i = 0; i < list.length; i++) {
      const inc = list[i];
      const dcx = inc.x - cam.x, dcz = inc.z - cam.z;
      const camD2 = dcx * dcx + dcz * dcz;
      if (camD2 < this.nearestD2) this.nearestD2 = camD2;
      // 60 m guard: camera, player, or the player's ride - never touch.
      const px = inc.x - player.x, pz = inc.z - player.z;
      if (camD2 <= GUARD_R2 || px * px + pz * pz <= GUARD_R2) continue;
      if (ride && (inc.x - ride.x) ** 2 + (inc.z - ride.z) ** 2 <= GUARD_R2) continue;
      if (this.frozen.has(inc)) {
        if (camD2 <= RESTORE_R2) this.wake(inc, o);
        else if (typeof o.setFrozen !== 'function') this.reassert(inc);
      } else if (camD2 > FREEZE_R2) {
        this.freeze(inc, o);
      }
    }
    // Prune snapshots for incidents that already vanished (expired / cleared).
    for (const inc of [...this.frozen.keys()]) if (!list.includes(inc)) this.frozen.delete(inc);
    const dec = this.decisions.get('incident')!;
    dec.frozen = this.frozen.size;
    dec.gated = this.frozen.size > 0;
  }

  /** Keep loaded while any incident is sleeping, so it can be handed back. */
  busy(): boolean { return this.frozen.size > 0; }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_S) return;
    this.acc = 0;
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const player = this.game.player.position;
    this.spawnPass(this.game.time, cam);
    this.incidentPass(cam, player);
  }

  dispose() {
    this.disposed = true;
    const o = this.owner();
    if (this.frozen.size) this.wakeAll(o);
    this.frozen.clear();
    this.cachedList = null;
    const t = this.traffic();
    if (t && t.target === 0) t.target = this.baseline; // hand the population back
    this.seenDrivers.clear();
    this.decisions.clear();
  }
}
