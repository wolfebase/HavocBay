/**
 * S2182 - Water Surface Consolidation: one decision for every resting water
 * surface.
 *
 * The three old diets (FerryFleetFarDiet, BayWaterRippleSleepDiet,
 * WaterFxDiet2) each ran their own 1 Hz clock with their own thresholds
 * (350/300, 400/320, 300/220), so a ferry could hold its bob pose while its
 * net rings still animated, or a ripple store could keep writing after
 * another pass had rested the surface. They are now debug-only delegates
 * (their visuals already live in WaterFxConsolidated, which rebuilds both
 * pools; the ferry pose is held here and in WaterLifeConsolidated, both
 * writing the same snapshot values).
 *
 * This class is the ONE decision owner:
 *  - one 1 Hz scan, one shared far distance: rest beyond 350 m, resume
 *    within 300 m (50 m hysteresis, so a surface switches once, never
 *    flickers), and never rest anything within 60 m of the camera or the
 *    player (camera guard).
 *  - ferry pose lever: frozen boats snap back to the bob pose captured at
 *    freeze time, and a frozen casting fish's net ring + 8 buoys are zeroed
 *    (index order follows FerryFleet.updateBuoysRings). Sailing, dwell and
 *    casting timers are never touched. A boat the player is aboard
 *    (fleet.riding / fleet.charter, or the player's ride identity) is
 *    never frozen.
 *  - ripple store lever: the two calm pools (205,-164 and 262,600) get one
 *    shared resting decision; only on a change does it forward
 *    setRipplePaused / setShimmerPaused / setFoamPaused to a future Water
 *    feature via `?.`. It never writes globalUniforms.uTime / uWet - those
 *    drive the whole hero sea.
 *
 * update() allocates nothing: the frozen set and the pool table are reused,
 * the per-frame hold only writes scalar pose / instance matrices.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

export const WATER_REST_OUT_M = 350; // rest beyond this
export const WATER_REST_BACK_M = 300; // resume within this (50 m hysteresis)
export const WATER_GUARD_M = 60; // never rest within this of camera / player
export const WATER_VISIBLE_M = 600; // matches FerryFleet's own MAX_DIST cull

const OUT_D2 = WATER_REST_OUT_M * WATER_REST_OUT_M;
const BACK_D2 = WATER_REST_BACK_M * WATER_REST_BACK_M;
const GUARD_D2 = WATER_GUARD_M * WATER_GUARD_M;

const POOLS = [
  { cx: 205, cz: -164 }, // WaterFxDiet2 show-spot pool
  { cx: 262, cz: 600 }, // BayWaterRippleSleepDiet harbour bay pool
] as const;

/** Runtime view of FerryFleet's TS-private boat records. */
interface FleetBoat {
  group: THREE.Group;
  kind: string;
  x: number;
  z: number;
  yaw: number;
  casting?: number;
}

interface FrozenPose {
  y: number;
  rx: number;
  rz: number;
  dist: number;
}

interface PoolState {
  cx: number;
  cz: number;
  resting: boolean;
  dist: number;
  playerDist: number;
}

const _hide = new THREE.Matrix4().makeScale(0.001, 0.001, 0.001);

export class WaterSurfaceConsolidated implements System {
  private disposed = false;
  private acc = 0;
  private fleet: any = null;
  private ferries: FleetBoat[] | null = null;
  private fish: FleetBoat[] | null = null;
  private tours: FleetBoat[] | null = null;
  private rings: THREE.InstancedMesh | null = null;
  private buoys: THREE.InstancedMesh | null = null;
  private frozen = new Map<FleetBoat, FrozenPose>();
  private pools: PoolState[] = POOLS.map((p) => ({ cx: p.cx, cz: p.cz, resting: false, dist: Infinity, playerDist: Infinity }));
  private scans = 0;
  private froze = 0;
  private resumed = 0;
  private poolRests = 0;
  private poolWakes = 0;
  private nearestDist = Infinity;
  private visible = false;
  private aboard = false;
  private anyPoolResting = false;
  private forwardedResting: boolean | null = null;

  constructor(private game: Game) {
    (game as any).waterSurfaceConsolidated = this;
    this.resolve();
  }

