/** GLSL for the facade shader's interior-mapped shop rooms (see Facade.ts storefront band). */
export const SHOP_ROOM_GLSL = /* glsl */ `
/**
 * Fake shop interior (interior mapping): a W x H x D room behind the glass plane. p = point on the glass
 * (x to the right from bay centre, y up from the sill), v = view dir in face space (x right, y up, z INTO the room).
 * Returns albedo-ish colour (lit by the caller); strip = ceiling strip-light mask.
 */
float hbShopSpot = 0.0;   // display-object coverage of the last hbShopRoom call (spot-lit at night)
float hbShopDepth = 0.0;  // 0 at the glass .. 1 at the back wall
vec3 hbShopRoom(vec2 p, vec3 v, float W, float H, float D, float sd, out float strip) {
  hbShopSpot = 0.0;
  vec3 vv = vec3(abs(v.x) < 1e-4 ? 1e-4 : v.x, abs(v.y) < 1e-4 ? 1e-4 : v.y, max(v.z, 1e-3));
  float tx = (sign(vv.x) * W * 0.5 - p.x) / vv.x;
  float ty = ((vv.y > 0.0 ? H : 0.0) - p.y) / vv.y;
  float tz = D / vv.z;
  float t = min(min(tx, ty), tz);
  vec3 h = vec3(p, 0.0) + vv * t;
  float h1 = hbH1(vec2(sd, 1.0)), h2 = hbH1(vec2(sd, 2.0));
  vec3 wallT = h1 < 0.5 ? vec3(0.78, 0.75, 0.7) : h2 < 0.5 ? vec3(0.66, 0.63, 0.58) : vec3(0.74, 0.62, 0.56);
  vec3 c; strip = 0.0;
  if (t >= tz - 1e-4) {
    // back wall: shelf rows with product blocks
    c = wallT * 0.8;
    float row = fract(h.y / 0.55);
    vec2 cell = floor(vec2(h.x / 0.32, h.y / 0.55));
    float prod = step(0.16, row) * step(row, 0.78) * step(0.3, hbH1(cell + sd * 7.0)) * step(0.35, h.y) * step(h.y, 2.3);
    c = mix(c, mix(vec3(0.25, 0.32, 0.55), vec3(0.85, 0.45, 0.25), hbH1(cell + 3.0 + sd)) * 0.9, prod * 0.75);
    c *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.05, row)) * step(0.35, h.y) * step(h.y, 2.3);
  } else if (t >= ty - 1e-4) {
    if (vv.y < 0.0) {
      vec2 tl = floor(h.xz / 0.6);
      c = vec3(0.34, 0.32, 0.3) * (0.88 + 0.12 * mod(tl.x + tl.y, 2.0));
    } else {
      c = vec3(0.42, 0.42, 0.42);
      strip = (1.0 - smoothstep(0.08, 0.12, abs(h.z - 0.55))) + (1.0 - smoothstep(0.08, 0.12, abs(h.z - D * 0.65)));
      strip *= step(abs(h.x), W * 0.42);
    }
  } else {
    c = wallT * 0.62;
    float row = fract(h.y / 0.55);
    c *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.05, row)) * step(0.35, h.y) * step(h.y, 2.3) * step(0.4, h.z);
  }
  // mid-depth display plane (parallaxed): clothing rail + mannequin, cafe counter + pendants, shelf gondolas, or desks
  float zm = 0.9 + 0.7 * h2;
  float tm = zm / vv.z;
  if (tm < t) {
    vec2 q = p + vv.xy * tm;
    float h3 = hbH1(vec2(sd, 3.0));
    float cov = 0.0; vec3 oc = vec3(0.0);
    if (h1 < 0.3) {
      float gi = floor(q.x / 0.17), gh = hbH1(vec2(gi, sd)), inR = step(abs(q.x), W * 0.42);
      float gar = inR * step(q.y, 1.52) * step(1.52 - 0.5 - 0.45 * gh, q.y) * step(0.15, gh) * step(fract(q.x / 0.17), 0.82);
      vec3 gc = mix(vec3(0.1, 0.11, 0.14), vec3(0.78, 0.7, 0.6), hbH1(vec2(gi, sd + 4.0)));
      gc = mix(gc, vec3(0.55, 0.14, 0.12), step(0.82, hbH1(vec2(gi, sd + 6.0))));
      // rail: dark chrome tube (thin specular line on top of the bar and the uprights' inner edge)
      float bar = inR * step(abs(q.y - 1.56), 0.018), ups = step(abs(abs(q.x) - W * 0.42), 0.018) * step(q.y, 1.58);
      float rail = min(1.0, bar + ups);
      vec3 rc = mix(vec3(0.13, 0.135, 0.14), vec3(0.6, 0.62, 0.64), bar * step(1.566, q.y) + ups * step(abs(q.x), W * 0.42 - 0.006));
      oc = mix(gc, rc, rail); cov = max(gar, rail);
      // one dress form in front of the rail (left side): hips - waist - bust - rounded shoulders, neck + knob, pole, tripod
      float mx = q.x + W * 0.28, my = q.y;
      float w = my < 1.2 ? mix(0.17, 0.12, smoothstep(0.98, 1.2, my)) : my < 1.36 ? mix(0.12, 0.155, smoothstep(1.2, 1.36, my)) : mix(0.155, 0.19, smoothstep(1.36, 1.46, my));
      if (my > 1.46) { float su = (my - 1.46) / 0.1; w = max(0.05, 0.19 * sqrt(max(0.0, 1.0 - su * su))); }
      float torso = step(abs(mx), w) * step(0.95, my) * step(my, 1.56);
      float neck = step(abs(mx), 0.05) * step(1.55, my) * step(my, 1.62), knob = step(length(vec2(mx, my - 1.65)), 0.035);
      float pole = step(abs(mx), 0.016) * step(0.04, my) * step(my, 0.96);
      float foot = step(my, 0.11) * step(abs(abs(mx) - (0.2 - my * 1.6)), 0.016) + step(abs(mx), 0.03) * step(abs(my - 0.1), 0.02);
      float man = max(max(torso, neck), max(max(knob, pole), foot)) * step(2.2, W);
      float fu = clamp(mx / max(w, 0.05), -1.0, 1.0), form = 0.62 + 0.38 * (1.0 - fu * fu);   // rounded shading so it reads 3D
      vec3 mc = (h3 < 0.5 ? vec3(0.3, 0.3, 0.31) : vec3(0.055, 0.055, 0.06)) * mix(1.0, form, torso + neck);
      mc = mix(mc, vec3(0.16, 0.16, 0.17), max(pole, foot));
      oc = mix(oc, mc, man); cov = max(cov, man);
    } else if (h1 < 0.55) {
      float inC = step(abs(q.x - W * 0.08), W * 0.36);
      float counter = inC * step(q.y, 1.05), topE = inC * step(abs(q.y - 1.03), 0.035);
      vec3 wood = mix(vec3(0.32, 0.2, 0.12), vec3(0.2, 0.2, 0.22), step(0.5, h3));
      oc = mix(wood * (0.8 + 0.2 * step(0.5, fract(q.x * 1.4))), vec3(0.75, 0.72, 0.66), topE); cov = max(counter, topE);
      float stool = step(abs(fract((q.x + 0.3) / 0.9) - 0.5) * 0.9, 0.16) * step(abs(q.y - 0.72), 0.04) * step(abs(q.x), W * 0.4);
      oc = mix(oc, vec3(0.06), stool); cov = max(cov, stool);
      for (int k = 0; k < 3; k++) {
        float lx = (float(k) - 1.0) * W * 0.28;
        float shade = step(abs(q.x - lx), 0.16 - 0.5 * (2.42 - q.y)) * step(2.2, q.y) * step(q.y, 2.42), cord = step(abs(q.x - lx), 0.008) * step(2.42, q.y);
        oc = mix(oc, vec3(1.0, 0.86, 0.6) * 1.4, shade); oc = mix(oc, vec3(0.05), cord); cov = max(cov, max(shade, cord));
      }
    } else if (h1 < 0.8) {
      float g = step(abs(abs(q.x) - W * 0.24), W * 0.17) * step(q.y, 1.45);
      float row = fract(q.y / 0.36);
      vec2 cell = floor(vec2(q.x / 0.22, q.y / 0.36));
      vec3 prod = mix(vec3(0.2, 0.32, 0.6), vec3(0.9, 0.5, 0.22), hbH1(cell + sd)) * (0.6 + 0.5 * hbH1(cell + sd + 9.0));
      oc = mix(vec3(0.62, 0.62, 0.6), prod, step(0.18, row) * step(0.25, hbH1(cell + 2.0 + sd)));
      oc *= 1.0 - 0.5 * step(row, 0.08);
      cov = g;
    } else {
      // office: two solid dark desks (top + modesty panel + legs), monitors, a leafy potted plant
      float dx = abs(abs(q.x) - W * 0.22), inD = step(dx, W * 0.16);
      float top = inD * step(abs(q.y - 0.74), 0.025), panel = inD * step(dx, W * 0.13) * step(0.28, q.y) * step(q.y, 0.72);
      float legs = step(abs(dx - W * 0.145), 0.02) * step(q.y, 0.74);
      float desk = max(top, max(panel, legs));
      float mon = step(abs(abs(q.x) - W * 0.22), 0.22) * step(abs(q.y - 1.0), 0.15) + step(abs(abs(q.x) - W * 0.22), 0.02) * step(0.76, q.y) * step(q.y, 0.86);
      vec2 lp = vec2((q.x - W * 0.46) / 0.3, (q.y - 0.88) / 0.4);
      float ang = atan(lp.y, lp.x), lr = 1.0 - 0.3 * abs(sin(ang * 4.0 + sd * 3.0)) - 0.15 * hbH1(floor(q * 18.0));
      float pot = step(abs(q.x - W * 0.46), 0.12 - 0.04 * (q.y / 0.4)) * step(q.y, 0.4), leaf = step(length(lp), lr);
      float stem = step(abs(q.x - W * 0.46), 0.012) * step(0.4, q.y) * step(q.y, 0.7);
      vec3 wood = mix(vec3(0.2, 0.14, 0.1), vec3(0.16, 0.16, 0.17), step(0.5, h3));
      oc = wood * mix(1.0, 0.7, panel * (1.0 - top)); oc = mix(oc, vec3(0.08), legs * (1.0 - top));
      oc = mix(oc, vec3(0.05), mon); oc = mix(oc, vec3(0.07, 0.13, 0.06) * (0.7 + 0.5 * hbH1(floor(q * 22.0))), leaf * (1.0 - mon));
      oc = mix(oc, vec3(0.06), stem * (1.0 - leaf)); oc = mix(oc, vec3(0.32, 0.18, 0.12), pot);
      leaf = max(leaf, stem);
      cov = clamp(desk + mon + leaf + pot, 0.0, 1.0);
    }
    c = mix(c, oc * 0.9, clamp(cov, 0.0, 1.0));
    hbShopSpot = clamp(cov, 0.0, 1.0);
  }
  hbShopDepth = hbShopSpot > 0.5 ? zm / D : clamp(h.z / D, 0.0, 1.0);
  return c * (1.0 - 0.4 * clamp(h.z / D, 0.0, 1.0));   // light falls off toward the back
}
`;
