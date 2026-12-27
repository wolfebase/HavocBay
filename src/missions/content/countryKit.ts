import * as THREE from 'three';
import type { Game } from '../../core/Game';
import type { Vehicle } from '../../entities/Vehicle';
import { present } from '../Actors';
import type { Gate } from '../ObjectivesAir';
import { dismount } from '../Craft';
import type { Objective, Run } from '../types';
import { HIGHWAY_Y, HIGHWAY_Z } from '../../world/Layout';

/**
 * Reusable outskirts building blocks (road-polyline races, tails along a nav route, delivery runs past checkpoints,
 * ramp jumps). Everything takes coordinates / road names so a later island pack (rural.airstrips / moorings) can reuse
 * it unchanged.
 */
export type P3 = [number, number, number];

/** Centreline points (4 m spacing, y = road surface) of a rural road by name, or null. */
export function roadPts(g: Game, name: string): P3[] | null {
  const r = ((g.city as any).rural?.roads ?? []).find((x: any) => x.name === name);
  return r ? (r.pts as P3[]) : null;
}

export const pathLength = (pts: P3[]) => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]); return L; };

/** Gates every `every` metres along a polyline (always including the last point). */
export function gatesAlong(pts: P3[], every: number, r: number, yOff = r * 0.55): Gate[] {
  const out: Gate[] = [];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]);
    if (acc >= every || i === pts.length - 1) { acc = 0; out.push({ x: pts[i][0], y: pts[i][1] + yOff, z: pts[i][2], r }); }
  }
  return out;
}

/** Index of the polyline point nearest (x, z). */
export function nearestIdx(pts: P3[], x: number, z: number) {
  let bi = 0, bd = 1e18;
  for (let i = 0; i < pts.length; i++) { const d = (pts[i][0] - x) ** 2 + (pts[i][2] - z) ** 2; if (d < bd) { bd = d; bi = i; } }
  return bi;
}

/** Skyway deck as a polyline with the eased end ramps. x0 < x1 or reversed. zOff: lateral offset from the centreline
 *  (the deck has a 0.9 m median barrier on z = HIGHWAY_Z; eastbound lanes are +z, westbound −z). */
export function skywayPts(x0: number, x1: number, zOff = 0): P3[] {
  const out: P3[] = [], X0 = -470, X1 = 500, DESC = 150, st = x1 > x0 ? 4 : -4;
  for (let x = x0; st > 0 ? x <= x1 : x >= x1; x += st) {
    const t = x < X0 ? (x - (X0 - DESC)) / DESC : x > X1 ? 1 - (x - X1) / DESC : 1;
    const k = Math.max(0, Math.min(1, t)), e = k * k * (3 - 2 * k);
    out.push([x, HIGHWAY_Y * e, HIGHWAY_Z + zOff]);
  }
  return out;
}

/** Shift road points that run along the Skyway centreline (its median starts on the ground at x≈-620 and ends ≈650)
 *  onto the eastbound lanes (+zOff), blended over 40 m at each end so the line never steps sideways. */
export function offMedian(pts: P3[], zOff = 5): P3[] {
  return pts.map((p) => {
    if (Math.abs(p[2] - HIGHWAY_Z) > 12) return p;
    const w = Math.max(0, Math.min(1, p[0] < 0 ? (p[0] + 660) / 40 : (690 - p[0]) / 40));
    return w > 0 ? [p[0], p[1], p[2] + (HIGHWAY_Z + zOff - p[2]) * w] as P3 : p;
  });
}

/** True if (x, z) has no prop / lamp within `r` metres. */
export function clearOfProps(g: Game, x: number, z: number, r = 4): boolean {
  const c = g.city as any;
  for (const p of c.props ?? []) { const q = p.position ?? p; if (Math.abs(q.x - x) < r && Math.abs(q.z - z) < r && Math.hypot(q.x - x, q.z - z) < r) return false; }
  for (const l of [...(c.lamps ?? []), ...(c.rural?.lamps ?? [])]) if (Math.abs(l.x - x) < r && Math.abs(l.z - z) < r && Math.hypot(l.x - x, l.z - z) < r) return false;
  return true;
}

/** Nudge index i along the polyline (forward first) to a spot clear of props / lamps with slope < 6°. */
export function clearIdx(g: Game, pts: P3[], i: number): number {
  const ok = (k: number) => {
    if (k < 1 || k > pts.length - 4) return false;
    const a = pts[k - 1], b = pts[k + 3], run = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    return Math.abs(b[1] - a[1]) / run < 0.105 && clearOfProps(g, pts[k][0], pts[k][2], 4);
  };
  for (let d = 0; d < 40; d++) { if (ok(i + d)) return i + d; if (d && ok(i - d)) return i - d; }
  return i;
}

