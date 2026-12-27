import * as THREE from 'three';

/**
 * PalmArt - street palms with feathered, arching fronds, a few dry ones hanging down, and a ringed trunk with a root foot and a fibre
 * collar (off: ?leaves=0). Same trunk line, height and crown place as before; two meshes per batch as before.
 *
 * Rest state (S3945): this module builds no scene objects of its own - no sign, ring, board
 * or plaza prop - it only exports palm geometry/textures for Vegetation's shared instancing,
 * so nothing piles up at any front. There is no front, run, pay or hours to gate here.
 */
const TOP = 8, LEAN = 0.9, SIZE = 256;
const lcg = (seed: number) => { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
const geo = (p: number[], n: number[], u: number[], c: number[]) => { const g = new THREE.BufferGeometry(); for (const [k, a, s] of [['position', p, 3], ['normal', n, 3], ['uv', u, 2], ['color', c, 3]] as const) g.setAttribute(k, new THREE.Float32BufferAttribute(a, s)); return g; };
/** straight alpha, colour carried on under the holes (else the smaller mip levels get dark rims); rows flipped for uv */
function dataTex(c: CanvasRenderingContext2D, w: number, h: number, under: number[], name: string) {
  const src = c.getImageData(0, 0, w, h).data, out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, o = ((h - 1 - y) * w + x) * 4, a = src[i + 3]; for (let k = 0; k < 3; k++) out[o + k] = a > 40 ? src[i + k] : under[k]; out[o + 3] = a; }
  const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.name = name;
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 4; t.needsUpdate = true; return t;
}
let fTex: THREE.DataTexture | null = null, tTex: THREE.DataTexture | null = null;

