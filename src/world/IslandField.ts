/**
 * Isla Fortuna heightfield: same conventions as the outskirts grid (Heightfield.ts) on its own CELL grid over ISLE:
 * natural terrain -> pre pads -> bridge landing + graded island roads -> post pads. Exposes the sampler (via
 * setIslandSampler), Rapier heightfield colliders and the render mesh. The bridge and island roads are appended to
 * GRADED so the rural road dressing (ribbons, rails, cat-eyes, chevrons) and city.rural.roads include them.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { setIslandSampler, sstep, SEA, fbm } from './Layout';
import { sampleCurve, type RoadDef } from './RuralLayout';
import { GRADED, DIAG, rowsAlongX, sideNormal, holdJunctions, type GradedRoad } from './Heightfield';
import { sinkUnderRoads } from './RoadBed';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { ISLE, INX, INZ, inIsle, islandNatural, coastD, bridgeProfile, BRIDGE, ISLE_PADS, ISLE_ROADS, type IslePad } from './IslandLayout';

const C = ISLE.cell;
export const IH = new Float32Array(INX * INZ);
export const IROADW = new Float32Array(INX * INZ);
export const IPADW = new Float32Array(INX * INZ);
const LOCK = new Float32Array(INX * INZ);
const CORE = new Uint8Array(INX * INZ); // cells inside a road's drivable core (first road wins)
const id = (ix: number, iz: number) => iz * INX + ix;
const fx = (x: number) => (x - ISLE.x0) / C;
const fz = (z: number) => (z - ISLE.z0) / C;

/** Exact triangle interpolation (same split as the physics heightfield). */
export function sampleIsle(x: number, z: number): number {
  let u = fx(x), v = fz(z);
  u = Math.min(INX - 1.000001, Math.max(0, u)); v = Math.min(INZ - 1.000001, Math.max(0, v));
  const ix = Math.floor(u), iz = Math.floor(v); u -= ix; v -= iz;
  const k = iz * INX + ix;
  const h00 = IH[k], h01 = IH[k + 1], h10 = IH[k + INX], h11 = IH[k + INX + 1];
  if (DIAG === 'main') return v >= u ? h00 + v * (h10 - h00) + u * (h11 - h10) : h00 + u * (h01 - h00) + v * (h11 - h01);
  return u + v <= 1 ? h00 + u * (h01 - h00) + v * (h10 - h00) : h11 + (1 - u) * (h10 - h11) + (1 - v) * (h01 - h11);
}
export function sampleIsleW(W: Float32Array, x: number, z: number): number {
  const u0 = Math.min(INX - 1.001, Math.max(0, fx(x))), v0 = Math.min(INZ - 1.001, Math.max(0, fz(z)));
  const ix = Math.floor(u0), iz = Math.floor(v0), u = u0 - ix, v = v0 - iz, k = iz * INX + ix;
  return (W[k] * (1 - u) + W[k + 1] * u) * (1 - v) + (W[k + INX] * (1 - u) + W[k + INX + 1] * u) * v;
}

function forCells(x0: number, x1: number, z0: number, z1: number, f: (k: number, x: number, z: number) => void) {
  const a = Math.max(0, Math.floor(fx(x0))), b = Math.min(INX - 1, Math.ceil(fx(x1)));
  const c = Math.max(0, Math.floor(fz(z0))), d = Math.min(INZ - 1, Math.ceil(fz(z1)));
  for (let iz = c; iz <= d; iz++) for (let ix = a; ix <= b; ix++) f(id(ix, iz), ISLE.x0 + ix * C, ISLE.z0 + iz * C);
}

function applyPad(p: IslePad) {
  const target = p.y !== undefined ? p.y : sampleIsle(p.x, p.z) + (p.dy ?? 0);
  const B = p.blend ?? 12;
  forCells(p.x - p.hx - B, p.x + p.hx + B, p.z - p.hz - B, p.z + p.hz + B, (k, x, z) => {
    const d = p.round ? Math.hypot(x - p.x, z - p.z) - p.hx : Math.max(Math.abs(x - p.x) - p.hx, Math.abs(z - p.z) - p.hz);
    const w = sstep(B, 0, d) * (1 - LOCK[k]);
    IH[k] += (target - IH[k]) * w;
    if (p.name !== 'airstrip') IPADW[k] = Math.max(IPADW[k], sstep(4, 0, d));
    if (p.phase === 'pre') LOCK[k] = Math.max(LOCK[k], sstep(B * 0.5, 0, d));
  });
}

