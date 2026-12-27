import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 328, CZ = 102;         // road runs along z at x = 328; stall strip moved +20 m along the sidewalk (z 102 is 20 m off the z = 82 road)
const SX = 339.5;                 // sidewalk 11.5 m off the road centre
const NEAR = 300;
const CAR_Z = [86, 102, 118];
const CAR_KINDS = ['sedan', 'sports', 'suv-luxury'];
const CAR_COLORS = [0x2a6fd8, 0xd8a02a, 0x39b06a];
const PING_RANGE = 3.2;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface FobCar { v: Vehicle; x: number; z: number; unlocked: boolean; taken: boolean; unlockT: number; }

export class KeylessHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cars: FobCar[] = [];
  private rings!: InstBatch;
  private blip: Blip = { x: SX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'run' | 'bank' = 'idle';
  private battery = 100;
  private taken = 0;
  private seen = 0;
  private lockout = 0;          // dead battery: seconds before a new cell is fitted
  private acc = 0;              // 1 Hz battery / unlock check
  private ringsDirty = true;
  private geoToDispose: THREE.BufferGeometry[] = [];
  private fobMat = mats.unique({ color: 0x1a1d22, roughness: 0.4, metalness: 0.6, emissive: 0xffd23f, emissiveIntensity: 0.4 });
  // guard
  private guard: CharacterModel | null = null;
  private gx = SX; private gz = 92; private gyaw = Math.PI;
  private gState: 'patrol' | 'investigate' | 'return' = 'patrol';
  private gWp = 0; private gTx = SX; private gTz = 112; private gWait = 0;
  private heardIdx = -1;

  constructor(private game: Game) {
    (game as any).keylessHeist = this;
    this.group.name = 'keyless-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    this.refreshRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const g = new CharacterModel(MODELS.man);
    g.applyLook(randomLook('worker', false, () => 0.35));
    g.object.position.set(this.gx, 0, this.gz);
    g.object.rotation.y = this.gyaw;
    g.whenReady.then(() => g.play('idle', 0)).catch(() => {});
    this.group.add(g.object);
    this.guard = g;
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: CZ, rotY: -Math.PI / 2, text: 'CLONED FOBS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 2, z: CZ + 4 });
    props.add(this.group, 'lamp', { x: SX + 2, z: CZ - 4 });
    props.add(this.group, 'neon', { x: SX + 0.6, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'FOB', color: 0xffd23f });
    props.add(this.group, 'crates', { x: SX + 2.4, z: CZ + 3.2, rotY: 0.3 });
    props.add(this.group, 'bench', { x: SX + 2.2, z: CZ - 3.4, rotY: -Math.PI / 2 });
    // a little fob display on the stall counter
    const body = new THREE.BoxGeometry(0.14, 0.05, 0.09);
    const key = new THREE.BoxGeometry(0.05, 0.03, 0.1);
    key.translate(0.12, 0, 0);
    const geo = mergeGeometries([body, key], false);
    if (geo) {
      this.geoToDispose.push(geo);
      const fob = new THREE.Mesh(geo, this.fobMat);
      fob.position.set(SX - 1.2, 1.06, CZ);
      fob.rotation.y = -Math.PI / 2;
      fob.castShadow = false;
      this.group.add(fob);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.phase = 'run';
    this.battery = 100; this.taken = 0; this.seen = 0; this.lockout = 0; this.acc = 0;
    this.heardIdx = -1; this.gState = 'patrol';
    this.clearCars();
    this.spawnCars();
    this.ringsDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'keyless-heist', text: 'Ping 3 fobs and drive the cars off unseen' });
    this.game.hud.toast('FOB HEIST', 'Ping a car within 3 m - each ping drains 10%');
  }

  stop() {
    if (!this.active) { this.clearCars(); return; }
    this.active = false; this.phase = 'idle';
    this.clearCars();
    this.gState = 'patrol';
    this.ringsDirty = true;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private spawnCars() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    for (let i = 0; i < 3; i++) {
      const kind = CAR_KINDS[i]!;
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(336.8, 0.9, CAR_Z[i]!), Math.PI / 2, CAR_COLORS[i]!);
      if (!v) continue;
      v.input.handbrake = true;
      this.cars.push({ v, x: 336.8, z: CAR_Z[i]!, unlocked: false, taken: false, unlockT: 0 });
    }
  }

  private clearCars() {
    for (const c of this.cars) if (!c.v.destroyed && this.game.player.vehicle !== c.v) this.game.removeVehicle(c.v);
    this.cars.length = 0;
  }

  private deadBattery() {
    this.lockout = 10;
    this.game.hud.toast('FOB DEAD', 'Swapping the cell - 10 seconds');
  }

  private ping(idx: number) {
    const c = this.cars[idx]; if (!c || c.taken || c.unlocked || this.lockout > 0) return;
    const p = this.game.player.position;
    if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 > PING_RANGE * PING_RANGE) return;
    if (this.battery < 10) { this.deadBattery(); return; }
    this.battery -= 10;
    c.unlocked = true; c.unlockT = 8;
    this.ringsDirty = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(c.x, 1, c.z) });
    this.game.hud.toast('CHIRP', `Fob ${idx + 1} unlocked - battery ${this.battery}%`);
    // guard hears a chirp only if close enough - quiet pings are free
    if (Math.hypot(this.gx - c.x, this.gz - c.z) < 30) {
      this.gState = 'investigate'; this.heardIdx = idx; this.gTx = c.x - 2.2; this.gTz = c.z; this.gWait = 0;
    }
  }

  private spotCar(idx: number) {
    const c = this.cars[idx]; if (!c) return;
    c.unlocked = false; c.unlockT = 0;
    this.seen++;
    this.gState = 'return'; this.heardIdx = -1;
    this.ringsDirty = true;
    try { this.game.wanted?.addHeat(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'fob-spotted', heat: 0, position: new THREE.Vector3(c.x, 0, c.z) });
    this.game.hud.toast('GUARD SAW YOU', '+20 heat - car locked again');
  }

  private bank() {
    if (this.phase !== 'bank') return;
    const payout = Math.max(1000, PAY.heist - this.seen * 1500);
    this.game.bus.emit('cash', { amount: payout, reason: 'keyless heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'keyless-heist' });
    this.game.hud.toast('HEIST BANKED', `+${payout} dollars${this.seen ? ` - ${this.seen} car${this.seen > 1 ? 's' : ''} spotted` : ' - totally unseen'}`);
    this.stop();
  }

  private refreshRings() {
    for (let i = 0; i < 3; i++) {
      const c = this.cars[i];
      _m.makeTranslation(c ? c.x : 336.8, 0.06, c ? c.z : CAR_Z[i]!);
      this.rings.setMatrixAt(i, _m);
      const col = !c ? 0x888888 : c.taken ? 0xffd23f : c.unlocked ? 0x39e65a : 0xff5533;
      this.rings.setColorAt(i, _c.setHex(col));
    }
    _m.makeTranslation(SX, 0.06, CZ);
    this.rings.setMatrixAt(3, _m);
    this.rings.setColorAt(3, _c.setHex(this.active ? 0xffd23f : 0x888888));
    this.ringsDirty = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepGuard(dt: number) {
    const g = this.guard; if (!g) return;
    let speed = 0;
    if (this.gState === 'patrol') {
      const wps: Array<[number, number]> = [[SX, 88], [SX, 116], [SX - 4, 102]];
      const wp = wps[this.gWp % wps.length]!;
      this.gTx = wp[0]; this.gTz = wp[1];
      if (Math.hypot(this.gTx - this.gx, this.gTz - this.gz) < 1.2) { this.gWp++; speed = 0; }
      else speed = 1.6;
    } else if (this.gState === 'investigate') {
      if (Math.hypot(this.gTx - this.gx, this.gTz - this.gz) < 1.2) {
        this.gWait += dt;
        // arrived: if the player is still loitering by that car, they are spotted
        if (this.heardIdx >= 0 && this.gWait > 0.4) {
          const c = this.cars[this.heardIdx];
          if (c && c.unlocked && !c.taken && Math.hypot(this.game.player.position.x - c.x, this.game.player.position.z - c.z) < 7) { this.spotCar(this.heardIdx); }
        }
        if (this.gWait > 2.2) { this.gState = 'return'; this.heardIdx = -1; }
      } else speed = 3.6;
    } else {
      this.gTx = SX; this.gTz = CZ;
      speed = Math.hypot(this.gTx - this.gx, this.gTz - this.gz) < 1.2 ? 0 : 2.4;
    }
    if (speed > 0) {
      const dx = this.gTx - this.gx, dz = this.gTz - this.gz, d = Math.hypot(dx, dz) || 1;
      this.gx += (dx / d) * speed * dt; this.gz += (dz / d) * speed * dt;
      this.gyaw = Math.atan2(dx, dz);
    }
    g.object.position.set(this.gx, 0, this.gz);
    g.object.rotation.y = this.gyaw;
    try { g.locomote(speed); } catch { /* anim optional */ }
    g.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.fobMat.emissiveIntensity = this.active ? 1.2 + Math.sin(this.game.time * 5) * 0.7 : 0.4;
    if (this.ringsDirty) this.refreshRings();

    if (this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atStall = (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 20.25;

    if (!this.active) {
      if (this.open() && onFoot && atStall) {
        (this.game as any).interact?.offer({ id: 'keyless-fob', x: SX, y: 1, z: CZ, r: 4.5, priority: 3, label: `Clone a fob - 3 cars, ${PAY.heist} dollars`, act: () => this.start() });
      }
      if (!this.open() && onFoot && atStall) {
        (this.game as any).interact?.offer({ id: 'keyless-closed', x: SX, y: 1, z: CZ, r: 4.5, priority: 2, label: 'Fob stall opens 18:00-23:00', act: () => this.game.hud.toast('FOB STALL CLOSED', 'Back after 18:00') });
      }
      this.stepGuard(dt);
      this.setHud('');
      return;
    }

    if (this.lockout > 0) {
      this.lockout -= dt;
      if (this.lockout <= 0) { this.lockout = 0; this.battery = 40; this.game.hud.toast('NEW CELL', 'Fob battery 40%'); }
    }
    this.stepGuard(dt);

    // 1 Hz: unlock expiry + battery check, only near a car
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      let nearCar = false;
      for (const c of this.cars) {
        if (!c.unlocked) continue;
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 25) nearCar = true;
        if (c.unlockT > 0) { c.unlockT -= 1; if (c.unlockT <= 0 && !c.taken) { c.unlocked = false; this.ringsDirty = true; this.game.hud.toast('FOB TIME OUT', 'Unlock expired - ping again'); } }
      }
      if (nearCar && this.battery <= 0) this.deadBattery();
    }

    // drive-off detection
    const pv = this.game.player.vehicle;
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i]!;
      if (c.taken || !c.unlocked) continue;
      if (pv === c.v && pv.speedKmh > 12 && Math.hypot(pv.position.x - c.x, pv.position.z - c.z) > 8) {
        c.taken = true; c.unlocked = false; this.taken++;
        this.ringsDirty = true;
        this.game.hud.toast('CAR GONE', `${this.taken}/3 driven off`);
        if (this.taken >= 3) { this.phase = 'bank'; this.game.hud.toast('ALL THREE GONE', 'Return to the FOB stall to bank'); }
      }
    }

    // offers
    if (onFoot) {
      if (this.phase === 'bank' && atStall) {
        (this.game as any).interact?.offer({ id: 'keyless-bank', x: SX, y: 1, z: CZ, r: 4.5, priority: 4, label: `Bank heist - ${Math.max(1000, PAY.heist - this.seen * 1500)} dollars`, act: () => this.bank() });
      }
      if (this.phase === 'run' && atStall) {
        (this.game as any).interact?.offer({ id: 'keyless-quit', x: SX, y: 1, z: CZ, r: 4.5, priority: 1, label: 'Give up heist', act: () => this.stop() });
      }
      for (let i = 0; i < this.cars.length; i++) {
        const c = this.cars[i]!;
        if (c.taken || c.unlocked) continue;
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < PING_RANGE * PING_RANGE) {
          (this.game as any).interact?.offer({ id: `keyless-ping-${i}`, x: c.x, y: 1, z: c.z, r: 3.5, priority: 5, label: this.lockout > 0 ? `Fob dead - ${Math.ceil(this.lockout)}s` : `Ping fob ${i + 1} - battery ${this.battery}%`, act: () => this.ping(i) });
        }
      }
    }
    this.setHud(this.phase === 'bank' ? `BANK THE HEIST - ${this.taken}/3${this.seen ? `, ${this.seen} seen` : ''}` : `FOB ${this.taken}/3 - battery ${this.battery}%${this.lockout > 0 ? ` - dead ${Math.ceil(this.lockout)}s` : ''}`);
  }

  debug() { return { active: this.active, visible: this.group.visible, phase: this.phase, taken: this.taken, battery: this.battery, seen: this.seen, cars: this.cars.length }; }

  dispose() {
    this.disposed = true;
    this.clearCars();
    if (this.guard) { this.guard.object.removeFromParent(); this.guard = null; }
    this.rings?.dispose();
    for (const g of this.geoToDispose) g.dispose();
    this.fobMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).keylessHeist;
  }
}
