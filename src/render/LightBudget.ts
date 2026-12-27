import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Fixed light budget. Features add PointLights / SpotLights freely, but three.js pays for every light in every lit pixel
 * and recompiles every material whenever the number of visible lights changes (that took the stream to 14 fps with 36
 * lights and 1,600 shader programs). This system takes every such light OUT of the scene graph and plays the most
 * important ones (bright, close to the camera) through a pool of POOL real lights that never changes size.
 * Features keep using their light object as before: intensity, colour, position and `visible` are all still read.
 * A SpotLight is played by a pool POINT light set out along its beam and dimmed to match, so it lights what it aims at
 * and not its owner. Lights with userData.keepLight are left alone (only for permanent ones: the light count must not change).
 */
const POOL = 5, RANGE = 140; // + the player's headlight beam (render/DynLight.ts) = 6 local lights in every lit pixel

// Perf: the scan walks the whole ~110k-node scene (it showed up as a 30 ms hitch every 2 s on the stream). Instead of
// scanning blindly every 2 s, Object3D.add reports every Point/Spot light added anywhere (lights inside loaded or
// cloned models are added with .add too) and they are adopted on the same frame without a walk; adding a mesh with no
// geometry / material marks the scene dirty for a full scan within 0.25 s. A full safety scan still runs every 8 s.
let addDirty = true;
const addedLights: THREE.Object3D[] = [];
(function hookAdd() {
  try {
    const P = THREE.Object3D.prototype as any;
    if (P.__lbAddHook) return;
    const orig = P.add;
    P.add = function (this: THREE.Object3D, ...objs: any[]) {
      for (const o of objs) {
        if (!o) continue;
        if (o.isPointLight || o.isSpotLight) { if (addedLights.length < 5000) addedLights.push(o); else addDirty = true; }
        else if ((o.isMesh || o.isLine || o.isPoints) && (!o.geometry || !o.material)) addDirty = true;
      }
      return orig.apply(this, objs);
    };
    P.__lbAddHook = true;
  } catch { addDirty = true; }
})();
interface Virt { light: THREE.PointLight | THREE.SpotLight; anchor: THREE.Object3D; score: number; wp: THREE.Vector3; }
const LIGHT_SWEEP = !(typeof location !== 'undefined' && /[?&]lightsweep=0/.test(location.search));

export class LightBudget implements System {
  private pool: THREE.PointLight[] = [];
  private virt: Virt[] = [];
  private scanT = 0;
  private sinceScan = 0;
  private tmp = new THREE.Vector3();
  private own = new Set<THREE.Object3D>();

