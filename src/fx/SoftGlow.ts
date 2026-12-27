import * as THREE from 'three';

/**
 * Soft light volumes from plain additive meshes. A sphere or cone with one flat colour is a hard disc / solid band under the night exposure; this makes it fade out to its silhouette
 * and, for a beam, along its length. Call it once, right after the material is made: `softGlow(mats.uniqueBasic({ ... AdditiveBlending, depthWrite: false }))`.
 * `along`: for a ConeGeometry whose tip is the lamp (uv.y = 1 at the tip): the light dies out towards the open end. Opacity and colour stay yours to change.
 */
export function softGlow<T extends THREE.Material>(m: T, o: { rim?: number; along?: boolean } = {}): T {
  const rim = (o.rim ?? 2).toFixed(2), along = o.along === true;
  m.customProgramCacheKey = () => `soft-glow-${rim}-${along ? 1 : 0}`;
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGlowN; varying vec3 vGlowV; varying float vGlowT;')
      .replace('#include <project_vertex>', `#include <project_vertex>
  vec3 glowN = normal;
  #ifdef USE_INSTANCING
    glowN = mat3( instanceMatrix ) * glowN;
  #endif
  vGlowN = normalMatrix * glowN; vGlowV = - mvPosition.xyz; vGlowT = uv.y;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGlowN; varying vec3 vGlowV; varying float vGlowT;')
      .replace('#include <color_fragment>', `#include <color_fragment>
  diffuseColor.a *= pow( abs( dot( normalize( vGlowN ), normalize( vGlowV ) ) ), ${rim} )${along ? ' * pow( clamp( vGlowT, 0.0, 1.0 ), 1.4 )' : ''};`);
  };
  return m;
}
