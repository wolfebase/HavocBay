import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -1164;
const CZ = -1178;
const FALLBACK_GY = 119.4;
const NEAR = 300;
const NEED = 6;
const AUTO_EVERY = 360;
const SLOPE = 0.03;
const RAIL_HALF = 13;
const TOP_Y = 16;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();

interface Lantern { x: number; z: number; y: number; state: 0 | 1 | 2; cool: number }

export class NorthForestThermalLanterns implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x3a2a14, emissive: 0xffc95e, emissiveIntensity: 0.5, roughness: 0.5 });
  private lanterns: InstBatch | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;

  private gy = FALLBACK_GY;
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private rising = true;
  private phaseT = 0;
  private thermalAcc = 0;
  private nextAuto = 0;
  private slots: Lantern[] = [];

  constructor(private game: Game) {
    (game as any).northForestThermalLanterns = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.nextAuto = game.time + AUTO_EVERY;
    for (let i = 0; i < NEED; i++) this.slots.push({ x: CX - 12 + i * 4.8, z: CZ, y: this.railY(-12 + i * 4.8) + 0.55, state: 0, cool: 0 });
    this.group.name = 'north-forest-thermal-lanterns';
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
        key: 'thermallanterns', name: 'THERMAL LANTERNS', glyph: 'T', bg: '#b07a2e',
        rows: () => [
          { t: 'Forest thermal lift', s: this.live ? `${this.clean}/${NEED} clean lifts - ${this.rising ? 'THERMAL RISING' : 'thermal falling'}` : 'Lifts every 6 minutes, 14:00-20:00', c: '#ffd23f' },
          { t: 'Start a lift', s: `${NEED} clean lifts pay ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  private railY(relX: number): number {
    return this.gy + 0.5 - ((relX + RAIL_HALF) * SLOPE);
  }

  private build() {
    const pitch = Math.atan(SLOPE);
    const stone: THREE.BufferGeometry[] = [];
    const rust: THREE.BufferGeometry[] = [];
    for (const dz of [-1.1, 1.1]) {
      const rail = new THREE.BoxGeometry(RAIL_HALF * 2 + 1, 0.18, 0.24).toNonIndexed();
      rail.rotateZ(-pitch);
      rail.translate(CX, this.railY(0) + 0.09, CZ + dz);
      rust.push(rail);
    }
    for (let i = 0; i < 8; i++) {
      const rel = -13 + i * 3.7;
      const tie = new THREE.BoxGeometry(0.7, 0.12, 3.2).toNonIndexed();
      tie.rotateZ(-pitch);
      tie.translate(CX + rel, this.railY(rel) - 0.02, CZ);
      stone.push(tie);
    }
    for (let i = 0; i < 5; i++) {
      const foot = new THREE.CylinderGeometry(0.45, 0.55, 0.55, 7).toNonIndexed();
      foot.translate(CX - 16 + i * 8, this.gy + 0.27, CZ + 6.5);
      stone.push(foot);
    }
    for (const [parts, hex] of [[stone, 0x8f8a7d], [rust, 0x9a4a26]] as const) {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) {
        this.myGeos.push(geo);
        const mesh = new THREE.Mesh(geo, mats.std({ color: hex, roughness: 0.95 }));
        mesh.castShadow = false; mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.group.add(mesh);
      }
    }

    const lampParts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.09, 0.12, 3.6, 6).toNonIndexed();
    pole.translate(CX, this.gy + 1.8, CZ - 4.5);
    lampParts.push(pole);
    const head = new THREE.BoxGeometry(0.8, 0.4, 0.4).toNonIndexed();
    head.translate(CX, this.gy + 3.7, CZ - 4.5);
    lampParts.push(head);
    const lampGeo = mergeGeometries(lampParts, false);
    lampParts.forEach((g) => g.dispose());
    if (lampGeo) {
      this.myGeos.push(lampGeo);
      const lamp = new THREE.Mesh(lampGeo, this.lampMat);
      lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
      this.group.add(lamp);
    }

    if (!inst.hasKind('thermal-lantern')) {
      const geo = new THREE.SphereGeometry(0.45, 10, 8).toNonIndexed();
      geo.scale(1, 1.25, 1);
      inst.defineKind('thermal-lantern', geo, mats.basic({ color: 0xffc95e }));
    }
    this.lanterns = inst.batch('thermal-lantern', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(1.35, 1.35, 1.35) });
    this.placeLanterns();

    props.add(this.group, 'sign', { x: CX - 9, z: CZ + 4, text: 'THERMAL LANTERNS', color: 0xd9a441 });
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

  private placeLanterns() {
    if (!this.lanterns) return;
    for (let i = 0; i < NEED; i++) {
      const s = this.slots[i];
      const scale = s.state === 2 ? 0.001 : 1;
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _p.set(s.x, s.y, s.z); _s.set(scale, scale, scale);
      _m.compose(_p, _q, _s);
      this.lanterns.setMatrixAt(i, _m);
    }
    _s.set(1, 1, 1);
  }

  private resetSlots() {
    for (let i = 0; i < NEED; i++) {
      const rel = -12 + i * 4.8;
      this.slots[i] = { x: CX + rel, z: CZ, y: this.railY(rel) + 0.55, state: 0, cool: 0 };
    }
    this.placeLanterns();
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.clean = 0;
    this.rising = true;
    this.phaseT = 0;
    this.thermalAcc = 0;
    this.resetSlots();
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-thermal-lanterns', text: 'Release lanterns only while the thermal rises' });
    this.game.hud.toast('THERMAL LANTERNS', 'Release on the rise - a falling release costs 10 seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.rising = true;
    this.phaseT = 0;
    this.resetSlots();
    this.lampMat.emissiveIntensity = 0.5;
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  private release() {
    if (!this.live) return;
    if (!this.rising) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FALLING THERMAL', '-10 seconds - wait for the rise');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
      if (this.timeLeft <= 0) this.fail();
      return;
    }
    const s = this.slots.find((l) => l.state === 0);
    if (!s) { this.game.hud.toast('NO LANTERN READY', 'Wait for a lantern to come down'); return; }
    s.state = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    this.game.hud.toast('LANTERN AWAY', 'Ride the thermal - watch it climb');
  }

  private bank() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'thermal lantern lift' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-thermal-lanterns' });
    this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - all ${NEED} clean lifts`);
    this.stop();
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'north-forest-thermal-lanterns' });
    this.game.hud.toast('THERMAL GONE', 'The lift ran out - next in 6 minutes');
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
      if (this.game.time >= this.nextAuto && h >= 14 && h < 20) this.start();
      else {
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'north-forest-thermal-lanterns-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
            label: `Start a thermal lift - ${NEED} clean releases pay ${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail(); return; }

    this.thermalAcc += d;
    if (this.thermalAcc >= 0.1) {
      this.thermalAcc = 0;
      this.phaseT += 0.1;
      const rain = (this.game as any).weather?.cur?.rain ?? 0;
      const limit = this.rising ? (rain > 0.4 ? 3.0 : 4.2) : 4.8;
      if (this.phaseT >= limit) {
        this.phaseT = 0;
        this.rising = !this.rising;
        if (this.rising) this.game.hud.toast('THERMAL RISING', 'Release now - the lantern will climb');
      }
    }

    let moved = false;
    for (let i = 0; i < NEED; i++) {
      const s = this.slots[i];
      if (s.state === 1) {
        s.y += (1.8 + (this.rising ? 3.4 : 0.4)) * d;
        s.x += Math.sin(this.game.time * 0.8 + i * 1.7) * 0.25 * d;
        moved = true;
        if (s.y >= this.gy + TOP_Y) {
          s.state = 2; s.cool = 4;
          this.clean++;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, this.gy + 1, s.z) });
          if (this.clean >= NEED) { this.bank(); return; }
        }
      } else if (s.state === 2) {
        s.cool -= d;
        if (s.cool <= 0) {
          const rel = -12 + i * 4.8;
          s.x = CX + rel; s.z = CZ; s.y = this.railY(rel) + 0.55; s.state = 0;
          moved = true;
        }
      }
    }
    if (moved) this.placeLanterns();
    this.lampMat.emissiveIntensity = this.rising ? 1.7 + Math.sin(this.game.time * 6) * 0.5 : 0.45;
    this.setHud(`THERMAL ${this.clean}/${NEED} - ${this.rising ? 'RISING - release!' : 'falling - wait'} - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'north-forest-thermal-lanterns-release', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 6,
        label: this.rising ? `Release lantern ${this.clean + 1}/${NEED} on the rise` : `Release lantern - thermal falling, -10 s`,
        act: () => this.release(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, rising: this.rising, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.lanterns?.dispose();
    this.lanterns = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).northForestThermalLanterns;
  }
}
