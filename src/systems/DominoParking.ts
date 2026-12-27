import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, pay, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1450, CZ = -2413;
const NEAR = 300;
const RUN_LEN = 300; // 5 minutes
const STAGE_X = CX - 20;
const BAY_X = CX - 2;
const PUSH_X = CX - 30;
const YAW = Math.PI / 2; // local +Z forward -> facing +X (east, towards the bays)
const KINDS = ['sedan', 'hatchback-sports', 'suv', 'muscle', 'sedan-sports', 'van'];
const COLORS = [0xd83a2a, 0x2a6fd8, 0xf2c234, 0x3cb54a, 0x8a4fd8, 0xe8e8e8];
const _m = new THREE.Matrix4();
const _f = { x: 0, y: 0, z: 0 };
const _t = { x: 0, y: 0, z: 0 };

interface BayCar {
  v: Vehicle | null;
  x: number; z: number; // staging spot
  bx: number; bz: number; // bay centre
  ring: InstHandle | null;
  banked: boolean;
  lost: boolean;
  settledT: number;
}

export class DominoParking implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cars: BayCar[] = [];
  private pushCar: Vehicle | null = null;
  private cones: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private running = false;
  private runT = 0;
  private pushes = 0;
  private pushCd = 0;
  private bankedCount = 0;
  private jobPaid = false;
  private scorePaid = false;
  private checkAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).dominoParking = this;
    this.group.name = 'domino-parking';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < 6; i++) {
      const z = CZ - 17.5 + i * 7;
      this.cars.push({ v: null, x: STAGE_X, z, bx: BAY_X, bz: z, ring: null, banked: false, lost: false, settledT: 0 });
    }
    this.build();
    this.ensureCars();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slope fallback */ }
    return 70.9;
  }

  private build() {
    props.add(this.group, 'gantry', { x: PUSH_X, y: this.gy(PUSH_X, CZ - 17.5), z: CZ - 17.5, rotY: Math.PI / 2, text: 'DOMINO PARKING', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 34, y: this.gy(CX - 34, CZ + 24), z: CZ + 24, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 6, y: this.gy(CX + 6, CZ - 24), z: CZ - 24, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 8, y: this.gy(CX + 8, CZ), z: CZ, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'floodlight', { x: CX - 34, y: this.gy(CX - 34, CZ), z: CZ, rotY: Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'cones', { x: CX - 36, y: this.gy(CX - 36, CZ + 21), z: CZ + 21, rotY: 0.2, color: 0xff8c1a });
    props.add(this.group, 'cones', { x: CX + 8, y: this.gy(CX + 8, CZ - 21), z: CZ - 21, rotY: Math.PI + 0.15, color: 0xff8c1a });
    props.add(this.group, 'barrier', { x: CX - 36, y: this.gy(CX - 36, CZ - 17.5), z: CZ - 17.5, rotY: Math.PI / 2, color: 0xff8c1a });
    props.add(this.group, 'barrier', { x: CX + 8, y: this.gy(CX + 8, CZ + 17.5), z: CZ + 17.5, rotY: -Math.PI / 2, color: 0xff8c1a });
    for (const c of this.cars) {
      c.ring = inst.add('ring', { x: c.bx, y: this.gy(c.bx, c.bz) + 0.08, z: c.bz, scale: 3.6, color: 0xffd23f, owner: this.group });
    }
    this.cones = inst.batch(prop('coneUnit'), 22, { owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 0.9, 0.42), color: 0xff8c1a });
    let k = 0;
    for (let i = 0; i < 11; i++) { // north edge of the lot
      _m.makeTranslation(CX - 34 + i * 4.4, this.gy(CX - 34 + i * 4.4, CZ - 22), CZ - 22);
      this.cones.setMatrixAt(k++, _m);
    }
    for (let i = 0; i < 11; i++) { // south edge
      _m.makeTranslation(CX - 34 + i * 4.4, this.gy(CX - 34 + i * 4.4, CZ + 22), CZ + 22);
      this.cones.setMatrixAt(k++, _m);
    }
  }

  private spawn(kind: string, x: number, z: number, color: number): Vehicle | null {
    if (!(kind in VEHICLE_SPECS)) kind = 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.gy(x, z) + 0.9, z), YAW, color);
      v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private ensureCars() {
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.v && !c.v.destroyed) continue;
      c.v = this.spawn(KINDS[i], c.x, c.z, COLORS[i]);
      if (c.v) c.v.input.handbrake = true;
    }
    if (!this.pushCar || this.pushCar.destroyed) {
      this.pushCar = this.spawn('sports', PUSH_X, CZ - 17.5, 0xff8c1a);
      if (this.pushCar) this.pushCar.input.handbrake = true;
    }
  }

  private placeCar(v: Vehicle, x: number, z: number) {
    try {
      v.body.wakeUp();
      v.body.setTranslation({ x, y: this.gy(x, z) + 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(YAW / 2), z: 0, w: Math.cos(YAW / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; v.steerSmoothed = 0;
  }

  private resetAll() {
    for (const c of this.cars) {
      if (!c.v || c.v.destroyed) continue;
      this.placeCar(c.v, c.x, c.z);
      c.v.input.handbrake = false; // free to be nudged
      c.banked = false; c.lost = false; c.settledT = 0;
      c.ring?.setColor(0xffd23f);
    }
    if (this.pushCar && !this.pushCar.destroyed) {
      this.placeCar(this.pushCar, PUSH_X, CZ - 17.5);
      this.pushCar.input.handbrake = false;
    }
  }

  start(payEntry = false) {
    if (this.running || this.disposed) return;
    if (payEntry && !charge(this.game, PAY.petty, 'domino parking entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.ensureCars();
    if (!this.pushCar || this.pushCar.destroyed) { this.game.hud.toast('NO CAR', 'The push car is gone'); return; }
    this.resetAll();
    try {
      if (this.game.player.vehicle && this.game.player.vehicle !== this.pushCar) this.game.player.exit();
      if (this.game.player.vehicle !== this.pushCar) this.game.player.enter(this.pushCar);
    } catch { /* player seats by hand */ }
    this.running = true; this.runT = RUN_LEN; this.pushes = 0; this.pushCd = 0;
    this.bankedCount = 0; this.jobPaid = false; this.scorePaid = false; this.checkAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'domino-parking', text: 'Domino parking - nudge the first car' });
    this.game.hud.toast('DOMINO PARKING', 'Nudge the first car - watch the chain roll into the bays');
    this.setHud('Nudge the first car - 5:00');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.pushCar && !this.pushCar.destroyed) this.pushCar.input.handbrake = true;
    for (const c of this.cars) if (c.v && !c.v.destroyed) c.v.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'fail', id: 'domino-parking' });
    this.setHud('');
  }

  private finish() {
    if (!this.running) return;
    this.running = false;
    if (this.pushCar && !this.pushCar.destroyed) this.pushCar.input.handbrake = true;
    for (const c of this.cars) if (c.v && !c.v.destroyed) c.v.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'pass', id: 'domino-parking' });
    this.game.hud.toast('ALL PARKED', `${this.bankedCount}/6 cars in their bays`);
    this.setHud('');
  }

  busy() { return this.running; }

  // Momentum transfer assist: a moving car that reaches the next car in the
  // chain hands it most of its eastward speed, so one good nudge rolls the line.
  private transferChain() {
    const srcs: Vehicle[] = [];
    if (this.pushCar && !this.pushCar.destroyed) srcs.push(this.pushCar);
    for (const c of this.cars) if (c.v && !c.v.destroyed && !c.banked) srcs.push(c.v);
    for (const s of srcs) {
      let lv; try { lv = s.body.linvel(); } catch { continue; }
      if (lv.x < 1.2) continue; // only eastward pushes roll cars into the bays
      for (const c of this.cars) {
        if (c.banked || c.lost || !c.v || c.v.destroyed || c.v === s) continue;
        const t = c.v.body.translation();
        _f.x = t.x; _f.z = t.z;
        const sv = s.position;
        if ((sv.x - _f.x) ** 2 + (sv.z - _f.z) ** 2 > 30) continue; // within ~5.5 m
        let tv; try { tv = c.v.body.linvel(); } catch { continue; }
        if (tv.x >= lv.x * 0.55) continue;
        try {
          c.v.body.wakeUp();
          c.v.body.setLinvel({ x: lv.x * 0.72, y: tv.y, z: tv.z * 0.4 }, true);
          c.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        } catch { /* body gone */ }
      }
    }
  }

  private countPushes() {
    this.pushCd -= 1 / 60;
    const pc = this.pushCar;
    if (!pc || pc.destroyed || this.game.player.vehicle !== pc || this.pushCd > 0) return;
    let lv; try { lv = pc.body.linvel(); } catch { return; }
    if (Math.hypot(lv.x, lv.z) < 2) return;
    for (const c of this.cars) {
      if (!c.v || c.v.destroyed) continue;
      const t = c.v.body.translation();
      const p = pc.position;
      if ((p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 26) {
        this.pushes++; this.pushCd = 3;
        if (this.pushes >= 2) {
          this.runT = Math.max(0, this.runT - 10);
          this.game.hud.toast('SECOND PUSH', '-10 seconds - one push should do it');
        } else {
          this.game.hud.toast('NUDGE!', 'The chain is rolling - hands off');
        }
        return;
      }
    }
  }

  private checkBays() {
    for (const c of this.cars) {
      if (c.banked || c.lost || !c.v || c.v.destroyed) continue;
      const p = c.v.position;
      const distLot = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
      if (distLot > 55 * 55) {
        c.lost = true; c.ring?.setColor(0xff4444);
        const lost = takeUpTo(this.game, PAY.petty, 'car pushed off the lot');
        this.game.hud.toast('OFF THE LOT', lost > 0 ? `-${lost} dollars - a car left the clearing` : 'A car left the clearing');
        continue;
      }
      const inBay = (p.x - c.bx) ** 2 + (p.z - c.bz) ** 2 < 2.4 * 2.4;
      let sp = 99; try { const lv = c.v.body.linvel(); sp = Math.hypot(lv.x, lv.z); } catch { /* stale */ }
      if (inBay && sp < 0.6) {
        c.settledT += 0.25;
        if (c.settledT >= 0.75) {
          c.banked = true; c.ring?.setColor(0x3cdc5a);
          this.bankedCount++;
          pay(this.game, PAY.petty, 'car parked in its bay');
          this.game.hud.toast(`PARKED ${this.bankedCount}/6`, `+${PAY.petty} dollars`);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: c.bx, y: this.gy(c.bx, c.bz) + 1, z: c.bz } });
          if (this.bankedCount >= 5 && !this.jobPaid) {
            this.jobPaid = true; pay(this.game, PAY.job, 'five cars parked');
            this.game.hud.toast('FIVE PARKED', `+${PAY.job} dollars`);
          }
          if (this.bankedCount >= 6 && !this.scorePaid) {
            this.scorePaid = true;
            if (this.pushes <= 1) { pay(this.game, PAY.score, 'all six from one push'); this.game.hud.toast('ONE PUSH!', `+${PAY.score} dollars - all six from a single nudge`); }
            this.finish();
          }
        }
      } else c.settledT = 0;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (this.running) this.setHud(''); return; }
    if (this.running) {
      this.runT -= d;
      if (this.runT <= 0) { this.game.hud.toast('TIME UP', `${this.bankedCount}/6 cars parked`); this.stop(); }
      else {
        this.countPushes();
        this.checkAcc += d;
        if (this.checkAcc >= 0.25) { this.checkAcc = 0; this.checkBays(); }
        const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
        this.setHud(`Parked ${this.bankedCount}/6  ${mm}:${String(ss).padStart(2, '0')}  ${this.pushes > 1 ? 'extra pushes cost time' : 'one push - watch the chain'}`);
      }
    }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 10 && hour < 19;
    const atGantry = (p.x - PUSH_X) ** 2 + (p.z - (CZ - 17.5)) ** 2 < 49;
    if (!this.running && !this.game.dead) {
      if (!this.pushCar || this.pushCar.destroyed || this.cars.some((c) => !c.v || c.v.destroyed)) this.ensureCars();
      if (open && atGantry) {
        (this.game as any).interact?.offer({
          id: 'domino-parking-entry', x: PUSH_X, y: this.gy(PUSH_X, CZ - 17.5) + 1, z: CZ - 17.5, r: 7, priority: 3, vehicleOk: true,
          label: `Domino Parking - ${PAY.petty} dollars entry, 5 minutes`,
          act: () => this.start(true),
        });
      } else if (!open && atGantry) {
        (this.game as any).interact?.offer({
          id: 'domino-parking-closed', x: PUSH_X, y: this.gy(PUSH_X, CZ - 17.5) + 1, z: CZ - 17.5, r: 7, priority: 3, vehicleOk: true,
          label: 'Domino Parking - open 10:00-19:00',
          act: () => this.game.hud.toast('DOMINO PARKING', 'Open 10:00-19:00 - the cars are lined up'),
        });
      }
      if (open) this.game.frameBlips.push(this.blip);
    } else if (this.running && atGantry && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'domino-parking-stop', x: PUSH_X, y: this.gy(PUSH_X, CZ - 17.5) + 1, z: CZ - 17.5, r: 7, priority: 3, vehicleOk: true,
        label: 'End run', act: () => this.stop(),
      });
    }
  }

  fixedUpdate(_dt: number) {
    if (!this.running) return;
    this.transferChain();
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      open: this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 19,
      banked: this.bankedCount, pushes: this.pushes,
      runT: Math.max(0, this.runT),
      cars: this.cars.filter((c) => c.v && !c.v.destroyed).length,
      pushCar: !!this.pushCar && !this.pushCar.destroyed,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    for (const c of this.cars) if (c.v && !c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    if (this.pushCar && !this.pushCar.destroyed && this.game.player.vehicle !== this.pushCar) { try { this.game.removeVehicle(this.pushCar); } catch { /* gone */ } }
    for (const c of this.cars) c.ring?.remove();
    this.cars.length = 0; this.pushCar = null;
    this.game.gfx.scene.remove(this.group);
    this.cones?.dispose();
    this.hud?.remove();
    delete (this.game as any).dominoParking;
  }
}
