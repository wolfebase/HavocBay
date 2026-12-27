/**
 * Countryside life: timber power lines along the paved rural roads (poles, crossarms, insulators, pole transformers,
 * sagging conductors) and reflective roadside signs (guide / service / regulatory / warning, original brands).
 * Farmsteads live in RuralFarm.ts.
 * Poles + wires: one merged non-casting mesh per 256 m chunk (DressKit, culled at 520 m); signs: one instanced draw.
 * Own RNGs: the main rural sequence is unchanged.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { rng, SEA } from './Layout';
import { sampleH, GRADED, sideNormal } from './Heightfield';
import { PADS } from './RuralLayout';
import { airstripClear } from './IslandLayout';
import { distTo } from './RuralRoads';
import { DressKit, dressMaterial } from './DressKit';
import { canvasTex, hook, baseHook } from './Materials';
import type { RuralCtx } from './RuralWorld';

const inPad = (x: number, z: number, m: number) => PADS.some((p) => (p.round ? Math.hypot(x - p.x, z - p.z) < p.hx + m : Math.abs(x - p.x) < p.hx + m && Math.abs(z - p.z) < p.hz + m));
const inCity = (x: number, z: number) => Math.abs(x) < 575 && Math.abs(z) < 575;
const TIMBER = 0x5a4632, STEEL = 0x6a6e72, PORCELAIN = 0x8a9a8c, WIRE = 0x1c1c1e;

/** Is a roadside point usable (on the ground near the road surface, clear of other roads, pads, the runway, water)? */
function spotOk(g: (typeof GRADED)[number], i: number, x: number, z: number, h: number) {
  if (inCity(x, z) || airstripClear(x, z) || inPad(x, z, 4) || h < SEA + 1.2) return false;
  if (Math.abs(g.y[i] - h) > 2.5) return false; // embankment / cut / bridge: skip
  return !GRADED.some((o) => o !== g && distTo(o, x, z) < o.def.half + 4);
}

export function buildCountry(c: RuralCtx) {
  const k = new DressKit(256);
  const poles = powerLines(c, k);
  const signs = roadSigns(c, k);
  const verts = k.flush(c.group, 'rural-power', dressMaterial(), 520, false);
  return { poles, signs, verts };
}

function powerLines(c: RuralCtx, k: DressKit) {
  let n = 0;
  for (const g of GRADED) {
    const kind = g.def.kind;
    if (kind === 'dirt' || /bridge/i.test(g.def.name)) continue;
    const p = g.pts, STEP = 11, lat = g.def.half + (kind === 'highway' ? 7 : 5);
    let prev: THREE.Vector3[] | null = null, prevI = -999, m = 0;
    for (let i = 3; i < p.length - 3; i += STEP) {
      const a = p[i - 1], b = p[i + 1];
      const [nx, nz] = sideNormal(b[0] - a[0], b[1] - a[1]);
      const x = p[i][0] + nx * lat, z = p[i][1] + nz * lat, h = sampleH(x, z);
      if (!spotOk(g, i, x, z, h)) { prev = null; continue; }
      const yaw = Math.atan2(-nz, nx); // crossarm along the road normal
      k.prism(x, h - 0.3, z, 0.14, 10.4, TIMBER, 6);
      k.boxC(x, h + 9.45, z, 2.5, 0.13, 0.13, TIMBER, yaw);
      k.boxC(x + nx * 0.55, h + 9.0, z + nz * 0.55, 0.06, 0.9, 0.06, STEEL, yaw, 0, 0.9);   // arm braces
      k.boxC(x - nx * 0.55, h + 9.0, z - nz * 0.55, 0.06, 0.9, 0.06, STEEL, yaw, 0, -0.9);
      const att: THREE.Vector3[] = [];
      for (const o of [-1.1, 1.1]) { k.prism(x + nx * o, h + 9.51, z + nz * o, 0.06, 0.22, PORCELAIN, 5); att.push(new THREE.Vector3(x + nx * o, h + 9.7, z + nz * o)); }
      k.prism(x, h + 10.1, z, 0.06, 0.22, PORCELAIN, 5); att.push(new THREE.Vector3(x, h + 10.3, z));
      if (++m % 6 === 0) { k.prism(x - nx * 0.42, h + 7.3, z - nz * 0.42, 0.3, 0.95, 0x7a7e80, 8); k.boxC(x - nx * 0.25, h + 7.7, z - nz * 0.25, 0.3, 0.08, 0.08, STEEL, yaw); }
      c.world.createCollider(RAPIER.ColliderDesc.cylinder(5, 0.16).setTranslation(x, h + 4.7, z));
      if (prev && i - prevI === STEP) for (let w = 0; w < 3; w++) wire(k, prev[w], att[w]);
      prev = att; prevI = i; n++;
    }
  }
  return n;
}

