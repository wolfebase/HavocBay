/**
 * S2011 — Summit Echo. Shout into Mount Havoc and the mountain answers:
 * a ring runs out over the summit plateau and comes back carrying one of
 * six hidden cache markers. Shout again before the first echo returns and
 * both voices scramble (-10 s). Wind over 7 m/s also costs 10 s.
 * Collect 4 returning caches in 4 minutes for PAY.gig. Hours 09:00-20:00,
 * on foot at the stall 12 m off the spiral road. Tap/keyboard via offers.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -820, CZ = -1060;
const OPEN = 9, CLOSE = 20;
const ROUND_T = 240, NEED = 4, MAX_R = 42, ECHO_SPEED = 19;
const WIND_LIMIT = 7;
const NEAR2 = 300 * 300;

const CACHE_OFF: ReadonlyArray<readonly [number, number]> = [
  [26, -18], [-30, -12], [12, 30], [-14, -34], [34, 14], [-36, 22],
];

const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class SummitEcho implements System {
  static anchor = { x: CX, z: CZ, r: 160 };

  private group = new THREE.Group();
  private rings!: InstBatch; // 0: echo, 1: stall pulse, 2..7: cache ground rings
  private orbs!: InstBatch; // 6 cache orbs
  private gy = 180;
  private disposed = false;

  private running = false;
  private timeLeft = 0;
  private collected = 0;
  private echoPhase: 'out' | 'back' | null = null;
  private echoT = 0;
  private echoR = 0;
  private echoTarget = -1;
  private revealed = -1; // cache index currently shown for collection
  private usedMask = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).summitEcho = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'summit-echo';
    this.group.userData.hero = true;
    this.group.position.set(0, 0, 0);
    game.gfx.scene.add(this.group);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);

    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-summit-echo') ?? '{}').best) || 0; } catch { /* first run */ }

    this.build();
    this.rings = inst.batch('ring', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.orbs = inst.batch('orb', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.hideCaches();
    this.rings.setMatrixAt(1, _m.makeTranslation(CX + 12, this.gy + 0.15, CZ));
    this.rings.setColorAt(1, _c.setHex(0x7fe8ff));
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 180;
  }

  private build() {
    const gy = this.gy, sx = CX + 12, sz = CZ; // shout stall, 12 m east of centre
    props.add(this.group, 'stall', { x: sx, y: gy, z: sz - 2, rotY: -Math.PI / 2, text: 'ECHO', color: 0x35c8e0 });
    props.add(this.group, 'lamp', { x: CX + 16, y: gy, z: CZ + 10, color: 0xffd27a });
    props.add(this.group, 'neon', { x: sx, y: gy + 4.2, z: sz - 6, rotY: -Math.PI / 2, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX - 4, y: gy, z: CZ + 12, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX + 18, y: gy, z: CZ - 8, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: CX - 10, y: gy, z: CZ - 12, rotY: 0.2, color: 0x35c8e0 });

    // Merged stone podium + cairn + rock ring around the stall.
    const parts: THREE.BufferGeometry[] = [];
    const podium = new THREE.CylinderGeometry(4.2, 4.8, 0.7, 12);
    parts.push(part(podium, sx, gy + 0.35, sz + 2, 0, 0x8b8f96));
    const step = new THREE.CylinderGeometry(3.2, 3.6, 0.5, 12);
    parts.push(part(step, sx, gy + 0.8, sz + 2, 0, 0x767c84));
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const r = 5.6 + (i % 2) * 0.8;
      const rock = new THREE.DodecahedronGeometry(0.7 + (i % 3) * 0.22, 0);
      parts.push(part(rock, sx + Math.cos(a) * r, gy + 0.4, sz + 2 + Math.sin(a) * r, a, i % 2 ? 0x6f747c : 0x9aa0a8));
    }
    let cairnY = gy + 1.1;
    for (let i = 0; i < 4; i++) {
      const s = 1.15 - i * 0.22;
      const rock = new THREE.DodecahedronGeometry(s, 0);
      parts.push(part(rock, sx + (i % 2 ? 0.12 : -0.1), cairnY + s * 0.6, sz + 2, i * 0.9, i === 3 ? 0x35c8e0 : 0x7d838c));
      cairnY += s * 1.15;
    }
    // A few summit pines behind the stall.
    for (let i = 0; i < 5; i++) {
      const px = CX - 16 + i * 7, pz = CZ - 18 - (i % 2) * 6;
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.32, 2.4, 6), px, gy + 1.2, pz, 0, 0x5a4030));
      parts.push(part(new THREE.ConeGeometry(1.7, 4.2, 8), px, gy + 4.2, pz, 0, 0x2e6b35));
      parts.push(part(new THREE.ConeGeometry(1.25, 3.2, 8), px, gy + 6.4, pz, 0, 0x3f8a45));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private hideCaches() {
    for (let i = 0; i < 6; i++) {
      const x = CX + CACHE_OFF[i][0], z = CZ + CACHE_OFF[i][1];
      this.rings.setMatrixAt(2 + i, _m.makeTranslation(x, this.ground(x, z) + 0.15, z));
      this.rings.setColorAt(2 + i, _c.setHex(0xffd23f));
      this.rings.handles[2 + i].setVisible(false);
      this.orbs.setMatrixAt(i, _m.makeTranslation(x, this.ground(x, z) + 1.6, z));
      this.orbs.setColorAt(i, _c.setHex(0xffd23f));
      this.orbs.handles[i].setVisible(false);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN && h < CLOSE;
  }

  busy(): boolean { return this.running; }

  start() { if (!this.running) this.startRound(); }
  stop() { this.endRound(false); }

  private startRound() {
    if (!this.open()) { this.game.hud.toast('SUMMIT ECHO', `Opens ${OPEN}:00 - the air is too cold to carry`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.timeLeft = ROUND_T; this.collected = 0;
    this.echoPhase = null; this.echoTarget = -1; this.revealed = -1; this.usedMask = 0;
    this.hideCaches();
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-echo', text: 'Collect 4 returning echoes in 4 minutes' });
    this.game.hud.toast('SUMMIT ECHO', `Shout one voice at a time - ${NEED} caches in 4 minutes`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private endRound(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.echoPhase = null; this.revealed = -1;
    this.hideCaches(); this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-echo' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'summit echo caches' });
      this.game.hud.toast('MOUNTAIN ANSWERS', `+${PAY.gig} dollars - all ${NEED} caches`);
      if (this.collected > this.best) { this.best = this.collected; try { localStorage.setItem('havocbay-summit-echo', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'summit-echo' });
    }
  }

  private say(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ }
  }

  private windSpeed(): number {
    const w = (this.game as any).weather;
    if (w?.wind && typeof w.wind.x === 'number') return Math.hypot(w.wind.x, w.wind.z);
    if (typeof w?.wind === 'number') return w.wind;
    return 0;
  }

  private shout() {
    if (!this.running || this.game.dead || this.game.player.vehicle) return;
    const sx = CX + 12, sz = CZ;
    if ((this.game.player.position.x - sx) ** 2 + (this.game.player.position.z - sz) ** 2 > 36) return;
    if (this.echoPhase) { // second voice before the first returns: both scramble
      this.echoPhase = null; this.echoTarget = -1;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SCRAMBLED!', 'Two voices at once - 10 s lost');
      this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
      this.setHud(`ECHO ${this.collected}/${NEED} - scrambled, wait for the air`);
      return;
    }
    if (this.revealed >= 0) { this.game.hud.toast('CACHE OUT', 'Collect the returning cache first'); return; }
    const ws = this.windSpeed();
    this.echoPhase = 'out'; this.echoT = 0; this.echoR = 0;
    // Pick a fresh cache; if all six used, reshuffle the pool.
    if (this.usedMask === 0x3f) this.usedMask = 0;
    let pick = -1;
    for (let tries = 0; tries < 8; tries++) {
      const i = Math.floor(Math.random() * 6);
      if (!(this.usedMask & (1 << i))) { pick = i; break; }
    }
    if (pick < 0) pick = 0;
    this.echoTarget = pick;
    if (ws > WIND_LIMIT) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SHOUT INTO WIND', `Wind ${Math.round(ws)} m/s - 10 s lost`);
      this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
    } else {
      this.game.hud.toast('SHOUT!', 'Wait for the ring to come back');
      this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    }
  }

  private echoArrived() {
    const i = this.echoTarget;
    this.echoPhase = null; this.echoTarget = -1;
    if (i < 0) return;
    this.usedMask |= 1 << i;
    this.revealed = i;
    this.orbs.handles[i].setVisible(true);
    this.rings.handles[2 + i].setVisible(true);
    this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR2;
    if (!this.group.visible) return;

    const p = this.game.player.position;
    const nearStall = !this.game.player.vehicle && !this.game.dead
      && (p.x - (CX + 12)) ** 2 + (p.z - CZ) ** 2 < 36;

    // Stall pulse ring (index 1) always breathes so the spot reads on air.
    const pulse = 2.2 + Math.sin(this.game.time * 2.4) * 0.5;
    this.rings.setMatrixAt(1, _m.makeTranslation(CX + 12, this.gy + 0.15, CZ).scale(_s.set(pulse, 1, pulse)));

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('THE AIR GOES STILL', `${this.collected}/${NEED} caches`); this.endRound(false); }
      if (this.running) {
        const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
        this.setHud(`ECHO ${this.collected}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left${this.echoPhase ? ' - ring out' : this.revealed >= 0 ? ' - collect the cache' : ''}`);
      }
      // Echo animation: out to MAX_R, then back in. Arrival reveals its cache.
      if (this.echoPhase === 'out') {
        this.echoT += d; this.echoR = Math.min(MAX_R, this.echoR + ECHO_SPEED * d);
        this.rings.setMatrixAt(0, _m.makeTranslation(CX + 12, this.gy + 0.2, CZ).scale(_s.set(this.echoR, 1, this.echoR)));
        this.rings.setColorAt(0, _c.setHex(0x7fe8ff));
        this.rings.handles[0].setVisible(true);
        if (this.echoR >= MAX_R) this.echoPhase = 'back';
      } else if (this.echoPhase === 'back') {
        this.echoR = Math.max(0, this.echoR - ECHO_SPEED * 1.4 * d);
        this.rings.setMatrixAt(0, _m.makeTranslation(CX + 12, this.gy + 0.2, CZ).scale(_s.set(Math.max(0.4, this.echoR), 1, Math.max(0.4, this.echoR))));
        if (this.echoR <= 0) this.echoArrived();
      } else if (this.revealed >= 0) {
        const cx = CX + CACHE_OFF[this.revealed][0], cz = CZ + CACHE_OFF[this.revealed][1];
        if ((p.x - cx) ** 2 + (p.z - cz) ** 2 < 9) { // collect within 3 m, hands-free
          const idx = this.revealed; this.revealed = -1;
          this.collected++;
          this.game.hud.toast('CACHE FOUND', `${this.collected}/${NEED} - the mountain paid up`);
          this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
          if (this.collected >= NEED) { this.endRound(true); return; }
          this.rings.handles[2 + idx].setVisible(false);
          this.orbs.handles[idx].setVisible(false);
        }
      }
      // Blip on the live target: revealed cache, else the stall.
      this.blip.x = this.revealed >= 0 ? CX + CACHE_OFF[this.revealed][0] : CX + 12;
      this.blip.z = this.revealed >= 0 ? CZ + CACHE_OFF[this.revealed][1] : CZ;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      if (nearStall && this.open()) {
        this.game.frameBlips.push(this.blip);
      }
    }

    // Offers (R4): start at the stall, then shout / wait.
    if (nearStall) {
      const it = (this.game as any).interact;
      if (it && typeof it.offer === 'function') {
        if (!this.running) {
          if (this.open()) it.offer({
            id: 'summit-echo-start', x: CX + 12, y: this.gy + 1, z: CZ, r: 6, priority: 3,
            label: `Start echo round - ${NEED} caches, ${PAY.gig} dollars`,
            act: () => this.startRound(),
          });
          else it.offer({
            id: 'summit-echo-closed', x: CX + 12, y: this.gy + 1, z: CZ, r: 6, priority: 3,
            label: `Summit Echo opens ${OPEN}:00`, act: () => this.game.hud.toast('SUMMIT ECHO', `Opens ${OPEN}:00 - ${CLOSE}:00`),
          });
        } else if (this.echoPhase) {
          it.offer({
            id: 'summit-echo-shout-early', x: CX + 12, y: this.gy + 1, z: CZ, r: 6, priority: 3,
            label: 'Shout again (scrambles the echo - 10 s)', act: () => this.shout(),
          });
        } else if (this.revealed < 0) {
          it.offer({
            id: 'summit-echo-shout', x: CX + 12, y: this.gy + 1, z: CZ, r: 6, priority: 3,
            label: 'Shout into the mountain', act: () => this.shout(),
          });
        }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      collected: this.collected, need: NEED, timeLeft: Math.round(this.timeLeft),
      echo: this.echoPhase, revealed: this.revealed, open: this.open(), gy: this.gy, best: this.best,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    try { this.rings?.dispose(); } catch { /* already gone */ }
    try { this.orbs?.dispose(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).summitEcho;
  }
}
