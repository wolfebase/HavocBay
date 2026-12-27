// Play-HUD full-screen states: the start card, the death / busted card with a respawn countdown, and the
// "connection lost - reconnecting" banner. DOM only; writes happen on state changes (the countdown once a second).
import type { Game } from '../../core/Game';
import { IS_TOUCH } from '../../core/Tier';

export class PlayOverlays {
  readonly els: HTMLElement[];
  private title: HTMLDivElement;
  private titleSub: HTMLElement;
  private dead: HTMLDivElement;
  private deadHead: HTMLElement;
  private deadCause: HTMLElement;
  private deadBar: HTMLElement;
  private conn: HTMLDivElement;
  private connText: HTMLElement;
  private deadT = -1;
  private wasDead = false;
  private connShown = false;
  private connMsg = '';
  private titleSubText = '';

  constructor(private game: Game) {
    this.title = document.createElement('div');
    this.title.id = 'hb-title';
    this.title.innerHTML = `<div class="hb-title-in">
      <div class="hb-wordmark"><span>HAVOC</span><span>BAY</span></div>
      <div class="hb-title-tag">Open-world crime sandbox</div>
      <div class="hb-title-cta">${IS_TOUCH ? 'Tap to play' : 'Click to play'}</div>
      <div class="hb-title-sub"></div></div>`;
    this.titleSub = this.title.querySelector('.hb-title-sub')!;
    this.dead = document.createElement('div');
    this.dead.id = 'hb-dead';
    this.dead.innerHTML = `<div class="hb-dead-in"><div class="hb-dead-head"></div><div class="hb-dead-cause"></div><div class="hb-dead-bar"><i></i></div><div class="hb-dead-sub">Respawning</div></div>`;
    this.deadHead = this.dead.querySelector('.hb-dead-head')!;
    this.deadCause = this.dead.querySelector('.hb-dead-cause')!;
    this.deadBar = this.dead.querySelector('.hb-dead-bar i')!;
    this.conn = document.createElement('div');
    this.conn.id = 'hb-conn';
    this.conn.setAttribute('role', 'status');
    this.conn.innerHTML = `<i class="hb-spin"></i><span></span>`;
    this.connText = this.conn.querySelector('span')!;
    this.conn.addEventListener('click', () => { const t = (this.game as any).wsTransport; try { t?.reconnectNow?.(); } catch { /* */ } });
    this.els = [this.title, this.dead, this.conn];
  }

  hideTitle() {
    this.title.classList.add('gone');
    setTimeout(() => { this.title.style.display = 'none'; }, 700);
  }

  died(cause: string) {
    const busted = cause === 'busted';
    this.deadHead.textContent = busted ? 'Busted' : 'Wrecked';
    this.deadCause.textContent = busted ? 'The cops got you' : cause ? cause.charAt(0).toUpperCase() + cause.slice(1) : '';
    this.dead.classList.toggle('busted', busted);
    this.deadT = 0;
    // restart the bar animation (Lifecycle respawns after 5 s real time)
    this.deadBar.style.animation = 'none'; void this.deadBar.offsetWidth; this.deadBar.style.animation = '';
  }

  update(dt: number) {
    const d = this.game.dead;
    if (d !== this.wasDead) { this.wasDead = d; this.dead.classList.toggle('on', d); if (!d) this.deadT = -1; }
    if (d && this.deadT >= 0) this.deadT += dt;
  }

  /** 4 Hz: title sub line (who is online) and the connection banner. */
  slowTick() {
    const g = this.game as any;
    const net = g.net;
    if (!g.started) {
      const n = net?.online ? (net.players?.size ?? 0) + 1 : 0;
      const s = net?.mode === 'ws' ? (n ? `${n} ${n === 1 ? 'player' : 'players'} in the city` : 'Connecting…') : '';
      if (s !== this.titleSubText) { this.titleSubText = s; this.titleSub.textContent = s; }
    }
    const t = g.wsTransport;
    let msg = '';
    if (t && net?.mode === 'ws' && t.everJoined && t.state !== 'open' && t.state !== 'idle') {
      if (t.state === 'waiting') {
        const s = Math.max(0, Math.ceil(((t.retryAt ?? 0) - performance.now()) / 1000));
        msg = s > 0 ? `Connection lost · reconnecting in ${s} s` : 'Connection lost · reconnecting…';
      } else if (t.state === 'connecting') msg = 'Connection lost · reconnecting…';
      else msg = 'Offline · tap to reconnect';
    }
    if (msg !== this.connMsg) { this.connMsg = msg; this.connText.textContent = msg; }
    const show = !!msg;
    if (show !== this.connShown) { this.connShown = show; this.conn.classList.toggle('on', show); }
  }
}
