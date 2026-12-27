import type { Game } from '../core/Game';
import { SNOOZE_TABLE, type SnoozeEntry } from './SnoozeTable';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S738 [P] - Update Stagger 2: far systems sleep on a schedule.
 *
 * Builds on SnoozeTable (S418) and UpdateStagger (S425), which already
 * sleep / third-rate far showcase systems by fixed anchor. This layer adds
 * a fourth cadence for the band those layers leave alone: systems whose
 * anchor is beyond 300 m run on one of four frame slots (a quarter of the
 * rate, dt accumulated and flushed, capped), so a whole plaza's worth of
 * far work spreads evenly instead of landing in one frame.
 *
 * A 1 Hz pass (not per frame) decides who is staggered: beyond 300 m a
 * system joins a slot; within 200 m it is restored to every frame; between
 * 200 and 300 m the previous state is kept (100 m hysteresis, so walking
 * the boundary does not flap). Systems exposing busy() - jobs, races,
 * missions - are never staggered, checked both in the pass and in the
 * wrapper so a job starting mid-band restores on its next call.
 *
 * Only SnoozeTable entries are wrapped (verified fixed anchors, same set
 * as UpdateStagger), and only after SnoozeTable has wrapped them, so the
 * chain is stagger2 -> stagger -> snooze -> original. No draw calls of
 * its own except one SharedInst ring at the show spot; the 1 Hz pass is
 * the only allocation-free bookkeeping (preallocated slot list / counts).
 */

type AnySys = Record<string, any>;

const FAR = 300; // metres: beyond this, join a stagger slot
const NEAR = 200; // metres: within this, restore every frame (100 m hysteresis)
const FAR2 = FAR * FAR;
const NEAR2 = NEAR * NEAR;
const SLOTS = 4;
const MAX_DT = 0.25; // accumulated dt flushed on the next slot hit
const SHOW_X = -41; // show spot, cloud-whale pad
const SHOW_Z = -82;

interface Wrapped {
  entry: SnoozeEntry;
  target: AnySys;
  prevUpdate: ((dt: number) => void) | undefined;
  slot: number; // 0..3, chosen by least-loaded in the 1 Hz pass
  staggered: boolean; // decided only by the 1 Hz pass (hysteresis)
  accDt: number; // dt skipped while staggered, flushed on a slot hit
}

