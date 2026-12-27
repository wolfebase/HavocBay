import * as THREE from 'three';

/**
 * TreeArt - leaves instead of faceted balls (off: ?leaves=0). A crown is a dark core plus many small cards with a painted twig on
 * them, lit as one round shape; about as many triangles as the lumps it replaces, one texture for every plant.
 * The corner of the texture (uv 0,0) is one plain leaf green (LEAF): cores, trunks and far stand-ins without uv use the same material.
 */
let tex: THREE.DataTexture | null = null;
const SIZE = 256;
/** linear colour of the solid corner: divide by it to give a plain part its own colour */
export const LEAF = [0.342, 0.381, 0.27] as const;

/** twig with leaves, light grey-green so vertex and instance colours tint it; solid corner at uv 0,0 */
export function leafTexture(): THREE.DataTexture {
  if (tex) return tex;
  const cv = document.createElement('canvas'); cv.width = cv.height = SIZE;
  const c = cv.getContext('2d')!; let s = 5; const R = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const leaf = (x: number, y: number, a: number, l: number, k: number) => {
    const w = l * 0.36; c.save(); c.translate(x, y); c.rotate(a);
    const g = c.createLinearGradient(0, -w, 0, w), t = (v: number) => Math.round(Math.min(255, v * k)); g.addColorStop(0, `rgb(${t(222)},${t(228)},${t(202)})`); g.addColorStop(0.5, `rgb(${t(198)},${t(206)},${t(176)})`); g.addColorStop(1, `rgb(${t(152)},${t(164)},${t(134)})`);
    c.fillStyle = g; c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(l * 0.25, -w * 1.25, l * 0.72, -w * 0.9, l, 0); c.bezierCurveTo(l * 0.72, w * 0.9, l * 0.25, w * 1.25, 0, 0); c.fill();
    c.strokeStyle = `rgba(${t(236)},${t(240)},${t(200)},.75)`; c.lineWidth = 1.3; c.beginPath(); c.moveTo(1, 0); c.lineTo(l * 0.92, 0); c.stroke(); c.restore();
  };
  const M = SIZE / 2;
  for (let b = 0; b < 7; b++) {                                              // seven twigs from the middle, dark leaves first
    const a = b / 7 * Math.PI * 2 + R() * 0.6, len = 78 + R() * 30;
    c.strokeStyle = 'rgb(96,84,62)'; c.lineWidth = 3; c.beginPath(); c.moveTo(M, M); c.quadraticCurveTo(M + Math.cos(a + 0.2) * len * 0.5, M + Math.sin(a + 0.2) * len * 0.5, M + Math.cos(a) * len, M + Math.sin(a) * len); c.stroke();
  }
  for (let i = 0; i < 210; i++) {
    const t = Math.sqrt((i + 0.5) / 210), a = i * 2.39996 + R() * 0.5, r = t * 100 * (0.9 + 0.12 * Math.sin(a * 4 + 1)), x = M + Math.cos(a) * r, y = M + Math.sin(a) * r;
    leaf(x, y, a + (R() - 0.5) * 1.5, 17 + R() * 10, (0.5 + 0.5 * R()) * (0.75 + 0.25 * t));
  }
  c.clearRect(0, SIZE - 15, 15, 15); c.fillStyle = 'rgb(158,166,142)'; c.fillRect(0, SIZE - 12, 12, 12);
  // straight alpha, colour carried on under the holes (else the smaller mip levels get black rims); rows flipped for uv
  const src = c.getImageData(0, 0, SIZE, SIZE).data, out = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) { const i = (y * SIZE + x) * 4, o = ((SIZE - 1 - y) * SIZE + x) * 4, a = src[i + 3]; out[o] = a > 40 ? src[i] : 158; out[o + 1] = a > 40 ? src[i + 1] : 168; out[o + 2] = a > 40 ? src[i + 2] : 140; out[o + 3] = a; }
  tex = new THREE.DataTexture(out, SIZE, SIZE, THREE.RGBAFormat); tex.colorSpace = THREE.SRGBColorSpace; tex.name = 'tree-leaves';
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.anisotropy = 4; tex.needsUpdate = true;
  return tex;
}

