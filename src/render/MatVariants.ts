import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';

/**
 * Two reasons why three looks a material's shader program up again in the middle of a frame (it rebuilds all parameters and the key string: ~20 us, a plain
 * draw costs 3), measured on the stream: 30-60 times a frame.
 *
 * 1. `twins`: one shared material on a plain mesh, an InstancedMesh and one with instance colours needs three programs, but three keeps ONE current program per
 *    material, so every change of the object kind is a lookup. Each further kind gets a stand-in: Object.create(material) reads every value live from the
 *    original (nothing to keep in sync) but has its own program slot. Materials with their own onBeforeCompile are left alone (they may keep their shader).
 * 2. `onePass`: a transparent DoubleSide material is drawn twice (back faces, front faces) with needsUpdate in between: 2 draws, 2 lookups. Where the order cannot
 *    be seen (unlit, no depth write, additive or one flat colour: rings, discs, beams) one pass gives the same picture.
 *
 * Off: `?matvar=0`. Proof and cost: tools/qa/examples/matvar-proof.mjs. Live A/B: `?auto&rab=1` (sent by PerfBeacon as `renderAB`).
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
export const matVar = { twins: Q.get('matvar') !== '0' && !IS_MOBILE, onePass: Q.get('matvar') !== '0' && !IS_MOBILE, made: 0, single: 0 };
(globalThis as any).__matVar = matVar;

interface Rec { home: number; plain: boolean; t: Map<number, THREE.Material> | null }
const recs = new WeakMap<THREE.Material, Rec>();
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** the material whose program slot belongs to this kind of object (mostly the material itself) */
export function variantOf(m: THREE.Material, o: any): THREE.Material {
  if (!matVar.twins) return m;
  try { return pick(m, o); } catch (e) { matVar.twins = false; ab.run = false; console.warn('[MatVariants] twins off', e); return m; } // never let this throw inside a render
}
function pick(m: THREE.Material, o: any): THREE.Material {
  const v = (o.isInstancedMesh === true ? (o.instanceColor ? 3 : 1) : 0) + (o.isSkinnedMesh === true ? 4 : 0) + (o.isBatchedMesh === true ? 8 : 0);
  let r = recs.get(m);
  if (r === undefined) {
    const a = m as any;
    r = { home: v, plain: (a.isMeshStandardMaterial || a.isMeshBasicMaterial || a.isMeshLambertMaterial) === true && !own(m, 'onBeforeCompile') && !own(m, 'customProgramCacheKey'), t: null };
    recs.set(m, r);
  }
  if (r.home === v || !r.plain) return m;
  // hooked after it was first drawn
  if (own(m, 'onBeforeCompile')) { r.plain = false; return m; }
  let t = r.t?.get(v);
  if (!t) {
    const c = Object.create(m) as any;
    // (id is read-only on a material: defineProperty)
    Object.defineProperty(c, 'id', { value: m.id + 1e7 * (v + 1) }); Object.defineProperty(c, '_listeners', { value: undefined, writable: true, configurable: true }); // its own identity and its own dispose listener (three's program release)
    m.addEventListener('dispose', () => { try { c.dispatchEvent({ type: 'dispose' }); } catch { /* */ } });
    (r.t ??= new Map()).set(v, c); t = c as THREE.Material; matVar.made++;
  }
  return t;
}

// ---- one pass
const seen = new WeakSet<THREE.Material>();
let singles: WeakRef<THREE.Material>[] = [];
let last = matVar.onePass;
function canSingle(m: any): boolean {
  if (!m.isMeshBasicMaterial || !m.transparent || m.side !== THREE.DoubleSide || m.depthWrite !== false || m.forceSinglePass) return false;
  if (m.blending === THREE.AdditiveBlending) return true;
  return m.blending === THREE.NormalBlending && !m.map && !m.alphaMap && !m.vertexColors && (!own(m, 'onBeforeCompile') || m.customProgramCacheKey?.() === 'inst-ring-line');
}
/** transparent render list, once per sort */
export function singlePass(list: { material: THREE.Material }[]) {
  try { scanSingle(list); } catch (e) { console.warn('[MatVariants] onePass scan', e); }
}
function scanSingle(list: { material: THREE.Material }[]) {
  if (last !== matVar.onePass) {
    last = matVar.onePass; singles = singles.filter((r) => r.deref());
    for (const r of singles) { const m = r.deref()!; m.forceSinglePass = last; m.needsUpdate = true; }
  }
  for (let i = 0; i < list.length; i++) {
    const m = list[i].material; if (seen.has(m)) continue;
    seen.add(m);
    if (canSingle(m)) { singles.push(new WeakRef(m)); matVar.single++; if (matVar.onePass) { m.forceSinglePass = true; m.needsUpdate = true; } }
  }
}

export function installVariants(renderer: THREE.WebGLRenderer) {
  const R = renderer as any, rbd = R.renderBufferDirect;
  R.renderBufferDirect = function (cam: unknown, scene: unknown, geo: unknown, mat: THREE.Material, obj: unknown, grp: unknown) {
    return rbd.call(this, cam, scene, geo, scene ? variantOf(mat, obj) : mat, obj, grp);
  };
}

// ---- live A/B: one switch at a time, 0.7 s on / 0.7 s off, the others stay on; median ms of gfx.render (the mean jumps with every scan).
// 2026-12-22 on the stream, 26 minutes: twins -0.11 ms (se 0.04), onePass -0.25 (se 0.07; dense minutes -0.36)
// (tried the same way and dropped: characters beyond 100 m posed every 2nd frame. 23 minutes: 0.01 ms of main-thread time per frame, se 0.06)
const ALL = ['twins', 'onePass'] as const;
/** `?rab=1` all, `?rab=twins` one of them */
const LEVERS = ALL.filter((k) => Q.get('rab') === '1' || Q.get('rab') === k);
const ab = { run: Q.has('auto') && !Q.has('matvar') && !IS_MOBILE && LEVERS.length > 0, t0: 0, last: -1, warm: 0, s: LEVERS.map(() => [[], []] as number[][]), js: LEVERS.map(() => [[], []] as number[][]) };
export const renderAB = {
  begin() {
    if (!ab.run) return;
    ab.t0 = performance.now(); const p = Math.floor(ab.t0 / 700) % (LEVERS.length * 2);
    if (p !== ab.last) { ab.last = p; ab.warm = 0; LEVERS.forEach((k, i) => { matVar[k] = i !== p >> 1 || (p & 1) === 1; }); }
  },
  /** js = the whole frame's main-thread ms (HitchLog) */
  end(js = 0) { if (!ab.run) return; const d = performance.now() - ab.t0; if (++ab.warm > 4) { const s = ab.s[ab.last >> 1][ab.last & 1]; if (s.length < 2000) { s.push(d); ab.js[ab.last >> 1][ab.last & 1].push(js); } } },
  report() {
    if (!ab.run) return null; const out: Record<string, unknown> = { made: matVar.made, single: matVar.single };
    LEVERS.forEach((k, i) => { const s = ab.s[i], f = (a: number[]) => (a.length ? +a.sort((x, y) => x - y)[a.length >> 1].toFixed(3) : 0); out[k] = { off: f(s[0]), on: f(s[1]), js: [f(ab.js[i][0]), f(ab.js[i][1])], n: [s[0].length, s[1].length] }; s[0].length = s[1].length = ab.js[i][0].length = ab.js[i][1].length = 0; });
    return out;
  },
};
