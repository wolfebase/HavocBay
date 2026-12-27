/**
 * Room courts: about fifty walk-in buildings stand where the city plan also puts houses, so their halls were full of walls. Here the
 * houses give way, and the skyline stays: a house over a hall is lifted onto columns. Its walls begin above the hall's roof on a
 * plain slab, everything above (windows, roof, what stands on the roof) keeps its place. A house that is too low for that is cut
 * back at the hall, or goes when nothing useful would be left.
 * The street dressing is still made for the old plan (same random numbers) and only the pieces in the open space are left out
 * (BuildClip.ts), so nothing else in the city moves. Off: ?roomcourts=0
 * Which halls need it, and proof that one can go in: node tools/room-doors.mjs
 */
import type * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Part, Plan } from './BlockPlan';
import { DressKit, sharedDressMaterial } from './DressKit';
import { BLOCK, SIDEWALK, SLAB, blockCentre } from './Layout';
import { roofRoutes } from './RoofRoutes';

/** hall: name, x0, x1, z0, z1, top of its roof, door x, z and outward normal */
type Court = [string, number, number, number, number, number, number, number, number, number];
export const COURTS: Court[] = [
  ['RoomLibrary', 30, 52, 198.5, 211.5, 4.0, 41, 198.5, 0, -1],
  ['RoomMuseum', 29, 53, 116.5, 129.5, 4.4, 41, 116.5, 0, -1],
  ['RoomSchool', -52, -30, 116, 130, 3.8, -41, 116, 0, -1],
  ['RoomMall', 104, 142, 109, 137, 9.6, 123, 137, 0, 1],
  ['RoomOffice', 31, 51, 33, 49, 7.1, 41, 49, 0, 1],
  ['RoomCasino', 113, 133, 33, 49, 4.0, 123, 33, 0, -1],
  ['RoomCinema', 193, 217, -48, -34, 4.4, 205, -34, 0, 1],
  ['RoomArcade', 112, 134, -129.5, -116.5, 3.8, 112, -123, -1, 0],
  ['RoomSupermarket', -218, -192, 115, 131, 4.7, -205, 115, 0, -1],
  ['RoomGym', -132, -114, 35, 47, 3.8, -123, 35, 0, -1],
  ['ArtHeist', -51, -31, -130, -116, 4.2, -41, -130, 0, -1],
  ['RoomRadio', -51, -31, -111, -99, 3.8, -41, -111, 0, -1],
  ['RoomGelateria', 115, 131, 199.5, 210.5, 3.6, 123, 199.5, 0, -1],
  ['RoomAquarium', 193, 217, 363, 375, 4.4, 205, 375, 0, 1],
  ['RoomBoutique', 195, 215, 35, 47, 3.8, 205, 35, 0, -1],
  ['RoomConservatory', -463, -439, 280, 294, 3.8, -451, 280, 0, -1],
  ['RoomDiveShop', -296, -278, 281, 293, 3.8, -287, 281, 0, -1],
  ['RoomDojo', -51, -31, 281, 293, 3.8, -41, 281, 0, -1],
  ['RoomEscape', 112, 134, 280.5, 293.5, 3.8, 123, 280.5, 0, -1],
  ['RoomFightClub', -133, -113, 281, 293, 3.8, -123, 281, 0, -1],
  ['RoomFirehall', -299, -275, 198, 212, 4.4, -287, 198, 0, -1],
  ['RoomFurnitureHall', -300, -274, -48, -34, 4.2, -287, -48, 0, -1],
  ['RoomGlasshouse', 195, 215, 199, 211, 3.8, 205, 199, 0, -1],
  ['RoomGraffitiGallery', -215, -195, 281, 293, 3.8, -205, 281, 0, -1],
  ['RoomHammam', 31, 51, 280.5, 293.5, 3.8, 41, 280.5, 0, -1],
  ['RoomHardware', -381, -357, 116, 130, 3.8, -369, 116, 0, -1],
  ['RoomMagicTheatre', -216, -194, 362.5, 375.5, 4.6, -205, 375.5, 0, 1],
  ['RoomPawnShop', 278, 296, 117, 129, 3.8, 287, 117, 0, -1],
  ['RoomPetHotel', 194, 216, 280.5, 293.5, 3.6, 205, 280.5, 0, -1],
  ['RoomPlanetarium', -133, -113, 198, 212, 6.2, -123, 198, 0, -1],
  ['RoomRecordingStudio', 112, 134, 362.5, 375.5, 3.8, 123, 362.5, 0, -1],
  ['RoomRecordShop', 278, 296, 35, 47, 4.0, 287, 35, 0, -1],
  ['RoomSailingSchool', 360, 378, 281, 293, 3.8, 369, 293, 0, 1],
  ['RoomShakeLab', -380, -358, 280.5, 293.5, 3.8, -369, 280.5, 0, -1],
  ['RoomSoapworks', -133, -113, -47, -35, 3.6, -123, -47, 0, -1],
  ['RoomSurfSchool', 32, 50, 363, 375, 3.8, 41, 375, 0, 1],
  ['RoomTattooBarber', 116, 130, -46, -36, 3.8, 123, -46, 0, -1],
  ['RoomTraumaCentre', 191, 219, -213, -197, 4.4, 205, -213, 0, -1],
  ['RoomApartments', 34, 48, -47, -35, 30.7, 41, -35, 0, 1],
  ['RoomTowerAtrium', 273, 301, 195, 215, 22.3, 287, 195, 0, -1],
  ['RoomDeptStore', 109, 137, -213, -197, 14.2, 123, -213, 0, -1],
  ['RoomNewsroom', -216, -194, -47.5, -34.5, 4.0, -205, -47.5, 0, -1],
  ['RoomShootingRange', -211, -189, 198.5, 211.5, 4.4, -189, 210.3, 1, 0],
  ['RoomBaths', -53, -29, -212, -198, 3.8, -41, -212, 0, -1],
  ['RoomBookshopSpeakeasy', 440, 462, -211, -199, 4.0, 451, -211, 0, -1],
  ['RoomChandlery', 358, 380, 362.5, 375.5, 4.0, 369, 375.5, 0, 1],
  ['RoomCustomsHouse', -463, -439, -212, -198, 3.8, -451, -212, 0, -1],
  ['RoomIceRink', 272, 302, -49, -33, 4.4, 287, -49, 0, -1],
  ['RoomRollerRink', 356, 382, 198, 212, 3.8, 369, 198, 0, -1],
  ['RoomSeedVault', -379, -359, 445, 457, 3.8, -369, 445, 0, -1],
  ['RoomSportsHall', 357, 381, 116, 130, 4.4, 369, 116, 0, -1],
  ['RoomTideLab', -52, -30, 199, 211, 3.8, -41, 199, 0, -1],
  ['RoomCivic police', 94, 108, -150, -140, 3.8, 101, -150, 0, -1],
  ['RoomBowling', -137, -109, 116, 130, 4.2, -123, 130, 0, 1], // a market stood in the hall
  // container yards: the stacks give way (Docks.ts asks onCourt) and the fence has a gate at the door
  ['RoomBusDepot', -381, -357, -48, -34, 3.8, -369, -48, 0, -1],
  ['RoomFishMarket', -299, -275, 34, 48, 4.0, -287, 34, 0, -1],
  ['RoomMint', -381, -357, -211.5, -198.5, 3.8, -369, -211.5, 0, -1],
  ['RoomPaintball', -382, -356, -130, -116, 4.4, -369, -130, 0, -1],
  ['RoomSaltworks', -462, -440, 116.5, 129.5, 3.8, -451, 116.5, 0, -1],
  ['RoomSmokehouse', -461, -441, 199, 211, 3.8, -451, 199, 0, -1],
];
const on = new URLSearchParams(globalThis.location?.search ?? '').get('roomcourts') !== '0';
const AIR = 1.2, OVER = 0.8, SLAB_H = 0.4, STOREY = 2.4, /** halls with upper floors: the houses go round them */ TALL = 10, EDGE = BLOCK / 2 - SIDEWALK;

