/**
 * S1389 - Roadblock Builder: build it in layers, cops fill the gaps.
 * 12:00-20:00 at (164, 205) on the x=164 road. Start a run and a convoy
 * van rolls in from the north. Build ONE roadblock in any order with three
 * hold offers: cones, a barrier, and a parked car. Each layer cuts the
 * van's pass-through speed. Once two layers are down a cop ped walks in
 * and stands in the remaining gap; all three layers plus the cop seal
 * the road and stop the van for PAY.gig. A van that runs through an
 * unfinished block costs 10 s and rolls in again - layers stay up.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 164, CZ = 205;
const SIGN_X = 176, SIGN_Z = 213; // east pavement of street x 164, start sign only
const NEAR = 300;
const OPEN_HOUR = 12, CLOSE_HOUR = 20;
const HOLD_S = 1.5;
const TIME_LIMIT = 240;
const BASE_SPEED = 8;
const VAN_START = { x: CX, z: 238 };
const VAN_KIND = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
const CAR_KIND = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : 'car';
const PASS_Z = CZ - 3; // van past this line has run through the block

type Layer = 'cones' | 'barrier' | 'car';
const CUT: Record<Layer, number> = { cones: 2.5, barrier: 3, car: 2.5 };

export class RoadblockBuilder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private restRing: InstHandle;
  private cones: InstBatch;
  private barrier: InstBatch;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private blip: Blip = { x: SIGN_X, z: SIGN_Z, color: '#ffd23f', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private deadline = 0;
  private van: Vehicle | null = null;
  private blocker: Vehicle | null = null;
  private layers = new Set<Layer>();
  private cop: CharacterModel | null = null;
  private copFrom = new THREE.Vector3();
  private copTo = new THREE.Vector3();
  private copT = 1;
  private runthroughs = 0;
  private visible = false;
  private disposed = false;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).roadblockBuilder = this;
    this.group.name = 'roadblock-builder-kit';
    this.dynGroup.name = 'roadblock-builder';
    this.dynGroup.visible = false;
    // At rest: only this BLOCK sign and one 3 m ring on the east pavement.
    props.add(this.group, 'sign', { x: SIGN_X, z: SIGN_Z, rotY: -Math.PI / 2, text: 'BLOCK\n12-20', color: 0xa8602a });
    this.restRing = inst.add('ring', { x: SIGN_X, y: 0.06, z: SIGN_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.dynGroup, visible: false });
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.35, 0.55, 0.35) });
    this.barrier = inst.batch('box', 1, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(8, 0.7, 0.5) });
    this.cones.visible = false;
    this.barrier.visible = false;
    this.barrier.count = 0;
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'roadblock', name: 'ROADBLOCK', glyph: 'R', bg: '#c0392b',
      rows: () => [
        { t: 'Roadblock Builder', s: this.active ? `${this.layers.size}/3 layers up - ${Math.ceil(Math.max(0, this.deadline - this.game.time))}s left` : this.open() ? `Open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00 - finish pays ${PAY.gig} dollars` : `Opens ${OPEN_HOUR}:00`, c: '#ffd23f' },
        { t: 'Start a roadblock run', s: this.active ? 'Running' : `Cones, barrier, car - ${PAY.gig} dollars`, act: () => this.startRun() },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'YOU WENT DOWN', 'The convoy rolled on without you'); });
  }

  debug() {
    return { active: this.active, visible: this.visible, layers: [...this.layers], cop: !!this.cop, sealed: this.sealed(),
      vanCap: this.passCap(), runthroughs: this.runthroughs, wins: this.wins, open: this.open(),
      hasVan: this.alive(this.van), wanted: this.game.wanted.level,
      secondsLeft: this.active ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : -1 };
  }

  busy(): boolean { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private sealed(): boolean { return this.layers.size === 3 && !!this.cop && this.copT <= 0; }

  private passCap(): number {
    let cut = 0;
    for (const l of this.layers) cut += CUT[l];
    return Math.max(1.5, BASE_SPEED - cut);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(1.3, 1.1, 1.1, CX - 7, 0.55, CZ + 7.4);
    add(1.3, 1.1, 1.1, CX - 7, 1.65, CZ + 7.4);
    add(1.3, 1.1, 1.1, CX - 5.5, 0.55, CZ + 7.4);
    add(3.4, 0.7, 0.5, CX + 6.5, 0.35, CZ + 7.4, 0.3);
    add(0.4, 1.2, 0.4, CX + 6.5, 0.6, CZ + 5.4);
    add(0.4, 1.2, 0.4, CX + 6.5, 0.6, CZ + 9.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9a7434, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dynGroup.add(mesh); // kit is run only: dynGroup is hidden outside a run
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  private spawnVan() {
    try {
      const v = this.game.spawnVehicle(VAN_KIND, new THREE.Vector3(VAN_START.x, 0.9, VAN_START.z), Math.PI, 0xd8a02a);
      v.input.handbrake = false;
      this.van = v;
      return true;
    } catch { this.van = null; return false; }
  }

  private startRun() {
    if (this.active || !this.open()) return;
    if (!this.spawnVan()) { this.game.hud.toast('NO CONVOY VAN', 'The cargo van would not roll out - try again shortly'); return; }
    this.active = true;
    this.layers.clear();
    this.cop = null;
    this.blocker = null;
    this.runthroughs = 0;
    this.deadline = this.game.time + TIME_LIMIT;
    this.dynGroup.visible = true;
    this.restRing.setVisible(false);
    this.cones.visible = false; this.cones.count = 0;
    this.barrier.visible = false; this.barrier.count = 0;
    this.ring.set(CX, 0.06, CZ, 4.5); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'roadblock-builder', text: `Build the roadblock - cones, barrier and car, finish ${PAY.gig} dollars` });
    this.game.bus.emit('toast', { big: 'CONVOY INCOMING!', small: `Build 3 layers in 4 minutes - finish pays ${PAY.gig} dollars` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private placeCones() {
    const xs = [CX - 4.5, CX - 2.2, CX, CX + 2.2, CX + 4.5];
    for (let k = 0; k < 5; k++) {
      this.tmpM.makeTranslation(xs[k], 0, CZ + 1.5);
      this.cones.setMatrixAt(k, this.tmpM);
      this.tmpM.makeTranslation(xs[k], 0, CZ - 1.5);
      this.cones.setMatrixAt(5 + k, this.tmpM);
    }
    this.cones.count = 10;
    this.cones.visible = true;
  }

  private placeBarrier() {
    this.tmpM.makeTranslation(CX, 0.35, CZ);
    this.barrier.setMatrixAt(0, this.tmpM);
    this.barrier.setColorAt(0, this.tmpC.setHex(0xffd23f));
    this.barrier.count = 1;
    this.barrier.visible = true;
  }

  private placeCar() {
    try {
      const v = this.game.spawnVehicle(CAR_KIND, new THREE.Vector3(CX - 1, 0.9, CZ - 3), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true; v.input.throttle = 0;
      this.blocker = v;
    } catch { this.game.hud.toast('NO CAR TO BLOCK WITH', 'Try the car layer again in a moment'); }
  }

  private payLayer(layer: Layer) {
    const hot = this.game.wanted.level > 0;
    const pay = hot ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `roadblock - ${layer}` });
    return pay;
  }

  private placeLayer(layer: Layer) {
    if (!this.active || this.layers.has(layer)) return;
    if (layer === 'cones') this.placeCones();
    else if (layer === 'barrier') this.placeBarrier();
    else this.placeCar();
    if (layer === 'car' && !this.blocker) return;
    this.layers.add(layer);
    const pay = this.payLayer(layer);
    this.game.bus.emit('toast', { big: `${layer.toUpperCase()} DOWN!`, small: `+${pay} dollars - ${this.layers.size}/3 layers - van pass speed now ${this.passCap()} m/s` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    this.maybeSendCop();
    if (this.layers.size === 3) this.game.bus.emit('toast', { big: 'ALL 3 LAYERS UP!', small: this.cop ? 'Cop sealing the gap - hold the road!' : 'A cop is on the way to seal the gap' });
  }

  private maybeSendCop() {
    if (this.cop || this.layers.size < 2) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(LOOKS.officer);
      const gapX = this.layers.has('barrier') ? CX - 4.2 : CX + 4.2;
      this.copFrom.set(gapX + (gapX < CX ? -6 : 6), 0, CZ + 7);
      this.copTo.set(gapX, 0, CZ);
      m.object.position.copy(this.copFrom);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed && this.cop === m) m.play('walk', 0); }).catch(() => {});
      this.dynGroup.add(m.object);
      this.cop = m;
      this.copT = 1;
      this.game.bus.emit('toast', { big: 'COP FILLING THE GAP!', small: 'An officer is sealing the last opening - finish all 3 layers' });
    } catch { this.cop = null; }
  }

  private driveVan() {
    const van = this.van;
    if (!this.alive(van)) return;
    const vp = van.position;
    const dz = vp.z - CZ; // >0 north of the block, approaching
    if (this.sealed() && dz < 7) {
      van.input.throttle = 0; van.input.handbrake = true; van.input.steer = 0;
      if (dz < 4.5 && Math.abs(van.speed) < 0.6) this.endRun(true, '', '');
      return;
    }
    van.input.handbrake = false;
    van.input.steer = 0;
    const target = dz > 18 ? BASE_SPEED : this.passCap();
    if (Math.abs(van.speed) < target) van.input.throttle = 1;
    else if (Math.abs(van.speed) > target + 1) van.input.throttle = -0.6;
    else van.input.throttle = 0.4;
  }

  private checkRunthrough() {
    const van = this.van;
    if (!this.alive(van) || this.sealed()) return;
    if (van.position.z >= PASS_Z) return;
    this.runthroughs++;
    this.deadline -= 10;
    const gone = this.game.player.vehicle === van;
    if (!gone && !van.destroyed) { try { this.game.removeVehicle(van); } catch { /* gone */ } }
    this.game.bus.emit('toast', { big: 'VAN RAN THROUGH!', small: `${this.layers.size}/3 layers - 10 seconds off the clock - it rolls in again` });
    if (this.deadline - this.game.time <= 0) { this.endRun(false, 'TOO SLOW', 'The clock ran out - the convoy rolled through'); return; }
    if (!this.spawnVan()) this.endRun(false, 'VAN GONE', 'The cargo van vanished - run over');
  }

  private clearCop() {
    if (this.cop) { this.dynGroup.remove(this.cop.object); this.cop = null; }
  }

  private endRun(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    if (ok) {
      this.wins++;
      const hot = this.game.wanted.level > 0;
      const pay = hot ? Math.round(PAY.gig * 1.25) : PAY.gig;
      this.game.bus.emit('cash', { amount: pay, reason: 'roadblock - road sealed' });
      if (hot) this.game.wanted.addHeat(25);
      this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-builder' });
      this.game.bus.emit('toast', { big: 'ROAD SEALED!', small: `+${pay} dollars${hot ? ' (wanted +25%)' : ''} - the convoy is stopped` });
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* no audio */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'roadblock-builder' });
      this.game.bus.emit('toast', { big, small });
    }
    const van = this.van, blocker = this.blocker;
    this.active = false;
    this.van = null; this.blocker = null;
    this.layers.clear();
    this.clearCop();
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.restRing.setVisible(true);
    this.cones.visible = false; this.cones.count = 0;
    this.barrier.visible = false; this.barrier.count = 0;
    for (const v of [van, blocker]) if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.setHud('');
  }

  private buildOffers(p: THREE.Vector3) {
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (!this.layers.has('cones') && near(CX - 3, CZ + 3, 4)) this.offer({
      id: 'roadblock-cones', x: CX - 3, y: 1.2, z: CZ + 3, r: 4, priority: 5, hold: HOLD_S,
      label: `Hold - drop cones - +${PAY.petty} dollars (van slows to ${Math.max(1.5, BASE_SPEED - CUT.cones)} m/s)`,
      act: () => this.placeLayer('cones'),
    });
    if (!this.layers.has('barrier') && near(CX + 3, CZ + 3, 4)) this.offer({
      id: 'roadblock-barrier', x: CX + 3, y: 1.2, z: CZ + 3, r: 4, priority: 5, hold: HOLD_S,
      label: `Hold - drop barrier - +${PAY.petty} dollars (van slows to ${Math.max(1.5, BASE_SPEED - CUT.barrier)} m/s)`,
      act: () => this.placeLayer('barrier'),
    });
    if (!this.layers.has('car') && near(CX, CZ - 4, 4)) this.offer({
      id: 'roadblock-car', x: CX, y: 1.2, z: CZ - 4, r: 4, priority: 5, hold: HOLD_S,
      label: `Hold - park a car across - +${PAY.petty} dollars (van slows to ${Math.max(1.5, BASE_SPEED - CUT.car)} m/s)`,
      act: () => this.placeLayer('car'),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.active) this.endRun(false, 'YOU WENT DOWN', 'The convoy rolled on without you'); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    this.visible = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR || this.active;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    if (!this.open()) {
      if (this.active) this.endRun(false, 'BUILD WINDOW CLOSED', `Roadblocks only run ${OPEN_HOUR}:00-${CLOSE_HOUR}:00`);
      this.setHud(Math.hypot(p.x - SIGN_X, p.z - SIGN_Z) < 16 ? `ROADBLOCK BUILDER CLOSED - OPENS ${OPEN_HOUR}:00` : '');
      return;
    }
    let text = '';
    if (!this.active) {
      // No run: only the pavement sign marks the spot; kit, ring and cones stay hidden.
      this.dynGroup.visible = false;
      this.ring.setVisible(false);
      if (Math.hypot(p.x - SIGN_X, p.z - SIGN_Z) < 7) this.offer({
        id: 'roadblock-start', x: SIGN_X, y: 1.2, z: SIGN_Z, r: 7, priority: 4,
        label: `Start a roadblock run - cones, barrier and car, finish pays ${PAY.gig} dollars`,
        act: () => this.startRun(),
      });
      if (Math.hypot(p.x - SIGN_X, p.z - SIGN_Z) < 16) text = `ROADBLOCK BUILDER OPEN ${OPEN_HOUR}:00-${CLOSE_HOUR}:00 - CONES, BARRIER, CAR - ${PAY.gig} DOLLARS TO SEAL THE ROAD${this.wins ? ` - SEALED ${this.wins}X` : ''}`;
    } else {
      if (!this.alive(this.van)) { this.endRun(false, 'VAN GONE', 'The cargo van vanished - run over'); return; }
      const left = this.deadline - this.game.time;
      if (left <= 0) { this.endRun(false, 'TOO SLOW', '4 minutes gone - the convoy rolled through'); return; }
      if (this.cop && this.copT > 0) {
        this.copT -= dt;
        const t = Math.max(0, 1 - Math.max(0, this.copT));
        this.cop.object.position.lerpVectors(this.copFrom, this.copTo, t);
        if (this.copT <= 0) { this.cop.object.position.copy(this.copTo); this.cop.object.rotation.y = 0; this.cop.whenReady.then(() => { if (!this.disposed) this.cop?.play('idle', 0); }).catch(() => {}); }
      } else if (this.cop && this.alive(this.van)) { this.cop.object.position.copy(this.copTo); }
      this.driveVan();
      this.checkRunthrough();
      if (!this.active) return;
      const v = this.van;
      if (v) { this.blip.x = v.position.x; this.blip.z = v.position.z; this.blip.color = this.sealed() ? '#3cdc5a' : '#ffd23f'; this.game.frameBlips.push(this.blip); }
      this.ring.set(CX, 0.06, CZ, 4.5 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setColor(this.sealed() ? 0x3cdc5a : this.layers.size >= 2 ? 0xff8a1e : 0xffd23f);
      this.ring.setVisible(true);
      if (!this.game.player.vehicle) this.buildOffers(p);
      const gap = this.cop ? (this.copT > 0 ? ' - COP WALKING IN' : ' - COP SEALING GAP') : this.layers.size >= 2 ? ' - COP INBOUND' : '';
      text = `ROADBLOCK ${this.layers.size}/3 LAYERS${gap} - VAN CAP ${this.passCap()} M/S - ${Math.ceil(left)}s LEFT${this.runthroughs ? ` - RAN THROUGH x${this.runthroughs}` : ''}`;
    }
    this.setHud(text);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const v of [this.van, this.blocker]) if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.van = null; this.blocker = null;
    this.clearCop();
    this.cones.dispose();
    this.barrier.dispose();
    this.ring.remove();
    this.restRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of [this.group, this.dynGroup]) g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).roadblockBuilder;
  }
}
