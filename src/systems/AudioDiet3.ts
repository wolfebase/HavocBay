/**
 * Audio Diet 3 - retired into AudioDietConsolidated.
 *
 * The old ambient-only hush (250 m cut / 180 m restore) wrapped eng.play on
 * its own clock and double-muted sources AudioDiet2 and
 * AudioBudgetConsolidated already handled. The single far decision now lives
 * in src/systems/AudioDietConsolidated.ts (350 m out / 300 m back, 50 m
 * hysteresis, 60 m camera guard, one 1 Hz scan); ambient ducking underneath
 * it is AudioBudgetConsolidated's 250 m / 35% / 900 Hz rule.
 *
 * This file keeps only its debug() and hushFactorAt() and delegates to the
 * consolidated system. It installs no wrapper and does no scanning of its
 * own.
 */
import type { Game, System } from '../core/Game';

type ConsolidatedDebug = {
  active?: boolean; visible?: boolean; installed?: boolean; audioReady?: boolean;
  cutM?: number; restoreM?: number; guardM?: number; rideM?: number; entries?: number; muted?: number; mutedNow?: number;
  checked?: number; dropped?: number; restored?: number; passed?: number;
  bandPassed?: number; bandKept?: number;
};

export class AudioDiet3 implements System {
  private disposed = false;

  constructor(private game: Game) {
    (game as any).audioDiet3 = this;
  }

  private consolidated(): any {
    if (this.disposed) return undefined;
    return (this.game as any).audioDietConsolidated as any;
  }

  update(_dt: number) {
    // Deliberately empty: AudioDietConsolidated.update owns the 1 Hz scan.
  }

  /** Hush factor for a source at a position (1 = crisp, 0.35 = band, 0 = dropped). */
  hushFactorAt(x: number, y: number, z: number): number {
    const c = this.consolidated();
    if (typeof c?.factorAt === 'function') return c.factorAt(x, y, z);
    // Fallback only when Consolidated is missing: same 350 / 300 / 60 m
    // 3D thresholds and the same player's-ride guard, never a 2D shortcut.
    const cam = this.game.gfx.camera.position;
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    const rp = ride?.position;
    if (rp && typeof rp.x === 'number' && (x - rp.x) ** 2 + (y - rp.y) ** 2 + (z - rp.z) ** 2 <= 15 * 15) return 1;
    const d = Math.sqrt((x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2);
    if (d <= 60) return 1;
    if (d > 350) return 0;
    if (d <= 300) return 1;
    return 0.35;
  }

  debug() {
    const c = this.consolidated();
    let d: ConsolidatedDebug | undefined;
    try { d = c?.debug?.() as ConsolidatedDebug | undefined; } catch { d = undefined; }
    return {
      active: d?.active ?? false,
      visible: d?.visible ?? false,
      installed: d?.installed ?? false,
      audioReady: d?.audioReady ?? false,
      diet2Present: this.game.feature('AudioDiet2') !== undefined,
      soundDietPresent: this.game.feature('SoundDiet') !== undefined,
      cutM: d?.cutM ?? 350,
      restoreM: d?.restoreM ?? 300,
      guardM: d?.guardM ?? 60,
      rideM: d?.rideM ?? 15,
      hushK: 0.35,
      entries: d?.entries ?? 0,
      hushedNow: d?.mutedNow ?? 0,
      checked: d?.checked ?? 0,
      hushed: d?.muted ?? 0,
      dropped: d?.dropped ?? 0,
      restored: d?.restored ?? 0,
      passed: d?.passed ?? 0,
      bandHushed: d?.bandPassed ?? 0,
      bandKept: d?.bandKept ?? 0,
      delegatedTo: 'AudioDietConsolidated',
    };
  }

  dispose() {
    this.disposed = true;
    delete (this.game as any).audioDiet3;
  }
}
