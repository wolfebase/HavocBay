import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { rideRoot } from './RideGuard';
import { CamClearInst } from './CamClearInst';
import { hits as hitsBig } from './MeshCells';
import { programSort } from '../render/ProgramSort';

/**
 * Nothing stands between the chase camera and the player's ride. Walls have colliders: the camera pulls in (Game.updateCamera). This takes care
 * of the rest: sets, stalls, crates, signs one can drive through, and cars right under the lens. What really covers the ride (three rays from the
 * camera to the car) is taken off the picture for a moment (render layer, so `visible` stays its owner's business).
 * What to look at comes from the renderer itself: the list of meshes it drew in the last picture. So a set that was built a moment ago counts from its
 * first picture on (an index of the scene took 40 s and more for a round on the stream and missed what was built meanwhile). 8 times a second, looking LEAD s ahead.
 * Lamp posts and trunks (instances, merged for the main pass) still come from a slow walk over the scene: CamClearInst. `game.camClear.debug()`.
 */
const NODES = 260, ROUND = 25, HOLD = 0.35, LEAD = 0.14;
/** up to this size a thing is a prop whatever it is; up to HUGE it goes only if it stands in the middle of the view: the camera's own ray found no wall there, so one can drive through it */
const BIG = 64, TALL = 60, HUGE = 400;
const GROUND = /^(terrain|asphalt|road|ground|ocean|sidewalk)|bridge/i; // 'water-balloon-stalls' is none

export class CamClear implements System {
  private stack: THREE.Object3D[] = []; private known = new WeakMap<THREE.Object3D, number>(); private due: THREE.Object3D[] = []; private lookT = 0; private late = 0; private wait = 0; private walking = false; private looked = false;
  private off = new Map<THREE.Object3D, number>(); // hidden -> until (game time)
  private t = 0; private n = 0; private ms = 0; private last = '';
  private rc = new THREE.Raycaster(); private hits: THREE.Intersection[] = [];
  private a = new THREE.Vector3(); private b = new THREE.Vector3(); private c = new THREE.Vector3(); private d = new THREE.Vector3(); private bx = new THREE.Box3(); private sp = new THREE.Sphere(); private was = new THREE.Vector3(); private drawn = 0; private tested = 0;
  private lead = new THREE.Vector3();
  enabled = (() => { try { return new URLSearchParams(location.search).get('camclear') !== '0'; } catch { return true; } })();
  private dist = 0; // camera to ride, 0 = nobody rides
  /** lamp posts, trunks, signals: drawn as instances */ inst = new CamClearInst(); private rays = [new THREE.Raycaster(), new THREE.Raycaster(), new THREE.Raycaster()];
  /** put every hidden instance back now: before somebody saves or rewrites its matrix */ showAll() { this.inst.release(Infinity); }

  constructor(private game: Game) { (game as any).camClear = this; }

  debug() { return { active: this.enabled, visible: false, drawn: this.drawn, depth: programSort.depth, tested: this.tested, hidden: this.off.size, total: this.n, poles: this.inst.total, polesHidden: this.inst.hidden, polesIndexed: this.inst.indexed, lastPole: this.inst.last, late: this.late, last: this.last, ms: +this.ms.toFixed(2) }; }

