import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Ped } from '../ai/PedTypes';
import type { CharacterModel, Look, LookKind } from '../entities/CharacterModel';

/**
 * S724 [P] Ped Pool Diet - reuse, do not respawn.
 *
 * Pedestrians already recycles CharacterModels through its own pools
 * (takeModel / release), but every activate() re-rolls a fresh look, so a
 * reused body is a different person. This overlay makes reuse real:
 *
 *  1. RETIRE - once per second, a plain idle walker past 300 m from the
 *     CAMERA is released early (before Pedestrians' 200 m player-despawn
 *     would get it) via its public release(), and its last look is saved.
 *     Distance is measured from the camera, not the player, for the same
 *     reason CrowdIdleDiet does: peds despawn 200 m from the player, so a
 *     player-distance threshold past 200 m would never fire; the camera can
 *     be 300 m+ away in showreel / autopilot shots, which is exactly when
 *     a far ped should be retired instead of simulated.
 *  2. CACHE - retired models keep their last Look in a single bounded
 *     cache (at most 20). Looks are also harvested from Pedestrians' own
 *     pools, so models it released itself keep their last look too.
 *  3. RESTORE - a ped spawned within 120 m of the player whose model is in
 *     the cache gets its saved look re-applied (same kind only), instead of
 *     the fresh randomLook activate() just rolled. No new CharacterModel
 *     is ever constructed here: takeModel() only builds when every pool is
 *     empty, and a warmed cache keeps pools stocked with ready bodies.
 *
 * PedFarDiet owns the LOD tiers (200/150 m, 350/300 m, lodFixed); this
 * system never sets lodFixed - it only clears it before a release so a
 * dieted model cannot leak its far LOD into its next life (PedFarDiet
 * does the same on its own release sweep). Its debug() is consulted once
 * per pass as a liveness signal, not re-implemented.
 *
 * Never retired / restored: cops, anyone mid-activity (act !== 'none'),
 * held / dancing / group / follower peds, fleeing / tumbling / down /
 * getting-up / dead peds, interior staff and countryside peds, and
 * anything within 45 m of the player.
 *
 * One 1 Hz scan over the live ped list plus a pool harvest. No scene
 * objects, no DOM, no lights, no per-frame work, no allocation in the
 * hot path (the only Map/Set churn is the bounded cache itself).
 */

const PASS_S = 1;
const RETIRE_ON = 300; // camera distance that retires an idle far ped
const NEAR_PLAYER = 45; // never retired, whatever the camera does
const RESTORE_R = 120; // respawns within this player distance get their last look
const POOL_MAX = 20; // cached looks, oldest evicted first

interface CacheEntry {
  look: Look;
  kind: LookKind;
  defId: string;
}

/** The slice of Pedestrians this system relies on (all public members). */
type PedSys = {
  peds: Ped[];
  pools: Map<string, CharacterModel[]>;
  release: (i: number) => void;
};

export class PedPoolDiet implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private camPos = new THREE.Vector3();
  private cache = new Map<CharacterModel, CacheEntry>(); // insertion-ordered: oldest first
  private seen = new Set<Ped>(); // peds we already attempted a restore on
  private retired = 0;
  private restored = 0;
  private pooled = 0;
  private near = 0;
  private total = 0;
  private passes = 0;
  private farDietActive = false;

  constructor(public game: Game) {
    (game as any).pedPoolDiet = this;
  }

  dispose() {
    this.cache.clear();
    this.seen.clear();
    delete (this.game as any).pedPoolDiet;
  }

  /** plain, unattached walker: safe to retire early and safe to re-skin */
  private isPlain(p: Ped): boolean {
    if (p.kind === 'police' || p.act !== 'none' || p.hold || p.group || p.mode === 'follow') return false;
    if (p.room >= 0 || p.home || p.model.dancing) return false;
    return p.state === 'walk' || p.state === 'idle';
  }

  private saveLook(model: CharacterModel, kind: LookKind) {
    if (!model.ready || !model.look || !model.def.zoned) return;
    this.cache.set(model, { look: model.look, kind, defId: model.def.id });
    while (this.cache.size > POOL_MAX) {
      const first = this.cache.keys().next().value;
      if (!first) break;
      this.cache.delete(first);
    }
  }

  private pass() {
    this.passes++;
    const ps = (this.game as any).pedestrians as PedSys | undefined;
    const peds = ps?.peds;
    if (!ps || !peds || typeof ps.release !== 'function' || !ps.pools) {
      this.total = this.near = 0;
      this.cache.clear();
      this.seen.clear();
      return;
    }
    // Liveness only: PedFarDiet decides LOD, this system never duplicates it.
    this.farDietActive = false;
    try { this.farDietActive = (this.game as any).pedFarDiet?.debug?.()?.active === true; } catch { /* diet absent */ }

    this.game.gfx.camera.getWorldPosition(this.camPos);
    const pp = this.game.player.position;
    this.total = peds.length;
    this.near = 0;

    // 1) Retire idle far peds (backwards: release() splices the list).
    for (let i = peds.length - 1; i >= 0; i--) {
      const p = peds[i];
      const dxc = p.position.x - this.camPos.x, dzc = p.position.z - this.camPos.z;
      if (dxc * dxc + dzc * dzc <= RETIRE_ON * RETIRE_ON) continue;
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      if (dxp * dxp + dzp * dzp <= NEAR_PLAYER * NEAR_PLAYER) continue;
      if (!this.isPlain(p)) continue;
      const model = p.model;
      model.lodFixed = null; // do not leak PedFarDiet's far LOD into the next life
      this.saveLook(model, p.kind);
      try { ps.release(i); this.retired++; } catch { /* a diet must never break the crowd */ }
    }

    // 2) Restore last looks on fresh spawns near the player.
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      if (dxp * dxp + dzp * dzp <= RESTORE_R * RESTORE_R) this.near++;
      if (this.seen.has(p)) continue;
      const entry = this.cache.get(p.model);
      if (!entry) continue;
      if (dxp * dxp + dzp * dzp > RESTORE_R * RESTORE_R || !this.isPlain(p)) continue;
      if (entry.kind !== p.kind || entry.defId !== p.defId) { this.seen.add(p); continue; }
      if (!p.model.ready || !p.model.def.zoned || p.model.look === entry.look) { this.cache.delete(p.model); continue; }
      this.seen.add(p);
      this.cache.delete(p.model); // consumed: live again, re-harvested if released
      try { p.model.applyLook(entry.look); this.restored++; } catch { /* look restore is best-effort */ }
    }

    // 3) Harvest last looks from Pedestrians' own pools (models it released
    //    itself), so their next spawn can also come back as themselves.
    for (const arr of ps.pools.values()) {
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        if (this.cache.has(m) || !m.ready || !m.look || !m.def.zoned) continue;
        this.saveLook(m, 'casual'); // kind unknown here; restore gate requires a kind match
      }
    }
    this.pooled = this.cache.size;

    // Prune restore attempts for peds that are gone.
    for (const p of this.seen) if (!p.alive) this.seen.delete(p);
  }

  update(dt: number) {
    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = PASS_S;
    try { this.pass(); } catch { /* a diet must never break the crowd */ }
  }

  debug() {
    return {
      active: this.total > 0,
      visible: this.near > 0,
      total: this.total,
      near: this.near,
      pooled: this.pooled,
      retired: this.retired,
      restored: this.restored,
      farDietActive: this.farDietActive,
      passes: this.passes,
    };
  }
}
