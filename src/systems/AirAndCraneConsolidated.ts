/**
 * S1649 - Air and Crane Consolidation: one air pass, no wing fights.
 * Replaces BirdsFarDiet, CableCarFarDiet and HarbourCraneSleepDiet
 * (removed from Game.ts; files left orphaned). One cached entry list
 * keyed by kind (gull / pigeon / car / crane), one 1 Hz scan, one rule:
 * freeze past 350 m, restore inside 300 m (50 m hysteresis), never
 * within 60 m of the camera, player or ride (player.vehicle ??
 * flying), never the ridden cable car, never a busy owner's crane.
 * Birds/cars: freeze-time snapshots of state arrays + instance
 * matrices, pinned every frame by hold() after the owners update.
 * Cranes (no freeze API): the swinging mover is baked and
 * matrixAutoUpdate switched off; children recompute from it.
 * S2054: balloons, the feed blimp and airshow planes moved here too,
 * on the same rule and scan (replacing SkyFarConsolidated 320/270 and
 * the SkyConsolidated airshow decision). Balloons use Balloons.setFrozen
 * (anim clock pauses, no hold needed); the blimp root is baked like a
 * crane with banner/nav/scroll held; planes get matrix snapshots and
 * the shared smoke pool is pinned with them (no orphaned wake).
 * Registered after all owners so hold() runs after their updates.
 * No per-frame allocation; lists rebuild only on source/scene change.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

export const AIRBORNE_FREEZE_M = 350;
export const AIRBORNE_RESUME_M = 300; // 50 m hysteresis
export const AIRBORNE_GUARD_M = 60;
const FREEZE_M = AIRBORNE_FREEZE_M;
const RESUME_M = AIRBORNE_RESUME_M; // 50 m hysteresis
const FREEZE_D2 = FREEZE_M * FREEZE_M;
const RESUME_D2 = RESUME_M * RESUME_M;
const GUARD_M = AIRBORNE_GUARD_M;
const GUARD_D2 = GUARD_M * GUARD_M;
const GULLS = 60;
const PIGEONS = 80;
const PAX_PER_CAR = 6;

/** Leaf name -> owner feature name. The frozen node is the leaf's parent. */
const LEAF_OWNERS: Record<string, string> = {
  'harbour-crane-jib': 'HarbourCraneShift',
  'quay-crane-jib': 'QuayCrane',
  'shipyard-crane-load': 'Shipyard',
};

/** Slice of Birds.ts, reached via `any` (private there). */
interface BirdHost {
  gulls: THREE.InstancedMesh; pigeons: THREE.InstancedMesh;
  gullFlap: THREE.InstancedBufferAttribute; pigFlap: THREE.InstancedBufferAttribute;
  gullX: Float32Array; gullY: Float32Array; gullZ: Float32Array;
  gullVX: Float32Array; gullVY: Float32Array; gullVZ: Float32Array;
  gullYaw: Float32Array; homeX: Float32Array; homeZ: Float32Array; homeYaw: Float32Array;
  pigState: Uint8Array; pigDelay: Float32Array; pigFlightT: Float32Array;
}
interface Gondola { loop: number; u: number; dir: 1 | -1; dwell: number; x: number; y: number; z: number; yaw: number; riders: number; seed: number; }
interface InstMesh { instanceMatrix: { array: Float32Array; needsUpdate: boolean }; }
interface Entry {
  kind: 'gull' | 'pigeon' | 'car' | 'crane' | 'balloon' | 'blimp' | 'plane';
  idx: number; // bird index, balloon index, or plane instance index
  car: Gondola | null; mover: THREE.Object3D | null; feature: string;
  cx: number; cz: number; frozen: boolean;
  sx: number; sy: number; sz: number; svx: number; svy: number; svz: number; syaw: number;
  psState: number; psDelay: number; psFlightT: number; psHomeX: number; psHomeZ: number; psHomeYaw: number;
  su: number; sdir: number; sdwell: number; sriders: number;
  gondMat: Float32Array; paxMats: Float32Array[];
  planeMat: THREE.Matrix4; // airshow plane snapshot
  srx: number; sry: number; srz: number; sScroll: number; sNav: number; sBr: number; sBg: number; sBb: number; // blimp snapshot
}

