/**
 * Isla Fortuna + Fortuna Bridge layout: pure data/maths (no scene objects).
 *
 * The island sits ~1.1-1.4 km SSW of Sunset Shore (z grows to the south, x to the east). It has its own CELL-spaced
 * heightfield (IslandField.ts) over ISLE; terrainHeight() samples it there. Island coast is an implicit field D(x,z)
 * (approx. metres inland, < 0 offshore) built from a few soft-unioned ellipses + the airstrip platform, minus the
 * harbour cove. Cliff coasts (north bluff, fort headland, resort headland) vs beaches come from a cliff mask.
 */
import { baseTerrainHeight, fbm, sstep, SEA, rng, DISTRICTS, type District } from './Layout';
import type { RoadDef } from './RuralLayout';

/** Island heightfield region (cell-aligned, 5 m). Border samples equal the analytic seabed. */
export const ISLE = { x0: -920, x1: -20, z0: 1580, z1: 2140, cell: 5 };
export const INX = (ISLE.x1 - ISLE.x0) / ISLE.cell + 1; // 181
export const INZ = (ISLE.z1 - ISLE.z0) / ISLE.cell + 1; // 113
export const inIsle = (x: number, z: number) => x >= ISLE.x0 && x <= ISLE.x1 && z >= ISLE.z0 && z <= ISLE.z1;

/** Suspension bridge along x = BRIDGE.x from the south end of grid road x=-410 to the island's north bluff. */
export const BRIDGE = {
  x: -410, z0: 500.5,
  anchorN: 642, towerN: 880, towerS: 1500, anchorS: 1718,
  /** deck-on-land end (junction with the island loop roads) */
  junction: 1752, zEnd: 1758,
  deck: 15, towerTop: 112, half: 9.5, girder: 13.2, cable: 13.6, leg: 15.4,
};
/** Deck surface height along the bridge (z), before smoothing: vertical curve + 6.4 % ramp, gentle crown. */
function rawDeck(z: number): number {
  const s = z - BRIDGE.z0, G = 0.064, L = 60;
  if (s <= 0) return 0;
  const ramp = s < L ? (G * s * s) / (2 * L) : (G * L) / 2 + G * (s - L);
  const zc0 = 760, zc1 = BRIDGE.junction;
  const crown = z > zc0 && z < zc1 ? 3.2 * Math.sin(Math.PI * (z - zc0) / (zc1 - zc0)) : 0;
  return Math.min(BRIDGE.deck, ramp) + crown;
}
/** Smoothed deck profile, sampled every 4 m from z0 to zEnd. */
export function bridgeProfile(): { pts: [number, number][]; y: Float32Array } {
  const pts: [number, number][] = [];
  for (let z = BRIDGE.z0; z <= BRIDGE.zEnd + 0.01; z += 4) pts.push([BRIDGE.x, z]);
  if (pts[pts.length - 1][1] < BRIDGE.zEnd - 0.5) pts.push([BRIDGE.x, BRIDGE.zEnd]);
  let y = Float32Array.from(pts.map(([, z]) => rawDeck(z)));
  for (let pass = 0; pass < 3; pass++) {
    const o = new Float32Array(y.length);
    for (let i = 0; i < y.length; i++) {
      let a = 0, c = 0;
      for (let j = Math.max(0, i - 4); j <= Math.min(y.length - 1, i + 4); j++) { a += y[j]; c++; }
      o[i] = a / c;
    }
    o[0] = 0; o[1] = Math.min(o[1], 0.02);
    y = o;
  }
  return { pts, y };
}

let deckY: Float32Array | null = null;
/** height of the Fortuna Bridge deck at x,z (city.heightAt gives the sea bed below it), or null beside the bridge */
export function bridgeDeckAt(x: number, z: number): number | null {
  if (Math.abs(x - BRIDGE.x) > BRIDGE.girder || z < BRIDGE.z0 || z > BRIDGE.zEnd) return null;
  deckY ??= bridgeProfile().y;
  const f = (z - BRIDGE.z0) / 4, i = Math.min(deckY.length - 2, Math.floor(f));
  return deckY[i] + (deckY[i + 1] - deckY[i]) * Math.min(1, f - i);
}

export const PEAK = { x: -330, z: 1870 };
export const RESORT = { x: -208, z: 1752 };
export const HARBOUR = { x: -590, z: 1712 };
export const FORT = { x: -726, z: 1812 };
export const CLUB = { x: -132, z: 1918 };
/** 600 m runway on a flattened platform along the south coast (centre, heading east). */
export const STRIP = { x: -450, z: 1982, len: 600, w: 30, y: 4, yaw: Math.PI / 2 };

const ell = (x: number, z: number, cx: number, cz: number, rx: number, rz: number) =>
  (1 - Math.hypot((x - cx) / rx, (z - cz) / rz)) * Math.min(rx, rz);
const smax = (a: number, b: number, k: number) => { const h = Math.max(0, Math.min(1, 0.5 + (b - a) / (2 * k))); return a + (b - a) * h + k * h * (1 - h); };
const gauss = (x: number, z: number, cx: number, cz: number, rx: number, rz: number) => Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));

