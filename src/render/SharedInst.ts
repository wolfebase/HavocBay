import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from './Mats';
import { calmOn, laneCalm, RingCalm } from './RingCalm';
import { beamCalm, columnCalm } from './BeamCalm';

/**
 * SharedInst - one shared InstancedMesh per kind of small repeated thing (marker rings, discs, beams, arrows, cones,
 * boxes, poles, spheres) for the WHOLE game. 30 features with their own ring mesh = 30 draw calls; through SharedInst
 * all rings in the city are ONE draw call.
 *
 * USAGE (copy this):
 *
 *   import { inst } from '../render/SharedInst';
 *
 *   // in the constructor / build(): one handle per marker. Positions are WORLD positions.
 *   this.ring = inst.add('ring', { x: 120, y: 0.05, z: -40, scale: 2, color: 0xffd23e, owner: this.group });
 *
 *   // in update(): move / recolour / show / hide. Cheap, call as often as you like.
 *   this.ring.set(120, 0.05, -40, 2 * pulse);         // x, y, z, scale (uniform) [, rotY]
 *   this.ring.setColor(done ? 0x3cdc5a : 0xffd23e);
 *   this.ring.setVisible(active);
 *
 *   // when the feature is rebuilt or removed:
 *   this.ring.remove();
 *
 *  - owner (optional, recommended): your feature's group. The instance is hidden whenever the owner is not shown
 *    (owner or any parent has visible = false, or it was removed from the scene), so your existing culling still works.
 *  - Kinds (base size 1 m; use scale / sx sy sz):
 *      ring   flat glowing ring lying on the ground (outer radius 1, inner 0.78; the line is never wider than ~1 m), unlit
 *      ringThin  the same with inner radius 0.86
 *      disc   flat glowing disc on the ground (radius 1), unlit, 60 % solid (paint on the road)
 *      shadow soft see-through dark patch on the ground (radius 1): the only kind for drawn shadows and dark spots
 *      beam   vertical glowing column (radius 1, height 1, base at y), unlit, see-through - use sy for height
 *      arrow  glowing cone pointing DOWN (radius 1, height 1, tip at y), unlit
 *      hoop   upright glowing torus to fly / drive through (radius 1, tube 0.06, faces +z; rotY turns it), unlit
 *      hoopThick the same with tube 0.1
 *      hoopEmber the same shape, lit, with an orange-gold glow (checkpoint rings)
 *      orb    glowing sphere (radius 1), unlit
 *      box    lit box (1 x 1 x 1, centred on x y z)
 *      pole   lit cylinder (radius 1, height 1, base at y)
 *      cone   lit cone (radius 1, height 1, base at y, tip up)
 *      sphere lit sphere (radius 1)
 *  - Your own repeated prop: inst.defineKind('crate', geometry, mats.std({ color: 0x8a6a40 })) once, then inst.add('crate', ...).
 *  - Instances never cast shadows and are not hit by raycasts (bullets go through markers).
 *  - Do NOT add the handle's mesh to your group: SharedInst owns the meshes (they live at scene level).
 */

export type InstKind = 'ring' | 'ringThin' | 'hoopThick' | 'hoopEmber' | 'disc' | 'shadow' | 'beam' | 'arrow' | 'hoop' | 'orb' | 'box' | 'pole' | 'cone' | 'sphere' | (string & {});

export interface InstOpts {
  x?: number; y?: number; z?: number;
  /** uniform scale (default 1) */
  scale?: number;
  sx?: number; sy?: number; sz?: number;
  /** rotation around the vertical axis, radians */
  rotY?: number;
  /** per-instance colour (default white) */
  color?: THREE.ColorRepresentation;
  /** hide the instance whenever this object is not shown */
  owner?: THREE.Object3D | null;
  visible?: boolean;
}

