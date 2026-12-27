/**
 * Hero skyline: seven unique landmark towers that replace the tallest generic towers at their lots (podiums kept).
 * All towers share 4 draws (glass/masonry facades, structure, night accents, pyramid searchlight) + aviation beacons
 * and are visible at every distance (not swapped into FarCity tiles, so silhouettes + night signatures read from the
 * island and the bridge). Each has a flat roof for BASE jumps (city.baseJumpRoofs) and axis-aligned colliders.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { PITCH, SLAB } from './Layout';
import type { Plan, Part } from './BlockPlan';
import type { Building } from './Buildings';
import type { Landmark } from './Parks';
import { hook, baseHook, mergeGeos, tint, weatherHook } from './Materials';
import { addBeacons } from './Rooftops';
import { globalUniforms } from '../render/Gfx';
import { roofKit } from './SkylineRoofs';

export type HeroKind = 'spire' | 'halo' | 'deco' | 'helix' | 'twins' | 'lattice' | 'pyramid';
export interface HeroSpec { kind: HeroKind; name: string; x: number; z: number; base: number }
/** Flat roof spot for a BASE jump (same fields as the parachute spots use: x, z, roofY). */
export interface HeroRoof { name: string; x: number; z: number; roofY: number }

/** Lots (bi, bj) -> hero, picked from the tallest generic towers of the default seed's plan. */
const LOTS: [number, number, HeroKind, string][] = [
  [-1, -2, 'spire', 'Meridian Spire'], [0, -1, 'halo', 'Halo Tower'], [-1, 1, 'deco', 'Aurelian Building'],
  [-2, 0, 'helix', 'Helix Tower'], [-1, 0, 'twins', 'Gemini Towers'], [1, 0, 'lattice', 'Lattice Tower'], [0, 1, 'pyramid', 'Solara Hotel'],
];

/**
 * Removes the generic tower parts on the hero lots (keeps low podiums, marked covered) and remaps frontage indices.
 * Call right after planCity(), before anything consumes plan.parts.
 */
export function applyHeroLots(plan: Plan): HeroSpec[] {
  const specs: HeroSpec[] = [];
  const drop = new Set<number>();
  for (const [bi, bj, kind, name] of LOTS) {
    const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
    const lot = plan.lots.find((l) => l.bi === bi && l.bj === bj);
    if (!lot || lot.kind !== 'build') continue;
    let base = SLAB;
    plan.parts.forEach((p, i) => {
      if (Math.abs(p.x - cx) > 30 || Math.abs(p.z - cz) > 30) return;
      const podium = p.y0 < 1 && p.h < 25 && p.w > 40 && p.d > 40;
      if (podium && kind !== 'twins') { base = Math.max(base, p.y0 + p.h); p.top = false; } else drop.add(i);
    });
    specs.push({ kind, name, x: cx, z: cz, base });
  }
  if (drop.size) {
    const map = new Map<number, number>(), parts: Part[] = [];
    plan.parts.forEach((p, i) => { if (!drop.has(i)) { map.set(i, parts.length); parts.push(p); } });
    plan.parts = parts;
    plan.frontages = plan.frontages.filter((f) => map.has(f.part)).map((f) => ({ ...f, part: map.get(f.part)! }));
  }
  return specs;
}

