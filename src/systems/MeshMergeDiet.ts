import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { meshMerge } from '../render/MeshMerge';

/**
 * S808 [P] Mesh Merge Diet - far static batches merge harder.
 *
 * MeshMerge (src/render/MeshMerge.ts) batches static meshes that share one
 * material object into a BatchedMesh, keyed by `material.id | attribute
 * signature | receiveShadow | renderOrder | layers`. It exposes no per-group
 * tier, so this diet drives the two levers it does expose, never wrapping it:
 *
 *   meshMerge.tune.staticS / gapMs / rebuildS  (normal vs aggressive scan/build)
 *   meshMerge.prebuild                         (keep scanning while disabled)
 *
 * S2443: the pass is gated on a 100 m camera cell, not a clock. update()
 * only floors the camera position into (cellX, cellZ); while the camera
 * stays in the cached cell the pass is skipped entirely (zero cost,
 * standing still is free), and a cell change runs exactly one pass, so
 * driving in a straight line re-keys the far batches once per cell.
 * That pass walks the CACHED list of eligible top-level static groups.
 * Groups beyond 150 m from game.gfx.camera are flagged `userData.hbDietFar`
 * and, while any group is flagged, MeshMerge runs its aggressive tier
 * (static detected in 2 s instead of 12, a build every 100 ms instead of
 * 1 s, rebuilds every 5 s instead of 15) so far statics collapse into
 * fewer draws sooner. Within 110 m the flag is deleted and the captured
 * baseline tune is restored (40 m hysteresis, so the tier cannot flap).
 * Nothing within 60 m of the camera or of the player's ride
 * (vehicle ?? flying) is ever flagged, whatever the far distances say:
 * near dressing stays unmerged.
 *
 * Eligibility, decided once at discovery and re-verified every pass:
 *  - top-level Group, not a mesh / instanced / skinned / batched mesh;
 *  - no `userData.noBatch / dynamic / noCull / hero / landmark / vehicle`
 *    on the group or its anchor mesh, and no vehicle / character / player /
 *    hero name anywhere on that path - noBatch groups are never touched;
 *  - majority of sampled descendant meshes use shared Mats materials
 *    (`material.userData.sharedMat`), single opaque material, so only
 *    shared-material batches merge harder;
 *  - static: the anchor mesh's world translation has not moved > 0.5 m
 *    since discovery. Movers are dropped from the cache for good.
 *
 * Perf: one cached group list, one chunked discovery walk (reset every
 * 12 camera cells so streamed-in features get picked up), one distance
 * pass per cell change only, reused vectors, no allocation per frame.
 */

const CELL_M = 100; // camera cell edge: the pass re-runs only on a cell change
const NEAR_PROTECT = 60; // never flag anything within this of camera or ride
const FAR_ON = 150; // camera distance that flags a group for the aggressive tier
const FAR_OFF = 110; // ...and restores the normal tier (40 m hysteresis)
const STATIC_EPS = 0.5; // metres of anchor movement that disqualifies a group
const SAMPLE_MAX = 40; // descendant meshes sampled per group at discovery
const MIN_SHARED = 2; // at least this many shared-material meshes in the sample
const DISCOVER_BUDGET = 2000; // nodes per cell-change pass while discovering
const REDISCOVER_CELLS = 12; // re-walk the scene every 12 camera cells (~1.2 km)

// something is always > 150 m away, so this tier was permanent: a rebuild every 100 ms while features stream in and out. Normal timings now
const AGGRESSIVE = { staticS: 12, gapMs: 1000, rebuildS: 15 };
const PROTECT_RE = /vehicle|^Character|player|hero/i;

interface Entry {
  root: THREE.Object3D;
  anchor: THREE.Mesh; // representative mesh, world position sampled at discovery
  ax: number; ay: number; az: number; // anchor world position at discovery
  far: boolean; // hbDietFar currently set by this pass
  dead: boolean; // moved / detached / re-flagged: never used again this discovery cycle
}

