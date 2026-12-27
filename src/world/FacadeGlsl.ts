import { DISTRICT_DAY } from './DistrictDay';
import { SHOP_ROOM_GLSL } from './FacadeShop';
import { UPPER_ROOM_GLSL } from './FacadeRoom';
import { DISTRICT_LOOK_GLSL } from './DistrictLook';
import { TRIM_GLSL } from './FacadeTrim';

/** The wall shader's text (material and shell geometry: Facade.ts). Runs for every building; HB_* defines are the switches in CityArt.ts. */
export const FACADE_FRAG = /* glsl */ `
uniform sampler2D tShopNames; uniform sampler2D tBrickA; uniform sampler2D tBrickB; uniform sampler2D tPlaster; uniform sampler2D tWhite; uniform sampler2D tConc; uniform sampler2D tBrickN;
flat varying vec4 vB; flat varying vec4 vGeo; flat varying vec2 vCen; varying float vPart;
float hbWin; float hbRough; float hbMetal; vec3 hbEmit; vec3 hbNt; vec3 hbT; float hbWall;
const int HB_FONT[16] = int[16](11245, 27566, 14627, 27502, 31143, 31140, 23533, 29847, 18727, 24557, 27501, 11114, 27556, 27565, 14478, 29842);
${SHOP_ROOM_GLSL}
${UPPER_ROOM_GLSL}
${DISTRICT_LOOK_GLSL}
${TRIM_GLSL}
float hbBox(vec2 f, vec2 lo, vec2 hi, vec2 aa){
  vec2 a = smoothstep(lo - aa, lo + aa, f) * (1.0 - smoothstep(hi - aa, hi + aa, f));
  return a.x * a.y;
}
vec3 hbLightTint(float r, float r2, float neon){
  if (r < 0.60 - neon * 0.3) return vec3(1.0, 0.72, 0.42);
  if (r < 0.82 - neon * 0.3) return vec3(0.80, 0.87, 1.0);
  if (r < 0.88 - neon * 0.2) return vec3(0.86, 1.0, 0.9);
  if (r < 0.94 - neon * 0.1) return vec3(0.35, 0.5, 1.0) * (0.55 + 0.45 * sin(uTime * 13.0 + r2 * 40.0) * sin(uTime * 3.1 + r2 * 21.0));
  return r2 < 0.33 ? vec3(1.0, 0.35, 0.7) : r2 < 0.66 ? vec3(0.4, 1.0, 0.55) : vec3(1.0, 0.55, 0.2);
}
`;

