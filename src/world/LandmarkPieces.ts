import { BAY, pixelRowFront } from './PixelRowFront';
import type { LKit } from './LandmarkKit';

/**
 * ORIGINAL landmark set-pieces (geometry + colliders through LKit; frame origin = site centre on the ground, local
 * +b = the side the piece faces). City pieces: Crown Plaza statue court, Crown Heights transit hub, Midline Market,
 * Midline Bandstand, Pixel Row arcade strip, Starfall Court, crane yard gantry, Old Ironworks stack, Palm Flats
 * ballpark, Palm Flats water tower, Sunset Overlook, Seashell Bandshell. Sandpiper pieces: village green, bluff lookout.
 */
type R = () => number;
const GRANITE = 0x7a7670, BRONZE = 0x6a5636, PATINA = 0x4f7a6a, STEEL = 0x3a3d42, WHITE = 0xf0ece2, WOOD = 0x8a6a48, DARK = 0x1a1b20;

/** Crown Plaza: bronze "Rising Gull" on a stepped plinth north of the fountain, 4 flags, 4 lanterns, granite ring. */
export function crownPlaza(L: LKit) {
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; L.vis(Math.sin(a) * 8.1, 0, Math.cos(a) * 8.1, 6.8, 0.05, 1.2, 0x8a8680, a); }
  L.at(L.ox, L.oy, L.oz - 15, 0);
  L.box(0, 0, 0, 3.8, 0.5, 3.8, GRANITE); L.box(0, 0.5, 0, 2.6, 2.2, 2.6, 0x5a5650); L.box(0, 2.7, 0, 3.0, 0.25, 3.0, GRANITE);
  L.vis(0, 1.2, 1.31, 1.6, 0.5, 0.02, 0xb89a60, 0, { kit: 'k' }); // plaque
  // the gull: rising torso, swept wings, head - bronze with patina
  L.vis(0, 2.95, 0, 0.8, 2.2, 0.7, BRONZE, 0, { pitch: -0.25 });
  for (const s of [-1, 1]) {
    L.vis(s * 1.5, 4.4, -0.1, 2.9, 0.14, 1.0, PATINA, 0, { roll: s * 0.55 });
    L.vis(s * 3.0, 5.6, -0.2, 1.6, 0.1, 0.7, BRONZE, 0, { roll: s * 0.95 });
  }
  L.vis(0, 5.0, 0.35, 0.42, 0.5, 0.75, BRONZE, 0, { pitch: 0.3 });
  L.vis(0, 5.12, 0.85, 0.12, 0.1, 0.4, 0xb89a60);
  for (const [a, b, c] of [[-5.5, -1.5, 0x1f2d4a], [-4.2, 1.2, 0xd8b020], [4.2, 1.2, 0x2a8a8a], [5.5, -1.5, 0xa02424]] as const) {
    L.cyl(a, 0, b, 0.08, 10, 0xd8d8d0, 6);
    L.vis(a + 0.95, 8.6, b, 1.8, 1.1, 0.03, c, 0, { kit: 'k' });
  }
  L.at(L.ox, L.oy, L.oz + 15, 0);
  for (const [a, b] of [[7.8, 7.8], [-7.8, 7.8], [7.8, -7.8], [-7.8, -7.8]]) lantern(L, a, b);
}

function lantern(L: LKit, a: number, b: number) {
  L.box(a, 0, b, 0.5, 0.5, 0.5, 0x2a2c2e); L.cyl(a, 0.5, b, 0.09, 3.6, 0x2a2c2e, 6);
  L.vis(a, 4.1, b, 0.42, 0.06, 0.42, 0x2a2c2e); L.glow(a, 4.16, b, 0.32, 0.5, 0.32, 0xffe0a8, 1.2); L.vis(a, 4.66, b, 0.48, 0.08, 0.48, 0x2a2c2e);
}

