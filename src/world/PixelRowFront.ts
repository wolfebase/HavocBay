import type { LKit } from './LandmarkKit';

/**
 * The outer sides of Pixel Row (LandmarkPieces.arcadeStrip): it stands with its back to the street x = 164, and that back was a blank, near
 * black wall 45 m long. Five coloured arcade fronts with lit windows, canopies and a neon line, and the name in pixels on the roof.
 * Pictures only, no colliders; everything goes into the shared chunk meshes (no draw call more). `?pixelrow=0` = the blank wall.
 */
export const PIXEL_FRONT = new URLSearchParams(globalThis.location?.search ?? '').get('pixelrow') !== '0';
export const BAY = PIXEL_FRONT ? [0x51397e, 0x245f78, 0x7a2f60, 0x35508a, 0x6b4a2c] : [0x1c1a26];
const NEON = [0xff3d9a, 0x3df2ff, 0xffe14d, 0x9d4dff, 0x4dff8a];
const FONT: Record<string, string[]> = {
  P: ['####', '#..#', '####', '#...', '#...'], I: ['#', '#', '#', '#', '#'], X: ['#..#', '#..#', '.##.', '#..#', '#..#'], E: ['####', '#...', '###.', '#...', '####'],
  L: ['#...', '#...', '#...', '#...', '####'], R: ['####', '#..#', '###.', '#.#.', '#..#'], O: ['####', '#..#', '#..#', '#..#', '####'], W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'], ' ': ['..', '..', '..', '..', '..'],
};

export function pixelRowFront(L: LKit) {
  if (!PIXEL_FRONT) return;
  for (const s of [-1, 1]) for (let i = 0; i < 5; i++) {
    const b = -18 + i * 9, f = s * 11.25, c = NEON[i], d = NEON[(i + 2) % 5];
    L.vis(f + s * 0.05, 0, b, 0.16, 0.5, 8.2, 0x8a84a0);
    L.vis(f + s * 0.04, 0.6, b, 0.1, 2.35, 6.6, 0x15151f, 0, { kit: 'k' }); // window frame, four game screens and a lit header in it
    for (let q = 0; q < 4; q++) L.glow(f + s * 0.1, 0.8, b - 2.4 + q * 1.6, 0.04, 1.35, 1.35, q % 2 ? c : d, 0.55);
    L.glow(f + s * 0.1, 2.35, b, 0.04, 0.42, 6.2, 0xfff0d0, 0.7);
    L.vis(f + s * 0.5, 3.15, b, 1.0, 0.14, 7.2, c, 0, { kit: 'e' });
    L.glow(f + s * 1.0, 3.1, b, 0.06, 0.2, 7.2, 0xfff4e0, 1.1);
    L.glow(f + s * 0.06, 4.55, b, 0.08, 0.12, 8.2, c, 1.9);
    for (const o of [-3.95, 3.95]) L.vis(f + s * 0.06, 0.5, b + o, 0.18, 4.05, 0.3, 0xc9c2d8, 0, { kit: 'k' });
  }
  // the name, one box per pixel, read from the street in the west (left = north = -b)
  const text = 'PIXEL ROW', px = 0.5, w = [...text].reduce((n, ch) => n + FONT[ch][0].length + 1, -1) * px;
  let at = -w / 2, n = 0;
  L.vis(-11.2, 5.5, 0, 0.12, 0.12, w + 1, 0x2a2838); L.vis(-11.2, 5.5 + 6.2 * px, 0, 0.12, 0.12, w + 1, 0x2a2838);
  for (let o = -w / 2; o <= w / 2 + 0.1; o += w / 6) L.vis(-11.1, 5.3, o, 0.1, 3.4, 0.1, 0x2a2838);
  for (const ch of text) {
    const g = FONT[ch], c = NEON[n++ % 5];
    g.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === '#') L.glow(-11.3, 5.8 + (4 - y) * px, at + (x + 0.5) * px, 0.14, px * 0.86, px * 0.86, c, 1.3); });
    at += (g[0].length + 1) * px;
  }
}
