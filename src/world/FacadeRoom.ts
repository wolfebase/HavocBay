/**
 * GLSL: rooms behind the upper windows (interior mapping), used by the facade shader near the camera (Facade.ts, HB_DEEP).
 * p = point on the glass (metres from the room's lower left corner), v = view ray in face space (x right, y up, z INTO the room).
 * Returns wall colour x light of one ceiling lamp; the caller tints it (lit at night) or dims it (daylight).
 */
export const UPPER_ROOM_GLSL = /* glsl */ `
vec3 hbUpperRoom(vec2 p, vec3 v, float W, float H, float D, vec2 id, bool office) {
  vec3 vv = vec3(abs(v.x) < 1e-3 ? 1e-3 : v.x, abs(v.y) < 1e-3 ? 1e-3 : v.y, max(v.z, 0.05));
  float tx = ((vv.x > 0.0 ? W : 0.0) - p.x) / vv.x, ty = ((vv.y > 0.0 ? H - 0.35 : 0.05) - p.y) / vv.y, tz = D / vv.z;
  ty = max(ty, 0.0);
  float t = min(min(tx, ty), tz);
  vec3 h = vec3(p, 0.0) + vv * t;
  float a = hbH1(id + 3.1), b = hbH1(id * 1.7 + 9.2), c2 = hbH1(id * 0.63 + 1.9);
  vec3 wallT = office ? mix(vec3(0.72, 0.74, 0.74), vec3(0.62, 0.6, 0.56), a) : a < 0.3 ? vec3(0.8, 0.72, 0.6) : a < 0.5 ? vec3(0.62, 0.68, 0.62) : a < 0.7 ? vec3(0.76, 0.6, 0.52) : a < 0.85 ? vec3(0.56, 0.62, 0.72) : vec3(0.82, 0.8, 0.76);
  vec3 c; float lampY = H - 0.45;
  if (t >= tz - 1e-4) {
    c = wallT;
    if (office) c *= 0.72 + 0.28 * step(0.03, abs(fract(h.x / 1.5) - 0.5)) ;                     // partition panels
    else if (b < 0.4) c = mix(c, mix(vec3(0.2, 0.25, 0.35), vec3(0.7, 0.35, 0.2), c2), step(abs(h.x - W * (0.3 + 0.4 * c2)), 0.38) * step(abs(h.y - 1.65), 0.26)); // picture
    else if (b < 0.7) c = mix(c, vec3(0.34, 0.24, 0.17), step(abs(h.x - W * (0.25 + 0.5 * c2)), 0.42) * step(h.y, 2.1));                                  // door
    else { float sx = step(abs(h.x - W * 0.5), W * 0.32) * step(h.y, 1.95); float bk = hbH1(floor(vec2(h.x / 0.09, h.y / 0.36)) + id); c = mix(c, step(0.1, fract(h.y / 0.36)) * mix(vec3(0.3, 0.16, 0.1), vec3(0.6, 0.5, 0.34), bk) * (0.5 + 0.5 * bk), sx); } // bookcase
  } else if (t >= ty - 1e-4) {
    if (vv.y < 0.0) c = office ? vec3(0.3, 0.32, 0.36) : mix(vec3(0.42, 0.29, 0.19), vec3(0.45, 0.42, 0.38), step(0.5, c2)) * (0.85 + 0.15 * step(0.5, fract(h.x * 4.0)));
    else {
      c = vec3(0.8);
      if (office) c += 1.6 * step(abs(fract(h.x / 1.5) - 0.5), 0.36) * step(abs(fract(h.z / 1.8) - 0.5), 0.09);   // ceiling light panels
      else c += 1.4 * smoothstep(0.45, 0.1, length(h.xz - vec2(W * 0.5, D * 0.45)));                                  // ceiling lamp
    }
  } else c = wallT * 0.86;
  // something standing in the room: sofa / table / desk rows, now and then a person
  float zm = D * (0.35 + 0.25 * b), tm = zm / vv.z;
  if (tm < t) {
    vec2 q = p + vv.xy * tm; float fx = office ? abs(fract(q.x / 1.8) - 0.5) * 1.8 : abs(q.x - W * (0.35 + 0.3 * c2)), ob = step(fx, office ? 0.72 : 0.85) * step(q.y, office ? 0.78 : 0.45 + 0.4 * a);
    if (office) ob = max(ob, step(fx, 0.26) * step(q.y, 1.22) * step(0.35, hbH1(vec2(floor(q.x / 1.8), id.y))));
    vec3 oc = mix(vec3(0.16, 0.13, 0.11), vec3(0.3, 0.22, 0.24), c2);
    if (hbH1(id * 2.3 + 7.7) > 0.82) { vec2 d = q - vec2(W * (0.3 + 0.4 * a), 0.0); float pr = max(step(length((d - vec2(0.0, 1.6)) * vec2(1.15, 1.0)), 0.13), step(abs(d.x), 0.21 - 0.05 * step(d.y, 0.8)) * step(d.y, 1.42)); if (pr > 0.5) oc = d.y > 1.42 ? vec3(0.4, 0.27, 0.2) : mix(vec3(0.2, 0.25, 0.4), vec3(0.5, 0.2, 0.16), b); ob = max(ob, pr); }
    if (ob > 0.5) { c = oc; h = vec3(q, zm); }
  }
  vec3 L = h - vec3(W * 0.5, lampY, D * 0.45); if (office) L.x *= 0.25;
  return c * (0.22 + 1.15 / (1.0 + 0.75 * dot(L, L)));
}
`;
