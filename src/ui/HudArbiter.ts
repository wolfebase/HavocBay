// HudArbiter: decides which feature lines may be on screen in the shared HUD regions, in both UI modes.
// ~700 features append a status line to game.hud.region('bc') and leave it there. Without an arbiter that is a column of
// adverts over the player. Features need no code for this: they keep writing text / toggling display as before, and four
// times a second the arbiter picks the few lines that matter now and gives every other one the class `arb-off`.
//   never shown (without ?debug): engine internals (DIET, FRAME BUDGET, BLIPS n, ... SLEEPING, or owned by a *Diet/*Sleep system)
//   shown first: a running activity (busy(), or a number in the text that is counting), then news (the text just changed),
//   then an invitation the player is standing next to (`static anchor`, or the census anchor). Everything else is hidden:
//   far features, "closed / opens 18:00 / next in 40s" lines, and lines that have said the same thing for FRESH ms.
// Strays: a panel put on #ui or <body> at the usual hint spots (left:50% bottom:60-170px ...) is moved into the region, so
// it stacks and is capped with the rest and cannot overprint anything.
// Stream page: ONE line at a time, large (class `arb-line`), for a few seconds each: the feature being filmed or tested, then a
//   running activity, then the nearest, then the newest (streamLine). Next to the minimap one challenge line (streamChip).
// A feature with an anchor has no line AWAY m outside its area, unless it is busy() in a run the player began (deliveries, races).
// Cost: inline styles + textContent only at 4 Hz; layout is read for the shown lines only. No writes when nothing changes.
import type { Game } from '../core/Game';
import { CENSUS } from '../core/featureCensus';
import { touchText } from './play/touchText';
import { DEBUG_UI, IS_STREAM } from './play/mode';

const INTERNAL_TEXT = /\bDIET\b|\bFRAME BUDGET\b|^BLIPS \d|\bPEDS PAUSED\b|\bPILE-UP SLEEPING\b|\bSTUNT SCAN\b|\b(CULL(ED|ING)?|DRAW ?CALLS?|HITCH|GOVERNOR|FROZEN MESH\w*)\b|\bNEARBY · \d+ GROUPS/i;
const INTERNAL_OWNER = /(Diet|Sleep|Governor|Budget|Culling|Cull|Freeze|FreezePass|Profiler|Audit)\d*$/;
/** toasts the *Diet / *Sleep systems raise by themselves when they pause or resume something far away */
const INTERNAL_TOAST = /^(WATER (SLEEPS|SHIMMERS|RESTS)|RAIN RESTORED|FAR FLASH HELD|FLASH RESUMED|PUDDLE (STILL|RIPPLING)|FOUNTAIN SPARKED|QUALITY Q\d)|\bvisual only\b|\b(far|distant) \w+ (rests?|paused|resumed|thinned)\b/i;
/** true for engine / performance chatter that only `?debug` may show (lines and toasts) */
export const isInternal = (text: string) => !DEBUG_UI && (INTERNAL_TEXT.test(text) || INTERNAL_TOAST.test(text));

const IDLE = /\b(closed|opens|cooldown|cooling|restock\w*|resets?|returns|come back|next [^.]{0,24} in \d|ready)\b|\d{1,2}:\d\d ?(-|–|to) ?\d{1,2}:\d\d/i;
const HOURS = /(\d{1,2}):(\d\d) ?(?:-|–|to) ?(\d{1,2}):(\d\d)/;
const PROMPT = /^\s*(\[?E\]?|hold e|press (?:[a-z0-9]|space|shift|enter|tab|f\d+))\b/i; // a key, not "PRESS FORGERY RING"
const FRESH = 6000, LIVE = 2500, MIN_SHOW = 2500, NEAR_PAD = 30, MAX_NEAR_R = 160;
/** stream line: at least HOLD, at most TURN ms on screen, then REST ms off */
const ACT = 5000; // ms after a prompt or the phone in which a run that begins is the player's
const HEAR = 25, BEGIN = 60; // m (players): a feature speaks up only this near; a run that began within BEGIN m, or by an action, is the player's
const AWAY = 150; // m past a feature's own radius: there only a run the player took along keeps its line
const HOLD = 5000, TURN = 9000, REST = 40000;
const OWN = /^(hb-|rg-|lm-)/;
const NEVER = new Set(['ui', 'game', 'devfeed', 'fps', 'phone', 'phone-buzz', 'chips', 'title']);

