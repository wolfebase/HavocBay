import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';

/**
 * S1623 - one 1 Hz pass for the whole skyline, replacing SkylineFarDiet,
 * SkylineBillboardFarDiet and PbrPatchFarDiet. One rule for every kind:
 * full detail inside 300 m, simplified beyond 350 m, 50 m hysteresis,
 * nothing within 60 m of the camera or the player's ride
 * (game.player.vehicle ?? game.flying) ever touched. Mechanisms verified in
 * the old files: tower PBR patch + searchlight private uTime + shared
 * aviation beacons (frozen only when every tower is); billboard-faces@
 * chunks and live/lighting boards via matrixAutoUpdate (+ LiveBillboards
 * timers); world-baked PBR patches via matrixAutoUpdate, distance to the
 * bounding sphere's edge. Far means still, not dark: restores rejoin the
 * live clock (searchlight eases back over 1 s). Cached lists per kind.
 *
 * Visibility (S2707, absorbing the retired SkylineFarDiet): this pass also
 * toggles `visible` for the PBR facade patches and billboard-faces chunks
 * it freezes - but only when SkylineCullConsolidated is not present, so one
 * writer ever owns a mesh. When the cull pass is present it keeps its own
 * visibility and this pass only freezes. Thresholds match the cull pass
 * exactly (detail 250/230 m, faces 600/560 m), so a hand-over between
 * passes cannot flicker. Hero tower patches are never hidden here: their
 * owner (HeroSkylinePbr) drives their visibility per frame. Nothing flagged
 * hero / landmark / noBatch is hidden, and visibility is written only when
 * the state actually changes. Discovery is a two-level walk (scene children
 * + direct children), never scene.traverse.
 */
const FREEZE_M = 350, RESTORE_M = 300, NEAR_M = 60, NEAR_D2 = NEAR_M * NEAR_M;
const FREEZE_D2 = FREEZE_M * FREEZE_M, RESTORE_D2 = RESTORE_M * RESTORE_M;
const DETAIL_HIDE_M = 250, DETAIL_SHOW_M = 230, FAR_HIDE_M = 600, FAR_SHOW_M = 560;
const DETAIL_HIDE_D2 = DETAIL_HIDE_M * DETAIL_HIDE_M, DETAIL_SHOW_D2 = DETAIL_SHOW_M * DETAIL_SHOW_M;
const FAR_HIDE_D2 = FAR_HIDE_M * FAR_HIDE_M, FAR_SHOW_D2 = FAR_SHOW_M * FAR_SHOW_M;
const BLEND_T = 1, RESCAN_S = 5, RESCAN_DROP_S = 30;
const RETRY_S = 10, MAX_RETRIES = 12;
// One shared decision for billboards AND skyline glass: freeze beyond FREEZE_M,
// restore within RESTORE_M (50 m hysteresis), nothing within NEAR_M of the
// camera or the player's ride is ever frozen. One 1 Hz pass, rescans on a
// 30 s drop timer (5 s until the first scan finds anything) so late-built
// billboards / PBR patches join the same pass instead of running free.
const PATCH_NAMES = new Set(['pbr-facades', 'facade-pbr-0', 'facade-pbr-1', 'facade-pbr-2', 'facade-pbr-3']);
interface Tower { name: string; x: number; z: number; patch: THREE.Mesh | null; hasSearchlight: boolean; frozen: boolean }
interface InstRec { mesh: THREE.InstancedMesh; count: number; xs: Float32Array; zs: Float32Array; frozen: Uint8Array; anyFrozen: boolean; origAuto: boolean; hidden: boolean }
interface WholeRec { mesh: THREE.Mesh; cx: number; cz: number; kind: 'live' | 'living'; frozen: boolean; origAuto: boolean }
interface PatchRec { mesh: THREE.Mesh; frozen: boolean; geo: THREE.BufferGeometry | null; cx: number; cz: number; radius: number; hasBounds: boolean; hidden: boolean }

