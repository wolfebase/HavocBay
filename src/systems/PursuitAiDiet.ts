import type { Game, System } from '../core/Game';

/**
 * S1945: pursuit AI freeze now lives in EmergencyPursuitConsolidated
 * (one shared 350 m out / 300 m back / 60 m guard 1 Hz scan, which
 * also holds the pursuit car's last goal and other emergency cars).
 * This file is a debug() facade only - it runs no scan and touches
 * no vehicle.
 */
export class PursuitAiDiet implements System {
  constructor(private game: Game) { (game as any).pursuitAiDiet = this; }
  update(): void { /* no scan: EmergencyPursuitConsolidated does it */ }
  debug() {
    try {
      const c = (this.game as any).emergencyPursuitConsolidated?.debug?.() as Record<string, unknown> | undefined;
      if (c) return c;
    } catch { /* fall through to the idle shape */ }
    return { active: false, visible: false, frozen: 0, emergencyFrozen: 0, units: 0, level: 0, lastCamDist: Infinity, lastPlayerDist: Infinity, freezeCount: 0, resumeCount: 0, emergencyFreezes: 0, emergencyResumes: 0, scans: 0, freezeR: 350, restoreR: 300, guardR: 60, frozenUnits: null };
  }
  dispose(): void { delete (this.game as any).pursuitAiDiet; }
}
