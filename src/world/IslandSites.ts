/**
 * Isla Fortuna points of interest, part 2: Fort Esperanza (IslandFort.ts; its cannon ramps are stunt jumps in
 * city.ramps), Radar Hill (dome on the peak) and Fortuna Airstrip (600 m runway with markings,
 * edge lights, hangar, taxiway, windsock). Also the island orchestrator buildIsland().
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { terrainHeight, type Rng } from './Layout';
import { PEAK, STRIP, ISLE_ROADS } from './IslandLayout';
import { mergeGeos, mat4 } from './Materials';
import { asphalt } from './Landmarks';
import { addBeacons } from './Rooftops';
import { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';
import type { TreeSpot } from './Props';
import { buildIslandPOIs, SignAtlas, kitLamp } from './IslandPOI';
import { buildIslandDress } from './IslandDress';
import { buildFort } from './IslandFort';

const M = (x: number, y: number, z: number, yaw = 0) => new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);

// ---------------------------------------------------------------- Radar Hill
function radar(c: RuralCtx, k: Kit, beacons: THREE.Matrix4[], ph: number[]) {
  const y = terrainHeight(PEAK.x, PEAK.z), x = PEAK.x - 2, z = PEAK.z + 2;
  k.cyl('wall', x, y - 0.5, z, 7.2, 7.5, 0xe6e6e2, 16, true);
  k.cyl('metal', x, y + 7, z, 7.8, 0.4, 0x5a5e64, 16);
  const dome = new THREE.IcosahedronGeometry(9, 2); dome.translate(0, 7 + 6.6, 0);
  k.put('wall', dome, 0xf4f4f2, M(x, y, z));
  c.world.createCollider(RAPIER.ColliderDesc.ball(9).setTranslation(x, y + 13.6, z));
  const hut = k.building(x + 13, z - 4, 6, 4, 3, 0xd8d4cc, 0.6);
  k.box('metal', x + 13, hut + 3, z - 4, 1, 1.4, 1, 0x8a8e92, 0, false);
  const rp = ISLE_ROADS.find((r) => r.name === 'Radar Hill Road')!.pts, re = rp[rp.length - 1], rq = rp[rp.length - 2];
  const gate = Math.atan2((re[1] + rq[1]) / 2 - PEAK.z, (re[0] + rq[0]) / 2 - PEAK.x);
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2, fx = PEAK.x + Math.cos(a) * 22, fz = PEAK.z + Math.sin(a) * 22;
    if (Math.abs(Math.atan2(Math.sin(a - gate), Math.cos(a - gate))) < 0.42) continue; // gate where the road comes in
    k.cyl('metal', fx, terrainHeight(fx, fz), fz, 0.05, 2.2, 0x6a6e72, 5);
  }
  for (const a of [0.4, 2.5, 4.4]) k.add('white', new THREE.BoxGeometry(0.6, 0.4, 0.3).translate(x + Math.cos(a) * 8.4, y + 0.6, z + Math.sin(a) * 8.4));
  c.spills.push({ x, y, z, r: 16, c: 0xdfe8ff, k: 0.25 });
  k.cyl('metal', x + 8, y, z + 6, 0.2, 18, 0x9a9ea2, 6);
  beacons.push(mat4(x + 8, y + 18.4, z + 6), mat4(x, y + 22.8, z)); ph.push(0.1, 0.6);
  c.pois.push({ name: 'Radar Hill', x: PEAK.x, z: PEAK.z, kind: 'radar' });
  c.landmarks.push({ name: 'Radar Hill', position: new THREE.Vector3(PEAK.x, y, PEAK.z) });
}

// ---------------------------------------------------------------- Fortuna Airstrip
function airstrip(c: RuralCtx, k: Kit, sg: SignAtlas) {
  const { x: cx, z: cz, len: L, w: W, y } = STRIP, x0 = cx - L / 2;
  const strip = (pts: [number, number, number][], half: number, along0: number) => {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    let dist = along0;
    pts.forEach((p, i) => {
      if (i) dist += Math.hypot(p[0] - pts[i - 1][0], p[2] - pts[i - 1][2]);
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1, nx = -(b[2] - a[2]) / l, nz = (b[0] - a[0]) / l;
      for (const s of [-1, 1]) { pos.push(p[0] + nx * half * s, p[1], p[2] + nz * half * s); uv.push(dist, s); }
      if (i) { const q = i * 2; idx.push(q - 2, q, q - 1, q - 1, q, q + 1); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    if (g.getAttribute('normal').getY(0) < 0) { const ix = g.getIndex()!.array as Uint16Array; for (let t = 0; t < ix.length; t += 3) { const tmp = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = tmp; } g.computeVertexNormals(); }
    return g;
  };
  const rw: [number, number, number][] = [];
  for (let s = 0; s <= L + 0.1; s += 20) rw.push([x0 + s, y + 0.04, cz]);
  const mat = asphalt('isle-runway-v1', `
    float ac = q.y * ${(W / 2).toFixed(1)}; float s = q.x; float e = min(s, ${L.toFixed(1)} - s);
    paint += step(abs(abs(ac) - 14.0), 0.35);                                                     // edge lines
    paint += step(abs(ac), 0.45) * step(fract(s / 50.0), 0.6) * step(60.0, e);                    // centreline
    paint += step(e, 28.0) * step(4.0, e) * step(1.8, abs(ac)) * step(abs(ac), 12.6) * step(fract((ac + 15.0) / 2.4), 0.55); // piano keys
    paint += step(140.0, e) * step(e, 185.0) * step(4.0, abs(ac)) * step(abs(ac), 9.0);          // aiming points
    paint += step(34.0, e) * step(e, 36.0) * step(abs(ac), 12.6);                                 // threshold bar`);
  mat.polygonOffsetFactor = -1; mat.polygonOffsetUnits = -1;
  // taxiway from the hangar across the loop road to the runway (draped on the ground, under the road ribbon)
  const tw: [number, number, number][] = [];
  for (let z = 1931; z <= cz - W / 2 + 0.5; z += 3) tw.push([-560, terrainHeight(-560, z) + 0.03, z]);
  const tmat = asphalt('isle-taxi-v1', 'float ac = q.y * 6.0; paint += step(abs(ac), 0.15); pc = vec3(0.9, 0.7, 0.12);');
  tmat.polygonOffsetFactor = -0.5; tmat.polygonOffsetUnits = -0.5;
  const run = new THREE.Mesh(strip(rw, W / 2, 0), mat), taxi = new THREE.Mesh(strip(tw, 6, 0), tmat);
  run.name = 'isle-runway'; taxi.name = 'isle-taxiway';
  run.receiveShadow = taxi.receiveShadow = true;
  c.group.add(run, taxi);
  // (runway edge/threshold lights, PAPI and the windsock are placed by the Planes agent's IslandAirfield system)
  // hangar (arched roof) + control hut
  const hx = -560, hz = 1916, hy = terrainHeight(hx, hz);
  const arch = new THREE.CylinderGeometry(12, 12, 32, 18, 1, false, 0, Math.PI); arch.rotateZ(Math.PI / 2); arch.scale(1, 0.7, 1);
  k.put('metal', arch, 0xb8bcc0, M(hx, hy + 4, hz, Math.PI / 2));
  k.box('metal', hx, hy, hz, 24, 4, 32, 0xa8acb0, 0, false);
  k.solid(hx, hy + 6, hz, 12, 6, 16);
  k.box('wall', hx, hy, hz + 16.05, 20, 7, 0.1, 0x3a3e44, 0, false);
  sg.quad(3, 14, 3.5, M(hx, hy + 10.2, hz + 16.6, 0));
  const ty = k.building(hx + 24, hz + 6, 5, 5, 7, 0xe8e4dc);
  k.box('metal', hx + 24, ty + 7, hz + 6, 6, 2.2, 6, 0x8fb8c8, 0, false);
  k.add('warm', new THREE.BoxGeometry(5.6, 1.6, 5.6).translate(hx + 24, ty + 8.1, hz + 6));
  kitLamp(k, c, hx - 14, hz + 12, 0, hy); // outside the runway keep-clear (airstripClear)
  c.pois.push({ name: 'Fortuna Airstrip', x: cx, z: cz, kind: 'airstrip' });
  c.pois.push({ name: 'Fortuna Airstrip hangar', x: hx, z: hz, kind: 'airstrip' });
  c.landmarks.push({ name: 'Fortuna Airstrip', position: new THREE.Vector3(cx, y, cz) });
}

/** Builds all island POIs, signs and dressing; island tree spots are rendered by buildVegetation (512 m cells). */
export function buildIsland(c: RuralCtx, R: Rng): TreeSpot[] {
  const k = new Kit(c), sg = new SignAtlas();
  const beacons: THREE.Matrix4[] = [], ph: number[] = [];
  const palms = buildIslandPOIs(c, k, sg, R);
  buildFort(c, k, R);
  radar(c, k, beacons, ph);
  airstrip(c, k, sg);
  const trees = buildIslandDress(c, k, R).concat(palms);
  k.flush();
  sg.flush(c);
  addBeacons(c.group, 'isle-aviation-lights', beacons, ph);
  c.pois.push({ name: 'Isla Fortuna', x: -430, z: 1858, kind: 'island' });
  c.landmarks.push({ name: 'Isla Fortuna', position: new THREE.Vector3(-430, 0, 1858) });
  void mergeGeos;
  return trees;
}
