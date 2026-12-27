import * as THREE from 'three';
import type { Skin } from './HeroCars';
import type { NewModel } from './VehicleModelsNew';

/** The three farm and yard machines of HeroCars.ts (?herocars=0 = the old ones): original designs on the wheel places and the physics box of today. y = 0 the ground, +z the front, metres. */
type V3 = [number, number, number];
export interface Tractor { len: number; wid: number; top: number; zf: number; zr: number; xf: number; xr: number; rf: number; rr: number; tf: number; tr: number; skin: string; trim: string; roof: string; rim: number; colours: Record<string, number>; seat: V3; loader?: boolean; siren?: boolean }
const BASE: Tractor = { len: 3.046, wid: 1.9, top: 2.24, zf: 0.9, zr: 0.993, xf: 0.62, xr: 0.7, rf: 0.472, rr: 0.762, tf: 0.27, tr: 0.42, skin: 'paint', trim: 'trim__cream', roof: 'trim__cream', rim: 0xc9bd98, colours: { trim__cream: 0xd8d2bf }, seat: [0, 1.17, -0.62] };
export const TRACTORS: Record<string, Tractor> = {
  tractor: BASE,
  'tractor-police': { ...BASE, len: 3.2, zf: 0.828, zr: 1.065, skin: 'fixed__navy', trim: 'fixed__white', roof: 'fixed__white', rim: 0xb4b8be, siren: true, colours: { fixed__navy: 0x16264a, fixed__white: 0xdfe2e6, trim__cream: 0xdfe2e6 }, seat: [0, 1.17, -0.69] },
  'tractor-shovel': { ...BASE, len: 3.797, wid: 2.1, top: 2.14, zf: 0.598, zr: 0.995, xf: 0.76, xr: 0.8, rf: 0.39, rr: 0.634, tf: 0.27, tr: 0.36, skin: 'fixed__ochre', trim: 'trim__black', roof: 'fixed__ochre', rim: 0x2b2c2f, loader: true, colours: { fixed__ochre: 0xb9851d, trim__steelb: 0x4a4744 }, seat: [0, 1.08, -0.66] },
};
const PI = Math.PI, mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function buildTractor(T: Tractor, sk: Skin, lod: 0 | 1 | 2) {
  const nS = lod === 0 ? 12 : lod === 1 ? 5 : 3, P = T.skin, zBack = 0.12, zN = T.loader ? 0.98 : T.len / 2 - 0.12, y0 = T.rf + 0.34, tube = (a: V3, b: V3, r: number, role: string, seg = lod ? 4 : 8) => {
    const v = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), g = new THREE.CylinderGeometry(r, r, v.length(), seg).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize())); sk.add(g, role, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  };
  // bonnet: round shoulders, falls towards a rounded nose
  const topY = (t: number) => y0 + mix(0.5, 0.4, t * t) - 0.16 * Math.max(0, (t - 0.86) / 0.14) ** 2, half = (t: number) => mix(0.33, 0.27, t) - 0.07 * Math.max(0, (t - 0.86) / 0.14) ** 2;
  const ts = lod === 0 ? [0, 0.2, 0.4, 0.6, 0.78, 0.88, 0.94, 0.98, 1] : lod === 1 ? [0, 0.6, 0.9, 1] : [0, 1], z = (t: number) => mix(zBack, zN, t);
  const sec = (t: number, k: number): V3 => { const a = (k * PI) / 2, w = half(t), h = topY(t) - y0, e = 0.5; return [w * Math.max(0, Math.cos(a)) ** e, y0 + h * Math.max(0, Math.sin(a)) ** e, z(t)]; };
  sk.sheet(ts.map((t) => Array.from({ length: nS + 1 }, (_, i) => sec(t, i / nS))), (p) => [p[0], p[1] - y0 - 0.1, 0], () => P);
  sk.sheet([0, 1].map((r) => Array.from({ length: nS + 1 }, (_, i): V3 => { const p = sec(1, i / nS); return r ? [0, p[1], p[2]] : p; })), () => [0, 0, 1], () => 'trim__black');
  sk.box(0.44, 0.34, zN - 0.02 + T.zr * 0.9, 0, y0 - 0.16, (zN - T.zr * 0.9) / 2 - 0.02, 'trim__black'); sk.box(0.5, 0.42, 0.7, 0, T.rr + 0.02, -T.zr + 0.06, 'trim__black'); // engine and gearbox
  sk.box(T.xf * 2 - 0.1, 0.12, 0.14, 0, T.rf, T.zf, 'trim__black'); sk.box(T.xr * 2 - 0.1, 0.2, 0.2, 0, T.rr, -T.zr, 'trim__black');
  if (lod < 2) {
    for (const s of [1, -1]) { sk.box(0.012, 0.05, (zN - zBack) * 0.82, s * (half(0.45) + 0.004), y0 + 0.36, z(0.44), T.trim); for (let i = 0; i < (lod ? 0 : 6); i++) sk.box(0.012, 0.2, 0.03, s * (half(0.8) + 0.006), y0 + 0.17, z(0.62) + i * 0.05, 'trim__black'); }
    for (let i = 0; i < (lod ? 0 : 6); i++) sk.box(0.34, 0.012, 0.02, 0, y0 + 0.05 + i * 0.042, zN + 0.008, 'trim__grey');
    for (const s of [1, -1]) { const g = new THREE.CylinderGeometry(0.055, 0.055, 0.03, lod ? 6 : 14).rotateX(PI / 2); sk.add(g, 'light_head', s * 0.13, topY(1) - 0.07, zN + 0.01); }
    tube([-0.3, y0 + 0.3, 0.55], [-0.3, T.top + 0.12, 0.55], 0.035, 'trim__steel'); tube([-0.3, y0 + 0.42, 0.55], [-0.3, y0 + 0.86, 0.55], 0.06, 'trim__black'); // exhaust with its silencer
    if (!lod) { tube([-0.3, T.top + 0.12, 0.55], [-0.3, T.top + 0.2, 0.5], 0.037, 'trim__steel'); tube([0.31, y0 + 0.3, 0.5], [0.31, y0 + 0.72, 0.5], 0.04, 'trim__black'); sk.add(new THREE.CylinderGeometry(0.075, 0.075, 0.09, 12), 'trim__black', 0.31, y0 + 0.75, 0.5); }
    if (!T.loader) { sk.box(0.5, 0.26, 0.16, 0, T.rf + 0.14, zN + 0.1, 'trim__black'); for (let i = 0; i < (lod ? 0 : 5); i++) sk.box(0.012, 0.27, 0.17, -0.2 + i * 0.1, T.rf + 0.14, zN + 0.103, 'trim__grey'); }
  }
  // rear wings over the wheels
  const wx0 = T.xr - T.tr / 2 - 0.07, wx1 = T.xr + T.tr / 2 + 0.05, R = T.rr + 0.07, nA = lod === 0 ? 14 : lod === 1 ? 6 : 3, arc = (i: number, x: number, r: number): V3 => { const a = mix(0.32, 2.75, i / nA); return [x, T.rr + Math.sin(a) * r, -T.zr + Math.cos(a) * r]; };
  sk.sheet([[wx0, R], [mix(wx0, wx1, 0.5), R + 0.012], [wx1 - 0.03, R], [wx1, R - 0.035]].map(([x, r]) => Array.from({ length: nA + 1 }, (_, i) => arc(i, x, r))), (p) => [0.05, p[1] - T.rr, p[2] + T.zr], () => P);
  sk.sheet([R, R - 0.2].map((r) => Array.from({ length: nA + 1 }, (_, i) => arc(i, wx0, r))), () => [-1, 0, 0], () => P);
  if (lod < 2) sk.sheet([wx0 + 0.005, wx1 - 0.005].map((x) => Array.from({ length: nA + 1 }, (_, i) => arc(i, x, R - 0.03))), (p) => [0, T.rr - p[1], -T.zr - p[2]], () => 'trim__well');
  // cab: four posts, roof with rounded edges, glass
  const cf = zBack + 0.02, cb = -T.zr - 0.1, cw = 0.6, yb = T.rr + 0.42, yt = T.top - 0.1, F = 0.03;
  for (const s of [1, -1]) { tube([s * cw, y0 + 0.05, cf + 0.02], [s * (cw - 0.05), yt, cf - 0.14], F, 'trim__black'); tube([s * cw, yb, cb], [s * (cw - 0.05), yt, cb + 0.1], F, 'trim__black'); if (lod < 2) { tube([s * (cw + 0.01), yb, -0.52], [s * (cw - 0.04), yt, -0.5], F * 0.8, 'trim__black'); tube([s * cw, yb, -0.52], [s * cw, y0 - 0.2, -0.16], F, 'trim__black'); tube([s * cw, y0 - 0.2, -0.16], [s * cw, y0 + 0.05, cf + 0.02], F, 'trim__black'); } }
  const pane = (a: V3, b: V3, c: V3, d: V3, out: V3, both = false) => sk.sheet([[a, b], [d, c]], () => out, () => 'glass', { mirror: both });
  pane([-cw, y0 + 0.42, cf + 0.015], [cw, y0 + 0.42, cf + 0.015], [cw - 0.05, yt, cf - 0.14], [0.05 - cw, yt, cf - 0.14], [0, 0, 1]); pane([-cw, yb, cb], [cw, yb, cb], [cw - 0.05, yt, cb + 0.1], [0.05 - cw, yt, cb + 0.1], [0, 0, -1]);
  pane([cw, y0 - 0.1, cf - 0.05], [cw, yb, -0.5], [cw - 0.045, yt, -0.5], [cw - 0.05, yt, cf - 0.14], [1, 0, 0], true); pane([cw, yb, -0.52], [cw, yb, cb], [cw - 0.05, yt, cb + 0.1], [cw - 0.045, yt, -0.5], [1, 0, 0], true);
  const rl = (cf - cb) / 2 + 0.08, rz = (cf + cb) / 2 - 0.03, rw = cw + 0.09, nR = lod === 0 ? 24 : lod === 1 ? 10 : 6, sq = (k: number, i: number, y: number): V3 => { const a = (i / nR) * PI, c = Math.cos(a), s = Math.sin(a), e = 0.42; return [rw * k * Math.abs(s) ** e, y, rz + rl * k * Math.sign(c) * Math.abs(c) ** e]; };
  sk.sheet((lod ? [[0.95, yt], [1, yt + 0.06], [0, yt + 0.12]] : [[0.93, yt - 0.01], [1, yt + 0.015], [1, yt + 0.06], [0.95, yt + 0.095], [0.6, yt + 0.115], [0, yt + 0.12]]).map(([k, y]) => Array.from({ length: nR + 1 }, (_, i) => sq(k, i, y))), (p) => [p[0], 0.4 + (p[1] - yt) * 4, p[2] - rz], () => T.roof);
  if (lod < 2) {
    sk.sheet([0.94, 0].map((k) => Array.from({ length: nR + 1 }, (_, i) => sq(k, i, yt - 0.005))), () => [0, -1, 0], () => 'trim__black');
    sk.box(cw * 1.9, 0.05, cf - cb - 0.1, 0, y0 - 0.02, (cf + cb) / 2, 'trim__black'); sk.box(0.46, 0.1, 0.44, 0, T.seat[1] - 0.12, T.seat[2] + 0.04, 'trim__black'); sk.box(0.44, 0.5, 0.09, 0, T.seat[1] + 0.16, T.seat[2] - 0.2, 'trim__black', -0.12); sk.box(0.3, T.seat[1] - y0 - 0.1, 0.3, 0, (T.seat[1] + y0) / 2 - 0.08, T.seat[2], 'trim__grey');
    sk.box(0.44, 0.36, 0.16, 0, y0 + 0.26, cf - 0.1, 'trim__grey'); tube([0, y0 + 0.36, cf - 0.18], [0, y0 + 0.52, cf - 0.3], 0.02, 'trim__black'); sk.add(new THREE.TorusGeometry(0.17, 0.016, lod ? 4 : 6, lod ? 8 : 18).rotateX(-0.95), 'trim__black', 0, y0 + 0.53, cf - 0.3);
    for (const s of [1, -1]) { sk.box(0.13, 0.05, 0.05, s * 0.45, yt + 0.02, cf + 0.03, 'light_head'); sk.box(0.12, 0.05, 0.03, s * (wx1 - 0.1), T.rr + R * 0.62, -T.zr - R * 0.83, 'light_tail'); sk.box(0.12, 0.04, 0.03, s * (wx1 - 0.1), T.rr + R * 0.72, -T.zr - R * 0.74, 'trim__amber'); }
    if (!lod) {
      for (const s of [1, -1]) { tube([s * cw, yt - 0.32, cf - 0.08], [s * (cw + 0.26), yt - 0.3, cf + 0.04], 0.012, 'trim__black'); sk.box(0.14, 0.24, 0.035, s * (cw + 0.28), yt - 0.36, cf + 0.045, 'trim__black'); sk.box(0.12, 0.21, 0.006, s * (cw + 0.28), yt - 0.36, cf + 0.024, 'trim__chrome'); for (const [y, d] of [[y0 - 0.2, 0.02], [y0 - 0.42, 0.06]]) sk.box(0.05, 0.03, 0.34, s * (cw + 0.03 + d), y, 0.02, 'trim__grey'); tube([s * (cw + 0.04), y0 - 0.02, -0.15], [s * (cw + 0.09), y0 - 0.44, -0.12], 0.014, 'trim__grey', 5); }
      if (!T.siren) { sk.add(new THREE.CylinderGeometry(0.045, 0.055, 0.1, 10), 'trim__amber', 0.38, yt + 0.16, cb + 0.3); }
      if (!T.loader) { tube([-0.2, T.rr + 0.1, cb], [-0.24, T.rr - 0.3, -T.len / 2 - 0.12], 0.025, 'trim__steel'); tube([0.2, T.rr + 0.1, cb], [0.24, T.rr - 0.3, -T.len / 2 - 0.12], 0.025, 'trim__steel'); tube([-0.26, T.rr - 0.3, -T.len / 2 - 0.12], [0.26, T.rr - 0.3, -T.len / 2 - 0.12], 0.02, 'trim__steel'); }
    }
    if (T.siren) { sk.box(0.34, 0.1, 0.18, 0.24, yt + 0.17, rz + 0.2, 'siren_blue'); sk.box(0.34, 0.1, 0.18, -0.24, yt + 0.17, rz + 0.2, 'siren_red'); sk.box(1.0, 0.03, 0.22, 0, yt + 0.115, rz + 0.2, 'trim__black'); }
  }
  if (T.loader) {
    // loader arms and a curved bucket with a worn steel edge
    const zb = 1.38, W = 1.0;
    for (const s of [1, -1]) { sk.box(0.1, 0.55, 0.16, s * 0.42, y0 + 0.1, 0.22, 'trim__black'); const arm = (a: [number, number], b: [number, number], h: number) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); sk.box(0.09, h, l + 0.06, s * 0.42, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, P, Math.atan2(a[0] - b[0], b[1] - a[1])); }; arm([y0 + 0.36, 0.2], [y0 + 0.2, 0.95], 0.15); arm([y0 + 0.2, 0.95], [0.46, zb - 0.05], 0.13); if (lod < 2) { tube([s * 0.42, y0 - 0.08, 0.3], [s * 0.42, y0 + 0.1, 0.8], 0.035, 'trim__black'); tube([s * 0.42, y0 + 0.02, 0.62], [s * 0.42, y0 + 0.14, 0.92], 0.02, 'trim__chrome'); tube([s * 0.3, y0 + 0.3, 0.9], [s * 0.3, 0.72, zb + 0.06], 0.028, 'trim__chrome'); } }
    const nB = lod === 0 ? 9 : lod === 1 ? 4 : 2, prof = (i: number, k: number): [number, number] => { const a = mix(0.55, 3.5, i / nB); return [0.45 - Math.cos(a) * -0.33 * k, zb + 0.32 - Math.sin(a) * 0.3 * k]; }, B = (k: number) => Array.from({ length: nB + 1 }, (_, i) => prof(i, k)), lip: [number, number] = [0.1, zb + 0.5];
    for (const [k, role, sgn] of [[1, P, 1], [0.94, 'trim__steelb', -1]] as const) { const c = [...B(k), lip]; sk.sheet([0, W].map((x) => c.map(([y, zz]): V3 => [x, y, zz])), (p) => [0, (p[1] - 0.45) * sgn, (p[2] - zb - 0.34) * sgn], () => role); }
    if (lod < 2) { const c = [...B(1), lip]; for (const [x, o] of [[W, 1], [W - 0.03, -1]]) sk.sheet([c.map(([y, zz]): V3 => [x, y, zz]), c.map((): V3 => [x, 0.42, zb + 0.36])], () => [o, 0, 0], () => (o > 0 ? P : 'trim__steelb')); sk.box(W * 2, 0.025, 0.14, 0, lip[0], lip[1] - 0.02, 'trim__steel'); for (let i = 0; i < (lod ? 0 : 8); i++) sk.box(0.07, 0.03, 0.13, -0.91 + i * 0.26, lip[0] + 0.012, lip[1] + 0.06, 'trim__steel'); }
    sk.box(0.9, 0.44, 0.24, 0, T.rr + 0.2, -T.zr - 0.72, P); if (lod < 2) sk.box(0.7, 0.2, 0.02, 0, T.rr + 0.22, -T.zr - 0.85, 'trim__black');
  }
}

