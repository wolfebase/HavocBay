/**
 * GLSL: painted character of the districts by day, plus the small lights that belong to it at night (body of the wall shader, FacadeGlsl.ts, HB_DISTRICT).
 * Sunset Shore: one accent colour per building (striped crown, a coloured stair tower in the middle, neon along it). Rust Docks: rust runs, tar
 * wainscot, big stencilled berth numbers, sodium lamps over the wall. Palm Flats: clapboard, corner boards, coloured doors, porch lamps.
 * Everywhere: rain streaks and street dirt, so that no wall is a clean flat colour. Reads col, ur, y, H, topB, faceW, faceId, seed, tc, style, win.
 */
export const DISTRICT_DAY = /* glsl */ `
vec3 dayN = vec3(0.0); // light at night
{
  int dz = hbDist(vCen); float pu = fwidth(ur) * 1.2 + 0.004, pv = fwidth(y) * 1.2 + 0.004, sA = hbH1(vec2(seed, 71.0)), sB = hbH1(vec2(seed, 72.0)), nr = 1.0 - smoothstep(0.1, 0.5, max(pu, pv));
  float stk = hbN2(vec2(ur * 1.7 + seed * 40.0, y * 0.11 + faceId * 5.0));
  col *= (0.84 + 0.24 * stk) * (0.74 + 0.26 * smoothstep(0.0, 3.2, y - gH));
  if (dz == 5 && (style == 2.0 || style == 5.0 || style == 3.0)) {
    vec3 ac = sA < 0.28 ? vec3(0.62, 0.16, 0.1) : sA < 0.54 ? vec3(0.04, 0.34, 0.33) : sA < 0.74 ? vec3(0.66, 0.36, 0.08) : sA < 0.9 ? vec3(0.6, 0.18, 0.26) : vec3(0.05, 0.1, 0.24);
    float cx = abs(ur - faceW * 0.5), tw = clamp(faceW * 0.11, 1.3, 3.2), panel = step(13.0, faceW) * step(gH, y) * (1.0 - smoothstep(tw - pu, tw + pu, cx));
    float t3 = (H - y) / max(topB, 0.1) * 3.0, stripe = step(H - topB, y) * mix(step(0.5, fract(t3)), 0.5, smoothstep(0.2, 0.5, pv * 2.0));
    col = mix(col, ac * (0.8 + 0.3 * stk), clamp(panel * 0.9 + stripe, 0.0, 1.0));
    float ln = max((1.0 - smoothstep(0.06, 0.06 + pu, abs(cx - tw))) * step(13.0, faceW) * step(gH + 0.6, y), 1.0 - smoothstep(0.06, 0.06 + pv, abs(H - topB - 0.12 - y)));
    dayN = (ac * 1.4 + 0.12) * ln * 2.6 * (0.12 / (0.12 + 0.5 * max(pu, pv)));
  } else if (dz == 3) {
    float run = smoothstep(0.5, 0.86, hbN2(vec2(ur * 1.1 + seed * 11.0, y * 0.07)) * 0.75 + 0.25 * stk) * smoothstep(0.1, 0.9, y / H);
    if (style == 4.0) {
      col = mix(col, vec3(0.2, 0.07, 0.028) * (0.7 + 0.6 * stk), run * 0.8);
      col = mix(col, vec3(0.045, 0.045, 0.05), (1.0 - smoothstep(1.5 - pv, 1.5 + pv, y)) * 0.85);
      // berth number, seven strokes, 3.2 m high, worn
      float hN = min(3.2, H - 4.4); vec2 q = vec2(ur - faceW * (0.16 + 0.5 * sB), y - 2.1 ) / hN;
      if (hN > 1.6 && faceW > 14.0 && q.x > -0.1 && q.x < 1.5 && q.y > -0.05 && q.y < 1.05) {
        float dg = floor(q.x / 0.72), n = floor(hbH1(vec2(seed + dg, 74.0 + faceId)) * 9.99); vec2 g = vec2(q.x - dg * 0.72, q.y); float th = 0.12;
        vec4 A = n < 0.5 ? vec4(1, 1, 1, 0) : n < 1.5 ? vec4(0, 0, 0, 0) : n < 2.5 ? vec4(1, 0, 0, 1) : n < 3.5 ? vec4(1, 0, 0, 1) : n < 4.5 ? vec4(0, 1, 0, 1) : n < 5.5 ? vec4(1, 1, 0, 1) : n < 6.5 ? vec4(1, 1, 1, 1) : n < 7.5 ? vec4(1, 0, 0, 0) : n < 8.5 ? vec4(1, 1, 1, 1) : vec4(1, 1, 0, 1); // top, upper left, lower left, middle
        vec3 B = n < 0.5 ? vec3(1, 1, 1) : n < 1.5 ? vec3(1, 1, 0) : n < 2.5 ? vec3(1, 0, 1) : n < 3.5 ? vec3(1, 1, 1) : n < 4.5 ? vec3(1, 1, 0) : n < 5.5 ? vec3(0, 1, 1) : n < 6.5 ? vec3(0, 1, 1) : n < 7.5 ? vec3(1, 1, 0) : vec3(1, 1, 1);         // upper right, lower right, bottom
        if (n > 1.5 && n < 2.5) A.z = 1.0;
        float inX = step(0.0, g.x) * step(g.x, 0.55), up = step(0.5, g.y), L = step(g.x, th), Rr = step(0.55 - th, g.x);
        float ink = inX * step(0.0, g.y) * step(g.y, 1.0) * max(max(max(A.x * step(1.0 - th, g.y), B.z * step(g.y, th)), A.w * step(abs(g.y - 0.5), th * 0.5)), max(L * mix(A.z, A.y, up), Rr * mix(B.y, B.x, up)));
        ink *= 1.0 - step(abs(g.y - 0.3), 0.018) * step(0.1, g.y); // stencil bridge
        col = mix(col, vec3(0.52, 0.5, 0.44), ink * (0.45 + 0.5 * stk) * nr);
      }
    } else col = mix(col, col * vec3(0.6, 0.5, 0.45), run * 0.7);
    // lamps on brackets under the eaves: each throws a sodium pool down the wall
    float ly = min(H - 0.9, 6.0), sp = 8.0, lx = (fract(ur / sp) - 0.5) * sp, dn = ly - y, wd = 0.35 + 0.55 * max(dn, 0.0);
    float pool = step(0.0, dn) * exp(-lx * lx / (wd * wd)) * exp(-dn * 0.42) * step(0.25, hbH1(vec2(floor(ur / sp) + faceId * 9.0, seed * 7.0)));
    dayN = vec3(1.0, 0.5, 0.15) * (pool * (col * 5.0 + 0.06) + 2.5 * step(abs(lx), 0.22) * step(abs(dn), 0.09)) * (1.0 - 0.7 * win);
  } else if (style == 6.0) {
    if (sA < 0.6) { float cb = fract(y / 0.22); col *= 1.0 - nr * (0.3 * (1.0 - smoothstep(0.0, 0.16, cb)) + 0.08 * (1.0 - cb)); }
    vec3 tr6 = vec3(0.5, 0.48, 0.44); float ed = min(ur, faceW - ur);
    col = mix(col, tr6, (1.0 - smoothstep(0.16 - pu, 0.16 + pu, ed)) * step(0.0, ed));
    if (sB < 0.45) { vec2 st = vec2(ur, y) / vec2(0.55, 0.28); st.x += 0.5 * mod(floor(st.y), 2.0); float k = hbH1(floor(st) + seed); vec2 sf = abs(fract(st) - 0.5); col = mix(col, mix(vec3(0.2, 0.17, 0.14), vec3(0.34, 0.3, 0.25), k) * (1.0 - 0.45 * nr * step(0.44, max(sf.x, sf.y))), step(y, 1.05)); }
    float dx6 = ur - faceW * 0.5, hasD = step(0.5, hbH1(vec2(faceId, seed)));
    vec3 dc = sA < 0.25 ? vec3(0.42, 0.06, 0.05) : sA < 0.5 ? vec3(0.03, 0.2, 0.24) : sA < 0.75 ? vec3(0.5, 0.3, 0.05) : vec3(0.06, 0.14, 0.07);
    col = mix(col, tr6, hasD * step(abs(dx6), 0.7) * step(y, 2.36));
    col = mix(col, dc * (1.0 - 0.35 * nr * step(abs(abs(dx6) - 0.26), 0.02)), hasD * step(abs(dx6), 0.52) * step(y, 2.18));
    vec2 lp = vec2(dx6 - 0.95, y - 1.95); float dl = dot(lp, lp);
    dayN = vec3(1.0, 0.66, 0.34) * hasD * (step(dl, 0.012) * 3.0 + (col * 1.6 + 0.02) / (0.35 + dl * 1.4)) * step(0.3, sB);
  }
}
`;
