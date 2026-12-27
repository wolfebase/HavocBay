import type { Game } from '../core/Game';

/**
 * S408 - Snooze Fleet 2.
 *
 * Performance rescue following src/systems/SystemSnooze.ts (S379), for the
 * next eight showcase systems: Carnival, ConcertArena, Wildlife, BeachLife,
 * HeroStreet, StreetOrchestra, Parade and Marathon. Each target's
 * update()/fixedUpdate() is wrapped exactly once (targets already marked
 * __snoozeWrapped / __snoozed - e.g. by SnoozeTable - are never wrapped
 * twice) and skipped while the player is outside the system's radius.
 *
 * Wake rules, in order: (1) the player is engaged with the system - a real
 * participation flag from its debug() (riding, bumping, seated, shift,
 * racing, fed, forced...), never mere open-hours; (2) the player is inside
 * the city's radius anchor; (3) HeroStreet only, the player is inside the
 * city box (its own active gate). Open-hours alone never force a wake:
 * every target already re-checks distance inside update(), so freezing it
 * far away is safe and phase/timer state derives from game.time / tod.
 * On sleep, the target's known group meshes are hidden so nothing freezes
 * on screen; on wake the target's first update() re-evaluates visibility.
 *
 * BeachLife (src/world/BeachLife.ts) is build-time only - buildBeachLife()
 * runs once from Coast during City construction, it has no update() and no
 * game prop - so there is nothing to wrap; it is listed as unwrappable and
 * costs zero per-frame work by construction.
 *
 * Zero new draw calls, no per-frame allocation: one player-position
 * capture per frame (cached by game.frame), one squared-distance check per
 * anchor per call, debug() polled at most every 0.5 s per target.
 * Never wraps the always-on core (player, traffic, weather, physics).
 * Registered before SnoozeTable in Game so these eight claim their
 * wrappers first with the larger S408 radii.
 */

type AnySys = Record<string, any>;

interface Anchor { x: number; z: number; r2: number }
interface TargetCfg {
  key: string;                          // (game as any)[key]
  anchors: Anchor[];                    // empty for cityBox targets
  windows: [number, number][];          // open hours (debug reporting only)
  cityBox?: boolean;                    // HeroStreet: run only inside the city box
  hide: string[];                       // target props hidden on sleep transition
  participate?: (d: AnySys) => boolean; // real engagement, from debug()
}

const CITY = 520;
function anchor(x: number, z: number, r: number): Anchor { return { x, z, r2: r * r }; }

const TARGETS: TargetCfg[] = [
  // Pier Carnival (Carnival.ts): midway (262, 640) / wheel (300, 660); 17:00-02:00 every 3rd day.
  {
    key: 'carnival', anchors: [anchor(270, 650, 500)], windows: [[17, 2]],
    hide: ['group'],
    participate: (d) => d.riding === true || d.bumping === true || (typeof d.toss === 'number' && d.toss > 0),
  },
  // Bayline Bowl (ConcertArena.ts): block centre (451, 205); show 19:00-23:00.
  {
    key: 'concert', anchors: [anchor(451, 205, 500)], windows: [[19, 23]],
    hide: ['group'],
    participate: (d) => d.seated === true || d.shift === true,
  },
  // Outskirts wildlife (Wildlife.ts): herds / foxes x 850-1400, z -1000..-300; 06:00-20:00.
  // Two anchors cover the whole spread at the spec's 600 m radius.
  {
    key: 'wildlife', anchors: [anchor(1100, -650, 600), anchor(1100, -450, 600)], windows: [[6, 20]],
    hide: ['deer', 'foxes', 'herons'],
    participate: (d) => d.fed === true,
  },
  // HeroStreet (HeroStreet.ts): player-following lamps/signals/hydrants,
  // no single anchor - its own gate is the city box. fixedUpdate only
  // re-picks spots every 0.25 s; outside the box it does nothing anyway.
  { key: 'heroStreet', anchors: [], windows: [], cityBox: true, hide: ['lamps', 'signals', 'hydrants'] },
  // Street Orchestra (StreetOrchestra.ts): stage (91, -73); 17:00-20:00.
  {
    key: 'orchestra', anchors: [anchor(91, -73, 400)], windows: [[17, 20]],
    hide: ['group'],
    participate: (d) => d.set === true || d.shift === true,
  },
  // Street parade (Parade.ts): avenue z = 0, x -246..246; 12:00-12:40.
  // Phase derives from timeOfDay, so a frozen parade resumes in place.
  {
    key: 'parade', anchors: [anchor(0, 0, 500)], windows: [[12, 12.667]],
    hide: ['group'],
    participate: (d) => d.forced === true,
  },
  // Bayshore Marathon (Marathon.ts): beachfront z = 369, x -164..369; 07:00-09:00.
  {
    key: 'marathon', anchors: [anchor(100, 369, 450)], windows: [[7, 9]],
    hide: ['group'],
    participate: (d) => d.racing === true,
  },
];

/** Build-time only (no update / no game prop): reported, never wrapped. */
const UNWRAPPABLE = ['beachLife'];

