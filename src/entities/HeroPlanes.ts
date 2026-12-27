import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { Hull, HullPen, Kit, makeAtlas, type Area, type Atlas } from './ModelKit';
import type { Livery, PlaneId, PlaneModel } from './PlaneModels';

/**
 * HeroPlanes - the three planes you can fly, with lofted hulls, painted liveries with panel lines, real aerofoil wings, spats, engine cowls and
 * a glossy canopy. Same sizes, wheels, propeller and gun points as PlaneModels.ts, and the same draw calls (body + propellers / burner).
 * Geometry and textures are cached per livery. `?heroplanes=0` = the old models.
 */
export const HERO_PLANES = (() => { try { return new URLSearchParams(location.search).get('heroplanes') !== '0'; } catch { return true; } })();

const A: Area = { x: 0, y: 0, w: 1, h: 0.66 };
type Pt = [number, number];
interface Def { hull: Hull; paint: (x: CanvasRenderingContext2D, pen: HullPen, W: number, H: number, l: Livery) => void; make: (k: Kit, l: Livery) => void; /** wheels that fold away in flight */ gear?: (k: Kit) => void; metal: number; props: { r: number; n: number; at: [number, number, number] }[]; burner?: [number, number, number, number]; engine: [number, number, number]; muzzles?: [number, number, number][] }

