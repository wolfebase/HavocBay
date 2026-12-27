import * as THREE from 'three';
import { Craft as HeliCraft } from '../entities/PlayerHeli';
import type { Game } from '../core/Game';
import { Plane } from '../entities/Plane';
import type { PlaneId, Livery } from '../entities/PlaneModels';
import { Boat, BOAT_DEFS, SEA_Y, bestYaw, seaDepth } from '../entities/Boat';
import type { Vec } from './Geo';

/** Accessors for the craft systems (all optional: missions must degrade gracefully if a system is missing). */
export const planesSys = (g: Game): any => (g as any).planes;
export const boatsSys = (g: Game): any => (g as any).boats;
export const heliSys = (g: Game): any => (g as any).playerHeli;
export const chute = (g: Game): any => (g as any).parachute;
export const playerPlane = (g: Game): Plane | null => planesSys(g)?.flying ?? null;
export const playerBoat = (g: Game): Boat | null => boatsSys(g)?.active ?? null;
export const playerHeliCraft = (g: Game): any => heliSys(g)?.flying ?? null;
/** a plane that can still fly (not wrecked / respawning) */
export const planeOk = (p: Plane | null | undefined): p is Plane => !!p && p.state === 'parked' && p.health > 0;
export const boatOk = (b: Boat | null | undefined): b is Boat => !!b && !b.wreck && b.health > 0;

/** Height above ground / water of a world point. */
export function agl(g: Game, x: number, y: number, z: number): number {
  const c = g.city;
  return y - Math.max(c.heightAt(x, z), c.isWater(x, z) ? SEA_Y : -99);
}

/** Position of whatever the player is in / on (plane, boat, heli, car) or on foot. */
export function playerPos(g: Game): THREE.Vector3 {
  return playerPlane(g)?.position ?? playerBoat(g)?.position ?? playerHeliCraft(g)?.position ?? g.player.position;
}

/** First open-water spot at x scanning south from z0 with at least `depth` m of water. */
export function waterSpot(g: Game, x: number, z0: number, depth = 2.4): THREE.Vector3 | null {
  for (let z = z0; z < z0 + 600; z += 3) if (g.city.isWater(x, z) && seaDepth(x, z) >= depth) return new THREE.Vector3(x, SEA_Y, z);
  return null;
}

/** Snap a planned sea point onto real open water (scan outward in z, then x). */
export function seaPoint(g: Game, p: Vec, depth = 3): Vec {
  if (seaDepth(p.x, p.z) >= depth) return p;
  for (let r = 6; r < 300; r += 6) for (const [dx, dz] of [[0, r], [0, -r], [r, 0], [-r, 0]]) if (seaDepth(p.x + dx, p.z + dz) >= depth) return { x: p.x + dx, z: p.z + dz };
  return p;
}

/** Put the player in the pilot seat of a plane (used for checkpoint restores). */
export function seatPlane(g: Game, c: Plane) {
  const p = g.player;
  if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
  if (boatsSys(g)?.active) boatsSys(g).exit(false);
  const ps = planesSys(g);
  if (ps?.flying && ps.flying !== c) ps.exit(ps.flying, true);
  if (ps && ps.flying !== c) ps.enter(c);
}

/** Put the player at the helm of a boat. */
export function seatBoat(g: Game, b: Boat) {
  const p = g.player;
  if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
  const bs = boatsSys(g);
  if (bs && bs.active !== b) { if (bs.active) bs.exit(false); bs.enter(b); }
}

/**
 * Mission-owned planes and boats: spawned into the craft systems (so the player can fly / drive them normally) and
 * removed again on cleanup (unless the player is aboard).
 */
export class CraftKeeper {
  planes: Plane[] = [];
  boats: Boat[] = [];
  helis: HeliCraft[] = [];
  constructor(private game: Game) {}

