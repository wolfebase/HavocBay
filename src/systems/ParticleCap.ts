/**
 * S630 — Particle Cap: bursts respect distance.
 *
 * Builds on ParticleDiet (S410): that system budgets how many pools may
 * emit and suspends them beyond 1,000 m. This one works at the other end
 * of the scale, in three bands measured from the CAMERA:
 *
 *   <= 150 m   full pop — never capped, update runs every frame.
 *   150–300 m  thinned — particle count dropped to 25% via drawRange
 *              (Points) or instance count (InstancedMesh), update still
 *              runs, so the burst drifts lazily instead of vanishing.
 *   > 300 m    paused — update is skipped (one housekeeping tick every
 *              20 frames so polls and clocks never stall) until the
 *              camera returns within 200 m; the 300/200 gap is the
 *              hysteresis, so a pool at the boundary does not flap.
 *
 * Pools are adopted from game.particleDiet at runtime (its pool list
 * holds the live targets); player-anchored pools (rain, winter snow)
 * are skipped because they follow the camera and are never far.
 * A fallback descriptor list mirrors ParticleDiet's registrations in
 * case the diet is absent. One pass every 0.5 s over cached arrays;
 * the per-frame wrapper only reads a cached state flag. No new draw
 * calls, no new lights, no scene traversal on the hot path.
 */
import type { Game, System } from '../core/Game';

const PASS_EVERY = 0.5;   // seconds between distance passes
const NEAR = 150;         // full pop at or below this distance
const PAUSE_IN = 300;     // pause beyond this distance
const PAUSE_OUT = 200;    // resume at or below this distance (hysteresis)
const FRAC = 0.25;        // thinned particle count fraction
const HOUSEKEEP_EVERY = 20; // frames: a paused pool still ticks this often

type CapState = 'full' | 'thin' | 'paused';

interface Handle {
  obj: any;
  kind: 'points' | 'instanced';
  full: number; // original particle / instance count
}

interface Pool {
  name: string;
  key: string;
  x: number;
  z: number;
  probe: (t: any) => boolean;
  target: any;
  orig: ((dt: number) => void) | null;
  wrapped: boolean;
  dietWant: boolean | null; // last want seen from ParticleDiet, if adopted
  handles: Handle[];
  want: boolean;
  dist: number;
  state: CapState;
  paused: boolean;
  skips: number;
  housekeeps: number;
  applied: CapState; // last state pushed to the renderables
}

// Fallback descriptors, mirroring ParticleDiet's registrations. Used
// only when the diet has not handed this pool over yet.
const FALLBACKS: Pool[] = [
  {
    name: 'fireworks', key: 'fireworks', x: 320, z: 700,
    probe: (t) => !!(t.showActive || (t.celebT ?? 0) > 0 || (t.miniT ?? 0) > 0),
    target: null, orig: null, wrapped: false, dietWant: null,
    handles: [], want: false, dist: 0, state: 'full', paused: false,
    skips: 0, housekeeps: 0, applied: 'full',
  },
  {
    name: 'droneShow', key: 'droneShow', x: 260, z: 760,
    probe: (t) => !!t.wasActive,
    target: null, orig: null, wrapped: false, dietWant: null,
    handles: [], want: false, dist: 0, state: 'full', paused: false,
    skips: 0, housekeeps: 0, applied: 'full',
  },
];

