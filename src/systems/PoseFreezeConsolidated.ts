import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { rideRoot } from './RideGuard';

/**
 * S2181 - PoseFreezeConsolidated: ONE pose-freeze for the submersible hull
 * and the carnival ferris wheel.
 *
 * Replaces the 1 Hz passes in SubmersibleFarDiet (350 m out / 300 m back)
 * and CarnivalRidesFarDiet (300 m out / 250 m back), which baked a hero
 * group's matrix on separate clocks. One shared decision now: freeze
 * beyond 350 m, resume within 300 m (50 m hysteresis), never freeze or
 * keep frozen anything within 60 m of the camera, the player or the
 * player's ride (player.vehicle ?? game.flying). One 1 Hz scan.
 *
 * Freeze levers are unchanged from the diets they replace:
 *  - hull / wheel: bake the current matrix, then matrixAutoUpdate = false.
 *    Children recompute from the frozen parent, so the owner keeps writing
 *    local transforms without moving the rendered pose.
 *  - submersible lamps / light / gantry ring / sonar: snapshotted at
 *    freeze time, written back every frame after the owner's update
 *    (this system is registered after Submersible and Carnival).
 *  - gondolas: instanceMatrix snapshotted at freeze time, written back
 *    every frame. The diet's own bubble plume advances only on a live
 *    hull, so a frozen hull holds its bubbles still.
 *
 * Never frozen: a hull carrying the player (debug().active = diving,
 * aboard flags, or the player within 12 m), a ride the player is on
 * (Carnival.debug().riding), or a ride while Carnival is closed.
 *
 * Harbour cranes are deliberately NOT re-owned here: AirAndCraneConsolidated
 * already freezes the same movers (harbour-crane-jib / quay-crane-jib /
 * shipyard-crane-load) at 350/300 with the same 60 m guard. A second pass
 * over them would fight it. debugKind('crane') only forwards that owner.
 */
export const POSE_FREEZE_M = 350;
export const POSE_RESUME_M = 300; // 50 m hysteresis
export const POSE_GUARD_M = 60;
const FREEZE_D2 = POSE_FREEZE_M * POSE_FREEZE_M;
const RESUME_D2 = POSE_RESUME_M * POSE_RESUME_M;
const GUARD_D2 = POSE_GUARD_M * POSE_GUARD_M;
const ABOARD_R2 = 12 * 12;
const PASS_DT = 1;
const BUBBLES = 14;
const BUBBLE_LIFT = 6;
const WHEEL_X = 300;
const WHEEL_Z = 660;

interface SubEntry {
  key: object;
  hull: THREE.Object3D | null;
  beaconMat: THREE.MeshStandardMaterial | null;
  markerMat: THREE.MeshStandardMaterial | null;
  subLight: THREE.PointLight | null;
  gantryRing: THREE.Mesh | null;
  sonar: THREE.Mesh | null;
  extraNodes: THREE.Object3D[];
  frozen: boolean;
  seen: boolean;
  beaconI: number;
  markerI: number;
  lightI: number;
  ringScale: number;
  sonarOpacity: number;
}
interface RideEntry {
  carnival: object;
  wheelGroup: THREE.Object3D | null;
  gondolas: { instanceMatrix: { array: Float32Array; needsUpdate: boolean } } | null;
  snapshot: Float32Array | null;
  frozen: boolean;
  seen: boolean;
  cx: number;
  cz: number;
}

