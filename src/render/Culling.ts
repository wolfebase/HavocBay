import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { occl, occluded } from './BuildingOcclusion';

/**
 * Screen-size + static-instanced frustum culling for the MAIN camera pass.
 *
 * LEGACY (every tier): small plain lit meshes whose bounding sphere subtends less than `sizeCull.ratio` (radius /
 * distance, 0.0012 = about 1 px radius at 1080 p) are skipped: mirrors / wheels of far traffic, tiny far props.
 *
 * V2 (desktop / stream; `sizeCull.v2`; default OFF until verified live: `?sizecull=2` on, `?sizecull=0` all size culling off):
 *  - the threshold is in PIXELS of projected radius at the current render size: `px` (3 px radius, about 6 px across)
 *    for plain lit meshes, `pxEmissive` (1 px) for emissive / unlit / glow meshes so lights stay visible as points;
 *    vehicles, characters and anything under a hero / landmark / skyline / player node keep the legacy sub-pixel ratio;
 *  - hysteresis: a culled mesh comes back only when it is `hyst` x bigger than the threshold (no flicker at the edge);
 *  - STATIC INSTANCED MESHES: a time-sliced scan adopts feature InstancedMeshes (most are built with
 *    frustumCulled = false, so three draws them even behind the camera): it computes their instance bounds, turns
 *    frustum culling on (`instFrustum`) and lets the size cull use the same bounds. A version guard re-computes the
 *    bounds whenever the instance matrices or count change; a mesh that changes more than 3 times is given back
 *    (frustumCulled restored) and never adopted again. Skipped: dynamic / noCull / noSizeCull, ShaderMaterials,
 *    vertex-displacing onBeforeCompile hooks, SharedInst / StaticBatch meshes, skinned meshes.
 * Never culled by size: transparent / additive meshes, skinned meshes, `userData.noSizeCull`, `userData.hero`,
 * `userData.landmark`. Shadow passes: size cull off (they use their own frustums); adopted instanced meshes are
 * frustum-tested there too, with the same guarded bounds.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
// v2 default OFF until verified on the stream: `?sizecull=2` turns it on, `?sizecull=0` turns every size cull off
const V2 = !IS_MOBILE && Q.get('sizecull') === '2';
export const sizeCull = {
  ratio: 0.0012,
  enabled: Q.get('sizecull') !== '0',
  /** pixel thresholds (projected radius) for the v2 rules */
  v2: V2, px: 3, pxEmissive: 1, hyst: 1.25,
  /** frustum culling for adopted static instanced meshes (v2); toggling it is instant (bounds stay cached) */
  instFrustum: V2 && Q.get('instfrustum') !== '0',
  /** main-pass culls in the last frame (dev readout): size-culled meshes, of which instanced */
  culled: 0, culledInst: 0,
  /** adopted instanced meshes / given back (changed too often) / bound recomputes */
  adopted: 0, givenBack: 0, recomputes: 0,
};

/** MeshMerge (MeshMerge.ts): while `on`, meshes with userData.hbMerged are drawn by a batch and skipped here (main
 *  camera frustum test only; shadows / other cameras / raycasts still see the originals) */
export const mergeSkip = { on: false };
/** the merged original still sits where its batch instance was made (else it draws itself until MeshMerge ejects it) */
function mergedUnchanged(o: THREE.Mesh, ud: Record<string, any>): boolean {
  const s = ud.hbMMe as Float64Array | undefined, e = o.matrixWorld.elements;
  if (!s || e[12] !== s[12] || e[13] !== s[13] || e[14] !== s[14] || e[0] !== s[0] || e[5] !== s[5] || e[10] !== s[10]) return false;
  const v = ud.hbMMv as number;
  return v < 0 || (o as unknown as THREE.InstancedMesh).instanceMatrix?.version === v;
}

const cam = new THREE.Vector3();
let active = false;
const _s = new THREE.Sphere();
const _v = new THREE.Vector2();
/** (radius / distance) thresholds for this frame */
let kPlain = 0, kEmis = 0;

