/**
 * S1571/S2390/S2605 - Air Hockey at (-287, 164), 12:00-20:00. First to 3 in 4 min.
 * An off-centre (edge) hit spins the puck: spin curves it around the diving
 * goalie, and a side-wall bank keeps the spin, so angle beats speed. Charge 1.5 s
 * for a double-speed shove; ice patches cut friction. Tied at the buzzer = sudden
 * death: first banked goal wins. Three real vehicles, one cone batch, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = 164;
const X0 = CX - 20, X1 = CX + 20, Z0 = CZ - 9, Z1 = CZ + 9;
const GOAL_HALF = 3.2, WIN_SCORE = 3, RUN_SECONDS = 240, NEAR = 300;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class AirHockey implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private disposed = false; private active = false; private timeLeft = 0;
  private playerScore = 0; private rivalScore = 0; private resetT = 0; private acc1Hz = 0;
  private matches = 0; private wins = 0;
  private geo: THREE.BufferGeometry | null = null; private coneBatch: InstBatch | null = null;
  private puckRing!: InstHandle; private goalW!: InstHandle; private goalE!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private playerCar: Vehicle | null = null; private rivalCar: Vehicle | null = null; private puck: Vehicle | null = null;
  private goalie: CharacterModel | null = null;
  private goalieZ = CZ; private goalieX = X1 - 2.2; private goalieMoving = false;
  private diveT = 0; private diveCd = 0; private diveFrom = CZ; private diveTo = CZ;
  private suddenDeath = false;
  private iceW!: InstHandle; private iceE!: InstHandle; private iceMid!: InstHandle;
  private bounces = 0; private banks = 0;
  private chargeT = 0; private charged = false; private chargedShot = false;
  private chargeRing!: InstHandle;
  private puckSpin = 0; // signed turn rate, rad/s: off-centre hits curve the puck
  private banked = false;
  private chargedHoldT = 0; private chargePower = 1;
  private spinAcc = 0; // spin sampling runs at 10 Hz only
  private hitFlags = [false, false]; // edge-triggered: one spin per contact
  private spinCol = -1; // cached puckRing colour

  constructor(private game: Game) {
    (game as any).airHockey = this;
    this.group.name = 'air-hockey';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.goalie = new CharacterModel(MODELS.man);
    this.goalie.applyLook(randomLook('worker', false, () => 0.37));
    this.goalie.object.position.set(X1 - 2.2, 0, CZ);
    this.goalie.object.rotation.y = -Math.PI / 2;
    this.goalie.whenReady.then(() => this.goalie?.play('idle', 0)).catch(() => {});
    this.group.add(this.goalie.object);
    this.puckRing = inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.chargeRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.4, color: 0xff7722, owner: this.group });
    this.chargeRing.setVisible(false);
    this.goalW = inst.add('disc', { x: X0 + 0.4, y: 0.06, z: CZ, sx: 3.4, sy: 1, sz: 6.4, color: 0x35d6ff, owner: this.group });
    this.goalE = inst.add('disc', { x: X1 - 0.4, y: 0.06, z: CZ, sx: 3.4, sy: 1, sz: 6.4, color: 0xff4444, owner: this.group });
    // Flat ice patches just west of the rival goalie: marked pale, cut friction.
    this.iceMid = inst.add('disc', { x: X1 - 8.2, y: 0.09, z: CZ, sx: 4.6, sy: 1, sz: 4.4, color: 0xbfeaff, owner: this.group });
    this.iceW = inst.add('disc', { x: X1 - 8.2, y: 0.09, z: CZ - 4.1, sx: 4.6, sy: 1, sz: 3.8, color: 0xbfeaff, owner: this.group });
    this.iceE = inst.add('disc', { x: X1 - 8.2, y: 0.09, z: CZ + 4.1, sx: 4.6, sy: 1, sz: 3.8, color: 0xbfeaff, owner: this.group });
    this.coneBatch = inst.batch(prop('coneUnit'), 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xff7722 });
    for (let i = 0; i < 12; i++) {
      const x = X0 + 3 + (i % 6) * 6.8;
      _m.makeTranslation(x, 0.35, i < 6 ? Z0 - 2.2 : Z1 + 2.2);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.set(0xff7722));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'airhockey', name: 'AIR HOCKEY', glyph: 'A', bg: '#2f7fe0',
        rows: () => [
          { t: 'Air Hockey', s: this.active ? `You ${this.playerScore} - ${this.rivalScore} rival - ${Math.ceil(this.timeLeft)}s left` : '12:00-20:00, first to 3, diving goalie, ice patches, sudden death', c: '#ffd23f' },
          { t: this.active ? 'Bank it past the goalie' : 'Start a match', s: this.active ? 'Angle the shove - spin banks off a wall for a 3-point goal' : `${PAY.job} per goal, banked goal ${PAY.job * 3}, ${PAY.gig} to win`, act: () => { if (!this.active) this.start(); } },
          { t: 'Matches', s: `${this.matches} played - ${this.wins} wins`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(X1 - X0, 0.1, Z1 - Z0).toNonIndexed(); slab.translate(CX, 0.05, CZ); parts.push(slab);
    const line = new THREE.BoxGeometry(0.35, 0.06, Z1 - Z0).toNonIndexed(); line.translate(CX, 0.11, CZ); parts.push(line);
    for (const gx of [X0 + 0.4, X1 - 0.4]) {
      const g = new THREE.BoxGeometry(0.35, 0.06, GOAL_HALF * 2).toNonIndexed(); g.translate(gx, 0.11, CZ); parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1b6fd1, roughness: 0.25, metalness: 0.15 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      this.group.add(mesh);
    }
    for (let i = 0; i < 6; i++) { props.add(this.group, 'barrier', { x: X0 + 3.5 + i * 6.6, z: Z0 - 1.1, color: 0x35d6ff }); props.add(this.group, 'barrier', { x: X0 + 3.5 + i * 6.6, z: Z1 + 1.1, rotY: Math.PI, color: 0xff4444 }); }
    props.add(this.group, 'cones', { x: X0 - 3, z: Z0 - 3.5, rotY: Math.PI / 2 }); props.add(this.group, 'cones', { x: X1 + 3, z: Z1 + 3.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: Z1 + 2.6, text: 'GOAL', color: 0xffd23f }); props.add(this.group, 'sign', { x: CX, z: Z0 - 3.4, rotY: Math.PI, text: 'AIR HOCKEY', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: X0 - 3, z: Z0 - 2 }); props.add(this.group, 'floodlight', { x: X1 + 3, z: Z1 + 2 }); props.add(this.group, 'lamp', { x: X1 + 3, z: Z0 - 2 });
    props.add(this.group, 'crates', { x: X0 - 3.5, z: Z1 + 3, rotY: 0.4 }); props.add(this.group, 'bench', { x: X0 - 2.5, z: Z0 - 3, rotY: Math.PI / 2 });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  private isIce(x: number, z: number): boolean { return x > X1 - 10.6 && x < X1 - 5.8 && (Math.abs(z - CZ) < 2.3 || Math.abs(Math.abs(z - CZ) - 4.1) < 2.0); }
  busy(): boolean { return this.active; }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    if (typeof (this.game as any).spawnVehicle !== 'function') return null;
    const v = (this.game as any).spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sedan', new THREE.Vector3(x, 0.9, z), yaw, color) as Vehicle;
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    return v;
  }

  private clearCars() {
    for (const v of [this.playerCar, this.rivalCar, this.puck]) if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.playerCar = null; this.rivalCar = null; this.puck = null;
  }

  private place(v: Vehicle | null, x: number, z: number, yaw: number) {
    if (!v || v.destroyed) return;
    try {
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
  }

  private resetPositions() {
    this.place(this.playerCar, X0 + 6, CZ, Math.PI / 2);
    this.place(this.rivalCar, X1 - 6, CZ, -Math.PI / 2);
    this.place(this.puck, CX, CZ, 0);
    if (this.puck && !this.puck.destroyed) this.puck.input.handbrake = false;
    this.bounces = 0; this.chargeT = 0; this.charged = false; this.chargedShot = false;
    this.puckSpin = 0; this.banked = false; this.chargedHoldT = 0; this.chargePower = 1;
    this.spinAcc = 0; this.hitFlags[0] = false; this.hitFlags[1] = false;
    this.goalieZ = CZ; this.goalieX = X1 - 2.2; this.diveT = 0; this.diveCd = 0.8;
    if (this.goalie) { this.goalie.object.position.set(this.goalieX, 0, CZ); this.goalie.object.rotation.set(0, -Math.PI / 2, 0); }
    this.resetT = 1.2;
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('AIR HOCKEY CLOSED', 'Opens 12:00-20:00'); return; }
    this.clearCars();
    this.playerCar = this.spawn('sports', X0 + 6, CZ, Math.PI / 2, 0x35d6ff);
    this.rivalCar = this.spawn('muscle', X1 - 6, CZ, -Math.PI / 2, 0xff4444);
    this.puck = this.spawn('hatchback-sports', CX, CZ, 0, 0xffd23f);
    if (!this.playerCar || !this.rivalCar || !this.puck) {
      this.game.hud.toast('AIR HOCKEY', 'Cars unavailable right now - try again soon');
      this.clearCars();
      return;
    }
    this.playerScore = 0; this.rivalScore = 0; this.timeLeft = RUN_SECONDS; this.acc1Hz = 0; this.bounces = 0; this.banks = 0; this.chargeT = 0; this.charged = false; this.chargedShot = false; this.suddenDeath = false;
    this.puckSpin = 0; this.banked = false; this.chargedHoldT = 0; this.chargePower = 1;
    this.resetPositions();
    this.active = true; this.matches++;
    this.game.bus.emit('mission', { kind: 'start', id: 'air-hockey', text: 'First to 3 goals - shove the puck car east' });
    this.game.hud.toast('AIR HOCKEY', 'Charge 1.5s, shove angled: bank off a wall for 3. Ice patches slide past the diving goalie');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.setHud('');
  }

  stop() { if (this.active) this.endMatch(false, 'Match called off'); }

  private endMatch(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.suddenDeath = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'air hockey win' });
      this.game.hud.toast('MATCH WON', `${PAY.gig} dollars - first to ${WIN_SCORE}!`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'air-hockey' });
      (this.game as any).wanted?.addHeat?.(-25);
    } else {
      this.game.hud.toast('AIR HOCKEY OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'air-hockey' });
    }
    this.clearCars();
  }

  private onGoal(player: boolean) {
    if (this.suddenDeath && !this.banked) {
      this.game.hud.toast('SUDDEN DEATH!', 'Only a banked goal wins - spin it off a wall first');
      this.resetPositions(); this.goalW.setColor(0x35d6ff); this.goalE.setColor(0xff4444); return;
    }
    if (player) {
      const bankedGoal = this.banked; // side-wall banks keep spin, so a bank is the spin goal
      const points = bankedGoal ? 3 : (this.chargedShot || this.charged) ? 2 : 1;
      this.playerScore += points;
      this.chargeT = 0; this.charged = false; this.chargedShot = false;
      this.puckSpin = 0; this.banked = false; this.chargedHoldT = 0; this.chargePower = 1;
      this.game.bus.emit('cash', { amount: PAY.job * points, reason: bankedGoal ? 'air hockey banked goal' : 'air hockey goal' });
      if (bankedGoal) {
        this.banks++;
        this.game.hud.toast('BANKED GOAL!', `+${PAY.job * 3} dollars - spinning bank off the wall, worth 3 - you ${this.playerScore} - ${this.rivalScore} rival`);
      } else if (points === 2) {
        this.game.hud.toast('CHARGED DOUBLE GOAL!', `+${PAY.job * 2} dollars - worth 2 - you ${this.playerScore} - ${this.rivalScore} rival`);
      } else {
        this.game.hud.toast('GOAL!', `+${PAY.job} dollars - you ${this.playerScore} - ${this.rivalScore} rival`);
      }
      this.goalE.setColor(0xffffff);
    } else {
      this.rivalScore += this.suddenDeath ? WIN_SCORE : 1;
      this.game.hud.toast('RIVAL GOAL', `rival ${this.rivalScore} - ${this.playerScore} you - shove it back east`);
      this.goalW.setColor(0xffffff);
      (this.game as any).wanted?.addHeat?.(10);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.playerScore >= WIN_SCORE) this.endMatch(true, '');
    else if (this.rivalScore >= WIN_SCORE) this.endMatch(false, `Rival takes it ${this.rivalScore}-${this.playerScore}`);
    else { this.resetPositions(); this.goalW.setColor(0x35d6ff); this.goalE.setColor(0xff4444); }
  }

  private driveRival(d: number) {
    const r = this.rivalCar, p = this.puck;
    if (!r || !p || r.destroyed || p.destroyed || this.resetT > 0) {
      if (r && !r.destroyed) { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; }
      return;
    }
    const vp = r.position, pp = p.position;
    let tx = pp.x + 5, tz = pp.z; // stand east of the puck and drive west through it
    const lv = p.body.linvel();
    if (lv.x > 2) { tx = pp.x + 2; tz = pp.z; } // puck flying east: cut it off
    if (vp.x < X0 + 2 || vp.x > X1 - 2 || vp.z < Z0 + 2 || vp.z > Z1 - 2) { tx = CX; tz = CZ; }
    const want = Math.atan2(tx - vp.x, tz - vp.z);
    const diff = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    r.input.steer = THREE.MathUtils.clamp(-diff * 1.8, -1, 1);
    r.input.throttle = Math.abs(diff) > 1.9 ? -0.5 : Math.abs(diff) > 0.6 && Math.abs(r.speed) > 11 ? 0.15 : 0.8;
    r.input.handbrake = false;
    void d;
  }

  // Edge hit: puck offset sideways from the car's forward axis = spin (rad/s);
  // a dead-centre hit gives 0. Sign curves the puck toward the offset side.
  private spinFromHit(car: Vehicle, puck: Vehicle): number {
    const dx = puck.position.x - car.position.x, dz = puck.position.z - car.position.z;
    const lateral = Math.sin(car.yaw) * dz - Math.cos(car.yaw) * dx;
    return THREE.MathUtils.clamp(lateral * 0.95, -1.6, 1.6);
  }
  // One spin per contact (edge-triggered), sampled at 10 Hz by stepSpin.
  private spinHit(car: Vehicle | null, idx: number, ps: number): void {
    if (!car || car.destroyed || !this.puck || this.puck.destroyed) { this.hitFlags[idx] = false; return; }
    const dx = this.puck.position.x - car.position.x, dz = this.puck.position.z - car.position.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 30.25) { this.hitFlags[idx] = false; return; } // 5.5 m: contact over
    if (this.hitFlags[idx] || d2 > 21.16) return; // 4.6 m: not yet touching
    this.hitFlags[idx] = true;
    if (ps < 2.5 && Math.abs(car.speed) < 3.5) return; // a gentle nudge: no spin
    const spin = this.spinFromHit(car, this.puck) * THREE.MathUtils.clamp((ps + Math.abs(car.speed)) / 12, 0.5, 1.1);
    if (Math.abs(spin) < 0.18) return;
    this.puckSpin = spin; this.banked = false;
    if (idx === 0 && !this.chargedShot) this.game.hud.toast('EDGE HIT!', spin > 0 ? 'Spin right - curve it round the goalie' : 'Spin left - curve it round the goalie');
  }
  private stepSpin(dt: number, vx: number, vz: number) {
    this.spinAcc += dt; if (this.spinAcc < 0.1) return; this.spinAcc = 0; // 10 Hz
    const puck = this.puck; if (!puck || puck.destroyed) return;
    const ps = Math.hypot(vx, vz);
    this.spinHit(this.playerCar, 0, ps);
    this.spinHit(this.rivalCar, 1, ps);
    if (!this.isIce(puck.position.x, puck.position.z)) this.puckSpin *= 0.97; // ice keeps spin
  }

  private stepCharge(dt: number) {
    const p = this.puck; if (!p || p.destroyed) return;
    let lv: { x: number; y: number; z: number };
    try { lv = p.body.linvel(); } catch { return; }
    const ps = Math.hypot(lv.x, lv.z);
    const pv = this.game.player.vehicle;
    const src = pv && !pv.destroyed ? pv : this.playerCar;
    if (this.charged) {
      if (ps <= 3) { // still held: stay charged until shoved, but it drains after 4 s
        this.chargedHoldT += dt;
        if (this.chargedHoldT > 4 && this.chargePower > 0.5) {
          this.chargePower = 0.5; this.chargedShot = false;
          this.game.hud.toast('CHARGE DRAINED!', 'Held too long - half power. Shove at an angle for spin instead');
        }
        return;
      }
      const sx = src && !src.destroyed ? src.position.x : 0;
      const sz = src && !src.destroyed ? src.position.z : 0;
      const nearPlayer = !!src && !src.destroyed && (sx - p.position.x) ** 2 + (sz - p.position.z) ** 2 < 30;
      const power = this.chargePower;
      const full = power > 0.75;
      this.charged = false; this.chargeT = 0; this.chargedHoldT = 0; this.chargePower = 1;
      if (!nearPlayer || ps < 0.5) return; // rival shoved it, or no real shove: charge spent
      const k = Math.min(30, ps * (1 + power)) / ps;
      if (src) this.puckSpin = THREE.MathUtils.clamp(this.spinFromHit(src, p) * 1.15, -1.7, 1.7);
      this.banked = false;
      try { p.body.setLinvel({ x: lv.x * k, y: lv.y, z: lv.z * k }, true); } catch { return; }
      this.chargedShot = full;
      this.game.hud.toast(full ? 'CHARGED BLAST!' : 'HALF-CHARGE BLAST!', full ? 'Double speed - angle it for spin, bank for 3' : 'Half power - angle it for spin instead');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 1, CZ) });
      return;
    }
    if (this.chargedShot) return;
    if (ps > 1.2 || !src || src.destroyed || Math.abs(src.speed) > 1.5) { this.chargeT = Math.max(0, this.chargeT - dt * 2); return; }
    const sx = src.position.x, sz = src.position.z;
    if ((sx - p.position.x) ** 2 + (sz - p.position.z) ** 2 > 20.25) { this.chargeT = Math.max(0, this.chargeT - dt * 2); return; }
    this.chargeT += dt;
    if (this.chargeT >= 1.5) {
      this.chargeT = 1.5; this.charged = true; this.chargedHoldT = 0; this.chargePower = 1;
      this.game.hud.toast('PUCK CHARGED!', 'Shove at an angle for spin - bank off a wall for 3; do not hold past 4s');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || !this.puck || this.puck.destroyed) return;
    this.resetT = Math.max(0, this.resetT - dt);
    this.driveRival(dt);
    if (this.resetT > 0) return;
    this.stepCharge(dt);
    const p = this.puck.position; // bounce off walls; a goal mouth lets it through, bounces speed it up x1.12
    const lv = this.puck.body.linvel();
    let vx = lv.x, vz = lv.z;
    this.stepSpin(dt, vx, vz); // 10 Hz edge-hit spin + decay; ice keeps spin
    if (this.isIce(p.x, p.z) && Math.hypot(vx, vz) > 3) { // ice: cut friction, slide on past the goalie
      const sp = Math.hypot(vx, vz), k = Math.min(24, sp * (1 + dt * 0.25)) / sp;
      try { this.puck.body.setLinvel({ x: vx * k, y: lv.y, z: vz * k }, true); } catch { /* busy */ }
      vx *= k; vz *= k;
    }
    // Spin curves the puck at its turn rate; head-on (spin ~0) stays straight.
    if (Math.abs(this.puckSpin) > 0.05 && Math.hypot(vx, vz) > 3) {
      const a = this.puckSpin * dt;
      const cos = Math.cos(a), sin = Math.sin(a);
      const nx = vx * cos - vz * sin, nz = vx * sin + vz * cos;
      vx = nx; vz = nz;
      try { this.puck.body.setLinvel({ x: vx, y: lv.y, z: vz }, true); } catch { /* busy */ }
    }
    const inMouth = Math.abs(p.z - CZ) <= GOAL_HALF;
    let bounced = false, sideWall = false;
    if (p.x < X0 + 0.6 && vx < 0 && !inMouth) { vx = Math.abs(vx); bounced = true; }
    else if (p.x > X1 - 0.6 && vx > 0 && !inMouth) { vx = -Math.abs(vx); bounced = true; }
    if (p.z < Z0 + 0.6 && vz < 0) { vz = Math.abs(vz); bounced = true; sideWall = true; }
    else if (p.z > Z1 - 0.6 && vz > 0) { vz = -Math.abs(vz); bounced = true; sideWall = true; }
    if (bounced) {
      this.bounces++;
      if (sideWall && Math.abs(this.puckSpin) >= 0.2) this.banked = true; // bank keeps the spin: it curves again
      else if (!sideWall) this.puckSpin *= 0.65; // end wall scrubs spin, no bank
      const sp = Math.hypot(vx, vz);
      if (sp > 0.5) { const k = Math.min(22, sp * 1.12) / sp; vx *= k; vz *= k; }
      try { this.puck.body.setLinvel({ x: vx, y: lv.y, z: vz }, true); } catch { /* busy */ }
    }
    // Goalie save: a puck running at the goalie is deflected west. A dive
    // reaches farther, but an ice-sliding puck (no friction) shrinks the reach.
    const onIce = this.isIce(p.x, p.z);
    const reach = this.diveT > 0 ? (onIce ? 1.3 : 1.9) : (onIce ? 0.9 : 1.4);
    if (this.active && vx > 1.5 && p.x > this.goalieX - 2.2 && p.x < this.goalieX + 1.8 && Math.abs(p.z - this.goalieZ) < reach) {
      const wasDive = this.diveT > 0; this.diveT = 0; this.diveCd = 1.4;
      const off = THREE.MathUtils.clamp((p.z - this.goalieZ) * 1.6, -4, 4);
      try { this.puck.body.setLinvel({ x: -Math.abs(vx) * 0.85, y: lv.y, z: vz + off }, true); } catch { /* busy */ }
      this.puckSpin *= 0.4; this.bounces++;
      this.game.hud.toast(wasDive ? 'GOALIE DIVE SAVE!' : 'GOALIE SAVE!', 'Bank it off a wall or ride the ice past him');
    }
    // A fresh shove by the player starts a new shot: bank counting restarts.
    if (this.playerCar && !this.playerCar.destroyed && (this.bounces > 0 || this.banked)) {
      const pc = this.playerCar.position;
      if ((pc.x - p.x) ** 2 + (pc.z - p.z) ** 2 < 12.25) { this.bounces = 0; this.banked = false; }
    }
    this.acc1Hz += dt;
    if (this.acc1Hz < 1) return;
    this.acc1Hz = 0;
    if (p.x > X1 + 0.4 && inMouth) { this.onGoal(true); return; }
    if (p.x < X0 - 0.4 && inMouth) { this.onGoal(false); return; }
    if (p.x < X0 - 1.5 || p.x > X1 + 1.5 || p.z < Z0 - 1.5 || p.z > Z1 + 1.5) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('PUCK OVER THE RINK!', '10 seconds lost - puck reset');
      this.resetPositions();
    }
  }

  private stepGoalie(dt: number) {
    const g = this.goalie; if (!g) return;
    this.diveCd -= dt;
    let target = CZ, speed = 0, diveLean = 0;
    if (this.active && this.puck && !this.puck.destroyed && this.resetT <= 0) {
      const p = this.puck.position, lv = this.puck.body.linvel();
      const threat = p.x > CX && lv.x > 2;
      // Dive: lock the predicted puck line once, then lunge at it. Spin/ice
      // changes the line after launch, so a banked or ice-sliding puck beats it.
      if (this.diveT <= 0 && threat && lv.x > 6 && p.x > CX - 4 && this.diveCd <= 0) {
        const tGoal = Math.max(0.15, (this.goalieX - p.x) / Math.max(3, lv.x));
        this.diveFrom = this.goalieZ;
        this.diveTo = THREE.MathUtils.clamp(p.z + lv.z * tGoal, CZ - 2.8, CZ + 2.8);
        this.diveT = 0.45; this.diveCd = 2.2;
      }
      if (this.diveT > 0) {
        const prog = 1 - Math.max(0, this.diveT - dt) / 0.45;
        this.goalieZ = this.diveFrom + (this.diveTo - this.diveFrom) * prog;
        this.goalieX = X1 - 2.2 + Math.sin(prog * Math.PI) * 1.1; // surge toward the goal mouth
        diveLean = Math.sin(prog * Math.PI) * 0.55;
        speed = 11; this.diveT -= dt;
      } else {
        const predicted = threat ? p.z + lv.z * 0.35 : CZ + (p.z - CZ) * 0.35;
        target = THREE.MathUtils.clamp(predicted, CZ - 2.8, CZ + 2.8);
        this.goalieX += ((X1 - 2.2) - this.goalieX) * Math.min(1, dt * 4);
        speed = threat ? 6.2 : 3.4;
      }
    }
    if (this.diveT <= 0) {
      const dz = target - this.goalieZ, step = speed * dt;
      if (Math.abs(dz) > 0.05) this.goalieZ += Math.abs(dz) <= step ? dz : Math.sign(dz) * step;
    }
    const moving = this.diveT > 0 || Math.abs(target - this.goalieZ) > 0.05 || speed > 0;
    g.object.position.set(this.goalieX, 0, this.goalieZ);
    g.object.rotation.set(diveLean, -Math.PI / 2, diveLean * 0.6);
    if (moving && speed > 0) g.locomote(speed); else if (this.goalieMoving) { this.goalieMoving = false; g.play('idle', 0.15); }
    this.goalieMoving = moving && speed > 0;
    g.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.puckRing.setVisible(false); this.chargeRing.setVisible(false); this.setHud(''); return; }
    this.puckRing.setVisible(this.active);
    this.goalW.setVisible(true); this.goalE.setVisible(true);
    if (this.coneBatch) this.coneBatch.visible = true;
    const p = this.game.player.position;
    if (!this.active) this.chargeRing.setVisible(false);
    if (!this.active) {
      if (this.openHours() && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625) {
        (this.game as any).interact?.offer({
          id: 'air-hockey-start', x: CX, y: 1, z: CZ, r: 25, priority: 3, vehicleOk: true,
          label: `Air Hockey - first to ${WIN_SCORE}, ${PAY.job} per goal, ${PAY.gig} to win`,
          act: () => this.start(),
        });
        this.setHud(`AIR HOCKEY 12:00-20:00 - first to ${WIN_SCORE} - drive a car, shove the yellow puck car east`);
      } else this.setHud('');
      return;
    }
    this.stepGoalie(dt);
    if (this.puck && !this.puck.destroyed) {
      this.puckRing.set(this.puck.position.x, 0.07, this.puck.position.z, 2.4);
      const col = this.banked ? 0xffffff : Math.abs(this.puckSpin) >= 0.3 ? (this.puckSpin > 0 ? 0x35d6ff : 0xff9f2e) : 0xffd23f;
      if (col !== this.spinCol) { this.spinCol = col; this.puckRing.setColor(col); }
      if (this.charged || this.chargeT > 0) {
        this.chargeRing.setVisible(true);
        this.chargeRing.set(this.puck.position.x, 0.08, this.puck.position.z, this.charged ? 3 + Math.sin(this.game.time * 8) * 0.25 : 2.4 + (this.chargeT / 1.5) * 1.2);
        this.chargeRing.setColor(this.charged ? (Math.sin(this.game.time * 8) > 0 ? 0xffffff : 0xffd23f) : 0xff7722);
      } else this.chargeRing.setVisible(false);
      this.blip.x = this.puck.position.x; this.blip.z = this.puck.position.z;
      this.game.frameBlips.push(this.blip);
    } else this.chargeRing.setVisible(false);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      if (this.playerScore !== this.rivalScore) { if (this.playerScore > this.rivalScore) this.endMatch(true, ''); else this.endMatch(false, `Time up - rival ${this.rivalScore}-${this.playerScore}`); return; }
      if (!this.suddenDeath) { this.suddenDeath = true; this.game.hud.toast('SUDDEN DEATH!', 'Tied - first banked goal wins. Bank it off a wall, ride the ice'); }
      this.timeLeft = 120; // sudden-death bout: renews until someone banks one
    }
    const chargeNote = this.charged ? (this.chargePower < 1 ? ' - HALF CHARGE! Shove it' : ' - CHARGED! Shove at an angle for spin (4s drain)') : this.chargedShot ? ' - CHARGED SHOT! Goal worth 2' : this.chargeT > 0 ? ` - charging puck ${this.chargeT.toFixed(1)}/1.5s - hold still` : '';
    const spinNote = Math.abs(this.puckSpin) > 0.2 ? ` - SPIN ${this.puckSpin > 0 ? '+' : ''}${this.puckSpin.toFixed(2)}${this.banked ? ' BANKED! Goal worth 3' : ' - curve into a wall'}` : this.banked ? ' - BANKED! Goal worth 3' : '';
    const state = this.suddenDeath ? 'SUDDEN DEATH - banked goal wins' : this.diveT > 0 ? 'GOALIE DIVING!' : this.puck && !this.puck.destroyed && this.isIce(this.puck.position.x, this.puck.position.z) ? 'ON ICE - sliding!' : `bank a spinning puck for 3${this.bounces > 0 ? ` (${this.bounces} bounce${this.bounces > 1 ? 's' : ''} set)` : ''}`;
    this.setHud(`AIR HOCKEY ${this.playerScore}-${this.rivalScore} - ${Math.ceil(this.timeLeft)}s left - ${state}${chargeNote}${spinNote}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, playerScore: this.playerScore, rivalScore: this.rivalScore, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), matches: this.matches, wins: this.wins, banks: this.banks, bounces: this.bounces, spin: Math.round(this.puckSpin * 100) / 100, banked: this.banked, charge: Math.round(this.chargeT * 100) / 100, charged: this.charged, chargedShot: this.chargedShot, chargePower: this.chargePower, goalieZ: Math.round(this.goalieZ * 10) / 10, diving: this.diveT > 0, suddenDeath: this.suddenDeath, open: this.openHours(), cars: [this.playerCar, this.rivalCar, this.puck].filter(Boolean).length };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.goalie = null;
    this.clearCars();
    this.coneBatch?.dispose(); this.coneBatch = null;
    this.puckRing.remove(); this.chargeRing.remove(); this.goalW.remove(); this.goalE.remove(); this.iceMid.remove(); this.iceW.remove(); this.iceE.remove();
    this.geo?.dispose(); this.geo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).airHockey;
  }
}
