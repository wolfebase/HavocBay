import type { Game } from '../core/Game';

/**
 * Show spots from the feed, made safe. The line format is "x,y,z,hour[,lookX,lookY,lookZ]"; builders often leave the height out
 * ("421,175,15,421,2,164"): read literally that is a camera 175 m up at z 15, 160 m from the feature, and the on-air test then
 * failed the feature for being "off camera". Read a spot the short way when that is the only way it makes sense.
 */
const hour = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 24;
const near = (x: number, z: number, l?: number[]) => !l || Math.hypot(l[0] - x, l[2] - z) < 80;

export function fixSpot<T extends { x: number; y: number; z: number; tod?: number; look?: any }>(s: T): T {
  if (!s || !Number.isFinite(s.x)) return s;
  const o = { ...s } as any;
  if (!Array.isArray(o.look) && Number.isFinite(o.lookX) && Number.isFinite(o.lookZ)) o.look = [o.lookX, o.lookY ?? 1.6, o.lookZ];
  const ok = (o.tod === undefined || hour(o.tod)) && near(o.x, o.z, o.look) && !(o.tod === undefined && Math.abs(o.y) > 40 && hour(o.z));
  if (ok || !hour(o.z) || Math.abs(o.y) < 20) return o;
  // x, z, hour, then what was read as hour / look is really the look point (3 numbers, or x and z only)
  const rest = [o.tod, ...(Array.isArray(o.look) ? o.look : [])].filter((v: any) => typeof v === 'number');
  const look = rest.length >= 3 ? [rest[0], rest[1], rest[2]] : rest.length === 2 ? [rest[0], 1.6, rest[1]] : undefined;
  o.tod = o.z; o.z = o.y; o.y = 2; o.look = look && near(o.x, o.z, look) ? look : undefined;
  return o;
}

const road = (v: number) => Math.max(-492, Math.min(492, Math.round(v / 82) * 82)); // the nearest street's centre line
/**
 * A feature that was moved after its feed line was written: the line still names the old place. When spot and look point are both more than
 * 40 m from where the feature says it is now (static anchor), stand in the street beside the new place instead. Changes `s`; true = it did.
 */
export function reanchor(game: Game, s: { x: number; y: number; z: number; look?: [number, number, number]; sys?: string; mission?: boolean; follow?: string; path?: unknown }): boolean {
  if (!s.sys || s.mission || s.follow || s.path) return false;
  const g = game as any, o = g[s.sys] ?? g.named?.get?.(s.sys), a = o?.constructor?.anchor;
  // a class may name its own best place to stand: static spot = [x, y, z, lookX, lookY, lookZ] (long streets, two places in one feature)
  const own = o?.constructor?.spot as number[] | undefined;
  if (own?.length === 6 && own.every(Number.isFinite)) {
    const was = Math.hypot(own[0] - s.x, own[2] - s.z) < 1;
    s.x = own[0]; s.y = own[1]; s.z = own[2]; s.look = [own[3], own[4], own[5]];
    return !was;
  }
  if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.z)) return false;
  const d = (x: number, z: number) => Math.hypot(a.x - x, a.z - z);
  if (d(s.x, s.z) <= 40 || (s.look && d(s.look[0], s.look[2]) <= 40)) return false;
  const h = (x: number, z: number) => Math.max(0, game.city.heightAt(x, z));
  if (Math.abs(a.x) < 506 && Math.abs(a.z) < 506) {
    const rx = road(a.x), rz = road(a.z), ns = Math.abs(a.x - rx) <= Math.abs(a.z - rz);
    s.x = ns ? rx : a.x + 14; s.z = ns ? a.z + 14 : rz;
  } else { s.x = a.x; s.z = a.z + 14; }
  s.y = h(s.x, s.z) + 1; s.look = [a.x, h(a.x, a.z) + 1.6, a.z];
  return true;
}
