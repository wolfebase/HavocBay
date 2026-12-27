import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Geometry of the ready-made props in PropKit.ts (use them from there). Front = +z, ground = y 0, units = metres.
// Every part has chamfered edges, a small tone shift and a darker foot, so nothing reads as a plain block.

export interface TextPanel { w: number; h: number; x: number; y: number; z: number; ry: number; look: 'board' | 'neon' | 'poster' }
export interface Built { lit: THREE.BufferGeometry | null; metal: THREE.BufferGeometry | null; glow: THREE.BufferGeometry | null; panels: TextPanel[] }
export interface O { rx?: number; ry?: number; rz?: number; b?: number; m?: 'lit' | 'metal' | 'glow'; seg?: number }

const WOOD = 0xa9784a, WOOD2 = 0x86592f, STEEL = 0x8b9299, DARK = 0x2a2e34, CREAM = 0xf4ead6, WHITE = 0xf2f2ee, RUBBER = 0x17181a, CONC = 0xa8a69f;
const WARM: [number, number, number] = [2.6, 1.75, 0.8];
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _c = new THREE.Color();

/** a box with chamfered edges (44 triangles, not indexed, flat shaded) - catches the light where a plain box looks like cardboard */
export function chamferBox(w: number, h: number, d: number, b = 0.03): THREE.BufferGeometry {
  const H = [w / 2, h / 2, d / 2], out: number[] = [];
  const P = (ax: number, s: number[]) => [0, 1, 2].map((i) => s[i] * (i === ax ? H[i] : H[i] - b));
  const tri = (p: number[], q: number[], r: number[]) => {
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const out3 = (u[1] * v[2] - u[2] * v[1]) * (p[0] + q[0] + r[0]) + (u[2] * v[0] - u[0] * v[2]) * (p[1] + q[1] + r[1]) + (u[0] * v[1] - u[1] * v[0]) * (p[2] + q[2] + r[2]);
    if (out3 > 0) out.push(...p, ...q, ...r); else out.push(...p, ...r, ...q);
  };
  const quad = (p: number[], q: number[], r: number[], t: number[]) => { tri(p, q, r); tri(p, r, t); };
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) tri(P(0, [x, y, z]), P(1, [x, y, z]), P(2, [x, y, z]));
  for (let a = 0; a < 3; a++) {
    const m = (a + 1) % 3, n = (a + 2) % 3, S = (sa: number, sm: number, sn: number) => { const s = [0, 0, 0]; s[a] = sa; s[m] = sm; s[n] = sn; return s; };
    for (const s of [-1, 1]) quad(P(a, S(s, -1, -1)), P(a, S(s, 1, -1)), P(a, S(s, 1, 1)), P(a, S(s, -1, 1)));                       // face
    for (const i of [-1, 1]) for (const j of [-1, 1]) quad(P(m, S(-1, i, j)), P(m, S(1, i, j)), P(n, S(1, i, j)), P(n, S(-1, i, j)));  // edge along a
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3)); g.computeVertexNormals(); return g;
}

export class Kit {
  protected parts: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };
  panels: TextPanel[] = [];
  protected n = 0;

  /** colour: a hex, or [r,g,b] in linear light (above 1 blooms) for glow parts */
  add(src: THREE.BufferGeometry, x: number, y: number, z: number, col: number | [number, number, number], o: O = {}) {
    const g = src.index ? src.toNonIndexed() : src;
    if (g !== src) src.dispose();
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    g.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0)), _one));
    const kind = o.m ?? 'lit', cnt = g.attributes.position.count, a = new Float32Array(cnt * 3), pos = g.attributes.position;
    if (typeof col === 'number') _c.set(col); else _c.setRGB(col[0], col[1], col[2]);
    const tone = kind === 'glow' ? 1 : 0.93 + ((this.n++ * 0.618) % 1) * 0.14;
    for (let i = 0; i < cnt; i++) {
      const ao = kind === 'glow' ? 1 : 0.62 + 0.38 * Math.min(1, Math.max(0, pos.getY(i) / 0.7));   // grounded: darker foot
      a[i * 3] = _c.r * tone * ao; a[i * 3 + 1] = _c.g * tone * ao; a[i * 3 + 2] = _c.b * tone * ao;
    }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    this.parts[kind].push(g);
  }
  box(w: number, h: number, d: number, x: number, y: number, z: number, col: number | [number, number, number], o: O = {}) {
    const b = Math.min(o.b ?? 0.03, w * 0.3, h * 0.3, d * 0.3);
    if (Math.max(w, h, d) < 0.12 || b < 0.006) { this.add(new THREE.BoxGeometry(w, h, d), x, y, z, col, o); return; }
    this.add(chamferBox(w, h, d, b), x, y, z, col, o);
  }
  cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, col: number | [number, number, number], o: O = {}) { this.add(new THREE.CylinderGeometry(rt, rb, h, o.seg ?? 14), x, y, z, col, o); }
  ball(r: number, x: number, y: number, z: number, col: number | [number, number, number], o: O = {}) { this.add(new THREE.SphereGeometry(r, o.seg ?? 9, o.seg && o.seg < 8 ? 4 : 6), x, y, z, col, o); }
  ring(r: number, t: number, x: number, y: number, z: number, col: number, o: O = {}) { this.add(new THREE.TorusGeometry(r, t, 7, o.seg ?? 16), x, y, z, col, o); }
  /** a straight bar between two points */
  bar(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r: number, col: number, m: 'lit' | 'metal' = 'metal') {
    const v = new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0), l = v.length();
    const g = new THREE.CylinderGeometry(r, r, l, 6); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.normalize()));
    this.add(g, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, col, { m });
  }
  tris(v: number[], col: number) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.computeVertexNormals(); this.add(g, 0, 0, 0, col);
  }
  /** a two-sided quad (a b c d counter-clockwise from the outside), lining a little darker */
  cloth(a: number[], b: number[], c: number[], d: number[], col: number) {
    this.tris([...a, ...b, ...c, ...a, ...c, ...d], col);
    const e = 0.012, dn = (p: number[]) => [p[0], p[1] - e, p[2]];
    _c.set(col).multiplyScalar(0.6);
    this.tris([...dn(a), ...dn(c), ...dn(b), ...dn(a), ...dn(d), ...dn(c)], _c.getHex());
  }
  /** square lattice truss along x or y */
  truss(x0: number, y0: number, z0: number, len: number, axis: 'x' | 'y', s: number, col: number) {
    const P = (t: number, u: number, v: number): [number, number, number] => axis === 'x' ? [x0 + t, y0 + u * s, z0 + v * s] : [x0 + u * s, y0 + t, z0 + v * s];
    for (const [u, v] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) this.bar(...P(0, u, v), ...P(len, u, v), 0.03, col);
    const k = Math.max(2, Math.round(len / (s * 1.6))), dl = len / k;
    for (let i = 0; i < k; i++) {
      const f = i % 2 ? 0.5 : -0.5;
      for (const e of [-0.5, 0.5]) { this.bar(...P(i * dl, f, e), ...P((i + 1) * dl, -f, e), 0.017, col); this.bar(...P(i * dl, e, f), ...P((i + 1) * dl, e, -f), 0.017, col); }
    }
  }
  wheel(x: number, y: number, z: number, r: number, w: number) {
    this.cyl(r, r, w, x, y, z, RUBBER, { rz: Math.PI / 2, seg: 18 });
    this.cyl(r * 0.6, r * 0.6, w + 0.02, x, y, z, 0xc9ced3, { rz: Math.PI / 2, seg: 12, m: 'metal' });
    this.cyl(r * 0.2, r * 0.2, w + 0.05, x, y, z, DARK, { rz: Math.PI / 2, seg: 8 });
  }
  text(w: number, h: number, x: number, y: number, z: number, look: TextPanel['look'] = 'board', ry = 0) { this.panels.push({ w, h, x, y, z, ry, look }); }
  done(): Built {
    const mk = (l: THREE.BufferGeometry[]) => { if (!l.length) return null; const g = mergeGeometries(l, false); for (const p of l) p.dispose(); return g; };
    return { lit: mk(this.parts.lit), metal: mk(this.parts.metal), glow: mk(this.parts.glow), panels: this.panels };
  }
}

