import * as THREE from 'three';

let mat: THREE.PointsMaterial | null = null;
/**
 * The one look for water kicked up by wheels: `new THREE.Points(geo, sprayMaterial())`. Small, soft, faint drops that fade out between 6 m and 1.5 m from the camera, so none is ever
 * a white ball in front of the lens. Shared: never change or dispose it. A drop that has landed must leave the picture (set its y to SPRAY_GONE), or it lies on the road as a dot.
 */
export function sprayMaterial(): THREE.PointsMaterial {
  if (mat) return mat;
  mat = new THREE.PointsMaterial({ color: 0xd8ecff, size: 0.13, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  mat.name = 'fx-spray';
  mat.customProgramCacheKey = () => 'fx-spray';
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vNear;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvNear = smoothstep( 1.5, 6.0, - mvPosition.z );');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vNear;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vNear;');
  };
  return mat;
}
export const SPRAY_GONE = -999;
