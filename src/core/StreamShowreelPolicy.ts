import { isScenery, laneBlocked, REBUILT_MAX_M, rebuiltIn, type InLane } from './StreamScenery';
import * as THREE from 'three';
import type { Game, System } from './Game';
import { TIER } from './Tier';
import { CENSUS } from './featureCensus';
import { AppOwners } from './UnloadSweep';

/**
 * STREAM SHOWREEL POLICY (the live stream: `?auto`, full tier). The stream used to construct every one of the ~800
 * model-built features at boot (JS heap ~5 GB, 16-29 fps). Now:
 *  - Game.addSystem asks streamDefer(name, make) first. A feature the census (src/core/featureCensus.ts) knows as
 *    `anchored` (it lives at one place, anchor [x, z, r]) is NOT constructed at boot; its factory is kept here.
 *    Everything else is built at boot as before: core systems, global / wide features, and every feature the census
 *    has not measured yet (the model's newest work, so the showreel can always show it).
 *  - This system loads deferred features near what the stream shows: the camera (pad grows with its height for
 *    aerial shots), the player / autopilot car, the showreel's current spotlight and the next queued ones. One feature
 *    at a time (~0.7 s apart), preferably while the showreel's fade is up (a cut) or when the feature is off-screen;
 *    a burst is allowed while the boot fade is black. Construction and teardown go through FeatureStreamer.construct /
 *    unload (its tracked, generic teardown), so the policy itself never touches scene objects.
 *  - A loaded feature that has been far from every point of interest for FAR_S seconds is unloaded, unless it is busy
 *    (busy() true, a mission running) or not census-clean (those stay until the next reload).
 *  - `?showreel=0` (or `?streampolicy=0`) restores build-everything. Off on phones (they have their own streamer).
 */
const Q = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(); } })();
export const STREAM_POLICY = Q.has('auto') && TIER === 'full' && Q.get('showreel') !== '0' && Q.get('streampolicy') !== '0' && !Q.has('census');

/** never deferred (other systems use them right after boot or the stream overlay needs them) */
const KEEP = new Set<string>(['FeatureStreamer', 'StreamShowreelPolicy', 'Showreel', 'Autopilot', 'LightBudget', 'FeatureCull', 'CharCull']);

interface Def { name: string; make: () => System; a: [number, number, number]; clean: boolean; idx: number; ms: number }
const deferred = new Map<string, Def>();
let seq = 0;

/** Game.addSystem seam: true = keep the factory for later (do not construct now). */
export function streamDefer(name: string, make: () => System): boolean {
  if (!STREAM_POLICY || KEEP.has(name)) return false;
  const c = CENSUS.features[name];
  if (!c || c.c !== 'anchored' || !c.a) return false;
  deferred.set(name, { name, make, a: c.a, clean: !!c.clean, idx: seq++, ms: c.ms ?? 0 });
  return true;
}

// CAM_PAD ~ FeatureCull's NEAR (320 m): a feature inside it would be drawn today; past radius + CAM_PAD + UNLOAD_EXTRA
// (~ FeatureCull's FAR) it is hidden anyway, so streaming it out changes nothing on screen
// live 12-21: at 80 with FAR_S 20 the showreel's moves swapped ~10 features / min (each swap = a teardown + a construct hitch,
// and the heap crept): bigger cap, longer grace, swaps only for features well inside range, 2 min re-load cooldown
const LOAD_GAP = 0.7, FAR_S = 40, CAM_PAD = 280, PLAYER_PAD = 120, SPOT_PAD = 150, UNLOAD_EXTRA = 100, VISIBLE_WAIT = 4;
const SWAP_GAP = -120, COOLDOWN = 120;
/** THINNING (`?acts=N`, default 3, `?acts=0` = off): downtown 170-210 activities stand within 100 m of one spot. Per page life a random subset is picked with at most N within
 *  THIN_R m of each other; the rest is not built at all, unless the showreel films it or its on-air test asks (want()). The choice never depends on the camera, so
 *  nothing pops, and there is no invisible collider. Scenery (StreamScenery.ts) and places (radius above PLACE_R) are always in. (Radius 140 is the usual value of an activity, it says nothing.) */
