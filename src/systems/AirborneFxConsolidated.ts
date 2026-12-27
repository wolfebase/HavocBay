import type { Game, System } from '../core/Game';

/**
 * S2515 - one 1 Hz coordinator for emergency vehicles, the blimp and
 * helicopters, replacing the three debug-only facades EmergencyFarDiet,
 * BlimpFarDiet and HelicopterFarDiet (grep-verified: only
 * EmergencyFarDiet still had a Game.ts registration - removed; Blimp
 * and Helicopter had none. No streamer-manifest entry existed for
 * any of them. This class owns their three legacy game properties
 * plus its own, so nothing that read them breaks).
 *
 * The freeze LEVERS do not move here, and this pass never touches one:
 * emergency cars are held by EmergencyPursuitConsolidated (siren muting
 * by FarFreezeConsolidated), the blimp by AirAndCraneConsolidated and
 * heli rotors / searchlight beams by AirRotorConsolidated. Those three
 * already run single 1 Hz passes on one shared decision - freeze beyond
 * 350 m, restore within 300 m (50 m hysteresis), never within 60 m of
 * the camera, the player or the ride. A fourth pass re-deciding the
 * same levers at 60/200 m would fight them, the exact bug this item
 * removes - so this pass is read-only: it buckets the three populations
 * by distance once a second and reports one merged debug() snapshot.
 *
 * Buckets (camera distance): near < 60 m = full, mid 60-200 m =
 * simplified, far > 200 m = dormant. The hard guard is stricter than
 * the buckets: anything within 20 m of the camera, the player OR the
 * ride (`player.vehicle ?? game.flying`) is counted as protected and
 * classed near, never dormant, even though the owners' own 60 m guard
 * is stricter still. The ride itself is never a lever target here or
 * in the owners.
 *
 * Cost: one 1 Hz pass over game.vehicles (already in memory) plus the
 * handful of heli / blimp sources. No scene.traverse, no per-frame
 * work, no allocations in update(): counters live on the instance.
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

interface Bucket {
  near: number;
  mid: number;
  far: number;
  protected: number; // subset of near: within HARD_GUARD_R of camera/player/ride
}

function emptyBucket(): Bucket {
  return { near: 0, mid: 0, far: 0, protected: 0 };
}

type PosLike = { x: number; y?: number; z: number } | undefined | null;

export class AirborneFxConsolidated implements System {
  private acc = 0;
  private passes = 0;
  private disposed = false;
  private emergency: Bucket = emptyBucket();
  private blimps: Bucket = emptyBucket();
  private helis: Bucket = emptyBucket();

  constructor(private game: Game) {
    const g = game as any;
    g.airborneFxConsolidated = this;
    // Legacy aliases: the three deleted facades' game properties.
    g.emergencyFarDiet = this;
    g.blimpFarDiet = this;
    g.helicopterFarDiet = this;
  }

  /**
   * Tier for one point: 0 = hard-guarded (within 20 m of camera, player
   * or ride, always full), 1 = near, 2 = mid, 3 = far. Tier 0 is the
   * only tier the owners may never demote: their 60 m guard is stricter.
   */
  private tierOf(x: number, z: number, camX: number, camZ: number, plX: number, plZ: number, rideX: number, rideZ: number, hasRide: boolean): number {
    const dCam2 = (camX - x) * (camX - x) + (camZ - z) * (camZ - z);
    const dPl2 = (plX - x) * (plX - x) + (plZ - z) * (plZ - z);
    if (dCam2 <= GUARD2 || dPl2 <= GUARD2) return 0;
    if (hasRide) {
      const dRide2 = (rideX - x) * (rideX - x) + (rideZ - z) * (rideZ - z);
      if (dRide2 <= GUARD2) return 0;
    }
    if (dCam2 <= NEAR2) return 1;
    if (dCam2 <= MID2) return 2;
    return 3;
  }

  private classify(bucket: Bucket, x: number, z: number, camX: number, camZ: number, plX: number, plZ: number, rideX: number, rideZ: number, hasRide: boolean): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const tier = this.tierOf(x, z, camX, camZ, plX, plZ, rideX, rideZ, hasRide);
    if (tier === 0) { bucket.near++; bucket.protected++; }
    else if (tier === 1) bucket.near++;
    else if (tier === 2) bucket.mid++;
    else bucket.far++;
  }

  private reset(bucket: Bucket): void {
    bucket.near = 0; bucket.mid = 0; bucket.far = 0; bucket.protected = 0;
  }

  /** Ride position, same resolution as the owners: vehicle, then flying craft. */
  private ridePos(): PosLike {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    return pos && Number.isFinite(pos.x) && Number.isFinite(pos.z) ? pos : undefined;
  }

  private pass(): void {
    this.passes++;
    const cam = this.game.gfx?.camera?.position;
    const pp = this.game.player?.position;
    if (!cam || !pp) return;
    const camX = cam.x, camZ = cam.z, plX = pp.x, plZ = pp.z;
    const ride = this.ridePos();
    const rideX = ride?.x ?? 0, rideZ = ride?.z ?? 0, hasRide = !!ride;

    // Emergency vehicles: every live siren car in the world list.
    this.reset(this.emergency);
    const vehicles = this.game.vehicles ?? [];
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v || v.destroyed || !v.siren) continue;
      this.classify(this.emergency, v.position.x, v.position.z, camX, camZ, plX, plZ, rideX, rideZ, hasRide);
    }

    // Blimp: the single feed blimp, bucketed by its root position.
    this.reset(this.blimps);
    const blimpSrc: any = this.game.feature('Blimp') ?? (this.game as any).blimp ?? null;
    const root = blimpSrc?.group ?? blimpSrc?.root ?? null;
    if (root?.position) {
      this.classify(this.blimps, root.position.x, root.position.z, camX, camZ, plX, plZ, rideX, rideZ, hasRide);
    }

    // Helicopters: same three sources AirRotorConsolidated collects -
    // police helis, the air-traffic news heli and player heli crafts.
    // Positions resolve exactly as AirRotor does; no node is touched.
    this.reset(this.helis);
    const g = this.game as any;
    const heliLists: any[] = [];
    if (Array.isArray(g.policeHeli?.helis)) heliLists.push(g.policeHeli.helis);
    if (g.airTraffic?.news) heliLists.push([g.airTraffic.news]);
    if (Array.isArray(g.playerHeli?.crafts)) heliLists.push(g.playerHeli.crafts);
    for (let li = 0; li < heliLists.length; li++) {
      const list = heliLists[li];
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (!h) continue;
        const model = h.model ?? h.m;
        const pos = h.pos ?? h.position ?? model?.group?.position;
        if (pos) this.classify(this.helis, pos.x, pos.z, camX, camZ, plX, plZ, rideX, rideZ, hasRide);
      }
    }
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    try { this.pass(); } catch { /* a coordinator must never break the city */ }
  }

  /** Keep loaded while any owner still holds frozen state. */
  busy(): boolean {
    const g = this.game as any;
    return g.emergencyPursuitConsolidated?.busy?.() === true
      || g.airAndCraneConsolidated?.busy?.() === true
      || g.airRotorConsolidated?.busy?.() === true;
  }

  private ownerDebug(prop: string): Record<string, any> {
    try { return (this.game as any)[prop]?.debug?.() as Record<string, any> ?? {}; } catch { return {}; }
  }

  /** One kind's snapshot (legacy facades used debugKind / debug shapes). */
  debugKind(kind: 'emergency' | 'blimp' | 'heli') {
    const d = this.debug();
    if (kind === 'emergency') return d.emergency;
    if (kind === 'blimp') return d.blimp;
    return d.helicopter;
  }

  /** Merged live snapshot: owners' debug() (levers) plus this pass's buckets. */
  debug(): Record<string, unknown> {
    const ep = this.ownerDebug('emergencyPursuitConsolidated');
    const ff = this.ownerDebug('farFreezeConsolidated');
    const sirens: Record<string, any> = ff.sirens ?? {};
    const arc = this.ownerDebug('airRotorConsolidated');
    const acc = this.ownerDebug('airAndCraneConsolidated');
    let blimpKind: Record<string, any> = {};
    try { blimpKind = (this.game as any).airAndCraneConsolidated?.debugKind?.('blimp') as Record<string, any> ?? {}; } catch { blimpKind = {}; }
    let audioDiet2Active = false;
    try { audioDiet2Active = this.game.feature<{ debug?: () => { active?: boolean } }>('AudioDiet2')?.debug?.().active ?? false; } catch { audioDiet2Active = false; }
    const audioDiet2Present = !!this.game.feature('AudioDiet2');
    let farStaticSleep2Active = false;
    try { farStaticSleep2Active = this.game.feature<{ debug?: () => { active: boolean } }>('FarStaticSleep2')?.debug?.().active ?? false; } catch { farStaticSleep2Active = false; }

    const emergency = {
      active: ff.active ?? ep.active ?? false, visible: ff.visible ?? ep.visible ?? false,
      units: sirens.units ?? 0, muted: sirens.muted ?? 0, passes: ff.passes ?? 0,
      mutes: sirens.mutes ?? 0, restores: sirens.restores ?? 0, muteR: OWNER_OUT_R, restoreR: OWNER_BACK_R,
      audioDiet2Present, audioDiet2Active,
      emergencyFrozen: ep.emergencyFrozen ?? 0, emergencyFreezes: ep.emergencyFreezes ?? 0,
      emergencyResumes: ep.emergencyResumes ?? 0, pursuitFrozen: ep.frozen ?? 0,
      freezeR: OWNER_OUT_R, guardR: OWNER_GUARD_R, hardGuardR: HARD_GUARD_R,
      buckets: { ...this.emergency, total: this.emergency.near + this.emergency.mid + this.emergency.far },
    };
    const blimp = {
      active: blimpKind.active ?? acc.active ?? false, visible: blimpKind.visible ?? acc.visible ?? false,
      blimps: blimpKind.blimps ?? this.blimps.near + this.blimps.mid + this.blimps.far,
      frozen: blimpKind.frozen ?? acc.frozenBlimps ?? 0, freezeR: OWNER_OUT_R, restoreR: OWNER_BACK_R,
      playerGuardR: OWNER_GUARD_R, hardGuardR: HARD_GUARD_R,
      delegated: true, owner: 'AirAndCraneConsolidated',
      buckets: { ...this.blimps, total: this.blimps.near + this.blimps.mid + this.blimps.far },
    };
    const helicopter = {
      active: arc.active ?? false, visible: arc.visible ?? false,
      helis: arc.helis ?? this.helis.near + this.helis.mid + this.helis.far,
      frozen: arc.frozenByKind?.heli ?? 0, passes: arc.passes ?? 0,
      freezes: arc.freezes ?? 0, restores: arc.restores ?? 0, freezeR: OWNER_OUT_R, restoreR: OWNER_BACK_R,
      playerGuardR: OWNER_GUARD_R, hardGuardR: HARD_GUARD_R,
      farStaticSleep2Active,
      delegated: true, owner: 'AirRotorConsolidated',
      buckets: { ...this.helis, total: this.helis.near + this.helis.mid + this.helis.far },
    };
    return {
      active: this.passes > 0 || emergency.active === true || blimp.active === true || helicopter.active === true,
      visible: emergency.visible === true || blimp.visible === true || helicopter.visible === true,
      passes: this.passes, freezeR: OWNER_OUT_R, restoreR: OWNER_BACK_R, guardR: OWNER_GUARD_R, hardGuardR: HARD_GUARD_R,
      nearR: NEAR_R, midR: MID_R,
      emergency, blimp, helicopter,
      buckets: {
        emergency: { ...this.emergency, total: this.emergency.near + this.emergency.mid + this.emergency.far },
        blimps: { ...this.blimps, total: this.blimps.near + this.blimps.mid + this.blimps.far },
        helis: { ...this.helis, total: this.helis.near + this.helis.mid + this.helis.far },
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    const g = this.game as any;
    delete g.airborneFxConsolidated;
    delete g.emergencyFarDiet;
    delete g.blimpFarDiet;
    delete g.helicopterFarDiet;
  }
}
