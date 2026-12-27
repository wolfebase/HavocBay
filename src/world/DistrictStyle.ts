import * as THREE from 'three';
import { districtAt, EXTENT, type District } from './Layout';

/**
 * Per-district street identity (one table, read by the street builders):
 *  - paving: GLSL_PAVE, a sidewalk pattern picked per fragment from the world position (mirror of Layout.districtAt):
 *    Crown Heights polished granite slabs, Midline concrete pavers + herringbone brick tree band, Neon Strip dark
 *    terrazzo with coloured chips, Rust Docks poured concrete with expansion joints + oil, Palm Flats brushed
 *    concrete squares, Sunset Shore sandstone hex pavers with drifted sand (Roads.ts slab-v5)
 *  - furniture palette: instance tints for benches / bins / bollards / lamp posts (Props.put)
 *  - tree species for street trees (Props -> Vegetation crown + leaf colour)
 *  - awning palettes + depth (Signs.ts)
 * Sandpiper (outskirts village) keeps the rural dressing; Midtown = the Midline district (key 'midtown').
 */
type Key = District['key'];

export interface DStyle {
  bench: number; lamp: number;
  /** street tree: kind + crown (0 round, 1 big, 2 columnar) + leaf hex; palm = palms */
  tree: { palm: number; crown: 0 | 1 | 2; leaf: number; scale: number };
  awnings: number[]; awningDepth: number;
}

export const DSTYLE: Record<Key, DStyle> = {
  downtown: { bench: 0x8a96a8, lamp: 0x6a6e78, tree: { palm: 0, crown: 2, leaf: 0x2c5a30, scale: 1.05 }, awnings: [0x1c1d20, 0x1f2d4a, 0x5a1a22], awningDepth: 1.4 },
  midtown: { bench: 0x6aa078, lamp: 0x5a8a64, tree: { palm: 0, crown: 0, leaf: 0x6a8a30, scale: 1 }, awnings: [0xa02424, 0x1f5a4a, 0x22386a, 0x7a2a22, 0x2a4a2a], awningDepth: 1.5 },
  neon: { bench: 0xf0a0e8, lamp: 0xd8b0f0, tree: { palm: 1, crown: 0, leaf: 0x3a7a3a, scale: 1.25 }, awnings: [0xd02a8a, 0x6a2ad0, 0x1ab0c8, 0xe0e020, 0x18181c], awningDepth: 1.1 },
  docks: { bench: 0xf0d050, lamp: 0xd0d0c8, tree: { palm: 0, crown: 1, leaf: 0x4a6a2a, scale: 0.9 }, awnings: [0x3a3d40, 0x5a5f66], awningDepth: 1.2 },
  suburbs: { bench: 0xffffff, lamp: 0xf0f0f0, tree: { palm: 0.5, crown: 1, leaf: 0x8a62c8, scale: 1 }, awnings: [0x2a6a8a, 0xe8e0d0], awningDepth: 1.5 },
  beach: { bench: 0x80e0e0, lamp: 0xffffff, tree: { palm: 1, crown: 0, leaf: 0x3a7a3a, scale: 1 }, awnings: [0x1aa0a0, 0xf07858, 0xf0d050, 0xf0f0ea, 0x58a0e0], awningDepth: 1.8 },
};

const TINTED = new Set(['bench', 'bin', 'bollard', 'lamp', 'lampSq']);
const _tints = new Map<string, THREE.Color>();
/** Instance colour for district-tinted furniture (shared Color objects; undefined for other types). */
export function furnitureTint(type: string, x: number, z: number): THREE.Color | undefined {
  if (!TINTED.has(type)) return undefined;
  const k = districtAt(x, z).key, lamp = type === 'lamp' || type === 'lampSq', key = k + (lamp ? 'L' : 'F');
  let c = _tints.get(key);
  if (!c) _tints.set(key, (c = new THREE.Color(lamp ? DSTYLE[k].lamp : DSTYLE[k].bench)));
  return c;
}

/**
 * GLSL: `vec3 hbPave(vec2 p, float d, vec3 base, inout float rough)` - district sidewalk paving at world xz `p`,
 * `d` = distance from the kerb edge (m). Needs baseHook's hbH1 / hbN2 / hbFbm.
 */
