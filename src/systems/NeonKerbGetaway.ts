import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 176, CZ = 232;
const LANE_X = 168.3;
const START_Z = CZ - 36;
const NEAR = 300;
const AUTO_FIRST = 30;
const AUTO_EVERY = 300;
const GOAL = 6;
const BOLT_WINDOW = 12;
type Phase = 'idle' | 'drive' | 'stop' | 'bolt' | 'reset' | 'off';

export class NeonKerbGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private ringN!: InstHandle;
  private ringS!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: Phase = 'idle';
  private car: Vehicle | null = null;
  private passenger: CharacterModel;
  private driver: CharacterModel;
  private carZ = START_Z;
  private phaseT = 0;
  private timeLeft = 0;
  private nextAuto = AUTO_FIRST;
  private good = 0;
  private jobPaid = false;
  private target: 'north' | 'south' = 'north';
  private px = CX;
  private pz = CZ;
  private callLock = 0;
  private checkAcc = 0;
  private blip = { x: CX, z: CZ, color: '#ff2fd6', size: 9 };

  constructor(private game: Game) {
    (game as any).neonKerbGetaway = this;
    this.group.name = 'neon-kerb-getaway';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'neon-kerb-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    // At rest a visitor sees only this: one GETAWAY neon and one 3 m ring.
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff2fd6, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ, rotY: Math.PI, text: 'GETAWAY', color: 0xff2fd6 });
    props.add(this.liveGroup, 'lamp', { x: CX - 1.5, z: CZ - 4.5 });
    props.add(this.liveGroup, 'cones', { x: CX - 3, z: CZ - 7.5, rotY: 0.3 });
    props.add(this.liveGroup, 'cones', { x: CX + 3, z: CZ + 3, rotY: -0.3 }); // 11 m off the z=246 road, on the pavement
    this.ringN = inst.add('ring', { x: CX, y: 0.05, z: CZ - 6, scale: 2.2, color: 0xffd23f, owner: this.liveGroup });
    this.ringS = inst.add('ring', { x: CX, y: 0.05, z: CZ + 6, scale: 2.2, color: 0xffd23f, owner: this.liveGroup });
    this.ringN.setVisible(false);
    this.ringS.setVisible(false);
    this.passenger = new CharacterModel(MODELS.woman);
    this.passenger.applyLook(randomLook('gang', true, () => 0.35));
    this.passenger.object.visible = false;
    this.driver = new CharacterModel(MODELS.man);
    this.driver.applyLook(randomLook('gang', false, () => 0.65));
    this.driver.object.visible = false;
    this.liveGroup.add(this.passenger.object, this.driver.object);
    this.passenger.whenReady.then(() => this.passenger.play('idle', 0)).catch(() => {});
    this.driver.whenReady.then(() => this.driver.play('idle', 0)).catch(() => {});
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9de8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.phase !== 'idle' && this.phase !== 'off'; }

  start() {
    if (this.busy() || this.disposed) return;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.good = 0;
    this.jobPaid = false;
    this.carZ = START_Z;
    this.phase = 'drive';
    this.phaseT = 0;
    this.liveGroup.visible = true;
    this.ringN.setVisible(true);
    this.ringS.setVisible(true);
    this.passenger.object.visible = false;
    this.driver.object.visible = false;
    this.spawnCar();
    this.game.hud.toast('KERB DROP', 'The car is coming - call the right kerb');
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-kerb-getaway', text: 'Call the kerb the passenger bolts to' });
  }

  stop() {
    if (!this.busy()) return;
    this.phase = 'off';
    this.liveGroup.visible = false;
    this.ringN.setVisible(false);
    this.ringS.setVisible(false);
    this.passenger.object.visible = false;
    this.driver.object.visible = false;
    this.clearCar();
    this.setHud('');
    this.nextAuto = AUTO_EVERY;
    this.game.bus.emit('mission', { kind: this.good >= GOAL ? 'pass' : 'fail', id: 'neon-kerb-getaway' });
  }

  private spawnCar() {
    this.clearCar();
    if (typeof this.game.spawnVehicle !== 'function') return;
    this.car = this.game.spawnVehicle('sports', new THREE.Vector3(LANE_X, 0.9, this.carZ), 0, 0xd81f6e);
    this.placeCar(this.carZ);
  }

  private placeCar(z: number) {
    const v = this.car;
    if (!v || v.destroyed) return;
    try {
      v.body.setTranslation({ x: LANE_X, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
    v.input.handbrake = true;
    v.input.throttle = 0;
    v.input.steer = 0;
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private beginBolt() {
    this.target = Math.random() < 0.5 ? 'north' : 'south';
    this.phase = 'bolt';
    this.phaseT = 0;
    this.callLock = 0;
    this.px = CX - 2.5;
    this.pz = CZ;
    this.passenger.object.visible = true;
    this.passenger.object.position.set(this.px, 0, this.pz);
    this.passenger.locomote(5);
    this.game.wanted.addHeat(3);
  }

  private callKerb(side: 'north' | 'south') {
    if (this.phase !== 'bolt' || this.callLock > 0) return;
    this.callLock = 1.5;
    if (side === this.target) {
      this.good++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'kerb call' });
      this.game.wanted.addHeat(10);
      this.game.hud.toast('RIGHT KERB', `+${PAY.petty} dollars - ${this.good}/${GOAL}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.good >= GOAL && !this.jobPaid) {
        this.jobPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb drop complete' });
        this.game.hud.toast('DROP DONE', `+${PAY.job} dollars`);
      }
      this.passenger.object.visible = false;
      this.phase = 'reset';
      this.phaseT = 0;
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.wanted.addHeat(6);
      this.game.hud.toast('WRONG KERB', 'The passenger is not running there - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private updatePeds(dt: number) {
    if (this.phase === 'drive') return;
    if (this.driver.object.visible) this.driver.update(dt);
    if (this.passenger.object.visible) this.passenger.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    if (this.callLock > 0) this.callLock -= d;

    if (!this.busy()) {
      this.nextAuto -= d;
      if (this.nextAuto <= 0) this.start();
      return;
    }
    this.game.frameBlips.push(this.blip);

    switch (this.phase) {
      case 'drive': {
        this.carZ += 11 * d;
        if (this.carZ >= CZ) {
          this.carZ = CZ;
          this.placeCar(CZ);
          this.phase = 'stop';
          this.phaseT = 0;
          this.driver.object.visible = true;
          this.driver.object.position.set(CX - 2.5, 0, CZ + 1);
          this.driver.object.rotation.y = Math.PI / 2;
          this.driver.play('idle', 0);
        } else this.placeCar(this.carZ);
        break;
      }
      case 'stop': {
        this.phaseT += d;
        if (this.phaseT > 1.2) this.beginBolt();
        break;
      }
      case 'bolt': {
        const tz = this.target === 'north' ? CZ - 6 : CZ + 6;
        const dz2 = tz - this.pz;
        if (Math.abs(dz2) > 0.3) {
          const step = Math.min(Math.abs(dz2), 5 * d);
          this.pz += Math.sign(dz2) * step;
          this.passenger.object.position.set(this.px, 0, this.pz);
          this.passenger.object.rotation.y = dz2 > 0 ? 0 : Math.PI;
          this.passenger.locomote(5);
        } else {
          this.passenger.locomote(0);
        }
        break;
      }
      case 'reset': {
        this.phaseT += d;
        if (this.phaseT > 2.5) {
          this.carZ = START_Z;
          this.placeCar(START_Z);
          this.driver.object.visible = false;
          this.phase = 'drive';
          this.phaseT = 0;
        }
        break;
      }
      default: break;
    }
    this.updatePeds(d);

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.timeLeft -= 0.1;
      if (this.timeLeft <= 0) { this.stop(); return; }
      if (this.phase === 'bolt') {
        this.phaseT += 0.1;
        if (this.phaseT > BOLT_WINDOW) {
          this.passenger.object.visible = false;
          this.phase = 'reset';
          this.phaseT = 0;
        }
      }
    }

    this.setHud(this.phase === 'bolt'
      ? `KERB DROP ${this.good}/${GOAL} - ${Math.ceil(this.timeLeft)}s - call the kerb he is running to`
      : `KERB DROP ${this.good}/${GOAL} - ${Math.ceil(this.timeLeft)}s`);

    const p = this.game.player.position;
    if (this.phase === 'bolt' && !this.game.player.vehicle && !this.game.dead && this.callLock <= 0) {
      (this.game as any).interact?.offer({
        id: 'neon-kerb-north', x: CX, y: 1, z: CZ - 6, r: 3.5, priority: 5, hold: 1,
        label: `Hold - call the north kerb (+${PAY.petty} dollars)`,
        act: () => this.callKerb('north'),
      });
      (this.game as any).interact?.offer({
        id: 'neon-kerb-south', x: CX, y: 1, z: CZ + 6, r: 3.5, priority: 5, hold: 1,
        label: `Hold - call the south kerb (+${PAY.petty} dollars)`,
        act: () => this.callKerb('south'),
      });
    }
  }

  debug() {
    return { active: this.busy(), visible: this.group.visible, phase: this.phase, good: this.good, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), target: this.target, car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.phase = 'off';
    this.clearCar();
    this.game.gfx.scene.remove(this.group);
    // PropKit / SharedInst geometry and materials are shared: remove only, never dispose.
    this.ring.remove();
    this.ringN.remove();
    this.ringS.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).neonKerbGetaway;
  }
}
