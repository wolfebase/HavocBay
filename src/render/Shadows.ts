import { chunkCull } from './ChunkCull';
import * as THREE from 'three';

/**
 * Cascaded sun shadows built on three's native SunLight path (r187): every built-in lit material (Standard, Physical,
 * Lambert, Phong, Toon - including ones with custom onBeforeCompile hooks) samples the cascades automatically, so there is
 * no per-material setup to forget. We replace the stock 2-cascade SunLightShadow with an N-cascade version that has
 * hand-tuned split distances, rotation-stable bounding spheres snapped to texels, a long fade at the far end and
 * per-cascade bias scaling (cascade.w).
 */
export const CASCADES = 3;

let patched = false;
/** Must run before the first material compiles (Gfx calls it at module load). */
export function patchShadowChunks() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  let s = C.shadowmap_pars_fragment;
  const reps: [string, string][] = [
    ['#define SUN_LIGHT_CASCADES 2', `#define SUN_LIGHT_CASCADES ${CASCADES}`],
    ['sunLightShadow.shadowBias,', 'sunLightShadow.shadowBias * cascade.w,'],
    ['sunShadowMatrix[ cascadeOffset + i ] * shadowWorldPosition',
      'sunShadowMatrix[ cascadeOffset + i ] * vec4( vSunShadowWorldPosition.xyz + vSunShadowWorldNormal * ( sunLightShadow.shadowNormalBias * cascade.w ), 1.0 )'],
  ];
  for (const [a, b] of reps) {
    if (!s.includes(a)) { console.warn('[Shadows] chunk patch failed:', a); if (a.startsWith('#define')) return; continue; }
    s = s.replace(a, b);
  }
  C.shadowmap_pars_fragment = s;
}

const _lightOri = new THREE.Matrix4();
const _viewToLight = new THREE.Matrix4();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3();
const _center = new THREE.Vector3();
const _near = [0, 1, 2, 3].map(() => new THREE.Vector3());
const _far = [0, 1, 2, 3].map(() => new THREE.Vector3());
const _corners = [0, 1, 2, 3, 4, 5, 6, 7].map(() => new THREE.Vector3());

const _sphere = new THREE.Sphere();
const _box = new THREE.Box3();
const _im = new THREE.Matrix4();
const _sc = new THREE.Vector3();

/**
 * Shadow "element size" (m) of a caster: for instanced batches / merged dressing the per-ITEM footprint (sqrt of the
 * horizontal bbox area of one instance), not the whole chunk's bounding sphere - so a 256 m chunk of hydrants is still
 * recognised as tiny casters. World code may set `obj.userData.hbElem` (metres) explicitly; Infinity = always cast.
 */
export function shadowElemSize(o: THREE.Object3D): number {
  const ud = o.userData;
  if (typeof ud.hbElem === 'number') return ud.hbElem;
  let e = Infinity;
  const m = o as THREE.InstancedMesh;
  if (m.isInstancedMesh && m.count > 0) {
    const g = m.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    _box.copy(g.boundingBox!);
    m.getMatrixAt(0, _im);
    _sc.setFromMatrixScale(_im);
    const s = Math.max(_sc.x, _sc.y, _sc.z);
    e = Math.sqrt(Math.max(0, _box.max.x - _box.min.x) * Math.max(0, _box.max.z - _box.min.z)) * s;
  } else if (/^street-dress/.test(o.name)) e = 1.0; // merged small street furniture: near + mid cascades only
  // thin casters whose bbox footprint overstates them (an L-shaped signal arm, a lamp's outreach, rails, cables, vines):
  // their shadows are a few texels wide even in the mid cascade, so treat them by their stroke width
  const k = THIN.find(([re]) => re.test(kindName(o)));
  if (k) e = Math.min(e, k[1]);
  ud.hbElem = e;
  return e;
}

const THIN: [RegExp, number][] = [
  [/^prop:signal/, 0.6], [/^prop:lamp/, 0.5], [/^bridge-lamps/, 0.5], [/^rural-rail/, 0.4], [/^bridge-cables/, 0.3],
  [/^rural-vine/, 0.8], [/^palm-trunks|^isle-palm-trunks|^tree-trunks|^isle-tree-trunks/, 0.9],
];
/** name of the batch an object belongs to (world chunks are `${kind}@${x,z}` under a group named after the kind) */
function kindName(o: THREE.Object3D): string { return (o.name || o.parent?.name || '').replace(/@.*$/, ''); }

