import { CANAL, PITCH, HALF, ROAD, SIDEWALK } from './Layout';

/** Decks over the drain, one under each walk-in building of the canal row (centre x, half width): without them the buildings hang over a 5 m deep hole and
 *  nobody reaches their door. From bank to bank, 0.2 m thin: a truck still fits below. The outer two are as wide as their building only (see END). Off: ?draindecks=0 */
export const DRAIN_DECKS: [number, number][] = new URLSearchParams(globalThis.location?.search ?? '').get('draindecks') === '0' ? [] : [
  [-451, 10], [-369, 13.5], [-287, 12.5], [-205, 13.5], [-123, 12.5], [-41, 12.5], [41, 12.5], [123, 11.5], [205, 14.5], [287, 14.5], [369, 13.5], [451, 13],
];
export const DECK_Y0 = -0.02;
export function onDrainDeck(x: number, z: number): boolean {
  if (Math.abs(z - CANAL.z) > CANAL.half) return false;
  for (const [c, h] of DRAIN_DECKS) if (Math.abs(x - c) <= h) return true;
  return false;
}

/** The storm drain's shape in plain numbers (Canal.ts builds and draws it; tools/drive-bench drain drives through it). */
export const CANAL_X0 = -(HALF * PITCH - ROAD / 2 - SIDEWALK); // -478.5: interior edge of the first block
export const CANAL_X1 = -CANAL_X0;
/** length of the way out at each end. It was 12 m and as steep as 23 degrees with a sharp edge at its foot: fast cars crashed into it and then hung in the corner.
 *  Not longer than this: the station and the pub stand over the drain up to 14.5 m from its ends, a truck must still fit under them. */
export const END = 26;
/** 0 at the end of the drain, 1 at the bottom: rounded at the foot, 12 degrees at most */
const rise = (u: number) => { const v = 1 - Math.min(1, Math.max(0, u)); return 1 - (v < 0.2 ? v * v / 0.4 : v - 0.1) / 0.9; };

/** Depth profile along x (0 at the ends, CANAL.depth in the middle). */
export function depthAt(x: number) { return CANAL.depth * rise(Math.min(x - CANAL_X0, CANAL_X1 - x) / END); }
/** Half the width of the flat floor at depth d: the banks lie flatter where the drain gets shallow. */
export function floorHalf(d: number) { return CANAL.half - (CANAL.half - CANAL.bottomHalf) * Math.pow(d / CANAL.depth, 0.6); }

/** the trough: floor, banks and both ways out, as one strip of triangles */
export function troughMesh(): { pos: number[]; idx: number[] } {
  const xs: number[] = [], Z0 = CANAL.z - CANAL.half, Z1 = CANAL.z + CANAL.half, n = END / 2;
  for (let i = 0; i < n; i++) xs.push(CANAL_X0 + i * 2);
  for (let x = CANAL_X0 + END; x < CANAL_X1 - END; x += 20) xs.push(x);
  for (let i = n; i >= 0; i--) xs.push(CANAL_X1 - i * 2);
  const pos: number[] = [], idx: number[] = [];
  for (const x of xs) { const d = depthAt(x), bh = floorHalf(d); pos.push(x, 0, Z0, x, -d, CANAL.z - bh, x, -d, CANAL.z + bh, x, 0, Z1); }
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < 3; j++) { const a = i * 4 + j, b = a + 1, c = a + 4, d = a + 5; idx.push(a, b, c, b, d, c); }
  return { pos, idx };
}
/** its triangles without the flat ones at the very ends */
export function solidTriangles(pos: number[], idx: number[]): number[] {
  const out: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3], ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    if ((uy * vz - uz * vy) ** 2 + (uz * vx - ux * vz) ** 2 + (ux * vy - uy * vx) ** 2 > 1e-6) out.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  return out;
}
