import type * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { IS_MOBILE } from '../core/Tier';
import { chunkCull } from './ChunkCull';

/**
 * Shadow caster list (perf). three's WebGLShadowMap walks the WHOLE visible scene graph once per cascade looking for
 * castShadow objects (~110k nodes, ~4 walks a frame: 3+ ms of "r.traverse.shadow" on the stream) although only a few
 * hundred objects cast at all. This hands the shadow walk a stand-in root whose children are the casters' parents
 * (topmost ones only; see collect()), collected by a time-sliced scene walk (one full pass every ~10 frames). three still recurses into each
 * caster's own subtree, and still does every per-object test itself (visible, layers, castShadow, frustum), so what
 * gets drawn is identical; the stand-in only skips subtrees that contain no caster.
 * Visibility of the casters' ANCESTORS (which the stock walk honours by not descending) is checked here, per cascade,
 * when three reads the stand-in's children - i.e. after the cascade hooks (ChunkCull / SceneDiet / CharCull) have set
 * their per-cascade `visible` flags.
 * Hidden top-level groups are skipped by the walk and visited the moment they are shown; new ones at once.
 * Staleness: a mesh that starts casting (castShadow switched on, or added to the scene) under a non-casting parent
 * casts from the next pass (~10 frames). Removed objects are dropped at once (ancestor walk does not reach the scene).
 * StaticCull's shadowBegin (hide every frozen unit without casters: ~3.7 ms of `visible` writes + restores in the rig) is
 * skipped while the list is in use - the list never descends into those units anyway. Its per-cascade culling stays.
 *
 * Flags: ?shadowlist=0 off, ?shadowlist=1 on. Default: on for desktop, MOBILE_ON for the phone tier.
 */
const MOBILE_ON = false; // (ShadowList is not in MOBILE_KEEP: the phone build does not register it at all)
const DESKTOP_ON = true; // rig A/B 2026-12-20: shadow render 6.5-7.3 -> 4.1-4.8 ms/frame, same draws (tools/qa/examples/shadowlist-ab.mjs)
// a full pass takes ~10 frames whatever the scene size (12-21: the feature streaming cut the scene from ~110k to ~23k nodes and
// a fixed 12000 a frame then re-walked everything every 2nd frame: 1.2 ms for nothing)
const NODE_MIN = 1500, NODE_MAX = 12000, PASS_FRAMES = 12;
// hidden top-level groups (most features are far away and hidden) cannot cast: not walked until they are shown, then at once. `?slhidden=0` = walk them too
const SKIP_HIDDEN = !(typeof location !== 'undefined' && /[?&]slhidden=0/.test(location.search));
const AT_ONCE = 3000; // nodes a frame for groups that are new or were just shown
const BIG = 64; // a caster's parent with more nodes than this is not walked whole: only its casters are

export const shadowList = { enabled: false, casters: 0, top: 0, walks: 0, kept: 0, passes: 0, sliceMs: 0, skipHidden: SKIP_HIDDEN, avgMs: 0 };
(globalThis as any).__shadowList = shadowList;

type O = THREE.Object3D & { __slS?: number; __slV?: boolean };

export class ShadowList implements System {
  private scene: THREE.Scene;
  private tops: O[] = [];
  /** per top-level scene child: its topmost casters (from the last time the slice walker visited it) */
  private perTop = new Map<THREE.Object3D, O[]>();
  /** hidden when the walker came by: walk it as soon as it is shown */
  private stale = new WeakSet<THREE.Object3D>();
  private cursor = 0;
  private using = false;
  private stamp = 1;
  private root: any;
  private failed = false;

  constructor(private game: Game) {
    const q = (() => { try { return new URLSearchParams(location.search).get('shadowlist'); } catch { return null; } })();
    shadowList.enabled = q === '1' || (q !== '0' && DESKTOP_ON && (!IS_MOBILE || MOBILE_ON));
    const gfx = game.gfx as any;
    this.scene = gfx.scene;
    const self = this;
    // stand-in root: three tests visible + layers on it, then walks `children`
    this.root = {
      // the scene's own flag: ChunkCull sets scene.visible = false for a cascade that keeps last frame's map (skipAll)
      get visible() { return self.scene.visible; },
      isMesh: false, isLine: false, isPoints: false,
      layers: { test: () => false },
      traverse: (cb: (o: THREE.Object3D) => void) => self.scene.traverse(cb), // three walks the scene only when the shadow type changes
      get children() { return self.childrenNow(); },
    };
    const sm = gfx.renderer?.shadowMap;
    if (!sm || typeof sm.render !== 'function') { this.failed = true; return; }
    const inner = sm.render;
    sm.render = function (this: unknown, lights: unknown, scene: THREE.Scene, camera: unknown) {
      if (shadowList.enabled && !self.failed && scene === self.scene && self.tops.length) {
        self.using = true;
        try { return inner.call(this, lights, self.root, camera); }
        catch (e) { self.failed = true; console.warn('[ShadowList] off after error', e); self.using = false; return inner.call(this, lights, scene, camera); }
        finally { self.using = false; }
      }
      return inner.call(this, lights, scene, camera);
    };
    // StaticCull.shadowBegin: while the list is used, only give back the main-pass hiding (chunkCull.enabled off for it)
    const cull = gfx.diet?.cull;
    if (cull && typeof cull.shadowBegin === 'function') {
      const ob = cull.shadowBegin;
      cull.shadowBegin = function (this: unknown, ...a: unknown[]) {
        if (!self.using) return ob.apply(this, a);
        const e = chunkCull.enabled; chunkCull.enabled = false;
        try { return ob.apply(this, a); } finally { chunkCull.enabled = e; }
      };
    }
    (game as any).shadowList = this;
    this.refresh();
  }

