import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Static Kit Freeze 2 - far rooms stop re-dressing, again.
 *
 * What the earlier passes already do, and what this pass does NOT duplicate:
 *  - StaticFreeze / StaticFreezePass (game.staticFreeze / game.staticFreezePass)
 *    freeze leaf meshes in -chunk / -dress / -kit / static / dress groups once,
 *    forever, after the mesh has been observed still for 30 s.
 *  - VenueKitDiet2 (game.venueKitDiet2) hides verified interior dressing and
 *    gates room ticks in the 200-600 m band.
 *
 * The gap: kit groups the stillness passes skip (a mover / light / skinned
 * node somewhere in the subtree, a mesh that still re-poses, a group built
 * after the last rescan) keep recomputing their merged meshes every frame
 * even 300 m away, where nobody can see the difference. Once per second
 * this pass, for such static kit groups beyond 250 m, freezes the leaf
 * meshes that are still updating (matrixAutoUpdate = false, transform
 * baked first) and pauses their idle / anim timers; inside 180 m (70 m
 * hysteresis) everything is handed back exactly as it was left.
 *
 * Ownership is strict: a mesh already frozen by StaticFreeze,
 * StaticFreezePass, SceneDiet or an author (matrixAutoUpdate === false, or
 * userData.sffFrozen) is never claimed, so restore() only ever undoes this
 * pass's own freezes. Hero / landmark groups and userData.noBatch groups
 * (and anything under them) are never touched, and a subtree containing a
 * mover, skinned mesh, LOD, light, camera or bone blocks its whole group.
 *
 * Idle timers: there is no central timer registry in the codebase, so this
 * pass stashes every numeric userData entry whose key looks like an idle /
 * anim / phase / timer / clock on a collected node, flags the node with
 * userData.skf2Paused, and rewinds the stashed values on restore - the
 * animation resumes exactly where it froze, with no jump. Animators that
 * check skf2Paused honour the pause directly.
 *
 * Perf: one cached group list, rebuilt only when the cheap top-level
 * scene-shape signature changes; the pass itself runs at 1 Hz with
 * squared-distance checks and no per-frame allocation.
 */

const FREEZE_R2 = 250 * 250;
const RESTORE_R2 = 180 * 180; // 70 m hysteresis
const PASS_DT = 1;
const BAD_NAME = /moving|anim|dynamic|player|vehicle|ped/i;
const TIMER_KEY = /^(idle|anim|phase|timer|elapsed|clock)/i;
const SUFFIXES = ['-chunk', '-dress', '-kit', 'landmarks', 'street-detail'];

function nameMatches(name: string): boolean {
  if (BAD_NAME.test(name)) return false;
  const n = name.toLowerCase();
  for (const s of SUFFIXES) if (n.endsWith(s)) return true;
  return n.includes('static') || n.includes('dress') || n.includes('kit');
}

function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  return !!u && (u.noBatch === true || u.hero === true || u.landmark === true
    || u.frozen === true || u.dynamic === true);
}

interface TimerRecord {
  node: THREE.Object3D;
  key: string;
  value: number;
}

interface Entry {
  root: THREE.Object3D;
  cx: number;
  cz: number;
  meshes: THREE.Mesh[];
  timers: TimerRecord[];
  frozen: boolean;
}

export class StaticKitFreeze2 implements System {
  private game: Game;
  private entries: Entry[] = [];
  private acc = 0;
  private signature = -1;
  private passes = 0;
  private restores = 0;
  private frozenGroups = 0;
  private frozenMeshes = 0;
  private timersPaused = 0;
  private skipped = 0;
  private disposed = false;
  private stack: THREE.Object3D[] = [];
  private tmpWorld = new THREE.Vector3();

  constructor(game: Game) {
    this.game = game;
    (game as any).staticKitFreeze2 = this;
  }

  /** Cheap top-level shape fingerprint; same idea as StaticFreezePass. */
  private takeSignature(): number {
    let h = this.game.gfx.scene.children.length;
    for (const c of this.game.gfx.scene.children) h = h * 31 + c.children.length;
    return h;
  }

  /** Walk one group once (only on cache rebuild): collect claimable leaf
   *  meshes and idle-timer entries. Returns null when the group is off-limits. */
  private collectGroup(root: THREE.Object3D): Entry | null {
    if (blocked(root) || !root.visible) return null;
    // A mover / dynamic node anywhere in the subtree blocks the whole group.
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      if (n !== root && (BAD_NAME.test(n.name) || blocked(n) || n.userData?.dynamic === true)) {
        this.skipped++;
        return null;
      }
      const a = n as any;
      if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) {
        this.skipped++;
        return null;
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }

    const meshes: THREE.Mesh[] = [];
    const timers: TimerRecord[] = [];
    root.getWorldPosition(this.tmpWorld);
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      const u = n.userData as Record<string, unknown>;
      for (const key of Object.keys(u)) {
        if (TIMER_KEY.test(key) && typeof u[key] === 'number' && isFinite(u[key] as number)) {
          timers.push({ node: n, key, value: u[key] as number });
        }
      }
      if ((n as any).isMesh && n.children.length === 0 && n !== root) {
        const m = n as THREE.Mesh;
        const a = m as any;
        if (a.isInstancedMesh || a.isSkinnedMesh || a.isLOD) { this.skipped++; continue; }
        if (!m.matrixAutoUpdate) continue; // frozen by StaticFreeze / Pass / author: never claim
        if (u.dynamic === true || u.sffFrozen === true || u.hbMerged === true) { this.skipped++; continue; }
        if (u.skf2Frozen === true) continue; // already ours (defensive; rebuild restores first)
        meshes.push(m);
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    if (!meshes.length && !timers.length) return null;
    return { root, cx: this.tmpWorld.x, cz: this.tmpWorld.z, meshes, timers, frozen: false };
  }

  private collect(): void {
    for (const e of this.entries) this.restoreEntry(e, true);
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
    for (const m of e.meshes) {
      if (!m.parent || !m.matrixAutoUpdate || m.userData.skf2Frozen === true) continue;
      m.updateMatrix(); // bake the current transform before stopping updates
      m.matrixAutoUpdate = false;
      m.frustumCulled = true;
      m.userData.skf2Frozen = true;
      this.frozenMeshes++;
    }
    for (const t of e.timers) {
      const u = t.node.userData as Record<string, unknown>;
      if (u.skf2Paused === true) continue;
      t.value = typeof u[t.key] === 'number' ? u[t.key] as number : t.value;
      u.skf2Paused = true;
      this.timersPaused++;
    }
    e.root.userData.skf2Frozen = true;
    e.frozen = true;
    this.frozenGroups++;
  }

  private restoreEntry(e: Entry, force = false): void {
    if (!e.frozen) return;
    for (const m of e.meshes) {
      if (m.userData.skf2Frozen !== true) continue;
      if (m.parent) { m.matrixAutoUpdate = true; m.updateMatrix(); }
      m.userData.skf2Frozen = false;
      this.frozenMeshes = Math.max(0, this.frozenMeshes - 1);
    }
    for (const t of e.timers) {
      const u = t.node.userData as Record<string, unknown>;
      if (u.skf2Paused !== true) continue;
      if (typeof u[t.key] === 'number') u[t.key] = t.value; // rewind: resume where it froze
      u.skf2Paused = false;
      this.timersPaused = Math.max(0, this.timersPaused - 1);
    }
    e.root.userData.skf2Frozen = false;
    e.frozen = false;
    this.frozenGroups = Math.max(0, this.frozenGroups - 1);
    if (force) this.restores++;
  }

  private pass(): void {
    this.passes++;
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    if (!this.entries.length || this.takeSignature() !== this.signature) {
      this.collect();
      return;
    }
    const cam = this.game.gfx.camera.position;
    const player = this.game.player?.position;
    for (const e of this.entries) {
      const dxc = cam.x - e.cx, dzc = cam.z - e.cz;
      const dCam2 = dxc * dxc + dzc * dzc;
      // The player standing on the kit overrides the camera: never freeze
      // something the player is touching.
      let d2 = dCam2;
      if (player) {
        const dxp = player.x - e.cx, dzp = player.z - e.cz;
        const dPlayer2 = dxp * dxp + dzp * dzp;
        if (dPlayer2 < d2) d2 = dPlayer2;
      }
      if (e.frozen) {
        if (d2 <= RESTORE_R2) this.restoreEntry(e);
      } else if (d2 > FREEZE_R2 && dCam2 > FREEZE_R2) {
        this.freezeEntry(e);
      }
    }
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  busy(): boolean {
    return this.frozenGroups > 0; // keep loaded while freezes need restoring
  }

  debug(): { active: boolean; visible: boolean; groups: number; frozenGroups: number; frozenMeshes: number; timersPaused: number; passes: number; restores: number; skipped: number } {
    return {
      active: this.entries.length > 0 || this.passes > 0,
      visible: this.entries.length > 0 && this.frozenGroups < this.entries.length,
      groups: this.entries.length,
      frozenGroups: this.frozenGroups,
      frozenMeshes: this.frozenMeshes,
      timersPaused: this.timersPaused,
      passes: this.passes,
      restores: this.restores,
      skipped: this.skipped,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) this.restoreEntry(e, true);
    this.entries.length = 0;
    delete (this.game as any).staticKitFreeze2;
  }
}