export class ParticleCap implements System {
  private game: Game;
  private pools: Pool[] = [];
  private acc = 0;
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).particleCap = this;
    // Adopt the fallback descriptors; the first 0.5 s pass upgrades
    // them with live targets from ParticleDiet when it is present.
    for (const f of FALLBACKS) this.pools.push({ ...f, handles: [] });
  }

  /** Join the cap manually (future pools). Returns false if already known. */
  register(name: string, key: string, x: number, z: number, probe: (t: any) => boolean): boolean {
    if (this.pools.some((p) => p.name === name)) return false;
    this.pools.push({
      name, key, x, z, probe, target: null, orig: null, wrapped: false,
      dietWant: null, handles: [], want: false, dist: 0, state: 'full',
      paused: false, skips: 0, housekeeps: 0, applied: 'full',
    });
    return true;
  }

  private adoptFromDiet(): void {
    const diet = (this.game as any).particleDiet;
    const list = diet?.pools;
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      const cfg = entry?.cfg;
      if (!cfg || cfg.playerAnchored) continue; // camera-anchored: never far
      let pool = this.pools.find((p) => p.name === cfg.name);
      if (!pool) {
        pool = {
          name: cfg.name, key: cfg.key ?? cfg.name, x: cfg.x, z: cfg.z,
          probe: (t) => !!(t as any)?.debug?.()?.active,
          target: null, orig: null, wrapped: false, dietWant: null,
          handles: [], want: false, dist: 0, state: 'full', paused: false,
          skips: 0, housekeeps: 0, applied: 'full',
        };
        this.pools.push(pool);
      }
      if (entry.target) pool.target = entry.target;
      pool.dietWant = typeof entry.want === 'boolean' ? entry.want : null;
    }
  }

  private resolveTarget(pool: Pool): void {
    if (pool.target) return;
    const t = (this.game as any)[pool.key];
    if (t && typeof t.update === 'function') pool.target = t;
  }

  /** Wrap update once, chaining onto whatever gate is already there. */
  private wrap(pool: Pool): void {
    if (pool.wrapped || !pool.target || typeof pool.target.update !== 'function') return;
    if ((pool.target as any).__particleCapWrapped) { pool.wrapped = true; return; }
    pool.orig = pool.target.update.bind(pool.target);
    (pool.target as any).__particleCapWrapped = true;
    const self = this;
    pool.target.update = (dt: number) => { self.gate(pool, dt); };
    pool.wrapped = true;
  }

  private gate(pool: Pool, dt: number): void {
    if (!pool.paused || !pool.orig) { pool.orig?.(dt); return; }
    pool.skips++;
    if (this.game.frame % HOUSEKEEP_EVERY === 0) { pool.orig(dt); pool.housekeeps++; }
  }

  /** Collect the Points / InstancedMesh renderables a target owns. */
  private discover(pool: Pool): void {
    if (pool.handles.length || !pool.target) return;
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
    } catch { /* a hostile target just stays uncapped */ }
  }

  private apply(pool: Pool): void {
    const thin = pool.applied !== 'full';
    for (const h of pool.handles) {
      const n = thin ? Math.max(1, Math.floor(h.full * FRAC)) : h.full;
      if (h.kind === 'points') h.obj.geometry.setDrawRange(0, n);
      else h.obj.count = n;
    }
  }

  private setState(pool: Pool, state: CapState): void {
    pool.state = state;
    if (state !== pool.applied) { pool.applied = state; this.apply(pool); }
  }

  private pass(): void {
    this.adoptFromDiet();
    const cam = this.game.gfx.camera.position;
    for (const pool of this.pools) {
      this.resolveTarget(pool);
      if (!pool.target) continue;
      this.wrap(pool);
      this.discover(pool);
      if (pool.handles.length === 0 && pool.wrapped) { /* nothing to thin */ }
      const want = pool.dietWant ?? (pool.target ? pool.probe(pool.target) : false);
      pool.dietWant = null; // re-read from the diet on the next pass
      pool.want = want;
      if (!want) {
        pool.paused = false;
        if (pool.state !== 'full') this.setState(pool, 'full');
        continue;
      }
      pool.dist = Math.hypot(cam.x - pool.x, cam.z - pool.z);
      if (!pool.paused && pool.dist > PAUSE_IN) {
        pool.paused = true;
        this.setState(pool, 'paused');
      } else if (pool.paused && pool.dist <= PAUSE_OUT) {
        pool.paused = false;
        this.setState(pool, pool.dist <= NEAR ? 'full' : 'thin');
      } else if (!pool.paused) {
        this.setState(pool, pool.dist <= NEAR ? 'full' : 'thin');
      }
      // Paused and still beyond PAUSE_OUT: hold the thinned, frozen state.
    }
  }

  update(dt: number): void {
    this.acc += dt;
    if (this.acc < PASS_EVERY) return;
    this.acc = 0;
    this.pass();
  }

  dispose(): void {
    this.disposed = true;
    for (const pool of this.pools) {
      if (pool.wrapped && pool.orig && pool.target) pool.target.update = pool.orig;
      if (pool.target) pool.target.__particleCapWrapped = false;
      if (pool.handles.length) { pool.applied = 'full'; this.apply(pool); }
    }
    this.pools.length = 0;
    delete (this.game as any).particleCap;
  }

  debug() {
    let thinned = 0, paused = 0, managed = 0;
    for (const pool of this.pools) {
      if (pool.handles.length) managed++;
      if (pool.want && pool.state === 'thin') thinned++;
      if (pool.want && pool.state === 'paused') paused++;
    }
    return {
      active: this.pools.some((p) => p.want),
      visible: managed > 0,
      pools: this.pools.length,
      managed,
      thinned,
      paused,
      entries: this.pools.map((p) => ({
        name: p.name, want: p.want, dist: +p.dist.toFixed(1),
        state: p.state, handles: p.handles.length,
        skips: p.skips, housekeeps: p.housekeeps,
      })),
    };
  }
}
