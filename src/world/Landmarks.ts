import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { OVAL, RUNWAY, HIGHWAY_Z, HIGHWAY_Y, type Rng } from './Layout';
import type { Landmark } from './Parks';
import { type Ramp, addRamp, glowMat } from './Coast';
import { addBeacons } from './Rooftops';
import { pbrMaterial, hook, baseHook, worldUVHook, wetHook, macroVariationHook, instanced, mat4, mergeGeos, tint, xf, type Hook } from './Materials';

/** Asphalt with a custom markings block (GLSL using vUv2 = (along m, across -1..1)). */
export function asphalt(key: string, markings: string): THREE.MeshStandardMaterial {
  const m = pbrMaterial('asphalt_02', { color: 0x8e8e8e, normalScale: 0.9 });
  m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2;
  const uvHook: Hook = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vUv2;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvUv2 = uv;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vUv2;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        { vec2 q = vUv2; float paint = 0.0; vec3 pc = vec3(0.86, 0.86, 0.82);
          ${markings}
          paint *= 0.75 + 0.25 * hbN2(vHbW.xz * 1.7);
          diffuseColor.rgb = mix(diffuseColor.rgb, pc, clamp(paint, 0.0, 1.0)); }`);
  };
  return hook(m, key, baseHook, worldUVHook(1 / 5.5), macroVariationHook(0.15, 0.02), uvHook, wetHook(1.0));
}

/** Ribbon along a polyline (xz), width w, uv = (distance along, -1..1 across). */
function ribbon(pts: THREE.Vector3[], w: number, closed: boolean): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let dist = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n], p = pts[i];
    const t = (closed || (i > 0 && i < n - 1) ? b.clone().sub(a) : i === 0 ? b.clone().sub(p) : p.clone().sub(a)).setY(0).normalize();
    const nx = -t.z, nz = t.x;
    if (i > 0) dist += p.distanceTo(pts[i - 1]);
    for (const s of [-1, 1]) { pos.push(p.x + nx * s * w / 2, p.y, p.z + nz * s * w / 2); uv.push(dist, s); }
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) { const a = i * 2, b = ((i + 1) % n) * 2; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  if (g.getAttribute('normal').getY(0) < 0) { g.setIndex(idx.map((_, i) => idx[i - (i % 3) + 2 - (i % 3)])); g.computeVertexNormals(); }
  return g;
}

const box = (world: RAPIER.World, x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw = 0, pitch = 0) => {
  const d = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(1.0);
  if (yaw || pitch) { const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ')); d.setRotation(q); }
  world.createCollider(d);
};

export function buildLandmarks(group: THREE.Group, world: RAPIER.World, R: Rng, lamps: THREE.Vector3[], landmarks: Landmark[], ramps: Ramp[]) {
  const unit = new THREE.BoxGeometry(1, 1, 1); unit.translate(0, 0.5, 0);
  const concrete = mats.std({ color: 0xb8b4ac, roughness: 0.85 });
  const beaconM: THREE.Matrix4[] = [], beaconPh: number[] = [];
  const lightM: THREE.Matrix4[] = [];

  // ================= Oval speedway =================
  {
    const W = 18, N = 160, pts: THREE.Vector3[] = [], outer: THREE.Vector3[] = [];
    for (let i = 0; i < N; i++) {
      const a = Math.PI + (i / N) * Math.PI * 2; // start/finish on the west straight
      // superellipse: long straights, tight-ish turns
      const c = Math.cos(a), s = Math.sin(a);
      const x = OVAL.x + OVAL.rx * Math.sign(c) * Math.pow(Math.abs(c), 0.6), z = OVAL.z + OVAL.rz * Math.sign(s) * Math.pow(Math.abs(s), 0.6);
      pts.push(new THREE.Vector3(x, 0.04, z));
    }
    const track = new THREE.Mesh(ribbon(pts, W, true), asphalt('oval-v1', `
      float edge = smoothstep(0.86, 0.9, abs(q.y)) * (1.0 - smoothstep(0.94, 0.96, abs(q.y)));
      paint += edge;
      paint += step(abs(q.y), 0.02) * step(0.5, fract(q.x / 8.0)) * 0.9;
      // start/finish checker on the west straight
      float sf = step(abs(q.x - 0.0), 4.0) * step(0.5, fract(floor(q.x * 0.8) * 0.5 + floor((q.y + 1.0) * 4.5) * 0.5));
      if (abs(q.x) < 4.0) { paint = sf; pc = vec3(0.92); }
      // red/white kerb bands on the inside edge
      if (q.y < -0.95) { paint = 1.0; pc = mix(vec3(0.8, 0.1, 0.08), vec3(0.92), step(0.5, fract(q.x / 3.0))); }`));
    track.receiveShadow = true;
    track.name = 'oval-track';
    group.add(track);
    // outer catch wall (ribbon of boxes) + colliders
    const wallM: THREE.Matrix4[] = [];
    for (let i = 0; i < N; i++) {
      const a = pts[i], b = pts[(i + 1) % N];
      const t = b.clone().sub(a), len = t.length(), yaw = Math.atan2(t.x, t.z);
      const nx = -t.z / len, nz = t.x / len;
      const sgn = Math.sign((a.x - OVAL.x) * nx + (a.z - OVAL.z) * nz) || 1; // outward
      const mx = (a.x + b.x) / 2 + nx * sgn * (W / 2 + 0.4), mz = (a.z + b.z) / 2 + nz * sgn * (W / 2 + 0.4);
      wallM.push(mat4(mx, 0, mz, yaw, 0.5, 1.2, len + 0.3));
      box(world, mx, 0.6, mz, 0.25, 0.6, len / 2 + 0.15, yaw);
      outer.push(new THREE.Vector3(mx, 0, mz));
    }
    const wallMat = hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }), 'ovalwall-v1', baseHook, (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = mix(vec3(0.9), vec3(0.75, 0.1, 0.1), step(0.5, fract((vHbW.x + vHbW.z) / 6.0)) * step(vHbW.y, 0.45));`);
    });
    group.add(instanced(unit, wallMat, wallM, undefined, 'receive', 'oval-wall'));
    // grandstand on the outside of the west straight
    const gx = OVAL.x - OVAL.rx - W / 2 - 16, gz0 = OVAL.z - 70, gz1 = OVAL.z + 70;
    const standM: THREE.Matrix4[] = [];
    for (let r = 0; r < 10; r++) standM.push(mat4(gx - r * 1.4, 0, (gz0 + gz1) / 2, 0, 1.4, 1 + r * 0.9, gz1 - gz0));
    const crowd = hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }), 'stand-v1', baseHook, (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        { vec2 c = floor(vHbW.zy * vec2(1.8, 1.1));
          float seat = hbH1(c); vec3 sc = mix(vec3(0.15, 0.3, 0.6), vec3(0.85, 0.2, 0.15), step(0.5, hbH1(c + 3.1)));
          diffuseColor.rgb = vHbN.x > 0.5 ? mix(vec3(0.6), sc * (0.6 + 0.6 * seat), step(0.35, seat)) : vec3(0.55); }`);
    });
    group.add(instanced(unit, crowd, standM, undefined, 'both', 'oval-grandstand'));
    box(world, gx - 6.3, 5, (gz0 + gz1) / 2, 7.5, 5, (gz1 - gz0) / 2);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(18, 0.4, gz1 - gz0 + 4), concrete);
    roof.position.set(gx - 6, 14.5, (gz0 + gz1) / 2); roof.rotation.z = -0.12; roof.castShadow = true; roof.name = 'oval-stand-roof';
    group.add(roof);
    // floodlight towers
    const towerM: THREE.Matrix4[] = [];
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const x = OVAL.x + sx * (OVAL.rx + 22), z = OVAL.z + sz * (OVAL.rz * 0.55);
      towerM.push(mat4(x, 0, z, 0, 0.9, 34, 0.9));
      box(world, x, 3, z, 0.6, 3, 0.6);
      for (let k = -1; k <= 1; k++) lightM.push(mat4(x - sx * 0.6, 34 + 0.9, z + k * 1.2, sx > 0 ? -Math.PI / 2 : Math.PI / 2, 1.0, 0.8, 0.25));
      lamps.push(new THREE.Vector3(x, 34, z));
      beaconM.push(mat4(x, 36.2, z, 0, 0.6)); beaconPh.push(R());
    }
    group.add(instanced(unit, mats.std({ color: 0x8a8e92, metalness: 0.7, roughness: 0.4 }), towerM, undefined, 'cast', 'oval-floodlight-towers'));
    // infield jump
    addRamp(group, world, ramps, 'Speedway Infield Jump', OVAL.x, 0, OVAL.z - 30, 0, 14, 8, 3.2);
    addRamp(group, world, ramps, 'Speedway Landing', OVAL.x, 0, OVAL.z + 46, Math.PI, 14, 8, 2.0);
    landmarks.push({ name: 'Bayline Speedway', position: new THREE.Vector3(OVAL.x - OVAL.rx, 0, OVAL.z) });
  }

  // ================= Airport =================
  {
    const L = RUNWAY.z1 - RUNWAY.z0, W = RUNWAY.w;
    const pts = [new THREE.Vector3(RUNWAY.x, 0.04, RUNWAY.z0), new THREE.Vector3(RUNWAY.x, 0.04, RUNWAY.z1)];
    const rw = new THREE.Mesh(ribbon(pts, W, false), asphalt('runway-v1', `
      float along = q.x, ac = abs(q.y) * ${(W / 2).toFixed(1)};
      float fromEnd = min(along, ${L.toFixed(1)} - along);
      paint += step(abs(ac - ${(W / 2 - 1.2).toFixed(1)}), 0.45);                               // edge lines
      paint += step(ac, 0.45) * step(0.45, fract(along / 50.0)) * step(60.0, fromEnd);          // centre dashes
      paint += step(fromEnd, 30.0) * step(4.0, fromEnd) * step(0.5, fract(ac / 3.6)) * step(ac, ${(W / 2 - 3).toFixed(1)}); // piano keys
      paint += step(abs(fromEnd - 150.0), 22.0) * step(abs(ac - 8.0), 2.2);                    // aiming points
      paint += step(abs(fromEnd - 240.0), 10.0) * step(0.5, fract(ac / 3.0)) * step(abs(ac - 9.0), 3.0); // touchdown zones
      paint += step(abs(fromEnd - 36.0), 0.5) * step(ac, ${(W / 2 - 1.2).toFixed(1)});          // threshold bar`));
    rw.receiveShadow = true;
    rw.name = 'runway';
    group.add(rw);
    // taxiway + apron
    const twX = RUNWAY.x + W / 2 + 40;
    const tw = new THREE.Mesh(ribbon([new THREE.Vector3(twX, 0.035, RUNWAY.z0 + 40), new THREE.Vector3(twX, 0.035, RUNWAY.z1 - 40)], 20, false), asphalt('taxi-v1', `
      paint += step(abs(q.y), 0.04); pc = vec3(0.9, 0.7, 0.1);
      paint += step(abs(abs(q.y) - 0.92), 0.03);`));
    tw.name = 'taxiway'; tw.receiveShadow = true;
    group.add(tw);
    for (const z of [RUNWAY.z0 + 40, RUNWAY.z1 - 40, (RUNWAY.z0 + RUNWAY.z1) / 2]) {
      const c = new THREE.Mesh(ribbon([new THREE.Vector3(RUNWAY.x + W / 2 - 1, 0.035, z), new THREE.Vector3(twX + 10, 0.035, z)], 18, false), tw.material);
      c.name = 'taxiway-link'; c.receiveShadow = true;
      group.add(c);
    }
    // runway edge lights + approach lights (steady, warm white; green/red ends)
    const edgeM: THREE.Matrix4[] = [], endM: THREE.Matrix4[] = [];
    for (let z = RUNWAY.z0; z <= RUNWAY.z1; z += 30) for (const s of [-1, 1]) edgeM.push(mat4(RUNWAY.x + s * (W / 2 + 0.8), 0.25, z, 0, 0.22));
    for (let x = -W / 2; x <= W / 2; x += 3) { endM.push(mat4(RUNWAY.x + x, 0.25, RUNWAY.z0 - 1, 0, 0.22)); endM.push(mat4(RUNWAY.x + x, 0.25, RUNWAY.z1 + 1, 0, 0.22)); }
    const sph = new THREE.SphereGeometry(1, 6, 4);
    group.add(instanced(sph, glowMat(1.0, 0.85, 0.6, 3.0), edgeM, undefined, 'none', 'runway-edge-lights'));
    group.add(instanced(sph, glowMat(0.2, 1.0, 0.35, 3.0), endM, undefined, 'none', 'runway-end-lights'));
    // terminal (glass box with concrete roof band), control tower, hangar
    const tx = twX + 70, tz = 200;
    const glass = hook(new THREE.MeshStandardMaterial({ color: 0x5a7a90, roughness: 0.08, metalness: 0.9 }), 'terminal-v1', baseHook, (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float mull = step(0.92, fract(vHbW.z / 3.0)) + step(0.92, fract(vHbW.x / 3.0)) + step(0.9, fract(vHbW.y / 4.5));
          diffuseColor.rgb *= 1.0 - 0.6 * clamp(mull, 0.0, 1.0);
          totalEmissiveRadiance += vec3(1.0, 0.85, 0.6) * 0.9 * uNight * (1.0 - clamp(mull, 0.0, 1.0)) * step(abs(vHbN.y), 0.5); }`);
    });
    const term = new THREE.Mesh(new THREE.BoxGeometry(30, 13, 150), glass);
    term.position.set(tx, 6.5, tz); term.castShadow = term.receiveShadow = true; term.name = 'airport-terminal';
    group.add(term);
    const troof = new THREE.Mesh(new THREE.BoxGeometry(36, 1.2, 156), concrete);
    troof.position.set(tx, 13.6, tz); troof.castShadow = true; troof.name = 'airport-terminal-roof';
    group.add(troof);
    box(world, tx, 7, tz, 15, 7, 75);
    const ctX = tx + 8, ctZ = tz - 110;
    const ctower = mergeGeos([
      tint(xf(new THREE.CylinderGeometry(2.6, 3.2, 38, 14), 0, 19, 0), 0xd8d4cc),
      tint(xf(new THREE.CylinderGeometry(6.2, 5, 2.2, 10), 0, 39, 0), 0xd8d4cc),
      tint(xf(new THREE.CylinderGeometry(6.5, 6.0, 4.4, 10), 0, 42.2, 0), 0x2a3a4a),
      tint(xf(new THREE.CylinderGeometry(7, 6.6, 0.8, 10), 0, 44.8, 0), 0xd8d4cc),
      tint(xf(new THREE.CylinderGeometry(0.15, 0.15, 8, 5), 0, 49, 0), 0x8a8e92),
    ], true);
    const ct = new THREE.Mesh(ctower, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 }));
    ct.position.set(ctX, 0, ctZ); ct.castShadow = true; ct.name = 'control-tower';
    group.add(ct);
    world.createCollider(RAPIER.ColliderDesc.cylinder(19, 3.2).setTranslation(ctX, 19, ctZ));
    beaconM.push(mat4(ctX, 53.2, ctZ, 0, 0.8)); beaconPh.push(R());
    lightM.push(mat4(ctX, 42.2, ctZ, 0, 13.2, 0.25, 13.2));
    const hX = tx - 4, hZ = tz - 200;
    const hg = new THREE.CylinderGeometry(22, 22, 60, 24, 1, false, -Math.PI / 2, Math.PI);
    hg.rotateX(-Math.PI / 2);
    const hangar = new THREE.Mesh(hg, mats.std({ color: 0x9aa0a6, roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide }));
    hangar.position.set(hX, 0, hZ); hangar.rotation.y = Math.PI / 2; hangar.scale.set(1, 0.7, 1);
    hangar.castShadow = true; hangar.name = 'hangar';
    group.add(hangar);
    box(world, hX, 7.7, hZ, 30, 7.7, 22);
    // parked airliner (procedural, original livery)
    const white = 0xf2f2ee, blue = 0x1a4a9a;
    const plane = mergeGeos([
      tint(xf(new THREE.CylinderGeometry(2.4, 2.4, 34, 16), 0, 0, 0, 0, 1, 1, 1, Math.PI / 2), white),
      tint(xf(new THREE.SphereGeometry(2.4, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), 0, 0, 17, 0, 1, 1.5, 1, Math.PI / 2), white),
      tint(xf(new THREE.ConeGeometry(2.4, 7, 16), 0, 0.6, -20.5, 0, 1, 1, 1, -Math.PI / 2), white),
      tint(xf(new THREE.BoxGeometry(34, 0.5, 5.5), 0, -1.0, 1, 0), white),
      tint(xf(new THREE.BoxGeometry(11, 0.35, 3), 0, 1.2, -21, 0), white),
      tint(xf(new THREE.BoxGeometry(0.4, 7, 4.5), 0, 4.5, -21.5, 0, 1, 1, 1, -0.35), blue),
      tint(xf(new THREE.BoxGeometry(4.9, 0.6, 30), 0, 0.4, 0), blue),
      ...[-7, 7].map((x) => tint(xf(new THREE.CylinderGeometry(1.2, 1.1, 4, 12), x, -2.2, 3, 0, 1, 1, 1, Math.PI / 2), 0x9aa0a6)),
      ...[[-2.5, 2], [2.5, 2], [0, 13]].map(([x, z]) => tint(xf(new THREE.CylinderGeometry(0.5, 0.5, 0.5, 8), x, -3.9, z, 0, 1, 1, 1, 0, Math.PI / 2), 0x1a1a1a)),
      ...[[-2.5, 2], [2.5, 2], [0, 13]].map(([x, z]) => tint(xf(new THREE.BoxGeometry(0.2, 1.4, 0.2), x, -3.2, z), 0x8a8e92)),
    ], true);
    const pl = new THREE.Mesh(plane, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.2 }));
    pl.position.set(twX + 32, 4.4, tz + 40); pl.rotation.y = -Math.PI / 2; pl.castShadow = true; pl.name = 'airliner';
    group.add(pl);
    box(world, twX + 32, 4.4, tz + 40, 19, 2.4, 2.4);
    box(world, twX + 31, 3.4, tz + 40, 3, 0.4, 17);
    box(world, twX + 32 + 21, 6, tz + 40, 2, 4, 6);
    landmarks.push({ name: 'Havoc Bay International', position: new THREE.Vector3(tx, 0, tz) });
    landmarks.push({ name: 'Runway 18/36', position: new THREE.Vector3(RUNWAY.x, 0, RUNWAY.z0 + 20) });
  }

  // ================= Elevated highway =================
  {
    const W = 24, X0 = -470, X1 = 500, DESC = 150, Y = HIGHWAY_Y;
    const pts: THREE.Vector3[] = [];
    for (let x = X0 - DESC; x <= X1 + DESC + 0.1; x += 10) {
      const t = x < X0 ? (x - (X0 - DESC)) / DESC : x > X1 ? 1 - (x - X1) / DESC : 1;
      const ease = t * t * (3 - 2 * t);
      pts.push(new THREE.Vector3(x, Y * ease + 0.05, HIGHWAY_Z));
    }
    const road = new THREE.Mesh(ribbon(pts, W, false), asphalt('highway-v1', `
      float ac = q.y * ${(W / 2).toFixed(1)};
      paint += step(abs(abs(ac) - 0.35), 0.12) * 1.0; pc = abs(ac) < 0.6 ? vec3(0.9, 0.7, 0.1) : pc;
      paint += step(abs(abs(ac) - 5.6), 0.1) * step(0.5, fract(q.x / 12.0));
      paint += step(abs(abs(ac) - 10.6), 0.1);`));
    road.name = 'highway-deck'; road.userData.landmark = true; road.receiveShadow = true; road.castShadow = true;
    group.add(road);
    // deck underside / girder + barriers + piers + colliders per segment
    const girM: THREE.Matrix4[] = [], barM: THREE.Matrix4[] = [], pierM: THREE.Matrix4[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = a.distanceTo(b), pitch = Math.atan2(b.y - a.y, b.x - a.x);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, pitch));
      // collider top surface on the ribbon
      world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2 + 0.05, 0.4, W / 2).setTranslation(mx + Math.sin(pitch) * 0.4, my - Math.cos(pitch) * 0.4, HIGHWAY_Z).setRotation(q).setFriction(1.0));
      if (my > 1.6) girM.push(new THREE.Matrix4().compose(new THREE.Vector3(mx, my - 0.95, HIGHWAY_Z), q, new THREE.Vector3(len + 0.05, 1.8, W - 3)));
      for (const s of [-1, 0, 1]) {
        const bz = HIGHWAY_Z + s * (W / 2 - 0.3);
        barM.push(new THREE.Matrix4().compose(new THREE.Vector3(mx, my + 0.45, bz), q, new THREE.Vector3(len + 0.05, 0.9, s ? 0.5 : 0.7)));
        world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, 0.45, s ? 0.25 : 0.35).setTranslation(mx, my + 0.45, bz).setRotation(q));
      }
      if (i % 4 === 0 && a.y > 3) {
        pierM.push(mat4(a.x, 0, HIGHWAY_Z, 0, 3, a.y - 1.9, 3));
        box(world, a.x, (a.y - 1.9) / 2, HIGHWAY_Z, 1.5, (a.y - 1.9) / 2, 1.5);
      }
      if (i % 5 === 0) for (const s of [-1, 1]) {
        lamps.push(new THREE.Vector3(a.x, a.y + 9, HIGHWAY_Z + s * (W / 2 - 2.6))); // at the lamp head below, not beside it
        lightM.push(mat4(a.x, a.y + 9, HIGHWAY_Z + s * (W / 2 - 2.6), 0, 1.0, 0.12, 0.4));
      }
    }
    const centred = new THREE.BoxGeometry(1, 1, 1);
    group.add(instanced(centred, concrete, girM, undefined, 'both', 'highway-girders'));
    group.add(instanced(centred, concrete, barM, undefined, 'none', 'highway-barriers'));
    // T-piers: column + cap beam
    const pierGeo = mergeGeos([xf(new THREE.BoxGeometry(1, 1, 1), 0, 0.5, 0), xf(new THREE.BoxGeometry(1, 0.08, 6.5), 0, 0.96, 0)]);
    group.add(instanced(pierGeo, concrete, pierM, undefined, 'cast', 'highway-piers'));
    // highway light poles (thin) - lamp heads are in lightM
    const poleM: THREE.Matrix4[] = [];
    for (let i = 0; i < pts.length - 1; i += 5) for (const s of [-1, 1]) poleM.push(mat4(pts[i].x, pts[i].y, HIGHWAY_Z + s * (W / 2 - 0.3), 0, 0.2, 9.1, 0.2));
    for (let i = 0; i < pts.length - 1; i += 5) for (const s of [-1, 1]) poleM.push(mat4(pts[i].x, pts[i].y + 9, HIGHWAY_Z + s * (W / 2 - 1.5), 0, 0.15, 0.12, 2.6));
    group.add(instanced(unit, mats.std({ color: 0x6a6e72, metalness: 0.7, roughness: 0.4 }), poleM, undefined, 'none', 'highway-light-poles'));
    landmarks.push({ name: 'Bayline Skyway', position: new THREE.Vector3(0, Y, HIGHWAY_Z) });
  }
  group.add(instanced(new THREE.BoxGeometry(1, 1, 1), glowMat(1.0, 0.78, 0.5, 2.6), lightM, undefined, 'none', 'landmark-lights'));
  addBeacons(group, 'landmark-aviation-lights', beaconM, beaconPh);
}
