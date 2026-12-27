/**
 * Farmsteads (Larkin Farm, Ochre Hill Farm) on their flattened PADS: board-and-batten barn / house / shed (Kit 'boards'
 * bucket, procedural siding + paint wear) with white trim, corrugated roofs (Kit 'tin'), barn X-braced doors, hayloft
 * door, ridge cupola, silo, feed troughs, water tank, hay bales and a post-and-rail fence, plus one draped yard-ground
 * mesh for both farms (packed dirt, driveway tyre tracks, puddles that wet in rain). At rest each yard shows one farm
 * sign and one 2.5 m ring at the open gate; no static tractor, trailer or box livestock - carts and animals belong to
 * a live run (FarmAnimals / FarmPbr), not to the resting yard. Own RNG; colliders are cuboids / cylinders.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from './Layout';
import { sampleH } from './Heightfield';
import { FARMSTEADS } from './RuralLayout';
import { hook, baseHook, tint, type Hook } from './Materials';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const TRIM = 0xf0ece2, TIN = 0x8a9094, RUST_RED = 0x8e2e24;
type PFn = (a: number, b: number) => [number, number];
type HFn = (a: number, b: number) => number;

export function farmsteads(c: RuralCtx, k: Kit) {
  const R = rng(0xfa27);
  const ground: THREE.BufferGeometry[] = [];
  for (const f of FARMSTEADS) {
    const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
    const P: PFn = (a, b) => [f.x + a * cs + b * sn, f.z - a * sn + b * cs];
    const H: HFn = (a, b) => { const [x, z] = P(a, b); return sampleH(x, z); };
    const box = (bucket: Parameters<Kit['box']>[0], a: number, y: number, b: number, w: number, h: number, d: number, color: number, solid = false) => {
      const [x, z] = P(a, b); k.box(bucket, x, y, z, w, h, d, color, f.yaw, solid);
    };
    // ---- buildings
    const house = farmBuilding(k, P, H, -10, 7, 11, 8, 5, 0xe8e2d2, 3, 0x4a4e52, f.yaw);
    k.windows(...P(-10, 7), 11, 8, house, 1, f.yaw, R);
    box('wall', -10, house, 11.6, 6, 0.2, 2.4, 0x8a7a64);                                           // porch
    for (const o of [-2.8, 2.8]) box('wall', -10 + o, house, 12.6, 0.18, 2.6, 0.18, TRIM);
    box('tin', -10, house + 2.6, 11.8, 6.4, 0.12, 2.8, TIN);
    box('boards', -10, house, 11.06, 1.1, 2.1, 0.06, 0x5a3a28);                                     // front door
    const barn = farmBuilding(k, P, H, 8, -4, 16, 12, 6.5, RUST_RED, 4.5, TIN, f.yaw);
    const larkin = f.name === 'Larkin Farm';
    // barn front (+b face at b = 2): double doors with white frames + X braces, hayloft door, lamp
    if (larkin) buildSwingDoors(c, P, barn, f.yaw); // doors swing on uTime; Ochre keeps the static pair below
    else for (const s of [-1, 1]) {
      const da = 8 + s * 1.3;
      box('boards', da, barn, 2.04, 2.5, 4.4, 0.08, 0x7a2a22);
      for (const [w, h, ya, aa] of [[2.5, 0.16, 0, 0], [2.5, 0.16, 4.24, 0], [0.16, 4.4, 0, -1.17], [0.16, 4.4, 0, 1.17]] as const) box('wall', da + aa, barn + ya, 2.1, w, h, 0.05, TRIM);
      for (const r of [1, -1]) { const [x, z] = P(da, 2.1); k.put('wall', new THREE.BoxGeometry(0.14, 4.7, 0.05), TRIM, new THREE.Matrix4().makeRotationY(f.yaw).multiply(new THREE.Matrix4().makeRotationZ(r * 0.5)).setPosition(x, barn + 2.2, z)); }
    }
    if (larkin) box('wall', 8, barn + 4.62, 2.12, 6.4, 0.3, 0.2, TRIM, false); // header beam over the swinging doors
    box('boards', 8, barn + 4.75, 2.04, 1.8, 1.5, 0.08, 0x7a2a22);
    for (const [w, h, ya, aa] of [[2.0, 0.14, 4.65, 0], [2.0, 0.14, 6.25, 0], [0.14, 1.7, 4.65, -0.95], [0.14, 1.7, 4.65, 0.95]] as const) box('wall', 8 + aa, barn + ya, 2.1, w, h, 0.05, TRIM);
    const [lx, lz] = P(8, 2.3); k.box('warm', lx, barn + 4.45, lz, 0.5, 0.16, 0.26, 0xffffff, f.yaw, false);
    c.spills.push({ x: lx, y: sampleH(lx, lz), z: lz, r: 11, c: 0xffb060, k: 0.18 });
    // ridge cupola (vent) with louvres + pyramid cap
    box('boards', 8, barn + 9.5, -4, 1.6, 1.4, 1.6, TRIM);
    for (let i = 0; i < 4; i++) box('wall', 8, barn + 9.75 + i * 0.25, -3.18, 1.3, 0.06, 0.04, 0x5a5e62);
    const [ux, uz] = P(8, -4); k.put('tin', new THREE.ConeGeometry(1.4, 0.9, 4).rotateY(Math.PI / 4), TIN, new THREE.Matrix4().makeRotationY(f.yaw).setPosition(ux, barn + 11.35, uz));
    // silo with hoop bands
    const [sx, sz] = P(19, -9), sy = sampleH(sx, sz);
    k.cyl('metal', sx, sy - 0.4, sz, 2.6, 13, 0xb8bcc0, 14, true);
    for (let i = 1; i < 6; i++) k.cyl('metal', sx, sy - 0.4 + i * 2.2, sz, 2.66, 0.12, 0x8a9096, 14);
    k.put('metal', new THREE.SphereGeometry(2.6, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0x9aa0a6, new THREE.Matrix4().makeTranslation(sx, sy + 12.6, sz));
    farmBuilding(k, P, H, -12, -10, 8, 6, 3.4, 0x6a6e62, 1.4, TIN, f.yaw);                           // shed
    // ---- yard props (field kit only: bales, troughs, water tank, fence, gate sign + ring)
    for (let i = 0; i < 6; i++) { // round bales by the barn
      const [ax, az] = P(-1 + (i % 3) * 1.7, -12.5 - Math.floor(i / 3) * 1.8), ay = sampleH(ax, az);
      k.put('wall', new THREE.CylinderGeometry(0.8, 0.8, 1.3, 12).rotateZ(Math.PI / 2), 0xc8a85a, new THREE.Matrix4().makeRotationY(f.yaw + (R() - 0.5) * 0.4).setPosition(ax, ay + 0.78, az));
    }
    { const [qx, qz] = P(0.7, -13.4); k.solid(qx, sampleH(qx, qz) + 0.78, qz, 1.75, 0.8, 2.5); } // yaw -90 deg: local a = world z
    for (const ta of [6.5, 11]) { const ty = H(ta, -16.4); box('metal', ta, ty, -16.4, 4, 0.55, 0.8, 0x7a8086, true); box('wall', ta, ty + 0.5, -16.4, 3.8, 0.04, 0.6, 0x8aa060); }
    { // water tank on a timber stand
      const [wx, wz] = P(-19, 4), wy = sampleH(wx, wz);
      for (const [a, b] of [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]]) box('boards', -19 + a, wy, 4 + b, 0.18, 2.2, 0.18, 0x6a5440);
      k.cyl('tin', wx, wy + 2.2, wz, 1.25, 1.8, 0x9aa0a4, 14, false);
      k.put('tin', new THREE.ConeGeometry(1.35, 0.5, 14), 0x8a9094, new THREE.Matrix4().makeTranslation(wx, wy + 4.25, wz));
      k.solid(wx, wy + 2, wz, 1.25, 2, 1.25);
    }
    // post-and-rail yard fence on three sides (open toward the road), one thin collider per side
    for (const [a0, b0, a1, b1] of [[-24, -18, 24, -18], [-24, -18, -24, 16], [24, -18, 24, 16]]) {
      const len = Math.hypot(a1 - a0, b1 - b0), nPost = Math.ceil(len / 3);
      for (let i = 0; i <= nPost; i++) { const t = i / nPost, [qx, qz] = P(a0 + (a1 - a0) * t, b0 + (b1 - b0) * t); k.box('wall', qx, sampleH(qx, qz) - 0.2, qz, 0.14, 1.4, 0.14, 0x6a5440, 0, false); }
      const [mx, mz] = P((a0 + a1) / 2, (b0 + b1) / 2), my = sampleH(mx, mz), [ux2, uz2] = P(a1, b1), [vx, vz] = P(a0, b0), along = Math.atan2(-(uz2 - vz), ux2 - vx);
      for (const y of [0.55, 1.0]) k.box('wall', mx, my + y, mz, len, 0.1, 0.06, 0x8a7458, along, false);
      k.solid(mx, my + 0.6, mz, Math.abs(ux2 - vx) / 2 + 0.07, 0.6, Math.abs(uz2 - vz) / 2 + 0.07);
    }
    const mbx = f.road[0] + 14, mbz = f.road[1] - 8; // mailbox at the road
    k.box('metal', mbx, sampleH(mbx, mbz), mbz, 0.08, 1.1, 0.08, 0x3a3a3a, 0, false);
    k.box('metal', mbx, sampleH(mbx, mbz) + 1.1, mbz, 0.5, 0.3, 0.25, 0x3a5a8a, f.yaw, false);
    // one sign + one 2.5 m ring at the open gate (local b = 17.5, past the fence line at b = 16)
    { const [rx, rz] = P(0, 17.5); inst.add('ring', { x: rx, y: sampleH(rx, rz) + 0.05, z: rz, scale: 2.5, color: 0xffc93a, owner: c.group }); }
    { const [sx, sz] = P(0, 18.8); props.add(c.group, 'sign', { x: sx, y: sampleH(sx, sz), z: sz, rotY: f.yaw, text: f.name.toUpperCase(), color: 0xffc93a }); }
    // shared yard front: loading stall, yard desk, barrels and gate cones, all inside the fence (b <= 16), off the driveway
    { const [sx, sz] = P(-5, 13.5); props.add(c.group, 'stall', { x: sx, y: sampleH(sx, sz), z: sz, rotY: f.yaw, text: 'HAY LOADS', color: 0xffc93a }); }
    { const [dx, dz] = P(13.5, 5); props.add(c.group, 'desk', { x: dx, y: sampleH(dx, dz), z: dz, rotY: f.yaw, text: 'YARD' }); }
    { const [bx, bz] = P(15, 7); props.add(c.group, 'barrels', { x: bx, y: sampleH(bx, bz), z: bz, rotY: f.yaw }); }
    { const [kx, kz] = P(-3, 15.5); props.add(c.group, 'cones', { x: kx, y: sampleH(kx, kz), z: kz, rotY: f.yaw }); }
    if (larkin) startSwingYard(P, f.yaw);
    ground.push(yardGround(f, P));
    c.pois.push({ name: f.name, x: f.x, z: f.z, kind: 'farm' });
  }
  addYardMesh(c, ground);
}

/** Board-and-batten building: foundation (Kit wall), sided walls (boards), white corner boards + fascia, tin gable roof. */
function farmBuilding(k: Kit, P: PFn, H: HFn, a: number, b: number, w: number, d: number, h: number, color: number, roof: number, roofColor: number, yaw: number): number {
  const [x, z] = P(a, b);
  let lo = Infinity, hi = -Infinity;
  for (const [da, db] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) { const y = H(a + da, b + db); lo = Math.min(lo, y); hi = Math.max(hi, y); }
  const fl = hi + 0.2;
  k.box('wall', x, lo - 0.5, z, w + 0.3, fl - lo + 0.5, d + 0.3, 0x7a7670, yaw);
  k.box('boards', x, fl, z, w, h, d, color, yaw);
  for (const [ca, cb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const [qx, qz] = P(a + ca * (w / 2 + 0.03), b + cb * (d / 2 + 0.03)); k.box('wall', qx, fl, qz, 0.22, h, 0.22, TRIM, yaw, false); }
  for (const s of [-1, 1]) { const [qx, qz] = P(a, b + s * (d / 2 + 0.05)); k.box('wall', qx, fl + h - 0.25, qz, w + 0.3, 0.25, 0.08, TRIM, yaw, false); }
  const g = new THREE.CylinderGeometry(1, 1, 1, 3, 1); g.rotateZ(Math.PI / 2); g.rotateX(-Math.PI / 2);
  k.put('tin', g, roofColor, new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeScale(w + 0.9, roof / 1.5, (d + 1.0) / 1.732)).setPosition(x, fl + h + roof / 3, z));
  return fl;
}

