/**
 * S2181 - CarnivalRidesFarDiet is a thin debug shell. The ferris
 * wheel sleeps under PoseFreezeConsolidated: one shared 350 m out /
 * 300 m back rule (50 m hysteresis, up from the old 300/250), a 60 m
 * camera / player / ride guard, one 1 Hz scan, the wheel matrix baked
 * and the gondola instance matrices snapshotted and held. This file
 * only keeps debug(), delegated to PoseFreezeConsolidated. Its
 * Game.ts registration was removed: the consolidated pass owns the
 * wheel now.
 */
import type { Game } from '../core/Game';
import { POSE_FREEZE_M, POSE_GUARD_M, POSE_RESUME_M } from './PoseFreezeConsolidated';

export class CarnivalRidesFarDiet {
  static anchor = { x: 300, z: 660, r: 600 };
  constructor(private game: Game) {
    (game as any).carnivalRidesFarDiet = this;
  }

  debug() {
    const s: any = (this.game as any).poseFreezeConsolidated;
    if (!s?.debugKind) return { active: false, visible: false, rides: 0, frozen: 0, riding: false, freezeR: POSE_FREEZE_M, restoreR: POSE_RESUME_M, playerGuardR: POSE_GUARD_M, delegated: true, owner: 'PoseFreezeConsolidated' };
    return s.debugKind('carnival');
  }

  dispose(): void {
    delete (this.game as any).carnivalRidesFarDiet;
  }
}
