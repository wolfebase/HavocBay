/**
 * S1947 Wheelie Wager. Keep the front wheel up, keep the pot.
 * The fun is a balance pot: a wheelie in the 20-35 degree band pays 2 dollars
 * per metre, and the rate doubles as one unbroken hold streaks past 20 s, so
 * you ride the edge instead of flooring it. A drop wipes the pot and costs
 * 10 s; staying over 45 degrees for 2 s wipes it too. Ride 120 band-metres
 * in 3 minutes (12:00-20:00) to bank PAY.gig plus the pot. Burnouts add heat.
 * Primary ride is a real Bike (game.bikes); any other vehicle falls back to
 * its body pitch, and game.spawnVehicle provides a car if no bike exists.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { BIKE_SPECS, Bike } from '../entities/Bike';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 82, CZ = 21;          // road line x = 82; z 21 is 21 m off every road line
const SX = 95, SZ = 21;          // start: 13 m off the road centre, on the sidewalk (z -20, x +2 from the old spot)
const NEAR = 300;
const GOAL_M = 120, RUN_S = 180, OPEN_H = 12, CLOSE_H = 20;
const BAND_LO = 20, BAND_HI = 35, DROP_DEG = 12, OVER_DEG = 45;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _f = new THREE.Vector3();
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export class WheelieWager implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private cones: InstBatch | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private dist = 0;            // band metres ridden
  private pot = 0;
  private timeLeft = RUN_S;
  private holdStreak = 0;      // unbroken in-band seconds
  private wasHigh = false;     // pitch >= BAND_LO on the last sample
  private overT = 0;           // seconds spent over OVER_DEG
  private overArmed = true;
  private burnT = 0;
  private heatCd = 0;
  private sampleAcc = 0;
  private everRode = false;
  private waitT = 0;           // time spent active with no ride yet
  private angle = 0;           // last sampled pitch, degrees
  private drops = 0;
  private myBike: Bike | null = null;
  private myVehicle: Vehicle | null = null;
  private arch: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).wheelieWager = this;
    this.group.name = 'wheelie-wager';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'WIPED OUT'); });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // One merged vertex-coloured mesh: foot plate, mounting block and a painted
    // band marker on the sidewalk, so the start reads from the road.
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      parts.push(tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex).translate(x, y, z));
    };
    box(6.4, 0.12, 3.2, SX, 0.06, SZ, 0x3a3f46);        // dark plate under the ring
    box(1.6, 0.22, 1.6, SX, 0.11, SZ - 2.2, 0xd8322a);  // mounting block
    box(0.5, 0.5, 0.5, SX - 2.4, 0.25, SZ + 1.2, 0x2fd8ff);
    box(0.5, 0.5, 0.5, SX + 2.4, 0.25, SZ + 1.2, 0x2fd8ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const arch = props.add(this.group, 'gantry', { x: CX, z: CZ, text: 'WHEELIE WAGER', color: 0xffd23f });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: CX + 12, z: SZ, rotY: -Math.PI / 2, text: 'WHEELIE WAGER', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 3, z: SZ + 3 });
    props.add(this.group, 'crates', { x: SX + 3.4, z: SZ - 3.2, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: SX - 3.2, z: SZ - 3.2, rotY: -0.25 });
    // One cone batch down the sidewalk line (x = 91.8), clear of the lanes.
    this.cones = inst.batch(prop('coneUnit'), 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.62, 0.38), color: 0xf0621c });
    for (let i = 0; i < 9; i++) {
      _m.makeTranslation(SX - 3.2, 0, SZ - 6 + i * 1.5);
      this.cones.setMatrixAt(i, _m);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, dist: Math.round(this.dist), pot: Math.round(this.pot), angle: Math.round(this.angle), timeLeft: Math.ceil(this.timeLeft), drops: this.drops, hour: Math.floor(this.game.gfx.timeOfDay) };
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('WHEELIE WAGER CLOSED', 'Open 12:00-20:00'); return; }
    const bikes = (this.game as any).bikes as { bikes?: Bike[]; active?: Bike | null } | undefined;
    if (!bikes?.active && !this.game.player.vehicle) {
      if (bikes && Array.isArray(bikes.bikes)) {
        try {
          const b = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(SX, 0.18, SZ), 0, 0xffd23f);
          bikes.bikes.push(b); this.myBike = b;
        } catch { this.myBike = null; }
      }
      if (!this.myBike) {
        try {
          const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
          this.myVehicle = this.game.spawnVehicle(kind, new THREE.Vector3(SX, 0.9, SZ), 0, 0xffd23f);
        } catch { this.myVehicle = null; }
      }
    }
    this.active = true; this.dist = 0; this.pot = 0; this.timeLeft = RUN_S;
    this.holdStreak = 0; this.wasHigh = false; this.overT = 0; this.overArmed = true;
    this.burnT = 0; this.heatCd = 0; this.sampleAcc = 0; this.drops = 0; this.angle = 0;
    this.everRode = !!(bikes?.active || this.game.player.vehicle);
    this.waitT = 0;
    if (this.arch) this.arch.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'wheelie-wager', text: 'Hold 20-35 degrees for 120 m in 3 minutes' });
    this.game.hud.toast('WHEELIE WAGER', 'Front wheel up: 20 to 35 degrees pays. Over 45 wipes the pot.');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() { if (this.active) this.finish(false, 'WAGER STOPPED'); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    if (win) {
      const total = PAY.gig + Math.round(this.pot);
      this.game.bus.emit('cash', { amount: total, reason: 'wheelie wager' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wheelie-wager' });
      this.game.hud.toast('WHEELIE WAGER WON', `+${total} dollars - ${PAY.gig} gig plus ${Math.round(this.pot)} pot`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wheelie-wager' });
      if (this.pot > 0 || this.dist > 0) this.game.hud.toast('WHEELIE WAGER FAILED', why);
    }
    this.setHud('');
    this.clearOwnedRide();
    if (this.ring) this.ring.setColor(0xffd23f);
  }

  private clearOwnedRide() {
    if (this.myBike) {
      const b = this.myBike; this.myBike = null;
      const bikes = (this.game as any).bikes as { bikes?: Bike[]; active?: Bike | null; dismount?: (t: boolean, h: number) => void } | undefined;
      try { if (bikes?.active === b && typeof bikes.dismount === 'function') bikes.dismount(false, 0); } catch { /* already off */ }
      try {
        if (Array.isArray(bikes?.bikes)) { const i = bikes.bikes.indexOf(b); if (i >= 0) bikes.bikes.splice(i, 1); }
        this.game.gfx.scene.remove(b.mesh);
        this.game.world.removeRigidBody(b.body);
      } catch { /* already gone */ }
    }
    if (this.myVehicle) {
      const v = this.myVehicle; this.myVehicle = null;
      try { if (this.game.player.vehicle !== v && !v.destroyed && this.game.vehicles.includes(v)) this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  private ride(): any {
    const b = (this.game as any).bikes?.active as Bike | undefined;
    if (b) return b;
    return this.game.player.vehicle ?? null;
  }

  private pitchDeg(r: any): number {
    if (typeof r.pitch === 'number' && Number.isFinite(r.pitch)) return r.pitch * 180 / Math.PI;
    try {
      const rot = r.body?.rotation?.(); if (!rot) return 0;
      _q.set(rot.x, rot.y, rot.z, rot.w);
      _f.set(0, 0, 1).applyQuaternion(_q);
      return Math.asin(clamp(_f.y, -1, 1)) * 180 / Math.PI;
    } catch { return 0; }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted is a bonus */ }
  }

  private sample(dt: number) {
    const r = this.ride();
    if (!r) {
      if (this.everRode) { this.finish(false, 'LEFT THE RIDE'); return; }
      this.waitT += dt;
      if (this.waitT > 30) this.finish(false, 'NO RIDE TAKEN');
      this.setHud(`WHEELIE - mount the bike - ${Math.ceil(this.timeLeft)}s`);
      return;
    }
    this.everRode = true;
    const speed = Math.abs(Number(r.speed) || 0);
    const deg = this.pitchDeg(r);
    this.angle = deg;
    const inBand = deg >= BAND_LO && deg <= BAND_HI && speed >= 3;
    if (inBand) {
      this.holdStreak += dt;
      const mult = 1 + Math.min(1, this.holdStreak / 20);   // longer unbroken hold pays up to double
      const metres = speed * dt;
      this.dist += metres;
      this.pot += 2 * metres * mult;
      if (this.ring) this.ring.setColor(0x3cdc5a);
    } else {
      this.holdStreak = 0;
      if (this.ring) this.ring.setColor(deg > BAND_HI ? 0xff4444 : 0xffd23f);
    }
    // Drop: was in the wheelie, fell below the drop line while rolling.
    if (this.wasHigh && deg < DROP_DEG && speed > 3) {
      this.drops++;
      this.pot = 0; this.holdStreak = 0;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DROPPED IT', 'Pot wiped - 10 seconds gone');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 });
    }
    this.wasHigh = deg >= BAND_LO;
    // Over 45 degrees for 2 s wipes the pot.
    if (deg > OVER_DEG) {
      this.overT += dt;
      if (this.overT >= 2 && this.overArmed) {
        this.overArmed = false; this.overT = 0; this.pot = 0; this.holdStreak = 0;
        this.game.hud.toast('TOO STEEP', 'Over 45 degrees - pot wiped');
      }
    } else if (deg < OVER_DEG - 5) { this.overT = 0; this.overArmed = true; }
    // Burnout: held throttle, crawling (or sliding fast) - police notice.
    this.heatCd -= dt;
    const throttle = Number(r.input?.throttle) || 0;
    const slip = Number(r.slip) || 0;
    if (throttle > 0.8 && (speed < 8 || (speed > 8 && slip > 0.6))) {
      this.burnT += dt;
      if (this.burnT >= 0.6 && this.heatCd <= 0) {
        this.heatCd = 6; this.burnT = 0;
        this.addHeat(10);
        this.game.hud.toast('BURNOUT', 'Police noticed - heat up');
      }
    } else this.burnT = 0;
    if (this.dist >= GOAL_M) { this.finish(true, ''); return; }
    const mult = 1 + Math.min(1, this.holdStreak / 20);
    this.setHud(`WHEELIE ${Math.floor(this.dist)}/${GOAL_M}m POT ${Math.round(this.pot)} x${mult.toFixed(1)} ${Math.round(deg)}deg ${Math.ceil(this.timeLeft)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }
    if (near) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'TIME UP'); return; }
      // Lean / pitch check 10 Hz, and only while a ride is available.
      this.sampleAcc += d;
      if (this.sampleAcc >= 0.1) { const s = this.sampleAcc; this.sampleAcc = 0; this.sample(s); }
      if (!this.active) return;
    } else {
      this.setHud('');
      const h = this.game.gfx.timeOfDay;
      const p = this.game.player.position;
      if (!this.game.dead && h >= OPEN_H && h < CLOSE_H && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'wheelie-wager', x: SX, y: 1, z: SZ, r: 7, priority: 3, vehicleOk: true,
          label: `Wheelie Wager - 120m in the band - ${PAY.gig} dollars + pot`,
          act: () => this.start(),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.clearOwnedRide();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.cones?.dispose();
    if (this.ring) { this.ring.remove(); this.ring = null; }
    this.hud?.remove();
    delete (this.game as any).wheelieWager;
  }
}
