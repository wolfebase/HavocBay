import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { IS_MOBILE } from '../core/Tier';
import { Hull, Kit, makeAtlas, type Atlas } from './ModelKit';
import type { BikeSpec } from './Bike';

/**
 * HeroBikes - close-up bodywork for the two motorbikes in BikeModelNew.ts (which keeps the far levels, fork pivot, wheels and lamp wiring): lofted fairing,
 * tank, stepped seat and tail, radiator, twin-spar frame, radial brakes, real alloy / wire wheels, cooling fins and curved exhausts.
 * Same size, seat, axles and grips. Geometry is built once per bike kind and shared; draws: body 3, fork 2, wheel 1 each. `?herobikes=0` = the old look.
 */
export const HERO_BIKES = (() => { try { return new URLSearchParams(location.search).get('herobikes') !== '0'; } catch { return true; } })();
type V3 = [number, number, number];
const DARK = 0x14161a, ALU = 0x9a9ea5, CHROME = 0xdfe4e8, HP = Math.PI / 2;

class Set3 {
  p: Kit; b: Kit; h: Kit; t: Kit; g: Kit;
  constructor(d: number) { this.p = new Kit(d); this.b = new Kit(d); this.h = new Kit(d); this.t = new Kit(d); this.g = new Kit(d); }
  loft(k: Kit, secs: ConstructorParameters<typeof Hull>[0], tint: number, sw: 'paint' | 'leather' | 'satin' | 'steel' | 'chrome' = 'paint', along = 26, around = 20, keep?: (z: number, y: number) => boolean) { const e = secs[0], f = secs[secs.length - 1], cap = (q: typeof e, d: number) => (q.w > 0.04 ? [{ ...q, z: q.z + d, w: q.w * 0.6, t: q.t * 0.6, b: q.b * 0.6 }, { ...q, z: q.z + d * 1.35, w: 0.003, t: 0.003, b: 0.003 }] : []); secs = [...cap(e, 0.014).reverse(), ...secs, ...cap(f, -0.014)]; k.hull(new Hull(secs), null, { along, around, tint, sw, keep }); return this; }
  /** baked = everything but paint and glass; aLamp 1 = tail, 2 = head (see BikeModelNew.makeBaked) */
  done() {
    const lamp = (k: Kit, v: number) => { if (!k.triangles) return null; const g = k.build('b'); g.setAttribute('aLamp', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(v), 1)); return g; };
    const L = [lamp(this.b, 0), lamp(this.t, 1), lamp(this.h, 2)].filter((g): g is THREE.BufferGeometry => !!g), baked = mergeGeometries(L)!; baked.computeBoundingSphere();
    return { baked, paint: this.p.triangles ? this.p.build('bike-paint') : null, glass: this.g.triangles ? this.g.build('bike-glass') : null };
  }
}
type Built = ReturnType<Set3['done']>;

