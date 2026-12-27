import * as THREE from 'three';
import type { Sky } from 'three/addons/objects/Sky.js';

/** Uniforms shared by the visible sky and the env-map sky (so reflections get the same clouds / overcast tint). */
export const skyUniforms = {
  hbOvercast: { value: 0 },
  hbStorm: { value: 0 },
  hbFlash: { value: 0 },
  hbOverCol: { value: new THREE.Color(0.4, 0.43, 0.47) },
  hbNight: { value: 0 },
  hbTime: { value: 0 },
  /** moon direction (unit) */
  hbMoonDir: { value: new THREE.Vector3(0, -1, 0) },
  /** overall sky brightness (keeps the daytime sky a deep blue instead of a white glare) */
  hbSkyGain: { value: 0.3 },
  /** max sky luminance (keeps the sky under the day bloom threshold: no white glare dome) */
  hbSkyMax: { value: 1.1 },
  /** blue-hour gradient strength, its warm afterglow near the sun, night darkness, olive-tint removal (all from Gfx's elevation curve) */
  hbTwi: { value: 0 },
  hbTwiWarm: { value: 0 },
  hbDark: { value: 0 },
  hbDeGreen: { value: 0 },
  /** golden hour: warm the sky / clouds towards the low sun */
  hbGold: { value: 0 },
  /** horizon haze: how strongly the sky meets the scene fog colour at the horizon (no seam between far land / sea and sky) */
  hbHaze: { value: 0.85 },
  /** rare skies (src/world/RareSkies.ts): one strength per look, 0..1; applied before the horizon haze so the horizon still meets the fog */
  hbBlood: { value: 0 },
  hbViolet: { value: 0 },
  hbRipple: { value: 0 },
  hbHalo: { value: 0 },
  hbMoon: { value: 0 },
};

const MILKY = /* glsl */ `
float hbSkyHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float hbSkyNoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(hbSkyHash(i), hbSkyHash(i+vec3(1,0,0)), f.x), mix(hbSkyHash(i+vec3(0,1,0)), hbSkyHash(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(hbSkyHash(i+vec3(0,0,1)), hbSkyHash(i+vec3(1,0,1)), f.x), mix(hbSkyHash(i+vec3(0,1,1)), hbSkyHash(i+vec3(1,1,1)), f.x), f.y), f.z); }
`;

/**
 * Extends three's Sky shader (which already has FBM clouds with beer-powder shading + silver lining and an HDR sun disc):
 * overcast blend towards the fog colour, storm darkening, lightning flash, a faint milky-way band and a moon glow at night.
 * Must be called before the sky first renders.
 */
