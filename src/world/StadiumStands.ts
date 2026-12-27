import * as THREE from 'three';

/**
 * The stands of Tidewater Stadium as vertex-coloured parts for the merged stadium kit; x, z relative to the centre spot.
 * Concrete steps, 3,400 seats that spell HAVOC BAY (main stand, south) and GO TIDE! (north), stairways, front rails, boards on the
 * touchline, a cantilever roof with flags over the main stand. The fans of StadiumSeats.ts stand on the steps and sit on the seat
 * pads (front edge of the step behind them), so step height, depth and the aisles at x -17, 0, 17 must stay as they are.
 * The ground floor under the stands is open: the kiosks are there.
 */
const L = 30, W = 20, HALF = L + 4, AISLES = [-17, 0, 17];
const RED = 0xc62f36, BLUE = 0x2450c4, WHITE = 0xf2f1ea, GOLD = 0xf0b92e, CONCRETE = [0x8f9296, 0x989ba0], STEEL = 0xc9d0d6, DARK = 0x3b434d;
/** ground supports of the roof (x, z), for colliders */
export const ROOF_POSTS: [number, number][] = [-33.5, -22.3, -11.2, 0, 11.2, 22.3, 33.5].map((x) => [x, 41.2]);

const FONT: Record<string, string[]> = {
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'], A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'], O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'], B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'], G: ['01111', '10000', '10000', '10011', '10001', '10001', '01111'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'], I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'], E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'], ' ': ['0', '0', '0', '0', '0', '0', '0'],
};
/** colour of a letter seat, 0 = no letter: eight letters 8.5 m apart, so that no aisle cuts one; one row = one line, two seats = one column */
function letter(text: string, gold: number, u: number, row: number, top: number): number {
  const line = top - row; if (line < 0 || line > 6) return 0;
  const k = Math.floor((u + 34) / 8.5), col = Math.floor((u + 34 - k * 8.5 - 1.25) / 1.2);
  return k >= 0 && k < 8 && col >= 0 && col < 5 && FONT[text[k]][line][col] === '1' ? (k >= gold ? GOLD : WHITE) : 0;
}

