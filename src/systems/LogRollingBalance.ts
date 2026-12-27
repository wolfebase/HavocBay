// clearing: 24
/**
 * Log Rolling Balance - stay on top while it turns.
 * A log rolls under the player's feet in a forest clearing: shift weight with
 * A/D (the phone stick) and step along the log with W/S. The longer you stay,
 * the faster it rolls. 30 s on top pays PAY.job, 45 s pays PAY.score; falling
 * off costs PAY.petty and the roll restarts. Petty entry, 4-minute session,
 * open 09:00-18:00 at (2060, -1610), ground y 72.1.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 2060, CZ = -1610;
const NEAR = 300;
const RUN_TIME = 240;
const LOG_R = 0.55, LOG_HALF = 6;       // log radius, half length (axis along z)
const OPEN_H = 9, CLOSE_H = 18;
const _m = new THREE.Matrix4();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

export class LogRollingBalance implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private logGroup = new THREE.Group();
  private rings!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 72.1;
  private active = false;
  private timeLeft = RUN_TIME;
  private stay = 0;                 // seconds on top in the current attempt
  private paidJob = false;
  private paidScore = false;
  private falls = 0;
  private roll = 0;                 // log rotation, radians
  private rollSpeed = 0.35;         // rad/s, grows while you stay
  private lean = 0;                // -1..1 across the log
  private leanV = 0;
  private along = 0;               // -LOG_HALF..LOG_HALF along the log
  private checkT = 0;               // 10 Hz balance check accumulator
  private ringBand = -1;            // last colour band painted on the rings
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).logRollingBalance = this;
    this.group.name = 'log-rolling-balance';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 72.1 */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.5, 1, 1.5) });
    this.poseRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'logroll', name: 'LOG ROLL', glyph: 'L', bg: '#7a4a1f',
      rows: () => [
        { t: 'Log Rolling', s: this.active ? `${Math.ceil(this.timeLeft)}s left - ${Math.floor(this.stay)}s on top` : this.open() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffd23f' },
        { t: 'Step on the log', s: `${PAY.petty} dollars entry`, act: () => this.start() },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    // Ground pad + approach boards, one merged mesh.
    const pad = [
      part(new THREE.BoxGeometry(20, 0.22, 20), CX, this.gy + 0.11, CZ),
      part(new THREE.BoxGeometry(3.2, 0.14, 5), CX, this.gy + 0.24, CZ + 8.6),
      part(new THREE.BoxGeometry(3.2, 0.14, 5), CX, this.gy + 0.24, CZ - 8.6),
    ];
    const padMesh = mergeGeometries(pad, false);
    pad.forEach((p) => p.dispose());
    if (padMesh) {
      const m = new THREE.Mesh(padMesh, mats.std({ color: 0x9a8f6f, roughness: 0.95 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // Two A-frame trestles under the log, merged steel + wood.
    const trestle: THREE.BufferGeometry[] = [];
    for (const dz of [-4.6, 4.6]) {
      for (const s of [-1, 1]) {
        trestle.push(part(new THREE.BoxGeometry(0.28, 1.15, 0.28), CX + s * 0.62, this.gy + 0.58, CZ + dz, s * 0.55));
        trestle.push(part(new THREE.BoxGeometry(0.24, 0.24, 0.24), CX + s * 0.62, this.gy + 0.14, CZ + dz));
      }
      trestle.push(part(new THREE.BoxGeometry(1.7, 0.18, 0.3), CX, this.gy + 1.08, CZ + dz));
      trestle.push(part(new THREE.BoxGeometry(0.3, 0.7, 0.3), CX, this.gy + 0.35, CZ + dz));
    }
    const trestleMesh = mergeGeometries(trestle, false);
    trestle.forEach((p) => p.dispose());
    if (trestleMesh) {
      const m = new THREE.Mesh(trestleMesh, mats.std({ color: 0x6b4a2c, roughness: 0.85 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // The log itself: bark cylinder + pale cut ends + painted bands, merged, spun about z.
    this.logGroup.position.set(CX, this.gy + LOG_R + 0.12, CZ);
    const logParts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(LOG_R, LOG_R, LOG_HALF * 2, 14), 0, 0, 0, Math.PI / 2),
      part(new THREE.CylinderGeometry(LOG_R * 0.96, LOG_R * 0.96, 0.12, 14), 0, 0, LOG_HALF + 0.02, Math.PI / 2),
      part(new THREE.CylinderGeometry(LOG_R * 0.96, LOG_R * 0.96, 0.12, 14), 0, 0, -LOG_HALF - 0.02, Math.PI / 2),
    ];
    for (const dz of [-3, 0, 3]) {
      const band = new THREE.TorusGeometry(LOG_R * 1.01, 0.05, 6, 18).rotateY(Math.PI / 2);
      band.translate(0, 0, dz);
      logParts.push(band.toNonIndexed());
    }
    const logGeo = mergeGeometries(logParts, false);
    logParts.forEach((p) => p.dispose());
    if (logGeo) {
      const m = new THREE.Mesh(logGeo, mats.std({ color: 0x7a5230, roughness: 0.9 }));
      m.castShadow = false; m.receiveShadow = true;
      this.logGroup.add(m);
    }
    this.group.add(this.logGroup);
    // Dressing, one line each: gantry at the start, stall, lamps and floodlight.
    props.add(this.group, 'gantry', { x: CX, y: this.gy, z: CZ - 9.5, rotY: 0, text: 'LOG ROLL', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX - 8.5, y: this.gy, z: CZ + 5, rotY: 0.35, text: 'LOG ROLL', color: 0xd98a2b });
    props.add(this.group, 'lamp', { x: CX + 8.5, y: this.gy, z: CZ - 5.5 });
    props.add(this.group, 'floodlight', { x: CX - 8.5, y: this.gy, z: CZ - 6, rotY: 0.6 });
    props.add(this.group, 'bench', { x: CX + 8.5, y: this.gy, z: CZ + 5.5, rotY: -0.3 });
    props.add(this.group, 'crates', { x: CX + 11.5, y: this.gy, z: CZ + 8.5, rotY: 0.4, color: 0xd98a2b });
  }

  private poseRings() {
    const spots: [number, number][] = [[-1.6, -4.6], [1.6, -4.6], [-1.6, 4.6], [1.6, 4.6]];
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX + spots[i][0], this.gy + 0.28, CZ + spots[i][1]);
      this.rings.setMatrixAt(i, _m);
    }
    this.paintRings(0);
  }

  private paintRings(band: number) {
    if (band === this.ringBand) return;
    this.ringBand = band;
    const col = band === 0 ? 0x3cdc5a : band === 1 ? 0xffc833 : 0xff5533;
    for (let i = 0; i < 4; i++) this.rings.handles[i].setColor(col);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('LOG ROLL CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'log rolling entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true;
    this.timeLeft = RUN_TIME; this.stay = 0; this.falls = 0;
    this.paidJob = false; this.paidScore = false;
    this.lean = 0; this.leanV = 0; this.along = 0; this.rollSpeed = 0.35;
    this.game.bus.emit('mission', { kind: 'start', id: 'log-rolling-balance', text: 'Stay on top of the log' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.pinPlayer();
    this.setHud('ON TOP - shift weight with the stick or A/D');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.paintRings(0);
  }

  private pinPlayer() {
    const x = CX + this.lean * 0.45;
    const z = CZ + this.along;
    const y = this.gy + LOG_R + 0.12 + LOG_R * Math.cos(this.lean * 0.6) + 1.0;
    try {
      this.game.player.body.setTranslation({ x, y, z }, true);
      this.game.player.velocity.set(0, 0, 0);
      this.game.player.facing = 0;
    } catch { /* body gone: the run still ends on the next check */ }
  }

  private fall() {
    const lost = takeUpTo(this.game, PAY.petty, 'fell off the log');
    this.falls++;
    this.stay = 0; this.paidJob = false; this.paidScore = false;
    this.lean = 0; this.leanV = 0; this.along = 0; this.rollSpeed = 0.35;
    this.game.hud.toast('OFF THE LOG', lost > 0 ? `-${lost} dollars - the roll restarts` : 'The roll restarts');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.pinPlayer();
  }

  private endSession(ok: boolean) {
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'log-rolling-balance' });
    this.game.hud.toast(ok ? 'LOG ROLL DONE' : 'TIME UP', ok ? 'You held the log' : `${this.falls} fall(s) this session`);
    this.setHud('');
    this.paintRings(0);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.stop(); return; }
    const d = Math.min(dt, 0.05);
    // Idle show: the log creeps so the spot always moves.
    this.roll += (this.active ? this.rollSpeed : 0.15) * d;
    this.logGroup.rotation.z = this.roll;
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.open()
        && (p.x - CX) ** 2 + (p.z - (CZ - 9.5)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'log-rolling-start', x: CX, y: this.gy + 1, z: CZ - 9.5, r: 6, priority: 3,
          label: `Step on the log - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endSession(this.falls === 0 || this.stay >= 15); return; }
    // Balance: the turning surface drives lean; A/D (or the stick) counters it.
    const ax = this.game.input.axis('KeyA', 'KeyD');
    this.leanV += (this.lean * 2.1 + Math.sin(this.roll) * 1.15 - ax * 3.4) * d;
    this.leanV *= Math.max(0, 1 - 1.4 * d);
    this.lean += this.leanV * d;
    this.along += this.game.input.axis('KeyS', 'KeyW') * 2.3 * d;
    this.along = Math.max(-LOG_HALF + 0.4, Math.min(LOG_HALF - 0.4, this.along));
    this.rollSpeed = Math.min(1.15, 0.35 + this.stay * 0.011);
    this.pinPlayer();
    // 10 Hz: fall check, milestones, ring colour, HUD.
    this.checkT += d;
    if (this.checkT >= 0.1) {
      this.checkT = 0;
      this.stay += 0.1;
      if (Math.abs(this.lean) >= 1) { this.fall(); return; }
      this.paintRings(Math.abs(this.lean) < 0.4 ? 0 : Math.abs(this.lean) < 0.75 ? 1 : 2);
      if (this.stay >= 30 && !this.paidJob) {
        this.paidJob = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'log roll 30 seconds' });
        this.game.hud.toast('30 SECONDS ON TOP', `+${PAY.job} dollars`);
      }
      if (this.stay >= 45 && !this.paidScore) {
        this.paidScore = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'log roll 45 seconds' });
        this.game.hud.toast('45 SECONDS ON TOP', `+${PAY.score} dollars`);
      }
      this.setHud(`ON TOP ${Math.floor(this.stay)}s - ${Math.ceil(this.timeLeft)}s left - shift weight with A/D or the stick`);
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stay: Math.floor(this.stay), lean: +this.lean.toFixed(3), rollSpeed: +this.rollSpeed.toFixed(3), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), falls: this.falls, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !m.geometry.userData.shared) m.geometry.dispose();
    });
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).logRollingBalance;
  }
}
