import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -517, CZ = -327;
const NEAR = 300;
const PAVE_Z = -316.5;
const OFFER_Z = -317;
const GOOD_DEG = 10, BAD_DEG = 25;
const NEED_CLEAN = 6, BANK_CLEAN = 2;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function part(hex: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (yaw) g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw));
  return paint(g.translate(x, y, z), hex);
}

export class RustDocksStackLean implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private stack: THREE.Mesh | null = null;
  private stackGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private cones: THREE.Object3D | null = null;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a2e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private left = 0;
  private elapsed = 0;
  private swing = 0;
  private sampledDeg = 0;
  private amp = 20;
  private clean = 0;
  private braces = 0;
  private nextAuto = 0;
  private checkAcc = 0;
  private swingAcc = 0;
  private braceCd = 0;

  constructor(private game: Game) {
    (game as any).rustDocksStackLean = this;
    this.group.name = 'rust-docks-stack-lean';
    this.game.gfx.scene.add(this.group);
    // At rest only the LEAN sign and the ring show; stack, crew, cones and car appear on a run.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI, text: 'LEAN', color: 0xff9a2e });
    this.cones = props.add(this.group, 'cones', { x: CX, z: PAVE_Z + 1.2, rotY: Math.PI / 2, color: 0xff6a2e });
    this.cones.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff9a2e, owner: this.group });
    this.buildStack();
    this.buildPed();
    this.nextAuto = this.game.time + 360;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private buildStack() {
    const parts: THREE.BufferGeometry[] = [];
    const cols = [0xb84a2e, 0x2e6ab8, 0xb8a02e];
    for (let i = 0; i < 3; i++) {
      const y = 1.3 + i * 2.6;
      const off = i * 0.22;
      parts.push(part(cols[i]!, off, y, 0, 6.4, 2.6, 2.4));
      for (let r = 0; r < 6; r++) parts.push(part(0x3a2e28, off - 2.8 + r * 1.12, y, 1.22, 0.18, 2.3, 0.08));
      parts.push(part(0x22201e, off - 3.05, y, 0, 0.25, 2.7, 2.55));
      parts.push(part(0x22201e, off + 3.05, y, 0, 0.25, 2.7, 2.55));
      parts.push(part(0xd8d0c0, off, y + 1.32, 0, 6.5, 0.1, 2.5));
    }
    parts.push(part(0x5a4a3a, 0, 0.25, 0, 7.2, 0.5, 3.2));
    parts.push(part(0xffd23f, 0.22, 8.15, 0, 6.5, 0.3, 2.5));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.stackGeo = geo;
    this.stack = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
    this.stack.position.set(CX, 0, CZ);
    this.stack.castShadow = false; this.stack.receiveShadow = true;
    this.stack.visible = false;
    this.group.add(this.stack);
  }

  private buildPed() {
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.object.position.set(CX + 6.5, 0, PAVE_Z);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.ped.object.visible = false;
    this.group.add(this.ped.object);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : 'delivery';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 9, 0.9, -321.5), Math.PI / 2, 0xb84a2e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() { this.begin(true); }
  private begin(auto: boolean) {
    if (this.disposed || this.active) return;
    if (auto) {
      const h = this.game.gfx.timeOfDay;
      if (h < 7 || h >= 19) { this.nextAuto = this.game.time + 60; return; }
    }
    this.active = true;
    this.left = 60 + Math.random() * 30;
    this.elapsed = 0;
    this.swing = 0;
    this.sampledDeg = 0;
    this.amp = 27;
    this.clean = 0;
    this.braces = 0;
    this.braceCd = 0;
    this.checkAcc = 0;
    this.swingAcc = 0;
    if (this.stack) this.stack.visible = true;
    if (this.ped) this.ped.object.visible = true;
    if (this.cones) this.cones.visible = true;
    this.ring.setColor(0xff4444);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-stack-lean', text: 'Brace the leaning stack' });
    this.game.hud.toast('STACK LEANING', `Brace under ${GOOD_DEG} degrees - ${NEED_CLEAN} clean braces bank the lean`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.endLean(false, 'Lean stopped');
  }

  private endLean(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.nextAuto = this.game.time + 360;
    if (this.stack) this.stack.visible = false;
    if (this.ped) this.ped.object.visible = false;
    if (this.cones) this.cones.visible = false;
    this.ring.setColor(0xff9a2e);
    this.removeCar();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'stack lean banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-stack-lean', text: 'Stack steadied' });
      this.game.hud.toast('LEAN BANKED', `+${PAY.job} dollars - stack still standing`);
    } else if (why !== 'Lean stopped') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-stack-lean', text: why });
      this.game.hud.toast('LEAN LOST', why);
    }
    this.setHud('');
  }

  private brace() {
    if (!this.active || this.braceCd > 0 || this.disposed) return;
    this.braceCd = 1.4;
    this.braces++;
    const deg = Math.abs(this.sampledDeg);
    if (deg <= GOOD_DEG) {
      this.clean++;
      this.amp = Math.max(14, this.amp * 0.92);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean stack brace' });
      this.game.hud.toast('CLEAN BRACE', `${this.clean}/${NEED_CLEAN} - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED_CLEAN) this.endLean(true, 'Six clean braces');
    } else if (deg > BAD_DEG) {
      this.left -= 10;
      this.game.hud.toast('TOO WILD', `Over ${BAD_DEG} degrees - 10 seconds lost`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('ROUGH BRACE', `Wait for under ${GOOD_DEG} degrees to get paid`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  busy(): boolean { return this.active; }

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
    if (this.braceCd > 0) this.braceCd -= dt;
    if (!this.active) {
      this.setHud('');
      this.checkAcc += dt;
      if (this.checkAcc >= 1) {
        this.checkAcc = 0;
        if (this.game.time >= this.nextAuto) this.begin(true);
      }
      return;
    }
    this.elapsed += dt;
    this.left -= dt;
    if (this.left <= 0) {
      if (this.clean >= BANK_CLEAN) this.endLean(true, 'Lean survived');
      else this.endLean(false, `Lean came down - ${this.clean}/${BANK_CLEAN} clean braces`);
      return;
    }
    this.swingAcc += dt;
    if (this.swingAcc >= 0.1) {
      this.swingAcc = 0;
      this.swing = Math.sin(this.elapsed * 0.65) * this.amp + Math.sin(this.elapsed * 2.1 + 1.3) * 4;
      this.sampledDeg = this.swing;
    }
    if (this.stack) this.stack.rotation.z = -(this.swing * Math.PI / 180);
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(dt);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const deg = Math.abs(this.sampledDeg);
    const label = deg <= GOOD_DEG ? `Brace the stack - steady! +${PAY.petty} dollars` : deg > BAD_DEG ? `Brace the stack - too wild, -10 seconds` : `Brace the stack - wait for under ${GOOD_DEG} degrees`;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - OFFER_Z) ** 2 < 30.25) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-stack-lean-brace', x: CX, y: 1, z: OFFER_Z, r: 5.5, priority: 6, hold: 1,
        label, act: () => this.brace(),
      });
    }
    this.setHud(`STACK ${Math.round(deg)} degrees - ${this.clean}/${NEED_CLEAN} clean - ${Math.ceil(this.left)}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, swingDeg: Math.round(this.sampledDeg), clean: this.clean, braces: this.braces, timeLeft: this.active ? Math.ceil(this.left) : 0, hasCar: !!this.car, hasStack: this.stack?.visible ?? false };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.stackGeo?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksStackLean;
  }
}
