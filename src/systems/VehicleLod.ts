import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

/**
 * The ONE owner of what a vehicle shows at a distance (replaces the vehicle half of Lod.ts, VehicleFarDiet 1-4,
 * VehicleHeadlightFarDiet, VehicleDetailSleepDiet and TrafficFarDiet, which each saved / restored `visible` on the same
 * cars). Distance is measured from the CAMERA. Do not add another system that hides, freezes or sleeps vehicles: add a
 * tier here. Physics far away belongs to src/ai/FarCars.ts, the ride under the player to src/systems/RideGuard.ts.
 *
 *   player's car           always full detail, always casts
 *   < SHADOW               casts shadows
 *   < DETAIL (hysteresis)  every mesh; beyond: only the body (largest mesh)
 *   < HIDE (hysteresis)    drawn; beyond: hidden, and an AI car is one box in a shared InstancedMesh
 */
const SHADOW = 70, DETAIL = 85, HIDE = 260, HYST = 8;
const PASS = 6; // every car is looked at once per PASS frames, a slice per frame

interface Rec { meshes: THREE.Mesh[]; body: THREE.Mesh | null; count: number; shadow: boolean; detail: boolean; shown: boolean; fresh: boolean }

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _o = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

export class VehicleLod implements System {
  private recs = new Map<Vehicle, Rec>();
  private cursor = 0;
  private pass = 0;
  private boxes: THREE.InstancedMesh;
  private far: Vehicle[] = [];
  private last: Vehicle | null = null;
  private hidden = 0;
  private static CAP = 192;

  constructor(private game: Game) {
    (game as any).vehicleLod = this;
    const b = (this.boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.15 }), VehicleLod.CAP));
    b.name = 'vehicle-far-boxes';
    b.castShadow = b.receiveShadow = b.frustumCulled = false;
    b.userData.dynamic = true;
    b.count = 0; b.visible = false;
    b.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(b);
  }

  private rec(v: Vehicle): Rec {
    let r = this.recs.get(v);
    if (!r) { r = { meshes: [], body: null, count: -1, shadow: false, detail: true, shown: true, fresh: true }; this.recs.set(v, r); }
    // GLB bodies arrive asynchronously: recount now and then, staggered per car
    if (r.count < 0 || ((this.pass + (v.mesh.id & 7)) & 7) === 0) {
      let n = 0;
      v.mesh.traverse(() => { n++; });
      if (n !== r.count) {
        r.count = n; r.fresh = true; r.meshes.length = 0; r.body = null;
        let big = -1;
        v.mesh.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          r!.meshes.push(m);
          const g = m.geometry, k = g?.index ? g.index.count : g?.attributes?.position?.count ?? 0;
          if (k > big) { big = k; r!.body = m; }
        });
      }
    }
    return r;
  }

  private apply(v: Vehicle, d: number, mine: boolean) {
    const r = this.rec(v);
    const shown = mine || d < (r.shown ? HIDE + HYST : HIDE);
    const detail = mine || d < (r.detail ? DETAIL + HYST : DETAIL);
    const shadow = mine || d < SHADOW;
    r.shown = shown;
    if (v.mesh.visible !== shown) v.mesh.visible = shown;
    if (r.fresh || r.shadow !== shadow) { r.shadow = shadow; for (const m of r.meshes) m.castShadow = shadow && !m.userData.noCast; } // noCast: glass
    if (r.fresh || r.detail !== detail) { r.detail = detail; for (const m of r.meshes) if (m !== r.body) m.visible = detail; else if (!m.visible) m.visible = true; }
    r.fresh = false;
  }

  update() {
    const g = this.game, vs = g.vehicles, cam = g.gfx.camera.position, pv = g.player.vehicle;
    if (pv !== this.last) { this.last = pv; if (pv) this.apply(pv, 0, true); } // the moment you take the wheel, not a pass later
    let n = Math.ceil(vs.length / PASS);
    while (n-- > 0 && vs.length) {
      if (this.cursor >= vs.length) { this.cursor = 0; this.endPass(); }
      const v = vs[this.cursor++];
      if (v?.mesh) this.apply(v, v.position.distanceTo(cam), v === pv);
    }
    this.drawBoxes();
  }

  /** once per round over all cars: which ones are boxes, and forget cars that left the world */
  private endPass() {
    this.pass++;
    this.far.length = 0; this.hidden = 0;
    for (const v of this.game.vehicles) {
      const r = this.recs.get(v);
      if (!r || r.shown) continue;
      this.hidden++;
      if (v.driver === 'ai' && !v.destroyed && this.far.length < VehicleLod.CAP) {
        this.boxes.setColorAt(this.far.length, v.bodyMat.color);
        this.far.push(v);
      }
    }
    if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
    if (this.recs.size > this.game.vehicles.length) for (const v of this.recs.keys()) if (!this.game.vehicles.includes(v)) this.recs.delete(v);
  }

  private drawBoxes() {
    const b = this.boxes, far = this.far;
    let n = 0;
    for (let i = 0; i < far.length; i++) {
      const v = far[i], s = v.spec;
      const live = v.body.isValid() && this.recs.get(v)?.shown === false;
      if (live) { _q.copy(v.quaternion); _p.copy(v.position).add(_o.set(0, s.cy, s.cz).applyQuaternion(_q)); _s.set(s.hx * 2, s.hy * 2, s.hz * 2); } else _s.setScalar(0);
      b.setMatrixAt(n++, _m.compose(_p, _q, _s));
    }
    b.count = n;
    if (b.visible !== n > 0) b.visible = n > 0;
    if (n) b.instanceMatrix.needsUpdate = true;
  }

  debug() { return { active: true, visible: this.boxes.visible, tracked: this.recs.size, hidden: this.hidden, boxes: this.far.length }; }

  dispose() {
    for (const v of this.recs.keys()) this.apply(v, 0, true);
    this.recs.clear(); this.far.length = 0;
    this.game.gfx.scene.remove(this.boxes);
    this.boxes.geometry.dispose(); (this.boxes.material as THREE.Material).dispose(); this.boxes.dispose();
    delete (this.game as any).vehicleLod;
  }
}
