import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

// Harbour Seal Relay (S1413): throw, wait, seal. The fun is an arc you cannot
// force - throw a ball at a seal, but only a seal that is WATCHING takes it.
// Rings / orbs above each seal show its mood on a 1 Hz check: green = watching,
// amber = ignoring, grey = resting. Catch all 5 seals before the 3 minutes run
// out: a catch pays PAY.petty, a miss costs 10 seconds, all five pay PAY.gig.
// Two ignored throws in a row sends a seal to rest for 15 seconds.
// The pool sits on the park lawn at (-184,-186): dry land, so the feature
// builds its own small quay pool;
// game.feature('Boats') water APIs are probed first and only used when the
// spot really is water. Show spot (12:00): -184,2,-175,12,-184,1,-186 -
// 11 m north of the pool, looking south at the pool centre.
const CX = -184, CZ = -186;
const NEAR = 260;
const RUN_S = 180, MISS_S = 10, IDLE_S = 15;
const OPEN_H = 9, CLOSE_H = 17;
const THROW_R = 12, FLIGHT_S = 0.65;
const START = { x: CX + 12, z: CZ - 12 };
const SEAL_X = [CX - 3, CX - 1.5, CX, CX + 1.5, CX + 3];
const SEAL_Z = [CZ - 5.5, CZ - 2.75, CZ, CZ + 2.75, CZ + 5.5];

type SealState = 'watch' | 'ignore' | 'idle' | 'done';

interface Seal {
  mesh: THREE.Mesh;
  x: number; z: number;
  phase: number;
  state: SealState;
  idleT: number;
  ignores: number;
  yaw: number;
  ring: InstHandle;
  orb: InstHandle;
}

const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function lerpAngle(a: number, b: number, t: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * Math.min(1, t);
}

