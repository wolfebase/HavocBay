/**
 * Interact migration helper (S445 / [F3] batch 1).
 *
 * The ten busy prompts migrated in this batch keep their existing logic and
 * prices; only the "near + pressed" trigger moves onto the Interact arbiter.
 * `offerOrLegacy` is the drop-in replacement for a KeyE trigger: when
 * `game.interact` exists it registers an offer (the arbiter shows one pill
 * and fires `act` on E / hold-E) and returns false; when the arbiter failed
 * to start it falls back to the old `pressed('KeyE')` check so the action
 * still fires. `offerCompat` is the same registration without a legacy E
 * trigger, for systems whose original key was B / Y / U / X: their key is
 * untouched and E simply becomes an arbiter alias for the same action.
 */
import type { Game, System } from '../core/Game';
import type { InteractOffer } from './Interact';

/** Files migrated in batch 1; the compat system seeds these so debug()
 *  reports the batch size even before any player walks near a prompt. */
const MIGRATED_FILES = [
  'properties', 'garage', 'dealership', 'shops', 'vendors',
  'gunshop', 'wardrobe', 'missions', 'gang-territories', 'bounties',
] as const;

const migratedIds = new Set<string>(MIGRATED_FILES);
const legacyFallbackIds = new Set<string>();

export function hasInteract(game: Game): boolean {
  const it = (game as any).interact;
  return !!it && typeof it.offer === 'function';
}

export function offerOrLegacy(game: Game, opts: InteractOffer): boolean {
  if (hasInteract(game)) {
    migratedIds.add(opts.id);
    (game as any).interact.offer(opts);
    return false;
  }
  legacyFallbackIds.add(opts.id);
  return !!game.input?.pressed('KeyE');
}

export function offerCompat(game: Game, opts: InteractOffer): void {
  if (hasInteract(game)) {
    migratedIds.add(opts.id);
    (game as any).interact.offer(opts);
  }
}

export class InteractCompat implements System {
  constructor(private game: Game) {
    (game as any).interactCompat = this;
  }

  update(): void {
    // Registration happens through offerOrLegacy / offerCompat; there is
    // nothing per-frame to do here and no DOM or draw calls to own.
  }

  debug() {
    return {
      active: true,
      visible: false,
      migrated: migratedIds.size,
      legacyFallbacks: legacyFallbackIds.size,
    };
  }
}
