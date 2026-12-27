import { cityArt } from './CityArt';
import { BLOCK, HALF, PITCH, SIDEWALK } from './Layout';

/**
 * Green ground of the city (?lawns=0 = as before): the grass photo is straw-brown, so parks and gardens read as one more
 * pale paving; its grain stays, its colour becomes a real lawn. The house blocks of Palm Flats get front lawns with a
 * paved drive per house, drawn by the pavement slab itself (no extra mesh or texture).
 */
/** GLSL: lawn colour at world xz p, k = grain (1 = mean). Needs baseHook's noise. */
export const GLSL_LAWN = /* glsl */ `
vec3 hbLawnCol(vec2 p, float k) {
  float broad = hbFbm(p * 0.035 + 5.0), tuft = hbN2(p * 0.55);
  vec3 g = mix(vec3(0.075, 0.15, 0.03), vec3(0.15, 0.215, 0.055), broad);
  g = mix(g, vec3(0.24, 0.215, 0.1), 0.35 * smoothstep(0.62, 0.9, tuft)); // dry spots
  return g * k;
}`;

/**
 * GLSL: grain of a mown lawn without a photo, about 0.6..1.4. Every layer fades out before its tufts get smaller than a pixel
 * (e = metres of ground under one pixel along the view), otherwise a flat view smears them into lines across the garden.
 */
export const GLSL_LAWN_GRAIN = /* glsl */ `
float hbLawnGrain(vec3 w, vec3 cam) {
  vec3 to = cam - w; float d = length(to), e = d * d * 0.0013 / max(abs(to.y), 0.3);
  vec2 p = mat2(0.819, 0.574, -0.574, 0.819) * w.xz, q = mat2(0.309, 0.951, -0.951, 0.309) * w.xz;
  float g = 0.30 * (hbN2(p * 2.6) - 0.5) * (1.0 - smoothstep(0.10, 0.30, e))
    + 0.45 * (hbN2(q * 8.0 + 3.1) - 0.5) * (1.0 - smoothstep(0.03, 0.10, e))
    + 0.65 * (hbN2(p * 27.0 + 7.7) - 0.5) * (1.0 - smoothstep(0.010, 0.032, e));
  float mow = sin(w.x * 3.6 + (hbN2(w.xz * 0.6) - 0.5) * 1.2); // lanes of the mower, 0.87 m
  return 1.0 + g + 0.055 * smoothstep(-0.5, 0.5, mow) * (1.0 - smoothstep(0.2, 0.6, e));
}`;

/** Hook for materials that carry the grass photo: put it after baseHook and the uv hooks. */
export const lawnHook = () => (s: { fragmentShader: string }) => {
  if (!cityArt.lawns) return;
  s.fragmentShader = s.fragmentShader
    .replace('void main() {', `${GLSL_LAWN}\nvoid main() {`)
    .replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb = hbLawnCol(vHbW.xz, clamp(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / 0.12, 0.45, 1.7));`);
};

/** GLSL constant: one bit per block (row bj, bit bi) that holds houses. */
export function houseBits(houses: { x: number; z: number }[]): string {
  const rows = new Array(HALF * 2).fill(0);
  if (cityArt.lawns) for (const h of houses) rows[Math.floor(h.z / PITCH) + HALF] |= 1 << (Math.floor(h.x / PITCH) + HALF);
  return `const int HB_HOUSE[${rows.length}] = int[${rows.length}](${rows.join(', ')});`;
}

const L = BLOCK / 2 - SIDEWALK, CELL = (2 * L) / 3;
/** GLSL: `float hbLawnAt(vec2 p)` 1 on the grass of a house block, 0 on drives, paths and everywhere else (BlockPlan.suburbs parcels). */
export const GLSL_HOUSE_LAWN = /* glsl */ `
float hbLawnAt(vec2 p) {
  vec2 b = floor(p / ${PITCH.toFixed(1)});
  if (b.x < ${(-HALF).toFixed(1)} || b.y < ${(-HALF).toFixed(1)} || b.x >= ${HALF.toFixed(1)} || b.y >= ${HALF.toFixed(1)}) return 0.0;
  if (((HB_HOUSE[int(b.y) + ${HALF}] >> (int(b.x) + ${HALF})) & 1) == 0) return 0.0;
  vec2 q = p - (b + 0.5) * ${PITCH.toFixed(1)}, a = abs(q);
  float inside = ${L.toFixed(2)} - max(a.x, a.y);
  // which street the parcel faces: the two outer columns face x, the middle one z
  bool fx = a.x > ${(CELL / 2).toFixed(3)};
  float along = fx ? q.y : q.x, deep = fx ? ${L.toFixed(2)} - a.x : ${L.toFixed(2)} - a.y;
  float t = along - (floor(along / ${CELL.toFixed(3)} + 0.5)) * ${CELL.toFixed(3)};
  float drive = smoothstep(1.62, 1.5, abs(t - 3.3)) * step(deep, 6.2);
  return smoothstep(0.0, 0.12, inside) * (1.0 - drive);
}`;