/** Rasterise a graded road into the island grid (cut/fill + banking), optional cell filter. */
function raster(g: GradedRoad, keep?: (x: number, z: number) => boolean) {
  const { def, pts, y, bank } = g;
  const R = def.core + def.blend;
  const bestD = new Map<number, number>(), bestY = new Map<number, number>();
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
    const [nx, nz] = sideNormal(dx, dz);
    forCells(Math.min(ax, bx) - R, Math.max(ax, bx) + R, Math.min(az, bz) - R, Math.max(az, bz) + R, (k, x, z) => {
      if (keep && !keep(x, z)) return;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L2));
      const px = ax + dx * t, pz = az + dz * t, d = Math.hypot(x - px, z - pz);
      if (d > R) return;
      const prev = bestD.get(k);
      if (prev !== undefined && prev <= d) return;
      const lat = Math.max(-def.core, Math.min(def.core, (x - px) * nx + (z - pz) * nz));
      bestD.set(k, d);
      bestY.set(k, y[i] + (y[i + 1] - y[i]) * t + (bank[i] + (bank[i + 1] - bank[i]) * t) * lat);
    });
  }
  for (const [k, d] of bestD) {
    // the drivable core (half + one cell, so the interpolated lanes are exact) wins over pads; where two roads meet, the
    // earlier (higher-priority) road's core is kept. Only the outer shoulders respect LOCK.
    const mine = d <= def.half + C;
    if (mine && CORE[k]) continue;
    const core = mine;
    const w = core ? 1 : sstep(def.core + def.blend, def.core, d) * (1 - LOCK[k]);
    if (w <= 0) continue;
    IH[k] += (bestY.get(k)! - IH[k]) * w;
    IROADW[k] = Math.max(IROADW[k], sstep(def.half + 3, def.half, d) * (core ? 1 : 1 - LOCK[k]));
  }
  for (const [k, d] of bestD) { LOCK[k] = Math.max(LOCK[k], sstep(def.core + def.blend * 0.6, def.core, d)); if (d <= def.half + C) CORE[k] = 1; }
}

function boxSmooth(a: Float32Array, r: number): Float32Array {
  const n = a.length, o = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i - r; j <= i + r; j++) s += a[Math.max(0, Math.min(n - 1, j))]; o[i] = s / (2 * r + 1); }
  return o;
}

/** Membrane-fit profile + grade limit + curvature banking (same recipe as the outskirts roads). */
function grade(def: RoadDef): GradedRoad {
  const STEP = 4, pts = sampleCurve(def.pts, STEP), n = pts.length;
  const nat = Float32Array.from(pts.map(([x, z]) => sampleIsle(x, z)));
  const fixed = pts.map(() => false);
  // pinned ends hold the surface they join (bridge embankment / the other road) through the junction
  holdJunctions(def, pts, fixed, STEP, C);
  const W = def.smooth / STEP, alpha = 4 / (W * W), y = Float32Array.from(nat);
  for (let it = 0, N = Math.min(2500, Math.ceil(W * W * 1.5)); it < N; it++) for (let i = 0; i < n; i++) {
    if (fixed[i]) continue;
    const a = i > 0 ? y[i - 1] : y[i + 1], b = i < n - 1 ? y[i + 1] : y[i - 1];
    y[i] = (alpha * nat[i] + a + b) / (alpha + 2);
  }
  const gmax = { highway: 0.06, road: 0.09, street: 0.08, mountain: 0.12, dirt: 0.18 }[def.kind] * STEP;
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < n; i++) if (!fixed[i]) y[i] = Math.min(y[i - 1] + gmax, Math.max(y[i - 1] - gmax, y[i]));
    for (let i = n - 2; i >= 0; i--) if (!fixed[i]) y[i] = Math.min(y[i + 1] + gmax, Math.max(y[i + 1] - gmax, y[i]));
  }
  const S = boxSmooth(y, 2);
  for (let i = 0; i < n; i++) if (!fixed[i]) y[i] = Math.max(SEA + 1.2, S[i]);
  const bank = new Float32Array(n);
  if (def.kind !== 'dirt' && def.kind !== 'street') {
    for (let i = 1; i < n - 1; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i], [cx, cz] = pts[i + 1];
      let dh = Math.atan2(cz - bz, cx - bx) - Math.atan2(bz - az, bx - ax); dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      bank[i] = Math.max(-0.06, Math.min(0.06, -(dh / STEP) * 14));
    }
    const b2 = boxSmooth(boxSmooth(bank, 5), 5);
    for (let i = 0; i < n; i++) bank[i] = b2[i] * sstep(0, 12, i) * sstep(n - 1, n - 13, i);
  }
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return { def, pts, y, bank, len };
}

