import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Wheelie Postman: the fun is a one-wheel delivery - parcels only count while the
// front wheel is up, so you ride wheelies between 4 drops and drop the wheel only
// to brake. Vehicle.ts has no wheelie field, so the read is: front wheels
// (indices 0,1) off the ground while a rear wheel (2,3) stays down, with a
// forward-vector pitch proxy as fallback / cross-check. A gentle nose-up torque
// assist (fixedUpdate, while busy) makes the wheelie achievable on a car.
const CX = 246, CZ = 49;             // road centre x=246 (multiple of 82)
const STALL_X = 258, STALL_Z = 49; // sign + ring, 12 m off the road centre; 8 m from BribeBroker at (258, 41)
const RUN_S = 300, OPEN_H = 10, CLOSE_H = 18, NEAR = 300;
const OK_URL = '/assets/audio/kenney-interface-sounds/select_001.ogg';
const BAD_URL = '/assets/audio/kenney-interface-sounds/error_001.ogg';
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
// All on sidewalks 11 m off a road (multiples of 82), within anchor r=140.
const DROPS = [
  { x: 257, z: -123 }, // east of the x=246 road
  { x: 258, z: 65 },   // east of the x=246 road, clear of the three fronts
  { x: 153, z: -41 },  // west of the x=164 road
  { x: 339, z: -41 },  // east of the x=328 road
];

