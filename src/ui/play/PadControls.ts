import type { Game } from '../../core/Game';
import { IS_TOUCH } from '../../core/Tier';
import { PAD, PadMap, padSymbol, type PadBase, type PadOver, type PadWorld } from '../../core/PadMap';
import { stickWheel } from '../../physics/TouchSteer';
import { WEAPONS } from '../../systems/Weapons';

/**
 * Controllers for players (made by PlayHud, so never on the stream page). The mapping is in core/PadMap.ts; this file is the browser side:
 * which pad, when it is in use, which menu is up, rumble. Nothing runs per frame while no pad is connected.
 * A pad counts as "in use" from its first press until a key, the mouse or a finger is used; meanwhile body has the class hb-pad.
 */
const SHIFTS = /^(police|ambulance|firetruck)$/, ROUTES = /^(delivery|delivery-flat|van|truck|truck-flat|garbage-truck)$/;
const SONY = /054c|dualshock|dualsense|playstation|sony/i;

export class PadControls implements PadWorld {
  // PadWorld, refreshed every frame
  base: PadBase = 'foot'; over: PadOver = ''; speed = 0; aiming = false; gainX = 1; gainY = 1; promptKey = ''; special = '';
  private map_ = new PadMap();
  private count = 0;
  private index = -1;
  private last = 0;
  private mapOn = false;
  private root: Element | null = null; private sel = 0; private marked: Element | null = null; private rows = '';
  private hp = -1; private quiet = 0;

  /** promptKey_: the key code the prompt on screen asks for */
  constructor(private game: Game, private promptKey_: () => string) {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    window.addEventListener('gamepadconnected', () => { this.recount(); });
    window.addEventListener('gamepaddisconnected', () => { this.recount(); });
    const off = () => { if (PAD.on) this.use(false); };
    window.addEventListener('keydown', (e) => { if (e.isTrusted) off(); }, true);
    window.addEventListener('mousedown', off, true);
    window.addEventListener('touchstart', off, { capture: true, passive: true });
    window.addEventListener('mousemove', (e) => { if (PAD.on && Math.abs(e.movementX) + Math.abs(e.movementY) > 6) off(); }, true);
    this.recount();
    const bus = game.bus;
    bus.on('impact', (e) => { if (PAD.on && e.vehicle === game.player.vehicle) this.rumble(Math.min(1, (e.force / e.vehicle.spec.mass - 20) / 130), 160); });
    bus.on('shot', (e) => { if (PAD.on && e.byPlayer) this.rumble(0.22, 60); });
    bus.on('explosion', (e) => { if (PAD.on) this.rumble(1 - e.position.distanceTo(game.player.position) / 45, 320); });
    bus.on('playerDied', () => { if (PAD.on) this.rumble(1, 500); });
  }

  private pads(): (Gamepad | null)[] { try { return navigator.getGamepads() as (Gamepad | null)[]; } catch { return []; } } // blocked in some embedded pages
  private recount() {
    this.count = 0;
    for (const p of this.pads()) if (p && this.fits(p)) this.count++;
    this.game.input.poll = this.count ? this.poll : null;
    if (!this.count) { this.index = -1; if (PAD.on) this.use(false); }
  }
  /** the browser knows its layout, or it looks like the usual one. Wheels, flight sticks and foot pedals report other shapes */
  private fits(p: Gamepad) { return p.mapping === 'standard' || (p.axes.length >= 4 && p.buttons.length >= 16); }

  private use(on: boolean) {
    const inp = this.game.input;
    PAD.on = on;
    document.body.classList.toggle('hb-pad', on);
    if (!on) { this.map_.release(inp); this.setMap(false); this.mark(null); inp.locked = IS_TOUCH || !!document.pointerLockElement; }
  }

