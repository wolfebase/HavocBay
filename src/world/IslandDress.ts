/**
 * Isla Fortuna dressing: palms along the beaches, jungle (broadleaf + palms) inland, rock armour on the airstrip
 * platform's sea walls and boulders under the cliffs. Tree spots are returned for buildVegetation (deterministic).
 * All standing rocks merge into ONE vertex-coloured geometry handed to the Kit's single 'wall' (solid) material,
 * so this file creates no material of its own (<= 4 for the whole island kit); palms stay instanced via
 * buildVegetation. Build-time only: there is no update loop, so no per-frame visibility or matrix writes exist
 * here (distance culling happens in Materials.updateDistanceCull on the merged mesh).
 */
import * as THREE from 'three';
import { terrainHeight, SEA, type Rng } from './Layout';
import { GRADED } from './Heightfield';
import { coastD, cliffMask, ISLE, ISLE_PADS, BRIDGE, STRIP, inIsle, airstripClear, RESORT, CLUB, HARBOUR } from './IslandLayout';
import { IPADW, sampleIsleW, jungleAt } from './IslandField';
import { mergeGeos, tint } from './Materials';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';
import type { TreeSpot } from './Props';

/** Distance to the nearest island road / bridge centreline (only roads that touch the island). */
function roadDist(roads: { pts: [number, number][] }[], x: number, z: number): number {
  let best = Infinity;
  for (const r of roads) for (let i = 0; i < r.pts.length - 1; i += 1) {
    const [ax, az] = r.pts[i], dx = r.pts[i + 1][0] - ax, dz = r.pts[i + 1][1] - az;
    if (Math.abs(x - ax) > 40 || Math.abs(z - az) > 40) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

export function buildIslandDress(c: RuralCtx, k: Kit, R: Rng): TreeSpot[] {
  const roads = GRADED.filter((g) => g.pts.some(([x, z]) => inIsle(x, z)));
  // One front per building: no tree, rock or lamp inside the resort, club
  // or harbour front clearance, so their single sign/front reads at rest.
  const FRONT_CLEAR = 14;
  const frontClear = (x: number, z: number) =>
    Math.hypot(x - RESORT.x, z - RESORT.z) < FRONT_CLEAR ||
    Math.hypot(x - CLUB.x, z - CLUB.z) < FRONT_CLEAR ||
    Math.hypot(x - HARBOUR.x, z - HARBOUR.z) < FRONT_CLEAR;
  const onPad = (x: number, z: number, m: number) => ISLE_PADS.some((p) =>
    p.round ? Math.hypot(x - p.x, z - p.z) < p.hx + m : Math.abs(x - p.x) < p.hx + m && Math.abs(z - p.z) < p.hz + m);
  const keepOut = (x: number, z: number) => {
    if (frontClear(x, z)) return true;
    if (sampleIsleW(IPADW, x, z) > 0.05) return true;
    if (airstripClear(x, z)) return true;
    for (const p of ISLE_PADS) {
      const m = 8;
      if (p.round ? Math.hypot(x - p.x, z - p.z) < p.hx + m : Math.abs(x - p.x) < p.hx + m && Math.abs(z - p.z) < p.hz + m) return true;
    }
    if (Math.abs(x - BRIDGE.x) < 26 && z < BRIDGE.anchorS + 24) return true;
    return roadDist(roads, x, z) < 10;
  };
  const trees: TreeSpot[] = [];
  const S = 6;
  for (let z = ISLE.z0 + 60; z < ISLE.z1 - 60; z += S) for (let x = ISLE.x0 + 60; x < ISLE.x1 - 40; x += S) {
    const px = x + (R() - 0.5) * S * 0.9, pz = z + (R() - 0.5) * S * 0.9, r = R(), r2 = R();
    const D = coastD(px, pz);
    if (D < 3) continue;
    const y = terrainHeight(px, pz);
    if (y < SEA + 0.8) continue;
    const slope = Math.hypot(terrainHeight(px + 2, pz) - terrainHeight(px - 2, pz), terrainHeight(px, pz + 2) - terrainHeight(px, pz - 2)) / 4;
    if (slope > 0.75) continue;
    const beach = D < 26 && cliffMask(px, pz) < 0.45;
    const jungle = jungleAt(px, pz, y);
    let kind: TreeSpot['kind'] | null = null, scale = 1;
    if (beach && r < 0.2) { kind = 'palm'; scale = 1.0 + r2 * 0.5; }
    else if (jungle > 0.15 && r < jungle * 0.85) { kind = r2 < 0.38 ? 'palm' : 'park'; scale = kind === 'palm' ? 1.1 + R() * 0.5 : 1.0 + R() * 0.6; }
    else if (D > 20 && r < 0.03) { kind = 'park'; scale = 0.9 + r2 * 0.4; }
    if (!kind || keepOut(px, pz)) continue;
    trees.push({ x: px, z: pz, y: y - 0.1, kind, scale });
  }
  // Rock armour along the airstrip platform's sea walls (where the pad meets deep water) + boulders under cliffs.
  // Every rock is a tinted clone of one shared base geometry, collected here and merged once into a single
  // vertex-coloured geometry, so the Kit sees one 'wall' batch instead of one entry per rock. Scratch
  // transform objects are reused; the R() call order is unchanged, so placement stays deterministic.
  const rocks: THREE.BufferGeometry[] = [];
  const rockBase = new THREE.DodecahedronGeometry(1, 0);
  const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();
  const rock = (color: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, sx: number, sy: number, sz: number) => {
    _e.set(rx, ry, rz); _q.setFromEuler(_e); _m.compose(_v.set(x, y, z), _q, _s.set(sx, sy, sz));
    rocks.push(tint(rockBase.clone(), color).applyMatrix4(_m));
  };
  const pad = ISLE_PADS.find((p) => p.name === 'airstrip')!;
  for (let x = pad.x - pad.hx - 14; x <= pad.x + pad.hx + 14; x += 4.5) for (const s of [-1, 1]) {
    const z = STRIP.z + s * (pad.hz + 9), y = terrainHeight(x, z);
    if (y > SEA + 0.5 || y < SEA - 9) continue;
    rock(R() < 0.5 ? 0x8a857c : 0x9a948a, x + (R() - 0.5) * 2, Math.max(y, SEA - 2) + 0.4, z + (R() - 0.5) * 4, R(), R() * 6, R(), 2.2 + R() * 1.6, 1.6 + R(), 2.2 + R() * 1.6);
  }
  // (no armour across the runway ends: that is the 150 m overrun keep-clear)
  let boulders = 0;
  for (let i = 0; i < 2400 && boulders < 140; i++) {
    const x = ISLE.x0 + 80 + R() * (ISLE.x1 - ISLE.x0 - 120), z = ISLE.z0 + 80 + R() * (ISLE.z1 - ISLE.z0 - 160);
    const D = coastD(x, z);
    if (D > 2 || D < -14 || cliffMask(x, z) < 0.5) continue;
    if (Math.abs(x - BRIDGE.x) < 30) continue;
    if (frontClear(x, z) || onPad(x, z, 4)) continue; // boulders stay off every front / pad
    const y = terrainHeight(x, z), sc = 1.2 + R() * 2.4;
    if (airstripClear(x, z) && Math.max(y, SEA - 1.5) + sc * 1.3 > STRIP.y - 1.5) continue; // nothing proud of the runway keep-clear
    rock(0x7f7a72, x, Math.max(y, SEA - 1.5) + sc * 0.3, z, R(), R() * 6, R(), sc * 1.3, sc, sc * 1.1);
    boulders++;
  }
  if (rocks.length) {
    const merged = mergeGeos(rocks, true);
    for (const g of rocks) g.dispose();
    rockBase.dispose();
    if (merged) k.add('wall', merged);
  } else rockBase.dispose();
  return trees;
}
