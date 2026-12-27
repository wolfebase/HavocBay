import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { IS_MOBILE } from '../core/Tier';
import { mergeSkip } from './Culling';

/**
 * MeshMerge - cross-feature static batching for the MAIN pass (desktop / stream only; kill switch `?batch=0`,
 * runtime A/B: `__meshMerge.enabled`).
 *
 * Static, plain, opaque meshes from ANY feature that use the SAME material object (shared src/render/Mats.ts materials
 * and every feature-own material used by several meshes) are drawn as ONE THREE.BatchedMesh per (material, attribute
 * layout, receiveShadow, renderOrder, layers): one multi-draw call instead of one draw per mesh. Because the batch uses
 * the very same material object, a feature that changes its material changes the batch too.
 *
 * The original meshes stay where they are, untouched: raycasts, shadows (the batch casts none; the originals keep
 * casting), owner references and FeatureCull all keep working. They are only skipped in the main camera's frustum test
 * (Culling.ts `mergeSkip`), so there are no `visible` writes at all.
 *
 * Every frame (after every other scene.onBeforeRender hook, i.e. after InteriorCull / StaticCull / FeatureCull have
 * set visibility, and after scene.updateMatrixWorld), each member is checked in a few compares: still in the scene and
 * effectively visible (memoised per parent) -> its batch instance is shown, otherwise hidden; its matrix (diagonal +
 * translation), material and geometry unchanged -> else it is ejected AT ONCE (the original draws again in the same
 * frame) and the batch is rebuilt later without it.
 *
 * Candidates (time-sliced scan): Mesh, not instanced / skinned / batched / morphed, one material, opaque normal
 * blending, not a ShaderMaterial, no vertex-moving onBeforeCompile, default onBeforeRender, frustumCulled, full
 * drawRange, not under a vehicle / character / player / hero node, no `userData.dynamic / noBatch / noCull`, and the
 * same world matrix on two looks >= 12 s apart. A key needs MIN members. A batch is compiled with compileAsync before
 * it is used (no hitch), rebuilt at most every 15 s, one build per second overall.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const MIN = 3, STATIC_S = 12, REBUILD_S = 15, BUILD_GAP_MS = 1000, SCAN_BUDGET = 2500, MAX_VERTS = 2_000_000;
const defOBR = THREE.Object3D.prototype.onBeforeRender;

interface Member {
  o: THREE.Mesh; geo: THREE.BufferGeometry; pv: number; inst: number; e: Float64Array; vis: boolean;
  /** instanced members: their batch instance ids, instanceMatrix version / count at build, frustumCulled before */
  insts: Int32Array | null; iv: number; ic: number; icv: number; fc: boolean;
}
interface Group {
  key: string; mat: THREE.Material; members: Member[]; pending: THREE.Mesh[];
  bm: THREE.BatchedMesh | null; ready: boolean; builtAt: number; dirty: boolean; ejected: number; live: boolean;
  /** main renders since the batch went live (its program is re-checked for link errors during the first few) */
  liveFrames: number;
  /** world bounds of the whole batch (its matrix is identity) */
  sphere: THREE.Sphere;
}

const _m = new THREE.Matrix4();
const _pm = new THREE.Matrix4();
const _fr = new THREE.Frustum();
const _mi = new THREE.Matrix4();
const _c = new THREE.Color();
const noRaycast = () => {};

function protectedNode(o: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) {
    const ud = n.userData;
    if (ud.vehicle || ud.hero || ud.noBatch || ud.dynamic || ud.noCull) return true;
    const nm = n.name;
    if (nm && /vehicle|^Character|player|hero/i.test(nm)) return true;
  }
  return false;
}
function attrSig(g: THREE.BufferGeometry): string {
  let s = g.index ? 'i' + (g.index.array as any).BYTES_PER_ELEMENT : 'n';
  for (const k of Object.keys(g.attributes).sort()) {
    const a = g.attributes[k] as THREE.BufferAttribute;
    if ((a as any).isInterleavedBufferAttribute) return '';
    s += `|${k}${a.itemSize}${a.normalized ? 'n' : ''}${(a.array as any).constructor.name}`;
  }
  return s;
}

