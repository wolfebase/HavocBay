import { cityArt } from './CityArt';
import { lawnHook } from './Lawn';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { BLOCK, SIDEWALK, SLAB, CENTRAL_PARK, type Rng } from './Layout';
import type { Lot } from './BlockPlan';
import type { PropsBuilder, TreeSpot } from './Props';
import { pbrMaterial, hook, baseHook, worldUVHook, macroVariationHook, wetHook, addChunked, mat4, mergeGeos, tint, xf } from './Materials';
import { waterMaterial } from './Water';
import { landmarkLot } from './DistrictLandmarks';
import { mats } from '../render/Mats';

export interface Landmark { name: string; position: THREE.Vector3; }
export interface ParkInfo { x: number; z: number; w: number; d: number; kind: string; }

const LOT = BLOCK - SIDEWALK * 2; // 55
const GY = SLAB + 0.02;

/** Central park lake (in block CENTRAL_PARK[0]) - centre + radius, also used by city.isWater. */
export const LAKE = { x: (CENTRAL_PARK[0][0] + 1) * 82, z: (CENTRAL_PARK[0][1] + 1) * 82, r: 0 };

export function buildParks(group: THREE.Group, world: RAPIER.World, R: Rng, lots: Lot[], props: PropsBuilder, trees: TreeSpot[], landmarks: Landmark[], parks: ParkInfo[]) {
  const grassM: THREE.Matrix4[] = [], pathM: THREE.Matrix4[] = [], plazaM: THREE.Matrix4[] = [], ringM: THREE.Matrix4[] = [];
  const fountains: [number, number, number][] = [];
  for (const l of lots) {
    const { cx, cz } = l;
    const palmy = l.dist.key === 'beach' || l.dist.key === 'neon';
    // district landmark set-pieces (DistrictLandmarks.ts) replace the fountain; R() draws stay identical
    const lm = landmarkLot(l.bi, l.bj);
    if (l.kind === 'park' || l.kind === 'central') {
      parks.push({ x: cx, z: cz, w: LOT, d: LOT, kind: l.kind });
      (lm?.paved ? plazaM : grassM).push(mat4(cx, GY, cz, 0, LOT, 1, LOT));
      const diag = R() < 0.5;
      // paths: plus or X, with a ring round the centre feature
      if (lm?.clear) { /* set-piece lot: no paths */ }
      else if (diag) for (const a of [Math.PI / 4, -Math.PI / 4]) pathM.push(mat4(cx, GY + 0.006, cz, a, 3, 1, LOT * 1.38));
      else { pathM.push(mat4(cx, GY + 0.006, cz, 0, 3, 1, LOT)); pathM.push(mat4(cx, GY + 0.006, cz, Math.PI / 2, 3, 1, LOT)); }
      if (!lm?.clear) ringM.push(mat4(cx, GY + 0.008, cz, 0, 1));
      const isLake = l.kind === 'central' && l.bi === CENTRAL_PARK[0][0] && l.bj === CENTRAL_PARK[0][1];
      const isMonument = l.kind === 'central' && l.bi === CENTRAL_PARK[3][0] && l.bj === CENTRAL_PARK[3][1];
      if (isLake) lake(group, world, cx, cz, landmarks);
      else if (isMonument) monument(group, world, cx, cz, landmarks);
      else if (!lm) fountains.push([cx, cz, 1]);
      // trees in the four quadrants, away from paths
      const n = l.kind === 'central' ? 22 : 14 + Math.floor(R() * 8);
      for (let i = 0; i < n; i++) {
        const x = (R() - 0.5) * (LOT - 5), z = (R() - 0.5) * (LOT - 5);
        const onPath = diag ? Math.min(Math.abs(x - z), Math.abs(x + z)) < 3.5 : Math.min(Math.abs(x), Math.abs(z)) < 3.5;
        if (onPath || Math.hypot(x, z) < (isLake ? 25 : 10)) continue;
        const r = R();
        if (lm?.clear) { R(); continue; }
        trees.push({ x: cx + x, z: cz + z, y: GY, kind: palmy ? (r < 0.7 ? 'palm' : 'park') : r < 0.18 ? 'conifer' : 'park', scale: 1 + R() * 0.4 });
      }
      // benches facing the centre feature
      for (let k = 0; k < 4 && !lm?.clear; k++) {
        const a = (k / 4) * Math.PI * 2 + (diag ? 0 : Math.PI / 4);
        const rr = isLake ? 24 : 11.5;
        props.put('bench', cx + Math.cos(a) * rr, GY, cz + Math.sin(a) * rr, Math.atan2(Math.cos(a), Math.sin(a)));
      }
      if (!lm?.clear) props.put('bin', cx + 13, GY, cz + 2.5, 0);
    } else if (l.kind === 'plaza') {
      parks.push({ x: cx, z: cz, w: LOT, d: LOT, kind: 'plaza' });
      plazaM.push(mat4(cx, GY, cz, 0, LOT, 1, LOT));
      if (!lm || lm.fountain) fountains.push([cx, cz, 1.6]);
      if (!lm?.clear) for (const [x, z] of [[-18, -18], [18, -18], [-18, 18], [18, 18], [0, -20], [0, 20], [-20, 0], [20, 0]]) {
        props.put('grate', cx + x, GY - 0.18, cz + z, 0, false);
        trees.push({ x: cx + x, z: cz + z, y: GY, kind: 'street', scale: 1.15 });
      }
      for (let k = 0; k < 6 && !lm?.clear; k++) { const a = (k / 6) * Math.PI * 2; props.put('bench', cx + Math.cos(a) * 9.5, GY, cz + Math.sin(a) * 9.5, Math.atan2(Math.cos(a), Math.sin(a))); }
    }
  }
  const plane = new THREE.PlaneGeometry(1, 1); plane.rotateX(-Math.PI / 2);
  const grass = hook(pbrMaterial('leafy_grass', { color: 0xb8c890, normalScale: 0.8 }), 'parkgrass-v2' + (cityArt.lawns ? 'g' : ''), baseHook, worldUVHook(1 / 4), lawnHook(), macroVariationHook(0.3, 0.03), wetHook(0.6));
  grass.polygonOffset = true; grass.polygonOffsetFactor = -1; grass.polygonOffsetUnits = -1;
  addChunked(group, 'park-grass', plane, grass, grassM, undefined, 'receive');
  const gravel = hook(pbrMaterial('pavement_03', { color: 0xd8c8a8 }), 'parkpath-v1', baseHook, worldUVHook(1 / 3), wetHook(0.8));
  gravel.polygonOffset = true; gravel.polygonOffsetFactor = -2; gravel.polygonOffsetUnits = -2;
  addChunked(group, 'park-paths', plane, gravel, pathM, undefined, 'receive');
  const ring = new THREE.RingGeometry(7.5, 10.5, 40); ring.rotateX(-Math.PI / 2);
  addChunked(group, 'park-rings', ring, gravel, ringM, undefined, 'receive');
  const plaza = hook(pbrMaterial('pavement_03', { color: 0xe8e0d4 }), 'plaza-v1', baseHook, worldUVHook(1 / 2.5), macroVariationHook(0.1, 0.05), wetHook(0.9));
  plaza.polygonOffset = true; plaza.polygonOffsetFactor = -1; plaza.polygonOffsetUnits = -1;
  if (plazaM.length) addChunked(group, 'plazas', plane, plaza, plazaM, undefined, 'receive');
  buildFountains(group, world, fountains);
}

