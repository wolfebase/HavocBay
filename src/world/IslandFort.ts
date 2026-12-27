/**
 * Fort Esperanza (Isla Fortuna west headland): weathered stone ruin with a procedural block-course shader (running-bond
 * courses + mortar, per-block tone, moss/dark staining near the ground, sun-bleached tops, rain streaks), crenellated
 * octagonal walls with real merlons, an arched east gate between two gate towers (FORT sign + 2.5 m ring at rest),
 * a big round corner bastion, a tattered flag, rubble piles and grass tufts. No static cannons: the playable
 * cannon is FortCannonLob, shown only while its run is live. The two cannon ramps (stunt jumps in city.ramps) read as
 * collapsed-wall rubble ramps. Stone is one merged mesh; colliders are axis-aligned/yawed cuboids + cylinders.
 * Perf batch: exactly four materials in this file - the vertex-colour stone shader for every standing part,
 * a shared vertex-colour DoubleSide material for the flag, the cobble-decal shader and the sign texture.
 * Cannons, doors, tufts and the cabin go through the RuralKit wall/metal/warm buckets (one solid mesh and
 * one glow mesh per 512 m cell). All four fort meshes are baked to world transforms once at build, never
 * written again (matrixAutoUpdate off), and distance-culled at 200 m via cullByDistance - whose pass
 * re-runs only when the camera moves >= 1 m, and which can never hide anything within 60 m.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { terrainHeight, type Rng } from './Layout';
import { FORT, FORT_BARRELS, FORT_SECRET } from './IslandLayout';
import { hook, baseHook, mergeGeos, tint, canvasTex, cullByDistance } from './Materials';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';
import { mats } from '../render/Mats';

const STONE = [0x9c907b, 0x8d8370, 0xa89c86, 0x958a76];
const FORT_VIEW = 200; // m: cullByDistance hides a fort mesh only when its bounding sphere is further than this
const WALK_SEG = 5; // north wall: solid, 5.2 m, with a rampart walk behind it
const WOOD = 0x4a3828, IRON = 0x2b2824, GRASS = 0x5c7838;

function stoneMat(base: number) {
  return hook(mats.unique({ vertexColors: true, roughness: 0.93 }), `isle-fort-stone-v1-${base.toFixed(1)}`, baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { vec3 an = abs(vHbN);
        bool top = an.y > 0.6;
        vec2 f = top ? vHbW.xz : vec2(an.x > an.z ? vHbW.z : vHbW.x, vHbW.y);
        float row = floor(f.y / 0.55);
        float bx = f.x / 1.15 + 0.5 * mod(row, 2.0);
        vec2 id = vec2(floor(bx), row);
        vec2 dm = vec2(min(fract(bx), 1.0 - fract(bx)) * 1.15, min(fract(f.y / 0.55), 1.0 - fract(f.y / 0.55)) * 0.55);
        float mortar = top ? 0.0 : 1.0 - smoothstep(0.025, 0.055, min(dm.x, dm.y));
        float tone = 0.84 + 0.26 * hbH1(id * 1.73 + 0.5) + 0.12 * (hbFbm(vHbW.xz * 0.9 + vHbW.y) - 0.5);
        vec3 col = diffuseColor.rgb * tone;
        col = mix(col, col * 0.62, mortar);
        float low = 1.0 - smoothstep(${base.toFixed(2)} - 0.5, ${base.toFixed(2)} + 1.8, vHbW.y);
        float moss = clamp(low * smoothstep(0.35, 0.7, hbFbm(vHbW.xz * 0.35 + vHbW.y * 0.6)) * 1.4, 0.0, 1.0);
        col = mix(col, vec3(0.26, 0.33, 0.17), moss * 0.75);
        col *= 1.0 - 0.28 * low;
        if (top && vHbN.y > 0.0) col = mix(col, vec3(0.83, 0.79, 0.70), 0.3);
        float streak = top ? 0.0 : smoothstep(0.5, 0.82, hbFbm(vec2(f.x * 0.8, vHbW.y * 0.03))) * 0.22;
        diffuseColor.rgb = col * (1.0 - streak); }`);
  });
}

export function buildFort(c: RuralCtx, k: Kit, R: Rng) {
  const y = terrainHeight(FORT.x, FORT.z);
  const geos: THREE.BufferGeometry[] = [];
  const m4 = new THREE.Matrix4();
  /** box in a local frame (yaw about Y at x,z; local x along the wall), base at y0; optional roll/pitch + collider */
  const sbox = (x: number, y0: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, solid = true, rx = 0, rz = 0) => {
    const g = new THREE.BoxGeometry(w, h, d);
    m4.makeRotationFromEuler(new THREE.Euler(rx, yaw, rz, 'YXZ')).setPosition(x, y0 + h / 2, z);
    geos.push(tint(g, color).applyMatrix4(m4));
    if (solid) c.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y0 + h / 2, z)
      .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)).setFriction(0.9));
  };
  const scyl = (x: number, y0: number, z: number, r: number, h: number, color: number, segs = 16, solid = true) => {
    geos.push(tint(new THREE.CylinderGeometry(r, r * 1.06, h, segs).translate(x, y0 + h / 2, z), color));
    if (solid) c.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(x, y0 + h / 2, z));
  };
  const rubble = (x: number, z: number, n: number, spread: number) => {
    for (let i = 0; i < n; i++) {
      const a = R() * 6.28, r = R() * spread, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r, s = 0.35 + R() * 0.7;
      sbox(px, terrainHeight(px, pz) - 0.15, pz, s * 1.3, s * 0.7, s, STONE[i % 4], R() * 6.28, false, (R() - 0.5) * 0.6, (R() - 0.5) * 0.6);
    }
  };

  // ---- octagonal crenellated walls (breaches at the gate + the two ramp breaches) ----
  const N = 8, RAD = 25, WALL_T = 2.2;
  const rampAng = [Math.PI - 0.25, Math.PI + 0.25];
  const vert = (i: number) => { const a = (i / N) * Math.PI * 2 + Math.PI / N; return [FORT.x + Math.cos(a) * RAD, FORT.z + Math.sin(a) * RAD]; };
  const angGap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  for (let i = 0; i < N; i++) {
    const [ax, az] = vert(i), [bx, bz] = vert(i + 1);
    const len = Math.hypot(bx - ax, bz - az), yaw = Math.atan2(-(bz - az), bx - ax);
    const tx = (bx - ax) / len, tz = (bz - az) / len, nx = tz, nz = -tx; // outward normal (CCW polygon)
    const P = 4;
    for (let p = 0; p < P; p++) {
      const t = (p + 0.5) / P, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      const ang = Math.atan2(z - FORT.z, x - FORT.x);
      if (angGap(ang, 0) < 0.22) continue;                                   // gate opening (built below)
      if (rampAng.some((r) => angGap(ang, r) < 0.16)) continue;              // collapsed breaches
      const walk = i === WALK_SEG, broken = R() < 0.22 && !walk, h = walk ? 5.2 : broken ? 2.0 + R() * 1.6 : 4.6 + R() * 0.8, gy = terrainHeight(x, z), b0 = Math.min(gy, y) - 1;
      sbox(x, b0, z, len / P + 0.25, h + (y - b0), WALL_T, STONE[(i + p) % 4], yaw);
      if (broken) { rubble(x + nx * 2.5, z + nz * 2.5, 6, 2.2); continue; }
      // merlons along the outer edge of the wall-walk (1.0 m wide, 1.0 m tall, 0.9 m gaps)
      const seg = len / P;
      for (let mx = -seg / 2 + 0.6; mx <= seg / 2 - 0.5; mx += 1.9) {
        sbox(x + tx * mx + nx * (WALL_T / 2 - 0.4), y + h, z + tz * mx + nz * (WALL_T / 2 - 0.4), 1.0, 1.0, 0.8, STONE[(p + 1) % 4], yaw, true);
      }
      sbox(x + nx * (WALL_T / 2 + 0.05), y + h - 0.35, z + nz * (WALL_T / 2 + 0.05), seg + 0.2, 0.3, 0.25, STONE[2], yaw, false); // cordon
    }
    // small bastion stubs on two corners; one big round bastion on the north-west corner
    if (i === 0 || i === 2) scyl(ax, y - 1, az, 3.4, 4.2 + R() * 1.5, STONE[2], 14);
  }
  // big round corner bastion with a crenellated parapet ring
  const [bbx, bbz] = vert(6), BR = 6.0, BH = 6.4;
  scyl(bbx, y - 1.2, bbz, BR, BH + 1.2, STONE[0], 24);
  scyl(bbx, y + BH - 0.6, bbz, BR + 0.25, 0.35, STONE[2], 24, false);
  for (let j = 0; j < 14; j++) { const a = (j / 14) * Math.PI * 2; sbox(bbx + Math.cos(a) * (BR - 0.45), y + BH, bbz + Math.sin(a) * (BR - 0.45), 1.1, 1.0, 0.8, STONE[1], -a + Math.PI / 2); }

  // ---- arched east gate between two square gate towers ----
  {
    const gx = FORT.x + RAD * Math.cos(Math.PI / N) - 0.2, gz = FORT.z, yaw = Math.PI / 2; // wall runs along z here
    const OPEN = 5.2, AR = OPEN / 2, spring = y + 3.2;
    for (const s of [-1, 1]) {
      sbox(gx, y - 1, gz + s * (OPEN / 2 + 1.6), 3.4, 8.6, 3.2, STONE[3], 0);                  // gate towers
      for (let mx = -1; mx <= 1; mx += 2) for (const mz of [-1.1, 1.1]) sbox(gx + mx * 1.25, y + 7.6, gz + s * (OPEN / 2 + 1.6) + mz, 0.8, 0.9, 0.8, STONE[1], 0);
    }
    for (let j = 0; j <= 8; j++) {                                                            // voussoirs
      const th = (j / 8) * Math.PI, vx = gx, vz = gz - Math.cos(th) * (AR + 0.35), vy = spring + Math.sin(th) * (AR + 0.35);
      const g = tint(new THREE.BoxGeometry(0.75, 0.95, 2.4), j === 4 ? STONE[2] : STONE[(j % 3) + 1]);
      geos.push(g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeRotationZ(th - Math.PI / 2)).setPosition(vx, vy, vz)));
    }
    sbox(gx, spring + AR + 0.6, gz, 2.4, 1.6, OPEN + 0.4, STONE[0], 0);                     // wall over the arch (walkable)
    for (const s of [-1, 1]) sbox(gx, spring, gz + s * (OPEN / 2 - 0.45), 2.4, AR + 0.6, 0.9, STONE[0], 0, false); // spandrels
    for (let mz = -2.4; mz <= 2.4; mz += 1.6) sbox(gx + 0.8, spring + AR + 2.2, gz + mz, 0.8, 0.9, 0.8, STONE[1], 0);
    sbox(gx - 1.6, y + 0.02, gz, 3.0, 0.05, OPEN - 0.6, 0x6e6252, 0, false);               // worn threshold
  }

  // ---- interior: rampart wall-walk + stair, powder magazine, lookout tower (spiral stair + ladder), hidden doubloon ----
  interior(c, y, RAD, N, sbox, scyl, k, R);

  // ---- keep ruin, flag ----
  sbox(FORT.x + 4, y - 0.5, FORT.z - 8, 12, 3.9, 1.4, STONE[0]);
  sbox(FORT.x + 9.3, y - 0.5, FORT.z - 8.5, 1.4, 2.7, 5, STONE[1]); // (short: clear of the cannon-1 run-up line)
  rubble(FORT.x + 6, FORT.z - 5, 14, 3.5);
  k.cyl('metal', FORT.x + 2, y, FORT.z + 6, 0.12, 12, 0xd0d0d0, 6);
  {
    const flag = new THREE.PlaneGeometry(3.2, 1.9, 12, 6), p = flag.getAttribute('position') as THREE.BufferAttribute;
    const keep: number[] = [], idx = flag.getIndex()!;
    for (let v = 0; v < p.count; v++) { const u = (p.getX(v) + 1.6) / 3.2; p.setZ(v, Math.sin(u * 7 + p.getY(v)) * 0.18 * u); p.setX(v, p.getX(v) + 1.6); }
    // tattered fly end: drop triangles past a ragged edge
    for (let t = 0; t < idx.count; t += 3) {
      const a = idx.getX(t), cx = (p.getX(a) + p.getX(idx.getX(t + 1)) + p.getX(idx.getX(t + 2))) / 3, cy = p.getY(a);
      if (cx > 2.5 + 0.5 * Math.sin(cy * 9) + (cy > 0.5 ? 0.3 : 0)) continue;
      if (cx > 1.6 && Math.abs(cy - 0.1) < 0.12 && cx > 2.2) continue;                      // a rip
      keep.push(idx.getX(t), idx.getX(t + 1), idx.getX(t + 2));
    }
    flag.setIndex(keep);
    const col = new Float32Array(p.count * 3);
    for (let v = 0; v < p.count; v++) { const band = p.getY(v) > 0.32 || p.getY(v) < -0.32; col.set(band ? [0.08, 0.42, 0.46] : [0.9, 0.86, 0.74], v * 3); }
    flag.setAttribute('color', new THREE.BufferAttribute(col, 3));
    flag.computeVertexNormals();
    flag.applyMatrix4(new THREE.Matrix4().makeRotationY(-0.6).setPosition(FORT.x + 2, y + 10.9, FORT.z + 6));
    flag.computeBoundingSphere();
    const fm = new THREE.Mesh(flag, mats.std({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
    fm.name = 'isle-fort-flag'; fm.matrixAutoUpdate = false; fm.updateMatrix();
    cullByDistance(fm, flag.boundingSphere!, FORT_VIEW);
    c.group.add(fm);
  }

  // ---- parade gate front (at rest): only a FORT sign and a 2.5 m ring outside the east gate.
  // The playable cannon lives in FortCannonLob and appears only while its run is live; the fort
  // keeps no static cannons of its own, so the parade ground reads as one front. ----
  {
    const gx = FORT.x + RAD * Math.cos(Math.PI / N) - 0.2;
    c.group.add(signBoard('FORT', gx + 2.6, y + 2.0, FORT.z + 5.2, Math.PI / 2)); // 5.2 m south of the ring: 2 m+ free to walk between sign and ring
    const ringGeo = new THREE.RingGeometry(2.2, 2.5, 40).rotateX(-Math.PI / 2);
    ringGeo.translate(gx + 3.4, terrainHeight(gx + 3.4, FORT.z) + 0.06, FORT.z);
    ringGeo.computeBoundingSphere();
    const ring = new THREE.Mesh(ringGeo, mats.basic({ color: 0xffd23f, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
    ring.name = 'isle-fort-gate-ring'; ring.renderOrder = 2; ring.matrixAutoUpdate = false; ring.updateMatrix();
    cullByDistance(ring, ringGeo.boundingSphere!, FORT_VIEW);
    c.group.add(ring);
  }

  // ---- collapsed-wall rubble ramps (unchanged jump geometry + colliders) ----
  rampAng.forEach((a, i) => {
    const dx = Math.cos(a), dz = Math.sin(a), yaw = Math.atan2(dx, dz);
    const len = 10, h = 2.6, w = 5;
    const sx = FORT.x + dx * 13, sz = FORT.z + dz * 13, sy = terrainHeight(sx, sz);
    const ang = Math.atan2(h, len), sl = Math.hypot(h, len);
    // stepped fallen blocks forming the slope (tops follow the collider plane), flanked by tumbled stones
    for (let s = 0; s < 6; s++) {
      const t0 = s / 6, t1 = (s + 1) / 6, zz = (t0 + t1) / 2 * len, hh = Math.max(0.12, h * t0);
      geos.push(tint(new THREE.BoxGeometry(w, hh, len / 6 + 0.05), STONE[s % 4]).applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeTranslation(0, hh / 2 - 0.12, zz))).translate(sx, sy, sz));
    }
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-ang, yaw, 0, 'YXZ'));
    const slab = tint(new THREE.BoxGeometry(w, 0.3, sl), STONE[2]).applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(sx + dx * len / 2, sy + h / 2 - 0.08, sz + dz * len / 2), q, new THREE.Vector3(1, 1, 1)));
    geos.push(slab);
    c.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 0.15, sl / 2).setTranslation(sx + dx * len / 2, sy + h / 2 - 0.12, sz + dz * len / 2).setRotation(q).setFriction(1.2));
    c.ramps.push({ name: `Fort Esperanza cannon ${i + 1}`, position: new THREE.Vector3(sx, sy, sz), yaw, length: len, height: h });
    for (const side of [-1, 1]) rubble(sx + dx * 5 + dz * side * (w / 2 + 1.2), sz + dz * 5 - dx * side * (w / 2 + 1.2), 7, 1.6);
  });

  // ---- ground: worn cobbles + earth decal over the courtyard, low blade-clump grass tufts, moss at the wall feet ----
  courtyardGround(c, y, RAD);
  const tuft = tuftGeo(R);
  for (let i = 0; i < 170; i++) {
    const a = R() * 6.28, inner = RAD * Math.cos(Math.PI / N) - 1.1;
    const r = i < 110 ? inner - 0.3 - R() * 2.2 : i < 140 ? RAD + 1.4 + R() * 3 : R() * (inner - 4);
    const x = FORT.x + Math.cos(a) * r, z = FORT.z + Math.sin(a) * r, sc = 0.7 + R() * 0.6;
    const col = [0x6a8a3a, 0x7c9444, 0x5a7a34, 0x8a9a50, 0x9a9a5a][Math.floor(R() * 5)];
    k.put('wall', tuft.clone(), col, new THREE.Matrix4().makeRotationY(R() * 6.28).scale(new THREE.Vector3(sc, sc, sc)).setPosition(x, terrainHeight(x, z) - 0.01, z));
    if (i < 110 && i % 2 === 0) k.put('wall', new THREE.DodecahedronGeometry(1, 0), R() < 0.5 ? 0x3e5a2a : 0x4a6430,
      new THREE.Matrix4().makeRotationY(a).scale(new THREE.Vector3(0.5 + R() * 0.6, 0.05, 0.3 + R() * 0.3)).setPosition(x, terrainHeight(x, z) + 0.01, z));
  }

  const stoneGeo = mergeGeos(geos, true);
  const mesh = new THREE.Mesh(stoneGeo, stoneMat(y));
  mesh.name = 'isle-fort-stone'; mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  cullByDistance(mesh, stoneGeo.boundingSphere!, FORT_VIEW);
  c.group.add(mesh);
  c.pois.push({ name: 'Fort Esperanza', x: FORT.x, z: FORT.z, kind: 'fort' });
  c.landmarks.push({ name: 'Fort Esperanza', position: new THREE.Vector3(FORT.x, y, FORT.z) });
}