/** Crown Heights Transit Hub: 44 m canopy on columns, two platforms, boards, ticket machines, 16 m pylon. */
export function transitHub(L: LKit) {
  const W = 44, D = 13;
  L.vis(0, 6.4, 0, W, 0.35, D, 0xd8dde2, 0, { kit: 'e' });
  L.glow(0, 6.38, 0, W - 2, 0.04, 3, 0xbfe8f0, 0.25, 0, 'k');
  for (const s of [-1, 1]) L.vis(0, 6.15, s * (D / 2), W + 0.3, 0.7, 0.25, 0x2a5a8a, 0, { kit: 'e' });
  for (let x = -20; x <= 20; x += 8) for (const s of [-1, 1]) { L.cyl(x, 0, s * 4.6, 0.28, 6.4, STEEL, 10); L.vis(x, 5.6, s * 4.6, 0.3, 0.8, 3.2, STEEL, 0, { pitch: 0 }); }
  for (const s of [-1, 1]) {
    L.box(0, 0, s * 2.6, 40, 0.22, 3.4, 0x9a968c);
    L.vis(0, 0.22, s * 2.6 + s * 1.62, 40, 0.01, 0.16, 0xe0c020, 0, { kit: 'k' }); // tactile edge
    for (let x = -15; x <= 15; x += 10) { L.box(x, 0.22, s * 3.3, 2.0, 0.45, 0.5, 0x3a3d42); L.vis(x, 0.67, s * 3.45, 2.0, 0.5, 0.06, 0x3a3d42, 0, { kit: 'k' }); }
    for (const x of [-10, 10]) { L.vis(x, 4.6, s * 2.6, 3.2, 0.8, 0.14, DARK, 0, { kit: 'k' }); L.glow(x, 4.68, s * 2.6 + s * 0.08, 3.0, 0.62, 0.02, 0xffb040, 0.9); L.vis(x, 5.4, s * 2.6, 0.06, 1.0, 0.06, STEEL, 0, { kit: 'k' }); }
  }
  for (const x of [-18, -16.6]) { L.box(x, 0, 0, 0.8, 1.7, 0.6, 0x2a5a8a); L.glow(x, 1.0, 0.31, 0.5, 0.4, 0.02, 0x9ad8ff, 0.8); }
  // pylon with lit ring + clock
  L.box(26, 0, 0, 2.2, 15, 2.2, 0x2a2c30, 0, { kit: 'f' });
  for (const [dx, dz, dy] of [[0, 1.12, 0], [0, -1.12, Math.PI], [1.12, 0, Math.PI / 2], [-1.12, 0, -Math.PI / 2]] as const) {
    L.glow(26 + dx, 12.2, dz, 1.8, 2.2, 0.04, 0x2ad8c8, 1.4, dy, 'f');
    L.vis(26 + dx * 1.01, 9.4, dz * 1.01, 1.3, 1.3, 0.04, 0xf0f0ea, dy, { kit: 'k' });
  }
  L.vis(26, 15, 0, 2.6, 0.4, 2.6, 0x2ad8c8, 0, { kit: 'f', glow: 0.6 });
}

