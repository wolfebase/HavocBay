/**
 * Shared world layout: grid constants, deterministic RNG, districts and the zones outside the drivable grid.
 * Pure data/maths only (no three.js scene objects) so every world module can import it without cycles.
 */

/** Deterministic RNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Rng = () => number;

export const BLOCK = 64;
export const ROAD = 18;
export const PITCH = BLOCK + ROAD;
export const HALF = 6;
export const SIDEWALK = 4.5;
export const EXTENT = HALF * PITCH; // 492
export const SLAB = 0.18;
/** Outer kerb of the ring road. */
export const KERB = EXTENT + ROAD / 2; // 501
/** Outer edge of the sidewalk that wraps the ring road. */
export const OUTER = KERB + SIDEWALK; // 505.5
export const SEA = -0.6;

// ---- zones outside the grid ----
export const QUAY_X = -645; // docks apron runs from -OUTER to here, sea beyond
export const BEACH_Z = 516; // boardwalk OUTER..BEACH_Z, then sand
export const NORTH_FLAT = -640; // hills start north of this
export const EAST_FLAT = 860; // hills start east of this
export const HIGHWAY_Z = -588;
export const HIGHWAY_Y = 11;
export const RUNWAY = { x: 700, z0: -160, z1: 470, w: 46 };
export const OVAL = { x: 668, z: -400, rx: 92, rz: 150 };
export const CANAL = { z: -287, half: 15, bottomHalf: 7, depth: 5, x0: -455, x1: 455 };
export const PIER = { x: 150, z0: 548, z1: 760, w: 16 };
export const MARINA = { x0: QUAY_X, x1: -OUTER, z0: OUTER, z1: 700 };

export interface District {
  key: 'downtown' | 'midtown' | 'neon' | 'docks' | 'suburbs' | 'beach';
  name: string; palette: number[]; minH: number; maxH: number; density: number;
}

export const DISTRICTS: Record<District['key'], District> = {
  downtown: { key: 'downtown', name: 'Crown Heights', palette: [0x6f8fa8, 0x4f6f86, 0x8aa4b8, 0x3e5568, 0xa8b8c4, 0x5c7a7a, 0x8a7a62], minH: 45, maxH: 200, density: 1 },
  midtown: { key: 'midtown', name: 'Midline', palette: [0xb9a58c, 0x9c6b5a, 0xc9b9a6, 0x8d5b4c, 0xa3a3a3, 0x7a6a5c, 0xb07a5a], minH: 14, maxH: 64, density: 0.95 },
  neon: { key: 'neon', name: 'Neon Strip', palette: [0x3a3550, 0x4a3a5c, 0x2f3b55, 0x5a4468, 0x3d4a66, 0x6a3050], minH: 12, maxH: 90, density: 1 },
  docks: { key: 'docks', name: 'Rust Docks', palette: [0x8a4a32, 0x5f6f70, 0x9a6a3f, 0x3f6a6f, 0xa88c6c, 0x7a3a2a], minH: 8, maxH: 22, density: 0.85 },
  suburbs: { key: 'suburbs', name: 'Palm Flats', palette: [0xf2dcc0, 0xe8c7a4, 0xf6ead6, 0xcfe0d6, 0xf0c8b8, 0xd6e2f0, 0xf5e6a8], minH: 4, maxH: 8, density: 0.7 },
  beach: { key: 'beach', name: 'Sunset Shore', palette: [0xf6e8d4, 0xf9c9b0, 0xbfe6e2, 0xfbe8a8, 0xf7d0de, 0xc8dcf4, 0xffffff], minH: 9, maxH: 40, density: 0.8 },
};

export function districtAt(x: number, z: number): District {
  const r = Math.hypot(x, z) / EXTENT;
  if (r < 0.3) return DISTRICTS.downtown;
  if (z > EXTENT * 0.55) return DISTRICTS.beach;
  if (x < -EXTENT * 0.5) return DISTRICTS.docks;
  if (x > EXTENT * 0.45 && z < 0) return DISTRICTS.suburbs;
  if (x > 0 && z > 0 && r < 0.75) return DISTRICTS.neon;
  return r < 0.62 ? DISTRICTS.midtown : DISTRICTS.suburbs;
}

export const blockCentre = (b: number) => (b + 0.5) * PITCH;

export type BlockKind = 'build' | 'park' | 'central' | 'carpark' | 'canal' | 'plaza' | 'yard';

/** Fixed special blocks (bi, bj). Everything else is decided by the seed. */
export const CENTRAL_PARK = [[-3, -3], [-2, -3], [-3, -2], [-2, -2]] as const;
export const CARPARK_BLOCK = [2, -2] as const;
export const CANAL_ROW = -4; // bj of the blocks the storm drain runs through