function crate(k: Kit, s: number, x: number, y: number, z: number, ry: number, col = WOOD) {
  const h = s / 2, t = s * 0.1;
  const put = (w: number, hh: number, d: number, px: number, py: number, pz: number, c: number, rz = 0, rx = 0) => {
    const cs = Math.cos(ry), sn = Math.sin(ry);
    // rx / rz are applied before the crate's own turn
    const geo = chamferBox(w, hh, d, 0.012);
    geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, 0, rz)));
    k.add(geo, x + px * cs + pz * sn, y + h + py, z - px * sn + pz * cs, c, { ry });
  };
  put(s * 0.92, s * 0.92, s * 0.92, 0, 0, 0, WOOD2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) put(t, s, t, sx * (h - t / 2), 0, sz * (h - t / 2), col);
  for (const sy of [-1, 1]) for (const f of [-1, 1]) { put(s - 2 * t, t, t * 0.8, 0, sy * (h - t / 2), f * (h - t * 0.4), col); put(t * 0.8, t, s - 2 * t, f * (h - t * 0.4), sy * (h - t / 2), 0, col); }
  for (const f of [-1, 1]) { put(s * 1.08, t * 0.8, t * 0.5, 0, 0, f * (h - t * 0.4), col, 0.785); put(t * 0.5, t * 0.8, s * 1.08, f * (h - t * 0.4), 0, 0, col, 0, 0.785); }
}
function drum(k: Kit, x: number, z: number, col: number, y = 0) {
  k.cyl(0.29, 0.29, 0.88, x, y + 0.44, z, col, { seg: 18 });
  for (const h of [0.03, 0.3, 0.58, 0.86]) k.ring(0.292, 0.018, x, y + h, z, col, { rx: Math.PI / 2, seg: 20 });
  k.cyl(0.25, 0.25, 0.02, x, y + 0.88, z, 0xb9bec4, { seg: 18, m: 'metal' }); k.cyl(0.04, 0.04, 0.03, x + 0.14, y + 0.9, z, DARK, { seg: 8 });
  k.box(0.02, 0.2, 0.26, x, y + 0.44, z + 0.283, 0xf6c21c, { ry: Math.PI / 2, b: 0 });
}
/** swooping square tent roof with stripes */
function roof(k: Kit, w: number, d: number, y: number, h: number, a: number, b: number, n = 6) {
  const pt = (side: number, t: number, f: number): number[] => {           // t along the side, f towards the top
    const s = f === 0 ? 1 : f === 0.5 ? 0.42 : 0.03, u = (t * 2 - 1) * s, hx = w / 2, hz = d / 2, yy = y + (f === 0 ? 0 : f === 0.5 ? h * 0.42 : h);
    return side === 0 ? [u * hx, yy, s * hz] : side === 1 ? [s * hx, yy, -u * hz] : side === 2 ? [-u * hx, yy, -s * hz] : [-s * hx, yy, u * hz];
  };
  for (let s = 0; s < 4; s++) for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n, c = i % 2 ? a : b;
    k.cloth(pt(s, t0, 0), pt(s, t1, 0), pt(s, t1, 0.5), pt(s, t0, 0.5), c); k.cloth(pt(s, t0, 0.5), pt(s, t1, 0.5), pt(s, t1, 1), pt(s, t0, 1), c);
    const p = pt(s, t0, 0), q = pt(s, t1, 0), m = [(p[0] + q[0]) / 2, y - 0.38, (p[2] + q[2]) / 2], dn = (v: number[]) => [v[0], y - 0.22, v[2]];
    k.cloth(dn(p), dn(q), q, p, c); k.tris([...dn(p), ...m, ...dn(q), ...dn(q), ...m, ...dn(p)], c);
  }
}
function bulbs(k: Kit, x0: number, x1: number, y: number, z: number, n: number, sag = 0.12) {
  for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; k.ball(0.045, x0 + (x1 - x0) * t, y - sag * 4 * t * (1 - t), z, WARM, { m: 'glow', seg: 7 }); }
}

