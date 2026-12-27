/**
 * S447 [N4] — WebSocket transport + the NET chip. HAVOC BAY goes online.
 * Active only when game.net.mode === 'ws' (production build by default, or ?online / ?online=<ws url>).
 * URL: the `online` param value, else same-origin `/ws` with the scheme from location.protocol (ws:// on the LAN,
 * wss:// behind an HTTPS tunnel). Waits while the join screen is open. Reconnects with backoff 1-2-4-8-15 s.
 * Phones (iOS Safari) freeze sockets in the background: a heartbeat notices a dead socket within ~6 s, and coming
 * back to the tab (visibilitychange / pageshow) reconnects at once with the same device token and name, without
 * showing the join screen again.
 * DOM hook for the player UI: chip `#hb-net-chip` with class `hb-net-chip` + state class `is-online|is-wait|is-off`.
 */
import type { Game, System } from '../core/Game';
import type { Transport } from './Net';
import { NET_VERSION } from './protocol';
import { Outfits } from '../entities/Outfits';

const BACKOFF = [1, 2, 4, 8, 15];
const QUEUE_MAX = 20;
const DEAD_AFTER_MS = 6000; // no message for this long while "open" = the socket is dead (server pongs every 2 s)
const RESUME_STALE_MS = 2500; // coming back from the background with nothing heard for this long: reconnect now