// classes: 0 never, 1 legacy ratio only, 2 plain (px), 3 emissive / unlit (pxEmissive)
function matClass(m: THREE.Material): number {
  const a = m as THREE.MeshStandardMaterial;
  if (m.transparent || m.blending !== THREE.NormalBlending) return 0;
  if ((m as THREE.ShaderMaterial).isShaderMaterial) return 0;
  if (m.toneMapped === false || (m as THREE.MeshBasicMaterial).isMeshBasicMaterial) return 3;
  if (!(a.isMeshStandardMaterial || (m as THREE.MeshLambertMaterial).isMeshLambertMaterial || (m as THREE.MeshPhongMaterial).isMeshPhongMaterial)) return 0;
  if (a.emissiveMap || (a.emissive && (a.emissive.r + a.emissive.g + a.emissive.b) * (a.emissiveIntensity ?? 1) > 0.02)) return 3;
  return 2;
}
function protectedNode(o: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) {
    const ud = n.userData;
    if (ud.hero || ud.landmark || ud.vehicle || ud.noSizeCull) return true;
    const nm = n.name;
    if (nm && /hero|landmark|skyline|player|vehicle|^Character/i.test(nm)) return true;
  }
  return false;
}

/** Per-object class, cached in userData (materials of world / entity meshes do not change kind at runtime). */
function classOf(o: THREE.Mesh): number {
  const ud = o.userData;
  if (ud.hbSizeCls !== undefined) return ud.hbSizeCls;
  let c = 0;
  if (!ud.noSizeCull && !ud.hero && !ud.landmark && !(o as unknown as THREE.SkinnedMesh).isSkinnedMesh) {
    const m = o.material;
    c = Array.isArray(m) ? Math.min(...m.map(matClass)) : matClass(m);
    if (c === 2 && /light|lamp|glow|lens|neon|bulb|beacon|flare/i.test(o.name)) c = 3;
    if (c && protectedNode(o)) c = c === 2 ? 1 : 0;
    if ((o as THREE.InstancedMesh).isInstancedMesh && !ud.hbIF) c = 0; // instanced: only adopted (guarded bounds)
  }
  ud.hbSizeCls = c;
  return c;
}

interface InstGuard { v: number; c: number; changes: number; fc: boolean }

/** recompute adopted bounds when the instances changed; give the mesh back when it keeps changing */
function guard(o: THREE.InstancedMesh, g: InstGuard): boolean {
  const v = o.instanceMatrix.version, c = o.count;
  if (v === g.v && c === g.c) return true;
  g.v = v; g.c = c;
  if (++g.changes > 3) { giveBack(o, g); return false; }
  inflate(o);
  sizeCull.recomputes++;
  return true;
}
function inflate(o: THREE.InstancedMesh) {
  o.computeBoundingSphere();
  const b = o.boundingSphere;
  if (b) b.radius = b.radius * 1.05 + 0.5; // small slack for wind sway / rounding
}
function giveBack(o: THREE.InstancedMesh, g: InstGuard) {
  o.frustumCulled = g.fc;
  delete o.userData.hbIF;
  o.userData.hbIFno = true;
  delete o.userData.hbSizeCls;
  sizeCull.givenBack++;
}

const VERTEX_HOOK = /begin_vertex|project_vertex|transformed\s*[+\-*]?=|gl_Position/;
function adoptable(o: THREE.InstancedMesh): boolean {
  const ud = o.userData;
  if (ud.hbIF || ud.hbIFno || ud.dynamic || ud.noCull || ud.noSizeCull || ud.alwaysMatrix) return false;
  if ((o as unknown as THREE.SkinnedMesh).isSkinnedMesh || o.count <= 0 || (o as any).morphTexture) return false;
  const n = o.name || '';
  if (n.startsWith('shared-inst:') || o.parent?.name === 'static-batch') return false;
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  for (const m of mats) {
    if (!m || (m as THREE.ShaderMaterial).isShaderMaterial || (m as any).isNodeMaterial) return false;
    const obc = (m as any).onBeforeCompile;
    if (obc && obc !== THREE.Material.prototype.onBeforeCompile && VERTEX_HOOK.test(String(obc))) return false;
  }
  return true;
}
function adopt(o: THREE.InstancedMesh) {
  try {
    inflate(o);
    const b = o.boundingSphere;
    if (!b || !Number.isFinite(b.radius) || b.radius <= 0) { o.userData.hbIFno = true; return; }
    o.userData.hbIF = { v: o.instanceMatrix.version, c: o.count, changes: 0, fc: o.frustumCulled } as InstGuard;
    delete o.userData.hbSizeCls;
    o.frustumCulled = true;
    sizeCull.adopted++;
  } catch { o.userData.hbIFno = true; }
}