/** Draped yard ground for one farm: grid sampled from the terrain every 2 m (local a, b in uv; road distance per vertex). */
function yardGround(f: (typeof FARMSTEADS)[number], P: PFn): THREE.BufferGeometry {
  const roadB = Math.hypot(f.x - f.road[0], f.z - f.road[1]) - 8, A0 = -26, A1 = 26, B0 = -20, B1 = roadB;
  const na = Math.ceil((A1 - A0) / 2), nb = Math.ceil((B1 - B0) / 2), pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let j = 0; j <= nb; j++) for (let i = 0; i <= na; i++) {
    const a = A0 + ((A1 - A0) * i) / na, b = B0 + ((B1 - B0) * j) / nb, [x, z] = P(a, b);
    pos.push(x, sampleH(x, z) + 0.06, z); uv.push(a, b);
  }
  for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) { const q = j * (na + 1) + i; idx.push(q, q + na + 1, q + 1, q + 1, q + na + 1, q + na + 2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aYard', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  if ((g.getAttribute('normal') as THREE.BufferAttribute).getY(0) < 0) { // make the faces point up
    for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
    g.setIndex(idx); g.computeVertexNormals();
  }
  g.setAttribute('aRoad', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3).fill(roadB), 1));
  return g;
}

/** Swing phase shared by the door shader and the yard tick: 0 shut, 1 fully open, 4 s period. */
function swingOpen(t: number): number { return Math.sin((t * 0.25 % 1) * Math.PI); }
const swinging = (t: number) => swingOpen(t) > 0.55;

