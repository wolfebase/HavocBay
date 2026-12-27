import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { occl, occluded } from './BuildingOcclusion';
import { variantOf } from './MatVariants';

/**
 * Instanced meshes of which no instance can be seen are left out of the main picture. Features draw their whole set wherever the camera stands (`frustumCulled = false`): in a dense street
 * 80-110 of 260 instanced draws had nothing in the view. Every picture, exact, no history: at the end of three's walk (ProgramSort.ts) each instanced mesh in the list is dropped if every
 * instance lies outside the view, wholly behind a building, or has size 0. Its owner sees nothing of it, `visible` and `frustumCulled` stay, shadows and other cameras are not touched.
 * Never dropped: meshes whose vertex shader moves them (found in the shader text when it is compiled), own ShaderMaterials, an own onBeforeRender, `userData.noInstIdle`, never drawn before.
 * Stream page only; `?instidle=0` = off, `=1` = on on any desktop page. Runtime: __instIdle.on
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams(), W = Q.get('instidle');
// 24 Dec, four page loads on the stream in turn: 53.6 fps with it, 50.6 without (se 1.3)
export const instIdle = { on: !IS_MOBILE && W !== '0' && (W === '1' || Q.has('auto')), tested: 0, dropped: 0, spheres: 0, movers: 0, drop: null as null | ((l: { opaque: any[]; transmissive: any[]; transparent: any[] }, scene: unknown) => void), list: null as null | THREE.Object3D[] };
const SLACK = 1.5, GROW = 1.1;

interface Rec { geo: THREE.BufferGeometry; pv: number; x: number; y: number; z: number; r: number; own: boolean; last: number; v: number; n: number; w: Float64Array; s: Float32Array | null; all: THREE.Sphere; f: number; idle: boolean }

/** three's own lines that write the vertex position; whatever is left over moves the vertices by itself */
const STOCK = [/vec3 transformed = vec3\( position \);/g, /transformed \*= morphTargetBaseInfluence;/g, /transformed \+= getMorph\([^;]*;/g, /transformed \+= normalize\( objectNormal \) \* \( texture2D\( displacementMap[^;]*;/g, /transformed = \( bindMatrixInverse \* skinned \)\.xyz;/g,
  /vec4 mvPosition = vec4\( transformed, 1\.0 \);/g, /mvPosition = (batchingMatrix|instanceMatrix|modelViewMatrix) \* mvPosition;/g, /gl_Position = projectionMatrix \* mvPosition;/g];
export function movesVertices(src: string): boolean {
  for (const s of STOCK) src = src.replace(s, '');
  return /\b(transformed|mvPosition|gl_Position)(\.\w+|\[[^\]]*\])?\s*([-+*/]?=)[^=]/.test(src) || /#define USE_DISPLACEMENTMAP|#define USE_MORPHTARGETS/.test(src);
}

export function installInstIdle(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
  if (!instIdle.on) return;
  (globalThis as any).__instIdle = instIdle;
  const gl = renderer.getContext() as WebGL2RenderingContext, R = renderer as any, props = R.properties;
  const shaders = new WeakMap<WebGLShader, boolean>(), still = new WeakMap<WebGLProgram, boolean>();
  const src = gl.shaderSource, att = gl.attachShader;
  gl.shaderSource = function (s: WebGLShader, t: string) { try { if (t.includes('gl_Position')) shaders.set(s, !movesVertices(t)); } catch { /* unknown = never dropped */ } src.call(gl, s, t); };
  gl.attachShader = function (p: WebGLProgram, s: WebGLShader) { const m = shaders.get(s); if (m !== undefined) still.set(p, m); att.call(gl, p, s); };
  let seen: unknown = null; const render = R.render;
  R.render = function (s: unknown, c: unknown) { const was = seen; seen = s === scene ? c : null; try { return render.call(this, s, c); } finally { seen = was; } };

  const recs = new WeakMap<object, Rec>(), fr = new THREE.Frustum(), pm = new THREE.Matrix4(), P = new Float64Array(24), noop = THREE.Object3D.prototype.onBeforeRender; let frame = 0;
  const out = (x: number, y: number, z: number, r: number): boolean => {
    for (let i = 0; i < 24; i += 4) if (P[i] * x + P[i + 1] * y + P[i + 2] * z + P[i + 3] < -r) return true;
    return occl.on && occluded(x, y, z, r);
  };
  const t = [0, 0, 0, 0];
  /** world sphere of instance i; radius 0 = nothing to see */
  const sphere = (o: THREE.InstancedMesh, k: Rec, i: number) => {
    const a = o.instanceMatrix.array, j = i * 16, e = o.matrixWorld.elements;
    const s = Math.max(a[j] * a[j] + a[j + 1] * a[j + 1] + a[j + 2] * a[j + 2], a[j + 4] * a[j + 4] + a[j + 5] * a[j + 5] + a[j + 6] * a[j + 6], a[j + 8] * a[j + 8] + a[j + 9] * a[j + 9] + a[j + 10] * a[j + 10]);
    if (s < 1e-10) { t[3] = 0; return; }
    const x = a[j] * k.x + a[j + 4] * k.y + a[j + 8] * k.z + a[j + 12], y = a[j + 1] * k.x + a[j + 5] * k.y + a[j + 9] * k.z + a[j + 13], z = a[j + 2] * k.x + a[j + 6] * k.y + a[j + 10] * k.z + a[j + 14];
    t[0] = e[0] * x + e[4] * y + e[8] * z + e[12]; t[1] = e[1] * x + e[5] * y + e[9] * z + e[13]; t[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    t[3] = Math.sqrt(s) * k.r * o.matrixWorld.getMaxScaleOnAxis() * GROW + SLACK;
  };
  const same = (a: Float64Array, b: ArrayLike<number>) => { for (let i = 0; i < 15; i++) if (a[i] !== b[i]) return false; return true; };

  const isIdle = (o: THREE.InstancedMesh, mat: THREE.Material): boolean => {
    let k = recs.get(o); const g = o.geometry, pos = g.attributes.position as THREE.BufferAttribute | undefined;
    if (k && k.f === frame) return k.idle;
    if (!k || k.geo !== g || k.pv !== (pos?.version ?? 0)) {
      if (!pos?.array) return false; if (!g.boundingSphere) g.computeBoundingSphere(); const b = g.boundingSphere!;
      const own = o.onBeforeRender !== noop || !!o.userData.noInstIdle || !(b.radius >= 0) || !!(o as any).morphTexture;
      recs.set(o, (k = { geo: g, pv: pos.version, x: b.center.x, y: b.center.y, z: b.center.z, r: b.radius, own, last: 0, v: -1, n: -1, w: new Float64Array(16), s: null, all: new THREE.Sphere(), f: 0, idle: false }));
    }
    k.f = frame; k.idle = false;
    if (k.own || (mat as any).isShaderMaterial) return false;
    const p = props.get(variantOf(mat, o)).currentProgram; if (!p || still.get(p.program) !== true) { instIdle.movers++; return false; }
    const im = o.instanceMatrix, n = o.count, w = o.matrixWorld.elements; if (!im?.array || im.array.length < n * 16) return false;
    instIdle.tested++;
    if (k.v !== im.version || k.n !== n || !same(k.w, w)) { // moved: this picture straight from the matrices
      k.v = im.version; k.n = n; k.w.set(w as any); k.s = null;
      if (k.last < n) { sphere(o, k, k.last); if (t[3] && !out(t[0], t[1], t[2], t[3])) return false; }
      for (let i = 0; i < n; i++) { sphere(o, k, i); if (t[3] && !out(t[0], t[1], t[2], t[3])) { k.last = i; instIdle.spheres += i; return false; } }
      instIdle.spheres += n; return (k.idle = true);
    }
    if (!k.s) { // stands still: keep the spheres and one around them all
      const s = (k.s = new Float32Array(n * 4)), bx = new THREE.Box3(), v = new THREE.Vector3(); let any = false;
      for (let i = 0; i < n; i++) { sphere(o, k, i); s.set(t, i * 4); if (t[3]) { any = true; bx.expandByPoint(v.set(t[0] - t[3], t[1] - t[3], t[2] - t[3])); bx.expandByPoint(v.set(t[0] + t[3], t[1] + t[3], t[2] + t[3])); } }
      if (any) bx.getBoundingSphere(k.all); else k.all.radius = -1;
    }
    const s = k.s, a = k.all; if (a.radius < 0 || out(a.center.x, a.center.y, a.center.z, a.radius)) return (k.idle = true);
    let i = k.last * 4; if (i < s.length && s[i + 3] && !out(s[i], s[i + 1], s[i + 2], s[i + 3])) return false;
    for (i = 0; i < s.length; i += 4) if (s[i + 3] && !out(s[i], s[i + 1], s[i + 2], s[i + 3])) { k.last = i / 4; instIdle.spheres += k.last; return false; }
    instIdle.spheres += n; return (k.idle = true);
  };
  const sift = (l: any[]) => { let w = 0; for (let i = 0; i < l.length; i++) { const it = l[i], o = it.object; if (o.isInstancedMesh === true && isIdle(o, it.material)) { instIdle.dropped++; instIdle.list?.push(o); continue; } if (w !== i) l[w] = it; w++; } l.length = w; };
  instIdle.drop = (l, s) => {
    if (!instIdle.on || s !== scene || seen !== camera) return;
    try {
      frame++; instIdle.tested = instIdle.dropped = instIdle.spheres = instIdle.movers = 0;
      fr.setFromProjectionMatrix(pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (let i = 0; i < 6; i++) { const p = fr.planes[i]; P[i * 4] = p.normal.x; P[i * 4 + 1] = p.normal.y; P[i * 4 + 2] = p.normal.z; P[i * 4 + 3] = p.constant; }
      sift(l.opaque); sift(l.transmissive); sift(l.transparent);
    } catch (e) { instIdle.on = false; console.warn('[InstIdle] off', e); }
  };
}
