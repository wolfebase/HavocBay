import * as THREE from 'three';
import { hook, baseHook, weatherHook, cullByDistance } from './Materials';
import { clip } from './BuildClip';

interface Buf { p: number[]; n: number[]; c: number[]; g: number[]; i: number[] }
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color(), _n = new THREE.Matrix3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
// unit cube faces: normal + 4 corners (CCW from outside)
const FACES: [number[], number[][]][] = [
  [[1, 0, 0], [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]]], [[-1, 0, 0], [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]]],
  [[0, 1, 0], [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]]], [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]],
  [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]], [[0, 0, -1], [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]],
];

/**
 * Street-level detail writer: thousands of small vertex-coloured boxes / prisms merged into ONE mesh per
 * `cell` x `cell` m chunk (one draw call per visible chunk, distance-culled). aGlow > 0 marks parts that light up at night.
 */
export class DressKit {
  private bufs = new Map<string, Buf>();
  /** distance tiers for small parts: pieces whose largest size is below `fine` (`mid`) m go to `fineCell` m chunks named
   *  `<name>-fine` (`-mid`), culled at flush's fineDist (midDist); they are a few px beyond it, the big parts keep the full
   *  view distance */
  fine = 0;
  mid = 0;
  fineCell = 64;
  private fineBufs = new Map<string, Buf>();
  private midBufs = new Map<string, Buf>();
  /** optional ground keep-out (KeepOut.ts): pieces whose bottom is below 3 m and whose centre tests true are dropped */
  keep: ((x: number, z: number) => boolean) | null = null;
  constructor(private cell = 256) {}

  private buf(x: number, z: number, size = 1e9): Buf {
    const f = size < this.fine, m = !f && size < this.mid, cell = f || m ? this.fineCell : this.cell, map = f ? this.fineBufs : m ? this.midBufs : this.bufs;
    const k = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    let b = map.get(k);
    if (!b) map.set(k, (b = { p: [], n: [], c: [], g: [], i: [] }));
    return b;
  }

  /** Box centred at (x, y, z), size w (local x) h d (local z), yaw about Y then pitch about local X, roll about local Z. */
  boxC(x: number, y: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, pitch = 0, roll = 0, glow = 0, mask = 63) {
    if (this.keep && y - h / 2 < 3 && this.keep(x, z)) return;
    if (clip.hidden?.(x, y, z)) return;
    const b = this.buf(x, z, Math.max(w, h, d));
    _e.set(pitch, yaw, roll, 'YXZ'); _q.setFromEuler(_e);
    _m.compose(_v.set(x, y, z), _q, _s.set(w / 2, h / 2, d / 2)); _n.setFromMatrix4(_m.compose(_v, _q, _a.set(1, 1, 1)));
    _m.compose(_v, _q, _s);
    _c.setHex(color);
    for (let f = 0; f < 6; f++) {
      if (!(mask & (1 << f))) continue;
      const [nn, cs] = FACES[f], base = b.p.length / 3;
      _b.set(nn[0], nn[1], nn[2]).applyMatrix3(_n);
      for (const q of cs) {
        _a.set(q[0], q[1], q[2]).applyMatrix4(_m);
        b.p.push(_a.x, _a.y, _a.z); b.n.push(_b.x, _b.y, _b.z); b.c.push(_c.r, _c.g, _c.b); b.g.push(glow);
      }
      b.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /** Box standing on y (bottom face at y; dropped when it sits on the street / sidewalk). mask: faces +x -x +y -y +z -z. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, glow = 0, mask = 63) {
    this.boxC(x, y + h / 2, z, w, h, d, color, yaw, 0, 0, glow, y < 0.3 ? mask & ~8 : mask);
  }

  /** Vertical n-gon prism (cheap cylinder) from y to y + h. */
  prism(x: number, y: number, z: number, r: number, h: number, color: number, segs = 6, glow = 0) {
    if (this.keep && y < 3 && this.keep(x, z)) return;
    if (clip.hidden?.(x, y + h / 2, z)) return;
    const b = this.buf(x, z, Math.max(2 * r, h)), base = b.p.length / 3;
    _c.setHex(color);
    for (let k = 0; k <= segs; k++) {
      const a = (k / segs) * Math.PI * 2, cx = Math.cos(a), sz = Math.sin(a);
      for (const yy of [y, y + h]) { b.p.push(x + cx * r, yy, z + sz * r); b.n.push(cx, 0, sz); b.c.push(_c.r, _c.g, _c.b); b.g.push(glow); }
    }
    for (let k = 0; k < segs; k++) { const a = base + k * 2; b.i.push(a, a + 1, a + 3, a, a + 3, a + 2); }
    const top = b.p.length / 3;
    for (let k = 0; k < segs; k++) { const a = (k / segs) * Math.PI * 2; b.p.push(x + Math.cos(a) * r, y + h, z + Math.sin(a) * r); b.n.push(0, 1, 0); b.c.push(_c.r, _c.g, _c.b); b.g.push(glow); }
    for (let k = 1; k < segs - 1; k++) b.i.push(top, top + k + 1, top + k);
  }

  /** Squashed octahedron lump (shrubs, trash bags). */
  lump(x: number, y: number, z: number, rx: number, ry: number, rz: number, color: number, yaw = 0, glow = 0) {
    if (this.keep && y < 3 && this.keep(x, z)) return;
    if (clip.hidden?.(x, y + ry, z)) return;
    const b = this.buf(x, z, 2 * Math.max(rx, ry, rz)), cs = Math.cos(yaw), sn = Math.sin(yaw);
    _c.setHex(color);
    const P = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]];
    for (let k = 0; k < 4; k++) for (const s of [1, -1]) {
      const A = P[k], B = P[(k + 1) % 4], base = b.p.length / 3;
      const pts = [[A[0] * rx, 0, A[2] * rz], [B[0] * rx, 0, B[2] * rz], [0, s * ry, 0]];
      _a.set((A[0] + B[0]) * ry * rz, s * rx * rz * 0.9, (A[2] + B[2]) * rx * ry).normalize();
      for (const q of pts) {
        b.p.push(x + q[0] * cs + q[2] * sn, y + ry + q[1], z - q[0] * sn + q[2] * cs);
        b.n.push(_a.x * cs + _a.z * sn, _a.y, -_a.x * sn + _a.z * cs); b.c.push(_c.r, _c.g, _c.b); b.g.push(glow);
      }
      if (s > 0) b.i.push(base, base + 2, base + 1); else b.i.push(base, base + 1, base + 2);
    }
  }

