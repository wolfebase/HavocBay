// Calm: the ONE message system of the player HUD (never on the stream page).
//   * at most one message at the top and one hint at the bottom; a contact's line is a slim line above the speed
//   * the middle of the screen (20-80 % wide, 25-75 % high) stays free while driving, flying, chased or shooting
//   * world events and tips are dropped while a mission, a chase or a new player's first goal is on
// Features need no code for this: they keep calling toast / hud.region / interact.offer. Interact asks `fast` (no ambient
// "Hold E" for a player who drives past), Toasts asks `quiet` and `mine()`.
// Off switch: open the page with ?msgs=old (or localStorage hb.msgs = 'old'), or game.hud.calm.set(false) while it runs.
// Cost: 5 Hz over the ~20 children of the two columns; 2 Hz over feature panels, only while moving.
import type { Game } from '../../core/Game';

const START_ON = (() => {
  try { return (new URLSearchParams(location.search).get('msgs') ?? localStorage.getItem('hb.msgs')) !== 'old'; } catch { return true; }
})();

/** higher wins its column; anything not listed is a feature line (HudArbiter picked it) */
const TOP: Record<string, number> = { 'mh-aband': 110, 'mh-obj': 80, 'street-race': 70, 'taxi-job': 70, bounty: 65, 'hb-first': 50, 'venue-banner': 30 };
const BOTTOM: Record<string, number> = { 'hb-prompt': 100, 'mh-offer': 90, 'garage-panel': 70, 'shop-hint': 70, 'hint-card': 60, 'heli-prompt': 55, 'craft-prompt': 55 };
const FEATURE_LINE = 40;
/** rows that are not messages: always in their column */
const FIXED = new Set(['hb-speed', 'mh-cap']);

const OWN = /^(hb-|rg-|lm-|mh-)/;
const NEVER = new Set(['ui', 'game', 'devfeed', 'fps', 'phone', 'phone-buzz', 'chips', 'title', 'barks', 'bigmap', 'pursuit-roles']); // pursuit-roles: "can the police see me?", at the edge of the middle
const FAST_ON = 15, FAST_OFF = 12; // km/h

export class Calm {
  on = false;
  /** driving faster than a person runs */
  fast = false;
  /** driving, flying, chased or shooting: nothing in the middle of the screen */
  moving = false;
  /** a mission, a chase or the first goal is on: no world news, no tips */
  quiet = true;
  private t = 0; private midT = 0; private saidAt = -1e9; private said = false; private shotAt = -1e9;
  private hidden: HTMLElement[] = [];
  private midLog = new Set<string>();
  /** features whose run began with an action of the player */
  private begun = new WeakSet<object>();
  /** first goal, mission or title screen: only runs in `begun` may speak */
  private strict = true;
  /** a new player before the first job is done (at most 5 minutes): no invitations at all */
  fresh = false;

  /** just after a job: the payout card stands alone for a moment */
  private paidAt = -1e9;

  constructor(private game: Game, private tc: HTMLElement, private bc: HTMLElement, private toast: { el: HTMLElement; pri: number }, private newcomer: () => boolean) {
    game.bus.on('shot', (e) => { if (e.byPlayer) this.shotAt = performance.now(); });
    game.bus.on('mission', (e: { kind: string }) => { if (e.kind === 'pass') this.paidAt = performance.now(); });
    this.set(START_ON);
  }

  set(on: boolean) {
    this.on = on;
    document.body.classList.toggle('hb-calm', on);
    if (on) return;
    this.fast = this.moving = this.quiet = false;
    document.body.classList.remove('hb-moving', 'hb-said', 'hb-fresh'); this.said = this.fresh = false;
    for (const host of [this.tc, this.bc]) for (let i = 0; i < host.children.length; i++) host.children[i].classList.remove('hb-q');
    this.freeMiddle();
  }