// ------------------------------------------------------------------ geometry buckets
export class Buckets {
  glass: THREE.BufferGeometry[] = []; struct: THREE.BufferGeometry[] = []; glow: THREE.BufferGeometry[] = []; roof: THREE.BufferGeometry[] = [];
  beacons: THREE.Matrix4[] = []; ph: number[] = [];
  constructor(private world: RAPIER.World, private out: Building[]) {}
  /** style: 0 glass curtain wall, 1 masonry (deco), 2 glass without window grid */
  private styled(g: THREE.BufferGeometry, color: number, style: number) {
    const t = tint(g, color), uv = new Float32Array(t.attributes.position.count * 2);
    for (let i = 0; i < uv.length; i += 2) uv[i] = style;
    t.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    this.glass.push(t);
  }
  box(b: 'glass' | 'struct' | 'glow' | 'roof', x: number, y0: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, style = 0) {
    const g = new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0).rotateY(yaw).translate(x, y0, z);
    if (b === 'glass') this.styled(g, color, style); else this[b].push(tint(g, color));
  }
  cyl(b: 'glass' | 'struct' | 'glow' | 'roof', x: number, y0: number, z: number, r0: number, r1: number, h: number, color: number, segs = 32, open = false, style = 0) {
    const g = new THREE.CylinderGeometry(r1, r0, h, segs, 1, open).translate(x, y0 + h / 2, z);
    if (b === 'glass') this.styled(g, color, style); else this[b].push(tint(g, color));
  }
  /** Thin member between two points (structure or glow). */
  bar(b: 'struct' | 'glow' | 'roof', a: THREE.Vector3, c: THREE.Vector3, t: number, color: number) {
    const d = c.clone().sub(a), len = d.length();
    const g = new THREE.BoxGeometry(t, len, t);
    g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(c).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()), new THREE.Vector3(1, 1, 1)));
    this[b].push(tint(g, color));
  }
  /** Glow outline strips on the 4 vertical corners of a box. */
  corners(x: number, y0: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, t = 0.35) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const lx = a * (w / 2 + 0.05), lz = b * (d / 2 + 0.05);
      this.box('glow', x + lx * c + lz * s, y0, z - lx * s + lz * c, t, h, t, color, yaw);
    }
  }
  /** Glow band around a box at height y. */
  band(x: number, y: number, z: number, w: number, d: number, h: number, color: number) {
    for (const [ox, oz, bw, bd] of [[0, -d / 2 - 0.08, w + 0.3, 0.12], [0, d / 2 + 0.08, w + 0.3, 0.12], [-w / 2 - 0.08, 0, 0.12, d], [w / 2 + 0.08, 0, 0.12, d]]) this.box('glow', x + ox, y, z + oz, bw, h, bd, color);
  }
  solid(x: number, y0: number, z: number, w: number, h: number, d: number, building = true) {
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y0 + h / 2, z).setFriction(0.6));
    if (building) this.out.push({ x, z, w, d, h: y0 + h - 0.18, ...(y0 > 1 ? { y0 } : {}) });
  }
  round(x: number, y0: number, z: number, r: number, h: number) {
    this.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(x, y0 + h / 2, z).setFriction(0.6));
    this.out.push({ x, z, w: r * 2, d: r * 2, h: y0 + h - 0.18, round: true, ...(y0 > 1 ? { y0 } : {}) });
  }
  beacon(x: number, y: number, z: number, p: number) { this.beacons.push(new THREE.Matrix4().makeTranslation(x, y, z)); this.ph.push(p); }
}

// ------------------------------------------------------------------ the seven towers
const WHITE = 0xe8f2ff, CYAN = 0x38e0ff, GOLD = 0xffb648, PINK = 0xff3aa8, ORANGE = 0xff5a28, GREEN = 0x40ff70, AMBER = 0xffa030;

