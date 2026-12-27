import * as THREE from 'three';
import { globalUniforms } from '../render/Gfx';
import { IS_MOBILE } from '../core/Tier';
import { Hull, HullPen, Kit, makeAtlas, type Area, type Atlas } from './ModelKit';
import type { HeliModel, Livery } from './Aircraft';

/**
 * The hero helicopter: a light twin with a lofted hull, cut-out windows with real glass and a furnished cabin behind them,
 * engine cowling, exhausts, bent skids, swept fin, rotor head with links, and rotor discs that show turning blade ghosts.
 * Same size, skid height, rotor and light handles as the old model (Aircraft.ts), so physics and features do not notice.
 * Draw calls in flight: body, glass, crew, main disc, tail disc, lights = 6 (old model: 7). `?heroheli=0` = old model.
 * Geometry and textures are cached per livery and shared; only the materials that a wreck chars belong to one craft.
 */
interface Scheme { base: string; low: string; stripes: string[]; cowl: string; fin: [string, string]; text: string; ink: string; metal: number; suit: number; helmet: number; seat: number }
const SCHEMES: Record<Livery, Scheme> = {
  civil: { base: '#f3efe6', low: '#13233f', stripes: ['#ff4f3a', '#ff9d2b', '#17b9b4'], cowl: '#13233f', fin: ['#ff4f3a', '#ffb02e'], text: 'HB-AIR', ink: '#13233f', metal: 0.12, suit: 0x27405f, helmet: 0xf2f2ee, seat: 0x8a4a2c },
  news: { base: '#c3141f', low: '#f4f2ee', stripes: ['#ffffff', '#1a1d24', '#ffffff'], cowl: '#8f0c16', fin: ['#c3141f', '#8f0c16'], text: 'CH 9 NEWS', ink: '#ffffff', metal: 0.25, suit: 0x4a4e57, helmet: 0xe8e8e8, seat: 0x3a3d44 },
  police: { base: '#0d1a36', low: '#0a1020', stripes: ['#f2f4f8', '#d6a63a', '#f2f4f8'], cowl: '#0a1226', fin: ['#0d1a36', '#f2f4f8'], text: 'POLICE', ink: '#f4f6fa', metal: 0.45, suit: 0x10131c, helmet: 0x1a1d25, seat: 0x23262d },
};

const HULL = new Hull([
  { z: 2.44, y: -0.42, w: 0.03, t: 0.03, b: 0.03 }, { z: 2.38, y: -0.42, w: 0.33, t: 0.2, b: 0.16 }, { z: 2.22, y: -0.41, w: 0.57, t: 0.42, b: 0.31, n: 2.2 },
  { z: 1.95, y: -0.38, w: 0.77, t: 0.7, b: 0.45, n: 2.3 }, { z: 1.55, y: -0.34, w: 0.93, t: 1.02, b: 0.55, n: 2.4 }, { z: 1.1, y: -0.31, w: 1.03, t: 1.27, b: 0.62, n: 2.5 },
  { z: 0.6, y: -0.29, w: 1.08, t: 1.42, b: 0.66, n: 2.6 }, { z: 0, y: -0.28, w: 1.1, t: 1.47, b: 0.68, n: 2.6 }, { z: -0.7, y: -0.26, w: 1.09, t: 1.46, b: 0.68, n: 2.6 },
  { z: -1.25, y: -0.18, w: 1.01, t: 1.34, b: 0.66, n: 2.5 }, { z: -1.8, y: 0.0, w: 0.82, t: 1.08, b: 0.6, n: 2.4 }, { z: -2.4, y: 0.24, w: 0.58, t: 0.72, b: 0.5, n: 2.2 },
  { z: -3.0, y: 0.4, w: 0.42, t: 0.47, b: 0.42, n: 2 }, { z: -4.0, y: 0.49, w: 0.32, t: 0.34, b: 0.32, n: 2 }, { z: -5.4, y: 0.57, w: 0.25, t: 0.26, b: 0.25, n: 2 },
  { z: -6.5, y: 0.65, w: 0.19, t: 0.21, b: 0.19, n: 2 }, { z: -6.95, y: 0.7, w: 0.1, t: 0.12, b: 0.1, n: 2 }, { z: -7.02, y: 0.7, w: 0.01, t: 0.01, b: 0.01, n: 2 },
]);
/** engine cowling on the roof */
const COWL = new Hull([
  { z: 0.72, y: 1.02, w: 0.06, t: 0.03, b: 0.1 }, { z: 0.55, y: 1.02, w: 0.36, t: 0.26, b: 0.2, n: 2.6 }, { z: 0.15, y: 1.02, w: 0.55, t: 0.55, b: 0.3, n: 2.8 },
  { z: -0.4, y: 1.0, w: 0.64, t: 0.7, b: 0.4, n: 2.8 }, { z: -1.1, y: 0.95, w: 0.65, t: 0.72, b: 0.5, n: 2.7 }, { z: -1.8, y: 0.86, w: 0.56, t: 0.64, b: 0.5, n: 2.5 },
  { z: -2.5, y: 0.72, w: 0.4, t: 0.46, b: 0.4, n: 2.2 }, { z: -3.2, y: 0.62, w: 0.22, t: 0.28, b: 0.3, n: 2 }, { z: -3.75, y: 0.58, w: 0.05, t: 0.1, b: 0.1, n: 2 },
]);
const A_HULL: Area = { x: 0, y: 0, w: 1, h: 0.66 }, A_COWL: Area = { x: 0, y: 0.665, w: 0.5, h: 0.2 }, A_FIN: Area = { x: 0.51, y: 0.67, w: 0.2, h: 0.19 };
const FIN_BOX: [number, number, number, number] = [-5.55, -7.5, -0.5, 2.35];

