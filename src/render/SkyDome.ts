/**
 * Retired sky dome (S371). It drew HDRI photos over the real sky: sampled upside down (fields hung overhead), up to two game
 * hours behind the clock, and in colours that never met the haze. The ONE sky is Gfx.sky + Atmosphere.ts (see AGENTS.md).
 * The class stays registered so older code reading game.skyDome keeps working; it creates and downloads nothing.
 */
import type { Game, System } from '../core/Game';

export class SkyDome implements System {
  constructor(private game: Game) { (game as any).skyDome = this; }
  update(): void { /* the sky is updated by Gfx.applyTime() */ }
  debug() {
    const g = this.game.gfx;
    return { active: g.sky.visible, visible: g.sky.visible, key: g.wx.overcast > 0.55 ? 'storm' : g.dark > 0.5 ? 'night' : g.twilight > 0.3 || g.elev < 0.2 ? 'sunset' : 'noon', tod: +g.timeOfDay.toFixed(2), draws: 1 };
  }
}
