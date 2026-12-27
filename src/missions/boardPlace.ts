/** Where the Heist Board and what belongs to it may stand. All places are on foot within reach: a park corner or a pavement. */
const PITCH = 82, WALK = 11.2, ROAD = 9.5, FRONT = 13;

/** open corner of the midtown park: the board's place until the player has a safehouse to respawn at */
export const BOARD_HOME = { x: -141, z: -109 };

const line = (v: number) => Math.round(v / PITCH) * PITCH;

/** 5 m down the pavement from a safehouse marker (all six stand on a street corner), clear of its post and its own prompt */
export function boardAtHouse(x: number, z: number): { x: number; z: number } {
  if (Math.hypot(x - 257.2, z + 152.8) < 5) return { x: x + 5, z }; // Palm Flats: a street act has the other side of the corner
  return { x, z: z + Math.sign(z - line(z) || 1) * 5 };
}

/**
 * A stop dx, dz from the board. In the park as asked; at a safehouse moved to the nearest pavement, never into a road or a house.
 * `far`: a stop that would land in a street goes to the other side of it, so that stops do not fall together.
 */
export function boardStop(b: { x: number; z: number }, dx: number, dz: number, far = true): { x: number; z: number } {
  let x = b.x + dx, z = b.z + dz;
  if (Math.hypot(b.x - BOARD_HOME.x, b.z - BOARD_HOME.z) < 3) return { x, z };
  const lx = line(x), lz = line(z);
  const side = (from: number, l: number) => (Math.sign(from - l) || 1) * (far ? -1 : 1) * WALK;
  if (Math.abs(x - lx) < ROAD) x = lx + side(b.x, lx);
  if (Math.abs(z - lz) < ROAD) z = lz + side(b.z, lz);
  const ax = Math.abs(x - lx), az = Math.abs(z - lz);
  if (ax > FRONT && az > FRONT) { if (ax < az) x = lx + Math.sign(x - lx) * WALK; else z = lz + Math.sign(z - lz) * WALK; }
  return { x, z };
}