interface Box { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number }
interface Lifted { x: number; z: number; w: number; d: number; y: number; color: number; round: boolean }
let open: Box[] = [], lifted: Lifted[] = [], ways: Box[] = [];
/** what openCourts() did, for tools: name of the hall, what happened, old size */
export const COURT_LOG: { hall: string; what: 'lifted' | 'cut' | 'gone'; x: number; z: number; w: number; d: number; h: number }[] = [];

/** the houses as they are built; same order and number as plan.parts (a house that goes is 1 cm small, deep in the ground) */
export function openCourts(plan: Plan): Part[] {
  open = []; lifted = []; ways = []; COURT_LOG.length = 0;
  const out = plan.parts.map((p) => ({ ...p }));
  if (!on) return out;
  for (const c of COURTS) {
    const [hall, x0, x1, z0, z1, top, dx, dz, nx, nz] = c, bx = blockCentre(Math.floor(dx / 82)), bz = blockCentre(Math.floor(dz / 82)), y = top + OVER;
    // from the door 4 m out, then to the pavement on the door's side
    const far = nx ? bx + nx * (EDGE + 1) : bz + nz * (EDGE + 1);
    const way: Box = nx ? { x0: Math.min(dx, far), x1: Math.max(dx, far), z0: dz - 2.5, z1: dz + 2.5, y0: 0, y1: y } : { x0: dx - 2.5, x1: dx + 2.5, z0: Math.min(dz, far), z1: Math.max(dz, far), y0: 0, y1: y };
    ways.push(way); open.push({ x0: x0 - 0.6, x1: x1 + 0.6, z0: z0 - 0.6, z1: z1 + 0.6, y0: 0, y1: y });
    const over = (p: Part, b: { x0: number; x1: number; z0: number; z1: number }, m: number) => p.x - p.w / 2 < b.x1 + m && p.x + p.w / 2 > b.x0 - m && p.z - p.d / 2 < b.z1 + m && p.z + p.d / 2 > b.z0 - m;
    const extra: Part[] = [];
    for (const p of out) {
      if (p.y0 > 1 || p.h < 0.1 || Math.abs(p.x - bx) > 41 || Math.abs(p.z - bz) > 41 || !(over(p, { x0, x1, z0, z1 }, AIR) || over(p, way, 0))) continue;
      const old = { x: p.x, z: p.z, w: p.w, d: p.d, h: p.h };
      if (top < TALL && p.y0 + p.h - y >= STOREY) {
        open.push({ x0: p.x - p.w / 2 - AIR, x1: p.x + p.w / 2 + AIR, z0: p.z - p.d / 2 - AIR, z1: p.z + p.d / 2 + AIR, y0: 0, y1: y - 0.3 });
        lifted.push({ x: p.x, z: p.z, w: p.w, d: p.d, y, color: p.color, round: p.round });
        p.h -= y - p.y0; p.y0 = y; p.shop = false; COURT_LOG.push({ hall, what: 'lifted', ...old }); continue;
      }
      // too low: the house stays beside and behind the hall (up to a few pieces of 5 m and more), its ground at the hall is free
      type R = [number, number, number, number]; let keep: R[] = [[p.x - p.w / 2, p.x + p.w / 2, p.z - p.d / 2, p.z + p.d / 2]]; const whole = keep[0], gone: R[] = [];
      for (const h of [[x0 - AIR, x1 + AIR, z0 - AIR, z1 + AIR], [way.x0, way.x1, way.z0, way.z1]]) keep = keep.flatMap((r): R[] => {
        const [u0, u1, v0, v1] = [Math.max(r[0], h[0]), Math.min(r[1], h[1]), Math.max(r[2], h[2]), Math.min(r[3], h[3])]; if (u0 >= u1 || v0 >= v1) return [r];
        gone.push([u0, u1, v0, v1]); return [[r[0], u0, r[2], r[3]], [u1, r[1], r[2], r[3]], [u0, u1, r[2], v0], [u0, u1, v1, r[3]]];
      });
      const ok = (r: R) => !p.round && r[1] - r[0] >= 5 && r[3] - r[2] >= 5; gone.push(...keep.filter((r) => !ok(r) && r[1] > r[0] && r[3] > r[2])); keep = keep.filter(ok).sort((q, r) => (r[1] - r[0]) * (r[3] - r[2]) - (q[1] - q[0]) * (q[3] - q[2]));
      for (const g of gone) { const o = (i: number, s: number) => g[i] + (Math.abs(g[i] - whole[i]) < 0.01 ? s * AIR : -s * 0.1); open.push({ x0: o(0, -1), x1: o(1, 1), z0: o(2, -1), z1: o(3, 1), y0: 0, y1: 1e3 }); }
      const set = (q: Part, r: R) => { q.x = (r[0] + r[1]) / 2; q.w = r[1] - r[0]; q.z = (r[2] + r[3]) / 2; q.d = r[3] - r[2]; return q; };
      for (const r of keep.slice(1)) extra.push(set({ ...p }, r));
      if (keep[0]) set(p, keep[0]); else { p.w = p.d = p.h = 0.01; p.y0 = -50; p.roof = 0; p.top = false; }
      COURT_LOG.push({ hall, what: keep[0] ? 'cut' : 'gone', ...old });
    }
    out.push(...extra); // after all others: the numbers of the old houses stay
  }
  return out;
}

