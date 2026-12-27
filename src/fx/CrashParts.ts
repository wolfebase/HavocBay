import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';

/**
 * What a hard crash tears off a car: bumper, bonnet, door, wing, hubcap, grille. Bent sheet metal with a thickness and a dark inside, in the car's paint
 * (instance colour x vertex colour). One InstancedMesh per kind, only drawn while such a part is around; EACH of a kind at most, 24 in all.
 * They fly, tumble, scrape along the road with sparks and come to rest on their belly or back. Look at them: node tools/drive-bench/run.mjs dents
 */
export type PartKind = 'bumper' | 'bonnet' | 'door' | 'wing' | 'hubcap' | 'grille';
export const PART_KINDS: PartKind[] = ['bumper', 'bonnet', 'door', 'wing', 'hubcap', 'grille'];
const EACH = 4, LIFE = 14, OUT: [number, number, number] = [1, 1, 1], IN: [number, number, number] = [0.045, 0.047, 0.05], TRIM: [number, number, number] = [0.03, 0.03, 0.033];

/** a sheet over u, v = 0..1: outside, inside (th below) and the four edges */
function sheet(nu: number, nv: number, th: number, f: (u: number, v: number) => [number, number, number], hole?: (u: number, v: number) => boolean): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], nor: number[] = [], NN: THREE.Vector3[] = [], A: THREE.Vector3[] = [], B: THREE.Vector3[] = [], e = 1e-3, V = (u: number, v: number) => new THREE.Vector3(...f(u, v));
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = i / nu, v = j / nv, p = V(u, v), n = V(u, Math.min(1, v + e)).sub(V(u, Math.max(0, v - e))).cross(V(Math.min(1, u + e), v).sub(V(Math.max(0, u - e), v))).normalize();
    A.push(p); B.push(p.clone().addScaledVector(n, -th)); NN.push(n);
  }
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, k: [number, number, number]) => { for (const q of [a, b, c]) { pos.push(q.x, q.y, q.z); col.push(...k); } };
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, k: [number, number, number], ns?: number[], sg = 1) => {
    tri(a, b, c, k); tri(a, c, d, k);
    const f = b.clone().sub(a).cross(c.clone().sub(a)).normalize(); for (const q of [0, 1, 2, 0, 2, 3]) { const n = ns ? NN[ns[q]] : f; nor.push(n.x * (ns ? sg : 1), n.y * (ns ? sg : 1), n.z * (ns ? sg : 1)); }
  };
  const id = (i: number, j: number) => j * (nu + 1) + i, open = (i: number, j: number) => i < 0 || j < 0 || i >= nu || j >= nv || !!hole?.((i + 0.5) / nu, (j + 0.5) / nv);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    if (open(i, j)) continue;
    const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
    quad(A[a], A[d], A[c], A[b], OUT, [a, d, c, b]); quad(B[a], B[b], B[c], B[d], IN, [a, b, c, d], -1);
    if (open(i, j - 1)) quad(A[a], A[b], B[b], B[a], IN); if (open(i, j + 1)) quad(A[c], A[d], B[d], B[c], IN);
    if (open(i - 1, j)) quad(A[d], A[a], B[a], B[d], IN); if (open(i + 1, j)) quad(A[b], A[c], B[c], B[b], IN);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}
function solid(g: THREE.BufferGeometry, k: [number, number, number]) {
  const q = g.index ? g.toNonIndexed() : g; q.deleteAttribute('uv'); q.computeVertexNormals(); const n = q.attributes.position.count, c = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.set(k, i * 3);
  q.setAttribute('color', new THREE.BufferAttribute(c, 3)); return q;
}
const box = (w: number, h: number, l: number, x: number, y: number, z: number, k: [number, number, number]) => solid(new THREE.BoxGeometry(w, h, l).translate(x, y, z), k);
const fold = (t: number) => Math.max(0, 1 - Math.abs(t));