/** start / finish arch: posts at +-hw, so a road up to 2 * hw - 1.5 wide passes under it; up = metres higher (the wide one hangs over lanes: underside 8 m, above the chase camera) */
function gantry(k: Kit, col: number, hw: number, up = 0) {
  for (const s of [-1, 1]) {
    k.truss(s * hw, 0.3, 0, 5.2 + up, 'y', 0.5, 0xc6ccd2); k.box(1.3, 0.3, 1.5, s * hw, 0.15, 0, CONC, { b: 0.06 }); k.box(0.62, 0.9, 0.62, s * hw, 0.75, 0, col); k.box(0.64, 0.14, 0.64, s * hw, 0.75, 0, WHITE);
    k.bar(s * (hw + 0.3), 6.2 + up, 0, s * (hw + 0.3), 7.5 + up, 0, 0.03, STEEL); k.cloth([s * (hw + 0.3), 6.75 + up, 0], [s * (hw + 1.2), 6.7 + up, 0.14], [s * (hw + 1.2), 7.35 + up, 0.14], [s * (hw + 0.3), 7.45 + up, 0], col);
  }
  k.truss(-hw - 0.25, 5.75 + up, 0, hw * 2 + 0.5, 'x', 0.5, 0xc6ccd2);
  const w = Math.min(hw * 2 - 2.6, 11), n = Math.round(w / 0.285);
  k.box(w, 1.15, 0.1, 0, 5.2 + up, 0.36, DARK, { b: 0.04 }); k.text(w - 0.3, 0.95, 0, 5.2 + up, 0.42);
  for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) k.box(w / n, 0.14, 0.03, -w / 2 + (i + 0.5) * w / n, 4.53 + up - j * 0.14, 0.38, (i + j) % 2 ? WHITE : 0x111214, { b: 0 });
  k.box(2.7, 0.62, 0.3, 0, 6.35 + up, 0.1, 0x15171b, { b: 0.05 });
  for (let i = 0; i < 5; i++) { k.cyl(0.21, 0.21, 0.1, -1 + i * 0.5, 6.35 + up, 0.26, 0x0a0b0d, { rx: Math.PI / 2 }); k.cyl(0.16, 0.16, 0.04, -1 + i * 0.5, 6.35 + up, 0.31, i < 3 ? [2.6, 0.12, 0.08] : i < 4 ? [2.4, 1.2, 0.1] : [0.15, 2.2, 0.35], { rx: Math.PI / 2, m: 'glow' }); }
}

