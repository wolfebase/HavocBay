/**
 * S350 — The Tidewater shark feeding station. A floating raft at
 * (510, 0.4, 680) in open water with 3 marked feeding rings, a dive cage,
 * a lifeguard tower, a bait shed and 6 spectators. Three procedural sharks patrol the rings on
 * slow banking ellipses. In the feeding windows (06:00-10:00, 17:00-20:00)
 * use the platform for a 10 dollar cage dive: feed 6 sharks in order
 * with A/D bait choice and a 2 s hold (wrong bait resets the current shark)
 * for 200-450 dollars. Use the bait shed for a 5 dollar bait box
 * (+10 HP, 30 s cooldown). Platform/cage/tower/shed/spectators are one merged
 * vertex-coloured mesh, sharks one InstancedMesh, splash rings one more:
 * 3 draws, no per-frame allocations, patrols skipped when the player is
 * > 600 m away or outside the windows.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { keyHint, keyHintCap } from '../ui/KeyHint';

const PX = 510, PZ = 680, DECK_Y = 0.4, MAX_DIST = 600;
const RINGS: [number, number][] = [[486, 715], [510, 728], [534, 715]]; // old rings +248, +60
const BAITS = ['Squid', 'Mackerel', 'Octopus'] as const;
const N_SHARKS = 3, N_RINGS = 16;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) geo.rotateX(rx);
  if (ry) geo.rotateY(ry);
  if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  parts.push(tint(geo, hex));
}

function sharkGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  // Body (+Z forward, ~7 m), grey back over a pale belly, snout, tail and fins.
  p.push(tint(new THREE.SphereGeometry(1, 16, 10).scale(0.72, 0.56, 3.3), 0x5b6b78));
  p.push(tint(new THREE.SphereGeometry(1, 14, 8).scale(0.70, 0.50, 3.1).translate(0, -0.13, 0.1), 0xd9e2e6));
  p.push(tint(new THREE.ConeGeometry(0.42, 1.5, 10).rotateX(Math.PI / 2).translate(0, 0.04, 3.55), 0x72848f));
  p.push(tint(new THREE.ConeGeometry(0.55, 1.3, 8).scale(0.22, 1, 1).translate(0, 0.62, 0.7), 0x43525e));
  p.push(tint(new THREE.CylinderGeometry(0.09, 0.15, 1.1, 6).rotateX(Math.PI / 2).translate(0, 0.02, -3.55), 0x5b6b78));
  p.push(tint(new THREE.BoxGeometry(0.14, 1.7, 0.85).rotateZ(0.18).translate(0, 0.35, -4.05), 0x43525e));
  for (const s of [-1, 1]) {
    p.push(tint(new THREE.BoxGeometry(1.6, 0.09, 0.75).rotateZ(s * 0.5).translate(s * 0.85, -0.22, 1.55), 0x43525e));
    p.push(tint(new THREE.SphereGeometry(0.11, 6, 5).translate(s * 0.52, 0.16, 2.85), 0x0d0d0d));
    p.push(tint(new THREE.ConeGeometry(0.16, 0.7, 6).scale(1, 1, 0.4).translate(s * 0.45, 0.42, -1.6), 0x5b6b78));
  }
  return mergeGeometries(p, false)!;
}

function platformGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const D = DECK_Y;
  // Raft deck: weathered planks, a dark skirt and buoyancy barrels underneath.
  part(p, new THREE.BoxGeometry(24, 0.6, 15), 0x9a7b52, PX, D - 0.3, PZ);
  part(p, new THREE.BoxGeometry(24.6, 0.25, 15.6), 0x5d4a30, PX, D - 0.72, PZ);
  for (const dx of [-10, -5, 0, 5, 10]) for (const dz of [-5.5, 5.5])
    part(p, new THREE.CylinderGeometry(0.55, 0.55, 1.6, 10).rotateX(Math.PI / 2), 0xc23b2e, PX + dx, D - 1.1, PZ + dz);
  for (const dx of [-11, -5.5, 0, 5.5, 11]) for (const dz of [-6.5, 0, 6.5])
    part(p, new THREE.CylinderGeometry(0.45, 0.45, D + 1.2, 8), 0x6e5638, PX + dx, D / 2 - 0.4, PZ + dz);
  // Handrails along the south and east edges.
  for (const z of [PZ + 7.2]) {
    part(p, new THREE.CylinderGeometry(0.07, 0.07, 24, 6).rotateZ(Math.PI / 2), 0xc9cdd3, PX, D + 1.0, z);
    for (const x of [-11, -5.5, 0, 5.5, 11]) part(p, new THREE.CylinderGeometry(0.06, 0.06, 1.0, 6), 0xc9cdd3, PX + x, D + 0.5, z);
  }
  // Feeding-ring buoys: orange rings with a white marker cone on each.
  for (const [rx, rz] of RINGS) {
    part(p, new THREE.TorusGeometry(3.4, 0.22, 8, 24).rotateX(Math.PI / 2), 0xff7a1a, rx, 0.25, rz);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      part(p, new THREE.CylinderGeometry(0.28, 0.28, 0.5, 8), 0xffffff, rx + Math.cos(a) * 3.4, 0.2, rz + Math.sin(a) * 3.4);
    }
    part(p, new THREE.ConeGeometry(0.55, 1.2, 10), 0xffd23e, rx, 0.9, rz);
  }
  // Dive cage: steel frame + bars, a winch and ladder, just off the south edge.
  const cx = 502, cz = 702; // old cage centre (254, 642) +248, +60
  for (const dx of [-2, 2]) for (const dz of [-2, 2])
    part(p, new THREE.CylinderGeometry(0.12, 0.12, 3.4, 6), 0xd8dde2, cx + dx, 0.2, cz + dz);
  for (const dz of [-2, 2]) part(p, new THREE.BoxGeometry(4.4, 0.18, 0.18), 0xd8dde2, cx, 1.8, cz + dz);
  for (const dx of [-2, 2]) part(p, new THREE.BoxGeometry(0.18, 0.18, 4.4), 0xd8dde2, cx + dx, 1.8, cz);
  for (let i = -2; i <= 2; i += 2) {
    part(p, new THREE.CylinderGeometry(0.05, 0.05, 3.4, 5), 0x9aa3ad, cx + i, 0.2, cz - 2);
    part(p, new THREE.CylinderGeometry(0.05, 0.05, 3.4, 5), 0x9aa3ad, cx + i, 0.2, cz + 2);
    part(p, new THREE.CylinderGeometry(0.05, 0.05, 3.4, 5), 0x9aa3ad, cx - 2, 0.2, cz + i);
    part(p, new THREE.CylinderGeometry(0.05, 0.05, 3.4, 5), 0x9aa3ad, cx + 2, 0.2, cz + i);
  }
  part(p, new THREE.BoxGeometry(1.6, 1.0, 1.0), 0xc23b2e, cx, D + 0.9, PZ + 6.5);
  part(p, new THREE.CylinderGeometry(0.35, 0.35, 0.4, 10).rotateX(Math.PI / 2), 0x8a8f99, cx, D + 1.1, PZ + 6.5);
  // Lifeguard tower at the north-west corner, with a red roof and flag.
  const tx = PX - 10, tz = PZ - 6;
  for (const dx of [-1.4, 1.4]) for (const dz of [-1.4, 1.4])
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 5.4, 6), 0xc9cdd3, tx + dx, D + 2.7, tz + dz);
  part(p, new THREE.BoxGeometry(3.6, 0.7, 3.6), 0xf2f2f4, tx, D + 5.4, tz);
  part(p, new THREE.ConeGeometry(3.0, 1.1, 4).rotateY(Math.PI / 4), 0xc23b2e, tx, D + 6.5, tz);
  part(p, new THREE.CylinderGeometry(0.05, 0.05, 2.0, 5), 0x8a8f99, tx, D + 7.8, tz);
  part(p, new THREE.BoxGeometry(1.6, 1.0, 0.06), 0xffd23e, tx + 0.85, D + 7.9, tz);
  // Bait shed at the north-east corner: posts, roof and crates.
  const sx = PX + 10, sz = PZ - 6;
  for (const dx of [-2.2, 2.2]) for (const dz of [-1.4, 1.4])
    part(p, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x6e4f2e, sx + dx, D + 1.3, sz + dz);
  part(p, new THREE.BoxGeometry(5.4, 0.16, 3.6), 0x2e7d6b, sx, D + 2.7, sz);
  part(p, new THREE.BoxGeometry(4.6, 2.4, 2.8), 0x9a7b52, sx, D + 1.2, sz);
  part(p, new THREE.BoxGeometry(0.9, 0.9, 0.9), 0xb89a6a, sx - 1.4, D + 0.45, sz + 2.0);
  part(p, new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x8fa8b8, sx + 0.6, D + 0.45, sz + 2.0);
  // Sign board on the north edge.
  part(p, new THREE.BoxGeometry(5.0, 1.4, 0.14), 0x17456b, PX, D + 1.6, PZ - 7.4);
  part(p, new THREE.BoxGeometry(5.2, 0.16, 0.2), 0xffd23e, PX, D + 2.4, PZ - 7.4);
  for (const dx of [-2.2, 2.2]) part(p, new THREE.CylinderGeometry(0.07, 0.07, 2.6, 6), 0x8a8f99, PX + dx, D + 1.3, PZ - 7.4);
  // 6 spectators on the north rail, bright life-vest colours.
  const vest = [0xff4d6d, 0xffd23e, 0x2ec4ff, 0x35e08a, 0xff8c1a, 0xb45cff];
  for (let i = 0; i < 6; i++) {
    const x = PX - 8 + i * 3.2, z = PZ - 5.6;
    part(p, new THREE.CapsuleGeometry(0.32, 0.95, 4, 8), vest[i], x, D + 0.85, z);
    part(p, new THREE.SphereGeometry(0.24, 8, 6), 0xd9a878, x, D + 1.85, z);
    part(p, new THREE.BoxGeometry(1.6, 0.5, 0.45), 0x6e6e72, x, D + 0.25, z + 0.7);
  }
  return mergeGeometries(p, false)!;
}

export class SharkFeeding implements System {
  static anchor = { x: PX, z: PZ, r: 200 };
  private sharks: THREE.InstancedMesh;
  private rings!: InstBatch;
  private ringAge = new Float32Array(N_RINGS).fill(-1);
  private ringX = new Float32Array(N_RINGS);
  private ringZ = new Float32Array(N_RINGS);
  private phase = new Float32Array(N_SHARKS);
  private speed = new Float32Array(N_SHARKS);
  private rx = new Float32Array(N_SHARKS);
  private rz = new Float32Array(N_SHARKS);
  private scale = new Float32Array(N_SHARKS);
  private pause = new Float32Array(N_SHARKS);
  private seq = new Int32Array(6);
  private diving = false;
  private fed = 0;
  private bait = 0;
  private hold = 0;
  private baitCd = 0;
  private splashCd = 0;
  private wasActive = false;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).sharkFeeding = this;
    const rng = mulberry32(350);
    for (let i = 0; i < N_SHARKS; i++) {
      this.phase[i] = rng() * Math.PI * 2;
      this.speed[i] = 0.22 + rng() * 0.12;
      this.rx[i] = 15 + rng() * 3;
      this.rz[i] = 11 + rng() * 3;
      this.scale[i] = 0.85 + rng() * 0.35;
    }
    // One merged platform / cage / tower / shed / spectators mesh.
    const kit = new THREE.Mesh(platformGeometry(),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.12, flatShading: true }));
    kit.name = 'shark-feeding-kit';
    kit.frustumCulled = false;
    game.gfx.scene.add(kit);
    // Sharks: one InstancedMesh, grey backs via instance colour.
    this.sharks = new THREE.InstancedMesh(sharkGeometry(),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.05, flatShading: true }), N_SHARKS);
    this.sharks.name = 'shark-feeding-sharks';
    this.sharks.frustumCulled = false;
    this.sharks.visible = false;
    this.sharks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_SHARKS; i++) this.sharks.setColorAt(i, this.tmpColor.setHSL(0.55, 0.12, 0.36 + i * 0.05));
    if (this.sharks.instanceColor) this.sharks.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.sharks);
    // Splash rings: one InstancedMesh of flat rings.
    // shared flat rings (one draw for every ring in the city)
    this.rings = inst.batch('ringThin', N_RINGS, { color: 0xeaf6ff });
    this.rings.name = 'shark-feeding-rings';
    this.rings.visible = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
    for (let i = 0; i < N_RINGS; i++) this.rings.setMatrixAt(i, this.mat);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, visible: this.sharks.visible,
      sharks: N_SHARKS, fed: this.fed, diving: this.diving,
      bait: BAITS[this.bait], wanted: this.diving ? BAITS[this.seq[this.fed]] : null,
      hold: +this.hold.toFixed(2), tod: +this.game.gfx.timeOfDay.toFixed(2),
      dist: +Math.hypot(p.x - PX, p.z - PZ).toFixed(1),
    };
  }

  private inWindow(tod: number): boolean {
    return (tod >= 6 && tod < 10) || (tod >= 17 && tod < 20);
  }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }

  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }

  private spawnRing(x: number, z: number) {
    let idx = -1;
    for (let i = 0; i < N_RINGS; i++) if (this.ringAge[i] < 0) { idx = i; break; }
    if (idx < 0) idx = 0;
    this.ringX[idx] = x; this.ringZ[idx] = z; this.ringAge[idx] = 0;
  }

  private startDive() {
    const g = this.game;
    if (g.player.cash < 10) { this.toast('NEED 10 DOLLARS', 'The cage dive costs 10 dollars'); return; }
    g.bus.emit('cash', { amount: -10, reason: 'shark cage dive' });
    for (let i = 0; i < 6; i++) this.seq[i] = Math.floor(Math.random() * 3);
    this.diving = true; this.fed = 0; this.bait = 0; this.hold = 0;
    this.toast('CAGE DIVE', `Shark 1 wants ${BAITS[this.seq[0]]} - A/D pick bait, ${keyHint('E', true)}`);
  }

  private finishDive(paid: boolean) {
    this.diving = false; this.hold = 0;
    if (!paid) return;
    const reward = 200 + Math.floor(Math.random() * 251);
    this.game.bus.emit('cash', { amount: reward, reason: 'shark feeding dive' });
    this.toast('ALL 6 FED!', `Paid ${reward} dollars - the sharks are happy`);
  }

  private updateSharks(dt: number, t: number) {
    const g = this.game;
    for (let i = 0; i < N_SHARKS; i++) {
      if (this.pause[i] > 0) this.pause[i] -= dt;
      else this.phase[i] += this.speed[i] * dt;
      const cx = RINGS[i][0], cz = RINGS[i][1];
      const x = cx + Math.cos(this.phase[i]) * this.rx[i];
      const z = cz + Math.sin(this.phase[i]) * this.rz[i];
      const yaw = Math.atan2(-Math.sin(this.phase[i]) * this.rx[i], Math.cos(this.phase[i]) * this.rz[i]);
      const roll = -0.38 * Math.sin(this.phase[i] + Math.PI / 2) * (this.pause[i] > 0 ? 0.4 : 1);
      const y = this.waterY(x, z) - 1.1 + Math.sin(t * 1.1 + i * 2.1) * 0.35;
      this.euler.set(0, yaw, roll, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, y, z);
      this.scl.setScalar(this.scale[i]);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.sharks.setMatrixAt(i, this.mat);
    }
    this.sharks.instanceMatrix.needsUpdate = true;
    // Ambient splash rings as sharks roll through the surface.
    this.splashCd -= dt;
    if (this.splashCd <= 0) {
      this.splashCd = 1.6 + Math.random() * 1.4;
      const i = Math.floor(Math.random() * N_SHARKS);
      const x = RINGS[i][0] + Math.cos(this.phase[i]) * this.rx[i];
      const z = RINGS[i][1] + Math.sin(this.phase[i]) * this.rz[i];
      this.spawnRing(x, z);
      if (this.game.player.position.distanceTo(this.pos) < 600) {
        (g as any).fx?.emit?.('waterSplash', new THREE.Vector3(x, this.waterY(x, z) + 0.2, z), { intensity: 0.35 });
      }
    }
  }

  private updateRings(dt: number) {
    let any = false;
    for (let i = 0; i < N_RINGS; i++) {
      if (this.ringAge[i] < 0) continue;
      this.ringAge[i] += dt;
      const k = this.ringAge[i] / 1.4;
      if (k >= 1) {
        this.ringAge[i] = -1;
        this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
        this.rings.setMatrixAt(i, this.mat);
        continue;
      }
      any = true;
      const r = 0.8 + k * 5.2;
      this.mat.makeScale(r, 1, r).setPosition(this.ringX[i], this.waterY(this.ringX[i], this.ringZ[i]) + 0.08, this.ringZ[i]);
      this.rings.setMatrixAt(i, this.mat);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    this.rings.visible = any;
  }

  private updateDive(dt: number) {
    const g = this.game, inp = g.input;
    if (inp.pressed('KeyA')) { this.bait = (this.bait + 2) % 3; this.toast('BAIT', BAITS[this.bait]); }
    if (inp.pressed('KeyD')) { this.bait = (this.bait + 1) % 3; this.toast('BAIT', BAITS[this.bait]); }
    if (!inp.down('KeyE')) { this.hold = 0; return; }
    this.hold += dt;
    if (this.hold < 2) return;
    this.hold = 0;
    if (this.bait === this.seq[this.fed]) {
      const cx = RINGS[this.fed % 3][0], cz = RINGS[this.fed % 3][1];
      this.spawnRing(cx, cz);
      this.fed++;
      if (this.fed >= 6) { this.finishDive(true); return; }
      this.toast(`SHARK FED ${this.fed}/6`, `Next shark wants ${BAITS[this.seq[this.fed]]}`);
    } else {
      // Wrong bait resets this shark: the current shark is unfed again.
      this.pause[this.fed % 3] = 3;
      this.toast('WRONG BAIT!', `That shark wanted ${BAITS[this.seq[this.fed]]} - try again`);
    }
  }

  private onInteract() {
    const g = this.game, p = g.player.position;
    if (g.player.vehicle || g.dead) return;
    const dShed = Math.hypot(p.x - (PX + 10), p.z - (PZ - 6));
    if (dShed < 4.5) {
      if (this.baitCd > 0) { this.toast('BAIT BOX ON COOLDOWN', 'Come back in a few seconds'); return; }
      if (g.player.cash < 5) { this.toast('NEED 5 DOLLARS', 'A bait box costs 5 dollars'); return; }
      g.bus.emit('cash', { amount: -5, reason: 'bait box' });
      g.player.health = Math.min((g.player as any).maxHealth ?? 100, g.player.health + 10);
      this.baitCd = 30;
      this.toast('BAIT BOX', '+10 health - skipjack, squid and octopus');
      return;
    }
    if (Math.hypot(p.x - PX, p.z - PZ) > 5) return;
    if (this.diving) return;
    if (!this.inWindow(g.gfx.timeOfDay)) {
      this.toast('SHARK FEEDING CLOSED', 'Open 06:00-10:00 and 17:00-20:00');
      return;
    }
    this.startDive();
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const dist = Math.hypot(p.x - PX, p.z - PZ);
    this.baitCd = Math.max(0, this.baitCd - dt);
    if (this.diving && (dist > 8 || !this.inWindow(g.gfx.timeOfDay))) {
      this.diving = false; this.hold = 0;
      this.toast('DIVE ABORTED', 'You drifted away from the platform');
    }
    if (this.diving) this.updateDive(dt);
    if (!g.player.vehicle && !g.dead) {
      const say = (g as any).interact;
      if (this.diving) say?.line?.('Hold out the bait', 2);
      else if (Math.hypot(p.x - (PX + 10), p.z - (PZ - 6)) < 4.5) say?.line?.('Bait box, 5 dollars, +10 health');
      else if (dist <= 5 && this.inWindow(g.gfx.timeOfDay)) say?.line?.('Cage dive, 10 dollars');
    }
    if (g.input.pressed('KeyE')) this.onInteract();
    const near = dist <= MAX_DIST && this.inWindow(g.gfx.timeOfDay);
    if (near !== this.wasActive) {
      this.wasActive = near;
      if (near) this.toast('SHARK FEEDING STATION', `${keyHintCap()} at the platform for a 10 dollar cage dive`);
    }
    if (!near) {
      this.sharks.visible = false; this.rings.visible = false;
      return;
    }
    this.sharks.visible = true;
    this.updateSharks(dt, g.time);
    this.updateRings(dt);
  }
}
