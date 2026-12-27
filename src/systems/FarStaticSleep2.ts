import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Far Static Sleep 2 - far set dressing stops waking every frame.
 *
 * Absorbs DistanceSnooze2: one 1 Hz pass, one distance rule, one
 * wake/sleep flag per prop. Static groups (below) are frozen and
 * showcase roots (SNOOZE_TABLE) are hidden by the same pass, so a
 * prop can no longer wake and sleep twice a second on two clocks.
 *
 * What the earlier passes already do, and what this one does NOT
 * duplicate:
 *  - StaticFreeze (game.feature('StaticFreeze')) freezes leaf meshes in
 *    -chunk / -dress / -kit / landmarks / street-detail groups once, forever.
 *  - StaticFreezePass (game.feature('StaticFreezePass')) freezes leaf meshes
 *    in static / dress groups after observing them still for 30 s.
 *  - StaticKitFreeze2 freezes leaf meshes of kit groups beyond 250 m.
 *
 * The gap: the GROUP itself (and any leaf the other passes skipped because
 * it was still updating, instanced-adjacent, or built late) keeps having its
 * matrix recomputed every frame at 300+ m, where nobody can see it. This
 * pass freezes the whole static group - root matrixAutoUpdate = false, and
 * the leaf meshes this pass claims - only while it is beyond 300 m from the
 * camera, and hands everything back within 240 m (60 m hysteresis), so the
 * dress wakes before anyone can walk into it.
 *
 * Ownership is strict: a mesh already frozen by another pass
 * (matrixAutoUpdate === false, or sffFrozen / skf2Frozen) is never claimed,
 * so restore() only ever undoes this pass's own freezes. Hero / landmark /
 * noBatch / frozen / dynamic groups, groups with a mover, skinned mesh, LOD,
 * light, camera, bone or a userData.busy / moving / animated node anywhere
 * in the subtree are never touched; a busy flag appearing on the root later
 * restores it at the next 1 Hz tick. While StaticFreezePass reports busy()
 * (it is mid-scan) the static half defers, so the two passes never fight.
 *
 * Showcase roots (the old DistanceSnooze2 table) are hidden with
 * group.visible = false beyond the same 300 m and restored below 240 m.
 * Hiding is re-asserted at each 1 Hz tick while snoozed, because most
 * owners assign group.visible on their own update before this system runs
 * (registered after them in Game.ts). Owners that never assign
 * group.visible themselves (forceRestore) get visible = true back on
 * restore; self-managing owners re-show it on their own update.
 *
 * Absolute guard: nothing is slept within 60 m of the camera or of the
 * player's ride (player.vehicle ?? game.flying) - the 240 m restore
 * threshold already sits outside that zone, and the guard is checked
 * explicitly in both halves so a future threshold change cannot break it.
 *
 * Perf: one cached group list, built once after a 2 s settle and rebuilt
 * only when the cheap top-level scene-shape signature changes. The scan
 * itself runs at 1 Hz with squared distances, no traverse per frame, no
 * allocations in the hot path.
 */

const FREEZE_R2 = 300 * 300;
const RESTORE_R2 = 240 * 240; // 60 m hysteresis
const GUARD_R2 = 60 * 60; // never sleep within 60 m of camera / ride
const PASS_DT = 1;
const BUILD_DELAY = 2;
const BAD_NAME = /moving|anim|dynamic|player|vehicle|ped/i;
const SUFFIXES = ['-chunk', '-dress', '-kit', 'landmarks', 'street-detail'];

function nameMatches(name: string): boolean {
  if (!name || BAD_NAME.test(name)) return false;
  const n = name.toLowerCase();
  for (const s of SUFFIXES) if (n.endsWith(s)) return true;
  return n.includes('static') || n.includes('dress') || n.includes('kit');
}

/** A node marked off-limits by its author or by a system flagging it busy. */
function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  if (!u) return false;
  return u.noBatch === true || u.hero === true || u.landmark === true
    || u.frozen === true || u.dynamic === true || u.busy === true
    || u.moving === true || u.animated === true;
}

interface Entry {
  root: THREE.Object3D;
  cx: number;
  cz: number;
  meshes: THREE.Mesh[];
  frozen: boolean;
}

interface SnoozeDef {
  /** addSystem name, used with game.feature(). */
  name: string;
  /** Fallback property the system's constructor sets on the game object. */
  prop: string;
  /** Feature centre in metres (XZ) - the distance anchor. */
  x: number;
  z: number;
  /** Owner never assigns group.visible: restore must force it back. */
  forceRestore: boolean;
}

