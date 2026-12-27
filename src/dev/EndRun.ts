import type { Game } from '../core/Game';

/**
 * Ends what an on-air test started (src/dev/StreamTests.ts calls a feature's start()). Only a third of the features have a
 * stop() that takes no arguments; the others went on after the camera left, and as most features freeze when the camera is
 * far, their clock never ran out: a stale status line on the stream, and a feature that is busy() for ever is never unloaded.
 * end() tries, until the run is really off:
 *   1. a stop / cancel / abort method without arguments
 *   2. the feature's own "you lost" ending: fail(why), stop(won, why), endShift(ok) ... called with false / 0 / a reason
 *   3. its countdown set to nearly zero and one update, so that it ends itself
 *   4. later, with the player away: the stream policy unloads the feature; it is built fresh when somebody comes near again
 * What survives all four is in `noStop` (console, game.streamTests.debug()), and stays marked: HudArbiter hides its line.
 */
const SUF = '(Run|Race|Heist|Job|Mission|Shift|Game|Event|Round|Show|Chase|Contest)';
const STOP = new RegExp(`^(stop|cancel|abort|abandon|quit)${SUF}?$`);
const LOSE = /^(fail|lose|end|stop|cancel|abort|abandon|finish)([A-Z]\w*)?$/;
/** parameters that say whether the run was won or paid: they get false (0 for an amount) */
const WON = /^_?(ok|won|win|pass|passed|success|finished|completed|complete|paid|done|full|good|cleared|announce|banked|safe|made|clean)$/;
const PAY = /^_?(pay|payout|payAmt|reward|amount|cash)$/;
const WHY = /^_?(why|reason|msg|message|text|small|big|sub|note|label|title|line|detail|cause|how|toast)$/;
const CLOCK = /^((time|t|clock|run|round|sec|secs|seconds)?(Left|left)|remain(ing|T|S)?)$/;
const TICK = 0.5, WATCH = 30, AWAY = 250;

interface Run { name: string; t: number; ended: boolean; tries: number }

export class TestRuns {
  /** features whose test run nothing could end (since the page load) */
  readonly noStop: string[] = [];
  private runs = new Map<any, Run>();
  private acc = 0;
  constructor(private game: Game) { (game as any).testRuns = this; }

  /** true while `sys` is in a run that a test started */
  has(sys: unknown): boolean { return this.runs.has(sys); }

  /** a run is on: busy() when the feature has one (its `active` may only mean "open"), else debug().active */
  isOn(o: any): boolean {
    try { return typeof o?.busy === 'function' ? !!o.busy() : !!o?.debug?.()?.active; } catch { return false; }
  }

  begin(o: any, name: string) { this.runs.set(o, { name, t: 0, ended: false, tries: 0 }); }

  /** the test is over: end its run now. A start that only gets going later is caught by tick(). */
  end(o: any) {
    const r = this.runs.get(o); if (!r || r.ended) return;
    r.ended = true; r.t = 0;
    if (this.isOn(o)) this.stop(o);
  }

  tick(dt: number) {
    if (!this.runs.size || (this.acc += dt) < TICK) return;
    const step = this.acc; this.acc = 0;
    for (const [o, r] of this.runs) {
      if (!r.ended) continue;
      r.t += step;
      if (!this.isOn(o)) { if (r.t > WATCH) this.runs.delete(o); continue; }
      if (r.tries < 3) { r.tries++; this.stop(o); continue; }
      const a = o.constructor?.anchor, p = this.game.player.position;
      if (a && typeof a.x === 'number' ? Math.hypot(p.x - a.x, p.z - a.z) < (a.r ?? 60) + AWAY : r.t < 45) continue; // not in front of the camera
      if ((this.game as any).streamPolicy?.drop?.(o)) { this.runs.delete(o); continue; }
      if (!this.noStop.includes(r.name)) { this.noStop.push(r.name); console.warn(`[StreamTests] no way to end the test run of ${r.name}: give it a stop()`); }
    }
  }

  private stop(o: any): boolean {
    const g = this.game as any, cash = g.player.cash, toast = document.getElementById('toast'), said = toast?.innerHTML;
    try {
      for (const [k, args] of this.ways(o)) {
        try { o[k](...args); } catch { /* next way */ }
        if (!this.isOn(o)) return true;
      }
      let clock = false;
      for (const k of Object.keys(o)) if (CLOCK.test(k) && typeof o[k] === 'number' && o[k] > 0) { o[k] = 0.001; clock = true; }
      if (clock) { try { o.update?.(0.02); } catch { /* the game reports it on its next update */ } }
      return !this.isOn(o);
    } finally {
      // nobody played: no pay, and no "RUN FAILED" banner next to the test's PASS
      if (g.player.cash > cash) g.player.cash = cash;
      if (toast && toast.innerHTML !== said) toast.style.opacity = '0';
    }
  }

  /** methods that end a run, best first, with the arguments of a lost one */
  private ways(o: any): [string, unknown[]][] {
    const plain: [string, unknown[]][] = [], known: [string, unknown[]][] = [], other: [string, unknown[]][] = [], sure = new RegExp(`^[a-z]+${SUF}?$`), seen = new Set<string>();
    for (let c = o; c && c !== Object.prototype; c = Object.getPrototypeOf(c)) for (const k of Object.getOwnPropertyNames(c)) {
      if (seen.has(k) || !LOSE.test(k) && !STOP.test(k)) continue;
      seen.add(k);
      const f = Object.getOwnPropertyDescriptor(c, k)?.value;
      if (typeof f !== 'function') continue;
      if (STOP.test(k) && f.length === 0) { plain.push([k, []]); continue; }
      const args = loseArgs(f);
      if (!args || (k.startsWith('finish') && args[0] !== false && args[0] !== 0)) continue; // finish() without "won" is a win
      (sure.test(k) ? known : other).push([k, args]);
    }
    return [...plain, ...known, ...other];
  }
}

/** arguments for "the run is lost", from the parameter names (the dev server keeps them). null = a parameter we do not know */
function loseArgs(f: (...a: any[]) => unknown): unknown[] | null {
  const src = Function.prototype.toString.call(f), from = src.indexOf('(') + 1, args: unknown[] = [];
  let depth = 0, part = '';
  const add = () => {
    const name = /^\s*(\w+)/.exec(part)?.[1], opt = part.includes('='); part = '';
    if (!name) return true;
    if (WON.test(name)) args.push(false);
    else if (PAY.test(name)) args.push(0);
    else if (WHY.test(name)) args.push('Test over');
    else if (opt) args.push(undefined);
    else return false;
    return true;
  };
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (ch === ')' && depth === 0) return add() ? args : null;
    if (ch === ',' && depth === 0) { if (!add()) return null; continue; }
    if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--;
    part += ch;
  }
  return null;
}
