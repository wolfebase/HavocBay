import * as THREE from 'three';

/**
 * ModelKit - build a detailed hero model in code and still pay ONE draw call for the body.
 *  - Kit collects parts (lofted hulls, tubes, wings, boxes) into one indexed geometry: position, normal, uv, colour.
 *  - One atlas per paint scheme: painted hull areas on top, a strip of 16 plain swatches at the bottom (rubber, chrome, lens ...).
 *    A plain part points its uv at a swatch and takes its tint from the vertex colour.
 *  - The atlas is three small textures: colour (alpha = cut-out windows), packed (R clear coat, G roughness, B metalness), glow.
 * Everything made here is meant to be cached and shared by all copies of a model.
 */

/** swatch strip: name -> [clear coat, roughness, metalness, glow] */
export const SWATCH = {
  paint: [1, 0.32, 0.25, 0], satin: [0.25, 0.5, 0.2, 0], rubber: [0, 0.92, 0, 0], plastic: [0, 0.62, 0, 0],
  steel: [0, 0.38, 0.85, 0], chrome: [0, 0.12, 1, 0], fabric: [0, 0.95, 0, 0], leather: [0.1, 0.6, 0, 0],
  lens: [1, 0.12, 0.1, 0.9], screen: [0.6, 0.25, 0, 0.55], soot: [0, 0.8, 0.5, 0], glassy: [1, 0.08, 0.3, 0],
  skin: [0, 0.65, 0, 0], brake: [0, 0.45, 0.9, 0], dim: [0.5, 0.3, 0, 0.18], black: [0, 0.9, 0, 0],
} as const;
export type Swatch = keyof typeof SWATCH;
const SW_KEYS = Object.keys(SWATCH) as Swatch[];
/** the strip takes the lowest eighth of the atlas (canvas y 0.875..1) */
export const STRIP = 0.875;
export function swatchUv(s: Swatch): [number, number] { return [(SW_KEYS.indexOf(s) + 0.5) / 16, (1 - STRIP) / 2]; }

export interface Station { z: number; y: number; w: number; t: number; b: number; n?: number }

/** monotone cubic through the station values: smooth hull, no overshoot */
function pchip(xs: number[], ys: number[]) {
  const n = xs.length, d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  return (x: number) => {
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = Math.min(1, Math.max(0, (x - xs[i]) / h)), t2 = t * t, t3 = t2 * t;
    return ys[i] * (2 * t3 - 3 * t2 + 1) + h * m[i] * (t3 - 2 * t2 + t) + ys[i + 1] * (3 * t2 - 2 * t3) + h * m[i + 1] * (t3 - t2);
  };
}

/** a hull: cross-sections (super-ellipses) along z. Stations run from the nose (largest z) to the tail. */
export class Hull {
  readonly z0: number; readonly z1: number;
  private f: Record<'y' | 'w' | 't' | 'b' | 'n', (z: number) => number>;
  constructor(readonly st: Station[]) {
    this.z0 = st[0].z; this.z1 = st[st.length - 1].z;
    const xs = st.map((s) => -s.z);
    const mk = (k: 'y' | 'w' | 't' | 'b' | 'n') => { const g = pchip(xs, st.map((s) => s[k] ?? 2)); return (z: number) => g(-z); };
    this.f = { y: mk('y'), w: mk('w'), t: mk('t'), b: mk('b'), n: mk('n') };
  }
  /** a = 0 keel, PI/2 left (+x), PI top, 3PI/2 right */
  point(z: number, a: number, inset: number, out: THREE.Vector3) {
    const f = this.f, n = f.n(z), e = 2 / n, s = Math.sin(a), c = -Math.cos(a);
    const w = Math.max(0.001, f.w(z) - inset), h = Math.max(0.001, (c > 0 ? f.t(z) : f.b(z)) - inset);
    return out.set(w * Math.sign(s) * Math.abs(s) ** e, f.y(z) + h * Math.sign(c) * Math.abs(c) ** e, z);
  }
  /** the angle (0..PI, left side) where the skin has height y */
  angleAt(z: number, y: number) {
    const f = this.f, q = y - f.y(z), h = q > 0 ? f.t(z) : f.b(z), k = Math.min(1, Math.abs(q) / Math.max(1e-4, h));
    return Math.acos(-Math.sign(q) * k ** (f.n(z) / 2));
  }
  top(z: number) { return this.f.y(z) + this.f.t(z); }
  width(z: number) { return this.f.w(z); }
}

export interface Area { x: number; y: number; w: number; h: number } // in atlas fractions, y down like the canvas

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _n = new THREE.Vector3();
const _m = new THREE.Matrix4(), _nm = new THREE.Matrix3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _col = new THREE.Color();

