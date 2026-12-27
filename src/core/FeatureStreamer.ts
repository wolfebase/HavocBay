import { bias, leftOut, wanted } from './CleanPlay';
import { AppOwners, beforeUnload, laterStep, pumpSweeps } from './UnloadSweep';
import { STREAM_POLICY } from './StreamShowreelPolicy';
import { rideRoot } from '../systems/RideGuard';
import * as THREE from 'three';
import type { Game, System } from './Game';
import { IS_MOBILE } from './Tier';
import { CENSUS, type CensusEntry } from './featureCensus';
import { dropInteriors } from '../world/Interiors';
import { dropCulled } from '../world/Materials';
import { inst } from '../render/SharedInst';

/**
 * FEATURE STREAMING (phones). The deploy build turns every non-MOBILE_KEEP `addSystem` line of the phone Game into a lazy
 * entry in `globalThis.__HB_FEATURES` (vite.deploy.config.ts). This system imports + constructs those features when the
 * player comes near their census anchor (src/core/featureCensus.ts) and the budget allows, and tears them down when far.
 *
 * Teardown: `dispose()` when the class has one, then a generic sweep of everything recorded while the feature constructed
 * or updated: Object3D.add (objects removed + geometry/material/texture disposed), Rapier bodies/colliders, DOM nodes,
 * addEventListener, setTimeout/setInterval, bus.on handlers, and game properties it set (restored). Any throw = quarantine
 * (never retried this session, logged to game.errors). Desktop builds also supply a registry of clean, small side activities. The live stream has its own policy.
 * `?stream=0` disables streaming; `?census` exposes the census API (tools/qa/census/census.mjs) and streams nothing.
 */
type Factory = (g: Game) => System;
interface LazyEntry { i: number; load: () => Promise<Factory> }
type O3 = THREE.Object3D;
interface Rec {
  name: string; sys: System | null;
  objs: [O3, O3][]; bodies: unknown[]; colliders: unknown[]; nodes: [Node, Node][];
  listeners: [EventTarget, string, EventListenerOrEventListenerObject, unknown][];
  timers: number[]; intervals: number[]; bus: [string, unknown][]; props: [string, boolean, unknown][]; vehicles: unknown[];
  patched: string[]; loadMs: number; at: number; near?: number; seq: number;
  /** parked: out of range, hidden, update skipped, colliders off (torn down later, when its slot is needed: see MAX_ALIVE) */
  parked?: { vis: [O3, boolean][]; dom: [HTMLElement, string][]; cols: any[]; bodies: any[] };
}

const Q = new URLSearchParams(location.search);
const REND_BUDGET = IS_MOBILE ? 1400 : 5400;   // census renderables
const CALLS_STOP = IS_MOBILE ? 1500 : 5200;    // live draw calls (safety net; streamed renderables are capped by REND_BUDGET): no loads above this
const CALLS_SHED = IS_MOBILE ? 1800 : 5800;    // ... and shed the least useful feature above this
const LOAD_PAD = 150;       // load when within anchor r + this (m)
const UNLOAD_PAD = 260;     // park when beyond anchor r + this (m)
/** ALIVE budget (phones): at most MAX_ALIVE features exist at once, active or parked (`?streamalive=N`). Until 12-24 the limit was 40
 *  BUILDS per page life, so after two districts nothing new came. Now the slots follow the player:
 *  - what is near, or near the point LOOK_S seconds ahead on the current course, is most useful (prio());
 *  - out of range, or clearly less useful than something waiting (SWAP_MARGIN): PARKED (hidden, update skipped, colliders off);
 *  - a parked feature is torn down only when its slot is needed, the farthest first, never together with a build;
 *  - not built again for REBUILD_S after a teardown (no slot fights: they made the first version climb to 3.8 GB on WebKit);
 *  - while driving, nothing whose construction is known to take more than BUILD_MS. */
const MAX_ALIVE = Math.max(4, +(Q.get('streamalive') ?? '') || (IS_MOBILE ? 40 : 112));
/** 0 = no limit of builds per page life (tests: `?streamlife=40` = the old behaviour's bound) */
const MAX_BUILDS = Math.max(0, +(Q.get('streamlife') ?? '') || 0);
const LOOK_S = 4, LOOK_MAX = 130, SWAP_MARGIN = 70, SWAP_EDGE = 40, REBUILD_S = 40;
const LATER = IS_MOBILE && !Q.has('census'); // teardown: GPU disposal waits for later frames
const BUILD_MS = 30, DRIVING = 6; // ms, m/s
const HEAP_ALL = IS_MOBILE ? 220 : 450;       // MB census heap of all features alive
const MAX_ACTIVE = IS_MOBILE ? 32 : 84;      // unparked features at once
const GLOBALS = Q.get('globals') === '1';
const LEAKCHECK = Q.has('leakcheck');
const SWEEP = Q.get('unloadsweep') !== '0'; // engine caches forget unloaded features (UnloadSweep.ts); 0 = before / after tests
const ENGAGED_MAX = 480;    // s a busy feature is kept after the player was last near it
const IDLE_RE = /^(|idle|off|none|done|ready|cooldown|wait|waiting|closed|inactive)$/i;
/** the feature says (or looks like) it is mid-activity: busy() if it has one, else active/running flags or a non-idle phase/state */
/** load priority (lower = more useful): distance outside the footprint, then distance to its centre */
const prio = (edge: number, centre: number) => Math.max(0, edge) + 0.25 * centre;
function engaged(s: unknown): boolean {
  const o = s as any; if (!o) return false;
  try {
    if (typeof o.busy === 'function') return !!o.busy();
    if (o.running === true || o.inProgress === true || o.active === true) return true;
    for (const k of ['phase', 'state', 'stage']) { const v = o[k]; if (typeof v === 'string' && !IDLE_RE.test(v)) return true; }
  } catch { /* ignore */ }
  return false;
}
const FEAT_HEAP_MAX = 25, FEAT_REND_MAX = 250; // single-feature caps on phones

let cur: Rec | null = null; // tracking context (construct / update of a streamed feature)
let hooked = false;

