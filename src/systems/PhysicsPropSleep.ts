import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';

/**
 * [P10] Physics prop sleep - far dynamic props stop stepping.
 *
 * The dynamic-body census is small but every awake body still pays for
 * island solving, broadphase and contact iteration on every physics step,
 * even a debris bin resting 400 m away on a quiet street. This system is a
 * single throttled pass (every 0.5 s) over `game.world.bodies` that puts
 * eligible *prop* bodies to sleep and wakes them again only when the player
 * genuinely needs them awake.
 *
 * Eligibility is deliberately narrow, verified against every dynamic-body
 * source in the tree (Vehicle, Bike, Boat, Plane, PlayerHeli, Grenades,
 * Ragdoll, Destructibles debris pool):
 *
 *  - dynamic, enabled, valid bodies only - never fixed or kinematic, so the
 *    player capsule and every static collider are untouched;
 *  - never a body owned by a driven craft: the handle is excluded when it
 *    belongs to `game.vehicles`, `game.player`, the exposed
 *    `boats` / `planes` / `playerHeli` / `bikeSweepers` lists;
 *  - mass in [1, 300] kg and 1-2 colliders, all cuboid or cylinder shapes.
 *    That keeps the Destructibles debris pool (crates, bins, planks,
 *    hydrants, poles: 3-240 kg, cuboid/cylinder, one collider) while the
 *    mass/shape gates reject grenades (~0.01 kg balls), ragdoll capsules
 *    and every vehicle/boat/plane/heli (420 kg and up, or driven).
 *  - sleeping only when the player is beyond 300 m and the body has been
 *    calm (linear and angular speed below 0.5 m/s) for a full 3 s. A body
 *    that moves again resets its calm clock.
 *
 * Hysteresis: a sleeping body is only woken on proximity once the player
 * comes within 200 m, and an awake body is only re-eligible for sleep
 * beyond 300 m, so the 200-300 m band never flaps. Near misses also wake
 * at once: a bus `explosion` or `impact` within 60 m of a sleeping prop
 * wakes it before the blast / sweep code touches it. Sleeping is a pure
 * simulation skip - the body keeps its pose and its mesh keeps drawing
 * exactly as it does when the engine sleeps a resting body on its own,
 * so nothing visible changes within 200 m.
 *
 * Perf: one `world.bodies.forEach` pass every 0.5 s, counters only, no
 * per-frame work and no allocation in the hot path (the exclusion set
 * and the tracked map are rebuilt / reused at scan cadence, not per
 * frame). No draw calls, no lights, no DOM.
 */

const SCAN_INTERVAL = 0.5;
const SLEEP_DIST = 300;
const WAKE_DIST = 200;
const CALM_SPEED = 0.5;
const CALM_FOR = 3;
const WAKE_RADIUS = 60;
const MIN_MASS = 1;
const MAX_MASS = 300;

interface Entry {
  body: RAPIER.RigidBody;
  calmSince: number; // game.time when the body first went calm, -1 = not calm
  sleeping: boolean; // we put this body to sleep (vs. engine-slept)
}

