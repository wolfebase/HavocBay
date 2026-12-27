import * as THREE from 'three';
import { Kit, BUILDERS, chamferBox, type Built, type O, type PropKind } from './PropKitModels';
import { S } from './PropSurface';

/**
 * PropKitArt - the props of PropKit.ts as real objects (off: ?heroprops=0, then the plain ones in PropKitModels.ts are used).
 * Same names, sizes, front and text places. ArtKit translates the old builders (muted paint, wood, canvas, concrete); the
 * street props seen most have their own builder here. `far` builds the cheap version that PropKit shows beyond ~40 m.
 * A surface code travels in the length of the normal (see PropSurface.ts).
 */
type V3 = [number, number, number];
const PINE = 0x9c7b56, OLD = 0x7f6849, DARKW = 0x5d4733, GALV = 0x8d9296, INK = 0x2a2d31, CANVAS = 0xd8ccb3, BONE = 0xd9d8d1, CONC = 0x97948c, RUB = 0x1b1c1e, CARD = 0xa58863;
const WARM: V3 = [2.4, 1.6, 0.75];
/** colours of the old builders and what they are made of */
const OLD_COL = new Map<number, [number, number]>([
  [0xa9784a, [PINE, S.wood]], [0x86592f, [DARKW, S.wood]], [0xb98a58, [0xa78862, S.wood]], [0xbd915f, [0xa38560, S.wood]], [0x6d5140, [0x5b483b, S.wood]], [0x7a5c48, [0x665144, S.wood]],
  [0xf4ead6, [CANVAS, S.metalPaint]], [0xf2f2ee, [BONE, S.metalPaint]], [0xa8a69f, [CONC, S.concrete]], [0x17181a, [RUB, S.rubber]], [0x2a2e34, [INK, S.metalPaint]], [0xc59a66, [CARD, S.plain]], [0xe4cf9f, [0xb9a57e, S.plain]],
]);
const _c = new THREE.Color(), _hsl = { h: 0, s: 0, l: 0 }, _v = new THREE.Vector3();

/** pure screen colours to the paint you see on a street */
export function mute(hex: number): number {
  _c.set(hex).getHSL(_hsl, THREE.SRGBColorSpace);
  if (_hsl.s < 0.12) return hex;
  const yellow = _hsl.h > 0.09 && _hsl.h < 0.2 ? 0.06 : 0;
  return _c.setHSL(_hsl.h, _hsl.s * (_hsl.s > 0.5 ? 0.7 : 0.86), Math.min(0.58, _hsl.l * (0.87 - yellow)), THREE.SRGBColorSpace).getHex();
}
const shade = (hex: number, k: number) => _c.set(hex).multiplyScalar(k).getHex();
const rnd = (i: number) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

class ArtKit extends Kit {
  constructor(public far = false) { super(); }
  /** surface of the parts that follow (0 = from the colour) */
  mat = 0;
  /** what painted parts are: tidy, or chipped and rusty */
  paint: number = S.metalPaint;
  /** colours come from an old builder: mute the unknown ones */
  raw = false;

