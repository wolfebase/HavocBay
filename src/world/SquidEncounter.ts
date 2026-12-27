/**
 * S262 — The giant squid in the bay. Every in-game night 01:30–03:30 a 38 m
 * original squid rises from the seabed 250 m off the pier at (320, 0, 820):
 * 8 swaying tentacles, glowing eyes that track the player, ink clouds from
 * one Points pool. DO: in a boat or swimming within 25 m, press E to throw
 * a bait (5 dollars each) — 3 baits make it surface fully; then hold E for
 * 1 s beside each of 5 glowing ink pearls on the seabed for cash. Touching
 * a tentacle shakes the camera and resets the current pearl. It sinks at
 * 03:30 and the pearls re-randomise each night. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 320, CZ = 820;
const START = 1.5, END = 3.5, MAX_DIST = 600;
const N_TENT = 8, N_PEARL = 5, BAITS_TO_SURFACE = 3, BAIT_PRICE = 5;
const INK_N = 1400;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mantle (tapered), head, fins and arms — one merged, vertex-coloured mesh. +Y up, head at -Y. */
function squidBody(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // mantle: a big teardrop, wide at the head, tapering up
  parts.push(paint(new THREE.SphereGeometry(1, 18, 14).scale(3.4, 9.5, 3.4).translate(0, 6, 0), 0x7a3a8c));
  parts.push(paint(new THREE.SphereGeometry(1, 16, 12).scale(3.5, 4.2, 3.5).translate(0, -1.2, 0), 0x9a55b0));
  parts.push(paint(new THREE.SphereGeometry(1, 14, 10).scale(2.3, 2.6, 2.3).translate(0, -4.2, 0), 0x8a48a0));
  // dorsal fins swept back from the mantle
  for (const s of [-1, 1]) {
    const fin = new THREE.BoxGeometry(0.35, 5.5, 2.4).rotateZ(s * 0.42).translate(s * 2.9, 7.5, -0.4);
    parts.push(paint(fin, 0xd84a9a));
  }
  // pale belly stripe
  parts.push(paint(new THREE.SphereGeometry(1, 12, 8).scale(1.15, 7.5, 1.15).translate(0, 5.4, 0), 0xe8d8f0));
  // siphon tube under the head
  parts.push(paint(new THREE.CylinderGeometry(0.55, 0.8, 2.2, 8).translate(0, -6.4, 0), 0x6a2a7c));
  return mergeGeometries(parts, false)!;
}

/** One tentacle: 6 shrinking spheres curving forward, base at origin pointing -Y. */
function tentacleGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  let x = 0, y = 0;
  for (let i = 0; i < 6; i++) {
    const r = 0.85 - i * 0.11;
    parts.push(paint(new THREE.SphereGeometry(1, 8, 6).scale(r, r * 1.35, r).translate(x, y, 0), i === 5 ? 0xffd23f : 0x8a48a0));
    x += 0.55; y -= 2.6;
  }
  return mergeGeometries(parts, false)!;
}

export class SquidEncounter implements System {
  static anchor = { x: CX, z: CZ, r: 400 };
  private group = new THREE.Group();
  private body: THREE.Mesh;
  private tentacles: THREE.InstancedMesh;
  private eyes: THREE.InstancedMesh;
  private pearls: THREE.InstancedMesh;
  private ink: THREE.Points;
  private inkPos = new Float32Array(INK_N * 3);
  private inkVel = new Float32Array(INK_N * 3);
  private inkLife = new Float32Array(INK_N);
  private inkFree: number[] = [];
  private inkHead = 0;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  private wasActive = false;
  private announced = false;
  private nightSeed = 1;
  private squidY = -14;
  private squidX = CX;
  private squidZ = CZ;
  private baits = 0;
  private pearlsGot = 0;
  private pearlHold = 0;
  private pearlX = new Float32Array(N_PEARL);
  private pearlZ = new Float32Array(N_PEARL);
  private pearlTaken = new Uint8Array(N_PEARL);
  private inkTimer = 0;
  private toastCd = 0;

