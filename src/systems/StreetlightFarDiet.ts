/**
 * StreetlightFarDiet - consolidated delegate (S2231).
 *
 * The streetlight lever now lives only in LightConsolidated: one 1 Hz pass
 * for traffic, lamps and neon, full animation inside 300 m, steady beyond
 * 350 m (50 m hysteresis), never touched within 60 m of the camera or the
 * player's ride. The old 280/230 m halo pulse, its HUD, ring, blip and
 * manual-hold offer duplicated that decision on a separate clock, so a lamp
 * could rest while its neon had not (or vice versa). This file keeps only
 * the class name, debug() and the lamp-registration / intensity API, all
 * forwarded to LightConsolidated. It builds nothing and scans nothing.
 * Not registered in Game.ts (LightConsolidated is the sole registration);
 * kept so older references to the name keep working.
 */
import type { Game, System } from '../core/Game';
import type { LightConsolidated } from './LightConsolidated';

const STEADY = 0.85; // fallback only, before LightConsolidated exists

export class StreetlightFarDiet implements System {
  private disposed = false;

  constructor(private game: Game) {
    (game as any).streetlightFarDiet = this;
  }

  update(): void { /* LightConsolidated owns the only scan; nothing to do here. */ }

  private owner(): LightConsolidated | undefined {
    return this.game.feature<LightConsolidated>('LightConsolidated')
      ?? (this.game as any).lightConsolidated as LightConsolidated | undefined;
  }

  /** Register a lamp owned elsewhere (its halo joins the consolidated diet). */
  registerLamp(x: number, y: number, z: number): number {
    return this.owner()?.registerLamp(x, y, z) ?? -1;
  }

  unregisterLamp(id: number): void { this.owner()?.unregisterLamp(id); }

  /** True while the lamp at this index in the cached list is holding steady. */
  isFrozen(index: number): boolean {
    return this.owner()?.isLampFrozen(index) ?? false;
  }

  /** Diet lamp truth: frozen snapshot while holding, live pulse otherwise. */
  lampIntensity(index: number, t?: number): number {
    return this.owner()?.lampIntensity(index, t) ?? STEADY;
  }

  debug(): {
    active: boolean; visible: boolean; lamps: number; frozen: number; near: number;
    passes: number; freezes: number; resumes: number; nearestDist: number;
    manualHold: boolean; freezeOn: number; wakeOff: number;
  } {
    const c = this.owner()?.debug();
    if (!c) return {
      active: false, visible: false, lamps: 0, frozen: 0, near: 0,
      passes: 0, freezes: 0, resumes: 0, nearestDist: 0,
      manualHold: false, freezeOn: 350, wakeOff: 300,
    };
    return {
      active: !this.disposed && c.active,
      visible: !this.disposed && c.visible,
      lamps: c.lamps.total,
      frozen: c.lamps.frozen,
      near: Math.max(0, c.lamps.total - c.lamps.frozen),
      passes: c.passes,
      freezes: c.freezes,
      resumes: c.resumes,
      nearestDist: c.lamps.nearestDist,
      manualHold: false, // no separate hold lever: LightConsolidated alone decides
      freezeOn: c.steadyM,
      wakeOff: c.fullM,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    delete (this.game as any).streetlightFarDiet;
  }
}
