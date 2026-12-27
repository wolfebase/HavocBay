/**
 * Audio Diet Consolidated - the ONE far-audio decision for positional one-shots.
 *
 * AudioDiet2 (120 m / 90 m) and AudioDiet3 (ambient only, 250 m / 180 m)
 * each wrapped eng.play on their own clocks, so a far siren-adjacent crowd
 * could be muted twice. Neither was ever registered in Game.ts, and
 * AudioBudgetConsolidated already owns the inner rules (duck past 250 m,
 * silent past 400 m, ambient loops). This file is the single outer far
 * gate underneath that: one wrapper on the instance eng.play, one cached
 * entry list, one 1 Hz scan.
 *
 *   - > 350 m from the camera: dropped here, before any inner diet spends
 *     a voice or decodes a buffer. One decision, one drop.
 *   - 300-350 m: hysteresis band (50 m). A source muted before stays
 *     dropped; a source audible before passes unchanged to
 *     AudioBudgetConsolidated, which ducks it - no double attenuation.
 *   - <= 300 m: audible again, full gain.
 *   - <= 60 m from the camera, <= 12 m from the player, or <= 15 m from
 *     the player's own ride (vehicle ?? flying): guard - always heard,
 *     and any remembered mute for the source is cleared. This gate runs
 *     outermost, so it must carry the ride guard itself: dropping a
 *     ride-proximate sound here would pre-empt the inner diets' guards.
 *
 * Never muted: non-positional cues, bus 'music', and the union of the old
 * protected lists (sirens, guns, explosions, engines, horns, mission /
 * wanted / phone cues). game.music is never read or written.
 * AudioDiet2 / AudioDiet3 keep only their debug() and delegate here.
 */
import type { Game, System } from '../core/Game';
import type { PlayOpts } from '../audio/AudioEngine';

const CUT_M = 350; // drop beyond this (outer far gate)
const RESTORE_M = 300; // restore within this (50 m hysteresis band)
const GUARD_M = 60; // camera guard: always heard within this
const CELL = 20; // m: sources within one ground cell share an entry
const PLAYER_M = 12; // cues this close to the player are always heard
const RIDE_M = 15; // cues this close to the player's own vehicle / flying ride are always heard
const STALE_S = 30; // entries not requested for this long are forgotten
const MAX_ENTRIES = 512;

/** Sirens, combat, vehicles and mission / wanted / phone cues: always heard. */
const PROTECTED = /siren|gun|shot|pistol|magnum|revolver|shotty|black_powder|cz_|explosion|boom|engine|horn|handbrake|jingle|star|wanted|mission|confirm|bong|threeTone|lowDown|pass|fail|checkpoint|objective|coin|toast|pass|screech/i;

interface Entry {
  muted: boolean;
  srcKey: string;
  lastSeen: number;
  lastX: number;
  lastY: number;
  lastZ: number;
}

interface Eng {
  play: (src: string | AudioBuffer, o?: PlayOpts) => boolean;
  ready?: boolean;
  __hbDietConsolidatedWrapped?: boolean;
  __hbDietConsolidatedPlay?: (src: string | AudioBuffer, o?: PlayOpts) => boolean;
}

export class AudioDietConsolidated implements System {
  private installed = false;
  private disposed = false;
  private acc = 0;
  private entries = new Map<string, Entry>();
  private srcIds = new Map<string, number>();
  private nextSrcId = 1;
  private checked = 0;
  private muted = 0;
  private dropped = 0;
  private restored = 0;
  private passed = 0;
  private bandPassed = 0;
  private bandKept = 0;

  constructor(private game: Game) {
    (game as any).audioDietConsolidated = this;
    this.install();
  }

  private eng(): Eng | undefined { return (this.game as any).audio?.eng as Eng | undefined; }

  /** Chain onto whatever eng.play is current (AudioBudgetConsolidated first). */
  private install() {
    if (this.installed || this.disposed) return;
    const eng = this.eng();
    if (!eng || eng.__hbDietConsolidatedWrapped) return;
    eng.__hbDietConsolidatedWrapped = true;
    const prev = eng.play.bind(eng);
    eng.__hbDietConsolidatedPlay = prev;
    const self = this;
    eng.play = function (src: string | AudioBuffer, o: PlayOpts = {}): boolean {
      return self.gate(prev, src, o);
    };
    (eng.play as any).__hbDietConsolidatedOwner = this;
    this.installed = true;
  }

  /** True when a source sits on the player's own ride (vehicle ?? flying). */
  private nearRide(x: number, y: number, z: number): boolean {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    const rp = ride?.position;
    if (rp && typeof rp.x === 'number') {
      const dx = x - rp.x, dy = y - rp.y, dz = z - rp.z;
      if (dx * dx + dy * dy + dz * dz <= RIDE_M * RIDE_M) return true;
    }
    return false;
  }

  private srcId(src: string): number {
    let id = this.srcIds.get(src);
    if (id === undefined) this.srcIds.set(src, (id = this.nextSrcId++));
    return id;
  }

  /** Muted state of a nearby entry for the same sound (cell crossing only). */
  private inheritMuted(srcKey: string, x: number, y: number, z: number): boolean {
    for (const e of this.entries.values()) {
      if (e.srcKey !== srcKey || !e.muted) continue;
      const dx = x - e.lastX, dy = y - e.lastY, dz = z - e.lastZ;
      if (dx * dx + dy * dy + dz * dz <= 45 * 45) return true;
    }
    return false;
  }

