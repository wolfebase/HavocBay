/**
 * GLSL: what makes a district look like itself on the facades (Facade.ts, part of HB_DEEP): Neon Strip pink / cyan light drawings and glowing towers,
 * Crown Heights gold up-lighting on stone, Midline amber on brick, Sunset Shore coral and turquoise, Rust Docks a few sodium washes.
 * Everything is drawn by the wall shader: no meshes, no lights, no textures.
 */
export const DISTRICT_LOOK_GLSL = /* glsl */ `
/** mirror of Layout.districtAt: 0 Crown Heights, 1 Midline, 2 Neon Strip, 3 Rust Docks, 4 Palm Flats, 5 Sunset Shore, 6 outside the grid */
int hbDist(vec2 p){
  if (max(abs(p.x), abs(p.y)) > 500.0) return 6;
  float r = length(p) / 492.0;
  if (r < 0.3) return 0;
  if (p.y > 270.6) return 5;
  if (p.x < -246.0) return 3;
  if (p.x > 221.4 && p.y < 0.0) return 4;
  if (p.x > 0.0 && p.y > 0.0 && r < 0.75) return 2;
  return r < 0.62 ? 1 : 4;
}
vec3 hbNeonCol(float h){ return h < 0.36 ? vec3(1.0, 0.13, 0.52) : h < 0.72 ? vec3(0.08, 0.82, 1.0) : h < 0.88 ? vec3(0.56, 0.24, 1.0) : vec3(1.0, 0.66, 0.3); }
/** colour of the up-lighters of a building; black = none */
vec3 hbWashCol(int dk, float seed){
  float h = hbH1(vec2(seed, 51.0)), on = hbH1(vec2(seed, 53.0));
  if (dk == 2) return on < 0.9 ? hbNeonCol(h) * 1.25 : vec3(0.0);
  if (dk == 0) return on < 0.6 ? (h < 0.75 ? vec3(1.0, 0.68, 0.34) : vec3(0.5, 0.95, 0.62)) : vec3(0.0);
  if (dk == 1) return on < 0.5 ? vec3(1.0, 0.6, 0.27) : vec3(0.0);
  if (dk == 5) return on < 0.7 ? (h < 0.5 ? vec3(1.0, 0.42, 0.34) : vec3(0.16, 0.85, 0.8)) : vec3(0.0);
  if (dk == 3) return on < 0.35 ? vec3(1.0, 0.52, 0.16) * 0.8 : vec3(0.0);
  return vec3(0.0);
}
/** line drawing on a casino wall: distance (m) to the nearest tube; p = metres from the face centre / above the canopy; id = which piece of the drawing */
float hbDrawing(vec2 p, float kind, out float id){
  if (kind < 0.34) {          // sunburst fans
    vec2 q = vec2(mod(p.x + 4.0, 8.0) - 4.0, mod(p.y, 6.0)); float r = length(q + vec2(0.0, 0.2)), a = atan(q.x, q.y + 0.2) / 0.3142;
    float ray = r > 1.5 && r < 5.0 ? abs(fract(a) - 0.5) * 0.3142 * r : 9.0;
    id = floor(a) * 0.12 + floor((p.x + 4.0) / 8.0) * 0.3;
    return min(ray, min(abs(r - 1.3), abs(r - 5.2)));
  } else if (kind < 0.6) {    // rolling waves
    float w = p.y + sin(p.x * 0.55) * 0.9 + 0.35 * sin(p.x * 1.3 + 1.0); id = floor(w / 1.3) * 0.17 + p.x * 0.02;
    return abs(fract(w / 1.3) - 0.5) * 1.3 * 0.8;
  } else if (kind < 0.82) {   // chevrons
    float w = p.y - abs(mod(p.x + 3.5, 7.0) - 3.5) * 0.9; id = floor(w / 1.5) * 0.14;
    return abs(fract(w / 1.5) - 0.5) * 1.5 * 0.74;
  }
  float c = floor(p.x / 1.1);  // equaliser bars
  id = c * 0.21; return p.y < 1.0 + 9.0 * hbN2(vec2(c * 0.7, uTime * 0.9)) ? abs(fract(p.x / 1.1) - 0.5) * 1.1 : 9.0;
}
`;
