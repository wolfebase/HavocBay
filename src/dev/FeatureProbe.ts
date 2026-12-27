import * as THREE from 'three';
import type { Game } from '../core/Game';

/**
 * What ONE feature costs and whether it is really there (used by the on-air tests, src/dev/StreamTests.ts).
 *  - cost: the instance's own update / fixedUpdate are timed for the length of the test (own-property wrapper, taken off
 *    again by stop()), so the number is the feature's, not the city's.
 *  - faults: exceptions thrown by those calls, plus game.errors lines that name the feature.
 *  - visible: its Object3Ds (fields, and the .group / .mesh / .object of things in its arrays) tested against the camera
 *    several times during the test, because features blink, move and wake up when the camera arrives.
 */
export const COST_MS = 1;       // own CPU per frame: 6 % of a 60 fps frame; features typically cost 0.01-0.1 ms
export const SPIKE_MS = 20;     // one call this long is a visible hitch
export const SPIKES = 3;        // ... and this many of them in a test is not a coincidence
export const DRAWS_MAX = 80;    // own draw calls on camera (AGENTS.md asks for <= 15; the whole city gets ~600)
const SHARED = new Set(['game', 'g', 'gfx', 'scene', 'camera', 'player', 'city', 'hud', 'traffic', 'world', 'parent']);

export interface Seen { state: 'none' | 'frame' | 'off' | 'hidden' | 'empty'; at: THREE.Vector3 | null; draws: number }

export class FeatureProbe {
  ms = 0; calls = 0; spikes = 0; worst = 0; frames = 0;
  throws: string[] = [];
  private live = false;
  private undo: (() => void)[] = [];
  private fr = new THREE.Frustum(); private pm = new THREE.Matrix4(); private bx = new THREE.Box3(); private sp = new THREE.Sphere();
  constructor(private game: Game, readonly obj: any) {}

  start() {
    if (this.live || !this.obj) return;
    this.live = true;
    for (const k of ['update', 'fixedUpdate']) {
      const o = this.obj, orig = o[k];
      if (typeof orig !== 'function') continue;
      const own = Object.prototype.hasOwnProperty.call(o, k), self = this;
      const wrap = function (this: unknown, dt: number) {
        if (!self.live) return orig.call(this, dt);
        const t = performance.now();
        try { return orig.call(this, dt); }
        catch (e) { if (self.throws.length < 6) self.throws.push(`${k}: ${String((e as Error)?.message ?? e).slice(0, 120)}`); throw e; }
        finally { const d = performance.now() - t; self.ms += d; self.calls++; if (d > self.worst) self.worst = d; if (d > SPIKE_MS) self.spikes++; }
      };
      try { o[k] = wrap; } catch { continue; }
      // give it back only if nobody replaced it meanwhile (then the wrapper stays, inert)
      this.undo.push(() => { if (o[k] === wrap) { if (own) o[k] = orig; else delete o[k]; } });
    }
  }
  stop() { this.live = false; for (const u of this.undo) { try { u(); } catch { /* frozen object */ } } this.undo = []; }

  get msPerFrame() { return this.frames ? this.ms / this.frames : 0; }
  hasLoop() { return typeof this.obj?.update === 'function' || typeof this.obj?.fixedUpdate === 'function'; }

  /** the feature's own scene objects */
  roots(): THREE.Object3D[] {
    const o = this.obj, out = new Set<THREE.Object3D>(), scene = this.game.gfx.scene, cars = new Set<unknown>(this.game.vehicles.map((v: any) => v.mesh ?? v.group));
    const player = (this.game.player as any).mesh;
    const add = (v: any) => { if (v?.isObject3D && v !== scene && !v.isCamera && !v.isLight && v !== player && !cars.has(v)) out.add(v); };
    const deep = (v: any) => {
      if (!v || typeof v !== 'object') return;
      if (v.isObject3D) { add(v); return; }
      for (const k of ['group', 'mesh', 'object', 'root', 'model', 'm']) { const c = v[k]; if (c?.isObject3D) add(c); else if (c?.object?.isObject3D) add(c.object); }
    };
    if (o?.isObject3D) add(o);
    for (const k of Object.keys(o ?? {})) {
      if (SHARED.has(k)) continue;
      const v = o[k];
      if (Array.isArray(v)) for (let i = 0; i < v.length && i < 40; i++) deep(v[i]); else deep(v);
    }
    const inScene = (r: THREE.Object3D) => { for (let p: THREE.Object3D | null = r; p; p = p.parent) if (p === scene) return true; return false; };
    return [...out].filter(inScene);
  }

