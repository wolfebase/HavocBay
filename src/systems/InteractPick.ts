/**
 * Which of the "press E" offers in reach is on the button (Interact.ts). The strongest one, unless the player stepped on to another with the
 * "more" key / button: that choice holds while its offer stays in reach, and ends when it is used, left, or when the player's own run or mission
 * puts up a stronger prompt. Pure: no game, no DOM, no allocation per call. Test: node tools/interact-pick.test.mjs
 */
export const FILLER = -500;
/** equally strong: another one must be this much nearer (m) to take over the button */
const NEARER = 0.35;
/** an offer that is not made for a moment is still "in reach" (s) */
const GRACE = 0.3;

export class InteractPick {
  /** offers besides the shown one that the player can step to */
  more = 0;
  /** the player's own choice ('' = the strongest) */
  chosen = '';
  private n = 0;
  private id: string[] = []; private prio: number[] = []; private dist: number[] = []; private minor: boolean[] = []; private run: boolean[] = [];
  private top = ''; private gone = 0; private step = false;

  /** the play page: the own run first, then simply the nearest; no more than `cap` to choose from (Infinity and false: the strongest, all of them) */
  nearest = false; cap = Infinity;

  begin() { this.n = 0; }
  /** an offer in reach. minor = a filler, or it follows the player: never counted as "more". run = made by the player's own run or mission */
  add(id: string, prio: number, dist: number, minor: boolean, run: boolean) {
    const i = this.n++; this.id[i] = id; this.prio[i] = !this.nearest || prio <= FILLER ? prio : run ? 1e6 + prio : prio < 0 ? prio : 0; this.dist[i] = dist; this.minor[i] = minor || prio <= FILLER; this.run[i] = run;
  }
  /** the player asks for the next one: answered by the next pick() */
  next() { this.step = true; }
  /** the shown offer was used */
  used() { this.seen.length = 0; this.chosen = ''; this.step = false; }

  /** index (order of add) of the offer to show, or -1 */
  pick(dt: number): number {
    if (this.n > this.cap) this.thin();
    const n = this.n; let best = -1, was = -1, cur = -1, major = 0;
    for (let i = 0; i < n; i++) {
      if (best < 0 || this.prio[i] > this.prio[best] || (this.prio[i] === this.prio[best] && this.dist[i] < this.dist[best])) best = i;
      if (this.id[i] === this.top) was = i;
      if (this.id[i] === this.chosen) cur = i;
      if (!this.minor[i]) major++;
    }
    if (n <= this.cap) this.seen.length = 0;
    if (best < 0) { this.more = 0; this.top = ''; this.step = false; if (this.chosen && (this.gone += dt) > GRACE) this.chosen = ''; return -1; }
    if (was >= 0 && was !== best && this.prio[was] === this.prio[best] && this.dist[was] < this.dist[best] + NEARER) best = was; // no flicker between two equals
    if (this.id[best] !== this.top) { this.top = this.id[best]; if (this.run[best]) { this.chosen = ''; cur = -1; } }
    if (this.chosen) { if (cur >= 0) this.gone = 0; else if ((this.gone += dt) > GRACE) this.chosen = ''; }
    let shown = cur >= 0 ? cur : best;
    if (this.step) {
      this.step = false;
      if (this.cap < n) { if (this.seen.length >= n - 1) this.seen.length = 0; this.seen.push(this.id[shown]); }
      const to = this.after(shown);
      if (to >= 0) { shown = to; this.chosen = to === best ? '' : this.id[to]; this.gone = 0; }
    }
    this.more = major - (this.minor[shown] ? 0 : 1);
    return shown;
  }

  /** only the `cap` best stay: stronger, then nearer. The one the player stepped to and the one on the button stay as long as they are in reach */
  private thin() {
    let left = 0;
    for (let i = 0; i < this.n; i++) this.out[i] = false;
    for (let i = 0; i < this.n; i++) if (!this.minor[i]) left++;
    while (left > this.cap) {
      let w = -1;
      for (let i = 0; i < this.n; i++) {
        if (this.out[i] || this.minor[i] || this.id[i] === this.chosen) continue;
        if (w < 0 || this.prio[i] < this.prio[w] || (this.prio[i] === this.prio[w] && this.far(i) > this.far(w))) w = i;
      }
      if (w < 0) return;
      this.out[w] = true; this.minor[w] = true; this.prio[w] = -1e9; left--; // out of the round: weaker than any filler
    }
  }
  private out: boolean[] = [];
  /** the ones the player stepped past: among more than `cap` at the very same spot they make room, so that every one gets its turn */
  private seen: string[] = [];
  private far(i: number) { return this.dist[i] - (this.id[i] === this.top ? NEARER * 0.5 : 0) + (this.seen.includes(this.id[i]) ? NEARER : 0); }

  /** a comes before b: stronger first, then by name, so walking about never changes the order */
  private before(a: number, b: number) { return this.prio[a] !== this.prio[b] ? this.prio[a] > this.prio[b] : this.id[a] < this.id[b]; }
  /** the one after `s` in that order; after the last comes the first */
  private after(s: number): number {
    let nx = -1, first = -1;
    for (let i = 0; i < this.n; i++) {
      if (this.minor[i] || i === s) continue;
      if (first < 0 || this.before(i, first)) first = i;
      if (this.before(s, i) && (nx < 0 || this.before(i, nx))) nx = i;
    }
    return nx >= 0 ? nx : first;
  }
}