/** big farm tyre: chevron lugs, dished rim */
export function tractorWheel(sk: Skin, r: number, w: number, lod: number) {
  const h = w / 2, ri = r * 0.6, seg = lod === 2 ? 9 : lod ? 12 : 24, lathe = (p: [number, number][], role: string) => sk.add(new THREE.LatheGeometry(p.map(([a, x]) => new THREE.Vector2(a, x)), seg).rotateZ(-PI / 2), role), k = 0.955;
  lathe(([[ri, h * 0.8], [ri + (r - ri) * 0.4, h], [r * 0.93, h * 0.95], [r * k, h * 0.7], [r * k, -h * 0.7], [r * 0.93, -h * 0.95], [ri + (r - ri) * 0.4, -h], [ri, -h * 0.8]] as [number, number][]).reverse(), 'tire');
  if (lod) { sk.add(new THREE.CircleGeometry(ri, seg).rotateY(PI / 2), 'rim', h * 0.5); }
  else {
    const n = Math.round(r * 24);
    for (let i = 0; i < n; i++) for (const s of [1, -1]) { const a = ((i + (s > 0 ? 0 : 0.5)) / n) * PI * 2, g = new THREE.BoxGeometry(h * 1.02, r * 0.085, r * 0.075).rotateY(s * 0.55).translate(s * h * 0.47, r * 0.962, 0).rotateX(a); sk.add(g, 'tire'); }
    lathe([[ri * 0.3, h * 0.1], [ri * 0.62, h * 0.16], [ri * 0.72, h * 0.42], [ri * 0.93, h * 0.5], [ri * 0.96, h * 0.84], [ri * 1.02, h * 0.86]].reverse() as [number, number][], 'rim');
    sk.add(new THREE.CylinderGeometry(ri * 0.3, ri * 0.33, h * 0.5, 14).rotateZ(-PI / 2), 'rim__dark', h * 0.1); for (let i = 0; i < 8; i++) { const a = (i / 8) * PI * 2; sk.add(new THREE.CylinderGeometry(0.016, 0.016, 0.03, 6).rotateZ(-PI / 2), 'rim__disc', h * 0.2, Math.cos(a) * ri * 0.46, Math.sin(a) * ri * 0.46); }
    sk.add(new THREE.CircleGeometry(ri * 0.98, seg).rotateY(-PI / 2), 'rim__dark', -h * 0.4);
  }
}

/** the model card (see heroModelFor) */
export function tractorCard(kind: string, T: Tractor): Omit<NewModel, 'tris' | 'paintable'> & { tris: number; paintable: boolean } {
  const f = T.rf / 1.5, r = T.rr / 1.5, u = -0.5 * f, y0 = T.rf + 0.34;
  return { url: 'hero:' + kind, len: T.len, wid: T.wid, hgt: T.top + 0.1, paintable: T.skin === 'paint', tris: 0, wheel: { fl: [T.xf, f, T.zf], fr: [-T.xf, f, T.zf], bl: [T.xr, r, -T.zr], br: [-T.xr, r, -T.zr] }, wr: f, wrr: r, ww: T.tf,
    head: [0.13, y0 + 0.3 + u, T.len / 2 - 0.12], tail: [T.xr, T.rr + 0.5 + u, -T.zr - 0.7], roof: [T.top + u, -0.4], lod: [0, 0, 0], plate: { fy: T.rf + 0.06 + u, fz: T.loader ? 0.99 : T.len / 2 + 0.07, ry: T.rr + 0.02 + u, rz: T.loader ? -T.zr - 0.86 : -T.zr - 0.31 }, cabin: null, wind: null, hero: T };
}