/** The bridge as a fixed-profile highway (deck heights, no banking). */
function bridgeRoad(): GradedRoad {
  const { pts, y } = bridgeProfile();
  const def: RoadDef = { name: 'Fortuna Bridge', kind: 'highway', half: BRIDGE.half, core: 11, blend: 16, smooth: 0, pts: [[BRIDGE.x, BRIDGE.z0], [BRIDGE.x, BRIDGE.zEnd]] };
  return { def, pts, y, bank: new Float32Array(pts.length), len: BRIDGE.zEnd - BRIDGE.z0 };
}

let baked = false;
/** Bake once (after the outskirts bake, which owns GRADED's first entries). */
export function bakeIsland() {
  if (baked) return;
  baked = true;
  for (let iz = 0; iz < INZ; iz++) for (let ix = 0; ix < INX; ix++) IH[id(ix, iz)] = islandNatural(ISLE.x0 + ix * C, ISLE.z0 + iz * C);
  for (const p of ISLE_PADS) if (p.phase === 'pre') applyPad(p);
  const br = bridgeRoad();
  GRADED.push(br);
  // the deck meets the ground behind the south abutment only (cells on land, south of the cliff edge)
  raster(br, (x, z) => z >= BRIDGE.anchorS - 14 && islandNatural(x, z) > SEA + 2);
  for (const def of ISLE_ROADS) { const g = grade(def); GRADED.push(g); raster(g); }
  for (const p of ISLE_PADS) if (p.phase === 'post') applyPad(p);
  setIslandSampler((x, z) => (inIsle(x, z) ? sampleIsle(x, z) : null));
}

// ---------------------------------------------------------------- physics
/** Island chunks [x0, x1, z0, z1] (cell-aligned). */
export function isleChunks(): [number, number, number, number][] {
  const xm = ISLE.x0 + Math.round((ISLE.x1 - ISLE.x0) / 2 / C) * C;
  return [[ISLE.x0, xm, ISLE.z0, ISLE.z1], [xm, ISLE.x1, ISLE.z0, ISLE.z1]];
}
export function buildIslandColliders(world: RAPIER.World) {
  const rax = rowsAlongX();
  for (const [x0, x1, z0, z1] of isleChunks()) {
    const cols = Math.round((x1 - x0) / C), rows = Math.round((z1 - z0) / C);
    const ix0 = Math.round(fx(x0)), iz0 = Math.round(fz(z0));
    const nr = rax ? cols : rows, nc = rax ? rows : cols;
    const hs = new Float32Array((nr + 1) * (nc + 1));
    for (let c = 0; c <= nc; c++) for (let r = 0; r <= nr; r++) hs[r + c * (nr + 1)] = rax ? IH[id(ix0 + r, iz0 + c)] : IH[id(ix0 + c, iz0 + r)];
    world.createCollider(RAPIER.ColliderDesc.heightfield(nr, nc, hs, { x: x1 - x0, y: 1, z: z1 - z0 }, RAPIER.HeightFieldFlags.FIX_INTERNAL_EDGES)
      .setTranslation((x0 + x1) / 2, 0, (z0 + z1) / 2).setFriction(0.95));
  }
}