interface Kind {
  name: string;
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  renderOrder: number;
  mesh: THREE.InstancedMesh | null;
  cap: number;
  recs: InstHandle[];
  dirty: boolean;
  /** flat ground marker with the per-instance hbIdle attribute (RingCalm) */
  calm?: boolean;
  /** upright light column, thin and short while its feature is idle (BeamCalm) */
  column?: boolean;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _hsl = { h: 0, s: 0, l: 0 };
const noRaycast = () => {};

/** Radius-1 ground disc, solid to 40 % and fading to nothing at the rim (alpha in the vertex colours). */
function softDisc() {
  const g = new THREE.RingGeometry(0, 1, 32, 5); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position, c = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    const t = Math.min(1, Math.max(0, (1 - Math.hypot(p.getX(i), p.getZ(i))) / 0.6));
    c.set([1, 1, 1, t * t * (3 - 2 * t)], i * 4);
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 4));
  (g.userData as { shared?: boolean }).shared = true;
  return g;
}

export class InstHandle {
  /** world matrix (column-major, 16 floats) */
  readonly m = new Float32Array(16);
  r = 1; g = 1; b = 1;
  visible = true;
  /** false: an instance of a batch that never got a matrix. Not drawn: it would lie at (0, 0), in the middle of a crossing. */
  placed = true;
  private badWarned = false;
  removed = false;
  /** 1 = its feature is idle: the part on a driving lane is drawn thin and faint (RingCalm) */
  idle = 0;
  /** seconds the owner has been detached from the scene; after 30 s the handle is parked (out of the per-frame list) */
  detachedT = 0;
  /** parked: owner left the scene (feature torn down or its group removed). Revived when the owner is back in the
   *  scene or when the handle is used again. */
  parked = false;
  constructor(readonly kind: Kind, public owner: THREE.Object3D | null) {}

  /** Position (world), uniform scale, rotation around Y. */
  set(x: number, y: number, z: number, scale = 1, rotY = 0) { return this.setTRS(x, y, z, scale, scale, scale, rotY); }
  /** Position (world), per-axis scale, rotation around Y. */
  setTRS(x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rotY = 0) {
    _q.setFromAxisAngle(_up, rotY);
    _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    return this.setMatrix(_m);
  }
  /** Any world matrix. */
  setMatrix(m: THREE.Matrix4) {
    if (this.parked) this.wake();
    const e = m.elements, a = this.m;
    if (!Number.isFinite(e[0] + e[5] + e[10] + e[12] + e[13] + e[14])) { // a NaN breaks the bounds of the whole kind: keep the last good place
      if (!this.badWarned) { this.badWarned = true; console.warn(`[SharedInst] not a number in a matrix, ignored (owner: ${this.owner?.name || '?'})`); }
      return this;
    }
    let same = true;
    for (let i = 0; i < 16; i++) if (a[i] !== e[i]) { same = false; a[i] = e[i]; }
    if (!same || !this.placed) { this.placed = true; this.kind.dirty = true; }
    return this;
  }
  setColor(c: THREE.ColorRepresentation) {
    if (this.parked) this.wake();
    _c.set(c);
    if (_c.r !== this.r || _c.g !== this.g || _c.b !== this.b) { this.r = _c.r; this.g = _c.g; this.b = _c.b; this.kind.dirty = true; }
    return this;
  }
  setVisible(v: boolean) { if (this.parked) this.wake(); if (this.visible !== v) { this.visible = v; this.kind.dirty = true; } return this; }
  /** back into the per-frame list (internal) */
  wake() {
    if (!this.parked || this.removed) return;
    this.parked = false; this.detachedT = 0;
    this.kind.recs.push(this); this.kind.dirty = true;
  }
  /** Free the instance (call when your feature is rebuilt or removed). */
  remove() {
    if (this.removed) return;
    this.removed = true;
    if (this.parked) return; // not in the list
    const l = this.kind.recs, i = l.indexOf(this);
    if (i >= 0) { l[i] = l[l.length - 1]; l.pop(); }
    this.kind.dirty = true;
  }
}

