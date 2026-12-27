import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Whatever the player is driving, riding or flying is always on screen. While you are aboard, the ride's root object is
 * pinned: nothing can set it invisible (the attempt is logged once with the file that tried), and no static-scenery system
 * (FeatureCull, SceneDiet, freeze passes) may treat it as furniture. Twice a second it also checks what a pin cannot see:
 * the root left the scene, a parent or the body mesh is off, or the mesh stayed behind while the physics body drove off.
 * Works for cars (player.vehicle) and for bikes, boats, planes and helicopters (game.flying). `game.rideGuard.debug()`.
 */
type Ride = { mesh?: THREE.Object3D; root?: THREE.Object3D; model?: { group?: THREE.Object3D }; body?: { isValid(): boolean; translation(): { x: number; y: number; z: number } } };

export function rideRoot(r: Ride | null | undefined): THREE.Object3D | null { return r ? r.mesh ?? r.root ?? r.model?.group ?? null : null; }

const CHECK = 0.5; // s between checks
const LEFT_BEHIND = 6; // m between the drawn mesh and the body (one frame of lag at top speed is under 3 m)

export class RideGuard implements System {
  private root: THREE.Object3D | null = null;
  private body: THREE.Mesh | null = null;
  private t = 0;
  private bodyT = 0;
  private repairs = 0;
  private log: string[] = [];
  private blamed = new Set<string>();

  constructor(private game: Game) { (game as any).rideGuard = this; }

  update(dt: number) {
    const g = this.game as any, ride = (g.player.vehicle ?? g.flying ?? null) as Ride | null, root = rideRoot(ride);
    if (root !== this.root) { this.unpin(); if (root) this.pin(root); this.t = 0; }
    if (!root || (this.t += dt) < CHECK) return;
    this.t = 0;
    this.check(ride!, root);
  }

  private pin(o: THREE.Object3D) {
    const g = this.game as any;
    this.root = o; this.body = null; this.bodyT = 0;
    g.featureCull?.release?.(o); // it installs its own accessor on `visible`: take that off first
    o.userData.dynamic = o.userData.ride = true; // read by every freeze / cull pass; `ride` also by InteriorCull
    g.gfx.diet?.release?.(o);
    if (!o.matrixAutoUpdate) o.matrixAutoUpdate = true;
    if (!o.visible) this.note('was hidden when boarded', o.name);
    delete (o as any).visible;
    Object.defineProperty(o, 'visible', {
      configurable: true, enumerable: true,
      get: () => !(g.photoMode?.active && g.photoMode.hidden), // photo mode's "hide me" is the one allowed reason
      set: (v: boolean) => { if (!v && !g.photoMode?.active && o === rideRoot(g.player.vehicle ?? g.flying)) this.blame(); }, // not while stepping out
    });
  }

  private unpin() {
    const o = this.root;
    this.root = this.body = null;
    if (!o) return;
    delete (o as any).visible;
    o.visible = true;
    o.userData.ride = false;
  }

  /** somebody tried to hide the ride: name the source file, once per file */
  private blame() {
    if (this.blamed.size > 12) return;
    const at = (new Error().stack ?? '').split('\n').find((l) => /\/src\//.test(l) && !/RideGuard/.test(l));
    const who = at ? /\/src\/([^?:)]+)/.exec(at)?.[1] ?? at.trim() : 'unknown';
    if (this.blamed.has(who)) return;
    this.blamed.add(who);
    this.note('hide blocked', who);
  }

  private note(what: string, who: string) {
    this.repairs++;
    const m = `[RideGuard] ${what}: ${who}`;
    if (this.log.length < 20) { this.log.push(m); console.warn(m); }
  }

  private check(ride: Ride, root: THREE.Object3D) {
    const g = this.game as any, scene = g.gfx.scene as THREE.Scene;
    let top: THREE.Object3D = root;
    for (let o = root.parent; o; o = o.parent) { if (!o.visible && o !== scene) { this.note('parent shown again', o.name || o.type); o.visible = true; } top = o; }
    if (top !== scene) { this.note('put back in the scene', root.name || root.type); scene.add(root); }
    if (!(root.layers.mask & 1)) { this.note('layer restored', root.name); root.layers.enable(0); }
    if (!root.matrixAutoUpdate) { this.note('matrix thawed', root.name); root.matrixAutoUpdate = true; }
    // the body = largest mesh; looked up again every few checks because models load asynchronously
    if (!this.body || --this.bodyT <= 0) {
      this.bodyT = 10; this.body = null;
      let big = -1;
      root.traverse((o) => { const m = o as THREE.Mesh, p = m.isMesh ? m.geometry?.attributes?.position : null; if (p && !(m as any).isInstancedMesh && !(m as any).isSkinnedMesh && !/^Character/.test(m.name)) { const n = m.geometry.index?.count ?? p.count; if (n > big) { big = n; this.body = m; } } });
    }
    for (let o: THREE.Object3D | null = this.body; o && o !== root; o = o.parent) {
      if (!o.visible && !(o.parent as THREE.LOD | null)?.isLOD) { this.note('body shown again', o.name || o.type); o.visible = true; }
      if (!(o.layers.mask & 1)) { this.note('body layer restored', o.name || o.type); o.layers.enable(0); }
    }
    if (ride.body?.isValid()) {
      const t = ride.body.translation(), e = root.matrixWorld.elements;
      if (Math.abs(e[12] - t.x) + Math.abs(e[14] - t.z) < LEFT_BEHIND) this.lag = 0;
      else if (++this.lag > 1) { // twice in a row (a teleport is off for one frame only): a frozen matrix, thaw it and catch up
        this.lag = 0;
        this.note('mesh had stayed behind', root.name || root.type);
        g.gfx.diet?.release?.(root);
        root.updateWorldMatrix(true, true);
      }
    }
  }
  private lag = 0;

  debug() { return { active: true, visible: true, riding: !!this.root, repairs: this.repairs, log: this.log.slice() }; }
  dispose() { this.unpin(); delete (this.game as any).rideGuard; }
}