function spire(B: Buckets, s: HeroSpec): HeroRoof {
  const tiers: [number, number][] = [[34, 70], [30, 60], [26, 50], [22, 35], [18, 17]];
  let y = s.base;
  for (const [w, h] of tiers) {
    B.box('glass', s.x, y, s.z, w, h, w, 0x5a8ab0);
    B.corners(s.x, y, s.z, w, h, w, WHITE, 0, 0.3);
    B.box('struct', s.x, y + h - 0.6, s.z, w + 1.2, 0.9, w + 1.2, 0xb8c4cc);
    B.solid(s.x, y, s.z, w, h, w);
    y += h;
  }
  B.band(s.x, y - 3, s.z, 18, 18, 0.6, WHITE);
  // needle on a small crown block, offset north so the roof centre stays free for the BASE ring
  const nz = s.z - 8;
  B.box('struct', s.x, y, nz, 4, 4, 4, 0xc8d0d6);
  B.cyl('struct', s.x, y + 4, nz, 1.2, 0.25, 20, 0xd8dee2, 10);
  B.solid(s.x, y, nz, 3, 24, 3);
  B.beacon(s.x, y + 24.4, nz, 0);
  B.beacon(s.x + 8.6, y + 0.5, s.z + 8.6, 0.5);
  B.box('roof', s.x, y, s.z - 7.43, 5.6, 0.7, 2.45, 0x8a9096); B.solid(s.x, y, s.z - 7.43, 5.6, 0.7, 2.45, false); // mast base collar (inside the parapet)
  roofKit(B, s.x, s.z, y, 18, 18, { pad: true, skipCorner: [[1, 1]], hatch: [-0.3, -0.36], noTrack: [0, -1] });
  return { name: s.name, x: s.x, z: s.z, roofY: y };
}

function halo(B: Buckets, s: HeroSpec): HeroRoof {
  const r = 15, h = 168, top = s.base + h;
  B.cyl('glass', s.x, s.base, s.z, r, r, h, 0x4f7f9a, 40);
  for (let y = s.base + 24; y < top - 6; y += 24) B.cyl('glow', s.x, y, s.z, r + 0.12, r + 0.12, 0.45, WHITE, 40, true);
  B.round(s.x, s.base, s.z, r, h);
  // cantilevered helipad disc
  B.cyl('struct', s.x, top, s.z, 17, 17, 1.2, 0x50565c, 40);
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; B.bar('struct', new THREE.Vector3(s.x + Math.cos(a) * 13, top - 7, s.z + Math.sin(a) * 13), new THREE.Vector3(s.x + Math.cos(a) * 16.5, top + 0.1, s.z + Math.sin(a) * 16.5), 0.6, 0x50565c); }
  B.cyl('struct', s.x, top + 1.2, s.z, 13.8, 13.8, 0.04, 0xf2c230, 40, true);
  for (const [ox, w, d] of [[-2.4, 1, 7], [2.4, 1, 7], [0, 3.8, 1]] as const) B.box('struct', s.x + ox, top + 1.2, s.z, w, 0.04, d, 0xffffff);
  for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; B.box('glow', s.x + Math.cos(a) * 16.4, top + 1.2, s.z + Math.sin(a) * 16.4, 0.35, 0.2, 0.35, GREEN); }
  B.round(s.x, top, s.z, 17, 1.2);
  B.beacon(s.x + 16.6, top + 1.6, s.z, 0.25);
  return { name: s.name, x: s.x, z: s.z, roofY: top + 1.2 };
}

function deco(B: Buckets, s: HeroSpec): HeroRoof {
  const tiers: [number, number][] = [[36, 78], [30, 40], [24, 30], [19, 20], [16, 12]];
  let y = s.base;
  tiers.forEach(([w, h], i) => {
    B.box('glass', s.x, y, s.z, w, h, w, 0xd8cdb4, 0, 1);
    B.box('struct', s.x, y + h - 0.8, s.z, w + 0.8, 0.8, w + 0.8, 0xbfa77a);
    B.solid(s.x, y, s.z, w, h, w);
    if (i >= 2) for (const f of [-1, 1]) { // gold sunburst fins on the upper setbacks
      B.box('glow', s.x, y + 2, s.z + f * (w / 2 + 0.06), 0.4, h - 4, 0.12, GOLD);
      B.box('glow', s.x + f * (w / 2 + 0.06), y + 2, s.z, 0.12, h - 4, 0.4, GOLD);
    }
    y += h;
  });
  // lit crown: gold cornice band + four corner pinnacles (roof centre open)
  B.band(s.x, y - 3.2, s.z, 16, 16, 2.4, GOLD);
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    B.box('struct', s.x + a * 6.8, y, s.z + b * 6.8, 2.4, 7, 2.4, 0xc9a050);
    B.cyl('struct', s.x + a * 6.8, y + 7, s.z + b * 6.8, 1.2, 0.1, 5, 0xc9a050, 4);
    B.corners(s.x + a * 6.8, y, s.z + b * 6.8, 2.4, 7, 2.4, GOLD, 0, 0.18);
  }
  B.beacon(s.x + 6.8, y + 12.2, s.z + 6.8, 0.75);
  return { name: s.name, x: s.x, z: s.z, roofY: y };
}