/**
 * InstBatch - drop-in replacement for a feature's own small InstancedMesh of markers (same calls: setMatrixAt,
 * setColorAt, count, visible, instanceMatrix.needsUpdate ...), backed by SharedInst handles.
 *
 *   // before: this.rings = new THREE.InstancedMesh(new THREE.RingGeometry(1.7, 2.0, 32).rotateX(-Math.PI / 2), ringMat, 6);
 *   //         this.root.add(this.rings);
 *   // after (base = how your old geometry relates to the 1 m kind: here a ring of outer radius 2):
 *   this.rings = inst.batch('ring', 6, { owner: this.root, base: new THREE.Matrix4().makeScale(2, 2, 2) });
 *   // everything else stays: this.rings.setMatrixAt(i, m); this.rings.setColorAt(i, c); this.rings.visible = false; ...
 *
 * The matrices you pass are in the OWNER's space (like children of the group you used to add the mesh to), converted
 * with the owner's world matrix at the time of the call (owners that move need a setMatrixAt call after they move).
 */
export class InstBatch {
  readonly handles: InstHandle[] = [];
  private _visible = true;
  private _count: number;
  private base: THREE.Matrix4 | null;
  private owner: THREE.Object3D | null;
  private local = new Array<THREE.Matrix4>();
  name = ''; renderOrder = 0; frustumCulled = false; castShadow = false; receiveShadow = false;
  /** compatibility no-ops (the pool uploads what changed) */
  readonly instanceMatrix = { needsUpdate: false, setUsage(_u?: unknown) { return this; }, clearUpdateRanges() {}, addUpdateRange(_a?: number, _b?: number) {} };
  readonly instanceColor = { needsUpdate: false, setUsage(_u?: unknown) { return this; }, clearUpdateRanges() {}, addUpdateRange(_a?: number, _b?: number) {} };
  readonly userData: Record<string, unknown> = {};
  constructor(private pool: SharedInstPool, kind: InstKind, n: number, o: { owner?: THREE.Object3D | null; base?: THREE.Matrix4; color?: THREE.ColorRepresentation }) {
    this.base = o.base?.clone() ?? null; /* a copy: many callers pass their scratch matrix */ this.owner = o.owner ?? null; this._count = n;
    for (let i = 0; i < n; i++) { const h = pool.add(kind, { owner: this.owner, color: o.color ?? 0xffffff }); h.placed = false; this.handles.push(h); this.local.push(new THREE.Matrix4()); }
    pool.batches.add(this);
  }
  get count() { return this._count; }
  set count(v: number) { this._count = Math.max(0, Math.min(this.handles.length, v | 0)); this.applyVis(); }
  get visible() { return this._visible; }
  set visible(v: boolean) { if (this._visible !== v) { this._visible = v; this.applyVis(); } }
  private applyVis() { for (let i = 0; i < this.handles.length; i++) this.handles[i].setVisible(this._visible && i < this._count); }
  setMatrixAt(i: number, m: THREE.Matrix4) {
    const h = this.handles[i]; if (!h) return;
    this.local[i].copy(m);
    _m.copy(m);
    if (this.base) _m.multiply(this.base);
    // owner space -> world (owners of markers are almost always at the origin; then this is a no-op)
    const o = this.owner;
    if (o && o.parent) { o.updateWorldMatrix(true, false); if (!isIdentity(o.matrixWorld)) _m.premultiply(o.matrixWorld); }
    h.setMatrix(_m);
  }
  getMatrixAt(i: number, m: THREE.Matrix4) { return m.copy(this.local[i] ?? m.identity()); }
  setColorAt(i: number, c: THREE.Color) { this.handles[i]?.setColor(c); }
  getColorAt(i: number, c: THREE.Color) { const h = this.handles[i]; return h ? c.setRGB(h.r, h.g, h.b) : c; }
  computeBoundingSphere() {}
  dispose() { for (const h of this.handles) h.remove(); this.pool.batches.delete(this); }
  removeFromParent() { return this; }
}

function isIdentity(m: THREE.Matrix4) {
  const e = m.elements;
  return e[0] === 1 && e[5] === 1 && e[10] === 1 && e[15] === 1 && e[12] === 0 && e[13] === 0 && e[14] === 0 && e[1] === 0 && e[2] === 0 && e[4] === 0 && e[6] === 0 && e[8] === 0 && e[9] === 0;
}