  override add(src: THREE.BufferGeometry, x: number, y: number, z: number, col: number | V3, o: O & { s?: number } = {}) {
    let s = o.s ?? this.mat, c = col;
    if (typeof c === 'number' && o.m !== 'glow') {
      const known = OLD_COL.get(c);
      if (known) { c = known[0]; if (!s) s = known[1]; } else if (this.raw) c = mute(c);
      if (!s) s = o.m === 'metal' ? S.plain : S.metalPaint;
      if (s === S.metalPaint) s = this.paint;
    }
    const g = src.index ? src.toNonIndexed() : src; if (g !== src) src.dispose();
    let u: Float32Array | null = null;
    if (s === S.wood) {                                                     // place across the plank, for the grain
      g.computeBoundingBox(); const d = g.boundingBox!.getSize(_v).toArray(), p = g.attributes.position, long = d.indexOf(Math.max(...d)), a = (long + 1) % 3, b = (long + 2) % 3;
      const off = (d[a] + d[b]) / 2; u = new Float32Array(p.count); for (let i = 0; i < p.count; i++) u[i] = Math.min(1.85, Math.max(0, p.getComponent(i, a) + p.getComponent(i, b) + off));
    }
    super.add(g, x, y, z, c, o);
    if (o.m === 'glow') return;
    const l = this.parts[o.m ?? 'lit'], done = l[l.length - 1], n = done.attributes.normal, k = done.attributes.color, p = done.attributes.position;
    for (let i = 0; i < n.count; i++) {
      const len = u ? S.wood + u[i] : s, ao = (0.8 + 0.2 * Math.min(1, Math.max(0, p.getY(i) / 0.5))) / (0.62 + 0.38 * Math.min(1, Math.max(0, p.getY(i) / 0.7)));
      n.setXYZ(i, n.getX(i) * len, n.getY(i) * len, n.getZ(i) * len); k.setXYZ(i, k.getX(i) * ao, k.getY(i) * ao, k.getZ(i) * ao);
    }
  }
  override box(w: number, h: number, d: number, x: number, y: number, z: number, col: number | V3, o: O & { s?: number } = {}) {
    if (this.far) { if (Math.max(w, h, d) < 0.16 && o.m !== 'glow') return; this.add(new THREE.BoxGeometry(w, h, d), x, y, z, col, o); return; }
    super.box(w, h, d, x, y, z, col, o);
  }
  override cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, col: number | V3, o: O & { s?: number } = {}) {
    if (this.far && Math.max(rt, rb, h) < 0.13 && o.m !== 'glow') return;
    super.cyl(rt, rb, h, x, y, z, col, this.far ? { ...o, seg: Math.max(rt, rb) > 0.5 ? 10 : 5 } : o);
  }
  override ball(r: number, x: number, y: number, z: number, col: number | V3, o: O = {}) {
    if (this.far) { if (r > 0.04) this.add(new THREE.OctahedronGeometry(r), x, y, z, col, o); return; }
    super.ball(r, x, y, z, col, o);
  }
  override ring(r: number, t: number, x: number, y: number, z: number, col: number, o: O = {}) { if (!this.far) super.ring(r, t, x, y, z, col, o); }
  override bar(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, r: number, col: number, m: 'lit' | 'metal' = 'metal') {
    if (!this.far) { super.bar(x0, y0, z0, x1, y1, z1, r, col, m); return; }
    const v = new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0), l = v.length(); if (r < 0.02 && l < 1.2) return;
    const g = new THREE.CylinderGeometry(r * 1.2, r * 1.2, l, 3, 1, true); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.normalize()));
    this.add(g, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, col, { m });
  }
  override cloth(a: number[], b: number[], c: number[], d: number[], col: number) { const m = this.mat; this.mat = S.canvas; super.cloth(a, b, c, d, OLD_COL.get(col)?.[0] ?? col); this.mat = m; }

  /** turned part: points [radius, height, colour, surface] from the foot up; the colour belongs to the band above its point */
  lathe(pts: [number, number, number?, number?][], x: number, y: number, z: number, o: { seg?: number; m?: 'lit' | 'metal'; ry?: number; tilt?: number; arc?: [number, number] } = {}) {
    const n = Math.max(3, this.far ? Math.min(6, o.seg ?? 14) : o.seg ?? 14), [a0, a1] = o.arc ?? [0, Math.PI * 2];
    let col = pts[0][2] ?? GALV, s = pts[0][3] ?? S.metalPaint, pos: number[] = [], nor: number[] = [];
    const flush = () => { if (!pos.length) return; const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); this.add(g, x, y, z, col, { ry: o.ry, rz: o.tilt, m: o.m, s }); pos = []; nor = []; };
    for (let i = 0; i < pts.length - 1; i++) {
      const [r0, y0, c, q] = pts[i], [r1, y1] = pts[i + 1];
      if ((c !== undefined && c !== col) || (q !== undefined && q !== s)) { flush(); col = c ?? col; s = q ?? s; }
      const dr = r1 - r0, dy = y1 - y0, l = Math.hypot(dr, dy) || 1, nr = dy / l, ny = -dr / l;
      for (let k = 0; k < n; k++) {
        const A = a0 + (a1 - a0) * k / n, B = a0 + (a1 - a0) * (k + 1) / n, sa = Math.sin(A), ca = Math.cos(A), sb = Math.sin(B), cb = Math.cos(B);
        const p = (r: number, yy: number, sn: number, cs: number) => { pos.push(r * sn, yy, r * cs); nor.push(nr * sn, ny, nr * cs); };
        if (r0 > 1e-4) { p(r0, y0, sa, ca); p(r0, y0, sb, cb); p(r1, y1, sb, cb); }
        if (r1 > 1e-4) { p(r0, y0, sa, ca); p(r1, y1, sb, cb); p(r1, y1, sa, ca); }
      }
    }
    flush();
  }
  /** hanging cloth: f(u, v) gives the point, smooth folds, both sides; col per column */
  sheet(nu: number, nv: number, f: (u: number, v: number) => V3, col: (i: number, j: number) => number, up = 1, s: number = S.canvas) {
    const P = (u: number, v: number) => new THREE.Vector3(...f(u, v)), e = 0.004;
    const N = (u: number, v: number) => { const a = P(Math.min(1, u + e), v).sub(P(Math.max(0, u - e), v)), b = P(u, Math.min(1, v + e)).sub(P(u, Math.max(0, v - e))); return a.cross(b).normalize().multiplyScalar(up); };
    const by = new Map<number, [number[], number[]]>();
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const c = col(i, j); let e2 = by.get(c); if (!e2) by.set(c, (e2 = [[], []]));
      const q = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => ({ p: P(a / nu, b / nv), n: N(a / nu, b / nv) }));
      for (const k of up > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) { e2[0].push(q[k].p.x, q[k].p.y, q[k].p.z); e2[1].push(q[k].n.x, q[k].n.y, q[k].n.z); }
    }
    for (const [c, [p, n]] of by) for (const side of [1, -1]) {
      const pp = p.slice(), nn = n.map((v) => v * side);
      if (side < 0) for (let i = 0; i < pp.length; i += 9) for (let k = 0; k < 3; k++) { [pp[i + k], pp[i + 3 + k]] = [pp[i + 3 + k], pp[i + k]]; [nn[i + k], nn[i + 3 + k]] = [nn[i + 3 + k], nn[i + k]]; }
      if (side < 0) for (let i = 0; i < pp.length; i++) pp[i] += nn[i] * 0.006;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nn, 3));
      this.add(g, 0, 0, 0, side > 0 ? c : shade(c, 0.62), { s });
    }
  }
  /** outline [z, y] (counter-clockwise seen from +x) pulled along x; colour and surface per outline edge */
  beam(out: [number, number][], x0: number, x1: number, look: (edge: number) => [number, number], caps = true) {
    out.forEach((a, i) => {
      const b = out[(i + 1) % out.length], [c, s] = look(i), g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([x0, a[1], a[0], x1, a[1], a[0], x1, b[1], b[0], x0, a[1], a[0], x1, b[1], b[0], x0, b[1], b[0]], 3)); g.computeVertexNormals(); this.n -= 1; this.add(g, 0, 0, 0, c, { s });
    });
    if (caps) for (const sd of [-1, 1]) {
      const sh = new THREE.Shape(out.map(([z, y]) => new THREE.Vector2(-z * sd, y))), g = new THREE.ShapeGeometry(sh); g.rotateY(sd * Math.PI / 2); this.add(g, sd < 0 ? x0 : x1, 0, 0, look(-1)[0], { s: look(-1)[1] });
    }
  }
  plank(w: number, h: number, d: number, x: number, y: number, z: number, col: number, o: O = {}) { this.box(w, h, d, x, y, z, shade(col, 0.86 + 0.26 * rnd(this.n + w * 7)), { b: 0.008, ...o, s: S.wood }); }
  /** boards of a crate in its own frame, turned as a whole */
  at(ry: number, x: number, y: number, z: number) {
    const cs = Math.cos(ry), sn = Math.sin(ry);
    return (w: number, h: number, d: number, px: number, py: number, pz: number, col: number, rz = 0, rx = 0, s: number = S.wood, b = 0) => {
      if (this.far && Math.min(Math.max(w, h), Math.max(h, d)) < 0.1) return;
      const g = b && !this.far ? chamferBox(w, h, d, b) : new THREE.BoxGeometry(w, h, d); if (rz || rx) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, 0, rz)));
      this.add(g, x + px * cs + pz * sn, y + py, z - px * sn + pz * cs, s === S.wood ? shade(col, 0.84 + 0.3 * rnd(this.n * 1.7)) : col, { ry, s });
    };
  }
}