/** Airstrip platform mask (rounded box), > 0 inside, metres. */
function stripBox(x: number, z: number) {
  return -Math.max(Math.abs(x - STRIP.x) - (STRIP.len / 2 + 30), Math.abs(z - STRIP.z) - 22);
}
/** Signed coast distance (approx. metres, > 0 on land). */
export function coastD(x: number, z: number): number {
  let d = ell(x, z, -430, 1858, 300, 168);
  d = smax(d, ell(x, z, FORT.x + 4, FORT.z, 62, 46), 22);
  d = smax(d, ell(x, z, RESORT.x - 4, RESORT.z - 4, 82, 60), 22);
  d = smax(d, ell(x, z, CLUB.x - 8, CLUB.z - 6, 58, 76), 22);
  const sb = stripBox(x, z);
  d += (fbm(x * 0.012 + 3.1, z * 0.012 - 7.7, 3) - 0.5) * 26 * (1 - sstep(-30, 0, sb));
  d = smax(d, sb, 8);
  d = Math.min(d, -ell(x, z, HARBOUR.x, HARBOUR.z, 62, 52)); // harbour cove
  return d;
}
/** 0 = beach coast, 1 = cliff coast. */
export function cliffMask(x: number, z: number): number {
  const m = gauss(x, z, BRIDGE.x, 1702, 120, 55) + gauss(x, z, FORT.x, FORT.z, 85, 75) + gauss(x, z, RESORT.x + 10, RESORT.z - 10, 90, 70)
    + 0.7 * gauss(x, z, -290, 1740, 80, 40);
  return Math.min(1, m) * (1 - sstep(-20, 10, stripBox(x, z)));
}

/** Natural island terrain (before roads/pads). Equals baseTerrainHeight far offshore. */
export function islandNatural(x: number, z: number): number {
  const base = baseTerrainHeight(x, z, false);
  const D = coastD(x, z), cm = cliffMask(x, z);
  const Dc = Math.max(-200, Math.min(400, D));
  const beachF = Dc >= 0 ? SEA + 2.6 * (1 - Math.exp(-Dc / 22)) : SEA + 0.118 * Dc;
  const top = 12.5 + 5 * fbm(x * 0.02 + 1.7, z * 0.02 + 9.1, 2);
  const cliffF = SEA + top * sstep(-4, 8, Dc) + Math.min(0, Dc) * 0.36;
  let h = beachF + (cliffF - beachF) * cm;
  const inland = sstep(0, 35, D);
  h += inland * (4.5 * sstep(30, 120, D) + (fbm(x * 0.017 - 4.4, z * 0.017 + 2.2, 4) - 0.5) * 7 * sstep(15, 70, D));
  h += inland * (33 * gauss(x, z, PEAK.x, PEAK.z, 85, 85) + 8 * gauss(x, z, RESORT.x, RESORT.z, 60, 50) + 3 * gauss(x, z, FORT.x, FORT.z, 50, 40));
  return Math.max(base, h);
}

export interface IslePad { name: string; x: number; z: number; hx: number; hz: number; y?: number; dy?: number; round?: boolean; blend?: number; phase: 'pre' | 'post' }
/** Flattened areas (pre = before roads, post = after). y absolute, else natural at the centre + dy. */
export const ISLE_PADS: IslePad[] = [
  { name: 'airstrip', x: STRIP.x, z: STRIP.z, hx: STRIP.len / 2 + 24, hz: 22, y: STRIP.y, blend: 14, phase: 'pre' },
  { name: 'harbour', x: HARBOUR.x, z: HARBOUR.z + 62, hx: 52, hz: 9, y: 1.7, blend: 10, phase: 'pre' },
  { name: 'resort', x: RESORT.x + 6, z: RESORT.z - 2, hx: 40, hz: 28, dy: 0, blend: 14, phase: 'pre' },
  { name: 'club', x: CLUB.x + 4, z: CLUB.z, hx: 22, hz: 26, y: 1.9, blend: 12, phase: 'pre' },
  { name: 'fort', x: FORT.x, z: FORT.z, hx: 30, hz: 26, dy: 0, round: true, blend: 12, phase: 'pre' },
  { name: 'hangar', x: -560, z: 1916, hx: 24, hz: 15, y: 3.2, blend: 10, phase: 'pre' },
  { name: 'radar', x: PEAK.x, z: PEAK.z, hx: 20, hz: 20, y: 37, round: true, blend: 12, phase: 'pre' },
  { name: 'spaceport', x: -600, z: 1850, hx: 24, hz: 24, dy: 0, blend: 12, phase: 'pre' }, // Spaceport.ts launch slab
];

/**
 * Contour spiral up Radar Hill (same idea as Mount Havoc Road): leaves the loop road north of the peak on a short straight
 * lead-in, then winds CLOCKWISE (west first) so it never runs alongside or across the loop.
 */
