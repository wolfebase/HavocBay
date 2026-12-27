import type { Game } from '../core/Game';
import type { Act, Scene } from './Rundown';

/**
 * The light of an act moves on while its scenes are on air (off: ?arc=0). `Act.arc` = the hour the act ends at, reached in small steps over all its
 * scenes; `Scene.tods` = from this hour to that one within the scene, for the one flight in which the evening falls or the sun comes up;
 * `Scene.clears` = the weather that comes up during it. Behind a cut and in tests the light stands still, so nothing ever jumps in view.
 */
const ON = (() => { try { return new URLSearchParams(location.search).get('arc') !== '0'; } catch { return true; } })();

export class LightArc {
  private from = 0; private to = 0; private dur = 0; private t = 0; private wx: Scene['clears'];
  constructor(private game: Game) {}

  /** behind the still: the hour this scene starts at. scene = null: a test between two scenes */
  begin(act: Act, next: number, sc: Scene | null): number {
    this.t = this.dur = 0; this.wx = undefined;
    if (!ON) return act.tod;
    if (sc?.tods) { [this.from, this.to] = sc.tods; this.dur = (sc.dur ?? 12) - 1; this.wx = sc.clears; return this.from; }
    if (act.arc === undefined) return act.tod;
    const n = act.scenes.length, h = (i: number) => act.tod + (act.arc! - act.tod) * Math.min(1, Math.max(0, i) / n);
    this.from = h(sc ? next - 1 : next); this.to = h(next); this.dur = sc ? sc.dur ?? 8 : 0;
    return this.from;
  }
  /** this scene has its own fixed light */
  hold() { this.dur = 0; this.wx = undefined; }
  /** while the scene is on air */
  step(dt: number) {
    if (!this.dur) return;
    this.t += dt; const g = this.game as any;
    if (this.wx && this.t > 1.5) { const w = g.weather; if (w) { w.setWeather(this.wx, false); w.transDur = Math.max(6, this.dur - 6); } this.wx = undefined; }
    g.gfx.timeOfDay = this.from + (this.to - this.from) * Math.min(1, this.t / this.dur);
  }
}
