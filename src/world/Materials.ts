import * as THREE from 'three';
import { Assets } from '../render/Assets';
import { clip } from './BuildClip';
import { globalUniforms } from '../render/Gfx';

/** Shared GLSL helpers: hashes + value noise. */
export const GLSL_NOISE = /* glsl */ `
float hbH1(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float hbN2(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hbH1(i), hbH1(i+vec2(1,0)), u.x), mix(hbH1(i+vec2(0,1)), hbH1(i+vec2(1,1)), u.x), u.y); }
float hbFbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += hbN2(p) * a; p = p * 2.03 + 17.1; a *= 0.5; } return s / 0.9375; }
`;

export type Hook = (s: THREE.WebGLProgramParametersWithUniforms) => void;

/** Attach shader hooks to a material, composing with any existing ones. `key` must be unique per hook combination. */
export function hook<T extends THREE.Material>(mat: T, key: string, ...fns: Hook[]): T {
  const prev = mat.onBeforeCompile.bind(mat);
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (s, r) => { prev(s, r); for (const f of fns) f(s); };
  mat.customProgramCacheKey = () => prevKey() + '|' + key;
  return mat;
}

/** Base hook: exposes world position `vHbW` / world normal `vHbN` varyings + noise + global uniforms to vertex & fragment. */
export const baseHook: Hook = (s) => {
  s.uniforms.uNight = globalUniforms.uNight;
  s.uniforms.uTime = globalUniforms.uTime;
  s.uniforms.uWet = globalUniforms.uWet;
  if (s.vertexShader.includes('varying vec3 vHbW')) return;
  const head = `uniform float uNight; uniform float uTime; uniform float uWet; varying vec3 vHbW; varying vec3 vHbN;\n${GLSL_NOISE}`;
  s.vertexShader = s.vertexShader
    .replace('#include <common>', `#include <common>\n${head}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vec4 hbW4 = vec4(transformed, 1.0);
      vec3 hbN3 = objectNormal;
      #ifdef USE_INSTANCING
        hbW4 = instanceMatrix * hbW4; hbN3 = mat3(instanceMatrix) * hbN3;
      #endif
      hbW4 = modelMatrix * hbW4;
      vHbW = hbW4.xyz; vHbN = normalize(mat3(modelMatrix) * hbN3);`);
  s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${head}`);
};

/** Replace mesh UVs with world-space planar UVs (xz, metres * scale). Requires baseHook first. */
export function worldUVHook(scale: number, rot = 0): Hook {
  const c = Math.cos(rot), sn = Math.sin(rot);
  return (s) => {
    const uv = `vec2(dot(vHbW.xz, vec2(${c.toFixed(4)}, ${(-sn).toFixed(4)})), dot(vHbW.xz, vec2(${sn.toFixed(4)}, ${c.toFixed(4)}))) * ${scale.toFixed(5)}`;
    s.vertexShader = s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      #ifdef USE_MAP
        vMapUv = ${uv};
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv = ${uv};
      #endif
      #ifdef USE_ROUGHNESSMAP
        vRoughnessMapUv = ${uv};
      #endif
      #ifdef USE_AOMAP
        vAoMapUv = ${uv};
      #endif`);
  };
}

