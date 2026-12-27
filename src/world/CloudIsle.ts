/**
 * CloudIsle - the ground of the five floating islands of Cloud City: an uneven turf edge over a tapering rock,
 * grass that varies, trodden paths between the stall, the mill, the pool, the pad and the zipline, a small wood and
 * three cottages each. Two draws for all islands: land + trees, and the cottages (windows light up at night).
 * The top is flat at isle.y inside r 20, because CloudCity snaps the player to it.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { IS_MOBILE } from '../core/Tier';
import { baseHook, hook } from './Materials';
import { DressKit, sharedDressMaterial } from './DressKit';

export interface IsleAt { x: number; y: number; z: number }
/** places that must stay clear, relative to the island centre: stall, mill, pool, pad, zipline, arrival point */
const KEEP: [number, number, number][] = [[8, 6, 5], [-9, -4, 4.5], [-5, 6, 5], [0, -10, 5.5], [12, -2, 4], [0, 0, 4]];
const COTTAGES: [number, number, number][] = [[-14.5, 3, 1.35], [8.5, -12, -0.6], [1, 15, 3.1]];
const PATHS: [number, number][][] = [
  [[0, -7], [0.6, -3], [0, 0], [3, 3], [6, 4]], [[0, 0], [-3, -1.5], [-6.6, -3]], [[0, 0], [5, -1], [10.4, -1.6]],
  [[0, 0], [-1, 4], [0.3, 9], [1, 13]], [[-6.6, -3], [-10, 0], [-12.6, 2.6]], [[5, -1], [7, -5], [8, -9.8]],
];
const GRASS = [0x5f8f3c, 0x6f9a44, 0x4f7f38], LEAF = [0x3f7a35, 0x558f3e, 0x6e9a3c, 0x3a6e46], ROCK = [0x8a8074, 0x756b60, 0x9a8f80];

function rnd(seed: number) { let a = seed; return () => { a = (a * 16807) % 2147483647; return a / 2147483647; }; }
function edge(i: number, a: number) { return 22.4 + 1.5 * Math.sin(a * 3 + i * 1.7) + 0.9 * Math.sin(a * 5 - i * 2.3) + 0.6 * Math.sin(a * 11 + i); }

/** soup of coloured triangles */
class Soup {
  p: number[] = []; c: number[] = []; private k = new THREE.Color();
  tri(a: number[], b: number[], c: number[], hex: number, shade = 1) { this.p.push(...a, ...b, ...c); this.k.setHex(hex).multiplyScalar(shade); for (let i = 0; i < 3; i++) this.c.push(this.k.r, this.k.g, this.k.b); }
  geo() {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.computeVertexNormals(); return g;
  }
}
function paint(g0: THREE.BufferGeometry, hex: number, shade: number) {
  const g = g0.index ? g0.toNonIndexed() : g0; g.deleteAttribute('uv'); g.computeVertexNormals();
  const c = new THREE.Color(hex).multiplyScalar(shade), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}

function land(s: Soup, at: IsleAt, i: number, R: () => number) {
  const N = IS_MOBILE ? 30 : 48, TAU = Math.PI * 2;
  const prof: [number, number][] = [[1, 0], [1.01, -0.9], [0.9, -3.4], [0.74, -7], [0.52, -11], [0.27, -16], [0.05, -22]];
  const ring: number[][][] = prof.map(([f, dy], k) => { const r: number[][] = []; for (let j = 0; j < N; j++) { const a = (j / N) * TAU, w = k < 2 ? 0 : (R() - 0.5) * 2.4, q = edge(i, a) * f + w; r.push([at.x + Math.cos(a) * q, at.y + 0.02 + dy + (k < 2 ? 0 : (R() - 0.5) * 1.6), at.z + Math.sin(a) * q]); } return r; });
  for (let j = 0; j < N; j++) {
    const n = (j + 1) % N; s.tri([at.x, at.y + 0.02, at.z], ring[0][n], ring[0][j], GRASS[0]);
    for (let k = 0; k < prof.length - 1; k++) {
      const col = k === 0 ? 0x7a5a3a : ROCK[Math.floor(R() * 3)], sh = 0.82 + R() * 0.3;
      s.tri(ring[k][j], ring[k][n], ring[k + 1][n], col, sh); s.tri(ring[k][j], ring[k + 1][n], ring[k + 1][j], col, sh);
    }
  }
  for (const path of PATHS) { // trodden ribbon, 1.5 m wide with a wavy border, a hand above the turf
    const cv = new THREE.CatmullRomCurve3(path.map(([x, z]) => new THREE.Vector3(x, 0, z))), M = 14; let L: number[] | null = null, Q: number[] | null = null;
    for (let k = 0; k <= M; k++) {
      const p = cv.getPoint(k / M), t = cv.getTangent(k / M), w = 0.75 + 0.18 * Math.sin(k * 2.1 + i), y = at.y + 0.07;
      const l = [at.x + p.x - t.z * w, y, at.z + p.z + t.x * w], r = [at.x + p.x + t.z * w, y, at.z + p.z - t.x * w];
      if (L && Q) { s.tri(L, l, r, 0xb89a6a); s.tri(L, r, Q, 0xb89a6a); }
      L = l; Q = r;
    }
  }
}

