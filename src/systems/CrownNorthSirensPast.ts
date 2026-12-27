import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 184, CZ = -480, STREET_Z = -492;
const STOLEN_Z = STREET_Z + 3.2, COP_Z = STREET_Z - 3.2;
const NEAR = 300, PERIOD = 3, LOUD_MIN = 0.6, GOAL_STEPS = 6;
const FIRST_DELAY = 12, REPEAT_DELAY = 300;

export class CrownNorthSirensPast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private lookout: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private duration = 75;
  private nextAt = 0;
  private steps = 0;
  private penaltyT = 0;
  private waveCd = 0;
  private tickAcc = 0;
  private lastLoud = false;
  private stolen: Vehicle | null = null;
  private cop: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).crownNorthSirensPast = this;
    this.group.name = 'crown-north-sirens-past';
    this.liveGroup.name = 'crown-north-sirens-past-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    this.nextAt = this.game.time + FIRST_DELAY;
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: -481, rotY: Math.PI, text: 'SIRENS', color: 0xff3b3b });
    props.add(this.liveGroup, 'lamp', { x: 179.5, z: -482, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: 188.5, z: -482, rotY: Math.PI, color: 0xffe6a3 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff4444, owner: this.group });
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', true, () => 0.31));
      m.object.position.set(186.5, 0, -478.5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.liveGroup.add(m.object);
      this.lookout = m;
    } catch { this.lookout = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9a8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, steps: this.steps, goal: GOAL_STEPS, loud: this.loudest(), timeLeft: this.live ? Math.max(0, this.duration - this.liveT) : 0 };
  }

  start(): boolean {
    if (this.live || this.disposed) return this.live;
    this.live = true;
    this.liveGroup.visible = true;
    this.liveT = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.steps = 0;
    this.penaltyT = 0;
    this.waveCd = 0;
    this.spawnPair();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-sirens-past', text: 'Step in on the loudest siren' });
    this.game.hud.toast('CHASE ON THE KERB', 'Step in when the siren is loudest');
    return true;
  }

  stop(): void { this.endChase(false); }

  private loudness(): number {
    if (!this.live) return 0;
    return (Math.sin(((this.liveT % PERIOD) / PERIOD) * Math.PI * 2 - Math.PI / 2) + 1) / 2;
  }
  private loudest(): boolean { return this.live && this.loudness() >= LOUD_MIN; }

  private kind(primary: string, fallback: string): string { return primary in VEHICLE_SPECS ? primary : fallback; }

  private spawnCar(kind: string, x: number, z: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), Math.PI / 2, color);
      v.driver = 'ai';
      v.input.handbrake = false;
      v.input.throttle = 0.9;
      v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private spawnPair(): void {
    this.clearCars();
    this.stolen = this.spawnCar(this.kind('sports', 'sedan'), 138, STOLEN_Z, 0xd8c31f);
    this.cop = this.spawnCar(this.kind('police', 'sedan'), 124, COP_Z, 0xf2f2f2);
  }

  private clearCars(): void {
    for (const v of [this.stolen, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.stolen = null; this.cop = null;
  }

  private endChase(banked: boolean): void {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.clearCars();
    this.nextAt = this.game.time + REPEAT_DELAY;
    this.setHud('');
    if (banked) this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-sirens-past' });
  }

  private stepIn(): void {
    if (!this.live || this.penaltyT > 0) return;
    if (this.loudest()) {
      this.steps++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'siren step' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('SIREN STEP', `+${PAY.petty} dollars - ${this.steps}/${GOAL_STEPS}`);
      if (this.steps >= GOAL_STEPS) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'chase banked' });
        this.game.hud.toast('CHASE BANKED', `+${PAY.job} dollars`);
        this.endChase(true);
      }
    } else {
      this.penaltyT = 10;
      this.game.hud.toast('TOO QUIET', 'Wait for the loudest siren - 10s');
    }
  }

  private waveOn(): void {
    if (!this.live || this.waveCd > 0) return;
    this.waveCd = 8;
    if (this.stolen && !this.stolen.destroyed) this.stolen.input.throttle = 1;
    this.game.wanted.addHeat(60);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wave the stolen car on' });
    this.game.hud.toast('WAVED HIM ON', `+${PAY.petty} dollars - heat up`);
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = near && this.live;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.penaltyT > 0) this.penaltyT -= d;
    if (this.waveCd > 0) this.waveCd -= d;
    if (!this.live && this.game.time >= this.nextAt) this.start();
    if (this.live) {
      this.liveT += d;
      if (this.liveT >= this.duration) { this.endChase(false); this.game.hud.toast('CHASE GONE', 'Next siren in 5 minutes'); }
    }
    const loud = this.loudest();
    if (loud !== this.lastLoud) {
      this.lastLoud = loud;
      this.ring.setColor(loud ? 0xff2222 : 0x8888ff);
    }
    if (this.live) {
      const pulse = 1.6 + this.loudness() * 1.4;
      this.ring.set(CX, 0.05, CZ, Math.min(3, pulse));
      this.setHud(this.penaltyT > 0 ? `TOO QUIET - ${Math.ceil(this.penaltyT)}s` : `SIREN ${Math.round(this.loudness() * 100)}% - ${this.steps}/${GOAL_STEPS} steps - ${Math.ceil(Math.max(0, this.duration - this.liveT))}s`);
    } else {
      this.ring.set(CX, 0.05, CZ, 2.5);
      this.setHud('');
    }
    if (this.live && this.lookout && dx * dx + dz * dz < 120 * 120) this.lookout.update(d);
    this.offer();
    if (!this.live) return;
    this.tickAcc += d;
    if (this.tickAcc < 0.1) return;
    this.tickAcc = 0;
    for (const v of [this.stolen, this.cop]) {
      if (!v || v.destroyed) continue;
      if (this.game.player.vehicle === v) continue;
      v.input.handbrake = false;
      v.input.steer = 0;
      if (v.input.throttle === 0) v.input.throttle = 0.9;
    }
    if (this.stolen && !this.stolen.destroyed && this.stolen.position.x > 255) {
      if (this.cop && !this.cop.destroyed && this.cop.position.x > 255) this.spawnPair();
    }
  }

  private offer(): void {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (dist2 > 36) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    if (!this.live) {
      interact.offer({ id: 'crown-north-sirens-past-join', x: CX, y: 1, z: CZ, r: 4.5, priority: 3, label: 'Join the next chase', act: () => this.start() });
      return;
    }
    if (this.penaltyT <= 0) {
      interact.offer({
        id: 'crown-north-sirens-past-step', x: CX, y: 1, z: CZ, r: 4.5, priority: 3, hold: 1,
        label: this.loudest() ? `STEP IN NOW - siren loudest - +${PAY.petty} dollars` : 'Step in (quiet - 10s penalty)',
        act: () => this.stepIn(),
      });
    }
    if (this.stolen && !this.stolen.destroyed && this.waveCd <= 0) {
      const sd = (this.stolen.position.x - p.x) ** 2 + (this.stolen.position.z - p.z) ** 2;
      if (sd < 324) {
        interact.offer({ id: 'crown-north-sirens-past-wave', x: CX, y: 1, z: CZ, r: 4.5, priority: 4, hold: 0.5, label: 'Wave the stolen car on', act: () => this.waveOn() });
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).crownNorthSirensPast;
  }
}
