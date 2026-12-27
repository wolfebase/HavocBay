import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// Sunset Shore west: a cop loses its quarry on the far pavement.
// The fun is a guessing game: the getaway car veers (flips lane and direction)
// every 6 s when a cop gets close, so a roadblock called from the pavement
// only lands if you read the chase. Cars stay on the road (x = -328),
// props and the officer stay on the pavement at x = -340.

const CX = -340, CZ = 380;
const ROAD_X = -328;
const LANE_WEST = -331.5, LANE_EAST = -324.5; // 3.5 m each side of the centre line
const Z_LO = 320, Z_HI = 440;
const NEAR = 300;
const VEER_EVERY = 6;
const AUTO_EVERY = 300;

export class SunsetWestCopChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3355', size: 10, job: true };
  private officer: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private good = 0;
  private dir = 1; // 1 = north (-z), -1 = south (+z)
  private veerT = VEER_EVERY;
  private tickAcc = 0;
  private tickN = 0;
  private cool = 0;
  private nextAuto = 0;
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).sunsetWestCopChase = this;
    this.group.name = 'sunset-west-cop-chase';
    this.game.gfx.scene.add(this.group);
    // At rest: one lettered CHASE sign and one ring only (ring is 3 m across,
    // sign 6 m north of it, leaving over 2 m of free pavement between them;
    // 44 m from the WATER ring).
    props.add(this.group, 'sign', { x: CX, z: CZ - 6, rotY: Math.PI / 2, text: 'CHASE', color: 0xff3355 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff3355, owner: this.group });
    this.officer = new CharacterModel(MODELS.man);
    this.officer.applyLook(randomLook('police', false));
    this.officer.object.position.set(-338.5, 0, 384);
    this.officer.object.rotation.y = Math.PI / 2; // faces the road
    this.officer.object.visible = false; // run part: the officer only shows while a chase is live
    this.officer.whenReady.then(() => this.officer.play('idle', 0)).catch(() => {});
    this.group.add(this.officer.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9aa8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + 10;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, left: Math.max(0, Math.round(this.left)),
      roadblocks: this.good, quarry: !!this.quarry && !this.quarry.destroyed,
      cop: !!this.cop && !this.cop.destroyed, dir: this.dir,
    };
  }

  start() {
    if (this.active || this.disposed) return;
    this.quarry = this.spawn('sports', LANE_WEST, Z_HI, Math.PI, 0xd8121f);
    this.cop = this.spawn('police', LANE_WEST, Z_HI + 12, Math.PI, 0x2a6fd8);
    if (!this.quarry || !this.cop) { this.clearCars(); return; }
    this.active = true;
    this.dir = 1;
    this.left = 60 + Math.random() * 30;
    this.good = 0;
    this.veerT = VEER_EVERY;
    this.tickAcc = 0; this.tickN = 0; this.cool = 0;
    this.officer.object.visible = true;
    this.ring.setColor(0xff3355);
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.hud.toast('COP CHASE', 'Call roadblocks from the ring');
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-cop-chase', text: 'Call roadblocks' });
  }

  stop() {
    if (!this.active && !this.quarry && !this.cop) return;
    this.active = false;
    this.officer.object.visible = false;
    this.clearCars();
    this.ring.setColor(0xff3355);
    this.setHud('');
    if (!this.disposed) this.nextAuto = this.game.time + AUTO_EVERY;
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      v.driver = 'ai';
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private clearCars() {
    for (const v of [this.quarry, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.quarry = null; this.cop = null;
  }

  /** Steer a real car toward (tx, tz) at target speed (m/s). */
  private steerTo(v: Vehicle, tx: number, tz: number, target: number) {
    const off = Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
  }

  private laneX(): number { return this.dir > 0 ? LANE_WEST : LANE_EAST; }

  private callRoadblock() {
    if (!this.active || this.cool > 0 || !this.quarry || this.quarry.destroyed) return;
    this.cool = 3;
    const d = Math.hypot(this.quarry.position.x - ROAD_X, this.quarry.position.z - CZ);
    if (d < 55) {
      this.good++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'roadblock' });
      this.game.hud.toast('ROADBLOCK LANDED', `+${PAY.petty} dollars`);
      this.ring.setColor(0xffe14d);
      if (this.good >= 4) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'four roadblocks' });
        this.game.hud.toast('FOUR ROADBLOCKS', `+${PAY.job} dollars bonus`);
      }
    } else {
      this.left -= 10;
      this.game.hud.toast('ROADBLOCK MISSED', 'The quarry was too far - 10 seconds gone');
      this.ring.setColor(0x8a8f96);
    }
  }

  private endChase() {
    this.game.bus.emit('mission', { kind: this.good >= 2 ? 'pass' : 'fail', id: 'sunset-west-cop-chase' });
    this.game.hud.toast('QUARRY LOST', `${this.good} roadblock${this.good === 1 ? '' : 's'} called`);
    this.stop();
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    this.group.visible = camD2 < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.active && camD2 < 120 * 120) this.officer.update(d);
    if (!this.active) {
      this.setHud('');
      if (this.game.time >= this.nextAuto && camD2 < 250 * 250) this.start();
      return;
    }
    this.left -= d;
    this.cool = Math.max(0, this.cool - d);
    if (this.left <= 0 || (this.quarry && this.quarry.destroyed) || (this.cop && this.cop.destroyed)) { this.endChase(); return; }
    this.game.frameBlips.push(this.blip);
    this.setHud(`COP CHASE ${Math.ceil(this.left)}s - roadblocks ${this.good}/4`);
    // 10 Hz checks only while live: veer, heat, quarry end-of-road flip.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0; this.tickN++;
      if (this.quarry && this.cop && !this.quarry.destroyed && !this.cop.destroyed) {
        const gap = Math.hypot(this.quarry.position.x - this.cop.position.x, this.quarry.position.z - this.cop.position.z);
        this.veerT -= 0.1;
        if (this.veerT <= 0) {
          this.veerT = VEER_EVERY;
          if (gap < 30) { this.dir = -this.dir; this.game.hud.toast('QUARRY VEERS', 'It flipped lanes - call again'); }
        }
        if ((this.dir > 0 && this.quarry.position.z <= Z_LO) || (this.dir < 0 && this.quarry.position.z >= Z_HI)) this.dir = -this.dir;
      }
      if (this.tickN % 10 === 0) { try { this.game.wanted.addHeat(3); } catch { /* heat optional */ } }
    }
    // Cars: quarry runs its lane, cop chases with a lead.
    if (this.quarry && !this.quarry.destroyed) {
      this.steerTo(this.quarry, this.laneX(), this.quarry.position.z + this.dir * 45, 16);
    }
    if (this.cop && this.quarry && !this.cop.destroyed && !this.quarry.destroyed) {
      const lead = this.quarry.position.z + Math.sin(this.quarry.yaw) * 8;
      const leadX = this.quarry.position.x + Math.sin(this.quarry.yaw) * 8;
      this.steerTo(this.cop, leadX, lead, 17.5);
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sunset-west-roadblock', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
        label: `Call roadblock (${this.good}/4)`, act: () => this.callRoadblock(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.game.gfx.scene.remove(this.group); // prop / character geometry is shared: do not dispose it
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).sunsetWestCopChase;
  }
}
