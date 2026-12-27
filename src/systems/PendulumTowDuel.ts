import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from '../systems/Bank';

const CX = 95, CZ = -123;
const PAD_X = 95, PAD_Z = -123;
const NEAR = 300;
const CABLE_LEN = 6.5;
const ROUND_SECS = 300;
const BAY_X = 95; // kerb bay: 13 m off the x = 82 street, parallel (yaw PI)
const DONOR_SPOTS = [
  { x: BAY_X, z: -128, c: 0xd12c2c },
  { x: BAY_X, z: -140, c: 0x2a6fd8 },
  { x: BAY_X, z: -152, c: 0x2e9e5b },
];
const DONOR_KINDS = ['sedan', 'suv', 'van', 'muscle', 'taxi'];

const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _anchor = new THREE.Vector3();
const _load = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _q = new THREE.Quaternion();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n === 0 ? g : g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

interface Donor { v: Vehicle; stealT: number; spot: number; }

export class PendulumTowDuel implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private cable: THREE.Mesh;
  private cableMat = mats.uniqueBasic({ color: 0xffd23f });
  private padRing: InstHandle;
  private yardRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: PAD_X, z: PAD_Z, color: '#ffd23f', size: 10 };
  private towTruck: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private donors: Donor[] = [];
  private hooked: Donor | null = null;
  private a1 = 0; private a1v = 0; private a2 = 0; private a2v = 0;
  private prevA1 = 0; private prevA2 = 0;
  private momentum = 0; private isPeak = false; private isSlack = false; private pullCd = 0; private ringState = -1;
  private lean = 0; private leanWarned = false; private swingDrops = 0;
  private prevSpeed = 0;
  private cleanDrops = 0;
  private roundStart = -1;
  private gigPaid = false;
  private lastAction = 0;
  private hzAcc = 0;
  private spawnTried = false;
  private tension = 0;

  constructor(private game: Game) {
    (game as any).pendulumTowDuel = this;
    this.group.name = 'pendulum-tow-duel';
    game.gfx.scene.add(this.group);
    this.buildPad();
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1, 6), this.cableMat);
    this.cable.castShadow = false;
    this.cable.visible = false;
    this.cable.userData.noBatch = true;
    this.group.add(this.cable);
    this.padRing = inst.add('ring', { x: PAD_X, y: 0.06, z: PAD_Z, scale: 4, color: 0xffd23f, owner: this.group });
    this.yardRing = inst.add('ring', { x: BAY_X, y: 0.06, z: CZ + 14, scale: 6, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildPad() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(8, 0.3, 6, PAD_X, 0.15, PAD_Z, 0x3a3f47));
    parts.push(box(8.4, 0.12, 0.5, PAD_X, 0.32, PAD_Z - 3.1, 0xffd23f));
    parts.push(box(8.4, 0.12, 0.5, PAD_X, 0.32, PAD_Z + 3.1, 0xffd23f));
    parts.push(box(0.5, 0.12, 6.4, PAD_X - 4.1, 0.32, PAD_Z, 0xffd23f));
    parts.push(box(0.5, 0.12, 6.4, PAD_X + 4.1, 0.32, PAD_Z, 0xffd23f));
    parts.push(box(0.4, 2.4, 0.4, PAD_X - 3.6, 1.2, PAD_Z - 2.6, 0x8a5a3a));
    parts.push(box(0.4, 2.4, 0.4, PAD_X + 3.6, 1.2, PAD_Z - 2.6, 0x8a5a3a));
    parts.push(box(7.6, 0.25, 0.4, PAD_X, 2.5, PAD_Z - 2.6, 0xffd23f));
    for (const g of parts) g.deleteAttribute('normal');
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private towKind(): string {
    if (this.game.feature('TowFleet')) return 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck';
    return 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
  }

  private spawnTrucks() {
    const kind = this.towKind();
    if (!this.towTruck) {
      this.towTruck = this.game.spawnVehicle(kind, new THREE.Vector3(BAY_X, 0.9, CZ + 8), Math.PI, 0xffd23f);
      this.towTruck.input.handbrake = true;
    }
    if (!this.rival) {
      this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(BAY_X, 0.9, CZ + 20), Math.PI, 0x2a6fd8);
      this.rival.input.handbrake = true;
    }
  }

  private spawnDonor(spot: number) {
    const s = DONOR_SPOTS[spot % DONOR_SPOTS.length];
    const kind = DONOR_KINDS[spot % DONOR_KINDS.length];
    if (!(kind in VEHICLE_SPECS)) return;
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(s.x, 0.9, s.z), Math.PI, s.c);
    v.input.handbrake = true;
    this.donors.push({ v, stealT: 75, spot });
  }

  private ensureSpawn() {
    if (this.spawnTried) return;
    this.spawnTried = true;
    this.spawnTrucks();
    for (let i = 0; i < 3; i++) this.spawnDonor(i);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 20;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private hook(d: Donor) {
    if (this.hooked || this.disposed) return;
    this.hooked = d;
    this.a1 = 0.25; this.a1v = 0; this.a2 = -0.15; this.a2v = 0;
    this.prevA1 = this.a1; this.prevA2 = this.a2;
    this.momentum = 0; this.isPeak = false; this.isSlack = true; this.ringState = -1;
    this.lean = 0; this.leanWarned = false;
    this.prevSpeed = 0;
    this.lastAction = this.game.time;
    if (this.roundStart < 0) { this.roundStart = this.game.time; this.cleanDrops = 0; this.gigPaid = false; this.swingDrops = 0; }
    d.v.input.throttle = 0; d.v.input.steer = 0; d.v.input.handbrake = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
    this.game.hud.toast('HOOKED', 'Drive to the flatbed - settle the swing, then drop');
  }

  private unhookMiss() {
    if (!this.hooked) return;
    const d = this.hooked;
    this.hooked = null;
    this.cable.visible = false;
    this.ringState = -1; this.padRing.setColor(0xffd23f);
    if (!d.v.destroyed) d.v.body.setTranslation({ x: _load.x, y: 0.9, z: _load.z }, true);
    d.stealT = 75;
  }

  private dropLoad() {
    if (!this.hooked) return;
    const d = this.hooked;
    this.hooked = null;
    this.cable.visible = false;
    this.momentum = 0; this.isPeak = false; this.isSlack = true; this.ringState = -1;
    this.lean = 0; this.leanWarned = false; this.tension = 0; this.swingDrops++;
    this.padRing.setColor(0xffd23f);
    if (!d.v.destroyed) d.v.body.setTranslation({ x: _load.x, y: 0.9, z: _load.z }, true);
    d.stealT = 75;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: this.game.player.position });
    this.game.hud.toast('LOAD DROPPED', 'Swing went past 1 - tow in arcs and brake the swing');
  }

  private drop() {
    if (!this.hooked) return;
    const d = this.hooked;
    this.hooked = null;
    this.cable.visible = false;
    this.momentum = 0; this.isPeak = false; this.isSlack = true; this.ringState = -1; this.padRing.setColor(0xffd23f);
    this.lastAction = this.game.time;
    const dx = _load.x - PAD_X, dz = _load.z - PAD_Z;
    const dist = Math.hypot(dx, dz);
    const swing = this.lean;
    this.lean = 0; this.leanWarned = false;
    this.tension = 0;
    if (dist < 2.0 && swing < 0.45) {
      this.cleanDrops++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean tow drop' });
      this.game.hud.toast('CLEAN DROP', `+${PAY.petty} dollars`);
      this.removeDonor(d);
      this.checkGig();
    } else if (dist < 3.2) {
      const half = Math.floor(PAY.petty / 2);
      this.game.bus.emit('cash', { amount: half, reason: 'wobbly tow drop' });
      this.game.hud.toast('WOBBLY DROP', `+${half} dollars - settle the swing next time`);
      this.removeDonor(d);
      this.checkGig();
    } else if (dist < 4.5) {
      this.game.wanted.addHeat(25);
      this.game.hud.toast('EDGE CLIP', 'Flatbed damaged - wanted heat up');
      this.removeDonor(d);
    } else {
      this.game.hud.toast('MISSED THE FLATBED', 'The load stayed on the ground');
      if (!d.v.destroyed) d.v.body.setTranslation({ x: _load.x, y: 0.9, z: _load.z }, true);
      d.stealT = 75;
    }
  }

  private pull() {
    if (!this.hooked || this.pullCd > 0 || this.disposed) return;
    this.pullCd = 0.6;
    this.lastAction = this.game.time;
    const d = this.hooked;
    const dist = Math.hypot(_load.x - PAD_X, _load.z - PAD_Z);
    if (this.isSlack) {
      this.momentum = 0; this.a1v *= 0.3; this.a2v *= 0.3; this.a1 *= 0.7; this.a2 *= 0.7;
      this.game.hud.toast('SLACK CABLE', 'The pull broke - build momentum first');
      return;
    }
    if (this.isPeak && this.momentum >= 0.6 && dist < 5) {
      const d2 = this.hooked; this.hooked = null; this.cable.visible = false;
      this.momentum = 0; this.cleanDrops++;
      const pay = PAY.job * 2;
      this.game.bus.emit('cash', { amount: pay, reason: 'peak pendulum pull' });
      this.game.hud.toast('PEAK PULL', `Momentum cashed - +${pay} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: this.game.player.position });
      if (d2) { this.removeDonor(d2); this.checkGig(); }
      return;
    }
    if (this.isPeak && this.momentum >= 0.6) {
      this.a1v += Math.sign(this.a1 || 1) * 0.35; this.a2v += Math.sign(this.a2 || 1) * 0.35;
      this.game.hud.toast('PEAK PULL', 'Swing is growing - drive to the flatbed and pull again');
      return;
    }
    if (this.isPeak) {
      this.momentum *= 0.5; this.a1v *= 0.6; this.a2v *= 0.6;
      this.game.hud.toast('PEAK, NO MOMENTUM', 'Pulling harder does nothing - let the swing build');
      return;
    }
    this.momentum *= 0.6; this.a1v *= 0.7; this.a2v *= 0.7;
    this.game.hud.toast('OFF-PEAK PULL', 'Slack ate the pull - wait for the peak');
  }

  private checkGig() {
    if (this.gigPaid || this.cleanDrops < 3 || this.roundStart < 0) return;
    if (this.game.time - this.roundStart > ROUND_SECS) return;
    this.gigPaid = true;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'three clean tow drops' });
    this.game.hud.toast('TOW DUEL WON', `Three clean drops - +${PAY.gig} dollars`);
    this.roundStart = -1;
  }

  private removeDonor(d: Donor) {
    const i = this.donors.indexOf(d);
    if (i >= 0) this.donors.splice(i, 1);
    if (!d.v.destroyed && this.game.player.vehicle !== d.v) this.game.removeVehicle(d.v);
    this.spawnDonor(this.donors.length + Math.floor(Math.random() * 3));
  }

  private rivalCheck() {
    if (!this.open() || this.hooked) return;
    for (let i = this.donors.length - 1; i >= 0; i--) {
      const d = this.donors[i];
      d.stealT -= 1;
      if (d.stealT > 0) continue;
      this.game.hud.toast('RIVAL HOOKED IT', 'The rival driver beat you to that car');
      const spot = d.spot;
      const idx = this.donors.indexOf(d);
      if (idx >= 0) this.donors.splice(idx, 1);
      if (!d.v.destroyed && this.game.player.vehicle !== d.v) this.game.removeVehicle(d.v);
      this.spawnDonor(spot + 1);
      break;
    }
  }

  private stepSwing(d: number) {
    const truck = this.towTruck;
    if (!truck || !this.hooked || this.game.player.vehicle !== truck) { this.unhookMiss(); return; }
    const speedF = Math.min(Math.abs(truck.speed) / 8, 2);
    const accel = (truck.speed - this.prevSpeed) / Math.max(d, 0.001);
    this.prevSpeed = truck.speed;
    this.a1v += (-Math.sin(this.a1) * 2.4 - this.a1v * 0.35 + truck.input.steer * speedF * 1.7) * d;
    this.a2v += (-Math.sin(this.a2) * 2.4 - this.a2v * 0.35 - accel * 0.045 - truck.input.throttle * 0.15) * d;
    this.a1 += this.a1v * d;
    this.a2 += this.a2v * d;
    // Braking (or the handbrake) damps the swing: lift off and straighten to settle it.
    if (accel < -1.5 || truck.input.handbrake) { this.a1v *= Math.max(0, 1 - 2.2 * d); this.a2v *= Math.max(0, 1 - 2.2 * d); }
    // Lean: angle plus swing speed. Hard turns pump it past 1; arcs and braking keep it under.
    this.lean = Math.hypot(this.a1, this.a2) + Math.hypot(this.a1v, this.a2v) * 0.38;
    if (this.lean >= 0.75 && !this.leanWarned) { this.leanWarned = true; this.game.hud.toast('SWING HIGH', 'Brake and straighten - past 1 the load drops'); }
    if (this.lean < 0.5) this.leanWarned = false;
    // Each pass through the bottom banks momentum: the swing feeds itself.
    if (this.prevA1 !== 0 && Math.sign(this.a1) !== Math.sign(this.prevA1) && Math.abs(this.a1v) > 0.25) this.momentum = Math.min(1.5, this.momentum + 0.22 + Math.min(0.3, Math.abs(this.a1v) * 0.1));
    if (this.prevA2 !== 0 && Math.sign(this.a2) !== Math.sign(this.prevA2) && Math.abs(this.a2v) > 0.25) this.momentum = Math.min(1.5, this.momentum + 0.22 + Math.min(0.3, Math.abs(this.a2v) * 0.1));
    this.prevA1 = this.a1; this.prevA2 = this.a2;
    if (Math.abs(truck.speed) > 5) this.momentum = Math.min(1.5, this.momentum + d * 0.03);
    this.momentum = Math.max(0, this.momentum - d * 0.04);
    if (this.pullCd > 0) this.pullCd -= d;
    const yaw = truck.yaw;
    _f.set(Math.sin(yaw), 0, Math.cos(yaw));
    _r.set(Math.cos(yaw), 0, -Math.sin(yaw));
    _anchor.copy(truck.position).addScaledVector(_up, 2.3).addScaledVector(_f, -3.0);
    const lx = Math.sin(this.a1) * Math.cos(this.a2) * CABLE_LEN;
    const lz = Math.sin(this.a2) * CABLE_LEN;
    const ly = -Math.cos(this.a1) * Math.cos(this.a2) * CABLE_LEN;
    _load.copy(_anchor).addScaledVector(_r, lx).addScaledVector(_up, ly).addScaledVector(_f, lz);
    if (_load.y < 0.9) _load.y = 0.9;
    if (this.lean >= 1) { this.dropLoad(); return; }
    const dv = this.hooked.v;
    if (!dv.destroyed) {
      dv.body.setTranslation({ x: _load.x, y: _load.y, z: _load.z }, true);
      dv.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      dv.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      dv.input.throttle = 0; dv.input.steer = 0;
    }
    _dir.copy(_load).sub(_anchor);
    const len = _dir.length() || 1;
    _mid.copy(_anchor).addScaledVector(_dir, 0.5);
    this.cable.position.copy(_mid);
    this.cable.scale.set(1, len, 1);
    _dir.divideScalar(len);
    _q.setFromUnitVectors(_up, _dir);
    this.cable.quaternion.copy(_q);
    this.cable.visible = true;
    this.tension = Math.max(0, Math.min(1.5, 0.55 + Math.hypot(this.a1, this.a2) * 0.45 + Math.hypot(this.a1v, this.a2v) * 0.3 + speedF * 0.08));
    this.cableMat.color.setHSL(0.13 - this.tension * 0.07, 1, 0.55);
    const angleMag = Math.hypot(this.a1, this.a2), velMag = Math.hypot(this.a1v, this.a2v);
    this.isPeak = angleMag > 0.55 && velMag < 0.85;
    this.isSlack = this.tension < 0.6 || angleMag < 0.2 || this.momentum < 0.3;
    const ring = this.lean >= 0.75 ? 3 : this.isPeak ? 1 : this.isSlack ? 2 : 0;
    if (ring !== this.ringState) { this.ringState = ring; this.padRing.setColor(ring === 3 ? 0xff2222 : ring === 1 ? 0x3cdc5a : ring === 2 ? 0xff8800 : 0xffd23f); }
    const state = this.lean >= 0.75 ? ' - BRAKE THE SWING' : this.isPeak ? (this.momentum >= 0.6 ? ' PEAK! PULL NOW' : ' PEAK - NEED MOMENTUM') : this.isSlack ? ' SLACK' : '';
    this.setHud(`MOMENTUM ${Math.round(this.momentum * 100)}%  SWING ${this.lean.toFixed(2)}/1.00  CLEAN ${this.cleanDrops}/3${state}`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 90 * 90;
    if (playerNear) this.ensureSpawn();
    if (this.roundStart >= 0 && this.game.time - this.roundStart > ROUND_SECS && !this.gigPaid) {
      this.roundStart = -1; this.cleanDrops = 0;
      this.game.hud.toast('ROUND OVER', 'Three clean drops in 5 minutes next time');
    }
    this.hzAcc += dt;
    if (this.hzAcc >= 1) { this.hzAcc = 0; if (playerNear) this.rivalCheck(); }
    if (!this.open()) {
      this.setHud(this.hooked ? '' : 'TOW DUEL CLOSED 08:00-20:00');
      if (this.hooked) this.stepSwing(d);
      return;
    }
    if (this.hooked) {
      this.stepSwing(d);
    } else {
      this.cable.visible = false;
      this.setHud(playerNear ? `TOW DUEL - hook a donor car, tow in arcs, keep SWING under 1.00  CLEAN ${this.cleanDrops}/3` : '');
    }
    if (this.hooked) this.game.frameBlips.push(this.blip);
    else if (playerNear && this.donors.length) this.game.frameBlips.push(this.blip);
    if (!playerNear || this.game.dead) return;
    const inTow = this.game.player.vehicle && this.towTruck && this.game.player.vehicle === this.towTruck;
    if (!inTow) return;
    if (!this.hooked) {
      for (const dn of this.donors) {
        const dx = p.x - dn.v.position.x, dz = p.z - dn.v.position.z;
        if (dx * dx + dz * dz < 49) {
          (this.game as any).interact?.offer({
            id: 'pendulum-tow-hook', x: dn.v.position.x, y: 1.2, z: dn.v.position.z, r: 7, priority: 4,
            label: 'Hook donor car', hold: 1.5, vehicleOk: true, act: () => this.hook(dn),
          });
          break;
        }
      }
    } else if ((p.x - PAD_X) ** 2 + (p.z - PAD_Z) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'pendulum-tow-drop', x: PAD_X, y: 1.2, z: PAD_Z, r: 10, priority: 4,
        label: 'Drop on flatbed', hold: 1.2, vehicleOk: true, act: () => this.drop(),
      });
    }
    if (this.hooked && this.pullCd <= 0) {
      const bankable = this.isPeak && this.momentum >= 0.6;
      (this.game as any).interact?.offer({
        id: 'pendulum-tow-pull', x: _load.x, y: 1.2, z: _load.z, r: 9, priority: bankable ? 5 : 3, vehicleOk: true,
        label: bankable ? `PEAK PULL - bank ${PAY.job * 2} dollars` : this.isSlack ? 'Pull (slack - will break)' : 'Pull the load',
        act: () => this.pull(),
      });
    }
  }

  busy(): boolean { return this.hooked !== null; }

  debug() { return { active: this.hooked !== null || this.roundStart >= 0, visible: this.group.visible, hooked: this.hooked !== null, cleanDrops: this.cleanDrops, lean: Math.round(this.lean * 100) / 100, swingDrops: this.swingDrops, tension: Math.round(this.tension * 100), momentum: Math.round(this.momentum * 100), peak: this.isPeak, slack: this.isSlack }; }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.cable.geometry) m.geometry.dispose(); });
    this.cable.geometry.dispose();
    this.cableMat.dispose();
    this.padRing.remove();
    this.yardRing.remove();
    this.hud?.remove();
    this.hud = null;
    for (const dn of this.donors) if (!dn.v.destroyed && this.game.player.vehicle !== dn.v) this.game.removeVehicle(dn.v);
    this.donors.length = 0;
    if (this.hooked) this.hooked = null;
    if (this.towTruck && !this.towTruck.destroyed && this.game.player.vehicle !== this.towTruck) this.game.removeVehicle(this.towTruck);
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) this.game.removeVehicle(this.rival);
    this.towTruck = null; this.rival = null;
    delete (this.game as any).pendulumTowDuel;
  }
}
