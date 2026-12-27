/**
 * S237 — The pelican and otter colony. Two sea-otter rafts (6 otters each)
 * drift with the current off the pier at (262, 720) and (320, 760): on
 * 20 s cycles they groom on the surface, dive and resurface. 18 pelicans
 * perch three to a post on 6 mooring posts, take off in pairs to circle
 * the beach, then land again. 4 herons wade the shoreline at (262, 560).
 * Use the prompt near a raft (5 dollars) to feed it: one otter settles beside
 * you for 2 minutes, healing 5 HP and barking when wanted rises; 3 feeds
 * in a day pay a 25 dollar wildlife bonus. Use the prompt under a flying pair
 * to scatter them. Daytime only (07:00-19:00). Three InstancedMeshes for
 * the animals plus one merged post kit; no per-frame allocations.
 */
import * as THREE from 'three';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const N_OTTER = 12, N_PELICAN = 18, N_HERON = 4;
const START = 7, END = 19, MAX_DIST = 600;
const CX = 285, CZ = 715;
const RAFTS: [number, number][] = [[262, 720], [320, 760]];
const PERCHES: [number, number][] = [[238, 705], [286, 728], [252, 758], [308, 748], [318, 694], [214, 612]];
const HERON_SPOTS: [number, number][] = [[250, 556], [262, 548], [274, 564], [256, 570]];
const FEED_COST = 5, BONUS_PAY = 25, FOLLOW_SECS = 120, HEAL_EVERY = 120;
const SEA_FALLBACK = -0.6;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Sea otter, +Z forward: plump body, head, muzzle, ears, tail, front paws. Coat from instanceColor. */
function otterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.24, 0.19, 0.58); body.translate(0, 0.18, 0);
  parts.push(tint(flat(body), 0xffffff));
  const belly = new THREE.SphereGeometry(1, 10, 8); belly.scale(0.22, 0.16, 0.52); belly.translate(0, 0.13, 0.03);
  parts.push(tint(flat(belly), 0xe8ddc8));
  const head = new THREE.SphereGeometry(0.17, 11, 8); head.translate(0, 0.30, 0.52);
  parts.push(tint(flat(head), 0xf2ead8));
  const muzzle = new THREE.SphereGeometry(0.10, 9, 7); muzzle.scale(1, 0.75, 1.1); muzzle.translate(0, 0.27, 0.67);
  parts.push(tint(flat(muzzle), 0xd8c8a8));
  for (const s of [-1, 1]) {
    const ear = new THREE.SphereGeometry(0.05, 7, 6); ear.translate(s * 0.11, 0.42, 0.48);
    parts.push(tint(flat(ear), 0xffffff));
    const paw = new THREE.BoxGeometry(0.10, 0.06, 0.20); paw.translate(s * 0.14, 0.06, 0.42);
    parts.push(tint(flat(paw), 0xd8c8a8));
  }
  const tail = new THREE.CylinderGeometry(0.05, 0.09, 0.42, 7); tail.rotateX(Math.PI / 2 - 0.25); tail.translate(0, 0.20, -0.62);
  parts.push(tint(flat(tail), 0xffffff));
  return mergeGeometries(parts, false)!;
}

