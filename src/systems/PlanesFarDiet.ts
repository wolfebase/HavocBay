import type { Game, System } from '../core/Game';

/**
 * S1891: plane prop / burner far-freeze now lives in AirRotorConsolidated
 * (one shared 350 m out / 300 m back / 60 m guard 1 Hz pass, also covering
 * drones and helis). This file is a debug() facade only - it runs no scan
 * and touches no plane. Its Game.ts registration was removed: none existed
 * (SkyFarCull / AirRotorConsolidated own the rotor pass).
 */
export class PlanesFarDiet implements System {
  update(): void { /* no scan: AirRotorConsolidated does it */ }
  constructor(private game: Game) { (game as any).planesFarDiet = this; }
  debug() {
    try {
      const c = (this.game as any).airRotorConsolidated?.debug?.() as Record<string, any> | undefined;
      return {
        active: c?.active ?? false, visible: c?.visible ?? false,
        planes: c?.planes ?? 0, liners: c?.liners ?? 0,
        frozen: (c?.frozenByKind?.plane ?? 0) + (c?.frozenByKind?.liner ?? 0),
        passes: c?.passes ?? 0, freezes: c?.freezes ?? 0, restores: c?.restores ?? 0,
        freezeR: 350, restoreR: 300,
      };
    } catch {
      return { active: false, visible: false, planes: 0, liners: 0, frozen: 0, passes: 0, freezes: 0, restores: 0, freezeR: 350, restoreR: 300 };
    }
  }
  dispose(): void { delete (this.game as any).planesFarDiet; }
}