// ---- GPU geometry accounting (phones). three adds a 'dispose' listener to a geometry when it first uploads it and removes
// it when the geometry is disposed, so this set is exactly the geometries holding GPU buffers. drawnRoots = everything passed
// to renderer.render (main scene, minimap, post-fx quads). An uploaded geometry no longer reachable from any drawn root is
// garbage on the GPU (a streamed-out feature's, or one a feature replaced without disposing): the sweep disposes it.
// dispose() only frees GPU buffers; three re-uploads a disposed geometry if it is drawn again, so a false positive costs an
// upload, never a broken mesh.
const gpuGeos = new Set<THREE.BufferGeometry>();
const drawnRoots = new Set<THREE.Object3D>();
let gpuHooked = false;
const SWEEP_EVERY = 4000, GEO_GRACE = 8000, EVICT_GRACE = STREAM_POLICY ? 120000 : 45000; // ms
// stream page: the showreel tours the whole map, and all it ever showed stayed on the GPU (60 % of the uploaded geometries were hidden
// ones, 12-22). Same sweep as on phones, but only behind a black cut (or after STREAM_LATE without one)
const STREAM_SWEEP = 30000, STREAM_LATE = 90000;
const GPU_EVICT = new URLSearchParams(location.search).get('gpuevict') !== '0';
const evictedGeos = new WeakSet<object>();
let reuploads = 0; // evicted geometries drawn again (each one = one re-upload)
// textures the same way: three adds a 'dispose' listener when it uploads a texture. A texture no visible material, uniform,
// skeleton or scene background/environment uses for EVICT_GRACE is evicted (GPU copy freed; three uploads it again from its
// still-present image when it is used again). Render-target / depth / video / framebuffer textures are never touched.
const gpuTex = new Set<THREE.Texture>();
const evictedTex = new WeakSet<object>();
let texReuploads = 0;
function hookGpu(game: Game) {
  if (gpuHooked) return; gpuHooked = true;
  const GP = THREE.BufferGeometry.prototype as any, add = GP.addEventListener, rem = GP.removeEventListener;
  GP.addEventListener = function (this: THREE.BufferGeometry, type: string, fn: unknown) { if (type === 'dispose') { gpuGeos.add(this); if (evictedGeos.has(this)) { evictedGeos.delete(this); reuploads++; } } return add.call(this, type, fn); };
  GP.removeEventListener = function (this: THREE.BufferGeometry, type: string, fn: unknown) { if (type === 'dispose') gpuGeos.delete(this); return rem.call(this, type, fn); };
  const TP = THREE.Texture.prototype as any, tadd = TP.addEventListener, trem = TP.removeEventListener;
  TP.addEventListener = function (this: THREE.Texture, type: string, fn: unknown) { if (type === 'dispose') { gpuTex.add(this); if (evictedTex.has(this)) { evictedTex.delete(this); texReuploads++; } } return tadd.call(this, type, fn); };
  TP.removeEventListener = function (this: THREE.Texture, type: string, fn: unknown) { if (type === 'dispose') gpuTex.delete(this); return trem.call(this, type, fn); };
  const r = game.gfx.renderer as any, render = r.render;
  r.render = function (scene: THREE.Object3D, cam: THREE.Camera) { if (!drawnRoots.has(scene) && drawnRoots.size < 64) drawnRoots.add(scene); return render.call(this, scene, cam); };
}

export class FeatureStreamer implements System {
  readonly active: boolean;
  readonly census = Q.has('census');
  private reg: Record<string, LazyEntry> = {};
  private factories = new Map<string, Factory>();
  private loaded = new Map<string, Rec>();
  /** features constructed at least once in this page life */
  private built = new Set<string>();
  /** name -> game.time it was torn down (REBUILD_S) */
  private dropped = new Map<string, number>();
  /** name -> longest construction seen on THIS device, ms (the census value comes from another machine) */
  private costMs = new Map<string, number>();
  private vel = { x: 0, z: 0, px: 0, pz: 0, t: -1 };
  private cand: [string, CensusEntry][] = []; private candN = -1;
  private quarantine = new Map<string, string>();
  private pending: string | null = null;
  private tick = 0;
  private seq = 0;
  private apps: AppOwners;
  private cool = 0;
  private stats = { loads: 0, unloads: 0, parks: 0, unparks: 0, fails: 0, lastMs: 0, maxMs: 0, over30: 0, maxUnloadMs: 0, slowest: '', stale: 0, aliveMax: 0 };
  private gpu = { sweeps: 0, swept: 0, evicted: 0, reuploads: 0, texEvicted: 0, texReuploads: 0, textures: 0, sweepMs: 0, maxSweepMs: 0, live: 0, visible: 0, orphans: 0, hidden: 0, kinds: {} as Record<string, number> };
  private orphanSince = new Map<THREE.BufferGeometry, number>();
  private texSince = new Map<THREE.Texture, number>();
  private nextSweep = 0;
  readonly gpuSweep = Q.get('gpusweep') !== '0';
  /** tests: no loads or distance unloads while paused (the GPU sweep keeps running) */
  paused = false;
  private _v = new THREE.Vector3();
  private frameCalls = 0;
  /** ?leakcheck: weak refs to unloaded features (their system + root objects) to find what is still retained after GC */
  private ghosts: { name: string; sys: WeakRef<object> | null; roots: WeakRef<object>[] }[] = [];

  constructor(private game: Game) {
    (game as any).featureStreamer = this;
    this.apps = new AppOwners(game);
    // ON for phones by default again (SAFARI QA acceptance, build 9421d305, never-unload + 40 builds per page life: real
    // WebKit 15-min map-wide tour, touring phone 1371 -> 1826 MB, geometries plateau, 40 loads / 0 unloads). `?stream=0` = off.
    // History: v1 (unload/rebuild churn) climbed to 3.8 GB on the same route and was switched off.
    this.active = IS_MOBILE ? Q.get('stream') !== '0'
      : !STREAM_POLICY && !!(globalThis as any).__HB_FEATURES;
    // the GPU sweep (evict geometry / textures hidden for 45 s, three re-uploads on next draw) runs on EVERY phone, streaming
    // or not: a `?stream=0` drive-around climbed 419 -> 1641 uploaded geometries without it
    if (IS_MOBILE || STREAM_POLICY || this.census || Q.has('gpustats')) hookGpu(game);
    if (this.active) { // Gfx.render resets renderer.info once per frame: keep the finished frame's draw calls
      const info = game.gfx.renderer.info as any, reset = info.reset.bind(info);
      info.reset = () => { this.frameCalls = info.render.calls; reset(); };
    }
  }

  private streamSweep() {
    const now = performance.now(), sr = (this.game as any).showreel;
    if (!this.nextSweep) this.nextSweep = now + STREAM_LATE;
    if (now < this.nextSweep || (now < this.nextSweep + STREAM_LATE && !(sr?.still?.up || +(sr?.fade?.style?.opacity || 0) > 0.5))) return;
    this.nextSweep = now + STREAM_SWEEP; this.sweepGeometries();
  }

  private registry(): Record<string, LazyEntry> {
    const r = (globalThis as any).__HB_FEATURES as Record<string, LazyEntry> | undefined;
    if (r) this.reg = r;
    return this.reg;
  }

  /** census entry if this feature may stream on this device */
  private allowed(name: string): CensusEntry | null {
    const c = CENSUS.features[name];
    if (c && c.c === 'global' && c.light && c.clean && GLOBALS) return c; // ?globals=1: cheap position-less features too (trial)
    if (!c || c.c !== 'anchored' || !c.clean || !c.a) return null;
    if ((c.heap ?? 0) > FEAT_HEAP_MAX || (c.rend ?? 0) > FEAT_REND_MAX) return null;
    return c;
  }