  update(dt: number) {
    const g = this.game as any, ride = this.enabled ? (g.player.vehicle ?? g.flying) : null, root = rideRoot(ride);
    this.inst.scan(dt, this.game.gfx.camera.position, this.game.gfx.scene);
    if (!root) { this.dist = 0; if (this.inst.hidden) this.showAll(); if (this.off.size) this.release(Infinity); return; }
    this.walk(dt); this.fresh(dt);
    if ((this.t += dt) < 0.125) return;
    const step = this.t; this.t = 0;
    const t0 = performance.now(), cam = this.game.gfx.camera, now = this.game.time;
    this.b.copy(ride.position ?? root.position); this.b.y += 0.35;
    this.a.copy(cam.position);
    const D = this.a.distanceTo(this.b);
    this.dist = D < 26 && D > 2 ? D : 0;
    if (this.dist) {
      this.cars(ride, now);
      // where both will be at the next look; a jump (respawn, train) is no speed
      this.d.copy(this.b).sub(this.was); this.was.copy(this.b);
      if (this.d.lengthSq() < (90 * step) ** 2) { this.d.multiplyScalar(LEAD / step); this.a.add(this.d); this.b.add(this.d); } else this.d.set(0, 0, 0);
      this.lead.copy(this.d);
      const sx = -(this.b.z - this.a.z) / D, sz = (this.b.x - this.a.x) / D;
      for (let q = 0; q < 3; q++) this.aim(this.rays[q], q - 1, sx, sz, D);
      this.props(root, now, D);
      this.inst.check(this.a, this.b, D, this.rays, now, this.game.gfx.scene);
      this.a.sub(this.lead); this.b.sub(this.lead); // over() is asked between two looks
    }
    this.release(now); this.inst.release(now);
    this.ms += (performance.now() - t0 - this.ms) * 0.1;
  }

  /** the scene, a slice a frame: finds the instanced meshes */
  private walk(dt: number) {
    const st = this.stack;
    if (!this.walking) {
      if ((this.wait -= dt) > 0) return;
      this.walking = true; st.length = 0; st.push(this.game.gfx.scene);
    }
    for (let k = 0; k < NODES && st.length; k++) this.index(st.pop()!, st);
    if (!st.length) { this.walking = false; this.wait = ROUND; }
  }

  /** once a second: objects that were not there before are looked through at once */
  private fresh(dt: number) {
    const q = this.due;
    for (let k = 0; k < NODES && q.length; k++) { this.index(q.pop()!, q); this.late++; }
    if ((this.lookT -= dt) > 0) return;
    this.lookT = 1;
    const c = this.game.gfx.scene.children, first = !this.looked; this.looked = true;
    for (let i = 0; i < c.length; i++) {
      const o = c[i], n = o.children.length, k = this.known.get(o);
      if (k === n) continue;
      this.known.set(o, n);
      if (first) continue; // the first round has them
      if (k === undefined) q.push(o);
      else for (let j = k; j < n; j++) q.push(o.children[j]); // a group that stood empty until the player came near
    }
  }

  private index(o: THREE.Object3D, st: THREE.Object3D[]) {
    const ud = o.userData;
    if (ud.vehicle || ud.ride || (o as any).isLight || (o as any).isBone) return;
    for (let i = 0; i < o.children.length; i++) st.push(o.children[i]);
    if ((o as any).isInstancedMesh) this.inst.add(o as THREE.InstancedMesh);
  }

