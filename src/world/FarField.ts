import { terrainHeight, setFarSampler, SEA } from './Layout';
import { FAR, FAR_XS, FAR_ZS, RURAL_EXTENT, inRural } from './RuralLayout';
import { inIsle } from './IslandLayout';
import { bakeFine, fineHeight, inFine } from './FarFine';
import { FAR_LAND } from './FarPads';

/**
 * The land beyond the detailed map (|x| or |z| > RURAL_EXTENT, up to FAR) is one coarse mesh, 120 m cells. Its vertex heights are baked here once,
 * Terrain.ts draws and collides with exactly these, and terrainHeight() / heightAt() answer with the same TRIANGLES: a prop stands on what is drawn.
 * Off switch: ?farland=0 (then terrainHeight() gives the smooth hills again, which nobody sees).
 */
const NX = FAR_XS.length, NZ = FAR_ZS.length;
export const FAR_H = new Float32Array(NX * NZ);
const ON = typeof location === 'undefined' || !/[?&]farland=0/.test(location.search);

function seek(a: number[], v: number) {
  let lo = 0, hi = a.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= v) lo = m; else hi = m - 1; }
  return lo;
}
/** height of the drawn far mesh (cells split a,c,b / b,c,d as in Terrain.ts) */
export function farMeshHeight(x: number, z: number): number {
  const i = seek(FAR_XS, x), j = seek(FAR_ZS, z), k = j * NX + i;
  const u = (x - FAR_XS[i]) / (FAR_XS[i + 1] - FAR_XS[i]), v = (z - FAR_ZS[j]) / (FAR_ZS[j + 1] - FAR_ZS[j]);
  const b = FAR_H[k + 1], c = FAR_H[k + NX];
  if (u + v <= 1) { const a = FAR_H[k]; return a + (b - a) * u + (c - a) * v; }
  const d = FAR_H[k + NX + 1]; return d + (c - d) * (1 - u) + (b - d) * (1 - v);
}
const inFar = (x: number, z: number) => {
  const m = Math.max(Math.abs(x), Math.abs(z));
  return m > RURAL_EXTENT && m <= FAR && !inRural(x, z) && !inIsle(x, z);
};

let baked = false;
/** Bake once, after the outskirts and the island (their seams are vertices of this mesh). `fine`: with the 25 m building land in the north and east. */
export function bakeFarField(fine = true) {
  if (baked) return;
  baked = true;
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) FAR_H[j * NX + i] = terrainHeight(FAR_XS[i], FAR_ZS[j]);
  if (ON && fine && FAR_LAND) bakeFine(farMeshHeight);
  if (ON) setFarSampler((x, z) => (inFar(x, z) ? (inFine(x, z) ? fineHeight(x, z) : farMeshHeight(x, z)) : null));
}
/** does the cell (i, j) need a collider: near the playable map, or land that one can stand on */
export function farSolid(i: number, j: number): boolean {
  if (Math.abs(FAR_XS[i] + FAR_XS[i + 1]) < 4200 && Math.abs(FAR_ZS[j] + FAR_ZS[j + 1]) < 4200) return true;
  const k = j * NX + i;
  return Math.max(FAR_H[k], FAR_H[k + 1], FAR_H[k + NX], FAR_H[k + NX + 1]) > SEA - 1;
}