/** Spawn a car on a polyline point (nudged clear of props / steep grade) facing along the line, seat + hold it. */
export function seatCar(r: Run, kind: string, pts: P3[], i: number, color?: number, o: { health?: number; exact?: boolean } = {}): Vehicle {
  const g = r.game;
  const k = o.exact ? i : clearIdx(g, pts, Math.max(1, Math.min(pts.length - 4, i)));
  const a = pts[Math.min(pts.length - 1, k)], b = pts[Math.min(pts.length - 1, k + 3)];
  dismount(g);
  const v = r.actors.spawnCar(kind, { x: a[0], z: a[2], y: a[1] + 0.2, yaw: Math.atan2(b[0] - a[0], b[2] - a[2]) }, { color, parked: true, health: o.health });
  v.input.handbrake = false;
  g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
  r.hold(v);
  return v;
}

/**
 * Stunt rig: a straight raised deck (rails both sides) running `len` m along `dir` up to a ramp whose lip is at `lip`,
 * built clear above the terrain (+`clear` m) so the run-up is flat whatever the ground does. Optional catch pad beyond.
 */
export function stuntRig(r: Run, lip: { x: number; z: number }, dir: { x: number; z: number }, len: number, o: { clear?: number; minY?: number; pad?: { from: number; to: number; w: number; drop?: number }; color?: number } = {}) {
  const g = r.game, A = r.actors;
  const l = Math.hypot(dir.x, dir.z) || 1, dx = dir.x / l, dz = dir.z / l, yaw = Math.atan2(dx, dz);
  const RL = 10, RH = 4, W = 5;
  const at = (s: number, side = 0) => ({ x: lip.x + dx * s + dz * side, z: lip.z + dz * s - dx * side });
  const hmax = (s0: number, s1: number, w: number) => {
    let h = -99;
    for (let s = s0; s <= s1; s += 4) for (const sd of [-w, 0, w]) { const p = at(s, sd); h = Math.max(h, g.city.heightAt(p.x, p.z)); }
    return h;
  };
  let deckY = Math.max(hmax(-len, 0, W) + (o.clear ?? 1.5), o.minY ?? -99);
  let padY = 0;
  if (o.pad) {
    padY = Math.max(hmax(o.pad.from, o.pad.to, o.pad.w) + 0.8, deckY - (o.pad.drop ?? 5));
    deckY = Math.max(deckY, padY + 2);
  }
  // deck: from -len to the ramp base
  const deckLen = len - RL, mid = at(-RL - deckLen / 2);
  A.spawnBox(mid.x, deckY - 0.5, mid.z, W, 0.5, deckLen / 2, yaw, 0x3b3f46);
  for (const sd of [-W - 0.25, W + 0.25]) { const p = at(-RL - deckLen / 2, sd); A.spawnBox(p.x, deckY + 0.45, p.z, 0.25, 0.45, deckLen / 2, yaw, 0xffcc00, true, 0x332200); }
  for (let s = -len + 8; s < -2; s += 24) {
    const p = at(s), gy = g.city.heightAt(p.x, p.z), hh = (deckY - 1 - gy) / 2;
    if (hh > 0.3) A.spawnBox(p.x, gy + hh, p.z, 0.6, hh, 0.6, yaw, 0x5a5f66, false);
  }
  // deck lamps (emissive heads, no real lights: 144 fps budget), alternating sides
  for (let s = -len + 14, k = 0; s < -4; s += 30, k++) {
    const sd = k % 2 ? W + 0.9 : -W - 0.9, p = at(s, sd), h = at(s, sd * 0.82);
    A.spawnBox(p.x, deckY + 3, p.z, 0.12, 3, 0.12, yaw, 0x2a2d33, false);
    A.spawnBox(h.x, deckY + 6.05, h.z, 0.7, 0.12, 0.35, yaw, 0xffffff, false, 0xffe9b0);
  }
  const base = at(-RL);
  A.spawnRamp({ x: base.x, z: base.z, y: deckY - 0.02, yaw }, W * 2, RL, RH);
  if (o.pad) {
    const pm = at((o.pad.from + o.pad.to) / 2), half = (o.pad.to - o.pad.from) / 2;
    A.spawnBox(pm.x, padY - 0.5, pm.z, o.pad.w, 0.5, half, yaw, 0x2f5a3a);
    for (let s = o.pad.from + 6; s < o.pad.to; s += 24) {
      const p = at(s), gy = g.city.heightAt(p.x, p.z), hh = (padY - 1 - gy) / 2;
      if (hh > 0.3) A.spawnBox(p.x, gy + hh, p.z, 0.8, hh, 0.8, yaw, 0x5a5f66, false);
    }
  }
  const sp = at(-len + 8), sp2 = at(-len + 20);
  return {
    deckY, padY, yaw,
    /** start polyline for seatCar (on the deck, facing the ramp) */
    start: [[sp.x, deckY, sp.z], [sp2.x, deckY, sp2.z], [at(-len + 32).x, deckY, at(-len + 32).z], [at(-len + 44).x, deckY, at(-len + 44).z]] as P3[],
    lipPt: { x: lip.x, y: deckY + RH, z: lip.z },
    /** signed distance along dir from the lip */
    along: (x: number, z: number) => (x - lip.x) * dx + (z - lip.z) * dz,
    side: (x: number, z: number) => (x - lip.x) * dz - (z - lip.z) * dx,
  };
}