export class SharedInstPool {
  readonly batches = new Set<InstBatch>();
  private kinds = new Map<string, Kind>();
  private scene: THREE.Scene | null = null;
  /** per frame: owner -> shown? */
  private ownerVis = new Map<THREE.Object3D, boolean>();
  private ownerPrev = new Map<THREE.Object3D, boolean>();
  private rootedMap = new Map<THREE.Object3D, boolean>();
  stats = { kinds: 0, instances: 0, drawn: 0, repacks: 0, orphans: 0, parked: 0 };
  /** owner -> its parked handles + when they were parked (performance.now ms) */
  private parkedBy = new Map<THREE.Object3D, { t: number; hs: InstHandle[] }>();
  private parkCheckT = 0;

  constructor() { this.defineBuiltins(); }

  /** Register your own repeated prop once (geometry at base size, material from mats). */
  defineKind(name: string, geo: THREE.BufferGeometry, mat: THREE.Material, renderOrder = 0) {
    if (this.kinds.has(name)) return;
    this.kinds.set(name, { name, geo, mat, renderOrder, mesh: null, cap: 0, recs: [], dirty: true });
  }

  hasKind(name: string) { return this.kinds.has(name); }

  /** Owners destroyed for good (phone feature streaming teardown): drop their batches, instances and parked handles now
   *  instead of parking them for 10 min (a streamed feature comes back as a new object, never the old owner). */
  dropOwners(gone: Set<THREE.Object3D>): number {
    let n = 0;
    for (const b of [...this.batches]) { const o = (b as unknown as { owner: THREE.Object3D | null }).owner; if (o && gone.has(o)) b.dispose(); }
    for (const k of this.kinds.values()) for (const h of [...k.recs]) if (h.owner && gone.has(h.owner)) { h.remove(); n++; }
    for (const [o, e] of [...this.parkedBy]) if (gone.has(o)) { for (const h of e.hs) h.removed = true; this.parkedBy.delete(o); }
    for (const m of [this.ownerVis, this.ownerPrev, this.rootedMap]) for (const o of [...m.keys()]) if (gone.has(o)) m.delete(o);
    return n;
  }

  /** New instance; see the usage block at the top of this file. */
  add(kind: InstKind, o: InstOpts = {}): InstHandle {
    // a near-black disc is somebody's shadow: 'disc' would paint an opaque black hole on the road
    if (kind === 'disc' && o.color !== undefined && _c.set(o.color).getHSL(_hsl).l < 0.012) kind = 'shadow';
    let k = this.kinds.get(kind);
    if (!k) { console.warn(`[SharedInst] unknown kind "${kind}" - using box`); k = this.kinds.get('box')!; }
    const h = new InstHandle(k, o.owner ?? null);
    const s = o.scale ?? 1;
    h.setTRS(o.x ?? 0, o.y ?? 0, o.z ?? 0, o.sx ?? s, o.sy ?? s, o.sz ?? s, o.rotY ?? 0);
    if (o.color !== undefined) h.setColor(o.color);
    if (o.visible === false) h.visible = false;
    if (k.column) h.idle = 1;
    k.recs.push(h);
    k.dirty = true;
    return h;
  }

  /**
   * Hook into the scene: the pool syncs from scene.onBeforeRender, once per animation frame - i.e. after every
   * system's update, right before three walks the scene - so it works without a registered system (phone build).
   * Found automatically from the first owner that is in a scene; the SharedInst system also attaches game.gfx.scene.
   */
  private hooked: THREE.Scene | null = null;
  private lastTick = -1;
  private lastT = 0;
  attach(scene: THREE.Scene) {
    if (this.hooked === scene) return;
    this.hooked = scene; this.scene = scene;
    for (const k of this.kinds.values()) if (k.mesh && k.mesh.parent !== scene) scene.add(k.mesh);
    const self = this, prev = scene.onBeforeRender;
    scene.onBeforeRender = function (this: THREE.Scene, ...a: Parameters<THREE.Scene['onBeforeRender']>) {
      if (rafTick !== self.lastTick) {
        self.lastTick = rafTick;
        const now = performance.now(), dt = self.lastT ? Math.min(0.25, (now - self.lastT) / 1000) : 0;
        self.lastT = now;
        try { self.sync(scene, dt); } catch (e) { if (!self.syncErr) { self.syncErr = true; console.warn('[SharedInst] sync failed', e); } }
      }
      return prev.apply(this, a);
    };
  }
  private syncErr = false;
  /** called from the rAF tick until a scene is found */
  findScene() {
    if (this.hooked) return;
    for (const k of this.kinds.values()) for (const h of k.recs) {
      let p = h.owner; while (p && p.parent) p = p.parent;
      if (p && (p as THREE.Scene).isScene) { this.attach(p as THREE.Scene); return; }
    }
  }