/** Wetness: darkens albedo and drops roughness with uWet (0..1), patchy puddles in low-frequency noise. */
export function wetHook(strength = 1): Hook {
  return (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float hbWet = clamp(uWet * ${strength.toFixed(2)} * (0.55 + 0.9 * smoothstep(0.35, 0.75, hbFbm(vHbW.xz * 0.07))), 0.0, 1.0);
        float hbAway = smoothstep(180.0, 650.0, distance(vHbW, cameraPosition)); hbWet *= 1.0 - 0.95 * hbAway; // seen flat from far away a wet street is a mirror of the sky: the whole grid went white
        roughnessFactor = max(mix(roughnessFactor, 0.04, hbWet), 0.96 * hbAway);
        diffuseColor.rgb *= mix(1.0, 0.45, hbWet);`);
  };
}

export interface WeatherOpts {
  /** micro mottling + blotch strength (albedo multiplier swing) */ amt?: number;
  /** vertical rain streak darkening on walls */ streak?: number;
  /** contact darkening at the base (0 = off) and its height (m) */ contact?: number; contactH?: number;
  /** contact measured from the geometry's own y = 0 (instanced props) instead of world y = contactY */ local?: boolean; contactY?: number;
}
/**
 * Weathering for flat-coloured static materials (needs baseHook first): world-space planar detail picked by the dominant
 * normal (two value-noise octaves of mottling, one of blotchy stains), rain streaks on vertical faces and contact
 * darkening where an object meets the ground. ~4 value-noise taps (~16 hashes, ~90 ALU), no textures.
 */
export function weatherHook(o: WeatherOpts = {}): Hook {
  const amt = (o.amt ?? 0.22).toFixed(3), streak = (o.streak ?? 0.18).toFixed(3), contact = (o.contact ?? 0).toFixed(3);
  const ch = (o.contactH ?? 0.45).toFixed(3), base = o.local ? 'vHbLy' : `(vHbW.y - ${(o.contactY ?? 0.18).toFixed(3)})`;
  return (s) => {
    if (o.local) {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vHbLy;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvHbLy = position.y;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vHbLy;');
    }
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { vec3 wn = abs(vHbN);
        vec2 wf = wn.y > 0.6 ? vHbW.xz : vec2(wn.x > wn.z ? vHbW.z : vHbW.x, vHbW.y);
        float fine = hbN2(wf * 3.1) * 0.6 + hbN2(wf * 11.3 + 3.7) * 0.4;
        float stain = smoothstep(0.42, 0.85, hbN2(wf * 0.21 + 7.0));
        float rs = wn.y < 0.6 ? smoothstep(0.55, 0.92, hbN2(vec2(wf.x * 1.7, vHbW.y * 0.07))) : 0.0;
        float wk = 1.0 + ${amt} * (fine - 0.5) - ${amt} * 0.8 * stain - ${streak} * rs;
        wk *= mix(1.0 - ${contact}, 1.0, smoothstep(0.0, ${ch}, ${base}));
        diffuseColor.rgb *= wk; }`);
  };
}

/** Breaks texture tiling with a large-scale brightness variation. */
export function macroVariationHook(amount = 0.25, freq = 0.012): Hook {
  return (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      { float mv = hbFbm(vHbW.xz * ${freq.toFixed(4)}); float mv2 = hbN2(vHbW.xz * ${(freq * 7).toFixed(4)});
        diffuseColor.rgb *= 1.0 + (mv - 0.5) * ${(amount * 2).toFixed(3)} + (mv2 - 0.5) * ${amount.toFixed(3)}; }`);
  };
}

/** Wind sway for instanced vegetation (object-space, height-weighted). */
export function windHook(amp: number, minY = 0): Hook {
  return (s) => {
    s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      {
        vec3 ip = vec3(0.0);
        #ifdef USE_INSTANCING
          ip = instanceMatrix[3].xyz;
        #endif
        float hh = max(position.y - ${minY.toFixed(2)}, 0.0);
        float ph = ip.x * 0.071 + ip.z * 0.093;
        float sw = sin(uTime * 1.1 + ph) * 0.6 + sin(uTime * 2.3 + ph * 1.7) * 0.25 + sin(uTime * 5.1 + position.x * 3.0 + ph) * 0.08;
        float gust = 0.6 + 0.4 * sin(uTime * 0.23 + ip.x * 0.004);
        transformed.x += sw * hh * hh * ${amp.toFixed(4)} * gust;
        transformed.z += cos(uTime * 0.9 + ph * 1.3) * hh * hh * ${(amp * 0.6).toFixed(4)} * gust;
      }`);
  };
}

export interface PbrOpts { repeat?: number; color?: number; roughness?: number; normalScale?: number; ao?: boolean; metalness?: number }

/** Poly Haven 1k texture set from public/assets/textures/<name>/<name>_{diff,nor_gl,rough,arm}_1k.jpg. Loads async; never throws. */
export function pbrMaterial(name: string, o: PbrOpts = {}): THREE.MeshStandardMaterial {
  const base = `assets/textures/${name}/${name}`;
  const rep = o.repeat ?? 1;
  const map = Assets.texture(`${base}_diff_1k.jpg`, { srgb: true, repeat: rep, aniso: 16 });
  const normalMap = Assets.texture(`${base}_nor_gl_1k.jpg`, { srgb: false, repeat: rep, aniso: 16 });
  const roughnessMap = Assets.texture(`${base}_rough_1k.jpg`, { srgb: false, repeat: rep, aniso: 8 });
  const mat = new THREE.MeshStandardMaterial({
    map, normalMap, roughnessMap,
    color: o.color ?? 0xffffff, roughness: o.roughness ?? 1, metalness: o.metalness ?? 0,
    normalScale: new THREE.Vector2(o.normalScale ?? 1, o.normalScale ?? 1),
  });
  if (o.ao) mat.aoMap = Assets.texture(`${base}_arm_1k.jpg`, { srgb: false, repeat: rep, aniso: 8 });
  return mat;
}

