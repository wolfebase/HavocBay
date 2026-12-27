import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { rideRoot } from './RideGuard';

/**
 * Static Freeze Consolidated - one freeze table for the whole city.
 *
 * Replaces StaticFreeze, StaticFreezePass and StaticFreezePass2, which froze
 * on three clocks (once after 2 s, after 30 s of stillness, and at 200 m for
 * group roots) and could un-freeze against each other. One cached list, one
 * 1 Hz pass, one rule: a static leaf mesh or static group root is frozen
 * (matrixAutoUpdate = false, transform baked first) once it has been observed
 * still across two scans and is more than 350 m from the camera, the player
 * and the player's ride; it is handed back at 300 m (50 m hysteresis) or
 * sooner if its transform moves. Nothing within 60 m of any of the three
 * anchors is ever frozen.
 *
 * The name rules are the union of the three old passes (suffixes -chunk /
 * -dress / -kit / landmarks / street-detail, and contains static / dress /
 * kit / chunk / market / stall / shop / prop / dressing), top-level groups
 * plus one level of nesting. Leaf meshes are collected individually; a group
 * root is frozen too only when its whole subtree is mover-free. Anything
 * already frozen by another system (matrixAutoUpdate === false) is never
 * claimed, so restore() only ever undoes this pass's own freezes.
 *
 * Perf: the list is rebuilt only when the cheap scene-shape signature
 * changes; the pass runs at 1 Hz with squared distances and a reused stack.
 * No per-frame allocation, no updateMatrixWorld(true) on big groups.
 */

const FREEZE_R2 = 350 * 350;
const RESTORE_R2 = 300 * 300; // 50 m hysteresis
const GUARD_R2 = 60 * 60; // never freeze within 60 m of camera / player / ride
const PASS_DT = 1;
const STILL_SCANS = 2;
const BAD_NAME = /moving|anim|dynamic|player|vehicle|ped|character/i;
const SUFFIXES = ['-chunk', '-dress', '-kit', 'landmarks', 'street-detail'];

function nameMatches(name: string): boolean {
  if (BAD_NAME.test(name)) return false;
  for (const s of SUFFIXES) if (name.endsWith(s)) return true;
  const n = name.toLowerCase();
  return n.includes('static') || n.includes('dress') || n.includes('kit')
    || n.includes('chunk') || n.includes('market') || n.includes('stall')
    || n.includes('shop') || n.includes('prop') || n.includes('dressing');
}

function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  return !!u && (u.noBatch === true || u.hero === true || u.landmark === true
    || u.frozen === true || u.dynamic === true || u.sfcFrozen === true);
}

function isMover(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  if (u && (u.dynamic === true || u.moving === true || u.animated === true || u.anim === true)) return true;
  const a = o as any;
  return a.isSkinnedMesh === true || a.isLOD === true || a.isLight === true
    || a.isCamera === true || a.isBone === true || a.isInstancedMesh === true;
}

/** Local transform hash of one node. */
function nodeHash(h: number, o: THREE.Object3D): number {
  const p = o.position, q = o.quaternion, s = o.scale;
  h = Math.imul(h ^ Math.round(p.x * 1024), 16777619);
  h = Math.imul(h ^ Math.round(p.y * 1024), 16777619);
  h = Math.imul(h ^ Math.round(p.z * 1024), 16777619);
  h = Math.imul(h ^ Math.round(q.x * 8192), 16777619);
  h = Math.imul(h ^ Math.round(q.y * 8192), 16777619);
  h = Math.imul(h ^ Math.round(q.z * 8192), 16777619);
  h = Math.imul(h ^ Math.round(q.w * 8192), 16777619);
  h = Math.imul(h ^ Math.round(s.x * 1024), 16777619);
  h = Math.imul(h ^ Math.round(s.y * 1024), 16777619);
  h = Math.imul(h ^ Math.round(s.z * 1024), 16777619);
  return h >>> 0;
}

interface Entry {
  obj: THREE.Object3D;
  root: boolean; // group root (subtree signature) vs leaf mesh (local signature)
  cx: number; cz: number; // cached world centre
  frozen: boolean;
  lastSig: number;
  stillScans: number;
  frozenSig: number;
}

