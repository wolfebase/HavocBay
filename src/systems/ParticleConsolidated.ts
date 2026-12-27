/**
 * S1554 Particle Consolidation - one emitter pass, no double sparks.
 *
 * Replaces ParticleDiet (budget 6, 600/1000 m half/off, 350/300 m idle),
 * ParticleCap (150-300 m thin to 25%, pause >300 m / resume 200 m,
 * drawRange / instance-count thinning), ParticleFarDiet (250/190 m cap to
 * one puff per 2 s) and ParticleEmitterSleepDiet (300/220 m sleep, plus
 * sleep after 30 s idle). Four systems each scanned emitters on their own
 * clocks, wrapped the same update() in turn and fought over counts, so a
 * pool could be thinned by one, paused by another and puffed by a third.
 *
 * The one rule (1 Hz pass only, one cached emitter list):
 *  - full count inside 300 m of the nearer of camera / player (the
 *    decision distance, vdist); beyond 350 m (50 m hysteresis) the
 *    renderable count is halved once and restored once on the way back
 *    - no pop, no flapping. Nearest-observer, not player-only: a
 *    detached showreel / chase camera 100 m from a pool must not lose
 *    it because the player is 1,200 m away;
 *  - one global budget of 6 emitting pools, protected (near) first,
 *    then nearer first, then oldest emit - the tightest budget of the
 *    four, so a 7th pool pauses the oldest farthest instead of stacking;
 *  - rate bands on top (same vdist): half rate (every other frame,
 *    dt*2) beyond 600 m, suspended beyond 1,000 m, each with a
 *    housekeeping tick
 *    every 20 frames so polls and clocks never stall;
 *  - never touch an emitter within 60 m of the camera, of the player,
 *    or of the player's ride (game.player.vehicle ?? game.flying);
 *    a non-emitting pool always runs its original update untouched,
 *    which folds in the old 30 s idle-sleep (nothing to sleep: no work);
 *  - player-anchored pools (winter snow, camera-anchored rain) are
 *    never simplified, thinned or paused; rain is monitored only,
 *    Weather.update is never wrapped.
 *
 * Pools are wrapped once (same pattern as ParticleDiet / AiBudget):
 * the per-frame gate only reads the cached decision from the 1 Hz
 * pass. Future pools join via register() / game.particleConsolidated.
 *
 * Idle rule (S2637): the 1 Hz pass also sets `active`. A pool is active
 * when its owner wants to emit (probe / debug().active / busy()) or
 * when the camera fallback says it may still self-start (vdist <= 300 m,
 * so a near fireworks / drone-show / festival window can still trigger
 * from its own update). An inactive pool's gate returns on the flag
 * alone: no housekeeping, no rate / budget checks, no instanced-buffer
 * writes. Only active pools reach runOrig().
 */
import type { Game, System } from '../core/Game';

const BUDGET = 6;
const ON_DIST = 300;   // full count at or within this (farther of camera / player)
const FAR_DIST = 350;  // halved beyond this (50 m hysteresis)
const PROTECT = 60;    // never simplify within this of camera / player / ride
const HALF_DIST = 600; // half rate beyond this
const OFF_DIST = 1000; // suspended beyond this
const HALVE = 0.5;     // distant renderable count fraction
const HOUSEKEEP_EVERY = 20; // frames: a paused / suspended pool still ticks this often

type Rate = 'full' | 'half' | 'off';

interface PoolCfg {
  name: string;
  /** game.<key> property holding the system (defaults to name). */
  key?: string;
  x: number; z: number;
  /** Live position (pools whose pad is picked at construction, e.g. the
   *  wishing fountain). Falls back to x/z when absent or it throws. */
  at?: (t: any) => { x: number; z: number } | null | undefined;
  playerAnchored?: boolean;
  protectedRadius?: number;
  priority?: number;
  probe?: (t: any) => boolean;
  /** Wrap target.launch(): no-op while the shared far decision (350/300 m,
   *  60 m guard) says far, so no new shells leave but in-flight shells,
   *  trails and bursts finish on the owner's own timers. */
  launch?: boolean;
  /** Lightning-style strike freeze: hold update() exactly (no
   *  housekeeping tick) once a fresh strike lands >350 m from the camera,
   *  released by the 1 Hz pass at <=300 m or within 60 m of the player. */
  freezeStrikes?: boolean;
  /** Never halve renderable counts (a ribbon bolt's drawRange is live). */
  noHalve?: boolean;
}

