import type { Game } from '../core/Game';

/**
 * Below deck on the Casino Boat: where everything is (RoomCasinoBoat.ts builds it, act 2 / act 3 and the Casino Boat
 * heist play in it). The set lies under the sea bed below the berth, so the small map shows the player at the boat.
 * Local (u, v) = world minus (CX, CZ). Hall u -14..10, corridor 10..12.6, safe room and crew lounge 12.6..20; v -8..8.
 */
export const CX = 320, CZ = 640, FY = -12, H = 3.4;
export const U0 = -14, U1 = 20, V = 8;
export type Spot3 = { x: number; z: number; y: number };
const at = (u: number, v: number): Spot3 => ({ x: CX + u, z: CZ + v, y: FY });

/** the two doors on the pier (carnival deck, top y 2) and where their stairs end below */
export const PIER_Y = 2;
/** ladders out of the water on the east edge of the deck (x 292), beside the two doors */
export const LADDERS = [{ x: 292, z: 638 }, { x: 292, z: 672 }];
// (clear of the air show stand at 629, the stage at 680..687 and the reach of the charter boats: one prompt at each door)
export const DOORS = {
  fore: { x: 290.5, z: 634, foot: at(-11.3, 5), label: 'Casino Boat - go below deck' },
  aft: { x: 290.5, z: 676, foot: at(11.3, 5.2), label: 'Casino Boat - crew stairs down' },
};
export type DoorId = keyof typeof DOORS;

export const BOARD_IN = at(-7.5, 3.6);
export const DANCE = at(-2, 0);
export const STACKS = [at(-4.4, -2.4), at(0.4, -2.4), at(-4.4, 2.4), at(0.4, 2.4)];
export const LEDGER = at(1, 6.2);
export const GUARD_POST = at(8.6, -5);
export const GUARD_WAVE = [at(7.6, -4.6), at(7.6, 5)];
export const SAFE_ROOM = at(16.5, -3.9);
export const MANIFESTS = [at(18.8, 2.2), at(18.8, 6.2), at(15, 4.4)];

/** a point of the set (not the water or the pier above it) */
export function isBelow(p: { x: number; y: number; z: number }): boolean {
  return p.y < FY + H - 0.1 /* on its roof is not in it */ && p.y > FY - 3 && p.x > CX + U0 - 1 && p.x < CX + U1 + 1 && Math.abs(p.z - CZ) < V + 1;
}

export interface CasinoBelow { enter(door?: DoorId): void; leave(door?: DoorId): void; setVault(open: boolean): void; takeStack(i: number): void; inside: boolean; open(): boolean }
export const casinoBelow = (g: Game) => (g as any).casinoBelow as CasinoBelow | undefined;
