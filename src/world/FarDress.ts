import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { terrainHeight, rng } from './Layout';
import { forestMask, inRural } from './RuralLayout';
import { DIAG, rowsAlongX, sideNormal, type GradedRoad } from './Heightfield';
import { FC, FX0, FZ0, FNX, FNZ, FH, FPAD, FINE_CHUNKS, FAR_GRADED, fk, inFine, fineOn } from './FarFine';
import { inClearing } from './Clearings';
import { addChunked, mat4 } from './Materials';

/** Drawn ground, colliders and road surface of the building land (FarFine.ts), and its trees. */
export const farStats = { tris: 0, roadTris: 0, trees: 0, ms: 0 };

/** distance to the nearest far road, capped at 99 (25 m buckets) */
let near: Map<number, [number, number][]> | null = null;
function roadGap(x: number, z: number): number {
  if (!near) { near = new Map(); for (const g of FAR_GRADED) for (const p of g.pts) { const k = Math.floor(p[0] / 25) * 4096 + Math.floor(p[1] / 25); const l = near.get(k); if (l) l.push(p); else near.set(k, [p]); } }
  let d = 99; const a = Math.floor(x / 25), b = Math.floor(z / 25);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of near.get((a + i) * 4096 + b + j) ?? []) d = Math.min(d, Math.hypot(p[0] - x, p[1] - z));
  return d;
}

export function buildFineLand(group: THREE.Group, world: RAPIER.World, mat: THREE.MeshStandardMaterial) {
  const t0 = performance.now(), root = new THREE.Group(); root.name = 'far-land';
  for (const [x0, x1, z0, z1] of FINE_CHUNKS) {
    const i0 = Math.round((x0 - FX0) / FC), j0 = Math.round((z0 - FZ0) / FC), cols = Math.round((x1 - x0) / FC), rows = Math.round((z1 - z0) / FC), w = cols + 1, n = w * (rows + 1);
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), spl = new Uint8Array(n * 4), idx: number[] = [];
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
      const i = i0 + c, j = j0 + r, v = r * w + c, k = fk(i, j), x = FX0 + i * FC, z = FZ0 + j * FC, h = FH[k];
      pos[v * 3] = x; pos[v * 3 + 1] = h; pos[v * 3 + 2] = z;
      const l = i ? terrainHeight(x - FC, z) : h, e = i < FNX - 1 ? terrainHeight(x + FC, z) : h, u = j ? terrainHeight(x, z - FC) : h, d = j < FNZ - 1 ? terrainHeight(x, z + FC) : h;
      const nx = (l - e) / (2 * FC), nz = (u - d) / (2 * FC), q = Math.hypot(nx, 1, nz);
      nor[v * 3] = nx / q; nor[v * 3 + 1] = 1 / q; nor[v * 3 + 2] = nz / q;
      spl[v * 4 + 2] = Math.round(255 * forestMask(x, z, h) * (1 - FPAD[k])); // pine floor, as in the detailed map
    }
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const a = r * w + c, b = a + 1, d = a + w, e = d + 1;
      if (DIAG === 'main') idx.push(a, d, e, a, e, b); else idx.push(a, d, b, d, e, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); g.setAttribute('aSplat', new THREE.BufferAttribute(spl, 4, true));
    g.setIndex(idx); g.computeBoundingSphere();
    // landmark: FrameBudgetGovernor hides far meshes on a slow PC, and ground must never go
    const m = new THREE.Mesh(g, mat); m.name = 'far-land'; m.userData.landmark = true; m.receiveShadow = true; m.matrixAutoUpdate = false; root.add(m);
    farStats.tris += idx.length / 3;
    const T = rowsAlongX(), nr = T ? cols : rows, nc = T ? rows : cols, hs = new Float32Array((nr + 1) * (nc + 1));
    for (let c = 0; c <= nc; c++) for (let r = 0; r <= nr; r++) hs[r + c * (nr + 1)] = T ? FH[fk(i0 + r, j0 + c)] : FH[fk(i0 + c, j0 + r)];
    world.createCollider(RAPIER.ColliderDesc.heightfield(nr, nc, hs, { x: x1 - x0, y: 1, z: z1 - z0 }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES).setTranslation((x0 + x1) / 2, 0, (z0 + z1) / 2).setFriction(0.95));
  }
  // the same ground shader with its dirt colour: no new program, and the soft edge is the shader's own blend into the grass
  const dirt = mat.clone(); dirt.onBeforeCompile = mat.onBeforeCompile; dirt.customProgramCacheKey = mat.customProgramCacheKey;
  dirt.polygonOffset = true; dirt.polygonOffsetFactor = -2; dirt.polygonOffsetUnits = -4;
  for (const g of FAR_GRADED) for (let i = 0; i < g.pts.length - 1; i += 120) root.add(ribbon(g, i, Math.min(g.pts.length - 1, i + 120), dirt));
  group.add(root);
  farStats.ms = Math.round(performance.now() - t0);
}

