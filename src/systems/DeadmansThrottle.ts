/**
 * S1923 - Deadman's Throttle: hold your breath, burn the engine.
 * The fun is a throttle you hold with one tap: holding the prompt revs the
 * engine and builds speed, releasing brakes and cools it, and holding past
 * 12 s smokes the engine - so you pulse like a breath instead of flooring it.
 * Travel 400 m in 3 minutes on pulses pays PAY.gig. Over-rev past 12 s
 * costs 10 s and 20 dollars; a burnout (sliding over 8 m/s) adds 10 heat.
 * Road at x=82 (runs north-south); dressed spot is the west sidewalk 11 m
 * off at x=71, z=102 (20 m north of the old z=82 crossing, clear of the
 * east-side MirrorPark). Hours 12:00-20:00. Show spot: 82,2,102,14,123,2,102.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const ROAD_X = 82;
const SIDE_X = 71; // 11 m west off the road centre
const CZ = 102; // 20 m north of the z=82 crossing, so z is 20 m off it too
const LANE_X = ROAD_X - 7.75; // west kerb bay: the car waits here, clear of the lanes
const GOAL_M = 400;
const RUN_S = 180;
const OVERREV_S = 12;
const NEAR = 300;
const _m = new THREE.Matrix4();

export class DeadmansThrottle implements System {
  static anchor = { x: SIDE_X, z: CZ, r: 140 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private carRing!: InstHandle;
  private cones: ReturnType<typeof inst.batch> | null = null;
  private smokeMat = mats.uniqueBasic({ color: 0x8a8f96, transparent: true, opacity: 0, depthWrite: false });
  private smoke: THREE.Mesh;
  private blip: Blip = { x: SIDE_X, z: CZ, color: '#ff7a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private heat = 0; // 0..1 engine heat; 1 = smoked
  private holdT = 0; // continuous seconds holding the throttle
  private held = false;
  private dist = 0;
  private timeLeft = RUN_S;
  private revAcc = 0;
  private burnCd = 0;
  private overrevWarned = false;
  private onFootT = 0;
  private lastHeatShown = -1;
  private arch: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).deadmansThrottle = this;
    this.group.name = 'deadmans-throttle';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: SIDE_X, y: 0.06, z: CZ, scale: 3, color: 0xff7a3c, owner: this.group });
    this.carRing = inst.add('ring', { x: LANE_X, y: 0.06, z: CZ - 42, scale: 2.6, color: 0xff7a3c, owner: this.group, visible: false });
    // one cone batch, sidewalk only - never across a lane
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xf0621c });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(SIDE_X + 1.4, 0, CZ - 9 + i * 4); // first cone at z=93, 11 m off the z=82 road
      this.cones.setMatrixAt(i, _m);
    }
    this.cones.instanceMatrix.needsUpdate = true;
    this.smoke = new THREE.Mesh(new THREE.SphereGeometry(1.1, 12, 9), this.smokeMat);
    this.smoke.castShadow = false; this.smoke.visible = false;
    this.group.add(this.smoke);
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb38a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down - engine dead'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'deadmans-throttle', name: 'BREATH', glyph: 'B', bg: '#7a3410',
        rows: () => [
          { t: 'Deadmans Throttle', s: this.active ? `${Math.floor(this.dist)} / ${GOAL_M} m - heat ${Math.round(this.heat * 100)}% - ${Math.ceil(this.timeLeft)}s` : this.isOpen() ? `Pulse 400 m - ${PAY.gig} dollars` : 'Closed - opens 12:00', c: '#ff7a3c' },
          { t: 'Start a breath run', s: this.active ? 'Run live' : `400 m in 3 min - ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const arch = props.add(this.group, 'gantrywide', { x: ROAD_X, z: CZ, text: 'DEADMAN', color: 0xff7a3c });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: SIDE_X, z: CZ, rotY: Math.PI / 2, text: 'DEADMAN', color: 0xff7a3c });
    props.add(this.group, 'stall', { x: SIDE_X, z: CZ + 9, rotY: Math.PI / 2, text: 'ENGINE BREATH', color: 0xff7a3c });
    props.add(this.group, 'crates', { x: SIDE_X - 2.5, z: CZ + 5, rotY: 0.3 });
    props.add(this.group, 'tyres', { x: SIDE_X + 1.5, z: CZ - 8, rotY: -0.2, color: 0xff7a3c });
    props.add(this.group, 'lamp', { x: SIDE_X, z: CZ + 14 });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(LANE_X, 0.9, CZ - 42), 0, 0xd8562a);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.spawnCar();
    if (this.game.player.vehicle !== this.car) {
      this.game.hud.toast('DEADMAN READY', this.car ? 'Get in the orange car, then hold the throttle' : 'Get in any car, then hold the throttle');
    }
    this.active = true;
    this.heat = 0; this.holdT = 0; this.held = false;
    this.dist = 0; this.timeLeft = RUN_S;
    this.revAcc = 0; this.burnCd = 0; this.overrevWarned = false; this.onFootT = 0; this.lastHeatShown = -1;
    if (this.arch) this.arch.visible = true;
    this.carRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'deadmans-throttle', text: 'Pulse the throttle - 400 m in 3 minutes' });
    this.game.hud.toast('HOLD YOUR BREATH', 'Hold the prompt to rev. Release to cool. Do not hold past 12 s.');
  }

  stop() { if (this.active) this.endRun(false, 'Run stopped'); }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    this.held = false;
    this.carRing.setVisible(false);
    this.smoke.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'deadmans throttle run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'deadmans-throttle', text: `400 m pulsed - +${PAY.gig} dollars` });
      this.game.hud.toast('BREATH BANKED!', `400 m pulsed - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'deadmans-throttle', text: `${why} - ${Math.floor(this.dist)}/${GOAL_M} m` });
      this.game.hud.toast('ENGINE DEAD', why);
    }
  }

  busy(): boolean { return this.active; }

  /** Throttle override before physics: held = full rev, released = brake + cool. */
  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    this.held = !!this.game.input.down('KeyE');
    if (this.held && this.heat < 1) {
      v.input.throttle = 1;
      v.input.handbrake = false;
      this.holdT += dt;
      this.heat = Math.min(1, this.heat + dt * 0.09);
      if (this.holdT >= OVERREV_S && !this.overrevWarned) {
        this.overrevWarned = true;
        this.holdT = 0;
        this.timeLeft -= 10;
        try { this.game.bus.emit('cash', { amount: -20, reason: 'deadmans over-rev' }); } catch { /* cash optional */ }
        this.game.hud.toast('OVER-REV SMOKED', 'Held past 12 s - 10 s and 20 dollars lost. Pulse!');
        try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.4, position: v.position }); } catch { /* audio optional */ }
      }
      if (this.heat >= 1) {
        v.input.throttle = 0; v.input.handbrake = true;
        this.game.hud.toast('ENGINE SMOKING', 'Release and let it cool');
      }
    } else {
      v.input.throttle = 0;
      v.input.handbrake = true;
      this.holdT = 0;
      this.overrevWarned = false;
      this.heat = Math.max(0, this.heat - dt * (this.heat >= 1 ? 0.12 : 0.2));
    }
  }

  private revCheck() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    if (this.burnCd > 0) this.burnCd -= 0.1;
    if (this.held && Math.abs(v.speed) > 8 && v.slip > 0.5 && this.burnCd <= 0) {
      this.burnCd = 5;
      try { (this.game as any).wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      this.game.hud.toast('BURNOUT', 'Sliding over 8 m/s - +10 heat');
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - 82, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out'); return; }
      const pv = this.game.player.vehicle;
      if (!pv) {
        this.onFootT += d;
        this.setHud(`BREATH ${Math.floor(this.dist)}/${GOAL_M} m - get back in a car - ${Math.ceil(this.timeLeft)}s`);
        if (this.onFootT > 15) { this.endRun(false, 'Out of the car too long'); return; }
      } else {
        this.onFootT = 0;
        this.dist += Math.abs(pv.speed) * d;
        if (this.dist >= GOAL_M) { this.endRun(true, ''); return; }
        // rev check 10 Hz, only in a car
        this.revAcc += d;
        if (this.revAcc >= 0.1) { this.revAcc = 0; this.revCheck(); }
        this.carRing.set(pv.position.x, 0.06, pv.position.z, this.held ? 3.2 : 2.6);
        this.carRing.setColor(this.heat >= 1 ? 0xff3333 : this.heat > 0.6 ? 0xff7a3c : this.held ? 0xffd23f : 0x66ccff);
        const hot = this.heat > 0.35;
        if (hot) {
          this.smoke.visible = true;
          this.smoke.position.set(pv.position.x, pv.position.y + 1.2, pv.position.z);
          this.smoke.scale.setScalar(0.8 + this.heat * 1.6 + Math.sin(this.game.time * 9) * 0.12);
          this.smokeMat.opacity = Math.min(0.65, this.heat * 0.7);
        } else this.smoke.visible = false;
        const hp = Math.round(this.heat * 100);
        if (hp !== this.lastHeatShown) this.lastHeatShown = hp;
        this.setHud(`BREATH ${Math.floor(this.dist)}/${GOAL_M} m - HEAT ${hp}%${this.held ? ' - HOLDING' : ' - COOLING'} - ${Math.ceil(this.timeLeft)}s`);
      }
      this.game.frameBlips.push(this.blip);
      // the throttle prompt: long hold, never fires - KeyE state drives fixedUpdate
      (this.game as any).interact?.offer({
        id: 'deadmans-throttle', x: pv ? pv.position.x : this.game.player.position.x, y: 1, z: pv ? pv.position.z : this.game.player.position.z, r: 9, priority: 6, vehicleOk: true, hold: 3600,
        label: this.heat >= 1 ? 'COOLING - release the throttle' : 'HOLD THROTTLE - pulse, do not floor it',
        act: () => { /* hold only: fixedUpdate reads KeyE */ },
      });
      return;
    }
    this.smoke.visible = false;
    if (this.car && !this.car.destroyed) this.startRing.setColor(this.isOpen() ? 0xff7a3c : 0x666666);
    const p = this.game.player.position;
    const nearStart = (p.x - SIDE_X) ** 2 + (p.z - CZ) ** 2 < 100;
    this.setHud(nearStart && this.isOpen() ? `DEADMAN - ${PAY.gig} dollars for 400 m pulsed` : nearStart ? 'DEADMAN - opens 12:00' : '');
    if (nearStart && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'deadmans-throttle-start', x: SIDE_X, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
        label: this.isOpen() ? `Deadman's Throttle - 400 m pulsed, ${PAY.gig} dollars` : 'Deadmans Throttle - opens 12:00',
        act: () => { if (this.isOpen()) this.start(); else this.game.hud.toast('DEADMAN CLOSED', 'Opens 12:00-20:00'); },
      });
    }
    if (this.isOpen() || this.car) this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, dist: Math.floor(this.dist), goal: GOAL_M, heat: Math.round(this.heat * 100) / 100, held: this.held, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.isOpen(), hasCar: !!this.car && !this.car.destroyed, x: SIDE_X, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.smoke) m.geometry.dispose(); });
    this.smoke.geometry.dispose(); this.smokeMat.dispose();
    this.startRing.remove(); this.carRing.remove();
    this.cones?.dispose(); this.cones = null;
    this.hud?.remove();
    delete (this.game as any).deadmansThrottle;
  }
}