  look(): Seen {
    const roots = this.roots(), cam = this.game.gfx.camera;
    if (!roots.length) return { state: 'none', at: null, draws: 0 };
    cam.updateMatrixWorld();
    this.pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); this.fr.setFromProjectionMatrix(this.pm);
    let anyShown = false, anyMesh = false, draws = 0, at: THREE.Vector3 | null = null;
    const counted = new Set<THREE.Object3D>();
    const visit = (o: any) => {
      if (!o.visible || counted.has(o)) return;
      counted.add(o);
      if ((o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.layers.test(cam.layers)) {
        anyMesh = true;
        if (this.inFrame(o)) draws += Array.isArray(o.material) ? Math.max(1, o.geometry?.groups?.length ?? 1) : 1;
        else at ??= this.centre(o);
      }
      for (const c of o.children) visit(c);
    };
    for (const r of roots) {
      let shown = true;
      for (let p: THREE.Object3D | null = r; p; p = p.parent) if (!p.visible) { shown = false; break; }
      if (shown) { anyShown = true; visit(r); } else at ??= new THREE.Vector3().setFromMatrixPosition(r.matrixWorld);
    }
    // markers from the shared pool (src/render/SharedInst.ts) belong to an owner group but are drawn elsewhere
    const m = this.marker(roots);
    if (m === 'frame') draws++;
    if (draws > 0) return { state: 'frame', at: null, draws };
    if (!anyShown) return { state: 'hidden', at, draws: 0 };
    return { state: anyMesh || m === 'off' ? 'off' : 'empty', at, draws: 0 };
  }

  /** where it stands: merged geometry is often baked in world space with the mesh itself at 0,0,0 */
  private centre(o: any): THREE.Vector3 {
    const b = o.isInstancedMesh ? o.boundingSphere : o.geometry?.boundingSphere ?? (o.geometry?.boundingBox ? o.geometry.boundingBox.getBoundingSphere(this.sp) : null);
    return b ? b.center.clone().applyMatrix4(o.matrixWorld) : new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
  }

  private inFrame(o: any): boolean {
    if (o.isInstancedMesh) {
      if (o.count <= 0) return false;
      if (!o.boundingSphere) { try { o.computeBoundingSphere(); } catch { return false; } }
      if (o.boundingSphere) { this.sp.copy(o.boundingSphere).applyMatrix4(o.matrixWorld); return this.fr.intersectsSphere(this.sp); }
      return false;
    }
    const g = o.geometry;
    if (!g?.attributes?.position?.count) return false;
    if (g.drawRange?.count === 0) return false;
    if (!g.boundingBox) { try { g.computeBoundingBox(); } catch { return false; } }
    this.bx.copy(g.boundingBox).applyMatrix4(o.matrixWorld);
    return !this.bx.isEmpty() && this.fr.intersectsBox(this.bx);
  }

  /** any shared marker owned by one of these roots (or a group below them): on camera, or at least shown */
  private marker(roots: THREE.Object3D[]): 'frame' | 'off' | null {
    let res: 'off' | null = null;
    const o = this.obj, p = new THREE.Vector3(), set = new Set(roots);
    const test = (h: any): boolean => {
      if (!h || typeof h !== 'object') return false;
      if (Array.isArray(h.handles)) { for (const x of h.handles) if (test(x)) return true; return false; } // InstBatch
      if (h.visible === false || h.removed || !h.owner?.isObject3D || !(h.m instanceof Float32Array)) return false;
      let mine = false;
      for (let q: THREE.Object3D | null = h.owner; q; q = q.parent) { if (!q.visible) return false; if (set.has(q)) mine = true; }
      if (!mine) return false;
      res = 'off';
      return this.fr.containsPoint(p.set(h.m[12], h.m[13] + 0.2, h.m[14]));
    };
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (Array.isArray(v)) { for (let i = 0; i < v.length && i < 40; i++) if (test(v[i])) return 'frame'; } else if (test(v)) return 'frame';
    }
    return res;
  }

  /** names an error line can use for this feature: property, addSystem name, class (= file) name */
  names(sys: string): string[] {
    const s = new Set<string>([sys]);
    const c = this.obj?.constructor?.name; if (c && c !== 'Object') s.add(c);
    for (const [k, v] of this.game.named) if (v === this.obj) { s.add(k); break; }
    return [...s].filter((x) => x.length > 2).map((x) => x.toLowerCase());
  }
}

/** who does this error line name? 'own' | another file / system | '' (nobody) */
export function blame(line: string, names: string[]): string {
  const l = line.toLowerCase(), hit = (n: string) => new RegExp(`\\b${n.replace(/[^\w]/g, '')}\\b`).test(l);
  if (names.some(hit)) return 'own';
  const sys = /^system (\w+) (?:threw|failed)/.exec(line)?.[1];
  if (sys) return sys;
  const f = /([A-Za-z0-9_]+)\.ts\b/.exec(line)?.[1];
  return f && !/^(Game|Bus|FeatureProbe|StreamTests)$/.test(f) ? f : '';
}
