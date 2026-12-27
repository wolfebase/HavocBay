// clearing: 48
/**
 * S2561 Foghorn Maze - the horns are the only map.
 * A maze with no visible walls: foghorn blasts encode the next turn
 * (one blast = left, two blasts = right). Walk the clearing by ear,
 * hold E to listen again, and slip through the gate the horn named.
 * Correct gate banks PAY.petty; a wrong gate costs PAY.petty. Four
 * turns pays PAY.job, four clean turns pays PAY.score. Open 10:00-18:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -49, CZ = -1479;
const NEAR = 300;
const GY = 44.1;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const GATE_OFF = 4.2;
const GATE_R = 2.3;
const DRIFT_MAX = 2.8;
const WALL_N = 3;
const DRIFT_SEED: readonly number[] = [0.3, 1.7, 3.1, 4.9];
const DRIFT_SPEED: readonly number[] = [0.9, 1.15, 0.8, 1.05];

const START: readonly [number, number] = [CX - 10, CZ + 5];
const JUNCTIONS: readonly (readonly [number, number])[] = [
  [CX - 6, CZ - 7],
  [CX + 1, CZ - 12],
  [CX + 9, CZ - 5],
  [CX + 1, CZ + 2],
];
const POSTS: readonly (readonly [number, number])[] = [
  [CX - 12, CZ - 10], [CX + 12, CZ - 10], [CX - 12, CZ + 10], [CX + 12, CZ + 10],
];

const _m = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _gp = { x: 0, z: 0 };
const _gp2 = { x: 0, z: 0 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) { g.translate(x, y, z); return tint(flat(g), hex); }
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) { return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex); }
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 12) { return part(new THREE.ConeGeometry(r, h, seg), x, y, z, hex); }

export class FoghornMaze implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private posts!: InstBatch;
  private gateHandles: InstHandle[] = [];
  private wallHandles: InstHandle[] = [];
  private startRing!: InstHandle;
  private fogSheet!: THREE.Mesh;
  private fogMat!: THREE.MeshBasicMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9feaff', size: 9 };
  private gy = GY;
  private disposed = false;
  private running = false;
  private idx = 0; // current junction
  private turns = 0;
  private wrong = 0;
  private timeLeft = 0;
  private turnsLeft: number[] = []; // -1 left, +1 right
  private gates: { lx: number; lz: number; rx: number; rz: number }[] = [];
  private blastQueue = 0;
  private blastT = 0;
  private listenCd = 0;
  private listening = false;
  private wxHeld: string | null = null;
  private wxAuto: boolean | null = null;
  private perpX = new Float32Array(JUNCTIONS.length);
  private perpZ = new Float32Array(JUNCTIONS.length);
  private driftOff = new Float32Array(JUNCTIONS.length);
  private driftPhase = new Float32Array(JUNCTIONS.length);
  private driftAmp = 2.2;
  private windX = 1.5;
  private windZ = 0.8;
  private windMag = 1.7;
  private wxFog = 1;
  private seedFog = 1;
  private seedWind = 1.7;
  private driftTimer = 0;
  private pulse = 0;
  private fogX = CX;
  private fogZ = CZ;
  private lastPulseBucket = -1;

  constructor(private game: Game) {
    (game as any).foghornMaze = this;
    this.group.name = 'foghorn-maze';
    this.dynGroup.name = 'foghorn-maze-dyn';
    this.dynGroup.visible = false;
    try { const y = this.game.city?.heightAt?.(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.gy = y; } catch { /* GY fallback */ }
    this.build();
    this.fogMat = mats.uniqueBasic({ color: 0xd7e6ee, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false }) as THREE.MeshBasicMaterial;
    const fogGeo = new THREE.CircleGeometry(26, 32);
    this.geos.push(fogGeo);
    this.fogSheet = new THREE.Mesh(fogGeo, this.fogMat);
    this.fogSheet.rotation.x = -Math.PI / 2;
    this.fogSheet.position.set(CX, this.gy + 0.35, CZ);
    this.fogSheet.renderOrder = 1;
    this.dynGroup.add(this.fogSheet);
    this.startRing = inst.add('ring', { x: START[0], y: this.gy + 0.07, z: START[1], scale: 3, color: 0x9feaff, owner: this.group });
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible || this.dynGroup.visible,
      junction: this.running ? this.idx : -1, turns: this.turns, wrong: this.wrong,
      timeLeft: this.running ? Math.ceil(this.timeLeft) : 0,
      listening: this.listening, blastsQueued: this.blastQueue,
      open: this.isOpen(),
      drift: this.running ? Math.round(this.driftOff[this.idx] * 100) / 100 : 0,
      fogWall: Math.round(this.wxFog * 100) / 100,
      wind: Math.round(this.windMag * 10) / 10,
      pulse: Math.round(this.pulse * 100) / 100,
    };
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    // PropKit dressing: stall, lamp, floodlight, gantry + helpers.
    props.add(this.group, 'stall', { x: START[0], y: this.ground(START[0], START[1]), z: START[1], rotY: 0.4, text: 'FOGHORN MAZE', color: 0x35c8e0 });
    props.add(this.group, 'lamp', { x: START[0] + 3, y: this.ground(START[0] + 3, START[1] - 2), z: START[1] - 2, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX, y: this.ground(CX, CZ), z: CZ, rotY: Math.PI, color: 0x9feaff });
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, CZ + 17), z: CZ + 17, text: 'FOGHORN MAZE', color: 0x35c8e0 });
    props.add(this.group, 'crates', { x: START[0] + 4, y: this.ground(START[0] + 4, START[1] + 2), z: START[1] + 2, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 14, y: this.ground(CX + 14, CZ - 4), z: CZ - 4, color: 0x2f7f9f });
    // Horn bells merged into one mesh; poles live in one inst batch.
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of POSTS) {
      const y = this.ground(x, z);
      parts.push(box(1.4, 0.3, 1.4, x, y + 0.15, z, 0x4a5a66));
      const bell = new THREE.ConeGeometry(0.55, 1.1, 12);
      bell.rotateX(Math.PI / 2);
      parts.push(part(bell, x, y + 4.35, z, 0xffd23f));
      parts.push(box(0.5, 0.4, 0.5, x, y + 3.9, z, 0xc23b22));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.posts = inst.batch('pole', 4, { owner: this.group, color: 0x8a9096 });
    for (let i = 0; i < POSTS.length; i++) {
      _m.makeTranslation(POSTS[i][0], this.ground(POSTS[i][0], POSTS[i][1]), POSTS[i][1]);
      _m.multiply(new THREE.Matrix4().makeScale(0.24, 4.1, 0.24));
      this.posts.setMatrixAt(i, _m);
    }
    // Gate rings: two per junction, hidden until their junction is current.
    for (let j = 0; j < JUNCTIONS.length; j++) {
      for (let s = 0; s < 2; s++) {
        this.gateHandles.push(inst.add('ring', { x: JUNCTIONS[j][0], y: this.gy + 0.08, z: JUNCTIONS[j][1], scale: 2.2, color: 0x333f4a, visible: false, owner: this.dynGroup }));
      }
    }
    for (let j = 0; j < JUNCTIONS.length; j++) {
      for (let k = 0; k < WALL_N; k++) {
        this.wallHandles.push(inst.add('disc', { x: JUNCTIONS[j][0], y: this.gy + 0.06, z: JUNCTIONS[j][1], scale: 2.4, color: 0xcfe0e8, visible: false, owner: this.dynGroup }));
      }
    }
  }

  private computeGates() {
    this.gates = [];
    for (let j = 0; j < JUNCTIONS.length; j++) {
      const prev = j === 0 ? START : JUNCTIONS[j - 1];
      const [jx, jz] = JUNCTIONS[j];
      let fx = jx - prev[0], fz = jz - prev[1];
      const len = Math.hypot(fx, fz) || 1; fx /= len; fz /= len;
      const lx = jx + fz * GATE_OFF, lz = jz - fx * GATE_OFF; // left of heading
      const rx = jx - fz * GATE_OFF, rz = jz + fx * GATE_OFF;
      this.perpX[j] = fz; this.perpZ[j] = -fx;
      this.gates.push({ lx, lz, rx, rz });
    }
  }

  private sampleWeather() {
    const wx = (this.game as any).weather;
    if (wx) {
      const w = wx.wind;
      if (w && typeof w.x === 'number' && typeof w.z === 'number') { this.windX = w.x; this.windZ = w.z; this.windMag = Math.hypot(w.x, w.z); }
      const cur = wx.cur;
      if (cur && typeof cur.fog === 'number') this.wxFog = Math.max(0, Math.min(1, cur.fog));
    }
    const fog = Math.max(this.wxFog, this.seedFog * 0.6);
    this.driftAmp = 1.6 + fog * 0.5 + Math.min(1, (this.windMag + this.seedWind * 0.4) / 8) * 0.6;
  }

  private captureSeed() {
    const wx = (this.game as any).weather;
    this.seedFog = 1; this.seedWind = 1.7;
    if (wx) {
      const cur = wx.cur;
      if (cur && typeof cur.fog === 'number') this.seedFog = Math.max(0, Math.min(1, cur.fog));
      const w = wx.wind;
      if (w && typeof w.x === 'number' && typeof w.z === 'number') this.seedWind = Math.hypot(w.x, w.z);
    }
  }

  private gatePos(j: number, left: boolean, out: { x: number; z: number }) {
    const g = this.gates[j], d = this.driftOff[j];
    out.x = (left ? g.lx : g.rx) + this.perpX[j] * d;
    out.z = (left ? g.lz : g.rz) + this.perpZ[j] * d;
  }

  private gateOpenness(j: number, left: boolean): number {
    const mag = left ? GATE_OFF + this.driftOff[j] : GATE_OFF - this.driftOff[j];
    return Math.max(0, Math.min(1, (6.4 - Math.abs(mag)) / 4.4));
  }

  private gateRadius(j: number, left: boolean): number {
    return GATE_R - 0.9 + this.gateOpenness(j, left) * 1.4;
  }

  private stepDrift(dt: number) {
    this.pulse = Math.max(0, this.pulse - dt * 0.45);
    this.driftTimer += dt;
    if (this.driftTimer >= 1) { this.driftTimer = 0; this.sampleWeather(); }
    const speed = 0.2 + 0.06 * this.wxFog + Math.min(0.12, this.windMag * 0.012);
    const amp = Math.min(DRIFT_MAX, this.driftAmp * (1 + 0.3 * this.pulse));
    let changed = false;
    for (let j = 0; j < JUNCTIONS.length; j++) {
      this.driftPhase[j] += dt * speed * DRIFT_SPEED[j];
      const bias = Math.max(-1, Math.min(1, this.windX * this.perpX[j] + this.windZ * this.perpZ[j])) * 0.9;
      const next = Math.max(-DRIFT_MAX, Math.min(DRIFT_MAX, Math.sin(this.driftPhase[j] + DRIFT_SEED[j]) * amp + bias));
      if (Math.abs(next - this.driftOff[j]) > 0.015) { this.driftOff[j] = next; changed = true; }
    }
    if (changed) { this.updateGateVisuals(); this.updateWallVisuals(); }
    const nx = Math.max(CX - 5, Math.min(CX + 5, this.fogX + this.windX * dt * 0.15));
    const nz = Math.max(CZ - 5, Math.min(CZ + 5, this.fogZ + this.windZ * dt * 0.15));
    if (Math.abs(nx - this.fogX) > 0.01 || Math.abs(nz - this.fogZ) > 0.01) {
      this.fogX = nx; this.fogZ = nz;
      this.fogSheet.position.set(nx, this.gy + 0.35, nz);
    }
    const bucket = this.pulse > 0.4 ? 1 : 0;
    if (bucket !== this.lastPulseBucket) { this.lastPulseBucket = bucket; this.updateWallVisuals(); }
  }

  private updateWallVisuals() {
    if (!this.running) return;
    const scale = 2.2 + this.pulse * 0.6;
    const color = this.pulse > 0.4 ? 0x9db8c8 : 0xcfe0e8;
    for (let j = 0; j < JUNCTIONS.length; j++) {
      this.gatePos(j, true, _gp); this.gatePos(j, false, _gp2);
      for (let k = 0; k < WALL_N; k++) {
        const t = (k + 1) / (WALL_N + 1);
        const h = this.wallHandles[j * WALL_N + k];
        h.set(_gp.x + (_gp2.x - _gp.x) * t, this.gy + 0.06, _gp.z + (_gp2.z - _gp.z) * t, scale);
        h.setColor(color);
        h.setVisible(true);
      }
    }
  }

  private playHorn() {
    if (!this.running) return;
    const dir = this.turnsLeft[this.idx];
    this.blastQueue = dir < 0 ? 1 : 2;
    this.blastT = 0;
    this.pulse = Math.min(1, this.pulse + 0.45);
  }

  private playBlast() {
    if (this.running) this.pulse = Math.min(1, this.pulse + 0.18);
    try {
      const p = POSTS[this.idx % POSTS.length];
      _pos.set(p[0], this.gy + 4.5, p[1]);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.85, position: _pos });
    } catch { /* audio optional */ }
  }

  private setWeatherFog(on: boolean) {
    const wx = (this.game as any).weather;
    if (!wx || typeof wx.setWeather !== 'function') return;
    try {
      if (on && this.wxHeld === null) {
        this.wxHeld = wx.name ?? 'clear';
        this.wxAuto = typeof wx.auto === 'boolean' ? wx.auto : null;
        if (this.wxAuto) wx.auto = false;
        wx.setWeather('fog', true);
      } else if (!on && this.wxHeld !== null) {
        wx.setWeather(this.wxHeld, true);
        if (this.wxAuto !== null) wx.auto = this.wxAuto;
        this.wxHeld = null; this.wxAuto = null;
      }
    } catch { /* weather optional */ }
  }

  private start() {
    if (this.running || !this.isOpen()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'foghorn maze entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return;
    }
    this.running = true; this.idx = 0; this.turns = 0; this.wrong = 0;
    this.timeLeft = DURATION; this.listenCd = 0; this.listening = false;
    this.turnsLeft = [-1];
    for (let i = 1; i < JUNCTIONS.length; i++) this.turnsLeft.push(Math.random() < 0.5 ? -1 : 1);
    this.computeGates();
    this.captureSeed();
    this.driftTimer = 0; this.pulse = 0; this.lastPulseBucket = -1;
    this.fogX = CX; this.fogZ = CZ;
    this.fogSheet.position.set(CX, this.gy + 0.35, CZ);
    for (let j = 0; j < JUNCTIONS.length; j++) this.driftPhase[j] = this.game.time * 0.13 + j * 1.7;
    this.sampleWeather();
    this.dynGroup.visible = true;
    this.stepDrift(0.016);
    this.updateGateVisuals();
    this.updateWallVisuals();
    this.setWeatherFog(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'foghorn-maze', text: 'Follow the horns: 1 blast left, 2 blasts right' });
    this.game.hud.toast('FOGHORN MAZE', `One blast left, two blasts right - hold E to listen`);
    this.playHorn();
  }

  private updateGateVisuals() {
    for (let j = 0; j < JUNCTIONS.length; j++) {
      const show = this.running && j === this.idx;
      for (let s = 0; s < 2; s++) {
        const h = this.gateHandles[j * 2 + s];
        h.setVisible(show);
        if (!show) continue;
        this.gatePos(j, s === 0, _gp);
        h.set(_gp.x, this.gy + 0.08, _gp.z, 1.8 + this.gateOpenness(j, s === 0) * 0.8);
      }
    }
  }

  private refreshGateColors() {
    if (!this.running) return;
    const p = this.game.player.position;
    for (let s = 0; s < 2; s++) {
      this.gatePos(this.idx, s === 0, _gp);
      const near = (p.x - _gp.x) ** 2 + (p.z - _gp.z) ** 2 < 144; // 12 m: fog hides signposts until close
      this.gateHandles[this.idx * 2 + s].setColor(near ? (this.gateOpenness(this.idx, s === 0) > 0.45 ? 0xffd23f : 0x8fc0d8) : 0x33414e);
    }
  }

  private onGate(correct: boolean) {
    this.pulse = 1;
    this.turns++;
    if (correct) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'foghorn correct turn' });
      this.game.hud.toast(`TURN ${this.turns} RIGHT`, `+${PAY.petty} dollars - horn for the next turn`);
    } else {
      this.wrong++;
      const lost = takeUpTo(this.game, PAY.petty, 'foghorn wrong turn');
      this.game.hud.toast(`WRONG TURN`, lost > 0 ? `-${lost} dollars - listen again` : 'Wrong way - listen again');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
    if (this.turns >= JUNCTIONS.length) { this.finish(true); return; }
    this.idx++;
    this.updateGateVisuals();
    this.playHorn();
  }

  private finish(ok: boolean, why = '') {
    if (!this.running) return;
    this.running = false;
    this.blastQueue = 0; this.listening = false;
    this.dynGroup.visible = false;
    this.setWeatherFog(false);
    for (const h of this.gateHandles) h.setVisible(false);
    for (const h of this.wallHandles) h.setVisible(false);
    this.fogSheet.position.set(CX, this.gy + 0.35, CZ);
    if (ok) {
      const perfect = this.wrong === 0;
      const prize = perfect ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: prize, reason: perfect ? 'foghorn maze perfect run' : 'foghorn maze complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'foghorn-maze' });
      this.game.hud.toast(perfect ? 'PERFECT BY EAR' : 'MAZE CLEARED', `+${prize} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'foghorn-maze' });
      this.game.hud.toast('FOG SWALLOWED YOU', why || 'Out of time');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.running) this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.running && this.game.player.vehicle) this.finish(false, 'Back on foot to listen');
    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      // Horn blasts, spaced so a player can count them.
      if (this.blastQueue > 0) {
        this.blastT -= dt;
        if (this.blastT <= 0) { this.blastT = 0.55; this.blastQueue--; this.playBlast(); }
      }
      // Hold E to listen: replays the current horn, throttled.
      this.listenCd -= dt;
      (this.game as any).interact?.line?.('Listen to the horn', 1);
      this.listening = this.game.input?.down('KeyE') === true;
      if (this.listening && this.listenCd <= 0) { this.listenCd = 2.5; this.playHorn(); }
      this.stepDrift(dt);
      // Fog sheet breathes while a run is on.
      this.fogMat.opacity = 0.13 + Math.sin(this.game.time * 0.5) * 0.04 + this.wxFog * 0.03 + this.pulse * 0.06;
      this.refreshGateColors();
      const [jx, jz] = JUNCTIONS[this.idx];
      this.blip.x = jx; this.blip.z = jz;
      this.game.frameBlips.push(this.blip);
      // Gate test for the current junction only, at the gate's drifted spot.
      this.gatePos(this.idx, true, _gp);
      const lr = this.gateRadius(this.idx, true);
      if ((p.x - _gp.x) ** 2 + (p.z - _gp.z) ** 2 < lr * lr) this.onGate(this.turnsLeft[this.idx] < 0);
      else {
        this.gatePos(this.idx, false, _gp);
        const rr = this.gateRadius(this.idx, false);
        if ((p.x - _gp.x) ** 2 + (p.z - _gp.z) ** 2 < rr * rr) this.onGate(this.turnsLeft[this.idx] > 0);
      }
      this.setHud(`FOGHORN ${this.turns}/4 - ${Math.ceil(this.timeLeft)}s - hold E to listen${this.listening ? ' - LISTENING' : ''} - ${this.gateOpenness(this.idx, this.turnsLeft[this.idx] < 0) > 0.45 ? 'gate open' : 'wait for fog'}`);
      return;
    }
    // Idle: fog sheet fades out, stall offer when open and on foot.
    this.fogMat.opacity = Math.max(0, this.fogMat.opacity - dt * 0.1);
    if (Math.hypot(p.x - CX, p.z - CZ) < 120) this.game.frameBlips.push(this.blip);
    this.startRing.setVisible(this.isOpen());
    if (this.isOpen() && !this.game.player.vehicle && Math.hypot(p.x - START[0], p.z - START[1]) < 6) {
      this.setHud(`FOGHORN MAZE - ${PAY.petty} dollars entry - 1 blast left, 2 right`);
      (this.game as any).interact?.offer({
        id: 'foghorn-maze-entry', x: START[0], y: this.gy + 1, z: START[1], r: 4.5, priority: 4,
        label: `Enter the foghorn maze - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; this.setWeatherFog(false); }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.fogMat.dispose();
    this.posts?.dispose();
    for (const h of this.gateHandles) h.remove();
    for (const h of this.wallHandles) h.remove();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).foghornMaze;
  }
}
