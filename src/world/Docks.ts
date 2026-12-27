import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { QUAY_X, OUTER, SEA, SLAB, type Rng } from './Layout';
import type { Lot } from './BlockPlan';
import { clip } from './BuildClip';
import { onCourt } from './RoomCourts';
import type { Landmark } from './Parks';
import { addBeacons } from './Rooftops';
import { instanced, addChunked, mat4, mergeGeos, tint, xf, canvasTex, lodBuild } from './Materials';

/** ISO 40 ft box: long axis along local z. */
const CL = 12.2, CH = 2.6, CW = 2.44;
const COLORS = [0xa8382a, 0x1e5a9a, 0x2f7a4a, 0xd8742a, 0x8a8e92, 0xe8e6e0, 0x2a8a8a, 0xd8b02a, 0x6a3a7a, 0x9a2a2a, 0x3a4a6a];
const CRANES_Z = [-430, -250, -80, 90, 260, 410];
/** no containers on the plot of the cruise terminal (RoomCruiseTerminal.ts, -604, -470) and on the way to it from the ring road (z -457..-434) */
const clearOfTerminal = (x: number, z: number) => !(z > -484 && z < -440 && x < (z > -457 ? -505 : -590));
const SHIPS: [number, number][] = [[-661, -330], [-661, 190]]; // [x, z] centres

