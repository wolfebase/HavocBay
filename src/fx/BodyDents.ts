import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';

/**
 * Real dents: a hard hit moves the points of the car's own body where it was hit. The bodies of one kind share their geometry, so a dented car gets its
 * own copy of positions and normals (everything else stays shared). At most CARS cars, only near the camera, only the close-up body (< 25 m).
 * Repaired, gone, or the seventh car: the shared body comes back. Off: ?dents=0. Look at it without a browser: node tools/drive-bench/run.mjs dents
 */
const CARS = 6, NEAR = 60, MAX = 0.5;
export const DENTS_ON = (() => { try { return new URLSearchParams(location.search).get('dents') !== '0'; } catch { return true; } })();
interface Part { mesh: THREE.Mesh; whole: THREE.BufferGeometry; own: THREE.BufferGeometry }
interface Dented { v: Vehicle; parts: Part[]; health: number; at: number }

const P = new THREE.Vector3(), N = new THREE.Vector3(), U = new THREE.Vector3(), M = new THREE.Matrix4(), S = new THREE.Vector3();
const smooth = (t: number) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
/** creased noise -1..1, the same for points that lie on each other (split corners stay together) */
const crease = (x: number, y: number, z: number) => Math.abs(Math.sin(x * 5.3 + z * 4.1 + 0.7)) + Math.abs(Math.sin(z * 7.7 - y * 6.1)) * 0.6 + Math.abs(Math.sin(y * 9.1 + x * 3.3 + 2)) * 0.4 - 1;