  /**
   * A parked helicopter for a mission at a pad: ADOPTS a parked craft already within 12 m (health restored, stays in
   * the world afterwards), else spawns a mission-owned one (removed on cleanup unless the player is flying it).
   */
  heli(at: { x: number; y: number; z: number; yaw?: number }): HeliCraft | null {
    const hs = heliSys(this.game);
    if (!hs) return null;
    for (const c of hs.crafts as HeliCraft[]) {
      if (c.state === 'parked' && hs.flying !== c && Math.hypot(c.position.x - at.x, c.position.z - at.z) < 12) { c.health = c.maxHealth; return c; }
    }
    const c = new HeliCraft(this.game, new THREE.Vector3(at.x, at.y + 1.95, at.z), at.yaw ?? Math.PI / 2);
    hs.crafts.push(c);
    this.helis.push(c);
    return c;
  }

  /** An existing flyable plane of this type near `near`, else spawn one there. */
  plane(id: PlaneId, at: { x: number; z: number; yaw?: number }, livery: Livery = 'red', reuse = true): Plane | null {
    const g = this.game, ps = planesSys(g);
    if (!ps) return null;
    if (reuse) {
      const found = (ps.planes as Plane[]).filter((p) => p.def.id === id && planeOk(p) && ps.flying !== p && p.position.distanceTo(new THREE.Vector3(at.x, p.position.y, at.z)) < 60);
      if (found.length) return found[0];
    }
    const y = id === 'pelican' ? SEA_Y : g.city.heightAt(at.x, at.z);
    const c = new Plane(g, id, new THREE.Vector3(at.x, y, at.z), at.yaw ?? Math.PI, livery);
    ps.planes.push(c);
    this.planes.push(c);
    return c;
  }

  /** Spawn a boat on open water near (x, z). ai: follow these points (police / rivals). adopt: reuse an idle boat of
   *  this type already within 12 m (health restored, not removed on cleanup) instead of stacking a second one. */
  boat(defId: string, x: number, z: number, yaw?: number, ai?: Vec[], adopt = false): Boat | null {
    const g = this.game, bs = boatsSys(g);
    const def = BOAT_DEFS.find((d) => d.id === defId) ?? BOAT_DEFS[0];
    if (!bs) return null;
    if (adopt) {
      for (const b of bs.boats as Boat[]) {
        if (b.def.id === def.id && boatOk(b) && !b.driver && bs.active !== b && Math.hypot(b.position.x - x, b.position.z - z) < 12) { b.health = b.maxHealth; return b; }
      }
    }
    const p = waterSpot(g, x, z, 2.4) ?? new THREE.Vector3(x, SEA_Y, z);
    const b = new Boat(g, def, p, yaw ?? bestYaw(p.x, p.z));
    if (ai?.length) { b.driver = 'ai'; b.ai = { pts: ai.map((q) => new THREE.Vector2(q.x, q.z)), i: 0 }; }
    bs.boats.push(b);
    this.boats.push(b);
    return b;
  }

  /** Steer an AI boat straight at a moving point. */
  chase(b: Boat, x: number, z: number) {
    if (!boatOk(b)) return;
    b.driver = 'ai';
    if (!b.ai) b.ai = { pts: [new THREE.Vector2(x, z)], i: 0 };
    b.ai.pts.length = 1; b.ai.pts[0].set(x, z); b.ai.i = 0;
  }

  clear() {
    const g = this.game, ps = planesSys(g), bs = boatsSys(g);
    for (const c of this.planes) {
      if (ps?.flying === c) continue; // player still flying it: it becomes a normal world plane
      const i = ps?.planes.indexOf(c) ?? -1;
      if (i >= 0) ps.planes.splice(i, 1);
      try { c.dispose(); } catch { /* already gone */ }
    }
    for (const b of this.boats) {
      if (bs?.active === b) continue;
      const i = bs?.boats.indexOf(b) ?? -1;
      if (i >= 0) bs.boats.splice(i, 1);
      const loops = bs?.loops as Map<Boat, any> | undefined;
      loops?.get(b)?.stop?.(); loops?.delete(b);
      try { b.dispose(); } catch { /* already gone */ }
    }
    const hs = heliSys(g);
    for (const c of this.helis) {
      if (hs?.flying === c) continue;
      const i = hs?.crafts.indexOf(c) ?? -1;
      if (i >= 0) hs.crafts.splice(i, 1);
      try { c.dispose(); } catch { /* already gone */ }
    }
    this.planes.length = 0; this.boats.length = 0; this.helis.length = 0;
  }
}