/** Pelican, +Z forward: plump body, long beak with hanging pouch, head, neck, folded wings. */
function pelicanGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 14, 10); body.scale(0.36, 0.33, 0.98); body.translate(0, 0.75, 0);
  parts.push(tint(flat(body), 0xffffff));
  const breast = new THREE.SphereGeometry(1, 12, 8); breast.scale(0.34, 0.30, 0.8); breast.translate(0, 0.66, 0.22);
  parts.push(tint(flat(breast), 0xf6f2e8));
  const neck = new THREE.CylinderGeometry(0.10, 0.15, 0.55, 8); neck.rotateX(0.35); neck.translate(0, 1.08, 0.62);
  parts.push(tint(flat(neck), 0xffffff));
  const head = new THREE.SphereGeometry(0.20, 11, 8); head.translate(0, 1.32, 0.78);
  parts.push(tint(flat(head), 0xffffff));
  const beak = new THREE.ConeGeometry(0.09, 1.15, 7); beak.scale(1, 1, 0.55); beak.rotateX(Math.PI / 2); beak.translate(0, 1.30, 1.45);
  parts.push(tint(flat(beak), 0xff9a2e));
  const pouch = new THREE.BoxGeometry(0.16, 0.26, 0.62); pouch.translate(0, 1.10, 1.30);
  parts.push(tint(flat(pouch), 0xffb04a));
  for (const s of [-1, 1]) {
    const wing = new THREE.BoxGeometry(1.05, 0.06, 0.42); wing.rotateZ(s * 0.22); wing.translate(s * 0.52, 0.82, -0.1);
    parts.push(tint(flat(wing), 0xe8e4da));
    const leg = new THREE.CylinderGeometry(0.035, 0.035, 0.55, 6); leg.translate(s * 0.13, 0.27, 0.1);
    parts.push(tint(flat(leg), 0x8a6a3a));
  }
  return mergeGeometries(parts, false)!;
}

/** Heron, +Z forward: grey body, S-curved neck, dagger beak, long wading legs. */
function heronGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.28, 0.25, 0.62); body.translate(0, 0.95, 0);
  parts.push(tint(flat(body), 0xffffff));
  const neck = new THREE.CylinderGeometry(0.05, 0.08, 0.85, 7); neck.rotateX(-0.5); neck.translate(0, 1.32, 0.42);
  parts.push(tint(flat(neck), 0xffffff));
  const head = new THREE.SphereGeometry(0.11, 9, 7); head.translate(0, 1.68, 0.66);
  parts.push(tint(flat(head), 0xffffff));
  const beak = new THREE.ConeGeometry(0.035, 0.42, 6); beak.rotateX(Math.PI / 2); beak.translate(0, 1.68, 0.95);
  parts.push(tint(flat(beak), 0xffc23e));
  for (const s of [-1, 1]) {
    const wing = new THREE.BoxGeometry(0.10, 0.30, 0.55); wing.translate(s * 0.28, 1.02, -0.05);
    parts.push(tint(flat(wing), 0xd8d8dc));
    const leg = new THREE.CylinderGeometry(0.03, 0.03, 0.85, 6); leg.translate(s * 0.10, 0.42, 0.05);
    parts.push(tint(flat(leg), 0x4a4a48));
  }
  return mergeGeometries(parts, false)!;
}

export class OtterColony implements System {
  readonly position = new THREE.Vector3(262, 0, 720);
  private otters!: THREE.InstancedMesh;
  private pelicans!: THREE.InstancedMesh;
  private herons!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private hint: HTMLDivElement;
  private oPhase = new Float32Array(N_OTTER); private oOffX = new Float32Array(N_OTTER); private oOffZ = new Float32Array(N_OTTER);
  private oYaw = new Float32Array(N_OTTER); private oScale = new Float32Array(N_OTTER);
  private pPerch = new Uint8Array(N_PELICAN); private pState = new Uint8Array(N_PELICAN); // 0 perched, 1 takeoff, 2 circling, 3 landing
  private pTimer = new Float32Array(N_PELICAN); private pAngle = new Float32Array(N_PELICAN); private pScat = new Float32Array(N_PELICAN);
  private hX = new Float32Array(N_HERON); private hZ = new Float32Array(N_HERON); private hYaw = new Float32Array(N_HERON);
  private hTimer = new Float32Array(N_HERON); private hTx = new Float32Array(N_HERON); private hTz = new Float32Array(N_HERON);
  private fed = -1; private fedUntil = 0; private healNext = 0; private healCd = 0;
  private feedsToday = 0; private bonusGiven = false; private lastDayKey = -1; private otterCd = 0;
  private announced = false; private wasActive = false; private waterY0 = SEA_FALLBACK;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private r0v = new THREE.Vector3(); private r1v = new THREE.Vector3(); private placePos = new THREE.Vector3();
  private scl = new THREE.Vector3(); private tmp = new THREE.Color();
  private popRaft = -1; private popUntil = 0;

