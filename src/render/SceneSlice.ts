import type * as THREE from 'three';

/**
 * A whole-scene walk spread over many frames. Several systems walked all ~65,000 objects once a second in ONE frame; their
 * walks met in the same frame and made single 50-110 ms frames downtown. Same visits, a few hundred a frame.
 * `begin` while a walk is still running is ignored; objects removed meanwhile may still be visited once (check `parent` if it matters).
 */
export class SceneSlice {
  private stack: THREE.Object3D[] = [];
  get running() { return this.stack.length > 0; }
  begin(root: THREE.Object3D): boolean {
    if (this.stack.length) return false;
    this.stack.push(root); return true;
  }
  stop() { this.stack.length = 0; }
  /** visit up to `n` objects; true = the walk ended with this call */
  step(n: number, visit: (o: THREE.Object3D) => void): boolean {
    const s = this.stack; if (!s.length) return false;
    while (n-- > 0 && s.length) {
      const o = s.pop()!, c = o.children;
      for (let i = 0; i < c.length; i++) s.push(c[i]);
      visit(o);
    }
    return s.length === 0;
  }
}
/** objects per frame: the scene has ~65,000, so a walk takes about a second (near shadows must come back that soon) */
export const SLICE = 1500;