  /** everything the last picture drew: is it between camera and ride? */
  private props(root: THREE.Object3D, now: number, D: number) {
    const L = programSort.lists.get(this.game.gfx.scene) as any;
    this.drawn = this.tested = 0;
    // those already gone: still in the way? then a little longer
    for (const o of this.off.keys()) if (this.still(o, D)) this.off.set(o, now + HOLD);
    if (L) { this.list(L.opaque, root, now, D); this.list(L.transmissive, root, now, D); this.list(L.transparent, root, now, D); }
  }
  private still(o: THREE.Object3D, D: number): boolean {
    if (!o.visible) return false;
    const m = o as THREE.Mesh;
    if (m.isMesh && !(m as any).isSkinnedMesh && m.geometry?.attributes?.position && this.between(m, D) && this.covers(m, true)) return true;
    for (let i = 0; i < o.children.length; i++) if (this.still(o.children[i], D)) return true;
    return false;
  }
  private list(items: readonly { object: THREE.Object3D | null }[], root: THREE.Object3D, now: number, D: number) {
    this.drawn += items.length;
    for (let i = 0; i < items.length; i++) {
      const m = items[i].object as THREE.Mesh | null;
      if ((m as any)?.isInstancedMesh) { this.inst.add(m as unknown as THREE.InstancedMesh); continue; }
      if (!m?.isMesh || (m as any).isSkinnedMesh || (m as any).isBatchedMesh || m.layers.mask === 0 || !m.geometry?.attributes?.position) continue;
      if (!this.between(m, D) || (!Array.isArray(m.material) && m.material.depthWrite === false)) continue; // glows, ground marks
      this.tested++;
      if (!this.size(m) || !this.covers(m)) continue;
      const car = this.carOf(m);
      if (car === root) continue;
      if (car) { this.hide(car, now, car.name); continue; } // whole, with whatever was hung on it since (a car that is in nobody's list, a new level of detail)
      if (this.shown(m, root)) this.hide(m, now, m.name || this.owner(m));
    }
  }
  /** its ball against the line camera - ride, one car width thick */
  private between(m: THREE.Mesh, D: number): boolean {
    const g = m.geometry, s = this.sp, A = this.a, T = this.b;
    if (!g.boundingSphere) g.computeBoundingSphere();
    s.copy(g.boundingSphere!).applyMatrix4(m.matrixWorld);
    const c = s.center, ux = (T.x - A.x) / D, uy = (T.y - A.y) / D, uz = (T.z - A.z) / D, dx = c.x - A.x, dy = c.y - A.y, dz = c.z - A.z;
    const t = Math.max(0, Math.min(D, dx * ux + dy * uy + dz * uz)), r = s.radius + 1.3;
    return (dx - ux * t) ** 2 + (dy - uy * t) ** 2 + (dz - uz * t) ** 2 < r * r;
  }
  private wide = false;
  /** big enough to cover a car, and not the ground */
  private size(m: THREE.Mesh): boolean {
    const g = m.geometry, bx = this.bx;
    if (!g.boundingBox) g.computeBoundingBox();
    bx.copy(g.boundingBox!).applyMatrix4(m.matrixWorld);
    const w = bx.max.x - bx.min.x, h = bx.max.y - bx.min.y, l = bx.max.z - bx.min.z;
    if (!(h > 0.5) || Math.max(w, l) < 0.7 || w > HUGE || l > HUGE || h > HUGE || g.attributes.position.count > 60000) return false;
    if (!this.rays[0].ray.intersectsBox(bx) && !this.rays[1].ray.intersectsBox(bx) && !this.rays[2].ray.intersectsBox(bx)) return false; // spares most triangles
    this.wide = w > BIG || l > BIG || h > TALL;
    if (!this.wide) return true;
    for (let o: THREE.Object3D | null = m; o; o = o.parent) if (o.userData.landmark || (o.name && GROUND.test(o.name))) return false;
    return true;
  }
  /** do the triangles of m cross one of the rays camera -> left / middle / right of the car? */
  private covers(m: THREE.Mesh, gone = false): boolean {
    const mask = m.layers.mask; m.layers.mask = 1; // the raycaster skips layers it cannot see
    const fast = m.geometry.attributes.position.count > 400 && !Array.isArray(m.material) && !m.geometry.morphAttributes.position;
    const wide = this.wide && !gone;
    let hit = false;
    for (let q = 0; q < 3 && !hit; q++) {
      if (wide && q !== 1) continue;
      if (fast) { hit = hitsBig(m, this.rays[q]); continue; }
      this.hits.length = 0; m.raycast(this.rays[q], this.hits); hit = this.hits.length > 0;
    }
    m.layers.mask = mask;
    return hit;
  }
  private aim(rc: THREE.Raycaster, q: number, sx: number, sz: number, D: number) {
    this.c.set(this.b.x + sx * q * 1.1 - this.a.x, this.b.y - this.a.y, this.b.z + sz * q * 1.1 - this.a.z).normalize();
    this.d.set(this.a.x + sx * q * 0.5, this.a.y, this.a.z + sz * q * 0.5);
    rc.set(this.d, this.c); rc.far = Math.max(1, D - 0.6); rc.near = 0;
  }
  private carOf(m: THREE.Object3D) { for (let o: THREE.Object3D | null = m; o; o = o.parent) if (o.userData.vehicle || o.name.startsWith('vehicle:')) return o; return null; }
  private shown(m: THREE.Object3D, root: THREE.Object3D): boolean {
    for (let o: THREE.Object3D | null = m; o; o = o.parent) if (!o.visible || o === root || o.userData.vehicle || o.userData.ride) return false; // cars have cars()
    return true;
  }
  private owner(m: THREE.Object3D) { let s = ''; for (let o: THREE.Object3D | null = m; o; o = o.parent) if (o.name) { s = o.name; break; } return s; }

