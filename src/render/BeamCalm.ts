import * as THREE from 'three';

/**
 * BeamCalm - light columns over start points. Hundreds of them used to stand over the city like pillars, wider than a palm tree and higher
 * than the houses. While nothing runs there, a column is now a thin, short thread of light that fades towards its top, and it is gone
 * beyond 60 m. During a run (the feature's busy() is true) and for the target of a running mission nothing changes.
 * Used by SharedInst ('beam'), Markers, StreetRace and Parachute; `?beamcalm=0` = off.
 */
export const beamCalm = !(typeof location !== 'undefined' && /[?&]beamcalm=0/.test(location.search));
export const IDLE_R = 0.11, IDLE_H = 4, IDLE_FAR = 60;

/** soft at 12 to 45 m, gone beyond IDLE_FAR and also when the camera stands at it (no bar of light across the player) */
export const idleFade = (d: number) => 0.5 * Math.max(0, Math.min(1, (IDLE_FAR - d) / 15)) * Math.max(0, Math.min(1, (d - 4) / 8));

/** Per-instance `hbIdle` (0..1) for the shared upright column (radius 1, height 1, foot at y = 0). Tilted ones (searchlights) stay as they are. */
export function columnCalm(m: THREE.Material) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = 'attribute float hbIdle;\nvarying float vBeam;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vBeam = 1.0;
      #ifdef USE_INSTANCING
      { float hbX = max(length(instanceMatrix[0].xyz), 0.001), hbY = max(length(instanceMatrix[1].xyz), 0.001);
        if (hbIdle > 0.5 && instanceMatrix[1].y > 0.97 * hbY) {
          float hbQ = distance(cameraPosition, instanceMatrix[3].xyz);
          float hbN = 0.7 * smoothstep(4.0, 12.0, hbQ) * (1.0 - smoothstep(${(IDLE_FAR - 15).toFixed(1)}, ${IDLE_FAR.toFixed(1)}, hbQ));
          vBeam = hbN * (1.0 - position.y);
          transformed.xz *= min(1.0, ${IDLE_R.toFixed(2)} / hbX) * step(0.001, hbN);
          transformed.y *= min(1.0, ${IDLE_H.toFixed(1)} / hbY) * step(0.001, hbN);
        } }
      #endif`);
    s.fragmentShader = 'varying float vBeam;\n' + s.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n      gl_FragColor.a *= vBeam;');
  };
  m.customProgramCacheKey = () => 'inst-beam-calm2';
  return m;
}
