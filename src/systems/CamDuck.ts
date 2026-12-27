import RAPIER from '@dimforge/rapier3d-compat';
import type * as THREE from 'three';

/**
 * A low ceiling behind the car (bridge, gate, tunnel mouth, garage): the camera's boom, 0.2 rad up, runs into it and the picture jumps up against the car
 * or over the roof. If a flatter boom has more room, this says how flat. At most three rays, 8 times a second. Off: ?duck=0.
 */
const EVERY = 0.12, HOLD = 0.6, LOW = 0.02;
const solid = (c: RAPIER.Collider) => {
  const b = c.parent(); if (b && !b.isFixed()) return false;
  const s = c.shape as unknown as { radius?: number; halfExtents?: { x: number; z: number } }; // posts are CamClear's
  return !((s.radius !== undefined && s.radius < 0.6) || (s.halfExtents && Math.max(s.halfExtents.x, s.halfExtents.z) < 0.6));
};

export class CamDuck {
  on = (() => { try { return new URLSearchParams(location.search).get('duck') !== '0'; } catch { return true; } })();
  n = 0;
  private t = 0; private hold = 0; private low = 9;
  private dir = { x: 0, y: 0, z: 0 }; private ray: RAPIER.Ray | null = null;

  /** highest pitch that keeps the boom under the ceiling; 9 = no ceiling */
  limit(world: RAPIER.World, at: THREE.Vector3, yaw: number, pitch: number, dist: number, dt: number): number {
    if (!this.on) return 9;
    this.hold -= dt;
    if ((this.t -= dt) <= 0) {
      this.t = EVERY;
      const free = this.room(world, at, yaw, pitch, dist);
      if (free < dist - 0.4) {
        const half = this.room(world, at, yaw, pitch * 0.5, dist), flat = half > dist - 0.4 ? half : this.room(world, at, yaw, LOW, dist);
        const best = Math.max(half, flat);
        if (best > free + 1) { if (this.hold <= 0) this.n++; this.hold = HOLD; this.low = half >= flat - 0.3 ? pitch * 0.5 : LOW; }
      }
    }
    return this.hold > 0 ? this.low : 9;
  }

  private room(world: RAPIER.World, at: THREE.Vector3, yaw: number, pitch: number, dist: number): number {
    const d = this.dir, c = Math.cos(pitch);
    d.x = Math.sin(yaw) * c; d.y = Math.sin(pitch); d.z = Math.cos(yaw) * c;
    const ray = (this.ray ??= new RAPIER.Ray(at, d)); ray.origin = at; ray.dir = d;
    return world.castRay(ray, dist + 0.4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, solid)?.timeOfImpact ?? dist + 0.4;
  }
}