/** outside up (+y), metres; bumper and bonnet are 1.7 / 1.4 m wide and scaled to the car */
export function partGeometry(kind: PartKind): THREE.BufferGeometry {
  let g: THREE.BufferGeometry | null = null;
  if (kind === 'bumper') { // a C-shaped bar, bowed, snapped upwards at one end
    const bend = (u: number) => -0.2 * (2 * u - 1) ** 2 + 0.16 * Math.max(0, u - 0.7) / 0.3;
    g = mergeGeometries([
      sheet(14, 6, 0.02, (u, v) => { const a = (v - 0.5) * 2.5; return [(u - 0.5) * 1.7, 0.1 * Math.cos(a) + bend(u) - 0.05, 0.2 * Math.sin(a) + 0.05 * Math.sin(u * 9)]; }, (u, v) => v > 0.55 && v < 0.75 && Math.abs(u - 0.45) < 0.2),
      box(0.5, 0.03, 0.09, -0.08, 0.0, 0.05, TRIM), box(0.05, 0.1, 0.05, -0.5, -0.09, 0, IN), box(0.05, 0.1, 0.05, 0.4, -0.06, 0, IN)]);
  } else if (kind === 'bonnet') { // crowned lid with a fold across, as after a head-on hit
    g = mergeGeometries([
      sheet(10, 12, 0.018, (u, v) => { const x = (u - 0.5) * 2; return [x * 0.7 * (1 - 0.1 * v), 0.05 * (1 - x * x) + 0.17 * fold((v - 0.45 - x * 0.08) / 0.4) + 0.012 * Math.sin(u * 13 + v * 7), (v - 0.5) * 1.02 - 0.05 * x * x * v]; }),
      box(1.0, 0.03, 0.05, 0, 0.1, 0.02, IN), box(0.05, 0.03, 0.7, 0.36, 0.02, 0.05, IN), box(0.05, 0.03, 0.7, -0.36, 0.02, 0.05, IN)]);
  } else if (kind === 'door') { // skin with a crease and a dent, empty window frame, handle, dark trim inside
    g = mergeGeometries([
      sheet(10, 7, 0.035, (u, v) => { const r = Math.hypot(u - 0.55, v - 0.45) / 0.4; return [(u - 0.5) * 1.12, 0.05 * Math.sin(v * 2.6) + (v > 0.55 ? 0.012 : 0) - 0.06 * Math.max(0, 1 - r) ** 1.5, (v - 0.5) * 0.66 + 0.03 * u]; }),
      box(1.0, 0.03, 0.045, 0.05, 0.03, 0.72, TRIM), box(0.045, 0.03, 0.42, -0.52, 0.03, 0.53, TRIM), box(0.045, 0.03, 0.42, 0.53, 0.03, 0.53, TRIM), box(0.17, 0.025, 0.035, -0.36, 0.075, 0.2, TRIM), box(0.86, 0.04, 0.42, 0, -0.075, 0, IN)]);
  } else if (kind === 'wing') { // front wing: cut out round the wheel, rolled over at the top, crumpled at the front
    const R = 0.36;
    g = sheet(16, 6, 0.018, (u, v) => { const x = (u - 0.5) * 1.05, low = -0.3 + Math.sqrt(Math.max(0, R * R - (x - 0.04) ** 2)) * 1.0, z = low + (0.32 - low) * v; return [x + 0.03 * Math.sin(v * 8) * fold(u / 0.3), 0.02 - 0.2 * Math.max(0, v - 0.7) ** 1.3 * 2 + 0.09 * fold((u - 0.16) / 0.14), z]; });
  } else if (kind === 'hubcap') {
    const p: THREE.BufferGeometry[] = [solid(new THREE.LatheGeometry([[0.0, 0.0], [0.2, -0.015], [0.225, 0.03], [0.245, 0.0], [0.235, -0.03]].map(([x, y]) => new THREE.Vector2(x, y)).reverse(), 22), [0.14, 0.14, 0.15]), solid(new THREE.CylinderGeometry(0.05, 0.06, 0.05, 12).translate(0, 0.02, 0), OUT)];
    for (let i = 0; i < 7; i++) { const b = new THREE.BoxGeometry(0.19, 0.025, 0.045).translate(0.125, 0.015, 0).rotateY((i / 7) * Math.PI * 2); p.push(solid(b, OUT)); }
    p.push(solid(new THREE.TorusGeometry(0.225, 0.014, 5, 22).rotateX(Math.PI / 2).translate(0, 0.02, 0), OUT));
    g = mergeGeometries(p);
  } else { // grille with one broken lamp still hanging on
    const p: THREE.BufferGeometry[] = [box(0.95, 0.05, 0.035, 0, 0, 0.13, OUT), box(0.95, 0.05, 0.035, 0, 0, -0.13, OUT), box(0.035, 0.05, 0.26, -0.46, 0, 0, OUT), box(0.035, 0.05, 0.26, 0.46, 0, 0, OUT)];
    for (let i = 0; i < 4; i++) p.push(solid(new THREE.BoxGeometry(0.9, 0.02, 0.02).rotateY(i === 2 ? 0.12 : 0).translate(0, i === 2 ? 0.02 : 0, -0.08 + i * 0.053), TRIM));
    p.push(solid(new THREE.CylinderGeometry(0.11, 0.075, 0.13, 12, 1, true).translate(0.62, 0, 0), IN), solid(new THREE.CylinderGeometry(0.07, 0.07, 0.015, 12).translate(0.62, -0.05, 0), [0.75, 0.78, 0.8]), box(0.12, 0.03, 0.03, 0.52, 0, 0, IN));
    g = mergeGeometries(p);
  }
  return g!;
}

interface Body { on: boolean; age: number; p: THREE.Vector3; v: THREE.Vector3; q: THREE.Quaternion; w: THREE.Vector3; s: number; road: number; rest: boolean }
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _u = new THREE.Vector3(), _a = new THREE.Vector3();