/** One unique emissive material for the swinging doors and the gate lamps: the glow pulses with the swing. */
const swingHook: Hook = (s) => {
  s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aSwing;')
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      float hbAng = sin(fract(uTime * 0.25) * 3.14159) * 1.15 * aSwing;
      transformed.xz = mat2(cos(hbAng), sin(hbAng), -sin(hbAng), cos(hbAng)) * transformed.xz;`);
};
const swingPulse: Hook = (s) => {
  s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
    totalEmissiveRadiance += vec3(1.0, 0.55, 0.22) * sin(fract(uTime * 0.25) * 3.14159) * 0.35;`);
};

/** Hinge-space door leaf: panel + white frame + X braces, extending along `ext` (+1/-1) from the hinge edge. */
function doorLeaf(ext: 1 | -1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, color: number) => {
    const t = tint(g, color), n = t.attributes.position.count;
    t.setAttribute('aSwing', new THREE.Float32BufferAttribute(new Float32Array(n).fill(-ext), 1));
    parts.push(t);
  };
  add(new THREE.BoxGeometry(2.5, 4.4, 0.08).translate(ext * 1.25, 2.2, 0), 0x7a2a22);
  add(new THREE.BoxGeometry(2.5, 0.16, 0.06).translate(ext * 1.25, 0.08, 0.06), TRIM);
  add(new THREE.BoxGeometry(2.5, 0.16, 0.06).translate(ext * 1.25, 4.32, 0.06), TRIM);
  add(new THREE.BoxGeometry(0.16, 4.4, 0.06).translate(ext * 0.08, 2.2, 0.06), TRIM);
  add(new THREE.BoxGeometry(0.16, 4.4, 0.06).translate(ext * 2.42, 2.2, 0.06), TRIM);
  for (const r of [1, -1]) { const d = new THREE.BoxGeometry(0.14, 5.06, 0.05); d.rotateZ(r * 1.054); d.translate(ext * 1.25, 2.2, 0.06); add(d, TRIM); }
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged ?? new THREE.BoxGeometry(2.5, 4.4, 0.08).translate(ext * 1.25, 2.2, 0);
}