function helix(B: Buckets, s: HeroSpec): HeroRoof {
  const N = 22, H = 7, W = 28;
  for (let i = 0; i < N; i++) {
    const yaw = (i / (N - 1)) * (Math.PI / 2), y = s.base + i * H;
    B.box('glass', s.x, y, s.z, W, H - 0.5, W, 0x3f7a78, yaw);
    B.box('struct', s.x, y + H - 0.5, s.z, W + 0.8, 0.5, W + 0.8, 0xc0c8cc, yaw);
    B.corners(s.x, y, s.z, W, H - 0.5, W, PINK, yaw, 0.3);
  }
  const top = s.base + N * H;
  B.round(s.x, s.base, s.z, 15.5, N * H);
  B.band(s.x, top, s.z, W - 2, W - 2, 0.3, PINK);
  B.beacon(s.x + 13, top + 0.5, s.z + 13, 0.1);
  B.solid(s.x, top - 0.5, s.z, W, 0.5, W, false); // square roof deck (the shaft collider is round)
  roofKit(B, s.x, s.z, top, W, W, { skipCorner: [[1, 1]] });
  return { name: s.name, x: s.x, z: s.z, roofY: top };
}

function twins(B: Buckets, s: HeroSpec): HeroRoof {
  const W = 20, A = { z: s.z - 16, h: 172 }, C = { z: s.z + 16, h: 158 };
  for (const t of [A, C]) {
    B.box('glass', s.x, s.base, t.z, W, t.h, W, 0x6a90a8);
    B.solid(s.x, s.base, t.z, W, t.h, W);
    for (let y = s.base + 30; y < s.base + t.h - 10; y += 30) B.box('struct', s.x, y, t.z, W + 0.8, 0.8, W + 0.8, 0xc8d0d8);
    // open crown frame + cyan halo
    const top = s.base + t.h;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) B.box('struct', s.x + a * 9.4, top, t.z + b * 9.4, 1.2, 6, 1.2, 0xc8d0d8);
    B.band(s.x, top + 5.2, t.z, W, W, 0.8, CYAN);
    B.beacon(s.x + 9.4, top + 6.4, t.z + 9.4, t === A ? 0.3 : 0.8);
    roofKit(B, s.x, t.z, top, W, W, { skipCorner: [[1, 1]], pad: t === A, jibY: 7.0, hatch: t === A ? [-0.3, -0.36] : undefined });
  }
  // sky-bridge with a glowing band
  const by = s.base + 104, z0 = A.z + W / 2, z1 = C.z - W / 2;
  B.box('glass', s.x, by, (z0 + z1) / 2, 9, 6, z1 - z0, 0x7aa6c0, 0, 2);
  B.box('struct', s.x, by - 0.8, (z0 + z1) / 2, 10, 0.8, z1 - z0, 0xc8d0d8);
  B.box('struct', s.x, by + 6, (z0 + z1) / 2, 10, 0.6, z1 - z0, 0xc8d0d8);
  for (const f of [-1, 1]) B.box('glow', s.x + f * 4.62, by + 0.4, (z0 + z1) / 2, 0.12, 0.5, z1 - z0, CYAN);
  B.solid(s.x, by - 0.8, (z0 + z1) / 2, 10, 7.4, z1 - z0, false);
  return { name: s.name, x: s.x, z: A.z, roofY: s.base + A.h };
}

