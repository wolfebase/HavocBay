/**
 * Ground keep-out rectangles (axis-aligned, world xz) registered while the city builds: drivable alley lanes + their
 * sidewalk mouths (Alleys.ts) and landmark set-piece footprints (DistrictLandmarks.ts). Street furniture, wall
 * clutter and props that would land inside one are skipped (Props.put, StreetDress via DressKit.keepOut). A 32 m
 * bucket grid keeps lookups O(1).
 */
const CELL = 32;
const rects: number[] = []; // x0, z0, x1, z1
const grid = new Map<number, number[]>();
const key = (i: number, j: number) => (i + 1000) * 4096 + (j + 1000);

export function clearKeepOut() { rects.length = 0; grid.clear(); }

export function addKeepOut(x0: number, z0: number, x1: number, z1: number) {
  const id = rects.length / 4;
  rects.push(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1));
  const g = 1.5; // buckets cover the rect grown by the largest lookup radius
  for (let i = Math.floor((Math.min(x0, x1) - g) / CELL); i <= Math.floor((Math.max(x0, x1) + g) / CELL); i++)
    for (let j = Math.floor((Math.min(z0, z1) - g) / CELL); j <= Math.floor((Math.max(z0, z1) + g) / CELL); j++) {
      const k = key(i, j); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(id);
    }
}

/** True when the point (grown by r) touches a keep-out rectangle. */
export function keepOut(x: number, z: number, r = 0): boolean {
  if (!rects.length) return false;
  const a = grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!a) return false;
  for (const id of a) {
    const o = id * 4;
    if (x > rects[o] - r && x < rects[o + 2] + r && z > rects[o + 1] - r && z < rects[o + 3] + r) return true;
  }
  return false;
}
