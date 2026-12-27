/**
 * Outskirts dressing: pine forest, field trees, bushes, boulders, desert scrub, vineyard rows and field fences.
 * At rest only field fences and hedgerows: no barns or hay bales here (the farmsteads, their yard fences and
 * barn-side bales belong to RuralFarm only), road fences run on one side of a road and keep clear of farmstead
 * pads. One shared vertex-colour material for all standing dressing (rocks, vines, fences, bushes, scrub and
 * the untextured tree forms), plus one leaf-card material each for pines and broadleafs: 3 materials total.
 * Instanced in chunks, distance culled by Materials.updateDistanceCull (rural-* view distances are all
 * >= 380 m, so nothing is hidden within 60 m of the camera); there is no per-frame dressing loop.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Rng } from './Layout';
import { conesLod, bakeColors, boxesLod } from './LodGeo';
import { RURAL_EXTENT as EXT, CELL, NS, QUARRY, VINEYARD, FARM, PADS, VILLAGE_Z, GAS, inRural, farmMask, desertMask, forestMask, lakeE } from './RuralLayout';
import { inClearing } from './Clearings';
import { buildFarTrees } from './FarDress';
import { sampleH, sampleW, RDIST, ROADW, GRADED, sideNormal } from './Heightfield';
import { addChunked, mat4, mergeGeos, tint, xf, hook, baseHook, nightGroundHook } from './Materials';

/** Standard material that follows the rural night grading (dark blue-grey at night). */
export const nightMat = (o: THREE.MeshStandardMaterialParameters) => hook(new THREE.MeshStandardMaterial(o), 'rural-night-v2', baseHook, nightGroundHook(0.5, 0.6));
import type { RuralCtx } from './RuralWorld';
import { cityArt } from './CityArt';
import { leafTexture, leafCardHook } from './TreeArt';
import { pine, pineTexture } from './PineArt';
import { wholeTree, bush as leafBush } from './TreeKinds';

/** leaf cards with the rural night grading (TreeArt.ts; off with ?leaves=0) */
const leafNight = (map = leafTexture()) => hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, map, alphaTest: 0.4, side: THREE.DoubleSide }), 'rural-leaf-v1', baseHook, nightGroundHook(0.5, 0.6), leafCardHook);

const BIG = 512;

function rdist(x: number, z: number) {
  const ix = Math.round((x + EXT) / CELL), iz = Math.round((z + EXT) / CELL);
  if (ix < 0 || iz < 0 || ix >= NS || iz >= NS) return 255;
  return RDIST[iz * NS + ix];
}
function slopeAt(x: number, z: number) {
  const dx = sampleH(x + 2, z) - sampleH(x - 2, z), dz = sampleH(x, z + 2) - sampleH(x, z - 2);
  return Math.hypot(dx, dz) / 4;
}
const inPad = (x: number, z: number, m: number) => PADS.some((p) => (p.round ? Math.hypot(x - p.x, z - p.z) < p.hx + m : Math.abs(x - p.x) < p.hx + m && Math.abs(z - p.z) < p.hz + m));
const inVillage = (x: number, z: number) => x > 960 && x < 1240 && Math.abs(z - VILLAGE_Z) < 70;
const inGas = (x: number, z: number) => Math.abs(x - GAS.x) < GAS.w / 2 + 14 && Math.abs(z - GAS.z) < GAS.d / 2 + 14;