  update(dt: number): void {
    pumpSweeps();
    if (STREAM_POLICY && this.gpuSweep && !this.census) this.streamSweep();
    if (this.census || (!IS_MOBILE && !this.active)) return;
    if (IS_MOBILE && this.gpuSweep && performance.now() >= this.nextSweep) { this.nextSweep = performance.now() + SWEEP_EVERY; this.sweepGeometries(); }
    if (!this.active) return;
    if (this.paused) return;
    this.cool -= dt;
    if (++this.tick % (IS_MOBILE ? 15 : 8) !== 0) return; // ~4 Hz
    const g = this.game, p = g.player?.position;
    if (!p || !g.started) return;
    const [lx, lz, speed] = this.lookAhead(p.x, p.z);
    // edge distance and usefulness (lower = better), from the player or from the point ahead, whichever is closer
    let d = 0, k = 0;
    const rate = (a: readonly number[], n: string) => {
      const c0 = Math.hypot(p.x - a[0], p.z - a[1]), c1 = Math.hypot(lx - a[0], lz - a[1]);
      d = Math.min(c0, c1) - a[2]; k = Math.min(prio(c0 - a[2], c0), prio(c1 - a[2], c1)) + bias(n, Math.min(c0, c1));
    };
    let heap = 0, rend = 0, activeN = 0;
    let worst: [string, number, number] | null = null; // [name, usefulness, edge distance] of the least useful ACTIVE feature
    let spare: [string, number] | null = null;          // the least useful PARKED one: its slot goes first
    const busy = !!(g as any).missions?.run; // a mission is running: nothing gets parked or torn down
    for (const [n, r] of this.loaded) {
      const c = CENSUS.features[n]; heap += c?.heap ?? 0;
      const a = c?.a; if (!a) { if (!r.parked) { activeN++; rend += c?.rend ?? 0; } continue; }
      rate(a, n);
      if (d <= LOAD_PAD) r.near = g.time;
      if (r.parked) { if (!busy && (!spare || k > spare[1])) spare = [n, k]; continue; }
      // keep a feature the player is still busy with (its job / race / heist can lead far away), at most ENGAGED_MAX s
      const hold = busy || (engaged(r.sys) && g.time - (r.near ?? r.at) < ENGAGED_MAX);
      if (d > UNLOAD_PAD && !hold && this.park(r)) continue; // refused (player in its car): stays active
      activeN++; rend += c?.rend ?? 0;
      if (!hold && (!worst || k > worst[1])) worst = [n, k, d];
    }
    const calls = this.frameCalls; // last completed frame (info.calls itself keeps growing between gfx.render resets)
    if (calls > CALLS_SHED && worst && worst[2] > 0 && this.park(this.loaded.get(worst[0])!)) return;
    if (this.pending || calls > CALLS_STOP) return;
    // most useful feature in range that is not showing: a parked one (free) or one to build
    let best: string | null = null, bk = Infinity, bc: CensusEntry | null = null, back: Rec | null = null;
    for (const [n, c] of this.candidates()) {
      const r = this.loaded.get(n);
      if (r ? !r.parked : this.quarantine.has(n) || leftOut(n)) continue; // left out: clean streets (CleanPlay.ts)
      if (c.a) { rate(c.a, n); if (d > LOAD_PAD) continue; } else k = LOAD_PAD * 2; // globals: after anything nearer
      if (k >= bk) continue;
      if (!r) {
        const t = this.dropped.get(n); if (t !== undefined && g.time - t < REBUILD_S) continue;
        if (speed > DRIVING && (this.costMs.get(n) ?? c.ms ?? 0) > BUILD_MS) continue; // built when the player slows down
      }
      best = n; bk = k; bc = c; back = r ?? null;
    }
    if (!best || !bc) return;
    const chosen = wanted(best); // the player's choice gets a place, also where everything around is close
    if (activeN >= MAX_ACTIVE || rend + (bc.rend ?? 0) > REND_BUDGET) { // full: the least useful one behind makes room
      if (worst && (chosen || worst[2] > SWAP_EDGE) && worst[1] > bk + SWAP_MARGIN) this.park(this.loaded.get(worst[0])!);
      return;
    }
    if (back) { this.unpark(back); return; }
    if (this.cool > 0 || (MAX_BUILDS && this.stats.loads >= MAX_BUILDS)) return;
    if (this.loaded.size >= MAX_ALIVE || heap + (bc.heap ?? 0) > HEAP_ALL) {
      if (spare && spare[1] > bk) { if (this.unload(spare[0], 'behind')) this.dropped.set(spare[0], g.time); else this.unpark(this.loaded.get(spare[0])!); } // refused: its car is near the player
      else if (!spare && worst && (chosen || worst[2] > SWAP_EDGE) && worst[1] > bk + SWAP_MARGIN) this.park(this.loaded.get(worst[0])!);
      return; // the build comes with the next look, not in the same frame
    }
    void this.load(best);
  }

  /** the point LOOK_S ahead on the current course, and the speed (m/s); standing or just teleported: the player's own place */
  private lookAhead(x: number, z: number): [number, number, number] {
    const v = this.vel, t = this.game.time, dt = t - v.t;
    if (dt > 0) {
      const vx = (x - v.px) / dt, vz = (z - v.pz) / dt;
      if (v.t < 0 || dt > 2 || Math.hypot(vx, vz) > 120) v.x = v.z = 0;
      else { const f = Math.min(1, dt * 2); v.x += (vx - v.x) * f; v.z += (vz - v.z) * f; }
      v.px = x; v.pz = z; v.t = t;
    }
    const sp = Math.hypot(v.x, v.z), s = sp > 3 ? Math.min(LOOK_S, LOOK_MAX / sp) : 0;
    return [x + v.x * s, z + v.z * s, sp];
  }

  /** what may stream on this device (the census does not change within a page life) */
  private candidates() {
    // Registry construction is synchronous and complete before the first tick.
    if (this.candN > 0) return this.cand;
    const reg = this.registry(), n = Object.keys(reg).length;
    if (n !== this.candN) { this.candN = n; this.cand = []; for (const k in reg) { const c = this.allowed(k); if (c) this.cand.push([k, c]); } }
    return this.cand;
  }

  /** a car this feature spawned is driven by, or stands within 60 m of, the player; or the player rides one of its objects */
  private rideNear(rec: Rec): boolean {
    const p = this.game.player?.position, ride = rideRoot((this.game.player?.vehicle ?? (this.game as any).flying) as any);
    if (!p) return false;
    for (const v of rec.vehicles as any[]) {
      if (v === this.game.player.vehicle) return true;
      if (!v?.mesh?.parent) continue;
      const q = v.mesh.position; if (Math.abs(q.x - p.x) < 60 && Math.abs(q.z - p.z) < 60) return true;
    }
    if (ride) for (const [, c] of rec.objs) if (c === ride) return true;
    return false;
  }