  private gate(prev: (src: string | AudioBuffer, o?: PlayOpts) => boolean, src: string | AudioBuffer, o: PlayOpts): boolean {
    if (this.disposed) return prev(src, o);
    const pos = o.position;
    if (!pos || o.bus === 'music') return prev(src, o);
    if (typeof src === 'string' && PROTECTED.test(src)) return prev(src, o);
    const pp = this.game.player?.position;
    if (pp) {
      const dx = pos.x - pp.x, dy = pos.y - pp.y, dz = pos.z - pp.z;
      if (dx * dx + dy * dy + dz * dz <= PLAYER_M * PLAYER_M) return prev(src, o);
    }

    this.checked++;
    const cam = this.game.gfx.camera.position;
    const dx = pos.x - cam.x, dy = pos.y - cam.y, dz = pos.z - cam.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);

    // AudioBuffer sources have no stable name: key them by cell only.
    const isStr = typeof src === 'string';
    const srcKey = isStr ? String(this.srcId(src)) : 'buf';
    const key = srcKey + '|' + Math.floor(pos.x / CELL) + '|' + Math.floor(pos.z / CELL);
    let e = this.entries.get(key);
    if (!e) {
      // A moving source crosses a cell every 20 m: inherit the muted state
      // from a nearby entry for the same sound, or the 300-350 m hysteresis
      // resets on every cell and the source flickers back in early.
      let muted = d > CUT_M;
      if (isStr && !muted && d > RESTORE_M) muted = this.inheritMuted(srcKey, pos.x, pos.y, pos.z);
      e = { muted, srcKey, lastSeen: this.game.time, lastX: pos.x, lastY: pos.y, lastZ: pos.z };
      if (this.entries.size >= MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(key, e);
    }
    e.lastSeen = this.game.time;
    e.lastX = pos.x; e.lastY = pos.y; e.lastZ = pos.z;

    // Guard: near the camera or the player's own ride nothing is ever
    // muted, and a remembered mute is cleared so the restore is visible
    // the moment it happens.
    if (d <= GUARD_M || this.nearRide(pos.x, pos.y, pos.z)) {
      if (e.muted) { e.muted = false; this.restored++; }
      this.passed++;
      return prev(src, o);
    }
    if (d > CUT_M) {
      if (!e.muted) { e.muted = true; this.muted++; }
      this.dropped++;
      return false; // one drop, before the inner diets / engine
    }
    if (d <= RESTORE_M) {
      if (e.muted) { e.muted = false; this.restored++; }
      this.passed++;
      return prev(src, o);
    }
    // Hysteresis band 300-350 m: keep the remembered state. Audible sources
    // pass unchanged so AudioBudgetConsolidated ducks them exactly once.
    if (e.muted) {
      this.bandKept++;
      this.dropped++;
      return false;
    }
    this.bandPassed++;
    return prev(src, o);
  }

  /** 1 Hz: forget stale sources and pre-restore muted ones now in range. */
  private scan() {
    if (!this.entries.size) return;
    const cam = this.game.gfx.camera.position;
    const now = this.game.time;
    for (const [key, e] of this.entries) {
      if (now - e.lastSeen > STALE_S) {
        this.entries.delete(key);
        continue;
      }
      if (e.muted) {
        const dx = e.lastX - cam.x, dy = e.lastY - cam.y, dz = e.lastZ - cam.z;
        if (dx * dx + dy * dy + dz * dz <= RESTORE_M * RESTORE_M) {
          e.muted = false;
          this.restored++;
        }
      }
    }
  }

  update(dt: number) {
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.install(); // audio may unlock / inner diets may install after us
    this.scan();
  }

  /** Distance-only factor at a position: 1 near / on the ride, 0.35 in the band, 0 far. */
  factorAt(x: number, y: number, z: number): number {
    const c = this.game.gfx.camera.position;
    const d = Math.sqrt((x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2);
    if (d <= GUARD_M || this.nearRide(x, y, z)) return 1;
    if (d > CUT_M) return 0;
    if (d <= RESTORE_M) return 1;
    return 0.35;
  }

  debug() {
    const eng = this.eng();
    let mutedNow = 0;
    for (const e of this.entries.values()) if (e.muted) mutedNow++;
    return {
      active: this.installed && !this.disposed,
      visible: this.installed && !!eng?.ready,
      installed: this.installed,
      audioReady: !!eng?.ready,
      budgetPresent: this.game.feature('AudioBudgetConsolidated') !== undefined,
      cutM: CUT_M,
      restoreM: RESTORE_M,
      guardM: GUARD_M,
      rideM: RIDE_M,
      entries: this.entries.size,
      mutedNow,
      checked: this.checked,
      muted: this.muted,
      dropped: this.dropped,
      restored: this.restored,
      passed: this.passed,
      bandPassed: this.bandPassed,
      bandKept: this.bandKept,
    };
  }

  dispose() {
    this.disposed = true;
    const eng = this.eng();
    if (eng && eng.__hbDietConsolidatedWrapped && eng.__hbDietConsolidatedPlay) {
      // Only restore if nobody chained a newer wrapper on top of ours.
      if (eng.play && (eng.play as any).__hbDietConsolidatedOwner === this) {
        eng.play = eng.__hbDietConsolidatedPlay;
      }
      eng.__hbDietConsolidatedWrapped = false;
      eng.__hbDietConsolidatedPlay = undefined;
    }
    this.installed = false;
    this.entries.clear();
    this.srcIds.clear();
    delete (this.game as any).audioDietConsolidated;
  }
}