export const meshMerge = {
  // default OFF until verified on the stream (`?batch=1` turns it on; `?batch=0` keeps it off whatever the default)
  enabled: !IS_MOBILE && Q.get('batch') === '1',
  /** timings (the rig shortens them for A/B runs) */
  tune: { staticS: STATIC_S, gapMs: BUILD_GAP_MS, rebuildS: REBUILD_S },
  /** keep scanning / building while `enabled` is off (same-scene A/B: toggle `enabled` only) */
  prebuild: false,
  stats: { groups: 0, built: 0, members: 0, shown: 0, ejected: 0, builds: 0, buildMs: 0, frameMs: 0, verts: 0, failedPrograms: 0 },
};
(globalThis as any).__meshMerge = meshMerge;

export class MeshMerge implements System {
  private groups = new Map<string, Group>();
  private memberOf = new WeakMap<THREE.Object3D, Group>();
  private seen = new WeakMap<THREE.Object3D, { t: number; e: Float64Array; v: number; c: number }>();
  private cool = new WeakMap<THREE.Object3D, number>();
  private stack: THREE.Object3D[] = [];
  private scanIdle = 0;
  private lastBuild = 0;
  private visMemo = new Map<THREE.Object3D, boolean>();
  private root = new THREE.Group();
  private off = false;

  constructor(private game: Game) {
    (game as any).meshMerge = this;
    if (IS_MOBILE) { this.off = true; meshMerge.enabled = false; return; }
    const scene = game.gfx.scene;
    this.root.name = 'mesh-merge';
    Object.assign(this.root.userData, { dynamic: true, noCull: true, noSizeCull: true, noLod: true, noBatch: true });
    scene.add(this.root);
    const self = this, prev = scene.onBeforeRender, prevA = scene.onAfterRender;
    scene.onBeforeRender = function (this: THREE.Scene, ...a: Parameters<THREE.Scene['onBeforeRender']>) {
      const r = prev.apply(this, a);
      try { if (a[2] === game.gfx.camera) self.main(); } catch (e) { self.fail(e); }
      return r;
    };
    scene.onAfterRender = function (this: THREE.Scene, ...a: Parameters<THREE.Scene['onAfterRender']>) {
      mergeSkip.on = false;
      for (const g of self.groups.values()) if (g.bm) g.bm.visible = false;
      return prevA.apply(this, a);
    };
  }

  private failed = 0;
  private fail(e: unknown) {
    if (++this.failed === 1) console.warn('[MeshMerge] disabled after error', e);
    this.off = true; mergeSkip.on = false;
    for (const g of this.groups.values()) this.drop(g);
  }

  update() {
    if (this.off || !(meshMerge.enabled || meshMerge.prebuild)) return;
    try {
      this.scan();
      const n = meshMerge.tune.gapMs <= 0 ? 25 : 1;
      for (let i = 0; i < n; i++) if (!this.buildOne()) break;
    } catch (e) { this.fail(e); }
  }

