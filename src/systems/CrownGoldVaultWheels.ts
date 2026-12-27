import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { steerLane } from '../ai/steerTo';

const CX = -152, CZ = 148;
const NEAR = 300;
const Z_LO = 134, Z_HI = 162;
const RUN = 180;
const GOAL = 6;
const ROLL_SPEED = 1.5;
const GOLD = 0xd8a020;
const GREEN = 0x2f8f5b;
const STONE = 0x9a938a;

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class CrownGoldVaultWheels implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private disposed = false;
  private active = false;
  private finished = false;
  private opens = 0;
  private left = RUN;
  private dir = 1;
  private rolling = false;
  private rollAcc = 0;
  private truck: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private vaultGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc21f', size: 8 };

  constructor(private game: Game) {
    (game as any).crownGoldVaultWheels = this;
    this.group.name = 'crown-gold-vault-wheels';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x332200, emissive: GOLD, emissiveIntensity: 0.5 });
    this.buildVault();
    this.buildDriver();
    // At rest: only the VAULT sign and one ring. Vault front, driver and props are run-only (liveGroup).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'VAULT', color: GOLD });
    props.add(this.liveGroup, 'lamp', { x: CX - 2, z: CZ - 6 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 2, z: CZ + 6, rotY: Math.PI });
    props.add(this.liveGroup, 'cones', { x: CX, z: CZ + 5, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: GOLD, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
    return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
  }

  private buildVault() {
    // Stone vault front facing the street (west, -x) plus low guide rails the truck rolls between.
    const parts: THREE.BufferGeometry[] = [
      this.part(1.4, 0.3, 7.2, CX, 0.15, CZ, 0x6e6860),
      this.part(1.2, 3.4, 1.1, CX, 1.7, CZ - 2.9, STONE),
      this.part(1.2, 3.4, 1.1, CX, 1.7, CZ + 2.9, STONE),
      this.part(1.2, 1.0, 7.0, CX, 2.9, CZ, STONE),
      this.part(0.9, 2.2, 2.6, CX - 0.25, 1.1, CZ, 0x3a3f46),
      this.part(0.35, 1.9, 2.1, CX - 0.75, 1.05, CZ, GOLD),
      this.part(0.1, 1.7, 0.15, CX - 0.95, 1.05, CZ, GREEN),
      this.part(0.1, 0.15, 2.1, CX - 0.95, 1.95, CZ, GREEN),
      this.part(0.12, 0.35, 0.12, CX - 0.95, 1.05, CZ - 0.85, 0x222222),
      this.part(0.12, 0.35, 0.12, CX - 0.95, 1.05, CZ + 0.85, 0x222222),
      this.part(1.5, 0.22, 1.6, CX - 1.1, 0.11, CZ, 0x8a8f96),
      this.part(0.25, 3.6, 0.25, CX - 1.1, 1.8, CZ - 2.9, GREEN),
      this.part(0.25, 3.6, 0.25, CX - 1.1, 1.8, CZ + 2.9, GREEN),
      this.part(0.3, 0.3, 28, CX - 2.6, 0.15, (Z_LO + Z_HI) / 2, 0x5a5f66),
      this.part(0.3, 0.3, 28, CX + 2.6, 0.15, (Z_LO + Z_HI) / 2, 0x5a5f66),
      this.part(0.3, 0.9, 0.3, CX - 2.6, 0.45, Z_LO, GREEN),
      this.part(0.3, 0.9, 0.3, CX - 2.6, 0.45, Z_HI, GREEN),
      this.part(0.3, 0.9, 0.3, CX + 2.6, 0.45, Z_LO, GREEN),
      this.part(0.3, 0.9, 0.3, CX + 2.6, 0.45, Z_HI, GREEN),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.vaultGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), this.lampMat);
    lamp.position.set(CX - 1.15, 3.35, CZ - 2.9);
    this.liveGroup.add(lamp);
  }

  private buildDriver() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(CX - 2.2, 0, CZ - 1.6);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.liveGroup.add(m.object);
    this.driver = m;
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      const v = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, Z_LO), 0, GOLD);
      v.input.handbrake = false;
      this.truck = v;
    } catch { this.truck = null; }
  }

  private removeTruck() {
    const v = this.truck;
    this.truck = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.finished = false;
    this.opens = 0;
    this.left = RUN;
    this.dir = 1;
    this.rolling = false;
    this.rollAcc = 0;
    this.liveGroup.visible = true;
    this.spawnTruck();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-gold-vault-wheels', text: 'Open the vault while it rolls' });
    this.game.hud.toast('VAULT ON WHEELS', 'Open only while the truck rolls');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.rolling = false;
    this.liveGroup.visible = false;
    this.removeTruck();
    this.ring.setColor(GOLD);
    this.setHud('');
    if (!this.finished) this.game.bus.emit('mission', { kind: 'abandon', id: 'crown-gold-vault-wheels' });
  }

  busy(): boolean { return this.active; }

  private open() {
    if (!this.active || this.disposed) return;
    if (this.rolling) {
      this.opens++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rolling vault open' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.opens >= GOAL) {
        this.finished = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'six clean vault opens' });
        this.game.wanted.addHeat(40);
        this.game.hud.toast('VAULT CLEANED', `${PAY.gig} dollars - 6 clean opens, +40 heat`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'crown-gold-vault-wheels' });
        this.stop();
        return;
      }
      this.game.hud.toast('ROLLING OPEN', `${this.opens}/${GOAL} - ${PAY.petty} dollars`);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('TRUCK STOPPED', 'No open - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) {
      if (this.active && this.truck && !this.truck.destroyed) this.truck.input.handbrake = true;
      return;
    }
    const p = this.game.player;
    if (!this.active) {
      this.setHud('');
      if (this.lampMat.emissiveIntensity !== 0.5) this.lampMat.emissiveIntensity = 0.5;
      if (!p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-gold-vault-wheels', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start the vault roll - ${PAY.petty} dollars`,
          act: () => {
            if (!charge(this.game, PAY.petty, 'vault roll entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
            this.start();
          },
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.left -= d;
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-gold-vault-wheels' });
      this.game.hud.toast('ROLL ENDED', 'Time ran out');
      this.stop();
      return;
    }
    const v = this.truck;
    if (!v || v.destroyed || v.health <= 0) this.spawnTruck();
    const t = this.truck;
    if (t && !t.destroyed) {
      if (t.position.z > Z_HI) this.dir = -1; else if (t.position.z < Z_LO) this.dir = 1;
      t.input.handbrake = false;
      t.input.throttle = this.dir * 0.25;
      t.input.steer = Math.max(-1, Math.min(1, steerLane(t, 'x', CX)));
      this.rollAcc += d;
      if (this.rollAcc >= 0.1) {
        this.rollAcc = 0;
        this.rolling = Math.abs(t.speed) > ROLL_SPEED;
        this.ring.setColor(this.rolling ? GOLD : 0x777777);
      }
      const glow = this.rolling ? 1.8 : 0.4;
      if (Math.abs(this.lampMat.emissiveIntensity - glow) > 0.05) this.lampMat.emissiveIntensity = glow;
      if (this.driver) {
        _q.copy(t.quaternion);
        _v.set(0.55, 0.75, 0.7).applyQuaternion(_q);
        this.driver.object.position.set(t.position.x + _v.x, t.position.y + _v.y, t.position.z + _v.z);
        this.driver.object.rotation.y = Math.atan2(_q.x, _q.z);
        this.driver.update(d);
      }
    }
    const nearTruck = t && !t.destroyed && (p.position.x - t.position.x) ** 2 + (p.position.z - t.position.z) ** 2 < 49;
    if (!p.vehicle && !this.game.dead && nearTruck) {
      (this.game as any).interact?.offer({
        id: 'crown-gold-vault-wheels-open', x: t.position.x, y: 1, z: t.position.z, r: 7, priority: 4,
        label: this.rolling ? `Open vault - rolling ${this.opens}/${GOAL}` : `Open (stopped: -10s) ${this.opens}/${GOAL}`,
        act: () => this.open(),
      });
      this.setHud(this.rolling ? `ROLLING! Open now - ${this.opens}/${GOAL} - ${Math.ceil(this.left)}s` : `TRUCK STOPPED - wait for roll - ${this.opens}/${GOAL} - ${Math.ceil(this.left)}s`);
    } else {
      this.setHud(`Vault roll - ${this.opens}/${GOAL} - ${Math.ceil(this.left)}s`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, opens: this.opens, rolling: this.rolling, left: Math.max(0, Math.ceil(this.left)), truck: !!this.truck };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeTruck();
    this.game.gfx.scene.remove(this.group);
    this.vaultGeo?.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).crownGoldVaultWheels;
  }
}