export class SkylineConsolidated implements System {
  private towers: Tower[] = []; private missing: Tower[] = []; private roofCount = -1;
  private patchSearchAt = 0; private patchSearchTries = 0;
  private insts: InstRec[] = []; private wholes: WholeRec[] = []; private patches: PatchRec[] = [];
  private scanned = false; private rescanAt = 0;
  private acc = 1; private passes = 0; private freezes = 0; private restores = 0; private hides = 0; private shows = 0; private disposed = false;
  private searchlight: THREE.Mesh | null = null; private searchlightMat: THREE.ShaderMaterial | null = null;
  private searchlightFrozen: { value: number } | null = null;
  private blending = false; private blendFrom = 0; private blendT = 0;
  private beaconMats: THREE.MeshStandardMaterial[] = []; private beaconFrozen = false;
  private beaconShaders: { uniforms: Record<string, THREE.IUniform> }[] = [];
  private beaconFrozenUniform: { value: number } | null = null;
  private livePauseCount = 0; private savedTimers: number[] | null = null; private savedShineT: number | null = null;
  private rideX = 0; private rideZ = 0; private hasRide = false;
  private _m = new THREE.Matrix4(); private _v = new THREE.Vector3(); private _c = new THREE.Color(1, 1, 1);

  constructor(private game: Game) { (game as any).skylineConsolidated = this; }

