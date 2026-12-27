/**
 * Live release notices for players. Version checks never interrupt a game.
 * Active only online (net mode 'ws') in a build that knows its own id (VITE_HB_BUILD; dev / ad-hoc builds = 'dev' =
 * never prompts). The server build comes from every `welcome` (so the reconnect after a deploy-restart knows at once)
 * and from GET <apiBase>/api/version every 4 min, on visibilitychange -> visible and on pageshow.
 * A player can choose Update now or ask again in 10 minutes. Check both version and shell before
 * navigating, then record a safe checkpoint through LastPlace. Desktop and phone use an explicit tap.
 * The top-centre slot tracks HUD safe areas, including add-to-home-screen notices.
 */
import type { Game, System } from '../core/Game';
import { apiBase } from './WsTransport';
import { readLastPlace, saveLastPlace } from './LastPlace';
import { IS_MOBILE, IS_TOUCH } from '../core/Tier';

// Avoid Safari retaining another full same-URL page on reload. Keep query parameters and links.
const REPLACE_URL = IS_TOUCH || IS_MOBILE;
const POLL_MS = 4 * 60_000;
const REMIND_MS = 10 * 60_000;
const LATER_KEY = 'hb.update.later';
const LAST_KEY = 'hb.update.last';
export const RESUME_KEY = 'hb.net.resume';

export const OWN_BUILD: string = (import.meta.env.VITE_HB_BUILD as string | undefined) || 'dev';

const CSS = `#hb-update-group{position:fixed;z-index:46;left:50%;top:var(--hb-tc-top,calc(env(safe-area-inset-top,0px) + 8px));
transform:translateX(-50%);display:flex;align-items:stretch;gap:2px;background:rgba(7,19,30,.96);color:#e1eff4;
border-radius:25px;padding:2px;max-width:min(44vw,325px);box-shadow:0 4px 20px #00121d44,inset 0 0 0 1px #6fd6cb66}
#hb-update-group[hidden]{display:none!important}
#hb-update-group button{display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:44px;
min-width:44px;padding:0 13px;border:0;border-radius:23px;cursor:pointer;touch-action:manipulation;
font:700 13px/1.12 var(--hb-font,system-ui,sans-serif);pointer-events:auto;user-select:none;-webkit-user-select:none;
-webkit-tap-highlight-color:transparent;background:transparent;color:inherit}
#hb-update-group button:focus-visible{outline:2px solid white;outline-offset:2px}
#hb-update-group #hb-update{background:#71edd3;color:#042530;gap:7px}
#hb-update-group #hb-update::before{content:"↻";font:700 21px/1 system-ui}
#hb-update-group #hb-update.is-busy::before{animation:hb-upd-spin 1.2s linear infinite}
#hb-update-group button:disabled{opacity:.68;cursor:wait}
#hb-update-group button:hover:not(:disabled){box-shadow:inset 0 0 0 2px #efffff80}
#hb-update-group button:active{filter:brightness(.86)}
#hb-update-group #hb-update-later{font-size:12px}
@keyframes hb-upd-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){#hb-update-group #hb-update.is-busy::before{animation:none}}
body.hb-update-on.hb-play #hb-tc{top:calc(var(--hb-tc-top) + 56px)}
@media(max-width:760px){#hb-update-group{max-width:calc(100vw - 18px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px))}
#hb-update-group button{font-size:12px;padding:0 10px}}
@media(max-width:510px){#hb-update-group #hb-update::before{display:none}
#hb-update-group button{padding:0 7px;font-size:11px}#hb-update-group #hb-update-later{font-size:11px}}`;

function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

export class UpdateCheck implements System {
  private readonly game: Game;
  private readonly active: boolean = false;
  private server = '';
  private pill: HTMLButtonElement | null = null;
  private pillOn = false;
  private bar: HTMLDivElement | null = null;
  private later: HTMLButtonElement | null = null;
  private remindAt = 0;
  private readonly scope = lsGet('hb.net.scope');
  private staleChunk = false;
  private lastPoll = 0;
  private polling = false;
  private tick = 0;
  private reloading = false;
  private reloadReason = '';
  private retryAt = 0;