  constructor(private game: Game) {
    (game as any).squid = this;
    this.group.name = 'squid-encounter';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);

    this.body = new THREE.Mesh(squidBody(), mats.std({ vertexColors: true, roughness: 0.5, flatShading: true }));
    this.body.name = 'squid-body';
    this.body.frustumCulled = false;
    this.group.add(this.body);

    this.tentacles = new THREE.InstancedMesh(tentacleGeo(), mats.std({ vertexColors: true, roughness: 0.55, flatShading: true }), N_TENT);
    this.tentacles.name = 'squid-tentacles';
    this.tentacles.frustumCulled = false;
    this.tentacles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.tentacles);

    const eyeMat = mats.std({ color: 0xffe23f, emissive: 0xffb020, emissiveIntensity: 2.2, roughness: 0.2 });
    this.eyes = new THREE.InstancedMesh(new THREE.SphereGeometry(0.85, 12, 10), eyeMat, 2);
    this.eyes.name = 'squid-eyes';
    this.eyes.frustumCulled = false;
    this.group.add(this.eyes);

    const pearlMat = mats.std({ color: 0x2ab8ff, emissive: 0x2080ff, emissiveIntensity: 2.0, roughness: 0.15 });
    this.pearls = new THREE.InstancedMesh(new THREE.SphereGeometry(0.7, 12, 10), pearlMat, N_PEARL);
    this.pearls.name = 'squid-pearls';
    this.pearls.frustumCulled = false;
    this.pearls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.pearls);

    for (let i = 0; i < INK_N; i++) { this.inkPos[i * 3 + 1] = -999; this.inkFree.push(i); }
    const inkGeo = new THREE.BufferGeometry();
    inkGeo.setAttribute('position', new THREE.BufferAttribute(this.inkPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.ink = new THREE.Points(inkGeo, new THREE.PointsMaterial({
      color: 0x1a0a2a, size: 2.6, sizeAttenuation: true, transparent: true, opacity: 0.75,
      depthWrite: false, blending: THREE.NormalBlending,
    }));
    this.ink.name = 'squid-ink';
    this.ink.frustumCulled = false;
    this.group.add(this.ink);

    this.randomisePearls();
  }

  debug() {
    const wy = this.waterY();
    return {
      active: this.active(), visible: this.group.visible, depth: +(wy - this.squidY).toFixed(2),
      pearls: this.pearlsGot, baits: this.baits, tod: +this.game.gfx.timeOfDay.toFixed(2), x: CX, z: CZ,
    };
  }

  private active() { const h = this.game.gfx.timeOfDay; return h >= START && h < END; }
  private waterY() { try { const v = this.game.city.waterLevel(CX, CZ); if (v !== null && Number.isFinite(v)) return v; } catch {} return -0.6; }
  private distXZ(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private randomisePearls() {
    const rng = mulberry32(9000 + this.nightSeed * 7919);
    for (let i = 0; i < N_PEARL; i++) {
      const a = rng() * Math.PI * 2, r = 14 + rng() * 34;
      this.pearlX[i] = CX + Math.cos(a) * r;
      this.pearlZ[i] = CZ + Math.sin(a) * r;
      this.pearlTaken[i] = 0;
    }
  }

  private spawnInk(x: number, y: number, z: number, n: number, spread: number) {
    for (let k = 0; k < n; k++) {
      const i = this.inkFree.pop();
      if (i === undefined) return;
      this.inkPos[i * 3] = x + (Math.random() - 0.5) * spread;
      this.inkPos[i * 3 + 1] = y + (Math.random() - 0.5) * spread * 0.4;
      this.inkPos[i * 3 + 2] = z + (Math.random() - 0.5) * spread;
      this.inkVel[i * 3] = (Math.random() - 0.5) * 3.2;
      this.inkVel[i * 3 + 1] = 1.2 + Math.random() * 2.4;
      this.inkVel[i * 3 + 2] = (Math.random() - 0.5) * 3.2;
      this.inkLife[i] = 2.5 + Math.random() * 2.5;
    }
  }

  private updateInk(dt: number) {
    for (let i = 0; i < INK_N; i++) {
      if (this.inkLife[i] <= 0) continue;
      this.inkLife[i] -= dt;
      if (this.inkLife[i] <= 0) { this.inkPos[i * 3 + 1] = -999; this.inkFree.push(i); continue; }
      this.inkVel[i * 3 + 1] -= dt * 0.6;
      this.inkPos[i * 3] += this.inkVel[i * 3] * dt;
      this.inkPos[i * 3 + 1] += this.inkVel[i * 3 + 1] * dt;
      this.inkPos[i * 3 + 2] += this.inkVel[i * 3 + 2] * dt;
    }
    (this.ink.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private poseSquid(t: number) {
    const p = this.game.player.position;
    this.squidX = CX + Math.cos(t * 0.07) * 6;
    this.squidZ = CZ + Math.sin(t * 0.05) * 6;
    const face = Math.atan2(p.x - this.squidX, p.z - this.squidZ);
    this.body.position.set(this.squidX, this.squidY, this.squidZ);
    this.body.rotation.set(Math.sin(t * 0.4) * 0.04, face, Math.sin(t * 0.33) * 0.05);
    // tentacles: fan from under the head, swaying
    for (let i = 0; i < N_TENT; i++) {
      const a = (i / N_TENT) * Math.PI * 2;
      const sway = Math.sin(t * 0.9 + i * 1.1) * 0.14;
      this.dummy.position.set(
        this.squidX + Math.cos(a) * 1.6, this.squidY - 5.2, this.squidZ + Math.sin(a) * 1.6);
      this.dummy.rotation.set(Math.sin(a) * 0.55 + sway, a, Math.cos(a) * 0.55 + Math.cos(t * 0.8 + i) * 0.1);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.tentacles.setMatrixAt(i, this.dummy.matrix);
    }
    this.tentacles.instanceMatrix.needsUpdate = true;
    // glowing eyes track the player: pupils placed on the head, angled toward it
    const ex = Math.sin(face) * 1.9, ez = Math.cos(face) * 1.9;
    for (let s = 0; s < 2; s++) {
      const side = s === 0 ? -1 : 1;
      const px = this.squidX + ex + Math.cos(face + Math.PI / 2) * side * 1.7;
      const pz = this.squidZ + ez + Math.sin(face + Math.PI / 2) * side * 1.7;
      this.dummy.position.set(px, this.squidY - 3.6, pz);
      this.dummy.rotation.set(0, face, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.eyes.setMatrixAt(s, this.dummy.matrix);
    }
    this.eyes.instanceMatrix.needsUpdate = true;
    // pearls bob just under the surface where a swimmer can reach them
    for (let i = 0; i < N_PEARL; i++) {
      this.dummy.position.set(this.pearlX[i], this.waterY() - 2.4 + Math.sin(t * 1.6 + i * 2.1) * 0.25, this.pearlZ[i]);
      this.dummy.rotation.set(0, t * 0.8 + i, 0);
      this.dummy.scale.setScalar(this.pearlTaken[i] ? 0.001 : 1);
      this.dummy.updateMatrix();
      this.pearls.setMatrixAt(i, this.dummy.matrix);
    }
    this.pearls.instanceMatrix.needsUpdate = true;
  }

  private onBait() {
    if (this.game.player.cash < BAIT_PRICE) {
      this.game.bus.emit('toast', { big: 'NO BAIT', small: `A bait costs ${BAIT_PRICE} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -BAIT_PRICE, reason: 'squid bait' });
    this.baits++;
    this.spawnInk(this.squidX, this.waterY() - 1, this.squidZ, 90, 8);
    if (this.baits >= BAITS_TO_SURFACE) {
      this.game.bus.emit('toast', { big: 'THE SQUID SURFACES!', small: 'Hold E for 1 s beside each glowing ink pearl' });
    } else {
      this.game.bus.emit('toast', { big: `BAIT THROWN ${this.baits}/${BAITS_TO_SURFACE}`, small: 'The eyes follow you. Throw more bait.' });
    }
  }

  update(dt: number) {
    const on = this.active();
    if (on && !this.wasActive) {
      this.nightSeed++;
      this.baits = 0; this.pearlsGot = 0; this.pearlHold = 0; this.announced = false;
      this.randomisePearls();
      this.squidY = this.waterY() - 14;
    }
    if (!on && this.wasActive) {
      this.game.bus.emit('toast', { big: 'THE SQUID SINKS', small: 'The pearls scatter. Back again next night.' });
      this.inkFree.length = 0;
      for (let i = 0; i < INK_N; i++) { this.inkPos[i * 3 + 1] = -999; this.inkLife[i] = 0; this.inkFree.push(i); }
    }
    this.wasActive = on;
    if (!on) { this.group.visible = false; return; }
    if (this.distXZ(CX, CZ) > MAX_DIST) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'SOMETHING HUGE IS STIRRING', small: 'A giant squid haunts the bay tonight — get a boat or swim out' });
      this.game.bus.emit('toast', { big: 'INK PEARLS', small: 'Bait it, then hold E beside each glowing pearl' });
    }
    this.toastCd -= dt;
    // rise / sink toward the target depth
    const target = this.baits >= BAITS_TO_SURFACE ? this.waterY() + 1.5 : this.waterY() - 3.5;
    this.squidY += THREE.MathUtils.clamp(target - this.squidY, -dt * 1.4, dt * 1.4);
    const t = this.game.time;
    this.poseSquid(t);
    this.updateInk(dt);
    this.inkTimer -= dt;
    if (this.inkTimer <= 0) { this.inkTimer = 2.2 + Math.random() * 2; this.spawnInk(this.squidX, this.waterY() - 1, this.squidZ, 30, 6); }

    const p = this.game.player.position;
    const inBoatOrSwim = !!(this.game.player.vehicle || (this.game as any).swimming?.swimming);
    const nearSquid = this.distXZ(CX, CZ) < 25;
    // tentacle touch: shake and reset the current pearl hold
    if (inBoatOrSwim && this.pearlHold > 0 && Math.hypot(p.x - this.squidX, p.z - this.squidZ) < 13) {
      this.game.shake += 0.35;
      this.pearlHold = 0;
      this.spawnInk(p.x, this.waterY(), p.z, 40, 4);
      if (this.toastCd <= 0) { this.toastCd = 4; this.game.bus.emit('toast', { big: 'TENTACLE!', small: 'It shoved you back — the pearl slips away' }); }
    }
    if (!inBoatOrSwim || !nearSquid) return;
    // bait: press E within 25 m
    if (this.baits < BAITS_TO_SURFACE) (this.game as any).interact?.line?.('Throw bait');
    if (this.game.input.pressed('KeyE') && this.baits < BAITS_TO_SURFACE) { this.onBait(); return; }
    // pearls: hold E beside an untaken pearl once fully surfaced
    if (this.baits >= BAITS_TO_SURFACE) {
      let idx = -1;
      for (let i = 0; i < N_PEARL; i++) if (!this.pearlTaken[i] && this.distXZ(this.pearlX[i], this.pearlZ[i]) < 3.5) { idx = i; break; }
      if (idx >= 0) (this.game as any).interact?.line?.('Take the ink pearl', 1);
      if (idx >= 0 && this.game.input.down('KeyE')) {
        this.pearlHold += dt;
        if (this.pearlHold >= 1) {
          this.pearlTaken[idx] = 1; this.pearlsGot++; this.pearlHold = 0;
          const amount = 40 + Math.floor(Math.random() * 60) + (this.pearlsGot === N_PEARL ? 100 : 0);
          this.game.bus.emit('cash', { amount, reason: 'ink pearl' });
          this.game.bus.emit('toast', { big: `INK PEARL ${this.pearlsGot}/${N_PEARL}`, small: `+${amount} dollars — the squid watches, patiently` });
          this.spawnInk(this.pearlX[idx], this.waterY() - 2, this.pearlZ[idx], 26, 3);
        }
      } else this.pearlHold = Math.max(0, this.pearlHold - dt * 2);
    }
  }
}
