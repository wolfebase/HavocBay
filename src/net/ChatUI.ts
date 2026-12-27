/**
 * S423 [N7] — Chat: talk to the city.
 * DOM panel bottom-left, channels near / zone / venue / party / global (+ dm),
 * commands /w /e /mute /block /report /passive /help. Zero cost in net 'off'
 * mode: no DOM, no listener, update() returns immediately.
 * Input pattern copied from src/dev/Cheats.ts: one capture-phase window
 * keydown listener that owns the text buffer while open, so Input never
 * sees chat keys. All text is rendered with textContent (never innerHTML).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { EMOTES, LIMITS } from './protocol';
import type { Channel } from './protocol';
import type { Remote, SampleOut } from './Net';

const MAX_PER_CHANNEL = 100;
const VISIBLE_LINES = 8;
const FADE_AFTER_S = 10;
const BARK_DIST = 35;
const NS = 'online.social';
const HELP_TEXT = '/help /spawn /w <name> <text> /e <emote> /mute <name> /block <name> /report <name> /passive — Tab cycles channels';

const CHANNEL_COLORS: Record<string, string> = {
  near: '#ffffff',
  zone: '#2ee6c8',
  venue: '#ff4dd8',
  party: '#ffd24d',
  global: '#ff8a3d',
  dm: '#ff6bd6',
};
const CHANNEL_ORDER: Channel[] = ['near', 'zone', 'venue', 'party', 'global'];

interface ChatEntry { ch: string; name: string; text: string; system: boolean; seq: number; }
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
  private linesEl: HTMLDivElement | null = null;
  private headerEl: HTMLSpanElement | null = null;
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
    net.on?.('sys', (msg: any) => { if (typeof msg?.text === 'string') this.pushEntry(this.channel, '', msg.text.slice(0, 200), true); });
    net.on?.('welcome', (msg: any) => {
      this.names.clear();
      for (const p of msg?.players ?? []) if (typeof p?.id === 'number') this.names.set(p.id, String(p.name ?? ''));
      if (net.mode !== 'ws') return;
      if (this.welcomed) return; // a reconnect: the line is already there
      this.welcomed = true;
      const n = this.names.size;
      this.pushEntry(this.channel, '', n === 0 ? `you are in the city as ${msg?.name ?? 'you'} - nobody else yet` : `you are in the city as ${msg?.name ?? 'you'} - with ${[...this.names.values()].join(', ')}`, true);
    });
    net.on?.('join', (msg: any) => {
      if (typeof msg?.id !== 'number') return;
      this.names.set(msg.id, String(msg.name ?? ''));
      this.pushEntry(this.channel, '', `${msg.name ?? 'someone'} joined the city`, true);
    });
    net.on?.('leave', (msg: any) => {
      const name = this.names.get(msg?.id);
      if (name === undefined) return;
      this.names.delete(msg.id);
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
    const header = document.createElement('div');
    header.id = 'hb-chat-header';
    const headerText = document.createElement('span');
    headerText.id = 'hb-chat-channel';
    const hint = document.createElement('span');
    hint.id = 'hb-chat-hint';
    hint.textContent = 'Enter / Esc';
    header.append(headerText, hint);
    const lines = document.createElement('div');
    lines.id = 'hb-chat-lines';
    const row = document.createElement('div');
    row.id = 'hb-chat-row';
    const prompt = document.createElement('span');
    prompt.id = 'hb-chat-prompt';
    prompt.textContent = '>';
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
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); e.stopPropagation(); this.buffer = input.value; this.submit(); this.setOpen(false); }
    });
    input.addEventListener('blur', () => {
      // Tapping the game on a phone closes chat (keeps a typed draft out of the way of the controls).
      if (this.open && (document.body.classList.contains('hb-touch') || navigator.maxTouchPoints > 0)) setTimeout(() => { if (this.open && document.activeElement !== input) this.setOpen(false); }, 150);
    });
    row.append(prompt, input);
    root.append(header, lines, row);
    host.appendChild(root);
    const style = document.createElement('style');
    style.textContent = [
      '#hb-chat{position:absolute;left:16px;bottom:16px;width:420px;max-width:calc(100vw - 32px);z-index:30;',
      'pointer-events:none;background:rgba(4,8,12,.78);border:1px solid rgba(255,255,255,.16);border-radius:10px;',
      'padding:8px 10px;font-family:Rajdhani,system-ui,sans-serif;color:#fff;transition:opacity .4s ease}',
      '#hb-chat-header{display:flex;justify-content:space-between;font-size:13px;letter-spacing:.12em;margin-bottom:4px}',
      '#hb-chat-channel{font-weight:700}#hb-chat-hint{opacity:.55}',
      '#hb-chat-lines{display:flex;flex-direction:column;gap:1px;height:8.8em;overflow:hidden}',
      '#hb-chat-lines:empty{display:none}',
      '.hb-chat-line{font-size:17px;line-height:1.1em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#hb-chat-row{display:none;gap:8px;border-top:1px solid rgba(255,255,255,.14);padding-top:6px;margin-top:6px;font-size:17px}',
      '#hb-chat.open #hb-chat-row{display:flex}',
      '#hb-chat-input{flex:1;min-width:0;min-height:32px;background:transparent;border:0;outline:0;color:#fff;font:inherit;font-size:16px;caret-color:#ffd25a;pointer-events:auto}',
      '#hb-chat-input::placeholder{color:rgba(255,255,255,.4)}',
    ].join('');
    document.head.appendChild(style);
    this.root = root;
    this.linesEl = lines;
    this.headerEl = headerText;
    this.inputEl = input;
    root.style.opacity = '0.25';
    this.refreshHeader();
    this.renderLines();
  }

  private refreshHeader(): void {
    if (!this.headerEl) return;
    this.headerEl.textContent = this.channel.toUpperCase();
    this.headerEl.style.color = CHANNEL_COLORS[this.channel] ?? '#ffffff';
  }

  private renderLines(): void {
    if (!this.linesEl) return;
    // One combined feed (every channel, newest last); Tab only changes the channel you SEND on.
    const shown = this.all.slice(-VISIBLE_LINES);
    while (this.linesEl.children.length > shown.length) this.linesEl.lastElementChild!.remove();
    while (this.linesEl.children.length < shown.length) {
      const div = document.createElement('div');
      div.className = 'hb-chat-line';
      this.linesEl.appendChild(div);
    }
    for (let i = 0; i < shown.length; i++) {
      const div = this.linesEl.children[i] as HTMLDivElement;
      const e = shown[i];
      const text = e.system ? e.text : e.ch === 'global' ? `${e.name}: ${e.text}` : `[${e.ch.toUpperCase()}] ${e.name}: ${e.text}`;
      if (div.textContent !== text) div.textContent = text;
      div.style.color = e.system ? '#9aa3ad' : (CHANNEL_COLORS[e.ch] ?? '#ffffff');
    }
  }

  private pushEntry(ch: string, name: string, text: string, system: boolean): void {
    const arr = this.history.get(ch) ?? [];
    arr.push({ ch, name, text, system, seq: this.seq++ });
    while (arr.length > MAX_PER_CHANNEL) arr.shift();
    this.history.set(ch, arr);
    this.all.push(arr[arr.length - 1]);
    while (this.all.length > MAX_PER_CHANNEL) this.all.shift();
    this.wake();
    this.renderLines();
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
    this.pushEntry(ch, name, text.slice(0, LIMITS.CHAT_MAX), false);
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
    if (open) {
      this.wake();
      this.buffer = prefill;
      this.histIdx = -1;
      document.exitPointerLock?.();
      try { (this.game.input as any).keys?.clear?.(); } catch { /* input shape varies */ }
      this.syncInput();
      this.inputEl?.focus();
    } else {
      this.buffer = '';
      this.syncInput();
      this.inputEl?.blur();
    }
  }

  private syncInput(): void {
    if (this.inputEl && this.inputEl.value !== this.buffer) this.inputEl.value = this.buffer;
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.active) return;
    const t = e.target as HTMLElement | null;
    const foreignField = !!t && t !== this.inputEl && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (!this.open) {
      if (e.repeat || foreignField) return; // another text field (join screen, touch chat bar) owns this key
      if (e.code === 'Enter' || e.key === 'Enter' || e.code === 'Slash') {
        if (!this.canOpen()) return;
        e.preventDefault(); e.stopPropagation();
        this.setOpen(true, e.code === 'Slash' ? '/' : '');
      }
      return;
    }
    e.stopPropagation(); // the game's Input never sees keys while chat is open
    const isEnter = e.code === 'Enter' || e.key === 'Enter' || e.keyCode === 13;
    if (isEnter || ['Escape', 'Tab', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    if (this.inputEl && document.activeElement !== this.inputEl && !isEnter && e.code !== 'Escape') this.inputEl.focus();
    if (isEnter) { if (this.inputEl) this.buffer = this.inputEl.value; this.submit(); this.setOpen(false); return; }
    switch (e.code) {
      case 'Escape': this.setOpen(false); return;
      case 'Tab': this.cycleChannel(e.shiftKey ? -1 : 1); return;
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
    const now = performance.now();
    if (now - this.typingSent < 2500) return;
    this.typingSent = now;
    (this.game as any).net?.sendJson?.({ t: 'typing' });
  }

  private cycleChannel(dir: number): void {
    let idx = CHANNEL_ORDER.indexOf(this.channel);
    if (idx < 0) idx = 0;
    for (let steps = 0; steps < CHANNEL_ORDER.length; steps++) {
      idx = (idx + dir + CHANNEL_ORDER.length) % CHANNEL_ORDER.length;
      const next = CHANNEL_ORDER[idx];
      if (next === 'venue' && !(this.game as any).venues?.current) continue;
      this.channel = next;
      this.refreshHeader();
      this.renderLines();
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
    this.sentHistory.unshift(raw);
    this.sentHistory.length = Math.min(this.sentHistory.length, 20);
    this.histIdx = -1;
    if (raw.startsWith('/')) this.runCommand(raw.slice(1));
    else this.sendChat(this.channel, raw);
  }

  private sendChat(ch: Channel, text: string, extra?: Record<string, unknown>): void {
    const net = (this.game as any).net as { sendJson?: (o: Record<string, unknown>) => void } | undefined;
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
        const [target, ...words] = rest;
        if (!target || words.length === 0) { this.pushEntry(this.channel, '', 'usage: /w <name> <text>', true); return; }
        const player = this.findPlayer(target);
        if (!player) { this.pushEntry(this.channel, '', `no player named ${target}`, true); return; }
        this.sendChat('dm', words.join(' '), { to: player.id });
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
      case 'mute': {
        if (!rest[0]) { this.pushEntry(this.channel, '', 'usage: /mute <name>', true); return; }
        this.muted.add(rest[0].toLowerCase());
        this.saveList('muted', this.muted);
        this.pushEntry(this.channel, '', `muted ${rest[0]}`, true);
        return;
      }
      case 'block': {
        if (!rest[0]) { this.pushEntry(this.channel, '', 'usage: /block <name>', true); return; }
        this.blocked.add(rest[0].toLowerCase());
        this.saveList('blocked', this.blocked);
        const player = this.findPlayer(rest[0]);
        if (player) {
          ((this.game as any).net.blocked ??= new Set<number>()).add(player.id);
          (this.game as any).net?.sendJson?.({ t: 'block', id: player.id, on: true });
        }
        this.pushEntry(this.channel, '', `blocked ${rest[0]}`, true);
        return;
      }
      case 'report': {
        if (!rest[0]) { this.pushEntry(this.channel, '', 'usage: /report <name>', true); return; }
        const player = this.findPlayer(rest[0]);
        if (!player) { this.pushEntry(this.channel, '', `no player named ${rest[0]}`, true); return; }
        (this.game as any).net?.sendJson?.({ t: 'report', id: player.id, reason: rest.slice(1).join(' ') || 'other', ctx: this.recent(40) });
        this.pushEntry(this.channel, '', `report sent for ${rest[0]}`, true);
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
      if (this.root) this.root.style.opacity = '0.25';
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
