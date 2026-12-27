// Play-HUD toasts: hundreds of features call game.hud.toast(); a player should see ONE small card at a time.
// Queue of at most 3, duplicates within 20 s dropped, low-priority chatter dropped while anything else is queued,
// important lines (missions, money spent, wanted, online events) jump the queue. Animation: opacity + transform only.

import { touchText } from './touchText';

const HIGH = /mission|passed|failed|complete|wasted|wrecked|busted|wanted|heat lost|joined|left the|connected|reconnect|offline|online|bought|purchased|unlocked|record|respawn|patched|released|arrest/i;
const LOW = /showreel|autopilot|tip\b|tips|entering district|discovered|daily|weekly|challenge|tag \d|tags|achievement|progress|streak|combo|near miss|radio|station|fm\b|best|jump|quality|fps\b|detail/i;

/** engineering / stream chatter a player never needs */
const NEVER = /^quality q\d|showreel|autopilot demo|local model|dev feed/i;

/** nice to know, but never instead of a new step of a job: these wait until its line has been up for STEP_S, and go when the next one comes */
const SIDE = /achievement|unlocked|record|joined|left the/i, STEP_S = 4;

/** ms between two cards about things the player has nothing to do with */
const AMBIENT_GAP = 25000;

interface Item { big: string; small: string; secs: number; pri: number; /** news of the world */ amb: boolean; /** waits for the step line of a job */ side: boolean }

export class Toasts {
  readonly el: HTMLDivElement;
  private bigEl: HTMLDivElement;
  private smallEl: HTMLDivElement;
  private q: Item[] = [];
  private cur: Item | null = null;
  private t = 0;
  private hiding = 0;
  private recent = new Map<string, number>();
  /** Calm.ts: `quiet` = a mission, chase or first goal is on; `mine` = this toast is the player's own business */
  ctx: { on: boolean; quiet: boolean; paying: boolean; mine(): boolean; unheard(): boolean; stepAge(): number } | null = null;
  private ambientAt = -1e9;
  /** priority of the card on screen (2 = important) */
  get pri() { return this.cur?.pri ?? -1; }
  /** counters for debug() */
  shown = 0; dropped = 0;

  constructor() {
    this.el = document.createElement('div');
    this.el.id = 'hb-toast';
    this.bigEl = document.createElement('div'); this.bigEl.className = 'hb-toast-big';
    this.smallEl = document.createElement('div'); this.smallEl.className = 'hb-toast-small';
    this.el.append(this.bigEl, this.smallEl);
  }

  /** Strip markup some callers pass (toast text was innerHTML in the old HUD). */
  private clean(s: string): string {
    if (!s) return '';
    const t = String(s);
    return (t.indexOf('<') >= 0 ? t.replace(/<[^>]*>/g, ' ') : t).replace(/\s+/g, ' ').trim().slice(0, 90);
  }

  push(bigRaw: string, smallRaw = '', secs = 3) {
    const big = touchText(this.clean(bigRaw)), small = touchText(this.clean(smallRaw));
    if (!big && !small) return;
    const key = big + '|' + small, now = performance.now(), calm = this.ctx?.on ? this.ctx : null;
    if (calm?.paying) { this.dropped++; return; } // the payout card says it all
    if (calm?.unheard()) { this.dropped++; return; }
    const amb = !!calm && !HIGH.test(big + ' ' + small) && !calm.mine();
    if (amb && calm) { // news of the world: never over a mission, a chase or the first goal, and not one after the other
      if (calm.quiet || now - this.ambientAt < AMBIENT_GAP) { this.dropped++; return; }
      this.ambientAt = now;
    }
    const seen = this.recent.get(key);
    if (seen !== undefined && now - seen < 20000) { this.dropped++; return; }
    if (this.recent.size > 60) this.recent.clear();
    this.recent.set(key, now);
    const text = big + ' ' + small;
    if (NEVER.test(text)) { this.dropped++; return; }
    const pri = HIGH.test(text) ? 2 : LOW.test(text) ? 0 : 1;
    if (this.cur && this.cur.big === big) { this.cur.small = small; this.smallEl.textContent = small; this.t = Math.max(this.t, 1.5); return; }
    if (pri === 0 && (this.cur || this.q.length)) { this.dropped++; return; }
    const item: Item = { big, small, secs: Math.max(1.6, Math.min(5, secs || 3)), pri, amb, side: SIDE.test(text) };
    if (pri === 2) { let i = 0; while (i < this.q.length && this.q[i].pri === 2) i++; this.q.splice(i, 0, item); }
    else this.q.push(item);
    while (this.q.length > 3) { let k = this.q.length - 1; for (let i = this.q.length - 1; i >= 0; i--) if (this.q[i].pri < this.q[k].pri) k = i; this.q.splice(k, 1); this.dropped++; }
    // something important waiting behind a long low-priority card: cut that card short
    if (this.cur && pri > this.cur.pri && this.t > 0.6) this.t = 0.6;
  }

  update(dt: number) {
    if (this.ctx?.on && this.ctx.quiet) { // a mission or a chase began: the world's news goes
      if (this.cur?.amb) this.t = 0;
      for (let i = this.q.length - 1; i >= 0; i--) if (this.q[i].amb) { this.q.splice(i, 1); this.dropped++; }
    }
    const fresh = !!this.ctx?.on && this.ctx.stepAge() < STEP_S;
    if (this.cur) {
      this.t -= dt;
      if (fresh && this.cur.side) this.t = 0;
      if (this.t <= 0) { this.cur = null; this.el.classList.remove('on'); this.hiding = 0.22; }
      return;
    }
    if (this.hiding > 0) { this.hiding -= dt; return; }
    let i = 0;
    if (fresh) while (i < this.q.length && this.q[i].side) i++;
    if (i >= this.q.length) return;
    const n = this.q[i]; this.q.splice(i, 1);
    this.cur = n; this.t = n.secs; this.shown++;
    this.bigEl.textContent = n.big;
    this.smallEl.textContent = n.small;
    this.el.classList.toggle('has-small', !!n.small);
    this.el.classList.toggle('hi', n.pri === 2);
    this.el.classList.add('on');
  }

  get queued() { return this.q.length; }
}
