import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Distance culler for static feature set-dressing. Hundreds of src/world/* features each add a top-level THREE.Group to
 * the scene; three.js traverses every one of them (main pass + every shadow cascade) even when they are a kilometre
 * away. Here every small, motionless top-level subtree gets a world bounding sphere (measured once the subtree has held
 * still, re-checked slowly) and is switched off while the camera is farther than radius + FAR m (hysteresis: back on at
 * radius + NEAR m).
 *
 * `visible` stays the feature's own: we install an accessor on the group. The setter stores what the feature wants, the
 * getter returns wanted && !culled, so features toggling `.visible` never fight us and nothing is ever stuck hidden.
 * Opt-out: `userData.noCull = true`. Never touched: lights/cameras/skinned meshes, groups that contain lights or moving
 * parts, big groups (radius > MAX_R), chunk batches ("name@x,z"), terrain / roads / water / sky / vehicles / people.
 */
const NEAR = 320, FAR = 380, MAX_R = 400, MARGIN = 12, SETTLE = 4, RECHECK = 20;
const CORE = /terrain|ground|road|street|building|water|ocean|sea\b|sky|cloud|star|sun|moon|vehicle|car\b|cars|traffic|ped|crowd|npc|player|avatar|character|light|camera|batch|chunk|city|world|rain|weather|fog|post|hud|shadow|bridge|lamp|decal|grass|tree|rural|island|isle|dust|particles|fx/i;

interface Rec { o: THREE.Object3D; x: number; z: number; c: THREE.Vector3; r: number; want: boolean; culled: boolean; t0: number; next: number; }

export class FeatureCull implements System {
  private recs = new Map<THREE.Object3D, Rec>();
  private pending = new Map<THREE.Object3D, { t: number; c: THREE.Vector3 }>();
  private ignore = new WeakSet<THREE.Object3D>();
  private t = 0;
  private scanT = 0;
  private cursor = 0;
  private box = new THREE.Box3();
  private tmpBox = new THREE.Box3();
  private nanWarned = new WeakSet<THREE.Object3D>();
  private sz = new THREE.Vector3();
  private pos = new THREE.Vector3();
  private sph = new THREE.Sphere();
  private cam = new THREE.Vector3();
  enabled = true;

  constructor(private game: Game) {
    (game as any).featureCull = this;
  }

  debug() {
    let hidden = 0;
    const hiddenNames: string[] = [];
    for (const r of this.recs.values()) if (r.culled) { hidden++; if (hiddenNames.length < 8) hiddenNames.push(r.o.name || r.o.type); }
    return { tracked: this.recs.size, hidden, pending: this.pending.size, ignored: 0, children: this.game.gfx.scene.children.length, hiddenNames };
  }

