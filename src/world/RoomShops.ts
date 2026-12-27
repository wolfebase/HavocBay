/**
 * Street-level walk-in shops carved into city buildings: Thread & Tide (downtown clothing store, changing cubicles ->
 * `changing` spot) and Brass & Barrel (original gun shop: pegboard + rifle racks, glass display counter -> `buy` spot).
 * carveShops(plan) runs right after applyHeroLots: it picks one ground-floor shop part per shop, lifts that part's
 * box by the ground floor (GF) and drops its frontages (so facades / shopfronts / signs skip it). buildShops() then
 * builds the ground-floor shell (walls in the building colour, piers, glass, door, sign, awning) - always drawn - and
 * the portal-culled room behind it.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Plan } from './BlockPlan';
import { DressKit, dressMaterial } from './DressKit';
import { AtlasKit, interiorAtlas, type Slot } from './InteriorAtlas';
import { Room, glassMaterial, pane, glowPanel } from './Interiors';

const GF = 4.6;
export interface ShopSpec { kind: 'clothing' | 'guns'; x: number; z: number; Wt: number; Dv: number; nx: number; nz: number; y0: number; color: number }

/** Picks + carves the shop parts (deterministic: nearest suitable part to a target point per district). */
export function carveShops(plan: Plan): ShopSpec[] {
  const out: ShopSpec[] = [], used = new Set<number>();
  const want: [ShopSpec['kind'], string[], number, number][] = [['clothing', ['downtown'], 0, 0], ['guns', ['midtown', 'neon', 'docks'], -160, 160]];
  for (const [kind, dks, tx, tz] of want) {
    let best = -1, bd = Infinity, bf = -1;
    plan.parts.forEach((p, i) => {
      if (used.has(i) || !p.shop || p.round || p.y0 > 1 || p.h < GF + 4 || !dks.includes(p.dk)) return;
      if (Math.min(p.w, p.d) < 9 || Math.max(p.w, p.d) > (kind === 'guns' ? 22 : 60)) return;
      let fi = -1, fl = 0;
      plan.frontages.forEach((f, j) => { if (f.part === i && f.len > fl) { fl = f.len; fi = j; } });
      if (fi < 0 || fl < (Math.abs(plan.frontages[fi].nz) > 0.5 ? p.w : p.d) - 0.5) return;
      const d = Math.hypot(p.x - tx, p.z - tz) + Math.max(p.w, p.d) * 2;
      if (d < bd) { bd = d; best = i; bf = fi; }
    });
    if (best < 0) continue;
    used.add(best);
    const p = plan.parts[best], f = plan.frontages[bf], alongX = Math.abs(f.nz) > 0.5;
    out.push({ kind, x: p.x, z: p.z, Wt: alongX ? p.w : p.d, Dv: alongX ? p.d : p.w, nx: Math.round(f.nx), nz: Math.round(f.nz), y0: p.y0, color: p.color });
    p.y0 += GF; p.h -= GF; p.shop = false;
  }
  if (used.size) plan.frontages = plan.frontages.filter((f) => !used.has(f.part));
  return out;
}

export function buildShops(group: THREE.Group, world: RAPIER.World, specs: ShopSpec[]) {
  if (!specs.length) return;
  const ext = new DressKit(128);
  for (const s of specs) shop(group, world, s, ext);
  ext.flush(group, 'shops-shell', dressMaterial(), 420, true);
}

