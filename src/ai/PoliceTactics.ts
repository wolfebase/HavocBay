import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

const FIXED = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
const _f = new THREE.Vector3();

/** clear line between two points, only the fixed world blocks it (no allocation) */
export function clearLine(game: Game, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const dx = bx - ax, dy = by - ay, dz = bz - az, L = Math.hypot(dx, dy, dz);
  if (L < 0.6) return true;
  _ray.origin.x = ax; _ray.origin.y = ay; _ray.origin.z = az;
  _ray.dir.x = dx / L; _ray.dir.y = dy / L; _ray.dir.z = dz / L;
  return !game.world.castRay(_ray, L - 0.3, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED);
}

/** would the player watch something appear here? Off screen, behind a building or a speck in the distance is fine */
export function inView(game: Game, x: number, y: number, z: number, speck = 260): boolean {
  const cam = game.gfx.camera, c = cam.position, dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
  if (d > speck) return false;
  if (d < 25) return true;
  cam.getWorldDirection(_f);
  const fl = Math.hypot(_f.x, _f.z) || 1, dot = (dx * _f.x + dz * _f.z) / (d * fl);
  const half = Math.atan(Math.tan((cam.fov * Math.PI) / 360) * Math.max(1, cam.aspect)) + 0.12;
  if (dot < Math.cos(Math.min(1.5, half))) return false;
  return clearLine(game, c.x, c.y, c.z, x, y + 1.2, z) || clearLine(game, c.x, c.y, c.z, x, y + 2.4, z);
}

/** ?patrol=0: no patrol past the hiding place, no cover rule, no head start after breaking away */
export const HIDE_V2 = (() => { try { return new URLSearchParams(location.search).get('patrol') !== '0'; } catch { return true; } })();

const TUCK_CAR = 14, TUCK_COP = 7, LOW_COP = 0.17; // m from a car / from an officer when tucked in; share of an officer's range for somebody crouched and still in the open
/** ?getaway=0: the old chase by car: the helicopter never loses a car, a parked one is seen like a speeding one, changing the car means nothing, slow patrol cars */
export const GETAWAY_V2 = (() => { try { return new URLSearchParams(location.search).get('getaway') !== '0'; } catch { return true; } })();

let stowAt = -1, stow = false;
/** the player's car stands in an alley or under a roof: walls close by on two opposite sides, or something overhead. Looked up 4 times a second */
export function stowed(game: Game): boolean {
  const v = game.player.vehicle;
  if (!GETAWAY_V2 || !v || Math.abs(v.speed) > 1.2) { stowAt = -1; return false; }
  if (stowAt >= 0 && game.time >= stowAt && game.time - stowAt < 0.25) return stow;
  stowAt = game.time;
  const c = v.position, o = _ray.origin, d = _ray.dir, hit = (x: number, y: number, z: number, far: number) => {
    d.x = x; d.y = y; d.z = z;
    return !!game.world.castRay(_ray, far, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED);
  };
  o.x = c.x; o.y = c.y + 0.9; o.z = c.z;
  stow = hit(0, 1, 0, 14) || (hit(1, 0, 0, 8) && hit(-1, 0, 0, 8)) || (hit(0, 0, 1, 8) && hit(0, 0, -1, 8));
  return stow;
}

let roofAt = -1, roofT = 0;
/** nothing is seen from the air: a roof, a deck or a house on columns over the player's head; a car has to be under it for longer than 0.6 s (a bridge crossed at speed hides nobody). Looked up 7 times a second */
export function roofed(game: Game): boolean {
  if (!GETAWAY_V2) return false;
  const p = game.player, v = p.vehicle, now = game.time;
  if (!(roofAt >= 0 && now >= roofAt && now - roofAt < 0.14)) {
    const c = v ? v.position : p.position, o = _ray.origin, d = _ray.dir, gap = roofAt >= 0 && now >= roofAt ? now - roofAt : 0; roofAt = now;
    o.x = c.x; o.y = c.y + (v ? 1.2 : 1.9); o.z = c.z; d.x = 0; d.y = 1; d.z = 0;
    roofT = game.world.castRay(_ray, 14, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED) ? roofT + Math.max(0.01, Math.min(0.3, gap)) : 0;
  }
  return v ? roofT > 0.6 : roofT > 0;
}

