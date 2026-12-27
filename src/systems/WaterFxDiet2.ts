/**
 * S2182 - WaterFxDiet2: debug-only delegate.
 *
 * The bay-pool shimmer / ripple rest decision (pool at 205,-164) now
 * lives in WaterSurfaceConsolidated, the one water-surface decision
 * owner: one 1 Hz scan, rest beyond 350 m, resume within 300 m (50 m
 * hysteresis), never within 60 m of the camera or player. The ripple
 * and sparkle visuals themselves are rebuilt by WaterFxConsolidated,
 * so this file builds nothing, updates nothing, and holds no state of
 * its own. It never writes globalUniforms.uTime / uWet. Keeps only
 * debug() so old callers keep working.
 */
import type { Game, System } from '../core/Game';

const CX = 205, CZ = -164; // show-spot bay pool

export class WaterFxDiet2 implements System {
  static anchor = { x: CX, z: CZ, r: 360 };

  private disposed = false;

  constructor(private game: Game) {
    (game as any).waterFxDiet2 = this;
  }

  update(): void {}

  private consolidated(): any {
    return this.game.feature('WaterSurfaceConsolidated') ?? (this.game as any).waterSurfaceConsolidated;
  }

  debug() {
    try {
      const c = this.consolidated();
      if (c && typeof c.debug === 'function') {
        const d = c.debug();
        const pool = Array.isArray(d.pools) ? d.pools.find((p: any) => p.cx === CX && p.cz === CZ) : undefined;
        const dieted = pool ? !!pool.resting : false;
        return {
          active: !this.disposed && !!d.active,
          visible: pool ? !dieted : false,
          dieted,
          distance: pool?.distance ?? 0,
          surfaceVisible: true, // the disc is owned by WaterFxConsolidated and never hides
          ripples: dieted ? 0 : 14,
          sparkles: dieted ? 0 : 12,
          waterMeshes: 0,
          heroProtected: 0,
          weatherDieted: false,
          skims: 0,
          passes: d.scans ?? 0,
        };
      }
    } catch { /* fall through to the inert defaults */ }
    return {
      active: false, visible: false, dieted: false, distance: 0,
      surfaceVisible: true, ripples: 0, sparkles: 0, waterMeshes: 0,
      heroProtected: 0, weatherDieted: false, skims: 0, passes: 0,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    delete (this.game as any).waterFxDiet2;
  }
}
