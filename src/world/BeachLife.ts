/**
 * Beach + pier life: lit midway game booths and a carousel on the Sunset Pier platform, festoon lights across the
 * platform, two beach bars (thatch, counter, stools, neon, string lights) and three volleyball courts on the sand.
 * One merged kit: booths, bars, kiosks, courts, towel dressing and umbrella picnic kit all go through two DressKits
 * (big casting, 400 m; small non-casting, 180 m) sharing ONE dress material, plus the memoised towel material - at
 * most 2 materials in this file. Chunks are distance-culled centrally, so there is no per-frame life loop or
 * visibility write here; beach peds are PedBeach's single InstancedMesh population. Own RNG; colliders are cuboids / cylinders.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { rng, BEACH_Z, PIER, shoreZ, terrainHeight } from './Layout';
import { DressKit, sharedDressMaterial } from './DressKit';
import { hook, baseHook } from './Materials';
import { PIER_Y } from './Coast';
import { IS_MOBILE } from '../core/Tier';
import { carouselRoof, carouselTurning, horseBody, horseTack } from './CarouselModel';

const RED = 0xd8323a, WHITE = 0xf2eee4, WOOD = 0x8a6a46, DARKWOOD = 0x4a3a2a, THATCH = 0xb89a5a;
const BULB = [0xffd08a, 0xff7a6a, 0x8ad8ff, 0xffe46a, 0xa8ff8a];

/** Kiosks on the promenade side of the beach: x, z, colour. The counter faces the promenade (-z). */
export const BEACH_KIOSKS: [number, number, number][] = [[-22, 526.6, 0x2a8a9a], [208, 526.6, 0xd8604a], [344, 526.6, 0xe0a83a]];
/** Lifeguard towers (x; z is BEACH_Z + 24). */
export const LIFEGUARD_X = [-360, -84, 14, 212, 330, 560];
const COURT_X = [-300, 270, 640];
/** Places on the sand where no towel or umbrella may lie: courts, towers, kiosks, bars. */
export function beachKeepClear(x: number, z: number): boolean {
  for (const cx of COURT_X) if (Math.abs(x - cx) < 8 && Math.abs(z - BEACH_Z - 30) < 12) return true;
  for (const cx of [41, 123]) if (Math.abs(x - cx) < 10 && Math.abs(z - 540) < 11) return true; // Volleyball.ts
  if (Math.abs(x - 382) < 21 && Math.abs(z - 532) < 14) return true; // BasketballCourts.ts
  for (const tx of LIFEGUARD_X) if (Math.abs(x - tx) < 4.5 && Math.abs(z - BEACH_Z - 24) < 5.5) return true;
  for (const k of BEACH_KIOSKS) if (Math.abs(x - k[0]) < 5 && Math.abs(z - k[1]) < 5) return true;
  for (const bx of [-205, 455]) if (Math.abs(x - bx) < 7.5 && Math.abs(z - BEACH_Z - 9.5) < 7) return true;
  return false;
}

// ---- spots for the peds lane (sunbathers on towels, people under umbrellas, players at courts, drinkers at bars)
let towels: number[] = [], umbrellas: number[] = [];
const spots = { courts: [] as number[], bars: [] as number[] };
let cached: { towels: Float32Array; umbrellas: Float32Array; courts: Float32Array; bars: Float32Array } | null = null;
/** Coast.beach() hands over its towel (x, z, yaw, hasUmbrella) and umbrella (x, z) placements. */
export function setBeachTowels(t: number[], u: number[]) { towels = t; umbrellas = u; cached = null; }
/**
 * Beach activity spots (cached; no allocation after the first call per City build):
 * towels x,z,yaw (lie along yaw: local +z = head end) | umbrellas x,z | courts x,z,yaw (net along local x, 16 m court along z)
 * | bars x,z,yaw (standing spot at the counter, facing yaw).
 */
export function beachSpots() {
  if (!cached) {
    const t = new Float32Array((towels.length / 4) * 3);
    for (let i = 0, j = 0; i < towels.length; i += 4, j += 3) { t[j] = towels[i]; t[j + 1] = towels[i + 1]; t[j + 2] = towels[i + 2]; }
    cached = { towels: t, umbrellas: new Float32Array(umbrellas), courts: new Float32Array(spots.courts), bars: new Float32Array(spots.bars) };
  }
  return cached;
}

