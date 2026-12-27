import type { Objective } from '../types';
import type { Spot } from '../Geo';
import { O } from '../Objectives';

/** A plain car at the kerb where a job sends the player far away (checked with tools/near.mjs: free kerb, clear of the lanes). */
export const RIDE_CORVA: Spot = { x: -235.8, z: 20, yaw: Math.PI };
export const RIDE_WREN: Spot = { x: 10.2, z: -54, yaw: Math.PI };
export const RIDE_PIER: Spot = { x: 262, z: 502.2, yaw: Math.PI / 2 }; // the last street before the carnival pier
export const RIDE_LIBRARY: Spot = { x: 53, z: 174.2, yaw: Math.PI / 2 };
export const RIDE_GALLERY: Spot = { x: -60, z: -92.2, yaw: -Math.PI / 2 };
export const RIDE_FORTUNA: Spot = { x: -612, z: 1775, y: 1.7, yaw: Math.PI / 2 }; // the quay of Puerto Fortuna, below the coast road
export const RIDE_DOCKS: Spot = { x: -399.8, z: -14, yaw: Math.PI };

/** puts it there, unless the player came in a car that still stands (or drives) near the spot */
export const ride = (at: Spot): Objective => O.call((r) => {
  const g = r.game, near = (x: number, z: number) => Math.hypot(x - at.x, z - at.z) < 40;
  if (g.player.vehicle && near(g.player.vehicle.position.x, g.player.vehicle.position.z)) return;
  r.actors.spawnCar('sedan', at, { parked: true, color: 0x6a7a88 });
});
