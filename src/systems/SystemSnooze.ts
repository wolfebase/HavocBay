import type { Game } from '../core/Game';

/**
 * S379 - The Snooze Director.
 *
 * Performance rescue: wraps the five most expensive showcase systems
 * (DroneShow, Fireworks, SkyEvents, Birds, HeroPeds) exactly once and
 * skips their update()/fixedUpdate() while the player is far from the
 * system's anchor and outside its time window. A system whose debug()
 * reports activity is never snoozed. No draw calls, no per-frame
 * allocation: one player-position capture per frame, one squared-
 * distance check per wrapped system per call.
 *
 * Never touches the always-on core (player, traffic, weather, physics)
 * - only the five showcase systems named above.
 */

type AnySys = Record<string, any>;

interface Anchor { x: number; z: number; r2: number }
interface TargetCfg {
  key: string;               // (game as any)[key]
  anchors: Anchor[];         // static anchors; dynamic ones are merged in shouldRun()
  windows: [number, number][]; // hour windows [start, end), end may be <= start (wraps midnight)
  cityBox?: boolean;         // HeroPeds: never snooze while the player is inside the city box
  dynamicPos?: boolean;      // use target.position (Vector3) as an extra anchor
}

const CITY = 520;

function anchor(x: number, z: number, r: number): Anchor { return { x, z, r2: r * r }; }

const TARGETS: TargetCfg[] = [
  // DroneShow: nightly 21:00-23:30 over the water at (260, 760).
  { key: 'droneShow', anchors: [anchor(260, 760, 800)], windows: [[21, 23.5]] },
  // Fireworks: 22:00-22:30 from the barge at (320, 700); missionComplete /
  // ship mini-shows are covered by the debug().active guard.
  { key: 'fireworks', anchors: [anchor(320, 700, 800)], windows: [[22, 22.5]] },
  // SkyEvents: aurora 00:00-04:00 + night shooting stars; anchor is the
  // city centre (stars/aurora are camera-anchored), rainbow is covered
  // by the debug().rainbowIntensity guard.
  { key: 'skyEvents', anchors: [anchor(0, 0, 1000)], windows: [[18, 6]] },
  // Birds: gull anchor (262, 620) + the six downtown pigeon groups,
  // 05:00-20:30.
  {
    key: 'birds',
    anchors: [
      anchor(262, 620, 400),
      anchor(12, 12, 400), anchor(70, -70, 400), anchor(-70, 70, 400),
      anchor(-94, -94, 400), anchor(176, 152, 400), anchor(-176, 176, 400),
    ],
    windows: [[5, 20.5]],
    dynamicPos: true, // target.position tracks the gull anchor
  },
  // HeroPeds: nearest-hero position, 250 m, all hours, but never while
  // the player is inside the city box (their own active condition).
  { key: 'heroPeds', anchors: [], windows: [], cityBox: true, dynamicPos: true },
];

function inWindow(tod: number, windows: [number, number][]): boolean {
  for (const [a, b] of windows) {
    if (a <= b) { if (tod >= a && tod < b) return true; }
    else if (tod >= a || tod < b) return true; // wraps midnight
  }
  return false;
}

interface Wrapped {
  cfg: TargetCfg;
  target: AnySys;
  origUpdate: ((dt: number) => void) | undefined;
  origFixed: ((dt: number) => void) | undefined;
  debugActive: boolean; // refreshed at most every 0.5 s from debug()
  asleep: boolean;
  lastDebugAt: number;
}

export class SystemSnooze {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private pending: TargetCfg[] = [...TARGETS];
  private px = 0; private pz = 0; private tod = 12;
  private cacheFrame = -1;
  private skipWindow = 0; private skipInWindow = 0;
  private lastSkippedPerSec = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).systemSnooze = this;
    this.tryWrapAll();
  }

  private tryWrapAll(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const cfg = this.pending[i];
      const target = (this.game as any)[cfg.key] as AnySys | undefined;
      if (!target || target.__snoozeWrapped) { if (target) this.pending.splice(i, 1); continue; }
      const w: Wrapped = {
        cfg, target,
        origUpdate: typeof target.update === 'function' ? target.update.bind(target) : undefined,
        origFixed: typeof target.fixedUpdate === 'function' ? target.fixedUpdate.bind(target) : undefined,
        debugActive: false, asleep: false, lastDebugAt: -1,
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
    const cfg = w.cfg;
    if (w.debugActive) return true;                 // active system: never snooze
    if (cfg.windows.length && inWindow(this.tod, cfg.windows)) return true;
    if (cfg.cityBox && Math.abs(this.px) <= CITY && Math.abs(this.pz) <= CITY) return true;
    let near = false;
    for (const a of cfg.anchors) {
      const dx = this.px - a.x, dz = this.pz - a.z;
      if (dx * dx + dz * dz <= a.r2) { near = true; break; }
    }
    if (!near && cfg.dynamicPos) {
      const pos = w.target.position;
      if (pos && typeof pos.x === 'number' && typeof pos.z === 'number') {
        const dx = this.px - pos.x, dz = this.pz - pos.z;
        if (dx * dx + dz * dz <= 250 * 250) near = true;
      }
    }
    if (near) { if (w.asleep) w.asleep = false; return true; }
    if (!w.asleep) { w.asleep = true; this.hideMeshes(w.target); } // freeze hidden, not frozen-on-screen
    return false;
  }

  /** Hide the few known mesh props on a snooze transition; their update restores visibility on wake. */
  private hideMeshes(t: AnySys): void {
    const hide = (m: any) => { if (m && typeof m === 'object' && 'visible' in m) m.visible = false; };
    hide(t.mesh); hide(t.gulls); hide(t.pigeons); hide(t.points); hide(t.barge);
    hide(t.aurora); hide(t.rainbow);
    if (Array.isArray(t.meshes)) for (const m of t.meshes) hide(m);
  }

  private noteSkip(): void {
    this.skipInWindow++;
  }

  /** Refresh cached debug().active flags (<= 2x/s) and the skip-rate counter. */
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
      if (now - w.lastDebugAt < 0.5) continue;
      w.lastDebugAt = now;
      try {
        if (typeof w.target.debug === 'function') {
          const d = w.target.debug();
          w.debugActive = !!d && (d.active === true || (typeof d.auroraIntensity === 'number' && d.auroraIntensity > 0.01)
            || (typeof d.rainbowIntensity === 'number' && d.rainbowIntensity > 0.01)
            || (typeof d.starsActive === 'number' && d.starsActive > 0));
        }
      } catch { /* a broken debug() must never break the snooze director */ }
    }
  }

  dispose(): void {
    for (const w of this.wrapped) {
      if (w.origUpdate) w.target.update = w.origUpdate;
      if (w.origFixed) w.target.fixedUpdate = w.origFixed;
      delete w.target.__snoozeWrapped;
    }
    this.wrapped.length = 0;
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
    };
  }
}