  private resolveRide(): void {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    this.hasRide = !!pos && Number.isFinite(pos.x) && Number.isFinite(pos.z);
    if (this.hasRide) { this.rideX = pos.x; this.rideZ = pos.z; }
  }
  private protectedNear(x: number, z: number, cam: THREE.Vector3): boolean {
    if ((x - cam.x) ** 2 + (z - cam.z) ** 2 <= NEAR_D2) return true;
    return this.hasRide && (x - this.rideX) ** 2 + (z - this.rideZ) ** 2 <= NEAR_D2;
  }
  /** true freeze, false restore, null hold - for an effective distance. */
  private decide(frozen: boolean, effD: number, near: boolean): boolean | null {
    if (near) return frozen ? false : null;
    if (!frozen) return effD > FREEZE_M ? true : null;
    return effD <= RESTORE_M ? false : null;
  }
  /** Squared-distance twin of decide(): same 350/300 rule, no sqrt per item. */
  private decideD2(frozen: boolean, d2: number, near: boolean): boolean | null {
    if (near) return frozen ? false : null;
    if (!frozen) return d2 > FREEZE_D2 ? true : null;
    return d2 <= RESTORE_D2 ? false : null;
  }
  /** SkylineCullConsolidated owns visibility while present; this pass takes
   *  over only when it is absent, so a mesh has exactly one visibility writer. */
  private cullPresent(): boolean { return (this.game as any).skylineCullConsolidated != null; }
  /** Hide/show a managed mesh, only when the state actually changes. */
  private setHidden(rec: { hidden: boolean; mesh: THREE.Mesh }, hidden: boolean): void {
    if (rec.hidden === hidden) return;
    rec.hidden = hidden;
    rec.mesh.visible = !hidden;
    if (hidden) this.hides++; else this.shows++;
  }
  private blocked(o: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      if (p.name === 'living-billboard') return false;
      const u = p.userData as Record<string, unknown> | undefined;
      if (u && (u.hero === true || u.landmark === true || u.noBatch === true)) return true;
    }
    return false;
  }
  private claimable(o: THREE.Object3D): boolean {
    if (!o.parent || !o.matrixAutoUpdate) return false;
    const u = o.userData as Record<string, unknown>;
    return u.skcFrozen !== true && u.sfdFrozen !== true && u.fss2Frozen !== true && u.sffFrozen !== true && u.frozen !== true;
  }

  /** Two-level lookup only: scene.children and their direct children.
   *  Patches are children of 'hero-skyline-pbr', the searchlight and the
   *  beacon group are direct children of the city group - never walk deeper. */
  private shallowFind(name: string): THREE.Object3D | null {
    const scene = this.game.gfx?.scene; if (!scene) return null;
    for (const child of scene.children) {
      if (child.name === name) return child;
      for (const grand of child.children) if (grand.name === name) return grand;
    }
    return null;
  }
  private discoverSearchlight(found?: THREE.Object3D | null): void {
    if (!this.searchlight) this.searchlight = (found ?? this.shallowFind('hero-searchlight')) as THREE.Mesh | null;
    if (!this.searchlight?.isMesh || !this.towers.length) return;
    const m = this.searchlight.material as THREE.ShaderMaterial | undefined;
    if (m?.isShaderMaterial && m.uniforms.uTime) this.searchlightMat = m;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.towers.length; i++) {
      const d = (this.towers[i].x - this.searchlight.position.x) ** 2 + (this.towers[i].z - this.searchlight.position.z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) this.towers[best].hasSearchlight = true;
  }
  private discoverBeacons(found?: THREE.Object3D | null): void {
    if (this.beaconMats.length) return;
    const group = found ?? this.shallowFind('hero-aviation-lights');
    if (!group) return;
    for (const c of group.children) {
      const m = (c as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m?.isMeshStandardMaterial || this.beaconMats.includes(m)) continue;
      this.beaconMats.push(m);
      const prev = m.onBeforeCompile.bind(m);
      m.onBeforeCompile = (shader, renderer) => {
        prev(shader, renderer);
        if (!this.beaconShaders.includes(shader as never)) this.beaconShaders.push(shader as never);
        if (this.beaconFrozen && this.beaconFrozenUniform) shader.uniforms.uTime = this.beaconFrozenUniform;
      };
    }
  }
  /** One shallow walk (scene.children + direct children) filling every
   *  still-missing patch, plus the searchlight / beacon group if needed. */
  private scanMissing(): void {
    const scene = this.game.gfx?.scene; if (!scene) return;
    const needSL = !this.searchlight, needBeacons = !this.beaconMats.length;
    if (!this.missing.length && !needSL && !needBeacons) return;
    const wanted = new Map<string, Tower>();
    for (const t of this.missing) wanted.set(`hero-skyline-${t.name}`, t);
    let foundSL: THREE.Object3D | null = null, foundBeacons: THREE.Object3D | null = null;
    const visit = (o: THREE.Object3D): boolean => {
      const mesh = o as THREE.Mesh;
      const t = wanted.get(o.name);
      if (t && mesh.isMesh) { t.patch = mesh; wanted.delete(o.name); }
      else if (needSL && !foundSL && o.name === 'hero-searchlight' && mesh.isMesh) foundSL = o;
      else if (needBeacons && !foundBeacons && o.name === 'hero-aviation-lights') foundBeacons = o;
      return wanted.size === 0 && (!needSL || !!foundSL) && (!needBeacons || !!foundBeacons);
    };
    outer: for (const child of scene.children) {
      if (visit(child)) break;
      for (const grand of child.children) if (visit(grand)) break outer;
    }
    if (wanted.size) this.missing = this.missing.filter((t) => !t.patch);
    else this.missing = [];
    if (foundSL) this.discoverSearchlight(foundSL);
    if (foundBeacons) this.discoverBeacons(foundBeacons);
  }
  private collectTowers(): void {
    const roofs = this.game.city?.baseJumpRoofs;
    if (!roofs?.length) return;
    if (roofs.length !== this.roofCount || !this.towers.length) {
      for (const t of this.towers) this.setTower(t, false);
      this.setBeacons(false); this.roofCount = roofs.length;
      const next: Tower[] = [];
      for (const r of roofs) next.push({ name: r.name, x: r.x, z: r.z, patch: null, hasSearchlight: false, frozen: false });
      this.towers = next; this.missing = next.slice();
      this.patchSearchTries = 0;
      this.scanMissing();
      this.patchSearchTries = 1;
      this.patchSearchAt = this.game.time + RETRY_S;
      return;
    }
    // Steady state: patches / searchlight / beacons built after the first
    // collect (HeroSkylinePbr retries in update()). Return at once when
    // nothing is missing; otherwise one shallow walk every RETRY_S, and
    // stop for good after MAX_RETRIES tries.
    if (!this.missing.length && this.searchlight && this.beaconMats.length) return;
    if (this.patchSearchTries >= MAX_RETRIES) return;
    if (this.game.time < this.patchSearchAt) return;
    this.patchSearchAt = this.game.time + RETRY_S;
    this.patchSearchTries++;
    this.scanMissing();
  }

  /** Two-level walk (scene children + direct children) merging billboards
   *  and PBR patches; never re-tracks a mesh. Every tracked kind lives at
   *  most one level deep (city group / billboard groups are scene children). */
  private discover(): void {
    const scene = this.game.gfx?.scene; if (!scene) return;
    let found = 0;
    const visit = (o: THREE.Object3D): void => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const name = mesh.name;
      if (name.startsWith('hero-') || name.startsWith('landmarks') || name.startsWith('street-dress') ||
          name.startsWith('sandpiper') || name.startsWith('neon-signs') || name.startsWith('marquees') ||
          name.startsWith('aviation-lights') || name.startsWith('hero-searchlight')) return;
      if ((mesh as THREE.InstancedMesh).isInstancedMesh && name.startsWith('billboard-faces@')) {
        const im = mesh as THREE.InstancedMesh;
        if (this.insts.some((r) => r.mesh === im) || !im.geometry?.getAttribute('aAd')) return;
        const rec = this.collectInst(im); if (rec) { this.insts.push(rec); found++; }
      } else if (name === 'live-billboards' && !this.wholes.some((r) => r.mesh === mesh)) {
        const rec = this.collectWhole(mesh, 'live'); if (rec) { this.wholes.push(rec); found++; }
      } else if (mesh.material instanceof THREE.MeshBasicMaterial && mesh.material.map && !this.wholes.some((r) => r.mesh === mesh)) {
        let inLiving = false;
        for (let p: THREE.Object3D | null = mesh.parent; p; p = p.parent) if (p.name === 'living-billboard') { inLiving = true; break; }
        if (inLiving) { const rec = this.collectWhole(mesh, 'living'); if (rec) { this.wholes.push(rec); found++; } }
      } else if (PATCH_NAMES.has(name) && !this.blocked(mesh) && !this.patches.some((e) => e.mesh === mesh)) {
        this.patches.push({ mesh, frozen: false, geo: null, cx: 0, cz: 0, radius: 0, hasBounds: false, hidden: false }); found++;
      }
    };
    for (const child of scene.children) { visit(child); for (const grand of child.children) visit(grand); }
    if (found || this.insts.length || this.wholes.length || this.patches.length) this.scanned = true;
  }
  private collectInst(im: THREE.InstancedMesh): InstRec | null {
    const n = Math.min(im.count, 1e9); if (n <= 0) return null;
    if (!(im as { instanceColor?: unknown }).instanceColor) {
      for (let i = 0; i < n; i++) im.setColorAt(i, this._c);
      const ic = (im as { instanceColor?: THREE.InstancedBufferAttribute | null }).instanceColor;
      if (ic) ic.needsUpdate = true;
    }
    const xs = new Float32Array(n), zs = new Float32Array(n);
    im.updateWorldMatrix(true, false);
    const mw = im.matrixWorld.elements;
    for (let i = 0; i < n; i++) {
      im.getMatrixAt(i, this._m); const e = this._m.elements;
      xs[i] = mw[0] * e[12] + mw[4] * e[13] + mw[8] * e[14] + mw[12];
      zs[i] = mw[2] * e[12] + mw[6] * e[13] + mw[10] * e[14] + mw[14];
    }
    return { mesh: im, count: n, xs, zs, frozen: new Uint8Array(n), anyFrozen: false, origAuto: im.matrixAutoUpdate, hidden: false };
  }
  private collectWhole(mesh: THREE.Mesh, kind: 'live' | 'living'): WholeRec {
    mesh.updateWorldMatrix(true, false);
    if (mesh.geometry?.boundingSphere) this._v.copy(mesh.geometry.boundingSphere.center).applyMatrix4(mesh.matrixWorld);
    else this._v.setFromMatrixPosition(mesh.matrixWorld);
    return { mesh, cx: this._v.x, cz: this._v.z, kind, frozen: false, origAuto: mesh.matrixAutoUpdate };
  }
  private refreshBounds(e: PatchRec): void {
    if (e.geo === e.mesh.geometry && e.hasBounds) return;
    e.geo = e.mesh.geometry;
    if (!e.geo?.boundingSphere) e.geo?.computeBoundingSphere();
    const s = e.geo?.boundingSphere;
    if (s) { e.cx = s.center.x; e.cz = s.center.z; e.radius = Number.isFinite(s.radius) && s.radius > 0 ? s.radius : 0; }
    else { e.cx = 0; e.cz = 0; e.radius = 0; }
    e.hasBounds = true;
  }

  private setTower(t: Tower, frozen: boolean): void {
    if (t.frozen === frozen) return;
    t.frozen = frozen;
    if (frozen) {
      if (t.patch && this.claimable(t.patch)) { t.patch.updateMatrix(); t.patch.matrixAutoUpdate = false; t.patch.userData.skcFrozen = true; }
      if (t.hasSearchlight && this.searchlightMat && !this.searchlightFrozen) {
        this.blending = false;
        this.searchlightFrozen = { value: globalUniforms.uTime.value };
        this.searchlightMat.uniforms.uTime = this.searchlightFrozen;
        if (this.searchlight) this.searchlight.userData.skcFrozen = true;
      }
      this.freezes++;
    } else {
      if (t.patch && t.patch.userData.skcFrozen === true && t.patch.parent) {
        t.patch.matrixAutoUpdate = true; t.patch.updateMatrix(); t.patch.userData.skcFrozen = false;
      }
      if (t.hasSearchlight && this.searchlightMat && this.searchlightFrozen) {
        this.blendFrom = this.searchlightFrozen.value; this.blendT = 0; this.blending = true;
        if (this.searchlight) this.searchlight.userData.skcFrozen = false;
      }
      this.restores++;
    }
  }
  private setBeacons(frozen: boolean): void {
    if (frozen === this.beaconFrozen) return;
    this.beaconFrozen = frozen;
    this.beaconFrozenUniform = frozen ? { value: globalUniforms.uTime.value } : null;
    for (const s of this.beaconShaders) s.uniforms.uTime = frozen ? this.beaconFrozenUniform! : globalUniforms.uTime;
  }
  private pauseLive(pause: boolean): void {
    if (pause) {
      if (this.livePauseCount++ > 0) return;
      try {
        const lb: any = (this.game as any).liveBillboards;
        if (lb && Array.isArray(lb.timers) && typeof lb.shineT === 'number') {
          this.savedTimers = lb.timers.slice(); this.savedShineT = lb.shineT;
          for (let i = 0; i < lb.timers.length; i++) lb.timers[i] = -1e6;
          lb.shineT = -1e6;
        }
      } catch { /* LiveBillboards absent: matrix freeze still applies */ }
    } else if (this.livePauseCount > 0 && --this.livePauseCount === 0) {
      try {
        const lb: any = (this.game as any).liveBillboards;
        if (lb && Array.isArray(lb.timers) && this.savedTimers) {
          for (let i = 0; i < lb.timers.length && i < this.savedTimers.length; i++) lb.timers[i] = this.savedTimers[i];
          if (this.savedShineT !== null) lb.shineT = this.savedShineT;
        }
      } catch { /* as above */ }
      this.savedTimers = null; this.savedShineT = null;
    }
  }
  private setWhole(r: WholeRec, frozen: boolean): void {
    if (r.frozen === frozen) return;
    r.frozen = frozen;
    const flick = r.mesh as unknown as { flickerEnabled?: unknown };
    if (frozen) {
      r.mesh.matrixAutoUpdate = false; r.mesh.updateMatrix();
      r.mesh.userData.skcFrozen = true; r.mesh.userData.farDietFrozen = true; r.mesh.userData.farDietFlickerPaused = true;
      if (typeof flick.flickerEnabled === 'boolean') flick.flickerEnabled = false;
      if (r.kind === 'live') this.pauseLive(true); this.freezes++;
    } else {
      r.mesh.matrixAutoUpdate = r.origAuto;
      delete r.mesh.userData.skcFrozen; delete r.mesh.userData.farDietFrozen; delete r.mesh.userData.farDietFlickerPaused;
      if (typeof flick.flickerEnabled === 'boolean') flick.flickerEnabled = true;
      if (r.kind === 'live') this.pauseLive(false); this.restores++;
    }
  }
  private setPatch(e: PatchRec, frozen: boolean): void {
    if (e.frozen === frozen) return;
    e.frozen = frozen;
    e.mesh.matrixAutoUpdate = !frozen; // world-baked, identity transform: nothing moves
    if (!frozen) e.mesh.updateMatrix();
    frozen ? this.freezes++ : this.restores++;
  }

  private pass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    this.passes++;
    // Rescan on the drop timer regardless of what the first scan found, so
    // billboards / patches built late join this same pass.
    if (this.game.time >= this.rescanAt) {
      this.rescanAt = this.game.time + (this.scanned ? RESCAN_DROP_S : RESCAN_S);
      this.discover();
    }
    const cam = this.game.gfx.camera.position;
    this.resolveRide();
    this.collectTowers();
    const cullOwns = this.cullPresent(); // visibility: exactly one writer per mesh
    // Same clock for every tower, shift or not: the 60 m near guard (camera
    // and ride) already protects the tower the player is working on. Tower
    // patches are frozen only, never hidden (HeroSkylinePbr owns visibility).
    let allFrozen = this.towers.length > 0;
    for (const t of this.towers) {
      const dx = t.x - cam.x, dz = t.z - cam.z;
      const act = this.decideD2(t.frozen, dx * dx + dz * dz, this.protectedNear(t.x, t.z, cam));
      if (act !== null) this.setTower(t, act);
      if (!t.frozen) allFrozen = false;
    }
    this.setBeacons(allFrozen && this.beaconMats.length > 0 && this.beaconShaders.length > 0);
    for (let ri = this.insts.length - 1; ri >= 0; ri--) {
      const rec = this.insts[ri];
      if (!rec.mesh.parent) {
        if (rec.hidden) this.setHidden(rec, false);
        rec.mesh.matrixAutoUpdate = rec.origAuto; delete rec.mesh.userData.skcFrozen;
        this.insts.splice(ri, 1); this.rescanAt = this.game.time + RESCAN_DROP_S; continue;
      }
      let anyFrozen = false, allFar = true, anyShow = false;
      for (let i = 0; i < rec.count; i++) {
        const dx = rec.xs[i] - cam.x, dz = rec.zs[i] - cam.z;
        const d2 = dx * dx + dz * dz;
        const near = this.protectedNear(rec.xs[i], rec.zs[i], cam);
        const act = this.decideD2(rec.frozen[i] === 1, d2, near);
        if (act === true) { rec.frozen[i] = 1; this.freezes++; }
        else if (act === false) { rec.frozen[i] = 0; this.restores++; }
        if (rec.frozen[i]) anyFrozen = true;
        if (!near && d2 <= FAR_HIDE_D2) allFar = false; // chunk still wanted
        if (near || d2 <= FAR_SHOW_D2) anyShow = true; // hysteresis: show only at 560
      }
      if (anyFrozen !== rec.anyFrozen) {
        rec.anyFrozen = anyFrozen; rec.mesh.matrixAutoUpdate = anyFrozen ? false : rec.origAuto;
        if (anyFrozen) rec.mesh.userData.skcFrozen = true; else delete rec.mesh.userData.skcFrozen;
      }
      // Faces chunk: hide only when every instance is beyond 600 m, show when
      // any is within 560 m. Cull-absent only; Cull uses the same thresholds.
      if (!cullOwns && rec.count > 0) { if (rec.hidden) { if (anyShow) this.setHidden(rec, false); } else if (allFar) this.setHidden(rec, true); }
    }
    for (let ri = this.wholes.length - 1; ri >= 0; ri--) {
      const rec = this.wholes[ri];
      if (!rec.mesh.parent) {
        if (rec.frozen) this.setWhole(rec, false);
        this.wholes.splice(ri, 1); this.rescanAt = this.game.time + RESCAN_DROP_S; continue;
      }
      const dx = rec.cx - cam.x, dz = rec.cz - cam.z;
      const act = this.decideD2(rec.frozen, dx * dx + dz * dz, this.protectedNear(rec.cx, rec.cz, cam));
      if (act !== null) this.setWhole(rec, act);
    }
    for (let i = this.patches.length - 1; i >= 0; i--) {
      const e = this.patches[i];
      if (!e.mesh.parent) {
        if (e.hidden) this.setHidden(e, false);
        if (e.frozen) this.setPatch(e, false);
        this.patches.splice(i, 1); this.rescanAt = this.game.time + RESCAN_DROP_S; continue;
      }
      this.refreshBounds(e);
      const edge = Math.hypot(cam.x - e.cx, cam.z - e.cz) - e.radius;
      const act = this.decide(e.frozen, edge, edge <= NEAR_M);
      if (act !== null) this.setPatch(e, act);
      // Facade detail: hide beyond 250 m edge, show within 230 m (Cull's own
      // thresholds). Hero / landmark patches never reach this list (blocked).
      if (!cullOwns && e.hasBounds) {
        if (e.hidden) { if (edge <= DETAIL_SHOW_M || this.protectedNear(e.cx, e.cz, cam)) this.setHidden(e, false); }
        else if (edge > DETAIL_HIDE_M) this.setHidden(e, true);
      }
    }
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    if (this.blending && this.searchlightMat && this.searchlightFrozen) {
      const t = Math.min(1, (this.blendT += dt / BLEND_T));
      this.searchlightFrozen.value = this.blendFrom + (globalUniforms.uTime.value - this.blendFrom) * t * t * (3 - 2 * t);
      if (t >= 1) { this.blending = false; this.searchlightMat.uniforms.uTime = globalUniforms.uTime; this.searchlightFrozen = null; }
    }
    if ((this.acc += dt) < 1) return;
    this.acc = 0;
    try { this.pass(); } catch { /* a diet must never break the city */ }
  }
  busy(): boolean {
    if (this.blending) return true;
    return this.towers.some((t) => t.frozen) || this.wholes.some((r) => r.frozen) ||
      this.patches.some((e) => e.frozen) || this.insts.some((r) => r.anyFrozen);
  }
  debug() {
    let frozenInst = 0, instances = 0;
    for (const r of this.insts) { instances += r.count; for (let i = 0; i < r.count; i++) if (r.frozen[i]) frozenInst++; }
    return {
      active: this.passes > 0,
      visible: this.towers.some((t) => t.patch?.visible) || this.wholes.some((r) => r.mesh.visible) || this.patches.some((e) => e.mesh.visible),
      towers: this.towers.length, frozenTowers: this.towers.filter((t) => t.frozen).length, faceChunks: this.insts.length,
      instances, frozenInstances: frozenInst, wholeMeshes: this.wholes.length, frozenMeshes: this.wholes.filter((r) => r.frozen).length,
      patches: this.patches.length, frozenPatches: this.patches.filter((e) => e.frozen).length,
      hiddenPatches: this.patches.filter((e) => e.hidden).length, hiddenChunks: this.insts.filter((r) => r.hidden).length,
      hides: this.hides, shows: this.shows, visibilityOwner: this.cullPresent() ? 'cull' : 'consolidated',
      passes: this.passes, freezes: this.freezes, restores: this.restores,
      freezeM: FREEZE_M, restoreM: RESTORE_M, nearM: NEAR_M, searchlightFrozen: this.searchlightFrozen !== null, beaconsFrozen: this.beaconFrozen,
    };
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.towers) this.setTower(t, false);
    this.setBeacons(false);
    if (this.searchlightMat && this.searchlightFrozen) this.searchlightMat.uniforms.uTime = globalUniforms.uTime;
    this.searchlightFrozen = null; this.blending = false;
    for (const rec of this.insts) { if (rec.hidden) this.setHidden(rec, false); rec.mesh.matrixAutoUpdate = rec.origAuto; delete rec.mesh.userData.skcFrozen; }
    this.insts = [];
    for (const r of this.wholes) if (r.frozen) this.setWhole(r, false);
    this.wholes = [];
    for (const e of this.patches) { if (e.hidden) this.setHidden(e, false); if (e.frozen) this.setPatch(e, false); }
    this.patches = []; this.towers = []; this.missing = []; this.patchSearchTries = 0; this.patchSearchAt = 0; this.roofCount = -1;
    this.searchlight = null; this.searchlightMat = null;
    delete (this.game as any).skylineConsolidated;
  }
}
