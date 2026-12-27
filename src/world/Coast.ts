import { mats } from '../render/Mats';
import { buildBeachLife, beachKeepClear, LIFEGUARD_X, setBeachTowels, towelMat } from './BeachLife';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { OUTER, BEACH_Z, SEA, PIER, MARINA, QUAY_X, rng, shoreZ, terrainHeight, type Rng } from './Layout';
import type { TreeSpot } from './Props';
import type { Landmark } from './Parks';
import type { PropBatch } from './PropKit';
import { hook, baseHook, weatherHook, instanced, addChunked, mat4, mergeGeos, tint, xf, lodBuild } from './Materials';

export interface Ramp { name: string; position: THREE.Vector3; yaw: number; length: number; height: number; }

export const PIER_Y = 2.0; // deck top
const WHEEL = { r: 19, n: 24 };

/** Wood plank material (world-space planks along x). */
export function woodMat(): THREE.MeshStandardMaterial {
  return hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 }), 'wood-v2', baseHook, weatherHook({ amt: 0.2, streak: 0.12 }), (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { float pl = fract(vHbW.x / 0.3); float id = floor(vHbW.x / 0.3);
        float v = 0.75 + 0.3 * hbH1(vec2(id, floor(vHbW.z / 3.0 + hbH1(vec2(id, 2.0)))));
        vec3 w = vec3(0.5, 0.37, 0.26) * v * (1.0 - 0.5 * smoothstep(0.9, 1.0, pl)) * (0.85 + 0.2 * hbN2(vHbW.xz * vec2(0.5, 6.0)));
        diffuseColor.rgb = mix(w, w * 0.7, step(abs(vHbN.y), 0.5)); }`);
  });
}

export function glowMat(r: number, g: number, b: number, k: number): THREE.MeshStandardMaterial {
  return hook(new THREE.MeshStandardMaterial({ color: 0x404040, roughness: 0.4 }), `glow-${r}-${g}-${b}-${k}`, baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(${r.toFixed(2)}, ${g.toFixed(2)}, ${b.toFixed(2)}) * (0.12 + ${k.toFixed(2)} * uNight);`);
  });
}

