/**
 * S892 - Tow Theft Recovery: steal it back, drive it home.
 * Daytime (08:00-20:00) at the tow lot (-140, -106): dispatch puts a stolen
 * car at a blipped rival lot. Park beside it and hold 2 s to attach the tow,
 * then drive it home to the impound blip. Each recovery pays PAY.petty;
 * three recoveries pay PAY.gig. Once per run a rival tow driver drives out
 * to steal the towed car back - get close to fend him off, or lose the run.
 * Builds on TowFleet / TowDriver when present (queried with ?.), otherwise
 * spawns its own sedan + tow truck. At most 2 spawned cars, one blip.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const LOT = { x: -140, z: -106 };
const OPEN_HOUR = 8;
const CLOSE_HOUR = 20;
const DURATION = 300;
const NEED = 3;
const ATTACH_HOLD = 2;
const REACH = 9;
const NEAR = 340;
const RIVAL_DELAY = 10;
const STEAL_TIME = 1.5;
const TOW_KIND = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck';
const ROAD_LINES = [-410, -328, -246, -164, -82, 0, 82, 164, 246, 328, 410];
const CAR_KINDS = ['sedan', 'hatchback', 'suv', 'coupe'].filter((k) => k in VEHICLE_SPECS);

export class TowTheftRecovery implements System {
  static anchor = { x: LOT.x, z: LOT.z, r: 60 };

  private group = new THREE.Group();
  private phase: 'idle' | 'hunt' | 'hauling' = 'idle';
  private stolen: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private rivalLot = { x: 0, z: 0 };
  private deadline = 0;
  private recoveries = 0;
  private completions = 0;
  private rivalTimer = -1; // <0 = not triggered yet this run
  private stealProgress = 0;
  private fended = false;
  private rivalRetreating = false;
  private ring: InstHandle;
  private homeRing: InstHandle;
  private rivalRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private visible = false;
  private disposed = false;
  private acc = 0;

  constructor(private game: Game) {
    (game as any).towTheftRecovery = this;
    this.group.name = 'tow-theft-recovery';
    this.buildLot();
    this.ring = inst.add('ring', { x: LOT.x, y: 0.06, z: LOT.z, scale: 4, color: 0xff3344, owner: this.group, visible: false });
    this.homeRing = inst.add('ring', { x: LOT.x, y: 0.06, z: LOT.z, scale: 5, color: 0x3cdc5a, owner: this.group, visible: false });
    this.rivalRing = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3.5, color: 0xff8a1e, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.fail('YOU WENT DOWN', 'The stolen car got away'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'tow-theft', name: 'TOW THEFT', glyph: 'T', bg: '#b03a2e',
          rows: () => [
            { t: 'Tow lot', s: this.open() ? (this.phase === 'idle' ? 'Open 08:00-20:00 - go steal it back' : `${this.phase} - ${Math.max(0, Math.ceil(this.deadline - this.game.time))}s left`) : 'Closed 08:00-20:00', c: '#ffd23f' },
            { t: 'Recoveries', s: `${this.recoveries}/${NEED} - ${NEED} pays ${PAY.gig} dollars`, c: '#3cdc5a' },
          ],
        });
      }
    } catch { /* phone not ready */ }
  }

  debug() {
    let fleet: unknown = null; let driver: unknown = null;
    try { fleet = this.game.feature<any>('TowFleet')?.debug?.() ?? null; } catch { /* streamed out */ }
    try { driver = this.game.feature<any>('TowDriver')?.debug?.() ?? null; } catch { /* streamed out */ }
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase,
      recoveries: this.recoveries, of: NEED, completions: this.completions,
      rival: this.rivalTimer >= 0, fended: this.fended, steal: Math.round(this.stealProgress * 10) / 10,
      fleet: fleet ? (fleet as any).active === true : null,
      driver: driver ? (driver as any).active === true : null,
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private buildLot() {
    // No lot slab any more: the park lawn is the impound. One sign and one
    // barrier mark the dispatch point; the tow cars only appear on a run.
    props.add(this.group, 'sign', { x: LOT.x, z: LOT.z + 2, rotY: Math.PI, text: 'TOW THEFT', color: 0x2f6f8f });
    props.add(this.group, 'barrier', { x: LOT.x + 4.5, z: LOT.z - 2.5, rotY: 0.6, color: 0x9c3226 });
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private pickRivalLot(): { x: number; z: number } {
    for (let tries = 0; tries < 40; tries++) {
      const horiz = Math.random() < 0.5;
      const line = ROAD_LINES[Math.floor(Math.random() * ROAD_LINES.length)];
      const along = -460 + Math.random() * 920;
      const lane = (Math.random() < 0.5 ? 1 : -1) * 2.2;
      const x = horiz ? along : line + lane;
      const z = horiz ? line + lane : along;
      const d = Math.hypot(x - LOT.x, z - LOT.z);
      if (d >= 90 && d <= 175) return { x, z };
    }
    return { x: LOT.x + 110, z: LOT.z - 30 };
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      if (!v) return null;
      v.input.handbrake = true;
      v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private dispatch() {
    if (this.phase !== 'idle' || !this.open()) return;
    this.rivalLot = this.pickRivalLot();
    const kind = CAR_KINDS.length ? CAR_KINDS[Math.floor(Math.random() * CAR_KINDS.length)] : 'sedan';
    this.stolen = this.spawnCar(kind, this.rivalLot.x, this.rivalLot.z, Math.random() * Math.PI * 2, 0xd8121f);
    this.rival = this.spawnCar(TOW_KIND, this.rivalLot.x + 9, this.rivalLot.z + 6, Math.PI / 2, 0xff8a1e);
    if (!this.stolen) { this.cleanupCars(); return; }
    this.phase = 'hunt';
    this.deadline = this.game.time + DURATION;
    this.rivalTimer = -1; this.stealProgress = 0; this.fended = false; this.rivalRetreating = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'tow-theft-recovery', text: 'Steal the car back - follow the blip' });
    this.game.bus.emit('toast', { big: 'STOLEN CAR SPOTTED', small: `${DURATION}s - park beside it and hold to attach the tow` });
    this.game.wanted.addHeat(30);
  }

  private attach() {
    if (this.phase !== 'hunt' || !this.alive(this.stolen)) return;
    this.phase = 'hauling';
    this.rivalTimer = RIVAL_DELAY;
    this.stealProgress = 0;
    this.game.bus.emit('toast', { big: 'TOW ATTACHED', small: 'Drive it home to the impound blip - a rival tow is coming' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private deliver() {
    const s = this.stolen;
    this.stolen = null;
    this.recoveries++;
    const pay = PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'stolen car recovered' });
    if (this.recoveries >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tow theft gig - 3 recovered' });
      this.completions++;
      this.phase = 'idle';
      this.cleanupCars();
      this.game.bus.emit('mission', { kind: 'pass', id: 'tow-theft-recovery' });
      this.game.bus.emit('toast', { big: 'GIG BANKED', small: `3 recoveries home - +${PAY.gig} dollars gig payout` });
      return;
    }
    this.game.bus.emit('toast', { big: 'CAR BANKED', small: `+${pay} dollars - ${this.recoveries}/${NEED} recovered, next dispatch rolling` });
    // Chain the next dispatch immediately so the 3-car loop stays fluid.
    this.phase = 'idle';
    this.cleanupCars();
    this.dispatch();
  }

  private fail(big: string, small: string) {
    const wasLive = this.phase !== 'idle';
    this.phase = 'idle';
    this.recoveries = 0;
    this.rivalTimer = -1; this.stealProgress = 0; this.fended = false;
    this.cleanupCars();
    if (!wasLive) return;
    this.game.bus.emit('mission', { kind: 'fail', id: 'tow-theft-recovery' });
    this.game.bus.emit('toast', { big, small });
  }

  private cleanupCars() {
    for (const v of [this.stolen, this.rival]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.stolen = null; this.rival = null;
    this.ring.setVisible(false);
    this.homeRing.setVisible(false);
    this.rivalRing.setVisible(false);
  }

  /** Steer an AI vehicle toward (tx, tz), using the same input model as other AI drivers. */
  private steerTo(v: Vehicle, tx: number, tz: number, stopDist: number): boolean {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < stopDist) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; return true; }
    let ang = 0;
    try {
      const f = v.forward(new THREE.Vector3()); f.y = 0;
      ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    } catch { ang = Math.atan2(dx, dz) - v.yaw; }
    v.input.handbrake = false;
    v.input.throttle = Math.abs(ang) > 2 ? -0.5 : 0.7;
    v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    return false;
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - LOT.x, p.z - LOT.z) < NEAR;
    this.visible = near || this.phase !== 'idle';
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
    if (this.phase !== 'idle' && !this.open()) { this.fail('LOT CLOSED', 'The 08:00-20:00 window has ended'); return; }
    if (this.phase !== 'idle' && this.game.time > this.deadline) { this.fail('TOO SLOW', 'The stolen car was shipped out'); return; }

    this.acc += dt;
    if (this.acc >= 1) this.acc = 0;

    let text = '';
    if (this.phase === 'idle') {
      const d = Math.hypot(p.x - LOT.x, p.z - LOT.z);
      if (d < 12) {
        if (this.open()) {
          this.offer({
            id: 'tow-theft-start', x: LOT.x, y: 1.2, z: LOT.z, r: 12, priority: 4,
            label: `Dispatch recovery - steal it back, ${DURATION}s, ${NEED} pays ${PAY.gig} dollars`,
            act: () => this.dispatch(),
          });
          text = `TOW THEFT OPEN · ${NEED} RECOVERIES = ${PAY.gig} DOLLARS GIG`;
        } else {
          text = 'TOW THEFT CLOSED · OPENS 08:00';
        }
      }
    } else if (this.phase === 'hunt') {
      if (!this.alive(this.stolen)) { this.fail('CAR GONE', 'The stolen car vanished'); return; }
      const v = this.game.player.vehicle;
      const ref = v && !v.destroyed ? v.position : p;
      const dist = Math.hypot(ref.x - this.stolen.position.x, ref.z - this.stolen.position.z);
      this.game.frameBlips.push({ x: this.stolen.position.x, z: this.stolen.position.z, color: '#ff3344', size: 11 });
      this.ring.set(this.stolen.position.x, 0.06, this.stolen.position.z, 4 + Math.sin(this.game.time * 3) * 0.4);
      this.ring.setColor(0xff3344); this.ring.setVisible(true);
      this.homeRing.setVisible(false);
      text = `STOLEN CAR · ${Math.round(dist)}m · ${left}s${dist < REACH && v ? ' · HOLD TO ATTACH' : ''}`;
      if (dist < REACH && v && !v.destroyed) {
        this.offer({
          id: 'tow-theft-attach', x: this.stolen.position.x, y: 1.2, z: this.stolen.position.z, r: REACH, priority: 5,
          hold: ATTACH_HOLD, vehicleOk: true,
          label: `Attach the tow - hold ${ATTACH_HOLD} s`,
          act: () => this.attach(),
        });
      }
    } else {
      // hauling: the stolen car follows behind the player's vehicle.
      if (!this.alive(this.stolen)) { this.fail('TOW LOST', 'The towed car vanished'); return; }
      const v = this.game.player.vehicle;
      const ref = v && !v.destroyed ? v.position : p;
      const distHome = Math.hypot(ref.x - LOT.x, ref.z - LOT.z);
      this.game.frameBlips.push({ x: LOT.x, z: LOT.z, color: '#3cdc5a', size: 11 });
      this.ring.set(this.stolen.position.x, 0.06, this.stolen.position.z, 3.5);
      this.ring.setColor(0x3cdc5a); this.ring.setVisible(true);
      this.homeRing.setVisible(true);
      if (v && !v.destroyed && Math.abs(v.speed ?? 0) > 0.5) {
        // Trail point 7 m behind the player vehicle.
        const back = v.forward(new THREE.Vector3()).multiplyScalar(-7);
        back.y = 0;
        this.steerTo(this.stolen, v.position.x + back.x, v.position.z + back.z, 5);
      } else {
        this.stolen.input.throttle = 0; this.stolen.input.steer = 0; this.stolen.input.handbrake = true;
      }
      // Rival tow driver: arrives once, tries to steal the towed car back.
      if (this.alive(this.rival) && !this.fended) {
        this.rivalRing.set(this.rival.position.x, 0.06, this.rival.position.z, 3.5);
        this.rivalRing.setColor(0xff8a1e); this.rivalRing.setVisible(true);
        if (this.rivalTimer > 0) {
          this.rivalTimer -= dt;
          if (this.rivalTimer <= 0) this.game.bus.emit('toast', { big: 'RIVAL TOW INBOUND', small: 'He is coming to steal it back - stay close' });
        } else if (this.rivalTimer === 0 || this.rivalTimer < 0) {
          // Triggered: chase the stolen car.
          const dRival = Math.hypot(this.rival.position.x - this.stolen.position.x, this.rival.position.z - this.stolen.position.z);
          if (dRival > 9) {
            this.steerTo(this.rival, this.stolen.position.x, this.stolen.position.z, 8);
            this.stealProgress = Math.max(0, this.stealProgress - dt * 0.5);
          } else {
            // At the car: steals it unless the player is close enough to fend him off.
            const dPlayer = Math.hypot(ref.x - this.rival.position.x, ref.z - this.rival.position.z);
            const stealAttempted = this.stealProgress > 0.2;
            if (dPlayer < 10) {
              this.stealProgress = Math.max(0, this.stealProgress - dt * 1.5);
              if (this.stealProgress <= 0 && stealAttempted && !this.fended) {
                this.fended = true; this.rivalRetreating = true;
                this.game.bus.emit('toast', { big: 'RIVAL FENDED OFF', small: 'He is backing off - drive it home' });
              }
            } else {
              this.rival.input.throttle = 0; this.rival.input.steer = 0;
              this.stealProgress += dt;
              if (this.stealProgress >= STEAL_TIME) { this.fail('STOLEN BACK', 'The rival tow took the car'); return; }
            }
          }
        }
      } else if (this.fended && this.alive(this.rival)) {
        // Retreat to the rival lot, then stop.
        this.rivalRing.set(this.rival.position.x, 0.06, this.rival.position.z, 3.5);
        this.rivalRing.setColor(0x8a9098); this.rivalRing.setVisible(true);
        if (this.steerTo(this.rival, this.rivalLot.x, this.rivalLot.z, 6)) this.rivalRetreating = false;
      } else {
        this.rivalRing.setVisible(false);
      }
      text = `HAULING HOME · LOT ${Math.round(distHome)}m · ${left}s${this.rivalTimer > 0 ? ` · RIVAL IN ${Math.ceil(this.rivalTimer)}s` : this.stealProgress > 0 ? ' · RIVAL STEALING IT - GET CLOSE!' : this.fended ? ' · RIVAL FENDED' : ''}`;
      if (v && !v.destroyed && distHome < 7 && Math.abs(v.speed ?? 0) < 8) this.deliver();
    }
    this.setHud(text);
  }

  dispose() {
    this.disposed = true;
    this.cleanupCars();
    this.ring.remove();
    this.homeRing.remove();
    this.rivalRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).towTheftRecovery;
  }
}