export const FACADE_MAIN = /* glsl */ `
{
  hbWin = 0.0; hbRough = 0.85; hbMetal = 0.0; hbEmit = vec3(0.0); hbNt = vec3(0.0, 0.0, 1.0); hbWall = 0.0; hbT = vec3(1.0, 0.0, 0.0);
  float style = floor(vB.x + 0.5); float seed = vB.y; float shop = vB.z; float fh = vB.w;
  float base = vGeo.x, H = vGeo.y;
  vec3 tc = diffuseColor.rgb;
  float y = vHbW.y - base;
  bool wall = abs(vHbN.y) < 0.5 && vPart < 0.5;
  float neon = style == 7.0 ? 1.0 : 0.0;
  #ifdef HB_TRIMMESH
  {
    // ---- modelled ledges, cornices and piers (FacadeTrim.ts) ----
    vec2 tw = abs(vHbN.y) > 0.5 ? vHbW.xz : vec2(abs(vHbN.x) > 0.5 ? vHbW.z : vHbW.x, vHbW.y);
    vec3 trc = style == 0.0 ? mix(vec3(0.5, 0.53, 0.57), tc * 0.55, 0.45) : style == 1.0 ? vec3(0.66, 0.61, 0.54) : style == 2.0 ? mix(vec3(0.56, 0.53, 0.47), tc * 0.62, 0.4) : style == 4.0 ? tc * 0.45 : style == 6.0 ? mix(vec3(0.58, 0.56, 0.52), vec3(0.24, 0.21, 0.19), step(y, 1.0)) : style == 7.0 ? vec3(0.62, 0.47, 0.2) : texture2D(tConc, tw / 4.5).rgb * mix(tc, vec3(0.75), 0.35) * 1.45;
    if (style == 1.0 && vPart > 9.5) trc = (hbH1(vec2(seed, 1.0)) > 0.5 ? texture2D(tBrickA, tw / 2.4).rgb : texture2D(tBrickB, tw / 2.4).rgb) * tc * 1.6;
    float gr = hbN2(tw * 0.9 + seed * 7.0) * 0.6 + hbN2(tw * vec2(5.0, 1.1)) * 0.4;
    trc *= 0.8 + 0.34 * gr;
    trc *= vHbN.y < -0.5 ? 0.5 : vHbN.y > 0.5 ? 0.86 : 1.0;
    diffuseColor.rgb = trc; hbRough = style == 0.0 ? 0.38 : style == 7.0 ? 0.35 : 0.82; hbMetal = style == 0.0 ? 0.65 : style == 7.0 ? 0.75 : style == 4.0 ? 0.3 : 0.0;
    if (style == 7.0 && abs(vHbN.y) < 0.5) {
      float nh = hbH1(vec2(seed, 9.0)); vec3 nc = nh < 0.33 ? vec3(1.0, 0.15, 0.6) : nh < 0.66 ? vec3(0.1, 0.9, 1.0) : vec3(0.7, 0.3, 1.0);
      float ty = abs(fract(y / 6.0 + 0.5) - 0.5) * 6.0, tb = 1.0 - smoothstep(0.05, 0.05 + fwidth(y) * 1.2 + 0.002, ty);
      diffuseColor.rgb = mix(diffuseColor.rgb, nc, tb * 0.6); hbEmit = nc * tb * (0.3 + 2.6 * uNight);
    }
  }
  #else
  if (!wall) {
    // ---- roofs / parapets ----
    if (vPart > 1.9) {
      float g = 0.85 + 0.3 * hbN2(vHbW.xz * 0.6) * hbN2(vHbW.xz * 0.21 + seed * 9.0);
      // from the air the city IS its roofs: tar, gravel, white membrane, red clay deck or a planted roof, with seams and stains
      float rk = hbH1(vec2(seed, 3.1));
      vec3 rc = rk < 0.3 ? vec3(0.075, 0.077, 0.085) : rk < 0.55 ? vec3(0.2, 0.175, 0.145) : rk < 0.7 ? vec3(0.33, 0.33, 0.315) : rk < 0.86 ? vec3(0.25, 0.115, 0.075) : vec3(0.085, 0.135, 0.05); // linear values: 0.33 already reads as light grey in the sun
      vec2 rp = vHbW.xz / vec2(2.4, 9.0), rw = fwidth(rp) * 1.2 + 0.012;
      vec2 rs = (1.0 - smoothstep(rw * 0.5, rw * 1.5, 0.5 - abs(fract(rp) - 0.5))) * (1.0 - smoothstep(0.15, 0.4, rw));
      float seam = rk < 0.88 ? max(rs.x, rs.y) : 0.0;
      float pond = smoothstep(0.5, 0.72, hbN2(vHbW.xz * 0.13 + seed * 31.0) * 0.6 + hbN2(vHbW.xz * 0.4 + seed * 17.0) * 0.4);
      float patchy = hbH1(floor(vHbW.xz / vec2(4.8, 9.0)) + seed * 23.0);
      diffuseColor.rgb = rc * g * (0.86 + 0.28 * patchy * (1.0 - smoothstep(0.2, 0.6, rw.x))) * (1.0 - 0.3 * seam) * (1.0 - 0.38 * pond);
      hbRough = 0.95;
    } else {
      diffuseColor.rgb = (style == 0.0 ? vec3(0.45, 0.47, 0.5) : mix(tc * 0.6, vec3(0.36, 0.34, 0.31), 0.55)) * (0.72 + 0.36 * hbN2(vHbW.xz * 0.8));
      hbRough = 0.8;
    }
  } else {
    hbWall = 1.0;
    // ---- face coordinates ----
    #ifdef ROUND
      vec2 dv = vHbW.xz - vCen; float rad = 0.5 * vGeo.z;
      float faceW = 6.2831853 * rad;
      float ur = (3.14159265 - atan(dv.y, dv.x)) * rad;   // increases to the viewer's right
      float faceId = 0.0;
      hbT = normalize(vec3(dv.y, 0.0, -dv.x));            // = cross(up, n)
    #else
      bool fx = abs(vHbN.x) > 0.5;
      // face-right axis = cross(up, n): u runs left->right as seen from outside on every orientation
      vec2 rgt = fx ? vec2(0.0, -sign(vHbN.x)) : vec2(sign(vHbN.z), 0.0);
      float u = dot(vHbW.xz - vCen, rgt);
      float faceW = fx ? vGeo.w : vGeo.z;
      float ur = u + faceW * 0.5;
      float faceId = dot(sign(vHbN), vec3(1.0, 0.0, 2.0));
      hbT = vec3(rgt.x, 0.0, rgt.y);
    #endif
    // ---- base material per style ----
    vec2 tuv = vec2(ur + faceId * 7.3, vHbW.y);
    vec3 wallc; float wallR = 0.9; float wallM = 0.0;
    if (style == 1.0) {
      vec3 b = hbH1(vec2(seed, 1.0)) > 0.5 ? texture2D(tBrickA, tuv / 2.4).rgb : texture2D(tBrickB, tuv / 2.4).rgb;
      wallc = b * tc * 1.6;
      vec3 nb = texture2D(tBrickN, tuv / 2.4).xyz * 2.0 - 1.0;
      hbNt = normalize(vec3(nb.xy * 0.9, nb.z));
    } else if (style == 2.0 || style == 6.0 || style == 7.0) {
      vec3 p = hbH1(vec2(seed, 2.0)) > 0.5 ? texture2D(tPlaster, tuv / 3.5).rgb : texture2D(tWhite, tuv / 3.5).rgb;
      wallc = mix(vec3(dot(p, vec3(0.33))), p, 0.4) * tc * (style == 7.0 ? 1.9 : 0.78 + 0.26 * hbH1(vec2(seed, 73.0))); // casino colours are very dark by themselves
    } else if (style == 3.0 || style == 5.0) {
      vec3 c = texture2D(tConc, tuv / 4.5).rgb;
      wallc = c * tc * 1.35;
      if (style == 3.0) { float by = vHbW.y * 3.3, bw2 = fwidth(by); wallc *= 1.0 - 0.08 * smoothstep(0.5 - bw2, 0.5 + bw2, fract(by)) * (1.0 - smoothstep(0.15, 0.35, bw2)); }
    } else if (style == 4.0) {
      // corrugated cladding: ridges every 0.2 m
      float k = ur * 31.4159;
      float fwr = fwidth(ur) * 5.0;
      float amp = 1.0 - smoothstep(0.3, 1.0, fwr);
      hbNt = normalize(vec3(cos(k) * 0.55 * amp, 0.0, 1.0));
      wallc = tc * (0.85 + 0.15 * sin(k) * amp) * (0.75 + 0.35 * hbN2(tuv * vec2(0.3, 0.12) + seed * 5.0));
      wallc = mix(wallc, wallc * vec3(0.8, 0.55, 0.4), smoothstep(0.55, 0.8, hbFbm(tuv * 0.15)) * 0.6); // rust streaks
      wallR = 0.6; wallM = 0.35;
    } else {
      wallc = tc * 0.5; wallR = 0.3; wallM = 0.6; // glass curtain-wall spandrel (overridden below)
    }
    vec3 glassc = vec3(0.025, 0.035, 0.045);
    float glassR = 0.1, glassM = 0.85;

    // ---- floors and window cells ----
    float gH = shop > 0.5 ? 4.6 : 0.0;
    float topB = (style == 1.0 || style == 5.0) ? 1.1 : style == 2.0 ? 1.4 : 0.7;
    float cw0 = style == 0.0 ? 1.5 : style == 1.0 ? 2.1 : style == 2.0 ? 2.6 : style == 3.0 ? 2.8 : style == 4.0 ? 2.4 : style == 5.0 ? 1.8 : style == 6.0 ? 3.4 : 3.0;
    float ncol = max(1.0, floor(faceW / cw0 + 0.02));
    float cwid = faceW / ncol;
    vec2 cc = vec2(ur / cwid, (y - gH) / fh);
    vec2 id = floor(cc); vec2 f = fract(cc);
    vec2 daa = fwidth(cc);
    vec2 aa = daa * 0.75 + 0.002;
    float fade = smoothstep(0.25, 0.6, max(daa.x, daa.y));
    float upper = step(gH, y) * (1.0 - step(H - topB, y));
    if (shop < 0.5) upper *= step(0.9, y); // no windows in the plinth
    vec2 lo = vec2(0.2, 0.25), hi = vec2(0.8, 0.82);
    if (style == 0.0) { lo = vec2(0.03, 0.26); hi = vec2(0.97, 0.99); }
    else if (style == 1.0) { lo = vec2(0.24, 0.24); hi = vec2(0.76, 0.8); }
    else if (style == 2.0) { lo = vec2(0.04, 0.1); hi = vec2(0.96, 0.82); }
    else if (style == 3.0) { lo = vec2(0.0, 0.4); hi = vec2(1.0, 0.86); }
    else if (style == 4.0) { lo = vec2(0.15, 0.62); hi = vec2(0.85, 0.85); upper *= step(H - 3.2, y); }
    else if (style == 5.0) { lo = vec2(0.22, 0.28); hi = vec2(0.78, 0.82); }
    else if (style == 6.0) { lo = vec2(0.32, 0.3); hi = vec2(0.68, 0.78); }
    else if (style == 7.0) { lo = vec2(0.35, 0.35); hi = vec2(0.65, 0.7); upper *= step(0.5, hbH1(vec2(seed, id.y))); }
    bool mural = false;
    #ifdef HB_DISTRICT
      mural = style == 7.0 && hbH1(vec2(seed, 61.0)) < 0.7; if (mural) upper = 0.0; // light drawing instead of windows
      if (style == 0.0) fade = smoothstep(0.18, 0.45, max(daa.x, daa.y));             // fine glass grid: average earlier, before it flickers
    #endif
    float area = (hi.x - lo.x) * (hi.y - lo.y);
    #ifdef HB_DEEP
      if (style == 3.0) { lo.x = -1.0; hi.x = 2.0; } // ribbon windows run on: no seam between two cells
    #endif
    float wm = hbBox(f, lo, hi, aa);
    float win = mix(wm, area, fade) * upper;
    vec2 fo = f, ido = id; vec2 cellM = vec2(cwid, fh); float reveal = 0.0, frameG = 0.0, paneAO = 1.0; vec3 revN = vec3(0.0); vec3 vfU = vec3(0.0, 0.0, 1.0); float deepK = 0.0;
    #ifdef HB_DEEP
    if (y > gH && wm * upper > 0.002) {
      // the glass sits back in the wall: follow the view ray from the wall plane to the glass plane; what it meets on the way is the reveal
      vec3 Vu = normalize(vHbW - cameraPosition);
      vfU = vec3(dot(Vu, hbT), Vu.y, max(0.06, -dot(Vu, normalize(vHbN))));
      deepK = 1.0 - smoothstep(0.09, 0.26, max(daa.x, daa.y));
      float dR = (style == 0.0 ? 0.1 : style == 1.0 ? 0.24 : style == 2.0 ? 0.85 : style == 3.0 ? 0.42 : style == 4.0 ? 0.14 : style == 5.0 ? 0.32 : style == 6.0 ? 0.12 : 0.22) * deepK;
      vec2 stp = vfU.xy / vfU.z / cellM;                 // cells per metre of depth
      vec2 lim = vec2(vfU.x > 0.0 ? hi.x : lo.x, vfU.y > 0.0 ? hi.y : lo.y);
      vec2 sr = vec2(abs(stp.x) < 1e-4 ? 1e-4 : stp.x, abs(stp.y) < 1e-4 ? 1e-4 : stp.y);
      vec2 dh = max((lim - f) / sr, vec2(0.0));          // depth at which the ray meets the side / head or sill
      float dm = min(dh.x, dh.y);
      vec2 fg = f + stp * min(dm, dR);
      if (dm < dR) {
        reveal = wm; revN = dh.x < dh.y ? vec3(-sign(vfU.x), 0.0, 0.25) : vec3(0.0, -sign(vfU.y), 0.25);
        paneAO = (1.0 - 0.45 * dm / max(dR, 0.01)) * (dh.y < dh.x ? (vfU.y > 0.0 ? 0.55 : 1.12) : 0.85);
      }
      if (style == 3.0) { id.x += floor(fg.x); fg.x = fract(fg.x); lo.x = 0.0; hi.x = 1.0; }
      f = fg;
      // window frame and glazing bars, in the glass plane
      vec2 m0 = (f - lo) * cellM, m1 = (hi - f) * cellM, w2 = daa * cellM * 0.8 + 0.004;
      float e = min(min(m0.x, m1.x), min(m0.y, m1.y)), wF = style == 0.0 ? 0.0 : 0.06, wB = 0.028, ew = max(w2.x, w2.y);
      frameG = style == 0.0 ? 0.0 : 1.0 - smoothstep(wF - ew, wF + ew, e);
      vec2 ctr = (lo + hi) * 0.5 * cellM, q = f * cellM; float sty = hbH1(vec2(seed, 21.0));
      float bv = 1.0 - smoothstep(wB, wB + w2.x, abs(q.x - ctr.x)), bh = 1.0 - smoothstep(wB, wB + w2.y, abs(q.y - ctr.y));
      if (style == 1.0) frameG = max(frameG, sty < 0.5 ? bh : max(bv, 1.0 - smoothstep(wB, wB + w2.y, abs(q.y - ctr.y - 0.42))));
      else if (style == 2.0) frameG = max(frameG, bv);
      else if (style == 5.0) frameG = max(frameG, sty < 0.6 ? bv : 1.0 - smoothstep(wB, wB + w2.y, abs(q.y - ctr.y + 0.45)));
      else if (style == 4.0 || style == 6.0) frameG = max(frameG, max(bv, bh));
      frameG *= deepK * (1.0 - step(0.001, reveal));
      if (reveal <= 0.0) paneAO = mix(1.0, (0.5 + 0.5 * smoothstep(0.0, 0.55, m1.y)) * (0.75 + 0.25 * smoothstep(0.0, 0.25, min(m0.x, m1.x))), deepK * (style == 0.0 ? 0.35 : 1.0));
      if (reveal > 0.0) { reveal = 1.0; }
      win *= 1.0 - max(reveal, frameG);
    }
    #endif

    // per-window randomness
    vec2 wid = id + vec2(faceId * 61.0 + seed * 97.0, seed * 13.0);
    float r1 = hbH1(wid), r2 = hbH1(wid.yx * 1.37 + 3.7), r3 = hbH1(wid * 0.71 + 5.3);
    float floorBias = hbH1(vec2(id.y + seed * 7.0, 2.0));
    float litP = clamp(0.35 * (0.4 + 1.2 * floorBias), 0.0, 0.85);
    if (style == 0.0) litP = step(0.58, hbH1(vec2(floor(id.x / 4.0) + faceId * 9.0, id.y + seed * 31.0))) * 0.85; // office floors lit in groups
    float lit = step(r1, litP);
    float bright = 0.3 + 0.75 * r2;
    vec3 ltint = style == 0.0 ? vec3(0.82, 0.9, 1.0) : hbLightTint(r3, r1, neon);
    #ifdef HB_DISTRICT
      if (style == 0.0) { // offices: most floors warm, some neutral, few cool; never plain white
        float ot = hbH1(vec2(floor(id.x / 4.0) + faceId * 5.0, id.y + seed * 17.0));
        ltint = ot < 0.6 ? vec3(1.0, 0.7, 0.4) : ot < 0.86 ? vec3(0.95, 0.82, 0.64) : vec3(0.6, 0.78, 1.0); bright = 0.22 + 0.5 * r2 * r2;
      }
    #endif
    vec2 f2 = clamp((f - lo) / (hi - lo), 0.0, 1.0);
    float room = 0.7 + 0.45 * f2.y - 0.25 * pow(abs(f2.x - 0.5) * 2.0, 3.0);
    float blind = step(0.6, hbH1(wid + 11.0)) * step(1.0 - hbH1(wid + 17.0) * 0.6, f2.y);
    room *= 1.0 - blind * (0.6 - 0.2 * step(0.5, fract(f2.y * 14.0)));
    float sideC = step(0.55, hbH1(wid + 51.0)) * (1.0 - smoothstep(0.2, 0.24, f2.x) + smoothstep(0.76, 0.8, f2.x));
    room *= 1.0 - 0.55 * sideC * (1.0 - fade);
    if (style == 0.0) room *= 0.75 + 0.25 * step(0.6, fract(f2.y * 3.0));
    vec3 roomC = vec3(1.0); float roomK = 0.0;
    #ifdef HB_DEEP
      float dUp = distance(vHbW, cameraPosition);
      if (deepK > 0.0 && dUp < 95.0 && win > 0.01) {
        roomK = 1.0 - smoothstep(70.0, 95.0, dUp);
        float bays = style == 0.0 ? 4.0 : style == 3.0 ? 2.0 : 1.0; // office floors and ribbon windows: one room behind several panes
        float bx0 = mod(id.x, bays);
        vec2 rid = vec2(floor(id.x / bays) + faceId * 61.0 + seed * 97.0, id.y + seed * 13.0);
        roomC = hbUpperRoom(vec2((bx0 + f.x) * cwid, f.y * fh), vfU, bays * cwid, fh, style == 0.0 ? 7.0 : 3.6, rid, style == 0.0 || style == 5.0 || style == 3.0);
      }
    #endif
    vec3 emitWin = ltint * bright * lit * mix(vec3(room), roomC * 1.55 * (1.0 - blind * 0.6) * (1.0 - 0.55 * sideC), roomK) * wm * (1.0 - max(reveal, frameG));
    vec3 emitAvg = vec3(0.9, 0.78, 0.6) * (style == 0.0 ? mix(0.3, litP, 0.18) : litP) * 0.7 * area; // office groups would read as a black / cream chequer from the air
    hbEmit += mix(emitWin, emitAvg, fade) * upper * uNight;

    // style-specific facade elements
    vec3 col = wallc;
    if (style == 0.0) {
      // spandrel bands + mullions; glass everywhere else
      float mull = 1.0 - hbBox(fo, vec2(0.03, -1.0), vec2(0.97, 2.0), aa);
      mull = mix(mull, 0.06, fade);
      vec3 spand = tc * 0.35 + 0.03;
      col = mix(spand, vec3(0.6, 0.62, 0.65), mull);
      glassc = tc * 0.12 + 0.01;
      glassR = 0.03 + 0.08 * hbH1(wid + 2.0); glassM = 1.0;
      float nf = 1.0 - smoothstep(0.03, 0.12, max(daa.x, daa.y)); // fade per-pane distortion well before it aliases
      float tilt = (hbH1(wid + 5.0) - 0.5) * 0.05 * nf;
      hbNt = normalize(vec3(tilt, (hbH1(wid + 8.0) - 0.5) * 0.035 * nf, 1.0));
      glassR = mix(0.18, glassR, nf);
      wallR = 0.35; wallM = 0.8;
    } else if (style == 1.0 || style == 5.0) {
      // stone lintels and sills around punched windows
      float sill = hbBox(fo, vec2(lo.x - 0.05, lo.y - 0.07), vec2(hi.x + 0.05, lo.y), aa) + hbBox(fo, vec2(lo.x - 0.03, hi.y), vec2(hi.x + 0.03, hi.y + 0.06), aa);
      col = mix(col, vec3(0.5, 0.47, 0.42), clamp(sill, 0.0, 1.0) * (1.0 - fade) * upper);
      #ifndef HB_DEEP
      float frame = hbBox(fo, lo - 0.025, hi + 0.025, aa) - wm;
      col = mix(col, vec3(0.85), clamp(frame, 0.0, 1.0) * (1.0 - fade) * upper);
      #endif
    } else if (style == 2.0) {
      // art-deco balcony slabs + railings + pilaster fins every 3 bays
      float slab = (1.0 - smoothstep(0.08 - aa.y, 0.08 + aa.y, fo.y)) * upper;
      float rail = step(0.1, fo.y) * (1.0 - step(0.42, fo.y)) * upper;
      float bars = step(0.85, fract(ur * 6.0)) * (1.0 - fade) + fade * 0.15;
      float railTop = smoothstep(0.035, 0.0, abs(fo.y - 0.42)) * upper;
      float fin = step(mod(ido.x, 3.0), 0.0) * (1.0 - smoothstep(0.08, 0.1, fo.x));
      win *= 1.0 - fin; if (fin > 0.5) { reveal = 0.0; frameG = 0.0; }
      vec3 dec = mix(vec3(0.58, 0.55, 0.49), tc * 0.66, 0.35);
      col = mix(col, dec, clamp(slab + fin * upper, 0.0, 1.0));
      #ifdef HB_DEEP
        float rl = clamp(max(rail * bars, railTop), 0.0, 1.0); win *= 1.0 - rl; frameG *= 1.0 - rl; if (rl > 0.5) reveal = 0.0;
        col = mix(col, dec * 0.85, rail * bars);
      #endif
      glassc = mix(glassc, dec * 0.8, rail * bars * 0.8);
      glassc = mix(glassc, dec * 0.9, railTop);
      col = mix(col, dec * 0.9, railTop);
    } else if (style == 3.0) {
      // deep reveals: darken the band just above/below the ribbon window
      float rev = smoothstep(0.1, 0.0, abs(fo.y - lo.y)) + smoothstep(0.08, 0.0, abs(fo.y - hi.y));
      col *= 1.0 - 0.45 * clamp(rev, 0.0, 1.0) * upper * (1.0 - fade);
      float fin = step(mod(ido.x, 2.0), 0.0) * (1.0 - step(0.12, fo.x));
      win *= 1.0 - fin; if (fin > 0.5) { reveal = 0.0; frameG = 0.0; }
      col *= 1.0 - fin * 0.15;
    } else if (style == 4.0) {
      // roller doors on the ground floor
      float dw = 9.0; float dx = fract(ur / dw); float did = floor(ur / dw);
      float door = step(0.25, dx) * step(dx, 0.75) * step(y, 4.4) * step(0.3, hbH1(vec2(did, seed)));
      float ry = y * 6.0, rw = fwidth(ry);
      col = mix(col, vec3(0.42, 0.44, 0.45) * (0.85 + 0.15 * mix(smoothstep(0.5 - rw, 0.5 + rw, fract(ry)), 0.5, smoothstep(0.15, 0.35, rw))), door);
      hbNt = mix(hbNt, normalize(vec3(0.0, sin(y * 37.7) * 0.5 * (1.0 - smoothstep(0.1, 0.3, rw)), 1.0)), door);
      float strip = step(H - 3.4, y) * step(y, H - 3.2);
      col = mix(col, vec3(0.2), strip);
    } else if (style == 7.0) {
      // casino: gold banding with neon edge tubes at night
      float yaa = fwidth(y) * 1.2 + 0.002;
      float d3 = abs(fract(y / 3.0 + 0.5) - 0.5) * 3.0;          // metres to the nearest band line
      float band = (1.0 - smoothstep(0.24, 0.24 + yaa, d3)) * step(4.6, y);
      col = mix(col, vec3(0.85, 0.66, 0.3), band * 0.85);
      wallM = mix(wallM, 0.8, band); wallR = mix(wallR, 0.3, band);
      vec3 nc = hbH1(vec2(seed, 9.0)) < 0.33 ? vec3(1.0, 0.15, 0.6) : hbH1(vec2(seed, 9.0)) < 0.66 ? vec3(0.1, 0.9, 1.0) : vec3(0.7, 0.3, 1.0);
      // thin neon tubes (<= 0.2 m) every 6 m + vertical edge trim; the wall itself stays dark
      float d6 = abs(fract(y / 6.0 + 0.5) - 0.5) * 6.0;
      float tube = (1.0 - smoothstep(0.08, 0.08 + yaa, d6)) * step(4.6, y) * (1.0 - step(H - 0.5, y));
      float uaa = fwidth(ur) * 1.2 + 0.002;
      float ed = min(ur, faceW - ur);
      float edge = faceW > 1.0 ? (1.0 - smoothstep(0.12, 0.12 + uaa, ed)) * step(0.0, ed) * step(4.6, y) : 0.0;
      float trim = clamp(tube + edge, 0.0, 1.0);
      hbEmit += nc * trim * (2.2 + 0.6 * sin(uTime * 3.0 + seed * 20.0)) * (0.2 + 0.8 * uNight);
      hbEmit += nc * 0.22 * exp(-max(y - 0.5, 0.0) / 5.0) * uNight;   // faint coloured uplight at the base
      col = mix(col, nc, trim * 0.6);
    } else if (style == 6.0) {
      float door = step(abs(ur - faceW * 0.5), 0.55) * step(y, 2.2) * step(0.5, hbH1(vec2(faceId, seed)));
      col = mix(col, vec3(0.35, 0.22, 0.15), door);
      float shutters = (hbBox(fo, vec2(lo.x - 0.1, lo.y), vec2(lo.x, hi.y), aa) + hbBox(fo, vec2(hi.x, lo.y), vec2(hi.x + 0.1, hi.y), aa)) * upper * step(0.5, hbH1(vec2(seed, 4.0)));
      col = mix(col, vec3(0.2, 0.35, 0.3), clamp(shutters, 0.0, 1.0) * (1.0 - fade));
    }
    // cornice / top band
    float top = step(H - topB, y);
    vec3 topc = style == 0.0 ? vec3(0.5, 0.52, 0.55) : style == 1.0 ? vec3(0.5, 0.46, 0.4) : style == 2.0 ? vec3(0.58, 0.55, 0.49) : wallc * 0.8;
    if (style == 2.0) topc = mix(topc, tc * 1.1, step(0.5, fract((y - (H - topB)) / topB * 2.0)));
    col = mix(col, topc, top);
    // plinth
    if (shop < 0.5) col = mix(col, col * 0.6, 1.0 - step(0.9, y));
    #ifdef HB_DISTRICT
    ${DISTRICT_DAY}
    #endif

    // ---- window reveals, frames, and the shade that ledges and piers throw on the wall ----
    #ifdef HB_DEEP
      if (reveal > 0.0) { col = (style == 1.0 ? mix(wallc, vec3(0.62, 0.58, 0.52), 0.45) : style == 0.0 ? tc * 0.3 : wallc) * paneAO; hbNt = normalize(revN); wallM = 0.0; wallR = 0.85; }
      float fch = hbH1(vec2(seed, 33.0));
      vec3 frc = style == 2.0 || fch < 0.4 ? vec3(0.5, 0.485, 0.45) : fch < 0.62 ? vec3(0.07, 0.065, 0.06) : fch < 0.8 ? vec3(0.2, 0.15, 0.1) : fch < 0.9 ? vec3(0.1, 0.17, 0.14) : vec3(0.5, 0.47, 0.4);
      if (frameG > 0.0) { col = mix(col, frc * paneAO, frameG); wallR = mix(wallR, 0.45, frameG); }
    #endif
    #ifdef HB_TRIM
    {
      vec4 tr; vec3 tp; vec2 tk; hbTrim(style, seed, shop, fh, H, tr, tp, tk);
      float sh = 0.0;
      if (tr.y > 0.0) { float t0 = style == 7.0 ? 0.0 : gH, below = (1.0 - fract((y - t0 - tr.w) / tr.x)) * tr.x; if (y < H - hbTopB(style) - tr.x * 0.2) sh = 0.6 * smoothstep(tr.y * 2.2 + 0.15, 0.0, below); }
      if (tk.x > 0.0) sh = max(sh, 0.6 * smoothstep(tk.x * 2.4 + 0.2, 0.0, H - tk.y - y));
      if (tp.z > 0.0) { float ps = hbPierStep(tp.z, ncol) * cwid, px = abs(fract(ur / ps + 0.5) - 0.5) * ps - tp.x * 0.5; sh = max(sh, 0.45 * smoothstep(tp.y * 1.6, 0.0, px) * step(gH, y)); }
      float sk = 1.0 - 0.75 * fade;
      col *= 1.0 - sh * sk; paneAO *= 1.0 - 0.7 * sh * sk;
    }
    #endif

    // ---- ground-floor storefronts (smooth glass, flat sign panels with crisp 3x5 block lettering) ----
    vec3 shopInside = vec3(-1.0);
    if (shop > 0.5 && y < 4.6) {
      win = 0.0; hbEmit = vec3(0.0);
      hbNt = vec3(0.0, 0.0, 1.0); // no wall normal map on glass / signs
      float nb = max(1.0, floor(faceW / 5.0 + 0.02)); float bw = faceW / nb;
      float bx = ur / bw; float bid = floor(bx); float bf = fract(bx);
      float bseed = hbH1(vec2(bid + faceId * 17.0, seed * 31.0));
      vec2 baa = vec2(fwidth(bx), fwidth(y)) * 0.75;
      float pil = 0.45 / bw;
      float inBay = smoothstep(pil - baa.x, pil + baa.x, bf) * (1.0 - smoothstep(1.0 - pil - baa.x, 1.0 - pil + baa.x, bf));
      float glassA = inBay * smoothstep(0.45 - baa.y, 0.45 + baa.y, y) * (1.0 - smoothstep(3.3 - baa.y, 3.3 + baa.y, y));
      float signA = inBay * smoothstep(3.62 - baa.y, 3.62 + baa.y, y) * (1.0 - smoothstep(4.42 - baa.y, 4.42 + baa.y, y));
      vec3 sc = bseed < 0.17 ? vec3(0.75, 0.1, 0.08) : bseed < 0.34 ? vec3(0.05, 0.45, 0.45) : bseed < 0.5 ? vec3(0.9, 0.7, 0.1) : bseed < 0.66 ? vec3(0.9, 0.9, 0.88) : bseed < 0.83 ? vec3(0.1, 0.2, 0.55) : vec3(0.15, 0.15, 0.15);
      // lettering: 0.42 m glyph cells, 3x5 pixel font, centred row, spaces between words; fades to its average when tiny
      float xm = (bf - 0.5) * bw;                       // metres from bay centre
      float gx = xm / 0.42 + 0.5 * mod(bid, 2.0), gy = (y - 3.78) / 0.096;
      // readable name from the ShopNames atlas, chosen by the same type hash as the window interior (hbShopRoom h1)
      float ssd = bseed * 17.0 + seed, sh1 = hbH1(vec2(ssd, 1.0));
      float scat = sh1 < 0.3 ? 0.0 : sh1 < 0.55 ? 1.0 : sh1 < 0.8 ? 2.0 : 3.0;
      float sidx = scat * 12.0 + floor(hbH1(vec2(ssd, 9.0)) * 11.99);
      float su = clamp(xm / min(4.27, max(1.0, bw - 0.9)) + 0.5, 0.004, 0.996), sv = clamp((y - 3.62) / 0.8, 0.0, 1.0);
      vec2 suv = vec2((mod(sidx, 4.0) + su) * 0.25, 1.0 - (floor(sidx / 4.0) * 96.0 + (1.0 - sv) * 96.0) / 1536.0);
      vec3 signTex = texture2D(tShopNames, suv).rgb;
      float letters = 0.0;
      vec3 shopCol = vec3(0.16, 0.15, 0.14) * tc * 2.0;
      shopCol = mix(shopCol, signTex, signA);
      float door = 0.0; // doors are modelled (Shopfronts.ts)
      // frame: transom bar at 2.75 m + centre mullion on wide bays (not over the door)
      float tr = 1.0 - smoothstep(0.03, 0.03 + baa.y, abs(y - 2.75));
      float ml = (1.0 - smoothstep(0.025, 0.025 + baa.x * bw, abs(xm))) * step(4.2, bw) * step(0.45, y) * step(y, 3.3);
      float frame = max(tr * glassA, ml * (1.0 - door)) * inBay;
      glassA = max(glassA * (1.0 - frame), door);
      shopCol = mix(shopCol, vec3(0.09, 0.09, 0.1), frame);
      col = shopCol;
      win = glassA;
      // interior-mapped room behind the glass (depth ~3 m)
      vec3 Vs = normalize(vHbW - cameraPosition);
      vec3 vf = vec3(dot(Vs, hbT), Vs.y, -dot(Vs, normalize(vHbN)));
      float strip = 0.0;
      float W = max(1.0, bw - 0.9);
      // interiors only within 90 m (beyond: flat lit-room tone, no ray march)
      float dCam = distance(vHbW, cameraPosition);
      vec3 room = vec3(0.3, 0.29, 0.27);
      if (dCam < 90.0) room = hbShopRoom(vec2(xm, y - 0.45), vf, W, 2.85, 2.6 + bseed * 1.2, bseed * 17.0 + seed, strip);
      float farF = max(smoothstep(0.015, 0.06, max(baa.x * bw, baa.y)), smoothstep(70.0, 90.0, dCam));
      room = mix(room, vec3(0.3, 0.29, 0.27), farF); strip *= 1.0 - farF;
      room *= 1.0 - 0.5 * door;
      float blindS = step(0.86, bseed) * step(2.2, y);
      room = mix(room, vec3(0.5, 0.48, 0.44), blindS * 0.6);
      shopInside = room * 0.42;
      glassc = room * 0.12;
      glassR = 0.08; glassM = 0.5;
      // night: ~55% of shops lit (warm, dim room falling off to the back, spot-lit display + mannequin), ~18% shuttered
      float shopLit = step(0.45, hbH1(vec2(bseed, 5.0)));
      float shut = step(0.82, hbH1(vec2(bseed, 11.0))) * step(0.5, uNight) * glassA;
      float tsel = hbH1(vec2(bseed, 8.0));
      vec3 st = tsel < 0.6 ? vec3(1.0, 0.76, 0.5) : tsel < 0.86 ? vec3(1.0, 0.9, 0.74) : tsel < 0.95 ? vec3(0.85, 0.92, 1.0) : vec3(1.0, 0.55, 0.7);
      float spot = hbShopSpot * (1.0 - farF), dk = 1.0 - 0.8 * hbShopDepth * (1.0 - farF);
      vec3 nightRoom = room * (0.16 * dk + 0.95 * spot);
      hbEmit += st * nightRoom * glassA * shopLit * uNight * (1.0 - shut);
      hbEmit += st * strip * 0.7 * glassA * shopLit * uNight * (1.0 - shut);
      // roller shutter (closed shops after dark): ribbed galvanised steel over the glass
      col = mix(col, vec3(0.38, 0.39, 0.4) * (0.78 + 0.22 * step(0.45, fract(y * 7.0))), shut);
      win *= 1.0 - shut; glassA *= 1.0 - shut;
      hbEmit += signTex * signA * 0.85 * step(0.3, bseed) * uNight;
    }

    // ---- district light: up-lighters, glowing edges, casino wall drawings (DistrictLook.ts) ----
    #ifdef HB_DISTRICT
    if (style == 6.0) hbEmit += dayN * uNight;
    if (style != 6.0 && y > gH) {
      int dk = hbDist(vCen); float y1 = y - gH, uw = fwidth(ur), yw = fwidth(y), pw = max(uw, yw);
      vec3 wcl = hbWashCol(dk, seed), lightC = vec3(0.0);
      if (uNight > 0.01 && dot(wcl, wcl) > 0.0) {
        float ws = cwid * max(1.0, ceil(3.6 / cwid)), ux = (0.5 - abs(fract(ur / ws) - 0.5)) * ws, sp = 0.4 + y1 * 0.15;
        float beam = mix(exp(-ux * ux / (sp * sp)), min(1.0, 1.77 * sp / ws), smoothstep(0.15, 0.4, uw / ws)) * exp(-y1 / clamp(H * 0.3, 3.0, 13.0));
        float crown = H > 20.0 ? exp(-max(H - y, 0.0) / 2.6) : 0.0;
        lightC += wcl * (beam * 1.1 + 0.55 * crown) * (col * 1.3 + 0.05) * (1.0 - win);
      }
      if (dk == 2) {
        vec3 n2 = hbNeonCol(hbH1(vec2(seed, 57.0)));
        if (mural && y > 5.3 && y < H - 1.4) {
          float pid, dl = hbDrawing(vec2(ur - faceW * 0.5, y - 5.6), hbH1(vec2(seed, 63.0)), pid);
          float ln = (1.0 - smoothstep(0.05, 0.05 + pw * 1.3, dl)) * (0.1 / (0.1 + pw)) + 0.16 * exp(-dl * dl * 5.0);
          float run = 0.3 + 0.7 * smoothstep(-0.2, 0.9, sin(uTime * 1.4 - pid * 6.2832));
          vec3 dc = mix(n2, hbNeonCol(hbH1(vec2(seed, 59.0))), step(0.5, fract(pid * 1.7)));
          lightC += dc * ln * run * 2.3; col = mix(col, dc * 0.7, clamp(ln, 0.0, 1.0) * 0.5 * (1.0 - uNight));
        } else if (style != 7.0 && H > 16.0) {
          float ed = faceW > 1.0 ? min(ur, faceW - ur) : 9.0; ed = min(max(ed, 0.0), abs(H - 0.5 - y));
          float ln = (1.0 - smoothstep(0.07, 0.07 + pw * 1.3, ed)) * (0.16 / (0.16 + pw * 0.6)) + 0.12 * exp(-ed * 1.6);
          lightC += n2 * ln * 2.1; win *= 1.0 - step(ed, 0.07);
        }
      }
      hbEmit += (lightC + dayN) * uNight;
    }
    #endif

    // ---- daytime glass: analytic sky / street reflection + interior tint, blinds & curtains (night keeps the lit rooms) ----
    {
      vec3 Vd = normalize(vHbW - cameraPosition);
      vec3 Nn = normalize(vHbN);                       // geometric face normal: no per-pane tilt, no normal map
      vec3 Rf = reflect(Vd, Nn);
      float ndv = clamp(dot(-Vd, Nn), 0.0, 1.0);
      float fres = 0.35 + 0.65 * pow(1.0 - ndv, 3.0);
      vec3 skyH = vec3(0.66, 0.71, 0.76), skyZ = vec3(0.34, 0.48, 0.68);
      #ifdef USE_FOG
        skyH = mix(skyH, fogColor * 1.15, 0.5);
      #endif
      vec3 sky = mix(skyH, skyZ, smoothstep(0.0, 0.7, Rf.y));
      // soft reflected skyline: a few low-frequency sine lobes in azimuth, edge widened by the lookup's derivative,
      // detail faded to a plain gradient when the lookup changes quickly across the pixel
      float ang = atan(Rf.z, Rf.x);
      float fa = fwidth(ang);
      float lobes = (0.5 + 0.5 * sin(ang * 3.0 + seed * 6.0)) * (0.6 + 0.4 * sin(ang * 7.0 + 1.3));
      float sthr = 0.06 + 0.14 * mix(lobes, 0.5, smoothstep(0.05, 0.3, fa));
      float sw = max(fwidth(Rf.y) * 2.0, 0.03);
      float skyl = 1.0 - smoothstep(sthr - sw, sthr + sw, Rf.y);
      vec3 refl = mix(sky, mix(sky, vec3(0.26, 0.29, 0.33), 0.5), skyl);
      refl = mix(refl, vec3(0.22, 0.22, 0.23), smoothstep(sw, -sw, Rf.y));
      float vary = 0.72 + 0.4 * hbH1(wid + 31.0);
      // interior: dim room tint, light blinds / curtains on some windows
      float cur = step(0.72, hbH1(wid + 41.0)) * (1.0 - fade);
      vec3 curtain = mix(vec3(0.62, 0.58, 0.5), vec3(0.55, 0.42, 0.36), hbH1(wid + 43.0));
      vec3 inside = vec3(0.07, 0.07, 0.075) * (0.7 + 0.6 * hbH1(wid + 47.0)) + vec3(0.5, 0.48, 0.44) * blind * (1.0 - fade) * 0.5;
      inside = mix(inside, curtain * (0.85 + 0.15 * sin(f2.x * 40.0) * (1.0 - fade)), cur * 0.55);
      if (roomK > 0.0) inside = mix(inside, roomC * 0.2 * (1.0 - cur * 0.55) + inside * 0.45, roomK);
      if (shopInside.x >= 0.0) { inside = shopInside; fres = 0.08 + 0.72 * pow(1.0 - ndv, 3.0); }
      float glassy = style == 0.0 ? 1.0 : 0.75;
      vec3 day = mix(inside, refl * vary, clamp(fres * glassy, 0.0, 1.0));
      if (shopInside.x < 0.0) day *= paneAO;
      hbEmit += day * win * (1.0 - uNight) * 0.55;
      glassc = mix(glassc, day * 0.25, 0.5);
    }
    if (style != 0.0 && reveal <= 0.0) hbNt = normalize(mix(hbNt, vec3(0.0, 0.0, 1.0), clamp(win, 0.0, 1.0))); // wall normal maps stop at the glass
    diffuseColor.rgb = mix(col, glassc, win);
    hbRough = mix(wallR, glassR, win);
    hbMetal = mix(wallM, glassM, win);
    hbWin = win;
  }
  #endif
}
`;
