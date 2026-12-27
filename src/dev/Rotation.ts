import type { Act, Scene } from './Rundown';

/**
 * Variety of the stream show: no kind of scene comes twice within PAUSE, and where the running order holds several of a kind (three chases, two
 * races) they take turns, so that not always the first one of the day wins. Camera flights and works of the local model are not a kind: they
 * are kept apart by their place. Lives on over a page load.
 */
const PAUSE = 6 * 60_000, STORY = 30 * 60_000;

export class Rotation {
  private last: Record<string, number> = {}; private turn: Record<string, number> = {}; private all: Scene[];
  constructor(acts: Act[]) { this.all = acts.flatMap((a) => a.scenes); }

  kind(sc: Scene): string | null {
    if (sc.type === 'fly') return 'fly:' + sc.area;
    if (sc.type === 'built' || sc.type === 'fireworks') return null;
    return sc.type === 'air' ? (sc.craft === 'heli' ? 'heli' : 'plane') : sc.type;
  }
  /** may it come now? `bad`: failed before on this page */
  may(sc: Scene, bad: (s: Scene) => boolean): boolean {
    const k = this.kind(sc); if (!k) return true;
    if (Date.now() - (this.last[k] ?? 0) < (k === 'story' ? STORY : PAUSE)) return false;
    if (k === 'story' && Date.now() - (this.last.chase ?? 0) < PAUSE) return false; // it has a chase in it
    if (sc.type === 'fly') return true;
    const same = this.all.filter((s) => this.kind(s) === k && !bad(s));
    return same.length < 2 || same[(this.turn[k] ?? 0) % same.length] === sc;
  }
  took(sc: Scene) { const k = this.kind(sc); if (k === 'story') this.last.chase = Date.now(); if (k) { this.last[k] = Date.now(); this.turn[k] = (this.turn[k] ?? 0) + 1; } }
  /** it was cut short at once and comes again */
  undo(sc: Scene) { const k = this.kind(sc); if (k) { delete this.last[k]; this.turn[k] = Math.max(0, (this.turn[k] ?? 1) - 1); } }
  save() { return { last: this.last, turn: this.turn }; }
  load(s: any) { if (s?.last && s?.turn) { this.last = s.last; this.turn = s.turn; } }
}