/** Larkin barn doors (swing in the shader, no per-frame work) + gate lamp posts whose heads share the door material. */
function buildSwingDoors(c: RuralCtx, P: PFn, barn: number, yaw: number) {
  const group = new THREE.Group(); group.name = 'larkin-swing-yard'; c.group.add(group);
  const mat = hook(mats.unique({ vertexColors: true, roughness: 0.9, emissive: 0xff9a4d, emissiveIntensity: 0.25 }), 'larkin-door-v1', baseHook, swingHook, swingPulse);
  for (const [hinge, ext] of [[6.75, 1], [9.75, -1]] as const) {
    const [x, z] = P(hinge, 2.12);
    const leaf = new THREE.Mesh(doorLeaf(ext), mat);
    leaf.position.set(x, barn, z); leaf.rotation.y = yaw; leaf.castShadow = false; leaf.receiveShadow = true;
    leaf.name = 'larkin-barn-door'; group.add(leaf);
  }
  for (const a of [-2.2, 2.2]) {
    const [px, pz] = P(a, 17.2), py = sampleH(px, pz);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 3.4, 0.16), mats.std({ color: 0x3a3f45, roughness: 0.6, metalness: 0.5 }));
    post.position.set(px, py + 1.7, pz); post.castShadow = false; group.add(post);
    const head = new THREE.Mesh(tint(new THREE.BoxGeometry(0.42, 0.24, 0.3), 0xffd9a0), mat);
    head.position.set(px, py + 3.5, pz); head.rotation.y = yaw; head.castShadow = false; group.add(head);
  }
}

