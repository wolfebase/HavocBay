/**
 * Outskirts layout: pure data + maths for the region outside the city to the north (z < NORTH_FLAT) and east
 * (x > EAST_FLAT), out to +-RURAL_EXTENT. Natural terrain, landmark placements and road control polylines.
 * The baked heightfield (Heightfield.ts) adds road cuts/fills, pads and dirt jumps on top of ruralNatural().
 */
import { FAR_LAND, RURAL_LEGS } from './FarPads';
import { NORTH_FLAT, EAST_FLAT, QUAY_X, BEACH_Z, SEA, fbm, sstep, shoreZ, baseTerrainHeight, DISTRICTS, type District } from './Layout';

export const RURAL_EXTENT = 1600;
export const CELL = 5;
export const NS = (RURAL_EXTENT * 2) / CELL + 1; // samples per axis (641)

/** Outskirts region (heightfield-backed): north band + east band inside the extent. */
export const inRural = (x: number, z: number) =>
  Math.abs(x) <= RURAL_EXTENT && Math.abs(z) <= RURAL_EXTENT && (z <= NORTH_FLAT || x >= EAST_FLAT);

export const MOUNT = { x: -820, z: -1060, h: 200, r: 300 };
export const LAKE = { x: 250, z: -1080, rx: 190, rz: 120, level: 28 };
export const DAM = { x: LAKE.x, z: LAKE.z + LAKE.rz, w: 136 };
export const QUARRY = { x: 1260, z: -720, r: 115, depth: 28 };
export const DESERT = { x: 1250, z: -880, r: 400 };
export const FARM = { x0: 1000, x1: 1560, z0: -430, z1: 470 };
export const VINEYARD = { x0: 1210, x1: 1450, z0: -420, z1: -250 };
export const GAS = { x: 1040, z: 140, w: 84, d: 56 };
export const VILLAGE_Z = 260;
export const HEADLAND = { x: 1290, z: 780 };
export const TURBINES: [number, number][] = [[480, -1300], [580, -1330], [680, -1305], [780, -1335], [880, -1310], [980, -1340], [1080, -1315]];

/** Natural dirt jumps cut into the heightfield on a dirt road: at arc fraction s, facing travel direction (dir -1 = reversed). */
export interface Kicker { name: string; road: string; s: number; dir: 1 | -1; len: number; h: number; w: number; table?: number }
export const KICKERS: Kicker[] = [
  { name: 'Quarry Kicker', road: 'Jump Track', s: 0.16, dir: 1, len: 18, h: 4.5, w: 10 },
  { name: 'Mesa Tabletop', road: 'Jump Track', s: 0.47, dir: 1, len: 20, h: 6, w: 14, table: 30 },
  { name: 'Ridge Kicker', road: 'Jump Track', s: 0.8, dir: 1, len: 18, h: 5, w: 10 },
  { name: 'Pit Gap', road: 'Quarry Track', s: 0.86, dir: -1, len: 18, h: 4, w: 10 },
];
/** Flattened pads: pre = before roads (roads pin to them), post = after (pad takes the height at its anchor). */
export interface Pad { name: string; x: number; z: number; hx: number; hz: number; round?: boolean; phase: 'pre' | 'post'; ax?: number; az?: number; dy?: number; y?: number }
export const PADS: Pad[] = [
  { name: 'summit', x: MOUNT.x, z: MOUNT.z, hx: 46, hz: 46, round: true, phase: 'pre', dy: -3 },
  { name: 'gas', x: GAS.x, z: GAS.z, hx: GAS.w / 2, hz: GAS.d / 2, phase: 'post', ax: 984, az: GAS.z },
  { name: 'village-green', x: 1100, z: VILLAGE_Z + 36, hx: 40, hz: 22, phase: 'post', ax: 1100, az: VILLAGE_Z + 6 },
  { name: 'dam-east', x: DAM.x + DAM.w / 2 + 14, z: DAM.z, hx: 14, hz: 12, phase: 'pre', y: LAKE.level + 4 },
  { name: 'dam-west', x: DAM.x - DAM.w / 2 - 14, z: DAM.z, hx: 14, hz: 12, phase: 'pre', y: LAKE.level + 4 },
  { name: 'lighthouse', x: HEADLAND.x, z: HEADLAND.z, hx: 22, hz: 22, round: true, phase: 'pre', dy: 0 },
  { name: 'turbine-yard', x: 780, z: -1290, hx: 30, hz: 18, phase: 'post', ax: 780, az: -1300 },
  // small farmsteads (RuralCountry.ts), sites scanned for flat farmland 35-70 m off a road
  { name: 'farmstead-north', x: 1045, z: -390, hx: 22, hz: 27, phase: 'post' },
  { name: 'farmstead-cape', x: 1312, z: 420, hx: 22, hz: 27, phase: 'post' },
];
/** Farmstead yards: centre + the road side (yaw so local +z faces the access road). */
export const FARMSTEADS = [
  { name: 'Larkin Farm', x: 1045, z: -390, yaw: -Math.PI / 2, road: [972, -389] as [number, number] },
  { name: 'Ochre Hill Farm', x: 1312, z: 420, yaw: -Math.PI / 2, road: [1266, 425] as [number, number] },
];

