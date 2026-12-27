/**
 * S2181 - SubmersibleFarDiet is a thin debug shell. Far hulls sleep
 * under PoseFreezeConsolidated: one shared 350 m out / 300 m back rule
 * (50 m hysteresis), a 60 m camera / player / ride guard, one 1 Hz
 * scan, the hull matrix baked and held, the lamps / light / rings
 * snapshotted, and the bubble plume held while frozen. This file only
 * keeps debug(), delegated to PoseFreezeConsolidated. Its Game.ts
 * registration was removed: the consolidated pass owns the hull now.
 */
import type { Game } from '../core/Game';
import { POSE_FREEZE_M, POSE_GUARD_M, POSE_RESUME_M } from './PoseFreezeConsolidated';

export class SubmersibleFarDiet {
  constructor(private game: Game) {
    (game as any).submersibleFarDiet = this;
  }

  debug() {
    const s: any = (this.game as any).poseFreezeConsolidated;
    if (!s?.debugKind) return { active: false, visible: false, hulls: 0, frozen: 0, bubbleT: 0, bubblesVisible: false, freezeR: POSE_FREEZE_M, restoreR: POSE_RESUME_M, playerGuardR: POSE_GUARD_M, delegated: true, owner: 'PoseFreezeConsolidated' };
    return s.debugKind('submersible');
  }

  dispose(): void {
    delete (this.game as any).submersibleFarDiet;
  }
}
