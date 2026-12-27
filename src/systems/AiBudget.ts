import type { Game } from '../core/Game';
import type { Pedestrians } from '../ai/Pedestrians';
import type { Ped } from '../ai/PedTypes';
import { groundY } from '../ai/PedTypes';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';

/**
 * S409 - AI Budget Rings.
 *
 * Distance rings around the player decide how hard pedestrian and traffic
 * AI thinks, without changing behaviour inside 60 m:
 *
 *   <= 60 m   full rate (untouched)
 *   60-150 m  half rate: peds run updatePed every other frame with dt x2,
 *             drivers run Driver.update every other physics step with dt x2
 *   > 150 m   peds get a cheap straight-line path follow (no vehicle-dodge
 *             scan, no avoidance, no activity ticks); drivers keep their
 *             last input and are re-steered only every 20th step, so the
 *             vehicle physics (and FarCars' cheap follower beyond 120 m)
 *             carries them. Cop / pursuit drivers, panicking drivers, the
 *             player's own car and FarCars-demoted cars are never throttled.
 *
 * Caps: 120 active peds (Pedestrians' own adaptive cap already tops out at
 * 90, but a farthest-idle eviction via Pedestrians.release() enforces the
 * hard cap) and 40 active AI vehicles. Traffic's own ambient cap is 24;
 * foreign fleets (buses, couriers, ...) are never despawned here - Traffic
 * owns their lifecycle - the cap is reported in debug() instead.
 *
 * Zero new draw calls, no per-frame allocation: one player-position capture
 * per frame, one squared-distance check per ped / driver per tick, counters
 * only. Wraps Pedestrians.updatePed (instance, once) and
 * Driver.prototype.update (once); dispose() restores both.
 */

const NEAR2 = 60 * 60;
const MID2 = 150 * 150;
const PED_CAP = 120;
const VEH_CAP = 40;

