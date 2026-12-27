import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';

const CX = 41, CZ = -164;
const PARK_Z = CZ + 7.7; // kerb bay: 7.7 m off the z = -164 street, parallel (yaw PI/2)
const STOPS = [41, 123, 205, 287];
const DOOR_Z = -152;
const DWELL_S = 35, DRIVE_S = 20, SHIFT_S = 240;
const NEAR = 300, PED_NEAR = 160;
const _q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
const _v = new THREE.Vector3();

interface Ped { m: CharacterModel; x: number; z: number; state: 'hidden' | 'queue' | 'flee'; role: 'honest' | 'dodger' | 'robber'; seed: number }
interface RingSet { ring: InstHandle }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

const DODGER_LOOK: Look = { skin: 0xd6b394, hair: null, hairColor: 0x15110f, top: 0xc22a2a, bottom: 0x1b1f27, shoes: 0x15151a, sleeves: 'long', legs: 'long', jacket: 0xc22a2a, hat: 'beanie', hatColor: 0xc22a2a };

export class NightBusConductor implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private busGroup = new THREE.Group();
  private disposed = false;
  private vehicle: Vehicle | null = null;
  private localBus: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private peds: Ped[] = [];
  private robber: Ped | null = null;
  private rings: InstHandle[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private stopIdx = 0;
  private phase: 'dwell' | 'drive' = 'dwell';
  private phaseT = DWELL_S;
  private shiftT = 0;
  private collected = 0;
  private collectedThisStop = false;
  private dodgerStop = 1;
  private dodgerCaught = false;
  private dodgerMissed = false;
  private dodgerInQueue = false;
  private robberStop = 2;
  private robberDone = false;
  private stolen = 0;
  private warned = false;
  private tickAcc = 0;
  private lastShownStop = -1;
  private busX = CX;
  private pedPresent = false;
  private shifts = 0;

  constructor(private game: Game) {
    (game as any).nightBusConductor = this;
    this.group.name = 'night-bus-conductor';
    this.busGroup.name = 'night-bus';
    this.group.add(this.busGroup);
    this.pedPresent = !!(game as any).pedestrians?.peds;
    this.game.gfx.scene.add(this.group);
    this.buildStops();
    this.buildBus();
    this.buildPeople();
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'night-bus', name: 'NIGHT BUS', glyph: 'B', bg: '#1a5a7a',
      rows: () => [
        { t: 'Night bus depot', s: this.active ? `Shift live - stop ${this.stopIdx + 1}/4` : this.openHours() ? `Service 19:00-02:00 - finish ${PAY.gig} dollars` : 'Closed - opens 19:00' },
        { t: 'Start a shift', s: this.active ? 'Bus is rolling' : '4 stops, watch for the red-beanie dodger', act: () => this.start() },
      ],
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }

  private buildStops() {
    const parts: THREE.BufferGeometry[] = [];
    for (const x of STOPS) {
      const pole = new THREE.BoxGeometry(0.18, 3.2, 0.18).toNonIndexed(); pole.translate(x - 4.5, 1.6, DOOR_Z - 0.5); parts.push(tint(pole, 0x5a6470));
      const board = new THREE.BoxGeometry(2.6, 0.9, 0.12).toNonIndexed(); board.translate(x - 4.5, 2.9, DOOR_Z - 0.5); parts.push(tint(board, 0xffd23f));
      const box = new THREE.BoxGeometry(0.9, 0.7, 0.7).toNonIndexed(); box.translate(x + 3.5, 0.35, DOOR_Z); parts.push(tint(box, 0xc9a34a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 })); mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true; this.group.add(mesh); }
    for (const x of STOPS) this.rings.push(inst.add('ring', { x, y: 0.06, z: DOOR_Z, scale: 2.2, color: 0xffd23f, owner: this.group }));
  }

  private buildBus() {
    if ('bus' in VEHICLE_SPECS) {
      try {
        this.vehicle = this.game.spawnVehicle('bus', new THREE.Vector3(CX, 0.9, PARK_Z), Math.PI / 2);
        this.vehicle.input.handbrake = true;
        this.busX = CX;
        return;
      } catch { this.vehicle = null; }
    }
    const parts: THREE.BufferGeometry[] = [];
    const add = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => { const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex)); };
    add(0, 1.5, 0, 12, 2.6, 2.6, 0x1a7a8a);
    add(0, 2.9, 0, 12, 0.5, 2.6, 0xe8e2d0);
    add(0, 2.1, 0, 12.1, 0.9, 2.65, 0x18222e);
    add(5.6, 1.5, 1.32, 1.4, 1.6, 0.08, 0x18222e);
    add(-5.2, 0.6, 0, 1.6, 1.2, 2.7, 0x101010);
    add(4.4, 0.6, 0, 1.6, 1.2, 2.7, 0x101010);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.localBus = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    this.localBus.castShadow = false; this.localBus.userData.noBatch = true;
    this.localBus.position.set(CX, 0, PARK_Z);
    this.busGroup.add(this.localBus);
  }

  private makePed(female: boolean, role: Ped['role']): Ped {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    if (role === 'dodger') m.applyLook({ ...DODGER_LOOK });
    else if (role === 'robber') m.applyLook(randomLook('gang', female, () => 0.3 + Math.random() * 0.4));
    else m.applyLook(randomLook(female ? 'business' : 'worker', female, () => 0.15 + Math.random() * 0.7));
    m.object.visible = false;
    this.group.add(m.object);
    return { m, x: 0, z: 0, state: 'hidden', role, seed: Math.random() * 10 };
  }

  private buildPeople() {
    for (let i = 0; i < 6; i++) this.peds.push(this.makePed(i % 2 === 1, 'honest'));
    this.robber = this.makePed(false, 'robber');
    this.peds[0].m.applyLook(DODGER_LOOK);
    this.peds[0].role = 'dodger';
    this.setAmbient();
  }

  private setAmbient() {
    for (const p of this.peds) { p.state = 'hidden'; p.m.object.visible = false; }
    if (this.robber) { this.robber.state = 'hidden'; this.robber.m.object.visible = false; }
    this.placeQueue(0, [this.peds[1], this.peds[2]]);
  }

  private placeQueue(stop: number, list: Ped[]) {
    const x = STOPS[stop];
    list.forEach((p, i) => {
      if (!p) return;
      p.state = 'queue'; p.x = x - 2.5 + i * 1.7; p.z = DOOR_Z;
      p.m.object.visible = true;
      p.m.object.position.set(p.x, 0, p.z);
      p.m.object.rotation.y = Math.PI;
      p.m.whenReady.then(() => { if (!this.disposed && p.state === 'queue') p.m.play('idle', 0); }).catch(() => {});
    });
  }

  private moveBus(x: number, z: number = CZ) {
    this.busX = x;
    if (this.vehicle && !this.vehicle.destroyed) {
      this.vehicle.body.setTranslation({ x, y: 0.9, z }, true);
      this.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.vehicle.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.vehicle.body.setRotation(_q, true);
    } else if (this.localBus) this.localBus.position.set(x, 0, z);
  }

  start() {
    if (this.disposed || this.active) return;
    this.active = true; this.phase = 'dwell'; this.phaseT = DWELL_S; this.shiftT = SHIFT_S;
    this.stopIdx = 0; this.collected = 0; this.dodgerCaught = false; this.dodgerMissed = false;
    this.robberDone = false; this.stolen = 0; this.warned = false; this.tickAcc = 0;
    this.dodgerStop = 1 + Math.floor(Math.random() * 3);
    this.robberStop = 2 + Math.floor(Math.random() * 2);
    this.moveBus(STOPS[0], CZ); // into the lane only when the shift starts
    if (this.vehicle) this.vehicle.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'night-bus-conductor', text: 'Night bus shift - collect fares, catch the dodger' });
    this.game.hud.toast('NIGHT BUS', `4 stops - dodger wears a red top and red beanie - ${this.dodgerStop + 1}th stop`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
    this.beginDwell();
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.moveBus(CX, PARK_Z);
    if (this.vehicle) this.vehicle.input.handbrake = true;
    this.setAmbient();
  }

  busy(): boolean { return this.active; }

  private beginDwell() {
    this.phase = 'dwell'; this.phaseT = DWELL_S; this.collectedThisStop = false; this.warned = false;
    this.dodgerInQueue = false;
    for (const p of this.peds) { p.state = 'hidden'; p.m.object.visible = false; }
    if (this.robber) { this.robber.state = 'hidden'; this.robber.m.object.visible = false; }
    const used: Ped[] = [];
    const honest = this.peds.filter((p) => p.role === 'honest');
    for (let i = 0; i < 2 + (this.stopIdx % 2); i++) {
      const p = honest[Math.floor(Math.random() * honest.length)];
      if (!used.includes(p)) used.push(p);
    }
    if (this.stopIdx === this.dodgerStop && !this.dodgerCaught && !this.dodgerMissed) {
      const d = this.peds.find((p) => p.role === 'dodger')!;
      if (!used.includes(d)) used.push(d);
      this.dodgerInQueue = true;
    }
    this.placeQueue(this.stopIdx, used);
    if (this.stopIdx === this.robberStop && !this.robberDone && this.robber) {
      this.robber.state = 'queue'; this.robber.x = STOPS[this.stopIdx] - 6; this.robber.z = DOOR_Z + 1;
      this.robber.m.object.visible = true; this.robber.m.object.position.set(this.robber.x, 0, this.robber.z);
      this.robber.m.object.rotation.y = Math.PI / 2;
      this.robber.m.whenReady.then(() => { if (!this.disposed && this.robber?.state === 'queue') this.robber.m.play('idle', 0); }).catch(() => {});
    }
  }

  private collectFares() {
    if (!this.active || this.phase !== 'dwell' || this.collectedThisStop) return;
    this.collectedThisStop = true; this.collected++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'night bus fares' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(this.busX, 1, CZ) });
    if (this.dodgerInQueue && !this.dodgerCaught) {
      this.dodgerMissed = true; this.shiftT = Math.max(0, this.shiftT - 10);
      this.game.hud.toast('DODGER SLIPPED AWAY', 'Fare punched unchecked - 10 seconds lost');
    }
    for (const p of this.peds) if (p.state === 'queue') { p.state = 'hidden'; p.m.object.visible = false; }
    if (this.dodgerInQueue && !this.dodgerCaught) this.dodgerInQueue = false;
    this.game.hud.toast('FARES PUNCHED', `+${PAY.petty} dollars - stop ${this.stopIdx + 1}/4 collected`);
  }

  private catchDodger() {
    const d = this.peds.find((p) => p.role === 'dodger');
    if (!this.active || !d || d.state !== 'queue') return;
    this.dodgerCaught = true; this.dodgerInQueue = false;
    this.game.bus.emit('cash', { amount: 100, reason: 'fare dodger fine' });
    this.game.wanted.addHeat(10);
    this.game.hud.toast('DODGER CAUGHT', '+100 dollars fine - shake down complete');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(d.x, 1, d.z) });
    d.state = 'flee';
  }

  private confrontRobber() {
    if (!this.active || !this.robber || this.robber.state !== 'queue' || this.robberDone) return;
    this.robberDone = true;
    this.game.bus.emit('cash', { amount: 60, reason: 'robber shake down' });
    this.game.wanted.addHeat(25);
    this.game.hud.toast('ROBBER SHAKEN DOWN', '+60 dollars - back rows are safe now');
    this.robber.state = 'flee';
  }

  private endDwell() {
    if (this.dodgerInQueue && !this.dodgerCaught) {
      this.dodgerMissed = true; this.shiftT = Math.max(0, this.shiftT - 10);
      this.game.hud.toast('DODGER SLIPPED AWAY', 'Bus pulled out - 10 seconds lost');
    }
    if (this.robber && this.robber.state === 'queue' && !this.robberDone) {
      this.robberDone = true; this.stolen = 40;
      this.game.hud.toast('ROBBER HIT THE FARE BOX', '40 dollars gone from the box');
      this.robber.state = 'flee';
    }
    for (const p of this.peds) if (p.state === 'queue') { p.state = 'hidden'; p.m.object.visible = false; }
    this.dodgerInQueue = false;
    if (this.stopIdx >= STOPS.length - 1) { this.finish(true); return; }
    this.phase = 'drive'; this.phaseT = DRIVE_S;
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.setHud('');
    if (ok && this.shiftT > 0 && this.collected >= 2) {
      let pay: number = this.collected >= 4 ? PAY.gig : this.collected >= 2 ? PAY.job : PAY.petty;
      pay = Math.max(0, pay - this.stolen);
      this.shifts++;
      this.game.bus.emit('cash', { amount: pay, reason: 'night bus shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-bus-conductor', text: 'Shift complete' });
      this.game.hud.toast('SHIFT COMPLETE', `+${pay} dollars - stops ${this.collected}/4 - dodger ${this.dodgerCaught ? 'caught' : this.dodgerMissed ? 'missed' : 'not seen'}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-bus-conductor', text: this.collected < 2 ? 'Fewer than 2 stops collected' : 'Shift ran out of time' });
      this.game.hud.toast('SHIFT FAILED', 'The bus went home without you');
    }
    this.moveBus(CX, PARK_Z);
    if (this.vehicle) this.vehicle.input.handbrake = true;
    this.setAmbient();
  }

  private stepPeds(dt: number) {
    for (const p of this.peds) {
      if (p.state === 'flee') {
        p.z += dt * 3; p.m.object.position.set(p.x, 0, p.z); p.m.object.rotation.y = 0;
        p.m.locomote(3); p.m.update(dt);
        if (p.z > DOOR_Z + 9) { p.state = 'hidden'; p.m.object.visible = false; }
      } else if (p.state === 'queue') {
        p.m.object.position.set(p.x, 0, p.z);
        p.m.object.rotation.y = Math.PI;
        p.m.update(dt);
      }
    }
    const r = this.robber;
    if (r && r.state === 'flee') {
      r.z += dt * 3.5; r.m.object.position.set(r.x, 0, r.z); r.m.object.rotation.y = 0;
      r.m.locomote(3.5); r.m.update(dt);
      if (r.z > DOOR_Z + 10) { r.state = 'hidden'; r.m.object.visible = false; }
    } else if (r && r.state === 'queue') { r.m.object.position.set(r.x, 0, r.z); r.m.update(dt); }
  }

  private tick() {
    if (!this.active || this.phase !== 'dwell' || this.collectedThisStop || this.warned) return;
    if (this.phaseT <= 5) {
      this.warned = true;
      this.game.hud.toast('BUS LEAVING SOON', 'Punch the tickets now');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.lastShownStop !== this.stopIdx) {
      this.lastShownStop = this.stopIdx;
      this.rings.forEach((r, i) => r.setColor(i === this.stopIdx ? 0xffd23f : 0x3a4450));
    }
    const p = this.game.player.position;
    const atDepot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 225;
    if (atDepot) { this.blip.x = CX; this.blip.z = PARK_Z; } else if (this.active) { this.blip.x = STOPS[this.stopIdx]; this.blip.z = CZ; }
    if (atDepot || this.active) this.game.frameBlips.push(this.blip);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR) this.stepPeds(dt);
    if (!this.active) {
      if (atDepot && !this.game.dead) {
        if (this.openHours()) {
          (this.game as any).interact?.offer({
            id: 'night-bus-start', x: CX, y: 1, z: PARK_Z, r: 12, priority: 4, vehicleOk: true,
            label: `Work the night bus - 4 stops, finish pays ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud('NIGHT BUS - red-beanie dodger rides tonight - start your shift');
        } else this.setHud('NIGHT BUS - service 19:00-02:00');
      } else this.setHud('');
      return;
    }
    if (this.game.dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.shiftT -= d;
    if (this.shiftT <= 0) { this.finish(false); return; }
    if (this.phase === 'drive') {
      this.phaseT -= d;
      const from = STOPS[this.stopIdx], to = STOPS[this.stopIdx + 1];
      const k = 1 - Math.max(0, this.phaseT) / DRIVE_S;
      this.moveBus(from + (to - from) * k);
      if (this.phaseT <= 0) { this.stopIdx++; this.beginDwell(); }
    } else {
      this.phaseT -= d;
      const doorX = this.busX + 2, doorDist2 = (p.x - doorX) ** 2 + (p.z - DOOR_Z) ** 2;
      if (!this.collectedThisStop && doorDist2 < 49) {
        (this.game as any).interact?.offer({
          id: 'night-bus-fares', x: doorX, y: 1, z: DOOR_Z, r: 7, priority: 5, vehicleOk: true, hold: 1.5,
          label: `Hold - punch tickets - ${PAY.petty} dollars at stop ${this.stopIdx + 1}`,
          act: () => this.collectFares(),
        });
      }
      const dodger = this.peds.find((q) => q.role === 'dodger');
      if (dodger && dodger.state === 'queue' && !this.dodgerCaught && (p.x - dodger.x) ** 2 + (p.z - dodger.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'night-bus-dodger', x: dodger.x, y: 1, z: dodger.z, r: 5, priority: 6, vehicleOk: true,
          label: 'Call out the fare dodger - 100 dollar fine',
          act: () => this.catchDodger(),
        });
      }
      if (this.robber && this.robber.state === 'queue' && !this.robberDone && (p.x - this.robber.x) ** 2 + (p.z - this.robber.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'night-bus-robber', x: this.robber.x, y: 1, z: this.robber.z, r: 5, priority: 6, vehicleOk: true,
          label: 'Shake down the back-row robber - 60 dollars',
          act: () => this.confrontRobber(),
        });
      }
      if (this.phaseT <= 0) this.endDwell();
    }
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
    const mins = Math.floor(Math.max(0, this.shiftT) / 60), secs = Math.ceil(Math.max(0, this.shiftT) % 60);
    this.setHud(`NIGHT BUS - stop ${this.stopIdx + 1}/4 ${this.phase === 'drive' ? 'driving' : 'dwelling'} - ${mins}:${String(secs).padStart(2, '0')} - fares ${this.collected}/4 - dodger ${this.dodgerCaught ? 'caught' : this.dodgerMissed ? 'missed' : 'at large'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.stopIdx + 1, phase: this.phase,
      shiftLeft: Math.max(0, Math.round(this.shiftT)), collected: this.collected,
      dodgerCaught: this.dodgerCaught, dodgerMissed: this.dodgerMissed, dodgerStop: this.dodgerStop + 1,
      robberDone: this.robberDone, stolen: this.stolen, bus: !!this.vehicle, localBus: !!this.localBus,
      passengers: this.peds.filter((p) => p.state !== 'hidden').length, pedPresent: this.pedPresent,
      open: this.openHours(), shifts: this.shifts, busX: Math.round(this.busX),
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const r of this.rings) r.remove();
    if (this.vehicle && !this.vehicle.destroyed && this.game.player.vehicle !== this.vehicle) { try { this.game.removeVehicle(this.vehicle); } catch { /* already gone */ } }
    this.vehicle = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.busGroup);
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).nightBusConductor;
  }
}
