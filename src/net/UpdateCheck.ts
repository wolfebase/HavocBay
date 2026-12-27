/**
 * Live updates for players. The release train redeploys every ~20 min; players pick the new build up without friction.
 * Active only online (net mode 'ws') in a build that knows its own id (VITE_HB_BUILD; dev / ad-hoc builds = 'dev' =
 * never prompts). The server build comes from every `welcome` (so the reconnect after a deploy-restart knows at once)
 * and from GET <apiBase>/api/version every 4 min, on visibilitychange -> visible and on pageshow.
 * When they differ a small non-blocking pill "Update ready — tap to reload" shows top-centre (tap = reload now).
 * Auto-reload only at a SAFE moment: join card up, pause sheet open, ~1 s into the death card, or after the pill has
 * been up 10 min while the player is on foot, not wanted and not fighting. Never while a text input is focused.
 * Before any reload it checks the server answers (/api/version) and writes localStorage `hb.net.resume`
 * { x, y, z, yaw, camYaw, at, inCar }; SharedSpawn puts the player back there on foot (token + name persist already).
 * Loop guard: the same target build is auto-reloaded to at most once per 10 min (a cached old shell shows the pill only).
 * Placement: touch = top-centre BELOW the touch pill row (safe-top + 58 px, the #hb-tc slot, which moves down 52 px
 * while the pill shows); desktop = top-centre at safe-top + 8 px (#hb-tc also moves down).
 * DOM: `button#hb-update.hb-update-pill` (+ `.is-busy` while reloading), style `#hb-update-style`, body class `hb-update-on`.
 */
import type { Game, System } from '../core/Game';
import { apiBase } from './WsTransport';
import { IS_MOBILE, IS_TOUCH } from '../core/Tier';

/** Phones: NO auto-reload, ever (WebKit keeps most of the old page's memory after a same-tab reload: +1 GB web / +1.3 GB
 *  GPU per reload in SAFARI QA's runs). The pill stays until tapped; the tap navigates with location.replace to a fresh
 *  URL (cache-bust `hbv=<build>`) instead of location.reload(). Desktop/stream behaviour is unchanged. */
const PHONE_NO_AUTO = IS_TOUCH || IS_MOBILE;

const POLL_MS = 4 * 60_000;
const IDLE_RELOAD_MS = 10 * 60_000;
const COMBAT_QUIET_MS = 30_000;
const DEATH_DELAY_MS = 1200;
const LAST_KEY = 'hb.update.last';
export const RESUME_KEY = 'hb.net.resume';

export const OWN_BUILD: string = (import.meta.env.VITE_HB_BUILD as string | undefined) || 'dev';

const CSS = `#hb-update{position:fixed;z-index:46;left:50%;top:calc(env(safe-area-inset-top,0px) + 8px);transform:translate(-50%,-160%);
display:flex;align-items:center;gap:.55em;min-height:var(--hb-tap,44px);max-width:min(40vw,340px);box-sizing:border-box;padding:0 1.1em;
border:0;border-radius:var(--hb-r-pill,999px);background:var(--hb-panel-strong,rgba(10,14,19,.86));box-shadow:inset 0 0 0 1px rgba(255,197,61,.6);
color:var(--hb-text,#f4f6f8);font:700 var(--hb-fs-s,13px)/1.1 var(--hb-font,system-ui,sans-serif);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
pointer-events:none;opacity:0;transition:transform .3s cubic-bezier(.2,.9,.3,1.1),opacity .2s;-webkit-tap-highlight-color:transparent;touch-action:manipulation;
user-select:none;-webkit-user-select:none;cursor:pointer}
#hb-update::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:var(--hb-accent,#ffc53d)}
#hb-update.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#hb-update:active{background:var(--hb-accent,#ffc53d);color:var(--hb-accent-ink,#1d1400)}
#hb-update.is-busy{pointer-events:none}#hb-update.is-busy::before{animation:hb-upd-blink .6s steps(2) infinite}
@keyframes hb-upd-blink{50%{opacity:.25}}
body.hb-play-touch #hb-update{top:calc(env(safe-area-inset-top,0px) + 58px);max-width:min(60vw,340px)}
body.hb-update-on.hb-play #hb-tc{top:calc(var(--hb-tc-top) + 52px)}`;

