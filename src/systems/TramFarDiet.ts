/**
 * S1911 - TramFarDiet is now a thin shell: the single 350/300 m freeze
 * decision, 60 m camera/player/ride guard and the snapshot hold live in
 * RailAirConsolidated (registered in Game.ts in this file's old slot).
 * This file only keeps debug() in the old shape, delegating to it.
 */
import type { Game } from '../core/Game';

export class TramFarDiet {
  constructor(private game: Game) {
    (game as any).tramFarDiet = this;
  }

  debug() {
    const s: any = (this.game as any).railAirConsolidated;
    if (!s) return { active: false, visible: false, trams: 0, frozen: 0, nearestDist: -1, freezeM: 350, resumeM: 300, playerGuardM: 60, riding: false, froze: 0, resumed: 0, scans: 0, positions: [], frozenIdx: [] };
    return s.debugKind('tram');
  }

  dispose(): void {
    delete (this.game as any).tramFarDiet;
  }
}
