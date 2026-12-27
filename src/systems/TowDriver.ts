/**
 * S530 [V6] Tow-truck recovery driver.
 *
 * A player-driven recovery loop, distinct from the AI TowFleet: take a
 * dispatch at the garage pad at (123, -93), drive a tow / truck kind to a
 * blipped wreck, hook it with the interact offer, then haul it back to the
 * pad on a real 6 m rope. The wreck is a heavy spawned vehicle pulled by a
 * Rapier impulse at its front hook: it drags the tow car, swings on corners,
 * and unhooking mid-pull drops it where it sits. Two dispatches at once - a
 * near wreck or a far, heavier one. Too fast (> 15 m/s), reversing, or
 * swinging past ~37 degrees drops the load. Four jobs per day; a settled
 * haul banks a bonus. One DressKit pad, one ring, tow truck and wreck.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { inst } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const PAD = { x: 123, z: -93 };
const NEAR_SPOT = { x: PAD.x - 6, z: PAD.z };
const FAR_SPOT = { x: PAD.x + 6, z: PAD.z };
const MAX_PER_DAY = 4;
const ROPE = 6; // metres, hitch to wreck centre
const HITCH_BACK = 2.0;
const MAX_HAUL_SPEED = 15;
const DROP_BASE = 10;
const DROP_SWING_COST = 45; // per unit of swing (0..~1.2)
const SWING_LIMIT = 0.65; // radians: sustained past this, the hook tears loose
const NEAR_MIN = 55, NEAR_MAX = 140, FAR_MIN = 210, FAR_MAX = 310;
const NEAR_KINDS = ['suv', 'van', 'delivery', 'suv', 'van'];
const FAR_KINDS = ['truck', 'garbage-truck', 'delivery', 'truck', 'van'];
const TOW_KIND = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck';
const ELIGIBLE = new Set(['truck-flat', 'truck', 'delivery-flat', 'delivery', 'van', 'garbage-truck']);
const ROAD_LINES = [-410, -328, -246, -164, -82, 0, 82, 164, 246, 328, 410];

type Phase = 'idle' | 'toWreck' | 'hauling';
interface Wreck { x: number; z: number; yaw: number; dist: number; pay: number; tier: 'near' | 'far'; kind: string; mass: number }

const _pull = { x: 0, y: 0, z: 0 };
const _pt = { x: 0, y: 0, z: 0 };
const _fwd = new THREE.Vector3();
const _wfwd = new THREE.Vector3();

export class TowDriver implements System {
  static anchor = { x: PAD.x, z: PAD.z, r: 60 };
  private group = new THREE.Group();
  private phase: Phase = 'idle';
  private wreck: Wreck = { x: 0, z: 0, yaw: 0, dist: 0, pay: PAY.job, tier: 'near', kind: 'suv', mass: 2100 };
  private nearWreck: Wreck | null = null;
  private farWreck: Wreck | null = null;
  private dispatchesMade = false;
  private towVehicle: any = null;
  private towTruck: any = null;
  private wreckVehicle: any = null;
  private jobsToday = 0;
  private jobsDone = 0;
  private drops = 0;
  private overTimer = 0;
  private reverseTimer = 0;
  private prevTod = -1;
  private swing = 0; private swingTimer = 0;
  private maxSwing = 0; private roughTime = 0; private tension = 0;
  private nearMark!: ReturnType<typeof inst.add>;
  private farMark!: ReturnType<typeof inst.add>;
  private cable: THREE.Mesh | null = null;
  private _up = new THREE.Vector3(0, 1, 0);
  private _dir = new THREE.Vector3();
  private status: HTMLDivElement | null = null;
  private lastStatus = '';
  private ring!: ReturnType<typeof inst.add>;

  constructor(private game: Game) {
    (game as any).towDriver = this;
    this.group.name = 'tow-driver';
    this.buildPad();
    this.ring = inst.add('ring', { x: PAD.x, y: 0.06, z: PAD.z, scale: 4, color: 0xff8a1e, owner: this.group, visible: false });
    this.nearMark = inst.add('disc', { x: NEAR_SPOT.x, y: 0.07, z: NEAR_SPOT.z, scale: 2.2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.farMark = inst.add('disc', { x: FAR_SPOT.x, y: 0.07, z: FAR_SPOT.z, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    const cableGeo = new THREE.BoxGeometry(0.07, 1, 0.07);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.6 }));
    this.cable.castShadow = false; this.cable.visible = false;
    this.cable.name = 'tow-cable';
    this.group.add(this.cable);
    try {
      this.status = document.createElement('div');
      this.status.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:18px;font-weight:700;letter-spacing:1px;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.status);
    } catch { this.status = null; }
    this.game.gfx.scene.add(this.group);
    this.spawnTowTruck();
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.phase !== 'idle',
      visible: this.phase !== 'idle' || Math.hypot(p.x - PAD.x, p.z - PAD.z) < 400,
      jobs: this.jobsDone,
      hauling: this.phase === 'hauling',
      done: this.jobsToday,
      phase: this.phase,
      drops: this.drops,
      tier: this.wreck.tier,
      pay: this.wreck.pay,
      swing: Math.round(Math.abs(this.swing) * 100) / 100,
      hooked: this.phase === 'hauling',
      wreckKind: this.wreck.kind,
      wreckMass: this.wreck.mass,
      near: this.nearWreck ? Math.round(this.nearWreck.dist) : null,
      far: this.farWreck ? Math.round(this.farWreck.dist) : null,
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  dispose() {
    this.phase = 'idle'; this.towVehicle = null;
    this.removeWreckVehicle();
    if (this.towTruck && !this.towTruck.destroyed && this.game.vehicles.includes(this.towTruck)) {
      try { this.game.removeVehicle(this.towTruck); } catch { /* already gone */ }
    }
    this.towTruck = null;
    this.game.gfx.scene.remove(this.group);
    for (const h of [this.ring, this.nearMark, this.farMark]) try { h?.remove(); } catch { /* parked */ }
    if (this.cable) { this.cable.geometry.dispose(); this.cable = null; }
    this.status?.remove(); this.status = null;
    delete (this.game as any).towDriver;
  }

  private buildPad() {
    const k = new DressKit(256);
    k.box(PAD.x - 9.5, 0.2, PAD.z - 1, 1.6, 1.5, 0.3, 0x123d54, 0, 0.4);
    k.box(PAD.x + 9.5, 0.2, PAD.z - 1, 0.4, 1.0, 0.4, 0x2c3440);
    k.box(PAD.x + 9.5, 0.2, PAD.z - 1, 0.5, 0.5, 0.5, 0xffa726);
    k.flush(this.group, 'tow-pad', sharedDressMaterial(), 450, false);
  }

  private spawnTowTruck() {
    try {
      const v: any = this.game.spawnVehicle(TOW_KIND, new THREE.Vector3(PAD.x - 12, 0.9, PAD.z + 3.25), -Math.PI / 2, 0xff8a1e);
      if (!v) return;
      v.input.handbrake = true;
      const boom = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 3.6), mats.std({ color: 0xffc93a, roughness: 0.5, metalness: 0.4 }));
      boom.position.set(-0.9, 1.55, -1.7);
      boom.rotation.x = -0.45;
      boom.castShadow = false;
      v.mesh.add(boom);
      this.towTruck = v;
    } catch { /* pad still works with a player's own truck */ }
  }

  private towTruckAlive(): boolean {
    const v = this.towTruck;
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private wreckAlive(): boolean {
    const v = this.wreckVehicle;
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private removeWreckVehicle() {
    const v = this.wreckVehicle;
    this.wreckVehicle = null;
    if (v && !v.destroyed && v !== this.game.player.vehicle && this.game.vehicles.includes(v)) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  private syncWreckFromVehicle() {
    const v = this.wreckVehicle;
    if (!v || v.destroyed) return;
    try {
      this.wreck.x = v.position.x; this.wreck.z = v.position.z;
      this.wreck.yaw = v.yaw ?? this.wreck.yaw;
    } catch { /* body already removed */ }
  }

  private spawnWreck(w: Wreck): boolean {
    this.removeWreckVehicle();
    try {
      const v: any = this.game.spawnVehicle(w.kind, new THREE.Vector3(w.x, 0.9, w.z), w.yaw, 0x8a4a2a);
      if (!v) return false;
      v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = false;
      (v as any)._noSleep = true; // a towed wreck must stay awake to be dragged and swung
      this.wreckVehicle = v;
      this.syncWreckFromVehicle();
      return true;
    } catch { return false; }
  }

  private eligible(v: any): boolean {
    return !!v && ELIGIBLE.has(v.kind) && !v.destroyed;
  }

  private pickWreck(minPad: number, maxPad: number, tier: 'near' | 'far'): Wreck | null {
    const p = this.game.player.position;
    for (let tries = 0; tries < 32; tries++) {
      const horiz = Math.random() < 0.5;
      const line = ROAD_LINES[Math.floor(Math.random() * ROAD_LINES.length)];
      const along = -492 + Math.random() * 984;
      const lane = (Math.random() < 0.5 ? 1 : -1) * 2.2;
      const x = horiz ? along : line + lane;
      const z = horiz ? line + lane : along;
      const dPad = Math.hypot(x - PAD.x, z - PAD.z);
      if (dPad < minPad || dPad > maxPad || Math.hypot(x - p.x, z - p.z) < 30) continue;
      const pool = tier === 'near' ? NEAR_KINDS : FAR_KINDS;
      const kind = pool[Math.floor(Math.random() * pool.length)];
      const mass = VEHICLE_SPECS[kind]?.mass ?? 2000;
      const pay = tier === 'near'
        ? Math.round(PAY.job + dPad * 0.3 + mass * 0.02)
        : Math.round(240 + dPad * 0.4 + mass * 0.02);
      return { x, z, yaw: horiz ? Math.PI / 2 : 0, dist: dPad, pay, tier, kind, mass };
    }
    return null;
  }

  private ensureDispatches() {
    if (this.dispatchesMade) return;
    this.dispatchesMade = true;
    this.nearWreck = this.pickWreck(NEAR_MIN, NEAR_MAX, 'near');
    this.farWreck = this.pickWreck(FAR_MIN, FAR_MAX, 'far');
  }

  private dispatchLabel(tier: 'near' | 'far', w: Wreck, v: any): string {
    const verb = !v ? 'Take the tow truck' : this.eligible(v) ? 'Take dispatch' : 'Switch to a tow or truck kind';
    return tier === 'near'
      ? `NEAR WRECK ${Math.round(w.dist)} m - ${w.pay} dollars - ${verb}`
      : `FAR WRECK ${Math.round(w.dist)} m - ${w.pay} dollars - ${verb}`;
  }

  private setWreckVisible(show: boolean) {
    const color = this.phase === 'hauling' ? 0x3cdc5a : 0xff8a1e;
    this.ring.set(this.wreck.x, 0.06, this.wreck.z, this.phase === 'hauling' ? 3.2 : 4 + Math.sin(this.game.time * 3) * 0.4);
    this.ring.setColor(color);
    this.ring.setVisible(show);
  }

  private startJob(tier: 'near' | 'far') {
    if (this.phase !== 'idle') return;
    if (this.jobsToday >= MAX_PER_DAY) {
      this.game.bus.emit('toast', { big: 'QUOTA DONE', small: `All ${MAX_PER_DAY} recoveries done today - back tomorrow` });
      return;
    }
    this.ensureDispatches();
    const w = tier === 'near' ? this.nearWreck : this.farWreck;
    if (!w) {
      this.game.bus.emit('toast', { big: 'NO WRECKS THAT WAY', small: 'Try the other dispatch' });
      return;
    }
    this.wreck = w;
    if (!this.spawnWreck(w)) {
      this.game.bus.emit('toast', { big: 'WRECK FAILED TO SPAWN', small: 'Try the other dispatch' });
      return;
    }
    this.nearWreck = null; this.farWreck = null; this.dispatchesMade = false;
    this.phase = 'toWreck';
    this.drops = 0;
    this.overTimer = 0;
    this.reverseTimer = 0;
    this.setWreckVisible(true);
    this.game.bus.emit('toast', {
      big: tier === 'far' ? 'FAR DISPATCH TAKEN' : 'NEAR DISPATCH TAKEN',
      small: `${w.kind} wreck ${Math.round(w.mass)} kg, ${Math.round(w.dist)} m away for ${w.pay} dollars - follow the orange ring`,
    });
  }

  private hook() {
    if (this.phase !== 'toWreck') return;
    const v: any = this.game.player.vehicle;
    if (!v) return;
    if (!this.eligible(v)) {
      this.game.bus.emit('toast', { big: 'WRONG VEHICLE', small: 'Hook only from a tow or truck kind' });
      return;
    }
    if (!this.wreckAlive()) { this.game.bus.emit('toast', { big: 'WRECK GONE', small: 'Take a new dispatch at the pad' }); this.phase = 'idle'; return; }
    if (Math.hypot(v.position.x - this.wreck.x, v.position.z - this.wreck.z) > 9) return;
    this.phase = 'hauling';
    this.towVehicle = v;
    this.overTimer = 0;
    this.reverseTimer = 0;
    this.swing = 0; this.swingTimer = 0; this.maxSwing = 0; this.roughTime = 0; this.tension = 0;
    this.setWreckVisible(true);
    this.game.bus.emit('toast', { big: 'WRECK HOOKED', small: `6 m rope on a ${Math.round(this.wreck.mass)} kg wreck - feather the throttle, settle the swing, do not unhook` });
  }

  private unhook() {
    if (this.phase !== 'hauling') return;
    this.dropLoad('Unhooked mid-pull');
  }

  private dropLoad(reason: string) {
    const swing = Math.min(1.2, Math.abs(this.swing));
    const cost = DROP_BASE + Math.round(swing * DROP_SWING_COST);
    this.phase = 'toWreck';
    this.towVehicle = null;
    this.overTimer = 0;
    this.reverseTimer = 0;
    this.swingTimer = 0;
    this.swing = 0; this.tension = 0;
    if (this.cable) this.cable.visible = false;
    this.drops++;
    this.syncWreckFromVehicle(); // the wreck stays where the rope let go
    this.game.bus.emit('cash', { amount: -cost, reason: 'tow load dropped' });
    this.game.bus.emit('toast', {
      big: 'LOAD DROPPED',
      small: `${reason} - swing ${Math.round(swing / 1.2 * 100)}% -${cost} dollars, hook it again`,
    });
    this.setWreckVisible(true);
  }

  private deliver() {
    const level = this.maxSwing < 0.4 ? 1.25 : 1 - Math.min(0.35, this.roughTime * 0.06);
    let pay = Math.round(this.wreck.pay * level);
    if (this.drops > 0) pay = Math.max(PAY.job, pay - this.drops * 20);
    const bonus = level > 1 ? ` level bonus x${level.toFixed(2)}` : level < 1 ? ` rough haul x${level.toFixed(2)}` : '';
    this.jobsDone++;
    this.jobsToday++;
    this.phase = 'idle';
    this.towVehicle = null;
    this.swing = 0; this.tension = 0;
    if (this.cable) this.cable.visible = false;
    this.removeWreckVehicle();
    this.setWreckVisible(false);
    this.game.bus.emit('cash', { amount: pay, reason: 'tow recovery' });
    this.game.bus.emit('toast', {
      big: this.wreck.tier === 'far' ? 'FAR WRECK BANKED' : 'WRECK BANKED',
      small: `+${pay} dollars${bonus}${this.drops ? ` (${this.drops} drop${this.drops > 1 ? 's' : ''})` : ' clean haul'} - ${this.jobsToday}/${MAX_PER_DAY} today`,
    });
  }

  // G7 rope: when taut, pull at the front hook and push back on the tow car.
  fixedUpdate(dt: number) {
    if (this.phase !== 'hauling') return;
    const v: any = this.towVehicle, w: any = this.wreckVehicle;
    if (!v || !w || v.destroyed || w.destroyed || !v.body?.isValid?.() || !w.body?.isValid?.()) return;
    v.forward(_fwd);
    const hx = v.position.x - _fwd.x * HITCH_BACK, hz = v.position.z - _fwd.z * HITCH_BACK;
    w.forward(_wfwd);
    const dx = hx - w.position.x, dz = hz - w.position.z; // rope length is hitch to wreck centre
    const len = Math.hypot(dx, dz);
    if (len > 18) { this.dropLoad('Rope snapped'); return; }
    if (len <= ROPE) { this.tension = 0; return; }
    const cv = w.body.linvel(), vv = v.body.linvel();
    const apart = ((vv.x - cv.x) * dx + (vv.z - cv.z) * dz) / len;
    const accel = Math.max(0, Math.min(8, (len - ROPE) * 5 + apart * 1.8));
    this.tension = accel;
    if (accel <= 0) return;
    const mag = w.spec.mass * accel * dt / len;
    _pull.x = dx * mag; _pull.y = 0; _pull.z = dz * mag;
    _pt.x = w.position.x + _wfwd.x * 1.8; _pt.y = w.position.y; _pt.z = w.position.z + _wfwd.z * 1.8; // front bumper hook
    w.body.applyImpulseAtPoint(_pull, _pt, true);
    _pull.x = -_pull.x; _pull.z = -_pull.z;
    _pt.x = hx; _pt.y = v.position.y; _pt.z = hz;
    v.body.applyImpulseAtPoint(_pull, _pt, true); // the tow car feels the weight
    v.body.wakeUp(); w.body.wakeUp();
  }

  private updateHauling(dt: number) {
    const v: any = this.towVehicle;
    if (!v || v !== this.game.player.vehicle || v.destroyed || !this.game.vehicles.includes(v)) {
      this.dropLoad('You left the tow vehicle');
      return;
    }
    if (!this.wreckAlive()) { this.dropLoad('Wreck lost'); return; }
    const d = Math.min(dt, 0.05);
    const speed = v.speed as number;
    this.syncWreckFromVehicle();
    const yaw = v.yaw ?? 0;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const hx = v.position.x - fx * HITCH_BACK, hz = v.position.z - fz * HITCH_BACK;
    const sx = this.wreck.x - hx, sz = this.wreck.z - hz;
    this.swing = Math.abs(Math.atan2(fx * sz - fz * sx, fx * sx + fz * sz));
    this.maxSwing = Math.max(this.maxSwing, this.swing);
    if (this.swing > 0.35) this.roughTime += d;
    if (this.swing > SWING_LIMIT) {
      this.swingTimer += d;
      if (this.swingTimer > 0.6) { this.dropLoad('Hook swung too far'); return; }
    } else this.swingTimer = 0;
    if (speed > MAX_HAUL_SPEED) {
      this.overTimer += dt;
      if (this.overTimer > 1) { this.dropLoad('Too fast over 15 m/s'); return; }
    } else this.overTimer = Math.max(0, this.overTimer - dt * 2);
    if (speed < -0.5) {
      this.reverseTimer += dt;
      if (this.reverseTimer > 0.5) { this.dropLoad('Reversing with a load'); return; }
    } else this.reverseTimer = 0;
    this.setWreckVisible(true);
    if (this.cable) {
      const len = Math.hypot(this.wreck.x - hx, 1.4 - 0.7, this.wreck.z - hz) || 1;
      this._dir.set((this.wreck.x - hx) / len, (0.7 - 1.4) / len, (this.wreck.z - hz) / len);
      this.cable.position.set((hx + this.wreck.x) / 2, 1.05, (hz + this.wreck.z) / 2);
      this.cable.scale.set(1, len, 1);
      this.cable.quaternion.setFromUnitVectors(this._up, this._dir);
      this.cable.visible = true;
    }
    if (Math.hypot(v.position.x - PAD.x, v.position.z - PAD.z) < 6.5 && Math.abs(speed) < 8) this.deliver();
  }

  private offerInteract(o: any) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  update(dt: number) {
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) {
      this.jobsToday = 0; this.nearWreck = null; this.farWreck = null; this.dispatchesMade = false;
      if (this.phase !== 'idle') { this.phase = 'idle'; this.towVehicle = null; if (this.cable) this.cable.visible = false; this.removeWreckVehicle(); this.setWreckVisible(false); }
    }
    this.prevTod = tod;

    const p = this.game.player.position;
    const padDist = Math.hypot(p.x - PAD.x, p.z - PAD.z);
    const nearPad = padDist < 600;
    const nearWreck = this.phase !== 'idle' && Math.hypot(p.x - this.wreck.x, p.z - this.wreck.z) < 600;

    if (this.phase === 'hauling') this.updateHauling(dt);
    if (this.phase !== 'idle' && nearWreck) this.setWreckVisible(true);

    if (this.phase === 'toWreck' && nearWreck && this.game.player.vehicle) {
      const v: any = this.game.player.vehicle;
      if (Math.hypot(v.position.x - this.wreck.x, v.position.z - this.wreck.z) < 9) {
        this.offerInteract({
          id: 'tow-hook', x: this.wreck.x, y: 1.2, z: this.wreck.z, r: 9, priority: 5,
          vehicleOk: true,
          label: this.eligible(v) ? `Hook the ${this.wreck.kind} - ${Math.round(this.wreck.mass)} kg, 6 m rope` : 'Hook only from a tow or truck kind',
          act: () => this.hook(),
        });
      }
    }
    if (this.phase === 'hauling' && this.towVehicle) {
      const v: any = this.towVehicle;
      this.offerInteract({
        id: 'tow-unhook', x: v.position.x, y: 1.2, z: v.position.z, r: 4, priority: 5,
        vehicleOk: true, label: 'Unhook the wreck - it drops where it sits',
        act: () => this.unhook(),
      });
    }

    const atPad = this.phase === 'idle' && this.jobsToday < MAX_PER_DAY && nearPad && padDist < 12;
    if (atPad) this.ensureDispatches();
    this.nearMark.setVisible(!!atPad && !!this.nearWreck);
    this.farMark.setVisible(!!atPad && !!this.farWreck);
    if (atPad) {
      const v: any = this.game.player.vehicle;
      const take = (tier: 'near' | 'far', spot: { x: number; z: number }, w: Wreck | null) => {
        if (!w) return;
        this.offerInteract({
          id: `tow-dispatch-${tier}`, x: spot.x, y: 1.2, z: spot.z, r: 4.5, priority: 4,
          label: this.dispatchLabel(tier, w, v),
          act: () => {
            if (this.eligible(v)) this.startJob(tier);
            else if (!this.towTruckAlive()) { this.spawnTowTruck(); this.game.bus.emit('toast', { big: 'TOW TRUCK READY', small: 'Climb in, then take the dispatch again' }); }
            else this.game.bus.emit('toast', { big: 'TOW TRUCK ON THE PAD', small: 'Climb into the orange tow truck first' });
          },
        });
      };
      take('near', NEAR_SPOT, this.nearWreck);
      take('far', FAR_SPOT, this.farWreck);
    }

    if (nearPad || nearWreck) {
      if (this.phase === 'toWreck') this.game.frameBlips.push({ x: this.wreck.x, z: this.wreck.z, color: this.wreck.tier === 'far' ? '#ffd23f' : '#ff8a1e', size: 11 });
      else if (this.phase === 'hauling') this.game.frameBlips.push({ x: PAD.x, z: PAD.z, color: '#3cdc5a', size: 11 });
      else if (this.jobsToday < MAX_PER_DAY) this.game.frameBlips.push({ x: PAD.x, z: PAD.z, color: '#ffd23f', size: 8 });
    }

    let text = '';
    if (this.phase === 'toWreck') {
      const d = Math.round(Math.hypot(p.x - this.wreck.x, p.z - this.wreck.z));
      text = `RECOVERY ${this.jobsToday + 1}/${MAX_PER_DAY} - WRECK ${d} m${this.drops ? ` - ${this.drops} DROP${this.drops > 1 ? 'S' : ''}` : ''}`;
    } else if (this.phase === 'hauling') {
      const v: any = this.towVehicle;
      const swingPct = Math.round(Math.min(1.2, Math.abs(this.swing)) / 1.2 * 100);
      text = `HAULING ${this.wreck.kind} ${Math.round(this.wreck.mass)} kg - PAD ${Math.round(Math.hypot(p.x - PAD.x, p.z - PAD.z))} m - ${v ? Math.round(Math.abs(v.speed)) : 0} m/s - SWING ${swingPct}%${this.tension > 3 ? ' - ROPE TAUT' : ''}${swingPct > 70 ? ' - STEADY!' : ''}`;
    } else if (atPad && this.nearWreck && this.farWreck) {
      text = `NEAR ${this.nearWreck.kind} ${Math.round(this.nearWreck.dist)} m ${this.nearWreck.pay} dollars - FAR ${this.farWreck.kind} ${Math.round(this.farWreck.dist)} m ${this.farWreck.pay} dollars (${this.jobsToday}/${MAX_PER_DAY})`;
    } else if (padDist < 12 && this.jobsToday >= MAX_PER_DAY) {
      text = 'RECOVERY QUOTA DONE FOR TODAY';
    }
    if (text !== this.lastStatus) {
      this.lastStatus = text;
      if (this.status) this.status.textContent = text;
    }
    if (this.status) this.status.style.display = text ? '' : 'none';
  }
}