export function patchSky(sky: Sky) {
  const m = sky.material as THREE.ShaderMaterial;
  Object.assign(m.uniforms, skyUniforms);
  m.uniforms.hbDesat = { value: 0 };
  m.uniforms.hbMirror = { value: 0 }; // per-sky: the visible sky mirrors itself below the horizon (distant sea), the env bake doesn't // per-sky: the env-map bake uses a desaturated sky (neutral shade fill)
  // Finer faces: with one 20 km square per side, a view straight at an edge of the box got ONE colour per triangle (half blue, half pink sky).
  sky.geometry.dispose(); sky.geometry = new THREE.BoxGeometry(1, 1, 1, 8, 8, 8);
  const tail = 'gl_FragColor = vec4( texColor, 1.0 );';
  if (!m.fragmentShader.includes(tail)) { console.warn('[Atmosphere] sky patch failed'); return; }
  // The sky lies a hair in front of the far plane: exactly on it, rounding lets whole triangles fail the depth test (black or half-coloured sky).
  // The values that are the same at every corner are passed flat, so nothing can be lost between the huge box's corners either.
  m.vertexShader = m.vertexShader.replace('gl_Position.z = gl_Position.w;', 'gl_Position.z = gl_Position.w * 0.999999;');
  const flat = (s: string) => s.replace(/varying (vec3 vSunDirection|float vSunfade|vec3 vBetaR|vec3 vBetaM|float vSunE);/g, 'flat varying $1;');
  m.vertexShader = flat(m.vertexShader); m.fragmentShader = flat(m.fragmentShader);
  m.fragmentShader = m.fragmentShader
    .replace('void main() {', `uniform float hbOvercast, hbStorm, hbFlash, hbNight, hbTime, hbSkyGain, hbSkyMax, hbDesat, hbTwi, hbTwiWarm, hbDark, hbDeGreen, hbGold, hbHaze, hbMirror, hbBlood, hbViolet, hbRipple, hbHalo, hbMoon;
float hbBelow = 0.0; uniform vec3 hbOverCol, hbMoonDir;\n${MILKY}\nvoid main() {`)
    .replace('vec3 direction = normalize( vWorldPosition - cameraPosition );', `vec3 direction = normalize( vWorldPosition - cameraPosition );
      if (hbMirror > 0.5 && direction.y < 0.0) { hbBelow = 1.0; direction = normalize(vec3(direction.x, -direction.y * 0.3, direction.z)); }`)
    .replace(tail, /* glsl */ `
      texColor = max(texColor, vec3(0.0)) * hbSkyGain; // the stock cloud composite can go negative (black blobs)
      texColor *= min(1.0, hbSkyMax / max(dot(texColor, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
      float hbUp = clamp(direction.y, 0.0, 1.0);
      // ---- low sun: the stock scattering drifts olive away from the sun; pull it to the indigo / navy family
      {
        float hbAway = 1.0 - pow(max(dot(direction, vSunDirection), 0.0), 3.0);
        float hbLs = dot(texColor, vec3(0.2126, 0.7152, 0.0722));
        float hbOl = smoothstep(0.85, 1.1, texColor.g / max(texColor.b, 1e-5)); // olive-ness (green >= blue)
        float hbTeal = smoothstep(1.05, 1.5, texColor.g / max(texColor.r, 1e-5)) * smoothstep(0.6, 0.9, texColor.g / max(texColor.b, 1e-5)); // teal: green leads red, close to blue
        texColor = mix(texColor, hbLs * vec3(0.62, 0.66, 1.25), hbDeGreen * (max(hbOl, hbTeal) * 0.9 + hbAway * 0.25));
      }
      // ---- golden hour: orange / pink sky and clouds around the low sun
      if (hbGold > 0.001) {
        float hbNear = clamp(pow(max(dot(direction, vSunDirection), 0.0), 2.0) + exp(-hbUp * 7.0) * 0.45, 0.0, 1.0);
        texColor *= mix(vec3(1.0), mix(vec3(1.15, 0.92, 0.95), vec3(1.4, 0.9, 0.6), hbNear), hbGold * (0.35 + 0.65 * hbNear));
        // painted gradient under it: deep blue overhead, lavender, then rose (away from the sun) or orange (towards it)
        vec3 hbS0 = normalize(vec3(vSunDirection.x, 0.0, vSunDirection.z) + 1e-5);
        float hbA0 = smoothstep(-0.2, 1.0, dot(normalize(vec3(direction.x, 0.0, direction.z) + 1e-5), hbS0));
        vec3 hbP = mix(mix(vec3(0.58, 0.3, 0.33), vec3(1.0, 0.44, 0.16), hbA0), mix(vec3(0.27, 0.22, 0.42), vec3(0.56, 0.3, 0.34), hbA0), smoothstep(0.02, 0.24, hbUp));
        hbP = mix(hbP, vec3(0.075, 0.13, 0.34), smoothstep(0.14, 0.62, hbUp));
        texColor = mix(texColor, hbP + texColor * 0.4, hbGold * 0.8);
      }
      // ---- blue hour: indigo zenith -> glowing horizon band, warm afterglow towards the set sun
      if (hbTwi > 0.001) {
        vec3 hbSd = normalize(vec3(vSunDirection.x, 0.0, vSunDirection.z) + 1e-5);
        float hbAz = dot(normalize(vec3(direction.x, 0.0, direction.z) + 1e-5), hbSd);
        float hbBand = exp(-hbUp * 6.0);
        vec3 hbHor = mix(vec3(0.07, 0.08, 0.2), vec3(0.16, 0.1, 0.16), smoothstep(-0.3, 0.8, hbAz)); // indigo -> violet towards the sun
        vec3 hbTw = mix(vec3(0.01, 0.018, 0.06), hbHor, hbBand);
        hbTw += vec3(0.42, 0.17, 0.06) * exp(-hbUp * 9.0) * pow(max(hbAz, 0.0), 5.0) * hbTwiWarm;
        hbTw *= smoothstep(-0.12, 0.0, direction.y) * 0.85 + 0.15;
        texColor = max(texColor, hbTw * hbTwi);
      }
      // ---- night: rich navy overhead, lifting to a blue glow with a trace of city light at the horizon (never black)
      texColor = max(texColor, (vec3(0.0055, 0.0105, 0.034) + vec3(0.016, 0.02, 0.042) * exp(-hbUp * 4.5) + vec3(0.02, 0.011, 0.008) * exp(-hbUp * 14.0)) * hbDark);
      // ---- night: milky-way band + moon halo (behind clouds/overcast)
      vec3 bandN = normalize(vec3(0.35, 0.42, 0.84));
      float bd = dot(direction, bandN) * 3.2;
      float band = exp(-bd * bd);
      float mw = band * (0.45 + 0.75 * hbSkyNoise(direction * 9.0) * hbSkyNoise(direction * 23.0 + 4.0));
      vec3 nightAdd = vec3(0.014, 0.017, 0.03) * mw * smoothstep(0.0, 0.25, direction.y);
      float md = max(dot(direction, hbMoonDir), 0.0);
      nightAdd += vec3(0.05, 0.065, 0.1) * (pow(md, 900.0) * 0.6 + pow(md, 60.0) * 0.05) * step(0.0, hbMoonDir.y);
      texColor += nightAdd * hbNight * (1.0 - hbOvercast);
      // ---- rare skies (RareSkies): five distinct looks, all applied above the horizon so the haze below still meets the fog
      if (hbBlood > 0.001 || hbViolet > 0.001 || hbRipple > 0.001 || hbHalo > 0.001 || hbMoon > 0.001) {
        float hbSunD = max(dot(direction, vSunDirection), 0.0);
        if (hbBlood > 0.001) { // blood-orange sunset: deep red zenith, hot core at the sun
          vec3 hbB = mix(vec3(0.55, 0.12, 0.04), vec3(0.16, 0.03, 0.05), smoothstep(0.02, 0.45, hbUp));
          hbB = mix(hbB, vec3(0.45, 0.02, 0.10), smoothstep(0.45, 1.0, hbUp));
          hbB += vec3(1.0, 0.45, 0.10) * pow(hbSunD, 6.0) * 0.9 + vec3(1.0, 0.75, 0.35) * pow(hbSunD, 24.0) * 1.4;
          hbB += vec3(0.9, 0.25, 0.05) * exp(-hbUp * 9.0) * 0.5;
          texColor = mix(texColor, hbB + texColor * 0.25, hbBlood * smoothstep(-0.02, 0.04, direction.y));
        }
        if (hbViolet > 0.001) { // violet storm edge: one ragged half darkens violet, the other side stays clear
          vec2 hbAz = normalize(vec3(vSunDirection.x, 0.0, vSunDirection.z) + 1e-5).xz;
          float hbSide = dot(normalize(direction.xz + 1e-5), vec2(-hbAz.y, hbAz.x));
          float hbEdge = hbSide + (hbSkyNoise(direction * 6.0 + vec3(3.7)) - 0.5) * 0.7;
          float hbStormSide = smoothstep(0.05, 0.55, hbEdge);
          vec3 hbV = mix(vec3(0.20, 0.12, 0.38), vec3(0.06, 0.04, 0.14), smoothstep(0.05, 0.6, hbUp));
          hbV += vec3(0.55, 0.35, 0.95) * exp(-hbUp * 7.0) * 0.35;
          texColor = mix(texColor, hbV, hbViolet * hbStormSide * smoothstep(-0.02, 0.06, direction.y));
          texColor = mix(texColor, texColor * vec3(0.85, 0.9, 1.05), hbViolet * 0.25 * (1.0 - hbStormSide));
        }
        if (hbRipple > 0.001) { // high rippled cloud lit from below: banded cirrus, warm under, silver on top
          float hbHigh = smoothstep(0.22, 0.5, hbUp);
          vec2 hbP = direction.xz / max(direction.y, 0.18);
          float hbWave = sin(hbP.x * 1.6 + hbSkyNoise(vec3(hbP * 0.7, hbTime * 0.01)) * 6.28 + hbTime * 0.03);
          float hbBand = smoothstep(0.25, 0.9, hbWave * 0.5 + 0.5) * hbHigh;
          vec3 hbRip = mix(vec3(0.85, 0.55, 0.55), vec3(0.35, 0.42, 0.65), smoothstep(0.35, 0.8, hbUp));
          hbRip += vec3(1.0, 0.6, 0.35) * (1.0 - smoothstep(0.3, 0.7, hbUp)) * 0.35;
          texColor = mix(texColor, hbRip, hbRipple * hbBand * 0.85 * smoothstep(-0.02, 0.08, direction.y));
        }
        if (hbHalo > 0.001) { // double sun halo: two thin rings at fixed angles around the sun
          float hbAng = acos(clamp(hbSunD, 0.0, 1.0));
          float hbRing1 = exp(-pow((hbAng - 0.38) / 0.012, 2.0)) * 0.45;
          float hbRing2 = exp(-pow((hbAng - 0.80) / 0.016, 2.0)) * 0.18;
          texColor += (vec3(1.0, 0.45, 0.30) * hbRing1 + vec3(0.65, 0.8, 1.0) * hbRing2) * hbHalo * step(0.0, vSunDirection.y) * smoothstep(0.0, 0.18, direction.y);
        }
        if (hbMoon > 0.001) { // huge low moon: wide glow plus a ruddy horizon when the moon rides low
          float hbMd = max(dot(direction, hbMoonDir), 0.0);
          float hbGlow = pow(hbMd, 24.0) * 0.5 + pow(hbMd, 220.0) * 0.9 + exp(-acos(clamp(hbMd, 0.0, 1.0)) * 6.0) * 0.12;
          texColor += vec3(0.95, 0.75, 0.55) * hbGlow * hbMoon * smoothstep(-0.02, 0.05, direction.y);
          float hbLowMoon = 1.0 - smoothstep(-0.05, 0.35, hbMoonDir.y);
          texColor = mix(texColor, vec3(0.35, 0.14, 0.10), hbMoon * 0.3 * hbLowMoon * exp(-hbUp * 9.0) * smoothstep(-0.02, 0.05, direction.y));
        }
      }
      // ---- horizon haze: the sky ends in exactly the colour distant land and sea fade to; the low sun keeps its glow
      {
        float hbSunSide = pow(max(dot(normalize(vec3(direction.x, 0.0, direction.z) + 1e-5), normalize(vec3(vSunDirection.x, 0.0, vSunDirection.z) + 1e-5)), 0.0), 3.0);
        float hbHz = exp(-hbUp * 11.0) * hbHaze * (1.0 - 0.75 * hbSunSide * max(hbGold, hbTwiWarm));
        float hbFull = hbBelow * smoothstep(0.9, 1.0, hbHaze); // phones: the drawn world ends early, so below the horizon it is all haze
        texColor = mix(texColor, hbOverCol, max(hbHz, hbFull));
        hbBelow -= hbFull;
      }
      // ---- overcast / storm: blend to a flat cloud deck lit like the fog
      vec3 deck = hbOverCol * (0.92 + 0.22 * hbUp) * (1.0 - 0.45 * hbStorm * hbUp);
      // overcast night: the cloud deck catches the city's light, strongest low over the skyline (the city is around x 0, z 0)
      vec2 hbCity = -cameraPosition.xz; float hbCd = length(hbCity);
      float hbTo = mix(1.0, pow(max(dot(normalize(direction.xz + 1e-5), hbCity / max(hbCd, 1.0)), 0.0), 2.0), smoothstep(150.0, 600.0, hbCd));
      vec3 hbCg = (vec3(0.016, 0.02, 0.042) + vec3(0.1, 0.055, 0.05) * exp(-hbUp * 5.0) * (0.25 + 0.75 * hbTo)) * hbDark;
      deck += hbCg * (0.7 + 0.6 * hbSkyNoise(direction / (hbUp + 0.25) * 2.2));
      texColor += vec3(0.05, 0.028, 0.03) * exp(-hbUp * 9.0) * hbTo * smoothstep(150.0, 600.0, hbCd) * hbDark * (1.0 - hbOvercast);
      float deckK = hbOvercast * smoothstep(-0.25, 0.08, direction.y);
      texColor = mix(texColor, deck, deckK);
      // ---- lightning illuminates the cloud deck
      texColor += hbFlash * vec3(0.5, 0.56, 0.75) * (0.35 + 0.65 * hbUp) * (0.3 + 0.7 * hbOvercast);
      texColor = mix(texColor, vec3(dot(texColor, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.9, 0.96, 1.1), hbDesat);
      // below the horizon (beyond the sea mesh / far plane): the sky's reflection in a distant sea
      texColor = mix(texColor, texColor * vec3(0.84, 0.9, 0.95) + vec3(0.002, 0.006, 0.012) * (1.0 - hbDark * 0.7), hbBelow);
      gl_FragColor = vec4( texColor, 1.0 );`);
}

