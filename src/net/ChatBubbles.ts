/**
 * S424 [N8] — Speech Bubbles: words float above heads.
 * Near / venue chat (and your own near messages) show as a DOM card above the
 * speaker: a pool of 12 absolutely positioned divs, projected each frame from the
 * speaker's interpolated position. Zero cost in net 'off' mode (no DOM, no listener).
 * Text only through textContent. Style writes only when a value changes.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { FLAG } from './protocol';
import type { SampleOut } from './Net';

const POOL = 12;
const MAX_DIST = 35;
const FADE_START = 25;
const HEAD_H = 2.45; // above the feet (on foot)
const VEH_H = 2.3; // above a car's body centre
const STACK_PX = 34;
const POP_S = 0.15;

interface Bubble {
  el: HTMLDivElement;
  speaker: number; // player id, -1 = free
  born: number; // performance.now() ms
  life: number; // ms
  stack: number; // 0 = newest
  shown: boolean;
  left: number; top: number; opacity: number; scale: number;
}

export class ChatBubbles implements System {
  /** Usable bubble slots (pool is built at POOL); the online quality governor lowers it under load. */
  maxBubbles = POOL;
  private readonly game: Game;
  private active = false;
  private panel: HTMLDivElement | null = null;
  private readonly pool: Bubble[] = [];
  private live = 0;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly v = new THREE.Vector3();

  constructor(game: Game) {
    (game as any).chatBubbles = this;
    this.game = game;
    const net = (game as any).net as { mode?: string; on?: (type: string, fn: (msg: any) => void) => void } | undefined;
    if (!net || net.mode === 'off') return;
    this.active = true;
    this.build();
    net.on?.('chat', (msg: any) => this.onChat(msg));
    net.on?.('leave', (msg: any) => { if (typeof msg?.id === 'number') this.dropSpeaker(msg.id); });
  }

  private build(): void {
    const style = document.createElement('style');
    style.textContent = [
      '#hb-bubbles{position:fixed;inset:0;pointer-events:none;z-index:25;overflow:hidden}',
      '.hb-bubble{position:absolute;left:0;top:0;display:none;max-width:min(260px,60vw);padding:7px 11px;',
      'background:#fff;color:#111;border-radius:12px;font:600 15px/1.25 Rajdhani,system-ui,sans-serif;',
      'box-shadow:0 2px 10px rgba(0,0,0,.35);white-space:normal;overflow-wrap:anywhere;will-change:transform,opacity;',
      'transform-origin:50% 100%}',
      '.hb-bubble::after{content:"";position:absolute;left:50%;bottom:-7px;margin-left:-7px;border:7px solid transparent;',
      'border-bottom:0;border-top-color:#fff}',
      '.hb-bubble b{display:block;font-size:12px;letter-spacing:.06em;color:#556;margin-bottom:1px}',
      '.hb-mobile .hb-bubble,.hb-touch .hb-bubble{font-size:16px}',
    ].join('');
    document.head.appendChild(style);
    const panel = document.createElement('div');
    panel.id = 'hb-bubbles';
    for (let i = 0; i < POOL; i++) {
      const el = document.createElement('div');
      el.className = 'hb-bubble';
      panel.appendChild(el);
      this.pool.push({ el, speaker: -1, born: 0, life: 0, stack: 0, shown: false, left: -1, top: -1, opacity: -1, scale: -1 });
    }
    document.body.appendChild(panel);
    this.panel = panel;
  }

  private isBlocked(id: number, name: string): boolean {
    const net = (this.game as any).net as any;
    const set = net?.blocked;
    if (set instanceof Set && (set.has(id) || set.has(name))) return true;
    try {
      const list = (this.game as any).profile?.get?.('online.social', 'blocked', []) as unknown;
      if (Array.isArray(list) && name && list.some((n) => typeof n === 'string' && n.toLowerCase() === name.toLowerCase())) return true;
      const muted = (this.game as any).profile?.get?.('online.social', 'muted', []) as unknown;
      if (Array.isArray(muted) && name && muted.some((n) => typeof n === 'string' && n.toLowerCase() === name.toLowerCase())) return true;
    } catch { /* profile optional */ }
    return false;
  }

  private onChat(msg: any): void {
    if (!this.active) return;
    const ch = msg?.ch;
    // Any public channel (ws mode defaults to 'global' so friends always hear each other); never DMs.
    // Bubbles only show while the speaker is within 35 m (update() hides them farther away).
    if (ch !== 'near' && ch !== 'venue' && ch !== 'global' && ch !== 'zone') return;
    const id = msg?.id;
    const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
    if (typeof id !== 'number' || !text) return;
    const name = typeof msg?.name === 'string' ? msg.name : '';
    const net = (this.game as any).net as any;
    if (id !== net?.localId && this.isBlocked(id, name)) return;
    this.show(id, name, text.slice(0, 140));
  }

  /** Public so other UI (or tests) can pop a bubble: id = game.net.localId for yourself. */
  show(id: number, name: string, text: string): void {
    if (!this.active) return;
    // Older bubbles of this speaker move up; keep at most 2 per speaker.
    let oldest: Bubble | null = null;
    for (const b of this.pool) {
      if (b.speaker !== id) continue;
      b.stack++;
      if (b.stack >= 2) this.free(b);
    }
    let slot: Bubble | null = null;
    const cap = Math.max(1, Math.min(this.maxBubbles, this.pool.length));
    for (let i = 0; i < cap; i++) {
      const b = this.pool[i];
      if (b.speaker === -1) { slot = b; break; }
      if (!oldest || b.born < oldest.born) oldest = b;
    }
    if (!slot && oldest) { this.free(oldest); slot = oldest; }
    else if (!slot) return;
    slot.el.textContent = '';
    if (name) {
      const who = document.createElement('b');
      who.textContent = name;
      slot.el.appendChild(who);
    }
    slot.el.appendChild(document.createTextNode(text));
    slot.speaker = id;
    slot.born = performance.now();
    slot.life = Math.min(10000, 6000 + 40 * text.length);
    slot.stack = 0;
    slot.left = slot.top = slot.opacity = slot.scale = -1;
    this.live++;
  }

  private free(b: Bubble): void {
    if (b.speaker === -1) return;
    b.speaker = -1;
    b.stack = 0;
    if (b.shown) { b.shown = false; b.el.style.display = 'none'; }
    this.live = Math.max(0, this.live - 1);
  }

  private dropSpeaker(id: number): void {
    for (const b of this.pool) if (b.speaker === id) this.free(b);
  }

  /** World anchor of a speaker into this.v; false if unknown. */
  private anchor(id: number): boolean {
    const net = (this.game as any).net as any;
    if (id === net?.localId) {
      const p = this.game.player;
      if (!p) return false;
      const veh = p.vehicle;
      if (veh) { const t = veh.position; this.v.set(t.x, t.y + VEH_H, t.z); }
      else this.v.set(p.position.x, p.position.y + HEAD_H, p.position.z);
      return true;
    }
    if (!net?.sample || !net.sample(id, net.serverNow() - 100, this.sample)) return false;
    const inVeh = (this.sample.flags & FLAG.VEH) !== 0;
    this.v.set(this.sample.x, this.sample.y + (inVeh ? VEH_H : HEAD_H), this.sample.z);
    return true;
  }

  update(): void {
    if (!this.active || this.live === 0) return;
    const now = performance.now();
    const cam = this.game.gfx.camera;
    const w = innerWidth, h = innerHeight;
    const cap = Math.max(1, Math.min(this.maxBubbles, this.pool.length));
    for (let pi = 0; pi < this.pool.length; pi++) {
      const b = this.pool[pi];
      if (b.speaker === -1) continue;
      if (pi >= cap) { this.free(b); continue; }
      const age = now - b.born;
      if (age > b.life) { this.free(b); continue; }
      let visible = this.anchor(b.speaker);
      let dist = 0;
      if (visible) {
        dist = cam.position.distanceTo(this.v);
        if (dist > MAX_DIST) visible = false;
      }
      if (visible) {
        this.v.project(cam);
        if (this.v.z > 1 || this.v.z < -1) visible = false;
      }
      if (!visible) {
        if (b.shown) { b.shown = false; b.el.style.display = 'none'; }
        continue;
      }
      if (!b.shown) { b.shown = true; b.el.style.display = 'block'; }
      const left = Math.round((this.v.x * 0.5 + 0.5) * w);
      const top = Math.round((-this.v.y * 0.5 + 0.5) * h) - b.stack * STACK_PX;
      const fadeIn = Math.min(1, age / 250), fadeOut = Math.min(1, (b.life - age) / 400);
      const distFade = dist > FADE_START ? Math.max(0, 1 - (dist - FADE_START) / (MAX_DIST - FADE_START)) : 1;
      const opacity = Math.round(Math.min(fadeIn, fadeOut) * distFade * (b.stack ? 0.8 : 1) * 100) / 100;
      const scale = age < POP_S * 1000 ? Math.round((0.6 + 0.4 * (age / (POP_S * 1000))) * 100) / 100 : 1;
      if (left !== b.left || top !== b.top || scale !== b.scale) {
        b.left = left; b.top = top; b.scale = scale;
        b.el.style.transform = `translate(${left}px,${top}px) translate(-50%,-100%) translateY(-8px) scale(${scale})`;
      }
      if (opacity !== b.opacity) { b.opacity = opacity; b.el.style.opacity = String(opacity); }
    }
  }

  debug(): { active: boolean; visible: boolean; bubbles: number } {
    let shown = 0;
    for (const b of this.pool) if (b.shown) shown++;
    return { active: this.active, visible: shown > 0, bubbles: this.live };
  }
}
