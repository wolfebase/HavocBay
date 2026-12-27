import type { Game, System } from '../core/Game';

/**
 * Consolidated away (S2053): idle-crowd freezing (behaviour timers, mixer
 * pause, dancer pose holds) now runs on CrowdWaveConsolidated's single
 * 350 m out / 300 m back, 60 m guard, 1 Hz clock - not the old 150/110 m
 * one. This file keeps only its debug() and delegates to that one owner;
 * it never touches a ped itself. Registration is kept as a harmless
 * debug-only shell.
 */
export class CrowdIdleDiet2 implements System {
  constructor(public game: Game) {
    (game as any).crowdIdleDiet2 = this;
  }

  update() { /* delegated to CrowdWaveConsolidated */ }

  dispose() {
    delete (this.game as any).crowdIdleDiet2;
  }

  debug() {
    const d = (this.game as any).crowdWaveConsolidated?.debug?.();
    return d ?? { active: false, visible: false, frozen: 0, dancers: 0, waiters: 0, shoppers: 0, near: 0, total: 0, protected: 0, passes: 0 };
  }
}