  /** Per frame (from the scene hook): owner visibility, auto-remove of orphans, repack of changed kinds. */
  sync(scene: THREE.Scene, dt: number) {
    this.scene = scene;
    // owner visibility, once per owner per frame
    const ov = this.ownerVis, prev = this.ownerPrev;
    prev.clear(); for (const [o, v] of ov) prev.set(o, v);
    ov.clear();
    const rooted = this.rootedMap; rooted.clear();
    let inst = 0, drawn = 0, orphans = 0;
    for (const k of this.kinds.values()) {
      const recs = k.recs;
      inst += recs.length;
      for (let i = 0; i < recs.length; i++) {
        const h = recs[i], o = h.owner;
        if (!o) continue;
        let v = ov.get(o);
        if (v === undefined) {
          v = true; let p: THREE.Object3D | null = o;
          while (p && p !== scene) { if (!p.visible) v = false; p = p.parent; }
          ov.set(o, v); rooted.set(o, !!p);
        }
        if (prev.get(o) !== v) k.dirty = true;
        // owner not in the scene: hidden; after 30 s parked out of this list (revived when the owner comes back)
        if (rooted.get(o)) h.detachedT = 0;
        else if ((h.detachedT += dt) > 30) {
          recs[i] = recs[recs.length - 1]; recs.pop(); i--;
          h.parked = true; k.dirty = true; orphans++;
          let e = this.parkedBy.get(o); if (!e) { e = { t: performance.now(), hs: [] }; this.parkedBy.set(o, e); }
          e.hs.push(h);
        }
      }
      if (k.dirty) { this.repack(k); k.dirty = false; }
      if (k.mesh) drawn += k.mesh.count;
    }
    this.stats.instances = inst; this.stats.drawn = drawn; this.stats.kinds = this.kinds.size; this.stats.orphans += orphans;
    // every 2 s: parked owners back in the scene -> revive; parked for 10 min -> forget (the feature is gone)
    if ((this.parkCheckT += dt) > 2 && this.parkedBy.size) {
      this.parkCheckT = 0;
      const now = performance.now();
      let parked = 0;
      for (const [o, e] of this.parkedBy) {
        let p: THREE.Object3D | null = o; while (p && p !== scene) p = p.parent;
        if (p) { for (const h of e.hs) h.wake(); this.parkedBy.delete(o); continue; }
        if (now - e.t > 600000) { this.parkedBy.delete(o); continue; }
        parked += e.hs.length;
      }
      this.stats.parked = parked;
    }
  }

  private repack(k: Kind) {
    this.stats.repacks++;
    const recs = k.recs, ov = this.ownerVis;
    let n = 0;
    for (let i = 0; i < recs.length; i++) { const h = recs[i]; if (h.visible && h.placed && (!h.owner || ov.get(h.owner) !== false)) n++; }
    if (n === 0) { if (k.mesh) { k.mesh.count = 0; k.mesh.visible = false; } return; }
    if (!k.mesh || n > k.cap) this.grow(k, n);
    const mesh = k.mesh!;
    const ma = mesh.instanceMatrix.array as Float32Array, ca = mesh.instanceColor!.array as Float32Array;
    const ia = k.calm ? k.geo.attributes.hbIdle as THREE.InstancedBufferAttribute : null;
    let j = 0;
    for (let i = 0; i < recs.length; i++) {
      const h = recs[i];
      if (!h.visible || !h.placed || (h.owner && ov.get(h.owner) === false)) continue;
      ma.set(h.m, j * 16);
      ca[j * 3] = h.r; ca[j * 3 + 1] = h.g; ca[j * 3 + 2] = h.b;
      if (ia) ia.array[j] = h.idle;
      j++;
    }
    mesh.count = n;
    mesh.visible = true;
    if (ia) { ia.clearUpdateRanges(); ia.addUpdateRange(0, n); ia.needsUpdate = true; }
    mesh.instanceMatrix.clearUpdateRanges(); mesh.instanceMatrix.addUpdateRange(0, n * 16); mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.clearUpdateRanges(); mesh.instanceColor!.addUpdateRange(0, n * 3); mesh.instanceColor!.needsUpdate = true;
  }