/** Midline Market: two rows of 7 stalls with striped canopies, produce, string lights, lit entrance arches. */
export function market(L: LKit, R: R) {
  const STRIPE = [0xb02828, 0x1f6a5a, 0x2a4a8a, 0xd8a030, 0x6a2a6a, 0xe06a2a];
  const PRODUCE = [0xd83020, 0xf0a020, 0x60a030, 0x8a3a8a, 0xf0e050, 0x3a7a2a];
  for (const s of [-1, 1]) for (let i = 0; i < 7; i++) {
    const x = -18 + i * 6, z = s * 6.2, col = STRIPE[Math.floor(R() * STRIPE.length)];
    L.box(x, 0, z, 3.6, 0.95, 1.1, 0x9a7a50);
    L.vis(x, 0.95, z, 3.7, 0.05, 1.2, 0x6a5238, 0, { kit: 'k' });
    for (const [a, b] of [[-1.75, -0.5], [1.75, -0.5], [-1.75, 1.4], [1.75, 1.4]]) L.cyl(x + a, 0, z + s * b, 0.05, 2.7, 0x3a3d42, 4);
    for (let q = 0; q < 4; q++) L.vis(x - 1.5 + q, 2.55, z + s * 0.5, 1.0, 0.06, 2.6, q % 2 ? 0xf0ece2 : col, 0, { pitch: s * 0.22 });
    for (let q = 0; q < 4; q++) L.lump(x - 1.2 + q * 0.8, 1.0, z + s * 0.1, 0.34, 0.16, 0.3, PRODUCE[Math.floor(R() * PRODUCE.length)]);
    L.vis(x + 1.1, 0, z - s * 1.2, 0.6, 0.45, 0.45, 0x8a6a42, 0, { kit: 'k' });
  }
  for (let x = -21; x < 21; x += 1.5) { L.vis(x + 0.75, 3.4 + (Math.abs(((x + 21) / 1.5) % 2 - 1)) * 0.2, 0, 1.5, 0.02, 0.02, 0x222222, 0, { kit: 'k' }); L.glow(x, 3.3, 0, 0.1, 0.12, 0.1, 0xffd890, 2); }
  for (const s of [-1, 1]) {
    L.box(s * 24, 0, -5.5, 0.7, 4.8, 0.7, 0x7a3a2a); L.box(s * 24, 0, 5.5, 0.7, 4.8, 0.7, 0x7a3a2a);
    L.vis(s * 24, 4.8, 0, 0.6, 0.9, 12.2, 0x5a2a20, 0, { kit: 'e' });
    L.glow(s * 24 + s * 0.31, 4.95, 0, 0.02, 0.6, 9, 0xffc060, 1.3);
  }
}

/** Midline Bandstand: octagonal raised deck, 8 posts, rails, tiered green roof with finial. */
export function bandstand(L: LKit) {
  L.cyl(0, 0, 0, 5, 0.9, 0xd8d0c0, 8); L.cyl(0, 0.88, 0, 5.15, 0.08, 0x8a8680, 8, { s: false });
  for (let i = 0; i < 2; i++) L.box(0, 0, 5.3 + i * 0.6, 2.4, 0.6 - i * 0.3, 0.6, 0xb8b0a0);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8, x = Math.sin(a) * 4.6, z = Math.cos(a) * 4.6;
    L.cyl(x, 0.9, z, 0.12, 3.2, WHITE, 6);
    const a2 = a + Math.PI / 8, mx = Math.sin(a2) * 4.25, mz = Math.cos(a2) * 4.25;
    if (i !== 7) { L.vis(mx, 0.9, mz, 3.4, 0.08, 0.08, WHITE, a2 + Math.PI / 2); L.vis(mx, 1.8, mz, 3.4, 0.1, 0.1, WHITE, a2 + Math.PI / 2); L.colL(mx, 1.4, mz, 1.7, 0.5, 0.06, a2 + Math.PI / 2); }
  }
  L.cone(0, 4.1, 0, 5.6, 0.7, 2.4, 5, 0x3a6a4a, 8, 'e');
  L.cyl(0, 4.05, 0, 5.7, 0.12, WHITE, 8, { s: false, kit: 'e' });
  L.cyl(0, 6.5, 0, 0.08, 1.0, 0xb89a60, 6, { s: false, kit: 'e' }); L.lump(0, 7.4, 0, 0.22, 0.22, 0.22, 0xb89a60, 'e');
  L.colL(0, 4.7, 0, 4.4, 0.6, 4.4);
}

