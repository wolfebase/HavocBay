import type { Game } from '../core/Game';

/**
 * S1583 - Update Consolidation: one clock for the whole city.
 *
 * Replaces UpdateStagger (3rd-frame mid band), UpdateStagger2 (4 slots past
 * 300 m), UpdateStagger3 (4 slots past 250 m) and SystemSnooze /
 * SystemSnooze2 (hard sleep past fixed radii). Those five wrapped the same
 * update()s on five clocks with five distance rules, so a frame could be
 * hit by several throttles at once or none. This is the only layer left:
 *
 *   - one cached list of eligible systems, collected once (and re-scanned
 *     only when game.systems grows/shrinks, i.e. a streamed feature);
 *   - one phase per system, from a hash of its class name, over 4 slots
 *     (the longest stagger of the three predecessors);
 *   - one 1 Hz pass decides each system's state from the camera distance:
 *       <= 120 m              every frame
 *       120-350 m              staggered: one frame in four, dt accumulated
 *                               and flushed (capped) so speed is preserved
 *       > 350 m                 snoozed: update skipped entirely, no dt
 *                               accumulation, so nothing bursts on wake
 *     Hysteresis (stagger engages past 140 m, snooze releases at <= 330 m)
 *     keeps walking a boundary from flapping. Snooze never engages at
 *     <= 350 m.
 *   - never snoozed / staggered: core, physics, fixed-step and ride
 *     systems (protected names, any fixedUpdate), mission / job / race
 *     names, systems already wrapped by another layer (SnoozeTable,
 *     FrameGovernor, ...), busy() runs, and systems whose cached
 *     debug().active is true. The reference point is the camera, falling
 *     back to the player's ride (player.vehicle ?? flying), then the
 *     player - the camera already tracks the ride, so a ride's neighbours
 *     stay awake while it is in use.
 *
 * No draw calls, no per-frame allocation: the wrapper is O(1), the 1 Hz
 * pass is the only bookkeeping. fixedUpdate is never wrapped.
 */

type AnySys = Record<string, any>;

const NEAR = 120; // m: within this, every frame
const NEAR_ENGAGE = 140; // m: stagger engages past this (hysteresis)
const SNOOZE = 350; // m: snooze engages past this - never before
const SNOOZE_RELEASE = 330; // m: snooze releases at or inside this
const NEAR2 = NEAR * NEAR;
const NEAR_ENGAGE2 = NEAR_ENGAGE * NEAR_ENGAGE;
const SNOOZE2 = SNOOZE * SNOOZE;
const SNOOZE_RELEASE2 = SNOOZE_RELEASE * SNOOZE_RELEASE;
const SLOTS = 4; // longest stagger kept: UpdateStagger2 / UpdateStagger3
const MAX_DT = 0.25; // accumulated dt flushed on a slot hit
const FIRST_COLLECT_AT = 6; // s: let SnoozeTable (2 s timer) claim its targets first

const PROTECTED =
  /^(Wanted|Player|Physics|Traffic|Autopilot|Net|Hud|Gfx|Input|World|Game|Update|Stagger|Snooze|PedUpdateStagger|FrameBudgetGovernor|FrameGovernor|FeatureStreamer|Tier|AssetDiet|MobileGfx|TouchControls|Showreel|Clock|Time|Vehicle|Flying|Jetpack|Heli|Boat|Submersible|Kayak|Bike)/;
const MISSION_LIKE =
  /Heist|Mission|Quest|Objective|Race|Chase|Pursuit|Hunt|Act\d|Job|Smuggle|Assault|Bounty|Rampage|Wanted|Police/i;
// Flags set by every other wrapper layer: never wrap a target twice.
const WRAPPED_FLAGS = [
  '__consolidated', '__snoozed', '__snoozeWrapped', '__fgWrapped',
  '__staggered', '__staggered2', '__staggered3', '__pedUpdateStaggerWrapped',
] as const;

const EVERY = 0;
const STAGGERED = 1;
const SNOOZED = 2;

interface Wrapped {
  target: AnySys;
  name: string;
  x: number; // static anchor
  z: number;
  phase: number; // 0..SLOTS-1, from the name hash
  prevUpdate: (dt: number) => void; // bound original update
  state: number; // EVERY / STAGGERED / SNOOZED, decided by the 1 Hz pass
  active: boolean; // cached debug().active / busy() from the 1 Hz pass
  accDt: number; // dt skipped while staggered, flushed on a slot hit
}

/** FNV-1a over the class name: stable across reloads, spread over the slots. */
function hashPhase(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % SLOTS;
}

