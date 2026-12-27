import type { Game } from '../core/Game';

/**
 * S418 [P1] - SnoozeTable: thirty more showcase systems sleep when far away.
 *
 * Performance rescue, following src/systems/SystemSnooze.ts (S379): each
 * wrapped system's update()/fixedUpdate() is replaced exactly once with a
 * wrapper that returns early when the player is farther than r (scaled by
 * radiusScale) from the system's fixed anchor AND outside its time window,
 * unless its cached debug().active flag is true (refreshed at most once per
 * second). Systems already marked __snoozed or __snoozeWrapped (SystemSnooze
 * and the later Snooze Fleet 2 wrap some) are never wrapped twice.
 *
 * No draw calls, no per-frame allocation: one player-position / time-of-day
 * capture per frame (cached by game.frame), one squared-distance check per
 * wrapped system per call, one 1 Hz debug() poll per wrapped system.
 * Never wraps the always-on core (player, traffic, weather, physics).
 */

type AnySys = Record<string, any>;

export interface SnoozeEntry {
  prop: string;             // (game as any)[prop]
  x: number;                // fixed anchor
  z: number;
  r: number;                // sleep radius, metres (260 default, 420 sky shows)
  hours?: [number, number]; // time window [start, end), end may be <= start (wraps midnight)
}

// Anchors / hours taken from each file's header comment and constants.
// Deliberately excluded: droneShow, fireworks, skyEvents, birds, heroPeds
// (SystemSnooze), and dynamic player-following systems (heroStreet, meteors,
// lightning) which have no single fixed anchor.
export const SNOOZE_TABLE: SnoozeEntry[] = [
  // Pier Carnival (Carnival.ts): midway deck (262, 640), wheel (300, 660); 17:00-02:00.
  { prop: 'carnival', x: 270, z: 650, r: 260, hours: [17, 2] },
  // Bayline Bowl (ConcertArena.ts): block centre (451, 205); show 19:00-23:00.
  { prop: 'concert', x: 451, z: 205, r: 260, hours: [19, 23] },
  // Outskirts wildlife (Wildlife.ts): herds x 850-1400, z -1000..-300; 06:00-20:00.
  { prop: 'wildlife', x: 1100, z: -650, r: 420, hours: [6, 20] },
  // Street parade (Parade.ts): avenue z=0, x -246..246; 12:00-12:40.
  { prop: 'parade', x: 0, z: 0, r: 260, hours: [12, 12.667] },
  // Bayshore Marathon (Marathon.ts): beachfront z=369, x -164..369; 07:00-09:00.
  { prop: 'marathon', x: 100, z: 369, r: 420, hours: [7, 9] },
  // Night UFO (Ufo.ts): CX 1006, CZ -420; 01:00-03:30.
  { prop: 'ufo', x: 1006, z: -420, r: 260, hours: [1, 3.5] },
  // Dolphins / whale (SeaLife.ts): circuit (235, 730), whale (262, 860); 06:00-19:00.
  { prop: 'seaLife', x: 235, z: 730, r: 420, hours: [6, 19] },
  // Skywriter (Skywriter.ts): writing over (260, 160, 760); 11:00-13:00. Sky show.
  { prop: 'skywriter', x: 260, z: 760, r: 420, hours: [11, 13] },
  // Feed blimp (Blimp.ts): 420 m loop around (0, 0) at y 140, all day. Sky show.
  { prop: 'blimp', x: 0, z: 0, r: 420 },
  // Hot-air balloons (Balloons.ts): x 700-1300, z -900..-200; 06:00-19:00. Sky show.
  { prop: 'balloons', x: 1000, z: -550, r: 420, hours: [6, 19] },
  // Lighthouse beams (Beams.ts): LH (-154, 1936) + searchlights; night only.
  { prop: 'beams', x: -154, z: 1936, r: 260, hours: [18, 6] },
  // Ghost ship (GhostShip.ts): (180, 880) to pier (262, 700); 01:00-04:00.
  { prop: 'ghostShip', x: 221, z: 790, r: 420, hours: [1, 4] },
  // Cloud whale (CloudWhale.ts): 350 m loop over downtown, pad (-41, 0); 07:00-20:00.
  { prop: 'cloudWhale', x: -41, z: 0, r: 420, hours: [7, 20] },
  // Ocean liner (OceanLiner.ts): loop through the outer bay (FerryStops LINER_ROUTE).
  { prop: 'oceanLiner', x: 230, z: 900, r: 1000 },
  // Bay Dragon kite (DragonKite.ts): over the pier bay (262, 700); 16:30-20:30.
  { prop: 'dragonKite', x: 262, z: 700, r: 420, hours: [16.5, 20.5] },
  // Neon manta (NeonManta.ts): centre (320, 22, 780); 17:30-21:00. Sky show.
  { prop: 'manta', x: 320, z: 780, r: 420, hours: [17.5, 21] },
  // Air show (AirShow.ts): centre (262, 760); 18:00-20:30. Sky show.
  { prop: 'airShow', x: 262, z: 760, r: 420, hours: [18, 20.5] },
  // Winter festival (WinterFestival.ts): sled hill (968, -893) + avenue stalls.
  { prop: 'winterFest', x: 968, z: -893, r: 420 },
  // Wind farm (WindFarm.ts): hut (1000, -720), turbines x 950-1250; 06:00-20:00.
  { prop: 'windFarm', x: 1100, z: -720, r: 420, hours: [6, 20] },
  // Tidewater Dig (DigSite.ts): excavation at (1300, -380); 08:00-18:00.
  { prop: 'digSite', x: 1300, z: -380, r: 260, hours: [8, 18] },
  // Petting zoo (PettingZoo.ts): block centre (451, 369); 09:00-19:00.
  { prop: 'pettingZoo', x: 451, z: 369, r: 260, hours: [9, 19] },
  // Glider port (GliderPort.ts): (1150, -260); 08:00-19:00.
  { prop: 'gliderPort', x: 1150, z: -260, r: 420, hours: [8, 19] },
  // Ski lodge (SkiLodge.ts): lodge (1080, -880), run to -940; 08:00-19:00.
  { prop: 'skiLodge', x: 1080, z: -880, r: 420, hours: [8, 19] },
  // Fortuna volcano (Volcano.ts): crater (2100, 450); 07:00-19:00.
  { prop: 'volcano', x: 2100, z: 450, r: 260, hours: [7, 19] },
  // Ghost tour (GhostTour.ts): warehouse (-287, -123); 01:00-04:00.
  { prop: 'ghostTour', x: -287, z: -123, r: 260, hours: [1, 4] },
  // Low tide (LowTide.ts): shelf at (262, 700) on 4th-dawn / evening tides.
  { prop: 'lowTide', x: 262, z: 700, r: 260 },
  // Flash flood (FlashFlood.ts): canal z=-287, underpasses x -82 / 164.
  { prop: 'flashFlood', x: 0, z: -287, r: 420 },
  // Storm sewer (Sewer.ts): tunnel x 41-205, z=-369, ladders at 82 / 164.
  { prop: 'sewer', x: 123, z: -369, r: 260 },
  // Lantern festival night market (NightMarket.ts): avenue z=0, x -164..164; 18:00-02:00.
  { prop: 'nightMarket', x: 0, z: 0, r: 260, hours: [18, 2] },
  // Kite festival (KiteFestival.ts): flock centre (100, 470); 09:00-19:00.
  { prop: 'kiteFestival', x: 100, z: 470, r: 420, hours: [9, 19] },
];