/** Pixel Row: arcade pavilions both sides of a 9 m lane, neon arches, giant joystick. Lane runs along b. */
export function arcadeStrip(L: LKit, R: R) {
  const NEON = [0xff3d9a, 0x3df2ff, 0xffe14d, 0x9d4dff, 0x4dff8a, 0xff8a1f];
  for (const s of [-1, 1]) for (let i = 0; i < 5; i++) {
    const b = -18 + i * 9, c = NEON[Math.floor(R() * NEON.length)], fa = s * 4.5;
    L.box(s * 8, 0, b, 6.5, 5.2, 8.2, BAY[i % BAY.length]);
    L.glow(fa, 4.3, b, 0.08, 0.7, 8.0, c, 1.6);
    L.vis(fa, 0, b, 0.06, 3.4, 5.4, 0x0a0a10, 0, { kit: 'k' });
    for (let q = -2; q <= 2; q++) L.glow(fa - s * 0.04, 1.3, b + q * 1.0, 0.04, 0.6, 0.7, NEON[(i + q + 6) % NEON.length], 0.9);
    L.vis(s * 8, 5.2, b, 6.8, 0.3, 8.4, 0x2a2838, 0, { kit: 'e' });
  }
  for (let b = -22; b <= 22; b += 11) {
    const c = NEON[Math.floor(R() * NEON.length)];
    for (const s of [-1, 1]) L.cyl(s * 3.9, 0, b, 0.14, 6.2, 0x2a2838, 6);
    L.vis(0, 6.2, b, 8.2, 0.3, 0.3, 0x2a2838, 0, { kit: 'e' });
    L.glow(0, 6.0, b, 7.6, 0.1, 0.1, c, 2.0); L.glow(0, 6.55, b, 7.6, 0.1, 0.1, c, 2.0);
  }
  pixelRowFront(L);
  L.box(0, 0, 24, 2.6, 0.9, 2.6, 0x101014); L.cyl(0, 0.9, 24, 0.22, 2.6, 0x2a2a30, 8); L.lump(0, 3.2, 24, 0.75, 0.7, 0.75, 0xd02a2a, 'e');
  for (const [a, c] of [[-0.8, 0xffe14d], [0.8, 0x3df2ff]] as const) L.cyl(a, 0.9, 23.2, 0.22, 0.12, c, 10, { glow: 1, s: false });
}

/** Starfall Court: ringed basin, central pillar with a lit 8-point star, two giant dice, lit bollard ring. */
export function starfall(L: LKit) {
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; L.box(Math.sin(a) * 6, 0, Math.cos(a) * 6, 2.45, 0.6, 0.5, 0x2a2838, a); }
  L.cyl(0, 0, 0, 5.8, 0.42, 0x0e3a4a, 16, { s: false, kit: 'k', glow: 0.25 });
  L.cyl(0, 0, 0, 0.7, 6.2, 0x2a2838, 10);
  for (const dy of [0, Math.PI / 2]) for (let i = 0; i < 4; i++) L.box(0, 6.9, 0, i % 2 ? 1.7 : 3.4, 0.22, 0.22, 0xffd860, dy, { s: false, glow: 1.8, roll: (i * Math.PI) / 4, kit: 'e' });
  for (const s of [-1, 1]) {
    L.box(s * 9.5, 0, -8, 2.2, 2.2, 2.2, 0xf0ece2, s * 0.4);
    for (const [y, a] of [[0.7, -0.5], [1.1, 0], [1.5, 0.5]]) L.vis(s * 9.5 + a * 0.6, y, -8 + 1.11, 0.3, 0.3, 0.04, 0xd02a2a, s * 0.4, { kit: 'k' });
  }
  for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; L.cyl(Math.sin(a) * 10.5, 0, Math.cos(a) * 10.5, 0.16, 0.9, 0x2a2838, 6); L.glow(Math.sin(a) * 10.5, 0.9, Math.cos(a) * 10.5, 0.24, 0.12, 0.24, 0xff3d9a, 1.4); }
}

