/**
 * S450 [N13] — Join Screen: name, 18+, terms, go. Only in net 'ws' mode (the deployed game); loop/off do nothing.
 * WsTransport waits while `pending` is true. Owner decisions: self-declared 18+ tick (no verification), optional account,
 * the name + the tick are remembered on the device, so a returning player gets a one-tap "JOIN AS <name>" card.
 * Phone-first (iOS Safari, landscape ~932x430): 44 px+ targets, 16 px inputs (no zoom), the card follows
 * visualViewport so the name field and JOIN stay above the on-screen keyboard; no hover, no pointer lock.
 * Also lists who is already in town (/api/who) with a spawn choice that SharedSpawn reads from `spawnChoice`.
 * Restyle hooks for the player UI: overlay `#hb-join`, `.hb-join-card`, `.hb-join-title`, `.hb-join-sub`,
 * `.hb-join-cola`, `.hb-join-colb` (two columns on a landscape phone), `.hb-join-field`, `.hb-join-input`, `.hb-join-check`, `.hb-join-btn`, `.hb-join-link`, `.hb-join-who`, `.hb-join-opt`,
 * and CSS variables `--hbj-bg`, `--hbj-card`, `--hbj-accent`, `--hbj-text`, `--hbj-muted`, `--hbj-font`, `--hbj-display`.
 */
import type { Game, System } from '../core/Game';
import { LIMITS } from '../net/protocol';
import { mountAccount } from '../net/AccountUI';
// The form must not transitively import Three, Rapier or the generated world registry.
function apiBase(): string {
  if (!import.meta.env.DEV) return '';
  const v = new URLSearchParams(location.search).get('online');
  return v && /^wss?:\/\//.test(v) ? v.replace(/^ws/, 'http').replace(/\/ws\/?$/, '') : '';
}

// Preview only. SharedSpawn checks actual terrain, water, interiors and clearance on entry.
function preview(raw: unknown): { x: number; z: number } | null {
  const p = raw as { x: number; z: number };
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z) || Math.max(Math.abs(p.x), Math.abs(p.z)) > 2400) return null;
  return { x: p.x, z: p.z };
}

interface SessionPreview { name?: string; lastPlace?: unknown; account?: string }
let launch: JoinScreen | null = null;


export type SpawnChoice = { mode: 'corner' } | { mode: 'last' } | { mode: 'near'; name: string; x: number; z: number };
interface WhoEntry { name: string; x: number; z: number; }

