/**
 * Starlite Diner (raised floor inside the railcar, real windows, chrome-edged counter + stools, back bar with coffee
 * machines / shake mixer / pie case, piped red booths, pendants, neon + menu boards) and Pelican Pantry (gas-station
 * convenience store: painted walls, tiled ceiling with light panels, gondolas of labelled goods, lit coolers with bottles
 * behind glass, counter with register + lottery + rack, menu board, logo wall, coffee / slush bar). Each <= ~25k tris.
 */
import * as THREE from 'three';
import { Room, glassMaterial, doorMaterial, pane, glowPanel } from './Interiors';
import { canvasTex } from './Materials';
import type { RuralCtx } from './RuralWorld';

const CREAM = 0xe8dcc0, CHROME = 0xc8ccd0, RED = 0xb0202a, DARK = 0x202224, PAINT = 0xf2efe8;

/** Diner: body base y (exterior), floor raised 0.9 m inside; vestibule on the -z side with a swing door. */
export function dinerInterior(c: RuralCtx, cx: number, cz: number, L: number, R: number, y: number) {
  const r = new Room('Starlite Diner', c.world, c.group, 0xffd2a0), k = r.kit, a = r.atlas;
  const yi = y + 0.9, IX = L / 2 - 0.1, IZ = R - 0.1, top = y + 3.38;
  for (let x = -IX; x < IX - 0.01; x += 0.5) for (let z = -IZ; z < IZ - 0.01; z += 0.5) {
    const i = Math.round((x + IX) / 0.5) + Math.round((z + IZ) / 0.5);
    k.box(cx + x + 0.25, yi - 0.02, cz + z + 0.25, 0.5, 0.02, 0.5, i % 2 ? 0x1a1a1c : 0xf0ece4, 0, 0, 4);
  }
  // lower walls (cream + red stripe + chrome rail), window sills / headers, end walls, ceiling with neon cove
  for (const [x0, x1] of [[-IX, -0.75], [0.75, IX]]) r.wallX(cx + x0, cx + x1, cz - IZ + 0.02, yi, yi + 1.4, CREAM, 1);
  r.wallX(cx - IX, cx + IX, cz + IZ - 0.02, yi, yi + 1.4, CREAM, -1);
  for (const s of [-1, 1]) {
    k.box(cx, yi + 1.34, cz + s * (IZ - 0.08), 2 * IX, 0.06, 0.1, CHROME);
    k.box(cx, yi + 0.86, cz + s * (IZ - 0.05), 2 * IX, 0.1, 0.03, RED);
    k.box(cx, yi + 1.4, cz + s * (IZ - 0.02), 2 * IX, 0.04, 0.2, CHROME);
    k.box(cx, yi + 2.46, cz + s * (IZ - 0.02), 2 * IX, 0.06, 0.16, CHROME);
    r.wallZ(cz - IZ, cz + IZ, cx + s * IX, yi, top, 0xf0e6d0, -s);
    k.box(cx + s * (IX - 0.03), yi + 1.34, cz, 0.06, 0.06, 2 * IZ, CHROME);
    k.boxC(cx, top - 0.05, cz + s * (IZ - 0.25), 2 * IX - 0.4, 0.04, 0.05, 0xff4a9a, 0, 0, 0, 1.5);
  }
  r.ceiling(cx - IX, cz - IZ, cx + IX, cz + IZ, top, 0xf6efe0, false);
  a.quad('menuDiner', cx - IX + 0.04, yi + 1.95, cz + 0.2, 2.6, 1.3, Math.PI / 2, 0.35);
  k.box(cx - IX + 0.03, yi + 1.27, cz + 0.2, 0.04, 1.36, 2.7, 0x2a1a14);
  a.quad('neonStarlite', cx + IX - 0.04, yi + 1.95, cz, 3.4, 0.85, -Math.PI / 2, 1.4); r.lamp(cx + IX - 0.6, yi + 1.95, cz, 2.6);
  // counter: red front with chrome ribs, kick plate + edge bands, formica top; condiments + napkins
  const ctrX = cx - 0.75, ctrZ = cz + 1.15;
  k.box(ctrX, yi, ctrZ, 12.5, 1.0, 0.55, RED);
  for (let i = 0; i <= 20; i++) k.box(ctrX - 6.25 + i * 0.625, yi + 0.12, ctrZ - 0.28, 0.03, 0.82, 0.02, CHROME);
  k.box(ctrX, yi, ctrZ - 0.29, 12.52, 0.12, 0.03, CHROME); k.box(ctrX, yi + 0.94, ctrZ - 0.29, 12.52, 0.05, 0.03, CHROME);
  k.box(ctrX, yi + 1.0, ctrZ - 0.03, 12.7, 0.05, 0.75, 0xf2ead8); k.box(ctrX, yi + 0.995, ctrZ - 0.41, 12.72, 0.06, 0.02, CHROME);
  const condiments = (x: number, z: number, yy: number) => {
    k.box(x, yy, z, 0.14, 0.12, 0.06, CHROME); k.box(x, yy + 0.02, z, 0.12, 0.1, 0.07, 0xf8f8f4);
    k.prism(x + 0.14, yy, z, 0.028, 0.15, 0xc8262c, 6); k.prism(x + 0.14, yy + 0.15, z, 0.012, 0.03, 0xf8f8f4, 6);
    k.prism(x + 0.21, yy, z, 0.028, 0.15, 0xf2c230, 6); k.prism(x + 0.21, yy + 0.15, z, 0.012, 0.03, 0xf8f8f4, 6);
    k.prism(x - 0.14, yy, z, 0.03, 0.09, 0xe8eef0, 8); k.prism(x - 0.14, yy + 0.09, z, 0.03, 0.02, CHROME, 8);
  };
  for (let i = 0; i < 5; i++) condiments(ctrX - 5 + i * 2.5, ctrZ - 0.15, yi + 1.05);
  // stools: chrome base, pole, foot ring, cushion with chrome band
  for (let i = 0; i < 10; i++) {
    const sx = cx - 6.4 + i * 1.25, sz = cz + 0.45;
    k.prism(sx, yi, sz, 0.22, 0.03, CHROME, 10); k.prism(sx, yi, sz, 0.04, 0.68, CHROME, 6);
    k.prism(sx, yi + 0.3, sz, 0.17, 0.02, CHROME, 10); k.prism(sx, yi + 0.66, sz, 0.215, 0.05, CHROME, 12); k.prism(sx, yi + 0.7, sz, 0.205, 0.08, RED, 12);
    r.solid(sx, yi, sz, 0.2, 0.39, 0.2);
  }
  r.seat(cx - 2.65, yi, cz + 0.45, 0); r.seat(cx - 1.4, yi, cz + 0.45, 0);
  // back bar: stainless cabinets + top, coffee machines, shake mixer, soda tower, pie case under glass, cake dome
  const bz = cz + 2.15, bt = yi + 0.95;
  k.box(ctrX, yi, bz, 12.5, 0.95, 0.55, 0xb8bec4); for (let i = 0; i < 10; i++) k.box(ctrX - 5.6 + i * 1.25, yi + 0.1, bz - 0.28, 1.1, 0.75, 0.01, 0xa8aeb4);
  k.box(ctrX, bt, bz, 12.5, 0.04, 0.58, 0x9aa0a4);
  for (const x of [1.0, 1.9]) {
    const mx = cx + x;
    k.box(mx, bt + 0.04, bz + 0.05, 0.62, 0.66, 0.42, 0xb8bec4); k.box(mx, bt + 0.46, bz - 0.17, 0.5, 0.18, 0.02, DARK);
    k.box(mx, bt + 0.04, bz - 0.12, 0.6, 0.02, 0.3, DARK);
    for (const s of [-1, 1]) { k.lump(mx + s * 0.15, bt + 0.06, bz - 0.12, 0.09, 0.1, 0.09, 0x3a1e10); k.prism(mx + s * 0.15, bt + 0.16, bz - 0.12, 0.05, 0.05, DARK, 6); k.box(mx + s * 0.15, bt + 0.52, bz - 0.185, 0.04, 0.03, 0.01, 0xff5030, 0, 1.6); }
    for (let j = 0; j < 4; j++) k.prism(mx - 0.2 + j * 0.13, bt + 0.7, bz + 0.05, 0.045, 0.06, 0xf8f8f4, 8);
  }
  const shx = cx + 3.2;
  k.box(shx, bt + 0.04, bz, 0.34, 0.06, 0.24, 0x5ad8c8); k.box(shx, bt + 0.04, bz + 0.09, 0.34, 0.6, 0.06, 0x5ad8c8); k.box(shx, bt + 0.54, bz, 0.34, 0.12, 0.24, 0x5ad8c8);
  for (let j = 0; j < 3; j++) { k.box(shx - 0.1 + j * 0.1, bt + 0.3, bz - 0.04, 0.012, 0.24, 0.012, CHROME); k.prism(shx - 0.1 + j * 0.1, bt + 0.1, bz - 0.04, 0.04, 0.18, CHROME, 8); }
  const sfx = cx + 4.2;
  k.box(sfx, bt + 0.04, bz, 0.5, 0.5, 0.32, CHROME); for (let j = 0; j < 4; j++) { a.item('box', j < 2 ? j : 2 + j, sfx - 0.18 + j * 0.12, bt + 0.32, bz - 0.17, 0.1, 0.14, 0.01); k.box(sfx - 0.18 + j * 0.12, bt + 0.2, bz - 0.2, 0.025, 0.08, 0.06, CHROME); }
  const pcx = cx - 2.5, pcz = ctrZ;
  k.box(pcx, yi + 1.05, pcz, 1.6, 0.04, 0.5, CHROME); k.box(pcx, yi + 1.3, pcz, 1.56, 0.02, 0.46, 0xe8eef0);
  for (const sx of [-0.78, 0.78]) for (const sz of [-0.23, 0.23]) k.box(pcx + sx, yi + 1.05, pcz + sz, 0.03, 0.55, 0.03, CHROME);
  k.box(pcx, yi + 1.58, pcz, 1.62, 0.04, 0.52, CHROME);
  for (const [sy, n] of [[yi + 1.09, 3], [yi + 1.32, 3]] as [number, number][]) for (let p = 0; p < n; p++) {
    const px = pcx - 0.5 + p * 0.5; k.prism(px, sy, pcz, 0.19, 0.05, 0xc88a3a, 12); k.prism(px, sy + 0.05, pcz, 0.16, 0.012, [0x9a1a2a, 0xf2e0a0, 0x5a3a8a][(p + Math.round(sy * 7)) % 3], 12);
  }
  r.glass(pcx, yi + 1.09, pcz - 0.25, 1.56, 0.49, 0.01); r.glass(pcx, yi + 1.09, pcz + 0.25, 1.56, 0.49, 0.01);
  for (const s of [-1, 1]) r.glass(pcx + s * 0.8, yi + 1.09, pcz, 0.01, 0.49, 0.48);
  k.prism(cx - 4.6, yi + 1.05, ctrZ, 0.2, 0.02, CHROME, 12); k.prism(cx - 4.6, yi + 1.07, ctrZ, 0.17, 0.12, 0xf8e8d8, 12); k.prism(cx - 4.6, yi + 1.19, ctrZ, 0.17, 0.02, 0xe85a8a, 12);
  r.glass(cx - 4.6, yi + 1.07, ctrZ, 0.4, 0.26, 0.4);
  // booths: piped red upholstery, tucked backs, chrome-edged tables, napkins / condiments / standing menu
  for (const bx of [-8.5, -5.5, -2.5, 2.5, 5.5, 8.5]) {
    const x = cx + bx, z = cz - 1.85;
    k.box(x, yi + 0.71, z, 0.9, 0.04, 0.72, 0xf2ead8); k.box(x, yi + 0.7, z, 0.92, 0.03, 0.74, CHROME); k.prism(x, yi, z, 0.05, 0.71, CHROME, 6); k.prism(x, yi, z, 0.22, 0.02, CHROME, 10);
    for (const s of [-1, 1]) {
      k.box(x + s * 0.72, yi, z, 0.5, 0.3, 0.95, 0x7a1418); k.box(x + s * 0.72, yi + 0.3, z, 0.48, 0.14, 0.93, RED);
      k.box(x + s * 0.48, yi + 0.42, z, 0.02, 0.02, 0.93, 0xf2e8d8);
      k.box(x + s * 0.99, yi + 0.3, z, 0.16, 0.8, 0.95, RED);
      for (let t = -1; t <= 1; t++) k.box(x + s * 0.905, yi + 0.4, z + t * 0.3, 0.01, 0.6, 0.02, 0x7a1418);
      k.box(x + s * 0.99, yi + 1.1, z, 0.18, 0.025, 0.97, 0xf2e8d8);
    }
    condiments(x - 0.05, z + 0.24, yi + 0.73);
    a.quad('menuDiner', x + 0.1, yi + 0.88, z - 0.2, 0.26, 0.15, 0, 0.1, 0xffffff, -0.25);
    r.solid(x, yi, z - 0.1, 1.05, 0.5, 0.5);
    r.pendant(x, top, z, 0.75, 0xc0262c, 2.8);
  }
  r.seat(cx - 3.2, yi, cz - 1.85, Math.PI / 2); r.seat(cx + 1.8, yi, cz - 1.85, Math.PI / 2);
  for (const px of [-6, -3, 0, 3]) r.pendant(cx + px, top, cz + 1.0, 0.7, 0xc0262c, 2.8);
  // jukebox: wood body, chrome arch, lit front
  k.box(cx - 10.4, yi, cz - 0.6, 0.8, 1.2, 0.6, 0x6a2a1a); k.lump(cx - 10.4, yi + 1.05, cz - 0.6, 0.4, 0.32, 0.3, 0xc8ccd0);
  k.box(cx - 10.4, yi + 0.62, cz - 0.29, 0.6, 0.5, 0.02, 0xffa040, 0, 1.6); k.box(cx - 10.4, yi + 0.15, cz - 0.29, 0.5, 0.3, 0.02, 0xff3a8a, 0, 1.2);
  r.solid(cx - 10.4, yi, cz - 0.6, 0.4, 0.7, 0.3); r.lamp(cx - 10.4, yi + 0.8, cz - 0.1, 1.8);
  // vestibule: 4 steps (0.225 m risers, 0.4 m treads) up to the raised floor, swing door on the -z face
  for (let i = 0; i < 4; i++) { const z0 = cz - R - 1.6 + 0.4 * i, z1 = cz - R; k.box(cx, y, (z0 + z1) / 2, 2.9, 0.225 * (i + 1), z1 - z0, 0x8a8a86); k.box(cx, y + 0.225 * (i + 1) - 0.02, z0 + 0.03, 2.9, 0.02, 0.05, 0xd8b048); r.solid(cx, y, (z0 + z1) / 2, 1.45, 0.1125 * (i + 1), (z1 - z0) / 2); }
  r.door('swing', cx, y, cz - R - 1.8, 0, -1, 1.2, 2.3, doorMaterial(), 0xb8bec4);
  // real windows: glass panes (always drawn) + warm impostor panels just inside (drawn while the room is culled)
  pane(r.ext, cx, y + 2.3, cz + R + 0.01, L, 1.1, 0.02, 'diner-glass'); r.window(cx, y + 2.85, cz + R, 0, 1, L / 2);
  r.impostor(glowPanel(cx, y + 2.3, cz + R - 0.12, L, 1.1, 0.02, 0xffd9a0, 'diner-impostor'));
  for (const s of [-1, 1]) {
    const w = L / 2 - 0.75, mx = cx + s * (0.75 + w / 2);
    pane(r.ext, mx, y + 2.3, cz - R - 0.01, w, 1.1, 0.02, 'diner-glass'); r.window(mx, y + 2.85, cz - R, 0, -1, w / 2);
    r.impostor(glowPanel(mx, y + 2.3, cz - R + 0.12, w, 1.1, 0.02, 0xffd9a0, 'diner-impostor'));
  }
  // shell colliders (the exterior is hollow): raised floor, long walls (door gap), end caps, roof, vestibule walls
  r.solid(cx, y, cz, L / 2 + R, 0.45, R);
  const wh = (y + 3.45 - yi) / 2;
  r.solid(cx, yi, cz + R - 0.05, L / 2 + R * 0.7, wh, 0.1);
  for (const s of [-1, 1]) {
    r.solid(cx + s * (0.75 + (L / 2 + R * 0.7 - 0.75) / 2), yi, cz - R + 0.05, (L / 2 + R * 0.7 - 0.75) / 2, wh, 0.1);
    r.solid(cx + s * (L / 2 + R / 2 - 0.05), yi, cz, R / 2 + 0.05, wh, R);
    r.solid(cx + s * 1.55, y, cz - R - 0.9, 0.05, 1.6, 0.9);
    r.solid(cx + s * 1.15, y, cz - R - 1.8, 0.45, 1.6, 0.05);
  }
  r.solid(cx, y + 3.4, cz, L / 2 + R, 0.3, R);
  r.solid(ctrX, yi, ctrZ, 6.25, 0.52, 0.3); r.solid(ctrX, yi, bz, 6.25, 0.5, 0.3);
  r.finish(new THREE.Vector3(cx - L / 2 - R, y, cz - R - 1.8), new THREE.Vector3(cx + L / 2 + R, top, cz + R), { x: cx - 1, y: yi, z: cz + 1.75, yaw: Math.PI },
    { x: cx, z: cz, nx: 0, nz: 0, dist: 45 });
}