export function fixedBlockKind(bi: number, bj: number): BlockKind | null {
  if (CENTRAL_PARK.some(([a, b]) => a === bi && b === bj)) return 'central';
  if (bi === CARPARK_BLOCK[0] && bj === CARPARK_BLOCK[1]) return 'carpark';
  if (bj === CANAL_ROW) {
    const cx = blockCentre(bi);
    if (cx > CANAL.x0 - 10 && cx < CANAL.x1 + 10) return 'canal';
  }
  return null;
}

// ---- smooth value noise (deterministic, CPU side) ----
function hash2(x: number, z: number) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function vnoise(x: number, z: number) {
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x: number, z: number, oct = 5) {
  let s = 0, amp = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) { s += vnoise(x * f, z * f) * amp; n += amp; amp *= 0.5; f *= 2.03; }
  return s / n;
}
export const sstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Beach shoreline z (sea level crossing) as a function of x. */
export const shoreZ = (x: number) => 592 + 9 * Math.sin(x / 97) + 5 * Math.sin(x / 41 + 1.3);

/**
 * Terrain height of the natural ground outside the drivable grid (and 0 inside it).
 * Ignores built structures (slabs, decks, pier) - see City.heightAt for the full answer.
 */
/** Optional override for the outskirts (baked heightfield). Returns null outside its region. */
let ruralSampler: ((x: number, z: number) => number | null) | null = null;
export function setRuralSampler(f: ((x: number, z: number) => number | null) | null) { ruralSampler = f; }
/** Optional override for Isla Fortuna (its own baked heightfield). Returns null outside its region. */
let islandSampler: ((x: number, z: number) => number | null) | null = null;
export function setIslandSampler(f: ((x: number, z: number) => number | null) | null) { islandSampler = f; }

/** The coarse land beyond the detailed map, as it is drawn (FarField.ts). Returns null elsewhere. */
let farSampler: ((x: number, z: number) => number | null) | null = null;
export function setFarSampler(f: ((x: number, z: number) => number | null) | null) { farSampler = f; }

export function terrainHeight(x: number, z: number): number {
  if (ruralSampler) { const h = ruralSampler(x, z); if (h !== null) return h; }
  if (islandSampler) { const h = islandSampler(x, z); if (h !== null) return h; }
  if (farSampler) { const h = farSampler(x, z); if (h !== null) return h; }
  return baseTerrainHeight(x, z, true);
}

/** The analytic coastal terrain (sea, marina, beach, optional distant hills) without the outskirts heightfield. */
export function baseTerrainHeight(x: number, z: number, hills: boolean): number {
  let base = 0;
  if (x < QUAY_X) {
    // open sea to the west - shelf deepening away from the quay wall
    base = -9 - Math.min(6, (QUAY_X - x) * 0.02);
  } else if (z > OUTER && x < -OUTER) {
    // marina basin (quay walls on two sides)
    base = z > MARINA.z1 ? -9 : -6;
  } else if (z > BEACH_Z) {
    const sz = shoreZ(x);
    if (z < sz) {
      const t = (z - BEACH_Z) / (sz - BEACH_Z);
      base = 0.12 - (0.12 - SEA) * Math.pow(t, 1.6);
      base += (fbm(x * 0.05, z * 0.05, 3) - 0.5) * 0.25 * Math.sin(Math.PI * t);
    } else {
      base = SEA - Math.min(11, (z - sz) * 0.055 + Math.pow(Math.max(0, z - sz - 60) * 0.02, 2));
    }
  }
  // hills ring to the north and east
  const d = Math.max(NORTH_FLAT - z, x - EAST_FLAT);
  if (hills && d > 0) {
    const mask = sstep(0, 260, d) * sstep(980, 640, z);
    const n = fbm(x * 0.0021 + 11.3, z * 0.0021 - 4.1, 5);
    const ridge = 1 - Math.abs(fbm(x * 0.0043 - 7, z * 0.0043 + 3, 4) * 2 - 1);
    base += mask * (8 + 120 * n * n + 45 * ridge * sstep(80, 400, d));
  }
  return base;
}

/** True for open water surfaces (sea, marina, park lake). */
export function isSea(x: number, z: number): boolean {
  if (Math.abs(x) <= OUTER && Math.abs(z) <= OUTER) return false;
  if (x > PIER.x - PIER.w / 2 && x < PIER.x + PIER.w / 2 && z > PIER.z0 - 40 && z < PIER.z1) return false;
  return terrainHeight(x, z) < SEA - 0.02;
}