interface Wrapped {
  cfg: TargetCfg;
  target: AnySys;
  origUpdate: ((dt: number) => void) | undefined;
  origFixed: ((dt: number) => void) | undefined;
  participating: boolean; // refreshed at most every 0.5 s from debug()
  asleep: boolean;
  lastDebugAt: number;
}

export class SystemSnooze2 {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private pending: TargetCfg[] = [...TARGETS];
  private skipped: string[] = []; // already wrapped by another director
  private px = 0; private pz = 0; private tod = 12;
  private cacheFrame = -1;
  private skipWindow = 0; private skipInWindow = 0;
  private lastSkippedPerSec = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).systemSnooze2 = this;
    this.tryWrapAll();
  }

  private tryWrapAll(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const cfg = this.pending[i];
      const target = (this.game as any)[cfg.key] as AnySys | undefined;
      if (!target) continue; // not constructed yet; retry next frame
      if (target.__snoozeWrapped || target.__snoozed) {
        this.skipped.push(cfg.key);
        this.pending.splice(i, 1);
        continue;
      }
      const w: Wrapped = {
        cfg, target,
        origUpdate: typeof target.update === 'function' ? target.update.bind(target) : undefined,
        origFixed: typeof target.fixedUpdate === 'function' ? target.fixedUpdate.bind(target) : undefined,
        participating: false, asleep: false, lastDebugAt: -1,
      };
      if (!w.origUpdate && !w.origFixed) { this.pending.splice(i, 1); continue; }
      target.__snoozeWrapped = true;
      if (w.origUpdate) {
        target.update = (dt: number) => { if (!this.shouldRun(w)) { this.noteSkip(); return; } w.origUpdate!(dt); };
      }
      if (w.origFixed) {
        target.fixedUpdate = (dt: number) => { if (!this.shouldRun(w)) { this.noteSkip(); return; } w.origFixed!(dt); };
      }
      this.wrapped.push(w);
      this.pending.splice(i, 1);
    }
  }

  /** One player-position / time-of-day capture per frame, shared by every wrapper. */
  private capture(): void {
    const g = this.game as any;
    if (this.cacheFrame === g.frame) return;
    this.cacheFrame = g.frame;
    const p = g.player?.position;
    if (p) { this.px = p.x; this.pz = p.z; }
    this.tod = typeof g.gfx?.timeOfDay === 'number' ? g.gfx.timeOfDay : 12;
  }

  /** True when the wrapped system must run this call. */
  private shouldRun(w: Wrapped): boolean {
    this.capture();
    if (w.participating) return true; // engaged player: never snooze
    const cfg = w.cfg;
    if (cfg.cityBox) {
      if (Math.abs(this.px) <= CITY && Math.abs(this.pz) <= CITY) {
        if (w.asleep) w.asleep = false;
        return true;
      }
      if (!w.asleep) { w.asleep = true; this.hideMeshes(w); }
      return false;
    }
    for (const a of cfg.anchors) {
      const dx = this.px - a.x, dz = this.pz - a.z;
      if (dx * dx + dz * dz <= a.r2) { if (w.asleep) w.asleep = false; return true; }
    }
    if (!w.asleep) { w.asleep = true; this.hideMeshes(w); } // freeze hidden, not frozen-on-screen
    return false;
  }

  /** Hide the target's known top-level meshes on a sleep transition. */
  private hideMeshes(w: Wrapped): void {
    for (const name of w.cfg.hide) {
      const m = w.target[name];
      if (m && typeof m === 'object' && 'visible' in m) m.visible = false;
    }
  }

  private noteSkip(): void { this.skipInWindow++; }

  /** Refresh cached participation flags (<= 2x/s) and the skip-rate counter. */
  update(dt: number): void {
    this.capture();
    if (this.pending.length) this.tryWrapAll();
    this.skipWindow += dt;
    if (this.skipWindow >= 1) {
      this.lastSkippedPerSec = this.skipInWindow;
      this.skipInWindow = 0;
      this.skipWindow = 0;
    }
    const now = this.game.time;
    for (const w of this.wrapped) {
      if (!w.cfg.participate || now - w.lastDebugAt < 0.5) continue;
      w.lastDebugAt = now;
      try {
        if (typeof w.target.debug === 'function') {
          const d = w.target.debug();
          w.participating = !!d && w.cfg.participate(d);
        }
      } catch { /* a broken debug() must never break the snooze fleet */ }
    }
  }

  dispose(): void {
    for (const w of this.wrapped) {
      if (w.origUpdate) w.target.update = w.origUpdate;
      if (w.origFixed) w.target.fixedUpdate = w.origFixed;
      delete w.target.__snoozeWrapped;
    }
    this.wrapped.length = 0;
    this.skipped.length = 0;
    this.pending = [...TARGETS];
  }

  debug() {
    let snoozed = 0;
    for (const w of this.wrapped) if (w.asleep) snoozed++;
    return {
      active: this.wrapped.length > 0,
      visible: this.wrapped.length > 0 && snoozed < this.wrapped.length,
      wrapped: this.wrapped.map((w) => w.cfg.key),
      snoozed,
      skippedPerSec: this.lastSkippedPerSec,
      pending: this.pending.map((c) => c.key),
      skipped: [...this.skipped],
      unwrappable: [...UNWRAPPABLE],
      tod: +this.tod.toFixed(2),
    };
  }
}
