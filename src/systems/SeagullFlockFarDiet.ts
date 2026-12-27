import type { Game, System } from '../core/Game';

/**
 * S2096 - Seagull Flock Far Diet, consolidated: debug-only delegate.
 *
 * The Birds.update wrapper (320 m out / 270 m back, 45 m feeding
 * guard) this file used to install is gone. Bird sleep is now
 * decided by one pass in WildlifeConsolidated: 350 m out / 300 m
 * back, 50 m hysteresis, 60 m camera / ride / player guard, one
 * 1 Hz scan, and a calmed flock re-hidden every frame. A second
 * wrapper on Birds.update could freeze a flock one system had
 * woken, or hide it while another system still walked it. This
 * file keeps only its debug() shape, reporting WildlifeConsolidated's
 * gull / pigeon entries. Unregistered in Game.ts (WildlifeConsolidated
 * is the one registered bird diet); harmless if re-registered.
 */
export class SeagullFlockFarDiet implements System {
  constructor(private game: Game) {
    (game as any).seagullFlockFarDiet = this;
  }

  update(_dt: number) { /* no-op: WildlifeConsolidated owns the 1 Hz bird scan */ }

  private consolidated(): Record<string, any> | undefined {
    const byProp = (this.game as any).wildlifeConsolidated;
    if (byProp && typeof byProp.debug === 'function') return byProp;
    const byName = this.game.feature<Record<string, any>>('WildlifeConsolidated');
    return byName && typeof byName.debug === 'function' ? byName : undefined;
  }

  debug() {
    const c = this.consolidated();
    let d: Record<string, any> | undefined;
    try { d = c?.debug?.(); } catch { d = undefined; }
    const calmedKinds: string[] = Array.isArray(d?.calmedKinds) ? d.calmedKinds : [];
    const gullsCalmed = calmedKinds.includes('gulls');
    const pigeonsCalmed = calmedKinds.includes('pigeons');
    const distByKind: Record<string, number> = d?.distByKind ?? {};
    // Legacy shape: one gull flock + six pigeon groups.
    const frozen = (gullsCalmed ? 1 : 0) + (pigeonsCalmed ? 6 : 0);
    return {
      active: d?.active === true,
      visible: d?.visible === true,
      frozen,
      flocks: 7,
      passes: d?.passes ?? 0,
      freezes: d?.freezes ?? 0,
      restores: d?.restores ?? 0,
      freezeR: 350,
      restoreR: 300,
      guardM: 60,
      gullDist: distByKind.gulls ?? -1,
      pigeonDist: distByKind.pigeons ?? -1,
      gullsCalmed,
      pigeonsCalmed,
      delegatedTo: 'WildlifeConsolidated',
    };
  }

  dispose() {
    delete (this.game as any).seagullFlockFarDiet;
  }
}
