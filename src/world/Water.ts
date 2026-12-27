import * as THREE from 'three';
import { SEA, terrainHeight } from './Layout';
import { oceanMaterial, buildOcean } from '../render/Ocean';

const DEPTH_EXT = 2200; // depth texture covers [-EXT, EXT]^2 (incl. Isla Fortuna)
const DEPTH_RES = 640;

/** Bakes (SEA - terrain) into a half-float texture for shallow tint + shore foam. */
function bakeDepth(): THREE.DataTexture {
  const n = DEPTH_RES;
  const data = new Uint16Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = -DEPTH_EXT + ((i + 0.5) / n) * DEPTH_EXT * 2, z = -DEPTH_EXT + ((j + 0.5) / n) * DEPTH_EXT * 2;
    const d = Math.max(-2, Math.min(30, SEA - terrainHeight(x, z)));
    data[j * n + i] = THREE.DataUtils.toHalfFloat(d);
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.HalfFloatType);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/**
 * Water material factory - the shader lives in src/render/Ocean.ts (rendering agent): sea = depth texture + Gerstner waves,
 * lakes / canal / fountains (depthTex null) = calm with constant depth. Same signature as before.
 */
export function waterMaterial(depthTex: THREE.Texture | null, constDepth = 3): THREE.MeshStandardMaterial {
  return oceanMaterial({ depthTex, constDepth, depthExt: DEPTH_EXT });
}

/** The bay: camera-following wave grid at sea level (see src/render/Ocean.ts). */
export function buildWater(group: THREE.Group): THREE.Mesh {
  return buildOcean(group, SEA, bakeDepth(), DEPTH_EXT);
}
