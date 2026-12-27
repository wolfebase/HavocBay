/**
 * Shortest way over the town grid for vehicles that must arrive in a given driving direction (buses: the stop is on the right-hand side)
 * and cannot turn round in the street. States are (crossing, heading); one backward search, only when a line vehicle nears a crossing.
 */
const P = 82, H = 6, N = 2 * H + 1; // crossings at multiples of 82 m, -492..492
const DX = [1, 0, -1, 0], DZ = [0, 1, 0, -1];
const dist = new Int16Array(N * N * 4), queue = new Int16Array(N * N * 4);

/** Fills the blocks left from every (crossing, heading) to passing (gx, gz) on `axis` in direction `dir`. */
export function gridSearch(gx: number, gz: number, axis: 'x' | 'z', dir: 1 | -1) {
  const end = (a: number) => (dir > 0 ? Math.ceil(a / P - 1e-3) : Math.floor(a / P + 1e-3));
  const cl = (i: number) => Math.max(0, Math.min(N - 1, i + H));
  const ix = cl(axis === 'x' ? end(gx) : Math.round(gx / P)), iz = cl(axis === 'z' ? end(gz) : Math.round(gz / P));
  dist.fill(-1);
  let head = 0, tail = 0;
  const s0 = (iz * N + ix) * 4 + (axis === 'x' ? (dir > 0 ? 0 : 2) : dir > 0 ? 1 : 3);
  dist[s0] = 0; queue[tail++] = s0;
  while (head < tail) {
    const s = queue[head++], h = s & 3, c = s >> 2, x = (c % N) - DX[h], z = Math.floor(c / N) - DZ[h];
    if (x < 0 || z < 0 || x >= N || z >= N) continue;
    for (let k = 0; k < 4; k++) {
      if (k === (h + 2) % 4) continue; // no turning round
      const q = (z * N + x) * 4 + k;
      if (dist[q] < 0) { dist[q] = dist[s] + 1; queue[tail++] = q; }
    }
  }
}

/** Blocks left after driving to the crossing at (x, z) on `axis` in direction `dir` (call gridSearch first). */
export function gridCost(x: number, z: number, axis: 'x' | 'z', dir: number): number {
  const ix = Math.round(x / P) + H, iz = Math.round(z / P) + H;
  if (ix < 0 || iz < 0 || ix >= N || iz >= N) return Infinity;
  const d = dist[(iz * N + ix) * 4 + (axis === 'x' ? (dir > 0 ? 0 : 2) : dir > 0 ? 1 : 3)];
  return d < 0 ? Infinity : d;
}
