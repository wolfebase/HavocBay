import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import type { DressKit } from './DressKit';
import type { Frontage, Part } from './BlockPlan';

/**
 * ShopArt - ground-floor shop fronts with depth: panelled or stone piers, stepped window frames, display sills, deep door frames with
 * real door leaves, side lights, lamps, flower boxes and menu boards. In front of the wall shader's shop window (FacadeGlsl.ts), which
 * keeps drawing the glass, the rooms and the shop names (3.6 - 4.45 m stays free). Everything goes through the DressKit into the merged
 * street meshes: no material and no draw of its own. At most 0.30 m deep below 3.6 m, as the parts it replaces. ?shopfronts=0 = off.
 */
export const SHOP_ART = !IS_MOBILE && (() => { try { return new URLSearchParams(location.search).get('shopfronts') !== '0'; } catch { return true; } })();

type Look = 'timber' | 'steel' | 'stone' | 'deco';
interface Scheme { look: Look; main: number; trim: number; metal: number; base: number }
const S = (look: Look, main: number, trim: number, metal: number, base: number): Scheme => ({ look, main, trim, metal, base });
/** muted street colours per district: frame, light trim, metal, plinth */
const SCHEMES: Record<string, Scheme[]> = {
  downtown: [S('steel', 0x24262a, 0x3a3d42, 0x8a8f94, 0x3c3b39), S('stone', 0xb8ad98, 0xcdc4b1, 0x4a3c28, 0x5a564e), S('steel', 0x4a3c2c, 0x8f7345, 0x9c7f4c, 0x2f2c29), S('timber', 0x1f2c40, 0x33445e, 0xa08a56, 0x35363a)],
  midtown: [S('timber', 0x1e3c31, 0x35594a, 0xa08a56, 0x3a3835), S('timber', 0x5a2620, 0x7a3b32, 0xa08a56, 0x3a3532), S('stone', 0xb3a58c, 0xc9bea8, 0x3a3834, 0x585249), S('timber', 0x23304a, 0x3b4c6c, 0x9a9da2, 0x35363a), S('steel', 0x222427, 0x3b3e43, 0x8a8f94, 0x45423e), S('timber', 0x4a3424, 0x6b4e36, 0xa08a56, 0x34302c)],
  neon: [S('steel', 0x191a1f, 0x34363e, 0x8a8f94, 0x26262b), S('deco', 0x2a2438, 0x4a4060, 0x9a8a5a, 0x26242c), S('deco', 0x1f2f3a, 0x3a5462, 0x8a8f94, 0x262a2e)],
  beach: [S('deco', 0xd9d2c2, 0xeee8da, 0x7fa8a4, 0x9a9486), S('deco', 0xa9c4bd, 0xe6e2d6, 0x8a8f94, 0x8c8a80), S('timber', 0xd8d4c8, 0xeae6da, 0x6f8f92, 0x8c867a), S('deco', 0xd6b7a4, 0xece4d8, 0x9a8a5a, 0x94897c)],
  docks: [S('steel', 0x3a4046, 0x565d64, 0x8a8f94, 0x4a4844), S('timber', 0x4a3b2c, 0x655240, 0x6f747a, 0x44403a)],
  suburbs: [S('timber', 0xc9c4b6, 0xe2ded2, 0x8a7a50, 0x8a8478), S('timber', 0x54493a, 0x786a55, 0xa08a56, 0x5a554c)],
};
const tone = (c: number, k: number) => { const f = (s: number) => Math.min(255, Math.round(((c >> s) & 255) * k)); return (f(16) << 16) | (f(8) << 8) | f(0); };
const LEAVES = [0x3b5a2c, 0x4a6a34, 0x2f4d2a], BLOOM = [0xa8483e, 0xc9a24a, 0xb56a86, 0xd8d2c4], WARM = 0xffd8a0;