/** Pelican Pantry (gas-station store) shell is built by fuel(); this adds linings, colliders, glass, door, sign and the room. */
export function storeInterior(c: RuralCtx, kx: number, kz: number, f: number) {
  const r = new Room('Pelican Pantry', c.world, c.group, 0xf0f6ff), k = r.kit, a = r.atlas, W = 15, D = 9, top = f + 3.95;
  for (let x = -7.2; x < 7.2; x += 0.6) for (let z = -4.2; z < 4.2; z += 0.6) k.box(kx + x + 0.3, f + 0.005, kz + z + 0.3, 0.6, 0.01, 0.6, (Math.round(x / 0.6) + Math.round(z / 0.6)) % 2 ? 0xe4e2dc : 0xd2d0ca, 0, 0, 4);
  a.quad('mat', kx + 5, f + 0.02, kz + 3.7, 1.4, 0.9, 0, 0, 0xffffff, -Math.PI / 2);
  // painted linings (navy dado line), white tile ceiling + light panels
  r.wallX(kx - 7.4, kx + 7.4, kz - 4.38, f, top, PAINT, 1);
  for (const s of [-1, 1]) { r.wallZ(kz - 4.4, kz + 4.4, kx + s * 7.38, f, top, PAINT, -s); k.box(kx + s * 7.35, f + 1.0, kz, 0.02, 0.08, 8.8, 0x0d3a5a); }
  for (const [x0, x1, y0, y1] of [[-7.4, -6.25, 0, 3.95], [-6.25, 3.25, 0, 0.5], [-6.25, 3.25, 2.8, 3.95], [3.25, 4.3, 0, 3.95], [4.3, 5.7, 2.3, 3.95], [5.7, 7.4, 0, 3.95]])
    r.wallX(kx + x0, kx + x1, kz + 4.38, f + y0, f + y1, PAINT, -1, y0 > 0 ? -1 : 0x3a3430);
  r.ceiling(kx - 7.4, kz - 4.4, kx + 7.4, kz + 4.4, top);
  for (let x = -6; x <= 6.01; x += 2.4) for (const z of [-2.2, 1.0]) r.panel(kx + x, top, kz + z);
  // logo wall over the coolers; menu board over the counter rack
  a.quad('logoPantry', kx - 3.3, f + 3.0, kz - 4.35, 5.2, 1.3, 0, 0.25);
  a.quad('menuPantry', kx + 4.8, f + 3.15, kz - 4.315, 2.8, 1.4, 0, 0.55);
  k.box(kx + 4.8, f + 2.42, kz - 4.34, 2.9, 1.46, 0.02, 0x1a1a1c);
  // drinks coolers: cabinet, lit back, shelves of bottles, glass doors with frames + handles, header strip
  for (let i = 0; i < 6; i++) {
    const x = kx - 6.4 + i * 1.25;
    k.box(x, f, kz - 4.05, 1.2, 2.2, 0.7, 0x2a2c30); k.box(x, f + 0.15, kz - 4.33, 1.04, 1.95, 0.02, 0xeef8ff, 0, 0.6);
    for (let s = 0; s < 4; s++) {
      const sy = f + 0.25 + s * 0.48; k.box(x, sy - 0.02, kz - 4.0, 1.04, 0.02, 0.6, 0x9aa6ae);
      for (let b = 0; b < 5; b++) for (let d = 0; d < 2; d++) a.item(s === 3 ? 'can' : 'bottle', [0, 1, 2, 3, 10][(b + s + i) % 5], x - 0.4 + b * 0.2, sy, kz - 3.8 - d * 0.22, s === 3 ? 0.13 : 0.085, s === 3 ? 0.13 : 0.28, s === 3 ? 0.13 : 0.085);
    }
    k.box(x, f + 0.08, kz - 3.69, 1.18, 0.06, 0.03, 0x1a1a1c); k.box(x, f + 2.08, kz - 3.69, 1.18, 0.06, 0.03, 0x1a1a1c);
    for (const s of [-1, 1]) k.box(x + s * 0.57, f + 0.08, kz - 3.69, 0.04, 2.06, 0.03, 0x1a1a1c);
    k.box(x + 0.45, f + 0.7, kz - 3.66, 0.03, 0.9, 0.03, CHROME);
    r.glass(x, f + 0.11, kz - 3.69, 1.1, 1.97, 0.015);
    k.box(x, f + 2.2, kz - 3.95, 1.2, 0.2, 0.5, 0x0d3a5a); k.box(x, f + 2.24, kz - 3.69, 1.0, 0.1, 0.01, 0xbfe6ff, 0, 1.2);
  }
  r.solid(kx - 3.3, f, kz - 4.05, 3.8, 1.1, 0.35);
  r.look(kx - 5.0, f, kz - 3.0, Math.PI);
  // three gondolas (along z), four shelves of labelled goods each side, end caps + hanging aisle signs
  const shelfKinds: ['bag' | 'box' | 'can', number[], number, number, number, number][] = [ // shape, labels, w, h, d, spacing
    ['bag', [4, 5], 0.26, 0.3, 0.09, 0.3], ['box', [6, 7, 12, 9], 0.2, 0.3, 0.07, 0.24], ['can', [0, 1, 2, 11], 0.13, 0.13, 0.13, 0.16], ['box', [8, 15, 13, 10], 0.12, 0.16, 0.05, 0.15],
  ];
  for (const [gi, gx] of [-5.2, -2.6, 0].entries()) {
    const x = kx + gx;
    k.box(x, f, kz - 0.3, 0.9, 0.15, 5.0, 0x3a3c40); k.box(x, f, kz - 0.3, 0.08, 1.6, 5.0, 0xd8dade);
    for (let s = 0; s < 4; s++) for (const side of [-1, 1]) {
      const sy = f + 0.15 + s * 0.36, [shape, labels, w, h, d, sp] = shelfKinds[(s + gi) % 4];
      k.box(x + side * 0.22, sy, kz - 0.3, 0.42, 0.03, 5.0, 0xb8bcc0); k.box(x + side * 0.43, sy - 0.04, kz - 0.3, 0.02, 0.07, 5.0, 0xe8603a);
      const n = Math.floor(4.8 / sp);
      for (let j = 0; j < n; j++) {
        const zz = kz - 0.3 - 2.4 + sp / 2 + j * sp + (4.8 - n * sp) / 2;
        a.item(shape, labels[Math.floor(j / 3) % labels.length], x + side * 0.3, sy + 0.03, zz, w, h, d, side * Math.PI / 2);
      }
    }
    for (const e of [-1, 1]) { k.box(x, f, kz - 0.3 + e * 2.55, 0.9, 1.4, 0.1, 0xd8dade); a.quad(gi, x, f + 1.0, kz - 0.3 + e * 2.61, 0.5, 0.5, e > 0 ? 0 : Math.PI, 0.1); }
    k.box(x, top - 0.9, kz - 2.85, 0.02, 0.5, 0.02, 0x1a1a1c); k.box(x, top - 1.2, kz - 2.85, 1.0, 0.32, 0.05, 0xc8262c, 0, 0.6);
    r.solid(x, f, kz - 0.3, 0.45, 0.8, 2.6);
  }
  r.look(kx - 3.9, f, kz - 0.3, -Math.PI / 2); r.look(kx - 1.3, f, kz + 0.5, Math.PI / 2);
  // counter: blue front with logo, laminate top, register (screen faces the clerk), card reader, lottery + candy, roller grill
  const cx = kx + 4.8, cz = kz - 1.6;
  k.box(cx, f, cz, 3.2, 1.0, 0.7, 0x2a6ad8); a.quad('logoPantry', cx, f + 0.55, cz + 0.36, 2.6, 0.65, 0, 0.1);
  k.box(cx, f, cz + 0.36, 3.22, 0.1, 0.02, 0x1a1a1c); k.box(cx, f + 1.0, cz, 3.3, 0.05, 0.8, 0xe8e6e0);
  k.box(cx - 0.6, f + 1.05, cz - 0.05, 0.42, 0.1, 0.38, DARK);
  k.boxC(cx - 0.6, f + 1.3, cz - 0.12, 0.42, 0.22, 0.04, DARK, 0, -0.35); a.quad('register', cx - 0.6, f + 1.3, cz - 0.145, 0.4, 0.2, Math.PI, 0.5, 0xffffff, 0.35);
  k.box(cx - 0.6, f + 1.05, cz + 0.25, 0.04, 0.3, 0.04, DARK); k.boxC(cx - 0.6, f + 1.38, cz + 0.25, 0.2, 0.08, 0.03, 0x0a1a3a, 0, 0, 0, 0.8);
  k.box(cx + 0.1, f + 1.05, cz + 0.2, 0.09, 0.03, 0.16, DARK); k.boxC(cx + 0.1, f + 1.09, cz + 0.2, 0.07, 0.02, 0.05, 0x40ff90, 0, 0, 0, 1.2);
  for (let i = 0; i < 4; i++) a.item('box', 13, cx + 0.6 + i * 0.12, f + 1.05, cz + 0.22, 0.1, 0.16, 0.02, 0, 0xffffff, 0.15);
  for (let i = 0; i < 8; i++) a.item('box', [8, 15, 7, 13][i % 4], cx - 1.35 + (i % 4) * 0.14, f + 1.05 + Math.floor(i / 4) * 0.17, cz + 0.28 - Math.floor(i / 4) * 0.08, 0.11, 0.15, 0.05);
  k.box(cx + 1.15, f + 1.05, cz - 0.05, 0.6, 0.18, 0.4, CHROME); for (let i = 0; i < 6; i++) k.boxC(cx + 1.15, f + 1.24, cz - 0.2 + i * 0.06, 0.5, 0.035, 0.035, 0x9a4a24, 0, 0, Math.PI / 2);
  r.glass(cx + 1.15, f + 1.23, cz - 0.05, 0.6, 0.14, 0.4);
  // rack behind the counter: lottery / pack rack textures, top glow
  k.box(cx, f, kz - 4.1, 3.2, 2.35, 0.5, 0x3a3c40);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) a.quad('rack', cx - 1.0 + i * 1.0, f + 1.05 + j * 0.92, kz - 3.84, 0.96, 0.88, 0, 0.25);
  r.solid(cx, f, cz, 1.6, 0.5, 0.35);
  // coffee + slush bar on the right wall: branded machines, cups, lids
  k.box(kx + 7.05, f, kz + 1.6, 0.7, 0.95, 3.4, 0x8a5a3a); k.box(kx + 7.05, f + 0.95, kz + 1.6, 0.75, 0.04, 3.5, 0xe8e6e0);
  for (let i = 0; i < 3; i++) {
    const z = kz + 0.4 + i * 0.6;
    k.box(kx + 7.1, f + 0.99, z, 0.45, 0.6, 0.45, DARK); a.quad(9, kx + 6.87, f + 1.42, z, 0.3, 0.3, -Math.PI / 2, 0.3);
    k.box(kx + 6.86, f + 1.12, z, 0.02, 0.08, 0.16, 0xff8040, 0, 1.4); k.prism(kx + 6.95, f + 0.99, z, 0.06, 0.14, 0xf2f0ea, 8);
  }
  for (let i = 0; i < 2; i++) { k.box(kx + 7.1, f + 0.99, kz + 2.4 + i * 0.6, 0.45, 0.25, 0.45, CHROME); k.box(kx + 7.1, f + 1.24, kz + 2.4 + i * 0.6, 0.42, 0.45, 0.42, [0xff3a6a, 0x3a8aff][i], 0, 0.8); }
  for (let i = 0; i < 4; i++) k.prism(kx + 7.15, f + 0.99, kz + 3.5 + (i % 2) * 0.12, 0.05, 0.3, 0xf2f0ea, 8);
  r.solid(kx + 7.05, f, kz + 1.6, 0.35, 0.5, 1.7);
  r.look(kx + 6.2, f, kz + 1.0, Math.PI / 2);
  k.box(kx + 3.75, f, kz + 3.95, 0.7, 1.7, 0.5, 0x5a5e62); k.box(kx + 3.75, f + 1.2, kz + 3.69, 0.4, 0.3, 0.02, 0x60c0ff, 0, 1.2); // ATM
  // shell colliders: back, sides, front (glass + wall pieces, door gap at x 4.3..5.7), roof
  r.solid(kx, f, kz - D / 2 + 0.05, W / 2, 2, 0.06);
  for (const s of [-1, 1]) r.solid(kx + s * (W / 2 - 0.05), f, kz, 0.06, 2, D / 2);
  r.solid(kx - 1.6, f, kz + D / 2 - 0.05, 5.9, 2, 0.06); r.solid(kx + 6.6, f, kz + D / 2 - 0.05, 0.9, 2, 0.06);
  r.solid(kx, f + 4, kz, W / 2 + 0.2, 0.3, D / 2 + 0.2);
  r.door('swing', kx + 5, f, kz + D / 2 + 0.02, 0, 1, 1.4, 2.3, glassMaterial(), 0xffffff);
  // the shop glass + sign stay visible from outside; impostor glow behind the glass while the room is culled
  pane(r.ext, kx - 1.5, f + 0.5, kz + D / 2 + 0.01, 9.5, 2.3, 0.04, 'pantry-glass'); r.window(kx - 1.5, f + 1.65, kz + D / 2, 0, 1, 4.75);
  r.impostor(glowPanel(kx - 1.5, f + 0.5, kz + D / 2 - 0.2, 9.5, 2.3, 0.02, 0xfff0d8, 'pantry-impostor'));
  const tex = canvasTex(1024, 64, (g) => {
    g.fillStyle = '#0d3a5a'; g.fillRect(0, 0, 1024, 64); g.fillStyle = '#ffe8a8'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 44px "Arial Black", Arial, sans-serif'; g.fillText('PELICAN PANTRY  \u00b7  OPEN 24/7', 512, 34);
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 0.6).translate(kx, f + 3.5, kz + D / 2 + 0.16), new THREE.MeshBasicMaterial({ map: tex, toneMapped: true }));
  sign.name = 'pantry-sign'; r.ext.add(sign);
  r.finish(new THREE.Vector3(kx - W / 2, f, kz - D / 2), new THREE.Vector3(kx + W / 2, top, kz + D / 2), { x: kx + 4.8, y: f, z: kz - 2.4, yaw: 0 },
    { x: kx - 1.5, z: kz + D / 2, nx: 0, nz: 1, dist: 32 });
}