  /** A finished part (position, normal, color; not indexed) placed by `at`; `tint` multiplies its colours. The part stays yours. */
  put(part: THREE.BufferGeometry, at: THREE.Matrix4, tint = 0xffffff, glow = 0) {
    const e = at.elements; if (this.keep && e[13] < 3 && this.keep(e[12], e[14])) return;
    if (clip.hidden?.(e[12], e[13] + 0.1, e[14])) return;
    const b = this.buf(e[12], e[14]), base = b.p.length / 3, P = part.attributes.position, N = part.attributes.normal, C = part.attributes.color;
    _c.setHex(tint); _n.getNormalMatrix(at);
    for (let i = 0; i < P.count; i++) {
      _a.fromBufferAttribute(P, i).applyMatrix4(at); _b.fromBufferAttribute(N, i).applyMatrix3(_n).normalize();
      b.p.push(_a.x, _a.y, _a.z); b.n.push(_b.x, _b.y, _b.z); b.c.push(C.getX(i) * _c.r, C.getY(i) * _c.g, C.getZ(i) * _c.b); b.g.push(glow); b.i.push(base + i);
    }
  }

  /** Build the chunk meshes into `group` (receive shadows; cast only if `cast`), distance-culled at `viewDist` m. */
  flush(group: THREE.Group, name: string, mat: THREE.Material, viewDist: number, cast = true, fineDist = viewDist, midDist = viewDist) {
    let verts = this.flushMap(this.bufs, group, name, mat, viewDist, cast);
    if (this.fineBufs.size) verts += this.flushMap(this.fineBufs, group, name + '-fine', mat, Math.min(viewDist, fineDist), cast);
    if (this.midBufs.size) verts += this.flushMap(this.midBufs, group, name + '-mid', mat, Math.min(viewDist, midDist), cast);
    return verts;
  }

  private flushMap(bufs: Map<string, Buf>, group: THREE.Group, name: string, mat: THREE.Material, viewDist: number, cast: boolean) {
    let verts = 0;
    for (const [k, b] of bufs) {
      if (!b.i.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.c, 3));
      g.setAttribute('aGlow', new THREE.Float32BufferAttribute(b.g, 1));
      g.setIndex(b.p.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(b.i, 1) : new THREE.Uint16BufferAttribute(b.i, 1));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat);
      m.name = `${name}@${k}`; m.castShadow = cast; m.receiveShadow = true; m.matrixAutoUpdate = false;
      group.add(m);
      cullByDistance(m, g.boundingSphere!, viewDist);
      verts += b.p.length / 3;
    }
    bufs.clear();
    return verts;
  }
}

let _shared: THREE.MeshStandardMaterial | null = null;
/** One shared dressMaterial instance (batch-friendly: every merged street-dress / alley / landmark mesh uses it). */
export function sharedDressMaterial(): THREE.MeshStandardMaterial { return (_shared ??= dressMaterial()); }

/** Shared vertex-coloured material for DressKit meshes: warm emissive where aGlow > 0 at night. */
export function dressMaterial(): THREE.MeshStandardMaterial {
  return hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.08 }), 'street-dress-v2', baseHook, weatherHook({ amt: 0.18, streak: 0.1, contact: 0.18, contactH: 0.35 }), (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aGlow; varying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += vColor.rgb * vGlow * (0.25 + 2.6 * uNight);`);
  });
}