/** Jittered-grid scatter over the rural region. accept(x, z, h) returns a probability 0..1. */
function scatter(R: Rng, step: number, accept: (x: number, z: number, h: number) => number, emit: (x: number, z: number, h: number) => void) {
  for (let z = -EXT + step / 2; z < EXT; z += step) for (let x = -EXT + step / 2; x < EXT; x += step) {
    const px = x + (R() - 0.5) * step * 0.9, pz = z + (R() - 0.5) * step * 0.9;
    const r = R();
    if (!inRural(px, pz) || Math.max(Math.abs(px), Math.abs(pz)) > EXT - 30) continue;
    const h = sampleH(px, pz);
    if (h < 1.2) continue;
    if (r < accept(px, pz, h)) emit(px, pz, h);
  }
}
const clear = (x: number, z: number, roadM: number) =>
  rdist(x, z) > roadM && lakeE(x, z) > 1.14 && Math.hypot(x - QUARRY.x, z - QUARRY.z) > QUARRY.r + 18 && !inPad(x, z, 8) && !inVillage(x, z) && !inGas(x, z) && !inClearing(x, z);

function pineGeo(): THREE.BufferGeometry {
  const parts = [tint(xf(new THREE.CylinderGeometry(0.16, 0.28, 3.4, 5, 1, true), 0, 1.7, 0), 0x4a3526)];
  const tiers: [number, number, number][] = [[2.4, 2.6, 4.6], [2.0, 5.0, 4.0], [1.45, 7.2, 3.4], [0.85, 9.2, 2.6]];
  tiers.forEach(([r, y, h], i) => parts.push(tint(xf(new THREE.ConeGeometry(r * 1.1, h, 7, 1, true), 0, y + h / 2 - 0.4, 0, i * 0.7), i % 2 ? 0x2b4a2c : 0x26432a)));
  return mergeGeos(parts, true);
}
function broadleafGeo(): THREE.BufferGeometry {
  const crown = new THREE.IcosahedronGeometry(2.6, 1);
  const p = crown.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); const k = 1 + 0.16 * Math.sin(x * 2.1 + z * 1.3) * Math.cos(y * 1.7); p.setXYZ(i, x * k, y * k * 0.85, z * k); }
  return mergeGeos([tint(xf(new THREE.CylinderGeometry(0.18, 0.3, 3.2, 6), 0, 1.6, 0), 0x50392a), tint(xf(crown, 0, 4.6, 0), 0x3f6a30)], true);
}
/** broadleaf stand-in: open n-gon trunk + w x h ellipsoid crown, colours baked from the full tree */
function broadleafLod(full: THREE.BufferGeometry, ts: number, w: number, h: number): THREE.BufferGeometry {
  const crown = new THREE.SphereGeometry(2.75, w, h).scale(1, 0.85, 1).translate(0, 4.6, 0);
  const parts = ts ? [new THREE.CylinderGeometry(0.18, 0.3, 3.2, ts, 1, true).translate(0, 1.6, 0), crown] : [crown];
  return bakeColors(mergeGeos(parts.map((g) => { g.deleteAttribute('uv'); return g; })), full);
}
function rockGeo(R: Rng): THREE.BufferGeometry {
  const g = new THREE.DodecahedronGeometry(1, 0).toNonIndexed();
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const seen = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let k = seen.get(key); if (k === undefined) { k = 0.75 + R() * 0.5; seen.set(key, k); }
    p.setXYZ(i, p.getX(i) * k * 1.2, p.getY(i) * k * 0.7, p.getZ(i) * k);
  }
  g.computeVertexNormals();
  return tint(g, 0x8a8178);
}