type SBox = (x: number, y0: number, z: number, w: number, h: number, d: number, color: number, yaw?: number, solid?: boolean, rx?: number, rz?: number) => void;
type SCyl = (x: number, y0: number, z: number, r: number, h: number, color: number, segs?: number, solid?: boolean) => void;

/**
 * Things to do inside Fort Esperanza. Everything stays off the two cannon-ramp run-up lines (east->west through the
 * courtyard at z = FORT.z +-4): the wall-walk is on the north wall, the magazine and the lookout tower are in the south half.
 */
function interior(c: RuralCtx, y: number, RAD: number, N: number, sbox: SBox, scyl: SCyl, k: Kit, R: Rng) {
  const ang = (WALK_SEG + 0.5) / N * Math.PI * 2 + Math.PI / N;            // wall-walk segment mid angle (north)
  const ux = Math.cos(ang), uz = Math.sin(ang), tx = -uz, tz = ux;            // radial out, tangent
  const inner = RAD * Math.cos(Math.PI / N) - 1.1, seg = 2 * RAD * Math.sin(Math.PI / N), WALK = y + 4.2;
  const yawT = Math.atan2(-tz, tx);                                           // local x along the tangent
  // rampart walk: slab on stone piers, 2 m wide behind the 5.2 m wall (1.0 m parapet + merlons)
  // (stops 6.3 m short of the NW corner: the big round bastion stands there)
  const rc = inner - 1.0, t0 = -seg / 2 + 1.7, t1 = seg / 2 - 6.3, L = t1 - t0, tm = (t0 + t1) / 2;
  sbox(FORT.x + ux * rc + tx * tm, WALK - 0.35, FORT.z + uz * rc + tz * tm, L, 0.35, 2.0, STONE[2], yawT);
  for (let t = t0 + 0.6; t <= t1 - 0.5; t += 3.2) sbox(FORT.x + ux * (rc - 0.6) + tx * t, y - 0.3, FORT.z + uz * (rc - 0.6) + tz * t, 0.7, WALK - 0.35 - y + 0.3, 0.7, STONE[1], yawT);
  // stair down into the courtyard (radially inward; 0.25 m risers / 0.42 m treads: the player controller walks these)
  const so = t0 + 1.4, NS = 17, rise = (WALK - y) / NS;
  for (let i = 0; i < NS; i++) {
    const r = rc - 1.0 - 0.21 - i * 0.42, top = WALK - (i + 1) * rise;
    if (top <= y + 0.02) break;
    sbox(FORT.x + ux * r + tx * so, y - 0.3, FORT.z + uz * r + tz * so, 1.6, top - y + 0.3, 0.42, STONE[i % 4], yawT);
  }
  // ---- powder magazine (vaulted, door facing the courtyard) + explosive barrels + the hidden doubloon ----
  const mx = FORT.x, mz = FORT.z + 16, MW = 7.6, MD = 5.4, MH = 3.0;
  sbox(mx, y - 0.4, mz + MD / 2 - 0.4, MW, MH + 0.4, 0.8, STONE[0]);                                 // back (south)
  for (const s of [-1, 1]) sbox(mx + s * (MW / 2 - 0.4), y - 0.4, mz, 0.8, MH + 0.4, MD, STONE[1]); // sides
  for (const s of [-1, 1]) sbox(mx + s * (MW / 4 + 0.55), y - 0.4, mz - MD / 2 + 0.4, MW / 2 - 1.1, MH + 0.4, 0.8, STONE[3]); // front, 1.8 m door
  sbox(mx, y + 2.2, mz - MD / 2 + 0.4, 2.6, MH - 2.2, 0.8, STONE[2]);                               // lintel
  for (let j = 0; j <= 6; j++) {                                                                     // barrel vault (stone rings)
    const th = (j / 6) * Math.PI;
    sbox(mx + Math.cos(th) * (MW / 2 - 0.4), y + MH + Math.sin(th) * 1.5 - 0.3, mz, 1.3, 0.6, MD + 0.3, STONE[j % 4], 0, j === 3, 0, th - Math.PI / 2);
  }
  sbox(mx, y + MH + 1.2, mz, MW - 1.6, 0.4, MD + 0.2, STONE[2]);                                    // walkable roof ridge
  // door: stone arch ring, dark studded timber doors (left leaf shut, right leaf swung open), iron lantern, painted sign
  const fz = mz - MD / 2;
  for (let j = 0; j <= 8; j++) {
    const th = (j / 8) * Math.PI, ax = mx + Math.cos(th) * 1.3, ay = y + 2.0 + Math.sin(th) * 1.3;
    sbox(ax, ay - 0.22, fz - 0.1, 0.5, 0.44, 0.3, j % 2 ? STONE[2] : STONE[0], 0, false, 0, th - Math.PI / 2);
  }
  for (const sd of [-1, 1]) sbox(mx + sd * 1.3, y, fz - 0.1, 0.5, 2.0, 0.3, STONE[2], 0, false);       // jamb pilasters
  const DOOR = 0x3a2618;
  k.box('wall', mx - 0.55, y, fz + 0.12, 1.08, 2.18, 0.1, DOOR, 0, true);                              // shut leaf
  const ox = mx + 1.62, oz = fz - 0.8;                                                                // open leaf, hinged at the right jamb
  k.box('wall', ox, y, oz, 0.1, 2.18, 1.08, DOOR, 0, false);
  for (const hy of [0.45, 1.75]) {
    k.box('metal', mx - 0.55, y + hy, fz + 0.06, 1.0, 0.08, 0.03, IRON, 0, false);                     // iron straps
    k.box('metal', ox - 0.06, y + hy, oz, 0.03, 0.08, 1.0, IRON, 0, false);
  }
  k.solid(ox, y + 1.09, oz, 0.05, 1.09, 0.54);
  k.box('metal', mx - 1.95, y + 2.45, fz - 0.15, 0.06, 0.06, 0.4, IRON, 0, false);                   // lantern bracket
  k.box('metal', mx - 1.95, y + 2.05, fz - 0.35, 0.26, 0.04, 0.26, IRON, 0, false);
  k.box('metal', mx - 1.95, y + 2.47, fz - 0.35, 0.3, 0.05, 0.3, IRON, 0, false);
  k.add('warm', new THREE.BoxGeometry(0.2, 0.36, 0.2).translate(mx - 1.95, y + 2.27, fz - 0.35));
  c.group.add(signBoard('POLVORÍN', mx + 2.25, y + 1.75, fz - 0.03));
  // cannonball pyramids either side of the door
  const ball = new THREE.IcosahedronGeometry(0.13, 1);
  for (const sx of [-2.4, 2.6]) {
    for (let lv = 0; lv < 4; lv++) for (let i = 0; i < 4 - lv; i++) for (let j = 0; j < 4 - lv; j++)
      k.put('metal', ball.clone(), 0x2a2826, new THREE.Matrix4().setPosition(mx + sx + (i - (3 - lv) / 2) * 0.26, y + 0.13 + lv * 0.2, fz - 0.6 + (j - (3 - lv) / 2) * 0.26));
    k.solid(mx + sx, y + 0.4, fz - 0.6, 0.52, 0.4, 0.52);
  }
  FORT_BARRELS.length = 0;
  for (const [bx, bz] of [[-2.3, 1.2], [-1.5, 1.35], [-2.4, 0.3], [1.7, 0.6], [2.4, 1.2], [2.4, 0.1], [-0.7, 1.4]]) FORT_BARRELS.push({ x: mx + bx, y, z: mz + bz });
  FORT_BARRELS.push({ x: -738.0, y: terrainHeight(-738, 1826), z: 1826 }, { x: -737.2, y: terrainHeight(-737.2, 1827.1), z: 1827.1 }); // a pair by the SW wall
  sbox(mx + 0.8, y, mz + 1.4, 1.2, 0.8, 0.9, WOOD, 0, true);                                         // crate at the back...
  FORT_SECRET.x = mx + 0.8; FORT_SECRET.y = y + 1.25; FORT_SECRET.z = mz + 1.4;                         // ...with the doubloon on it
  // ---- lookout tower: round, external spiral stair, crenellated top, ladder to a timber look-out cabin ----
  const lx = FORT.x + 12, lz = FORT.z + 12, LR = 3.2, steps = 29, sr = 0.25, top = y + steps * sr;
  scyl(lx, y - 0.6, lz, LR, top - y + 0.6, STONE[0], 18);
  const a0 = Math.atan2(FORT.z - lz, FORT.x - lx);                          // start facing the courtyard centre
  for (let i = 0; i < steps; i++) {
    const a = a0 + (i / steps) * Math.PI * 2 * 0.92, r = LR + 0.7, h = (i + 1) * sr;
    sbox(lx + Math.cos(a) * r, y + h - 0.3, lz + Math.sin(a) * r, 1.4, 0.3, 1.05, STONE[i % 4], -a);
  }
  const aTop = a0 + Math.PI * 2 * 0.92;
  for (let j = 0; j < 12; j++) {                                            // merlons, gap where the stair arrives
    const a = (j / 12) * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(a - aTop), Math.cos(a - aTop))) < 0.45) continue;
    sbox(lx + Math.cos(a) * (LR - 0.35), top, lz + Math.sin(a) * (LR - 0.35), 0.9, 0.9, 0.6, STONE[1], -a - Math.PI / 2);
  }
  // timber look-out cabin on four posts + ladder (decorative climb) + signal brazier
  for (const [px, pz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.cyl('wall', lx + px * 1.3, top, lz + pz * 1.3, 0.1, 3.0, WOOD, 6);
  k.box('wall', lx, top + 2.4, lz, 3.0, 0.15, 3.0, WOOD, 0, true);
  k.put('wall', new THREE.ConeGeometry(2.3, 1.1, 4, 1).rotateY(Math.PI / 4).translate(0, 0.55, 0), 0x6a4a2e, new THREE.Matrix4().setPosition(lx, top + 4.6, lz));
  for (const [px, pz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.cyl('wall', lx + px * 1.3, top + 2.55, lz + pz * 1.3, 0.08, 2.0, WOOD, 6);
  // steep ship ladder up to the cabin floor: rungs on stringers over an invisible 47 deg ramp (the controller climbs <= 50 deg)
  const LA = Math.atan2(2.55, 2.4), LL = Math.hypot(2.55, 2.4), lcx = lx + 1.5 - 1.2, lcz = lz - 1.85;
  for (let i = 0; i < 9; i++) k.box('wall', lx + 1.5 - 2.4 + (i + 0.5) * (2.4 / 9), top + (i + 1) * (2.55 / 9) - 0.05, lcz, 0.12, 0.05, 0.6, WOOD, 0, false);
  for (const s of [-0.32, 0.32]) k.put('wall', new THREE.BoxGeometry(LL, 0.08, 0.06), 0x5a3e26, new THREE.Matrix4().makeRotationZ(LA).setPosition(lcx, top + 1.275, lcz + s));
  c.world.createCollider(RAPIER.ColliderDesc.cuboid(LL / 2, 0.04, 0.3).setTranslation(lcx + Math.sin(LA) * 0.04, top + 1.275 - Math.cos(LA) * 0.04, lcz)
    .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), LA)));
  k.cyl('metal', lx + 1.8, top, lz + 1.8, 0.35, 0.5, 0x2a2622, 8);
  k.add('warm', new THREE.ConeGeometry(0.28, 0.6, 6).translate(lx + 1.8, top + 0.75, lz + 1.8));
  void R;
}