  constructor(game: Game) {
    (game as any).updateCheck = this;
    this.game = game;
    const net = (game as any).net;
    if (!net || net.mode !== 'ws' || OWN_BUILD === 'dev') return;
    this.active = true;
    net.on('welcome', (m: any) => { if (typeof m?.build === 'string') this.learn(m.build); });
    const wake = (): void => { if (document.visibilityState === 'visible' && performance.now() - this.lastPoll > 15_000) void this.poll(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    // First poll from the first update(): polled here, the multi-second Game constructor ran past the abort timer.
    this.lastPoll = -POLL_MS;
  }

  private learn(id: string): void {
    if (!/^[a-zA-Z0-9._+-]{1,128}$/.test(id) || id === this.server) return;
    this.server = id;
    this.remindAt = 0;
    this.retryAt = 0;
    if (id !== OWN_BUILD) this.staleChunk = false;
    try {
      const l = JSON.parse(lsGet(LATER_KEY) || 'null');
      if (l && l.id === id && Number.isFinite(l.until)) this.remindAt = Math.min(l.until, Date.now() + REMIND_MS);
    } catch { /* ignore malformed preferences */ }
  }

  /** A missing feature bundle should never force a player to leave the city. */
  stale(): void {
    if (!this.active) return;
    this.staleChunk = true;
    if (performance.now() - this.lastPoll > 15000) void this.poll();
  }

  private async fetchVersion(): Promise<string | null> {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => ctl?.abort(), 8000);
    try {
      const r = await fetch(apiBase() + '/api/version', { cache: 'no-store', signal: ctl?.signal });
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j?.id === 'string' && /^[a-zA-Z0-9._+-]{1,128}$/.test(j.id) ? j.id : null;
    } catch { return null; } finally { clearTimeout(t); }
  }

  private async poll(): Promise<void> {
    if (this.polling || this.reloading || document.hidden) return;
    this.polling = true;
    this.lastPoll = performance.now();
    try { const id = await this.fetchVersion(); if (id && !this.reloading) this.learn(id); } finally { this.polling = false; }
  }

  /** True when the server runs a different, real build than this page. */
  get mismatch(): boolean { return this.active && (this.staleChunk || (!!this.server && this.server !== 'dev' && this.server !== OWN_BUILD)); }

  private buildPill(): HTMLButtonElement {
    const st = document.createElement('style');
    st.id = 'hb-update-style';
    st.textContent = CSS;
    document.head.appendChild(st);
    const group = this.bar = document.createElement('div');
    group.id = 'hb-update-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Game update');
    const b = document.createElement('button');
    b.id = 'hb-update';
    b.type = 'button';
    b.className = 'hb-update-pill';
    b.setAttribute('aria-live', 'polite');
    b.textContent = this.label();
    b.title = 'Reload the game and resume at a safe location';
    const later = this.later = document.createElement('button');
    later.type = 'button';
    later.id = 'hb-update-later';
    later.textContent = 'Later · 10m';
    later.setAttribute('aria-label', 'Remind me in ten minutes');
    later.addEventListener('click', e => {
      e.stopPropagation();
      if (this.reloading) return;
      this.remindAt = Date.now() + REMIND_MS;
      lsSet(LATER_KEY, JSON.stringify({ id:this.server, until:this.remindAt }));
      this.setPill(false);
    });
    // Taps on the pill must not start the game, fire, or reach the touch pad underneath.
    for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend'] as const) group.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    b.addEventListener('click', (e) => { e.stopPropagation(); void this.reloadNow('tap'); });
    group.append(b, later);
    document.body.appendChild(group);
    return b;
  }

  private label(): string {
    if (this.retryAt > performance.now()) return 'Retry soon';
    if (this.retryAt) return 'Retry update';
    return this.staleChunk && this.server === OWN_BUILD ? 'Reload city' : 'Update now';
  }

  private setPill(on: boolean): void {
    if (on === this.pillOn) return;
    this.pillOn = on;
    if (on && !this.pill) this.pill = this.buildPill();
    if (!this.pill) return;
    if (this.bar) this.bar.hidden = !on;
    this.pill.classList.toggle('on', on);
    document.body.classList.toggle('hb-update-on', on);
  }

