import * as THREE from 'three';
import { globalUniforms } from './Gfx';
import { IS_MOBILE } from '../core/Tier';
import { SEA_COLOR, seaNormal } from './OceanLook';

/**
 * The sea (and calmer lakes / canal / fountains through the same factory):
 *  - camera-following radial grid (one draw, ~49k verts, dense near, 4.5 km radius) with 6 Gerstner waves in the vertex
 *    shader (onshore swell + chop, per-wave distance fade so far vertices never swim), analytic normals;
 *  - procedural tiling detail normal map (generated at load) sampled at 3 rotated / scrolled scales with distance fade +
 *    macro "wind slick" noise so nothing tiles from altitude;
 *  - built-in PBR lighting (sky env Fresnel reflection, sun / moon GGX glitter with distance-widened roughness, HDR clamp),
 *    depth colour (turquoise over sand -> deep navy), crest subsurface tint, shore foam band + rough-weather crest foam;
 *  - inherits the city-glow / moon-glitter night terms from the global light chunks.
 * Physics stays flat at SEA level; waterHeightAt() matches the shader's displacement for hull bobbing.
 */

// ---- wave set: wavelength (m), relative amplitude, direction offset (rad) from the swell heading, steepness
const WAVES: [number, number, number, number][] = [
  [92, 0.36, 0.0, 0.45], [57, 0.25, 0.42, 0.5], [35, 0.16, -0.5, 0.55],
  [21, 0.1, 0.95, 0.6], [12.5, 0.07, -1.1, 0.6], [7.3, 0.045, 0.2, 0.6],
];
const NW = WAVES.length;
/** swell heading: rolling north, onto the beach */
const SWELL = Math.atan2(-0.98, 0.18);

/** shared sea state (plain uniforms, shared by reference across all water materials) */
export const ocean = {
  /** amplitude scale: ~0.4 clear (<= ~0.35 m crests), ~2.2 storm */
  amp: { value: 0.4 },
  /** crest foam amount 0..1 (rough weather) */
  foam: { value: 0 },
  /** max direct specular (keeps the sun glitter from exploding bloom) */
  specMax: { value: 5 },
  /** detail normal strength */
  detail: { value: 1 },
  /** sky reflection strength (compensates the scene's environmentIntensity) */
  reflect: { value: 0.85 },
  /** night darkness 0..1 (set by Weather from gfx.dark): the artificial night fill must not light the water body / foam */
  dark: { value: 0 },
  /** daylight 0..1 (set by Weather from the sun elevation): gates the near-water grazing-reflection reduction */
  day: { value: 1 },
  /** near grazing views: tilt the sky-reflection normal toward the viewer (rad) so near water keeps its body colour */
  tilt: { value: 0.2 },
  /** water absorption per metre (Beer-Lambert): lower = clearer shallows */
  clarity: { value: 0.42 },
};

const WDATA = (() => {
  const a: THREE.Vector4[] = [];
  for (const [L, A, off, Q] of WAVES) {
    const d = SWELL + off;
    a.push(new THREE.Vector4(Math.cos(d), Math.sin(d), 2 * Math.PI / L, A));
    void Q;
  }
  return a;
})();
const WQ = WAVES.map((w) => w[3]);
const WL = WAVES.map((w) => w[0]);

/** Open-water sea surface height (m, relative to the rest level) at x,z and time t (= globalUniforms.uTime), no shallow reduction. */
export function waterHeightAt(x: number, z: number, t = globalUniforms.uTime.value): number {
  let h = 0;
  const S = ocean.amp.value;
  for (let i = 0; i < NW; i++) {
    const w = WDATA[i];
    const ph = w.z * (w.x * x + w.y * z) - Math.sqrt(9.8 * w.z) * t;
    h += w.w * S * Math.sin(ph);
  }
  return h;
}

// ---- baked depth (CPU copy) + shore-distance / wall texture derived from the world's depth bake
let depthCPU: Float32Array | null = null, depthN = 0, depthExt = 1600;
function depthAt(x: number, z: number): number {
  if (!depthCPU || Math.abs(x) > depthExt || Math.abs(z) > depthExt) return 30;
  const n = depthN, fx = Math.min(n - 1, Math.max(0, (x + depthExt) / (2 * depthExt) * n - 0.5));
  const fz = Math.min(n - 1, Math.max(0, (z + depthExt) / (2 * depthExt) * n - 0.5));
  const i = Math.floor(fx), j = Math.floor(fz), i1 = Math.min(n - 1, i + 1), j1 = Math.min(n - 1, j + 1), u = fx - i, v = fz - j;
  const D = depthCPU;
  return (D[j * n + i] * (1 - u) + D[j * n + i1] * u) * (1 - v) + (D[j1 * n + i] * (1 - u) + D[j1 * n + i1] * u) * v;
}