export class AiBudget {
  private game: Game;
  private peds: Pedestrians | null = null;
  private origUpdatePed: ((p: Ped, dt: number) => void) | null = null;
  private origDriverUpdate: ((dt: number, others: Vehicle[]) => void) | null = null;
  private px = 0;
  private pz = 0;
  private pedDepth = 0;
  private capCd = 0;
  // ring counts, refreshed in update() (at most once per frame)
  private pedNear = 0; private pedMid = 0; private pedFar = 0;
  private vehNear = 0; private vehMid = 0; private vehFar = 0;
  private throttledPeds = 0; private throttledDrivers = 0; private skippedDrivers = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).aiBudget = this;
    this.wrapPeds();
    this.wrapDrivers();
  }

  private wrapPeds(): void {
    const p = (this.game as any).pedestrians as Pedestrians | undefined;
    if (!p || this.origUpdatePed || (p as any).__aiBudgetWrapped) return;
    this.peds = p;
    const orig = p.updatePed.bind(p);
    const sync = p.syncVisual.bind(p);
    this.origUpdatePed = orig;
    (p as any).__aiBudgetWrapped = true;
    const self = this;
    p.updatePed = function (ped: Ped, dt: number): void {
      if (self.pedDepth > 0) { orig(ped, dt); return; } // recursive tumble call
      const dx = ped.position.x - self.px, dz = ped.position.z - self.pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > NEAR2 && d2 <= MID2) {
        // half rate: alternate frames, doubled step so speed is unchanged
        const slot = Math.floor(ped.phase * 61) & 1;
        if ((((self.game as any).frame ?? 0) + slot) & 1) { self.throttledPeds++; return; }
        self.pedDepth++;
        try { orig(ped, dt * 2); } finally { self.pedDepth--; }
        return;
      }
      if (d2 > MID2 && (ped.state === 'walk' || ped.state === 'cross' || ped.state === 'idle') && ped.mode !== 'follow') {
        if (self.pathFollow(ped, dt, sync)) return; // moved; arrived -> full update handles arrive()
      }
      self.pedDepth++;
      try { orig(ped, dt); } finally { self.pedDepth--; }
    };
  }

  /** Cheap far-ped motion: straight at the current target, no dodge / avoid / activity logic. */
  private pathFollow(ped: Ped, dt: number, sync: (p: Ped, dt: number, speed?: number) => void): boolean {
    const pos = ped.position;
    const dx = ped.tx - pos.x, dz = ped.tz - pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.7) return false; // arrived: let the full update handle arrive()
    const speed = ped.speedOv || ped.speed || 1.2;
    const step = Math.min(d, speed * dt);
    ped.yaw = Math.atan2(dx / d, dz / d);
    pos.x += (dx / d) * step;
    pos.z += (dz / d) * step;
    pos.y += (groundY(pos.x, pos.z) - pos.y) * Math.min(1, 14 * dt);
    ped.cur = speed;
    sync(ped, dt, speed);
    return true;
  }

  private wrapDrivers(): void {
    if (this.origDriverUpdate || (Driver.prototype as any).__aiBudgetWrapped) return;
    const orig = Driver.prototype.update;
    this.origDriverUpdate = orig;
    (Driver.prototype as any).__aiBudgetWrapped = true;
    const self = this;
    Driver.prototype.update = function (dt: number, others: Vehicle[]): void {
      const car = this.car as Vehicle | undefined;
      if (!car || (car as any)._far || this.hold || !this.civilian || this.panicT > 0 || this.goal) { orig.call(this, dt, others); return; }
      if (car === self.game.player?.vehicle) { orig.call(this, dt, others); return; }
      const dx = car.position.x - self.px, dz = car.position.z - self.pz;
      const d2 = dx * dx + dz * dz;
      if (d2 <= NEAR2) { orig.call(this, dt, others); return; }
      const slot = ((this as any)._aiBudgetTick = (((this as any)._aiBudgetTick ?? 0) + 1) & 31);
      if (d2 <= MID2) {
        if (slot & 1) { self.throttledDrivers++; return; } // half rate
        orig.call(this, dt * 2, others);
        return;
      }
      // > 150 m: keep last input, re-steer only every 20th step
      if (slot % 20 === 0) orig.call(this, dt * 20, others); else self.skippedDrivers++;
    };
  }

  update(dt: number): void {
    const pp = this.game.player?.position;
    if (pp) { this.px = pp.x; this.pz = pp.z; }
    if (!this.peds) this.wrapPeds();

    // ped ring counts + hard cap (farthest idle walker, same eviction shape as Pedestrians.trim)
    const peds = this.peds;
    if (peds) {
      this.pedNear = 0; this.pedMid = 0; this.pedFar = 0;
      for (const p of peds.peds) {
        const dx = p.position.x - this.px, dz = p.position.z - this.pz, d2 = dx * dx + dz * dz;
        if (d2 <= NEAR2) this.pedNear++; else if (d2 <= MID2) this.pedMid++; else this.pedFar++;
      }
      this.capCd -= dt;
      if (peds.peds.length > PED_CAP && this.capCd <= 0) {
        this.capCd = 0.5;
        let bi = -1, bd = 45 * 45;
        for (let i = 0; i < peds.peds.length; i++) {
          const q = peds.peds[i];
          if (q.state !== 'walk' || q.act !== 'none') continue;
          const dx = q.position.x - this.px, dz = q.position.z - this.pz, d2 = dx * dx + dz * dz;
          if (d2 > bd) { bd = d2; bi = i; }
        }
        if (bi >= 0) peds.release(bi);
      }
    }

    // vehicle ring counts (drivers only; player-driven / parked cars excluded)
    this.vehNear = 0; this.vehMid = 0; this.vehFar = 0;
    const drivers = this.game.traffic?.drivers;
    if (drivers) {
      for (const v of drivers.keys()) {
        const dx = v.position.x - this.px, dz = v.position.z - this.pz, d2 = dx * dx + dz * dz;
        if (d2 <= NEAR2) this.vehNear++; else if (d2 <= MID2) this.vehMid++; else this.vehFar++;
      }
    }
  }

  fixedUpdate(_dt: number): void {
    // counters only; the wrappers do the work inside Traffic.fixedUpdate
  }

  dispose(): void {
    if (this.peds && this.origUpdatePed) {
      this.peds.updatePed = this.origUpdatePed;
      delete (this.peds as any).__aiBudgetWrapped;
    }
    if (this.origDriverUpdate) {
      Driver.prototype.update = this.origDriverUpdate;
      delete (Driver.prototype as any).__aiBudgetWrapped;
    }
    this.origUpdatePed = null;
    this.origDriverUpdate = null;
  }

  debug() {
    const pedCount = this.peds?.peds.length ?? 0;
    const vehCount = this.game.traffic?.drivers.size ?? 0;
    return {
      active: this.origUpdatePed !== null && this.origDriverUpdate !== null,
      visible: pedCount > 0 || vehCount > 0,
      peds: { total: pedCount, near: this.pedNear, mid: this.pedMid, far: this.pedFar, cap: PED_CAP, throttled: this.throttledPeds },
      vehicles: { total: vehCount, near: this.vehNear, mid: this.vehMid, far: this.vehFar, cap: VEH_CAP, overCap: vehCount > VEH_CAP, throttled: this.throttledDrivers, skipped: this.skippedDrivers },
    };
  }
}