export const GLSL_PAVE = /* glsl */ `
int hbDistrict(vec2 p) {
  float E = ${EXTENT.toFixed(1)}, r = length(p) / E;
  if (r < 0.3) return 0;
  if (p.y > E * 0.55) return 5;
  if (p.x < -E * 0.5) return 3;
  if (p.x > E * 0.45 && p.y < 0.0) return 4;
  if (p.x > 0.0 && p.y > 0.0 && r < 0.75) return 2;
  return r < 0.62 ? 1 : 4;
}
float hbJoint(float v, float w) { float f = abs(fract(v) - 0.5); return smoothstep(0.5 - w, 0.5 - w * 0.4, f); }
vec3 hbPave(vec2 p, float d, vec3 base, inout float rough) {
  int k = hbDistrict(p);
  // align the pattern to the kerb: u along the kerb, v across (sidewalks run along x or z)
  vec2 q = p;
  if (k == 0) {
    // polished granite: 1.5 x 0.75 m slabs, running bond, speckled warm grey
    vec2 c = vec2(q.x / 1.5, q.y / 0.75); c.x += 0.5 * mod(floor(c.y), 2.0);
    vec2 id = floor(c);
    float t = hbH1(id);
    vec3 g = mix(vec3(0.46, 0.45, 0.46), vec3(0.6, 0.56, 0.54), t) * (0.9 + 0.2 * hbN2(p * 9.0));
    g *= 0.92 + 0.12 * step(0.985, hbH1(floor(p * 40.0)));
    float j = max(hbJoint(c.x, 0.012 * 1.5), hbJoint(c.y, 0.024 * 0.75));
    rough = 0.38;
    return mix(g, vec3(0.2), j * 0.6);
  }
  if (k == 1) {
    // concrete pavers + a herringbone brick tree band 0.45-1.35 m from the kerb
    if (d > 0.45 && d < 1.35) {
      vec2 h = q / vec2(0.2, 0.2);
      float s = mod(floor(h.x) + floor(h.y), 4.0);
      vec2 b = s < 2.0 ? vec2(q.x / 0.4 + floor(h.y) * 0.5, h.y) : vec2(h.x, q.y / 0.4 + floor(h.x) * 0.5);
      vec2 id = floor(b);
      vec3 br = mix(vec3(0.5, 0.24, 0.17), vec3(0.62, 0.34, 0.24), hbH1(id)) * (0.85 + 0.2 * hbN2(p * 6.0));
      float j = max(hbJoint(b.x, 0.06), hbJoint(b.y, 0.08));
      rough = 0.85;
      return mix(br, vec3(0.42, 0.4, 0.37), j * 0.7);
    }
    return base;
  }
  if (k == 2) {
    // dark terrazzo with coloured chips, 1.2 m panels with brass strips
    vec3 t = vec3(0.14, 0.13, 0.16) * (0.9 + 0.2 * hbN2(p * 3.0));
    vec2 cell = floor(p * 28.0);
    float h = hbH1(cell);
    vec3 chip = h > 0.9 ? vec3(0.75, 0.2, 0.6) : h > 0.82 ? vec3(0.2, 0.6, 0.75) : h > 0.7 ? vec3(0.7, 0.7, 0.72) : t;
    t = mix(t, chip, step(0.35, hbN2(p * 60.0)) * 0.8);
    float j = max(hbJoint(q.x / 1.2, 0.012), hbJoint(q.y / 1.2, 0.012));
    rough = 0.32;
    return mix(t, vec3(0.62, 0.5, 0.28), j);
  }
  if (k == 3) {
    // poured concrete: 3 m bays, saw joints, oil + rust stains
    vec3 c = vec3(0.47, 0.45, 0.42) * (0.82 + 0.3 * hbFbm(p * 0.35));
    c = mix(c, vec3(0.2, 0.19, 0.18), smoothstep(0.62, 0.8, hbFbm(p * 0.21 + 7.0)) * 0.6);
    c = mix(c, vec3(0.45, 0.28, 0.16), smoothstep(0.7, 0.85, hbFbm(p * 0.5 + 3.0)) * 0.35);
    float j = max(hbJoint(q.x / 3.0, 0.004), hbJoint(q.y / 3.0, 0.004));
    rough = 0.92;
    return mix(c, vec3(0.16), j * 0.7);
  }
  if (k == 4) {
    // brushed concrete squares, wide tooled joints
    vec3 c = vec3(0.5, 0.485, 0.45) * (0.92 + 0.12 * hbN2(vec2(p.x * 30.0, p.y * 1.5)));
    float j = max(hbJoint(q.x / 1.5, 0.02), hbJoint(q.y / 1.5, 0.02));
    rough = 0.8;
    return mix(c, vec3(0.38, 0.37, 0.34), j * 0.8);
  }
  // sandstone hex pavers with drifted sand
  vec2 r = vec2(1.0, 1.7320508);
  vec2 hq = p / 0.55;
  vec2 a = mod(hq, r) - r * 0.5, b = mod(hq - r * 0.5, r) - r * 0.5;
  vec2 g = dot(a, a) < dot(b, b) ? a : b;
  vec2 id = hq - g;
  float e = 0.5 - max(abs(g.x) * 0.866 + abs(g.y) * 0.5, abs(g.y));
  vec3 s = mix(vec3(0.78, 0.68, 0.52), vec3(0.88, 0.8, 0.66), hbH1(floor(id * 2.0))) * (0.9 + 0.15 * hbN2(p * 7.0));
  s = mix(s, vec3(0.55, 0.5, 0.42), 1.0 - smoothstep(0.0, 0.05, e));
  s = mix(s, vec3(0.86, 0.79, 0.62), smoothstep(0.55, 0.75, hbFbm(p * 0.6)) * 0.7);
  rough = 0.9;
  return s;
}
`;
