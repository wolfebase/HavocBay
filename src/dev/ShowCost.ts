import type { Game } from '../core/Game';

/** what the stream show's own parts take, measured on the stream itself and written to the runtime log: calls, mean and longest ms, share per picture */
export class ShowCost {
  private a: Record<string, { ms: number; n: number; max: number }> = {};
  private from = 0;
  constructor(private game: Game) {
    const gfx = game.gfx as any;
    try { this.wrap(gfx.pmrem, 'fromScene', 'skyBake'); this.wrap(gfx.post, 'update', 'post'); this.wrap(gfx.celestial, 'update', 'celestial'); } catch (e) { console.warn('[show] cost', e); }
  }
  add(k: string, t0: number) { const d = performance.now() - t0, c = (this.a[k] ??= { ms: 0, n: 0, max: 0 }); c.ms += d; c.n++; if (d > c.max) c.max = d; }
  /** times a method of an object from outside */
  wrap(o: any, f: string, k: string) {
    const orig = o?.[f]; if (typeof orig !== 'function') return;
    o[f] = (...a: unknown[]) => { const t = performance.now(); try { return orig.apply(o, a); } finally { this.add(k, t); } };
  }
  debug() {
    this.from ||= (this.game as any).frame ?? 0; const N = Math.max(1, ((this.game as any).frame ?? 0) - this.from);
    return Object.fromEntries(Object.entries(this.a).map(([k, c]) => [k, `n ${c.n} mean ${(c.ms / c.n).toFixed(3)} max ${c.max.toFixed(1)} perPicture ${(c.ms / N).toFixed(4)}`]));
  }
}