let _rampMat: THREE.MeshStandardMaterial | null = null;
/** Yellow/black chevron stunt-ramp material. */
export function rampMat(): THREE.MeshStandardMaterial {
  if (_rampMat) return _rampMat;
  _rampMat = hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.3 }), 'ramp-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { float k = step(0.5, fract((vHbW.x + vHbW.z + vHbW.y * 0.6) * 0.5));
        diffuseColor.rgb = mix(vec3(0.95, 0.75, 0.05), vec3(0.08), k * step(0.5, vHbN.y)) * (0.85 + 0.15 * hbN2(vHbW.xz * 3.0)); }`);
  });
  return _rampMat;
}

/** Wedge ramp rising from (x, y, z) along yaw over `len` to height h. Adds mesh + rotated cuboid collider. */
export function addRamp(group: THREE.Group, world: RAPIER.World, ramps: Ramp[], name: string, x: number, y: number, z: number, yaw: number, len: number, width: number, h: number) {
  const ang = Math.atan2(h, len), sl = Math.hypot(h, len);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, 0.3, sl), rampMat());
  const c = new THREE.Vector3(x + Math.sin(yaw) * len / 2, y + h / 2 - 0.12, z + Math.cos(yaw) * len / 2);
  mesh.position.copy(c);
  mesh.rotation.set(-ang, yaw, 0, 'YXZ');
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.name = 'ramp:' + name;
  group.add(mesh);
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-ang, yaw, 0, 'YXZ'));
  world.createCollider(RAPIER.ColliderDesc.cuboid(width / 2, 0.15, sl / 2).setTranslation(c.x, c.y, c.z).setRotation(q).setFriction(1.2));
  // side skirts so it reads as a solid wedge
  for (const s of [-1, 1]) {
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, len, 0, h, len], 3));
    tri.computeVertexNormals();
    const sk = new THREE.Mesh(tri, mats.std({ color: 0x2a2c30, side: THREE.DoubleSide, roughness: 0.7 }));
    sk.position.set(x + Math.cos(yaw) * s * width / 2, y - 0.1, z - Math.sin(yaw) * s * width / 2);
    sk.rotation.y = yaw;
    group.add(sk);
  }
  ramps.push({ name, position: new THREE.Vector3(x, y, z), yaw, length: len, height: h });
}

export class Coast {
  private wheel = new THREE.Group();
  private gondolas: THREE.InstancedMesh | null = null;
  private beam: THREE.Group | null = null;
  private beamMat: THREE.ShaderMaterial | null = null;
  private m = new THREE.Matrix4();
  private wheelCentre = new THREE.Vector3(PIER.x, PIER_Y + WHEEL.r + 6.5, PIER.z1 - 34);

  constructor(private group: THREE.Group, private world: RAPIER.World, private R: Rng, trees: TreeSpot[], lamps: THREE.Vector3[], landmarks: Landmark[], private boats: PropBatch[], private ramps: Ramp[]) {
    this.beach(trees);
    this.pier(lamps);
    this.ferrisWheel();
    try { buildBeachLife(this.group, this.world, lamps); } catch (e) { console.warn('[Coast] beach life failed', e); }
    this.marina();
    this.lighthouse();
    landmarks.push({ name: 'Sunset Pier', position: new THREE.Vector3(PIER.x, PIER_Y, PIER.z0 + 60) });
    landmarks.push({ name: 'Bay Wheel', position: this.wheelCentre.clone().setY(PIER_Y) });
    landmarks.push({ name: 'Sunset Beach', position: new THREE.Vector3(-150, 0.2, 545) });
    landmarks.push({ name: 'Harbor Marina', position: new THREE.Vector3((MARINA.x0 + MARINA.x1) / 2, 0, MARINA.z0 + 40) });
    landmarks.push({ name: 'Point Vigil Lighthouse', position: new THREE.Vector3(QUAY_X - 18, 0, 790) });
  }

  private beach(trees: TreeSpot[]) {
    const R = this.R;
    for (let x = -490; x < 860; x += 13 + R() * 4) {
      if (Math.abs(x - PIER.x) < 14 || Math.abs(x + 410) < 16) continue; // pier, Fortuna Bridge ramp
      trees.push({ x, z: BEACH_Z + 1.8 + R() * 1.5, y: terrainHeight(x, BEACH_Z + 2), kind: 'palm', scale: 1.1 + R() * 0.4 });
    }
    for (let i = 0; i < 40; i++) {
      const x = -480 + R() * 1320, z = BEACH_Z + 8 + R() * 30;
      if (Math.abs(x - PIER.x) < 16 || Math.abs(x + 410) < 18) continue;
      const scale = 0.9 + R() * 0.6; if (Math.abs(x - 382) < 21 && Math.abs(z - 532) < 14) continue; // basketball courts
      trees.push({ x, z, y: terrainHeight(x, z), kind: 'palm', scale });
    }
    const umbM: THREE.Matrix4[] = [], umbC: THREE.Color[] = [], towM: THREE.Matrix4[] = [], towC: THREE.Color[] = [];
    const towXZ: number[] = [], umbXZ: number[] = [];
    const place = (x: number, z: number, umbrella: boolean, col = 0, side = 1) => {
      if (beachKeepClear(x, z)) return;
      const y = terrainHeight(x, z);
      if (umbrella) { umbM.push(mat4(x, y, z, R2() * 6, 1.45, 1.12, 1.45, (R2() - 0.5) * 0.12, (R2() - 0.5) * 0.12)); umbC.push(new THREE.Color(col)); umbXZ.push(x, z); }
      // towel lies ON the sand: height + pitch/roll from the local slope; the BeachPbr sand sheet (x -164..369) lies 6 cm over the ground
      const tx = x + 1.25 * side, tz = z + 0.5, ty = (R2() - 0.5) * 0.16, lift = tx > -166 && tx < 371 ? 0.08 : 0.012;
      const fx = Math.sin(ty), fz = Math.cos(ty), rx = fz, rz = -fx;
      const hF = terrainHeight(tx + fx * 0.9, tz + fz * 0.9), hB = terrainHeight(tx - fx * 0.9, tz - fz * 0.9);
      const hR = terrainHeight(tx + rx * 0.45, tz + rz * 0.45), hL = terrainHeight(tx - rx * 0.45, tz - rz * 0.45);
      towM.push(mat4(tx, (hF + hB + hR + hL) / 4 + lift, tz, ty, 1, 1, 1, -Math.atan2(hF - hB, 1.8), Math.atan2(hR - hL, 0.9)));
      towC.push(new THREE.Color(col).lerp(new THREE.Color(0xffffff), 0.25));
      towXZ.push(tx, tz, ty, umbrella ? 1 : 0);
    };
    const R2 = rng(0x5a4d);
    for (let i = 0; i < 160; i++) {
      const x = -470 + R() * 1300;
      const z = BEACH_Z + 12 + R() * (shoreZ(x) - BEACH_Z - 22);
      if (Math.abs(x - PIER.x) < 14 || Math.abs(x + 410) < 16) continue;
      for (let k = R() < 0.6 ? 7 : 3; k > 0; k--) R(); // nothing is set here any more, but keep the shared random row where it was: pier and marina use it next
    }
    // beach clubs: straight rows of large umbrellas with two towels each, one colour and cream per club (free places: docs/BEACH_PLAN.txt)
    const clubs: [number, number, number, number, number][] = [
      [-98, -58, 534, 560, 0x2f7fb8], [-46, -22, 534, 552, 0xd8503c], [-10, 24, 534, 552, 0xe0a83a], [188, 234, 534, 552, 0x2f8f86], [402, 440, 534, 562, 0xd8503c],
      [-452, -432, 534, 552, 0xe0a83a], [-380, -340, 534, 552, 0x2f7fb8], [-300, -262, 534, 552, 0x2f8f86], [-190, -150, 534, 552, 0xd8503c], [480, 520, 534, 552, 0x2f7fb8], [570, 610, 534, 552, 0xe0a83a], [660, 700, 534, 552, 0x2f8f86], [752, 792, 534, 552, 0xd8503c]];
    for (const [x0, x1, z0, z1, tone] of clubs) for (let z = z0, row = 0; z <= z1; z += 8.5, row++) for (let x = x0; x <= x1; x += 7.6) {
      if (z > shoreZ(x) - 8 || Math.abs(x - PIER.x) < 14 || Math.abs(x + 410) < 16) continue;
      const col = row % 2 ? 0xf3ead6 : tone; place(x, z, true, col, 1); place(x, z, false, col, -1);
    }
    setBeachTowels(towXZ, umbXZ);
    const umb = mergeGeos([tint(xf(new THREE.CylinderGeometry(0.03, 0.03, 2.3, 5), 0, 1.15, 0), 0xdddddd), tint(xf(new THREE.ConeGeometry(1.4, 0.5, 8, 1, true), 0, 2.3, 0), 0xffffff)], true);
    addChunked(this.group, 'beach-umbrellas', umb, mats.std({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide }), umbM, umbC, 'cast');
    addChunked(this.group, 'beach-towels', new THREE.BoxGeometry(0.9, 0.02, 1.8), towelMat(), towM, towC, 'receive');
    const tower = mergeGeos([
      ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => tint(xf(new THREE.BoxGeometry(0.15, 2.4, 0.15), a * 1.1, 1.2, b * 1.1), 0xe8e0d0)),
      tint(xf(new THREE.BoxGeometry(2.8, 0.15, 2.8), 0, 2.45, 0), 0xe8e0d0), tint(xf(new THREE.BoxGeometry(2.2, 1.7, 2.0), 0, 3.4, 0.1), 0xf2eee4), tint(xf(new THREE.BoxGeometry(2.24, 0.35, 2.04), 0, 2.75, 0.1), 0xd8402e),
      tint(xf(new THREE.BoxGeometry(1.7, 0.7, 0.06), 0, 3.6, -0.92), 0x22343c), tint(xf(new THREE.BoxGeometry(0.06, 0.7, 1.4), 1.12, 3.6, 0.1), 0x22343c), tint(xf(new THREE.BoxGeometry(0.06, 0.7, 1.4), -1.12, 3.6, 0.1), 0x22343c),
      tint(xf(new THREE.CylinderGeometry(0.03, 0.03, 1.6, 5), 0.9, 5.2, 0.9), 0xd8d8d0), tint(xf(new THREE.BoxGeometry(0.7, 0.4, 0.02), 0.55, 5.75, 0.9), 0xf2c230),
      tint(xf(new THREE.ConeGeometry(2.0, 0.8, 4), 0, 4.65, 0.1, Math.PI / 4), 0xe84a3a), tint(xf(new THREE.BoxGeometry(1.0, 0.1, 2.2), 0, 1.2, -2.2, 0, 1, 1, 1, 0.7), 0xe8e0d0),
    ], true);
    const tw: THREE.Matrix4[] = [];
    for (const x of LIFEGUARD_X) {
      const z = BEACH_Z + 24, y = terrainHeight(x, z);
      tw.push(mat4(x, y, z, Math.PI));
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(1.4, 2.5, 1.4).setTranslation(x, y + 2.5, z));
    }
    this.group.add(instanced(tower, hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), 'lifeguard-w1', baseHook, weatherHook({ amt: 0.18, streak: 0.12, contact: 0.3, contactH: 0.5, local: true })), tw, undefined, 'both', 'lifeguard-towers'));
  }

  private pier(lamps: THREE.Vector3[]) {
    const { x, z0, z1, w } = PIER;
    const wood = woodMat();
    const rz0 = z0 - 26, rampLen = 26;
    const y0 = Math.max(0.1, terrainHeight(x, rz0));
    const slope = Math.atan2(PIER_Y - y0, rampLen);
    const rampLenS = Math.hypot(rampLen, PIER_Y - y0);
    const deck = new THREE.Group();
    deck.name = 'pier-deck';
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, rampLenS), wood);
    ramp.position.set(x, (y0 + PIER_Y) / 2 - 0.25, rz0 + rampLen / 2);
    ramp.rotation.x = -slope;
    const main = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, z1 - z0), wood);
    main.position.set(x, PIER_Y - 0.25, (z0 + z1) / 2);
    const plat = new THREE.Mesh(new THREE.BoxGeometry(w + 26, 0.5, 64), wood);
    plat.position.set(x, PIER_Y - 0.25, z1 - 34);
    deck.add(ramp, main, plat);
    deck.traverse((o) => { o.castShadow = o.receiveShadow = true; });
    this.group.add(deck);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -slope);
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 0.25, rampLenS / 2).setTranslation(ramp.position.x, ramp.position.y, ramp.position.z).setRotation(q).setFriction(1));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 0.25, (z1 - z0) / 2).setTranslation(x, PIER_Y - 0.25, (z0 + z1) / 2).setFriction(1));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid((w + 26) / 2, 0.25, 32).setTranslation(x, PIER_Y - 0.25, z1 - 34).setFriction(1));
    const pile: THREE.Matrix4[] = [], post: THREE.Matrix4[] = [], rail: THREE.Matrix4[] = [];
    const zEnd = z1 - 66;
    for (let z = z0; z <= zEnd; z += 6) for (const s of [-1, 1]) {
      const px = x + s * (w / 2 - 0.4), h = PIER_Y - terrainHeight(px, z) + 0.2;
      pile.push(mat4(px, PIER_Y - 0.4 - h / 2, z, 0, 1, h, 1));
      post.push(mat4(x + s * (w / 2 - 0.15), PIER_Y + 0.55, z, 0));
    }
    for (const s of [-1, 1]) rail.push(mat4(x + s * (w / 2 - 0.15), PIER_Y + 1.05, (z0 + zEnd) / 2, 0, 1, 1, zEnd - z0));
    const pz0 = zEnd, pz1 = z1 - 2, pw = (w + 26) / 2 - 0.4;
    for (let z = pz0; z <= pz1; z += 6) for (const s of [-1, 1]) { pile.push(mat4(x + s * pw, PIER_Y - 6.4, z, 0, 1, 12, 1)); post.push(mat4(x + s * pw, PIER_Y + 0.55, z, 0)); }
    for (const s of [-1, 1]) rail.push(mat4(x + s * pw, PIER_Y + 1.05, (pz0 + pz1) / 2, 0, 1, 1, pz1 - pz0));
    // end rail with a gap in the middle (the stunt ramp launches through it)
    for (const s of [-1, 1]) rail.push(mat4(x + s * (pw / 2 + 5), PIER_Y + 1.05, pz1, Math.PI / 2, 1, 1, pw - 10));
    this.group.add(instanced(new THREE.CylinderGeometry(0.28, 0.32, 1, 8), hook(new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 0.95 }), 'pier-pile-w1', baseHook, weatherHook({ amt: 0.3, streak: 0.2, contact: 0.45, contactH: 1.2, contactY: 0.3 })), pile, undefined, 'cast', 'pier-piles'));
    this.group.add(instanced(new THREE.BoxGeometry(0.14, 1.1, 0.14), mats.std({ color: 0xe8e4da, roughness: 0.6 }), post, undefined, 'none', 'pier-posts'));
    this.group.add(instanced(new THREE.BoxGeometry(0.12, 0.1, 1), mats.std({ color: 0xe8e4da, roughness: 0.6 }), rail, undefined, 'none', 'pier-rails'));
    for (const s of [-1, 1]) this.world.createCollider(RAPIER.ColliderDesc.cuboid(0.1, 0.6, (zEnd - z0) / 2).setTranslation(x + s * (w / 2 - 0.15), PIER_Y + 0.6, (z0 + zEnd) / 2));
    for (const s of [-1, 1]) this.world.createCollider(RAPIER.ColliderDesc.cuboid(0.1, 0.6, (pz1 - pz0) / 2).setTranslation(x + s * pw, PIER_Y + 0.6, (pz0 + pz1) / 2));
    for (let z = z0 + 10; z < zEnd; z += 24) for (const s of [-1, 1]) lamps.push(new THREE.Vector3(x + s * (w / 2 - 0.6), PIER_Y + 3, z));
    // festoon string lights along both rails
    const bulbs: THREE.Matrix4[] = [], poles: THREE.Matrix4[] = [];
    for (let z = z0; z < zEnd; z += 1.5) for (const s of [-1, 1]) bulbs.push(mat4(x + s * (w / 2 - 0.15), PIER_Y + 2.8 - 0.5 * Math.sin((((z - z0) % 12) / 12) * Math.PI), z, 0, 0.09));
    for (let z = z0; z < zEnd; z += 12) for (const s of [-1, 1]) poles.push(mat4(x + s * (w / 2 - 0.15), PIER_Y, z, 0, 0.1, 2.9, 0.1));
    const unitBox = new THREE.BoxGeometry(1, 1, 1); unitBox.translate(0, 0.5, 0);
    this.group.add(instanced(unitBox, mats.std({ color: 0x2a2c30 }), poles, undefined, 'none', 'pier-light-poles'));
    this.group.add(instanced(new THREE.SphereGeometry(1, 6, 4), glowMat(1.0, 0.75, 0.45, 2.2), bulbs, undefined, 'none', 'pier-bulbs'));
    addRamp(this.group, this.world, this.ramps, 'Pier End Launch', x, PIER_Y, pz1 - 16, 0, 12, 7, 2.6);
  }

  private ferrisWheel() {
    const c = this.wheelCentre;
    const steel = mats.std({ color: 0xf2f0ea, roughness: 0.35, metalness: 0.6 });
    const sup: THREE.BufferGeometry[] = [];
    for (const zs of [-3.2, 3.2]) for (const xs of [-1, 1]) {
      const footX = xs * 11, H = c.y - PIER_Y, len = Math.hypot(footX, H);
      const g = new THREE.BoxGeometry(0.8, len, 0.8);
      g.rotateZ(Math.atan2(footX, H));
      g.translate(footX / 2, H / 2, zs);
      sup.push(g);
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 1.5, 0.6).setTranslation(c.x + footX, PIER_Y + 1.5, c.z + zs));
    }
    sup.push(xf(new THREE.CylinderGeometry(1.2, 1.2, 8, 16), 0, c.y - PIER_Y, 0, 0, 1, 1, 1, Math.PI / 2));
    const supMesh = new THREE.Mesh(mergeGeos(sup), steel);
    supMesh.position.set(c.x, PIER_Y, c.z);
    supMesh.castShadow = true;
    supMesh.name = 'wheel-supports';
    this.group.add(supMesh);
    const parts: THREE.BufferGeometry[] = [];
    for (const zs of [-2.4, 2.4]) {
      parts.push(xf(new THREE.TorusGeometry(WHEEL.r, 0.32, 6, 96), 0, 0, zs));
      parts.push(xf(new THREE.TorusGeometry(WHEEL.r * 0.55, 0.18, 6, 64), 0, 0, zs));
      for (let i = 0; i < WHEEL.n; i++) {
        const g = new THREE.BoxGeometry(0.16, WHEEL.r, 0.16); g.translate(0, WHEEL.r / 2, 0); g.rotateZ((i / WHEEL.n) * Math.PI * 2); g.translate(0, 0, zs);
        parts.push(g);
      }
    }
    for (let i = 0; i < WHEEL.n; i++) { const a = (i / WHEEL.n) * Math.PI * 2; parts.push(xf(new THREE.BoxGeometry(0.14, 0.14, 4.8), Math.cos(a) * WHEEL.r, Math.sin(a) * WHEEL.r, 0)); }
    const wheelMesh = new THREE.Mesh(mergeGeos(parts), steel);
    wheelMesh.castShadow = true;
    wheelMesh.name = 'wheel-rim';
    this.wheel.add(wheelMesh);
    const bulbs: THREE.Matrix4[] = [], bulbI: number[] = [];
    for (const zs of [-2.45, 2.45]) {
      for (let i = 0; i < 120; i++) { const a = (i / 120) * Math.PI * 2; bulbs.push(mat4(Math.cos(a) * WHEEL.r, Math.sin(a) * WHEEL.r, zs + Math.sign(zs) * 0.3, 0, 0.22)); bulbI.push(i / 120); }
      for (let s = 0; s < WHEEL.n; s++) for (let k = 1; k < 8; k++) { const a = (s / WHEEL.n) * Math.PI * 2, r = (k / 8) * WHEEL.r; bulbs.push(mat4(-Math.sin(a) * r, Math.cos(a) * r, zs + Math.sign(zs) * 0.25, 0, 0.16)); bulbI.push(2 + s / WHEEL.n + k * 0.01); }
    }
    const bg = lodBuild() ? new THREE.OctahedronGeometry(1, 0) : new THREE.SphereGeometry(1, 6, 4); // 8 tris (was a 36-tri sphere): 0.22 m bulbs, 500+ of them
    bg.setAttribute('aI', new THREE.InstancedBufferAttribute(new Float32Array(bulbI), 1));
    const bm = hook(new THREE.MeshStandardMaterial({ color: 0x333333 }), 'wheelbulbs-v1', baseHook, (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aI; varying float vI;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvI = aI;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vI;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            float rim = step(vI, 1.5);
            float h = rim > 0.5 ? fract(vI * 3.0 - uTime * 0.15) : fract(floor((vI - 2.0) * 24.0) / 6.0 + uTime * 0.1);
            vec3 col = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
            float chase = rim > 0.5 ? 0.5 + 0.5 * step(0.5, fract(vI * 40.0 - uTime * 3.0)) : 0.4 + 0.6 * step(fract(vI * 100.0), fract(uTime * 0.7));
            totalEmissiveRadiance += mix(vec3(1.0), col, 0.85) * chase * (0.15 + 3.0 * uNight);
          }`);
    });
    const bulbMesh = instanced(bg, bm, bulbs, undefined, 'none', 'wheel-bulbs');
    bulbMesh.frustumCulled = false;
    this.wheel.add(bulbMesh);
    this.wheel.position.copy(c);
    this.wheel.name = 'ferris-wheel';
    this.group.add(this.wheel);
    const gon = mergeGeos([
      tint(xf(new THREE.CylinderGeometry(1.1, 1.0, 1.9, 10), 0, -2.1, 0), 0xffffff), tint(xf(new THREE.ConeGeometry(1.25, 0.6, 10), 0, -0.9, 0), 0xffffff),
      tint(xf(new THREE.BoxGeometry(0.1, 1.0, 0.1), 0, -0.5, 0), 0x888888), tint(xf(new THREE.CylinderGeometry(1.12, 1.12, 0.6, 10, 1, true), 0, -2.0, 0), 0x223040),
    ], true);
    const gc: THREE.Color[] = [], gm: THREE.Matrix4[] = [];
    const cols = [0xe84a3a, 0x2a9ad8, 0xf2c230, 0x30c090, 0xf27ab0, 0xa060e0];
    for (let i = 0; i < WHEEL.n; i++) { gc.push(new THREE.Color(cols[i % cols.length])); gm.push(new THREE.Matrix4().makeTranslation(c.x, c.y, c.z)); }
    this.gondolas = instanced(gon, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 }), gm, gc, 'cast', 'wheel-gondolas');
    this.gondolas.frustumCulled = false;
    this.group.add(this.gondolas);
    this.update(0);
  }

  private marina() {
    const R = this.R;
    const y = SEA + 0.45;
    const walk: THREE.Matrix4[] = [];
    const spine = -575, len = MARINA.z1 - MARINA.z0 - 20;
    walk.push(mat4(spine, y, MARINA.z0 + len / 2, 0, 3, 0.4, len));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(1.5, 0.2, len / 2).setTranslation(spine, y, MARINA.z0 + len / 2));
    const types = this.boats;
    for (let z = MARINA.z0 + 14; z < MARINA.z1 - 26; z += 13) {
      for (const s of [-1, 1]) {
        walk.push(mat4(spine + s * 13, y, z, 0, 22, 0.35, 1.6));
        for (const bz of [-4, 4]) {
          if (R() < 0.2 || !types.length) continue;
          types[Math.floor(R() * types.length)].add(mat4(spine + s * (16 + R() * 4), SEA - 0.1, z + bz, Math.PI / 2 + (R() - 0.5) * 0.1));
        }
      }
    }
    this.group.add(instanced(new THREE.BoxGeometry(1, 1, 1), woodMat(), walk, undefined, 'both', 'marina-pontoons'));
    for (let i = 0; i < 14 && types.length; i++) {
      const x = -900 + R() * 1900, z = 690 + R() * 600;
      if ((Math.abs(x - PIER.x) < 50 && z < PIER.z1 + 40) || Math.abs(x + 410) < 40) continue;
      types[Math.floor(R() * types.length)].add(mat4(x, SEA - 0.1, z, R() * 6));
    }
  }

  private lighthouse() {
    const R = this.R;
    const x = QUAY_X - 18, z = 790;
    const rocks: THREE.Matrix4[] = [];
    for (let t = 0; t <= 1; t += 0.012) {
      const px = QUAY_X - 4 - t * 14 + (R() - 0.5) * 3, pz = OUTER + 2 + t * (z - OUTER - 2);
      rocks.push(mat4(px, SEA - 0.6, pz, R() * 6, 3 + R() * 2.5, 1.6 + R() * 1.8, 3 + R() * 2.5, R(), R()));
    }
    this.group.add(instanced(new THREE.DodecahedronGeometry(1, 0), hook(new THREE.MeshStandardMaterial({ color: 0x8a8580, roughness: 0.95, flatShading: true }), 'breakwater-w1', baseHook, weatherHook({ amt: 0.3, streak: 0, contact: 0.35, contactH: 1.0, contactY: 0.2 })), rocks, undefined, 'both', 'breakwater'));
    const bands: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) bands.push(tint(xf(new THREE.CylinderGeometry(3.2 - (i + 1) * 0.25, 3.2 - i * 0.25, 4.5, 16), 0, 2.25 + i * 4.5, 0), i % 2 ? 0xf2f0ea : 0xc8302a));
    bands.push(tint(xf(new THREE.CylinderGeometry(2.6, 2.6, 0.4, 16), 0, 27.2, 0), 0x2a2c30));
    bands.push(tint(xf(new THREE.CylinderGeometry(1.4, 1.4, 2.6, 12, 1, true), 0, 28.7, 0), 0x9ac0d0));
    bands.push(tint(xf(new THREE.ConeGeometry(1.8, 1.8, 12), 0, 30.9, 0), 0xc8302a));
    const lh = new THREE.Mesh(mergeGeos(bands, true), mats.std({ vertexColors: true, roughness: 0.6 }));
    lh.position.set(x, 0.4, z);
    lh.castShadow = true;
    lh.name = 'lighthouse';
    this.group.add(lh);
    this.world.createCollider(RAPIER.ColliderDesc.cylinder(14, 3).setTranslation(x, 14, z));
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.8, 12, 8), glowMat(1.0, 0.9, 0.7, 6));
    lamp.position.set(x, 29.1, z);
    this.group.add(lamp);
    const beamGeo = new THREE.ConeGeometry(5, 120, 16, 1, true); beamGeo.translate(0, -60, 0); beamGeo.rotateZ(Math.PI / 2);
    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uNight: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: 'varying float vX; void main(){ vX = position.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform float uNight; varying float vX; void main(){ float a = exp(-vX * 0.025) * 0.22 * uNight; gl_FragColor = vec4(vec3(1.0, 0.92, 0.75) * a, 1.0); }',
    });
    const beam = new THREE.Group();
    for (const r of [0, Math.PI]) { const b = new THREE.Mesh(beamGeo, this.beamMat); b.rotation.y = r; b.frustumCulled = false; beam.add(b); }
    beam.position.set(x, 29.1, z);
    beam.name = 'lighthouse-beam';
    this.beam = beam;
    this.group.add(beam);
  }

  /** Animate the ferris wheel, gondolas and lighthouse beam. t = global time (s). */
  update(t: number, night = 0) {
    const rot = t * 0.045;
    this.wheel.rotation.z = rot;
    if (this.gondolas) {
      const c = this.wheelCentre;
      for (let i = 0; i < WHEEL.n; i++) {
        const a = rot + (i / WHEEL.n) * Math.PI * 2;
        this.m.makeTranslation(c.x + Math.cos(a) * WHEEL.r, c.y + Math.sin(a) * WHEEL.r, c.z);
        this.gondolas.setMatrixAt(i, this.m);
      }
      this.gondolas.instanceMatrix.needsUpdate = true;
    }
    if (this.beam && this.beamMat) {
      this.beam.rotation.y = t * 0.9;
      this.beamMat.uniforms.uNight.value = night;
    }
  }
}
