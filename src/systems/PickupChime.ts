import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { AUDIO } from '../audio/AudioEngine';

const CHIME = AUDIO + 'kenney-digital-audio/powerUp4.ogg';
const STREAK_WINDOW_S = 5;
const MAX_STREAK_STEP = 8;

// Base playback rate per pickup kind, before streak steps multiply on top — cash
// sits low, the golden 2X combo sits high, so the kind reads by ear alone.
const BASE_RATE: Record<string, number> = {
  cash: 0.8,
  armor: 0.9,
  health: 1.0,
  wrench: 1.08,
  ammo: 1.16,
  nitro: 1.22,
  combo: 1.3,
};

// L321: extra loudness for gold kinds only, added on top of the streak step —
// the pitch ladder (BASE_RATE x streak) is untouched, so rarity reads by level
// as well as by pitch. A rare drop of any kind counts, not just rare ammo.
const GOLD_VOLUME_BOOST = 0.12;

/** Pickup collect chime: every `pickup` bus event plays a short power-up chime whose
 *  pitch rises with the streak — consecutive pickups within 5 s step up, a gap resets
 *  the streak to 1. Each kind starts from its own base rate (cash low, combo high).
 *  Kind-specific sounds in AudioExtras still play underneath.
 *  L686: a `magnet-<kind>` lock-on ping (L314) plays the same chime softly at that
 *  kind's base rate (no streak step), so the pull reads by ear before collection. */
export class PickupChime implements System {
  private streak = 0;
  private lastAt = -Infinity;
  private readonly _pos = new THREE.Vector3();

  constructor(private game: Game) {
    const eng = (game as any).audio?.eng;
    eng?.onUnlock?.(() => eng.preload?.([CHIME]));
    game.bus.on('ping', (e) => {
      if (e.kind === 'rare-ammo') {
        // L706: the 75 m first warning is quietest, 50 m mid, 25 m loudest —
        // and pitch rises with the band, so the approach reads by level and tone.
        const band = e.threshold >= 75 ? { volume: 0.14, rate: 1.0 } : e.threshold >= 50 ? { volume: 0.24, rate: 1.12 } : { volume: 0.38, rate: 1.25 };
        (game as any).audio?.play?.(CHIME, { position: e.position, volume: band.volume, rate: band.rate });
        return;
      }
      if (!e.kind.startsWith('magnet-')) return;
      const kind = e.kind.slice('magnet-'.length);
      const base = BASE_RATE[kind];
      if (base === undefined) return;
      (game as any).audio?.play?.(CHIME, { position: e.position, volume: kind === 'combo' ? 0.3 : 0.22, rate: base });
    });
    game.bus.on('pickup', (e) => {
      const now = game.time;
      this.streak = now - this.lastAt <= STREAK_WINDOW_S && !(game as any).missions?.run ? this.streak + 1 : 1; // loot of a job is no streak: its text covered the step
      this.lastAt = now;
      (game as any).pickupStreak = this.streak;
      const step = Math.min(MAX_STREAK_STEP, this.streak - 1);
      const pos: THREE.Vector3 | undefined = e.position;
      if (this.streak >= 3 && pos) {
        // L318: 5+ is a reward tier — floater grows slightly with the streak and
        // a small gold sparks burst marks the pickup, not just a bigger number.
        const tier = this.streak >= 5;
        const jackpot = this.streak >= 10; // L699: 10-chain is a distinct jackpot tier
        (game as any).floaters?.spawn?.(`PICKUP STREAK x${this.streak}!`, pos, '#ffd700', jackpot ? Math.min(1.8, 1.6 + (this.streak - 10) * 0.05) : tier ? Math.min(1.6, 1.35 + (this.streak - 5) * 0.05) : 1.15);
        if (tier) (game as any).fx?.emit?.('sparks', pos, jackpot ? { count: Math.min(48, 2 * (12 + this.streak)), intensity: 1.8, color: 0xffd700 } : { count: Math.min(24, 12 + this.streak), intensity: 0.9, color: 0xffd700 });
      }
      const rate = (BASE_RATE[e.kind] ?? 1) * (1 + step * 0.09);
      const gold = e.kind === 'combo' || !!e.rare;
      const volume = Math.min(0.6, 0.35 + Math.min(0.1, step * 0.012) + (gold ? GOLD_VOLUME_BOOST : 0));
      (game as any).audio?.play?.(CHIME, { position: pos, volume, rate });
      if (e.kind === 'nitro') {
        // L320: rising two-note tail above the 1.22 base chime, so a tank refill
        // reads at distance even when streak pitch masks the base rate.
        (game as any).audio?.play?.(CHIME, { position: pos, volume: volume * 0.75, rate: rate * 1.25, delay: 0.07 });
        (game as any).audio?.play?.(CHIME, { position: pos, volume: volume * 0.6, rate: rate * 1.5, delay: 0.14 });
      } else if (e.rare) {
        // L319: rare (gold) drops shimmer — a quiet second chime a fifth (x1.5) above
        // the kind base rate, just after the main chime, so rarity reads before the refill.
        // L701: shimmer share rises 0.5 -> 0.65 with the streak step (pitch unchanged).
        const shimmerShare = 0.5 + (step / MAX_STREAK_STEP) * 0.15;
        (game as any).audio?.play?.(CHIME, { position: pos, volume: volume * shimmerShare, rate: rate * 1.5, delay: 0.07 });
      } else if (e.kind === 'combo' && e.refreshed && (e.chain ?? 2) > 1) {
        // L702: a refreshed 2X (chain > 1) shimmers a quiet fifth above, like rare
        // drops, so the refresh reads by ear before the floater. Fresh 2X stays plain.
        (game as any).audio?.play?.(CHIME, { position: pos, volume: volume * 0.45, rate: rate * 1.5, delay: 0.07 });
      }
    });
  }

  update() {
    if (this.streak > 0 && this.game.time - this.lastAt > STREAK_WINDOW_S) {
      // L700: a 3+ chain breaking earns a dim floater at the player, so the
      // lapse is acknowledged instead of the streak silently vanishing.
      const ended = this.streak;
      this.streak = 0;
      (this.game as any).pickupStreak = 0;
      if (ended >= 3 && !(this.game as any).missions?.run) {
        this._pos.copy(this.game.player.position);
        this._pos.y += 2.2;
        (this.game as any).floaters?.spawn?.(`STREAK ENDED x${ended}`, this._pos, '#9a9a9a', 0.85);
      }
    }
  }
}