const NAME_RE = /^[A-Za-z0-9_ ]+$/;
const CSS = `
#hb-join{--hbj-bg:rgba(3,6,12,.72);--hbj-card:var(--hb-panel-strong,rgba(10,14,24,.94));--hbj-accent:var(--hb-accent,#ffb02e);
 --hbj-text:var(--hb-text,#f2f4f8);--hbj-muted:var(--hb-text-dim,#9aa3b5);
 --hbj-font:var(--hb-font,Rajdhani,'Segoe UI',system-ui,sans-serif);--hbj-display:var(--hb-font-display,'Bebas Neue',Impact,sans-serif);
 position:fixed;left:0;top:0;width:100%;height:100%;z-index:1000;display:flex;overflow-y:auto;-webkit-overflow-scrolling:touch;
 background:var(--hbj-bg);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);font-family:var(--hbj-font);color:var(--hbj-text);
 padding:max(10px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(10px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));
 box-sizing:border-box;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
#hb-join *{box-sizing:border-box}
.hb-join-card{margin:auto;width:min(460px,100%);background:var(--hbj-card);border:1px solid rgba(255,255,255,.14);border-radius:14px;
 padding:16px 18px;box-shadow:0 12px 40px rgba(0,0,0,.5)}
.hb-join-title{font-family:var(--hbj-display);font-weight:400;font-size:34px;letter-spacing:3px;margin:0;line-height:1}
.hb-join-title b{color:var(--hbj-accent);font-weight:400}
.hb-join-sub{color:var(--hbj-muted);font-size:15px;margin:4px 0 10px}
.hb-join-field{display:block;font-size:14px;letter-spacing:.08em;color:var(--hbj-muted);margin:0 0 4px}
.hb-join-input{display:block;width:100%;min-height:48px;font:600 18px var(--hbj-font);color:var(--hbj-text);background:rgba(255,255,255,.07);
 border:1px solid rgba(255,255,255,.22);border-radius:10px;padding:8px 12px;outline:none;-webkit-appearance:none;appearance:none}
.hb-join-input:focus{border-color:var(--hbj-accent)}
.hb-join-input.bad{border-color:#ff6b6b}
.hb-join-hint{font-size:13px;color:var(--hbj-muted);min-height:16px;margin:3px 0 6px}
.hb-join-check{display:flex;align-items:flex-start;gap:10px;min-height:48px;padding:8px 0;font-size:16px;line-height:1.3;cursor:pointer}
.hb-join-check input{flex:none;width:28px;height:28px;margin:0;accent-color:var(--hbj-accent)}
.hb-join-check a,.hb-join-legal a{color:#4dd8ff}
.hb-join-legal{font-size:13px;color:var(--hbj-muted);margin:0 0 8px}
.hb-join-btn{display:block;width:100%;min-height:52px;border:0;border-radius:12px;font:700 21px var(--hbj-font);letter-spacing:.12em;
 color:#14100a;background:var(--hbj-accent);cursor:pointer;-webkit-appearance:none;appearance:none}
.hb-join-btn:disabled{opacity:.38}
.hb-join-btn:active:not(:disabled){transform:scale(.98)}
.hb-join-links{display:flex;justify-content:space-between;gap:10px;margin-top:6px}
.hb-join-link{display:inline-flex;align-items:center;min-height:44px;padding:0 4px;color:var(--hbj-muted);font-size:15px;background:none;border:0;
 font-family:var(--hbj-font);text-decoration:underline;cursor:pointer}
.hb-join-who{margin:4px 0 10px;font-size:15px}
.hb-join-who:empty{display:none}
.hb-join-who h4{margin:0 0 2px;font-size:13px;letter-spacing:.12em;color:var(--hbj-muted);font-weight:600}
.hb-join-opt{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer}
.hb-join-opt input{width:22px;height:22px;margin:0;accent-color:var(--hbj-accent)}
@media (max-height:460px){.hb-join-card{padding:10px 14px}.hb-join-title{font-size:26px}.hb-join-sub{margin:2px 0 6px}}
@media (max-height:500px) and (min-width:620px){
 .hb-join-card{width:min(780px,100%);display:grid;grid-template-columns:1.15fr 1fr;column-gap:18px;align-items:start}
 .hb-join-title{grid-column:1/-1;margin-bottom:6px}.hb-join-sub{display:none}
 .hb-join-colb{padding-top:2px}.hb-join-who{margin-top:0}.hb-join-check{min-height:44px;padding:4px 0}}
`;

function readLs(key: string): string {
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}
function writeLs(key: string, v: string): void {
  try { localStorage.setItem(key, v); } catch { /* private mode: still joins, just not remembered */ }
}
export function cleanName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_ ]/g, '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.NAME_MAX);
}

export class JoinScreen implements System {
  pending = false;
  adult = false;
  spawnChoice: SpawnChoice = { mode: 'corner' };
  who: WhoEntry[] = [];
  /** where this returning player left, when they can start there again */
  private last: { x: number; z: number } | null = null;
  private game?: Game;
  private checking = false;
  private signedIn = false;
  private confirmedName = '';
  private touched = false;
  private spawnPicked = false;
  private readonly active: boolean = false;
  private el: HTMLDivElement | null = null;
  private card: HTMLDivElement | null = null;
  private nameInput: HTMLInputElement | null = null;
  private joinBtn: HTMLButtonElement | null = null;
  private tick: HTMLInputElement | null = null;
  private hint: HTMLDivElement | null = null;
  private whoEl: HTMLDivElement | null = null;
  private readonly onKeyBound = (e: KeyboardEvent): void => this.onKey(e);
  private readonly onVvBound = (): void => this.fitViewport();