export class MeshMergeDiet implements System {
  private passes = 0; // cell-change passes only
  private cellX = 0;
  private cellZ = 0;
  private cellSeen = false;
  private entries = new Map<THREE.Object3D, Entry>();
  private stack: THREE.Object3D[] = [];
  private discovering = false;
  private rediscoverAt = 0;
  private baseline: { staticS: number; gapMs: number; rebuildS: number } | null = null;
  private tier: 'normal' | 'aggressive' | 'off' = 'off';
  private camPos = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private far = 0;
  private near = 0;
  private dynamic = 0;
  private protectNear = 0; // entries inside 60 m of camera / ride on the last pass
  private protectedCount = 0;
  private rideX = 0;
  private rideZ = 0;
  private hasRide = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).meshMergeDiet = this;
  }

  dispose() {
    this.disposed = true;
    for (const e of this.entries.values()) if (e.far) delete e.root.userData.hbDietFar;
    this.entries.clear();
    this.stack.length = 0;
    this.restoreTune();
    delete (this.game as any).meshMergeDiet;
  }

  // ------------------------------------------------------------------ helpers

  private protectedPath(o: THREE.Object3D): boolean {
    for (let n: THREE.Object3D | null = o; n && n !== this.game.gfx.scene; n = n.parent) {
      const ud = n.userData;
      if (ud.noBatch || ud.dynamic || ud.noCull || ud.hero || ud.landmark || ud.vehicle) return true;
      if (n.name && PROTECT_RE.test(n.name)) return true;
    }
    return false;
  }

  /** Sampled descendant meshes of a top-level group: shared-material majority? */
  private sample(root: THREE.Object3D): { anchor: THREE.Mesh | null; shared: number; total: number } {
    const stack: THREE.Object3D[] = [...root.children];
    let anchor: THREE.Mesh | null = null;
    let shared = 0, total = 0;
    while (stack.length && total < SAMPLE_MAX) {
      const o = stack.pop()!;
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m as unknown as THREE.SkinnedMesh).isSkinnedMesh || (m as any).isBatchedMesh) continue;
      if (!anchor) anchor = m;
      const mat = m.material;
      if (Array.isArray(mat) || !mat || mat.transparent || mat.blending !== THREE.NormalBlending) continue;
      total++;
      if ((mat.userData as any)?.sharedMat === true) shared++;
    }
    return { anchor, shared, total };
  }

  private discoverStep() {
    if (!this.discovering) {
      if (this.passes < this.rediscoverAt) return;
      this.rediscoverAt = this.passes + REDISCOVER_CELLS;
      this.discovering = true;
      this.stack.push(this.game.gfx.scene);
    }
    let n = 0;
    const st = this.stack;
    while (st.length && n < DISCOVER_BUDGET) {
      const o = st.pop()!;
      n++;
      // only direct children of the scene are candidate groups; never walk
      // into one already cached / protected / a mesh, and never into the
      // batch roots MeshMerge and StaticBatch own
      if (o !== this.game.gfx.scene) {
        if (o.parent !== this.game.gfx.scene || this.entries.has(o)) continue;
        if (o.type !== 'Group' || o.userData.noBatch || o.userData.dynamic || o.userData.noCull || o.userData.hero || o.userData.landmark || o.userData.vehicle) {
          this.protectedCount++;
          continue;
        }
        if (o.name && PROTECT_RE.test(o.name)) { this.protectedCount++; continue; }
        if (o.name === 'mesh-merge' || o.name === 'static-batch' || o.name.startsWith('shared-inst')) { this.protectedCount++; continue; }
        const s = this.sample(o);
        if (s.anchor && s.shared >= MIN_SHARED && s.shared * 2 >= s.total && !this.protectedPath(s.anchor)) {
          this.anchorWorld(s.anchor);
          this.entries.set(o, { root: o, anchor: s.anchor, ax: this.tmp.x, ay: this.tmp.y, az: this.tmp.z, far: false, dead: false });
        }
      }
      if (o === this.game.gfx.scene) {
        const ch = o.children;
        for (let i = 0; i < ch.length; i++) st.push(ch[i]);
      }
    }
    if (!st.length) this.discovering = false;
  }

  private anchorWorld(m: THREE.Mesh) {
    m.getWorldPosition(this.tmp);
  }

  /** Cache the player's ride position (vehicle ?? flying) into rideX/rideZ. */
  private ridePos() {
    const src = (this.game.player?.vehicle ?? (this.game as any).flying) as any;
    const p = src?.position ?? src?.mesh?.position ?? src?.root?.position
      ?? src?.model?.group?.position ?? src?.group?.position;
    if (!p) { this.hasRide = false; return; }
    this.rideX = p.x; this.rideZ = p.z; this.hasRide = true;
  }

  // ------------------------------------------------------------------ pass

  private pass() {
    this.passes++;
    this.discoverStep();
    const cam = this.game.gfx.camera;
    cam.getWorldPosition(this.camPos);
    this.ridePos();
    let far = 0, near = 0, dynamic = 0, protectNear = 0;
    for (const e of this.entries.values()) {
      if (e.dead) continue;
      const root = e.root;
      if (!root.parent || root.userData.noBatch || root.userData.dynamic || root.userData.hero || root.userData.landmark) {
        if (e.far) { delete root.userData.hbDietFar; e.far = false; }
        e.dead = true; dynamic++; continue;
      }
      // static check: anchor world position must not have moved
      this.anchorWorld(e.anchor);
      if (Math.abs(this.tmp.x - e.ax) > STATIC_EPS || Math.abs(this.tmp.y - e.ay) > STATIC_EPS || Math.abs(this.tmp.z - e.az) > STATIC_EPS || !e.anchor.parent) {
        if (e.far) { delete root.userData.hbDietFar; e.far = false; }
        e.dead = true; dynamic++; continue;
      }
      const dx = this.tmp.x - this.camPos.x, dz = this.tmp.z - this.camPos.z;
      const d2 = dx * dx + dz * dz;
      // 60 m exclusion wins over the far distances: near dressing, and
      // anything beside the player's ride, is never flagged for merging.
      let protectedNear = d2 <= NEAR_PROTECT * NEAR_PROTECT;
      if (!protectedNear && this.hasRide) {
        const rx = this.tmp.x - this.rideX, rz = this.tmp.z - this.rideZ;
        protectedNear = rx * rx + rz * rz <= NEAR_PROTECT * NEAR_PROTECT;
      }
      if (protectedNear) {
        if (e.far) { delete root.userData.hbDietFar; e.far = false; }
        near++; protectNear++; continue;
      }
      if (e.far) {
        if (d2 <= FAR_OFF * FAR_OFF) { delete root.userData.hbDietFar; e.far = false; near++; }
        else far++;
      } else if (d2 > FAR_ON * FAR_ON) {
        root.userData.hbDietFar = true; e.far = true; far++;
      } else near++;
    }
    this.far = far; this.near = near; this.dynamic = dynamic; this.protectNear = protectNear;
    this.applyTier(far > 0);
  }

  private applyTier(aggressive: boolean) {
    if (!meshMerge.enabled) {
      if (this.tier !== 'off') { this.tier = 'off'; this.restoreTune(); }
      return;
    }
    if (aggressive) {
      if (this.tier === 'aggressive') return;
      if (!this.baseline) this.baseline = { ...meshMerge.tune };
      meshMerge.tune.staticS = Math.min(this.baseline.staticS, AGGRESSIVE.staticS);
      meshMerge.tune.gapMs = Math.min(this.baseline.gapMs, AGGRESSIVE.gapMs);
      meshMerge.tune.rebuildS = Math.min(this.baseline.rebuildS, AGGRESSIVE.rebuildS);
      meshMerge.prebuild = true;
      this.tier = 'aggressive';
    } else {
      if (this.tier === 'normal') return;
      this.restoreTune();
      this.tier = 'normal';
    }
  }

  private restoreTune() {
    if (!this.baseline) return;
    meshMerge.tune.staticS = this.baseline.staticS;
    meshMerge.tune.gapMs = this.baseline.gapMs;
    meshMerge.tune.rebuildS = this.baseline.rebuildS;
    this.baseline = null;
  }

  update(_dt: number) {
    if (this.disposed) return;
    // Cell gate only: two floors and two compares, no allocation. Inside
    // the cached 100 m cell the pass is skipped entirely; a cell change
    // runs exactly one pass.
    const p = this.game.gfx.camera.position;
    const cx = Math.floor(p.x / CELL_M), cz = Math.floor(p.z / CELL_M);
    if (this.cellSeen && cx === this.cellX && cz === this.cellZ) return;
    this.cellX = cx; this.cellZ = cz; this.cellSeen = true;
    try { this.pass(); } catch { /* a diet must never break the render */ }
  }

  debug() {
    return {
      active: this.passes > 0 && !this.disposed,
      visible: this.far > 0,
      tier: this.tier,
      cell: [this.cellX, this.cellZ],
      cellSeen: this.cellSeen,
      groups: this.entries.size,
      far: this.far,
      near: this.near,
      nearProtect: this.protectNear,
      dynamic: this.dynamic,
      protected: this.protectedCount,
      discovering: this.discovering,
      passes: this.passes,
      tune: { ...meshMerge.tune },
      meshMergeEnabled: meshMerge.enabled,
      mergeGroups: meshMerge.stats.groups,
      mergeBuilt: meshMerge.stats.built,
      mergeMembers: meshMerge.stats.members,
      mergeShown: meshMerge.stats.shown,
    };
  }
}