/** Diffuse-only texture handle (for custom shaders sampling several sets). */
export function texDiff(name: string) {
  return Assets.texture(`assets/textures/${name}/${name}_diff_1k.jpg`, { srgb: true, aniso: 16 });
}
export function texNor(name: string) {
  return Assets.texture(`assets/textures/${name}/${name}_nor_gl_1k.jpg`, { srgb: false, aniso: 16 });
}

/**
 * Night grading for natural ground / foliage / rural walls: desaturates the albedo toward a cool blue-grey and
 * darkens it, and trims the sky/env ambient so open country reads dark (only lamps, neon and headlights light it).
 * Requires baseHook (uNight). Applies after the material's own colour code (anchored on alphamap_fragment).
 */
export function nightGroundHook(dark = 0.5, ambientCut = 0.6): Hook {
  return (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <alphamap_fragment>', `#include <alphamap_fragment>
        { float hbNg = smoothstep(0.0, 0.75, uNight);
          float hbL = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          diffuseColor.rgb = mix(diffuseColor.rgb, hbL * vec3(0.7, 0.78, 0.98), hbNg * 0.8) * (1.0 - ${dark.toFixed(2)} * hbNg); }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.indirectDiffuse *= 1.0 - ${ambientCut.toFixed(2)} * smoothstep(0.0, 0.75, uNight);`);
  };
}

/** Emissive "night glow" hook: totalEmissiveRadiance += color * intensity * uNight. */
export function nightGlowHook(r: number, g: number, b: number, intensity: number): Hook {
  return (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(${r.toFixed(3)}, ${g.toFixed(3)}, ${b.toFixed(3)}) * ${intensity.toFixed(3)} * uNight;`);
  };
}

export type Shadow = 'cast' | 'receive' | 'both' | 'none';

/** Single InstancedMesh with a correct instance bounding sphere (frustum + shadow culled). */
export function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[], cols?: THREE.Color[], shadow: Shadow = 'both', name = ''): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
  m.count = mats.length;
  for (let i = 0; i < mats.length; i++) m.setMatrixAt(i, mats[i]);
  if (cols && cols.length) for (let i = 0; i < cols.length; i++) m.setColorAt(i, cols[i]);
  m.castShadow = shadow === 'cast' || shadow === 'both';
  m.receiveShadow = shadow === 'receive' || shadow === 'both';
  m.instanceMatrix.needsUpdate = true;
  if (mats.length) m.computeBoundingSphere(); else m.frustumCulled = false;
  if (name) m.name = name;
  return m;
}