/** Container gantry crane parked across a yard: legs at a = +-25, b = 0 / 9 (b = across the free strip). */
export function craneYard(L: LKit) {
  const Y = 0xd8a020, RED = 0xb03020;
  for (const a of [-25, 25]) for (const b of [0, 9]) L.box(a, 0, b, 1.2, 20, 1.2, Y, 0, { kit: 'f' });
  for (const a of [-25, 25]) { L.box(a, 0, 4.5, 1.6, 1.6, 11, RED); L.vis(a, 10, 4.5, 0.5, 0.5, 9, Y, 0, { kit: 'e' }); }
  for (const b of [0.2, 8.8]) L.box(0, 20, b, 53, 1.8, 1.4, Y, 0, { kit: 'f' });
  for (let a = -24; a <= 24; a += 8) L.vis(a, 20.6, 4.5, 0.4, 0.4, 8.4, Y, 0, { kit: 'e' });
  L.box(-18, 21.8, 4.5, 6, 3, 9, 0xe8e4dc, 0, { kit: 'f' });
  L.box(-4, 21.8, 4.5, 4, 1.4, 9.4, RED, 0, { kit: 'e' });
  for (const b of [2.5, 6.5]) L.vis(-4, 12.4, b, 0.06, 9.4, 0.06, 0x111111, 0, { kit: 'k' });
  L.box(-4, 11.6, 4.5, 2.6, 0.8, 12.4, Y, Math.PI / 2, { kit: 'e' });
  L.box(-4, 8.9, 4.5, 2.44, 2.6, 12.2, 0x1e5a9a, Math.PI / 2, { kit: 'e' });
  for (let y = 1; y < 19; y += 0.5) L.vis(25.75, y, 0, 0.5, 0.04, 0.04, 0x222222, 0, { kit: 'k' });
  for (const a of [-25, 25]) L.vis(a, 0, -14.5, 0.25, 0.15, 50, 0x55585c, 0, { kit: 'k' }); // rails along the yard, inside the fence
}

/** Old Ironworks: brick pump house with gable roof, 30 m banded stack, water tank on legs, pipe run. */
export function ironworks(L: LKit) {
  const BRICK = 0x8a4a32;
  L.box(0, 0, 0, 9, 6.5, 6.5, BRICK);
  for (const s of [-1, 1]) L.vis(0, 7.3, s * 1.7, 9.4, 0.25, 3.9, 0x4a4f55, 0, { pitch: s * 0.5, kit: 'e' });
  L.vis(0, 6.5, 0, 9, 1.6, 0.3, BRICK, 0, { kit: 'e' });
  for (let i = -1; i <= 1; i++) L.vis(i * 2.8, 2.2, 3.27, 1.4, 2.6, 0.04, 0x2a3a3a, 0, { kit: 'k' });
  L.vis(0, 0, 3.27, 2.4, 3.4, 0.05, 0x3a2a20, 0, { kit: 'k' });
  L.cyl(7.5, 0, 0, 1.6, 30, 0x7a3a28, 14, { kit: 'f' });
  for (const y of [8, 18, 27]) L.cyl(7.5, y, 0, 1.68, 0.7, 0x2a2420, 14, { kit: 'f', s: false });
  L.cyl(7.5, 29.6, 0, 1.75, 0.6, 0x2a2420, 14, { kit: 'f', s: false });
  for (const [a, b] of [[-8.5, -1.5], [-5.5, -1.5], [-8.5, 1.5], [-5.5, 1.5]]) L.cyl(a, 0, b, 0.14, 7, STEEL, 6);
  L.cyl(-7, 7, 0, 2.3, 3.2, 0x5a6a6a, 14, { kit: 'e' }); L.cone(-7, 10.2, 0, 2.4, 0.4, 0.9, 3, 0x4a5858, 14);
  L.vis(-3.4, 5.5, 0, 3.5, 0.4, 0.4, 0x5a5f66, 0, { kit: 'e' });
}

