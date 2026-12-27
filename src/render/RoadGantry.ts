import { PITCH, ROAD, HALF } from '../world/Layout';

/**
 * Where a start / finish arch may stand (used by PropKit.add for 'gantry' and 'gantrywide'; docs/COOKBOOK.md R23).
 * The narrow arch has its posts 5 m either side of its centre, a city road is 9 m either side: on a road both posts stood in the lanes.
 * So: centre near a road centre line + a post in a lane = the wide arch, centred on that road and turned across it, posts on the pavements;
 * at a crossing it moves ARM metres into the arm it was nearest to. World coordinates; pure function. ?roadgantry=0 = off.
 */
export const roadGantry = { on: typeof location === 'undefined' || !/[?&]roadgantry=0/.test(location.search), moved: 0, seen: 0 };
export const POST = { gantry: 5, gantrywide: 10.6 } as const;
const NEAR = 6, ARM = 20, CLEAR = 13;
const EDGE = HALF * PITCH, LANES = ROAD / 2;

const line = (v: number) => Math.max(-HALF, Math.min(HALF, Math.round(v / PITCH))) * PITCH;
/** is this point in the lanes of a city road? */
export function inLane(x: number, z: number): boolean {
  if (Math.abs(x) > EDGE + LANES || Math.abs(z) > EDGE + LANES) return false;
  return Math.abs(x - line(x)) < LANES || Math.abs(z - line(z)) < LANES;
}

/** null = leave it as it is; otherwise the place (world) and yaw of a 'gantrywide' */
export function placeOnRoad(kind: 'gantry' | 'gantrywide', x: number, z: number, yaw: number, scale = 1): { x: number; z: number; yaw: number } | null {
  const hw = POST[kind] * scale, c = Math.cos(yaw) * hw, s = Math.sin(yaw) * hw;
  if (Math.abs(x) > EDGE + NEAR || Math.abs(z) > EDGE + NEAR || (!inLane(x + c, z - s) && !inLane(x - c, z + s))) return null;
  const lx = line(x), lz = line(z), ox = x - lx, oz = z - lz, onNS = Math.abs(ox) <= NEAR, onEW = Math.abs(oz) <= NEAR;
  if (!onNS && !onEW) return null;
  // both = a crossing: the arm it leans to; dead centre: the road it was turned across
  const ns = onNS && onEW ? (Math.abs(Math.abs(ox) - Math.abs(oz)) > 0.5 ? Math.abs(oz) > Math.abs(ox) : Math.abs(Math.cos(yaw)) > 0.7) : onNS;
  const base = ns ? lz : lx, off = ns ? oz : ox;
  let along = off;
  if (Math.abs(off) < CLEAR) { along = off < 0 ? -ARM : ARM; if (Math.abs(base + along) > EDGE) along = -along; } // no arm beyond the last road
  return ns ? { x: lx, z: lz + along, yaw: 0 } : { x: lx + along, z: lz, yaw: Math.PI / 2 };
}