  /** Attach the exact same form to Game. Never replace a field while the user is typing. */
  constructor(game?: Game, session?: Promise<unknown>) {
    if (game) {
      if (launch) {
        const early = launch;
        launch = null;
        early.game = game;
        (game as any).joinScreen = early;
        if (!early.pending) queueMicrotask(() => game.start());
        else early.renderWho();
        return early;
      }
      (game as any).joinScreen = this;
      this.game = game;
      if ((game as any).net?.mode !== 'ws') return;
    } else launch = this;
    this.active = true;
    this.pending = true;
    this.checking = !!session;
    const style = document.createElement('style');
    style.id = 'hb-join-style';
    style.textContent = CSS;
    document.head.appendChild(style);
    if (session) {
      this.showForm('');
      void session.then(value => this.hydrate(value as SessionPreview), () => this.hydrate());
    } else this.hydrate();
    window.addEventListener('keydown', this.onKeyBound, true);
    window.visualViewport?.addEventListener('resize', this.onVvBound);
    window.visualViewport?.addEventListener('scroll', this.onVvBound);
    try { document.exitPointerLock?.(); } catch { /* none */ }
  }

  private hydrate(profile?: SessionPreview): void {
    this.checking = false;
    if (!this.pending) return;
    this.signedIn = !!profile?.account;
    this.adult = readLs('hb.net.adult') === '1';
    const name = cleanName(profile?.name || readLs('hb.net.name'));
    if (profile) this.last = preview(profile.lastPlace);
    if (!this.signedIn && !this.last) {
      try { this.last = preview(JSON.parse(readLs('hb.net.last'))); } catch { /* no saved stop */ }
    }
    if (this.last && !this.spawnPicked) this.spawnChoice = { mode: 'last' };
    if (this.touched && this.nameInput) {
      if (!this.nameInput.value && document.activeElement !== this.nameInput) this.nameInput.value = name;
      this.validate(); this.renderWho();
    } else if (this.adult && name.length >= LIMITS.NAME_MIN) this.showReturning(name);
    else this.showForm(name);
    void this.loadWho();
    if (!profile) void this.restoreGuest();
  }

  private async restoreGuest(): Promise<void> {
    try {
      const response = await fetch(apiBase() + '/api/session', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) return;
      const guest = await response.json();
      if (!this.pending || typeof guest?.name !== 'string') return;
      // A cookie may outlive browser preferences. Never replace a name being typed or a chosen spawn.
      if (this.nameInput && !this.nameInput.value && document.activeElement !== this.nameInput) {
        this.nameInput.value = cleanName(guest.name);
        this.validate();
      }
      if (this.spawnPicked || this.last || this.spawnChoice.mode !== 'corner' || !guest.lastPlace) return;
      this.last = preview(guest.lastPlace);
      if (this.last) { this.spawnChoice = { mode: 'last' }; this.renderWho(); }
    } catch { /* Local preferences and the normal join flow still work offline. */ }
  }

  // ---- views ------------------------------------------------------------------

  private shell(): HTMLDivElement {
    if (!this.el) {
      document.getElementById('hb-boot')?.classList.add('hb-wait');
      const el = document.createElement('div');
      el.id = 'hb-join';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', 'Join HAVOC BAY ONLINE');
      // Taps on the card must not start the game underneath or reach the touch pad.
      for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click'] as const) el.addEventListener(ev, (e) => e.stopPropagation());
      document.body.appendChild(el);
      this.el = el;
    }
    this.el.textContent = '';
    const card = document.createElement('div');
    card.className = 'hb-join-card';
    this.el.appendChild(card);
    this.card = card;
    const h = document.createElement('h1');
    h.className = 'hb-join-title';
    h.append('HAVOC BAY ');
    const b = document.createElement('b');
    b.textContent = 'ONLINE';
    h.appendChild(b);
    const header = document.createElement('div');
    header.className = 'hb-join-header';
    const account = document.createElement('div');
    account.className = 'hb-account-slot';
    header.append(h, account); card.appendChild(header);
    mountAccount(account);
    return card;
  }