function crate(k: ArtKit, s: number, x: number, y: number, z: number, ry: number, col = PINE, boards = k.far ? 2 : 4, frame = col) {
  const p = k.at(ry, x, y, z), h = s / 2, t = s * 0.085, th = s * 0.026, n = boards, gap = s * 0.012, bh = (s - 0.02) / n;
  p(s * 0.88, s * 0.9, s * 0.88, 0, h, 0, 0x2a2119, 0, 0, S.plain);
  for (const f of [-1, 1]) for (let i = 0; i < n; i++) { const py = 0.01 + bh * (i + 0.5); p(s - th * 4, bh - gap, th, 0, py, f * (h - th * 1.5), col); p(th, bh - gap, s - th * 4, f * (h - th * 1.5), py, 0, col); }
  for (let i = 0; i < n; i++) p(s - th * 2, th, (s - th * 2) / n - gap, 0, s - th * 1.5, -h + th + (s - th * 2) / n * (i + 0.5), col);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { p(t, s, th, sx * (h - t / 2), h, sz * (h - th / 2), shade(frame, 0.9), 0, 0, S.wood, 0.005); p(th, s, t, sx * (h - th / 2), h, sz * (h - t / 2 - th / 2), shade(frame, 0.9), 0, 0, S.wood, 0.005); }
  for (const f of [-1, 1]) for (const yy of [t / 2, s - t / 2]) { p(s - 2 * t, t, th, 0, yy, f * (h - th / 2), shade(frame, 0.95)); p(th, t, s - 2 * t, f * (h - th / 2), yy, 0, shade(frame, 0.95)); }
  if (k.far) return;
  for (const f of [-1, 1]) { p(s * 1.02, t * 0.9, th * 0.8, 0, h, f * (h - th * 0.55), shade(col, 0.88), 0.72 * f); p(th * 0.8, t * 0.9, s * 1.02, f * (h - th * 0.55), h, 0, shade(col, 0.88), 0, 0.72 * f); }
}
function drum(k: ArtKit, x: number, z: number, col: number, y = 0, ry = 0) {
  const r = 0.283, R = 0.296, q = S.worn;
  k.lathe(k.far ? [[r, 0, col, q], [r, 0.88], [r - 0.03, 0.87, shade(col, 0.8)], [0, 0.87]] : [[r - 0.01, 0, col, q], [R, 0.012], [R, 0.03], [r, 0.045], [r, 0.27], [R, 0.29], [R, 0.305], [r, 0.325], [r, 0.565], [R, 0.585], [R, 0.6], [r, 0.62], [r, 0.845], [R, 0.86], [R, 0.885], [r - 0.012, 0.885, shade(col, 0.75)], [r - 0.022, 0.86], [0, 0.862]], x, y, z, { seg: 16 });
  if (k.far) return;
  k.lathe([[r + 0.003, 0.35, 0xc9c4b4, S.canvas], [r + 0.003, 0.54]], x, y, z, { seg: 4, arc: [ry - 0.45, ry + 0.45] });
  k.lathe([[r + 0.005, 0.485, 0x9a3a28, S.canvas], [r + 0.005, 0.525]], x, y, z, { seg: 4, arc: [ry - 0.41, ry + 0.41] }); k.lathe([[r + 0.005, 0.38, 0x3a3a38, S.canvas], [r + 0.005, 0.39]], x, y, z, { seg: 4, arc: [ry - 0.36, ry + 0.1] }); k.lathe([[r + 0.005, 0.42, 0x3a3a38, S.canvas], [r + 0.005, 0.43]], x, y, z, { seg: 4, arc: [ry - 0.36, ry + 0.3] });
  k.cyl(0.035, 0.04, 0.03, x + 0.16, y + 0.875, z, GALV, { seg: 8, m: 'metal' }); k.cyl(0.02, 0.022, 0.025, x - 0.17, y + 0.872, z + 0.05, GALV, { seg: 6, m: 'metal' });
}
function tyre(k: ArtKit, x: number, y: number, z: number, paint: number, open: boolean) {
  const q = paint ? S.worn : S.rubber, c = paint || 0x222326, d = 0x191a1b, h = 0.205;
  k.lathe(open ? [[0.2, 0.02, d, S.rubber], [0.3, 0, c, q], [0.335, 0.035], [0.34, h / 2], [0.335, h - 0.035], [0.3, h], [0.235, h - 0.012], [0.2, h - 0.03, d, S.rubber], [0.2, 0.02]]
    : [[0.27, 0.004, c, q], [0.3, 0], [0.335, 0.035], [0.34, h / 2], [0.335, h - 0.035], [0.3, h], [0.27, h - 0.004]], x, y, z, { seg: 18 });
  if (!k.far) for (const yy of [0.075, 0.13]) k.lathe([[0.3405, yy - 0.004, d, S.rubber], [0.341, yy + 0.004]], x, y, z, { seg: 18 });
}
function bulbs(k: ArtKit, x0: number, x1: number, y: number, z: number, n: number, sag: number) {
  let px = x0, py = y + 0.05;
  for (let i = 1; i <= n; i++) { const t = i / n, x = x0 + (x1 - x0) * t, yy = y + 0.05 - sag * 4 * t * (1 - t); if (!k.far) k.bar(px, py, z, x, yy, z, 0.005, INK, 'lit'); px = x; py = yy; const u = (i - 0.5) / n; if (k.far && i % 2) continue; k.add(new THREE.OctahedronGeometry(0.036, k.far ? 0 : 1), x0 + (x1 - x0) * u, y - sag * 4 * u * (1 - u), z, WARM, { m: 'glow' }); }
}