/** Palm Flats ballpark: dirt diamond + grass infield, bases, mound, backstop, two dugouts, bleachers. */
export function ballpark(L: LKit) {
  const ox = L.ox, oz = L.oz, oy = L.oy, y0 = L.yaw;
  const frame = (a: number, b: number, dy: number) => { L.at(ox, oy, oz, y0); const [x, z] = L.P(a, b); L.at(x, oy, z, y0 + dy); };
  // home plate at site-local (-19, 19); first-base line runs east (z = +19), third-base line north (x = -19).
  // Diamond frame: +b points from home back to the backstop corner, -b out over second base.
  frame(-19, 19, -Math.PI / 4);
  L.vis(0, 0, -14, 22, 0.02, 22, 0xb07a4a, Math.PI / 4, { kit: 'k' });
  L.vis(0, 0.012, -14, 15, 0.02, 15, 0x5a8a3a, Math.PI / 4, { kit: 'k' });
  for (const [a, b] of [[0, -0.6], [10.6, -14], [0, -28.2], [-10.6, -14]]) L.vis(a, 0.03, b, 0.5, 0.06, 0.5, 0xf4f4f0, Math.PI / 4, { kit: 'k' });
  L.cyl(0, 0, -14, 2.2, 0.18, 0xb07a4a, 12, { s: false, kit: 'k' });
  // backstop: posts on an arc behind home, wire rails between them (one thin collider per bay)
  const post = (t: number): [number, number] => [Math.sin(t) * 6, Math.cos(t) * 6];
  for (let i = -2; i <= 2; i++) {
    const [a, b] = post((i * Math.PI) / 6);
    L.cyl(a, 0, b, 0.08, 4.2, STEEL, 6, { s: false });
    if (i === 2) continue;
    const [a2, b2] = post(((i + 1) * Math.PI) / 6), ma = (a + a2) / 2, mb = (b + b2) / 2, len = Math.hypot(a2 - a, b2 - b), dy = Math.atan2(b2 - b, a2 - a);
    for (const y of [0.3, 1.3, 2.3, 3.3, 4.15]) L.vis(ma, y, mb, len, 0.04, 0.04, 0x5a5f66, -dy, { kit: 'k' });
    L.colL(ma, 2.1, mb, len / 2, 2.1, 0.06, -dy);
  }
  // chalk foul lines (site frame)
  frame(0, 0, 0);
  L.vis(3, 0.03, 19, 44, 0.01, 0.12, 0xf4f4f0, 0, { kit: 'k' });
  L.vis(-19, 0.03, -3, 0.12, 0.01, 44, 0xf4f4f0, 0, { kit: 'k' });
  // dugouts beside the lines (open toward the field), bleachers behind the first-base line
  for (const [a, b, dy] of [[-8.5, 23, 0], [-23, 8.5, -Math.PI / 2]] as const) {
    frame(a, b, dy);
    L.box(0, 0, 1.1, 7, 2.3, 0.25, 0xc8b8a0); L.vis(0, 2.3, 0, 7.4, 0.2, 2.6, 0x2a5a8a, 0, { kit: 'e' }); L.colL(0, 2.4, 0, 3.7, 0.1, 1.3);
    for (const e of [-1, 1]) L.box(e * 3.5, 0, 0, 0.25, 2.3, 2.2, 0xc8b8a0);
    L.box(0, 0, 0.5, 5.5, 0.45, 0.5, WOOD);
  }
  frame(3.5, 21.6, 0);
  for (let i = 0; i < 4; i++) L.box(0, 0, i * 0.8, 9, 0.3 * (i + 1), 0.8, i % 2 ? 0x9aa0a6 : 0x8a9096);
  frame(0, 0, 0);
}

/** Scoreboard for the ballpark at the deep corner (frame-relative). */
export function scoreboard(L: LKit) {
  for (const s of [-1, 1]) L.cyl(s * 2.6, 0, 0, 0.14, 6.5, STEEL, 6);
  L.box(0, 4.0, 0, 6.4, 3.0, 0.35, 0x1f3a2a, 0, { kit: 'e' });
  for (let i = 0; i < 9; i++) L.glow(-2.8 + i * 0.7, 5.6, 0.19, 0.4, 0.5, 0.02, 0xffd060, 0.9);
  for (let i = 0; i < 4; i++) L.glow(-2 + i * 1.3, 4.5, 0.19, 0.8, 0.7, 0.02, 0xff6040, 1.1);
}

