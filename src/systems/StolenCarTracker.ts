/**
 * S1076 - Stolen Car Tracker: follow the blip, take the keys.
 * Phone-wide (no anchor): the STOLEN CAR TRACKER phone app (R15) lists up
 * to 3 driver-less parked cars 100-250 m away with district hints. Tapping
 * one drops the one blip (R8) on it and starts a 30 s owner-return timer;
 * the owner walks back from 28 m out. Hold to work 1 s at the car to take
 * the keys (+PAY.petty each). 3 steals inside 4 minutes pays PAY.gig.
 * Catching the returning owner within 3 m startles him and buys 10 s;
 * a steal while wanted adds 25 heat. Stealing uses real game.vehicles
 * entries only - if that feed is missing the app is toast-only.
 * Perf: 1 Hz scan, one blip, one owner ped, DOM built only by rows()
 * (i.e. only while the phone app is open).
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const OWNER_SECONDS = 30;
const OWNER_START_DIST = 28;
const CATCH_DIST = 3;
const CATCH_BONUS = 10;
const WINDOW_SECONDS = 240;
const STEALS_FOR_GIG = 3;
const STEAL_RANGE = 4.2;
const SKIP_KINDS = new Set(['police', 'firetruck', 'ambulance', 'bus', 'garbage-truck', 'tractor', 'tractor-police', 'tractor-shovel', 'truck', 'truck-flat', 'delivery', 'delivery-flat']);

interface Candidate {
  car: Vehicle;
  dist: number;
  district: string;
  ownerLeft: number; // seconds until the owner gets back (only set once targeted)
}

export class StolenCarTracker implements System {
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private blip: Blip = { x: 0, z: 0, color: '#ff4040', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private scanAcc = 0;
  private candidates: Candidate[] = [];
  private target: Candidate | null = null;
  private stolen = new Set<Vehicle>();
  private stealsInWindow = 0;
  private windowEndsAt = 0; // game.time; 0 = no window running
  private totalSteals = 0;
  private owner: CharacterModel | null = null;
  private ownerSpeed = 0;
  private catchCd = 0;
  private started = false;

  constructor(private game: Game) {
    (game as any).stolenCarTracker = this;
    this.group.name = 'stolen-car-tracker';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 2.5, color: 0xff4040, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 0.6, sy: 8, sz: 0.6, color: 0xff4040, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9a9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.clearTarget('Down - tracker lost'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'stolen tracker', name: 'STOLEN CAR TRACKER', glyph: 'S', bg: '#8c1c2e',
        rows: () => this.rows(),
      });
    } catch { /* phone optional */ }
  }

  private hasVehicleFeed(): boolean {
    return Array.isArray((this.game as any).vehicles) && typeof this.game.nearestVehicle === 'function';
  }

  private districtName(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
  }

  /** 1 Hz: rebuild the 3 closest driver-less parked cars. */
  private scan() {
    if (!this.hasVehicleFeed()) { this.candidates = []; return; }
    const p = this.game.player.position;
    const pool: Candidate[] = [];
    for (const v of this.game.vehicles) {
      if (!v || v.destroyed || v.driver || this.stolen.has(v)) continue;
      if (this.game.player.vehicle === v || SKIP_KINDS.has(v.kind) || v.spec?.fixedPaint) continue;
      if (Math.abs(v.speed) > 0.5) continue; // parked only
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z);
      if (d < 50 || d > 350) continue;
      pool.push({ car: v, dist: d, district: this.districtName(v.position.x, v.position.z), ownerLeft: 0 });
    }
    pool.sort((a, b) => a.dist - b.dist);
    const strict = pool.filter((c) => c.dist >= 100 && c.dist <= 250);
    this.candidates = strict.length >= 3 ? strict.slice(0, 3) : pool.slice(0, 3);
    // Keep the target fresh (car may have moved / been taken).
    if (this.target) {
      const fresh = pool.find((c) => c.car === this.target!.car);
      if (!fresh || fresh.car.destroyed || fresh.car.driver || this.game.player.vehicle === fresh.car) {
        this.clearTarget('That car is gone');
      } else {
        this.target.dist = fresh.dist;
        this.target.district = fresh.district;
      }
    }
    // First sighting: drop a blip straight away so the tracker is visible.
    if (!this.target && !this.started && this.candidates.length && !this.game.dead) {
      this.started = true;
      this.select(this.candidates[0], true);
    }
  }

  private rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const head: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void } = {
      t: 'STOLEN CAR TRACKER',
      s: this.windowEndsAt > this.game.time
        ? `${this.stealsInWindow}/${STEALS_FOR_GIG} steals - ${Math.max(0, Math.ceil(this.windowEndsAt - this.game.time))}s left for the ${PAY.gig} dollar gig`
        : `3 steals in ${WINDOW_SECONDS / 60} min pays ${PAY.gig} dollars - each car ${PAY.petty} dollars`,
      c: '#ff8080',
    };
    if (!this.hasVehicleFeed()) {
      return [head, { t: 'No vehicle feed', s: 'Tracking is toast-only right now - check back', c: '#ffb02e',
        act: () => this.game.hud.toast('STOLEN CAR TRACKER', 'No vehicle feed available - toast-only tracking') }];
    }
    if (!this.candidates.length) {
      return [head, { t: 'Scanning streets...', s: 'No parked cars 100-250 m away yet', dim: true }];
    }
    const out = [head];
    for (const c of this.candidates) {
      const isTarget = this.target?.car === c.car;
      out.push({
        t: `${c.car.spec?.name ?? c.car.kind} - ${c.district}`,
        s: isTarget
          ? `TRACKED - ${Math.round(c.dist)} m away, owner back in ${Math.max(0, Math.ceil(this.target!.ownerLeft))}s - follow the blip`
          : `${Math.round(c.dist)} m away - tap to drop a blip, owner has ${OWNER_SECONDS}s`,
        c: isTarget ? '#ff4040' : '#ffd23f',
        act: () => this.select(c, false),
      });
    }
    if (this.target) out.push({ t: 'Clear blip', s: 'Drop the current target', dim: true, act: () => this.clearTarget('Blip cleared') });
    return out;
  }

  private select(c: Candidate, silent: boolean) {
    if (this.disposed || c.car.destroyed || c.car.driver) return;
    this.target = c;
    c.ownerLeft = OWNER_SECONDS;
    this.spawnOwner(c);
    this.catchCd = 0;
    if (!silent) {
      this.game.hud.toast('TARGET MARKED', `${c.car.spec?.name ?? c.car.kind} in ${c.district} - follow the blip, owner returns in ${OWNER_SECONDS}s`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private spawnOwner(c: Candidate) {
    this.dropOwner();
    const p = this.game.player.position;
    const dx = c.car.position.x - p.x, dz = c.car.position.z - p.z;
    const len = Math.hypot(dx, dz) || 1;
    // Owner starts just beyond the car on the far side from the player and walks in.
    const ox = c.car.position.x + (dx / len) * OWNER_START_DIST;
    const oz = c.car.position.z + (dz / len) * OWNER_START_DIST;
    const m = new CharacterModel(Math.random() < 0.5 ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('casual', Math.random() < 0.5, () => 0.3 + Math.random() * 0.4)); } catch { /* default look */ }
    m.object.position.set(ox, 0, oz);
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.owner = m;
    this.ownerSpeed = OWNER_START_DIST / OWNER_SECONDS;
  }

  private dropOwner() {
    if (this.owner) { this.group.remove(this.owner.object); this.owner = null; }
  }

  private clearTarget(why: string) {
    if (!this.target) return;
    this.target = null;
    this.dropOwner();
    this.ring.setVisible(false); this.beam.setVisible(false);
    if (why) this.game.hud.toast('TRACKER', why);
  }

  private steal() {
    const t = this.target;
    if (!t || t.car.destroyed) { this.clearTarget('That car is gone'); return; }
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    this.stolen.add(t.car);
    this.totalSteals++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stolen car keys' });
    this.game.bus.emit('crime', { kind: 'car-theft', heat: wanted ? 25 : 0, position: t.car.position.clone() });
    if (wanted) { try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ } }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.windowEndsAt <= this.game.time) { this.stealsInWindow = 0; this.windowEndsAt = this.game.time + WINDOW_SECONDS; }
    this.stealsInWindow++;
    const gotGig = this.stealsInWindow >= STEALS_FOR_GIG;
    if (gotGig) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'three stolen cars gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stolen-car-tracker', text: `3 cars in ${WINDOW_SECONDS / 60} minutes` });
      this.game.hud.toast('GIG PAID!', `3 cars stolen - +${PAY.gig} dollars on top of ${STEALS_FOR_GIG * PAY.petty} dollars`);
      this.stealsInWindow = 0; this.windowEndsAt = 0;
    } else {
      this.game.hud.toast('KEYS TAKEN!', `+${PAY.petty} dollars - ${this.stealsInWindow}/${STEALS_FOR_GIG} for the ${PAY.gig} dollar gig${wanted ? ' - wanted: +25 heat' : ''}`);
    }
    this.clearTarget('');
    this.scan();
  }

  update(dt: number) {
    if (this.disposed) return;
    this.scanAcc += dt;
    if (this.scanAcc >= 1) { this.scanAcc -= 1; this.scan(); }
    if (this.windowEndsAt && this.game.time >= this.windowEndsAt) {
      this.windowEndsAt = 0; this.stealsInWindow = 0;
      this.setHud('');
    }
    if (this.catchCd > 0) this.catchCd -= dt;
    const t = this.target;
    if (!t || t.car.destroyed) { this.ring.setVisible(false); this.beam.setVisible(false); this.setHud(''); return; }
    const carPos = t.car.position;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - carPos.x, p.z - carPos.z);
    // Owner walks home; expiry means he got back first.
    t.ownerLeft -= dt;
    if (this.owner) {
      const op = this.owner.object.position;
      const dx = carPos.x - op.x, dz = carPos.z - op.z, d = Math.hypot(dx, dz);
      if (d > 1.2) {
        const step = Math.min(d - 1.2, this.ownerSpeed * dt);
        op.x += (dx / d) * step; op.z += (dz / d) * step;
        this.owner.object.rotation.y = Math.atan2(dx, dz);
        this.owner.update(dt);
      }
      // Caught within 3 m: the owner startles and his return is delayed 10 s.
      if (this.catchCd <= 0 && Math.hypot(p.x - op.x, p.z - op.z) < CATCH_DIST) {
        this.catchCd = 2;
        t.ownerLeft += CATCH_BONUS;
        this.game.hud.toast('OWNER STARTLED!', 'Caught him within 3 m - return delayed 10 seconds');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      }
    }
    if (t.ownerLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stolen-car-tracker', text: 'Owner got back to the car' });
      this.clearTarget('Owner got back first - pick another car');
      this.scan();
      return;
    }
    // One blip, one pulsing marker at the live car position.
    this.blip.x = carPos.x; this.blip.z = carPos.z;
    this.game.frameBlips.push(this.blip);
    const pulse = 2.5 + Math.sin(this.game.time * 5) * 0.35;
    this.ring.set(carPos.x, 0.06, carPos.z, pulse);
    this.ring.setVisible(true);
    this.beam.set(carPos.x, 0, carPos.z, 1);
    this.beam.setVisible(true);
    if (!this.game.dead && !this.game.player.vehicle && dist <= STEAL_RANGE) {
      (this.game as any).interact?.offer({
        id: 'stolen-car-keys', x: carPos.x, y: 1, z: carPos.z, r: STEAL_RANGE, priority: 6, hold: 1,
        label: `Take the keys - hold to work, +${PAY.petty} dollars${(this.game.wanted?.level ?? 0) > 0 ? ' (wanted +25 heat)' : ''}`,
        act: () => this.steal(),
      });
    }
    const gigLeft = this.windowEndsAt > this.game.time
      ? ` - ${this.stealsInWindow}/${STEALS_FOR_GIG} gig, ${Math.ceil(this.windowEndsAt - this.game.time)}s left`
      : '';
    this.setHud(`STOLEN CAR - ${t.car.spec?.name ?? t.car.kind} - ${Math.round(dist)} m - owner back in ${Math.ceil(t.ownerLeft)}s - hold at the car to take keys${gigLeft}`);
  }

  busy(): boolean { return !!this.target; }

  debug() {
    return {
      active: !!this.target, visible: !!this.target,
      candidates: this.candidates.length,
      target: this.target ? { kind: this.target.car.kind, dist: Math.round(this.target.dist), ownerLeft: Math.round(this.target.ownerLeft * 10) / 10 } : null,
      stealsInWindow: this.stealsInWindow, totalSteals: this.totalSteals,
      hasFeed: this.hasVehicleFeed(), owner: !!this.owner,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.dropOwner();
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    this.target = null; this.candidates = [];
    delete (this.game as any).stolenCarTracker;
  }
}
