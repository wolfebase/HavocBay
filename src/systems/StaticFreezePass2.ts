import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Static Freeze Pass 2 - far statics stop re-matrixing (group roots).
 *
 * What the earlier passes already do, and what this pass does NOT duplicate:
 *  - StaticFreezePass (game.feature('StaticFreezePass')) freezes leaf meshes in
 *    static/dress groups after 30 s of observed stillness.
 *  - StaticKitFreeze2 (game.feature('StaticKitFreeze2')) freezes leaf meshes of
 *    kit groups beyond 250 m and restores them inside 180 m.
 * Both work on leaves. A named static group still re-computes its own matrix
 * every frame even when every leaf under it is frozen.
 *
 * This pass freezes the group root itself (matrixAutoUpdate = false, transform
 * baked first) once the whole subtree has been observed still for two 1 Hz
 * scans, beyond 200 m from both camera and player. Inside 140 m (60 m
 * hysteresis) the root is handed back exactly as it was. Leaves are never
 * touched, so the two earlier passes keep full ownership of them.
 *
 * Safety: noBatch / hero / landmark / frozen / dynamic groups and anything
 * under them are skipped, as is any group with a mover in its subtree
 * (dynamic/moving/animated flags, bad names, skinned meshes, LODs, lights,
 * cameras, bones, InstancedMesh). A subtree whose transform signature moves
 * between scans is never frozen, and a frozen group whose signature moves is
 * restored on the next scan. Rebuilding restores everything first.
 *
 * Perf: one cached group list, rebuilt only when the cheap scene-shape
 * signature changes; the pass runs at 1 Hz with squared distances; no
 * allocation in update() (one reused stack, preallocated entry records).
 */

const FREEZE_R2 = 200 * 200;
const RESTORE_R2 = 140 * 140; // 60 m hysteresis
const PASS_DT = 1;
const STILL_SCANS = 2;
const BAD_NAME = /moving|anim|dynamic|player|vehicle|ped|character/i;

function nameMatches(name: string): boolean {
  if (BAD_NAME.test(name)) return false;
  const n = name.toLowerCase();
  return n.includes('static') || n.includes('dress') || n.includes('kit')
    || n.includes('chunk') || n.endsWith('-market') || n.includes('stall')
    || n.includes('shop') || n.includes('prop') || n.includes('dressing');
}

function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  return !!u && (u.noBatch === true || u.hero === true || u.landmark === true
    || u.frozen === true || u.dynamic === true || u.sfp2Frozen === true);
}

function isMover(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  if (u && (u.dynamic === true || u.moving === true || u.animated === true || u.anim === true)) return true;
  const a = o as any;
  return a.isSkinnedMesh === true || a.isLOD === true || a.isLight === true
    || a.isCamera === true || a.isBone === true || a.isInstancedMesh === true;
}

/** Hash of position/quaternion/scale for every node in the subtree. */
function subtreeSignature(root: THREE.Object3D, stack: THREE.Object3D[]): number {
  let h = 2166136261;
  stack.length = 0;
  stack.push(root);
  while (stack.length) {
    const n = stack.pop()!;
    const p = n.position, q = n.quaternion, s = n.scale;
    h = Math.imul(h ^ Math.round(p.x * 1024), 16777619);
    h = Math.imul(h ^ Math.round(p.y * 1024), 16777619);
    h = Math.imul(h ^ Math.round(p.z * 1024), 16777619);
    h = Math.imul(h ^ Math.round(q.x * 8192), 16777619);
    h = Math.imul(h ^ Math.round(q.y * 8192), 16777619);
    h = Math.imul(h ^ Math.round(q.w * 8192), 16777619);
    h = Math.imul(h ^ Math.round(s.x * 1024), 16777619);
    h = Math.imul(h ^ Math.round(s.z * 1024), 16777619);
    for (let i = 0; i < n.children.length; i++) stack.push(n.children[i]);
  }
  return h >>> 0;
}

interface Entry {
  root: THREE.Object3D;
  cx: number; cz: number;
  frozen: boolean;
  lastSig: number;
  stillScans: number;
  frozenSig: number;
}

export class StaticFreezePass2 implements System {
  private game: Game;
  private entries: Entry[] = [];
  private stack: THREE.Object3D[] = [];
  private acc = 0;
  private signature = -1;
  private passes = 0;
  private frozenGroups = 0;
  private restores = 0;
  private skipped = 0;
  private disposed = false;
  private tmpWorld = new THREE.Vector3();