function wheel(s: BikeSpec, chop: boolean, d: number) {
  const o = new Set3(d), k = o.b, r = s.r, t = Math.min(s.fat * 0.5, r * 0.36), ri = r - t * 1.35, n = k.seg(34, 18), lathe = (pts: [number, number][], sw: 'rubber' | 'steel' | 'chrome' | 'satin', c: number) => k.add(new THREE.LatheGeometry(pts.map(([rad, x]) => new THREE.Vector2(rad, x)), n).rotateZ(-HP), sw, c);
  const tyre: [number, number][] = []; for (let i = 0; i <= 12; i++) { const a = Math.PI * (i / 12); tyre.push([ri + (r - ri) * Math.sin(a) ** 0.75, -Math.cos(a) * t]); } lathe(tyre, 'rubber', 0x0d0d0e);
  const rim = chop ? CHROME : 0x2a2d32, sw = chop ? 'chrome' : 'satin';
  lathe([[ri + 0.004, -t * 0.92], [ri + 0.012, -t * 0.98], [ri - 0.006, -t * 0.8], [ri - 0.028, -t * 0.3], [ri - 0.028, t * 0.3], [ri - 0.006, t * 0.8], [ri + 0.012, t * 0.98], [ri + 0.004, t * 0.92]], sw, rim);
  k.add(new THREE.CylinderGeometry(chop ? 0.045 : 0.05, chop ? 0.045 : 0.05, s.fat * 0.95, 14).rotateZ(HP), 'steel', ALU);
  if (chop) for (let i = 0; i < k.seg(28, 14); i++) { const a = (i / k.seg(28, 14)) * Math.PI * 2, b = a + (i % 2 ? 0.32 : -0.32), x = (i % 4 < 2 ? 1 : -1) * 0.045; k.tube([[x, Math.cos(a) * 0.045, Math.sin(a) * 0.045], [0, Math.cos(b) * (ri - 0.02), Math.sin(b) * (ri - 0.02)]], 0.0042, 'chrome', CHROME, 1, 4); }
  else for (let i = 0; i < 5; i++) for (const q of [-1, 1]) { const g = new THREE.BoxGeometry(0.05, ri - 0.06, 0.028), p = g.attributes.position; for (let j = 0; j < p.count; j++) if (p.getY(j) < 0) p.setXYZ(j, p.getX(j) * 1.4, p.getY(j), p.getZ(j) * 1.4); g.computeVertexNormals(); const a = (i / 5) * Math.PI * 2 + q * 0.16; k.add(g.translate(0, (ri + 0.02) / 2, 0), 'satin', rim, { r: [a, 0, 0] }); }
  for (const x of chop ? [t * 0.72] : [-t * 0.8, t * 0.8]) { k.add(new THREE.RingGeometry(ri * 0.46, ri * 0.7, n).rotateY(HP), 'steel', 0xb8bcc2, { p: [x, 0, 0] }); k.add(new THREE.CylinderGeometry(ri * 0.47, ri * 0.4, 0.008, 10).rotateZ(HP), 'satin', chop ? 0x8b8f96 : 0xb88a3a, { p: [x, 0, 0] }); }
  return o.done();
}

