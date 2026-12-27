// LayoutGuard: keeps feature panels off the screen's PROTECTED zones, in both UI modes.
//   stream (?auto): the LOCAL MODEL panel + ship card, the stream HUD's own panels, the showreel caption.
//   play:           minimap/status, cash/weapon column, the prompt button, speed widget, the touch buttons and pills.
// The local model adds new panels every few minutes; when one of them lands on a protected zone (e.g. the character
// creator over the LOCAL MODEL panel), the guard shifts it ONCE into the nearest free spot with the CSS `translate`
// property (it composes with the panel's own transform), and logs one line to game.errors so the builder learns.
//
// Cost / safety:
//   - a 2 Hz timer; candidates are only the DIRECT children of <body> and #ui (where feature panels are appended);
//     hidden ones are skipped on inline style alone; rects are read only for the visible rest (no per-frame work).
//   - never moves the HUDs' own elements (ids hb-* / rg-* / lm-*, regions, full-screen layers, modals > 45 % of the screen)
//   - acts only after the same overlap is seen on 2 checks in a row with a stable rect (things that fly around, like
//     world-space labels, are never moved), and moves each element at most once. Nothing overlapping = no writes at all.
import type { Game } from '../core/Game';
import { IS_STREAM } from './play/mode';

interface Zone { sel: string; name: string }
interface R { l: number; t: number; r: number; b: number }

const STREAM_ZONES: Zone[] = [
  { sel: '#rg-tl > *', name: 'the LOCAL MODEL panel' }, { sel: '#lm-stack', name: 'the LOCAL MODEL ship card' },
  { sel: '#rg-tc > *', name: 'the stream title strip' }, { sel: '#rg-tr > *', name: 'the stream cash/clock panel' },
  { sel: '#rg-rm > *', name: 'the stream ticker' },
];
const PLAY_ZONES: Zone[] = [
  { sel: '#hb-tl', name: 'the minimap/status block' }, { sel: '#hb-tr', name: 'the cash/weapon column' },
  { sel: '#hb-prompt', name: 'the prompt button' }, { sel: '#hb-speed', name: 'the speed widget' },
  { sel: '#hb-touch-btns', name: 'the touch buttons' }, { sel: '#hb-touch-top', name: 'the touch pill row' },
];
const OWN = /^(hb-|rg-|lm-)/;
const NEVER = new Set(['ui', 'game', 'devfeed', 'fps', 'phone', 'phone-buzz', 'chips']);
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'CANVAS', 'NOSCRIPT', 'TEMPLATE', 'META']);
const MIN_OVERLAP = 6; // px in both directions
const M = 10; // gap kept from a zone after a move

export class LayoutGuard {
  private zones = IS_STREAM ? STREAM_ZONES : PLAY_ZONES;
  private zr: R[] = []; private zn: string[] = []; private zid: string[] = [];
  private seen = new WeakMap<HTMLElement, string>(); // last overlap signature (for the 2-check rule)
  private done = new WeakSet<HTMLElement>();
  private ui: HTMLElement | null = null;
  private sticky = new Map<string, R>(); private vw = 0; private vh = 0;
  readonly log: string[] = [];
  private checks = 0; private looked = 0;

  constructor(private game: Game) {
    (game as any).layoutGuard = this;
    window.setInterval(() => { try { this.check(); } catch { /* never break the game */ } }, 500);
  }

  /** Each zone = the union of everywhere its panels have been shown so far (panels grow/collapse, e.g. the LOCAL MODEL
   *  feed): a spot that is free for a moment is not "free". Reset on resize. */
  private zonesNow() {
    this.zr.length = 0; this.zn.length = 0; this.zid.length = 0;
    if (innerWidth !== this.vw || innerHeight !== this.vh) { this.vw = innerWidth; this.vh = innerHeight; this.sticky.clear(); }
    for (const z of this.zones) {
      const els = document.querySelectorAll<HTMLElement>(z.sel);
      for (let i = 0; i < els.length; i++) this.grow(els[i], z.name);
    }
    if (IS_STREAM) { const cap = (this.game as any).showreel?.caption as HTMLElement | undefined; if (cap) this.grow(cap, 'the showreel caption'); }
    for (const [name, r] of this.sticky) {
      this.zr.push(r); this.zn.push(name);
      this.zid.push(`${Math.round(r.l)},${Math.round(r.t)} ${Math.round(r.r - r.l)}x${Math.round(r.b - r.t)}`);
    }
  }

  private grow(el: HTMLElement, name: string) {
    if (el.style.display === 'none' || el.style.opacity === '0' || !el.firstChild) return; // empty = nothing to protect
    const b = el.getBoundingClientRect();
    if (b.width < 4 || b.height < 4) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return;
    const r = this.sticky.get(name);
    if (!r) this.sticky.set(name, { l: b.left, t: b.top, r: b.right, b: b.bottom });
    else { r.l = Math.min(r.l, b.left); r.t = Math.min(r.t, b.top); r.r = Math.max(r.r, b.right); r.b = Math.max(r.b, b.bottom); }
  }

