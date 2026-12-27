import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -404;
const CZ = -1298;
const FALLBACK_GY = 89.7;
const NEAR = 300;
const NEED = 6;
const AUTO_EVERY = 360;
const SLOPE = 0.03;
const RAIL_HALF = 14;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();

export class NorthForestLogSlide implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private waterMat = mats.uniqueBasic({ color: 0x2e8fc2, transparent: true, opacity: 0.65 });
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc23d, emissiveIntensity: 0.5, roughness: 0.5 });
  private logs: InstBatch | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb347', size: 8 };
  private disposed = false;

  private gy = FALLBACK_GY;
  private live = false;
  private timeLeft = 0;
  private tows = 0;
  private swelling = false;
  private phaseT = 0;
  private swellAcc = 0;
  private slide = 0;
  private lastShift = -1;
  private nextAuto = 0;

  constructor(private game: Game) {
    (game as any).northForestLogSlide = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.nextAuto = game.time + AUTO_EVERY;
    this.group.name = 'north-forest-log-slide';
    game.gfx.scene.add(this.group);
    this.build();
    this.makePed();
    this.makeCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'logslide', name: 'LOG SLIDE', glyph: 'L', bg: '#8a5a2b',
        rows: () => [
          { t: 'Forest creek slide', s: this.live ? `${this.tows}/${NEED} tows - ${this.swelling ? 'SWELLING' : 'creek falling'}` : 'Slides every 6 minutes, 09:00-18:00', c: '#ffb347' },
          { t: 'Start a slide', s: `${NEED} clean tows pay ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  private railY(relX: number): number {
    return this.gy + 0.45 - ((relX + RAIL_HALF) * SLOPE);
  }

  private build() {
    const pitch = Math.atan(SLOPE);
    const parts: THREE.BufferGeometry[] = [];
    for (const dz of [-1.1, 1.1]) {
      const rail = new THREE.BoxGeometry(RAIL_HALF * 2 + 1, 0.18, 0.24).toNonIndexed();
      rail.rotateZ(-pitch);
      rail.translate(CX, this.railY(0) + 0.09, CZ + dz);
      parts.push(rail);
    }
    for (let i = 0; i < 8; i++) {
      const rel = -13 + i * 3.7;
      const tie = new THREE.BoxGeometry(0.7, 0.12, 3.2).toNonIndexed();
      tie.rotateZ(-pitch);
      tie.translate(CX + rel, this.railY(rel) - 0.02, CZ);
      parts.push(tie);
    }
    for (let i = 0; i < 5; i++) {
      const stump = new THREE.CylinderGeometry(0.45, 0.55, 0.55, 7).toNonIndexed();
      stump.translate(CX - 16 + i * 8, this.gy + 0.27, CZ + 6.5);
      parts.push(stump);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a5a32, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    const water = new THREE.BoxGeometry(RAIL_HALF * 2, 0.1, 2.3).toNonIndexed();
    water.rotateZ(-pitch);
    water.translate(CX, this.railY(0) + 0.02, CZ);
    this.myGeos.push(water);
    const waterMesh = new THREE.Mesh(water, this.waterMat);
    waterMesh.castShadow = false; waterMesh.receiveShadow = false;
    waterMesh.matrixAutoUpdate = false; waterMesh.updateMatrix();
    this.group.add(waterMesh);

    const lampParts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.09, 0.12, 3.4, 6).toNonIndexed();
    pole.translate(CX, this.gy + 1.7, CZ - 5);
    lampParts.push(pole);
    const head = new THREE.BoxGeometry(0.7, 0.35, 0.35).toNonIndexed();
    head.translate(CX, this.gy + 3.5, CZ - 5);
    lampParts.push(head);
    const lampGeo = mergeGeometries(lampParts, false);
    lampParts.forEach((g) => g.dispose());
    if (lampGeo) {
      this.myGeos.push(lampGeo);
      const lamp = new THREE.Mesh(lampGeo, this.lampMat);
      lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
      this.group.add(lamp);
    }

    if (!inst.hasKind('logslide-log')) {
      const logGeo = new THREE.CylinderGeometry(0.55, 0.6, 7, 10).toNonIndexed();
      logGeo.rotateZ(Math.PI / 2);
      inst.defineKind('logslide-log', logGeo, mats.std({ color: 0x6e4a26, roughness: 0.95 }));
    }
    this.logs = inst.batch('logslide-log', NEED, { owner: this.group });
    this.placeLogs(0);

    props.add(this.group, 'sign', { x: CX - 8, z: CZ - 4, text: 'LOG SLIDE', color: 0xd9a441 });
    props.add(this.group, 'floodlight', { x: CX + 14, z: CZ - 6, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 10, z: CZ + 5.5, color: 0xf0621c });
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.47));
      m.object.position.set(CX - 5, this.gy, CZ + 3.2);
      m.object.rotation.y = Math.PI * 0.85;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  private makeCar() {
    try {
      const v = this.game.spawnVehicle('delivery-flat', new THREE.Vector3(CX + 18, this.gy + 0.9, CZ + 11), -0.45, 0xb07a2e);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* car is dressing only */ }
  }

  private placeLogs(shift: number) {
    if (!this.logs) return;
    const pitch = Math.atan(SLOPE);
    for (let i = 0; i < NEED; i++) {
      const rel = -12 + i * 4.8 + shift;
      _e.set(0, (i % 2 === 0 ? 1 : -1) * 0.05, -pitch);
      _q.setFromEuler(_e);
      _p.set(CX + rel, this.railY(rel) + 0.55, CZ + (i % 2 === 0 ? -0.55 : 0.55));
      _m.compose(_p, _q, _s);
      this.logs.setMatrixAt(i, _m);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.tows = 0;
    this.swelling = true;
    this.phaseT = 0;
    this.swellAcc = 0;
    this.slide = 0;
    this.lastShift = -1;
    this.waterMat.opacity = 0.92;
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-log-slide', text: 'Tow logs only while the creek swells' });
    this.game.hud.toast('LOG SLIDE', 'Tow on the rise - let it rest on the fall');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.swelling = false;
    this.slide = 0;
    this.lastShift = -1;
    this.placeLogs(0);
    this.waterMat.opacity = 0.65;
    this.lampMat.emissiveIntensity = 0.5;
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  private tow() {
    if (!this.live) return;
    if (!this.swelling) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FALLING CREEK', '-10 seconds - wait for the swell');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
      if (this.timeLeft <= 0) this.fail();
      return;
    }
    this.tows++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    if (this.tows >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'log slide cleared' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-log-slide' });
      this.game.hud.toast('LOGS CLEARED', `+${PAY.job} dollars - all ${NEED} towed on the rise`);
      this.stop();
      return;
    }
    this.game.hud.toast(`LOG ${this.tows}/${NEED} TOWED`, this.swelling ? 'Nice - tow the next on the rise' : 'Next tow on the rise');
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'north-forest-log-slide' });
    this.game.hud.toast('SLIDE OVER', 'The creek ran out - next slide in 6 minutes');
    this.stop();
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
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);

    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (this.game.time >= this.nextAuto && h >= 9 && h < 18) this.start();
      else {
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'north-forest-log-slide-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
            label: `Start a log slide - ${NEED} clean tows pay ${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail(); return; }

    this.swellAcc += d;
    if (this.swellAcc >= 0.1) {
      this.swellAcc = 0;
      this.phaseT += 0.1;
      const wet = (this.game as any).weather?.cur?.rain ?? 0;
      const limit = this.swelling ? (wet > 0.4 ? 4.5 : 3.2) : 4.8;
      if (this.phaseT >= limit) {
        this.phaseT = 0;
        this.swelling = !this.swelling;
        this.waterMat.opacity = this.swelling ? 0.92 : 0.65;
        if (this.swelling) this.game.hud.toast('CREEK SWELLING', 'Tow now - the logs are moving');
      }
    }
    this.slide = Math.max(0, Math.min(10, this.slide + (this.swelling ? d * 1.2 : -d * 0.4)));
    const shift = Math.min(10, this.slide + this.tows * 2.0);
    if (Math.abs(shift - this.lastShift) > 0.01) { this.lastShift = shift; this.placeLogs(shift); }
    this.lampMat.emissiveIntensity = this.swelling ? 1.6 + Math.sin(this.game.time * 6) * 0.6 : 0.5;
    this.setHud(`LOG SLIDE ${this.tows}/${NEED} - ${this.swelling ? 'SWELL - tow now!' : 'creek falling - rest'} - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'north-forest-log-slide-tow', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 6,
        label: this.swelling ? `Tow log ${this.tows + 1}/${NEED} on the swell` : `Tow log ${this.tows + 1}/${NEED} - creek falling, -10 s`,
        act: () => this.tow(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, tows: this.tows, swelling: this.swelling, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.logs?.dispose();
    this.logs = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.waterMat.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).northForestLogSlide;
  }
}
