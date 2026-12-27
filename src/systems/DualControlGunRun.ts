/**
 * S1216 - Dual Control Gun Run: the driver drives, you do the talking.
 * Night pad at (-188,-142) (road home stays on the old street (-164,-82)), 18:00-24:00.
 * An interact offer puts the player in the passenger seat of a stolen car;
 * a driver ped steers it (Driver.goal, like Wanted) through 4 blipped
 * checkpoints in order. At each checkpoint the player holds 1.5 s to drop
 * a blipped target (PAY.petty, double if under 40 s from arming). A gate
 * blocker parks on some checkpoints: the driver will not take it until
 * the player holds to clear it. A missed target costs 10 s. All 4 in
 * 4 minutes pays PAY.big. One car, one driver ped, one target batch, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { props } from '../render/PropKit';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const HX = -180, HZ = -130; // south of the night garage
const HOME_X = -164, HOME_Z = -82;
const RUN_SECONDS = 240;
const CP_WINDOW = 45;
const NEAR = 340;
const STORE_KEY = 'havocbay-dual-control-gun-run';

interface Cp { x: number; z: number; tx: number; tz: number; blocked: boolean; cleared: boolean; armed: boolean; armT: number; done: boolean }

export class DualControlGunRun implements System {
  static anchor = { x: HX, z: HZ, r: 110 };
  private group = new THREE.Group();
  private hoops!: InstBatch;
  private targets!: InstBatch;
  private beam!: InstHandle;
  private padRing!: InstHandle;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ff8a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private cps: Cp[] = [];
  private idx = 0;
  private timeLeft = 0;
  private dropped = 0;
  private doubles = 0;
  private missed = 0;
  private car: Vehicle | null = null;
  private driver: Driver | null = null;
  private blocker: Vehicle | null = null;
  private outT = 0;
  private runs = 0;
  private ped: CharacterModel | null = null;
  private pedPos = new THREE.Vector3();
  private pedQuat = new THREE.Quaternion();
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).dualControlGunRun = this;
    this.group.name = 'dual-control-gun-run';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildPad();
    this.hoops = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4), color: 0x6a7078 });
    this.targets = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1), color: 0xff5040 });
    this.hoops.visible = false; this.targets.visible = false;
    this.beam = inst.add('beam', { x: HX, y: 0, z: HZ, sx: 1.6, sy: 16, sz: 1.6, color: 0xff8a3c, owner: this.group, visible: false });
    this.padRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 4, color: 0xff8a3c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-run'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dualcontrol', name: 'DUAL CONTROL', glyph: 'D', bg: '#8a3a1a',
        rows: () => [
          { t: 'Dual Control Gun Run', s: this.active ? `Checkpoint ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `18:00-24:00, 4 checkpoints, finish pays ${PAY.big} dollars` },
          { t: 'Take the passenger seat', s: this.active ? 'Run live' : `Each target ${PAY.petty} dollars, under 40s pays double`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, checkpoint: this.active ? this.idx + 1 : 0,
      dropped: this.dropped, doubles: this.doubles, missed: this.missed,
      blocked: this.active && this.cps[this.idx]?.blocked && !this.cps[this.idx]?.cleared,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), runs: this.runs,
      car: !!this.car, x: HX, z: HZ,
    };
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); this.runs = Math.max(0, Number(s.runs) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ runs: this.runs })); } catch { /* private mode */ }
  }
  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 24; }

  private buildPad() {
    // Idle: one sign and one crate only. The run's hoops / targets / beam are run-only.
    props.add(this.group, 'sign', { x: HX, z: HZ, rotY: Math.PI, text: 'DUAL\nCONTROL', color: 0xff8a3c });
    props.add(this.group, 'crates', { x: HX + 2.6, z: HZ + 1.8, rotY: 0.3, color: 0x8a6a40 });
  }

  private makeCps() {
    // Road-intersection loop around the anchor (PITCH 82), targets offset off each corner.
    const raw: { x: number; z: number; dx: number; dz: number }[] = [
      { x: HOME_X, z: HOME_Z - 82, dx: 14, dz: 14 },
      { x: HOME_X + 82, z: HOME_Z - 82, dx: -14, dz: 14 },
      { x: HOME_X + 82, z: HOME_Z, dx: -14, dz: -14 },
      { x: HOME_X, z: HOME_Z + 82, dx: 14, dz: -14 },
    ];
    this.cps = raw.map((r, i) => ({
      x: r.x, z: r.z, tx: r.x + r.dx, tz: r.z + r.dz,
      blocked: i === 1 || Math.random() < 0.3, cleared: false, armed: false, armT: 0, done: false,
    }));
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || !this.open()) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - HX, p.z - HZ) > 11) {
      this.game.hud.toast('DUAL CONTROL', 'Step up to the night pad first'); return;
    }
    try {
      this.car = this.game.spawnVehicle('sports', this.tmpV.set(HOME_X, this.ground(HOME_X, HOME_Z) + 0.9, HOME_Z), 0, 0xb03020);
    } catch { this.game.hud.toast('DUAL CONTROL', 'No car for the run tonight'); return; }
    if (!this.car) return;
    this.car.input.handbrake = false;
    this.driver = new Driver(this.car);
    this.driver.cruise = 18; this.driver.aggression = 0.35; this.driver.obeySignals = false; this.driver.lane = 2.2;
    this.car.driver = 'ai';
    try {
      this.game.player.enter(this.car);
      this.busEmitEnter();
    } catch { /* already seated */ }
    this.car.driver = 'ai';
    if (!this.ped) {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('gang', false, () => 0.3 + this.runs * 0.05));
      this.ped.whenReady.then(() => this.ped?.play('drive', 0)).catch(() => {});
      this.ped.object.visible = false;
      this.game.gfx.scene.add(this.ped.object);
    }
    this.makeCps();
    this.active = true; this.idx = 0; this.timeLeft = RUN_SECONDS;
    this.dropped = 0; this.doubles = 0; this.missed = 0; this.outT = 0; this.blocker = null;
    this.hoops.visible = true; this.targets.visible = true;
    this.refreshMarkers();
    this.armCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'dual-control-gun-run', text: 'Dual Control: drop 4 targets, your driver weaves the checkpoints' });
    this.game.hud.toast('DUAL CONTROL', `Ride shotgun - 4 targets in 4 minutes, finish pays ${PAY.big} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private busEmitEnter() {
    if (!this.car) return;
    try { this.game.bus.emit('playerEnterVehicle', { vehicle: this.car }); } catch { /* bus optional */ }
  }

  private armCurrent() {
    if (this.idx >= this.cps.length) { this.finishRun(); return; }
    const cp = this.cps[this.idx];
    cp.armed = false;
    this.driver!.goal = this.tmpV.set(cp.x, this.ground(cp.x, cp.z), cp.z).clone();
    this.blip.x = cp.x; this.blip.z = cp.z; this.blip.color = cp.blocked ? '#ff5050' : '#ff8a3c';
    this.beam.setTRS(cp.x, this.ground(cp.x, cp.z), cp.z, 1.8, 16, 1.8);
    this.beam.setColor(cp.blocked ? 0xff5050 : 0xff8a3c);
    this.beam.setVisible(true);
    this.refreshMarkers();
  }

  private spawnBlocker() {
    if (this.blocker && !this.blocker.destroyed) return;
    const cp = this.cps[this.idx];
    try {
      this.blocker = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(cp.x + 4, this.ground(cp.x, cp.z) + 1.1, cp.z + 3), Math.PI / 2, 0x223344);
      this.blocker.input.handbrake = true;
    } catch { this.blocker = null; cp.blocked = false; }
  }

  private clearBlocker() {
    if (this.blocker && !this.blocker.destroyed && this.game.player.vehicle !== this.blocker) {
      try { this.game.removeVehicle(this.blocker); } catch { /* already gone */ }
    }
    this.blocker = null;
  }

  private refreshMarkers() {
    for (let i = 0; i < this.cps.length; i++) {
      const cp = this.cps[i];
      this.tmpM.makeTranslation(cp.x, this.ground(cp.x, cp.z) + 1.6, cp.z);
      this.hoops.setMatrixAt(i, this.tmpM);
      const hex = cp.done ? 0x3cdc5a : i === this.idx ? (cp.blocked && !cp.cleared ? 0xff5050 : cp.armed ? 0xffd23f : 0xff8a3c) : 0x6a7078;
      this.hoops.setColorAt(i, this.tmpC.setHex(hex));
      this.tmpM.makeTranslation(cp.tx, this.ground(cp.tx, cp.tz) + 1.2, cp.tz);
      this.targets.setMatrixAt(i, this.tmpM);
      this.targets.setColorAt(i, this.tmpC.setHex(cp.done ? 0x3cdc5a : i === this.idx && cp.armed ? 0xff4040 : 0x8a4a3a));
    }
    this.hoops.instanceMatrix.needsUpdate = true; this.hoops.instanceColor!.needsUpdate = true;
    this.targets.instanceMatrix.needsUpdate = true; this.targets.instanceColor!.needsUpdate = true;
  }

  private dropTarget() {
    const cp = this.cps[this.idx];
    if (!this.active || !cp?.armed) return;
    const quick = this.game.time - cp.armT < 40;
    const pay = quick ? PAY.petty * 2 : PAY.petty;
    if (quick) this.doubles++;
    this.dropped++;
    cp.done = true; cp.armed = false;
    this.game.bus.emit('cash', { amount: pay, reason: `dual control: target ${this.idx + 1}` });
    this.game.bus.emit('crime', { kind: 'dual-control-shot', heat: 30, position: this.car?.position.clone() ?? this.game.player.position.clone() });
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    this.game.hud.toast(`TARGET DOWN ${this.dropped}/4`, `Target ${this.idx + 1} - +${pay} dollars${quick ? ' (under 40s, double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    this.armCurrent();
  }

  private missTarget() {
    const cp = this.cps[this.idx];
    this.missed++; this.timeLeft = Math.max(0, this.timeLeft - 10);
    if (cp) { cp.done = true; cp.armed = false; }
    this.game.hud.toast('TARGET MISSED', `Checkpoint ${this.idx + 1} - missed, -10s`);
    this.idx++;
    this.armCurrent();
  }

  private clearGate() {
    const cp = this.cps[this.idx];
    if (!this.active || !cp?.blocked || cp.cleared) return;
    cp.cleared = true;
    this.clearBlocker();
    if (this.driver) this.driver.hold = false;
    this.game.hud.toast('GATE CLEAR', `Checkpoint ${this.idx + 1} - the driver is weaving on`);
    this.armCurrent();
  }

  private finishRun() {
    if (!this.active) return;
    this.active = false;
    this.cleanupCar();
    this.hoops.visible = false; this.targets.visible = false; this.beam.setVisible(false); this.setHud('');
    if (this.dropped >= this.cps.length) {
      this.runs++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'dual control gun run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dual-control-gun-run', text: `All 4 targets - +${PAY.big} dollars` });
      this.game.hud.toast('RUN BANKED!', `4 targets, ${this.doubles} doubles - +${PAY.big} dollars`);
      try {
        const skills: any = (this.game as any).skills;
        if (skills && typeof skills.award === 'function') skills.award('driving', 5);
      } catch { /* skills optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dual-control-gun-run', text: `${this.dropped} of 4 targets` });
      this.game.hud.toast('RUN OVER', `${this.dropped} of 4 targets, ${this.missed} missed - no bonus`);
    }
  }

  private endRun(passed: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.cleanupCar();
    this.hoops.visible = false; this.targets.visible = false; this.beam.setVisible(false); this.setHud('');
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'dual-control-gun-run', text: why });
    this.game.hud.toast('RUN OVER', why);
  }

  private cleanupCar() {
    this.clearBlocker();
    if (this.driver) { this.driver.goal = null; this.driver.hold = true; this.driver = null; }
    if (this.car && !this.car.destroyed) {
      if (this.game.player.vehicle === this.car) {
        try { this.game.player.exit(); } catch { /* already out */ }
      }
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.ped) this.ped.object.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || !this.driver || !this.car || this.car.destroyed) return;
    const cp = this.cps[this.idx];
    if (!cp) return;
    const dist = Math.hypot(this.car.position.x - cp.x, this.car.position.z - cp.z);
    // The driver will not take a blocked gate: hold short of it until the player clears it.
    // Once a target is armed the driver holds the car so the player can fire from the seat.
    if (cp.blocked && !cp.cleared && dist < 20) this.driver.hold = true;
    else if (cp.armed) this.driver.hold = true;
    else this.driver.hold = false;
    this.driver.update(dt, this.game.vehicles);
    this.driver.snapIfLost?.();
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - HX, cam.z - HZ) > NEAR && !this.active) { this.group.visible = false; this.padRing.setVisible(false); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (!this.active) {
      this.padRing.set(HX, this.ground(HX, HZ) + 0.06, HZ, 4 * (1 + Math.sin(this.game.time * 4) * 0.06));
      this.padRing.setVisible(true);
      this.blip.x = HX; this.blip.z = HZ; this.blip.color = this.open() ? '#ff8a3c' : '#8a8f96';
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && this.open() && Math.hypot(p.x - HX, p.z - HZ) < 11) {
        (this.game as any).interact?.offer({
          id: 'dual-control-start', x: HX, y: 1, z: HZ, r: 11, priority: 4, vehicleOk: true,
          label: `Take the passenger seat - 4 targets, finish pays ${PAY.big} dollars${this.runs ? ` (${this.runs} banked)` : ''}`,
          act: () => this.startRun(),
        });
      } else if (!this.open() && Math.hypot(p.x - HX, p.z - HZ) < 11) {
        this.setHud('DUAL CONTROL OPENS 18:00-24:00');
      } else this.setHud('');
      return;
    }
    const car = this.car;
    if (!car || car.destroyed || !this.driver) { this.endRun(false, 'The getaway car was wrecked'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, `Out of time - ${this.dropped} of 4 targets`); return; }
    if (this.game.player.vehicle !== car) {
      this.outT += dt;
      if (this.outT > 5) { this.endRun(false, 'You bailed out of the passenger seat'); return; }
    } else this.outT = 0;
    const cp = this.cps[this.idx];
    if (!cp) { this.finishRun(); return; }
    const dist = Math.hypot(car.position.x - cp.x, car.position.z - cp.z);
    // Blocked gate: blocker appears once the driver is close, driver holds.
    if (cp.blocked && !cp.cleared) {
      if (dist < 34) this.spawnBlocker();
      if (dist < 22 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'dual-control-gate', x: cp.x, y: 1.2, z: cp.z, r: 22, priority: 7, hold: 1.5, vehicleOk: true,
          label: `Clear the blocked gate ${this.idx + 1}/4 - hold to work, your driver is waiting`,
          act: () => this.clearGate(),
        });
      }
    }
    // Arrival arms the target shot.
    if (!cp.armed && !cp.done && !cp.blocked && dist < 11) {
      cp.armed = true; cp.armT = this.game.time;
      this.blip.x = cp.tx; this.blip.z = cp.tz; this.blip.color = '#ff4040';
      this.refreshMarkers();
    }
    if (cp.armed && !this.game.dead) {
      const left = Math.max(0, CP_WINDOW - (this.game.time - cp.armT));
      (this.game as any).interact?.offer({
        id: 'dual-control-fire', x: cp.x, y: 1.2, z: cp.z, r: 16, priority: 8, hold: 1.5, vehicleOk: true,
        label: `Drop target ${this.idx + 1}/4 - hold to fire, +${this.game.time - cp.armT < 40 ? PAY.petty * 2 : PAY.petty} dollars, ${Math.ceil(left)}s`,
        act: () => this.dropTarget(),
      });
      if (left <= 0) this.missTarget();
    }
    this.game.frameBlips.push(this.blip);
    this.beam.setTRS(cp.armed ? cp.tx : cp.x, this.ground(cp.x, cp.z), cp.armed ? cp.tz : cp.z, 1.8 + Math.sin(this.game.time * 5) * 0.3, 16, 1.8 + Math.sin(this.game.time * 5) * 0.3);
    this.refreshMarkers();
    // Driver ped sits on the far side (-X local) of the car, facing forward.
    if (this.ped) {
      const f = car.spec.fit;
      this.tmpV.set(-Math.min(0.42, car.spec.hx * 0.38), -f.rideH + 0.03 + 0.2, 0.1 + 0.32 + Math.min(0.3, Math.max(0, (car.spec.hz - 1.9)) * 0.3)).applyQuaternion(car.quaternion);
      this.pedPos.copy(car.position).add(this.tmpV);
      this.pedQuat.copy(car.quaternion);
      this.ped.object.position.copy(this.pedPos);
      this.ped.object.quaternion.copy(this.pedQuat);
      this.ped.object.visible = true;
      if (cam.distanceTo(car.position) < 120) this.ped.update(dt);
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(cp.blocked && !cp.cleared
      ? `BLOCKED GATE ${this.idx + 1}/4 - CLEAR IT - ${this.dropped}/4 dropped - ${mins}:${String(secs).padStart(2, '0')} left`
      : cp.armed
        ? `TARGET ${this.idx + 1}/4 - HOLD TO FIRE - ${this.dropped}/4 dropped - ${mins}:${String(secs).padStart(2, '0')} left`
        : `CHECKPOINT ${this.idx + 1}/4 - ${Math.round(dist)}m - ${this.dropped}/4 dropped - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car) {
      if (this.game.player.vehicle === this.car) { try { this.game.player.exit(); } catch { /* out */ } }
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.clearBlocker();
    if (this.ped) { this.game.gfx.scene.remove(this.ped.object); this.ped = null; }
    try { this.hoops.dispose(); this.targets.dispose(); this.beam.remove(); this.padRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).dualControlGunRun;
  }
}