/** Catenary-ish conductor: 5 straight segments with a sag that grows with the span. */
function wire(k: DressKit, A: THREE.Vector3, B: THREE.Vector3) {
  const span = A.distanceTo(B), sag = 0.35 + span * 0.012, N = 5;
  let px = A.x, py = A.y, pz = A.z;
  for (let s = 1; s <= N; s++) {
    const t = s / N, x = A.x + (B.x - A.x) * t, z = A.z + (B.z - A.z) * t, y = A.y + (B.y - A.y) * t - sag * 4 * t * (1 - t);
    const dx = x - px, dy = y - py, dz = z - pz, hz = Math.hypot(dx, dz), len = Math.hypot(hz, dy);
    k.boxC((x + px) / 2, (y + py) / 2, (z + pz) / 2, 0.035, 0.035, len + 0.02, WIRE, Math.atan2(dx, dz), -Math.atan2(dy, hz), 0, 0, 15);
    px = x; py = y; pz = z;
  }
}

// ------------------------------------------------------------------ roadside signs
const SIGNS: ((g: CanvasRenderingContext2D, W: number, H: number) => void)[] = [
  (g, W, H) => { plate(g, W, H, '#f4f4ee', '#111'); txt(g, 'SPEED', W / 2, H * 0.26, 54, '#111'); txt(g, 'LIMIT', W / 2, H * 0.48, 54, '#111'); txt(g, '55', W / 2, H * 0.8, 92, '#111'); },
  (g, W, H) => { plate(g, W, H, '#1d4f9a', '#f2f2ea'); txt(g, 'GULLWING FUEL', W / 2, H * 0.38, 52, '#f2f2ea'); txt(g, 'NEXT RIGHT  \u2192', W / 2, H * 0.72, 40, '#ffd23a'); },
  (g, W, H) => { plate(g, W, H, '#b0182a', '#fff4d6'); txt(g, 'STARLITE DINER', W / 2, H * 0.38, 52, '#fff4d6'); txt(g, 'PIE \u00b7 COFFEE \u00b7 24 HRS', W / 2, H * 0.72, 36, '#ffd23a'); },
  (g, W, H) => { plate(g, W, H, '#f0e2c0', '#5a3a1a'); txt(g, 'FRESH PEACHES', W / 2, H * 0.38, 50, '#a0301a'); txt(g, 'LARKIN FARM  1 MI', W / 2, H * 0.72, 38, '#3a2a1a'); },
  (g, W, H) => { plate(g, W, H, '#0d5a34', '#f2f2ea'); txt(g, 'SANDPIPER   3', W / 2, H * 0.38, 50, '#f2f2ea'); txt(g, 'CAPE LIGHT   7', W / 2, H * 0.72, 50, '#f2f2ea'); },
  (g, W, H) => { plate(g, W, H, '#5a3a22', '#f0e6d0'); txt(g, 'MOUNT HAVOC', W / 2, H * 0.38, 52, '#f0e6d0'); txt(g, 'SUMMIT  4', W / 2, H * 0.72, 44, '#f0e6d0'); },
  (g, W, H) => { plate(g, W, H, '#5a3a22', '#f0e6d0'); txt(g, 'GREYSTONE DAM', W / 2, H * 0.38, 50, '#f0e6d0'); txt(g, 'RESERVOIR \u00b7 PICNIC', W / 2, H * 0.72, 38, '#f0e6d0'); },
  (g, W, H) => { plate(g, W, H, '#f2c230', '#111'); txt(g, 'DEER', W / 2, H * 0.38, 64, '#111'); txt(g, 'CROSSING', W / 2, H * 0.72, 52, '#111'); },
];
function plate(g: CanvasRenderingContext2D, W: number, H: number, bg: string, fg: string) {
  g.fillStyle = bg; g.fillRect(0, 0, W, H); g.strokeStyle = fg; g.lineWidth = 8; g.strokeRect(10, 10, W - 20, H - 20);
}
function txt(g: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, col: string) {
  g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `bold ${px}px "Arial Narrow", Arial, sans-serif`; g.fillText(s, x, y, 470);
}

