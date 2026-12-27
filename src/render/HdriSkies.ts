/**
 * Retired HDRI environments (S30). They re-lit the city from photos that lagged up to two minutes behind the clock and baked
 * the reflections twice. Gfx.applyTime() bakes scene.environment from the same sky you see, at the same hour (AGENTS.md: one
 * sky owner). Kept registered for older readers of game.hdriSkies; it creates and downloads nothing.
 */
import type { Game, System } from '../core/Game';

export class HdriSkies implements System {
  constructor(private game: Game) { (game as any).hdriSkies = this; }
  update(): void { /* Gfx owns the environment */ }
  debug() {
    const s = this.game.gfx.scene;
    return { active: !!s.environment, visible: !!s.environment, envIntensity: +s.environmentIntensity.toFixed(2), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
}