let _signMat: THREE.MeshStandardMaterial | null = null;
function shop(group: THREE.Group, world: RAPIER.World, s: ShopSpec, ext: DressKit) {
  const sign = new AtlasKit();
  const guns = s.kind === 'guns';
  const r = new Room(guns ? 'Brass & Barrel' : 'Thread & Tide', world, group, guns ? 0xeef4ff : 0xffeedc), k = r.kit, a = r.atlas;
  const yaw = Math.atan2(s.nx, s.nz), cs = Math.cos(yaw), sn = Math.sin(yaw), swap = Math.abs(s.nx) > 0.5;
  // the room takes the front-centre of the ground floor (<= 16 x 13 m); the rest of the footprint is closed off
  const FW = s.Wt / 2, FD = s.Dv / 2, HW = Math.min(FW, 8), HD = Math.min(FD, 6.5), oz = FD - HD;
  const F = s.y0, CEIL = F + GF - 0.3, IW = HW - 0.24, ID = HD - 0.24;
  const WP = (lx: number, lz: number): [number, number] => [s.x + lx * cs + lz * sn, s.z - lx * sn + lz * cs];
  const W = (lx: number, lz: number) => WP(lx, lz + oz);
  const bx = (kit: DressKit, lx: number, y: number, lz: number, w: number, h: number, d: number, c: number, glow = 0) => { const [x, z] = W(lx, lz); kit.box(x, y, z, w, h, d, c, yaw, glow); };
  const bc = (lx: number, y: number, lz: number, w: number, h: number, d: number, c: number, pitch = 0, roll = 0, glow = 0, kit = k) => { const [x, z] = W(lx, lz); kit.boxC(x, y, z, w, h, d, c, yaw, pitch, roll, glow); };
  const sol = (lx: number, y: number, lz: number, hx: number, hy: number, hz: number) => { const [x, z] = W(lx, lz); r.solid(x, y, z, swap ? hz : hx, hy, swap ? hx : hz); };
  const quad = (kit: AtlasKit, slot: Slot, lx: number, y: number, lz: number, w: number, h: number, face = 0, glow = 0, pitch = 0) => { const [x, z] = W(lx, lz); kit.quad(slot, x, y, z, w, h, yaw + face, glow, 0xffffff, pitch); };
  const item = (shape: 'box' | 'can' | 'bottle' | 'bag', slot: Slot, lx: number, y: number, lz: number, sx: number, sy: number, sz: number, face = 0) => { const [x, z] = W(lx, lz); a.item(shape, slot, x, y, z, sx, sy, sz, yaw + face); };
  const spot = (lx: number, lz: number, face: number): [number, number, number, number] => { const [x, z] = W(lx, lz); return [x, F, z, Math.atan2(Math.sin(yaw + face), Math.cos(yaw + face))]; };
  const lamp = (lx: number, y: number, lz: number, rr: number) => { const [x, z] = W(lx, lz); r.lamp(x, y, z, rr); };
  // ---------------- exterior ground-floor shell (always drawn): footprint perimeter, then the shop front + room walls
  const PIER = guns ? 0x2a2622 : 0x1c1d20, doorU = HW - 2.0;
  const pbox = (lx: number, lz: number, w: number, d: number, c: number) => { const [x, z] = WP(lx, lz); ext.box(x, F, z, w, GF, d, c, yaw); r.solid(x, F, z, swap ? d / 2 : w / 2, GF / 2, swap ? w / 2 : d / 2); };
  if (FW > HW + 0.05) {
    for (const sd of [-1, 1]) { pbox(sd * (FW - 0.1), 0, 0.2, s.Dv, s.color); pbox(sd * (HW + (FW - HW) / 2), FD - 0.12, FW - HW, 0.24, PIER); }
  }
  if (FD > HD + 0.05 || FW > HW + 0.05) pbox(0, -(FD - 0.1), s.Wt, 0.2, s.color);
  for (const sd of [-1, 1]) bx(ext, sd * (HW - 0.1), F, 0, 0.2, GF, s.Dv, s.color);
  bx(ext, 0, F, -(HD - 0.1), s.Wt, GF, 0.2, s.color);
  for (const sd of [-1, 1]) bx(ext, sd * (HW - 0.35), F, HD - 0.15, 0.7, GF, 0.3, PIER);
  const win: [number, number][] = [[-HW + 0.7, doorU - 1.05]];
  if (HW - 0.7 - (doorU + 1.05) > 0.5) win.push([doorU + 1.05, HW - 0.7]);
  for (const [u0, u1] of win) {
    bx(ext, (u0 + u1) / 2, F, HD - 0.12, u1 - u0, 0.45, 0.24, 0x2a2b2e);
    const [x, z] = W((u0 + u1) / 2, HD - 0.1), L = u1 - u0;
    r.window(x, F + 1.8, z, s.nx, s.nz, L / 2);
    pane(r.ext, x, F + 0.45, z, swap ? 0.04 : L, 2.75, swap ? L : 0.04, 'shop-glass');
    const [ix, iz] = W((u0 + u1) / 2, HD - 0.45);
    r.impostor(glowPanel(ix, F + 0.5, iz, swap ? 0.02 : L, 2.6, swap ? L : 0.02, 0xffe6c0, 'shop-impostor'));
  }
  for (const sd of [-1, 1]) bx(ext, doorU + sd * 0.925, F, HD - 0.12, 0.25, 3.2, 0.24, PIER);
  if (win.length < 2) bx(ext, (doorU + 1.05 + HW - 0.7) / 2, F, HD - 0.12, HW - 0.7 - doorU - 1.05 + 0.02, 3.2, 0.24, PIER);
  bx(ext, doorU, F + 2.6, HD - 0.12, 1.6, 0.6, 0.24, PIER);
  bx(ext, 0, F + 3.2, HD - 0.12, s.Wt - 1.4, 0.4, 0.24, PIER);
  bx(ext, 0, F + 3.6, HD - 0.06, s.Wt - 1.4, 1.0, 0.2, guns ? 0x2a1e16 : 0x111111);
  if (guns) { quad(sign, 'logoBrass', 0, F + 4.1, HD + 0.05, 3.6, 0.9); quad(sign, 'neonOpen', doorU, F + 2.95, HD + 0.02, 0.6, 0.6, 0, 1); bx(ext, 0, F + 3.25, HD + 0.12, s.Wt - 1.6, 0.3, 0.3, 0x3a3c40); }
  else { quad(sign, 'logoThread', 0, F + 4.1, HD + 0.05, 1.8, 0.9); bc(0, F + 3.38, HD + 0.6, s.Wt - 1.4, 0.04, 1.3, 0x1f4a3a, 0.35, 0, 0, ext); }
  // ---------------- room linings
  for (const sd of [-1, 1]) bx(k, sd * (IW + 0.02), F, 0, 0.04, CEIL - F, 2 * ID, guns ? 0xb8a888 : 0xf4f2ee);
  bx(k, 0, F, -(ID + 0.02), 2 * IW, CEIL - F, 0.04, guns ? 0xb8a888 : 0x1f4a3a);
  bx(k, 0, F + 3.2, ID, 2 * IW, CEIL - F - 3.2, 0.04, guns ? 0xb8a888 : 0xf4f2ee);
  for (const sd of [-1, 1]) bx(k, sd * (IW - 0.35), F, ID, 0.7, 3.2, 0.04, guns ? 0xb8a888 : 0xf4f2ee);
  for (const [u0, u1] of win) bx(k, (u0 + u1) / 2, F, ID, u1 - u0, 0.45, 0.04, 0x2a2b2e);
  for (const sd of [-1, 1]) { bx(k, sd * (IW - 0.02), F, 0, 0.02, 0.12, 2 * ID, 0x2a2622); }
  bx(k, 0, F, -(ID - 0.02), 2 * IW, 0.12, 0.02, 0x2a2622);
  if (guns) { for (const sd of [-1, 1]) bx(k, sd * (IW - 0.03), F, 0, 0.04, 1.0, 2 * ID, 0x4a3020); bx(k, 0, F, -(ID - 0.03), 2 * IW, 1.0, 0.04, 0x4a3020); }
  const [c0x, c0z] = W(-IW, -ID), [c1x, c1z] = W(IW, ID);
  r.ceiling(Math.min(c0x, c1x), Math.min(c0z, c1z), Math.max(c0x, c1x), Math.max(c0z, c1z), CEIL);
  const nu = Math.max(1, Math.min(4, Math.round(2 * IW / 3.2))), nv = Math.max(1, Math.min(3, Math.round(2 * ID / 3.2)));
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const u = -IW + (i + 0.5) * 2 * IW / nu, v = -ID + (j + 0.5) * 2 * ID / nv; bc(u, CEIL - 0.03, v, 1.2, 0.03, 0.6, 0xf4f8ff, 0, 0, 1.0); lamp(u, CEIL - 0.1, v, Math.max(4.2, 1.1 * IW / nu + 2)); }
  // floor
  if (guns) { for (let u = -IW; u < IW - 0.01; u += 0.6) for (let v = -ID; v < ID - 0.01; v += 0.6) bx(k, u + 0.3, F + 0.004, v + 0.3, 0.6, 0.01, 0.6, (Math.round(u / 0.6) + Math.round(v / 0.6)) % 2 ? 0x4a4c50 : 0x3e4044); }
  else for (let u = -IW, i = 0; u < IW - 0.01; u += 0.18, i++) bx(k, u + 0.09, F + 0.004, 0, 0.17, 0.01, 2 * ID, [0xb88a5a, 0xa87a4a, 0xc0946a][i % 3]);
  // shell colliders: sides, back, front pieces around the door
  for (const sd of [-1, 1]) sol(sd * (HW - 0.1), F, 0, 0.1, GF / 2, HD);
  sol(0, F, -(HD - 0.1), HW, GF / 2, 0.1);
  sol((-HW + doorU - 0.8) / 2, F, HD - 0.12, (doorU - 0.8 + HW) / 2, GF / 2, 0.14);
  sol((HW + doorU + 0.8) / 2, F, HD - 0.12, (HW - doorU - 0.8) / 2, GF / 2, 0.14);
  sol(doorU, F + 2.6, HD - 0.12, 0.8, (GF - 2.6) / 2, 0.14);
  const [dxw, dzw] = W(doorU, HD - 0.1);
  r.door('swing', dxw, F, dzw, s.nx, s.nz, 1.5, 2.55, glassMaterial(), 0xffffff);
  if (guns) gunShop(); else clothing();
  sign.flush(r.ext, 'shop-sign', (_signMat ??= new THREE.MeshStandardMaterial({ map: interiorAtlas(), emissiveMap: interiorAtlas(), emissive: 0xffffff, emissiveIntensity: 0.75, roughness: 0.5, alphaTest: 0.5 })));
  const [m0x, m0z] = W(-HW, -HD), [m1x, m1z] = W(HW, HD);
  const [cx, cz] = W(guns ? 0 : HW - 2.2, guns ? -ID + 1.6 : -ID + 2.3);
  r.finish(new THREE.Vector3(Math.min(m0x, m1x), F, Math.min(m0z, m1z)), new THREE.Vector3(Math.max(m0x, m1x), CEIL, Math.max(m0z, m1z)), { x: cx, y: F, z: cz, yaw },
    { x: W(0, HD)[0], z: W(0, HD)[1], nx: s.nx, nz: s.nz, dist: 35 });

  function clothing() {
    const TONES = [0x1f2a44, 0xe8e0d0, 0x8a2a2a, 0x2a5a4a, 0xd8b048, 0x6a6a72, 0xf27ab0, 0x3a8ad8, 0x141414, 0xc86a3a];
    quad(a, 'logoThread', 0, F + 2.9, -ID + 0.03, 2.4, 1.2, 0, 0.3); lamp(0, F + 2.4, -ID + 1.0, 3.0);
    // back-wall cubbies with folded stacks
    for (const sd of [-1, 1]) for (let row = 0; row < 3; row++) {
      const u0 = sd * 2.2, y = F + 0.9 + row * 0.55;
      bx(k, u0 + sd * 1.0, y - 0.03, -ID + 0.2, 2.2, 0.03, 0.38, 0xe8dcc8);
      for (let j = 0; j < 5; j++) for (let h = 0; h < 4; h++) bx(k, u0 + sd * (0.1 + j * 0.42), y + h * 0.055, -ID + 0.2, 0.34, 0.05, 0.28, TONES[(j + row * 3 + h) % TONES.length]);
    }
    // side-wall rails with side-hung garments
    for (const sd of [-1, 1]) {
      const v0 = -ID + 3.4, v1 = ID - 2.2, ux = sd * (IW - 0.3);
      if (v1 - v0 < 1) continue;
      bx(k, ux, F + 1.75, (v0 + v1) / 2, 0.03, 0.03, v1 - v0, 0x8a8e92);
      for (let v = v0 + 0.1, i = 0; v < v1 - 0.05; v += 0.14, i++) { bx(k, ux, F + 0.85 + (i % 3) * 0.06, v, 0.48, 0.88 - (i % 3) * 0.06, 0.04, TONES[(i * 3 + (sd > 0 ? 1 : 0)) % TONES.length]); bx(k, ux, F + 1.73, v, 0.02, 0.05, 0.02, 0x8a8e92); }
      r.look(...spot(sd * (IW - 1.3), (v0 + v1) / 2, sd > 0 ? Math.PI / 2 : -Math.PI / 2));
    }
    // floor racks: two T-rails and a round rack, two display tables, two mannequins in the window
    for (const [ru, rv] of [[-1.6, 0.4], [1.2, -0.6]]) {
      for (const e of [-1, 1]) { bx(k, ru + e * 0.8, F, rv, 0.04, 1.5, 0.04, 0x8a8e92); bx(k, ru + e * 0.8, F, rv, 0.4, 0.03, 0.04, 0x8a8e92); }
      bx(k, ru, F + 1.5, rv, 1.64, 0.03, 0.03, 0x8a8e92);
      for (let i = 0; i < 11; i++) bx(k, ru - 0.7 + i * 0.14, F + 0.65, rv, 0.04, 0.82, 0.46, TONES[(i * 7 + Math.round(ru * 3)) % TONES.length]);
      sol(ru, F, rv, 0.85, 0.8, 0.3);
    }
    const rr = -0.4, rv2 = ID - 4.2;
    k.prism(W(rr, rv2)[0], F, W(rr, rv2)[1], 0.04, 1.35, 0x8a8e92, 6); k.prism(W(rr, rv2)[0], F + 1.33, W(rr, rv2)[1], 0.6, 0.03, 0x8a8e92, 16);
    for (let i = 0; i < 16; i++) { const t = (i / 16) * Math.PI * 2; bc(rr + Math.cos(t) * 0.62, F + 0.95, rv2 + Math.sin(t) * 0.62, 0.42, 0.72, 0.04, TONES[(i * 3) % TONES.length], 0, 0); }
    sol(rr, F, rv2, 0.7, 0.7, 0.7);
    for (const [tu, tv] of [[-2.8, ID - 3.0], [2.2, ID - 2.6]]) {
      bx(k, tu, F, tv, 1.6, 0.74, 0.9, 0xc0946a); bx(k, tu, F + 0.74, tv, 1.64, 0.03, 0.94, 0xd8b08a);
      for (let j = 0; j < 6; j++) for (let h = 0; h < 3; h++) bx(k, tu - 0.6 + (j % 3) * 0.6, F + 0.77 + h * 0.05, tv - 0.2 + Math.floor(j / 3) * 0.4, 0.34, 0.045, 0.28, TONES[(j * 2 + h) % TONES.length]);
      sol(tu, F, tv, 0.8, 0.4, 0.45);
    }
    r.look(...spot(-2.8, ID - 2.1, Math.PI)); r.look(...spot(1.2, 0.3, Math.PI));
    for (const [mu, col] of [[-HW + 2.0, 0x1f2a44], [-HW + 3.4, 0x8a2a2a]] as [number, number][]) {
      const [x, z] = W(mu, ID - 1.0);
      k.prism(x, F, z, 0.2, 0.03, 0x1a1a1c, 10); k.prism(x, F, z, 0.02, 1.0, 0x8a8e92, 6);
      k.lump(x, F + 1.0, z, 0.2, 0.32, 0.13, col); k.lump(x, F + 1.32, z, 0.21, 0.16, 0.14, col); k.lump(x, F + 0.72, z, 0.19, 0.3, 0.12, 0x2a2a30);
      k.lump(x, F + 1.5, z, 0.05, 0.06, 0.05, 0xe8e4dc); k.lump(x, F + 1.58, z, 0.09, 0.12, 0.1, 0xe8e4dc);
      sol(mu, F, ID - 1.0, 0.22, 0.8, 0.22);
    }
    // counter + register, clerk behind
    const ku = HW - 2.2, kv = -ID + 3.0;
    bx(k, ku, F, kv, 2.4, 1.0, 0.7, 0x1f4a3a); bx(k, ku, F + 1.0, kv, 2.5, 0.04, 0.8, 0xd8b08a);
    bx(k, ku - 0.5, F + 1.04, kv - 0.05, 0.4, 0.08, 0.35, 0x1a1a1c); bc(ku - 0.5, F + 1.26, kv - 0.12, 0.42, 0.22, 0.04, 0x1a1a1c, -0.35);
    quad(a, 'register', ku - 0.5, F + 1.26, kv - 0.145, 0.4, 0.2, Math.PI, 0.5, 0.35);
    for (let i = 0; i < 5; i++) bx(k, ku + 0.6, F + 1.04 + i * 0.02, kv, 0.4, 0.02, 0.5, 0xf4f0e8);
    sol(ku, F, kv, 1.2, 0.5, 0.35);
    // changing cubicles (back-left): partitions, curtains, mirror, bench, light
    for (let i = 0; i < 2; i++) {
      const u = -IW + 0.75 + i * 1.5, v = -ID + 0.8;
      bx(k, u + 0.72, F, v, 0.05, 2.2, 1.5, 0xe8e4dc);
      bx(k, u, F + 0.3, v + 0.73, 1.3, 1.9, 0.04, i ? 0x2a5a4a : 0x8a2a2a);
      bx(k, u, F + 2.2, v + 0.73, 1.44, 0.03, 0.03, 0x8a8e92);
      bx(k, u, F + 0.4, -ID + 0.04, 0.6, 1.6, 0.02, 0xcfe4ec, 0.25);
      bx(k, u - 0.35, F, v - 0.1, 0.5, 0.45, 0.35, 0xc0946a);
      bc(u, CEIL - 0.03, v, 0.3, 0.03, 0.3, 0xfff0d8, 0, 0, 1.2);
      sol(u + 0.72, F, v, 0.03, 1.1, 0.75);
    }
    sol(-IW + 0.75 - 0.75, F, -ID + 0.8, 0.03, 1.1, 0.75);
    lamp(-IW + 1.5, F + 2.0, -ID + 0.8, 2.2);
    r.extra.changing = spot(-IW + 0.75, -ID + 0.75, Math.PI);
  }

  function gunShop() {
    const kv = -ID + 2.6;
    // pegboard back wall + logo, rifle racks on the side walls
    for (let u = -IW + 1.0; u < IW - 0.9; u += 1.0) for (let row = 0; row < 2; row++) quad(a, 'gunRack', u + 0.5, F + 1.75 + row * 1.0, -ID + 0.05, 0.98, 0.98, 0, 0.12);
    quad(a, 'logoBrass', 0, F + 3.55, -ID + 0.05, 3.6, 0.9, 0, 0.5);
    for (const sd of [-1, 1]) {
      const ux = sd * (IW - 0.12), v0 = kv + 1.2, v1 = ID - 1.4;
      if (v1 - v0 < 1) continue;
      for (const hy of [0.35, 1.55]) bx(k, ux, F + hy, (v0 + v1) / 2, 0.12, 0.08, v1 - v0, 0x5a3a24);
      for (let v = v0 + 0.15, i = 0; v < v1 - 0.1; v += 0.26, i++) {
        bc(ux - sd * 0.06, F + 0.52, v, 0.05, 0.36, 0.14, i % 3 ? 0x5a3a24 : 0x1a1a1c, 0, 0);
        bc(ux - sd * 0.06, F + 0.95, v, 0.05, 0.5, 0.07, 0x1a1a1c);
        bc(ux - sd * 0.06, F + 1.45, v, 0.025, 0.55, 0.025, 0x2a2a2c);
        if (i % 2) bc(ux - sd * 0.06, F + 1.12, v + 0.05, 0.04, 0.1, 0.18, 0x1a1a1c);
      }
      r.look(...spot(sd * (IW - 1.1), (v0 + v1) / 2, sd > 0 ? Math.PI / 2 : -Math.PI / 2));
      lamp(sd * (IW - 0.6), F + 2.2, (v0 + v1) / 2, Math.max(2.4, (v1 - v0) / 2 + 0.5));
    }
    // display counter: wood base, glass case on top with pistols on red felt, register; flip gap at the left end
    const u0 = -IW + 1.3, u1 = IW - 0.6, cl = u1 - u0, cu = (u0 + u1) / 2;
    bx(k, cu, F, kv, cl, 0.85, 0.75, 0x3a2618); bx(k, cu, F + 0.85, kv, cl + 0.04, 0.04, 0.79, 0x2a1a10);
    bx(k, cu, F + 0.89, kv, cl - 0.1, 0.01, 0.65, 0x7a1a1a);
    for (let i = 0; i < Math.floor(cl / 0.45); i++) {
      const u = u0 + 0.3 + i * 0.45;
      bc(u, F + 0.92, kv, 0.2, 0.03, 0.12, 0x1a1a1c, 0, 0); bc(u - 0.06, F + 0.92, kv + 0.07, 0.04, 0.03, 0.1, 0x3a2a20, 0, 0);
    }
    for (const [x, y, z, w, h, d] of [[cu, F + 0.89, kv + 0.37, cl, 0.25, 0.01], [cu, F + 0.89, kv - 0.37, cl, 0.25, 0.01], [cu, F + 1.14, kv, cl, 0.01, 0.75]]) { const [wx, wz] = W(x, z); r.glass(wx, y, wz, swap ? d : w, h, swap ? w : d); }
    bx(k, cu, F + 0.86, kv + 0.36, cl, 0.03, 0.02, 0xfff0d0, 1.2);
    bx(k, u1 - 0.6, F + 1.15, kv - 0.1, 0.4, 0.08, 0.35, 0x1a1a1c); bc(u1 - 0.6, F + 1.36, kv - 0.17, 0.42, 0.22, 0.04, 0x1a1a1c, -0.35);
    quad(a, 'register', u1 - 0.6, F + 1.36, kv - 0.195, 0.4, 0.2, Math.PI, 0.5, 0.35);
    sol(cu, F, kv, cl / 2, 0.58, 0.4);
    r.extra.buy = spot(0, kv + 0.95, Math.PI);
    // ammo gondola + accessory shelf (labelled boxes), security bars inside the windows
    const gv = ID - 3.2;
    bx(k, -0.6, F, gv, 3.0, 0.15, 0.9, 0x3a3c40); bx(k, -0.6, F, gv, 3.0, 1.5, 0.06, 0x6a6e72);
    for (let sh = 0; sh < 3; sh++) for (const sd of [-1, 1]) {
      const y = F + 0.15 + sh * 0.44;
      bx(k, -0.6, y, gv + sd * 0.22, 3.0, 0.03, 0.42, 0x9aa0a4);
      for (let j = 0; j < 14; j++) item('box', sh === 1 ? 11 : 14, -2.0 + j * 0.2, y + 0.03, gv + sd * 0.28, 0.15, 0.1 + (sh % 2) * 0.05, 0.1, sd > 0 ? 0 : Math.PI);
    }
    sol(-0.6, F, gv, 1.5, 0.75, 0.45);
    r.look(...spot(-0.6, gv + 0.95, Math.PI));
    for (const [w0, w1] of win) for (let u = w0 + 0.1; u < w1; u += 0.16) bx(k, u, F + 0.45, ID - 0.12, 0.025, 2.75, 0.025, 0x1a1a1c);
  }
}
