import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 257, CZ = 72;
const NEAR = 300;
const GOAL = 6;
const DURATION = 120;
const PINK = 0xff3fd8;
const CYAN = 0x35e0ff;

export class NeonMimeFreeze implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private actGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private mime!: CharacterModel;
  private frameMesh: THREE.Mesh | null = null;
  private lampMat!: THREE.MeshStandardMaterial;
  private lampI = -1;
  private car: Vehicle | null = null;
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private locked = false;
  private phaseT = 0;
  private swayDur = 2.2;
  private lockDur = 2.8;
  private blip = { x: CX, z: CZ, color: '#ff3fd8', size: 8 };

  constructor(private game: Game) {
    (game as any).neonMimeFreeze = this;
    this.group.name = 'neon-mime-freeze';
    game.gfx.scene.add(this.group);
    this.actGroup.name = 'neon-mime-act';
    this.actGroup.visible = false;
    this.group.add(this.actGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: PINK, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'MIME', color: PINK });
    props.add(this.actGroup, 'lamp', { x: 255.5, z: 69.5 });
    props.add(this.actGroup, 'floodlight', { x: 260.5, z: 69.5, rotY: -Math.PI / 2 });
    props.add(this.actGroup, 'sign', { x: 255.5, z: 69.6, rotY: -Math.PI / 2, text: 'STILL\nHOLD', color: CYAN });
    props.add(this.actGroup, 'barrier', { x: 255.2, z: 69.8, rotY: 0.2, color: PINK });
    props.add(this.actGroup, 'cones', { x: 255.5, z: 69, rotY: Math.PI / 2 });
    this.buildFront();
    this.mime = new CharacterModel(MODELS.man);
    this.mime.applyLook(randomLook('casual', false, () => 0.42));
    this.mime.whenReady.then(() => this.mime.play('idle', 0)).catch(() => {});
    this.mime.object.position.set(CX, 0, CZ);
    this.mime.object.rotation.y = -Math.PI / 2;
    this.actGroup.add(this.mime.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count;
      const cols = new Float32Array(n * 3);
      const c = new THREE.Color(color);
      for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    add(0.18, 3.4, 5.2, 259.9, 1.7, CZ, PINK);
    add(0.05, 0.14, 5.0, 259.78, 2.95, CZ, 0xffe0a8);
    add(0.5, 0.08, 5.2, 259.9, 0.04, CZ, 0x1a1d24);
    add(0.16, 2.8, 0.16, 256.4, 1.4, 69.6, 0x1a1d24);
    add(0.16, 2.8, 0.16, 256.4, 1.4, 74.4, 0x1a1d24);
    add(0.16, 0.16, 5.0, 256.4, 2.7, CZ, 0x1a1d24);
    add(0.1, 0.1, 4.6, 256.1, 2.55, CZ, CYAN);
    add(0.1, 0.1, 4.6, 256.1, 0.25, CZ, CYAN);
    add(0.1, 2.4, 0.1, 256.1, 1.4, 70, CYAN);
    add(0.1, 2.4, 0.1, 256.1, 1.4, 74, CYAN);
    add(0.1, 0.8, 1.4, 255.6, 1.0, 74.6, 0x1a1d24);
    add(0.11, 0.12, 1.2, 255.54, 1.35, 74.6, 0xffe0a8);
    add(0.08, 0.8, 0.08, 255.6, 0.4, 74.1, 0x1a1d24);
    add(0.08, 0.8, 0.08, 255.6, 0.4, 75.1, 0x1a1d24);
    add(0.4, 0.1, 0.4, 256.4, 0.05, 69.6, 0x1a1d24);
    add(0.4, 0.1, 0.4, 256.4, 0.05, 74.4, 0x1a1d24);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.frameMesh = mesh;
    this.actGroup.add(mesh);
    this.lampMat = mats.unique({ color: 0x111111, emissive: CYAN, emissiveIntensity: 0.4, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.18, 0.5), this.lampMat);
    lamp.position.set(256.4, 2.85, CZ);
    lamp.castShadow = false;
    this.actGroup.add(lamp);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'mime still hold')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.timeLeft = DURATION;
    this.clean = 0;
    this.locked = false;
    this.phaseT = 0;
    this.swayDur = 2.2 + Math.random() * 1.2;
    this.actGroup.visible = true;
    if (!this.car) {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(255, 0.9, 65), 0, CYAN);
      this.car.input.handbrake = true;
    }
    this.game.hud.toast('STILL HOLD', `Freeze only while the mime is still - ${DURATION}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-mime-freeze', text: 'Freeze on the stillness' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.actGroup.visible = false;
    this.mime.object.rotation.z = 0;
    if (this.car && this.game.player.vehicle !== this.car) { this.game.removeVehicle(this.car); this.car = null; }
    this.setHud('');
  }

  busy() { return this.live; }

  private freeze() {
    if (!this.live || this.disposed) return;
    if (this.locked) {
      this.clean++;
      this.game.hud.toast('FROZEN', `${this.clean}/${GOAL} clean holds`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= GOAL) this.finish(true);
      return;
    }
    this.timeLeft -= 10;
    this.game.hud.toast('SWAYING', 'The mime moved - 10 seconds lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.timeLeft <= 0) this.finish(false);
  }

  private finish(ok: boolean) {
    if (!this.live) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mime still hold banked' });
      this.game.hud.toast('ACT BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-mime-freeze' });
    } else {
      this.game.hud.toast('HOLD LOST', `${this.clean}/${GOAL} clean holds`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-mime-freeze' });
    }
    this.stop();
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
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    if (!this.live) {
      this.setHud('');
      const p0 = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'neon-mime-freeze', x: CX, y: 1, z: CZ, r: 4.5, priority: 5,
          label: `Start Still Hold - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.phaseT += d;
    if (!this.locked && this.phaseT >= this.swayDur) {
      this.locked = true;
      this.phaseT = 0;
      this.lockDur = 2.6 + Math.random() * 1.2;
      this.mime.object.rotation.z = 0;
      this.mime.object.rotation.y = -Math.PI / 2;
    } else if (this.locked && this.phaseT >= this.lockDur) {
      this.locked = false;
      this.phaseT = 0;
      this.swayDur = 2.2 + Math.random() * 1.2;
      this.mime.play('idle', 0.1);
    }
    if (!this.locked) {
      this.mime.object.rotation.z = Math.sin(this.game.time * 2.4) * 0.09;
      this.mime.object.rotation.y = -Math.PI / 2 + Math.sin(this.game.time * 1.3) * 0.12;
      this.mime.update(d);
    }
    const lampTarget = this.locked ? 1.8 + Math.sin(this.game.time * 6) * 0.6 : 0.4 + Math.sin(this.game.time * 3) * 0.2;
    if (Math.abs(lampTarget - this.lampI) > 0.05) {
      this.lampI = lampTarget;
      this.lampMat.emissiveIntensity = lampTarget;
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(this.locked ? `STILL HOLD ${this.clean}/${GOAL} - ${Math.ceil(this.timeLeft)}s - FREEZE!` : `STILL HOLD ${this.clean}/${GOAL} - ${Math.ceil(this.timeLeft)}s - SWAYING`);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'neon-mime-freeze', x: CX, y: 1, z: CZ, r: 4.5, priority: 5,
        label: this.locked ? 'FREEZE - the mime is still!' : 'FREEZE - swaying, costs 10s',
        act: () => this.freeze(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, locked: this.locked, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    this.lampMat.dispose();
    this.frameMesh?.geometry.dispose();
    if (this.car && this.game.player.vehicle !== this.car) { this.game.removeVehicle(this.car); this.car = null; }
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonMimeFreeze;
  }
}
