/**
 * City, proximity, party and direct chat. Shared input for touch and desktop.
 * Channel buttons set the audience. A mixed feed keeps incoming direct messages visible.
 * Input pattern copied from src/dev/Cheats.ts: one capture-phase window
 * keydown listener that owns the text buffer while open, so Input never
 * sees chat keys. All text is rendered with textContent (never innerHTML).
 */
import * as THREE from 'three';
import { ChatPanel, type ChatEntry } from './ChatPanel';
import type { Game, System } from '../core/Game';
import { EMOTES, LIMITS } from './protocol';
import type { Channel } from './protocol';
import type { Remote, SampleOut } from './Net';

const MAX_PER_CHANNEL = 100;
const FADE_AFTER_S = 10;
const BARK_DIST = 35;
const NS = 'online.social';
const HELP_TEXT = 'People for messages, mute, block or report · /spawn · /w <name> <text> · /e <emote> · /call <text> · /passive';
const CHANNEL_ORDER: Channel[] = ['global', 'near', 'zone', 'party'];
interface Peer { id: number; name: string }
interface ProfileApi {
  get?: <T>(ns: string, key: string, def: T) => T;
  set?: (ns: string, key: string, value: unknown) => boolean;
}

export class ChatUI implements System {
  private readonly game: Game;
  private active = false;
  private open = false;
  private channel: Channel = 'near';
  private buffer = '';
  private faded = true;
  private fadeTimer = 0;
  private seq = 0;
  private readonly history = new Map<string, ChatEntry[]>();
  private readonly sentHistory: string[] = [];
  private readonly all: ChatEntry[] = [];
  private histIdx = -1;
  private passive = false;
  private readonly muted = new Set<string>(); // lower-cased names
  private readonly blocked = new Set<string>(); // lower-cased names
  private root: HTMLDivElement | null = null;
  private panel?: ChatPanel;
  private target?: Peer;
  private inputEl: HTMLInputElement | null = null;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly names = new Map<number, string>(); // id -> name, so 'left the city' lines can name people
  private welcomed = false;
  private typingSent = 0;

  constructor(game: Game) {
    (game as any).chat = this;
    this.game = game;
    const net = (game as any).net as { mode?: string; on?: (type: string, fn: (msg: any) => void) => void } | undefined;
    if (!net || net.mode === 'off') return;
    this.active = true;
    // Online, the default channel is GLOBAL: friends always get each other's lines, wherever they are in the city.
    if (net.mode === 'ws') this.channel = 'global';
    this.loadSocial();
    this.buildDom();
    net.on?.('chat', (msg: any) => this.onIncoming(msg));
    net.on?.('sys', (msg: any) => {
      if (typeof msg?.text === 'string') this.pushEntry(this.channel, '', msg.text.slice(0, 200), true);
      if (msg.notice === 'report' && !this.open) this.game.hud.toast('REPORT', msg.text);
    });
    net.on?.('welcome', (msg: any) => {
      this.names.clear();
      this.endDirect();
      (this.game as any).net.blocked?.clear?.();
      for (const p of msg?.players ?? []) if (typeof p?.id === 'number') this.names.set(p.id, String(p.name ?? ''));
      this.panel?.roster();
      if (net.mode !== 'ws') return;
      if (this.welcomed) return; // a reconnect: the line is already there
      this.welcomed = true;
      const n = this.names.size;
      this.pushEntry(this.channel, '', 'Joined as ' + (msg?.name ?? 'you') + (n ? ' · ' + (n + 1) + ' in the city' : ' · First in the city'), true);
    });
    net.on?.('join', (msg: any) => {
      if (typeof msg?.id !== 'number') return;
      this.names.set(msg.id, String(msg.name ?? ''));
      this.panel?.roster();
      this.pushEntry(this.channel, '', `${msg.name ?? 'someone'} joined the city`, true);
    });
    net.on?.('leave', (msg: any) => {
      const name = this.names.get(msg?.id);
      if (name === undefined) return;
      this.names.delete(msg.id);
      if (this.target?.id === msg.id) this.endDirect();
      this.panel?.roster();
      this.pushEntry(this.channel, '', `${name} left`, true);
    });
    window.addEventListener('keydown', (e) => this.onKey(e), true);
  }