function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

export class UpdateCheck implements System {
  private readonly game: Game;
  private readonly active: boolean = false;
  private server = '';
  private lastContact = 0;
  private pill: HTMLButtonElement | null = null;
  private pillOn = false;
  private shownAt = 0; // first time the pill showed for the current server build (a socket blip does not restart the 10 min)
  private lastPoll = 0;
  private polling = false;
  private tick = 0;
  private reloading = false;
  private reloadReason = '';
  private lastCombat = -1e9;
  private lastHp = 100;
  private deadSince = 0;
  private autoBlocked = false;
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
    try {
      game.bus.on('shot', (e: any) => { if (e?.byPlayer) this.lastCombat = performance.now(); });
      game.bus.on('wantedChanged', (e: any) => { if ((e?.level ?? 0) > 0) this.lastCombat = performance.now(); });
    } catch { /* bus optional */ }
    // First poll from the first update(): polled here, the multi-second Game constructor ran past the abort timer.
    this.lastPoll = -POLL_MS;
  }

  private learn(id: string): void {
    this.lastContact = performance.now();
    if (!id || id === this.server) return;
    this.server = id;
    this.shownAt = 0;
    // A shell that is still old after reloading to this build (a cache in the way) gets the pill but no more auto-reloads.
    try { const l = JSON.parse(lsGet(LAST_KEY) || 'null'); this.autoBlocked = !!l && l.to === id && Date.now() - l.at < 10 * 60_000; } catch { this.autoBlocked = false; }
  }

  private async fetchVersion(): Promise<string | null> {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = setTimeout(() => ctl?.abort(), 8000);
    try {
      const r = await fetch(apiBase() + '/api/version', { cache: 'no-store', signal: ctl?.signal });
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j?.id === 'string' ? j.id : null;
    } catch { return null; } finally { clearTimeout(t); }
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    this.lastPoll = performance.now();
    try { const id = await this.fetchVersion(); if (id) this.learn(id); } finally { this.polling = false; }
  }

  /** True when the server runs a different, real build than this page. */
  get mismatch(): boolean { return this.active && !!this.server && this.server !== 'dev' && this.server !== OWN_BUILD; }

  private buildPill(): HTMLButtonElement {
    const st = document.createElement('style');
    st.id = 'hb-update-style';
    st.textContent = CSS;
    document.head.appendChild(st);
    const b = document.createElement('button');
    b.id = 'hb-update';
    b.type = 'button';
    b.className = 'hb-update-pill';
    b.setAttribute('aria-live', 'polite');
    b.textContent = this.label();
    // Taps on the pill must not start the game, fire, or reach the touch pad underneath.
    for (const ev of ['pointerdown', 'mousedown', 'touchstart'] as const) b.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    b.addEventListener('click', (e) => { e.stopPropagation(); void this.reloadNow('tap'); });
    document.body.appendChild(b);
    return b;
  }

  private label(): string { return document.body.classList.contains('hb-play-desk') ? 'Update ready — click to reload' : 'Update ready — tap to reload'; }

  private setPill(on: boolean): void {
    if (on === this.pillOn) return;
    this.pillOn = on;
    if (on && !this.pill) this.pill = this.buildPill();
    if (!this.pill) return;
    if (on) { if (!this.shownAt) this.shownAt = performance.now(); void this.pill.offsetWidth; }
    this.pill.classList.toggle('on', on);
    document.body.classList.toggle('hb-update-on', on);
  }

  private inputFocused(): boolean {
    const a = document.activeElement as HTMLElement | null;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return true;
    return !!(this.game as any).chat?.isOpen;
  }

  /** The reason this is a safe moment to reload, or '' when it is not. */
  private safeMoment(now: number): string {
    if (this.inputFocused()) return '';
    const g = this.game as any;
    if (g.joinScreen?.pending) return 'join';
    if (g.hud?.sheet?.isOpen || g.pauseMenu?.isOpen) return 'pause';
    if (g.dead) return this.deadSince && now - this.deadSince >= DEATH_DELAY_MS ? 'death' : '';
    if (this.pillOn && this.shownAt && now - this.shownAt >= IDLE_RELOAD_MS && !g.player?.vehicle && (g.wanted?.level ?? 0) === 0
      && now - this.lastCombat > COMBAT_QUIET_MS && !g.phone?.open) return 'idle';
    return '';
  }

  /** localStorage hb.net.resume for SharedSpawn on the next page. */
  saveResume(): void {
    const g = this.game as any;
    const p = g.player;
    if (!p || g.joinScreen?.pending || !g.started) return;
    const v = p.vehicle;
    const pos = v ? v.position : p.position;
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return;
    const yaw = v ? Number(v.yaw) || 0 : Number(p.facing) || 0;
    lsSet(RESUME_KEY, JSON.stringify({ x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), z: +pos.z.toFixed(2), yaw: +yaw.toFixed(3), camYaw: +(Number(g.camYaw) || 0).toFixed(3), at: Date.now(), inCar: !!v }));
  }

  /** Reload now (pill tap or a safe moment), only when the server answers; keeps name, token and position. */
  async reloadNow(reason: string): Promise<boolean> {
    if (this.reloading || this.inputFocused()) return false;
    this.reloading = true;
    this.pill?.classList.add('is-busy');
    if (this.pill) this.pill.textContent = 'Updating…';
    const id = await this.fetchVersion();
    if (!id || this.inputFocused()) {
      // Server not answering (mid-restart) or the player started typing: try again later.
      this.reloading = false;
      this.retryAt = performance.now() + 15_000;
      if (this.pill) { this.pill.classList.remove('is-busy'); this.pill.textContent = this.label(); }
      return false;
    }
    this.learn(id);
    this.reloadReason = reason;
    this.saveResume();
    lsSet(LAST_KEY, JSON.stringify({ from: OWN_BUILD, to: id, at: Date.now(), reason }));
    try {
      if (PHONE_NO_AUTO) { const u = new URL(location.href); u.searchParams.set('hbv', id); location.replace(u.href); } else location.reload();
    } catch { /* navigation blocked */ }
    return true;
  }

  update(): void {
    if (!this.active || this.reloading) return;
    const now = performance.now();
    if (++this.tick % 15 !== 0) return; // ~4 Hz at 60 fps; nothing here is urgent
    if (now - this.lastPoll > POLL_MS) void this.poll();
    const g = this.game as any;
    const hp = Number(g.player?.health ?? 100);
    if (hp < this.lastHp - 0.5) this.lastCombat = now;
    this.lastHp = hp;
    if (g.dead) { if (!this.deadSince) this.deadSince = now; } else this.deadSince = 0;
    const open = (g.wsTransport?.debug?.().state ?? 'open') === 'open';
    const want = this.mismatch && open && !g.joinScreen?.pending;
    this.setPill(want);
    if (!this.mismatch || this.autoBlocked || PHONE_NO_AUTO) return; // phones: only a tap reloads
    if (!open && now - this.lastContact > 60_000) return; // server gone: a reload would land on an error page
    if (now < this.retryAt) return;
    const why = this.safeMoment(now);
    if (why) void this.reloadNow(why);
  }

  debug(): { active: boolean; visible: boolean; own: string; server: string; pillShown: boolean; reloadReason: string } {
    return { active: this.active, visible: this.pillOn, own: OWN_BUILD, server: this.server, pillShown: this.pillOn, reloadReason: this.reloadReason };
  }
}
