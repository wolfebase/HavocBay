import * as THREE from 'three';
import { occlBegin, occlEnd, occluded } from './BuildingOcclusion';

/**
 * Coarse culling of FROZEN (static) subtrees, so three never descends into them when they cannot contribute:
 *  - main pass: units outside the camera frustum are hidden for the projection walk;
 *  - shadow passes: units without any shadow caster are hidden for all cascades, units outside a cascade's caster
 *    frustum (or smaller than its minimum caster radius) are hidden for that cascade, and a cascade that keeps last
 *    frame's map skips the walk entirely.
 * A unit is a frozen root, or - when that root spans more than SPLIT_R metres and is not itself renderable (the world's
 * per-kind groups whose children are 256 m chunks) - each of its children. visible is restored right after each phase,
 * so world distance-culling and gameplay never see a change.
 */
const SPLIT_R = 160;
const _f = new THREE.Frustum();
const _m = new THREE.Matrix4();
const _s = new THREE.Sphere();
const _b = new THREE.Box3();
const _v = new THREE.Vector3();

type O = THREE.Object3D;
interface MinFrustum extends THREE.Frustum { minRadius?: number; skipAll?: boolean }

export const chunkCull = { enabled: true, units: 0, mainHidden: 0, shadowHidden: 0 };

export class StaticCull {
  private objs: O[] = [];
  private sph = new Float64Array(0);
  /** bit0 caster, bit1 never cull */
  private flags = new Uint8Array(0);
  private n = 0;
  /** indices of the units a cascade can hide (casters that may be culled): a few hundred of several thousand */
  private cast: number[] = [];
  private hidMain: O[] = [];
  private hidAll: O[] = [];
  private hidCas: O[] = [];
  private sceneOff = false;

  constructor(private scene: THREE.Scene) {}

  /** Rebuild units from the current frozen roots (after a freeze cycle / thaw). */
  rebuild(roots: Iterable<O>) {
    this.restoreAll();
    const objs: O[] = [], sph: number[] = [], fl: number[] = [];
    const add = (o: O) => {
      _b.makeEmpty();
      let caster = false, never = false, any = false;
      o.traverse((x) => {
        const a = x as any;
        if (!(a.isMesh || a.isLine || a.isPoints || a.isSprite || a.isLOD)) return;
        any = true;
        if (a.isSprite || a.isLOD || x.frustumCulled === false) { never = true; return; }
        if (x.castShadow) caster = true;
        let bs: THREE.Sphere | null;
        if (a.isInstancedMesh) { if (a.boundingSphere === null) a.computeBoundingSphere(); bs = a.boundingSphere; }
        else { const g = a.geometry as THREE.BufferGeometry; if (!g.boundingSphere) g.computeBoundingSphere(); bs = g.boundingSphere; }
        if (!bs || !isFinite(bs.radius)) { never = true; return; }
        _s.copy(bs).applyMatrix4(x.matrixWorld);
        _b.expandByPoint(_v.copy(_s.center).addScalar(_s.radius));
        _b.expandByPoint(_v.copy(_s.center).subScalar(_s.radius));
      });
      if (!any) return;
      _b.getBoundingSphere(_s);
      const self = o as any;
      const renderableSelf = self.isMesh || self.isLine || self.isPoints || self.isSprite || self.isLOD;
      if (!never && _s.radius > SPLIT_R && !renderableSelf && o.children.length > 1) { for (const c of o.children) add(c); return; }
      objs.push(o); sph.push(_s.center.x, _s.center.y, _s.center.z, _s.radius); fl.push((caster ? 1 : 0) | (never ? 2 : 0));
    };
    for (const r of roots) add(r);
    this.objs = objs; this.sph = Float64Array.from(sph); this.flags = Uint8Array.from(fl); this.n = objs.length;
    this.cast = []; for (let i = 0; i < fl.length; i++) if ((fl[i] & 3) === 1) this.cast.push(i);
    chunkCull.units = this.n;
  }

  /** Units that left the scene (a streamed-out feature): compact in place, no bounds are recomputed. */
  forget(gone: Set<O>) {
    this.restoreAll();
    let n = 0; const o = this.objs, s = this.sph, f = this.flags;
    for (let i = 0; i < this.n; i++) if (!gone.has(o[i])) { if (n !== i) { o[n] = o[i]; f[n] = f[i]; s.copyWithin(n * 4, i * 4, i * 4 + 4); } n++; }
    if (n === this.n) return;
    o.length = n; this.n = n;
    this.cast = []; for (let i = 0; i < n; i++) if ((f[i] & 3) === 1) this.cast.push(i);
    chunkCull.units = n;
  }

  /** Main pass, called from scene.onBeforeRender for the view camera. */
  main(camera: THREE.Camera) {
    this.restoreAll();
    try { occlBegin(camera); } catch { /* never break the frame */ }
    if (!chunkCull.enabled) return;
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _f.setFromProjectionMatrix(_m, camera.coordinateSystem, (camera as any).reversedDepth);
    const s = this.sph, o = this.objs, f = this.flags, h = this.hidMain;
    for (let i = 0; i < this.n; i++) {
      const x = o[i];
      if (!x.visible || (f[i] & 2)) continue;
      _s.center.set(s[i * 4], s[i * 4 + 1], s[i * 4 + 2]); _s.radius = s[i * 4 + 3];
      if (!_f.intersectsSphere(_s) || occluded(s[i * 4], s[i * 4 + 1], s[i * 4 + 2], _s.radius)) { x.visible = false; h.push(x); }
    }
    chunkCull.mainHidden = h.length;
  }

  /** Shadow map render starts: undo the main-pass hiding, hide units that cannot cast. */
  shadowBegin() {
    this.restore(this.hidMain);
    if (!chunkCull.enabled) return;
    const o = this.objs, f = this.flags, h = this.hidAll;
    for (let i = 0; i < this.n; i++) if (!(f[i] & 3) && o[i].visible) { o[i].visible = false; h.push(o[i]); }
    chunkCull.shadowHidden = h.length;
  }

  /** Before each cascade's walk. */
  cascade(fr: MinFrustum) {
    this.restore(this.hidCas);
    if (this.sceneOff) { this.scene.visible = true; this.sceneOff = false; }
    if (!chunkCull.enabled) return;
    if (fr.skipAll) { if (this.scene.visible) { this.scene.visible = false; this.sceneOff = true; } return; }
    const minR = fr.minRadius ?? 0;
    const s = this.sph, o = this.objs, c = this.cast, h = this.hidCas;
    for (let k = 0; k < c.length; k++) {
      const i = c[k], x = o[i];
      if (!x.visible) continue;
      const r = s[i * 4 + 3];
      _s.center.set(s[i * 4], s[i * 4 + 1], s[i * 4 + 2]); _s.radius = r;
      if (r < minR || !fr.intersectsSphere(_s)) { x.visible = false; h.push(x); }
    }
    chunkCull.shadowHidden += h.length;
  }

  shadowEnd() {
    this.restore(this.hidCas);
    this.restore(this.hidAll);
    if (this.sceneOff) { this.scene.visible = true; this.sceneOff = false; }
  }

  restoreAll() { occlEnd(); this.restore(this.hidMain); this.shadowEnd(); }

  private restore(h: O[]) {
    for (let i = 0; i < h.length; i++) h[i].visible = true;
    h.length = 0;
  }
}
