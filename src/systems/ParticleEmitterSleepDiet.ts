/**
 * S2217 — consolidated away: ParticleEmitterSleepDiet was the 300/220 m
 * sleep (plus 30 s idle) pass, but ParticleConsolidated now owns that
 * single decision (one shared far distance from the nearer of camera /
 * player: full within 300 m, halved beyond 350 m, half rate beyond
 * 600 m, suspended beyond 1000 m, never within 60 m of the camera,
 * player or ride `game.player.vehicle ?? game.flying`; a non-emitting
 * pool already runs untouched, which folds in idle-sleep).
 * This file keeps only its name and debug() for legacy callers; it
 * wraps nothing, builds no fountain and sleeps nothing itself. Game.ts
 * registers only ParticleConsolidated (re-proven S2217: no
 * ParticleEmitterSleepDiet registration exists), so there was no
 * duplicate registration to remove. Do not re-add one.
 */
import type { Game, System } from '../core/Game';

export class ParticleEmitterSleepDiet implements System {
  constructor(private game: Game) {}

  private consolidated(): any {
    return this.game.feature<any>('ParticleConsolidated') ?? (this.game as any).particleConsolidated ?? null;
  }

  update(_dt: number): void {
    // No work: ParticleConsolidated makes the only decision.
  }

  dispose(): void {
    // Owns nothing.
  }

  debug() {
    const c = this.consolidated();
    const d = (() => { try { return c?.debug?.(); } catch { return null; } })();
    if (!d) {
      return { active: false, visible: false, sleeping: 0, awake: 0, emitters: 0, demoSleeping: false, demoDist: 0, demoBursts: 0, entries: [] as any[] };
    }
    const entries = Array.isArray(d.entries) ? d.entries : [];
    // Sleeping = the one gate actually holds the update (over budget or
    // suspended past 1000 m), not merely halved renderables.
    const sleeping = entries.filter((e: any) => !e.allowed || e.rate === 'off').length;
    return {
      active: !!d.active,
      visible: !!d.visible,
      sleeping,
      awake: entries.length - sleeping,
      emitters: d.pools ?? 0,
      demoSleeping: false,
      demoDist: 0,
      demoBursts: 0,
      entries: entries.map((e: any) => ({
        name: e.name, want: e.want, dist: e.vdist ?? e.dist,
        sleeping: !e.allowed || e.rate === 'off',
        reason: !e.allowed ? 'budget' : e.rate === 'off' ? 'distance' : '',
        protected: typeof e.near === 'boolean' ? e.near : typeof e.dist === 'number' && e.dist <= 60,
        skips: e.paused ?? 0, housekeeps: 0, wakes: 0, wrapped: !!e.wrapped,
      })),
    };
  }
}