let tuckAt = -1, tuck = false;
/** crouched, still and right beside something solid (a wall, a crate, a car): hidden, unless somebody walks right up. Looked up 5 times a second */
export function tucked(game: Game): boolean {
  const p = game.player, pp = p.position;
  if (!HIDE_V2 || p.vehicle || !p.crouch || p.aimHold || p.moveSpeed >= 0.5) { tuckAt = -1; return false; }
  if (tuckAt >= 0 && game.time >= tuckAt && game.time - tuckAt < 0.2) return tuck;
  tuckAt = game.time; tuck = false;
  for (const v of game.vehicles) {
    const dx = pp.x - v.position.x, dz = pp.z - v.position.z;
    if (dx * dx + dz * dz > 25 || Math.abs(pp.y - v.position.y) > 2) continue;
    const s = Math.sin(v.yaw), c = Math.cos(v.yaw);
    if (Math.abs(dx * s + dz * c) < v.spec.hz + 1.3 && Math.abs(dx * c - dz * s) < v.spec.hx + 1.3) return (tuck = true);
  }
  _ray.origin.x = pp.x; _ray.origin.y = pp.y + 0.7; _ray.origin.z = pp.z; _ray.dir.y = 0;
  for (let i = 0; i < 8 && !tuck; i++) {
    _ray.dir.x = Math.sin(i * 0.7854); _ray.dir.z = Math.cos(i * 0.7854);
    tuck = !!game.world.castRay(_ray, 1.5, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, FIXED);
  }
  return tuck;
}

/** how far an officer makes out the player (m): crouching, night and bad weather help; a car or a run is easy to spot */
/** m: a patrol car sees a car driving normally / racing down a street / parked in an alley or under a roof; the share left just after losing it */
const K_CAR = 110, K_FAR = 240, K_STOW = 18, K_SLIP = 0.6;
export function sightRange(game: Game, fromCar: boolean): number {
  const p = game.player, night = (game.gfx as any).night ?? 0;
  if (p.vehicle) {
    if (!GETAWAY_V2) return fromCar ? 140 : 90;
    if (stowed(game)) return fromCar ? K_STOW : 14;
    const w = (game as any).wanted; // a car they do not know is one of many, until they are close or it races past
    if (w?.disguised) return Math.abs(p.vehicle.speed) > 24 ? 60 : 24;
    return (fromCar ? (w?.racing ? K_FAR : K_CAR) : 90) * (w?.slipping && !w?.racing ? K_SLIP : 1);
  }
  if (tucked(game)) return (fromCar ? TUCK_CAR : TUCK_COP) * ((game as any).wanted?.slipping ? 0.6 : 1);
  const w = String((game as any).weather?.name ?? '');
  let r = fromCar ? 95 : 60;
  if (p.crouch && !p.aimHold) r *= p.moveSpeed >= 0.5 ? 0.5 : HIDE_V2 && !fromCar ? LOW_COP : 0.4; else if (p.moveSpeed > 6) r *= 1.15;
  r *= 1 - 0.3 * night;
  if (/fog|storm/.test(w)) r *= 0.65;
  if ((game as any).wanted?.slipping) r *= 0.45; // they have just lost them and look the wrong way
  return r;
}

/**
 * Two cars touched: did the player (in `mine`) drive into the other one? Judged by the speeds just before the hit. A police car that rams, pushes,
 * cuts across or brakes in front of the player is its own fault.
 */
export function playerCaused(mine: Vehicle, other: Vehicle): boolean {
  const a = (mine as any).lastVel as THREE.Vector3, b = (other as any).lastVel as THREE.Vector3;
  const dx = other.position.x - mine.position.x, dz = other.position.z - mine.position.z, d = Math.hypot(dx, dz) || 1;
  const me = (a.x * dx + a.z * dz) / d, they = -(b.x * dx + b.z * dz) / d; // speed of each towards the other
  if (me < 4 || me < they * 1.5) return false;
  const vb = Math.hypot(b.x, b.z);
  if (other.kind !== 'police' || other.driver !== 'ai' || vb < 4) return true;
  return Math.abs(a.x * b.z - a.z * b.x) / (vb * (Math.hypot(a.x, a.z) || 1)) < 0.5 && me + they >= 8;
}

/** a line of police radio: slim and never filtered by the player HUD (a plain toast is dropped while the player is wanted) */
export function radio(game: Game, big: string, small: string) {
  const h = (game as any).missions?.hud;
  if (h?.caption) h.caption(big, '#5aa9ff', small, 3.2); else game.bus.emit('toast', { big, small });
}

let warnedAt = -99;
/** what lies ahead on the road (roadblock, spike strip): at most one such line every 8 s, whoever announces it */
export function roadWarning(game: Game, big: string, small: string) {
  if (game.time - warnedAt < 8 && game.time >= warnedAt) return;
  warnedAt = game.time; radio(game, big, small);
}

/** the player's first minutes, or their first arrest ever: the police explain themselves first */
export function newcomer(game: Game): boolean {
  const f = (game as any).firstSteps;
  if (!f) return false; // the stream page has no newcomers
  if (f.newcomer === true || game.time < 300) return true;
  try { return !localStorage.getItem('hb.busted'); } catch { return false; }
}

/** what each star brings, in the player's words */
export const STAR_TEXT = ['', 'wanted: a patrol car comes to arrest you', 'wanted: officers may shoot - break line of sight', 'wanted: helicopter up, roadblocks ahead', 'wanted: tactical team and spike strips', 'wanted by every unit in the city - get out of sight'];