/** Shadow-caster culling frustum that can also drop small casters (peds, props, cars) or everything (skipped update). */
class CasterFrustum extends THREE.Frustum {
  minRadius = 0;
  /** casters whose element size (shadowElemSize) is below this are skipped in this cascade */
  minElem = 0;
  skipAll = false;
  intersectsObject(o: THREE.Object3D): boolean {
    if (this.skipAll) return false;
    if (this.minElem > 0 && shadowElemSize(o) < this.minElem) return false;
    const ob = o as any;
    let bs: THREE.Sphere | null;
    if (ob.boundingSphere !== undefined) { if (ob.boundingSphere === null) ob.computeBoundingSphere(); bs = ob.boundingSphere; }
    else { const g = ob.geometry as THREE.BufferGeometry; if (g.boundingSphere === null) g.computeBoundingSphere(); bs = g.boundingSphere; }
    if (!bs) return true;
    _sphere.copy(bs).applyMatrix4(o.matrixWorld);
    if (_sphere.radius < this.minRadius) return false;
    return this.intersectsSphere(_sphere);
  }
}

/** Casters smaller than this (bounding radius, m) are skipped per cascade: the mid cascade (~23-87 m) ignores peds and
 *  props, the far one cars too. */
const MIN_CASTER = [0, 1.2, 3.2];
/**
 * Instanced / merged casters whose per-item footprint (m) is below this are skipped per cascade. Mid cascade (~23-87 m)
 * drops hydrants / bollards / meters / cones / poles / signals / lamps / trunks; far cascade (texel ~0.3-0.4 m) also
 * drops small trees, roof boxes, benches, street dressing - their shadows there are sub-texel lines that only shimmer.
 */
const MIN_ELEM = [0, 1.0, 3.5];

/** Split distances as fractions of maxDistance (cascade i covers splits[i]..splits[i+1]). */
const SPLITS = [0, 0.065, 0.25, 1.0];
/** Fraction of each cascade's depth range that cross-fades into the next one (last one fades to unshadowed). */
const FADE = [0.18, 0.15, 0.3];
/** mid / far cascades render a slightly larger square than the slice needs, so a moving camera can reuse them */
const REUSE_MARGIN = 0.12;

export class CascadedSunShadow extends THREE.LightShadow<THREE.OrthographicCamera> {
  readonly isSunLightShadow = true;
  /** metres of view distance covered by shadows */
  maxDistance = 350;
  /** world size of one texel in cascade 0 that gets bias scale 1 */
  biasTexel = 0.05;
  private cams: THREE.OrthographicCamera[] = [];
  private mats: THREE.Matrix4[] = [];
  private frs: CasterFrustum[] = [];
  private _cascadeData: THREE.Vector4[] = [];
  /** the far cascade is re-rendered every Nth frame (sooner if the camera turns / moves / the light moves) */
  farEvery = 4;
  /** the mid cascade is re-rendered every Nth frame while the camera is (nearly) still */
  midEvery = 2;
  /** bit i set: the current shadow render keeps last frame's cascade i (map + matrix; see installPartialClear) */
  skipMask = 0;
  /** external hold: bit i set = keep cascade i's last map (e.g. camera inside a closed room: only cascade 0 is sampled) */
  holdMask = 0;
  get skippingFar() { return (this.skipMask & (1 << (CASCADES - 1))) !== 0; }
  /** optional walk hooks (scene-graph diet): called around the shadow render and before each cascade's walk */
  hooks: { shadowBegin(): void; cascade(f: THREE.Frustum): void; shadowEnd(): void } | null = null;
  private frameN = 0;
  /** per cascade, this frame's required slice: light-space centre x, y, sphere radius, min z, begin, end */
  private need = Array.from({ length: CASCADES }, () => new Float64Array(6));
  /** per cascade, what its kept map covers: centre x, y, usable radius, min caster-depth z, caster ceiling */
  private done = Array.from({ length: CASCADES }, () => new Float64Array(5));
  private lastFrame = new Array<number>(CASCADES).fill(-1);
  private lastLight = Array.from({ length: CASCADES }, () => new THREE.Vector3());
  private _fwd = new THREE.Vector3();

  constructor() {
    super(new THREE.OrthographicCamera(-5, 5, 5, -5, 0.5, 500));
    const self = this as any;
    this.mapSize.set(2048, 2048);
    self._viewportCount = CASCADES;
    self._frameExtents.set(CASCADES, 1);
    self._viewports.length = 0;
    for (let i = 0; i < CASCADES; i++) {
      this.cams.push(new THREE.OrthographicCamera());
      this.mats.push(new THREE.Matrix4());
      const f = new CasterFrustum();
      f.minRadius = MIN_CASTER[Math.min(i, MIN_CASTER.length - 1)];
      f.minElem = MIN_ELEM[Math.min(i, MIN_ELEM.length - 1)];
      this.frs.push(f);
      this._cascadeData.push(new THREE.Vector4(0, 0, 0, 1));
      self._viewports.push(new THREE.Vector4());
    }
  }