function lattice(B: Buckets, s: HeroSpec): HeroRoof {
  const W = 46, D = 18, H = 150, BAY = 30;
  B.box('glass', s.x, s.base, s.z, W, H, D, 0x56707e);
  B.solid(s.x, s.base, s.z, W, H, D);
  const steel = 0x2c3136;
  for (const f of [-1, 1]) {
    const z = s.z + f * (D / 2 + 0.9);
    for (let y = s.base; y < s.base + H - 1; y += BAY) {
      const y1 = Math.min(s.base + H, y + BAY);
      const p = (x: number, yy: number) => new THREE.Vector3(s.x + x, yy, z);
      B.bar('struct', p(-W / 2, y), p(W / 2, y1), 1.3, steel);
      B.bar('struct', p(W / 2, y), p(-W / 2, y1), 1.3, steel);
      B.box('struct', s.x, y1 - 0.7, z, W + 1.4, 1.4, 1.4, steel);
      const g = (x: number, yy: number) => new THREE.Vector3(s.x + x, yy, z + f * 0.75);
      B.bar('glow', g(-W / 2, y), g(W / 2, y1), 0.22, ORANGE);
      B.bar('glow', g(W / 2, y), g(-W / 2, y1), 0.22, ORANGE);
    }
    for (const sx of [-1, 1]) B.box('struct', s.x + sx * (W / 2 + 0.2), s.base, z, 1.6, H, 1.6, steel);
  }
  B.beacon(s.x - W / 2 + 1, s.base + H + 0.5, s.z, 0.45); B.beacon(s.x + W / 2 - 1, s.base + H + 0.5, s.z, 0.95);
  roofKit(B, s.x, s.z, s.base + H, W, D, { hatch: [-0.2, -0.1], bmuZ: -2.6 });
  return { name: s.name, x: s.x, z: s.z, roofY: s.base + H };
}

function pyramid(B: Buckets, s: HeroSpec): { roof: HeroRoof; apex: THREE.Vector3 } {
  const W = 30, H = 118, top = s.base + H, P = 24, ph = 24;
  B.box('glass', s.x, s.base, s.z, W, H, W, 0x8a7050, 0, 0);
  B.solid(s.x, s.base, s.z, W, H, W);
  for (let y = s.base + 20; y < top - 4; y += 20) B.box('struct', s.x, y, s.z, W + 0.6, 0.6, W + 0.6, 0xd8c8a8);
  B.box('struct', s.x, top - 1, s.z, W + 1.2, 1.2, W + 1.2, 0xd8c8a8);
  const g = new THREE.ConeGeometry(P / Math.SQRT2, ph, 4, 1).rotateY(Math.PI / 4).translate(s.x, top + 0.2 + ph / 2, s.z);
  B.glass.push((() => { const t = tint(g, 0xc8a060); const uv = new Float32Array(t.attributes.position.count * 2).fill(2); t.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); return t; })());
  const apex = new THREE.Vector3(s.x, top + 0.2 + ph, s.z);
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) B.bar('glow', new THREE.Vector3(s.x + a * P / 2, top + 0.2, s.z + b * P / 2), apex, 0.3, AMBER);
  B.band(s.x, top + 0.2, s.z, P, P, 0.4, AMBER);
  B.solid(s.x, top, s.z, P * 0.7, ph * 0.6, P * 0.7);
  B.beacon(apex.x, apex.y + 0.6, apex.z, 0.6);
  return { roof: { name: s.name, x: s.x + (W + P) / 4, z: s.z + (W + P) / 4, roofY: top }, apex };
}