export interface Lobe { x: number; y: number; z: number; r: number; /** height / width */ s?: number }
interface Mesh { p: number[]; n: number[]; u: number[]; c: number[] }
const mesh = (): Mesh => ({ p: [], n: [], u: [], c: [] });
function geo(m: Mesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(m.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(m.n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(m.u, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(m.c, 3)); return g;
}
const lcg = (seed: number) => { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
const _n = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _f = new THREE.Vector3(), _d = new THREE.Vector3();
const UV = [[0.06, 0.06], [0.94, 0.06], [0.94, 0.94], [0.06, 0.94]];

/** one card: middle, direction it looks, size, normal for the light, colour */
function card(m: Mesh, R: () => number, x: number, y: number, z: number, face: THREE.Vector3, size: number, nor: THREE.Vector3, col: number[], bend = 0.35) {
  _a.set(R() - 0.5, R() - 0.5, R() - 0.5).cross(face).normalize(); _b.crossVectors(face, _a).normalize(); const h = size / 2;
  const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const px = x + (_a.x * u + _b.x * v) * h, py = y + (_a.y * u + _b.y * v) * h, pz = z + (_a.z * u + _b.z * v) * h; return { p: [px, py, pz], n: _d.copy(nor).addScaledVector(_a, u * bend).addScaledVector(_b, v * bend).normalize().toArray() }; });
  for (const i of [0, 1, 2, 0, 2, 3]) { m.p.push(...P[i].p); m.n.push(...P[i].n); m.u.push(...UV[i]); m.c.push(...col); }
}
/** dark inside of the crown: keeps the sky from showing through the whole tree */
function core(m: Mesh, l: Lobe, k: number, tone: number[], detail = 0) {
  const g = new THREE.IcosahedronGeometry(l.r * k, detail), p = g.attributes.position, s = l.s ?? 1;
  for (let i = 0; i < p.count; i++) { _n.fromBufferAttribute(p, i); m.p.push(l.x + _n.x, l.y + _n.y * s, l.z + _n.z); _n.normalize(); m.n.push(_n.x, _n.y, _n.z); m.u.push(0.02, 0.02); m.c.push(tone[0], tone[1], tone[2]); }
}

/**
 * Crown from lobes. cards = number of leaf cards, size in metres. White vertex colours (dark below and inside) unless `tint` is given;
 * the instance colour is the leaf colour.
 */
export function leafCrown(lobes: Lobe[], cards: number, size: number, seed: number, tint: number[] = [1, 1, 1]): THREE.BufferGeometry {
  const R = lcg(seed), m = mesh(); let y0 = 1e9, y1 = -1e9, vol = 0; const mid = new THREE.Vector3();
  for (const l of lobes) { const h = l.r * (l.s ?? 1); y0 = Math.min(y0, l.y - h); y1 = Math.max(y1, l.y + h); vol += l.r * l.r; mid.add(_f.set(l.x, l.y, l.z).multiplyScalar(l.r * l.r)); }
  mid.multiplyScalar(1 / vol);
  for (const l of lobes) core(m, l, 0.64, [0.3 * tint[0], 0.34 * tint[1], 0.3 * tint[2]]);
  for (const l of lobes) {
    const n = Math.round(cards * l.r * l.r / vol);
    for (let i = 0; i < n; i++) {
      // even spread over the lobe, most cards near its skin
      const v = 1 - 2 * (i + 0.5) / n, a = i * 2.39996 + R() * 0.7, q = Math.sqrt(1 - v * v), rr = l.r * (0.74 + 0.3 * R());
      _n.set(q * Math.cos(a), v, q * Math.sin(a)); const x = l.x + _n.x * rr, y = l.y + _n.y * rr * (l.s ?? 1), z = l.z + _n.z * rr;
      let inside = false; for (const o of lobes) if (o !== l && Math.hypot(x - o.x, (y - o.y) / (o.s ?? 1), z - o.z) < o.r * 0.62) { inside = true; break; }
      if (inside) continue;
      _f.set(x - mid.x, (y - mid.y) * 1.1, z - mid.z).normalize().lerp(_n, 0.55).normalize(); const nor = _f.clone();
      const face = _n.clone().add(_b.set(R() - 0.5, R() - 0.2, R() - 0.5).multiplyScalar(1.5)).normalize();
      const t = (y - y0) / (y1 - y0), g = (0.6 + 0.55 * t) * (0.82 + 0.36 * R()), w = R();
      card(m, R, x, y, z, face, size * (0.8 + 0.45 * R()), nor, [g * (0.94 + 0.2 * w) * tint[0], g * tint[1], g * (1.04 - 0.24 * w) * tint[2]]);
    }
  }
  return geo(m);
}

/** clipped hedge: box core with leaves over the edges; base at y 0, colours baked */
export function leafHedge(w: number, h: number, d: number, seed: number, tint: number[], cards = 46): THREE.BufferGeometry {
  const R = lcg(seed), m = mesh(), b = new THREE.BoxGeometry(w - 0.3, h - 0.14, d - 0.3).toNonIndexed(), p = b.attributes.position, n = b.attributes.normal;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i) + h / 2 - 0.07, k = 0.4 + 0.25 * y / h; m.p.push(p.getX(i), y, p.getZ(i)); m.n.push(n.getX(i), n.getY(i), n.getZ(i)); m.u.push(0.02, 0.02); m.c.push(tint[0] * k, tint[1] * k, tint[2] * k); }
  const faces: [number, number, number, number, THREE.Vector3][] = [[w, h, 0, d / 2, new THREE.Vector3(0, 0, 1)], [w, h, 0, -d / 2, new THREE.Vector3(0, 0, -1)], [w, d, 1, h, new THREE.Vector3(0, 1, 0)], [d, h, 2, w / 2, new THREE.Vector3(1, 0, 0)], [d, h, 2, -w / 2, new THREE.Vector3(-1, 0, 0)]];
  const area = 2 * w * h + w * d + 2 * d * h;
  for (const [u, v, ax, off, N] of faces) {
    const k = Math.max(2, Math.round(cards * u * v / area)), nx = Math.max(1, Math.round(Math.sqrt(k * u / v))), ny = Math.max(1, Math.round(k / nx));
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
      const s = ((i + 0.5 + (R() - 0.5) * 0.7) / nx - 0.5) * u, t = (j + 0.5 + (R() - 0.5) * 0.6) / ny, o = off - Math.sign(off) * (ax === 1 ? 0.04 : 0.02);
      const x = ax === 2 ? o : s, y = ax === 1 ? o : 0.08 + t * (h - 0.1), z = ax === 0 ? o : ax === 1 ? (t - 0.5) * d : s;
      const face = N.clone().add(_n.set(R() - 0.5, R() - 0.5, R() - 0.5).multiplyScalar(0.55)).normalize(), g = (0.7 + 0.42 * y / h) * (0.84 + 0.32 * R());
      card(m, R, x, y, z, face, 0.62 + 0.2 * R(), N.clone().add(_f.set(0, 0.35, 0)).normalize(), [tint[0] * g, tint[1] * g, tint[2] * g], 0.25);
    }
  }
  return geo(m);
}