  private cols(card: HTMLDivElement): [HTMLDivElement, HTMLDivElement] {
    const a = document.createElement('div');
    a.className = 'hb-join-cola';
    const b = document.createElement('div');
    b.className = 'hb-join-colb';
    card.append(a, b);
    return [a, b];
  }

  private showReturning(name: string): void {
    const [card, colB] = this.cols(this.shell());
    const sub = document.createElement('div');
    sub.className = 'hb-join-sub';
    sub.textContent = this.signedIn ? 'Welcome back. Your account travels with you.' : 'Welcome back. Your guest profile stays in this browser.';
    card.appendChild(sub);
    this.confirmedName = name;
    this.whoEl = this.makeWho();
    card.appendChild(this.whoEl);
    const btn = document.createElement('button');
    btn.className = 'hb-join-btn';
    btn.type = 'button';
    btn.textContent = `JOIN AS ${name.toUpperCase()}`;
    btn.addEventListener('click', () => this.finish(name));
    colB.appendChild(btn);
    this.joinBtn = btn;
    this.nameInput = null;
    this.tick = null;
    this.status(colB);
    const links = document.createElement('div');
    links.className = 'hb-join-links';
    links.append(this.link('change name', () => this.showForm(name)), this.link('play single-player', () => this.offline()));
    colB.appendChild(links);
    this.renderWho();
  }

  private showForm(name: string): void {
    const [card, colB] = this.cols(this.shell());
    const sub = document.createElement('div');
    sub.className = 'hb-join-sub';
    sub.textContent = 'Drive, explore and chat with real people. Text chat only.';
    card.appendChild(sub);
    const lab = document.createElement('label');
    lab.className = 'hb-join-field';
    lab.textContent = 'YOUR NAME';
    lab.htmlFor = 'hb-join-name';
    const input = document.createElement('input');
    input.id = 'hb-join-name';
    input.className = 'hb-join-input';
    input.type = 'text';
    input.maxLength = LIMITS.NAME_MAX;
    input.setAttribute('autocomplete', 'nickname');
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('enterkeyhint', 'go');
    input.placeholder = '2–16 letters or numbers';
    input.value = name;
    input.addEventListener('input', () => { this.touched = true; this.validate(); });
    input.addEventListener('focus', () => { this.touched = true; setTimeout(() => this.keepVisible(), 300); });
    card.append(lab, input);
    const hint = document.createElement('div');
    hint.className = 'hb-join-hint';
    card.appendChild(hint);
    this.hint = hint;
    const check = document.createElement('label');
    check.className = 'hb-join-check';
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.checked = this.adult;
    tick.addEventListener('change', () => { this.touched = true; this.validate(); });
    const txt = document.createElement('span');
    txt.append('I am 18 or older and I agree to the ', this.anchor('Terms of Use', '/legal/terms.html'), ' and ', this.anchor('Community Rules', '/legal/rules.html'));
    check.append(tick, txt);
    card.appendChild(check);
    const legal = document.createElement('div');
    legal.className = 'hb-join-legal';
    legal.append(this.signedIn ? 'Your account remembers your last safe stop. ' : 'Guests save here. Sign in to continue on another device. ', this.anchor('Privacy', '/legal/privacy.html'));
    card.appendChild(legal);
    this.whoEl = this.makeWho();
    colB.appendChild(this.whoEl);
    const btn = document.createElement('button');
    btn.className = 'hb-join-btn';
    btn.type = 'button';
    btn.textContent = 'JOIN';
    btn.addEventListener('click', () => this.submitForm());
    colB.appendChild(btn);
    this.status(colB);
    const links = document.createElement('div');
    links.className = 'hb-join-links';
    links.append(this.link('play single-player instead', () => this.offline()));
    colB.appendChild(links);
    this.nameInput = input;
    this.tick = tick;
    this.joinBtn = btn;
    this.validate();
    this.renderWho();
  }

