import * as THREE from 'three';
import { shadowElemSize } from './Shadows';

/**
 * Static chunk consolidation for the MAIN pass. The world builds every kind of street furniture / facade part as one
 * InstancedMesh per 256 m chunk (Materials.chunked): ~45 kinds x ~9 chunks in view = ~290 draws downtown, all sharing one
 * material and one base geometry per kind. Here each kind gets ONE consolidated InstancedMesh that
 *  - shares the kind's base vertex/index buffers (same BufferAttribute objects -> same GL buffers, no duplication) and the
 *    original material (same program: no compiles, every onBeforeCompile hook - weather, facade, wet roads, aSig/aB/aSg
 *    per-instance attributes - is untouched, because the instance attributes are copied 1:1);
 *  - holds the instances of exactly the chunks three would have drawn (chunk world-visible - the world's distance cull,
 *    portal toggles, night-only skip - and intersecting the camera frustum), repacked only when that set changes or a
 *    chunk's instance data changes (Destructibles knocking a lamp over), with only the changed range uploaded.
 * The original chunks stay in the scene for raycasts and keep casting shadows (they are hidden only for the main
 * projection walk), so shadows are bit-identical. Only frozen (static) chunks with identity world matrices are used;
 * interiors, `userData.dynamic`, alpha-blended (order-dependent) kinds and kinds with custom onBeforeRender stay out.
 * Kill switch: staticBatch.enabled.
 */
export const staticBatch = {
  enabled: true,
  kinds: 0, chunks: 0,
  /** consolidated draws / original chunk draws they replaced, last main pass */
  draws: 0, replaced: 0,
  /** repacks (set changes) and partial range copies since start */
  repacks: 0, patches: 0,
  /** MB of instance data held by the consolidated meshes (base geometry is shared: 0 MB extra) */
  mbInstance: 0,
  /** main-pass draw distance (m, nearest chunk edge) for clutter kinds (per-item footprint < 2 m: props, signals, lamps,
   *  trunks...). Infinity = off; the shared-GPU governor's last lever sets it. */
  clutterDist: Infinity,
  /** clutter chunks skipped by clutterDist, last main pass */
  clutterSkipped: 0,
};

type IM = THREE.InstancedMesh;
type Attr = THREE.BufferAttribute;
interface Channel { src: (c: IM) => Attr | null; dst: Attr; size: number }
interface Kind {
  key: string; chunks: IM[]; sph: Float64Array; mesh: IM; ch: Channel[]; clutter: boolean;
  set: Int32Array; setN: number; offs: Int32Array; vers: Float64Array; counts: Int32Array; hid: Uint8Array;
}

const _f = new THREE.Frustum();
const _m = new THREE.Matrix4();
const _s = new THREE.Sphere();
const noRaycast = () => {};
const ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (o: object) => { let i = ids.get(o); if (i === undefined) { i = nextId++; ids.set(o, i); } return i; };
const defOBR = THREE.Object3D.prototype.onBeforeRender;
/**
 * Content signature of a base (per-vertex) attribute / index: chunked() clones the geometry per chunk when it carries
 * per-instance attributes, so equal data lives in different objects. Kinds whose chunks' base data are equal share the
 * first chunk's buffers (already on the GPU).
 */
const sigs = new WeakMap<object, string>();
function sigOf(a: any): string {
  const src = a.isInterleavedBufferAttribute ? a.data : a;
  let s = sigs.get(src);
  if (s !== undefined) return s;
  const arr = src.array as ArrayLike<number> & { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
  const u = new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength >> 2);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619) >>> 0;
  if (arr.byteLength & 3) h = Math.imul(h ^ (arr[arr.length - 1] | 0), 16777619) >>> 0;
  s = `${a.isInterleavedBufferAttribute ? 'il' + a.offset + ':' : ''}${a.itemSize}:${arr.length}:${h.toString(36)}`;
  sigs.set(src, s);
  return s;
}

function isIdentity(m: THREE.Matrix4) {
  const e = m.elements;
  for (let i = 0; i < 16; i++) if (Math.abs(e[i] - (i % 5 === 0 ? 1 : 0)) > 1e-7) return false;
  return true;
}
function effVisible(o: THREE.Object3D, scene: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p && p !== scene; p = p.parent) if (!p.visible) return false;
  return true;
}
function inInterior(o: THREE.Object3D) {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (/^interior/i.test(p.name) || p.userData.dynamic) return true;
  return false;
}