  getCamera(i = 0) { return this.cams[i]; }
  private _camPos = new THREE.Vector3();
  getMatrix(i = 0) { return this.mats[i]; }
  getFrustum(i = 0) { this.hooks?.cascade(this.frs[i]); return this.frs[i]; }
  /** cascade i's caster frustum without triggering the walk hooks */
  casterFrustum(i = 0) { return this.frs[i]; }
  /** Resize the atlas tiles (quality setting). */
  setMapSize(n: number) {
    if (this.mapSize.x === n) return;
    this.mapSize.set(n, n);
    this.map?.dispose();
    this.map = null;
  }

  updateMatrices(light: THREE.Light, viewCamera?: THREE.Camera) {
    if (!viewCamera) return;
    const vc = viewCamera as THREE.PerspectiveCamera;
    const self = this as any;
    const vps: THREE.Vector4[] = self._viewports;
    const inset = Math.min(0.25, (Math.ceil(this.radius) + 2) / this.mapSize.x);
    for (let i = 0; i < CASCADES; i++) vps[i].set(i + inset, inset, 1 - 2 * inset, 1 - 2 * inset);
    const res = this.mapSize.x * (1 - 2 * inset);

    const cNear = vc.near;
    const cFar = Math.max(cNear + 1, Math.min(this.maxDistance, vc.far));
    _dir.setFromMatrixPosition(light.matrixWorld).negate().normalize();
    _up.set(0, 1, 0);
    if (Math.abs(_up.dot(_dir)) > 0.99) _up.set(0, 0, 1);
    _lightOri.lookAt(_center.set(0, 0, 0), _dir, _up);
    _viewToLight.copy(_lightOri).transpose().multiply(vc.matrixWorld);

    const last = CASCADES - 1;
    vc.getWorldDirection(this._fwd);
    this._camPos.setFromMatrixPosition(vc.matrixWorld);
    const fn = this.frameN++;

    const inv = vc.projectionMatrixInverse;
    let maxZ = -Infinity;
    for (let i = 0; i < 4; i++) {
      const x = i === 0 || i === 1 ? 1 : -1, y = i === 0 || i === 3 ? 1 : -1;
      const n = _near[i].set(x, y, -1).applyMatrix4(inv);
      _far[i].copy(n).multiplyScalar(cFar / cNear);
      n.applyMatrix4(_viewToLight);
      _far[i].applyMatrix4(_viewToLight);
      maxZ = Math.max(maxZ, n.z, _far[i].z);
    }
    maxZ += 260; // caster ceiling: tallest towers outside the view still cast into it
    const sNear = 0.5;
    // 1) every cascade's required light-space bounding sphere this frame (cheap: 8 corners each)
    for (let i = 0; i < CASCADES; i++) {
      const end = cNear + (cFar - cNear) * SPLITS[i + 1];
      const begin = i === 0 ? cNear : cNear + (cFar - cNear) * SPLITS[i] - FADE[i - 1] * (cFar - cNear) * (SPLITS[i] - SPLITS[i - 1]);
      const a0 = (begin - cNear) / (cFar - cNear), a1 = (end - cNear) / (cFar - cNear);
      let cx = 0, cy = 0, cz = 0;
      for (let j = 0; j < 4; j++) {
        _corners[j * 2].lerpVectors(_near[j], _far[j], a0);
        _corners[j * 2 + 1].lerpVectors(_near[j], _far[j], a1);
        cx += _corners[j * 2].x + _corners[j * 2 + 1].x; cy += _corners[j * 2].y + _corners[j * 2 + 1].y; cz += _corners[j * 2].z + _corners[j * 2 + 1].z;
      }
      cx /= 8; cy /= 8; cz /= 8;
      let r2 = 0, minZ = Infinity;
      for (let j = 0; j < 8; j++) {
        const c = _corners[j];
        r2 = Math.max(r2, (c.x - cx) ** 2 + (c.y - cy) ** 2 + (c.z - cz) ** 2); minZ = Math.min(minZ, c.z);
      }
      const q = this.need[i]; q[0] = cx; q[1] = cy; q[2] = Math.sqrt(r2); q[3] = minZ; q[4] = begin; q[5] = end;
    }
    // 2) cascade throttling. Mid / far keep last frame's map + matrix when it is not their turn (mid every midEvery-th
    //    frame, far every farEvery-th, phase-shifted) AND last render still covers this frame's slice: the sphere fits
    //    in the rendered (margin-padded) square, the depth range still holds every caster and the sun has not moved.
    //    Coverage, not "camera still", so a moving / diving camera keeps the throttle instead of re-rendering all 3.
    const hold = this.map !== null ? this.holdMask : 0;
    let mask = 0;
    for (let i = 1; i < CASCADES; i++) {
      const bit = 1 << i;
      if (hold & bit) { mask |= bit; continue; }
      const every = i === last ? this.farEvery : this.midEvery;
      const turn = i === last ? (fn + 1) % every === 0 : fn % every === 0;
      if (this.map === null || turn || this.lastFrame[i] < 0 || fn - this.lastFrame[i] > every * 3) continue;
      const q = this.need[i], d = this.done[i];
      const covered = _dir.dot(this.lastLight[i]) > 0.999999 && Math.hypot(q[0] - d[0], q[1] - d[1]) + q[2] <= d[2]
        && q[3] >= d[3] && maxZ <= d[4] + 40; // ceiling: already +260 m above the view; 40 m more only misses >300 m towers
      if (covered) mask |= bit;
    }
    this.skipMask = mask;
    for (let i = 1; i < CASCADES; i++) this.frs[i].skipAll = (mask & (1 << i)) !== 0;

    // 3) set up the cascades that do render this frame
    for (let i = 0; i < CASCADES; i++) {
      if (mask & (1 << i)) continue; // keep last frame's map + matrix for this cascade
      const q = this.need[i];
      const end = q[5], begin = i === 0 ? cNear : q[4];
      const segStart = cNear + (cFar - cNear) * SPLITS[i];
      const fadeStart = end - FADE[i] * (end - segStart);
      let radius = (q[2] * (i === 0 ? 1 : 1 + REUSE_MARGIN)) / (1 - 2 / res);
      // quantise the radius so FOV changes (speed zoom) don't make the texel grid swim continuously
      const step = Math.pow(2, Math.floor(Math.log2(radius)) - 4);
      radius = Math.ceil(radius / step) * step;
      const texel = (2 * radius) / res;
      _center.set(Math.round(q[0] / texel) * texel, Math.round(q[1] / texel) * texel, 0);
      this._cascadeData[i].set(i === 0 ? -1e10 : begin, end, fadeStart, Math.max(0.35, texel / this.biasTexel));
      const d = this.done[i];
      d[0] = _center.x; d[1] = _center.y; d[2] = radius * (1 - 2 / res) - texel; d[3] = q[3] - 20; d[4] = maxZ;
      this.lastFrame[i] = fn; this.lastLight[i].copy(_dir);
      _center.z = maxZ + sNear;
      _center.applyMatrix4(_lightOri);
      const cam = this.cams[i];
      cam.position.copy(_center);
      cam.quaternion.setFromRotationMatrix(_lightOri);
      cam.left = -radius; cam.right = radius; cam.top = radius; cam.bottom = -radius;
      cam.near = sNear;
      cam.far = maxZ - q[3] + 2 * sNear + 40;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      self._updateMatrix(cam, this.mats[i], this.frs[i], vps[i]);
    }
  }
}

