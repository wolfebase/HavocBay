import type { Game, System } from '../core/Game';
import { props } from '../render/PropKit';

/** Far PropKit props show a version with a fifth of the triangles; a few are checked per frame (whole list about every second). */
export class PropLod implements System {
  constructor(private game: Game) {}
  update() { props.lodTick(this.game.gfx.camera.position, 90); }
  debug() { return props.lodDebug(); }
}