function chainTex(): THREE.CanvasTexture {
  const t = canvasTex(64, 64, (g) => {
    g.clearRect(0, 0, 64, 64);
    g.strokeStyle = '#b8bcc0'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(64, 64); g.moveTo(64, 0); g.lineTo(0, 64); g.stroke();
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Paint the hull by height: dark below the waterline, red above, white waterline stripe, grey deck. */
function hullTint(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.attributes.position, n = pos.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const y = pos.getY(i);
    c.setHex(y < SEA + 0.6 ? 0x1a2a42 : y < SEA + 6.2 ? 0x6e1410 : y < SEA + 6.6 ? 0xd8d8d8 : 0x8a8e92);
    arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
  return g;
}

export function buildDocks(group: THREE.Group, world: RAPIER.World, R: Rng, lots: Lot[], landmarks: Landmark[]) {
  const cM: THREE.Matrix4[] = [], cC: THREE.Color[] = [];
  const col = () => new THREE.Color(COLORS[Math.floor(R() * COLORS.length)]).multiplyScalar(0.8 + R() * 0.3);
  const beaconM: THREE.Matrix4[] = [], beaconPh: number[] = [];
  // One shared vertex-colour material for every standing (tinted) part: ship bridges, cranes, rails, bollards, posts.
  const standing = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4 });
  const postGeo = tint(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), 0x8a8e92);

  /** Rows of stacks. Long axis along z if alongZ. Colliders per stack. */
  const stacks = (x0: number, z0: number, cols: number, rows: number, y: number, alongZ: boolean, maxH: number, collide = true) => {
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const h = Math.floor(R() * (maxH + 1));
      if (!h) continue;
      const lx = alongZ ? x0 + i * (CW + 0.3) : x0 + j * (CL + 0.6);
      const lz = alongZ ? z0 + j * (CL + 0.6) : z0 + i * (CW + 0.3);
      const ax = (alongZ ? CW : CL) / 2, az = (alongZ ? CL : CW) / 2, free = clearOfTerminal(lx, lz) && !onCourt(lx - ax, lx + ax, lz - az, lz + az); // the random numbers are still drawn, so all other stacks stay as they are
      for (let k = 0; k < h; k++) {
        const m = mat4(lx + (R() - 0.5) * 0.15, y + k * CH, lz + (R() - 0.5) * 0.2, (alongZ ? 0 : Math.PI / 2) + (R() - 0.5) * 0.01), c = col();
        if (free) { cM.push(m); cC.push(c); }
      }
      if (collide && free) {
        const hx = alongZ ? CW / 2 : CL / 2, hz = alongZ ? CL / 2 : CW / 2;
        world.createCollider(RAPIER.ColliderDesc.cuboid(hx, (h * CH) / 2, hz).setTranslation(lx, y + (h * CH) / 2, lz));
      }
    }
  };

  // ---- quayside container terminal (between the grid and the quay) ----
  for (let z = -540; z < 400; z += 112) {
    for (const x0 of [-618, -578, -545]) stacks(x0, z, x0 === -545 ? 6 : 10, 8, 0, true, 4);
  }
  // ---- in-grid container yards ----
  const fenceM: THREE.Matrix4[] = [], postM: THREE.Matrix4[] = [];
  for (const l of lots) {
    if (l.kind !== 'yard') continue;
    const alongZ = R() < 0.5;
    if (alongZ) stacks(l.cx - 20, l.cz - 18, 14, 3, SLAB, true, 3);
    else stacks(l.cx - 18, l.cz - 20, 14, 3, SLAB, false, 3);
    // chain-link perimeter with a gate gap on one side
    const H = 27, gate = Math.floor(R() * 4);
    for (let s = 0; s < 4; s++) {
      const yaw = (s * Math.PI) / 2, nx = Math.round(Math.sin(yaw)), nz = Math.round(Math.cos(yaw));
      const segs = s === gate || clip.hidden?.(l.cx + nx * H, 1, l.cz + nz * H) ? [[-H, -6], [6, H]] : [[-H, H]];
      for (const [a, b] of segs) {
        const mid = (a + b) / 2, len = b - a;
        // side runs along the axis perpendicular to its normal
        const x = l.cx + nx * H + nz * mid, z = l.cz + nz * H - nx * mid;
        fenceM.push(mat4(x, SLAB, z, yaw, len, 2.4, 1));
        world.createCollider(RAPIER.ColliderDesc.cuboid(Math.abs(nz) * len / 2 + 0.05, 1.2, Math.abs(nx) * len / 2 + 0.05).setTranslation(x, SLAB + 1.2, z));
        for (let t = a; t <= b + 0.01; t += 3) postM.push(mat4(l.cx + nx * H + nz * t, SLAB, l.cz + nz * H - nx * t, 0, 0.08, 2.6, 0.08));
      }
    }
  }
  // ---- moored cargo ships ----
  const hullShape = new THREE.Shape();
  const L = 170, B = 26;
  hullShape.moveTo(-B / 2, -L / 2 + 6); hullShape.quadraticCurveTo(-B / 2, -L / 2, -B / 2 + 6, -L / 2); hullShape.lineTo(B / 2 - 6, -L / 2);
  hullShape.quadraticCurveTo(B / 2, -L / 2, B / 2, -L / 2 + 6); hullShape.lineTo(B / 2, L / 2 - 34);
  hullShape.quadraticCurveTo(B / 2, L / 2 - 8, 0, L / 2); hullShape.quadraticCurveTo(-B / 2, L / 2 - 8, -B / 2, L / 2 - 34); hullShape.closePath();
  const hull = new THREE.ExtrudeGeometry(hullShape, { depth: 16, bevelEnabled: false, curveSegments: 10 });
  hull.rotateX(-Math.PI / 2); // extrude along +y; shape +y (bow) maps to -z, stern at +z
  hull.translate(0, SEA - 9, 0);
  // Both hulls + both bridges merge into one vertex-colour mesh on `standing`.
  const shipParts: THREE.BufferGeometry[] = [];
  for (const [sx, sz] of SHIPS) {
    shipParts.push(hullTint(xf(hull.clone(), sx, 0, sz)));
    const deckY = SEA - 9 + 16;
    world.createCollider(RAPIER.ColliderDesc.cuboid(B / 2, 8, L / 2 - 6).setTranslation(sx, deckY - 8, sz));
    const bx = sx, by = deckY, bz = sz + L / 2 - 12; // bridge origin in world
    shipParts.push(
      tint(xf(new THREE.BoxGeometry(B - 2, 14, 12), bx, by + 7, bz), 0xe8e6e0), tint(xf(new THREE.BoxGeometry(B + 4, 2.2, 6), bx, by + 15, bz + 2), 0xe8e6e0),
      tint(xf(new THREE.BoxGeometry(B - 1.8, 1.2, 12.2), bx, by + 12.6, bz), 0x1a2028), tint(xf(new THREE.BoxGeometry(B + 4.2, 1.0, 6.2), bx, by + 15.2, bz + 2), 0x1a2028),
      tint(xf(new THREE.BoxGeometry(4, 8, 4), bx, by + 20, bz - 4), 0x2a3a5a), tint(xf(new THREE.BoxGeometry(4.1, 1.4, 4.1), bx, by + 23.4, bz - 4), 0xc8302a),
    );
    world.createCollider(RAPIER.ColliderDesc.cuboid(B / 2 - 1, 7, 6).setTranslation(sx, deckY + 7, sz + L / 2 - 12));
    beaconM.push(mat4(sx, deckY + 24.4, sz + L / 2 - 16, 0, 0.8)); beaconPh.push(R());
    // container load on deck (no colliders above the hull box: decorative)
    for (let bay = 0; bay < 9; bay++) {
      const z = sz - L / 2 + 36 + bay * (CL + 1.4);
      if (z > sz + L / 2 - 26) break;
      for (let i = 0; i < 9; i++) {
        const h = 2 + Math.floor(R() * 4);
        for (let k = 0; k < h; k++) { cM.push(mat4(sx - 4 * (CW + 0.2) + i * (CW + 0.2), deckY + k * CH, z, 0)); cC.push(col()); }
      }
    }
  }
  const shipsMesh = new THREE.Mesh(mergeGeos(shipParts, true), standing);
  shipsMesh.castShadow = shipsMesh.receiveShadow = true;
  shipsMesh.name = 'cargo-ships';
  group.add(shipsMesh);
  // ---- ship-to-shore gantry cranes on the quay ----
  const steel: THREE.BufferGeometry[] = [];
  const RED = 0xc8402a, WHITE = 0xe8e6e0, DARK = 0x2a2c30;
  for (const lx of [-8, 8]) for (const lz of [-9, 9]) {
    steel.push(tint(xf(new THREE.BoxGeometry(1.6, 38, 1.6), lx, 19, lz), RED));
    steel.push(tint(xf(new THREE.BoxGeometry(3, 1.4, 3.6), lx, 0.7, lz), DARK));
  }
  for (const lz of [-9, 9]) { steel.push(tint(xf(new THREE.BoxGeometry(17.6, 1.6, 1.6), 0, 37, lz), RED)); steel.push(tint(xf(new THREE.BoxGeometry(17.6, 1.0, 1.0), 0, 12, lz), RED)); }
  for (const lx of [-8, 8]) steel.push(tint(xf(new THREE.BoxGeometry(1.4, 1.4, 19.6), lx, 37, 0), RED));
  // boom: landside back-reach to seaward tip (sea = local -x)
  for (const lz of [-3, 3]) steel.push(tint(xf(new THREE.BoxGeometry(92, 2.2, 1.2), -24, 40, lz), RED));
  for (let x = -68; x <= 20; x += 6) steel.push(tint(xf(new THREE.BoxGeometry(0.4, 0.4, 6), x, 41, 0), RED));
  // A-frame apex + stays
  for (const lz of [-3, 3]) {
    steel.push(tint(xf(new THREE.BoxGeometry(1.2, 20, 1.2), 0, 50, lz), RED));
    const stay = (x0: number, y0: number, x1: number, y1: number) => {
      const len = Math.hypot(x1 - x0, y1 - y0), g = new THREE.BoxGeometry(len, 0.35, 0.35);
      g.rotateZ(Math.atan2(y1 - y0, x1 - x0)); g.translate((x0 + x1) / 2, (y0 + y1) / 2, lz);
      steel.push(tint(g, WHITE));
    };
    stay(0, 60, -68, 41); stay(0, 60, -40, 41); stay(0, 60, 20, 41);
  }
  steel.push(tint(xf(new THREE.BoxGeometry(12, 6, 9), 16, 44.2, 0), WHITE)); // machinery house
  steel.push(tint(xf(new THREE.BoxGeometry(5, 3.4, 4.4), -30, 37.8, 0), WHITE)); // trolley cab
  steel.push(tint(xf(new THREE.BoxGeometry(6, 0.8, 2.6), -30, 28, 0), 0xd8b02a)); // spreader
  for (const lz of [-1, 1]) steel.push(tint(xf(new THREE.BoxGeometry(0.08, 9.2, 0.08), -30, 32.6, lz), DARK)); // cables
  const craneGeo = mergeGeos(steel, true);
  const craneM: THREE.Matrix4[] = [];
  const quayX = QUAY_X + 11; // seaward legs 3 m from the edge
  for (const z of CRANES_Z) {
    craneM.push(mat4(quayX, 0, z, 0));
    for (const lx of [-8, 8]) for (const lz of [-9, 9]) world.createCollider(RAPIER.ColliderDesc.cuboid(1.5, 2.5, 1.8).setTranslation(quayX + lx, 2.5, z + lz));
    beaconM.push(mat4(quayX, 60.6, z, 0, 0.8)); beaconPh.push(R());
    beaconM.push(mat4(quayX - 70, 41, z, 0, 0.7)); beaconPh.push(R());
  }
  group.add(instanced(craneGeo, standing, craneM, undefined, 'both', 'gantry-cranes'));
  // crane rails + quay mooring bollards
  const railM: THREE.Matrix4[] = [], bolM: THREE.Matrix4[] = [];
  for (const dx of [3, 19]) railM.push(mat4(QUAY_X + dx, 0.02, (-560 + OUTER) / 2, 0, 0.3, 0.06, OUTER + 560));
  for (let z = -560; z < OUTER - 4; z += 18) bolM.push(mat4(QUAY_X + 1.2, 0, z, 0));
  // Rails, bollards and every container bake into single vertex-colour meshes on `standing` (no per-stack draws).
  const railGeo = tint(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), 0x5a5c60);
  const railParts: THREE.BufferGeometry[] = [];
  for (const m of railM) railParts.push(railGeo.clone().applyMatrix4(m));
  const rails = new THREE.Mesh(mergeGeos(railParts, true), standing);
  rails.receiveShadow = true; rails.name = 'crane-rails'; group.add(rails);
  const bol = mergeGeos([tint(xf(new THREE.CylinderGeometry(0.28, 0.32, 0.7, 10), 0, 0.35, 0), 0x1a1a1c), tint(xf(new THREE.CylinderGeometry(0.42, 0.42, 0.12, 10), 0, 0.74, 0), 0x1a1a1c)], true);
  const bolParts: THREE.BufferGeometry[] = [];
  for (const m of bolM) bolParts.push(bol.clone().applyMatrix4(m));
  const bollards = new THREE.Mesh(mergeGeos(bolParts, true), standing);
  bollards.name = 'mooring-bollards'; group.add(bollards);
  // containers always sit on the ground or on another box: drop the bottom face (-y group: indices 18-23), 10 tris not 12
  const cg = new THREE.BoxGeometry(CW, CH, CL).translate(0, CH / 2, 0);
  if (lodBuild()) { const ci = Array.from(cg.index!.array as ArrayLike<number>); cg.setIndex(ci.slice(0, 18).concat(ci.slice(24))); cg.clearGroups(); }
  const cgN = cg.index ? cg.toNonIndexed() : cg;
  const boxParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < cM.length; i++) {
    const g = tint(cgN.clone().applyMatrix4(cM[i]), cC[i].getHex());
    // roofs read lighter than sides, so a stack still reads on approach
    const nor = g.attributes.normal, colA = g.attributes.color;
    for (let v = 0; v < nor.count; v++) { const f = nor.getY(v) > 0.5 ? 1.15 : nor.getY(v) < -0.5 ? 0.7 : 1; colA.setXYZ(v, colA.getX(v) * f, colA.getY(v) * f, colA.getZ(v) * f); }
    boxParts.push(g);
  }
  const boxes = new THREE.Mesh(mergeGeos(boxParts, true), standing);
  boxes.castShadow = boxes.receiveShadow = true; boxes.name = 'containers'; group.add(boxes);
  if (fenceM.length) {
    const fg = new THREE.PlaneGeometry(1, 1); fg.translate(0, 0.5, 0);
    const tex = chainTex();
    const fm = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.5, metalness: 0.6 });
    fm.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = uv * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz)) / 0.5;'); };
    fm.customProgramCacheKey = () => 'chainlink-v1';
    addChunked(group, 'chainlink', fg, fm, fenceM, undefined, 'none');
    const postParts: THREE.BufferGeometry[] = [];
    for (const m of postM) postParts.push(postGeo.clone().applyMatrix4(m));
    const posts = new THREE.Mesh(mergeGeos(postParts, true), standing);
    posts.name = 'chainlink-posts'; group.add(posts);
  }
  addBeacons(group, 'dock-aviation-lights', beaconM, beaconPh);
  landmarks.push({ name: 'Havoc Bay Container Terminal', position: new THREE.Vector3(-590, 0, 0) });
  landmarks.push({ name: 'Gantry Row', position: new THREE.Vector3(QUAY_X + 11, 0, CRANES_Z[2]) });
}