export function shopfrontArt(k: DressKit, f: Frontage, p: Part): { bays: number; doors: number } {
  let s = Math.floor(Math.abs(Math.sin(f.x * 12.9898 + f.z * 78.233 + f.nx * 3.7 + f.nz * 9.1) * 43758.5453) * 1000) % 2147483646 + 1;
  const R = () => ((s = (s * 16807) % 2147483647) / 2147483647), pick = <T,>(a: T[]) => a[Math.floor(R() * a.length) % a.length];
  const yaw = Math.atan2(f.nx, f.nz), tx = f.nz, tz = -f.nx, L = f.len, y0 = p.y0, list = SCHEMES[f.dk] ?? SCHEMES.midtown;
  /**
   * box: t along the wall, y bottom, o0..o1 distance from the wall. Only faces somebody can see are written (the kit covers 9 km of shop
   * fronts): never the back; uprights without top and bottom; rails without ends; no undersides below 0.5 m, no tops above 2.2 m;
   * a panel that stands out less than 3 cm is its front only. ends: 1 | 2 = this rail ends in the open at its right | left side.
   */
  const B = (t: number, y: number, o0: number, o1: number, w: number, h: number, c: number, glow = 0, ends = 0) => {
    const o = (o0 + o1) / 2, up = h > w * 1.5, rail = w > h * 3;
    let m = 16; if (o1 - o0 > 0.03 || o0 === 0) { m |= rail ? ends : 3; if (!up) { if (y + h < 2.2 || o1 > 0.42) m |= 4; if (y >= 0.5) m |= 8; } }
    k.box(f.x + tx * t + f.nx * o, y0 + y, f.z + tz * t + f.nz * o, w, h, o1 - o0, c, yaw, glow, m);
  };
  const nb = Math.max(1, Math.floor(L / 5 + 0.02)), bw = L / nb, doorBay = Math.floor(R() * nb); let doors = 0;
  // one owner per one to three bays: neighbouring shops do not look alike
  const own: Scheme[] = []; for (let b = 0; b < nb;) { const c = pick(list), n = 1 + Math.floor(R() * 2.4); for (let i = 0; i < n && b < nb; i++) own[b++] = c; }

  // ---- piers
  const pier = (t: number, w: number, c: Scheme) => {
    B(t, 0, 0, 0.3, w + 0.04, 0.26, c.base, 0, 3);
    if (c.look === 'steel') { B(t, 0.26, 0, 0.2, w - 0.08, 3.06, c.main); for (const e of [-1, 1]) B(t + e * (w / 2 - 0.05), 0.26, 0, 0.245, 0.05, 3.06, c.trim); return; }
    if (c.look === 'stone') { for (let i = 0; i < 5; i++) B(t, 0.26 + i * 0.6, 0, i % 2 ? 0.225 : 0.245, w - (i % 2 ? 0.06 : 0.02), 0.575, i % 2 ? tone(c.main, 0.95) : c.main); B(t, 0.26, 0, 0.2, w - 0.08, 3.0, tone(c.main, 0.62)); B(t, 3.2, 0, 0.29, w + 0.06, 0.12, c.trim, 0, 3); return; }
    B(t, 0.26, 0, 0.2, w - 0.04, 2.9, c.main);
    if (c.look === 'deco') { const n = w > 0.7 ? 4 : 3; for (let i = 0; i < n; i++) B(t + (i - (n - 1) / 2) * ((w - 0.1) / n), 0.26, 0, 0.255, (w - 0.1) / n - 0.05, 2.75, c.trim); B(t, 3.0, 0, 0.28, w, 0.32, c.main); B(t, 3.08, 0, 0.3, w + 0.05, 0.08, c.trim, 0, 3); return; }
    // timber: raised stiles round two sunk panels, moulded cap with a bracket
    for (const e of [-1, 1]) B(t + e * (w / 2 - 0.08), 0.26, 0, 0.24, 0.1, 2.9, c.main); B(t, 0.98, 0, 0.238, w - 0.14, 0.12, c.main); B(t, 0.42, 0.2, 0.215, w - 0.36, 0.46, tone(c.main, 1.18)); B(t, 1.22, 0.2, 0.215, w - 0.36, 1.6, tone(c.main, 1.18));
    B(t, 3.08, 0, 0.3, w + 0.05, 0.1, c.trim, 0, 3);
  };
  for (let i = 0; i <= nb; i++) { const end = i === 0 || i === nb; pier(end ? (i ? L / 2 - 0.3 : -L / 2 + 0.3) : -L / 2 + i * bw, end ? 0.6 : 0.9, own[Math.min(nb - 1, i)]); }

  // ---- fascia (its top at 3.6 m, below the painted names) and the cornice above them, per owner
  for (let b = 0, e = 0; b < nb; b = e) {
    const c = own[b]; e = b + 1; while (e < nb && own[e] === c) e++;
    const w = (e - b) * bw, t = -L / 2 + b * bw + w / 2, q = (e === nb ? 1 : 0) | (b === 0 ? 2 : 0);
    B(t, 3.32, 0, 0.38, w, 0.2, c.main, 0, q); B(t, 3.52, 0, 0.44, w, 0.06, c.trim, 0, q);
    B(t, 4.44, 0, 0.18, w, 0.07, c.main, 0, q); B(t, 4.51, 0, 0.3, w, 0.07, c.trim, 0, q);
  }

  // ---- windows and doors
  for (let b = 0; b < nb; b++) {
    const c = own[b], tc = -L / 2 + (b + 0.5) * bw, inner = bw - 0.9, wood = c.look === 'timber', fw = c.look === 'steel' ? 0.05 : 0.08;
    B(tc, 3.24, 0, 0.12, inner, 0.08, c.main); for (const e of [-0.28, 0.28]) B(tc + e * inner, 3.3, 0.18, 0.3, 0.14, 0.03, 0xfff0d8, 1); // head and soffit lights
    const hasDoor = b === doorBay || (nb > 2 && R() < 0.3), dw = hasDoor ? (inner > 3.6 && R() < 0.5 ? 1.8 : 1.05) : 0, side = R(), dOff = hasDoor && inner > 2.6 ? (side < 0.34 ? 0 : (side < 0.67 ? -1 : 1) * (inner / 2 - dw / 2 - 0.2)) : 0;
    const segs: [number, number][] = hasDoor ? [[-inner / 2, dOff - dw / 2 - 0.16], [dOff + dw / 2 + 0.16, inner / 2]] : [[-inner / 2, inner / 2]];
    const plants = f.dk !== 'docks' && R() < 0.3;
    for (const [a, e] of segs) {
      const w = e - a, t = tc + (a + e) / 2; if (w < 0.12) continue;
      // riser with panels, sill, stepped frame, glazing bars
      B(t, 0, 0, 0.1, w, 0.12, c.base); B(t, 0.12, 0, 0.07, w, 0.33, c.look === 'stone' || c.look === 'steel' ? c.base : c.main);
      if (wood && w > 0.5) { const n = Math.max(1, Math.round(w / 1.4)); for (let i = 0; i < n; i++) B(t + ((i + 0.5) / n - 0.5) * w, 0.17, 0.07, 0.092, w / n - 0.14, 0.22, tone(c.main, 1.2)); }
      B(t, 0.45, 0, 0.2, w + 0.02, 0.05, c.trim);
      for (const q of [-1, 1]) { B(t + q * (w / 2 - fw / 2), 0.5, 0, 0.13, fw, 2.74, c.main); }
      B(t, 2.71, 0, 0.09, w - 2 * fw, 0.08, c.main);
      if (w > 1.3) { const n = c.look === 'steel' ? Math.round(w / 1.9) : Math.round(w / 1.25); for (let i = 1; i < n; i++) B(t + (i / n - 0.5) * w, 0.5, 0, 0.075, c.look === 'steel' ? 0.035 : 0.05, 2.22, c.main); const m = wood || c.look === 'deco' ? n * 2 : n; for (let i = 1; i < m; i++) B(t + (i / m - 0.5) * w, 2.79, 0, 0.05, 0.035, 0.45, c.main); }
      if (plants && w > 1.2) {
        const bw2 = Math.min(w - 0.5, 1.7); B(t, 0.5, 0.1, 0.29, bw2, 0.17, wood ? tone(c.main, 0.8) : 0x54453a); const n = Math.round(bw2 / 0.34), g = pick(LEAVES), fl = pick(BLOOM);
        for (let i = 0; i < n; i++) { const q = t + ((i + 0.5) / n - 0.5) * (bw2 - 0.1), X = f.x + tx * q + f.nx * 0.2, Z = f.z + tz * q + f.nz * 0.2; k.lump(X, y0 + 0.62, Z, 0.21, 0.12 + 0.04 * R(), 0.11, tone(g, 0.85 + 0.3 * R()), yaw + R()); if (i % 2) k.lump(X + f.nx * 0.05, y0 + 0.8, Z + f.nz * 0.05, 0.06, 0.05, 0.05, fl, R() * 3); }
      }
    }
    if (!hasDoor) continue;
    doors++;
    const t = tc + dOff, H = 2.42, leafs = dw > 1.5 ? 2 : 1, lw = dw / leafs, leaf = wood ? tone(c.main, 1.1) : c.look === 'stone' ? 0x4a3524 : c.main, brass = c.look === 'steel' || c.look === 'deco' ? 0xb4b8bc : 0xa88f56;
    // deep frame: jambs and head stand forward, so the leaves read as set back; step and mat
    for (const q of [-1, 1]) { B(t + q * (dw / 2 + 0.08), 0, 0, 0.27, 0.16, 3.24, c.main); B(t + q * (dw / 2 + 0.08), 0, 0, 0.29, 0.18, 0.24, c.base); B(t + q * (dw / 2 + 0.08), 0.5, 0.27, 0.285, 0.08, 2.1, c.trim); }
    B(t, H + 0.06, 0, 0.25, dw, 0.1, c.main); B(t, 3.14, 0, 0.25, dw, 0.1, c.main); B(t, H + 0.16, 0, 0.07, 0.035, 0.56, c.main);
    B(t, 0, 0, 0.29, dw, 0.025, 0x77736a); B(t, H + 0.03, 0.09, 0.17, 0.2, 0.03, WARM, 1);
    for (let l = 0; l < leafs; l++) {
      const q = t - dw / 2 + lw * (l + 0.5), st = c.look === 'steel' ? 0.06 : 0.11, hand = leafs === 2 ? (l ? -1 : 1) : 1;
      for (const e of [-1, 1]) B(q + e * (lw / 2 - st / 2 - 0.006), 0.03, 0, 0.06, st, H, leaf);
      B(q, 0.03, 0, 0.06, lw - 0.02, c.look === 'steel' ? 0.44 : 0.62, leaf); B(q, H - st, 0, 0.06, lw - 0.02, st + 0.03, leaf); if (c.look !== 'steel') { B(q, 0.17, 0.06, 0.075, lw - 0.36, 0.36, tone(leaf, 1.2)); B(q, 0.04, 0.06, 0.068, lw - 0.1, 0.1, brass); }
      const h = q + hand * (lw / 2 - st / 2 - 0.01); if (c.look === 'steel') B(h, 0.75, 0.09, 0.115, 0.03, 0.95, brass); else { B(h, 0.98, 0.06, 0.07, 0.05, 0.22, brass); B(h, 1.05, 0.07, 0.12, 0.03, 0.03, brass); }
      if (l === 0) { B(q, 1.6, 0.03, 0.045, 0.2, 0.15, 0x2f3a36); for (let i = 0; i < 4; i++) B(q - (i ? 0.02 : 0), 1.713 - i * 0.027, 0.045, 0.047, i ? 0.13 - 0.02 * (i % 2) : 0.1, i ? 0.009 : 0.016, 0xd8d2c2); } // opening hours
    }
    const free = segs.some(([a, e]) => e - a > 0.8), q = t + (dOff > 0 ? -1 : 1) * (dw / 2 + 0.08);
    if (R() < 0.45) { B(q, 1.98, 0.285, 0.31, 0.07, 0.2, 0x1c1d1f); B(q, 1.9, 0.29, 0.4, 0.12, 0.2, WARM, 1); B(q, 2.1, 0.28, 0.41, 0.16, 0.03, 0x1c1d1f); }
    else if (free && R() < 0.5) { B(q, 1.25, 0.285, 0.31, 0.15, 0.4, 0x2c2622); B(q, 1.28, 0.31, 0.315, 0.12, 0.34, 0xe0d8c4, 0.25); for (let i = 0; i < 6; i++) B(q - (i % 2) * 0.012, 1.57 - i * 0.045, 0.315, 0.317, i ? 0.085 - (i % 2) * 0.02 : 0.06, 0.012, 0x4a4038); } // menu board
  }
  return { bays: nb, doors };
}

