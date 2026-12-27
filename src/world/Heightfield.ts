/**
 * Baked outskirts heightfield: a CELL-spaced grid over [-RURAL_EXTENT, RURAL_EXTENT]^2 built from ruralNatural()
 * plus graded roads (cut/fill + banking), flattened pads and dirt jumps. Deterministic (no RNG).
 *
 * Conventions (match Rapier/parry heightfields exactly):
 *  - sample (ix, iz) sits at x = -EXT + ix*CELL, z = -EXT + iz*CELL; H[iz*NS + ix]
 *  - each cell is split along the (x0,z0)-(x1,z1) diagonal: tri A = p00,p10(z+),p11 ; tri B = p00,p11,p01(x+)
 *  - Rapier chunk colliders: rows run along z, columns along x, heights column-major (index = iz + ix*(rows+1)),
 *    collider centred on the chunk centre, scale = (chunk width, 1, chunk depth)
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { setRuralSampler, sstep } from './Layout';
import { RURAL_EXTENT as EXT, CELL, NS, inRural, ruralNatural, ROADS, KICKERS, PADS, sampleCurve, type RoadDef, type Pad } from './RuralLayout';

export const H = new Float32Array(NS * NS);
/** 0..1 how much each sample is owned by a graded road (1 = road core). Used by the splat (dirt/asphalt verge) + dressing. */
export const ROADW = new Float32Array(NS * NS);
/** 1 where the road is a dirt track. */
export const DIRTW = new Float32Array(NS * NS);
/** 1 on flattened POI pads (gravel/paved ground, no crops or forest). */
export const PADW = new Float32Array(NS * NS);

export interface GradedRoad {
  def: RoadDef;
  /** centreline samples (4 m), graded height and superelevation (m rise per m to the right) */
  pts: [number, number][]; y: Float32Array; bank: Float32Array; len: number;
}
export const GRADED: GradedRoad[] = [];
export interface PlacedKicker { name: string; x: number; z: number; yaw: number; y: number; len: number; h: number; w: number; table: number }
export const PLACED_KICKERS: PlacedKicker[] = [];

const idx = (ix: number, iz: number) => iz * NS + ix;
const gx = (x: number) => (x + EXT) / CELL;

/**
 * Cell diagonal used by the physics heightfield, probed from Rapier at startup (see probeRapier):
 * 'main' = p00-p11 split, 'anti' = p10-p01 split. Render mesh + heightAt follow it so all three agree exactly.
 */
export let DIAG: 'main' | 'anti' = 'anti';
/** true if Rapier rows run along x instead of z (then the collider grid is transposed). */
let ROWS_ALONG_X = false;
export const rowsAlongX = () => ROWS_ALONG_X;

/** Exact triangle interpolation (same split as the physics heightfield). */
export function sampleH(x: number, z: number): number {
  let fx = gx(x), fz = gx(z);
  fx = Math.min(NS - 1.000001, Math.max(0, fx)); fz = Math.min(NS - 1.000001, Math.max(0, fz));
  const ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, v = fz - iz;
  const k = iz * NS + ix;
  const h00 = H[k], h01 = H[k + 1], h10 = H[k + NS], h11 = H[k + NS + 1]; // h01 = x+, h10 = z+
  if (DIAG === 'main') return v >= u ? h00 + v * (h10 - h00) + u * (h11 - h10) : h00 + u * (h01 - h00) + v * (h11 - h01);
  return u + v <= 1 ? h00 + u * (h01 - h00) + v * (h10 - h00) : h11 + (1 - u) * (h10 - h11) + (1 - v) * (h01 - h11);
}

