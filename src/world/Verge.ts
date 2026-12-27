/**
 * Textured dirt strips on the country tracks. There are no grass verge strips: the terrain material already draws grass, dirt and rock
 * right up to the asphalt, and a flat strip on top cut through the hillsides and showed as a pale band with hard edges.
 * Built from the road centreline so neighbouring segments share their edge points; never lies on asphalt (see RoadBed.onPaved).
 */
import * as THREE from 'three';
import { sideNormal } from './Heightfield';
import { onPaved } from './RoadBed';

export interface StripBuf { pos: number[]; alpha: number[] }

/**
 * Append the strip of segment i..i+1. offs = lateral offsets (m) with their opacity, in order. A quad that would lie on asphalt (inside
 * of a hairpin, junction, lay-by) is left out. Returns the number of quads added.
 */
export function addStrip(out: StripBuf, pts: [number, number, number][], i: number, offs: [number, number][], groundY: (x: number, z: number) => number): number {
  const row = (k: number) => {
    const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)], [nx, nz] = sideNormal(b[0] - a[0], b[2] - a[2]);
    return offs.map(([o, al]) => {
      const x = pts[k][0] + nx * o, z = pts[k][2] + nz * o, paved = onPaved(x, z, 0.2);
      return { x, y: groundY(x, z) + 0.05, z, paved, al: paved || onPaved(x, z, 0.9) ? 0 : al };
    });
  };
  const r0 = row(i), r1 = row(i + 1);
  let n = 0;
  for (let k = 0; k + 1 < offs.length; k++) {
    const q = [r0[k], r0[k + 1], r1[k], r1[k + 1]];
    if (q.some((v) => v.paved) || q.every((v) => v.al === 0)) continue;
    if (onPaved((q[0].x + q[3].x) / 2, (q[0].z + q[3].z) / 2, 0.2)) continue;
    for (const v of [q[0], q[2], q[1], q[1], q[2], q[3]]) { out.pos.push(v.x, v.y, v.z); out.alpha.push(v.al); }
    n++;
  }
  return n;
}
/** Geometry for the collected strips: white vertex colour with the opacity in alpha (material needs vertexColors + transparent). */
export function stripGeometry({ pos: arr, alpha: al }: StripBuf): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry(), count = al.length;
  const n = new Float32Array(count * 3), col = new Float32Array(count * 4).fill(1);
  // face up whichever way the side normal runs
  for (let t = 0; t < arr.length; t += 9) {
    if ((arr[t + 5] - arr[t + 2]) * (arr[t + 6] - arr[t]) - (arr[t + 3] - arr[t]) * (arr[t + 8] - arr[t + 2]) >= 0) continue;
    for (let k = 0; k < 3; k++) { const tmp = arr[t + 3 + k]; arr[t + 3 + k] = arr[t + 6 + k]; arr[t + 6 + k] = tmp; }
    const v = t / 3, tmp = al[v + 1]; al[v + 1] = al[v + 2]; al[v + 2] = tmp;
  }
  for (let i = 0; i < count; i++) { n[i * 3 + 1] = 1; col[i * 4 + 3] = al[i]; }
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  return g;
}