interface SnoozeEntry extends SnoozeDef {
  sys: any;
  group: { visible: boolean } | null;
  snoozed: boolean;
}

// Former DistanceSnooze2 table (all 350/250 thresholds are now the one
// 300/240 rule above). Verified by opening each file first (only systems
// exposing a `group` field; TS privacy is compile-time only, read via any):
//   seagullShift: SeagullShift private group, `near || active`
//   wishingFountain: WishingFountain private group, never toggled
//   basketball: BasketballCourts CX/CZ 382, 532
//   skatePark: SkatePark CX/CZ -41, 41
//   tennisClub: TennisClub CX/CZ 46, 525
//   zoo: Zoo CX/CZ 451, 287
//   pettingZoo: PettingZoo CX/CZ 451, 369
//   bounceYard: BounceYard CX/CZ -316, 529
//   parasailing: Parasailing RING 164, 476 (table anchor 164, 520)
const SNOOZE_TABLE: readonly SnoozeDef[] = [
  // Not in this table: things that travel (FerryFleet, Regatta, BalloonRides). One fixed point
  // cannot tell where they are; they hide themselves by the distance to each boat or balloon.
  { name: 'SeagullShift', prop: 'seagullShift', x: 262, z: 572, forceRestore: false },
  { name: 'WishingFountain', prop: 'wishingFountain', x: -41, z: -41, forceRestore: true },
  { name: 'BasketballCourts', prop: 'basketball', x: 382, z: 532, forceRestore: true },
  { name: 'SkatePark', prop: 'skatePark', x: -41, z: 41, forceRestore: true },
  { name: 'TennisClub', prop: 'tennisClub', x: 46, z: 525, forceRestore: true },
  { name: 'Zoo', prop: 'zoo', x: 451, z: 287, forceRestore: true },
  { name: 'PettingZoo', prop: 'pettingZoo', x: 451, z: 369, forceRestore: true },
  { name: 'BounceYard', prop: 'bounceYard', x: -316, z: 529, forceRestore: true },
  { name: 'Parasailing', prop: 'parasailing', x: 164, z: 520, forceRestore: true },
];