export class AirAndCraneConsolidated implements System {
  private disposed = false; private acc = 0; private entries: Entry[] = []; private frozenCount = 0;
  private birds: BirdHost | null = null; private birdsChecked: unknown = null;
  private cableSrc: any = null; private cableChecked: unknown = null;
  private cars: Gondola[] | null = null; private gondMesh: InstMesh | null = null; private paxMesh: InstMesh | null = null;
  private craneBuilt = false; private craneSignature = -1;
  private stack: THREE.Object3D[] = []; private tmpWorld = new THREE.Vector3();
  // Airborne (S2054): balloon / blimp / airshow sources, resolved by identity.
  private balloonsSrc: any = null; private balloonsChecked: unknown = null; private balloonCheckedCount = -1;
  private blimpSrc: any = null; private blimpChecked: unknown = null; private blimpRoot: THREE.Object3D | null = null;
  private airShowSrc: any = null; private airShowChecked: unknown = null; private planeMesh: THREE.InstancedMesh | null = null;
  private smokeAgeSnap: Float32Array | null = null; private smokePosSnap: Float32Array | null = null;
  private smokeXYZSnap: Float32Array | null = null; private smokeHeadSnap = 0;
  private blimpNavMat: THREE.PointsMaterial | null = null; private blimpBannerMat: THREE.MeshBasicMaterial | null = null;
  private gullSnap = Array.from({ length: GULLS }, () => new THREE.Matrix4());
  private pigSnap = Array.from({ length: PIGEONS }, () => new THREE.Matrix4());
  private rideX = 0; private rideZ = 0; private hasRide = false;

  constructor(private game: Game) { (game as any).airAndCraneConsolidated = this; }

  /** Re-resolve Birds on instance change (stream-in/out); drop frozen birds. */
  private resolveBirds(): boolean {
    const raw = (this.game as any).birds;
    if (raw === this.birdsChecked) return false;
    this.birdsChecked = raw;
    const next = raw && raw.gulls && raw.pigeons ? (raw as BirdHost) : null;
    if (next !== this.birds) {
      this.birds = next;
      for (const e of this.entries) if (e.frozen && (e.kind === 'gull' || e.kind === 'pigeon')) { e.frozen = false; this.frozenCount--; }
      return true;
    }
    return false;
  }

  /** Re-resolve CableCars when its instance changes; drop frozen cars. */
  private resolveCable(): boolean {
    const raw = this.game.feature('CableCars') ?? (this.game as any).cableCars ?? null;
    if (raw === this.cableChecked) return false;
    this.cableChecked = raw;
    this.cableSrc = raw ?? null;
    for (const e of this.entries) if (e.frozen && e.kind === 'car') { e.frozen = false; this.frozenCount--; }
    this.cars = null; this.gondMesh = null; this.paxMesh = null;
    if (!raw || !Array.isArray(raw.loops) || !raw.loops.length) return true;
    const flat: Gondola[] = [];
    for (const l of raw.loops) if (Array.isArray(l.gondolas))
      for (const g of l.gondolas) if (g && Number.isFinite(g.u)) flat.push(g as Gondola);
    if (!flat.length) return true;
    this.cars = flat;
    if (raw.gondolas?.instanceMatrix?.array instanceof Float32Array) this.gondMesh = raw.gondolas;
    if (raw.passengers?.instanceMatrix?.array instanceof Float32Array) this.paxMesh = raw.passengers;
    return true;
  }

  /** Cheap top-level shape fingerprint (same idea as the old crane diet). */
  private takeSignature(): number {
    const children = this.game.gfx.scene.children;
    let h = children.length;
    for (const c of children) h = h * 31 + c.children.length;
    return h;
  }

  private isClaimable(mover: THREE.Object3D): boolean {
    if (!mover.parent || !mover.matrixAutoUpdate) return false; // frozen by someone else
    const u = mover.userData as Record<string, unknown>;
    if (u.accClaimed === true) return u.accFrozen !== true; // own blimp claim (see resolveAir)
    return u.fss2Frozen !== true && u.sffFrozen !== true && u.skf2Frozen !== true
      && u.hcsdFrozen !== true && u.accFrozen !== true && u.frozen !== true
      && u.noBatch !== true && u.hero !== true && u.landmark !== true;
  }