/**
 * Sea surface height (m, relative to SEA) at x,z including the shallow-water reduction the shader applies
 * (waves die out between 7 m and 0.4 m depth). Use for hulls / swimmers: y = SEA + seaHeightAt(x, z).
 */
export function seaHeightAt(x: number, z: number, t = globalUniforms.uTime.value): number {
  const d = depthAt(x, z);
  const k = Math.min(1, Math.max(0, (d - 0.4) / 6.6));
  return k > 0 ? waterHeightAt(x, z, t) * k * k * (3 - 2 * k) : 0;
}

const shoreCache = new WeakMap<THREE.Texture, THREE.DataTexture>();
/**
 * From a RedFormat depth bake (SEA - terrain, m) build RGBA half-float: r = depth, g = signed metres to the waterline
 * (depth / |grad|), b = steep-wall flag (quay walls: keep the water opaque, the texel-blurred depth lies there).
 */
function shoreTexture(t: THREE.Texture, ext: number): THREE.Texture {
  if (!(t instanceof THREE.DataTexture) || t.format !== THREE.RedFormat) return t;
  const hit = shoreCache.get(t); if (hit) return hit;
  const n = t.image.width as number, src = t.image.data as ArrayLike<number>;
  const half = src instanceof Uint16Array;
  const D = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) D[i] = half ? THREE.DataUtils.fromHalfFloat(src[i]) : src[i];
  depthCPU = D; depthN = n; depthExt = ext;
  const cell = (2 * ext) / n, at = (i: number, j: number) => D[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  const G = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    G[j * n + i] = Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * cell);
  }
  const out = new Uint16Array(n * n * 4), H = THREE.DataUtils.toHalfFloat;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * n + i, d = D[o];
    let wall = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) wall = Math.max(wall, G[Math.min(n - 1, Math.max(0, j + b)) * n + Math.min(n - 1, Math.max(0, i + a))]);
    out[o * 4] = H(d);
    out[o * 4 + 1] = H(Math.max(-60, Math.min(60, d / Math.max(G[o], 0.01))));
    out[o * 4 + 2] = H(Math.min(1, Math.max(0, (wall - 0.18) / 0.2)));
    out[o * 4 + 3] = H(1);
  }
  const r = new THREE.DataTexture(out, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  r.magFilter = r.minFilter = THREE.LinearFilter;
  r.wrapS = r.wrapT = THREE.ClampToEdgeWrapping;
  r.needsUpdate = true;
  shoreCache.set(t, r);
  return r;
}

