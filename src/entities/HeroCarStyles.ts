import * as THREE from 'three';
import type { CarCtx } from './HeroCars';

/** The designs behind HeroCars.ts: original cars, described by a few curves each. Lengths in metres, y = 0 is the road, +z is the front. */
export interface CarStyle {
  /** key of the physics box (VehicleModels.MODEL_FIT) this car must fill */ fit: string;
  /** body width, drawn wheel radius, arch gap, axle positions, tyre width, how far the wheel centre sits inside the flank */
  W: number; wheel: number; gap: number; zf: number; zr: number; tyre: number; tread: number;
  sill: number; lipF: number; lipR: number;
  /** shoulder height along the car (-1 tail .. 1 nose), height of the middle above it, extra shape of bonnet and boot */
  shoulder: [number, number][]; crown: [number, number][]; hood?: (t: number, x: number, q: number) => number;
  plan?: [number, number][]; section?: [number, number][]; cornerF: number; cornerR: number; flare: number; crease?: number;
  /** how far the nose / tail steps back at a height */ nose: [number, number][]; tail: [number, number][];
  cabin: { f0: number; f1: number; r1: number; r0: number; w0: number; w1: number; y1: number; arch: number; crown: number; drop?: number; n?: number; y0?: number };
  windows: [number, number][]; doors: [number, number][]; seatsFrom?: number;
  open?: boolean; panelVan?: boolean; mirrors?: boolean;
  /** full length when the physics box is not in MODEL_FIT, length of the rounded corners of box-shaped bodies, open cargo bed, z of the wall behind the seats, driver's hip point (x, y, z), colour bands of a closed side wall */
  len?: number; boxy?: number; bed?: { z0: number; z1: number; y: number }; wall?: number; seat?: [number, number, number]; panelAt?: (z: number, t: number) => string | null;
  paint: string; roofRole?: string; pillar?: string; two?: { h: number; role: string }; paintAt?: (t: number, h: number) => string | null; deckAt?: (t: number) => string | null; cladding?: string; belt?: string; handle?: string; mirrorRole?: string; caliper?: string;
  colours?: Record<string, number>;
  headY: number; tailY: number; plateF: number; plateR: number;
  rim?: number; rimSize?: number; spokes?: number; twin?: boolean;
  detail?: (c: CarCtx) => void;
}
const PIPE = (c: CarCtx, xs: number[], y: number, r = 0.045, out = 0.02) => { if (c.lod) return; for (const x of xs) for (const s of [1, -1]) { const z = c.skinAt(-1, (x / c.W) * 2, y)[2]; c.sk.add(new THREE.CylinderGeometry(r, r, 0.12, 12, 1, true).rotateX(Math.PI / 2), 'trim__chrome', s * x, y, z + 0.06 - out); c.sk.add(new THREE.CircleGeometry(r * 0.86, 12).rotateY(Math.PI), 'trim__well', s * x, y, z - out + 0.02); } };
const FINS = (c: CarCtx, n: number, w: number, y0: number, h: number) => { if (c.lod) return; for (let i = 0; i < n; i++) { const x = ((i / (n - 1)) * 2 - 1) * w; c.sk.box(0.014, h, 0.2, x, y0 + h / 2, c.tailZ + 0.09, 'trim__black'); } };
/** boot lid: shut lines round it, dark recess behind the plate, maker's bar, bumper split and low reflectors */
const BOOT = (c: CarCtx, x: number, y0: number, y1: number, yp: number, bar = 'trim__chrome') => {
  if (c.lod > 1) return; const p = c.patch; p(-1, 0, 0.34, [yp - 0.085, yp - 0.085], [yp + 0.085, yp + 0.08], 'trim__black', 0.003, 6); if (c.lod) return;
  p(-1, x, x + 0.009, [y0, y0], [y1, y1], 'trim__well', 0.006, 1, 6); p(-1, 0, x + 0.009, [y0 - 0.008, y0 - 0.008], [y0, y0], 'trim__well', 0.006, 8, 1); p(-1, x + 0.02, 0.985, [y0 + 0.03, y0 + 0.05], [y0 + 0.038, y0 + 0.058], 'trim__well', 0.006, 5, 1);
  p(-1, 0, 0.32, [yp + 0.082, yp + 0.077], [yp + 0.098, yp + 0.092], bar, 0.014, 5, 1); p(-1, 0.8, 0.95, [0.345, 0.355], [0.365, 0.375], 'light_tail', 0.008, 3, 1);
};
const SPLITTER = (c: CarCtx, y: number, out = 0.035) => { if (c.lod) return; c.patch(1, 0, 0.93, [y, y], [y + 0.022, y + 0.022], 'trim__gloss', out, 14, 1); };
/** louvre slats across an opening */
export const SLATS = (c: CarCtx, end: 1 | -1, x0: number, x1: number, y0: number, y1: number, n: number, role: string, lift = 0.012) => { if (c.lod) return; for (let i = 0; i < n; i++) { const y = y0 + ((i + 0.5) / n) * (y1 - y0); c.patch(end, x0, x1, [y - 0.006, y - 0.006], [y + 0.006, y + 0.006], role, lift, 6, 1); } };
/** projector lamp: black bowl, bright eye, ring */
export const EYE = (c: CarCtx, end: 1 | -1, x01: number, y: number, r: number, role: string, lift = 0.012, ring = 'trim__chrome') => {
  const p = c.skinAt(end, x01, y), yaw = end > 0 ? x01 * x01 * 0.5 : Math.PI - x01 * x01 * 0.35, seg = c.lod ? 6 : 14;
  for (const s of [1, -1]) { const ry = s > 0 ? yaw : -yaw, z = p[2] + end * lift, x = p[0] * s; c.sk.add(new THREE.CircleGeometry(r, seg).rotateY(ry), role, x, p[1], z); if (!c.lod) c.sk.add(new THREE.RingGeometry(r, r * 1.22, seg).rotateY(ry), ring, x, p[1], z + end * 0.003); }
};
const WING = (c: CarCtx, y: number, z: number, w: number, chord: number, role = 'trim__gloss') => {
  if (c.lod > 1) return; c.sk.box(w, 0.022, chord, 0, y, z, role, 0.1); if (c.lod) return;
  c.sk.both(0.014, 0.13, chord * 1.15, w / 2, y - 0.02, z, role); c.sk.both(0.02, y - c.yS(-0.85 * c.Lh) + 0.02, 0.11, w * 0.3, (y + c.yS(-0.85 * c.Lh)) / 2 - 0.01, z + 0.03, 'trim__black', 0.25);
};