function sport(s: BikeSpec, d: number) {
  const o = new Set3(d), { p, b } = o, W = 0xffffff, ax = -0.11;
  // nose cowl over the front wheel, side fairings, belly
  o.loft(p, [{ z: 0.73, y: 0.375, w: 0.02, t: 0.02, b: 0.02 }, { z: 0.69, y: 0.39, w: 0.085, t: 0.05, b: 0.05 }, { z: 0.6, y: 0.41, w: 0.145, t: 0.1, b: 0.085, n: 2.3 }, { z: 0.48, y: 0.42, w: 0.165, t: 0.15, b: 0.13, n: 2.5 }, { z: 0.36, y: 0.41, w: 0.16, t: 0.13, b: 0.16, n: 2.6 }, { z: 0.28, y: 0.4, w: 0.13, t: 0.08, b: 0.14, n: 2.4 }], W);
  for (const x of [-1, 1]) { // side panels: a curved sheet with a vent cut out below the tank
    const rows: V3[][] = [[[0.15, 0.4, 0.55], [0.165, 0.4, 0.4], [0.16, 0.38, 0.22], [0.145, 0.33, 0.04]], [[0.16, 0.28, 0.5], [0.185, 0.26, 0.36], [0.185, 0.22, 0.2], [0.165, 0.18, 0.06]], [[0.155, 0.12, 0.38], [0.18, 0.08, 0.28], [0.182, 0.03, 0.12], [0.17, 0.0, -0.06]], [[0.12, -0.05, 0.32], [0.14, -0.11, 0.22], [0.14, -0.15, 0.02], [0.125, -0.15, -0.22]], [[0.02, -0.1, 0.3], [0.02, -0.18, 0.2], [0.02, -0.215, 0.0], [0.02, -0.2, -0.24]]];
    const curves = rows.map((r) => new THREE.CatmullRomCurve3(r.map((v) => new THREE.Vector3(...v)))), N = p.seg(10, 5), M = p.seg(14, 7), P: number[] = [], I: number[] = [];
    for (let j = 0; j <= M; j++) { for (let i = 0; i <= N; i++) { const c = new THREE.CatmullRomCurve3(curves.map((q) => q.getPoint(i / N))).getPoint(j / M); P.push(c.x * x, c.y, c.z); } }
    for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, c = a + N + 1; if (x > 0) I.push(a, c, a + 1, a + 1, c, c + 1); else I.push(a, a + 1, c, a + 1, c + 1, c); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); const nn = g.attributes.normal; if (nn.getX((M >> 1) * (N + 1)) * x < 0) { for (let i = 0; i < nn.count; i++) nn.setXYZ(i, -nn.getX(i), -nn.getY(i), -nn.getZ(i)); const ix = g.index!; for (let i = 0; i < ix.count; i += 3) { const t = ix.getX(i + 1); ix.setX(i + 1, ix.getX(i + 2)); ix.setX(i + 2, t); } } p.add(g, 'paint', W);
    for (let i = 0; i < 3; i++) b.add(new THREE.BoxGeometry(0.012, 0.016, 0.16 - i * 0.025), 'black', 0x08090a, { p: [x * 0.184, 0.2 - i * 0.045, 0.2 - i * 0.012], r: [0.35, x * 0.06, 0] });
  }
  // tank with knee cut-outs, seat, tail
  o.loft(p, [{ z: 0.38, y: 0.42, w: 0.07, t: 0.06, b: 0.06 }, { z: 0.3, y: 0.44, w: 0.14, t: 0.1, b: 0.1, n: 2.5 }, { z: 0.16, y: 0.43, w: 0.158, t: 0.13, b: 0.12, n: 2.6 }, { z: 0.02, y: 0.4, w: 0.12, t: 0.12, b: 0.1, n: 2.4 }, { z: -0.08, y: 0.36, w: 0.085, t: 0.06, b: 0.07 }, { z: -0.12, y: 0.35, w: 0.03, t: 0.02, b: 0.03 }], W);
  b.add(new THREE.CylinderGeometry(0.035, 0.038, 0.012, 16), 'steel', ALU, { p: [0, 0.566, 0.2], r: [0.05, 0, 0] });
  o.loft(b, [{ z: -0.04, y: 0.345, w: 0.05, t: 0.03, b: 0.03 }, { z: -0.12, y: 0.345, w: 0.095, t: 0.028, b: 0.04, n: 2.8 }, { z: -0.28, y: 0.342, w: 0.13, t: 0.032, b: 0.04, n: 3 }, { z: -0.42, y: 0.36, w: 0.12, t: 0.04, b: 0.04, n: 3 }, { z: -0.47, y: 0.38, w: 0.09, t: 0.03, b: 0.04 }], 0x1a1a1c, 'leather', 16, 18);
  o.loft(p, [{ z: -0.2, y: 0.3, w: 0.06, t: 0.03, b: 0.03 }, { z: -0.35, y: 0.32, w: 0.125, t: 0.045, b: 0.05, n: 2.8 }, { z: -0.5, y: 0.37, w: 0.125, t: 0.06, b: 0.06, n: 2.6 }, { z: -0.7, y: 0.425, w: 0.095, t: 0.05, b: 0.05, n: 2.5 }, { z: -0.88, y: 0.46, w: 0.06, t: 0.028, b: 0.03 }, { z: -0.95, y: 0.47, w: 0.03, t: 0.01, b: 0.012 }], W);
  o.loft(b, [{ z: -0.5, y: 0.44, w: 0.05, t: 0.015, b: 0.02 }, { z: -0.6, y: 0.462, w: 0.085, t: 0.03, b: 0.03, n: 2.8 }, { z: -0.76, y: 0.488, w: 0.06, t: 0.022, b: 0.03 }, { z: -0.82, y: 0.49, w: 0.03, t: 0.01, b: 0.02 }], 0x1a1a1c, 'leather', 12, 14); // pillion pad
  o.t.add(new THREE.BoxGeometry(0.085, 0.022, 0.05), 'lens', 0x5a0a08, { p: [0, 0.455, -0.915], r: [0.2, 0, 0] }); b.add(new THREE.BoxGeometry(0.13, 0.12, 0.008), 'plastic', DARK, { p: [0, 0.31, -0.93], r: [0.45, 0, 0] }); b.tube([[0, 0.41, -0.84], [0, 0.35, -0.92]], 0.014, 'plastic', DARK, 3, 6);
  // twin lamps, screen, air intake, dash
  for (const x of [-1, 1]) { b.add(new THREE.SphereGeometry(1, 14, 8), 'black', 0x050506, { p: [x * 0.073, 0.4, 0.655], r: [0, x * 0.55, -x * 0.28], s: [0.07, 0.036, 0.034] }); o.h.add(new THREE.SphereGeometry(1, 12, 8), 'lens', 0xf2f6ff, { p: [x * 0.074, 0.401, 0.667], r: [0, x * 0.55, -x * 0.28], s: [0.056, 0.024, 0.03] }); b.add(new THREE.BoxGeometry(0.05, 0.018, 0.022), 'lens', 0xff8a1e, { p: [x * 0.17, 0.37, -0.62], r: [0, 0, x * 0.1] }); b.tube([[x * 0.11, 0.37, -0.62], [x * 0.15, 0.37, -0.62]], 0.008, 'plastic', DARK, 2, 5); }
  b.add(new THREE.BoxGeometry(0.07, 0.026, 0.03), 'black', 0x040405, { p: [0, 0.362, 0.712] });
  { const N = 10, M = 6, P: number[] = [], I: number[] = []; for (let j = 0; j <= M; j++) for (let i = 0; i <= N; i++) { const u = (i / N) * 2 - 1, q = j / M; P.push(u * (0.125 - q * 0.035), 0.5 + q * 0.145 - u * u * (0.05 + 0.03 * q), 0.57 - q * 0.2 - u * u * 0.07 + 0.04 * Math.sin(q * Math.PI)); } for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, c = a + N + 1; I.push(a, a + 1, c, a + 1, c + 1, c); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); o.g.add(g, 'glassy', W); }
  // frame, engine, radiator, headers, silencer, swing arm, pegs
  for (const x of [-1, 1]) { b.tube([[x * 0.06, 0.42, 0.42], [x * 0.125, 0.33, 0.2], [x * 0.125, 0.2, -0.05], [x * 0.105, 0.02, -0.26]], 0.03, 'steel', 0x6d7178, 14, 8); b.tube([[x * 0.1, 0.0, -0.26], [x * 0.105, 0.0, -0.42], [x * 0.1, ax, -s.zr]], 0.026, 'steel', 0x7a7e85, 8, 8); b.add(new THREE.CylinderGeometry(0.022, 0.022, 0.012, 10).rotateZ(HP), 'steel', CHROME, { p: [x * 0.128, ax, -s.zr] });
    b.tube([[x * 0.11, 0.08, -0.26], [x * 0.17, 0.05, -0.3]], 0.011, 'steel', ALU, 2, 6); b.add(new THREE.CylinderGeometry(0.014, 0.014, 0.08, 8).rotateZ(HP), 'rubber', DARK, { p: [x * 0.2, 0.05, -0.3] }); b.add(new THREE.CylinderGeometry(0.085, 0.09, 0.05, 18).rotateZ(HP), 'steel', 0x44484e, { p: [x * 0.13, -0.05, -0.08] }); b.add(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 14).rotateZ(HP), 'steel', 0x8a6a34, { p: [x * 0.13, -0.05, -0.08] }); }
  b.add(new THREE.BoxGeometry(0.22, 0.26, 0.34, 1, 1, 1), 'satin', 0x34373c, { p: [0, -0.02, 0.0] }); b.add(new THREE.BoxGeometry(0.21, 0.2, 0.18), 'steel', 0x5a5e64, { p: [0, 0.18, 0.12], r: [-0.4, 0, 0] }); b.add(new THREE.BoxGeometry(0.25, 0.24, 0.03), 'black', 0x0a0b0c, { p: [0, 0.14, 0.33], r: [-0.2, 0, 0] });
  b.add(new THREE.TorusGeometry(0.075, 0.008, 6, 18).rotateY(HP), 'steel', 0xb08a3c, { p: [0.09, ax, -s.zr] }); for (const y of [0.075, -0.075]) b.tube([[0.09, ax + y, -s.zr], [0.09, -0.03 + y * 0.5, -0.28]], 0.007, 'steel', 0xb08a3c, 2, 5); // chain
  b.add(new THREE.CylinderGeometry(0.035, 0.035, 0.2, 12), 'paint', 0xe8b21e, { p: [0, 0.16, -0.36], r: [0.45, 0, 0] });
  b.tube([[-0.06, -0.17, 0.2], [-0.1, -0.2, -0.05], [-0.13, -0.14, -0.28], [-0.17, 0.0, -0.42]], 0.028, 'steel', 0x9a8a78, 14, 9); b.tube([[-0.17, 0.0, -0.42], [-0.185, 0.05, -0.52], [-0.195, 0.13, -0.74]], 0.05, 'satin', 0x22252a, 8, 14); b.tube([[-0.195, 0.128, -0.735], [-0.198, 0.142, -0.775]], 0.053, 'chrome', CHROME, 2, 14); b.add(new THREE.CircleGeometry(0.036, 14).rotateY(Math.PI), 'black', 0x030303, { p: [-0.198, 0.143, -0.779], r: [0.35, 0, 0] });
  b.add(new THREE.TorusGeometry(s.r + 0.022, 0.02, 6, b.seg(18), 1.7).rotateZ(1.0), 'plastic', DARK, { p: [0, ax, -s.zr], r: [0, HP, 0], s: [1, 1, 3] });
  return o.done();
}
function chopper(s: BikeSpec, d: number) {
  const o = new Set3(d), { p, b } = o, W = 0xffffff, ax = -0.11;
  o.loft(p, [{ z: 0.44, y: 0.42, w: 0.03, t: 0.03, b: 0.03 }, { z: 0.36, y: 0.41, w: 0.1, t: 0.07, b: 0.07 }, { z: 0.22, y: 0.38, w: 0.152, t: 0.1, b: 0.09, n: 2.2 }, { z: 0.06, y: 0.35, w: 0.12, t: 0.085, b: 0.08 }, { z: -0.08, y: 0.32, w: 0.055, t: 0.04, b: 0.05 }, { z: -0.13, y: 0.315, w: 0.015, t: 0.01, b: 0.02 }], W);
  b.add(new THREE.CylinderGeometry(0.04, 0.045, 0.02, 16), 'chrome', CHROME, { p: [0, 0.478, 0.2], r: [-0.12, 0, 0] }); for (const x of [-1, 1]) b.tube([[x * 0.085, 0.43, 0.37], [x * 0.14, 0.42, 0.22], [x * 0.112, 0.385, 0.06], [x * 0.045, 0.34, -0.08]], 0.007, 'paint', 0xf0d8a0, 14, 5); // pinstripe
  o.loft(b, [{ z: -0.06, y: 0.295, w: 0.05, t: 0.02, b: 0.03 }, { z: -0.16, y: 0.29, w: 0.11, t: 0.03, b: 0.04, n: 2.6 }, { z: -0.32, y: 0.285, w: 0.165, t: 0.04, b: 0.05, n: 2.7 }, { z: -0.46, y: 0.31, w: 0.155, t: 0.075, b: 0.06, n: 2.6 }, { z: -0.54, y: 0.35, w: 0.09, t: 0.05, b: 0.05 }], 0x3a2418, 'leather', 18, 20);
  o.loft(b, [{ z: -0.52, y: 0.31, w: 0.06, t: 0.03, b: 0.03 }, { z: -0.62, y: 0.315, w: 0.11, t: 0.035, b: 0.04, n: 2.6 }, { z: -0.8, y: 0.325, w: 0.1, t: 0.03, b: 0.04, n: 2.6 }, { z: -0.88, y: 0.315, w: 0.05, t: 0.015, b: 0.03 }], 0x3a2418, 'leather', 12, 16);
  { const N = p.seg(22, 10), M = 8, R = s.r + 0.05, P: number[] = [], I: number[] = []; for (let i = 0; i <= N; i++) { const a = -0.35 + (i / N) * 2.55; for (let j = 0; j <= M; j++) { const u = (j / M) * 2 - 1, rr = R - 0.075 * Math.abs(u) ** 3.2; P.push(u * (s.fat / 2 + 0.035), ax + Math.cos(a) * rr, -s.zr - Math.sin(a) * rr); } } for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) { const a = i * (M + 1) + j, c = a + M + 1; I.push(a, a + 1, c, a + 1, c + 1, c); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); const nn = g.attributes.normal, m = (N >> 1) * (M + 1) + 4; if (nn.getY(m) * Math.cos(0.9) - nn.getZ(m) * Math.sin(0.9) < 0) { for (let i = 0; i < nn.count; i++) nn.setXYZ(i, -nn.getX(i), -nn.getY(i), -nn.getZ(i)); const ix = g.index!; for (let i = 0; i < ix.count; i += 3) { const t = ix.getX(i + 1); ix.setX(i + 1, ix.getX(i + 2)); ix.setX(i + 2, t); } } p.add(g, 'paint', W); }
  // tubular frame, V-twin with fins, air cleaner, primary cover, pipes
  for (const x of [-1, 1]) { b.tube([[0, 0.46, 0.38], [x * 0.09, 0.2, 0.3], [x * 0.1, -0.14, 0.18], [x * 0.1, -0.17, -0.2], [x * 0.12, -0.06, -0.55], [x * 0.14, ax, -s.zr]], 0.021, 'satin', DARK, 22, 8); b.tube([[x * 0.05, 0.3, -0.1], [x * 0.1, 0.2, -0.4], [x * 0.14, ax, -s.zr]], 0.018, 'satin', DARK, 10, 7); b.add(new THREE.CylinderGeometry(0.03, 0.03, 0.24, 12), 'chrome', CHROME, { p: [x * 0.15, 0.06, -0.72], r: [-0.45, 0, 0] });
    b.tube([[x * 0.1, -0.1, 0.24], [x * 0.24, -0.1, 0.26]], 0.012, 'chrome', CHROME, 2, 6); b.add(new THREE.CylinderGeometry(0.018, 0.018, 0.1, 8).rotateZ(HP), 'rubber', DARK, { p: [x * 0.25, -0.1, 0.26] }); b.add(new THREE.SphereGeometry(0.028, 10, 8), 'lens', 0xff8a1e, { p: [x * 0.17, 0.2, -0.98] }); }
  b.tube([[0, 0.44, 0.38], [0, 0.3, 0.0], [0, 0.26, -0.3]], 0.024, 'satin', DARK, 8, 7); b.add(new THREE.CylinderGeometry(0.115, 0.115, 0.2, 22).rotateZ(HP), 'steel', 0x7a7e85, { p: [0, -0.05, 0.06] }); b.add(new THREE.CylinderGeometry(0.085, 0.085, 0.225, 20).rotateZ(HP), 'chrome', CHROME, { p: [0, -0.05, 0.06] });
  for (const a of [-0.42, 0.42]) { const c = (h: number): V3 => [0, -0.03 + Math.cos(a) * h, 0.06 + Math.sin(a) * h]; b.add(new THREE.CylinderGeometry(0.056, 0.056, 0.24, 14), 'satin', 0x2a2c30, { p: c(0.18), r: [a, 0, 0] }); for (let i = 0; i < b.seg(8, 5); i++) b.add(new THREE.CylinderGeometry(0.08, 0.08, 0.008, 16), 'steel', 0x9a9ea5, { p: c(0.115 + i * 0.022 * (8 / b.seg(8, 5))), r: [a, 0, 0] }); b.add(new THREE.SphereGeometry(0.072, 14, 8, 0, Math.PI * 2, 0, HP), 'chrome', CHROME, { p: c(0.295), r: [a, 0, 0], s: [1, 0.55, 1] }); b.tube([[-0.06, c(0.1)[1], c(0.1)[2] + 0.03], [-0.068, c(0.28)[1], c(0.28)[2] + 0.03]], 0.009, 'chrome', CHROME, 2, 6); }
  b.add(new THREE.CylinderGeometry(0.075, 0.08, 0.05, 20).rotateZ(HP), 'chrome', CHROME, { p: [-0.13, 0.17, 0.06] }); b.add(new THREE.BoxGeometry(0.16, 0.18, 0.2), 'steel', 0x5c6066, { p: [0, -0.04, -0.17] });
  for (const [z, w] of [[0.02, 0.1], [-0.18, 0.12]] as const) b.add(new THREE.CylinderGeometry(w * 0.86, w * 0.92, 0.05, 20).rotateZ(HP), 'chrome', CHROME, { p: [0.125, -0.06, z] }); b.add(new THREE.BoxGeometry(0.048, 0.17, 0.2), 'chrome', CHROME, { p: [0.125, -0.06, -0.08] });
  b.tube([[-0.06, 0.16, 0.2], [-0.13, 0.1, 0.25], [-0.17, -0.06, 0.16], [-0.185, -0.12, -0.1], [-0.19, -0.12, -0.5], [-0.2, -0.1, -0.98]], 0.034, 'chrome', CHROME, 26, 12); b.tube([[-0.06, 0.18, 0.0], [-0.14, 0.12, 0.05], [-0.175, 0.0, -0.05], [-0.19, -0.035, -0.25], [-0.2, -0.02, -0.86]], 0.034, 'chrome', CHROME, 24, 12);
  for (const [y, z] of [[-0.1, -0.981], [-0.02, -0.861]] as const) b.add(new THREE.CircleGeometry(0.03, 12).rotateY(Math.PI), 'black', 0x030303, { p: [-0.2, y, z] });
  b.tube([[0.11, 0.3, -0.62], [0.12, 0.55, -0.78], [0.07, 0.66, -0.82], [-0.07, 0.66, -0.82], [-0.12, 0.55, -0.78], [-0.11, 0.3, -0.62]], 0.012, 'chrome', CHROME, 22, 7); o.loft(b, [{ z: -0.755, y: 0.56, w: 0.06, t: 0.05, b: 0.05 }, { z: -0.775, y: 0.56, w: 0.08, t: 0.07, b: 0.07, n: 3 }, { z: -0.8, y: 0.56, w: 0.06, t: 0.05, b: 0.05 }], 0x3a2418, 'leather', 8, 14);
  o.t.add(new THREE.SphereGeometry(1, 14, 8), 'lens', 0x5a0a08, { p: [0, 0.135, -1.215], s: [0.055, 0.038, 0.03] }); b.add(new THREE.SphereGeometry(1, 14, 8), 'chrome', CHROME, { p: [0, 0.137, -1.2], s: [0.066, 0.048, 0.034] }); b.add(new THREE.BoxGeometry(0.15, 0.1, 0.008), 'plastic', DARK, { p: [0, 0.04, -1.245], r: [0.12, 0, 0] });
  return o.done();
}
function fork(s: BikeSpec, chop: boolean, d: number) {
  const o = new Set3(d), { p, b } = o, hy = chop ? 0.52 : 0.46, hz = chop ? 0.42 : 0.46, y = -0.11 - hy, z = s.zf - hz, W = 0xffffff, fx = Math.max(0.085, s.fat / 2 + 0.03), at = (q: number): V3 => [0, y * q, z * q], leg = (x: number, a: number, c: number, r: number, sw: 'chrome' | 'satin' | 'paint' | 'steel', col: number) => b.tube([[x, at(a)[1], at(a)[2]], [x, at(c)[1], at(c)[2]]], r, sw, col, 1, 12);
  for (const x of [-fx, fx]) {
    if (chop) { leg(x, -0.06, 0.62, 0.021, 'chrome', CHROME); leg(x, 0.55, 1.02, 0.031, 'chrome', CHROME); } else { leg(x, -0.1, 0.52, 0.031, 'paint', 0xc79a35); leg(x, 0.5, 0.9, 0.022, 'chrome', CHROME); leg(x, 0.84, 1.04, 0.03, 'satin', 0x2a2d32); }
    if (!chop || x > 0) b.add(new THREE.BoxGeometry(0.035, 0.1, 0.055), 'paint', chop ? 0x8b8f96 : 0xb3261e, { p: [x * 0.92, y + 0.1, z - 0.13], r: [0.9, 0, 0] });
  }
  for (const q of [0, 0.17]) b.add(new THREE.BoxGeometry(fx * 2 + 0.07, 0.03, 0.075), chop ? 'chrome' : 'satin', chop ? CHROME : DARK, { p: at(q), r: [-Math.atan2(z, -y), 0, 0] }); b.add(new THREE.CylinderGeometry(0.014, 0.014, fx * 2 + 0.06, 10).rotateZ(HP), 'steel', ALU, { p: [0, y, z] });
  { const N = p.seg(18, 9), M = 8, R = s.r + 0.028, w = s.fat / 2 + 0.018, a0 = chop ? -0.75 : -0.55, a1 = chop ? 0.65 : 1.05, P: number[] = [], I: number[] = []; for (let i = 0; i <= N; i++) { const a = a0 + (i / N) * (a1 - a0), e = Math.sin((i / N) * Math.PI) ** 0.35; for (let j = 0; j <= M; j++) { const u = (j / M) * 2 - 1, rr = R - 0.07 * Math.abs(u) ** 3; P.push(u * w * (0.55 + 0.45 * e), y + Math.cos(a) * rr, z - Math.sin(a) * rr); } } for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) { const a = i * (M + 1) + j, c = a + M + 1; I.push(a, a + 1, c, a + 1, c + 1, c); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); const nn = g.attributes.normal, m = (N >> 1) * (M + 1) + 4; if (nn.getY(m) < 0) { for (let i = 0; i < nn.count; i++) nn.setXYZ(i, -nn.getX(i), -nn.getY(i), -nn.getZ(i)); const ix = g.index!; for (let i = 0; i < ix.count; i += 3) { const t = ix.getX(i + 1); ix.setX(i + 1, ix.getX(i + 2)); ix.setX(i + 2, t); } } p.add(g, 'paint', W); }
  for (const x of [-1, 1]) {
    if (chop) { b.tube([[0, 0.05, -0.02], [x * 0.08, 0.06, -0.02], [x * 0.2, 0.18, -0.03], [x * 0.3, 0.37, -0.01], [x * 0.34, 0.4, -0.1]], 0.014, 'chrome', CHROME, 18, 8); b.tube([[x * 0.337, 0.4, -0.04], [x * 0.343, 0.4, -0.15]], 0.02, 'rubber', DARK, 2, 9); b.tube([[x * 0.31, 0.38, -0.02], [x * 0.27, 0.46, 0.0]], 0.006, 'chrome', CHROME, 2, 5); b.add(new THREE.SphereGeometry(1, 14, 8), 'chrome', CHROME, { p: [x * 0.27, 0.485, 0.0], s: [0.05, 0.035, 0.016] }); }
    else { b.tube([[x * 0.08, 0.06, 0.0], [x * 0.2, 0.09, -0.03], [x * 0.3, 0.1, -0.05]], 0.014, 'satin', DARK, 8, 8); b.tube([[x * 0.285, 0.1, -0.047], [x * 0.38, 0.1, -0.055]], 0.019, 'rubber', DARK, 2, 9); b.tube([[x * 0.25, 0.1, 0.0], [x * 0.35, 0.095, 0.015]], 0.006, 'steel', ALU, 3, 5); b.tube([[x * 0.1, 0.08, 0.06], [x * 0.24, 0.17, 0.09]], 0.008, 'plastic', DARK, 3, 6); b.add(new THREE.SphereGeometry(1, 14, 8), 'plastic', DARK, { p: [x * 0.265, 0.185, 0.09], r: [0, 0, x * 0.2], s: [0.055, 0.03, 0.022] }); b.add(new THREE.SphereGeometry(1, 12, 6), 'chrome', 0xc8d6e0, { p: [x * 0.265, 0.185, 0.082], r: [0, 0, x * 0.2], s: [0.047, 0.024, 0.018] }); } }
  if (chop) { b.add(new THREE.SphereGeometry(0.095, 18, 12), 'chrome', CHROME, { p: [0, -0.06, 0.17], s: [1, 1, 1.05] }); o.h.add(new THREE.SphereGeometry(0.082, 16, 10), 'lens', 0xf2f6ff, { p: [0, -0.06, 0.215], s: [1, 1, 0.75] }); b.add(new THREE.TorusGeometry(0.086, 0.01, 8, 22), 'chrome', CHROME, { p: [0, -0.06, 0.24] }); b.add(new THREE.CylinderGeometry(0.05, 0.045, 0.05, 16), 'chrome', CHROME, { p: [0, 0.09, 0.04], r: [-0.6, 0, 0] }); }
  else { b.add(new THREE.BoxGeometry(0.13, 0.07, 0.02), 'plastic', DARK, { p: [0, 0.112, -0.055], r: [-0.7, 0, 0] }); b.add(new THREE.PlaneGeometry(0.11, 0.052), 'screen', 0x7fe6ff, { p: [0, 0.12, -0.0625], r: [-0.7, Math.PI, 0] }); }
  return o.done();
}

