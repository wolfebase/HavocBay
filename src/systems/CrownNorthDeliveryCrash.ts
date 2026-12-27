/**
 * S3411 - Crown Heights: a courier drops his parcels on the north kerb.
 * The parcel is the prize: tipped parcels roll along the kerb on their own,
 * so you chase where each one lands instead of a fixed shelf. Recover a
 * parcel from its own kerb side (hold 1 s) for PAY.petty; grab from the
 * wrong kerb side and the crash loses 10 s. Six clean grabs pay PAY.job.
 * A crash auto-starts every 5 real minutes, first one 8 s after boot,
 * and lasts 60-90 s. The courier vehicle stands on the north pavement
 * of street z = 0 at -288, -12 only while a crash is live; lanes stay free.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -288, CZ = -12;
const NEAR = 300;
const N = 6;
const Z_NORTH = -13.6, Z_SOUTH = -10.0; // pavement strip, north of the z = 0 lanes
const X_MIN = CX - 9, X_MAX = CX + 9;
const FIRST_DELAY = 8, REPEAT_DELAY = 300;
const HOLD_S = 1, GRAB_R = 3.5, GRAB_CD = 2;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _imp = { x: 0, y: 0, z: 0 };

type PState = 'queued' | 'rolling' | 'rest' | 'recovered';
interface Parcel { x: number; z: number; vx: number; vz: number; yaw: number; spin: number; state: PState; kerb: 'north' | 'south' }

export class CrownNorthDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private parcels: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private scooter: Vehicle | null = null;
  private courier: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private live = false;
  private tLeft = 0;
  private nextCrashIn = FIRST_DELAY;
  private tickAcc = 0;
  private launchAcc = 0;
  private launched = 0;
  private recovered = 0;
  private bonusPaid = false;
  private grabCd = 0;
  private offerIdx = -1;
  private items: Parcel[] = [];

  constructor(private game: Game) {
    (game as any).crownNorthDeliveryCrash = this;
    this.group.name = 'crown-north-delivery-crash';
    game.gfx.scene.add(this.group);

    // At rest: only the CRASH sign and one ring at (-288, -12), on the north
    // pavement of street z = 0 (lanes stay free, 2 m free to walk). Scooter,
    // parcels and courier appear only while a crash is live (see startCrash).
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: 0, text: 'CRASH', color: 0xff9a3d });

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.6, color: 0xff9a3d, owner: this.group });
    this.parcels = inst.batch('box', N, { owner: this.group, base: _m.makeScale(0.55, 0.42, 0.55) });
    this.parcels.visible = false;
    for (let i = 0; i < N; i++) this.items.push({ x: CX, z: CZ, vx: 0, vz: 0, yaw: 0, spin: 0, state: 'queued', kerb: 'north' });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }
  start() { if (!this.live && !this.disposed) this.startCrash(); }
  stop() { if (this.live) this.endCrash(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private spawnCourier() {
    if (this.courier) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.71));
      m.object.position.set(CX - 2, 0, CZ - 1.5);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed && this.live) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.courier = m;
    } catch { this.courier = null; }
  }

  private clearCourier() {
    if (this.courier) { this.group.remove(this.courier.object); this.courier = null; }
  }

  private spawnScooter() {
    this.clearScooter();
    try {
      const kind = 'scooter' in VEHICLE_SPECS ? 'scooter' : 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'delivery';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0xff8a2e);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.scooter = v;
    } catch { this.scooter = null; }
  }

  private clearScooter() {
    if (this.scooter && !this.scooter.destroyed && this.game.player.vehicle !== this.scooter) {
      try { this.scooter.input.throttle = 0; this.scooter.input.handbrake = true; this.game.removeVehicle(this.scooter); } catch { /* gone */ }
    }
    this.scooter = null;
  }

  private startCrash() {
    this.spawnCourier();
    this.spawnScooter();
    this.live = true;
    this.tLeft = 60 + Math.random() * 30;
    this.launched = 0; this.recovered = 0; this.bonusPaid = false;
    this.launchAcc = 0; this.tickAcc = 0; this.grabCd = 0; this.offerIdx = -1;
    for (let i = 0; i < N; i++) {
      const p = this.items[i];
      p.x = CX; p.z = CZ; p.vx = 0; p.vz = 0; p.yaw = 0; p.spin = 0; p.state = 'queued'; p.kerb = 'north';
      this.parcels.handles[i].setVisible(false);
    }
    this.parcels.visible = true;
    if (this.scooter && !this.scooter.destroyed) {
      try {
        _imp.x = 500; _imp.y = 700; _imp.z = 0;
        this.scooter.body.applyImpulse(_imp, true);
        this.scooter.body.setAngvel({ x: 0, y: 0, z: 1.6 }, true);
      } catch { /* parcels still launch */ }
    }
    this.game.hud.toast('COURIER WIPED OUT!', 'Parcels are rolling along the kerb - chase where they land');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private endCrash() {
    const left = N - this.recovered;
    this.live = false;
    this.clearCourier();
    this.clearScooter();
    this.parcels.visible = false;
    for (const h of this.parcels.handles) h.setVisible(false);
    this.nextCrashIn = REPEAT_DELAY;
    this.offerIdx = -1;
    if (!this.disposed) {
      this.game.hud.toast('CRASH OVER', `${this.recovered}/${N} parcels recovered`);
      if (left > 0 && this.recovered > 0) { try { this.game.wanted.addHeat(20); } catch { /* heat optional */ } }
    }
    this.setHud('');
  }

  private launchNext() {
    const p = this.items[this.launched];
    if (!p) return;
    this.launched++;
    // Down the kerb, mostly east or west, with a small shove north or south.
    p.x = CX + (Math.random() * 1.2 - 0.6);
    p.z = CZ + (Math.random() * 1.4 - 0.7);
    p.vx = (Math.random() < 0.5 ? -1 : 1) * (2.6 + Math.random() * 1.6);
    p.vz = (Math.random() - 0.5) * 1.6;
    p.yaw = (Math.random() - 0.5) * 0.8;
    p.spin = (Math.random() - 0.5) * 2.2;
    p.state = 'rolling';
    this.parcels.handles[this.launched - 1].setColor(Math.random() < 0.5 ? 0xd8a24a : 0x8a6a3a);
    this.parcels.handles[this.launched - 1].setVisible(true);
  }

  private stepParcels(d: number) {
    for (let i = 0; i < N; i++) {
      const p = this.items[i];
      if (p.state !== 'rolling') continue;
      p.x += p.vx * d;
      p.z += p.vz * d;
      p.yaw += p.spin * d;
      const sp = Math.hypot(p.vx, p.vz);
      if (sp > 0) { const f = Math.max(0, sp - 1.3 * d) / sp; p.vx *= f; p.vz *= f; }
      if (p.x < X_MIN) { p.x = X_MIN; p.vx = Math.abs(p.vx) * 0.35; }
      if (p.x > X_MAX) { p.x = X_MAX; p.vx = -Math.abs(p.vx) * 0.35; }
      // Stay on the north pavement: never reach the z = 0 lanes.
      if (p.z < Z_NORTH) { p.z = Z_NORTH; p.vz = Math.abs(p.vz) * 0.35; }
      if (p.z > Z_SOUTH) { p.z = Z_SOUTH; p.vz = -Math.abs(p.vz) * 0.35; }
      if (Math.hypot(p.vx, p.vz) < 0.45) {
        p.state = 'rest';
        p.kerb = p.z <= CZ ? 'north' : 'south';
        p.vx = 0; p.vz = 0; p.spin = 0;
      }
      _e.set(0, p.yaw, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
      _m.compose(_pos.set(p.x, 0.22, p.z), _q, _s);
      this.parcels.setMatrixAt(i, _m);
    }
  }

  // 10 Hz while live: pick the nearest resting parcel the player is near.
  private tick() {
    this.offerIdx = -1;
    if (this.grabCd > 0 || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    let bestD = GRAB_R * GRAB_R;
    for (let i = 0; i < N; i++) {
      const it = this.items[i];
      if (it.state !== 'rest') continue;
      const d2 = (p.x - it.x) ** 2 + (p.z - it.z) ** 2;
      if (d2 < bestD) { bestD = d2; this.offerIdx = i; }
    }
  }

  private grab(i: number) {
    if (!this.live || this.grabCd > 0) return;
    const p = this.items[i];
    if (!p || p.state !== 'rest') return;
    this.grabCd = GRAB_CD;
    // Correct kerb: stand on the same side of the kerb line as where it landed.
    const you = this.game.player.position;
    const rightKerb = p.kerb === 'north' ? you.z <= p.z + 0.4 : you.z >= p.z - 0.4;
    if (!rightKerb) {
      this.tLeft = Math.max(0, this.tLeft - 10);
      this.game.hud.toast('WRONG KERB!', `That parcel rolled to the ${p.kerb} kerb - 10 s off`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(p.x, 1, p.z) }); } catch { /* no audio */ }
      if (this.tLeft <= 0) this.endCrash();
      return;
    }
    p.state = 'recovered';
    this.recovered++;
    this.parcels.handles[i].setColor(0x3cdc5a);
    _e.set(0, p.yaw, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
    _m.compose(_pos.set(p.x, 0.22, p.z), _q, _s);
    this.parcels.setMatrixAt(i, _m);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crown north delivery parcel' });
    this.game.hud.toast('PARCEL RECOVERED', `+${PAY.petty} dollars - ${this.recovered}/${N} recovered`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _pos.set(p.x, 1, p.z) }); } catch { /* no audio */ }
    if (this.recovered >= N && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown north delivery all clean' });
      this.game.hud.toast('ALL PARCELS CLEAN!', `6 clean grabs - +${PAY.job} dollars`);
    }
    if (this.recovered >= N) this.endCrash();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (this.live && this.courier && camD2 < 120 * 120) this.courier.update(d);

    if (!this.live) {
      this.nextCrashIn -= d;
      if (this.nextCrashIn <= 0 && !this.game.dead) this.startCrash();
      else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.grabCd = Math.max(0, this.grabCd - d);
    if (this.tLeft <= 0) { this.endCrash(); return; }

    this.launchAcc += d;
    if (this.launched < N && this.launchAcc >= 0.9) { this.launchAcc = 0; this.launchNext(); }
    this.stepParcels(d);

    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tick(); }

    const i = this.offerIdx;
    if (i >= 0 && this.grabCd <= 0) {
      const p = this.items[i];
      const you = this.game.player.position;
      const rightKerb = p.kerb === 'north' ? you.z <= p.z + 0.4 : you.z >= p.z - 0.4;
      (this.game as any).interact?.offer({
        id: 'crown-north-delivery-parcel', x: p.x, y: 1, z: p.z, r: GRAB_R, priority: 8, hold: HOLD_S,
        label: rightKerb
          ? `Recover parcel (${p.kerb} kerb) - hold, +${PAY.petty} dollars`
          : `Parcel rolled to the ${p.kerb} kerb - wrong side, -10 s`,
        act: () => this.grab(i),
      });
    }
    this.setHud(`PARCELS ${this.recovered}/${N} - ${Math.ceil(this.tLeft)} s left`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      recovered: this.recovered, launched: this.launched,
      timeLeft: Math.max(0, Math.ceil(this.tLeft)), hasScooter: !!this.scooter,
      nextCrashIn: this.live ? 0 : Math.max(0, Math.ceil(this.nextCrashIn)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCourier();
    this.clearScooter();
    this.parcels.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownNorthDeliveryCrash;
  }
}