const sports: CarStyle = {
  fit: 'sedan-sports', W: 1.84, wheel: 0.355, gap: 0.05, zf: 1.2, zr: 1.14, tyre: 0.26, tread: 0.165, sill: 0.15, lipF: -0.02, lipR: 0.06,
  shoulder: [[-1, 0.86], [-0.8, 0.88], [-0.58, 0.9], [-0.3, 0.84], [0, 0.77], [0.3, 0.75], [0.58, 0.79], [0.8, 0.7], [1, 0.55]],
  crown: [[-1, 0.0], [-0.6, 0.0], [0, 0.03], [0.5, 0.0], [1, 0.05]], hood: (t, x) => (t > 0.35 ? -0.035 * Math.exp(-(((x - 0.5) / 0.14) ** 2)) + 0.012 * Math.exp(-((x / 0.22) ** 2)) : 0),
  plan: [[-1, 0.93], [-0.6, 1.01], [-0.1, 0.95], [0.3, 0.95], [0.6, 1], [1, 0.93]], cornerF: 3.4, cornerR: 5, flare: 0.03, crease: 0.05,
  nose: [[0.12, 0.05], [0.17, 0.0], [0.36, 0.03], [0.5, 0.1], [0.62, 0.24], [0.75, 0.42]], tail: [[0.15, 0.2], [0.32, 0.1], [0.5, 0.03], [0.62, 0.06], [0.76, 0.05], [0.84, -0.01], [0.9, -0.03]],
  cabin: { f0: 1.02, f1: 0.2, r1: -0.36, r0: -1.5, w0: 0.75, w1: 0.53, y1: 1.15, arch: 0.05, crown: 0.03 }, windows: [[0.62, 0.0], [-0.05, -0.4]], doors: [[0.66, -0.36]], seatsFrom: 0.55,
  paint: 'paint', pillar: 'trim__gloss', roofRole: 'paint', cladding: 'trim__black', handle: 'trim__gloss', headY: 0.63, tailY: 0.76, plateF: 0.27, plateR: 0.4, rim: 0x9a9ea6, spokes: 5, rimSize: 0.78,
  detail(c) {
    const p = c.patch;
    p(1, 0, 0.5, [0.2, 0.2], [0.36, 0.33], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.48, 0.21, 0.34, 5, 'trim__grey');
    p(1, 0.6, 0.93, [0.2, 0.24], [0.4, 0.46], 'trim__black', 0.004, 6); p(1, 0.62, 0.66, [0.22, 0.22], [0.38, 0.385], 'light_head', 0.01, 1, 1);
    p(1, 0.5, 0.97, [0.545, 0.575], [0.605, 0.67], 'trim__gloss', 0.005, 10); // lamp housing
    p(1, 0.52, 0.965, [0.548, 0.578], [0.559, 0.59], 'light_head', 0.012, 10, 1); for (const x of [0.62, 0.73, 0.84]) p(1, x, x + 0.065, [0.575, 0.583], [0.605, 0.622], 'light_head', 0.013, 2, 1);
    SPLITTER(c, 0.14); p(-1, 0, 0.97, [0.71, 0.7], [0.82, 0.815], 'trim__gloss', 0.004, 14); // black tail panel with one unbroken light bar
    p(-1, 0, 0.985, [0.765, 0.762], [0.788, 0.797], 'light_tail', 0.012, 16, 1); p(-1, 0.62, 0.95, [0.722, 0.722], [0.744, 0.744], 'light_tail', 0.012, 5, 1);
    p(-1, 0, 0.8, [0.2, 0.22], [0.36, 0.34], 'trim__black', 0.004, 10); p(-1, 0.82, 0.97, [0.4, 0.42], [0.58, 0.56], 'trim__black', 0.004, 3); SLATS(c, -1, 0.83, 0.96, 0.43, 0.55, 3, 'trim__grey');
    FINS(c, 6, 0.5, 0.16, 0.15); PIPE(c, [0.17, 0.28], 0.42, 0.05);
    p(-1, 0, 0.9, [0.862, 0.858], [0.876, 0.872], 'trim__gloss', 0.03, 12, 1);
    if (!c.lod) { c.sidePatch(-0.4, -0.64, 0.5, 0.7, 'trim__black', 0.009, 8, 6, -0.08); // flank intake behind the door
      for (let i = 0; i < 5; i++) { const z = -0.95 - i * 0.1; c.sk.box(0.62 - i * 0.05, 0.012, 0.055, 0, c.cab(1 - i * 0.12 - 0.33, 0, -1)[1] + 0.012, c.cab(1 - i * 0.12 - 0.33, 0, -1)[2], 'trim__gloss', 0.45); void z; } }
  },
};
const coupe: CarStyle = { // Corvid: long bonnet, short tail
  ...sports, W: 1.82, cabin: { f0: 0.94, f1: 0.14, r1: -0.62, r0: -1.5, w0: 0.74, w1: 0.54, y1: 1.2, arch: 0.05, crown: 0.03 }, windows: [[0.66, -0.12], [-0.17, -0.62]], doors: [[0.62, -0.5]], cornerF: 4.2, crease: 0.028, pillar: 'paint', cladding: undefined,
  shoulder: [[-1, 0.82], [-0.6, 0.87], [-0.2, 0.83], [0.2, 0.81], [0.6, 0.8], [0.85, 0.74], [1, 0.66]], crown: [[-1, 0.02], [0, 0.03], [0.6, 0.045], [1, 0.03]], hood: (t, x) => (t > 0.3 ? 0.018 * (Math.exp(-(((x - 0.36) / 0.07) ** 2))) : 0),
  nose: [[0.12, 0.05], [0.18, 0.0], [0.4, 0.0], [0.6, 0.04], [0.7, 0.13], [0.8, 0.25]], headY: 0.63, tailY: 0.72, plateF: 0.25, plateR: 0.55, spokes: 10, twin: false, rim: 0x8f949c,
  detail(c) {
    const p = c.patch;
    p(1, 0, 0.42, [0.28, 0.32], [0.6, 0.57], 'trim__black', 0.004, 8); if (!c.lod) for (let i = 0; i < 9; i++) { const x = i * 0.045; p(1, x, x + 0.012, [0.33, 0.33], [0.57, 0.57], 'trim__chrome', 0.012, 1, 1); } p(1, 0, 0.44, [0.6, 0.575], [0.615, 0.59], 'trim__chrome', 0.012, 8, 1);
    p(1, 0.62, 0.95, [0.2, 0.24], [0.36, 0.4], 'trim__black', 0.004, 5); p(1, 0.52, 0.965, [0.58, 0.6], [0.655, 0.69], 'trim__gloss', 0.005, 10);
    p(1, 0.54, 0.96, [0.638, 0.668], [0.65, 0.684], 'light_head', 0.012, 9, 1); EYE(c, 1, 0.63, 0.615, 0.028, 'light_head'); EYE(c, 1, 0.76, 0.622, 0.028, 'light_head');
    SPLITTER(c, 0.14); p(-1, 0, 0.985, [0.672, 0.672], [0.762, 0.776], 'trim__gloss', 0.004, 14); p(-1, 0, 0.982, [0.727, 0.727], [0.748, 0.756], 'light_tail', 0.012, 16, 1); p(-1, 0.5, 0.982, [0.684, 0.684], [0.704, 0.704], 'light_tail', 0.012, 8, 1); for (const x of [0.5, 0.64, 0.78]) p(-1, x, x + 0.018, [0.704, 0.704], [0.728, 0.73], 'light_tail', 0.012, 1, 1);
    BOOT(c, 0.6, 0.45, 0.67, 0.55); p(-1, 0, 0.93, [0.2, 0.24], [0.4, 0.33], 'trim__black', 0.004, 12); p(-1, 0, 0.86, [0.4, 0.345], [0.412, 0.357], 'trim__chrome', 0.01, 10, 1); p(-1, 0, 0.9, [0.862, 0.855], [0.876, 0.868], 'trim__gloss', 0.026, 12, 1);
    FINS(c, 4, 0.36, 0.17, 0.13); PIPE(c, [0.52, 0.63], 0.3, 0.05);
  },
};
const muscle: CarStyle = { // Brawler: square shoulders, long bonnet with a scoop, three-bar lamps
  fit: 'hatchback-sports', W: 1.9, wheel: 0.365, gap: 0.055, zf: 1.36, zr: 1.24, tyre: 0.27, tread: 0.175, sill: 0.19, lipF: -0.02, lipR: 0.04,
  shoulder: [[-1, 0.9], [-0.7, 0.95], [-0.45, 0.97], [-0.15, 0.9], [0.3, 0.89], [0.7, 0.89], [1, 0.83]], crown: [[-1, 0.01], [-0.4, 0.01], [0.3, 0.035], [1, 0.02]], hood: (t, x) => (t > 0.32 && t < 0.93 ? 0.03 * (1 - Math.min(1, Math.max(0, (x - 0.24) / 0.07))) : 0),
  plan: [[-1, 0.95], [-0.55, 1.01], [-0.1, 0.965], [0.6, 0.995], [1, 0.95]], section: [[0, 0.93], [0.2, 0.97], [0.45, 0.985], [0.72, 1], [0.93, 0.975], [1, 0.95]], cornerF: 7, cornerR: 7, flare: 0.03, crease: 0.03,
  nose: [[0.17, 0.06], [0.3, 0.0], [0.42, 0.0], [0.5, 0.06], [0.72, 0.04], [0.8, 0.0], [0.9, 0.05]], tail: [[0.17, 0.12], [0.3, 0.02], [0.45, 0.0], [0.55, 0.05], [0.8, 0.04], [0.92, -0.02]],
  cabin: { f0: 0.6, f1: 0.0, r1: -0.75, r0: -1.65, w0: 0.78, w1: 0.6, y1: 1.27, arch: 0.045, crown: 0.03, n: 6 }, windows: [[0.7, 0.0], [-0.05, -0.36]], doors: [[0.48, -0.62]], seatsFrom: 0.5,
  paint: 'paint', headY: 0.68, tailY: 0.72, plateF: 0.33, plateR: 0.45, rim: 0x33353a, spokes: 5, twin: false, rimSize: 0.72, caliper: 'trim__amber',
};
muscle.detail = ((d) => (c: CarCtx) => { d(c); stripes(c, 0.06, 0.2, 'trim__black'); })((c: CarCtx) => { const p = c.patch;
  p(1, 0, 0.94, [0.56, 0.56], [0.79, 0.78], 'trim__black', 0.004, 12); SLATS(c, 1, 0, 0.56, 0.57, 0.78, 6, 'trim__grey'); p(1, 0, 0.95, [0.792, 0.782], [0.806, 0.796], 'trim__chrome', 0.012, 12, 1);
  EYE(c, 1, 0.68, 0.675, 0.075, 'light_head', 0.02); EYE(c, 1, 0.86, 0.672, 0.075, 'light_head', 0.02);
  p(1, 0, 0.6, [0.23, 0.23], [0.36, 0.36], 'trim__black', 0.004, 8); p(1, 0.72, 0.9, [0.28, 0.28], [0.34, 0.34], 'trim__amber', 0.006, 3, 1); SPLITTER(c, 0.17, 0.03);
  p(-1, 0, 0.96, [0.62, 0.62], [0.83, 0.82], 'trim__gloss', 0.004, 12); for (const x of [0.44, 0.62, 0.8]) p(-1, x, x + 0.13, [0.645, 0.645], [0.8, 0.795], 'light_tail', 0.014, 2, 1);
  p(-1, 0, 0.7, [0.2, 0.2], [0.33, 0.32], 'trim__black', 0.004, 8); PIPE(c, [0.5, 0.62], 0.29, 0.05);
  if (c.lod < 2) c.sk.box(1.5, 0.03, 0.2, 0, c.yS(-0.93 * c.Lh) + 0.02, -c.Lh + 0.13, c.S.paint, 0.18);
});
/** two stripes over bonnet, roof and boot */
function stripes(c: CarCtx, x0: number, x1: number, role: string) {
  if (c.lod > 1) return; const n = c.lod ? 4 : 14, G = c.S.cabin;
  const run = (za: number, zb: number, y: (z: number, x: number) => number) => { const g: [number, number, number][][] = [x0, (x0 + x1) / 2, x1].map((x) => Array.from({ length: n + 1 }, (_, i) => { const z = za + ((zb - za) * i) / n; return [x, y(z, x), z] as [number, number, number]; })); c.sk.sheet(g, () => [0, 1, 0], () => role, { lift: 0.014 }); };
  const deck = (z: number, x: number) => c.deckY(z, x, c.xOf(z) * c.halfW(z, c.yS(z)));
  run(c.Lh * 0.93, G.f0 + 0.03, deck); if (!c.S.open) run(G.f1 - 0.05, G.r1 + 0.05, (z, x) => { const m = (G.f1 + G.r1) / 2, q = (z - m) / ((G.f1 - G.r1) / 2); return G.y1 + G.arch * (1 - q * q) + G.crown * (1 - (x / G.w1) ** 2); }); run(G.r0 - 0.03, -c.Lh * 0.93, deck);
}
const hatch: CarStyle = { // Pixie RS: short, tall, wide stance
  ...muscle, W: 1.84, zf: 1.36, zr: 1.3, wheel: 0.35, tyre: 0.24, tread: 0.16, cornerF: 4.5, cornerR: 5.5, flare: 0.04, crease: 0.03, sill: 0.17,
  shoulder: [[-1, 0.93], [-0.6, 0.95], [-0.2, 0.89], [0.3, 0.86], [0.65, 0.85], [0.88, 0.78], [1, 0.7]], crown: [[-1, 0.02], [0.3, 0.04], [0.7, 0.05], [1, 0.04]], hood: undefined, section: undefined,
  nose: [[0.15, 0.04], [0.22, 0], [0.45, 0.0], [0.65, 0.07], [0.75, 0.17], [0.85, 0.3]], tail: [[0.15, 0.1], [0.3, 0.02], [0.5, 0], [0.7, 0.05], [0.95, 0.1]],
  cabin: { f0: 0.88, f1: 0.2, r1: -1.52, r0: -2.02, w0: 0.78, w1: 0.6, y1: 1.33, arch: 0.05, crown: 0.03, drop: 0.03, n: 6 }, windows: [[0.76, 0.2], [0.15, -0.36], [-0.41, -0.76]], doors: [[0.62, -0.42]], seatsFrom: 0.6, roofRole: 'trim__gloss', mirrorRole: 'trim__gloss', cladding: 'trim__black',
  headY: 0.66, tailY: 0.82, plateF: 0.3, plateR: 0.52, rim: 0xe4e6ea, spokes: 7, twin: false, rimSize: 0.74, caliper: 'trim__red',
  detail(c) {
    const p = c.patch;
    p(1, 0, 0.5, [0.21, 0.21], [0.44, 0.42], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.48, 0.23, 0.42, 5, 'trim__grey'); p(1, 0, 0.5, [0.6, 0.6], [0.63, 0.63], 'trim__gloss', 0.006, 8, 1); p(1, 0.66, 0.93, [0.22, 0.25], [0.38, 0.42], 'trim__black', 0.004, 5);
    p(1, 0.5, 0.965, [0.6, 0.61], [0.71, 0.745], 'trim__gloss', 0.005, 9); p(1, 0.52, 0.96, [0.605, 0.615], [0.62, 0.632], 'light_head', 0.012, 8, 1); EYE(c, 1, 0.62, 0.668, 0.034, 'light_head'); EYE(c, 1, 0.77, 0.675, 0.034, 'light_head'); SPLITTER(c, 0.155);
    p(-1, 0.56, 0.985, [0.76, 0.76], [0.89, 0.9], 'trim__gloss', 0.004, 7); p(-1, 0.58, 0.98, [0.775, 0.775], [0.795, 0.795], 'light_tail', 0.012, 7, 1); p(-1, 0.58, 0.64, [0.775, 0.775], [0.88, 0.88], 'light_tail', 0.012, 1, 1); p(-1, 0.7, 0.96, [0.835, 0.835], [0.875, 0.88], 'light_tail', 0.012, 4, 1);
    p(-1, 0, 0.56, [0.822, 0.822], [0.834, 0.834], 'trim__gloss', 0.006, 6, 1); p(-1, 0, 0.8, [0.18, 0.19], [0.35, 0.33], 'trim__black', 0.004, 9); FINS(c, 5, 0.4, 0.15, 0.13); PIPE(c, [0.1], 0.27, 0.05);
    if (c.lod < 2) c.sk.box(1.14, 0.03, 0.3, 0, c.cab(1, 0, -1)[1] - 0.005, c.S.cabin.r1 - 0.06, 'trim__gloss', -0.12);
  },
};
const roadster: CarStyle = { // Meteor R1: open two-seater with roll hoops
  ...sports, fit: 'race', W: 1.8, wheel: 0.35, zf: 1.13, zr: 1.24, tyre: 0.27, open: true, cladding: 'trim__black', crease: 0.055, flare: 0.045, pillar: 'trim__gloss',
  shoulder: [[-1, 0.8], [-0.75, 0.86], [-0.55, 0.87], [-0.2, 0.76], [0.1, 0.72], [0.4, 0.74], [0.58, 0.77], [0.8, 0.68], [1, 0.5]], hood: (t, x) => (t > 0.3 ? -0.04 * Math.exp(-(((x - 0.48) / 0.15) ** 2)) : t < -0.35 ? 0.09 * Math.exp(-(((x - 0.36) / 0.16) ** 2)) * Math.min(1, (t + 1) * 2.2) : 0),
  cabin: { f0: 0.72, f1: 0.42, r1: -0.62, r0: -0.72, w0: 0.7, w1: 0.62, y1: 1.02, arch: 0, crown: 0, n: 5 }, windows: [[0.6, -0.6]], doors: [[0.56, -0.5]], seatsFrom: 0.02, headY: 0.58, tailY: 0.71, plateF: 0.27, plateR: 0.38, rim: 0xc9a24a, spokes: 6,
  nose: [[0.12, 0.05], [0.17, 0.0], [0.34, 0.03], [0.48, 0.1], [0.6, 0.25], [0.75, 0.44]], tail: [[0.15, 0.2], [0.32, 0.1], [0.5, 0.03], [0.62, 0.06], [0.76, 0.03], [0.84, -0.02]],
  detail(c) {
    const p = c.patch, G = c.S.cabin;
    p(1, 0, 0.52, [0.19, 0.19], [0.36, 0.33], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.5, 0.2, 0.34, 4, 'trim__grey'); p(1, 0.62, 0.93, [0.2, 0.24], [0.38, 0.42], 'trim__black', 0.004, 5);
    p(1, 0.56, 0.965, [0.5, 0.535], [0.565, 0.62], 'trim__gloss', 0.005, 9); p(1, 0.58, 0.96, [0.55, 0.6], [0.561, 0.612], 'light_head', 0.012, 8, 1); EYE(c, 1, 0.68, 0.535, 0.024, 'light_head'); EYE(c, 1, 0.8, 0.552, 0.024, 'light_head'); SPLITTER(c, 0.14);
    p(-1, 0, 0.95, [0.66, 0.65], [0.775, 0.765], 'trim__gloss', 0.004, 12); if (c.lod) p(-1, 0.6, 0.95, [0.68, 0.68], [0.75, 0.75], 'light_tail', 0.012); else { EYE(c, -1, 0.66, 0.712, 0.045, 'light_tail', 0.012, 'light_tail'); EYE(c, -1, 0.85, 0.712, 0.045, 'light_tail', 0.02, 'light_tail'); p(-1, 0, 0.5, [0.708, 0.708], [0.718, 0.718], 'light_tail', 0.01, 6, 1); }
    p(-1, 0, 0.82, [0.2, 0.22], [0.36, 0.34], 'trim__black', 0.004, 9); FINS(c, 6, 0.5, 0.16, 0.14); PIPE(c, [0.1], 0.42, 0.055); WING(c, 1.07, -c.Lh + 0.2, 1.46, 0.26);
    // windscreen with a dark frame, cockpit rim, tub, roll hoops
    const n = c.lod ? 4 : 10, scr = [0, 0.5, 0.93, 1].map((t) => Array.from({ length: n + 1 }, (_, i) => { const x = (i / n) * 0.96; return [x * (G.w0 - 0.07 * t), c.deckY(G.f0, 0, 1) - 0.03 + (G.y1 - c.deckY(G.f0, 0, 1) + 0.03) * t, G.f0 - 0.36 * t - 0.2 * x ** 3] as [number, number, number]; }));
    c.sk.sheet(scr, () => [0, 0.3, 1], (r, k) => (r === 2 || k >= n - 1 ? 'trim__gloss' : 'glass'));
    if (c.lod < 2) { c.sk.box(1.3, 0.05, 1.34, 0, 0.26, -0.03, 'trim__well'); c.sk.both(0.06, 0.5, 1.36, 0.67, 0.5, -0.03, 'trim__black'); c.sk.box(1.3, 0.5, 0.05, 0, 0.52, -0.7, 'trim__black'); c.sk.box(1.12, 0.3, 0.3, 0, 0.5, 0.45, 'trim__black'); }
    if (!c.lod) for (const s of [1, -1]) c.sk.add(new THREE.TorusGeometry(0.17, 0.028, 8, 14, Math.PI), 'trim__chrome', s * 0.35, 0.87, -0.72);
  },
};
const future: CarStyle = { // Photon X: smooth electric wedge, light lines, closed wheels
  ...sports, fit: 'race-future', W: 1.82, wheel: 0.36, zf: 1.16, zr: 1.3, cornerF: 3.2, cornerR: 3.6, crease: 0.06, flare: 0.02,
  shoulder: [[-1, 0.74], [-0.6, 0.82], [-0.2, 0.76], [0.2, 0.7], [0.55, 0.74], [0.8, 0.63], [1, 0.46]], cabin: { f0: 1.22, f1: 0.05, r1: -0.4, r0: -1.72, w0: 0.72, w1: 0.48, y1: 1.1, arch: 0.05, crown: 0.03 }, windows: [[0.5, -0.02], [-0.07, -0.34]], doors: [[0.72, -0.36]], roofRole: 'trim__gloss', seatsFrom: 0.8,
  headY: 0.52, tailY: 0.68, rim: 0x23252a, spokes: 9, twin: false, rimSize: 0.8, caliper: 'trim__steel', nose: [[0.1, 0.06], [0.16, 0.0], [0.3, 0.02], [0.45, 0.12], [0.55, 0.26], [0.75, 0.5]],
  detail(c) {
    const p = c.patch;
    p(1, 0, 0.97, [0.44, 0.46], [0.458, 0.482], 'light_head', 0.01, 16, 1); p(1, 0.7, 0.95, [0.395, 0.41], [0.43, 0.45], 'trim__gloss', 0.005, 5); EYE(c, 1, 0.78, 0.415, 0.02, 'light_head'); p(1, 0, 0.7, [0.17, 0.17], [0.27, 0.26], 'trim__black', 0.004, 9); SPLITTER(c, 0.135);
    p(-1, 0, 0.97, [0.62, 0.61], [0.72, 0.71], 'trim__gloss', 0.004, 12); for (const y of [0.64, 0.665, 0.69]) p(-1, 0, 0.965, [y, y], [y + 0.01, y + 0.01], 'light_tail', 0.012, 14, 1);
    p(-1, 0, 0.9, [0.2, 0.22], [0.42, 0.38], 'trim__black', 0.004, 10); FINS(c, 8, 0.56, 0.16, 0.18); if (!c.lod) c.sidePatch(0.55, -0.7, 0.25, 0.262, 'light_head', 0.006, 10);
  },
};

