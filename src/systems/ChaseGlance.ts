import type { Game, System } from '../core/Game';
import { CharacterModel } from '../entities/CharacterModel';
import { STREET } from '../entities/CharacterWear';

/** Heads turn when a chase comes past: names the nearest siren (or the player on the run) as the point everybody close by looks at. The turning itself is in CharacterModel. */
const EVERY = 0.2, RANGE = 34, HOLD_MS = 900;
export class ChaseGlance implements System {
  private t = 0;
  private seen = 0;
  constructor(private game: Game) { (game as any).chaseGlance = this; }
  update(dt: number) {
    if (!STREET || (this.t += dt) < EVERY) return;
    this.t = 0;
    const g = this.game, pp = g.player.position, F = CharacterModel.focus;
    let best = 70 * 70, x = 0, z = 0;
    for (const v of g.vehicles) {
      if (!v.siren || v.destroyed || Math.abs(v.speed) < 5) continue;
      const dx = v.position.x - pp.x, dz = v.position.z - pp.z, d = dx * dx + dz * dz;
      if (d < best) { best = d; x = v.position.x; z = v.position.z; }
    }
    const pv = g.player.vehicle, wanted = ((g as unknown as { wanted?: { level: number } }).wanted?.level ?? 0) > 0;
    if (pv && wanted && Math.abs(pv.speed) > 8) { best = 0; x = pp.x; z = pp.z; }
    if (best >= 70 * 70) return;
    F.x = x; F.z = z; F.r = RANGE; F.until = performance.now() + HOLD_MS; this.seen++;
  }
  debug() { return { active: STREET, visible: 0, looking: CharacterModel.focus.until > performance.now(), ticks: this.seen }; }
}