/** Palm Flats water tower: 4 legs, X braces, catwalk, banded pastel tank, tiered roof + finial, pump hut. */
export function waterTower(L: LKit) {
  const T = 18;
  for (const [a, b] of [[-3.4, -3.4], [3.4, -3.4], [-3.4, 3.4], [3.4, 3.4]]) L.box(a, 0, b, 0.5, T, 0.5, 0x9aa0a6, 0, { kit: 'f' });
  for (const y of [5, 11.5]) for (const [a, b, dy] of [[0, -3.4, 0], [0, 3.4, 0], [-3.4, 0, Math.PI / 2], [3.4, 0, Math.PI / 2]] as const) {
    L.vis(a, y, b, 9.6, 0.12, 0.12, 0x8a9096, dy, { roll: 0.62, kit: 'e' }); L.vis(a, y, b, 9.6, 0.12, 0.12, 0x8a9096, dy, { roll: -0.62, kit: 'e' });
  }
  L.cyl(0, T, 0, 5.3, 0.15, 0x5a5f66, 16, { kit: 'e' });
  L.cyl(0, T + 0.15, 0, 4.6, 6, 0xbfe6e2, 16, { kit: 'f' });
  L.cyl(0, T + 3.6, 0, 4.66, 0.8, 0xf07858, 16, { kit: 'f', s: false });
  L.cone(0, T + 6.15, 0, 4.8, 0.5, 2.4, 4, 0xe8e4dc, 16, 'f');
  L.cyl(0, T + 8.5, 0, 0.06, 1.4, 0x3a3d42, 4, { s: false, kit: 'f' });
  for (let y = 0.6; y < T; y += 0.45) L.vis(3.9, y, 3.4, 0.5, 0.04, 0.04, 0x3a3d42, Math.PI / 4, { kit: 'k' });
  L.box(-6.5, 0, 2, 3, 2.6, 2.4, 0xe8dcc8); L.vis(-6.5, 2.6, 2, 3.4, 0.2, 2.8, 0x6a5a48, 0, { kit: 'e' });
}

/** Sunset Overlook: 16 x 7 timber deck 1.5 m up, stairs, rails, 3 coin telescopes, shade sail. Faces +b (the sea). */
export function overlook(L: LKit) {
  const H = 1.5;
  L.box(0, 0, 0, 16, H, 7, 0x9a7a58);
  for (let a = -7.5; a <= 7.5; a += 2.5) for (const b of [-3.2, 3.2]) L.vis(a, 0, b, 0.3, H, 0.3, 0x6a5238, 0, { kit: 'k' });
  for (let i = 0; i < 5; i++) L.box(0, 0, -3.5 - 0.35 - i * 0.7, 3, H - (i + 1) * 0.3, 0.7, 0x8a6a48);
  for (const [a, b, w, d] of [[0, 3.45, 16, 0.1], [-7.95, 0, 0.1, 7], [7.95, 0, 0.1, 7], [-5.25, -3.45, 5.5, 0.1], [5.25, -3.45, 5.5, 0.1]]) {
    L.vis(a, H, b, w, 1.0, d, 0x6a5238, 0, { kit: 'e' }); L.colL(a, H + 0.55, b, w / 2 + 0.05, 0.55, d / 2 + 0.05);
    L.vis(a, H + 1.0, b, w + 0.1, 0.08, d + 0.1, 0x8a6a48, 0, { kit: 'k' });
  }
  for (const a of [-4.5, 0, 4.5]) {
    L.cyl(a, H, 2.6, 0.12, 1.1, 0x3a5a6a, 6);
    L.vis(a, H + 1.15, 2.6, 0.3, 0.3, 0.9, 0x2a7a8a, 0, { pitch: -0.25, kit: 'k' });
    L.vis(a, H + 1.25, 3.05, 0.18, 0.18, 0.2, 0x1a1b1d, 0, { kit: 'k' });
  }
  for (const [a, b] of [[-7.5, -3], [7.5, 3]]) L.cyl(a, H, b, 0.1, 4.2, 0xd8d8d0, 6);
  L.vis(0, H + 3.6, 0, 15, 0.04, 6, 0xf0ece2, 0, { roll: 0.08, kit: 'e' });
  L.box(-5, H, -1.5, 2.2, 0.45, 0.5, WOOD); L.box(5, H, -1.5, 2.2, 0.45, 0.5, WOOD);
}

