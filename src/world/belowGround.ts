import type { Game } from '../core/Game';

/**
 * A door, hatch or ladder between the street and a room below it (or back): the player and the camera go through together.
 * With a plain player.teleport() the camera travels the whole way for a moment, through the ground or the sea.
 * Which rooms are dry although they lie under the sea: casinoBelow.isBelow, asked by Swimming.ts.
 */
export function goThrough(game: Game, to: Game['player']['position']): void {
  game.player.teleport(to);
  const g = game as any;
  g.camTarget?.set(to.x, to.y + 1.6, to.z);
  g.camPos?.copy(g.camTarget);
}
