/**
 * S1864 + S2249 - One boat decision: a single 1 Hz scan, one shared far
 * distance (350 m out / 300 m back, 50 m hysteresis, 60 m guard from
 * the nearer of camera / player) for hull, wake AND ferry pose, so the
 * three never rest on separate clocks or flicker against each other.
 *   Boats: far -> hold the vis bob pose, park fxT / sprayT / smokeT, and
 *     expire foam within 90 m in the shared Wake pool; the wake mesh
 *     hides only when every live boat is frozen. Never a wreck, never
 *     the player's ride (game.player.vehicle ?? game.flying, plus
 *     Boats.active / driver 'player' / game.boating).
 *   FerryFleet ferries / fish / tours: far -> hold the group bob pose
 *     (position.y / rotation.x / rotation.z) and zero a frozen casting
 *     fish's net ring + 8 buoys (indices follow
 *     FerryFleet.updateBuoysRings). Never the boat the player is aboard
 *     (fleet.riding / fleet.charter / ride identity). Sailing, dwell and
 *     casting timers are never touched.
 * One registered instance (Game.ts, after WaterLifeConsolidated) owns
 * the whole boat diet API: the four former diet shells (BoatsFarDiet,
 * BoatFarDiet, BoatWakeSleepDiet, BayWaterRippleSleepDiet) are deleted
 * and their debug views live here, so no other file scans boats, wakes
 * or ripples on its own clock. If WaterLifeConsolidated is live this
 * instance yields the scan entirely (debug proxy only, reading the
 * live owner's entries) so two systems never park the same fx timers
 * or hold the same vis pose; it scans on its own only when
 * WaterLifeConsolidated is absent. The harbour-bay ripple rest state
 * (pool at 262,600) is read from WaterSurfaceConsolidated, the one
 * water-surface owner, never decided here. The ferry pose hold is a
 * snapshot write of the same values WaterSurfaceConsolidated /
 * WaterLifeConsolidated write, so a co-hold there cannot flicker.
 * No scene objects, no materials, no per-frame allocation: cached
 * references, one 1 Hz scan, hold() only while something is frozen.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Boat } from '../entities/Boat';

const FAR_M = 350; // one shared far distance for hull and wake
const RESUME_M = 300; // 50 m hysteresis, same band for hull and wake
const FAR_D2 = FAR_M * FAR_M;
const RESUME_D2 = RESUME_M * RESUME_M;
const GUARD_M = 60; // never freeze or hide within this of camera / player
const GUARD_D2 = GUARD_M * GUARD_M;
const GATE = 60; // parked fx-timer value (Boats.fx counts it down only inside 150 m)
const RIPPLE_CX = 262, RIPPLE_CZ = 600; // harbour-bay ripple pool (was BayWaterRippleSleepDiet)
const EXPIRY_R = 90; // foam within this radius of a frozen boat is expired
const EXPIRY_R2 = EXPIRY_R * EXPIRY_R;

/** Runtime view of Wake's private particle arrays (TS-private only). */
interface WakeInternals {
  cap: number;
  age: Float32Array;
  life: Float32Array;
  px: Float32Array;
  pz: Float32Array;
  mesh: {
    visible: boolean;
    setMatrixAt(index: number, matrix: THREE.Matrix4): void;
    instanceMatrix: { needsUpdate: boolean } | null;
  };
}

const _hide = new THREE.Matrix4().makeScale(0, 0, 0);


interface Frozen {
  rx: number; // frozen vis rotation.x
  rz: number; // frozen vis rotation.z
  y: number; // frozen vis position.y
  lean: number; // frozen visLean
  dist: number; // last nearest (camera / player) distance
}

/** Runtime view of FerryFleet's TS-private boat records. */
interface FleetBoat {
  group: THREE.Group;
  kind: string; // 'ferry' | 'fish' | 'tour'
  x: number;
  z: number;
  casting?: number;
}

interface FrozenFerry {
  rx: number; // frozen group rotation.x
  rz: number; // frozen group rotation.z
  y: number; // frozen group position.y
  dist: number; // last nearest (camera / player) distance
}

