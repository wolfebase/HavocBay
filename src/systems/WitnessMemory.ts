import type { Game, System } from '../core/Game';

const NS = 'witness-memory';
const MAX_GRUDGES = 20;
const GRUDGE_TTL_HOURS = 24;
const HEAT_TTL_HOURS = 6;
const BONUS_PER_GRUDGE = 2;
const MAX_BONUS = 4;
const HEAT_BONUS = 1;
const MIN_DELAY = 1.2;
const LOOK_KEYS = ['top', 'bottom', 'jacket', 'shoes', 'hairColor'] as const;

interface Grudge {
  district: string;
  hash: string;
  /** Absolute in-game clock (hours) when this grudge expires. */
  expires: number;
}

interface TrackedGroup {
  district: string;
  hash: string;
  bonus: number;
  /** Witnesses.witnesses.length snapshot at first sight, to spot a group gone early. */
  size: number;
}

/**
 * S482 [W5] Witness memory.
 *
 * Witnesses (S1-era, src/systems/Witnesses.ts) pick 4-7 s to phone in a
 * crime, refunding the immediate heat and re-adding it when the call lands.
 * This layer remembers who called: every completed call records a grudge
 * keyed by district + the witness's clothing-colour hash in the
 * `witness-memory` profile namespace (max 20, expiring after 24 in-game
 * hours). A later witness in the same district wearing the same colours
 * calls 2 s faster per matching grudge (capped at 4 s) on top of the
 * baseline delay, so repeat offences in a place where you were already
 * reported get reported faster and faster.
 *
 * If a pending witness is chased off, flees or is killed before the call
 * lands, that grudge is cleared instead - but the district keeps a
 * 6 in-game hour "heat memory" flag, and every new witness there calls
 * 1 s faster while it lasts.
 *
 * No meshes, no DOM: this only polls the Witnesses system's witness list
 * (registered after Witnesses, so its update runs first) and nudges the
 * countdown timers in place. One small Map lookup per frame, no
 * per-frame allocation in the steady state.
 */