export function buildRuralDressing(c: RuralCtx, R: Rng) {
  const col = (base: number, v: number) => new THREE.Color(base).offsetHSL((R() - 0.5) * 0.04, (R() - 0.5) * v, (R() - 0.5) * v);
  const stats: Record<string, number> = {};
  const collide = (x: number, y: number, z: number, hh: number, r: number) =>
    c.world.createCollider(RAPIER.ColliderDesc.cylinder(hh, r).setTranslation(x, y + hh, z));

  // ---- pines ----
  const pines: THREE.Matrix4[] = [], pineC: THREE.Color[] = [];
  scatter(R, 11, (x, z, h) => clear(x, z, 7) && slopeAt(x, z) < 0.8 ? forestMask(x, z, h) * 0.95 + 0.04 * (h > 30 && h < 200 ? 1 : 0) : 0, (x, z, h) => {
    const s = 0.85 + R() * 0.7;
    pines.push(mat4(x, h - 0.3, z, R() * 6.28, s * (0.9 + R() * 0.2), s, s * (0.9 + R() * 0.2)));
    pineC.push(col(0xffffff, 0.12));
    if (rdist(x, z) < 30) collide(x, h, z, 3, 0.3 * s);
  });
  const cards = cityArt.leaves;
  // The one shared standing material: every vertex-coloured dressing part below uses it.
  const standMat = nightMat({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });
  const pineMat = cards ? leafNight(pineTexture()) : standMat;
  // distance LODs: 38-tri tiered pine near, two stacked 5-sided cones (10 tris) to 420 m, a 3-sided cone (3 tris) beyond
  // with leaf cards (PineArt.ts): 140 -> 72 beyond 60 m -> 20 beyond 170 m (one tier less than before: fewer meshes in the scene)
  const pg = cards ? pine(9, 8, 7) : pineGeo();
  const pineLod = cards ? { at: [60, 170], tiers: [{ geo: pine(6, 5, 5) }, { geo: pine(0, 0, 5) }] } : {
    at: [170, 420],
    tiers: [{ geo: conesLod(pg, [[2.7, 2.1, 5.6], [1.75, 6.1, 5.4]], 5) }, { geo: conesLod(pg, [[2.6, 2.1, 9.6]], 3), shadow: 'none' as const }],
  };
  addChunked(c.group, 'rural-pine', pg, pineMat, pines, pineC, 'cast', 128, pineLod);
  stats.pines = pines.length;

  // ---- field / hedgerow broadleaf trees (farm edges, village, lowland) ----
  const trees: THREE.Matrix4[] = [], treeC: THREE.Color[] = [];
  scatter(R, 26, (x, z, h) => (clear(x, z, 6) || inVillage(x, z) && rdist(x, z) > 9 && Math.abs(z - VILLAGE_Z) > 24) && h < 120 && desertMask(x, z) < 0.3 ? 0.08 + 0.35 * farmMask(x, z) * (Math.abs(((x - FARM.x0) % 92 + 92) % 92 - 46) > 42 ? 1 : 0.1) + (inVillage(x, z) ? 0.4 : 0) : 0, (x, z, h) => {
    const s = 0.8 + R() * 0.6;
    trees.push(mat4(x, h - 0.2, z, R() * 6.28, s));
    treeC.push(col(0xffffff, 0.2));
    if (rdist(x, z) < 30) collide(x, h, z, 2.5, 0.3 * s);
  });
  // distance LODs (128 m chunks): 104 tris -> 3-sided trunk + 6x4 crown (~40) beyond 170 m -> 4x3 crown (16, no shadow) beyond 420 m
  const blG = cards ? wholeTree('wide', 0.75, 6, [0.24, 0.36, 0.13]) : broadleafGeo(), leafMat = cards ? leafNight() : standMat, leafLod = {
    at: [cards ? 100 : 170, 420], tiers: [{ geo: cards ? wholeTree('wide', 0.13, 3, [0.24, 0.36, 0.13]) : broadleafLod(blG, 3, 6, 4) }, { geo: broadleafLod(blG, 0, 4, 3), shadow: 'none' as const }],
  };
  addChunked(c.group, 'rural-tree', blG, leafMat, trees, treeC, 'cast', 128, leafLod);
  buildFarTrees(c.group, { geo: pg, mat: pineMat, lod: pineLod }, { geo: blG, mat: leafMat, lod: leafLod });
  stats.trees = trees.length;

  // ---- bushes (green lowland) + dry scrub (desert) ----
  const bush: THREE.Matrix4[] = [], bushC: THREE.Color[] = [], scrub: THREE.Matrix4[] = [];
  scatter(R, 16, (x, z, h) => clear(x, z, 4) && h < 200 ? 0.45 * (1 - farmMask(x, z)) * (1 - desertMask(x, z)) : 0, (x, z, h) => {
    const s = 0.6 + R() * 0.9;
    bush.push(mat4(x, h - 0.15, z, R() * 6.28, s * 1.3, s * 0.8, s));
    bushC.push(col(0x6a8a48, 0.25));
  });
  scatter(R, 14, (x, z) => clear(x, z, 3) ? desertMask(x, z) * 0.7 : 0, (x, z, h) => {
    const s = 0.4 + R() * 0.7;
    scrub.push(mat4(x, h - 0.1, z, R() * 6.28, s * 1.4, s * 0.7, s * 1.2));
  });
  const blob = new THREE.IcosahedronGeometry(1, 0); blob.translate(0, 0.6, 0);
  if (cards) { // leaves near, the plain lump (in the same material) from ~110 m
    const far = blob.clone(), n = far.attributes.position.count; far.deleteAttribute('uv'); far.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).fill(1.35), 3));
    addChunked(c.group, 'rural-bush', leafBush(7, 0.7).translate(0, 0.25, 0), leafMat, bush, bushC, 'none', 128, { at: [110], tiers: [{ geo: far, shadow: 'none' }] });
  } else addChunked(c.group, 'rural-bush', tint(blob, 0xffffff), standMat, bush, bushC, 'none', BIG);
  addChunked(c.group, 'rural-scrub', tint(blob.clone(), 0x8a7a52), standMat, scrub, undefined, 'none', BIG);
  stats.bushes = bush.length; stats.scrub = scrub.length;

  // ---- boulders: desert, high mountain, quarry rim ----
  const rocks: THREE.Matrix4[] = [], rockC: THREE.Color[] = [];
  scatter(R, 20, (x, z, h) => {
    if (rdist(x, z) < 6 || lakeE(x, z) < 1.1 || inPad(x, z, 6) || inVillage(x, z) || inGas(x, z)) return 0;
    const qr = Math.hypot(x - QUARRY.x, z - QUARRY.z);
    return 0.22 * desertMask(x, z) + (h > 140 ? 0.25 : 0) + (qr > QUARRY.r - 10 && qr < QUARRY.r + 40 ? 0.35 : 0) + 0.02;
  }, (x, z, h) => {
    const s = 0.5 + Math.pow(R(), 2.2) * 3.5;
    rocks.push(mat4(x, h - s * 0.25, z, R() * 6.28, s, s, s, (R() - 0.5) * 0.4, (R() - 0.5) * 0.4));
    rockC.push(col(desertMask(x, z) > 0.5 ? 0xd8b89a : 0xffffff, 0.08));
    if (s > 1.6 && rdist(x, z) < 30) c.world.createCollider(RAPIER.ColliderDesc.ball(s * 0.8).setTranslation(x, h + s * 0.15, z));
  });
  addChunked(c.group, 'rural-rock', rockGeo(R), standMat, rocks, rockC, 'cast', BIG);
  stats.rocks = rocks.length;

  // ---- vineyard: trellis hedge rows along x ----
  const vines: THREE.Matrix4[] = [];
  for (let z = VINEYARD.z0; z <= VINEYARD.z1; z += 3.2) for (let x = VINEYARD.x0; x < VINEYARD.x1; x += 8) {
    const mx = x + 4;
    if (rdist(mx, z) < 5) continue;
    const y0 = sampleH(x, z), y1 = sampleH(x + 8, z);
    vines.push(mat4(mx, (y0 + y1) / 2, z, 0, 8.05, 1, 1, 0, Math.atan2(y1 - y0, 8)));
  }
  const vineGeo = mergeGeos([
    tint(xf(new THREE.BoxGeometry(1, 1.0, 0.7), 0, 0.95, 0), 0x3d5e2a),
    tint(xf(new THREE.BoxGeometry(0.012, 1.7, 0.08), -0.5, 0.85, 0), 0x6a5038),
  ], true);
  // far tier beyond 150 m: the foliage block only (12 tris vs 24), 128 m chunks
  addChunked(c.group, 'rural-vine', vineGeo, standMat, vines, undefined, 'cast', 128, { at: [150], tiers: [{ geo: boxesLod([[1, 1.0, 0.7, 0, 0.95, 0, 0x3d5e2a]]) }] });
  stats.vines = vines.length;
  c.pois.push({ name: 'Copperleaf Vineyard', x: (VINEYARD.x0 + VINEYARD.x1) / 2, z: (VINEYARD.z0 + VINEYARD.z1) / 2, kind: 'vineyard' });

  // ---- fences: post-and-rail along roads through farmland + around the vineyard ----
  const fences: THREE.Matrix4[] = [];
  const fenceSeg = (ax: number, az: number, bx: number, bz: number) => {
    const ya = sampleH(ax, az), yb = sampleH(bx, bz), len = Math.hypot(bx - ax, bz - az);
    fences.push(mat4(ax, ya, az, Math.atan2(-(bz - az), bx - ax), len, 1, 1, 0, Math.atan2(yb - ya, len)));
  };
  for (const g of GRADED) {
    if (g.def.kind === 'highway' || g.def.kind === 'mountain') continue;
    // one side only: a second fence on the far side doubled the field fences
    for (const side of [-1]) for (let i = 0; i + 1 < g.pts.length; i++) {
      const off = side * (g.def.half + 4);
      const a = g.pts[i], b = g.pts[i + 1];
      const [nx, nz] = sideNormal(b[0] - a[0], b[1] - a[1]);
      const ax = a[0] + nx * off, az = a[1] + nz * off, bx = b[0] + nx * off, bz = b[1] + nz * off;
      if (farmMask(ax, az) < 0.6 || rdist(ax, az) < 2 || inVillage(ax, az) || inGas(ax, az) || inPad(ax, az, 2) || inPad(bx, bz, 2)) continue;
      if (sampleW(ROADW, ax, az) > 0.3) continue;
      fenceSeg(ax, az, bx, bz);
    }
  }
  const V = VINEYARD, m = 4;
  for (const [ax, az, bx, bz] of [[V.x0 - m, V.z0 - m, V.x1 + m, V.z0 - m], [V.x1 + m, V.z0 - m, V.x1 + m, V.z1 + m], [V.x1 + m, V.z1 + m, V.x0 - m, V.z1 + m], [V.x0 - m, V.z1 + m, V.x0 - m, V.z0 - m]]) {
    const L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / 3);
    for (let k = 0; k < n; k++) {
      const t0 = k / n, t1 = (k + 1) / n, x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0;
      if (rdist(x0, z0) < 3) continue;
      fenceSeg(x0, z0, ax + (bx - ax) * t1, az + (bz - az) * t1);
    }
  }
  const fenceGeo = mergeGeos([
    tint(xf(new THREE.BoxGeometry(0.04, 1.2, 0.12), 0, 0.6, 0), 0x8a6a4a),
    tint(xf(new THREE.BoxGeometry(1, 0.1, 0.05), 0.5, 0.95, 0), 0x8a6a4a),
    tint(xf(new THREE.BoxGeometry(1, 0.1, 0.05), 0.5, 0.5, 0), 0x8a6a4a),
  ], true);
  addChunked(c.group, 'rural-fence', fenceGeo, standMat, fences, undefined, 'none', BIG);
  stats.fences = fences.length;

  // No hay bales here: RuralFarm already stacks bales by each barn, so a second
  // field scatter only duplicated them. Field dressing at rest is fences only.
  c.pois.push({ name: 'Harrow Fields', x: (FARM.x0 + FARM.x1) / 2, z: 0, kind: 'farm' });
  return stats;
}
