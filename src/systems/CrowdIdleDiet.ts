import type { Game, System } from '../core/Game';

/**
 * Consolidated away (S2053): the single 350 m out / 300 m back, 60 m guard,
 * 1 Hz ped idle clock now lives only in CrowdWaveConsolidated (walk holds
 * and idle-crowd behaviour holds). This file keeps only its debug() and
 * delegates to that one owner - it never touches a ped itself, so a ped
 * cannot freeze under one clock while still being walked by another.
 * Registration is kept as a harmless debug-only shell.
 */
export class CrowdIdleDiet implements System {
  constructor(public game: Game) {
    (game as any).crowdIdleDiet = this;
  }

  update() { /* delegated to CrowdWaveConsolidated */ }

  dispose() {
    delete (this.game as any).crowdIdleDiet;
  }

  debug() {
    const d = (this.game as any).crowdWaveConsolidated?.debug?.();
    return d ?? { active: false, visible: false, idle: 0, frozen: 0, near: 0, total: 0, protected: 0, passes: 0 };
  }
}