  /** out of range: hide its top-level objects and DOM, skip its update, switch its colliders / bodies off. Nothing is freed. */
  park(rec: Rec): boolean {
    if (rec.parked) return true;
    const g = this.game as any;
    if (this.rideNear(rec)) return false; // never hide the ride under (or beside) the player
    const P: NonNullable<Rec['parked']> = { vis: [], dom: [], cols: [], bodies: [] };
    const kids = new Set<O3>(); for (const [, c] of rec.objs) kids.add(c);
    for (const [par, c] of rec.objs) { if (kids.has(par) || !c.visible) continue; P.vis.push([c, true]); c.visible = false; }
    const nodes = new Set<Node>(); for (const [, n] of rec.nodes) nodes.add(n);
    for (const [par, n] of rec.nodes) { if (nodes.has(par) || !(n instanceof HTMLElement) || n.style.display === 'none') continue; P.dom.push([n, n.style.display]); n.style.display = 'none'; }
    for (const c of rec.colliders as any[]) { try { if (c.isEnabled?.() !== false && typeof c.setEnabled === 'function') { c.setEnabled(false); P.cols.push(c); } } catch { /* removed meanwhile */ } }
    for (const b of rec.bodies as any[]) { try { if (b.isEnabled?.() !== false && typeof b.setEnabled === 'function') { b.setEnabled(false); P.bodies.push(b); } } catch { /* removed meanwhile */ } }
    rec.parked = P; this.stats.parks++;
    return true;
  }

  /** back in range: undo park() (an object the feature itself hid / removed meanwhile is left alone) */
  unpark(rec: Rec): void {
    const P = rec.parked; if (!P) return;
    rec.parked = undefined; this.stats.unparks++;
    for (const [o] of P.vis) o.visible = true;
    for (const [n, d] of P.dom) if (n.style.display === 'none') n.style.display = d;
    const w = this.game.world as any;
    for (const c of P.cols) { try { if (!w?.getCollider || w.getCollider(c.handle) === c) c.setEnabled(true); } catch { /* removed */ } }
    for (const b of P.bodies) { try { if (!w?.getRigidBody || w.getRigidBody(b.handle) === b) b.setEnabled(true); } catch { /* removed */ } }
  }

  // ------------------------------------------------------------------ load / unload
  async factory(name: string): Promise<Factory | null> {
    const f = this.factories.get(name); if (f) return f;
    const e = this.registry()[name]; if (!e) return null;
    const made = await e.load();
    this.factories.set(name, made);
    return made;
  }

  async load(name: string): Promise<boolean> {
    if (this.loaded.has(name) || this.quarantine.has(name) || this.pending) return false;
    this.pending = name;
    try {
      const f = await this.factory(name);
      if (!f) throw new Error('no lazy entry');
      if (this.game.dead && !this.census) { this.pending = null; return false; }
      if (!this.census) {
        await new Promise((ok) => setTimeout(ok, 0)); // the module's own start-up and the construction in different frames
        const a = CENSUS.features[name]?.a, p = this.game.player?.position; // a slow download: is it still wanted?
        if (a && p) { const [x, z] = this.lookAhead(p.x, p.z); if (Math.min(Math.hypot(p.x - a[0], p.z - a[1]), Math.hypot(x - a[0], z - a[1])) - a[2] > LOAD_PAD + 60) { this.stats.stale++; return false; } }
      }
      this.apps.building(name, () => this.construct(name, f)); // its phone apps end with it (they kept every unloaded feature in memory)
      const ms = this.loaded.get(name)?.loadMs ?? 0; // spreads construction cost over frames; a drive needs the cheap ones quickly
      this.cool = IS_MOBILE ? (ms < 6 ? 0.4 : ms < 15 ? 0.8 : 1.2) : (ms < 6 ? 0.08 : ms < 15 ? 0.2 : 0.6);
      return true;
    } catch (e) { this.fail(name, 'load', e); return false; }
    finally { this.pending = null; }
  }

  /** synchronous construct with tracking (also used by the census) */
  construct(name: string, f: Factory): Rec {
    const g = this.game as any;
    hookOnce(this.game);
    const rec: Rec = { name, sys: null, objs: [], bodies: [], colliders: [], nodes: [], listeners: [], timers: [], intervals: [], bus: [], props: [], vehicles: [], patched: [], loadMs: 0, at: g.time, seq: ++this.seq };
    const before = new Map<string, unknown>(Object.entries(g));
    const vehBefore = new Set<unknown>(g.vehicles);
    const patch = this.patchPoints();
    const t0 = performance.now();
    const prev = cur; cur = rec;
    const W = g.sysWatch, was = W?.now ?? null; if (W) W.now = name;
    try { rec.sys = f(this.game); }
    catch (e) { cur = prev; this.teardown(rec); throw e; }
    finally { cur = prev; if (W) W.now = was; }
    rec.loadMs = performance.now() - t0;
    for (const v of g.vehicles) if (!vehBefore.has(v) && !rec.vehicles.includes(v)) rec.vehicles.push(v); // pushed without spawnVehicle
    for (const [k, v] of Object.entries(g)) if (!before.has(k) || before.get(k) !== v) rec.props.push([k, before.has(k), before.get(k)]);
    const after = this.patchPoints();
    for (const k in patch) if (patch[k] !== after[k]) rec.patched.push(k);
    const sys = rec.sys!;
    this.wrapUpdates(rec, sys);
    // run before LightBudget (it stays last)
    const lb = this.game.named.get('LightBudget');
    const i = lb ? this.game.systems.indexOf(lb) : -1;
    if (i >= 0) this.game.systems.splice(i, 0, sys); else this.game.systems.push(sys);
    this.game.named.set(name, sys);
    this.game.hud?.claim(name, sys); // HudArbiter: whose HUD lines are these
    this.loaded.set(name, rec);
    this.built.add(name); this.stats.loads++; this.stats.lastMs = Math.round(rec.loadMs);
    if (this.stats.lastMs > this.stats.maxMs) { this.stats.maxMs = this.stats.lastMs; this.stats.slowest = name; }
    if (rec.loadMs > 30) this.stats.over30++;
    this.costMs.set(name, Math.max(rec.loadMs, this.costMs.get(name) ?? 0)); this.stats.aliveMax = Math.max(this.stats.aliveMax, this.loaded.size);
    return rec;
  }

  private patchPoints(): Record<string, unknown> {
    const g = this.game as any, gfx = g.gfx;
    return { render: gfx.render, gfxUpdate: gfx.update, rr: gfx.renderer.render, step: g.world?.step, onBR: gfx.scene.onBeforeRender, add: THREE.Object3D.prototype.add };
  }