// ------------------------------------------------------------------ materials
function facadeMat(): THREE.MeshStandardMaterial {
  const m = mats.unique({ vertexColors: true, roughness: 0.2, metalness: 0.6 });
  return hook(m, 'hero-facade-v6', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nflat varying float vSty;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSty = uv.x;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nflat varying float vSty; float hbRough; float hbMetal; vec3 hbWin;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          hbRough = 0.5; hbMetal = 0.1; hbWin = vec3(0.0);
          float vert = 1.0 - step(0.5, abs(vHbN.y));
          vec2 tn = normalize(vec2(-vHbN.z, vHbN.x) + 1e-5);
          float along = dot(vHbW.xz, tn);
          float masonry = step(0.5, vSty) * step(vSty, 1.5), plain = step(1.5, vSty);
          float fh = mix(4.0, 3.6, masonry), mw = mix(1.6, 1.25, masonry);
          vec2 cell = vec2(along / mw, vHbW.y / fh);
          vec2 f = fract(cell); vec2 id = floor(cell);
          // Every line is as wide as it is or as wide as a pixel and fades to its average when several fall into one pixel:
          // the grid stays readable from the air (it used to melt to a plain blue box beyond 90 m) and never shimmers.
          vec2 hbFw = fwidth(cell) + 1e-4;
          float far = smoothstep(0.3, 1.1, max(hbFw.x, hbFw.y));
          float sw = mix(0.17, 0.3, masonry), mvw = mix(0.07, 0.32, masonry);
          float spandrel = mix(clamp((sw * 0.5 + hbFw.y * 0.5 - abs(f.y - sw * 0.5)) / hbFw.y, 0.0, 1.0), sw, smoothstep(0.4, 1.0, hbFw.y));
          float mull = mix(clamp((mvw * 0.5 + hbFw.x * 0.5 - abs(f.x - mvw * 0.5)) / hbFw.x, 0.0, 1.0), mvw, smoothstep(0.35, 0.8, hbFw.x));
          // structure one size up: a deep rib every fourth pane, a louvred plant floor every fourteenth storey
          float rb = along / (mw * 4.0), rbw = fwidth(rb) + 1e-4;
          float rib = clamp((0.032 + rbw * 0.5 - abs(fract(rb + 0.5) - 0.5)) / rbw, 0.0, 1.0) * (1.0 - smoothstep(0.35, 0.8, rbw)) * (1.0 - masonry);
          float plant = step(mod(id.y, 14.0), 0.5) * (1.0 - masonry) * (1.0 - plain);
          float frame = max(max(spandrel, mull), rib) * (1.0 - plain);
          vec3 base = diffuseColor.rgb;
          // glass mirrors the sky above and the city below, with a slightly different tone per pane, bay and storey
          vec3 hV = normalize(vHbW - cameraPosition), hR = reflect(hV, normalize(vHbN));
          float az = atan(hR.z, hR.x), lob = (0.5 + 0.5 * sin(az * 5.0 + vHbW.y * 0.01)) * (0.6 + 0.4 * sin(az * 13.0 + 1.3));
          float below = 1.0 - smoothstep(-0.05, 0.05, hR.y - 0.05 - 0.13 * lob);
          float pv = mix(hbH1(id * 0.37 + 3.1), 0.5, smoothstep(0.3, 0.9, max(hbFw.x, hbFw.y)));
          float bayV = hbH1(vec2(floor(rb), floor(id.y / 3.0)) * 0.61 + 5.0), flV = hbH1(vec2(id.y, 4.4));
          vec3 gbase = mix(base, vec3(0.34, 0.43, 0.52), 0.88 * masonry); // stone towers: grey-blue panes, not panes in the colour of the stone
          vec3 glass = gbase * (0.38 + 0.06 * pv + 0.09 * bayV + 0.06 * flV) * (1.0 - 0.5 * below);
          if (masonry > 0.5 && far < 1.0) {
            vec2 wq = vec2((f.x - mvw) / (1.0 - mvw), (f.y - sw) / (1.0 - sw)); // 0..1 inside the opening
            vec2 wm = wq * vec2(mw * (1.0 - mvw), fh * (1.0 - sw)), we = hbFw * vec2(mw, fh);
            float shd = max(1.0 - smoothstep(0.0, 0.5, (1.0 - wq.y) * fh * (1.0 - sw)), 0.7 * (1.0 - smoothstep(0.0, 0.16, wm.x)));   // lintel and jamb shade: the glass sits back
            float bar = max(1.0 - smoothstep(0.035, 0.035 + we.x, abs(wq.x - 0.5) * mw * (1.0 - mvw)), 1.0 - smoothstep(0.035, 0.035 + we.y, abs(wq.y - 0.62) * fh * (1.0 - sw)));
            glass = mix(glass, glass * (1.0 - 0.6 * shd), 1.0 - far);
            glass = mix(glass, vec3(0.2, 0.18, 0.15), bar * 0.85 * (1.0 - far));
          }
          glass = mix(glass, base * 0.13 * (0.7 + 0.6 * step(0.5, fract(vHbW.y * 2.5)) * (1.0 - far)), plant * 0.85);
          vec3 solidC = mix(mix(base * 0.75 + 0.12, base * 1.15 + 0.1, rib), base * (0.82 + 0.22 * hbN2(vec2(along * 1.7, vHbW.y * 0.45)) + 0.08 * hbN2(vHbW.xy * 6.0)) * (spandrel > mull ? 0.86 : 1.0), masonry);
          diffuseColor.rgb = vert > 0.5 ? mix(glass, solidC, frame) : base * 0.7;
          hbRough = vert > 0.5 ? mix(mix(0.08 + 0.08 * pv, 0.22, masonry), 0.5, frame) : 0.8;
          hbMetal = vert > 0.5 ? mix(mix(0.88, 0.3, masonry), 0.3, frame) : 0.1;
          far = max(smoothstep(0.25, 1.2, max(hbFw.x, hbFw.y)), smoothstep(140.0, 420.0, length(cameraPosition - vHbW)));
          // Whole floors decide: dark floors stay dark, lit floors mostly glow with
          // a few dim or dark panes inside them. Brightness and warm / cool tint
          // vary continuously, and no pane is ever pure white.
          vec2 towerSeed = floor(vHbW.xz / 41.0);
          float occ = 0.03 + 0.9 * smoothstep(0.35, 0.65, hbH1(vec2(id.y, 7.3) + towerSeed * 0.37));
          float grp = hbH1(vec2(floor(rb), id.y) * 1.37 + 11.1); // four panes = one office: they are lit together, so the wall reads as floors and not as a chequer
          float winLit = smoothstep(1.0 - occ, 1.0 - occ + 0.35, grp);
          float bright = 0.42 + 0.3 * hbH1(vec2(floor(rb), id.y) * 2.31 + 5.7) + 0.1 * hbH1(id * 2.31 + 5.7);
          float soft = 0.75 + 0.25 * hbN2(vec2(along * 0.12, vHbW.y * 0.06));
          float lit = mix(winLit * bright * soft, 0.02 + 0.42 * occ * (0.25 + 1.1 * hbH1(vec2(floor(rb), id.y) * 0.77 + towerSeed)), far) * (1.0 - frame) * vert * (1.0 - plant);
          float coolMix = pow(hbH1(vec2(floor(id.y / 2.0), 2.9) + towerSeed), 2.0) * 0.5; // colour of the light per pair of storeys
          vec3 wc = mix(vec3(0.95, 0.66, 0.38), vec3(0.58, 0.72, 0.92), mix(coolMix, 0.28, far));
          hbWin = wc * lit * mix(1.0, 0.8, plain);
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hbRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = hbMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hbWin * uNight * smoothstep(0.12, 0.7, uNight);');
  });
}
function glowMatV(): THREE.MeshStandardMaterial {
  return hook(mats.unique({ vertexColors: true, roughness: 0.4, color: 0x606060 }), 'hero-glow-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * (0.08 + 3.4 * uNight);');
  });
}
/** Sweeping searchlight beam (additive cone, rotates in the vertex shader; night only). */
function searchlight(apex: THREE.Vector3): THREE.Mesh {
  const L = 520, g = new THREE.CylinderGeometry(9, 0.6, L, 16, 1, true).translate(0, L / 2, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uNight: globalUniforms.uNight, uTime: globalUniforms.uTime },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `uniform float uTime; varying float vT; varying vec3 vN; varying vec3 vV;
      void main(){ vT = position.y / ${L.toFixed(1)};
        float a = uTime * 0.45, t = 0.62;
        mat3 tilt = mat3(1.0, 0.0, 0.0, 0.0, cos(t), sin(t), 0.0, -sin(t), cos(t));
        mat3 spin = mat3(cos(a), 0.0, -sin(a), 0.0, 1.0, 0.0, sin(a), 0.0, cos(a));
        vec3 p = spin * (tilt * position);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vN = normalize(normalMatrix * (spin * (tilt * normal))); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uNight; varying float vT; varying vec3 vN; varying vec3 vV;
      void main(){ float edge = pow(abs(dot(vN, vV)), 1.6);
        float a = (1.0 - vT) * (1.0 - vT) * edge * 0.55 * uNight;
        gl_FragColor = vec4(vec3(1.0, 0.95, 0.8) * a, 1.0); }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.position.copy(apex); m.frustumCulled = false; m.name = 'hero-searchlight'; m.renderOrder = 3;
  return m;
}

/** Builds the hero towers. Appends colliders' footprints to `buildings`, names to `landmarks`; returns roof spots. */
export function buildSkyline(group: THREE.Group, world: RAPIER.World, specs: HeroSpec[], buildings: Building[], landmarks: Landmark[]): HeroRoof[] {
  const B = new Buckets(world, buildings);
  const roofs: HeroRoof[] = [];
  let apex: THREE.Vector3 | null = null;
  for (const s of specs) {
    let roof: HeroRoof;
    switch (s.kind) {
      case 'spire': roof = spire(B, s); break;
      case 'halo': roof = halo(B, s); break;
      case 'deco': roof = deco(B, s); break;
      case 'helix': roof = helix(B, s); break;
      case 'twins': roof = twins(B, s); break;
      case 'lattice': roof = lattice(B, s); break;
      default: { const r = pyramid(B, s); roof = r.roof; apex = r.apex; }
    }
    roofs.push(roof);
    landmarks.push({ name: s.name, position: new THREE.Vector3(s.x, roof.roofY, s.z) });
  }
  const add = (geos: THREE.BufferGeometry[], mat: THREE.Material, name: string, shadow: boolean) => {
    if (!geos.length) return;
    const m = new THREE.Mesh(mergeGeos(geos, true), mat);
    m.name = name; m.castShadow = shadow; m.receiveShadow = shadow;
    group.add(m);
  };
  add(B.glass, facadeMat(), 'hero-facades', true);
  add(B.struct, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }), 'hero-structure', true);
  add(B.glow, glowMatV(), 'hero-lights', false);
  // roofs: matte (non-metal) so dark membranes / paint read dark under a bright sky, weathered + membrane seams
  add(B.roof, hook(mats.unique({ vertexColors: true, roughness: 0.88, metalness: 0.04 }), 'hero-roof-v1', baseHook, (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      if (vHbN.y > 0.9 && vColor.r < 0.25 && abs(vColor.r - vColor.b) < 0.04) { // membrane only: lap seams every 1.1 m + ponding stains
        float sm = 1.0 - smoothstep(0.0, 0.04, abs(fract(vHbW.x / 1.1) - 0.5) - 0.46);
        diffuseColor.rgb *= 1.0 - 0.25 * sm - 0.18 * smoothstep(0.55, 0.8, hbN2(vHbW.xz * 0.3)); }`);
  }, weatherHook({ amt: 0.2, streak: 0.12 })), 'hero-roofs', true);
  if (apex) group.add(searchlight(apex));
  addBeacons(group, 'hero-aviation-lights', B.beacons, B.ph);
  return roofs;
}
