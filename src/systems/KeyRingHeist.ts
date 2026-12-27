import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = 16, CZ = -148;
const NEAR = 300;
const RUN_TIME = 240;
const ALARM_WINDOW = 18;
const OPEN_H = 12, CLOSE_H = 20;
const KINDS = ['sedan', 'hatchback-sports', 'suv', 'sedan-sports'];
const COLORS = [0x2a6fd8, 0xd8322a, 0x37b06a, 0xe8c33a];

// Valets + parked cars in a row west of the desk at x 49, z -178..-121 (off the lanes).
const SPOTS: { x: number; z: number }[] = [
  { x: 49, z: -178 }, { x: 49, z: -159 }, { x: 49, z: -140 }, { x: 49, z: -121 },
];
const PED_X = 46.2;

interface Valet {
  model: CharacterModel | null;
  car: Vehicle | null;
  fallback: THREE.Mesh | null;
  fallbackGeo: THREE.BufferGeometry | null;
  stage: 0 | 1 | 2; // 0 steal ring, 1 unlock before alarm, 2 done
  alarmLeft: number; // seconds, stage 1 only
}

export class KeyRingHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private index = 0;
  private unlocked = 0;
  private alarmAcc = 0;
  private lastAlarmShown = -1;
  private valets: Valet[] = [];
  private blip: Blip = { x: SPOTS[0].x, z: SPOTS[0].z, color: '#ffd23f', size: 10 };
  private runGroup = new THREE.Group(); // valet dressing + valets visible only while a run is live
  private ring: InstHandle;
  private frontRing: InstHandle;
  private keyOrb: InstHandle;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[123, -175, 'the blue back door'], [28, -235, 'the parcel shelf'], [136, -235, 'the old phone box']], 130, 'key ring');
    (game as any).keyRingHeist = this;
    this.group.name = 'key-ring-heist';
    this.runGroup.name = 'key-ring-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest only a KEYS sign + 2.5 m ring at (16, -148); dressing, valets and cars appear only on a run.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: 0, text: 'KEYS', color: 0xffd23f });
    this.buildDressing();
    this.frontRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.ring = inst.add('ring', { x: SPOTS[0].x, y: 0.06, z: SPOTS[0].z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.keyOrb = inst.add('orb', { x: PED_X, y: 1.4, z: SPOTS[0].z, scale: 0.14, color: 0xffd23f, owner: this.group });
    this.keyOrb.setVisible(false);
    for (let i = 0; i < 4; i++) this.valets.push({ model: null, car: null, fallback: null, fallbackGeo: null, stage: 0, alarmLeft: 0 });
    this.makeValets();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Valet crew called it off'); });
  }

  private buildDressing() {
    const g = this.runGroup;
    props.add(g, 'desk', { x: 45, z: -148, rotY: Math.PI / 2, text: 'VALET KEYS' });
    props.add(g, 'neon', { x: 51, y: 4.2, z: -148, rotY: -Math.PI / 2, text: 'KEYS', color: 0xffd23f });
    props.add(g, 'lamp', { x: 45, z: -148 });
    props.add(g, 'lamp', { x: 45, z: -133 });
    props.add(g, 'cones', { x: 49, z: -175, rotY: Math.PI / 2 });
    props.add(g, 'cones', { x: 49, z: -129, rotY: Math.PI / 2 });
    props.add(g, 'crates', { x: 44, z: -150, rotY: 0.25 });
    props.add(g, 'barrels', { x: 44, z: -140, rotY: 0.15 });
    props.add(g, 'pallets', { x: 44, z: -177, rotY: -0.2 });
    props.add(g, 'bench', { x: 45, z: -125, rotY: Math.PI / 2 });
  }

  private makeValets() {
    for (let i = 0; i < 4; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', female, () => 0.25 + i * 0.09));
      m.object.position.set(PED_X, 0, SPOTS[i].z);
      m.object.rotation.y = Math.PI / 2;
      m.object.visible = false; // run only
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.runGroup.add(m.object);
      this.valets[i].model = m;
    }
  }

  busy(): boolean { return this.active || this.getaway.on; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.index = 0;
    this.unlocked = 0;
    this.alarmAcc = 0;
    this.lastAlarmShown = -1;
    for (const v of this.valets) { v.stage = 0; v.alarmLeft = 0; if (v.model) v.model.object.visible = true; }
    this.runGroup.visible = true;
    this.frontRing.setVisible(false);
    this.spawnCars();
    this.ring.set(SPOTS[0].x, 0.06, SPOTS[0].z, 2.2);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.keyOrb.set(PED_X, 1.4, SPOTS[0].z);
    this.keyOrb.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'key-ring-heist', text: 'Steal 4 valet key rings and unlock their cars, then get away' });
    this.game.hud.toast('KEY RING HEIST', 'Snatch the ring, then unlock before the alarm trips');
  }

  private spawnCars() {
    for (let i = 0; i < 4; i++) {
      const v = this.valets[i];
      if (v.car || v.fallback) continue;
      const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
      if (typeof this.game.spawnVehicle === 'function' && Array.isArray((this.game as any).vehicles)) {
        const car = this.game.spawnVehicle(kind, new THREE.Vector3(SPOTS[i].x, 0.9, SPOTS[i].z), 0, COLORS[i]);
        if (car) { v.car = car; car.input.handbrake = true; continue; }
      }
      const geo = new THREE.BoxGeometry(1.8, 0.85, 4.2);
      const mesh = new THREE.Mesh(geo, mats.std({ color: COLORS[i], roughness: 0.35, metalness: 0.5 }));
      mesh.position.set(SPOTS[i].x, 0.55, SPOTS[i].z);
      mesh.castShadow = false;
      this.group.add(mesh);
      v.fallback = mesh; v.fallbackGeo = geo; this.fallbackGeos.push(geo);
    }
  }

  private clearCars() {
    for (const v of this.valets) {
      if (v.car && !v.car.destroyed && this.game.player.vehicle !== v.car) this.game.removeVehicle(v.car);
      v.car = null;
      if (v.fallback) { this.group.remove(v.fallback); v.fallback = null; }
      v.fallbackGeo = null;
    }
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
  }

  private steal(i: number) {
    const v = this.valets[i];
    if (!this.active || v.stage !== 0) return;
    v.stage = 1;
    v.alarmLeft = ALARM_WINDOW;
    this.lastAlarmShown = -1;
    if (v.model) v.model.play('hit', 0, true);
    this.keyOrb.setVisible(false);
    this.ring.set(SPOTS[i].x, 0.06, SPOTS[i].z, 2.6);
    this.ring.setColor(0xffc833);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.game.hud.toast('KEY RING STOLEN', `Unlock the car in ${ALARM_WINDOW} seconds`);
  }

  private unlock(i: number) {
    const v = this.valets[i];
    if (!this.active || v.stage !== 1) return;
    v.stage = 2;
    this.unlocked++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'key ring unlock' });
    this.game.hud.toast('CAR UNLOCKED', `+${PAY.job} dollars - drive it clean`);
    if (v.model) v.model.play('idle', 0);
    if (this.unlocked >= 4) {
      if (!this.getaway.on) {
        this.ring.setVisible(false);
        this.keyOrb.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.end(true, 'All four cars unlocked'), () => this.end(false, 'The getaway failed'));
      }
      return;
    }
    this.index = this.unlocked;
    const next = this.index;
    this.ring.set(SPOTS[next].x, 0.06, SPOTS[next].z, 2.2);
    this.ring.setColor(0xffd23f);
    this.keyOrb.set(PED_X, 1.4, SPOTS[next].z);
    this.keyOrb.setVisible(true);
  }

  private alarmTrip(i: number) {
    const v = this.valets[i];
    if (v.stage !== 1) return;
    v.stage = 0;
    v.alarmLeft = 0;
    this.timeLeft -= 10;
    try { this.game.wanted?.addHeat(15); } catch { /* wanted not ready */ }
    if (v.model) v.model.play('idle', 0);
    this.ring.setColor(0xffd23f);
    this.keyOrb.set(PED_X, 1.4, SPOTS[i].z);
    this.keyOrb.setVisible(true);
    this.game.hud.toast('ALARM TRIPPED', '-10 seconds, +15 heat - ring returned');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.runGroup.visible = false;
    this.frontRing.setVisible(true);
    for (const v of this.valets) if (v.model) v.model.object.visible = false;
    this.ring.setVisible(false);
    this.keyOrb.setVisible(false);
    this.clearCars();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'key ring heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'key-ring-heist' });
      this.game.hud.toast('HEIST COMPLETE', `+${PAY.heist} dollars for all four cars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'key-ring-heist' });
      this.game.hud.toast('HEIST FAILED', why);
    }
    this.setHud('');
  }

  stop() { this.getaway.stop(); this.end(false, 'Called off'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const atDesk = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (open && onFoot && atDesk) {
        (this.game as any).interact?.offer({
          id: 'key-ring-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start key ring heist - ${PAY.heist} dollars if all four open, then get away`,
          act: () => this.start(),
        });
      }
      this.setHud(atDesk && open ? 'KEY RING HEIST - steal 4 rings, beat the alarms' : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }

    const v = this.valets[this.index];
    const spot = SPOTS[this.index];
    this.blip.x = spot.x; this.blip.z = spot.z;
    this.game.frameBlips.push(this.blip);

    if (onFoot) {
      if (v.stage === 0) {
        if ((p.x - PED_X) ** 2 + (p.z - spot.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'key-ring-steal', x: PED_X, y: 1, z: spot.z, r: 4, priority: 5, hold: 1.2,
            label: `Steal key ring ${this.unlocked + 1} of 4 from the valet`,
            act: () => this.steal(this.index),
          });
        }
      } else if (v.stage === 1) {
        if ((p.x - spot.x) ** 2 + (p.z - spot.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: 'key-ring-unlock', x: spot.x, y: 1, z: spot.z, r: 4, priority: 5, hold: 1.0,
            label: `Unlock the car - ${Math.ceil(v.alarmLeft)}s before the alarm trips`,
            act: () => this.unlock(this.index),
          });
        }
      }
    }

    // 1 Hz alarm check: pattern tightens each second; trip resets the valet.
    this.alarmAcc += d;
    if (this.alarmAcc >= 1) {
      this.alarmAcc = 0;
      if (v.stage === 1) {
        v.alarmLeft--;
        if (v.alarmLeft <= 0) this.alarmTrip(this.index);
        else {
          const shown = v.alarmLeft;
          if (shown !== this.lastAlarmShown) {
            this.lastAlarmShown = shown;
            this.ring.setColor(v.alarmLeft > 10 ? 0xffc833 : v.alarmLeft > 5 ? 0xff8833 : 0xff3322);
          }
        }
      }
    }

    const camNear = cam.x - CX, camZ = cam.z - CZ;
    if (camNear * camNear + camZ * camZ < 120 * 120) {
      for (const vv of this.valets) if (vv.model) vv.model.update(d);
    }
    const alarmTxt = v.stage === 1 ? ` - alarm ${Math.ceil(v.alarmLeft)}s` : '';
    this.setHud(`KEYS ${this.unlocked}/4 - ${Math.ceil(this.timeLeft)}s${alarmTxt} - ${Math.round(Math.hypot(p.x - spot.x, p.z - spot.z))}m`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      unlocked: this.unlocked,
      index: this.index,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      cars: this.valets.filter((v) => v.car || v.fallback).length,
      valets: this.valets.filter((v) => v.model).length,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.clearCars();
    for (const v of this.valets) if (v.model) this.runGroup.remove(v.model.object);
    this.valets.length = 0;
    this.frontRing?.remove();
    this.ring?.remove();
    this.keyOrb?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).keyRingHeist;
  }
}
