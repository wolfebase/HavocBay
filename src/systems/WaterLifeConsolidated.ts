/**
 * S1648 - Water Life Consolidation: one water pass, no boat fights.
 * Replaces BoatsFarDiet, FerryFleetFarDiet and BoatWakeSleepDiet (all
 * removed from Game.ts; their files are left orphaned, unregistered).
 * One cached entry list keyed by kind (boat / fleet), one 1 Hz scan,
 * one rule for everything that floats: freeze past 350 m, restore
 * inside 300 m (50 m hysteresis), never within 60 m of the camera or
 * the player, never the player's ride (game.player.vehicle ??
 * game.flying), never a wreck or a boarded boat.
 *   - Boats: hold the visual bob pose (vis rotation / y / visLean),
 *     park the fx timers (fxT / sprayT / smokeT) so no wake, spray or
 *     slam burst is emitted, and expire foam within 90 m in the shared
 *     Wake pool. The shared wake mesh hides only when every boat is
 *     frozen, so it never pops back mid-harbour.
 *   - FerryFleet boats (ferries / fish / tours): sailing is never
 *     touched; only the waterline bob pose is held, and a frozen
 *     casting fishing boat's net ring and buoys are zeroed.
 * Verified against the old files: BoatsFarDiet and FerryFleetFarDiet
 * already used 350/300 with a 60 m guard; BoatWakeSleepDiet used
 * 250/200 with no guard. The unified 350/300 + 60 m guard is the one
 * rule the backlog fixes; the tighter 250 m wake cutoff is subsumed
 * by parking fx at freeze time. Registered after Boats and
 * FerryFleet so hold() runs after their updates each frame.
 * No per-frame allocation: entries, pose snapshots and the frozen set
 * are reused; the entry list rebuilds only when a source list changes.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Boat } from '../entities/Boat';

const FREEZE_M = 350;
const RESUME_M = 300; // 50 m hysteresis
const FREEZE_D2 = FREEZE_M * FREEZE_M;
const RESUME_D2 = RESUME_M * RESUME_M;
const GUARD_M = 60;
const GUARD_D2 = GUARD_M * GUARD_M;
const GATE = 60; // parked fx-timer value (Boats.fx counts it down only inside 150 m)
const EXPIRY_R = 90;
const EXPIRY_R2 = EXPIRY_R * EXPIRY_R;

const _hide = new THREE.Matrix4().makeScale(0.001, 0.001, 0.001);

interface WakeInternals {
  cap: number;
  age: Float32Array;
  life: Float32Array;
  px: Float32Array;
  pz: Float32Array;
  mesh: { visible: boolean };
}

/** Runtime view of FerryFleet's TS-private boat records. */
interface FleetBoat {
  group: THREE.Group;
  kind: string;
  x: number;
  z: number;
  yaw: number;
  casting?: number;
}

interface Entry {
  kind: 'boat' | 'fleet';
  obj: Boat | FleetBoat;
  frozen: boolean;
  y: number; // frozen pose: vis / group position.y
  rx: number; // frozen pose: rotation.x
  rz: number; // frozen pose: rotation.z
  lean: number; // frozen pose: boat visLean
  dist: number;
}

export class WaterLifeConsolidated implements System {
  private disposed = false;
  private acc = 0;
  private entries: Entry[] = [];
  private frozenSet = new Set<object>();
  private boatsSrc: any = null;
  private boatsRef: Boat[] | null = null;
  private wake: WakeInternals | null = null;
  private fleet: any = null;
  private ferries: FleetBoat[] | null = null;
  private fish: FleetBoat[] | null = null;
  private tours: FleetBoat[] | null = null;
  private rings: THREE.InstancedMesh | null = null;
  private buoys: THREE.InstancedMesh | null = null;
  private sig = ''; // last source signature; rebuild entries only on change
  private wakeVisible = true;

  constructor(private game: Game) {
    this.resolve();
  }