/** true where the dressing of the old walls and yards must not be built */
export const inCourt = (x: number, y: number, z: number) => open.some((b) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && y > b.y0 - 1 && y < b.y1) || ways.some((b) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && y < b.y1 && y > 0);

/** true where a container stack (x0..x1, z0..z1) would stand in a hall or in front of its door */
export const onCourt = (x0: number, x1: number, z0: number, z1: number) => [...open, ...ways].some((b) => x1 > b.x0 && x0 < b.x1 && z1 > b.z0 && z0 < b.z1);

/** the 12 triangles of a box whose corner q is (x: bit 0, y: bit 1, z: bit 2), seen from outside */
const BOX_TRIS = [0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6];
const shade = (c: number, f: number) => [16, 8, 0].reduce((o, s) => o | (Math.min(255, Math.round(((c >> s) & 255) * f)) << s), 0);
/** the open ground floor of a lifted house: slab, lit ceiling, columns in the colour of the house, a shop band round the edge, some glazed bays */
export function buildUndercrofts(group: THREE.Group, world: RAPIER.World, parts: Part[]) {
  if (!lifted.length) return;
  // one fixed triangle mesh per block, not a box each: Rapier spends time on every collider in every step, also on walls nobody touches
  const blocks = new Map<string, { v: number[]; i: number[] }>(), solid = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => {
    const key = `${Math.floor(x / 82)},${Math.floor(z / 82)}`; let b = blocks.get(key); if (!b) blocks.set(key, (b = { v: [], i: [] }));
    const n = b.v.length / 3; for (let q = 0; q < 8; q++) b.v.push(x + (q & 1 ? hx : -hx), y + (q & 2 ? hy : -hy), z + (q & 4 ? hz : -hz)); for (const q of BOX_TRIS) b.i.push(n + q);
  };
  const k = new DressKit(128), feet: [number, number][] = [], done: [number, number][] = [], HALF = 0.55;
  for (const r of roofRoutes()) for (let i = 0; i < r.nodes.length; i += 3) if (r.nodes[i + 1] < 1.5) feet.push([r.nodes[i], r.nodes[i + 2]]);
  const halls = COURTS.map(([, x0, x1, z0, z1]) => ({ x0, x1, z0, z1 })), near = (x: number, z: number, b: { x0: number; x1: number; z0: number; z1: number }, m: number) => x > b.x0 - m && x < b.x1 + m && z > b.z0 - m && z < b.z1 + m;
  const clear = (x: number, z: number, hall: number, way: number, foot: number) => !halls.some((b) => near(x, z, b, hall)) && !ways.some((b) => near(x, z, b, way)) && !feet.some((f) => Math.hypot(f[0] - x, f[1] - z) < foot)
    && !parts.some((p) => p.y0 < 1 && p.h > 0.1 && Math.abs(x - p.x) < p.w / 2 + HALF && Math.abs(z - p.z) < p.d / 2 + HALF);
  const stands = (x: number, z: number) => clear(x, z, HALF + 0.75, HALF + 0.1, 2.4) && !done.some((f) => Math.hypot(f[0] - x, f[1] - z) < 3.2);
  for (const l of lifted) {
    const under = l.y - SLAB_H, H = under - SLAB, dark = shade(l.color, 0.45), x0 = l.x - l.w / 2, x1 = l.x + l.w / 2, z0 = l.z - l.d / 2, z1 = l.z + l.d / 2;
    if (l.round) k.prism(l.x, under, l.z, l.w / 2 + 0.12, SLAB_H, dark, 24); else { k.box(l.x, under, l.z, l.w + 0.24, SLAB_H, l.d + 0.24, dark); k.boxC(l.x, under - 0.02, l.z, l.w - 0.3, 0.02, l.d - 0.3, 0xefe6d6, 0, 0, 0, 0.22, 8); }
    solid(l.x, under + SLAB_H / 2, l.z, l.w / 2, SLAB_H / 2, l.d / 2);
    const column = (x: number, z: number) => {
      done.push([x, z]); k.box(x, SLAB, z, 2 * HALF, H, 2 * HALF, l.color); k.box(x, SLAB, z, 2 * HALF + 0.16, 0.6, 2 * HALF + 0.16, dark); k.box(x, under - 0.45, z, 2 * HALF + 0.3, 0.45, 2 * HALF + 0.3, dark);
      solid(x, SLAB + H / 2, z, HALF, H / 2, HALF);
    };
    const nx = Math.max(1, Math.round((l.w - 1) / 8.5)), nz = Math.max(1, Math.round((l.d - 1) / 8.5)), e = HALF + 0.05;
    // edges first: a column that cannot stand on its place moves along the edge
    const edges: [number, number, number, number, number, number][] = [[x0, z0, 1, 0, l.w, nx], [x0, z1, 1, 0, l.w, nx], [x0, z0, 0, 1, l.d, nz], [x1, z0, 0, 1, l.d, nz]];
    edges.forEach(([ax, az, ux, uz, len, n], side) => {
      const ix = side === 3 ? -e : side === 2 ? e : 0, iz = side === 1 ? -e : side === 0 ? e : 0, at = (t: number): [number, number] => [ax + ux * t + ix, az + uz * t + iz], had: number[] = [];
      if (l.round) { for (let i = 0; i < 3; i++) { const a = (side * 3 + i) * Math.PI / 6, r = l.w / 2 - e; if (stands(l.x + Math.cos(a) * r, l.z + Math.sin(a) * r)) column(l.x + Math.cos(a) * r, l.z + Math.sin(a) * r); } return; }
      for (let i = 0; i <= n; i++) for (const o of [0, 1.2, -1.2, 2.4, -2.4, 3.6, -3.6]) {
        const t = e + i * (len - 2 * e) / n + o; if (t < e - 0.01 || t > len - e + 0.01) continue; const [x, z] = at(t);
        if (done.some((f) => Math.hypot(f[0] - x, f[1] - z) < 0.1)) { had.push(t); break; }
        if (stands(x, z)) { column(x, z); had.push(t); break; }
      }
      // the band with its light, not through a hall
      const ox = side === 2 ? -0.14 : side === 3 ? 0.14 : 0, oz = side === 0 ? -0.14 : side === 1 ? 0.14 : 0, on1 = (t: number) => { const x = ax + ux * t, z = az + uz * t; return !halls.some((b) => near(x, z, b, 0.4)); };
      for (let a = 0; a < len - 0.05;) {
        if (!on1(a)) { a += 0.25; continue; } let b = a; while (b < len && on1(Math.min(len, b + 0.25))) b += 0.25; b = Math.min(len, Math.max(b, a + 0.25)); const m = (a + b) / 2, L = b - a, x = ax + ux * m + ox, z = az + uz * m + oz;
        k.box(x, under - 0.6, z, ux ? L : 0.36, 0.78, uz ? L : 0.36, dark); k.box(x + ox * 1.35, under - 0.32, z + oz * 1.35, ux ? L : 0.04, 0.1, uz ? L : 0.04, 0xffd9a0, 0, 1.1); a = b + 0.01;
      }
      // every second bay on a street is a glazed front
      const street = Math.abs(side < 2 ? az - blockCentre(Math.floor(az / 82)) : ax - blockCentre(Math.floor(ax / 82))) > EDGE - 4; had.sort((p, q) => p - q);
      if (street) for (let i = 0; i + 1 < had.length; i += 2) {
        const a = had[i] + HALF, b = had[i + 1] - HALF, L = b - a, [x, z] = at((a + b) / 2); if (L < 3 || L > 11) continue;
        let free = true; for (let t = a; t <= b + 0.01; t += L / 12) { const q = at(t); free &&= clear(q[0], q[1], 1.6, 1.2, 1.8); } if (!free) continue;
        const box = (y: number, h: number, d: number, c: number, glow = 0) => k.box(x, y, z, ux ? L : d, h, uz ? L : d, c, 0, glow);
        box(SLAB, 0.55, 0.4, dark); box(SLAB + 0.55, H - 1.55, 0.12, 0x27343c, 0.35); box(under - 1, 0.45, 0.4, l.color);
        for (let j = 1; j < Math.round(L / 1.8); j++) { const q = at(a + j * L / Math.round(L / 1.8)); k.box(q[0], SLAB + 0.55, q[1], ux ? 0.08 : 0.2, H - 1.55, uz ? 0.08 : 0.2, dark); }
        solid(x, SLAB + H / 2, z, ux ? L / 2 : 0.2, H / 2, uz ? L / 2 : 0.2);
      }
    });
    if (!l.round) for (let i = 1; i < nx; i++) for (let j = 1; j < nz; j++) { const x = x0 + i * l.w / nx, z = z0 + j * l.d / nz; if (stands(x, z)) column(x, z); }
    for (let x = x0 + 3; x < x1 - 1; x += 7) for (let z = z0 + 3; z < z1 - 1; z += 7) if (!halls.some((b) => near(x, z, b, 0.2))) k.box(x, under - 0.09, z, 1.6, 0.07, 0.22, 0xffe2b0, 0, 0.9);
  }
  for (const b of blocks.values()) world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(b.v), new Uint32Array(b.i)));
  k.flush(group, 'undercrofts', sharedDressMaterial(), 420, true);
}