let atlas: Atlas | null = null; const cache = new Map<string, { body: Built; fork: Built; wheel: Built }>();
/** roughness / metalness per part, shared by every bike */
export function dressBaked(m: THREE.MeshStandardMaterial) { atlas ??= makeAtlas('bikes', 128, 64, (x, W, H) => { x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); }); m.roughnessMap = m.metalnessMap = atlas.packed; m.roughness = m.metalness = 1; }
/** far levels are made of plain boxes: point their uvs at one neutral spot of the shared map */
export function calmUv(o: THREE.Object3D) { o.traverse((c) => { const u = (c as THREE.Mesh).geometry?.attributes.uv; if (u) (u.array as Float32Array).fill(0.5); }); return o; }
export function heroBike(s: BikeSpec, baked: THREE.Material, paint: THREE.Material, glass: THREE.Material) {
  let c = cache.get(s.id); if (!c) { const d = IS_MOBILE ? 0.55 : 1, chop = s.id === 'chopper'; c = { body: chop ? chopper(s, d) : sport(s, d), fork: fork(s, chop, d), wheel: wheel(s, chop, d) }; cache.set(s.id, c); }
  const mk = (b: Built) => { const g = new THREE.Group(); for (const [geo, m] of [[b.baked, baked], [b.paint, paint], [b.glass, glass]] as const) if (geo) { const o = new THREE.Mesh(geo, m); o.castShadow = m !== glass; g.add(o); } return g; };
  return { body: mk(c.body), fork: mk(c.fork), wheel: () => mk(c!.wheel) };
}
