import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../../core/Game';
import type { Boat } from '../../entities/Boat';
import { playerBoat } from '../Craft';
import type { Course, MissionDef, Objective, Run } from '../types';

/**
 * Course tools for trials:
 *  - checkCourse / checkAllCourses: sweep every leg of a trial course (MissionDef.course) through the Rapier world and
 *    report STATIC colliders in the way (terrain, bridge piers, quay walls, buildings, props). Boats: a box 4 m half-wide
 *    from 0.5 m above the sea up; air: a 3 m box around the ring line; cars: a 2 m half-wide box 0.9–2.5 m above
 *    the road polyline, ignoring long thin rails / kerbs running parallel to the leg. One row per collider (consecutive
 *    legs hitting the same collider are merged). Console: game.missions.checkCourses()
 *  - unstick: boat trials, stuck against a wall for 4 s → "R — reset to last gate".
 */
export interface CourseHit { id: string; legs: string; x: number; y: number; z: number; samples: number; what: string; handle: number }

const SEA = -0.6;
const _q = { x: 0, y: 0, z: 0, w: 1 };

/** a cuboid that is a long thin rail / kerb / barrier lying parallel to the leg direction (dx, dz) */
function parallelRail(col: RAPIER.Collider, dx: number, dz: number): boolean {
  if (col.shape.type !== RAPIER.ShapeType.Cuboid) return false;
  const he = (col.shape as RAPIER.Cuboid).halfExtents, r = col.rotation();
  // local axes in world space (rotate unit x / z by the quaternion)
  const ax = { x: 1 - 2 * (r.y * r.y + r.z * r.z), y: 2 * (r.x * r.y + r.w * r.z), z: 2 * (r.x * r.z - r.w * r.y) };
  const az = { x: 2 * (r.x * r.z + r.w * r.y), y: 2 * (r.y * r.z - r.w * r.x), z: 1 - 2 * (r.x * r.x + r.y * r.y) };
  const long = he.x >= he.z ? { a: ax, l: he.x, t: he.z } : { a: az, l: he.z, t: he.x };
  if (long.l < 6 || long.t > 0.8 || Math.abs(long.a.y) > 0.3) return false;
  const h = Math.hypot(long.a.x, long.a.z) || 1;
  return Math.abs((long.a.x * dx + long.a.z * dz) / h) > 0.966; // within 15°
}

function describe(col: RAPIER.Collider): string {
  const t = col.translation(), f = (v: number) => v.toFixed(1);
  if (col.shape.type === RAPIER.ShapeType.HeightField) return 'terrain';
  if (col.shape.type === RAPIER.ShapeType.Cuboid) { const he = (col.shape as RAPIER.Cuboid).halfExtents; return `Cuboid ½(${f(he.x)},${f(he.y)},${f(he.z)}) @(${f(t.x)},${f(t.y)},${f(t.z)})`; }
  return `${RAPIER.ShapeType[col.shape.type] ?? 'collider'} @(${f(t.x)},${f(t.y)},${f(t.z)})`;
}

export function checkCourse(g: Game, id: string, c: Course): CourseHit[] {
  const out: CourseHit[] = [];
  const w = g.world, pts = c.pts;
  const half = c.half ?? (c.kind === 'boat' ? 4 : c.kind === 'car' ? 2 : 3);
  const hy = c.hy ?? (c.kind === 'air' ? 3 : c.kind === 'car' ? 0.8 : 0.9);
  const shape = new RAPIER.Cuboid(half, hy, 1.2);
  const fixedOnly = (col: RAPIER.Collider) => { const b = col.parent(); return (!b || b.isFixed()) && !col.isSensor(); };
  let last: CourseHit | null = null, lastLeg = -9;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.01 || c.skip?.includes(i)) continue;
    const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len, yaw = Math.atan2(dx, dz);
    _q.y = Math.sin(yaw / 2); _q.w = Math.cos(yaw / 2);
    const steps = Math.max(1, Math.ceil(len / 2));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
      const ay = a.y ?? 0, by = b.y ?? 0;
      const y = c.kind === 'boat' ? SEA + 0.5 + hy : c.kind === 'air' ? ay + (by - ay) * t : ay + (by - ay) * t + 0.9 + hy;
      let col: RAPIER.Collider | null = null;
      w.intersectionsWithShape({ x, y, z }, _q, shape, (cc) => {
        if (c.kind === 'car' && parallelRail(cc, dx, dz)) return true; // keep looking
        col = cc; return false;
      }, undefined, undefined, undefined, undefined, fixedOnly);
      if (!col) continue;
      const hit: RAPIER.Collider = col;
      if (last && last.handle === hit.handle && i - lastLeg <= 1) { last.samples++; last.legs = `${last.legs.split('–')[0]}–${i}`; lastLeg = i; continue; }
      last = { id, legs: `${i}`, x: Math.round(x), y: Math.round(y * 10) / 10, z: Math.round(z), samples: 1, what: describe(hit), handle: hit.handle };
      lastLeg = i;
      out.push(last);
    }
  }
  return out;
}

export function checkAllCourses(g: Game, defs: MissionDef[]): CourseHit[] {
  const all: CourseHit[] = [];
  for (const d of defs) {
    if (!d.course) continue;
    let c: Course | null = null;
    try { c = d.course(g); } catch (e) { all.push({ id: d.id, legs: '-', x: 0, y: 0, z: 0, samples: 0, what: `course() threw: ${String(e)}`, handle: -1 }); continue; }
    if (!c) { all.push({ id: d.id, legs: '-', x: 0, y: 0, z: 0, samples: 0, what: 'course unavailable (road / island not loaded)', handle: -1 }); continue; }
    all.push(...checkCourse(g, d.id, c));
  }
  return all;
}

/**
 * Boat trials: when the player's boat sits below 3 km/h for 4 s (wedged on a pier / quay), offer R to reset it to
 * the last gate passed (or the start), facing the next one. gates: the course; idx: index of the NEXT gate.
 */
export function unstick(gates: () => { x: number; z: number }[], idx: () => number, start?: () => { x: number; z: number }): Objective {
  let still = 0, shown = false;
  return {
    bg: true, text: '',
    update(r: Run, dt: number) {
      const g = r.game, b = playerBoat(g) as Boat | null;
      if (!b) { still = 0; return false; }
      still = Math.abs(b.speed) < 0.8 ? still + dt : 0;
      if (still > 4 && !shown) { shown = true; r.toast('STUCK?', 'R — reset to last gate'); }
      if (still < 4) shown = false;
      if (still > 4 && g.input.pressed('KeyR')) {
        g.input.consume?.('KeyR');
        const gs = gates(), i = idx();
        const from = i > 0 ? gs[i - 1] : start?.() ?? gs[0];
        const to = gs[Math.min(gs.length - 1, i)];
        const yaw = Math.atan2(to.x - from.x, to.z - from.z);
        const p = b.position;
        b.body.setTranslation({ x: from.x, y: p.y, z: from.z }, true);
        b.body.setLinvel({ x: 0, y: 0, z: 0 }, true); b.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        b.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
        still = 0; shown = false;
        r.toast('', 'RESET TO LAST GATE');
      }
      return false;
    },
  };
}

/** helper for course(): gates / polylines → Course points */
export const coursePts = (pts: ({ x: number; y?: number; z: number } | [number, number, number])[]) =>
  pts.map((p) => (Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : p));