export const BUILDERS = {
  stall(k: Kit, col: number) {
    k.box(3, 0.1, 1.1, 0, 0.98, 0.25, WOOD);
    for (let i = 0; i < 10; i++) k.box(0.28, 0.84, 0.05, -1.31 + i * 0.291, 0.5, 0.72, i % 2 ? WOOD : 0xb98a58);
    for (const s of [-1, 1]) { k.box(0.05, 0.84, 0.9, s * 1.43, 0.5, 0.25, WOOD2); k.box(0.09, 2.6, 0.09, s * 1.52, 1.3, 0.78, WOOD2); k.box(0.09, 2.95, 0.09, s * 1.52, 1.47, -0.85, WOOD2); }
    k.box(3, 0.08, 0.06, 0, 0.12, 0.74, WOOD2); k.box(3.15, 0.09, 0.09, 0, 2.6, 0.78, WOOD2); k.box(3.15, 0.09, 0.09, 0, 2.93, -0.85, WOOD2);
    const n = 9, y0 = 2.6, y1 = 3.05, z0 = 1.2, z1 = -1;
    for (let i = 0; i < n; i++) {
      const x0 = -1.75 + i * 3.5 / n, x1 = x0 + 3.5 / n, c = i % 2 ? CREAM : col, xm = (x0 + x1) / 2;
      k.cloth([x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1], c);
      k.cloth([x0, y0 - 0.2, z0], [x1, y0 - 0.2, z0], [x1, y0, z0], [x0, y0, z0], c);
      k.tris([x0, y0 - 0.2, z0, xm, y0 - 0.36, z0, x1, y0 - 0.2, z0, x1, y0 - 0.2, z0, xm, y0 - 0.36, z0, x0, y0 - 0.2, z0], c);
    }
    const goods = [0xe2571e, 0x7fae2e, 0xd2242c, 0xf0b429];
    for (let b = 0; b < 4; b++) {                                             // tilted trays of fruit
      const cx = -1.09 + b * 0.727;
      k.box(0.66, 0.05, 0.62, cx, 1.12, 0.4, WOOD2, { rx: 0.3 });
      for (const s of [-1, 1]) { k.box(0.04, 0.14, 0.64, cx + s * 0.32, 1.17, 0.4, WOOD, { rx: 0.3 }); k.box(0.66, 0.14, 0.04, cx, 1.17 - s * 0.09, 0.4 + s * 0.3, WOOD, { rx: 0.3 }); }
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) k.ball(0.085, cx - 0.225 + i * 0.15 + (j % 2) * 0.03, 1.235 - (j - 1.5) * 0.047 + ((i * 7 + j * 3) % 3) * 0.018, 0.17 + j * 0.15, goods[b], { seg: 7 });
    }
    crate(k, 0.5, -1.1, 0, -0.45, 0.2); crate(k, 0.42, 1.1, 0, -0.5, -0.3);
    bulbs(k, -1.7, 1.7, 2.24, 1.21, 10, 0.05);
    k.box(1.9, 0.44, 0.05, 0, 0.55, 0.77, DARK); k.text(1.8, 0.36, 0, 0.55, 0.803);
  },
  sign(k: Kit, col: number) {
    for (const s of [-1, 1]) { k.box(0.11, 2.5, 0.11, s * 1.12, 1.25, 0, DARK); k.box(0.34, 0.12, 0.34, s * 1.12, 0.06, 0, CONC); k.ball(0.09, s * 1.12, 2.55, 0, col); }
    k.box(2.5, 1.08, 0.1, 0, 1.75, 0.02, col, { b: 0.05 }); k.box(2.32, 0.9, 0.03, 0, 1.75, 0.075, DARK);
    k.box(2.3, 0.07, 0.16, 0, 2.38, 0.16, DARK); k.box(2.1, 0.03, 0.07, 0, 2.335, 0.17, WARM, { m: 'glow', b: 0 });
    k.text(2.24, 0.82, 0, 1.75, 0.094);
  },
  neon(k: Kit, col: number) {
    k.box(3, 1.05, 0.12, 0, 0, 0, 0x16181d, { b: 0.05 });
    for (const s of [-1, 1]) k.box(0.08, 0.3, 0.25, s * 1.2, 0, -0.15, STEEL, { m: 'metal' });
    _c.set(col); const g: [number, number, number] = [_c.r * 2.4 + 0.1, _c.g * 2.4 + 0.1, _c.b * 2.4 + 0.1];
    for (const s of [-1, 1]) { k.cyl(0.022, 0.022, 2.7, 0, s * 0.43, 0.1, g, { rz: Math.PI / 2, m: 'glow', seg: 8 }); k.cyl(0.022, 0.022, 0.72, s * 1.4, 0, 0.1, g, { m: 'glow', seg: 8 }); }
    k.text(2.6, 0.72, 0, 0, 0.068, 'neon');
  },
  billboard(k: Kit, col: number) {
    for (const s of [-1, 1]) { k.cyl(0.16, 0.2, 5, s * 2.3, 2.5, -0.35, STEEL, { m: 'metal' }); k.box(0.9, 0.3, 0.9, s * 2.3, 0.15, -0.35, CONC); k.bar(s * 2.3, 3, -0.35, s * 2.3, 5.8, -1, 0.05, DARK); }
    k.box(8.3, 3.7, 0.22, 0, 5.1, 0, DARK, { b: 0.07 }); k.box(8.3, 0.12, 0.3, 0, 6.98, 0.02, col); k.box(8.3, 0.12, 0.3, 0, 3.22, 0.02, col);
    for (let i = 0; i < 7; i++) k.box(0.08, 3.5, 0.1, -3.6 + i * 1.2, 5.1, -0.16, STEEL, { m: 'metal' });
    k.box(8.2, 0.06, 0.7, 0, 3.02, 0.35, STEEL, { m: 'metal' }); k.bar(-4.1, 3.6, 0.68, 4.1, 3.6, 0.68, 0.02, STEEL);
    for (let i = 0; i < 6; i++) k.bar(-4.1 + i * 1.64, 3.02, 0.68, -4.1 + i * 1.64, 3.6, 0.68, 0.02, STEEL);
    for (let i = 0; i < 4; i++) { const x = -3 + i * 2; k.bar(x, 7, 0, x, 7.35, 0.9, 0.025, DARK); k.box(0.5, 0.14, 0.26, x, 7.33, 0.95, DARK, { rx: 0.5 }); k.box(0.42, 0.03, 0.18, x, 7.25, 0.92, WARM, { rx: 0.5, m: 'glow', b: 0 }); }
    k.text(8.0, 3.4, 0, 5.1, 0.125, 'poster');
  },
  gantry(k: Kit, col: number) { gantry(k, col, 5); },
  gantrywide(k: Kit, col: number) { gantry(k, col, 10.6, 3.75); },
  tyres(k: Kit, col: number) {
    [[0, 0, 5], [0.68, 0.06, 4], [-0.66, 0.1, 4], [0.32, 0.6, 3], [-0.36, 0.62, 2]].forEach(([x, z, n], s) => {
      for (let i = 0; i < n; i++) k.ring(0.225, 0.115, x + ((i * 5 + s) % 3 - 1) * 0.018, 0.105 + i * 0.205, z + ((i * 3 + s) % 3 - 1) * 0.018, i === n - 1 ? col : i === n - 2 ? WHITE : 0x24262a, { rx: Math.PI / 2, seg: 18 });
    });
  },
  barrier(k: Kit, col: number) {
    const sh = new THREE.Shape(); sh.moveTo(-0.32, 0); sh.lineTo(0.32, 0); sh.lineTo(0.32, 0.12); sh.lineTo(0.15, 0.36); sh.lineTo(0.1, 0.92); sh.lineTo(-0.1, 0.92); sh.lineTo(-0.15, 0.36); sh.lineTo(-0.32, 0.12);
    for (let i = 0; i < 6; i++) k.add(new THREE.ExtrudeGeometry(sh, { depth: 0.44, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 1 }), -1.4 + i * 0.47, 0.02, 0, i % 2 ? WHITE : col, { ry: Math.PI / 2 });
    for (const x of [-1.05, 0, 1.05]) for (const s of [-1, 1]) k.box(0.13, 0.08, 0.03, x, 0.74, s * 0.15, [2.2, 1, 0.1], { m: 'glow', b: 0 });
    for (const s of [-1, 1]) k.ring(0.1, 0.02, s * 1.0, 0.98, 0, STEEL, { m: 'metal', seg: 12 });
  },
  cones(k: Kit, col: number) {
    for (let i = 0; i < 5; i++) {
      const x = -3 + i * 1.5;
      k.box(0.42, 0.05, 0.42, x, 0.025, 0, 0x202124, { ry: ((i * 3) % 5 - 2) * 0.08 });
      const f = [[0.155, 0.125, 0.16, col], [0.125, 0.1, 0.13, WHITE], [0.1, 0.078, 0.12, col], [0.078, 0.058, 0.1, WHITE], [0.058, 0.032, 0.15, col]]; let y = 0.05;
      for (const [r0, r1, h, c] of f) { k.cyl(r1, r0, h, x, y + h / 2, 0, c, { seg: 16 }); y += h; }
    }
  },
  crates(k: Kit) { crate(k, 0.95, -0.55, 0, 0, 0.06); crate(k, 0.95, 0.5, 0, -0.08, -0.1, 0xb98a58); crate(k, 0.8, -0.1, 0.95, -0.05, 0.35); crate(k, 0.55, 0.45, 0, 0.85, 0.5, 0xb98a58); },
  pallets(k: Kit, col: number) {
    const pal = (y: number, x: number, z: number, ry: number) => {
      const cs = Math.cos(ry), sn = Math.sin(ry), at = (px: number, pz: number): [number, number] => [x + px * cs + pz * sn, z - px * sn + pz * cs];
      for (let i = 0; i < 3; i++) { const [a, b] = at(0, -0.42 + i * 0.42); k.box(1.2, 0.09, 0.09, a, y + 0.06, b, WOOD2, { ry, b: 0.008 }); }
      for (let i = 0; i < 6; i++) { const [a, b] = at(-0.53 + i * 0.212, 0); k.box(0.15, 0.025, 1, a, y + 0.12, b, i % 2 ? WOOD : 0xbd915f, { ry, b: 0 }); }
    };
    for (let i = 0; i < 6; i++) pal(i * 0.135, -0.75, 0, ((i * 7) % 5 - 2) * 0.03);
    pal(0, 0.75, 0, 0.05);
    for (let y = 0; y < 3; y++) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) { k.box(0.54, 0.34, 0.44, 0.47 + i * 0.56, 0.31 + y * 0.35, -0.23 + j * 0.46, 0xc59a66, { b: 0.015 }); k.box(0.07, 0.345, 0.445, 0.47 + i * 0.56, 0.31 + y * 0.35, -0.23 + j * 0.46, 0xe4cf9f, { b: 0 }); }
    for (const x of [0.4, 1.1]) k.box(0.05, 1.08, 0.95, x, 0.67, 0, col, { b: 0 });
  },
  barrels(k: Kit, col: number) { drum(k, -0.32, 0, col); drum(k, 0.33, 0.08, 0x2f6f9f); drum(k, 0.02, -0.55, col); drum(k, 0.05, -0.1, 0x3a3f45, 0.9); },
  tank(k: Kit, col: number) {
    const R = 1.15;
    for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { k.box(0.16, 2.3, 0.16, x * 0.95, 1.15, z * 0.95, DARK); k.box(0.45, 0.12, 0.45, x * 0.95, 0.06, z * 0.95, CONC); }
    for (const [a, b, c, d] of [[-1, 1, 1, 1], [-1, -1, 1, -1], [-1, -1, -1, 1], [1, -1, 1, 1]]) { k.bar(a * 0.95, 0.3, b * 0.95, c * 0.95, 2.1, d * 0.95, 0.03, STEEL); k.bar(a * 0.95, 2.1, b * 0.95, c * 0.95, 0.3, d * 0.95, 0.03, STEEL); }
    k.box(2.5, 0.16, 2.5, 0, 2.35, 0, 0x4a4f56, { b: 0.04 });
    k.cyl(R, R, 2.3, 0, 3.6, 0, col, { seg: 28 }); for (let i = 0; i < 5; i++) k.ring(R, 0.035, 0, 2.5 + i * 0.55, 0, i % 2 ? col : WHITE, { rx: Math.PI / 2, seg: 28 });
    k.cyl(0.2, R + 0.1, 0.55, 0, 5.02, 0, DARK, { seg: 28 }); k.cyl(0.2, 0.2, 0.14, 0, 5.35, 0, STEEL, { m: 'metal' }); k.ball(0.08, 0, 5.5, 0, [2.6, 0.15, 0.1], { m: 'glow' });
    for (const s of [-1, 1]) k.bar(R + 0.14, 0.2, s * 0.22, R + 0.14, 4.95, s * 0.22, 0.025, STEEL); for (let i = 0; i < 15; i++) k.bar(R + 0.14, 0.4 + i * 0.31, -0.22, R + 0.14, 0.4 + i * 0.31, 0.22, 0.016, STEEL);
    k.cyl(0.09, 0.09, 2, 0, 1.3, 0.3, STEEL, { m: 'metal' }); k.cyl(0.09, 0.09, 0.8, 0, 0.55, 0.65, STEEL, { rx: Math.PI / 2, m: 'metal' }); k.ring(0.17, 0.025, 0, 0.82, 0.72, 0xc8232c, { rx: Math.PI / 2 }); k.cyl(0.02, 0.02, 0.24, 0, 0.7, 0.72, STEEL, { m: 'metal' });
    k.box(1.5, 0.62, 0.06, 0, 3.6, R + 0.02, DARK); k.text(1.4, 0.52, 0, 3.6, R + 0.055);
  },
  sweeper(k: Kit, col: number) {
    k.box(1.3, 0.26, 3.1, 0, 0.5, 0, DARK, { b: 0.06 });
    for (const s of [-1, 1]) { k.wheel(s * 0.6, 0.33, 0.85, 0.33, 0.22); k.wheel(s * 0.6, 0.33, -1.0, 0.33, 0.22); }
    k.box(1.42, 1.15, 1.75, 0, 1.2, -0.68, col, { b: 0.12 }); k.box(1.44, 0.14, 1.77, 0, 1.0, -0.68, WHITE, { b: 0.03 }); k.box(1.1, 0.12, 1.3, 0, 1.82, -0.7, DARK);
    for (let i = 0; i < 5; i++) k.box(0.03, 0.05, 0.9, 0.715, 1.3 + i * 0.09, -0.75, DARK, { b: 0 }), k.box(0.03, 0.05, 0.9, -0.715, 1.3 + i * 0.09, -0.75, DARK, { b: 0 });
    k.box(1.34, 0.5, 1.25, 0, 0.86, 0.85, col, { b: 0.1 }); k.box(1.2, 0.95, 1.05, 0, 1.52, 0.78, 0x1d2a35, { b: 0.1, m: 'metal' }); k.box(1.32, 0.12, 1.2, 0, 2.02, 0.76, col, { b: 0.05 });
    for (const s of [-1, 1]) { k.box(0.09, 0.98, 0.09, s * 0.6, 1.5, 1.28, col); k.box(0.09, 0.98, 0.09, s * 0.6, 1.5, 0.26, col); k.bar(s * 0.62, 1.45, 1.25, s * 0.86, 1.6, 1.32, 0.018, DARK); k.box(0.06, 0.26, 0.16, s * 0.88, 1.6, 1.32, DARK); }
    k.box(1.36, 0.16, 0.12, 0, 0.62, 1.53, 0xf6c21c); for (let i = 0; i < 5; i++) k.box(0.13, 0.165, 0.125, -0.54 + i * 0.27, 0.62, 1.532, 0x111214, { b: 0 });
    for (const s of [-1, 1]) {
      k.cyl(0.09, 0.09, 0.03, s * 0.48, 0.9, 1.48, [2.4, 2.2, 1.8], { rx: Math.PI / 2, m: 'glow' }); k.box(0.12, 0.1, 0.03, s * 0.55, 0.85, -1.56, [2, 0.1, 0.06], { m: 'glow', b: 0 });
      k.bar(s * 0.45, 0.6, 1.4, s * 0.62, 0.35, 1.85, 0.035, STEEL); k.cyl(0.3, 0.3, 0.05, s * 0.62, 0.27, 1.85, 0xf6c21c, { seg: 18 }); k.cyl(0.29, 0.42, 0.2, s * 0.62, 0.13, 1.85, 0x3a6ea5, { seg: 18 }); k.cyl(0.05, 0.05, 0.12, s * 0.62, 0.35, 1.85, DARK);
    }
    k.cyl(0.05, 0.05, 0.6, 0.5, 2.1, -1.35, STEEL, { m: 'metal' }); k.cyl(0.1, 0.12, 0.05, 0, 2.1, 0.7, DARK); k.cyl(0.08, 0.09, 0.14, 0, 2.18, 0.7, [2.6, 1.1, 0.05], { m: 'glow' });
    k.text(1.2, 0.36, 0, 1.45, -1.575, 'board', Math.PI);
  },
  cart(k: Kit, col: number) {
    k.box(0.95, 0.06, 1.5, 0, 0.4, 0, DARK); for (const s of [-1, 1]) { k.wheel(s * 0.55, 0.34, -0.25, 0.34, 0.08); k.wheel(s * 0.38, 0.1, 0.62, 0.1, 0.05); k.bar(s * 0.4, 0.42, -0.72, s * 0.4, 1.12, -1.0, 0.022, STEEL); }
    k.bar(-0.42, 1.12, -1.0, 0.42, 1.12, -1.0, 0.03, 0x1b1c1f, 'lit');
    for (const [z, c] of [[0.36, col], [-0.36, 0x3f474f]] as const) { k.box(0.78, 0.8, 0.62, 0, 0.85, z, c, { b: 0.07 }); k.box(0.86, 0.09, 0.7, 0, 1.28, z, DARK, { b: 0.03 }); k.box(0.3, 0.05, 0.06, 0, 1.34, z + 0.27, WHITE); }
    k.box(0.4, 0.3, 0.02, 0, 0.88, 0.675, WHITE, { b: 0 }); k.box(0.3, 0.05, 0.025, 0, 0.94, 0.68, col, { b: 0 }); k.box(0.3, 0.05, 0.025, 0, 0.83, 0.68, col, { b: 0 });
    k.bar(0.5, 0.45, 0.1, 0.62, 1.95, -0.3, 0.018, WOOD, 'lit'); k.box(0.4, 0.1, 0.09, 0.62, 1.98, -0.31, 0xc8232c, { rz: 0.1 }); k.box(0.38, 0.14, 0.07, 0.625, 2.09, -0.33, 0xe8cf7a, { rz: 0.1 });
    k.bar(-0.5, 0.45, 0.2, -0.6, 1.8, -0.2, 0.018, WOOD, 'lit'); k.box(0.3, 0.36, 0.03, -0.61, 1.9, -0.22, STEEL, { m: 'metal' });
  },
  trolley(k: Kit, col: number) {
    k.box(1.0, 0.86, 0.52, 0, 0.62, 0, col, { b: 0.04 }); k.box(1.04, 0.06, 0.56, 0, 1.07, 0, 0x1b1c1f);
    for (let i = 0; i < 5; i++) { const h = i < 3 ? 0.11 : 0.19, y = i < 3 ? 0.95 - i * 0.135 : 0.5 - (i - 3) * 0.215; k.box(0.9, h, 0.03, 0, y, 0.262, col); k.box(0.7, 0.025, 0.035, 0, y + h * 0.28, 0.285, 0xd5dade, { m: 'metal', b: 0 }); }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { k.cyl(0.08, 0.08, 0.06, sx * 0.4, 0.08, sz * 0.18, RUBBER, { rz: Math.PI / 2 }); k.box(0.05, 0.08, 0.05, sx * 0.4, 0.17, sz * 0.18, STEEL, { m: 'metal' }); }
    k.bar(0.56, 0.95, -0.2, 0.56, 0.95, 0.2, 0.02, STEEL); k.box(0.46, 0.22, 0.24, -0.22, 1.21, -0.08, 0xc8232c, { b: 0.03 }); k.box(0.3, 0.035, 0.05, -0.22, 1.35, -0.08, DARK);
    k.box(0.36, 0.025, 0.05, 0.25, 1.115, 0.1, 0xd5dade, { m: 'metal', ry: 0.4, b: 0 }); k.box(0.3, 0.025, 0.04, 0.27, 1.115, -0.05, 0xd5dade, { m: 'metal', ry: -0.2, b: 0 }); k.cyl(0.05, 0.05, 0.16, 0.4, 1.18, -0.16, 0xf6c21c);
  },
  lamp(k: Kit, col: number) {
    k.cyl(0.2, 0.26, 0.22, 0, 0.11, 0, col, { seg: 8 }); k.cyl(0.13, 0.18, 0.34, 0, 0.38, 0, col, { seg: 8 }); k.cyl(0.05, 0.075, 2.6, 0, 1.8, 0, col); for (const y of [0.58, 1.1, 2.95]) k.ring(0.08, 0.026, 0, y, 0, col, { rx: Math.PI / 2, seg: 12 });
    k.bar(-0.32, 2.8, 0, 0.32, 2.8, 0, 0.022, col, 'lit'); for (const s of [-1, 1]) k.ball(0.045, s * 0.34, 2.8, 0, 0xd8a63a);
    k.cyl(0.17, 0.1, 0.42, 0, 3.34, 0, [2.4, 1.75, 0.95], { seg: 6, m: 'glow' });
    for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; k.bar(Math.sin(a) * 0.105, 3.12, Math.cos(a) * 0.105, Math.sin(a) * 0.185, 3.56, Math.cos(a) * 0.185, 0.013, col, 'lit'); }
    k.cyl(0.05, 0.26, 0.2, 0, 3.66, 0, col, { seg: 6 }); k.cyl(0.13, 0.12, 0.05, 0, 3.1, 0, col, { seg: 6 }); k.ball(0.05, 0, 3.8, 0, 0xd8a63a);
  },
  bench(k: Kit, col: number) {
    for (let i = 0; i < 4; i++) k.box(1.8, 0.045, 0.105, 0, 0.47, 0.2 - i * 0.125, i % 2 ? WOOD : 0xb98a58, { b: 0.012 });
    for (let i = 0; i < 3; i++) k.box(1.8, 0.11, 0.04, 0, 0.62 + i * 0.14, -0.27 - i * 0.045, i % 2 ? 0xb98a58 : WOOD, { rx: -0.3, b: 0.012 });
    for (const s of [-1, 1]) { const x = s * 0.72; k.box(0.06, 0.06, 0.56, x, 0.42, 0, col); k.box(0.07, 0.44, 0.07, x, 0.21, 0.22, col, { rx: -0.12 }); k.box(0.07, 0.44, 0.07, x, 0.21, -0.24, col, { rx: 0.14 }); k.box(0.055, 0.62, 0.05, x, 0.72, -0.36, col, { rx: -0.3 }); k.box(0.07, 0.045, 0.52, x, 0.68, -0.02, col); k.box(0.055, 0.24, 0.05, x, 0.56, 0.2, col); }
  },
  tent(k: Kit, col: number) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { k.cyl(0.05, 0.05, 2.7, sx * 1.95, 1.35, sz * 1.95, WHITE); k.cyl(0.13, 0.16, 0.1, sx * 1.95, 0.05, sz * 1.95, CONC); k.bar(sx * 1.95, 2.6, sz * 1.95, sx * 2.9, 0.02, sz * 2.9, 0.012, CREAM, 'lit'); k.box(0.06, 0.2, 0.06, sx * 2.9, 0.08, sz * 2.9, WOOD2); }
    roof(k, 4.2, 4.2, 2.65, 1.75, col, CREAM); k.cyl(0.03, 0.03, 0.6, 0, 4.6, 0, 0xd8a63a); k.cloth([0.03, 4.6, 0], [0.6, 4.7, 0.05], [0.6, 4.72, 0.05], [0.03, 4.88, 0], col);
    for (let i = 0; i < 6; i++) { const x0 = -1.95 + i * 0.65, z = -1.93 - (i % 2) * 0.05, z2 = -1.93 - ((i + 1) % 2) * 0.05; k.cloth([x0, 0.05, z], [x0 + 0.65, 0.05, z2], [x0 + 0.65, 2.6, z2], [x0, 2.6, z], i % 2 ? CREAM : col); }
    for (const s of [-1, 1]) { k.box(1.5, 0.05, 0.7, s * 0.9, 0.78, -1.1, WOOD); for (const x of [-0.65, 0.65]) for (const z of [-0.28, 0.28]) k.box(0.05, 0.76, 0.05, s * 0.9 + x, 0.38, -1.1 + z, DARK, { b: 0 }); }
    k.cyl(0.13, 0.1, 0.24, 0, 2.5, 0, WARM, { seg: 8, m: 'glow' }); k.bar(0, 2.6, 0, 0, 3.6, 0, 0.012, DARK, 'lit'); bulbs(k, -2.05, 2.05, 2.24, 2.12, 11, 0.04);
  },
  stage(k: Kit, col: number) {
    k.box(8, 0.12, 5, 0, 0.94, 0, 0x2b2320, { b: 0.03 }); for (let i = 0; i < 16; i++) k.box(0.49, 0.03, 4.9, -3.72 + i * 0.496, 1.01, 0, i % 3 ? 0x6d5140 : 0x7a5c48, { b: 0 });
    for (let i = 0; i < 12; i++) k.box(0.64, 0.86, 0.05, -3.66 + i * 0.665, 0.45, 2.46, i % 2 ? 0x17181c : 0x202228); k.box(8.05, 0.06, 0.07, 0, 0.95, 2.52, col);
    for (const s of [-1, 1]) {
      k.truss(s * 3.85, 1, -2.2, 4.6, 'y', 0.36, 0xc6ccd2); k.truss(s * 3.85, 1, 2.2, 4.6, 'y', 0.36, 0xc6ccd2); k.bar(s * 3.85, 5.6, -2.3, s * 3.85, 5.6, 2.3, 0.05, 0xc6ccd2);
      for (let j = 0; j < 3; j++) { k.box(0.95, 0.72, 0.7, s * 3.0, 1.4 + j * 0.75, 1.75, 0x191a1e, { b: 0.04 }); k.cyl(0.26, 0.26, 0.03, s * 3.0, 1.4 + j * 0.75, 2.11, 0x33363c, { rx: Math.PI / 2, seg: 18 }); k.cyl(0.1, 0.13, 0.05, s * 3.0, 1.4 + j * 0.75, 2.13, 0x8f959c, { rx: Math.PI / 2, m: 'metal' }); }
      k.box(0.7, 0.3, 0.45, s * 1.2, 1.17, 1.95, 0x191a1e, { rx: 0.5 }); for (let j = 0; j < 3; j++) k.box(1, 0.1, 0.32, s * 3.2, 0.72 - j * 0.3, 2.7 + j * 0.3, STEEL, { m: 'metal' });
    }
    k.truss(-4.05, 5.75, 2.2, 8.1, 'x', 0.36, 0xc6ccd2); k.truss(-4.05, 5.75, -2.2, 8.1, 'x', 0.36, 0xc6ccd2);
    k.cloth([-4.3, 5.95, 2.7], [4.3, 5.95, 2.7], [4.3, 6.6, -2.6], [-4.3, 6.6, -2.6], 0x23262c); k.box(8.6, 0.3, 0.06, 0, 5.98, 2.72, col);
    k.box(7.2, 3.6, 0.12, 0, 3.1, -2.3, 0x14151a); k.text(6.6, 2.4, 0, 3.4, -2.23, 'neon');
    const L: [number, number, number][] = [[2.6, 0.3, 1.4], [0.3, 1.6, 2.6], [2.6, 1.5, 0.3], [0.9, 0.4, 2.6], [0.4, 2.4, 0.9], [2.6, 0.5, 0.4]];
    for (let i = 0; i < 6; i++) { const x = -2.75 + i * 1.1; k.cyl(0.13, 0.17, 0.32, x, 5.42, 2.25, 0x15161a, { rx: 0.5 }); k.cyl(0.14, 0.14, 0.03, x, 5.27, 2.17, L[i], { rx: 0.5, m: 'glow' }); }
    k.cyl(0.015, 0.015, 1.3, 0, 1.68, 1.3, STEEL, { m: 'metal' }); k.cyl(0.14, 0.16, 0.03, 0, 1.04, 1.3, DARK); k.ball(0.055, 0, 2.36, 1.32, 0x9aa0a6);
  },
  desk(k: Kit, col: number) {
    k.box(2.1, 0.96, 0.75, 0, 0.5, 0, col, { b: 0.05 }); for (let i = 0; i < 6; i++) k.box(0.28, 0.72, 0.04, -0.82 + i * 0.328, 0.52, 0.385, CREAM, { b: 0.015 }); k.box(2.1, 0.12, 0.8, 0, 0.06, 0, DARK);
    k.box(2.3, 0.08, 0.92, 0, 1.02, 0, WOOD, { b: 0.025 }); k.box(1.98, 0.025, 0.03, 0, 0.95, 0.42, WARM, { m: 'glow', b: 0 });
    k.box(0.46, 0.13, 0.4, -0.55, 1.13, -0.05, 0x23262b); k.box(0.44, 0.32, 0.05, -0.55, 1.38, -0.05, 0x23262b, { rx: 0.25 }); k.box(0.38, 0.25, 0.015, -0.55, 1.38, -0.083, [0.25, 1.1, 1.5], { rx: 0.25, m: 'glow', b: 0 }); k.box(0.4, 0.09, 0.02, -0.55, 1.38, -0.018, 0x3a3f46, { rx: 0.25, b: 0 });
    k.box(0.12, 0.05, 0.2, 0.05, 1.09, 0.2, 0x23262b, { ry: 0.3 }); k.box(0.08, 0.02, 0.08, 0.05, 1.125, 0.17, [0.2, 1.6, 0.5], { ry: 0.3, m: 'glow', b: 0 });
    k.cyl(0.1, 0.08, 0.18, 0.5, 1.15, 0.1, 0x7fb7c9); for (let i = 0; i < 5; i++) k.ball(0.05, 0.46 + (i % 3) * 0.045, 1.25 + (i % 2) * 0.03, 0.07 + (i % 2) * 0.06, [0xe23b5a, 0xf0b429, 0x7fae2e][i % 3], { seg: 7 }); k.cyl(0.07, 0.09, 0.05, 0.82, 1.09, -0.1, 0xd8a63a, { m: 'metal' });
    k.cyl(0.22, 0.22, 0.09, -0.1, 0.72, -0.95, 0xa3322f); k.cyl(0.03, 0.03, 0.66, -0.1, 0.36, -0.95, STEEL, { m: 'metal' }); k.cyl(0.2, 0.24, 0.04, -0.1, 0.02, -0.95, DARK);
    for (const s of [-1, 1]) k.box(0.07, 1.4, 0.07, s * 1.02, 1.75, -0.32, DARK); k.box(2.2, 0.52, 0.09, 0, 2.42, -0.32, DARK, { b: 0.04 }); k.text(2.05, 0.42, 0, 2.42, -0.268);
  },
  floodlight(k: Kit, col: number) {
    k.box(1.1, 0.8, 1.9, 0, 0.85, 0, col, { b: 0.08 }); k.box(1.12, 0.1, 1.92, 0, 0.72, 0, DARK, { b: 0.02 }); for (let i = 0; i < 6; i++) k.box(0.03, 0.05, 0.7, 0.555, 0.88 + i * 0.05, -0.35, DARK, { b: 0 });
    k.box(0.4, 0.3, 0.02, 0.2, 0.95, 0.955, DARK); k.box(0.08, 0.05, 0.02, 0.1, 1.0, 0.97, [0.2, 2, 0.4], { m: 'glow', b: 0 }); k.box(0.08, 0.05, 0.02, 0.28, 1.0, 0.97, [2.2, 1.1, 0.1], { m: 'glow', b: 0 });
    k.box(0.9, 0.12, 1.8, 0, 0.42, 0, STEEL, { m: 'metal' }); for (const s of [-1, 1]) { k.wheel(s * 0.6, 0.32, 0, 0.32, 0.18); k.box(0.24, 0.05, 0.8, s * 0.62, 0.68, 0, DARK); for (const z of [-1, 1]) { k.bar(s * 0.45, 0.45, z * 0.85, s * 1.05, 0.06, z * 1.2, 0.03, STEEL); k.cyl(0.1, 0.12, 0.05, s * 1.05, 0.03, z * 1.2, DARK); } }
    k.bar(0, 0.42, 0.9, 0, 0.42, 1.75, 0.04, STEEL);
    k.cyl(0.085, 0.085, 2.4, 0, 2.4, -0.55, 0xd2d6da, { m: 'metal' }); k.cyl(0.06, 0.06, 2.4, 0, 4.6, -0.55, 0xd2d6da, { m: 'metal' }); k.box(1.9, 0.09, 0.09, 0, 5.75, -0.55, STEEL, { m: 'metal' });
    for (const y of [5.5, 6.05]) for (const s of [-1, 1]) { k.box(0.72, 0.42, 0.18, s * 0.52, y, -0.4, 0x1d1f23, { rx: 0.3, b: 0.03 }); k.box(0.62, 0.33, 0.03, s * 0.52, y - 0.03, -0.3, [2.8, 2.7, 2.4], { rx: 0.3, m: 'glow', b: 0 }); }
  },
};
export type PropKind = keyof typeof BUILDERS;
export const ACCENT: Record<PropKind, number> = { stall: 0xc8322f, sign: 0x1f7a6d, neon: 0xff3b8d, billboard: 0xe8a21c, gantry: 0xd8322a, gantrywide: 0xd8322a, tyres: 0xd8322a, barrier: 0xd8322a, cones: 0xf0621c, crates: WOOD, pallets: 0x2f6fc0, barrels: 0xc8432a, tank: 0x5f8fa8, sweeper: 0x2f9a5a, cart: 0x2f9a5a, trolley: 0xc8322f, lamp: 0x24332f, bench: 0x24332f, tent: 0x2d6fb5, stage: 0xe23b7a, desk: 0x1f5f6d, floodlight: 0xf0b01c };

export function buildProp(kind: PropKind, col: number): Built { const k = new Kit(); (BUILDERS[kind] as (k: Kit, c: number) => void)(k, col); return k.done(); }