export class BoatConsolidated implements System {
  private static live: BoatConsolidated | null = null;
  private static refs = 0;

  /** WaterLifeConsolidated owns the live boat slot when built; yield to it. */
  private owner(): any | null {
    const wl: any = this.game.feature('WaterLifeConsolidated');
    return wl && typeof wl === 'object' ? wl : null;
  }
  private yielding(): boolean { return !!this.owner(); }

  /** One shared instance for every delegating wrapper; ref-counted. */
  static acquire(game: Game): BoatConsolidated {
    const cur = BoatConsolidated.live;
    if (cur && !cur.disposed) { BoatConsolidated.refs++; return cur; }
    BoatConsolidated.live = new BoatConsolidated(game);
    BoatConsolidated.refs = 1;
    return BoatConsolidated.live;
  }

  static release(): void {
    if (BoatConsolidated.refs > 0) BoatConsolidated.refs--;
    if (BoatConsolidated.refs <= 0 && BoatConsolidated.live) {
      BoatConsolidated.live.dispose();
      BoatConsolidated.live = null;
      BoatConsolidated.refs = 0;
    }
  }

  private disposed = false;
  private acc = 0;
  private boatsRef: Boat[] | null = null;
  private boatsSrc: any = null;
  private wake: WakeInternals | null = null;
  private fleetSrc: any = null;
  private ferries: FleetBoat[] | null = null;
  private fish: FleetBoat[] | null = null;
  private tours: FleetBoat[] | null = null;
  private rings: THREE.InstancedMesh | null = null;
  private buoys: THREE.InstancedMesh | null = null;
  private frozen = new Map<Boat, Frozen>();
  private frozenFerries = new Map<FleetBoat, FrozenFerry>();
  private scans = 0;
  private froze = 0;
  private resumed = 0;
  private expired = 0;
  private awakeCount = 0;
  private frozenCount = 0;
  private ferryCount = 0; // ferries + fish + tours seen in the last scan
  private frozenFerriesCount = 0;
  private frozenFishCount = 0;
  private frozenToursCount = 0;
  private aboard = false;
  private nearestDist = Infinity;
  private wakeVisible = true;

  constructor(private game: Game) {
    (game as any).boatConsolidated = this;
    this.resolve();
  }

  /** Cache the boat list, the shared wake pool and the FerryFleet lists;
   *  re-resolve only while a source is still missing. */
  private resolve(): boolean {
    if (!this.boatsSrc) {
      const src: any = this.game.feature('Boats') ?? (this.game as any).boats;
      if (src) this.boatsSrc = src;
    }
    // Retry until the list itself exists (Boats may register before populate()).
    if (this.boatsSrc && !this.boatsRef && Array.isArray(this.boatsSrc.boats)) {
      this.boatsRef = this.boatsSrc.boats as Boat[];
    }
    if (!this.wake && this.boatsSrc?.wake && typeof this.boatsSrc.wake === 'object') {
      this.wake = this.boatsSrc.wake as WakeInternals;
    }
    if (!this.fleetSrc) {
      const src: any = this.game.feature('FerryFleet') ?? (this.game as any).ferries;
      if (src) this.fleetSrc = src;
    }
    if (this.fleetSrc) {
      if (!this.ferries && Array.isArray(this.fleetSrc.ferries)) this.ferries = this.fleetSrc.ferries as FleetBoat[];
      if (!this.fish && Array.isArray(this.fleetSrc.fish)) this.fish = this.fleetSrc.fish as FleetBoat[];
      if (!this.tours && Array.isArray(this.fleetSrc.tours)) this.tours = this.fleetSrc.tours as FleetBoat[];
      if (!this.rings && this.fleetSrc.rings instanceof THREE.InstancedMesh) this.rings = this.fleetSrc.rings;
      if (!this.buoys && this.fleetSrc.buoys instanceof THREE.InstancedMesh) this.buoys = this.fleetSrc.buoys;
    }
    return !!(this.boatsRef?.length || this.ferries?.length || this.fish?.length || this.tours?.length);
  }

  private ride(): unknown {
    return this.game.player?.vehicle ?? (this.game as any).flying ?? null;
  }

