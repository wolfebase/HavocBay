/**
 * The Start: where every new game, every online player's first visit and the stream's opening shot begin.
 * One place for all of it: Game.ts, SharedSpawn.ts, FirstSteps.ts and the first job (missions/content/places.ts) read this.
 *
 * Palm Flats, north sidewalk of the road z = -328, looking west down the street. Chosen by measuring what stands within
 * 20 m of every sidewalk of the grid (Dec 2026): the old corner (11.5, 22) had parts of 77 features around it, this one none.
 * KEEP IT EMPTY: no feature, stall, ring or sign within 25 m of START, and nothing on this sidewalk or road between
 * x = 90 and x = 160.
 * What a new player sees from here is dressed by world/StartView.ts (sign and promenade across the street, x 98..146, z -314..-309): keep that clear too.
 * Tests may try another place with ?start=x,z,fx,fz (f = the way the player looks, along the road).
 */
const Q = (() => { try { const a = (new URLSearchParams(location.search).get('start') ?? '').split(',').map(Number); return a.length === 4 && a.every(Number.isFinite) ? a : null; } catch { return null; } })();

export const START = {
  x: Q ? Q[0] : 141.9, z: Q ? Q[1] : -339.5,
  /** unit vector: the way the player and the camera look */
  fx: Q ? Q[2] : -1, fz: Q ? Q[3] : 0,
} as const;

/** camera yaw behind a player who looks along (fx, fz) */
export const START_YAW = Math.atan2(-START.fx, -START.fz);

/** A point `ahead` metres down the street and `side` metres to the player's left (negative: right). */
export const fromStart = (ahead: number, side = 0) => ({ x: START.x + START.fx * ahead + START.fz * side, z: START.z + START.fz * ahead - START.fx * side });
