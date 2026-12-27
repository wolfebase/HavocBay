/**
 * S1064 - PBR Patch Far Diet. Far PBR patches go still, near patches shine.
 *
 * PbrCity (src/world/PbrCity.ts: one facade mesh) and
 * FacadePbr (src/world/FacadePbr.ts: four patch meshes) bake their geometry
 * in world space and drive the shine from shaders: a distance fade plus the
 * shared global uWet wet hook (src/render/Gfx.ts). There is no per-mesh wet
 * or refresh flag to switch, so this system does not duplicate any of their
 * rendering. It only stops the renderer recomputing a patch mesh's matrix
 * once the patch content itself is far from the camera, and lets it resume
 * as the player approaches.
 *
 * The meshes live at the origin (geometry is baked in world coordinates), so
 * distance is measured to the patch geometry's bounding sphere, not to
 * mesh.position. Bounds are recomputed only when a mesh's geometry object
 * is swapped by a rebuild; the patch list itself is collected once.
 *
 * Perf: one cached list collected at first update (never per frame), a 1 Hz
 * scan over at most 7 meshes, no per-frame allocation, early return when no
 * patches are live. Hysteresis: freeze beyond 320 m, resume within 270 m.
 * Guard: a patch whose surface is within 60 m of the camera is never frozen
 * (and is resumed at once if frozen). Bounds are cached by geometry object
 * identity: a scan only recomputes them when the owner swapped geometry.
 * Groups (or meshes) marked userData.hero / landmark / noBatch are never
 * frozen. MeshMerge never batches these meshes (they set frustumCulled =
 * false), so the cached references stay valid.
 */
import * as THREE from 'three';
import { globalUniforms } from '../render/Gfx';
import type { Game, System } from '../core/Game';

const FREEZE_DIST = 320;
const RESUME_DIST = 270;
const CAMERA_GUARD_M = 60; // surface within this of the camera: never frozen
const SCAN_INTERVAL = 1;
const MAX_COLLECT_TRIES = 12;
const PATCH_NAMES = new Set([
  'pbr-facades',
  'facade-pbr-0', 'facade-pbr-1', 'facade-pbr-2', 'facade-pbr-3',
]);

interface PatchEntry {
  mesh: THREE.Mesh;
  frozen: boolean;
  geo: THREE.BufferGeometry | null;
  cx: number;
  cz: number;
  radius: number;
  hasBounds: boolean;
}