let _towelMat: THREE.MeshStandardMaterial | null = null;
/** Beach towel: instance colour + per-towel pattern (stripes / border / two-tone / plain) from its position. One shared instance. */
export function towelMat(): THREE.MeshStandardMaterial {
  return _towelMat ??= hook(new THREE.MeshStandardMaterial({ roughness: 0.95 }), 'beach-towel-v2', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vTl; varying float vTs;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTl = position.xz;\n#ifdef USE_INSTANCING\nvTs = fract(instanceMatrix[3].x * 0.371 + instanceMatrix[3].z * 0.113);\n#else\nvTs = 0.0;\n#endif');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vTl; varying float vTs;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        { vec3 alt = mix(vec3(0.95, 0.94, 0.9), vec3(0.1, 0.2, 0.45), step(0.5, fract(vTs * 13.0)));
          float pat = vTs < 0.3 ? step(0.5, fract(vTl.y * 3.2)) : vTs < 0.55 ? step(0.36, abs(vTl.x)) + step(0.8, abs(vTl.y)) : vTs < 0.8 ? step(0.0, vTl.y) : 0.0;
          diffuseColor.rgb = mix(diffuseColor.rgb, alt, clamp(pat, 0.0, 1.0) * 0.85);
          diffuseColor.rgb *= 0.9 + 0.1 * hbN2(vTl * 40.0); }`);
  });
}

export function buildBeachLife(group: THREE.Group, world: RAPIER.World, lamps: THREE.Vector3[]) {
  const R = rng(0xbea4), big = new DressKit(256), small = new DressKit(256);
  spots.courts.length = 0; spots.bars.length = 0; cached = null;
  const solid = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z));
  // ---- pier platform (x PIER.x +-21, z ~696..758); keep x PIER.x +-5 clear for the stunt-ramp run-up, legs at +-11
  const px = PIER.x, Y = PIER_Y;
  const booths: [number, number, number][] = [[px - 18.4, 703, Math.PI / 2], [px - 18.4, 709, Math.PI / 2], [px - 18.4, 715, Math.PI / 2],
    [px + 18.4, 703, -Math.PI / 2], [px + 18.4, 709, -Math.PI / 2], [px - 18.4, 740, Math.PI / 2], [px - 18.4, 746, Math.PI / 2]];
  booths.forEach(([x, z, yaw], i) => booth(big, small, x, Y, z, yaw, i, R, solid));
  carousel(big, small, px + 14.5, Y, 746, solid);
  // festoons across the platform front (z 698) and over the booth rows
  for (const z of [698.5, 721]) festoon(small, px - 20.5, Y + 4.2, z, px + 20.5, Y + 4.2, z, 0.7, R);
  for (const s of [-1, 1]) for (const [za, zb] of [[699, 719], [736, 757]]) festoon(small, px + s * 20.5, Y + 4.0, za, px + s * 20.5, Y + 4.0, zb, 0.4, R);
  // ---- beach bars on the sand edge
  for (const bx of [-205, 455]) beachBar(big, small, bx, BEACH_Z + 9.5, R, solid, lamps);
  for (const [kx, kz, col] of BEACH_KIOSKS) kiosk(big, small, kx, kz, col, solid);
  // towels without an umbrella get a beach bag, flip-flops and sometimes a cooler (so none sits alone on the sand)
  for (let i = 0; i < towels.length; i += 4) {
    const tx = towels[i], tz = towels[i + 1], ty = towels[i + 2], fx = Math.sin(ty), fz = Math.cos(ty), rx = fz, rz = -fx;
    if (towels[i + 3] > 0.5) { if (R() < 0.45) picnic(small, tx, tz, ty, fx, fz, rx, rz, R); continue; }
    const bx = tx + fx * 1.15 + rx * 0.35, bz = tz + fz * 1.15 + rz * 0.35;
    small.lump(bx, terrainHeight(bx, bz) - 0.02, bz, 0.22, 0.14, 0.16, [0xe8403a, 0x2a8ad8, 0xf2c230, 0x30b090, 0xf27ab0][Math.floor(R() * 5)], ty + R());
    for (const s2 of [-1, 1]) { const px2 = tx + fx * 1.2 - rx * (0.3 + s2 * 0.07), pz2 = tz + fz * 1.2 - rz * (0.3 + s2 * 0.07); small.box(px2, terrainHeight(px2, pz2) + 0.005, pz2, 0.09, 0.02, 0.24, 0x1a1a1a, ty, 0, 4); }
    if (R() < 0.4) { const cx2 = tx - rx * 0.9, cz2 = tz - rz * 0.9; small.box(cx2, terrainHeight(cx2, cz2) - 0.02, cz2, 0.5, 0.36, 0.34, R() < 0.5 ? 0x2a6ad8 : 0xe8403a, ty); small.box(cx2, terrainHeight(cx2, cz2) + 0.34, cz2, 0.52, 0.06, 0.36, WHITE, ty); }
  }
  // ---- volleyball courts (net along x, court 16 m along z)
  for (const cx of COURT_X) {
    const cz = Math.min(BEACH_Z + 30, (BEACH_Z + shoreZ(cx)) / 2), y = terrainHeight(cx, cz);
    // rope boundary (white rope, blue corner markers) + see-through net: thin strands, white tape top and bottom
    for (const [ox, oz, w, d] of [[0, -8, 8.1, 0.07], [0, 8, 8.1, 0.07], [-4, 0, 0.07, 16], [4, 0, 0.07, 16]]) small.box(cx + ox, y + (cx > -164 && cx < 369 ? 0.07 : 0.005), cz + oz, w, 0.05, d, 0xf4f2ea, 0, 0, 1 | 2 | 4 | 16 | 32);
    for (const [ox, oz] of [[-4, -8], [4, -8], [-4, 8], [4, 8], [-4, 0], [4, 0]]) small.box(cx + ox, y, cz + oz, 0.2, 0.09, 0.2, 0x2a6ad8);
    for (let i = 0; i <= 38; i++) small.boxC(cx - 4.75 + i * 0.25, y + 2.0, cz, 0.012, 0.9, 0.012, 0x2a2c2e, 0, 0, 0, 0, 1 | 2 | 16 | 32);
    for (let j = 0; j < 6; j++) small.boxC(cx, y + 1.62 + j * 0.15, cz, 9.5, 0.012, 0.012, 0x2a2c2e, 0, 0, 0, 0, 4 | 8 | 16 | 32);
    small.boxC(cx, y + 1.55, cz, 9.6, 0.04, 0.02, WHITE);
    spots.courts.push(cx, cz, 0);
    for (const s of [-1, 1]) { small.prism(cx + s * 4.9, y - 0.3, cz, 0.06, 2.95, 0xd8d8d0, 6); world.createCollider(RAPIER.ColliderDesc.cylinder(1.4, 0.08).setTranslation(cx + s * 4.9, y + 1.25, cz)); }
    small.boxC(cx, y + 2.47, cz, 9.6, 0.07, 0.03, WHITE);
    small.lump(cx + 2.5 + R(), y + 0.11, cz + 3 + R() * 2, 0.11, 0.11, 0.11, 0xf2e23a);
  }
  const dress = sharedDressMaterial();
  const nBig = big.flush(group, 'beach-life', dress, 400, true), nSmall = small.flush(group, 'beach-life-small', dress, 180, false);
  return nBig + nSmall;
}

/** Picnic kit for an umbrella towel (basket, cooler, cups, blanket trim), merged into the small kit like every other beach prop. */
function picnic(k: DressKit, tx: number, tz: number, ty: number, fx: number, fz: number, rx: number, rz: number, R: () => number) {
  const bx = tx - fx * 1.25 + rx * 0.35, bz = tz - fz * 1.25 + rz * 0.35, by = terrainHeight(bx, bz);
  k.lump(bx, by - 0.02, bz, 0.28, 0.18, 0.22, [0xc9a86a, 0xd86a4a, 0x4a9ad8, 0x7ac74f][Math.floor(R() * 4)], ty + R());
  const cx2 = tx - fx * 1.0 - rx * 0.6, cz2 = tz - fz * 1.0 - rz * 0.6, cy = terrainHeight(cx2, cz2);
  k.box(cx2, cy - 0.02, cz2, 0.46, 0.34, 0.32, R() < 0.5 ? 0x2a6ad8 : 0xe8403a, ty);
  k.box(cx2, cy + 0.32, cz2, 0.48, 0.05, 0.34, WHITE, ty);
  for (const s of [-1, 1]) { const ux = tx + fx * 0.9 + rx * s * 0.4, uz = tz + fz * 0.9 + rz * s * 0.4; k.lump(ux, terrainHeight(ux, uz) - 0.01, uz, 0.05, 0.09, 0.05, [0xfff2c8, 0xff6a4a, 0x6ad8ff][Math.floor(R() * 3)]); }
  k.boxC(tx - fx * 0.4 + rx * 0.55, terrainHeight(tx, tz) + 0.015, tz - fz * 0.4 + rz * 0.55, 0.7, 0.02, 0.5, 0xf2e23a, ty);
}

type Solid = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => unknown;

/** Midway game booth facing local +z (yaw), back to the rail. */
function booth(big: DressKit, small: DressKit, x: number, y: number, z: number, yaw: number, i: number, R: () => number, solid: Solid) {
  const cs = Math.cos(yaw), sn = Math.sin(yaw), P = (a: number, b: number): [number, number] => [x + a * cs + b * sn, z - a * sn + b * cs];
  const tone = [RED, 0x2a6ad8, 0x1f9a6a, 0xe8a020][i % 4];
  const [bx, bz] = P(0, -0.6); big.box(bx, y, bz, 3.4, 2.5, 1.2, tone, yaw);                         // back wall + prize shelves
  for (const s of [-1, 1]) { const [sx, sz] = P(s * 1.65, 0.2); big.box(sx, y, sz, 0.1, 2.5, 2.4, WHITE, yaw); }
  const [cx, cz] = P(0, 1.3); big.box(cx, y, cz, 3.4, 1.05, 0.25, WHITE, yaw);                          // counter
  for (let k = 0; k < 6; k++) {                                                                         // striped awning
    const [ax, az] = P(-1.45 + k * 0.58, 1.3); big.boxC(ax, y + 2.75, az, 0.58, 0.05, 1.6, k % 2 ? WHITE : tone, yaw, 0.32);
  }
  const [gx, gz] = P(0, 2.05); small.boxC(gx, y + 3.05, gz, 3.2, 0.42, 0.06, 0xfff2c8, yaw, 0, 0, 1.4);  // lit header
  for (let k = 0; k < 8; k++) { const [lx, lz] = P(-1.6 + k * 0.46, 2.1); small.lump(lx, y + 2.48, lz, 0.06, 0.06, 0.06, BULB[(k + i) % BULB.length], 0, 2.2); }
  for (let k = 0; k < 10; k++) {                                                                        // plush prizes on the shelves
    const [qx, qz] = P(-1.4 + (k % 5) * 0.7, -0.02), qy = y + 1.25 + Math.floor(k / 5) * 0.55;
    small.lump(qx, qy, qz, 0.18, 0.2, 0.15, [0xff6aa8, 0x6ad8ff, 0xffe46a, 0xa8ff8a, 0xffffff][Math.floor(R() * 5)], R() * 6);
  }
  const [lx, lz] = P(0, 0.4); small.boxC(lx, y + 2.35, lz, 2.8, 0.06, 0.2, 0xfff2c8, yaw, 0, 0, 1.2);   // inner strip light
  const ax = Math.abs(cs) > 0.5 ? 1.7 : 1.3, az = Math.abs(cs) > 0.5 ? 1.3 : 1.7;
  const [ox, oz] = P(0, 0.2); solid(ox, y, oz, ax, 1.25, az);
}

/** Small carousel: deck, centre column, horses on poles, tiered striped canopy with bulb rings. */
export function carousel(big: DressKit, small: DressKit, x: number, y: number, z: number, solid: Solid) {
  big.prism(x, y, z, 4.4, 0.35, 0x8a1a2a, 20);
  if (!IS_MOBILE) { // wooden horses, mirror drum and tent roof (CarouselModel.ts)
    const H = 3.45, at = new THREE.Matrix4(), coats = [0xffffff, 0xf0dcc0, 0xc9ccd2, 0xd9a878], cloth = [0xc23a34, 0x2f7f7c, 0x2f5fa8, 0x7a4a9a, 0xd98a2a], body = horseBody(), tack = horseTack(), deck = carouselTurning(4.2, 3.05, 8, H), roof = carouselRoof(4.8, 1.9, 16);
    for (const g of deck) big.put(g, at.makeTranslation(x, y + 0.35, z)); for (const g of roof) big.put(g, at.makeTranslation(x, y + 0.4 + H, z));
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2; at.makeRotationY(a + Math.PI / 2).setPosition(x + Math.sin(a) * 3.05, y + 1.36 + 0.2 * Math.sin(i * 1.7), z + Math.cos(a) * 3.05);
      for (const g of body) big.put(g, at, coats[i % 4]); for (const g of tack) big.put(g, at, cloth[i % 5]);
    }
    for (const g of [...body, ...tack, ...deck, ...roof]) g.dispose();
    for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2; small.lump(x + Math.cos(a) * 4.92, y + 3.86, z + Math.sin(a) * 4.92, 0.07, 0.07, 0.07, BULB[i % BULB.length], 0, 2.2); }
    solid(x, y, z, 3.6, 2.0, 3.6); return;
  }
  big.prism(x, y + 0.35, z, 0.9, 3.4, 0xe8c890, 12);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2, r = 3.3, hx = x + Math.cos(a) * r, hz = z + Math.sin(a) * r, h = 0.95 + 0.25 * Math.sin(i * 1.7);
    small.prism(hx, y + 0.35, hz, 0.035, 3.0, 0xd8b048, 6);
    small.lump(hx, y + 0.35 + h, hz, 0.55, 0.3, 0.16, i % 2 ? WHITE : 0xd8a878, -a + Math.PI / 2);      // horse body
    small.lump(hx + Math.cos(a + Math.PI / 2) * 0.45, y + 0.6 + h, hz + Math.sin(a + Math.PI / 2) * 0.45, 0.16, 0.3, 0.12, i % 2 ? WHITE : 0xd8a878, -a);
  }
  for (let t = 0; t < 3; t++) big.prism(x, y + 3.75 + t * 0.45, z, 4.8 - t * 1.6, 0.45, t % 2 ? WHITE : RED, 20);
  big.prism(x, y + 5.1, z, 0.25, 0.8, 0xd8b048, 8);
  for (let i = 0; i < 28; i++) { const a = (i / 28) * Math.PI * 2; small.lump(x + Math.cos(a) * 4.85, y + 3.72, z + Math.sin(a) * 4.85, 0.07, 0.07, 0.07, BULB[i % BULB.length], 0, 2.2); }
  small.prism(x, y + 3.55, z, 4.75, 0.12, 0xfff2c8, 20, 1.2); // lit canopy rim
  solid(x, y, z, 3.6, 2.0, 3.6);
}

/** Sagging string of coloured bulbs (emissive) on a thin dark cable. */
function festoon(k: DressKit, ax: number, ay: number, az: number, bx: number, by: number, bz: number, sag: number, R: () => number) {
  const len = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(len / 1.2));
  for (let i = 0; i <= n; i++) {
    const t = i / n, y = ay + (by - ay) * t - sag * 4 * t * (1 - t) * Math.max(1, len / 14);
    k.lump(ax + (bx - ax) * t, y - 0.08, az + (bz - az) * t, 0.07, 0.09, 0.07, BULB[Math.floor(R() * BULB.length)], 0, 2.2);
  }
}

/** Small beach kiosk (3.6 x 2.6 m) with a striped awning over the counter; the counter faces -z, to the promenade. */
function kiosk(big: DressKit, small: DressKit, x: number, z: number, col: number, solid: Solid) {
  const y = Math.max(terrainHeight(x - 1.8, z), terrainHeight(x + 1.8, z), terrainHeight(x, z - 1.3)) + 0.05;
  big.box(x, y - 0.3, z, 4.2, 0.42, 3.2, 0x9a8a72);                                                     // plank floor
  big.box(x, y + 0.12, z + 1.2, 3.6, 2.5, 0.12, WHITE);                                                 // back
  for (const s of [-1, 1]) big.box(x + s * 1.75, y + 0.12, z, 0.12, 2.5, 2.5, WHITE);
  big.box(x, y + 0.12, z - 1.2, 3.6, 1.0, 0.14, col);                                                   // counter
  big.box(x, y + 1.12, z - 1.3, 3.8, 0.07, 0.5, 0xd8c8a8);
  big.box(x, y + 2.62, z, 4.0, 0.14, 2.9, WHITE);                                                       // roof
  for (let k = 0; k < 7; k++) big.boxC(x - 1.71 + k * 0.57, y + 2.42, z - 1.85, 0.57, 0.05, 1.2, k % 2 ? WHITE : col, 0, -0.35); // awning
  small.boxC(x, y + 2.95, z - 1.35, 2.6, 0.45, 0.08, col); small.boxC(x, y + 2.95, z - 1.4, 2.2, 0.2, 0.04, 0xfff2c8, 0, 0, 0, 1.2);
  for (let k = 0; k < 8; k++) small.box(x - 1.4 + k * 0.4, y + 1.5, z + 1.05, 0.16, 0.3, 0.14, [0x2a8a4a, 0xe8c060, 0xd84a5a, 0xe8e0d0][k % 4]);
  small.box(x, y + 1.44, z + 1.05, 3.3, 0.05, 0.22, WOOD);
  solid(x, y - 0.3, z, 2.1, 1.5, 1.5);
}

/** Beach bar: decking, posts, double-pitch thatch, counter, stools, back bar shelf, neon sign, string lights. */
function beachBar(big: DressKit, small: DressKit, x: number, z: number, R: () => number, solid: Solid, lamps: THREE.Vector3[]) {
  const y = Math.max(terrainHeight(x - 4, z), terrainHeight(x + 4, z), terrainHeight(x, z + 3)) + 0.05;
  big.box(x, y - 0.4, z, 9, 0.6, 6.5, 0x9a7a56);                                                        // deck
  for (const [a, b] of [[-4.2, -3], [4.2, -3], [-4.2, 3], [4.2, 3]]) big.prism(x + a, y + 0.2, z + b, 0.12, 2.9, DARKWOOD, 6);
  for (const s of [-1, 1]) big.boxC(x, y + 3.45, z + s * 1.75, 10, 0.35, 3.9, THATCH, 0, s * 0.42);     // thatch
  big.box(x, y + 3.95, z, 10, 0.2, 0.4, 0x8a7040);
  big.box(x, y + 0.2, z - 2.5, 7.6, 2.2, 0.3, WOOD);                                                    // back bar
  for (let k = 0; k < 14; k++) small.box(x - 3.2 + k * 0.48, y + 1.45, z - 2.25, 0.12, 0.3, 0.12, [0x2a8a4a, 0xc8a060, 0x8a2a3a, 0xe8e0d0][k % 4], 0, 0.15);
  big.box(x, y + 0.2, z + 1.4, 7.0, 1.05, 0.7, WOOD);                                                   // counter
  big.box(x, y + 1.25, z + 1.4, 7.4, 0.08, 0.9, 0xd8c8a8);
  for (let k = 0; k < 6; k++) { const sx = x - 3 + k * 1.2; small.prism(sx, y + 0.2, z + 2.5, 0.04, 0.75, 0x2a2c30, 5); small.prism(sx, y + 0.95, z + 2.5, 0.2, 0.06, RED, 10); spots.bars.push(sx + 0.6, z + 2.3, Math.PI); }
  small.boxC(x, y + 2.7, z + 3.3, 3.6, 0.5, 0.08, 0xff4aa8, 0, 0, 0, 2.2);                              // neon sign
  small.boxC(x, y + 2.7, z + 3.26, 3.8, 0.62, 0.04, 0x1a1a1e);
  festoon(small, x - 4.4, y + 2.9, z + 3.1, x + 4.4, y + 2.9, z + 3.1, 0.25, R);
  small.boxC(x, y + 2.95, z, 6, 0.05, 0.15, 0xfff0c8, 0, 0, 0, 1.4);                                    // under-thatch strip
  solid(x, y + 0.2, z - 2.5, 3.8, 1.1, 0.15); solid(x, y + 0.2, z + 1.4, 3.5, 0.6, 0.35); solid(x, y - 0.4, z, 4.5, 0.3, 3.25);
  lamps.push(new THREE.Vector3(x, y + 3.2, z + 1.5));
}
