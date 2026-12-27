/**
 * CarnivalDeck - what one sees of the Pier Carnival at first sight: the plank floor of the pontoon with a darker
 * walkway from the entrance to the clock tower, a white rail round the edge, the midway (two rows of four stalls with
 * striped awnings, counters, prizes and lit name boards) and the strings of bulbs over it. No real lights: bulbs, lamps
 * and the warm pools on the planks follow uNight. Draws: floor 1, kit 1-2, name boards 1.
 * Carnival.ts owns the rides, the people and the rules.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { baseHook, hook, weatherHook } from './Materials';
import { DressKit, sharedDressMaterial } from './DressKit';
import { carousel } from './BeachLife';

export const DECK = { x: 262, z: 640, hx: 30, hz: 50, y: 2 };
/** the midway: an aisle along z between the stall rows, 7 m wide */
export const MIDWAY = { x: 270, z0: 591, z1: 677, half: 3.4 };
const ROW = 5; // stall centre to the middle of the aisle
/** x, z, facing (+1 looks to +x) */
export const STALLS: [number, number, number][] = [
  [MIDWAY.x - ROW, 604, 1], [MIDWAY.x - ROW, 611.4, 1], [MIDWAY.x - ROW, 648, 1], [MIDWAY.x - ROW, 655.4, 1],
  [MIDWAY.x + ROW, 611.4, -1], [MIDWAY.x + ROW, 618.8, -1], [MIDWAY.x + ROW, 648, -1], [MIDWAY.x + ROW, 655.4, -1],
];
const NAMES = ['RING TOSS', 'CANDY FLOSS', 'LUCKY DIP', 'HOT CORN', 'CAN ALLEY', 'LEMONADE', 'DUCK POND', 'TOFFEE APPLES'];
const TONE = [0xc8323a, 0x1f6fb8, 0x1f8a62, 0xe09a1e, 0x8a3a9a, 0xd8602a, 0x2a8f9a, 0xb82a5a];
const CREAM = 0xf4ecd8, WOOD = 0x8a6242, DARK = 0x4a3424, RAIL = 0xe8e4da;
const WARM = [0xffd08a, 0xffc070, 0xffe0a8], PLUSH = [0xff8ab8, 0x7ad0f0, 0xffdc6a, 0x9ae08a, 0xf4f0ea, 0xc89aff];