  /** other cars: under or over the lens, or in the line of sight */
  private cars(ride: Vehicle, now: number) {
    const A = this.a;
    for (const v of this.game.vehicles) {
      if (v === ride || !v.mesh) continue;
      const p = v.position, dx = A.x - p.x, dz = A.z - p.z;
      if (dx * dx + dz * dz > 400) continue;
      if (!this.over(p.x, p.y, p.z, v.yaw, v.spec.hx, v.spec.hy, v.spec.hz)) continue;
      if (this.off.has(v.mesh)) { this.off.set(v.mesh, now + HOLD); v.mesh.traverse(maskOff); /* its model may have been loaded only now */ } else this.hide(v.mesh, now, v.kind);
    }
  }

  /** is a car body with this centre, heading and half size under the lens or in front of the player's ride? (HeroTraffic asks for its ghosts, too) */
  over(x: number, y: number, z: number, yaw: number, hx: number, hy: number, hz: number): boolean {
    const A = this.a, T = this.b, D = this.dist;
    if (D <= 0) return false;
    const dx = A.x - x, dz = A.z - z;
    if (dx * dx + dz * dz > 900) return false;
    // both ends in the car's own axes, slab test (a bus roof is as high as the lens: it fills the corner of the picture from further aside)
    const s = Math.sin(yaw), c = Math.cos(yaw), ax = dx * c - dz * s, az = dx * s + dz * c, ay = A.y - y;
    if (Math.abs(ax) < hx + (hy > 1.4 ? 2.7 : 1.7) && Math.abs(az) < hz + 1.7 && ay < hy + 3.2) return true;
    const u = Math.max(0, 1 - 2.4 / D), ex = T.x - x, ez = T.z - z, bx = ax + ((ex * c - ez * s) - ax) * u, bz = az + ((ex * s + ez * c) - az) * u, by = ay + ((T.y - y) - ay) * u;
    return slab(ax, ay, az, bx, by, bz, hx + 0.25, hy + 0.1, hz + 0.1);
  }

  private hide(o: THREE.Object3D, now: number, what: string) {
    this.off.set(o, now + HOLD); this.n++; this.last = what;
    if ((o as THREE.Mesh).isMesh) maskOff(o); else o.traverse(maskOff);
  }
  private release(now: number) {
    for (const [o, until] of this.off) if (now >= until) { this.off.delete(o); if ((o as THREE.Mesh).isMesh) maskOn(o); else o.traverse(maskOn); }
  }
}

const maskOff = (o: THREE.Object3D) => { if (o.layers.mask !== 0) { o.userData.ccMask = o.layers.mask; o.layers.mask = 0; } };
const maskOn = (o: THREE.Object3D) => { const m = o.userData.ccMask; if (m !== undefined) { o.layers.mask = m; delete o.userData.ccMask; } };
/** segment against a box round the origin */
function slab(ax: number, ay: number, az: number, bx: number, by: number, bz: number, hx: number, hy: number, hz: number): boolean {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const a = k === 0 ? ax : k === 1 ? ay : az, d = (k === 0 ? bx : k === 1 ? by : bz) - a, h = k === 0 ? hx : k === 1 ? hy : hz;
    if (Math.abs(d) < 1e-6) { if (Math.abs(a) > h) return false; continue; }
    const u = (-h - a) / d, w = (h - a) / d;
    t0 = Math.max(t0, Math.min(u, w)); t1 = Math.min(t1, Math.max(u, w));
    if (t0 > t1) return false;
  }
  return true;
}
