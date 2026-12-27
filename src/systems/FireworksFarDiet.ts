/**
 * S2124 — consolidated away: FireworksFarDiet was a 400/350 m launch()
 * guard on its own 1 Hz clock, but ParticleConsolidated now owns that
 * single decision (one shared far distance: full within 300 m, launch
 * guard engaged beyond 350 m, 50 m hysteresis, never within 60 m of the
 * camera, player or ride). In-flight shells, trails and bursts still
 * finish on Fireworks' own timers; only new launches rest while far.
 * This file keeps only its name, legacy registerShow()/isPaused() and
 * debug() for callers; it wraps nothing and throttles nothing itself.
 * Game.ts registers only ParticleConsolidated (proven: no FireworksFarDiet
 * registration exists), so there was no duplicate registration to remove.
 * Do not re-add one.
 */
import type { Game, System } from '../core/Game';

export class FireworksFarDiet implements System {
  constructor(private game: Game) {}

  private consolidated(): any {
    return this.game.feature<any>('ParticleConsolidated') ?? (this.game as any).particleConsolidated ?? null;
  }

  /** Legacy entry point: forward to the one pass. */
  registerShow(name: string, x: number, z: number): boolean {
    return this.consolidated()?.register?.({ name, x, z, launch: true }) != null;
  }

  /** True while the shared far decision is resting this show's launches. */
  isPaused(name: string): boolean {
    const d = (() => { try { return this.consolidated()?.debug?.(); } catch { return null; } })();
    const e = Array.isArray(d?.entries) ? d.entries.find((x: any) => x.name === name) : null;
    return e !== undefined && e.launchBlocked === true;
  }

  update(_dt: number): void {
    // No work: ParticleConsolidated makes the only decision.
  }

  dispose(): void {
    // Owns nothing.
  }

  debug() {
    const d = (() => { try { return this.consolidated()?.debug?.(); } catch { return null; } })();
    const e = Array.isArray(d?.entries) ? d.entries.find((x: any) => x.name === 'fireworks') : null;
    if (!d || !e) {
      return { active: false, visible: false, shows: 0, live: false, paused: false, dist: -1, blocked: 0, pauseR: 350, resumeR: 300, pending: 0, entries: [] as any[] };
    }
    return {
      active: !!e.want || !!e.launchBlocked,
      visible: true,
      shows: 1,
      live: !!e.want,
      paused: !!e.launchBlocked,
      dist: typeof e.dist === 'number' ? +e.dist.toFixed(1) : -1,
      blocked: e.blocked ?? 0,
      pauseR: 350,
      resumeR: 300,
      pending: d.pending ?? 0,
      entries: [{ name: 'fireworks', x: 320, z: 700, dist: e.dist, paused: !!e.launchBlocked, live: !!e.want, blocked: e.blocked ?? 0, far: !!e.far, near: !!e.near }],
    };
  }
}