export class StaticFreezeConsolidated implements System {
  private game: Game;
  private entries: Entry[] = [];
  private stack: THREE.Object3D[] = [];
  private scratch = new THREE.Vector3();
  private acc = 0;
  private started = false;
  private disposed = false;
  private signature = -1;
  private passes = 0;
  private frozenCount = 0;
  private restores = 0;
  private skipped = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).staticFreezeConsolidated = this;
  }

  private takeSignature(): number {
    let h = this.game.gfx.scene.children.length;
    for (const c of this.game.gfx.scene.children) h = h * 31 + c.children.length;
    return h;
  }

  private subtreeSignature(root: THREE.Object3D): number {
    let h = 2166136261;
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      h = nodeHash(h, n);
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    return h >>> 0;
  }

  /** Walk one candidate group: collect leaf meshes, report if it is root-freezable. */
  private collectGroup(root: THREE.Object3D): boolean {
    let clean = !(root as any).isMesh && root.children.length > 0 && root.matrixAutoUpdate
      && !blocked(root) && root.visible;
    if (!clean) this.skipped++;
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      if (n !== root) {
        if (blocked(n)) { clean = false; continue; } // prune this branch
        if (BAD_NAME.test(n.name) || isMover(n)) { clean = false; this.skipped++; continue; }
      }
      const a = n as any;
      if (n !== root && a.isMesh && n.children.length === 0 && n.matrixAutoUpdate && !n.userData?.dynamic) {
        n.getWorldPosition(this.scratch);
        this.entries.push({ obj: n, root: false, cx: this.scratch.x, cz: this.scratch.z,
          frozen: false, lastSig: -1, stillScans: 0, frozenSig: -1 });
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    return clean;
  }

  private collect(): void {
    for (const e of this.entries) this.restoreEntry(e, true);
    this.entries.length = 0;
    const scene = this.game.gfx.scene;
    for (const c of scene.children) {
      if (nameMatches(c.name)) {
        if (this.collectGroup(c)) this.pushRoot(c);
      } else {
        for (const g of c.children) if (nameMatches(g.name) && this.collectGroup(g)) this.pushRoot(g);
      }
    }
    this.signature = this.takeSignature();
  }

  private pushRoot(root: THREE.Object3D): void {
    root.getWorldPosition(this.scratch);
    this.entries.push({ obj: root, root: true, cx: this.scratch.x, cz: this.scratch.z,
      frozen: false, lastSig: -1, stillScans: 0, frozenSig: -1 });
  }

  private freezeEntry(e: Entry, sig: number): void {
    e.obj.updateMatrix(); // bake current transform before stopping updates
    e.obj.matrixAutoUpdate = false;
    if ((e.obj as any).isMesh) e.obj.frustumCulled = true;
    e.obj.userData.sfcFrozen = true;
    e.frozen = true; e.frozenSig = sig; e.stillScans = 0;
    this.frozenCount++;
  }

  private restoreEntry(e: Entry, force = false): void {
    if (!e.frozen) return;
    if (e.obj.parent) { e.obj.matrixAutoUpdate = true; e.obj.updateMatrix(); }
    e.obj.userData.sfcFrozen = false;
    e.frozen = false; e.frozenSig = -1; e.lastSig = -1; e.stillScans = 0;
    this.frozenCount = Math.max(0, this.frozenCount - 1);
    if (force) this.restores++;
  }

  /** Squared distance from the entry centre to the nearest of camera / player / ride. */
  private nearestDist2(e: Entry): number {
    const cam = this.game.gfx.camera.position;
    let dx = cam.x - e.cx, dz = cam.z - e.cz;
    let d2 = dx * dx + dz * dz;
    const p = this.game.player?.position;
    if (p) {
      dx = p.x - e.cx; dz = p.z - e.cz;
      const dp = dx * dx + dz * dz;
      if (dp < d2) d2 = dp;
    }
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    if (ride) {
      let rp: { x: number; z: number } | null = ride.position ?? null;
      if (!rp) {
        const root = rideRoot(ride);
        if (root) { root.getWorldPosition(this.scratch); rp = this.scratch; }
      }
      if (rp) {
        dx = rp.x - e.cx; dz = rp.z - e.cz;
        const dr = dx * dx + dz * dz;
        if (dr < d2) d2 = dr;
      }
    }
    return d2;
  }

  private pass(): void {
    this.passes++;
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    if (!this.started || this.takeSignature() !== this.signature) {
      this.started = true;
      this.collect();
      return;
    }
    for (const e of this.entries) {
      if (!e.obj.parent) continue; // streamed out: signature rebuild handles it next pass
      const d2 = this.nearestDist2(e);
      if (e.frozen) {
        const sig = e.root ? this.subtreeSignature(e.obj) : nodeHash(2166136261, e.obj);
        if (d2 <= RESTORE_R2 || sig !== e.frozenSig) this.restoreEntry(e);
        continue;
      }
      if (d2 <= GUARD_R2) { e.lastSig = -1; e.stillScans = 0; continue; } // never freeze near anchors
      const sig = e.root ? this.subtreeSignature(e.obj) : nodeHash(2166136261, e.obj);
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

  restore(): void {
    for (const e of this.entries) this.restoreEntry(e, true);
  }

  debug(): { active: boolean; visible: boolean; entries: number; frozen: number; passes: number; restores: number; skipped: number } {
    return {
      active: this.entries.length > 0 || this.passes > 0,
      visible: true,
      entries: this.entries.length,
      frozen: this.frozenCount,
      passes: this.passes,
      restores: this.restores,
      skipped: this.skipped,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.restore();
    this.entries.length = 0;
    delete (this.game as any).staticFreezeConsolidated;
  }
}
