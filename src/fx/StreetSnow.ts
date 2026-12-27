import * as THREE from 'three';
import { mats } from '../render/Mats';
import { PITCH, ROAD, fbm, sstep } from '../world/Layout';

/**
 * Snow or frost on a city street along x (a road centre line at `z`): drifts at both kerbs, a thin cover between the wheel tracks, the tracks and the crossings nearly clear,
 * so the asphalt, the lines and the lanes stay readable. Lit like the road (never a flat white sheet: that turns into a lamp under the night exposure).
 * One mesh, one draw. `cover` = the strongest opacity (about 0.75 snow, 0.4 frost). The material is yours: change `opacity` to melt it.
 */
export function streetSnow(x0: number, x1: number, z: number, cover: number, name: string): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const half = ROAD / 2 - 0.05, nx = Math.max(2, Math.round((x1 - x0) / 2)), nz = 46;
  const geo = new THREE.PlaneGeometry(x1 - x0, half * 2, nx, nz).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, z);
  const p = geo.getAttribute('position'), col = new Float32Array(p.count * 4), TRACKS = [1.4, 3.0, 5.6, 7.2];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), dz = p.getZ(i) - z, az = Math.abs(dz);
    let a = Math.max(0.42, sstep(7.2, 8.5, az));
    for (const t of TRACKS) { const d = (az - t) / 0.42; a *= 1 - 0.85 * Math.exp(-d * d); }
    a *= 0.35 + 1.25 * fbm(x * 0.16 + 31, dz * 0.45 + 7, 3);                                   // patches
    a *= 0.25 + 0.75 * sstep(ROAD / 2 - 1, ROAD / 2 + 5, Math.abs(x - Math.round(x / PITCH) * PITCH)); // the cross traffic clears the junctions
    a *= sstep(0, 14, Math.min(x - x0, x1 - x));
    const l = 0.4 + 0.12 * fbm(x * 0.5, dz * 0.9 + 50, 2);
    col[i * 4] = l; col[i * 4 + 1] = l * 1.06; col[i * 4 + 2] = l * 1.16; col[i * 4 + 3] = Math.min(1, a) * cover;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
  const m = mats.unique({ color: 0xffffff, vertexColors: true, roughness: 0.95, transparent: true, opacity: 1, depthWrite: false });
  m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2;
  const mesh = new THREE.Mesh(geo, m); mesh.name = name; mesh.position.y = 0.06; mesh.receiveShadow = true;
  return mesh;
}