  constructor(game: Game) {
    this.game = game;
    (game as any).staticFreezePass2 = this;
  }

  /** Advisory only: prior passes own leaf freezing; report, never touch. */
  private priorCounts(): { passFrozen: number; kitFrozenGroups: number } {
    const a = this.game.feature<{ debug?: () => { frozen?: number } }>('StaticFreezePass')?.debug?.();
    const b = this.game.feature<{ debug?: () => { frozenGroups?: number } }>('StaticKitFreeze2')?.debug?.();
    return { passFrozen: a?.frozen ?? 0, kitFrozenGroups: b?.frozenGroups ?? 0 };
  }

  private takeSignature(): number {
    let h = this.game.gfx.scene.children.length;
    for (const c of this.game.gfx.scene.children) h = h * 31 + c.children.length;
    return h;
  }

  /** One walk per group, only on cache rebuild: reject movers, capture centre. */
  private collectGroup(root: THREE.Object3D): Entry | null {
    if ((root as any).isMesh || root.children.length === 0 || root.matrixAutoUpdate === false) return null;
    if (blocked(root) || !root.visible) { this.skipped++; return null; }
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      if (n !== root && (BAD_NAME.test(n.name) || blocked(n) || isMover(n))) { this.skipped++; return null; }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    root.getWorldPosition(this.tmpWorld);
    return { root, cx: this.tmpWorld.x, cz: this.tmpWorld.z, frozen: false, lastSig: -1, stillScans: 0, frozenSig: -1 };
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

  private freezeEntry(e: Entry, sig: number): void {
    e.root.updateMatrix(); // bake current transform before stopping updates
    e.root.matrixAutoUpdate = false;
    e.root.userData.sfp2Frozen = true;
    e.frozen = true; e.frozenSig = sig; e.stillScans = 0;
    this.frozenGroups++;
  }

  private restoreEntry(e: Entry, force = false): void {
    if (!e.frozen) return;
    if (e.root.parent) { e.root.matrixAutoUpdate = true; e.root.updateMatrix(); }
    e.root.userData.sfp2Frozen = false;
    e.frozen = false; e.frozenSig = -1; e.lastSig = -1; e.stillScans = 0;
    this.frozenGroups = Math.max(0, this.frozenGroups - 1);
    if (force) this.restores++;
  }

  private pass(): void {
    this.passes++;
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    if (!this.entries.length || this.takeSignature() !== this.signature) { this.collect(); return; }
    const cam = this.game.gfx.camera.position;
    const player = this.game.player?.position;
    for (const e of this.entries) {
      if (!e.root.parent) continue; // streamed out: rebuild next pass
      const dcx = cam.x - e.cx, dcz = cam.z - e.cz;
      let d2 = dcx * dcx + dcz * dcz;
      if (player) {
        const dxp = player.x - e.cx, dzp = player.z - e.cz;
        const dp2 = dxp * dxp + dzp * dzp;
        if (dp2 < d2) d2 = dp2;
      }
      const sig = subtreeSignature(e.root, this.stack);
      if (e.frozen) {
        if (d2 <= RESTORE_R2 || sig !== e.frozenSig) this.restoreEntry(e);
        continue;
      }
      if (sig !== e.lastSig) { e.lastSig = sig; e.stillScans = 0; continue; }
      e.stillScans++;
      if (d2 > FREEZE_R2 && e.stillScans >= STILL_SCANS) this.freezeEntry(e, sig);
    }
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  busy(): boolean { return this.frozenGroups > 0; }

  /** Unfreeze every root this pass froze; safe to call repeatedly. */
  restore(): void {
    for (const e of this.entries) this.restoreEntry(e, true);
  }

  debug(): { active: boolean; visible: boolean; groups: number; frozenGroups: number; passes: number; restores: number; skipped: number; passFrozen: number; kitFrozenGroups: number } {
    const prior = this.priorCounts();
    return {
      active: this.entries.length > 0 || this.passes > 0,
      visible: this.entries.length > 0 && this.frozenGroups < this.entries.length,
      groups: this.entries.length,
      frozenGroups: this.frozenGroups,
      passes: this.passes,
      restores: this.restores,
      skipped: this.skipped,
      passFrozen: prior.passFrozen,
      kitFrozenGroups: prior.kitFrozenGroups,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.restore();
    this.entries.length = 0;
    delete (this.game as any).staticFreezePass2;
  }
}