// ---------------------------------------------------------------- render
/** Jungle-floor weight (also used by the dressing). */
export function jungleAt(x: number, z: number, h: number): number {
  const D = coastD(x, z);
  return sstep(14, 40, D) * sstep(2.5, 6, h) * sstep(0.38, 0.55, fbm(x * 0.013 + 5.5, z * 0.013 - 1.9, 3));
}
function splat(): Uint8Array {
  const S = new Uint8Array(INX * INZ * 4);
  for (let iz = 0; iz < INZ; iz++) for (let ix = 0; ix < INX; ix++) {
    const k = id(ix, iz), x = ISLE.x0 + ix * C, z = ISLE.z0 + iz * C, h = IH[k];
    S[k * 4] = Math.round(Math.max(IROADW[k] * 0.55, IPADW[k] * 0.7) * 255);
    S[k * 4 + 2] = Math.round(jungleAt(x, z, h) * (1 - IROADW[k]) * (1 - IPADW[k]) * 230);
    // sandy scrub just behind the beaches (the interior stays lush)
    S[k * 4 + 3] = Math.round(sstep(1.2, 3, h) * sstep(45, 12, coastD(x, z)) * (1 - IROADW[k]) * 0.4 * 255);
  }
  return S;
}
function normalAt(ix: number, iz: number, out: number[]) {
  const a = Math.max(0, ix - 1), b = Math.min(INX - 1, ix + 1), c = Math.max(0, iz - 1), d = Math.min(INZ - 1, iz + 1);
  const dhx = (IH[iz * INX + b] - IH[iz * INX + a]) / ((b - a) * C), dhz = (IH[d * INX + ix] - IH[c * INX + ix]) / ((d - c) * C);
  const l = Math.hypot(dhx, 1, dhz);
  out[0] = -dhx / l; out[1] = 1 / l; out[2] = -dhz / l;
}
function chunkGeo(S: Uint8Array, x0: number, x1: number, z0: number, z1: number, stride: number, cx: number, cz: number) {
  const ix0 = Math.round(fx(x0)), iz0 = Math.round(fz(z0));
  const cols = Math.round((x1 - x0) / C / stride), rows = Math.round((z1 - z0) / C / stride);
  const nv = (cols + 1) * (rows + 1), per = 2 * (cols + rows);
  const pos = new Float32Array((nv + per) * 3), nor = new Float32Array((nv + per) * 3), spl = new Uint8Array((nv + per) * 4);
  const n3 = [0, 1, 0];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
    const v = r * (cols + 1) + c, ix = Math.min(INX - 1, ix0 + c * stride), iz = Math.min(INZ - 1, iz0 + r * stride), k = id(ix, iz);
    pos[v * 3] = ISLE.x0 + ix * C - cx; pos[v * 3 + 1] = IH[k]; pos[v * 3 + 2] = ISLE.z0 + iz * C - cz;
    normalAt(ix, iz, n3);
    nor[v * 3] = n3[0]; nor[v * 3 + 1] = n3[1]; nor[v * 3 + 2] = n3[2];
    for (let q = 0; q < 4; q++) spl[v * 4 + q] = S[k * 4 + q];
  }
  sinkUnderRoads(pos, cols, rows, stride * C, cx, cz, DIAG, stride === 1 ? 0.08 : 0.25);
  const idx: number[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const p00 = r * (cols + 1) + c, p01 = p00 + 1, p10 = p00 + cols + 1, p11 = p10 + 1;
    if (DIAG === 'main') idx.push(p00, p10, p11, p00, p11, p01); else idx.push(p00, p10, p01, p10, p11, p01);
  }
  const ring: number[] = [];
  for (let c = 0; c < cols; c++) ring.push(c);
  for (let r = 0; r < rows; r++) ring.push(r * (cols + 1) + cols);
  for (let c = cols; c > 0; c--) ring.push(rows * (cols + 1) + c);
  for (let r = rows; r > 0; r--) ring.push(r * (cols + 1));
  ring.forEach((top, i) => {
    const v = nv + i;
    pos[v * 3] = pos[top * 3]; pos[v * 3 + 1] = pos[top * 3 + 1] - 6; pos[v * 3 + 2] = pos[top * 3 + 2];
    for (let q = 0; q < 3; q++) nor[v * 3 + q] = nor[top * 3 + q];
    for (let q = 0; q < 4; q++) spl[v * 4 + q] = spl[top * 4 + q];
  });
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], la = nv + i, lb = nv + ((i + 1) % ring.length);
    idx.push(a, la, b, b, la, lb, a, b, la, b, lb, la);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('aSplat', new THREE.BufferAttribute(spl, 4, true));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}
