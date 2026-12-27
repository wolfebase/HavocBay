// S471 [M4] Touch Controls: thumbs instead of keyboard and mouse.
// Drives the EXISTING Input abstraction (virtual keys, tap(), mouseDX/DY, mouseDown, locked) so no other system changes.
// Active when IS_TOUCH (src/core/Tier.ts; `?touch=1` emulates it on desktop); otherwise it builds nothing.
//  - #hb-touch-pad: full-screen layer UNDER #ui. Left 45 %: floating move stick. Right: drag to look.
//  - #hb-touch-btns: bottom-right buttons (on foot / in a car / phone pad). #hb-touch-top: PAUSE MAP PHONE CHAT FULL.
//  - #hb-touch-chat: a real <input> (opens the phone keyboard), sends through game.chat (ChatUI).
//  - #hb-rotate: portrait card. Viewport meta, no zoom / scroll / callout / selection, first tap starts the game.
// Screen zones are published in docs/PHONE_PUSH_STATUS.md. DOM fields are named el/overlay/panel on purpose.
import { stickWheel } from '../physics/TouchSteer';
import { PAD } from '../core/PadMap';
import type { Game, System } from '../core/Game';
import { IS_PLAY } from './play/mode';
import { IS_TOUCH, TIER, MOBILE_KEEP } from '../core/Tier'; // not tierAllows(): it records every call (a per-frame leak here)

const SHIFTS = new Set(['police', 'ambulance', 'firetruck']);
const ODD_JOB_KINDS = new Set(['delivery', 'delivery-flat', 'van', 'truck', 'truck-flat', 'garbage-truck']);
import { WEAPONS } from '../systems/Weapons';
import { EMOTES } from '../net/protocol';

type Mode = 'foot' | 'car' | 'heli' | 'phone' | 'map' | 'menu' | 'dead';
interface Btn { name: string; label: string; cls?: string; hold?: string; tap?: string; act?: (down: boolean) => void }

const STICK_R = 60, DEAD = 0.18, LOOK_GAIN = 2.2;

// While the touch chat input has focus, swallow key events before ANY game listener (ChatUI, Input, Cheats, PauseMenu all
// listen on window): registered at module load, i.e. before every system constructor, so it runs first.
let chatInputEl: HTMLInputElement | null = null;
let chatSend: ((text: string) => void) | null = null;
let chatClose: (() => void) | null = null;
if (IS_TOUCH) {
  const guard = (e: KeyboardEvent) => {
    if (!chatInputEl || document.activeElement !== chatInputEl) return;
    e.stopImmediatePropagation();
    if (e.type !== 'keydown') return;
    if (e.key === 'Enter') { e.preventDefault(); chatSend?.(chatInputEl.value); }
    else if (e.key === 'Escape') { e.preventDefault(); chatClose?.(); }
  };
  window.addEventListener('keydown', guard, true);
  window.addEventListener('keyup', guard, true);
  window.addEventListener('keypress', guard, true);
}

