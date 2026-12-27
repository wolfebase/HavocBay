import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * The SS Baydream as one vertex-coloured mesh, +Z forward, y 0 = water line. A real ship's hull: raked stem, flared bow with sheer,
 * overhanging rounded stern, red below the water line, gold band, bulwark, wooden decks; three white tiers with window rows and
 * railings, bridge with wings, two raked funnels in line, lifeboats on davits, hatches, winches, anchors, pool deck.
 * Half width 8 m, z -66..80 (OceanLiner's colliders and portholes rely on it).
 */
const NAVY = 0x1d2b3a, RED = 0x8c2f26, GOLD = 0xd2b356, WHITE = 0xf4f0e6, CREAM = 0xe9e3d6, WOOD = 0xb58a5a, GLASS = 0x2b3f50, ORANGE = 0xd8642a, STEEL = 0x8d979f;
export const LINER_FUNNELS = [-25, -7] as const; // z of the two funnels, tops at y 23.5

const paint = (g: THREE.BufferGeometry, hex: number) => {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  const c = new THREE.Color(hex), a = new Float32Array(n.attributes.position.count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3)); return n;
};
const sheer = (z: number) => (z > 30 ? 3.4 * ((z - 30) / 50) ** 1.8 : z < -35 ? 1.1 * ((-35 - z) / 31) ** 1.8 : 0);