export class PbrPatchFarDiet implements System {
  private entries: PatchEntry[] = [];
  private collected = false;
  private collectTries = 0;
  private acc = 0;
  private scans = 0;
  private collects = 0;
  private boundsComputes = 0;
  private recollectAfterScan = false;
  private frozenCount = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).pbrPatchFarDiet = this;
  }

  /** True when a mesh or any ancestor opts out of batching / freezing. */
  private protectedByFlags(mesh: THREE.Mesh): boolean {
    let o: THREE.Object3D | null = mesh;
    while (o) {
      const ud = o.userData as Record<string, unknown> | undefined;
      if (ud && (ud.hero || ud.landmark || ud.noBatch)) return true;
      o = o.parent;
    }
    return false;
  }

  /** One scene walk, at first update only (plus bounded retries if the
   *  PBR systems have not built yet). Never called per frame. */
  private collect(): void {
    this.collected = true;
    this.collectTries++;
    this.collects++;
    const scene = this.game.gfx.scene;
    scene.traverse((o) => {
      if (!('isMesh' in o) || !(o as THREE.Mesh).isMesh) return;
      if (!PATCH_NAMES.has(o.name)) return;
      if (this.protectedByFlags(o as THREE.Mesh)) return;
      if (this.entries.some((e) => e.mesh === o)) return;
      this.entries.push({
        mesh: o as THREE.Mesh, frozen: false, geo: null,
        cx: 0, cz: 0, radius: 0, hasBounds: false,
      });
    });
  }

  /** Refresh cached bounds only when the owner swapped the geometry object.
   *  The cached entry is reused as-is while the geometry identity is unchanged:
   *  no recompute, no bounding-sphere walk. A swap (rebuild) is the only trigger. */
  private refreshBounds(e: PatchEntry): void {
    if (e.geo === e.mesh.geometry && e.hasBounds) return;
    e.geo = e.mesh.geometry;
    const bs = e.geo?.boundingSphere ?? null;
    if (!bs) { e.geo?.computeBoundingSphere(); this.boundsComputes++; }
    const s = e.geo?.boundingSphere;
    if (s) {
      e.cx = s.center.x;
      e.cz = s.center.z;
      e.radius = Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 0;
    } else {
      e.cx = 0; e.cz = 0; e.radius = 0;
    }
    e.hasBounds = true;
  }

  private freeze(e: PatchEntry): void {
    if (e.frozen) return;
    e.frozen = true;
    // Geometry is world-baked and the transform is identity, so freezing
    // only stops the per-frame matrix recompute; nothing on screen moves.
    e.mesh.matrixAutoUpdate = false;
    this.frozenCount++;
  }

  private resume(e: PatchEntry): void {
    if (!e.frozen) return;
    e.frozen = false;
    e.mesh.matrixAutoUpdate = true;
    e.mesh.updateMatrix(); // recompute once, now: no pop-in on approach
    this.frozenCount--;
  }

  update(dt: number) {
    if (this.disposed) return;
    // No patches live and the initial search is exhausted: return at once,
    // without touching the 1 Hz timer or walking the scene.
    if (this.collected && this.entries.length === 0 && this.collectTries >= MAX_COLLECT_TRIES) return;
    this.acc += dt;
    if (this.acc < SCAN_INTERVAL) return;
    this.acc = 0;
    if (!this.collected) this.collect();
    else if (this.entries.length === 0 && this.collectTries < MAX_COLLECT_TRIES) this.collect();
    if (this.entries.length === 0) return; // no patches live: do nothing

    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.mesh.parent) { // owner removed it: unfreeze defensively, drop it
        if (e.frozen) { e.frozen = false; e.mesh.matrixAutoUpdate = true; this.frozenCount--; }
        this.entries.splice(i, 1);
        i--;
        this.recollectAfterScan = true; // a replacement mesh may reuse the name
        continue;
      }
      // Cached bounds: identity check only, recompute solely on a geometry swap.
      this.refreshBounds(e);
      const d = Math.hypot(cam.x - e.cx, cam.z - e.cz) - e.radius; // surface distance
      if (d < CAMERA_GUARD_M) { // 60 m camera guard wins over every other rule
        if (e.frozen) this.resume(e);
        continue;
      }
      if (!e.frozen) {
        if (d > FREEZE_DIST) this.freeze(e);
      } else if (d <= RESUME_DIST) {
        this.resume(e);
      }
    }
    // Cached list is reused until a drop; re-walk once, after the scan, so a
    // replacement mesh is picked up without per-frame (or per-scan) re-walking.
    if (this.recollectAfterScan) { this.recollectAfterScan = false; this.collect(); }
    this.scans++;
  }

  debug() {
    const wet = (globalUniforms as any)?.uWet?.value;
    return {
      active: this.entries.length > 0,
      visible: this.entries.some((e) => e.mesh.visible),
      patches: this.entries.length,
      frozen: this.frozenCount,
      scans: this.scans,
      collects: this.collects,
      boundsComputes: this.boundsComputes,
      freezeDist: FREEZE_DIST,
      resumeDist: RESUME_DIST,
      cameraGuardM: CAMERA_GUARD_M,
      wet: typeof wet === 'number' ? +wet.toFixed(2) : null,
    };
  }

  dispose() {
    this.disposed = true;
    for (const e of this.entries) {
      if (e.frozen) {
        e.frozen = false;
        e.mesh.matrixAutoUpdate = true;
        e.mesh.updateMatrix();
      }
    }
    this.entries.length = 0;
    this.frozenCount = 0;
    delete (this.game as any).pbrPatchFarDiet;
  }
}