export function standParts(): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [], c = new THREE.Color();
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0) => {
    const i = new THREE.BoxGeometry(w, h, d); if (rx) i.rotateX(rx); if (ry) i.rotateY(ry);
    const g = i.toNonIndexed(); g.deleteAttribute('uv'); g.translate(x, y, z); c.setHex(hex);
    const a = new Float32Array(g.attributes.position.count * 3); for (let k = 0; k < a.length; k += 3) { a[k] = c.r; a[k + 1] = c.g; a[k + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3)); out.push(g);
  };
  const pos: number[] = [], nor: number[] = [], col: number[] = [];
  const quad = (a: number[], b: number[], d: number[], e: number[], n: number[]) => { for (const v of [a, b, d, a, d, e]) { pos.push(...v); nor.push(...n); col.push(c.r, c.g, c.b); } };

  for (const s of [1, -1]) { // south, north
    const rows = s > 0 ? 20 : 14;
    for (let r = 0; r < rows; r++) {
      const y = 0.7 + r * 0.55, z = s * (W + 3 + r * 0.85);
      box(HALF * 2, 0.5, 1.1, 0, y - 0.25, z, CONCRETE[r % 2]);
      if (r < rows - 1) for (const a of AISLES) { box(1.24, 0.27, 0.42, a, y + 0.135, z + s * 0.09, 0xb4b7ba); box(1.24, 0.03, 0.07, a, y + 0.275, z - s * 0.09, GOLD); }
      if (!r) continue;
      for (const [x0, n] of [[0.7, 26], [17.7, 27]]) for (const m of [1, -1]) for (let i = 0; i < n; i++) {
        const x = m * (x0 + 0.3 + i * 0.6), v = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
        if (s < 0 && r > 11 && Math.abs(x) < 6.6) continue; // the scoreboard
        // u runs from left to right as seen from the pitch
        c.setHex((s > 0 ? letter('HAVOCBAY', 5, -x, r, 17) : letter('GO TIDE!', 8, x, r, 11)) || (x < 0 ? RED : BLUE)).multiplyScalar(0.86 + v * 0.18);
        const l = x - 0.25, q = x + 0.25, f = z - s * 0.565, b = z - s * 0.21, t = y + 0.045, u = y - 0.4;
        if (s > 0) { quad([l, t, f], [l, t, b], [q, t, b], [q, t, f], [0, 1, 0]); quad([l, u, f], [l, t, f], [q, t, f], [q, u, f], [0, 0, -1]); }
        else { quad([l, t, b], [l, t, f], [q, t, f], [q, t, b], [0, 1, 0]); quad([l, u, f], [q, u, f], [q, t, f], [l, t, f], [0, 0, 1]); }
      }
    }
    // front rail and side walls
    const z = s * (W + 2.4); for (const y of [1.25, 1.7]) box(HALF * 2, 0.045, 0.045, 0, y, z, STEEL);
    for (let x = -HALF; x <= HALF; x += 2) box(0.05, 1.05, 0.05, x, 1.2, z, STEEL);
    for (const e of [-1, 1]) for (let r = 0; r < rows; r++) box(0.16, 1.5, 0.86, e * (HALF + 0.08), 0.95 + r * 0.55, s * (W + 3 + r * 0.85), WHITE);
  }
  // low banks at the ends
  for (let k = 0; k < 6; k++) for (const e of [-1, 1]) box(1.1, 0.5, W * 2 + 6, e * (L + 3 + Math.floor(k / 2) * 0.9), 0.45 + (k % 2) * 0.55, 0, k % 2 ? CONCRETE[1] : e < 0 ? RED : BLUE);
  // boards along the south touchline, between and beside the dugouts
  const ads = [0x0fa3b1, WHITE, 0xe0457b, GOLD, 0x1c2530, 0xf2722b];
  for (let i = 0, x = -29; x < 30; x += 2.9, i++) if (Math.abs(Math.abs(x) - 14) > 5.6) { const h = ads[i % 6]; box(2.8, 0.8, 0.1, x, 0.42, W + 1.5, h); box(1.7, 0.16, 0.03, x, 0.5, W + 1.44, h === WHITE || h === GOLD ? 0x1c2530 : WHITE); box(1.1, 0.09, 0.03, x, 0.28, W + 1.44, h === WHITE || h === GOLD ? 0x1c2530 : WHITE); }
  // main stand: back wall above the open ground floor, roof on seven frames, flags on its front edge
  box(HALF * 2, 13.2, 0.25, 0, 9.9, 40.5, 0xdfe2e4); box(HALF * 2, 0.9, 0.3, 0, 15.2, 40.35, GOLD);
  const rake = 0.13; // the roof rises towards the pitch
  box(HALF * 2 + 2, 0.22, 14.4, 0, 17.4, 34.6, WHITE, rake); box(HALF * 2 + 2.1, 0.75, 0.2, 0, 18.35, 27.45, RED); box(HALF * 2 + 2.12, 0.14, 0.24, 0, 18.05, 27.43, GOLD);
  for (const [x, z] of ROOF_POSTS) {
    box(0.45, 19.6, 0.45, x, 9.8, z, DARK); box(0.24, 0.5, 13.8, x, 17.0, 34.6, DARK, rake);
    const d = Math.hypot(11, 1.7); box(0.1, 0.1, d, x, 18.75, z - 5.5, STEEL, -0.03);
  }
  for (const z of [29, 32, 35, 38]) box(HALF * 2 + 1.6, 0.12, 0.12, 0, 17.15 + (34.6 - z) * rake, z, STEEL);
  for (let i = 0; i <= 12; i++) { const x = -HALF + i * HALF / 6; box(0.07, 3, 0.07, x, 20, 27.6, STEEL); box(1.5, 0.95, 0.04, x - 0.76, 20.95, 27.6, i % 3 === 0 ? GOLD : i < 6 ? RED : BLUE, 0, i % 2 ? 0.12 : -0.1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.push(g); return out;
}