const CSS = `
html.hb-touch-on, html.hb-touch-on body { touch-action:none; overscroll-behavior:none; -webkit-user-select:none; user-select:none;
  -webkit-touch-callout:none; -webkit-tap-highlight-color:transparent; position:fixed; inset:0; width:100%; height:100%; height:100dvh; overflow:hidden; }
#hb-touch-pad { position:fixed; inset:0; touch-action:none; -webkit-user-select:none; user-select:none; }
#hb-stick { position:fixed; width:${STICK_R * 2}px; height:${STICK_R * 2}px; margin:-${STICK_R}px 0 0 -${STICK_R}px; border-radius:50%;
  border:2px solid rgba(255,255,255,.35); background:rgba(255,255,255,.08); display:none; pointer-events:none; }
#hb-stick i { position:absolute; left:50%; top:50%; width:52px; height:52px; margin:-26px 0 0 -26px; border-radius:50%; background:rgba(255,255,255,.45); }
#hb-stick-hint { position:fixed; left:calc(env(safe-area-inset-left) + 70px); bottom:calc(env(safe-area-inset-bottom) + 60px); width:96px; height:96px;
  border-radius:50%; border:2px dashed rgba(255,255,255,.22); pointer-events:none; }
body.hb-touch-active #hb-stick-hint { display:none; }
#hb-touch-btns, #hb-touch-top { position:fixed; z-index:40; pointer-events:none; -webkit-user-select:none; user-select:none; touch-action:none; }
#hb-touch-btns { right:calc(env(safe-area-inset-right) + 12px); bottom:calc(env(safe-area-inset-bottom) + 12px); width:270px; height:230px; }
#hb-touch-top { right:calc(env(safe-area-inset-right) + 8px); top:calc(env(safe-area-inset-top) + 8px); display:flex; gap:6px; }
.hb-tbtn { position:absolute; pointer-events:auto; touch-action:none; box-sizing:border-box; width:60px; height:60px; border-radius:50%;
  display:flex; align-items:center; justify-content:center; font:800 12px/1 var(--hb-font, system-ui,-apple-system,sans-serif); letter-spacing:.04em; color:#fff;
  background:rgba(20,24,32,.42); border:2px solid rgba(255,255,255,.38); text-shadow:0 1px 2px #000; }
.hb-tbtn.big { width:76px; height:76px; font-size:14px; }
.hb-tbtn.on, .hb-tbtn.down { background:rgba(255,200,80,.55); border-color:var(--hb-accent, #ffc53d); }
.hb-tbtn.fire { background:rgba(220,40,60,.45); }
.hb-tbtn.pulse { animation:hbpulse 1s ease-in-out infinite; }
@keyframes hbpulse { 50% { background:rgba(255,200,80,.6); } }
#hb-touch-ctx { position:fixed; z-index:41; left:calc(env(safe-area-inset-left) + 12px); top:max(calc(env(safe-area-inset-top) + 178px), 40vh); display:flex; flex-direction:row; gap:8px; pointer-events:none; } /* left thumb, above the stick: the middle belongs to captions and prompts */
#hb-touch-ctx .hb-tbtn, #hb-touch-emotes .hb-tbtn { position:static; width:auto; min-width:64px; height:44px; padding:0 14px; border-radius:22px; font-size:12px; }
#hb-touch-ctx .hb-tbtn.go { background:rgba(40,170,90,.6); }
#hb-touch-ctx .hb-tbtn.no { background:rgba(200,50,60,.5); }
#hb-touch-emotes { position:fixed; z-index:50; right:calc(env(safe-area-inset-right) + 8px); top:calc(env(safe-area-inset-top) + 60px); display:none; flex-wrap:wrap; gap:6px; width:300px; justify-content:flex-end; pointer-events:none; }
#hb-touch-emotes.open { display:flex; }
#hb-touch-top .hb-tbtn { position:static; width:auto; min-width:52px; height:44px; padding:0 12px; border-radius:22px; font-size:11px; }
#hb-touch-chat { position:fixed; z-index:60; left:50%; top:calc(env(safe-area-inset-top) + 8px); transform:translateX(-50%); width:min(560px, 70vw);
  display:none; gap:6px; }
#hb-touch-chat.open { display:flex; }
#hb-touch-chat input { flex:1; height:44px; box-sizing:border-box; font:16px system-ui,-apple-system,sans-serif; color:#fff; background:rgba(8,12,18,.9);
  border:2px solid var(--hb-accent, #ffc53d); border-radius:12px; padding:0 12px; outline:0; -webkit-user-select:text; user-select:text; }
#hb-touch-chat button { height:44px; min-width:64px; border-radius:12px; border:0; font:800 14px system-ui,sans-serif; color:#111; background:var(--hb-accent, #ffc53d); }
#hb-rotate { position:fixed; inset:0; z-index:90; display:none; align-items:center; justify-content:center; flex-direction:column; gap:14px;
  background:#06080c; color:#fff; font:700 20px system-ui,-apple-system,sans-serif; text-align:center; padding:24px; }
#hb-rotate .ph { width:46px; height:80px; border:4px solid #fff; border-radius:10px; animation:hbrot 2s ease-in-out infinite; }
@keyframes hbrot { 0%,30% { transform:rotate(0) } 60%,100% { transform:rotate(-90deg) } }
#hb-rotate small { font-weight:500; font-size:14px; opacity:.7; }
#hb-rotate button { margin-top:6px; font:600 14px system-ui,sans-serif; color:#fff; background:transparent; border:1px solid rgba(255,255,255,.4); border-radius:10px; padding:10px 18px; }
/* short viewports (iPhone Safari with its toolbars: ~340-400 px tall): shrink the cluster so it stays under the cash/weapon HUD */
@media (max-height: 400px) { #hb-touch-btns, #hb-touch-phonepad { transform:scale(.84); transform-origin:100% 100%; } #hb-touch-top .hb-tbtn { height:38px; min-width:46px; padding:0 10px; } }
@media (max-height: 350px) { #hb-touch-btns, #hb-touch-phonepad { transform:scale(.72); } }
@media (orientation: portrait) {
  body.hb-touch .hb-sound-hint { bottom:calc(env(safe-area-inset-bottom) + 260px) !important; }
  body.hb-touch:not(.hb-portrait-ok) .hb-sound-hint { display:none !important; }
}
@media (orientation: portrait) { body.hb-touch:not(.hb-portrait-ok) #hb-rotate { display:flex; } }
body.hb-touch #controls { display:none !important; }
`;

export class TouchControls implements System {
  active = false;
  overlay: HTMLDivElement | null = null;
  panel: HTMLDivElement | null = null;
  private top: HTMLDivElement | null = null;
  private stickEl: HTMLDivElement | null = null;
  private knob: HTMLElement | null = null;
  private chatEl: HTMLFormElement | null = null;
  private chatInput: HTMLInputElement | null = null;
  private owned = new Set<string>();
  private want = new Set<string>();
  private held = new Map<string, number>(); // key -> number of fingers holding it
  private stickId = -1; private sx = 0; private sy = 0; private ax = 0; private ay = 0;
  private lookId = -1; private lx = 0; private ly = 0;
  private touches = 0;
  private mode: Mode | '' = '';
  private btnEls = new Map<string, HTMLElement>();
  private aimOn = false;
  private runOn = false;
  private mapOn = false;
  private frame = 0;
  private ctxEl: HTMLDivElement | null = null;
  private shiftEl: HTMLElement | null = null;
  private ctxKey = '';
  private emoteEl: HTMLDivElement | null = null;
  private topKey = '';
  private exitUntil = 0; // game time: braking for EXIT until then
  private game: Game;

  constructor(game: Game) {
    this.game = game;
    (game as any).touch = this;
    if (!IS_TOUCH) return;
    this.active = true;
    this.setupPage();
    this.build();
    const ap = (game as any).autopilot; if (ap) ap.idleAfter = Infinity; // no idle demo on a phone
    const t = document.querySelector('#title p'); if (t) t.textContent = 'TAP TO PLAY';
  }

