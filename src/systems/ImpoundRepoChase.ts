/**
 * S1000 - Impound Repo Chase: your car, their tow truck.
 * Daytime (08:00-20:00) at the impound pad (-287, -41). Hop in a vehicle
 * and take the dispatch: a rival tow truck hooks your car and speeds off
 * on a 4-minute, 4-stop run. Race to each blipped stop and hold 1.5 s to
 * unhook - each unhook pays PAY.petty (+25% while wanted). Finish all
 * four for PAY.big and -50 heat. The tow truck gains 1 m/s per stop
 * completed, and if it reaches a stop first it waits only 10 s before
 * shipping the car out. Reuses TowDriver / TowTheftRecovery when they
 * are streamed in (queried with ?.), otherwise spawns its own truck.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const LOT = { x: -287, z: -41 };
const OPEN_HOUR = 8;
const CLOSE_HOUR = 20;
const DURATION = 240;
const STOPS = 4;
const HOLD = 1.5;
const REACH = 9;
const DWELL = 10;
const BASE_SPEED = 11;
const NEAR = 340;
const TOW_KIND = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck';
const ROAD_LINES = [-410, -328, -246, -164, -82, 0, 82, 164, 246, 328, 410];
const CAR_KINDS = ['sedan', 'hatchback', 'suv', 'coupe'].filter((k) => k in VEHICLE_SPECS);
const _tmp = new THREE.Vector3();

export class ImpoundRepoChase implements System {
  static anchor = { x: LOT.x, z: LOT.z, r: 90 };

  private group = new THREE.Group();
  private active = false;
  private stops: { x: number; z: number }[] = [];
  private stopIndex = 0;
  private deadline = 0;
  private tow: Vehicle | null = null;
  private car: Vehicle | null = null;
  private arrived = false;
  private dwell = 0;
  private rehook = 0;
  private completions = 0;
  private earned = 0;
  private ring!: InstHandle;
  private truckRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).impoundRepoChase = this;
    this.group.name = 'impound-repo-chase';
    this.buildLot();
    this.ring = inst.add('ring', { x: LOT.x, y: 0.06, z: LOT.z, scale: 4, color: 0xff3344, owner: this.group, visible: false });
    this.truckRing = inst.add('ring', { x: LOT.x, y: 0.06, z: LOT.z, scale: 3.5, color: 0xff8a1e, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.fail('YOU WENT DOWN', 'The tow truck shipped your car out'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'impound-repo', name: 'REPO CHASE', glyph: 'R', bg: '#8e2a2a',
          rows: () => [
            { t: 'Impound pad', s: this.open() ? (this.active ? `Stop ${this.stopIndex + 1}/${STOPS} - ${Math.max(0, Math.ceil(this.deadline - this.game.time))}s left` : 'Open 08:00-20:00 - take the dispatch in a vehicle') : 'Closed 08:00-20:00', c: '#ffd23f' },
            { t: 'Payout', s: `${STOPS} unhooks = ${PAY.big} dollars, clears half a star`, c: '#3cdc5a' },
          ],
        });
      }
    } catch { /* phone not ready */ }
  }

  debug() {
    let towDriver: unknown = null; let recovery: unknown = null;
    try { towDriver = this.game.feature<any>('TowDriver')?.debug?.() ?? null; } catch { /* streamed out */ }
    try { recovery = this.game.feature<any>('TowTheftRecovery')?.debug?.() ?? null; } catch { /* streamed out */ }
    return {
      active: this.active, visible: this.visible,
      stop: this.active ? this.stopIndex + 1 : 0, of: STOPS,
      completions: this.completions, earned: this.earned,
      towSpeed: this.active ? BASE_SPEED + this.stopIndex : 0,
      towDriver: towDriver ? (towDriver as any).active === true : null,
      recovery: recovery ? (recovery as any).active === true : null,
    };
  }

  busy(): boolean { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private buildLot() {
    const k = new DressKit(256);
    k.box(LOT.x, 0.18, LOT.z, 26, 0.12, 16, 0x6f747b);
    k.box(LOT.x, 0.2, LOT.z - 3.5, 22, 0.06, 3.6, 0xffc93a, 0, 0.15);
    k.box(LOT.x, 0.2, LOT.z + 3.5, 22, 0.06, 3.6, 0xffc93a, 0, 0.15);
    k.box(LOT.x, 3.2, LOT.z - 6.5, 19, 0.18, 10, 0x7a2a2a, 0, 1);
    k.box(LOT.x - 10.5, 0.2, LOT.z - 4, 1.6, 1.5, 0.3, 0x123d54, 0, 0.4);
    k.box(LOT.x + 10.5, 0.2, LOT.z - 4, 0.4, 1.0, 0.4, 0x2c3440);
    k.box(LOT.x + 10.5, 0.2, LOT.z - 4, 0.5, 0.5, 0.5, 0xffa726);
    for (let i = 0; i < 5; i++) k.prism(LOT.x - 10 + i * 5, 0.2, LOT.z + 7.8, 0.3, 0.85, 0xff6a1f, 8);
    for (const ox of [-8.5, 8.5]) for (const oz of [-4.5, 4.5]) k.prism(LOT.x + ox, 0.2, LOT.z + oz, 0.09, 3.2, 0x2c333a, 6);
    k.flush(this.group, 'impound-repo-pad', sharedDressMaterial(), 450, false);
    const cable = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.08, 0.08), mats.std({ color: 0xffc93a, roughness: 0.4, metalness: 0.6 }));
    cable.position.set(LOT.x, 0.35, LOT.z + 1.5);
    cable.rotation.y = 0.5;
    cable.castShadow = false;
    this.group.add(cable);
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      if (!v) return null;
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private pickStops(): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    let px = LOT.x, pz = LOT.z;
    for (let s = 0; s < STOPS; s++) {
      for (let tries = 0; tries < 40; tries++) {
        const horiz = Math.random() < 0.5;
        const line = ROAD_LINES[Math.floor(Math.random() * ROAD_LINES.length)];
        const along = -460 + Math.random() * 920;
        const lane = (Math.random() < 0.5 ? 1 : -1) * 2.2;
        const x = horiz ? along : line + lane;
        const z = horiz ? line + lane : along;
        if (Math.hypot(x - px, z - pz) >= 105 && Math.hypot(x - px, z - pz) <= 185) { out.push({ x, z }); px = x; pz = z; break; }
      }
      if (out.length === s) { out.push({ x: px + 140, z: pz - 40 }); px = out[s].x; pz = out[s].z; }
    }
    return out;
  }

  private start() {
    if (this.active || !this.open()) return;
    if (!this.game.player.vehicle) { this.game.bus.emit('toast', { big: 'NEED A VEHICLE', small: 'Drive up to the pad in a car first' }); return; }
    // Prefer a tow truck already on the pad from TowDriver, else spawn our own.
    let tow: Vehicle | null = null;
    try {
      const drv = this.game.feature<any>('TowDriver');
      const cand = drv?.towTruck ?? drv?.towVehicle;
      if (cand && !cand.destroyed && this.game.vehicles.includes(cand) && this.game.player.vehicle !== cand) tow = cand;
    } catch { /* streamed out */ }
    if (!tow) tow = this.spawn(TOW_KIND, LOT.x + 9, LOT.z + 5, Math.PI / 2, 0xff8a1e);
    const kind = CAR_KINDS.length ? CAR_KINDS[Math.floor(Math.random() * CAR_KINDS.length)] : 'sedan';
    const car = this.spawn(kind, LOT.x + 9, LOT.z - 2, Math.PI / 2, 0xd8121f);
    if (!tow || !car) { this.cleanupCars(); return; }
    this.tow = tow; this.car = car;
    this.stops = this.pickStops();
    this.stopIndex = 0; this.earned = 0; this.arrived = false; this.dwell = 0; this.rehook = 0;
    this.deadline = this.game.time + DURATION;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'impound-repo-chase', text: 'Unhook your car at 4 stops - follow the red blip' });
    this.game.bus.emit('toast', { big: 'REPO CHASE', small: `${DURATION}s - 4 unhooks, tow truck gains 1 m/s each stop` });
  }

  private unhook() {
    if (!this.active) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: wanted ? 'repo unhook (wanted bonus)' : 'repo unhook' });
    this.game.bus.emit('toast', { big: `UNHOOKED ${this.stopIndex + 1}/${STOPS}`, small: `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - tow truck speeds up 1 m/s` });
    this.stopIndex++;
    this.arrived = false; this.dwell = 0; this.rehook = 1.2;
    if (this.car) { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; }
    if (this.stopIndex >= STOPS) this.finish();
  }

  private finish() {
    const bonus = PAY.big;
    this.earned += bonus;
    this.game.bus.emit('cash', { amount: bonus, reason: 'repo chase complete' });
    this.game.wanted.addHeat(-50);
    this.completions++;
    this.active = false;
    this.cleanupCars();
    this.game.bus.emit('mission', { kind: 'pass', id: 'impound-repo-chase' });
    this.game.bus.emit('toast', { big: 'CAR SAVED', small: `+${bonus} dollars big payout, half a star cleared - banked ${this.earned} total` });
  }

  private fail(big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.cleanupCars();
    this.game.bus.emit('mission', { kind: 'fail', id: 'impound-repo-chase' });
    this.game.bus.emit('toast', { big, small });
  }

  private cleanupCars() {
    for (const v of [this.tow, this.car]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.tow = null; this.car = null;
    this.ring?.setVisible(false);
    this.truckRing?.setVisible(false);
  }

  private steerTo(v: Vehicle, tx: number, tz: number, stopDist: number, targetSpeed: number): boolean {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < stopDist) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; return true; }
    let ang = 0;
    try {
      const f = v.forward(_tmp); f.y = 0;
      ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    } catch { ang = Math.atan2(dx, dz) - v.yaw; }
    v.input.handbrake = false;
    const speed = Math.abs(v.speed ?? 0);
    v.input.throttle = Math.abs(ang) > 2 ? -0.4 : speed > targetSpeed + 2 ? -0.35 : speed > targetSpeed ? 0 : 0.7;
    v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    return false;
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const p = this.game.player.position;
    const nearLot = Math.hypot(p.x - LOT.x, p.z - LOT.z) < NEAR;
    this.visible = nearLot || this.active;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    if (!this.active) {
      const d = Math.hypot(p.x - LOT.x, p.z - LOT.z);
      if (d < 14) {
        if (this.open() && this.game.player.vehicle) {
          this.offer({
            id: 'impound-repo-start', x: LOT.x, y: 1.2, z: LOT.z, r: 14, priority: 4, vehicleOk: true,
            label: `Repo chase - 4 unhooks in ${DURATION}s, finish pays ${PAY.big} dollars`,
            act: () => this.start(),
          });
          this.setHud(`REPO CHASE OPEN - ${STOPS} UNHOOKS = ${PAY.big} DOLLARS`);
        } else if (this.open()) {
          this.setHud('REPO CHASE - GET IN A VEHICLE FIRST');
        } else {
          this.setHud('REPO CHASE CLOSED - OPENS 08:00');
        }
      } else this.setHud('');
      return;
    }

    if (this.game.time > this.deadline) { this.fail('TOO SLOW', 'The tow truck shipped your car out'); return; }
    const stop = this.stops[this.stopIndex];
    if (!stop || !this.alive(this.tow) || !this.alive(this.car)) { this.fail('TOW TRUCK LOST', 'The chase broke down'); return; }

    const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
    const speed = BASE_SPEED + this.stopIndex;
    const v = this.game.player.vehicle;
    const ref = v && !v.destroyed ? v.position : p;
    const distStop = Math.hypot(ref.x - stop.x, ref.z - stop.z);
    const distTow = Math.hypot(this.tow.position.x - stop.x, this.tow.position.z - stop.z);

    // Blip + rings for the current stop only.
    this.game.frameBlips.push({ x: stop.x, z: stop.z, color: this.arrived ? '#ff8a1e' : '#ff3344', size: 11 });
    this.ring.set(stop.x, 0.06, stop.z, 4 + Math.sin(this.game.time * 3) * 0.4);
    this.ring.setColor(this.arrived ? 0xff8a1e : 0xff3344);
    this.ring.setVisible(true);
    this.truckRing.set(this.tow.position.x, 0.06, this.tow.position.z, 3.5);
    this.truckRing.setColor(0xff8a1e);
    this.truckRing.setVisible(true);

    if (this.rehook > 0) {
      this.rehook -= dt;
      this.tow.input.throttle = 0; this.tow.input.steer = 0; this.tow.input.handbrake = true;
    } else if (!this.arrived) {
      const done = this.steerTo(this.tow, stop.x, stop.z, 5, speed);
      if (done) { this.arrived = true; this.dwell = DWELL; }
    } else {
      // Tow truck is parked at the stop: 10 s grace, then it ships the car.
      this.tow.input.throttle = 0; this.tow.input.steer = 0; this.tow.input.handbrake = true;
      this.dwell -= dt;
      if (this.dwell <= 0) { this.fail('TOW TRUCK LEFT', 'You were not there in time - the car is shipped out'); return; }
    }

    // Your car trails 7 m behind the tow truck (re-hooked between stops).
    if (this.rehook <= 0 && !this.arrived) {
      const back = this.tow.forward(_tmp).multiplyScalar(-7); back.y = 0;
      this.steerTo(this.car, this.tow.position.x + back.x, this.tow.position.z + back.z, 4.5, speed);
    }

    if (distStop < REACH && v && !v.destroyed) {
      this.offer({
        id: 'impound-repo-unhook', x: stop.x, y: 1.2, z: stop.z, r: REACH, priority: 5, hold: HOLD, vehicleOk: true,
        label: `Unhook the car - hold ${HOLD} s (+${this.game.wanted.level > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars)`,
        act: () => this.unhook(),
      });
    }
    this.setHud(`REPO ${this.stopIndex + 1}/${STOPS} - STOP ${Math.round(distStop)}m - TOW ${Math.round(distTow)}m (${speed} m/s) - ${left}s${this.arrived ? ` - TOW LEAVES IN ${Math.max(0, Math.ceil(this.dwell))}s` : ''}${this.game.wanted.level > 0 ? ' - WANTED +25%' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.cleanupCars();
    this.ring?.remove();
    this.truckRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).impoundRepoChase;
  }
}