/** rig A/B switch (tools/qa/examples/lightless-ab.mjs) */
export const lightlessSkip = { on: true };
(globalThis as any).__lightlessSkip = lightlessSkip;

/**
 * On frames where the far cascade is kept, clear only the near cascades' part of the atlas (scissored) so the far tile's
 * depth survives. Wraps renderer.shadowMap.render; other lights' shadow maps are cleared normally.
 */
export function installPartialClear(renderer: THREE.WebGLRenderer, shadow: CascadedSunShadow) {
  const sm = renderer.shadowMap as any;
  const origRender = sm.render.bind(sm);
  const origClear = renderer.clear.bind(renderer);
  const rect = new THREE.Vector4();
  const scoped = (color?: boolean, depth?: boolean, stencil?: boolean) => {
    if (shadow.skipMask && shadow.map && renderer.getRenderTarget() === shadow.map) {
      const n = shadow.mapSize.x;
      renderer.state.setScissorTest(true);
      for (let i = 0; i < CASCADES; i++) {
        if (shadow.skipMask & (1 << i)) continue;
        rect.set(n * i, 0, n, shadow.mapSize.y);
        renderer.state.scissor(rect);
        origClear(color, depth, stencil);
      }
      renderer.state.setScissorTest(false);
    } else origClear(color, depth, stencil);
  };
  sm.render = (lights: unknown, scene: unknown, camera: unknown) => {
    // every fullscreen post pass (~35 a frame) comes through here too, without lights: three returns at once, but the hooks hid and
    // re-showed ~4400 units around it (3-4 ms a frame). Only undo what the main pass hid; empty lists after the first of them
    if (lightlessSkip.on && Array.isArray(lights) && lights.length === 0) {
      const e = chunkCull.enabled; chunkCull.enabled = false;
      try { shadow.hooks?.shadowBegin(); shadow.hooks?.shadowEnd(); } finally { chunkCull.enabled = e; }
      return;
    }
    renderer.clear = scoped;
    shadow.hooks?.shadowBegin();
    try { origRender(lights, scene, camera); } finally { renderer.clear = origClear; shadow.hooks?.shadowEnd(); }
  };
}