export class PoseFreezeConsolidated implements System {
  private subs = new Map<object, SubEntry>();
  private rides: RideEntry[] = [];
  private acc = 0;
  private passes = 0;
  private subFreezes = 0;
  private subRestores = 0;
  private rideFreezes = 0;
  private rideRestores = 0;
  private disposed = false;
  private bubbles: InstBatch | null = null;
  private bubbleT = 0;
  private bubbleSeed = new Float32Array(BUBBLES);
  private m4 = new THREE.Matrix4();
  private bubblesVisible = false;
  private tmpWorld = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).poseFreezeConsolidated = this;
    for (let i = 0; i < BUBBLES; i++) this.bubbleSeed[i] = (i * 0.61803398875) % 1;
    this.bubbles = inst.batch('orb', BUBBLES, { color: 0xbfefff });
    this.bubbles.visible = false;
  }

  // ---- shared decision ----------------------------------------------------

  /** Nearest squared distance from (x,y,z) to camera / player / ride. */
  private nearestD2(x: number, y: number, z: number): number {
    const cam = this.game.gfx.camera.position;
    let d2 = (cam.x - x) ** 2 + (cam.y - y) ** 2 + (cam.z - z) ** 2;
    const p = this.game.player?.position;
    if (p) { const dp = (p.x - x) ** 2 + (p.y - y) ** 2 + (p.z - z) ** 2; if (dp < d2) d2 = dp; }
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    if (ride) {
      const rp: { x: number; y: number; z: number } | null = ride.position ?? null;
      let px = rp?.x, py = rp?.y, pz = rp?.z;
      if (px === undefined) { const root = rideRoot(ride); if (root) { root.getWorldPosition(this.tmpWorld); px = this.tmpWorld.x; py = this.tmpWorld.y; pz = this.tmpWorld.z; } }
      if (px !== undefined && py !== undefined && pz !== undefined) { const dr = (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2; if (dr < d2) d2 = dr; }
    }
    return d2;
  }

  /** Guard wins, then hysteresis: frozen stays frozen until inside 300 m. */
  private wantFar(d2: number, frozen: boolean): boolean {
    if (d2 <= GUARD_D2) return false;
    return frozen ? d2 > RESUME_D2 : d2 > FREEZE_D2;
  }

  // ---- freeze lever (matrix bake) -----------------------------------------

  private static claimable(o: THREE.Object3D): boolean {
    if (!o.parent || !o.matrixAutoUpdate) return false;
    const u = o.userData as Record<string, unknown>;
    return u.pfcFrozen !== true && u.sfdFrozen !== true && u.crfdFrozen !== true
      && u.hcsdFrozen !== true && u.accFrozen !== true && u.fss2Frozen !== true
      && u.sffFrozen !== true && u.skf2Frozen !== true && u.frozen !== true
      && u.noBatch !== true && u.hero !== true && u.landmark !== true;
  }

  private freezeNode(o: THREE.Object3D): void {
    if (!PoseFreezeConsolidated.claimable(o)) return;
    o.updateMatrix(); // bake the current pose before stopping updates
    o.matrixAutoUpdate = false;
    o.userData.pfcFrozen = true;
  }

  private unfreezeNode(o: THREE.Object3D): void {
    if (o.userData.pfcFrozen !== true) return;
    if (o.parent) { o.matrixAutoUpdate = true; o.updateMatrix(); }
    o.userData.pfcFrozen = false;
  }

  // ---- submersible ----------------------------------------------------------

  private findHull(sub: Record<string, unknown>): THREE.Object3D | null {
    const v = sub.sub as THREE.Object3D | undefined;
    if (v && (v as THREE.Object3D).isObject3D) return v;
    const mesh = this.game.gfx.scene.getObjectByName('midnight-dive-sub') as THREE.Object3D | undefined;
    return mesh?.parent ?? null;
  }

  private static stdMat(v: unknown): THREE.MeshStandardMaterial | null {
    return v && (v as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial ? (v as THREE.MeshStandardMaterial) : null;
  }

  private collectSub(): void {
    const sub = (this.game.feature('Submersible') ?? (this.game as any).submersible) as Record<string, unknown> | undefined;
    if (!sub) return;
    let e = this.subs.get(sub as object);
    if (!e) {
      const extras: THREE.Object3D[] = [];
      for (const prop of ['bubbles', 'bubbleMesh', 'bubbleGroup', 'bubbleInst', 'bubblesMesh'] as const) {
        const v = sub[prop] as THREE.Object3D | undefined;
        if (v && (v as THREE.Object3D).isObject3D) extras.push(v);
      }
      e = {
        key: sub as object, hull: null,
        beaconMat: PoseFreezeConsolidated.stdMat(sub.beaconMat),
        markerMat: PoseFreezeConsolidated.stdMat(sub.markerMat),
        subLight: (sub.subLight as THREE.PointLight | undefined) ?? null,
        gantryRing: (sub.gantryRing as THREE.Mesh | undefined) ?? null,
        sonar: (sub.sonar as THREE.Mesh | undefined) ?? null,
        extraNodes: extras, frozen: false, seen: false,
        beaconI: 0, markerI: 0, lightI: 1.4, ringScale: 1, sonarOpacity: 0,
      };
      this.subs.set(sub as object, e);
    }
    e.hull = this.findHull(sub);
    e.seen = true;
  }

  private carryingPlayer(key: object, hull: THREE.Object3D | null): boolean {
    const d = (key as { debug?: () => { active?: boolean } }).debug?.();
    if (d?.active === true) return true; // diving: player is aboard
    const b = key as Record<string, unknown>;
    if (b.carryingPlayer === true || b.playerOnBoard === true || b.aboard === true) return true;
    const p = this.game.player?.position;
    if (p && hull) {
      const dx = p.x - hull.position.x, dy = p.y - hull.position.y, dz = p.z - hull.position.z;
      if (dx * dx + dy * dy + dz * dz <= ABOARD_R2) return true;
    }
    return false;
  }

  private freezeSub(e: SubEntry): void {
    if (e.frozen || !e.hull) return;
    e.beaconI = e.beaconMat?.emissiveIntensity ?? 0;
    e.markerI = e.markerMat?.emissiveIntensity ?? 0;
    e.lightI = e.subLight?.intensity ?? 1.4;
    e.ringScale = e.gantryRing?.scale.x ?? 1;
    e.sonarOpacity = (e.sonar?.material as THREE.MeshBasicMaterial | undefined)?.opacity ?? 0;
    this.freezeNode(e.hull);
    for (const n of e.extraNodes) this.freezeNode(n);
    if (!e.hull.userData.pfcFrozen && !e.extraNodes.some((n) => n.userData.pfcFrozen)) return;
    e.frozen = true;
    this.subFreezes++;
  }

  private restoreSub(e: SubEntry): void {
    if (!e.frozen) return;
    if (e.hull) this.unfreezeNode(e.hull);
    for (const n of e.extraNodes) this.unfreezeNode(n);
    e.frozen = false;
    this.subRestores++;
  }

  private holdSubLamps(e: SubEntry): void {
    if (e.beaconMat) e.beaconMat.emissiveIntensity = e.beaconI;
    if (e.markerMat) e.markerMat.emissiveIntensity = e.markerI;
    if (e.subLight) e.subLight.intensity = e.lightI;
    if (e.gantryRing) e.gantryRing.scale.set(e.ringScale, 1, e.ringScale);
    const sm = e.sonar?.material as THREE.MeshBasicMaterial | undefined;
    if (sm) sm.opacity = e.sonarOpacity;
  }

  private updateBubbles(dt: number, hull: THREE.Object3D | null, frozen: boolean): void {
    if (!this.bubbles) return;
    if (!hull || !hull.parent) { if (this.bubblesVisible) { this.bubbles.visible = false; this.bubblesVisible = false; } return; }
    if (frozen || dt <= 0) return; // hold still: matrices untouched, phase kept
    this.bubbleT += dt;
    const hp = hull.position;
    for (let i = 0; i < BUBBLES; i++) {
      const ph = this.bubbleSeed[i] + this.bubbleT * 0.11;
      const life = ph % 1;
      const ang = this.bubbleSeed[i] * 6.28318 + this.bubbleT * 0.35 + i;
      const r = 0.5 + this.bubbleSeed[i] * 1.1;
      const s = 0.05 + life * 0.13;
      this.m4.makeScale(s, s, s);
      this.m4.setPosition(hp.x + Math.cos(ang) * r, hp.y + 0.6 + life * BUBBLE_LIFT, hp.z + Math.sin(ang) * r);
      this.bubbles.setMatrixAt(i, this.m4);
    }
    if (!this.bubblesVisible) { this.bubbles.visible = true; this.bubblesVisible = true; }
  }

  // ---- carnival wheel -------------------------------------------------------

  private discoverRide(): RideEntry | null {
    const carnival = this.game.feature('Carnival') ?? (this.game as any).carnival;
    if (!carnival) return null;
    let e = this.rides[0];
    if (!e || e.carnival !== carnival) {
      e = { carnival, wheelGroup: null, gondolas: null, snapshot: null, frozen: false, seen: false, cx: WHEEL_X, cz: WHEEL_Z };
      this.rides.length = 0;
      this.rides.push(e);
    }
    const anyC = carnival as Record<string, unknown>;
    const wg = anyC.wheelGroup as THREE.Object3D | undefined;
    if (wg && wg.isObject3D) e.wheelGroup = wg;
    else if (!e.wheelGroup) {
      e.wheelGroup = this.game.gfx.scene.getObjectByName('carnival-wheel-group') as THREE.Object3D | null;
    }
    if (e.wheelGroup?.parent) { e.wheelGroup.getWorldPosition(this.tmpWorld); e.cx = this.tmpWorld.x; e.cz = this.tmpWorld.z; }
    const gon = anyC.gondolas as { isInstancedMesh?: boolean; instanceMatrix?: { array: Float32Array; needsUpdate: boolean } } | undefined;
    if (gon?.isInstancedMesh && gon.instanceMatrix) e.gondolas = gon as RideEntry['gondolas'];
    else if (!e.gondolas) {
      const found = this.game.gfx.scene.getObjectByName('carnival-gondolas') as { isInstancedMesh?: boolean; instanceMatrix?: { array: Float32Array; needsUpdate: boolean } } | null;
      if (found?.isInstancedMesh && found.instanceMatrix) e.gondolas = found as RideEntry['gondolas'];
    }
    e.seen = true;
    return e.wheelGroup && e.wheelGroup.parent ? e : null;
  }

  private playerOnRide(): boolean {
    const dbg = (this.game.feature('Carnival') ?? (this.game as any).carnival) as { debug?: () => { riding?: boolean } } | undefined;
    return dbg?.debug?.().riding === true;
  }

  private carnivalOpen(): boolean {
    const dbg = (this.game.feature('Carnival') ?? (this.game as any).carnival) as { debug?: () => { active?: boolean; visible?: boolean } } | undefined;
    const d = dbg?.debug?.();
    if (!d) return true;
    return d.active === true && d.visible === true;
  }

  private freezeRide(e: RideEntry): void {
    if (e.frozen || !e.wheelGroup || !PoseFreezeConsolidated.claimable(e.wheelGroup)) return;
    e.wheelGroup.updateMatrix(); // bake the current pose before stopping updates
    e.wheelGroup.matrixAutoUpdate = false;
    e.wheelGroup.userData.pfcFrozen = true;
    if (e.gondolas) e.snapshot = e.gondolas.instanceMatrix.array.slice();
    e.frozen = true;
    this.rideFreezes++;
  }

  private restoreRide(e: RideEntry): void {
    if (!e.frozen) return;
    if (e.wheelGroup && e.wheelGroup.userData.pfcFrozen === true && e.wheelGroup.parent) {
      e.wheelGroup.matrixAutoUpdate = true;
      e.wheelGroup.updateMatrix();
      e.wheelGroup.userData.pfcFrozen = false;
    }
    e.snapshot = null;
    e.frozen = false;
    this.rideRestores++;
  }

  private holdGondolas(): void {
    for (const e of this.rides) {
      if (!e.frozen || !e.snapshot || !e.gondolas) continue;
      const arr = e.gondolas.instanceMatrix.array;
      if (arr.length !== e.snapshot.length) continue;
      arr.set(e.snapshot);
      e.gondolas.instanceMatrix.needsUpdate = true;
    }
  }

  // ---- 1 Hz pass --------------------------------------------------------------

  private pass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    this.passes++;
    // Submersible hulls.
    for (const e of this.subs.values()) e.seen = false;
    this.collectSub();
    for (const [key, e] of this.subs) {
      if (!e.seen || !e.hull?.parent) { this.restoreSub(e); this.subs.delete(key); continue; }
      if (this.carryingPlayer(key, e.hull)) { if (e.frozen) this.restoreSub(e); continue; }
      const hp = e.hull.position;
      const want = this.wantFar(this.nearestD2(hp.x, hp.y, hp.z), e.frozen);
      if (e.frozen) { if (!want) this.restoreSub(e); }
      else if (want && e.hull.visible) this.freezeSub(e);
    }
    // Carnival wheel.
    for (const e of this.rides) e.seen = false;
    const ride = this.discoverRide();
    if (!ride) { for (const e of this.rides) { this.restoreRide(e); } this.rides.length = 0; return; }
    if (!ride.seen || !ride.wheelGroup?.parent) { this.restoreRide(ride); this.rides.length = 0; return; }
    if (this.playerOnRide() || !this.carnivalOpen()) { if (ride.frozen) this.restoreRide(ride); return; }
    const want = this.wantFar(this.nearestD2(ride.cx, 0, ride.cz), ride.frozen);
    if (ride.frozen) { if (!want) this.restoreRide(ride); }
    else if (want && ride.wheelGroup.visible) this.freezeRide(ride);
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    // Registered after Submersible and Carnival: hold frozen lamps and
    // gondolas still after their owners' updates this frame.
    let anyFrozen = false;
    let liveHull: THREE.Object3D | null = null;
    for (const e of this.subs.values()) {
      if (e.hull) liveHull = e.hull;
      if (!e.frozen) continue;
      anyFrozen = true;
      this.holdSubLamps(e);
      if (this.carryingPlayer(e.key, e.hull)) this.restoreSub(e); // boarded mid-second
    }
    if (this.rides.some((e) => e.frozen)) this.holdGondolas();
    if (liveHull) this.updateBubbles(dt, liveHull, anyFrozen);
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    try { this.pass(); } catch { /* a diet must never break the city */ }
  }

  /** Keep loaded while anything frozen still needs restoring. */
  busy(): boolean {
    for (const e of this.subs.values()) if (e.frozen) return true;
    for (const e of this.rides) if (e.frozen) return true;
    return false;
  }

  debug(): Record<string, unknown> {
    let subFrozen = 0, rideFrozen = 0, subVisible = false, rideVisible = false;
    for (const e of this.subs.values()) { if (e.frozen) subFrozen++; if (e.hull?.visible) subVisible = true; }
    for (const e of this.rides) { if (e.frozen) rideFrozen++; if (e.wheelGroup?.visible) rideVisible = true; }
    return {
      active: this.subs.size > 0 || this.rides.length > 0 || this.passes > 0,
      visible: subVisible || rideVisible,
      freezeR: POSE_FREEZE_M, restoreR: POSE_RESUME_M, playerGuardR: POSE_GUARD_M,
      passes: this.passes,
      hulls: { hulls: this.subs.size, frozen: subFrozen, freezes: this.subFreezes, restores: this.subRestores, bubbleT: +this.bubbleT.toFixed(2), bubblesVisible: this.bubblesVisible },
      rides: { rides: this.rides.length, frozen: rideFrozen, freezes: this.rideFreezes, restores: this.rideRestores },
    };
  }

  /** Per-kind debug for the thin shell files. Cranes stay owned by AirAndCraneConsolidated. */
  debugKind(kind: 'submersible' | 'carnival' | 'crane'): Record<string, unknown> {
    if (kind === 'crane') {
      const air: any = (this.game as any).airAndCraneConsolidated;
      const d = air?.debug?.() as Record<string, unknown> | undefined;
      return {
        active: d?.active === true, visible: d?.visible === true,
        frozen: d?.frozen ?? 0, passes: d?.passes ?? 0,
        freezeR: POSE_FREEZE_M, restoreR: POSE_RESUME_M, playerGuardR: POSE_GUARD_M,
        delegated: true, owner: 'AirAndCraneConsolidated', via: 'PoseFreezeConsolidated',
      };
    }
    const d = this.debug();
    const base = { freezeR: POSE_FREEZE_M, restoreR: POSE_RESUME_M, playerGuardR: POSE_GUARD_M, delegated: true, owner: 'PoseFreezeConsolidated', passes: this.passes };
    if (kind === 'submersible') {
      const h = d.hulls as Record<string, unknown>;
      let diving = false;
      for (const [key, e] of this.subs) if (this.carryingPlayer(key, e.hull)) diving = true;
      return { active: this.subs.size > 0 || this.passes > 0, visible: h.bubblesVisible === true || [...this.subs.values()].some((e) => e.hull?.visible), ...h, diving, ...base };
    }
    const r = d.rides as Record<string, unknown>;
    return { active: this.rides.length > 0 || this.passes > 0, visible: this.rides.some((e) => e.wheelGroup?.visible), ...r, riding: this.playerOnRide(), ...base };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.subs.values()) this.restoreSub(e);
    this.subs.clear();
    for (const e of this.rides) this.restoreRide(e);
    this.rides.length = 0;
    if (this.bubbles) { this.bubbles.visible = false; this.bubbles.dispose(); this.bubbles = null; }
    this.bubblesVisible = false;
    delete (this.game as any).poseFreezeConsolidated;
  }
}