  /** debugging / kill switch: stop culling and show everything again (enabled=true resumes) */
  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) for (const r of this.recs.values()) r.culled = false;
  }

  /** debugging: names of top-level children and why they are not tracked */
  names() {
    return this.game.gfx.scene.children.map((o) => `${o.type}:${o.name}:${this.recs.has(o) ? 'T' : this.ignore.has(o) ? 'I' : 'p'}`);
  }

  private eligible(o: THREE.Object3D): boolean {
    const a = o as any;
    if (a.isLight || a.isCamera || a.isSkinnedMesh || a.isInstancedMesh || a.isSprite) return false;
    if (o.userData.noCull || o.userData.dynamic || o.userData.alwaysMatrix) return false;
    if (CORE.test(o.name) || o.name.includes('@')) return false;
    return true;
  }

  /**
   * World bounds of a candidate. Character rigs are allowed (CharCull culls the characters themselves; hiding the whole
   * venue when it is far also takes its rigs out of the matrix walk), measured by their bind-pose geometry bounds: three's
   * Box3.setFromObject would skin every vertex of every character.
   */
  private measure(o: THREE.Object3D): boolean {
    o.updateWorldMatrix(true, true);
    let bad = false;
    const box = this.box, tmp = this.tmpBox;
    box.makeEmpty();
    o.traverse((c: any) => {
      if (c.isLight || c.isCamera) { bad = true; return; }
      if (!c.isMesh && !c.isPoints && !c.isLine && !c.isSprite) return;
      if (c.isSprite) { tmp.setFromCenterAndSize(this.pos.setFromMatrixPosition(c.matrixWorld), this.sz.set(1, 1, 1)); box.union(tmp); return; }
      if (c.isInstancedMesh) { if (!c.boundingBox) c.computeBoundingBox(); if (c.boundingBox) box.union(tmp.copy(c.boundingBox).applyMatrix4(c.matrixWorld)); return; }
      const g = c.geometry; if (!g) return;
      if (!g.boundingBox) {
        // a feature geometry with NaN vertices made three log "computeBoundingBox(): Computed min/max have NaN values":
        // check first, never cull such a group, name it once so the feature can be fixed
        const pa = g.attributes?.position?.array as ArrayLike<number> | undefined;
        if (pa) for (let i = 0; i < pa.length; i++) if (pa[i] !== pa[i]) { bad = true; if (!this.nanWarned.has(o)) { this.nanWarned.add(o); console.warn(`[FeatureCull] NaN vertex positions in "${c.name || c.type}" under "${o.name || o.type}" - group left unculled`); } return; }
        g.computeBoundingBox();
      }
      if (g.boundingBox && isFinite(g.boundingBox.min.x)) box.union(tmp.copy(g.boundingBox).applyMatrix4(c.matrixWorld));
    });
    if (bad) return false;
    if (box.isEmpty()) return false;
    this.box.getBoundingSphere(this.sph);
    return isFinite(this.sph.radius);
  }

  private track(o: THREE.Object3D, c: THREE.Vector3, r: number) {
    const want = o.visible;
    const rec: Rec = { o, x: o.position.x, z: o.position.z, c: c.clone(), r, want, culled: false, t0: this.t, next: this.t + RECHECK + Math.random() * RECHECK };
    // the object's `visible` becomes an accessor (own property shadows Object3D's data property)
    Object.defineProperty(o, 'visible', {
      configurable: true, enumerable: true,
      get: () => rec.want && !rec.culled,
      set: (v: boolean) => { rec.want = !!v; },
    });
    this.recs.set(o, rec);
  }

  /** `o` left the scene for good (phone feature streaming teardown): drop it from the maps so it can be freed */
  forget(o: THREE.Object3D) { const rec = this.recs.get(o); if (rec) this.untrack(rec); this.pending.delete(o); }

  /** the player boarded it: hand `visible` back and never track it again */
  release(o: THREE.Object3D) { const rec = this.recs.get(o); if (rec) this.untrack(rec); this.pending.delete(o); this.ignore.add(o); }

  private untrack(rec: Rec) {
    const o = rec.o;
    delete (o as any).visible;
    o.visible = rec.want;
    this.recs.delete(rec.o);
    this.ignore.add(o);
  }

  update(dt: number) {
    if (!this.enabled) return;
    this.t += dt;
    const scene = this.game.gfx.scene;
    try {
      // 1) discover / settle candidates, a few per tick
      this.scanT -= dt;
      if (this.scanT <= 0) {
        this.scanT = 0.25;
        const ch = scene.children;
        const n = Math.min(24, ch.length);
        const t0 = performance.now();
        for (let k = 0; k < n && performance.now() - t0 < 2; k++) {
          if (this.cursor >= ch.length) this.cursor = 0;
          const o = ch[this.cursor++];
          if (!o || this.recs.has(o) || this.ignore.has(o) || !this.eligible(o)) continue;
          const p = this.pending.get(o);
          if (!p) {
            if (!this.measure(o)) { this.ignore.add(o); continue; }
            if (this.sph.radius > MAX_R) { this.ignore.add(o); continue; }
            this.pending.set(o, { t: this.t, c: this.sph.center.clone() });
          } else if (this.t - p.t >= SETTLE) {
            this.pending.delete(o);
            if (!this.measure(o) || this.sph.radius > MAX_R || this.sph.center.distanceTo(p.c) > 1.5) { this.ignore.add(o); continue; }
            this.track(o, this.sph.center, this.sph.radius + MARGIN);
          }
        }
      }
      // 2) slow re-measure of tracked groups (grown / moved ones are released for good)
      const cam = this.game.gfx.camera.position;
      this.cam.copy(cam);
      for (const rec of this.recs.values()) {
        // moved: a parked boat / bike / cart someone drives off. Release it now, not at the next 20 s re-measure
        if (Math.abs(rec.o.position.x - rec.x) + Math.abs(rec.o.position.z - rec.z) > 2) { this.untrack(rec); continue; }
        if (this.t >= rec.next) {
          rec.next = this.t + RECHECK;
          const wasCulled = rec.culled; rec.culled = false; // measure unaffected by our own hiding
          if (!this.measure(rec.o) || this.sph.radius + MARGIN > MAX_R || this.sph.center.distanceTo(rec.c) > rec.r * 0.25 + 3) { this.untrack(rec); continue; }
          rec.culled = wasCulled;
          rec.r = Math.max(rec.r, this.sph.radius + MARGIN);
          rec.c.copy(this.sph.center);
        }
        // 3) distance test with hysteresis
        const d = this.cam.distanceTo(rec.c);
        if (rec.culled) { if (d < rec.r + NEAR) rec.culled = false; }
        else if (d > rec.r + FAR) rec.culled = true;
      }
    } catch (e) { console.warn('[FeatureCull]', e); throw e; }
  }
}