function clear(x: number, z: number, taken: [number, number][]) {
  for (const [a, b, r] of KEEP) if (Math.hypot(x - a, z - b) < r) return false;
  for (const [a, b] of COTTAGES) if (Math.hypot(x - a, z - b) < 4.4) return false;
  for (const p of PATHS) for (let k = 0; k < p.length - 1; k++) for (let t = 0; t <= 1; t += 0.25) if (Math.hypot(x - p[k][0] - (p[k + 1][0] - p[k][0]) * t, z - p[k][1] - (p[k + 1][1] - p[k][1]) * t) < 1.9) return false;
  return taken.every(([a, b]) => Math.hypot(x - a, z - b) > 3);
}
function wood(out: THREE.BufferGeometry[], at: IsleAt, i: number, R: () => number) {
  const taken: [number, number][] = [], want = IS_MOBILE ? 7 : 13;
  for (let k = 0; k < 400 && taken.length < want; k++) {
    const a = R() * Math.PI * 2, d = 8 + R() * 13, x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (d > edge(i, a) - 1.8 || !clear(x, z, taken)) continue; taken.push([x, z]);
    const h = 2 + R() * 1.4, big = 1.35 + R() * 0.7, leaf = LEAF[Math.floor(R() * 4)];
    out.push(paint(new THREE.CylinderGeometry(0.14, 0.26, h, 5, 1, true).translate(at.x + x, at.y + h / 2, at.z + z), 0x6a4e34, 1));
    for (let q = 0; q < 3; q++) {
      const b = q * 2.1 + R(), o = q ? big * 0.55 : 0, rr = q ? big * 0.72 : big;
      out.push(paint(new THREE.IcosahedronGeometry(rr, IS_MOBILE ? 0 : 1).scale(1, 0.86, 1).translate(at.x + x + Math.cos(b) * o, at.y + h + big * 0.55 + (q ? -0.25 : 0.35), at.z + z + Math.sin(b) * o), leaf, 0.86 + q * 0.12));
    }
  }
}

function cottage(k: DressKit, x: number, y: number, z: number, yaw: number, n: number) {
  const cs = Math.cos(yaw), sn = Math.sin(yaw), P = (a: number, b: number): [number, number] => [x + a * cs + b * sn, z - a * sn + b * cs];
  const wall = [0xf0e6d2, 0xd9e2e0, 0xeacfae][n % 3], roof = [0xa8472f, 0x4d5f72, 0x7c4a34][n % 3];
  k.box(x, y, z, 4.4, 2.5, 3.4, wall, yaw);
  for (const s of [-1, 1]) { const [a, b] = P(0, s * 1.0); k.boxC(a, y + 3.05, b, 5.0, 0.16, 2.6, roof, yaw, s * 0.62); }
  for (const s of [-1, 1]) for (let q = 0; q < 3; q++) { const [a, b] = P(s * 2.12, 0); k.box(a, y + 2.5 + q * 0.38, b, 0.14, 0.38, 2.7 - q * 1.0, wall, yaw); } // gable steps under the roof
  const [ca, cb] = P(1.3, -0.7); k.box(ca, y + 2.9, cb, 0.55, 1.5, 0.55, 0x8a5a4a, yaw);
  const [da, db] = P(0, 1.72); k.box(da, y, db, 0.9, 1.9, 0.08, 0x5a4030, yaw);
  for (const s of [-1, 1]) { const [a, b] = P(s * 1.45, 1.72); k.box(a, y + 1.0, b, 0.8, 0.85, 0.08, 0xffd58a, yaw, 0.8); const [e, f] = P(s * 1.45, 1.85); k.box(e, y + 0.82, f, 1.0, 0.18, 0.3, 0xc85a5a, yaw); }
}

export function buildCloudIsles(root: THREE.Group, isles: readonly IsleAt[]) {
  const s = new Soup(), leaves: THREE.BufferGeometry[] = [], kit = new DressKit(1e6);
  isles.forEach((at, i) => {
    const R = rnd(977 + i * 131); land(s, at, i, R); wood(leaves, at, i, R);
    COTTAGES.forEach(([x, z, yaw], n) => cottage(kit, at.x + x, at.y, at.z + z, yaw, n + i));
  });
  const ground = s.geo(), merged = mergeGeometries([ground, ...leaves], false); ground.dispose(); leaves.forEach((g) => g.dispose());
  if (merged) {
    const mat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), 'cloud-isle-v1', baseHook, (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        { float n = hbN2(vHbW.xz * 0.35) * 0.6 + hbN2(vHbW.xz * 1.9 + vHbW.y) * 0.4;
          diffuseColor.rgb *= 0.72 + 0.56 * n;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.22, 1.06, 0.7), smoothstep(0.52, 0.78, hbN2(vHbW.xz * 0.16 + 7.0)) * step(0.9, vHbN.y)); }`);
    });
    const m = new THREE.Mesh(merged, mat); m.name = 'cloud-isle-land'; m.receiveShadow = true; m.matrixAutoUpdate = false; root.add(m);
  }
  kit.flush(root, 'cloud-isle-homes', sharedDressMaterial(), 1500, false);
}