  private grow(k: Kind, need: number) {
    let cap = Math.max(64, k.cap);
    while (cap < need) cap *= 2;
    const old = k.mesh;
    if (k.calm) k.geo.setAttribute('hbIdle', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.InstancedMesh(k.geo, k.mat, cap);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.name = 'shared-inst:' + k.name;
    mesh.frustumCulled = false; // spans the whole map; instances are culled by owner visibility instead
    mesh.castShadow = false;
    mesh.receiveShadow = !(k.mat as THREE.MeshBasicMaterial).isMeshBasicMaterial;
    mesh.renderOrder = k.renderOrder;
    mesh.raycast = noRaycast;
    mesh.matrixAutoUpdate = false;
    // keep every culler / optimiser away from it (they would use stale bounds or freeze it)
    Object.assign(mesh.userData, { dynamic: true, noCull: true, noSizeCull: true, noLod: true, noCast: true, alwaysMatrix: true, keepLight: true });
    mesh.count = 0;
    if (old) { old.parent?.remove(old); old.dispose(); }
    this.scene?.add(mesh);
    k.mesh = mesh; k.cap = cap;
  }

  private defineBuiltins() {
    const glow = (side: THREE.Side = THREE.DoubleSide) => mats.basic({ color: 0xffffff, transparent: true, opacity: 0.9, side, depthWrite: false });
    // Ring lines keep a road-paint width at any radius (0.9 m, 1.5 m at 150 m): a ring scaled to 150 m used to be a 33 m wide
    // sheet of colour over whole streets.
    const line = () => {
      const m = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false });
      m.onBeforeCompile = (s) => {
        s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
          #ifdef USE_INSTANCING
          { float hbS = max(length(instanceMatrix[0].xyz), 0.001), hbR = length(position.xz);
            if (hbR < 0.99) transformed.xz *= max(hbR, 1.0 - (0.9 + 0.004 * hbS) / hbS) / hbR; }
          #endif`);
      };
      m.customProgramCacheKey = () => 'inst-ring-line';
      return calmOn ? laneCalm(m, true) : m;
    };
    const ring = new THREE.RingGeometry(0.78, 1, 48); ring.rotateX(-Math.PI / 2);
    const ringThin = new THREE.RingGeometry(0.86, 1, 48); ringThin.rotateX(-Math.PI / 2);
    const disc = new THREE.CircleGeometry(1, 32); disc.rotateX(-Math.PI / 2);
    const beam = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true); beam.translate(0, 0.5, 0);
    const arrow = new THREE.ConeGeometry(1, 1, 12); arrow.rotateX(Math.PI); arrow.translate(0, 0.5, 0);
    const hoop = new THREE.TorusGeometry(1, 0.06, 8, 40);
    const hoopThick = new THREE.TorusGeometry(1, 0.1, 8, 40);
    const orb = new THREE.SphereGeometry(1, 16, 12);
    const box = new THREE.BoxGeometry(1, 1, 1);
    const pole = new THREE.CylinderGeometry(1, 1, 1, 12); pole.translate(0, 0.5, 0);
    const cone = new THREE.ConeGeometry(1, 1, 12); cone.translate(0, 0.5, 0);
    const sphere = new THREE.SphereGeometry(1, 16, 12);
    for (const gg of [ring, ringThin, disc, beam, arrow, hoop, hoopThick, orb, box, pole, cone, sphere]) (gg.userData as any).shared = true;
    this.defineKind('ring', ring, line(), 4);
    this.defineKind('ringThin', ringThin, line(), 4);
    const paint = { color: 0xffffff, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false }; // the asphalt shows through
    this.defineKind('disc', disc, calmOn ? laneCalm(mats.uniqueBasic(paint), false) : mats.basic(paint), 4);
    if (calmOn) for (const n of ['ring', 'ringThin', 'disc']) this.kinds.get(n)!.calm = true;
    this.defineKind('shadow', softDisc(), mats.basic({ color: 0xffffff, transparent: true, opacity: 0.55, vertexColors: true, depthWrite: false }), 3);
    const glass = { color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false };
    this.defineKind('beam', beam, beamCalm ? columnCalm(mats.uniqueBasic(glass)) : mats.basic(glass), 4);
    if (beamCalm) { const k = this.kinds.get('beam')!; k.calm = k.column = true; }
    this.defineKind('arrow', arrow, mats.basic({ color: 0xffffff }));
    this.defineKind('hoop', hoop, glow(), 4);
    this.defineKind('hoopThick', hoopThick, glow(), 4);
    // lit, glowing orange-gold hoop (checkpoint rings of the stunt / rooftop / driving features); instance colour tints it
    this.defineKind('hoopEmber', hoop, mats.std({ color: 0xffffff, emissive: 0xff9f00, emissiveIntensity: 1, roughness: 0.4 }));
    this.defineKind('orb', orb, mats.basic({ color: 0xffffff }));
    this.defineKind('box', box, mats.std({ color: 0xffffff, roughness: 0.7 }));
    this.defineKind('pole', pole, mats.std({ color: 0xffffff, roughness: 0.6, metalness: 0.3 }));
    this.defineKind('cone', cone, mats.std({ color: 0xffffff, roughness: 0.7 }));
    this.defineKind('sphere', sphere, mats.std({ color: 0xffffff, roughness: 0.6 }));
  }

  /** A batch of n instances with the InstancedMesh-style API (see InstBatch). */
  batch(kind: InstKind, n: number, o: { owner?: THREE.Object3D | null; base?: THREE.Matrix4; color?: THREE.ColorRepresentation } = {}) { return new InstBatch(this, kind, n, o); }

  /** the flat ground markers (RingCalm) */
  *calmKinds() { for (const k of this.kinds.values()) if (k.calm) yield k; }

  /** debug / beacon */
  summary() { return [...this.kinds.values()].filter((k) => k.recs.length).map((k) => `${k.name}:${k.mesh?.count ?? 0}/${k.recs.length}`); }
}

