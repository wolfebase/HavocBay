import { farHide } from './FarHide';
import * as THREE from 'three';
import { StaticCull } from './ChunkCull';
import { StaticBatch } from './StaticBatch';
import { InteriorCull } from './InteriorCull';

/**
 * Scene-graph diet for the CPU side of renderer.render (three walks the whole graph for matrices, then again for the
 * main pass and once per shadow cascade). Everything here works on the live graph generically, with no edits to
 * world/entity code:
 *
 * 1. Static freeze: subtrees whose local transforms (and all their ancestors') held still for an observation window are
 *    "frozen": scene.updateMatrixWorld skips them entirely. The ancestors on the path to a frozen subtree (scene, world
 *    groups) get matrixAutoUpdate=false so they stop forcing a full re-multiply of everything below them every frame.
 *    Safety: a watchdog compares frozen transforms against a snapshot (roots + ancestors every frame, deep nodes
 *    round-robin); anything added into / re-parented out of a frozen subtree thaws it at once (Object3D.add hook).
 *    Opt-out: `userData.dynamic = true`. Bones, skinned meshes, lights and cameras are never frozen.
 * 2. Hidden heavy top-level subtrees (pooled characters / vehicles with visible=false) skip matrix updates; they update
 *    again the moment they are shown. Opt-out: `userData.alwaysMatrix = true`.
 * 3. Pure-transform subtrees (skeleton bone trees, empties - nothing renderable below) are hidden for the duration of
 *    the scene render so the main pass and every shadow cascade stop walking thousands of bones. visible does not
 *    affect matrices or skinning, so this is invisible.
 */
export const sceneDiet = {
  enabled: true,
  /** nodes inside frozen subtrees / frozen roots / static ancestors */
  frozen: 0, roots: 0, ancestors: 0,
  /** thaws since start (watchdog or add hook) */
  thawed: 0,
  /** pure-transform roots hidden during the render / nodes under them */
  pureRoots: 0, pureNodes: 0,
  /** hidden top-level subtrees skipped by updateMatrixWorld in the last frame */
  hiddenSkipped: 0,
  /** rebuilds of the culling units and batches after a freeze or thaw: times, total ms, longest (ms) */
  rebuild: { n: 0, ms: 0, max: 0 },
  /** thaws handled by taking only the thawed nodes out (`?thawinc=0` = always rebuild everything) */
  partial: { on: !(typeof location !== 'undefined' && /[?&]thawinc=0/.test(location.search)), n: 0, ms: 0, max: 0 },
  /** the freeze scan: [in one go every 6th frame, sliced]: scans, ms per scan, longest single frame (ms) */
  scan: [{ n: 0, ms: 0, max: 0 }, { n: 0, ms: 0, max: 0 }] as { n: number; ms: number; max: number; freeze?: number }[],
};
/** `?dietscan=0`: old scan in one go. `?auto&dietscan=ab`: one scan old, one sliced (live comparison) */
const DQ = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
export const dietScan = { sliced: DQ.get('dietscan') !== '0', alternate: DQ.has('auto') && DQ.get('dietscan') === 'ab' };
const BUILD = 2500, ROUND = 6;

type O = THREE.Object3D;
const protoUMW = THREE.Object3D.prototype.updateMatrixWorld;
const VALS = 17;

interface Rec { root: O; nodes: O[]; snap: Float64Array; }

