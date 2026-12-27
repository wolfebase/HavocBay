import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';

const ROT = { x: 0, y: 0, z: 0, w: 1 };
let cap: RAPIER.Capsule | null = null;

/**
 * Where a standing player fits near (x, z): the point itself when the capsule is free there, else the first free spot on
 * rings 1.5 / 3 / 4.5 / 6 / 8 m out. Instant travel used to drop players inside props added after a giver was placed
 * (test-drive's spot ended up inside one: the controller could not move at all). Returns feet position.
 */
export function clearSpot(g: Game, x: number, z: number): THREE.Vector3 {
  const p = g.player as any, halfH: number = p.constructor.HALF_H ?? 0.55, rad: number = p.constructor.RADIUS ?? 0.34;
  cap ??= new RAPIER.Capsule(halfH, rad);
  const own = p.collider as RAPIER.Collider | undefined;
  const free = (px: number, pz: number) => {
    const h = g.city.heightAt(px, pz);
    let y = Math.max(0, h);
    if (h < -0.6) { // over water: on the pier or deck there, not under it
      const hit = g.world.castRay(new RAPIER.Ray({ x: px, y: 5, z: pz }, { x: 0, y: -1, z: 0 }), 5, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, undefined, own);
      if (!hit) return null; // open water: look for the pier or deck beside it
      y = 5 - hit.timeOfImpact;
    }
    let hit = false;
    g.world.intersectionsWithShape({ x: px, y: y + halfH + rad + 0.12, z: pz }, ROT, cap!, () => { hit = true; return false; }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, own);
    return hit ? null : y;
  };
  const y0 = free(x, z);
  if (y0 !== null) return new THREE.Vector3(x, y0 + 0.3, z);
  for (const r of [1.5, 3, 4.5, 6, 8]) for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2, px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r, y = free(px, pz);
    if (y !== null) return new THREE.Vector3(px, y + 0.3, pz);
  }
  return new THREE.Vector3(x, Math.max(0, g.city.heightAt(x, z)) + 0.3, z);
}