/** Seashell Bandshell: stage 1 m up with steps, five ribbed arches (quarter shell), lawn benches, 2 light towers. */
export function bandshell(L: LKit) {
  L.box(0, 0, 0, 14, 1.0, 7, 0xd8d0c0);
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) L.box(s * 4.5, 0, 3.8 + i * 0.6, 2.4, 0.75 - i * 0.3, 0.6, 0xb8b0a0);
  // ribbed shell: arches grow toward the audience (+b), feet on the stage deck
  for (let k = 0; k < 5; k++) {
    const r = 4.4 + k * 0.65, b = -3.0 + k * 1.3, n = 9;
    for (let j = 0; j < n; j++) {
      const a = (Math.PI * (j + 0.5)) / n, seg = (Math.PI * r) / n + 0.08;
      L.box(Math.cos(a) * r, 1.0 + Math.sin(a) * r - 0.15, b, seg, 0.3, 1.6, k % 2 ? 0xf0e8d8 : 0xf0c8b0, 0, { roll: a + Math.PI / 2, kit: 'e' });
    }
  }
  L.box(0, 1.0, -3.45, 9.0, 4.6, 0.2, 0xe8dcc8, 0, { kit: 'e' });
  for (let row = 0; row < 5; row++) for (const a of [-6, 0, 6]) L.box(a, 0, 9 + row * 2.2, 4.4, 0.42, 0.5, WOOD);
  for (const s of [-1, 1]) { L.cyl(s * 11, 0, 7, 0.18, 8, STEEL, 6); L.vis(s * 11, 8, 7, 1.6, 0.6, 0.4, 0x2a2c2e, 0, { kit: 'e' }); L.glow(s * 11, 8.05, 7.22, 1.4, 0.45, 0.02, 0xfff0d0, 1.5); }
}

/** Sandpiper Village Green: gazebo, stone well, flower beds, notice board (frame origin on the terrain). */
export function villageGreen(L: LKit) {
  L.cyl(0, -0.4, 0, 3.6, 0.7, 0xd8d0c0, 8);
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; L.cyl(Math.sin(a) * 3.3, 0.3, Math.cos(a) * 3.3, 0.1, 2.6, WHITE, 6); }
  L.cone(0, 2.9, 0, 4.0, 0.5, 1.8, 4, 0x8a3a2a, 8, 'e'); L.colL(0, 3.6, 0, 3.2, 0.7, 3.2);
  L.cyl(7, -0.4, 2, 0.85, 1.3, 0x8a8680, 10); L.cyl(7, 0.9, 2, 0.7, 0.05, 0x1a2a3a, 10, { s: false, kit: 'k' });
  for (const s of [-1, 1]) L.cyl(7 + s * 0.75, 0.9, 2, 0.06, 1.4, WOOD, 4, { s: false });
  L.vis(7, 2.3, 2, 1.9, 0.12, 1.3, 0x6a3a2a, 0, { kit: 'e' });
  for (const [a, b] of [[-6, 4], [-6.5, -3], [4, -6]]) for (let q = 0; q < 4; q++) L.lump(a + q * 0.6, -0.1, b, 0.35, 0.3, 0.35, [0xd85a8a, 0xf0d050, 0x8a5ad8, 0xf07040][q]);
  L.cyl(-3, -0.3, 6, 0.08, 2.2, WOOD, 4); L.cyl(-1.4, -0.3, 6, 0.08, 2.2, WOOD, 4); L.vis(-2.2, 1.0, 6, 1.8, 1.0, 0.08, 0x6a5238, 0, { kit: 'k' });
}

/** Sandpiper Bluff Lookout: stone platform with low wall, two telescopes, bench. Faces +b. */
export function bluffLookout(L: LKit) {
  L.box(0, -0.8, 0, 8, 1.2, 6, 0x9a948a);
  for (const [a, b, w, d] of [[0, 2.85, 8, 0.3], [-3.85, 0, 0.3, 6], [3.85, 0, 0.3, 6]]) L.box(a, 0.4, b, w, 0.75, d, 0x8a8478);
  for (const a of [-1.6, 1.6]) { L.cyl(a, 0.4, 2.1, 0.12, 1.1, 0x3a5a6a, 6); L.vis(a, 1.55, 2.1, 0.3, 0.3, 0.9, 0x2a7a8a, 0, { pitch: -0.2, kit: 'k' }); }
  L.box(0, 0.4, -1.8, 2.4, 0.45, 0.5, WOOD);
}