/**
 * Cloud shadows on the city: a world-space FBM shade multiplied into the sun/moon light of EVERY built-in lit material
 * (patched into the shared light chunks, so no per-material work). Uniform is a plain {x,y,z,w} object shared by reference
 * across all programs (three's uniform cloning keeps plain objects by reference):
 * x,y = wind offset (m), z = coverage 0..1, w = shadow strength 0..1.
 */
export const cloudShadow = { x: 0, y: 0, z: 0.3, w: 0.5 };

/**
 * Height haze: the scene fog is a layer that thins out with altitude (scale height FOG_H), integrated along the view ray, in
 * EVERY fogged material: streets sink into haze, tower tops and mountains stand out of it, and from a plane the far city
 * softens instead of ending in a hard edge. Done in fog_vertex, so it costs nothing per pixel. scene.fog.density is the
 * density at sea level; fogAir(alt) = the share of it left between a camera at `alt` and the ground.
 */
export const FOG_H = 110;
export const fogAir = (alt: number) => { const a = Math.max(0, alt) / FOG_H; return a < 1e-3 ? 1 : (1 - Math.exp(-a)) / a; };
let skyFixed = false;
export function patchHaze() {
  if (skyFixed) return;
  skyFixed = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  const fv = 'vFogDepth = - mvPosition.z;';
  if (C.fog_vertex.includes(fv)) C.fog_vertex = C.fog_vertex.replace(fv, /* glsl */ `
  {
    float hbY0 = max(cameraPosition.y, 0.0) / ${FOG_H.toFixed(1)};
    float hbY1 = max(cameraPosition.y + dot(viewMatrix[1].xyz, mvPosition.xyz), 0.0) / ${FOG_H.toFixed(1)};
    float hbDy = hbY1 - hbY0;
    vFogDepth = - mvPosition.z * (abs(hbDy) < 0.001 ? exp(-hbY0) : (exp(-hbY0) - exp(-hbY1)) / hbDy);
  }`);
  else console.warn('[Atmosphere] haze patch failed');
  // A PointsMaterial without a map draws flat squares: make those round and soft for every feature, and keep a particle
  // that drifts right in front of the lens from filling the view.
  const P = THREE.ShaderLib.points as { vertexShader: string; fragmentShader: string };
  P.fragmentShader = P.fragmentShader.replace('#include <map_particle_fragment>', `#include <map_particle_fragment>
  #if !defined( USE_MAP ) && !defined( USE_ALPHAMAP )
    { float hbR = length(gl_PointCoord - 0.5) * 2.0; if (hbR > 1.0) discard; diffuseColor.a *= pow(1.0 - hbR, 1.3); }
  #endif`);
  P.vertexShader = P.vertexShader.replace('#include <logdepthbuf_vertex>', `#if defined( USE_SIZEATTENUATION ) && !defined( USE_MAP )
    gl_PointSize = min(gl_PointSize, scale * 0.05);
  #endif
  #include <logdepthbuf_vertex>`);
}

