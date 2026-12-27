/**
 * Outskirts terrain meshes: one THREE.LOD per heightfield chunk (5 m grid near, 10 m mid, 20 m far), vertices taken straight
 * from the baked grid so render, physics and heightAt agree (only the ground under asphalt is drawn a little lower: RoadBed.ts). Per-vertex splat weights (aSplat):
 * r = dirt (tracks, quarry, verges), g = farmland, b = pine forest floor, a = desert/dry scrub.
 */
import * as THREE from 'three';
import { RURAL_EXTENT as EXT, CELL, NS, QUARRY, farmMask, desertMask, forestMask, lakeE, inRural } from './RuralLayout';
import { H, ROADW, DIRTW, PADW, DIAG, ruralChunks } from './Heightfield';
import { lodBuild } from './Materials';
import { sinkUnderRoads } from './RoadBed';

/** chunk-centre distances (m) for the 10 m and 20 m grids (320 m chunks; skirts hide the level seams) */
const LOD_FAR = 540, LOD_FAR2 = 1150;
const SKIRT = 8;

let SPLAT: Uint8Array | null = null;
/** Per-sample splat weights for the whole grid (computed once, shared by all chunks and LODs). */
function splatGrid(): Uint8Array {
  if (SPLAT) return SPLAT;
  const S = new Uint8Array(NS * NS * 4);
  for (let iz = 0; iz < NS; iz++) for (let ix = 0; ix < NS; ix++) {
    const k = iz * NS + ix, x = -EXT + ix * CELL, z = -EXT + iz * CELL, h = H[k];
    if (!inRural(x, z)) continue;
    const qr = Math.hypot(x - QUARRY.x, z - QUARRY.z);
    const quarry = qr < QUARRY.r + 25 ? Math.min(1, (QUARRY.r + 25 - qr) / 25) : 0;
    const dirt = Math.max(DIRTW[k], quarry, ROADW[k] * 0.55, PADW[k] * 0.8);
    const lakeShore = lakeE(x, z) < 1.12 ? 1 : 0;
    const farm = farmMask(x, z) * (1 - dirt) * (1 - PADW[k]);
    const forest = forestMask(x, z, h) * (1 - ROADW[k]) * (1 - lakeShore) * (1 - PADW[k]);
    const desert = desertMask(x, z);
    S[k * 4] = Math.round(Math.max(dirt, lakeShore * 0.6) * 255);
    S[k * 4 + 1] = Math.round(farm * 255);
    S[k * 4 + 2] = Math.round(forest * 255);
    S[k * 4 + 3] = Math.round(desert * 255);
  }
  SPLAT = S;
  return S;
}

function normalAt(ix: number, iz: number, out: number[]) {
  const a = Math.max(0, ix - 1), b = Math.min(NS - 1, ix + 1), c = Math.max(0, iz - 1), d = Math.min(NS - 1, iz + 1);
  const dhx = (H[iz * NS + b] - H[iz * NS + a]) / ((b - a) * CELL);
  const dhz = (H[d * NS + ix] - H[c * NS + ix]) / ((d - c) * CELL);
  const l = Math.hypot(dhx, 1, dhz);
  out[0] = -dhx / l; out[1] = 1 / l; out[2] = -dhz / l;
}

