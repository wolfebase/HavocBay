/**
 * The harbour stops of every scheduled boat, in one place: the carnival pier (x 262) and Puerto Fortuna on the
 * island. FerryFleet, FerryHeist, CasinoBoat, Hovercraft, TugFleet, OceanGrandPrix, SkyPost, Heliport and
 * SeaplaneHarbour read them from here; nobody keeps a copy. Boats lie in the water beside a deck, people get on and
 * off at the `*_LAND` spots on that deck. Clearances: tools/qa/boat-routes.mjs (run it after any change).
 */
import { HARBOUR } from './IslandLayout';

type P2 = [number, number];
/** a place to stand: on a deck, clear of rails, benches and lamps */
export interface Landing { x: number; y: number; z: number }

/** Puerto Fortuna: bow of the ferry at the head of the middle jetty (x -590, z 1716..1760, on to the quay and the coast road) */
export const JETTY: P2 = [HARBOUR.x - 4, HARBOUR.z - 9];
export const JETTY_LAND: Landing = { x: HARBOUR.x, y: 1.6, z: HARBOUR.z + 9 };
/** west rail of the carnival deck */
export const PIER_BERTH: P2 = [223, 642];
export const PIER_LAND: Landing = { x: 235.5, y: 2.15, z: 640 };
/** the ferry's course; the last point is the jetty */
export const FERRY_ROUTE: P2[] = [
  PIER_BERTH, [203, 800], [60, 1120], [-260, 1330], [-520, 1440], [JETTY[0], 1636], JETTY, // under the main span of the bridge, not through its south tower
];
export const JETTY_SEG = FERRY_ROUTE.length - 1;

/** 30 m casino boat: roads off the west jetty; east rail of the carnival deck */
export const CASINO_ROUTE: P2[] = [
  [320, 654], [320, 880], [60, 1120], [-260, 1330], [-520, 1440], [-642, 1618], [-642, 1682],
];
export const CASINO_LAND: [Landing, Landing] = [{ x: 289.5, y: 2.15, z: 646 }, { x: HARBOUR.x - 32, y: 1.6, z: HARBOUR.z + 9 }];

/** hovercraft: west rail of the carnival deck; between the middle and the east jetty */
export const HOVER_PIER: P2 = [208, 686], HOVER_JETTY: P2 = [HARBOUR.x + 8, HARBOUR.z - 8];
/** its stop beside the platform of Sunset Pier (x 150), where a pilot shift starts */
export const HOVER_BEACH: P2 = [186, 720], HOVER_BEACH_LAND: Landing = { x: 168.5, y: 2.15, z: 720 };
export const HOVER_LAND: [Landing, Landing] = [{ x: 235.5, y: 2.15, z: 676 }, { x: HARBOUR.x + 32, y: 1.6, z: HARBOUR.z + 9 }];

/** tugs with a barge do not enter the cove: they turn in the roads north of it */
export const TUG_TURN: P2 = [-545, 1622];

/** quayside (y 1.7): start gate of the ocean race, helicopter spot, seaplane hut */
export const QUAY_RACE = { x: HARBOUR.x, z: HARBOUR.z + 55 };
export const QUAY_HELI = { x: HARBOUR.x - 29, z: HARBOUR.z + 64 };
export const QUAY_SEAPLANE = { x: HARBOUR.x + 43, z: HARBOUR.z + 62 };

/**
 * SS Baydream, 130 m: a wide loop through the outer bay, 300-350 m off the beach, seen from the sand, Sunset Pier and
 * the carnival deck. She stops at two anchorages in deep water; a tender takes people to and from the two piers.
 */
