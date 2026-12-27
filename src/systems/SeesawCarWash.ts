/**
 * S2510 Seesaw Car Wash - one car up, one car down.
 * Flat open lot at (-198, -682), ground y 0.8, open 09:00-18:00.
 * A seesaw plank balances two wash cars: loading a crate on the low car
 * lifts the high car into the brushes. Keep the plank level while both
 * cars get clean. A/D picks a car, hold E loads a crate. A balanced wash
 * of both cars banks PAY.petty; 4 washes pays PAY.job, 4 washes with no
 * tip pays PAY.score; tipping the plank costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -198, CZ = -682;
const GY = 0.8;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 18;
const DURATION = 240;
const GOAL = 4;
const MAX_PER_CAR = 2;
const TIP_TILT = 0.38;
const HALF_PLANK = 8.5;

const _m = new THREE.Matrix4();

export class SeesawCarWash implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private plank = new THREE.Group();
  private brushes: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private ringL: InstHandle;
  private ringR: InstHandle;
  private crates: InstBatch;
  private foam: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private cars: Vehicle[] = [];
  private spawned = false;
  private open = false;
  private disposed = false;

  private running = false;
  private timeLeft = 0;
  private selected = 0;
  private prevAxis = 0;
  private loads = [0, 0];
  private clean = [0, 0];
  private washes = 0;
  private tips = 0;
  private tipCd = 0;
  private tilt = 0;
  private tiltV = 0;
  private brushSpin = 0;

  constructor(private game: Game) {
    (game as any).seesawCarWash = this;
    this.group.name = 'seesaw-car-wash';
    this.dyn.name = 'seesaw-car-wash-dyn';
    this.build();
    this.group.add(this.dyn);
    this.plank.position.set(CX, GY + 0.65, CZ);
    this.dyn.add(this.plank);
    this.ringL = inst.add('ring', { x: CX - 7.5, y: GY + 0.06, z: CZ, scale: 2.2, color: 0x35c8ff, owner: this.dyn });
    this.ringR = inst.add('ring', { x: CX + 7.5, y: GY + 0.06, z: CZ, scale: 2.2, color: 0x35c8ff, owner: this.dyn });
    this.crates = inst.batch('box', 4, { owner: this.plank, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9), color: 0xd99a3a });
    this.foam = inst.batch('orb', 6, { owner: this.dyn, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0xeafcff });
    this.foam.visible = false;
    game.gfx.scene.add(this.group);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aee6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  private build() {
    props.add(this.group, 'gantry', { x: CX, z: CZ - 10, text: 'SEESAW WASH' });
    props.add(this.group, 'stall', { x: CX - 15, z: CZ + 8, rotY: 0.35, text: 'SOAP & CRATES', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ - 8 });
    props.add(this.group, 'floodlight', { x: CX + 13, z: CZ - 8, rotY: -0.5 });
    props.add(this.group, 'crates', { x: CX + 15, z: CZ + 8, rotY: -0.3 });
    props.add(this.group, 'barrier', { x: CX - 13, z: CZ + 14, rotY: 0.2 });
    props.add(this.group, 'barrier', { x: CX + 13, z: CZ + 14, rotY: -0.2 });

    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(HALF_PLANK * 2, 0.35, 3.6).toNonIndexed();
    board.translate(0, 0, 0);
    parts.push(board);
    for (const s of [-1, 1]) {
      const foot = new THREE.BoxGeometry(1.2, 0.5, 4.2).toNonIndexed();
      foot.translate(s * HALF_PLANK, -0.2, 0);
      parts.push(foot);
      const trim = new THREE.BoxGeometry(HALF_PLANK * 2, 0.12, 0.3).toNonIndexed();
      trim.translate(0, 0.24, s * 1.7);
      parts.push(trim);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const plankMesh = new THREE.Mesh(geo, mats.std({ color: 0x9a6a34, roughness: 0.85 }));
      plankMesh.castShadow = false;
      plankMesh.receiveShadow = true;
      this.plank.add(plankMesh);
    }
    const frameParts: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const leg = new THREE.BoxGeometry(0.35, 1.3, 3.2).toNonIndexed();
      leg.translate(s * 2.4, 0.65, 0);
      frameParts.push(leg);
    }
    const topBar = new THREE.BoxGeometry(5.6, 0.3, 3.4).toNonIndexed();
    topBar.translate(0, 1.35, 0);
    frameParts.push(topBar);
    const hub = new THREE.CylinderGeometry(0.55, 0.55, 3.6, 12).toNonIndexed();
    hub.rotateX(Math.PI / 2);
    hub.translate(0, 1.5, 0);
    frameParts.push(hub);
    const frameGeo = mergeGeometries(frameParts, false);
    frameParts.forEach((g) => g.dispose());
    if (frameGeo) {
      this.geos.push(frameGeo);
      const frame = new THREE.Mesh(frameGeo, mats.std({ color: 0x3a4550, roughness: 0.55, metalness: 0.6 }));
      frame.position.set(CX, GY, CZ);
      frame.castShadow = false;
      this.dyn.add(frame);
    }
    const tankGeo = new THREE.CylinderGeometry(1.1, 1.1, 2.4, 14).toNonIndexed();
    this.geos.push(tankGeo);
    const tank = new THREE.Mesh(tankGeo, mats.std({ color: 0x2f8fd8, roughness: 0.4, metalness: 0.4 }));
    tank.position.set(CX + 16, GY + 1.2, CZ - 6);
    tank.castShadow = false;
    this.dyn.add(tank);
    const brushGeo = new THREE.CylinderGeometry(0.7, 0.7, 2.6, 12).toNonIndexed();
    this.geos.push(brushGeo);
    const brushMat = mats.std({ color: 0xffc93c, roughness: 0.7 });
    for (const s of [-1, 1]) {
      const b = new THREE.Mesh(brushGeo, brushMat);
      b.position.set(CX + s * 7.5, GY + 3.1, CZ - 1.4);
      b.castShadow = false;
      b.userData.hero = true;
      this.dyn.add(b);
      this.brushes.push(b);
    }
  }

  private spawnCars() {
    if (this.spawned) return;
    const kinds = ['sedan', 'sports', 'suv', 'van'].filter((k) => k in VEHICLE_SPECS);
    const kinds2 = kinds.length ? kinds : ['sedan'];
    const cols = [0x35c8ff, 0xff9f2e];
    for (let i = 0; i < 2; i++) {
      const v = this.game.spawnVehicle(kinds2[i % kinds2.length], new THREE.Vector3(CX + (i ? 7.5 : -7.5), GY + 0.9, CZ + 1.2), 0, cols[i]);
      v.input.handbrake = true;
      v.input.throttle = 0;
      v.input.steer = 0;
      this.cars.push(v);
    }
    this.spawned = true;
  }

  private removeCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.spawned = false;
  }

  private startShift() {
    if (this.running || !this.open || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'seesaw car wash shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.selected = 0;
    this.loads = [0, 0];
    this.clean = [0, 0];
    this.washes = 0;
    this.tips = 0;
    this.tilt = 0;
    this.tiltV = 0;
    this.tipCd = 0;
    this.foam.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'seesaw-car-wash', text: 'Seesaw car wash shift' });
    this.game.hud.toast('SHIFT ON', 'A/D picks a car, hold E loads a crate');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private endShift(done: boolean) {
    if (!this.running) return;
    this.running = false;
    this.foam.visible = false;
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'seesaw-car-wash' });
    if (!done) this.game.hud.toast('SHIFT OVER', `${this.washes}/${GOAL} washes`);
  }

  stop() { this.endShift(false); }

  busy(): boolean { return this.running; }

  private loadCrate() {
    const i = this.selected;
    if (this.loads[i] >= MAX_PER_CAR) {
      this.game.hud.toast('CAR FULL', 'Pick the other car');
      return;
    }
    this.loads[i]++;
    this.clean[i] = Math.max(0, this.clean[i] - 0.05);
    this.game.hud.toast(i ? 'CRATE ON RIGHT' : 'CRATE ON LEFT', `Load ${this.loads[i]}/${MAX_PER_CAR} - plank ${this.tilt > 0.03 ? 'dips right' : this.tilt < -0.03 ? 'dips left' : 'level'}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private tipPlank() {
    this.tips++;
    this.tipCd = 2;
    takeUpTo(this.game, PAY.petty, 'seesaw tip');
    this.game.hud.toast('PLANK TIPPED', `${PAY.petty} dollars spilled`);
    this.loads = [0, 0];
    this.clean = [0, 0];
    this.tilt = 0;
    this.tiltV = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/crash_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private completeWash() {
    this.washes++;
    this.loads = [0, 0];
    this.clean = [0, 0];
    if (this.washes >= GOAL) {
      const bonus = this.tips === 0 ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: bonus, reason: this.tips === 0 ? 'seesaw wash: flawless' : 'seesaw wash: 4 washes' });
      this.game.hud.toast(this.tips === 0 ? 'FLAWLESS WASH' : 'SHIFT COMPLETE', `+${bonus} dollars`);
      this.endShift(true);
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'seesaw wash' });
    this.game.hud.toast(`WASH ${this.washes}/${GOAL}`, `+${PAY.petty} dollars`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateCrates() {
    let idx = 0;
    for (let side = 0; side < 2; side++) {
      const s = side ? 1 : -1;
      const x = s * (HALF_PLANK - 0.8);
      for (let k = 0; k < this.loads[side]; k++) {
        _m.makeTranslation(x, 0.8 + k * 0.95, 0);
        this.crates.setMatrixAt(idx, _m);
        idx++;
      }
    }
    for (let i = idx; i < 4; i++) {
      _m.makeTranslation(0, -10, 0);
      this.crates.setMatrixAt(i, _m);
    }
    this.crates.instanceMatrix.needsUpdate = true;
  }

  private updateFoam() {
    if (!this.running) return;
    for (let i = 0; i < 6; i++) {
      const car = i % 2;
      const x = CX + (car ? 7.5 : -7.5) + (i % 3 - 1) * 1.6;
      const z = CZ + 1.2 + ((i >> 1) - 0.5) * 1.4;
      const bob = Math.sin(this.game.time * 3 + i) * 0.12;
      _m.makeTranslation(x, GY + 1.15 + bob * this.clean[car], z);
      this.foam.setMatrixAt(i, _m);
    }
    this.foam.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const nowOpen = h >= OPEN_H && h < CLOSE_H;
    if (nowOpen !== this.open) {
      this.open = nowOpen;
      if (this.open) {
        this.spawnCars();
        if (!this.running) this.game.hud.toast('SEESAW WASH OPEN', '09:00-18:00');
      } else {
        if (this.running) this.endShift(false);
        this.removeCars();
      }
    }
    if (!this.open) {
      this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearGantry = (p.x - CX) ** 2 + (p.z - (CZ - 10)) ** 2 < 64;
    const nearCar = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    if (!this.running) {
      if (!this.game.player.vehicle && !this.game.dead && nearGantry) {
        (this.game as any).interact?.offer({
          id: 'seesaw-start', x: CX, y: 1, z: CZ - 10, r: 8, priority: 3, vehicleOk: true,
          label: `Start wash shift - ${PAY.petty} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud(nearGantry ? 'Seesaw wash open - start a shift' : '');
      this.plank.rotation.z = Math.sin(this.game.time * 0.8) * 0.02;
      return;
    }
    const axis = this.game.input.axis('KeyA', 'KeyD');
    if (this.prevAxis <= 0 && axis > 0) this.selected = 1;
    if (this.prevAxis >= 0 && axis < 0) this.selected = 0;
    this.prevAxis = axis;
    const sx = CX + (this.selected ? 7.5 : -7.5);
    if (!this.game.dead && (p.x - sx) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'seesaw-load', x: sx, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true, hold: 1.0,
        label: `Load crate on ${this.selected ? 'right' : 'left'} car`,
        act: () => this.loadCrate(),
      });
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.endShift(false);
      return;
    }
    this.tipCd -= d;
    const target = (this.loads[1] - this.loads[0]) * 0.16;
    this.tiltV += (target - this.tilt) * 4.5 * d - this.tiltV * 1.6 * d;
    this.tilt += this.tiltV * d;
    this.plank.rotation.z = this.tilt;
    const tiltAbs = Math.abs(this.tilt);
    if (tiltAbs > TIP_TILT && this.tipCd <= 0) this.tipPlank();
    const rate = 0.09 + Math.min(0.22, tiltAbs * 0.5);
    if (this.loads[0] + this.loads[1] >= 2) {
      this.clean[0] = Math.min(1, this.clean[0] + rate * d);
      this.clean[1] = Math.min(1, this.clean[1] + rate * d);
    }
    if (this.clean[0] >= 1 && this.clean[1] >= 1) this.completeWash();
    this.brushSpin += d * (2 + tiltAbs * 14 + (this.running ? 2 : 0));
    for (const b of this.brushes) b.rotation.y = this.brushSpin;
    this.updateCrates();
    this.updateFoam();
    const side = this.selected ? 'right' : 'left';
    const mins = Math.ceil(this.timeLeft / 60);
    this.setHud(`WASH ${this.washes}/${GOAL} - ${mins} min - ${side} car - load ${this.loads[0]}-${this.loads[1]} - ${tiltAbs > 0.3 ? 'TIPPING!' : tiltAbs > 0.03 ? 'tilted' : 'level'}`);
    void nearCar;
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      open: this.open,
      washes: this.washes,
      tips: this.tips,
      tilt: Math.round(this.tilt * 100) / 100,
      loads: [...this.loads],
      selected: this.selected,
      cars: this.cars.length,
      timeLeft: Math.round(this.timeLeft),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCars();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.geos.includes(m.geometry)) m.geometry.dispose();
    });
    for (const g of this.geos) g.dispose();
    this.ringL.remove();
    this.ringR.remove();
    for (const h of this.crates.handles) h.remove();
    for (const h of this.foam.handles) h.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).seesawCarWash;
  }
}
