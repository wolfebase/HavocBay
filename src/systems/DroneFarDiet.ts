import type { Game, System } from '../core/Game';

/**
 * S1891: drone rotor far-freeze now lives in AirRotorConsolidated
 * (one shared 350 m out / 300 m back / 60 m guard 1 Hz pass, also covering
 * planes and helis). This file is a debug() facade only - it runs no scan
 * and touches no drone. Its Game.ts registration was removed: none existed
 * (SkyFarCull / AirRotorConsolidated own the rotor pass).
 */
export class DroneFarDiet implements System {
  update(): void { /* no scan: AirRotorConsolidated does it */ }
  constructor(private game: Game) { (game as any).droneFarDiet = this; }
  debug() {
    try {
      const c = (this.game as any).airRotorConsolidated?.debug?.() as Record<string, any> | undefined;
      const fss2 = this.game.feature<{ debug?: () => { active: boolean } }>('FarStaticSleep2');
      return {
        active: c?.active ?? false, visible: c?.visible ?? false,
        drones: c?.drones ?? 0, frozen: c?.frozenByKind?.drone ?? 0, nodesFrozen: c?.frozenByKind?.drone ?? 0,
        passes: c?.passes ?? 0, freezes: c?.freezes ?? 0, restores: c?.restores ?? 0,
        freezeR: 350, restoreR: 300,
        farStaticSleep2Active: fss2?.debug?.().active ?? false,
      };
    } catch {
      return { active: false, visible: false, drones: 0, frozen: 0, nodesFrozen: 0, passes: 0, freezes: 0, restores: 0, freezeR: 350, restoreR: 300, farStaticSleep2Active: false };
    }
  }
  dispose(): void { delete (this.game as any).droneFarDiet; }
}