export class WitnessMemory implements System {
  private game: Game;
  private grudges: Grudge[] = [];
  /** district key -> absolute in-game clock (hours) when the flag expires. */
  private hot: Record<string, number> = {};
  /** group id -> info, for witness groups we have already timed. */
  private tracked = new Map<number, TrackedGroup>();
  /** In-game clock in hours, advanced by dt * gfx.timeScale like timeOfDay. */
  private clock = 0;
  private lastCalled = 0;
  private lastGrudgeBonus = 0;
  private callsTimed = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).witnessMemory = this;
    this.load();
    const witnesses = (game as any).witnesses;
    if (witnesses && typeof witnesses.debug === 'function') {
      this.lastCalled = witnesses.called ?? 0;
    }
    game.bus.on('crime', () => {
      // A crime is the moment a new witness group appears; the polling in
      // update() picks it up within a frame and applies any bonus.
    });
  }

  debug() {
    this.prune();
    return {
      active: this.grudges.length > 0 || this.hotCount() > 0 || this.tracked.size > 0,
      visible: this.tracked.size > 0,
      grudges: this.grudges.length,
      hotDistricts: this.hotCount(),
      lastBonus: this.lastGrudgeBonus,
      callsTimed: this.callsTimed,
    };
  }

  /** Clothing-colour hash from a ped's look, or '' when the ped has none. */
  private clothingHash(ped: any): string {
    const look = ped?.model?.look;
    if (!look) return '';
    let h = '';
    for (const k of LOOK_KEYS) {
      const v = look[k];
      h += v == null ? '_' : String(v);
      h += '|';
    }
    return h;
  }

  private hotCount(): number {
    let n = 0;
    for (const k of Object.keys(this.hot)) if (this.hot[k] > this.clock) n++;
    return n;
  }

  private isHot(district: string): boolean {
    const until = this.hot[district];
    return until !== undefined && until > this.clock;
  }

  private prune() {
    let changed = false;
    for (let i = this.grudges.length - 1; i >= 0; i--) {
      if (this.grudges[i].expires <= this.clock) {
        this.grudges.splice(i, 1);
        changed = true;
      }
    }
    for (const k of Object.keys(this.hot)) {
      if (this.hot[k] <= this.clock) {
        delete this.hot[k];
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private load() {
    const profile = (this.game as any).profile;
    if (!profile || typeof profile.get !== 'function') return;
    try {
      const saved = profile.get(NS, 'grudges', []) as Grudge[] | undefined;
      if (Array.isArray(saved)) {
        this.grudges = saved.filter(
          (g) => g && typeof g.district === 'string' && typeof g.hash === 'string' && typeof g.expires === 'number'
        ).slice(0, MAX_GRUDGES);
      }
      const hot = profile.get(NS, 'hot', {}) as Record<string, number> | undefined;
      if (hot && typeof hot === 'object') {
        for (const k of Object.keys(hot)) {
          if (typeof hot[k] === 'number' && hot[k] > this.clock) this.hot[k] = hot[k];
        }
      }
    } catch {
      // Corrupt save: start empty rather than blocking the game.
      this.grudges = [];
      this.hot = {};
    }
  }

  private save() {
    const profile = (this.game as any).profile;
    if (!profile || typeof profile.set !== 'function') return;
    try {
      profile.set(NS, 'grudges', this.grudges);
      profile.set(NS, 'hot', this.hot);
    } catch {
      // Persistence is best-effort; memory-only grudges still work.
    }
  }

  private recordGrudge(district: string, hash: string) {
    this.grudges.push({ district, hash, expires: this.clock + GRUDGE_TTL_HOURS });
    if (this.grudges.length > MAX_GRUDGES) this.grudges.splice(0, this.grudges.length - MAX_GRUDGES);
    this.save();
  }

  private clearGrudge(district: string, hash: string): boolean {
    const before = this.grudges.length;
    this.grudges = this.grudges.filter((g) => !(g.district === district && g.hash === hash));
    if (this.grudges.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  private bonusFor(district: string, hash: string): number {
    let matches = 0;
    for (let i = 0; i < this.grudges.length; i++) {
      if (this.grudges[i].district === district && this.grudges[i].hash === hash) matches++;
    }
    return Math.min(MAX_BONUS, matches * BONUS_PER_GRUDGE) + (this.isHot(district) ? HEAT_BONUS : 0);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const scale = typeof this.game.gfx.timeScale === 'number' ? this.game.gfx.timeScale : 1 / 60;
    this.clock += dt * scale;
    this.prune();

    const witnesses = (this.game as any).witnesses;
    if (!witnesses || !Array.isArray(witnesses.witnesses)) return;
    const list: any[] = witnesses.witnesses;
    const calledNow = typeof witnesses.called === 'number' ? witnesses.called : 0;
    const callLanded = calledNow > this.lastCalled;
    this.lastCalled = calledNow;

    // Drop groups that are no longer pending.
    for (const [group, info] of [...this.tracked]) {
      let present = false;
      for (let i = 0; i < list.length; i++) if (list[i].group === group) { present = true; break; }
      if (present) continue;
      this.tracked.delete(group);
      if (callLanded) {
        // The group phoned it in: remember the witness for 24 hours.
        this.recordGrudge(info.district, info.hash);
      } else {
        // Chased off, fled or killed before calling: clear that grudge and
        // leave the district on heat memory for 6 hours.
        this.clearGrudge(info.district, info.hash);
        this.hot[info.district] = this.clock + HEAT_TTL_HOURS;
        this.save();
      }
    }

    // Time any brand-new group once, on first sight.
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (this.tracked.has(w.group)) continue;
      const district = typeof w.district === 'string' && w.district ? w.district : 'the bay';
      const hash = this.clothingHash(w.ped);
      const bonus = this.bonusFor(district, hash);
      this.tracked.set(w.group, { district, hash, bonus, size: list.length });
      if (bonus > 0) {
        this.lastGrudgeBonus = bonus;
        this.callsTimed++;
        for (let j = 0; j < list.length; j++) {
          if (list[j].group !== w.group) continue;
          if (typeof list[j].t === 'number') list[j].t = Math.max(MIN_DELAY, list[j].t - bonus);
        }
        this.game.bus.emit('toast', {
          big: 'THEY REMEMBER YOU',
          small: `${district} witness calls ${bonus.toFixed(0)}s faster`,
        });
      } else {
        this.lastGrudgeBonus = 0;
      }
    }
  }
}
