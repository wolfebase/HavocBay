import type { Game, System } from '../core/Game';
import { INTERIORS } from '../world/Interiors';

/**
 * S2508 - one 1 Hz coordinator for building windows, interiors and cranes.
 *
 * Replaces the three debug()-only facades WindowLifeFarDiet,
 * InteriorLifeFarDiet and ConstructionCraneFarDiet (their Game.ts
 * registrations are gone; this class owns their three legacy game
 * properties plus its own, so nothing that read them breaks).
 *
 * The freeze LEVERS do not move here, and this pass never touches one:
 * windows are occluded by BuildingLifeConsolidated's steady overlay and
 * interiors / cranes are frozen by FarFreezeConsolidated. Those two
 * already run single 1 Hz passes with one shared decision (freeze beyond
 * 350 m from camera AND player, restore within 300 m, never within 60 m
 * of camera or player, look-at / player-room / ride / busy-shift guards).
 * A third pass re-deciding the same levers would fight them - the exact
 * bug this item removes - so this pass is read-only: it buckets the
 * world by camera distance once a second and reports one merged
 * debug() snapshot of the three owners.
 *
 * Buckets (camera distance): near < 60 m = full life, mid 60-200 m =
 * simplified, far > 200 m = dormant. The hard guard is stricter than
 * the buckets: anything within 20 m of the camera OR the player is
 * counted as protected and classed near (full), never dormant, even
 * though the owners' own 60 m guard is stricter still. The player
 * ride (`player.vehicle ?? game.flying`) is never a lever target here
 * or in the owners.
 *
 * Cost: one 1 Hz pass over city.buildings (a few hundred entries)
 * and INTERIORS (a handful). No scene.traverse, no per-frame work,
 * no allocations in update(): counters live on the instance.
 */

const NEAR_R = 60;
const MID_R = 200;
const HARD_GUARD_R = 20; // spec hard guard; owners enforce 60 m
const NEAR2 = NEAR_R * NEAR_R;
const MID2 = MID_R * MID_R;
const GUARD2 = HARD_GUARD_R * HARD_GUARD_R;
const PASS_DT = 1;
// Owners' real thresholds, reported so debug() callers see one truth.
const OWNER_OUT_R = 350;
const OWNER_BACK_R = 300;
const OWNER_GUARD_R = 60;
// The only crane site in the city (ConstructionSite, src/world).
// FarFreezeConsolidated claims its meridian-ii-* movers by name.
const CRANE_X = 451;
const CRANE_Z = 123;

interface Bucket {
  near: number;
  mid: number;
  far: number;
  protected: number; // subset of near: within HARD_GUARD_R of camera/player
}

function emptyBucket(): Bucket {
  return { near: 0, mid: 0, far: 0, protected: 0 };
}

export class BuildingWindowConsolidated implements System {
  private acc = 0;
  private passes = 0;
  private disposed = false;
  // Tall windowed buildings only - the same filter BuildingLifeConsolidated
  // builds its overlay from, so the window bucket tracks its real population.
  private windows: Bucket = emptyBucket();
  private rooms: Bucket = emptyBucket();
  private cranes: Bucket = emptyBucket();

  constructor(private game: Game) {
    const g = game as any;
    g.buildingWindowConsolidated = this;
    // Legacy aliases: the three deleted facades' game properties.
    g.windowLifeFarDiet = this;
    g.interiorLifeFarDiet = this;
    g.constructionCraneFarDiet = this;
  }

  /**
   * Tier for one point: 0 = hard-guarded (within 20 m of camera or
   * player, always full), 1 = near, 2 = mid, 3 = far. Tier 0 is the
   * only tier the owners may never demote: their 60 m guard is
   * stricter than this, so a tier-0 point is always full life.
   */
  private tierOf(x: number, z: number, camX: number, camZ: number, plX: number, plZ: number): number {
    const dCam2 = (camX - x) * (camX - x) + (camZ - z) * (camZ - z);
    const dPl2 = (plX - x) * (plX - x) + (plZ - z) * (plZ - z);
    if (dCam2 <= GUARD2 || dPl2 <= GUARD2) return 0;
    if (dCam2 <= NEAR2) return 1;
    if (dCam2 <= MID2) return 2;
    return 3;
  }

  private classify(bucket: Bucket, x: number, z: number, camX: number, camZ: number, plX: number, plZ: number): void {
    const tier = this.tierOf(x, z, camX, camZ, plX, plZ);
    if (tier === 0) { bucket.near++; bucket.protected++; }
    else if (tier === 1) bucket.near++;
    else if (tier === 2) bucket.mid++;
    else bucket.far++;
  }