  check() {
    if (document.hidden) return;
    this.checks++;
    this.ui ??= document.getElementById('ui');
    let zonesRead = false;
    const lists = this.ui ? [document.body.children, this.ui.children] : [document.body.children];
    const W = innerWidth, H = innerHeight;
    const cap = (this.game as any).showreel?.caption as HTMLElement | undefined;
    for (const kids of lists) {
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i] as HTMLElement;
        if (el === cap || this.done.has(el) || SKIP_TAGS.has(el.tagName) || (el.id && (OWN.test(el.id) || NEVER.has(el.id)))) continue;
        const s = el.style;
        if (s.display === 'none' || s.opacity === '0' || s.visibility === 'hidden') continue;
        if (el.classList.contains('rg') || el.classList.contains('hb-lh')) continue;
        const b = el.getBoundingClientRect();
        if (b.width < 8 || b.height < 8 || b.width * b.height > W * H * 0.45) continue;
        this.looked++;
        // A plain bar that lets touches through (pointer-events: none, e.g. the mission-intro letterbox
        // bars) cannot block a button, however much of it overlaps a zone: skip it in every mode.
        // Any other element - pointer-events auto, not full width, or carrying text - is checked below.
        if (getComputedStyle(el).pointerEvents === 'none' && b.width >= W * 0.95 && !el.textContent?.trim()) continue;
        if (!zonesRead) { this.zonesNow(); zonesRead = true; if (!this.zr.length) return; }
        const hit = this.overlap(b);
        if (hit < 0) { if (this.seen.has(el)) this.seen.delete(el); continue; }
        const cs = getComputedStyle(el);
        if ((cs.position !== 'fixed' && cs.position !== 'absolute') || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
        const sig = `${hit}|${Math.round(b.left / 3)}|${Math.round(b.top / 3)}|${Math.round(b.width / 3)}|${Math.round(b.height / 3)}`;
        if (this.seen.get(el) !== sig) { this.seen.set(el, sig); continue; } // must be stable for 2 checks
        this.done.add(el);
        this.relocate(el, b, hit, W, H);
      }
    }
  }

  /** index of the zone this rect overlaps by more than MIN_OVERLAP px, else -1 */
  private overlap(b: { left: number; top: number; right: number; bottom: number }, skipContainers = true): number {
    for (let k = 0; k < this.zr.length; k++) {
      const z = this.zr[k];
      const ox = Math.min(b.right, z.r) - Math.max(b.left, z.l), oy = Math.min(b.bottom, z.b) - Math.max(b.top, z.t);
      if (ox > MIN_OVERLAP && oy > MIN_OVERLAP) {
        // a zone fully inside this element = it is a container of the zone (not a feature panel on top of it)
        if (skipContainers && b.left <= z.l && b.top <= z.t && b.right >= z.r && b.bottom >= z.b) continue;
        return k;
      }
    }
    return -1;
  }

  private relocate(el: HTMLElement, b: DOMRect, hit: number, W: number, H: number) {
    const z = this.zr[hit];
    const who = el.id ? `#${el.id}` : `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}>`;
    // candidate shifts: line the panel up just past any zone edge (or the screen edge), alone or combined; cheapest free one wins
    const dxs = [0, 4 - b.left, W - 4 - b.right], dys = [0, 4 - b.top, H - 4 - b.bottom];
    for (const q of this.zr) { dxs.push(q.r + M - b.left, q.l - M - b.right); dys.push(q.b + M - b.top, q.t - M - b.bottom); }
    let best: number[] | null = null, bestCost = Infinity;
    for (const dx of dxs) for (const dy of dys) {
      if (dx === 0 && dy === 0) continue;
      const cost = Math.abs(dx) + Math.abs(dy);
      if (cost >= bestCost) continue;
      const r = { left: b.left + dx, top: b.top + dy, right: b.right + dx, bottom: b.bottom + dy };
      if (r.left < 4 || r.top < 4 || r.right > W - 4 || r.bottom > H - 4) continue;
      if (this.overlap(r, false) >= 0) continue;
      bestCost = cost; best = [dx, dy];
    }
    let msg: string;
    if (best && !el.style.translate) {
      el.style.translate = `${Math.round(best[0])}px ${Math.round(best[1])}px`;
      msg = `UI overlap: ${who} covered ${this.zn[hit]} - moved it ${Math.round(best[0])},${Math.round(best[1])} px. Place panels with game.hud.region('tc'|'tr'|'bc') or in free space.`;
    } else {
      msg = `UI overlap: ${who} covers ${this.zn[hit]} (${this.zid[hit]}) and there is no free spot to move it to - place it with game.hud.region('tc'|'tr'|'bc').`;
    }
    this.log.push(msg);
    console.warn('[layout-guard] ' + msg);
    this.game.errors.push(msg);
  }

  debug() { return { mode: IS_STREAM ? 'stream' : 'play', checks: this.checks, looked: this.looked, zones: this.zid.slice(), moved: this.log.slice() }; }
}