const inScene = (o: THREE.Object3D, s: THREE.Scene) => { let p: THREE.Object3D | null = o; while (p && p !== s) p = p.parent; return p === s; };

export class StaticBatch {
  private kinds: Kind[] = [];
  private byKey = new Map<string, Kind>();
  private hidden: THREE.Object3D[] = [];
  private tmp = new Int32Array(64);
  private dist = new Float64Array(64);
  private group = new THREE.Group();

  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    this.group.name = 'static-batch';
    this.group.userData.dynamic = true; // never frozen / re-batched by the diet itself
    scene.add(this.group);
  }

  /** Build / refresh the kinds from the frozen node set (called after each freeze cycle / thaw). */
  rebuild(frozen: Set<THREE.Object3D>) {
    this.restore();
    const groups = new Map<string, IM[]>();
    // only the frozen nodes, not the whole scene (131k nodes, after every thaw); by id = the same order each time, so unchanged kinds are kept
    const list: THREE.Object3D[] = [];
    for (const o of frozen) if ((o as IM).isInstancedMesh && inScene(o, this.scene)) list.push(o);
    list.sort((a, b) => a.id - b.id).forEach((o) => {
      const m = o as IM;
      if (!m.isInstancedMesh || o.parent === this.group || m.count <= 0) return;
      const mat = m.material as THREE.Material;
      if (Array.isArray(mat) || (m as any).morphTexture || o.onBeforeRender !== defOBR || !isIdentity(o.matrixWorld)) return;
      // transparent kinds stay per chunk: three interleaves them with other transparent draws by each chunk's depth,
      // and additive-under-alpha is order dependent (night diff 1 % when consolidated)
      if (mat.transparent) return;
      if ((mat as THREE.ShaderMaterial).isShaderMaterial && !/instanceMatrix/.test((mat as THREE.ShaderMaterial).vertexShader)) return;
      if (inInterior(o)) return;
      const g = m.geometry;
      let key = `${mat.id}|${o.receiveShadow}|${o.renderOrder}|${o.layers.mask}|${g.index ? sigOf(g.index) : 0}|${g.drawRange.start},${g.drawRange.count}|${m.instanceColor ? 'c' : ''}|${idOf(o.parent ?? o)}`;
      for (const name of Object.keys(g.attributes).sort()) {
        const a = g.attributes[name] as any;
        if (a.isInstancedBufferAttribute) { if (a.isInterleavedBufferAttribute) return; key += `|i:${name}:${a.itemSize}:${a.array.constructor.name}:${a.meshPerAttribute}`; }
        else key += `|${name}:${sigOf(a)}`;
      }
      if (g.groups.length) key += `|g${g.groups.length}`;
      let l = groups.get(key);
      if (!l) groups.set(key, l = []);
      l.push(m);
    });
    const keep = new Set<string>();
    for (const [key, chunks] of groups) {
      if (chunks.length < 2) continue;
      const old = this.byKey.get(key);
      if (old && old.chunks.length === chunks.length && old.chunks.every((c, i) => c === chunks[i])) { keep.add(key); continue; }
      if (old) this.drop(old);
      this.byKey.set(key, this.make(key, chunks));
      keep.add(key);
    }
    for (const [key, k] of this.byKey) if (!keep.has(key)) this.drop(k);
    this.kinds = [...this.byKey.values()];
    let n = 0, mb = 0;
    for (const k of this.kinds) { n += k.chunks.length; for (const c of k.ch) mb += c.dst.array.byteLength; }
    staticBatch.kinds = this.kinds.length; staticBatch.chunks = n; staticBatch.mbInstance = Math.round(mb / 1e4) / 100;
  }

  /** these nodes thawed: rebuild only the kinds they were part of */
  without(gone: Set<THREE.Object3D>) {
    this.restore();
    let hit = false;
    for (const k of [...this.byKey.values()]) {
      if (!k.chunks.some((c) => gone.has(c))) continue;
      const left = k.chunks.filter((c) => !gone.has(c) && c.count > 0); hit = true;
      this.drop(k);
      if (left.length > 1) this.byKey.set(k.key, this.make(k.key, left));
    }
    if (!hit) return;
    this.kinds = [...this.byKey.values()];
    let n = 0; for (const k of this.kinds) n += k.chunks.length;
    staticBatch.kinds = this.kinds.length; staticBatch.chunks = n;
  }

  private make(key: string, chunks: IM[]): Kind {
    const ref = chunks[0], g0 = ref.geometry;
    let cap = 0;
    for (const c of chunks) cap += c.count;
    const geo = new THREE.BufferGeometry();
    geo.name = `batch:${ref.name.replace(/@.*$/, '')}`;
    if (g0.index) geo.setIndex(g0.index);
    for (const g of g0.groups) geo.addGroup(g.start, g.count, g.materialIndex);
    geo.setDrawRange(g0.drawRange.start, g0.drawRange.count);
    const ch: Channel[] = [];
    for (const name of Object.keys(g0.attributes)) {
      const a = g0.attributes[name] as any;
      if (!a.isInstancedBufferAttribute) { geo.setAttribute(name, a); continue; }
      const dst = new THREE.InstancedBufferAttribute(new a.array.constructor(cap * a.itemSize), a.itemSize, a.normalized, a.meshPerAttribute);
      dst.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, dst);
      ch.push({ src: (c) => c.geometry.attributes[name] as Attr, dst, size: a.itemSize });
    }
    const mesh = new THREE.InstancedMesh(geo, ref.material, cap);
    mesh.name = geo.name;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    ch.unshift({ src: (c) => c.instanceMatrix, dst: mesh.instanceMatrix, size: 16 });
    if (ref.instanceColor) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      ch.push({ src: (c) => c.instanceColor, dst: mesh.instanceColor, size: 3 });
    }
    mesh.count = 0;
    mesh.frustumCulled = false; // chunks are culled here
    mesh.castShadow = false; // the original chunks keep casting
    mesh.receiveShadow = ref.receiveShadow;
    mesh.renderOrder = ref.renderOrder;
    mesh.layers.mask = ref.layers.mask;
    mesh.customDepthMaterial = ref.customDepthMaterial;
    mesh.raycast = noRaycast;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    mesh.boundingSphere = new THREE.Sphere();
    mesh.userData.noSizeCull = true;
    this.group.add(mesh);
    const sph = new Float64Array(chunks.length * 4);
    chunks.forEach((c, i) => {
      if (!c.boundingSphere) c.computeBoundingSphere();
      _s.copy(c.boundingSphere!).applyMatrix4(c.matrixWorld);
      sph[i * 4] = _s.center.x; sph[i * 4 + 1] = _s.center.y; sph[i * 4 + 2] = _s.center.z; sph[i * 4 + 3] = _s.radius;
    });
    const n = chunks.length;
    if (this.tmp.length < n) { this.tmp = new Int32Array(n * 2); this.dist = new Float64Array(n * 2); }
    return { key, chunks, sph, mesh, ch, clutter: shadowElemSize(ref) < 2, set: new Int32Array(n), setN: -1, offs: new Int32Array(n), vers: new Float64Array(n), counts: new Int32Array(n), hid: new Uint8Array(n) };
  }

  private drop(k: Kind) {
    this.byKey.delete(k.key);
    k.mesh.removeFromParent();
    const geo = k.mesh.geometry;
    // release only the consolidated instance buffers (+ VAO); the shared base buffers stay alive for the chunks
    for (const name of Object.keys(geo.attributes)) if (!(geo.attributes[name] as any).isInstancedBufferAttribute) geo.deleteAttribute(name);
    geo.setIndex(null);
    geo.dispose();
    k.mesh.dispose();
  }

  private version(k: Kind, c: IM) {
    let v = c.count * 1e6;
    for (const ch of k.ch) { const a = ch.src(c); if (a) v += a.version; }
    return v;
  }

  private copy(k: Kind, i: number, off: number) {
    const c = k.chunks[i], n = c.count;
    for (const ch of k.ch) {
      const a = ch.src(c);
      if (a) ch.dst.array.set((a.array as Float32Array).subarray(0, n * ch.size), off * ch.size);
      ch.dst.addUpdateRange(off * ch.size, n * ch.size);
      ch.dst.needsUpdate = true;
    }
    k.offs[i] = off; k.counts[i] = n; k.vers[i] = this.version(k, c);
  }

  /** Main pass (scene.onBeforeRender): pick visible chunks, repack when needed, hide the originals. */
  main(camera: THREE.Camera) {
    this.restore();
    const kinds = this.kinds;
    if (!kinds.length) return;
    if (!staticBatch.enabled || camera !== this.camera) { for (const k of kinds) k.mesh.visible = false; return; }
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _f.setFromProjectionMatrix(_m, camera.coordinateSystem, (camera as any).reversedDepth);
    const cx = camera.matrixWorld.elements[12], cy = camera.matrixWorld.elements[13], cz = camera.matrixWorld.elements[14];
    let draws = 0, replaced = 0, skipped = 0;
    const cd = staticBatch.clutterDist;
    for (let q = 0; q < kinds.length; q++) {
      const k = kinds[q], ch = k.chunks, s = k.sph, tmp = this.tmp, dist = this.dist;
      const additive = (k.mesh.material as THREE.Material).transparent;
      const limit = k.clutter && cd < Infinity;
      let n = 0;
      for (let i = 0; i < ch.length; i++) {
        const c = ch[i];
        if (c.count <= 0 || !effVisible(c, this.scene)) continue;
        _s.center.set(s[i * 4], s[i * 4 + 1], s[i * 4 + 2]); _s.radius = s[i * 4 + 3];
        if (!_f.intersectsSphere(_s)) continue;
        if (limit && Math.hypot(s[i * 4] - cx, s[i * 4 + 1] - cy, s[i * 4 + 2] - cz) - s[i * 4 + 3] > cd) { skipped++; continue; }
        tmp[n] = i;
        dist[n] = additive ? 0 : (s[i * 4] - cx) ** 2 + (s[i * 4 + 1] - cy) ** 2 + (s[i * 4 + 2] - cz) ** 2;
        n++;
      }
      // opaque: near chunks first (early-z, as three's per-chunk front-to-back sort did)
      for (let i = 1; i < n; i++) { const t = tmp[i], d = dist[i]; let j = i - 1; while (j >= 0 && dist[j] > d) { tmp[j + 1] = tmp[j]; dist[j + 1] = dist[j]; j--; } tmp[j + 1] = t; dist[j + 1] = d; }
      let same = n === k.setN;
      for (let i = 0; same && i < n; i++) if (tmp[i] !== k.set[i]) same = false;
      if (!same) {
        let off = 0;
        for (let i = 0; i < n; i++) { const ci = tmp[i]; k.set[i] = ci; this.copy(k, ci, off); off += k.counts[ci]; }
        k.setN = n; k.mesh.count = off;
        staticBatch.repacks++;
        this.bound(k);
      } else {
        for (let i = 0; i < n; i++) {
          const ci = tmp[i], c = ch[ci];
          if (this.version(k, c) === k.vers[ci]) continue;
          if (c.count !== k.counts[ci]) { k.setN = -1; break; } // size changed: full repack next frame
          this.copy(k, ci, k.offs[ci]);
          staticBatch.patches++;
        }
      }
      k.mesh.visible = k.mesh.count > 0;
      if (k.mesh.visible) { draws++; replaced += n; }
      for (let i = 0; i < ch.length; i++) { const c = ch[i]; if (c.visible) { c.visible = false; this.hidden.push(c); } }
    }
    staticBatch.draws = draws; staticBatch.replaced = replaced; staticBatch.clutterSkipped = skipped;
  }

  /** union sphere of the packed chunks (three sorts by it) */
  private bound(k: Kind) {
    const b = k.mesh.boundingSphere!, s = k.sph;
    b.makeEmpty();
    for (let i = 0; i < k.setN; i++) { const ci = k.set[i]; _s.center.set(s[ci * 4], s[ci * 4 + 1], s[ci * 4 + 2]); _s.radius = s[ci * 4 + 3]; b.union(_s); }
  }

  /** Give the originals back (before the shadow walk and after the render). */
  restore() {
    const h = this.hidden;
    for (let i = 0; i < h.length; i++) h[i].visible = true;
    h.length = 0;
  }

  /** Kill switch off: originals render as before, consolidated meshes stay hidden. */
  get active() { return staticBatch.enabled && this.kinds.length > 0; }
}