/** Push the body in around p along n (both in the geometry's own space); depth, radius and reach in its units. `whole` = the unhurt body. */
export function pushIn(own: THREE.BufferGeometry, whole: THREE.BufferGeometry, p: THREE.Vector3, n: THREE.Vector3, up: THREE.Vector3, depth: number, radius: number, reach: number, max: number, rough = 1) {
  const A = (own.attributes.position as THREE.BufferAttribute).array as Float32Array, O = (whole.attributes.position as THREE.BufferAttribute).array as Float32Array;
  const NA = (own.attributes.normal as THREE.BufferAttribute).array as Float32Array, NO = (whole.attributes.normal as THREE.BufferAttribute).array as Float32Array, cnt = O.length / 3;
  if (TOUCH.length < cnt) { TOUCH = new Uint8Array(cnt); SUM = new Float32Array(cnt * 3); }
  TOUCH.fill(0, 0, cnt); SUM.fill(0, 0, cnt * 3);
  let any = 0;
  for (let i = 0, k = 0; i < cnt; i++, k += 3) {
    const x = O[k] - p.x, y = O[k + 1] - p.y, z = O[k + 2] - p.z, q = x * n.x + y * n.y + z * n.z;
    if (q > reach) continue;
    const lx = x - q * n.x, ly = y - q * n.y, lz = z - q * n.z, l = Math.sqrt(lx * lx + ly * ly + lz * lz);
    if (l >= radius) continue;
    const side = smooth((1 - l / radius) * 1.5), t = q > 0 ? 1 - q / reach : 1, w = side * t * t, c = crease(O[k], O[k + 1], O[k + 2]);
    const d = depth * w * (0.82 + 0.3 * rough * c), rise = rough > 1 ? 0 : depth * side * t * (1 - t) * (0.9 + 0.9 * c) * lid(x * up.x + y * up.y + z * up.z, radius); // the lid buckles up behind the hit (a flank has no lid)
    let ax = A[k] + n.x * d + up.x * rise, ay = A[k + 1] + n.y * d + up.y * rise, az = A[k + 2] + n.z * d + up.z * rise;
    const high = (ax - O[k]) * up.x + (ay - O[k + 1]) * up.y + (az - O[k + 2]) * up.z - max * 0.28; if (high > 0) { ax -= up.x * high; ay -= up.y * high; az -= up.z * high; } // many bumps never add up to a bubble
    const mx = ax - O[k], my = ay - O[k + 1], mz = az - O[k + 2], m = Math.sqrt(mx * mx + my * my + mz * mz);
    if (m > max) { const f = max / m; ax = O[k] + mx * f; ay = O[k + 1] + my * f; az = O[k + 2] + mz * f; }
    A[k] = ax; A[k + 1] = ay; A[k + 2] = az;
    if (m > max * 0.01) { TOUCH[i] = 1; any++; }
  }
  if (!any) return 0;
  // new normals: the flat face of every moved triangle, averaged per point and mixed into the smooth one (sharp folds, soft edge of the dent)
  const ix = own.index?.array, tn = (ix ? ix.length : cnt) / 3;
  for (let t = 0; t < tn; t++) {
    const a = ix ? ix[t * 3] : t * 3, b = ix ? ix[t * 3 + 1] : t * 3 + 1, c = ix ? ix[t * 3 + 2] : t * 3 + 2;
    if (!(TOUCH[a] | TOUCH[b] | TOUCH[c])) continue;
    const a3 = a * 3, b3 = b * 3, c3 = c * 3, ux = A[b3] - A[a3], uy = A[b3 + 1] - A[a3 + 1], uz = A[b3 + 2] - A[a3 + 2], vx = A[c3] - A[a3], vy = A[c3 + 1] - A[a3 + 1], vz = A[c3 + 2] - A[a3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * NO[a3] + ny * NO[a3 + 1] + nz * NO[a3 + 2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
    SUM[a3] += nx; SUM[a3 + 1] += ny; SUM[a3 + 2] += nz; SUM[b3] += nx; SUM[b3 + 1] += ny; SUM[b3 + 2] += nz; SUM[c3] += nx; SUM[c3 + 1] += ny; SUM[c3 + 2] += nz;
  }
  for (let i = 0, k = 0; i < cnt; i++, k += 3) {
    if (!TOUCH[i]) continue;
    const l = Math.hypot(SUM[k], SUM[k + 1], SUM[k + 2]); if (l < 1e-12) continue;
    const f = Math.min(1, Math.hypot(A[k] - O[k], A[k + 1] - O[k + 1], A[k + 2] - O[k + 2]) / (max * 0.12)) / l;
    const nx = NO[k] * (1 - f * l) + SUM[k] * f, ny = NO[k + 1] * (1 - f * l) + SUM[k + 1] * f, nz = NO[k + 2] * (1 - f * l) + SUM[k + 2] * f, L = Math.hypot(nx, ny, nz) || 1;
    NA[k] = nx / L; NA[k + 1] = ny / L; NA[k + 2] = nz / L;
  }
  (own.attributes.position as THREE.BufferAttribute).needsUpdate = true; (own.attributes.normal as THREE.BufferAttribute).needsUpdate = true;
  return any;
}
/** bonnet and boot lid rise, sills hardly, seats and roof not at all */
const lid = (h: number, r: number) => (h < 0 ? 0.25 : Math.max(0, 1 - (h / (r * 0.6)) ** 4));
let TOUCH = new Uint8Array(0), SUM = new Float32Array(0);

function copyOf(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const c = new THREE.BufferGeometry();
  for (const k in g.attributes) c.setAttribute(k, k === 'position' || k === 'normal' ? (g.attributes[k] as THREE.BufferAttribute).clone() : g.attributes[k]);
  c.setIndex(g.index); for (const q of g.groups) c.addGroup(q.start, q.count, q.materialIndex);
  c.boundingBox = g.boundingBox; c.boundingSphere = g.boundingSphere; // points only move inwards
  c.userData.shared = true; // Vehicle.dispose leaves it to us
  return c;
}
/** free only what the copy owns: the other buffers belong to the body all cars of the kind share */
function free(g: THREE.BufferGeometry) { for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k); g.setIndex(null); g.dispose(); }

export class BodyDents {
  private list: Dented[] = [];
  hits = 0; ms = 0; worst = 0;
  get cars() { return this.list.length; }

  /** `slide` = m/s the other thing went along the car's side, + to the front
   *  v was pushed along n (world, level, away from what it hit) by `dv` m/s in one step; `at` = where, on the body's edge */
  hit(v: Vehicle, at: THREE.Vector3, n: THREE.Vector3, dv: number, now: number, cam: THREE.Vector3, slide = 0) {
    if (!DENTS_ON || !(dv > 3) || v.position.distanceToSquared(cam) > NEAR * NEAR) return;
    let d = this.list.find((q) => q.v === v);
    if (d && now - d.at < 0.2) return;
    const t0 = performance.now();
    if (!d) {
      const lod = (v as any).fx?.lod as THREE.LOD | undefined, body = lod?.levels[0]?.object.children[0] as THREE.Mesh | undefined;
      if (!body?.isMesh || !body.geometry.attributes.normal || (body.geometry.attributes.position as any).isInterleavedBufferAttribute) return;
      if (this.list.length >= CARS) { let far = 0; for (let i = 1; i < this.list.length; i++) if (this.list[i].v.position.distanceToSquared(cam) > this.list[far].v.position.distanceToSquared(cam)) far = i; this.mend(far); }
      d = { v, parts: [], health: v.health, at: now };
      for (const m of [body, ...(body.children as THREE.Mesh[])]) if (m.isMesh && m.geometry.attributes.normal) { const own = copyOf(m.geometry); d.parts.push({ mesh: m, whole: m.geometry, own }); m.geometry = own; }
      this.paint(v, 1); this.list.push(d);
    }
    d.at = now; d.health = v.health;
    const m = d.parts[0].mesh; m.updateWorldMatrix(true, false);
    M.copy(m.matrixWorld).invert(); const k = 1 / S.setFromMatrixScale(m.matrixWorld).x;
    P.copy(at).applyMatrix4(M); N.copy(n).transformDirection(M); U.set(0, 1, 0).transformDirection(M);
    const door = Math.abs(N.z) < 0.6; // a flank is one smooth sheet: a narrow, crumpled dent shows, a wide one looks like the shape of the car
    const depth = (door ? Math.min(0.46, 0.09 + dv * 0.03) : Math.min(0.42, 0.05 + dv * 0.022)) * k, wide = (door ? 0.6 + Math.min(0.35, dv * 0.025) : 0.75 + Math.min(0.55, dv * 0.03)) * k;
    if (door && dv > 4) this.scrape(v, P, wide * 0.95, slide);
    for (const p of d.parts) pushIn(p.own, p.whole, P, N, U, depth, wide, 1.15 * k, MAX * k, door ? 2 : 1);
    this.hits++; this.ms = performance.now() - t0; this.worst = Math.max(this.worst, this.ms);
  }

  /** now and then: repaired or removed cars give their copy back */
  tidy(vehicles: readonly Vehicle[]) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      if (!vehicles.includes(d.v)) this.mend(i);
      else if (d.v.health > d.health + 15) this.mend(i);
      else d.health = Math.min(d.health, d.v.health);
    }
  }
  private mend(i: number) {
    const d = this.list[i]; this.list.splice(i, 1);
    for (const p of d.parts) { if (p.mesh.geometry === p.own) p.mesh.geometry = p.whole; free(p.own); }
    this.paint(d.v, 0);
  }
  /** paint off where the side was hit: the newest two places */
  private scrape(v: Vehicle, p: THREE.Vector3, r: number, slide: number) {
    const w = (slide < 0 ? -1 : 1) * (Math.min(r, 9) + 10 * Math.min(9, Math.round(Math.abs(slide) * 1.2))); // unpacked in VehicleVisuals SCRAPE_FRAG
    for (const m of (v as any).paintMats ?? []) { const s = m.userData.paintExtra?.uScrape.value as THREE.Vector4[] | undefined; if (s) { s[1].copy(s[0]); s[0].set(p.x, p.y, p.z, w); } }
  }
  /** the old light dent of the paint shader (paint only, up to 12 cm) steps aside, or lamps and paint would part */
  private paint(v: Vehicle, on: number) { for (const m of (v as any).paintMats ?? []) { const u = m.userData.paintExtra?.uDims; if (u) u.value.w = on; if (!on) for (const s of m.userData.paintExtra?.uScrape.value ?? []) s.w = 0; } }
  clear() { while (this.list.length) this.mend(0); }
}