  private inputFocused(): boolean {
    const a = document.activeElement as HTMLElement | null;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return true;
    return !!(this.game as any).chat?.isOpen;
  }

  /** Never cover chat, authentication or a timed escape with an invitation to leave. */
  private available(): boolean {
    const g = this.game as any;
    return !document.hidden && !this.inputFocused() && g.started && !g.joinScreen?.pending &&
      !g.dead && !g.player?.frozen && !g.flying && !g.missions?.run && !(g.wanted?.level > 0) && !g.phone?.open;
  }

  /** Share the normal checkpoint safety tests; never carry a chase, rooftops or a mission across builds. */
  saveResume(): void {
    if (!this.available() || this.scope !== lsGet('hb.net.scope')) return;
    const g = this.game as any;
    try { localStorage.removeItem(RESUME_KEY); } catch { return; }
    if (!g.net?.online || !g.player) return;
    const before = Date.now();
    try {
      saveLastPlace(this.game);
      const point = readLastPlace(this.game);
      if (point && point.at >= before) lsSet(RESUME_KEY, JSON.stringify(point));
    } catch { /* normal returning-player card if storage is unavailable */ }
  }

  private busy(value: boolean): void {
    this.reloading = value;
    if (this.pill) {
      this.pill.classList.toggle('is-busy', value);
      this.pill.disabled = value;
      this.pill.textContent = value ? 'Checking…' : this.label();
    }
    if (this.later) this.later.disabled = value;
  }

  /** Only the visible primary button can request navigation. Recheck state after each network wait. */
  async reloadNow(reason: string): Promise<boolean> {
    if (reason !== 'tap' || !this.pillOn || this.reloading || !this.available() || performance.now() < this.retryAt) return false;
    this.busy(true);
    const ctrl = new AbortController(), timeout = setTimeout(() => ctrl.abort(), 8000);
    let leaving = false;
    try {
      const [id, shell] = await Promise.all([
        this.fetchVersion(),
        fetch(location.origin + '/', { method:'HEAD', cache:'no-store', signal:ctrl.signal }),
      ]);
      if (!id || !shell.ok || !(shell.headers.get('content-type') || '').includes('text/html')) throw Error('waiting');
      this.learn(id);
      if (!this.mismatch || !this.available() || this.scope !== lsGet('hb.net.scope')) { this.setPill(false); return false; }
      this.saveResume();
      lsSet(LAST_KEY, JSON.stringify({ from:OWN_BUILD, to:id, at:Date.now(), reason }));
      this.reloadReason = reason;
      if (this.pill) this.pill.textContent = 'Updating…';
      if (REPLACE_URL) {
        const u = new URL(location.href);
        u.searchParams.set('hbv', id);
        location.replace(u.href);
      } else location.reload();
      leaving = true;
      return true;
    } catch {
      this.retryAt = performance.now() + 15000;
      this.reloadReason = '';
      return false;
    } finally {
      clearTimeout(timeout);
      if (!leaving) this.busy(false);
    }
  }

  update(): void {
    if (!this.active || this.reloading) return;
    const now = performance.now();
    if (++this.tick % 15 !== 0) return; // ~4 Hz at 60 fps; nothing here is urgent
    if (now - this.lastPoll > POLL_MS) void this.poll();
    const want = this.mismatch && Date.now() >= this.remindAt && this.available();
    this.setPill(want);
    if (want && this.pill) {
      const label = this.label();
      if (this.pill.textContent !== label) this.pill.textContent = label;
      if (this.pill.disabled !== (now < this.retryAt)) this.pill.disabled = now < this.retryAt;
    }
  }

  debug(): { active: boolean; visible: boolean; own: string; server: string; pillShown: boolean; remindAt: number; reloadReason: string } {
    return { active: this.active, visible: this.pillOn, own: OWN_BUILD, server: this.server, pillShown: this.pillOn, remindAt: this.remindAt, reloadReason: this.reloadReason };
  }
}
