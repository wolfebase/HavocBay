import type { Game, System } from '../core/Game';

/**
 * S656 [P] Traffic Spawn Diet - fewer cars, same street.
 *
 * Builds on game.trafficSys (Traffic, src/ai/Traffic.ts) and game.trafficFarDiet
 * (S547, src/systems/TrafficFarDiet.ts). TrafficFarDiet diets drivers that are
 * already alive; this diets *births*. Traffic spawns at most one ambient car
 * per 0.4 s tick (pickSpot 110-260 m, rural 120-280 m) and its only population
 * brake is `trafficSys.target`: when ownCount() >= round(target * densityK())
 * the tick returns without spawning. So this governor never wraps or edits
 * Traffic: it only moves `target` between the ambient baseline (24, the
 * Traffic default, re-adopted whenever it changes while ungated) and 0, which
 * makes the next tick return early. Emergency spawns go through
 * spawnOnRoad() and check MAX_AI directly, so ambulances / firetrucks are
 * never gated, and foreign fleet drivers adopted via adopt() are untouched.
 *
 * Caps (per minute, by distance from the camera at detection):
 *   near <= 100 m : 12   mid 100-150 m : 6   far > 150 m : 4
 * Each bucket is a token bucket with its own refill interval (5 s / 10 s /
 * 15 s) and phase offset (0 s / 9 s / 3 s), so refills never coincide and
 * cars arrive steadily instead of in bursts. Detected spawns consume a
 * token in their bucket (floor 0); the per-frame gate only asks "does the
 * far bucket still have a token?" - one counter check, no allocation.
 *
 * Perf: update() is a few integer compares per frame; the only iteration
 * over drivers is the 1 Hz pass that diffs driver identities against a
 * reused Set to classify new spawns. No meshes, no lights, no DOM writes
 * except a HUD line whose text is only rewritten when it changes.
 */

const NEAR_D = 100; // <= this: near bucket
const FAR_D = 150; // > this: far bucket
const PASS_S = 1;
const WINDOW_S = 60;
const BASE_TARGET = 24; // Traffic.MAX_AI default

interface Bucket {
  cap: number; // spawns per minute
  interval: number; // seconds per token
  phase: number; // refill-clock offset, desyncs buckets from each other
  tokens: number;
  nextAt: number; // game.time of next refill
  seen: number; // spawns detected in the current minute window
  total: number; // spawns detected ever
}

export class TrafficSpawnDiet implements System {
  private acc = PASS_S;
  private windowStart = -1;
  private buckets: Bucket[] = [
    { cap: 12, interval: 5, phase: 0, tokens: 2, nextAt: 5, seen: 0, total: 0 }, // near
    { cap: 6, interval: 10, phase: 9, tokens: 1, nextAt: 19, seen: 0, total: 0 }, // mid
    { cap: 4, interval: 15, phase: 3, tokens: 1, nextAt: 18, seen: 0, total: 0 }, // far
  ];
  private seenDrivers = new Set<unknown>();
  private primed = false;
  private baseline = BASE_TARGET;
  private gated = false;
  private gateEngages = 0;
  private totalSeen = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastTotal = 0;

  constructor(private game: Game) {
    (game as any).trafficSpawnDiet = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 13px Rajdhani,sans-serif;color:#9fd8ff;text-shadow:0 1px 3px #000;pointer-events:none;text-align:center;opacity:.85';
    this.game.hud.region('bc').appendChild(this.hud);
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

  /** 1 Hz: roll the minute window and classify new drivers by camera distance. */
  private pass() {
    const now = this.game.time;
    if (this.windowStart < 0 || now - this.windowStart >= WINDOW_S) {
      this.windowStart = now;
      for (const b of this.buckets) b.seen = 0;
    }
    const t = this.traffic();
    if (!t) return;
    this.lastTotal = t.drivers.size;
    const cam = this.game.gfx.camera.position;
    for (const v of t.drivers.keys()) {
      if (this.seenDrivers.has(v)) continue;
      this.seenDrivers.add(v);
      if (!this.primed) continue; // first pass: existing traffic is not a spawn
      const p = (v as { position?: { x: number; z: number } }).position;
      if (!p) continue;
      const dx = p.x - cam.x, dz = p.z - cam.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      const b = d <= NEAR_D ? this.buckets[0] : d > FAR_D ? this.buckets[2] : this.buckets[1];
      b.seen++; b.total++; this.totalSeen++;
      if (b.tokens > 0) b.tokens--; // external spawns spend a token too
    }
    for (const v of this.seenDrivers) if (!t.drivers.has(v)) this.seenDrivers.delete(v);
    this.primed = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const now = this.game.time;
    for (const b of this.buckets) this.refill(b, now);
    // The gate: far spawns are the hitch (110-260 m ambient, rural 120-280 m).
    // Mid / near are only gated once their minute window is already full, so
    // a legitimately busy near street never starves far arrivals.
    const wasGated = this.gated;
    this.gated = this.buckets[2].tokens <= 0 || this.buckets[1].seen >= this.buckets[1].cap || this.buckets[0].seen >= this.buckets[0].cap;
    if (this.gated && !wasGated) this.gateEngages++;
    this.applyGate();
    this.acc += dt;
    if (this.acc < PASS_S) return;
    this.acc = 0;
    this.pass();
    this.setHud();
  }

  private setHud() {
    const farDiet = (this.game as any).trafficFarDiet;
    const dieted = typeof farDiet?.debug === 'function' ? Number(farDiet.debug()?.dieted ?? 0) : 0;
    const s = this.lastTotal > 0
      ? `TRAFFIC DIET  near ${this.buckets[0].seen}/${this.buckets[0].cap}  mid ${this.buckets[1].seen}/${this.buckets[1].cap}  far ${this.buckets[2].seen}/${this.buckets[2].cap} per min${this.gated ? '  - gated' : ''}${dieted ? `  - far-dieted ${dieted}` : ''}`
      : '';
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.lastTotal > 0,
      visible: this.lastTotal > 0,
      gated: this.gated,
      gateEngages: this.gateEngages,
      drivers: this.lastTotal,
      totalSeen: this.totalSeen,
      near: { seen: this.buckets[0].seen, cap: this.buckets[0].cap, tokens: this.buckets[0].tokens },
      mid: { seen: this.buckets[1].seen, cap: this.buckets[1].cap, tokens: this.buckets[1].tokens },
      far: { seen: this.buckets[2].seen, cap: this.buckets[2].cap, tokens: this.buckets[2].tokens },
      baseline: this.baseline,
    };
  }

  dispose() {
    this.disposed = true;
    const t = this.traffic();
    if (t && t.target === 0) t.target = this.baseline; // hand the population back
    this.hud?.remove();
    this.hud = null;
    this.seenDrivers.clear();
    delete (this.game as any).trafficSpawnDiet;
  }
}