  /** nothing but the payout card, until it is really gone (it runs on frame time: longer on a slow phone) */
  get paying(): boolean { return this.paidAt > 0 && (performance.now() - this.paidAt < 1500 || !!(this.game as any).missions?.hud?.bannerUp); }

  /** is the toast raised right now the player's own business (their mission, their run, the action they just took)?
   *  busy() alone is not enough on the first goal or in a mission: street events start themselves and are busy too. */
  mine(): boolean {
    const g = this.game as any, s = g.sysWatch?.now;
    if (s && s === g.missions) return true;
    let busy = false;
    try { busy = !!s && typeof s === 'object' && !!s.busy?.(); } catch { /* a feature's own error */ }
    if (performance.now() - (g.interact?.actAt ?? -1e9) < 2000) { if (busy) this.begun.add(s); return true; }
    if (!busy) { if (s && typeof s === 'object') this.begun.delete(s); return false; }
    return !this.strict || this.begun.has(s);
  }

  /** did the player begin the run of this feature? */
  began(s: object): boolean { return this.begun.has(s); }

  /** the player is in a talk with somebody */
  get talking(): boolean { return document.body.classList.contains('hb-talk'); }
  /** a toast raised right now by an activity with a place of its own that has nothing to say to this player: too far away, in a talk, in a job, or the first minutes */
  unheard(): boolean {
    const g = this.game as any, s = g.sysWatch?.now, a = g.hudArbiter;
    if (!s || typeof s !== 'object' || s === g.missions || !a?.hasPlace?.(s)) return false;
    this.mine(); // keeps `begun` up to date
    if (this.begun.has(s) || s === g.interact?.begunBy) return false; // the player's own run, and its last word after it
    return this.talking || !!g.missions?.run || !!g.firstSteps?.early || a.farFrom(s);
  }

  private stepRaw = ''; private stepText = ''; private stepAt = -1e9;
  /** seconds the current step of a job has been on screen (counters in it do not count as new); Infinity without a job */
  stepAge(): number {
    const ms = (this.game as any).missions;
    if (!ms?.run) { this.stepRaw = this.stepText = ''; return Infinity; }
    const raw: string = ms.lastObjText ?? '';
    if (raw !== this.stepRaw) {
      this.stepRaw = raw;
      const text = raw.split('  ·  ')[0].replace(/[\d/:.,()]+/g, '');
      if (text !== this.stepText) { this.stepText = text; this.stepAt = performance.now(); }
    }
    return raw ? (performance.now() - this.stepAt) / 1000 : Infinity;
  }

  /** is the system that runs right now a mission or a run the player began? (Interact, while `fresh`) */
  own(): boolean { const g = this.game as any, s = g.sysWatch?.now; return !!s && (s === g.missions || (typeof s === 'object' && this.begun.has(s))); }

  /** every frame; dt in real seconds */
  update(dt: number) {
    if (!this.on) return;
    const g = this.game as any, v = this.game.player.vehicle, kmh = v ? Math.abs(v.speedKmh) : 0;
    this.fast = kmh > (this.fast ? FAST_OFF : FAST_ON);
    this.t -= dt;
    if (this.t > 0) return;
    this.t = 0.2;
    const chased = (g.wanted?.level ?? 0) > 0;
    const fresh = this.newcomer();
    this.quiet = chased || !!g.missions?.run || fresh || this.talking || this.paying || !!g.firstSteps?.active || !this.game.started; // before the start too: that news would greet the player
    this.strict = fresh || !!g.missions?.run || !this.game.started;
    if (fresh !== this.fresh) { this.fresh = fresh; document.body.classList.toggle('hb-fresh', fresh); }
    const moving = this.fast || !!g.flying || chased || performance.now() - this.shotAt < 4000;
    if (moving !== this.moving) { this.moving = moving; document.body.classList.toggle('hb-moving', moving); this.midT = 0; if (!moving && !fresh) this.freeMiddle(); }
    if (document.body.classList.contains('mh-cap-on')) this.saidAt = performance.now();
    const said = performance.now() - this.saidAt < 15000; // the contact's words were just on screen: no text message with the same words
    if (said !== this.said) { this.said = said; document.body.classList.toggle('hb-said', said); }
    const card = moving && this.shown('mh-banner'); // a result card takes the top while moving
    this.pick(this.tc, TOP, card ? 200 : 0);
    this.pick(this.bc, BOTTOM, 0);
    if ((moving || fresh) && (this.midT -= 0.2) <= 0) { this.midT = 0.6; this.clearMiddle(); }
  }

