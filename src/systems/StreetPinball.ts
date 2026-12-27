import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Street Pinball - the whole block on x=-82 is a pinball table.
// The fun is ricocheting a car: hold the plunger to charge 0-100%, release in
// the 40-80% bonus band, bumper pads kick the car sideways, flippers nudge it
// back, and only a gate hit shortly after a bumper pays. Too weak rolls short,
// over 90% kicks sideways and risks a drain. 4 gates, 3 balls, 4 minutes, 12:00-20:00.
const CX = -82, CZ = 82;
const START_X = -70, START_Z = 28; // rest front: 12 m east of street x=-82, on its pavement (free spot, checked with near.mjs)
const LAUNCH_Z = 123, DRAIN_Z = 39, TABLE_HALF = 13;
const RUN_S = 240, GATE_COUNT = 4, MAX_BALLS = 3;
const CHARGE_S = 1.2; // hold time to reach 100% plunger power
const PADS: { x: number; z: number }[] = [
  { x: -87, z: 112 }, { x: -77, z: 112 }, { x: -87, z: 102 }, { x: -77, z: 102 },
  { x: -87, z: 90 }, { x: -77, z: 90 }, { x: -87, z: 78 }, { x: -77, z: 78 },
  { x: -87, z: 66 }, { x: -77, z: 66 }, { x: -87, z: 54 }, { x: -77, z: 54 },
];
const GATES: { x: number; z: number }[] = [
  { x: -85, z: 108 }, { x: -79, z: 96 }, { x: -85, z: 84 }, { x: -79, z: 72 },
];
const FLIPPERS: { x: number; z: number; side: number }[] = [
  { x: -87, z: 46, side: -1 }, { x: -77, z: 46, side: 1 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StreetPinball implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private playGroup = new THREE.Group(); // road table only: hidden until start(), hidden again in stop()
  private padBatch: InstBatch | null = null;
  private coneBatch: InstBatch | null = null;
  private gateHandles: InstHandle[] = [];
  private flipHandles: InstHandle[] = [];
  private plunger: InstHandle | null = null;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private chargeBar: HTMLDivElement | null = null;
  private chargeFill: HTMLDivElement | null = null;
  private lastHud = '';
  private lastChargePct = -1;
  private charging = false;
  private charge = 0;
  private lastBand = -1;
  private lastPower = 0;
  private launches = 0;
  private bonusArmed = false;
  private bonusLaunches = 0;
  private bonusGates = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8a', size: 9 };
  private disposed = false;
  private active = false;
  private gatesHit = 0;
  private balls = MAX_BALLS;
  private timeLeft = RUN_S;
  private gateDone = new Array<boolean>(GATE_COUNT).fill(false);
  private padCool = new Float32Array(PADS.length);
  private flipCool = new Float32Array(FLIPPERS.length);
  private lastBump = -99; // game.time of last bumper kick
  private gateCool = 0;
  private drainAcc = 0;
  private ownCar = false;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).streetPinball = this;
    this.group.name = 'street-pinball';
    this.playGroup.name = 'street-pinball-table';
    this.playGroup.visible = false;
    this.group.add(this.playGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildPlay();
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 1.25, color: 0xff3b8a, owner: this.group }); // 2.5 m rest ring
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.chargeBar = document.createElement('div');
    this.chargeBar.style.cssText = 'width:220px;height:10px;margin:4px auto 0;border:1px solid rgba(255,255,255,.6);border-radius:5px;background:rgba(0,0,0,.45);pointer-events:none;display:none;overflow:hidden';
    this.chargeFill = document.createElement('div');
    this.chargeFill.style.cssText = 'height:100%;width:0%;background:#35e0ff';
    this.chargeBar.appendChild(this.chargeFill);
    this.game.hud.region('bc').appendChild(this.chargeBar);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  // At rest: only a PINBALL sign on the x=-82 pavement (12 m east, free to walk).
  // The table, pads, cones and desk live in the hidden playGroup until start().
  private build() {
    props.add(this.group, 'sign', { x: START_X, z: START_Z, rotY: -Math.PI / 2, text: 'PINBALL', color: 0xff3b8a });
  }

  // Road table: built once into the hidden playGroup, shown only while a game runs.
  private buildPlay() {
    props.add(this.playGroup, 'neon', { x: CX, y: 4.4, z: CZ, text: 'PINBALL', color: 0xff3b8a });
    props.add(this.playGroup, 'desk', { x: CX - 6, z: CZ, rotY: Math.PI, text: 'LAUNCH' }); // road: only during a run
    // Bumper pads: one InstBatch, alternating neon colours.
    this.padBatch = inst.batch('orb', PADS.length, { owner: this.playGroup, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1) });
    for (let i = 0; i < PADS.length; i++) {
      _m.makeTranslation(PADS[i].x, 0.7, PADS[i].z);
      this.padBatch.setMatrixAt(i, _m);
      this.padBatch.setColorAt(i, _c.setHex(i % 2 ? 0x35e0ff : 0xff3b8a));
    }
    // Cones marking the lane edges.
    const cones: { x: number; z: number }[] = [];
    for (let z = 44; z <= 120; z += 6) { cones.push({ x: -93.5, z }, { x: -70.5, z }); }
    this.coneBatch = inst.batch(prop('coneUnit'), cones.length, { owner: this.playGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    for (let i = 0; i < cones.length; i++) {
      _m.makeTranslation(cones[i].x, 0, cones[i].z);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.setHex(0xff5a2a));
    }
    // Gates: hoops on the table; flippers: flat boxes at the drain end.
    for (const g of GATES) {
      this.gateHandles.push(inst.add('hoopThick', { x: g.x, y: 0.06, z: g.z, scale: 3.2, color: 0xffd23f, owner: this.playGroup }));
    }
    for (const f of FLIPPERS) {
      this.flipHandles.push(inst.add('box', { x: f.x, y: 0.35, z: f.z, sx: 3.4, sy: 0.5, sz: 1.1, color: 0x35e0ff, owner: this.playGroup }));
    }
    // Plunger pad behind the launch line; its colour shows the charge band.
    this.plunger = inst.add('box', { x: CX, y: 0.35, z: LAUNCH_Z + 2.5, sx: 4, sy: 0.6, sz: 1.2, color: 0x35e0ff, owner: this.playGroup });
  }

  private kind(prefer: string): string {
    return prefer in VEHICLE_SPECS ? prefer : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
  }

  private spawnCar(x: number, z: number, yaw: number): boolean {
    if (typeof (this.game as any).spawnVehicle !== 'function') return false;
    try {
      const v = this.game.spawnVehicle(this.kind('sports'), new THREE.Vector3(x, 0.9, z), yaw, 0xff3b8a);
      if (!v || v.destroyed) return false;
      this.ownCar = true;
      try { this.game.player.enter(v); this.game.bus.emit('playerEnterVehicle', { vehicle: v }); } catch { /* on foot is fine */ }
      return true;
    } catch { return false; }
  }

  private playerCar() {
    const v = this.game.player.vehicle;
    return v && !v.destroyed ? v : null;
  }

  // 0 = short roll, 1 = bonus band (40-80%), 2 = hot, 3 = overcharge (>90%)
  private chargeBand(power: number): number {
    return power < 0.4 ? 0 : power <= 0.8 ? 1 : power <= 0.9 ? 2 : 3;
  }

  private setChargeVisual(power: number) {
    const band = this.chargeBand(power);
    if (band === this.lastBand && this.chargeFill) return;
    this.lastBand = band;
    const colors = [0x35e0ff, 0xffd23f, 0xff8a2a, 0xff3b3b];
    this.plunger?.setColor(colors[band]);
    if (this.chargeFill) this.chargeFill.style.background = ['#35e0ff', '#ffd23f', '#ff8a2a', '#ff3b3b'][band];
  }

  private updateChargeHud() {
    const pct = Math.round(this.charge * 100);
    if (pct === this.lastChargePct) return;
    this.lastChargePct = pct;
    this.setChargeVisual(this.charge);
    if (this.chargeBar) this.chargeBar.style.display = 'block';
    if (this.chargeFill) this.chargeFill.style.width = `${pct}%`;
    const band = this.chargeBand(this.charge);
    this.setHud(`PLUNGER ${pct}% - ${band === 1 ? 'BONUS BAND' : band === 3 ? 'OVERCHARGE - DRAIN RISK' : band === 2 ? 'HOT' : 'SHORT'}`);
  }

  private endCharge() {
    this.charging = false;
    this.charge = 0;
    this.lastChargePct = -1;
    this.lastBand = -1;
    if (this.chargeBar) this.chargeBar.style.display = 'none';
    this.plunger?.setColor(0x35e0ff);
  }

  // Release the held plunger: fire at the charge reached, or cancel a tap.
  private releaseLaunch() {
    if (!this.charging) return; // Interact hold completion after our own release
    const power = this.charge;
    this.endCharge();
    if (power > 0.03) this.launch(power);
  }

  private resetToLaunch() {
    const v = this.playerCar();
    if (!v) return;
    this.endCharge();
    try {
      v.body.setTranslation({ x: CX, y: 0.9, z: LAUNCH_Z }, true);
      v.body.setRotation({ x: 0, y: Math.cos(Math.PI / 2), z: 0, w: Math.sin(Math.PI / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.wakeUp();
      v.input.handbrake = true;
    } catch { /* body gone */ }
  }

  private launch(power: number) {
    const v = this.playerCar();
    if (!v) { this.game.hud.toast('NO CAR', 'Get in a car, then launch'); return; }
    this.endCharge();
    this.launches++;
    this.lastPower = power;
    const pct = Math.round(power * 100);
    // Power sets reach; over 90% also kicks sideways off the lane centre.
    const impulse = 1400 + power * 6400;
    const side = power > 0.9 ? ((this.launches % 2) * 2 - 1) * ((power - 0.9) / 0.1) * 2600 : 0;
    try {
      v.body.setTranslation({ x: CX, y: 0.9, z: LAUNCH_Z }, true);
      v.body.setRotation({ x: 0, y: Math.cos(Math.PI / 2), z: 0, w: Math.sin(Math.PI / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.applyImpulse({ x: side, y: 120, z: -impulse }, true);
      v.body.wakeUp();
      v.input.handbrake = false;
    } catch { /* body gone */ }
    if (power >= 0.4 && power <= 0.8) {
      this.bonusArmed = true;
      this.bonusLaunches++;
      this.game.hud.toast(`BONUS BAND ${pct}%`, `Next gate pays double - bumper first`);
    } else if (power > 0.9) {
      this.bonusArmed = false;
      this.game.hud.toast(`OVERCHARGED ${pct}%`, 'Sideways kick - drain risk, next launch is clean');
    } else if (power < 0.4) {
      this.bonusArmed = false;
      this.game.hud.toast(`SHORT ${pct}%`, 'Charge more - the car will roll short');
    } else {
      this.bonusArmed = false;
      this.game.hud.toast(`LAUNCHED ${pct}%`, 'Aim for a bumper, then through the gate');
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('PINBALL CLOSED', 'Open 12:00-20:00'); return; }
    if (!this.playerCar() && !this.spawnCar(CX, LAUNCH_Z, Math.PI)) {
      this.game.hud.toast('NO CARS', 'The pinball table needs the car spawner'); return;
    }
    this.gatesHit = 0; this.balls = MAX_BALLS; this.timeLeft = RUN_S;
    this.gateDone.fill(false);
    for (let i = 0; i < this.gateHandles.length; i++) this.gateHandles[i].setColor(0xffd23f);
    this.padCool.fill(0); this.flipCool.fill(0); this.lastBump = -99; this.gateCool = 0;
    this.bonusArmed = false; this.bonusLaunches = 0; this.bonusGates = 0; this.launches = 0;
    if (this.padBatch) for (let i = 0; i < PADS.length; i++) this.padBatch.setColorAt(i, _c.setHex(i % 2 ? 0x35e0ff : 0xff3b8a));
    this.playGroup.visible = true;
    this.active = true;
    this.resetToLaunch();
    this.game.bus.emit('mission', { kind: 'start', id: 'street-pinball', text: 'Street Pinball - 4 bumper gates' });
    this.game.hud.toast('STREET PINBALL', `Hold the plunger, release in 40-80% - 4 gates pay ${PAY.gig} dollars`);
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.playGroup.visible = false; // clear the road: pads, gates, flippers, plunger, cones, desk, neon
    this.endCharge();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'street-pinball', text: ok ? 'Street Pinball complete' : 'Street Pinball over' });
    if (this.ownCar) {
      const v = this.playerCar();
      if (v) { try { if (this.game.player.vehicle === v) this.game.player.exit(); this.game.removeVehicle(v); } catch { /* gone */ } }
      this.ownCar = false;
    }
    this.setHud('');
  }

  private finish() {
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'street pinball gig' });
    this.game.hud.toast('GIG BANKED!', `All 4 gates - +${PAY.gig} dollars`);
    this.stop(true);
  }

  private scoreGate(i: number) {
    this.gatesHit++;
    this.gateDone[i] = true;
    this.gateHandles[i]?.setColor(0x3cdc5a);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'pinball gate' });
    const bonus = this.bonusArmed;
    this.bonusArmed = false;
    if (bonus) {
      this.bonusGates++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pinball bonus band gate' });
      this.game.hud.toast(`BONUS GATE ${this.gatesHit}/4`, `Bonus-band launch paid double - +${PAY.job * 2} dollars`);
    } else {
      this.game.hud.toast(`GATE ${this.gatesHit}/4`, `Bumper ricochet paid - +${PAY.job} dollars`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_002.ogg', { volume: 0.5, position: this.playerCar()?.position });
    if (this.gatesHit >= GATE_COUNT) this.finish();
  }

  private drain() {
    this.balls--;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(this.balls > 0 ? 'DRAIN!' : 'OUT OF BALLS', this.balls > 0 ? `-10 seconds, ${this.balls} ball${this.balls > 1 ? 's' : ''} left` : 'The table swallows the last ball');
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: this.playerCar()?.position });
    if (this.balls <= 0) { this.stop(false); return; }
    this.bonusArmed = false;
    this.resetToLaunch();
    this.game.hud.toast('CHARGE AGAIN', 'Hold the plunger, release in 40-80%');
  }

  private flip(i: number) {
    const v = this.playerCar();
    if (!this.active || !v || this.flipCool[i] > 0) return;
    this.flipCool[i] = 0.6;
    const f = FLIPPERS[i];
    try {
      v.body.applyImpulse({ x: -f.side * 3200, y: 150, z: 5200 }, true);
      v.body.wakeUp();
    } catch { /* body gone */ }
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/thud_002.ogg', { volume: 0.6, position: v.position });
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
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; this.playGroup.visible = false; return; }
    this.group.visible = true;
    this.playGroup.visible = this.active;
    if (this.disposed) return;
    const p = this.game.player.position;
    const nearPlayer = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 49;

    if (!this.active) {
      this.setHud(nearPlayer && this.openHours() ? `STREET PINBALL - 4 bumper gates, finish pays ${PAY.gig} dollars` : '');
      if (this.openHours() && !this.game.dead && nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'street-pinball-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 4, vehicleOk: true,
          label: `Start Street Pinball - 4 gates, finish pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    const v = this.playerCar();
    if (!v) { this.setHud(''); return; }
    // Plunger charge: hold E (or hold the phone prompt) at the launch line,
    // release to fire. Polled directly so early release keeps its power.
    const atLaunch = v.position.z > LAUNCH_Z - 6 && Math.abs(v.position.x - CX) < 8 && Math.abs(v.speed ?? 0) < 2;
    if (atLaunch && !this.charging && this.game.input.down('KeyE')) {
      this.charging = true; this.charge = 0; this.lastChargePct = -1; this.lastBand = -1;
    }
    if (this.charging) {
      if (!atLaunch || !this.game.input.down('KeyE')) this.releaseLaunch();
      else {
        this.charge = Math.min(1, this.charge + dt / CHARGE_S);
        if (this.charge >= 1) this.releaseLaunch();
        else this.updateChargeHud();
      }
    }
    this.blip.x = v.position.x; this.blip.z = v.position.z;
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.gateCool > 0) this.gateCool -= dt;
    for (let i = 0; i < this.padCool.length; i++) if (this.padCool[i] > 0) this.padCool[i] -= dt;
    for (let i = 0; i < this.flipCool.length; i++) if (this.flipCool[i] > 0) this.flipCool[i] -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.gatesHit}/4 gates`); this.stop(false); return; }

    // Bumper pads: kick sideways away from the pad, mark the ricochet window.
    for (let i = 0; i < PADS.length; i++) {
      if (this.padCool[i] > 0) continue;
      const ddx = v.position.x - PADS[i].x, ddz = v.position.z - PADS[i].z;
      if (ddx * ddx + ddz * ddz > 5.8) continue;
      const len = Math.hypot(ddx, ddz) || 1;
      this.padCool[i] = 0.7;
      this.lastBump = this.game.time;
      try { v.body.applyImpulse({ x: (ddx / len) * 4200, y: 120, z: (ddz / len) * 4200 }, true); v.body.wakeUp(); } catch { /* body gone */ }
      this.padBatch?.setColorAt(i, _c.setHex(0xffffff));
      (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.45, position: v.position });
    }
    // Gates pay only off a bumper (within 3 s) and only once each.
    if (this.gateCool <= 0 && this.game.time - this.lastBump < 3) {
      for (let i = 0; i < GATES.length; i++) {
        if (this.gateDone[i]) continue;
        const ddx = v.position.x - GATES[i].x, ddz = v.position.z - GATES[i].z;
        if (ddx * ddx + ddz * ddz > 9.6) continue;
        this.gateCool = 0.8;
        this.scoreGate(i);
        break;
      }
      if (!this.active) return;
    }
    // Flippers: hold offers at each pad (vehicleOk, so thumbs work while driving).
    for (let i = 0; i < FLIPPERS.length; i++) {
      const f = FLIPPERS[i];
      if ((v.position.x - f.x) ** 2 + (v.position.z - f.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: `street-pinball-flip-${i}`, x: f.x, y: 1, z: f.z, r: 5, priority: 6, vehicleOk: true, hold: 0.4,
          label: `Hold flipper ${i === 0 ? 'left' : 'right'} - nudge the ball back`,
          act: () => this.flip(i),
        });
      }
    }
    // Plunger offer when the car stalls back at the south end: hold to charge
    // (the phone prompt holds virtual KeyE), release in 40-80% for the bonus.
    // The hold duration is the time to 100%, so the ring tracks the charge.
    if (atLaunch) {
      (this.game as any).interact?.offer({
        id: 'street-pinball-launch', x: CX, y: 1, z: LAUNCH_Z, r: 6, priority: 5, vehicleOk: true, hold: CHARGE_S,
        label: 'Hold plunger - release in 40-80% for bonus', act: () => this.releaseLaunch(),
      });
    }
    // Drain check at 1 Hz: past the north end or off either side of the table.
    this.drainAcc += dt;
    if (this.drainAcc >= 1) {
      this.drainAcc = 0;
      if (v.position.z < DRAIN_Z || Math.abs(v.position.x - CX) > TABLE_HALF) this.drain();
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`PINBALL - gates ${this.gatesHit}/4 - balls ${this.balls} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, gates: this.gatesHit,
      balls: this.balls, timeLeft: Math.round(this.timeLeft), wins: this.wins, open: this.openHours(),
      charging: this.charging, charge: Math.round(this.charge * 100), lastPower: Math.round(this.lastPower * 100),
      launches: this.launches, bonusLaunches: this.bonusLaunches, bonusGates: this.bonusGates, bonusArmed: this.bonusArmed,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.endCharge();
    this.stop(false);
    this.playGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.padBatch?.dispose();
    this.coneBatch?.dispose();
    for (const h of this.gateHandles) h.remove();
    for (const h of this.flipHandles) h.remove();
    this.plunger?.remove();
    this.ring.remove();
    this.hud?.remove();
    this.chargeBar?.remove();
    delete (this.game as any).streetPinball;
  }
}