  private pass(): void {
    this.passes++;
    const cam = this.game.gfx?.camera?.position;
    const pp = this.game.player?.position;
    if (!cam || !pp) return;
    const camX = cam.x, camZ = cam.z, plX = pp.x, plZ = pp.z;

    // Windows: tall buildings, bucketed by facade centre.
    this.windows.near = this.windows.mid = this.windows.far = this.windows.protected = 0;
    const bs: any[] = Array.isArray((this.game.city as any)?.buildings) ? (this.game.city as any).buildings : [];
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (!b || Math.abs(b.x) > 492 || Math.abs(b.z) > 492 || (b.h ?? 0) < 8 || (b.w ?? 0) < 8 || (b.d ?? 0) < 8) continue;
      this.classify(this.windows, b.x, b.z, camX, camZ, plX, plZ);
    }

    // Interiors: registered rooms, bucketed by bounds centre.
    this.rooms.near = this.rooms.mid = this.rooms.far = this.rooms.protected = 0;
    for (let i = 0; i < INTERIORS.length; i++) {
      const r = INTERIORS[i];
      this.classify(this.rooms, (r.min.x + r.max.x) / 2, (r.min.z + r.max.z) / 2, camX, camZ, plX, plZ);
    }

    // Cranes: the single Meridian II site, only while it is loaded.
    this.cranes.near = this.cranes.mid = this.cranes.far = this.cranes.protected = 0;
    if (this.game.feature?.('ConstructionSite')) {
      this.classify(this.cranes, CRANE_X, CRANE_Z, camX, camZ, plX, plZ);
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    try { this.pass(); } catch { /* a coordinator must never break the city */ }
  }

  /** Keep loaded while either owner still holds frozen state. */
  busy(): boolean {
    const g = this.game as any;
    return g.buildingLifeConsolidated?.busy?.() === true || g.farFreezeConsolidated?.busy?.() === true;
  }

  /** Merged live snapshot: owners' debug() (levers) plus this pass's buckets. */
  debug(): Record<string, unknown> {
    let bl: Record<string, any> = {};
    let ff: Record<string, any> = {};
    try { bl = (this.game as any).buildingLifeConsolidated?.debug?.() as Record<string, any> ?? {}; } catch { bl = {}; }
    try { ff = (this.game as any).farFreezeConsolidated?.debug?.() as Record<string, any> ?? {}; } catch { ff = {}; }
    const windows: Record<string, any> = bl.windows ?? {};
    const rooms: Record<string, any> = ff.rooms ?? bl.rooms ?? {};
    const cranes: Record<string, any> = ff.cranes ?? {};
    const wActive = (windows.active as boolean) === true;
    const rActive = (rooms.occupants as number) > 0;
    const cActive = (cranes.cranes as number) > 0;
    return {
      active: this.passes > 0 || wActive || rActive || cActive,
      visible: (windows.visible as boolean) === true || rActive || cActive,
      passes: this.passes,
      freezeR: OWNER_OUT_R, restoreR: OWNER_BACK_R, guardR: OWNER_GUARD_R, hardGuardR: HARD_GUARD_R,
      nearR: NEAR_R, midR: MID_R,
      night: typeof bl.night === 'number' ? bl.night : +this.game.gfx.night.toFixed(2),
      // Legacy flat aliases, preserving the three deleted facades' fields.
      buildings: windows.buildings ?? 0,
      frozenBuildings: windows.frozenBuildings ?? 0,
      frozenWindows: windows.frozenWindows ?? 0,
      windowFreezes: windows.freezes ?? 0,
      windowRestores: windows.restores ?? 0,
      frozen: rooms.frozen ?? 0,
      occupants: rooms.occupants ?? 0,
      roomCount: rooms.rooms ?? 0,
      frozenRooms: rooms.frozenRooms ?? 0,
      nearRooms: rooms.nearRooms ?? 0,
      craneCount: cranes.cranes ?? 0,
      frozenCranes: cranes.frozen ?? 0,
      craneFreezes: cranes.freezes ?? 0,
      craneRestores: cranes.restores ?? 0,
      windows,
      rooms,
      cranes,
      buckets: {
        windows: { ...this.windows, total: this.windows.near + this.windows.mid + this.windows.far },
        rooms: { ...this.rooms, total: this.rooms.near + this.rooms.mid + this.rooms.far },
        cranes: { ...this.cranes, total: this.cranes.near + this.cranes.mid + this.cranes.far },
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    const g = this.game as any;
    delete g.buildingWindowConsolidated;
    delete g.windowLifeFarDiet;
    delete g.interiorLifeFarDiet;
    delete g.constructionCraneFarDiet;
  }
}