/** Determine Rapier's heightfield row axis + cell diagonal with two 1-cell probe shapes (no world objects). */
export function probeRapier() {
  try {
    const cast = (hs: number[], x: number, z: number) => {
      const shape = new RAPIER.Heightfield(1, 1, new Float32Array(hs), { x: 2, y: 1, z: 2 });
      const toi = shape.castRay(new RAPIER.Ray({ x, y: 10, z }, { x: 0, y: -1, z: 0 }), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, 100, true);
      return typeof toi === 'number' && toi >= 0 ? 10 - toi : NaN;
    };
    // heights column-major [r0c0, r1c0, r0c1, r1c1]; raise r1c0 only and probe at u=0.2 (x), v=0.7 (z)
    const h = cast([0, 1, 0, 0], -0.6, 0.4);
    const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
    if (near(h, 0.5)) { DIAG = 'main'; ROWS_ALONG_X = false; }
    else if (near(h, 0.7)) { DIAG = 'anti'; ROWS_ALONG_X = false; }
    else if (near(h, 0)) { DIAG = 'main'; ROWS_ALONG_X = true; }
    else if (near(h, 0.2)) { DIAG = 'anti'; ROWS_ALONG_X = true; }
    else console.warn('[Heightfield] unexpected Rapier probe result', h);
    // eslint-disable-next-line no-console
    console.info(`[Heightfield] rapier convention: diag=${DIAG} rowsAlongX=${ROWS_ALONG_X} (probe ${h.toFixed(3)})`);
  } catch (e) {
    console.warn('[Heightfield] Rapier probe failed, assuming parry defaults', e);
  }
}
/** Bilinear sample of a per-vertex weight grid. */
export function sampleW(W: Float32Array, x: number, z: number): number {
  const fx = Math.min(NS - 1.001, Math.max(0, gx(x))), fz = Math.min(NS - 1.001, Math.max(0, gx(z)));
  const ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, v = fz - iz, k = iz * NS + ix;
  return (W[k] * (1 - u) + W[k + 1] * u) * (1 - v) + (W[k + NS] * (1 - u) + W[k + NS + 1] * u) * v;
}

function boxSmooth(a: Float32Array, win: number): Float32Array {
  const n = a.length, out = new Float32Array(n), r = Math.max(1, Math.round(win / 2));
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + a[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - r), hi = Math.min(n - 1, i + r);
    // mirror-free clamp: pad with end values so the ends don't drift
    const padL = Math.max(0, r - i), padR = Math.max(0, i + r - (n - 1));
    out[i] = (pre[hi + 1] - pre[lo] + padL * a[0] + padR * a[n - 1]) / (2 * r + 1);
  }
  return out;
}

const LOCK = new Float32Array(NS * NS);
const CORE = new Uint8Array(NS * NS); // cells inside a road's drivable core (first road wins)