const sedanFace = (c: CarCtx) => {
  const p = c.patch;
  p(1, 0, 0.44, [0.42, 0.42], [0.64, 0.63], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.42, 0.44, 0.62, 5, 'trim__chrome'); p(1, 0, 0.46, [0.64, 0.63], [0.655, 0.645], 'trim__chrome', 0.014, 8, 1); p(1, 0, 0.7, [0.2, 0.2], [0.31, 0.3], 'trim__black', 0.004, 8);
  p(1, 0.52, 0.975, [0.57, 0.59], [0.68, 0.71], 'trim__gloss', 0.005, 9); p(1, 0.54, 0.965, [0.578, 0.598], [0.592, 0.612], 'light_head', 0.012, 8, 1); EYE(c, 1, 0.63, 0.638, 0.032, 'light_head'); EYE(c, 1, 0.77, 0.645, 0.032, 'light_head');
  p(-1, 0.5, 0.985, [0.7, 0.7], [0.82, 0.83], 'trim__gloss', 0.004, 8); p(-1, 0.52, 0.98, [0.712, 0.712], [0.735, 0.735], 'light_tail', 0.012, 8, 1); p(-1, 0.52, 0.98, [0.775, 0.775], [0.808, 0.815], 'light_tail', 0.012, 8, 1); p(-1, 0, 0.5, [0.79, 0.79], [0.803, 0.803], 'trim__chrome', 0.008, 6, 1);
  BOOT(c, 0.66, 0.44, 0.7, c.S.plateR); p(-1, 0, 0.92, [0.2, 0.21], [0.35, 0.31], 'trim__black', 0.004, 10); p(-1, 0, 0.88, [0.35, 0.312], [0.362, 0.324], 'trim__chrome', 0.01, 9, 1); PIPE(c, [0.6], 0.27, 0.045);
};
const sedan: CarStyle = {
  fit: 'sedan', W: 1.9, wheel: 0.345, gap: 0.05, zf: 1.2, zr: 1.16, tyre: 0.22, tread: 0.15, sill: 0.19, lipF: -0.01, lipR: 0.03,
  shoulder: [[-1, 0.93], [-0.7, 0.98], [-0.3, 0.96], [0.2, 0.92], [0.6, 0.88], [0.85, 0.82], [1, 0.74]], crown: [[-1, 0.02], [0, 0.03], [0.6, 0.05], [1, 0.03]], hood: (t, x) => (t > 0.3 ? 0.012 * Math.exp(-(((x - 0.42) / 0.06) ** 2)) : 0),
  cornerF: 4.6, cornerR: 5.5, flare: 0.018, crease: 0.018, nose: [[0.17, 0.05], [0.25, 0], [0.45, 0], [0.65, 0.05], [0.75, 0.13], [0.9, 0.25]], tail: [[0.17, 0.08], [0.3, 0.0], [0.5, 0], [0.8, 0.03], [0.95, 0.03]],
  cabin: { f0: 0.88, f1: 0.26, r1: -0.72, r0: -1.38, w0: 0.8, w1: 0.62, y1: 1.4, arch: 0.05, crown: 0.03, n: 6 }, windows: [[0.72, 0.0], [-0.06, -0.72]], doors: [[0.72, -0.14], [-0.16, -0.92]], seatsFrom: 0.4,
  paint: 'paint', headY: 0.64, tailY: 0.77, plateF: 0.36, plateR: 0.55, rim: 0xb4b8be, spokes: 7, twin: true, rimSize: 0.7, caliper: 'trim__steel', detail: sedanFace,
};
const taxi: CarStyle = {
  ...sedan, fit: 'taxi', paint: 'fixed__yellow', roofRole: 'fixed__yellow', colours: { fixed__yellow: 0xf2b21a, fixed__black: 0x101114 }, zf: 1.3, zr: 1.28, rim: 0x3a3c42, twin: false,
  cabin: { ...sedan.cabin, f0: 0.95, f1: 0.34, r1: -0.82, r0: -1.5, y1: 1.5 }, doors: [[0.78, -0.16], [-0.18, -1.0]],
  detail(c) {
    sedanFace(c); const G = c.S.cabin; if (c.lod < 2) { c.sk.box(0.5, 0.15, 0.17, 0, G.y1 + G.arch + 0.11, -0.15, 'trim__sign'); if (!c.lod) { c.sk.box(0.44, 0.1, 0.18, 0, G.y1 + G.arch + 0.11, -0.15, 'light_head'); c.sk.box(0.56, 0.03, 0.22, 0, G.y1 + G.arch + 0.03, -0.15, 'trim__black'); } }
    if (!c.lod) for (let i = 0; i < 26; i++) for (const r of [0, 1]) { if ((i + r) % 2) continue; const z = 0.78 - i * 0.068; c.sidePatch(z, z - 0.068, 0.72 + r * 0.05, 0.77 + r * 0.05, 'trim__gloss', 0.003, 1); }
  },
};
const police: CarStyle = {
  ...sedan, fit: 'police', W: 1.96, wheel: 0.365, tyre: 0.24, zf: 1.42, zr: 1.36, paint: 'fixed__black', roofRole: 'fixed__white', colours: { fixed__black: 0x0c0e13, fixed__white: 0xe9ebee, trim__gold: 0xd2a43a }, rim: 0x2a2c31, twin: false, spokes: 5, crease: 0.02,
  paintAt: (t, h) => (t < 0.36 && t > -0.46 && h > 0.05 ? 'fixed__white' : null), cabin: { ...sedan.cabin, f0: 1.0, f1: 0.36, r1: -0.88, r0: -1.62, y1: 1.4 }, doors: [[0.86, -0.12], [-0.14, -1.08]], pillar: 'fixed__white',
  detail(c) {
    sedanFace(c); const G = c.S.cabin, y = G.y1 + G.arch + 0.05, z = -0.18; if (c.lod < 2) { c.sk.box(0.52, 0.09, 0.22, 0.33, y + 0.03, z, 'siren_blue'); c.sk.box(0.52, 0.09, 0.22, -0.33, y + 0.03, z, 'siren_red'); }
    if (c.lod) return; c.sk.box(1.24, 0.035, 0.26, 0, y - 0.02, z, 'trim__black'); c.sk.box(0.12, 0.1, 0.24, 0, y + 0.03, z, 'trim__grey');
    for (const [y, h] of [[0.6, 0.022], [0.635, 0.01]]) c.sidePatch(c.zF - c.Ra - 0.03, c.zR + c.Ra + 0.03, y, y + h, 'trim__gold', 0.004, 20);
    // star on the front door, push bar
    for (const s of [1, -1]) { const p = c.body({ x: c.xOf(0.42), z: 0.42 }, 0.78); c.sk.add(new THREE.CircleGeometry(0.095, 6).rotateY((s * Math.PI) / 2), 'trim__gold', s * (p[0] + 0.012), 0.78, 0.42); c.sk.add(new THREE.CircleGeometry(0.06, 6).rotateZ(0.5).rotateY((s * Math.PI) / 2), 'trim__black', s * (p[0] + 0.015), 0.78, 0.42); }
    c.sk.both(0.05, 0.4, 0.05, 0.28, 0.5, c.Lh + 0.05, 'trim__black'); for (const q of [0.36, 0.5, 0.66]) c.sk.box(0.7, 0.045, 0.045, 0, q, c.Lh + 0.06, 'trim__black');
  },
};
const suv: CarStyle = { // Granite: upright 4x4 with cladding, rails and spare wheel
  fit: 'suv', W: 1.98, wheel: 0.41, gap: 0.055, zf: 1.3, zr: 1.18, tyre: 0.27, tread: 0.135, sill: 0.3, lipF: 0.03, lipR: 0.05,
  shoulder: [[-1, 1.1], [-0.6, 1.13], [0, 1.1], [0.5, 1.08], [0.85, 1.05], [1, 0.98]], crown: [[-1, 0.01], [0.3, 0.02], [1, 0.02]], hood: (t, x) => (t > 0.3 ? 0.025 * (1 - Math.min(1, Math.max(0, (x - 0.42) / 0.08))) : 0),
  section: [[0, 0.95], [0.12, 0.985], [0.5, 1], [0.85, 0.99], [1, 0.95]], cornerF: 7, cornerR: 9, flare: 0.045, crease: 0.015, nose: [[0.28, 0.06], [0.42, 0], [0.55, 0], [0.62, 0.05], [0.95, 0.06], [1.05, 0.1]], tail: [[0.28, 0.06], [0.42, 0], [0.55, 0], [0.62, 0.05], [1.1, 0.06]],
  cabin: { f0: 0.76, f1: 0.36, r1: -1.74, r0: -1.9, w0: 0.86, w1: 0.74, y1: 1.72, arch: 0.02, crown: 0.02, n: 9 }, windows: [[0.86, 0.3], [0.25, -0.28], [-0.34, -0.9]], doors: [[0.72, -0.2], [-0.22, -0.98]], seatsFrom: 0.5,
  paint: 'paint', cladding: 'trim__black', two: { h: 0.15, role: 'trim__black' }, roofRole: 'paint', headY: 0.86, tailY: 0.92, plateF: 0.48, plateR: 0.5, rim: 0xb0b4ba, spokes: 6, twin: true, rimSize: 0.7, mirrorRole: 'trim__black', handle: 'trim__black', caliper: 'trim__steel',
  detail(c) {
    const p = c.patch, G = c.S.cabin;
    p(1, 0, 0.95, [0.72, 0.72], [0.96, 0.95], 'trim__black', 0.004, 12); if (!c.lod) for (let i = 0; i < 6; i++) p(1, 0.05 + i * 0.09, 0.09 + i * 0.09, [0.76, 0.76], [0.92, 0.92], 'trim__grey', 0.02, 1, 1); EYE(c, 1, 0.77, 0.845, 0.085, 'light_head', 0.02);
    p(1, 0, 0.98, [0.36, 0.38], [0.56, 0.56], 'trim__black', 0.03, 12); p(1, 0.6, 0.72, [0.45, 0.45], [0.51, 0.51], 'light_head', 0.036, 2, 1); p(-1, 0, 0.98, [0.36, 0.38], [0.56, 0.56], 'trim__black', 0.03, 12);
    p(-1, 0.8, 0.97, [0.74, 0.74], [1.05, 1.05], 'trim__gloss', 0.004, 3); p(-1, 0.82, 0.95, [0.95, 0.95], [1.03, 1.03], 'light_tail', 0.016, 2, 1); p(-1, 0.82, 0.95, [0.77, 0.77], [0.85, 0.85], 'light_tail', 0.016, 2, 1); p(-1, 0.82, 0.95, [0.87, 0.87], [0.93, 0.93], 'trim__amber', 0.014, 2, 1);
    if (c.lod < 2) { c.sk.add(new THREE.CylinderGeometry(0.36, 0.36, 0.2, c.lod ? 12 : 22).rotateX(Math.PI / 2), 'tire', 0.12, 0.98, -c.Lh - 0.02); c.sk.add(new THREE.CircleGeometry(0.25, c.lod ? 10 : 20).rotateY(Math.PI), 'trim__grey', 0.12, 0.98, -c.Lh - 0.124); }
    if (c.lod) return; c.sk.both(0.035, 0.035, 1.9, 0.66, G.y1 + 0.09, -0.7, 'trim__black'); for (const z of [0.1, -0.5, -1.1, -1.6]) c.sk.box(1.34, 0.025, 0.05, 0, G.y1 + 0.085, z, 'trim__black'); for (const x of [-0.42, -0.14, 0.14, 0.42]) { c.sk.box(0.2, 0.1, 0.07, x, G.y1 + 0.11, 0.34, 'trim__black'); c.sk.box(0.17, 0.07, 0.01, x, G.y1 + 0.11, 0.378, 'light_head'); }
    c.sk.both(0.13, 0.03, 1.2, c.W / 2 - 0.01, 0.33, 0.03, 'trim__grey');
  },
};
const luxury: CarStyle = { // Aurelian: long, chromed, two-tone
  ...suv, fit: 'suv-luxury', W: 1.98, wheel: 0.395, gap: 0.06, zf: 1.42, zr: 1.3, tyre: 0.26, sill: 0.26, cornerF: 5, cornerR: 6, flare: 0.02, two: undefined, cladding: 'trim__gloss', hood: (t, x) => (t > 0.3 ? 0.014 * Math.exp(-(((x - 0.4) / 0.06) ** 2)) : 0),
  shoulder: [[-1, 1.02], [-0.5, 1.07], [0.2, 1.04], [0.6, 1.02], [0.9, 0.95], [1, 0.88]], nose: [[0.24, 0.05], [0.35, 0], [0.8, 0.02], [0.95, 0.1]], tail: [[0.24, 0.08], [0.4, 0], [0.7, 0], [1.05, 0.06]],
  cabin: { f0: 0.94, f1: 0.34, r1: -1.62, r0: -2.02, w0: 0.84, w1: 0.68, y1: 1.6, arch: 0.05, crown: 0.03, drop: 0.03, n: 7 }, windows: [[0.8, 0.22], [0.17, -0.34], [-0.4, -0.84]], doors: [[0.8, -0.18], [-0.2, -1.06]], roofRole: 'trim__gloss', pillar: 'trim__gloss', belt: 'trim__chrome', handle: 'trim__chrome', mirrorRole: 'paint', rim: 0xc6cad0, spokes: 10, twin: true, rimSize: 0.74, headY: 0.8, tailY: 0.88, plateF: 0.38, plateR: 0.5,
  detail(c) {
    const p = c.patch;
    p(1, 0, 0.42, [0.44, 0.48], [0.86, 0.84], 'trim__black', 0.004, 8); if (!c.lod) for (let i = 0; i < 11; i++) p(1, i * 0.037, i * 0.037 + 0.012, [0.49, 0.49], [0.84, 0.84], 'trim__chrome', 0.014, 1, 1); p(1, 0, 0.44, [0.86, 0.84], [0.88, 0.86], 'trim__chrome', 0.016, 8, 1); p(1, 0.42, 0.45, [0.46, 0.46], [0.86, 0.86], 'trim__chrome', 0.016, 1, 1);
    p(1, 0.52, 0.965, [0.74, 0.76], [0.82, 0.85], 'trim__gloss', 0.005, 8); p(1, 0.53, 0.96, [0.8, 0.83], [0.814, 0.844], 'light_head', 0.012, 8, 1); for (const x of [0.57, 0.68, 0.79]) p(1, x, x + 0.07, [0.752, 0.757], [0.788, 0.798], 'light_head', 0.013, 2, 1); p(1, 0, 0.9, [0.27, 0.29], [0.36, 0.36], 'trim__black', 0.004, 9); p(1, 0.55, 0.93, [0.38, 0.4], [0.395, 0.415], 'trim__chrome', 0.01, 6, 1);
    p(-1, 0, 0.985, [0.86, 0.86], [0.905, 0.905], 'trim__gloss', 0.005, 12); p(-1, 0, 0.98, [0.872, 0.872], [0.89, 0.89], 'light_tail', 0.014, 14, 1); p(-1, 0.7, 0.97, [0.8, 0.8], [0.845, 0.845], 'light_tail', 0.012, 4, 1); p(-1, 0, 0.85, [0.26, 0.27], [0.4, 0.38], 'trim__black', 0.004, 9); PIPE(c, [0.55, 0.66], 0.33, 0.045);
    if (!c.lod) { c.sidePatch(0.78, -1.1, 0.335, 0.352, 'trim__chrome', 0.008, 12); c.sk.box(1.24, 0.03, 0.26, 0, c.cab(1, 0, -1)[1] - 0.005, c.S.cabin.r1 - 0.05, 'trim__gloss', -0.12); }
  },
};
export const CARS: Record<string, CarStyle> = { sports, 'sedan-sports': coupe, muscle, 'hatchback-sports': hatch, race: roadster, 'race-future': future, sedan, taxi, police, suv, 'suv-luxury': luxury };
