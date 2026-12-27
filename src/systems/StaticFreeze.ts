import * as THREE from 'three';
import type { Game } from '../core/Game';

/**
 * [P6] Static Freeze — a one-time (plus rebuild) performance pass.
 *
 * SceneDiet freezes whole subtrees after observing them still, but chunks,
 * dress batches and kits added late (hot reload, relocate, new day) wait for
 * its observation window. This pass walks the scene once, 2 s after boot,
 * and freezes the *leaf* meshes inside groups whose names end in -chunk,
 * -dress, -kit, landmarks or street-detail — the static set dressing that
 * never moves. Leaf-only, and only when no ancestor is already diet-frozen
 * (matrixWorldAutoUpdate === false), so it never fights SceneDiet.
 *
 * Zero per-frame work: update() only counts down two timers and, on a
 * rebuild signature change, restores and re-freezes after a 2 s settle.
 * Never calls updateMatrixWorld(true).
 */

const SUFFIXES = ['-chunk', '-dress', '-kit', 'landmarks', 'street-detail'];
const BAD_NAME = /moving|anim|dynamic|player|vehicle|ped/i;
const FIRST_FREEZE_DELAY = 2;
const RECHECK_INTERVAL = 30;
const SETTLE_DELAY = 2;

function groupMatches(name: string): boolean {
  if (BAD_NAME.test(name)) return false;
  for (const s of SUFFIXES) if (name.endsWith(s)) return true;
  return false;
}

/** True if any ancestor up to the scene is already diet-frozen, or dynamic. */
function blockedByAncestor(o: THREE.Object3D): boolean {
  let p: THREE.Object3D | null = o.parent;
  while (p && !(p as THREE.Scene).isScene) {
    const a = p as any;
    if (p.matrixWorldAutoUpdate === false) return true;
    if (p.userData?.dynamic) return true;
    if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera) return true;
    p = p.parent;
  }
  return false;
}

/** A group is off-limits if anything inside it is known to move. */
function groupHasMovers(root: THREE.Object3D): boolean {
  const stack: THREE.Object3D[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    const a = n as any;
    if (n !== root && BAD_NAME.test(n.name)) return true;
    if (n.userData?.dynamic) return true;
    if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) return true;
    for (let i = 0; i < n.children.length; i++) stack.push(n.children[i]);
  }
  return false;
}

export class StaticFreeze {
  readonly game: Game;
  private frozen = new Set<THREE.Mesh>();
  private frozenList: THREE.Mesh[] = [];
  private skipped = 0;
  private timer = FIRST_FREEZE_DELAY;
  private recheckTimer = RECHECK_INTERVAL;
  private settling = false;
  private settleTimer = 0;
  private signature = -1;
  private passes = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).staticFreeze = this;
  }

  /** Cheap scene-shape fingerprint: top-level children + their child counts. */
  private takeSignature(): number {
    let h = this.game.gfx.scene.children.length;
    for (const c of this.game.gfx.scene.children) h = h * 31 + c.children.length;
    return h;
  }

  freezeAll(): number {
    this.restore();
    this.passes++;
    let count = 0;
    const scene = this.game.gfx.scene;
    // Only top-level groups carry the chunk/dress/kit names in practice;
    // also walk one level of nesting for groups nested under a world root.
    const roots: THREE.Object3D[] = [];
    for (const c of scene.children) {
      if (groupMatches(c.name)) roots.push(c);
      else for (const g of c.children) if (groupMatches(g.name)) roots.push(g);
    }
    const stack: THREE.Object3D[] = [];
    for (const r of roots) {
      if (groupHasMovers(r)) { this.skipped += r.children.length; continue; }
      stack.length = 0;
      stack.push(r);
      while (stack.length) {
        const n = stack.pop()!;
        if ((n as any).isMesh && n.children.length === 0) {
          const m = n as THREE.Mesh;
          if (m.matrixAutoUpdate && !blockedByAncestor(m) && !m.userData?.dynamic) {
            m.matrixAutoUpdate = false;
            m.frustumCulled = true;
            this.frozen.add(m);
            this.frozenList.push(m);
            count++;
          } else {
            this.skipped++;
          }
        }
        for (let i = 0; i < n.children.length; i++) stack.push(n.children[i]);
      }
    }
    return count;
  }

  /** Re-enable every frozen mesh; safe to call repeatedly. */
  restore(): void {
    for (const m of this.frozenList) {
      if (m.parent) m.matrixAutoUpdate = true;
    }
    this.frozen.clear();
    this.frozenList.length = 0;
  }

  update(dt: number): void {
    if (this.settling) {
      this.settleTimer -= dt;
      if (this.settleTimer <= 0) {
        this.settling = false;
        this.freezeAll();
        this.signature = this.takeSignature();
      }
      return;
    }
    if (this.timer > 0) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.freezeAll();
        this.signature = this.takeSignature();
      }
      return;
    }
    this.recheckTimer -= dt;
    if (this.recheckTimer <= 0) {
      this.recheckTimer = RECHECK_INTERVAL;
      if (this.takeSignature() !== this.signature) {
        this.settling = true;
        this.settleTimer = SETTLE_DELAY;
      }
    }
  }

  debug(): { active: boolean; visible: boolean; frozen: number; skipped: number } {
    return {
      active: this.frozen.size > 0 || this.passes > 0,
      visible: true,
      frozen: this.frozen.size,
      skipped: this.skipped,
    };
  }
}
