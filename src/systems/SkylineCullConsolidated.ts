import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S2470 - Skyline Cull Consolidated: one 1 Hz visibility pass replacing the
 * three retired diet shells (SkylineFarDiet, SkylineBillboardFarDiet,
 * CloudCityFarDiet). Those shells only delegated to SkylineConsolidated /
 * SkyConsolidated, which freeze animation (matrixAutoUpdate / snapshots) but
 * never hide anything. This pass owns the other half of the job: VISIBILITY.
 *
 * Buckets by camera distance (edge distance for world-baked patches):
 *   near  d <= 250 m : full detail visible
 *   mid   250-600 m  : billboard only - billboard chunks stay, PBR facade
 *                      detail and skyline patches hide
 *   far   d > 600 m  : everything hidden
 * Hysteresis keeps the edges quiet: full restores at <= 230 m, far restores
 * to mid at <= 560 m. Nothing within 60 m of the camera, the player, or the
 * player's ride (vehicle ?? flying) is ever hidden, and no mesh (or ancestor)
 * flagged userData.landmark / hero / noBatch is ever touched.
 *
 * What is managed, and why only these: billboard-faces@ / billboard-backs@
 * chunks are static InstancedMeshes (FarCity only flips them at 700 m);
 * facade-pbr-* / pbr-facades patches are world-baked and rebuilt only when
 * the player changes chunk; cloud-city-blades is one InstancedMesh whose
 * matrices CloudCity rewrites but whose visibility nobody owns. Hero
 * skyline towers and the live / living billboards already drive their own
 * per-frame visibility (HeroSkylinePbr VIS_DIST 620, MAX_DIST 600), so this
 * pass only tracks them for the bucket counts and never writes their
 * visible flag - no fight with owners. Animation freezing stays with
 * SkylineConsolidated / SkyConsolidated (350/300 m); this pass only hides.
 *
 * Perf: discovery is a two-level walk (scene.children + direct children,
 * like SkylineConsolidated.scanMissing) on a 30 s drop timer (5 s until the
 * first scan finds anything), never in update(). The 1 Hz pass loops over a
 * cached registry with squared distances, allocates nothing, and touches
 * visible only when a bucket changes. No scene.traverse, no per-frame work.
 */

const NEAR_M = 250, NEAR_BACK_M = 230, FAR_M = 600, FAR_BACK_M = 560, PROTECT_M = 60;
const NEAR_D2 = NEAR_M * NEAR_M, NEAR_BACK_D2 = NEAR_BACK_M * NEAR_BACK_M;
const FAR_D2 = FAR_M * FAR_M, FAR_BACK_D2 = FAR_BACK_M * FAR_BACK_M, PROTECT_D2 = PROTECT_M * PROTECT_M;
const RESCAN_S = 5, RESCAN_DROP_S = 30;

/** Mirror of CloudCity ISLES centres (x, z only; blades live ~6 m above y). */
const ISLANDS: readonly (readonly [number, number])[] = [
  [180, 560], [300, 640], [240, 720], [120, 660], [360, 580],
];
const PATCH_NAMES = new Set(['pbr-facades', 'facade-pbr-0', 'facade-pbr-1', 'facade-pbr-2', 'facade-pbr-3']);

/** 0 full, 1 billboard-only, 2 far hidden. */
type Bucket = 0 | 1 | 2;

interface Entry {
  mesh: THREE.Mesh;
  kind: 'faces' | 'detail' | 'blades';
  cx: number; cz: number; radius: number; // blades: nearest-island distance is used instead
  bucket: Bucket;
  geo: THREE.BufferGeometry | null; // detail only: last geometry bounds were read from
  hasBounds: boolean; // detail only
}

export class SkylineCullConsolidated implements System {
  private entries: Entry[] = [];
  private scanned = false;
  private rescanAt = 0;
  private acc = 0;
  private passes = 0;
  private hides = 0;
  private shows = 0;
  private disposed = false;
  private rideX = 0; private rideZ = 0; private hasRide = false;

  constructor(private game: Game) {
    (game as any).skylineCullConsolidated = this;
  }

  /** Resolve the player's ride once per pass; fall back to the player when on foot. */
  private resolveRide(): void {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    this.hasRide = !!pos && Number.isFinite(pos.x) && Number.isFinite(pos.z);
    if (this.hasRide) { this.rideX = pos.x; this.rideZ = pos.z; }
    else if (this.game.player) { this.rideX = this.game.player.position.x; this.rideZ = this.game.player.position.z; }
  }

