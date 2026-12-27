/**
 * The one place that decides how a country road sits on the ground.
 * - `roadY`: height of the drawn asphalt. It follows the baked ground that the colliders use (cars drive on that), so wheels neither
 *   sink nor float; bridge decks keep their own profile.
 * - `sinkUnderRoads`: lowers the drawn ground (never the baked grid or the colliders) just enough that no terrain triangle, at any
 *   detail level, comes through the asphalt or its shoulder.
 * - `groundSheet`: a textured ground layer (sand, cobble) that keeps off the roads.
 * - `onPaved`: is this spot on asphalt? Verges and other ground patches must stay off it.
 */
import * as THREE from 'three';
import { GRADED, LAYBYS, LAYBY, sideNormal, type GradedRoad } from './Heightfield';
import { terrainHeight, OUTER } from './Layout';

/** Asphalt above the ground that wheels and feet touch. The terrain is sunk 8 cm and more below it, so 1 cm is enough; 3.5 cm made tyres look sunk. */
export const LIFT = 0.01;
/** ground this far (m) beside the asphalt edge is held below it too */
const SHOULDER = 0.6;

/** Plan position + banked profile height of a road at (fractional) sample i, lateral offset lat (m, + = right of travel). */
export function surfAt(g: GradedRoad, i: number, lat: number): [number, number, number] {
  const n = g.pts.length, i0 = Math.max(0, Math.min(n - 1, Math.floor(i))), i1 = Math.min(n - 1, i0 + 1), f = i - i0;
  const at = (k: number): [number, number, number] => {
    const p = g.pts, a = p[Math.max(0, k - 1)], b = p[Math.min(n - 1, k + 1)];
    const [nx, nz] = sideNormal(b[0] - a[0], b[1] - a[1]);
    return [p[k][0] + nx * lat, g.y[k] + g.bank[k] * lat, p[k][1] + nz * lat];
  };
  const s = at(i0);
  if (f <= 0) return s;
  const e = at(i1);
  return [s[0] + (e[0] - s[0]) * f, s[1] + (e[1] - s[1]) * f, s[2] + (e[2] - s[2]) * f];
}

/** Height of the drawn asphalt at a plan position whose road profile says `profileY`. */
export function roadY(g: GradedRoad, x: number, z: number, profileY: number): number {
  const h = terrainHeight(x, z);
  return (h > profileY - (g.def.name.endsWith('Bridge') ? 0.6 : 1.5) ? h : profileY) + LIFT; // ground further down = a deck
}

/** Lateral vertex offsets across a road: about 2 m apart, always with the centre line. */
export function acrossOf(half: number): number[] {
  const n = 2 * Math.max(1, Math.round(half / 2)), out: number[] = [];
  for (let k = 0; k <= n; k++) out.push(-half + (2 * half * k) / n);
  return out;
}
/** Lateral offsets of a lay-by pad at road sample i, along-step j of -n..n (side not applied). */
export function laybyLats(g: GradedRoad, i: number, j: number, n: number): number[] {
  const inner = g.def.half - 0.4, lb = LAYBYS.find((l) => l.road === g && Math.abs(l.i + j - i) < 0.01);
  let outer = g.def.half + LAYBY.w * (1 - Math.pow(Math.abs(j) / (n + 0.5), 4));
  // the pad ends where the hillside starts, it does not climb it
  if (lb) while (outer > inner + 0.4) { const [x, , z] = surfAt(g, i, lb.side * outer); if (terrainHeight(x, z) < g.y[Math.round(i)] + 0.3) break; outer -= 0.4; }
  return [0, 1, 2, 3].map((k) => inner + ((outer - inner) * k) / 3);
}

