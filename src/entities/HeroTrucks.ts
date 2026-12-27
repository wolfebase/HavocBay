import type { CarCtx } from './HeroCars';
import { EYE, SLATS, type CarStyle } from './HeroCarStyles';

/** Vans, ambulance, pickups, box truck and city bus for HeroCars.ts: original designs, same curves as the cars. Lengths in metres, y = 0 is the road, +z the front. */

const RIM = 0x9a9ea6;
/** face of the vans: black grille with a chrome wing, tall lamps, big bumper */
function vanFace(c: CarCtx) {
  const p = c.patch;
  p(1, 0, 0.6, [0.62, 0.62], [0.82, 0.8], 'trim__black', 0.004, 9); SLATS(c, 1, 0, 0.57, 0.64, 0.79, 4, 'trim__grey'); if (!c.lod) p(1, 0, 0.62, [0.825, 0.805], [0.85, 0.83], 'trim__chrome', 0.014, 9, 1);
  p(1, 0.66, 0.97, [0.68, 0.72], [0.88, 0.98], 'trim__gloss', 0.005, 6); p(1, 0.68, 0.95, [0.845, 0.93], [0.865, 0.955], 'light_head', 0.012, 5, 1); EYE(c, 1, 0.76, 0.775, 0.05, 'light_head', 0.014); EYE(c, 1, 0.89, 0.81, 0.04, 'light_head', 0.014);
  p(1, 0, 0.98, [0.3, 0.32], [0.54, 0.54], 'trim__black', 0.02, 12); p(1, 0.72, 0.9, [0.41, 0.41], [0.46, 0.46], 'light_head', 0.026, 3, 1); if (!c.lod) p(1, 0, 0.5, [0.33, 0.33], [0.36, 0.36], 'trim__grey', 0.026, 6, 1);
}
/** tail of the vans: two doors with dark windows, hinges, tall lamps, step bumper; bulkhead behind the seats */
function vanTail(c: CarCtx, top: number, lampY: number) {
  const p = c.patch, G = c.S.cabin, z = G.r0 - 0.012, wall = c.S.wall ?? 0.2;
  p(-1, 0, 0.98, [0.3, 0.32], [0.48, 0.48], 'trim__black', 0.03, 12); p(-1, 0.86, 0.975, [0.62, 0.62], [lampY, lampY], 'trim__gloss', 0.005, 3); p(-1, 0.875, 0.96, [lampY - 0.16, lampY - 0.16], [lampY - 0.02, lampY - 0.02], 'light_tail', 0.014, 2, 1); p(-1, 0.875, 0.96, [0.64, 0.64], [0.72, 0.72], 'light_tail', 0.014, 2, 1);
  if (c.lod < 2) { c.sk.box(G.w1 * 1.9, G.y1 - 0.6, 0.04, 0, (G.y1 + 0.5) / 2, wall, 'trim__black'); c.sk.both(0.5, 0.42, 0.1, 0.36, top, z + 0.048, 'trim__gloss'); }
  if (c.lod) return;
  c.sk.box(0.012, G.y1 - 0.72, 0.03, 0, (G.y1 + 0.72) / 2 - 0.08, z + 0.02, 'trim__well'); p(-1, 0, 0.008, [0.5, 0.5], [1.0, 1.0], 'trim__well', 0.008, 1, 1); c.sk.box(0.05, 0.16, 0.05, 0.07, top - 0.42, z, 'trim__black');
  c.sidePatch(c.zF - c.Ra - 0.08, c.zR + c.Ra + 0.08, 0.5, 0.57, 'trim__black', 0.012, 14); c.sidePatch(wall - 0.1, -c.Lh * 0.93, 0.92, 0.942, 'trim__black', 0.006, 14); // rub strip, sliding-door rail
}
const van: CarStyle = { // Hauler: short-nosed panel van
  fit: 'van', W: 1.98, wheel: 0.36, gap: 0.05, zf: 1.36, zr: 1.3, tyre: 0.23, tread: 0.14, sill: 0.26, lipF: 0.02, lipR: 0.04, boxy: 0.5,
  shoulder: [[-1, 1.12], [-0.3, 1.12], [0.4, 1.12], [0.72, 1.08], [1, 0.98]], crown: [[-1, 0], [0.6, 0.02], [1, 0.03]], section: [[0, 0.95], [0.15, 0.985], [0.5, 1], [0.85, 0.99], [1, 0.96]],
  cornerF: 5.4, cornerR: 7, flare: 0.02, crease: 0.012, nose: [[0.26, 0.04], [0.4, 0], [0.56, 0.0], [0.8, 0.07], [1.0, 0.2]], tail: [[0.26, 0.04], [0.4, 0], [1.1, 0.02]],
  cabin: { f0: 1.6, f1: 0.86, r1: -1.99, r0: -2.05, w0: 0.92, w1: 0.8, y1: 1.94, arch: 0.02, crown: 0.03, n: 12 }, windows: [[0.86, 0.34]], doors: [[1.0, 0.26], [0.2, -0.78]], seatsFrom: 2.3, seat: [0.3, 0.9, 0.64], wall: 0.2, panelVan: true,
  paint: 'paint', roofRole: 'paint', pillar: 'paint', handle: 'trim__black', mirrorRole: 'trim__black', headY: 0.8, tailY: 0.95, plateF: 0.44, plateR: 0.56, rim: RIM, rimSize: 0.66, spokes: 8, twin: false, caliper: 'trim__steel',
  detail(c) { vanFace(c); vanTail(c, 1.55, 1.06); if (!c.lod) for (const x of [-0.5, -0.17, 0.17, 0.5]) c.sk.box(0.05, 0.018, 2.4, x, c.S.cabin.y1 + 0.035, -0.75, 'paint'); },
};
const delivery: CarStyle = { // Parcelo: long high-roof parcel van with a colour band
  ...van, fit: 'delivery', W: 2.04, wheel: 0.38, zf: 1.7, zr: 1.46, cabin: { ...van.cabin, f0: 1.98, f1: 1.2, r1: -2.38, r0: -2.44, w0: 0.95, w1: 0.86, y1: 2.32, arch: 0.05, crown: 0.05 }, windows: [[0.86, 0.4]], doors: [[1.34, 0.56], [0.48, -0.6]], wall: 0.5, seat: [0.3, 0.92, 1.0], seatsFrom: 2.95,
  colours: { trim__band: 0xf07a1c, trim__band2: 0x15707a }, panelAt: (z, t) => (t > 0.3 && t < 0.5 ? 'trim__band' : t >= 0.5 && t < 0.7 && z < -0.9 ? 'trim__band2' : null),
  detail(c) { vanFace(c); vanTail(c, 1.62, 1.08); if (c.lod) return; const G = c.S.cabin; c.sk.box(1.2, 0.1, 0.5, 0, G.y1 + 0.1, 0.35, 'trim__grey'); for (const s of [1, -1]) c.sk.box(0.16, 0.045, 0.03, s * 0.62, G.y1 - 0.02, G.r0, 'light_tail'); },
};
const ambulance: CarStyle = { // Lifeline
  ...van, fit: 'ambulance', len: 5.9, W: 2.16, wheel: 0.41, tyre: 0.26, zf: 1.9, zr: 1.86, paint: 'fixed__white', roofRole: 'fixed__white', pillar: 'fixed__white', colours: { fixed__white: 0xeceef0, trim__band: 0xc81e24, trim__band2: 0xf0b21a },
  cabin: { ...van.cabin, f0: 2.36, f1: 1.5, r1: -2.82, r0: -2.89, w0: 1.0, w1: 0.9, y1: 2.5, arch: 0.04, crown: 0.05 }, windows: [[0.86, 0.45]], doors: [[1.52, 0.72], [0.62, -0.7]], wall: 0.7, seat: [0.32, 0.95, 1.4], seatsFrom: 3.6,
  panelAt: (_z, t) => (t > 0.12 && t < 0.3 ? 'trim__band' : null),
  detail(c) {
    vanFace(c); vanTail(c, 1.7, 1.08); const G = c.S.cabin, y = G.y1 + 0.1;
    if (c.lod < 2) { c.sk.box(0.6, 0.12, 0.24, 0.4, y + 0.04, 1.2, 'siren_blue'); c.sk.box(0.6, 0.12, 0.24, -0.4, y + 0.04, 1.2, 'siren_red'); c.sk.box(0.3, 0.12, 0.16, 0.6, y - 0.03, G.r1 + 0.16, 'siren_blue'); c.sk.box(0.3, 0.12, 0.16, -0.6, y - 0.03, G.r1 + 0.16, 'siren_red'); }
    c.sidePatch(c.zF - c.Ra - 0.05, c.zR + c.Ra + 0.05, 0.64, 0.8, 'trim__band2', 0.007, c.lod ? 2 : 14); if (c.lod) return;
    c.sk.box(1.6, 0.05, 0.3, 0, y - 0.03, 1.2, 'trim__black');
  },
};
/** open bed: flat inner walls and floor, rail caps */
function bed(c: CarCtx) {
  if (c.lod > 1) return; const B = c.S.bed!, x = c.W / 2 - 0.15, h = c.yS(B.z0) - B.y - 0.01, zm = (B.z0 + B.z1) / 2, l = B.z0 - B.z1;
  c.sk.box(x * 2, 0.03, l, 0, B.y, zm, 'trim__bed'); for (const s of [1, -1]) c.sk.box(0.03, h, l, s * x, B.y + h / 2, zm, 'trim__bed'); c.sk.box(x * 2, h, 0.03, 0, B.y + h / 2, B.z0, 'trim__bed'); c.sk.box(x * 2, h, 0.03, 0, B.y + h / 2, B.z1, 'trim__bed'); if (c.lod) return;
  for (let i = 0; i < 9; i++) c.sk.box(0.05, 0.012, l - 0.04, -x + 0.12 + (i * (2 * x - 0.24)) / 8, B.y + 0.02, zm, 'trim__grey');
  for (const s of [1, -1]) c.sk.box(0.07, 0.025, l, s * (x + 0.045), c.yS(B.z0) + 0.015, zm, 'trim__black');
}
const pickup: CarStyle = { // Parcelo Flatbed: work pickup
  fit: 'delivery-flat', W: 2.02, wheel: 0.42, gap: 0.06, zf: 1.56, zr: 1.42, tyre: 0.28, tread: 0.14, sill: 0.34, lipF: 0.02, lipR: 0.05, boxy: 0.42,
  shoulder: [[-1, 1.15], [-0.35, 1.15], [0, 1.13], [0.4, 1.12], [0.85, 1.08], [1, 1.0]], crown: [[-1, 0], [0.3, 0.02], [0.7, 0.04], [1, 0.02]], hood: (t, x) => (t > 0.38 ? 0.03 * (1 - Math.min(1, Math.max(0, (x - 0.46) / 0.08))) : 0),
  section: [[0, 0.95], [0.12, 0.985], [0.5, 1], [0.85, 0.99], [1, 0.955]], cornerF: 6, cornerR: 7, flare: 0.045, crease: 0.015, nose: [[0.3, 0.06], [0.44, 0], [0.6, 0], [0.68, 0.05], [0.95, 0.05], [1.08, 0.1]], tail: [[0.3, 0.05], [0.44, 0], [0.58, 0], [0.64, 0.05], [1.15, 0.05]],
  cabin: { f0: 0.96, f1: 0.44, r1: -0.5, r0: -0.66, w0: 0.87, w1: 0.74, y1: 1.8, arch: 0.03, crown: 0.03, n: 8 }, windows: [[0.72, -0.06], [-0.13, -0.72]], doors: [[0.74, 0.02], [0.0, -0.62]], seatsFrom: 0.2, seat: [0.28, 0.92, 0.02], bed: { z0: -0.76, z1: -2.27, y: 0.86 },
  paint: 'paint', roofRole: 'paint', cladding: 'trim__black', handle: 'trim__black', mirrorRole: 'trim__black', headY: 0.88, tailY: 0.98, plateF: 0.48, plateR: 0.51, rim: 0xb0b4ba, rimSize: 0.68, spokes: 6, twin: true, caliper: 'trim__steel', colours: { trim__bed: 0x1b1c1f },
  detail(c) {
    const p = c.patch, G = c.S.cabin; bed(c);
    p(1, 0, 0.66, [0.68, 0.68], [1.0, 0.98], 'trim__black', 0.004, 10); if (!c.lod) for (const y of [0.75, 0.84, 0.93]) p(1, 0, 0.64, [y, y], [y + 0.03, y + 0.03], 'trim__chrome', 0.02, 8, 1);
    p(1, 0.68, 0.97, [0.74, 0.74], [0.98, 0.97], 'trim__gloss', 0.005, 5); p(1, 0.7, 0.95, [0.93, 0.92], [0.955, 0.945], 'light_head', 0.012, 5, 1); p(1, 0.7, 0.73, [0.76, 0.76], [0.955, 0.955], 'light_head', 0.012, 1, 1); EYE(c, 1, 0.84, 0.84, 0.055, 'light_head', 0.014);
    p(1, 0, 0.98, [0.38, 0.4], [0.6, 0.6], 'trim__black', 0.03, 12); p(1, 0.62, 0.76, [0.46, 0.46], [0.52, 0.52], 'light_head', 0.036, 2, 1); if (!c.lod) p(1, 0, 0.55, [0.555, 0.555], [0.585, 0.585], 'trim__chrome', 0.04, 8, 1);
    p(-1, 0, 0.98, [0.4, 0.42], [0.6, 0.6], 'trim__chrome', 0.035, 12); p(-1, 0.83, 0.975, [0.7, 0.7], [1.08, 1.08], 'trim__gloss', 0.004, 3); p(-1, 0.845, 0.96, [0.93, 0.93], [1.06, 1.06], 'light_tail', 0.014, 2, 1); p(-1, 0.845, 0.96, [0.72, 0.72], [0.8, 0.8], 'light_tail', 0.014, 2, 1);
    if (c.lod) return;
    p(-1, 0.8, 0.808, [0.64, 0.64], [1.13, 1.13], 'trim__well', 0.006, 1, 4); p(-1, 0, 0.2, [0.98, 0.98], [1.05, 1.05], 'trim__black', 0.01, 3, 1); // tailgate and its handle
    const z = c.S.bed!.z0 - 0.07; // roll bar with work lamps
    for (const s of [1, -1]) { c.sk.box(0.07, 0.62, 0.07, s * 0.72, 1.42, z, 'trim__black', -0.06); c.sk.box(0.17, 0.09, 0.07, s * 0.4, G.y1 + 0.02, z + 0.02, 'trim__black'); c.sk.box(0.14, 0.06, 0.012, s * 0.4, G.y1 + 0.02, z + 0.062, 'light_head'); } c.sk.box(1.5, 0.07, 0.07, 0, 1.74, z, 'trim__black');
    c.sk.both(0.13, 0.03, 1.4, c.W / 2 - 0.01, 0.37, 0.06, 'trim__grey');
  },
};
/** Bulwark Flatbed: the short one */
const pickupS: CarStyle = { ...pickup, fit: 'truck-flat', zf: 1.3, zr: 1.18, wheel: 0.41, cabin: { ...pickup.cabin, f0: 0.72, f1: 0.24, r1: -0.46, r0: -0.6 }, windows: [[0.72, -0.7]], doors: [[0.52, -0.46]], seatsFrom: 0.04, seat: [0.28, 0.92, -0.2], bed: { z0: -0.7, z1: -1.88, y: 0.85 }, rim: 0x35373c, twin: false };
const truck: CarStyle = { // Bulwark: cab-over box truck
  ...van, fit: 'truck', W: 2.04, wheel: 0.42, gap: 0.06, tyre: 0.28, zf: 1.5, zr: 1.2, sill: 0.36, boxy: 0.34, shoulder: [[-1, 0.98], [0.3, 0.98], [0.38, 1.24], [1, 1.22]], crown: [[-1, 0], [1, 0.02]], nose: [[0.36, 0.03], [0.5, 0], [1.0, 0.02], [1.24, 0.06]],
  cabin: { f0: 2.16, f1: 1.86, r1: 0.9, r0: 0.84, w0: 0.95, w1: 0.86, y1: 2.12, arch: 0.02, crown: 0.03, n: 12 }, windows: [[0.8, -0.35]], doors: [[1.98, 1.02]], seatsFrom: 0.05, seat: [0.3, 1.0, 1.25], wall: 0.88, headY: 0.8, tailY: 0.72, plateF: 0.5, plateR: 0.6, colours: { trim__white: 0xdfe2e6, trim__door: 0xb9bdc3 },
  detail(c) {
    const p = c.patch, z0 = 0.78, z1 = -c.Lh + 0.02, l = z0 - z1, zm = (z0 + z1) / 2, y0 = 0.96, h = 1.72, w = 2.1;
    p(1, 0, 0.62, [0.7, 0.7], [1.08, 1.08], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.6, 0.74, 1.05, 4, 'trim__grey'); p(1, 0.68, 0.96, [0.7, 0.72], [0.9, 0.92], 'trim__gloss', 0.005, 5); EYE(c, 1, 0.76, 0.81, 0.06, 'light_head', 0.014); EYE(c, 1, 0.9, 0.82, 0.045, 'light_head', 0.014); p(1, 0, 0.98, [0.38, 0.4], [0.62, 0.62], 'trim__black', 0.03, 12);
    c.sk.box(w, h, l, 0, y0 + h / 2, zm, 'trim__white'); if (c.lod > 1) return; c.sk.box(w * 0.86, h * 0.84, 0.05, 0, y0 + h * 0.48, z1 - 0.01, 'trim__door'); p(-1, 0, 0.98, [0.4, 0.42], [0.58, 0.58], 'trim__black', 0.03, 12); p(-1, 0.72, 0.96, [0.68, 0.68], [0.78, 0.78], 'light_tail', 0.014, 3, 1);
    for (const s of [1, -1]) c.sk.box(0.02, 0.26, l - 0.16, (s * w) / 2, y0 + 0.62, zm, 'paint'); if (c.lod) return; for (const s of [1, -1]) c.sk.box(0.02, 0.08, l - 0.16, (s * w) / 2, y0 + 0.88, zm, 'trim__grey');
    for (const s of [1, -1]) { for (const z of [z0 - 0.03, z1 + 0.03]) c.sk.box(0.06, h + 0.02, 0.07, (s * (w - 0.04)) / 2, y0 + h / 2, z, 'trim__grey'); for (const y of [y0 + 0.02, y0 + h - 0.02]) c.sk.box(0.06, 0.07, l + 0.01, (s * (w - 0.04)) / 2, y, zm, 'trim__grey'); }
    for (let i = 1; i < 7; i++) c.sk.box(w * 0.86, 0.012, 0.03, 0, y0 + 0.08 + (i * h * 0.84) / 7, z1 - 0.03, 'trim__grey'); c.sk.box(w * 0.5, 0.05, 0.06, 0, y0 + 0.14, z1 - 0.05, 'trim__black'); for (const x of [-0.8, 0.8]) c.sk.box(0.16, 0.05, 0.03, x, y0 + h - 0.06, z1 - 0.03, 'light_tail');
    c.sk.box(1.7, 0.36, 0.5, 0, 2.24, 1.16, 'paint', 0.42); c.sk.both(0.2, 0.26, 0.6, 0.72, 0.5, 0.35, 'trim__steel'); // wind deflector, tanks
  },
};
const bus: CarStyle = { // Metroliner: low-floor city bus
  fit: 'bus', len: 12, W: 2.44, wheel: 0.5, gap: 0.06, zf: 3.3, zr: 2.95, tyre: 0.32, tread: 0.18, sill: 0.3, lipF: 0, lipR: 0.04, boxy: 0.3,
  shoulder: [[-1, 1.28], [1, 1.24]], crown: [[-1, 0], [1, 0]], section: [[0, 0.97], [0.1, 0.99], [0.5, 1], [1, 0.995]], cornerF: 5, cornerR: 6, flare: 0, nose: [[0.3, 0.05], [0.5, 0], [1.24, 0.03]], tail: [[0.3, 0.03], [0.5, 0], [1.28, 0]],
  cabin: { f0: 5.95, f1: 5.78, r1: -5.93, r0: -5.96, w0: 1.165, w1: 1.1, y0: 1.2, y1: 3.12, arch: 0, crown: 0.05, n: 34 }, windows: [[0.9, 0.72], [0.705, 0.46], [0.445, 0.2], [0.185, -0.06], [-0.075, -0.32], [-0.335, -0.58], [-0.595, -0.84]], doors: [], seatsFrom: 0.3, seat: [0.39, 1.15, 4.88],
  paint: 'fixed__teal', roofRole: 'fixed__white', pillar: 'trim__gloss', belt: 'trim__gloss', mirrorRole: 'trim__black', mirrors: false, colours: { fixed__teal: 0x0f8087, fixed__white: 0xe8eaec, trim__band: 0xf07a1c }, headY: 0.8, tailY: 0.95, plateF: 0.48, plateR: 0.6, rim: RIM, rimSize: 0.62, spokes: 8, twin: false, caliper: 'trim__steel',
  detail(c) {
    const p = c.patch, G = c.S.cabin;
    p(1, 0, 0.98, [0.32, 0.34], [0.56, 0.56], 'trim__black', 0.012, 12); p(1, 0.62, 0.97, [0.68, 0.7], [0.9, 0.92], 'trim__gloss', 0.005, 5); EYE(c, 1, 0.72, 0.8, 0.07, 'light_head', 0.014); EYE(c, 1, 0.88, 0.81, 0.055, 'light_head', 0.014); p(1, 0, 0.6, [0.98, 0.98], [1.02, 1.02], 'trim__chrome', 0.012, 8, 1);
    p(-1, 0, 0.98, [0.34, 0.36], [0.56, 0.56], 'trim__black', 0.02, 12); p(-1, 0.86, 0.96, [0.75, 0.75], [1.2, 1.2], 'light_tail', 0.012, 2, 1); p(-1, 0, 0.7, [0.66, 0.66], [1.1, 1.1], 'trim__black', 0.005, 8); SLATS(c, -1, 0, 0.66, 0.7, 1.06, 6, 'trim__grey');
    c.sidePatch(c.Lh * 0.94, -c.Lh * 0.94, 1.02, 1.14, 'trim__band', c.lod ? 0.03 : 0.006, c.lod ? 24 : 60);
    if (c.lod < 2) { c.sk.box(2.16, 0.04, 11.7, 0, G.y1 - 0.02, 0, 'fixed__white'); c.sk.box(1.7, 0.24, 2.4, 0, G.y1 + 0.14, -3.4, 'fixed__white'); c.sk.box(1.5, 0.18, 1.4, 0, G.y1 + 0.11, 2.6, 'fixed__white'); c.sk.box(1.9, 0.3, 0.06, 0, G.y1 - 0.18, G.f1 + 0.045, 'trim__black'); c.sk.box(2.1, 0.34, 0.05, 0, G.y1 - 0.18, G.r0 + 0.01, 'trim__black'); }
    if (c.lod) return;
    for (let i = 0; i < 26; i++) for (let r = 0; r < 3; r++) if ((i * 7 + r * 5 + (i >> 2)) % 3) c.sk.box(0.035, 0.035, 0.01, -0.72 + i * 0.057, G.y1 - 0.24 + r * 0.06, G.f1 + 0.08, 'light_head'); // destination board: lit dots, no words
    for (const z of [4.55, 0.55]) { const x = -(c.W / 2 + 0.004); c.sk.box(0.03, 2.3, 1.3, x + 0.02, 1.6, z, 'trim__gloss'); c.sk.box(0.045, 2.2, 0.04, x + 0.012, 1.6, z, 'trim__grey'); for (const s of [1, -1]) c.sk.box(0.045, 2.3, 0.04, x + 0.012, 1.6, z + s * 0.64, 'trim__grey'); } // kerb-side doors (right = -X)
    for (const s of [1, -1]) { c.sk.box(0.05, 0.05, 0.42, s * 1.16, 2.86, 6.08, 'trim__black'); c.sk.box(0.2, 0.42, 0.1, s * 1.2, 2.62, 6.26, 'trim__black'); c.sk.box(0.16, 0.36, 0.01, s * 1.2, 2.62, 6.205, 'trim__chrome'); }
    for (const z of [2.0, -1.3, -4.6]) c.sidePatch(z, z - 0.01, 0.4, 1.0, 'trim__well', 0.006, 1, 3);
  },
};
/** Cinder 9: fire engine with crew cab, roller shutters, ladder and hose reel */
const firetruck: CarStyle = {
  ...van, fit: 'firetruck', len: 9, W: 2.42, wheel: 0.5, gap: 0.06, tyre: 0.32, tread: 0.18, zf: 3.33, zr: 3.19, sill: 0.42, boxy: 0.34, shoulder: [[-1, 1.02], [0.36, 1.02], [0.4, 1.4], [1, 1.38]], crown: [[-1, 0], [1, 0.02]], nose: [[0.42, 0.03], [0.6, 0], [1.1, 0.01], [1.4, 0.05]],
  cabin: { f0: 4.36, f1: 4.1, r1: 1.6, r0: 1.54, w0: 1.15, w1: 1.06, y1: 2.72, arch: 0.02, crown: 0.04, n: 16 }, windows: [[0.88, 0.16], [0.08, -0.72]], doors: [[4.16, 3.05], [2.9, 1.8]], seatsFrom: 0.05, seat: [0.37, 1.25, 3.3], wall: 1.58, headY: 0.9, tailY: 0.8, plateF: 0.6, plateR: 0.66,
  paint: 'fixed__red', roofRole: 'fixed__white', pillar: 'fixed__red', colours: { fixed__red: 0xb3141a, fixed__white: 0xe8eaec, trim__band: 0xf2c81e, trim__shut: 0xb4b8be }, rim: 0xb0b4ba, rimSize: 0.62,
  detail(c) {
    const p = c.patch, k = c.sk, z0 = 1.44, z1 = -c.Lh + 0.03, l = z0 - z1, zm = (z0 + z1) / 2, y0 = 1.0, h = 1.72, w = 2.44, top = y0 + h;
    p(1, 0, 0.6, [0.78, 0.78], [1.22, 1.22], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.58, 0.82, 1.18, 4, 'trim__chrome'); p(1, 0.68, 0.96, [0.8, 0.82], [1.02, 1.04], 'trim__gloss', 0.005, 5); EYE(c, 1, 0.75, 0.92, 0.07, 'light_head', 0.014); EYE(c, 1, 0.9, 0.93, 0.055, 'light_head', 0.014); p(1, 0, 0.98, [0.44, 0.46], [0.72, 0.72], 'fixed__white', 0.05, 12);
    k.box(w, h, l, 0, y0 + h / 2, zm, 'fixed__red'); for (const s of [1, -1]) k.box(0.02, 0.16, l + 2.7, s * (c.W / 2 + 0.012), 1.13, zm + 1.35, 'trim__band'); if (c.lod > 1) return;
    k.box(0.7, 0.14, 0.3, 0.44, c.S.cabin.y1 + 0.16, 3.7, 'siren_blue'); k.box(0.7, 0.14, 0.3, -0.44, c.S.cabin.y1 + 0.16, 3.7, 'siren_red'); k.box(0.24, 0.14, 0.2, 0.95, top + 0.07, z1 + 0.2, 'siren_blue'); k.box(0.24, 0.14, 0.2, -0.95, top + 0.07, z1 + 0.2, 'siren_red');
    for (const s of [1, -1]) for (const [a, b, lo] of [[z0 - 0.12, -1.0, 1.28], [-1.14, -3.0, 1.62], [-3.14, z1 + 0.12, 1.28]]) k.box(0.02, top - 0.14 - lo, a - b, (s * w) / 2, (top - 0.14 + lo) / 2, (a + b) / 2, 'trim__shut');
    k.box(1.3, h * 0.66, 0.03, 0, y0 + h * 0.56, z1 - 0.01, 'trim__shut'); p(-1, 0, 0.98, [0.46, 0.48], [0.68, 0.68], 'fixed__white', 0.05, 12); p(-1, 0.74, 0.96, [0.76, 0.76], [0.92, 0.92], 'light_tail', 0.014, 3, 1); k.both(0.07, 0.06, l * 0.94, 0.34, top + 0.26, zm + 0.1, 'trim__chrome'); // ladder rails
    if (c.lod) return;
    for (let i = 0; i < 17; i++) k.box(0.62, 0.035, 0.035, 0, top + 0.26, z0 - 0.3 - (i * (l - 0.7)) / 16, 'trim__chrome'); for (const z of [z0 - 0.6, zm, z1 + 0.7]) k.box(0.8, 0.22, 0.08, 0, top + 0.11, z, 'trim__black');
    for (const s of [1, -1]) { for (const [a, b, lo] of [[z0 - 0.12, -1.0, 1.28], [-1.14, -3.0, 1.62], [-3.14, z1 + 0.12, 1.28]]) { for (let y = lo + 0.1; y < top - 0.2; y += 0.1) k.box(0.03, 0.012, a - b - 0.04, (s * w) / 2, y, (a + b) / 2, 'trim__grey'); k.box(0.04, 0.03, 0.3, (s * w) / 2, lo + 0.05, (a + b) / 2, 'trim__black'); } k.box(0.06, 0.05, l, s * (w / 2 - 0.02), top + 0.02, zm, 'trim__chrome'); k.box(0.3, 0.04, 1.5, s * 1.0, 0.5, 2.3, 'trim__chrome'); }
    for (let y = y0 + 0.36; y < top - 0.2; y += 0.1) k.box(1.26, 0.012, 0.04, 0, y, z1 - 0.012, 'trim__grey'); k.box(1.7, 0.05, 0.4, 0, c.S.cabin.y1 + 0.07, 3.7, 'trim__black'); k.both(0.14, 0.1, 0.03, 1.0, y0 + 1.5, z1 - 0.01, 'light_tail');
  },
};
/** Scavenger: refuse truck, ribbed hopper body with a sloping press at the back */
const garbage: CarStyle = {
  ...truck, fit: 'garbage-truck', W: 2.08, zf: 1.72, zr: 1.12, cabin: { ...truck.cabin, f0: 2.54, f1: 2.26, r1: 1.36, r0: 1.3, y1: 2.14 }, windows: [[0.8, -0.35]], doors: [[2.36, 1.46]], seat: [0.3, 1.0, 1.66], wall: 1.34, plateR: 0.52,
  paint: 'fixed__green', roofRole: 'fixed__green', pillar: 'fixed__green', colours: { fixed__green: 0x2f6b3a, trim__white: 0xd9dcdf, trim__band: 0xf0a21a }, rim: 0x8d9199,
  detail(c) {
    const p = c.patch, k = c.sk, z0 = 1.24, z1 = -c.Lh + 0.62, l = z0 - z1, zm = (z0 + z1) / 2, y0 = 0.96, h = 1.52, w = 2.12;
    p(1, 0, 0.62, [0.7, 0.7], [1.08, 1.08], 'trim__black', 0.004, 8); SLATS(c, 1, 0, 0.6, 0.74, 1.05, 4, 'trim__grey'); p(1, 0.68, 0.96, [0.7, 0.72], [0.9, 0.92], 'trim__gloss', 0.005, 5); EYE(c, 1, 0.76, 0.81, 0.06, 'light_head', 0.014); EYE(c, 1, 0.9, 0.82, 0.045, 'light_head', 0.014); p(1, 0, 0.98, [0.38, 0.4], [0.62, 0.62], 'trim__black', 0.03, 12);
    k.box(w, h, l, 0, y0 + h / 2, zm, 'trim__white'); k.box(w * 0.98, h * 0.92, 0.62, 0, y0 + h * 0.5, z1 - 0.2, 'fixed__green', 0.2); if (c.lod > 1) return; // body, press
    k.box(w * 0.8, h * 0.42, 0.06, 0, y0 + h * 0.27, z1 - 0.6, 'trim__well', 0.2); k.box(w, 0.08, 0.34, 0, 0.84, -c.Lh + 0.12, 'trim__steel'); p(-1, 0.7, 0.94, [0.58, 0.58], [0.72, 0.72], 'light_tail', 0.014, 3, 1); for (const s of [1, -1]) k.box(0.02, 0.2, l - 0.1, (s * w) / 2, y0 + 0.34, zm, 'trim__band'); k.box(0.5, 0.12, 0.2, 0, 2.28, 1.95, 'trim__amber');
    if (c.lod) return;
    for (const s of [1, -1]) { for (let i = 0; i < 7; i++) k.box(0.06, h, 0.07, (s * (w + 0.03)) / 2, y0 + h / 2, z0 - 0.06 - (i * (l - 0.12)) / 6, 'trim__grey'); k.box(0.07, 0.08, l, (s * (w + 0.03)) / 2, y0 + 0.03, zm, 'trim__grey'); k.box(0.07, 0.08, l, (s * (w + 0.03)) / 2, y0 + h - 0.03, zm, 'trim__grey'); k.box(0.07, 0.9, 0.07, s * 0.98, 1.5, z1 - 0.42, 'trim__steel', 0.32); k.box(0.05, 0.7, 0.05, s * 1.07, 1.25, -c.Lh + 0.3, 'trim__band'); k.box(0.12, 0.06, 0.03, s * 0.8, y0 + h - 0.05, z1 - 0.36, 'light_tail'); } // ribs, press rams, grab bars
    k.both(0.2, 0.26, 0.5, 0.74, 0.5, 0.3, 'trim__steel');
  },
};
export const TRUCKS: Record<string, CarStyle> = { 'garbage-truck': garbage, van, delivery, ambulance, firetruck, 'delivery-flat': pickup, 'truck-flat': pickupS, truck, bus };