/**
 * Canvas awning for Signs.ts, same frame as its awningGeo(): 1 wide, 1 deep along -z from the wall at z 0, front edge drops 0.45, stripes
 * along x. The cloth sags between its ribs, the front hangs in scallops, the ends are closed.
 */
export function foldedAwning(ribs = 6, sub = 2): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], n = ribs * sub, sag = (u: number) => 0.035 * Math.abs(Math.sin(u * ribs * Math.PI)), top = (u: number, v: number): number[] => [u - 0.5, -0.45 * v - sag(u) * Math.sin(Math.PI * Math.min(1, v * 0.9 + 0.05)) - 0.05 * Math.sin(Math.PI * v), -v];
  const tri = (...q: [number[], number, number][]) => { for (const i of q.length > 3 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2]) { pos.push(...q[i][0]); uv.push(q[i][1], q[i][2]); } };
  for (let i = 0; i < n; i++) { const a = i / n, b = (i + 1) / n; for (let j = 0; j < 3; j++) { const c = j / 3, d = (j + 1) / 3; tri([top(a, c), a, c], [top(b, c), b, c], [top(b, d), b, d], [top(a, d), a, d]); } const e = (u: number) => { const [x, y, z] = top(u, 1); return [x, y - 0.17 - 0.07 * Math.sqrt(Math.abs(Math.sin(u * ribs * Math.PI))), z - 0.02]; }; tri([top(a, 1), a, 1], [top(b, 1), b, 1], [e(b), b, 1], [e(a), a, 1]); }
  for (const u of [0.001, 0.999]) tri([top(u, 0), u, 0], [top(u, 1), u, 1], [[u - 0.5, -0.5, 0], u, 0]);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals(); return g;
}
