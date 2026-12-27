import type { Game } from '../core/Game';
import { RuralNav, type RRoad } from '../ai/RuralNav';

/** a street lamp within r metres (city.lamps = every working lamp head, town and country) */
export function lampNear(game: Game, x: number, z: number, r = 36): boolean {
  const L = game.city.lamps;
  for (let i = 0; i < L.length; i++) { const dx = L[i].x - x, dz = L[i].z - z; if (dx < r && dx > -r && dz < r && dz > -r && dx * dx + dz * dz < r * r) return true; }
  return false;
}

/** out of town, on a road that has its own street lighting (ring highway, bridge, island loop) */
export function litRoad(game: Game, x: number, z: number): boolean { return RuralNav.offGrid(x, z) && lampNear(game, x, z); }

/** share of the next `len` metres of a road that is lit */
export function litAhead(game: Game, r: RRoad, i: number, dir: 1 | -1, len = 600): number {
  let n = 0, lit = 0;
  for (let j = i; j >= 0 && j < r.n && Math.abs(r.cum[j] - r.cum[i]) < len; j += dir * 8) { n++; if (lampNear(game, r.x[j], r.z[j])) lit++; }
  return n > 6 ? lit / n : 0;
}
