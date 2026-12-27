import * as THREE from 'three';

/**
 * Rain ripples on wet, up-facing ground near the camera (global chunk patch: every lit material gets it, no per-material
 * setup). Two offset cell layers of expanding rings perturb the shading normal - visible as dancing ring highlights in
 * the wet-asphalt reflections. Weather sets `ripple.x` = rain * wetness * quality flag (0 = shader early-out).
 * Cost: a branch on every lit pixel; ~40 ALU on up-facing ground pixels within 40 m while it rains.
 */
export const ripple = { x: 0, y: 0, z: 0, w: 0 }; // x = strength, y = time

let patched = false;
export function patchRipples() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  // normalmap_pars_fragment is included by every material that includes normal_fragment_maps
  C.normalmap_pars_fragment += /* glsl */ `
uniform vec4 hbRip;
float hbRipH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
`;
  C.normal_fragment_maps += /* glsl */ `
#if defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) || defined( TOON )
if (hbRip.x > 0.001) {
  float hbRd = length(vViewPosition);
  vec3 hbRN = (vec4(normal, 0.0) * viewMatrix).xyz;
  vec3 hbRW = cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
  if (hbRN.y > 0.75 && hbRd < 40.0 && hbRW.y < 3.0) {
    vec2 hbG = vec2(0.0);
    for (int L = 0; L < 2; L++) {
      vec2 p = hbRW.xz * 1.7 + float(L) * vec2(0.37, 0.71);
      vec2 c = floor(p), f = fract(p);
      float h = hbRipH(c + float(L) * 17.0);
      vec2 ctr = 0.5 + (vec2(h, fract(h * 13.7)) - 0.5) * 0.36;
      float ph = fract(hbRip.y * (1.1 + 0.5 * fract(h * 7.3)) + h * 7.0); // drop life 0..1
      vec2 d = f - ctr; float r = length(d);
      float w = r - ph * 0.42;                                             // distance to the expanding ring
      float a = (1.0 - ph) * (1.0 - ph) * step(0.35, fract(h * 3.1));      // not every cell has a drop each cycle
      hbG += d / max(r, 1e-3) * (sin(w * 48.0) * exp(-w * w * 260.0) * a);
    }
    hbG *= hbRip.x * 0.32 * (1.0 - smoothstep(14.0, 40.0, hbRd));
    normal = normalize((viewMatrix * vec4(normalize(hbRN + vec3(hbG.x, 0.0, hbG.y)), 0.0)).xyz);
  }
}
#endif
`;
  const L = THREE.ShaderLib as unknown as Record<string, { uniforms: Record<string, THREE.IUniform> }>;
  for (const k of ['standard', 'physical', 'lambert', 'phong', 'toon']) {
    if (L[k]) L[k].uniforms.hbRip = { value: ripple };
  }
}