  private shown(id: string): boolean { const e = document.getElementById(id); return !!e && e.classList.contains('show') && e.style.opacity !== '0'; }

  private weight(el: HTMLElement, table: Record<string, number>): number {
    const c = el.classList;
    if (c.contains('arb-off') || c.contains('hb-gone')) return -1;
    if (el === this.toast.el) return c.contains('on') ? (this.toast.pri === 2 ? 100 : 60) : -1;
    if ((el.id === 'hb-first' || el.id === 'hb-prompt') && !c.contains('on')) return -1;
    return table[el.id] ?? FEATURE_LINE;
  }

  /** one winner per column; the others wait off screen (their own show / hide styles stay readable for the adopt scan) */
  private pick(host: HTMLElement, table: Record<string, number>, floor: number) {
    const kids = host.children;
    let best: Element | null = null, top = floor;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i] as HTMLElement;
      if (FIXED.has(el.id)) continue;
      const w = this.weight(el, table);
      if (w > top) { top = w; best = el; }
    }
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i];
      if (FIXED.has(el.id)) continue;
      const off = el !== best;
      if (el.classList.contains('hb-q') !== off) el.classList.toggle('hb-q', off);
    }
  }

  /** feature panels standing in the middle of the picture are hidden until the player stops */
  private clearMiddle() {
    const W = innerWidth, H = innerHeight, l = W * 0.2, r = W * 0.8, t = H * 0.25, b = H * 0.75;
    const ui = document.getElementById('ui');
    for (const host of [ui, document.body]) {
      if (!host) continue;
      const kids = host.children;
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i] as HTMLElement;
        if (!(el instanceof HTMLElement) || !el.firstChild || (el.id && (OWN.test(el.id) || NEVER.has(el.id))) || el.classList.contains('hb-mid') || el.classList.contains('hb-lh')) continue;
        const s = el.style;
        if (s.display === 'none' || s.opacity === '0' || s.visibility === 'hidden') continue;
        const q = el.getBoundingClientRect(), area = q.width * q.height;
        if (area < W * H * 0.012 || area > W * H * 0.45) continue; // a crosshair or a damage number; a full-screen effect
        if (Math.min(q.right, r) - Math.max(q.left, l) < 12 || Math.min(q.bottom, b) - Math.max(q.top, t) < 12) continue;
        const cs = getComputedStyle(el);
        if ((cs.position !== 'fixed' && cs.position !== 'absolute') || cs.pointerEvents !== 'none' && el.querySelector('input,button,select,textarea')) continue; // a menu the player opened
        el.classList.add('hb-mid'); this.hidden.push(el);
        if (this.midLog.size < 40) this.midLog.add(el.id || (el.textContent ?? '').trim().slice(0, 40));
      }
    }
  }
  private freeMiddle() { for (const el of this.hidden) el.classList.remove('hb-mid'); this.hidden.length = 0; }

  debug() {
    const row = (h: HTMLElement) => Array.from(h.children).filter((e) => !FIXED.has(e.id) && !e.classList.contains('hb-q') && this.weight(e as HTMLElement, {}) >= 0).map((e) => (e.id ? '#' + e.id + ' ' : '') + (e.textContent ?? '').trim().slice(0, 60));
    return { on: this.on, fresh: this.fresh, fast: this.fast, moving: this.moving, quiet: this.quiet, top: row(this.tc), bottom: row(this.bc), middleHidden: [...this.midLog] };
  }
}