/** What the player was in at a checkpoint, so a retry can put them back (mid-air planes keep their speed). */
export interface CraftSnap { kind: 'foot' | 'car' | 'plane' | 'boat' | 'heli'; id: string; x: number; y: number; z: number; yaw: number; speed: number; livery?: string }

export function snapCraft(g: Game): CraftSnap {
  const pl = playerPlane(g), bt = playerBoat(g), v = g.player.vehicle;
  if (pl) return { kind: 'plane', id: pl.def.id, x: pl.position.x, y: pl.position.y, z: pl.position.z, yaw: pl.yaw, speed: Math.max(pl.speed, pl.grounded ? 0 : pl.def.vs * 1.3), livery: pl.livery };
  const hc = playerHeliCraft(g);
  if (hc) return { kind: 'heli', id: '', x: hc.position.x, y: hc.position.y, z: hc.position.z, yaw: 0, speed: 0 };
  if (bt) return { kind: 'boat', id: bt.def.id, x: bt.position.x, y: bt.position.y, z: bt.position.z, yaw: bt.yaw, speed: 0 };
  const p = g.player.position;
  if (v) return { kind: 'car', id: v.kind, x: v.position.x, y: v.position.y, z: v.position.z, yaw: v.yaw, speed: 0 };
  return { kind: 'foot', id: '', x: p.x, y: p.y, z: p.z, yaw: 0, speed: 0 };
}

/** Rebuild a snapshot: spawns a fresh mission-owned plane / boat (or car via spawnCar) and seats the player. */
export function restoreCraft(g: Game, keep: CraftKeeper, s: CraftSnap, spawnCar: (kind: string, x: number, z: number, yaw: number, y: number) => any): any {
  const p = g.player;
  if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
  if (s.kind === 'plane') {
    const c = keep.plane(s.id as PlaneId, { x: s.x, z: s.z, yaw: s.yaw }, (s.livery as Livery) ?? 'red', false);
    if (!c) return null;
    const ground = g.city.heightAt(s.x, s.z);
    if (s.y - ground > 6) {
      c.body.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
      c.body.setLinvel({ x: Math.sin(s.yaw) * s.speed, y: 0, z: Math.cos(s.yaw) * s.speed }, true);
      c.throttle = 1;
    }
    seatPlane(g, c);
    return c;
  }
  if (s.kind === 'boat') { const b = keep.boat(s.id, s.x, s.z, s.yaw); if (b) seatBoat(g, b); return b; }
  if (s.kind === 'car') return spawnCar(s.id, s.x, s.z, s.yaw, s.y);
  if (s.kind === 'heli') { // mid-air helicopters are not rebuilt: on foot on the ground below (the mission's restore re-seats)
    p.teleport(new THREE.Vector3(s.x, Math.max(g.city.heightAt(s.x, s.z), 0) + 0.5, s.z));
    return null;
  }
  p.teleport(new THREE.Vector3(s.x, s.y + 0.3, s.z));
  return null;
}

/** Get the player out of whatever they are in (car / plane / boat), on foot where they stand. */
export function dismount(g: Game) {
  const p = g.player;
  if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
  const ps = planesSys(g);
  if (ps?.flying) ps.exit(ps.flying, true);
  if (boatsSys(g)?.active) boatsSys(g).exit(false);
  const hs = heliSys(g);
  if (hs?.flying) hs.exit?.(true);
}

/** Seat the player in a parked helicopter (PlayerHeliSystem.enter is private: same effect as pressing F beside it). */
export function seatHeli(g: Game, c: HeliCraft) {
  dismount(g);
  const hs = heliSys(g);
  if (!hs || c.state !== 'parked') return;
  hs.enter(c);
}
