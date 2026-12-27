import * as THREE from 'three';

/**
 * Modelled relief for the box buildings (Buildings.ts): cornice, sub-cornice, floor ledges and piers that really stick out of the wall.
 * One shared geometry (~550 triangles) is instanced per building with the building's own matrix and attributes; the vertex shader puts every
 * piece in place from the building's style, seed and size (GLSL below) and folds away what the building does not have. So there is
 * no geometry per building, one material (the facade's) and one batch: about one more draw call for the whole city.
 * The same rules are read by the wall shader, which darkens the wall under and beside each piece.
 *
 * aL = (kind 1 ring / 2 pier, index, side, out): ring: side -1 bottom / +1 top edge, out 0 at the wall / 1 front edge;
 *      pier: side -1 / +1 left / right edge, out as above, face in aIn - 3.
 */
export const RINGS = 13, PIERS = 9;

export function trimGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], ain: number[] = [], al: number[] = [];
  type V = [number, number, number, number, number, number, number]; // x y z | kind index side out
  const tri = (vs: V[], n: number[], face: number) => { for (const v of vs) { pos.push(v[0], v[1], v[2]); nor.push(n[0], n[1], n[2]); ain.push(3 + face); al.push(v[3], v[4], v[5], v[6]); } };
  const F: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]; // outward normals
  F.forEach(([nx, nz], f) => {
    const rx = nz, rz = -nx; // viewer's right = cross(up, n), as in the wall shader
    // a: left corner, b: right corner (seen from outside)
    const c = (s: number): [number, number] => [(nx + rx * s) * 0.5, (nz + rz * s) * 0.5];
    const [ax, az] = c(-1), [bx, bz] = c(1);
    for (let i = 0; i < RINGS; i++) {
      const v = (r: boolean, side: number, out: number): V => [r ? bx : ax, side > 0 ? 1 : 0, r ? bz : az, 1, i, side, out];
      const q = (a: V, b: V, c2: V, d: V, n: number[]) => tri([a, b, c2, a, c2, d], n, f); // counter-clockwise from outside
      q(v(false, -1, 1), v(true, -1, 1), v(true, 1, 1), v(false, 1, 1), [nx, 0, nz]);
      q(v(false, 1, 1), v(true, 1, 1), v(true, 1, 0), v(false, 1, 0), [0, 1, 0]);
      q(v(false, -1, 0), v(true, -1, 0), v(true, -1, 1), v(false, -1, 1), [0, -1, 0]);
    }
    for (let i = 0; i < PIERS; i++) {
      const v = (top: number, side: number, out: number): V => [nx * 0.5, top, nz * 0.5, 2, i, side, out];
      const q = (a: V, b: V, c2: V, d: V, n: number[]) => tri([a, b, c2, a, c2, d], n, f);
      q(v(0, -1, 1), v(0, 1, 1), v(1, 1, 1), v(1, -1, 1), [nx, 0, nz]);
      q(v(0, 1, 1), v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), [rx, 0, rz]);
      q(v(0, -1, 0), v(0, -1, 1), v(1, -1, 1), v(1, -1, 0), [-rx, 0, -rz]);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aIn', new THREE.Float32BufferAttribute(ain, 1));
  g.setAttribute('aL', new THREE.Float32BufferAttribute(al, 4));
  g.computeBoundingSphere();
  return g;
}

/** Window cell width per style (m) + the relief rules; used by the vertex shader (placing) and the fragment shader (shading the wall). */
export const TRIM_GLSL = /* glsl */ `
float hbCw0(float s){ return s == 0.0 ? 1.5 : s == 1.0 ? 2.1 : s == 2.0 ? 2.6 : s == 3.0 ? 2.8 : s == 4.0 ? 2.4 : s == 5.0 ? 1.8 : s == 6.0 ? 3.4 : 3.0; }
float hbTopB(float s){ return (s == 1.0 || s == 5.0) ? 1.1 : s == 2.0 ? 1.4 : 0.7; }
/** ring: x pitch (m), y out, z height, w offset of its foot from the floor line; pier: x width, y out, z every n-th cell (0 = none); corn: x out, y height */
void hbTrim(float s, float seed, float shop, float fh, float H, out vec4 ring, out vec3 pier, out vec2 corn){
  float r = fract(seed * 7.31 + 0.17), gH = shop > 0.5 ? 4.6 : 0.0;
  ring = vec4(fh, 0.0, 0.0, 0.0); pier = vec3(0.0); corn = vec2(0.0);
  if (s == 0.0) {        // curtain wall: slim floor bands, or vertical fins, or both
    if (r < 0.62) ring = vec4(fh, 0.16, 0.24, 0.0);
    if (r > 0.4) pier = vec3(0.12, 0.26, 2.0);
    corn = vec2(0.22, 0.6);
  } else if (s == 1.0) { // brick: belt courses every third floor, some with brick piers
    ring = vec4(fh * 3.0, 0.16, 0.26, -0.1); if (r > 0.45) pier = vec3(0.5, 0.17, 2.0);
    corn = vec2(0.55, 0.55);
  } else if (s == 2.0) { // deco: an eyebrow slab at every floor
    ring = vec4(fh, 0.6, 0.18, 0.02); corn = vec2(0.34, 0.5);
  } else if (s == 3.0) { // brutalist: deep sun-breaker slabs over the ribbon windows
    ring = vec4(fh, 0.55, 0.36, -0.12 * fh); if (r > 0.5) pier = vec3(0.45, 0.6, 3.0);
    corn = vec2(0.3, 0.9);
  } else if (s == 4.0) { // sheds: steel columns + gutter
    pier = vec3(0.26, 0.2, 2.0); corn = vec2(0.3, 0.3);
  } else if (s == 5.0) { // office: piers between the windows
    pier = vec3(0.42, 0.28, r > 0.5 ? 2.0 : 1.0); if (r < 0.4) ring = vec4(fh * 2.0, 0.3, 0.3, -0.05);
    corn = vec2(0.4, 0.7);
  } else if (s == 7.0) { // casino: gold / neon ledges
    ring = vec4(6.0, 0.4, 0.36, -0.18); corn = vec2(0.6, 0.6);
  } else if (s == 6.0) { corn = vec2(0.14, 0.24); return; } // houses: eaves board + plinth (the plinth is placed in TRIM_VERT)
  if (H < 5.0) { ring.y = 0.0; pier.z = 0.0; corn *= 0.5; }
  // tall buildings: spread the ${RINGS - 2} rings over the whole height
  if (ring.y > 0.0) ring.x *= max(1.0, ceil((H - hbTopB(s) - gH) / (ring.x * ${(RINGS - 2).toFixed(1)})));
}
/** a pier every n-th cell; more cells than ${PIERS} piers can cover: every 2n-th, 3n-th ... */
float hbPierStep(float n, float ncol){ return n * max(1.0, ceil(ncol / (n * ${(PIERS - 1).toFixed(1)}))); }
`;

/** body of the vertex shader for vPart >= 3 (after sc / ip are known); object space is the building's unit box */
export const TRIM_VERT = /* glsl */ `
if (aIn > 2.5) {
  vec4 ring; vec3 pier; vec2 corn; float s = floor(aB.x + 0.5), H = sc.y, gH = aB.z > 0.5 ? 4.6 : 0.0; vec3 p = vec3(0.0); bool on = false;
  hbTrim(s, aB.y, aB.z, aB.w, H, ring, pier, corn);
  if (aL.x < 1.5) {
    float y0 = 0.0, h = 0.0, o = 0.0;
    if (aL.y < 0.5) { o = corn.x; h = corn.y; y0 = H - h + 0.03; }
    else if (s == 6.0) { if (aL.y < 1.5) { o = 0.1; h = 0.45; y0 = 0.0; } }
    else if (aL.y < 1.5) { o = corn.x * 0.45; h = 0.2; y0 = H - hbTopB(s); }
    else { float n = s == 7.0 ? aL.y - 1.0 : aL.y - 2.0; o = ring.y; h = ring.z; y0 = gH + n * ring.x + ring.w; if (s == 7.0) y0 -= gH; if (y0 < gH - 0.05 || y0 < 2.4 || y0 + h > H - hbTopB(s) - 0.15) o = 0.0; }
    on = o > 0.0;
    p = vec3(position.x, (y0 + (aL.z > 0.0 ? h : 0.0)) / H, position.z);
    p.xz += sign(position.xz) * (aL.w > 0.5 ? o : -0.02) / sc.xz;
  } else if (pier.z > 0.0) {
    bool fx = abs(position.x) > 0.25; float faceW = fx ? sc.z : sc.x, ncol = max(1.0, floor(faceW / hbCw0(s) + 0.02)), k = aL.y * hbPierStep(pier.z, ncol);
    on = k <= ncol + 0.01;
    float a = clamp(k * faceW / ncol, pier.x * 0.5, faceW - pier.x * 0.5) - faceW * 0.5 + aL.z * pier.x * 0.5; // along the viewer's right, from the face centre
    vec2 n = vec2(sign(position.x) * float(fx), sign(position.z) * float(!fx)), r = vec2(n.y, -n.x);
    vec2 q = n * (0.5 * (fx ? sc.x : sc.z) + (aL.w > 0.5 ? pier.y : -0.02)) + r * a;
    p = vec3(q.x / sc.x, (position.y > 0.5 ? H - hbTopB(s) + 0.02 : gH > 0.0 ? gH : 0.02) / H, q.y / sc.z);
  }
  transformed = on ? p : vec3(0.0, 0.5, 0.0);
}
`;
