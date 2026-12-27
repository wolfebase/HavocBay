import type * as THREE from 'three';
import type { Game } from './Game';
import { IS_MOBILE } from './Tier';

/**
 * UNLOAD SWEEP: makes the engine's own caches let go of a feature that was streamed out.
 * FeatureStreamer.teardown removes what the feature made (objects, bodies, listeners...). The render diets and the update
 * staggerers keep their own lists of objects / systems and never heard of the unload: on the stream page every unloaded
 * feature stayed in memory until the next reload (tools/qa/census/unload-holders.mjs: 30 of 30, 12-21), about 400 per session.
 * Called by FeatureStreamer.unload only (phones and stream alike): beforeUnload before its teardown, sweep() after it. The
 * steps run at once until SLICE_MS is used up; the rest waits for pumpSweeps() (once per frame), so a phone never hitches.
 * New engine cache keyed by scene objects or systems? Drop its dead entries here.
 */
type O = THREE.Object3D;
type App = { key: string; rows?: () => unknown[] };
/** rows of an app whose feature is unloaded; a player on a phone is told why (the stream's phone keeps the empty list) */
const GONE = [{ t: 'Too far away', s: 'Opens again near its place', dim: true }];
const noRows = () => (IS_MOBILE ? GONE : []);
const SLICE_MS = 2;
/** stand-ins for unloaded meshes in CamClear's lists: layer mask 0 = skipped there; NOTHING = an object without children */
const BLANK = { layers: { mask: 0 } }, NOTHING = { userData: {}, children: [] };
const CAM = !(typeof location !== 'undefined' && /[?&]camsweep=0/.test(location.search));
const queue: (() => void)[] = [];
/** cost of the sweeps (perf beacon / tests) */
export const sweepStats = { sweeps: 0, steps: 0, maxStepMs: 0, maxSliceMs: 0, collectMs: 0, waiting: 0 };
(globalThis as any).__unloadSweep = sweepStats;

/** more teardown work that may wait for a later frame */
export function laterStep(f: () => void) { queue.push(f); sweepStats.waiting = queue.length; }

/** run waiting steps for at most SLICE_MS (always at least one) */
export function pumpSweeps() {
  if (!queue.length) return;
  const t0 = performance.now(); let t = t0;
  while (queue.length && t - t0 < SLICE_MS) {
    const f = queue.shift()!;
    try { f(); } catch (e) { console.warn('[UnloadSweep]', e); }
    const n = performance.now(); sweepStats.steps++; sweepStats.maxStepMs = Math.max(sweepStats.maxStepMs, n - t); t = n;
  }
  sweepStats.maxSliceMs = Math.max(sweepStats.maxSliceMs, t - t0); sweepStats.waiting = queue.length;
}

export function beforeUnload(game: Game, rec: { sys: unknown; objs: [O, O][]; vehicles: unknown[] } | undefined): { sweep(): void } {
  const g = game as any, gone = new Set<O>(), sys = rec?.sys, t0 = performance.now();
  let done = false;
  try {
    for (const [, c] of rec?.objs ?? []) if (!gone.has(c)) c.traverse((o) => { gone.add(o); });
    for (const v of (rec?.vehicles ?? []) as any[]) for (const r of [v?.mesh, v?.group, v?.root]) if (r?.isObject3D) r.traverse((o: O) => { gone.add(o); });
  } catch { /* sweep what was found */ }
  sweepStats.collectMs = Math.max(sweepStats.collectMs, performance.now() - t0);
  return {
    sweep() {
      if (done) return; done = true; sweepStats.sweeps++;
      const step = (f: () => void) => { queue.push(f); };
      // something the feature handed over to the scene for good is still alive: leave it alone
      const scene = game.gfx.scene;
      step(() => { for (const o of [...gone]) { let p: O | null = o; while (p && p !== scene) p = p.parent; if (p) gone.delete(o); } });
      const drop = (c: { delete(k: any): unknown } | undefined) => { if (c) for (const o of gone) c.delete(o); };
      step(() => g.gfx.diet?.forget?.(gone));
      step(() => drop(g.shadowList?.perTop));
      step(() => drop(g.meshMergeDiet?.entries));
      step(() => drop(g.frameGovernor?.shadowOff));
      step(() => drop(g.frameBudgetGovernor?.hidden));
      step(() => g.lightBudget?.dropUnder?.(gone));
      // the camera's index of props (two lists that swap): its grid points at places in the list, so an entry is blanked, not cut out.
      // It is only rebuilt while the player rides, so on foot every unloaded feature stayed in it.
      if (CAM) step(() => {
        const c = g.camClear; if (!c) return;
        for (const l of [c.meshes, c.nMeshes]) if (Array.isArray(l)) for (let i = 0; i < l.length; i++) if (gone.has(l[i])) l[i] = BLANK;
        if (Array.isArray(c.stack)) for (let i = 0; i < c.stack.length; i++) if (gone.has(c.stack[i])) c.stack[i] = NOTHING;
        drop(c.off);
      });
      // crowds (PeopleKit): one whose feature has no dispose() for it stayed in the pool with all its people
      if (IS_MOBILE) step(() => { const f = (globalThis as any).__folk; if (f) for (const l of [f.held, f.crowds]) for (const c of [...(l ?? [])]) if (gone.has(c.owner)) c.dispose(); });
      // bone textures: material / geometry disposal never frees them (three makes a new one if the skeleton is drawn again)
      step(() => { for (const o of gone) (o as THREE.SkinnedMesh).skeleton?.dispose(); });
      if (sys) for (const k of ['updateStagger', 'updateStagger2', 'updateStagger3', 'systemSnooze', 'systemSnooze2', 'snoozeTable']) step(() => {
        const d = g[k]; if (!d) return;
        const w = d.wrapped as { target: unknown }[] | undefined;
        if (Array.isArray(w)) for (let i = w.length - 1; i >= 0; i--) if (w[i].target === sys) w.splice(i, 1);
        if (d.seen instanceof Set) d.seen.delete(sys);
      });
      pumpSweeps();
    },
  };
}

/**
 * Phone apps outlive their feature: the phone keeps the first app per key, so after an unload its rows still run (and hold)
 * the dead feature, and the re-loaded one cannot take over. Tracks apps registered while a feature is being built.
 */
export class AppOwners {
  private apps = new Map<string, App>();
  private byFeature = new Map<string, string[]>();
  private cur: string[] | null = null;
  constructor(private game: Game) {}

  building<T>(name: string, make: () => T): T {
    this.hook(); const prev = this.cur; this.cur = [];
    try { return make(); } finally { if (this.cur.length) this.byFeature.set(name, this.cur); this.cur = prev; }
  }
  unloaded(name: string) {
    for (const k of this.byFeature.get(name) ?? []) { const a = this.apps.get(k); if (a) a.rows = noRows; }
    this.byFeature.delete(name);
  }
  private hook() {
    const ph = (this.game as any).phone; if (!ph || ph.__appOwners || typeof ph.registerApp !== 'function') return;
    ph.__appOwners = true; const orig = ph.registerApp.bind(ph);
    ph.registerApp = (app: App) => {
      try {
        if (this.cur && app?.key) { const old = this.apps.get(app.key); this.cur.push(app.key); if (old && old.rows === noRows) { old.rows = app.rows; return; } if (!old) this.apps.set(app.key, app); }
      } catch { /* plain registration below */ }
      return orig(app);
    };
  }
}
