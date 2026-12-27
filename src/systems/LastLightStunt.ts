import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 410, CZ = 328; // road intersection (82-grid)
const SX = 451, SZ = 339; // start: 11 m off the z=328 road centre, on the sidewalk
const PAD_Z = 334.4; // eastbound lane, 6.4 m off centre
const PAD_X = [432, 460, 488, 516];
const PAD_R = 5.5;
const SWEEP_LO = 416, SWEEP_HI = 528, SWEEP_T = 20, BAND = 9;
const RUN_TIME = 180;
const NEAR = 300;
const PAD_C = 474, PAD_CZ = 334.4; // centre of the pad field

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class LastLightStunt implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private pads: InstBatch | null = null;
  private padFills: InstBatch | null = null;
  private beam: InstHandle | null = null;
  private band: InstHandle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffb84d', size: 9 };
  private active = false;
  private disposed = false;
  private done: boolean[] = [false, false, false, false];
  private armed: boolean[] = [true, true, true, true];
  private landed = 0;
  private timeLeft = 0;
  private lineX = SWEEP_LO;
  private shownLineX = -999;
  private checkAcc = 0;
  private wasAir = false;
  private car: Vehicle | null = null;
  private usingFallback = false;

  constructor(private game: Game) {
    (game as any).lastLightStunt = this;
    this.group.name = 'last-light-stunt';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildPads();
    this.buildFallbackCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb84d;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshPadColors();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: SX, z: CZ, rotY: Math.PI / 2, text: 'LAST LIGHT', color: 0xff8c2e });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ + 0.6, rotY: Math.PI, text: 'DUSK', color: 0xff9f2e });
    props.add(this.group, 'cones', { x: 436, z: SZ + 0.4, rotY: Math.PI / 2, color: 0xff6a1e });
    props.add(this.group, 'cones', { x: 466, z: SZ + 0.4, rotY: Math.PI / 2, color: 0xff6a1e });
    props.add(this.group, 'stall', { x: 460, z: SZ + 1.6, rotY: Math.PI, text: 'DUSK CREW', color: 0xff8c2e });
    props.add(this.group, 'crates', { x: 444, z: SZ + 1.2, rotY: 0.2, color: 0x8a6a40 });
    props.add(this.group, 'lamp', { x: 444, z: SZ + 0.2, color: 0xffb84d });
    props.add(this.group, 'barrier', { x: 436, z: SZ - 1.4, rotY: Math.PI / 2, color: 0xff8c2e });
  }

  private buildPads() {
    this.pads = inst.batch('ring', PAD_X.length, { owner: this.group, base: new THREE.Matrix4().makeScale(5, 5, 5) });
    this.padFills = inst.batch('disc', PAD_X.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4.4, 4.4, 4.4) });
    for (let i = 0; i < PAD_X.length; i++) {
      _m.makeTranslation(PAD_X[i], 0.06, PAD_Z);
      this.pads.setMatrixAt(i, _m);
      this.padFills.setMatrixAt(i, _m);
    }
    this.beam = inst.add('beam', { x: SWEEP_LO, y: 0, z: PAD_Z, sx: 2, sy: 34, sz: 20, color: 0xffb84d, owner: this.group });
    this.band = inst.add('disc', { x: SWEEP_LO, y: 0.07, z: PAD_Z, sx: 18, sy: 1, sz: 4, color: 0xffb84d, owner: this.group });
  }

  private buildFallbackCar() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry) => { const ng = g.toNonIndexed(); parts.push(ng); this.fallbackGeos.push(ng); };
    const body = new THREE.BoxGeometry(1.9, 0.55, 4.2); body.translate(0, 0.55, 0); push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.1); cabin.translate(0, 1.05, -0.2); push(cabin);
    const g = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    this.fallbackGeos = [];
    if (!g) return;
    this.fallbackGeos.push(g);
    const car = new THREE.Group();
    const mesh = new THREE.Mesh(g, mats.std({ color: 0xff8c2e, roughness: 0.35, metalness: 0.5 }));
    mesh.castShadow = false;
    car.add(mesh);
    for (const [wx, wz] of [[0.95, 1.4], [-0.95, 1.4], [0.95, -1.4], [-0.95, -1.4]] as const) {
      const wg = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12); wg.rotateZ(Math.PI / 2); wg.translate(wx, 0.38, wz);
      this.fallbackGeos.push(wg);
      const wheel = new THREE.Mesh(wg, mats.std({ color: 0x151515, roughness: 0.9 }));
      wheel.castShadow = false;
      car.add(wheel);
    }
    car.position.set(CX, 0, PAD_Z);
    car.rotation.y = Math.PI / 2;
    car.visible = false;
    this.group.add(car);
    this.fallbackCar = car;
  }

  private isLit(i: number): boolean { return Math.abs(PAD_X[i] - this.lineX) <= BAND; }

  private refreshPadColors() {
    if (!this.pads || !this.padFills) return;
    for (let i = 0; i < PAD_X.length; i++) {
      const hex = this.done[i] ? 0x3cdc5a : this.isLit(i) ? 0xffc94d : 0x5a7a9a;
      this.pads.setColorAt(i, _c.setHex(hex));
      this.padFills.setColorAt(i, _c.setHex(this.done[i] ? 0x2fae4e : this.isLit(i) ? 0xff9f2e : 0x35506a));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    this.done = [false, false, false, false];
    this.armed = [true, true, true, true];
    this.landed = 0;
    this.timeLeft = RUN_TIME;
    this.wasAir = false;
    this.checkAcc = 0;
    this.active = true;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.usingFallback = false;
    this.car = null;
    try {
      const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
      if (typeof spawn === 'function') this.car = spawn.call(this.game, kind, new THREE.Vector3(CX, 0.9, PAD_Z), Math.PI / 2, 0xff8c2e);
    } catch { this.car = null; }
    if (this.car && !this.car.destroyed) {
      this.car.input.handbrake = true;
    } else {
      this.car = null;
      this.usingFallback = true;
      if (this.fallbackCar) { this.fallbackCar.visible = true; this.fallbackCar.position.set(CX, 0, PAD_Z); this.fallbackCar.rotation.y = Math.PI / 2; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'last-light-stunt', text: 'Land 4 pads in the sun-line' });
    this.game.hud.toast('LAST LIGHT STUNT', `Land 4 pads in the light - ${PAY.gig} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(SX, 1, SZ) });
  }

  stop(paid: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'last light stunt' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'last-light-stunt' });
      this.game.hud.toast('DUSK CLEARED', `+${PAY.gig} dollars - all 4 in the light`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'last-light-stunt' });
      this.game.hud.toast('LAST LIGHT OVER', `${this.landed}/4 pads in the light`);
    }
    this.releaseCar();
  }

  cancel() { this.stop(false); }
  abort() { this.stop(false); }

  private releaseCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.usingFallback = false;
    if (this.fallbackCar) this.fallbackCar.visible = false;
  }

  private actorPos(out: THREE.Vector3): THREE.Vector3 {
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) return pv.position;
    if (this.usingFallback && this.fallbackCar) return _v.set(this.fallbackCar.position.x, 0, this.fallbackCar.position.z);
    return this.game.player.position;
  }
  private airT = 0;

  private actorSpeed(): number {
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) return Math.abs(pv.speed);
    return this.usingFallback ? 0 : 0;
  }

  private checkPads() {
    const p = this.actorPos(_v);
    const speed = this.actorSpeed();
    const hasVehicle = !!this.game.player.vehicle && !this.game.player.vehicle.destroyed;
    let nearAny = false;
    for (let i = 0; i < PAD_X.length; i++) {
      if (this.done[i]) continue;
      const dx = p.x - PAD_X[i], dz = p.z - PAD_Z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 30 * 30) nearAny = true;
      if (d2 < PAD_R * PAD_R) {
        if (this.armed[i] && (!hasVehicle || speed >= 6)) {
          this.armed[i] = false;
          this.evaluatePad(i);
          if (!this.active) return;
        }
      } else if (d2 > (PAD_R + 2) * (PAD_R + 2)) {
        this.armed[i] = true;
      }
    }
    void nearAny;
  }

  private evaluatePad(i: number) {
    if (this.isLit(i)) {
      this.done[i] = true;
      this.landed++;
      const air = this.wasAir;
      this.wasAir = false;
      this.refreshPadColors();
      this.game.hud.toast(air ? 'AIR LANDING IN THE LIGHT' : 'PAD IN THE LIGHT', `${this.landed}/4 pads - ${Math.ceil(this.timeLeft)}s left`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(PAD_X[i], 1, PAD_Z) });
      if (this.landed >= 4) this.stop(true);
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.wasAir = false;
      this.game.hud.toast('LANDED IN SHADOW', 'The sun-line missed - 10 seconds gone');
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PAD_C, dz = cam.z - PAD_CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.lineX = SWEEP_LO + ((this.game.time % SWEEP_T) / SWEEP_T) * (SWEEP_HI - SWEEP_LO);
    if (Math.abs(this.lineX - this.shownLineX) > 0.2) {
      this.shownLineX = this.lineX;
      this.beam?.setTRS(this.lineX, 0, PAD_Z, 2, 34, 20);
      this.band?.setTRS(this.lineX, 0.07, PAD_Z, 18, 1, 4);
    }
    if (!this.active) {
      const hour = this.game.gfx.timeOfDay;
      const open = hour >= 17 && hour < 19;
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 81) {
        if (open) {
          (this.game as any).interact?.offer({ id: 'last-light-start', x: SX, y: 1, z: SZ, r: 9, priority: 4, vehicleOk: true, label: `Last Light Stunt - 4 pads in the sun-line, ${PAY.gig} dollars`, act: () => this.start() });
        } else {
          (this.game as any).interact?.offer({ id: 'last-light-closed', x: SX, y: 1, z: SZ, r: 9, priority: 4, vehicleOk: true, label: 'Last Light Stunt - runs 17:00-19:00', act: () => this.game.hud.toast('LAST LIGHT STUNT', 'Runs 17:00-19:00 - the sun-line sweeps at dusk') });
        }
      }
      if (open) this.game.frameBlips.push(this.blip);
      return;
    }
    // run live
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); return; }
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && pv.grounded === 0) { this.wasAir = true; this.airT = 3; }
    if (this.wasAir) { this.airT -= d; if (this.airT <= 0) this.wasAir = false; }
    this.checkAcc += d;
    const p = this.actorPos(_v);
    let nearPad = false;
    for (let i = 0; i < PAD_X.length && !nearPad; i++) {
      if (this.done[i]) continue;
      const ddx = p.x - PAD_X[i], ddz = p.z - PAD_Z;
      if (ddx * ddx + ddz * ddz < 30 * 30) nearPad = true;
    }
    if (nearPad && this.checkAcc >= 0.2) {
      this.checkAcc = 0;
      this.checkPads();
      this.refreshPadColors();
      if (!this.active) return;
    }
    this.game.frameBlips.push(this.blip);
    const lit = PAD_X.some((_, i) => !this.done[i] && this.isLit(i));
    this.setHud(`LAST LIGHT ${this.landed}/4  ${Math.ceil(this.timeLeft)}s  ${lit ? 'SUN-LINE OVER A PAD' : 'WAIT FOR THE LIGHT'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, landed: this.landed, pads: PAD_X.length, timeLeft: Math.ceil(this.timeLeft), lineX: Math.round(this.lineX), open: this.game.gfx.timeOfDay >= 17 && this.game.gfx.timeOfDay < 19 };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    this.releaseCar();
    this.pads?.dispose();
    this.padFills?.dispose();
    this.beam?.remove();
    this.band?.remove();
    this.pads = null; this.padFills = null; this.beam = null; this.band = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos = [];
    delete (this.game as any).lastLightStunt;
  }
}