  // ---- public API (touch CHAT button, other systems) ------------------------

  get isOpen(): boolean { return this.open; }
  /** Opens the chat line and focuses it (call it straight from a tap handler so phones show the keyboard). */
  openChat(prefill = ''): void { this.setOpen(true, prefill); }
  closeChat(): void { this.setOpen(false); }
  toggle(): void { this.setOpen(!this.open); }
  /** Sends one line exactly like typing it + Enter (so /commands work). */
  sendText(raw: string): void {
    if (!this.active) return;
    this.buffer = String(raw ?? '').slice(0, LIMITS.CHAT_MAX);
    this.submit();
  }

  // ---- persistence -------------------------------------------------------

  private profile(): ProfileApi | undefined {
    return (this.game as any).profile as ProfileApi | undefined;
  }

  private loadSocial(): void {
    const p = this.profile();
    try {
      const muted = p?.get?.<string[]>(NS, 'muted', []);
      if (Array.isArray(muted)) for (const n of muted) if (typeof n === 'string') this.muted.add(n.toLowerCase());
      const blocked = p?.get?.<string[]>(NS, 'blocked', []);
      if (Array.isArray(blocked)) for (const n of blocked) if (typeof n === 'string') this.blocked.add(n.toLowerCase());
      this.passive = p?.get?.<boolean>(NS, 'passive', false) === true;
    } catch { /* profile optional */ }
  }

  private saveList(key: 'muted' | 'blocked', set: Set<string>): void {
    try { this.profile()?.set?.(NS, key, [...set]); } catch { /* ignore */ }
  }

  // ---- DOM ---------------------------------------------------------------

  private buildDom(): void {
    const host = document.getElementById('ui') ?? document.body;
    const root = document.createElement('div');
    root.id = 'hb-chat';
    const lines = document.createElement('div');
    lines.id = 'hb-chat-lines';
    const input = document.createElement('input');
    input.id = 'hb-chat-input';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Chat message');
    input.maxLength = LIMITS.CHAT_MAX;
    input.setAttribute('enterkeyhint', 'send');
    input.setAttribute('autocapitalize', 'sentences');
    input.placeholder = 'say something';
    // The <input> owns the text (phone keyboards send no usable keydown keys); the buffer mirrors it.
    input.addEventListener('input', () => { this.buffer = input.value.slice(0, LIMITS.CHAT_MAX); this.sendTyping(); });
    root.addEventListener('keydown',e=>e.stopPropagation());
    host.appendChild(root);
    this.root = root;
    this.inputEl = input;
    this.panel = new ChatPanel(root,lines,input,{
      open: () => this.openChat(), close: () => this.closeChat(),
      send: () => { this.buffer = input.value; this.submit(); },
      channel: ch => this.switchChannel(ch),
      players: () => this.names,
      social: () => (this.game as any).social,
      direct: peer => this.direct(peer),
      muted: p => this.muted.has(p.name.toLowerCase()),
      blocked: p => this.isBlocked(p),
      choose: (p,op) => this.action(p,op),
    });
    this.refreshHeader();
  }

  refreshRoster(): void { this.panel?.roster(); }
  partyInvite(name: string): void {
    this.pushEntry('party','','Party invite from ' + name + ' · Open People to join within 60 s.',true);
    this.refreshRoster();
  }
  isHidden(id: number, name: string): boolean {
    return this.muted.has(name.toLowerCase()) || this.isBlocked({id,name});
  }

  isBlocked(p: Peer): boolean {
    return !!(this.game as any).net?.blocked?.has(p.id) || this.blocked.has(p.name.toLowerCase());
  }

  private action(p: Peer, op: 'mute' | 'block' | 'report'): void {
    const client = this.findPlayer(p.name);
    if (!client || client.id !== p.id) { this.pushEntry(this.channel,'','That player left the city.',true); return; }
    if (op === 'report') {
      (this.game as any).net?.sendJson?.({ t:'report', id:p.id, targetName:p.name, reason:'other' });
    } else {
      (this.game as any).playerMenu?.chatAction?.(p.id,op);
      if (this.target?.id === p.id) this.endDirect();
    }
    this.panel?.roster();
  }