const ACTS = Math.max(0, Math.floor(Number(Q.get('acts') ?? 3)) || 0), THIN_R = 100, PLACE_R = 250;
/** a third fewer candidates when thinned: 70 reach as far as 110 did, more would only fill up with things further away */
const MAX_LOADED = ACTS ? 70 : 110, FIRST_N = 4;
/** the rebuilt and new places come first, newest first, at most FIRST_N in a neighbourhood (beside the N others: with one common limit the others never got a turn);
 *  an activity with props in a driving lane is left out until it is repaired (4 m or more; a rebuilt one from 20 m on). Both are read from docs/ (the dev server serves them; not there = no preference, nobody left out) */
let rebuilt: Set<string> | null = null, inLane = new Set<string>(), inLaneFar = new Set<string>(), asked = 0;
async function askDocs() {
  if (asked) return; asked = performance.now();
  const get = (u: string) => fetch(u, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const [log, lanes] = await Promise.all([get('/docs/BACKLOG.md'), get('/docs/in-lane.json')]);
  try { if (lanes) { const d = JSON.parse(lanes) as InLane; inLane = laneBlocked(d, log); inLaneFar = laneBlocked(d, log, REBUILT_MAX_M); } } catch { /* nobody left out */ }
  rebuilt = rebuiltIn(log);
}
/** page life in which each activity was last built, kept over reloads: the ones that waited longest get the free places, so that all of them get on air over a day */
const SEEN_KEY = 'hb-acts-seen', NEWEST = 4;
const seen: { life: number; at: Record<string, number>; dirty: boolean } = { life: 1, at: {}, dirty: false };
function readSeen() {
  try { const j = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null'); if (j && Number.isFinite(j.life) && j.at && typeof j.at === 'object') { seen.life = j.life + 1; seen.at = j.at; } } catch { /* starts empty */ }
  seen.dirty = true;
}
function saveSeen() { if (!seen.dirty) return; seen.dirty = false; try { localStorage.setItem(SEEN_KEY, JSON.stringify({ life: seen.life, at: seen.at })); } catch { /* random choice then */ } }
export function thin<T extends { name: string; a: [number, number, number]  }>(all: T[], n: number, first: Set<string> = new Set(), rnd: () => number = Math.random, last: Record<string, number> = {}, lane: Set<string> = inLane, laneFar: Set<string> = inLaneFar): Set<string> {
  const out = new Set<string>(), xs: number[] = [], zs: number[] = [], fs: boolean[] = [];
  // the NEWEST few, then the other rebuilt ones, then the rest; within a group the longest absent first, by chance among equals
  const rank = new Map([...first].slice(0, NEWEST).map((n, i) => [n, i] as [string, number]));
  const order = all.map((d) => ({ d, k: rank.has(d.name) ? rank.get(d.name)! - 1e9 : (first.has(d.name) ? -1e6 : 0) + (last[d.name] ?? 0) + rnd() })).sort((p, q) => p.k - q.k);
  for (const { d } of order) {
    const isFirst = first.has(d.name), lim = isFirst ? FIRST_N : n;
    if (d.a[2] > PLACE_R || isScenery(d.name)) { out.add(d.name); continue; }
    if ((isFirst ? laneFar : lane).has(d.name)) continue;
    let c = 0; for (let i = 0; i < xs.length && c < lim; i++) if (fs[i] === isFirst && (xs[i] - d.a[0]) ** 2 + (zs[i] - d.a[1]) ** 2 < THIN_R * THIN_R) c++;
    if (c < lim) { out.add(d.name); xs.push(d.a[0]); zs.push(d.a[1]); fs.push(isFirst); }
  }
  return out;
}
/** game property -> class name where they differ (want() is asked with the property) */
const PROP: Record<string, string> = {
  commuters: 'CommuterCrowds', bayTalkNewsroom: 'BayTalkNewsroomShift', tidalGate: 'TidalGateSmuggle', convoy: 'ConvoyEscort', customsInspector: 'CustomsHouseInspector', jetSki: 'JetSkiRental',
  nightScooters: 'NightScooterShare', paperPlaneGustPost: 'PaperPlanePost', tows: 'TowFleet', incidentChaser: 'TrafficIncidentChaser', basketball: 'BasketballCourts', football: 'FootballPitch',
  inflatable: 'InflatableCourse', kites: 'KiteFestival', moto: 'MotoCompound', antennaCrew: 'RooftopAntenna', skydive: 'SkyDiveTower',
};
/** the life of the streets, wherever its centre was measured, and the structures that span whole streets */
const ALWAYS = new Set(['Monorail', 'CableCars', 'StreetLife', 'WeatherLife', 'WindowLife', 'HeroPeds', 'Corvids', 'Witnesses', 'Birds', 'AirTraffic']);
/** thinned: a loaded feature makes room only for one that is this much closer (m), and never in plain view */
const SWAP_MARGIN = 60;
const BOOT_BURST = 6; // loads per tick while the boot fade is black

export class StreamShowreelPolicy implements System {
  private loaded = new Map<string, { at: number; farT: number }>();
  private failed = new Set<string>();
  private dropped = new Map<string, number>(); // name -> game.time it was unloaded
  private t = 0; private gap = 0; private waitVis = 0;
  private stats = { deferred: 0, loads: 0, unloads: 0, fails: 0, maxMs: 0, lastMs: 0, burst: 0 };
  private pts: [number, number, number][] = [];
  /** thinning: the features this page life shows by itself (null = all) */
  private picked: Set<string> | null = null; private savedAt = 0;
  /** the show is (or will be next) at a place whose own feature is not built, or that names none: the three unpicked features nearest to it are built after all */
  private atSpot = new Set<string>();
  private findAtSpot() {
    this.atSpot.clear(); const g = this.game as any, sr = g.showreel; if (!sr || !this.picked) return;
    for (const s of [sr.cur, Array.isArray(sr.spotQ) ? sr.spotQ[0] : null]) {
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.z) || (s.sys && (g[s.sys] || g.named?.get?.(s.sys)))) continue;
      const lk = Array.isArray(s.look) && Number.isFinite(s.look[0]) && Number.isFinite(s.look[2]) ? s.look : null, l: [number, string][] = [];
      for (const d of deferred.values()) { if (this.picked.has(d.name)) continue; const e = Math.min(Math.hypot(d.a[0] - s.x, d.a[1] - s.z), lk ? Math.hypot(d.a[0] - lk[0], d.a[1] - lk[2]) : 1e9); if (e < 40) l.push([e, d.name]); }
      l.sort((a, b) => a[0] - b[0]); for (const [, n] of l.slice(0, 3)) this.atSpot.add(n);
    }
  }
  private fr = new THREE.Frustum(); private pm = new THREE.Matrix4(); private sph = new THREE.Sphere();

  private apps: AppOwners;

  constructor(private game: Game) {
    this.apps = new AppOwners(game);
    (game as any).streamPolicy = this;
    this.stats.deferred = deferred.size;
  }

  private streamer(): any { return (this.game as any).featureStreamer; }

  /** points of interest: [x, z, pad] */
  private points() {
    const g = this.game as any, P = this.pts; P.length = 0;
    const cam = g.gfx?.camera?.position;
    if (cam) P.push([cam.x, cam.z, CAM_PAD + THREE.MathUtils.clamp(cam.y - 20, 0, 400) * 0.8]);
    const p = g.player?.position;
    if (p) P.push([p.x, p.z, PLAYER_PAD]);
    const sr = g.showreel as any;
    if (sr) {
      const spots = [sr.cur, ...(Array.isArray(sr.spotQ) ? sr.spotQ.slice(0, 1) : [])]; // this shot + the next (prefetch)
      for (const s of spots) if (s && Number.isFinite(s.x) && Number.isFinite(s.z)) P.push([s.x, s.z, SPOT_PAD]);
    }
  }

  /** how far outside its load range a feature is (<= 0: in range) */
  private gapOf(a: [number, number, number], extra = 0): number {
    let best = Infinity;
    for (const [x, z, pad] of this.pts) { const d = Math.hypot(a[0] - x, a[1] - z) - a[2] - pad - extra; if (d < best) best = d; }
    return best;
  }

  /** who gets the MAX_LOADED places when thinned (smaller = first): metres to the point shown, the radius counts for 100 m at most (by "distance minus radius" everything wide went first and
   *  the billboard round the corner got no place); rooms 60 m further back, nobody sees them from the street. Unthinned: as it always was. */
  private rank(d: Def): number {
    if (!ACTS) return this.gapOf(d.a);
    if (ALWAYS.has(d.name)) return -200;
    const a = d.a; let best = Infinity;
    for (let i = 0; i < this.pts.length; i++) { const [x, z, pad] = this.pts[i], m = Math.hypot(a[0] - x, a[1] - z); if (m - a[2] - pad > 0) continue; const k = m - Math.min(a[2], 100) + (i ? 40 : 0); if (k < best) best = k; }
    return d.name.startsWith('Room') ? best + 60 : best;
  }

  private inCut(): boolean {
    const f = (this.game as any).showreel?.fade as HTMLElement | undefined;
    return !!(this.game as any).showreel?.still?.up || (!!f && +(f.style.opacity || 0) > 0.5);
  }

  private onScreen(a: [number, number, number]): boolean {
    const cam = this.game.gfx.camera;
    this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.fr.setFromProjectionMatrix(this.pm);
    this.sph.center.set(a[0], 0, a[1]); this.sph.radius = a[2] + 20;
    return this.fr.intersectsSphere(this.sph);
  }

  private busy(name: string): boolean {
    const g = this.game as any;
    if (g.missions?.run) return true;
    const s = g.named?.get?.(name) as any;
    try { if (typeof s?.busy === 'function') return !!s.busy(); } catch { /* */ }
    return false;
  }

  /** the streamer's unload (teardown + cache sweep) and the feature's phone apps */
  private unload(n: string, why: string): boolean {
    if (!this.streamer().unload(n, why)) return false;
    this.apps.unloaded(n);
    return true;
  }

  private load(d: Def): boolean {
    const fs = this.streamer();
    if (!fs?.construct) return false;
    const t0 = performance.now();
    try { this.apps.building(d.name, () => fs.construct(d.name, () => d.make())); }
    catch (e) {
      this.failed.add(d.name); this.stats.fails++;
      const m = `system ${d.name} failed to start (streamed): ${(e as Error)?.message ?? e} ${String((e as Error)?.stack ?? '').split('\n')[1] ?? ''}`;
      console.error(m); (this.game as any).errors?.push(m);
      return false;
    }
    const ms = performance.now() - t0;
    this.stats.loads++; this.stats.lastMs = +ms.toFixed(1); this.stats.maxMs = Math.max(this.stats.maxMs, this.stats.lastMs);
    // one update at once: a feature that is put to sleep before its first one (SnoozeTable) would stay as its constructor left it (OceanLiner: 130 m of ship at 0,0)
    try { fs.loaded?.get?.(d.name)?.sys?.update?.(1 / 60); } catch { /* the streamer's wrapper reports it */ }
    if (ACTS) { seen.at[d.name] = seen.life; seen.dirty = true; }
    this.loaded.set(d.name, { at: this.game.time, farT: 0 });
    return true;
  }

  update(dt: number) {
    if (!STREAM_POLICY || !deferred.size) return;
    this.gap -= dt;
    if ((this.t += dt) < 0.25) return;
    const step = this.t; this.t = 0;
    const fs = this.streamer(); if (!fs) return;
    if (ACTS && !this.picked) { void askDocs(); if (!rebuilt && performance.now() - asked < 4000) return; readSeen(); this.picked = thin([...deferred.values()], ACTS, rebuilt ?? undefined, Math.random, seen.at); }
    if (ACTS && this.game.time - this.savedAt > 30) { this.savedAt = this.game.time; saveSeen(); }
    this.points();
    const cut = this.inCut();
    // ---- unload what the stream has left behind
    for (const [n, r] of this.loaded) {
      const d = deferred.get(n)!;
      if (!fs.loaded?.has?.(n)) { this.loaded.delete(n); continue; } // quarantined / unloaded by the streamer itself
      if (this.gapOf(d.a, UNLOAD_EXTRA) <= 0) { r.farT = 0; continue; }
      r.farT += step;
      if (r.farT < FAR_S || !d.clean || this.busy(n)) continue;
      // the streamer's teardown walks the whole scene once (~tens of ms): prefer a cut, one unload per tick
      if (!cut && r.farT < FAR_S * 3) continue;
      if (this.unload(n, 'stream-far')) { this.loaded.delete(n); this.dropped.set(n, this.game.time); this.stats.unloads++; }
      break;
    }
    // ---- load: nearest missing feature in range
    if (this.gap > 0) return;
    if (this.picked) this.findAtSpot();
    const burst = cut && this.game.time < 30 ? BOOT_BURST : 1;
    for (let k = 0; k < burst; k++) {
      let best: Def | null = null, bk = 0;
      for (const d of deferred.values()) {
        if (this.loaded.has(d.name) || this.failed.has(d.name) || fs.loaded?.has?.(d.name)) continue;
        if (this.picked && !this.picked.has(d.name) && !this.atSpot.has(d.name)) continue;
        const gp = this.gapOf(d.a);
        if (gp > 0) continue;
        const dt0 = this.dropped.get(d.name);
        if (dt0 !== undefined && this.game.time - dt0 < COOLDOWN && gp > SWAP_GAP) continue; // just dropped: not again unless close
        const k = ACTS ? this.rank(d) : gp;
        if (!best || k < bk) { best = d; bk = k; }
      }
      if (!best) { this.waitVis = 0; return; }
      if (this.loaded.size >= MAX_LOADED) {
        // full: drop the farthest clean idle one first
        let worst: string | null = null, wk = -Infinity;
        for (const [n] of this.loaded) { const d = deferred.get(n)!; if (!d.clean || this.busy(n)) continue; const g2 = this.rank(d); if (g2 > wk && !(ACTS && !cut && g2 < 250 && this.onScreen(d.a))) { wk = g2; worst = n; } }
        if ((ACTS ? bk + SWAP_MARGIN > wk : bk > SWAP_GAP) || !worst || wk <= bk || !this.unload(worst, 'stream-budget')) return;
        this.loaded.delete(worst); this.dropped.set(worst, this.game.time); this.stats.unloads++;
      }
      // a feature popping in on screen is a visible hitch: wait for a cut or for it to leave the view (at most VISIBLE_WAIT s)
      // heavy constructors (census ms on the rig; ~4x less on the stream PC) wait longer for a cut
      if (!cut && this.onScreen(best.a) && (this.waitVis += step) < (best.ms > 25 ? VISIBLE_WAIT * 3 : VISIBLE_WAIT)) return;
      this.waitVis = 0;
      this.load(best);
      if (burst > 1) this.stats.burst++;
    }
    this.gap = LOAD_GAP;
  }

  /** on-air test: unload this feature, because its test run cannot be ended (it is built fresh when needed). false = not ours, not clean, or refused */
  drop(sys: unknown): boolean {
    for (const [n] of this.loaded) {
      if ((this.game as any).named?.get?.(n) !== sys) continue;
      if (!deferred.get(n)?.clean || !this.unload(n, 'test-over')) return false;
      this.loaded.delete(n); this.dropped.set(n, this.game.time); this.stats.unloads++;
      return true;
    }
    return false;
  }

  /** on-air test: build the deferred feature with this property / system name now. false = nothing by that name is waiting */
  want(sys: string): boolean {
    const l = (PROP[sys] ?? sys).toLowerCase();
    for (const d of deferred.values()) if (d.name.toLowerCase() === l && !this.loaded.has(d.name) && !this.failed.has(d.name) && !this.streamer()?.loaded?.has?.(d.name)) return this.load(d);
    return false;
  }

  debug() {
    return { active: STREAM_POLICY, ...this.stats, acts: ACTS, life: seen.life, seen: Object.keys(seen.at).length, rebuilt: rebuilt?.size ?? 0, inLane: inLane.size, picked: this.picked?.size ?? deferred.size, waiting: deferred.size - this.loaded.size - this.failed.size, loaded: this.loaded.size, names: [...this.loaded.keys()].slice(0, 40), failed: [...this.failed] };
  }
}
