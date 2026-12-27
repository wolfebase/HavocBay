import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -300, CZ = 340; // pavement south of street z = 328
const ROAD_Z = 328, LANE = 334.4; // eastbound lane, 6.4 m south of centre
const GAP_X = -300; // kerb gap the quarry brakes for
const START_X = -362, END_X = -262;
const NEAR = 300, CRUISE = 7.5, COP_GAP0 = 17;
const _v = new THREE.Vector3();

export class SunsetNorthPavementChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle | null = null;
  private gapRing: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6b4a', size: 9 };
  private disposed = false;
  private active = false;
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private officer: CharacterModel | null = null;
  private timeLeft = 75;
  private clean = 0;
  private braking = false;
  private brakedThisPass = false;
  private brakeHold = 0;
  private callCd = 0;
  private checkAcc = 0;
  private heatAcc = 0;
  private nextAuto = 0;
  private lastHour = -1;

  constructor(private game: Game) {
    (game as any).sunsetNorthPavementChase = this;
    this.group.name = 'sunset-north-pavement-chase';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = game.time + 180;
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private hour(): number { const h = this.game.gfx.timeOfDay; return typeof h === 'number' && isFinite(h) ? h : 17; }
  private open(): boolean { const h = this.hour(); return h >= 16 && h < 23; }
  busy(): boolean { return this.active; }

  private build() {
    // At rest: only the CHASE neon sign and one 3 m ring at CX, CZ.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'CHASE', color: 0xff6b4a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x2fd8c8, owner: this.group });
    this.gapRing = inst.add('ring', { x: GAP_X, y: 0.06, z: LANE, scale: 2.6, color: 0xff6b4a, owner: this.runGroup });
    this.gapRing.setVisible(false);
    this.beam = inst.add('beam', { x: GAP_X, y: 0, z: LANE, sx: 1.2, sy: 14, sz: 1.2, color: 0xff6b4a, owner: this.runGroup });
    this.beam.setVisible(false);
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.4));
      m.object.position.set(CX - 3, 0, CZ + 0.5);
      m.object.rotation.y = Math.PI; // face the road (-z)
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.officer = m;
    } catch { this.officer = null; }
  }

  private trySpawn(kind: string, x: number, z: number, color: number): Vehicle | null {
    try {
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      const v = this.game.spawnVehicle(k, new THREE.Vector3(x, 0.9, z), Math.PI / 2, color);
      if (v) { v.driver = 'ai'; v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v ?? null;
    } catch { return null; }
  }

  private spawnRun() {
    this.brakedThisPass = false; this.braking = false;
    this.removeCars();
    this.quarry = this.trySpawn('sports', START_X, LANE, 0xff6b4a);
    this.cop = this.trySpawn('police', START_X - COP_GAP0, LANE, 0x1a4fd8);
    if (this.cop && this.cop.input) this.cop.input.handbrake = false;
  }

  private removeCars() {
    for (const c of [this.quarry, this.cop]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.quarry = null; this.cop = null;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.clean = 0; this.braking = false; this.brakedThisPass = false;
    this.brakeHold = 0; this.callCd = 0; this.checkAcc = 0; this.heatAcc = 0;
    this.runGroup.visible = true;
    this.spawnRun();
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-north-pavement-chase', text: 'Call roadblocks while the quarry brakes' });
    this.game.hud.toast('SUNSET CHASE', `Call a roadblock on the brake - ${PAY.job} dollars for 4 clean calls`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.braking = false; this.setHud('');
    this.runGroup.visible = false;
    this.removeCars();
    this.beam?.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-north-pavement-chase' });
    this.game.hud.toast('CHASE OVER', `${this.clean}/4 clean roadblocks`);
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finishWin() {
    this.active = false; this.braking = false; this.setHud('');
    this.runGroup.visible = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset roadblocks' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-north-pavement-chase' });
    this.game.hud.toast('ROADBLOCKED!', `4 clean calls - +${PAY.job} dollars`);
    this.removeCars();
  }

  private callRoadblock() {
    if (!this.active || this.callCd > 0) return;
    if (this.braking) {
      this.clean++;
      this.callCd = 4;
      try { this.game.wanted.addHeat(10); } catch { /* wanted missing */ }
      this.game.hud.toast('ROADBLOCK!', `Clean call ${this.clean}/4 - he brakes, you strike`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _v.set(GAP_X, 1, LANE) });
      if (this.clean >= 4) this.finishWin();
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.callCd = 3;
      this.game.hud.toast('TOO WIDE', 'Wide call - 10 seconds gone. Wait for the brake');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(GAP_X, 1, LANE) });
    }
  }

  private drive(v: Vehicle | null, target: number) {
    if (!v || v.destroyed) return;
    const diff = Math.atan2(Math.sin(Math.PI / 2 - v.yaw), Math.cos(Math.PI / 2 - v.yaw));
    v.input.handbrake = false;
    v.input.steer = THREE.MathUtils.clamp(-diff * 1.8, -1, 1);
    v.input.throttle = v.speed < target - 0.5 ? 0.85 : v.speed > target + 0.5 ? -0.5 : 0.15;
  }

  private stepQuarry(d: number) {
    const q = this.quarry;
    if (!q || q.destroyed) return;
    const ahead = GAP_X - q.position.x; // >0 approaching, <0 past
    let target = CRUISE;
    if (!this.brakedThisPass && ahead > 0 && ahead < 15) target = 1.2;
    if (this.braking) {
      this.brakeHold -= d;
      if (this.brakeHold <= 0 || ahead < -3) { this.braking = false; this.brakedThisPass = true; target = CRUISE; }
    } else if (ahead > 0 && ahead < 15 && Math.abs(q.speed) < 4.2) {
      this.braking = true; this.brakeHold = 4.5;
    }
    if (ahead < -3) this.brakedThisPass = true;
    this.drive(q, target);
    if (q.position.x > END_X) this.spawnRun();
  }

  private stepCop() {
    const c = this.cop, q = this.quarry;
    if (!c || c.destroyed) return;
    if (!q || q.destroyed) { this.drive(c, CRUISE); return; }
    const gap = q.position.x - c.position.x;
    if (gap < 3.5) { this.stop(); return; }
    this.drive(c, this.braking ? CRUISE + 3.5 : Math.max(4, CRUISE - 1.2));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.lastHour = this.hour();
    if (this.active && this.officer && cam.x - CX < 130 && cam.z - CZ < 130 && Math.abs(cam.x - CX) < 130 && Math.abs(cam.z - CZ) < 130) this.officer.update(d);
    if (!this.active) {
      if (this.lastHour >= 16 && this.lastHour < 23 && this.game.time >= this.nextAuto) {
        this.nextAuto = this.game.time + 360;
        this.start();
      }
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'sunset-north-pavement-chase-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Sunset Chase - call roadblocks on the brake, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    this.callCd = Math.max(0, this.callCd - d);
    if (this.timeLeft <= 0 || this.game.dead) { this.stop(); return; }
    this.stepQuarry(d);
    if (!this.active) return;
    this.stepCop();
    if (!this.active) return;
    // 10 Hz check only while live: heat, brake beam, offer
    this.checkAcc += d;
    this.heatAcc += d;
    if (this.heatAcc >= 1) { this.heatAcc = 0; try { this.game.wanted.addHeat(3); } catch { /* wanted missing */ } }
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.beam?.setVisible(this.braking);
      if (this.braking) this.beam?.set(GAP_X, 0, LANE, 1);
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - GAP_X) ** 2 + (p.z - LANE) ** 2 < 900) {
        (this.game as any).interact?.offer({
          id: 'sunset-north-pavement-chase-call', x: GAP_X, y: 1, z: LANE, r: 30, priority: 5, vehicleOk: true,
          label: this.braking ? `CALL ROADBLOCK NOW - he's braking! (${this.clean}/4)` : `Call roadblock - wait for the brake (${this.clean}/4)`,
          act: () => this.callRoadblock(),
        });
      }
      if (this.quarry && !this.quarry.destroyed) { this.blip.x = this.quarry.position.x; this.blip.z = LANE; }
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`SUNSET CHASE ${this.clean}/4 CLEAN  ${Math.ceil(this.timeLeft)}s${this.braking ? '  HE IS BRAKING - CALL NOW' : '  wait for the brake at the gap'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, braking: this.braking, clean: this.clean, timeLeft: Math.ceil(this.timeLeft), quarry: !!this.quarry && !this.quarry.destroyed, cop: !!this.cop && !this.cop.destroyed, hour: this.hour(), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    this.removeCars();
    this.ring?.remove(); this.ring = null;
    this.gapRing?.remove(); this.gapRing = null;
    this.beam?.remove(); this.beam = null;
    this.officer = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sunsetNorthPavementChase;
  }
}