function inWindow(tod: number, hours: [number, number]): boolean {
  const [a, b] = hours;
  if (a <= b) return tod >= a && tod < b;
  return tod >= a || tod < b; // wraps midnight
}

interface Wrapped {
  entry: SnoozeEntry;
  target: AnySys;
  origUpdate: ((dt: number) => void) | undefined;
  origFixed: ((dt: number) => void) | undefined;
  debugActive: boolean; // refreshed at most once per second from debug()
  sleeping: boolean;
  lastDebugAt: number;
}

export class SnoozeTable {
  private game: Game;
  private wrapped: Wrapped[] = [];
  private pending: SnoozeEntry[] = [...SNOOZE_TABLE];
  /** Multiplies every entry's radius; the online quality governor sets it later. */
  radiusScale = 1;
  private px = 0;
  private pz = 0;
  private tod = 12;
  private cacheFrame = -1;
  private skipWindow = 0;
  private skipInWindow = 0;
  private lastSkippedPerSec = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).snoozeTable = this;
    // 2 s after construction: every showcase system is registered by then.
    setTimeout(() => this.tryWrapAll(), 2000);
  }

  private tryWrapAll(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const entry = this.pending[i];
      const target = (this.game as any)[entry.prop] as AnySys | undefined;
      if (!target) continue; // not constructed yet; retry next frame
      if (target.__snoozed || target.__snoozeWrapped) { this.pending.splice(i, 1); continue; }
      const w: Wrapped = {
        entry, target,
        origUpdate: typeof target.update === 'function' ? target.update.bind(target) : undefined,
        origFixed: typeof target.fixedUpdate === 'function' ? target.fixedUpdate.bind(target) : undefined,
        debugActive: false, sleeping: false, lastDebugAt: -1,
      };
      if (!w.origUpdate && !w.origFixed) { this.pending.splice(i, 1); continue; }
      target.__snoozed = true;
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
    if (w.debugActive) return true; // active system: never snooze
    const e = w.entry;
    if (e.hours && inWindow(this.tod, e.hours)) return true;
    const r = e.r * this.radiusScale;
    const dx = this.px - e.x, dz = this.pz - e.z;
    if (dx * dx + dz * dz <= r * r) { w.sleeping = false; return true; }
    w.sleeping = true;
    return false;
  }

  private noteSkip(): void {
    this.skipInWindow++;
  }

  /** Retry pending wraps, refresh cached debug().active flags (<= 1 Hz each) and the skip-rate counter. */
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
      if (now - w.lastDebugAt < 1) continue;
      w.lastDebugAt = now;
      try {
        if (typeof w.target.debug === 'function') {
          const d = w.target.debug();
          w.debugActive = !!d && d.active === true;
        }
      } catch { /* a broken debug() must never break the snooze table */ }
    }
  }

  dispose(): void {
    for (const w of this.wrapped) {
      if (w.origUpdate) w.target.update = w.origUpdate;
      if (w.origFixed) w.target.fixedUpdate = w.origFixed;
      delete w.target.__snoozed;
    }
    this.wrapped.length = 0;
  }

  debug() {
    let sleeping = 0;
    for (const w of this.wrapped) if (w.sleeping) sleeping++;
    return {
      active: this.wrapped.length > 0,
      visible: false,
      wrapped: this.wrapped.length,
      sleeping,
      skippedPerSec: this.lastSkippedPerSec,
    };
  }
}
