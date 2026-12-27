/**
 * Hotel Fortuna lobby (ground floor of the hotel slab, x hx-16..hx+4, z sZ-12..sZ, floor `base`, ceiling base+FL):
 * marble floor with a dark inlay border, timber slat feature wall with brass "HOTEL FORTUNA" letters, reception desk
 * (stone top, brass trim, monitors, bell, key rack), pendants + chandelier + cove light, lounge + armchairs in view of
 * the door, elevators with indicators, planters, luggage cart. Sliding glass doors under the porte-cochere.
 */
import * as THREE from 'three';
import { Room, glassMaterial, glowPanel } from './Interiors';
import type { RuralCtx } from './RuralWorld';

const BRASS = 0xd8b048, PAINT = 0xf0ebe2, WOOD = 0x6a4a32;

export function lobbyInterior(c: RuralCtx, hx: number, sZ: number, base: number, FL: number) {
  const r = new Room('Hotel Fortuna Lobby', c.world, c.group, 0xffd9a8), k = r.kit, a = r.atlas;
  const x0 = hx - 16, x1 = hx + 4, z0 = sZ - 12, z1 = sZ, cxL = (x0 + x1) / 2, czL = (z0 + z1) / 2, top = base + FL - 0.02;
  // marble floor: 1 m tiles (random rotation / sub-rect of the marble cell), dark green inlay border + centre medallion
  let n = 0;
  for (let x = x0; x < x1 - 0.01; x += 1) for (let z = z0; z < z1 - 0.01; z += 1) {
    const ix = Math.round(x - x0), iz = Math.round(z - z0), border = ix === 1 || iz === 1 || ix === 18 || iz === 10;
    const h = (ix * 73 + iz * 151) % 4, su = ((ix * 37 + iz * 11) % 5) / 10;
    a.quad('marble', x + 0.5, base + 0.006, z + 0.5, 1, 1, h * Math.PI / 2, 0, border ? 0x3a5a4a : (n++ % 2 ? 0xffffff : 0xece6dc), -Math.PI / 2, [su, su, su + 0.5, su + 0.5]);
  }
  for (let i = 0; i < 8; i++) { const t = (i / 8) * Math.PI * 2; a.quad('marble', hx - 6 + Math.cos(t) * 1.1, base + 0.008, sZ - 5.5 + Math.sin(t) * 1.1, 0.7, 0.7, t, 0, 0x3a5a4a, -Math.PI / 2); }
  k.box(hx - 13, base + 0.012, sZ - 5, 4.2, 0.01, 5.0, 0x2a5a6a, 0, 0, 4);
  k.box(hx - 13, base + 0.014, sZ - 5, 3.8, 0.01, 4.6, 0x3a7a8a, 0, 0, 4);
  // walls: paint + skirting, slat feature wall at the back, ceiling with cove light + downlights
  r.wallZ(z0, z1, x0 + 0.02, base, top, PAINT, 1); r.wallZ(z0, z1, x1 - 0.02, base, top, PAINT, -1);
  r.wallX(x0, x1, z0 + 0.02, base, top, 0x8a6a4a, 1);
  for (let i = 0; i < 46; i++) k.box(x0 + 0.6 + i * 0.41, base, z0 + 0.08, 0.22, FL - 0.1, 0.08, i % 3 ? 0x7a5a3a : 0x6a4c30);
  r.ceiling(x0, z0, x1, z1, top, 0xf6f2ea, false);
  k.boxC(cxL, top - 0.12, czL, 18.6, 0.2, 10.6, 0xf6f2ea, 0, 0, 0, 0, 8 | 1 | 2 | 16 | 32); // dropped centre panel
  for (const [cx2, cz2, w, d] of [[cxL, z0 + 0.55, 18.6, 0.06], [cxL, z1 - 0.55, 18.6, 0.06], [x0 + 0.55, czL, 0.06, 10.6], [x1 - 0.55, czL, 0.06, 10.6]]) k.boxC(cx2, top - 0.05, cz2, w, 0.04, d, 0xffe0b0, 0, 0, 0, 1.4, 8);
  for (const [lx, lz] of [[hx - 13, sZ - 3.2], [hx - 13, sZ - 6.8], [hx + 1.5, sZ - 3.5], [hx - 1.5, sZ - 8.5]]) { k.prism(lx, top - 0.25, lz, 0.12, 0.02, 0xfff4dc, 10, 1.6); r.lamp(lx, top - 0.4, lz, 4.2); }
  k.box(cxL, base + 2.3, z0 + 0.14, 15, 0.08, 0.04, 0xffd9a0, 0, 1.6);
  // brass letters + key rack on the slat wall
  a.quad('brassFortuna', hx - 6.5, base + 2.75, z0 + 0.135, 5.6, 1.4, 0, 0.15);
  a.quad('keyRack', hx - 2.6, base + 1.6, z0 + 0.135, 0.9, 0.9, 0, 0);
  k.box(hx - 2.6, base + 1.12, z0 + 0.16, 1.0, 0.04, 0.08, BRASS);
  // reception desk: wood front with brass base + top trim, stone top, monitors (screens face the clerk), bell, lamp
  const dx = hx - 6.5, dz = sZ - 10.2;
  k.box(dx, base, dz, 7, 1.1, 0.8, WOOD); for (let i = 0; i < 14; i++) k.box(dx - 3.25 + i * 0.5, base + 0.1, dz + 0.41, 0.04, 0.9, 0.02, 0x5a3c26);
  k.box(dx, base, dz + 0.4, 7.04, 0.1, 0.06, BRASS); k.box(dx, base + 1.04, dz + 0.42, 7.04, 0.05, 0.05, BRASS);
  k.box(dx, base + 1.1, dz, 7.2, 0.06, 1.0, 0xf2eee6); k.box(dx, base + 0.8, dz - 0.25, 6.8, 0.04, 0.5, 0x3a2a20);
  k.box(dx, base + 0.1, dz + 0.43, 6.6, 0.05, 0.02, 0xffd9a0, 0, 1.2);
  for (const mx of [-2, 0.3, 2.3]) {
    k.box(dx + mx, base + 0.84, dz - 0.25, 0.22, 0.02, 0.18, 0x1a1a1c); k.box(dx + mx, base + 0.86, dz - 0.2, 0.04, 0.25, 0.04, 0x1a1a1c);
    k.boxC(dx + mx, base + 1.27, dz - 0.18, 0.56, 0.34, 0.03, 0x1a1a1c);
    a.quad('monitor', dx + mx, base + 1.27, dz - 0.2, 0.52, 0.31, Math.PI, 0.6);
  }
  k.prism(dx + 1.2, base + 1.16, dz + 0.25, 0.07, 0.015, 0x2a2a2a, 10); k.lump(dx + 1.2, base + 1.175, dz + 0.25, 0.06, 0.05, 0.06, BRASS); k.lump(dx + 1.2, base + 1.225, dz + 0.25, 0.012, 0.015, 0.012, BRASS);
  k.box(dx - 3, base + 1.16, dz + 0.1, 0.12, 0.02, 0.12, BRASS); k.box(dx - 3, base + 1.18, dz + 0.1, 0.02, 0.35, 0.02, BRASS); k.prism(dx - 3, base + 1.5, dz + 0.1, 0.13, 0.16, 0xf2e8d0, 10, 0.9);
  k.box(dx + 2.6, base + 1.16, dz + 0.2, 0.3, 0.02, 0.22, 0xf4f4f0); // guest register
  r.solid(dx, base, dz, 3.6, 0.55, 0.45);
  for (const px of [-2.5, 0, 2.5]) r.pendant(dx + px, top, dz + 0.2, 0.9, BRASS, 3.2);
  // columns, chandelier
  for (const px of [hx - 12, hx]) { k.prism(px, base, sZ - 5.5, 0.35, FL, 0xf2eee6, 12); k.prism(px, base, sZ - 5.5, 0.42, 0.14, BRASS, 12); k.prism(px, top - 0.16, sZ - 5.5, 0.42, 0.14, BRASS, 12); r.solid(px, base, sZ - 5.5, 0.35, FL / 2, 0.35); }
  for (let i = 0; i < 16; i++) { const t = (i / 16) * Math.PI * 2; k.lump(hx - 6 + Math.cos(t) * 1.1, top - 0.65, sZ - 5.5 + Math.sin(t) * 1.1, 0.07, 0.1, 0.07, 0xfff0d0, 0, 1.8); }
  k.prism(hx - 6, top - 0.27, sZ - 5.5, 1.2, 0.04, BRASS, 16); k.box(hx - 6, top - 0.27, sZ - 5.5, 0.03, 0.27, 0.03, BRASS);
  r.lamp(hx - 6, top - 0.7, sZ - 5.5, 5.5);
  // lounge (two sofas + table + rug) and two armchairs near the door, all visible from the entrance
  const sofa = (x: number, z: number, w: number, yaw: number) => {
    const fx = Math.sin(yaw), fz = Math.cos(yaw), lx = Math.abs(fz) > 0.5 ? w : 0.85, lz = Math.abs(fz) > 0.5 ? 0.85 : w;
    k.box(x, base, z, lx, 0.2, lz, 0x3a2a20); k.box(x, base + 0.2, z, lx - 0.04, 0.24, lz - 0.04, 0xe8e0d0);
    k.box(x - fx * 0.36, base + 0.2, z - fz * 0.36, Math.abs(fz) > 0.5 ? w : 0.16, 0.62, Math.abs(fz) > 0.5 ? 0.16 : w, 0xe0d6c4);
    for (let i = 0; i < Math.round(w / 0.9); i++) { const o = -w / 2 + 0.45 + i * 0.9; k.lump(x + (Math.abs(fz) > 0.5 ? o : -fx * 0.22), base + 0.5, z + (Math.abs(fz) > 0.5 ? -fz * 0.22 : o), 0.18, 0.16, 0.06, [0x2a6a7a, 0xd8b048, 0x3a5a4a][i % 3], yaw); }
    r.solid(x, base, z, lx / 2, 0.42, lz / 2);
  };
  sofa(hx - 13, sZ - 6.7, 3.0, 0); sofa(hx - 13, sZ - 3.3, 3.0, Math.PI);
  k.box(hx - 13, base, sZ - 5, 1.4, 0.4, 0.8, 0x2a1e16); k.box(hx - 13, base + 0.4, sZ - 5, 1.44, 0.03, 0.84, 0xf2eee6);
  k.lump(hx - 13.3, base + 0.43, sZ - 5, 0.12, 0.25, 0.12, 0x2a5a8a); k.lump(hx - 13.3, base + 0.6, sZ - 5, 0.22, 0.18, 0.22, 0xf27ab0, 0, 0.1);
  k.box(hx - 12.6, base + 0.43, sZ - 4.9, 0.3, 0.04, 0.22, 0xc8262c);
  for (const [ax, az, yaw] of [[hx + 1.2, sZ - 3.6, Math.PI / 2], [hx + 2.9, sZ - 3.6, -Math.PI / 2]] as [number, number, number][]) {
    k.box(ax, base, az, 0.85, 0.42, 0.85, 0x2a6a7a); k.box(ax - Math.sin(yaw) * 0.36, base + 0.42, az, 0.14, 0.45, 0.85, 0x2a6a7a);
    for (const s of [-1, 1]) k.box(ax, base + 0.42, az + s * 0.38, 0.85, 0.2, 0.1, 0x245a68);
    r.solid(ax, base, az, 0.42, 0.42, 0.42);
  }
  k.prism(hx + 2.05, base, sZ - 3.6, 0.32, 0.5, BRASS, 12); k.prism(hx + 2.05, base + 0.5, sZ - 3.6, 0.34, 0.03, 0xf2eee6, 12);
  r.seat(hx - 13.6, base, sZ - 6.6, 0); r.seat(hx - 12.4, base, sZ - 3.4, Math.PI); r.seat(hx + 1.2, base, sZ - 3.6, Math.PI / 2); r.seat(hx + 2.9, base, sZ - 3.6, -Math.PI / 2);
  // planters
  for (const [px, pz] of [[x0 + 0.8, z1 - 1.0], [x1 - 0.8, z1 - 1.0], [x0 + 0.8, z0 + 1.2], [hx - 2, z0 + 1.2]]) {
    k.prism(px, base, pz, 0.4, 0.7, 0xd8d0c0, 10); k.prism(px, base + 0.66, pz, 0.36, 0.04, 0x3a2a1a, 10);
    for (let i = 0; i < 7; i++) k.lump(px + Math.cos(i * 2.4) * 0.18, base + 0.7 + (i % 3) * 0.25, pz + Math.sin(i * 2.4) * 0.18, 0.3, 0.45, 0.3, i % 2 ? 0x2a6a3a : 0x3a7a3a, i);
    r.solid(px, base, pz, 0.4, 0.6, 0.4);
  }
  // elevators: steel frames, textured doors with indicators, call buttons
  for (const ez of [sZ - 9, sZ - 6]) {
    k.box(x1 - 0.06, base, ez, 0.06, 2.75, 1.6, 0x8a9096);
    a.quad('elevator', x1 - 0.1, base + 1.35, ez, 1.4, 2.7, -Math.PI / 2, 0.12);
    k.box(x1 - 0.08, base + 1.1, ez - 1.0, 0.04, 0.2, 0.1, 0x8a9096); k.box(x1 - 0.1, base + 1.17, ez - 1.0, 0.02, 0.05, 0.05, 0xffb060, 0, 1.6);
  }
  k.box(hx + 2.4, base + 0.15, sZ - 10.6, 1.0, 0.06, 0.6, BRASS); for (const s of [-1, 1]) k.box(hx + 2.4 + s * 0.45, base + 0.15, sZ - 10.6, 0.05, 1.8, 0.05, BRASS);
  k.box(hx + 2.4, base + 1.9, sZ - 10.6, 1.0, 0.06, 0.06, BRASS);
  for (const [bx, by, bc] of [[2.2, 0.21, 0x2a2a3a], [2.6, 0.21, 0x8a2a2a], [2.35, 0.75, 0x3a5a7a]] as [number, number, number][]) k.box(hx + bx, base + by, sZ - 10.6, 0.36, 0.52, 0.24, bc);
  for (const wz of [-0.25, 0.25]) for (const s of [-1, 1]) k.prism(hx + 2.4 + s * 0.45, base, sZ - 10.6 + wz, 0.06, 0.06, 0x1a1a1a, 8);
  r.look(hx + 1.6, base, sZ - 7.5, Math.PI / 2);
  // front: glass is the exterior pane (split around the door); colliders beside the sliding doors
  r.solid(hx - 11.65, base, sZ, 4.35, 1.5, 0.08); r.solid(hx - 0.35, base, sZ, 4.35, 1.5, 0.08);
  r.door('slide', hx - 6, base, sZ + 0.04, 0, 1, 2.4, 2.6, glassMaterial(), 0xffffff);
  r.window(hx - 6, base + 1.6, sZ, 0, 1, 10);
  r.impostor(glowPanel(cxL, base + 0.1, sZ - 0.2, x1 - x0 - 0.4, FL - 0.3, 0.04, 0xffd9a0, 'lobby-impostor'));
  r.finish(new THREE.Vector3(x0, base, z0), new THREE.Vector3(x1, top, z1 + 0.1), { x: hx - 6.5, y: base, z: sZ - 11.1, yaw: 0 },
    { x: hx - 6, z: sZ, nx: 0, nz: 1, dist: 45 });
}