/** Island terrain meshes (2 chunk LODs, 5 m near / 10 m beyond 700 m). Returns near triangle count. */
export function buildIslandTerrain(group: THREE.Group, mat: THREE.Material): number {
  const S = splat();
  let tris = 0;
  for (const [x0, x1, z0, z1] of isleChunks()) {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const lod = new THREE.LOD();
    lod.position.set(cx, 0, cz);
    lod.name = `isle-chunk ${cx},${cz}`;
    const g0 = chunkGeo(S, x0, x1, z0, z1, 1, cx, cz), g1 = chunkGeo(S, x0, x1, z0, z1, 2, cx, cz);
    tris += g0.index!.count / 3;
    const m0 = new THREE.Mesh(g0, mat), m1 = new THREE.Mesh(g1, mat);
    for (const m of [m0, m1]) { m.receiveShadow = true; m.castShadow = false; m.name = 'isle-terrain'; m.matrixAutoUpdate = false; }
    lod.addLevel(m0, 0); lod.addLevel(m1, 700);
    lod.updateMatrix();
    group.add(lod);
  }
  buildIslandFields(group);
  return tris;
}

// ---------------------------------------------------------------- island fields (merged kit)
// Three tilled fields inland, each with a post-and-rail fence, a hut and a sign. Standing parts merge
// into ONE mesh per material (4 materials total in this file: vertex-colour standing, glow, sign,
// spare for the moving crops); the crops are one InstancedMesh swayed by a tick that does nothing
// beyond 300 m and never hides anything near the camera.
interface FieldSite { x: number; z: number; w: number; d: number }
const FIELD_SITES: FieldSite[] = [
  { x: -520, z: 1860, w: 40, d: 26 },
  { x: -640, z: 1900, w: 40, d: 26 },
  { x: -470, z: 1895, w: 40, d: 26 },
];
const FIELD_CX = -520, FIELD_CZ = 1885; // cluster centre for the 300 m far check
let fieldsBuilt = false;
let cropMesh: THREE.InstancedMesh | null = null;
let cropBase: { x: number; y: number; z: number; ph: number }[] = [];
let cropStep = -1;
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

/** Tint a geometry with a flat vertex colour (non-indexed, ready for mergeGeometries). */
function tintGeo(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const gg = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex), n = gg.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  gg.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return gg;
}
function put(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, pitch = 0, roll = 0, sx = 1, sy = 1, sz = 1) {
  _e.set(pitch, ry, roll, 'YXZ'); _q.setFromEuler(_e);
  parts.push(tintGeo(g, hex).applyMatrix4(_m.compose(_v.set(x, y, z), _q, _s.set(sx, sy, sz))));
}
function putPlain(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, pitch = 0) {
  _e.set(pitch, ry, 0, 'YXZ'); _q.setFromEuler(_e);
  parts.push(g.applyMatrix4(_m.compose(_v.set(x, y, z), _q, _s.set(1, 1, 1))));
}
function mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string, group: THREE.Group): THREE.Mesh | null {
  if (!parts.length) return null;
  const geos = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const geo = mergeGeometries(geos, false);
  parts.forEach((p) => p.dispose());
  for (const g2 of geos) if (!(parts as THREE.BufferGeometry[]).includes(g2)) g2.dispose();
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  group.add(mesh);
  return mesh;
}