type P2 = [number, number];
/** window outlines, left side (z, y); the right side is the mirror image */
const WINDOWS: P2[][] = [
  [[2.27, -0.2], [2.02, 0.31], [1.62, 0.66], [1.13, 0.94], [0.87, 0.94], [0.99, 0.5], [1.13, 0.06], [1.3, -0.24], [1.75, -0.33]], // windscreen half
  [[0.93, 0.06], [0.8, 0.55], [0.66, 0.92], [0.12, 0.96], [0.08, -0.17], [1.0, -0.2]],    // front door
  [[-0.1, -0.12], [-0.1, 0.94], [-0.86, 0.93], [-1.16, 0.62], [-1.26, 0.18], [-1.18, -0.05]], // rear door
  [[2.02, -0.66], [1.62, -0.68], [1.42, -0.55], [1.55, -0.48], [2.02, -0.52]],                          // chin window
];
const DOORS: P2[][] = [[[1.14, -0.72], [1.2, -0.2], [0.76, 1.03], [0.0, 1.06], [0.0, -0.76]], [[-0.02, -0.76], [-0.02, 1.06], [-0.95, 1.03], [-1.36, 0.6], [-1.42, -0.1], [-1.2, -0.7]]];

function paintAtlas(L: Livery) {
  const S = SCHEMES[L];
  return (x: CanvasRenderingContext2D, W: number, H: number) => {
    const pen = new HullPen(x, HULL, A_HULL, W, H), pc = new HullPen(x, COWL, A_COWL, W, H), hh = A_HULL.h * H, u = pen.ppm;
    x.lineJoin = 'round'; x.lineCap = 'round';
    x.fillStyle = S.base; x.fillRect(0, 0, W, H);
    // dark belly with a rising line, then speed stripes that sweep up into the boom
    const band = (y0: number, y1: number, y2: number, y3: number, col: string) => pen.both((s) => {
      const top: P2[] = [], bot: P2[] = [];
      for (let i = 0; i <= 60; i++) {
        const t = i / 60, z = 2.42 - 9.4 * t, e = t * t * (3 - 2 * t), k = Math.min(1, Math.max(0, (t - 0.25) / 0.45)), q = k * k * (3 - 2 * k);
        top.push([z, y0 + (y2 - y0) * q + 0.1 * e]); bot.push([z, y1 + (y3 - y1) * q + 0.1 * e]);
      }
      x.fillStyle = col; x.beginPath(); [...top, ...bot.reverse()].forEach((p, i) => { const [a, b] = pen.xy(p[0], p[1], s); if (i) x.lineTo(a, b); else x.moveTo(a, b); }); x.closePath(); x.fill();
    });
    band(-0.47, -3, 0.33, -3, S.low);
    band(-0.39, -0.48, 0.47, 0.32, S.stripes[0]); band(-0.33, -0.39, 0.56, 0.47, S.stripes[1]); band(-0.29, -0.33, 0.62, 0.56, S.stripes[2]);
    // roof walkway and anti-glare panel on the nose
    const roof = (z0: number, z1: number, wa: number, col: string) => { const [a, b0] = pen.xy(z0, 9, 1), [c] = pen.xy(z1, 9, 1); x.fillStyle = col; x.fillRect(a, b0 - wa * hh, c - a, wa * 2 * hh); };
    roof(0.72, -2.6, 0.05, S.cowl);
    // soft shading: grime under the belly, soot behind the exhausts
    const g = x.createLinearGradient(0, 0, 0, hh); g.addColorStop(0, 'rgba(0,0,0,.4)'); g.addColorStop(0.16, 'rgba(0,0,0,0)'); g.addColorStop(0.84, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.4)');
    x.fillStyle = g; x.fillRect(0, 0, W, hh);
    pen.both((s) => { const [a, b] = pen.xy(-2.3, 0.75, s), so = x.createLinearGradient(a, 0, a + 2.2 * u, 0); so.addColorStop(0, 'rgba(18,14,12,.4)'); so.addColorStop(1, 'rgba(18,14,12,0)'); x.fillStyle = so; x.beginPath(); x.ellipse(a + 1.05 * u, b, 1.15 * u, 0.028 * hh, 0, 0, 7); x.fill(); });
    // panel lines and rivets
    const line = (z: number, y0: number, y1: number, w = 1.6, col = 'rgba(8,10,14,.55)') => pen.both((s) => { x.strokeStyle = col; x.lineWidth = w * (W / 2048); pen.path([[z, y0], [z, y1]], s, false); x.stroke(); });
    for (const z of [-1.62, -2.35, -3.1, -4.2, -5.3, -6.3]) { line(z, -1, 1.3); line(z - 0.012, -1, 1.3, 0.8, 'rgba(255,255,255,.22)'); }
    for (const z of [-1.66, -2.39, -3.14, -4.24, -5.34]) pen.both((s) => { x.fillStyle = 'rgba(8,10,14,.4)'; for (let y = -0.6; y < 1.2; y += 0.09) { const [a, b] = pen.xy(z, y, s); x.fillRect(a, b, 1.6, 1.6); } });
    // doors, handles, hinges, hatches
    pen.both((s) => {
      for (const d of DOORS) { x.strokeStyle = 'rgba(6,8,12,.8)'; x.lineWidth = 2.6 * (W / 2048); pen.path(d, s); x.stroke(); }
      for (const [z, y, w, h, c] of [[0.17, -0.33, 0.17, 0.05, '#0c0e12'], [-0.2, -0.33, 0.17, 0.05, '#0c0e12'], [-1.75, 0.1, 0.32, 0.26, ''], [-2.0, -0.12, 0.13, 0.13, '#c9a227']] as [number, number, number, number, string][]) {
        const q: P2[] = [[z, y - h / 2], [z, y + h / 2], [z - w, y + h / 2], [z - w, y - h / 2]]; pen.path(q, s);
        if (c) { x.fillStyle = c; x.fill(); } x.strokeStyle = 'rgba(6,8,12,.6)'; x.lineWidth = 1.5; x.stroke();
      }
    });
    // windows: black rubber frame, then cut out
    pen.both((s) => { for (const w of WINDOWS) { pen.path(w, s); x.strokeStyle = '#0b0c0f'; x.lineWidth = 0.13 * u; x.stroke(); } });
    x.globalCompositeOperation = 'destination-out';
    pen.both((s) => { for (const w of WINDOWS) { pen.path(w, s); x.fillStyle = '#000'; x.fill(); x.lineWidth = 0.05 * u; x.strokeStyle = '#000'; x.stroke(); } });
    x.globalCompositeOperation = 'source-over';
    x.fillStyle = '#15171b'; x.fillRect(0, 0, pen.xy(2.335, 0, 1)[0], hh); // radome
    // centre post of the windscreen
    { const [a, b] = pen.xy(2.36, 9, 1), [c] = pen.xy(0.8, 9, 1); x.fillStyle = '#0b0c0f'; x.fillRect(a, b - 0.0055 * hh, c - a, 0.011 * hh); }
    // lettering, never mirrored: the left side reads along the canvas, the right side is upside down on it
    const word = (z: number, y: number, size: number, txt: string, col: string, wide = 1) => pen.both((s) => {
      const [a, b] = pen.xy(z, y, s), [, b2] = pen.xy(z, y + 0.1, s), vy = Math.abs(b2 - b) * 10; // pixels per metre round the hull here
      x.save(); x.translate(a, b); if (s < 0) x.rotate(Math.PI); x.scale((u / 100) * wide, vy / 100);
      x.font = `900 ${Math.round(size * 100)}px "Bebas Neue", Impact, "Arial Black", sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = col; x.fillText(txt, 0, 0); x.restore();
    });
    if (L === 'civil') word(-4.45, 0.7, 0.2, S.text, S.ink, 1.5); else word(-0.95, -0.42, 0.24, S.text, L === 'news' ? '#c3141f' : S.ink, 1.1);
    // cowling: base colour, stripes, intake, grilles
    const cw = A_COWL.w * W, cy = A_COWL.y * H, ch = A_COWL.h * H;
    x.fillStyle = S.cowl; x.fillRect(0, cy - 2, cw + 4, ch + 4);
    x.fillStyle = S.stripes[1]; x.fillRect(0, cy + ch * 0.5 - ch * 0.02, cw, ch * 0.04);
    pc.both((s) => {
      pc.path([[0.42, 1.1], [0.4, 1.26], [0.06, 1.42], [0.06, 1.1]], s); x.fillStyle = '#050608'; x.fill(); x.strokeStyle = '#8d939c'; x.lineWidth = 3; x.stroke();
      for (let i = 0; i < 7; i++) { const z = -0.45 - i * 0.12; pc.path([[z, 1.08], [z - 0.02, 1.42], [z - 0.075, 1.42], [z - 0.055, 1.08]], s); x.fillStyle = '#06070a'; x.fill(); }
      for (const z of [-0.3, -1.4, -2.05]) { x.strokeStyle = 'rgba(0,0,0,.6)'; x.lineWidth = 1.6; pc.path([[z, 0.7], [z, 1.7]], s, false); x.stroke(); }
    });
    // fin
    const fx = A_FIN.x * W, fy = A_FIN.y * H, fw = A_FIN.w * W, fh = A_FIN.h * H;
    const gf = x.createLinearGradient(0, fy, 0, fy + fh); gf.addColorStop(0, S.fin[0]); gf.addColorStop(0.75, S.fin[1]); x.fillStyle = gf; x.fillRect(fx - 4, fy - 4, fw + 8, fh + 8);
    x.fillStyle = S.stripes[2]; x.fillRect(fx - 4, fy + fh * 0.13, fw + 8, fh * 0.035);
    if (L === 'civil') { x.fillStyle = '#fff3d6'; x.beginPath(); x.ellipse(fx + fw * 0.56, fy + fh * 0.42, fw * 0.13, fh * 0.09, 0, 0, 7); x.fill(); x.fillStyle = S.fin[0]; for (let i = 0; i < 3; i++) x.fillRect(fx + fw * 0.4, fy + fh * (0.425 + i * 0.027), fw * 0.32, fh * (0.007 + i * 0.004)); }
  };
}
const packAtlas = (L: Livery) => (x: CanvasRenderingContext2D, W: number, H: number) => {
  // roughness varies a little over the skin so reflections are not perfect; the belly and the sooty boom are duller
  const m = Math.round(SCHEMES[L].metal * 255); x.fillStyle = `rgb(255,72,${m})`; x.fillRect(0, 0, W, H);
  let r = 7; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 260; i++) { const k = 60 + rnd() * 60; x.fillStyle = `rgba(${230 + rnd() * 25},${k},${m},.25)`; x.beginPath(); x.ellipse(rnd() * W, rnd() * H, 10 + rnd() * 50, 4 + rnd() * 10, 0, 0, 7); x.fill(); }
  const hh = A_HULL.h * H; x.fillStyle = `rgba(90,150,${m},.6)`; x.fillRect(0, 0, W, hh * 0.1); x.fillRect(0, hh * 0.9, W, hh * 0.1);
};

const PHONE = IS_MOBILE;
interface Shared { body: THREE.BufferGeometry; glass: THREE.BufferGeometry; crew: THREE.BufferGeometry; atlas: Atlas }
const cache = new Map<Livery, Shared>();
let bladeGeo: THREE.BufferGeometry | null = null, tailGeo: THREE.BufferGeometry | null = null, gunGeo: THREE.BufferGeometry | null = null;
let mainDisc: THREE.BufferGeometry | null = null, tailDisc: THREE.BufferGeometry | null = null, discMain: THREE.CanvasTexture | null = null, discTail: THREE.CanvasTexture | null = null, glowTex: THREE.CanvasTexture | null = null;

const hex = (s: string) => new THREE.Color(s).getHex();

function buildBody(L: Livery): THREE.BufferGeometry {
  const S = SCHEMES[L], k = new Kit(PHONE ? 0.6 : 1), dark = 0x14161a, steel = 0x7d848d, low = hex(S.low), base = hex(S.base);
  k.hull(HULL, A_HULL, { along: 64, around: 40, nose: 1.55, shade: (p, n) => (p.y < -0.3 ? 0.78 + 0.22 * Math.max(0, 1 + n.y) : 1) });
  k.hull(HULL, A_HULL, { along: 46, around: 28, nose: 1.55, inset: 0.05, inside: true, tint: 0x3a3c42, keep: (z) => z > -1.42 }); // cabin lining: same windows
  k.hull(COWL, A_COWL, { along: 30, around: 22 });
  // --- cabin
  k.add(new THREE.BoxGeometry(1.7, 0.04, 3.1), 'fabric', 0x24262b, { p: [0, -0.78, 0.1] });
  k.wall(HULL, -1.36, 0.03, 'fabric', 0x565a62);
  for (const [sx, sz] of [[0.46, 0.42], [-0.46, 0.42], [0.5, -0.95], [-0.5, -0.95], [0, -0.95]]) {
    k.add(new THREE.BoxGeometry(0.46, 0.16, 0.5, 1, 1, 1), 'leather', S.seat, { p: [sx, -0.45, sz] });
    k.add(new THREE.BoxGeometry(0.46, 0.72, 0.13), 'leather', S.seat, { p: [sx, -0.05, sz - 0.27], r: [-0.14, 0, 0] });
    k.add(new THREE.BoxGeometry(0.26, 0.18, 0.1), 'leather', S.seat, { p: [sx, 0.4, sz - 0.34], r: [-0.14, 0, 0] });
    k.add(new THREE.BoxGeometry(0.38, 0.25, 0.4), 'plastic', dark, { p: [sx, -0.64, sz] });
  }
  k.add(new THREE.BoxGeometry(1.2, 0.34, 0.3), 'plastic', dark, { p: [0, -0.24, 1.42], r: [-0.35, 0, 0] });
  k.add(new THREE.BoxGeometry(0.34, 0.44, 0.9), 'plastic', dark, { p: [0, -0.55, 0.95] });
  k.add(new THREE.BoxGeometry(1.28, 0.05, 0.4), 'black', 0x0c0d10, { p: [0, -0.06, 1.42] });
  for (const sx of [-0.42, -0.14, 0.14, 0.42]) k.add(new THREE.PlaneGeometry(0.23, 0.17), 'screen', [0x35d6ff, 0x4dffa0, 0xffb347, 0x35d6ff][Math.round((sx + 0.42) / 0.28)], { p: [sx, -0.2, 1.245], r: [-0.35, Math.PI, 0] });
  for (const sx of [0.46, -0.46]) k.tube([[sx, -0.75, 0.95], [sx, -0.5, 1.0], [sx, -0.24, 0.9]], 0.022, 'plastic', dark, 5, 5);
  // --- roof: mast, swash plate, rotor head
  k.add(new THREE.CylinderGeometry(0.16, 0.24, 0.24, k.seg(18)), 'paint', hex(S.cowl), { p: [0, 1.77, -0.4] });
  k.add(new THREE.CylinderGeometry(0.075, 0.085, 0.5, k.seg(12)), 'steel', steel, { p: [0, 2.0, -0.4] });
  k.add(new THREE.CylinderGeometry(0.2, 0.2, 0.05, k.seg(18)), 'steel', 0x5a6068, { p: [0, 1.95, -0.4] });
  k.add(new THREE.CylinderGeometry(0.17, 0.2, 0.04, k.seg(18)), 'steel', 0x9aa0a8, { p: [0, 2.0, -0.4] });
  k.add(new THREE.SphereGeometry(0.13, k.seg(14), 8, 0, 7, 0, 1.6), 'steel', 0x8a9098, { p: [0, 2.27, -0.4], s: [1, 0.75, 1] });
  // --- exhausts
  k.pair(() => new THREE.CylinderGeometry(0.15, 0.17, 0.62, k.seg(16), 1, true).rotateX(-Math.PI / 2), 'steel', 0x8b7868, { p: [0.42, 1.18, -2.12], r: [0.16, -0.42, 0] });
  k.pair(() => new THREE.CylinderGeometry(0.135, 0.135, 0.6, k.seg(16), 1, true).rotateX(-Math.PI / 2).scale(-1, 1, 1), 'soot', 0x1c1714, { p: [0.42, 1.18, -2.12], r: [0.16, -0.42, 0] });
  k.pair(() => new THREE.CircleGeometry(0.14, k.seg(16)).rotateY(Math.PI), 'soot', 0x050404, { p: [0.36, 1.16, -1.98], r: [0.16, -0.42, 0] });
  // --- tail: swept fin, ventral fin, stabiliser with end plates, tail gearbox, tail skid
  k.wing([{ p: [0, 0.6, -5.72], c: 1.3, th: 0.17 }, { p: [0, 1.0, -6.0], c: 1.08, th: 0.15 }, { p: [0, 2.12, -6.62], c: 0.72, th: 0.1 }, { p: [0, 2.24, -6.76], c: 0.5, th: 0.06 }], 'y', A_FIN, 0xffffff, 'paint', { box: FIN_BOX });
  k.wing([{ p: [0, 0.62, -6.1], c: 0.85, th: 0.13 }, { p: [0, -0.18, -6.55], c: 0.52, th: 0.08 }, { p: [0, -0.26, -6.64], c: 0.36, th: 0.05 }], 'y', null, low, 'paint');
  for (const s of [-1, 1]) {
    k.wing([{ p: [s * 0.18, 0.56, -5.02], c: 0.62, th: 0.1 }, { p: [s * 1.2, 0.58, -5.14], c: 0.48, th: 0.07 }], 'x', null, base, 'paint');
    k.wing([{ p: [s * 1.22, 0.16, -5.2], c: 0.4, th: 0.05 }, { p: [s * 1.21, 0.4, -4.98], c: 0.72, th: 0.06 }, { p: [s * 1.25, 1.0, -5.3], c: 0.44, th: 0.045 }], 'y', null, hex(S.stripes[0]), 'paint');
  }
  k.add(new THREE.CylinderGeometry(0.1, 0.13, 0.3, k.seg(12)).rotateZ(Math.PI / 2), 'steel', 0x5a6068, { p: [0.14, 1.5, -6.7] });
  k.add(new THREE.SphereGeometry(0.09, k.seg(10), 7), 'steel', 0x9aa0a8, { p: [0.33, 1.5, -6.7], s: [0.7, 1, 1] });
  k.tube([[0, -0.2, -6.85], [0, -0.36, -7.0], [0, -0.34, -7.25]], 0.025, 'steel', steel, 6, 5);
  // --- skids: bent tubes, fairings on the cross tubes, steps, wear strips
  for (const s of [-1, 1]) {
    k.tube([[s * 1.04, -1.45, -1.8], [s * 1.04, -1.46, -0.6], [s * 1.04, -1.46, 1.0], [s * 1.04, -1.45, 1.75], [s * 1.04, -1.33, 2.12], [s * 1.03, -1.1, 2.33]], 0.062, 'satin', dark, 26, 8);
    k.add(new THREE.BoxGeometry(0.13, 0.03, 2.3), 'steel', steel, { p: [s * 1.04, -1.52, 0] });
    k.tube([[s * 1.12, -1.02, 0.95], [s * 1.18, -1.05, 0.6], [s * 1.18, -1.05, -0.5], [s * 1.12, -1.02, -0.85]], 0.03, 'satin', dark, 12, 6);
    for (const z of [0.82, -0.72]) k.add(new THREE.BoxGeometry(0.16, 0.035, 0.035), 'satin', dark, { p: [s * 1.08, -1.05, z] });
  }
  for (const z of [0.95, -0.85]) k.tube([[-1.04, -1.44, z], [-0.98, -1.12, z], [-0.72, -0.95, z], [0, -0.93, z], [0.72, -0.95, z], [0.98, -1.12, z], [1.04, -1.44, z]], 0.055, 'satin', dark, 26, 8);
  // --- small things: search light, cameras, wire cutter, aerials, pitot, landing light, lamp lenses
  k.add(new THREE.CylinderGeometry(0.05, 0.05, 0.14, 8), 'steel', steel, { p: [0, -1.0, 1.62] });
  k.add(new THREE.SphereGeometry(0.17, k.seg(16), k.seg(12)), 'satin', dark, { p: [0, -1.16, 1.62] });
  k.add(new THREE.CircleGeometry(0.115, k.seg(16)), 'lens', 0xdfe9f5, { p: [0, -1.2, 1.785], r: [0.25, 0, 0] });
  if (L !== 'civil') { k.add(new THREE.SphereGeometry(0.22, k.seg(16), k.seg(12)), 'satin', 0x2a2d33, { p: [0.42, -0.98, 1.25] }); k.add(new THREE.CircleGeometry(0.1, 12), 'glassy', 0x101827, { p: [0.42, -1.0, 1.472] }); }
  k.pair(() => new THREE.CircleGeometry(0.075, k.seg(14)), 'lens', 0xfff4dc, { p: [0.24, -0.72, 2.27], r: [0.55, 0.25, 0] });
  k.add(new THREE.BoxGeometry(0.025, 0.42, 0.14), 'steel', 0x3a3e45, { p: [0, 0.98, 1.05], r: [-0.55, 0, 0] });
  k.add(new THREE.BoxGeometry(0.025, 0.3, 0.12), 'satin', dark, { p: [0, -1.05, 0.2], r: [0.5, 0, 0] });
  k.add(new THREE.BoxGeometry(0.03, 0.26, 0.16), 'paint', base, { p: [0, 0.96, -4.2], r: [0.45, 0, 0] });
  k.add(new THREE.CylinderGeometry(0.01, 0.01, 0.9, 5).rotateX(0.7), 'satin', dark, { p: [0, 1.15, -3.5] });
  k.pair(() => new THREE.CylinderGeometry(0.012, 0.018, 0.34, 6).rotateX(Math.PI / 2), 'chrome', 0xc8ccd2, { p: [0.36, -0.58, 2.42] });
  k.add(new THREE.SphereGeometry(0.045, 8, 6), 'lens', 0xff2a1e, { p: [1.24, 0.62, -5.05], s: [1, 0.8, 1.8] });
  k.add(new THREE.SphereGeometry(0.045, 8, 6), 'lens', 0x22ff66, { p: [-1.24, 0.62, -5.05], s: [1, 0.8, 1.8] });
  k.add(new THREE.SphereGeometry(0.05, 8, 6), 'lens', 0xffffff, { p: [0, 2.27, -7.0] });
  k.add(new THREE.SphereGeometry(0.075, 10, 6), 'lens', 0xff3020, { p: [0, -0.96, -1.0], s: [1, 0.8, 1] });
  return k.build(`heli-${L}-body`);
}

/** two people in the front seats: helmet with visor, shoulders, arms on the controls */
function buildCrew(L: Livery) {
  const S = SCHEMES[L], k = new Kit(PHONE ? 0.6 : 1);
  for (const s of [-1, 1]) {
    const x = s * 0.46;
    k.add(new THREE.CapsuleGeometry(0.17, 0.3, 4, k.seg(12)), 'fabric', S.suit, { p: [x, -0.02, 0.33], r: [-0.08, 0, 0], s: [1.15, 1, 0.75] });
    k.add(new THREE.SphereGeometry(0.15, k.seg(16), k.seg(12)), 'paint', S.helmet, { p: [x, 0.47, 0.38], s: [0.95, 1.02, 1.08] });
    k.add(new THREE.SphereGeometry(0.152, k.seg(14), 6, Math.PI * 1.15, Math.PI * 0.7, 1.2, 0.75).rotateY(Math.PI), 'glassy', 0x0b0e14, { p: [x, 0.47, 0.39], s: [0.96, 1.02, 1.09] });
    k.add(new THREE.SphereGeometry(0.085, 10, 8), 'skin', s > 0 ? 0xc98d68 : 0x7a4f35, { p: [x, 0.37, 0.45] });
    for (const a of [-1, 1]) k.tube([[x + a * 0.2, 0.16, 0.34], [x + a * 0.25, -0.12, 0.45], [x + a * 0.08, -0.24, 0.82]], 0.055, 'fabric', S.suit, 7, 6);
    for (const a of [-1, 1]) k.tube([[x + a * 0.1, -0.34, 0.4], [x + a * 0.13, -0.3, 0.82], [x + a * 0.12, -0.7, 1.12]], 0.08, 'fabric', S.suit, 7, 6);
  }
  return k.build(`heli-${L}-crew`);
}

function sharedOf(L: Livery): Shared {
  let s = cache.get(L);
  if (!s) {
    const W = PHONE ? 1024 : 2048, g = new Kit(PHONE ? 0.6 : 1);
    g.hull(HULL, null, { along: 64, around: 40, nose: 1.55, inset: 0.018, sw: 'glassy', tint: 0xffffff, keep: (z, y) => z > -1.35 && y > -0.78 && y < 1.08 });
    s = { body: buildBody(L), glass: g.build(`heli-${L}-glass`), crew: buildCrew(L), atlas: makeAtlas(`heli-${L}`, W, W / 2, paintAtlas(L), packAtlas(L)) };
    cache.set(L, s);
  }
  return s;
}

const RB = 5.4, BLADES = 4;
function rotorParts() {
  if (bladeGeo) return;
  const k = new Kit(1);
  for (let i = 0; i < BLADES; i++) {
    const g = new Kit(0.7), cone = (r: number) => 0.012 * r * r * 0.35 + 0.02;
    g.wing([{ p: [0.75, 0.02, 0.1], c: 0.16, th: 0.09 }, { p: [1.15, cone(1.15), 0.15], c: 0.3, th: 0.06 }, { p: [4.75, cone(4.75), 0.15], c: 0.3, th: 0.04 }, { p: [4.76, cone(4.76), 0.15], c: 0.3, th: 0.04 }, { p: [5.1, cone(5.1), 0.13], c: 0.28, th: 0.035 }, { p: [RB, cone(RB), 0.02], c: 0.16, th: 0.02 }],
      'x', null, 0x1b1d21, 'satin', { tintAt: (q) => (q >= 3 ? 0xf0b429 : null) });
    const b = g.build('b').rotateY((i * Math.PI) / 2);
    k.add(b, 'satin', 0xffffff);
    k.add(new THREE.BoxGeometry(0.72, 0.09, 0.13), 'steel', 0x6a7078, { p: [Math.cos((i * Math.PI) / 2) * 0.46, 0, -Math.sin((i * Math.PI) / 2) * 0.46], r: [0, (i * Math.PI) / 2, 0] });
    const a = (i * Math.PI) / 2 + 0.3; k.add(new THREE.CylinderGeometry(0.018, 0.018, 0.26, 5), 'steel', 0xb5bac0, { p: [Math.cos(a) * 0.22, -0.13, -Math.sin(a) * 0.22] });
  }
  k.add(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 16), 'steel', 0x5a6068);
  bladeGeo = k.build('heli-blades');
  // Kit.add tints a whole part, so the painted tips go on afterwards
  const p = bladeGeo.attributes.position, c = bladeGeo.attributes.color;
  for (let i = 0; i < p.count; i++) { const r = Math.hypot(p.getX(i), p.getZ(i)); if (r > 0.72 && p.getY(i) > -0.02) { if (r > 4.755) c.setXYZ(i, 0.85, 0.42, 0.02); else c.setXYZ(i, 0.012, 0.013, 0.016); } }
  const t = new Kit(0.7);
  for (let i = 0; i < 2; i++) t.add(new THREE.BoxGeometry(0.03, 1.8, 0.15), 'satin', 0x1b1d21, { r: [(i * Math.PI) / 2, 0, 0] }).add(new THREE.BoxGeometry(0.034, 0.16, 0.152), 'satin', 0xf0b429, { p: [0, i ? 0 : 0.82, i ? 0.82 : 0], r: [(i * Math.PI) / 2, 0, 0] }).add(new THREE.BoxGeometry(0.034, 0.16, 0.152), 'satin', 0xf0b429, { p: [0, i ? 0 : -0.82, i ? -0.82 : 0], r: [(i * Math.PI) / 2, 0, 0] });
  tailGeo = t.build('heli-tail-blades');
  const gk = new Kit(0.7);
  gk.add(new THREE.CylinderGeometry(0.03, 0.03, 1.1, 8).rotateX(Math.PI / 2), 'steel', 0x2a2d33, { p: [0, 0, 0.55] }).add(new THREE.BoxGeometry(0.12, 0.17, 0.46), 'satin', 0x1b1d21, { p: [0, 0, 0.05] })
    .add(new THREE.CylinderGeometry(0.045, 0.045, 0.34, 8).rotateX(Math.PI / 2), 'steel', 0x3a3e45, { p: [0, 0, 0.42] }).add(new THREE.BoxGeometry(0.16, 0.14, 0.2), 'satin', 0x4a4d38, { p: [0.12, -0.05, 0.05] }).add(new THREE.BoxGeometry(0.05, 0.42, 0.05), 'steel', 0x3a3e45, { p: [0, -0.26, 0] });
  gunGeo = gk.build('heli-gun');
  const disc = (S: number, n: number, name: string) => {
    const c2 = document.createElement('canvas'); c2.width = c2.height = S; const x = c2.getContext('2d')!, im = x.createImageData(S, S), R = S / 2;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const dx = (i + 0.5 - R) / R, dy = (j + 0.5 - R) / R, r = Math.hypot(dx, dy), o = (j * S + i) * 4;
      let a = Math.atan2(dy, dx) / (Math.PI * 2) * n; a -= Math.floor(a); // 0..1 between two blades: dense at the blade, fading behind it
      const ghost = Math.exp(-a * 5.5) * Math.min(1, a / 0.045) * 0.62, edge = Math.min(1, Math.max(0, (0.985 - r) / 0.02)), root = Math.min(1, Math.max(0, (r - 0.1) / 0.12));
      const tip = r > 0.9 && r < 0.985 ? 1 : 0, al = (0.13 + 0.05 * r + ghost * (1 - 0.35 * r)) * edge * root;
      im.data[o] = tip ? 214 : 26; im.data[o + 1] = tip ? 158 : 29; im.data[o + 2] = tip ? 58 : 35; im.data[o + 3] = Math.min(255, al * (tip ? 0.7 : 1) * 255);
    }
    x.putImageData(im, 0, 0); const t2 = new THREE.CanvasTexture(c2); t2.colorSpace = THREE.SRGBColorSpace; t2.anisotropy = 8; t2.name = name; return t2;
  };
  discMain = disc(PHONE ? 256 : 512, BLADES, 'heli-disc-main'); discTail = disc(128, 4, 'heli-disc-tail');
  mainDisc = new THREE.CircleGeometry(RB + 0.05, 48).rotateX(-Math.PI / 2); mainDisc.name = 'heli-disc';
  // the disc cones up a little with the blades
  const q = mainDisc.attributes.position; for (let i = 0; i < q.count; i++) { const r = Math.hypot(q.getX(i), q.getZ(i)); q.setY(i, 0.0042 * r * r + 0.02); }
  tailDisc = new THREE.CircleGeometry(0.92, 24).rotateY(Math.PI / 2); tailDisc.name = 'heli-tail-disc';
  const gc = document.createElement('canvas'); gc.width = gc.height = 64; const gx = gc.getContext('2d')!, gg = gx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gg.addColorStop(0, 'rgba(255,255,255,1)'); gg.addColorStop(0.07, 'rgba(255,255,255,.95)'); gg.addColorStop(0.16, 'rgba(255,255,255,.3)'); gg.addColorStop(0.45, 'rgba(255,255,255,.07)'); gg.addColorStop(1, 'rgba(255,255,255,0)');
  gx.fillStyle = gg; gx.fillRect(0, 0, 64, 64); glowTex = new THREE.CanvasTexture(gc); glowTex.name = 'heli-glow';
}

/** a light: `visible` writes the point's colour (black = off), so all five share one Points draw */
class Lamp {
  private v = true;
  constructor(private col: THREE.BufferAttribute, private i: number, private rgb: [number, number, number]) { this.put(); }
  get visible() { return this.v; }
  set visible(v: boolean) { if (v !== this.v) { this.v = v; this.put(); } }
  private put() { const k = this.v ? 1 : 0; this.col.setXYZ(this.i, this.rgb[0] * k, this.rgb[1] * k, this.rgb[2] * k); this.col.needsUpdate = true; }
}
interface Extra { crew: THREE.Mesh; bladeMesh: THREE.Mesh; tailMesh: THREE.Mesh; glowMat: THREE.PointsMaterial; wrecked: boolean; civil: boolean }

export function buildHeroHeli(L: Livery): HeliModel {
  rotorParts();
  const nm = 'heli-' + L, sh = sharedOf(L), g = new THREE.Group(); g.name = nm;
  const mk = (p: THREE.MeshPhysicalMaterialParameters, name: string) => {
    const base: THREE.MeshStandardMaterialParameters = { vertexColors: true, map: sh.atlas.map, roughnessMap: sh.atlas.packed, metalnessMap: sh.atlas.packed, roughness: 1, metalness: 1, emissive: 0xffffff, emissiveMap: sh.atlas.glow, emissiveIntensity: 0.0, ...p };
    const m = PHONE ? new THREE.MeshStandardMaterial(base) : new THREE.MeshPhysicalMaterial({ ...base, clearcoat: 1, clearcoatMap: sh.atlas.packed, clearcoatRoughness: 0.08 } as THREE.MeshPhysicalMaterialParameters);
    m.name = `${nm}-${name}`; return m;
  };
  const bodyMat = mk({ alphaTest: 0.5, envMapIntensity: 1.15 }, 'body-mat');
  const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, name: string, parent: THREE.Object3D = g) => { const o = new THREE.Mesh(geo, m); o.name = `${nm}-${name}`; parent.add(o); return o; };
  const body = mesh(sh.body, bodyMat, 'body'); body.castShadow = true; body.receiveShadow = true;
  const crew = mesh(sh.crew, bodyMat, 'crew'); crew.visible = false;
  // glass: dark tint that lets the cabin show, strong reflections
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x16262f, roughness: 0.05, metalness: 0.35, transparent: true, opacity: 0.46, envMapIntensity: 2.6, depthWrite: false }); glassMat.name = nm + '-glass-mat';
  const glass = mesh(sh.glass, glassMat, 'glass'); glass.renderOrder = 1;
  const rotor = new THREE.Group(); rotor.name = nm + '-rotor'; rotor.position.set(0, 2.2, -0.4); g.add(rotor);
  const bladeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.2, transparent: true }); bladeMat.name = nm + '-blade-mat';
  const blades = mesh(bladeGeo!, bladeMat, 'blades', rotor); blades.castShadow = true; blades.frustumCulled = false;
  const tail = new THREE.Group(); tail.name = nm + '-tail-rotor'; tail.position.set(0.36, 1.5, -6.7); g.add(tail);
  const tailMesh = mesh(tailGeo!, bladeMat, 'tail-blades', tail);
  const dm = (map: THREE.Texture, n: string) => { const m = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }); m.name = `${nm}-${n}-mat`; return m; };
  const mMat = dm(discMain!, 'disc'), tMat = dm(discTail!, 'tail-disc');
  const md = mesh(mainDisc!, mMat, 'disc'); md.position.copy(rotor.position); md.renderOrder = 3; md.frustumCulled = false; md.visible = false;
  const td = mesh(tailDisc!, tMat, 'tail-disc'); td.position.copy(tail.position); td.renderOrder = 3; td.visible = false;
  const gun = new THREE.Group(); gun.name = nm + '-gun'; gun.position.set(-1.16, -0.05, 0.55); gun.rotation.y = -0.7; g.add(gun);
  mesh(gunGeo!, bodyMat, 'gun-mesh', gun);
  const defs: { p: [number, number, number]; c: [number, number, number] }[] = [
    { p: [1.28, 0.62, -5.05], c: [2.6, 0.12, 0.08] }, { p: [-1.28, 0.62, -5.05], c: [0.08, 2.2, 0.4] }, { p: [0, 2.29, -7.02], c: [5, 5, 5.4] }, { p: [0, -1.02, -1.0], c: [4, 0.2, 0.12] }, { p: [0, -1.2, 1.84], c: [3, 3.2, 3.6] },
  ];
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(defs.flatMap((d) => d.p), 3));
  const col = new THREE.Float32BufferAttribute(new Array(15).fill(0), 3); pg.setAttribute('color', col);
  const glowMat = new THREE.PointsMaterial({ map: glowTex, size: 0.95, sizeAttenuation: true, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, fog: false }); glowMat.name = nm + '-glow-mat';
  const pts = new THREE.Points(pg, glowMat); pts.name = nm + '-glows'; pts.frustumCulled = false; g.add(pts);
  const [port, star, strobe, beacon, lamp] = defs.map((d, i) => new Lamp(col, i, d.c)) as unknown as THREE.Sprite[];
  g.userData.heroHeli = { crew, bladeMesh: blades, tailMesh, glowMat, wrecked: false, civil: L !== 'police' } satisfies Extra;
  return {
    group: g, rotor, tail, discMain: md, discTail: td, bladeMat, glows: { port, star, strobe, beacon, lamp }, cores: [], mats: [bodyMat as THREE.MeshStandardMaterial, glassMat], gun,
    lampPos: new THREE.Vector3(0, -1.2, 1.7), muzzlePos: new THREE.Vector3(0, 0, 1.15).applyEuler(gun.rotation).add(gun.position), enginePos: new THREE.Vector3(0, 1.4, -1.0),
    dispose() { pg.dispose(); for (const m of [bodyMat, glassMat, bladeMat, mMat, tMat, glowMat]) m.dispose(); }, // geometry and textures are shared by every copy: kept
  };
}

const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** true when the model is a hero heli (the old animate / char code then stays out of it) */
export function animateHeroHeli(m: HeliModel, spin: number, t: number, dt: number): boolean {
  const e = m.group.userData.heroHeli as Extra | undefined; if (!e) return false;
  if (e.wrecked) return true;
  const fade = sm(0.35, 0.85, spin), night = globalUniforms.uNight.value;
  m.rotor.rotation.y -= spin * dt * 42; m.tail.rotation.x += spin * dt * 120;
  // the blade ghosts turn slowly against the rotor, as a camera sees them
  m.discMain.rotation.y += fade * dt * 2.7; m.discTail.rotation.x -= fade * dt * 5;
  (m.discMain.material as THREE.MeshBasicMaterial).opacity = fade; (m.discTail.material as THREE.MeshBasicMaterial).opacity = fade;
  m.discMain.visible = m.discTail.visible = fade > 0.01;
  m.bladeMat.opacity = 1 - fade; e.bladeMesh.visible = e.tailMesh.visible = fade < 0.97;
  e.crew.visible = spin > 0.2;
  (m.mats[0] as THREE.MeshStandardMaterial).emissiveIntensity = (spin > 0.02 ? 0.5 : 0.12) + night * 0.9;
  e.glowMat.color.setScalar(0.3 + 0.7 * night);
  const ph = t % 1.3;
  m.glows.strobe.visible = spin > 0.02 && (ph < 0.07 || (ph > 0.2 && ph < 0.27));
  if (e.civil) m.glows.lamp.visible = spin > 0.02 && night > 0.3;
  m.glows.beacon.visible = spin > 0.02 && Math.sin(t * 5) > 0.2;
  return true;
}
export function charHeroHeli(m: HeliModel): boolean {
  const e = m.group.userData.heroHeli as Extra | undefined; if (!e) return false;
  e.wrecked = true; e.crew.visible = false; e.bladeMesh.visible = e.tailMesh.visible = true;
  m.discMain.visible = m.discTail.visible = false; m.bladeMat.opacity = 1; m.rotor.rotation.z = 0.25;
  const b = m.mats[0], gl = m.mats[1]; b.color.multiplyScalar(0.09); b.emissive.setRGB(0.02, 0.008, 0); b.envMapIntensity = 0.25; gl.color.setHex(0x050505); gl.opacity = 0.7; gl.envMapIntensity = 0.4;
  for (const s of Object.values(m.glows)) s.visible = false;
  return true;
}
