import * as THREE from 'three';
import { interiorOcclusion, INTERIORS, type Interior } from '../world/Interiors';

/**
 * Portal culling for the camera-in-room case (world lane's interiorOcclusion(), updated per frame):
 *  - inside && !viewOut: everything outdoors is hidden for the render - static world (all siblings along the room
 *    group's ancestor chain), vehicles, peds and props whose position is outside the room box. Render-owned objects
 *    (sky, sun / moon, lights, post helpers: whatever Gfx put in the scene before the world) stay. Sun shadows: casters
 *    within NEAR_SHADOW m of the room (its building shell) are given back for the shadow walk so no sun leaks in, and
 *    the mid / far cascades are held (only cascade 0 is sampled inside a room).
 *  - inside && viewOut: outdoor objects are kept only when their bounding sphere is within VIEW_OUT m of an opening and
 *    reaches into the half-space in front of it.
 * Everything is restored after the render (same visible-toggle scheme as the rest of the diet).
 */
export const interiorCull = { enabled: true, active: false, hidden: 0, kept: 0 };

/** dynamic objects (cars, peds, props) / static world (skyline, tree lines: dropping them shows) seen through openings */
const VIEW_OUT = 80;
const VIEW_OUT_STATIC = 400;
const NEAR_SHADOW = 40;
const DYN_R = 8;
const SPLIT_R = 120;
const _b = new THREE.Box3();
const _s = new THREE.Sphere();
const _inv = new THREE.Matrix4();

type O = THREE.Object3D;

export class InteriorCull {
  private keep = new Set<O>();
  private hidden: O[] = [];
  /** hidden for the main pass but near enough to the room to cast into it */
  private near: O[] = [];
  /** world-space bounding spheres of static descendants of the room chain (x, y, z, r), computed once */
  private sph = new WeakMap<O, THREE.Sphere>();
  private dynR = new WeakMap<O, THREE.Sphere>();
  private room: Interior | null = null;
  private chain = new Set<O>();
  private inside = false;
  private viewOut = false;

  constructor(private scene: THREE.Scene, private camera: THREE.Camera, private isStatic: (o: O) => boolean) {
    for (const c of scene.children) this.keep.add(c);
  }

  /** Keep this top-level object indoors too (render-owned helpers added later). */
  keepIndoors(o: O) { this.keep.add(o); }

  private findRoom(id: string): Interior | null {
    if (this.room && this.room.id === id && this.room.group.parent) return this.room;
    this.room = INTERIORS.find((r) => r.id === id) ?? null;
    this.chain.clear();
    if (this.room) for (let p: O | null = this.room.group; p; p = p.parent) this.chain.add(p);
    return this.room;
  }