const stone = 0xc8c0b0;

function buildFountains(group: THREE.Group, world: RAPIER.World, list: [number, number, number][]) {
  if (!list.length) return;
  const basin = mergeGeos([
    tint(xf(new THREE.CylinderGeometry(4.3, 4.45, 0.4, 32), 0, 0.2, 0), stone),
    tint(xf(new THREE.TorusGeometry(4.1, 0.22, 6, 40), 0, 0.5, 0, 0, 1, 1, 1, Math.PI / 2), 0xd8d0c0),
    tint(xf(new THREE.CylinderGeometry(0.5, 0.8, 1.6, 12), 0, 0.8, 0), stone),
    tint(xf(new THREE.CylinderGeometry(1.6, 1.2, 0.25, 20), 0, 1.6, 0), stone),
    tint(xf(new THREE.CylinderGeometry(0.25, 0.35, 0.9, 10), 0, 2.1, 0), stone),
    tint(xf(new THREE.SphereGeometry(0.45, 12, 8), 0, 2.7, 0), 0xb89a60),
  ], true);
  const M = list.map(([x, z, s]) => mat4(x, SLAB, z, 0, s));
  addChunked(group, 'fountains', basin, mats.std({ vertexColors: true, roughness: 0.7 }), M);
  const disc = new THREE.CircleGeometry(3.95, 32); disc.rotateX(-Math.PI / 2); disc.translate(0, 0.45, 0);
  addChunked(group, 'fountain-water', disc, waterMaterial(null, 0.4), M, undefined, 'receive');
  // spray: translucent animated cones (cheap)
  const spray = new THREE.CylinderGeometry(0.05, 1.3, 1.6, 16, 1, true); spray.translate(0, 2.4, 0);
  const sprayMat = hook(new THREE.MeshStandardMaterial({ color: 0xdfefff, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.1, side: THREE.DoubleSide }), 'spray-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.a *= smoothstep(0.3, 0.7, hbN2(vec2(atan(vHbW.z, vHbW.x) * 6.0, vHbW.y * 3.0 - uTime * 4.0)));`);
  });
  addChunked(group, 'fountain-spray', spray, sprayMat, M, undefined, 'none');
  for (const [x, z, s] of list) world.createCollider(RAPIER.ColliderDesc.cylinder(0.35, 4.3 * s).setTranslation(x, SLAB + 0.35, z));
}

