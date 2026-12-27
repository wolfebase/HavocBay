import { terrainHeight, baseTerrainHeight, sstep } from './Layout';
import { RURAL_EXTENT as EXT, FAR, CELL as RC, NS, inRural, sampleCurve, type RoadDef } from './RuralLayout';
import { H, ROADW, DIAG, GRADED, gradedDist, type GradedRoad } from './Heightfield';
import { FEATURE_PADS, PLOTS, FAR_ROADS } from './FarPads';

/**
 * The far land that one can build on: a 25 m grid north and east of the detailed map, out to FAR, with levelled pads (FarPads.ts) and graded
 * dirt roads baked into its vertices. Mesh (FarDress.ts), colliders and terrainHeight() all use exactly this grid. West and south of it, and on
 * phones, the coarse mesh of FarField.ts stays. Off switch: ?farpads=0 (FarPads.ts).
 */
export const FC = 25, FX0 = -EXT, FZ0 = -FAR, FZ1 = 1000;
export const FNX = (FAR - FX0) / FC + 1, FNZ = (FZ1 - FZ0) / FC + 1;
export let FH = new Float32Array(0);
/** 0..1 per vertex: on a pad / on a road's levelled strip */
export let FPAD = new Float32Array(0);
let on = false;
export const fineOn = () => on;
/** inside the fine grid (its edge included) */
export const inFine = (x: number, z: number) => on && x >= FX0 && x <= FAR && z >= FZ0 && z <= FZ1 && (z <= -EXT || x >= EXT);
/** chunks for mesh and colliders: x0, x1, z0, z1 */
export const FINE_CHUNKS: [number, number, number, number][] = [];
for (let x = FX0; x < FAR; x += 700) FINE_CHUNKS.push([x, x + 700, FZ0, -EXT]);
for (let z = -EXT; z < FZ1; z += 650) FINE_CHUNKS.push([EXT, FAR, z, z + 650]);

export const FAR_GRADED: GradedRoad[] = [];
const SOFT = 60, CORE = 30, BLEND = 50;
const PADS = [...FEATURE_PADS.map((p) => [p[1], p[2], p[3], p[4]]), ...PLOTS];
export const fk = (i: number, j: number) => j * FNX + i;

/** exact height of the drawn triangles (same split as the physics heightfield) */
export function fineHeight(x: number, z: number): number {
  const fx = Math.min(FNX - 1.000001, Math.max(0, (x - FX0) / FC)), fz = Math.min(FNZ - 1.000001, Math.max(0, (z - FZ0) / FC));
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = fk(i, j);
  const a = FH[k], b = FH[k + 1], c = FH[k + FNX], d = FH[k + FNX + 1];
  if (DIAG === 'main') return v >= u ? a + v * (c - a) + u * (d - c) : a + u * (b - a) + v * (d - b);
  return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d);
}

/** height h pulled to the pads around (x, z); out[0] = share of the strongest pad */
const strong = [0];
function levelled(x: number, z: number, h: number): number {
  let best = 0, s = 0, sy = 0;
  for (const [px, pz, r, y] of PADS) {
    if (Math.abs(x - px) > r + SOFT || Math.abs(z - pz) > r + SOFT) continue;
    const w = sstep(r + SOFT, r, Math.hypot(x - px, z - pz)); if (w <= 0) continue;
    const q = (w / (1.0005 - w)) ** 2; if (w > best) best = w; s += q; sy += q * y;
  }
  strong[0] = best;
  return s ? h + (sy / s - h) * best : h;
}

/** the hills before pads and roads: the coarse land at the seams, the finer natural hills from 150 m on */
function natural(x: number, z: number, coarse: (x: number, z: number) => number): number {
  const d = Math.hypot(Math.max(x - EXT, 0), Math.max(-EXT - z, 0));
  const w = sstep(0, 150, d) * sstep(0, 150, FZ1 - z) * (z < -EXT ? sstep(0, 150, x - FX0) : 1), c = coarse(x, z);
  return w > 0 ? c + (baseTerrainHeight(x, z, true) - c) * w : c;
}

