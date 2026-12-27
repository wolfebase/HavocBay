import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S1863 - CloudCityFarDiet is retired as a duplicate: SkyConsolidated
 * (registered in Game.ts after CloudCity) already freezes and blends
 * back the cloud-city blades from the shared 350/300 far pair with a
 * 60 m protect radius, plus ride / zipline and on-island holds. No
 * second pass may fight it, so this file keeps only debug(), delegated
 * to SkyConsolidated, and update() / busy() are no-ops. The balloon /
 * blimp / whale kinds with no other owner are decided in
 * SkyFarConsolidated (320/270, 40 m guard).
 */
export class CloudCityFarDiet implements System {
  /** Nearest live island (showreel follow subject); SkyConsolidated decides. */
  readonly position = new THREE.Vector3(240, 205, 640);
  private disposed = false;

  constructor(private game: Game) {
    (game as any).cloudCityFarDiet = this;
  }

  update(_dt: number): void { /* SkyConsolidated owns the blades */ }

  busy(): boolean { return false; }

  debug() {
    const sky = (this.game as any).skyConsolidated as { debug?: () => Record<string, unknown> } | undefined;
    let d: Record<string, unknown> = {};
    try { d = sky?.debug?.() ?? {}; } catch { d = {}; }
    return {
      active: d.active === true,
      visible: d.visible === true,
      islands: typeof d.entries === 'number' ? d.entries : 5,
      frozen: typeof d.frozen === 'number' ? d.frozen : 0,
      blending: typeof d.blending === 'number' ? d.blending : 0,
      passes: typeof d.passes === 'number' ? d.passes : 0,
      freezes: typeof d.freezes === 'number' ? d.freezes : 0,
      restores: typeof d.restores === 'number' ? d.restores : 0,
      blends: typeof d.blends === 'number' ? d.blends : 0,
      freezeR: typeof d.freezeR === 'number' ? d.freezeR : 350,
      restoreR: typeof d.restoreR === 'number' ? d.restoreR : 300,
      nearestDist: -1,
    };
  }

  dispose(): void {
    this.disposed = true;
    delete (this.game as any).cloudCityFarDiet;
  }
}