export function wsUrl(): string {
  const v = new URLSearchParams(location.search).get('online');
  if (import.meta.env.DEV && v && /^wss?:\/\//.test(v)) return v;
  return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
}

/** http(s) base of the game server the socket talks to (for /api/*). */
export function apiBase(): string {
  return wsUrl().replace(/^ws/, 'http').replace(/\/ws\/?$/, '');
}

type ChipState = 'online' | 'wait' | 'off' | 'idle';

export class WsTransport implements System, Transport {
  onMessage: (d: ArrayBuffer | string) => void = () => undefined;
  private readonly game: Game;
  private readonly active: boolean = false;
  private readonly url: string = '';
  private ws: WebSocket | null = null;
  private state: 'idle' | 'connecting' | 'open' | 'waiting' | 'stopped' = 'idle';
  private attempt = 0;
  private retryAt = 0;
  private openedAt = 0;
  private connectAt = 0;
  private lastUpdate = 0;
  private lastRecv = 0;
  private reconnects = 0;
  private everJoined = false;
  private readonly queue: string[] = [];
  private chip: HTMLDivElement | null = null;
  private chipTimer = 0;
  private stopReason = '';

  constructor(game: Game) {
    (game as any).wsTransport = this;
    this.game = game;
    const net = (game as any).net;
    if (!net || net.mode !== 'ws') return;
    this.active = true;
    this.url = wsUrl();
    net.setTransport(this);
    net.on('welcome', (m: any) => {
      this.everJoined = true;
      if (typeof m?.name === 'string') (game as any).netName = m.name;
      try { localStorage.removeItem('hb.net.token'); } catch { /* private mode */ }
    });
    net.on('kick', (m: any) => this.onKick(String(m?.reason ?? ''), typeof m?.text === 'string' ? m.text.slice(0, 160) : ''));
    const resume = (): void => {
      if (document.visibilityState !== 'visible' || !this.everJoined || this.state === 'stopped') return;
      if (this.state === 'open' && performance.now() - this.lastRecv > RESUME_STALE_MS) this.drop('resume');
      else if (this.state === 'waiting') { this.retryAt = 0; }
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', () => { if (this.state === 'waiting') this.retryAt = 0; });
    this.buildChip();
  }

  get open(): boolean { return !!this.ws && this.ws.readyState === WebSocket.OPEN; }

  send(d: ArrayBuffer | string): void {
    if (!this.active) return;
    if (this.open) { try { this.ws!.send(d); } catch { /* closing */ } return; }
    if (typeof d === 'string' && !d.startsWith('{"t":"ping"') && !d.startsWith('{"t":"typing"')) {
      if (this.queue.length >= QUEUE_MAX) this.queue.shift();
      this.queue.push(d);
    }
  }

  close(): void { this.stop('closed'); }

  /** Connect now (the chip calls this when tapped while offline). */
  reconnectNow(): void {
    if (!this.active) return;
    if (this.state === 'stopped' && this.stopReason === 'banned') return;
    this.state = 'waiting';
    this.retryAt = 0;
  }

  private stop(reason: string): void {
    this.stopReason = reason;
    this.state = 'stopped';
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* gone */ } }
    (this.game as any).net?.reset?.();
  }

  private connect(): void {
    this.state = 'connecting';
    this.connectAt = performance.now();
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch { this.scheduleRetry(); return; }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.state = 'open';
      this.openedAt = this.lastRecv = performance.now();
      let name = 'guest';
      try { name = localStorage.getItem('hb.net.name') || 'guest'; } catch { /* private mode */ }
      let look: Record<string, unknown> = {};
      try { look = { ...(Outfits.look(Outfits.load()) as unknown as Record<string, unknown>), female: false }; } catch { /* default look */ }
      // adult: the join screen's 18+/Terms tick (the server refuses a hello without it). Returning players have hb.net.adult.
      let adult = !!(this.game as any).joinScreen?.adult;
      try { adult = adult || localStorage.getItem('hb.net.adult') === '1'; } catch { /* private mode */ }
      ws.send(JSON.stringify({ t: 'hello', v: NET_VERSION, name, look, adult }));
      for (const q of this.queue.splice(0)) ws.send(q);
      this.updateChip(true);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.lastRecv = performance.now();
      this.onMessage(e.data as ArrayBuffer | string);
    };
    ws.onerror = () => { /* onclose follows */ };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      (this.game as any).net?.reset?.();
      if (this.state === 'stopped') return;
      this.scheduleRetry();
    };
  }

  /** Treat the current socket as dead and reconnect right away. */
  private drop(why: string): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; try { ws.close(4002, why); } catch { /* gone */ } }
    (this.game as any).net?.reset?.();
    this.reconnects++;
    this.state = 'waiting';
    this.retryAt = 0;
    this.updateChip(true);
  }

  private scheduleRetry(delayS?: number): void {
    if (this.state === 'stopped') return;
    if (this.openedAt && performance.now() - this.openedAt > 30000) this.attempt = 0;
    const s = delayS ?? BACKOFF[Math.min(this.attempt, BACKOFF.length - 1)];
    this.attempt++;
    this.reconnects++;
    this.state = 'waiting';
    this.retryAt = performance.now() + s * 1000;
    this.updateChip(true);
  }

  private onKick(reason: string, text = ''): void {
    const toast = (big: string, small: string): void => { try { this.game.bus.emit('toast', { big, small }); } catch { /* hud optional */ } };
    if (reason === 'banned') { toast('REMOVED', 'You cannot join this city.'); this.stop('banned'); return; }
    if (reason === 'terms') {
      // The server needs the 18+/Terms tick: forget it, show the join screen again, connect once it is ticked.
      toast('ONE MORE STEP', text || 'Please confirm you are 18+ and accept the Terms to play online.');
      this.stop('terms');
      try { localStorage.removeItem('hb.net.adult'); } catch { /* private mode */ }
      const js = (this.game as any).joinScreen;
      if (js?.reopen) { try { js.reopen(); this.state = 'idle'; this.attempt = 0; } catch { /* stays offline; the chip reconnects */ } }
      return;
    }
    if (reason === 'replaced') { toast('OPENED ELSEWHERE', 'You joined from another tab or device. Tap the NET chip to come back.'); this.stop('replaced'); return; }
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(); } catch { /* gone */ } }
    (this.game as any).net?.reset?.();
    if (reason === 'full') { toast('CITY FULL', text || 'The city is full right now - try again in a minute.'); this.scheduleRetry(30); return; }
    if (reason === 'limit') { toast('TOO MANY CONNECTIONS', text || 'Close another tab and try again in a minute.'); this.scheduleRetry(30); return; }
    if (reason === 'restart') { toast('SERVER RESTARTING', 'Back in a few seconds'); this.scheduleRetry(2); return; }
    this.scheduleRetry();
  }

  update(dt: number): void {
    if (!this.active) return;
    const now = performance.now();
    // After a main-thread freeze (heavy load, a screenshot, the tab coming back) give queued messages 3 s to arrive
    // before calling the socket dead; a socket the server already dropped closes by itself and reconnects.
    if (now - this.lastUpdate > 1500 && this.state === 'open') this.lastRecv = Math.max(this.lastRecv, now - DEAD_AFTER_MS + 3000);
    this.lastUpdate = now;
    if (this.state === 'idle') {
      if ((this.game as any).joinScreen?.pending) { this.chipTimer -= dt; if (this.chipTimer <= 0) { this.chipTimer = 0.5; this.updateChip(); } return; }
      this.connect();
    } else if (this.state === 'waiting' && now >= this.retryAt) {
      if (document.visibilityState === 'visible') this.connect();
    } else if (this.state === 'open' && now - this.lastRecv > DEAD_AFTER_MS) {
      this.drop('heartbeat');
    } else if (this.state === 'connecting' && this.ws && now - this.connectAt > 8000) {
      // A connect attempt that hangs (phone switching networks) is abandoned after 8 s.
      const w = this.ws; this.ws = null; w.onclose = null; try { w.close(); } catch { /* gone */ }
      this.scheduleRetry();
    }
    this.chipTimer -= dt;
    if (this.chipTimer <= 0) { this.chipTimer = 0.5; this.updateChip(); }
  }

  // ---- NET chip --------------------------------------------------------------

  private buildChip(): void {
    const chip = document.createElement('div');
    chip.id = 'hb-net-chip';
    chip.className = 'hb-net-chip is-wait';
    chip.setAttribute('role', 'status');
    chip.addEventListener('click', () => { if (this.state !== 'open') this.reconnectNow(); });
    const style = document.createElement('style');
    style.id = 'hb-net-chip-style';
    style.textContent = '.hb-net-chip{position:fixed;z-index:40;top:calc(env(safe-area-inset-top,0px) + 6px);left:50%;transform:translateX(-50%);'
      + 'padding:3px 10px;border-radius:999px;font:600 13px/1.3 Rajdhani,system-ui,sans-serif;letter-spacing:.06em;color:#fff;'
      + 'background:rgba(4,10,18,.62);border:1px solid rgba(255,255,255,.18);pointer-events:auto;white-space:nowrap;user-select:none;-webkit-user-select:none}'
      + '.hb-net-chip::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:1px;background:currentColor}'
      + '.hb-net-chip.is-online{color:#7dff9a}.hb-net-chip.is-wait{color:#ffc14d}.hb-net-chip.is-off{color:#ff6b6b}.hb-net-chip.is-idle{display:none}';
    document.head.appendChild(style);
    document.body.appendChild(chip);
    this.chip = chip;
  }

  private chipText = '';
  private chipCls: ChipState | '' = '';
  private updateChip(_force = false): void {
    if (!this.chip) return;
    let cls: ChipState;
    let text: string;
    const net = (this.game as any).net;
    if (this.state === 'idle') { cls = 'idle'; text = ''; }
    else if (this.state === 'open' && this.everJoined) {
      const n = (net?.players?.size ?? 0) + 1;
      cls = 'online';
      text = `ONLINE · ${n} ${n === 1 ? 'player' : 'players'} · ${net?.debug?.().rttMs ?? 0} ms`;
    } else if (this.state === 'open' || this.state === 'connecting') { cls = 'wait'; text = 'CONNECTING…'; }
    else if (this.state === 'waiting') {
      cls = 'wait';
      const s = Math.max(0, Math.ceil((this.retryAt - performance.now()) / 1000));
      text = s > 0 ? `RECONNECTING in ${s} s` : 'RECONNECTING…';
    } else { cls = 'off'; text = this.stopReason === 'replaced' ? 'OFFLINE · tap to rejoin' : 'OFFLINE'; }
    if (cls !== this.chipCls) { this.chip.className = `hb-net-chip is-${cls}`; this.chipCls = cls; }
    if (text !== this.chipText) { this.chip.textContent = text; this.chipText = text; }
  }

  debug(): { active: boolean; visible: boolean; state: string; url: string; reconnects: number; queued: number } {
    return { active: this.active, visible: this.active && this.chipCls !== 'idle', state: this.state, url: this.url, reconnects: this.reconnects, queued: this.queue.length };
  }
}