  private wrapUpdates(rec: Rec, sys: System) {
    const self = this;
    for (const k of ['update', 'fixedUpdate'] as const) {
      const fn = sys[k]; if (typeof fn !== 'function') continue;
      sys[k] = function (this: System, dt: number) {
        if (rec.parked) return; // parked: costs no frame time
        const prev = cur; cur = rec;
        try { fn.call(this, dt); }
        catch (e) { cur = prev; self.fail(rec.name, k, e); return; }
        finally { cur = prev; }
      };
    }
  }

  unload(name: string, why = ''): boolean {
    const rec = this.loaded.get(name); if (!rec) return false;
    if (why !== 'quarantine' && why !== 'census' && this.rideNear(rec)) return false; // never pull a ride out from under the player
    const t0 = performance.now();
    this.loaded.delete(name);
    const s = rec.sys;
    if (s) {
      const i = this.game.systems.indexOf(s); if (i >= 0) this.game.systems.splice(i, 1);
      if (this.game.named.get(name) === s) this.game.named.delete(name);
    }
    const caches = SWEEP ? beforeUnload(this.game, rec as any) : null;
    this.teardown(rec);
    caches?.sweep();
    this.apps.unloaded(name); // phones only: the stream's policy registers and clears its own
    this.stats.unloads++; this.stats.maxUnloadMs = Math.max(this.stats.maxUnloadMs, Math.round(performance.now() - t0));
    void why;
    return true;
  }

  /** dispose() + generic sweep of everything recorded for this feature. Never throws. */
  teardown(rec: Rec) {
    const g = this.game as any;
    try { (rec.sys as any)?.dispose?.(); } catch (e) { this.note(rec.name, 'dispose', e); }
    const kids = new Set<O3>(); for (const [, c] of rec.objs) kids.add(c);
    const roots: O3[] = [];
    for (let i = rec.objs.length - 1; i >= 0; i--) {
      const [par, c] = rec.objs[i];
      if (kids.has(par)) continue; // inside the feature's own tree
      try { if (c.parent === par) par.remove(c); } catch { /* ignore */ }
      roots.push(c);
    }
    // module registries that hold feature objects (rooms, distance culling)
    const gone = new Set<O3>(); for (const r of roots) { try { r.traverse((o) => { gone.add(o); }); } catch { /* ignore */ } }
    try { dropInteriors((r) => gone.has(r.group as O3)); } catch (e) { this.note(rec.name, 'interiors teardown', e); }
    try { dropCulled((m) => gone.has(m)); } catch (e) { this.note(rec.name, 'cull teardown', e); }
    try { const fc = g.featureCull; if (fc?.forget) for (const r of roots) fc.forget(r); } catch (e) { this.note(rec.name, 'featureCull teardown', e); }
    try { inst.dropOwners(gone); } catch (e) { this.note(rec.name, 'sharedInst teardown', e); }
    try { g.lightBudget?.dropUnder?.(gone); } catch (e) { this.note(rec.name, 'lightBudget teardown', e); }
    // dispose GPU resources the rest of the scene does not still use (shared character / kit geometry stays)
    if (LEAKCHECK) this.ghosts.push({ name: rec.name, sys: rec.sys ? new WeakRef(rec.sys as object) : null, roots: roots.map((r) => new WeakRef(r)) });
    const seen = new Set<unknown>();
    const inUse = () => {
      try {
        const mats = new Set<any>();
        g.gfx.scene.traverse((o: any) => { const gg = o.geometry; if (gg && !seen.has(gg)) { seen.add(gg); if (gg.index) seen.add(gg.index); for (const k in gg.attributes) seen.add(gg.attributes[k]); } const m = o.material; if (Array.isArray(m)) for (const x of m) mats.add(x); else if (m) mats.add(m); });
        for (const m of mats) { seen.add(m); for (const k in m) { const v = m[k]; if (v && v.isTexture) seen.add(v); } }
        if (g.gfx.scene.environment) seen.add(g.gfx.scene.environment);
      } catch { /* ignore */ }
    };
    const free = () => { for (const o of gone) { try { disposeObj(o, seen); } catch { /* ignore */ } } };
    // phones: no scan of the whole scene here (up to 98 ms in the rig). The GPU sweep walks it every few seconds anyway and frees geometry that is in no
    // drawn tree after 8 s, textures after 45 s; only what it cannot see goes now: the per-instance buffers
    if (LATER) laterStep(() => { for (const o of gone as Set<any>) if (o.isInstancedMesh) { try { o.dispose(); } catch { /* ignore */ } } }); else { inUse(); free(); }
    // feature-owned cars go through the game's own removal (vehicles list, collider map, body + meshes)
    for (const v of rec.vehicles) { try { if (g.vehicles.includes(v)) g.removeVehicle(v); } catch (e) { this.note(rec.name, 'vehicle teardown', e); } }
    const w = g.world;
    // bodies first (Rapier drops their attached colliders), then any loose colliders still registered
    for (const b of rec.bodies) { try { const h = (b as any).handle; if (w.getRigidBody(h) === b) w.removeRigidBody(b); } catch (e) { this.note(rec.name, 'body teardown', e); } }
    for (const c of rec.colliders) { try { const h = (c as any).handle; if (w.getCollider(h) === c) w.removeCollider(c, false); } catch (e) { this.note(rec.name, 'collider teardown', e); } }
    const nodes = new Set<Node>(); for (const [, n] of rec.nodes) nodes.add(n);
    for (const [par, n] of rec.nodes) { if (nodes.has(par)) continue; try { if (n.parentNode) n.parentNode.removeChild(n); } catch { /* ignore */ } }
    for (const [t, type, fn, o] of rec.listeners) { try { t.removeEventListener(type, fn, o as any); } catch { /* ignore */ } }
    for (const id of rec.timers) clearTimeout(id);
    for (const id of rec.intervals) clearInterval(id);
    const h = (g.bus as any).h as Map<string, unknown[]> | undefined;
    if (h) for (const [type, fn] of rec.bus) { const l = h.get(type); const i = l ? l.indexOf(fn) : -1; if (i >= 0) l!.splice(i, 1); }
    for (const [k, had, old] of rec.props) {
      try {
        // a feature built later replaced this property: it keeps its own value and takes over what was there before
        // (putting the old value back now, or its own "before" value later, would bring an unloaded feature back)
        const next = LATER ? this.nextOwner(rec, k) : null;
        if (next) { next[1] = had; next[2] = old; } else if (had) g[k] = old; else delete g[k];
      } catch { /* ignore */ }
    }
    rec.objs.length = 0; rec.nodes.length = 0; rec.listeners.length = 0; rec.bodies.length = 0; rec.colliders.length = 0; rec.vehicles.length = 0;
  }

  /** the entry for game property k of the first feature alive that was built after rec */
  private nextOwner(rec: Rec, k: string) {
    let best: Rec | null = null, at: Rec['props'][number] | null = null;
    for (const r of this.loaded.values()) { if (r.seq <= rec.seq || (best && r.seq > best.seq)) continue; const e = r.props.find((x) => x[0] === k); if (e) { best = r; at = e; } }
    return at;
  }

