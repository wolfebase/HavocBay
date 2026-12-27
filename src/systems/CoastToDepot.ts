import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Coast to the Depot: the tank drains ONLY on throttle, never while coasting.
// Feather the throttle down a 400 m eastbound route (z = 287, x -144 -> 256)
// and arrive with fuel left. Full throttle burns the tank in seconds; coasting
// is free but bleeds speed, so burst, coast, burst.
const START_X = -144;
const ROAD_Z = 287;
const SZ = ROAD_Z + 12; // 299: sidewalk, 12 m off the road centre
const DEPOT_X = 256; // 400 m east of the start
const ROUTE = 400;
const NEAR = 300;
const OPEN_FROM = 11, OPEN_TO = 19;
const LIMIT = 90; // seconds, penalties add to the clock
const TANK = 60; // fuel units; percent is fuel / TANK
const START_FUEL = TANK;
const _m = new THREE.Matrix4();

export class CoastToDepot implements System {
  static anchor = { x: START_X, z: SZ, r: 140 };
  private group = new THREE.Group();
  private startRing: InstHandle | null = null;
  private depotRing: InstHandle | null = null;
  private depotBeam: InstHandle | null = null;
  private cones: InstBatch | null = null;
  private car: Vehicle | null = null; // parked demo car
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: SZ, color: '#35e0ff', size: 9 };
  private disposed = false;
  private active = false;
  private runCar: Vehicle | null = null;
  private waitingEnter = false;
  private fuel = START_FUEL;
  private elapsed = 0;
  private checkAcc = 0;
  private prevSpeed = 0;
  private lastCrashT = -99;
  private lastDryT = -99;
  private coastStreak = 0;
  private bestPct = -1;

  constructor(private game: Game) {
    (game as any).coastToDepot = this;
    this.group.name = 'coast-to-depot';
    game.gfx.scene.add(this.group);
    try { this.bestPct = Number(localStorage.getItem('havocbay-coast-best') ?? -1); } catch { /* first run */ }
    this.build();
    this.spawnDemoCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9beaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Gantry over the E-W road at the start, COAST neon + crates on the sidewalk.
    props.add(this.group, 'gantry', { x: START_X, z: ROAD_Z, text: 'COAST', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: START_X + 0.5, y: 4.2, z: SZ, rotY: Math.PI, text: 'COAST', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: START_X + 3, z: SZ - 1 });
    props.add(this.group, 'lamp', { x: START_X + 6, z: SZ - 1 });
    props.add(this.group, 'crates', { x: START_X + 5, z: SZ + 2, rotY: 0.3, color: 0xd8a13a });
    props.add(this.group, 'barrels', { x: START_X - 4, z: SZ + 2, rotY: -0.2, color: 0x35e0ff });
    // Depot dressing at the far end.
    props.add(this.group, 'gantry', { x: DEPOT_X + 6, z: ROAD_Z, text: 'DEPOT', color: 0xffd23f });
    props.add(this.group, 'neon', { x: DEPOT_X, y: 4.2, z: SZ, rotY: Math.PI, text: 'DEPOT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: DEPOT_X + 3, z: SZ - 1 });
    // One cone batch along the south kerb (z = 294, 7 m off the E-W road),
    // start to depot - skipping any x within 11 m of a N-S street centre
    // line (multiples of 82), so no cone stands in a cross-street lane.
    const coneXs: number[] = [];
    for (let x = START_X - 4; x <= DEPOT_X; x += 20) {
      let d = 1e9;
      for (let k = -8; k <= 8; k++) d = Math.min(d, Math.abs(x - k * 82));
      if (d >= 11) coneXs.push(x);
    }
    this.cones = inst.batch(prop('coneUnit'), coneXs.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.65, 0.32) });
    for (let i = 0; i < coneXs.length; i++) {
      _m.makeTranslation(coneXs[i], 0, ROAD_Z + 7);
      this.cones.setMatrixAt(i, _m);
    }
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: ROAD_Z, scale: 3, color: 0x35e0ff, owner: this.group });
    this.depotRing = inst.add('ring', { x: DEPOT_X, y: 0.06, z: ROAD_Z, scale: 4, color: 0xffd23f, owner: this.group });
    this.depotBeam = inst.add('beam', { x: DEPOT_X, y: 0, z: ROAD_Z, sx: 2, sy: 9, sz: 2, color: 0xffd23f, owner: this.group, visible: false });
  }

  private spawnDemoCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(START_X + 8, 0.9, ROAD_Z), Math.PI / 2, 0x35e0ff);
      if (!v) throw new Error('no vehicle');
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const v = this.game.player?.vehicle;
    if (v && !v.destroyed) this.begin(v);
    else {
      if (!this.car || this.car.destroyed || !this.game.vehicles.includes(this.car)) this.spawnDemoCar();
      if (!this.car) return;
      this.active = true; this.runCar = this.car; this.waitingEnter = true;
      this.fuel = START_FUEL; this.elapsed = 0; this.coastStreak = 0;
      this.game.hud.toast('COAST TO THE DEPOT', 'Get in the cyan car - tank only burns on throttle');
    }
  }

  private begin(v: Vehicle) {
    this.active = true;
    this.runCar = v;
    this.waitingEnter = false;
    this.fuel = START_FUEL; this.elapsed = 0;
    this.checkAcc = 0; this.prevSpeed = Math.abs(v.speed);
    this.lastCrashT = -99; this.lastDryT = -99; this.coastStreak = 0;
    this.depotBeam?.setVisible(true);
    this.depotRing?.setColor(0x35e0ff);
    this.game.bus.emit('mission', { kind: 'start', id: 'coast-to-depot', text: 'Coast 400 m to the depot - fuel only burns on throttle' });
    this.game.hud.toast('COAST!', 'Lift off the throttle to coast - tank ticks only when you press it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START_X, 1, ROAD_Z) });
  }

  stop() { this.end(false, 'Run ended'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runCar = null;
    this.waitingEnter = false;
    this.depotBeam?.setVisible(false);
    this.depotRing?.setColor(0xffd23f);
    if (won) {
      const pct = Math.round((this.fuel / TANK) * 100);
      const pay = pct < 10 ? PAY.gig * 2 : PAY.gig;
      if (pct > this.bestPct) {
        this.bestPct = pct;
        try { localStorage.setItem('havocbay-coast-best', String(pct)); } catch { /* private mode */ }
      }
      this.game.bus.emit('cash', { amount: pay, reason: 'coast to the depot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'coast-to-depot', text: `Arrived with ${pct}% fuel in ${Math.round(this.elapsed)}s - +${pay} dollars` });
      this.game.hud.toast(pct < 10 ? 'SLIVER LEFT - DOUBLE!' : 'MADE THE DEPOT', `+${pay} dollars - ${pct}% fuel left in ${Math.round(this.elapsed)}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(DEPOT_X, 1, ROAD_Z) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'coast-to-depot', text: why });
      this.game.hud.toast('COAST OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  /** 10 Hz fuel / crash / arrival read - only while a run is live in a car. */
  private stepRun(d: number) {
    const v = this.runCar;
    if (!this.active || !v || v.destroyed) { if (this.active) this.end(false, 'Car lost'); return; }
    if (this.waitingEnter) {
      if (this.game.player.vehicle === v) this.begin(v);
      else this.setHud('COAST TO THE DEPOT - get in the cyan car');
      return;
    }
    if (this.game.player.vehicle !== v) { this.end(false, 'Out of the car'); return; }
    this.elapsed += d;
    if (this.elapsed > LIMIT) { this.end(false, 'Ran out of time - 90s limit'); return; }

    const speed = Math.abs(v.speed);
    const thr = Math.abs(v.input.throttle);
    // Tank drains only on throttle, scaled by throttle and speed. Coasting: zero.
    if (thr > 0.03) {
      this.fuel -= d * 4.2 * thr * (0.5 + Math.min(speed, 25) / 25);
      this.coastStreak = 0;
    } else if (speed > 2) {
      this.coastStreak += d;
    }
    // Running dry: +10 s on the clock, 40 dollars, then a dribble to keep rolling.
    if (this.fuel <= 0 && this.game.time - this.lastDryT > 5) {
      this.lastDryT = this.game.time;
      this.elapsed += 10;
      this.game.bus.emit('cash', { amount: -40, reason: 'ran dry coasting' });
      this.game.hud.toast('TANK DRY', '+10s and 40 dollars - feather it next time');
      this.fuel = 12;
    }
    if (this.fuel < 0) this.fuel = 0;
    // Crash: a sharp speed loss from over 10 m/s costs 10 s.
    if (this.prevSpeed > 10 && this.prevSpeed - speed > 7 && this.game.time - this.lastCrashT > 3) {
      this.lastCrashT = this.game.time;
      this.elapsed += 10;
      this.game.hud.toast('CRASH', '+10s - coast into corners, do not slam the brakes');
    }
    this.prevSpeed = speed;

    const p = v.position;
    const along = p.x - START_X;
    if (along >= ROUTE - 6 && Math.abs(p.z - ROAD_Z) < 11) {
      if (this.fuel > 0) this.end(true, '');
      else this.end(false, 'Arrived dry - the tank only burns on throttle');
      return;
    }
    const pct = Math.round((this.fuel / TANK) * 100);
    const dist = Math.max(0, Math.round(ROUTE - along));
    const state = thr > 0.03 ? (thr > 0.7 ? 'BURNING' : 'FEATHERING') : speed > 2 ? `COASTING ${Math.floor(this.coastStreak)}s - FREE` : 'ROLLING';
    this.setHud(`FUEL ${pct}% - ${dist}m TO DEPOT - ${Math.ceil(LIMIT - this.elapsed)}s - ${state}`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - START_X, dz = cam.z - ROAD_Z;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    const nearSpot = !!p && (p.x - START_X) ** 2 + (p.z - SZ) ** 2 < 144;
    const interact = (this.game as any).interact;
    if (!this.active && interact && !this.game.dead && this.isOpen()) {
      interact.offer({
        id: 'coast-to-depot-start', x: START_X, y: 1, z: SZ, r: 8, priority: 5, vehicleOk: true,
        label: `Coast to the Depot - 400 m, fuel only burns on throttle, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    } else if (!this.active && interact && !this.game.dead && nearSpot) {
      interact.offer({
        id: 'coast-to-depot-closed', x: START_X, y: 1, z: SZ, r: 8, priority: 3, vehicleOk: true,
        label: `Coast to the Depot opens ${OPEN_FROM}:00 - ${OPEN_TO}:00`,
        act: () => {},
      });
    }
    if (this.active) {
      const v = this.runCar;
      if (v && interact && !v.destroyed) {
        const vp = v.position;
        interact.offer({
          id: 'coast-to-depot-stop', x: vp.x, y: 1, z: vp.z, r: 6, priority: 6, vehicleOk: true,
          label: `Give up the coast - fuel ${Math.round((this.fuel / TANK) * 100)}%`,
          act: () => this.stop(),
        });
      }
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { // fuel check 10 Hz only, in a car, while a run is live
        this.checkAcc = 0;
        this.stepRun(0.1);
      }
    } else {
      this.setHud(nearSpot && this.isOpen() ? `COAST - fuel only burns on throttle, ${PAY.gig} dollars` : '');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, fuelPct: Math.round((this.fuel / TANK) * 100), elapsed: Number(this.elapsed.toFixed(1)), limit: LIMIT, waitingEnter: this.waitingEnter, open: this.isOpen(), bestPct: this.bestPct };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car && this.game.vehicles.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.startRing?.remove(); this.depotRing?.remove(); this.depotBeam?.remove();
    this.cones?.dispose();
    this.startRing = null; this.depotRing = null; this.depotBeam = null; this.cones = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).coastToDepot;
  }
}