function radarSpiral(start: [number, number], lead: [number, number], dir = -1): [number, number][] {
  const [sx, sz] = lead, GRADE = 0.08, STEP = 10;
  const top = islandNatural(PEAK.x, PEAK.z) - 4;
  let th = Math.atan2(sz - PEAK.z, sx - PEAK.x), r = Math.hypot(sx - PEAK.x, sz - PEAK.z);
  let y = islandNatural(sx, sz);
  const rs: number[] = [], ths: number[] = [];
  for (let k = 0; k < 200 && r > 26; k++) {
    rs.push(r); ths.push(th);
    th += dir * STEP / Math.max(40, r);
    y = Math.min(top, y + GRADE * STEP);
    let rr = 26;
    for (let q = Math.min(r + 14, 160); q > 26; q -= 3) {
      if (islandNatural(PEAK.x + Math.cos(th) * q, PEAK.z + Math.sin(th) * q) >= y) { rr = q; break; }
    }
    r = Math.max(r - 10, Math.min(r + 3, rr));
  }
  const sm = rs.map((_, i) => { let a = 0, c = 0; for (let j = Math.max(0, i - 3); j <= Math.min(rs.length - 1, i + 3); j++) { a += rs[j]; c++; } return a / c; });
  const out: [number, number][] = [start, [sx, sz]];
  for (let i = 3; i < rs.length; i += 3) out.push([PEAK.x + Math.cos(ths[i]) * sm[i], PEAK.z + Math.sin(ths[i]) * sm[i]]);
  out.push([PEAK.x + Math.cos(th) * 19, PEAK.z + Math.sin(th) * 19]); // ends on the pad, clear of the radar base (r 7.2)
  return out;
}

const J: [number, number] = [BRIDGE.x, BRIDGE.junction];
/** Island roads in grading priority order (the bridge itself is a fixed-profile road, see IslandField). */
export const ISLE_ROADS: RoadDef[] = [
  { name: 'Fortuna Loop', kind: 'road', half: 5.5, core: 7, blend: 14, smooth: 60, pinStart: true,
    pts: [J, [-362, 1744], [-305, 1748], [-262, 1774], [-238, 1806], [-196, 1832], [-164, 1866], [-160, 1906], [-176, 1936], [-214, 1946], [-300, 1945], [-420, 1946], [-540, 1946], [-640, 1942], [-676, 1938]] },
  { name: 'Fortuna Coast Road', kind: 'road', half: 5.5, core: 7, blend: 14, smooth: 60, pinStart: true, pinEnd: true,
    pts: [J, [-462, 1750], [-512, 1772], [-560, 1790], [-622, 1794], [-668, 1806], [-690, 1838], [-694, 1880], [-682, 1916], [-664, 1940]] },
  { name: 'Radar Hill Road', kind: 'mountain', half: 4.5, core: 6, blend: 12, smooth: 40, pinStart: true, pinEnd: true, spiral: true,
    pts: radarSpiral([-300, 1749], [-302, 1778]) },
];

/** Swimmable inland water on the island (hotel pool): rect + flat surface level; read by City.isWater / waterLevel. */
export interface Pool { name: string; x0: number; x1: number; z0: number; z1: number; level: number }
export const POOLS: Pool[] = [];
export const poolAt = (x: number, z: number): Pool | undefined => POOLS.find((p) => x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1);

/** Runway keep-clear: the airstrip pad + 25 m laterally and 150 m beyond each runway end. No trees / props / lamps inside. */
export function airstripClear(x: number, z: number): boolean {
  const p = ISLE_PADS.find((q) => q.name === 'airstrip');
  return !!p && Math.abs(x - p.x) < p.hx + 150 && Math.abs(z - p.z) < p.hz + 25;
}

/** Fort Esperanza powder-magazine explosive barrels + the hidden doubloon (filled by IslandFort; used by FortLife). */
export const FORT_BARRELS: { x: number; y: number; z: number }[] = [];
export const FORT_SECRET = { x: 0, y: -999, z: 0 };

/** Boat moorings in the harbour (filled by IslandPOI once the jetties are placed). */
export interface Mooring { name: string; x: number; z: number; yaw: number }
export interface Airstrip { name: string; x: number; z: number; yaw: number; len: number; width: number; y: number }
export const AIRSTRIPS: Airstrip[] = [{ name: 'Fortuna Airstrip', x: STRIP.x, z: STRIP.z, yaw: STRIP.yaw, len: STRIP.len, width: STRIP.w, y: STRIP.y }];

/** Deterministic RNG for island dressing. */
export const isleRng = () => rng(0xf0a7);

const D_ISLE: District = { ...DISTRICTS.beach, name: 'Isla Fortuna', density: 0 };
const D_BRIDGE: District = { ...DISTRICTS.beach, name: 'Fortuna Bridge', density: 0 };
/** Region name for the island / bridge, or null elsewhere (key stays 'beach' so district-keyed tables work). */
export function islandDistrict(x: number, z: number): District | null {
  if (z > 560 && z < BRIDGE.anchorS && Math.abs(x - BRIDGE.x) < 40) return D_BRIDGE;
  if (inIsle(x, z) && coastD(x, z) > -60) return D_ISLE;
  return null;
}