  /**
   * One top-level subtree -> walk entries: the PARENT of every caster (so siblings that swap castShadow / visibility -
   * character LOD levels, lit/unlit variants - are covered without waiting for the next pass), or the caster itself when
   * its parent is the scene; then reduced to the topmost ones (an entry inside another entry would be drawn twice).
   * Hidden subtrees are included: visibility is decided per cascade.
   */
  private big = new Map<THREE.Object3D, boolean>(); // per slice
  /** more than BIG nodes below o? (three would walk all of them once per cascade for the sake of a few casters) */
  private isBig(o: THREE.Object3D): boolean {
    let b = this.big.get(o);
    if (b === undefined) {
      let n = 0;
      const count = (x: THREE.Object3D) => { for (let i = 0; i < x.children.length && n <= BIG; i++) { n++; count(x.children[i]); } };
      count(o); b = n > BIG; this.big.set(o, b);
    }
    return b;
  }
  private nodes = 0; private passNodes = 0; private budget = NODE_MAX;
  private cand = new Set<O>();
  private collect(top: THREE.Object3D): O[] {
    const cand = this.cand; cand.clear();
    const scene = this.scene;
    const visit = (c: O & { isMesh?: boolean; isLine?: boolean; isPoints?: boolean }) => {
      this.nodes++;
      if (c.castShadow === true && (c.isMesh === true || c.isLine === true || c.isPoints === true)) cand.add((c.parent && c.parent !== scene && !this.isBig(c.parent) ? c.parent : c) as O);
      const ch = c.children;
      for (let i = 0; i < ch.length; i++) visit(ch[i] as O);
    };
    visit(top as O);
    const out: O[] = [];
    for (const e of cand) {
      let p = e.parent as O | null, nested = false;
      while (p && p !== scene) { if (cand.has(p)) { nested = true; break; } p = p.parent as O | null; }
      if (!nested) out.push(e);
    }
    return out;
  }

  /** Time-sliced walk: visit top-level children from the cursor until `budget` nodes, then re-flatten the list. */
  private slice(budget: number) {
    const t0 = performance.now();
    const ch = this.scene.children;
    this.nodes = 0; this.big.clear();
    let visited = 0;
    while (this.nodes < budget && visited < ch.length) {
      if (this.cursor >= ch.length) {
        this.cursor = 0; shadowList.passes++;
        this.budget = Math.min(NODE_MAX, Math.max(NODE_MIN, Math.ceil(this.passNodes / PASS_FRAMES))); this.passNodes = 0;
      }
      const c = ch[this.cursor++], n0 = this.nodes;
      if (shadowList.skipHidden && c.visible === false) { this.stale.add(c); visited++; continue; }
      this.stale.delete(c);
      this.perTop.set(c, this.collect(c));
      this.passNodes += this.nodes - n0;
      visited++;
    }
    // flatten in scene order; children no longer in the scene drop out
    const tops: O[] = [];
    let n = 0; const n1 = this.nodes;
    for (let i = 0; i < ch.length; i++) {
      const c = ch[i]; let l = this.perTop.get(c);
      if (shadowList.skipHidden && c.visible !== false && (!l || this.stale.has(c)) && this.nodes - n1 < AT_ONCE) { l = this.collect(c); this.perTop.set(c, l); this.stale.delete(c); }
      if (l) { for (let k = 0; k < l.length; k++) tops.push(l[k]); n += l.length; } }
    if (this.perTop.size > ch.length * 2 + 64) { const keep = new Set(ch); for (const k of [...this.perTop.keys()]) if (!keep.has(k)) this.perTop.delete(k); }
    this.tops = tops;
    shadowList.top = n;
    const ms = performance.now() - t0; shadowList.sliceMs = +ms.toFixed(2); shadowList.avgMs += (ms - shadowList.avgMs) * 0.02;
  }

  /** full pass (construction / tests) */
  refresh() { this.cursor = 0; this.slice(Infinity); }

  /** Called by three once per cascade walk: the topmost casters whose ancestors are all visible right now. */
  private out: O[] = [];
  private childrenNow(): O[] {
    const out = this.out; out.length = 0;
    const s = ++this.stamp, scene = this.scene;
    const tops = this.tops;
    for (let i = 0; i < tops.length; i++) {
      const c = tops[i];
      if (c.visible === false) continue; // three would skip it anyway
      // ancestor visibility, memoised per walk on each ancestor
      let p = c.parent as O | null, ok = true;
      const chain: O[] = [];
      while (p && p !== scene) {
        if (p.__slS === s) { ok = p.__slV === true; break; }
        chain.push(p);
        if (p.visible === false) { ok = false; break; }
        p = p.parent as O | null;
      }
      if (!p) ok = false; // detached from the scene
      for (let k = 0; k < chain.length; k++) { const a = chain[k]; a.__slS = s; a.__slV = ok; }
      // a chain that ended on a hidden node: the nodes below it are hidden, the hidden one itself too (already false)
      if (ok) out.push(c);
    }
    shadowList.walks++; shadowList.kept = out.length;
    return out;
  }

  update(dt: number) {
    if (!shadowList.enabled || this.failed) return;
    try { this.slice(this.budget); } catch (e) { this.failed = true; console.warn('[ShadowList] slice failed', e); }
  }

  debug() { return { active: shadowList.enabled && !this.failed, visible: false, ...shadowList }; }
}
