/**
 * S1469 - Traffic Warden Job: ticket before the meter dies.
 * Hours 09:00-17:00, on foot, at the east kerb of street x -82 by (-74.25, -123). An offer starts a
 * 3-minute shift over 5 blipped parking bays on the east kerb of street x -82. Each parked car has a meter that drains
 * on a 1 Hz check; a ticket before it hits zero pays PAY.petty * 2, a ticket after the meter
 * expired and refilled pays PAY.petty. Ticket all 5 early and the shift banks PAY.gig.
 * A driver arguing beside a car who catches you close flashes you: -10 s. City
 * vehicles / pedestrians are probed with `?.`; local parked cars and 3 driver peds
 * are the guarantee.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -74.25, CZ = -123;
const HOME_X = -71, HOME_Z = -123;
const NEAR = 300;
const SHIFT = 180;
const OPEN_H = 9, CLOSE_H = 17;
const FLASH_COST = 10;
const CAR_COLORS = [0xd8121f, 0x2a6fd8, 0xe8b93a, 0x3f9e4d, 0x8a5fd0];
const BAY_Z = [-24, -12, 0, 12, 24];

interface Bay { x: number; z: number; v: Vehicle | null; ring: InstHandle; meter: number; max: number; state: 'open' | 'late' | 'done'; early: boolean; driver: number; }
interface DriverSlot { m: CharacterModel; bay: number; state: 'off' | 'argue' | 'leave'; flashed: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(g.toNonIndexed().translate(x, y, z), hex);
}

export class TrafficWardenJob implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private bays: Bay[] = [];
  private drivers: DriverSlot[] = [];
  private meters!: InstBatch;
  private signMat = mats.unique({ color: 0xff8c1a, roughness: 0.5, emissive: 0xff6a00, emissiveIntensity: 0.35 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c1a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private earned = 0;
  private earlyCount = 0;
  private lateCount = 0;
  private flashes = 0;
  private shifts = 0;
  private hzAcc = 0;
  private cityCars = 0;
  private cityPeds = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).trafficWardenJob = this;
    this.group.name = 'traffic-warden-job';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildStreet();
    this.buildSign();
    this.meters = inst.batch('box', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 1, 0.28) });
    this.meters.visible = true;
    for (let i = 0; i < 5; i++) {
      const z = CZ + BAY_Z[i];
      const ring = inst.add('ring', { x: CX, y: 0.06, z, scale: 3.4, color: 0x3cdc5a, owner: this.group, visible: false });
      this.bays.push({ x: CX, z, v: null, ring, meter: 0, max: 0, state: 'open', early: false, driver: -1 });
      this.spawnCar(i);
      this.syncMeter(i, 1);
    }
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: 0xff8c1a, owner: this.group });
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.41 + i * 0.17));
      m.object.visible = false;
      this.group.add(m.object);
      this.drivers.push({ m, bay: -1, state: 'off', flashed: false });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down'); });
  }

  private buildStreet() {
    const parts: THREE.BufferGeometry[] = [];
    for (const dz of BAY_Z) {
      const z = CZ + dz;
      parts.push(part(new THREE.BoxGeometry(0.25, 0.04, 9.5), CX - 1.25, 0.05, z, 0xf5f2e8));
      parts.push(part(new THREE.BoxGeometry(0.25, 0.04, 9.5), CX + 1.25, 0.05, z, 0xf5f2e8));
      parts.push(part(new THREE.BoxGeometry(2.5, 0.04, 0.25), CX, 0.05, z - 4.7, 0xff8c1a));
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 2.6, 6), CX + 2.6, 1.3, z + 3.4, 0x3f4a55));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.12), CX + 2.6, 2.6, z + 3.4, 0xffe9a8));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildSign() {
    const sign = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.1, 0.12), this.signMat);
    sign.castShadow = false;
    sign.position.set(HOME_X, 2.3, HOME_Z);
    sign.rotation.y = -Math.PI / 2;
    this.group.add(sign);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 2.3, 6), mats.std({ color: 0x3f4a55, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(HOME_X, 1.15, HOME_Z);
    pole.castShadow = false;
    this.group.add(pole);
  }

  private spawnCar(i: number) {
    const bay = this.bays[i];
    if (bay?.v && !bay.v.destroyed) return;
    const z = CZ + BAY_Z[i];
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, z), 0, CAR_COLORS[i % CAR_COLORS.length]);
    v.input.handbrake = true;
    if (bay) bay.v = v;
  }

  private syncMeter(i: number, frac: number) {
    const f = Math.max(0, Math.min(1, frac));
    this._m.makeTranslation(CX, 2.25 + (1.25 * f) / 2, CZ + BAY_Z[i]);
    this._m.scale(new THREE.Vector3(1, Math.max(0.05, 1.25 * f), 1));
    this.meters.setMatrixAt(i, this._m);
    this.meters.setColorAt(i, this._c.setHex(f > 0.5 ? 0x3cdc5a : f > 0.25 ? 0xffd23f : 0xff4444));
  }

  private startShift() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) return;
    this.live = true; this.left = SHIFT; this.earned = 0; this.earlyCount = 0; this.lateCount = 0; this.flashes = 0;
    for (let i = 0; i < this.bays.length; i++) {
      const b = this.bays[i];
      this.spawnCar(i);
      if (!b.v || b.v.destroyed) b.v = null;
      b.meter = 45 + i * 10; b.max = b.meter; b.state = 'open'; b.early = false;
      b.ring.setColor(0x3cdc5a); b.ring.setVisible(true);
      this.syncMeter(i, 1);
    }
    for (const d of this.drivers) { d.state = 'off'; d.bay = -1; d.flashed = false; d.m.object.visible = false; }
    for (let d = 0; d < this.drivers.length; d++) this.placeDriver(d, d);
    this.game.bus.emit('mission', { kind: 'start', id: 'traffic-warden', text: 'Traffic Warden: ticket 5 bays before their meters die' });
    this.game.hud.toast('TRAFFIC WARDEN', 'Ticket 5 cars before their meters die - early pays big, late pays half, drivers flash you for -10 s');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private placeDriver(di: number, bayIdx: number) {
    const d = this.drivers[di], b = this.bays[bayIdx];
    if (!d || !b) return;
    d.bay = bayIdx; d.state = 'argue';
    d.m.object.position.set(b.x + 3.2, 0, b.z + 1.2);
    d.m.object.rotation.y = Math.PI;
    d.m.object.visible = true;
    d.m.whenReady.then(() => d.m.play('idle', 0)).catch(() => {});
  }

  private ticket(i: number) {
    if (!this.live) return;
    const b = this.bays[i];
    if (!b || b.state === 'done' || !b.v || b.v.destroyed) return;
    const early = b.state === 'open';
    const pay = early ? PAY.petty * 2 : PAY.petty;
    b.state = 'done'; b.early = early;
    if (early) this.earlyCount++; else this.lateCount++;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'traffic warden ticket' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'traffic-warden', text: `Bay ${i + 1}: ticketed ${early ? 'before' : 'after'} the meter died` });
    this.game.hud.toast('TICKET ISSUED', `Bay ${i + 1} - +${pay} dollars (${early ? 'meter still running' : 'meter expired, half pay'})`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(b.x, 1, b.z) });
    b.ring.setColor(0x3cdc5a); b.ring.setVisible(false);
    this.syncMeter(i, 0);
    const d = this.drivers.find((x) => x.bay === i && x.state === 'argue');
    if (d) { d.state = 'leave'; d.m.play('walk', 0.1); }
    if (this.bays.every((x) => x.state === 'done')) this.endShift(true, 'All 5 bays ticketed');
  }

  private flashDriver(d: DriverSlot) {
    d.flashed = true; d.state = 'leave';
    this.flashes++;
    this.left = Math.max(0, this.left - FLASH_COST);
    try { (this.game as any).wanted?.addHeat?.(10); } catch { /* wanted optional */ }
    this.game.hud.toast('DRIVER FLASHED YOU', `Arguing driver caught you - -${FLASH_COST} seconds, +10 heat`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: d.m.object.position.clone() });
    d.m.play('walk', 0.1);
  }

  private hzTick() {
    const p = this.game.player.position;
    let n = 0;
    if (Array.isArray(this.game.vehicles)) for (const v of this.game.vehicles) {
      const vp = (v as any)?.position; if (!vp) continue;
      if ((vp.x - CX) ** 2 + (vp.z - CZ) ** 2 < 1225) n++;
    }
    this.cityCars = n;
    const peds = (this.game as any).pedestrians?.peds;
    this.cityPeds = Array.isArray(peds) ? peds.length : 0;
    if (!this.live) return;
    for (let i = 0; i < this.bays.length; i++) {
      const b = this.bays[i];
      if (b.state === 'done') continue;
      if (!b.v || b.v.destroyed || this.game.player.vehicle === b.v) {
        if (!b.v || b.v.destroyed) this.spawnCar(i);
        continue;
      }
      if (b.state === 'open') {
        b.meter -= 1;
        if (b.meter <= 0) {
          b.state = 'late'; b.meter = 60; b.max = 60;
          b.ring.setColor(0xff4444);
          this.game.hud.toast('METER DIED', `Bay ${i + 1} meter expired - ticket now for half pay`);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/cancel_001.ogg', { volume: 0.4, position: new THREE.Vector3(b.x, 1, b.z) });
        }
      } else {
        b.meter = Math.max(0, b.meter - 1);
      }
      this.syncMeter(i, b.meter / b.max);
    }
    void p;
  }

  private endShift(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    for (const b of this.bays) b.ring.setVisible(false);
    for (const d of this.drivers) { d.state = 'off'; d.bay = -1; d.m.object.visible = false; }
    if (done) {
      this.shifts++;
      if (this.earlyCount === 5) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'traffic warden: all 5 early' });
        this.game.hud.toast('SHIFT COMPLETE', `All 5 early - +${PAY.gig} dollars gig bonus (kept ${this.earned} on the way)`);
      } else {
        this.game.hud.toast('SHIFT COMPLETE', `${why} - ${this.earlyCount} early, ${this.lateCount} late, kept ${this.earned} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-warden' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-warden' });
      this.game.hud.toast('SHIFT OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
    if (!this.live) {
      if (onFoot && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 49) {
        if (open) {
          (this.game as any).interact?.offer({ id: 'warden-start', x: HOME_X, y: 1, z: HOME_Z, r: 7, priority: 4, hold: 1.5,
            label: `Start a warden shift - 5 bays, all early pays ${PAY.gig} dollars`, act: () => this.startShift() });
        } else {
          (this.game as any).interact?.offer({ id: 'warden-closed', x: HOME_X, y: 1, z: HOME_Z, r: 7, priority: 2,
            label: 'Wardens work 09:00-17:00', act: () => this.game.hud.toast('OFF DUTY', 'Warden shifts run 09:00-17:00') });
        }
      }
      return;
    }
    if (!onFoot) { this.endShift(false, 'A warden stays on foot'); return; }
    this.left -= dt;
    if (this.left <= 0) { this.endShift(false, 'Shift timer ran out'); return; }
    let target: Bay | null = null, best = Infinity;
    for (const b of this.bays) {
      if (b.state === 'done') continue;
      const d = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
      if (d < best) { best = d; target = b; }
      const pulse = 3.4 + Math.sin(this.game.time * 4) * 0.25;
      b.ring.set(CX, 0.06, b.z, pulse);
      if (onFoot && d < 36) {
        const early = b.state === 'open';
        (this.game as any).interact?.offer({ id: `warden-ticket-${this.bays.indexOf(b)}`, x: b.x, y: 1, z: b.z, r: 6, priority: 7,
          label: `Issue ticket - Bay ${this.bays.indexOf(b) + 1} (${early ? `${Math.ceil(b.meter)}s left - +${PAY.petty * 2}` : 'meter died - +'}${early ? '' : PAY.petty} dollars)`, act: () => this.ticket(this.bays.indexOf(b)) });
      }
    }
    if (target) {
      this.blip.x = target.x; this.blip.z = target.z;
      this.game.frameBlips.push(this.blip);
    }
    for (const d of this.drivers) {
      if (d.state === 'off') continue;
      const o = d.m.object;
      if (d.state === 'argue') {
        d.m.update(dt);
        if (!d.flashed && (p.x - o.position.x) ** 2 + (p.z - o.position.z) ** 2 < 12.25) this.flashDriver(d);
      } else if (d.state === 'leave') {
        o.position.x += 3 * dt;
        o.rotation.y = Math.PI / 2;
        d.m.update(dt);
        if (o.position.x > CX + 7) { d.state = 'off'; o.visible = false; }
      }
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    const done = this.bays.filter((b) => b.state === 'done').length;
    this.setHud(`TRAFFIC WARDEN - ${done}/5 ticketed (${this.earlyCount} early)  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars  ·  flashes ${this.flashes}`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, bays: this.bays.length,
      ticketed: this.bays.filter((b) => b.state === 'done').length, early: this.earlyCount, late: this.lateCount,
      left: +Math.max(0, this.left).toFixed(1), earned: this.earned, flashes: this.flashes, shifts: this.shifts,
      cityCars: this.cityCars, cityPeds: this.cityPeds, cars: this.bays.filter((b) => b.v && !b.v.destroyed).length };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const b of this.bays) {
      b.ring.remove();
      if (b.v && !b.v.destroyed && this.game.player.vehicle !== b.v) { try { this.game.removeVehicle(b.v); } catch { /* gone */ } }
      b.v = null;
    }
    this.bays.length = 0;
    for (const d of this.drivers) this.group.remove(d.m.object);
    this.drivers.length = 0;
    this.meters.dispose();
    this.homeRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove();
    delete (this.game as any).trafficWardenJob;
  }
}
