/**
 * Audio Diet 2 - retired into AudioDietConsolidated.
 *
 * The old 120 m / 90 m far-audio gate wrapped eng.play on its own clock and
 * fought AudioDiet3 (250 m / 180 m ambient) and AudioBudgetConsolidated
 * over the same emitters. The single far decision now lives in
 * src/systems/AudioDietConsolidated.ts (350 m out / 300 m back, 50 m
 * hysteresis, 60 m camera guard, one 1 Hz scan); AudioBudgetConsolidated
 * owns the nearer duck / silent rules underneath it.
 *
 * This file keeps only its debug() and delegates to the consolidated
 * system. It installs no wrapper and does no scanning of its own.
 */
import type { Game, System } from '../core/Game';

type ConsolidatedDebug = {
  active?: boolean; visible?: boolean; installed?: boolean; audioReady?: boolean;
  cutM?: number; restoreM?: number; guardM?: number; rideM?: number; entries?: number; muted?: number;
  checked?: number; dropped?: number; restored?: number; passed?: number;
  bandPassed?: number; bandKept?: number;
};

export class AudioDiet2 implements System {
  private disposed = false;

  constructor(private game: Game) {
    (game as any).audioDiet2 = this;
  }

  private consolidated(): ConsolidatedDebug | undefined {
    const c: any = (this.game as any).audioDietConsolidated;
    if (!c || this.disposed) return undefined;
    try { return c.debug?.() as ConsolidatedDebug | undefined; } catch { return undefined; }
  }

  update(_dt: number) {
    // Deliberately empty: AudioDietConsolidated.update owns the 1 Hz scan.
  }

  debug() {
    const d = this.consolidated();
    return {
      active: d?.active ?? false,
      visible: d?.visible ?? false,
      installed: d?.installed ?? false,
      audioReady: d?.audioReady ?? false,
      dietPresent: this.game.feature('AudioDiet') !== undefined,
      cutM: d?.cutM ?? 350,
      restoreM: d?.restoreM ?? 300,
      guardM: d?.guardM ?? 60,
      rideM: d?.rideM ?? 15,
      entries: d?.entries ?? 0,
      checked: d?.checked ?? 0,
      muted: d?.muted ?? 0,
      dropped: d?.dropped ?? 0,
      restored: d?.restored ?? 0,
      band: d?.bandPassed ?? 0,
      passed: d?.passed ?? 0,
      delegatedTo: 'AudioDietConsolidated',
    };
  }

  dispose() {
    this.disposed = true;
    delete (this.game as any).audioDiet2;
  }
}
