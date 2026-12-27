import * as THREE from 'three';
import { LEAF } from './TreeArt';

/**
 * PineArt - forest pines with drooping boughs instead of stacked cones (off: ?leaves=0). Every bough is one card with a painted needle
 * branch around a dark inside; unit tree as before (about 12 m high, 2.6 m half width, trunk foot at y 0). uv 0,0 is a plain colour.
 */
let tex: THREE.DataTexture | null = null;
const SIZE = 256;

/** needle branch from above: foot at the bottom middle, tip at the top */
export function pineTexture(): THREE.DataTexture {
  if (tex) return tex;
  const cv = document.createElement('canvas'); cv.width = cv.height = SIZE;
  const c = cv.getContext('2d')!; let s = 9; const R = () => ((s = (s * 16807) % 2147483647) / 2147483647), M = SIZE / 2; c.lineCap = 'round';
  const needles = (x0: number, y0: number, x1: number, y1: number, len: number, k: number) => {
    const l = Math.hypot(x1 - x0, y1 - y0), a = Math.atan2(y1 - y0, x1 - x0), n = Math.round(l / 1.7);
    c.strokeStyle = 'rgb(92,74,54)'; c.lineWidth = 2.4; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    for (let i = 0; i < n; i++) for (const d of [-1, 1]) {
      const t = (i + R()) / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, b = a + d * (0.55 + R() * 0.5), q = len * (0.75 + R() * 0.4) * (1 - 0.35 * t), v = k * (0.62 + 0.42 * R()) * (0.8 + 0.3 * t);
      c.strokeStyle = `rgb(${Math.min(255, 196 * v) | 0},${Math.min(255, 212 * v) | 0},${Math.min(255, 178 * v) | 0})`; c.lineWidth = 2; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(b) * q, y + Math.sin(b) * q); c.stroke();
    }
  };
  for (let i = 0; i < 13; i++) for (const d of [-1, 1]) { // side twigs, longest at a third of the way out
    const t = 0.05 + i / 13 * 0.88, y = SIZE - 4 - t * 236, l = 104 * Math.pow(1 - t, 0.75) * Math.min(1, 0.5 + t * 2.2) * (0.85 + R() * 0.25), a = 0.62 + R() * 0.16;
    needles(M, y, M + d * Math.cos(a) * l, y - Math.sin(a) * l, 15, 0.85 + R() * 0.25);
  }
  needles(M, SIZE - 2, M, 8, 16, 1.1);
  c.clearRect(0, SIZE - 15, 15, 15); c.fillStyle = 'rgb(158,166,142)'; c.fillRect(0, SIZE - 12, 12, 12);
  const src = c.getImageData(0, 0, SIZE, SIZE).data, out = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) { const i = (y * SIZE + x) * 4, o = ((SIZE - 1 - y) * SIZE + x) * 4, a = src[i + 3]; out[o] = a > 40 ? src[i] : 140; out[o + 1] = a > 40 ? src[i + 1] : 152; out[o + 2] = a > 40 ? src[i + 2] : 126; out[o + 3] = a; }
  tex = new THREE.DataTexture(out, SIZE, SIZE, THREE.RGBAFormat); tex.colorSpace = THREE.SRGBColorSpace; tex.name = 'pine-needles';
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = 4; tex.needsUpdate = true;
  return tex;
}

const GREEN = [0.085, 0.15, 0.075], BARK = [0.1, 0.07, 0.05], TOP = 12.4, FOOT = 1.7;
/** half width of the tree at height y */
const half = (y: number) => 2.75 * Math.pow(Math.max(0, (TOP - y) / (TOP - FOOT)), 0.82);

