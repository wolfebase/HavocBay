import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 480, CZ = 260;
const NEAR = 300;
const CAR_X = 485.5;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetKerbWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private pipeMesh: THREE.Mesh | null = null;
  private jet!: THREE.Mesh;
  private jetMat!: THREE.MeshStandardMaterial;
  private wet: ReturnType<typeof inst.add> | null = null;
  private worker: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private live = false;
  private burstT = 0;
  private duration = 75;
  private clears = 0;
  private shaking = false;
  private shakeAcc = 0;
  private nextAuto = 10;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetKerbWaterMain = this;
    this.group.name = 'sunset-kerb-water-main';
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 10;
    this.build();
    this.buildWorker();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const main = new THREE.CylinderGeometry(0.22, 0.22, 4.4, 10).rotateX(Math.PI / 2);
    main.translate(CX, 0.35, CZ); parts.push(tint(main.toNonIndexed(), 0x2fb8c8));
    const broken = new THREE.CylinderGeometry(0.22, 0.26, 1.6, 10);
    broken.rotateZ(1.15); broken.translate(CX - 0.85, 0.75, CZ + 0.3); parts.push(tint(broken.toNonIndexed(), 0x27a3b5));
    for (const dz of [-1.6, 1.6]) {
      const flange = new THREE.BoxGeometry(0.62, 0.62, 0.14).translate(CX, 0.35, CZ + dz);
      parts.push(tint(flange.toNonIndexed(), 0xff6b5e));
    }
    const valve = new THREE.TorusGeometry(0.34, 0.07, 6, 14).rotateX(Math.PI / 2).translate(CX + 0.3, 1.05, CZ - 0.9);
    parts.push(tint(valve.toNonIndexed(), 0xff8a6b));
    const stem = new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6).translate(CX + 0.3, 0.8, CZ - 0.9);
    parts.push(tint(stem.toNonIndexed(), 0xe0a050));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.pipeMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      this.pipeMesh.castShadow = false; this.pipeMesh.receiveShadow = true;
      this.pipeMesh.matrixAutoUpdate = false; this.pipeMesh.updateMatrix();
      this.group.add(this.pipeMesh);
    }
    const jetGeo = new THREE.ConeGeometry(1.15, 7, 12);
    jetGeo.rotateZ(-Math.PI / 2);
    jetGeo.scale(1, 1, 0.38);
    this.jetMat = mats.unique({ color: 0xbff6ff, emissive: 0x55d8f0, emissiveIntensity: 1.4, roughness: 0.2, transparent: true, opacity: 0.85 });
    this.jet = new THREE.Mesh(jetGeo, this.jetMat);
    this.jet.position.set(CX - 3.6, 0.9, CZ + 0.2);
    this.jet.rotation.y = 0.12;
    this.jet.visible = false;
    this.group.add(this.jet);
    this.wet = inst.add('disc', { x: CX - 3.2, y: 0.04, z: CZ + 0.2, scale: 5.5, color: 0x2fb8c8, owner: this.group });
    this.wet.setVisible(false);
    props.add(this.group, 'sign', { x: 478, z: 255.5, rotY: Math.PI / 2, text: 'WATER\nMAIN', color: 0xff6b5e });
    props.add(this.group, 'lamp', { x: 482, z: 264.5, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: 477.5, z: 264.5, color: 0x2fb8c8 });
    props.add(this.group, 'cones', { x: 482, z: 257, rotY: Math.PI / 2, color: 0xff8a3d });
  }

  private buildWorker() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(478, 0, 262.5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.worker = m;
    } catch { this.worker = null; }
  }

  private spawnCar() {
    if (this.car && !(this.car as any).destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CZ), Math.PI / 2, 0xff6b5e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.burstT = 0;
    this.duration = 60 + Math.random() * 30;
    this.clears = 0;
    this.shaking = true;
    this.jet.visible = true;
    this.wet?.setVisible(true);
    this.spawnCar();
    this.game.hud.toast('WATER MAIN BURST', 'Clear the pipe on the shake');
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-kerb-water-main', text: 'Clear the burst water main' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.shaking = false;
    this.jet.visible = false;
    this.wet?.setVisible(false);
    this.removeCar();
    this.setHud('');
    this.nextAuto = this.game.time + 360;
  }

  busy(): boolean { return this.live; }

  private clearPipe() {
    if (!this.live || this.disposed) return;
    this.clears++;
    this.game.hud.toast(this.shaking ? 'CLEARED ON THE SHAKE' : 'CLEARED', `${this.clears} of 6`);
    if (this.clears >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'water main cleared' });
      this.game.hud.toast('MAIN CLEARED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-kerb-water-main' });
      this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.live) {
      this.setHud('');
      if (this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 9 && h < 19) this.start();
        else this.nextAuto = this.game.time + 30;
      }
      if (this.worker && dx * dx + dz * dz < 120 * 120) this.worker.update(dt);
      return;
    }
    this.burstT += dt;
    const left = this.duration - this.burstT;
    if (left <= 0) {
      this.game.hud.toast('THE JET DIES DOWN', this.clears > 0 ? `${this.clears} of 6 cleared` : 'No clears');
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-kerb-water-main' });
      this.stop();
      return;
    }
    this.shakeAcc += dt;
    if (this.shakeAcc >= 0.1) {
      this.shakeAcc = 0;
      this.shaking = (this.burstT % 4.2) < 1.7;
    }
    const fan = this.shaking ? 1.18 + Math.sin(this.burstT * 14) * 0.06 : 0.72;
    this.jet.scale.set(fan, 1, 1);
    this.jetMat.emissiveIntensity = this.shaking ? 1.7 : 0.7;
    if (this.pipeMesh) {
      if (this.shaking) this.pipeMesh.position.set(Math.sin(this.burstT * 31) * 0.05, Math.sin(this.burstT * 37) * 0.03, 0);
      else this.pipeMesh.position.set(0, 0, 0);
      this.pipeMesh.updateMatrix();
    }
    const p = this.game.player.position;
    const nearPipe = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25;
    if (nearPipe) {
      (this.game as any).interact?.offer({
        id: 'sunset-kerb-water-main', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
        label: this.shaking ? `Hold to clear the shaking pipe ${this.clears}/6` : `Hold to clear the still pipe ${this.clears}/6`,
        hold: this.shaking ? 1 : 10,
        act: () => this.clearPipe(),
      });
    }
    if (nearPipe || (dx * dx + dz * dz < 900)) {
      this.setHud(`WATER MAIN ${this.clears}/6 - ${this.shaking ? 'SHAKING - hold now!' : 'still - 10s hold'} - ${Math.ceil(left)}s`);
    } else this.setHud('');
    if (this.worker && dx * dx + dz * dz < 120 * 120) this.worker.update(dt);
    if (this.game.frameBlips) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2fb8c8', size: 8 });
  }

  debug() {
    return { active: this.live, visible: this.group.visible, shaking: this.shaking, clears: this.clears, left: this.live ? Math.max(0, Math.ceil(this.duration - this.burstT)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.hud?.remove();
    this.wet?.remove();
    this.pipeMesh?.geometry.dispose();
    this.jet.geometry.dispose();
    this.game.gfx.scene.remove(this.group);
    this.jetMat.dispose();
    delete (this.game as any).sunsetKerbWaterMain;
  }
}
