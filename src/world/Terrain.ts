import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { OUTER, SEA, QUAY_X, BEACH_Z, NORTH_FLAT, EAST_FLAT } from './Layout';
import { hook, baseHook, texDiff, wetHook, nightGroundHook } from './Materials';
import { FAR_XS, FAR_ZS, inRural } from './RuralLayout';
import { probeRapier, bakeHeightfield, buildHeightfieldColliders } from './Heightfield';
import { buildRuralTerrain } from './RuralTerrain';
import { inIsle } from './IslandLayout';
import { bakeFarField, FAR_H, farSolid } from './FarField';
import { inFine, fineOn } from './FarFine';
import { buildFineLand } from './FarDress';
import { IS_MOBILE } from '../core/Tier';
import { bakeIsland, buildIslandColliders, buildIslandTerrain } from './IslandField';

/** Triangle counts of the terrain meshes (budget report / diagnostics). */
export const terrainStats = { farTris: 0, ruralNear: 0, ruralFar: 0, isleNear: 0 };

/** Shared ground material: city-edge beach/docks/boardwalk + outskirts splat (aSplat), triplanar rock, snow. */
export function terrainMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  const T = { tSand: { value: texDiff('coast_sand_01') }, tGrass: { value: texDiff('leafy_grass') }, tConc: { value: texDiff('concrete_floor_02') } };
  return hook(mat, 'terrain-v9', baseHook, (s) => {
    Object.assign(s.uniforms, T);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aSplat; varying vec4 vSplat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = aSplat;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vSplat;')
      .replace('#include <common>', '#include <common>\nuniform sampler2D tSand; uniform sampler2D tGrass; uniform sampler2D tConc; float hbTR;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 p = vHbW.xz; float h = vHbW.y;
          float slope = 1.0 - clamp(vHbN.y, 0.0, 1.0);
          float mv = hbFbm(p * 0.008);
          vec3 sand = texture2D(tSand, p / 4.0).rgb * vec3(1.06, 1.0, 0.9) * (0.9 + 0.2 * mv);
          vec3 grass = texture2D(tGrass, p / 5.0).rgb * mix(vec3(0.56, 0.92, 0.6), vec3(0.76, 1.0, 0.64), mv) * (0.82 + 0.36 * hbFbm(p * 0.0031 + 11.0)); // meadow greens with broad light / dark sweeps (read from the air)
          grass = mix(grass, grass * vec3(1.2, 1.05, 0.7), smoothstep(0.55, 0.75, hbFbm(p * 0.02)) * 0.6); // dry patches
          vec3 conc = texture2D(tConc, p / 4.0).rgb * 0.95;
          vec3 tw = pow(abs(vHbN), vec3(4.0)); tw /= (tw.x + tw.y + tw.z);
          vec3 rock = (texture2D(tConc, vHbW.zy / 9.0).rgb * tw.x + texture2D(tConc, vHbW.xz / 9.0).rgb * tw.y + texture2D(tConc, vHbW.xy / 9.0).rgb * tw.z) * vec3(0.62, 0.56, 0.5);
          rock *= 0.8 + 0.35 * hbFbm(p * 0.05 + h * 0.03);
          float beach = step(${(OUTER - 0.01).toFixed(2)}, p.y) * step(${(-OUTER).toFixed(2)}, p.x) * step(p.y, 900.0) * (1.0 - smoothstep(4.0, 9.0, h)); // only the shore, not the hills far east of it
          float docks = step(p.x, ${(-OUTER + 0.01).toFixed(2)}) * step(${QUAY_X.toFixed(1)} - 0.5, p.x) * step(p.y, ${(OUTER + 0.01).toFixed(2)}) * step(${NORTH_FLAT.toFixed(1)}, p.y);
          vec3 c = grass;
          hbTR = 0.95;
          // sand on the beach + low coastal ground everywhere near sea level
          // the flats around the grid lie at y = 0, as low as a beach, but they are inland: grass, not a brown plate
          float inland = step(p.y, ${(OUTER - 0.01).toFixed(2)}) * step(${(-OUTER).toFixed(2)}, p.x) * smoothstep(-0.35, -0.05, h);
          float sandy = max(beach, (1.0 - smoothstep(${(SEA + 1.2).toFixed(2)}, ${(SEA + 3.5).toFixed(2)}, h)) * (1.0 - inland));
          c = mix(c, sand, sandy);
          // wet sand band at the water line
          float wet = 1.0 - smoothstep(${(SEA + 0.05).toFixed(2)}, ${(SEA + 0.55).toFixed(2)}, h);
          c *= 1.0 - 0.38 * wet; hbTR = mix(hbTR, 0.35, wet);
          // boardwalk planks
          float bw = beach * step(p.y, ${BEACH_Z.toFixed(1)}) * step(p.x, ${EAST_FLAT.toFixed(1)});
          float plank = fract(p.x / 0.28);
          vec3 wood = vec3(0.42, 0.3, 0.2) * (0.8 + 0.3 * hbH1(vec2(floor(p.x / 0.28), floor(p.y / 4.0 + hbH1(vec2(floor(p.x / 0.28), 1.0)))))) * (1.0 - 0.5 * smoothstep(0.9, 1.0, plank));
          c = mix(c, wood, bw); hbTR = mix(hbTR, 0.8, bw);
          // concrete docks apron with painted bay lines
          float lines = step(0.985, fract((p.x + 3.0) / 40.0));
          vec3 dockc = mix(conc, vec3(0.75, 0.62, 0.2), lines * step(${(QUAY_X + 6).toFixed(1)}, p.x));
          dockc = mix(dockc, vec3(0.8, 0.65, 0.1), step(p.x, ${(QUAY_X + 1.2).toFixed(1)})); // quay edge stripe
          c = mix(c, dockc, docks);
          // seabed below the water line
          c = mix(c, sand * 0.55, 1.0 - smoothstep(${(SEA - 0.6).toFixed(2)}, ${SEA.toFixed(2)}, h));
          // ---- outskirts splat ----
          vec4 sp = vSplat;
          float dryN = hbFbm(p * 0.011 + 7.0);
          float dry = clamp(sp.a * 0.9 + smoothstep(40.0, 150.0, h) * 0.45 + (dryN - 0.5) * 0.6, 0.0, 1.0);
          c = mix(c, grass * vec3(1.2, 1.06, 0.8), dry * 0.55);
          // pine forest floor: dark green with needle-litter brown patches
          vec3 needles = mix(grass * vec3(0.5, 0.58, 0.42), vec3(0.24, 0.17, 0.11), smoothstep(0.45, 0.7, hbFbm(p * 0.09)));
          c = mix(c, needles, sp.b * 0.85);
          // farmland: rectangular fields with crop rows; type per field from a hash
          if (sp.g > 0.01) {
            vec2 fc = floor(p / vec2(92.0, 68.0)); float fh = hbH1(fc + 3.7);
            vec2 fl = fract(p / vec2(92.0, 68.0));
            float row = fh > 0.5 ? p.x : p.y, along = fh > 0.5 ? p.y : p.x;
            // ~0.65 m crop rows with a hand-drilled wobble; plants vary along the row; AA'd to the average far away
            float rr = row / 0.65 + (hbN2(vec2(along * 0.05, row * 0.01)) - 0.5) * 0.6;
            float fr = abs(fract(rr) - 0.5) * 2.0;
            float aaR = clamp(fwidth(rr) * 1.2, 0.0, 1.0);
            float crop = mix(1.0 - smoothstep(0.2, 0.55, fr), 0.42, aaR);
            float plant = crop * mix(0.55 + 0.7 * hbN2(vec2(along * 1.7, rr * 3.0)), 1.0, aaR);
            vec3 soil = vec3(0.34, 0.25, 0.17) * (0.8 + 0.35 * hbN2(p * 0.7));
            vec3 soilD = soil * 0.62;
            vec3 field = fh < 0.25 ? mix(soilD, soil * 1.08, crop)                                          // ploughed ridges
                       : fh < 0.55 ? mix(soilD, vec3(0.24, 0.38, 0.1) * (0.85 + 0.3 * hbN2(p * 1.3)), plant)  // green crop rows
                       : fh < 0.85 ? mix(vec3(0.5, 0.4, 0.2), vec3(0.74, 0.62, 0.32) * (0.85 + 0.25 * hbN2(p * 2.3)), 0.55 + 0.45 * crop) // wheat
                       : mix(grass * 0.95, vec3(0.5, 0.46, 0.22), 0.4);                                        // hay meadow
            float edge = 1.0 - smoothstep(0.0, 0.025, min(min(fl.x, 1.0 - fl.x), min(fl.y, 1.0 - fl.y)));
            field = mix(field, grass * 0.8, edge);
            c = mix(c, field, sp.g);
          }
          // desert scrub: sandy tan ground with rocky streaks
          vec3 tanC = sand * vec3(1.05, 0.88, 0.7) * (0.85 + 0.3 * hbFbm(p * 0.03));
          c = mix(c, mix(tanC, rock * 1.1, smoothstep(0.6, 0.8, hbFbm(p * 0.02 + 2.0)) * 0.6), sp.a * 0.85);
          // dirt tracks / quarry floor
          vec3 dirt = sand * vec3(0.72, 0.56, 0.42) * (0.75 + 0.4 * hbN2(p * 0.4));
          c = mix(c, dirt, sp.r);
          hbTR = mix(hbTR, 1.0, sp.r);
          // rock on steep slopes (stronger on the mountain), snow above ~230 m on flatter ground
          float rk = smoothstep(0.32, 0.55, slope + smoothstep(120.0, 240.0, h) * 0.18 + (hbFbm(p * 0.03) - 0.5) * 0.15);
          c = mix(c, rock, rk * (1.0 - docks) * step(${(SEA + 0.5).toFixed(2)}, h));
          float snow = smoothstep(222.0, 238.0, h + (hbFbm(p * 0.04) - 0.5) * 18.0) * (1.0 - smoothstep(0.45, 0.7, slope));
          c = mix(c, mix(vec3(0.9, 0.92, 0.95), vec3(0.55, 0.61, 0.74), uNight), snow); hbTR = mix(hbTR, 0.55, snow);
          diffuseColor.rgb = c;
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hbTR;')
      // moonlit sand: open beaches away from the city glow (Isla Fortuna, far shores) keep a faint silver read at night
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float hbMs = max(1.0 - smoothstep(${(SEA + 1.2).toFixed(2)}, ${(SEA + 3.5).toFixed(2)}, vHbW.y), vSplat.a * step(1500.0, vHbW.z));
          hbMs *= step(${(SEA - 0.2).toFixed(2)}, vHbW.y) * (1.0 - step(${(OUTER - 0.01).toFixed(2)}, vHbW.z) * step(vHbW.z, 900.0) * step(${(-OUTER).toFixed(2)}, vHbW.x));
          totalEmissiveRadiance += diffuseColor.rgb * vec3(0.85, 0.92, 1.0) * hbMs * 0.22 * smoothstep(0.3, 0.9, uNight); }`);
  }, wetHook(0.7), nightGroundHook(0.55, 0.65));
}

/**
 * Natural ground outside the drivable grid: beach, docks apron, flats, hills, seabed.
 * One mesh (non-uniform grid, finer near the coast) + trimesh colliders near the playable area.
 */
export function buildTerrain(group: THREE.Group, world: RAPIER.World) {
  // outskirts heightfield first: terrainHeight() samples it from here on
  probeRapier();
  bakeHeightfield();
  bakeIsland();
  bakeFarField(!IS_MOBILE); // phones keep the coarse far land, and its heights
  const mat = terrainMaterial();
  const xs = FAR_XS, zs = FAR_ZS;
  const nx = xs.length, nz = zs.length;
  const H = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = xs[i], z = zs[j];
    let h = FAR_H[j * nx + i];
    if (Math.abs(x) < OUTER - 0.01 && Math.abs(z) < OUTER - 0.01) h = -0.5; // under the asphalt
    H[j * nx + i] = h;
  }
  const pos = new Float32Array(nx * nz * 3);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; pos[k * 3] = xs[i]; pos[k * 3 + 1] = H[k]; pos[k * 3 + 2] = zs[j]; }
  const idx: number[] = [], colIdx: number[] = [];
  const inside = (x: number, z: number) => Math.abs(x) < OUTER - 0.01 && Math.abs(z) < OUTER - 0.01;
  // flat-collider rectangle (covered by a cuboid in buildGroundColliders)
  const flat = (x: number, z: number) => x >= QUAY_X - 0.01 && x <= EAST_FLAT && z >= NORTH_FLAT && z <= OUTER + 0.01 && !(x < -OUTER && z > OUTER - 0.01);
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    const cx = (xs[i] + xs[i + 1]) / 2, cz = (zs[j] + zs[j + 1]) / 2;
    if (inside(cx, cz) || inRural(cx, cz) || inIsle(cx, cz) || inFine(cx, cz)) continue;
    idx.push(a, c, b, b, c, d);
    if (farSolid(i, j) && !flat(cx, cz)) colIdx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSplat', new THREE.BufferAttribute(new Uint8Array(nx * nz * 4), 4, true));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = 'terrain';
  group.add(mesh);
  terrainStats.farTris = idx.length / 3;
  // colliders: trimesh for slopes/beach/seabed, cuboids for the flat land, heightfields for the outskirts
  if (colIdx.length) world.createCollider(RAPIER.ColliderDesc.trimesh(pos, new Uint32Array(colIdx)).setFriction(0.9));
  buildHeightfieldColliders(world);
  if (fineOn()) buildFineLand(group, world, mat);
  const rt = buildRuralTerrain(group, mat);
  terrainStats.ruralNear = rt.near; terrainStats.ruralFar = rt.far;
  buildIslandColliders(world);
  terrainStats.isleNear = buildIslandTerrain(group, mat);
  return mat;
}

/** Flat land cuboids (top at y=0). holes: rectangles [x0,x1,z0,z1] to leave open (e.g. the storm drain). */
export function buildGroundColliders(world: RAPIER.World, holes: [number, number, number, number][]) {
  let rects: [number, number, number, number][] = [
    [QUAY_X, EAST_FLAT, NORTH_FLAT, OUTER],
    [-OUTER, EAST_FLAT, OUTER, BEACH_Z],
  ];
  for (const [hx0, hx1, hz0, hz1] of holes) {
    const next: typeof rects = [];
    for (const r of rects) {
      const [x0, x1, z0, z1] = r;
      if (hx1 <= x0 || hx0 >= x1 || hz1 <= z0 || hz0 >= z1) { next.push(r); continue; }
      if (hz0 > z0) next.push([x0, x1, z0, hz0]);
      if (hz1 < z1) next.push([x0, x1, hz1, z1]);
      const iz0 = Math.max(z0, hz0), iz1 = Math.min(z1, hz1);
      if (hx0 > x0) next.push([x0, hx0, iz0, iz1]);
      if (hx1 < x1) next.push([hx1, x1, iz0, iz1]);
    }
    rects = next;
  }
  for (const [x0, x1, z0, z1] of rects) {
    world.createCollider(RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, 2, (z1 - z0) / 2).setTranslation((x0 + x1) / 2, -2, (z0 + z1) / 2).setFriction(1.0));
  }
  // safety net far below everything
  world.createCollider(RAPIER.ColliderDesc.cuboid(4000, 1, 4000).setTranslation(0, -26, 0));
}
