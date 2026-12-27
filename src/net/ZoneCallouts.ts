/**
 * S491 [N27] — Zone callouts: shout to the district, text only.
 * `/call <text>` (max 60 chars, 10 s cooldown) broadcasts on the existing
 * `zone` chat channel (docs/MULTIPLAYER.md 7.2; channel verified in
 * ChatUI.ts: CHANNEL_ORDER includes 'zone', 600 m in Net.ts) and pops a gold
 * speech bubble above the caller for 6 s. Callouts are blocked inside a
 * safe zone (venue via game.venues.isSafeZone, or 60 m of the spawn corner).
 * In loopback mode 2 echo bots answer with one of 10 canned original lines
 * after 3-6 s. Client-only: in net 'off' mode no DOM, no listener, no work.
 * Perf: DOM bubble pool of at most 4, zero 3D draws, update() only expires
 * bubbles / pending bot replies.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { SPAWN_CENTRE } from './SharedSpawn';
import type { SampleOut } from './Net';

const COOLDOWN_S = 10;
const MAX_LEN = 60;
const BUBBLE_S = 6;
const POOL = 4;
const SPAWN_SAFE_R = 60;
const BOT_REPLY_MIN = 3;
const BOT_REPLY_MAX = 6;
const BOT_REPLY_COUNT = 2;

const BOT_LINES = [
  'Copy that, heading your way.',
  'On it — keep clear of the kerb.',
  'Heard you loud and clear, district.',
  'Rushing there now, watch for my lights.',
  'Noted. I will meet you at the next corner.',
  'Good call — someone needs to check that out.',
  'You calling it in? I am backing you up.',
  'Seen it from here. Moving now.',
  'Roger that — staying out of trouble till then.',
  'Got it. Eyes on the district, watch for me.',
];

interface Bubble {
  el: HTMLDivElement;
  /** -1 = free, -2 = the local player, >=0 = remote player id. */
  speaker: number;
  name: string;
  born: number; // performance.now() ms
  shown: boolean;
  left: number; top: number; opacity: number;
}

interface PendingReply { botId: number; name: string; due: number; }

export class ZoneCallouts implements System {
  private readonly game: Game;
  private active = false;
  private mode = 'off';
  private calls = 0;
  private heard = 0;
  private cooldownLeft = 0;
  private lastSentAt = -Infinity; // performance.now() seconds
  private readonly pool: Bubble[] = [];
  private readonly replies: PendingReply[] = [];
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly v = new THREE.Vector3();
  private replySeed = 0;

  constructor(game: Game) {
    (game as any).zoneCallouts = this;
    this.game = game;
    const net = (game as any).net as { mode?: string; on?: (type: string, fn: (msg: any) => void) => void } | undefined;
    if (!net || net.mode === 'off') return;
    this.active = true;
    this.mode = String(net.mode ?? 'off');
    this.buildDom();
    // ChatUI owns the chat input and rejects unknown commands, so intercept
    // Enter in the capture phase while #hb-chat-input is focused: a /call line
    // never reaches ChatUI.submit() and becomes a zone-channel callout here.
    window.addEventListener('keydown', (e) => this.onChatKey(e), true);
    net.on?.('chat', (msg: any) => this.onIncoming(msg));
  }

  // ------------------------------------------------------------------ input

