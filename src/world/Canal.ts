import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { CANAL, PITCH, HALF, ROAD, SIDEWALK, BLOCK, SLAB, type Rng } from './Layout';
import type { Lot } from './BlockPlan';
import type { TreeSpot } from './Props';
import type { Landmark } from './Parks';
import { pbrMaterial, hook, baseHook, worldUVHook, wetHook, macroVariationHook, instanced, mat4 } from './Materials';
import { waterMaterial } from './Water';
import { addRamp, type Ramp } from './Coast';
import { CANAL_X0, CANAL_X1, END, depthAt, floorHalf, troughMesh, solidTriangles, DRAIN_DECKS, DECK_Y0 } from './CanalShape';

/** Storm-drain canal (drained, sloped concrete banks) through the blocks of CANAL_ROW. Roads cross on bridges. Its shape: CanalShape.ts. */
export { CANAL_X0, CANAL_X1 };
const Z0 = CANAL.z - CANAL.half, Z1 = CANAL.z + CANAL.half;

/** Hole to cut out of the flat ground collider. */
export const CANAL_HOLE: [number, number, number, number] = [CANAL_X0, CANAL_X1, Z0, Z1];

/** True if (x,z) is over a bridge (road + both sidewalks) crossing the canal. */
export function onCanalBridge(x: number): boolean {
  const k = Math.round(x / PITCH);
  return Math.abs(x - k * PITCH) <= ROAD / 2 + SIDEWALK && Math.abs(k) < HALF;
}

/** Height of the canal floor/banks at (x,z), or null if outside the canal opening (or on a bridge). */
export function canalHeight(x: number, z: number): number | null {
  if (x <= CANAL_X0 || x >= CANAL_X1 || z <= Z0 || z >= Z1) return null;
  if (onCanalBridge(x)) return Math.abs(x - Math.round(x / PITCH) * PITCH) <= ROAD / 2 ? 0 : SLAB;
  const d = depthAt(x), bh = floorHalf(d);
  const az = Math.abs(z - CANAL.z);
  if (az <= bh) return -d;
  return -d * (1 - (az - bh) / (CANAL.half - bh));
}

export interface CanalOut { extraSlabs: [number, number, number, number][]; }