function renderable(o: O): boolean {
  const a = o as any;
  return !!(a.isMesh || a.isLine || a.isPoints || a.isSprite || a.isLight || a.isLOD || a.isCamera);
}
function neverFreeze(o: O): boolean {
  const a = o as any;
  return !!(a.isBone || a.isSkinnedMesh || a.isLight || a.isCamera || o.userData.dynamic || o.matrixWorldAutoUpdate === false);
}
/** snapshot layout per node: TRS (10) or the local matrix (16), slot 16 = mode (0 TRS, 1 matrix) */
function write(o: O, s: Float64Array, i: number, trs = o.matrixAutoUpdate) {
  if (trs) {
    const p = o.position, q = o.quaternion, c = o.scale;
    s[i] = p.x; s[i + 1] = p.y; s[i + 2] = p.z; s[i + 3] = q.x; s[i + 4] = q.y; s[i + 5] = q.z; s[i + 6] = q.w;
    s[i + 7] = c.x; s[i + 8] = c.y; s[i + 9] = c.z; s[i + 16] = 0;
  } else { const e = o.matrix.elements; for (let k = 0; k < 16; k++) s[i + k] = e[k]; s[i + 16] = 1; }
}
/** true when the node's local transform differs from the snapshot at s[i] */
function changed(o: O, s: Float64Array, i: number): boolean {
  if (s[i + 16] === 1) { // manual matrix (also catches code that writes .matrix directly)
    if (o.matrixAutoUpdate) return true; // given back to TRS since: its matrix would never change while it is frozen
    const e = o.matrix.elements;
    for (let k = 0; k < 16; k++) if (e[k] !== s[i + k]) return true;
    return false;
  }
  const p = o.position, q = o.quaternion, c = o.scale;
  return p.x !== s[i] || p.y !== s[i + 1] || p.z !== s[i + 2] || q.x !== s[i + 3] || q.y !== s[i + 4] || q.z !== s[i + 5] ||
    q.w !== s[i + 6] || c.x !== s[i + 7] || c.y !== s[i + 8] || c.z !== s[i + 9];
}

const gatedCache = new WeakMap<THREE.Material, boolean>();
/**
 * Additive ShaderMaterial whose whole output is provably scaled by uNight (lamp pools, light pools, lighthouse beams):
 * `gl_FragColor = vec4(... * uNight, 1.0)` or `float a = ... * uNight; ... gl_FragColor = vec4(... * a, 1.0)` with a
 * assigned once. Anything else (e.g. a searchlight with a day floor) is left alone.
 */
function nightGated(mat: THREE.Material): boolean {
  let r = gatedCache.get(mat);
  if (r !== undefined) return r;
  r = false;
  const sm = mat as THREE.ShaderMaterial;
  const fs = sm.isShaderMaterial && typeof sm.fragmentShader === 'string' ? sm.fragmentShader : '';
  if (fs && sm.uniforms?.uNight && sm.blending === THREE.AdditiveBlending && !(sm as any).onBeforeCompile?.toString().includes('replace')) {
    const outs = fs.match(/gl_FragColor\s*=/g) ?? [];
    if (outs.length === 1) {
      if (/gl_FragColor\s*=\s*vec4\([^;]*\*\s*uNight\s*,\s*1\.0\s*\)\s*;/.test(fs)) r = true;
      else {
        const m = /float\s+(\w+)\s*=[^;]*\*\s*uNight\s*;/.exec(fs);
        if (m) {
          const v = m[1];
          const assigns = fs.match(new RegExp(`\\b${v}\\s*[-+*/]?=(?!=)`, 'g')) ?? [];
          r = assigns.length === 1 && new RegExp(`gl_FragColor\\s*=\\s*vec4\\([^;]*\\*\\s*${v}\\s*,\\s*1\\.0\\s*\\)\\s*;`).test(fs);
        }
      }
    }
  }
  gatedCache.set(mat, r);
  return r;
}

