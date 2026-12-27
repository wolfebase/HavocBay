import * as THREE from 'three';
import { tint } from './Materials';
import type { Buckets } from './Skyline';

/**
 * Working roof for the hero towers' BASE-jump roofs: dark membrane deck (matte `hero-roofs` bucket, lap seams + ponding in
 * the shader), light parapet with coping (0.42 m: the player can still step over it and run off the edge), yellow/black
 * warning stripes inside the parapet, a perimeter cradle track, optional helipad (dark pad, yellow ring, white H, green
 * lights), HVAC with fan grilles, exhaust stacks, roof hatch, pipe runs on stands, a cable tray, red corner obstruction
 * beacons and a building-maintenance gantry on the +x edge (trolley, mast, jib over the edge, hanging cradle).
 * Everything goes into the hero towers' existing buckets (+1 draw for all roofs). Colliders = cuboids.
 */
export interface RoofOpts {
  pad?: boolean; skipCorner?: [number, number][]; bmu?: boolean; hatch?: [number, number]; bmuZ?: number; jibY?: number;
  /** side (sx, sz) of the perimeter track to leave out (e.g. under a mast block) */ noTrack?: [number, number];
}

const DECK = 0x2c2f32, PARAPET = 0xb8bec2, COPING = 0xd6dadc, STEEL = 0x8a9298, DARK = 0x2a2d30, YELLOW = 0xf2c230, PAINT = 0xf4f4ee;
const BMU_Y = 0xd8a020, PIPE = 0x9a8a5a, PIPE2 = 0x5a7a9a;

