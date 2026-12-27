/**
 * Static ground-obstacle index for pedestrian steering: circles (x, z, r) of every solid / knock-over-able street object
 * the city places (props, street furniture, cafe sets, alley clutter, tree trunks). Filled while City builds; read-only after.
 *
 * Query (no allocation): `sidewalkObstacles(cx, cz)` -> packed Float32Array [x0, z0, r0, x1, z1, r1, ...] for the
 * OBST_CELL-metre cell (cx = Math.floor(x / OBST_CELL), cz likewise); an empty array when the cell has nothing.
 * Check the 3x3 cells around a ped for a lookahead <= OBST_CELL. Circles of objects that straddle a cell border are
 * stored in every cell they touch, so a single-cell lookup never misses an overlapping circle.
 */
export const OBST_CELL = 32;
const EMPTY = new Float32Array(0);
const raw = new Map<number, number[]>();
const packed = new Map<number, Float32Array>();
const key = (cx: number, cz: number) => (cx + 4096) * 8192 + (cz + 4096);

export function clearSidewalkObstacles() { raw.clear(); packed.clear(); }

export function addSidewalkObstacle(x: number, z: number, r: number) {
  const c0 = Math.floor((x - r) / OBST_CELL), c1 = Math.floor((x + r) / OBST_CELL);
  const d0 = Math.floor((z - r) / OBST_CELL), d1 = Math.floor((z + r) / OBST_CELL);
  for (let cx = c0; cx <= c1; cx++) for (let cz = d0; cz <= d1; cz++) {
    const k = key(cx, cz);
    let a = raw.get(k); if (!a) raw.set(k, (a = []));
    a.push(x, z, r);
    packed.delete(k);
  }
}

/** Oriented box footprint (centre, half extents, yaw) as a row of circles along its long axis. */
export function addSidewalkBox(x: number, z: number, hx: number, hz: number, yaw = 0) {
  const long = Math.max(hx, hz), short = Math.min(hx, hz), ax = hx >= hz;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const n = Math.max(1, Math.ceil(long / Math.max(0.25, short)));
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : -long + short + ((long - short) * 2 * i) / (n - 1);
    const lx = ax ? t : 0, lz = ax ? 0 : t;
    addSidewalkObstacle(x + lx * cs + lz * sn, z - lx * sn + lz * cs, short + 0.05);
  }
}

export function sidewalkObstacles(cx: number, cz: number): Float32Array {
  const k = key(cx, cz);
  let p = packed.get(k);
  if (!p) { const a = raw.get(k); if (!a) return EMPTY; p = new Float32Array(a); packed.set(k, p); }
  return p;
}