function floorMat() {
  const f = (n: number) => n.toFixed(1);
  return hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 }), 'carnival-floor-v1', baseHook, weatherHook({ amt: 0.24, streak: 0.12 }), (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      float hbWalk(vec2 p) { // 1 on the walkway: down the midway, then across to the clock tower
        float a = max(abs(p.x - ${f(MIDWAY.x)}) - 3.2, max(${f(MIDWAY.z0 - 2)} - p.y, p.y - 675.0));
        float b = max(abs(p.x - 264.5) - 8.7, abs(p.y - 672.5) - 2.8); return min(a, b); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      { float wd = hbWalk(vHbW.xz), on = step(wd, 0.0);
        vec2 q = mix(vHbW.zx, vHbW.xz, on);                                    // boards run across the deck, lengthwise on the walkway
        float u = q.x / 0.32, id = floor(u), row = hbH1(vec2(id, 2.0)), px = fwidth(u);
        float far = smoothstep(0.25, 0.9, px), cut = q.y / 4.0 + row;           // seams melt into the mean colour before they shimmer
        float tone = 0.78 + 0.34 * hbH1(vec2(id, floor(cut)));
        float seam = 1.0 - 0.6 * smoothstep(0.42, 0.5, abs(fract(u) - 0.5)) * (1.0 - far);
        float butt = 1.0 - 0.45 * step(fract(cut), 0.012) * (1.0 - far);
        vec3 w = mix(vec3(0.37, 0.25, 0.155), vec3(0.17, 0.105, 0.065), on);
        w *= mix(tone, 0.95, far * 0.7) * seam * butt * (0.86 + 0.22 * hbN2(q * vec2(9.0, 0.6)));
        w *= 0.82 + 0.34 * hbN2(vHbW.xz * 0.11 + 3.0);                           // sun-bleached and trodden areas
        w = mix(w, vec3(0.55, 0.45, 0.33) * tone, smoothstep(0.16, 0.12, abs(wd - 0.16)) * (1.0 - far)); // pale border board
        diffuseColor.rgb = mix(w, vec3(0.24, 0.17, 0.12) * tone, step(abs(vHbN.y), 0.5)); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { float dz = max(max(594.0 - vHbW.z, vHbW.z - 666.0), 0.0), dx = max(abs(vHbW.x - ${f(MIDWAY.x)}) - 1.5, 0.0);
        float pool = exp(-(dx * dx + dz * dz) * 0.035) * (0.66 + 0.34 * cos(vHbW.z * 0.849));
        vec2 e = abs(vHbW.xz - vec2(${f(DECK.x)}, ${f(DECK.z)})) - vec2(${f(DECK.hx)}, ${f(DECK.hz)});
        pool += 0.35 * exp(-abs(max(e.x, e.y)) * 0.55);                          // under the strings on the rail
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.66, 0.34) * pool * 5.0 * min(1.0, uNight * 1.7) * step(0.5, vHbN.y); }`);
  });
}

/** bulbs on a thin wire that sags between two points */
function string(k: DressKit, a: [number, number, number], b: [number, number, number], sag: number, step = 1.1) {
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]), n = Math.max(3, Math.round(len / step)), yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
  const at = (t: number) => a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), M = Math.max(3, Math.round(len / 3));
  for (let i = 0; i < M; i++) {
    const t = (i + 0.5) / M, y0 = at(i / M), y1 = at((i + 1) / M), d = len / M;
    k.boxC(a[0] + (b[0] - a[0]) * t, (y0 + y1) / 2, a[2] + (b[2] - a[2]) * t, 0.025, 0.025, Math.hypot(d, y1 - y0), 0x2a2622, yaw, -Math.atan2(y1 - y0, d));
  }
  for (let i = 1; i < n; i++) { const t = i / n; k.lump(a[0] + (b[0] - a[0]) * t, at(t) - 0.2, a[2] + (b[2] - a[2]) * t, 0.085, 0.1, 0.085, WARM[i % 3], 0, 2.4); }
}

function rail(k: DressKit) {
  const { x, z, hx, hz, y } = DECK, X0 = x - hx + 0.15, X1 = x + hx - 0.15, Z0 = z - hz + 0.15, Z1 = z + hz - 0.15;
  // gaps: the entrance, the platform of the wheel, the steps to the moon pool
  const runs: [number, number, number, number][] = [[X0, Z0, x - 12, Z0], [x + 12.4, Z0, X1, Z0], [X0, Z0, X0, Z1], [X1, Z0, X1, 650], [X1, 670, X1, Z1], [X0, Z1, 246, Z1], [250, Z1, X1, Z1]];
  for (const [ax, az, bx, bz] of runs) {
    const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / 2.5)), yaw = Math.atan2(bx - ax, bz - az), mx = (ax + bx) / 2, mz = (az + bz) / 2;
    for (let i = 0; i <= n; i++) k.box(ax + ((bx - ax) * i) / n, y, az + ((bz - az) * i) / n, 0.13, 1.12, 0.13, RAIL);
    k.boxC(mx, y + 1.12, mz, 0.16, 0.09, len + 0.13, RAIL, yaw); for (const h of [0.45, 0.78]) k.boxC(mx, y + h, mz, 0.05, 0.05, len, RAIL, yaw);
    k.boxC(mx, y - 0.2, mz, 0.4, 0.55, len + 0.3, DARK, yaw); // edge beam
    const m = Math.max(1, Math.round(len / 10)); // lamp posts with a string of bulbs from one to the next
    for (let i = 0; i <= m; i++) {
      const px = ax + ((bx - ax) * i) / m, pz = az + ((bz - az) * i) / m; k.prism(px, y, pz, 0.06, 3.5, 0x3a3634, 6); k.lump(px, y + 3.45, pz, 0.17, 0.2, 0.17, 0xffdca0, 0, 2.6);
      if (i < m) string(k, [px, y + 3.4, pz], [ax + ((bx - ax) * (i + 1)) / m, y + 3.4, az + ((bz - az) * (i + 1)) / m], 0.7);
    }
  }
}

/** side of a stall: painted boards in the stall's colour and cream, a dark skirting and top rail, a framed poster on the outside */
function sideWall(k: DressKit, x: number, y: number, z: number, s: number, t: number, i: number) {
  for (let q = 0; q < 6; q++) k.box(x - 1.083 + q * 0.4333, y, z, 0.4333, 2.9, 0.1 + (q % 2) * 0.03, q % 2 ? CREAM : t);
  k.box(x, y, z, 2.62, 0.22, 0.17, DARK); k.box(x, y + 2.76, z, 2.62, 0.14, 0.17, DARK);
  const o = z + s * 0.085, c = TONE[(i + 3) % 8], p = PLUSH[(i * 2 + (s > 0 ? 1 : 0)) % PLUSH.length];
  k.box(x, y + 0.85, o, 1.3, 1.6, 0.06, WOOD); k.box(x, y + 0.92, o + s * 0.02, 1.16, 1.46, 0.06, 0xfff1cf);          // frame, paper
  k.box(x, y + 2.02, o + s * 0.035, 1.0, 0.24, 0.06, c); k.box(x, y + 1.0, o + s * 0.035, 0.8, 0.13, 0.06, c);              // title and foot bars
  k.lump(x, y + 1.56, o + s * 0.06, 0.34, 0.34, 0.03, c); k.lump(x, y + 1.56, o + s * 0.085, 0.22, 0.22, 0.03, p, i, 0.1); // a prize rosette
}

/** 6.8 m wide, 3.4 m deep: counter to the aisle, prizes at the back, a striped awning with a cut valance */
function stall(k: DressKit, sx: number, sz: number, f: number, i: number) {
  const y = DECK.y + 0.02, t = TONE[i % TONE.length];
  k.box(sx - f * 1.6, y, sz, 0.14, 3.3, 6.8, t); k.box(sx - f * 0.1, y, sz, 3.0, 0.06, 6.6, DARK);
  for (const s of [-1, 1]) { sideWall(k, sx - f * 0.3, y, sz + s * 3.35, s, t, i); k.box(sx + f * 1.55, y, sz + s * 3.3, 0.14, 3.0, 0.14, CREAM); }
  for (let q = 0; q < 8; q++) k.box(sx + f * 1.35, y, sz - 2.89 + q * 0.826, 0.5, 1.0, 0.826, q % 2 ? CREAM : t);
  k.box(sx + f * 1.38, y + 1.0, sz, 0.75, 0.08, 6.75, WOOD);
  for (let q = 0; q < 10; q++) { // awning: slopes down to the aisle, valance flap below its lip
    const z = sz - 3.24 + q * 0.72, c = q % 2 ? CREAM : t;
    k.boxC(sx + f * 0.35, y + 3.42, z, 4.5, 0.06, 0.72, c, 0, 0, -f * 0.2); k.boxC(sx + f * 2.54, y + 2.8 - (q % 2) * 0.05, z, 0.05, 0.42 - (q % 2) * 0.1, 0.72, c);
  }
  k.boxC(sx - f * 0.9, y + 2.98, sz, 0.16, 0.06, 6, 0xfff0cc, 0, 0, 0, 1.5);                      // strip light over the shelves
  for (const h of [1.35, 2.1]) k.box(sx - f * 1.3, y + h, sz, 0.5, 0.06, 6.2, WOOD);
  for (let q = 0; q < 18; q++) {
    const z = sz - 2.8 + (q % 9) * 0.7, h = q < 9 ? 1.41 : 2.16, c = PLUSH[(q * 5 + i * 3) % PLUSH.length];
    k.lump(sx - f * 1.25, y + h, z, 0.21, 0.24, 0.2, c, q, 0.12); k.lump(sx - f * 1.22, y + h + 0.36, z, 0.13, 0.13, 0.13, c, q, 0.12);
  }
  for (let q = 0; q < 5; q++) k.lump(sx + f * 1.35, y + 1.08, sz - 2.6 + q * 1.3, 0.12, 0.11, 0.12, PLUSH[(q + i) % PLUSH.length], q);
  for (const s of [-1.9, 1.9]) { k.boxC(sx + f * 1.2, y + 2.95, sz + s, 0.03, 0.5, 0.03, 0x2a2622); k.lump(sx + f * 1.2, y + 2.42, sz + s, 0.17, 0.17, 0.17, 0xffd49a, 0, 2.6); } // hanging lamps
  for (let q = 0; q <= 14; q++) k.lump(sx + f * 2.6, y + 2.98, sz - 3.36 + q * 0.48, 0.06, 0.06, 0.06, WARM[q % 3], 0, 2.4);
  k.box(sx + f * 1.95, y + 3.3, sz, 0.12, 1.02, 4.7, DARK);                                       // frame of the name board
}

const bench = (k: DressKit, x: number, z: number, yaw: number) => {
  const y = DECK.y + 0.02, c = Math.cos(yaw), s = Math.sin(yaw);
  k.box(x, y + 0.42, z, 2.1, 0.07, 0.5, WOOD, yaw); k.boxC(x - s * 0.27, y + 0.78, z - c * 0.27, 2.1, 0.42, 0.06, WOOD, yaw, -0.15);
  for (const q of [-0.85, 0.85]) k.box(x + c * q, y, z - s * q, 0.08, 0.44, 0.48, 0x2f3336, yaw);
};
function planter(k: DressKit, x: number, z: number, i: number) {
  const y = DECK.y + 0.02; k.box(x, y, z, 2.2, 0.62, 0.9, CREAM); k.box(x, y + 0.1, z, 2.26, 0.12, 0.96, TONE[i % 8]);
  for (let q = 0; q < 4; q++) { k.lump(x - 0.8 + q * 0.53, y + 0.5, z, 0.42, 0.42 + (q % 2) * 0.14, 0.4, q % 2 ? 0x4c8a3f : 0x3d7436, q); k.lump(x - 0.7 + q * 0.47, y + 0.98, z + 0.2 - (q % 2) * 0.35, 0.13, 0.13, 0.13, PLUSH[(q + i) % 6], q); }
}
/** cafe table with two stools under a parasol in two colours, a small lamp on the table */
function table(k: DressKit, x: number, z: number, i: number) {
  const y = DECK.y + 0.02, t = TONE[i % 8]; k.prism(x, y, z, 0.05, 2.7, CREAM, 6); k.prism(x, y + 0.74, z, 0.6, 0.06, WOOD, 12); k.lump(x + 0.25, y + 0.8, z, 0.09, 0.12, 0.09, 0xffd49a, 0, 2.6);
  for (let q = 0; q < 8; q++) { const a = (q / 8) * Math.PI * 2; k.boxC(x + Math.cos(a) * 0.82, y + 2.5, z + Math.sin(a) * 0.82, 1.62, 0.05, 1.0, q % 2 ? CREAM : t, -a, 0, -0.3); }
  for (const a of [i, i + 2.6]) { k.prism(x + Math.cos(a) * 1.05, y, z + Math.sin(a) * 1.05, 0.05, 0.46, 0x2f3336, 5); k.prism(x + Math.cos(a) * 1.05, y + 0.46, z + Math.sin(a) * 1.05, 0.24, 0.06, t, 10); }
}
function stage(k: DressKit, x: number, z: number) { // open to the west side of the midway, lit canopy edge
  const y = DECK.y + 0.02; k.box(x, y, z, 5, 0.6, 7, DARK); k.box(x, y + 0.6, z, 4.9, 0.05, 6.9, WOOD); k.box(x + 2.4, y + 0.6, z, 0.12, 3.2, 7, 0x7a2430);
  for (let q = 0; q < 12; q++) k.box(x + 2.3, y + 0.65, z - 3.2 + q * 0.58, 0.14, 3.0, 0.3, q % 2 ? 0x9a2f3c : 0x842634);
  for (const s of [-1, 1]) k.box(x - 2.3, y + 0.6, z + s * 3.3, 0.14, 3.3, 0.14, CREAM);
  k.boxC(x, y + 3.95, z, 5.4, 0.12, 7.4, CREAM, 0, 0, 0.06); for (let q = 0; q < 14; q++) k.lump(x - 2.75, y + 3.6, z - 3.4 + q * 0.52, 0.08, 0.08, 0.08, WARM[q % 3], 0, 2.4);
  k.boxC(x + 1.9, y + 3.6, z, 0.12, 0.08, 6.4, 0xffd9a0, 0, 0, 0, 2.0);
}
/** west of the gate: ticket booth with its queue, planters, tables. Free: the way in (x 250..274, z 590..600), the jet ski stand (234, 611), (248, 612) */
function forecourt(k: DressKit, world: RAPIER.World) {
  const y = DECK.y + 0.02, x = 244.5, z = 604.5, red = TONE[0];
  for (let q = 0; q < 8; q++) k.box(x - 1.4 + q * 0.4, y, z - 1.2, 0.4, 1.05, 0.12, q % 2 ? CREAM : red);                    // counter side, to the gate
  k.box(x, y + 1.05, z - 1.3, 3.3, 0.08, 0.5, WOOD); k.box(x, y, z + 1.2, 3.2, 2.7, 0.12, red); k.box(x, y, z, 3.1, 0.05, 2.4, DARK);
  for (const s of [-1, 1]) { k.box(x + s * 1.55, y, z, 0.12, 1.05, 2.4, CREAM); k.box(x + s * 1.55, y, z - 1.2, 0.14, 2.7, 0.14, CREAM); k.box(x + s * 1.55, y + 2.2, z, 0.12, 0.5, 2.4, red); }
  for (let q = 0; q < 9; q++) k.boxC(x - 1.8 + q * 0.45, y + 2.86, z - 0.15, 0.45, 0.08, 3.3, q % 2 ? CREAM : red, 0, 0.1);  // striped roof, bulbs along its lip
  for (let q = 0; q <= 8; q++) k.lump(x - 1.8 + q * 0.45, y + 2.64, z - 1.82, 0.07, 0.07, 0.07, WARM[q % 3], 0, 2.4);
  k.boxC(x, y + 2.5, z + 1.0, 2.6, 0.06, 0.14, 0xfff0cc, 0, 0, 0, 1.5);
  world.createCollider(RAPIER.ColliderDesc.cuboid(1.65, 1.4, 1.35).setTranslation(x, y + 1.4, z));
  for (const px of [241.3, 243.4, 245.6, 247.7]) for (let q = 0; q < 3; q++) {                                             // brass posts, red ropes between them
    const pz = 597.2 + q * 1.9; k.prism(px, y, pz, 0.05, 0.95, 0xb8923a, 6); k.prism(px, y, pz, 0.17, 0.04, 0x8a6c2c, 8); k.lump(px, y + 0.98, pz, 0.08, 0.08, 0.08, 0xd8b048);
    if (q) for (const s of [-1, 1]) k.boxC(px, y + 0.74, pz - 0.95 + s * 0.475, 0.05, 0.05, 0.98, 0x9a2430, 0, s * -0.22);
  }
  [[252.4, 604.5], [252.4, 610], [240, 608.6], [254.6, 617.6]].forEach(([a, b], i) => planter(k, a, b, i + 2));
  [[257.3, 606.5], [257.3, 612], [243, 612.6], [242.6, 618]].forEach(([a, b], i) => table(k, a, b, i + 3));
  bench(k, 248.8, 606.4, Math.PI / 2);
}
function outer(k: DressKit, world: RAPIER.World) {
  forecourt(k, world);
  carousel(k, k, 247, DECK.y + 0.02, 667.5, (x, y, z, hx, hy, hz) => world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z)));
  stage(k, 287.6, 683.5); world.createCollider(RAPIER.ColliderDesc.cuboid(2.5, 0.31, 3.5).setTranslation(287.6, DECK.y + 0.31, 683.5));
  [[240, 648.5], [255.5, 649.5], [255.5, 655.5], [255.5, 661.5], [240, 659], [281, 651], [281, 657], [285, 654.5], [285, 660.5], [281, 663]].forEach(([x, z], i) => table(k, x, z, i));
  [[260.4, 663], [260.4, 667.5], [280, 647.4], [285, 647.4], [260.2, 609], [280, 607.6], [266, 594.6], [274, 594.6]].forEach(([x, z], i) => planter(k, x, z, i));
  for (const z of [645, 650, 664, 669]) bench(k, 233.2, z, -Math.PI / 2);
  for (const z of [615, 620]) bench(k, 290.8, z, Math.PI / 2);
  for (const x of [244, 249, 255, 268.6]) bench(k, x, 688.6, 0);
}

function boards(group: THREE.Group) {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 720; const c = cv.getContext('2d'); if (!c) return;
  c.textAlign = 'center'; c.textBaseline = 'middle';
  [...NAMES, 'PIER CARNIVAL'].forEach((n, i) => {
    c.fillStyle = '#fff1cf'; c.fillRect(0, i * 80, 512, 80); c.strokeStyle = c.fillStyle = '#' + TONE[i % 8].toString(16).padStart(6, '0'); c.lineWidth = 6; c.strokeRect(6, i * 80 + 6, 500, 68);
    c.font = '900 50px Rajdhani, Arial, sans-serif'; c.fillText(n, 256, i * 80 + 43, 460);
  });
  const p: number[] = [], uv: number[] = [], ix: number[] = [];
  STALLS.forEach(([sx, sz, f], i) => {
    const x = sx + f * 2.03, y0 = DECK.y + 3.4, y1 = y0 + 0.86, b = p.length / 3, v1 = 1 - i / 9, v0 = 1 - (i + 1) / 9;
    // seen from the aisle: left end first
    p.push(x, y0, sz + f * 2.25, x, y0, sz - f * 2.25, x, y1, sz - f * 2.25, x, y1, sz + f * 2.25); uv.push(0, v0, 1, v0, 1, v1, 0, v1); ix.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  for (const f of [-1, 1]) { // over the entrance, to the beach and to the deck
    const b = p.length / 3, Z = DECK.z - DECK.hz + f * 0.3, y0 = DECK.y + 5.5, y1 = y0 + 1.7;
    p.push(DECK.x - f * 6, y0, Z, DECK.x + f * 6, y0, Z, DECK.x + f * 6, y1, Z, DECK.x - f * 6, y1, Z); uv.push(0, 0, 1, 0, 1, 1 / 9, 0, 1 / 9); ix.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
  const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map, color: 0xd8d0c4 })); m.name = 'carnival-boards'; group.add(m);
}

export function buildCarnivalDeck(group: THREE.Group, world: RAPIER.World, wheel: { x: number; z: number }) {
  const { x, z, hx, hz, y } = DECK, mat = floorMat();
  const floor = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, 0.5, hz * 2), mat), plat = new THREE.Mesh(new THREE.BoxGeometry(16, 0.5, 20), mat);
  floor.position.set(x, y - 0.23, z); plat.position.set(wheel.x, y - 0.235, wheel.z); floor.name = 'carnival-floor'; plat.name = 'carnival-floor-wheel';
  floor.receiveShadow = plat.receiveShadow = true; group.add(floor, plat);
  const k = new DressKit(1e6); rail(k); STALLS.forEach(([sx, sz, f], i) => stall(k, sx, sz, f, i));
  // the midway: posts at the ends of the rows and in the gap, strings across it in a zigzag and lengthwise along both rows
  const zs = [592, 600, 607.7, 615, 622.5, 631, 640, 651.7, 659.5, 667], h = y + 5.2, L = MIDWAY.x - 3.6, Q = MIDWAY.x + 3.6;
  zs.forEach((pz, i) => {
    for (const px of [L, Q]) { k.prism(px, y, pz, 0.07, 5.3, 0xe8e0d0, 6); k.lump(px, y + 5.2, pz, 0.16, 0.18, 0.16, 0xffdca0, 0, 2.6); }
    string(k, [L, h, pz], [Q, h, pz], 0.45, 0.8);
    if (i) { const pp = zs[i - 1]; string(k, [i % 2 ? L : Q, h, pp], [i % 2 ? Q : L, h, pz], 0.6, 0.9); for (const px of [L, Q]) string(k, [px, h, pp], [px, h, pz], 0.5, 0.9); }
  });
  k.box(x, y + 5.4, z - hz, 12.3, 1.9, 0.4, DARK); // back of the name over the entrance, bulbs along the arch
  for (let i = 0; i <= 40; i++) k.lump(x - 12 + i * 0.6, y + 5.45 + (Math.abs(i - 20) < 11 ? 1.95 : 0), z - hz, 0.11, 0.11, 0.3, WARM[i % 3], 0, 2.4);
  for (const s of [-1, 1]) for (let i = 0; i < 9; i++) k.lump(x + s * 12, y + 0.7 + i * 0.52, z - hz, 0.09, 0.09, 0.28, WARM[i % 3], 0, 2.4);
  for (const s of [-1, 1]) for (const zs2 of [-3.7, 3.7]) for (let i = 1; i < 16; i++) { // bulbs up the legs of the wheel
    const t = i / 16; k.lump(wheel.x + s * 11 * (1 - t), y + 22 * t, wheel.z + zs2, 0.13, 0.13, 0.13, WARM[i % 3], 0, 2.4);
  }
  outer(k, world);
  k.flush(group, 'carnival-midway', sharedDressMaterial(), 700, true);
  boards(group);
  for (const [sx, sz] of STALLS) world.createCollider(RAPIER.ColliderDesc.cuboid(1.7, 1.5, 3.4).setTranslation(sx, y + 1.5, sz));
}