/** Tilled bed: a sampled grid, rows tinted alternately so the field reads from a distance. */
function fieldBed(site: FieldSite): THREE.BufferGeometry {
  const nx = Math.round(site.w / 2), nz = Math.round(site.d / 2);
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
  const cA = new THREE.Color(0x4a7a2e), cB = new THREE.Color(0x5d8f3a), c = new THREE.Color();
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const lx = -site.w / 2 + (site.w * i) / nx, lz = -site.d / 2 + (site.d * j) / nz;
    pos.push(site.x + lx, sampleIsle(site.x + lx, site.z + lz) + 0.08, site.z + lz);
    nor.push(0, 1, 0); uv.push(lx, lz);
    c.copy(Math.floor((lx + site.w / 2) / 3) % 2 ? cA : cB);
    col.push(c.r, c.g, c.b);
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, d = a + nx + 1, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeBoundingSphere();
  return g;
}

function buildIslandFields(group: THREE.Group) {
  if (fieldsBuilt) return;
  fieldsBuilt = true;
  const standing: THREE.BufferGeometry[] = [];
  const glow: THREE.BufferGeometry[] = [];
  const sign: THREE.BufferGeometry[] = [];
  const post = new THREE.BoxGeometry(0.16, 1.35, 0.16);
  const railX = new THREE.BoxGeometry(1, 0.11, 0.07);
  const railZ = new THREE.BoxGeometry(0.07, 0.11, 1);
  for (const f of FIELD_SITES) {
    standing.push(fieldBed(f));
    // post-and-rail fence on all four sides, posts and rails following the ground
    const sides: [number, number, number, number][] = [
      [-f.w / 2, -f.d / 2, f.w / 2, -f.d / 2], [f.w / 2, -f.d / 2, f.w / 2, f.d / 2],
      [f.w / 2, f.d / 2, -f.w / 2, f.d / 2], [-f.w / 2, f.d / 2, -f.w / 2, -f.d / 2],
    ];
    for (const [ax, az, bx, bz] of sides) {
      const len = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(len / 3)), horiz = Math.abs(bx - ax) > Math.abs(bz - az);
      for (let i = 0; i <= n; i++) {
        const t = i / n, x = f.x + ax + (bx - ax) * t, z = f.z + az + (bz - az) * t;
        put(standing, post.clone(), 0x6a4a30, x, sampleIsle(x, z) + 0.62, z);
      }
      const mx = f.x + (ax + bx) / 2, mz = f.z + (az + bz) / 2, my = sampleIsle(mx, mz);
      for (const h of [0.5, 0.98]) {
        if (horiz) put(standing, railX.clone(), 0x8a6a44, mx, my + h, mz, 0, 0, 0, len, 1, 1);
        else put(standing, railZ.clone(), 0x8a6a44, mx, my + h, mz, 0, 0, 0, 1, 1, len);
      }
    }
    // hut in the south-east corner: floor, walls, gable roof, door, glowing window
    const hx = f.x + f.w / 2 - 5, hz = f.z + f.d / 2 - 4, hy = sampleIsle(hx, hz);
    put(standing, new THREE.BoxGeometry(5.4, 0.25, 4.4), 0x7a6a52, hx, hy + 0.1, hz);
    put(standing, new THREE.BoxGeometry(5, 2.5, 0.14), 0xb98a5a, hx, hy + 1.45, hz - 2.05);
    put(standing, new THREE.BoxGeometry(5, 2.5, 0.14), 0xb98a5a, hx, hy + 1.45, hz + 2.05);
    put(standing, new THREE.BoxGeometry(0.14, 2.5, 4), 0xa87a4e, hx - 2.45, hy + 1.45, hz);
    put(standing, new THREE.BoxGeometry(0.14, 2.5, 4), 0xa87a4e, hx + 2.45, hy + 1.45, hz);
    put(standing, new THREE.BoxGeometry(2.6, 2.1, 0.1), 0x5a3a22, hx - 1.2, hy + 1.25, hz + 2.14);
    put(standing, new THREE.BoxGeometry(5.8, 0.12, 2.9), 0x6b4a2e, hx, hy + 3.35, hz - 1.15, 0, 0.62);
    put(standing, new THREE.BoxGeometry(5.8, 0.12, 2.9), 0x6b4a2e, hx, hy + 3.35, hz + 1.15, 0, -0.62);
    put(standing, new THREE.BoxGeometry(0.9, 0.12, 2.9), 0x7a5a3a, hx - 2.2, hy + 2.7, hz, 0, 0, 0.62);
    put(standing, new THREE.BoxGeometry(0.9, 0.12, 2.9), 0x7a5a3a, hx + 2.2, hy + 2.7, hz, 0, 0, -0.62);
    putPlain(glow, new THREE.BoxGeometry(1.1, 1.1, 0.08), hx + 1.2, hy + 1.6, hz + 2.14);
    // lamp post by the hut
    const lx = hx - 3.4, lz = hz + 1.2;
    put(standing, new THREE.CylinderGeometry(0.07, 0.09, 3.2, 6), 0x3a3f45, lx, sampleIsle(lx, lz) + 1.6, lz);
    putPlain(glow, new THREE.BoxGeometry(0.45, 0.3, 0.45), lx, sampleIsle(lx, lz) + 3.35, lz);
    // sign board on two posts at the south-west corner, facing the approach
    const sx = f.x - f.w / 2 + 2, sz = f.z + f.d / 2 + 1.4;
    for (const o of [-1.7, 1.7]) put(standing, post.clone(), 0x6a4a30, sx + o, sampleIsle(sx + o, sz) + 0.7, sz);
    putPlain(sign, new THREE.BoxGeometry(4.4, 1.3, 0.12), sx, sampleIsle(sx, sz) + 1.75, sz, Math.PI);
  }
  mergedMesh(standing, mats.std({ vertexColors: true, roughness: 0.9 }), 'isle-fields', group);
  mergedMesh(glow, mats.basic({ color: 0xffd27a }), 'isle-fields-glow', group);
  mergedMesh(sign, mats.unique({ color: 0x20304a, emissive: 0xffd27a, emissiveIntensity: 0.9 }), 'isle-fields-sign', group);
  // moving parts: one InstancedMesh of crop cones over all three beds
  const bases: { x: number; y: number; z: number; ph: number }[] = [];
  for (const f of FIELD_SITES) for (let lx = -f.w / 2 + 1.5; lx < f.w / 2; lx += 3) for (let lz = -f.d / 2 + 1.25; lz < f.d / 2; lz += 2.5) {
    const x = f.x + lx, z = f.z + lz;
    bases.push({ x, y: sampleIsle(x, z) + 0.5, z, ph: (lx * 0.7 + lz * 1.3) % 6.28 });
  }
  cropBase = bases;
  const mesh = new THREE.InstancedMesh(new THREE.ConeGeometry(0.38, 1.15, 6), mats.std({ color: 0x7fae46, roughness: 0.9 }), bases.length);
  mesh.name = 'isle-field-crops'; mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  for (let i = 0; i < bases.length; i++) { const b = bases[i]; _m.makeTranslation(b.x, b.y, b.z); mesh.setMatrixAt(i, _m); }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  cropMesh = mesh;
  group.add(mesh);
  if (typeof requestAnimationFrame === 'function') {
    const tick = () => {
      requestAnimationFrame(tick);
      const cam = (globalThis as any).game?.gfx?.camera?.position as THREE.Vector3 | undefined;
      if (cam) updateIslandFields(cam, (globalThis as any).game?.time ?? 0);
    };
    requestAnimationFrame(tick);
  }
}

/** Sway the crop cones. First line: nothing at all when the camera is over 300 m away. */
export function updateIslandFields(cam: THREE.Vector3, t: number) {
  if ((cam.x - FIELD_CX) ** 2 + (cam.z - FIELD_CZ) ** 2 > 300 * 300) return;
  const mesh = cropMesh;
  if (!mesh) return;
  // inside 300 m the cluster is shown as built; visibility is never written from here
  const step = Math.round(t * 6);
  if (step === cropStep) return; // matrices written only when the sway step changes
  cropStep = step;
  for (let i = 0; i < cropBase.length; i++) {
    const b = cropBase[i];
    _e.set(0, b.ph, Math.sin(t * 1.2 + b.ph) * 0.12, 'YXZ'); _q.setFromEuler(_e);
    _m.compose(_v.set(b.x, b.y, b.z), _q, _s.set(1, 1, 1));
    mesh.setMatrixAt(i, _m);
  }
  mesh.instanceMatrix.needsUpdate = true;
}
