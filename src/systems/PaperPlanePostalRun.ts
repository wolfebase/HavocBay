/**
 * S1464 + S2058 - Paper Plane Postal Run: the wind writes the route.
 * 15:00-19:00 at the (41, 0) post hub, 240 s run. All 4 letter boxes are live
 * at once: pick the box whose fold fits the last gust from game.weather, not
 * the nearest one. Each throw locks (inherits) the strongest weather wind
 * sampled since the previous throw for the whole flight, so a strong gust
 * overflies the box and a weak one falls short; the arc preview and the fold
 * offers predict PAST / SHORT under that locked gust. Fold sets glide range,
 * sink rate and turn rate; A/D steers. Landing within 1 m pays PAY.job, a
 * perfect drop under 0.4 m pays PAY.gig, within 2.5 m pays PAY.petty, else a
 * miss. One plane instance, one arc batch, one merged kit mesh, one blip, 1 Hz wind checks.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HX = 41, HZ = 0;
const NEAR = 320;
const OPEN_H = 15, CLOSE_H = 19;
const LAUNCH_H = 6;
const ARC_N = 16;
const PERFECT_M = 0.4, GOOD_M = 1.0, NEAR_M = 2.5;

interface Box { x: number; z: number; name: string; }
const BOXES: Box[] = [
  { x: 41, z: 38, name: 'North Corner' },
  { x: 78, z: 12, name: 'East Steps' },
  { x: 12, z: 18, name: 'West Arch' },
  { x: 28, z: -32, name: 'South Gate' },
];
interface Fold { key: string; label: string; speed: number; sink: number; turn: number; range: string; color: number; }
const FOLDS: Fold[] = [
  { key: 'light', label: 'LIGHT FOLD', speed: 6, sink: 1.0, turn: 1.5, range: 'long, slow', color: 0xffffff },
  { key: 'heavy', label: 'HEAVY FOLD', speed: 9.5, sink: 2.6, turn: 1.0, range: 'mid, steady', color: 0x9fb8d8 },
  { key: 'dart', label: 'DART FOLD', speed: 17, sink: 3.4, turn: 0.65, range: 'short, fast', color: 0xff5544 },
];
const RUN_S = 240;
const BANDS = ['CALM', 'BREEZE', 'GUST', 'GALE'];
const COMPASS = ['E', 'NE', 'N', 'NW', 'W', 'SW', 'S', 'SE'];
function windBand(sp: number): number { return sp < 2.5 ? 0 : sp < 5 ? 1 : sp < 7.5 ? 2 : 3; }
function compassOf(x: number, z: number): string { return COMPASS[Math.round(((Math.atan2(z, x) * 180 / Math.PI) + 360) % 360 / 45) % 8]; }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class PaperPlanePostalRun implements System {
  static anchor = { x: HX, z: HZ, r: 110 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HX, z: HZ, color: '#ffd23e', size: 9 };
  private hubRing: InstHandle | null = null;
  private rings: (InstHandle | null)[] = [];
  private planes: InstBatch | null = null;
  private arc: InstBatch | null = null;
  private rival: CharacterModel | null = null;
  private rivalX = 0; private rivalZ = 0; private rivalYaw = 0;
  private rivalTarget = 0; private rivalWait = 0;
  private disposed = false;
  private active = false;
  private posted = 0; private done = [false, false, false, false];
  private targetIdx = 0; private timeLeft = 0;
  private earnings = 0; private perfects = 0;
  private flying = false;
  private fold: Fold = FOLDS[0];
  private px = 0; private py = 0; private pz = 0; private yaw = 0;
  private wxX = 0; private wxZ = 0; private wxSpeed = 0; private prevBand = -1;
  private gustX = 0; private gustZ = 0; private gustSpeed = 0; private gustAt = -99;
  private flightX = 0; private flightZ = 0;
  private hzAcc = 0;

  constructor(private game: Game) {
    (game as any).paperPlanePostalRun = this;
    this.group.name = 'paper-plane-postal-run';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildPlanes();
    this.arc = inst.batch('orb', ARC_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 0.18) });
    this.arc.count = 0;
    this.hubRing = inst.add('ring', { x: HX, y: 0.08, z: HZ, scale: 3, color: 0xffd23e, owner: this.group });
    for (const b of BOXES) {
      const h = inst.add('ring', { x: b.x, y: 0.08, z: b.z, scale: 2.4, color: 0x3cdc5a, owner: this.group });
      h.setVisible(false);
      this.rings.push(h);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.posted, posted: this.posted,
      flying: this.flying, fold: this.fold.key, target: this.targetIdx, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      windSpeed: +this.wxSpeed.toFixed(1), windTo: compassOf(this.wxX, this.wxZ),
      gustSpeed: +this.gustSpeed.toFixed(1), gustTo: compassOf(this.gustX, this.gustZ),
      gustBand: BANDS[windBand(this.gustSpeed)], earnings: this.earnings, perfects: this.perfects };
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const y = this.gy(HX, HZ);
    part(parts, new THREE.BoxGeometry(1.1, 2.1, 0.7), 0x2a6fd8, HX, y + 1.05, HZ);
    part(parts, new THREE.BoxGeometry(1.24, 0.14, 0.84), 0xd93a2b, HX, y + 2.17, HZ);
    part(parts, new THREE.BoxGeometry(0.78, 0.5, 0.08), 0xf2e8c8, HX, y + 1.35, HZ + 0.37);
    part(parts, new THREE.BoxGeometry(3.2, 0.16, 2.2), 0xd9c98a, HX + 2.6, y + 0.08, HZ);
    part(parts, new THREE.BoxGeometry(3.4, 0.07, 2.4), 0xf2e8c8, HX + 2.6, y + 0.2, HZ);
    part(parts, new THREE.BoxGeometry(0.9, 0.05, 0.6), 0xffffff, HX + 2.1, y + 0.26, HZ - 0.4);
    part(parts, new THREE.BoxGeometry(0.9, 0.05, 0.6), 0xffe9b0, HX + 3.1, y + 0.26, HZ + 0.4);
    part(parts, new THREE.CylinderGeometry(0.05, 0.05, 4.4, 8), 0x8a8a90, HX - 2.2, y + 2.2, HZ - 1.6);
    part(parts, new THREE.BoxGeometry(1.3, 0.5, 0.05), 0xffb400, HX - 2.2, y + 4.5, HZ - 1.6);
    part(parts, new THREE.BoxGeometry(1.1, 0.4, 0.04), 0xffe9b0, HX - 2.2, y + 4.5, HZ - 1.55);
    for (const b of BOXES) {
      const by = this.gy(b.x, b.z);
      const ry = Math.atan2(HX - b.x, HZ - b.z);
      part(parts, new THREE.BoxGeometry(0.9, 1.5, 0.55), 0x2a6fd8, b.x, by + 0.75, b.z, ry);
      part(parts, new THREE.BoxGeometry(1.02, 0.12, 0.67), 0xd93a2b, b.x, by + 1.56, b.z, ry);
      part(parts, new THREE.BoxGeometry(0.55, 0.35, 0.05), 0xf2e8c8, b.x + Math.sin(ry) * 0.29, by + 0.95, b.z + Math.cos(ry) * 0.29, ry);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'paper-plane-postal-run-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPlanes() {
    if (!inst.hasKind('postal-plane')) {
      const parts: THREE.BufferGeometry[] = [];
      part(parts, new THREE.BoxGeometry(1.7, 0.03, 0.42), 0xffffff, 0, 0, 0);
      part(parts, new THREE.BoxGeometry(0.16, 0.1, 0.95), 0xf2e8d5, 0, 0, 0);
      part(parts, new THREE.BoxGeometry(0.55, 0.03, 0.28), 0xffffff, 0, 0.06, -0.55);
      part(parts, new THREE.BoxGeometry(0.03, 0.22, 0.3), 0xffffff, 0, 0.1, -0.55);
      part(parts, new THREE.BoxGeometry(0.34, 0.035, 0.2), 0xd93a2b, 0, 0.02, -0.42);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      inst.defineKind('postal-plane', geo, mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    }
    this.planes = inst.batch('postal-plane', 1, { owner: this.group });
    this.planes.count = 0;
  }

  private setPlane(x: number, y: number, z: number, pitch: number, roll: number, yaw: number) {
    if (!this.planes) return;
    this.planes.count = 1;
    _e.set(pitch, yaw, roll);
    _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1));
    this.planes.setMatrixAt(0, _m);
    this.planes.setColorAt(0, _c.set(this.fold.color));
  }

  private spawnRival() {
    if (this.rival) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.63));
    this.rivalX = HX + 6; this.rivalZ = HZ - 6;
    m.object.position.set(this.rivalX, this.gy(this.rivalX, this.rivalZ), this.rivalZ);
    this.rivalYaw = Math.PI * 0.75;
    m.whenReady.then(() => { if (!this.disposed) m.play('walk', 0); }).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
    this.rivalTarget = 0; this.rivalWait = 0;
  }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true; this.posted = 0; this.done = [false, false, false, false];
    this.earnings = 0; this.perfects = 0; this.flying = false; this.timeLeft = RUN_S;
    this.sampleWind();
    this.gustX = this.wxX; this.gustZ = this.wxZ; this.gustSpeed = this.wxSpeed; this.gustAt = this.game.time;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.showRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-plane-postal-run', text: 'Paper Plane Postal Run - the wind writes the route, drop 4 letters' });
    this.game.bus.emit('toast', { big: 'POSTAL RUN ON!', small: `Wind to the ${compassOf(this.wxX, this.wxZ)} at ${Math.round(this.wxSpeed)} m/s - pick a box that fits the gust` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HX, 2, HZ) });
  }

  private showRings() {
    for (let k = 0; k < this.rings.length; k++) {
      const h = this.rings[k]; if (!h) continue;
      if (this.active && !this.done[k]) { h.set(BOXES[k].x, 0.08, BOXES[k].z, 2.4); h.setColor(0x3cdc5a); h.setVisible(true); }
      else h.setVisible(false);
    }
  }

  /** 1 Hz sample of game.weather.wind; the strongest sample since the last throw is the gust the next throw inherits. */
  private sampleWind() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') { this.wxX = w.x; this.wxZ = w.z; }
    else {
      const t = this.game.time, a = t * 0.05, s = 2.2 + 1.4 * Math.sin(t * 0.37) * Math.sin(t * 1.13 + 1.7);
      this.wxX = Math.cos(a) * s; this.wxZ = Math.sin(a) * s;
    }
    this.wxSpeed = Math.hypot(this.wxX, this.wxZ);
    const band = windBand(this.wxSpeed);
    if (this.prevBand >= 0 && band > this.prevBand && this.active) {
      this.game.bus.emit('toast', { big: `${BANDS[band]} GUST!`, small: `Wind to the ${compassOf(this.wxX, this.wxZ)} at ${Math.round(this.wxSpeed)} m/s - throws now inherit it` });
    }
    this.prevBand = band;
    if (this.wxSpeed > this.gustSpeed) { this.gustX = this.wxX; this.gustZ = this.wxZ; this.gustSpeed = this.wxSpeed; this.gustAt = this.game.time; }
    if (this.game.time - this.gustAt > 20) { this.gustX = this.wxX; this.gustZ = this.wxZ; this.gustSpeed = this.wxSpeed; this.gustAt = this.game.time; }
  }

  /** Predicted landing (no steering) for a fold/box from the player, under the gust the throw would inherit. */
  private predict(bi: number, fold: Fold): { err: number; along: number } {
    const p = this.game.player.position, b = BOXES[bi];
    const t = Math.max(0.1, (this.gy(p.x, p.z) + LAUNCH_H - (this.gy(b.x, b.z) + 1.55)) / fold.sink);
    const dx = b.x - p.x, dz = b.z - p.z, d = Math.hypot(dx, dz) || 1;
    const lx = p.x + (dx / d) * fold.speed * t + this.gustX * t;
    const lz = p.z + (dz / d) * fold.speed * t + this.gustZ * t;
    const along = ((lx - b.x) * dx + (lz - b.z) * dz) / d;
    return { err: Math.hypot(lx - b.x, lz - b.z), along };
  }

  private currentWind(out: { x: number; z: number }) {
    // Flying: the gust locked at launch. On the ground: the last gust, so the preview matches what a throw inherits.
    out.x = this.flying ? this.flightX : this.gustX;
    out.z = this.flying ? this.flightZ : this.gustZ;
    if (this.rival) {
      const b = BOXES[this.targetIdx];
      const dx = b.x - this.rivalX, dz = b.z - this.rivalZ, d = Math.hypot(dx, dz);
      if (d < 14 && d > 0.1) { out.x += (dx / d) * 2; out.z += (dz / d) * 2; }
    }
  }

  private launch(fold: Fold, bi: number) {
    if (!this.active || this.flying || this.done[bi]) return;
    const p = this.game.player.position, b = BOXES[bi];
    if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 > 45 * 45) return;
    this.fold = fold; this.targetIdx = bi;
    // Inherit the last gust: lock it for the whole flight, then re-arm the peak from the live weather wind.
    this.flightX = this.gustX; this.flightZ = this.gustZ;
    this.gustX = this.wxX; this.gustZ = this.wxZ; this.gustSpeed = this.wxSpeed; this.gustAt = this.game.time;
    this.px = p.x; this.py = this.gy(p.x, p.z) + LAUNCH_H; this.pz = p.z;
    this.yaw = Math.atan2(b.x - p.x, b.z - p.z);
    this.flying = true;
    this.setPlane(this.px, this.py, this.pz, -0.2, 0, this.yaw);
    this.game.bus.emit('toast', { big: `${fold.label} AWAY!`, small: `Inherits gust to ${compassOf(this.flightX, this.flightZ)} ${Math.round(Math.hypot(this.flightX, this.flightZ))} m/s - steer A / D to ${b.name}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.px, 2, this.pz) });
  }

  private land() {
    this.flying = false;
    if (this.planes) this.planes.count = 0;
    if (this.arc) this.arc.count = 0;
    const b = BOXES[this.targetIdx];
    const d = Math.hypot(this.px - b.x, this.pz - b.z);
    const along = ((this.px - b.x) * Math.sin(this.yaw) + (this.pz - b.z) * Math.cos(this.yaw));
    const done = this.posted + 1;
    if (d <= PERFECT_M) {
      this.perfects++; this.earnings += PAY.gig;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper plane perfect drop' });
      this.game.bus.emit('toast', { big: `PERFECT DROP ${done}/4!`, small: `${d.toFixed(2)} m - +${PAY.gig} dollars` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    } else if (d <= GOOD_M) {
      this.earnings += PAY.job;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'paper plane postal run drop' });
      this.game.bus.emit('toast', { big: `POSTED ${done}/4!`, small: `${d.toFixed(2)} m - +${PAY.job} dollars` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    } else if (d <= NEAR_M) {
      this.earnings += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'paper plane postal run near drop' });
      this.game.bus.emit('toast', { big: `CLOSE ${done}/4`, small: `${d.toFixed(1)} m - +${PAY.petty} dollars` });
    } else {
      this.game.bus.emit('toast', { big: `MISSED ${done}/4`, small: `${d.toFixed(1)} m ${along > 0 ? 'past' : 'short of'} ${b.name} - the gust beat this fold` });
    }
    this.done[this.targetIdx] = true; this.posted++;
    if (this.posted >= BOXES.length) { this.end(true); return; }
    if (this.posted === 1 && !this.rival) this.spawnRival();
    this.showRings();
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.flying = false;
    if (this.planes) this.planes.count = 0;
    if (this.arc) this.arc.count = 0;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    for (const h of this.rings) h?.setVisible(false);
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-plane-postal-run' });
      this.game.bus.emit('toast', { big: 'POSTAL RUN COMPLETE!', small: `4 letters - ${this.earnings} dollars earned, ${this.perfects} perfect` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-plane-postal-run' });
      this.game.bus.emit('toast', { big: 'RUN OVER', small: `${this.posted}/4 letters posted` });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private hzTick() { this.sampleWind(); }

  private updateRival(dt: number) {
    const r = this.rival; if (!r) return;
    const target = BOXES[this.rivalTarget % BOXES.length];
    const dx = target.x - this.rivalX, dz = target.z - this.rivalZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.2) {
      this.rivalYaw = Math.atan2(dx, dz);
      this.rivalX += dx / dist * 2.6 * dt;
      this.rivalZ += dz / dist * 2.6 * dt;
    } else if (this.rivalWait > 0) {
      this.rivalWait -= dt;
      if (this.rivalWait <= 0) this.rivalTarget = (this.rivalTarget + 1) % BOXES.length;
    } else this.rivalWait = 3;
    r.object.position.set(this.rivalX, this.gy(this.rivalX, this.rivalZ), this.rivalZ);
    r.object.rotation.y = this.rivalYaw;
    r.update(dt);
  }

  private stepFlight(dt: number) {
    const steer = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    this.yaw += steer * this.fold.turn * dt;
    const w = _wind;
    this.currentWind(w);
    this.px += Math.sin(this.yaw) * this.fold.speed * dt + w.x * dt;
    this.pz += Math.cos(this.yaw) * this.fold.speed * dt + w.z * dt;
    this.py -= this.fold.sink * dt;
    const b = BOXES[this.targetIdx];
    const landY = this.gy(b.x, b.z) + 1.55;
    this.setPlane(this.px, Math.max(this.py, landY), this.pz, -0.35, Math.sin(this.game.time * 3) * 0.12 * (1 + Math.abs(steer)), this.yaw);
    this.blip.x = this.px; this.blip.z = this.pz; this.blip.color = '#ff5544';
    this.game.frameBlips.push(this.blip);
    if (this.py <= landY) this.land();
  }

  /** Best (box, fold) in reach under the last gust; null when none is in range. */
  private bestThrow(): { bi: number; fold: Fold; err: number } | null {
    const p = this.game.player.position; let best: { bi: number; fold: Fold; err: number } | null = null;
    for (let bi = 0; bi < BOXES.length; bi++) {
      if (this.done[bi]) continue;
      const b = BOXES[bi];
      if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 > 45 * 45) continue;
      for (const f of FOLDS) { const pr = this.predict(bi, f); if (!best || pr.err < best.err) best = { bi, fold: f, err: pr.err }; }
    }
    return best;
  }

  private showArc() {
    if (!this.arc) return;
    let bi = this.targetIdx, fold = this.fold;
    if (!this.flying) {
      const best = this.bestThrow();
      if (!best) { this.arc.count = 0; return; }
      bi = best.bi; fold = best.fold;
    }
    const b = BOXES[bi];
    let sx: number, sy: number, sz: number, yaw: number;
    if (this.flying) { sx = this.px; sy = this.py; sz = this.pz; yaw = this.yaw; }
    else {
      const p = this.game.player.position;
      sx = p.x; sy = this.gy(p.x, p.z) + LAUNCH_H; sz = p.z;
      yaw = Math.atan2(b.x - p.x, b.z - p.z);
    }
    const landY = this.gy(b.x, b.z) + 1.55;
    const w = _wind; this.currentWind(w);
    let x = sx, y = sy, z = sz;
    const steps = Math.max(1, Math.ceil((y - landY) / fold.sink / 0.25));
    this.arc.count = Math.min(ARC_N, steps);
    for (let i = 0; i < this.arc.count; i++) {
      const f = (i + 1) / Math.min(ARC_N, steps);
      const t = f * (y - landY) / fold.sink;
      x = sx + Math.sin(yaw) * fold.speed * t + w.x * t;
      z = sz + Math.cos(yaw) * fold.speed * t + w.z * t;
      _m.makeTranslation(x, Math.max(landY, sy - fold.sink * t), z);
      this.arc.setMatrixAt(i, _m);
      _c.set(i >= this.arc.count - 1 ? 0xff5544 : 0xffffff);
      this.arc.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - HX) ** 2 + (cam.z - HZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear && !this.active) return;
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
    const p = this.game.player.position;

    if (this.active) {
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) { this.end(false); return; }
      if (this.flying) {
        this.stepFlight(Math.min(dt, 0.05));
        if (this.flying) this.showArc();
        this.setHud(`GLIDING ${this.posted}/4 - ${Math.ceil(this.timeLeft)}s - ${this.fold.label} - gust locked, steer A / D`);
        this.updateRival(dt);
        return;
      }
      const best = this.bestThrow();
      if (best) this.showArc(); else if (this.arc) this.arc.count = 0;
      if (!best) {
        let bd = 1e18, bi = -1;
        for (let k = 0; k < BOXES.length; k++) { if (this.done[k]) continue; const d = (p.x - BOXES[k].x) ** 2 + (p.z - BOXES[k].z) ** 2; if (d < bd) { bd = d; bi = k; } }
        if (bi >= 0) { this.blip.x = BOXES[bi].x; this.blip.z = BOXES[bi].z; this.blip.color = '#ffd23e'; this.game.frameBlips.push(this.blip); }
      }
      if (!this.game.player.vehicle && !this.game.dead) {
        // One offer per in-reach box x fold, ranked by predicted error under the last gust: the arbiter surfaces the match.
        let blipped = false;
        for (let bi = 0; bi < BOXES.length; bi++) {
          if (this.done[bi]) continue;
          const b = BOXES[bi];
          if ((p.x - b.x) ** 2 + (p.z - b.z) ** 2 > 45 * 45) continue;
          if (!blipped) { this.blip.x = b.x; this.blip.z = b.z; this.blip.color = '#ffd23e'; this.game.frameBlips.push(this.blip); blipped = true; }
          for (const f of FOLDS) {
            const pr = this.predict(bi, f);
            const fit = pr.err <= 1 ? 'dead on' : pr.along > 0 ? `${pr.along.toFixed(0)} m PAST` : `${(-pr.along).toFixed(0)} m SHORT`;
            (this.game as any).interact?.offer({
              id: `paper-plane-postal-run-${bi}-${f.key}`, x: b.x, y: 1, z: b.z, r: 45,
              priority: Math.max(4, 9 - Math.round(pr.err)),
              label: `Throw ${f.label.toLowerCase()} to ${b.name} - ${fit} in gust ${Math.round(this.gustSpeed)} m/s`,
              act: () => this.launch(f, bi),
            });
          }
        }
      }
      this.setHud(`POSTAL RUN ${this.posted}/4 - ${Math.ceil(this.timeLeft)}s - gust to ${compassOf(this.gustX, this.gustZ)} ${Math.round(this.gustSpeed)} m/s - pick the box that fits`);
      this.updateRival(dt);
      return;
    }

    if (this.arc) this.arc.count = 0;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    if (open && !this.game.player.vehicle && !this.game.dead &&
        (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'paper-plane-postal-run-start', x: HX, y: 1, z: HZ, r: 5, priority: 5,
        label: `Start Paper Plane Postal Run - 4 letters, perfect drop pays ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud('');
    } else if (!this.game.player.vehicle && !this.game.dead && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 100) {
      this.setHud(open ? '' : `Paper Plane Postal Run - open ${OPEN_H}:00-${CLOSE_H}:00`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.flying = false;
    if (this.rival) this.group.remove(this.rival.object);
    this.rival = null;
    this.planes?.dispose(); this.planes = null;
    this.arc?.dispose(); this.arc = null;
    this.hubRing?.remove(); this.hubRing = null;
    for (const h of this.rings) h?.remove();
    this.rings = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.setHud(''); this.hud?.remove();
    delete (this.game as any).paperPlanePostalRun;
  }
}
const _wind = { x: 0, z: 0 };
