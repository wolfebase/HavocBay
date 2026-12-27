import * as THREE from 'three';

/**
 * One shared point light for world events (fireworks flashes, meteor impacts, the UFO, the lighthouse lamp...).
 * Every point light in the scene costs every lit fragment of every lit material a lighting loop iteration EVEN AT
 * INTENSITY 0 (three counts lights, not intensities), and adding / removing one recompiles every lit program. So event
 * systems keep their own PointLight objects OUT of the scene and `register()` them here; each frame the one that matters
 * most at the camera (intensity x falloff at the camera's distance) drives the single real light. Constant light count,
 * no recompiles, N-1 fewer per-pixel light loops.
 */
const _p = new THREE.Vector3();

export class EventLights {
  readonly light = new THREE.PointLight(0xffffff, 0, 100, 2);
  private list: THREE.PointLight[] = [];
  /** name of the light driving it last frame (debug) */
  active = '';

  constructor(scene: THREE.Scene) {
    this.light.name = 'event-light';
    this.light.castShadow = false;
    scene.add(this.light);
  }

  /** Use instead of scene.add(light) for event lights; the light's position / colour / intensity / distance / decay are read each frame. */
  register(l: THREE.PointLight) {
    if (l.parent) l.removeFromParent();
    if (!this.list.includes(l)) this.list.push(l);
    if (!l.name) l.name = `event-light-${this.list.length}`;
  }

  /** before each render: pick the light that matters most at the camera */
  update(camera: THREE.Camera) {
    const cx = camera.matrixWorld.elements[12], cy = camera.matrixWorld.elements[13], cz = camera.matrixWorld.elements[14];
    let best: THREE.PointLight | null = null, bs = 0;
    for (let i = 0; i < this.list.length; i++) {
      const l = this.list[i];
      if (!(l.intensity > 0) || !l.visible) continue;
      const d = Math.hypot(l.position.x - cx, l.position.y - cy, l.position.z - cz);
      const f = l.distance > 0 ? Math.max(0, 1 - d / l.distance) : 1;
      const s = l.intensity * (0.05 + f * f); // a light out of range of the camera can still light what the camera sees
      if (s > bs) { bs = s; best = l; }
    }
    const L = this.light;
    if (!best) { L.intensity = 0; this.active = ''; return; }
    L.position.copy(best.position);
    if (best.parent) L.position.copy(best.getWorldPosition(_p));
    L.color.copy(best.color);
    L.intensity = best.intensity;
    L.distance = best.distance;
    L.decay = best.decay;
    this.active = best.name;
  }
}
