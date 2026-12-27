/**
 * Outskirts points of interest: Mount Havoc summit lookout + radio mast, Sandpiper village, Gullwing Fuel gas
 * station + Starlite Diner, Harrow farm, Turbine Ridge wind farm (shader-spun rotors), Cape Light lighthouse
 * (shader-swept beam), quarry plant + registered dirt jumps. Static geometry is merged into a few buckets
 * (one draw per material for all POIs).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Rng } from './Layout';
import { MOUNT, TURBINES, HEADLAND, QUARRY, FARM } from './RuralLayout';
import { sampleH, GRADED, PLACED_KICKERS } from './Heightfield';
import { mergeGeos, tint, hook, baseHook, canvasTex, instanced, nightGroundHook, lodBuild, cullByDistance } from './Materials';
import { addBeacons } from './Rooftops';
import type { RuralCtx } from './RuralWorld';
import { globalUniforms } from '../render/Gfx';
import { Kit } from './RuralKit';
import { buildRoadside } from './RuralRoadside';
import { farmsteads } from './RuralFarm';

function summit(c: RuralCtx, k: Kit, beacons: THREE.Matrix4[], ph: number[]) {
  const y = sampleH(MOUNT.x, MOUNT.z);
  const road = GRADED.find((g) => g.def.name === 'Mount Havoc Road')!;
  const end = road.pts[road.pts.length - 1];
  const entry = Math.atan2(end[1] - MOUNT.z, end[0] - MOUNT.x);
  // low stone wall around the lookout with a gap for the road
  for (let a = 0; a < 64; a++) {
    const th = (a / 64) * Math.PI * 2;
    const dth = Math.atan2(Math.sin(th - entry), Math.cos(th - entry));
    if (Math.abs(dth) < 0.32) continue;
    const r = 41, x = MOUNT.x + Math.cos(th) * r, z = MOUNT.z + Math.sin(th) * r;
    k.box('wall', x, sampleH(x, z) - 0.3, z, 4.3, 1.2, 0.7, 0x8f8a80, -th + Math.PI / 2);
  }
  // kiosk + viewing deck + radio mast (lattice: 4 legs + braces) with aviation beacons
  const lot = new THREE.CylinderGeometry(39, 39, 0.3, 40); lot.translate(0, -0.1, 0);
  k.add('wall', tint(lot, 0x5e6062).translate(MOUNT.x, y, MOUNT.z)); // paved lookout
  const ax = MOUNT.x - 16, az = MOUNT.z - 14;
  const f = k.building(ax, az, 9, 6, 3.2, 0xd8d0c0, 0.4);
  k.box('wall', ax, f + 3.2, az, 10, 0.3, 7, 0x6a6a6a, 0.4);
  const mx = MOUNT.x + 20, mz = MOUNT.z + 16, my = sampleH(mx, mz), H = 62;
  k.box('wall', mx, my - 0.5, mz, 5, 1.2, 5, 0x9a968e);
  for (let i = 0; i < 4; i++) {
    const sx = i & 1 ? 1 : -1, sz = i & 2 ? 1 : -1;
    const g = new THREE.CylinderGeometry(0.12, 0.22, H, 5); g.translate(0, H / 2, 0);
    const lean = 1.9 / H;
    k.add('metal', tint(g, 0xc04030).applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(sz * lean, 0, -sx * lean))).translate(mx + sx * 1.9, my, mz + sz * 1.9));
  }
  for (let hh = 4; hh < H - 2; hh += 6) {
    const w = 3.8 * (1 - hh / H) + 0.4;
    for (const [dx, dz, rot] of [[0, -w / 2, 0], [0, w / 2, 0], [-w / 2, 0, Math.PI / 2], [w / 2, 0, Math.PI / 2]] as const) {
      k.add('metal', tint(new THREE.BoxGeometry(w, 0.12, 0.12), (hh / 6) % 2 ? 0xc04030 : 0xe8e4dc).applyMatrix4(new THREE.Matrix4().makeRotationY(rot)).translate(mx + dx, my + hh, mz + dz));
    }
  }
  c.world.createCollider(RAPIER.ColliderDesc.cuboid(2.2, H / 2, 2.2).setTranslation(mx, my + H / 2, mz));
  for (const hh of [20, 40, H]) { beacons.push(new THREE.Matrix4().makeTranslation(mx, my + hh + 0.4, mz)); ph.push(hh / 100); }
  // railing on the wall, coin telescopes + benches facing the city, info board, painted bays, fenced mast base
  const toCity = Math.atan2(-MOUNT.z, -MOUNT.x);
  for (let a = 0; a < 64; a++) {
    const th = ((a + 0.5) / 64) * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(th - entry), Math.cos(th - entry))) < 0.36) continue;
    const x = MOUNT.x + Math.cos(th) * 41, z = MOUNT.z + Math.sin(th) * 41, wy = sampleH(x, z) + 0.9;
    k.box('metal', x, wy + 0.95, z, 4.1, 0.07, 0.07, 0x9aa0a6, -th + Math.PI / 2, false);
    k.box('metal', x, wy, z, 0.07, 1.0, 0.07, 0x9aa0a6, 0, false);
  }
  for (const d of [-0.36, -0.12, 0.12, 0.36]) {
    const th = toCity + d, x = MOUNT.x + Math.cos(th) * 38.4, z = MOUNT.z + Math.sin(th) * 38.4;
    k.cyl('metal', x, y, z, 0.07, 1.2, 0x3a5a7a, 8, true);
    const tube = new THREE.CylinderGeometry(0.12, 0.16, 0.7, 10); tube.rotateX(Math.PI / 2 - 0.15);
    k.put('metal', tube, 0x3a5a7a, new THREE.Matrix4().makeRotationY(Math.PI / 2 - th).setPosition(x, y + 1.35, z));
    const bt = th + 0.06, bx = MOUNT.x + Math.cos(bt) * 34, bz = MOUNT.z + Math.sin(bt) * 34;
    k.box('wall', bx, y + 0.42, bz, 1.8, 0.08, 0.5, 0x8a6a4a, -bt + Math.PI / 2, false);
    k.box('wall', bx, y, bz, 1.6, 0.42, 0.3, 0x5a5a5a, -bt + Math.PI / 2);
  }
  const ix = MOUNT.x + Math.cos(toCity + 0.7) * 33, iz = MOUNT.z + Math.sin(toCity + 0.7) * 33;
  for (const s of [-1, 1]) k.box('wall', ix + s * 0.9, y, iz, 0.12, 1.6, 0.12, 0x6a5038, 0, false);
  k.box('white', ix, y + 1.0, iz, 2.0, 1.1, 0.06, 0xffffff, -(toCity + 0.7) - Math.PI / 2, false);
  for (let i = 0; i <= 8; i++) k.box('white', MOUNT.x - 31 + i * 2.8, y + 0.06, MOUNT.z + 20, 0.12, 0.02, 5, 0xffffff, 0, false);
  for (const [dx, dz] of [[-4.5, -4.5], [4.5, -4.5], [4.5, 4.5], [-4.5, 4.5]]) k.box('metal', mx + dx, my, mz + dz, 0.1, 2.4, 0.1, 0x8a8f94, 0, false);
  for (const [dx, dz, rot] of [[0, -4.5, 0], [0, 4.5, 0], [-4.5, 0, Math.PI / 2], [4.5, 0, Math.PI / 2]] as const) for (const hy of [0.15, 1.2, 2.35]) {
    k.box('metal', mx + dx, my + hy, mz + dz, 9, 0.05, 0.05, 0x8a8f94, rot, false);
  }
  for (const [dx, dz, w, d] of [[0, -4.5, 9, 0.2], [0, 4.5, 9, 0.2], [-4.5, 0, 0.2, 9], [4.5, 0, 0.2, 9]]) k.solid(mx + dx, my + 1.2, mz + dz, w / 2, 1.2, d / 2);
  c.pois.push({ name: 'Mount Havoc Lookout', x: MOUNT.x, z: MOUNT.z, kind: 'lookout' });
  c.pois.push({ name: 'Havoc Radio Mast', x: mx, z: mz, kind: 'mast' });
  c.landmarks.push({ name: 'Mount Havoc Lookout', position: new THREE.Vector3(MOUNT.x, y, MOUNT.z) });
}

function farmYard(k: Kit) {
  const bx = FARM.x0 + 40, bz = -150;
  const f = k.building(bx, bz, 22, 14, 7, 0x9a3328, 0, 4.5, 0x3d3d3d);
  k.box('white', bx, f + 0.5, bz + 7.03, 6, 5, 0.04, 0xffffff, 0, false);
  for (const dz of [-14, -20]) { // silos
    const y = sampleH(bx + 16, bz + dz);
    const g = new THREE.CylinderGeometry(3, 3, 16, 14); g.translate(0, 8, 0);
    k.add('metal', tint(g, 0xb8bcc0).translate(bx + 16, y - 0.5, bz + dz));
    const cap = new THREE.SphereGeometry(3, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    k.add('metal', tint(cap, 0x9aa0a6).translate(bx + 16, y + 15.5, bz + dz));
  }
}

function turbines(c: RuralCtx, k: Kit, beacons: THREE.Matrix4[], ph: number[]) {
  const hubs: THREE.Matrix4[] = [];
  const H = 72;
  for (const [x, z] of TURBINES) {
    const y = sampleH(x, z);
    const g = new THREE.CylinderGeometry(1.4, 2.4, H, 12); g.translate(0, H / 2, 0);
    k.add('wall', tint(g, 0xeef0f2).translate(x, y - 0.5, z));
    // nacelle faces the prevailing south-west wind (rotor on the -z side)
    k.box('wall', x, y + H - 1, z + 1.5, 2.6, 2.8, 8, 0xe8eaec, 0, false);
    c.world.createCollider(RAPIER.ColliderDesc.cylinder(H / 2, 2.2).setTranslation(x, y + H / 2, z));
    hubs.push(new THREE.Matrix4().makeTranslation(x, y + H + 0.4, z - 3));
    beacons.push(new THREE.Matrix4().makeTranslation(x, y + H + 0.8, z + 4.5)); ph.push((x % 97) / 97);
  }
  // rotor: hub + 3 blades in the local XY plane, spun in the vertex shader around local Z
  const parts: THREE.BufferGeometry[] = [tint(new THREE.SphereGeometry(1.5, 10, 8), 0xe8eaec)];
  for (let b = 0; b < 3; b++) {
    const blade = new THREE.BoxGeometry(1.0, 30, 0.35); blade.translate(0, 16, 0);
    const pp = blade.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pp.count; i++) pp.setX(i, pp.getX(i) * (1.6 - pp.getY(i) / 30) * (pp.getY(i) > 2 ? 1 : 1.4));
    parts.push(tint(blade.rotateZ((b / 3) * Math.PI * 2), 0xf4f5f6));
  }
  const rotor = mergeGeos(parts, true);
  const spin = `float hbRA = uTime * 1.15 + hbH1(instanceMatrix[3].xz * 0.01) * 6.2832; mat2 hbRM = mat2(cos(hbRA), sin(hbRA), -sin(hbRA), cos(hbRA));`;
  const mat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5 }), 'rotor-v3', baseHook, nightGroundHook(0.5, 0.6), (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${spin}\nobjectNormal.xy = hbRM * objectNormal.xy;`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.xy = hbRM * transformed.xy;');
  });
  const m = instanced(rotor, mat, hubs, undefined, 'none', 'rural-turbine-rotors');
  m.frustumCulled = false;
  // One sphere covers the whole ridge, so keep a 200 m surface margin: the cull pass (which re-evaluates only
  // when the camera has moved >= 1 m) hides the rotors from downtown but never within 60 m of the camera.
  if (m.boundingSphere) cullByDistance(m, m.boundingSphere, 200);
  c.group.add(m);
  c.pois.push({ name: 'Turbine Ridge', x: TURBINES[3][0], z: TURBINES[3][1], kind: 'turbines' });
  c.landmarks.push({ name: 'Turbine Ridge', position: new THREE.Vector3(TURBINES[3][0], sampleH(TURBINES[3][0], TURBINES[3][1]) + H, TURBINES[3][1]) });
}

function lighthouse(c: RuralCtx, k: Kit) {
  const { x, z } = HEADLAND, y = sampleH(x, z), H = 26;
  const tower = new THREE.CylinderGeometry(2.2, 3.4, H, 16, 6); tower.translate(0, H / 2, 0);
  const pos = tower.getAttribute('position') as THREE.BufferAttribute, colA: number[] = [];
  for (let i = 0; i < pos.count; i++) { const band = Math.floor((pos.getY(i) + 0.01) / (H / 6)) % 2; const col = new THREE.Color(band ? 0xc23a30 : 0xf4f2ee); colA.push(col.r, col.g, col.b); }
  tower.setAttribute('color', new THREE.Float32BufferAttribute(colA, 3));
  k.add('wall', tower.translate(x, y - 0.3, z));
  k.box('metal', x, y + H, z, 5.4, 0.4, 5.4, 0x333333, 0, false);
  k.box('white', x, y + H + 0.4, z, 2.6, 2.4, 2.6, 0xffffff, 0, false);
  k.box('metal', x, y + H + 2.8, z, 3.2, 0.9, 3.2, 0x222222, 0, false);
  c.world.createCollider(RAPIER.ColliderDesc.cylinder(H / 2, 3).setTranslation(x, y + H / 2, z));
  k.building(x - 14, z - 10, 9, 7, 3, 0xf4f2ee, 0.3, 2.2, 0x5a6a78);
  // sweeping beam: two opposite cones rotating about Y in the vertex shader (additive, night only)
  const cone = new THREE.ConeGeometry(7, 160, 16, 1, true); cone.translate(0, -80, 0); cone.rotateZ(Math.PI / 2);
  const beamGeo = mergeGeos([cone, cone.clone().rotateY(Math.PI)]);
  const beam = new THREE.Mesh(beamGeo, new THREE.ShaderMaterial({
    uniforms: { uTime: globalUniforms.uTime, uNight: globalUniforms.uNight },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `uniform float uTime; varying float vD; void main(){ float a = uTime * 0.9; vec3 p = position; p.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * p.xz; vD = length(position.xz) / 160.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
    fragmentShader: `uniform float uNight; varying float vD; void main(){ float a = (1.0 - vD) * (1.0 - vD) * 0.22 * uNight; gl_FragColor = vec4(vec3(1.0, 0.93, 0.75) * a, 1.0); }`,
  }));
  beam.position.set(x, y + H + 1.6, z);
  beam.frustumCulled = false;
  beam.name = 'rural-lighthouse-beam';
  // Same 200 m camera cutoff as the rotors (world-space sphere: the beam geometry itself is local).
  // Hidden once the camera is over 200 m from the lighthouse; never within 60 m of the camera.
  const br = beam.geometry.boundingSphere?.radius ?? 80;
  cullByDistance(beam, new THREE.Sphere(beam.position.clone(), br), Math.max(0, 200 - br));
  c.group.add(beam);
  c.pois.push({ name: 'Cape Light', x, z, kind: 'lighthouse' });
  c.landmarks.push({ name: 'Cape Light', position: new THREE.Vector3(x, y + H, z) });
  return beam.material as THREE.ShaderMaterial;
}

function quarry(c: RuralCtx, k: Kit) {
  // crusher plant on the north rim: hopper, conveyor, gravel cones, floodlight masts
  const qx = QUARRY.x - 40, qz = QUARRY.z - QUARRY.r - 30;
  const f = k.building(qx, qz, 12, 8, 6, 0x7a6a58);
  k.box('metal', qx + 6, f + 6, qz, 4, 4, 4, 0x9a7a30);
  const conv = new THREE.BoxGeometry(1.4, 0.5, 30); conv.rotateX(-0.35); conv.translate(0, 5, 14);
  k.add('metal', tint(conv, 0x5a5a5a).translate(qx, f, qz));
  for (const [dx, dz, r] of [[-14, 18, 7], [6, 26, 9], [-22, 0, 5]]) {
    const x = qx + dx, z = qz + dz, y = sampleH(x, z);
    k.add('wall', tint(new THREE.ConeGeometry(r, r * 0.8, 12), 0xa89a86).translate(x, y + r * 0.4 - 0.2, z));
  }
  for (const [dx, dz] of [[-60, 40], [60, 60], [0, 200]]) {
    const x = QUARRY.x + dx, z = QUARRY.z + dz - 100, y = sampleH(x, z);
    k.box('metal', x, y, z, 0.4, 14, 0.4, 0x777777);
    k.box('white', x, y + 14, z, 2.4, 0.8, 0.5, 0xffffff, 0, false);
  }
  c.pois.push({ name: 'Redrock Quarry', x: QUARRY.x, z: QUARRY.z, kind: 'quarry' });
  c.landmarks.push({ name: 'Redrock Quarry', position: new THREE.Vector3(QUARRY.x, sampleH(QUARRY.x, QUARRY.z), QUARRY.z) });
  for (const kd of PLACED_KICKERS) {
    c.ramps.push({ name: kd.name, position: new THREE.Vector3(kd.x, kd.y, kd.z), yaw: kd.yaw, length: kd.len, height: kd.h });
    c.pois.push({ name: kd.name, x: Math.round(kd.x), z: Math.round(kd.z), kind: 'jump' });
  }
}

/** Builds all POIs. */
export function buildRuralPOIs(c: RuralCtx, R: Rng) {
  const k = new Kit(c, lodBuild() ? 900 : Infinity);
  const beacons: THREE.Matrix4[] = [], ph: number[] = [];
  const signs: THREE.BufferGeometry[] = [];
  summit(c, k, beacons, ph);
  buildRoadside(c, k, R, signs);
  farmYard(k);
  farmsteads(c, k);
  turbines(c, k, beacons, ph);
  lighthouse(c, k);
  quarry(c, k);
  k.flush();
  addBeacons(c.group, 'rural-beacons', beacons, ph);
  // sign atlas 2x2 (512x256 slots): 0 GULLWING, 1 STARLITE, 2 price board, 3 SANDPIPER
  const tex = canvasTex(1024, 512, (g) => {
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#12304a'; g.fillRect(0, 0, 512, 256);
    g.strokeStyle = '#ffc21a'; g.lineWidth = 10; g.strokeRect(12, 12, 488, 232);
    g.fillStyle = '#ffc21a'; g.font = 'bold 84px Arial, sans-serif'; g.fillText('GULLWING', 256, 100);
    g.font = 'bold 56px Arial, sans-serif'; g.fillStyle = '#ffffff'; g.fillText('FUEL · 24H', 256, 190);
    g.fillStyle = '#2a0d24'; g.fillRect(512, 0, 512, 256);
    g.fillStyle = '#ff5fb4'; g.font = 'italic bold 96px Georgia, serif'; g.fillText('Starlite', 768, 105);
    g.fillStyle = '#7fe8ff'; g.font = 'bold 56px Arial, sans-serif'; g.fillText('D I N E R', 768, 200);
    g.fillStyle = '#0c0c0c'; g.fillRect(0, 256, 512, 256);
    g.font = 'bold 54px Arial, sans-serif';
    [['UNLEADED', '1.89'], ['PREMIUM', '2.09'], ['DIESEL', '1.99']].forEach(([n, v], i) => {
      g.fillStyle = '#f0f0f0'; g.textAlign = 'left'; g.fillText(n, 24, 306 + i * 76);
      g.fillStyle = '#ff4a2a'; g.textAlign = 'right'; g.fillText(v, 490, 306 + i * 76);
    });
    g.textAlign = 'center';
    g.fillStyle = '#f2ead8'; g.fillRect(512, 256, 512, 256);
    g.strokeStyle = '#2f4a3a'; g.lineWidth = 12; g.strokeRect(526, 270, 484, 228);
    g.fillStyle = '#2f4a3a'; g.font = 'bold 78px Georgia, serif'; g.fillText('SANDPIPER', 768, 360);
    g.font = 'italic 40px Georgia, serif'; g.fillText('please drive slowly', 768, 440);
  });
  const sm = hook(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side: THREE.DoubleSide }), 'rural-sign-v2', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (0.15 + 1.3 * uNight);');
  });
  const sign = new THREE.Mesh(mergeGeos(signs), sm);
  sign.name = 'rural-signs';
  c.group.add(sign);
}