function lake(group: THREE.Group, world: RAPIER.World, cx: number, cz: number, landmarks: Landmark[]) {
  const r = 21;
  LAKE.x = cx; LAKE.z = cz; LAKE.r = r;
  // irregular shoreline
  const shape = new THREE.Shape();
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2, rr = r * (1 + 0.08 * Math.sin(a * 3) + 0.05 * Math.sin(a * 5 + 1));
    if (i === 0) shape.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else shape.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  const water = new THREE.Mesh(new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2), waterMaterial(null, 1.6));
  water.position.set(cx, GY + 0.04, cz);
  water.receiveShadow = true;
  group.add(water);
  const rim = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(shape.getPoints(48).map((p) => new THREE.Vector3(p.x, 0, -p.y)), true), 96, 0.35, 6, true),
    mats.std({ color: 0xb0a898, roughness: 0.9 }));
  rim.position.set(cx, GY + 0.05, cz);
  rim.receiveShadow = rim.castShadow = true;
  group.add(rim);
  // little island with a gazebo
  const gaz = new THREE.Group();
  const gm = mats.std({ color: 0xf0ece0, roughness: 0.6 });
  const roof = new THREE.Mesh(new THREE.ConeGeometry(3.2, 1.8, 8), mats.std({ color: 0x3f6a5a, roughness: 0.5, metalness: 0.4 }));
  roof.position.y = 4.1;
  gaz.add(roof);
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; const c = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 3.2, 6), gm); c.position.set(Math.cos(a) * 2.6, 1.8, Math.sin(a) * 2.6); gaz.add(c); }
  const base = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.8, 0.5, 16), mats.std({ color: 0x9a9080, roughness: 0.9 }));
  base.position.y = 0.2; gaz.add(base);
  gaz.position.set(cx + 6, GY, cz - 4);
  gaz.traverse((o) => { o.castShadow = o.receiveShadow = true; });
  group.add(gaz);
  world.createCollider(RAPIER.ColliderDesc.cylinder(2.2, 3.4).setTranslation(cx + 6, GY + 2.2, cz - 4));
  landmarks.push({ name: 'Grid Park Lake', position: new THREE.Vector3(cx, GY, cz) });
}

function monument(group: THREE.Group, world: RAPIER.World, cx: number, cz: number, landmarks: Landmark[]) {
  const mat = hook(new THREE.MeshStandardMaterial({ color: 0xe6e0d2, roughness: 0.55 }), 'monument-v1', baseHook, (s) => {
    // uplit at night
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(1.0, 0.85, 0.65) * uNight * 0.55 * exp(-max(vHbW.y - 0.5, 0.0) * 0.09) * (0.6 + 0.4 * abs(vHbN.x + vHbN.z));`);
  });
  const g = mergeGeos([
    xf(new THREE.BoxGeometry(12, 1.2, 12), 0, 0.6, 0), xf(new THREE.BoxGeometry(8, 1.2, 8), 0, 1.8, 0), xf(new THREE.BoxGeometry(4.2, 3, 4.2), 0, 3.9, 0),
    xf(new THREE.CylinderGeometry(1.0, 1.7, 26, 4, 1), 0, 18.4, 0, Math.PI / 4), xf(new THREE.ConeGeometry(1.0, 2.4, 4), 0, 32.6, 0, Math.PI / 4),
  ]);
  const m = new THREE.Mesh(g, mat);
  m.position.set(cx, SLAB, cz);
  m.castShadow = m.receiveShadow = true;
  group.add(m);
  world.createCollider(RAPIER.ColliderDesc.cuboid(6, 0.6, 6).setTranslation(cx, SLAB + 0.6, cz));
  world.createCollider(RAPIER.ColliderDesc.cuboid(4, 1.8, 4).setTranslation(cx, SLAB + 1.8, cz));
  world.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 14, 1.3).setTranslation(cx, SLAB + 17, cz));
  landmarks.push({ name: 'Founders Needle', position: new THREE.Vector3(cx, SLAB, cz) });
}