function gradeRoad(name: string, line0: [number, number][]) {
  // an end close to an earlier road is led onto its centre line
  const line = line0.slice(), last = line.length - 1;
  for (const e of [0, last]) {
    let d = 45, to: [number, number] | null = null;
    for (const g of FAR_GRADED) for (const p of g.pts) { const q = Math.hypot(p[0] - line[e][0], p[1] - line[e][1]); if (q < d) { d = q; to = p; } }
    if (to) line[e] = [to[0], to[1]];
  }
  const pts = sampleCurve(line, 4), n = pts.length, y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = fineHeight(pts[i][0], pts[i][1]);
  // an end on an earlier road (or on the map's edge) keeps the height that is there
  const joins = (i: number) => (Math.abs(Math.abs(pts[i][0]) - EXT) < 1 || Math.abs(pts[i][1] + EXT) < 1 || GRADED.some((g) => gradedDist(g, pts[i][0], pts[i][1]) < 25));
  const pin = [joins(0), joins(n - 1)], y0 = y[0], y1 = y[n - 1];
  const hold = (a: Float32Array) => { for (let i = 0; i < n; i++) { if (pin[0]) a[i] += (y0 - a[i]) * sstep(30, 8, i); if (pin[1]) a[i] += (y1 - a[i]) * sstep(30, 8, n - 1 - i); } };
  let a = y;
  for (let pass = 0; pass < 3; pass++) {
    const pre = new Float64Array(n + 1), b = new Float32Array(n);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + a[i];
    for (let i = 0; i < n; i++) { const r = Math.min(14, i, n - 1 - i); b[i] = (pre[i + r + 1] - pre[i - r]) / (2 * r + 1); }
    hold(b);
    const g = 0.14 * 4;
    for (let k = 0; k < 2; k++) {
      for (let i = 1; i < n; i++) if (!(pin[1] && n - 1 - i < 8)) b[i] = Math.min(b[i - 1] + g, Math.max(b[i - 1] - g, b[i]));
      for (let i = n - 2; i >= 0; i--) if (!(pin[0] && i < 8)) b[i] = Math.min(b[i + 1] + g, Math.max(b[i + 1] - g, b[i]));
    }
    a = b;
  }
  const near = new Map<number, [number, number]>(), R = CORE + BLEND;
  for (let i = 0; i + 1 < n; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    for (let q = Math.max(0, Math.floor((Math.min(az, bz) - R - FZ0) / FC)); q <= Math.min(FNZ - 1, (Math.max(az, bz) + R - FZ0) / FC); q++)
      for (let p = Math.max(0, Math.floor((Math.min(ax, bx) - R - FX0) / FC)); p <= Math.min(FNX - 1, (Math.max(ax, bx) + R - FX0) / FC); p++) {
        const x = FX0 + p * FC, z = FZ0 + q * FC, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)), d = Math.hypot(x - ax - dx * t, z - az - dz * t);
        const k = fk(p, q), o = near.get(k); if (d > R || (o && o[0] <= d)) continue;
        near.set(k, [d, a[i] + (a[i + 1] - a[i]) * t]);
      }
  }
  for (const [k, [d, h]] of near) FH[k] += (h - FH[k]) * sstep(R, CORE, d) * (1 - sstep(0.75, 0.97, FPAD[k])) * (1 - LOCK[k]);
  for (const [k, [d]] of near) LOCK[k] = Math.max(LOCK[k], sstep(R, CORE, d));
  // the driven line lies on the finished ground
  for (let i = 0; i < n; i++) a[i] = fineHeight(pts[i][0], pts[i][1]);
  let len = 0; for (let i = 1; i < n; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const def: RoadDef = { name: `${name} (far)`, kind: 'dirt', half: 3.5, core: CORE, blend: BLEND, smooth: 60, pts: line };
  const road: GradedRoad = { def, pts, y: a, bank: new Float32Array(n), len };
  GRADED.push(road); FAR_GRADED.push(road);
}
let LOCK = new Float32Array(0);

/** Make the detailed map's outer edge follow the 25 m edge of this grid exactly (both are drawn and collided with: no crack, no step). */
function sewSeam() {
  const at = (x: number, z: number) => Math.round((z + EXT) / RC) * NS + Math.round((x + EXT) / RC), M = FC / RC, IN = 5;
  const edge = (x: (s: number) => number, z: (s: number) => number, len: number, step: number) => {
    for (let s = 0; s + M <= len; s += M) {
      const a = H[at(x(s), z(s))], b = H[at(x(s + M), z(s + M))];
      for (let m = 1; m < M; m++) {
        const k = at(x(s + m), z(s + m)), d = a + ((b - a) * m) / M - H[k];
        for (let r = 0; r < IN; r++) H[k + step * r] += d * (1 - r / IN);
      }
    }
  };
  edge(() => EXT, (s) => -EXT + s * RC, (FZ1 + EXT) / RC, -1); // east edge, rows going inwards (west)
  edge((s) => -EXT + s * RC, () => -EXT, (2 * EXT) / RC, NS); // north edge, rows going inwards (south)
}

/** Bake once, after the detailed map, the island and the coarse far mesh. `coarse` = height of the coarse mesh. */
export function bakeFine(coarse: (x: number, z: number) => number) {
  if (on) return;
  FH = new Float32Array(FNX * FNZ); FPAD = new Float32Array(FNX * FNZ); LOCK = new Float32Array(FNX * FNZ);
  // pads that reach into the detailed map level it as well (never its roads)
  for (const [px, pz, r] of PADS) {
    const q = r + SOFT; if (px - q > EXT || pz + q < -EXT) continue;
    for (let z = Math.ceil(Math.max(-EXT, pz - q) / RC) * RC; z <= pz + q; z += RC) for (let x = Math.ceil(Math.max(-EXT, px - q) / RC) * RC; x <= Math.min(EXT, px + q); x += RC) {
      const k = Math.round((z + EXT) / RC) * NS + Math.round((x + EXT) / RC);
      if (!inRural(x, z) || SEEN.has(k)) continue;
      SEEN.add(k); H[k] += (levelled(x, z, H[k]) - H[k]) * (1 - ROADW[k]);
    }
  }
  SEEN.clear();
  for (let j = 0; j < FNZ; j++) for (let i = 0; i < FNX; i++) {
    const x = FX0 + i * FC, z = FZ0 + j * FC, k = fk(i, j);
    if (z > -EXT && x < EXT) continue;
    FH[k] = z === FZ1 || (x === FX0 && z < -EXT) ? coarse(x, z) : inRural(x, z) ? terrainHeight(x, z) : levelled(x, z, natural(x, z, coarse));
    FPAD[k] = inRural(x, z) ? 0 : strong[0];
  }
  for (const r of FAR_ROADS) gradeRoad(r.name, r.pts);
  for (let i = 0; i < FNX; i++) for (let j = 0; j < FNZ; j++) { const x = FX0 + i * FC, z = FZ0 + j * FC; if (inRural(x, z)) FH[fk(i, j)] = terrainHeight(x, z); }
  sewSeam();
  on = true;
}
const SEEN = new Set<number>();