const fillHull = (x: CanvasRenderingContext2D, W: number, H: number, c: string) => { x.fillStyle = c; x.fillRect(0, 0, W, H); };
/** Kit.wing with a hard edge where the paint changes between two sections (a thin extra pair of sections) instead of a fade */
const crispWing = (k: Kit, secs: Parameters<Kit['wing']>[0], up: 'x' | 'y', area: Parameters<Kit['wing']>[2], tint: number, sw: Parameters<Kit['wing']>[4] = 'paint', o: NonNullable<Parameters<Kit['wing']>[5]> = {}) => {
  const T = o.tintAt; if (!T) return k.wing(secs, up, area, tint, sw, o);
  const out: typeof secs = [], t: (number | null)[] = [], mix = (a: typeof secs[0], b: typeof secs[0], q: number): typeof a => ({ p: [0, 1, 2].map((i) => a.p[i] + (b.p[i] - a.p[i]) * q) as typeof a.p, c: a.c + (b.c - a.c) * q, th: a.th + (b.th - a.th) * q });
  secs.forEach((s, i) => { out.push(s); t.push(T(i)); if (i < secs.length - 1 && T(i) !== T(i + 1)) { out.push(mix(s, secs[i + 1], 0.45), mix(s, secs[i + 1], 0.46)); t.push(T(i), T(i + 1)); } });
  return k.wing(out, up, area, tint, sw, { ...o, tintAt: (q) => t[q] });
};
/** a band along the hull between two height curves */
const band = (x: CanvasRenderingContext2D, pen: HullPen, z0: number, z1: number, lo: (t: number) => number, hi: (t: number) => number, c: string) => pen.both((s) => {
  x.fillStyle = c; x.beginPath(); const N = 40;
  for (let i = 0; i <= N; i++) { const t = i / N, [a, b] = pen.xy(z0 + (z1 - z0) * t, hi(t), s); if (i) x.lineTo(a, b); else x.moveTo(a, b); }
  for (let i = N; i >= 0; i--) { const t = i / N, [a, b] = pen.xy(z0 + (z1 - z0) * t, lo(t), s); x.lineTo(a, b); } x.closePath(); x.fill();
});
const ribs = (x: CanvasRenderingContext2D, pen: HullPen, zs: number[], y0: number, y1: number) => pen.both((s) => { for (const z of zs) { x.strokeStyle = 'rgba(8,10,14,.5)'; x.lineWidth = 1.5; pen.path([[z, y0], [z, y1]], s, false); x.stroke(); x.fillStyle = 'rgba(8,10,14,.35)'; for (let y = y0; y < y1; y += 0.1) { const [a, b] = pen.xy(z - 0.05, y, s); x.fillRect(a, b, 1.5, 1.5); } } });
const outline = (x: CanvasRenderingContext2D, pen: HullPen, p: Pt[], fill: string | null, line = 'rgba(6,8,12,.75)', w = 2.2) => pen.both((s) => { pen.path(p, s); if (fill) { x.fillStyle = fill; x.fill(); } x.strokeStyle = line; x.lineWidth = w; x.stroke(); });
const word = (x: CanvasRenderingContext2D, pen: HullPen, z: number, y: number, size: number, txt: string, col: string) => pen.both((s) => {
  const [a, b] = pen.xy(z, y, s), [, b2] = pen.xy(z, y + 0.1, s), vy = Math.abs(b2 - b) * 10; x.save(); x.translate(a, b); if (s < 0) x.rotate(Math.PI); x.scale(pen.ppm / 100, vy / 100);
  x.font = `900 ${Math.round(size * 100)}px "Bebas Neue", Impact, "Arial Black", sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = col; x.fillText(txt, 0, 0); x.restore(); });
const wheel = (k: Kit, x: number, y: number, z: number, r: number, w: number) => { k.add(new THREE.TorusGeometry(r - w * 0.42, w * 0.5, k.seg(8), k.seg(18)).rotateY(Math.PI / 2), 'rubber', 0x101114, { p: [x, y, z] }); k.add(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w * 0.7, k.seg(14)).rotateZ(Math.PI / 2), 'steel', 0x9aa0a8, { p: [x, y, z] }); };
const lamps = (k: Kit, x: number, y: number, z: number, tail: [number, number, number]) => { k.add(new THREE.SphereGeometry(0.055, 8, 6), 'lens', 0xff2a1e, { p: [x, y, z], s: [1, 0.8, 1.8] }); k.add(new THREE.SphereGeometry(0.055, 8, 6), 'lens', 0x22ff66, { p: [-x, y, z], s: [1, 0.8, 1.8] }); k.add(new THREE.SphereGeometry(0.05, 8, 6), 'lens', 0xffffff, { p: tail }); };
/** glass bubble as an opaque glossy shell with a painted frame */
const canopy = (k: Kit, st: ConstructorParameters<typeof Hull>[0], frames: number[], frame: number) => { const h = new Hull(st); k.hull(h, null, { along: 26, around: 22, sw: 'glassy', tint: 0x1c2c3a }); for (const z of frames) { const p: [number, number, number][] = [], v = new THREE.Vector3(); for (let i = 0; i <= 10; i++) { h.point(z, Math.PI * (0.45 + (1.1 * i) / 10), -0.008, v); p.push([v.x, v.y, v.z]); } k.tube(p, 0.022, 'paint', frame, 16, 5); } };

const LIV: Record<Livery, { base: string; a: string; b: string; wing: number; tip: number }> = {
  red: { base: '#c8161f', a: '#f6f1e6', b: '#14213d', wing: 0xf6f1e6, tip: 0xc8161f }, yellow: { base: '#f4b81c', a: '#15233f', b: '#f7f3ea', wing: 0xf4b81c, tip: 0x15233f }, white: { base: '#f4f2ec', a: '#0e7c86', b: '#ff6a3d', wing: 0xf4f2ec, tip: 0xff6a3d },
};
const DEFS: Record<PlaneId, Def> = {
  kestrel: {
    metal: 0.12, props: [{ r: 1.1, n: 3, at: [0, 0, 2.42] }], engine: [0, 0.1, 1.6],
    hull: new Hull([{ z: 2.2, y: 0, w: 0.24, t: 0.24, b: 0.24 }, { z: 2.12, y: 0, w: 0.46, t: 0.42, b: 0.46, n: 2.3 }, { z: 1.8, y: 0, w: 0.57, t: 0.52, b: 0.58, n: 2.5 }, { z: 1.1, y: 0, w: 0.6, t: 0.56, b: 0.6, n: 2.6 }, { z: 0.2, y: 0, w: 0.57, t: 0.56, b: 0.56, n: 2.5 }, { z: -0.9, y: 0.04, w: 0.46, t: 0.48, b: 0.46, n: 2.3 }, { z: -2.1, y: 0.1, w: 0.27, t: 0.32, b: 0.27, n: 2.1 }, { z: -3.2, y: 0.14, w: 0.12, t: 0.18, b: 0.14 }, { z: -3.55, y: 0.15, w: 0.03, t: 0.05, b: 0.05 }]),
    paint(x, pen, W, H, l) { const c = LIV[l]; fillHull(x, W, H, c.base); band(x, pen, 2.2, -3.5, (t) => -0.3 + 0.38 * t, (t) => -0.12 + 0.36 * t, c.a); band(x, pen, 2.2, -3.5, (t) => -0.36 + 0.38 * t, (t) => -0.31 + 0.38 * t, c.b);
      band(x, pen, 2.2, -3.5, () => -9, (t) => -0.42 + 0.4 * t, c.b); // sunburst towards the tail
      for (let i = 0; i < 4; i++) band(x, pen, -1.6 - i * 0.42, -1.78 - i * 0.42, () => -0.4, () => 0.6, c.a);
      ribs(x, pen, [1.72, 1.05, -0.7, -1.5, -2.5], -0.6, 0.6); outline(x, pen, [[2.02, -0.2], [2.02, 0.18], [1.78, 0.18], [1.78, -0.2]], '#07080a'); outline(x, pen, [[1.5, 0.12], [1.5, 0.3], [1.16, 0.3], [1.16, 0.12]], null); word(x, pen, -0.45, 0.2, 0.36, 'HB-7', c.a === '#f6f1e6' ? '#f6f1e6' : c.a); },
    make(k, l) { const c = LIV[l], tip = (q: number) => (q >= 2 ? c.tip : null);
      canopy(k, [{ z: 1.0, y: 0.42, w: 0.05, t: 0.04, b: 0.1 }, { z: 0.62, y: 0.42, w: 0.32, t: 0.3, b: 0.2, n: 2.2 }, { z: 0.05, y: 0.42, w: 0.41, t: 0.47, b: 0.2, n: 2.2 }, { z: -0.6, y: 0.42, w: 0.34, t: 0.4, b: 0.2 }, { z: -1.3, y: 0.42, w: 0.05, t: 0.06, b: 0.1 }], [0.45, -0.35], 0x14161a);
      for (const s of [-1, 1]) { crispWing(k, [{ p: [s * 0.4, -0.22, 0.32], c: 1.7, th: 0.26 }, { p: [s * 2.4, -0.15, 0.2], c: 1.42, th: 0.2 }, { p: [s * 3.3, -0.12, 0.12], c: 1.25, th: 0.17 }, { p: [s * 4.1, -0.09, 0.03], c: 1.05, th: 0.13 }, { p: [s * 4.38, -0.08, -0.16], c: 0.65, th: 0.06 }], 'x', null, c.wing, 'paint', { tintAt: tip });
        crispWing(k, [{ p: [s * 0.1, 0.16, -2.5], c: 0.95, th: 0.11 }, { p: [s * 1.1, 0.16, -2.68], c: 0.7, th: 0.08 }, { p: [s * 1.5, 0.16, -2.85], c: 0.42, th: 0.04 }], 'x', null, c.wing, 'paint', { tintAt: (q) => (q ? c.tip : null) });
        k.tube([[s * 0.35, -0.38, -0.05], [s * 0.8, -0.56, -0.02], [s * 1.02, -0.68, 0]], 0.05, 'paint', c.wing, 8, 7);
        k.add(new THREE.SphereGeometry(0.2, k.seg(14), k.seg(10)), 'paint', c.tip, { p: [s * 1.05, -0.62, -0.06], s: [0.62, 0.95, 2.1] }); wheel(k, s * 1.05, -0.72, 0, 0.26, 0.15); // spats
        k.add(new THREE.BoxGeometry(2.0, 0.012, 0.03), 'black', 0x050506, { p: [s * 3.0, -0.045, -0.86], r: [0, s * 0.1, 0] }); k.tube([[s * 0.38, -0.36, 1.7], [s * 0.42, -0.52, 1.5], [s * 0.4, -0.56, 0.9]], 0.05, 'chrome', 0xb8bcc4, 8, 7); }
      crispWing(k, [{ p: [0, 0.2, -2.2], c: 1.35, th: 0.1 }, { p: [0, 0.62, -2.5], c: 1.02, th: 0.1 }, { p: [0, 1.3, -2.82], c: 0.72, th: 0.07 }, { p: [0, 1.6, -3.05], c: 0.4, th: 0.04 }], 'y', null, new THREE.Color(c.base).getHex(), 'paint', { tintAt: (q) => (q >= 2 ? c.wing : null) });
      k.tube([[0, -0.4, 1.5], [0, -0.62, 1.58]], 0.04, 'steel', 0x6a7078, 4, 6); wheel(k, 0, -0.78, 1.6, 0.2, 0.12);
      k.add(new THREE.SphereGeometry(0.25, k.seg(18), 10, 0, 7, 0, 1.6).rotateX(Math.PI / 2), 'chrome', 0xd8dce2, { p: [0, 0, 2.2], s: [1, 1, 1.9] }); lamps(k, 4.42, -0.08, -0.4, [0, 0.16, -3.58]); },
  },
  pelican: {
    metal: 0.08, props: [{ r: 1.35, n: 3, at: [-3.3, 1.2, 3.45] }, { r: 1.35, n: 3, at: [3.3, 1.2, 3.45] }], engine: [3.3, 1.4, 2.2],
    hull: new Hull([{ z: 4.95, y: -0.05, w: 0.04, t: 0.04, b: 0.04 }, { z: 4.75, y: -0.05, w: 0.32, t: 0.25, b: 0.3 }, { z: 4.1, y: -0.02, w: 0.66, t: 0.5, b: 0.62, n: 2.2 }, { z: 3.2, y: 0, w: 0.88, t: 0.86, b: 0.82, n: 2.5 }, { z: 1.6, y: 0, w: 0.98, t: 1.0, b: 0.95, n: 2.9 }, { z: -0.8, y: 0.05, w: 0.95, t: 0.95, b: 0.95, n: 2.8 }, { z: -2.8, y: 0.25, w: 0.68, t: 0.74, b: 0.66, n: 2.4 }, { z: -4.4, y: 0.48, w: 0.36, t: 0.48, b: 0.4, n: 2.1 }, { z: -5.5, y: 0.62, w: 0.12, t: 0.24, b: 0.2 }, { z: -5.7, y: 0.64, w: 0.02, t: 0.04, b: 0.04 }]),
    paint(x, pen, W, H) { fillHull(x, W, H, '#f5f1e6'); band(x, pen, 4.9, -5.6, () => -9, (t) => -0.36 + 0.75 * t * t, '#12365e'); band(x, pen, 4.9, -5.6, (t) => -0.36 + 0.75 * t * t, (t) => -0.24 + 0.77 * t * t, '#ff7a3c'); band(x, pen, 4.9, -5.6, (t) => -0.22 + 0.77 * t * t, (t) => -0.17 + 0.77 * t * t, '#1fb3a8');
      for (let i = 0; i < 5; i++) { const z = 1.55 - i * 0.78; outline(x, pen, [[z, 0.18], [z, 0.5], [z - 0.12, 0.58], [z - 0.38, 0.58], [z - 0.5, 0.5], [z - 0.5, 0.18]], '#101a24', '#8d949c', 4); }
      outline(x, pen, [[4.0, 0.3], [3.86, 0.42], [3.3, 0.78], [2.75, 0.82], [2.75, 0.32], [3.4, 0.28]], '#0d1720', '#0b0c0f', 6); outline(x, pen, [[2.55, -0.5], [2.55, 0.66], [1.8, 0.66], [1.8, -0.5]], null); ribs(x, pen, [2.62, -1.95, -3.0, -4.1], -0.5, 0.95); word(x, pen, -2.9, 0.42, 0.42, 'PELICAN', '#12365e');
      { const [a, b] = pen.xy(3.95, 9, 1), [c] = pen.xy(2.9, 9, 1); x.fillStyle = '#0d1720'; x.fillRect(a, b - 0.075 * H * A.h, c - a, 0.15 * H * A.h); x.fillStyle = '#f5f1e6'; x.fillRect(a, b - 0.004 * H * A.h, c - a, 0.008 * H * A.h); } },
    make(k) { const cream = 0xf5f1e6, navy = 0x12365e, or = 0xff7a3c, st = 0x9aa0a8;
      crispWing(k, [{ p: [-7.6, 1.42, 0.55], c: 1.2, th: 0.12 }, { p: [-6.9, 1.4, 0.85], c: 1.75, th: 0.22 }, { p: [-3.3, 1.3, 1.15], c: 2.45, th: 0.34 }, { p: [0, 1.26, 1.25], c: 2.6, th: 0.38 }, { p: [3.3, 1.3, 1.15], c: 2.45, th: 0.34 }, { p: [6.9, 1.4, 0.85], c: 1.75, th: 0.22 }, { p: [7.6, 1.42, 0.55], c: 1.2, th: 0.12 }], 'x', null, cream, 'paint', { tintAt: (q) => (q === 0 || q === 6 ? or : null) });
      crispWing(k, [{ p: [0, 0.8, 1.0], c: 2.1, th: 0.36 }, { p: [0, 1.25, 1.0], c: 2.0, th: 0.4 }], 'y', null, cream, 'paint'); crispWing(k, [{ p: [0, 0.6, -3.6], c: 2.1, th: 0.16 }, { p: [0, 1.4, -4.15], c: 1.75, th: 0.2 }, { p: [0, 2.7, -4.6], c: 1.25, th: 0.14 }, { p: [0, 3.05, -4.9], c: 0.8, th: 0.06 }], 'y', null, navy, 'paint', { tintAt: (q) => (q === 2 ? or : null) });
      for (const s of [-1, 1]) { crispWing(k, [{ p: [s * 0.05, 1.95, -4.2], c: 1.35, th: 0.15 }, { p: [s * 2.0, 2.0, -4.4], c: 1.0, th: 0.11 }, { p: [s * 2.6, 2.02, -4.65], c: 0.6, th: 0.05 }], 'x', null, cream, 'paint', { tintAt: (q) => (q ? or : null) });
        const nac = new Hull([{ z: 3.3, y: 1.2, w: 0.28, t: 0.28, b: 0.28 }, { z: 3.2, y: 1.2, w: 0.5, t: 0.5, b: 0.5 }, { z: 2.6, y: 1.2, w: 0.56, t: 0.55, b: 0.56 }, { z: 1.4, y: 1.24, w: 0.46, t: 0.44, b: 0.46 }, { z: 0.0, y: 1.3, w: 0.24, t: 0.2, b: 0.26 }, { z: -0.7, y: 1.32, w: 0.04, t: 0.05, b: 0.05 }]);
        const nk = new Kit(k.detail); nk.hull(nac, null, { along: 22, around: 20, tint: cream }); k.add(nk.build('n'), 'paint', cream, { p: [s * 3.3, 0, 0] });
        k.add(new THREE.TorusGeometry(0.46, 0.06, 8, k.seg(22)), 'chrome', 0xc8ccd4, { p: [s * 3.3, 1.2, 3.24] }); k.add(new THREE.CircleGeometry(0.44, k.seg(20)), 'black', 0x08090b, { p: [s * 3.3, 1.2, 3.31] }); for (let i = 0; i < 7; i++) { const a = (i / 7) * 6.283; k.add(new THREE.BoxGeometry(0.1, 0.26, 0.08), 'steel', 0x5a6068, { p: [s * 3.3 + Math.sin(a) * 0.27, 1.2 + Math.cos(a) * 0.27, 3.32], r: [0, 0, -a] }); }
        k.add(new THREE.SphereGeometry(0.17, 14, 8, 0, 7, 0, 1.6).rotateX(Math.PI / 2), 'paint', or, { p: [s * 3.3, 1.2, 3.42], s: [1, 1, 2] }); k.add(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 10).rotateX(Math.PI / 2), 'soot', 0x2a2320, { p: [s * 3.78, 0.95, 2.2] });
        const fl = new Hull([{ z: 3.2, y: -1.12, w: 0.03, t: 0.05, b: 0.03 }, { z: 2.7, y: -1.14, w: 0.24, t: 0.2, b: 0.24 }, { z: 1.6, y: -1.15, w: 0.4, t: 0.3, b: 0.38, n: 2.4 }, { z: -0.4, y: -1.15, w: 0.4, t: 0.3, b: 0.38, n: 2.4 }, { z: -2.2, y: -1.08, w: 0.26, t: 0.22, b: 0.24 }, { z: -2.95, y: -1.02, w: 0.04, t: 0.05, b: 0.05 }]), fk = new Kit(k.detail);
        fk.hull(fl, null, { along: 26, around: 18, tint: 0xffffff, shade: (p) => (p.y > -1.12 ? 1 : 0.55) }); k.add(fk.build('f'), 'paint', navy, { p: [s * 2.6, 0, 0] }); k.add(new THREE.BoxGeometry(0.3, 0.02, 2.6), 'satin', 0x3a3e45, { p: [s * 2.6, -0.84, 0.3] });
        for (const z of [1.5, -1.1]) { k.tube([[s * 2.6, -0.9, z], [s * 0.85, 0.0, z]], 0.06, 'paint', cream, 4, 7); k.tube([[s * 2.55, -0.9, z], [s * 3.0, 1.1, z * 0.55 + 0.2]], 0.05, 'paint', cream, 4, 7); } }
      k.tube([[-2.5, -0.95, 1.5], [2.5, -0.95, 1.5]], 0.045, 'steel', st, 4, 6); k.tube([[-2.5, -0.95, -1.1], [2.5, -0.95, -1.1]], 0.045, 'steel', st, 4, 6); lamps(k, 7.66, 1.42, 0.1, [0, 0.66, -5.75]); },
  },
  arrow: {
    metal: 0.55, props: [], burner: [0, 0, -5.35, 0.42], engine: [0, 0.1, -4.4], muzzles: [[0.55, -0.45, 3.8], [-0.55, -0.45, 3.8]],
    hull: new Hull([{ z: 5.3, y: -0.06, w: 0.01, t: 0.01, b: 0.01 }, { z: 4.9, y: -0.05, w: 0.1, t: 0.09, b: 0.09 }, { z: 3.8, y: -0.02, w: 0.33, t: 0.3, b: 0.29, n: 2.2 }, { z: 2.4, y: 0, w: 0.56, t: 0.52, b: 0.5, n: 2.4 }, { z: 0.8, y: 0, w: 0.74, t: 0.68, b: 0.62, n: 2.7 }, { z: -1.5, y: 0, w: 0.82, t: 0.72, b: 0.64, n: 2.9 }, { z: -3.4, y: 0, w: 0.72, t: 0.64, b: 0.58, n: 2.5 }, { z: -4.6, y: 0, w: 0.54, t: 0.53, b: 0.52, n: 2 }, { z: -4.95, y: 0, w: 0.49, t: 0.49, b: 0.49, n: 2 }]),
    paint(x, pen, W, H) { fillHull(x, W, H, '#7f8894'); let r = 5; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 46; i++) { x.fillStyle = i % 2 ? 'rgba(58,66,78,.75)' : 'rgba(96,106,120,.75)'; x.beginPath(); x.ellipse(rnd() * W, (0.25 + rnd() * 0.5) * H * A.h, 40 + rnd() * 110, 14 + rnd() * 26, rnd(), 0, 7); x.fill(); }
      band(x, pen, 5.3, -4.9, () => -9, () => -0.28, '#aab2bc'); band(x, pen, 4.2, -4.9, (t) => 0.02 + 0.1 * t, (t) => 0.1 + 0.16 * t, '#e8742a'); x.fillStyle = '#22262d'; x.fillRect(0, 0, pen.xy(4.55, 0, 1)[0], H * A.h); { const [a, b] = pen.xy(4.55, 9, 1), [c] = pen.xy(3.0, 9, 1); x.fillStyle = '#14171c'; x.fillRect(a, b - 0.09 * H * A.h, c - a, 0.18 * H * A.h); }
      ribs(x, pen, [3.4, 2.5, 0.2, -1.0, -2.3, -3.5, -4.3], -0.6, 0.7); outline(x, pen, [[1.2, -0.25], [1.2, -0.05], [0.6, -0.05], [0.6, -0.25]], null); word(x, pen, 2.9, -0.12, 0.26, '07', '#f4f2ec'); x.fillStyle = '#3a3634'; x.fillRect(pen.xy(-4.35, 0, 1)[0], 0, W, H * A.h); },
    make(k) { const g = 0x7f8894, dk = 0x2a2e36, or = 0xe8742a;
      canopy(k, [{ z: 3.1, y: 0.36, w: 0.04, t: 0.04, b: 0.1 }, { z: 2.5, y: 0.38, w: 0.3, t: 0.3, b: 0.2 }, { z: 1.7, y: 0.42, w: 0.41, t: 0.5, b: 0.2 }, { z: 0.8, y: 0.46, w: 0.36, t: 0.42, b: 0.2 }, { z: -0.5, y: 0.5, w: 0.06, t: 0.2, b: 0.1 }], [2.25, 0.75], 0x22262d);
      for (const s of [-1, 1]) { crispWing(k, [{ p: [s * 0.5, -0.1, 2.0], c: 5.2, th: 0.12 }, { p: [s * 0.95, -0.14, 0.75], c: 3.95, th: 0.16 }, { p: [s * 2.6, -0.18, -1.0], c: 2.35, th: 0.12 }, { p: [s * 3.9, -0.2, -2.25], c: 1.15, th: 0.07 }, { p: [s * 4.12, -0.2, -2.55], c: 0.8, th: 0.04 }], 'x', null, g, 'paint', { tintAt: (q) => (q >= 3 ? or : null) });
        crispWing(k, [{ p: [s * 0.55, 0, -3.35], c: 1.6, th: 0.1 }, { p: [s * 1.9, -0.02, -4.2], c: 0.95, th: 0.07 }, { p: [s * 2.2, -0.02, -4.5], c: 0.6, th: 0.03 }], 'x', null, g, 'paint');
        const fk = new Kit(k.detail); fk.wing([{ p: [0, 0, -2.6], c: 1.95, th: 0.12 }, { p: [0, 1.1, -3.4], c: 1.3, th: 0.1 }, { p: [0, 1.85, -3.95], c: 0.8, th: 0.05 }], 'y', null, 0xffffff, 'paint'); k.add(fk.build('t'), 'paint', or, { p: [s * 0.72, 0.42, 0], r: [0, 0, -s * 0.24] });
        const ik = new Hull([{ z: 2.05, y: -0.12, w: 0.26, t: 0.36, b: 0.34, n: 5 }, { z: 1.2, y: -0.12, w: 0.33, t: 0.42, b: 0.4, n: 4 }, { z: -0.6, y: -0.1, w: 0.32, t: 0.42, b: 0.4, n: 3 }, { z: -2.4, y: -0.05, w: 0.12, t: 0.2, b: 0.2, n: 2 }]), nk = new Kit(k.detail); nk.hull(ik, null, { along: 18, around: 20, tint: 0xffffff }); nk.wall(ik, 2.0, 0.035, 'black', 0x050506); nk.wall(ik, 2.045, 0.0, 'black', 0x050506); k.add(nk.build('i'), 'paint', g, { p: [s * 0.78, 0, 0] }); k.add(new THREE.PlaneGeometry(0.42, 0.6), 'black', 0x040405, { p: [s * 0.78, -0.12, 2.055] });
        k.add(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 10).rotateX(Math.PI / 2), 'steel', dk, { p: [s * 0.55, -0.45, 3.05] });
        k.add(new THREE.CylinderGeometry(0.09, 0.09, 1.9, 10).rotateX(Math.PI / 2), 'satin', 0xe8e6e0, { p: [s * 2.5, -0.42, -1.5] }); k.add(new THREE.ConeGeometry(0.09, 0.3, 10).rotateX(Math.PI / 2), 'satin', or, { p: [s * 2.5, -0.42, -0.4] }); k.add(new THREE.BoxGeometry(0.04, 0.2, 0.7), 'satin', dk, { p: [s * 2.5, -0.28, -1.5] }); }
      k.add(new THREE.CylinderGeometry(0.49, 0.43, 0.5, k.seg(24), 1, true).rotateX(-Math.PI / 2).scale(1, 1, -1).rotateY(Math.PI), 'soot', 0x4a4440, { p: [0, 0, -5.15] }); k.add(new THREE.CircleGeometry(0.42, k.seg(20)).rotateY(Math.PI), 'black', 0x050404, { p: [0, 0, -5.0] }); for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; k.add(new THREE.BoxGeometry(0.2, 0.02, 0.5), 'soot', 0x5a524c, { p: [Math.sin(a) * 0.47, Math.cos(a) * 0.47, -5.15], r: [0, 0, -a] }); }
      k.add(new THREE.CylinderGeometry(0.012, 0.018, 0.6, 6).rotateX(Math.PI / 2), 'steel', 0x9aa0a8, { p: [0, -0.06, 5.5] }); lamps(k, 4.14, -0.2, -2.95, [0, 0.72, -4.4]); },
    gear(k) { for (const s of [-1, 1]) { k.tube([[s * 0.9, -0.45, -1.5], [s * 1.2, -0.95, -1.6]], 0.05, 'steel', 0x9aa0a8, 4, 7); wheel(k, s * 1.24, -1.01, -1.6, 0.25, 0.14); }
      k.tube([[0, -0.5, 2.3], [0, -0.95, 2.35]], 0.045, 'steel', 0x9aa0a8, 4, 7); wheel(k, 0, -1.06, 2.35, 0.2, 0.12); },
  },
};

const PHONE = IS_MOBILE, cache = new Map<string, { geo: THREE.BufferGeometry; atlas: Atlas; clean?: THREE.BufferGeometry; legs?: THREE.BufferGeometry }>(), propCache = new Map<string, THREE.BufferGeometry>();
function shared(id: PlaneId, l: Livery) {
  const key = id + l; let s = cache.get(key); if (s) return s;
  const D = DEFS[id], k = new Kit(PHONE ? 0.6 : 1), W = PHONE ? 1024 : 2048; k.hull(D.hull, A, { along: 48, around: 34 }); D.make(k, l);
  const from = k.triangles * 3; D.gear?.(k);
  s = { geo: k.build('plane-' + key), atlas: makeAtlas('plane-' + key, W, W / 2, (x, w, h) => { x.lineJoin = 'round'; D.paint(x, new HullPen(x, D.hull, A, w, h), w, h, l); const g = x.createLinearGradient(0, 0, 0, A.h * h); g.addColorStop(0, 'rgba(0,0,0,.35)'); g.addColorStop(0.17, 'rgba(0,0,0,0)'); g.addColorStop(0.83, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.35)'); x.fillStyle = g; x.fillRect(0, 0, w, A.h * h); }, (x, w, h) => { x.fillStyle = `rgb(255,78,${Math.round(D.metal * 255)})`; x.fillRect(0, 0, w, h * 0.875); }) };
  if (D.gear) { // the same buffers, drawn in part: without the wheels, and only the wheels
    const G = s.geo, part = (n: string, a: number, c: number) => { const g = new THREE.BufferGeometry(); g.name = 'plane-' + key + n; for (const k in G.attributes) g.setAttribute(k, G.attributes[k]); g.setIndex(G.index); g.setDrawRange(a, c); g.boundingBox = G.boundingBox; g.boundingSphere = G.boundingSphere; g.userData.shared = true; return g; };
    s.clean = part('-clean', 0, from); s.legs = part('-legs', from, G.index!.count - from);
  }
  cache.set(key, s); return s;
}
/** blades (opaque) + a faint disc (alpha in the vertex colour), one geometry */
function propGeo(r: number, n: number) {
  const key = r + '|' + n; let g = propCache.get(key); if (g) return g;
  const P: number[] = [], C: number[] = [], I: number[] = [], v = (x: number, y: number, z: number, c: number[], a: number) => { P.push(x, y, z); C.push(c[0], c[1], c[2], a); return P.length / 3 - 1; }, dk = [0.02, 0.022, 0.026], ye = [0.85, 0.5, 0.05];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), at = (rr: number, w: number, z: number, c: number[]) => v(ca * rr - sa * w, sa * rr + ca * w, z, c, 1), row = [[0.08, 0.05], [0.3, 0.1], [0.62, 0.11], [0.88, 0.085], [0.881, 0.085], [1, 0.03]].map(([q, w], k) => [at(q * r, w, 0.035 * (1 - q), k > 3 ? ye : dk), at(q * r, -w, -0.035 * (1 - q), k > 3 ? ye : dk)]); for (let k = 0; k < row.length - 1; k++) { const [A1, B1] = row[k], [A2, B2] = row[k + 1]; I.push(A1, B1, A2, B1, B2, A2); } }
  const S = 32, c0 = v(0, 0, 0.01, dk, 0.02), ring = (q: number, al: number, c = dk) => { const o = P.length / 3; for (let i = 0; i <= S; i++) { const a = (i / S) * Math.PI * 2; v(Math.cos(a) * r * q, Math.sin(a) * r * q, 0.01, c, al); } return o; }, r1 = ring(0.4, 0.12), r2 = ring(0.93, 0.16), r3 = ring(0.935, 0.3, ye), r4 = ring(1, 0.22, ye);
  for (let i = 0; i < S; i++) { I.push(c0, r1 + i, r1 + i + 1, r1 + i, r2 + i, r2 + i + 1, r1 + i, r2 + i + 1, r1 + i + 1, r3 + i, r4 + i, r4 + i + 1, r3 + i, r4 + i + 1, r3 + i + 1); }
  g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 4)); g.setIndex(I); g.computeVertexNormals(); g.computeBoundingSphere(); g.name = 'plane-prop'; propCache.set(key, g); return g;
}

export function buildHeroPlane(id: PlaneId, l: Livery): PlaneModel {
  const D = DEFS[id], sh = shared(id, l), name = 'plane-' + id, group = new THREE.Group(); group.name = name; group.userData.noLod = true;
  const base: THREE.MeshStandardMaterialParameters = { vertexColors: true, map: sh.atlas.map, roughnessMap: sh.atlas.packed, metalnessMap: sh.atlas.packed, roughness: 1, metalness: 1, emissive: 0xffffff, emissiveMap: sh.atlas.glow, emissiveIntensity: 0.6 };
  const bodyMat = PHONE ? new THREE.MeshStandardMaterial(base) : new THREE.MeshPhysicalMaterial({ ...base, clearcoat: 1, clearcoatMap: sh.atlas.packed, clearcoatRoughness: 0.08 }); bodyMat.name = name + '-mat';
  const body = new THREE.Mesh(sh.geo, bodyMat); body.name = name + '-body'; body.castShadow = body.receiveShadow = true; body.frustumCulled = false; group.add(body);
  const props: THREE.Mesh[] = []; let propMat: THREE.MeshBasicMaterial | null = null, burner: THREE.Mesh | null = null;
  if (D.props.length) { propMat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false }); propMat.name = name + '-prop-mat'; for (const p of D.props) { const m = new THREE.Mesh(propGeo(p.r, p.n), propMat); m.name = name + '-prop' + props.length; m.position.set(...p.at); m.frustumCulled = false; m.userData.noCast = true; group.add(m); props.push(m); } }
  if (D.burner) { const [x, y, z, r] = D.burner, bm = new THREE.MeshBasicMaterial({ color: 0xff9a40, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }); bm.name = name + '-burner-mat'; burner = new THREE.Mesh(new THREE.ConeGeometry(r, 1, 16, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.5), bm); burner.name = name + '-burner'; burner.position.set(x, y, z); burner.frustumCulled = false; burner.scale.z = 0.01; group.add(burner); }
  let gear: PlaneModel['gear'];
  if (sh.clean && sh.legs) { // folding: the legs shrink up into the belly within 1.3 s; a second draw call only while they move
    const legs = new THREE.Mesh(sh.legs, bodyMat); legs.name = name + '-legs'; legs.castShadow = true; legs.frustumCulled = false; legs.visible = false; group.add(legs); let q = 0, at = -1;
    gear = (up, dt) => { q = Math.min(1, Math.max(0, q + (up ? dt : -dt) / 1.3)); if (q === at) return; at = q; const go = q > 0 && q < 1, e = q * q * (3 - 2 * q); body.geometry = q > 0 ? sh.clean! : sh.geo; legs.visible = go; legs.scale.set(1 - 0.45 * e, Math.max(0.02, 1 - e), 1); legs.position.y = -0.35 * e; };
  }
  return { group, gear, bodyMat, props, propMat, burner, enginePos: new THREE.Vector3(...D.engine), muzzles: (D.muzzles ?? []).map((m) => new THREE.Vector3(...m)), dispose() { bodyMat.dispose(); propMat?.dispose(); if (burner) { burner.geometry.dispose(); (burner.material as THREE.Material).dispose(); } } }; // shared geometry and textures stay for the next plane
}
