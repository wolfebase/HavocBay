import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 1080, CZ = -880;
const NEAR = 320;
const DASH_TIME = 240;
const HOLD_S = 1.5;
const BOLT_EVERY = 25;
const BOLT_LEN = 4;
const PENALTY = 10;
const SIGN_OFF: [number, number][] = [[0, -40], [-40, 0], [0, 40], [40, 0]];

const _v = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DeerCrossingDash implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private signs: { x: number; y: number; z: number }[] = [];
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private deer: THREE.Mesh[] = [];
  private deerGeo!: THREE.BufferGeometry;
  private rival: Vehicle | null = null;
  private rivalIdx = 0;
  private rivalBeat = -1;
  private blip: Blip = { x: CX, z: CZ - 40, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private idx = 0;
  private signAt = 0;
  private boltTimer = 0;
  private boltLeft = 0;
  private boltPenaltyUsed = false;
  private acc = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).deerCrossingDash = this;
    this.group.name = 'deer-crossing-dash';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-deer-dash') ?? '{}').best) || 0; } catch { /* first run */ }
    for (const [ox, oz] of SIGN_OFF) this.signs.push({ x: CX + ox, y: this.ground(CX + ox, CZ + oz), z: CZ + oz });
    this.buildSigns();
    this.buildDeer();
    this.realHerd = dress(this.deer, 'deer', { trial: true, owner: this.group, yaw: Math.PI / 2 });
    this.startRing = inst.add('ring', { x: CX, y: this.signs[0].y + 0.15, z: CZ, scale: 3.4, color: 0x38e0ff, owner: this.group });
    for (const s of this.signs) this.rings.push(inst.add('ring', { x: s.x, y: s.y + 0.15, z: s.z, scale: 2.2, color: 0x445566, owner: this.group }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'DOWN AT THE CROSSING'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'deerdash', name: 'DEER DASH', glyph: 'D', bg: '#7a4a1d', rows: () => [
        { t: 'Deer Crossing Dash', s: this.active ? `Sign ${this.idx + 1} of 4 - ${Math.ceil(this.timeLeft)}s left` : `06:00-18:00 - 4 signs, ${PAY.big} dollars`, c: '#ffd23f' },
        { t: 'Start a dash', s: this.best ? `Best ${this.best} crossings` : 'Horn the herd, keep the road', act: () => this.start() },
      ] });
    }
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game.city as any)?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat ridge */ }
    return 4;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 18; }

  private buildSigns() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of this.signs) {
      const post = coloured(new THREE.BoxGeometry(0.22, 2.6, 0.22).toNonIndexed(), 0x6a6a6a);
      post.translate(s.x, s.y + 1.3, s.z); parts.push(post);
      const board = coloured(new THREE.BoxGeometry(1.5, 1.1, 0.1).toNonIndexed(), 0xd88a22);
      board.translate(s.x, s.y + 2.2, s.z); parts.push(board);
      const panel = coloured(new THREE.BoxGeometry(1.2, 0.8, 0.12).toNonIndexed(), 0xf2f0e6);
      panel.translate(s.x, s.y + 2.2, s.z); parts.push(panel);
      const deer = coloured(new THREE.BoxGeometry(0.55, 0.55, 0.13).toNonIndexed(), 0x8a5a2e);
      deer.translate(s.x, s.y + 2.25, s.z); parts.push(deer);
      const head = coloured(new THREE.BoxGeometry(0.28, 0.28, 0.13).toNonIndexed(), 0x8a5a2e);
      head.translate(s.x, s.y + 2.6, s.z); parts.push(head);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildDeer() {
    const parts: THREE.BufferGeometry[] = [];
    const body = coloured(new THREE.BoxGeometry(1.25, 0.65, 0.5).toNonIndexed(), 0x9a6533);
    body.translate(0, 0.85, 0); parts.push(body);
    const neck = coloured(new THREE.BoxGeometry(0.28, 0.55, 0.28).toNonIndexed(), 0x9a6533);
    neck.translate(0.62, 1.25, 0); parts.push(neck);
    const head = coloured(new THREE.BoxGeometry(0.45, 0.3, 0.3).toNonIndexed(), 0x7a4f26);
    head.translate(0.9, 1.55, 0); parts.push(head);
    const antler1 = coloured(new THREE.BoxGeometry(0.35, 0.1, 0.08).toNonIndexed(), 0xd8c9a8);
    antler1.translate(0.95, 1.8, 0.12); parts.push(antler1);
    const antler2 = coloured(new THREE.BoxGeometry(0.35, 0.1, 0.08).toNonIndexed(), 0xd8c9a8);
    antler2.translate(0.95, 1.8, -0.12); parts.push(antler2);
    for (const [lx, lz] of [[-0.45, 0.16], [-0.45, -0.16], [0.45, 0.16], [0.45, -0.16]] as [number, number][]) {
      const leg = coloured(new THREE.BoxGeometry(0.12, 0.7, 0.12).toNonIndexed(), 0x6e4420);
      leg.translate(lx, 0.35, lz); parts.push(leg);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.deerGeo = geo; this.geos.push(geo);
    const mat = mats.std({ vertexColors: true, roughness: 0.85 });
    for (let i = 0; i < 2; i++) {
      const d = new THREE.Mesh(geo, mat);
      d.castShadow = false;
      d.visible = false;
      this.group.add(d);
      this.deer.push(d);
    }
  }

  private spawnRival() {
    this.clearRival();
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
    const s = this.signs[0];
    try {
      this.rival = this.game.spawnVehicle(kind, _v.set(s.x - 6, s.y + 0.9, s.z), Math.PI / 2, 0xc0392b);
      if (this.rival) this.rival.input.handbrake = false;
    } catch { this.rival = null; }
    this.rivalIdx = 0; this.rivalBeat = -1;
  }

  private clearRival() {
    const r = this.rival; this.rival = null;
    if (r && !r.destroyed && this.game.player.vehicle !== r) {
      try { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; this.game.removeVehicle(r); } catch { /* gone */ }
    }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.inHours()) { this.game.hud.toast('DEER DASH CLOSED', 'Open 06:00-18:00'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Drive to the first sign, then hold the horn'); return; }
    this.active = true; this.timeLeft = DASH_TIME; this.idx = 0; this.signAt = this.game.time;
    this.boltTimer = BOLT_EVERY; this.boltLeft = 0; this.boltPenaltyUsed = false; this.acc = 0;
    this.spawnRival();
    this.refreshRings();
    const s = this.signs[0]; this.blip.x = s.x; this.blip.z = s.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'deer-crossing-dash', text: 'Horn the herd at 4 crossing signs' });
    this.game.hud.toast('DEER CROSSING DASH', '4 signs in order - hold the horn at each one');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private refreshRings() {
    for (let i = 0; i < this.rings.length; i++) {
      const h = this.rings[i]; if (!h) continue;
      if (!this.active) { h.setVisible(false); continue; }
      h.setVisible(true);
      if (i < this.idx) h.setColor(0x3cdc5a);
      else if (i === this.idx) h.setColor(this.boltLeft > 0 ? 0xff4444 : 0xffd23f);
      else h.setColor(0x445566);
    }
  }

  private clearSign() {
    if (!this.active || this.idx >= this.signs.length) return;
    const fast = this.game.time - this.signAt < 40;
    let pay = fast ? PAY.petty * 2 : PAY.petty;
    let note = fast ? 'FAST CLEAR - DOUBLE' : 'HERD CLEARED';
    if (this.boltLeft > 0 && !this.boltPenaltyUsed) {
      this.boltPenaltyUsed = true;
      this.timeLeft -= PENALTY;
      note = 'BOLT CLEAR -10s';
      this.game.hud.toast(note, 'The herd bolted as you cleared it');
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'deer crossing cleared' });
    if (this.boltLeft <= 0) this.game.hud.toast(note, `+${pay} dollars`);
    else this.game.hud.toast(note, `+${pay} dollars - keep going`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.65);
    this.idx++;
    if (this.idx >= this.signs.length) { this.end(true, 'ROAD OPEN'); return; }
    this.signAt = this.game.time;
    this.boltPenaltyUsed = false;
    const s = this.signs[this.idx]; this.blip.x = s.x; this.blip.z = s.z;
    this.refreshRings();
  }

  private end(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearRival();
    for (const d of this.deer) d.visible = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'deer-crossing-dash' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'deer crossing dash finished' });
      this.game.hud.toast('ROAD OPEN', `${why} - +${PAY.big} dollars`);
      if (this.idx > this.best) { this.best = this.idx; try { localStorage.setItem('havocbay-deer-dash', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else this.game.hud.toast('DASH FAILED', why);
    this.setHud('');
    this.refreshRings();
  }

  private tickSecond() {
    if (!this.active) return;
    this.timeLeft -= 1;
    this.boltTimer -= 1;
    if (this.boltTimer <= 0) {
      this.boltTimer = BOLT_EVERY; this.boltLeft = BOLT_LEN; this.boltPenaltyUsed = false;
      this.game.hud.toast('HERD BOLTS!', 'Clear the sign before they scatter');
      this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.4);
    }
    if (this.boltLeft > 0) this.boltLeft -= 1;
    if (this.timeLeft <= 0) this.end(false, 'OUT OF TIME');
  }

  private driveRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed) { this.rival = null; return; }
    if (this.rivalIdx >= this.signs.length) { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; return; }
    const t = this.signs[this.rivalIdx];
    const dx = t.x - r.position.x, dz = t.z - r.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 6) {
      this.rivalIdx++;
      if (this.rivalIdx > this.idx && this.rivalBeat !== this.rivalIdx) {
        this.rivalBeat = this.rivalIdx;
        this.timeLeft -= PENALTY;
        this.game.hud.toast('RIVAL AHEAD', `Overtaken - -${PENALTY}s`);
        if (this.timeLeft <= 0) this.end(false, 'RIVAL TOOK THE ROAD');
      }
      return;
    }
    const desired = Math.atan2(dx, dz);
    let diff = desired - r.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    r.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    r.input.throttle = Math.abs(diff) > 1.9 && dist < 25 ? -0.6 : dist < 8 ? 0.35 : 0.8;
    r.input.handbrake = false;
    void dt;
  }

  private placeDeer(t: number) {
    if (!this.active) { for (const d of this.deer) d.visible = false; return; }
    const s = this.signs[this.idx];
    const bolting = this.boltLeft > 0;
    for (let i = 0; i < this.deer.length; i++) {
      const d = this.deer[i]; if (!d) continue;
      d.visible = true;
      if (bolting) {
        const run = (BOLT_LEN - this.boltLeft) * 9 + i * 2.5;
        d.position.set(s.x + 5 + run, s.y + Math.abs(Math.sin(t * 10 + i * 2)) * 0.18, s.z + 3.5 - i * 2.2);
        d.rotation.y = Math.PI / 2;
      } else {
        d.position.set(s.x + 4.5 + i * 1.6, s.y + Math.sin(t * 1.6 + i * 1.7) * 0.04, s.z + 3.2 - i * 2.4);
        d.rotation.y = Math.sin(t * 0.7 + i * 2.1) * 0.5;
      }
    }
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: _v.set(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const t = this.game.time;
    this.placeDeer(t);
    if (!this.active) {
      this.startRing.set(CX, this.signs[0].y + 0.15, CZ, 3.4 + Math.sin(t * 3) * 0.4);
      this.startRing.setColor(this.inHours() ? 0x38e0ff : 0x445566);
      const p = this.game.player.position;
      const dStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
      if (dStart < 100 && this.inHours() && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'deer-dash-start', x: CX, y: 1, z: CZ, r: 8, priority: 5, hold: HOLD_S, vehicleOk: true,
          label: `Start Deer Dash - 4 signs, ${PAY.big} dollars`, act: () => this.start() });
        this.setHud(`DEER CROSSING DASH - 4 signs in ${DASH_TIME}s, horn the herd at each`);
      } else if (dStart < 100) this.setHud(this.inHours() ? 'Need a car for the Deer Dash' : 'Deer Dash open 06:00-18:00');
      else this.setHud(this.best ? `DEER CROSSING DASH - best ${this.best} crossings, 06:00-18:00` : '');
      return;
    }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tickSecond(); if (!this.active) return; }
    const s = this.signs[this.idx];
    const cur = this.rings[this.idx];
    if (cur) cur.set(s.x, s.y + 0.15, s.z, 2.2 + Math.sin(t * 4) * 0.25);
    if (this.boltLeft > 0) this.refreshRings();
    this.game.frameBlips.push(this.blip);
    (this.game as any).interact?.offer({ id: `deer-dash-${this.idx}`, x: s.x, y: 1, z: s.z, r: 8, priority: 8, hold: HOLD_S, vehicleOk: true,
      label: `Hold to horn - clear sign ${this.idx + 1} of 4 - ${PAY.petty} dollars`, act: () => this.clearSign() });
    this.driveRival(dt);
    this.setHud(`SIGN ${this.idx + 1}/4  TIME ${Math.max(0, Math.ceil(this.timeLeft))}s  ${this.boltLeft > 0 ? 'HERD BOLTING!' : 'HORN AT THE SIGN'}  UNDER 40s PAYS DOUBLE`);
  }

  debug() { return { active: this.active, visible: this.group.visible, sign: this.idx, timeLeft: Math.ceil(this.timeLeft), bolt: this.boltLeft, rivalIdx: this.rivalIdx, best: this.best }; }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.active = false;
    this.clearRival();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const h of this.rings) h.remove();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).deerCrossingDash;
  }
}