  /** Cache source lists; re-resolve only while a source is missing. */
  private resolve(): boolean {
    if (!this.boatsRef) {
      const src: any = this.game.feature('Boats') ?? (this.game as any).boats;
      if (src) {
        this.boatsSrc = src;
        if (Array.isArray(src.boats)) this.boatsRef = src.boats as Boat[];
        if (!this.wake && src.wake && typeof src.wake === 'object') this.wake = src.wake as WakeInternals;
      }
    }
    if (!this.fleet) {
      const src: any = this.game.feature('FerryFleet') ?? (this.game as any).ferries;
      if (src) {
        this.fleet = src;
        if (Array.isArray(src.ferries)) this.ferries = src.ferries as FleetBoat[];
        if (Array.isArray(src.fish)) this.fish = src.fish as FleetBoat[];
        if (Array.isArray(src.tours)) this.tours = src.tours as FleetBoat[];
        if (src.rings instanceof THREE.InstancedMesh) this.rings = src.rings;
        if (src.buoys instanceof THREE.InstancedMesh) this.buoys = src.buoys;
      }
    }
    return !!(this.boatsRef?.length || this.ferries?.length || this.fish?.length || this.tours?.length);
  }

  private ride(): unknown {
    return this.game.player?.vehicle ?? (this.game as any).flying ?? null;
  }

  /** Rebuild the cached entry list when a source list changes size. */
  private syncEntries(): void {
    const sig = [this.boatsRef?.length ?? 0, this.ferries?.length ?? 0, this.fish?.length ?? 0, this.tours?.length ?? 0]
      .join(',');
    if (sig === this.sig) return;
    for (const e of this.entries) if (e.frozen && e.kind === 'boat') this.release(e.obj as Boat);
    this.entries.length = 0;
    this.frozenSet.clear();
    if (this.boatsRef) for (const b of this.boatsRef) this.entries.push({ kind: 'boat', obj: b, frozen: false, y: 0, rx: 0, rz: 0, lean: 0, dist: Infinity });
    const lists = [this.ferries, this.fish, this.tours];
    for (const list of lists) if (list) for (const b of list) this.entries.push({ kind: 'fleet', obj: b, frozen: false, y: 0, rx: 0, rz: 0, lean: 0, dist: Infinity });
    this.sig = sig;
  }

  private park(b: Boat): void { b.fxT = GATE; b.sprayT = GATE; b.smokeT = GATE; }
  private release(b: Boat): void { b.fxT = 0; b.sprayT = 0; b.smokeT = 0; }

  /** Expire live foam near a freezing boat so it does not linger in the pool. */
  private expireNear(b: Boat): void {
    const w = this.wake;
    if (!w || !w.age || !w.px || !w.pz || !w.life) return;
    const cap = Math.min(w.cap | 0, w.age.length, w.px.length, w.pz.length, w.life.length);
    const bx = b.position.x, bz = b.position.z;
    for (let i = 0; i < cap; i++) {
      if (w.age[i] >= w.life[i]) continue;
      const dx = w.px[i] - bx, dz = w.pz[i] - bz;
      if (dx * dx + dz * dz <= EXPIRY_R2) { w.age[i] = 98.5; }
    }
  }

  private isPlayerBoat(b: Boat): boolean {
    return b.driver === 'player' || this.boatsSrc?.active === b || (this.game as any).boating === b || this.ride() === b;
  }

  private isAboard(b: FleetBoat): boolean {
    return !!this.fleet && (this.fleet.riding === b || this.fleet.charter === b || this.ride() === b);
  }

  private freeze(e: Entry): void {
    if (e.kind === 'boat') {
      const b = e.obj as Boat;
      if (!b.vis) return;
      e.y = b.vis.position.y; e.rx = b.vis.rotation.x; e.rz = b.vis.rotation.z; e.lean = b.visLean;
      this.park(b);
      this.expireNear(b);
    } else {
      const g = (e.obj as FleetBoat).group;
      if (!g) return;
      e.y = g.position.y; e.rx = g.rotation.x; e.rz = g.rotation.z;
    }
    e.frozen = true;
    this.frozenSet.add(e.obj);
  }