/** trunk with root flare, slight bends and limbs that reach the given lobes; normals carry the bark code of PropSurface */
export function barkTrunk(h: number, r: number, lobes: Lobe[], seed: number, code: number, tint = [1, 1, 1], sides = 8): THREE.BufferGeometry {
  const R = lcg(seed), m = mesh();
  const tube = (pts: [THREE.Vector3, number][], seg: number) => {
    const ring = pts.map(([p, rad], i) => {
      const d = (pts[Math.min(i + 1, pts.length - 1)][0]).clone().sub(pts[Math.max(0, i - 1)][0]).normalize(), a = new THREE.Vector3(1, 0, 0).addScaledVector(d, -d.x).normalize(), b = d.clone().cross(a);
      return Array.from({ length: seg + 1 }, (_, k) => { const t = -k / seg * Math.PI * 2, n = a.clone().multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t)); return { p: p.clone().addScaledVector(n, rad * (i === 0 ? 1 + 0.22 * Math.cos(k * Math.PI) : 1)), n }; });
    });
    for (let i = 0; i < ring.length - 1; i++) for (let k = 0; k < seg; k++) for (const [e, f] of [[i, k], [i, k + 1], [i + 1, k + 1], [i, k], [i + 1, k + 1], [i + 1, k]]) {
      const v = ring[e][f % (seg + 1)], g = 0.72 + 0.28 * Math.min(1, v.p.y / 1.2); m.p.push(v.p.x, v.p.y, v.p.z); m.n.push(v.n.x * code, v.n.y * code, v.n.z * code); m.u.push(0.02, 0.02); m.c.push(g * tint[0], g * tint[1], g * tint[2]);
    }
  };
  const top = new THREE.Vector3((R() - 0.5) * 0.3, h, (R() - 0.5) * 0.3), mid = new THREE.Vector3((R() - 0.5) * 0.16, h * 0.62, (R() - 0.5) * 0.16), low = mid.clone().multiplyScalar(0.5);
  tube([[new THREE.Vector3(), r * 1.75], [new THREE.Vector3(0, 0.22, 0), r * 1.2], [low, r], [mid, r * 0.86], [top, r * 0.72]], sides);
  for (const l of lobes) {
    const e = new THREE.Vector3(l.x, l.y - l.r * 0.1, l.z), s = top.clone().lerp(mid, 0.12 + R() * 0.3), k = s.clone().lerp(e, 0.45); k.y -= 0.12 * l.r; k.x *= 0.85; k.z *= 0.85;
    tube([[s, r * 0.55], [k, r * 0.4], [e, r * 0.16]], Math.max(4, sides - 3));
  }
  return geo(m);
}

/** call after the other shader hooks: cards show the same light on both sides, light shines a little through */
export function leafCardHook(s: THREE.WebGLProgramParametersWithUniforms) {
  s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal); nonPerturbedNormal = normal;');
}
