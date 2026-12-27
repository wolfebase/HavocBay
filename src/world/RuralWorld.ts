/**
 * Outskirts orchestrator: builds the rural roads, dressing and points of interest on top of the baked heightfield
 * and exposes the `city.rural` API (road polylines, POIs, heightAt).
 */
import { buildCountry } from './RuralCountry';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { terrainHeight } from './Layout';
import { LAKE, DAM } from './RuralLayout';
import { GRADED } from './Heightfield';
import { waterMaterial } from './Water';
import { mat4, instanced } from './Materials';
import { globalUniforms } from '../render/Gfx';
import type { Landmark } from './Parks';
import type { Ramp } from './Coast';
import { buildRuralRoads, type Junction } from './RuralRoads';
import { buildRuralDressing } from './RuralDress';
import { buildRuralPOIs } from './RuralPOI';
import type { Rng } from './Layout';
import { buildBridge } from './Bridge';
import { buildIsland } from './IslandSites';
import type { TreeSpot } from './Props';
import { AIRSTRIPS, type Mooring, type Airstrip } from './IslandLayout';

export type RuralPoiKind = 'lookout' | 'mast' | 'lake' | 'dam' | 'quarry' | 'jump' | 'village' | 'gas' | 'diner' | 'turbines' | 'lighthouse' | 'farm' | 'vineyard' | 'forest' | 'junction'
  | 'bridge' | 'island' | 'harbour' | 'resort' | 'beachclub' | 'fort' | 'radar' | 'airstrip' | 'beach';
export interface RuralPoi { name: string; x: number; z: number; kind: RuralPoiKind }
export interface RuralRoad {
  name: string;
  kind: 'highway' | 'road' | 'mountain' | 'street' | 'dirt';
  /** paved/driven width (m) */
  width: number;
  /** lanes per direction (0 for single-track dirt) */
  lanesPerDir: number;
  /** centreline, 4 m spacing, [x, y, z] (y = road surface) */
  pts: [number, number, number][];
  /** grid connection points (city edge) this road starts/ends at, if any */
  connects: string[];
}
export interface RuralApi {
  roads: RuralRoad[];
  pois: RuralPoi[];
  /** rural T-junctions + the 7 city connections */
  junctions: Junction[];
  /** junction lamp heads (also appended to city.lamps after the first frame) */
  lamps: THREE.Vector3[];
  heightAt(x: number, z: number): number;
  /** Isla Fortuna harbour boat moorings (in >= 2.5 m of water; yaw = bow heading, forward = (sin yaw, cos yaw)) */
  moorings: Mooring[];
  /** usable airstrips: centre x/z, yaw = runway heading (either direction usable), length/width (m), surface y */
  airstrips: Airstrip[];
}

export interface RuralCtx {
  group: THREE.Group; world: RAPIER.World; lamps: THREE.Vector3[]; landmarks: Landmark[]; ramps: Ramp[]; pois: RuralPoi[];
  /** night light spill pools on the ground (lamps, canopy, neon): x, ground y, z, radius, colour, strength */
  /** additive light pools; tilt = surface pitch about +x (rad, rising toward +z) so pools hug sloped decks */
  spills: { x: number; y: number; z: number; r: number; c: number; k: number; tilt?: number }[];
  moorings: Mooring[];
}

/** Additive ground light pools (night only), one instanced draw for all rural spill. */
function buildSpills(c: RuralCtx) {
  if (!c.spills.length) return;
  const plane = new THREE.PlaneGeometry(1, 1); plane.rotateX(-Math.PI / 2);
  const M = c.spills.map((s) => s.tilt
    ? new THREE.Matrix4().compose(new THREE.Vector3(s.x, s.y + 0.07, s.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -s.tilt), new THREE.Vector3(s.r * 2, 1, s.r * 2))
    : mat4(s.x, s.y + 0.07, s.z, 0, s.r * 2, 1, s.r * 2));
  const C = c.spills.map((s) => new THREE.Color(s.c).multiplyScalar(s.k));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uNight: globalUniforms.uNight },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec2 vUv; flat varying vec3 vC; void main(){ vUv = uv; vC = instanceColor; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float uNight; varying vec2 vUv; flat varying vec3 vC; void main(){ float d = length(vUv - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.6); gl_FragColor = vec4(vC * a * uNight, 1.0); }',
  });
  const m = instanced(plane, mat, M, C, 'none', 'rural-light-pools');
  m.renderOrder = 2;
  c.group.add(m);
}