  // ------------------------------------------------------------------ page setup
  private setupPage() {
    let vp = document.querySelector('meta[name=viewport]') as HTMLMetaElement | null;
    if (!vp) { vp = document.createElement('meta'); vp.name = 'viewport'; document.head.appendChild(vp); }
    vp.content = 'width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover';
    const st = document.createElement('style'); st.id = 'hb-touch-css'; st.textContent = CSS; document.head.appendChild(st);
    document.documentElement.classList.add('hb-touch-on');
    document.body.classList.add('hb-touch');
    // iOS ignores user-scalable=no: block pinch (gesture*) and double-tap zoom, and stray scrolling, everywhere.
    const stop = (e: Event) => e.preventDefault();
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, stop, { passive: false });
    document.addEventListener('dblclick', stop, { passive: false });
    document.addEventListener('touchmove', (e) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest && t.closest('input, textarea, select, [data-scroll], .hb-scroll, #hb-join, #bigmap-legend, #bigmap-search')) return; // let real form fields / scroll lists work
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    document.addEventListener('contextmenu', stop);
    document.addEventListener('selectstart', (e) => { const t = e.target as HTMLElement | null; if (!t?.closest?.('input, textarea')) e.preventDefault(); });
    // iOS audio: the AudioContext may only resume inside a touchend gesture, and iOS suspends / 'interrupts' it again after
    // the app goes to the background or a call. Resume directly on every touchend while it is not running.
    const kick = () => {
      const ctx: AudioContext | null | undefined = (this.game as any).audio?.eng?.ctx;
      if (ctx && ctx.state !== 'running') { try { void ctx.resume(); } catch { /* ignore */ } }
    };
    window.addEventListener('touchend', kick, true);
    window.addEventListener('pageshow', kick);
    this.homeScreenHint();
  }

  /** iPhone Safari has no Fullscreen API: suggest Add to Home Screen (the manifest runs it full screen) once per device. */
  private homeScreenHint() {
    const ios = /iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 && /iPad/.test(navigator.platform + ''));
    const standalone = (navigator as any).standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
    let seen = false; try { seen = localStorage.getItem('hb.a2hs') === '1'; } catch { /* private mode */ }
    if (!ios || standalone || seen) return;
    const d = document.createElement('div'); d.id = 'hb-a2hs';
    d.style.cssText = 'position:fixed;z-index:45;left:50%;top:calc(env(safe-area-inset-top) + 58px);transform:translateX(-50%);max-width:min(400px,40vw);background:rgba(8,12,18,.9);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:12px;padding:10px 38px 10px 14px;font:13px/1.35 system-ui,-apple-system,sans-serif;pointer-events:none'; // only the X takes taps: never block #hb-prompt / the look pad
    d.innerHTML = '<b>Full screen:</b> tap <b>Share</b> &rarr; <b>Add to Home Screen</b>, then open HAVOC BAY from your home screen.';
    const x = document.createElement('div'); x.textContent = '✕'; x.style.cssText = 'position:absolute;right:0;top:0;width:36px;height:100%;display:flex;align-items:center;justify-content:center;font-size:16px;pointer-events:auto';
    const gone = () => { d.remove(); document.body.classList.remove('hb-a2hs-on'); };
    const close = (e?: Event) => { e?.preventDefault(); gone(); try { localStorage.setItem('hb.a2hs', '1'); } catch { /* ignore */ } };
    x.addEventListener('touchend', close); x.addEventListener('click', close);
    d.appendChild(x);
    // once per phone, 20 s after a payout card: before that every line on the screen asks something of the player. A new job closes it.
    let paid = false, after = 0; this.game.bus.on('mission', (e: any) => { if (e.kind === 'pass') { paid = true; after = 0; } else if (e.kind === 'start') { paid = false; if (d.isConnected) gone(); } });
    const wait = () => {
      const g = this.game as any;
      after = g.hud?.calm?.paying ? 0 : after + 1;
      if (!paid || after < 20 || document.querySelector('#hb-prompt.on') || !g.started || g.missions?.run || g.hud?.calm?.paying || g.joinScreen?.pending || g.dead || g.phone?.open || (g.wanted?.level ?? 0) > 0 || (g.player.vehicle?.speedKmh ?? 0) > 15) { setTimeout(wait, 1000); return; }
      try { localStorage.setItem('hb.a2hs', '1'); } catch { /* private mode: again next visit */ }
      document.body.appendChild(d); document.body.classList.add('hb-a2hs-on'); // the class moves the toasts below the card
      setTimeout(gone, 15000);
    };
    setTimeout(wait, 3000);
  }

  // ------------------------------------------------------------------ DOM
  private build() {
    const ui = document.getElementById('ui');
    // pad: under #ui, full screen
    const pad = document.createElement('div'); pad.id = 'hb-touch-pad';
    this.stickEl = document.createElement('div'); this.stickEl.id = 'hb-stick';
    this.knob = document.createElement('i'); this.stickEl.appendChild(this.knob);
    const hint = document.createElement('div'); hint.id = 'hb-stick-hint';
    pad.append(this.stickEl, hint);
    if (ui) document.body.insertBefore(pad, ui); else document.body.appendChild(pad);
    this.overlay = pad;
    const o = { passive: false } as AddEventListenerOptions;
    pad.addEventListener('touchstart', (e) => this.padStart(e), o);
    pad.addEventListener('touchmove', (e) => this.padMove(e), o);
    pad.addEventListener('touchend', (e) => this.padEnd(e), o);
    pad.addEventListener('touchcancel', (e) => this.padEnd(e), o);
    // buttons
    this.panel = document.createElement('div'); this.panel.id = 'hb-touch-btns';
    this.top = document.createElement('div'); this.top.id = 'hb-touch-top';
    document.body.append(this.panel, this.top);
    const topBtns: Btn[] = [
      { name: 'pause', label: 'II', act: (d) => { if (d) this.pause(); } },
      { name: 'map', label: 'MAP', act: (d) => { if (d) { this.mapOn = !this.mapOn; this.btnEls.get('map')?.classList.toggle('on', this.mapOn); } } },
      { name: 'phone', label: 'PHONE', tap: 'KeyZ' },
      { name: 'chat', label: 'CHAT' }, // opened on touchend (iOS only shows the keyboard for a focus inside a user gesture)
    ];
    if (document.fullscreenEnabled && typeof (document.documentElement as any).requestFullscreen === "function") topBtns.push({ name: 'full', label: 'FULL', act: (d) => { if (d) this.fullscreen(); } });
    for (const b of topBtns) this.top.appendChild(this.makeBtn(b, true));
    // emotes (radial wheel needs a mouse: a tap list instead) + player list (online; Tab-hold on desktop)
    this.top.insertBefore(this.makeBtn({ name: 'emote', label: '☺', act: (d) => { if (d) this.toggleEmotes(); } }, true), this.btnEls.get('chat')!.nextSibling);
    const ppl = this.makeBtn({ name: 'players', label: 'PLAYERS', act: (d) => { if (d) (this.game as any).playerMenu?.toggle?.(); } }, true);
    ppl.style.display = 'none';
    this.top.insertBefore(ppl, this.btnEls.get('chat')!);
    // play.css parks cash / weapon left of this pill row on short screens: publish the row's real width (it grows with
    // PLAYERS / emote / FULL; a fixed 334 px put "$2,045" under the II button at 932x360).
    const topEl = this.top;
    const pubW = () => document.documentElement.style.setProperty('--hb-touch-top-w', `${Math.ceil(topEl.getBoundingClientRect().width) + 16}px`);
    try { new ResizeObserver(pubW).observe(topEl); } catch { addEventListener('resize', pubW); }
    this.ctxEl = document.createElement('div'); this.ctxEl.id = 'hb-touch-ctx';
    this.emoteEl = document.createElement('div'); this.emoteEl.id = 'hb-touch-emotes';
    document.body.append(this.ctxEl, this.emoteEl);
    this.buildChat();
    this.buildRotate();
    this.setMode('foot');
  }

  private makeBtn(b: Btn, inTop = false, pos?: [number, number]): HTMLElement {
    const el = document.createElement('div');
    el.className = 'hb-tbtn' + (b.cls ? ' ' + b.cls : '');
    el.textContent = b.label;
    el.dataset.btn = b.name;
    if (pos) { el.style.right = pos[0] + 'px'; el.style.bottom = pos[1] + 'px'; }
    const o = { passive: false } as AddEventListenerOptions;
    const ids = new Set<number>();
    el.addEventListener('touchstart', (e) => {
      e.preventDefault(); e.stopPropagation();
      this.activity();
      for (const id of ids) { let on = false; for (let i = 0; i < e.touches.length; i++) if (e.touches[i].identifier === id) on = true; if (!on) ids.delete(id); } // a lost touchend (call, alert) must not leave the button dead
      const fresh = ids.size === 0;
      for (const t of Array.from(e.changedTouches)) ids.add(t.identifier);
      if (!fresh) return;
      if (el.classList.contains('down')) { if (b.hold) this.hold(b.hold, false); b.act?.(false); } // that lost finger still counts as pressed: let go first, or the key stays down for good
      el.classList.add('down');
      if (b.hold) this.hold(b.hold, true);
      if (b.tap) this.game.input.tap(b.tap);
      b.act?.(true);
    }, o);
    const end = (e: TouchEvent) => {
      e.preventDefault(); e.stopPropagation();
      for (const t of Array.from(e.changedTouches)) ids.delete(t.identifier);
      if (ids.size) return;
      el.classList.remove('down');
      if (b.hold) this.hold(b.hold, false);
      b.act?.(false);
      if (b.name === 'chat' && e.type === 'touchend') this.openChat();
    };
    el.addEventListener('touchend', end, o);
    el.addEventListener('touchcancel', end, o);
    if (b.name === 'chat') el.addEventListener('click', () => this.openChat()); // desktop ?touch=1 with a mouse
    if (!inTop) this.btnEls.set(b.name, el); else this.btnEls.set(b.name, el);
    return el;
  }

  private buttonsFor(m: Mode): { b: Btn; pos: [number, number] }[] {
    const inp = this.game.input;
    if (m === 'car') return [
      { b: { name: 'gas', label: 'GAS', cls: 'big', hold: 'KeyW' }, pos: [0, 70] },
      { b: { name: 'brake', label: 'BRAKE', cls: 'big', hold: 'KeyS' }, pos: [86, 0] },
      { b: { name: 'drift', label: 'DRIFT', hold: 'Space' }, pos: [96, 92] },
      // cars refuse F above 9 m/s: EXIT brakes to a stop first, then gets out (see update)
      { b: { name: 'exit', label: 'EXIT', act: (d) => { if (d) this.requestExit(); } }, pos: [8, 168] },
      { b: { name: 'horn', label: 'HORN', hold: 'KeyH' }, pos: [176, 20] },
      { b: { name: 'flip', label: 'FLIP', tap: 'KeyR', hold: 'KeyR' }, pos: [78, 168] },
      { b: { name: 'boost', label: 'BOOST', hold: 'ShiftLeft' }, pos: [170, 96] },
      { b: { name: 'shoot', label: 'SHOOT', cls: 'fire', act: (d) => { inp.mouseDown[0] = d; if (d) inp.mousePressed[0] = true; } }, pos: [148, 168] },
    ];
    if (m === 'heli') return [
      { b: { name: 'up', label: 'UP', cls: 'big', hold: 'Space' }, pos: [0, 74] },
      { b: { name: 'down', label: 'DOWN', cls: 'big', hold: 'KeyC' }, pos: [84, 0] },
      { b: { name: 'boost', label: 'BOOST', hold: 'ShiftLeft' }, pos: [96, 92] },
      { b: { name: 'exit', label: 'EXIT', tap: 'KeyF' }, pos: [8, 168] },
    ];
    if (m === 'phone') return [
      { b: { name: 'up', label: '▲', tap: 'ArrowUp' }, pos: [80, 140] },
      { b: { name: 'left', label: '◀', tap: 'ArrowLeft' }, pos: [150, 72] },
      { b: { name: 'ok', label: 'OK', cls: 'big', tap: 'Enter' }, pos: [72, 64] },
      { b: { name: 'right', label: '▶', tap: 'ArrowRight' }, pos: [0, 72] },
      { b: { name: 'down', label: '▼', tap: 'ArrowDown' }, pos: [80, 0] },
      { b: { name: 'back', label: 'BACK', tap: 'Backspace' }, pos: [190, 160] },
    ];
    if (m === 'map' || m === 'menu' || m === 'dead') return [];
    return [
      { b: { name: 'fire', label: 'FIRE', cls: 'big fire', act: (d) => { inp.mouseDown[0] = d; if (d) inp.mousePressed[0] = true; } }, pos: [0, 74] },
      { b: { name: 'jump', label: 'JUMP', cls: 'big', tap: 'Space', hold: 'Space' }, pos: [84, 0] },
      { b: { name: 'aim', label: 'AIM', act: (d) => { if (d) { this.aimOn = !this.aimOn; inp.mouseDown[2] = this.aimOn; this.btnEls.get('aim')?.classList.toggle('on', this.aimOn); } } }, pos: [92, 90] },
      { b: { name: 'car', label: 'CAR', tap: 'KeyF' }, pos: [6, 166] },
      // #hb-prompt covers every Interact offer (tap / hold), so this slot is RELOAD; it turns into CLOSE while a shop menu is open
      { b: { name: 'reload', label: 'RELOAD', act: (d) => { if (d) this.reloadOrClose(); } }, pos: [174, 12] },
      { b: { name: 'run', label: 'RUN', act: (d) => { if (d) { this.runOn = !this.runOn; this.btnEls.get('run')?.classList.toggle('on', this.runOn); } } }, pos: [166, 90] },
      { b: { name: 'wpn', label: 'WPN', act: (d) => { if (d) this.nextWeapon(); } }, pos: [76, 166] },
      { b: { name: 'crouch', label: 'DUCK', tap: 'KeyC' }, pos: [146, 166] },
    ];
  }

  private setMode(m: Mode) {
    if (m === this.mode || !this.panel) return;
    // release everything the old set held
    // (also drop them from input.virtual: forgetting them only in `owned` left e.g. GAS's KeyW stuck after a car -> foot /
    // dead switch while a thumb was on GAS, and the player then walked forward forever)
    const inp = this.game.input;
    for (const [k] of this.held) { this.owned.delete(k); inp.virtual.delete(k); }
    this.held.clear();
    if (this.mode === 'foot' || m !== 'foot') { inp.mouseDown[0] = false; if (this.aimOn) { this.aimOn = false; inp.mouseDown[2] = false; } }
    this.mode = m;
    for (const el of Array.from(this.panel.children)) { const n = (el as HTMLElement).dataset.btn; if (n) this.btnEls.delete(n); }
    this.panel.textContent = '';
    this.panel.id = m === 'phone' ? 'hb-touch-phonepad' : 'hb-touch-btns';
    this.panel.style.cssText = m === 'phone' ? 'position:fixed;z-index:40;pointer-events:none;right:calc(env(safe-area-inset-right) + 12px);bottom:calc(env(safe-area-inset-bottom) + 12px);width:270px;height:230px' : '';
    for (const { b, pos } of this.buttonsFor(m)) this.panel.appendChild(this.makeBtn(b, false, pos));
    if (m === 'foot') this.show('car', false);
    if (IS_PLAY && (m === 'foot' || m === 'car')) this.weaponButtons(m);
    document.body.classList.toggle('hb-in-car', m === 'car' || m === 'heli');
    if (this.top) this.top.style.display = m === 'dead' ? 'none' : 'flex';
  }

  private buildChat() {
    const f = document.createElement('form'); f.id = 'hb-touch-chat'; f.autocomplete = 'off';
    const i = document.createElement('input');
    i.type = 'text'; i.maxLength = 140; i.placeholder = 'Say something…'; i.setAttribute('enterkeyhint', 'send');
    i.setAttribute('autocapitalize', 'sentences'); i.setAttribute('autocorrect', 'on'); i.id = 'hb-touch-chat-input';
    const s = document.createElement('button'); s.type = 'submit'; s.textContent = 'SEND';
    f.append(i, s);
    document.body.appendChild(f);
    f.addEventListener('submit', (e) => { e.preventDefault(); this.sendChat(i.value); });
    i.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== i) this.closeChat(); }, 150));
    // stay above the iOS keyboard: the visual viewport shrinks / scrolls while it is up
    const vv = window.visualViewport;
    if (vv) { const place = () => { if (f.classList.contains('open')) f.style.top = (vv.offsetTop + 8) + 'px'; }; vv.addEventListener('resize', place); vv.addEventListener('scroll', place); }
    this.chatEl = f; this.chatInput = i;
    chatInputEl = i; chatSend = (t) => this.sendChat(t); chatClose = () => this.closeChat();
  }

  private openChat() {
    if (!this.chatEl || !this.chatInput) return;
    for (const k of this.owned) this.game.input.virtual.delete(k);
    this.owned.clear(); this.held.clear(); this.stickId = this.lookId = -1; this.ax = this.ay = 0;
    this.game.input.stickX = this.game.input.stickY = 0;
    if (this.stickEl) this.stickEl.style.display = 'none';
    const chat = (this.game as any).chat;
    if (chat?.active && chat.openChat) { chat.openChat(); return; }
    this.chatEl.classList.add('open');
    this.chatInput.value = '';
    this.chatInput.focus();
  }

  private closeChat() {
    if (!this.chatEl) return;
    this.chatEl.classList.remove('open');
    this.chatEl.style.top = '';
    this.chatInput?.blur();
    try { window.scrollTo(0, 0); } catch { /* ignore */ } // iOS leaves the page scrolled after the keyboard
  }

  private sendChat(raw: string) {
    const text = raw.trim();
    this.closeChat();
    if (!text) return;
    const chat = (this.game as any).chat;
    if (chat?.sendText) chat.sendText(text);
    else if (chat?.active && typeof chat.submit === 'function') { chat.buffer = text; chat.submit(); }
    else this.game.bus.emit('toast', { big: 'CHAT', small: 'You are offline: chat needs the game server.' });
  }

  private buildRotate() {
    const r = document.createElement('div'); r.id = 'hb-rotate';
    const ph = document.createElement('div'); ph.className = 'ph';
    const t = document.createElement('div'); t.textContent = 'Turn your phone sideways';
    const s = document.createElement('small'); s.textContent = 'HAVOC BAY plays in landscape.';
    const b = document.createElement('button'); b.textContent = 'Continue anyway';
    b.addEventListener('click', () => document.body.classList.add('hb-portrait-ok'));
    r.append(ph, t, s, b);
    document.body.appendChild(r);
  }

  private requestExit() {
    const v = this.game.player.vehicle as any;
    if (!v || Math.abs(v.speed ?? 0) < 8) { this.game.input.tap('KeyF'); return; }
    this.exitUntil = this.exitUntil > 0 ? 0 : this.game.time + 10; // second tap cancels
    this.btnEls.get('exit')?.classList.toggle('on', this.exitUntil > 0);
  }

  /** Same as KeyX in Weapons (next owned weapon) without KeyX's other meanings (sell house / garage car, paint preview). */
  private nextWeapon() {
    const w = (this.game as any).weapons;
    if (!w?.owned) { this.game.input.tap('KeyX'); return; }
    let n = w.current;
    for (let k = 0; k < w.owned.length; k++) { n = (n + 1) % w.owned.length; if (w.owned[n]) break; }
    w.current = n; w.reloading = 0;
  }

  private reloadOrClose() {
    const g = this.game as any;
    if (g.vendors?.openShop) { this.game.input.tap('KeyE'); return; } // shop menu: E closes it
    const w = g.weapons;
    if (!w?.ammo || w.reloading > 0 || this.game.player.vehicle) return;
    const i = w.current, spec = WEAPONS[i];
    if (!spec || spec.key === 'fists' || w.ammo[i] >= w.magOf(i) || !(w.reserve[i] > 0)) return;
    w.reloading = spec.reload;
  }

  private toggleEmotes(force?: boolean) {
    const el = this.emoteEl; if (!el) return;
    const open = force ?? !el.classList.contains('open');
    el.classList.toggle('open', open);
    this.btnEls.get('emote')?.classList.toggle('on', open);
    if (!open || el.childElementCount) return;
    EMOTES.forEach((name, i) => el.appendChild(this.makeBtn({ name: 'emote-' + name, label: name.toUpperCase(), act: (d) => { if (d) this.emote(i); } }, true)));
  }

  private emote(i: number) {
    this.toggleEmotes(false);
    const g = this.game as any;
    if (this.mode !== 'foot' || !g.emotes?.play?.(i)) return;
    const net = g.net;
    if (net && net.mode !== 'off' && typeof net.sendJson === 'function') { try { net.sendJson({ t: 'emote', id: i }); } catch { /* transport down */ } }
  }

  /** Context chips next to the cluster for key-only prompts: mission retry / abandon, ride invite Y/N, party invite. */
  private updateCtx(m: Mode) {
    const g = this.game as any;
    const chips: Btn[] = [];
    if (m === 'foot' || m === 'car' || m === 'heli') {
      const rides = g.rides, social = g.social, ms = g.missions;
      if (rides?.invite) {
        chips.push({ name: 'ride-yes', label: 'GIVE RIDE ✓', cls: 'go', tap: 'KeyY' });
        chips.push({ name: 'ride-no', label: '✕', cls: 'no', tap: 'KeyN' });
      }
      if (social?.inviteFrom && performance.now() < social.inviteFrom.until) chips.push({ name: 'party-yes', label: 'JOIN PARTY ✓', cls: 'go', act: (d) => { if (d) social.acceptInvite?.(); } });
      if (ms?.retryDef && !ms.run) chips.push({ name: 'retry', label: 'RETRY ↻', cls: 'go', tap: 'KeyY' });
      if (ms?.run) chips.push({ name: 'abandon', label: 'HOLD: QUIT JOB', tap: 'Backspace', hold: 'Backspace' });
      // vehicle jobs that start from a key on desktop (G taxi fare, J delivery route, X race gate)
      const pv = this.game.player.vehicle as any;
      if (m === 'car' && pv && !pv.destroyed) {
        const taxi = g.taxiJobSys;
        if (taxi && pv.kind === 'taxi') chips.push({ name: taxi.active ? 'taxi-end' : 'taxi', label: taxi.active ? 'END FARE' : 'TAXI FARE', cls: taxi.active ? 'no' : 'go', tap: 'KeyG' });
        if (ODD_JOB_KINDS.has(pv.kind) && (TIER === 'full' || MOBILE_KEEP.has('OddJobs'))) chips.push({ name: g.oddJobs ? 'route-end' : 'route', label: g.oddJobs ? 'END ROUTE' : 'START ROUTE', cls: g.oddJobs ? 'no' : 'go', tap: 'KeyJ' });
        // police car / ambulance / fire truck shifts (SideJobs, J): only when that feature is loaded
        if (SHIFTS.has(pv.kind) && (this.shiftEl ??= document.getElementById('side-job'))) chips.push({ name: 'shift', label: 'SHIFT ON / OFF', cls: 'go', tap: 'KeyJ' });
        const race = g.streetRace;
        if (race?.phase === 'idle' && typeof race.nearGate === 'function' && race.nearGate() >= 0) chips.push({ name: 'race', label: 'START RACE', cls: 'go', tap: 'KeyX' });
      }
    }
    const key = chips.map((c) => c.name).join(',');
    if (key !== this.ctxKey && this.ctxEl) {
      // drop held keys of chips that disappear
      for (const el of Array.from(this.ctxEl.children)) { const n = (el as HTMLElement).dataset.btn; if (n) this.btnEls.delete(n); }
      if (this.held.has('Backspace') && !chips.some((c) => c.name === 'abandon')) this.held.delete('Backspace');
      this.ctxEl.textContent = '';
      for (const c of chips) this.ctxEl.appendChild(this.makeBtn(c, true));
      this.ctxKey = key;
    }
    const online = !!g.net?.online;
    const tk = online ? '1' : '0';
    if (tk !== this.topKey) { this.topKey = tk; const b = this.btnEls.get('players'); if (b) b.style.display = online ? '' : 'none'; }
    if (m !== 'foot' && this.emoteEl?.classList.contains('open')) this.toggleEmotes(false);
  }

  /** Play UI: toggle its touch sheet (game.hud.sheet). Stream HUD: Escape for PauseMenu (it ignores Escape while 'locked'). */
  private pause() {
    const sheet = (this.game.hud as any).sheet;
    if (sheet && typeof sheet.toggle === 'function') { sheet.toggle(); return; }
    const inp = this.game.input; inp.locked = false; this.key('Escape'); inp.locked = true;
  }

  private fullscreen() {
    const d = document.documentElement as any;
    try {
      const p = d.requestFullscreen?.({ navigationUI: 'hide' });
      Promise.resolve(p).then(() => (screen.orientation as any)?.lock?.('landscape')).catch(() => { /* not allowed */ });
    } catch { /* not supported (iPhone) */ }
  }

  // ------------------------------------------------------------------ touch handling
  private activity() {
    const g = this.game;
    g.input.lastActivity = performance.now();
    if (!g.started) g.start();
    document.body.classList.add('hb-touch-active');
  }

  private padStart(e: TouchEvent) {
    e.preventDefault();
    this.activity();
    const w = window.innerWidth;
    for (const t of Array.from(e.changedTouches)) {
      if (t.clientX < w * 0.45 && this.stickId < 0) {
        this.stickId = t.identifier; this.sx = t.clientX; this.sy = t.clientY; this.ax = this.ay = 0;
        if (this.stickEl) { this.stickEl.style.left = this.sx + 'px'; this.stickEl.style.top = this.sy + 'px'; this.stickEl.style.display = 'block'; }
        if (this.knob) this.knob.style.transform = '';
      } else if (this.lookId < 0) {
        this.lookId = t.identifier; this.lx = t.clientX; this.ly = t.clientY;
      }
    }
    this.touches = e.touches.length;
  }

  private padMove(e: TouchEvent) {
    e.preventDefault();
    const inp = this.game.input;
    inp.lastActivity = performance.now();
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.stickId) {
        let dx = (t.clientX - this.sx) / STICK_R, dy = (t.clientY - this.sy) / STICK_R;
        const m = Math.hypot(dx, dy); if (m > 1) { dx /= m; dy /= m; }
        this.ax = dx; this.ay = dy;
        if (this.knob) this.knob.style.transform = `translate(${dx * STICK_R}px,${dy * STICK_R}px)`;
      } else if (t.identifier === this.lookId) {
        inp.mouseDX += (t.clientX - this.lx) * LOOK_GAIN;
        inp.mouseDY += (t.clientY - this.ly) * LOOK_GAIN;
        this.lx = t.clientX; this.ly = t.clientY;
      }
    }
  }

  private padEnd(e: TouchEvent) {
    e.preventDefault();
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.stickId) { this.stickId = -1; this.ax = this.ay = 0; if (this.stickEl) this.stickEl.style.display = 'none'; }
      else if (t.identifier === this.lookId) this.lookId = -1;
    }
    this.touches = e.touches.length;
  }

  private hold(code: string, down: boolean) {
    const n = (this.held.get(code) ?? 0) + (down ? 1 : -1);
    if (n > 0) this.held.set(code, n); else this.held.delete(code);
    // down at once, not at our next update: a system that runs earlier in the frame saw the press but not the hold, and
    // HOLD: QUIT JOB never worked
    if (down) { this.owned.add(code); this.game.input.virtual.add(code); }
  }

  private key(code: string) {
    // a real keydown for listeners that use DOM events (PauseMenu's Escape), plus the Input press
    try { window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true })); window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code, bubbles: true })); } catch { /* old browser */ }
  }

  // ------------------------------------------------------------------ per frame
  update(): void {
    if (!this.active) return;
    const g = this.game as any, inp = this.game.input;
    inp.locked = true; // no pointer lock on phones: this is what lets look / fire / aim work
    this.frame++;
    // mode
    const m: Mode = g.pauseMenu?.isOpen || g.hud?.sheet?.isOpen || !g.started ? 'menu' : g.dead ? 'dead' : g.phone?.open ? 'phone' : this.mapOn ? 'map' : g.playerHeli?.flying ? 'heli' : this.game.player.vehicle || g.flying ? 'car' : 'foot';
    if (m !== this.mode) this.setMode(m);
    if (this.mapOn && (g.dead || g.phone?.open || (this.owned.has('Tab') && !inp.virtual.has('Tab')))) { // the map's own close button took the key away
      this.mapOn = false; this.btnEls.get('map')?.classList.remove('on'); }
    // virtual keys: remove only ours, then add the current set
    const want = this.want; want.clear();
    for (const [k] of this.held) want.add(k);
    const ax = this.ax, ay = this.ay, mag = Math.hypot(ax, ay);
    const walk = m === 'foot' && mag > DEAD;
    // in a car the stick is a steering wheel: the further, the sharper (gentle around the middle)
    if (!PAD.on) { // a controller in use writes these itself (PadControls)
      inp.stickX = walk ? ax : 0; inp.stickY = walk ? -ay : 0; inp.driveY = 0;
      inp.steerX = m === 'car' ? stickWheel(this.game.player.vehicle, ax, DEAD) : 0;
    }
    if (mag > DEAD && m !== 'phone' && m !== 'menu' && m !== 'map') {
      if (ax < -0.35) want.add('KeyA'); else if (ax > 0.35) want.add('KeyD');
      if (m === 'car' || m === 'heli') { if (m === 'heli' && ay < -0.35) want.add('KeyW'); else if (m === 'heli' && ay > 0.35) want.add('KeyS'); else if (ay < -0.5) want.add('KeyW'); else if (ay > 0.5) want.add('KeyS'); }
      else {
        if (ay < -0.35) want.add('KeyW'); else if (ay > 0.35) want.add('KeyS');
        if (mag > 0.9 || this.runOn) want.add('ShiftLeft');
      }
    }
    if (this.mapOn) want.add('Tab');
    if (this.exitUntil > 0) {
      const v = this.game.player.vehicle as any;
      if (!v || m !== 'car' || this.game.time > this.exitUntil) this.exitUntil = 0;
      else if (Math.abs(v.speed ?? 0) > 7) { want.add('KeyS'); want.delete('KeyW'); }
      else { this.exitUntil = 0; setTimeout(() => inp.tap('KeyF'), 0); } // between frames: a tap made here is cleared by this frame's endFrame before Game reads F
      if (this.exitUntil <= 0) this.btnEls.get('exit')?.classList.remove('on');
    }
    for (const k of this.owned) if (!want.has(k)) inp.virtual.delete(k);
    for (const k of want) inp.virtual.add(k);
    const o = this.owned; this.owned = want; this.want = o;
    if (this.touches > 0) inp.lastActivity = performance.now();
    if (this.frame % 10 === 0) this.updateCtx(m);
    // hint the CAR button when a car is close (every 10th frame)
    if (m === 'foot' && this.frame % 10 === 0) {
      const near = !!this.game.nearestVehicle(4.2);
      this.btnEls.get('car')?.classList.toggle('pulse', near);
      this.show('car', near);
    }
    if (IS_PLAY && (m === 'foot' || m === 'car') && this.frame % 10 === 0) this.weaponButtons(m);
  }

  private show(name: string, on: boolean) {
    const el = this.btnEls.get(name); if (!el || !IS_PLAY) return;
    const d = on ? '' : 'none'; if (el.style.display !== d) el.style.display = d;
  }
  /** only the buttons that do something now: weapon buttons with a weapon out or in a fight (AIM draws the gun) */
  private weaponButtons(m: Mode) {
    const g = this.game as any, w = g.weapons; if (!w) return;
    const key = WEAPONS[w.current]?.key ?? 'fists', armed = key !== 'fists';
    if (m === 'car') { this.show('shoot', key === 'pistol' || key === 'smg' || (!armed && (g.wanted?.level ?? 0) > 0)); return; }
    const out = armed || !!w.fight;
    this.show('wpn', out); this.show('crouch', out || !!this.game.player.crouch);
    this.show('reload', armed || !!g.vendors?.openShop);
    const fire = this.btnEls.get('fire'), t = armed ? 'FIRE' : 'PUNCH';
    if (fire && fire.textContent !== t) fire.textContent = t;
  }

  debug() {
    return { active: this.active, visible: false, touches: this.touches, mode: this.mode, vehicleSet: this.mode === 'car', keys: [...this.owned], stick: [+this.ax.toFixed(2), +this.ay.toFixed(2)], aim: this.aimOn, map: this.mapOn };
  }
}
