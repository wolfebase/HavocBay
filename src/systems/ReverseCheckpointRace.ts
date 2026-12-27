/**
 * S1223 Reverse Checkpoint Race - drive backwards, keep it clean.
 * 12:00-19:00, from the start sign on the pavement at (-176, -94) in your own car: a 4-minute
 * race through 4 blipped checkpoints in order, each taken in REVERSE
 * (facing against velocity, over 8 m/s). Each checkpoint pays PAY.petty
 * (double under 40 s); a forward pass costs 10 s. A near-miss against
 * traffic pays PAY.petty and raises heat. Finishing pays PAY.score.
 * Perf: one blip, one hoop batch + one ring batch, 1 Hz reverse sample,
 * no work outside hours, on foot, or far from the anchor.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -164, CZ = -82;
const START = { x: -176, z: -94 };
const NEAR = 280;
const DURATION = 240;
const CP_R = 9;
const MIN_SPEED = 8;
const FAST_S = 40;
const FORWARD_COST = 10;
const OPEN_H = 12, CLOSE_H = 19;
const START_R = 25;
const COOLDOWN = 20;
const NEAR_D = 6.5;

const COURSE: readonly (readonly [number, number])[] = [
  [-164, -41],
  [-123, -41],
  [-123, -82],
  [-82, -82],
];
const _m = new THREE.Matrix4();
const _fwd = new THREE.Vector3();

export class ReverseCheckpointRace implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private cpT = 0;
  private cooldown = 0;
  private wins = 0;
  private bestLeft = 0;
  private reversing = false;
  private forwarding = false;
  private cachedSpeed = 0;
  private acc = 1;
  private penalized = false;
  private inside = false;
  private nearMisses = 0;
  private nearCd = new Map<Vehicle, number>();
  private hoops: InstBatch;
  private rings: InstBatch;
  private startRing: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#ff7ad9', size: 10 };

  constructor(private game: Game) {
    (game as any).reverseCheckpointRace = this;
    this.group.name = 'reverse-checkpoint-race';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildStartSign();
    this.hoops = inst.batch('hoopEmber', COURSE.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 4.5, 4.5), color: 0xff7ad9 });
    this.rings = inst.batch('ring', COURSE.length, { owner: this.group, base: new THREE.Matrix4().makeScale(CP_R, CP_R, CP_R), color: 0xff7ad9 });
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3.2, color: 0xff7ad9, owner: this.group });
    for (let i = 0; i < COURSE.length; i++) { this.hoops.handles[i].setVisible(false); this.rings.handles[i].setVisible(false); }
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb8e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.setHud('');
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'reverse-race', name: 'REVERSE RACE', glyph: 'R', bg: '#b03090',
      rows: () => [
        { t: 'Reverse Checkpoint Race', s: this.active ? `Checkpoint ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `12:00-19:00 - finish pays ${PAY.score} dollars`, c: '#ffb8e8' },
        { t: 'Start race', s: this.active ? 'Race live' : `4 checkpoints backwards - each ${PAY.petty} dollars`, act: () => this.startRace() },
      ],
    });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, checkpoint: this.idx,
      timeLeft: this.active ? Math.ceil(this.timeLeft) : 0, reversing: this.reversing,
      speed: Math.round(this.cachedSpeed * 10) / 10, nearMisses: this.nearMisses, wins: this.wins,
    };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-reverse-checkpoint-race') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestLeft = Number(s.bestLeft) || 0; } catch { /* first run */ }
  }
  private save() { try { localStorage.setItem('havocbay-reverse-checkpoint-race', JSON.stringify({ wins: this.wins, bestLeft: this.bestLeft })); } catch { /* private mode */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }

  /** One start sign on the pavement; the course keeps its street asphalt. */
  private buildStartSign() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    };
    const gy = this.groundY(START.x, START.z);
    add(0.18, 2.2, 0.18, START.x - 1.1, gy + 1.1, START.z, 0x4a4238);
    add(0.18, 2.2, 0.18, START.x + 1.1, gy + 1.1, START.z, 0x4a4238);
    add(2.9, 1.1, 0.15, START.x, gy + 1.95, START.z, 0x6b5f4d);
    add(2.9, 0.16, 0.18, START.x, gy + 2.58, START.z, 0x4a4238);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private placeCheckpoints() {
    for (let i = 0; i < COURSE.length; i++) {
      const y = this.groundY(COURSE[i][0], COURSE[i][1]);
      _m.makeTranslation(COURSE[i][0], y + 4.5, COURSE[i][1]);
      this.hoops.setMatrixAt(i, _m);
      _m.makeTranslation(COURSE[i][0], y + 0.06, COURSE[i][1]);
      this.rings.setMatrixAt(i, _m);
      this.hoops.handles[i].setVisible(i === this.idx);
      this.rings.handles[i].setVisible(i === this.idx);
    }
  }

  private startRace() {
    if (this.active || this.cooldown > 0 || this.game.dead || !this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('REVERSE RACE CLOSED', `Races run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.idx = 0; this.timeLeft = DURATION; this.cpT = 0;
    this.acc = 1; this.penalized = false; this.inside = false; this.nearMisses = 0; this.nearCd.clear();
    this.placeCheckpoints();
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-checkpoint-race', text: '4 checkpoints in reverse' });
    this.game.hud.toast('REVERSE RACE', '4 checkpoints BACKWARDS over 8 m/s - fast ones pay double');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', START.x, START.z);
  }

  private endRace(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (let i = 0; i < COURSE.length; i++) { this.hoops.handles[i].setVisible(false); this.rings.handles[i].setVisible(false); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'reverse-checkpoint-race', text: why });
    if (ok) {
      this.wins++;
      if (this.timeLeft > this.bestLeft) this.bestLeft = Math.ceil(this.timeLeft);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'reverse checkpoint race finish' });
      this.game.hud.toast('RACE WON!', `All 4 backwards - +${PAY.score} dollars - ${this.nearMisses} near misses - wins ${this.wins}`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position.x, this.game.player.position.z);
    } else this.game.hud.toast('RACE FAILED', why);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private hitCheckpoint() {
    const [x, z] = COURSE[this.idx];
    const fast = this.cpT < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'reverse checkpoint' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'reverse-checkpoint-race', text: `Checkpoint ${this.idx + 1}/4 in reverse` });
    this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/4`, `Backwards! +${pay} dollars${fast ? ' (fast double)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', x, z);
    this.hoops.handles[this.idx].setVisible(false);
    this.rings.handles[this.idx].setVisible(false);
    this.idx++;
    if (this.idx >= COURSE.length) { this.endRace(true, 'All 4 checkpoints in reverse'); return; }
    this.cpT = 0; this.penalized = false; this.inside = false;
    const [nx, nz] = COURSE[this.idx];
    const y = this.groundY(nx, nz);
    _m.makeTranslation(nx, y + 4.5, nz); this.hoops.setMatrixAt(this.idx, _m);
    _m.makeTranslation(nx, y + 0.06, nz); this.rings.setMatrixAt(this.idx, _m);
    this.hoops.handles[this.idx].setVisible(true);
    this.rings.handles[this.idx].setVisible(true);
    this.blip.x = nx; this.blip.z = nz;
  }

  private forwardPenalty() {
    this.penalized = true;
    this.timeLeft = Math.max(0, this.timeLeft - FORWARD_COST);
    this.game.hud.toast('FORWARDS!', `Forward through a checkpoint -${FORWARD_COST}s`);
    this.sound('/assets/audio/kenney-interface-sounds/buzz_001.ogg', this.game.player.position.x, this.game.player.position.z);
    if (this.timeLeft <= 0) this.endRace(false, 'Forward penalty used up the clock');
  }

  /** 1 Hz: reverse = facing against velocity, speed over 8 m/s. */
  private sampleReverse(pv: Vehicle) {
    let s = typeof pv.speed === 'number' && Number.isFinite(pv.speed) ? pv.speed : NaN;
    if (!Number.isFinite(s)) {
      try {
        const lv = pv.body.linvel();
        pv.forward(_fwd);
        s = lv.x * _fwd.x + lv.y * _fwd.y + lv.z * _fwd.z;
      } catch { s = 0; }
    }
    this.cachedSpeed = s;
    this.reversing = s < -MIN_SPEED;
    this.forwarding = s > MIN_SPEED;
    for (const [v, t] of this.nearCd) if (this.game.time > t) this.nearCd.delete(v);
  }

  private nearMissesCheck(pv: Vehicle) {
    if (Math.abs(this.cachedSpeed) <= MIN_SPEED) return;
    const p = pv.position;
    for (const v of this.game.vehicles ?? []) {
      if (v === pv || v.destroyed || !v.driver || Math.abs(v.speed ?? 0) < 2) continue;
      if (this.nearCd.has(v)) continue;
      const q = v.position;
      const dx = q.x - p.x, dz = q.z - p.z, d2 = dx * dx + dz * dz;
      if (d2 > NEAR_D * NEAR_D || d2 < 1) continue;
      this.nearCd.set(v, this.game.time + 3);
      this.nearMisses++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'reverse race near miss' });
      try { this.game.bus.emit('crime', { kind: 'reverse-near-miss', heat: 15, position: p.clone() }); } catch { /* crime optional */ }
      this.game.hud.toast('NEAR MISS!', `Threaded traffic backwards - +${PAY.petty} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', p.x, p.z);
    }
  }

  update(dt: number) {
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = camNear || this.active;
    this.startRing.setVisible(camNear && !this.active && this.open());
    if (!camNear && !this.active) { this.setHud(''); return; }

    const p = this.game.player.position;
    if (this.active) {
      const pv = this.game.player.vehicle;
      if (!pv || pv.destroyed || this.game.dead) { this.endRace(false, 'Race abandoned'); return; }
      this.timeLeft -= dt;
      this.cpT += dt;
      if (this.timeLeft <= 0) { this.endRace(false, 'Out of time'); return; }
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.sampleReverse(pv); }
      const [cx, cz] = COURSE[this.idx];
      const d2 = (p.x - cx) * (p.x - cx) + (p.z - cz) * (p.z - cz);
      if (d2 > (CP_R + 2) * (CP_R + 2)) { this.inside = false; this.penalized = false; }
      else if (d2 < CP_R * CP_R) {
        if (!this.inside) { this.inside = true; }
        if (this.reversing) this.hitCheckpoint();
        else if (this.forwarding && !this.penalized) this.forwardPenalty();
      }
      if (this.active) {
        this.blip.x = COURSE[this.idx][0]; this.blip.z = COURSE[this.idx][1];
        this.game.frameBlips.push(this.blip);
        this.nearMissesCheck(pv);
        const d = Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z));
        const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
        this.setHud(`REVERSE RACE - CHECKPOINT ${Math.min(this.idx + 1, 4)}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${d}m - ${this.reversing ? 'IN REVERSE' : this.forwarding ? 'FORWARDS - SLOW DOWN AND REVERSE' : 'REVERSE OVER 8 m/s'} - NEAR MISSES ${this.nearMisses}`);
      }
      return;
    }

    // Idle: offer only in hours, in a car, near the start corner.
    if (this.open() && !this.game.dead && this.game.player.vehicle && (p.x - START.x) * (p.x - START.x) + (p.z - START.z) * (p.z - START.z) < START_R * START_R) {
      (this.game as any).interact?.offer({
        id: 'reverse-checkpoint-race', x: START.x, y: 1, z: START.z, r: START_R, priority: 4, vehicleOk: true,
        label: `Reverse Checkpoint Race - 4 backwards, finish pays ${PAY.score} dollars`,
        act: () => this.startRace(),
      });
    }
    if ((p.x - START.x) * (p.x - START.x) + (p.z - START.z) * (p.z - START.z) < 3600 && !this.game.dead) {
      this.setHud(this.open()
        ? `REVERSE CHECKPOINT RACE - ${OPEN_H}:00-${CLOSE_H}:00 - in a car, take the offer - finish pays ${PAY.score} dollars${this.wins ? ` - wins ${this.wins}` : ''}`
        : `REVERSE CHECKPOINT RACE - ${OPEN_H}:00-${CLOSE_H}:00 - come back in daylight`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.hoops.dispose();
    this.rings.dispose();
    this.startRing.remove();
    for (const g of this.geos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).reverseCheckpointRace;
  }
}