// ---- procedural tiling detail normal map
function makeDetailNormals(n = 256): THREE.DataTexture {
  const data = new Uint8Array(n * n * 4);
  const comps: [number, number, number, number][] = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 56; i++) {
    const k = 4 + Math.floor(rnd() * (4 + i * 0.7));
    const a = rnd() * Math.PI * 2;
    const kx = Math.round(Math.cos(a) * k), ky = Math.round(Math.sin(a) * k);
    if (!kx && !ky) continue;
    comps.push([kx, ky, rnd() * Math.PI * 2, 1 / Math.pow(Math.hypot(kx, ky), 1.25)]);
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let dx = 0, dy = 0;
    const u = i / n, v = j / n;
    for (const [kx, ky, ph, a] of comps) {
      const c = Math.cos(2 * Math.PI * (kx * u + ky * v) + ph) * a * 2 * Math.PI;
      dx += c * kx; dy += c * ky;
    }
    dx *= 0.009; dy *= 0.009;
    const l = Math.hypot(dx, dy, 1);
    const o = (j * n + i) * 4;
    data[o] = Math.round((-dx / l * 0.5 + 0.5) * 255);
    data[o + 1] = Math.round((-dy / l * 0.5 + 0.5) * 255);
    data[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
    data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
let detailTex: THREE.DataTexture | null = null;

const COMMON = /* glsl */ `
uniform float uTime, uSeaAmp, uSeaFoam, uCalm, uOcDark, uOcDay, uOcTilt, uOcClarity;
uniform vec4 uW[${NW}];
uniform float uWQ[${NW}], uWL[${NW}];
uniform sampler2D tDepth; uniform float uConstDepth, uDepthExt;
// x = depth (m), y = signed metres to the waterline, z = steep-wall flag
vec3 ocDepth3(vec2 p){
  if (uConstDepth >= 0.0) return vec3(uConstDepth, 60.0, 0.0);
  if (abs(p.x) > uDepthExt || abs(p.y) > uDepthExt) return vec3(30.0, 60.0, 0.0);
  return texture2D(tDepth, (p + uDepthExt) / (2.0 * uDepthExt)).rgb;
}
float ocDepth(vec2 p){ return ocDepth3(p).x; }
`;

const VERT_PARS = /* glsl */ `
${COMMON}
varying vec3 vOcW; varying vec3 vOcN; varying float vOcH; varying float vOcJ;
vec3 ocDisp; float ocH, ocJ;
`;

const VERT_WAVES = /* glsl */ `
  {
    vec3 wp0 = (modelMatrix * vec4(position, 1.0)).xyz;
    float dist = length(wp0.xz - cameraPosition.xz);
    float S = uSeaAmp * (1.0 - uCalm);
    float dk = smoothstep(0.4, 7.0, ocDepth(wp0.xz)); // waves shrink in the shallows
    ocDisp = vec3(0.0); vec3 n = vec3(0.0, 1.0, 0.0); ocH = 0.0; ocJ = 0.0;
    for (int i = 0; i < ${NW}; i++) {
      vec4 w = uW[i];
      float A = w.w * S * dk * (1.0 - smoothstep(uWL[i] * 4.0, uWL[i] * 7.0, dist));
      if (A < 1e-4) continue;
      float k = w.z, om = sqrt(9.8 * k);
      float ph = k * dot(w.xy, wp0.xz) - om * uTime;
      float s = sin(ph), c = cos(ph);
      float Q = uWQ[i] / (k * max(S, 0.2) * 1.5 * ${NW.toFixed(1)});
      ocDisp += vec3(Q * A * w.x * c, A * s, Q * A * w.y * c);
      n.x -= w.x * k * A * c; n.z -= w.y * k * A * c; n.y -= Q * k * A * s;
      ocH += A * s; ocJ += Q * k * A * s;
    }
    vOcN = normalize(n);
    objectNormal = vOcN;
  }
`;

const FRAG_PARS = /* glsl */ `
${COMMON}
uniform sampler2D tOcN; uniform float uSpecMax, uDetail, uWaveScale, uReflect;
varying vec3 vOcW; varying vec3 vOcN; varying float vOcH; varying float vOcJ;
float ocHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float ocNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(ocHash(i), ocHash(i+vec2(1,0)), f.x), mix(ocHash(i+vec2(0,1)), ocHash(i+vec2(1,1)), f.x), f.y); }
float ocWR, ocFoamV, ocDist, ocD, ocSD, ocWall, ocVD, ocSpk = 1.0;
vec3 ocNW;
`;

const FRAG_COLOR = /* glsl */ `
  {
    vec2 p = vOcW.xz;
    ocDist = length(vOcW - cameraPosition);
    vec3 dd = ocDepth3(p);
    float d = dd.x;
    if (uCalm > 0.5) d = max(d * 3.0, 3.5); // lakes / canal / fountains: no shoreline data, keep them clear water
    ocD = d; ocSD = dd.y; ocWall = dd.z;
    // in-scattered body colour: aqua shallows -> turquoise -> teal -> deep navy offshore. The sand itself is NOT painted
    // here: the shallows are alpha-blended over the real seabed (Beer-Lambert alpha at the end of the shader).
    vec3 shallow = vec3(0.07, 0.36, 0.38), mid = vec3(0.015, 0.14, 0.2), deep = vec3(0.006, 0.035, 0.075);
    vec3 c = mix(shallow, mid, smoothstep(1.2, 5.0, d));
    c = mix(c, deep, smoothstep(5.0, 18.0, d));
    // crest subsurface tint (light through thin wave tops)
    float crest = clamp(vOcH / max(uSeaAmp * 0.6, 0.05), 0.0, 1.0);
    c += vec3(0.02, 0.12, 0.1) * crest * smoothstep(2.0, 10.0, d);
    c *= 1.0 - 0.45 * clamp(uSeaFoam, 0.0, 1.0); // rough grey-green water under a storm
    // macro wind slicks: break up uniformity from altitude
    float slick = ocNoise(p * 0.0021 + 3.7) * 0.6 + ocNoise(p * 0.0063 - uTime * 0.004) * 0.4;
    // shore foam: thin animated swash lines within ~1.5 m of the waterline (metres from the baked shore distance)
    float n1 = ocNoise(p * 0.55 + uTime * vec2(0.13, 0.08)), n2 = ocNoise(p * 0.19 - uTime * vec2(0.05, 0.09));
    float sd = ocSD + (n1 - 0.5) * 0.5;
    float swash = 0.75 + 0.55 * sin(uTime * 0.6 + n2 * 5.0);             // the wash line runs up and back, 0.2..1.3 m out
    float lineA = (1.0 - smoothstep(0.06, 0.28, abs(sd - swash))) * (0.35 + 0.65 * n1);
    float lineB = (1.0 - smoothstep(0.05, 0.4, sd)) * 0.75;             // lace right at the edge
    float shore = max(lineA, lineB) * (1.0 - smoothstep(1.2, 1.5, sd)) * (1.0 - 0.7 * ocWall);
    float caps = smoothstep(0.6, 0.95, crest * 0.75 + (n1 * n2 - 0.2) * 0.9) * uSeaFoam * smoothstep(2.0, 8.0, d);
    if (uCalm > 0.5) { shore = 0.0; caps = 0.0; }
    ocFoamV = clamp(shore + caps, 0.0, 1.0) * (0.55 + 0.45 * ocNoise(p * 1.9 + uTime * 0.3));
    ocFoamV *= 1.0 - smoothstep(600.0, 1500.0, ocDist) * 0.7;
    c *= mix(1.0, 0.3, uOcDark);
    c = mix(c, vec3(0.85, 0.89, 0.92) * mix(1.0, 0.35, uOcDark), ocFoamV);
    // roughness widens with distance (glitter becomes a sparkling path, not a blob); slicks are glassier
    ocWR = mix(0.045, 0.16, smoothstep(25.0, 1800.0, ocDist)) * (0.75 + 0.5 * slick);
    ocWR = mix(ocWR, 0.7, ocFoamV);
    diffuseColor.rgb = c;
  }
`;

const FRAG_NORMAL = /* glsl */ `
  {
    // per-pixel analytic swell (same waves as the vertex shader, but at any distance), faded by pixel footprint
    float fp = length(fwidth(vOcW.xz)) + 1e-3;
    float S = uSeaAmp * (1.0 - uCalm);
    float dk = smoothstep(0.4, 7.0, ocDepth(vOcW.xz));
    vec2 g = vec2(0.0);
    // wave groups: low-frequency amplitude modulation breaks the lattice that plane waves form from altitude
    float gm0 = ocNoise(vOcW.xz * 0.0031 + uTime * 0.01), gm1 = ocNoise(vOcW.xz * 0.0047 + 11.3 - uTime * 0.008);
    for (int i = 0; i < ${NW}; i++) {
      vec4 w = uW[i];
      float grp = 0.35 + 1.3 * (i % 2 == 0 ? gm0 : gm1);
      float A = w.w * S * dk * grp * (1.0 - smoothstep(uWL[i] * 0.05, uWL[i] * 0.2, fp));
      float ph = w.z * dot(w.xy, vOcW.xz) - sqrt(9.8 * w.z) * uTime;
      g += w.xy * (w.z * A * cos(ph));
    }
    // detail maps: domain-warped + rotated so the 9 / 23 / 140 / 370 m tiles never line up into a visible grid
    vec2 p = vOcW.xz / uWaveScale;
    vec2 warp = vec2(ocNoise(p * 0.013), ocNoise(p * 0.013 + 5.2)) * 14.0;
    vec2 warpL = vec2(ocNoise(p * 0.0019 + 1.7), ocNoise(p * 0.0019 + 8.4)) * 160.0;
    vec2 t = vec2(uTime);
    vec3 a = texture2D(tOcN, (p + warp) * (1.0 / 9.0) + t * vec2(0.021, -0.034)).xyz * 2.0 - 1.0;
    vec3 b = texture2D(tOcN, mat2(0.8, -0.6, 0.6, 0.8) * (p - warp) * (1.0 / 23.0) + t * vec2(-0.012, -0.019)).xyz * 2.0 - 1.0;
    vec3 m = texture2D(tOcN, mat2(0.28, 0.96, -0.96, 0.28) * (p + warpL) * (1.0 / 140.0) + t * vec2(0.003, -0.005)).xyz * 2.0 - 1.0;
    vec3 m2 = texture2D(tOcN, mat2(-0.6, 0.8, -0.8, -0.6) * (p - warpL * 1.7) * (1.0 / 370.0) + t * vec2(-0.001, 0.002)).xyz * 2.0 - 1.0;
    float fa = 1.0 - smoothstep(9.0 * 0.012, 9.0 * 0.045, fp), fb = 1.0 - smoothstep(23.0 * 0.012, 23.0 * 0.045, fp);
    float fm = 1.0 - smoothstep(140.0 * 0.006, 140.0 * 0.03, fp);
    float slick = ocNoise(vOcW.xz * 0.0021 + 3.7);
    float rough = mix(0.55, 1.25, slick) * (1.0 - ocFoamV * 0.6) * uDetail * (uCalm > 0.5 ? 0.5 : (0.7 + 0.3 * min(S, 2.0)));
    g += (a.xy * 0.42 * fa + b.xy * 0.32 * fb + m.xy * 0.16 * fm + m2.xy * 0.08) * rough;
    // grazing / far: flatten (perturbed normals would reflect the dark lower env and the sea would go navy at the horizon)
    float vd = abs(normalize(cameraPosition - vOcW).y);
    g *= mix(0.12, 1.0, smoothstep(0.02, 0.3, vd)) * (1.0 - 0.6 * smoothstep(800.0, 3500.0, ocDist));
    vec3 nw = normalize(vec3(-g.x, 1.0, -g.y));
    ocNW = nw; ocVD = vd;
    normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
  }
`;

export interface OceanParams { depthTex: THREE.Texture | null; constDepth?: number; depthExt?: number }

/** Water material factory (sea: depth texture + waves; lakes / canal / fountains: constDepth, calm, no vertex waves). */
export function oceanMaterial(p: OceanParams): THREE.MeshStandardMaterial {
  detailTex ??= makeDetailNormals();
  const calm = !p.depthTex, plain = calm || IS_MOBILE; // the open sea on desktop takes its look from OceanLook.ts
  // the sea is alpha-blended over the seabed in the shallows (drawn first among transparents: renderOrder -1, writes depth)
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transparent: !calm, depthWrite: true });
  const dummy = new THREE.DataTexture(new Uint8Array(4), 1, 1); dummy.needsUpdate = true;
  const U: Record<string, THREE.IUniform> = {
    uTime: globalUniforms.uTime, uOcDark: ocean.dark, uOcDay: ocean.day, uOcTilt: ocean.tilt, uOcClarity: ocean.clarity, uSeaAmp: ocean.amp, uSeaFoam: ocean.foam, uSpecMax: ocean.specMax, uDetail: ocean.detail, uReflect: ocean.reflect,
    uCalm: { value: calm ? 1 : 0 }, uW: { value: WDATA }, uWQ: { value: WQ }, uWL: { value: WL },
    tDepth: { value: p.depthTex ? shoreTexture(p.depthTex, p.depthExt ?? 1600) : dummy }, uConstDepth: { value: calm ? (p.constDepth ?? 3) : -1 }, uDepthExt: { value: p.depthExt ?? 1600 },
    tOcN: { value: detailTex }, uWaveScale: { value: calm ? 0.45 : 1 },
  };
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${calm ? 'ocDisp = vec3(0.0); ocH = 0.0; ocJ = 0.0; vOcN = vec3(0.0, 1.0, 0.0);' : VERT_WAVES}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed += ocDisp;
        vOcW = (modelMatrix * vec4(transformed, 1.0)).xyz; vOcH = ocH; vOcJ = ocJ;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${plain ? FRAG_COLOR : SEA_COLOR}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = ocWR;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${plain ? FRAG_NORMAL : seaNormal(FRAG_NORMAL)}`)
      .replace('#include <lights_fragment_maps>', `float ocGrz = 0.0;
        { // near + grazing (daytime): the sky reflection uses a normal tilted toward the viewer (visible wave faces lean
          // toward the eye) -> reflects higher, bluer sky at a lower Fresnel, so near water keeps its turquoise body colour
          // instead of mirroring the white horizon haze. Direct sun glitter keeps the real normal (dusk path unchanged).
          // angular window (not a distance ring, which showed as an arc): fades back to the true mirror toward the horizon
          ocGrz = smoothstep(0.008, 0.07, ocVD) * (1.0 - smoothstep(0.1, 0.35, ocVD)) * (1.0 - smoothstep(300.0, 2500.0, ocDist)) * uOcDay;
          vec3 tc = cameraPosition - vOcW; vec2 th = tc.xz / max(length(tc.xz), 1e-3);
          vec3 nt = normalize(ocNW + vec3(th.x, 0.0, th.y) * (uOcTilt * ocGrz));
          geometryNormal = normalize((viewMatrix * vec4(nt, 0.0)).xyz);
        }
        #include <lights_fragment_maps>
        #if defined( RE_IndirectSpecular )
          { // the shared env bake is ~70% desaturated (neutral shade fill on land); water wants the real sky colour back
            float rl = dot(radiance, vec3(0.2126, 0.7152, 0.0722));
            radiance = max((radiance - 0.7 * rl * vec3(0.9, 0.96, 1.1)) / 0.3, vec3(0.0)) * uReflect * (1.0 - 0.3 * ocGrz);
          }
        #endif`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        // HDR clamp, tighter in the shallows and right at the camera (no blown-out sun blob at the player's feet)
        reflectedLight.directSpecular = min(reflectedLight.directSpecular * ocSpk,
          vec3(uSpecMax * mix(0.3, 1.0, smoothstep(0.3, 3.0, ocD)) * mix(0.4, 1.0, smoothstep(3.0, 40.0, ocDist))));`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        if (uCalm < 0.5) {
          // Beer-Lambert: light travels down to the seabed and back up the refracted view ray; Fresnel-reflected light and
          // foam are opaque. Alpha -> 0 over the last 10 cm of depth so the waterline has no hard edge.
          float F = 0.02 + 0.98 * pow(1.0 - saturate(dot(normal, geometryViewDir)), 5.0);
          float cosT = sqrt(1.0 - (1.0 - ocVD * ocVD) / 1.77);
          float dOpt = mix(ocD, max(ocD, 6.0), ocWall); // quay walls: blurred texel depth would reveal the deep floor
          float Tw = exp(-uOcClarity * dOpt * (1.0 + 1.0 / cosT));
          gl_FragColor.a = max((1.0 - Tw * (1.0 - F)) * smoothstep(0.0, 0.1, dOpt), ocFoamV * smoothstep(0.0, 0.15, ocSD));
        }`);
  };
  mat.customProgramCacheKey = () => (calm ? 'hb-ocean-calm' : 'hb-ocean-sea');
  return mat;
}