  private fail(name: string, where: string, e: unknown) {
    this.stats.fails++;
    this.note(name, where, e);
    this.quarantine.set(name, `${where}: ${(e as Error)?.message ?? e}`.slice(0, 200));
    if (this.loaded.has(name)) this.unload(name, 'quarantine');
  }

  private note(name: string, where: string, e: unknown) {
    const m = `[stream] ${name} ${where} failed: ${(e as Error)?.message ?? e} ${String((e as Error)?.stack ?? '').split('\n')[1] ?? ''}`;
    console.error(m);
    this.game.errors.push(m);
  }

  // ------------------------------------------------------------------ census API (tools/qa/census/census.mjs)
  names(): string[] { const r = this.registry(); return Object.keys(r).sort((a, b) => r[a].i - r[b].i); }

  counts() {
    const g = this.game as any; let n = 0;
    g.gfx.scene.traverse(() => { n++; });
    return { scene: n, colliders: g.world.colliders.len(), bodies: g.world.bodies.len(), dom: document.getElementsByTagName('*').length, systems: g.systems.length, timers: 0 };
  }

  /** one synchronous load -> N updates near the anchor -> teardown cycle; returns anchor, cost and residue */
  censusCycle(name: string, frames = 30) {
    const f = this.factories.get(name); if (!f) return { err: 'not imported' };
    const g = this.game as any, p = g.player.position.clone();
    const errs0 = g.errors.length;
    const c0 = this.counts();
    let rec: Rec;
    try { rec = this.construct(name, f); } catch (e) { return { err: 'construct: ' + ((e as Error)?.message ?? e), stack: String((e as Error)?.stack ?? '').split('\n').slice(1, 3).join(' | ') }; }
    const info = this.measure(rec);
    const sys = rec.sys as any;
    let upErr = '';
    if (info.box) { this._v.set((info.box[0] + info.box[2]) / 2, 0.5, (info.box[1] + info.box[3]) / 2); if (Math.hypot(this._v.x, this._v.z) < 3000) try { g.player.teleport(this._v.clone()); } catch { /* ignore */ } }
    for (let i = 0; i < frames && !upErr; i++) {
      try { sys.fixedUpdate?.(1 / 60); sys.update?.(1 / 60); } catch (e) { upErr = (e as Error)?.message ?? String(e); }
      if (this.quarantine.has(name)) upErr = this.quarantine.get(name)!;
    }
    const info2 = this.measure(rec);
    const dyn = { renderables: info2.renderables - info.renderables, objs: rec.objs.length };
    const res = { vehicles: rec.vehicles.length, props: rec.props.map((x) => x[0]), patched: rec.patched.slice(), listeners: rec.listeners.length, timers: rec.timers.length + rec.intervals.length, bodies: rec.bodies.length, colliders: rec.colliders.length, nodes: rec.nodes.length, bus: rec.bus.length };
    this.unload(name, 'census');
    try { g.player.teleport(p); } catch { /* ignore */ }
    let poison = ''; try { g.world.step(g.events); } catch (e) { poison = String((e as Error)?.message ?? e).slice(0, 160); } // a Rapier panic poisons the world for good
    const c1 = this.counts();
    const residue: Record<string, number> = {};
    for (const k of ['scene', 'colliders', 'bodies', 'dom', 'systems'] as const) if (c1[k] !== c0[k]) residue[k] = c1[k] - c0[k];
    const sa = (sys?.constructor as any)?.anchor;
    return { eng: engaged(sys), sa: sa && typeof sa.x === 'number' ? [sa.x, sa.z, sa.r ?? 60] : null, ms: Math.round(rec.loadMs), disp: typeof sys?.dispose === 'function', ...info2, dyn, tracked: res, residue, poison, upErr, errors: g.errors.slice(errs0).map((e: unknown) => String(e).slice(0, 240)), q: this.quarantine.get(name) ?? null };
  }

  /** '' when Rapier still works, else the error (a feature's teardown can poison the world, e.g. a body a core system still uses) */
  probe(): string { const g = this.game as any; try { g.world.step(g.events); return ''; } catch (e) { return String((e as Error)?.message ?? e).slice(0, 160); } }

