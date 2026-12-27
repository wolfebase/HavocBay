// Play-mode pause / settings sheet: big touch targets, two columns on a landscape phone, no scrolling at 932x430.
// Opened by Escape (desktop), the touch PAUSE button (it sends Escape) or PauseMenu.open() delegating to
// game.hud.openSheet() in play mode. Offline it freezes the game like the old pause menu; online the city keeps going.
import type { Game } from '../../core/Game';
import { IS_MOBILE, IS_TOUCH } from '../../core/Tier';
import { PAD, padSymbol as S } from '../../core/PadMap';

const QUALITY_KEY = 'havocbay-pause-quality'; // shared with the desktop PauseMenu
const MOBILE_GFX_KEY = 'hb.gfx.mobile';
type MobilePreset = 'auto' | 'smooth' | 'sharp';

const TOUCH_HELP: [string, string][] = [
  ['Left thumb', 'Move (push far to run)'], ['Right thumb', 'Drag to look'], ['FIRE / AIM', 'Shoot, aim toggle'],
  ['CAR', 'Get in or out'], ['Prompt button', 'Use what is near you · the round one: next'], ['GAS / BRAKE / DRIFT', 'Drive'],
  ['MAP · PHONE · CHAT', 'Top-right buttons'],
];
const KEY_HELP: [string, string][] = [
  ['W A S D', 'Move / drive'], ['Mouse', 'Look · RMB aim · LMB fire'], ['F', 'Enter / exit vehicle'], ['E · .', 'Use / next thing here'],
  ['Space', 'Jump / handbrake'], ['Shift', 'Sprint / nitro'], ['1-6 · Q', 'Weapons · wheel'], ['R · G', 'Reload · grenade'],
  ['Tab', 'Map'], ['Z', 'Phone'], ['Enter', 'Chat (online)'], ['Esc', 'This menu'],
];