  /** Box3 measurements allowed this frame (first room entry would otherwise hitch); unmeasured objects are kept */
  private budget = 0;
  private sphereOf(o: O, staticNode: boolean): THREE.Sphere | null {
    if (!staticNode) {
      // moving things: radius measured once (Ferris wheel, aircraft, cars), centre follows the object
      let d = this.dynR.get(o);
      if (d === undefined) {
        if (this.budget-- <= 0) return null;
        _b.setFromObject(o);
        if (_b.isEmpty()) d = new THREE.Sphere(new THREE.Vector3(), DYN_R);
        else { d = _b.getBoundingSphere(new THREE.Sphere()); d.center.applyMatrix4(_inv.copy(o.matrixWorld).invert()); d.radius = Math.max(2, d.radius); }
        this.dynR.set(o, d); // centre kept in the object's local frame
      }
      _s.center.copy(d.center).applyMatrix4(o.matrixWorld); _s.radius = d.radius;
      return _s;
    }
    let s = this.sph.get(o);
    if (!s) {
      if (this.budget-- <= 0) return null;
      _b.setFromObject(o);
      s = _b.isEmpty() ? new THREE.Sphere(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld), 0) : _b.getBoundingSphere(new THREE.Sphere());
      this.sph.set(o, s);
    }
    return s;
  }

  private inRoom(s: THREE.Sphere, r: Interior, pad: number) {
    const c = s.center;
    return c.x > r.min.x - pad && c.x < r.max.x + pad && c.y > r.min.y - pad && c.y < r.max.y + pad && c.z > r.min.z - pad && c.z < r.max.z + pad;
  }
  private nearRoom(s: THREE.Sphere, r: Interior) {
    const c = s.center, d = NEAR_SHADOW + s.radius;
    return c.x > r.min.x - d && c.x < r.max.x + d && c.z > r.min.z - d && c.z < r.max.z + d;
  }
  private seen(s: THREE.Sphere, w: Float32Array, range: number) {
    const c = s.center;
    for (let i = 0; i + 5 < w.length; i += 6) {
      const dx = c.x - w[i], dy = c.y - w[i + 1], dz = c.z - w[i + 2];
      if (dx * w[i + 3] + dz * w[i + 4] < -s.radius) continue; // wholly behind this opening
      const d2 = dx * dx + dy * dy + dz * dz, lim = range + s.radius;
      if (d2 < lim * lim) return true;
      if (s.radius * s.radius > 0.0004 * d2) return true; // big at any distance (Ferris wheel, towers, hills): > ~1.1 deg
    }
    return false;
  }

  private hide(o: O, nearShadow: boolean) {
    o.visible = false; this.hidden.push(o);
    if (nearShadow) this.near.push(o);
  }

  /** Main render start (scene.onBeforeRender, main camera), before the batch / chunk culling. */
  apply(camera: THREE.Camera): boolean {
    this.restore();
    this.inside = false;
    if (!interiorCull.enabled || camera !== this.camera) return (interiorCull.active = false);
    const occ = interiorOcclusion();
    const r = occ.inside ? this.findRoom(occ.id) : null;
    if (!r) return (interiorCull.active = false);
    this.inside = true; this.viewOut = occ.viewOut;
    const w = occ.windows;
    let kept = 0;
    this.budget = 24;
    const visit = (o: O, staticNode: boolean) => {
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) {
        const c = ch[i];
        if (!c.visible || c === r.group || c.userData.ride) continue;
        if (this.chain.has(c)) { visit(c, true); continue; }
        if (o === this.scene && this.keep.has(c)) continue;
        if ((c as THREE.Light).isLight) continue;
        const st = staticNode || this.isStatic(c);
        const s = this.sphereOf(c, st);
        if (!s) { kept++; continue; } // not measured yet: keep (conservative)
        if (this.inRoom(s, r, 2) && s.radius < 30) { kept++; continue; }
        if (this.viewOut) {
          if (!this.seen(s, w, st || s.radius > 15 ? VIEW_OUT_STATIC : VIEW_OUT)) { this.hide(c, st && hasCaster(c)); continue; } // still casts into the seen area
          if (st && s.radius > SPLIT_R && c.children.length > 1 && !(c as THREE.Mesh).isMesh) { visit(c, true); continue; }
          kept++;
          continue;
        }
        // closed room: hide; static parts near the room still cast (building shell)
        if (st && s.radius > SPLIT_R && c.children.length > 1 && !(c as THREE.Mesh).isMesh && this.nearRoom(s, r)) { visit(c, true); continue; }
        this.hide(c, st && this.nearRoom(s, r) && hasCaster(c));
      }
    };
    visit(this.scene, false);
    interiorCull.hidden = this.hidden.length; interiorCull.kept = kept;
    return (interiorCull.active = true);
  }

  /** Cascades the room view cannot sample (closed room): bit mask for CascadedSunShadow.holdMask. */
  get holdMask() { return this.inside && !this.viewOut ? 0b110 : 0; }

  /** Shadow walk start: give back the near casters (building shell around the room). */
  shadowBegin() {
    const n = this.near;
    for (let i = 0; i < n.length; i++) n[i].visible = true;
  }
  shadowEnd() {
    const n = this.near;
    for (let i = 0; i < n.length; i++) n[i].visible = false;
  }

  restore() {
    const h = this.hidden;
    for (let i = 0; i < h.length; i++) h[i].visible = true;
    h.length = 0; this.near.length = 0;
  }
}

const casterCache = new WeakMap<O, boolean>();
function hasCaster(o: O): boolean {
  let v = casterCache.get(o);
  if (v === undefined) {
    v = false;
    o.traverse((x) => { if ((x as THREE.Mesh).isMesh && x.castShadow) v = true; });
    casterCache.set(o, v);
  }
  return v;
}