/** Radial grid in the XZ plane: rings exponentially spaced out to `radius`, `seg` segments. */
function radialGrid(radius = 4500, rings = 192, seg = 256, k = 8): THREE.BufferGeometry {
  const pos = new Float32Array((rings + 1) * seg * 3 + 3);
  pos.set([0, 0, 0], 0);
  let o = 3;
  for (let i = 1; i <= rings; i++) {
    const r = radius * (Math.exp((k * i) / rings) - 1) / (Math.exp(k) - 1);
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      pos[o++] = Math.cos(a) * r; pos[o++] = 0; pos[o++] = Math.sin(a) * r;
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < seg; j++) idx.push(0, 1 + ((j + 1) % seg), 1 + j);
  for (let i = 1; i < rings; i++) {
    const a0 = 1 + (i - 1) * seg, b0 = 1 + i * seg;
    for (let j = 0; j < seg; j++) {
      const j1 = (j + 1) % seg;
      idx.push(a0 + j, a0 + j1, b0 + j, a0 + j1, b0 + j1, b0 + j);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, o), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(o).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex(idx);
  return g;
}

/** The sea: a camera-following radial grid at `y` with the wave material. */
export function buildOcean(group: THREE.Group, y: number, depthTex: THREE.Texture, depthExt: number): THREE.Mesh {
  const m = new THREE.Mesh(radialGrid(), oceanMaterial({ depthTex, depthExt }));
  m.position.y = y;
  m.receiveShadow = true;
  m.frustumCulled = false;
  m.renderOrder = -1;
  m.name = 'sea';
  m.onBeforeRender = (_r, _s, cam) => {
    // follow the camera (snapped; far waves are faded so the grid never visibly swims)
    m.position.set(Math.round(cam.position.x), y, Math.round(cam.position.z));
    m.updateMatrixWorld();
  };
  group.add(m);
  return m;
}
