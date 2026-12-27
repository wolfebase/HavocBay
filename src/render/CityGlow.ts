import * as THREE from 'three';

/**
 * "City glow": cheap light spill from street lamps and neon at night, without real lights.
 * A top-down RGBA16F splat texture of light colour x intensity (sodium lamps ~10 m pools, neon signs their colour ~14 m)
 * is painted once from city data and sampled by world XZ in EVERY built-in lit material (patched into the shared light
 * chunks): it adds diffuse irradiance (attenuated by height above ground and by the normal's up component) plus a faked
 * glossy reflection (the map sampled along the reflected view ray) so wet asphalt always carries a coloured sheen.
 * Cost: 3 texture fetches per lit fragment at night, nothing by day (branch on the intensity uniform).
 */
const RES = 512;

const tex = new THREE.DataTexture(new Uint16Array(RES * RES * 4), RES, RES, THREE.RGBAFormat, THREE.HalfFloatType);
tex.magFilter = THREE.LinearFilter;
tex.minFilter = THREE.LinearFilter;
tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
tex.generateMipmaps = false;
tex.needsUpdate = true;

/** x,z = world origin of the map, y = 1 / world size, w = current intensity (0 = off). Plain object: shared by reference. */
export const glowXf = { x: 0, y: 0, z: 0, w: 0 };
export const glowMap = tex;
/** x = cool ground night floor (irradiance on up-facing surfaces near street level), y = moon glitter strength */
export const nightX = { x: 0, y: 0, z: 0, w: 0 };
/** moon direction (unit, towards the moon) + w = moon visibility */
export const moonG = { x: 0, y: 1, z: 0, w: 0 };

let patched = false;
/** Must run before any lit material compiles (module load of Gfx). */
export function patchCityGlow() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.lights_pars_begin += /* glsl */ `
uniform sampler2D hbGlowMap; uniform vec4 hbGlowXf, hbNightX, hbMoonG;
vec3 hbGlowAt(vec2 xz){
  vec2 uv = (xz - hbGlowXf.xz) * hbGlowXf.y;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(0.0);
  return texture2D(hbGlowMap, uv).rgb;
}
`;
  C.lights_fragment_maps += /* glsl */ `
#if defined( RE_IndirectDiffuse )
  if (hbGlowXf.w > 0.0) {
    vec3 hbWP = cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
    vec3 hbWN = (vec4(geometryNormal, 0.0) * viewMatrix).xyz;
    float hbHt = max(hbWP.y, 0.0);
    float hbHA = 1.0 / (1.0 + hbHt * hbHt * 0.01);
    irradiance += hbGlowAt(hbWP.xz) * (hbGlowXf.w * hbHA * (0.5 + 0.5 * hbWN.y));
    // cool night floor on streets / sidewalks / parks so the ground between lamp pools never goes pure black
    // (weighted down on bright albedos - sand, foam, paint - so it lifts dark asphalt without making beaches glow)
    // (street level only in the city; out in the hills every height, or the country is a black hole from a plane)
    irradiance += vec3(0.42, 0.52, 0.8) * (hbNightX.x * saturate(hbWN.y) * max(1.0 - smoothstep(0.6, 2.5, hbWP.y), 5.0 * smoothstep(520.0, 900.0, max(abs(hbWP.x), abs(hbWP.z))))
      / (1.0 + 5.0 * dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))));
    #if defined( RE_IndirectSpecular )
      // night street level: the env bake's grey horizon haze mirrored in wet asphalt washes the road out -> keep the
      // ground reflection dark so only lights streak across it (sea / canal water sits lower and is left alone)
      radiance *= 1.0 - 0.65 * hbNightX.z * saturate(hbWN.y) * (1.0 - smoothstep(0.6, 2.5, hbWP.y)) * step(-0.25, hbWP.y);
      vec3 hbR = reflect(normalize(hbWP - cameraPosition), hbWN);
      if (hbR.y > 0.0) {
        // where the reflected ray reaches lamp / sign height: sample the light there (smeared towards the viewer like wet streaks)
        float hbT = min(7.0 / max(hbR.y, 0.1), 60.0);
        float hbGl = hbGlowXf.w * 0.7 * hbHA;
        #ifdef STANDARD
          hbGl *= (1.0 - material.roughness) * (1.0 - material.roughness); // glossy / wet surfaces only
        #endif
        // reflected light minus the light already pooled here: distinct lamps / signs streak, uniform glow does not wash
        vec3 hbRf = (hbGlowAt(hbWP.xz + hbR.xz * (hbT * 0.6)) + hbGlowAt(hbWP.xz + hbR.xz * (hbT * 1.5))) * 0.5;
        radiance += max(hbRf - 0.8 * hbGlowAt(hbWP.xz), vec3(0.0)) * (1.0 * hbGl);
        // moon glitter path on water / wet ground (wave normals break it into a shimmering path)
        if (hbMoonG.w > 0.0 && hbWP.y < 1.0) {
          float hbMg = pow(max(dot(hbR, hbMoonG.xyz), 0.0), 90.0) * hbMoonG.w * hbNightX.y;
          #ifdef STANDARD
            hbMg *= 1.0 - smoothstep(0.08, 0.3, material.roughness);
          #endif
          radiance += vec3(0.75, 0.85, 1.0) * hbMg;
        }
      }
    #endif
  }
#endif
`;
  const L = THREE.ShaderLib as unknown as Record<string, { uniforms: Record<string, THREE.IUniform> }>;
  for (const k of ['standard', 'physical', 'lambert', 'phong', 'toon']) {
    if (!L[k]) continue;
    L[k].uniforms.hbGlowMap = { value: tex };
    L[k].uniforms.hbGlowXf = { value: glowXf };
    L[k].uniforms.hbNightX = { value: nightX };
    L[k].uniforms.hbMoonG = { value: moonG };
  }
}

