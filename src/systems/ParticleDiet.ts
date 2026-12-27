/**
 * S2217 — consolidated away: ParticleDiet was the 350/300 m idle, 600/1000 m
 * half/off, budget-6 pass, but ParticleConsolidated now owns that single
 * decision (one shared far distance from the nearer of camera / player:
 * full within 300 m, halved beyond 350 m, half rate beyond 600 m,
 * suspended beyond 1000 m, never within 60 m of the camera, player or
 * ride `game.player.vehicle ?? game.flying`).
 * This file keeps only its name, register() and debug() for legacy
 * callers; it wraps nothing and throttles nothing itself. Game.ts
 * registers only ParticleConsolidated (re-proven S2217: no ParticleDiet
 * registration exists), so there was no duplicate registration to remove.
 * Do not re-add one.
 */
import type { Game, System } from '../core/Game';

export class ParticleDiet implements System {
  constructor(private game: Game) {}

  private consolidated(): any {
    return this.game.feature<any>('ParticleConsolidated') ?? (this.game as any).particleConsolidated ?? null;
  }

  /** Legacy entry point: forward pool registrations to the one pass. */
  register(cfg: { name: string; [k: string]: any }): any {
    return this.consolidated()?.register?.(cfg) ?? null;
  }

  update(_dt: number): void {
    // No work: ParticleConsolidated makes the only decision.
  }

  dispose(): void {
    // Owns nothing; never delete game.particleDiet (Consolidated aliases it).
  }

  debug() {
    const c = this.consolidated();
    const d = (() => { try { return c?.debug?.(); } catch { return null; } })();
    if (!d) {
      return { active: false, visible: false, pools: 0, emitting: 0, paused: 0, throttled: 0, idle: 0, budget: 6, pending: 0, entries: [] as any[] };
    }
    const entries = Array.isArray(d.entries) ? d.entries : [];
    return {
      active: !!d.active,
      visible: !!d.visible,
      pools: d.pools ?? 0,
      emitting: d.emitting ?? 0,
      paused: d.paused ?? 0,
      throttled: entries.filter((e: any) => e.rate === 'half').length,
      idle: entries.filter((e: any) => e.far).length,
      budget: d.budget ?? 6,
      pending: d.pending ?? 0,
      entries: entries.map((e: any) => ({
        name: e.name, want: e.want, allowed: e.allowed, rate: e.rate,
        dist: e.vdist ?? e.dist, camDist: e.vdist ?? e.dist, protected: typeof e.near === 'boolean' ? e.near : typeof e.dist === 'number' && e.dist <= 60, idle: !!e.far,
        paused: e.paused, throttled: e.throttled, runs: e.runs, wrapped: !!e.wrapped,
      })),
    };
  }
}