let swingYardStarted = false;
/** The Swing Load: yard work only pays while the door swings. Static build, so the tick polls for the game like Carpark. */
function startSwingYard(P: PFn, yaw: number) {
  if (swingYardStarted) return; swingYardStarted = true;
  const [gateX, gateZ] = P(0, 17.5), [loadX, loadZ] = P(8, 5), [carX, carZ] = P(4.5, 13);
  let parked = false, active = false, loads = 0, left = 0, cool = 0, prevMs = 0, lastHud = '', hudEl: HTMLDivElement | null = null;
  const setHud = (g: any, s: string) => {
    if (s === lastHud) return; lastHud = s;
    if (!hudEl && g?.hud?.region) { hudEl = document.createElement('div'); hudEl.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center'; g.hud.region('bc').appendChild(hudEl); }
    if (hudEl) { hudEl.textContent = s; hudEl.style.display = s ? '' : 'none'; }
  };
  const endShift = (g: any, done: boolean, why: string) => {
    if (!active) return; active = false; setHud(g, '');
    if (done) { g.bus.emit('cash', { amount: PAY.job, reason: 'larkin swing loads' }); g.bus.emit('mission', { kind: 'pass', id: 'larkin-swing-yard' }); g.hud.toast('YARD BANKED', `6 swing loads - +${PAY.job} dollars`); }
    else { g.bus.emit('mission', { kind: 'fail', id: 'larkin-swing-yard' }); g.hud.toast('SHIFT LOST', why); }
  };
  const startShift = (g: any) => {
    if (active || !charge(g, PAY.petty, 'swing load shift')) { if (!active) g.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    active = true; loads = 0; left = 120; cool = 0;
    g.bus.emit('mission', { kind: 'start', id: 'larkin-swing-yard', text: 'Load 6 carts while the barn door swings' });
    g.hud.toast('SWING LOAD SHIFT', 'Load only while the door swings - 6 loads');
  };
  const load = (g: any) => {
    if (!active || cool > 0) return; cool = 1.2;
    if (!swinging(globalUniforms.uTime.value)) { left -= 10; g.hud.toast('SHUT DOOR', '-10 seconds - load on the swing'); return; }
    loads++; cool = 1.2;
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
    if (loads >= 6) endShift(g, true, '');
    else g.hud.toast(`LOAD ${loads}/6`, 'On the swing');
  };
  const tick = () => {
    requestAnimationFrame(tick);
    const g: any = (window as any).game, now = performance.now();
    const dt = prevMs ? Math.min(0.1, (now - prevMs) / 1000) : 0; prevMs = now;
    const cam = g?.gfx?.camera?.position;
    if (!g?.player || !cam || (cam.x - gateX) ** 2 + (cam.z - gateZ) ** 2 > 600 * 600) return;
    if (!parked && 'truck-flat' in VEHICLE_SPECS) {
      parked = true;
      const v = g.spawnVehicle('truck-flat', new THREE.Vector3(carX, sampleH(carX, carZ) + 0.9, carZ), yaw, 0x8e2e24);
      v.input.handbrake = true;
    }
    const p = g.player.position;
    if (active) {
      left -= dt; cool -= dt;
      if (left <= 0) { endShift(g, false, 'Out of time'); return; }
      setHud(g, `SWING LOADS ${loads}/6 - ${Math.ceil(left)}s`);
      if (!g.dead && !g.player.vehicle && (p.x - loadX) ** 2 + (p.z - loadZ) ** 2 < 25) {
        g.interact?.offer({ id: 'larkin-swing-load', x: loadX, y: 1, z: loadZ, r: 4, priority: 4, label: swinging(globalUniforms.uTime.value) ? 'Load cart - door swinging' : 'Load cart - door shut, -10s', act: () => load(g) });
      }
    } else {
      setHud(g, '');
      if (!g.dead && !g.player.vehicle && (p.x - gateX) ** 2 + (p.z - gateZ) ** 2 < 36) {
        g.interact?.offer({ id: 'larkin-swing-shift', x: gateX, y: 1, z: gateZ, r: 4, priority: 3, label: `Swing Load shift - ${PAY.petty} dollars, 6 loads`, act: () => startShift(g) });
      }
    }
  };
  requestAnimationFrame(tick);
}

function addYardMesh(c: RuralCtx, geos: THREE.BufferGeometry[]) {
  if (!geos.length) return;
  const pos: number[] = [], uv: number[] = [], nor: number[] = [], rd: number[] = [], idx: number[] = [];
  for (const g of geos) {
    const base = pos.length / 3;
    pos.push(...(g.getAttribute('position').array as Float32Array)); uv.push(...(g.getAttribute('aYard').array as Float32Array));
    nor.push(...(g.getAttribute('normal').array as Float32Array)); rd.push(...(g.getAttribute('aRoad').array as Float32Array));
    for (const i of g.getIndex()!.array) idx.push(base + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aYard', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('aRoad', new THREE.Float32BufferAttribute(rd, 1));
  g.setIndex(idx); g.computeBoundingSphere();
  const mat = hook(new THREE.MeshStandardMaterial({ color: 0x6a5238, roughness: 0.95, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 'farm-yard-v1', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aRoad; attribute vec2 aYard; varying vec2 vYard; varying float vRoad;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvYard = aYard; vRoad = aRoad;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vYard; varying float vRoad;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 yq = vYard; float yn = hbN2(yq * 0.35), yn2 = hbN2(yq * 2.3);
        float yard = 1.0 - smoothstep(-2.0, 1.5, max(abs(yq.x) - 22.0, max(-yq.y - 17.0, yq.y - 16.0)) + (yn - 0.5) * 4.0);
        float drive = (1.0 - smoothstep(1.6, 2.8, abs(yq.x) + (yn2 - 0.5) * 0.6)) * step(10.0, yq.y) * (1.0 - smoothstep(vRoad - 2.0, vRoad + 1.0, yq.y));
        float ytr = (1.0 - smoothstep(0.12, 0.2, abs(abs(yq.x) - 0.85))) * step(-6.0, yq.y);
        float ytread = 0.75 + 0.25 * step(0.5, fract(yq.y * 3.3));
        float hbPud = smoothstep(0.66, 0.8, hbN2(yq * 0.55 + 4.0)) * max(yard, drive) * (0.35 + 0.65 * uWet);
        diffuseColor.rgb *= (0.8 + 0.35 * yn2) * (1.0 - 0.35 * ytr * (1.0 - 0.3 * ytread));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.06, 0.06, 0.055), hbPud * 0.8);
        diffuseColor.a = clamp(max(yard, drive) * (0.75 + 0.25 * yn), 0.0, 1.0) * 0.92;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.05, hbPud);');
  });
  const m = new THREE.Mesh(g, mat);
  m.name = 'farm-yard-ground'; m.userData.landmark = true; m.receiveShadow = true; m.renderOrder = 1;
  c.group.add(m);
}
