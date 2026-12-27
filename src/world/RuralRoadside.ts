/**
 * Roadside POIs: Starlite Diner (chrome railcar diner), Gullwing Fuel (canopy, 4 pump islands, price totem, kiosk)
 * and Sandpiper Village (houses with porches, chimneys, mailboxes, picket fences, chapel). All standing parts
 * merge into ONE vertex-colour mesh and all glow parts into ONE glow mesh (2 materials here; sign faces are a
 * third, merged by the caller from the POI sign atlas: slots 0 GULLWING, 1 STARLITE, 2 PRICES, 3 SANDPIPER).
 * The meshes are static world-space geometry, distance-culled at 300 m by Materials.updateDistanceCull, which
 * re-evaluates only once the camera has moved >= 1 m and never hides anything within 60 m of the camera.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Rng } from './Layout';
import { GAS, VILLAGE_Z } from './RuralLayout';
import { sampleH } from './Heightfield';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';
import { dinerInterior, storeInterior } from './InteriorRooms';
import { hook, baseHook, weatherHook, cullByDistance, mergeGeos, tint, xf } from './Materials';
import { nightMat } from './RuralDress';

/** Buckets used by the roadside: wall/metal are standing parts, the rest are night glow. */
type RsBucket = 'wall' | 'metal' | 'warm' | 'pink' | 'cyan' | 'white';
const GLOW: Record<'warm' | 'pink' | 'cyan' | 'white', [number, number, number, number]> = {
  warm: [1.0, 0.72, 0.4, 1.0], pink: [1.0, 0.25, 0.6, 2.4], cyan: [0.25, 0.9, 1.0, 2.2], white: [1.0, 0.97, 0.9, 1.6],
};
/** Night glow from the baked vertex colour: all four glow buckets share this one material. */
const GLOW_HOOK = (s: THREE.WebGLProgramParametersWithUniforms) => {
  s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
    totalEmissiveRadiance += vColor * (0.12 + 1.6 * uNight);`);
};
/**
 * One batch for the whole roadside: every part is tinted at build time into the standing or glow list, then
 * flush() merges each list into a single mesh. Colliders are created exactly as RuralKit did (same boxes).
 */
class RoadsideBatch {
  private solidGeos: THREE.BufferGeometry[] = [];
  private glowGeos: THREE.BufferGeometry[] = [];
  constructor(private c: RuralCtx) {}
  private add(bucket: RsBucket, g: THREE.BufferGeometry) {
    if (bucket === 'warm' || bucket === 'pink' || bucket === 'cyan' || bucket === 'white') {
      const [r, gn, b, k] = GLOW[bucket];
      g = tint(g, 0xffffff);
      const attr = g.attributes.color as THREE.BufferAttribute, s = k / 1.6;
      for (let i = 0; i < attr.count; i++) attr.setXYZ(i, r * s, gn * s, b * s);
      this.glowGeos.push(g);
    } else this.solidGeos.push(g);
  }
  /** Box with base at y (centre x/z), optional yaw; adds a cuboid collider when solid. */
  box(bucket: RsBucket, x: number, y: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, solid = true) {
    this.add(bucket, tint(xf(new THREE.BoxGeometry(w, h, d), 0, h / 2, 0), color).applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)));
    if (solid) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.c.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y + h / 2, z).setRotation(q).setFriction(0.9));
    }
  }
  /** Vertical cylinder with base at y. */
  cyl(bucket: RsBucket, x: number, y: number, z: number, r: number, h: number, color: number, segs = 10, solid = false) {
    this.add(bucket, tint(xf(new THREE.CylinderGeometry(r, r, h, segs), 0, h / 2, 0), color).translate(x, y, z));
    if (solid) this.c.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(x, y + h / 2, z));
  }
  /** Any geometry, tinted, placed by a matrix. */
  put(bucket: RsBucket, g: THREE.BufferGeometry, color: number, m: THREE.Matrix4) { this.add(bucket, tint(g, color).applyMatrix4(m)); }
  /** Axis-aligned solid collider only. */
  solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    this.c.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.9));
  }
  /** Building on sloped ground: foundation down to the lowest corner, returns floor height. */
  building(x: number, z: number, w: number, d: number, h: number, color: number, yaw = 0, roof = 0, roofColor = 0x7a4a3a): number {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    let lo = Infinity, hi = -Infinity;
    for (const [a, b] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) {
      const y = sampleH(x + a * c + b * s, z - a * s + b * c); lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    const floor = hi + 0.15;
    this.box('wall', x, lo - 0.5, z, w + 0.4, floor - lo + 0.5, d + 0.4, 0x8d8a84, yaw);
    this.box('wall', x, floor, z, w, h, d, color, yaw);
    if (roof > 0) { // gable prism along local x
      const g = new THREE.CylinderGeometry(1, 1, 1, 3, 1);
      g.rotateZ(Math.PI / 2); g.rotateX(-Math.PI / 2);
      this.add('wall', tint(g, roofColor).applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeScale(w + 0.8, roof / 1.5, (d + 0.8) / 1.732))).translate(x, floor + h + roof / 3, z));
    }
    return floor;
  }
  /** Warm lit windows on the +z/-z faces (local) of a building. */
  windows(x: number, z: number, w: number, d: number, floor: number, floors: number, yaw: number, R: Rng) {
    for (let f = 0; f < floors; f++) for (let wx = -w / 2 + 1.6; wx <= w / 2 - 1.4; wx += 2.6) for (const side of [-1, 1]) {
      if (R() < 0.35) continue;
      const g = new THREE.PlaneGeometry(1.1, 1.3);
      if (side < 0) g.rotateY(Math.PI);
      g.translate(wx, floor + 1.5 + f * 3, side * (d / 2 + 0.03));
      this.add('warm', g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw)).translate(x, 0, z));
    }
  }
  /** Merge each list into one mesh: one shared vertex-colour material for standing parts, one for glow. */
  flush() {
    const emit = (list: THREE.BufferGeometry[], mat: THREE.Material, name: string, view: number) => {
      if (!list.length) return;
      const geo = mergeGeos(list, true);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.castShadow = view === 300; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      if (geo.boundingSphere) cullByDistance(mesh, geo.boundingSphere, view);
      this.c.group.add(mesh);
      for (const g of list) g.dispose();
    };
    emit(this.solidGeos, hook(nightMat({ vertexColors: true, roughness: 0.7, metalness: 0.2 }), 'roadside-solid-v1', weatherHook({ amt: 0.22, streak: 0.16 })), 'roadside-standing', 300);
    emit(this.glowGeos, hook(new THREE.MeshStandardMaterial({ vertexColors: true, color: 0x404040, roughness: 0.4 }), 'roadside-glow-v1', baseHook, GLOW_HOOK), 'roadside-glow', 450);
    this.solidGeos.length = 0; this.glowGeos.length = 0;
  }
}

/** Sign quad mapped to atlas slot (0..3: [col,row] in a 2x2 atlas), facing +z after `m`. */
function signQuad(w: number, h: number, slot: number, m: THREE.Matrix4): THREE.BufferGeometry {
  const p = new THREE.PlaneGeometry(w, h);
  const uv = p.getAttribute('uv') as THREE.BufferAttribute;
  const col = slot % 2, row = Math.floor(slot / 2);
  for (let v = 0; v < uv.count; v++) uv.setXY(v, (col + uv.getX(v)) * 0.5, 1 - (row + 1 - uv.getY(v)) * 0.5);
  return p.applyMatrix4(m);
}
const M = (x: number, y: number, z: number, yaw = 0) => new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);

function diner(c: RuralCtx, k: RoadsideBatch, signs: THREE.BufferGeometry[]) {
  const cx = GAS.x + 22, cz = GAS.z + 16, L = 22, R = 2.6;
  const f = k.building(cx, cz, L + 2 * R + 1, 2 * R + 1, 0.01, 0x7a4038) - 0.0; // brick plinth, returns floor
  const y = f + 0.35;
  k.box('wall', cx, f, cz, L + 2 * R + 0.6, 0.36, 2 * R + 0.6, 0x5a2e2a, 0, false);
  // lower chrome body with rounded ends (half cylinders), red stripe, window band, mullions, barrel roof
  // hollow shell (walk-in interior: InteriorRooms.dinerInterior adds the colliders); the -z side has a gap at the vestibule
  const side = (yy: number, hh: number, off: number, th: number, color: number, bucket: 'metal' | 'wall' | 'warm') => {
    k.box(bucket, cx, yy, cz + off, L, hh, th, color, 0, false);
    for (const s of [-1, 1]) k.box(bucket, cx + s * (0.75 + (L / 2 - 0.75) / 2), yy, cz - off, L / 2 - 0.75, hh, th, color, 0, false);
  };
  side(y, 2.2, R - 0.04, 0.08, 0xd9dee3, 'metal');
  for (const s of [-1, 1]) {
    const end = new THREE.CylinderGeometry(R, R, 3.4, 16, 1, false, 0, Math.PI); end.translate(0, 1.7, 0);
    k.put('metal', end, 0xd9dee3, M(cx + s * L / 2, y, cz, s > 0 ? 0 : Math.PI));
    const band = new THREE.CylinderGeometry(R + 0.03, R + 0.03, 1.1, 16, 1, true, 0, Math.PI); band.translate(0, 2.85, 0);
    k.put('warm', band, 0xffffff, M(cx + s * L / 2, y, cz, s > 0 ? 0 : Math.PI));
    const stripe = new THREE.CylinderGeometry(R + 0.04, R + 0.04, 0.38, 16, 1, true, 0, Math.PI); stripe.translate(0, 1.1, 0);
    k.put('wall', stripe, 0xc0262c, M(cx + s * L / 2, y, cz, s > 0 ? 0 : Math.PI));
  }
  side(y + 0.92, 0.38, R + 0.02, 0.06, 0xc0262c, 'wall');
  // window band: real glass + warm impostor panels are added by dinerInterior
  for (let x = -L / 2 + 1.2; x <= L / 2 - 1.1; x += 1.6) for (const s of [-1, 1]) if (s > 0 || Math.abs(x) > 0.95) k.box('metal', cx + x, y + 2.3, cz + s * (R + 0.02), 0.12, 1.1, 0.14, 0xb8bec4, 0, false);
  k.box('metal', cx, y + 3.4, cz, L + 0.2, 0.12, 2 * R + 0.2, 0xb0b6bc, 0, false);
  const roof = new THREE.CylinderGeometry(R, R, L, 18, 1, false, 0, Math.PI); roof.rotateZ(Math.PI / 2); // axis along x, dome up
  k.put('metal', roof.scale(1, 0.45, 1), 0xe6eaee, M(cx, y + 3.45, cz));
  // entry vestibule + steps on the forecourt side (-z)
  for (const s of [-1, 1]) { k.box('metal', cx + s * 1.55, y, cz - R - 0.9, 0.1, 3.2, 1.8, 0xd0d5da, 0, false); k.box('metal', cx + s * 1.15, y, cz - R - 1.75, 0.9, 3.2, 0.1, 0xd0d5da, 0, false); }
  k.box('metal', cx, y + 2.3, cz - R - 1.75, 1.4, 0.9, 0.1, 0xd0d5da, 0, false);
  k.box('metal', cx, y + 3.05, cz - R - 0.9, 3.2, 0.15, 1.8, 0xd0d5da, 0, false);
  k.box('warm', cx, y + 2.42, cz - R - 1.82, 1.2, 0.12, 0.03, 0xffffff, 0, false);
  // vestibule floor + entry steps down to the forecourt (solid; risers <= 0.22 m, 0.4 m treads)
  const g0 = sampleH(cx, cz - R - 3.2), rise = y - g0, n = Math.max(1, Math.ceil(rise / 0.22));
  k.box('wall', cx, g0 - 0.2, cz - R - 0.9, 3.2, y - g0 + 0.2, 1.8, 0x9a9a9a);
  for (let i = 0; i < n - 1; i++) { const zf = cz - R - 1.8 - 0.4 * i; k.box('wall', cx, g0 - 0.2, zf - 0.2, 3.2, y - (i + 1) * (rise / n) - g0 + 0.2, 0.4, 0x9a9a9a); }
  // roof sign with neon tube outline and a star
  const sy = y + 4.6;
  for (const sx of [-4.2, 4.2]) k.box('metal', cx + sx, y + 3.8, cz, 0.18, 1.2, 0.18, 0x666a6e, 0, false);
  signs.push(signQuad(9.6, 2.4, 1, M(cx, sy + 1.2, cz - 0.05, Math.PI)), signQuad(9.6, 2.4, 1, M(cx, sy + 1.2, cz + 0.05, 0)));
  for (const [dx, dy, w, h] of [[0, 0, 10.2, 0.12], [0, 2.4, 10.2, 0.12], [-5.05, 0, 0.12, 2.52], [5.05, 0, 0.12, 2.52]]) k.box('pink', cx + dx, sy + dy - 0.06, cz, w, h, 0.3, 0xffffff, 0, false);
  k.box('cyan', cx + 6.2, sy + 1.0, cz, 0.9, 0.9, 0.12, 0xffffff, Math.PI / 4, false);
  // parked-car bays painted in front (lines along z)
  for (let i = 0; i <= 7; i++) k.box('white', cx - 10 + i * 2.8, f - 0.02, cz - R - 6.2, 0.12, 0.03, 5, 0xffffff, 0, false);
  c.spills.push({ x: cx, y: f, z: cz - R - 4, r: 11, c: 0xff5fb4, k: 0.25 }, { x: cx, y: f, z: cz - R - 1, r: 7, c: 0xffc080, k: 0.3 });
  dinerInterior(c, cx, cz, L, R, y);
  c.pois.push({ name: 'Starlite Diner', x: cx, z: cz, kind: 'diner' });
  c.landmarks.push({ name: 'Starlite Diner', position: new THREE.Vector3(cx, y, cz) });
}

function fuel(c: RuralCtx, k: RoadsideBatch, signs: THREE.BufferGeometry[]) {
  const y = sampleH(GAS.x, GAS.z);
  k.box('wall', GAS.x, y - 0.1, GAS.z, GAS.w - 2, 0.16, GAS.d - 2, 0x66686a, 0, false); // forecourt slab
  const px = GAS.x - 14, pz = GAS.z - 6, W = 26, D = 15, H = 5.4;
  // canopy: 6 round columns, deck with fascia (brand blue + yellow stripe), recessed light panels underneath
  for (const dx of [-9, 0, 9]) for (const dz of [-5, 5]) k.cyl('metal', px + dx, y, pz + dz, 0.28, H, 0xe4e4e4, 12, true);
  k.box('wall', px, y + H, pz, W, 0.7, D, 0xf2f2f2, 0, false);
  k.box('wall', px, y + H + 0.7, pz, W + 0.4, 0.6, D + 0.4, 0x1d4f8a, 0, false);
  k.box('wall', px, y + H + 0.5, pz, W + 0.44, 0.16, D + 0.44, 0xffc21a, 0, false);
  for (const dx of [-9, -3, 3, 9]) for (const dz of [-4, 0, 4]) k.box('white', px + dx, y + H - 0.04, pz + dz, 3.2, 0.05, 1.4, 0xffffff, 0, false);
  // 4 pump islands: kerb, end bollards, two dispensers each (body, screen, header, hose)
  for (const dx of [-9, -3, 3, 9]) {
    const ix = px + dx;
    k.box('wall', ix, y, pz, 1.3, 0.22, 7.2, 0xbdbdbd, 0, false);
    for (const dz of [-3.9, 3.9]) k.cyl('wall', ix, y, pz + dz, 0.16, 1.0, 0xffc21a, 8, true);
    for (const dz of [-1.6, 1.6]) {
      k.box('wall', ix, y + 0.22, pz + dz, 0.9, 1.75, 0.6, 0xf0f0f0);
      k.box('wall', ix, y + 0.22, pz + dz, 0.94, 0.5, 0.64, 0xc8262c, 0, false);
      k.box('cyan', ix, y + 1.3, pz + dz, 0.96, 0.32, 0.4, 0xffffff, 0, false);
      k.box('wall', ix, y + 1.97, pz + dz, 1.0, 0.25, 0.7, 0x1d4f8a, 0, false);
      for (const s of [-1, 1]) k.box('metal', ix + s * 0.5, y + 0.6, pz + dz, 0.06, 0.9, 0.06, 0x1a1a1a, 0, false);
    }
  }
  c.spills.push({ x: px, y, z: pz, r: 18, c: 0xf2f4ff, k: 0.34 }, { x: px, y, z: pz, r: 9, c: 0xffffff, k: 0.3 });
  // kiosk shop: lit glass front, door, parapet, sign band, ice chest
  const kx = GAS.x + 24, kz = GAS.z - 13;
  // Pelican Pantry: hollow shell (foundation solid; walls visual here, colliders + glass + door + room in storeInterior)
  let lo = Infinity, hi = -Infinity;
  for (const [a, b] of [[-7.5, -4.5], [7.5, -4.5], [-7.5, 4.5], [7.5, 4.5]]) { const hh = sampleH(kx + a, kz + b); lo = Math.min(lo, hh); hi = Math.max(hi, hh); }
  const f = hi + 0.15, SW = 0xeae3d6;
  k.box('wall', kx, lo - 0.5, kz, 15.4, f - lo + 0.5, 9.4, 0x8d8a84);
  k.box('wall', kx, f, kz - 4.45, 15, 4, 0.1, SW, 0, false);
  for (const s of [-1, 1]) k.box('wall', kx + s * 7.45, f, kz, 0.1, 4, 9, SW, 0, false);
  for (const [x0, x1, y0, y1] of [[-7.5, -6.25, 0, 4], [-6.25, 3.25, 0, 0.5], [-6.25, 3.25, 2.8, 4], [3.25, 4.3, 0, 4], [4.3, 5.7, 2.3, 4], [5.7, 7.5, 0, 4]])
    k.box('wall', kx + (x0 + x1) / 2, f + y0, kz + 4.45, x1 - x0, y1 - y0, 0.1, SW, 0, false);
  for (let x = -6; x <= 3; x += 1.9) k.box('metal', kx + x, f + 0.5, kz + 4.56, 0.1, 2.3, 0.1, 0x8a8f94, 0, false);
  k.box('wall', kx, f + 4, kz, 15.4, 0.6, 9.4, 0x1d4f8a, 0, false);
  k.box('cyan', kx, f + 3.2, kz + 4.62, 12, 0.6, 0.05, 0xffffff, 0, false);
  k.box('metal', kx - 7, f, kz + 5.4, 1.6, 1.0, 0.8, 0xdfe8f0);
  c.spills.push({ x: kx, y: f, z: kz + 7, r: 7, c: 0xffd9a0, k: 0.3 });
  storeInterior(c, kx, kz, f);
  // price totem at the road: two legs, brand panel over price panel, lit edges
  const tx = GAS.x - 36, tz = GAS.z - 22, ty = sampleH(tx, tz);
  for (const s of [-1, 1]) k.box('metal', tx + s * 1.1, ty, tz, 0.3, 9, 0.3, 0x7a7e82);
  k.box('wall', tx, ty + 3.2, tz, 3.0, 6.2, 0.5, 0x1d4f8a, 0, false);
  for (const sd of [-1, 1]) {
    signs.push(signQuad(2.7, 1.35, 0, M(tx, ty + 8.1, tz + sd * 0.27, sd > 0 ? 0 : Math.PI)));
    signs.push(signQuad(2.7, 1.35, 2, M(tx, ty + 6.2, tz + sd * 0.27, sd > 0 ? 0 : Math.PI)));
  }
  k.box('white', tx, ty + 9.35, tz, 3.1, 0.1, 0.55, 0xffffff, 0, false);
  c.pois.push({ name: 'Gullwing Fuel', x: px, z: pz, kind: 'gas' });
}

function village(c: RuralCtx, k: RoadsideBatch, R: Rng, signs: THREE.BufferGeometry[]) {
  const pastel = [0xf2dcc0, 0xe8c7a4, 0xcfe0d6, 0xf0c8b8, 0xd6e2f0, 0xf5e6a8, 0xffffff];
  for (let x = 1004; x <= 1206; x += 30) for (const side of [-1, 1]) {
    if (side < 0 && x > 1150 && x < 1200) continue; // chapel lot
    const hx = x + (R() - 0.5) * 6, hz = VILLAGE_Z + side * (24 + R() * 3);
    const w = 9 + R() * 3, d = 8 + R() * 2, floors = R() < 0.4 ? 2 : 1;
    const yaw = side > 0 ? Math.PI : 0; // front (+z local) faces the lane
    const f = k.building(hx, hz, w, d, floors * 3, pastel[Math.floor(R() * pastel.length)], yaw, 2.4, R() < 0.5 ? 0x7a4a3a : 0x4f5a66);
    k.windows(hx, hz, w, d, f, floors, yaw, R);
    const fz = -side; // unit z toward the lane
    // porch deck + posts + roof, door
    const pz = hz + fz * (d / 2 + 1.1);
    k.box('wall', hx, f - 0.35, pz, 4.4, 0.35, 2.2, 0x8a6a4a, 0, false);
    for (const s of [-1, 1]) k.box('wall', hx + s * 2.0, f, pz + fz * 0.9, 0.16, 2.6, 0.16, 0xf4f0e8, 0, false);
    k.box('wall', hx, f + 2.6, pz, 4.8, 0.14, 2.6, 0x5a4a40, 0, false);
    k.box('warm', hx, f, hz + fz * (d / 2 + 0.03), 1.0, 2.1, 0.06, 0xffffff, 0, false);
    // chimney on the roof
    k.box('wall', hx + (R() - 0.5) * w * 0.5, f + floors * 3, hz + (R() - 0.5) * 1.5, 0.8, 3.4, 0.8, 0x8a5040, 0, false);
    // picket fence along the front yard with a gate gap, mailbox at the lane edge
    const yz = hz + fz * (d / 2 + 4.6);
    for (let t = -w / 2 - 1; t < w / 2 + 1; t += 1.2) {
      if (Math.abs(t) < 0.9) continue;
      const fy = sampleH(hx + t, yz);
      k.box('wall', hx + t, fy, yz, 0.1, 0.95, 0.06, 0xf6f4ee, 0, false);
    }
    const ry = sampleH(hx - 1.5, yz);
    k.box('wall', hx, ry + 0.6, yz, w + 2, 0.08, 0.05, 0xf6f4ee, 0, false);
    k.box('wall', hx - 1.5, ry, yz + fz * 0.6, 0.1, 1.1, 0.1, 0x6a5038, 0, false);
    k.box('metal', hx - 1.5, ry + 1.1, yz + fz * 0.6, 0.3, 0.3, 0.5, [0x2a4a7a, 0x9a2a2a, 0x2a6a3a][Math.floor(R() * 3)], 0, false);
  }
  // chapel with a bell tower
  const cx = 1176, cz = VILLAGE_Z - 26;
  const f = k.building(cx, cz, 10, 16, 6, 0xf4efe6, Math.PI / 2, 3.5, 0x5a3a2e);
  k.box('wall', cx, f, cz + 9, 4, 15, 4, 0xf4efe6);
  k.box('wall', cx, f + 15, cz + 9, 4.6, 0.6, 4.6, 0x5a3a2e);
  k.box('white', cx, f + 9.5, cz + 11.02, 1.2, 1.2, 0.05, 0xffffff, 0, false);
  // village sign at the ring junction
  const sx = 990, sz = VILLAGE_Z + 12, sy = sampleH(sx, sz);
  for (const s of [-1, 1]) k.box('wall', sx, sy, sz + s * 1.3, 0.14, 2.6, 0.14, 0x6a5038, 0, false);
  signs.push(signQuad(3.2, 1.6, 3, M(sx - 0.05, sy + 2.0, sz, -Math.PI / 2)), signQuad(3.2, 1.6, 3, M(sx + 0.05, sy + 2.0, sz, Math.PI / 2)));
  c.pois.push({ name: 'Sandpiper Village', x: 1110, z: VILLAGE_Z, kind: 'village' });
  c.landmarks.push({ name: 'Sandpiper Village', position: new THREE.Vector3(1110, sampleH(1110, VILLAGE_Z), VILLAGE_Z) });
}

export function buildRoadside(c: RuralCtx, _k: Kit, R: Rng, signs: THREE.BufferGeometry[]) {
  const k = new RoadsideBatch(c);
  fuel(c, k, signs);
  diner(c, k, signs);
  village(c, k, R, signs);
  k.flush();
}
