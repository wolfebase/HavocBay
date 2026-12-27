import * as THREE from 'three';

/**
 * "Does this ray hit this mesh?" for big static meshes: three tests every triangle (10 ms and more for a merged block on a slow core). Here the triangles
 * are sorted once, on first use, into 24 x 24 columns of the mesh's own box; a ray looks only into the columns it crosses. No allocation per ray.
 */
const G = 24;
interface Cells { pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute; ver: number; x0: number; z0: number; sx: number; sz: number; start: Uint32Array; tri: Uint32Array }
const CACHE = new WeakMap<THREE.BufferGeometry, Cells>();
const inv = new THREE.Matrix4(), o = new THREE.Vector3(), e = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3(), ray = new THREE.Ray();
const cl = (v: number) => (v < 0 ? 0 : v > G - 1 ? G - 1 : v | 0);

function build(g: THREE.BufferGeometry): Cells {
  const pos = g.attributes.position as THREE.BufferAttribute, ix = g.index, n = Math.floor((ix ? ix.count : pos.count) / 3);
  if (!g.boundingBox) g.computeBoundingBox();
  const B = g.boundingBox!, x0 = B.min.x, z0 = B.min.z, sx = G / Math.max(1e-3, B.max.x - x0), sz = G / Math.max(1e-3, B.max.z - z0);
  const start = new Uint32Array(G * G + 1);
  let tri = new Uint32Array(0);
  for (let pass = 0; pass < 2; pass++) { // count, then fill
    for (let t = 0; t < n; t++) {
      const i = ix ? ix.getX(t * 3) : t * 3, j = ix ? ix.getX(t * 3 + 1) : t * 3 + 1, k = ix ? ix.getX(t * 3 + 2) : t * 3 + 2;
      const xi = pos.getX(i), xj = pos.getX(j), xk = pos.getX(k), zi = pos.getZ(i), zj = pos.getZ(j), zk = pos.getZ(k);
      const u0 = cl((Math.min(xi, xj, xk) - x0) * sx), u1 = cl((Math.max(xi, xj, xk) - x0) * sx), v0 = cl((Math.min(zi, zj, zk) - z0) * sz), v1 = cl((Math.max(zi, zj, zk) - z0) * sz);
      for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) { const q = v * G + u; if (pass) tri[start[q]++] = t; else start[q + 1]++; }
    }
    if (!pass) { for (let q = 0; q < G * G; q++) start[q + 1] += start[q]; tri = new Uint32Array(start[G * G]); }
    else { for (let q = G * G; q > 0; q--) start[q] = start[q - 1]; start[0] = 0; } // filling moved every start to its end
  }
  return { pos, ver: (pos as THREE.BufferAttribute).version ?? 0, x0, z0, sx, sz, start, tri };
}

/** same answer as mesh.raycast(rc, []).length > 0, for a mesh with one material and no morphs; far end = rc.far */
export function hits(m: THREE.Mesh, rc: THREE.Raycaster): boolean {
  const g = m.geometry, pos = g.attributes.position as THREE.BufferAttribute;
  let C = CACHE.get(g);
  if (!C || C.pos !== pos || C.ver !== (pos.version ?? 0)) { C = build(g); CACHE.set(g, C); }
  inv.copy(m.matrixWorld).invert();
  o.copy(rc.ray.origin).applyMatrix4(inv);
  e.copy(rc.ray.direction).multiplyScalar(rc.far).add(rc.ray.origin).applyMatrix4(inv);
  const L = o.distanceTo(e); if (!(L > 0)) return false;
  ray.origin.copy(o); ray.direction.copy(e).sub(o).divideScalar(L);
  const B = g.boundingBox!;
  if (Math.max(o.x, e.x) < B.min.x || Math.min(o.x, e.x) > B.max.x || Math.max(o.y, e.y) < B.min.y || Math.min(o.y, e.y) > B.max.y || Math.max(o.z, e.z) < B.min.z || Math.min(o.z, e.z) > B.max.z) return false;
  const side = (m.material as THREE.Material).side, ix = g.index, d0 = g.drawRange.start, d1 = d0 + g.drawRange.count;
  const u0 = cl((Math.min(o.x, e.x) - C.x0) * C.sx), u1 = cl((Math.max(o.x, e.x) - C.x0) * C.sx), v0 = cl((Math.min(o.z, e.z) - C.z0) * C.sz), v1 = cl((Math.max(o.z, e.z) - C.z0) * C.sz);
  for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) {
    const q = v * G + u;
    for (let s = C.start[q]; s < C.start[q + 1]; s++) {
      const t = C.tri[s] * 3; if (t < d0 || t >= d1) continue;
      a.fromBufferAttribute(pos, ix ? ix.getX(t) : t); b.fromBufferAttribute(pos, ix ? ix.getX(t + 1) : t + 1); c.fromBufferAttribute(pos, ix ? ix.getX(t + 2) : t + 2);
      const p = side === THREE.BackSide ? ray.intersectTriangle(c, b, a, true, hit) : ray.intersectTriangle(a, b, c, side === THREE.FrontSide, hit);
      if (p && p.distanceTo(o) <= L) return true;
    }
  }
  return false;
}
