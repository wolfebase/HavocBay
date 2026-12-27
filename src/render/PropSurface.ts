import * as THREE from 'three';
import { globalUniforms } from './Gfx';

/**
 * PropSurface - the shared material of the PropKit props: wood grain, worn paint, canvas, concrete, reflective bands and rain on
 * one vertex-coloured material, without a texture. The builder writes a surface code into the LENGTH of the normal (lighting
 * normalises normals, so this is invisible elsewhere; a copy that lost it just looks like clean paint).
 */
export const S = { plain: 1, /** 2 .. 3.9: 2 + metres across the plank */ wood: 2, canvas: 5, concrete: 6, concPaint: 7, metalPaint: 8, retro: 9, rubber: 10, /** old steel paint, chips and rust */ worn: 11, /** tree bark, for trunks (world/TreeArt.ts) */ bark: 12 } as const;

const NOISE = /* glsl */`
varying vec4 vPk; uniform float uWet; float pkRough = 0.0, pkGlow = 0.0;
float pkH(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float pkN(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(pkH(i), pkH(i + vec3(1, 0, 0)), f.x), mix(pkH(i + vec3(0, 1, 0)), pkH(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(pkH(i + vec3(0, 0, 1)), pkH(i + vec3(1, 0, 1)), f.x), mix(pkH(i + vec3(0, 1, 1)), pkH(i + vec3(1, 1, 1)), f.x), f.y), f.z); }`;
const BODY = /* glsl */`
{ vec3 p = vPk.xyz; float L = vPk.w, px = max(length(dFdx(p)), length(dFdy(p))), fine = 1.0 - smoothstep(0.006, 0.03, px);
  float a = pkN(p * 2.7 + 4.0), b = pkN(p * 13.0 + a * 2.0), foot = 1.0 - smoothstep(0.0, 0.4, p.y), por = 0.2; vec3 c = diffuseColor.rgb;
  c *= 0.88 + 0.22 * a;
  if (L > 11.5) {
    float r = pkN(vec3(p.xz * 26.0, p.y * 3.2)), q = pkN(vec3(p.xz * 60.0, p.y * 9.0)); c *= mix(0.85, 0.5 + 0.62 * r + 0.2 * q, max(fine, 0.2)); c = mix(c, c * vec3(0.8, 1.02, 0.72), smoothstep(0.5, 0.9, a) * 0.5); por = 0.4; pkRough = 0.15;
  } else if (L > 1.95 && L < 4.2) {
    float u = L - 2.0, al = dot(p, vec3(1.1, 1.2, 0.9)), g = pkN(vec3(u * 150.0, al * 1.6, 3.0)), r = 0.5 + 0.5 * sin(u * 75.0 + pkN(vec3(u * 9.0, al * 0.9, 8.0)) * 11.0);
    c *= mix(1.0, 0.62 + 0.5 * g + 0.24 * r, max(fine, 0.25)); c = mix(c, vec3(dot(c, vec3(0.34))) * vec3(1.04, 1.0, 0.94), 0.45 * a * b + 0.12); por = 0.4; pkRough = 0.12;
  } else if (L > 4.5 && L < 5.5) {
    float s = pkN(vec3(p.xz * 6.0, p.y * 0.9)); c *= 0.8 + 0.24 * s; c *= 1.0 - 0.1 * fine * step(0.5, fract((p.x + p.z) * 160.0)); c = mix(c, c * vec3(0.8, 0.76, 0.66), smoothstep(0.55, 0.85, b) * 0.4); por = 0.35; pkRough = 0.2;
  } else if (L > 5.5 && L < 7.5) {
    float s = pkN(p * 70.0), st = pkN(vec3(p.xz * 11.0, p.y * 1.3)); vec3 raw = vec3(0.33, 0.32, 0.295) * (0.75 + 0.4 * a);
    if (L > 6.5) { float w = smoothstep(0.6, 0.68, b * 0.62 + pkN(p * 41.0) * 0.38 + foot * 0.05); c = mix(c * (0.84 + 0.2 * st), raw, w * 0.85); }
    c *= mix(1.0, 0.82 + 0.3 * s, fine); c *= 0.82 + 0.24 * st; c = mix(c, c * 0.45, step(0.87, s) * fine * 0.7); por = 0.35; pkRough = 0.2;
  } else if ((L > 7.5 && L < 8.5) || (L > 10.5 && L < 11.5)) {
    float s = pkN(vec3(p.xz * 17.0, p.y * 1.5)), k = pkN(p * 47.0), e = L > 10.5 ? 0.0 : 0.09, w = smoothstep(0.71 + e, 0.735 + e, b * 0.55 + k * 0.45 + foot * 0.07);
    c *= 0.86 + 0.2 * s; c = mix(c, c * 0.8 + 0.02, smoothstep(0.45, 0.75, k) * fine * 0.35); c = mix(c, vec3(0.085, 0.045, 0.03) + 0.05 * k, w * 0.8); pkRough = w * 0.25 - 0.14 + 0.14 * a;
  } else if (L > 8.5 && L < 9.5) { c *= 0.9 + 0.16 * step(0.5, fract(p.y * 90.0)) * fine; c *= 0.82 + 0.2 * b; pkGlow = 0.16; pkRough = -0.3; }
  else if (L > 9.5) { c = mix(c, vec3(0.12, 0.112, 0.1), 0.18 + 0.4 * b * a); pkRough = 0.15; }
  else { c *= 0.92 + 0.13 * b; pkRough = 0.1 * (b - 0.5); }
  c = mix(c, vec3(0.105, 0.09, 0.072), foot * (0.16 + 0.5 * a * b));
  c *= 1.0 - por * uWet; pkRough -= 0.32 * uWet; diffuseColor.rgb = c; }`;

export function propSurface(base: THREE.MeshStandardMaterialParameters, name: string, on: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial(base); m.name = name;
  if (on) {
    m.onBeforeCompile = (s) => {
      s.uniforms.uWet = globalUniforms.uWet;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec4 vPk;').replace('#include <color_vertex>', `#include <color_vertex>
vPk = vec4(position, length(normal));
#if defined(USE_COLOR) && defined(USE_INSTANCING_COLOR)
if (vPk.w > 8.5 && vPk.w < 10.5) vColor.rgb = color.rgb; // reflective bands and rubber keep their colour when a piece is tinted
#endif`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + NOISE).replace('#include <color_fragment>', '#include <color_fragment>\n' + BODY)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + pkRough, 0.12, 1.0);')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * pkGlow;');
    };
    m.customProgramCacheKey = () => 'prop-surface-v3';
  }
  m.userData.sharedMat = true; m.dispose = () => {};   // shared by every feature: disposing it would only force a new compile
  return m;
}