export class CrashParts {
  readonly group = new THREE.Group();
  private mesh: THREE.InstancedMesh[] = []; private half: THREE.Vector3[] = []; private b: Body[][] = [];
  live = 0; made = 0;
  constructor() {
    this.group.name = 'crash-parts';
    const mat = mats.std({ vertexColors: true, roughness: 0.38, metalness: 0.35, side: THREE.DoubleSide });
    for (const k of PART_KINDS) {
      const g = partGeometry(k); g.computeBoundingBox(); const c = g.boundingBox!.getCenter(new THREE.Vector3()); g.translate(-c.x, -c.y, -c.z); g.computeBoundingBox(); g.computeBoundingSphere();
      const m = new THREE.InstancedMesh(g, mat, EACH); m.name = 'crash-' + k; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(EACH * 3).fill(1), 3);
      m.frustumCulled = false; m.castShadow = true; m.count = 0; m.visible = false; m.userData.noLod = m.userData.noBatch = true; this.group.add(m); this.mesh.push(m);
      this.half.push(g.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(0.5));
      this.b.push([...Array(EACH)].map(() => ({ on: false, age: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), s: 1, road: 0, rest: false })));
    }
  }
  /** at a world point with a velocity; `road` = height of the ground there, `yaw` = the car's, `s` = scale */
  add(kind: PartKind, x: number, y: number, z: number, vx: number, vy: number, vz: number, yaw: number, s: number, road: number, colour: THREE.Color) {
    const k = PART_KINDS.indexOf(kind), L = this.b[k]; let i = 0;
    for (let j = 0; j < L.length; j++) { if (!L[j].on) { i = j; break; } if (L[j].age > L[i].age) i = j; } // full: the oldest goes
    const o = L[i], r = () => Math.random() - 0.5;
    o.on = true; o.age = 0; o.rest = false; o.s = s; o.road = road; o.p.set(x, y, z); o.v.set(vx, vy, vz); o.q.setFromAxisAngle(_u.set(0, 1, 0), yaw); o.w.set(r() * 13, r() * 9, r() * 13);
    this.mesh[k].setColorAt(i, colour); this.mesh[k].instanceColor!.needsUpdate = true; this.made++;
  }
  /** `scrape` is called where a part slides fast over the road */
  step(dt: number, scrape?: (p: THREE.Vector3, v: THREE.Vector3) => void) {
    if (!this.live && !this.made) return;
    let live = 0;
    for (let k = 0; k < this.mesh.length; k++) {
      const m = this.mesh[k], L = this.b[k], h = this.half[k]; let any = false;
      for (let i = 0; i < L.length; i++) {
        const o = L[i];
        if (o.on && (o.age += dt) > LIFE) o.on = false;
        if (!o.on) { m.setMatrixAt(i, _m.makeScale(0, 0, 0)); continue; }
        any = true; live++;
        if (!o.rest) this.fly(o, h, dt, scrape);
        const end = Math.min(1, (LIFE - o.age) / 0.5) * o.s;
        m.setMatrixAt(i, _m.compose(o.p, o.q, _s.setScalar(end)));
      }
      m.count = any ? EACH : 0; m.visible = any; if (any) m.instanceMatrix.needsUpdate = true;
    }
    this.live = live; if (!live) this.made = 0;
  }
  private fly(o: Body, h: THREE.Vector3, dt: number, scrape?: (p: THREE.Vector3, v: THREE.Vector3) => void) {
    o.v.y -= 22 * dt; o.p.addScaledVector(o.v, dt);
    const w = o.w.length(); if (w > 1e-3) { _q.setFromAxisAngle(_a.copy(o.w).divideScalar(w), w * dt); o.q.premultiply(_q); }
    _u.set(0, 1, 0).applyQuaternion(o.q); // how high its middle stands on its lowest corner
    const e = _m.makeRotationFromQuaternion(o.q).elements, low = (Math.abs(e[1]) * h.x + Math.abs(e[5]) * h.y + Math.abs(e[9]) * h.z) * o.s + 0.01;
    if (o.p.y > o.road + low) return;
    o.p.y = o.road + low;
    const slide = Math.hypot(o.v.x, o.v.z);
    if (slide > 5 && scrape) scrape(o.p, o.v);
    if (o.v.y < -3) { o.v.y *= -0.32; o.v.x *= 0.8; o.v.z *= 0.8; o.w.multiplyScalar(0.7); o.w.x += (Math.random() - 0.5) * 3; }
    else o.v.y = 0;
    const f = Math.exp(-2.6 * dt); o.v.x *= f; o.v.z *= f; o.w.x *= Math.exp(-7 * dt); o.w.z *= Math.exp(-7 * dt); o.w.y *= Math.exp(-3 * dt);
    // tips over onto its belly or back
    _s.set(0, _u.y >= 0 ? 1 : -1, 0); _q.setFromUnitVectors(_u, _s); _a.set(_q.x, _q.y, _q.z); const t = Math.min(1, 7 * dt);
    _q.set(_a.x * t, _a.y * t, _a.z * t, 1 - (1 - _q.w) * t).normalize(); o.q.premultiply(_q);
    if (slide < 0.25 && Math.abs(_u.y) > 0.997) { o.rest = true; o.p.y = o.road + h.y * o.s + 0.01; }
  }
  dispose() { this.group.removeFromParent(); for (const m of this.mesh) { m.geometry.dispose(); m.dispose(); } }
}