interface Handle {
  obj: any;
  kind: 'points' | 'instanced';
  full: number; // original particle / instance count
}

interface Pool {
  cfg: PoolCfg;
  target: any;
  orig: ((dt: number) => void) | null;
  wrapped: boolean;
  handles: Handle[];
  dist: number;     // farther of player / camera, from the 1 Hz pass (debug only)
  vdist: number;    // nearer of player / camera - the one decision distance
  pdist: number;    // player distance only (legacy)
  near: boolean;    // within PROTECT of camera / player / ride at last pass
  far: boolean;     // simplified by the 1 Hz pass (350/300 m hysteresis)
  appliedFar: boolean; // halved count currently pushed to renderables
  want: boolean;    // emitting (probe true) at the last pass
  active: boolean;  // 1 Hz flag: gate may do work (want, or <=300 m fallback)
  idleSkips: number; // gate calls returned on !active (per-frame cost 0)
  slot: number;     // index in pools at the last pass (half-rate parity, no indexOf)
  rate: Rate;
  allowed: boolean; // within budget at the last pass
  lastEmit: number; // frame of last allowed run (oldest = first paused)
  paused: number;
  throttled: number;
  simplified: number; // 1 Hz passes spent simplified
  runs: number;
  launchWrapped: boolean;
  origLaunch: ((...args: any[]) => void) | null;
  launchBlocked: boolean; // launch() guard, driven only by the far decision
  blocked: number;        // launches swallowed while blocked
  frozen: boolean;        // strike freeze (freezeStrikes pools)
  frozenX: number; frozenZ: number;
  lastStrikes: number;
  freezeCount: number;
  resumeCount: number;
  gatedFrames: number;    // frames update() was held by a strike freeze
}