  private status(col: HTMLElement): void {
    const s = document.createElement('div');
    s.className = 'hb-step';
    s.textContent = document.querySelector('#hb-boot .hb-step')?.textContent || 'City ready';
    col.appendChild(s);
  }

  private anchor(text: string, href: string): HTMLAnchorElement {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = text;
    return a;
  }

  private link(text: string, fn: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hb-join-link';
    b.textContent = text;
    b.addEventListener('click', fn);
    return b;
  }

  private makeWho(): HTMLDivElement {
    const d = document.createElement('div');
    d.className = 'hb-join-who';
    return d;
  }

  // ---- who is in town -----------------------------------------------------------

  /** Polls /api/who every 5 s while the card is up. The first request is sent from the constructor, i.e. while the rest
   *  of the game is still being built: on a phone the main thread is busy for several seconds, so the old one-shot 4 s
   *  abort fired before the answer was handled and "Next to <friend>" never appeared (seen in WebKit). Polling also
   *  shows a friend who joins while you are typing your name. */
  private async loadWho(): Promise<void> {
    if (!this.pending) return;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch(apiBase() + '/api/who', { cache: 'no-store', signal: ctl.signal });
      clearTimeout(t);
      if (r.ok) {
        const j = await r.json();
        const list = Array.isArray(j?.players) ? j.players : [];
        const who: WhoEntry[] = list.filter((p: any) => typeof p?.name === 'string' && p.name !== readLs('hb.net.name')) // not our own last visit, still timing out
         .slice(0, 8)
          .map((p: any) => ({ name: String(p.name).slice(0, LIMITS.NAME_MAX), x: Number(p.x) || 0, z: Number(p.z) || 0 }));
        const same = who.length === this.who.length && who.every((p, i) => p.name === this.who[i].name);
        if (!same) { this.who = who; this.renderWho(); } // names changed only: do not rebuild the radios under a thumb
        else this.who = who; // keep positions fresh for the spawn choice
        if (this.spawnChoice.mode === 'near') { const n = (this.spawnChoice as { name: string }).name; const p = who.find((q) => q.name === n); if (p) this.spawnChoice = { mode: 'near', name: n, x: p.x, z: p.z }; }
      }
    } catch { /* server without /api/who, or a slow answer: try again below */ }
    if (this.pending) setTimeout(() => void this.loadWho(), 5000);
  }

  private district(x: number, z: number): string {
    try { return (this.game as any).city?.districtAt?.(x, z)?.name ?? ''; } catch { return ''; }
  }

  private renderWho(): void {
    const el = this.whoEl;
    if (!el) return;
    el.textContent = '';
    if (!this.pending || (this.who.length === 0 && !this.last)) return;
    const h = document.createElement('h4');
    h.textContent = this.who.length ? `IN THE CITY NOW (${this.who.length})` : 'START AT';
    el.appendChild(h);
    const opt = (label: string, choice: SpawnChoice, checked: boolean): void => {
      const l = document.createElement('label');
      l.className = 'hb-join-opt';
      const r = document.createElement('input');
      r.type = 'radio';
      r.name = 'hb-join-spawn';
      r.checked = checked;
      r.addEventListener('change', () => { if (r.checked) { this.spawnPicked = true; this.spawnChoice = choice; } });
      const s = document.createElement('span');
      s.textContent = label;
      l.append(r, s);
      el.appendChild(l);
    };
    if (this.last) { const d = this.district(this.last.x, this.last.z); opt(`Where you left${d ? ` · ${d}` : ''}`, { mode: 'last' }, this.spawnChoice.mode === 'last'); }
    opt('Start Corner (with everyone)', { mode: 'corner' }, this.spawnChoice.mode === 'corner');
    for (const p of this.who) {
      const d = this.district(p.x, p.z);
      const checked = this.spawnChoice.mode === 'near' && this.spawnChoice.name === p.name;
      opt(`Next to ${p.name}${d ? ` · ${d}` : ''}`, { mode: 'near', name: p.name, x: p.x, z: p.z }, checked);
    }
  }

  // ---- actions ------------------------------------------------------------------

  private validate(): boolean {
    const raw = this.nameInput?.value ?? '';
    const name = cleanName(raw);
    let msg = '';
    if (raw && !NAME_RE.test(raw)) msg = 'Letters, numbers, spaces and _ only';
    else if (raw && name.length < LIMITS.NAME_MIN) msg = `At least ${LIMITS.NAME_MIN} characters`;
    const ok = !this.checking && !msg && name.length >= LIMITS.NAME_MIN && !!this.tick?.checked;
    if (this.hint) this.hint.textContent = msg || (this.checking ? 'Checking your profile…' : '') || (!this.tick?.checked && name.length >= LIMITS.NAME_MIN ? 'Tick the box to join' : '');
    this.nameInput?.classList.toggle('bad', !!msg);
    if (this.joinBtn) this.joinBtn.disabled = !ok;
    return ok;
  }

  private submitForm(): void {
    if (!this.validate()) return;
    this.finish(cleanName(this.nameInput?.value ?? ''));
  }

  private finish(name: string): void {
    if (!this.pending || this.checking) return;
    writeLs('hb.net.name', name);
    writeLs('hb.net.adult', '1');
    this.adult = true;
    this.pending = false;
    this.nameInput?.blur();
    window.removeEventListener('keydown', this.onKeyBound, true);
    window.visualViewport?.removeEventListener('resize', this.onVvBound);
    window.visualViewport?.removeEventListener('scroll', this.onVvBound);
    this.el?.remove();
    document.getElementById('hb-boot')?.classList.remove('hb-wait');
    this.el = null;
    try { (this.game as any).start?.(); } catch { /* title stays until the first tap */ }
  }

  /** The server refused the hello (no 18+/Terms tick, kick 'terms'): show the form again with the box unticked.
   * WsTransport goes back to waiting while `pending` is true and connects after the next JOIN. */
  reopen(): void {
    if (!this.active || this.pending) return;
    this.adult = false;
    this.pending = true;
    this.showForm(cleanName(readLs('hb.net.name')));
    void this.loadWho();
    window.addEventListener('keydown', this.onKeyBound, true);
    window.visualViewport?.addEventListener('resize', this.onVvBound);
    window.visualViewport?.addEventListener('scroll', this.onVvBound);
    try { document.exitPointerLock?.(); } catch { /* none */ }
  }

  private offline(): void {
    const p = new URLSearchParams(location.search);
    p.delete('online');
    p.set('offline', '');
    location.search = p.toString().replace(/=(&|$)/g, '$1');
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.pending) return;
    // While the card is up the game never sees keys (no start, no movement, no chat); the fields still type.
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('.hb-account-slot') || (target && target !== document.body && !this.el?.contains(target))) return;
    e.stopImmediatePropagation();
    if (target?.closest?.('button,a')) return;
    if (e.key === 'Enter' || e.keyCode === 13) {
      e.preventDefault();
      if (this.nameInput) this.submitForm();
      else if (this.confirmedName) this.finish(this.confirmedName);
    }
  }

  /** iOS: the keyboard shrinks the visual viewport; size the overlay to it so the card can scroll into view. */
  private fitViewport(): void {
    const vv = window.visualViewport;
    if (!vv || !this.el) return;
    this.el.style.height = `${Math.round(vv.height)}px`;
    this.el.style.top = `${Math.round(vv.offsetTop)}px`;
    this.keepVisible();
  }

  private keepVisible(): void {
    const target = document.activeElement === this.nameInput ? this.nameInput : null;
    if (!target || !this.el) return;
    // Show the field and, if possible, the JOIN button under it.
    try { (this.joinBtn ?? target).scrollIntoView({ block: 'nearest' }); target.scrollIntoView({ block: 'nearest' }); } catch { /* old engines */ }
  }

  update(): void { /* DOM only; nothing per frame */ }

  debug(): { active: boolean; visible: boolean; pending: boolean; adult: boolean; who: number; spawn: string } {
    return { active: this.active, visible: !!this.el, pending: this.pending, adult: this.adult, who: this.who.length, spawn: this.spawnChoice.mode };
  }
}