  constructor(private game: Game) {
    (game as any).otters = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = game.city.waterLevel(CX, CZ); if (y !== null && Number.isFinite(y)) this.waterY0 = y; } catch { /* sea fallback */ }
    const rng = mulberry32(237237);
    const otterMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0 });
    this.otters = new THREE.InstancedMesh(otterGeometry(), otterMat, N_OTTER);
    this.otters.name = 'otter-raft'; this.otters.frustumCulled = false; this.otters.visible = false;
    this.otters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_OTTER; i++) {
      const a = (i % 6) * 1.047 + (i >= 6 ? 0.52 : 0), r = 1.1 + (i % 2) * 1.5;
      this.oOffX[i] = Math.cos(a) * r; this.oOffZ[i] = Math.sin(a) * r;
      this.oPhase[i] = rng(); this.oYaw[i] = rng() * Math.PI * 2; this.oScale[i] = 0.85 + rng() * 0.3;
      this.tmp.setHSL(0.08 + rng() * 0.03, 0.35 + rng() * 0.25, 0.38 + rng() * 0.18);
      this.otters.setColorAt(i, this.tmp);
    }
    if (this.otters.instanceColor) this.otters.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.otters);
    const pelMat = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0 });
    this.pelicans = new THREE.InstancedMesh(pelicanGeometry(), pelMat, N_PELICAN);
    this.pelicans.name = 'pelican-flock'; this.pelicans.frustumCulled = false; this.pelicans.visible = false;
    this.pelicans.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_PELICAN; i++) {
      this.pPerch[i] = Math.floor(i / 3); this.pState[i] = 0;
      this.pTimer[i] = 6 + rng() * 20 + Math.floor(i / 2) * 3; this.pAngle[i] = rng() * Math.PI * 2;
      this.tmp.setHSL(0.1, 0.08 + rng() * 0.1, 0.82 + rng() * 0.14);
      this.pelicans.setColorAt(i, this.tmp);
    }
    if (this.pelicans.instanceColor) this.pelicans.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.pelicans);
    this.herons = new THREE.InstancedMesh(heronGeometry(), mats.std({ vertexColors: true, roughness: 0.8, metalness: 0 }), N_HERON);
    this.herons.name = 'shoreline-herons'; this.herons.frustumCulled = false; this.herons.visible = false;
    this.herons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_HERON; i++) {
      this.hX[i] = HERON_SPOTS[i][0]; this.hZ[i] = HERON_SPOTS[i][1];
      this.hTx[i] = this.hX[i]; this.hTz[i] = this.hZ[i]; this.hTimer[i] = rng() * 6;
      this.tmp.setHSL(0.58 + rng() * 0.08, 0.2 + rng() * 0.15, 0.6 + rng() * 0.15);
      this.herons.setColorAt(i, this.tmp);
    }
    if (this.herons.instanceColor) this.herons.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.herons);
    this.buildKit();
    game.bus.on('wantedChanged', (e) => {
      if (e.level > 0 && this.fed >= 0 && this.game.time < this.fedUntil && this.otterCd <= 0) {
        this.otterCd = 3;
        const p = this.game.player.position;
        game.bus.emit('bark', { text: 'CHIRP! CHIRP!', position: new THREE.Vector3(p.x, p.y + 1, p.z), kind: 'otter' });
      }
    });
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, visible: this.otters.visible,
      otters: N_OTTER, pelicans: N_PELICAN, herons: N_HERON,
      fed: this.fed >= 0 && this.game.time < this.fedUntil, fedIndex: this.fed,
      feedsToday: this.feedsToday, following: this.fed >= 0 && this.game.time < this.fedUntil,
      flying: this.pState.reduce((n, s) => n + (s !== 0 ? 1 : 0), 0),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
    };
  }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea */ }
    return this.waterY0;
  }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  /** Raft centre after current drift (amplitude 20 m). */
  private raftPos(raft: number, t: number, out: THREE.Vector3): THREE.Vector3 {
    const d = Math.sin(t * 0.045 + raft * 2.4) * 20;
    out.set(RAFTS[raft][0] + d * 0.9, 0, RAFTS[raft][1] + d * 0.42);
    return out;
  }
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [px, pz] of PERCHES) {
      const wy = this.waterY(px, pz);
      const post = new THREE.CylinderGeometry(0.22, 0.28, 2.6, 9); post.translate(px, wy + 1.1, pz);
      parts.push(tint(flat(post), 0x6a5238));
      const top = new THREE.CylinderGeometry(0.55, 0.55, 0.18, 10); top.translate(px, wy + 2.45, pz);
      parts.push(tint(flat(top), 0x8a6f4a));
      const ring = new THREE.TorusGeometry(0.42, 0.05, 7, 14); ring.rotateX(Math.PI / 2); ring.translate(px, wy + 2.6, pz);
      parts.push(tint(flat(ring), 0xffd23e));
      const buoy = new THREE.SphereGeometry(0.5, 10, 7); buoy.scale(1, 0.7, 1); buoy.translate(px + 1.6, wy + 0.2, pz + 1.1);
      parts.push(tint(flat(buoy), 0xe25822));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'otter-perch-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  private place(mesh: THREE.InstancedMesh, idx: number, x: number, y: number, z: number, pitch: number, yaw: number, roll: number, s: number) {
    this.euler.set(pitch, yaw, roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.placePos.set(x, y, z);
    this.scl.setScalar(s);
    this.mat.compose(this.placePos, this.quat, this.scl);
    mesh.setMatrixAt(idx, this.mat);
  }

  private updateOtters(dt: number, t: number, p: THREE.Vector3) {
    const r0 = this.raftPos(0, t, this.r0v), r1 = this.raftPos(1, t, this.r1v);
    for (let i = 0; i < N_OTTER; i++) {
      const raft = i < 6 ? 0 : 1;
      const base = raft === 0 ? r0 : r1;
      const wx = base.x + this.oOffX[i], wz = base.z + this.oOffZ[i];
      const wy = this.waterY(wx, wz);
      if (this.fed === i && t < this.fedUntil) {
        // Follow beside the player, on the water or the shore.
        const tx = p.x - Math.sin(this.game.player.facing) * 3.2;
        const tz = p.z - Math.cos(this.game.player.facing) * 3.2;
        const dx = tx - wx, dz = tz - wz, d = Math.hypot(dx, dz);
        let x = wx, z = wz;
        if (d > 0.5) { const step = Math.min(d, 3.4 * dt); x += (dx / d) * step; z += (dz / d) * step; }
        this.oYaw[i] += Math.atan2(Math.sin(Math.atan2(dx, dz) - this.oYaw[i]), Math.cos(Math.atan2(dx, dz) - this.oYaw[i])) * Math.min(1, 5 * dt);
        const gy = Math.max(this.waterY(x, z), Math.min(this.groundY(x, z), this.waterY(x, z) + 0.4));
        this.place(this.otters, i, x, gy + 0.05 + Math.sin(t * 3 + this.oPhase[i] * 9) * 0.05, z, Math.abs(Math.sin(t * 4 + this.oPhase[i] * 9)) * 0.15, this.oYaw[i], Math.sin(t * 2 + this.oPhase[i] * 9) * 0.08, this.oScale[i]);
        continue;
      }
      // 20 s dive cycle: surface / groom, dive, hidden, resurface.
      const u = ((t / 20) + this.oPhase[i]) % 1;
      const popped = raft === this.popRaft && t < this.popUntil;
      let yOff = 0, pitch = 0, roll = 0;
      if (popped || u < 0.55) {
        yOff = Math.sin(t * 1.8 + this.oPhase[i] * 9) * 0.08;
        roll = Math.sin(t * 0.7 + this.oPhase[i] * 9) > 0.92 ? Math.sin(t * 6) * 0.5 : Math.sin(t * 1.3 + this.oPhase[i] * 9) * 0.07;
        pitch = Math.sin(t * 1.1 + this.oPhase[i] * 9) * 0.1;
      } else if (u < 0.72) { const k = (u - 0.55) / 0.17; yOff = -k * k * 1.3; pitch = -0.35 * k; }
      else if (u < 0.93) { yOff = -1.35; }
      else { const k = (u - 0.93) / 0.07; yOff = -1.35 * (1 - k); pitch = 0.3 * (1 - k); }
      this.place(this.otters, i, wx + Math.sin(t * 0.4 + this.oPhase[i] * 9) * 0.4, wy + yOff + 0.02, wz + Math.cos(t * 0.33 + this.oPhase[i] * 9) * 0.4, pitch, this.oYaw[i] + Math.sin(t * 0.25 + this.oPhase[i] * 9) * 0.4, roll, this.oScale[i]);
    }
    this.otters.instanceMatrix.needsUpdate = true;
    if (this.fed >= 0 && t < this.fedUntil && Math.hypot(p.x - r0.x, p.z - r0.z) < 4) this.position.set(r0.x, this.waterY(r0.x, r0.z) + 0.3, r0.z);
  }

  private updatePelicans(dt: number, t: number, p: THREE.Vector3) {
    for (let i = 0; i < N_PELICAN; i++) {
      const perch = PERCHES[this.pPerch[i]];
      const pw = this.waterY(perch[0], perch[1]);
      const slot = i % 3;
      const px = perch[0] + (slot - 1) * 0.75, pz = perch[1] + (slot % 2 === 0 ? -0.3 : 0.3);
      if (this.pState[i] === 0) {
        this.pTimer[i] -= dt;
        const preen = Math.sin(t * 1.4 + i * 1.7) > 0.93 ? 0.35 : 0;
        this.place(this.pelicans, i, px, pw + 2.55 + Math.sin(t * 2 + i) * 0.03, pz, preen, Math.sin(t * 0.3 + i) * 0.5, 0, 1);
        if (this.pTimer[i] <= 0) {
          const mate = i ^ 1;
          if (this.pState[mate] === 0 && Math.floor(mate / 2) === Math.floor(i / 2)) {
            this.pState[i] = 1; this.pState[mate] = 1; this.pTimer[i] = this.pTimer[mate] = 0;
            this.pAngle[i] = t * 0.9 + i; this.pAngle[mate] = this.pAngle[i] + 0.08;
          } else this.pTimer[i] = 3 + Math.random() * 6;
        }
        continue;
      }
      const pair = Math.floor(i / 2);
      const rad = 42 + pair * 3 - (this.pScat[i] > 0 ? 8 : 0);
      const angSpeed = (this.pScat[i] > 0 ? 0.55 : 0.34) * (i % 2 === 0 ? 1 : 1);
      if (this.pState[i] === 1) { // climb out from the perch over 2 s
        this.pTimer[i] += dt;
        const k = Math.min(1, this.pTimer[i] / 2);
        const cx = 262 + Math.cos(this.pAngle[i]) * rad, cz = 660 + Math.sin(this.pAngle[i]) * rad;
        const x = px + (cx - px) * k, z = pz + (cz - pz) * k, y = pw + 2.55 + (16 + Math.sin(t * 1.3 + i) * 2 - (pw + 2.55)) * k;
        this.place(this.pelicans, i, x, y, z, -0.35 * (1 - k), Math.atan2(cx - px, cz - pz), Math.sin(t * 8 + i) * 0.12, 1);
        if (k >= 1) { this.pState[i] = 2; this.pTimer[i] = 0; }
        continue;
      }
      if (this.pState[i] === 2) { // circle the beach
        this.pTimer[i] += dt;
        this.pScat[i] = Math.max(0, this.pScat[i] - dt);
        this.pAngle[i] += angSpeed * dt;
        const x = 262 + Math.cos(this.pAngle[i]) * rad + (i % 2 ? 2.5 : -2.5);
        const z = 660 + Math.sin(this.pAngle[i]) * rad;
        const y = 16 + Math.sin(t * 1.2 + i * 1.3) * 2.2;
        const yaw = Math.atan2(-Math.sin(this.pAngle[i]) * (i % 2 ? 1 : 1), Math.cos(this.pAngle[i]));
        this.place(this.pelicans, i, x, y, z, 0.12, yaw, Math.sin(t * 9 + i) * 0.14, 1);
        if (this.pTimer[i] >= 12) { this.pState[i] = 3; this.pTimer[i] = 0; }
        continue;
      }
      // landing back on the perch
      this.pTimer[i] += dt;
      const k = Math.min(1, this.pTimer[i] / 2);
      const cx = 262 + Math.cos(this.pAngle[i]) * rad, cz = 660 + Math.sin(this.pAngle[i]) * rad;
      const x = cx + (px - cx) * k, z = cz + (pz - cz) * k, y = 16 + (pw + 2.55 - 16) * k;
      this.place(this.pelicans, i, x, y, z, 0.3 * k, Math.atan2(px - cx, pz - cz), 0, 1);
      if (k >= 1) { this.pState[i] = 0; this.pTimer[i] = 14 + Math.random() * 18 + pair * 2; }
    }
    this.pelicans.instanceMatrix.needsUpdate = true;
  }

  private updateHerons(dt: number, t: number, p: THREE.Vector3) {
    for (let i = 0; i < N_HERON; i++) {
      const nearPlayer = Math.hypot(p.x - this.hX[i], p.z - this.hZ[i]) < 6;
      this.hTimer[i] -= dt;
      if (this.hTimer[i] <= 0) {
        this.hTimer[i] = 5 + Math.random() * 6;
        if (nearPlayer) { this.hTx[i] = this.hX[i] + (this.hX[i] > p.x ? 2 : -2); this.hTz[i] = this.hZ[i]; }
        else { this.hTx[i] = HERON_SPOTS[i][0] + (Math.random() - 0.5) * 7; this.hTz[i] = HERON_SPOTS[i][1] + (Math.random() - 0.5) * 6; }
      }
      const dx = this.hTx[i] - this.hX[i], dz = this.hTz[i] - this.hZ[i], d = Math.hypot(dx, dz);
      let pitch = 0;
      if (d > 0.3 && !nearPlayer) {
        const step = Math.min(d, 0.7 * dt);
        this.hX[i] += (dx / d) * step; this.hZ[i] += (dz / d) * step;
        const want = Math.atan2(dx, dz);
        this.hYaw[i] += Math.atan2(Math.sin(want - this.hYaw[i]), Math.cos(want - this.hYaw[i])) * Math.min(1, 4 * dt);
        pitch = 0.12;
      } else if (nearPlayer) pitch = -0.2; // freezes, neck back
      else pitch = Math.sin(t * 0.8 + i * 2) * 0.18; // idle neck sway
      const gy = Math.max(this.groundY(this.hX[i], this.hZ[i]), this.waterY(this.hX[i], this.hZ[i]) - 0.3);
      this.place(this.herons, i, this.hX[i], gy + 0.05, this.hZ[i], pitch, this.hYaw[i], Math.sin(t * 0.5 + i) * 0.05, 1);
    }
    this.herons.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    this.otterCd = Math.max(0, this.otterCd - dt);
    this.healCd = Math.max(0, this.healCd - dt);
    // Day rollover resets the feed count.
    const dayKey = Math.floor(t / 86400);
    if (dayKey !== this.lastDayKey) { this.lastDayKey = dayKey; this.feedsToday = 0; this.bonusGiven = false; }
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const day = g.gfx.timeOfDay >= START && g.gfx.timeOfDay < END;
    const visible = day && dist <= MAX_DIST;
    this.otters.visible = this.pelicans.visible = this.herons.visible = this.kit.visible = visible;
    if (!visible) { this.wasActive = false; this.hint.style.opacity = '0'; return; }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'OTTER COLONY', small: `${keyHintCap()} near a raft for 5 dollars of fish` }); }
    }
    if (this.fed >= 0 && t >= this.fedUntil) this.fed = -1;
    // Heal while the fed otter stays beside the player (once per 2 minutes).
    if (this.fed >= 0 && this.healCd <= 0 && !g.player.vehicle) {
      this.healCd = HEAL_EVERY;
      if (g.player.health < 100) { g.player.health = Math.min(100, g.player.health + 5); g.bus.emit('toast', { big: 'OTTER CARE', small: '+5 health from your otter friend' }); }
    }
    // Prompt interactions: scatter a flying pair, else feed a raft.
    const r0 = this.raftPos(0, t, this.r0v), r1 = this.raftPos(1, t, this.r1v);
    let raftNear = -1;
    if (!g.player.vehicle) {
      if (Math.hypot(p.x - r0.x, p.z - r0.z) <= 12) raftNear = 0;
      else if (Math.hypot(p.x - r1.x, p.z - r1.z) <= 12) raftNear = 1;
    }
    let flyingNear = false;
    if (!g.player.vehicle) for (let i = 0; i < N_PELICAN; i++) {
      if (this.pState[i] === 2 && Math.hypot(p.x - (262 + Math.cos(this.pAngle[i]) * 42), p.z - (660 + Math.sin(this.pAngle[i]) * 42)) < 12) { flyingNear = true; break; }
    }
    const action = flyingNear ? `${keyHint()} — Scatter the pelican pair!` : raftNear >= 0 ? `${keyHint()} — Feed the otters · ${FEED_COST} dollars` : '';
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle) {
      if (flyingNear) {
        for (let i = 0; i < N_PELICAN; i++) if (this.pState[i] === 2) this.pScat[i] = 3;
        g.shake += 0.02;
        g.bus.emit('bark', { text: 'SQUAWK!', position: new THREE.Vector3(p.x, p.y + 1, p.z), kind: 'pelican' });
        g.bus.emit('toast', { big: 'SCATTERED!', small: 'The pelican pair veers off in a panic' });
      } else if (raftNear >= 0) {
        if (g.player.cash < FEED_COST) g.bus.emit('toast', { big: 'NO FISH', small: `Feeding the otters costs ${FEED_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -FEED_COST, reason: 'otter fish' });
          this.feedsToday++;
          const first = raftNear * 6;
          this.fed = first; this.fedUntil = t + FOLLOW_SECS; this.healCd = 0;
          this.popRaft = raftNear; this.popUntil = t + 8;
          g.bus.emit('toast', { big: 'FED!', small: 'An otter settles beside you for 2 minutes' });
          if (this.feedsToday >= 3 && !this.bonusGiven) {
            this.bonusGiven = true;
            g.bus.emit('cash', { amount: BONUS_PAY, reason: 'wildlife bonus' });
            g.bus.emit('toast', { big: 'WILDLIFE BONUS', small: `+${BONUS_PAY} dollars — three feeds today` });
          }
        }
      }
    }
    this.updateOtters(dt, t, p);
    this.updatePelicans(dt, t, p);
    this.updateHerons(dt, t, p);
  }
}