interface Rec { el: HTMLElement; name: string; sys: any; text: string; shape: string; freshAt: number; liveAt: number; shownAt: number; on: boolean; score: number; phantom: string; restTill: number; dist: number; /** the player's own run (not a test's, not one that began by itself far away) */ mine: boolean; was: boolean; /** begun by the player's own action just before */ byAct: boolean }
type Slot = { host: HTMLElement; cap: number };

export class HudArbiter {
  private recs = new WeakMap<Element, Rec>();
  private known = new WeakSet<Element>();
  private pick: Rec[] = [];
  private ui: HTMLElement | null = null;
  private based = false;
  /** a new player's first steps are on screen: only prompts and what the player is doing, no invitations */
  quiet = false;
  /** where a feature stands, for the toasts (Calm.unheard) */
  private spots = new WeakMap<object, { x: number; z: number; own: number }>();
  private phoneAt = -1e9; // last time the phone was open
  private counts = { looked: 0, shown: 0, strays: 0 };

  /** `exempt(el)`: the HUD's own elements (prompt, toast, mission panels) which are never arbitrated. */
  constructor(private game: Game, private slots: Slot[], private bc: HTMLElement, private tc: HTMLElement, private exempt: (el: HTMLElement) => boolean) {
    (game as any).hudArbiter = this;
  }

  /** Called right after a system is constructed: the HUD elements it just appended belong to it (gives distance + busy()). */
  claim(name: string, sys: unknown) {
    if (!IS_STREAM && sys && typeof sys === 'object') {
      const a = (sys as any).constructor?.anchor, c = CENSUS.features[name];
      if (a && typeof a.x === 'number') this.spots.set(sys, { x: a.x, z: a.z, own: -1e9 }); else if (c?.c === 'anchored' && c.a) this.spots.set(sys, { x: c.a[0], z: c.a[1], own: -1e9 });
    }
    this.ui ??= document.getElementById('ui');
    if (!this.based) { this.based = true; name = ''; sys = null; } // first call: everything older has no known owner
    for (const s of this.slots) this.claimTail(s.host, name, sys);
    if (this.ui) this.claimTail(this.ui, name, sys);
    this.claimTail(document.body, name, sys);
  }
  private claimTail(host: Element, name: string, sys: unknown) {
    for (let e = host.lastElementChild; e && !this.known.has(e); e = e.previousElementSibling) {
      this.known.add(e);
      const r = this.rec(e as HTMLElement); r.name = name; r.sys = sys;
      if (host !== this.ui && host !== document.body && !this.exempt(e as HTMLElement)) e.classList.add('arb-off');
    }
  }
  private rec(el: HTMLElement): Rec {
    let r = this.recs.get(el);
    if (!r) { r = { el, name: '', sys: null, text: '', shape: '', freshAt: -1e9, liveAt: -1e9, shownAt: -1e9, on: false, score: -1, phantom: '', restTill: 0, dist: 1e9, mine: false, was: false, byAct: false }; this.recs.set(el, r); }
    return r;
  }

  /** 4 Hz, from the HUD's own slow tick */
  scan(now: number) {
    this.ui ??= document.getElementById('ui');
    this.adoptStrays();
    if (this.ui?.dataset.mode === 'phone') this.phoneAt = now;
    const cap = (this.game as any).showreel?.caption as HTMLElement | undefined;
    const caption = IS_STREAM && !!cap && cap.style.opacity !== '0' && cap.style.opacity !== '';
    this.counts.looked = this.counts.shown = 0;
    if (IS_STREAM && !DEBUG_UI) this.streamChip(now);
    for (const s of this.slots) if (IS_STREAM && !DEBUG_UI && s.host === this.bc) this.streamLine(now, caption); else this.arbitrate(s, now, DEBUG_UI ? 12 : caption && s.host === this.bc ? Math.min(1, s.cap) : s.cap);
  }

