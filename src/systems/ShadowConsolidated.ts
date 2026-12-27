import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S1515 Shadow Consolidation - one shadow pass, no fighting lights.
 *
 * Replaces ShadowDiet2 (small props, 60/40 m), ShadowDiet3 (all
 * casters, 250/180 m) and ShadowFarDiet (non-hero, 150/110 m). Those
 * three scanned casters on their own clocks and fought over the same
 * `castShadow` flag, so a mesh could flicker as each pass restored
 * what another had dieted. Verified first:
 *  - ShadowDiet2 / ShadowDiet3 / ShadowFarDiet are the only shadow
 *    diets in the tree; all three are 1 Hz, cached-list, matrixWorld
 *    passes that yield to FrameGovernor's emergency 30 m diet. The
 *    widest hysteresis in the stack was ShadowDiet3's 70 m band.
 *  - FrameGovernor (src/render/FrameGovernor.ts) still owns the
 *    emergency layer, so this pass yields to it exactly as the old
 *    three did: restore everything we dieted and let it own the flag.
 *  - The player's ride is `game.player.vehicle ?? game.flying`. A
 *    Vehicle carries `mesh` (a Group); flying craft carry `mesh`,
 *    `root`, or `model.group` (PlayerHeli's Craft). All three shapes
 *    are resolved here, with `position` as a distance fallback.
 *
 * The one rule (1 Hz pass only, one cached caster list):
 *  - full shadows inside 300 m of the camera, off beyond 350 m
 *    (50 m hysteresis band, so a street switches once, not per pass);
 *  - never touch a caster within 60 m of the camera or of the
 *    player's ride, and never touch the player vehicle or player mesh;
 *  - never touch hero / landmark / skyline / noBatch / noShadowDiet
 *    subtrees, skinned or instanced meshes. `receiveShadow` is never
 *    touched. Only meshes already casting at cache-build time are
 *    tracked; merged static batches and SharedInst markers already
 *    ship with castShadow = false and are skipped for free.
 *
 * Perf: update() is a timer gate - the pass runs once per second and
 * reuses matrixWorld from the last rendered frame instead of
 * getWorldPosition, so there is no per-frame work, no scene traversal
 * and no allocation in the hot path. The cache is rebuilt only when
 * the scene root child count changes (features streamed in/out) or
 * every 30 s. When the last rebuild found no casters, passes early
 * return until the world changes or the sweep timer elapses.
 */

const PASS_S = 1;
const OFF_DIST = 350; // beyond this, casters stop casting
const ON_DIST = 300; // within this, they resume (50 m hysteresis)
const NEAR_DIST = 60; // never touch a caster closer than this to camera / ride
const REBUILD_S = 30;

const OFF2 = OFF_DIST * OFF_DIST;
const ON2 = ON_DIST * ON_DIST;
const NEAR2 = NEAR_DIST * NEAR_DIST;
const OWN = 'hbShadowConsolidated';

interface Entry {
  mesh: THREE.Mesh;
  /** true while we own castShadow === false for this mesh */
  dieted: boolean;
  /** castShadow value recorded when the mesh was first adopted */
  original: boolean;
  /** hero / landmark / skyline / noBatch subtree: cached at rebuild, never dieted */
  fixed: boolean;
}

export class ShadowConsolidated implements System {
  private acc = 0; // first pass on the first frame
  private entries: Entry[] = [];
  private childCount = -1;
  private rebuildTimer = REBUILD_S;
  private passes = 0;
  private dieted = 0;
  private near = 0;
  private yielded = false;
  private disposed = false;
  /** Reused per pass: protected roots (player mesh + ride root). */
  private roots: THREE.Object3D[] = [];

  constructor(private game: Game) {
    (game as any).shadowConsolidated = this;
  }

  dispose() {
    this.disposed = true;
    this.restoreAll();
    this.entries.length = 0;
    delete (this.game as any).shadowConsolidated;
  }

  /** True while this system owns the mesh's `castShadow === false`. */
  isDieted(mesh: THREE.Mesh): boolean {
    return (mesh.userData as Record<string, unknown>)[OWN] === true;
  }

  /** Resolve a vehicle / flying craft to its scene root, if any. */
  private rideRoot(ride: unknown): THREE.Object3D | null {
    if (!ride || typeof ride !== 'object') return null;
    const r = ride as Record<string, unknown>;
    const direct = r.mesh ?? r.root;
    if (direct && typeof (direct as THREE.Object3D).isObject3D === 'boolean') return direct as THREE.Object3D;
    const model = r.model as Record<string, unknown> | undefined;
    if (model) {
      const group = model.group;
      if (group && typeof (group as THREE.Object3D).isObject3D === 'boolean') return group as THREE.Object3D;
      if (typeof model.isObject3D === 'boolean') return model as unknown as THREE.Object3D;
    }
    return null;
  }

  /** Static hero / landmark / skyline protection (flags + names), no roots. */
  private isFixedProtected(o: THREE.Object3D): boolean {
    let n: THREE.Object3D | null = o;
    while (n) {
      const ud = n.userData as Record<string, unknown> | undefined;
      if (ud && (ud.hero === true || ud.landmark === true || ud.noBatch === true || ud.noShadowDiet === true)) return true;
      const name = n.name.toLowerCase();
      if (name.includes('hero') || name.includes('landmark') || name.includes('skyline')) return true;
      n = n.parent;
    }
    return false;
  }

  /** Player mesh / current ride subtrees are sacred (roots change with the ride). */
  private inRoots(o: THREE.Object3D): boolean {
    let n: THREE.Object3D | null = o;
    while (n) {
      for (let i = 0; i < this.roots.length; i++) if (n === this.roots[i]) return true;
      n = n.parent;
    }
    return false;
  }

  /** (Re)build the cached caster list. The only scene traverse in this file. */
  private rebuild(): void {
    const scene = this.game.gfx.scene;
    this.roots.length = 0;
    const playerMesh: THREE.Object3D | null = (this.game.player as any)?.mesh ?? null;
    if (playerMesh) this.roots.push(playerMesh);
    const rideRoot = this.rideRoot(this.game.player?.vehicle ?? (this.game as any).flying);
    if (rideRoot) this.roots.push(rideRoot);
    // Carry dieted state across the rebuild so a streamed-in feature
    // does not resurrect a shadow we already switched off.
    const wasDieted = new Set<THREE.Mesh>();
    for (const e of this.entries) if (e.dieted) wasDieted.add(e.mesh);
    const next: Entry[] = [];
    scene.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const mesh = o as THREE.Mesh;
      if ((mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh || (mesh as unknown as THREE.InstancedMesh).isInstancedMesh) return;
      const ud = mesh.userData as Record<string, unknown> | undefined;
      // Legacy diet flags: the old systems are unregistered, so a
      // flagged non-caster is ours to take over, not a mesh that
      // never cast.
      const legacy = ud && (ud.hbShadowDiet2 === true || ud.hbShadowDiet3 === true || ud.hbShadowFarDiet === true);
      if (!mesh.castShadow && !this.isDieted(mesh) && !legacy) return;
      if (this.inRoots(mesh)) return;
      if (legacy) { delete ud!.hbShadowDiet2; delete ud!.hbShadowDiet3; delete ud!.hbShadowFarDiet; }
      next.push({ mesh, dieted: this.isDieted(mesh) && wasDieted.has(mesh), original: true, fixed: this.isFixedProtected(mesh) });
      // A legacy-flagged mesh that is not casting is dieted by whoever
      // set the flag; take over its restore duty.
      if (legacy && !mesh.castShadow) {
        const entry = next[next.length - 1];
        entry.dieted = true;
        (mesh.userData as Record<string, unknown>)[OWN] = true;
      }
    });
    this.entries = next;
    this.childCount = scene.children.length;
    this.rebuildTimer = REBUILD_S;
  }

  private restoreAll(): void {
    for (const e of this.entries) {
      if (e.dieted && e.mesh.parent) {
        e.mesh.castShadow = e.original;
        delete (e.mesh.userData as Record<string, unknown>)[OWN];
      }
      e.dieted = false;
    }
    this.dieted = 0;
  }

  private handBack(e: Entry): void {
    if (e.dieted && e.mesh.parent) {
      e.mesh.castShadow = e.original;
      delete (e.mesh.userData as Record<string, unknown>)[OWN];
    }
    e.dieted = false;
  }

  private pass(): void {
    this.passes++;
    const g = this.game;
    const cam = g.gfx.camera;
    if (!cam) return;

    // Yield to the emergency governor while its 30 m diet is engaged:
    // hand every shadow back and let it own the flag until it recovers.
    let fgDiet = false;
    try { fgDiet = g.feature<any>('FrameGovernor')?.debug?.()?.shadowDiet === true; } catch { /* optional */ }
    if (fgDiet) {
      if (!this.yielded && this.dieted > 0) this.restoreAll();
      this.yielded = true;
      return;
    }
    this.yielded = false;

    // Rebuild only when the world actually changed (or rarely, as a
    // sweep). With no live casters, early return until then.
    this.rebuildTimer -= PASS_S;
    if (this.childCount !== g.gfx.scene.children.length || this.rebuildTimer <= 0) {
      this.rebuild();
    } else if (this.entries.length === 0) {
      return;
    }

    this.roots.length = 0;
    const playerMesh: THREE.Object3D | null = (g.player as any)?.mesh ?? null;
    if (playerMesh) this.roots.push(playerMesh);
    const ride = g.player?.vehicle ?? (g as any).flying;
    const rideRoot = this.rideRoot(ride);
    if (rideRoot) this.roots.push(rideRoot);
    // Ride position: prefer the root's last rendered matrix, fall
    // back to the ride's own position vector.
    let hasRide = false, rx = 0, ry = 0, rz = 0;
    if (rideRoot) {
      const m = rideRoot.matrixWorld.elements;
      rx = m[12]; ry = m[13]; rz = m[14];
      hasRide = true;
    } else if (ride && typeof (ride as any).position?.x === 'number') {
      const p = (ride as any).position as { x: number; y: number; z: number };
      rx = p.x; ry = p.y; rz = p.z;
      hasRide = true;
    }

    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    let dieted = 0;
    let near = 0;

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const mesh = e.mesh;
      if (!mesh.parent) { // streamed out / removed: drop it, restore nothing
        e.dieted = false;
        this.entries.splice(i, 1);
        i--;
        continue;
      }
      // Player swapped rides since the last rebuild, or a hero flag landed
      // on this subtree: hand it back. Static flags are cached per rebuild,
      // so the per-pass walk only checks the player / ride roots.
      if (e.fixed || this.inRoots(mesh)) {
        if (e.dieted) this.handBack(e);
        continue;
      }
      // Last rendered frame's world matrix: no recompose, no allocation.
      const m = mesh.matrixWorld.elements;
      const dx = m[12] - cx, dy = m[13] - cy, dz = m[14] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < ON2) near++; // inside the full-shadow range (counted once)
      if (d2 < NEAR2) { // untouchable zone around the camera
        if (e.dieted) this.handBack(e);
        continue;
      }
      if (hasRide) {
        const rdx = m[12] - rx, rdy = m[13] - ry, rdz = m[14] - rz;
        if (rdx * rdx + rdy * rdy + rdz * rdz < NEAR2) { // untouchable around the ride
          if (e.dieted) this.handBack(e);
          continue;
        }
      }
      if (e.dieted) {
        if (d2 < ON2) { // hysteresis band crossed back: resume
          this.handBack(e);
        } else {
          dieted++;
        }
      } else if (d2 > OFF2 && mesh.castShadow) {
        mesh.castShadow = false;
        (mesh.userData as Record<string, unknown>)[OWN] = true;
        e.dieted = true;
        dieted++;
      }
    }
    this.dieted = dieted;
    this.near = near;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = PASS_S;
    try { this.pass(); } catch { /* a diet must never break the frame */ }
  }

  debug() {
    return {
      active: this.entries.length > 0,
      visible: this.entries.length > 0 && (this.near > 0 || this.dieted > 0),
      tracked: this.entries.length,
      dieted: this.dieted,
      near: this.near,
      offDist: OFF_DIST,
      onDist: ON_DIST,
      nearDist: NEAR_DIST,
      passes: this.passes,
      yieldedToFrameGovernor: this.yielded,
    };
  }
}