const padHelp = (): [string, string][] => [
  ['Left stick', 'Walk (full push: run) · steer'], ['Right stick', 'Look'], [PAD.sony ? 'R2 / L2' : 'RT / LT', 'Gas / brake · fire / aim'],
  [S('Space'), 'Jump / handbrake'], [S('KeyE'), 'Use what is near you'], [S('KeyF'), 'Get in or out'], [S('KeyC'), 'Crouch / horn'],
  [PAD.sony ? 'L1 / R1' : 'LB / RB', 'Grenade / reload · car: shoot / nitro'], ['D-pad', 'Right: next thing here · up: phone · left: weapon, flip car · down: retry, hold to quit a job'],
  [S('Tab'), 'Map (' + S('Space') + ' picks a place, again: go there)'],
];
const helpHtml = (h: [string, string][]) => h.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export class PlaySheet {
  readonly el: HTMLDivElement;
  private open_ = false;
  private prevScale = 1;
  private froze = false;
  private helpPad = false;
  private soundBtn!: HTMLButtonElement;
  private vol!: HTMLInputElement;
  private volLbl!: HTMLElement;
  private sub!: HTMLElement;

  constructor(private game: Game) {
    this.el = document.createElement('div');
    this.el.id = 'hb-sheet';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Paused');
    const gfx = IS_MOBILE
      ? [['auto', 'Auto'], ['smooth', 'Smooth'], ['sharp', 'Sharp']]
      : [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
    this.el.innerHTML = `
      <div class="hb-sheet-card">
        <div class="hb-sheet-col">
          <div class="hb-sheet-head"><div class="hb-sheet-title">Paused</div><div class="hb-sheet-sub" data-r="sub"></div></div>
          <button class="hb-btn hb-btn-primary" data-a="resume" type="button">Resume</button>
          <div class="hb-sheet-label">Sound</div>
          <div class="hb-sheet-row">
            <button class="hb-btn hb-btn-toggle" data-a="sound" type="button">Sound on</button>
            <input class="hb-range" data-r="vol" type="range" min="0" max="1" step="0.05" aria-label="Volume"><b class="hb-sheet-val" data-r="vol-lbl"></b>
          </div>
          <div class="hb-sheet-label">Graphics</div>
          <div class="hb-seg" data-r="gfx">${gfx.map(([k, l]) => `<button type="button" data-q="${k}">${l}</button>`).join('')}</div>
          <button class="hb-btn hb-btn-quiet" data-a="look" type="button" hidden>Change your look</button>
          <button class="hb-btn hb-btn-quiet" data-a="leave" type="button" hidden>Leave to single-player</button>
        </div>
        <div class="hb-sheet-col">
          <div class="hb-sheet-label">Controls</div>
          <dl class="hb-help">${helpHtml(IS_TOUCH ? TOUCH_HELP : KEY_HELP)}</dl>
          <div class="hb-sheet-links">
            <a href="/legal/terms.html" target="_blank" rel="noopener">Terms</a>
            <a href="/legal/rules.html" target="_blank" rel="noopener">Community rules</a>
            <a href="/legal/privacy.html" target="_blank" rel="noopener">Privacy</a>
          </div>
        </div>
      </div>`;
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector(s) as T;
    this.soundBtn = q('[data-a="sound"]');
    this.vol = q('[data-r="vol"]');
    this.volLbl = q('[data-r="vol-lbl"]');
    this.sub = q('[data-r="sub"]');
    q('[data-a="resume"]').addEventListener('click', () => this.close());
    this.soundBtn.addEventListener('click', () => { (this.game as any).audio?.toggleMute?.(); this.sync(); });
    this.vol.addEventListener('input', () => {
      const a = (this.game as any).audio; const v = this.vol.valueAsNumber;
      a?.setVolume?.('master', v);
      if (a?.muted && v > 0) a.setMuted?.(false);
      this.sync();
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => b.addEventListener('click', () => this.setGfx(b.dataset.q!)));
    q('[data-a="look"]').addEventListener('click', () => { this.close(); (this.game as any).creator?.open?.(); });
    q('[data-a="leave"]').addEventListener('click', () => { const u = new URL(location.href); u.search = '?offline'; location.href = u.toString(); });
    // tapping the dim backdrop (outside the card) resumes
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.close(); });
    this.restoreMobileGfx();
  }

  get isOpen() { return this.open_; }

  open(): boolean {
    const g = this.game;
    if (this.open_) return true;
    if (!g.started || g.dead) return false;
    this.open_ = true;
    const online = !!(g as any).net?.online;
    if (!online) { this.prevScale = g.timeScale; g.timeScale = 0.0001; this.froze = true; }
    if (g.input.locked && !IS_TOUCH) { try { document.exitPointerLock(); } catch { /* */ } }
    (g.input as any).keys?.clear?.();
    this.sync();
    this.el.classList.add('on');
    return true;
  }

  close() {
    if (!this.open_) return;
    this.open_ = false;
    if (this.froze) { this.game.timeScale = this.prevScale || 1; this.froze = false; }
    this.el.classList.remove('on');
    this.game.input.lastActivity = performance.now();
    if (!IS_TOUCH) {
      try { // returns a promise in current browsers; rejects without a user gesture
        const p = (document.querySelector('canvas#game') as HTMLCanvasElement | null)?.requestPointerLock?.() as unknown as Promise<void> | undefined;
        p?.catch?.(() => { /* the next click locks */ });
      } catch { /* needs a click */ }
    }
  }

  toggle() { if (this.open_) this.close(); else this.open(); }

  private sync() {
    const g = this.game as any, a = g.audio;
    const muted = !!a?.muted;
    this.soundBtn.textContent = muted ? 'Sound off' : 'Sound on';
    this.soundBtn.classList.toggle('off', muted);
    const v = typeof a?.getVolume === 'function' ? Number(a.getVolume('master')) : 0.8;
    this.vol.value = String(Number.isFinite(v) ? v : 0.8);
    this.volLbl.textContent = `${Math.round((Number.isFinite(v) ? v : 0.8) * 100)}`;
    if (this.helpPad !== PAD.on) { this.helpPad = PAD.on; this.el.querySelector('.hb-help')!.innerHTML = helpHtml(PAD.on ? padHelp() : IS_TOUCH ? TOUCH_HELP : KEY_HELP); }
    const ws = g.net?.mode === 'ws';
    const n = (g.net?.players?.size ?? 0) + 1;
    this.sub.textContent = g.net?.online ? `Online · ${n} in the city` : ws ? 'Offline · reconnecting' : 'Single-player';
    (this.el.querySelector('[data-a="leave"]') as HTMLElement).hidden = !ws;
    // the character creator is a desktop (keyboard) system; phones never build it
    (this.el.querySelector('[data-a="look"]') as HTMLElement).hidden = !(this.game as any).creator || IS_TOUCH;
    const cur = IS_MOBILE ? this.mobilePreset() : (() => { try { return localStorage.getItem(QUALITY_KEY) ?? ''; } catch { return ''; } })();
    this.el.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => b.classList.toggle('on', b.dataset.q === cur));
  }

  private mobilePreset(): MobilePreset {
    try { const v = localStorage.getItem(MOBILE_GFX_KEY); if (v === 'smooth' || v === 'sharp') return v; } catch { /* */ }
    return 'auto';
  }

  /** Phones: MobileGfx owns the pixel ratio. Uses mobileGfx.setPreset() when it exists, else its public fields. */
  private applyMobile(p: MobilePreset) {
    const mg = (this.game as any).mobileGfx;
    if (!mg) return;
    if (typeof mg.setPreset === 'function') { mg.setPreset(p); return; }
    try {
      if (p === 'auto') { mg.pinned = false; } else { mg.rs = p === 'smooth' ? 0.5 : 1; mg.pinned = true; }
      mg.applyPR?.();
    } catch { /* fields renamed: leave it on auto */ }
  }

  private restoreMobileGfx() {
    if (!IS_MOBILE) return;
    const p = this.mobilePreset();
    if (p !== 'auto') setTimeout(() => this.applyMobile(p), 0); // MobileGfx is built after the HUD
  }

  private setGfx(k: string) {
    if (IS_MOBILE) {
      const p = (k === 'smooth' || k === 'sharp' ? k : 'auto') as MobilePreset;
      try { localStorage.setItem(MOBILE_GFX_KEY, p); } catch { /* */ }
      this.applyMobile(p);
    } else {
      (this.game.gfx as any).setQuality?.(k);
      try { localStorage.setItem(QUALITY_KEY, k); } catch { /* */ }
    }
    this.sync();
  }
}