export class PhysicsPropSleep implements System {
  private game: Game;
  private timer = SCAN_INTERVAL;
  private tracked = new Map<number, Entry>();
  private scans = 0;
  private lastScan = -1;
  private sleepingCount = 0;
  private awakeCount = 0;
  private candidates = 0;
  private sleptTotal = 0;
  private wokeTotal = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).physicsPropSleep = this;
    game.bus.on('explosion', (e) => this.wakeNear(e.position.x, e.position.y, e.position.z, WAKE_RADIUS));
    game.bus.on('impact', (e) => this.wakeNear(e.point.x, e.point.y, e.point.z, WAKE_RADIUS));
  }

  /** Wake any prop we slept within `radius` of a point (blast / hit). */
  private wakeNear(x: number, y: number, z: number, radius: number): void {
    const r2 = radius * radius;
    for (const entry of this.tracked.values()) {
      if (!entry.sleeping) continue;
      try {
        const t = entry.body.translation();
        const dx = t.x - x, dy = t.y - y, dz = t.z - z;
        if (dx * dx + dy * dy + dz * dz <= r2) {
          entry.body.wakeUp();
          entry.sleeping = false;
          entry.calmSince = -1;
          this.wokeTotal++;
        }
      } catch { /* stale handle: pruned on the next scan */ }
    }
  }

  /** Handles of every driven-craft body - these are never props. */
  private collectExcluded(): Set<number> {
    const out = new Set<number>();
    const add = (b: unknown) => {
      const body = (b as { body?: RAPIER.RigidBody } | null)?.body ?? (b as RAPIER.RigidBody | null);
      if (body && typeof body.handle === 'number') out.add(body.handle);
    };
    try {
      for (const v of this.game.vehicles ?? []) add(v);
      if (this.game.player) add(this.game.player);
      const boats: any[] = (this.game as any).boats?.boats;
      if (Array.isArray(boats)) for (const b of boats) add(b);
      const planes: any[] = (this.game as any).planes?.planes;
      if (Array.isArray(planes)) for (const p of planes) add(p);
      const heli: any = (this.game as any).playerHeli;
      if (heli) add(heli);
      const sweepers: any[] = (this.game as any).bikeSweepers;
      if (Array.isArray(sweepers)) for (const s of sweepers) add(s);
    } catch { /* lists are optional / may be mid-construction */ }
    return out;
  }

  /** Prop shape test: light body made only of cuboid / cylinder colliders. */
  private isPropBody(body: RAPIER.RigidBody, excluded: Set<number>): boolean {
    try {
      if (excluded.has(body.handle)) return false;
      if (!body.isValid() || !body.isEnabled() || !body.isDynamic()) return false;
      const m = body.mass();
      if (!(m >= MIN_MASS && m <= MAX_MASS)) return false;
      const n = body.numColliders();
      if (n < 1 || n > 2) return false;
      for (let i = 0; i < n; i++) {
        const t = body.collider(i).shape.type;
        if (t !== RAPIER.ShapeType.Cuboid && t !== RAPIER.ShapeType.Cylinder) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private scan(): void {
    const now = this.game.time;
    const player = this.game.player;
    if (!player || !this.game.world) return;
    const px = player.position.x;
    const pz = player.position.z;
    const excluded = this.collectExcluded();
    const seen = new Set<number>();
    let sleeping = 0, awake = 0, candidates = 0;

    this.game.world.bodies.forEach((body) => {
      if (!this.isPropBody(body, excluded)) return;
      seen.add(body.handle);
      candidates++;
      const t = body.translation();
      const dx = t.x - px, dz = t.z - pz;
      const dist2 = dx * dx + dz * dz;
      let entry = this.tracked.get(body.handle);
      if (!entry) {
        entry = { body, calmSince: -1, sleeping: false };
        this.tracked.set(body.handle, entry);
      }
      let isSleeping = false;
      try { isSleeping = body.isSleeping(); } catch { /* keep tracked state */ }
      if (isSleeping) {
        if (!entry.sleeping) entry.sleeping = true; // engine-slept prop: adopt it
        if (dist2 <= WAKE_DIST * WAKE_DIST) {
          try { body.wakeUp(); entry.sleeping = false; entry.calmSince = -1; this.wokeTotal++; } catch { /* stale */ }
        }
        sleeping++;
        return;
      }
      // Awake prop: proximity wins over calm - never sleep near the player.
      if (dist2 <= SLEEP_DIST * SLEEP_DIST) {
        entry.calmSince = -1;
        awake++;
        return;
      }
      const lv = body.linvel();
      const av = body.angvel();
      const speed = Math.hypot(lv.x, lv.y, lv.z);
      const spin = Math.hypot(av.x, av.y, av.z);
      if (speed < CALM_SPEED && spin < CALM_SPEED) {
        if (entry.calmSince < 0) entry.calmSince = now;
        else if (now - entry.calmSince >= CALM_FOR) {
          try {
            body.sleep();
            entry.sleeping = true;
            entry.calmSince = -1;
            this.sleptTotal++;
            sleeping++;
            return;
          } catch { /* fall through and count as awake */ }
        }
      } else {
        entry.calmSince = -1;
      }
      awake++;
    });

    // Drop entries for bodies removed from the world (debris pool recycles
    // and grenades / ragdolls despawn). Map iteration is at scan cadence.
    for (const [handle, entry] of this.tracked) {
      if (!seen.has(handle)) {
        let dead = true;
        try { dead = !entry.body.isValid(); } catch { /* dead */ }
        if (dead) this.tracked.delete(handle);
        else if (entry.sleeping) sleeping++;
      }
    }

    this.candidates = candidates;
    this.sleepingCount = sleeping;
    this.awakeCount = awake;
    this.scans++;
    this.lastScan = now;
  }

  update(dt: number): void {
    this.timer += dt;
    if (this.timer < SCAN_INTERVAL) return;
    this.timer = 0;
    try { this.scan(); } catch { /* physics pass must never kill the frame */ }
  }

  debug(): { active: boolean; visible: boolean; sleeping: number; awake: number; candidates: number; tracked: number; slept: number; woke: number; scans: number } {
    return {
      active: this.scans > 0,
      visible: this.scans > 0,
      sleeping: this.sleepingCount,
      awake: this.awakeCount,
      candidates: this.candidates,
      tracked: this.tracked.size,
      slept: this.sleptTotal,
      woke: this.wokeTotal,
      scans: this.scans,
    };
  }
}
