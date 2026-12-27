import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { Hull, Kit, makeAtlas, type Atlas, type Swatch } from './ModelKit';
import type { BoatModel, BoatStyle } from './BoatModel';

/**
 * HeroBoats - speedboats, water scooter, skimmer, fishing boat and yacht with smooth flared hulls, spray rails, rounded moulded decks, upholstery,
 * wrap-round screens and proper outboards. Same length, width, water line, deck and seat height as BoatModel.ts, still two draw calls (boat + glass).
 * Geometry is cached per boat and shared; the one small swatch texture is shared by all boats. `?heroboats=0` = the old models.
 */
export const HERO_BOATS = (() => { try { return new URLSearchParams(location.search).get('heroboats') !== '0'; } catch { return true; } })();
const PHONE = IS_MOBILE, KEEL = -0.2, WL = 0.3;
type V3 = [number, number, number];
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** smooth sheet through a grid of points, optionally only some rows of it (so colours can change without a crease) */
function sheet(g: V3[][], r0 = 0, r1 = g.length - 1, up?: V3) {
  const C = g[0].length, P: number[] = [], N: number[] = [], I: number[] = [], a = new THREE.Vector3(), b = new THREE.Vector3(), R = g.length;
  for (let r = r0; r <= r1; r++) for (let c = 0; c < C; c++) { const p = g[r][c], q = g[Math.min(R - 1, r + 1)][c], o = g[Math.max(0, r - 1)][c], e = g[r][Math.min(C - 1, c + 1)], w = g[r][Math.max(0, c - 1)]; a.set(q[0] - o[0], q[1] - o[1], q[2] - o[2]); b.set(e[0] - w[0], e[1] - w[1], e[2] - w[2]); a.cross(b); if (a.lengthSq() < 1e-14) a.set(0, 0, 1); a.normalize(); P.push(...p); N.push(a.x, a.y, a.z); }
  const n = r1 - r0; for (let r = 0; r < n; r++) for (let c = 0; c < C - 1; c++) { const i = r * C + c; I.push(i, i + C, i + 1, i + 1, i + C, i + C + 1); }
  if (up) { let s = 0; for (let i = 0; i < N.length; i += 3) s += N[i] * up[0] + N[i + 1] * up[1] + N[i + 2] * up[2]; if (s < 0) { for (let i = 0; i < N.length; i++) N[i] *= -1; for (let i = 0; i < I.length; i += 3) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; } } }
  const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); o.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); o.setIndex(I); return o;
}
const rbox = (w: number, h: number, d: number, r = 0.06) => { // cushion: a box with rounded edges
  const g = new THREE.BoxGeometry(w, h, d, 4, 3, 4), p = g.attributes.position, n = g.attributes.normal, q = Math.min(r, w / 2, h / 2, d / 2);
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), snap = (v: number, H: number) => (Math.abs(v) > H - 1e-5 ? Math.sign(v) * H : Math.sign(v) * Math.min(Math.abs(v) * (4 * (H - q * 0.3)) / (2 * H), H - q * 0.3)), X = snap(x, w / 2), Y = snap(y, h / 2), Z = snap(z, d / 2), cx = Math.min(w / 2 - q, Math.max(q - w / 2, X)), cy = Math.min(h / 2 - q, Math.max(q - h / 2, Y)), cz = Math.min(d / 2 - q, Math.max(q - d / 2, Z)), dx = X - cx, dy = Y - cy, dz = Z - cz, l = Math.hypot(dx, dy, dz) || 1; p.setXYZ(i, cx + (dx / l) * q, cy + (dy / l) * q, cz + (dz / l) * q); n.setXYZ(i, dx / l, dy / l, dz / l); }
  return g;
};

