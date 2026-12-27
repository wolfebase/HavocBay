/**
 * Where a player left the city, kept on the device (localStorage `hb.net.last`, online only). SharedSpawn writes it
 * every few seconds and reads it on the next visit: the player starts there when the place was, and still is, a safe
 * street spot. Dry ground, outside every building and room, on the ground (no roof), no mission, no stars, alive.
 * Anything else counts as "no last place", and the player starts at the Start Corner. It never holds money or progress.
 */
import type { Game } from '../core/Game';
import { INTERIORS } from '../world/Interiors';

const KEY = 'hb.net.last';
const WALL = 1.2; // metres kept free around a building

export interface LastPlace { x: number; y: number; z: number; yaw: number; camYaw?: number; at: number; inCar: boolean }

/** Dry, on open ground, not in or right against a building or a walk-in room. */
export function openGround(game: Game, x: number, y: number, z: number): boolean {
  try {
    const c = game.city;
    if (c.isWater(x, z) || Math.abs(y - c.heightAt(x, z)) > 1.6) return false;
    for (const b of c.buildings) if (Math.abs(x - b.x) < b.w / 2 + WALL && Math.abs(z - b.z) < b.d / 2 + WALL) return false;
    for (const r of INTERIORS) if (x > r.min.x - WALL && x < r.max.x + WALL && z > r.min.z - WALL && z < r.max.z + WALL) return false;
    return true;
  } catch { return false; }
}

/** Keep the last safe spot until another one is available. A chase or a failed mission is never a checkpoint. */
export function saveLastPlace(game: Game): void {
  const g = game as any, p = game.player, v = p.vehicle as any;
  if (!g.started || g.joinScreen?.pending || !g.net?.online) return;
  const pos = v ? v.position : p.position;
  const y = v ? pos.y - 0.9 : pos.y;
  const ok = !g.dead && !g.missions?.run && !(g.wanted?.level > 0) && !(p as any).frozen && openGround(game, pos.x, y, pos.z);
  if (!ok) return;
  let outfit;
  try { outfit = JSON.parse(localStorage.getItem('havocbay-outfit-v1') || 'null'); } catch { /* storage disabled */ }
  g.net.sendJson({ t: 'checkpoint', x: pos.x, z: pos.z, camYaw: g.camYaw, outfit });
  try {
    const r = (n: number) => +(Number(n) || 0).toFixed(2);
    localStorage.setItem(KEY, JSON.stringify({ x: r(pos.x), y: r(pos.y), z: r(pos.z), yaw: r(v ? v.yaw : p.facing), camYaw: r(g.camYaw), at: Date.now(), inCar: !!v }));
  } catch { /* private mode: the Start Corner next time */ }
}

/** The stored place when it is sane and still open ground in this version of the city. */
export function readLastPlace(game: Game, remote?: unknown): LastPlace | null {
  try {
    const r = remote === undefined ? JSON.parse(localStorage.getItem(KEY) ?? 'null') : remote as LastPlace;
    if (!r) return null;
    for (const k of ['x', 'y', 'z', 'yaw', 'at']) if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) return null;
    if (Math.abs(r.x) > 2400 || Math.abs(r.z) > 2400 || r.at > Date.now() + 300000) return null;
    if (!openGround(game, r.x, r.inCar ? r.y - 0.9 : r.y, r.z)) return null;
    return { x: r.x, y: r.y, z: r.z, yaw: r.yaw, camYaw: Number.isFinite(r.camYaw) ? r.camYaw : undefined, at: r.at, inCar: !!r.inCar };
  } catch { return null; }
}