/** builders that replace the old ones */
const ART: Partial<Record<PropKind, (k: ArtKit, col: number) => void>> = {
  cones(k, col) {
    for (let i = 0; i < 5; i++) {
      const x = -3 + i * 1.5, ry = ((i * 3) % 5 - 2) * 0.13, c = shade(col, 0.88 + 0.2 * rnd(i + 3)), w = 0xe4e2da, dz = (rnd(i) - 0.5) * 0.04;
      k.box(0.4, 0.035, 0.4, x, 0.0175, dz, RUB, { ry, b: 0.012, s: S.rubber });
      if (k.far) { k.lathe([[0.15, 0.035, c, S.plain], [0.108, 0.26, w, S.retro], [0.084, 0.38, c, S.plain], [0.066, 0.47, w, S.retro], [0.054, 0.53, c, S.plain], [0.028, 0.7], [0, 0.7]], x, 0, dz, { seg: 6 }); continue; }
      k.lathe([[0.178, 0.033, c, S.plain], [0.168, 0.05], [0.142, 0.075], [0.107, 0.25], [0.11, 0.252, w, S.retro], [0.085, 0.385], [0.081, 0.387, c, S.plain], [0.0655, 0.468], [0.068, 0.47, w, S.retro], [0.0555, 0.535], [0.052, 0.537, c, S.plain], [0.03, 0.69], [0.024, 0.705], [0.018, 0.705], [0.014, 0.62, 0x15110f]], x, 0, dz, { seg: 14, tilt: i === 3 ? 0.03 : 0 });
    }
  },
  barrier(k, col) {
    // jersey profile, painted face over bare concrete foot
    const o: [number, number][] = [[0.3, 0], [0.3, 0.075], [0.135, 0.32], [0.085, 0.885], [0.06, 0.92], [-0.06, 0.92], [-0.085, 0.885], [-0.135, 0.32], [-0.3, 0.075], [-0.3, 0]], n = 6, L = 1.4, w = 0xd6d3c8;
    for (let i = 0; i < n; i++) {
      const a = -L + 0.02 + i * (2 * L - 0.04) / n, b = a + (2 * L - 0.04) / n, c = i % 2 ? w : col;
      k.beam(o, a, b, (e) => (e >= 2 && e <= 6 ? [c, S.concPaint] : [CONC, S.concrete]), false);
    }
    for (const s of [-1, 1]) k.beam(o.map(([z, y]) => [z * 0.93, 0.02 + y * 0.96] as [number, number]), s < 0 ? -L : L - 0.02, s < 0 ? -L + 0.02 : L, () => [shade(CONC, 0.88), S.concrete]);
    for (const x of [-0.7, 0.7]) for (const s of [-1, 1]) k.box(0.32, 0.07, 0.02, x, 0.036, s * 0.293, 0x1d1c1b, { b: 0, s: S.concrete });
    for (const x of [-1.05, 0, 1.05]) for (const s of [-1, 1]) { k.box(0.17, 0.1, 0.014, x, 0.74, s * 0.104, INK, { b: 0, rx: s * -0.088 }); k.box(0.14, 0.07, 0.016, x, 0.74, s * 0.107, [1.5, 0.62, 0.08], { m: 'glow', b: 0, rx: s * -0.088 }); }
    for (const s of [-1, 1]) { const x = s * 0.95; if (k.far) k.bar(x - 0.07, 0.99, 0, x + 0.07, 0.99, 0, 0.02, GALV); else k.add(new THREE.TorusGeometry(0.08, 0.013, 5, 9, Math.PI), x, 0.985, 0, 0x6d5a4c, { m: 'metal' }); for (const e of [-1, 1]) k.bar(x + e * 0.08, 0.9, 0, x + e * 0.08, 0.99, 0, 0.013, 0x6d5a4c); }
    for (const s of [-1, 1]) for (const y of [0.35, 0.65]) k.box(0.03, 0.05, 0.1, s * 1.405, y, 0, 0x59524b, { m: 'metal', b: 0 });
  },
  tyres(k, col) {
    const P: [number, number, number][] = [[0, 0, 5], [0.69, 0.06, 4], [-0.68, 0.1, 4], [0.33, 0.61, 3], [-0.36, 0.63, 2]];
    P.forEach(([x, z, n], s) => { for (let i = 0; i < n; i++) tyre(k, x + ((i * 5 + s) % 3 - 1) * 0.02, i * 0.206, z + ((i * 3 + s) % 3 - 1) * 0.02, i === n - 1 ? col : i === n - 2 ? BONE : 0, i === n - 1); });
  },
  crates(k) { crate(k, 0.95, -0.55, 0, 0, 0.06, OLD); crate(k, 0.95, 0.5, 0, -0.08, -0.1, PINE); crate(k, 0.8, -0.1, 0.95, -0.05, 0.35, 0x8d7352); crate(k, 0.55, 0.45, 0, 0.85, 0.5, 0xa38763); },
  pallets(k, col) {
    const pal = (y: number, x: number, z: number, ry: number) => {
      const p = k.at(ry, x, y, z); if (k.far) { p(1.2, 0.022, 1, 0, 0.133, 0, OLD); p(1.2, 0.1, 0.1, 0, 0.06, -0.45, OLD); p(1.2, 0.1, 0.1, 0, 0.06, 0.45, OLD); return; }
      for (let i = 0; i < 3; i++) { p(1.2, 0.02, 0.1, 0, 0.012, -0.45 + i * 0.45, OLD); for (let j = 0; j < 3; j++) p(0.1, 0.078, 0.1, -0.55 + j * 0.55, 0.06, -0.45 + i * 0.45, DARKW); }
      for (let j = 0; j < 3; j++) p(0.1, 0.02, 1, -0.55 + j * 0.55, 0.108, 0, OLD); for (let i = 0; i < 6; i++) p(1.2, 0.02, i % 2 ? 0.095 : 0.14, 0, 0.128, -0.43 + i * 0.172, i % 3 ? 0x94795a : OLD);
    };
    for (let i = 0; i < 6; i++) pal(i * 0.142, -0.75, 0, ((i * 7) % 5 - 2) * 0.03);
    pal(0, 0.75, 0, 0.05);
    if (k.far) { k.box(1.1, 1.05, 0.9, 0.75, 0.665, 0, CARD, { s: S.plain }); return; }
    for (let y = 0; y < 3; y++) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      const v = y * 4 + i * 2 + j, x = 0.47 + i * 0.558 + (rnd(v) - 0.5) * 0.02, yy = 0.312 + y * 0.35, z = -0.23 + j * 0.458, f = j ? 1 : -1;
      k.box(0.545, 0.342, 0.445, x, yy, z, shade(CARD, 0.86 + 0.24 * rnd(v + 9)), { b: 0.012, s: S.plain }); k.box(0.547, 0.05, 0.447, x, yy + 0.148, z, 0xb7a27a, { b: 0, s: S.plain });
      k.box(0.16, 0.11, 0.004, x + (rnd(v + 2) - 0.5) * 0.2, yy - 0.04, z + f * 0.225, 0xd8d6cd, { b: 0, s: S.plain }); if (v % 2) k.box(0.05, 0.06, 0.005, x - 0.18, yy - 0.05, z + f * 0.225, 0x35322d, { b: 0, s: S.plain });
    }
    for (const x of [0.42, 1.08]) k.box(0.032, 1.056, 0.925, x, 0.669, 0, col, { b: 0, s: S.canvas }); k.box(1.125, 1.056, 0.02, 0.75, 0.669, 0, col, { b: 0, s: S.canvas });
  },
  barrels(k, col) { drum(k, -0.32, 0, col, 0, 0.3); drum(k, 0.33, 0.08, 0x3d5c70, 0, 0.1); drum(k, 0.02, -0.55, col, 0, 2); drum(k, 0.05, -0.1, 0x3a3d3e, 0.89, -0.4); },
  stall(k, col) {
    // counter: weathered boards on a frame, plank top, shelf behind
    for (let i = 0; i < 4; i++) k.plank(3.04, 0.04, 0.27, 0, 1.0, -0.17 + i * 0.28, i % 2 ? PINE : OLD);
    if (k.far) { k.plank(2.9, 0.86, 0.05, 0, 0.53, 0.72, OLD); for (const s of [-1, 1]) k.plank(0.05, 0.86, 0.9, s * 1.44, 0.53, 0.25, DARKW); }
    else { for (let i = 0; i < 14; i++) k.plank(0.2, 0.86 + rnd(i) * 0.02, 0.028, -1.36 + i * 0.209, 0.53, 0.715, i % 3 ? OLD : 0x8c7352, { b: 0 }); for (const s of [-1, 1]) for (let i = 0; i < 4; i++) k.plank(0.028, 0.86, 0.215, s * 1.45, 0.53, -0.08 + i * 0.222, OLD, { b: 0 }); }
    k.plank(3.02, 0.09, 0.05, 0, 0.13, 0.745, DARKW); k.plank(2.9, 0.03, 0.7, 0, 0.42, 0.2, DARKW);
    for (const s of [-1, 1]) { k.plank(0.08, 2.62, 0.08, s * 1.53, 1.31, 0.79, DARKW); k.plank(0.08, 2.98, 0.08, s * 1.53, 1.49, -0.85, DARKW); k.plank(0.05, 0.05, 1.75, s * 1.53, 2.62, -0.03, DARKW, { rx: 0.17 }); if (!k.far) { k.plank(0.05, 0.62, 0.05, s * 1.3, 2.38, 0.79, DARKW, { rz: s * -0.8 }); } k.plank(3.5, 0.05, 0.05, 0, s > 0 ? 2.62 : 3.0, s > 0 ? 1.16 : -0.95, DARKW); }
    // awning: cloth sags between the rafters, valance hangs in soft waves
    const n = 9, w = 3.5, cream = CANVAS;
    k.sheet(k.far ? n : n * 2, k.far ? 1 : 4, (u, v) => [-w / 2 + u * w, 2.64 + v * 0.42 - 0.075 * Math.sin(Math.PI * v) * (0.55 + 0.45 * Math.abs(Math.cos(Math.PI * u * 2))), 1.2 - v * 2.2], (i) => (Math.floor(i / (k.far ? 1 : 2)) % 2 ? cream : col));
    k.sheet(k.far ? n : n * 4, k.far ? 1 : 2, (u, v) => { const b = Math.abs(Math.sin(Math.PI * u * n)); return [-w / 2 + u * w, 2.64 - v * (0.21 + 0.07 * Math.sqrt(b)), 1.2 + 0.02 * Math.sin(u * 40) * v + 0.012 * Math.sin(u * 97 + 1) * v]; }, (i) => (Math.floor(i / (k.far ? 1 : 4)) % 2 ? cream : col), -1);
    // fruit in shallow trays
    const goods = [[0xc46a28, 0xb85a20], [0x7d8f3c, 0x91993f], [0x9c2b22, 0xb03a28], [0xc79d3a, 0xb98f35]];
    for (let b = 0; b < 4; b++) {
      const cx = -1.09 + b * 0.727, top = (z: number) => 1.115 + (0.42 - z) * 0.31;
      k.plank(0.68, 0.025, 0.64, cx, 1.1, 0.4, DARKW, { rx: 0.3 });
      for (const s of [-1, 1]) { k.plank(0.022, 0.1, 0.66, cx + s * 0.335, 1.14, 0.4, PINE, { rx: 0.3, b: 0 }); k.plank(0.68, 0.1, 0.022, cx, 1.14 - s * 0.096, 0.4 + s * 0.315, PINE, { rx: 0.3, b: 0 }); }
      if (k.far) { k.box(0.6, 0.1, 0.56, cx, 1.16, 0.4, goods[b][0], { rx: 0.3, s: S.plain }); continue; }
      for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) { const v = b * 20 + i * 4 + j, r = 0.066 + 0.012 * rnd(v), z = 0.17 + j * 0.15 + (rnd(v + 5) - 0.5) * 0.02, g = new THREE.SphereGeometry(r, 7, 3, rnd(v) * 6, Math.PI * 2, 0, Math.PI * 0.62); fruit(k, g, cx - 0.25 + i * 0.125 + (j % 2) * 0.03 - 0.012, top(z) + 0.045 + 0.02 * rnd(v + 1), z, shade(goods[b][v % 2], 0.85 + 0.3 * rnd(v + 3))); }
      k.box(0.14, 0.1, 0.008, cx + 0.12, 1.2, 0.735, 0xdedbd0, { b: 0, rx: -0.15, s: S.plain }); k.box(0.08, 0.03, 0.01, cx + 0.12, 1.21, 0.737, 0x35322d, { b: 0, rx: -0.15, s: S.plain });
    }
    crate(k, 0.5, -1.1, 0, -0.45, 0.2, OLD); crate(k, 0.42, 1.1, 0, -0.5, -0.3, PINE);
    bulbs(k, -1.7, 1.7, 2.3, 1.1, 10, 0.05);
    k.plank(1.92, 0.46, 0.035, 0, 0.55, 0.765, 0x3f342a); k.text(1.8, 0.36, 0, 0.55, 0.803);
  },
  tent(k, col) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const x = sx * 1.95, z = sz * 1.95; k.box(0.055, 2.66, 0.055, x, 1.36, z, GALV, { b: 0.01 }); k.box(0.17, 0.02, 0.17, x, 0.01, z, GALV, { b: 0 }); k.box(0.3, 0.14, 0.2, x + sx * 0.02, 0.09, z, 0x4a4338, { b: 0.04, s: S.canvas });
      k.bar(x, 2.6, z, sx * 2.9, 0.02, sz * 2.9, 0.007, CANVAS, 'lit'); k.box(0.03, 0.2, 0.03, sx * 2.9, 0.08, sz * 2.9, GALV, { b: 0, rz: sx * 0.3 });
    }
    for (const s of [-1, 1]) { k.bar(-1.95, 2.62, s * 1.95, 1.95, 2.62, s * 1.95, 0.02, GALV, 'lit'); k.bar(s * 1.95, 2.62, -1.95, s * 1.95, 2.62, 1.95, 0.02, GALV, 'lit'); }
    const at = (side: number, a: number, r: number, y: number): V3 => (side === 0 ? [a, y, r] : side === 1 ? [r, y, -a] : side === 2 ? [-a, y, -r] : [-r, y, a]), n = 6, m = k.far ? 1 : 2;
    const c = (i: number) => (Math.floor(i / m) % 2 ? CANVAS : col);
    for (let s = 0; s < 4; s++) {
      k.sheet(n * m, k.far ? 2 : 5, (u, v) => { const r = 2.1 * (1 - v) + 0.04 * v, q = u * 2 - 1, sag = Math.sin(Math.PI * v) * 0.24 + 0.05 * (1 - q * q) * (1 - v); return at(s, q * r, r, 2.68 + 1.75 * v ** 1.12 - sag * (1 - 0.35 * q * q) - 0.03 * Math.abs(Math.sin(u * Math.PI * n)) * v * (1 - v)); }, c);
      k.sheet(k.far ? n : n * 4, 1, (u, v) => { const q = u * 2 - 1; return at(s, q * 2.1, 2.1 + 0.025 * Math.sin(u * 31 + s) * v, 2.68 - 0.05 * (1 - q * q) - v * (0.25 + 0.06 * Math.sqrt(Math.abs(Math.sin(Math.PI * u * n))))); }, (i) => (Math.floor(i / (k.far ? 1 : 4)) % 2 ? CANVAS : col), -1);
    }
    k.cyl(0.03, 0.045, 0.62, 0, 4.6, 0, GALV); k.sheet(k.far ? 1 : 4, 1, (u, v) => [0.03 + u * 0.55, 4.66 + v * 0.22 * (1 - u * 0.85) - u * 0.05, 0.05 * Math.sin(u * 5)], () => col);
    // back wall hangs in folds
    k.sheet(k.far ? 6 : 30, 1, (u, v) => [-1.95 + u * 3.9, 0.06 + v * 2.55, -1.93 - (0.045 * Math.sin(u * 47) + 0.02 * Math.sin(u * 91 + 1)) * (1.2 - v)], (i) => (Math.floor(i / (k.far ? 1 : 5)) % 2 ? CANVAS : col), 1);
    for (const s of [-1, 1]) { for (let i = 0; i < 3; i++) k.plank(1.5, 0.03, 0.225, s * 0.9, 0.78, -1.1 + (i - 1) * 0.235, PINE); for (const x of [-0.65, 0.65]) { k.bar(s * 0.9 + x, 0.76, -1.36, s * 0.9 + x, 0.01, -0.84, 0.018, INK, 'lit'); k.bar(s * 0.9 + x, 0.76, -0.84, s * 0.9 + x, 0.01, -1.36, 0.018, INK, 'lit'); } }
    k.cyl(0.13, 0.1, 0.24, 0, 2.5, 0, WARM, { seg: 8, m: 'glow' }); k.bar(0, 2.6, 0, 0, 3.6, 0, 0.012, INK, 'lit'); bulbs(k, -2.05, 2.05, 2.24, 2.0, 11, 0.04);
  },
  sign(k, col) {
    for (const s of [-1, 1]) {
      const x = s * 1.14; k.lathe([[0.2, 0, CONC, S.concrete], [0.19, 0.07], [0.15, 0.1], [0, 0.1]], x, 0, 0, { seg: 10 }); k.box(0.16, 0.014, 0.16, x, 0.107, 0, GALV, { m: undefined, b: 0 });
      k.lathe([[0.045, 0.1, INK], [0.045, 2.5], [0.054, 2.5], [0.054, 2.55], [0.03, 2.59], [0, 2.6]], x, 0, 0, { seg: 10 }); for (const y of [1.35, 2.13]) k.box(0.05, 0.05, 0.14, x, y, 0.02, GALV, { b: 0 });
    }
    k.box(2.4, 1.06, 0.045, 0, 1.75, 0.03, col, { b: 0.012 }); k.box(2.42, 1.08, 0.02, 0, 1.75, -0.005, GALV, { b: 0 });
    for (const s of [-1, 1]) { k.box(2.42, 0.035, 0.07, 0, 1.75 + s * 0.53, 0.035, INK, { b: 0.008 }); k.box(0.035, 1.08, 0.07, s * 1.195, 1.75, 0.035, INK, { b: 0.008 }); }
    k.box(2.27, 0.85, 0.012, 0, 1.75, 0.058, INK, { b: 0 });
    if (!k.far) for (const x of [-1.155, 1.155]) for (const y of [-0.47, 0.47]) k.cyl(0.013, 0.013, 0.012, x, 1.75 + y, 0.058, GALV, { rx: Math.PI / 2, seg: 6 });
    for (const x of [-0.75, 0.75]) k.bar(x, 2.28, 0, x, 2.42, 0.2, 0.012, INK, 'lit'); k.box(2.0, 0.05, 0.1, 0, 2.41, 0.22, INK, { b: 0.015 }); k.box(1.9, 0.015, 0.05, 0, 2.38, 0.225, WARM, { m: 'glow', b: 0 });
    k.text(2.24, 0.82, 0, 1.75, 0.094);
  },
  bench(k, col) {
    for (let i = 0; i < 5; i++) k.plank(1.8, 0.035, 0.08, 0, 0.462 - (i === 0 ? 0.008 : 0) + (i > 2 ? 0 : 0), 0.215 - i * 0.096, i % 2 ? PINE : 0x8b6c4b);
    for (let i = 0; i < 4; i++) k.plank(1.8, 0.08, 0.03, 0, 0.6 + i * 0.105, -0.262 - i * 0.034, i % 2 ? 0x8b6c4b : PINE, { rx: -0.31 });
    // cast ends: curved leg, seat rail, back strap, arm rest
    const arc = (x: number, p: [number, number][], r: number) => { for (let i = 0; i < p.length - 1; i++) k.bar(x, p[i][1], p[i][0], x, p[i + 1][1], p[i + 1][0], r, col, 'lit'); };
    for (const x of [-0.72, 0, 0.72]) {
      arc(x, [[0.29, 0.02], [0.25, 0.09], [0.22, 0.24], [0.24, 0.42], [-0.22, 0.42], [-0.28, 0.56], [-0.4, 0.98]], 0.022); arc(x, [[-0.33, 0.02], [-0.28, 0.1], [-0.2, 0.26], [-0.22, 0.42]], 0.022); arc(x, [[0.22, 0.2], [0, 0.29], [-0.21, 0.2]], 0.014);
      k.box(0.06, 0.02, 0.1, x, 0.01, 0.29, col); k.box(0.06, 0.02, 0.1, x, 0.01, -0.33, col); if (x) arc(x, [[0.24, 0.42], [0.27, 0.56], [0.24, 0.66], [0.12, 0.69], [-0.32, 0.68]], 0.02);
    }
  },
  lamp(k, col) {
    k.lathe([[0.25, 0, col], [0.25, 0.05], [0.2, 0.1], [0.19, 0.26], [0.205, 0.28], [0.2, 0.31], [0.14, 0.36], [0.11, 0.5], [0.125, 0.52], [0.125, 0.56], [0.075, 0.62], [0.062, 1.1], [0.075, 1.12], [0.075, 1.16], [0.058, 1.18], [0.045, 2.88], [0.075, 2.94], [0.075, 2.98], [0.045, 3.0], [0.05, 3.06], [0.135, 3.1], [0.135, 3.13], [0, 3.13]], 0, 0, 0, { seg: 12 });
    if (!k.far) for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; k.bar(Math.sin(a) * 0.066, 0.64, Math.cos(a) * 0.066, Math.sin(a) * 0.05, 2.8, Math.cos(a) * 0.05, 0.008, col, 'lit'); }
    k.bar(-0.3, 2.78, 0, 0.3, 2.78, 0, 0.016, col, 'lit'); for (const s of [-1, 1]) k.ball(0.032, s * 0.315, 2.78, 0, 0x8f7a48, { seg: 7 });
    k.cyl(0.165, 0.1, 0.42, 0, 3.34, 0, [2.2, 1.6, 0.85], { seg: 6, m: 'glow' });
    for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2, b = (i + 1) / 6 * Math.PI * 2, p = (t: number, r: number, y: number): V3 => [Math.sin(t) * r, y, Math.cos(t) * r]; k.bar(...p(a, 0.105, 3.12), ...p(a, 0.18, 3.56), 0.011, col, 'lit'); if (!k.far) { k.bar(...p(a, 0.18, 3.56), ...p(b, 0.18, 3.56), 0.012, col, 'lit'); k.bar(...p(a, 0.142, 3.34), ...p(b, 0.142, 3.34), 0.006, col, 'lit'); } }
    k.lathe([[0.235, 3.56, col], [0.24, 3.575], [0.12, 3.66], [0.075, 3.72], [0.08, 3.735], [0.03, 3.77], [0.035, 3.79], [0.02, 3.83], [0, 3.85]], 0, 0, 0, { seg: 12 });
  },
};
/** smooth fruit: keeps the round normals of the sphere */
function fruit(k: ArtKit, g: THREE.BufferGeometry, x: number, y: number, z: number, col: number) { k.add(g, x, y, z, col, { s: S.plain }); }