  /** start of every frame, before the game reads any input */
  private poll = () => {
    const now = performance.now(), dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    const list = this.pads(), m = this.map_, g = this.game as any, inp = this.game.input;
    let p = this.index >= 0 ? list[this.index] : null;
    if (!p?.connected) { p = null; for (let i = 0; i < list.length; i++) { const q = list[i]; if (q?.connected && this.fits(q)) { p = q; this.index = i; break; } } }
    if (!p) return;
    if (!PAD.on && list.length > 1) for (let i = 0; i < list.length; i++) { const q = list[i]; if (q && q !== p && q.connected && this.fits(q) && pressed(q)) { p = q; this.index = i; break; } }
    m.read(p);
    if (m.used) {
      inp.lastActivity = now;
      if (!PAD.on) { PAD.sony = SONY.test(p.id); this.use(true); if (g.started && !m.hit) return; }
      if (!g.started && m.hit && !g.joinScreen?.pending) { this.game.start(); m.release(inp); return; }
    }
    if (!PAD.on) return;
    this.look(g);
    m.apply(inp, this, dt);
    this.hurt();
  };

  /** what is on screen and what the player sits in */
  private look(g: any) {
    const inp = this.game.input, pv = this.game.player.vehicle as any, hud = g.hud;
    this.base = g.playerHeli?.flying ? 'heli' : g.planes?.flying ? 'plane' : pv || g.flying ? 'car' : 'foot';
    this.speed = pv?.speed ?? 0;
    const w = g.weapons;
    this.aiming = !!w?.aiming;
    const gain = inp.lookGain > 0 ? inp.lookGain : 1;
    this.gainX = gain * (inp.invertX ? -1 : 1); this.gainY = gain * (inp.invertY ? -1 : 1);
    this.promptKey = this.promptKey_();
    if (this.mapOn && (!inp.virtual.has('Tab') || g.dead || g.phone?.open || hud?.sheet?.isOpen)) this.setMap(false);
    let root: Element | null = null, rows = 'button:not([hidden]):not([disabled]),input,select', over: PadOver = '';
    if (g.joinScreen?.pending) root = document.getElementById('hb-join');
    else if (!g.started) over = 'none';
    else if (hud?.sheet?.isOpen) root = hud.sheet.el;
    else if (g.gunShop?.isOpen || g.wardrobe?.isOpen || g.creator?.isOpen) over = 'keys';
    else if (g.dead || g.photoMode?.active || g.chat?.isOpen || g.save?.mode) over = 'none';
    else if (g.vendors?.openShop) { root = document.getElementById('vendor-menu'); rows = '.vendor-row'; }
    else if (g.dialogue?.playing && g.dialogue.choicesEl?.childElementCount) root = g.dialogue.choicesEl;
    else if (g.phone?.open) over = 'phone';
    else if (this.mapOn) over = 'map';
    else if (DEALER.el?.classList.contains('on')) { root = DEALER.el; rows = '.dealer-row'; }
    else if (!DEALER.el && g.dealership) DEALER.el = document.getElementById('dealer-menu');
    if (root) over = 'list';
    if (root !== this.root) { this.root = root; this.sel = 0; this.mark(null); }
    this.rows = rows;
    if (root && !this.marked?.isConnected) this.move(0); // shops write their rows anew after a purchase
    this.over = over;
    inp.locked = IS_TOUCH || (over !== 'list' && over !== 'keys' && over !== 'none'); // look and fire ask for the mouse lock
    this.special = this.specialKey(g, pv);
  }

  /** D-pad down: what a phone shows as a chip beside the buttons (TouchControls.updateCtx) */
  private specialKey(g: any, pv: any): string {
    const ms = g.missions;
    if (g.rides?.invite || (ms?.retryDef && !ms.run)) return 'KeyY';
    if (ms?.run) return 'Backspace';
    if (!pv || pv.destroyed || this.base !== 'car') return '';
    if (g.taxiJobSys && pv.kind === 'taxi') return 'KeyG';
    const race = g.streetRace;
    if (race?.phase === 'idle' && typeof race.nearGate === 'function' && race.nearGate() >= 0) return 'KeyX';
    return ROUTES.test(pv.kind) || SHIFTS.test(pv.kind) ? 'KeyJ' : '';
  }