let cloudPatched = false;
export function patchCloudShadows() {
  if (cloudPatched) return;
  cloudPatched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  const call = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getSunShadow( sunShadowMap[ i ], sunLightShadow, UNROLLED_LOOP_INDEX ) : 1.0;';
  if (!C.lights_fragment_begin.includes(call)) { console.warn('[Atmosphere] cloud shadow patch failed'); return; }
  C.lights_pars_begin += /* glsl */ `
uniform vec4 hbCloud;
float hbCH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hbCN(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hbCH(i), hbCH(i+vec2(1,0)), f.x), mix(hbCH(i+vec2(0,1)), hbCH(i+vec2(1,1)), f.x), f.y); }
float hbCloudShade(vec3 wp){
  if (hbCloud.w <= 0.0) return 1.0;
  vec2 p = (wp.xz + hbCloud.xy) * 0.0021;
  float n = hbCN(p) * 0.55 + hbCN(p * 2.3 + 7.1) * 0.3 + hbCN(p * 5.3 + 3.3) * 0.15;
  float c = smoothstep(1.0 - hbCloud.z, 1.0 - hbCloud.z + 0.2, n);
  return 1.0 - c * hbCloud.w;
}
`;
  C.lights_fragment_begin = C.lights_fragment_begin.replace(call, call + '\n\t\tdirectLight.color *= hbCloudShade( vSunShadowWorldPosition.xyz );');
  const L = THREE.ShaderLib as unknown as Record<string, { uniforms: Record<string, THREE.IUniform> }>;
  for (const k of ['standard', 'physical', 'lambert', 'phong', 'toon']) if (L[k]) L[k].uniforms.hbCloud = { value: cloudShadow };
}
