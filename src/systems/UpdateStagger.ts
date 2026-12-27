import type { Game } from '../core/Game';
import { SNOOZE_TABLE, type SnoozeEntry } from './SnoozeTable';

/**
 * S425 [P2] - Update Stagger: far features tick at a third of the rate.
 *
 * SnoozeTable (S418 [P1]) already sleeps showcase systems that are far away
 * and outside their time window. This wraps each of those wrapped updates
 * once more: while the player is between 150 m and the entry's radius, the
 * inner (SnoozeTable) update runs only every 3rd frame and receives the
 * accumulated dt (capped at 0.2 s) so animations keep the right speed.
 * Within 150 m updates run every frame; beyond the radius the call passes
 * straight through to SnoozeTable, which decides whether to sleep.
 * Entries are spread over three phases by table index so the throttled
 * work evens out instead of landing in one frame.
 *
 * No draw calls, no per-frame allocation: one player-position capture per
 * frame shared by every wrapper, one squared-distance check per call.
 */

type AnySys = Record<string, any>;

const NEAR = 150;
const NEAR2 = NEAR * NEAR;
const MAX_DT = 0.2;

interface Wrapped {
  entry: SnoozeEntry;
  target: AnySys;
  prevUpdate: ((dt: number) => void) | undefined;
  phase: number; // 0, 1 or 2, by table index
  ticks: number; // wrapped-update calls seen while in the mid band
  accDt: number; // dt skipped while throttled, flushed on the next call
}

export class UpdateStagger {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private pending: SnoozeEntry[] = [...SNOOZE_TABLE];
  private px = 0;
  private pz = 0;
  private cacheFrame = -1;
  private saveWindow = 0;
  private savedInWindow = 0;
  private lastSavedPerSec = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).updateStagger = this;
    // SnoozeTable wraps at 2 s; stagger only what it has already wrapped.
    setTimeout(() => this.tryWrapAll(), 3000);
  }

  private tryWrapAll(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const entry = this.pending[i];
      const target = (this.game as any)[entry.prop] as AnySys | undefined;
      if (!target) continue; // not constructed yet; retry next pass
      if (target.__staggered) { this.pending.splice(i, 1); continue; }
      if (typeof target.update !== 'function') { this.pending.splice(i, 1); continue; }
      if (!target.__snoozed) continue; // SnoozeTable has not wrapped it yet
      const w: Wrapped = {
        entry, target,
        prevUpdate: target.update,
        phase: SNOOZE_TABLE.indexOf(entry) % 3,
        ticks: 0, accDt: 0,
      };
      target.__staggered = true;
      target.update = (dt: number) => this.onUpdate(w, dt);
      this.wrapped.push(w);
      this.pending.splice(i, 1);
    }
  }

  private capture(): void {
    const g = this.game as any;
    if (this.cacheFrame === g.frame) return;
    this.cacheFrame = g.frame;
    const p = g.player?.position;
    if (p) { this.px = p.x; this.pz = p.z; }
  }

  private onUpdate(w: Wrapped, dt: number): void {
    this.capture();
    const e = w.entry;
    const scale = (this.game as any).snoozeTable?.radiusScale ?? 1;
    const r = e.r * scale;
    const dx = this.px - e.x, dz = this.pz - e.z;
    const d2 = dx * dx + dz * dz;
    if (d2 <= NEAR2) {
      // Near: every frame, flushing any dt skipped in the mid band.
      const flushed = w.accDt;
      w.accDt = 0;
      if (flushed > 0) w.prevUpdate!(Math.min(dt + flushed, MAX_DT));
      else w.prevUpdate!(dt);
      return;
    }
    if (d2 >= r * r) {
      // Far: leave the decision (sleep or run) to SnoozeTable's wrapper.
      w.accDt = 0;
      w.prevUpdate!(dt);
      return;
    }
    // Mid band: run only every 3rd call, with the skipped dt accumulated.
    w.accDt += dt;
    w.ticks++;
    if ((w.ticks + w.phase) % 3 !== 0) { this.savedInWindow++; return; }
    const runDt = Math.min(w.accDt, MAX_DT);
    w.accDt = 0;
    w.prevUpdate!(runDt);
  }

  update(dt: number): void {
    if (this.pending.length) this.tryWrapAll();
    this.saveWindow += dt;
    if (this.saveWindow >= 1) {
      this.lastSavedPerSec = this.savedInWindow;
      this.savedInWindow = 0;
      this.saveWindow = 0;
    }
  }

  dispose(): void {
    for (const w of this.wrapped) {
      if (w.prevUpdate) w.target.update = w.prevUpdate;
      delete w.target.__staggered;
    }
    this.wrapped.length = 0;
  }

  debug() {
    return {
      active: this.wrapped.length > 0,
      visible: false,
      staggered: this.wrapped.length,
      savedCallsPerSec: this.lastSavedPerSec,
      pending: this.pending.length,
    };
  }
}
