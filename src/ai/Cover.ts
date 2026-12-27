import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { COURTS, inCourt } from '../world/RoomCourts';

const FIXED = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
const _d = new THREE.Vector3();

/** Shared combat helpers (gang squads + on-foot police): line of sight, obstacle probe, cover search. */
export function los(game: Game, from: THREE.Vector3, to: THREE.Vector3): boolean {
  const d = _d.copy(to).sub(from);
  const len = d.length();
  if (len < 0.5) return true;
  d.multiplyScalar(1 / len);
  return !game.world.castRay(new RAPIER.Ray({ x: from.x, y: from.y, z: from.z }, { x: d.x, y: d.y, z: d.z }), len - 0.3, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED);
}

/** is a step of `len` metres along (dx,dz) blocked by static geometry or a car body? */
export function blockedStep(game: Game, x: number, y: number, z: number, dx: number, dz: number, len: number, ignore?: Vehicle | null): boolean {
  if (game.world.castRay(new RAPIER.Ray({ x, y: y + 0.9, z }, { x: dx, y: 0, z: dz }), len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED)) return true;
  const px = x + dx * len * 0.7, pz = z + dz * len * 0.7;
  if (inBuilding(game, x + dx * len, z + dz * len) && !inBuilding(game, x, z)) return true; // never step into a building footprint
  for (const v of game.vehicles) {
    if (v === ignore || v.destroyed) continue;
    const rx = px - v.position.x, rz = pz - v.position.z;
    if (rx * rx + rz * rz > 36) continue;
    const f = v.forward();
    if (Math.abs(rx * f.x + rz * f.z) < v.spec.hz + 0.35 && Math.abs(rx * f.z - rz * f.x) < v.spec.hx + 0.35) return true;
  }
  return false;
}

/** walkable ground height at x,z near `hintY`: raycast down from hintY+1 against static geometry (quays / plazas / slabs). Never from the sky, and a result
 *  more than 1.5 m away from the city height map (roofs, awnings, skyway decks) is rejected in favour of the height map. */
export function groundAt(game: Game, x: number, z: number, hintY: number): number {
  const base = game.city.heightAt(x, z);
  const top = hintY + 1.0;
  const h = game.world.castRay(new RAPIER.Ray({ x, y: top, z }, { x: 0, y: -1, z: 0 }), 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED);
  if (!h) return base;
  const y = top - h.timeOfImpact;
  return Math.abs(y - base) < 1.5 && y <= hintY + 0.8 ? y : base;
}

/** nearest point outside every building footprint (spiral search); returns the input when it is already clear */
export function relocateOutside(game: Game, x: number, z: number): { x: number; z: number } {
  if (!inBuilding(game, x, z)) return { x, z };
  for (let r = 2; r <= 40; r += 2) {
    const n = Math.max(8, Math.round(r * 1.5));
    const a0 = Math.random() * 6.28;
    for (let k = 0; k < n; k++) {
      const a = a0 + (k / n) * 6.283, px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
      if (!inBuilding(game, px, pz) && Math.abs(px) < 480 && Math.abs(pz) < 480) return { x: px, z: pz };
    }
  }
  return { x, z };
}

/** walls or a room at street level. A house on columns (RoomCourts.ts) is open underneath: people walk through there, only the columns and the hall below it are solid */
export function inBuilding(game: Game, x: number, z: number): boolean {
  for (const b of game.city.buildings) if (Math.abs(x - b.x) < b.w / 2 + 0.8 && Math.abs(z - b.z) < b.d / 2 + 0.8 && !(UNDER && (b.h < 0 || ((b.y0 ?? 0) > 2.4 && openBelow(x, z))))) return true; // h < 0: a house that had to go
  return false;
}
/** ?undercroft=0: a house on columns counts as solid down to the street */
const UNDER = (() => { try { return new URLSearchParams(location.search).get('undercroft') !== '0'; } catch { return true; } })();
function openBelow(x: number, z: number): boolean {
  if (!inCourt(x, 1, z)) return false; // a shop under a house, not columns
  for (const c of COURTS) if (x > c[1] - 0.6 && x < c[2] + 0.6 && z > c[3] - 0.6 && z < c[4] + 0.6) return false;
  return true;
}

/**
 * Pick a cover point `minR..maxR` from `threat` near `from`: points directly behind parked / stopped cars (relative to the threat) score
 * highest, then any spot whose line to the threat is blocked by static geometry. `flank` rotates the search by ~90 degrees.
 */
export function findCover(game: Game, from: THREE.Vector3, threat: THREE.Vector3, minR = 7, maxR = 16, flank = 0): THREE.Vector3 | null {
  const eyeT = new THREE.Vector3(threat.x, threat.y + 1.2, threat.z);
  const base = Math.atan2(from.x - threat.x, from.z - threat.z) + flank;
  let best: THREE.Vector3 | null = null, bs = -1e9;
  const test = (x: number, z: number, bonus: number) => {
    if (inBuilding(game, x, z) || Math.abs(x) > 480 || Math.abs(z) > 480) return;
    const y = game.city.heightAt(x, z);
    if (Math.abs(y - threat.y) > 1.4) return;
    const covered = !los(game, new THREE.Vector3(x, y + 1.5, z), eyeT);
    const s = bonus + (covered ? 2 : 0) - Math.hypot(x - from.x, z - from.z) * 0.04 + Math.random() * 0.3;
    if (s > bs) { bs = s; best = new THREE.Vector3(x, y, z); }
  };
  // behind cars
  for (const v of game.vehicles) {
    if (v.destroyed || Math.abs(v.speed) > 2 || v === game.player.vehicle) continue;
    const dT = Math.hypot(v.position.x - threat.x, v.position.z - threat.z);
    if (dT < minR - 2 || dT > maxR + 4 || Math.hypot(v.position.x - from.x, v.position.z - from.z) > 24) continue;
    const ax = (v.position.x - threat.x) / dT, az = (v.position.z - threat.z) / dT;
    const back = v.spec.hz + 0.9;
    test(v.position.x + ax * back, v.position.z + az * back, 1.5);
  }
  for (let i = 0; i < 6; i++) {
    const a = base + (Math.random() - 0.5) * 2.0, r = minR + Math.random() * (maxR - minR);
    test(threat.x + Math.sin(a) * r, threat.z + Math.cos(a) * r, 0);
  }
  return best;
}