export class HarbourSealRelay implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private startRing: InstHandle | null = null;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private caught = 0;
  private hzAcc = 0;
  private groundY = 0.18;
  private waterY = 0.5;
  private waterSource: 'pool' | 'sea' = 'pool';
  private seals: Seal[] = [];
  private sealGeo: THREE.BufferGeometry | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private waterMat: THREE.MeshStandardMaterial | null = null;
  private ball: THREE.Mesh | null = null;
  private flying = false;
  private flightT = 0;
  private flightFrom = new THREE.Vector3();
  private flightTo = new THREE.Vector3();
  private flightSeal = -1;
  private flightWatching = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).harbourSealRelay = this;
    this.group.name = 'harbour-seal-relay';
    this.set.name = 'harbour-seal-relay-set';
    this.group.add(this.set);
    game.gfx.scene.add(this.group);
    this.probeWater();
    this.buildQuay();
    this.buildSeals();
    this.buildBall();
    this.startRing = inst.add('ring', { x: START.x, y: this.groundY + 0.05, z: START.z, scale: 2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'seals', name: 'SEAL RELAY', glyph: 'S', bg: '#2a7fb8',
        rows: () => [{
          t: 'Harbour Seal Relay',
          s: this.active ? `${this.caught}/5 caught - ${Math.ceil(this.timeLeft)}s left` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - 5 seals, ${PAY.gig} dollars gig` : `Opens ${OPEN_H}:00`),
          act: () => this.startRelay(false),
        }],
      });
    } catch { /* phone optional */ }
  }

  /** Boats / city water first, local quay pool as the fallback. */
  private probeWater() {
    try { void this.game.feature<any>('Boats'); } catch { /* Boats not streamed in */ }
    try {
      const y = this.game.city.heightAt(CX, CZ);
      if (Number.isFinite(y)) this.groundY = y;
    } catch { /* flat fallback */ }
    try {
      if (this.game.city.isWater(CX, CZ)) {
        const w = this.game.city.waterLevel(CX, CZ);
        if (w !== null && Number.isFinite(w)) { this.waterSource = 'sea'; this.waterY = w; return; }
      }
    } catch { /* dry land: keep the pool */ }
    this.waterY = this.groundY + 0.32;
  }

  private buildQuay() {
    const gy = this.groundY;
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    // pool floor + stone rim walls (9 m wide, 14 m long, north-south)
    box(9, 0.12, 14, CX, gy + 0.06, CZ, 0x1f3f3c);
    box(9.8, 0.55, 0.8, CX, gy + 0.28, CZ - 7.4, 0x9a938a);
    box(9.8, 0.55, 0.8, CX, gy + 0.28, CZ + 7.4, 0x9a938a);
    box(0.8, 0.55, 14, CX - 4.4, gy + 0.28, CZ, 0x9a938a);
    box(0.8, 0.55, 14, CX + 4.4, gy + 0.28, CZ, 0x9a938a);
    // throwing deck, planks + posts
    box(12, 0.25, 6, CX, gy + 0.12, CZ - 11, 0x6b4a2e);
    for (let i = 0; i < 3; i++) box(0.5, 1.1, 0.5, CX - 5 + i * 5, gy + 0.8, CZ - 13.5, 0x3b2a1c);
    box(12, 0.12, 0.18, CX, gy + 1.32, CZ - 13.5, 0x8a5a3a);
    // sign board, crates and a barrel stack
    box(0.35, 3.2, 0.35, CX - 4.5, gy + 1.6, CZ - 11, 0x3b2a1c);
    box(3.2, 1.4, 0.2, CX - 4.5, gy + 2.6, CZ - 11, 0x2a6f8a);
    box(1.6, 1.1, 1.6, CX + 4.5, gy + 0.55, CZ - 11, 0xc96a1e);
    box(1.6, 1.1, 1.6, CX + 4.5, gy + 1.7, CZ - 11, 0x2f7f4a);
    box(1.2, 1.2, 1.2, CX + 6.2, gy + 0.6, CZ - 11.5, 0x8a5a3a);
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    // shallow pool water, own material so it can shimmer
    this.waterMat = mats.unique({ color: 0x1f3f3c, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.72, emissive: 0x0a2a27, emissiveIntensity: 0.4 });
    this.waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(8, 13).rotateX(-Math.PI / 2), this.waterMat);
    this.waterMesh.position.set(CX, this.waterY, CZ);
    this.waterMesh.castShadow = false;
    this.waterMesh.userData.noBatch = true;
    this.set.add(this.waterMesh);
  }

  private buildSeals() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(paint(g, hex));
    const body = new THREE.SphereGeometry(1, 12, 8);
    body.scale(0.55, 0.35, 1.15); body.translate(0, 0.32, 0);
    push(body, 0x8a7a66);
    const head = new THREE.SphereGeometry(0.38, 12, 8);
    head.translate(0, 0.52, 1.15);
    push(head, 0x9a8a72);
    const snout = new THREE.SphereGeometry(0.18, 10, 8);
    snout.scale(1.2, 0.8, 1.2); snout.translate(0, 0.48, 1.52);
    push(snout, 0xd8cbb8);
    for (const s of [-1, 1]) {
      const flip = new THREE.BoxGeometry(0.85, 0.12, 0.4);
      flip.translate(s * 0.55, 0.28, 0.85);
      push(flip, 0x6e5f4d);
      const eye = new THREE.SphereGeometry(0.055, 8, 6);
      eye.translate(s * 0.16, 0.62, 1.42);
      push(eye, 0x141414);
    }
    const tail = new THREE.BoxGeometry(0.7, 0.12, 0.45);
    tail.translate(0, 0.34, -1.25);
    push(tail, 0x6e5f4d);
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.sealGeo = geo;
    const mat = mats.std({ vertexColors: true, roughness: 0.85 });
    for (let i = 0; i < SEAL_X.length; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false;
      mesh.userData.noBatch = true;
      this.set.add(mesh);
      const ring = inst.add('ring', { x: SEAL_X[i], y: this.waterY + 0.05, z: SEAL_Z[i], scale: 1.7, color: 0xffc833, owner: this.set });
      const orb = inst.add('orb', { x: SEAL_X[i], y: this.waterY + 1.1, z: SEAL_Z[i], scale: 0.22, color: 0xffc833, owner: this.set });
      this.seals.push({ mesh, x: SEAL_X[i], z: SEAL_Z[i], phase: i * 1.7, state: 'ignore', idleT: 0, ignores: 0, yaw: Math.PI, ring, orb });
      this.placeSeal(this.seals[i], 0);
    }
  }

  private buildBall() {
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 10), mats.std({ color: 0xffd23f, roughness: 0.45, emissive: 0x664400, emissiveIntensity: 0.5 }));
    this.ball.castShadow = false;
    this.ball.visible = false;
    this.ball.userData.noBatch = true;
    this.set.add(this.ball);
  }

  private placeSeal(s: Seal, t: number) {
    const drift = Math.sin(t * 0.4 + s.phase) * 0.9;
    const bob = Math.sin(t * 1.6 + s.phase * 2.1) * 0.06 + (s.state === 'done' ? Math.sin(t * 5 + s.phase) * 0.08 : 0);
    s.mesh.position.set(s.x + drift, this.waterY + 0.08 + bob, s.z);
    s.mesh.rotation.set(s.state === 'ignore' ? 0.32 : s.state === 'idle' ? 0.45 : -0.08, s.yaw, s.state === 'done' ? Math.sin(t * 5 + s.phase) * 0.12 : 0);
    s.orb.set(s.mesh.position.x, s.mesh.position.y + 0.95, s.mesh.position.z, 0.22);
    const col = s.state === 'watch' ? 0x3cdc5a : s.state === 'idle' || s.state === 'done' ? 0x8a8f96 : 0xffc833;
    s.ring.setColor(col);
    s.orb.setColor(col);
    s.orb.setVisible(s.state !== 'done');
    s.ring.setVisible(s.state !== 'done');
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  start() { this.startRelay(true); }

  private startRelay(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) {
      this.game.hud.toast('SEAL RELAY CLOSED', `The seals rest ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.set.visible = true;
    this.active = true;
    this.timeLeft = RUN_S;
    this.caught = 0;
    this.hzAcc = 0;
    this.flying = false;
    if (this.ball) this.ball.visible = false;
    for (const s of this.seals) { s.state = 'ignore'; s.idleT = 0; s.ignores = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-seal-relay', text: 'Seal Relay: catch all 5 watching seals' });
    this.game.hud.toast('SEAL RELAY', `Catch 5 seals in ${RUN_S}s - throw only at a green seal`);
    this.playSfx('bong_001.ogg');
  }

  private throwAt(i: number) {
    if (!this.active || this.flying || this.disposed) return;
    const s = this.seals[i];
    if (!s || s.state === 'done' || s.state === 'idle') return;
    const p = this.game.player.position;
    this.flightFrom.set(p.x, p.y + 1.6, p.z);
    this.flightTo.copy(s.mesh.position);
    this.flightT = 0;
    this.flightSeal = i;
    this.flightWatching = s.state === 'watch';
    this.flying = true;
    if (this.ball) { this.ball.visible = true; this.ball.position.copy(this.flightFrom); }
    this.playSfx('click_002.ogg');
  }

  private resolveThrow(i: number, watching: boolean) {
    const s = this.seals[i];
    if (!s || s.state === 'done') return;
    if (watching) {
      s.state = 'done'; s.ignores = 0;
      this.caught++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'harbour seal relay' });
      this.game.hud.toast('SEAL CAUGHT', `+${PAY.petty} dollars - ${this.caught}/5`);
      this.playSfx('confirmation_001.ogg');
      if (this.caught >= this.seals.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'harbour seal relay gig' });
        this.end(true, '');
      }
      return;
    }
    this.timeLeft = Math.max(0, this.timeLeft - MISS_S);
    s.ignores++;
    if (s.ignores >= 2) {
      s.state = 'idle'; s.idleT = IDLE_S; s.ignores = 0;
      this.game.hud.toast('SEAL RESTING', `That seal ignored you twice - it rests ${IDLE_S}s`);
    } else {
      this.game.hud.toast('SEAL IGNORED IT', `Missed - ${MISS_S} seconds gone, one more ignore and it rests`);
    }
    this.playSfx('error_001.ogg');
  }

  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.flying = false;
    if (this.ball) this.ball.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'harbour-seal-relay' });
    if (win) this.game.hud.toast('GIG BANKED', `All 5 seals caught - +${PAY.gig} dollars`);
    else if (reason) this.game.hud.toast('RELAY FAILED', reason);
  }

  busy(): boolean { return this.active; }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  /** 1 Hz: each seal picks whether it is watching or ignoring (R14). */
  private watchTick() {
    const p = this.game.player.position;
    for (const s of this.seals) {
      if (s.state === 'done' || s.state === 'idle') continue;
      const d2 = (p.x - s.x) * (p.x - s.x) + (p.z - s.z) * (p.z - s.z);
      const pWatch = d2 < 14 * 14 ? 0.62 : 0.42;
      s.state = Math.random() < pWatch ? 'watch' : 'ignore';
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    const t = this.game.time;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    // resting seals wake up again
    for (const s of this.seals) {
      if (s.state === 'idle' && this.active) {
        s.idleT -= d;
        if (s.idleT <= 0) { s.state = 'ignore'; s.ignores = 0; }
      }
    }

    // 1 Hz watch check
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (!this.game.player.vehicle) this.watchTick();
    }

    // seals face the player when watching, drift and bob in the pool
    for (const s of this.seals) {
      const want = s.state === 'watch' ? Math.atan2(p.x - s.x, p.z - s.z) : Math.PI;
      s.yaw = lerpAngle(s.yaw, want, d * 3);
      this.placeSeal(s, t);
    }

    // ball flight
    if (this.flying && this.ball) {
      this.flightT += d / FLIGHT_S;
      const k = Math.min(1, this.flightT);
      this.ball.position.lerpVectors(this.flightFrom, this.flightTo, k);
      this.ball.position.y += Math.sin(k * Math.PI) * 2.4;
      if (k >= 1) {
        this.flying = false;
        this.ball.visible = false;
        if (this.active) this.resolveThrow(this.flightSeal, this.flightWatching);
      }
    }

    if (this.waterMat) this.waterMat.opacity = 0.68 + Math.sin(t * 1.3) * 0.05;

    // Idle: the ball rests on the throwing deck, visible with no run started.
    if (!this.active && !this.flying && this.ball) {
      this.ball.visible = true;
      this.ball.position.set(CX + 3, this.groundY + 0.55, CZ - 11);
    }

    if (this.active) {
      if (this.game.player.vehicle) { this.end(false, 'Get out of the vehicle to throw'); return; }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      // one blip: the nearest uncaught seal
      let best = -1, bestD = Infinity;
      for (let i = 0; i < this.seals.length; i++) {
        if (this.seals[i].state === 'done') continue;
        const dd = (p.x - this.seals[i].x) * (p.x - this.seals[i].x) + (p.z - this.seals[i].z) * (p.z - this.seals[i].z);
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        this.blip.x = this.seals[best].x; this.blip.z = this.seals[best].z;
        this.game.frameBlips.push(this.blip);
      }
      let watching = 0;
      for (const s of this.seals) if (s.state === 'watch') watching++;
      this.setHud(`SEAL RELAY ${this.caught}/5 - ${Math.ceil(this.timeLeft)}s - ${watching} seal${watching === 1 ? '' : 's'} watching`);
    } else {
      this.setHud(onFoot && this.near(START.x, START.z, 8)
        ? (this.isOpen() ? 'Harbour Seal Relay - catch 5 watching seals' : `Seal Relay opens ${OPEN_H}:00-${CLOSE_H}:00`)
        : '');
    }

    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function' || !onFoot) return;
    if (!this.active) {
      if (this.near(START.x, START.z, 5)) {
        inter.offer({
          id: 'harbour-seal-relay-start', x: START.x, y: 1, z: START.z, r: 5, priority: 4,
          label: this.isOpen() ? `Start Seal Relay - 5 seals, ${PAY.gig} dollars gig` : `Seal Relay opens ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.startRelay(false),
        });
      }
      return;
    }
    for (let i = 0; i < this.seals.length; i++) {
      const s = this.seals[i];
      if (s.state === 'done' || s.state === 'idle' || !this.near(s.x, s.z, THROW_R)) continue;
      inter.offer({
        id: `harbour-seal-relay-throw-${i}`, x: s.x, y: 1, z: s.z, r: THROW_R, priority: 5,
        label: s.state === 'watch' ? `Throw ball - seal ${i + 1} is WATCHING, +${PAY.petty} dollars` : `Throw ball - seal ${i + 1} is ignoring`,
        act: () => this.throwAt(i),
      });
    }
  }

  debug() {
    let watching = 0;
    for (const s of this.seals) if (s.state === 'watch') watching++;
    return {
      active: this.active, visible: this.group.visible, caught: this.caught,
      timeLeft: Math.ceil(this.timeLeft), open: this.isOpen(), watching,
      seals: this.seals.length, ballFlying: this.flying, water: this.waterSource,
      boatsPresent: Boolean(this.game.feature<any>('Boats')),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.flying = false;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing?.remove();
    this.startRing = null;
    for (const s of this.seals) { s.ring.remove(); s.orb.remove(); }
    this.seals.length = 0;
    if (this.waterMat) this.waterMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).harbourSealRelay;
  }
}