/** rows = whorls of boughs, per = boughs in the lowest one; 0 rows = only the plain cones (far away) */
export function pine(rows: number, per: number, sides: number, seed = 3): THREE.BufferGeometry {
  let s = seed; const R = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const p: number[] = [], n: number[] = [], u: number[] = [], c: number[] = [];
  const plain = (g: THREE.BufferGeometry, col: number[], k0: number, k1: number) => {
    const q = g.index ? g.toNonIndexed() : g, P = q.attributes.position, N = q.attributes.normal;
    for (let i = 0; i < P.count; i++) { const k = k0 + (k1 - k0) * P.getY(i) / TOP; p.push(P.getX(i), P.getY(i), P.getZ(i)); n.push(N.getX(i), N.getY(i), N.getZ(i)); u.push(0.02, 0.02); c.push(...col.map((v, j) => (v * k) / LEAF[j])); }
  };
  const w = rows ? 0.55 : 0.86; // inside: slim and dark under the boughs, the whole tree when there are none
  if (sides > 3) plain(new THREE.CylinderGeometry(0.13, 0.27, 3.6, 5, 1, true).translate(0, 1.8, 0), BARK, 1, 1);
  const cone = (y0: number, y1: number, k: number) => plain(new THREE.ConeGeometry(half(y0) * k, y1 - y0, sides, 1, true).translate(0, (y0 + y1) / 2, 0), GREEN, rows ? 0.22 : 0.4, rows ? 0.3 : 0.75);
  if (sides > 3) { cone(FOOT + 0.3, 7.6, w); cone(5.2, TOP - 0.5, w * 1.1); } else cone(FOOT, TOP, w);
  const quad = (A: number[][], N: number[][], k: number[], warm: number) => { for (const i of [0, 1, 2, 0, 2, 3]) { p.push(...A[i]); n.push(...N[i]); u.push([0.06, 0.94, 0.94, 0.06][i], [0, 0, 1, 1][i] * 0.94 + 0.05); const q = k[i]; c.push(GREEN[0] * 2 * q * (0.9 + warm * 0.3), GREEN[1] * 2 * q, GREEN[2] * 2 * q * (1.1 - warm * 0.3)); } };
  for (let r = 0; r < rows; r++) {
    const t = r / rows, y = FOOT + 0.7 + (TOP - FOOT - 1.6) * Math.pow(t, 0.92), m = Math.max(3, Math.round(per * (1 - t * 0.5))), a0 = r * 1.1 + R();
    for (let i = 0; i < m; i++) {
      const a = a0 + (i + (R() - 0.5) * 0.5) / m * Math.PI * 2, l = half(y) * (0.94 + R() * 0.24) + 0.15, drop = (0.85 + 0.35 * t) * l * (0.8 + 0.35 * R()), b = l * (rows > 7 ? 0.68 : 0.85) + 0.1, ca = Math.cos(a), sa = Math.sin(a), roll = (R() - 0.5) * 0.4, yy = y + 0.55 * drop + (R() - 0.5) * 0.4;
      const at = (d: number, v: number, h: number) => [ca * d - sa * v, h, sa * d + ca * v], out = (up: number, v: number) => { const e = new THREE.Vector3(ca * 0.9 - sa * v, up, sa * 0.9 + ca * v).normalize(); return [e.x, e.y, e.z]; }, g = (0.72 + 0.4 * t) * (0.82 + 0.36 * R()), warm = R();
      quad([at(0.05, -b, yy - b * roll), at(0.05, b, yy + b * roll), at(l, b, yy - drop + b * roll), at(l, -b, yy - drop - b * roll)], [out(0.35, -0.5), out(0.35, 0.5), out(0.75, 0.5), out(0.75, -0.5)], [g * 0.42, g * 0.42, g * 1.15, g * 1.15], warm);
    }
  }
  if (rows) for (const a of [0.4, 0.4 + Math.PI / 2]) { const x = Math.cos(a) * 0.62, z = Math.sin(a) * 0.62, N = [0, 0.8, 0.6]; quad([[-x, TOP - 2.5, -z], [x, TOP - 2.5, z], [x, TOP + 0.1, z], [-x, TOP + 0.1, -z]], [N, N, N, N], [0.8, 0.8, 1.2, 1.2], 0.5); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); return g;
}
