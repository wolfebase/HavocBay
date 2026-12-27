/**
 * S2744 - Quay Apron Delivery Crash: the pallet keeps rolling. The parcel is
 * the prize - a courier ped on a real bike wipes out on the (-560, 300)
 * quay apron and two parcels roll along the apron, so you chase the
 * parcel, not the courier. Join the recovery and beat him to a parcel for
 * PAY.job; the second parcel pays double. Reach the courier first and it
 * is only PAY.petty. Crashes start on their own, 09:00-20:00, 90-150 s
 * apart, lasting 60-90 s. Everything happens on the east strip,
 * x -519..-505, z 332..362 (at rest only the CRASH sign and one ring;
 * lamp, barriers, cones, courier and bike are run only).
 * Perf: 1 ped, 1 bike, 2 inst markers, recovery check 10 Hz, camera
 * > 300 m returns early. Show spot: -505,2,350,12,-517,1,350.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Bike, BIKE_SPECS } from '../entities/Bike';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -517, CZ = 350, NEAR = 300;
const BOUNDS = { xMin: -519, xMax: -505, zMin: 332, zMax: 362 };
const JOIN_R2 = 49, GRAB_R2 = 2.89, COURIER_R2 = 2.25, MEET_R2 = 3.24;

interface Parcel { x: number; z: number; vx: number; vz: number; idx: number; active: boolean; takenBy: '' | 'player' | 'courier'; tumble: number; h: InstHandle; }

export class QuayApronDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // lamp, barriers, cones: visible only during a crash
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 9 };
  private ped: CharacterModel | null = null;
  private bike: Bike | null = null;
  private parcels: Parcel[] = [];
  private active = false;
  private joined = false;
  private got = 0;
  private left = 0;
  private nextCrash = 15;
  private checkAcc = 0;
  private stunned = 0;
  private cx = CX; private cz = CZ; private yaw = -Math.PI / 2;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).quayApronDeliveryCrash = this;
    this.group.name = 'quay-apron-delivery-crash';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.runGroup, 'lamp', { x: CX + 6, z: CZ - 8 });
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'CRASH', color: 0xffb03a });
    props.add(this.runGroup, 'barrier', { x: CX + 8, z: CZ - 12, rotY: 0.3, color: 0xffb03a });
    props.add(this.runGroup, 'barrier', { x: CX + 8, z: CZ + 12, rotY: -0.2, color: 0xffb03a });
    props.add(this.runGroup, 'cones', { x: CX + 10, z: CZ + 6, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffb03a, owner: this.group });
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false, () => 0.41));
      this.ped.object.position.set(CX, 0, CZ);
      this.ped.object.visible = false;
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endCrash(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'quaydelivery', name: 'DELIVERY CRASH', glyph: 'D', bg: '#ffb03a',
        rows: () => [{ t: 'Quay delivery crash', s: this.active ? (this.joined ? 'Beat the courier to the parcels' : 'A courier wiped out - join the recovery') : 'Crashes 09:00-20:00 - first parcel pays job, second pays double', c: '#ffb03a' }],
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, joined: this.joined, got: this.got,
      left: this.active ? Math.ceil(this.left) : 0, nextCrash: Math.round(this.nextCrash),
      parcels: this.parcels.map((p) => ({ x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, active: p.active, takenBy: p.takenBy })),
      courier: [Math.round(this.cx * 10) / 10, Math.round(this.cz * 10) / 10], bike: !!this.bike,
    };
  }

  start() { if (!this.active && !this.disposed) this.startCrash(); }
  stop() { if (this.active) this.endCrash(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private startCrash() {
    this.active = true; this.joined = false; this.got = 0;
    this.left = 60 + Math.random() * 30;
    this.checkAcc = 0; this.stunned = 1.2;
    this.cx = CX + 0.8; this.cz = CZ - 0.2; this.yaw = -Math.PI / 2;
    this.spawnBike();
    if (this.ped) { this.ped.object.visible = true; this.ped.object.position.set(this.cx, 0, this.cz); this.ped.object.rotation.y = this.yaw; }
    this.parcels = [];
    const mk = (vx: number, vz: number) => {
      const h = inst.add('box', { x: CX, y: 0.35, z: CZ, sx: 0.7, sy: 0.45, sz: 0.55, color: this.parcels.length === 0 ? 0xffb03a : 0x2fd8ff, owner: this.group });
      this.parcels.push({ x: CX, z: CZ, vx, vz, idx: this.parcels.length, active: true, takenBy: '', tumble: Math.random() * 3, h });
    };
    mk(0.9, 5.2);   // rolls north along the apron
    mk(-0.7, -4.6); // rolls south along the apron
    this.runGroup.visible = true;
    this.ring.set(CX, 0.06, CZ, 2.5); this.ring.setVisible(true);
    this.game.bus.emit('toast', { big: 'COURIER DOWN!', small: 'Parcels rolling down the apron - beat him to them' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/crash_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-apron-delivery-crash', text: 'Beat the courier to the parcels' });
  }

  private spawnBike() {
    const bikes = (this.game as any).bikes;
    if (!bikes || !Array.isArray(bikes.bikes)) return;
    try {
      const b = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(CX, 0.18, CZ - 1), -Math.PI / 2, 0xffb03a);
      bikes.bikes.push(b);
      this.bike = b;
      b.crashT = 3.5;
      b.body.setLinvel({ x: -2, y: 1.2, z: -4 }, true);
      b.body.setAngvel({ x: 0.4, y: 0, z: 2.2 }, true);
    } catch { this.bike = null; }
  }

  private join() {
    if (!this.active || this.joined) return;
    this.joined = true;
    this.game.hud.toast('RECOVERY JOINED', 'Reach a parcel before the courier does');
  }

  private collect(p: Parcel, by: 'player' | 'courier') {
    p.active = false; p.takenBy = by; p.h.setVisible(false);
    if (by === 'player') {
      this.got++;
      const pay = p.idx === 0 ? PAY.job : PAY.job * 2;
      this.game.bus.emit('cash', { amount: pay, reason: 'quay delivery crash parcel' });
      this.game.hud.toast(p.idx === 0 ? 'PARCEL BEATEN!' : 'SECOND PARCEL!', `+${pay} dollars - courier lost it`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } else {
      this.game.hud.toast('COURIER GOT IT', 'That parcel is gone');
    }
    if (this.parcels.every((q) => !q.active)) this.endCrash(true);
  }

  private endCrash(done: boolean) {
    if (!this.active) return;
    this.active = false; this.joined = false;
    for (const p of this.parcels) p.h.remove();
    this.parcels.length = 0;
    this.runGroup.visible = false;
    this.ring.set(CX, 0.06, CZ, 2.5); this.ring.setVisible(true);
    if (this.ped) this.ped.object.visible = false;
    this.removeBike();
    if (done) this.game.bus.emit('mission', { kind: this.got > 0 ? 'pass' : 'fail', id: 'quay-apron-delivery-crash' });
    else if (this.got > 0) this.game.bus.emit('mission', { kind: 'pass', id: 'quay-apron-delivery-crash' });
    this.nextCrash = 90 + Math.random() * 60;
    this.setHud('');
  }

  private removeBike() {
    if (!this.bike) return;
    const b = this.bike; this.bike = null;
    const bikes = (this.game as any).bikes;
    try {
      if (bikes?.active === b && typeof bikes.dismount === 'function') bikes.dismount(false, 0);
      if (Array.isArray(bikes?.bikes)) { const i = bikes.bikes.indexOf(b); if (i >= 0) bikes.bikes.splice(i, 1); }
      if (!b.destroyed) b.dispose();
    } catch { /* already gone */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (!this.active) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 9 && h < 20) {
        this.nextCrash -= d;
        if (this.nextCrash <= 0) this.startCrash();
      }
      this.setHud('');
      return;
    }
    if (this.bike) { try { this.bike.sync(); } catch { /* gone */ } }
    this.game.frameBlips.push(this.blip);
    this.left -= d;
    if (this.left <= 0) { this.endCrash(false); return; }
    for (const p of this.parcels) {
      if (!p.active) continue;
      const sp = Math.hypot(p.vx, p.vz);
      if (sp > 0.05) {
        const dec = Math.min(sp, 1.4 * d);
        p.vx -= (p.vx / sp) * dec; p.vz -= (p.vz / sp) * dec;
        p.x += p.vx * d; p.z += p.vz * d;
        p.x = Math.max(BOUNDS.xMin, Math.min(BOUNDS.xMax, p.x));
        p.z = Math.max(BOUNDS.zMin, Math.min(BOUNDS.zMax, p.z));
        p.tumble += d * 5;
        p.h.setTRS(p.x, 0.35 + Math.abs(Math.sin(this.game.time * 9 + p.idx * 2)) * 0.15, p.z, 0.7, 0.45, 0.55, p.tumble);
      } else if (p.vx !== 0 || p.vz !== 0) { p.vx = 0; p.vz = 0; p.h.setTRS(p.x, 0.35, p.z, 0.7, 0.45, 0.55, p.tumble); }
    }
    this.stunned -= d;
    let speed = 0;
    if (this.stunned <= 0) {
      const target = this.parcels.find((p) => p.active);
      if (target) {
        const dx = target.x - this.cx, dz = target.z - this.cz;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.05) { speed = 3.2; this.yaw = Math.atan2(dx, dz); this.cx += (dx / dist) * speed * d; this.cz += (dz / dist) * speed * d; }
        this.cx = Math.max(BOUNDS.xMin, Math.min(BOUNDS.xMax, this.cx));
        this.cz = Math.max(BOUNDS.zMin, Math.min(BOUNDS.zMax, this.cz));
      }
    }
    if (this.ped) {
      this.ped.object.position.set(this.cx, 0, this.cz);
      this.ped.object.rotation.y = this.yaw;
      if (this.stunned > 0) this.ped.play('idle', 0.1);
      else this.ped.locomote(speed, 0.15);
      this.ped.update(d);
    }
    const pp = this.game.player.position;
    if (!this.joined && !this.game.player.vehicle && !this.game.dead && (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < JOIN_R2) {
      (this.game as any).interact?.offer({
        id: 'quay-apron-delivery-crash-join', x: CX, y: 1, z: CZ, r: 7, priority: 4,
        label: `Join recovery - first parcel ${PAY.job} dollars, second double`,
        act: () => this.join(),
      });
    }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.joined) {
        for (const p of this.parcels) {
          if (!p.active) continue;
          if ((pp.x - p.x) ** 2 + (pp.z - p.z) ** 2 < GRAB_R2) { this.collect(p, 'player'); break; }
          if ((this.cx - p.x) ** 2 + (this.cz - p.z) ** 2 < COURIER_R2) { this.collect(p, 'courier'); break; }
        }
        if (this.active && this.got === 0 && (pp.x - this.cx) ** 2 + (pp.z - this.cz) ** 2 < MEET_R2) {
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'helped courier recover' });
          this.game.hud.toast('COURIER FIRST', `Only ${PAY.petty} dollars - reach a parcel next time`);
          this.endCrash(false);
          return;
        }
      } else {
        for (const p of this.parcels) {
          if (p.active && (this.cx - p.x) ** 2 + (this.cz - p.z) ** 2 < COURIER_R2) { this.collect(p, 'courier'); break; }
        }
      }
    }
    let pl = 0; for (const p of this.parcels) if (p.active) pl++;
    this.setHud(this.joined
      ? `DELIVERY CRASH - ${pl} parcel${pl === 1 ? '' : 's'} left - ${Math.ceil(this.left)}s`
      : `DELIVERY CRASH - join the recovery - ${Math.ceil(this.left)}s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const p of this.parcels) p.h.remove();
    this.parcels.length = 0;
    this.ring.remove();
    this.removeBike();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).quayApronDeliveryCrash;
  }
}