function gradeRoad(def: RoadDef) {
  const STEP = 4;
  const pts = sampleCurve(def.pts, STEP);
  const n = pts.length;
  const nat = new Float32Array(n);
  for (let i = 0; i < n; i++) nat[i] = sampleH(pts[i][0], pts[i][1]);
  // fixed samples: outside the heightfield region (city flats) + pinned ends
  const fixed: boolean[] = pts.map(([x, z]) => !inRural(x, z));
  // pinned ends hold the surface they join for 16 m, and for as long as they still run inside an earlier road's core
  holdJunctions(def, pts, fixed, STEP, CELL);
  // membrane fit: y follows the terrain loosely (alpha) with fixed samples as hard constraints
  const W = def.smooth / STEP, alpha = 4 / (W * W);
  const y = Float32Array.from(nat);
  const iters = Math.min(2500, Math.ceil(W * W * 1.5));
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      if (fixed[i]) continue;
      const a = i > 0 ? y[i - 1] : y[i + 1], b = i < n - 1 ? y[i + 1] : y[i - 1];
      y[i] = (alpha * nat[i] + a + b) / (alpha + 2);
    }
  }
  // grade limit (forward/backward passes, never moving fixed samples)
  const gmax = (def.grade ?? { highway: 0.06, road: 0.09, street: 0.08, mountain: 0.11, dirt: 0.18 }[def.kind]) * STEP;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < n; i++) if (!fixed[i]) y[i] = Math.min(y[i - 1] + gmax, Math.max(y[i - 1] - gmax, y[i]));
    for (let i = n - 2; i >= 0; i--) if (!fixed[i]) y[i] = Math.min(y[i + 1] + gmax, Math.max(y[i + 1] - gmax, y[i]));
  }
  const S = boxSmooth(y, 4);
  for (let i = 0; i < n; i++) if (!fixed[i]) y[i] = S[i];
  const cw = new Float32Array(n);
  for (let i = 0; i < n; i++) if (fixed[i]) for (let j = Math.max(0, i - 12); j <= Math.min(n - 1, i + 12); j++) cw[j] = Math.max(cw[j], sstep(12, 0, Math.abs(j - i)));
  // superelevation from curvature (highway/road only)
  const bank = new Float32Array(n);
  if (def.kind !== 'dirt' && def.kind !== 'street') {
    const maxB = def.kind === 'highway' ? 0.05 : 0.06;
    for (let i = 1; i < n - 1; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i], [cx, cz] = pts[i + 1];
      const h1 = Math.atan2(bz - az, bx - ax), h2 = Math.atan2(cz - bz, cx - bx);
      let dh = h2 - h1; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      const k = dh / STEP; // 1/radius, + = turning toward +right? (x,z) frame: + dh turns from +x toward +z
      bank[i] = Math.max(-maxB, Math.min(maxB, -k * 14)); // right turn -> right side low
    }
    const b2 = boxSmooth(boxSmooth(bank, 10), 10);
    for (let i = 0; i < n; i++) bank[i] = fixed[i] ? 0 : b2[i] * (1 - cw[i] * 0.999);
  }
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const g: GradedRoad = { def, pts, y, bank, len };
  GRADED.push(g);
  rasterRoad(g);
}

/** Right-hand normal of the travel direction in the x/z plane: (-dz, dx) rotated so +side is to the driver's right. */
export function sideNormal(dx: number, dz: number): [number, number] {
  const l = Math.hypot(dx, dz) || 1;
  return [-dz / l, dx / l];
}

/** Distance from (x,z) to a graded road's centreline. */
export function gradedDist(g: GradedRoad, x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < g.pts.length; i++) {
    const [ax, az] = g.pts[i], [bx, bz] = g.pts[i + 1], dx = bx - ax, dz = bz - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}
/** Mark pinned-end samples as fixed (y = the surface already there) through the junction: >= 16 m, and while inside an
 *  earlier graded road's core band (half + cell + 1 m), up to 60 m. Shared by the outskirts and island graders. */
export function holdJunctions(def: RoadDef, pts: [number, number][], fixed: boolean[], step: number, cell: number) {
  const n = pts.length, others = GRADED.filter((g) => g.def !== def);
  const inCore = (i: number) => others.some((g) => gradedDist(g, pts[i][0], pts[i][1]) <= g.def.half + cell + 1);
  const run = (from: number, dir: 1 | -1) => {
    for (let k = 0; k * step <= 60; k++) { const i = from + dir * k; if (i < 0 || i >= n) break; if (k * step <= 16 || inCore(i)) fixed[i] = true; else break; }
  };
  if (def.pinStart) run(0, 1);
  if (def.pinEnd) run(n - 1, -1);
}

