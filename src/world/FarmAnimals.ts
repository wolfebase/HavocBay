import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Flock } from '../systems/AnimalFlock';
import { trialOn } from '../render/AnimalKit';
import { IS_MOBILE } from '../core/Tier';
import { FARMSTEADS } from './RuralLayout';

/** the farms draw their old box cows and hens only where this system does not run (?animals=0, phones) */
export const liveFarms = trialOn && !IS_MOBILE;
const NEAR = 380;

/** Cows on the back pasture and hens by the porch of both farms: they graze, wander, and run from cars and shots. */
export class FarmAnimals implements System {
  private group = new THREE.Group();
  private farms: { x: number; z: number; on: THREE.Group; flocks: Flock[] }[] = [];
  constructor(private game: Game) {
    (game as any).farmAnimals = this;
    this.group.name = 'farm-animals'; this.group.userData.noCull = true; game.gfx.scene.add(this.group);
    if (!liveFarms) return;
    for (const f of FARMSTEADS) {
      const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw), on = new THREE.Group(); on.name = 'farm-herds'; this.group.add(on);
      const b = (x: number, z: number) => (x - f.x) * sn + (z - f.z) * cs; // depth of the yard: the pasture lies behind the fence at -18
      const at = (a: number, d: number) => ({ x: f.x + a * cs + d * sn, z: f.z - a * sn + d * cs });
      // MagnetSalvageYard stands on the pasture of Larkin Farm: its cows graze on the ridge meadow instead
      const larkin = f.name === 'Larkin Farm', cows = larkin ? { x: 1088, z: -636 } : at(0, -31);
      this.farms.push({ x: f.x, z: f.z, on, flocks: [
        new Flock(game, 'cow', 6, { owner: on, ...cows, r: larkin ? 9 : 11, block: larkin ? undefined : (x, z) => b(x, z) > -20 }),
        new Flock(game, 'chicken', 8, { owner: on, ...at(-5, 15), r: 3.5, shy: 1.6, block: (x, z) => b(x, z) < 13.2 }),
      ] });
    }
  }
  update(dt: number) {
    const c = this.game.gfx.camera.position;
    for (const f of this.farms) {
      const near = (c.x - f.x) ** 2 + (c.z - f.z) ** 2 < NEAR * NEAR; if (f.on.visible !== near) f.on.visible = near;
      if (near) for (const k of f.flocks) k.update(dt);
    }
  }
  debug() { return { active: true, visible: this.farms.some((f) => f.on.visible), farms: this.farms.length, scared: this.farms.reduce((n, f) => n + f.flocks.reduce((m, k) => m + k.scared, 0), 0) }; }
  dispose() { for (const f of this.farms) for (const k of f.flocks) k.dispose(); this.farms.length = 0; this.game.gfx.scene.remove(this.group); delete (this.game as any).farmAnimals; }
}