  private onChatKey(e: KeyboardEvent): void {
    if (!this.active || e.isComposing || e.keyCode === 229 || e.key !== 'Enter' && e.code !== 'Enter') return;
    const t = e.target as HTMLElement | null;
    if (!t || t.id !== 'hb-chat-input') return;
    const raw = ((t as HTMLInputElement).value ?? '').trim();
    if (!/^\/call(\s|$)/i.test(raw)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    (this.game as any).chat?.sendText?.(raw);
  }

  /** Programmatic / test entry point, same rules as typing `/call`. */
  call(text: string): boolean {
    if (!this.active) return false;
    const clean = String(text ?? '').trim().slice(0, MAX_LEN);
    if (!clean) { this.toast('ZONE CALLOUT', 'type: /call <text>'); return false; }
    const now = performance.now() / 1000;
    if (now - this.lastSentAt < COOLDOWN_S) {
      this.toast('CALLOUT COOLDOWN', `${Math.ceil(COOLDOWN_S - (now - this.lastSentAt))} s until the next shout`);
      return false;
    }
    if (this.inSafeZone()) { this.toast('SAFE ZONE', 'no zone callouts inside a venue or at spawn'); return false; }
    this.lastSentAt = now;
    this.cooldownLeft = COOLDOWN_S;
    this.calls++;
    const district = this.districtName();
    const wire = `CALL ${district ? '[' + district + '] ' : ''}${clean}`;
    try { (this.game as any).net?.sendJson?.({ t: 'chat', ch: 'zone', text: wire.slice(0, 140) }); } catch { /* net optional */ }
    this.showBubble(-2, 'You', wire.slice(0, MAX_LEN + 24));
    if (this.mode === 'loop') this.scheduleBotReplies();
    return true;
  }

  private inSafeZone(): boolean {
    const p = this.game.player?.position;
    if (!p) return true;
    try {
      const venues: any = (this.game as any).venues;
      if (typeof venues?.isSafeZone === 'function' && venues.isSafeZone(p.x, p.y, p.z)) return true;
    } catch { /* registry not scanned yet: spawn check still applies */ }
    const dx = p.x - SPAWN_CENTRE.x, dz = p.z - SPAWN_CENTRE.z;
    return dx * dx + dz * dz <= SPAWN_SAFE_R * SPAWN_SAFE_R;
  }

  private districtName(): string {
    const p = this.game.player?.position;
    if (!p) return '';
    try {
      const d: any = (this.game as any).city?.districtAt?.(p.x, p.z);
      return typeof d === 'string' ? d : String(d?.name ?? d ?? '');
    } catch { return ''; }
  }

  private toast(big: string, small: string): void {
    try { this.game.hud.toast(big, small); } catch { try { this.game.bus.emit('toast', { big, small }); } catch { /* no HUD */ } }
  }

  // -------------------------------------------------------------- bot replies

  private scheduleBotReplies(): void {
    const net = (this.game as any).net;
    if (!net?.players) return;
    const bots: { id: number; name: string }[] = [];
    try {
      for (const r of net.players.values()) {
        if (r && typeof r.id === 'number' && r.id !== net.localId && typeof r.name === 'string' && r.name) bots.push({ id: r.id, name: r.name });
      }
    } catch { /* no roster */ }
    if (!bots.length) return;
    // Rotate through the roster so the same two do not always answer.
    const picks: { id: number; name: string }[] = [];
    for (let i = 0; i < BOT_REPLY_COUNT && bots.length; i++) {
      picks.push(bots[(this.replySeed + i * 2) % bots.length]);
    }
    this.replySeed += BOT_REPLY_COUNT;
    for (const b of picks) {
      this.replies.push({ botId: b.id, name: b.name, due: performance.now() + 1000 * (BOT_REPLY_MIN + Math.random() * (BOT_REPLY_MAX - BOT_REPLY_MIN)) });
    }
  }

  private fireReplies(now: number): void {
    for (let i = this.replies.length - 1; i >= 0; i--) {
      const r = this.replies[i];
      if (now < r.due) continue;
      this.replies.splice(i, 1);
      const line = BOT_LINES[(this.replySeed * 3 + i) % BOT_LINES.length];
      this.showBubble(r.botId, r.name, line);
      this.heard++;
    }
  }

  // ---------------------------------------------------------------- incoming

  private onIncoming(msg: any): void {
    if (!this.active || msg?.ch !== 'zone') return;
    const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
    if (!text.startsWith('CALL ')) return;
    const net = (this.game as any).net;
    // Loopback echoes our own sends back (id === localId); we already bubbled it.
    if (typeof msg?.id === 'number' && msg.id === net?.localId) return;
    if (typeof msg?.id !== 'number') return;
    if ((this.game as any).chat?.isHidden?.(msg.id, String(msg.name ?? ''))) return;
    this.heard++;
    this.showBubble(msg.id, typeof msg?.name === 'string' ? msg.name : '', text.slice(5, 5 + MAX_LEN));
  }

  // ------------------------------------------------------------------- DOM

  private buildDom(): void {
    const style = document.createElement('style');
    style.textContent = [
      '#hb-zone-bubbles{position:fixed;inset:0;pointer-events:none;z-index:26;overflow:hidden}',
      '.hb-zone-bubble{position:absolute;left:0;top:0;display:none;max-width:min(280px,60vw);padding:7px 11px;',
      'background:#ffd24d;color:#231a00;border:2px solid #a87400;border-radius:12px;',
      'font:700 15px/1.25 Rajdhani,system-ui,sans-serif;box-shadow:0 0 14px rgba(255,210,77,.55),0 2px 10px rgba(0,0,0,.35);',
      'white-space:normal;overflow-wrap:anywhere;transform-origin:50% 100%}',
      '.hb-zone-bubble b{display:block;font-size:12px;letter-spacing:.06em;color:#7a5200;margin-bottom:1px}',
    ].join('');
    document.head.appendChild(style);
    const panel = document.createElement('div');
    panel.id = 'hb-zone-bubbles';
    for (let i = 0; i < POOL; i++) {
      const el = document.createElement('div');
      el.className = 'hb-zone-bubble';
      panel.appendChild(el);
      this.pool.push({ el, speaker: -1, name: '', born: 0, shown: false, left: -1, top: -1, opacity: -1 });
    }
    document.body.appendChild(panel);
  }

  private showBubble(speaker: number, name: string, text: string): void {
    if (!this.pool.length) return;
    // One live bubble per speaker: refresh that slot instead of stacking.
    for (const b of this.pool) if (b.speaker === speaker) { this.fill(b, speaker, name, text); return; }
    let slot: Bubble | null = null;
    let oldest: Bubble | null = null;
    for (const b of this.pool) {
      if (b.speaker === -1) { slot = b; break; }
      if (!oldest || b.born < oldest.born) oldest = b;
    }
    if (!slot && oldest) { this.free(oldest); slot = oldest; }
    if (slot) this.fill(slot, speaker, name, text);
  }

  private fill(b: Bubble, speaker: number, name: string, text: string): void {
    b.el.textContent = '';
    if (name) {
      const who = document.createElement('b');
      who.textContent = name.toUpperCase();
      b.el.appendChild(who);
    }
    b.el.appendChild(document.createTextNode(text));
    b.speaker = speaker;
    b.born = performance.now();
    b.shown = false;
    b.left = b.top = b.opacity = -1;
  }

  private free(b: Bubble): void {
    if (b.speaker === -1) return;
    b.speaker = -1;
    if (b.shown) { b.shown = false; b.el.style.display = 'none'; }
  }

  private resolveAnchor(b: Bubble): boolean {
    const net = (this.game as any).net;
    if (b.speaker === -2) {
      const p = this.game.player;
      if (!p) return false;
      this.v.set(p.position.x, p.position.y + 2.3, p.position.z);
      return true;
    }
    if (b.speaker < 0 || !net?.sample) return false;
    const now = typeof net.serverNow === 'function' ? net.serverNow() - 100 : performance.now();
    if (!net.sample(b.speaker, now, this.sample)) return false;
    this.v.set(this.sample.x, this.sample.y + 2.3, this.sample.z);
    return true;
  }

  update(dt: number): void {
    if (!this.active) return;
    if (this.cooldownLeft > 0) this.cooldownLeft = Math.max(0, this.cooldownLeft - dt);
    if (this.replies.length) this.fireReplies(performance.now());
    if (!this.pool.length) return;
    const cam = this.game.gfx?.camera;
    if (!cam) return;
    const now = performance.now();
    for (const b of this.pool) {
      if (b.speaker === -1) continue;
      if (now - b.born > BUBBLE_S * 1000) { this.free(b); continue; }
      let visible = this.resolveAnchor(b);
      if (visible) {
        const d = cam.position.distanceTo(this.v);
        if (d > 120) visible = false;
        else {
          this.v.project(cam);
          if (this.v.z > 1 || this.v.z < -1) visible = false;
        }
      }
      if (!visible) {
        if (b.shown) { b.shown = false; b.el.style.display = 'none'; }
        continue;
      }
      if (!b.shown) { b.shown = true; b.el.style.display = 'block'; }
      const left = Math.round((this.v.x * 0.5 + 0.5) * innerWidth);
      const top = Math.round((-this.v.y * 0.5 + 0.5) * innerHeight);
      const opacity = Math.min(1, (now - b.born) / 200, (BUBBLE_S * 1000 - (now - b.born)) / 400);
      if (left !== b.left || top !== b.top) {
        b.left = left; b.top = top;
        b.el.style.transform = `translate(${left}px,${top}px) translate(-50%,-100%)`;
      }
      if (opacity !== b.opacity) { b.opacity = opacity; b.el.style.opacity = String(opacity); }
    }
  }

  debug(): { active: boolean; visible: boolean; calls: number; heard: number; cooldown: number; replies: number } {
    let visible = false;
    for (const b of this.pool) if (b.shown) { visible = true; break; }
    return { active: this.active, visible, calls: this.calls, heard: this.heard, cooldown: Math.round(this.cooldownLeft * 10) / 10, replies: this.replies.length };
  }
}