  direct(p: Peer): void {
    if (this.isBlocked(p) || this.names.get(p.id) !== p.name) return;
    if (!this.open) this.openChat();
    this.target = p;
    this.buffer = ''; this.syncInput(); this.refreshHeader();
  }

  private endDirect(): void {
    if (!this.target) return;
    this.target = undefined;
    this.buffer = ''; this.syncInput(); this.refreshHeader();
  }

  private refreshHeader(): void { this.panel?.channel(this.channel,this.target); }

  private pushEntry(ch: string, name: string, text: string, system: boolean, id?: number, to?: string): void {
    const arr = this.history.get(ch) ?? [];
    const at = new Date().toTimeString().slice(0,5);
    const mine = typeof id === 'number' && id === (this.game as any).net?.localId;
    const e = { ch, name, text, system, seq:this.seq++, mine, id, at, to };
    arr.push(e);
    while (arr.length > MAX_PER_CHANNEL) arr.shift();
    this.history.set(ch,arr);
    this.all.push(e);
    if (this.all.length > MAX_PER_CHANNEL) this.all.shift();
    this.wake();
    this.panel?.append(e);
  }

  private wake(): void {
    this.fadeTimer = 0;
    if (this.faded) { this.faded = false; if (this.root) this.root.style.opacity = '1'; }
  }

  // ---- incoming ----------------------------------------------------------

  private onIncoming(msg: any): void {
    if (!this.active) return;
    const text = typeof msg?.text === 'string' ? msg.text : '';
    if (!text) return;
    const name = typeof msg?.name === 'string' && msg.name ? msg.name : '???';
    const ch = typeof msg?.ch === 'string' ? msg.ch : 'near';
    const lower = name.toLowerCase();
    if (this.muted.has(lower) || this.blocked.has(lower)) return;
    if (typeof msg?.id === 'number' && ((this.game as any).net?.blocked as Set<number> | undefined)?.has(msg.id)) return;
    // A DM shows in the combined feed (pink) but never moves you off the channel you were talking on.
    this.pushEntry(ch, name, text.slice(0, LIMITS.CHAT_MAX), false, msg.id, msg.toName);
    this.maybeBark(msg, name, text);
  }

  private maybeBark(msg: any, name: string, text: string): void {
    if (msg?.ch !== 'near' || typeof msg?.id !== 'number') return;
    const net = (this.game as any).net as any;
    if (!net || msg.id === net.localId || typeof net.sample !== 'function') return;
    const player = this.game.player;
    if (!player) return;
    if (!net.sample(msg.id, net.serverNow() - 100, this.sample)) return;
    const dx = this.sample.x - player.position.x;
    const dz = this.sample.z - player.position.z;
    if (dx * dx + dz * dz > BARK_DIST * BARK_DIST) return;
    this.game.bus.emit('bark', { text: `${name}: ${text}`, position: new THREE.Vector3(this.sample.x, this.sample.y + 2.1, this.sample.z), kind: 'chat' });
  }

  // ---- input -------------------------------------------------------------

  private canOpen(): boolean {
    const net = (this.game as any).net as { mode?: string } | undefined;
    if (!net || net.mode === 'off') return false;
    return document.getElementById('ui')?.dataset.mode === 'play';
  }

  private setOpen(open: boolean, prefill = ''): void {
    if (open && !this.canOpen()) return;
    this.open = open;
    if (this.root) this.root.classList.toggle('open', open);
    this.panel?.setOpen(open);
    if (open) {
      this.wake();
      if (prefill) this.buffer = prefill;
      this.histIdx = -1;
      document.exitPointerLock?.();
      try { (this.game.input as any).keys?.clear?.(); } catch { /* input shape varies */ }
      this.syncInput();
      this.inputEl?.focus();
    } else {
      this.inputEl?.blur();
      if (window.scrollY) window.scrollTo(0,0);
    }
  }