export class FarStaticSleep2 implements System {
  private game: Game;
  private entries: Entry[] = [];
  private snooze: SnoozeEntry[] = [];
  private acc = 0;
  private snoozeAcc = 0;
  private buildTimer = BUILD_DELAY;
  private built = false;
  private signature = -1;
  private passes = 0;
  private restores = 0;
  private frozenGroups = 0;
  private frozenMeshes = 0;
  private skipped = 0;
  private snoozeHides = 0;
  private snoozeRestores = 0;
  private snoozeSkipped = 0;
  private disposed = false;
  private stack: THREE.Object3D[] = [];
  private tmpWorld = new THREE.Vector3();
  private rideX = 0;
  private rideZ = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).farStaticSleep2 = this;
    for (const d of SNOOZE_TABLE) {
      this.snooze.push({ ...d, sys: null, group: null, snoozed: false });
    }
    this.resolveSnooze();
  }

  /** Cheap top-level shape fingerprint; same idea as StaticFreezePass. */
  private takeSignature(): number {
    let h = this.game.gfx.scene.children.length;
    for (const c of this.game.gfx.scene.children) h = h * 31 + c.children.length;
    return h;
  }

  /** Walk one group once (only on cache build): reject movers, collect claimable leaves. */
  private collectGroup(root: THREE.Object3D): Entry | null {
    if ((root as any).isMesh || !root.children.length || !root.visible || blocked(root)) return null;
    const meshes: THREE.Mesh[] = [];
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      if (n !== root && (BAD_NAME.test(n.name) || blocked(n))) { this.skipped++; return null; }
      const a = n as any;
      if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) { this.skipped++; return null; }
      if (n !== root && a.isMesh && n.children.length === 0) {
        if (!a.isInstancedMesh && mCanClaim(n as THREE.Mesh)) meshes.push(n as THREE.Mesh);
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    root.getWorldPosition(this.tmpWorld);
    return { root, cx: this.tmpWorld.x, cz: this.tmpWorld.z, meshes, frozen: false };
  }

  private collect(): void {
    for (const e of this.entries) this.restoreEntry(e);
    this.entries.length = 0;
    const scene = this.game.gfx.scene;
    for (const c of scene.children) {
      if (nameMatches(c.name)) {
        const e = this.collectGroup(c);
        if (e) this.entries.push(e);
      } else {
        for (const g of c.children) {
          if (nameMatches(g.name)) {
            const e = this.collectGroup(g);
            if (e) this.entries.push(e);
          }
        }
      }
    }
    this.signature = this.takeSignature();
  }

  private freezeEntry(e: Entry): void {
    if (e.frozen || blocked(e.root)) return;
    for (const m of e.meshes) {
      if (!m.parent || !m.matrixAutoUpdate || m.userData.fss2Frozen === true) continue;
      if (!mCanClaim(m)) continue;
      m.updateMatrix(); // bake the current transform before stopping updates
      m.matrixAutoUpdate = false;
      m.frustumCulled = true;
      m.userData.fss2Frozen = true;
      this.frozenMeshes++;
    }
    e.root.updateMatrix();
    e.root.matrixAutoUpdate = false;
    e.root.userData.fss2Frozen = true;
    e.frozen = true;
    this.frozenGroups++;
  }

  private restoreEntry(e: Entry): void {
    if (!e.frozen) return;
    for (const m of e.meshes) {
      if (m.userData.fss2Frozen !== true) continue;
      if (m.parent) { m.matrixAutoUpdate = true; m.updateMatrix(); }
      m.userData.fss2Frozen = false;
      this.frozenMeshes = Math.max(0, this.frozenMeshes - 1);
    }
    if (e.root.parent) { e.root.matrixAutoUpdate = true; e.root.updateMatrix(); }
    e.root.userData.fss2Frozen = false;
    e.frozen = false;
    this.frozenGroups = Math.max(0, this.frozenGroups - 1);
    this.restores++;
  }

  /** Re-resolve showcase systems/groups; a changed instance drops its snoozed flag. */
  private resolveSnooze(): void {
    for (const e of this.snooze) {
      const found = this.game.feature<any>(e.name) ?? (this.game as any)[e.prop] ?? null;
      if (found !== e.sys) {
        e.sys = found;
        e.group = null;
        e.snoozed = false;
      }
      if (!e.sys) continue;
      const v = e.sys.group;
      e.group = v && v.isObject3D ? (v as { visible: boolean }) : null;
    }
  }

  /** Cache the player's ride position (vehicle ?? flying) into rideX/rideZ. */
  private ridePos(): boolean {
    const src = (this.game.player?.vehicle ?? (this.game as any).flying) as any;
    const p = src?.position ?? src?.mesh?.position ?? src?.root?.position
      ?? src?.model?.group?.position ?? src?.group?.position;
    if (!p) return false;
    this.rideX = p.x;
    this.rideZ = p.z;
    return true;
  }

  private wakeSnooze(e: SnoozeEntry): void {
    if (!e.snoozed) return;
    e.snoozed = false;
    this.snoozeRestores++;
    if (e.forceRestore && e.group) e.group.visible = true;
  }

  /** One 1 Hz showcase pass over the merged DistanceSnooze2 list. */
  private evaluateSnooze(): void {
    this.resolveSnooze();
    const cam = this.game.gfx.camera?.position;
    if (!cam) return;
    const hasRide = this.ridePos();
    this.snoozeSkipped = 0;
    for (const e of this.snooze) {
      const g = e.group;
      if (!e.sys || !g) { this.snoozeSkipped++; continue; }
      const dcx = cam.x - e.x, dcz = cam.z - e.z;
      const dCam2 = dcx * dcx + dcz * dcz;
      const dRide2 = hasRide ? (this.rideX - e.x) * (this.rideX - e.x) + (this.rideZ - e.z) * (this.rideZ - e.z) : Number.POSITIVE_INFINITY;
      if (dCam2 <= GUARD_R2 || dRide2 <= GUARD_R2) { this.wakeSnooze(e); continue; }
      if (!e.snoozed) {
        if (dCam2 > FREEZE_R2 && dRide2 > FREEZE_R2) {
          e.snoozed = true;
          g.visible = false;
          this.snoozeHides++;
        }
      } else if (dCam2 <= RESTORE_R2 || dRide2 <= RESTORE_R2) {
        this.wakeSnooze(e);
      } else if (g.visible) {
        // Owner re-showed it since the last tick: hold the snooze.
        g.visible = false;
      }
    }
  }

  private pass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    this.evaluateSnooze();
    // Defer the static half while StaticFreezePass is mid-scan so the two never fight.
    const freezePass = this.game.feature<{ busy?: () => boolean }>('StaticFreezePass');
    if (typeof freezePass?.busy === 'function' && freezePass.busy()) return;
    this.passes++;
    if (!this.entries.length || this.takeSignature() !== this.signature) {
      this.collect();
      return;
    }
    const cam = this.game.gfx.camera.position;
    const player = this.game.player?.position;
    const hasRide = this.ridePos();
    for (const e of this.entries) {
      if (e.frozen && blocked(e.root)) { this.restoreEntry(e); continue; }
      const dcx = cam.x - e.cx, dcz = cam.z - e.cz;
      const dCam2 = dcx * dcx + dcz * dcz;
      let dPlayer2 = dCam2;
      if (player) {
        const dxp = player.x - e.cx, dzp = player.z - e.cz;
        dPlayer2 = dxp * dxp + dzp * dzp;
      }
      const dRide2 = hasRide ? (this.rideX - e.cx) * (this.rideX - e.cx) + (this.rideZ - e.cz) * (this.rideZ - e.cz) : Number.POSITIVE_INFINITY;
      if (dCam2 <= GUARD_R2 || dRide2 <= GUARD_R2) { if (e.frozen) this.restoreEntry(e); continue; }
      if (e.frozen) {
        if (dCam2 <= RESTORE_R2 || dPlayer2 <= RESTORE_R2 || dRide2 <= RESTORE_R2) this.restoreEntry(e);
      } else if (dCam2 > FREEZE_R2 && dPlayer2 > FREEZE_R2 && dRide2 > FREEZE_R2 && e.root.visible) {
        this.freezeEntry(e);
      }
    }
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    if (!this.built) {
      this.buildTimer -= dt;
      if (this.buildTimer <= 0) { this.built = true; this.collect(); }
      // Showcase snooze runs from frame 0 on the same 1 Hz clock as pass().
      this.snoozeAcc += dt;
      if (this.snoozeAcc >= PASS_DT) { this.snoozeAcc = 0; this.evaluateSnooze(); }
      return;
    }
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep loaded while frozen groups still need restoring. */
  busy(): boolean {
    return this.frozenGroups > 0;
  }

  debug(): { active: boolean; visible: boolean; groups: number; frozenGroups: number; frozenMeshes: number; passes: number; restores: number; skipped: number; freezeR: number; restoreR: number; freezePassBusy: boolean; staticFreezeActive: boolean; hidden: number; awake: number; entries: number; resolved: number; snoozeHidden: number; snoozeAwake: number; snoozeEntries: number; snoozeResolved: number; snoozeHides: number; snoozeRestores: number; snoozeSkipped: number } {
    const freezePass = this.game.feature<{ busy?: () => boolean }>('StaticFreezePass');
    const staticFreeze = this.game.feature<{ debug?: () => { active: boolean } }>('StaticFreeze');
    let hidden = 0;
    let resolved = 0;
    let anyShown = false;
    for (const e of this.snooze) {
      if (e.group) resolved++;
      if (e.snoozed) hidden++;
      else if (e.group) anyShown = true;
    }
    return {
      active: this.entries.length > 0 || this.passes > 0 || resolved > 0,
      visible: this.entries.length > 0 || anyShown,
      groups: this.entries.length,
      frozenGroups: this.frozenGroups,
      frozenMeshes: this.frozenMeshes,
      passes: this.passes,
      restores: this.restores,
      skipped: this.skipped,
      freezeR: 300,
      restoreR: 240,
      freezePassBusy: typeof freezePass?.busy === 'function' && freezePass.busy(),
      staticFreezeActive: staticFreeze?.debug?.().active ?? false,
      // Former DistanceSnooze2 debug() fields (snooze half of the merged pass).
      hidden,
      awake: this.snooze.length - hidden,
      entries: this.snooze.length,
      resolved,
      snoozeHidden: hidden,
      snoozeAwake: this.snooze.length - hidden,
      snoozeEntries: this.snooze.length,
      snoozeResolved: resolved,
      snoozeHides: this.snoozeHides,
      snoozeRestores: this.snoozeRestores,
      snoozeSkipped: this.snoozeSkipped,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) this.restoreEntry(e);
    this.entries.length = 0;
    // Streaming teardown: force-restore snoozed groups the owner does
    // not manage itself, so it never inherits a hidden root.
    for (const e of this.snooze) {
      if (e.snoozed && e.forceRestore && e.group) e.group.visible = true;
      e.snoozed = false;
    }
    this.snooze.length = 0;
    delete (this.game as any).farStaticSleep2;
    delete (this.game as any).distanceSnooze2;
  }
}

function mCanClaim(m: THREE.Mesh): boolean {
  if (!m.matrixAutoUpdate) return false; // frozen by StaticFreeze / Pass / author: never claim
  const u = m.userData as Record<string, unknown>;
  return u.dynamic !== true && u.sffFrozen !== true && u.skf2Frozen !== true
    && u.hbMerged !== true && u.fss2Frozen !== true && u.busy !== true;
}