export class SceneDiet {
  private frozenRoots = new Set<O>();
  private recs: Rec[] = [];
  /** static ancestors: node -> original matrixAutoUpdate */
  private anc = new Map<O, boolean>();
  private ancList: O[] = [];
  private ancSnap = new Float64Array(0);
  private pruned = new Set<O>();
  private thaws = new WeakMap<O, number>();
  // observation
  private obs: Map<O, number> | null = null;
  private obsSnap = new Float64Array(0);
  private moved = new Set<O>();
  private obsFrames = 0;
  private obsT0 = 0;
  private nextCycle = 0;
  private rr = 0; private rrNode = 0;
  // pure-transform hiding
  private pureByTop = new Map<O, O[]>();
  private pureSet = new Set<O>();
  private pureTopI = 0;
  private hid: O[] = [];
  /** additive ShaderMaterial meshes with a uNight uniform (lighthouse beams, night glows): skipped while uNight ~ 0 */
  private nightOnly: THREE.Mesh[] = [];
  private scratch: O[] = [];
  private depth = 0;
  private t0 = performance.now();
  /** coarse frustum / caster culling of the frozen subtrees (hook it into the sun shadow via `shadow.hooks = diet.cull`) */
  readonly cull: StaticCull;
  /** main-pass consolidation of static instanced chunks (see StaticBatch.ts) */
  readonly batch: StaticBatch;
  /** portal culling while the camera is inside a room (see InteriorCull.ts) */
  readonly interior: InteriorCull;
  /** set by Gfx: receives the cascade hold mask at shadow start (closed room: hold mid + far) */
  onHold: ((mask: number) => void) | null = null;
  /** sun-shadow walk hooks: give the batched originals back, then the caster culling */
  readonly shadowHooks: { shadowBegin(): void; cascade(f: THREE.Frustum): void; shadowEnd(): void };
  private cullDirty = false;

  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    const self = this;
    this.cull = new StaticCull(scene);
    this.batch = new StaticBatch(scene, camera);
    this.interior = new InteriorCull(scene, camera, (o) => this.frozenRoots.has(o) || this.anc.has(o));
    const cull = this.cull, batch = this.batch, interior = this.interior;
    this.shadowHooks = {
      shadowBegin() { batch.restore(); interior.shadowBegin(); self.onHold?.(interior.holdMask); cull.shadowBegin(); },
      cascade(f: THREE.Frustum) { cull.cascade(f); },
      shadowEnd() { cull.shadowEnd(); interior.shadowEnd(); },
    };
    const pb = scene.onBeforeRender, pa = scene.onAfterRender;
    scene.onBeforeRender = function (...a: Parameters<THREE.Scene['onBeforeRender']>) {
      if (self.depth++ === 0) { self.hidePure(); self.interior.apply(a[2]); self.batch.main(a[2]); if (a[2] === self.camera) self.cull.main(self.camera); }
      pb.apply(this, a);
    };
    scene.onAfterRender = function (...a: Parameters<THREE.Scene['onAfterRender']>) {
      pa.apply(this, a);
      if (--self.depth <= 0) { self.depth = 0; self.batch.restore(); self.interior.restore(); self.restorePure(); self.cull.restoreAll(); }
    };
    this.installPruned(scene);
    const add = THREE.Object3D.prototype.add;
    THREE.Object3D.prototype.add = function (this: O, ...objs: O[]) {
      const r = add.apply(this, objs);
      if (self.frozenRoots.size || self.pureSet.size || self.anc.size) self.onAdd(this, objs);
      return r;
    };
  }

  // ---------------------------------------------------------------- matrices
  private installPruned(o: O) {
    if (this.pruned.has(o)) return;
    this.pruned.add(o);
    const self = this, top = o === this.scene;
    o.updateMatrixWorld = function (this: O, force?: boolean) {
      if (this.matrixAutoUpdate) this.updateMatrix();
      if (this.matrixWorldNeedsUpdate || force) {
        if (this.matrixWorldAutoUpdate) {
          if (this.parent === null) this.matrixWorld.copy(this.matrix);
          else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
        }
        this.matrixWorldNeedsUpdate = false;
        force = true;
      }
      const ch = this.children, on = sceneDiet.enabled && !force;
      if (top) sceneDiet.hiddenSkipped = 0;
      for (let i = 0; i < ch.length; i++) {
        const c = ch[i];
        if (on) {
          if (self.frozenRoots.has(c)) continue;
          if (top && c.visible === false && c.children.length !== 0 && !c.userData.alwaysMatrix) { sceneDiet.hiddenSkipped++; continue; }
        }
        c.updateMatrixWorld(force);
      }
    };
  }

  private thawRoot(r: O) {
    if (!this.frozenRoots.delete(r)) return;
    r.matrixWorldNeedsUpdate = true;
    r.updateMatrixWorld(true); // bring the subtree up to date before anything reads it
    this.thaws.set(r, (this.thaws.get(r) ?? 0) + 1);
    sceneDiet.thawed++;
    if (!sceneDiet.partial.on) { this.cullDirty = true; return; }
    this.thawedNodes.add(r); const rec = this.recs.find((x) => x.root === r); if (rec) for (const n of rec.nodes) this.thawedNodes.add(n);
  }
  /** nodes thawed since the last frame, and when everything was rebuilt last (s) */
  private thawedNodes = new Set<O>(); private fullAt = -1e9;

  /** Undo everything (a static ancestor moved / was re-parented); the next cycle re-freezes what is still static. */
  thawAll() {
    for (const r of [...this.frozenRoots]) this.thawRoot(r);
    for (const [o, mau] of this.anc) { o.matrixAutoUpdate = mau; o.matrixWorldNeedsUpdate = true; }
    for (const o of this.pruned) if (o !== this.scene) delete (o as any).updateMatrixWorld;
    this.pruned.clear(); this.installPruned(this.scene);
    this.anc.clear(); this.ancList.length = 0; this.recs.length = 0;
    this.scene.updateMatrixWorld(true);
    this.count();
    this.cullDirty = true;
    this.nextCycle = this.now() + 5;
  }

  /** Objects that left the scene for good (a streamed-out feature): drop every reference, without thawing or a cull rebuild. */
  forget(gone: Set<O>) {
    let hit = false;
    for (const o of gone) {
      if (this.frozenRoots.delete(o)) hit = true;
      if (this.pruned.delete(o)) delete (o as any).updateMatrixWorld;
      if (this.anc.delete(o)) hit = true;
      this.moved.delete(o); this.obs?.delete(o); this.pureSet.delete(o); this.pureByTop.delete(o);
    }
    this.nightOnly = this.nightOnly.filter((o) => !gone.has(o));
    if (!hit) return;
    this.recs = this.recs.filter((r) => !gone.has(r.root)); this.rr = 0; this.rrNode = 0;
    let n = 0; const L = this.ancList, s = this.ancSnap;
    for (let i = 0; i < L.length; i++) if (!gone.has(L[i])) { if (n !== i) { s.copyWithin(n * VALS, i * VALS, (i + 1) * VALS); L[n] = L[i]; } n++; }
    L.length = n;
    this.cull.forget(gone);
    this.count();
  }

  /** o is about to move for good (the player boarded it): thaw it, everything below it and, as an ancestor, itself */
  release(o: O) { this.thawUnder(o); }

  /** o was re-parented: thaw every frozen root below it and give its static ancestors back their own updates. */
  private thawUnder(o: O) {
    const under = (x: O) => { for (let p: O | null = x; p; p = p.parent) if (p === o) return true; return false; };
    for (const r of [...this.frozenRoots]) if (under(r)) this.thawRoot(r);
    let n = 0;
    for (const a of this.ancList) {
      if (a !== this.scene && under(a)) {
        a.matrixAutoUpdate = this.anc.get(a)!; a.matrixWorldNeedsUpdate = true;
        if (this.pruned.delete(a)) delete (a as any).updateMatrixWorld;
        this.anc.delete(a);
      } else this.ancList[n++] = a;
    }
    this.ancList.length = n;
    this.ancSnap = new Float64Array(n * VALS);
    for (let i = 0; i < n; i++) write(this.ancList[i], this.ancSnap, i * VALS, this.anc.get(this.ancList[i]));
    this.count();
    if (!sceneDiet.partial.on) this.cullDirty = true; // its frozen roots were thawed one by one above
  }

  private onAdd(parent: O, objs: O[]) {
    for (const o of objs) {
      if (this.frozenRoots.has(o)) this.thawRoot(o);
      if (this.anc.has(o)) this.thawUnder(o);
    }
    for (let p: O | null = parent; p; p = p.parent) {
      if (this.frozenRoots.has(p)) this.thawRoot(p);
      if (this.pureSet.has(p)) this.unpure(p);
    }
  }

  private now() { return (performance.now() - this.t0) / 1000; }

  /** Per frame, before the composer renders. */
  frame() {
    if (!sceneDiet.enabled) { if (this.frozenRoots.size) this.thawAll(); return; }
    this.watch();
    this.observe();
    this.refreshPure();
    // a thaw only takes units away: drop those; everything anew after a freeze, or 10 s after the last time (picks up swapped materials, grown batches)
    if (this.thawedNodes.size && !this.cullDirty) {
      if (this.now() - this.fullAt > 10) this.cullDirty = true;
      else {
        const t0 = performance.now(); this.cull.forget(this.thawedNodes); this.batch.without(this.thawedNodes); this.thawedNodes.clear();
        const d = performance.now() - t0, b = sceneDiet.partial; b.n++; b.ms += d; if (d > b.max) b.max = d;
      }
    }
    if (this.cullDirty) {
      this.thawedNodes.clear(); this.fullAt = this.now();
      this.cullDirty = false; const t0 = performance.now();
      this.cull.rebuild(this.frozenRoots);
      const fz = new Set<O>();
      for (const r of this.recs) if (this.frozenRoots.has(r.root)) for (const n of r.nodes) fz.add(n);
      this.batch.rebuild(fz);
      const d = performance.now() - t0, b = sceneDiet.rebuild; b.n++; b.ms += d; if (d > b.max) b.max = d;
    }
  }

  private watch() {
    const s = this.ancSnap, L = this.ancList;
    for (let i = 0; i < L.length; i++) {
      if (changed(L[i], s, i * VALS)) { if (L[i] === this.scene) this.thawAll(); else this.thawUnder(L[i]); return; }
    }
    let budget = 400;
    const R = this.recs;
    for (let i = 0; i < R.length; i++) {
      const r = R[i];
      if (this.frozenRoots.has(r.root) && changed(r.root, r.snap, 0)) this.thawRoot(r.root);
    }
    // deep nodes, round-robin
    let guard = R.length * 2 + 2;
    while (budget > 0 && R.length && guard-- > 0) {
      if (this.rr >= R.length) { this.rr = 0; this.rrNode = 0; }
      const r = R[this.rr];
      if (!this.frozenRoots.has(r.root)) { R.splice(this.rr, 1); continue; }
      const n = r.nodes;
      while (this.rrNode < n.length && budget > 0) {
        const k = this.rrNode++; budget--;
        if (changed(n[k], r.snap, k * VALS)) { this.thawRoot(r.root); break; }
      }
      if (this.rrNode >= n.length || !this.frozenRoots.has(r.root)) { this.rr++; this.rrNode = 0; }
    }
  }

  // ---------------------------------------------------------------- freeze cycle
  private eachCandidate(fn: (o: O) => void) {
    const rec = (o: O) => {
      if (this.frozenRoots.has(o)) return;
      fn(o);
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) rec(ch[i]);
    };
    rec(this.scene);
  }

  // the same scan in slices (12-22: the walk over all ~65k candidates every 6th frame was one long frame each time, for 3 s out of every 23)
  private useSlices = dietScan.sliced;
  private list: O[] = []; private stack: O[] = []; private nightNext: THREE.Mesh[] = []; private at = 0; private round = 0; private building = false;
  private observeSliced(t: number) {
    const st = this.stack;
    if (!this.obs) {
      if (t < Math.max(4, this.nextCycle)) return;
      this.obs = new Map(); this.moved.clear(); this.list = []; this.nightNext = []; st.length = 0; st.push(this.scene); this.building = true;
    }
    const m = this.obs, L = this.list, mv = this.moved;
    if (this.building) { // list the candidates and store their transforms, BUILD nodes a frame
      for (let k = 0; k < BUILD && st.length; k++) {
        const o = st.pop()!, a = o as THREE.Mesh, mat = a.material as THREE.ShaderMaterial | undefined;
        if (o.parent === null && o !== this.scene) continue; // left the scene meanwhile
        if (a.isMesh && mat && !Array.isArray(mat) && nightGated(mat)) this.nightNext.push(a);
        let frozen = false; for (let p: O | null = o; p; p = p.parent) { if (this.frozenRoots.has(p)) { frozen = true; break; } if (m.has(p)) break; }
        if (!frozen && !m.has(o)) {
          const i = L.length; L.push(o); m.set(o, i);
          if (this.obsSnap.length < (i + 1) * VALS) { const n = new Float64Array(Math.max(20000, (i + 1) * 1.5 | 0) * VALS); n.set(this.obsSnap); this.obsSnap = n; }
          write(o, this.obsSnap, i * VALS);
        }
        const ch = o.children; for (let i = 0; i < ch.length; i++) st.push(ch[i]);
      }
      if (!st.length) { this.building = false; this.nightOnly = this.nightNext; this.nightNext = []; this.obsT0 = t; this.at = 0; this.round = 0; }
      return;
    }
    if (t - this.obsT0 >= 3 && this.round > 0 && this.at === 0) { const t0 = performance.now(); this.freeze(); sceneDiet.scan[1].freeze = Math.max(sceneDiet.scan[1].freeze ?? 0, performance.now() - t0); this.obs = null; this.list = []; this.nextCycle = t + 20; return; }
    const end = Math.min(L.length, this.at + Math.ceil(L.length / ROUND)), s = this.obsSnap;
    for (let i = this.at; i < end; i++) { const o = L[i]; if (!mv.has(o) && changed(o, s, i * VALS)) mv.add(o); }
    this.at = end; if (end >= L.length) { this.at = 0; this.round++; }
  }

  private observe() {
    if (!this.obs && this.now() >= Math.max(4, this.nextCycle)) { this.useSlices = dietScan.alternate ? !this.useSlices : dietScan.sliced; sceneDiet.scan[+this.useSlices].n++; }
    else if (!this.obs) return;
    const s = sceneDiet.scan[+this.useSlices], t0 = performance.now();
    if (this.useSlices) this.observeSliced(this.now()); else this.observeWhole();
    const d = performance.now() - t0; s.ms += d; if (d > s.max) s.max = d;
  }

  private observeWhole() {
    const t = this.now();
    if (!this.obs) {
      if (t < Math.max(4, this.nextCycle)) return;
      this.nightOnly.length = 0;
      this.scene.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
        if ((o as THREE.Mesh).isMesh && mat && !Array.isArray(mat) && nightGated(mat)) this.nightOnly.push(o as THREE.Mesh);
      });
      const m = new Map<O, number>();
      let n = 0;
      this.eachCandidate((o) => { m.set(o, n++); });
      if (this.obsSnap.length < n * VALS) this.obsSnap = new Float64Array(n * VALS * 1.25 | 0);
      for (const [o, i] of m) write(o, this.obsSnap, i * VALS);
      this.obs = m; this.moved.clear(); this.obsFrames = 0; this.obsT0 = t;
      return;
    }
    this.obsFrames++;
    if (this.obsFrames % 6 !== 0) return;
    const m = this.obs, s = this.obsSnap, mv = this.moved;
    this.eachCandidate((o) => {
      if (mv.has(o)) return;
      const i = m.get(o);
      if (i === undefined || changed(o, s, i * VALS)) mv.add(o);
    });
    // 3 s window: anything that animates, idles, patrols or blinks transforms within that is left alone
    if (t - this.obsT0 >= 3) { this.freeze(); this.obs = null; this.nextCycle = t + 20; }
  }

  private freeze() {
    const mv = this.moved, ob = this.obs;
    // added (or re-parented) after the list was made: never watched, so never frozen this time
    const known = (o: O) => ob === null || ob.has(o);
    const roots: O[] = [];
    // T(o): o and its whole subtree are static; S chain = all ancestors static (checked top-down)
    // T(o): bit 1 = o and its whole subtree are static, bit 2 = subtree holds a character rig (never touched: pooled
    // characters get removed / re-added and their accessories are not worth it)
    const T = (o: O): number => {
      if (this.frozenRoots.has(o)) return 0;
      const a = o as any;
      let ok = !mv.has(o) && known(o) && !neverFreeze(o) && (this.thaws.get(o) ?? 0) < 2 ? 1 : 0;
      let rig = a.isBone || a.isSkinnedMesh ? 2 : 0;
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) { const t = T(ch[i]); if (!(t & 1)) ok = 0; rig |= t & 2; }
      return ok | rig;
    };
    const down = (o: O) => { // o is static (S) but not wholly T
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) {
        const c = ch[i];
        if (this.frozenRoots.has(c)) continue;
        if (mv.has(c) || !known(c) || neverFreeze(c)) continue;
        const t = T(c);
        if (t & 2) continue;
        if (t & 1) roots.push(c); else down(c);
      }
    };
    if (mv.has(this.scene)) return;
    down(this.scene);
    if (!roots.length) return;
    for (const r of roots) {
      protoUMW.call(r, true);
      const nodes: O[] = [];
      r.traverse((o) => { nodes.push(o); });
      const snap = new Float64Array(nodes.length * VALS);
      for (let i = 0; i < nodes.length; i++) write(nodes[i], snap, i * VALS);
      this.recs.push({ root: r, nodes, snap });
      this.frozenRoots.add(r);
      for (let p = r.parent; p; p = p.parent) {
        if (!this.anc.has(p)) {
          this.anc.set(p, p.matrixAutoUpdate);
          if (p.matrixAutoUpdate) { p.updateMatrix(); p.matrixAutoUpdate = false; }
          this.ancList.push(p);
        }
      }
      if (r.parent) this.installPruned(r.parent);
    }
    this.ancSnap = new Float64Array(this.ancList.length * VALS);
    // by position / rotation / scale: we switched matrixAutoUpdate off, so a moved ancestor's matrix never changes by itself
    for (let i = 0; i < this.ancList.length; i++) write(this.ancList[i], this.ancSnap, i * VALS, this.anc.get(this.ancList[i]));
    this.count();
    this.cullDirty = true;
  }

  private count() {
    let n = 0;
    for (const r of this.recs) if (this.frozenRoots.has(r.root)) n += r.nodes.length;
    sceneDiet.frozen = n; sceneDiet.roots = this.frozenRoots.size; sceneDiet.ancestors = this.anc.size;
  }

  // ---------------------------------------------------------------- pure-transform hiding
  /** Re-scan ~40 top-level subtrees per frame for maximal subtrees with nothing renderable in them. */
  private refreshPure() {
    const ch = this.scene.children;
    for (const k of this.pureByTop.keys()) if (k.parent !== this.scene) this.dropTop(k);
    for (let n = 0; n < 8 && ch.length; n++) {
      if (this.pureTopI >= ch.length) this.pureTopI = 0;
      const top = ch[this.pureTopI++];
      this.dropTop(top);
      const list = this.scratch; list.length = 0;
      // returns subtree size if nothing renderable is in it, else -1; pure children of impure parents are kept
      const rec = (o: O): number => {
        const start = list.length;
        let pure = !renderable(o), size = 1;
        const c = o.children;
        for (let i = 0; i < c.length; i++) {
          const s = rec(c[i]);
          if (s < 0) pure = false; else { size += s; if (s >= 2) list.push(c[i]); }
        }
        if (pure) { list.length = start; return size; }
        return -1;
      };
      if (rec(top) >= 2) list.push(top);
      if (list.length) { const l = list.slice(); this.pureByTop.set(top, l); for (const p of l) this.pureSet.add(p); }
    }
  }
  /**
   * Dev A/B (allocates; not per frame): scene.updateMatrixWorld cost with the diet vs stock behaviour (stock three
   * re-multiplies every node every frame because the scene's own auto-update forces it), and nodes three walks in the
   * main pass / per shadow cascade with and without the hiding.
   */
  bench(n = 60) {
    const sc = this.scene;
    const T = (force: boolean) => { const t = performance.now(); for (let i = 0; i < n; i++) sc.updateMatrixWorld(force); return (performance.now() - t) / n; };
    const umwDiet = T(false), umwStock = T(true);
    const vis = () => { let k = 0; if (sc.visible) sc.traverseVisible(() => { k++; }); return k; };
    const stock = vis();
    this.hidePure(); this.cull.main(this.camera);
    const main = vis();
    this.cull.shadowBegin();
    const cas: number[] = [];
    for (let i = 0; i < 3; i++) {
      const f = (this.shadowFrustum?.(i) ?? null) as (THREE.Frustum & { skipAll?: boolean }) | null;
      if (!f) break;
      const sk = f.skipAll; f.skipAll = false; this.cull.cascade(f); f.skipAll = sk; cas.push(vis());
    }
    this.cull.shadowEnd(); this.restorePure();
    const r2 = (v: number) => Math.round(v * 1000) / 1000;
    return { ...this.stats(), umwMs: { diet: r2(umwDiet), stock: r2(umwStock) }, walked: { stock, main, cascades: cas } };
  }
  /** set by Gfx: cascade i's caster frustum (for bench only) */
  shadowFrustum: ((i: number) => THREE.Frustum) | null = null;

  /** Dev readout (allocates; not per frame). */
  stats() {
    let r = 0, nodes = 0;
    for (const l of this.pureByTop.values()) for (const p of l) { r++; p.traverse(() => { nodes++; }); }
    sceneDiet.pureRoots = r; sceneDiet.pureNodes = nodes;
    this.count();
    return { ...sceneDiet };
  }
  private dropTop(top: O) {
    const l = this.pureByTop.get(top);
    if (!l) return;
    for (const p of l) this.pureSet.delete(p);
    this.pureByTop.delete(top);
  }
  private unpure(p: O) {
    let top: O = p;
    while (top.parent && top.parent !== this.scene) top = top.parent;
    this.dropTop(top);
  }
  private hidePure() {
    if (this.hid.length) this.restorePure();
    const fl = farHide.items(); // far small meshes on a slow PC (FrameBudgetGovernor)
    for (let i = 0; i < fl.length; i++) if (fl[i].visible) { fl[i].visible = false; this.hid.push(fl[i]); }
    if (!sceneDiet.enabled) return;
    for (const l of this.pureByTop.values()) {
      for (let i = 0; i < l.length; i++) { const p = l[i]; if (p.visible) { p.visible = false; this.hid.push(p); } }
    }
    const nl = this.nightOnly;
    for (let i = 0; i < nl.length; i++) {
      const o = nl[i];
      if (o.visible && ((o.material as THREE.ShaderMaterial).uniforms.uNight.value as number) < 0.003) { o.visible = false; this.hid.push(o); }
    }
  }
  private restorePure() {
    const h = this.hid;
    for (let i = 0; i < h.length; i++) h[i].visible = true;
    h.length = 0;
  }
}