  private syncInput(): void {
    if (this.inputEl && this.inputEl.value !== this.buffer) this.inputEl.value = this.buffer;
    this.panel?.reflect();
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.active) return;
    const t = e.target as HTMLElement | null;
    const foreignField = !!t && t !== this.inputEl && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (!this.open) {
      if (e.repeat || foreignField) return; // another text field (join screen, touch chat bar) owns this key
      if (e.code === 'Enter' || e.key === 'Enter' || e.code === 'Slash') {
        if (!this.canOpen()) return;
        e.preventDefault(); e.stopImmediatePropagation();
        this.setOpen(true, e.code === 'Slash' ? '/' : '');
      }
      return;
    }
    if (foreignField || e.isComposing || e.keyCode === 229) return;
    if (e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.closeChat(); return; }
    if (e.code === 'Tab' && this.root) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.ctrlKey) { this.cycleChannel(e.shiftKey ? -1 : 1); return; }
      const controls = [...this.root.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')].filter(el=>el.offsetWidth);
      const i = t ? controls.indexOf(t) : -1;
      controls[(i + (e.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      return;
    }
    if (t?.tagName === 'BUTTON' || t?.id === 'hb-chat-lines') return;
    e.stopImmediatePropagation(); // keep chat shortcuts out of gameplay
    const isEnter = e.code === 'Enter' || e.key === 'Enter' || e.keyCode === 13;
    if (isEnter || ['Escape', 'Tab', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    if (this.root?.classList.contains('browsing')) return;
    if (this.inputEl && document.activeElement !== this.inputEl && !isEnter) this.inputEl.focus();
    if (isEnter) { if (this.inputEl) this.buffer = this.inputEl.value; this.submit(); return; }
    switch (e.code) {
      case 'ArrowUp': {
        if (this.histIdx < this.sentHistory.length - 1) { this.histIdx++; this.buffer = this.sentHistory[this.histIdx]; this.syncInput(); }
        return;
      }
      case 'ArrowDown': {
        if (this.histIdx > 0) { this.histIdx--; this.buffer = this.sentHistory[this.histIdx]; this.syncInput(); }
        else { this.histIdx = -1; this.buffer = ''; this.syncInput(); }
        return;
      }
      default: break; // printable keys and Backspace: the focused <input> edits itself (its 'input' event mirrors it)
    }
  }

  private sendTyping(): void {
    if (this.channel !== 'near' || this.target) return;
    const now = performance.now();
    if (now - this.typingSent < 2500) return;
    this.typingSent = now;
    (this.game as any).net?.sendJson?.({ t: 'typing' });
  }

  private switchChannel(ch: Channel): void {
    // A private draft should never be carried over into a broader audience.
    this.endDirect();
    if (this.channel !== ch && this.channel !== 'global') { this.buffer = ''; this.syncInput(); }
    this.channel = ch;
    this.refreshHeader();
  }

  private cycleChannel(dir: number): void {
    let idx = CHANNEL_ORDER.indexOf(this.channel);
    if (idx < 0) idx = 0;
    for (let steps = 0; steps < CHANNEL_ORDER.length; steps++) {
      idx = (idx + dir + CHANNEL_ORDER.length) % CHANNEL_ORDER.length;
      const next = CHANNEL_ORDER[idx];
      if (next === 'venue' && !(this.game as any).venues?.current) continue;
      this.switchChannel(next);
      this.wake();
      return;
    }
  }

  // ---- sending / commands -------------------------------------------------

  private submit(): void {
    const raw = this.buffer.trim();
    this.buffer = '';
    this.syncInput();
    if (!raw) return;
    if (!this.target && this.channel === 'global' && !/^\/w\s/i.test(raw)) {
      this.sentHistory.unshift(raw);
      this.sentHistory.length = Math.min(this.sentHistory.length, 20);
    }
    this.histIdx = -1;
    if (raw.startsWith('/')) this.runCommand(raw.slice(1));
    else if (this.target) this.sendChat('dm',raw,{to:this.target.id,targetName:this.target.name});
    else this.sendChat(this.channel, raw);
  }

  private sendChat(ch: Channel, text: string, extra?: Record<string, unknown>): void {
    const net = (this.game as any).net as { sendJson?: (o: Record<string, unknown>) => void } | undefined;
    if ((net as any)?.mode === 'ws' && !(net as any)?.online) { this.pushEntry(ch,'','Offline. Reconnect to send messages.',true); return; }
    net?.sendJson?.({ t: 'chat', ch, text: text.slice(0, LIMITS.CHAT_MAX), ...extra });
  }

  private findPlayer(name: string): Remote | undefined {
    const net = (this.game as any).net as { players?: Map<number, Remote> } | undefined;
    if (!net?.players) return undefined;
    const want = name.toLowerCase();
    for (const p of net.players.values()) if (p.name?.toLowerCase() === want) return p;
    return undefined;
  }

  private runCommand(body: string): void {
    const [cmd, ...rest] = body.split(/\s+/);
    const arg = rest.join(' ');
    const lower = (cmd ?? '').toLowerCase();
    switch (lower) {
      case 'call': {
        const zone = (this.game as any).zoneCallouts;
        if (zone) zone.call(arg); else this.sendChat('zone',arg);
        return;
      }
      case 'spawn': {
        const ss = (this.game as any).sharedSpawn;
        if (!ss?.toCorner) { this.pushEntry(this.channel, '', 'spawn is not available', true); return; }
        const msg = ss.toCorner();
        if (typeof msg === 'string' && msg) this.pushEntry(this.channel, '', msg, true);
        return;
      }
      case 'help':
      case '?':
        this.pushEntry(this.channel, '', HELP_TEXT, true);
        return;
      case 'w': {
        const quoted = /^"([^"]+)"\s+(.+)$/.exec(arg);
        const matches = quoted ? [quoted[1]] : [...this.names.values()].filter(name =>
          arg.toLowerCase().startsWith(name.toLowerCase() + ' '));
        const player = matches.length === 1 ? this.findPlayer(matches[0]) : null;
        if (!player) {
          this.pushEntry(this.channel,'','Choose a player in People or use /w "Full Name" message.',true);
          return;
        }
        const text = quoted ? quoted[2] : arg.slice(player.name.length + 1);
        this.sendChat('dm', text, { to: player.id, targetName: player.name });
        return;
      }
      case 'e': {
        const emote = rest[0]?.toLowerCase();
        const idx = emote ? EMOTES.indexOf(emote as (typeof EMOTES)[number]) : -1;
        if (idx < 0) { this.pushEntry(this.channel, '', `unknown emote — try: ${EMOTES.join(' ')}`, true); return; }
        try { (this.game as any).emotes?.play?.(emote); } catch { /* emotes not built yet */ }
        (this.game as any).net?.sendJson?.({ t: 'emote', id: idx });
        this.pushEntry(this.channel, '', `*${emote}*`, true);
        return;
      }
      case 'mute':
      case 'block':
      case 'report': {
        const player = this.findPlayer(arg);
        if (!player) { this.pushEntry(this.channel,'','Use People to choose a player in this city.',true); return; }
        this.action(player,lower);
        return;
      }
      case 'passive': {
        this.passive = !this.passive;
        try { this.profile()?.set?.(NS, 'passive', this.passive); } catch { /* ignore */ }
        (this.game as any).net?.sendJson?.({ t: 'passive', on: this.passive });
        this.pushEntry(this.channel, '', `passive mode ${this.passive ? 'ON' : 'OFF'}`, true);
        return;
      }
      default:
        this.pushEntry(this.channel, '', 'unknown command — type /help', true);
    }
    void arg;
  }

  /** Last n rendered lines across all channels, oldest first. For /report context. */
  recent(n: number): string[] {
    const all: ChatEntry[] = [];
    for (const arr of this.history.values()) all.push(...arr);
    all.sort((a, b) => a.seq - b.seq);
    return all.slice(-Math.max(0, n)).map((e) => e.system ? e.text : `[${e.ch.toUpperCase()}] ${e.name}: ${e.text}`);
  }

  update(dt: number): void {
    if (!this.active || this.open || this.faded) return;
    this.fadeTimer += dt;
    if (this.fadeTimer >= FADE_AFTER_S) {
      this.faded = true;
      this.panel?.fade();
    }
  }

  debug(): { active: boolean; visible: boolean; open: boolean; channel: string; lines: number } {
    return {
      active: this.active,
      visible: this.active && !!this.root,
      open: this.open,
      channel: this.channel,
      lines: this.history.get(this.channel)?.length ?? 0,
    };
  }
}
