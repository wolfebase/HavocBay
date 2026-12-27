import * as THREE from 'three';
import { City } from '../world/City';
import { PITCH } from '../world/Layout'; // not City.PITCH at load: City -> Props -> places -> here is a circle

/** A point on the ground with an optional heading (yaw, radians, 0 = facing +Z). */
export interface Spot { x: number; z: number; yaw?: number; y?: number; }
export type Vec = { x: number; z: number; y?: number };

export const P = PITCH;
const SLAB = 0.18;

/** Ground height for actors: sidewalk slab inside blocks, road level otherwise. */
export function groundY(x: number, z: number): number {
  const H = City.HALF;
  const i = Math.floor(x / P), j = Math.floor(z / P);
  if (i < -H || i >= H || j < -H || j >= H) return 0;
  const dx = x - (i + 0.5) * P, dz = z - (j + 0.5) * P;
  return Math.abs(dx) <= City.BLOCK / 2 && Math.abs(dz) <= City.BLOCK / 2 ? SLAB : 0;
}

/** Lane on the vertical road x = k*P, at z, travelling dir (+1 = +Z). lane 2.2/6.4; 7.75 = kerb parking. */
export function vLane(k: number, z: number, dir: 1 | -1 = 1, lane = 2.2): Spot {
  return { x: k * P - dir * lane, z, yaw: dir > 0 ? 0 : Math.PI };
}
/** Lane on the horizontal road z = k*P, at x, travelling dir (+1 = +X). */
export function hLane(k: number, x: number, dir: 1 | -1 = 1, lane = 2.2): Spot {
  return { x, z: k * P + dir * lane, yaw: dir > 0 ? Math.PI / 2 : -Math.PI / 2 };
}
/** Intersection centre (i, j) in grid units. */
export const ix = (i: number, j: number): Spot => ({ x: i * P, z: j * P });

/** Snap any point to the nearest drivable lane (right-hand side), heading along that road. */
export function snapLane(x: number, z: number, lane = 2.2): Spot {
  const rx = City.snapRoad(x), rz = City.snapRoad(z);
  const onV = Math.abs(x - rx) <= Math.abs(z - rz);
  if (onV) { const dir: 1 | -1 = x <= rx ? 1 : -1; return vLane(Math.round(rx / P), avoidJunction(z), dir, lane); }
  const dir: 1 | -1 = z >= rz ? 1 : -1;
  return hLane(Math.round(rz / P), avoidJunction(x), dir, lane);
}
/** Keep a coordinate along a road out of the intersection box. */
function avoidJunction(a: number): number {
  const f = ((a / P) % 1 + 1) % 1;
  if (f < 0.2) return Math.floor(a / P) * P + 0.2 * P;
  if (f > 0.8) return Math.floor(a / P) * P + 0.8 * P;
  return a;
}

/** Random lane spot dMin..dMax from (x,z) (inside the grid, away from junctions). */
export function laneNear(x: number, z: number, dMin: number, dMax: number, R = Math.random): Spot {
  const E = City.EXTENT - 20;
  for (let tries = 0; tries < 20; tries++) {
    const a = R() * Math.PI * 2, d = dMin + R() * (dMax - dMin);
    const px = THREE.MathUtils.clamp(x + Math.cos(a) * d, -E, E), pz = THREE.MathUtils.clamp(z + Math.sin(a) * d, -E, E);
    const s = snapLane(px, pz, R() < 0.5 ? 2.2 : 6.4);
    const dd = Math.hypot(s.x - x, s.z - z);
    if (dd >= dMin * 0.8 && dd <= dMax * 1.2) return s;
  }
  return snapLane(x + dMin, z);
}

/** Random sidewalk spot dMin..dMax from (x,z). */
export function sidewalkNear(x: number, z: number, dMin: number, dMax: number, R = Math.random): Spot {
  const s = laneNear(x, z, dMin, dMax, R);
  // push from the lane centre out onto the sidewalk on the right-hand side of travel
  const yaw = s.yaw ?? 0, rx = -Math.cos(yaw), rz = Math.sin(yaw);
  const line = Math.abs(Math.sin(yaw)) < 0.5 ? City.snapRoad(s.x) : City.snapRoad(s.z);
  const off = 11.3;
  return Math.abs(Math.sin(yaw)) < 0.5 ? { x: line + Math.sign(rx || 1) * off, z: s.z } : { x: s.x, z: line + Math.sign(rz || 1) * off };
}

export const dist2 = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.z - b.z);
