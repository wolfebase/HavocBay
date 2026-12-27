// Worn asphalt for the road decal atlas (Roads.ts, cells `crack` and `tar`): thin, irregular, branching, dark grey, fading at the ends.
// `?cracks=0` = roads without them. Drawn once at start; costs nothing per frame.
const ON = new URLSearchParams(globalThis.location?.search ?? '').get('cracks') !== '0';
type G2 = CanvasRenderingContext2D;

/** one tapering crack inside a 256 px cell: a wandering line that thins out and fades towards both ends, with side branches */
function vein(g: G2, rnd: () => number, x: number, y: number, dir: number, len: number, w: number, a: number, both: boolean, depth = 0) {
  const step = 5, n = Math.max(3, Math.round(len / step));
  let d = dir, drift = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    drift = drift * 0.72 + (rnd() - 0.5) * 0.62; d = dir + drift * 1.5 + (rnd() - 0.5) * 0.55;
    const s = step * (0.6 + rnd() * 0.8), nx = x + Math.cos(d) * s, ny = y + Math.sin(d) * s;
    const edge = Math.min(nx, ny, 256 - nx, 256 - ny); if (edge < 4) return;
    const fade = Math.min(1, (1 - t) * 2.2, both ? t * 4 + 0.05 : 1, edge / 34);
    g.lineWidth = Math.max(0.9, w * (0.45 + 0.55 * fade) * (0.75 + rnd() * 0.5));
    g.strokeStyle = `rgba(22,22,24,${(a * fade * (0.7 + rnd() * 0.3)).toFixed(3)})`;
    g.beginPath(); g.moveTo(x, y); g.lineTo(nx, ny); g.stroke();
    x = nx; y = ny;
    if (depth < 2 && t > 0.12 && t < 0.85 && rnd() < 0.085) vein(g, rnd, x, y, d + (rnd() < 0.5 ? -1 : 1) * (0.6 + rnd() * 0.8), len * (1 - t) * (0.25 + rnd() * 0.35), w * 0.7, a * 0.85, false, depth + 1);
  }
}

const rng = (s: number) => () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

/** a cluster of fine cracks: two that cross the cell and meet, and one short loose one */
export function drawCracks(g: G2) {
  if (!ON) return;
  const r = rng(77); g.lineCap = 'round';
  vein(g, r, 34, 58, 0.62, 250, 2.6, 0.62, true);
  vein(g, r, 150, 20, 1.75, 190, 2.0, 0.5, true);
  vein(g, r, 60, 200, -0.35, 100, 1.6, 0.42, true);
}

/** one long old crack, filled with worn tar: a soft wide stain with the fine crack still showing in it */
export function drawTarSeal(g: G2) {
  if (!ON) return;
  g.lineCap = 'round';
  vein(g, rng(4211), 12, 134, 0.02, 262, 7.5, 0.16, true, 2);
  vein(g, rng(4211), 12, 134, 0.02, 262, 2.4, 0.55, true, 2);
}