  /** Cache the fleet and its stable boat lists; re-resolve only while missing. */
  private resolve(): boolean {
    if (this.ferries) return true;
    const src: any = this.game.feature('FerryFleet') ?? (this.game as any).ferries;
    if (!src) return false;
    this.fleet = src;
    if (Array.isArray(src.ferries)) this.ferries = src.ferries as FleetBoat[];
    if (Array.isArray(src.fish)) this.fish = src.fish as FleetBoat[];
    if (Array.isArray(src.tours)) this.tours = src.tours as FleetBoat[];
    if (src.rings instanceof THREE.InstancedMesh) this.rings = src.rings;
    if (src.buoys instanceof THREE.InstancedMesh) this.buoys = src.buoys;
    return !!(this.ferries?.length || this.fish?.length || this.tours?.length);
  }

  /** The shared decision: hysteresis on the nearer of camera / player. */
  static shouldRest(dist2: number, wasResting: boolean): boolean {
    return wasResting ? dist2 > BACK_D2 : dist2 > OUT_D2;
  }

  /** Nearer-of-camera-and-player squared distance for a point. */
  private nearD2(x: number, z: number, cam: THREE.Vector3, pp: { x: number; z: number } | undefined): number {
    const dcx = x - cam.x, dcz = z - cam.z;
    let d2 = dcx * dcx + dcz * dcz;
    if (pp) {
      const dxp = x - pp.x, dzp = z - pp.z;
      const dp2 = dxp * dxp + dzp * dzp;
      if (dp2 < d2) d2 = dp2;
    }
    return d2;
  }

  /** Boats the player is aboard right now (identity, plus the ride check). */
  private isAboard(b: FleetBoat): boolean {
    if (!this.fleet) return false;
    if (this.fleet.riding === b || this.fleet.charter === b) return true;
    const ride = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    return ride === b;
  }

  private freeze(b: FleetBoat, dist: number): void {
    // Snapshot the bob pose FerryFleet just wrote this frame.
    this.frozen.set(b, { y: b.group.position.y, rx: b.group.rotation.x, rz: b.group.rotation.z, dist });
    this.froze++;
  }

  private unfreeze(b: FleetBoat): void {
    if (this.frozen.delete(b)) this.resumed++;
  }

  /** Ripple store lever: forward a resting change only, never uTime / uWet. */
  private forwardRipple(resting: boolean): void {
    if (this.forwardedResting === resting) return;
    this.forwardedResting = resting;
    try {
      const water = this.game.feature<any>('Water');
      water?.setRipplePaused?.(resting);
      water?.setShimmerPaused?.(resting);
      water?.setFoamPaused?.(resting);
    } catch { /* a missing Water feature is a no-op */ }
  }

  /** One 1 Hz decision pass over every ferry and every pool. */
  private scan(): void {
    this.scans++;
    this.resolve();
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    this.aboard = !!(this.fleet?.riding || this.fleet?.charter);
    this.nearestDist = Infinity;

    const lists: (FleetBoat[] | null)[] = [this.ferries, this.fish, this.tours];
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      if (!list) continue;
      for (const b of list) {
        if (!b || !b.group || !Number.isFinite(b.x)) continue;
        const d2 = this.nearD2(b.x, b.z, cam, pp);
        const dist = Math.sqrt(d2);
        if (dist < this.nearestDist) this.nearestDist = dist;
        const st = this.frozen.get(b);
        if (st) st.dist = dist;
        if (this.isAboard(b) || d2 < GUARD_D2) {
          if (st) this.unfreeze(b);
          continue;
        }
        if (st) {
          if (d2 <= BACK_D2) this.unfreeze(b);
        } else if (d2 > OUT_D2) {
          this.freeze(b, dist);
        }
      }
    }

