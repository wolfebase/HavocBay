/**
 * S1945 - one pursuit freeze for emergency cars and pursuit AI.
 *
 * EmergencyFarDiet and PursuitAiDiet are debug-only facades now; this is
 * the only system that decides. One 1 Hz scan, one shared decision:
 * freeze beyond 350 m from BOTH camera and player, resume within 300 m
 * of either (50 m hysteresis), never freeze or hold anything within
 * 60 m of the camera or the player.
 *
 * Levers, verified against the real APIs:
 *   - Pursuit units (Wanted.units): hold the snapshotted driver.goal and
 *     re-drive from it in fixedUpdate (after Wanted / PursuitTiers), and
 *     pin unit.sees to its frozen value in update(). The car keeps
 *     road-following its last heading instead of stalling or popping.
 *   - Other siren emergency vehicles: zero input + handbrake in
 *     fixedUpdate (systems run before vehicle physics), so Traffic's
 *     next step re-drives them from the same spot on resume. Siren
 *     muting stays FarFreezeConsolidated's lever alone.
 * Never touched: the player's ride (game.player.vehicle ?? game.flying),
 * a FootCops / __parked car, an emergency-job car, a unit that sees the
 * player, or a parked / holding unit. On resume the goal is left as
 * frozen - Wanted / PursuitTiers re-aim from there, no pop-in.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';

const OUT = 350, OUT2 = OUT * OUT;
const BACK = 300, BACK2 = BACK * BACK;
const GUARD = 60, GUARD2 = GUARD * GUARD;
const GOAL_ADVANCE = 60; // frozen goal rolls this far ahead when reached

interface FrozenUnit {
  unit: { car: Vehicle; driver: Driver; sees: boolean; holdT?: number };
  car: Vehicle;
  driver: Driver;
  goal: THREE.Vector3;
  frozenSees: boolean;
  since: number;
  freezeCamDist: number;
  freezePlayerDist: number;
}

const _fwd = new THREE.Vector3();

export class EmergencyPursuitConsolidated implements System {
  private acc = 1; // first scan on the first frame
  private disposed = false;
  private frozen = new Map<Vehicle, FrozenUnit>();
  private emergencyFrozen = new Set<Vehicle>();
  private freezeCount = 0;
  private resumeCount = 0;
  private emergencyFreezes = 0;
  private emergencyResumes = 0;
  private scans = 0;
  private lastCamDist = Infinity;
  private lastPlayerDist = Infinity;

  constructor(private game: Game) { (game as any).emergencyPursuitConsolidated = this; }

  private wanted(): { level: number; units: FrozenUnit['unit'][] } | undefined {
    return (this.game as any).wanted as { level: number; units: FrozenUnit['unit'][] } | undefined;
  }

  private ride(): Vehicle | undefined {
    return this.game.player?.vehicle ?? (this.game as any).flying;
  }

  /** Shared far decision: 60 m guard wins, then hysteresis on camera + player. */
  private wantFar(x: number, z: number, frozen: boolean): boolean {
    const cam = this.game.gfx?.camera?.position; if (!cam) return frozen;
    const dCam2 = (cam.x - x) ** 2 + (cam.z - z) ** 2;
    const pp = this.game.player?.position;
    const dPl2 = pp ? (pp.x - x) ** 2 + (pp.z - z) ** 2 : dCam2;
    if (dCam2 <= GUARD2 || dPl2 <= GUARD2) return false;
    return frozen ? dCam2 > BACK2 && dPl2 > BACK2 : dCam2 > OUT2 && dPl2 > OUT2;
  }

  private isFootCopCar(v: Vehicle): boolean {
    for (const c of (this.game as any).footCops?.cops ?? []) if (c?.alive && c.car === v) return true;
    return false;
  }

  private isJobCar(v: Vehicle): boolean {
    const em = (this.game as any).emergency; if (!em) return false;
    return em.fire?.v === v || em.amb?.v === v;
  }

  private clearAll(): void {
    if (this.frozen.size === 0 && this.emergencyFrozen.size === 0) return;
    this.frozen.clear();
    this.emergencyFrozen.clear();
    this.lastCamDist = Infinity;
    this.lastPlayerDist = Infinity;
  }

  /** 1 Hz authority: freeze / resume pursuit units and emergency cars together. */
  private scan(): void {
    this.scans++;
    const cam = this.game.gfx?.camera?.position;
    const pp = this.game.player?.position;
    if (!cam || !pp) return;
    const ride = this.ride();
    const w = this.wanted();

    // Pursuit units: resume pass, then freeze pass.
    if (w && w.level > 0 && w.units.length > 0) {
      for (const entry of this.frozen.values()) {
        const u = entry.unit;
        entry.freezeCamDist = Math.max(entry.freezeCamDist, Math.hypot(cam.x - u.car.position.x, cam.z - u.car.position.z));
        if (u.car.destroyed || !w.units.includes(u) || u.sees || (u.car as any).__parked
          || (u.holdT ?? 0) > 0 || u.driver.pursuit === 'hold'
          || !this.wantFar(u.car.position.x, u.car.position.z, true)) {
          this.frozen.delete(entry.car);
          this.resumeCount++;
        }
      }
      for (let i = 0; i < w.units.length; i++) {
        const u = w.units[i];
        if (!u || u.car.destroyed || this.frozen.has(u.car) || u.car === ride) continue;
        if ((u.car as any).__parked || (u.holdT ?? 0) > 0 || u.driver.pursuit === 'hold' || u.sees) continue;
        if (u.car === ride || !this.wantFar(u.car.position.x, u.car.position.z, false)) continue;
        const goal = new THREE.Vector3();
        if (u.driver.goal) goal.copy(u.driver.goal);
        else {
          const f = u.car.forward(_fwd);
          goal.set(u.car.position.x + f.x * GOAL_ADVANCE, 0, u.car.position.z + f.z * GOAL_ADVANCE);
        }
        this.frozen.set(u.car, { unit: u, car: u.car, driver: u.driver, goal, frozenSees: false, since: this.game.time, freezeCamDist: Math.hypot(cam.x - u.car.position.x, cam.z - u.car.position.z), freezePlayerDist: Math.hypot(pp.x - u.car.position.x, pp.z - u.car.position.z) });
        this.freezeCount++;
      }
      // Roll a reached frozen goal forward along the car's heading so the
      // unit keeps cruising instead of arriving and stopping.
      for (const entry of this.frozen.values()) {
        const dx = entry.goal.x - entry.car.position.x;
        const dz = entry.goal.z - entry.car.position.z;
        if (dx * dx + dz * dz < 100) {
          const f = entry.car.forward(_fwd);
          entry.goal.x = entry.car.position.x + f.x * GOAL_ADVANCE;
          entry.goal.z = entry.car.position.z + f.z * GOAL_ADVANCE;
        }
      }
    } else if (this.frozen.size > 0) {
      this.frozen.clear();
      this.lastCamDist = Infinity;
      this.lastPlayerDist = Infinity;
    }

    // Emergency cars: same wantFar decision, siren emergency vehicles
    // that are not pursuit units, FootCops, job cars or the player's ride.
    const frozenSet = this.frozen;
    for (const v of this.game.vehicles) {
      if (v.destroyed) { if (this.emergencyFrozen.delete(v)) this.emergencyResumes++; continue; }
      if (!this.emergencyFrozen.has(v)) {
        if (v === ride || v.driver !== 'ai' || !v.siren || (v as any).__parked
          || frozenSet.has(v) || this.isFootCopCar(v) || this.isJobCar(v)) continue;
        if (!this.wantFar(v.position.x, v.position.z, false)) continue;
        this.emergencyFrozen.add(v);
        this.emergencyFreezes++;
      } else if (v === ride || v.driver !== 'ai' || !v.siren || (v as any).__parked
        || frozenSet.has(v) || this.isFootCopCar(v) || this.isJobCar(v)
        || !this.wantFar(v.position.x, v.position.z, true)) {
        this.emergencyFrozen.delete(v);
        this.emergencyResumes++;
      }
    }

    if (this.frozen.size > 0) {
      const first = this.frozen.values().next().value;
      if (first) {
        this.lastCamDist = Math.hypot(cam.x - first.car.position.x, cam.z - first.car.position.z);
        this.lastPlayerDist = Math.hypot(pp.x - first.car.position.x, pp.z - first.car.position.z);
      }
    } else {
      this.lastCamDist = Infinity;
      this.lastPlayerDist = Infinity;
    }
  }

  /** Every frame while anything is frozen: pin sees, then run the 1 Hz scan. */
  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const w = this.wanted();
    if (!w || w.level <= 0 || w.units.length === 0) { if (this.frozen.size > 0) this.frozen.clear(); }
    else if (this.frozen.size > 0) {
      for (const entry of this.frozen.values()) {
        if (entry.unit.sees !== entry.frozenSees) entry.unit.sees = entry.frozenSees;
      }
    }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.scan(); }
  }

  /**
   * Runs after Wanted / PursuitTiers / Traffic each physics step: undo
   * their re-aim for frozen pursuit units, hold emergency cars still.
   * A frozen unit that slips inside the 60 m guard is released at once.
   */
  fixedUpdate(dt: number): void {
    if (this.disposed || (this.frozen.size === 0 && this.emergencyFrozen.size === 0)) return;
    const cam = this.game.gfx?.camera?.position;
    const ride = this.ride();
    for (const entry of this.frozen.values()) {
      const car = entry.car;
      if (car.destroyed || car === ride || (car as any).__parked) { this.frozen.delete(car); continue; }
      if (cam && (cam.x - car.position.x) ** 2 + (cam.z - car.position.z) ** 2 <= GUARD2) { this.frozen.delete(car); this.resumeCount++; continue; }
      if (!this.game.vehicles.includes(car)) continue;
      if ((entry.unit.holdT ?? 0) > 0 || entry.driver.pursuit === 'hold') continue;
      if (entry.driver.goal !== entry.goal) {
        entry.driver.goal = entry.goal;
        entry.driver.update(dt, this.game.vehicles);
        entry.driver.snapIfLost?.();
      }
    }
    for (const v of this.emergencyFrozen) {
      if (v.destroyed || v === ride || (v as any).__parked) { this.emergencyFrozen.delete(v); continue; }
      if (cam && (cam.x - v.position.x) ** 2 + (cam.z - v.position.z) ** 2 <= GUARD2) { this.emergencyFrozen.delete(v); this.emergencyResumes++; continue; }
      v.input.throttle = 0;
      v.input.steer = 0;
      v.input.handbrake = true;
    }
  }

  busy(): boolean { return this.frozen.size > 0 || this.emergencyFrozen.size > 0; }

  debug(): Record<string, unknown> {
    const w = this.wanted();
    const first = this.frozen.values().next().value;
    return {
      active: this.frozen.size > 0 || this.emergencyFrozen.size > 0 || (w?.level ?? 0) > 0,
      visible: this.frozen.size > 0 || this.emergencyFrozen.size > 0,
      frozen: this.frozen.size,
      emergencyFrozen: this.emergencyFrozen.size,
      units: w?.units.length ?? 0,
      level: w?.level ?? 0,
      lastCamDist: Math.round(this.lastCamDist),
      lastPlayerDist: Math.round(this.lastPlayerDist),
      freezeCount: this.freezeCount,
      resumeCount: this.resumeCount,
      emergencyFreezes: this.emergencyFreezes,
      emergencyResumes: this.emergencyResumes,
      scans: this.scans,
      freezeR: OUT, restoreR: BACK, guardR: GUARD,
      frozenUnits: first ? { x: Math.round(first.car.position.x), z: Math.round(first.car.position.z), camDist: Math.round(first.freezeCamDist), playerDist: Math.round(first.freezePlayerDist), heldFor: +(this.game.time - first.since).toFixed(1), goal: { x: Math.round(first.goal.x), z: Math.round(first.goal.z) } } : null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearAll();
    delete (this.game as any).emergencyPursuitConsolidated;
  }
}