export class UpdateConsolidated {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private seen = new Set<AnySys>(); // every system already considered, once
  private collected = false;
  private passAcc = 0;
  private skipWindow = 0;
  private lastSkippedPerSec = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).updateConsolidated = this;
  }

  private isBusy(target: AnySys): boolean {
    try {
      return typeof target.busy === 'function' && target.busy() === true;
    } catch { return true; } // a broken busy() must not silence a system
  }

  /** True when a system must never be staggered or snoozed, whatever its distance. */
  private isProtected(target: AnySys): boolean {
    const name = target.constructor?.name ?? '';
    if (PROTECTED.test(name) || MISSION_LIKE.test(name)) return true;
    if (target === (this.game as any).player) return true;
    if (typeof target.fixedUpdate === 'function') return true; // physics / fixed-step work
    if (typeof target.update !== 'function') return true;
    for (const flag of WRAPPED_FLAGS) if (target[flag]) return true;
    const a = (target.constructor as any)?.anchor; // only fixed-place systems qualify
    if (!a || typeof a.x !== 'number' || typeof a.z !== 'number' || !Number.isFinite(a.x) || !Number.isFinite(a.z)) return true;
    return false;
  }

  private restore(w: Wrapped): void {
    w.target.update = w.prevUpdate;
    delete w.target.__consolidated;
  }

  /**
   * Cache game.systems and wrap every eligible, not-yet-owned system.
   * Prunes wrapped systems that left the list (streamed out and disposed)
   * so a dead target is never called again.
   */
  private collect(): void {
    const live = new Set<AnySys>(this.game.systems as unknown as AnySys[]);
    for (let i = this.wrapped.length - 1; i >= 0; i--) {
      if (!live.has(this.wrapped[i].target)) {
        this.restore(this.wrapped[i]);
        this.seen.delete(this.wrapped[i].target);
        this.wrapped.splice(i, 1);
      }
    }
    for (const target of live) {
      if (this.seen.has(target)) continue;
      this.seen.add(target);
      if (this.isProtected(target)) continue;
      const a = (target.constructor as any).anchor;
      const name = target.constructor?.name ?? 'unknown';
      const w: Wrapped = {
        target, name, x: a.x, z: a.z,
        phase: hashPhase(name),
        prevUpdate: target.update.bind(target),
        state: EVERY, active: false, accDt: 0,
      };
      target.__consolidated = true;
      target.update = (dt: number) => this.onUpdate(w, dt);
      this.wrapped.push(w);
    }
    this.seen = live; // reconciles removed systems, so the next scan waits for a real change
  }

  /** Reference point: camera, else the player's ride, else the player. */
  private reference(): { x: number; z: number } | null {
    const cam = this.game.gfx?.camera?.position;
    if (cam) return { x: cam.x, z: cam.z };
    const ride = this.game.player?.vehicle ?? (this.game as any).flying;
    const rp = ride?.position ?? ride?.mesh?.position;
    if (rp) return { x: rp.x, z: rp.z };
    const p = this.game.player?.position;
    return p ? { x: p.x, z: p.z } : null;
  }

  /**
   * The one 1 Hz pass: refresh active/busy caches, then set each wrapped
   * system's state from its distance to the reference point.
   */
  private assign(): void {
    const ref = this.reference();
    if (!ref) return;
    for (const w of this.wrapped) {
      let active = this.isBusy(w.target);
      if (!active && typeof w.target.debug === 'function') {
        try {
          const d = w.target.debug();
          active = !!d && d.active === true;
        } catch { /* a broken debug() must never break the clock */ }
      }
      w.active = active;
      if (active) { w.state = EVERY; w.accDt = 0; continue; }
      const dx = ref.x - w.x, dz = ref.z - w.z;
      const d2 = dx * dx + dz * dz;
      if (w.state === SNOOZED) {
        if (d2 <= SNOOZE_RELEASE2) w.state = d2 <= NEAR2 ? EVERY : STAGGERED;
      } else if (d2 > SNOOZE2) {
        w.state = SNOOZED;
        w.accDt = 0;
      } else if (w.state === STAGGERED) {
        if (d2 <= NEAR2) w.state = EVERY;
      } else if (d2 > NEAR_ENGAGE2) {
        w.state = STAGGERED;
      }
    }
  }

  private onUpdate(w: Wrapped, dt: number): void {
    if (w.state === SNOOZED && !w.active && !this.isBusy(w.target)) {
      this.skipWindow++;
      return; // frozen like the old snooze directors: no dt debt on wake
    }
    if (w.state === STAGGERED && !w.active && !this.isBusy(w.target)) {
      w.accDt += dt;
      if (this.game.frame % SLOTS !== w.phase) { this.skipWindow++; return; }
      const runDt = Math.min(w.accDt, MAX_DT);
      w.accDt = 0;
      w.prevUpdate(runDt);
      return;
    }
    // Every frame (or a run just started while far): flush any skipped dt.
    if (w.accDt > 0) {
      const flush = Math.min(dt + w.accDt, MAX_DT);
      w.accDt = 0;
      w.prevUpdate(flush);
    } else {
      w.prevUpdate(dt);
    }
  }

  update(dt: number): void {
    this.passAcc += dt;
    if (this.passAcc < 1) return; // 1 Hz only; wrapper work is O(1)
    this.passAcc = 0;
    if (!this.collected) {
      if (this.game.time < FIRST_COLLECT_AT) return; // SnoozeTable claims first
      this.collect();
      this.collected = true;
    } else if (this.game.systems.length !== this.seen.size) {
      this.collect(); // a streamed feature appeared or left
    }
    this.assign();
    this.lastSkippedPerSec = this.skipWindow;
    this.skipWindow = 0;
  }

  debug() {
    let staggered = 0, snoozed = 0;
    for (const w of this.wrapped) {
      if (w.state === STAGGERED) staggered++;
      else if (w.state === SNOOZED) snoozed++;
    }
    return {
      active: this.wrapped.length > 0,
      visible: false,
      wrapped: this.wrapped.length,
      staggered,
      snoozed,
      slots: SLOTS,
      near: NEAR,
      snooze: SNOOZE,
      skippedPerSec: this.lastSkippedPerSec,
    };
  }

  dispose(): void {
    for (const w of this.wrapped) this.restore(w);
    this.wrapped.length = 0;
    this.seen.clear();
    this.collected = false;
    delete (this.game as any).updateConsolidated;
  }
}