/** one feather frond, foot at the bottom, light grey-green: the vertex colours tint it */
export function palmFrondTexture(): THREE.DataTexture {
  if (fTex) return fTex;
  const cv = document.createElement('canvas'); cv.width = SIZE; cv.height = SIZE * 2; const c = cv.getContext('2d')!, R = lcg(17), M = SIZE / 2, H = SIZE * 2;
  for (let i = 0; i < 46; i++) for (const d of [-1, 1]) {
    const t = 0.1 + (i + R() * 0.5) / 46 * 0.88, y = H * (1 - t), l = 120 * Math.min(1, 0.45 + t * 2.4) * Math.pow(Math.max(0.02, 1 - t), 0.42) * (0.86 + R() * 0.16), a = 0.42 + 0.55 * t + (R() - 0.5) * 0.14, k = 0.72 + 0.3 * R();
    const ex = M + d * Math.cos(a) * l, ey = Math.max(2, y - Math.sin(a) * l), mx = M + d * Math.cos(a) * l * 0.5, my = y - Math.sin(a) * l * 0.62 - 3, w = 10.5 * (1 - 0.4 * t);
    const g = c.createLinearGradient(M, y, ex, ey), q = (v: number) => Math.min(255, v * k) | 0; g.addColorStop(0, `rgb(${q(190)},${q(202)},${q(150)})`); g.addColorStop(0.75, `rgb(${q(222)},${q(232)},${q(184)})`); g.addColorStop(1, `rgb(${q(236)},${q(222)},${q(168)})`);
    c.fillStyle = g; c.beginPath(); c.moveTo(M, y + w * 0.5); c.quadraticCurveTo(mx, my + w * 0.6, ex, ey); c.quadraticCurveTo(mx, my - w * 0.6, M, y - w * 0.6); c.fill();
  }
  c.strokeStyle = 'rgb(214,206,150)'; c.lineCap = 'round'; for (let i = 0; i < 16; i++) { c.lineWidth = 9 * (1 - i / 17) + 1.5; c.beginPath(); c.moveTo(M, H * (1 - i / 16)); c.lineTo(M, H * (1 - (i + 1) / 16) + 8); c.stroke(); }
  return (fTex = dataTex(c, SIZE, H, [176, 186, 142], 'palm-frond'));
}
/** ringed, fibrous trunk; repeats upwards */
export function palmTrunkTexture(): THREE.DataTexture {
  if (tTex) return tTex;
  const W = 64, H = 128, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d')!, R = lcg(29);
  c.fillStyle = 'rgb(196,190,180)'; c.fillRect(0, 0, W, H);
  for (let i = 0; i < 420; i++) { const v = 150 + R() * 90 | 0; c.fillStyle = `rgba(${v},${v - 5},${v - 14},.5)`; c.fillRect(R() * W, R() * H, 1 + R() * 1.5, 4 + R() * 12); }
  for (let i = 0; i < 6; i++) { const y = (i + 0.5) * H / 6 + (R() - 0.5) * 9; for (let x = 0; x < W; x += 2) { const j = Math.sin(x / W * Math.PI * 4 + i) * 1.4; c.fillStyle = 'rgba(96,86,74,.5)'; c.fillRect(x, y + j, 2, 2.6); c.fillStyle = 'rgba(226,220,210,.35)'; c.fillRect(x, y + j + 2.6, 2, 2); } }
  tTex = dataTex(c, W, H, [180, 170, 160], 'palm-trunk'); tTex.wrapS = tTex.wrapT = THREE.RepeatWrapping; return tTex;
}
/** level 0 near, 1 middle, 2 far */
export function palmTrunkGeo(level: 0 | 1 | 2): THREE.BufferGeometry {
  const prof: [number, number, number][] = [[-0.1, 0.4, 0.55], [0.3, 0.28, 0.75], [1.1, 0.235, 0.95], [3, 0.205, 1], [5, 0.18, 1], [6.9, 0.165, 0.95], [7.35, 0.235, 0.62], [7.8, 0.225, 0.5], [8.25, 0.1, 0.42]]; // height, radius, tone
  const pr = level === 0 ? prof : level === 1 ? [prof[0], prof[2], prof[5], prof[6], prof[8]] : [prof[0], prof[4], prof[8]], n = [9, 5, 3][level], p: number[] = [], N: number[] = [], u: number[] = [], c: number[] = [];
  const v = (i: number, k: number) => { const [y, r, t] = pr[i], a = -k / n * Math.PI * 2, x0 = LEAN * (Math.max(0, y) / TOP) ** 2, f = y > 7 ? 1 : 0; p.push(x0 + Math.cos(a) * r, y, Math.sin(a) * r); N.push(Math.cos(a), i === 0 ? 0.3 : 0, Math.sin(a)); u.push(k / n * 2, y / 1.5); c.push(0.34 * t * (1 + 0.1 * f), 0.295 * t, 0.24 * t * (1 - 0.4 * f)); };
  for (let i = 0; i < pr.length - 1; i++) for (let k = 0; k < n; k++) for (const [e, f] of [[i, k], [i + 1, k], [i + 1, k + 1], [i, k], [i + 1, k + 1], [i, k + 1]]) v(e, f);
  const g = geo(p, N, u, c); // outside must be the front face
  const P = g.attributes.position, ax = P.getX(1) - P.getX(0), az = P.getZ(1) - P.getZ(0), ay = P.getY(1) - P.getY(0), bx = P.getX(2) - P.getX(0), by = P.getY(2) - P.getY(0), bz = P.getZ(2) - P.getZ(0);
  if ((ay * bz - az * by) * N[0] + (ax * by - ay * bx) * N[2] < 0) for (const a of Object.values(g.attributes) as THREE.BufferAttribute[]) for (let i = 0; i < a.count; i += 3) for (let k = 0; k < a.itemSize; k++) { const q = a.getComponent(i + 1, k); a.setComponent(i + 1, k, a.getComponent(i + 2, k)); a.setComponent(i + 2, k, q); }
  return g;
}
/** crown: young fronds stand up, old ones arch down, a few dry ones hang against the trunk */
export function palmCrownGeo(level: 0 | 1 | 2): THREE.BufferGeometry {
  const R = lcg(41), count = [19, 11, 7][level], segs = [4, 2, 2][level], fold = level === 0, wide = [0.8, 0.95, 1.2][level], p: number[] = [], N: number[] = [], u: number[] = [], c: number[] = [];
  for (let f = 0; f < count; f++) {
    const q = (f + 0.5) / count, dry = level === 0 && f >= count - 3, yaw = f * 2.39996 + (R() - 0.5) * 0.3, len = (dry ? 2.3 : 3.15 + 0.5 * Math.sin(q * Math.PI)) * (0.92 + R() * 0.16), lift = dry ? -1.05 : 1.2 - 1.45 * q + (R() - 0.5) * 0.15, bow = dry ? 0.45 : 1.15 + 0.5 * R();
    const ca = Math.cos(yaw), sa = Math.sin(yaw), w = wide * (dry ? 0.7 : 1), tw = (R() - 0.5) * 0.35, tone = 0.8 + 0.4 * R(), col = dry ? [0.3, 0.2, 0.09] : [0.15 * tone + 0.05 * q, 0.27 * tone, 0.07 * tone];
    const line: [number, number, number][] = []; let d = 0.08, y = TOP + 0.12 - 0.25 * q;
    for (let s = 0; s <= segs; s++) { const a = lift - bow * (s / segs) ** 1.3 * 1.25; line.push([d, y, a]); const b = lift - bow * ((s + 0.5) / segs) ** 1.3 * 1.25; d += Math.cos(b) * len / segs; y += Math.sin(b) * len / segs; }
    // across: rachis high, both sides fall
    const at = (s: number, e: number) => { const [dd, yy, a] = line[s], side = e * w * 0.86, dn = fold ? -Math.abs(e) * w * 0.42 : -0.2 * w; const px = dd - Math.sin(a) * dn, py = yy + Math.cos(a) * dn + e * w * tw; const nx = -Math.sin(a) * 0.55 + 0.25, ny = 0.9; return { p: [LEAN + ca * px - sa * side, py, sa * px + ca * side], n: [ca * nx - sa * e * 0.35, ny, sa * nx + ca * e * 0.35], u: [(e + 1) / 2, s / segs], k: (0.5 + 0.55 * Math.min(1, s / segs * 1.6)) * (e === 0 ? 1.1 : 1) }; };
    const cols = fold ? [-1, 0, 1] : [-1, 1];
    for (let s = 0; s < segs; s++) for (let k = 0; k < cols.length - 1; k++) { const A = at(s, cols[k]), B = at(s, cols[k + 1]), C = at(s + 1, cols[k + 1]), D = at(s + 1, cols[k]); for (const v of [A, B, C, A, C, D]) { p.push(...v.p); const l = Math.hypot(...v.n); N.push(v.n[0] / l, v.n[1] / l, v.n[2] / l); u.push(...v.u); c.push(col[0] * v.k * 0.78, col[1] * v.k * 0.78, col[2] * v.k * 0.78); } }
  }
  return geo(p, N, u, c);
}