  private arbitrate(s: Slot, now: number, cap: number) {
    const kids = s.host.children, list = this.pick; list.length = 0;
    let own = 0; // height the HUD's own rows (mission caption, prompt, controls) already take in this column
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i] as HTMLElement;
      this.known.add(el);
      if (this.exempt(el)) { if (el.classList.contains('arb-off')) el.classList.remove('arb-off'); if (s.host === this.bc) { const oh = el.offsetHeight; if (oh > 0 && getComputedStyle(el).position !== 'absolute') own += oh + 6; } continue; }
      const r = this.rec(el);
      r.score = this.score(r, now);
      if (r.score >= 0) list.push(r); else this.show(r, false, now);
    }
    this.counts.looked += kids.length;
    if (list.length > 1) list.sort((a, b) => b.score - a.score);
    // stream: the USE prompt floats at bottom:22%, so the whole column must end below it. Players: the prompt is part of the column.
    let used = 0, h = own; const maxH = innerHeight * (IS_STREAM ? 0.2 : 0.36);
    for (const r of list) {
      if (used >= cap || h > maxH) { this.show(r, false, now); continue; }
      const was = r.on;
      this.show(r, true, now);
      const eh = r.el.offsetHeight;
      // visible by inline style but not in fact (faded by a stylesheet class, empty box): give its place away until it changes
      if (eh < 4 || (was && now - r.shownAt > 900 && parseFloat(getComputedStyle(r.el).opacity) < 0.05)) { r.phantom = r.text; this.show(r, false, now); continue; }
      if ((used || own) && h + eh > maxH) { this.show(r, false, now); continue; }
      used++; h += eh + 6;
    }
    this.counts.shown += used;
  }

  private line: Rec | null = null;
  /** stream, bottom centre: the single most relevant line, readable, HOLD..TURN ms, then it rests so that others get a turn */
  private streamLine(now: number, caption: boolean) {
    const sr = (this.game as any).showreel, cur = sr?.running ? sr.cur?.sys : undefined, star = cur ? (this.game as any)[cur] : null;
    let own = false, best: Rec | null = null, top = -1;
    const kids = this.bc.children;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i] as HTMLElement;
      this.known.add(el);
      if (this.exempt(el)) { if (el.classList.contains('arb-off')) el.classList.remove('arb-off'); if (el.id !== 'controls' && el.offsetHeight > 4 && el.textContent && getComputedStyle(el).opacity !== '0') own = true; continue; }
      const r = this.rec(el);
      let s = this.score(r, now);
      if (s < 0 && r === this.line && now - r.shownAt < HOLD && r.text.trim() && r.phantom !== r.text && el.style.display !== 'none') s = 0; // driving past it: still readable
      if (s >= 0) {
        const filmed = !!star && r.sys === star;
        if (filmed) s = 200;
        else if (caption || now < r.restTill) s = -1; // the caption is the line then
        else { s += 10 * Math.max(0, 1 - r.dist / 200); if (r === this.line) s = now - r.shownAt < HOLD ? 150 : now - r.shownAt < TURN ? s : -1; }
        if (s < 0 && r === this.line) r.restTill = now + REST;
      }
      r.score = s;
      if (s > top) { top = s; best = r; }
    }
    if (own) best = null; // a prompt or mission objective is up: that is the line
    if (best !== this.line) { if (this.line) this.line.restTill = Math.max(this.line.restTill, now + REST); this.line = best; }
    for (let i = 0; i < kids.length; i++) { const r = this.recs.get(kids[i]); if (r && r !== best && !this.exempt(r.el)) this.show(r, false, now); }
    if (best) {
      this.show(best, true, now);
      const cl = best.el.classList, plain = !best.el.childElementCount;
      if (!cl.contains('arb-line')) cl.add('arb-line');
      if (cl.contains('arb-text') !== plain) cl.toggle('arb-text', plain);
      if (now - best.shownAt > 900 && (best.el.offsetHeight < 4 || parseFloat(getComputedStyle(best.el).opacity) < 0.05)) { best.phantom = best.text; this.show(best, false, now); this.line = null; }
    }
    this.counts.looked += kids.length; if (best) this.counts.shown++;
  }

  private chip: HTMLElement | null = null; private chipAt = -1e9;
  /** stream, beside the minimap: the unfinished challenge closest to done (style.css hides the other chips there) */
  private streamChip(now: number) {
    if (this.chip && now - this.chipAt < 20000 && !this.chip.classList.contains('done')) return;
    this.chipAt = now;
    let best: HTMLElement | null = null, most = 0;
    for (const e of Array.from(document.querySelectorAll<HTMLElement>('#chips > .daily-row:not(.done), #chips > .weekly-row:not(.done)'))) {
      const p = parseFloat(e.querySelector<HTMLElement>('.daily-bar > i')?.style.width ?? '') || 0;
      if (p > most) { most = p; best = e; }
    }
    if (best !== this.chip) { this.chip?.classList.remove('chip-one'); best?.classList.add('chip-one'); this.chip = best; }
  }

  private show(r: Rec, on: boolean, now: number) {
    if (on && !r.on) r.shownAt = now;
    r.on = on;
    if (on && !r.el.childElementCount) { const t = touchText(r.text); if (t !== r.text) { r.el.textContent = t; r.text = t; r.shape = t.replace(/\d+/g, '#'); } }
    if (r.el.classList.contains('arb-off') === on) r.el.classList.toggle('arb-off', !on);
  }

  private score(r: Rec, now: number): number {
    if (r.was) { try { if (!r.sys?.busy?.()) r.was = r.mine = false; } catch { r.was = r.mine = false; } } // also while its line is hidden
    const st = r.el.style;
    if (st.display === 'none' || st.opacity === '0' || st.visibility === 'hidden') return -1;
    const text = r.el.textContent ?? '';
    if (text !== r.text) {
      const shape = text.replace(/\d+/g, '#');
      if (shape !== r.shape) { r.shape = shape; r.freshAt = now; } else r.liveAt = now;
      r.text = text; r.phantom = '';
    }
    if (!text.trim() || (r.phantom && r.phantom === text)) return -1;
    if (DEBUG_UI) return 1;
    if (INTERNAL_TEXT.test(text) || (r.name && INTERNAL_OWNER.test(r.name))) return -1;
    const g = this.game as any;
    if (PROMPT.test(text)) return IS_STREAM && g.autopilot?.active ? -1 : 90; // nobody can press E while the stream drives itself
    let near = false, far = false, away = false; r.dist = 1e9;
    const sa = r.sys?.constructor?.anchor, ca = r.name ? CENSUS.features[r.name] : undefined;
    const a = sa && typeof sa.x === 'number' ? sa : null, c = ca && ca.c === 'anchored' ? ca.a : null;
    if (a || c) {
      const p = this.game.player.position, rad = a ? a.r ?? 60 : c![2];
      const d = Math.hypot(p.x - (a ? a.x : c![0]), p.z - (a ? a.z : c![1]));
      r.dist = d; away = d > rad + AWAY;
      near = d < Math.min(rad, MAX_NEAR_R) + NEAR_PAD && p.y < this.game.city.heightAt(p.x, p.z) + 80; far = !near; // flying over it is not being there
    }
    let busy = false;
    try { busy = !!r.sys?.busy?.(); } catch { /* a feature's bug is not ours */ }
    if (busy !== r.was) { r.was = busy; r.byAct = busy && now - Math.max(this.phoneAt, g.interact?.actAt ?? 0) < ACT; r.mine = busy && (r.byAct || (IS_STREAM || !(a || c) ? !away : r.dist <= BEGIN)); } // begun here, by a prompt, or from its phone app
    if (away && !(busy && r.mine && !g.testRuns?.has(r.sys))) return -1;
    if (r.mine && !IS_STREAM) { const o = this.spots.get(r.sys); if (o) o.own = now; }
    if (!IS_STREAM && (a || c) && r.dist > HEAR && !(busy && r.mine)) return -1;
    const live = now - r.liveAt < LIVE, fresh = now - r.freshAt < FRESH;
    let s = -1;
    if (IDLE.test(text) && !busy) s = near && !/\bclosed|opens\b/i.test(text) && this.openNow(text) ? 5 : -1;
    else if (busy && (live || fresh || near)) s = 80 + (near ? 10 : 0);
    else if (live && !far) s = 60 + (near ? 10 : 0);
    else if (busy) s = 40;
    else if (near) s = 25 + (fresh ? 10 : 0);
    else if (fresh && !far) s = 20;
    if (this.quiet && !(busy && r.byAct)) return -1;
    if (s >= 0 && r.on) s += now - r.shownAt < MIN_SHOW ? 50 : 8; // no flicker between equals
    return s;
  }

  /** an activity with a place of its own that the player is not standing at (more than HEAR m away) and that is not a run begun there by the player just now */
  farFrom(sys: object): boolean {
    const s = this.spots.get(sys), p = this.game.player.position;
    return !!s && performance.now() - s.own > 8000 && Math.hypot(p.x - s.x, p.z - s.z) > HEAR;
  }
  hasPlace(sys: object): boolean { return this.spots.has(sys); }

  /** a line that names its hours ("18:00-23:00") is only an invitation inside them */
  private openNow(text: string): boolean {
    const m = HOURS.exec(text); if (!m) return true;
    const a = +m[1] + +m[2] / 60, b = +m[3] + +m[4] / 60, h = this.game.gfx.timeOfDay;
    return a <= b ? h >= a && h < b : h >= a || h < b;
  }

  /** feature panels pinned to the usual hint spots on #ui / <body> -> into the region's column */
  private adoptStrays() {
    for (const host of [this.ui, document.body]) {
      if (!host) continue;
      const kids = host.children;
      for (let i = kids.length - 1; i >= 0; i--) {
        const el = kids[i] as HTMLElement;
        const r = this.recs.get(el);
        if (r && r.shape === '\u0001') continue; // looked at before: not a stray
        if (!r && this.known.has(el)) continue;
        this.known.add(el);
        const to = this.strayTarget(el);
        if (!to) { this.rec(el).shape = '\u0001'; continue; }
        this.rec(el);
        el.classList.add('arb-in', 'arb-off');
        to.appendChild(el);
        this.counts.strays++;
      }
    }
  }
  private strayTarget(el: HTMLElement): HTMLElement | null {
    if (!(el instanceof HTMLElement) || (el.id && (OWN.test(el.id) || NEVER.has(el.id))) || el.classList.contains('hb-lh') || this.exempt(el)) return null;
    const s = el.style;
    if ((s.position !== 'fixed' && s.position !== 'absolute') || el.querySelector('input,button,canvas,select,textarea')) return null;
    const px = (v: string) => (v.endsWith('px') || v === '0' ? parseFloat(v) : NaN);
    const b = px(s.bottom), t = px(s.top), l = px(s.left), mid = s.left === '50%';
    if (!IS_STREAM && mid && (b === 96 || b === 132)) return null; // players: LegacyHints folds these into the prompt button
    if (b >= 60 && b <= 170 && (mid || l <= 60)) return this.bc;
    if (mid && t >= 50 && t <= 130) return this.tc;
    return null;
  }

  debug() {
    const on: string[] = [];
    for (const s of this.slots) for (const e of Array.from(s.host.children)) { const r = this.recs.get(e); if (r?.on) on.push(`${r.name || '?'} [${Math.round(r.score)}] ${r.text.slice(0, 80)}`); }
    return { ...this.counts, on };
  }
}