export function buildCanal(group: THREE.Group, world: RAPIER.World, R: Rng, lots: Lot[], trees: TreeSpot[], landmarks: Landmark[], ramps: Ramp[]): CanalOut {
  const extraSlabs: [number, number, number, number][] = [];
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) =>
    world.createCollider(RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2).setFriction(1.0));
  // ---- slab strips either side of the cut + sidewalk pieces that become bridge walkways ----
  const H = BLOCK / 2, sideW = (H - CANAL.half);
  for (const l of lots) {
    if (l.kind !== 'canal') continue;
    for (const s of [-1, 1]) {
      const zc = l.cz + s * (CANAL.half + sideW / 2);
      extraSlabs.push([l.cx, zc, BLOCK, sideW]);
      box(l.cx - H, l.cx + H, 0, SLAB, zc - sideW / 2, zc + sideW / 2);
      const xc = l.cx + s * (H - SIDEWALK / 2);
      extraSlabs.push([xc, l.cz, SIDEWALK, CANAL.half * 2]);
      box(xc - SIDEWALK / 2, xc + SIDEWALK / 2, -1.2, SLAB, Z0, Z1);
      // trees along the canal edge strips
      for (let t = -H + 10; t <= H - 10; t += 11) if (Math.abs(t) > 3) trees.push({ x: l.cx + t, z: l.cz + s * (CANAL.half + 3), y: SLAB, kind: 'street', scale: 0.85 + R() * 0.3 });
    }
  }
  // ---- bridge decks for the N/S roads ----
  const deckM: THREE.Matrix4[] = [], parM: THREE.Matrix4[] = [];
  for (let k = -HALF + 1; k < HALF; k++) {
    const x = k * PITCH;
    box(x - ROAD / 2, x + ROAD / 2, -1.2, 0, Z0, Z1);
    const W = ROAD + SIDEWALK * 2;
    deckM.push(mat4(x, -1.25, CANAL.z, 0, W, 1.22, CANAL.half * 2 + 1.0));
    for (const s of [-1, 1]) {
      const px = x + s * (W / 2 - 0.2);
      parM.push(mat4(px, SLAB, CANAL.z, 0, 0.4, 0.95, CANAL.half * 2 + 1.0));
      box(px - 0.2, px + 0.2, SLAB, SLAB + 0.95, Z0 - 0.5, Z1 + 0.5);
    }
  }
  // ---- thin decks under the walk-in buildings of this row, with the bridges' parapets along their open sides ----
  for (const [x, h] of DRAIN_DECKS) {
    box(x - h, x + h, DECK_Y0, SLAB, Z0, Z1);
    deckM.push(mat4(x, DECK_Y0, CANAL.z, 0, h * 2, SLAB - DECK_Y0 - 0.01, CANAL.half * 2));
    for (const s of [-1, 1]) {
      const px = x + s * (h - 0.1);
      parM.push(mat4(px, SLAB - 0.01, CANAL.z, 0, 0.2, 0.95, CANAL.half * 2));
      box(px - 0.1, px + 0.1, SLAB, SLAB + 0.95, Z0, Z1);
    }
  }
  // ---- trough mesh (floor + sloped banks + sloped end ramps) ----
  const { pos, idx } = troughMesh();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = hook(pbrMaterial('concrete_floor_02', { color: 0xb8b4ac, normalScale: 0.7 }), 'canal-v1', baseHook, worldUVHook(1 / 4), macroVariationHook(0.15, 0.03), (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      {
        float az = abs(vHbW.z - ${CANAL.z.toFixed(1)});
        // expansion joints, centre-line wet streak, algae/silt near the bottom, tide marks on banks
        float joint = 1.0 - 0.5 * (1.0 - smoothstep(0.0, 0.06, abs(fract(vHbW.x / 10.0) - 0.5) * 10.0 - 4.9));
        float wetC = 1.0 - smoothstep(1.2, 3.5, az);
        float silt = smoothstep(-3.5, -4.9, vHbW.y) * smoothstep(0.35, 0.7, hbFbm(vHbW.xz * 0.25));
        float tide = smoothstep(0.02, 0.0, abs(vHbW.y + 3.2 + 0.3 * hbN2(vHbW.xz * 0.1)) - 0.25) * 0.25;
        diffuseColor.rgb *= joint * mix(1.0, 0.5, wetC) * (1.0 - tide);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.22, 0.24, 0.14), silt * 0.6);
      }`);
  }, wetHook(1.0));
  const trough = new THREE.Mesh(geo, mat);
  trough.receiveShadow = true;
  trough.name = 'canal-trough'; trough.userData.landmark = true; // ground: FrameBudgetGovernor must not hide it from far away
  group.add(trough);
  world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(pos), new Uint32Array(solidTriangles(pos, idx))).setFriction(1.0));
  // trickle of water in the low-flow channel
  const wg = new THREE.PlaneGeometry(CANAL_X1 - CANAL_X0 - END * 2, 2.6);
  wg.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(wg, waterMaterial(null, 0.15));
  water.position.set(0, -CANAL.depth + 0.04, CANAL.z);
  water.name = 'canal-water'; water.userData.landmark = true;
  group.add(water);
  // bridge decks + parapets
  const unit = new THREE.BoxGeometry(1, 1, 1); unit.translate(0, 0.5, 0);
  const conc = hook(pbrMaterial('concrete_floor_02', { color: 0xa8a49c }), 'bridge-v1', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      {
        vec2 hbUv = (abs(vHbN.x) > 0.5 ? vHbW.zy : abs(vHbN.z) > 0.5 ? vHbW.xy : vHbW.xz) / 4.0;
        #ifdef USE_MAP
          vMapUv = hbUv;
        #endif
        #ifdef USE_NORMALMAP
          vNormalMapUv = hbUv;
        #endif
        #ifdef USE_ROUGHNESSMAP
          vRoughnessMapUv = hbUv;
        #endif
      }`);
  });
  group.add(instanced(unit, conc, deckM, undefined, 'both', 'canal-bridges'));
  group.add(instanced(unit, conc, parM, undefined, 'both', 'canal-parapets'));
  // jump ramps across the cut (north strip -> south strip) in two blocks
  const cl = lots.filter((l) => l.kind === 'canal');
  for (const l of [cl[2], cl[cl.length - 3]]) {
    if (!l) continue;
    addRamp(group, world, ramps, 'Storm Drain Jump', l.cx, SLAB, l.cz - H + 4, 0, 10, 7, 2.2);
  }
  landmarks.push({ name: 'Storm Drain', position: new THREE.Vector3(0, -CANAL.depth, CANAL.z) });
  landmarks.push({ name: 'Storm Drain West Ramp', position: new THREE.Vector3(CANAL_X0 + 2, 0, CANAL.z) });
  return { extraSlabs };
}
