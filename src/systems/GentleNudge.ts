import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 574, CZ = 11;
const SLOT_X = 585;
const NEAR = 300;
const RUN_TIME = 240;
const NUDGE = 0.5;
const ROLL_TIME = 0.35;
const SLOT_Z = [-14, -7, 0, 7, 14];
const KINDS = ['sedan', 'hatchback-sports', 'muscle', 'suv', 'van'];
const PAINTS = [0x2a6fd8, 0xd8b42a, 0x2fae5e, 0xb84a9e, 0xd86a2a];

interface Target {
  vehicle: Vehicle | null;
  mesh: THREE.Group | null;
  startX: number; startZ: number;
  slotX: number; slotZ: number;
  done: boolean;
  rollT: number; rollFromX: number; rollFromZ: number; rollDx: number; rollDz: number;
  fallbackCd: number;
}

export class GentleNudge implements System {
  static anchor = { x: 574, z: 11, r: 140 };
  private group = new THREE.Group();
  private targets: Target[] = [];
  private rings: InstHandle[] = [];
  private coneBatch: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private dents = 0;
  private scored = 0;
  private fallback = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).gentleNudge = this;
    this.group.name = 'gentle-nudge';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.spawnTargets();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('impact', (e) => this.onImpact(e));
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: SLOT_X + 0.6, y: 4.2, z: CZ - 19, rotY: -Math.PI / 2, text: 'TAP', color: 0xffd23f });
    props.add(this.group, 'sign', { x: SLOT_X, z: CZ - 19, rotY: -Math.PI / 2, text: 'TAP GENTLY', color: 0xffd23f });
    props.add(this.group, 'barrier', { x: SLOT_X, z: CZ + 19, rotY: 0, color: 0xff7722 });
    props.add(this.group, 'barrier', { x: SLOT_X - 4, z: CZ - 19, rotY: Math.PI / 2, color: 0xff7722 });
    for (const z of SLOT_Z) {
      this.rings.push(inst.add('ring', { x: SLOT_X, y: 0.06, z: CZ + z, scale: 1.7, color: 0xffd23f, owner: this.group }));
    }
    this.coneBatch = inst.batch(prop('coneUnit'), SLOT_Z.length * 2, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7722 });
    for (let i = 0; i < SLOT_Z.length; i++) {
      this._m.compose(this._v.set(SLOT_X, 0, CZ + SLOT_Z[i] - 2.6), this._q.identity(), this._s);
      this.coneBatch.setMatrixAt(i * 2, this._m);
      this._m.compose(this._v.set(SLOT_X, 0, CZ + SLOT_Z[i] + 2.6), this._q.identity(), this._s);
      this.coneBatch.setMatrixAt(i * 2 + 1, this._m);
    }
  }

  private spawnTargets() {
    const useReal = typeof (this.game as any).spawnVehicle === 'function';
    this.fallback = !useReal;
    for (let i = 0; i < SLOT_Z.length; i++) {
      const t: Target = {
        vehicle: null, mesh: null, startX: SLOT_X - 4, startZ: CZ + SLOT_Z[i],
        slotX: SLOT_X, slotZ: CZ + SLOT_Z[i], done: false,
        rollT: 0, rollFromX: 0, rollFromZ: 0, rollDx: 1, rollDz: 0, fallbackCd: 0,
      };
      if (useReal) {
        try {
          const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
          const v = this.game.spawnVehicle(kind, new THREE.Vector3(t.startX, 0.9, t.startZ), 0, PAINTS[i]);
          if (v) { v.input.handbrake = true; t.vehicle = v; }
        } catch { t.vehicle = null; }
      }
      if (!t.vehicle) this.buildFallbackCar(t, PAINTS[i]);
      this.targets.push(t);
    }
  }

  private buildFallbackCar(t: Target, color: number) {
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2); body.translate(0, 0.55, 0);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.0); cabin.translate(0, 1.05, -0.2);
    const geo = mergeGeometries([body.toNonIndexed(), cabin.toNonIndexed()], false);
    if (!geo) return;
    this.myGeos.push(geo);
    const g = new THREE.Group();
    const m = new THREE.Mesh(geo, mats.std({ color, roughness: 0.4, metalness: 0.4 }));
    m.castShadow = true;
    g.add(m);
    g.position.set(t.startX, 0, t.startZ);
    this.group.add(g);
    t.mesh = g;
  }

  private place(t: Target, x: number, z: number) {
    if (t.vehicle && !t.vehicle.destroyed) {
      try {
        const tr = t.vehicle.body.translation();
        t.vehicle.body.setTranslation({ x, y: tr.y, z }, true);
        t.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        t.vehicle.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        (t.vehicle.body as any).wakeUp?.();
      } catch { /* body gone */ }
    } else if (t.mesh) {
      t.mesh.position.set(x, 0, z);
    }
  }

  private currentPos(t: Target): { x: number; z: number } {
    if (t.vehicle) { const p = t.vehicle.position; return { x: p.x, z: p.z }; }
    if (t.mesh) return { x: t.mesh.position.x, z: t.mesh.position.z };
    return { x: t.startX, z: t.startZ };
  }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (!(h >= 11 && h < 19)) { this.game.hud.toast('TAP LOT CLOSED', 'Opens 11:00 to 19:00'); return; }
    for (const t of this.targets) {
      t.done = false; t.rollT = 0;
      this.place(t, t.startX, t.startZ);
      if (t.vehicle) t.vehicle.input.handbrake = true;
    }
    this.running = true; this.timeLeft = RUN_TIME; this.dents = 0; this.scored = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'gentle-nudge', text: 'Nudge 5 cars into their slots - soft taps only' });
    this.game.hud.toast('GENTLE NUDGE', 'Slow taps under 3 km/h. Over 8 km/h dents the car.');
    this.refreshRings();
  }

  stop(finished: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'abandon', id: 'gentle-nudge', text: finished ? 'All five parked' : 'Tap run ended' });
    this.refreshRings();
  }

  busy(): boolean { return this.running; }

  private refreshRings() {
    for (let i = 0; i < this.targets.length; i++) {
      this.rings[i]?.setColor(this.targets[i].done ? 0x3cdc5a : this.running ? 0xffd23f : 0x9a9a9a);
    }
  }

  private onImpact(e: { vehicle: Vehicle; other: Vehicle | null }) {
    if (this.disposed || !this.running || !e.other || e.vehicle !== this.game.player.vehicle) return;
    let target: Target | null = null;
    for (const t of this.targets) if (t.vehicle === e.other) { target = t; break; }
    if (!target || target.done || target.rollT > 0) return;
    const kmh = e.vehicle.speedKmh;
    if (kmh < 3) this.nudge(target, e.vehicle);
    else if (kmh > 8) this.dent(target);
  }

  private nudge(t: Target, driver: Vehicle) {
    const lv = driver.body.linvel();
    let dx = lv.x, dz = lv.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.1) { const f = driver.forward(this._v); dx = f.x; dz = f.z; }
    else { dx /= len; dz /= len; }
    const p = this.currentPos(t);
    t.rollFromX = p.x; t.rollFromZ = p.z; t.rollDx = dx; t.rollDz = dz;
    t.rollT = ROLL_TIME;
  }

  private dent(t: Target) {
    this.dents++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    t.rollT = 0;
    this.place(t, t.startX, t.startZ);
    this.game.hud.toast('DENTED', 'Too hard - car reset, 10 seconds lost');
    this.game.bus.emit('mission', { kind: 'objective', id: 'gentle-nudge', text: `Dented! ${this.dents} dent${this.dents > 1 ? 's' : ''}` });
    if (this.timeLeft <= 0) this.failRun();
  }

  private failRun() {
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'gentle-nudge', text: 'Out of time' });
    this.game.hud.toast('OUT OF TIME', `${this.scored} of 5 parked`);
    this.refreshRings();
  }

  private checkSlot(t: Target) {
    if (t.done) return;
    const p = this.currentPos(t);
    if ((p.x - t.slotX) ** 2 + (p.z - t.slotZ) ** 2 < 1.21) {
      t.done = true; this.scored++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gentle nudge park' });
      this.game.hud.toast('PARKED GENTLY', `+${PAY.job} dollars - ${this.scored} of 5`);
      if (this.scored >= this.targets.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gentle nudge perfect run' });
        this.game.hud.toast('ALL FIVE, NO DENTS NEEDED', `Bonus +${PAY.gig} dollars`);
        this.stop(true);
      }
      this.refreshRings();
    }
  }

  private stepFallback(dt: number) {
    const pv = this.game.player.vehicle;
    if (!pv) return;
    for (const t of this.targets) {
      if (t.vehicle || t.done || t.rollT > 0) continue;
      t.fallbackCd -= dt;
      const p = this.currentPos(t);
      const dx = pv.position.x - p.x, dz = pv.position.z - p.z;
      if (dx * dx + dz * dz < 5.3 && pv.speedKmh < 3 && t.fallbackCd <= 0) {
        t.fallbackCd = 0.4;
        this.nudge(t, pv);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    if (!this.running) {
      const p = this.game.player.position;
      const open = this.game.gfx.timeOfDay >= 11 && this.game.gfx.timeOfDay < 19;
      if (open && (p.x - SLOT_X) ** 2 + (p.z - (CZ - 19)) ** 2 < 64 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'gentle-nudge-start', x: SLOT_X, y: 1, z: CZ - 19, r: 8, priority: 3, vehicleOk: true,
          label: `Start the tap run - 5 cars, ${PAY.job} dollars each`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.failRun(); return; }
    for (const t of this.targets) {
      if (t.rollT > 0) {
        t.rollT -= dt;
        const k = Math.min(1, 1 - t.rollT / ROLL_TIME);
        const ease = k * k * (3 - 2 * k);
        this.place(t, t.rollFromX + t.rollDx * NUDGE * ease, t.rollFromZ + t.rollDz * NUDGE * ease);
        if (t.rollT <= 0) this.checkSlot(t);
      }
    }
    if (this.fallback) this.stepFallback(dt);
    // blip the next unparked slot
    for (const t of this.targets) if (!t.done) { this.blip.x = t.slotX; this.blip.z = t.slotZ; this.game.frameBlips.push(this.blip); break; }
    this.setHud(`TAP ${this.scored}/5 - ${Math.ceil(this.timeLeft)}s left - ${this.dents} dent${this.dents === 1 ? '' : 's'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, scored: this.scored, dents: this.dents, timeLeft: Math.ceil(this.timeLeft), targets: this.targets.length, fallback: this.fallback };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const t of this.targets) {
      if (t.vehicle && !t.vehicle.destroyed && this.game.player.vehicle !== t.vehicle) {
        try { this.game.removeVehicle(t.vehicle); } catch { /* already gone */ }
      }
      if (t.mesh) { this.group.remove(t.mesh); t.mesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
    }
    this.targets.length = 0;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    if (this.coneBatch) { for (const h of this.coneBatch.handles) h.remove(); this.coneBatch = null; }
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).gentleNudge;
  }
}