export class UpdateStagger2 {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private pending: SnoozeEntry[] = [...SNOOZE_TABLE];
  private slotCounts: number[] = [0, 0, 0, 0]; // preallocated, reset per pass
  private ring: InstHandle | null = null;
  private ringVisible = false;
  private passAcc = 0;
  private skippedWindow = 0;
  private lastSkippedPerSec = 0;
  private px = 0;
  private pz = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).updateStagger2 = this;
    // SnoozeTable wraps at 2 s, UpdateStagger at 3 s: wrap last so the
    // chain is stagger2 -> stagger -> snooze -> original update.
    setTimeout(() => this.tryWrapAll(), 4500);
    try {
      this.ring = inst.add('ring', { x: SHOW_X, y: 0.05, z: SHOW_Z, scale: 6, color: 0x3cdc5a });
    } catch { this.ring = null; }
    if (this.ring) this.ring.setVisible(false);
  }

  private tryWrapAll(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const entry = this.pending[i];
      const target = (this.game as any)[entry.prop] as AnySys | undefined;
      if (!target) continue; // not constructed yet; retry next frame
      if (target.__staggered2) { this.pending.splice(i, 1); continue; }
      if (typeof target.update !== 'function') { this.pending.splice(i, 1); continue; }
      if (!target.__snoozed) continue; // SnoozeTable has not wrapped it yet
      const w: Wrapped = { entry, target, prevUpdate: target.update, slot: 0, staggered: false, accDt: 0 };
      target.__staggered2 = true;
      target.update = (dt: number) => this.onUpdate(w, dt);
      this.wrapped.push(w);
      this.pending.splice(i, 1);
    }
  }

  /** Systems exposing busy() (jobs, races, missions) are never staggered. */
  private isBusy(target: AnySys): boolean {
    try {
      return typeof target.busy === 'function' && target.busy() === true;
    } catch { return true; } // a broken busy() must not silence a system
  }

  /**
   * 1 Hz pass: assign far systems to the least-loaded of the 4 slots,
   * restore near systems, leave the 200-300 m hysteresis band alone.
   * One cached slot list, no allocation.
   */
  private assign(): void {
    const p = this.game.player?.position;
    if (p) { this.px = p.x; this.pz = p.z; }
    this.slotCounts[0] = 0; this.slotCounts[1] = 0;
    this.slotCounts[2] = 0; this.slotCounts[3] = 0;
    // First count who is already staggered, so slot picks stay balanced.
    for (const w of this.wrapped) if (w.staggered && !this.isBusy(w.target)) this.slotCounts[w.slot]++;
    for (const w of this.wrapped) {
      if (this.isBusy(w.target)) { w.staggered = false; continue; }
      const dx = this.px - w.entry.x, dz = this.pz - w.entry.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > FAR2) {
        let slot = 0;
        for (let s = 1; s < SLOTS; s++) if (this.slotCounts[s] < this.slotCounts[slot]) slot = s;
        if (!w.staggered) { w.slot = slot; this.slotCounts[slot]++; }
        else if (this.slotCounts[w.slot] === 0) { /* keep current slot */ }
        w.staggered = true;
      } else if (d2 <= NEAR2) {
        w.staggered = false;
      }
      // 200-300 m: hysteresis - keep whatever the previous pass decided.
    }
  }

  private onUpdate(w: Wrapped, dt: number): void {
    if (!w.staggered) {
      if (w.accDt > 0) { // flush dt skipped before a near restore
        const flush = Math.min(dt + w.accDt, MAX_DT);
        w.accDt = 0;
        w.prevUpdate!(flush);
      } else {
        w.prevUpdate!(dt);
      }
      return;
    }
    if (this.isBusy(w.target)) { // a job started mid-band: restore now
      w.staggered = false;
      if (w.accDt > 0) { const flush = Math.min(dt + w.accDt, MAX_DT); w.accDt = 0; w.prevUpdate!(flush); }
      else w.prevUpdate!(dt);
      return;
    }
    w.accDt += dt;
    if (this.game.frame % SLOTS !== w.slot) { this.skippedWindow++; return; }
    const runDt = Math.min(w.accDt, MAX_DT);
    w.accDt = 0;
    w.prevUpdate!(runDt);
  }

  update(dt: number): void {
    if (this.pending.length) this.tryWrapAll();
    this.passAcc += dt;
    if (this.passAcc < 1) return; // 1 Hz pass only; wrapper work is O(1)
    this.passAcc = 0;
    this.assign();
    this.lastSkippedPerSec = this.skippedWindow;
    this.skippedWindow = 0;
    // Show-spot ring: visible while anything is staggered and the camera
    // is anywhere near the show spot (worldwide perf system, else hidden).
    const cam = this.game.gfx?.camera?.position;
    let visible = false;
    if (cam && this.wrapped.length > 0) {
      const dx = cam.x - SHOW_X, dz = cam.z - SHOW_Z;
      visible = dx * dx + dz * dz < 500 * 500 && this.wrapped.some((w) => w.staggered);
    }
    if (visible !== this.ringVisible) {
      this.ringVisible = visible;
      if (this.ring) this.ring.setVisible(visible);
    }
  }

  debug() {
    let staggered = 0;
    for (const w of this.wrapped) if (w.staggered) staggered++;
    return {
      active: this.wrapped.length > 0,
      visible: this.ringVisible,
      wrapped: this.wrapped.length,
      staggered,
      slots: SLOTS,
      far: FAR,
      near: NEAR,
      skippedPerSec: this.lastSkippedPerSec,
      pending: this.pending.length,
    };
  }

  dispose(): void {
    for (const w of this.wrapped) {
      if (w.prevUpdate) w.target.update = w.prevUpdate;
      delete w.target.__staggered2;
    }
    this.wrapped.length = 0;
    this.pending.length = 0;
    this.ring?.remove();
    this.ring = null;
    delete (this.game as any).updateStagger2;
  }
}
