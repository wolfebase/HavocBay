// Folds the builder's two ad-hoc on-screen templates into the play HUD, so hundreds of systems need no edits:
//   * the bottom-centre HINT line   (cssText "position:fixed;left:50%;bottom:96px;…", ~370 systems), e.g. "E - Throw bread"
//     -> hidden; its text becomes the play HUD's one contextual prompt (a tappable button on touch, "press E" never shown)
//   * the bottom-centre STATUS box  (cssText "position:fixed;left:50%;bottom:132px;…", ~210 systems), e.g. "TREASURE HUNT 0/5"
//     -> moved into the bottom-centre slot and restyled (play.css .hb-lp), hidden while its opacity is 0
//   * a plain text line in the bottom-centre slot (region('bc'), font-size 19px, ~44 systems, most rooms): while it reads "E - ..." it is a hint
//     like the first kind; any other text of it stays where it is
// Cost: a 0.5 Hz scan of #ui's direct children for new elements, and a 10 Hz read of the cached hints' inline opacity.

import { IS_TOUCH } from '../../core/Tier';

export interface HintPrompt { key: string; label: string; hold: number }

// "E - Throw bread", "E (hold 4s) — Dig", "Press F to steal it", "Hold E — Search", "[G] Grab"
const HINT_RE = /^\s*(?:[Pp]ress\s+|[Tt]ap\s+|([Hh]old)\s+)?\[?([A-Z])\]?(?:\s*\((?:hold\s*)?([\d.]+)\s*s?\))?\s*(?:[—–-]|to\b|:|(?<=\]))\s*(.+)$/;

// The same with other words, or in the middle of the line: "HOLD E - CLEARING DRAIN 0.4 / 3.0 s", "FLOOR 2 / 6 - HOLD E 0.8 s", and what keyHint()
// (ui/KeyHint.ts) and touchText() write on a phone: "tap the prompt - Feed the seal", "hold the button to listen". Without this the line had no key: a dead button.
const WORDS_RE = /\b(press|tap|hold)\s+(?:\[?E\]?|the (?:prompt|button))(?![A-Za-z'])\s*(?:\((?:hold\s*)?[\d.]+\s*s?\))?\s*(?:[—–:-]\s*|to\s+)?/i;
const TIMES_RE = /\s*\(?\b[\d.]+\s*(?:\/\s*[\d.]+\s*)?(?:s|seconds)\b\)?|\s*[\d.]+\s*\/\s*[\d.]+$|\s*\d+%/gi;

/** what a hint line asks for: the key, the words for the button, seconds to hold (1 when it does not say); null = the line asks for no key */
export function readHint(text: string): HintPrompt | null {
  const m = HINT_RE.exec(text);
  if (m) return { key: 'Key' + m[2], label: m[4].trim(), hold: m[3] ? parseFloat(m[3]) || 1 : m[1] ? 1 : 0 };
  const w = WORDS_RE.exec(text);
  if (!w) return null;
  const tidy = (t: string) => t.replace(TIMES_RE, '').replace(/^[\s.,:·—–-]+|[\s.,:·—–-]+$/g, '');
  const label = tidy(text.slice(w.index + w[0].length).split(/ [·—–] /)[0]) || tidy(text.slice(0, w.index)) || 'Here';
  return { key: 'KeyE', label, hold: /hold/i.test(w[1]) ? 1 : 0 };
}

export class LegacyHints {
  private hints: HTMLElement[] = [];
  private lines: HTMLElement[] = [];
  private seen = new WeakSet<Element>();
  private scanT = 0;
  private readT = 0;
  private lastText = '';
  /** the current hint as a prompt (label '' when none); the same object every frame */
  readonly cur: HintPrompt = { key: '', label: '', hold: 0 };

  constructor(private ui: HTMLElement, private panelSlot: HTMLElement) {}

  update(dt: number) {
    this.scanT -= dt;
    if (this.scanT <= 0) { this.scanT = 2; this.scan(); }
    this.readT -= dt;
    if (this.readT > 0) return;
    this.readT = 0.1;
    let text = '';
    for (let i = 0; i < this.hints.length; i++) {
      const s = this.hints[i].style;
      if (s.opacity === '0' || s.display === 'none') continue;
      const t = this.hints[i].textContent;
      if (t) { text = t; break; }
    }
    for (let i = 0; i < this.lines.length; i++) {
      const el = this.lines[i], s = el.style, t = s.opacity === '0' || s.display === 'none' ? '' : el.textContent ?? '';
      const ask = !!t && HINT_RE.test(t);
      if (ask !== el.classList.contains('hb-lh')) el.classList.toggle('hb-lh', ask);
      if (ask && !text) text = t;
    }
    if (!text && IS_TOUCH) { // a status line of a running game that names the key ("... - hold E to listen"): it stays where it is, and the button says it too
      const row = this.panelSlot.children;
      for (let i = 0; i < row.length && !text; i++) {
        const el = row[i] as HTMLElement, s = el.style;
        if (el.id.startsWith('hb-') || el.classList.contains('arb-off') || s.opacity === '0' || s.display === 'none') continue;
        const t = el.textContent; if (t && t.length < 240 && WORDS_RE.test(t)) text = t;
      }
    }
    if (text === this.lastText) return;
    this.lastText = text;
    const c = this.cur;
    if (!text) { c.key = ''; c.label = ''; c.hold = 0; return; }
    const h = readHint(text);
    if (h) { c.key = h.key; c.label = h.label; c.hold = h.hold; }
    else { c.key = ''; c.label = text.trim(); c.hold = 0; }
  }

  private scan() {
    // hints of unloaded features: each kept its whole feature in memory (geometry, people, sounds), and its last text could stay as the prompt
    for (let i = this.hints.length - 1; i >= 0; i--) if (!this.hints[i].isConnected) { this.seen.delete(this.hints[i]); this.hints.splice(i, 1); }
    for (let i = this.lines.length - 1; i >= 0; i--) if (!this.lines[i].isConnected) { this.seen.delete(this.lines[i]); this.lines.splice(i, 1); }
    const row = this.panelSlot.children;
    for (let i = 0; i < row.length; i++) {
      const el = row[i] as HTMLElement;
      if (this.seen.has(el)) continue;
      this.seen.add(el);
      if (!el.id.startsWith('hb-') && !el.childElementCount && el.style?.pointerEvents === 'none' && /^1[89]px$/.test(el.style.fontSize)) this.lines.push(el);
    }
    const kids = this.ui.children;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i] as HTMLElement;
      if (this.seen.has(el)) continue;
      this.seen.add(el);
      if (el.id && el.id.startsWith('hb-')) continue;
      const css = el.getAttribute('style');
      if (!css || !/left:\s*50%/.test(css)) continue;
      if (/bottom:\s*(?:96|118)px/.test(css)) { el.classList.add('hb-lh'); this.hints.push(el); }
      else if (/bottom:\s*132px/.test(css)) { el.classList.add('hb-lp', 'hb-adopted'); this.panelSlot.appendChild(el); }
    }
  }

  get count() { return this.hints.length; }
}