  /** Hand a blimp root SkyFarCull already parked back to this owner (S2259). */
  private adoptBlimp(): void {
    const root = this.blimpRoot;
    if (!root || root.userData.sfcFrozen !== true) return;
    const release = (o: THREE.Object3D) => {
      if (o.userData.sfcFrozen !== true) return;
      o.userData.sfcFrozen = false;
      if (o.parent) { o.matrixAutoUpdate = true; o.updateMatrix(); }
    };
    release(root);
    for (const c of root.children) release(c);
  }

  private restoreCrane(e: Entry): void {
    if (!e.frozen || !e.mover) return;
    if (e.mover.parent) { e.mover.matrixAutoUpdate = true; e.mover.updateMatrix(); }
    e.mover.userData.accFrozen = false;
    e.frozen = false;
    this.frozenCount--;
  }

  /** One scene walk on cache build: find swinging crane movers by leaf name. */
  private collectCranes(): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i].kind === 'crane') {
        this.restoreCrane(this.entries[i]);
        this.entries.splice(i, 1);
      }
    }
    const seen = new Set<THREE.Object3D>();
    this.stack.length = 0;
    this.stack.push(this.game.gfx.scene);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      const feature = LEAF_OWNERS[n.name];
      if (feature && n.parent && this.isClaimable(n.parent) && !seen.has(n.parent)) {
        seen.add(n.parent);
        n.parent.getWorldPosition(this.tmpWorld);
        this.entries.push(this.makeEntry('crane', -1, n.parent, feature, this.tmpWorld.x, this.tmpWorld.z));
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    this.craneSignature = this.takeSignature();
    this.craneBuilt = true;
  }

  private makeEntry(kind: Entry['kind'], idx: number, mover: THREE.Object3D | null, feature: string, cx: number, cz: number): Entry {
    return { kind, idx, car: null, mover, feature, cx, cz, frozen: false, sx: 0, sy: 0, sz: 0, svx: 0, svy: 0, svz: 0, syaw: 0,
      psState: 0, psDelay: 0, psFlightT: 0, psHomeX: 0, psHomeZ: 0, psHomeYaw: 0, su: 0, sdir: 0, sdwell: 0, sriders: 0,
      gondMat: new Float32Array(16), paxMats: Array.from({ length: PAX_PER_CAR }, () => new Float32Array(16)),
      planeMat: new THREE.Matrix4(), srx: 0, sry: 0, srz: 0, sScroll: 0, sNav: 0, sBr: 1, sBg: 1, sBb: 1 };
  }

  /** Re-resolve Balloons / Blimp / AirShow by identity; true when an air entry set changed. */
  private resolveAir(): boolean {
    let changed = false;
    const rawB = this.game.feature('Balloons') ?? (this.game as any).balloons ?? null;
    if (rawB !== this.balloonsChecked) {
      this.balloonsChecked = rawB;
      this.balloonsSrc = rawB && typeof rawB.setFrozen === 'function' && typeof rawB.positionAt === 'function' ? rawB : null;
      changed = true;
    } else if (this.balloonsSrc && rawB?.count !== this.balloonCheckedCount) { this.balloonCheckedCount = rawB.count; changed = true; }
    const rawL = this.game.feature('Blimp') ?? (this.game as any).blimp ?? null;
    if (rawL !== this.blimpChecked) {
      this.blimpChecked = rawL; this.blimpSrc = rawL ?? null;
      const g = rawL?.group ?? rawL?.root ?? null;
      this.blimpRoot = g?.isObject3D ? g : null;
      this.blimpNavMat = null; this.blimpBannerMat = null;
      // S2259: sole blimp owner. bfdFrozen is the claim SkyFarCull honours
      // (its claimable check), so it never parks this root again; accClaimed
      // lets isClaimable above accept our own claim. Balloons need no claim:
      // Balloons.setFrozen is an idempotent Set with the same 350/300 band.
      if (this.blimpRoot) {
        for (const n of [this.blimpRoot, ...this.blimpRoot.children]) { n.userData.bfdFrozen = true; n.userData.accClaimed = true; }
        this.adoptBlimp();
      }
      if (this.blimpRoot) for (const c of this.blimpRoot.children) {
        const m = (c as THREE.Mesh).material as THREE.Material | undefined;
        if (c.name === 'blimp-nav' && (m as THREE.PointsMaterial)?.isPointsMaterial) this.blimpNavMat = m as THREE.PointsMaterial;
        else if (c.name === 'blimp-banner' && (m as THREE.MeshBasicMaterial)?.isMeshBasicMaterial) this.blimpBannerMat = m as THREE.MeshBasicMaterial;
      }
      changed = true;
    }
    const rawA = this.game.feature('AirShow') ?? (this.game as any).airShow ?? null;
    if (rawA !== this.airShowChecked) {
      this.airShowChecked = rawA; this.airShowSrc = rawA ?? null;
      this.planeMesh = rawA?.planes?.isInstancedMesh ? rawA.planes : null;
      changed = true;
    }
    return changed;
  }

  /** Rebuild balloon / blimp / plane entries when a source identity changed. */
  private rebuildAir(): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (e.kind === 'balloon' || e.kind === 'blimp' || e.kind === 'plane') {
        if (e.frozen) this.releaseAir(e);
        this.entries.splice(i, 1);
      }
    }
    this.smokeAgeSnap = null; this.smokePosSnap = null; this.smokeXYZSnap = null;
    if (this.balloonsSrc && this.balloonsSrc.count > 0) {
      this.balloonCheckedCount = this.balloonsSrc.count;
      for (let i = 0; i < this.balloonsSrc.count; i++) this.entries.push(this.makeEntry('balloon', i, null, '', 0, 0));
    }
    if (this.blimpRoot?.parent) this.entries.push(this.makeEntry('blimp', 0, this.blimpRoot, '', 0, 0));
    if (this.planeMesh && this.planeMesh.count > 0) for (let i = 0; i < this.planeMesh.count; i++) this.entries.push(this.makeEntry('plane', i, null, '', 0, 0));
  }

  /** Player riding their own BalloonRides balloon? Festival balloons stay live. */
  private carryingBalloon(): boolean {
    try {
      const r: any = this.game.feature('BalloonRides') ?? (this.game as any).balloonRides;
      if (!r) return false;
      if (typeof r.isCarryingPlayer === 'function') return r.isCarryingPlayer() === true;
      if (typeof r.carryingPlayer === 'boolean') return r.carryingPlayer;
      return r.debug?.().active === true;
    } catch { return true; }
  }

  private releaseAir(e: Entry): void {
    if (e.kind === 'balloon') { try { this.balloonsSrc?.setFrozen?.(e.idx, false); } catch { /* gone */ } }
    else if (e.kind === 'blimp' && e.mover?.parent) { e.mover.matrixAutoUpdate = true; e.mover.updateMatrix(); e.mover.userData.accFrozen = false; }
    if (e.frozen) { e.frozen = false; this.frozenCount--; }
  }

  /** Rebuild the cached bird + cable-car entries when a source identity changed. */
  private rebuildDynamic(): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (e.kind !== 'crane') {
        if (e.frozen) { e.frozen = false; this.frozenCount--; }
        this.entries.splice(i, 1);
      }
    }
    if (this.birds) {
      for (let i = 0; i < GULLS; i++) this.entries.push(this.makeEntry('gull', i, null, '', 0, 0));
      for (let i = 0; i < PIGEONS; i++) this.entries.push(this.makeEntry('pigeon', i, null, '', 0, 0));
    }
    if (this.cars) for (let i = 0; i < this.cars.length; i++) { const e = this.makeEntry('car', i, null, '', 0, 0); e.car = this.cars[i]; this.entries.push(e); }
  }

  /** Owner reports a shift / lift running? Fail safe: unknown means busy. */
  private ownerBusy(feature: string): boolean {
    try {
      const f = this.game.feature<{ busy?: () => boolean; debug?: () => Record<string, unknown> }>(feature);
      if (!f) return false; // owner streamed out: its nodes go stale on the next walk
      if (typeof f.busy === 'function') return f.busy() === true;
      const d = f.debug?.();
      if (d) return d.active === true || d.shift === true || d.carrying === true;
      return false;
    } catch { return true; }
  }

  private freeze(e: Entry): void {
    if (e.frozen) return;
    if (e.kind === 'gull' && this.birds) {
      const h = this.birds;
      h.gulls.getMatrixAt(e.idx, this.gullSnap[e.idx]);
      e.sx = h.gullX[e.idx]; e.sy = h.gullY[e.idx]; e.sz = h.gullZ[e.idx];
      e.svx = h.gullVX[e.idx]; e.svy = h.gullVY[e.idx]; e.svz = h.gullVZ[e.idx];
      e.syaw = h.gullYaw[e.idx];
    } else if (e.kind === 'pigeon' && this.birds) {
      const h = this.birds;
      h.pigeons.getMatrixAt(e.idx, this.pigSnap[e.idx]);
      e.psState = h.pigState[e.idx]; e.psDelay = h.pigDelay[e.idx]; e.psFlightT = h.pigFlightT[e.idx];
      e.psHomeX = h.homeX[e.idx]; e.psHomeZ = h.homeZ[e.idx]; e.psHomeYaw = h.homeYaw[e.idx];
    } else if (e.kind === 'car' && e.car) {
      const c = e.car;
      e.su = c.u; e.sdir = c.dir; e.sdwell = c.dwell;
      e.sx = c.x; e.sy = c.y; e.sz = c.z; e.syaw = c.yaw; e.sriders = c.riders;
      if (this.gondMesh) {
        const a = this.gondMesh.instanceMatrix.array;
        const off = e.idx * 16;
        for (let i = 0; i < 16; i++) e.gondMat[i] = a[off + i];
      }
      if (this.paxMesh) {
        const a = this.paxMesh.instanceMatrix.array;
        for (let j = 0; j < PAX_PER_CAR; j++) {
          const off = (e.idx * PAX_PER_CAR + j) * 16;
          for (let i = 0; i < 16; i++) e.paxMats[j][i] = a[off + i];
        }
      }
      } else if (e.kind === 'crane' && e.mover && this.isClaimable(e.mover)) {
      e.mover.updateMatrix(); // bake the pose before stopping updates
      e.mover.matrixAutoUpdate = false;
      e.mover.userData.accFrozen = true;
    } else if (e.kind === 'balloon' && this.balloonsSrc) {
      try { this.balloonsSrc.setFrozen(e.idx, true); } catch { return; }
    } else if (e.kind === 'blimp' && e.mover && this.isClaimable(e.mover)) {
      e.sx = e.mover.position.x; e.sy = e.mover.position.y; e.sz = e.mover.position.z;
      e.srx = e.mover.rotation.x; e.sry = e.mover.rotation.y; e.srz = e.mover.rotation.z;
      e.sScroll = this.blimpSrc?.scroll ?? 0; e.sNav = this.blimpNavMat?.opacity ?? 0;
      const bc = this.blimpBannerMat?.color; if (bc) { e.sBr = bc.r; e.sBg = bc.g; e.sBb = bc.b; }
      e.mover.updateMatrix(); // bake the pose before stopping updates
      e.mover.matrixAutoUpdate = false;
      e.mover.userData.accFrozen = true;
    } else if (e.kind === 'plane' && this.planeMesh) {
      this.planeMesh.getMatrixAt(e.idx, e.planeMat);
      if (!this.smokeAgeSnap) this.snapshotSmoke();
    } else return; // host gone / node claimed elsewhere: stay live
    e.frozen = true;
    this.frozenCount++;
  }

  private unfreeze(e: Entry): void {
    if (!e.frozen) return;
    if (e.kind === 'crane') { this.restoreCrane(e); return; }
    if (e.kind === 'balloon' || e.kind === 'blimp') { this.releaseAir(e); return; }
    e.frozen = false;
    this.frozenCount--;
    if (e.kind === 'plane' && !this.entries.some((o) => o.kind === 'plane' && o.frozen)) {
      this.smokeAgeSnap = null; this.smokePosSnap = null; this.smokeXYZSnap = null;
    }
  }

  /** Pin the shared airshow smoke pool at freeze time (first plane only). */
  private snapshotSmoke(): void {
    const s: any = this.airShowSrc;
    if (!s?.smokeAgeArr || !s?.smokePos?.array || !s?.smokeX || !s?.smokeY || !s?.smokeZ) return;
    this.smokeAgeSnap = new Float32Array(s.smokeAgeArr);
    this.smokePosSnap = new Float32Array(s.smokePos.array);
    this.smokeXYZSnap = new Float32Array(s.smokeX.length * 3);
    for (let i = 0; i < s.smokeX.length; i++) { this.smokeXYZSnap[i * 3] = s.smokeX[i]; this.smokeXYZSnap[i * 3 + 1] = s.smokeY[i]; this.smokeXYZSnap[i * 3 + 2] = s.smokeZ[i]; }
    this.smokeHeadSnap = s.smokeHead ?? 0;
  }

  /** Restore the pinned smoke pool every frame while any plane is frozen. */
  private holdSmoke(): void {
    const s: any = this.airShowSrc;
    if (!s || !this.smokeAgeSnap || !this.smokePosSnap || !this.smokeXYZSnap) return;
    if (s.smokeAgeArr.length === this.smokeAgeSnap.length) s.smokeAgeArr.set(this.smokeAgeSnap);
    if (s.smokePos.array.length === this.smokePosSnap.length) { (s.smokePos.array as Float32Array).set(this.smokePosSnap); s.smokePos.needsUpdate = true; }
    if (s.smokeAge && s.smokeAge.array.length === this.smokeAgeSnap.length) { (s.smokeAge.array as Float32Array).set(this.smokeAgeSnap); s.smokeAge.needsUpdate = true; }
    for (let i = 0; i < s.smokeX.length && i * 3 + 2 < this.smokeXYZSnap.length; i++) { s.smokeX[i] = this.smokeXYZSnap[i * 3]; s.smokeY[i] = this.smokeXYZSnap[i * 3 + 1]; s.smokeZ[i] = this.smokeXYZSnap[i * 3 + 2]; }
    s.smokeHead = this.smokeHeadSnap;
  }

  private resolveRide(): void {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    this.hasRide = !!pos && Number.isFinite(pos.x) && Number.isFinite(pos.z);
    if (this.hasRide) { this.rideX = pos.x; this.rideZ = pos.z; }
  }

  /** 1 Hz decision pass over the cached entries. No allocation. */
  private scan(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    const birdsChanged = this.resolveBirds();
    const cableChanged = this.resolveCable();
    if (birdsChanged || cableChanged) this.rebuildDynamic();
    if (this.resolveAir()) this.rebuildAir();
    this.adoptBlimp(); // SkyFarCull may have parked the blimp since last resolve
    if (!this.craneBuilt || this.takeSignature() !== this.craneSignature) { this.collectCranes(); return; }
    if (!this.entries.length) return;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    this.resolveRide();
    const carrying = this.carryingBalloon();
    for (const e of this.entries) {
      let ex: number, ez: number;
      if (e.kind === 'gull' && this.birds) { ex = this.birds.gullX[e.idx]; ez = this.birds.gullZ[e.idx]; }
      else if (e.kind === 'pigeon' && this.birds) { ex = this.birds.homeX[e.idx]; ez = this.birds.homeZ[e.idx]; }
      else if (e.kind === 'car' && e.car) { ex = e.car.x; ez = e.car.z; }
      else if (e.kind === 'crane') { ex = e.cx; ez = e.cz; }
      else if (e.kind === 'balloon' && this.balloonsSrc) { this.balloonsSrc.positionAt(e.idx, this.tmpWorld); ex = this.tmpWorld.x; ez = this.tmpWorld.z; }
      else if (e.kind === 'blimp' && e.mover) { ex = e.mover.position.x; ez = e.mover.position.z; }
      else if (e.kind === 'plane' && this.planeMesh) { const a = this.planeMesh.instanceMatrix.array; ex = a[e.idx * 16 + 12]; ez = a[e.idx * 16 + 14]; }
      else { if (e.frozen) this.unfreeze(e); continue; }
      if (e.kind === 'balloon' && carrying) { if (e.frozen) this.unfreeze(e); continue; }
      if (!Number.isFinite(ex) || !Number.isFinite(ez)) { if (e.frozen) this.unfreeze(e); continue; }
      const dcx = ex - cam.x, dcz = ez - cam.z;
      let near2 = dcx * dcx + dcz * dcz;
      if (pp) { const dxp = ex - pp.x, dzp = ez - pp.z; const d2 = dxp * dxp + dzp * dzp; if (d2 < near2) near2 = d2; }
      if (this.hasRide) { const dxr = ex - this.rideX, dzr = ez - this.rideZ; const d2 = dxr * dxr + dzr * dzr; if (d2 < near2) near2 = d2; }
      if (near2 < GUARD_D2) { if (e.frozen) this.unfreeze(e); continue; }
      if (e.kind === 'car' && this.cableSrc?.riding === e.car) { if (e.frozen) this.unfreeze(e); continue; }
      if (e.kind === 'crane' && this.ownerBusy(e.feature)) { if (e.frozen) this.unfreeze(e); continue; }
      if (e.frozen) {
        if (near2 <= RESUME_D2) this.unfreeze(e);
      } else if (near2 > FREEZE_D2) {
        this.freeze(e);
      }
    }
  }

  /** Hold frozen poses after owners' updates. Only frozen entries; no allocation. */
  private hold(): void {
    let gullDirty = false, pigDirty = false, gondDirty = false, paxDirty = false, planeDirty = false;
    const h = this.birds;
    for (const e of this.entries) {
      if (!e.frozen) continue;
      if (e.kind === 'gull') {
        if (!h || !h.gulls.visible) continue;
        h.gullX[e.idx] = e.sx; h.gullY[e.idx] = e.sy; h.gullZ[e.idx] = e.sz;
        h.gullVX[e.idx] = e.svx; h.gullVY[e.idx] = e.svy; h.gullVZ[e.idx] = e.svz;
        h.gullYaw[e.idx] = e.syaw;
        h.gulls.setMatrixAt(e.idx, this.gullSnap[e.idx]);
        h.gullFlap.setX(e.idx, 0);
        gullDirty = true;
      } else if (e.kind === 'pigeon') {
        if (!h || !h.pigeons.visible) continue;
        h.pigState[e.idx] = e.psState; h.pigDelay[e.idx] = e.psDelay; h.pigFlightT[e.idx] = e.psFlightT;
        h.homeX[e.idx] = e.psHomeX; h.homeZ[e.idx] = e.psHomeZ; h.homeYaw[e.idx] = e.psHomeYaw;
        h.pigeons.setMatrixAt(e.idx, this.pigSnap[e.idx]);
        h.pigFlap.setX(e.idx, 0);
        pigDirty = true;
      } else if (e.kind === 'car' && e.car) {
        const c = e.car;
        c.u = e.su; c.dir = e.sdir as 1 | -1; c.dwell = e.sdwell;
        c.x = e.sx; c.y = e.sy; c.z = e.sz; c.yaw = e.syaw; c.riders = e.sriders;
        if (this.gondMesh) {
          const a = this.gondMesh.instanceMatrix.array;
          const off = e.idx * 16;
          for (let i = 0; i < 16; i++) a[off + i] = e.gondMat[i];
          gondDirty = true;
        }
        if (this.paxMesh) {
          const a = this.paxMesh.instanceMatrix.array;
          for (let j = 0; j < PAX_PER_CAR; j++) {
            const off = (e.idx * PAX_PER_CAR + j) * 16;
            const m = e.paxMats[j];
            for (let i = 0; i < 16; i++) a[off + i] = m[i];
          }
          paxDirty = true;
        }
      } else if (e.kind === 'blimp' && e.mover) {
        // Root matrix is baked; hold the cosmetic state the owner rewrites.
        e.mover.position.set(e.sx, e.sy, e.sz);
        e.mover.rotation.set(e.srx, e.sry, e.srz);
        if (this.blimpSrc && typeof this.blimpSrc.scroll === 'number') this.blimpSrc.scroll = e.sScroll;
        if (this.blimpNavMat) this.blimpNavMat.opacity = e.sNav;
        if (this.blimpBannerMat) this.blimpBannerMat.color.setRGB(e.sBr, e.sBg, e.sBb);
      } else if (e.kind === 'plane' && this.planeMesh) {
        this.planeMesh.setMatrixAt(e.idx, e.planeMat);
        planeDirty = true;
      }
    }
    if (planeDirty && this.planeMesh) { this.planeMesh.instanceMatrix.needsUpdate = true; this.holdSmoke(); }
    if (gullDirty && h) { h.gulls.instanceMatrix.needsUpdate = true; h.gullFlap.needsUpdate = true; }
    if (pigDirty && h) { h.pigeons.instanceMatrix.needsUpdate = true; h.pigFlap.needsUpdate = true; }
    if (gondDirty && this.gondMesh) this.gondMesh.instanceMatrix.needsUpdate = true;
    if (paxDirty && this.paxMesh) this.paxMesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (this.frozenCount) this.hold();
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    try { this.scan(); } catch { /* a diet must never break the city */ }
  }

  /** Keep loaded while anything is frozen, so it can be handed back. */
  busy(): boolean { return this.frozenCount > 0; }

  debug() {
    let balloons = 0, frozenBalloons = 0, blimps = 0, frozenBlimps = 0, planes = 0, frozenPlanes = 0;
    for (const e of this.entries) {
      if (e.kind === 'balloon') { balloons++; if (e.frozen) frozenBalloons++; }
      else if (e.kind === 'blimp') { blimps++; if (e.frozen) frozenBlimps++; }
      else if (e.kind === 'plane') { planes++; if (e.frozen) frozenPlanes++; }
    }
    return {
      active: this.entries.length > 0, visible: this.entries.length > 0, frozen: this.frozenCount,
      balloons, frozenBalloons, blimps, frozenBlimps, planes, frozenPlanes,
      smokePinned: !!this.smokeAgeSnap, freezeR: AIRBORNE_FREEZE_M, restoreR: AIRBORNE_RESUME_M, playerGuardR: AIRBORNE_GUARD_M,
    };
  }

  /** Per-kind debug for the thin shell files (balloon / blimp / plane). */
  debugKind(kind: 'balloon' | 'blimp' | 'plane') {
    const d = this.debug();
    if (kind === 'balloon') return { active: d.balloons > 0, visible: d.visible, balloons: d.balloons, frozen: d.frozenBalloons, freezeR: d.freezeR, restoreR: d.restoreR, playerGuardR: d.playerGuardR, delegated: true, owner: 'AirAndCraneConsolidated' };
    if (kind === 'blimp') return { active: d.blimps > 0, visible: d.visible, blimps: d.blimps, frozen: d.frozenBlimps, freezeR: d.freezeR, restoreR: d.restoreR, playerGuardR: d.playerGuardR, delegated: true, owner: 'AirAndCraneConsolidated' };
    return { active: d.planes > 0, visible: d.visible, planes: d.planes, frozen: d.frozenPlanes, smokePinned: d.smokePinned, freezeR: d.freezeR, restoreR: d.restoreR, playerGuardR: d.playerGuardR, delegated: true, owner: 'AirAndCraneConsolidated' };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.entries) if (e.frozen && e.kind === 'crane') this.restoreCrane(e);
    for (const e of this.entries) if (e.frozen && (e.kind === 'balloon' || e.kind === 'blimp')) this.releaseAir(e);
    this.entries.length = 0;
    this.frozenCount = 0;
    this.birds = null; this.birdsChecked = null;
    this.cableSrc = null; this.cableChecked = null; this.cars = null;
    this.gondMesh = null; this.paxMesh = null;
    this.craneBuilt = false; this.craneSignature = -1;
    if (this.blimpRoot) { for (const n of [this.blimpRoot, ...this.blimpRoot.children]) { n.userData.bfdFrozen = false; n.userData.accClaimed = false; } }
    this.balloonsSrc = null; this.balloonsChecked = null; this.blimpSrc = null; this.blimpChecked = null; this.blimpRoot = null;
    this.airShowSrc = null; this.airShowChecked = null; this.planeMesh = null;
    this.smokeAgeSnap = null; this.smokePosSnap = null; this.smokeXYZSnap = null;
    this.blimpNavMat = null; this.blimpBannerMat = null;
    delete (this.game as any).airAndCraneConsolidated;
  }
}