export class ParticleConsolidated implements System {
  private game: Game;
  private pools: Pool[] = [];
  private pending: PoolCfg[] = [];
  private scratch: Pool[] = [];
  private acc = 0; // seconds to the next 1 Hz pass
  private emittingNow = 0;
  private pausedNow = 0;
  private simplifiedNow = 0;
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).particleConsolidated = this;
    // Alias so existing callers / fallbacks find the one pass.
    (game as any).particleDiet = this;
    this.register({
      name: 'fireworks', x: 320, z: 700, protectedRadius: ON_DIST, priority: 0, launch: true,
      probe: (t) => !!(t.showActive || (t.finaleT ?? 0) > 0 || (t.celebT ?? 0) > 0 || (t.miniT ?? 0) > 0),
    });
    // Lightning strikes follow the player (40-500 m), so the pool's
    // position is the live bolt target, not a static pad. Its update()
    // is held exactly once a fresh strike lands far from the camera;
    // Weather (rain) stays monitored only and is never wrapped.
    this.register({
      name: 'lightning', key: 'lightning', x: 0, z: 0, priority: -1,
      freezeStrikes: true, noHalve: true,
      at: (t) => (t?.target && typeof t.target.x === 'number' && typeof t.target.z === 'number'
        ? { x: t.target.x, z: t.target.z } : null),
      probe: (t) => { try { return t?.debug?.()?.active === true; } catch { return false; } },
    });
    this.register({
      name: 'droneShow', x: 260, z: 760, priority: 1,
      probe: (t) => !!t.wasActive,
    });
    this.register({
      name: 'winterSnow', key: 'winterFest', x: 0, z: 0, playerAnchored: true, priority: 2,
      probe: (t) => t.phase !== 'off',
    });
    // Wishing fountain: its pad is picked from the nearest park at
    // construction, so resolve the live cx/cz every 1 Hz pass. Default
    // probe (debug().active) skips a dry fountain, which then runs
    // untouched; far away the single gate freezes its jets (and its own
    // >600 m hide still applies) instead of a second clock hiding them.
    this.register({
      name: 'wishingFountain', x: -41, z: -41, priority: 3,
      at: (t) => (typeof t.cx === 'number' && typeof t.cz === 'number' ? { x: t.cx, z: t.cz } : null),
    });
    // Rain is camera-anchored (a box that wraps the camera) and never
    // paused or thinned; it is monitored only, so Weather.update
    // (lightning too) is never wrapped.
    this.registerRain();
  }

  /** Join the budget. Returns the live pool handle, or null if already registered. */
  register(cfg: PoolCfg): Pool | null {
    if (this.pools.some((p) => p.cfg.name === cfg.name) || this.pending.some((c) => c.name === cfg.name)) return null;
    const target = (this.game as any)[cfg.key ?? cfg.name];
    if (target) {
      const pool = this.attach(cfg, target);
      if (pool) return pool;
    }
    this.pending.push(cfg);
    return null;
  }

  private registerRain(): void {
    const weather = (this.game as any).weather;
    if (!weather) { this.pending.push({ name: 'rain', x: 0, z: 0, playerAnchored: true, priority: -1 }); return; }
    this.pools.push(this.newPool(
      { name: 'rain', x: 0, z: 0, playerAnchored: true, priority: -1 }, weather, null));
  }

  private newPool(cfg: PoolCfg, target: any, orig: ((dt: number) => void) | null): Pool {
    return {
      cfg, target, orig, wrapped: !!orig, handles: [],
      dist: 0, vdist: 0, pdist: 0, near: false, far: false, appliedFar: false, want: false, active: true, idleSkips: 0, slot: 0, rate: 'full',
      allowed: true, lastEmit: -1, paused: 0, throttled: 0, simplified: 0, runs: 0,
      launchWrapped: false, origLaunch: null, launchBlocked: false, blocked: 0,
      frozen: false, frozenX: 0, frozenZ: 0, lastStrikes: -1,
      freezeCount: 0, resumeCount: 0, gatedFrames: 0,
    };
  }

  private attach(cfg: PoolCfg, target: any): Pool | null {
    if (!target || target.__particleConsolidatedWrapped || typeof target.update !== 'function') return null;
    const pool = this.newPool(cfg, target, target.update.bind(target));
    target.__particleConsolidatedWrapped = true;
    const self = this;
    target.update = (dt: number) => { self.gate(pool, dt); };
    if (cfg.launch && typeof target.launch === 'function') {
      pool.origLaunch = target.launch;
      target.launch = function (...args: any[]) {
        if (pool.launchBlocked) { pool.blocked++; return; }
        return pool.origLaunch!.apply(target, args);
      };
      pool.launchWrapped = true;
    }
    this.pools.push(pool);
    this.discover(pool);
    return pool;
  }

  /** Restore everything attach() wrapped on a pool (dispose / re-attach). */
  private unwrapPool(pool: Pool): void {
    if (pool.launchWrapped && pool.origLaunch && pool.target.launch !== pool.origLaunch) {
      pool.target.launch = pool.origLaunch;
    }
    pool.launchWrapped = false; pool.origLaunch = null; pool.launchBlocked = false;
    if (pool.wrapped && pool.orig && pool.target) pool.target.update = pool.orig;
    if (pool.target) pool.target.__particleConsolidatedWrapped = false;
    pool.wrapped = false;
    if (pool.handles.length) {
      for (const h of pool.handles) {
        if (h.kind === 'points') h.obj.geometry.setDrawRange(0, h.full);
        else h.obj.count = h.full;
      }
      pool.far = false; pool.appliedFar = false;
    }
    pool.frozen = false;
  }

  /** Retry pending targets (constructed after this system, e.g. on a tier). */
  private tryPending(): void {
    // Streamed-out targets come back as new instances: re-wrap the new
    // one instead of gating a dead object forever.
    for (let i = this.pools.length - 1; i >= 0; i--) {
      const pool = this.pools[i];
      if (pool.cfg.name === 'rain' || !pool.wrapped) continue;
      const current = (this.game as any)[pool.cfg.key ?? pool.cfg.name];
      if (!current || current === pool.target || current.__particleConsolidatedWrapped) continue;
      const cfg = pool.cfg;
      this.unwrapPool(pool);
      this.pools.splice(i, 1);
      const fresh = this.attach(cfg, current);
      if (!fresh) this.pending.push(cfg);
    }
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const cfg = this.pending[i];
      if (cfg.name === 'rain') {
        const weather = (this.game as any).weather;
        if (weather && !this.pools.some((p) => p.cfg.name === 'rain')) { this.registerRain(); this.pending.splice(i, 1); }
        continue;
      }
      const target = (this.game as any)[cfg.key ?? cfg.name];
      if (!target) continue;
      const pool = this.attach(cfg, target);
      if (pool) this.pending.splice(i, 1);
      else if (target.__particleConsolidatedWrapped) this.pending.splice(i, 1); // wrapped elsewhere
    }
  }

  private probe(pool: Pool): boolean {
    if (pool.cfg.probe) {
      try { return !!pool.cfg.probe(pool.target); } catch { return false; }
    }
    if (pool.cfg.name === 'rain') {
      const r = (pool.target as any)?.rain;
      return typeof r?.amount === 'number' && r.amount > 0.003;
    }
    try { return !!(pool.target as any)?.debug?.()?.active; } catch { return false; }
  }

  /** Collect the Points / InstancedMesh renderables a target owns (once). */
  private discover(pool: Pool): void {
    if (pool.cfg.noHalve || pool.handles.length || !pool.target) return;
    const seen = new Set<any>();
    const collect = (obj: any): void => {
      if (!obj || seen.has(obj)) return;
      seen.add(obj);
      if (obj.isPoints) {
        const n = obj.geometry?.getAttribute('position')?.count;
        if (typeof n === 'number' && n > 0) pool.handles.push({ obj, kind: 'points', full: n });
      } else if (obj.isInstancedMesh) {
        if (typeof obj.count === 'number' && obj.count > 0) pool.handles.push({ obj, kind: 'instanced', full: obj.count });
      }
      if (obj.isObject3D && obj.children) {
        for (const child of obj.children) collect(child);
      }
    };
    try {
      for (const k of Object.keys(pool.target)) {
        if (k === 'game') continue; // never walk the whole Game object
        const v = pool.target[k];
        if (v && (v.isPoints || v.isInstancedMesh || v.isObject3D)) collect(v);
      }
    } catch { /* a hostile target just stays unhalved */ }
  }

  /** Push the halved / full count to a pool's renderables, on change only. */
  private apply(pool: Pool): void {
    if (pool.cfg.noHalve || pool.appliedFar === pool.far) return;
    pool.appliedFar = pool.far;
    for (const h of pool.handles) {
      const n = pool.far ? Math.max(1, Math.floor(h.full * HALVE)) : h.full;
      if (h.kind === 'points') h.obj.geometry.setDrawRange(0, n);
      else h.obj.count = n;
    }
  }

  /** The one 1 Hz pass: probes, distances, hysteresis, budget, halving. */
  private evaluate(): void {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const ride: any = this.game.player.vehicle ?? (this.game as any).flying ?? null;
    let rideX = 0, rideZ = 0, hasRide = false;
    if (ride) {
      const rp = ride.position ?? ride.mesh?.position ?? ride.root?.position ?? ride.model?.group?.position;
      if (rp && typeof rp.x === 'number' && typeof rp.z === 'number') { hasRide = true; rideX = rp.x; rideZ = rp.z; }
    }
    this.scratch.length = 0;
    for (let pi = 0; pi < this.pools.length; pi++) {
      const pool = this.pools[pi];
      pool.slot = pi;
      // Strike freeze release: the only authority is this 1 Hz pass.
      if (pool.cfg.freezeStrikes && pool.frozen) {
        const cd = Math.hypot(cam.x - pool.frozenX, cam.z - pool.frozenZ);
        const pd = Math.hypot(p.x - pool.frozenX, p.z - pool.frozenZ);
        if (cd <= ON_DIST || pd <= PROTECT) { pool.frozen = false; pool.resumeCount++; }
      }
      let busy = false;
      try { busy = typeof pool.target?.busy === 'function' && !!pool.target.busy(); } catch { busy = false; }
      pool.want = busy || this.probe(pool) || pool.frozen;
      if (pool.cfg.playerAnchored) {
        pool.dist = 0; pool.vdist = 0; pool.pdist = 0; pool.near = true; pool.far = false;
        if (pool.appliedFar) this.apply(pool); // anchored: never halved
      } else {
        let px = pool.cfg.x, pz = pool.cfg.z;
        if (pool.cfg.at) { try { const live = pool.cfg.at(pool.target); if (live) { px = live.x; pz = live.z; } } catch { /* keep last known x/z */ } }
        const pd = Math.hypot(p.x - px, p.z - pz);
        const cd = Math.hypot(cam.x - px, cam.z - pz);
        pool.dist = Math.max(pd, cd);
        pool.vdist = Math.min(pd, cd);
        pool.pdist = pd;
        pool.near = pool.vdist < PROTECT
          || (hasRide && Math.hypot(rideX - px, rideZ - pz) < PROTECT)
          || pool.target === ride;
        if (pool.near) pool.far = false;
        else if (!pool.far && pool.vdist > FAR_DIST) pool.far = true;
        else if (pool.far && pool.vdist <= ON_DIST) pool.far = false;
      }
      // Active only when the owner wants to emit, or the <=300 m
      // camera/player fallback keeps a self-starting pool ticking.
      // Far + idle pools are skipped by the gate on this flag alone.
      pool.active = pool.want || (pool.wrapped && (pool.cfg.playerAnchored || pool.vdist <= ON_DIST));
      // The launch guard follows the same 350/300 m hysteresis and the
      // 60 m guard (near forces far=false above) - no second clock.
      if (pool.cfg.launch) pool.launchBlocked = pool.far;
      if (pool.far) pool.simplified++;
      this.apply(pool);
      if (!pool.want) { pool.allowed = true; pool.rate = 'full'; continue; }
      this.scratch.push(pool);
    }
    // Priority: protected (near) first, then nearer first, then oldest emit.
    // Ordered by vdist (nearest observer), so a pool on the camera keeps
    // its slot and its rate even when the player is far away.
    this.scratch.sort((a, b) => {
      const ap = a.vdist <= (a.cfg.protectedRadius ?? 0) ? 0 : 1;
      const bp = b.vdist <= (b.cfg.protectedRadius ?? 0) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      if (a.vdist !== b.vdist) return a.vdist - b.vdist;
      return a.lastEmit - b.lastEmit;
    });
    let allowed = 0;
    for (const pool of this.scratch) {
      // A protected (60 m) pool is never banded down or budget-paused.
      pool.allowed = pool.near || allowed < BUDGET;
      if (pool.allowed) allowed++;
      pool.rate = !pool.near && pool.vdist > OFF_DIST ? 'off'
        : !pool.near && pool.vdist > HALF_DIST ? 'half' : 'full';
    }
  }

  /** Run the original update, then catch a strike that just landed. */
  private runOrig(pool: Pool, dt: number): void {
    if (!pool.orig) return;
    pool.orig(dt);
    pool.runs++;
    if (pool.cfg.freezeStrikes) this.detectStrike(pool);
  }

  /** A fresh strike (strikes counter rose): freeze it only when far from
   *  the camera and outside the 60 m guard of camera / player. */
  private detectStrike(pool: Pool): void {
    const t = pool.target;
    if (typeof t?.strikes !== 'number') return;
    if (t.strikes === pool.lastStrikes) return;
    pool.lastStrikes = t.strikes;
    const at = t.target;
    if (!at || typeof at.x !== 'number' || typeof at.z !== 'number') return;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    if (Math.hypot(pp.x - at.x, pp.z - at.z) <= PROTECT) return;
    if (Math.hypot(cam.x - at.x, cam.z - at.z) <= PROTECT) return;
    if (Math.hypot(cam.x - at.x, cam.z - at.z) <= FAR_DIST) return;
    pool.frozen = true;
    pool.frozenX = at.x; pool.frozenZ = at.z;
    pool.freezeCount++;
  }

  private gate(pool: Pool, dt: number): void {
    // Inactive (1 Hz flag): skip the per-frame check entirely - no
    // housekeeping, rate/budget work or instanced-buffer writes.
    if (!pool.active) { pool.idleSkips++; return; }
    if (!pool.orig) return;
    // Frozen strike: hold exactly - no housekeeping tick, so the strobe
    // age, sparks and thunder drain stay put until the 1 Hz release.
    if (pool.frozen) { pool.gatedFrames++; return; }
    if (!pool.want) { this.runOrig(pool, dt); return; } // not emitting: housekeeping untouched
    if (!pool.allowed || pool.rate === 'off') {
      pool.paused++;
      // Housekeeping tick so polls / timers (fireworks ship poll) never stall.
      if (this.game.frame % HOUSEKEEP_EVERY === 0) this.runOrig(pool, dt);
      return;
    }
    if (pool.rate === 'half') {
      if (((this.game.frame + (pool.slot & 1)) & 1) === 0) { pool.throttled++; return; }
      this.runOrig(pool, dt * 2); // double step: half the frames, same speed
    } else {
      this.runOrig(pool, dt);
    }
    pool.lastEmit = this.game.frame;
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.pools.length === 0 && this.pending.length === 0) { this.acc = 0; return; } // no emitters live: no work
    this.acc += dt;
    if (this.acc < 1) return; // one pass per second; gates read the cached decision
    this.acc = 0;
    this.tryPending();
    this.evaluate();
    let emitting = 0, paused = 0, simplified = 0;
    for (const pool of this.pools) {
      if (!pool.want) continue;
      if (pool.far) simplified++;
      if (pool.allowed && pool.rate !== 'off') emitting++;
      if (!pool.allowed || pool.rate === 'off') paused++;
    }
    this.emittingNow = emitting; this.pausedNow = paused; this.simplifiedNow = simplified;
  }

  dispose(): void {
    this.disposed = true;
    for (const pool of this.pools) this.unwrapPool(pool);
    this.pools.length = 0;
    delete (this.game as any).particleConsolidated;
    delete (this.game as any).particleDiet;
  }

  debug() {
    let idle = 0;
    for (const p of this.pools) if (!p.active) idle++;
    return {
      active: this.emittingNow > 0 || this.simplifiedNow > 0,
      visible: this.pools.length > 0,
      pools: this.pools.length,
      activePools: this.pools.length - idle,
      idle,
      emitting: this.emittingNow,
      paused: this.pausedNow,
      simplified: this.simplifiedNow,
      budget: BUDGET,
      farOut: FAR_DIST, farBack: ON_DIST, protect: PROTECT,
      pending: this.pending.length,
      entries: this.pools.map((p) => ({
        name: p.cfg.name, want: p.want, active: p.active, idle: !p.active,
        perFrame: p.active ? 1 : 0, idleSkips: p.idleSkips,
        allowed: p.allowed, rate: p.rate,
        far: p.far, near: p.near, dist: +p.dist.toFixed(1), vdist: +p.vdist.toFixed(1),
        wrapped: p.wrapped, handles: p.handles.length,
        paused: p.paused, throttled: p.throttled, simplified: p.simplified, runs: p.runs,
        launchBlocked: p.launchBlocked, blocked: p.blocked,
        frozen: p.frozen, freezeCount: p.freezeCount, resumeCount: p.resumeCount, gatedFrames: p.gatedFrames,
      })),
    };
  }
}