let BED: Float32Array | null = null;
/** Points on every paved road and lay-by including the shoulder: x, asphalt height, z. */
function bed(): Float32Array {
  if (BED) return BED;
  const out: number[] = [];
  const put = (g: GradedRoad, i: number, lat: number, edge: number) => {
    const [x, , z] = surfAt(g, i, lat);
    if (lat === edge) { const s = surfAt(g, i, lat); out.push(x, roadY(g, x, z, s[1]), z); return; }
    const e = surfAt(g, i, edge); // shoulder: stay below the asphalt edge
    out.push(x, roadY(g, e[0], e[2], e[1]), z);
  };
  for (const g of GRADED) {
    if (g.def.kind === 'dirt') continue;
    const half = g.def.half, lats = acrossOf(half);
    for (let i = 0; i <= g.pts.length - 1; i += 0.25) {
      for (let k = 0; k < lats.length; k++) { put(g, i, lats[k], lats[k]); if (k) { const m = (lats[k] + lats[k - 1]) / 2; put(g, i, m, m); } }
      for (const s of [-1, 1]) put(g, i, s * (half + SHOULDER), s * half);
    }
  }
  const n4 = Math.ceil(LAYBY.len / 4);
  for (const { road: g, i, side } of LAYBYS) for (let j = -n4; j <= n4; j += 0.25) {
    const lats = laybyLats(g, i + j, j, n4), last = lats[3];
    for (const l of lats) put(g, i + j, side * l, side * l);
    put(g, i + j, side * (last + SHOULDER), side * last);
  }
  BED = Float32Array.from(out);
  return BED;
}

/**
 * Lower the vertices of one terrain chunk (row-major grid of (cols + 1) x (rows + 1), chunk-local x / z, world y) so every triangle
 * stays `margin` below the asphalt. Only touches vertices whose triangles would come too close.
 */
export function sinkUnderRoads(pos: Float32Array, cols: number, rows: number, step: number, cx: number, cz: number, diag: 'main' | 'anti', margin: number) {
  const B = bed(), w = cols + 1, X0 = pos[0], Z0 = pos[2], X1 = pos[cols * 3], Z1 = pos[rows * w * 3 + 2];
  const hits: number[] = [];
  for (let s = 0; s < B.length; s += 3) { const x = B[s] - cx, z = B[s + 2] - cz; if (x >= X0 && x <= X1 && z >= Z0 && z <= Z1) hits.push(s); }
  if (!hits.length) return;
  const PASSES = 8;
  for (let pass = 0; pass < PASSES; pass++) {
    let moved = false;
    for (const s of hits) {
      const x = B[s] - cx, z = B[s + 2] - cz;
      const c = Math.min(cols - 1, Math.floor((x - X0) / step)), r = Math.min(rows - 1, Math.floor((z - Z0) / step));
      const p00 = r * w + c, p01 = p00 + 1, p10 = p00 + w, p11 = p10 + 1;
      const u = (x - pos[p00 * 3]) / (pos[p01 * 3] - pos[p00 * 3]), v = (z - pos[p00 * 3 + 2]) / (pos[p10 * 3 + 2] - pos[p00 * 3 + 2]);
      let a: number, b: number, d: number, wa: number, wb: number, wd: number;
      if (diag === 'main') { if (v >= u) { a = p00; b = p10; d = p11; wa = 1 - v; wb = v - u; wd = u; } else { a = p00; b = p01; d = p11; wa = 1 - u; wb = u - v; wd = v; } }
      else if (u + v <= 1) { a = p00; b = p01; d = p10; wa = 1 - u - v; wb = u; wd = v; } else { a = p11; b = p10; d = p01; wa = u + v - 1; wb = 1 - u; wd = 1 - v; }
      const e = wa * pos[a * 3 + 1] + wb * pos[b * 3 + 1] + wd * pos[d * 3 + 1] - (B[s + 1] - margin);
      if (e <= 0.001) continue;
      moved = true;
      // spread by leverage (smallest change that clears the point); the last pass lowers the whole triangle
      const k = pass === PASSES - 1 ? 0 : e / (wa * wa + wb * wb + wd * wd);
      pos[a * 3 + 1] -= k ? k * wa : e; pos[b * 3 + 1] -= k ? k * wb : e; pos[d * 3 + 1] -= k ? k * wd : e;
    }
    if (!moved) break;
  }
}