export class WheeliePostman implements System {
  static anchor = { x: STALL_X, z: STALL_Z, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private car: Vehicle | null = null;
  private ring: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private parcels: InstBatch | null = null;
  private cones: InstBatch | null = null;
  private order: number[] = [];
  private idx = 0;
  private left = 0;
  private checkAcc = 0;
  private crashCool = 0;
  private wheelie = false;
  private wheelieTime = 0;
  private waitingEnter = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).wheeliePostman = this;
    this.group.name = 'wheelie-postman';
    game.gfx.scene.add(this.group);
    // At rest: one POST sign and one ring only. Cones, parcels and the van are run only.
    props.add(this.group, 'sign', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'POST', color: 0xffd23f });
    this.cones = inst.batch(prop('coneUnit'), 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.65, 0.32) });
    for (let i = 0; i < 6; i++) { _m.makeTranslation(STALL_X + 2.5, 0, STALL_Z + 6 + i * 2.2); this.cones.setMatrixAt(i, _m); }
    this.cones.visible = false;
    this.ring = inst.add('ring', { x: STALL_X, y: 0.06, z: STALL_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: STALL_X, y: 0, z: STALL_Z, sx: 1.2, sy: 6, sz: 1.2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.parcels = inst.batch('box', DROPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 0.55, 0.7) });
    this.parcels.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.game.bus.on('impact', (e: any) => this.onImpact(e));
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'wheelie-postman', name: 'POST', glyph: 'P', bg: '#c9a227',
        rows: () => [
          { t: 'Wheelie Postman', s: this.busy() ? `Parcel ${this.idx + 1}/4 - ${Math.ceil(this.left)}s, ${this.wheelie ? 'WHEELIE!' : 'front wheel down'}` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - ride wheelies`, c: '#ffd23f' },
          { t: 'Start a wheelie round', s: `${PAY.gig} dollars for 4 one-wheel drops`, act: () => this.start() },
        ],
      });
    }
  }

  busy(): boolean { return this.left > 0; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private spawnCar() {
    const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
    try {
      // kerb bay 6.5 m off the x=246 street, north of the front, run only
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(252.5, 0.9, STALL_Z + 9), 0, 0xffd23f);
      if (!v) throw new Error('no vehicle');
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private start() {
    if (this.busy() || !this.open() || this.disposed) return;
    if (!this.car || this.car.destroyed || !this.game.vehicles.includes(this.car)) this.spawnCar();
    if (!this.car) return;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.idx = 0; this.left = RUN_S; this.checkAcc = 0; this.crashCool = 0;
    this.wheelie = false; this.wheelieTime = 0;
    this.waitingEnter = this.game.player.vehicle !== this.car;
    if (this.cones) this.cones.visible = true;
    this.parcels!.visible = true;
    this.refreshParcels();
    this.game.bus.emit('mission', { kind: 'start', id: 'wheelie-postman', text: 'Deliver 4 parcels on one wheel' });
    this.game.hud.toast('WHEELIE POSTMAN', this.waitingEnter ? 'Get in the yellow van, then ride wheelies to the drops.' : 'Front wheel up at every drop - dropping it costs 10 s.');
  }

  private refreshParcels() {
    if (!this.parcels) return;
    for (let i = 0; i < DROPS.length; i++) {
      const done = i < this.idx && this.order.slice(0, this.idx).includes(i);
      _m.makeTranslation(DROPS[i].x, 0.3, DROPS[i].z);
      this.parcels.setMatrixAt(i, _m);
      this.parcels.setColorAt(i, _c.setHex(done ? 0x3cdc5a : i === this.order[this.idx] ? 0xffd23f : 0x9aa3ad));
    }
    this.parcels.instanceMatrix.needsUpdate = true;
  }

  /** 10 Hz wheelie read (plus an immediate re-read on deliver). */
  private readWheelie(v: Vehicle): boolean {
    try {
      if (v.destroyed || !v.body.isValid() || Math.abs(v.speed) < 2.5 || v.upright < 0.55) return false;
      let airborne = false;
      try {
        if (typeof v.ctrl?.wheelIsInContact === 'function') {
          airborne = !v.ctrl.wheelIsInContact(0) && !v.ctrl.wheelIsInContact(1)
            && (v.ctrl.wheelIsInContact(2) || v.ctrl.wheelIsInContact(3));
        }
      } catch { airborne = false; }
      if (airborne) return true;
      _fwd.set(0, 0, 1).applyQuaternion(v.quaternion); // pitch proxy: nose up
      return _fwd.y > 0.12;
    } catch { return false; }
  }

  private deliver() {
    if (!this.busy()) return;
    const d = DROPS[this.order[this.idx]];
    const v = this.game.player.vehicle;
    const p = v ? v.position : this.game.player.position;
    if (Math.hypot(p.x - d.x, p.z - d.z) > 6) {
      this.left = Math.max(1, this.left - 10);
      (this.game as any).audio?.play(BAD_URL, { volume: 0.5 });
      this.game.hud.toast('MISSED THE DROP', 'Over 6 m away - 10 s lost');
      return;
    }
    if (!v || !this.readWheelie(v)) {
      this.left = Math.max(1, this.left - 10);
      (this.game as any).audio?.play(BAD_URL, { volume: 0.5 });
      this.game.hud.toast('WHEEL DOWN', 'Front wheel must be up at the drop - 10 s lost');
      return;
    }
    this.idx++;
    this.wheelie = true;
    (this.game as any).audio?.play(OK_URL, { volume: 0.55 });
    if (this.idx >= DROPS.length) { this.finish(); return; }
    this.refreshParcels();
    this.game.hud.toast(`PARCEL ${this.idx}/4 ON ONE WHEEL`, 'Next drop: keep the front wheel up.');
  }

  private onImpact(e: any) {
    if (this.disposed || !this.busy() || this.crashCool > 0) return;
    const v = this.game.player?.vehicle;
    if (!v || e.vehicle !== v) return;
    const speed = Math.abs(e.force ?? 0) / Math.max(1, v.spec?.mass ?? 1500);
    if (speed > 8) {
      this.crashCool = 1;
      this.left = Math.max(1, this.left - 10);
      (this.game as any).audio?.play(BAD_URL, { volume: 0.5 });
      this.game.hud.toast('HARD CRASH', 'Over 8 m/s - 10 s lost');
    }
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wheelie postman' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'wheelie-postman' });
    this.game.hud.toast('ALL 4 ON ONE WHEEL', `+${PAY.gig} dollars`);
    this.stop(true);
  }

  stop(done: boolean) {
    if (!this.busy() && !this.waitingEnter) return;
    this.left = 0; this.idx = 0; this.wheelie = false; this.waitingEnter = false;
    if (this.parcels) this.parcels.visible = false;
    if (this.cones) this.cones.visible = false;
    this.beam?.setVisible(false);
    // The van is run dressing: remove it when the run ends, unless the player is driving it.
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && this.game.vehicles.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.setHud('');
  }

  fixedUpdate(dt: number) {
    if (!this.busy() || this.waitingEnter) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.input.throttle < 0.2 || Math.abs(v.speed) < 3) return;
    try {
      if (!v.body.isValid()) return;
      _fwd.set(0, 0, 1).applyQuaternion(v.quaternion);
      if (_fwd.y > 0.45) return; // already high enough - let physics settle it
      _right.set(1, 0, 0).applyQuaternion(v.quaternion);
      const k = -v.input.throttle * 260 * dt; // nose-up torque about the right axis
      v.body.applyTorqueImpulse({ x: _right.x * k, y: _right.y * k, z: _right.z * k }, true);
    } catch { /* stale body */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.crashCool = Math.max(0, this.crashCool - dt);
    const inter = (this.game as any).interact;
    if (this.busy()) {
      this.left -= dt;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'wheelie-postman' });
        this.game.hud.toast('TIME UP', `${this.idx}/4 delivered on one wheel`);
        this.stop(false);
        return;
      }
      if (this.waitingEnter) {
        if (this.game.player.vehicle === this.car) { this.waitingEnter = false; this.game.hud.toast('POSTING ON ONE WHEEL', 'Keep the front wheel up at every drop.'); }
        else this.setHud('WHEELIE POSTMAN - get in the yellow van');
      }
      const d = DROPS[this.order[this.idx]];
      this.blip.x = d.x; this.blip.z = d.z; this.blip.color = this.wheelie ? '#3cdc5a' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      inter?.offer({
        id: 'wheelie-postman-drop', x: d.x, y: 1, z: d.z, r: 9, priority: 8, vehicleOk: true, hold: 1,
        label: `Drop parcel ${this.idx + 1}/4 - front wheel up! ${Math.ceil(this.left)}s left`,
        act: () => this.deliver(),
      });
      // Wheelie check 10 Hz only, and only while a car is under the player.
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const v = this.game.player.vehicle;
        const was = this.wheelie;
        this.wheelie = !!v && this.readWheelie(v);
        if (this.wheelie) { this.wheelieTime += 0.1; if (!was) (this.game as any).audio?.play(OK_URL, { volume: 0.25 }); }
        if (this.wheelie && v) {
          this.beam?.setTRS(v.position.x, 0, v.position.z, 1.2, 6, 1.2);
          this.beam?.setColor(0x3cdc5a); this.beam?.setVisible(true);
        } else this.beam?.setVisible(false);
      }
      this.setHud(`POST ${this.idx + 1}/4 - ${Math.ceil(this.left)}s - ${this.waitingEnter ? 'get in the van' : this.wheelie ? 'WHEELIE!' : 'FRONT WHEEL DOWN'}`);
      return;
    }
    const p = this.game.player?.position;
    const nearSpot = !!p && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 144;
    this.blip.x = STALL_X; this.blip.z = STALL_Z; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && nearSpot) {
      if (this.open()) {
        inter?.offer({
          id: 'wheelie-postman-start', x: STALL_X, y: 1, z: STALL_Z, r: 9, priority: 4, vehicleOk: true,
          label: `Start wheelie round - ${PAY.gig} dollars, 4 one-wheel drops`,
          act: () => this.start(),
        });
        this.setHud(`WHEELIE POSTMAN - ${PAY.gig} dollars, front wheel up at every drop`);
      } else {
        inter?.offer({
          id: 'wheelie-postman-closed', x: STALL_X, y: 1, z: STALL_Z, r: 9, priority: 0, vehicleOk: true,
          label: `POST opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`,
          act: () => this.game.hud.toast('WHEELIE POSTMAN', `Open ${OPEN_H}:00-${CLOSE_H}:00`),
        });
        this.setHud('');
      }
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.busy(),
      visible: this.group.visible,
      delivered: this.idx,
      left: Math.ceil(this.left),
      drops: DROPS.length,
      wheelie: this.wheelie,
      wheelieTime: Math.round(this.wheelieTime),
      open: this.open(),
      car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.left = 0; this.waitingEnter = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && this.game.vehicles.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove(); this.beam?.remove();
    try { this.parcels?.dispose(); } catch { /* already disposed */ }
    try { this.cones?.dispose(); } catch { /* already disposed */ }
    this.ring = null; this.beam = null; this.parcels = null; this.cones = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).wheeliePostman;
  }
}