function buildLake(c: RuralCtx) {
  // water sheet clipped at the dam line so it never hangs over the valley
  const shape = new THREE.Shape();
  const N = 72;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const x = Math.cos(a) * LAKE.rx * 1.12, z = Math.min(DAM.z - LAKE.z - 1.5, Math.sin(a) * LAKE.rz * 1.12);
    if (i === 0) shape.moveTo(x, -z); else shape.lineTo(x, -z);
  }
  const geo = new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(geo, waterMaterial(null, 6));
  water.position.set(LAKE.x, LAKE.level, LAKE.z);
  water.receiveShadow = true;
  water.name = 'reservoir-water';
  c.group.add(water);

  // gravity dam: crest deck (drivable) + downstream face + buttress ribs + spillway lip
  const concrete = new THREE.MeshStandardMaterial({ color: 0xb9b4a8, roughness: 0.9 });
  const crestY = LAKE.level + 4, foot = Math.min(terrainHeight(DAM.x, DAM.z + 30), LAKE.level - 14);
  const L = DAM.w + 16;
  const unit = new THREE.BoxGeometry(1, 1, 1); unit.translate(0, 0.5, 0);
  const M: THREE.Matrix4[] = [
    mat4(DAM.x, foot - 2, DAM.z, 0, L, crestY - foot + 2, 10),              // main wall
    mat4(DAM.x, foot - 2, DAM.z + 9, 0, L - 8, (crestY - foot) * 0.55, 8),  // downstream toe
    mat4(DAM.x, crestY, DAM.z - 4.6, 0, L, 1.1, 0.8),                        // parapets
    mat4(DAM.x, crestY, DAM.z + 4.6, 0, L, 1.1, 0.8),
  ];
  for (let x = -DAM.w / 2 + 10; x <= DAM.w / 2 - 10; x += 14) M.push(mat4(DAM.x + x, foot - 2, DAM.z + 6, 0, 2.2, crestY - foot - 1, 4));
  c.group.add(instanced(unit, concrete, M, undefined, 'both', 'reservoir-dam'));
  const box = (x: number, y: number, z: number, hx: number, hy: number, hz: number) =>
    c.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(1.0));
  box(DAM.x, (crestY + foot - 2) / 2, DAM.z, L / 2, (crestY - foot + 2) / 2, 5);
  box(DAM.x, foot - 2 + (crestY - foot) * 0.275, DAM.z + 9, (L - 8) / 2, (crestY - foot) * 0.275, 4);
  for (const s of [-1, 1]) box(DAM.x, crestY + 0.55, DAM.z + s * 4.6, L / 2, 0.55, 0.4);
  c.pois.push({ name: 'Havoc Reservoir', x: LAKE.x, z: LAKE.z, kind: 'lake' });
  c.pois.push({ name: 'Greystone Dam', x: DAM.x, z: DAM.z, kind: 'dam' });
  c.landmarks.push({ name: 'Greystone Dam', position: new THREE.Vector3(DAM.x, crestY, DAM.z) });
}

/** One POI per name + kind, first registration wins: the rural kits (dressing, POIs,
 * farmsteads) each register their own, so a duplicate name must not become a
 * second roadside sign / blip. This file builds no POI signs or farmsteads of
 * its own; roadside signs live in the one roadside kit (RuralCountry). */
function dedupePois(pois: RuralPoi[]): RuralPoi[] {
  const seen = new Set<string>();
  return pois.filter((p) => {
    const k = `${p.name}|${p.kind}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Build everything rural (call after buildTerrain, which bakes the heightfield). */
/** isleTrees receives Isla Fortuna's tree spots (City renders them with buildVegetation). */
export function buildRural(group: THREE.Group, world: RAPIER.World, R: Rng, landmarks: Landmark[], ramps: Ramp[], isleTrees: TreeSpot[] = []): RuralApi {
  const lamps: THREE.Vector3[] = [];
  const root = new THREE.Group();
  root.name = 'rural';
  group.add(root);
  const c: RuralCtx = { group: root, world, lamps, landmarks, ramps, pois: [], spills: [], moorings: [] };
  buildLake(c);
  const junctions = buildRuralRoads(c);
  const dress = buildRuralDressing(c, R);
  console.info('[Rural] dressing', dress);
  buildRuralPOIs(c, R);
  try { console.info('[Rural] country', buildCountry(c)); } catch (e) { console.warn('[Rural] countryside dressing failed', e); }
  try { buildBridge(c); } catch (e) { console.warn('[Rural] Fortuna Bridge failed', e); }
  try { isleTrees.push(...buildIsland(c, R)); } catch (e) { console.warn('[Rural] Isla Fortuna failed', e); }
  // lamp heads sit 8.15 m above their ground (deck lamps above the sea floor)
  // (elevated lamps, i.e. the bridge deck, add their own slope-following pools)
  for (const l of lamps) { const g = terrainHeight(l.x, l.z), d = l.y - 8.15; if (d > g + 1.5) continue; c.spills.push({ x: l.x, y: g, z: l.z, r: 20, c: 0xff9e4d, k: 0.2 }); }
  buildSpills(c);
  c.pois = dedupePois(c.pois);
  const roads: RuralRoad[] = GRADED.map((g) => ({
    name: g.def.name, kind: g.def.kind, width: g.def.half * 2,
    lanesPerDir: g.def.kind === 'highway' ? 2 : g.def.kind === 'dirt' ? 0 : 1,
    pts: g.pts.map(([x, z], i) => [x, g.y[i], z] as [number, number, number]),
    connects: [],
  }));
  return { roads, pois: c.pois, junctions, lamps, heightAt: terrainHeight, moorings: c.moorings, airstrips: AIRSTRIPS };
}