    let restingCount = 0;
    for (const p of this.pools) {
      const d2 = this.nearD2(p.cx, p.cz, cam, pp);
      p.dist = Math.hypot(cam.x - p.cx, cam.z - p.cz); // camera distance, as the old diets reported
      p.playerDist = pp ? Math.hypot(pp.x - p.cx, pp.z - p.cz) : Infinity;
      const was = p.resting;
      p.resting = d2 < GUARD_D2 ? false : WaterSurfaceConsolidated.shouldRest(d2, was);
      if (p.resting !== was) { if (p.resting) this.poolRests++; else this.poolWakes++; }
      if (p.resting) restingCount++;
    }
    this.anyPoolResting = restingCount > 0;
    this.forwardRipple(this.anyPoolResting);
    this.visible = this.nearestDist <= WATER_VISIBLE_M || !this.anyPoolResting;
  }

  /**
   * Hold frozen bob poses and park frozen casting nets. Runs after
   * FerryFleet.update. Net-ring/buoy indices follow updateBuoysRings'
   * own iteration order: rings advance only for casting fish, buoys
   * advance 8 per casting fish, both in fish-list order.
   */
  private hold(): void {
    for (const [b, st] of this.frozen) {
      const g = b.group;
      if (!g) continue;
      g.position.y = st.y;
      g.rotation.x = st.rx;
      g.rotation.z = st.rz;
    }
    if (!this.rings || !this.buoys || !this.fish?.length) return;
    let ringDirty = false, buoyDirty = false;
    let ri = 0, bi = 0;
    for (const b of this.fish) {
      if (!b.casting) continue;
      if (this.frozen.has(b)) {
        this.rings.setMatrixAt(ri, _hide); ringDirty = true;
        for (let j = 0; j < 8; j++) { this.buoys.setMatrixAt(bi, _hide); bi++; buoyDirty = true; }
      } else {
        bi += 8;
      }
      ri++;
    }
    if (ringDirty && this.rings.instanceMatrix) this.rings.instanceMatrix.needsUpdate = true;
    if (buoyDirty && this.buoys.instanceMatrix) this.buoys.instanceMatrix.needsUpdate = true;
  }

  /** Is this boat currently held at rest by the shared decision? */
  ferryResting(b: FleetBoat): boolean { return this.frozen.has(b); }

  /** Is the pool at (cx, cz) currently resting? Unknown pools: false. */
  poolResting(cx: number, cz: number): boolean {
    for (const p of this.pools) if (p.cx === cx && p.cz === cz) return p.resting;
    return false;
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (this.frozen.size) this.hold();
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.scan();
  }

  /** Keep loaded while anything is frozen, so it can be handed back. */
  busy(): boolean { return this.frozen.size > 0; }

  debug() {
    return {
      active: this.scans > 0 && !!(this.ferries?.length || this.fish?.length || this.tours?.length),
      visible: this.visible,
      ferries: this.ferries?.length ?? 0,
      fish: this.fish?.length ?? 0,
      tours: this.tours?.length ?? 0,
      frozen: this.frozen.size,
      frozenFerries: this.ferries ? this.ferries.filter((b) => this.frozen.has(b)).length : 0,
      frozenFish: this.fish ? this.fish.filter((b) => this.frozen.has(b)).length : 0,
      frozenTours: this.tours ? this.tours.filter((b) => this.frozen.has(b)).length : 0,
      nearestDist: Number.isFinite(this.nearestDist) ? +this.nearestDist.toFixed(1) : -1,
      freezeM: WATER_REST_OUT_M,
      resumeM: WATER_REST_BACK_M,
      playerGuardM: WATER_GUARD_M,
      aboard: this.aboard,
      froze: this.froze,
      resumed: this.resumed,
      scans: this.scans,
      pools: this.pools.map((p) => ({
        cx: p.cx, cz: p.cz, resting: p.resting,
        distance: Math.round(p.dist), playerDistance: Math.round(p.playerDist),
      })),
      poolResting: this.anyPoolResting,
      poolRests: this.poolRests,
      poolWakes: this.poolWakes,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Boats resume their natural bob on the next FerryFleet.update;
    // the frozen set only ever snapped, never wrote logic state.
    this.frozen.clear();
    this.fleet = null;
    this.ferries = null;
    this.fish = null;
    this.tours = null;
    this.rings = null;
    this.buoys = null;
    this.visible = false;
    delete (this.game as any).waterSurfaceConsolidated;
  }
}