  /** time-sliced scene walk: candidates that stay put for STATIC_S go to their group's pending list */
  private scan() {
    const st = this.stack, now = performance.now();
    if (!st.length) {
      if (now < this.scanIdle) return;
      this.prune();
      st.push(this.game.gfx.scene); this.scanIdle = now + 4000;
    }
    let n = 0;
    while (st.length && n < SCAN_BUDGET) {
      const o = st.pop()!; n++;
      if (o === this.root || o.visible === false && o.userData.noBatch) continue;
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) st.push(ch[i]);
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || this.memberOf.has(mesh)) continue;
      const k = this.keyOf(mesh);
      if (!k) continue;
      const e = mesh.matrixWorld.elements, s = this.seen.get(mesh), im = mesh as THREE.InstancedMesh;
      const v = im.isInstancedMesh ? im.instanceMatrix.version : 0, c = im.isInstancedMesh ? im.count : 0;
      if (!s) { this.seen.set(mesh, { t: now, e: Float64Array.from(e), v, c }); continue; }
      let same = s.v === v && s.c === c; for (let i = 0; i < 16 && same; i++) if (s.e[i] !== e[i]) same = false;
      if (!same) { s.t = now; s.e.set(e); s.v = v; s.c = c; continue; }
      if (now - s.t < meshMerge.tune.staticS * 1000) continue;
      if ((this.cool.get(mesh) ?? 0) > now) continue;
      let g = this.groups.get(k);
      if (!g) { g = { key: k, mat: mesh.material as THREE.Material, members: [], pending: [], bm: null, ready: false, builtAt: 0, dirty: false, ejected: 0, live: false, liveFrames: 0, sphere: new THREE.Sphere() }; this.groups.set(k, g); }
      if (!g.pending.includes(mesh)) { g.pending.push(mesh); g.dirty = true; }
    }
  }

  /** the stream unloads features: let go of meshes that left the scene (their parent stays set), else the batch keeps them all */
  private prune() {
    const scene = this.game.gfx.scene;
    const gone = (o: THREE.Object3D) => { let n: THREE.Object3D = o; while (n.parent) n = n.parent; return n !== scene; };
    for (const [k, g] of this.groups) {
      let live = 0, out = 0;
      for (const m of g.members) { if (m.inst < 0) { out++; continue; } if (gone(m.o)) { this.eject(g, m); out++; } else live++; }
      if (g.pending.length) g.pending = g.pending.filter((o) => !gone(o));
      if (out && live + g.pending.length < MIN) { for (const m of g.members) if (m.inst >= 0) g.pending.push(m.o); this.drop(g); g.members = []; }
      else if (out) g.dirty = true;
      if (!g.members.length && !g.pending.length) this.groups.delete(k);
    }
  }

  private keyOf(o: THREE.Mesh): string {
    const ud = o.userData;
    if (ud.hbMMno) return '';
    const no = () => { ud.hbMMno = true; return ''; };
    const im = o as THREE.InstancedMesh, inst = !!im.isInstancedMesh;
    if ((o as THREE.SkinnedMesh).isSkinnedMesh || (o as any).isBatchedMesh || (o as any).morphTexture) return no();
    if (o.morphTargetInfluences || (!inst && !o.frustumCulled) || o.onBeforeRender !== defOBR || o.parent === this.root) return no();
    if (inst && (im.count <= 0 || im.count > 20000)) return '';
    const m = o.material as THREE.Material;
    if (!m || Array.isArray(m) || m.transparent || m.blending !== THREE.NormalBlending) return no();
    if ((m as THREE.ShaderMaterial).isShaderMaterial || (m as any).isNodeMaterial || (m as THREE.MeshDepthMaterial).isMeshDepthMaterial) return no();
    // any shader hook is out: the batching program variant of a hooked shader can fail to link (seen: a chunk that
    // reads instanceMatrix), and a failed program logs a shader error even when the batch is then dropped
    if ((m as any).onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return no();
    if ((m as any).customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) return no();
    const g = o.geometry;
    if (!g || !g.attributes.position || g.morphAttributes.position || g.groups.length > 1) return no();
    if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return no();
    if (protectedNode(o)) return no();
    // per-instance attributes other than the matrix / colour cannot go into a BatchedMesh
    for (const k in g.attributes) if ((g.attributes[k] as any).isInstancedBufferAttribute) return no();
    const as = attrSig(g);
    if (!as) return no();
    // colour: plain meshes and instanced meshes without instanceColor draw white batch colours (= no tint)
    return `${m.id}|${as}|${inst && im.instanceColor ? 'c' : ''}|${o.receiveShadow ? 1 : 0}|${o.renderOrder}|${o.layers.mask}`;
  }

  /** (re)build at most one group per BUILD_GAP_MS */
  private buildOne(): boolean {
    const now = performance.now();
    if (meshMerge.tune.gapMs > 0 && now - this.lastBuild < meshMerge.tune.gapMs) return false;
    let best: Group | null = null;
    for (const g of this.groups.values()) {
      if (!g.dirty) continue;
      if (g.members.length + g.pending.length < MIN) continue;
      if (g.bm && now - g.builtAt < meshMerge.tune.rebuildS * 1000) continue;
      if (!best || g.pending.length > best.pending.length) best = g;
    }
    if (!best) return false;
    this.lastBuild = now;
    this.build(best);
    return true;
  }

  private build(g: Group) {
    const t0 = performance.now();
    const list: THREE.Mesh[] = [];
    for (const m of g.members) if (m.inst >= 0) { list.push(m.o); this.unflag(m); }
    for (const o of g.pending) if (!this.memberOf.has(o) && o.material === g.mat && o.parent) list.push(o);
    g.pending.length = 0; g.dirty = false; g.builtAt = performance.now();
    this.drop(g);
    if (list.length < MIN) return;
    const geos = new Map<THREE.BufferGeometry, number>();
    let verts = 0, idx = 0, ninst = 0;
    for (const o of list) {
      const im = o as THREE.InstancedMesh;
      ninst += im.isInstancedMesh ? im.count : 1;
      const geo = o.geometry; if (geos.has(geo)) continue; geos.set(geo, -1); verts += geo.attributes.position.count; idx += geo.index ? geo.index.count : 0;
    }
    if (verts > MAX_VERTS || ninst > 60000) return;
    const bm = new THREE.BatchedMesh(ninst + 8, verts, Math.max(idx, 1), g.mat);
    bm.name = 'mesh-merge:' + ((g.mat.name || g.mat.type).slice(0, 24));
    bm.frustumCulled = false; bm.perObjectFrustumCulled = true; bm.sortObjects = false;
    bm.castShadow = false; bm.receiveShadow = list[0].receiveShadow; bm.renderOrder = list[0].renderOrder; bm.layers.mask = list[0].layers.mask;
    bm.raycast = noRaycast; bm.matrixAutoUpdate = false; bm.visible = false;
    Object.assign(bm.userData, { dynamic: true, noCull: true, noSizeCull: true, noLod: true, noCast: true, keepLight: true, noBatch: true, hbMMno: true });
    try {
      for (const geo of geos.keys()) geos.set(geo, bm.addGeometry(geo));
    } catch (e) { bm.dispose(); for (const o of list) o.userData.hbMMno = true; return; }
    g.members = [];
    for (const o of list) {
      const gid = geos.get(o.geometry)!, im = o as THREE.InstancedMesh;
      const mem: Member = { o, geo: o.geometry, pv: (o.geometry.attributes.position as THREE.BufferAttribute).version, inst: 0, e: Float64Array.from(o.matrixWorld.elements), vis: true, insts: null, iv: 0, ic: 0, icv: 0, fc: o.frustumCulled };
      if (im.isInstancedMesh) {
        const n = im.count, ids = new Int32Array(n), col = !!im.instanceColor;
        for (let i = 0; i < n; i++) {
          const id = bm.addInstance(gid);
          im.getMatrixAt(i, _mi);
          bm.setMatrixAt(id, _m.multiplyMatrices(o.matrixWorld, _mi));
          if (col) { im.getColorAt(i, _c); bm.setColorAt(id, _c); }
          ids[i] = id;
        }
        mem.insts = ids; mem.iv = im.instanceMatrix.version; mem.ic = n; mem.icv = im.instanceColor ? im.instanceColor.version : 0; mem.inst = n ? ids[0] : 0;
      } else {
        mem.inst = bm.addInstance(gid);
        bm.setMatrixAt(mem.inst, o.matrixWorld);
      }
      g.members.push(mem);
      this.memberOf.set(o, g);
    }
    bm.computeBoundingSphere();
    if (bm.boundingSphere) g.sphere.copy(bm.boundingSphere); else g.sphere.set(new THREE.Vector3(), Infinity);
    g.bm = bm; g.ready = false;
    this.root.add(bm);
    // compile the batching program variant off the frame (parallel compile), use the batch only when it is ready
    const R = this.game.gfx.renderer, cam = this.game.gfx.camera;
    bm.visible = true;
    let p: Promise<unknown>;
    try { p = R.compileAsync(bm, cam, this.game.gfx.scene); } catch { p = Promise.resolve(); }
    bm.visible = false;
    // only use the batch when its program linked: a feature hook that needs instancing could break the batching
    // variant, and a broken batch would make its members vanish (their originals are skipped)
    const check = () => { if (g.bm === bm && this.programOk(g)) g.ready = true; };
    p.then(check, check);
    meshMerge.stats.builds++; meshMerge.stats.buildMs = +(performance.now() - t0).toFixed(1);
  }

  /** false (and the group is dropped for good) when a program of the batch material failed to link */
  private programOk(g: Group): boolean {
    let ok = true;
    try {
      const progs = (this.game.gfx.renderer as any).properties.get(g.mat)?.programs as Map<string, any> | undefined;
      if (progs) for (const pr of progs.values()) if (pr?.diagnostics && pr.diagnostics.runnable === false) ok = false;
    } catch { /* keep ok */ }
    if (ok) return true;
    meshMerge.stats.failedPrograms++;
    for (const m of g.members) m.o.userData.hbMMno = true;
    this.drop(g); g.members = []; g.pending.length = 0; g.dirty = false;
    return false;
  }

  /** give a member's original back its own main-pass draw */
  private unflag(m: Member) {
    m.o.userData.hbMerged = false; delete m.o.userData.hbMMe; delete m.o.userData.hbMMv;
    if (m.insts && m.o.userData.hbMMfc) { delete m.o.userData.hbMMfc; if (!m.o.userData.hbIF) m.o.frustumCulled = m.fc; }
  }

  private drop(g: Group) {
    for (const m of g.members) { this.memberOf.delete(m.o); this.unflag(m); }
    if (g.bm) { this.root.remove(g.bm); g.bm.dispose(); g.bm = null; }
    g.ready = false; g.live = false;
  }

  private eject(g: Group, m: Member) {
    this.unflag(m);
    if (g.bm && m.inst >= 0) { if (m.insts) for (const id of m.insts) g.bm.setVisibleAt(id, false); else g.bm.setVisibleAt(m.inst, false); }
    m.inst = -1;
    this.memberOf.delete(m.o);
    this.cool.set(m.o, performance.now() + 60000);
    g.ejected++; g.dirty = true; meshMerge.stats.ejected++;
  }

  private effVis(o: THREE.Object3D, scene: THREE.Object3D): boolean {
    if (!o.visible) return false;
    const p = o.parent;
    if (!p) return false;
    if (p === scene) return true;
    const memo = this.visMemo, c = memo.get(p);
    if (c !== undefined) return c;
    const v = this.effVis(p, scene);
    memo.set(p, v);
    return v;
  }

  /** per main render, after every other onBeforeRender hook */
  private main() {
    if (this.off || !meshMerge.enabled) { mergeSkip.on = false; return; }
    const t0 = performance.now();
    const scene = this.game.gfx.scene;
    this.visMemo.clear();
    const cam = this.game.gfx.camera;
    _pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _fr.setFromProjectionMatrix(_pm, (cam as any).coordinateSystem, (cam as any).reversedDepth);
    let groups = 0, built = 0, members = 0, shown = 0, onScreen = 0;
    for (const g of this.groups.values()) {
      groups++;
      const bm = g.bm;
      if (!bm || !g.ready) continue;
      if (g.live && g.liveFrames < 6 && g.liveFrames++ > 0 && !this.programOk(g)) continue;
      built++;
      const L = g.members;
      if (g.live && !_fr.intersectsSphere(g.sphere)) {
        // nothing of this batch is on screen: skip the per-member checks (a member that moved meanwhile is drawn by
        // its original: the frustum hook compares its matrix with the snapshot before skipping it)
        bm.visible = false;
        continue;
      }
      onScreen++;
      let gShown = 0;
      for (let i = 0; i < L.length; i++) {
        const m = L[i];
        if (m.inst < 0) continue;
        const o = m.o, e = o.matrixWorld.elements, s = m.e;
        const im = o as THREE.InstancedMesh;
        if (m.insts && (im.instanceMatrix.version !== m.iv || im.count !== m.ic || (im.instanceColor ? im.instanceColor.version : 0) !== m.icv)) { this.eject(g, m); continue; }
        if (o.material !== g.mat || o.geometry !== m.geo || (m.geo.attributes.position as THREE.BufferAttribute).version !== m.pv ||
            e[12] !== s[12] || e[13] !== s[13] || e[14] !== s[14] || e[0] !== s[0] || e[5] !== s[5] || e[10] !== s[10] || e[1] !== s[1]) {
          this.eject(g, m); continue;
        }
        if (!o.parent) { this.eject(g, m); continue; } // removed by its owner
        members++;
        const v = o.layers.mask !== 0 && this.effVis(o, scene); // layer 0: CamClear took it out of the picture, its merged copy has to go too
        if (v !== m.vis) { m.vis = v; if (m.insts) for (const id of m.insts) bm.setVisibleAt(id, v); else bm.setVisibleAt(m.inst, v); }
        if (v) gShown++;
      }
      shown += gShown;
      if (!g.live) {
        g.live = true; g.liveFrames = 0;
        for (const m of L) {
          if (m.inst < 0) continue;
          m.o.userData.hbMerged = true; m.o.userData.hbMMe = m.e; m.o.userData.hbMMv = m.insts ? m.iv : -1;
          // the main-pass skip runs in the frustum test: instanced originals need frustumCulled on (static bounds)
          if (m.insts && !m.o.frustumCulled) { (m.o as THREE.InstancedMesh).computeBoundingSphere(); m.o.frustumCulled = true; m.o.userData.hbMMfc = true; }
        }
      }
      bm.visible = gShown > 0;
    }
    mergeSkip.on = true;
    const st = meshMerge.stats;
    st.groups = groups; st.built = built; st.members = members; st.shown = shown; st.verts = onScreen;
    st.frameMs = +(performance.now() - t0).toFixed(3);
  }

  debug() {
    return { active: meshMerge.enabled && !this.off, visible: false, ...meshMerge.stats };
  }
}