function roadSigns(c: RuralCtx, k: DressKit) {
  const R = rng(0x516a), M: THREE.Matrix4[] = [], slot: number[] = [];
  const special: Record<string, number> = { 'Mount Havoc Road': 5, 'Reservoir Road': 6, 'Sandpiper Lane': 4 };
  const cycle = [0, 7, 1, 2, 3, 4];
  for (const g of GRADED) {
    if (g.def.kind === 'dirt' || /bridge/i.test(g.def.name)) continue;
    const p = g.pts, every = 150, lat = g.def.half + 2.6; // ~600 m apart (4 m samples)
    for (let i = 20 + Math.floor(R() * 40), j = 0; i < p.length - 4; i += every, j++) {
      const a = p[i - 1], b = p[i + 1], tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1;
      const [nx, nz] = sideNormal(tx, tz);
      const x = p[i][0] + nx * lat, z = p[i][1] + nz * lat, h = sampleH(x, z);
      if (!spotOk(g, i, x, z, h)) continue;
      const s = j % 2 === 0 && special[g.def.name] !== undefined ? special[g.def.name] : cycle[(j + Math.floor(R() * 6)) % cycle.length];
      const yaw = Math.atan2(-tx / tl, -tz / tl); // face traffic approaching from lower i
      M.push(new THREE.Matrix4().compose(new THREE.Vector3(x, h + 2.35, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1)));
      slot.push(s);
      const ox = Math.cos(yaw), oz = -Math.sin(yaw);
      for (const o of [-0.85, 0.85]) k.boxC(x + ox * o - (tx / tl) * 0.06, h - 0.2, z + oz * o - (tz / tl) * 0.06, 0.09, 3.2, 0.09, 0x8a8f94, yaw);
      k.boxC(x + (tx / tl) * 0.045, h + 2.35, z + (tz / tl) * 0.045, 2.42, 1.22, 0.04, 0x3a3d40, yaw);   // grey back plate
      c.world.createCollider(RAPIER.ColliderDesc.cuboid(1.0, 1.5, 0.08).setTranslation(x, h + 1.5, z).setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }));
    }
  }
  if (!M.length) return 0;
  const W = 512, H = 256;
  const tex = canvasTex(W * 4, H * 2, (g) => SIGNS.forEach((f, i) => { g.save(); g.translate((i % 4) * W, Math.floor(i / 4) * H); f(g, W, H); g.restore(); }));
  const geo = new THREE.PlaneGeometry(2.4, 1.2);
  geo.setAttribute('aSlot', new THREE.InstancedBufferAttribute(new Float32Array(slot), 1));
  const mat = hook(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }), 'rural-road-signs-v1', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aSlot;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = (uv + vec2(mod(aSlot, 4.0), 1.0 - floor(aSlot / 4.0))) / vec2(4.0, 2.0);');
    // retro-reflective sheeting reads at night
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.2 * uNight;');
  });
  const mesh = new THREE.InstancedMesh(geo, mat, M.length);
  M.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.computeBoundingSphere(); mesh.name = 'rural-road-signs'; mesh.receiveShadow = true;
  c.group.add(mesh);
  return M.length;
}