  /** dispose uploaded geometries that no drawn root has reached for GEO_GRACE ms (see gpuGeos). Returns how many. */
  sweepGeometries(force = false): number {
    const t0 = performance.now();
    // one walk of everything drawn: live = in a drawn tree, vis = in a drawn tree with every ancestor visible.
    // Attributes are tracked too: three's geometry dispose deletes the GPU buffers of ALL its attributes, so a geometry that
    // shares an attribute / index with a kept one (StaticBatch, hand-built LODs) must protect that buffer.
    const live = new Set<unknown>(), vis = new Set<unknown>(), liveAttr = new Map<unknown, number>();
    // SceneDiet restores original chunks after each pass. Between frames their visible flag alone
    // keeps off-camera and batched-out geometry resident forever. Sample Three's last main pass at
    // sweep time only. Keep the conservative walk for other scenes, shadow passes and startup.
    const { renderer, scene } = this.game.gfx;
    let sampleMain = false;
    if (IS_MOBILE && !renderer.shadowMap.enabled && GPU_EVICT && drawnRoots.has(scene)) {
      const list = renderer.renderLists?.get(scene, 0);
      if (list) {
        for (const items of [list.opaque, list.transmissive, list.transparent]) {
          if (items) for (const item of items) if (item.geometry) vis.add(item.geometry);
        }
        sampleMain = vis.size > 0;
      }
    }
    let sampled = false;
    const buffer = (a: any) => a.isInterleavedBufferAttribute ? a.data : a;
    const note = (g: any, v: boolean) => {
      if (v && !sampled) vis.add(g);
      if (live.has(g)) return;
      live.add(g);
      if (g.index) liveAttr.set(g.index, (liveAttr.get(g.index) ?? 0) + 1);
      for (const k in g.attributes) { const a = buffer(g.attributes[k]); liveAttr.set(a, (liveAttr.get(a) ?? 0) + 1); }
    };
    const visMats = new Set<any>(), visTex = new Set<unknown>(), hidMats = new Set<any>(), hidTex = new Set<unknown>();
    const walk = (o: any, v: boolean) => {
      v = v && o.visible !== false;
      if (o.geometry) note(o.geometry, v);
      if (v) { const m = o.material; if (m) { if (Array.isArray(m)) for (const x of m) visMats.add(x); else visMats.add(m); } if (o.skeleton?.boneTexture) visTex.add(o.skeleton.boneTexture); }
      else if (STREAM_POLICY) { const m = o.material; if (m) { if (Array.isArray(m)) for (const x of m) hidMats.add(x); else hidMats.add(m); } if (o.skeleton?.boneTexture) hidTex.add(o.skeleton.boneTexture); }
      const ch = o.children; for (let i = 0; i < ch.length; i++) walk(ch[i], v);
    };
    for (const root of drawnRoots) {
      sampled = sampleMain && root === scene;
      try { walk(root, true); const rr = root as any; if (rr.background?.isTexture) visTex.add(rr.background); if (rr.environment?.isTexture) visTex.add(rr.environment); } catch { /* ignore */ }
    }
    for (const m of visMats) {
      for (const k in m) { const t = m[k]; if (t && t.isTexture) visTex.add(t); }
      const u = m.uniforms; if (u) for (const k in u) { const val = u[k]?.value; if (val?.isTexture) visTex.add(val); else if (Array.isArray(val)) for (const x of val) if (x?.isTexture) visTex.add(x); }
    }
    for (const m of hidMats) for (const k in m) { const t = m[k]; if (t && t.isTexture) hidTex.add(t); }
    let texEvicted = 0;
    if (GPU_EVICT) for (const t of gpuTex as Set<any>) {
      if (visTex.has(t) || t.userData.gpuOnly || t.isRenderTargetTexture || t.isDepthTexture || t.isVideoTexture || t.isFramebufferTexture || !t.image
        // the stream keeps textures whose user it cannot name (uniforms injected by onBeforeCompile); a small float DataTexture is the bones of a gone character
        || (STREAM_POLICY && !hidTex.has(t) && !(t.isDataTexture && t.type === THREE.FloatType && t.image.width < 64 && t.image.width > 1))) { this.texSince.delete(t); continue; }
      const since = this.texSince.get(t);
      if (since === undefined) { if (!force) { this.texSince.set(t, t0); continue; } }
      else if (!force && t0 - since < EVICT_GRACE) continue;
      this.texSince.delete(t);
      try { t.userData.evicting = true; t.dispose(); evictedTex.add(t); texEvicted++; } catch { /* ignore */ } finally { delete t.userData.evicting; }
    }
    for (const t of this.texSince.keys()) if (!gpuTex.has(t)) this.texSince.delete(t);
    this.gpu.texEvicted += texEvicted; this.gpu.texReuploads = texReuploads; this.gpu.textures = gpuTex.size;
    // shared: an attribute also used by another live geometry (max = how many live users the geometry itself accounts for)
    // Three frees every listed buffer on dispose. Keep buffers shared by other chunks attached to
    // those chunks. Temporarily expose only private buffers to Three, then restore the CPU description
    // for re-entry. Otherwise a single shared index pins the whole district, including its private VAO.
    const release = (geo: THREE.BufferGeometry, own: number) => {
      const index = geo.index, attrs = geo.attributes;
      let privateAttrs: typeof attrs | undefined;
      for (const k in attrs) {
        if ((liveAttr.get(buffer(attrs[k])) ?? 0) <= own) continue;
        privateAttrs ??= { ...attrs };
        delete privateAttrs[k];
      }
      try {
        if (index && (liveAttr.get(index) ?? 0) > own) geo.index = null;
        if (privateAttrs) geo.attributes = privateAttrs;
        geo.dispose();
      } finally {
        geo.index = index;
        geo.attributes = attrs;
      }
    };
    let swept = 0, evicted = 0, orphans = 0, hidden = 0;
    for (const geo of gpuGeos) {
      if (vis.has(geo)) { this.orphanSince.delete(geo); continue; }
      const isLive = live.has(geo);
      if (isLive) hidden++; else orphans++;
      if (isLive && !GPU_EVICT) continue;
      const since = this.orphanSince.get(geo);
      if (since === undefined && !force) { this.orphanSince.set(geo, t0); continue; }
      // orphan (in no drawn tree): garbage after GEO_GRACE. live but hidden (culled district, streamed-in feature far away):
      // Phones retain off-camera buffers for five sweep intervals. Keep the longer grace for textures and desktop.
      if (!force && t0 - since! < (isLive ? (IS_MOBILE ? 5 * SWEEP_EVERY : EVICT_GRACE) : GEO_GRACE)) continue;
      this.orphanSince.delete(geo);
      if (!isLive) { const k = (geo.type || 'BufferGeometry') + (geo.name ? ':' + geo.name.replace(/[:@#].*$/, '').slice(0, 24) : ''); this.gpu.kinds[k] = (this.gpu.kinds[k] ?? 0) + 1; }
      try { release(geo, isLive ? 1 : 0); if (isLive) { evicted++; evictedGeos.add(geo); } else swept++; } catch { /* ignore */ }
    }
    for (const g of this.orphanSince.keys()) if (!gpuGeos.has(g)) this.orphanSince.delete(g);
    const ms = performance.now() - t0;
    this.gpu.sweeps++; this.gpu.swept += swept; this.gpu.evicted += evicted; this.gpu.reuploads = reuploads;
    this.gpu.sweepMs = +ms.toFixed(2); this.gpu.maxSweepMs = Math.max(this.gpu.maxSweepMs, +ms.toFixed(2));
    this.gpu.live = live.size; this.gpu.visible = vis.size; this.gpu.orphans = orphans - swept; this.gpu.hidden = hidden - evicted;
    return swept + evicted;
  }

  /** tests: unload every streamed feature (returns how many) */
  unloadAll(why = 'all'): number { let n = 0; for (const k of [...this.loaded.keys()]) if (this.unload(k, why)) n++; return n; }

  private gpuBase = new WeakSet<object>();
  /** tests: remember the geometries uploaded right now (gpuOwners() then reports only newer ones) */
  gpuMark() { for (const g of gpuGeos) this.gpuBase.add(g); return gpuGeos.size; }
  /** tests: geometries uploaded since gpuMark(), tallied by their top-level scene object (name or type) */
  gpuOwners(top = 25) {
    const owner = new Map<unknown, string>();
    for (const root of drawnRoots) {
      for (const c of root.children ?? []) {
        const label = (c.name || c.type).replace(/[0-9#@:].*$/, '').slice(0, 32) || c.type;
        try { c.traverse((o: any) => { if (o.geometry && !owner.has(o.geometry)) owner.set(o.geometry, label); }); } catch { /* ignore */ }
      }
    }
    const t: Record<string, number> = {}; let fresh = 0, orphan = 0;
    for (const g of gpuGeos) { if (this.gpuBase.has(g)) continue; fresh++; const k = owner.get(g) ?? '(not in a drawn scene)'; if (!owner.has(g)) orphan++; t[k] = (t[k] ?? 0) + 1; }
    return { total: gpuGeos.size, fresh, orphan, byOwner: Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, top) };
  }

  /** uploaded geometries right now (should equal renderer.info.memory.geometries) */
  gpuCount() { return gpuGeos.size; }

  /** ?leakcheck: unloaded features still reachable (call after a GC); sys = the system object, roots = its scene roots alive */
  ghostsAlive() {
    const out: Record<string, { n: number; sys: number; roots: number }> = {};
    for (const gh of this.ghosts) {
      const sys = gh.sys?.deref() ? 1 : 0, roots = gh.roots.filter((w) => w.deref()).length;
      if (!sys && !roots) continue;
      const o = (out[gh.name] ??= { n: 0, sys: 0, roots: 0 }); o.n++; o.sys += sys; o.roots += roots;
    }
    return { unloads: this.ghosts.length, alive: out };
  }

  /** census only: drop transient scene lists that briefly keep removed objects (Lod prims rescan ~2 s, SceneDiet observation map) */
  censusFlush() {
    const g = this.game as any;
    for (const s of g.systems) if (Array.isArray(s?.prims) && 'primScan' in s) { s.prims.length = 0; s.primScan = 0; }
    if (g.gfx?.diet && 'obs' in g.gfx.diet) g.gfx.diet.obs = null;
    return true;
  }

  /** construct and keep (census heap measure); unload with unload(name) */
  censusKeep(name: string): true | string { const f = this.factories.get(name); if (!f) return 'not imported'; try { this.construct(name, f); return true; } catch (e) { return String((e as Error)?.message ?? e).slice(0, 160); } }

  private measure(rec: Rec) {
    const kids = new Set<O3>(); for (const [, c] of rec.objs) kids.add(c);
    const box = new THREE.Box3(), tmp = new THREE.Box3();
    let renderables = 0, tris = 0, lights = 0;
    for (const [par, c] of rec.objs) {
      if (kids.has(par)) continue;
      c.updateWorldMatrix(true, true);
      c.traverse((o: any) => {
        if (o.isLight) lights++;
        if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
        renderables++;
        const geo = o.geometry; if (!geo) return;
        const n = (geo.index ? geo.index.count : geo.attributes?.position?.count ?? 0) / 3;
        tris += n * (o.isInstancedMesh ? o.count : 1);
        if (!geo.boundingBox) try { geo.computeBoundingBox(); } catch { return; }
        if (!geo.boundingBox || geo.boundingBox.isEmpty()) return;
        if (o.isInstancedMesh) { try { o.computeBoundingBox?.(); if (o.boundingBox && !o.boundingBox.isEmpty()) { tmp.copy(o.boundingBox).applyMatrix4(o.matrixWorld); box.union(tmp); } } catch { /* ignore */ } return; }
        tmp.copy(geo.boundingBox).applyMatrix4(o.matrixWorld); box.union(tmp);
      });
    }
    const ok = !box.isEmpty() && Number.isFinite(box.min.x) && Number.isFinite(box.max.x);
    return { renderables, tris: Math.round(tris), lights, box: ok ? [+box.min.x.toFixed(1), +box.min.z.toFixed(1), +box.max.x.toFixed(1), +box.max.z.toFixed(1)] : null, nodes: rec.nodes.length };
  }

  debug() {
    return { active: this.active, census: this.census, budget: MAX_ALIVE, built: this.built.size, parked: [...this.loaded.values()].filter((r) => r.parked).length, registry: Object.keys(this.registry()).length, censusFeatures: Object.keys(CENSUS.features).length, streamable: this.names().filter((n) => this.allowed(n)).length, frameCalls: this.frameCalls, gpuGeos: gpuGeos.size, gpu: { ...this.gpu, kinds: Object.entries(this.gpu.kinds).sort((a, b) => b[1] - a[1]).slice(0, 12) }, loaded: [...this.loaded.keys()], held: [...this.loaded].filter(([, r]) => engaged(r.sys)).map(([n]) => n), pending: this.pending, quarantine: Object.fromEntries(this.quarantine), ...this.stats };
  }
}

function disposeObj(o: any, seen: Set<unknown>) {
  if (o.isInstancedMesh) { try { o.dispose?.(); } catch { /* ignore */ } }
  const geo = o.geometry;
  // never dispose a geometry the scene still uses, nor one sharing an attribute with it (dispose frees every attribute's buffer)
  if (geo && !seen.has(geo) && !(geo.index && seen.has(geo.index)) && !Object.values(geo.attributes ?? {}).some((a) => seen.has(a))) { seen.add(geo); try { geo.dispose(); } catch { /* ignore */ } }
  const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
  for (const m of mats) {
    if (seen.has(m)) continue; seen.add(m);
    for (const k in m) { const v = m[k]; if (v && v.isTexture && !v.userData?.shared && !seen.has(v)) { seen.add(v); try { v.dispose(); } catch { /* ignore */ } } }
    try { m.dispose(); } catch { /* ignore */ }
  }
}

/** install the tracking hooks once (phones only); each records only while a streamed feature constructs or updates */
function hookOnce(game: Game) {
  if (hooked) return; hooked = true;
  const P = THREE.Object3D.prototype as any;
  const add = P.add;
  P.add = function (this: O3, ...objs: O3[]) { if (cur) for (const o of objs) if (o && o !== this) cur.objs.push([this, o]); return add.apply(this, objs); };
  const w = (game as any).world;
  for (const k of ['createRigidBody', 'createCollider']) {
    const f = w[k];
    if (typeof f !== 'function') continue;
    w[k] = function (...a: unknown[]) { const r = f.apply(this, a); if (cur) (k === 'createRigidBody' ? cur.bodies : cur.colliders).push(r); return r; };
  }
  const N = Node.prototype as any;
  for (const k of ['appendChild', 'insertBefore']) {
    const f = N[k];
    N[k] = function (this: Node, n: Node, ...rest: unknown[]) { if (cur && n) cur.nodes.push([this, n]); return f.call(this, n, ...rest); };
  }
  const E = Element.prototype as any;
  for (const k of ['append', 'prepend']) {
    const f = E[k];
    E[k] = function (this: Element, ...ns: unknown[]) { if (cur) for (const n of ns) if (n instanceof Node) cur.nodes.push([this, n]); return f.apply(this, ns); };
  }
  const T = EventTarget.prototype as any;
  const ael = T.addEventListener;
  T.addEventListener = function (this: EventTarget, type: string, fn: EventListenerOrEventListenerObject, o?: unknown) {
    // only targets that outlive the feature matter (window / document / body / shared elements); recording all is fine
    if (cur && fn) cur.listeners.push([this, type, fn, o]);
    return ael.call(this, type, fn, o);
  };
  const st = window.setTimeout, si = window.setInterval;
  (window as any).setTimeout = function (...a: any[]) { const id = (st as any).apply(window, a); if (cur) cur.timers.push(id); return id; };
  (window as any).setInterval = function (...a: any[]) { const id = (si as any).apply(window, a); if (cur) cur.intervals.push(id); return id; };
  const gg = game as any, sv = gg.spawnVehicle;
  if (typeof sv === 'function') gg.spawnVehicle = function (...a: unknown[]) { const v = sv.apply(this, a); if (cur) cur.vehicles.push(v); return v; };
  const bus = game.bus as any, on = bus.on;
  bus.on = function (type: string, fn: unknown) { if (cur) cur.bus.push([type, fn]); return on.call(this, type, fn); };
}
