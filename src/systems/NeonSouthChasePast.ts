import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 176, CZ = -396;
const ROAD_X = 164;
const COP_X = 161.5, STOLEN_X = 167.5;
const Z_START = -470, Z_END = -322;
const NEAR = 300;
const LEVEL_GAP = 4.5;
const SCENE_RANGE = 45;
const AUTO_FIRST = 25, AUTO_PERIOD = 300;

export class NeonSouthChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 9, job: true };
  private cop: Vehicle | null = null;
  private stolen: Vehicle | null = null;
  private watch: CharacterModel | null = null;
  private sirenGeo: THREE.BoxGeometry | null = null;
  private sirenMat: THREE.MeshBasicMaterial | null = null;
  private sirenMesh: THREE.Mesh | null = null;
  private disposed = false;
  private live = false;
  private left = 0;
  private elapsed = 0;
  private nextAuto = AUTO_FIRST;
  private checkAcc = 0;
  private level = false;
  private gap = 0;
  private joins = 0;
  private banked = 0;
  private penaltyT = 0;
  private boostT = 0;
  private phase = 0;

  constructor(private game: Game) {
    (game as any).neonSouthChasePast = this;
    this.group.name = 'neon-south-chase-past';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5, rotY: -Math.PI / 2, text: 'CHASE', color: 0xff4fd8 });
    props.add(this.group, 'lamp', { x: 172, z: CZ + 3, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 180, z: CZ - 3, rotY: -Math.PI / 2, color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xff4fd8, owner: this.group });
    this.watch = new CharacterModel(MODELS.man);
    this.watch.applyLook(randomLook('casual', false, () => 0.37));
    this.watch.object.position.set(174.2, 0, CZ + 2);
    this.watch.object.rotation.y = -Math.PI / 2;
    this.watch.whenReady.then(() => this.watch?.play('idle', 0)).catch(() => {});
    this.group.add(this.watch.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9be8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.left = 60 + Math.random() * 30;
    this.elapsed = 0;
    this.phase = Math.random() * Math.PI * 2;
    this.joins = 0;
    this.penaltyT = 0;
    this.boostT = 0;
    this.spawnCars();
    this.game.hud.toast('SIREN CHASE', 'Join only while the cars are level');
    this.sound('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', 0.5);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.level = false;
    this.clearCars();
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private spawnCars() {
    this.clearCars();
    const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const stolenKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.cop = this.game.spawnVehicle(copKind, new THREE.Vector3(COP_X, 0.9, Z_START), 0, 0x1a3a8f);
      this.stolen = this.game.spawnVehicle(stolenKind, new THREE.Vector3(STOLEN_X, 0.9, Z_START + 8), 0, 0xff3355);
    } catch { this.cop = null; this.stolen = null; }
    for (const v of [this.cop, this.stolen]) if (v) { v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0; }
    if (this.cop) {
      this.sirenGeo = new THREE.BoxGeometry(1.5, 0.16, 0.5);
      this.sirenMat = mats.uniqueBasic({ color: 0xff2244 });
      this.sirenMesh = new THREE.Mesh(this.sirenGeo, this.sirenMat);
      this.sirenMesh.position.set(0, 1.18, 0);
      this.sirenMesh.castShadow = false;
      this.cop.mesh.add(this.sirenMesh);
    }
  }

  private clearCars() {
    for (const v of [this.cop, this.stolen]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.cop = null; this.stolen = null;
    if (this.sirenMesh) { this.sirenMesh.parent?.remove(this.sirenMesh); this.sirenMesh = null; }
    if (this.sirenGeo) { this.sirenGeo.dispose(); this.sirenGeo = null; }
    if (this.sirenMat) { this.sirenMat.dispose(); this.sirenMat = null; }
  }

  private steerTo(v: Vehicle, tx: number, tz: number, target: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.9 : v.speed > target + 2 ? -0.35 : 0.25;
  }

  private respawnLap() {
    if (!this.cop || !this.stolen || this.cop.destroyed || this.stolen.destroyed) return;
    const gap = this.cop.position.z - this.stolen.position.z;
    const clampGap = Math.max(-18, Math.min(18, gap));
    this.place(this.cop, COP_X, Z_START);
    this.place(this.stolen, STOLEN_X, Z_START - clampGap);
  }

  private place(v: Vehicle, x: number, z: number) {
    try {
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
  }

  private checkLevel() {
    if (!this.cop || !this.stolen || this.cop.destroyed || this.stolen.destroyed) { this.level = false; this.gap = 0; return; }
    this.gap = this.cop.position.z - this.stolen.position.z;
    const nearScene = Math.abs(this.cop.position.z - CZ) < SCENE_RANGE || Math.abs(this.stolen.position.z - CZ) < SCENE_RANGE;
    this.level = Math.abs(this.gap) <= LEVEL_GAP && nearScene;
  }

  private join() {
    if (!this.live || this.penaltyT > 0) return;
    this.checkLevel();
    if (this.level) {
      this.joins++;
      this.boostT = 1.5;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'neon chase join' });
      this.addHeat(15);
      this.game.hud.toast('LEVEL!', `+${PAY.petty} dollars - waved the stolen car on`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      if (this.joins >= 6) {
        this.joins = 0;
        this.banked++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon chase banked' });
        this.game.hud.toast('CHASE BANKED', `+${PAY.job} dollars - six level joins`);
        this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.7);
      }
    } else {
      this.penaltyT = 10;
      this.game.hud.toast('NOT LEVEL', 'One car is ahead - 10 seconds lost');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.live && this.game.time >= this.nextAuto) this.start();
    if (!this.live) {
      const p = this.game.player.position;
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144 ? 'Neon chase passes every 5 min - stand by' : '');
      if (this.watch && dx * dx + dz * dz < 14400) this.watch.update(d);
      return;
    }
    this.frameBlip();
    this.left -= d;
    this.elapsed += d;
    this.penaltyT = Math.max(0, this.penaltyT - d);
    this.boostT = Math.max(0, this.boostT - d);
    if (this.left <= 0) {
      this.stop();
      this.nextAuto = this.game.time + AUTO_PERIOD;
      this.game.hud.toast('CHASE GONE', this.banked > 0 ? `Banked ${this.banked} time(s)` : 'The chase tore past');
      return;
    }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkLevel(); }
    if (this.cop && !this.cop.destroyed && this.stolen && !this.stolen.destroyed) {
      const wave = this.phase + this.elapsed * 0.45;
      const copTarget = 17 + 3.5 * Math.sin(wave);
      const stolenTarget = 17 + 3.5 * Math.sin(wave + 2.2) + (this.boostT > 0 ? 6 : 0);
      this.steerTo(this.cop, COP_X, this.cop.position.z + 20, copTarget);
      this.steerTo(this.stolen, STOLEN_X, this.stolen.position.z + 20, stolenTarget);
      if (this.cop.position.z > Z_END || this.stolen.position.z > Z_END) this.respawnLap();
    }
    if (this.sirenMat) this.sirenMat.color.setHex(Math.sin(this.elapsed * 10) > 0 ? 0xff2244 : 0x2266ff);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.penaltyT <= 0 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'neon-south-chase', x: CX, y: 1, z: CZ, r: 5, priority: 4, hold: 1,
          label: this.level ? `Wave the stolen car on - level! +${PAY.petty} dollars` : 'Join the chase - cars not level',
          act: () => this.join(),
        });
      }
    }
    if (this.penaltyT > 0) this.setHud(`NOT LEVEL - ${Math.ceil(this.penaltyT)}s lost - ${this.joins}/6 level joins`);
    else if (this.level) this.setHud(`LEVEL! Join now - ${this.joins}/6 level joins - ${Math.ceil(this.left)}s`);
    else this.setHud(`CHASE - gap ${Math.abs(Math.round(this.gap))}m - wait for level - ${Math.ceil(this.left)}s`);
    if (this.watch && dx * dx + dz * dz < 14400) this.watch.update(d);
  }

  private frameBlip() { this.game.frameBlips.push(this.blip); }

  debug() {
    return {
      active: this.live, visible: this.group.visible, level: this.level,
      gap: Math.round(this.gap * 10) / 10, joins: this.joins, banked: this.banked,
      left: Math.max(0, Math.ceil(this.left)), cop: !!this.cop, stolen: !!this.stolen, penalty: Math.ceil(this.penaltyT),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).neonSouthChasePast;
  }
}
