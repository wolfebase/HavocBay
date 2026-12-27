import * as THREE from 'three';
import { SEA, fbm, type Rng } from './Layout';
import { hook, baseHook, instanced, mat4, texDiff, nightGroundHook, type Hook } from './Materials';
import { mats } from '../render/Mats';
import { FAR_LAND } from './FarPads';

/** Distant geometry gets ~1/3 of the scene fog so silhouettes survive (Gfx fog is tuned for the city). */
const thinFog = (k: number): Hook => (s) => {
  s.fragmentShader = s.fragmentShader.replace('#include <fog_fragment>', `
    #ifdef USE_FOG
      #ifdef FOG_EXP2
        float hbFogF = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth * ${(k * k).toFixed(4)});
      #else
        float hbFogF = smoothstep(fogNear, fogFar / ${k.toFixed(3)}, vFogDepth);
      #endif
      gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, hbFogF);
    #endif`);
};

/** Mountain ring around N/E/W: it follows the square edge of the walkable land (foot at 2480 m, where Terrain.ts ends at 2600) so that nobody ever stands under it, low headlands to the south, plus a far skyline across the bay. */
export function buildBackdrop(group: THREE.Group, R: Rng) {
  // ---- mountains ----
  const SEG = 360, RINGS = 7, r0 = FAR_LAND ? 2480 : 2300, r1 = FAR_LAND ? 3750 : 3500;
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const c = new THREE.Color();
  for (let j = 0; j <= RINGS; j++) {
    const t = j / RINGS;
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      const dx = Math.cos(a), dz = Math.sin(a);
      // south (z>0, open bay) stays low; north/east tall
      const south = THREE.MathUtils.smoothstep(dz, 0.1, 0.75);
      const amp = THREE.MathUtils.lerp(1, 0.12, south);
      const n = fbm(Math.cos(a) * 3 + 10, Math.sin(a) * 3 + 10, 5), ridge = 1 - Math.abs(fbm(Math.cos(a) * 9 + 3, Math.sin(a) * 9 - 2, 4) * 2 - 1);
      const prof = Math.sin(Math.PI * Math.pow(t, 0.8)) * (0.6 + 0.4 * t);
      const h = j === 0 || j === RINGS ? SEA - 30 : (110 + 400 * n * n + 200 * ridge * ridge) * amp * prof * (FAR_LAND ? 1.2 : 1) + SEA - 10;
      const sq = 1 / Math.pow(dx ** 4 + dz ** 4, 0.25), k = !FAR_LAND ? 1 : 1 + (sq - 1) * (1 - THREE.MathUtils.smoothstep(dz, 0.35, 0.7)); // out to the corners, round in the south
      const r = THREE.MathUtils.lerp(r0, r1, t) * k + (fbm(a * 4, t * 3, 3) - 0.5) * 300 * Math.min(1, t * 3);
      pos.push(dx * r, h, dz * r);
      const hn = Math.max(0, h) / 700;
      c.setRGB(0.28, 0.3, 0.22).lerp(new THREE.Color(0.42, 0.38, 0.3), Math.min(1, hn * 1.6));
      if (amp < 0.5) c.lerp(new THREE.Color(0.3, 0.33, 0.24), 0.5);
      c.multiplyScalar(0.85 + R() * 0.2);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let j = 0; j < RINGS; j++) for (let i = 0; i < SEG; i++) {
    const a = j * (SEG + 1) + i, b = a + 1, d = a + SEG + 1, e = d + 1;
    idx.push(a, b, d, b, e, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // same palette/rules as the outskirts terrain (Terrain.ts terrain-v3): textured grass -> dry grass with height,
  // pine-dark scrub patches, triplanar rock on slopes, snow above ~230 m
  const TT = { tGrass: { value: texDiff('leafy_grass') }, tConc: { value: texDiff('concrete_floor_02') } };
  const mm = hook(mats.unique({ vertexColors: true, roughness: 0.95, flatShading: false }), 'mountains-v5', baseHook, thinFog(0.6), nightGroundHook(0.55, 0.65), (s) => {
    Object.assign(s.uniforms, TT);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tGrass; uniform sampler2D tConc;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      { vec2 p = vHbW.xz; float h = vHbW.y; float slope = 1.0 - vHbN.y;
        float mv = hbFbm(p * 0.008);
        vec3 grass = texture2D(tGrass, p / 5.0).rgb * mix(vec3(0.56, 0.92, 0.6), vec3(0.76, 1.0, 0.64), mv) * (0.82 + 0.36 * hbFbm(p * 0.0031 + 11.0));
        vec3 c = mix(grass, grass * vec3(1.2, 1.06, 0.8), clamp(smoothstep(40.0, 150.0, h) * 0.45 + (hbFbm(p * 0.011 + 7.0) - 0.5) * 0.6, 0.0, 1.0) * 0.55);
        c = mix(c, grass * vec3(0.5, 0.58, 0.42), smoothstep(0.5, 0.62, hbFbm(p * 0.0042 + 3.1)) * smoothstep(225.0, 195.0, h) * 0.85);
        vec3 tw = pow(abs(vHbN), vec3(4.0)); tw /= (tw.x + tw.y + tw.z);
        vec3 rock = (texture2D(tConc, vHbW.zy / 9.0).rgb * tw.x + texture2D(tConc, p / 9.0).rgb * tw.y + texture2D(tConc, vHbW.xy / 9.0).rgb * tw.z) * vec3(0.62, 0.56, 0.5);
        c = mix(c, rock, smoothstep(0.32, 0.55, slope + smoothstep(120.0, 240.0, h) * 0.18));
        c = mix(c, mix(vec3(0.9, 0.92, 0.95), vec3(0.55, 0.61, 0.74), uNight), smoothstep(205.0, 265.0, h + (hbFbm(p * 0.04) - 0.5) * 24.0 + (hbFbm(p * 0.0045 + 5.0) - 0.5) * 190.0) * (1.0 - smoothstep(0.45, 0.7, slope)));
        diffuseColor.rgb = c * (0.9 + 0.2 * hbN2(p * 0.002)); }`);
  });
  const mtn = new THREE.Mesh(g, mm);
  mtn.name = 'mountain-ring';
  mtn.frustumCulled = false;
  group.add(mtn);

  // ---- far skyline across the bay (south) ----
  const bM: THREE.Matrix4[] = [], bC: THREE.Color[] = [];
  const cluster = (cx: number, cz: number, n: number, spread: number, hmax: number) => {
    for (let i = 0; i < n; i++) {
      const x = cx + (R() - 0.5) * spread, z = cz + (R() - 0.5) * spread * 0.35;
      const core = 1 - Math.min(1, Math.abs(x - cx) / (spread * 0.5));
      const h = 20 + R() * hmax * (0.25 + 0.75 * core * core);
      const w = 14 + R() * 26;
      bM.push(mat4(x, SEA - 5, z, R() * 0.3, w, h + 40, 14 + R() * 20)); // +40: base sits in the low far-shore hills
      bC.push(new THREE.Color().setHSL(0.58, 0.08, 0.32 + R() * 0.15));
    }
  };
  // on the far shore (the low southern arc of the mountain ring, r ~2900-3100), never on the playable bay
  // (the south-west clusters were dropped: they read as boxes standing in open sea behind Isla Fortuna and the fort)
  cluster(1350, 2900, 50, 600, 140);
  const unit = new THREE.BoxGeometry(1, 1, 1); unit.translate(0, 0.5, 0);
  const sm = hook(mats.unique({ color: 0xffffff, roughness: 0.6, metalness: 0.2 }), 'skyline-v1', baseHook, thinFog(0.4), (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      if (abs(vHbN.y) < 0.5) {
        vec2 f = vec2(abs(vHbN.x) > 0.5 ? vHbW.z : vHbW.x, vHbW.y) / vec2(5.0, 4.0);
        vec2 id = floor(f);
        float win = step(0.25, fract(f.x)) * step(0.3, fract(f.y));
        float lit = step(0.68, hbH1(id + floor(vHbW.x / 40.0)));
        totalEmissiveRadiance += vec3(1.0, 0.82, 0.58) * win * lit * (0.35 + 0.6 * hbH1(id * 1.7)) * uNight;
        diffuseColor.rgb *= 0.85 + 0.15 * win;
      }`);
  });
  group.add(instanced(unit, sm, bM, bC, 'none', 'far-skyline'));
  // (the three 300 m masts on the far shore are gone: from the beach they were bare grey poles standing in the sky behind the liner)
}