/** time-sliced scene walk that adopts static instanced meshes (v2) */
const stack: THREE.Object3D[] = [];
let scanIdle = 0;
function scanStep(scene: THREE.Scene, budget: number) {
  if (!stack.length) {
    if (performance.now() < scanIdle) return;
    stack.push(scene);
    scanIdle = performance.now() + 3000; // next full pass at the earliest 3 s after this one started
  }
  let n = 0;
  while (stack.length && n < budget) {
    const o = stack.pop()!;
    n++;
    if ((o as THREE.InstancedMesh).isInstancedMesh && adoptable(o as THREE.InstancedMesh)) adopt(o as THREE.InstancedMesh);
    const ch = o.children;
    for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
  }
}

let installed = false;
/** Hooks Mesh.intersectsFrustum once; culling is active only while `scene` is being rendered with `camera`. */
export function installSizeCull(scene: THREE.Scene, camera: THREE.Camera) {
  const pb = scene.onBeforeRender, pa = scene.onAfterRender;
  scene.onBeforeRender = function (...a: Parameters<THREE.Scene['onBeforeRender']>) {
    active = a[2] === camera;
    if (active) {
      cam.setFromMatrixPosition(camera.matrixWorld); sizeCull.culled = 0; sizeCull.culledInst = 0;
      try {
        if (sizeCull.v2) {
          // DISPLAY pixels (the canvas drawing buffer), not the render target: at a low dynamic resolution a render
          // pixel is bigger on screen, the threshold must not grow with it
          const h = a[0].getDrawingBufferSize(_v).y;
          const fov = (camera as THREE.PerspectiveCamera).fov ?? 60;
          const K = (h / 2) / Math.tan((fov * Math.PI) / 360); // pixels per (radius / distance)
          kPlain = sizeCull.px / K; kEmis = sizeCull.pxEmissive / K;
          scanStep(scene, 2500);
        }
      } catch { /* never break the frame */ }
    }
    pb.apply(this, a);
  };
  scene.onAfterRender = function (...a: Parameters<THREE.Scene['onAfterRender']>) { active = false; pa.apply(this, a); };
  if (installed) return;
  installed = true;
  const proto = THREE.Mesh.prototype as any;
  const orig = proto.intersectsFrustum as (f: THREE.Frustum) => boolean;
  proto.intersectsFrustum = function (this: THREE.Mesh, f: THREE.Frustum): boolean {
    const ud = this.userData;
    if (mergeSkip.on && ud.hbMerged && active && f.constructor === THREE.Frustum && mergedUnchanged(this, ud)) return false; // drawn by its batch
    const ig = ud.hbIF as InstGuard | undefined;
    if (ig) {
      if (!sizeCull.instFrustum) return true;                       // A/B or kill switch: draw as before
      if (!guard(this as unknown as THREE.InstancedMesh, ig)) return true; // given back
    }
    if (!orig.call(this, f)) return false;
    if (active && occl.on && f.constructor === THREE.Frustum) { // wholly behind a building (see BuildingOcclusion.ts)
      const b = (this as unknown as THREE.InstancedMesh).isInstancedMesh ? (this as unknown as THREE.InstancedMesh).boundingSphere : this.geometry.boundingSphere;
      if (b) { _s.copy(b).applyMatrix4(this.matrixWorld); if (occluded(_s.center.x, _s.center.y, _s.center.z, _s.radius)) return false; }
    }
    if (!active || !sizeCull.enabled) return true; // shadow passes run inside the render but use CasterFrustum
    if (f.constructor !== THREE.Frustum) return true;
    const cls = classOf(this);
    if (!cls) return true;
    let k: number;
    if (!sizeCull.v2) { if (ig || (cls !== 2 && cls !== 1)) return true; k = sizeCull.ratio; }
    else k = cls === 1 ? sizeCull.ratio : cls === 2 ? kPlain : kEmis;
    const bs = ig ? (this as unknown as THREE.InstancedMesh).boundingSphere : this.geometry.boundingSphere;
    if (!bs) return true;
    _s.copy(bs).applyMatrix4(this.matrixWorld);
    const d2 = _s.center.distanceToSquared(cam);
    const kk = ud.hbSC === 1 ? k * sizeCull.hyst : k;
    if (_s.radius * _s.radius < kk * kk * d2) {
      ud.hbSC = 1; sizeCull.culled++; if (ig) sizeCull.culledInst++;
      return false;
    }
    ud.hbSC = 0;
    return true;
  };
}