function rasterRoad(g: GradedRoad) {
  const { def, pts, y, bank } = g;
  const R = def.core + def.blend;
  const bestD = new Map<number, number>(), bestY = new Map<number, number>();
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
    const [nx, nz] = sideNormal(dx, dz);
    const x0 = Math.max(0, Math.floor(gx(Math.min(ax, bx) - R))), x1 = Math.min(NS - 1, Math.ceil(gx(Math.max(ax, bx) + R)));
    const z0 = Math.max(0, Math.floor(gx(Math.min(az, bz) - R))), z1 = Math.min(NS - 1, Math.ceil(gx(Math.max(az, bz) + R)));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const x = -EXT + ix * CELL, z = -EXT + iz * CELL;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L2));
      const px = ax + dx * t, pz = az + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d > R) continue;
      const k = idx(ix, iz);
      const prev = bestD.get(k);
      if (prev !== undefined && prev <= d) continue;
      const lat = Math.max(-def.core, Math.min(def.core, (x - px) * nx + (z - pz) * nz));
      bestD.set(k, d);
      bestY.set(k, y[i] + (y[i + 1] - y[i]) * t + (bank[i] + (bank[i + 1] - bank[i]) * t) * lat);
    }
  }
  const dirt = def.kind === 'dirt' ? 1 : 0;
  for (const [k, d] of bestD) {
    const ix = k % NS, iz = (k / NS) | 0;
    if (!inRural(-EXT + ix * CELL, -EXT + iz * CELL)) continue;
    // the drivable core (half + one cell, so interpolated lanes are exact) beats pads; where roads meet, the earlier
    // road's core is kept. Only the outer shoulders respect LOCK.
    const mine = d <= def.half + CELL;
    if (mine && CORE[k]) continue;
    const w = mine ? 1 : sstep(def.core + def.blend, def.core, d) * (1 - LOCK[k]);
    if (w <= 0) continue;
    H[k] += (bestY.get(k)! - H[k]) * w;
    const core = sstep(def.half + 3, def.half, d);
    ROADW[k] = Math.max(ROADW[k], core * (mine ? 1 : 1 - LOCK[k]));
    if (dirt) DIRTW[k] = Math.max(DIRTW[k], core);
  }
  // lock afterwards so a road's own blend doesn't fight itself
  for (const [k, d] of bestD) {
    LOCK[k] = Math.max(LOCK[k], sstep(def.core + def.blend * 0.6, def.core, d));
    if (d <= def.half + CELL && inRural(-EXT + (k % NS) * CELL, -EXT + ((k / NS) | 0) * CELL)) CORE[k] = 1;
  }
}

function applyPad(p: Pad) {
  const target = p.y !== undefined ? p.y : (p.ax !== undefined ? sampleH(p.ax, p.az!) : sampleH(p.x, p.z)) + (p.dy ?? 0);
  const B = 14;
  const x0 = Math.max(0, Math.floor(gx(p.x - p.hx - B))), x1 = Math.min(NS - 1, Math.ceil(gx(p.x + p.hx + B)));
  const z0 = Math.max(0, Math.floor(gx(p.z - p.hz - B))), z1 = Math.min(NS - 1, Math.ceil(gx(p.z + p.hz + B)));
  for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
    const x = -EXT + ix * CELL, z = -EXT + iz * CELL;
    if (!inRural(x, z)) continue;
    const d = p.round ? Math.hypot(x - p.x, z - p.z) - p.hx : Math.max(Math.abs(x - p.x) - p.hx, Math.abs(z - p.z) - p.hz);
    const w = sstep(B, 0, d) * (1 - LOCK[idx(ix, iz)]);
    const k = idx(ix, iz);
    H[k] += (target - H[k]) * w;
    PADW[k] = Math.max(PADW[k], sstep(4, 0, d));
    if (p.phase === 'pre') LOCK[k] = Math.max(LOCK[k], sstep(B * 0.5, 0, d));
  }
}