/** Background: near-miss combo scoring against traffic (pass a moving car within 3.2 m at speed). Writes r.vars.nm. */
export function nearMisses(cashEach = 120): Objective {
  const seen = new WeakMap<Vehicle, number>();
  let combo = 0, comboT = 0, total = 0;
  return {
    bg: true,
    text: () => (combo > 1 && comboT > 0 ? `NEAR MISS x${combo}` : ''),
    start(r) { r.vars.nm = 0; combo = 0; comboT = 0; total = 0; },
    update(r, dt) {
      const g = r.game, pv = g.player.vehicle;
      comboT -= dt;
      if (comboT <= 0) combo = 0;
      if (!pv || Math.abs(pv.speed) < 20) return false;
      const pp = pv.position;
      for (const v of g.vehicles) {
        if (v === pv || v.destroyed) continue;
        const d = Math.hypot(v.position.x - pp.x, v.position.z - pp.z);
        if (d > 3.2 || Math.abs(v.position.y - pp.y) > 3) continue;
        if (g.time - (seen.get(v) ?? -99) < 4) continue;
        seen.set(v, g.time);
        combo = comboT > 0 ? combo + 1 : 1; comboT = 6;
        const cash = cashEach * combo;
        total += cash; r.vars.nm = (r.vars.nm ?? 0) + 1; r.vars.nmCash = total;
        (g as any).floaters?.spawn?.(combo > 1 ? `NEAR MISS x${combo}! +$${cash}` : `NEAR MISS! +$${cash}`, v.position.clone().setY(v.position.y + 2), '#ffd84a');
      }
      return false;
    },
    meter: () => (combo > 1 && comboT > 0 ? { v: comboT / 6, label: `NEAR-MISS COMBO x${combo}` } : null),
  };
}

/** Make an AI car follow a nav route (city grid + rural roads) by feeding the Driver successive goals. */
export function routeFollower(r: Run, car: () => Vehicle | null, to: { x: number; z: number }, o: { cruise?: number; aggression?: number } = {}) {
  const g = r.game, goal = new THREE.Vector3();
  let route: { x: number; y: number; z: number }[] = [], k = 0, lastMove = 0, last = new THREE.Vector3(), started = false;
  return {
    /** call every frame; returns true when the car reached `to` */
    tick(dt: number): boolean {
      const v = car();
      if (!present(v) || v.destroyed) return false;
      if (!started) {
        started = true;
        route = (g as any).ruralNav?.route?.(v.position.x, v.position.z, to.x, to.z) ?? [{ x: to.x, y: 0, z: to.z }];
        k = Math.min(route.length - 1, 25);
        goal.set(route[k].x, route[k].y, route[k].z);
        const d = r.actors.drive(v, { goal, cruise: o.cruise ?? 18, aggression: o.aggression ?? 0.3 });
        d.goal = goal;
        last.copy(v.position);
      }
      if (Math.hypot(v.position.x - goal.x, v.position.z - goal.z) < 35 && k < route.length - 1) {
        k = Math.min(route.length - 1, k + 25);
        goal.set(route[k].x, route[k].y, route[k].z);
      }
      // stuck watchdog: hop forward along the route when out of the player's sight range
      lastMove += dt;
      if (v.position.distanceTo(last) > 6) { last.copy(v.position); lastMove = 0; }
      if (lastMove > 14 && v.position.distanceTo(g.player.position) > 90 && k < route.length - 1) {
        const p = route[Math.min(route.length - 1, k)], q = route[Math.min(route.length - 1, k + 2)];
        v.body.setTranslation({ x: p.x, y: p.y + 1, z: p.z }, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        const yaw = Math.atan2(q.x - p.x, q.z - p.z);
        v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
        lastMove = 0; last.copy(v.position);
      }
      return Math.hypot(v.position.x - to.x, v.position.z - to.z) < 30;
    },
  };
}

/** Ramp-jump scorer: arms when the car passes the ramp lip moving along `dir`, measures horizontal flight to touchdown. */
export function jumpMeter(lip: { x: number; z: number }, dir: { x: number; z: number }) {
  let armed = false, flying = false, from = new THREE.Vector3(), best = 0, fallT = 0;
  return {
    get best() { return best; },
    get flying() { return flying; },
    reset() { armed = false; flying = false; fallT = 0; },
    /** returns the jump distance on touchdown, else 0 */
    tick(v: Vehicle, dt: number): number {
      const p = v.position, along = (p.x - lip.x) * dir.x + (p.z - lip.z) * dir.z;
      const vy = v.body.linvel().y;
      if (!armed && !flying && along > -1 && along < 4 && Math.abs((p.x - lip.x) * dir.z - (p.z - lip.z) * dir.x) < 6) { armed = true; from.copy(p); }
      if (armed && !flying && vy < -2) flying = true;
      if (flying) {
        fallT = vy > -0.8 ? fallT + dt : 0;
        if (fallT > 0.08) {
          const d = Math.hypot(p.x - from.x, p.z - from.z);
          armed = false; flying = false; fallT = 0;
          best = Math.max(best, d);
          return d;
        }
      }
      return 0;
    },
  };
}