  private isPlayerBoat(b: Boat): boolean {
    return b.driver === 'player' || this.boatsSrc?.active === b || (this.game as any).boating === b || this.ride() === b;
  }

  /** FerryFleet boat the player is aboard: never rest it. */
  private isAboard(b: FleetBoat): boolean {
    if (!this.fleetSrc) return false;
    return this.fleetSrc.riding === b || this.fleetSrc.charter === b || this.ride() === b;
  }

  private freezeFerry(b: FleetBoat, dist: number): void {
    this.frozenFerries.set(b, { rx: b.group.rotation.x, rz: b.group.rotation.z, y: b.group.position.y, dist });
    this.froze++;
  }

  private unfreezeFerry(b: FleetBoat): void {
    if (this.frozenFerries.delete(b)) this.resumed++;
  }

  private park(b: Boat): void { b.fxT = GATE; b.sprayT = GATE; b.smokeT = GATE; }
  private release(b: Boat): void { b.fxT = 0; b.sprayT = 0; b.smokeT = 0; }

  /** Expire live foam near a freezing boat so it does not linger in the shared pool.
   *  age = 99 alone only stops Wake.update from redrawing the slot - the
   *  instance matrix still holds the last foam quad, so zero it here or
   *  the wake is orphaned on screen after the hull settles. */
  private expireNear(b: Boat): void {
    const w = this.wake;
    if (!w || !w.age || !w.px || !w.pz || !w.life || !w.mesh) return;
    const cap = Math.min(w.cap | 0, w.age.length, w.px.length, w.pz.length, w.life.length);
    const bx = b.position.x, bz = b.position.z;
    let dirty = false;
    for (let i = 0; i < cap; i++) {
      if (w.age[i] >= w.life[i]) continue; // already dead
      const dx = w.px[i] - bx, dz = w.pz[i] - bz;
      if (dx * dx + dz * dz <= EXPIRY_R2) {
        w.age[i] = 99;
        w.mesh.setMatrixAt(i, _hide);
        dirty = true;
        this.expired++;
      }
    }
    if (dirty && w.mesh.instanceMatrix) w.mesh.instanceMatrix.needsUpdate = true;
  }

  /** One decision for hull and wake: park the fx timers and expire foam even
   *  when there is no vis pose to hold, so the wake can never outlive the freeze. */
  private freezeBoat(b: Boat, dist: number): boolean {
    this.frozen.set(b, {
      rx: b.vis ? b.vis.rotation.x : 0,
      rz: b.vis ? b.vis.rotation.z : 0,
      y: b.vis ? b.vis.position.y : 0,
      lean: b.vis ? b.visLean : 0,
      dist,
    });
    this.park(b); // hull and wake settle together: same far distance
    this.expireNear(b);
    this.froze++;
    return true;
  }

  private unfreezeBoat(b: Boat): void {
    if (this.frozen.delete(b)) { this.release(b); this.resumed++; }
  }

