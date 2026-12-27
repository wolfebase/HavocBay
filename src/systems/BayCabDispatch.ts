import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import type { Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';

const CX = -390, CZ = 164; // desk x / road centre z (z = 164 is the road cabs drive on)
const DESK_X = -390, DESK_Z = 175; // sidewalk, 20 m off the road centre x=-410, 11 m off the road
const NEAR = 300;
const OPEN = 10, CLOSE = 22;
const PRICE = 30, BUST_PRICE = 60, BUST_LOCKOUT = 10;
const MAX_CABS = 3, MAX_AGE = 150;

interface Cab {
  vehicle: Vehicle | null;
  driver: Driver | null;
  x: number; z: number; yaw: number; // virtual fallback when no real vehicle
  vx: number;
  age: number;
  diverted: Set<Vehicle>; // cop cars this cab has pulled off the player
  bustT: number;
  chased: boolean;
}

const _v = new THREE.Vector3();
const _goal = new THREE.Vector3();

export class BayCabDispatch implements System {
  static anchor = { x: DESK_X, z: DESK_Z, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DESK_X, z: DESK_Z, color: '#ffd23f', size: 10 };
  private cabs: Cab[] = [];
  private acc = 0;
  private lockout = 0; // seconds after a busted cab
  private totalDiverted = 0; // cumulative across cabs; every 3 pays PAY.gig
  private disposed = false;

  constructor(private game: Game) {
    (game as any).bayCabDispatch = this;
    this.group.name = 'bay-cab-dispatch';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: DESK_X, y: 0.06, z: DESK_Z, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'baycab', name: 'BAY CAB', glyph: 'C', bg: '#f2b705',
        rows: () => [
          { t: 'Bay Cab Dispatch', s: this.open() ? `${this.cabs.length}/${MAX_CABS} cabs out - ${this.totalDiverted}/3 cops diverted` : `Closed - opens ${OPEN}:00`, c: '#ffd23f' },
          { t: 'Dispatch a cab', s: `${PRICE} dollars - bait the cops off you`, act: () => this.dispatch() },
          { t: 'How it works', s: 'A cab drives at the nearest cop. 3 diverted pays a gig fee.' },
        ],
      });
    }
  }

  busy(): boolean { return this.cabs.length > 0; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN && h < CLOSE;
  }

  private build() {
    props.add(this.group, 'desk', { x: DESK_X, z: DESK_Z, rotY: Math.PI, text: 'CAB DISPATCH' });
    props.add(this.group, 'lamp', { x: DESK_X + 3.4, z: DESK_Z + 1.2 });
    props.add(this.group, 'neon', { x: DESK_X - 1, y: 4.2, z: DESK_Z + 0.6, text: 'CAB', color: 0xf2b705 });
    props.add(this.group, 'crates', { x: DESK_X + 5.5, z: DESK_Z + 0.4, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: DESK_X - 5.5, z: DESK_Z - 0.6, rotY: -0.2 });
    // A parked taxi on the pavement by the desk, parallel to the street,
    // so the spot reads as a cab stand even when idle (never in a lane).
    try {
      if ('taxi' in VEHICLE_SPECS) {
        const parked = this.game.spawnVehicle('taxi', new THREE.Vector3(DESK_X + 6, 0.9, DESK_Z), Math.PI / 2);
        parked.input.handbrake = true;
        this.parked = parked;
      }
    } catch { /* no vehicles: the desk still stands */ }
  }
  private parked: Vehicle | null = null;

  private charge(amount: number, reason: string): boolean {
    if (this.game.player.cash < amount) { this.game.hud.toast('NOT ENOUGH CASH', `${amount} dollars needed`); return false; }
    this.game.bus.emit('cash', { amount: -amount, reason });
    return true;
  }

  /** Send one cab at the nearest cop. Callable from the phone tile and the desk offer. */
  dispatch() {
    if (this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CAB STAND CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) { this.game.hud.toast('STEP OUT FIRST', 'Dispatch cabs on foot'); return; }
    if (this.cabs.length >= MAX_CABS) { this.game.hud.toast('ALL CABS OUT', `${MAX_CABS} cabs already rolling`); return; }
    if (this.lockout > 0) { this.game.hud.toast('CAB LOCKED OUT', `${Math.ceil(this.lockout)}s after a busted cab`); return; }
    const cop = this.nearestCop(this.game.player.position.x, this.game.player.position.z, 220);
    if (!cop) { this.game.hud.toast('NO COPS NEARBY', 'Cause some trouble first, then bait them'); return; }
    if (!this.charge(PRICE, 'cab dispatch')) return;

    const spawnX = DESK_X + (Math.random() < 0.5 ? -8 : 8);
    let vehicle: Vehicle | null = null;
    try { if ('taxi' in VEHICLE_SPECS) vehicle = this.game.spawnVehicle('taxi', new THREE.Vector3(spawnX, 0.9, CZ + 2.2), Math.PI / 2); } catch { vehicle = null; }
    const cab: Cab = { vehicle, driver: null, x: spawnX, z: CZ + 2.2, yaw: Math.PI / 2, vx: 14, age: 0, diverted: new Set(), bustT: 0, chased: false };
    if (vehicle) {
      vehicle.driver = 'ai'; vehicle.siren = false; vehicle.input.handbrake = false;
      const d = new Driver(vehicle); d.lane = 2.2; d.cruise = 27; d.aggression = 0.55; d.goal = _goal.set(cop.position.x, 0, cop.position.z).clone();
      cab.driver = d;
    }
    this.cabs.push(cab);
    this.game.hud.toast('CAB DISPATCHED', `Baiting the nearest cop - ${PRICE} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(DESK_X, 1, DESK_Z) });
    this.game.bus.emit('mission', { kind: 'objective', id: 'bay-cab', text: 'Let the cab draw the cops off you' });
  }

  private nearestCop(x: number, z: number, maxDist: number): Vehicle | null {
    const units = (this.game.wanted as any)?.units as { car: Vehicle }[] | undefined;
    if (!units) return null;
    let best: Vehicle | null = null, bd = maxDist * maxDist;
    for (const u of units) {
      if (!u?.car || u.car.destroyed) continue;
      const d = (u.car.position.x - x) ** 2 + (u.car.position.z - z) ** 2;
      if (d < bd) { bd = d; best = u.car; }
    }
    return best;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private endCab(cab: Cab, busted: boolean) {
    if (cab.vehicle && cab.vehicle !== this.parked && !cab.vehicle.destroyed && this.game.player.vehicle !== cab.vehicle) {
      try { this.game.removeVehicle(cab.vehicle); } catch { /* already gone */ }
    }
    const i = this.cabs.indexOf(cab); if (i >= 0) this.cabs.splice(i, 1);
    if (busted) {
      this.lockout = BUST_LOCKOUT;
      this.game.hud.toast('CAB BUSTED', `Double fare: ${BUST_PRICE} dollars - ${BUST_LOCKOUT}s lockout`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: _v.set(cab.x, 1, cab.z) });
    }
  }

  private tick() {
    if (this.lockout > 0) this.lockout -= 1;
    const wanted = this.game.wanted;
    const anyChased = this.cabs.some((c) => c.chased);
    // Heat bleeds faster while a cab is being chased: the cops are looking at the cab.
    if (anyChased && wanted && wanted.level > 0) {
      wanted.heat = Math.max(0, wanted.heat - 6);
      if (wanted.heat <= 0) wanted.clear?.();
    }
    for (const cab of [...this.cabs]) {
      cab.age += 1;
      if (cab.age > MAX_AGE) { this.endCab(cab, false); continue; }
      const pos = cab.vehicle ? cab.vehicle.position : _v.set(cab.x, 0, cab.z);
      cab.x = pos.x; cab.z = pos.z;
      // Steer the cab away from the nearest cop along the road; steer the cop at the cab.
      const cop = this.nearestCop(pos.x, pos.z, 160);
      if (cab.driver && cop) {
        const dir = cop.position.x >= pos.x ? -1 : 1;
        cab.driver.goal = _goal.set(pos.x + dir * 90, 0, CZ + 2.2).clone();
        cab.driver.cruise = 28; cab.driver.update(1, this.game.vehicles);
      }
      if (!cab.vehicle) { // virtual cab: drive along the road away from the cop
        cab.x += (cop && cop.position.x >= cab.x ? -1 : 1) * 26;
      }
      const units = (wanted as any)?.units as { car: Vehicle; driver: Driver }[] | undefined;
      if (units) {
        for (const u of units) {
          if (!u?.car || u.car.destroyed) continue;
          const d2 = (u.car.position.x - pos.x) ** 2 + (u.car.position.z - pos.z) ** 2;
          const toPlayer = (u.car.position.x - this.game.player.position.x) ** 2 + (u.car.position.z - this.game.player.position.z) ** 2;
          if (d2 < 90 * 90 && d2 < toPlayer) {
            cab.chased = true;
            try { u.driver.goal = _goal.set(pos.x, 0, pos.z).clone(); } catch { /* cop driver busy */ }
            if (!cab.diverted.has(u.car)) {
              cab.diverted.add(u.car); this.totalDiverted++;
              this.game.hud.toast('COP DIVERTED', `${this.totalDiverted}/3 - heat is bleeding off`);
              if (this.totalDiverted >= 3) {
                this.totalDiverted = 0;
                this.game.bus.emit('cash', { amount: PAY.gig, reason: 'three cops diverted' });
                this.game.bus.emit('mission', { kind: 'pass', id: 'bay-cab' });
                this.game.hud.toast('THREE COPS DIVERTED', `Gig fee: +${PAY.gig} dollars`);
              }
            }
          }
        }
      }
      // Busted: boxed in next to a cop, or the cab is wrecked.
      const nearCop = cop && (cop.position.x - pos.x) ** 2 + (cop.position.z - pos.z) ** 2 < 81;
      if ((nearCop && Math.abs(cab.vehicle?.speed ?? cab.vx) < 1.5) || (cab.vehicle?.destroyed ?? false) || (cab.vehicle && cab.vehicle.health <= 20)) {
        cab.bustT += 1;
        if (cab.bustT >= 3) { this.endCab(cab, true); continue; }
      } else cab.bustT = Math.max(0, cab.bustT - 1);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    // Offer at the desk, on foot only.
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'bay-cab-desk', x: DESK_X, y: 1, z: DESK_Z, r: 5, priority: 3,
        label: `Dispatch a cab - ${PRICE} dollars`,
        act: () => this.dispatch(),
      });
    }
    const live = this.cabs;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick(); }
    // One blip: the active cab (else the desk).
    const active = live[0];
    if (active) { this.blip.x = active.x; this.blip.z = active.z; this.blip.color = active.chased ? '#ffdd33' : '#ff9933'; }
    else { this.blip.x = DESK_X; this.blip.z = DESK_Z; this.blip.color = this.open() ? '#ffd23f' : '#777777'; }
    this.game.frameBlips.push(this.blip);
    this.setHud(live.length ? `CAB BAIT ${live.length}/${MAX_CABS} - ${this.totalDiverted}/3 cops diverted - ${Math.round(this.game.wanted?.heat ?? 0)} heat` : '');
  }

  debug() {
    return { active: this.cabs.length > 0, visible: this.group.visible, cabs: this.cabs.length, diverted: this.totalDiverted, open: this.open(), lockout: Math.ceil(this.lockout) };
  }

  dispose() {
    this.disposed = true;
    for (const cab of [...this.cabs]) {
      if (cab.vehicle && !cab.vehicle.destroyed && this.game.player.vehicle !== cab.vehicle) {
        try { this.game.removeVehicle(cab.vehicle); } catch { /* already gone */ }
      }
    }
    this.cabs.length = 0;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* already gone */ }
    }
    this.parked = null;
    this.game.gfx.scene.remove(this.group); // PropKit geometries/materials are shared: do not dispose them
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).bayCabDispatch;
  }
}