  wheel(x: number) { return stickWheel(this.game.player.vehicle, x, 0); }

  nextWeapon() {
    const w = (this.game as any).weapons; if (!w?.owned) return;
    let n = w.current;
    for (let k = 0; k < WEAPONS.length; k++) { n = (n + 1) % WEAPONS.length; if (w.owned[n]) break; }
    w.current = n; w.reloading = 0;
  }

  // ------------------------------------------------------------------ menus made of buttons
  menu(on: 'start' | 'back' | 'ok' | 'up' | 'down' | 'left' | 'right') {
    const g = this.game as any, sheet = g.hud?.sheet;
    if (on === 'start') {
      if (this.mapOn) this.setMap(false); else if (sheet?.isOpen) sheet.close(); else if (this.over === '' || this.over === 'phone') sheet?.open?.();
    } else if (on === 'back') {
      if (sheet?.isOpen) sheet.close();
      else if (this.over === 'keys') { try { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true })); } catch { /* old browser */ } }
      else if (g.vendors?.openShop) this.game.input.tap('KeyE');
      else if (this.root && this.root === DEALER.el) this.game.input.tap('KeyY');
    } else if (on === 'ok') (this.marked as HTMLElement | null)?.click();
    else {
      const el = this.marked as HTMLInputElement | null, side = on === 'left' || on === 'right';
      if (side && el?.type === 'range') { if (on === 'left') el.stepDown(); else el.stepUp(); el.dispatchEvent(new Event('input', { bubbles: true })); }
      else this.move(on === 'up' || on === 'left' ? -1 : 1);
    }
  }
  private move(by: number) {
    const all = this.root?.querySelectorAll(this.rows); if (!all?.length) { this.mark(null); return; }
    this.sel = (this.sel + by + all.length) % all.length;
    this.mark(all[this.sel]);
  }
  private mark(el: Element | null) {
    if (el === this.marked) return;
    this.marked?.classList.remove('hb-padsel'); this.marked = el;
    el?.classList.add('hb-padsel'); el?.scrollIntoView?.({ block: 'nearest' });
  }

  // ------------------------------------------------------------------ map
  private setMap(on: boolean) { if (on === this.mapOn) return; this.mapOn = on; const v = this.game.input.virtual; if (on) v.add('Tab'); else v.delete('Tab'); }
  map(on: 'toggle' | 'mark' | 'in' | 'out') { if (on === 'toggle') this.setMap(!this.mapOn); else (this.game as any).bigMap?.pad(0, 0, on); }
  pan(dx: number, dy: number) { (this.game as any).bigMap?.pad(dx, dy, ''); }

  // ------------------------------------------------------------------ rumble, where the browser has it
  private hurt() {
    const p = this.game.player, hp = p.health + p.armor;
    if (this.hp >= 0 && this.hp - hp > 2) this.rumble(0.25 + (this.hp - hp) / 40, 130);
    this.hp = hp;
  }
  private rumble(strength: number, ms: number) {
    const now = performance.now();
    if (!(strength > 0.08) || now < this.quiet) return;
    const a = (this.pads()[this.index] as any)?.vibrationActuator;
    if (typeof a?.playEffect !== 'function') return;
    this.quiet = now + 90;
    const s = Math.min(1, strength);
    try { a.playEffect('dual-rumble', { duration: ms, strongMagnitude: s, weakMagnitude: s * 0.6 })?.catch?.(() => { /* not on this pad */ }); } catch { /* not on this pad */ }
  }

  debug() { return { active: PAD.on, visible: PAD.on, pads: this.count, base: this.base, over: this.over, x: padSymbol('KeyE') }; }
}

const DEALER: { el: HTMLElement | null } = { el: null };
function pressed(p: Gamepad) { for (let i = 0; i < p.buttons.length; i++) if (p.buttons[i].pressed) return true; return false; }