function build(st: BoatStyle, len: number, wid: number) {
  const k = new Kit(PHONE ? 0.6 : 1), gl = new Kit(PHONE ? 0.6 : 1), hl = len / 2, hw = wid / 2, jet = st.kind === 'jetski' || st.kind === 'skimmer', yacht = st.kind === 'yacht';
  const free = jet && st.kind === 'jetski' ? 0.36 : yacht ? 1.0 : 0.72, DECK = WL + free - 0.06, sheer = yacht ? 0.75 : jet ? 0.16 : 0.3, dark = 0x14181e, chrome = 0xd8dde2, seat = st.kind === 'jetski' ? 0x1a1d22 : yacht ? 0xf0e8d8 : 0xefe6d6, piping = st.stripe;
  // ---- hull: rows keel -> gunwale, stations stern -> bow with a raked, flared bow
  const NZ = k.seg(30, 14), top = (t: number) => WL + free + sheer * t * t - (yacht ? 0 : 0.05 * ss(0.25, 0, t)), plan = (t: number) => (t < 0.42 ? 1 - 0.07 * ((0.42 - t) / 0.42) ** 2 : Math.pow(Math.max(0, 1 - ((t - 0.42) / 0.58) ** 2.3), 0.62));
  // row: [height share, width share, rake share]
  const rows: [number, number][] = [[0, 0], [0.16, 0.3], [0.34, 0.6], [0.44, 0.76], [0.47, 0.8], [0.485, 0.84], [0.6, 0.88], [0.72, 0.925], [0.82, 0.96], [0.93, 0.995], [1, 0.985]];
  const pt = (t: number, h: number, w: number): V3 => { const keel = KEEL + (t > 0.5 ? ((t - 0.5) / 0.5) ** 2.2 * (WL - KEEL + 0.25) : 0), g = top(t), y = keel + (g - keel) * h, bow = ss(0.55, 1, t), z = -hl + t * len - bow * (1 - h) * (yacht ? 1.1 : 0.62) * (len / 8); return [hw * plan(t) * (w * (1 - bow * 0.35 * (1 - h)) + bow * 0.04 * h), y, z]; };
  const grid = rows.map(([h, w]) => Array.from({ length: NZ + 1 }, (_, i) => { const t = 1 - (1 - i / NZ) ** 1.35; return pt(t, h, w); }));
  const side = (r0: number, r1: number, sw: Swatch, col: number) => k.pair(() => sheet(grid, r0, r1, [1, -0.2, 0]), sw, col);
  side(0, 5, 'satin', yacht ? 0x7a1f1f : 0x16202c); side(5, 7, 'paint', st.hull); side(7, 8, 'paint', st.stripe); side(8, 10, 'paint', st.hull);
  k.pair(() => sheet([0, 5].map(() => 0).length ? [[...rows.map(([h, w]) => pt(0, h, w))], [...rows.map(([h, w]): V3 => { const p = pt(0, h, w); return [0, p[1], p[2]]; })]] : [], 0, 1, [0, 0, -1]), 'paint', st.hull); // transom
  // rub rail, rounded coaming and deck; the deck lies DECK high, the coaming rolls over the gunwale
  const rim = grid[10], deckIn = 0.86;
  k.pair(() => sheet([rim, rim.map(([x, y, z]): V3 => [x * 0.97, y + 0.035, z]), rim.map(([x, y, z]): V3 => [x * 0.92, y + 0.03, z - 0.01]), rim.map(([x, _y, z], i): V3 => [x * deckIn, Math.max(DECK, _y - 0.1) + 0.0 * i, z - 0.03])], 0, 3, [0, 1, 0]), 'paint', st.hull);
  k.pair(() => sheet([rim.map(([x, y, z]): V3 => [x * deckIn, Math.max(DECK, y - 0.1), z - 0.03]), rim.map(([, y, z]): V3 => [0, Math.max(DECK, y - 0.1) + 0.03, z - 0.03])], 0, 1, [0, 1, 0]), 'fabric', st.deck);
  for (const s of [-1, 1]) k.tube(rim.filter((_, i) => i % 3 === 0 || i === NZ).map(([x, y, z]): V3 => [s * (x + 0.012), y - 0.03, z]), 0.028, 'rubber', dark, 26, 6);
  if (!jet) for (let i = -4; i <= 4; i++) k.add(new THREE.BoxGeometry(0.012, 0.006, len * 0.62), 'plastic', 0x4a3a2a, { p: [i * hw * 0.17, DECK + 0.032, -len * 0.14] }); // caulking lines of the planked deck
  const rail = (pts: V3[], r = 0.02) => { for (const s of [-1, 1]) { k.tube(pts.map(([x, y, z]): V3 => [s * x, y, z]), r, 'chrome', chrome, 20, 7); pts.forEach(([x, y, z], i) => { if (i && i < pts.length - 1) { const t = (z + hl) / len, yy = top(t); k.tube([[s * x, y, z], [s * x * 1.02, yy, z - 0.03]], r * 0.85, 'chrome', chrome, 3, 6); } }); } };
  const bench = (x: number, y: number, z: number, w: number, d = 0.5, back = 0.48) => { k.add(rbox(w, 0.2, d), 'leather', seat, { p: [x, y, z] }); if (back) { k.add(rbox(w, back, 0.14), 'leather', seat, { p: [x, y + 0.08 + back / 2, z - d / 2 + 0.02], r: [-0.18, 0, 0] }); k.add(rbox(w * 1.01, 0.05, 0.15, 0.02), 'leather', piping, { p: [x, y + 0.1 + back * 0.82, z - d / 2 - 0.03], r: [-0.18, 0, 0] }); } };
  const outboard = (x: number, s: number) => {
    const h = new Hull([{ z: 0.42, y: 0, w: 0.05, t: 0.06, b: 0.2 }, { z: 0.36, y: 0, w: 0.2, t: 0.2, b: 0.24, n: 2.6 }, { z: 0.05, y: 0, w: 0.25, t: 0.33, b: 0.26, n: 2.9 }, { z: -0.25, y: 0, w: 0.23, t: 0.28, b: 0.26, n: 2.8 }, { z: -0.45, y: 0, w: 0.05, t: 0.08, b: 0.18 }]), c = new Kit(k.detail); c.hull(h, null, { along: 18, around: 18, tint: 0xffffff }); const y = DECK + 0.32 * s, z = -hl - 0.36;
    k.add(c.build('o'), 'paint', 0x1a1e24, { p: [x, y, z], s: [s, s, s] }); k.pair(() => new THREE.BoxGeometry(0.012, 0.07, 0.5), 'paint', st.stripe, { p: [0.0001, 0, 0] }); k.add(new THREE.BoxGeometry(0.52 * s, 0.05, 0.5 * s), 'paint', st.stripe, { p: [x, y - 0.02, z] });
    k.wing([{ p: [x, y - 0.2 * s, z + 0.16], c: 0.36 * s, th: 0.2 * s }, { p: [x, WL - 0.3, z + 0.12], c: 0.3 * s, th: 0.13 * s }, { p: [x, WL - 0.85, z + 0.08], c: 0.26 * s, th: 0.05 }], 'y', null, 0x2a3038, 'satin'); k.add(new THREE.SphereGeometry(0.09 * s, 12, 8), 'satin', 0x2a3038, { p: [x, WL - 0.62, z - 0.02], s: [1, 1, 2.8] });
    for (let i = 0; i < 3; i++) k.add(new THREE.BoxGeometry(0.09, 0.2 * s, 0.02), 'steel', 0xb5bac0, { p: [x + Math.sin(i * 2.094) * 0.11 * s, WL - 0.62 + Math.cos(i * 2.094) * 0.11 * s, z - 0.27 * s], r: [0, 0.5, -i * 2.094] }); k.add(new THREE.BoxGeometry(0.3 * s, 0.4, 0.2), 'plastic', dark, { p: [x, DECK - 0.12, -hl - 0.04] }); };
  /** wrap-round screen: glass between a base curve and a raked top, chrome top rail */
  const screen = (z: number, w: number, h: number, rake: number, wrap: number, y = DECK) => {
    const n = 14, row = (q: number): V3[] => Array.from({ length: n + 1 }, (_, i) => { const u = (i / n) * 2 - 1; return [u * w * (1 - 0.12 * q), y + h * q * (1 - 0.35 * Math.abs(u) ** 3), z - rake * q - wrap * Math.abs(u) ** 2.4]; });
    gl.add(sheet([row(0), row(0.5), row(1)], 0, 2, [0, 0.2, 1]), 'glassy', 0xffffff); k.tube(row(1).filter((_, i) => i % 2 === 0), 0.022, 'chrome', chrome, 22, 6); k.tube(row(0).filter((_, i) => i % 2 === 0), 0.03, 'plastic', dark, 22, 6); };
  const wheel = (x: number, y: number, z: number) => { k.add(new THREE.TorusGeometry(0.17, 0.022, 7, 20), 'leather', dark, { p: [x, y, z], r: [-0.55, 0, 0] }); for (const a of [0, 2.1, 4.2]) k.add(new THREE.BoxGeometry(0.025, 0.17, 0.015), 'steel', chrome, { p: [x + Math.sin(a) * 0.085, y + Math.cos(a) * 0.075, z + Math.cos(a) * 0.045], r: [-0.55, 0, -a] }); };
  const dash = (z: number, w: number, y = DECK) => { k.add(rbox(w, 0.42, 0.5, 0.1), 'paint', st.hull, { p: [0, y + 0.2, z] }); k.add(new THREE.BoxGeometry(w * 0.9, 0.2, 0.02), 'black', dark, { p: [0, y + 0.3, z - 0.255], r: [-0.25, 0, 0] }); for (const q of [-0.3, -0.12, 0.2]) k.add(new THREE.CircleGeometry(0.06, 12), 'screen', 0x6fe0ff, { p: [q * w, y + 0.31, z - 0.272], r: [-0.25 , Math.PI, 0] }); };
  const lamps = (y: number, z: number, x: number) => { k.add(new THREE.SphereGeometry(0.045, 8, 6), 'lens', 0xff2a1e, { p: [x, y, z], s: [0.7, 0.8, 1.6] }); k.add(new THREE.SphereGeometry(0.045, 8, 6), 'lens', 0x22ff66, { p: [-x, y, z], s: [0.7, 0.8, 1.6] }); };
  /** rounded cabin: raked loops, dark glass band as part of the shell */
  const cabin = (z0: number, z1: number, w: number, y0: number, h: number, rakeF: number, rakeR: number, band: [number, number], roof: number) => {
    const n = k.seg(34, 18), loop = (q: number): V3[] => Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * Math.PI * 2, e = 2 / 5, c = Math.cos(a), s = Math.sin(a), zf = z1 - rakeF * q, zr = z0 + rakeR * q; return [w * (1 - 0.1 * q) * Math.sign(s) * Math.abs(s) ** e, y0 + h * q, (zf + zr) / 2 + ((zf - zr) / 2) * Math.sign(c) * Math.abs(c) ** e]; });
    const qs = [0, band[0] - 0.01, band[0], band[1], band[1] + 0.01, 1], g = qs.map(loop), out = (r: number) => { const o = sheet(g, r, r + 1), p = o.attributes.position, nn = o.attributes.normal; if (p.getX(3) * nn.getX(3) + (p.getZ(0) - (z0 + z1) / 2) * nn.getZ(0) < 0) { const ix = o.index!; for (let i = 0; i < nn.count; i++) nn.setXYZ(i, -nn.getX(i), -nn.getY(i), -nn.getZ(i)); for (let i = 0; i < ix.count; i += 3) { const t = ix.getX(i + 1); ix.setX(i + 1, ix.getX(i + 2)); ix.setX(i + 2, t); } } return o; };
    for (const r of [0, 1, 3, 4]) k.add(out(r), 'paint', st.hull); k.add(out(2), 'glassy', 0x16222e);
    for (const x of [-0.5, 0, 0.5]) k.add(new THREE.BoxGeometry(0.05, h * (band[1] - band[0]) * 1.04, 0.05), 'paint', st.hull, { p: [x * w * 1.1, y0 + h * (band[0] + band[1]) / 2, z1 - rakeF * (band[0] + band[1]) / 2 - 0.0], r: [-Math.atan2(rakeF, h), 0, 0] });
    const top = loop(1).map(([x, y, z]): V3 => [x * 1.09, y + 0.02, z * 1.0 + (z > (z0 + z1) / 2 ? 0.28 : -0.12)]), up2 = top.map(([x, y, z]): V3 => [x, y + 0.07, z]), mid = top.map(([x, y, z]): V3 => [x * 0.5, y + 0.12, (z + (z0 + z1) / 2) / 2]), cc = top.map(([, y]): V3 => [0, y + 0.13, (z0 + z1) / 2]);
    k.add(sheet([top, up2], 0, 1, undefined), 'paint', roof); k.add(sheet([up2, mid, cc], 0, 2, [0, 1, 0]), 'paint', st.hull); k.add(sheet([top, top.map(([, y]): V3 => [0, y, (z0 + z1) / 2])], 0, 1, [0, -1, 0]), 'paint', st.hull); };
  switch (st.kind) {
    case 'runabout': case 'dinghy': case 'tug': case 'ferry': {
      dash(len * 0.1, hw * 1.3); wheel(hw * 0.36, DECK + 0.52, len * 0.1 - 0.34); screen(len * 0.1 + 0.42, hw * 0.84, 0.56, 0.42, 0.9, DECK + 0.06);
      bench(-hw * 0.38, DECK + 0.25, -len * 0.08, 0.6); bench(hw * 0.38, DECK + 0.25, -len * 0.08, 0.6); bench(0, DECK + 0.2, -len * 0.32, hw * 1.5, 0.6, 0.42); k.add(rbox(hw * 1.5, 0.16, len * 0.1, 0.07), 'leather', seat, { p: [0, DECK + 0.4, -len * 0.42] });
      for (const s of [-1, 1]) k.add(rbox(hw * 0.44, 0.16, len * 0.2, 0.07), 'leather', seat, { p: [s * hw * 0.33, DECK + 0.14, len * 0.25], r: [0, -s * 0.14, 0] });
      rail([[hw * 0.86, top(0.62) + 0.04, len * 0.12], [hw * 0.76, top(0.7) + 0.26, len * 0.2], [hw * 0.56, top(0.82) + 0.3, len * 0.32], [hw * 0.24, top(0.94) + 0.28, len * 0.43], [0.02, top(0.97) + 0.26, len * 0.47]]);
      if (st.engines >= 2) { outboard(-hw * 0.4, 0.95); outboard(hw * 0.4, 0.95); } else outboard(0, 1.1); lamps(top(0.8) - 0.1, len * 0.3, hw * 0.74); break; }
    case 'jetski': case 'skimmer': {
      const f = st.kind === 'jetski' ? 1 : 1.3, cowl = new Hull([{ z: len * 0.4, y: DECK + 0.03, w: 0.03, t: 0.05, b: 0.05 }, { z: len * 0.35, y: DECK, w: hw * 0.34, t: 0.16 * f, b: 0.06 }, { z: len * 0.24, y: DECK, w: hw * 0.6, t: 0.36 * f, b: 0.1, n: 2.3 }, { z: len * 0.08, y: DECK, w: hw * 0.56, t: 0.5 * f, b: 0.1, n: 2.3 }, { z: -len * 0.04, y: DECK, w: hw * 0.34, t: 0.34, b: 0.1 }, { z: -len * 0.3, y: DECK, w: hw * 0.34, t: 0.18, b: 0.1, n: 2.6 }, { z: -len * 0.46, y: DECK, w: hw * 0.3, t: 0.12, b: 0.1, n: 2.6 }]);
      const c = new Kit(k.detail); c.hull(cowl, null, { along: 34, around: 24, tint: 0xffffff }); k.add(c.build('c'), 'paint', st.hull); for (const s of [-1, 1]) k.tube([[s * hw * 0.3, DECK + 0.14 * f, len * 0.345], [s * hw * 0.52, DECK + 0.26 * f, len * 0.24], [s * hw * 0.5, DECK + 0.26, len * 0.06], [s * hw * 0.33, DECK + 0.12, -len * 0.1]], 0.035, 'paint', st.stripe, 16, 6);
      k.add(rbox(0.36, 0.2, len * 0.3, 0.09), 'leather', seat, { p: [0, DECK + 0.21, -len * 0.13] }); k.add(rbox(0.33, 0.2, len * 0.15, 0.09), 'leather', seat, { p: [0, DECK + 0.29, -len * 0.33] }); k.add(rbox(0.37, 0.05, len * 0.31, 0.02), 'leather', st.stripe, { p: [0, DECK + 0.14, -len * 0.13] });
      k.tube([[0, DECK + 0.4 * f, len * 0.09], [0, DECK + 0.62, len * 0.04]], 0.05, 'plastic', dark, 4, 8); k.tube([[-0.36, DECK + 0.62, -len * 0.02], [-0.18, DECK + 0.67, len * 0.03], [0.18, DECK + 0.67, len * 0.03], [0.36, DECK + 0.62, -len * 0.02]], 0.02, 'steel', 0x3a3e45, 12, 6); k.pair(() => new THREE.CylinderGeometry(0.028, 0.028, 0.12, 8).rotateZ(Math.PI / 2), 'rubber', dark, { p: [0.32, DECK + 0.63, -len * 0.013] });
      k.add(new THREE.PlaneGeometry(0.16, 0.1), 'screen', 0x6fe0ff, { p: [0, DECK + 0.55 * f, len * 0.045], r: [-0.8, Math.PI, 0] }); screen(len * 0.14, hw * 0.4, 0.2, 0.14, 0.16, DECK + 0.42 * f); k.pair(() => rbox(0.2, 0.05, len * 0.36, 0.02), 'rubber', dark, { p: [hw * 0.68, DECK + 0.02, -len * 0.16] });
      k.pair(() => new THREE.CircleGeometry(0.06, 12), 'lens', 0xf4f8ff, { p: [hw * 0.2, DECK + 0.13, len * 0.372], r: [-0.4, 0.5, 0] }); k.pair(() => new THREE.SphereGeometry(0.07, 10, 7), 'paint', st.hull, { p: [hw * 0.72, DECK + 0.42 * f, len * 0.13], s: [1.2, 0.7, 0.7] });
      k.add(new THREE.CylinderGeometry(0.13, 0.15, 0.3, 14, 1, true).rotateX(Math.PI / 2), 'steel', 0x4a5058, { p: [0, WL - 0.08, -hl - 0.08] }); k.add(new THREE.CircleGeometry(0.13, 14).rotateY(Math.PI), 'black', 0x050506, { p: [0, WL - 0.08, -hl - 0.1] }); k.add(rbox(hw * 1.1, 0.07, 0.3, 0.03), 'rubber', dark, { p: [0, DECK - 0.02, -hl - 0.08] }); break; }
    case 'fish': {
      cabin(-len * 0.02, len * 0.26, wid * 0.32, DECK, 1.2, 0.3, 0.02, [0.45, 0.88], st.stripe); bench(0, DECK + 0.2, -len * 0.32, hw * 1.3, 0.5, 0); outboard(0, 1.05); lamps(top(0.8) - 0.1, len * 0.3, hw * 0.74);
      for (const s of [-1, 1]) { k.tube([[s * hw * 0.85, DECK + 0.2, -len * 0.3], [s * hw * 1.0, DECK + 1.1, -len * 0.38], [s * hw * 1.25, DECK + 2.0, -len * 0.5]], 0.016, 'satin', 0x22262c, 8, 5); k.add(new THREE.CylinderGeometry(0.05, 0.05, 0.08, 10).rotateZ(Math.PI / 2), 'chrome', chrome, { p: [s * hw * 0.88, DECK + 0.42, -len * 0.312] }); k.add(new THREE.SphereGeometry(0.13, 10, 8), 'paint', 0xff7a3c, { p: [s * hw * 1.02, DECK - 0.15, -len * 0.12], s: [0.8, 1.6, 0.8] }); }
      k.tube([[0, DECK + 1.3, len * 0.1], [0, DECK + 2.1, len * 0.08]], 0.02, 'steel', chrome, 3, 6); k.add(rbox(0.5, 0.36, 0.7, 0.05), 'plastic', 0xe8ecef, { p: [0, DECK + 0.2, -len * 0.13] });
      rail([[hw * 0.86, top(0.62) + 0.04, len * 0.12], [hw * 0.76, top(0.7) + 0.4, len * 0.2], [hw * 0.56, top(0.82) + 0.42, len * 0.32], [hw * 0.24, top(0.94) + 0.38, len * 0.43], [0.02, top(0.97) + 0.36, len * 0.47]]); break; }
    case 'yacht': {
      cabin(-len * 0.24, len * 0.2, wid * 0.39, DECK, 1.25, 1.1, 0.0, [0.4, 0.84], st.hull); cabin(-len * 0.16, len * 0.04, wid * 0.3, DECK + 1.4, 0.8, 0.5, 0.05, [0.35, 0.85], st.stripe);
      k.tube([[-wid * 0.28, DECK + 2.3, -len * 0.12], [-wid * 0.2, DECK + 2.85, -len * 0.16], [wid * 0.2, DECK + 2.85, -len * 0.16], [wid * 0.28, DECK + 2.3, -len * 0.12]], 0.06, 'paint', st.hull, 14, 7); k.add(new THREE.SphereGeometry(0.26, 14, 9), 'paint', 0xf6f6f2, { p: [0, DECK + 3.05, -len * 0.16], s: [1, 0.75, 1] }); k.tube([[0.5, DECK + 2.85, -len * 0.16], [0.5, DECK + 4.0, -len * 0.19]], 0.018, 'chrome', chrome, 3, 5);
      for (const s of [-1, 1]) { k.add(rbox(hw * 0.62, 0.16, len * 0.16, 0.07), 'leather', seat, { p: [s * hw * 0.34, top(0.8) + 0.02, len * 0.29], r: [0.04, 0, 0] }); for (let i = 0; i < 4; i++) { const p = pt(0.5 + i * 0.07, 0.66, 0.9); k.add(new THREE.CapsuleGeometry(0.09, 0.42, 3, 12).rotateX(Math.PI / 2), 'glassy', 0x101a24, { p: [s * p[0], p[1], p[2]], s: [0.3, 1, 1] }); } }
      bench(0, DECK + 0.24, -len * 0.4, wid * 0.62, 0.7, 0.45); k.add(rbox(1.1, 0.06, 0.7, 0.03), 'paint', 0x8a5a34, { p: [0, DECK + 0.62, -len * 0.31] }); k.add(new THREE.CylinderGeometry(0.05, 0.08, 0.6, 8), 'chrome', chrome, { p: [0, DECK + 0.32, -len * 0.31] }); k.add(rbox(wid * 0.8, 0.1, 1.2, 0.04), 'fabric', 0xb98a55, { p: [0, WL + 0.18, -hl - 0.5] });
      rail([[hw * 0.93, top(0.6) + 0.1, len * 0.08], [hw * 0.86, top(0.68) + 0.6, len * 0.18], [hw * 0.68, top(0.8) + 0.62, len * 0.3], [hw * 0.36, top(0.92) + 0.6, len * 0.42], [0.02, top(0.98) + 0.58, len * 0.48]], 0.022); lamps(top(0.85) - 0.15, len * 0.35, hw * 0.62); break; }
  }
  return { body: k.build('boat-' + st.kind), glass: gl.triangles ? gl.build('boat-glass') : null };
}

