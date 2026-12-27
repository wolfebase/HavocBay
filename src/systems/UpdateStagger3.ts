import type { Game } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S809 [P] - Update Stagger 3: far ambient systems tick on a 4 Hz rota.
 *
 * Builds on UpdateStagger (S425, 3rd-frame mid band for SnoozeTable entries)
 * and UpdateStagger2 (S738, 4 slots beyond 300 m, 200 m restore). Those two
 * own the SnoozeTable set, so this layer never wraps a target flagged
 * __staggered / __staggered2 / __snoozed - duplicating their rota on top of
 * theirs would only compound the throttling. Instead it covers the rest of
 * game.systems: anchored, ambient, non-essential systems with no fixed-step
 * work. A 1 Hz pass (never per frame) moves a system beyond 250 m from the
 * camera onto one of four frame slots (every 4th frame, dt accumulated and
 * flushed, capped) and restores it to every frame within 120 m; between
 * 120 and 250 m the previous state is kept (hysteresis).
 *
 * Never staggered: the player / wanted / physics core (systems with a
 * fixedUpdate, or a name matching the protected set), mission / race / job
 * systems (name heuristic, plus a live busy() check in both the pass and
 * the wrapper), the stagger layers themselves, and anything already owned
 * by an earlier layer. One cached candidate list, one 1 Hz scan, no
 * allocation in update() or in the wrapper.
 */

type AnySys = Record<string, any>;

const FAR = 250; // metres from camera: beyond this, join a 4 Hz slot
const NEAR = 120; // metres from camera: within this, restore every frame
const FAR2 = FAR * FAR;
const NEAR2 = NEAR * NEAR;
const SLOTS = 4;
const MAX_DT = 0.25; // accumulated dt flushed on the next slot hit
const SHOW_X = -41; // show spot, cloud-whale pad
const SHOW_Z = -82;
const FIRST_COLLECT_AT = 6; // seconds after boot: all systems are built by then

const PROTECTED = /^(Wanted|Player|Physics|Traffic|Autopilot|Net|Hud|Gfx|Input|World|Game|UpdateStagger|SnoozeTable|SystemSnooze|PedUpdateStagger|FrameBudgetGovernor|FeatureStreamer|Tier|AssetDiet|MobileGfx|TouchControls|Showreel|Clock|Time)/;
const MISSION_LIKE = /Heist|Mission|Quest|Objective|Race|Chase|Pursuit|Hunt|Act\d|Job|Smuggle|Assault|Bounty|Rampage|Wanted|Police/i;

interface Wrapped {
  target: AnySys;
  name: string;
  x: number; // static anchor
  z: number;
  prevUpdate: (dt: number) => void; // bound original update
  slot: number; // 0..3, chosen by least-loaded in the 1 Hz pass
  staggered: boolean; // decided only by the 1 Hz pass (hysteresis)
  accDt: number; // dt skipped while staggered, flushed on a slot hit
}

