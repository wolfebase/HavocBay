import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 300, CZ = -12;
const NEAR = 300;
const LANE = -6.4; // eastbound lane on the z = 0 road (6.4 m off centre)
const YAW_EAST = Math.PI / 2;
const RUN_TIME = 240;
const ROUNDS = 5;
type Phase = 'idle' | 'wait' | 'cruise' | 'flash' | 'slam' | 'cool';

export class BrakeCheckDuel implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 300, z: LANE, color: '#ff3344', size: 9 };
  private ring: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private rival: Vehicle | null = null;
  private displayCar: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackBrake: THREE.MeshBasicMaterial | null = null;
  private fallbackX = 300;
  private fallbackSpeed = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private phase: Phase = 'idle';
  private phaseT = 0;
  private round = 1;
  private score = 0;
  private timeLeft = RUN_TIME;
  private warnDur = 0.65;
  private checkAcc = 0;
  private wasBraking = false;
  private brakingBeforeFlash = false;
  private brakeHold = 0;
  private beamX = -999;
  private best = 0;

  constructor(private game: Game) {
    (game as any).brakeCheckDuel = this;
    this.group.name = 'brake-check-duel';
    this.game.gfx.scene.add(this.group);
    this.build();
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-brake-check') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private hour(): number {
    const h = this.game.gfx.timeOfDay;
    return typeof h === 'number' && isFinite(h) ? h : 14;
  }
  private open(): boolean { return this.hour() >= 11 && this.hour() < 19; }
  busy(): boolean { return this.active; }

  private build() {
    // At rest on the pavement (z = -12, clear of the z = 0 lanes): only the one
    // lettered BRAKE sign and its 2.5 m ring. Cars appear only while a run is live.
    props.add(this.group, 'sign', { x: 300, z: -12, text: 'BRAKE', color: 0xff2244 });
    this.ring = inst.add('ring', { x: 300, y: 0.06, z: -12, scale: 2.5, color: 0xff3344, owner: this.group });
    this.beam = inst.add('beam', { x: 300, y: 0, z: LANE, sx: 1.4, sy: 20, sz: 1.4, color: 0xff3344, owner: this.group });
    this.beam.setVisible(false);
  }

  private trySpawn(kind: string, x: number, z: number, color: number): Vehicle | null {
    try {
      const spawn = (this.game as any).spawnVehicle;
      if (typeof spawn !== 'function') return null;
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      const v = spawn.call(this.game, k, new THREE.Vector3(x, 0.9, z), YAW_EAST, color) as Vehicle | null;
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v ?? null;
    } catch { return null; }
  }

  private spawnDisplayCar() { this.displayCar = this.trySpawn('sedan', 318, -12, 0x2a6fd8); }

  private removeDisplayCar() {
    if (this.displayCar && !this.displayCar.destroyed && this.game.player.vehicle !== this.displayCar) {
      try { (this.game as any).removeVehicle?.(this.displayCar); } catch { /* gone */ }
    }
    this.displayCar = null;
  }

  private spawnRival() {
    this.rival = this.trySpawn('muscle', 300, LANE, 0xd8322a);
    if (this.rival) return;
    // Procedural fallback: merged body + its own brake-light material.
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.85, 0.55, 4.3).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.1).toNonIndexed(); cabin.translate(0, 1.05, -0.2); parts.push(cabin);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8322a, roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false;
    const lampGeo = new THREE.BoxGeometry(1.6, 0.14, 0.08); this.myGeos.push(lampGeo);
    this.fallbackBrake = mats.uniqueBasic({ color: 0x550000 });
    const lamp = new THREE.Mesh(lampGeo, this.fallbackBrake);
    lamp.position.set(0, 0.62, -2.18);
    g.add(mesh, lamp);
    g.position.set(this.fallbackX, 0, LANE); g.rotation.y = YAW_EAST;
    this.group.add(g);
    this.fallback = g;
  }

  private removeRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { (this.game as any).removeVehicle?.(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.fallbackBrake = null;
  }

  private rivalPos(): { x: number; z: number } | null {
    if (this.rival && !this.rival.destroyed) return { x: this.rival.position.x, z: this.rival.position.z };
    if (this.fallback) return { x: this.fallbackX, z: LANE };
    return null;
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Brake-Check Duel runs 11:00-19:00'); return; }
    this.active = true;
    this.phase = 'wait'; this.phaseT = 0;
    this.round = 1; this.score = 0; this.timeLeft = RUN_TIME;
    this.brakingBeforeFlash = false; this.wasBraking = false; this.brakeHold = 0;
    this.fallbackX = 300; this.fallbackSpeed = 0;
    this.spawnRival();
    this.spawnDisplayCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'brake-check-duel', text: 'Match 5 brake lights' });
    this.game.hud.toast('BRAKE-CHECK DUEL', 'Get behind the rival, then brake on its light');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() { if (this.active) this.endRun(false); }

  private endRun(won: boolean) {
    if (!this.active) return;
    this.active = false; this.phase = 'idle';
    this.removeRival();
    this.removeDisplayCar();
    if (this.beam) this.beam.setVisible(false);
    if (this.score > this.best) { this.best = this.score; try { localStorage.setItem('havocbay-brake-check', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'brake-check gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'brake-check-duel' });
      this.game.hud.toast('GIG BANKED', `All 5 matched - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'brake-check-duel' });
      this.game.hud.toast('DUEL OVER', `Matched ${this.score}/${ROUNDS}`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private ensureHud() {
    if (this.hud) return;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private playerBraking(pv: Vehicle): boolean {
    return pv.input.handbrake || pv.input.throttle < -0.3;
  }

  private driveRival(dt: number, gap: number) {
    if (this.rival && !this.rival.destroyed) {
      const v = this.rival;
      switch (this.phase) {
        case 'wait': case 'cool': v.input.throttle = 0; v.input.handbrake = true; v.input.steer = 0; break;
        case 'flash': v.input.throttle = 0; v.input.handbrake = true; v.input.steer = 0; break;
        case 'slam': v.input.throttle = -1; v.input.handbrake = true; v.input.steer = 0; break;
        case 'cruise': {
          v.input.handbrake = false;
          v.input.steer = steerLane(v, 'z', LANE);
          if (gap < 4.5) v.input.throttle = 0;
          else if (v.speed < 13) v.input.throttle = 0.7;
          else if (v.speed > 15) v.input.throttle = -0.4;
          else v.input.throttle = 0.2;
          break;
        }
      }
      return;
    }
    if (!this.fallback) return;
    switch (this.phase) {
      case 'flash': this.fallbackSpeed = Math.max(0, this.fallbackSpeed - dt * 8); this.fallbackBrake!.color.setHex(0xff1100); break;
      case 'slam': this.fallbackSpeed = Math.max(0, this.fallbackSpeed - dt * 22); this.fallbackBrake!.color.setHex(0xff1100); break;
      case 'cruise': this.fallbackSpeed = THREE.MathUtils.clamp(this.fallbackSpeed + dt * 4, 0, gap < 4.5 ? 0 : 13); this.fallbackBrake!.color.setHex(0x550000); break;
      default: this.fallbackSpeed = 0; this.fallbackBrake!.color.setHex(0x550000); break;
    }
    this.fallbackX += this.fallbackSpeed * dt;
    this.fallback.position.x = this.fallbackX;
    if (this.fallbackX > 380) this.fallbackX = 260; // loop back along the road
  }

  private judgeSlam() {
    const pv = this.game.player.vehicle;
    const rp = this.rivalPos();
    const braking = pv && !pv.destroyed ? this.playerBraking(pv) || this.brakeHold > 0 : false;
    if (!braking && this.brakingBeforeFlash) {
      this.game.hud.toast('TOO EARLY', 'You braked before the light - draft lost');
      return;
    }
    if (this.brakingBeforeFlash) {
      this.game.hud.toast('TOO EARLY', 'Braked before the flash - no pay this round');
      return;
    }
    const gap = rp && pv ? rp.x - pv.position.x : 99;
    if (!braking) {
      if (gap < 7 || (rp && pv && Math.hypot(rp.x - pv.position.x, rp.z - pv.position.z) < 6)) {
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('REAR-ENDED', 'No brake on the slam - 10 seconds lost');
      } else {
        this.game.hud.toast('TOO LATE', 'The rival stopped - no pay this round');
      }
      return;
    }
    this.score++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'matched brake' });
    this.game.hud.toast('MATCHED', `+${PAY.job} dollars  ${this.score}/${ROUNDS}`);
  }

  private nextPhase() {
    this.phaseT = 0;
    if (this.phase === 'cruise') { this.phase = 'flash'; this.warnDur = 0.4 + Math.random() * 0.5; this.brakingBeforeFlash = this.wasBraking; }
    else if (this.phase === 'flash') this.phase = 'slam';
    else if (this.phase === 'slam') { this.judgeSlam(); this.phase = 'cool'; }
    else if (this.phase === 'cool') {
      this.round++;
      if (this.round > ROUNDS) { this.endRun(this.score >= ROUNDS); return; }
      this.brakingBeforeFlash = false; this.wasBraking = false; this.phase = 'wait';
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.ensureHud();
    const d = Math.min(dt, 0.05);
    const pv = this.game.player.vehicle;
    const rp = this.active ? this.rivalPos() : null;
    const gap = rp && pv ? rp.x - pv.position.x : 99;
    const nearRival = rp ? Math.hypot(this.game.player.position.x - rp.x, this.game.player.position.z - rp.z) < 25 : false;

    // Idle start offer: vehicleOk so phone players tap while driving.
    if (!this.active && !this.game.dead) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - 292, p.z - (-12)) < 14) {
        (this.game as any).interact?.offer({
          id: 'brake-check-start', x: 292, y: 1, z: -12, r: 14, priority: 3, vehicleOk: true,
          label: this.open() ? `Start Brake-Check Duel - ${PAY.job} dollars a match` : 'Brake-Check Duel - opens 11:00',
          act: () => this.start(),
        });
        this.setHud(this.open() ? 'BRAKE-CHECK - duel on the z 0 road, get in a car' : 'BRAKE-CHECK - opens 11:00');
      } else if (this.lastHud) this.setHud('');
    } else if (!this.active && this.lastHud) this.setHud('');

    if (!this.active) return;

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); return; }
    if (this.game.dead) { this.endRun(false); return; }
    if (!pv || pv.destroyed) { this.setHud(`BRAKE-CHECK ${this.score}/${ROUNDS} - get in a car, ${Math.ceil(this.timeLeft)}s left`); this.driveRival(d, 99); return; }

    // Phone brake: hold the handbrake into the next physics step.
    if (this.brakeHold > 0) { this.brakeHold -= d; pv.input.handbrake = true; }

    // 10 Hz reaction check, only near the rival.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (nearRival && (this.phase === 'cruise' || this.phase === 'flash' || this.phase === 'slam')) {
        this.wasBraking = this.playerBraking(pv) || this.brakeHold > 0;
      }
    }
    if (this.phase === 'flash' || this.phase === 'slam') {
      (this.game as any).interact?.offer({
        id: 'brake-check-brake', x: rp?.x ?? 300, y: 1, z: LANE, r: 30, priority: 5, vehicleOk: true,
        label: 'BRAKE NOW',
        act: () => { this.brakeHold = 0.6; },
      });
    }

    // Phase flow.
    this.phaseT += d;
    if (this.phase === 'wait') {
      const lined = Math.abs(pv.position.z - LANE) < 4.5 && gap > 3.5 && gap < 15 && pv.speed > 1;
      if (lined && this.phaseT > 0.5) { this.phase = 'cruise'; this.phaseT = 0; this._cruiseReady = false; }
      if (Math.abs(pv.position.z - LANE) > 12 || Math.abs(gap) > 40) this.phase = 'wait';
    } else if (this.phase === 'cruise') {
      if (this.phaseT > 2.5 + Math.random() * 0.001) { /* fallthrough below via timer */ }
      if (!this._cruiseReady) { this._cruiseReady = true; this._cruiseAt = this.phaseT + 2.2 + Math.random() * 2.5; }
      if (this.phaseT >= this._cruiseAt) this.nextPhase();
    } else if (this.phase === 'flash' && this.phaseT >= this.warnDur) this.nextPhase();
    else if (this.phase === 'slam' && this.phaseT >= 0.9) this.nextPhase();
    else if (this.phase === 'cool' && this.phaseT >= 1.6) this.nextPhase();

    this.driveRival(d, gap);

    if (this.beam && rp) {
      const vis = this.phase === 'flash' || this.phase === 'slam';
      if (vis && Math.abs(rp.x - this.beamX) > 0.5) { this.beam.set(rp.x, 0, rp.z, 1); this.beamX = rp.x; }
      this.beam.setVisible(vis);
    }
    if (rp) { this.blip.x = rp.x; this.blip.z = rp.z; this.game.frameBlips.push(this.blip); }
    const msg = this.phase === 'flash' ? `BRAKE! ${this.score}/${ROUNDS} - ${Math.ceil(this.timeLeft)}s left`
      : this.phase === 'wait' ? `Get behind the rival on the road - ${Math.ceil(this.timeLeft)}s left`
      : `BRAKE-CHECK ${this.score}/${ROUNDS} - round ${this.round} - ${Math.ceil(this.timeLeft)}s left`;
    this.setHud(msg);
  }
  private _cruiseReady = false;
  private _cruiseAt = 0;

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, round: this.round, score: this.score, timeLeft: Math.ceil(this.timeLeft), hour: this.hour(), rival: !!this.rivalPos() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeRival();
    this.removeDisplayCar();
    this.ring?.remove(); this.ring = null;
    this.beam?.remove(); this.beam = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).brakeCheckDuel;
  }
}