const HASH = 24;
let SEGS: Map<number, number[]> | null = null;
const hkey = (x: number, z: number) => Math.floor(x / HASH) * 8191 + Math.floor(z / HASH);
/** True if (x, z) lies in the paved city grid, on a paved country road or a lay-by, or within `margin` m (< 8) of one. */
export function onPaved(x: number, z: number, margin = 0): boolean {
  if (Math.abs(x) < OUTER + margin && Math.abs(z) < OUTER + margin) return true; // streets and sidewalks: Roads.ts owns that ground
  if (!SEGS) { // segments as x0, z0, x1, z1, half width, listed in every cell they can reach
    SEGS = new Map();
    const add = (a: [number, number], b: [number, number], half: number) => {
      const R = half + 8;
      for (let ix = Math.floor((Math.min(a[0], b[0]) - R) / HASH); ix <= Math.floor((Math.max(a[0], b[0]) + R) / HASH); ix++)
        for (let iz = Math.floor((Math.min(a[1], b[1]) - R) / HASH); iz <= Math.floor((Math.max(a[1], b[1]) + R) / HASH); iz++) {
          const k = ix * 8191 + iz; let l = SEGS!.get(k); if (!l) SEGS!.set(k, l = []);
          l.push(a[0], a[1], b[0], b[1], half);
        }
    };
    for (const g of GRADED) if (g.def.kind !== 'dirt') for (let i = 0; i + 1 < g.pts.length; i++) add(g.pts[i], g.pts[i + 1], g.def.half);
    const n4 = Math.ceil(LAYBY.len / 4);
    for (const { road: g, i, side } of LAYBYS) for (let j = -n4; j <= n4; j++) {
      const lats = laybyLats(g, i + j, j, n4), a = surfAt(g, i + j, side * lats[0]), b = surfAt(g, i + j, side * lats[3]);
      add([a[0], a[2]], [b[0], b[2]], 2.2);
    }
  }
  const l = SEGS.get(hkey(x, z));
  if (!l) return false;
  for (let s = 0; s < l.length; s += 5) {
    const ax = l[s], az = l[s + 1], dx = l[s + 2] - ax, dz = l[s + 3] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    if (Math.hypot(x - ax - dx * t, z - az - dz * t) < l[s + 4] + margin) return true;
  }
  return false;
}

/**
 * Ground sheet over [x0, x0 + w] x [z0, z0 + d] that leaves the asphalt free: every corner of a cell touching a road is transparent, so
 * the sheet fades out beside the road and never lies on it.
 */
export function groundSheet(x0: number, z0: number, w: number, d: number, step: number, y: (x: number, z: number) => number, minY = -Infinity): THREE.BufferGeometry {
  const nx = Math.max(1, Math.round(w / step)), nz = Math.max(1, Math.round(d / step)), n = (nx + 1) * (nz + 1), keep = 1.45 * step;
  const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), col = new Float32Array(n * 4).fill(1), idx: number[] = [];
  for (let j = 0, v = 0; j <= nz; j++) for (let i = 0; i <= nx; i++, v++) {
    const x = x0 + (w * i) / nx, z = z0 + (d * j) / nz;
    pos[v * 3] = x; pos[v * 3 + 1] = y(x, z); pos[v * 3 + 2] = z; uv[v * 2] = x; uv[v * 2 + 1] = z;
    if (onPaved(x, z, keep)) col[v * 4 + 3] = 0;
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, e = c + 1;
    if (Math.max(pos[a * 3 + 1], pos[b * 3 + 1], pos[c * 3 + 1], pos[e * 3 + 1]) < minY) continue; // under water
    if (col[a * 4 + 3] || col[b * 4 + 3] || col[c * 4 + 3] || col[e * 4 + 3]) idx.push(a, c, b, b, c, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
