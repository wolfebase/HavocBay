import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 70, CZ = 148;
const ROAD_X = 82;
const LANE_X = 84.6;
const NEAR = 300;
const START_Z = 232;
const GOAL_Z = 96;
const BRAKE_MIN = 14;
const BRAKE_MAX = 30;
const BRAKE_WINDOW = 2.4;
const CALLS_TO_PAY = 6;
const WIDE_PENALTY = 10;

export class CrownStoneChaseCross implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private chaseT = 0;
  private duration = 75;
  private nextAuto = 20;
  private cop: Vehicle | null = null;
  private quarry: Vehicle | null = null;
  private cars: Vehicle[] = [];
  private lookout: CharacterModel | null = null;
  private braking = false;
  private brakeT = 0;
  private brakeCd = 0;
  private checkAcc = 0;
  private copCrossed = false;
  private clean = 0;
  private lockout = 0;
  private stoneGeo: THREE.BufferGeometry | null = null;
  private stoneMesh: THREE.Mesh | null = null;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).crownStoneChaseCross = this;
    this.group.name = 'crown-stone-chase-cross';
    this.liveGroup.name = 'crown-stone-chase-cross-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.makeLookout();
  }

  private build() {
    // At rest: only the STONE sign and one ring. Stone blocks, lights and lookout are run-only (liveGroup).
    props.add(this.group, 'neon', { x: 70.5, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'STONE', color: 0x2f8f5b });
    props.add(this.liveGroup, 'lamp', { x: 71, z: 156 });
    props.add(this.liveGroup, 'floodlight', { x: 71, z: 139.5, rotY: Math.PI / 2 });
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const g = new THREE.BoxGeometry(0.55, 0.55, 2.1).toNonIndexed();
      g.translate(72.1, 0.28, CZ - 9 + i * 2.2 + (i % 2 ? 0.12 : 0));
      parts.push(g);
    }
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(2.4, 0.35, 0.5).toNonIndexed();
      g.translate(CX - 1, 0.18, CZ - 6 + i * 4);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.stoneGeo = merged;
      this.stoneMesh = new THREE.Mesh(merged, mats.std({ color: 0x8f8a7e, roughness: 0.9 }));
      this.stoneMesh.castShadow = false;
      this.stoneMesh.receiveShadow = true;
      this.liveGroup.add(this.stoneMesh);
    }
    const gold = new THREE.BoxGeometry(0.12, 0.12, 2.0);
    const trim = new THREE.Mesh(gold, mats.std({ color: 0xd8a832, roughness: 0.35, metalness: 0.7 }));
    trim.position.set(72.45, 0.32, CZ);
    trim.castShadow = false;
    this.liveGroup.add(trim);
  }

  private makeLookout() {
    try {
      this.lookout = new CharacterModel(MODELS.man);
      this.lookout.applyLook(randomLook('police', true, () => 0.37));
      this.lookout.object.position.set(70, 0, CZ + 4);
      this.lookout.object.rotation.y = Math.PI / 2;
      this.lookout.whenReady.then(() => this.lookout?.play('idle', 0)).catch(() => {});
      this.liveGroup.add(this.lookout.object);
    } catch { this.lookout = null; }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.liveGroup.visible = true;
    this.chaseT = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.braking = false;
    this.brakeT = 0;
    this.brakeCd = 0;
    this.checkAcc = 0;
    this.copCrossed = false;
    this.clean = 0;
    this.lockout = 0;
    this.clearCars();
    const quarry = this.game.spawnVehicle('sedan-sports', new THREE.Vector3(LANE_X, 0.9, START_Z - 22), Math.PI, 0x2f8f5b);
    const cop = this.game.spawnVehicle('police', new THREE.Vector3(LANE_X, 0.9, START_Z), Math.PI, 0xffffff);
    quarry.driver = 'ai'; quarry.siren = false;
    cop.driver = 'ai'; cop.siren = true;
    this.quarry = quarry; this.cop = cop;
    this.cars = [cop, quarry];
    this.game.hud.toast('CHASE CROSS', 'Wait for the brake - then call');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live && !this.cars.length) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.braking = false;
    this.clearCars();
    this.setHud('');
  }

  private clearCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
      }
    }
    this.cars.length = 0;
    this.cop = null;
    this.quarry = null;
  }

  busy(): boolean { return this.live; }

  private steerTo(v: Vehicle, tx: number, tz: number, target: number, braking: boolean) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const off = Math.atan2(dx, dz) - v.yaw;
    const turn = Math.atan2(Math.sin(off), Math.cos(off));
    v.input.steer = Math.max(-1, Math.min(1, -turn * 1.6));
    v.input.handbrake = false;
    if (braking) v.input.throttle = -0.55;
    else if (Math.abs(turn) > 1.9) v.input.throttle = -0.4;
    else v.input.throttle = v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
  }

  private brakeCheck() {
    const q = this.quarry, c = this.cop;
    if (!q || !c || q.destroyed || c.destroyed) return;
    if (!this.copCrossed && c.position.z <= CZ) this.copCrossed = true;
    if (this.braking) { this.brakeT -= 0.1; if (this.brakeT <= 0) { this.braking = false; this.brakeCd = 2.5; } return; }
    if (!this.copCrossed || this.brakeCd > 0) return;
    const gap = Math.hypot(q.position.x - c.position.x, q.position.z - c.position.z);
    if (gap > BRAKE_MIN && gap < BRAKE_MAX && Math.abs(q.speed) > 8) {
      this.braking = true;
      this.brakeT = BRAKE_WINDOW;
    }
  }

  private call() {
    if (!this.live || this.lockout > 0) return;
    if (this.braking) {
      this.braking = false;
      this.brakeT = 0;
      this.brakeCd = 3;
      this.clean++;
      this.game.wanted.addHeat(15);
      this.game.hud.toast('CLEAN CALL', `${this.clean}/${CALLS_TO_PAY} on the brake`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= CALLS_TO_PAY) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'chase cross clean calls' });
        this.game.hud.toast('CHASE PAID', `+${PAY.job} dollars`);
        this.clean = 0;
      }
    } else {
      this.lockout = WIDE_PENALTY;
      this.game.hud.toast('WIDE CALL', 'Costs 10 seconds - wait for the brake');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.live && this.lookout && dx * dx + dz * dz < 14400) this.lookout.update(d);
    if (!this.live) {
      if (this.game.time >= this.nextAuto) {
        this.nextAuto = this.game.time + 360;
        const h = this.game.gfx.timeOfDay;
        if (h >= 17 && h < 23) this.start();
      }
      this.setHud('');
      return;
    }
    this.chaseT += d;
    if (this.lockout > 0) this.lockout -= d;
    if (this.brakeCd > 0) this.brakeCd -= d;
    if (this.chaseT >= this.duration) { this.stop(); return; }
    const q = this.quarry, c = this.cop;
    if (!q || !c || q.destroyed || c.destroyed) { this.stop(); return; }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.brakeCheck(); }
    const qTarget = q.position.z > GOAL_Z ? GOAL_Z : START_Z;
    this.steerTo(q, LANE_X, qTarget, this.braking ? 0 : 14, this.braking);
    const behind = q.position.z + (q.position.z > GOAL_Z ? 18 : -18);
    this.steerTo(c, LANE_X, behind, 15.5, false);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'crown-stone-chase-cross', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: this.lockout > 0 ? 'Brake call - locked out' : this.braking ? 'Call the brake now!' : 'Call - wait for the brake',
        act: () => this.call(),
      });
    }
    this.setHud(this.lockout > 0 ? `Lockout ${Math.ceil(this.lockout)}s - ${this.clean}/${CALLS_TO_PAY} clean` : this.braking ? `BRAKE! Call now - ${this.clean}/${CALLS_TO_PAY} clean` : `Chase - wait for the brake - ${this.clean}/${CALLS_TO_PAY}`);
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      braking: this.braking,
      clean: this.clean,
      copCrossed: this.copCrossed,
      cars: this.cars.length,
      chaseT: Math.round(this.chaseT),
      lockout: Math.round(this.lockout),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.lookout) { this.group.remove(this.lookout.object); this.lookout = null; }
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.stoneGeo?.dispose();
    delete (this.game as any).crownStoneChaseCross;
  }
}