  /** 1 Hz pass. One decision per boat AND per ferry, from the same
   *  near-of-camera/player distance: hull, wake and ferry pose all use
   *  the same FAR / RESUME band, so they rest and resume together. */
  private scan(): void {
    this.scans++;
    if (!this.resolve()) return;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    this.nearestDist = Infinity;
    let live = 0, awake = 0, frozenCount = 0;
    if (this.boatsRef) {
      for (const b of this.boatsRef) {
        if (!b || !b.position || !Number.isFinite(b.position.x)) continue;
        live++;
        const dcx = b.position.x - cam.x, dcz = b.position.z - cam.z;
        const dCam2 = dcx * dcx + dcz * dcz;
        const dCam = Math.sqrt(dCam2);
        if (dCam < this.nearestDist) this.nearestDist = dCam;
        let dNear2 = dCam2;
        if (pp) {
          const dxp = b.position.x - pp.x, dzp = b.position.z - pp.z;
          const dP2 = dxp * dxp + dzp * dzp;
          if (dP2 < dNear2) dNear2 = dP2;
        }
        const st = this.frozen.get(b);
        if (st) st.dist = Math.sqrt(dNear2);
        // Guard first: wreck, player's ride, or within 60 m of camera / player.
        if (b.wreck || this.isPlayerBoat(b) || dNear2 < GUARD_D2) {
          if (st) this.unfreezeBoat(b);
          awake++;
          continue;
        }
        if (st) {
          if (dNear2 <= RESUME_D2) { this.unfreezeBoat(b); awake++; }
          else { this.park(b); frozenCount++; } // re-park: fx may have reset a timer
        } else if (dNear2 > FAR_D2) {
          if (this.freezeBoat(b, Math.sqrt(dNear2))) frozenCount++;
          else awake++;
        } else awake++;
      }
      // Drop state for boats that left the source list (safe during Map iteration).
      for (const b of this.frozen.keys()) if (!this.boatsRef.includes(b)) this.unfreezeBoat(b);
    }
    // Ferry lever: same near distance, same band, same guard.
    let ferryTotal = 0, fFrozen = 0, fishFrozen = 0, toursFrozen = 0;
    this.aboard = !!(this.fleetSrc?.riding || this.fleetSrc?.charter);
    const lists: (FleetBoat[] | null)[] = [this.ferries, this.fish, this.tours];
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      if (!list) continue;
      for (const b of list) {
        if (!b || !b.group || !Number.isFinite(b.x)) continue;
        ferryTotal++;
        const dcx = b.x - cam.x, dcz = b.z - cam.z;
        const dCam2 = dcx * dcx + dcz * dcz;
        const dCam = Math.sqrt(dCam2);
        if (dCam < this.nearestDist) this.nearestDist = dCam;
        let dNear2 = dCam2;
        if (pp) {
          const dxp = b.x - pp.x, dzp = b.z - pp.z;
          const dP2 = dxp * dxp + dzp * dzp;
          if (dP2 < dNear2) dNear2 = dP2;
        }
        const st = this.frozenFerries.get(b);
        if (st) st.dist = Math.sqrt(dNear2);
        // Guard first: aboard, or within 60 m of camera / player.
        if (this.isAboard(b) || dNear2 < GUARD_D2) {
          if (st) this.unfreezeFerry(b);
          continue;
        }
        if (st) {
          if (dNear2 <= RESUME_D2) this.unfreezeFerry(b);
          else if (li === 0) fFrozen++;
          else if (li === 1) fishFrozen++;
          else toursFrozen++;
        } else if (dNear2 > FAR_D2) {
          this.freezeFerry(b, Math.sqrt(dNear2));
          if (li === 0) fFrozen++;
          else if (li === 1) fishFrozen++;
          else toursFrozen++;
        }
      }
    }
    // Drop state for fleet boats that left their source list.
    for (const b of this.frozenFerries.keys()) {
      if (!this.ferries?.includes(b) && !this.fish?.includes(b) && !this.tours?.includes(b)) this.unfreezeFerry(b);
    }
    this.ferryCount = ferryTotal;
    this.frozenFerriesCount = fFrozen;
    this.frozenFishCount = fishFrozen;
    this.frozenToursCount = toursFrozen;
    this.awakeCount = awake;
    this.frozenCount = frozenCount;
    // Shared wake mesh: hide only when every live boat is frozen, so a
    // single returning boat never pops the whole pool back.
    if (this.wake?.mesh && live > 0 && frozenCount > 0 && awake === 0) {
      if (this.wake.mesh.visible) this.wake.mesh.visible = false;
      this.wakeVisible = false;
    } else if (this.wake?.mesh) {
      if (!this.wake.mesh.visible) this.wake.mesh.visible = true;
      this.wakeVisible = true;
    }
  }

  /** Hold frozen hull and ferry poses (after owners' updates). No allocation. */
  private hold(): void {
    for (const [b, st] of this.frozen) {
      if (!b.vis) continue;
      b.vis.rotation.x = st.rx;
      b.vis.rotation.z = st.rz;
      b.vis.position.y = st.y;
      b.visLean = st.lean;
    }
    for (const [b, st] of this.frozenFerries) {
      const g = b.group;
      if (!g) continue;
      g.position.y = st.y;
      g.rotation.x = st.rx;
      g.rotation.z = st.rz;
    }
    // Frozen casting fish: park their net ring and buoys (indices follow
    // FerryFleet.updateBuoysRings order: rings for casting fish only,
    // 8 buoys per casting fish, in fish-list order).
    if (!this.rings || !this.buoys || !this.fish?.length) return;
    let ringDirty = false, buoyDirty = false, ri = 0, bi = 0;
    for (const b of this.fish) {
      if (!b.casting) continue;
      if (this.frozenFerries.has(b)) {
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

  private lastFrame = -1;

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (this.yielding()) { // WaterLifeConsolidated is the one boat sleep: hand off cleanly
      if (this.frozen.size) {
        for (const b of this.frozen.keys()) this.release(b);
        this.frozen.clear();
        if (this.wake?.mesh && !this.wake.mesh.visible) this.wake.mesh.visible = true;
        this.wakeVisible = true;
      }
      // Ferry pose holds are snapshot writes only: FerryFleet re-poses
      // next update, so dropping the set hands the ferry lever over.
      this.frozenFerries.clear();
      return;
    }
    // Every delegating shell may forward the same tick: run once per frame.
    if (this.lastFrame === this.game.frame) return;
    this.lastFrame = this.game.frame;
    if (this.frozen.size || this.frozenFerries.size) this.hold();
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.scan();
    // Pin newly frozen poses in the same frame: Boats / FerryFleet may run
    // after this system in Game order, and without this a fresh freeze
    // bobs once.
    if (this.frozen.size || this.frozenFerries.size) this.hold();
  }

  busy(): boolean {
    if (this.yielding()) return (this.owner()?.frozenSet?.size ?? 0) > 0;
    return this.frozen.size > 0 || this.frozenFerries.size > 0;
  }

  /** Counts from the live owner while yielding, so the shells' debug() never
   *  reports zeros for a decision this instance is not making itself. */
  private ownerDebug(): Record<string, unknown> | null {
    const wl = this.owner();
    if (!wl || !Array.isArray(wl.entries)) return null;
    let boats = 0, frozenBoats = 0, ferries = 0, fish = 0, tours = 0;
    let frozenFerries = 0, frozenFish = 0, frozenTours = 0, nearest = Infinity;
    for (const e of wl.entries) {
      if (!e || !Number.isFinite(e.dist)) continue;
      if (e.dist < nearest) nearest = e.dist;
      if (e.kind === 'boat') {
        boats++;
        if (e.frozen) frozenBoats++;
      } else if (e.kind === 'fleet') {
        const k = (e.obj as { kind?: string })?.kind;
        if (k === 'ferry') { ferries++; if (e.frozen) frozenFerries++; }
        else if (k === 'fish') { fish++; if (e.frozen) frozenFish++; }
        else if (k === 'tour') { tours++; if (e.frozen) frozenTours++; }
      }
    }
    return {
      delegated: true,
      active: boats + ferries + fish + tours > 0,
      visible: wl.wakeVisible !== false,
      boats,
      frozenBoats,
      frozen: frozenBoats + frozenFerries + frozenFish + frozenTours,
      awake: boats - frozenBoats,
      sleeping: frozenBoats,
      ferries,
      fish,
      tours,
      ferryCount: ferries + fish + tours,
      frozenFerries,
      frozenFish,
      frozenTours,
      aboard: !!(wl.fleet?.riding || wl.fleet?.charter),
      wakeVisible: wl.wakeVisible !== false,
      wakeMeshVisible: wl.wake?.mesh?.visible ?? (wl.wakeVisible !== false),
      nearestDist: Number.isFinite(nearest) ? +nearest.toFixed(1) : -1,
      farM: FAR_M,
      freezeM: FAR_M,
      resumeM: RESUME_M,
      wakeM: RESUME_M,
      sleepM: FAR_M,
      guardM: GUARD_M,
      playerGuardM: GUARD_M,
      froze: this.froze,
      resumed: this.resumed,
      slept: this.froze,
      restored: this.resumed,
      expired: this.expired,
      scans: this.scans,
      ...this.rippleFields(),
    };
  }

  /** Harbour-bay ripple view (absorbs BayWaterRippleSleepDiet): rest is
   *  decided by WaterSurfaceConsolidated; distances are read live. */
  private ripple(): { sleeping: boolean; distance: number; playerDistance: number; shoreProtected: boolean; ripples: number; foamDiscs: number; surfaceVisible: boolean; fxDieted: boolean } {
    const ws: any = this.game.feature('WaterSurfaceConsolidated') ?? (this.game as any).waterSurfaceConsolidated;
    const sleeping = typeof ws?.poolResting === 'function' ? !!ws.poolResting(RIPPLE_CX, RIPPLE_CZ) : false;
    const cam = this.game.gfx?.camera?.position;
    const distance = cam ? Math.round(Math.hypot(RIPPLE_CX - cam.x, RIPPLE_CZ - cam.z)) : 0;
    const pp = this.game.player?.position;
    const playerDistance = pp ? Math.round(Math.hypot(RIPPLE_CX - pp.x, RIPPLE_CZ - pp.z)) : 0;
    return { sleeping, distance, playerDistance, shoreProtected: playerDistance <= GUARD_M, ripples: sleeping ? 0 : 16, foamDiscs: sleeping ? 0 : 10, surfaceVisible: true, fxDieted: sleeping };
  }

  private rippleFields(): Record<string, unknown> {
    const r = this.ripple();
    return { rippleSleeping: r.sleeping, rippleDistance: r.distance, ripplePlayerDistance: r.playerDistance, shoreProtected: r.shoreProtected, ripples: r.ripples, foamDiscs: r.foamDiscs, surfaceVisible: r.surfaceVisible, fxDieted: r.fxDieted };
  }

  debug() {
    const proxy = this.ownerDebug();
    if (proxy) return proxy;
    return {
      delegated: this.yielding(),
      active: !this.disposed && !!(this.boatsRef?.length || this.ferries?.length || this.fish?.length || this.tours?.length),
      visible: this.wakeVisible,
      boats: this.boatsRef?.length ?? 0,
      frozenBoats: this.frozen.size,
      frozen: this.frozenCount,
      awake: this.awakeCount,
      sleeping: this.frozenCount, // wake-sleep view: same decision as the hull
      ferries: this.ferries?.length ?? 0,
      fish: this.fish?.length ?? 0,
      tours: this.tours?.length ?? 0,
      ferryCount: this.ferryCount,
      frozenFerries: this.frozenFerriesCount,
      frozenFish: this.frozenFishCount,
      frozenTours: this.frozenToursCount,
      aboard: this.aboard,
      wakeVisible: this.wakeVisible,
      wakeMeshVisible: this.wake?.mesh?.visible ?? this.wakeVisible,
      nearestDist: Number.isFinite(this.nearestDist) ? +this.nearestDist.toFixed(1) : -1,
      farM: FAR_M,
      freezeM: FAR_M,
      resumeM: RESUME_M,
      wakeM: RESUME_M,
      sleepM: FAR_M,
      guardM: GUARD_M,
      playerGuardM: GUARD_M,
      froze: this.froze,
      resumed: this.resumed,
      slept: this.froze,
      restored: this.resumed,
      expired: this.expired,
      scans: this.scans,
      ...this.rippleFields(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (BoatConsolidated.live === this) BoatConsolidated.live = null; // direct dispose: do not leave a dead live instance
    for (const b of this.frozen.keys()) this.release(b);
    this.frozen.clear();
    this.frozenFerries.clear(); // snapshot only: FerryFleet re-poses next update
    if (this.wake?.mesh) this.wake.mesh.visible = true;
    this.wakeVisible = true;
    this.boatsRef = null;
    this.boatsSrc = null;
    this.wake = null;
    this.fleetSrc = null;
    this.ferries = null;
    this.fish = null;
    this.tours = null;
    this.rings = null;
    this.buoys = null;
    this.awakeCount = 0;
    this.frozenCount = 0;
    this.ferryCount = 0;
    this.frozenFerriesCount = 0;
    this.frozenFishCount = 0;
    this.frozenToursCount = 0;
    this.aboard = false;
    delete (this.game as any).boatConsolidated;
  }
}