const cache = new Map<string, ReturnType<typeof build>>(); let atlas: Atlas | null = null, glassMat: THREE.MeshStandardMaterial | null = null, bodyMat: THREE.Material | null = null;
/** kinds with a hero model; the rest keep the old one */
export const heroBoat = (k: string) => HERO_BOATS && ['runabout', 'jetski', 'skimmer', 'fish', 'yacht'].includes(k);
export function buildHeroBoat(st: BoatStyle, len: number, wid: number): BoatModel {
  const key = [st.kind, st.hull, st.stripe, st.deck, st.engines, len, wid].join(); let g = cache.get(key); if (!g) { g = build(st, len, wid); cache.set(key, g); }
  if (!bodyMat) {
    atlas = makeAtlas('boats', 256, 128, (x, W, H) => { x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); });
    const base: THREE.MeshStandardMaterialParameters = { vertexColors: true, map: atlas.map, roughnessMap: atlas.packed, metalnessMap: atlas.packed, roughness: 1, metalness: 1, emissive: 0xffffff, emissiveMap: atlas.glow, emissiveIntensity: 0.5, side: THREE.DoubleSide };
    bodyMat = PHONE ? new THREE.MeshStandardMaterial(base) : new THREE.MeshPhysicalMaterial({ ...base, clearcoat: 1, clearcoatMap: atlas.packed, clearcoatRoughness: 0.08 }); bodyMat.name = 'boat-hero';
    glassMat = new THREE.MeshStandardMaterial({ color: 0x9fc4d6, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.34, side: THREE.DoubleSide, depthWrite: false }); glassMat.name = 'boat-hero-glass';
  }
  g.body.userData.shared = true; if (g.glass) g.glass.userData.shared = true;
  const hull = new THREE.Mesh(g.body, bodyMat), glass = new THREE.Mesh(g.glass ?? new THREE.BufferGeometry(), glassMat!), group = new THREE.Group();
  hull.castShadow = hull.receiveShadow = true; glass.castShadow = false; group.add(hull); if (g.glass) group.add(glass);
  return { group, hull, props: hull, glass };
}