const LAMP_COL = new THREE.Color(1.0, 0.62, 0.3);
const MARQUEE_COL = new THREE.Color(1.0, 0.78, 0.42);
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();

interface Splat { x: number; z: number; r: number; c: THREE.Color; k: number }
/** the subset of the world's block plan used for shopfront spill (read-only) */
export interface ShopPlan {
  parts: { y0: number; shop: boolean }[];
  frontages: { x: number; z: number; nx: number; nz: number; len: number; part: number; dk: string }[];
}
const SHOP_COLS = [new THREE.Color(1.0, 0.8, 0.55), new THREE.Color(1.0, 0.9, 0.75), new THREE.Color(0.8, 0.9, 1.0)];
const NEON_SPILL = [new THREE.Color(1.0, 0.3, 0.75), new THREE.Color(0.3, 0.8, 1.0), new THREE.Color(1.0, 0.6, 0.25), new THREE.Color(0.65, 0.4, 1.0)];

/**
 * Paint the light map from street lamps and the neon sign / marquee instanced meshes found under `root`.
 * Must run before lit materials compile for the first time (cloned texture uniforms do not see later uploads).
 */
export function paintCityGlow(lamps: THREE.Vector3[], root: THREE.Object3D, plan?: ShopPlan) {
  const splats: Splat[] = [];
  // wide, soft sodium pools (core ~9 m, tail to 18 m)
  for (const l of lamps) if (l.y < 20) splats.push({ x: l.x, z: l.z, r: 18, c: LAMP_COL, k: 1.15 });
  // lit shopfronts / neon frontages spill onto the sidewalk in front of them
  if (plan) {
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const f of plan.frontages) {
      const part = plan.parts[f.part];
      if (!part || part.y0 > 1) continue;
      const neon = f.dk === 'neon';
      if (!part.shop && !neon) continue;
      const c = neon ? NEON_SPILL[Math.floor(rnd() * NEON_SPILL.length)] : SHOP_COLS[Math.floor(rnd() * SHOP_COLS.length)];
      const tx = -f.nz, tz = f.nx, n = Math.max(1, Math.round(f.len / 7));
      for (let j = 0; j < n; j++) {
        if (!neon && rnd() < 0.3) continue; // some shops closed
        const t = ((j + 0.5) / n - 0.5) * f.len;
        splats.push({ x: f.x + tx * t + f.nx * 3, z: f.z + tz * t + f.nz * 3, r: 7.5, c, k: neon ? 0.55 : 0.4 });
      }
    }
  }
  root.traverse((o) => {
    const im = o as THREE.InstancedMesh;
    if (!im.isInstancedMesh) return;
    const neon = o.name.startsWith('neon-signs'), mq = o.name.startsWith('marquees');
    if (!neon && !mq) return;
    o.updateWorldMatrix(true, false);
    for (let i = 0; i < im.count; i++) {
      im.getMatrixAt(i, _m);
      _m.premultiply(o.matrixWorld).decompose(_p, _q, _s);
      if (_p.y > 30) continue;
      if (neon) {
        const c = new THREE.Color(1, 0.4, 0.9);
        if (im.instanceColor) im.getColorAt(i, c);
        const area = Math.abs(_s.x * _s.y);
        splats.push({ x: _p.x, z: _p.z, r: 8 + Math.min(8, Math.sqrt(area)), c, k: Math.min(1.1, 0.25 + area * 0.035) });
      } else {
        const len = Math.abs(_s.x), n = Math.max(1, Math.round(len / 10));
        const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(_q);
        for (let j = 0; j < n; j++) {
          const t = ((j + 0.5) / n - 0.5) * len;
          splats.push({ x: _p.x + ax.x * t, z: _p.z + ax.z * t, r: 12, c: MARQUEE_COL, k: 0.9 });
        }
      }
    }
  });
  if (!splats.length) return;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const s of splats) { x0 = Math.min(x0, s.x - s.r); z0 = Math.min(z0, s.z - s.r); x1 = Math.max(x1, s.x + s.r); z1 = Math.max(z1, s.z + s.r); }
  const size = Math.max(x1 - x0, z1 - z0) + 8;
  x0 -= 4; z0 -= 4;
  const texel = size / RES;
  const acc = new Float32Array(RES * RES * 3);
  for (const s of splats) {
    const cx = (s.x - x0) / texel, cz = (s.z - z0) / texel, rr = s.r / texel;
    const i0 = Math.max(0, Math.floor(cx - rr)), i1 = Math.min(RES - 1, Math.ceil(cx + rr));
    const j0 = Math.max(0, Math.floor(cz - rr)), j1 = Math.min(RES - 1, Math.ceil(cz + rr));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = (i + 0.5 - cx) / rr, dz = (j + 0.5 - cz) / rr, d2 = dx * dx + dz * dz;
      if (d2 >= 1) continue;
      const f = (1 - d2) * (1 - d2) * s.k;
      const o = (j * RES + i) * 3;
      acc[o] += s.c.r * f; acc[o + 1] += s.c.g * f; acc[o + 2] += s.c.b * f;
    }
  }
  const data = tex.image.data as Uint16Array;
  for (let i = 0; i < RES * RES; i++) {
    // soft-clip so dense clusters don't blow out
    for (let c = 0; c < 3; c++) { const v = acc[i * 3 + c]; data[i * 4 + c] = THREE.DataUtils.toHalfFloat(v / (1 + v * 0.25)); }
    data[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
  }
  tex.needsUpdate = true;
  glowXf.x = x0; glowXf.z = z0; glowXf.y = 1 / size;
  console.info(`[CityGlow] ${splats.length} lights painted over ${size.toFixed(0)} m (${texel.toFixed(2)} m/texel)`);
}