/** which props keep the colour they are given (light tubes) */
const PURE = new Set<PropKind>(['neon']);
const WORN = new Set<PropKind>(['tank', 'floodlight', 'sweeper']);
export function artProp(kind: PropKind, col: number, far = false): Built {
  const k = new ArtKit(far), art = ART[kind], c = !art || PURE.has(kind) ? col : mute(col);
  k.raw = !art && !PURE.has(kind);
  if (WORN.has(kind)) k.paint = S.worn;
  (art ?? (BUILDERS[kind] as unknown as (k: ArtKit, c: number) => void))(k, c);
  return k.done();
}

/** single pieces at real size (foot at y 0) for features that move or throw their own: see PropInst.ts */
export type Single = 'cone' | 'crate' | 'barrel' | 'barrier' | 'pallet' | 'tyre' | /** same sizes and origins as SharedInst's plain 'cone', 'box' and 'pole', pale: they take colours */ 'coneUnit' | 'crateUnit' | 'barrelUnit';
const SINGLE: Record<Single, (k: ArtKit, c?: number) => void> = {
  cone(k, c = 0xb9502a) {
    const w = 0xe4e2da; k.box(0.4, 0.035, 0.4, 0, 0.0175, 0, RUB, { b: 0.012, s: S.rubber });
    k.lathe([[0.176, 0.033, c, S.plain], [0.142, 0.075], [0.107, 0.25], [0.11, 0.252, w, S.retro], [0.084, 0.386], [0.081, 0.387, c, S.plain], [0.068, 0.47, w, S.retro], [0.0555, 0.535], [0.052, 0.537, c, S.plain], [0.024, 0.705], [0, 0.705]], 0, 0, 0, { seg: 10 });
  },
  coneUnit(k) { SINGLE.cone(k, 0xffffff); },
  crateUnit(k) { k.far = true; crate(k, 1, 0, -0.5, 0, 0, 0xe2dacb, 4, 0xb3a68f); },
  barrelUnit(k) { SINGLE.barrel(k, 0xe8e8e4); },
  crate(k) { k.far = true; crate(k, 1, 0, 0, 0, 0, OLD); },
  barrel(k, c = 0x8a8f94) { const q = S.worn; k.lathe([[0.283, 0, c, q], [0.296, 0.02], [0.283, 0.045], [0.283, 0.27], [0.296, 0.298], [0.283, 0.325], [0.283, 0.565], [0.296, 0.593], [0.283, 0.62], [0.296, 0.885], [0.262, 0.862, shade(c, 0.8)], [0, 0.862]], 0, 0, 0, { seg: 14 }); },
  barrier(k) { k.far = true; ART.barrier!(k, 0x9c3226); },
  pallet(k) {
    for (let i = 0; i < 3; i++) k.plank(1.2, 0.1, 0.09, 0, 0.055, -0.45 + i * 0.45, DARKW);
    for (let i = 0; i < 6; i++) k.plank(1.2, 0.022, i % 2 ? 0.095 : 0.14, 0, 0.122, -0.43 + i * 0.172, i % 3 ? 0x94795a : OLD);
  },
  tyre(k) { tyre(k, 0, 0, 0, 0, true); },
};
export function artSingle(kind: Single): Built { const k = new ArtKit(false); SINGLE[kind](k); return k.done(); }