const shoreSE = (x: number) => shoreZ(x) + 230 * Math.exp(-(((x - HEADLAND.x) / 120) ** 2)) * sstep(860, 1000, x);
/** x of the NW coastline (land to the east of it), north of the docks. */
const westShore = (z: number) => -1350 + 700 * sstep(-760, -640, z);

export function farmMask(x: number, z: number) {
  return sstep(FARM.x0 - 60, FARM.x0 + 40, x) * sstep(FARM.z0 - 80, FARM.z0 + 20, z) * sstep(FARM.z1 + 60, FARM.z1 - 40, z) * sstep(RURAL_EXTENT, RURAL_EXTENT - 150, x);
}
export function desertMask(x: number, z: number) {
  return sstep(DESERT.r, DESERT.r * 0.6, Math.hypot(x - DESERT.x, (z - DESERT.z) * 1.1));
}
/** Pine forest coverage 0..1 (terrain floor tint + tree scatter). h = terrain height at the point. */
export function forestMask(x: number, z: number, h: number) {
  const n = fbm(x * 0.0042 + 3.1, z * 0.0042 - 9.4, 3);
  const region = sstep(500, -100, x) * sstep(-700, -820, z) + 0.6 * sstep(-900, -1050, z);
  const m = sstep(0.5, 0.6, n + region * 0.22) * sstep(12, 30, h) * sstep(225, 195, h);
  return m * sstep(1.05, 1.5, lakeE(x, z)) * (1 - farmMask(x, z)) * (1 - desertMask(x, z));
}
export function lakeE(x: number, z: number) {
  return Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz);
}

/** Natural outskirts terrain (before roads/pads/jumps). Equals baseTerrainHeight on the region seams. */
export function ruralNatural(x: number, z: number): number {
  const d = Math.max(NORTH_FLAT - z, x - EAST_FLAT, 0);
  const n = fbm(x * 0.0022 + 11.3, z * 0.0022 - 4.1, 5);
  const ridge = 1 - Math.abs(fbm(x * 0.0045 - 7, z * 0.0045 + 3, 4) * 2 - 1);
  const desert = desertMask(x, z), farm = farmMask(x, z);
  const calm = Math.max(0.15, 1 - 0.8 * farm - 0.6 * desert);
  let land = sstep(0, 420, d) * (4 + (75 * n * n + 30 * ridge * sstep(80, 420, d)) * calm);
  land += desert * 7 * fbm(x * 0.012, z * 0.012, 3);
  // Mount Havoc
  const mr = Math.hypot(x - MOUNT.x, z - MOUNT.z);
  land += MOUNT.h * Math.exp(-Math.pow(mr / MOUNT.r, 1.6)) * (0.9 + 0.2 * ridge) * sstep(0, 250, d);
  // turbine ridge
  land += 38 * Math.exp(-(((z + 1318) / 110) ** 2)) * sstep(380, 520, x) * sstep(1200, 1060, x);
  // reservoir: rim (except the dam notch), basin, valley below the dam
  const e = lakeE(x, z);
  if (e < 1.6) {
    const dx = Math.abs(x - LAKE.x);
    const notch = sstep(DAM.w / 2 + 10, DAM.w / 2 - 20, dx) * sstep(LAKE.z + LAKE.rz * 0.7, LAKE.z + LAKE.rz * 0.95, z);
    land = land + (Math.max(land, LAKE.level + 4) - land) * sstep(1.5, 1.08, e) * (1 - notch);
    land = land + (LAKE.level - 2 - 10 * sstep(1.0, 0.55, e) - land) * sstep(1.06, 0.96, e);
  }
  {
    const dx = Math.abs(x - LAKE.x), z0 = LAKE.z + LAKE.rz;
    const v = sstep(DAM.w / 2 + 10, DAM.w / 2 - 25, dx) * sstep(z0 - 6, z0 + 4, z) * sstep(z0 + 190, z0 + 80, z);
    land = land + (Math.min(land, LAKE.level - 16 + (z - z0) * 0.02) - land) * v;
  }
  // quarry: four terraces stepping down into the pit
  const qr = Math.hypot(x - QUARRY.x, z - QUARRY.z);
  if (qr < QUARRY.r + 30) {
    const t = Math.min(1, Math.max(0, (QUARRY.r + 20 - qr) / QUARRY.r)) * 4;
    const k = Math.floor(t), f = t - k;
    const step = (Math.min(4, k) + sstep(0.72, 1.0, f) * (k < 4 ? 1 : 0)) / 4;
    land = Math.max(4, land - QUARRY.depth * step);
  }
  // headland bump (SE cape)
  const cape = 16 * Math.exp(-((Math.hypot(x - HEADLAND.x, (z - HEADLAND.z) * 1.3) / 90) ** 2));

  let h: number;
  if (z > BEACH_Z) {
    const sz = shoreSE(x);
    let beach: number;
    if (z < sz) {
      const t = (z - BEACH_Z) / (sz - BEACH_Z);
      beach = 0.12 - (0.12 - SEA) * Math.pow(t, 1.6) + (fbm(x * 0.05, z * 0.05, 3) - 0.5) * 0.25 * Math.sin(Math.PI * t);
    } else {
      beach = SEA - Math.min(11, (z - sz) * 0.055 + Math.pow(Math.max(0, z - sz - 60) * 0.02, 2));
    }
    h = beach + land * sstep(sz - 10, sz - 90, z) * sstep(sz - 20, sz - 300, z) + cape;
  } else if (x < QUAY_X) {
    const sea = -9 - Math.min(6, (QUAY_X - x) * 0.02);
    const xc = westShore(z);
    const m = sstep(xc - 30, xc + 60, x) * sstep(NORTH_FLAT, NORTH_FLAT - 50, z);
    h = sea + (Math.max(land, 1.5) - sea) * m;
  } else {
    h = land * (z > 200 ? sstep(shoreSE(x) - 20, shoreSE(x) - 300, z) : 1);
  }
  // fade back to the far-field mesh at the outer edge: target = that mesh's own interpolation, so edges match exactly
  const w = sstep(RURAL_EXTENT, RURAL_EXTENT - 150, Math.max(Math.abs(x), Math.abs(z)));
  return w >= 1 ? h : farGridHeight(x, z) * (1 - w) + h * w;
}