  private protectedNear(x: number, z: number, cam: THREE.Vector3): boolean {
    if ((x - cam.x) * (x - cam.x) + (z - cam.z) * (z - cam.z) <= PROTECT_D2) return true;
    if ((x - this.game.player.position.x) * (x - this.game.player.position.x) +
        (z - this.game.player.position.z) * (z - this.game.player.position.z) <= PROTECT_D2) return true;
    return this.hasRide && (x - this.rideX) * (x - this.rideX) + (z - this.rideZ) * (z - this.rideZ) <= PROTECT_D2;
  }

  /** Never hide a landmark / hero / noBatch mesh or anything under one. */
  private blocked(o: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      const u = p.userData as Record<string, unknown> | undefined;
      if (u && (u.landmark === true || u.hero === true || u.noBatch === true)) return true;
    }
    return false;
  }

  /** Chunk centre in metres from a `name@ix,iz` suffix: keys are 256 m grid indices (Materials.chunked). */
  private chunkCentre(name: string): { x: number; z: number } | null {
    const at = name.indexOf('@');
    if (at < 0) return null;
    const comma = name.indexOf(',', at + 1);
    if (comma < 0) return null;
    const ix = Number(name.slice(at + 1, comma)), iz = Number(name.slice(comma + 1));
    return Number.isFinite(ix) && Number.isFinite(iz) ? { x: (ix + 0.5) * 256, z: (iz + 0.5) * 256 } : null;
  }

  /** Two-level discovery only: scene.children and their direct children. */
  private discover(): void {
    const scene = this.game.gfx?.scene; if (!scene) return;
    let found = 0;
    const visit = (o: THREE.Object3D): void => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || this.blocked(mesh)) return;
      const name = mesh.name;
      if (name.startsWith('billboard-faces@') || name.startsWith('billboard-backs@')) {
        const c = this.chunkCentre(name);
        if (!c || this.entries.some((e) => e.mesh === mesh)) return;
        // Prefer the real instance bounding sphere over the 256 m grid centre.
        try { (mesh as THREE.InstancedMesh).computeBoundingSphere(); } catch { /* fall back to grid centre */ }
        const s = (mesh as THREE.InstancedMesh).boundingSphere;
        const entry: Entry = { mesh, kind: 'faces', cx: c.x, cz: c.z, radius: 0, bucket: 0, geo: null, hasBounds: true };
        if (s && Number.isFinite(s.center.x) && Number.isFinite(s.center.z)) {
          entry.cx = s.center.x; entry.cz = s.center.z;
          entry.radius = Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 0;
        }
        this.entries.push(entry);
        found++;
      } else if (name === 'cloud-city-blades' && !this.entries.some((e) => e.mesh === mesh)) {
        this.entries.push({ mesh, kind: 'blades', cx: ISLANDS[0][0], cz: ISLANDS[0][1], radius: 0, bucket: 0, geo: null, hasBounds: true });
        found++;
      } else if (PATCH_NAMES.has(name) && !this.entries.some((e) => e.mesh === mesh)) {
        const geo = mesh.geometry;
        if (!geo?.attributes?.position || geo.attributes.position.count === 0) return; // empty until a rebuild fills it
        this.entries.push({ mesh, kind: 'detail', cx: 0, cz: 0, radius: 0, bucket: 0, geo: null, hasBounds: false });
        found++;
      }
    };
    for (const child of scene.children) {
      visit(child);
      for (const grand of child.children) visit(grand);
    }
    if (found || this.entries.length) this.scanned = true;
  }

  /** Detail patches are world-baked: refresh centre / radius only when the geometry object changes. */
  private refreshBounds(e: Entry): void {
    if (e.geo === e.mesh.geometry && e.hasBounds) return;
    e.geo = e.mesh.geometry;
    if (!e.geo?.boundingSphere) e.geo?.computeBoundingSphere();
    const s = e.geo?.boundingSphere;
    if (s && Number.isFinite(s.center.x) && Number.isFinite(s.center.z)) {
      e.cx = s.center.x; e.cz = s.center.z;
      e.radius = Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 0;
      e.hasBounds = true;
    } else {
      e.hasBounds = false; // empty geometry: stay untouched until a rebuild fills it
    }
  }

  /** Nearest-island squared distance for the blades mesh; blades move with the islands. */
  private bladesDist2(cam: THREE.Vector3): number {
    let best = Infinity;
    for (let i = 0; i < ISLANDS.length; i++) {
      const dx = ISLANDS[i][0] - cam.x, dz = ISLANDS[i][1] - cam.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return best;
  }

  /** Cloud City rides / zips and on-island players keep the blades live. */
  private bladesHeld(): boolean {
    try {
      const city = this.game.feature<{ debug?: () => { mode?: string; riders?: number } }>('CloudCity')
        ?? (this.game as any).cloudCity as { debug?: () => { mode?: string; riders?: number } } | undefined;
      const d = city?.debug?.();
      if (d && (d.mode === 'ride' || d.mode === 'zip' || (d.riders ?? 0) > 0)) return true;
    } catch { /* CloudCity absent: decide on distance alone */ }
    return false;
  }

  /** Bucket from a squared distance, with hysteresis against the current bucket. */
  private decide(bucket: Bucket, d2: number): Bucket {
    if (bucket === 0) {
      if (d2 > FAR_D2) return 2;
      if (d2 > NEAR_D2) return 1;
      return 0;
    }
    if (bucket === 1) {
      if (d2 > FAR_D2) return 2;
      if (d2 <= NEAR_BACK_D2) return 0;
      return 1;
    }
    if (d2 <= NEAR_BACK_D2) return 0;
    if (d2 <= FAR_BACK_D2) return 1;
    return 2;
  }

  private setVisible(e: Entry, visible: boolean): void {
    if (e.mesh.visible === visible) return;
    e.mesh.visible = visible;
    visible ? this.shows++ : this.hides++;
  }

  private pass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    this.passes++;
    if (this.game.time >= this.rescanAt) {
      this.rescanAt = this.game.time + (this.scanned ? RESCAN_DROP_S : RESCAN_S);
      this.discover();
    }
    const cam = this.game.gfx.camera.position;
    this.resolveRide();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (!e.mesh.parent) { this.entries.splice(i, 1); this.rescanAt = this.game.time + RESCAN_DROP_S; continue; }
      if (e.kind === 'detail') {
        this.refreshBounds(e);
        if (!e.hasBounds) continue;
      }
      if (e.kind === 'blades') {
        if (this.bladesHeld()) { if (e.bucket !== 0) { e.bucket = 0; this.setVisible(e, true); } continue; }
        const d2 = this.bladesDist2(cam);
        // Protect any island within 60 m of the camera / player / ride.
        let near = false;
        for (let k = 0; k < ISLANDS.length && !near; k++) near = this.protectedNear(ISLANDS[k][0], ISLANDS[k][1], cam);
        if (near) { if (e.bucket !== 0) { e.bucket = 0; this.setVisible(e, true); } continue; }
        const next = this.decide(e.bucket, d2);
        if (next !== e.bucket) { e.bucket = next; this.setVisible(e, next !== 2); } // mid keeps blades; only far hides
        continue;
      }
      const dx = e.cx - cam.x, dz = e.cz - cam.z;
      const d2 = e.radius > 0 ? Math.max(0, Math.sqrt(dx * dx + dz * dz) - e.radius) ** 2 : dx * dx + dz * dz;
      if (this.protectedNear(e.cx, e.cz, cam)) {
        if (e.bucket !== 0) { e.bucket = 0; this.setVisible(e, true); }
        continue;
      }
      const next = this.decide(e.bucket, d2);
      if (next === e.bucket) continue;
      e.bucket = next;
      // faces stay visible in near and mid (billboard only); detail only in near.
      this.setVisible(e, e.kind === 'faces' ? next !== 2 : next === 0);
    }
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    if ((this.acc += dt) < 1) return;
    this.acc = 0;
    try { this.pass(); } catch { /* a diet must never break the city */ }
  }

  debug() {
    let faces = 0, detail = 0, blades = 0, hidden = 0, mid = 0;
    for (const e of this.entries) {
      if (e.kind === 'faces') faces++; else if (e.kind === 'detail') detail++; else blades++;
      if (e.bucket === 2) hidden++; else if (e.bucket === 1) mid++;
    }
    return {
      active: this.passes > 0,
      visible: this.entries.some((e) => e.mesh.visible),
      entries: this.entries.length, faces, detail, blades, hidden, mid,
      passes: this.passes, hides: this.hides, shows: this.shows,
      nearM: NEAR_M, farM: FAR_M, protectM: PROTECT_M,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.entries) e.mesh.visible = true; // hand every mesh back to its owner
    this.entries = [];
    delete (this.game as any).skylineCullConsolidated;
  }
}