function applyKickers() {
  for (const kd of KICKERS) {
    const g = GRADED.find((r) => r.def.name === kd.road);
    if (!g) continue;
    const i = Math.max(1, Math.min(g.pts.length - 2, Math.round(kd.s * (g.pts.length - 1))));
    const [ax, az] = g.pts[i - 1], [bx, bz] = g.pts[i + 1];
    let dx = (bx - ax) * kd.dir, dz = (bz - az) * kd.dir;
    const l = Math.hypot(dx, dz); dx /= l; dz /= l;
    const [x, z] = g.pts[i];
    const base = g.y[i];
    const table = kd.table ?? 0;
    const back = table ? kd.len : 6; // kicker: short steep back side
    PLACED_KICKERS.push({ name: kd.name, x, z, yaw: Math.atan2(dx, dz), y: base, len: kd.len, h: kd.h, w: kd.w, table });
    const reach = kd.len + table + back + 6;
    const x0 = Math.max(0, Math.floor(gx(x - reach))), x1 = Math.min(NS - 1, Math.ceil(gx(x + reach)));
    const z0 = Math.max(0, Math.floor(gx(z - reach))), z1 = Math.min(NS - 1, Math.ceil(gx(z + reach)));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const px = -EXT + ix * CELL - x, pz = -EXT + iz * CELL - z;
      const s = px * dx + pz * dz, lat = Math.abs(-px * dz + pz * dx);
      let r = 0;
      if (s >= 0 && s < kd.len) r = Math.pow(s / kd.len, 1.4) * kd.h;
      else if (s >= kd.len && s < kd.len + table) r = kd.h;
      else if (s >= kd.len + table && s < kd.len + table + back) r = kd.h * (1 - (s - kd.len - table) / back);
      if (r <= 0) continue;
      const k = idx(ix, iz);
      const w = sstep(kd.w / 2 + 6, kd.w / 2, lat);
      H[k] = Math.max(H[k], base + r * w);
    }
  }
}

/** Lay-bys cut into the uphill side of the Mount Havoc Road: road sample index, side (+1 right / -1 left). */
export const LAYBYS: { road: GradedRoad; i: number; side: 1 | -1 }[] = [];
const LAYBY_LEN = 16, LAYBY_W = 6.5;
function layBys() {
  const g = GRADED.find((r) => r.def.kind === 'mountain' && r.def.name.startsWith('Mount'));
  if (!g) return;
  const n = g.pts.length, half = g.def.half;
  for (const f of [0.18, 0.42, 0.66]) {
    const i = Math.round(f * (n - 1));
    const [ax, az] = g.pts[i - 1], [bx, bz] = g.pts[i + 1];
    const [nx, nz] = sideNormal(bx - ax, bz - az);
    const [x, z] = g.pts[i];
    const side: 1 | -1 = sampleH(x + nx * (half + 9), z + nz * (half + 9)) > sampleH(x - nx * (half + 9), z - nz * (half + 9)) ? 1 : -1;
    LAYBYS.push({ road: g, i, side });
    const R = LAYBY_LEN + 12;
    const x0 = Math.max(0, Math.floor(gx(x - R))), x1 = Math.min(NS - 1, Math.ceil(gx(x + R)));
    const z0 = Math.max(0, Math.floor(gx(z - R))), z1 = Math.min(NS - 1, Math.ceil(gx(z + R)));
    for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
      const px = -EXT + ix * CELL, pz = -EXT + iz * CELL;
      // nearest road sample around i
      let bj = i, bd = Infinity;
      for (let j = Math.max(0, i - 10); j <= Math.min(n - 1, i + 10); j++) { const d = Math.hypot(px - g.pts[j][0], pz - g.pts[j][1]); if (d < bd) { bd = d; bj = j; } }
      const along = (bj - i) * 4;
      const lat = ((px - g.pts[bj][0]) * nx + (pz - g.pts[bj][1]) * nz) * side;
      if (lat < half - 0.5) continue;
      const w = sstep(LAYBY_LEN + 8, LAYBY_LEN, Math.abs(along)) * sstep(half + LAYBY_W + 6, half + LAYBY_W, lat);
      if (w <= 0) continue;
      const k = idx(ix, iz);
      H[k] += (g.y[bj] - H[k]) * w;
      ROADW[k] = Math.max(ROADW[k], w > 0.9 ? 1 : 0);
    }
  }
}
export const LAYBY = { len: LAYBY_LEN, w: LAYBY_W };

