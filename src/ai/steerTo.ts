import type { Vehicle } from '../entities/Vehicle';

// One place for the sign of the wheel: input.steer +1 is RIGHT (as KeyD), and right is SMALLER yaw. Forty activities had it the other way round and
// their rivals and police cars drove in circles. Use these instead of writing it out again.
const lim = (v: number, m = 1) => Math.max(-m, Math.min(m, v));

/** the wheel towards a point; also right while the car rolls backwards */
export function steerTo(v: Vehicle, x: number, z: number, gain = 2.2): number {
  const f = v.forward(), dx = x - v.position.x, dz = z - v.position.z;
  if (v.speed < -0.5) return lim(-(f.z * dx - f.x * dz) / Math.max(1, Math.hypot(dx, dz)) * gain);
  return lim(-Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz) * gain);
}

/** the wheel that keeps a car on a straight lane: x = lane (it runs along z) or z = lane (it runs along x) */
export function steerLane(v: Vehicle, axis: 'x' | 'z', lane: number, max = 0.6): number {
  const f = v.forward(), way = v.speed < -0.5 ? -1 : 1, p = v.position;
  return lim(axis === 'x' ? steerTo(v, lane, p.z + (f.z * way < 0 ? -14 : 14)) : steerTo(v, p.x + (f.x * way < 0 ? -14 : 14), lane), max);
}
