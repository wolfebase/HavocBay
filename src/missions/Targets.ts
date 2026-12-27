import type * as THREE from 'three';

/** Anything scripted that player bullets can hit (mission gunmen, activity thugs...). */
export interface Target {
  position: THREE.Vector3;
  /** capsule radius / standing height (m) */
  radius: number;
  height: number;
  alive: boolean;
  damage(amount: number, dir: THREE.Vector3): void;
  /** a do-not-shoot target (gallery swans / guest boards): the test bot skips it */
  avoid?: boolean;
}

/**
 * Shared registry stored at `(game as any).targets`. Weapons.rayHit queries `hitscan()` alongside pedestrians,
 * so anything registered here takes player gunfire with no further wiring.
 */
export class TargetRegistry {
  list: Target[] = [];

  add(t: Target) { if (!this.list.includes(t)) this.list.push(t); }
  remove(t: Target) { const i = this.list.indexOf(t); if (i >= 0) this.list.splice(i, 1); }

  /** Ray vs vertical cylinders (alive targets). dir must be normalised. */
  hitscan(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { target: Target; point: THREE.Vector3; dist: number } | null {
    let best: Target | null = null, bestT = maxDist;
    const dxz2 = dir.x * dir.x + dir.z * dir.z;
    for (const t of this.list) {
      if (!t.alive) continue;
      const ox = origin.x - t.position.x, oz = origin.z - t.position.z, r = t.radius;
      let tHit: number;
      if (dxz2 < 1e-6) {
        if (ox * ox + oz * oz > r * r) continue;
        tHit = 0;
      } else {
        // |o + d t|^2 = r^2 in XZ
        const b = ox * dir.x + oz * dir.z, c = ox * ox + oz * oz - r * r;
        const disc = b * b - dxz2 * c;
        if (disc < 0) continue;
        const s = Math.sqrt(disc);
        const t0 = (-b - s) / dxz2, t1 = (-b + s) / dxz2;
        if (t1 < 0) continue;
        tHit = Math.max(0, t0);
        // accept the entry point or, if it's above/below the body, any point inside the slab
        const y0 = origin.y + dir.y * tHit, base = t.position.y, top = base + t.height;
        if (y0 < base || y0 > top) {
          const ty = dir.y !== 0 ? ((y0 < base ? base : top) - origin.y) / dir.y : -1;
          if (ty < tHit || ty > t1) continue;
          tHit = ty;
        }
      }
      if (tHit < bestT) { bestT = tHit; best = t; }
    }
    if (!best) return null;
    return { target: best, point: origin.clone().addScaledVector(dir, bestT), dist: bestT };
  }
}
