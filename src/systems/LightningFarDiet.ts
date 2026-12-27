/**
 * S2124 — consolidated away: LightningFarDiet froze far strikes on its
 * own 350/300 m clocks (40 m player guard), but ParticleConsolidated now
 * owns that single decision (one shared far distance: hold beyond 350 m
 * from the camera, release at <=300 m or within 60 m of the camera,
 * player or ride, one 1 Hz scan). A held bolt stays held exactly - no
 * housekeeping tick advances its strobe age, sparks or thunder drain.
 * This file keeps only its name and debug() for callers; it wraps
 * nothing, builds no mast and throttles nothing itself. Game.ts registers
 * only ParticleConsolidated (proven: no LightningFarDiet registration
 * exists), so there was no duplicate registration to remove. Do not
 * re-add one.
 */
import type { Game, System } from '../core/Game';

export class LightningFarDiet implements System {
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
    const d = (() => { try { return this.consolidated()?.debug?.(); } catch { return null; } })();
    const e = Array.isArray(d?.entries) ? d.entries.find((x: any) => x.name === 'lightning') : null;
    if (!d || !e) {
      return { active: false, visible: false, frozen: false, freezeCount: 0, resumeCount: 0, gatedFrames: 0, live: false, dist: -1, scans: 0 };
    }
    return {
      active: !!e.want || !!e.frozen,
      visible: true,
      frozen: !!e.frozen,
      freezeCount: e.freezeCount ?? 0,
      resumeCount: e.resumeCount ?? 0,
      gatedFrames: e.gatedFrames ?? 0,
      live: !!e.want,
      dist: typeof e.dist === 'number' ? +e.dist.toFixed(1) : -1,
      want: !!e.want,
      allowed: !!e.allowed,
      rate: e.rate ?? 'full',
      paused: e.paused ?? 0,
      runs: e.runs ?? 0,
      scans: 0,
    };
  }
}
