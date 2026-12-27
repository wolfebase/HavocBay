import * as THREE from 'three';

/**
 * The shirt lies in sculpted folds where the sleeve begins; with the arm down they became dark pits beside the collar. Even the cloth out over body AND sleeve
 * together (corners welded by position, so the seam stays shut; after a few plain rounds one step in, one step out, so nothing shrinks), then light it by its new shape. Open edges (collar, hem) stay where they are.
 */
export function smoothShoulder(gs: THREE.BufferGeometry[], female: boolean, rounds = 40, plain = female ? 0 : 6) {
  const ids = new Map<number, number>(), at: number[] = [], welds = gs.map((g) => {
    const p = g.attributes.position, w = new Int32Array(p.count);
    for (let i = 0; i < p.count; i++) { const k = ((Math.round(p.getX(i) * 4000) + 16384) * 32768 + Math.round(p.getY(i) * 4000) + 16384) * 32768 + Math.round(p.getZ(i) * 4000) + 16384; let q = ids.get(k); if (q === undefined) { q = ids.size; ids.set(k, q); at.push(p.getX(i), p.getY(i), p.getZ(i)); } w[i] = q; }
    return w;
  });
  const S = THREE.MathUtils.smoothstep, n = ids.size, much = new Float32Array(n), y0 = female ? 1.36 : 1.4, x0 = female ? 0.075 : 0.07, x1 = female ? 0.17 : 0.18;
  for (let i = 0; i < n; i++) { const x = Math.abs(at[i * 3]), y = at[i * 3 + 1]; much[i] = S(x, x0 - 0.025, x0 + 0.045) * (1 - S(x, x1, x1 + 0.05)) * S(y, y0, y0 + 0.05); }
  const near = new Map<number, Set<number>>(), edges = new Map<number, number>(), tris: number[] = [];
  gs.forEach((g, k) => { const ix = g.index!, w = welds[k]; for (let t = 0; t < ix.count; t += 3) {
    const v = [w[ix.getX(t)], w[ix.getX(t + 1)], w[ix.getX(t + 2)]]; if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2] || much[v[0]] + much[v[1]] + much[v[2]] === 0) continue; tris.push(...v);
    for (let c = 0; c < 3; c++) { const a = v[c], b = v[(c + 1) % 3], e = a < b ? a * n + b : b * n + a; edges.set(e, (edges.get(e) ?? 0) + 1); for (const [p, q] of [[a, b], [b, a]]) { const l = near.get(p); if (l) l.add(q); else near.set(p, new Set([q])); } }
  } });
  for (const [e, c] of edges) if (c === 1) { much[Math.floor(e / n)] = 0; much[e % n] = 0; }
  const who: number[] = [], from: number[] = [0], nb: number[] = [];
  for (const [i, l] of near) if (much[i] > 0) { who.push(i); nb.push(...l); from.push(nb.length); }
  const pos = Float64Array.from(at), next = new Float64Array(who.length * 3), list = Int32Array.from(nb);
  for (let r = 0; r < rounds; r++) {
    const f = r >= plain && r & 1 ? -0.52 : 0.5;
    for (let i = 0; i < who.length; i++) {
      let x = 0, y = 0, z = 0; const o = who[i] * 3, c = from[i + 1] - from[i], k = f * much[who[i]]; for (let j = from[i]; j < from[i + 1]; j++) { const q = list[j] * 3; x += pos[q]; y += pos[q + 1]; z += pos[q + 2]; }
      next[i * 3] = pos[o] + (x / c - pos[o]) * k; next[i * 3 + 1] = pos[o + 1] + (y / c - pos[o + 1]) * k; next[i * 3 + 2] = pos[o + 2] + (z / c - pos[o + 2]) * k;
    }
    for (let i = 0; i < who.length; i++) { const o = who[i] * 3; pos[o] = next[i * 3]; pos[o + 1] = next[i * 3 + 1]; pos[o + 2] = next[i * 3 + 2]; }
  }
  const nor = new Float32Array(n * 3), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < tris.length; t += 3) { a.fromArray(pos, tris[t] * 3); b.fromArray(pos, tris[t + 1] * 3).sub(a); c.fromArray(pos, tris[t + 2] * 3).sub(a); b.cross(c); for (let k = 0; k < 3; k++) { nor[tris[t + k] * 3] += b.x; nor[tris[t + k] * 3 + 1] += b.y; nor[tris[t + k] * 3 + 2] += b.z; } }
  const joint = new Map<number, number[]>(); // points on one spot hang on the same bones, or the thinned levels open there when the arm moves
  gs.forEach((g, k) => { const p = g.attributes.position, q = g.attributes.normal, ao = g.attributes.aAO, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, w = welds[k]; for (let i = 0; i < p.count; i++) {
    const j = w[i], m = much[j]; if (Math.abs(p.getX(i)) > x0 && p.getY(i) > y0 - 0.1) { const l = joint.get(j); if (l) { si.setXYZW(i, l[0], l[1], l[2], l[3]); sw.setXYZW(i, l[4], l[5], l[6], l[7]); } else joint.set(j, [si.getX(i), si.getY(i), si.getZ(i), si.getW(i), sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)]); }
    if (m <= 0) continue; p.setXYZ(i, pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2]); a.fromArray(nor, j * 3).normalize(); b.fromBufferAttribute(q, i).lerp(a, m).normalize(); q.setXYZ(i, b.x, b.y, b.z); ao.setX(i, ao.getX(i) + (1 - ao.getX(i)) * m * 0.7); // the baked shade of the folds
  } });
}