/** Low grass clump: 7 thin tapered blades (<= 0.3 m), both windings so they read from every side. */
function tuftGeo(R: Rng): THREE.BufferGeometry {
  const p: number[] = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + R() * 0.6, r0 = 0.02 + R() * 0.04, h = 0.16 + R() * 0.14, lean = 0.05 + R() * 0.08, w = 0.018 + R() * 0.01;
    const cx = Math.cos(a), cz = Math.sin(a), tx = -cz * w, tz = cx * w;
    const b = [cx * r0, 0, cz * r0], tip = [cx * (r0 + lean), h, cz * (r0 + lean)];
    const v0 = [b[0] - tx, 0, b[2] - tz], v1 = [b[0] + tx, 0, b[2] + tz];
    p.push(...v0, ...v1, ...tip, ...v1, ...v0, ...tip);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, n.getX(i) * 0.3, 0.95, n.getZ(i) * 0.3); // soft, sky-lit grass normals
  return g;
}

/** Courtyard decal: rounded cobbles in running courses, worn to packed earth in patches and along the cart tracks. */
function courtyardGround(c: RuralCtx, y: number, RAD: number) {
  const R0 = RAD * Math.cos(Math.PI / 8) - 1.2;
  const g = new THREE.CircleGeometry(R0, 48).rotateX(-Math.PI / 2);
  const mat = hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 'isle-fort-cobbles-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        vec2 w = vHbW.xz;
        vec2 q = vec2(w.x / 0.34, w.y / 0.3); q.x += 0.5 * mod(floor(q.y), 2.0);
        vec2 id = floor(q), f = fract(q) - 0.5;
        float h = hbH1(id), stone = 1.0 - smoothstep(0.3, 0.46, max(abs(f.x) * (0.9 + 0.2 * h), abs(f.y)) + 0.08 * hbN2(w * 7.0));
        vec3 sc = mix(vec3(0.46, 0.43, 0.38), vec3(0.6, 0.56, 0.5), h) * (0.85 + 0.25 * hbN2(w * 3.0));
        vec3 earth = mix(vec3(0.36, 0.29, 0.21), vec3(0.45, 0.38, 0.28), hbN2(w * 0.7));
        float wear = smoothstep(0.42, 0.62, hbFbm(w * 0.12)) + smoothstep(2.2, 0.6, abs(abs(w.y - ${FORT.z.toFixed(1)}) - 3.6)) * 0.6;
        vec3 col = mix(mix(earth * 0.8, sc, stone), earth, clamp(wear, 0.0, 1.0));
        col = mix(col, vec3(0.24, 0.32, 0.16), (1.0 - stone) * smoothstep(0.5, 0.8, hbN2(w * 1.3)) * 0.5); // moss in the joints
        float r = length(w - vec2(${FORT.x.toFixed(1)}, ${FORT.z.toFixed(1)})) / ${R0.toFixed(2)};
        diffuseColor.rgb = col;
        diffuseColor.a = 1.0 - smoothstep(0.86, 1.0, r);
      }`);
  });
  g.translate(FORT.x, y + 0.03, FORT.z); g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true; m.name = 'isle-fort-cobbles'; m.renderOrder = 1;
  m.matrixAutoUpdate = false; m.updateMatrix();
  cullByDistance(m, g.boundingSphere!, FORT_VIEW);
  c.group.add(m);
}

/** Painted timber sign board (double-sided not needed: wall-mounted). */
function signBoard(text: string, x: number, y: number, z: number, yaw = Math.PI): THREE.Mesh {
  const tex = canvasTex(512, 160, (g) => {
    g.fillStyle = '#e8dcc0'; g.fillRect(0, 0, 512, 160);
    g.strokeStyle = '#5a3a20'; g.lineWidth = 14; g.strokeRect(7, 7, 498, 146);
    g.fillStyle = '#9a1c14'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 92px Georgia, "Times New Roman", serif'; g.fillText(text, 256, 86, 470);
  });
  const g = new THREE.PlaneGeometry(1.5, 0.47);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)); g.computeBoundingSphere();
  const m = new THREE.Mesh(g, mats.std({ map: tex, roughness: 0.8 }));
  m.name = 'isle-fort-sign'; m.matrixAutoUpdate = false; m.updateMatrix();
  cullByDistance(m, g.boundingSphere!, FORT_VIEW);
  return m;
}