export const CHUNK = 256;
export const chunkKey = (x: number, z: number) => `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;

/**
 * Max view distance (m, from camera to the chunk's bounding sphere) per batch name prefix. Chunks further away
 * are hidden (main + shadow passes). Unlisted batches are never distance-culled.
 */
const VIEW_DIST: [string, number][] = [
  ['prop:bench', 170], ['prop:bin', 150], ['prop:hydrant', 150], ['prop:newsbox', 150], ['prop:bollard', 160], ['prop:meter', 140],
  ['prop:grate', 140], ['prop:cone', 200], ['prop:barrier', 200], ['prop:workFence', 220], ['prop:planter', 180], ['prop:stopSign', 220],
  ['prop:dumpster', 220], ['prop:fence', 260], ['prop:busStop', 260], ['busstop-ads', 260], ['prop:lamp', 250], ['prop:signal', 250],
  ['signal-lenses', 250], ['lamp-glow', 800], ['lamp-pools', 260], ['road-decals', 220], ['paint-', 480],
  ['tree-trunks', 250], ['tree-crowns', 500], ['palm-trunks', 500], ['palm-fronds', 500], ['palm-', 550], ['isle-tree-', 1300], ['isle-palm-', 1300], ['cypress', 600], ['hedges', 260],
  ['roof-boxes', 300], ['roof-tanks', 500], ['roof-antennas', 650], ['billboard-legs', 380], ['sign-backs', 450], ['awnings', 260], ['beach-umbrellas', 320], ['beach-towels', 220], ['slabs', 650],
  ['park-paths', 450], ['park-rings', 350], ['fountain-spray', 300], ['fountain-water', 400], ['fountains', 500],
  ['chainlink', 320], ['mooring-bollards', 220], ['containers', 1000], ['boat:', 1000],
  ['rural-rail', 650], ['rural-cateye', 380], ['rural-delin', 420], ['rural-lamp', 900], ['rural-pine', 1150], ['rural-tree', 900],
  ['rural-bush', 380], ['rural-rock', 1000], ['rural-vine', 600], ['rural-fence', 420], ['rural-bale', 500], ['rural-scrub', 450],
];
const viewDist = (name: string) => { for (const [p, d] of VIEW_DIST) if (name.startsWith(p)) return d; return Infinity; };
/**
 * d: view distance (camera -> bounding-sphere surface). lo / hi: LOD band on the camera -> chunk-centre distance (tier
 * meshes of one chunk share its instance buffers; exactly one tier is on). on: band state for the hysteresis.
 */
interface CullEntry { mesh: THREE.Object3D; s: THREE.Sphere; d: number; lo: number; hi: number; on: boolean; tier: number; air?: number }
/**
 * From the air the street-level view distances are wrong: pavements, tree crowns and roof gear are what the city is made of,
 * benches and hydrants are invisible. Above AIR_LO..AIR_HI m the view distance of a batch is scaled by this factor.
 */
const AIR: [RegExp, number][] = [
  [/^(slabs|street-slabs)/, 4], [/^(roof-boxes)/, 3.2], [/^(roof-tanks|roof-antennas|tree-crowns|palm-crown|palm-|park-|paint-)/, 2.2], [/^(tree-trunks|hedges|awnings|fountain|billboard-legs|sign-backs)/, 1.6],
  [/^(roof-detail)/, 2], [/^(prop:(bench|bin|hydrant|newsbox|bollard|meter|grate|cone|planter)|street-detail|road-decals|lamp-pools|mooring)/, 0.6],
];
const airOf = (n: string) => { for (const [r, k] of AIR) if (r.test(n)) return k; return 1; };
const AIR_LO = 35, AIR_HI = 120;
const culled: CullEntry[] = [];
/** Distance LODs for instanced batches (chunked(..., lod)): kill switch + hysteresis (m) + live counters. */
export const lodState = { enabled: true, hyst: 8, tierChunks: [0, 0, 0, 0] };
(globalThis as any).__hbLod = lodState;
/** Register any mesh for distance culling (hidden beyond d m from its world bounding sphere). */
export function cullByDistance(mesh: THREE.Object3D, s: THREE.Sphere, d: number) { culled.push({ mesh, s, d, lo: 0, hi: Infinity, on: true, tier: 0 }); }
/** Unregister distance-culled meshes matching pred (phone feature streaming teardown). */
export function dropCulled(pred: (m: THREE.Object3D) => boolean): number { let n = 0; for (let i = culled.length - 1; i >= 0; i--) if (pred(culled[i].mesh)) { culled.splice(i, 1); n++; } return n; }
/** Hide distance-limited chunks far from the camera + pick each LOD chunk's tier. Call once per frame (no allocations;
 *  skips the pass while the camera stays within 1 m of the last evaluated position). */
const _lastCull = new THREE.Vector3(1e9, 0, 0);
let _lastN = -1, _lastOn = true, _lastH = 0;
export function updateDistanceCull(cam: THREE.Vector3) {
  const H = lodState.hyst, on = lodState.enabled, tc = lodState.tierChunks;
  // visibility only changes with the camera: re-evaluate once it moved >= 1 m (or entries / settings changed)
  if (cam.distanceToSquared(_lastCull) < 1 && culled.length === _lastN && on === _lastOn && H === _lastH) return;
  _lastCull.copy(cam); _lastN = culled.length; _lastOn = on; _lastH = H;
  tc[0] = tc[1] = tc[2] = tc[3] = 0;
  const up = Math.min(1, Math.max(0, (cam.y - AIR_LO) / (AIR_HI - AIR_LO)));
  for (let i = 0; i < culled.length; i++) {
    const e = culled[i], dc = cam.distanceTo(e.s.center);
    let v = dc - e.s.radius < e.d * (up > 0 ? 1 + ((e.air ??= airOf(e.mesh.name)) - 1) * up : 1);
    if (e.lo > 0 || e.hi < Infinity) {
      if (!on) v = v && e.tier === 0;
      else {
        // stay on while inside the band grown by H; switch on only once inside the band shrunk by H (neighbour tiers flip
        // at the same distance in each direction: no gap, no overlap)
        const h = e.on ? H : -H;
        e.on = dc >= e.lo - (e.lo > 0 ? h : 0) && dc < e.hi + h;
        v = v && e.on;
      }
      if (v) tc[e.tier]++;
    }
    e.mesh.visible = v;
  }
}

/** false with ?nolod in the URL or globalThis.__hbNoLod set before the city builds (A/B measurements): no tiers, original 256 m chunks */
export const lodBuild = () => !((globalThis as any).__hbNoLod || (typeof location !== 'undefined' && /[?&]nolod\b/.test(location.search)));
/** LOD tiers for chunked(): `at[i]` = chunk-centre distance where tier i + 1 takes over from tier i. */
export interface LodTier { geo: THREE.BufferGeometry; mat?: THREE.Material; shadow?: Shadow }
export interface Lod { at: number[]; tiers: LodTier[] }

/** Result of chunked(): one InstancedMesh per spatial chunk + mapping from global instance index. */
export interface Chunked { group: THREE.Group; meshes: THREE.InstancedMesh[]; where: Int32Array; local: Int32Array; lods: THREE.InstancedMesh[]; }

/**
 * Splits instances into CHUNK x CHUNK m spatial cells, one InstancedMesh each (so frustum and shadow-cascade
 * culling work). Per-instance attributes on `geo` (InstancedBufferAttribute) are split too.
 */
export function chunked(name: string, geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[], cols?: THREE.Color[], shadow: Shadow = 'both', cell = CHUNK, lod?: Lod, off = 0): Chunked {
  if (lod && !lodBuild()) { lod = undefined; cell = CHUNK; off = 0; } // A/B: build exactly as before LODs existed
  const group = new THREE.Group();
  group.name = name;
  const buckets = new Map<string, number[]>();
  const v = new THREE.Vector3();
  if (clip.hidden) mats = mats.map((m) => { const e = m.elements; return clip.hidden!(e[12], e[13] + 0.1, e[14]) ? new THREE.Matrix4().makeScale(0, 0, 0).setPosition(e[12], e[13], e[14]) : m; });
  mats.forEach((m, i) => { v.setFromMatrixPosition(m); const k = `${Math.floor((v.x + off) / cell)},${Math.floor((v.z + off) / cell)}`; let b = buckets.get(k); if (!b) buckets.set(k, (b = [])); b.push(i); });
  const where = new Int32Array(mats.length), local = new Int32Array(mats.length);
  const meshes: THREE.InstancedMesh[] = [], lods: THREE.InstancedMesh[] = [];
  const instAttrs = Object.entries(geo.attributes).filter(([, a]) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) as [string, THREE.InstancedBufferAttribute][];
  for (const [k, idx] of buckets) {
    let g = geo;
    if (instAttrs.length) {
      g = geo.clone();
      for (const [n, a] of instAttrs) {
        const arr = new Float32Array(idx.length * a.itemSize);
        idx.forEach((gi, li) => { for (let c = 0; c < a.itemSize; c++) arr[li * a.itemSize + c] = (a.array as ArrayLike<number>)[gi * a.itemSize + c]; });
        g.setAttribute(n, new THREE.InstancedBufferAttribute(arr, a.itemSize));
      }
    }
    const mm = instanced(g, mat, idx.map((i) => mats[i]), cols && cols.length === mats.length ? idx.map((i) => cols[i]) : undefined, shadow, `${name}@${k}`);
    idx.forEach((gi, li) => { where[gi] = meshes.length; local[gi] = li; });
    const vd = viewDist(name), sph = mm.boundingSphere;
    if (lod && sph) {
      // tier meshes share the chunk's instance buffers (matrix, colour, per-instance attributes): Destructibles / staticBatch
      // edits reach every tier; one tier is visible at a time (updateDistanceCull)
      culled.push({ mesh: mm, s: sph, d: vd, lo: 0, hi: lod.at[0], on: true, tier: 0 });
      lod.tiers.forEach((t, j) => {
        let tg = t.geo;
        if (instAttrs.length) { tg = t.geo.clone(); for (const [n] of instAttrs) tg.setAttribute(n, g.attributes[n]); }
        const tm = new THREE.InstancedMesh(tg, t.mat ?? mat, 1);
        tm.instanceMatrix = mm.instanceMatrix;
        if (mm.instanceColor) tm.instanceColor = mm.instanceColor;
        tm.count = mm.count;
        const sh = t.shadow ?? shadow;
        tm.castShadow = sh === 'cast' || sh === 'both'; tm.receiveShadow = sh === 'receive' || sh === 'both';
        tm.boundingSphere = sph;
        tm.name = `${name}-lod${j + 1}@${k}`;
        tm.visible = false;
        culled.push({ mesh: tm, s: sph, d: vd, lo: lod.at[j], hi: lod.at[j + 1] ?? Infinity, on: false, tier: j + 1 });
        lods.push(tm);
        group.add(tm);
      });
    } else if (vd < Infinity && sph) culled.push({ mesh: mm, s: sph, d: vd, lo: 0, hi: Infinity, on: true, tier: 0 });
    meshes.push(mm);
    group.add(mm);
  }
  return { group, meshes, where, local, lods };
}

/** Convenience: chunked() and add to a parent; returns the group. */
export function addChunked(parent: THREE.Object3D, name: string, geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[], cols?: THREE.Color[], shadow: Shadow = 'both', cell = CHUNK, lod?: Lod): THREE.Group {
  const c = chunked(name, geo, mat, mats, cols, shadow, cell, lod);
  parent.add(c.group);
  return c.group;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler();
/** Compose helper: position, yaw (radians about Y), scale (number or xyz), pitch, roll. */
export function mat4(x: number, y: number, z: number, yaw = 0, sx = 1, sy = sx, sz = sx, pitch = 0, roll = 0): THREE.Matrix4 {
  _e.set(pitch, yaw, roll, 'YXZ');
  _q.setFromEuler(_e);
  return _m.compose(_v.set(x, y, z), _q, _s.set(sx, sy, sz)).clone();
}

/** Merge geometries into one non-indexed geometry keeping position/normal/uv (+color). */
export function mergeGeos(geos: THREE.BufferGeometry[], keepColor = false): THREE.BufferGeometry {
  const names = ['position', 'normal', 'uv', ...(keepColor ? ['color'] : [])];
  const parts = geos.map((g) => {
    const gg = g.index ? g.toNonIndexed() : g.clone();
    if (!gg.attributes.normal) gg.computeVertexNormals();
    if (!gg.attributes.uv) gg.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(gg.attributes.position.count * 2), 2));
    if (keepColor && !gg.attributes.color) gg.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(gg.attributes.position.count * 3).fill(1), 3));
    return gg;
  });
  const out = new THREE.BufferGeometry();
  for (const n of names) {
    const size = n === 'uv' ? 2 : 3;
    let total = 0;
    for (const p of parts) total += p.attributes[n].count * size;
    const arr = new Float32Array(total);
    let o = 0;
    for (const p of parts) {
      const a = p.attributes[n] as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) arr[o++] = a.getComponent(i, k);
    }
    out.setAttribute(n, new THREE.Float32BufferAttribute(arr, size));
  }
  out.computeBoundingSphere();
  out.computeBoundingBox();
  return out;
}

/** Paint a flat vertex colour onto a geometry (adds/overwrites `color`). Returns non-indexed geometry. */
export function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const gg = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(color);
  const n = gg.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  gg.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
  return gg;
}

/** Translate/rotate/scale a geometry in place and return it. */
export function xf(g: THREE.BufferGeometry, x = 0, y = 0, z = 0, yaw = 0, sx = 1, sy = sx, sz = sx, pitch = 0, roll = 0): THREE.BufferGeometry {
  g.applyMatrix4(mat4(x, y, z, yaw, sx, sy, sz, pitch, roll));
  return g;
}

/** Canvas texture helper. */
export function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}