let baked = false;
/** Bake once (idempotent). ~0.3-0.6 s on first call. */
export function bakeHeightfield() {
  if (baked) return;
  baked = true;
  for (let iz = 0; iz < NS; iz++) {
    const z = -EXT + iz * CELL;
    for (let ix = 0; ix < NS; ix++) {
      const x = -EXT + ix * CELL;
      // only the region that can touch rural cells needs the real terrain; the city interior is 0
      const near = inRural(x, z) || inRural(x + CELL, z + CELL) || inRural(x - CELL, z - CELL) || inRural(x + CELL, z - CELL) || inRural(x - CELL, z + CELL);
      H[idx(ix, iz)] = near ? ruralNatural(x, z) : 0;
    }
  }
  for (const p of PADS) if (p.phase === 'pre') applyPad(p);
  for (const r of ROADS) gradeRoad(r);
  layBys();
  for (const p of PADS) if (p.phase === 'post') applyPad(p);
  applyKickers();
  setRuralSampler((x, z) => (inRural(x, z) ? sampleH(x, z) : null));
  roadDistance();
}

/** Approx. distance (m, capped 255) from each sample to the nearest road core (paved or dirt): chamfer transform. */
export const RDIST = new Uint8Array(NS * NS);
function roadDistance() {
  const D = new Float32Array(NS * NS).fill(1e9);
  for (let k = 0; k < D.length; k++) if (ROADW[k] > 0.5 || DIRTW[k] > 0.5) D[k] = 0;
  const a = CELL, b = CELL * Math.SQRT2;
  for (let iz = 0; iz < NS; iz++) for (let ix = 0; ix < NS; ix++) {
    const k = iz * NS + ix; let d = D[k];
    if (ix > 0) d = Math.min(d, D[k - 1] + a);
    if (iz > 0) { d = Math.min(d, D[k - NS] + a); if (ix > 0) d = Math.min(d, D[k - NS - 1] + b); if (ix < NS - 1) d = Math.min(d, D[k - NS + 1] + b); }
    D[k] = d;
  }
  for (let iz = NS - 1; iz >= 0; iz--) for (let ix = NS - 1; ix >= 0; ix--) {
    const k = iz * NS + ix; let d = D[k];
    if (ix < NS - 1) d = Math.min(d, D[k + 1] + a);
    if (iz < NS - 1) { d = Math.min(d, D[k + NS] + a); if (ix < NS - 1) d = Math.min(d, D[k + NS + 1] + b); if (ix > 0) d = Math.min(d, D[k + NS - 1] + b); }
    D[k] = d;
    RDIST[k] = Math.min(255, Math.round(d));
  }
}

/** Chunk rectangles (cell-aligned) covering the rural region: north band + east band. [x0, x1, z0, z1] */
export function ruralChunks(): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let z = -EXT; z < -640; z += 320) for (let x = -EXT; x < EXT; x += 320) out.push([x, x + 320, z, z + 320]);
  for (let z = -640; z < EXT; z += 320) for (const [x0, x1] of [[860, 1230], [1230, EXT]]) out.push([x0, x1, z, Math.min(EXT, z + 320)]);
  return out;
}

/** Physics: one Rapier heightfield per chunk. */
export function buildHeightfieldColliders(world: RAPIER.World) {
  for (const [x0, x1, z0, z1] of ruralChunks()) {
    const cols = Math.round((x1 - x0) / CELL), rows = Math.round((z1 - z0) / CELL);
    const ix0 = Math.round(gx(x0)), iz0 = Math.round(gx(z0));
    const hs = new Float32Array((rows + 1) * (cols + 1));
    // matrix (r, c) column-major; normally r = z index, c = x index (transposed if the probe said otherwise)
    const nr = ROWS_ALONG_X ? cols : rows, nc = ROWS_ALONG_X ? rows : cols;
    for (let c = 0; c <= nc; c++) for (let r = 0; r <= nr; r++) {
      hs[r + c * (nr + 1)] = ROWS_ALONG_X ? H[idx(ix0 + r, iz0 + c)] : H[idx(ix0 + c, iz0 + r)];
    }
    const desc = RAPIER.ColliderDesc.heightfield(nr, nc, hs, { x: x1 - x0, y: 1, z: z1 - z0 }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES)
      .setTranslation((x0 + x1) / 2, 0, (z0 + z1) / 2).setFriction(0.95);
    world.createCollider(desc);
  }
}