export interface At { p?: [number, number, number]; r?: [number, number, number]; s?: [number, number, number] }

export class Kit {
  private P: number[] = []; private N: number[] = []; private U: number[] = []; private C: number[] = []; private I: number[] = [];
  /** detail 1 = desktop, about 0.55 = phone */
  constructor(readonly detail = 1) {}
  seg(n: number, min = 4) { return Math.max(min, Math.round(n * this.detail)); }

  /** a plain part: any geometry, one swatch, one tint. Mirrored parts (negative scale) are turned right side out. */
  add(g: THREE.BufferGeometry, sw: Swatch, tint: number, at: At = {}, shade?: (x: number, y: number, z: number) => number) {
    _m.compose(_p.set(...(at.p ?? [0, 0, 0])), _q.setFromEuler(_e.set(...(at.r ?? [0, 0, 0]))), _s.set(...(at.s ?? [1, 1, 1])));
    _nm.getNormalMatrix(_m);
    const flip = _m.determinant() < 0, pa = g.attributes.position, na = g.attributes.normal, o = this.P.length / 3, uv = swatchUv(sw);
    _col.set(tint);
    for (let i = 0; i < pa.count; i++) {
      _a.fromBufferAttribute(pa, i).applyMatrix4(_m); _n.fromBufferAttribute(na, i).applyMatrix3(_nm).normalize();
      const k = shade ? shade(_a.x, _a.y, _a.z) : 1;
      this.P.push(_a.x, _a.y, _a.z); this.N.push(_n.x, _n.y, _n.z); this.U.push(uv[0], uv[1]); this.C.push(_col.r * k, _col.g * k, _col.b * k);
    }
    const ix = g.index, cnt = ix ? ix.count : pa.count;
    for (let i = 0; i < cnt; i += 3) {
      const a = ix ? ix.getX(i) : i, b = ix ? ix.getX(i + 1) : i + 1, c = ix ? ix.getX(i + 2) : i + 2;
      this.I.push(o + a, o + (flip ? c : b), o + (flip ? b : c));
    }
    g.dispose();
    return this;
  }
  /** the same part on both sides (x and -x) */
  pair(mk: () => THREE.BufferGeometry, sw: Swatch, tint: number, at: At = {}) {
    this.add(mk(), sw, tint, at);
    const p = at.p ?? [0, 0, 0], r = at.r ?? [0, 0, 0], s = at.s ?? [1, 1, 1];
    // mirror in x: rotate about x as is, y and z the other way round
    this.add(mk(), sw, tint, { p: [-p[0], p[1], p[2]], r: [r[0], -r[1], -r[2]], s: [-s[0], s[1], s[2]] });
    return this;
  }
  /** skin of a hull. area = where it lives in the atlas (null: plain swatch). keep = drop quads outside the test. */
  hull(h: Hull, area: Area | null, o: { along?: number; around?: number; inset?: number; inside?: boolean; nose?: number; tint?: number; sw?: Swatch; keep?: (z: number, y: number) => boolean; shade?: (p: THREE.Vector3, n: THREE.Vector3) => number } = {}) {
    const M = this.seg(o.along ?? 48, 10), K = this.seg(o.around ?? 32, 10) & ~1, inset = o.inset ?? 0, base = this.P.length / 3, uv0 = swatchUv(o.sw ?? 'paint');
    _col.set(o.tint ?? 0xffffff);
    // stations: closer together where the hull curves in at the ends
    const zs: number[] = [];
    for (let i = 0; i <= M; i++) { const t = i / M; zs.push(h.z0 + (h.z1 - h.z0) * (o.nose ? t ** o.nose : t * 0.72 + 0.28 * (0.5 - 0.5 * Math.cos(Math.PI * t)))); }
    const L = h.z0 - h.z1, eps = 0.012, r = (z: number) => Math.min(h.z0, Math.max(h.z1, z));
    for (let i = 0; i <= M; i++) for (let j = 0; j <= K; j++) {
      const z = zs[i], a = (j / K) * Math.PI * 2;
      h.point(z, a, inset, _a);
      h.point(r(z - eps), a, inset, _b); h.point(r(z + eps), a, inset, _c); _b.sub(_c); // towards the tail
      h.point(z, a + 0.05, inset, _c); h.point(z, a - 0.05, inset, _d); _c.sub(_d);
      _n.crossVectors(_b, _c);
      if (_n.lengthSq() < 1e-12) _n.set(0, 0, i < M / 2 ? 1 : -1); else _n.normalize();
      const k = o.shade ? o.shade(_a, _n) : 1;
      if (o.inside) _n.negate();
      this.P.push(_a.x, _a.y, _a.z); this.N.push(_n.x, _n.y, _n.z); this.C.push(_col.r * k, _col.g * k, _col.b * k);
      if (area) this.U.push(area.x + area.w * ((h.z0 - z) / L), 1 - (area.y + area.h * (1 - j / K))); else this.U.push(uv0[0], uv0[1]);
    }
    for (let i = 0; i < M; i++) for (let j = 0; j < K; j++) {
      const a = base + i * (K + 1) + j, b = a + 1, c = a + K + 1, d = c + 1;
      if (o.keep) { const y = (this.P[a * 3 + 1] + this.P[d * 3 + 1]) / 2, z = (this.P[a * 3 + 2] + this.P[d * 3 + 2]) / 2; if (!o.keep(z, y)) continue; }
      if (o.inside) this.I.push(a, b, c, b, d, c); else this.I.push(a, c, b, b, c, d);
    }
    return this;
  }
  /** a flat wall across a hull, facing the nose */
  wall(h: Hull, z: number, inset: number, sw: Swatch, tint: number) {
    const K = this.seg(28, 12), pos = [0, h.point(z, Math.PI / 2, 0, _a).y, z], nor = [0, 0, 1], idx: number[] = [];
    for (let j = 0; j <= K; j++) { h.point(z, (j / K) * Math.PI * 2, inset, _a); pos.push(_a.x, _a.y, _a.z); nor.push(0, 0, 1); if (j) idx.push(0, j, j + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
    return this.add(g, sw, tint);
  }
  /** a wing / fin / blade: aerofoil sections. Each section: leading edge point, chord (towards -z), thickness, and the plane it lies across ('x' = a flat wing along x, 'y' = an upright fin). */
  wing(secs: { p: [number, number, number]; c: number; th: number }[], up: 'x' | 'y', area: Area | null, tint: number, sw: Swatch = 'paint', o: { box?: [number, number, number, number]; tintAt?: (k: number) => number | null } = {}) {
    const prof: [number, number][] = []; const K = this.seg(9, 5);
    for (let i = 0; i <= K; i++) { const t = 0.5 - 0.5 * Math.cos((Math.PI * i) / K); prof.push([t, 2.6 * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4) * 1.9]); }
    const ring = [...prof.map(([t, h]) => [t, h]), ...prof.slice(1, -1).reverse().map(([t, h]) => [t, -h])], R = ring.length, uv0 = swatchUv(sw);
    const pt = (s: (typeof secs)[0], q: number[], out: THREE.Vector3) => { const h = q[1] * s.th * 0.5; return up === 'x' ? out.set(s.p[0], s.p[1] + h, s.p[2] - q[0] * s.c) : out.set(s.p[0] + h, s.p[1], s.p[2] - q[0] * s.c); };
    const g = new THREE.BufferGeometry(), pos: number[] = [], idx: number[] = [], uv: number[] = [], col: number[] = [];
    const put = (v: THREE.Vector3, k: number) => {
      pos.push(v.x, v.y, v.z);
      if (area && o.box) uv.push(area.x + area.w * ((o.box[0] - v.z) / (o.box[0] - o.box[1])), 1 - (area.y + area.h * (1 - (v.y - o.box[2]) / (o.box[3] - o.box[2])))); else uv.push(uv0[0], uv0[1]);
      _col.set(o.tintAt?.(k) ?? tint); col.push(_col.r, _col.g, _col.b);
    };
    secs.forEach((s, k) => ring.forEach((q) => put(pt(s, q, _a), k)));
    const right = up === 'x' ? secs[1].p[0] > secs[0].p[0] : secs[1].p[1] < secs[0].p[1];
    for (let k = 0; k < secs.length - 1; k++) for (let i = 0; i < R; i++) { const a = k * R + i, b = k * R + ((i + 1) % R), c = a + R, d = b + R; if (right) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d); }
    for (const k of [0, secs.length - 1]) { // end caps
      const c0 = pos.length / 3; ring.forEach((q) => put(pt(secs[k], q, _a), k));
      for (let i = 1; i < R - 1; i++) { const fw = (k === 0) === right; if (fw) idx.push(c0, c0 + i + 1, c0 + i); else idx.push(c0, c0 + i, c0 + i + 1); }
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const o0 = this.P.length / 3, na = g.attributes.normal;
    for (let i = 0; i < pos.length / 3; i++) { this.P.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); this.N.push(na.getX(i), na.getY(i), na.getZ(i)); this.U.push(uv[i * 2], uv[i * 2 + 1]); this.C.push(col[i * 3], col[i * 3 + 1], col[i * 3 + 2]); }
    for (const i of idx) this.I.push(o0 + i);
    g.dispose();
    return this;
  }
  /** a bent tube through points */
  tube(pts: [number, number, number][], r: number, sw: Swatch, tint: number, seg = 16, round = 8) {
    const c = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
    return this.add(new THREE.TubeGeometry(c, this.seg(seg, 4), r, this.seg(round, 5), false), sw, tint);
  }
  get triangles() { return this.I.length / 3; }
  build(name: string) {
    const g = new THREE.BufferGeometry(); g.name = name;
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.U, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setIndex(this.P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.I, 1) : new THREE.Uint16BufferAttribute(this.I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    this.P = []; this.N = []; this.U = []; this.C = []; this.I = [];
    return g;
  }
}

export interface Atlas { map: THREE.CanvasTexture; packed: THREE.CanvasTexture; glow: THREE.CanvasTexture }
type Ctx = CanvasRenderingContext2D;

/** colour + packed + glow canvases in one go. paint(x, W, H): colour. pack(x, W, H): R clear coat, G roughness, B metalness on the hull areas. */
export function makeAtlas(name: string, W: number, H: number, paint: (x: Ctx, W: number, H: number) => void, pack?: (x: Ctx, W: number, H: number) => void): Atlas {
  const cv = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')!] as const; };
  const rgb = (a: number, b: number, c: number) => `rgb(${Math.round(a * 255)},${Math.round(b * 255)},${Math.round(c * 255)})`;
  const [c1, x1] = cv(W, H); paint(x1, W, H);
  x1.globalCompositeOperation = 'source-over'; x1.globalAlpha = 1; x1.fillStyle = '#fff'; x1.fillRect(0, STRIP * H, W, H);
  const w2 = W / 2, h2 = H / 2, [c2, x2] = cv(w2, h2), P = SWATCH.paint;
  x2.fillStyle = rgb(P[0], P[1], P[2]); x2.fillRect(0, 0, w2, h2); pack?.(x2, w2, h2);
  const w3 = 256, h3 = 128, [c3, x3] = cv(w3, h3); x3.fillStyle = '#000'; x3.fillRect(0, 0, w3, h3);
  SW_KEYS.forEach((k, i) => {
    const s = SWATCH[k];
    x2.fillStyle = rgb(s[0], s[1], s[2]); x2.fillRect((i * w2) / 16, STRIP * h2, w2 / 16 + 1, h2);
    x3.fillStyle = rgb(s[3], s[3], s[3]); x3.fillRect((i * w3) / 16, STRIP * h3, w3 / 16, h3);
  });
  const tex = (c: HTMLCanvasElement, n: string, srgb: boolean, an: number) => { const t = new THREE.CanvasTexture(c); t.name = name + n; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = an; t.userData.gpuOnly = t.userData.shared = true; /* the picture exists only on the GPU after the upload: evicted, it would come back black */ t.onUpdate = () => { c.width = c.height = 1; t.onUpdate = null; }; return t; }; // the canvas is not needed once it is on the GPU
  return { map: tex(c1, '-map', true, 8), packed: tex(c2, '-pack', false, 4), glow: tex(c3, '-glow', false, 1) };
}

/** draw helper: outlines given in model space (z, y) on the left (+x) side of a hull, mapped into its atlas area, mirrored for the right side */
export class HullPen {
  constructor(private x: Ctx, private h: Hull, private A: Area, private W: number, private H: number) {}
  xy(z: number, y: number, side: 1 | -1): [number, number] {
    const a = this.h.angleAt(z, y) / (Math.PI * 2), v = side > 0 ? a : 1 - a;
    return [(this.A.x + this.A.w * ((this.h.z0 - z) / (this.h.z0 - this.h.z1))) * this.W, (this.A.y + this.A.h * (1 - v)) * this.H];
  }
  path(pts: [number, number][], side: 1 | -1, close = true) {
    const x = this.x, n = pts.length; x.beginPath();
    for (let i = 0; i < (close ? n : n - 1); i++) {
      const [z0, y0] = pts[i], [z1, y1] = pts[(i + 1) % n], S = 12;
      for (let k = i === 0 ? 0 : 1; k <= S; k++) { const t = k / S, [px, py] = this.xy(z0 + (z1 - z0) * t, y0 + (y1 - y0) * t, side); if (i === 0 && k === 0) x.moveTo(px, py); else x.lineTo(px, py); }
    }
    if (close) x.closePath();
  }
  both(fn: (side: 1 | -1) => void) { fn(1); fn(-1); }
  /** pixels per metre along the hull */
  get ppm() { return (this.A.w * this.W) / (this.h.z0 - this.h.z1); }
}
