import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, pay, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1340, CZ = -304, GY = 11.4, NEAR = 300;
const RING_R = 28, INNER = 20, OUTER = 36, RUN_LEN = 300;
const GATE_PHI = [Math.PI / 3, Math.PI / 6, -Math.PI / 6, -Math.PI / 2, -Math.PI * 5 / 6, Math.PI * 5 / 6]; // travel order: phi decreases, yaw increases = left turns
const _m = new THREE.Matrix4();
const _t = { x: 0, y: 0, z: 0 };

interface Gate { x: number; z: number; hoop: InstHandle | null; done: boolean; }

export class LeftOnlyLoop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gates: Gate[] = [];
  private marshals: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private ring: InstHandle | null = null;
  private cones: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff8c1a', size: 8 };
  private running = false;
  private runT = 0;
  private nextGate = 0;
  private tainted = false;
  private outside = false;
  private geoOwned: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).leftOnlyLoop = this;
    this.group.name = 'left-only-loop';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 6; i++) {
      const p = GATE_PHI[i];
      this.gates.push({ x: CX + Math.cos(p) * RING_R, z: CZ + Math.sin(p) * RING_R, hoop: null, done: false });
    }
    this.build();
    this.buildMarshals();
    this.ensureCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb060;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const pad: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    const add = (arr: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    // Start apron + a centre island the loop sweeps around (kept inside the ring).
    add(pad, CX, GY + 0.06, CZ + RING_R, 14, 0.12, 9);
    add(pad, CX, GY + 0.06, CZ, 18, 0.12, 18);
    add(trim, CX, GY + 0.16, CZ + RING_R + 4.4, 14, 0.14, 0.5);
    add(trim, CX - 7.4, GY + 0.16, CZ + RING_R, 0.5, 0.14, 9);
    add(trim, CX + 7.4, GY + 0.16, CZ + RING_R, 0.5, 0.14, 9);
    for (const arr of [pad, trim]) {
      const geo = mergeGeometries(arr, false);
      arr.forEach((g) => g.dispose());
      if (!geo) continue;
      this.geoOwned.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: arr === pad ? 0x3d434b : 0xff8c1a, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'gantry', { x: CX, y: GY, z: CZ + RING_R, rotY: Math.PI / 2, text: 'LEFT ONLY', color: 0xff8c1a });
    props.add(this.group, 'cones', { x: CX - 9, y: GY, z: CZ + RING_R - 1, rotY: 0.15, color: 0xff8c1a });
    props.add(this.group, 'cones', { x: CX + 9, y: GY, z: CZ + RING_R + 1, rotY: Math.PI + 0.1, color: 0xff8c1a });
    props.add(this.group, 'lamp', { x: CX - 12, y: GY, z: CZ + RING_R + 3, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 12, y: GY, z: CZ - RING_R - 3, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 12, y: GY, z: CZ + RING_R + 3, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 14, y: GY, z: CZ, rotY: Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'floodlight', { x: CX + 14, y: GY, z: CZ, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'crates', { x: CX - 7, y: GY, z: CZ - 6, rotY: 0.35, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 7, y: GY, z: CZ + 6, rotY: -0.3, color: 0xff8c1a });
    props.add(this.group, 'tyres', { x: CX - 6, y: GY, z: CZ + 6, rotY: 0.2, color: 0xd8322a });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: RING_R, color: 0xff8c1a, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 36, { owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 0.9, 0.42), color: 0xff8c1a });
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      _m.makeRotationY(-a);
      _m.setPosition(CX + Math.cos(a) * RING_R, GY, CZ + Math.sin(a) * RING_R);
      this.cones.setMatrixAt(i, _m);
    }
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      const h = inst.add('hoop', { x: g.x, y: GY + 3.1, z: g.z, scale: 3.1, rotY: Math.PI - GATE_PHI[i], color: 0xffd23f, owner: this.group });
      g.hoop = h;
    }
  }

  private buildMarshals() {
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      const x = CX + Math.cos(a) * 34, z = CZ + Math.sin(a) * 34;
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(x, GY, z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.marshals.push(m);
    }
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = null;
    try {
      const kind = 'sports' in (VEHICLE_SPECS as Record<string, unknown>) ? 'sports' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, GY + 0.9, CZ + RING_R), Math.PI / 2, 0xff8c1a);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  private resetCar() {
    const c = this.car; if (!c || c.destroyed) { this.ensureCar(); return; }
    try {
      c.body.setTranslation({ x: CX, y: GY + 0.9, z: CZ + RING_R }, true);
      c.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);
      c.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      c.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; c.steerSmoothed = 0;
  }

  start(payEntry = false) {
    if (this.running || this.disposed) return;
    if (payEntry && !charge(this.game, PAY.petty, 'left only entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.ensureCar(); if (!this.car) { this.game.hud.toast('NO CAR', 'The left-only car is gone'); return; }
    this.resetCar();
    try {
      if (this.game.player.vehicle && this.game.player.vehicle !== this.car) this.game.player.exit();
      if (this.game.player.vehicle !== this.car) this.game.player.enter(this.car);
    } catch { /* player seats by hand */ }
    this.running = true; this.runT = RUN_LEN; this.nextGate = 0; this.tainted = false; this.outside = false;
    for (const g of this.gates) { g.done = false; g.hoop?.setColor(0xffd23f); }
    this.game.bus.emit('mission', { kind: 'start', id: 'left-only-loop', text: 'Left only - 6 gates' });
    this.game.hud.toast('LEFT ONLY', 'The wheel only turns left - loop around every gate');
    this.setHud(`Gate 1/6 - left only - ${Math.ceil(this.runT)}s`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.car && !this.car.destroyed) { this.car.input.steer = 0; this.car.steerSmoothed = 0; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'left-only-loop' });
    this.setHud('');
  }

  busy() { return this.running; }

  fixedUpdate(_dt: number) {
    // Systems step before vehicles: clamping here lands before Vehicle reads input.
    // steer > 0 turns right (axis KeyA/KeyD, wheel angle negated), so left-only = steer <= 0.
    if (!this.running || !this.car || this.car.destroyed || this.game.player.vehicle !== this.car) return;
    if (this.car.input.steer > 0) this.car.input.steer = 0;
    if (this.car.steerSmoothed > 0) this.car.steerSmoothed = 0;
  }

  private passGate() {
    const g = this.gates[this.nextGate];
    g.done = true; g.hoop?.setColor(0x3cdc5a);
    pay(this.game, PAY.petty, 'left only gate');
    this.game.hud.toast(`GATE ${this.nextGate + 1}/6`, `+${PAY.petty} dollars - loop left for the next`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: g.x, y: GY + 1, z: g.z } });
    this.nextGate++;
    if (this.nextGate >= this.gates.length) this.finishRun();
  }

  private finishRun() {
    if (!this.running) return;
    pay(this.game, PAY.job, 'left only six gates');
    this.game.hud.toast('SIX GATES', `+${PAY.job} dollars`);
    if (!this.tainted) { pay(this.game, PAY.score, 'left only clean ring'); this.game.hud.toast('CLEAN RING', `+${PAY.score} dollars - never left the ring`); }
    this.game.bus.emit('mission', { kind: 'pass', id: 'left-only-loop' });
    this.running = false;
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    if (this.running) {
      this.runT -= d;
      if (this.runT <= 0) { this.game.hud.toast('TIME UP', this.nextGate ? `${this.nextGate}/6 gates banked` : 'No gates - loop left, not right'); this.stop(); }
    }
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (this.running) this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 10 && hour < 20;
    const atGantry = (p.x - CX) ** 2 + (p.z - (CZ + RING_R)) ** 2 < 36;
    if (!this.running) {
      if (!this.car || this.car.destroyed) this.ensureCar();
      if (open && !this.game.dead && atGantry) {
        (this.game as any).interact?.offer({
          id: 'left-only-entry', x: CX, y: GY + 1, z: CZ + RING_R, r: 6, priority: 3, vehicleOk: true,
          label: `Left Only - ${PAY.petty} dollars entry, 5 minutes`,
          act: () => this.start(true),
        });
      } else if (!open && !this.game.dead && atGantry) {
        (this.game as any).interact?.offer({
          id: 'left-only-closed', x: CX, y: GY + 1, z: CZ + RING_R, r: 6, priority: 3, vehicleOk: true,
          label: 'Left Only - open 10:00-20:00',
          act: () => this.game.hud.toast('LEFT ONLY', 'Open 10:00-20:00 - the wheel still only goes left'),
        });
      }
      if (open) this.game.frameBlips.push(this.blip);
    } else if (this.car && !this.car.destroyed && this.game.player.vehicle === this.car && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600) {
      if (atGantry && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'left-only-stop', x: CX, y: GY + 1, z: CZ + RING_R, r: 6, priority: 3, vehicleOk: true,
          label: 'End run', act: () => this.stop(),
        });
      }
      const cp = this.car.body.translation();
      _t.x = cp.x; _t.z = cp.z;
      const r = Math.hypot(_t.x - CX, _t.z - CZ);
      if (this.car.speed > 2 && (r < INNER || r > OUTER)) {
        if (!this.outside) {
          this.outside = true; this.tainted = true;
          const lost = takeUpTo(this.game, PAY.petty, 'left only cut the loop');
          this.game.hud.toast('OFF THE RING', lost > 0 ? `-${lost} dollars - stay on the loop` : 'Stay on the loop - clean bonus lost');
        }
      } else if (r >= INNER && r <= OUTER) this.outside = false;
      const g = this.gates[this.nextGate];
      if (g && (cp.x - g.x) ** 2 + (cp.z - g.z) ** 2 < 25) this.passGate();
      if (this.running) {
        const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
        this.setHud(`Gate ${Math.min(this.nextGate + 1, 6)}/6  ${mm}:${String(ss).padStart(2, '0')}  ${this.tainted ? 'ring cut' : 'left only'}`);
      }
    } else if (this.running) {
      const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
      this.setHud(`Gate ${Math.min(this.nextGate + 1, 6)}/6  ${mm}:${String(ss).padStart(2, '0')}  get in the orange car`);
    }
    for (const m of this.marshals) {
      if ((cam.x - m.object.position.x) ** 2 + (cam.z - m.object.position.z) ** 2 < 14400) m.update(d);
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      open: this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 20,
      nextGate: this.nextGate, gates: this.gates.filter((g) => g.done).length,
      tainted: this.tainted, runT: Math.max(0, this.runT),
      car: !!this.car && !this.car.destroyed, steer: this.car?.input.steer ?? null,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoOwned) g.dispose();
    this.ring?.remove(); this.cones?.dispose();
    for (const g of this.gates) g.hoop?.remove();
    this.marshals.length = 0;
    this.hud?.remove();
    delete (this.game as any).leftOnlyLoop;
  }
}