export class UpdateStagger3 {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private seen = new Set<AnySys>(); // every system already considered, once
  private cachedSystems: AnySys[] | null = null; // one cached game.systems snapshot
  private slotCounts: number[] = [0, 0, 0, 0]; // preallocated, reset per pass
  private ring: InstHandle | null = null;
  private ringVisible = false;
  private passAcc = 0;
  private collected = false;
  private skippedWindow = 0;
  private lastSkippedPerSec = 0;
  private cx = 0;
  private cz = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).updateStagger3 = this;
    try {
      this.ring = inst.add('ring', { x: SHOW_X, y: 0.05, z: SHOW_Z, scale: 9, color: 0xff9f1a });
    } catch { this.ring = null; }
    if (this.ring) this.ring.setVisible(false);
  }

  /** Systems exposing busy() (jobs, races, missions) are never staggered. */
  private isBusy(target: AnySys): boolean {
    try {
      return typeof target.busy === 'function' && target.busy() === true;
    } catch { return true; } // a broken busy() must not silence a system
  }

  /** True when a system must never be staggered, whatever its distance. */
  private isProtected(target: AnySys): boolean {
    const name = target.constructor?.name ?? '';
    if (PROTECTED.test(name) || MISSION_LIKE.test(name)) return true;
    if (target === (this.game as any).player) return true;
    if (typeof target.fixedUpdate === 'function') return true; // physics / fixed-step work
    if (target.__staggered || target.__staggered2 || target.__snoozed || target.__staggered3) return true;
    if (typeof target.update !== 'function') return true;
    const a = (target.constructor as any)?.anchor; // static anchor = fixed-place ambient system
    if (!a || typeof a.x !== 'number' || typeof a.z !== 'number' || !Number.isFinite(a.x) || !Number.isFinite(a.z)) return true;
    return false;
  }

  /**
   * Cache game.systems once and wrap every eligible, not-yet-owned system.
   * Re-runs only when game.systems grows (a streamed-in feature); `seen`
   * keeps the scan from re-considering anything already decided.
   */
  private collect(): void {
    const list = this.game.systems as unknown as AnySys[];
    if (this.cachedSystems !== list || this.cachedSystems === null) {
      this.cachedSystems = list;
    }
    for (const target of list) {
      if (this.seen.has(target)) continue;
      this.seen.add(target);
      if (this.isProtected(target)) continue;
      const a = (target.constructor as any).anchor;
      const w: Wrapped = {
        target,
        name: target.constructor?.name ?? 'unknown',
        x: a.x, z: a.z,
        prevUpdate: target.update.bind(target),
        slot: 0, staggered: false, accDt: 0,
      };
      target.__staggered3 = true;
      target.update = (dt: number) => this.onUpdate(w, dt);
      this.wrapped.push(w);
    }
  }

  /**
   * 1 Hz pass: assign far systems to the least-loaded of the 4 slots,
   * restore near systems, leave the 120-250 m hysteresis band alone.
   * Distance is from the camera (falls back to the player position).
   */
  private assign(): void {
    const cam = this.game.gfx?.camera?.position;
    const p = this.game.player?.position;
    if (cam) { this.cx = cam.x; this.cz = cam.z; }
    else if (p) { this.cx = p.x; this.cz = p.z; }
    this.slotCounts[0] = 0; this.slotCounts[1] = 0;
    this.slotCounts[2] = 0; this.slotCounts[3] = 0;
    for (const w of this.wrapped) if (w.staggered && !this.isBusy(w.target)) this.slotCounts[w.slot]++;
    for (const w of this.wrapped) {
      if (this.isBusy(w.target)) { w.staggered = false; continue; }
      const dx = this.cx - w.x, dz = this.cz - w.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > FAR2) {
        let slot = 0;
        for (let s = 1; s < SLOTS; s++) if (this.slotCounts[s] < this.slotCounts[slot]) slot = s;
        if (!w.staggered) { w.slot = slot; this.slotCounts[slot]++; }
        w.staggered = true;
      } else if (d2 <= NEAR2) {
        w.staggered = false;
      }
      // 120-250 m: hysteresis - keep whatever the previous pass decided.
    }
  }

  private onUpdate(w: Wrapped, dt: number): void {
    if (!w.staggered) {
      if (w.accDt > 0) { // flush dt skipped before a near restore
        const flush = Math.min(dt + w.accDt, MAX_DT);
        w.accDt = 0;
        w.prevUpdate(flush);
      } else {
        w.prevUpdate(dt);
      }
      return;
    }
    if (this.isBusy(w.target)) { // a job started while far: restore now
      w.staggered = false;
      if (w.accDt > 0) { const flush = Math.min(dt + w.accDt, MAX_DT); w.accDt = 0; w.prevUpdate(flush); }
      else w.prevUpdate(dt);
      return;
    }
    w.accDt += dt;
    if (this.game.frame % SLOTS !== w.slot) { this.skippedWindow++; return; }
    const runDt = Math.min(w.accDt, MAX_DT);
    w.accDt = 0;
    w.prevUpdate(runDt);
  }

  update(dt: number): void {
    this.passAcc += dt;
    if (this.passAcc < 1) return; // 1 Hz only; wrapper work is O(1)
    this.passAcc = 0;
    if (!this.collected && this.game.time >= FIRST_COLLECT_AT) {
      this.collect();
      this.collected = true;
    } else if (this.collected && this.game.systems.length !== this.seen.size) {
      this.collect(); // a streamed feature appeared or left; consider only new ones
    }
    this.assign();
    this.lastSkippedPerSec = this.skippedWindow;
    this.skippedWindow = 0;
    // Show-spot ring: visible while anything is staggered and the camera is
    // anywhere near the show spot (worldwide perf system, else hidden).
    let visible = false;
    if (this.wrapped.length > 0) {
      const dx = this.cx - SHOW_X, dz = this.cz - SHOW_Z;
      visible = dx * dx + dz * dz < 500 * 500 && this.wrapped.some((w) => w.staggered);
    }
    if (visible !== this.ringVisible) {
      this.ringVisible = visible;
      if (this.ring) this.ring.setVisible(visible);
    }
  }

  /** Predecessor rota counts, read-only via game.feature (may be absent). */
  private predecessorStaggered(key: 'UpdateStagger2' | 'UpdateStagger'): number | null {
    try {
      const d = this.game.feature<{ debug?: () => { staggered?: number } }>(key)?.debug?.();
      return typeof d?.staggered === 'number' ? d.staggered : null;
    } catch { return null; }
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
      stagger2Staggered: this.predecessorStaggered('UpdateStagger2'),
      stagger1Staggered: this.predecessorStaggered('UpdateStagger'),
    };
  }

  dispose(): void {
    for (const w of this.wrapped) {
      w.target.update = w.prevUpdate;
      delete w.target.__staggered3;
    }
    this.wrapped.length = 0;
    this.seen.clear();
    this.cachedSystems = null;
    this.ring?.remove();
    this.ring = null;
    delete (this.game as any).updateStagger3;
  }
}