/** rows of the hull from the keel up: height, half width amidships, z of stem and stern, fullness of the bow, colour of the band ABOVE this row */
const ROWS: [number, number, number, number, number, number][] = [
  [-3.4, 6.4, 70, -56, 1.5, RED], [-1.4, 7.7, 72, -58, 1.6, RED], [0.25, 8, 74, -60.5, 1.75, WHITE], [0.55, 8, 74.4, -61, 1.78, NAVY],
  [2.2, 8, 76.6, -63.6, 2.05, NAVY], [3.5, 8, 78.4, -65, 2.3, GOLD], [4.1, 8, 79.2, -65.6, 2.4, WHITE], [5.2, 8.05, 80, -66, 2.5, WHITE],
];
/** half width of row r and its z at the fraction u (0 = stern .. 1 = stem) */
function hullPoint(r: number, u: number): [number, number, number] {
  const [y, w, stem, stern, full] = ROWS[r];
  let z: number, h: number;
  if (u < 0.28) { const t = 1 - u / 0.28, e = Math.sin((t * Math.PI) / 2); z = -44 + (stern + 44) * e; h = w * Math.sqrt(Math.max(0, 1 - e ** 2.6)); }
  else if (u <= 0.5) { z = -44 + 88 * ((u - 0.28) / 0.22); h = w; }
  else { const t = (u - 0.5) / 0.5; z = 44 + (stem - 44) * t; h = w * Math.max(0, 1 - t ** full); }
  return [h, y + sheer(z) * Math.min(1, Math.max(0, (y + 0.2) / 5)), z];
}
function hull(parts: THREE.BufferGeometry[]): void {
  const N = 44, R = ROWS.length;
  for (const side of [1, -1]) {
    const pos: number[] = [], idx: number[] = [];
    for (let r = 0; r < R; r++) for (let i = 0; i <= N; i++) { const [h, y, z] = hullPoint(r, i / N); pos.push(h * side, y, z); }
    for (let r = 0; r < R - 1; r++) for (let i = 0; i < N; i++) {
      const a = r * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1;
      if (side > 0) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const out = paint(g, NAVY), col = out.attributes.color as THREE.BufferAttribute, c = new THREE.Color(), per = N * 6;
    for (let r = 0; r < R - 1; r++) { c.setHex(ROWS[r][5]); for (let i = 0; i < per; i++) col.setXYZ(r * per + i, c.r, c.g, c.b); }
    parts.push(out);
  }
  // inner side of the bulwark and its wooden rail, seen from the deck
  for (const side of [1, -1]) {
    const pos: number[] = [], idx: number[] = [];
    for (let i = 0; i <= N; i++) { const [h, y, z] = hullPoint(R - 1, i / N), k = Math.max(0, h - 0.22); pos.push(h * side, y, z, k * side, y, z, k * side, y - 0.85, z); }
    for (let i = 0; i < N; i++) for (const o of [0, 1]) { const a = i * 3 + o, b = a + 1, c = a + 3, e = c + 1; if (side > 0) idx.push(a, b, c, b, e, c); else idx.push(a, c, b, b, c, e); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const flat = g.toNonIndexed(); flat.computeVertexNormals(); const out = paint(flat, WHITE), col = out.attributes.color as THREE.BufferAttribute, c = new THREE.Color(WOOD);
    for (let i = 0; i < N; i++) for (let v = 0; v < 6; v++) col.setXYZ(i * 12 + v, c.r, c.g, c.b);
    parts.push(out);
  }
  // main deck, 0.8 m below the bulwark's top edge
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= N; i++) { const [h, y, z] = hullPoint(R - 1, i / N); pos.push(h * 0.985, y - 0.8, z, -h * 0.985, y - 0.8, z); }
  for (let i = 0; i < N; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const d = new THREE.BufferGeometry(); d.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); d.setIndex(idx); d.computeVertexNormals();
  parts.push(paint(d, WOOD));
}

export function linerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0) => { const g = new THREE.BoxGeometry(w, h, d); if (rx) g.rotateX(rx); parts.push(paint(g.translate(x, y, z), hex)); };
  const tube = (r0: number, r1: number, h: number, x: number, y: number, z: number, hex: number, seg = 16, rx = 0, rz = 0) => { const g = new THREE.CylinderGeometry(r0, r1, h, seg); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); parts.push(paint(g.translate(x, y, z), hex)); };
  hull(parts);

  // three tiers: [half width, bottom, top, z0, z1], wooden roof deck, windows, railing
  const tiers: [number, number, number, number, number][] = [[7.1, 4.2, 7.2, -52, 42], [6.1, 7.2, 10.2, -43, 33], [5.1, 10.2, 13.2, -33, 24]];
  for (const [w, y0, y1, z0, z1] of tiers) {
    const L = z1 - z0, m = (z0 + z1) / 2;
    box(w * 2, y1 - y0, L, 0, (y0 + y1) / 2, m, y0 === 7.2 ? CREAM : WHITE);
    tube(w, w, y1 - y0, 0, (y0 + y1) / 2, z1, y0 === 7.2 ? CREAM : WHITE, 24); // rounded front
    box(w * 2 + 0.5, 0.18, L + 0.5, 0, y1 + 0.09, m, WOOD); tube(w + 0.25, w + 0.25, 0.18, 0, y1 + 0.09, z1, WOOD, 24);
    for (const s of [1, -1]) {
      if (y0 > 5) for (let z = z0 + 2; z < z1 - 1; z += 2.3) box(0.08, 1.25, 1.45, s * (w + 0.03), y0 + 1.75, z, GLASS);
      box(0.07, 0.07, L, s * (w + 0.18), y1 + 1.15, m, STEEL); box(0.05, 0.05, L, s * (w + 0.18), y1 + 0.68, m, STEEL);
      for (let z = z0; z <= z1; z += 4.7) box(0.07, 1, 0.07, s * (w + 0.18), y1 + 0.66, z, STEEL);
    }
    for (let k = -3; k <= 3; k++) { const a = k * 0.36; const g = new THREE.BoxGeometry(1.35, 1.25, 0.08).translate(0, y0 + 1.75, w + 0.03).rotateY(a).translate(0, 0, z1); parts.push(paint(g, GLASS)); }
  }
  // bridge: white house, wrap-round glass, wings over the sides, flat roof
  box(8, 3.1, 13, 0, 14.85, 20.5, WHITE); box(8.14, 1.15, 13.14, 0, 15.45, 20.5, GLASS); box(8.9, 0.25, 14.2, 0, 16.5, 20.6, CREAM);
  box(17.4, 0.25, 3.2, 0, 13.45, 24.6, CREAM); for (const s of [1, -1]) { box(0.12, 1.1, 3.2, s * 8.65, 14.1, 24.6, WHITE); box(4.4, 1.1, 0.12, s * 6.4, 14.1, 26.15, WHITE); }
  // two raked funnels in line, gold ring, black top
  for (const z of LINER_FUNNELS) { const k = -0.13; tube(2.5, 2.9, 9, 0, 17.6, z, ORANGE, 20, k); tube(2.56, 2.62, 0.7, 0, 20.4, z - 0.36, GOLD, 20, k); tube(2.58, 2.55, 1.9, 0, 22.5, z - 0.63, 0x1c1c20, 20, k); box(4.6, 0.9, 7, 0, 13.6, z, CREAM); }
  // masts
  tube(0.2, 0.42, 14, 0, 21, 30, STEEL, 8); box(1.4, 1.2, 1.4, 0, 27.3, 30, WHITE); box(5, 0.16, 0.16, 0, 24, 30, STEEL);
  tube(0.14, 0.3, 12, 0, 16, -46, STEEL, 8, -0.06);
  // lifeboats under davits, outside the second tier
  for (const s of [1, -1]) for (let z = -34; z <= 24; z += 9.6) {
    const b = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(1.05, 1.25, 3.1).translate(s * 7.35, 9.5, z); parts.push(paint(b, WHITE));
    const c = new THREE.SphereGeometry(1, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.08, 0.75, 3.15).translate(s * 7.35, 9.5, z); parts.push(paint(c, ORANGE));
    for (const e of [-2.1, 2.1]) { box(0.14, 3.4, 0.14, s * 6.45, 9.1, z + e, STEEL); box(1.1, 0.14, 0.14, s * 6.95, 10.8, z + e, STEEL); }
  }
  // foredeck: hatches, winches, breakwater, bollards, anchors, bell mast; stern: pool with loungers
  const dy = (z: number) => 4.4 + sheer(z);
  box(4.6, 0.8, 4.6, 0, dy(53) + 0.4, 53, STEEL); box(4.9, 0.14, 4.9, 0, dy(53) + 0.87, 53, CREAM);
  box(6, 1, 0.2, 0, dy(59) + 0.5, 59, WHITE);
  for (const s of [1, -1]) { tube(0.55, 0.55, 1.5, s * 1.5, dy(63) + 0.6, 63, 0x3b444c, 12, 0, Math.PI / 2); box(0.5, 1.6, 0.35, s * 5.15, 3.2, 66, STEEL); for (const z of [48, 57, -50]) tube(0.22, 0.26, 0.7, s * (z === 57 ? 4.2 : 6.6), dy(z) + 0.35, z, 0x3b444c, 8); }
  tube(0.08, 0.14, 5, 0, dy(74) + 2.3, 74, STEEL, 6);
  box(5, 0.35, 5.2, 0, dy(-56.5) + 0.18, -56.5, WHITE); box(4.3, 0.1, 4.5, 0, dy(-56.5) + 0.36, -56.5, 0x39b8d6);
  // sun loungers and parasols on the top deck, clear of the place where a passenger of the game stands (3.4, 8)
  for (let i = 0; i < 6; i++) { const z = -29 + i * 2.2 + (i > 2 ? 9 : 0); for (const s of [1, -1]) { box(0.7, 0.3, 1.8, s * 4.1, 13.5, z, i % 2 ? 0x2456d6 : WHITE); box(0.7, 0.1, 0.75, s * 4.1, 13.85, z - 0.7, i % 2 ? 0x2456d6 : WHITE, 0.6); } }
  // a dozen passengers at the railings of the top deck
  const coats = [0xd8452e, 0x2456d6, 0x2fa84f, 0xe8b13a, 0x8a4fd8, 0x22b8c8];
  for (let i = 0; i < 12; i++) { const s = i % 2 ? 1 : -1, z = -31 + i * 3.1; tube(0.17, 0.22, 0.85, s * 4.75, 13.7, z, 0x2c333b, 8); tube(0.24, 0.2, 0.65, s * 4.75, 14.4, z, coats[i % 6], 8); const h = new THREE.SphereGeometry(0.15, 8, 6).translate(s * 4.75, 14.9, z); parts.push(paint(h, i % 3 ? 0xe0ac86 : 0x8a5a3c)); }
  return mergeGeometries(parts, false)!;
}
