/**
 * S1911 - CableCarFarDiet is now a thin shell. Gondola freezes are proven
 * duplicates of AirAndCraneConsolidated (same 350/300 m, 60 m guard, never
 * the ridden car), so RailAirConsolidated reports cable-car status read-only
 * instead of re-freezing them. This file only keeps debug(), delegating to it.
 */
import type { Game } from '../core/Game';

export class CableCarFarDiet {
  constructor(private game: Game) {
    (game as any).cableCarFarDiet = this;
  }

  debug() {
    const s: any = (this.game as any).railAirConsolidated;
    if (!s) return { active: false, visible: false, cars: 0, frozen: -1, nearestDist: -1, freezeM: 350, resumeM: 300, playerGuardM: 60, riding: false, delegated: true, owner: 'AirAndCraneConsolidated' };
    return s.debugKind('cable');
  }

  dispose(): void {
    delete (this.game as any).cableCarFarDiet;
  }
}