const LATS = [-5.6, -3.3, 0, 3.3, 5.6], DIRT = [0, 255, 205, 255, 0], RISE = [-0.15, 0.06, 0.08, 0.06, -0.15];
function ribbon(g: GradedRoad, a: number, b: number, mat: THREE.Material): THREE.Mesh {
  const n = b - a + 1, w = LATS.length, pos = new Float32Array(n * w * 3), spl = new Uint8Array(n * w * 4), idx: number[] = [];
  for (let r = 0; r < n; r++) {
    const f = a + r, i = Math.min(b - 1, Math.floor(f)), t = f - i, p = g.pts[i], q = g.pts[i + 1], p0 = g.pts[Math.max(0, i - 1)], q1 = g.pts[Math.min(g.pts.length - 1, i + 2)];
    const [nx, nz] = sideNormal((q[0] - p0[0]) * (1 - t) + (q1[0] - p[0]) * t, (q[1] - p0[1]) * (1 - t) + (q1[1] - p[1]) * t);
    const cx = p[0] + (q[0] - p[0]) * t, cz = p[1] + (q[1] - p[1]) * t;
    for (let k = 0; k < w; k++) {
      const v = r * w + k, x = cx + nx * LATS[k], z = cz + nz * LATS[k];
      pos[v * 3] = x; pos[v * 3 + 1] = terrainHeight(x, z) + RISE[k]; pos[v * 3 + 2] = z; spl[v * 4] = DIRT[k];
      if (r && k) { const c = v - w; idx.push(c - 1, v - 1, c, v - 1, v, c); }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('aSplat', new THREE.BufferAttribute(spl, 4, true)); geo.setIndex(idx); geo.computeVertexNormals();
  const nr = geo.getAttribute('normal');
  if (nr.getY(w + 2) < 0) { for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; } geo.setIndex(idx); geo.computeVertexNormals(); }
  const m = new THREE.Mesh(geo, mat); m.name = 'far-road'; m.userData.landmark = true; m.receiveShadow = true; m.matrixAutoUpdate = false; farStats.roadTris += idx.length / 3;
  return m;
}

interface Kind { geo: THREE.BufferGeometry; mat: THREE.Material; lod: NonNullable<Parameters<typeof addChunked>[8]> }
/** Pines and field trees with the shapes, colours and forest rule of the detailed map; thinner, and none on pads, roads or feature places. */
export function buildFarTrees(group: THREE.Group, pine: Kind, leaf: Kind) {
  if (!fineOn()) return;
  const R = rng(0x7a11), pm: THREE.Matrix4[] = [], pc: THREE.Color[] = [], tm: THREE.Matrix4[] = [], tc: THREE.Color[] = [], S = 15;
  const tint = (v: number) => new THREE.Color(0xffffff).offsetHSL((R() - 0.5) * 0.04, (R() - 0.5) * v, (R() - 0.5) * v);
  for (let z = FZ0 + 40; z < 900; z += S) for (let x = FX0 + 10; x < FX0 + (FNX - 1) * FC - 40; x += S) {
    const px = x + (R() - 0.5) * S * 0.9, pz = z + (R() - 0.5) * S * 0.9, r = R(), s = 0.85 + R() * 0.7;
    if (!inFine(px, pz) || inRural(px, pz)) continue;
    const h = terrainHeight(px, pz); if (h < 3 || h > 225) continue;
    const f = forestMask(px, pz, h), p = 0.9 * f + 0.02, leafy = r >= p && r < p + 0.035 * (1 - f) && h < 120;
    if (r >= p && !leafy) continue;
    const i = Math.round((px - FX0) / FC), j = Math.round((pz - FZ0) / FC); if (FPAD[fk(i, j)] > 0.6 || roadGap(px, pz) < 11 || inClearing(px, pz)) continue;
    if (Math.hypot(terrainHeight(px + 3, pz) - terrainHeight(px - 3, pz), terrainHeight(px, pz + 3) - terrainHeight(px, pz - 3)) > 4.8) continue;
    if (leafy) { tm.push(mat4(px, h - 0.2, pz, R() * 6.28, s)); tc.push(tint(0.2)); } else { pm.push(mat4(px, h - 0.3, pz, R() * 6.28, s, s, s)); pc.push(tint(0.12)); }
  }
  addChunked(group, 'rural-pine-far', pine.geo, pine.mat, pm, pc, 'cast', 256, pine.lod);
  addChunked(group, 'rural-tree-far', leaf.geo, leaf.mat, tm, tc, 'cast', 256, leaf.lod);
  farStats.trees = pm.length + tm.length;
}