export const inst = new SharedInstPool();
(globalThis as any).__inst = inst;

/** animation-frame counter: the scene hook syncs once per frame even when the scene is rendered several times */
let rafTick = 0;
if (typeof requestAnimationFrame === 'function') {
  const tick = () => { rafTick++; try { inst.findScene(); } catch { /* */ } requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

/** Desktop extras: attaches the pool to game.gfx.scene at boot, Mats audit every 5 s, debug(). (Sync runs from the scene hook.) */
export class SharedInst implements System {
  private auditT = 0;
  private calmT = 0;
  readonly calm: RingCalm;
  constructor(private game: Game) { this.calm = new RingCalm(game.gfx.scene); (game as any).sharedInst = this; inst.attach(game.gfx.scene); }
  update(dt: number) {
    if ((calmOn || beamCalm) && (this.calmT += dt) > 0.2) { this.calmT = 0; this.calm.tick(this.game.systems, inst.calmKinds()); }
    this.auditT += dt;
    if (this.auditT > 5) {
      this.auditT = 0;
      mats.audit((msg) => { const errs = (this.game as any).errors as string[]; if (!errs.includes(msg)) errs.push(msg); console.warn(msg); });
    }
  }
  debug() { return { active: true, visible: false, ...inst.stats, kinds: inst.summary(), mats: mats.size, matStats: { ...mats.stats } }; }
}