export const LINER_ROUTE: { x: number; z: number; dock?: number }[] = [
  { x: 640, z: 950, dock: 0 }, { x: 420, z: 922 }, { x: 120, z: 918 }, { x: -200, z: 920, dock: 1 },
  { x: -290, z: 1010 }, { x: -210, z: 1200 }, { x: 40, z: 1240 }, { x: 380, z: 1240 }, { x: 660, z: 1210 }, { x: 790, z: 1070 },
];
export const LINER_LAND: [Landing, Landing] = [{ x: 288.5, y: 2.15, z: 600 }, { x: 167, y: 2.15, z: 738 }];
export const LINER_SPEED = 8;
/** one step of the liner: turns at a radius of about 80 m, slows to an anchorage. True when the way point is reached. */
export function sailLiner(b: { x: number; z: number; yaw: number; v: number }, wp: { x: number; z: number; dock?: number }, dt: number): boolean {
  const dx = wp.x - b.x, dz = wp.z - b.z, d = Math.hypot(dx, dz), ahead = dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw);
  if (wp.dock === undefined ? d < 60 : d < 5 || (d < 60 && ahead < 0)) return true;
  const lim = wp.dock === undefined ? LINER_SPEED : Math.min(LINER_SPEED, 0.6 + d * 0.07);
  b.v += Math.max(-1.2 * dt, Math.min(0.8 * dt, lim - b.v));
  const dy = Math.atan2(dx, dz) - b.yaw, turn = 0.1 * (b.v / LINER_SPEED) * dt;
  b.yaw += Math.max(-turn, Math.min(turn, Math.atan2(Math.sin(dy), Math.cos(dy))));
  b.x += Math.sin(b.yaw) * b.v * dt; b.z += Math.cos(b.yaw) * b.v * dt;
  return false;
}

export const nearLanding = (p: { x: number; z: number }, l: Landing, r = 6) => (p.x - l.x) ** 2 + (p.z - l.z) ** 2 < r * r;

/**
 * One step of a boat towards (tx, tz). It slows down while it still has to turn, so it does not swing a wide circle
 * through a deck, and eases in at a berth. `astern`: backs out of a berth. True when it has arrived.
 */
export function sail(b: { x: number; z: number; yaw: number }, tx: number, tz: number, speed: number, turn: number, dt: number, astern: boolean, ease: boolean): boolean {
  const dx = tx - b.x, dz = tz - b.z, dist = Math.hypot(dx, dz);
  if (dist < 0.4) { b.x = tx; b.z = tz; return true; }
  const want = Math.atan2(dx, dz) + (astern ? Math.PI : 0);
  let dy = Math.atan2(Math.sin(want - b.yaw), Math.cos(want - b.yaw));
  const st = Math.max(-turn * dt, Math.min(turn * dt, dy));
  b.yaw += st; dy -= st;
  let v = speed * Math.max(0.04, Math.cos(dy) ** 3);
  if (ease) v *= Math.min(1, 0.12 + dist / 30);
  const step = Math.min(dist, v * dt), s = astern ? -step : step;
  b.x += Math.sin(b.yaw) * s; b.z += Math.cos(b.yaw) * s;
  return false;
}
/** leaving a berth bow-in: back out when the next point lies behind */
export function mustBack(b: { x: number; z: number; yaw: number }, tx: number, tz: number): boolean {
  return Math.sin(b.yaw) * (tx - b.x) + Math.cos(b.yaw) * (tz - b.z) < 0;
}

/** Cruise Arrival Day: the liner's place at the quay of the cruise terminal (hull 17 x 104 m, 1.1 m off the wall). */
export const CRUISE_BERTH = { x: -654.6, z: -471 };
/** How she leaves: 34 s sideways off the quay, then ahead to the north and round to the west. t = seconds since she cast off. */
export function castOff(b: { x: number; z: number; yaw: number; v: number }, t: number, dt: number) {
  if (t < 34) { const k = t / 34; b.x = CRUISE_BERTH.x - 60 * k * k * (3 - 2 * k); return; }
  b.v = Math.min(9, b.v + 0.3 * dt);
  b.yaw = Math.min(Math.PI * 1.5, b.yaw + (b.v / 120) * dt);
  b.x += Math.sin(b.yaw) * b.v * dt; b.z += Math.cos(b.yaw) * b.v * dt;
}