export function roofKit(B: Buckets, x: number, z: number, y: number, w: number, d: number, o: RoofOpts = {}) {
  const hw = w / 2, hd = d / 2, PH = 0.42, PT = 0.35;
  B.box('roof', x, y - 0.03, z, w - 0.1, 0.08, d - 0.1, DECK);                                   // membrane
  B.box('roof', x, y + 0.05, z, w - 2 * PT - 0.6, 0.02, 1.2, 0x6a6e72);                          // paver walkway
  for (const [cx, cz, pw, pd] of [[x, z - hd + PT / 2, w, PT], [x, z + hd - PT / 2, w, PT], [x - hw + PT / 2, z, PT, d - 2 * PT], [x + hw - PT / 2, z, PT, d - 2 * PT]]) {
    B.box('roof', cx, y, cz, pw, PH, pd, PARAPET);
    B.box('roof', cx, y + PH, cz, pw + 0.06, 0.06, pd + 0.06, COPING);
    B.solid(cx, y, cz, pw, PH, pd, false);
  }
  // yellow / black warning stripes on the deck along the parapet
  const SW = 0.5, SL = 0.7;
  for (const [sx, sz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    const along = sx === 0, L = (along ? w : d) - 2 * PT - 2 * SW, n = Math.floor(L / SL);
    for (let i = 0; i < n; i++) {
      const t = -L / 2 + (i + 0.5) * (L / n);
      const bx = along ? x + t : x + sx * (hw - PT - SW / 2), bz = along ? z + sz * (hd - PT - SW / 2) : z + t;
      B.box('roof', bx, y + 0.05, bz, along ? L / n : SW, 0.02, along ? SW : L / n, i % 2 ? DARK : YELLOW);
    }
  }
  // perimeter cradle track (monorail on low stands), stopping short of the corners
  for (const [sx, sz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    if (o.noTrack && o.noTrack[0] === sx && o.noTrack[1] === sz) continue;
    const along = sx === 0, L = (along ? w : d) - 4.4;
    const tx = along ? x : x + sx * (hw - 1.0), tz = along ? z + sz * (hd - 1.0) : z;
    B.box('roof', tx, y + 0.28, tz, along ? L : 0.14, 0.14, along ? 0.14 : L, STEEL);
    for (let t = -L / 2; t <= L / 2 + 0.01; t += 2) B.box('roof', along ? tx + t : tx, y, along ? tz : tz + t, 0.1, 0.28, 0.1, DARK);
  }
  // helipad: dark pad, yellow ring, white H + touchdown circle, green lights
  if (o.pad) {
    const r = Math.min(hw, hd) - 3.4;
    B.roof.push(tint(new THREE.CircleGeometry(r + 0.9, 48).rotateX(-Math.PI / 2).translate(x, y + 0.065, z), 0x3c4044));
    B.roof.push(tint(new THREE.RingGeometry(r - 0.6, r, 48).rotateX(-Math.PI / 2).translate(x, y + 0.075, z), YELLOW));
    B.roof.push(tint(new THREE.RingGeometry(r + 0.55, r + 0.85, 48).rotateX(-Math.PI / 2).translate(x, y + 0.075, z), PAINT));
    for (const [ox, bw, bd] of [[-1.5, 1.0, 6.4], [1.5, 1.0, 6.4], [0, 2.0, 1.0]] as const) B.box('roof', x + ox, y + 0.065, z, bw, 0.02, bd, PAINT);
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; B.box('glow', x + Math.cos(a) * (r + 0.3), y + 0.06, z + Math.sin(a) * (r + 0.3), 0.3, 0.16, 0.3, 0x40ff70); }
  }
  // HVAC units in the two +z corners: plinth, casing with louvres, fan grilles
  for (const sx of [-1, 1]) {
    const ux = x + sx * (hw - 3.2), uz = z + hd - 2.8;
    B.box('roof', ux, y, uz, 2.8, 0.18, 1.9, DARK);
    B.box('roof', ux, y + 0.18, uz, 2.6, 1.5, 1.7, 0xc4c8cc);
    for (let k = 0; k < 5; k++) B.box('roof', ux, y + 0.4 + k * 0.22, uz + 0.86, 2.3, 0.05, 0.03, 0x7a7e82);
    for (const fx of [-0.65, 0.65]) { B.cyl('roof', ux + fx, y + 1.68, uz, 0.55, 0.55, 0.05, 0x1e2022, 14); B.box('roof', ux + fx, y + 1.73, uz, 1.0, 0.03, 0.06, 0x8a8e92); }
    B.solid(ux, y, uz, 2.8, 1.7, 1.9, false);
  }
  // exhaust stacks (with rain caps) + hatch
  for (const [sx, sz] of [[-0.3, -0.3], [-0.22, -0.36]]) {
    B.cyl('roof', x + sx * w, y, z + sz * d, 0.28, 0.24, 2.2, 0x7a7e82, 10);
    B.cyl('roof', x + sx * w, y + 2.35, z + sz * d, 0.42, 0.42, 0.06, 0x5a5e62, 10);
  }
  const [hx, hz] = o.hatch ?? [-0.32, 0.12];
  B.box('roof', x + hx * w, y, z + hz * d, 1.3, 0.7, 1.3, 0x7a7e82);
  B.box('roof', x + hx * w, y + 0.7, z + hz * d, 1.4, 0.06, 1.4, BMU_Y);
  B.solid(x + hx * w, y, z + hz * d, 1.3, 0.7, 1.3, false);
  // pipe runs on stands along the -x side (insulated + chilled water), cable tray along the -z side (west half)
  const pz0 = z - hd + 2.2, pz1 = z + hd - 4.2, px = x - hw + 1.7;
  for (const [ox, r, col] of [[0, 0.16, PIPE], [0.45, 0.11, PIPE2]] as const) {
    B.roof.push(tint(new THREE.CylinderGeometry(r, r, pz1 - pz0, 8, 1, true).rotateX(Math.PI / 2).translate(px + ox, y + 0.55, (pz0 + pz1) / 2), col));
  }
  for (let t = pz0 + 0.5; t < pz1; t += 2.5) { B.box('roof', px + 0.22, y, t, 0.9, 0.36, 0.12, DARK); }
  const tx0 = x - hw + 2.6, tx1 = x - 3.6, tz = z - hd + 1.6;
  if (tx1 - tx0 > 2) {
    B.box('roof', (tx0 + tx1) / 2, y + 0.42, tz, tx1 - tx0, 0.1, 0.42, 0x9aa0a4);
    for (const e of [-1, 1]) B.box('roof', (tx0 + tx1) / 2, y + 0.42, tz + e * 0.2, tx1 - tx0, 0.12, 0.03, 0x9aa0a4);
    for (let t = tx0 + 0.3; t < tx1; t += 2) B.box('roof', t, y, tz, 0.08, 0.42, 0.08, DARK);
  }
  // obstruction lights on the parapet corners
  const skip = o.skipCorner ?? [];
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    if (skip.some(([sa, sb]) => sa === a && sb === b)) continue;
    B.beacon(x + a * (hw - 0.3), y + PH + 0.35, z + b * (hd - 0.3), 0.15 + 0.2 * (a + 2) + 0.1 * (b + 1));
  }
  // building maintenance unit on the +x edge: inner rail (the outer one is the perimeter track), trolley, mast, jib, cradle
  if (o.bmu !== false) {
    const rx = x + hw - 1.6, len = Math.min(d - 8, 14), bz = z + (o.bmuZ ?? -1), jy = y + (o.jibY ?? 5.6), tip = x + hw + 1.2;
    B.box('roof', rx - 0.6, y + 0.05, z, 0.16, 0.14, len, STEEL);
    B.box('roof', rx, y + 0.2, bz, 2.0, 1.2, 2.4, BMU_Y);
    for (let k = 0; k < 4; k++) B.box('roof', rx - 0.6 + k * 0.4, y + 0.2, bz + 1.21, 0.2, 1.2, 0.02, k % 2 ? DARK : BMU_Y);
    B.box('roof', rx, y + 1.4, bz, 0.5, jy - y - 1.4, 0.5, STEEL);
    B.box('roof', (rx - 0.5 + tip) / 2, jy, bz, tip - rx + 0.5, 0.45, 0.45, STEEL);
    B.box('roof', rx - 1.2, jy - 0.2, bz, 1.2, 0.8, 0.8, DARK);
    B.bar('roof', new THREE.Vector3(rx, jy + 1.2, bz), new THREE.Vector3(tip - 0.3, jy + 0.25, bz), 0.06, DARK);
    B.box('roof', rx, jy + 0.2, bz, 0.3, 1.1, 0.3, STEEL);
    const cx = tip - 0.2, cy = y - 7.5;
    for (const f of [-1, 1]) B.bar('roof', new THREE.Vector3(cx, jy, bz + f * 1.6), new THREE.Vector3(cx, cy + 1.1, bz + f * 1.6), 0.04, DARK);
    B.box('roof', cx, cy, bz, 0.8, 0.12, 3.6, STEEL);
    B.box('roof', cx + 0.37, cy + 0.12, bz, 0.06, 1.0, 3.6, BMU_Y);
    B.box('glow', rx, jy + 1.35, bz, 0.2, 0.2, 0.2, 0xffa030);
    B.solid(rx, y + 0.2, bz, 2.0, 1.2, 2.4, false);
  }
}