  private unfreeze(e: Entry): void {
    if (!e.frozen) return;
    e.frozen = false;
    this.frozenSet.delete(e.obj);
    if (e.kind === 'boat') this.release(e.obj as Boat);
  }

  /** One 1 Hz pass over every cached entry. */
  private scan(): void {
    if (!this.resolve()) return;
    this.syncEntries();
    if (!this.entries.length) return;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    let boatTotal = 0, boatFrozen = 0;
    for (const e of this.entries) {
      const x = e.kind === 'boat' ? (e.obj as Boat).position?.x : (e.obj as FleetBoat).x;
      const z = e.kind === 'boat' ? (e.obj as Boat).position?.z : (e.obj as FleetBoat).z;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const dcx = x - cam.x, dcz = z - cam.z;
      const dCam2 = dcx * dcx + dcz * dcz;
      let dNear2 = dCam2;
      if (pp) { const dxp = x - pp.x, dzp = z - pp.z; const dP2 = dxp * dxp + dzp * dzp; if (dP2 < dNear2) dNear2 = dP2; }
      e.dist = Math.sqrt(dNear2);
      if (e.kind === 'boat') {
        boatTotal++;
        const b = e.obj as Boat;
        if (b.wreck || this.isPlayerBoat(b) || dNear2 < GUARD_D2) {
          this.unfreeze(e);
          continue;
        }
      } else if (this.isAboard(e.obj as FleetBoat) || dNear2 < GUARD_D2) {
        this.unfreeze(e);
        continue;
      }
      if (e.frozen) {
        if (dNear2 <= RESUME_D2) this.unfreeze(e);
        else if (e.kind === 'boat') this.park(e.obj as Boat); // re-park: fx may have reset a timer
      } else if (dNear2 > FREEZE_D2) {
        this.freeze(e);
      }
      if (e.kind === 'boat' && e.frozen) boatFrozen++;
    }
    // Shared wake mesh: hide only when every boat is frozen (no pop-in).
    if (this.wake?.mesh) {
      const hide = boatTotal > 0 && boatFrozen === boatTotal;
      if (hide !== !this.wakeVisible) { this.wake.mesh.visible = !hide; this.wakeVisible = !hide; }
    }
  }

  /** Hold frozen poses (after owners' updates). No allocation. */
  private hold(): void {
    for (const e of this.entries) {
      if (!e.frozen) continue;
      if (e.kind === 'boat') {
        const b = e.obj as Boat;
        if (!b.vis) continue;
        b.vis.rotation.x = e.rx;
        b.vis.rotation.z = e.rz;
        b.vis.position.y = e.y;
        b.visLean = e.lean;
      } else {
        const g = (e.obj as FleetBoat).group;
        if (!g) continue;
        g.position.y = e.y;
        g.rotation.x = e.rx;
        g.rotation.z = e.rz;
      }
    }
    // Frozen casting fish: park their net ring and buoys (indices follow
    // FerryFleet.updateBuoysRings order: rings for casting fish only,
    // 8 buoys per casting fish, in fish-list order).
    if (!this.rings || !this.buoys || !this.fish?.length) return;
    let ringDirty = false, buoyDirty = false, ri = 0, bi = 0;
    for (const b of this.fish) {
      if (!b.casting) continue;
      if (this.frozenSet.has(b)) {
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

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (this.frozenSet.size) this.hold();
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.scan();
  }

  /** Keep loaded while anything is frozen, so it can be handed back. */
  busy(): boolean { return this.frozenSet.size > 0; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.entries) if (e.frozen && e.kind === 'boat') this.release(e.obj as Boat);
    this.entries.length = 0;
    this.frozenSet.clear();
    if (this.wake?.mesh) this.wake.mesh.visible = true;
    this.wakeVisible = true;
    this.boatsSrc = null; this.boatsRef = null; this.wake = null;
    this.fleet = null; this.ferries = null; this.fish = null; this.tours = null;
    this.rings = null; this.buoys = null;
    this.sig = '';
  }
}
