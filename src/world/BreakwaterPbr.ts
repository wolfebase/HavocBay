/**
 * S316 - The Breakwater PBR: a 240 m rock groyne running south from the pier
 * (x 262, z 694..840: seaward of the carnival deck, whose floor it once cut in two), re-skinned on the crest with CC0 Poly Haven
 * sandstone PBR (world-space UVs, wet-darkening via globalUniforms.uWet,
 * distance fade beyond 150 m). Foam breaks against both flanks on the swell,
 * 8 mooring buoys bob alongside and 12 cormorants idle on the rocks. Press E
 * at the beacon to start a 3-minute debris patrol (hold E at each marked
 * piece in order) or tap E for a 5 dollar lamp-light heal. Procedural rocks
 * stay underneath, so a failed texture load only hides the PBR patch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const CX = 262, Z0 = 694, Z1 = 840, LEN = Z1 - Z0, MAX_DIST = 600;
const BEACON = { x: 262, z: 720 };
const POSTS = { z: 801 }, RAMP = { dx: 6.5, dy: 1.17, tilt: -0.4 }; // ramp on the east side, 23 degrees, foot 0.6 m under water
const PATROL_SECS = 180, HOLD_SECS = 2, LAMP_COST = 5, LAMP_HEAL = 10;
const BUOY_N = 8, BIRD_N = 12, DEBRIS_N = 6, FOAM_N = 360;
const FADE_NEAR = 120, FADE_FAR = 150;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  tint(g, color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 10, r2?: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r2 ?? r, r, h, seg);
  tint(g, color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
const ridgeX = (z: number) => CX + 1.2 * Math.sin((z - 600) * 0.02);

export class BreakwaterPbr implements System {
  private root = new THREE.Group();
  private rocks!: THREE.Mesh;
  private patch!: THREE.Mesh;
  private foam!: THREE.Points;
  private buoys!: THREE.InstancedMesh;
  private birds!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private lamp!: THREE.Mesh;
  private debris!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private texturesOk = true;
  private buoyPhase = new Float32Array(BUOY_N);
  private buoyX = new Float32Array(BUOY_N); private buoyZ = new Float32Array(BUOY_N);
  private birdX = new Float32Array(BIRD_N); private birdZ = new Float32Array(BIRD_N);
  private birdYaw = new Float32Array(BIRD_N); private birdPhase = new Float32Array(BIRD_N);
  private debrisX = new Float32Array(DEBRIS_N); private debrisZ = new Float32Array(DEBRIS_N);
  private patrol = false; private patrolLeft = 0; private patrolIdx = 0; private holdT = 0;
  private beaconHold = 0; private beaconWasDown = false; private beaconStarted = false;
  private lampCd = 0; private wasVisible = false;
  private hint = document.createElement('div');
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion();
  private pos = new THREE.Vector3(); private sc = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).breakwater = this;
    this.root.name = 'breakwater-pbr';
    this.game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    let wy = -0.6;
    try { const y = game.city.waterLevel(CX, 720); if (y !== null && Number.isFinite(y)) wy = y; } catch { /* sea fallback */ }
    this.buildRocks(wy);
    this.buildPatch(wy);
    this.buildFoam(wy);
    this.buildBuoys(wy);
    this.buildBirds(wy);
    this.buildKit(wy);
    this.buildDebris(wy);
    fetch('/assets/textures/tide/large_sandstone_blocks_01_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
    this.resetDebris();
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.patrol, visible: this.wasVisible, buoys: BUOY_N, patrol: this.patrol ? this.patrolIdx : -1,
      collected: this.patrolIdx, debris: DEBRIS_N, birds: BIRD_N, texturesOk: this.texturesOk,
      dist: +Math.hypot(p.x - CX, p.z - 720).toFixed(1) };
  }
  /** Test hook: start a debris patrol immediately. */
  startPatrol(): boolean { if (this.patrol) return false; this.beginPatrol(); return this.patrol; }

  private place(im: { setMatrixAt(i: number, m: THREE.Matrix4): void }, i: number, x: number, y: number, z: number, yaw = 0, sx = 1, sy = 1, sz = 1, pitch = 0, roll = 0) {
    this.pos.set(x, y, z);
    this.q.setFromEuler(new THREE.Euler(pitch, yaw, roll, 'YXZ'));
    this.sc.set(sx, sy, sz);
    this.m.compose(this.pos, this.q, this.sc);
    im.setMatrixAt(i, this.m);
  }
  private buildRocks(wy: number) {
    const rng = mulberry(316);
    const parts: THREE.BufferGeometry[] = [];
    for (let z = Z0; z <= Z1; z += 4) { // crest row
      const r = 2.6 + rng() * 1.4;
      const g = new THREE.DodecahedronGeometry(1, 0);
      g.scale(r, 1.5 + rng() * 0.9, r * (0.85 + rng() * 0.3));
      g.rotateY(rng() * Math.PI);
      g.translate(ridgeX(z) + (rng() - 0.5) * 1.4, wy + 0.9, z + (rng() - 0.5) * 1.2);
      parts.push(tint(g, 0x7d7870 + Math.floor(rng() * 0x141210)));
    }
    for (let z = Z0 + 3; z <= Z1; z += 7) { // flank rocks, lower and wider
      for (const s of [-1, 1]) {
        const r = 1.8 + rng() * 1.6;
        const g = new THREE.DodecahedronGeometry(1, 0);
        g.scale(r, 1.1 + rng() * 0.6, r);
        g.rotateY(rng() * Math.PI);
        g.translate(ridgeX(z) + s * (5.5 + rng() * 2.5), wy + 0.35, z + (rng() - 0.5) * 3);
        parts.push(tint(g, 0x6e6a64 + Math.floor(rng() * 0x101008)));
      }
    }
    this.rocks = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.97, flatShading: true }));
    this.rocks.name = 'breakwater-rocks'; this.rocks.castShadow = true; this.rocks.receiveShadow = true; this.rocks.frustumCulled = false;
    this.root.add(this.rocks);
    // Concrete cap slabs + beacon apron (indexed geometries only)
    const caps: THREE.BufferGeometry[] = [];
    for (let z = Z0 + 4; z <= Z1; z += 8) caps.push(colBox(4.4, 0.55, 4.4, ridgeX(z), wy + 2.55, z, (rng() - 0.5) * 0.1, 0x9a9a94));
    caps.push(colBox(8, 0.4, 8, CX, wy + 2.8, BEACON.z, 0, 0xb0aea6));
    caps.push(colBox(5, 0.4, 36, CX, wy + 2.645, POSTS.z, 0, 0xa4a29a)); // paved stretch for the fog kiosk (z 790) and the keeper's post (z 812)
    const ramp = colBox(9, 0.3, 3, 0, 0, 0, 0, 0x9a9a94); ramp.rotateZ(RAMP.tilt); ramp.translate(CX + RAMP.dx, wy + RAMP.dy, POSTS.z); caps.push(ramp); // from the water up to it
    const capMesh = new THREE.Mesh(mergeGeometries(caps, false)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.solidCrest(wy);
    capMesh.name = 'breakwater-caps'; capMesh.castShadow = true; capMesh.frustumCulled = false;
    this.root.add(capMesh);
  }
  /** Solid ground only at the two posts and their ramp: boats and routes elsewhere stay as they were. */
  private solidCrest(wy: number) {
    const w = this.game.world;
    w.createCollider(RAPIER.ColliderDesc.cuboid(2.5, 1.4, 18).setTranslation(CX, wy + 1.43, POSTS.z).setFriction(1));
    w.createCollider(RAPIER.ColliderDesc.cuboid(4.5, 0.15, 1.5).setTranslation(CX + RAMP.dx, wy + RAMP.dy, POSTS.z)
      .setRotation({ x: 0, y: 0, z: Math.sin(RAMP.tilt / 2), w: Math.cos(RAMP.tilt / 2) }).setFriction(1));
  }
  private buildPatch(wy: number) {
    const crest = new THREE.PlaneGeometry(4.6, LEN); crest.rotateX(-Math.PI / 2); crest.translate(CX, wy + 2.86, (Z0 + Z1) / 2);
    const e1 = new THREE.PlaneGeometry(22, 12); e1.rotateX(-Math.PI / 2); e1.translate(CX, wy + 0.4, Z0 + 2);
    const e2 = new THREE.PlaneGeometry(22, 12); e2.rotateX(-Math.PI / 2); e2.translate(CX, wy + 0.4, Z1 - 2);
    const geo = mergeGeometries([crest, e1, e2], false)!;
    const tex = (kind: string, srgb: boolean) => Assets.texture(`assets/textures/tide/large_sandstone_blocks_01_${kind}_1k.jpg`, { srgb, aniso: 4 });
    const fade = (s: THREE.WebGLProgramParametersWithUniforms) => {
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
    };
    this.patch = new THREE.Mesh(geo, hook(new THREE.MeshStandardMaterial({
      map: tex('diff', true), normalMap: tex('nor_gl', false), roughnessMap: tex('rough', false),
      roughness: 0.95, metalness: 0, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), 'breakwater-pbr-v1', baseHook, worldUVHook(1 / 5), fade, wetHook(1.2)));
    this.patch.name = 'breakwater-pbr-patch'; this.patch.receiveShadow = true; this.patch.renderOrder = 3; this.patch.frustumCulled = false;
    this.root.add(this.patch);
  }
  private buildFoam(wy: number) {
    const rng = mulberry(3161);
    const pos = new Float32Array(FOAM_N * 3), seed = new Float32Array(FOAM_N);
    for (let i = 0; i < FOAM_N; i++) {
      const z = Z0 + (i / FOAM_N) * LEN + rng() * 4, s = i % 2 ? 1 : -1;
      pos[i * 3] = ridgeX(z) + s * (7.5 + rng() * 4 + Math.sin(z * 0.06 + i) * 1.2);
      pos[i * 3 + 1] = wy + 0.05; pos[i * 3 + 2] = z;
      seed[i] = rng();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.foam = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: { uTime: globalUniforms.uTime, uWet: globalUniforms.uWet },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute float aSeed; uniform float uTime; uniform float uWet; varying float vA;
        void main(){
          vec3 p = position;
          float swell = sin(uTime * 1.35 + aSeed * 37.0) * (0.14 + 0.16 * uWet);
          p.y += swell; p.x += sin(uTime * 0.8 + aSeed * 20.0) * 0.25;
          vA = (0.22 + 0.5 * uWet) * (0.55 + 0.45 * sin(uTime * 1.8 + aSeed * 53.0));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(340.0 / -mv.z, 2.0, 26.0);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vA;
        void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.12, length(d)) * vA;
          if (a < 0.02) discard;
          gl_FragColor = vec4(vec3(0.9, 0.97, 1.0), a); }`,
    }));
    this.foam.name = 'breakwater-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5;
    this.root.add(this.foam);
  }
  private buildBuoys(wy: number) {
    const cone = new THREE.ConeGeometry(0.42, 0.65, 10); tint(cone, 0xffffff); cone.translate(0, 1.35, 0);
    this.buoys = new THREE.InstancedMesh(mergeGeometries([
      colCyl(0.55, 1.15, 0, 0.45, 0, 0xffffff, 12),
      colCyl(0.57, 0.32, 0, 0.45, 0, 0xf2f0e6, 12), cone,
    ], false)!, mats.std({ vertexColors: true, roughness: 0.6 }), BUOY_N);
    this.buoys.name = 'breakwater-buoys'; this.buoys.frustumCulled = false;
    void wy;
    for (let i = 0; i < BUOY_N; i++) {
      const s = i % 2 ? 1 : -1, z = Z0 + 14 + i * 17;
      this.buoyX[i] = ridgeX(z) + s * 17; this.buoyZ[i] = z; this.buoyPhase[i] = i * 1.37;
      this.tmp.setHex(i % 2 ? 0xe25822 : 0xf2f0e6); this.buoys.setColorAt(i, this.tmp);
      this.place(this.buoys, i, this.buoyX[i], -0.6, z);
    }
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
    this.buoys.instanceMatrix.needsUpdate = true;
    this.root.add(this.buoys);
  }
  private buildBirds(wy: number) {
    const body = new THREE.SphereGeometry(1, 10, 8); body.scale(0.22, 0.17, 0.5); body.translate(0, 0.3, 0);
    const neck = new THREE.CylinderGeometry(0.045, 0.06, 0.45, 7); neck.rotateX(-0.5); neck.translate(0, 0.5, 0.42);
    const head = new THREE.SphereGeometry(0.11, 9, 7); head.translate(0, 0.66, 0.55);
    const beak = new THREE.ConeGeometry(0.04, 0.22, 7); beak.rotateX(Math.PI / 2); beak.translate(0, 0.65, 0.72);
    const tail = new THREE.BoxGeometry(0.16, 0.04, 0.3); tail.translate(0, 0.34, -0.55);
    const wL = new THREE.BoxGeometry(0.55, 0.03, 0.22); wL.translate(-0.4, 0.42, 0.02);
    const wR = new THREE.BoxGeometry(0.55, 0.03, 0.22); wR.translate(0.4, 0.42, 0.02);
    const geo = mergeGeometries([tint(body, 0xffffff), tint(neck, 0xffffff), tint(head, 0xffffff), tint(beak, 0xe8a33a), tint(tail, 0xffffff), tint(wL, 0xffffff), tint(wR, 0xffffff)], false)!;
    this.birds = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }), BIRD_N);
    this.birds.name = 'breakwater-cormorants'; this.birds.frustumCulled = false;
    for (let i = 0; i < BIRD_N; i++) {
      const z = Z0 + 8 + i * 11.5;
      this.birdX[i] = ridgeX(z) + (i % 3 - 1) * 1.6; this.birdZ[i] = z;
      this.birdYaw[i] = (i % 2 ? 1 : -1) * 0.6; this.birdPhase[i] = i * 2.17;
      this.tmp.setHex(i % 3 ? 0x2e3134 : 0x3d4045); this.birds.setColorAt(i, this.tmp);
      this.place(this.birds, i, this.birdX[i], wy + 2.9, z, this.birdYaw[i]);
    }
    if (this.birds.instanceColor) this.birds.instanceColor.needsUpdate = true;
    this.birds.instanceMatrix.needsUpdate = true;
    this.root.add(this.birds);
  }
  private buildKit(wy: number) {
    const parts = [
      colBox(1.2, 0.5, 1.2, CX, wy + 3.0, BEACON.z, 0, 0x8a8a84),
      colCyl(0.09, 4.6, CX, wy + 5.2, BEACON.z, 0x3a3d42, 8),
      colBox(1.6, 0.28, 0.5, CX, wy + 6.6, BEACON.z, 0, 0xc8302a),
      colBox(0.9, 0.5, 0.9, CX, wy + 7.0, BEACON.z, 0, 0x22262b),
      colBox(2.4, 0.12, 2.4, CX, wy + 2.9, BEACON.z, 0, 0x6a6a62),
    ];
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    this.kit.name = 'breakwater-beacon'; this.kit.castShadow = true; this.kit.frustumCulled = false;
    this.root.add(this.kit);
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), mats.uniqueBasic({ color: 0xffe9a8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.lamp.name = 'breakwater-beacon-lamp'; this.lamp.position.set(CX, wy + 7.0, BEACON.z); this.lamp.frustumCulled = false;
    this.root.add(this.lamp);
  }
  private buildDebris(wy: number) {
    const log = new THREE.CylinderGeometry(0.16, 0.16, 1.6, 7); tint(log, 0x8a6a48); log.rotateZ(Math.PI / 2);
    const crate = new THREE.BoxGeometry(0.6, 0.5, 0.6); tint(crate, 0x9a7a4a); crate.applyMatrix4(new THREE.Matrix4().makeRotationY(0.4).setPosition(0.4, 0.3, 0.3));
    const can = new THREE.CylinderGeometry(0.2, 0.26, 0.45, 8); tint(can, 0x2a8a9a); can.translate(-0.4, 0.25, -0.2);
    this.debris = new THREE.InstancedMesh(mergeGeometries([log, crate, can], false)!, mats.std({ vertexColors: true, roughness: 0.9 }), DEBRIS_N);
    this.debris.name = 'breakwater-debris'; this.debris.castShadow = true; this.debris.frustumCulled = false;
    this.root.add(this.debris);
    // shared hoop markers lying flat (one draw for every hoop in the city)
    this.rings = inst.batch('hoop', DEBRIS_N, { owner: this.root, base: new THREE.Matrix4().makeRotationX(-Math.PI / 2).scale(new THREE.Vector3(1.3, 1.3, 1.3)), color: 0xffd76a });
    this.rings.name = 'breakwater-debris-rings';
    void wy;
  }
  private resetDebris() {
    const spots: [number, number][] = [];
    for (let z = Z0 + 24; z <= Z1 - 12; z += 18) spots.push([ridgeX(z) + (spots.length % 2 ? 11 : -11), z]);
    for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
    for (let i = 0; i < DEBRIS_N; i++) { this.debrisX[i] = spots[i][0]; this.debrisZ[i] = spots[i][1]; this.place(this.debris, i, spots[i][0], 0.1, spots[i][1], i * 0.8); }
    this.debris.instanceMatrix.needsUpdate = true;
  }
  private beginPatrol() {
    this.patrol = true; this.patrolLeft = PATROL_SECS; this.patrolIdx = 0; this.holdT = 0;
    this.resetDebris();
    this.game.bus.emit('toast', { big: 'DEBRIS PATROL', small: 'Collect 6 marked pieces in order - hold E at each for 2 s' });
  }
  private finishPatrol(ok: boolean) {
    this.patrol = false; this.holdT = 0;
    if (ok) {
      const pay = 100 + Math.round(120 * Math.max(0, this.patrolLeft) / PATROL_SECS);
      this.game.bus.emit('cash', { amount: pay, reason: 'breakwater debris patrol' });
      this.game.bus.emit('toast', { big: 'PATROL COMPLETE', small: `+${pay} dollars - the groyne is clear` });
    } else this.game.bus.emit('toast', { big: 'PATROL EXPIRED', small: 'The tide took the debris - try again at the beacon' });
    for (let i = 0; i < DEBRIS_N; i++) this.place(this.debris, i, this.debrisX[i], 0.1, this.debrisZ[i], i * 0.8);
    this.debris.instanceMatrix.needsUpdate = true;
  }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const dist = Math.hypot(p.x - CX, p.z - 720);
    this.wasVisible = dist <= MAX_DIST;
    this.root.visible = this.wasVisible;
    if (!this.wasVisible) { this.setHint(''); this.beaconWasDown = false; return; }
    this.patch.visible = this.texturesOk;
    this.lampCd = Math.max(0, this.lampCd - dt);
    const lampMat = this.lamp.material as THREE.MeshBasicMaterial;
    lampMat.opacity = globalUniforms.uNight.value * (0.75 + 0.25 * Math.sin(t * 2.4));
    // Buoys mark a debris patrol (run only) and bob; birds scan and occasionally flap.
    this.buoys.visible = this.patrol;
    if (this.patrol) for (let i = 0; i < BUOY_N; i++) this.place(this.buoys, i, this.buoyX[i], -0.6 + Math.sin(t * 1.2 + this.buoyPhase[i]) * 0.16, this.buoyZ[i], this.buoyPhase[i], 1, 1, 1, Math.sin(t * 1.1 + this.buoyPhase[i]) * 0.08, Math.cos(t * 0.9 + this.buoyPhase[i]) * 0.08);
    this.buoys.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < BIRD_N; i++) {
      const flap = Math.sin(t * 8 + this.birdPhase[i]) > 0.97 ? 0.16 : 0;
      this.place(this.birds, i, this.birdX[i], 2.9 + Math.sin(t * 1.6 + this.birdPhase[i]) * 0.05 + flap, this.birdZ[i],
        this.birdYaw[i] + Math.sin(t * 0.4 + this.birdPhase[i]) * 0.35, 1, 1, 1, flap * 0.4, Math.sin(t * 2 + this.birdPhase[i]) * 0.06);
    }
    this.birds.instanceMatrix.needsUpdate = true;
    if (g.player.vehicle) { this.setHint(''); this.beaconWasDown = false; return; }
    const nearBeacon = Math.hypot(p.x - BEACON.x, p.z - BEACON.z) < 3.5;
    let hint = '';
    if (this.patrol) {
      this.patrolLeft -= dt;
      if (this.patrolLeft <= 0) { this.finishPatrol(false); hint = ''; }
      else {
        const tx = this.debrisX[this.patrolIdx], tz = this.debrisZ[this.patrolIdx];
        this.game.frameBlips.push({ x: tx, z: tz, color: '#ffd76a', size: 2 });
        for (let i = 0; i < DEBRIS_N; i++) {
          const on = i === this.patrolIdx;
          const s = on ? 1 + Math.sin(t * 4) * 0.12 : 0.001;
          this.place(this.rings, i, this.debrisX[i], 0.18, this.debrisZ[i], 0, s, 1, s);
        }
        this.rings.instanceMatrix.needsUpdate = true;
        if (Math.hypot(p.x - tx, p.z - tz) < 2.6) {
          hint = `Hold E - Collect debris ${this.patrolIdx + 1}/6 · ${Math.min(HOLD_SECS, this.holdT).toFixed(1)}/${HOLD_SECS}s · ${Math.ceil(this.patrolLeft)}s left`;
          if (g.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= HOLD_SECS) {
              this.place(this.debris, this.patrolIdx, this.debrisX[this.patrolIdx], -999, this.debrisZ[this.patrolIdx]);
              this.debris.instanceMatrix.needsUpdate = true;
              this.patrolIdx++; this.holdT = 0;
              this.game.bus.emit('toast', { big: 'DEBRIS CLEARED', small: `${this.patrolIdx}/6 - next marker is lit` });
              if (this.patrolIdx >= DEBRIS_N) this.finishPatrol(true);
            }
          } else this.holdT = Math.max(0, this.holdT - dt * 2);
        } else { this.holdT = Math.max(0, this.holdT - dt * 2); hint = `DEBRIS PATROL ${this.patrolIdx}/6 - follow the gold marker · ${Math.ceil(this.patrolLeft)}s left`; }
      }
    } else if (nearBeacon) {
      const down = g.input.down('KeyE');
      if (down) {
        if (!this.beaconStarted) {
          this.beaconHold += dt;
          hint = this.beaconHold > 0.15 ? `Hold E... ${Math.min(1, this.beaconHold).toFixed(1)}/1.0s - start patrol` : `HOLD E - debris patrol · TAP E - lamp-light ${LAMP_COST} dollars`;
          if (this.beaconHold >= 1) { this.beaconStarted = true; this.beaconHold = 0; this.beginPatrol(); hint = ''; }
        } else hint = 'HOLD E - debris patrol';
      } else {
        if (this.beaconWasDown && !this.beaconStarted && this.beaconHold > 0.05) { // tap = lamp-light
          if (this.lampCd > 0) hint = `Lamp-light recharging - ${Math.ceil(this.lampCd)}s`;
          else if (g.player.cash < LAMP_COST) { g.bus.emit('toast', { big: 'NO CASH', small: `Lamp-light costs ${LAMP_COST} dollars` }); hint = ''; }
          else {
            g.bus.emit('cash', { amount: -LAMP_COST, reason: 'beacon lamp-light' });
            g.player.health = Math.min((g.player as any).maxHealth ?? 100, g.player.health + LAMP_HEAL);
            this.lampCd = 30;
            g.bus.emit('toast', { big: 'LAMP-LIGHT', small: `+${LAMP_HEAL} HP - the beacon glows warm` });
            hint = '';
          }
        } else hint = `HOLD E - debris patrol · TAP E - lamp-light ${LAMP_COST} dollars`;
        this.beaconHold = 0;
      }
      this.beaconWasDown = down;
      if (!down) this.beaconStarted = false;
    } else this.beaconWasDown = false;
    if (!this.patrol) for (let i = 0; i < DEBRIS_N; i++) this.place(this.rings, i, this.debrisX[i], -999, this.debrisZ[i]);
    if (!this.patrol) this.rings.instanceMatrix.needsUpdate = true;
    this.setHint(hint);
  }
}