// ---------------- far-field grid (Terrain.ts mesh outside the heightfield) ----------------
function range(a: number, b: number, s: number): number[] {
  const out: number[] = [];
  const n = Math.max(1, Math.round((b - a) / s));
  for (let i = 0; i <= n; i++) out.push(a + ((b - a) * i) / n);
  return out;
}
function merge(...lists: number[][]): number[] {
  const all = lists.flat().sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of all) if (!out.length || v - out[out.length - 1] > 0.05) out.push(v);
  return out;
}
export const FAR = 2600;
const E = RURAL_EXTENT;
/** Vertex columns/rows of the far-field terrain mesh (includes every region boundary line). */
export const FAR_XS = merge(range(-FAR, -E, 120), range(-E, -1300, 30), range(-1300, -700, 30), range(-700, -480, 6), [QUAY_X - 0.3, QUAY_X, -505.8, -505.5], range(-480, 480, 40), range(480, EAST_FLAT, 12), range(EAST_FLAT, 1000, 12), range(1000, E, 30), range(E, FAR, 120), [-920, -20]);
export const FAR_ZS = merge(range(-FAR, -E, 120), range(-E, -1300, 24), range(-1300, NORTH_FLAT, 24), range(NORTH_FLAT, -480, 24), [-505.5], range(-480, 480, 40), [505.5, 505.8, BEACH_Z], range(500, 760, 3), range(760, 1300, 20), range(1300, E, 20), range(E, FAR, 120), [2140]);
function seek(a: number[], v: number) {
  let lo = 0, hi = a.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= v) lo = m; else hi = m - 1; }
  return lo;
}
/** Bilinear interpolation of baseTerrainHeight over the far-field grid (equals the mesh exactly on grid lines). */
export function farGridHeight(x: number, z: number): number {
  const i = seek(FAR_XS, x), j = seek(FAR_ZS, z);
  const x0 = FAR_XS[i], x1 = FAR_XS[i + 1], z0 = FAR_ZS[j], z1 = FAR_ZS[j + 1];
  const u = Math.min(1, Math.max(0, (x - x0) / (x1 - x0))), v = Math.min(1, Math.max(0, (z - z0) / (z1 - z0)));
  const a = baseTerrainHeight(x0, z0, true), b = baseTerrainHeight(x1, z0, true), c = baseTerrainHeight(x0, z1, true), d = baseTerrainHeight(x1, z1, true);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

// ---------------- roads ----------------
export type RoadKind = 'highway' | 'road' | 'mountain' | 'street' | 'dirt';
export interface RoadDef {
  name: string; kind: RoadKind;
  /** half paved width (m), half graded core width, blend (embankment) width, profile smoothing window */
  half: number; core: number; blend: number; smooth: number;
  pts: [number, number][];
  /** pin profile start/end to the terrain at that point after higher-priority roads are graded */
  pinStart?: boolean; pinEnd?: boolean;
  spiral?: boolean;
  /** steepest grade, instead of the kind's own */
  grade?: number;
}

const RING: [number, number][] = [
  [-606, -588], [-624, -598], [-632, -622], [-630, -662], [-610, -700], [-560, -724], [-450, -734], [-300, -728], [-100, -736], [100, -730],
  [300, -738], [500, -731], [680, -734], [820, -724], [910, -690], [955, -630], [970, -540], [972, -380], [966, -200], [974, 0],
  [968, 200], [972, 380], [958, 452], [910, 488], [820, 492], [700, 492], [580, 492], [500.5, 492],
];
export const SPUR_X = [-328, -82, 164, 410];

/**
 * Mount Havoc road: a constant-grade spiral that follows the natural contours. Marches clockwise around the peak;
 * at each step the target height rises by GRADE*step and the radius is the outermost point on that bearing
 * where the natural terrain reaches the target. Ends on the summit pad.
 */
function mountainSpiral(): [number, number][] {
  const sx = -560, sz = -724, GRADE = 0.085, STEP = 12;
  const top = ruralNatural(MOUNT.x, MOUNT.z) - 3;
  let th = Math.atan2(sz - MOUNT.z, sx - MOUNT.x), r = Math.hypot(sx - MOUNT.x, sz - MOUNT.z);
  let y = ruralNatural(sx, sz);
  const rs: number[] = [], ths: number[] = [];
  for (let k = 0; k < 600 && r > 40; k++) {
    rs.push(r); ths.push(th);
    th -= STEP / Math.max(60, r);
    y = Math.min(top, y + GRADE * STEP);
    // outermost radius on this bearing reaching y (scan inward), limited change per step
    let rr = 40;
    for (let q = Math.min(r + 20, 520); q > 40; q -= 4) {
      if (ruralNatural(MOUNT.x + Math.cos(th) * q, MOUNT.z + Math.sin(th) * q) >= y) { rr = q; break; }
    }
    r = Math.max(r - 14, Math.min(r + 4, rr));
  }
  rs.push(r); ths.push(th);
  // smooth the radius series, then emit every 3rd point as control points
  const sm = rs.map((_, i) => { let a = 0, c = 0; for (let j = Math.max(0, i - 4); j <= Math.min(rs.length - 1, i + 4); j++) { a += rs[j]; c++; } return a / c; });
  const out: [number, number][] = [[sx, sz]];
  for (let i = 3; i < rs.length; i += 3) out.push([MOUNT.x + Math.cos(ths[i]) * sm[i], MOUNT.z + Math.sin(ths[i]) * sm[i]]);
  out.push([MOUNT.x + Math.cos(th) * 14, MOUNT.z + Math.sin(th) * 14]);
  return out;
}

/** Roads in grading priority order (earlier = graded first, wins at junctions). */
export const ROADS: RoadDef[] = [
  { name: 'Bayline Ring', kind: 'highway', half: 9.5, core: 12, blend: 24, smooth: 140, pts: RING },
  { name: 'Skyway Link', kind: 'highway', half: 9.5, core: 12, blend: 22, smooth: 100, pts: [[636, -588], [760, -588], [860, -596], [920, -616], [955, -630]], pinEnd: true },
  ...SPUR_X.map((x, i): RoadDef => ({ name: `North Spur ${i + 1}`, kind: 'road', half: 5.5, core: 7, blend: 16, smooth: 70, pts: [[x, -500.5], [x, -560], [x, -640], [x, -690], [x, -731]], pinEnd: true })),
  { name: 'Mount Havoc Road', kind: 'mountain', half: 4.5, core: 6, blend: 14, smooth: 50, pts: mountainSpiral(), pinStart: true, pinEnd: true, spiral: true },
  { name: 'Sandpiper Lane', kind: 'street', half: 5, core: 6.5, blend: 10, smooth: 40, pts: [[972, VILLAGE_Z], [1060, VILLAGE_Z + 2], [1140, VILLAGE_Z - 2], [1225, VILLAGE_Z + 2]], pinStart: true },
  { name: 'Quarry Track', kind: 'dirt', half: 3, core: 4, blend: 8, smooth: 20, pts: [[955, -612], [1040, -660], [1120, -740], [1180, -830], [1270, -862], [1370, -790], [1385, -680], [1330, -600], [1240, -580], [1150, -620], [1120, -740]], pinStart: true, pinEnd: true },
  { name: 'Jump Track', kind: 'dirt', half: 3, core: 4, blend: 8, smooth: 20, pts: [[1180, -830], [1130, -930], [1150, -1060], [1250, -1100], [1340, -1030], [1390, -930], [1370, -790]], pinStart: true, pinEnd: true },
  { name: 'Reservoir Road', kind: 'mountain', half: 4.5, core: 6, blend: 14, smooth: 60, pts: [[520, -731], [470, -772], [420, -832], [385, -892], [358, -940], [326, -960]], pinStart: true, pinEnd: true },
  { name: 'Ridge Track', kind: 'dirt', half: 3, core: 4, blend: 8, smooth: 30, pts: [[680, -734], [692, -850], [664, -980], [700, -1120], [756, -1240], [800, -1282], [920, -1288], [1080, -1296]], pinStart: true },
  { name: 'Cape Track', kind: 'dirt', half: 3, core: 4, blend: 8, smooth: 24, pts: [[1225, VILLAGE_Z + 2], [1262, 400], [1280, 560], [1290, 700], [1290, 752]], pinStart: true },
  // the ways out to the far land (FarPads.ts)
  ...(FAR_LAND ? RURAL_LEGS : []).flatMap((l): RoadDef[] => [
    { name: l.name, kind: 'dirt', half: 3, core: 6, blend: 20, smooth: 60, pts: l.track, pinStart: true, grade: 0.15 },
    { name: `${l.name} Gate`, kind: 'dirt', half: 3.5, core: 30, blend: 40, smooth: 60, pts: l.gate, pinStart: true, grade: 0.15 },
  ]),
];

/** Uniformly resampled Catmull-Rom curve through the control points (step metres). */
export function sampleCurve(pts: [number, number][], step: number): [number, number][] {
  const dense: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const seg = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2));
    for (let k = 0; k < seg; k++) {
      const t = k / seg, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      dense.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  dense.push(pts[pts.length - 1]);
  // arc-length resample
  const out: [number, number][] = [dense[0]];
  let acc = 0;
  for (let i = 1; i < dense.length; i++) {
    const a = dense[i - 1], b = dense[i];
    let seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let t0 = 0;
    while (acc + seg >= step) {
      const need = step - acc, t = t0 + (need / seg) * (1 - t0);
      const p: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.push(p);
      seg -= need; acc = 0; t0 = t;
    }
    acc += seg;
  }
  const last = pts[pts.length - 1];
  const lo = out[out.length - 1];
  if (Math.hypot(last[0] - lo[0], last[1] - lo[1]) > step * 0.3) out.push(last); else out[out.length - 1] = last;
  return out;
}

