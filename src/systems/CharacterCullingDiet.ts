import type { Game, System } from '../core/Game';

/**
 * Consolidated away (S2053): character animation pausing now runs on
 * CrowdWaveConsolidated's single 350 m out / 300 m back, 60 m camera /
 * player guard, 1 Hz clock - peds through its calmed holds, foot cops
 * through its cop pass - not the old 150/120 m, 0.5 s one. This file
 * keeps only its debug() and delegates to that one owner; it never
 * pauses a mixer itself, so nothing can vanish or freeze close up.
 * Registration is kept as a harmless debug-only shell.
 */
export class CharacterCullingDiet implements System {
  constructor(private game: Game) {
    (game as any).characterCullingDiet = this;
  }

  update() { /* delegated to CrowdWaveConsolidated */ }

  dispose() {
    delete (this.game as any).characterCullingDiet;
  }

  debug() {
    const d = (this.game as any).crowdWaveConsolidated?.debug?.();
    return d ?? { active: false, visible: false, paused: 0, near: 0, total: 0, protected: 0, passes: 0 };
  }
}