  constructor(private game: Game) {
    for (let i = 0; i < POOL; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 30, 2);
      l.name = 'budget-light'; l.castShadow = false;
      game.gfx.scene.add(l); this.pool.push(l); this.own.add(l);
    }
    (game as any).lightBudget = this;
    this.scan();
  }

  private scan() {
    const found: (THREE.PointLight | THREE.SpotLight)[] = [];
    // Scene hygiene: a Mesh / Line / Points with no geometry or no material makes the renderer throw on EVERY frame and
    // takes the whole stream down. Take such objects out and report them once so the model can fix the feature.
    const broken: THREE.Object3D[] = [];
    // one walk for both jobs (perf: this runs every 2 s over the whole ~110k-node scene)
    this.game.gfx.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (((m as any).isMesh || (m as any).isLine || (m as any).isPoints || (m as any).isSprite) && (!(m as any).isSprite && !m.geometry || !m.material)) { broken.push(o); return; }
      const l = o as THREE.PointLight;
      if (((l as any).isPointLight || (l as any).isSpotLight) && !this.own.has(o) && !l.castShadow && !o.userData.keepLight) found.push(l);
    });
    for (const o of broken) {
      let top: THREE.Object3D = o; while (top.parent && top.parent !== this.game.gfx.scene) top = top.parent;
      const msg = 'removed an object with no geometry/material from the scene: ' + (o.name || o.type) + ' under ' + (top.name || top.type);
      if (!(this.game as any).errors.includes(msg)) (this.game as any).errors.push(msg);
      o.parent?.remove(o);
    }
    for (const light of found) {
      const parent = light.parent; if (!parent) continue;
      const anchor = new THREE.Object3D(); anchor.name = 'light-anchor';
      parent.add(anchor); parent.remove(light);
      this.virt.push({ light, anchor, score: 0, wp: new THREE.Vector3() });
    }
    // drop lights whose anchor was removed from the scene with its feature
    if (this.virt.length > 400) this.virt = this.virt.filter((v) => { let p: THREE.Object3D | null = v.anchor; while (p && p !== this.game.gfx.scene) p = p.parent; return !!p; });
  }

  /** Lights whose anchor sits in `gone` (phone feature streaming teardown): forget them now, not at the next 400-entry prune. */
  dropUnder(gone: Set<THREE.Object3D>) {
    this.virt = this.virt.filter((v) => {
      if (gone.has(v.anchor) || (v.anchor.parent && gone.has(v.anchor.parent))) return false;
      // a light the feature had put straight into the scene: its anchor stayed there, and the light went on shining
      if (!LIGHT_SWEEP || !gone.has(v.light) || v.light.parent) return true;
      v.anchor.parent?.remove(v.anchor); return false;
    });
  }

  /** adopt lights reported by the Object3D.add hook (same rules as scan()) */
  private adoptAdded() {
    for (const o of addedLights) {
      const l = o as THREE.PointLight;
      if (!l.parent || this.own.has(o) || l.castShadow || o.userData.keepLight) continue;
      const parent = l.parent;
      const anchor = new THREE.Object3D(); anchor.name = 'light-anchor';
      parent.add(anchor); parent.remove(l);
      this.virt.push({ light: l, anchor, score: 0, wp: new THREE.Vector3() });
    }
    addedLights.length = 0;
  }

  update(dt: number) {
    this.scanT -= dt; this.sinceScan += dt;
    if (this.scanT <= 0 || (addDirty && this.sinceScan >= 0.25)) { this.scanT = 8; this.sinceScan = 0; addDirty = false; addedLights.length = 0; this.scan(); }
    else if (addedLights.length) this.adoptAdded();
    const cam = this.game.gfx.camera.position;
    let live = 0;
    for (const v of this.virt) {
      v.score = 0;
      const L = v.light;
      if (!L.visible || !(L.intensity > 0)) continue;
      // perf: cheap reject on last frame's anchor matrix before the ancestor walk + matrix update (most lights are far)
      const e = v.anchor.matrixWorld.elements, fx = e[12] - cam.x, fy = e[13] - cam.y, fz = e[14] - cam.z;
      if (fx * fx + fy * fy + fz * fz > (RANGE + 40) * (RANGE + 40) && L.position.lengthSq() < 400) continue;
      let p: THREE.Object3D | null = v.anchor, shown = true, rooted = false;
      while (p) { if (!p.visible) { shown = false; break; } if (p === this.game.gfx.scene) { rooted = true; break; } p = p.parent; }
      if (!shown || !rooted) continue;
      v.anchor.updateWorldMatrix(true, false);
      v.wp.copy(L.position).applyMatrix4(v.anchor.matrixWorld);
      const d = v.wp.distanceTo(cam); if (d > RANGE) continue;
      const reach = L.distance > 0 ? L.distance : 40;
      v.score = (Math.min(L.intensity, 400) * reach) / (25 + d * d);
      live++;
    }
    const top = live ? this.virt.filter((v) => v.score > 0).sort((a, b) => b.score - a.score).slice(0, POOL) : [];
    for (let i = 0; i < POOL; i++) {
      const R = this.pool[i], v = top[i];
      if (!v) { R.intensity = 0; continue; }
      R.position.copy(v.wp); R.color.copy(v.light.color);
      R.intensity = v.light.intensity; R.distance = v.light.distance > 0 ? v.light.distance : 40; R.decay = v.light.decay ?? 2;
      const S = v.light as THREE.SpotLight;
      if (S.isSpotLight) {
        const t = S.target; t.updateWorldMatrix(true, false);
        const to = this.tmp.setFromMatrixPosition(t.matrixWorld).sub(v.wp), d = Math.max(0.01, to.length());
        const m = Math.min(d * 0.6, 12), r = Math.max(1, d - m);
        R.position.addScaledVector(to, m / d);
        R.intensity *= Math.min(0.35, Math.pow(r / Math.max(d, r), R.decay)); // same light where the beam lands
        R.distance = Math.min(R.distance, Math.max(6, r * 2.5));
      }
    }
    this.liveN = live;
  }
  private liveN = 0;

  debug() { return { active: true, visible: true, pool: POOL, virtual: this.virt.length, live: this.liveN, lit: this.pool.filter((l) => l.intensity > 0).length }; }
}