// ---------------- named outskirts regions (District shape; key stays a city key so district-keyed tables work) ----------------
const region = (name: string, base: District = DISTRICTS.suburbs): District => ({ ...base, name, density: 0 });
const R_ = {
  mount: region('Mount Havoc'), lake: region('Havoc Reservoir'), ridge: region('Turbine Ridge'), quarry: region('Redrock Quarry'),
  vine: region('Copperleaf'), farm: region('Harrow Farms'), sand: region('Sandpiper'), cape: region('Cape Light', DISTRICTS.beach),
  bay: region('Bayline'),
};
/** Outskirts region name for a point inside inRural(). */
export function ruralDistrict(x: number, z: number): District {
  if (Math.hypot(x - MOUNT.x, z - MOUNT.z) < 560) return R_.mount;
  if (lakeE(x, z) < 1.9) return R_.lake;
  if (z < -1180 && x > 380 && x < 1250) return R_.ridge;
  if (Math.hypot(x - QUARRY.x, z - QUARRY.z) < 260 || desertMask(x, z) > 0.35) return R_.quarry;
  if (x > VINEYARD.x0 - 70 && x < VINEYARD.x1 + 70 && z > VINEYARD.z0 - 70 && z < VINEYARD.z1 + 70) return R_.vine;
  if (x > 960 && x < 1260 && z > 90 && z < 340) return R_.sand;
  if (x > 1080 && z > 480) return R_.cape;
  if (farmMask(x, z) > 0.5) return R_.farm;
  return R_.bay;
}
