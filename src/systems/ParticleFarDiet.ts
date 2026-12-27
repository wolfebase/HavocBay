/**
 * S2217 — consolidated away: ParticleFarDiet was the 250/190 m cap-to-one-
 * puff pass, but ParticleConsolidated now owns that single decision (one
 * shared far distance from the nearer of camera / player: full within
 * 300 m, halved beyond 350 m, half rate beyond 600 m, suspended beyond
 * 1000 m, never within 60 m of the camera, player or ride
 * `game.player.vehicle ?? game.flying`).
 * This file keeps only its name, register() and debug() for legacy
 * callers; it wraps nothing, builds no rig and throttles nothing itself.
 * Game.ts registers only ParticleConsolidated (re-proven S2217: no
 * ParticleFarDiet registration exists), so there was no duplicate
 * registration to remove. Do not re-add one.
 */
import type { Game, System } from '../core/Game';

export class ParticleFarDiet implements System {
  constructor(private game: Game) {}

  private consolidated(): any {
    return this.game.feature<any>('ParticleConsolidated') ?? (this.game as any).particleConsolidated ?? null;
  }

  /** Legacy entry point: forward to the one pass. */
  register(name: string, x: number, z: number): boolean {
    return this.consolidated()?.register?.({ name, x, z }) != null;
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
      return { active: false, visible: false, capped: 0, full: 0, demoCapped: false, demoDist: 0, demoBursts: 0, emitters: 0, entries: [] as any[] };
    }
    const entries = Array.isArray(d.entries) ? d.entries : [];
    const capped = entries.filter((e: any) => e.far).length;
    return {
      active: !!d.active,
      visible: !!d.visible,
      capped,
      full: Math.max(0, entries.length - capped),
      demoCapped: false,
      demoDist: 0,
      demoBursts: 0,
      emitters: d.pools ?? 0,
      entries: entries.map((e: any) => ({
        name: e.name, want: e.want, dist: e.vdist ?? e.dist,
        capped: !!e.far, protected: typeof e.near === 'boolean' ? e.near : typeof e.dist === 'number' && e.dist <= 60,
        puffs: 0, skips: e.paused ?? 0, wrapped: !!e.wrapped,
      })),
    };
  }
}