/** Grid mesh for one chunk at the given stride (1 = 5 m) with skirts on all four edges. */
function chunkGeo(x0: number, x1: number, z0: number, z1: number, stride: number, cx: number, cz: number): THREE.BufferGeometry {
  const S = splatGrid();
  const ix0 = Math.round((x0 + EXT) / CELL), iz0 = Math.round((z0 + EXT) / CELL);
  // a stride that doesn't divide the chunk gets one narrower last column / row (never samples past the chunk edge)
  const tc = Math.round((x1 - x0) / CELL), tr = Math.round((z1 - z0) / CELL);
  const cols = Math.ceil(tc / stride), rows = Math.ceil(tr / stride);
  const nv = (cols + 1) * (rows + 1);
  const per = 2 * (cols + rows); // perimeter vertices
  const pos = new Float32Array((nv + per) * 3), nor = new Float32Array((nv + per) * 3), spl = new Uint8Array((nv + per) * 4);
  const n3 = [0, 1, 0];
  const put = (v: number, ix: number, iz: number, dy: number) => {
    const k = iz * NS + ix;
    pos[v * 3] = -EXT + ix * CELL - cx; pos[v * 3 + 1] = H[k] + dy; pos[v * 3 + 2] = -EXT + iz * CELL - cz;
    normalAt(ix, iz, n3);
    nor[v * 3] = n3[0]; nor[v * 3 + 1] = n3[1]; nor[v * 3 + 2] = n3[2];
    for (let c = 0; c < 4; c++) spl[v * 4 + c] = S[k * 4 + c];
  };
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) put(r * (cols + 1) + c, ix0 + Math.min(c * stride, tc), iz0 + Math.min(r * stride, tr), 0);
  sinkUnderRoads(pos, cols, rows, stride * CELL, cx, cz, DIAG, stride === 1 ? 0.08 : stride === 2 ? 0.25 : 0.5);
  const idx: number[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const p00 = r * (cols + 1) + c, p01 = p00 + 1, p10 = p00 + cols + 1, p11 = p10 + 1; // p01 = x+, p10 = z+
    // CCW seen from above (+y): with x right / z down-screen, (p00, p10, p01) is counter-clockwise
    if (DIAG === 'main') idx.push(p00, p10, p11, p00, p11, p01);
    else idx.push(p00, p10, p01, p10, p11, p01);
  }
  // skirts: walk the perimeter, duplicate each vertex SKIRT m lower, emit both windings (cheap, avoids side checks)
  const ring: number[] = [];
  for (let c = 0; c < cols; c++) ring.push(c);
  for (let r = 0; r < rows; r++) ring.push(r * (cols + 1) + cols);
  for (let c = cols; c > 0; c--) ring.push(rows * (cols + 1) + c);
  for (let r = rows; r > 0; r--) ring.push(r * (cols + 1));
  ring.forEach((top, i) => {
    const v = nv + i;
    pos[v * 3] = pos[top * 3]; pos[v * 3 + 1] = pos[top * 3 + 1] - SKIRT; pos[v * 3 + 2] = pos[top * 3 + 2];
    for (let c = 0; c < 3; c++) nor[v * 3 + c] = nor[top * 3 + c];
    for (let c = 0; c < 4; c++) spl[v * 4 + c] = spl[top * 4 + c];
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

/** Builds the outskirts terrain (44 chunk LODs). Returns triangle counts for the budget report. */
export function buildRuralTerrain(group: THREE.Group, mat: THREE.Material): { near: number; far: number } {
  const root = new THREE.Group();
  root.name = 'rural-terrain';
  let near = 0, far = 0;
  for (const [x0, x1, z0, z1] of ruralChunks()) {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const lod = new THREE.LOD();
    lod.position.set(cx, 0, cz);
    lod.name = `rural-chunk ${cx},${cz}`;
    const g0 = chunkGeo(x0, x1, z0, z1, 1, cx, cz), g1 = chunkGeo(x0, x1, z0, z1, 2, cx, cz), g2 = chunkGeo(x0, x1, z0, z1, 4, cx, cz);
    near += g0.index!.count / 3; far += g1.index!.count / 3;
    const m0 = new THREE.Mesh(g0, mat), m1 = new THREE.Mesh(g1, mat), m2 = new THREE.Mesh(g2, mat);
    for (const m of [m0, m1, m2]) { m.receiveShadow = true; m.castShadow = false; m.name = 'rural-terrain'; m.matrixAutoUpdate = false; }
    lod.addLevel(m0, 0);
    if (lodBuild()) { lod.addLevel(m1, LOD_FAR, 0.04); lod.addLevel(m2, LOD_FAR2, 0.04); } else lod.addLevel(m1, 640); // ?nolod: as before
    lod.updateMatrix();
    root.add(lod);
  }
  group.add(root);
  return { near, far };
}
