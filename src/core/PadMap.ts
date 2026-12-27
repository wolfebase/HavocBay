/**
 * A game controller (standard mapping, W3C Gamepad API) as the same input the keys and the thumbs give. Pure: no DOM, no game, no allocation
 * per frame. PadControls.ts (player pages only) feeds it a pad and a PadWorld. Test with a made-up pad: node tools/pad-map.test.mjs
 *
 *            on foot                     in a car (boat, plane)       helicopter
 *  L stick   walk, full push = run       steer (plane: bank, pitch)   fly
 *  R stick   camera                      camera                       camera
 *  RT / LT   fire / aim                  gas / brake, analogue        up / down
 *  A         jump                        handbrake                    up
 *  B         crouch                      horn                         down
 *  X         the action on the prompt
 *  Y         get in                      get out (brakes first)       get out
 *  LB / RB   grenade / reload            shoot / nitro                - / fast
 *  D-pad     right next offer, up phone, left next weapon (vehicle: flip), down the special action (retry, ride, hold = quit the job)
 *  Start pause, View map (left stick moves it, A sets the mark, up / down zoom)
 */
export interface PadLike { readonly axes: readonly number[]; readonly buttons: readonly { readonly pressed: boolean; readonly value: number }[] }
/** the part of core/Input.ts a pad writes */
export interface PadInput {
  stickX: number; stickY: number; steerX: number; driveY: number; mouseDX: number; mouseDY: number;
  mouseDown: boolean[]; mousePressed: boolean[]; virtual: Set<string>; tap(code: string): void;
}
export type PadBase = 'foot' | 'car' | 'plane' | 'heli';
/** '' = playing; keys = a menu that listens to the arrow keys; list = a menu made of buttons */
export type PadOver = '' | 'phone' | 'map' | 'keys' | 'list' | 'none';
export interface PadWorld {
  base: PadBase; over: PadOver;
  speed: number;        // m/s of the car, + = forward
  aiming: boolean;
  gainX: number; gainY: number; // look speed, with the sign of the player's settings
  promptKey: string;    // the key the prompt asks for ('' = none)
  special: string;      // the key behind D-pad down now ('' = nothing)
  wheel(x: number): number;      // stick -> steering, the same curve and road-line help as the thumb
  nextWeapon(): void;
  menu(on: 'start' | 'back' | 'ok' | 'up' | 'down' | 'left' | 'right'): void;
  map(on: 'toggle' | 'mark' | 'in' | 'out'): void;
  pan(dx: number, dy: number): void;
}

export const PAD = { on: false, sony: false }; // on: the pad was used last (prompts show its symbols, touch buttons are hidden)
export const B = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, START: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;

const XBOX: Record<string, string> = { KeyE: 'X', KeyF: 'Y', Space: 'A', KeyC: 'B', KeyR: 'RB', KeyZ: 'D-pad up', Period: 'D-pad right', Tab: 'View' };
const SONY: Record<string, string> = { KeyE: '□', KeyF: '△', Space: '✕', KeyC: '○', KeyR: 'R1', KeyZ: 'D-pad up', Period: 'D-pad right', Tab: 'Create' };
/** what to print for a key while a pad is in use. X presses whatever key the prompt asks for, so every other key reads as X */
export function padSymbol(code: string): string { const t = PAD.sony ? SONY : XBOX; return t[code] ?? t.KeyE; }

/** centre of the sticks that does nothing; a worn stick rests at 0.1 or so */
export const DEAD = 0.16;
const FULL = 0.94, TRIGGER = 0.06, RUN = 0.93, KEY = 0.35, WAKE = 0.4;
const LOOK_X = 1200, LOOK_Y = 760; // mouse units a second at full stick (about 2.9 and 1.5 rad/s)
const TRIGGERS = (1 << B.LT) | (1 << B.RT);
const NAV = (1 << B.UP) | (1 << B.DOWN) | (1 << B.LEFT) | (1 << B.RIGHT);
const EXIT_SLOW = 7, EXIT_ASK = 8, EXIT_WAIT = 10;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const num = (v: number | undefined) => (typeof v === 'number' && v === v ? clamp(v, -1, 1) : 0);

export class PadMap {
  lx = 0; ly = 0; rx = 0; ry = 0; lt = 0; rt = 0; // after the dead zone; y: + = forward / up
  /** something was moved or pressed this frame, clearly enough to be a hand */
  used = false;
  hit = 0;
  private down = 0;
  /** held since before the last change of mode: does nothing until let go */
  private stale = 0;
  private navWas = 0;
  private base: PadBase = 'foot';
  private over: PadOver = '';
  private leaving = 0;
  private keys = 0; private keysWas = 0;
  private xKey = 'KeyE'; private sKey = '';
  private fire = false; private aim = false;

  /** sticks, triggers and button edges of this frame */
  read(p: PadLike): void {
    const a = p.axes, b = p.buttons;
    this.stick(num(a[0]), num(a[1]), true); this.stick(num(a[2]), num(a[3]), false);
    this.lt = trigger(b[B.LT]); this.rt = trigger(b[B.RT]);
    let d = 0;
    for (let i = 0; i < 16; i++) { const q = b[i]; if (q && (q.pressed || q.value > 0.5)) d |= 1 << i; }
    this.hit = d & ~this.down; this.down = d; this.stale &= d;
    this.used = this.hit !== 0 || this.lt > KEY || this.rt > KEY || Math.abs(num(a[0])) > WAKE || Math.abs(num(a[1])) > WAKE || Math.abs(num(a[2])) > WAKE || Math.abs(num(a[3])) > WAKE;
  }

  /** round dead zone: the direction stays exact, the travel starts at 0 behind it */
  private stick(x: number, y: number, left: boolean) {
    const m = Math.sqrt(x * x + y * y), k = m <= DEAD ? 0 : Math.min(1, (m - DEAD) / (FULL - DEAD)) / m;
    if (left) { this.lx = x * k; this.ly = -y * k; } else { this.rx = x * k; this.ry = -y * k; }
  }

  private held(i: number) { return ((this.down & ~this.stale) >> i & 1) === 1; }
  private was(i: number) { return (this.hit >> i & 1) === 1; }

  /** writes this frame's input. Call before anything reads it */
  apply(inp: PadInput, w: PadWorld, dt: number): void {
    if (w.base !== this.base) { this.stale = this.down & ~this.hit; this.base = w.base; this.leaving = 0; }
    if (w.over !== this.over) { this.stale |= this.down & ~this.hit & ~TRIGGERS; if (w.over === 'keys' || w.over === 'list' || w.over === 'none' || this.over !== 'phone' && this.over !== 'map' && this.over !== '') this.stale |= this.down & ~this.hit; this.over = w.over; }
    this.keys = 0;
    let sx = 0, sy = 0, wheel = 0, drive = 0, fire = false, aim = false;
    const over = w.over, free = over === '' || over === 'phone', foot = w.base === 'foot';

    // the sticks as arrows in a menu
    const nav = (this.ly > 0.6 ? 1 << B.UP : 0) | (this.ly < -0.6 ? 1 << B.DOWN : 0) | (this.lx < -0.6 ? 1 << B.LEFT : 0) | (this.lx > 0.6 ? 1 << B.RIGHT : 0);
    const go = (this.hit & NAV) | (over === 'keys' || over === 'list' || (over === 'phone' && foot) ? nav & ~this.navWas : 0);
    this.navWas = nav;

    if (free && !(over === 'phone' && foot)) {
      const lx = this.lx, ly = this.ly;
      if (foot) {
        sx = lx; sy = ly;
        if (lx * lx + ly * ly > RUN * RUN) this.key(K.ShiftLeft);
        this.wasd(lx, ly);
      } else if (w.base === 'heli') {
        wheel = lx; drive = ly; this.wasd(lx, ly);
        if (this.held(B.RT) || this.rt > KEY) this.key(K.Space);
        if (this.held(B.LT) || this.lt > KEY) this.key(K.KeyC);
      } else {
        wheel = w.base === 'car' ? w.wheel(lx) : lx;
        this.wasd(lx, 0);
        if (w.base === 'plane') this.key(ly < -KEY ? K.ArrowDown : ly > KEY ? K.ArrowUp : 0);
      }
    }
    if ((w.base === 'car' || w.base === 'plane') && (free || over === 'map')) {
      drive = (this.stale >> B.RT & 1 ? 0 : this.rt) - (this.stale >> B.LT & 1 ? 0 : this.lt);
      if (this.leaving > 0 && w.base === 'car') {
        this.leaving -= dt;
        if (Math.abs(w.speed) <= EXIT_SLOW) { this.leaving = 0; inp.tap('KeyF'); } else drive = w.speed > 0 ? -1 : 1;
      }
      if (drive > KEY) this.key(K.KeyW); else if (drive < -KEY) this.key(K.KeyS);
    }
    if (free) {
      const g = w.aiming ? 0.5 : 1, rx = this.rx, ry = this.ry; // squared: fine near the middle, quick at the edge
      inp.mouseDX += rx * Math.abs(rx) * LOOK_X * w.gainX * g * dt;
      inp.mouseDY -= ry * Math.abs(ry) * LOOK_Y * w.gainY * g * dt;
    }

    if (over === '') {
      if (this.held(B.A)) this.key(K.Space);
      if (this.was(B.A)) inp.tap('Space');
      if (this.was(B.X)) { this.xKey = w.promptKey && w.promptKey !== 'KeyF' ? w.promptKey : 'KeyE'; inp.tap(this.xKey); }
      if (this.held(B.X)) this.keys |= X_HELD;
      if (this.was(B.B)) inp.tap(w.base === 'car' ? 'KeyH' : 'KeyC');
      if (this.held(B.B)) this.key(w.base === 'car' ? K.KeyH : K.KeyC);
      if (this.was(B.Y)) {
        if (w.base === 'car' && Math.abs(w.speed) >= EXIT_ASK) this.leaving = this.leaving > 0 ? 0 : EXIT_WAIT; // a second press: stay in
        else inp.tap('KeyF');
      }
      if (foot) {
        aim = this.held(B.LT); fire = this.held(B.RT);
        if (this.was(B.LB)) inp.tap('KeyG');
        if (this.was(B.RB)) inp.tap('KeyR');
      } else {
        fire = this.held(B.LB) && w.base === 'car';
        if (this.held(B.RB)) this.key(K.ShiftLeft);
      }
      if (this.was(B.RIGHT)) inp.tap('Period');
      if (this.was(B.UP)) inp.tap('KeyZ');
      if (this.was(B.LEFT)) { if (foot) w.nextWeapon(); else inp.tap('KeyR'); }
      if (this.held(B.LEFT) && !foot) this.key(K.KeyR);
      if (this.was(B.DOWN) && w.special) { this.sKey = w.special; inp.tap(this.sKey); }
      if (this.held(B.DOWN) && this.sKey) this.keys |= S_HELD; else this.sKey = '';
    } else if (over === 'phone' || over === 'keys') {
      if (go >> B.UP & 1) inp.tap('ArrowUp'); if (go >> B.DOWN & 1) inp.tap('ArrowDown');
      if (go >> B.LEFT & 1) inp.tap('ArrowLeft'); if (go >> B.RIGHT & 1) inp.tap('ArrowRight');
      if (this.was(B.A)) inp.tap('Enter');
      if (this.was(B.B)) { if (over === 'phone') inp.tap('Backspace'); else w.menu('back'); }
    } else if (over === 'list') {
      if (go >> B.UP & 1) w.menu('up'); if (go >> B.DOWN & 1) w.menu('down'); if (go >> B.LEFT & 1) w.menu('left'); if (go >> B.RIGHT & 1) w.menu('right');
      if (this.was(B.A)) w.menu('ok'); if (this.was(B.B)) w.menu('back');
    } else if (over === 'map') {
      if (this.lx || this.ly) w.pan(this.lx * 700 * dt, -this.ly * 700 * dt);
      if (this.was(B.UP)) w.map('in'); if (this.was(B.DOWN)) w.map('out'); if (this.was(B.A)) w.map('mark'); if (this.was(B.B)) w.map('toggle');
    }
    if (this.was(B.START)) w.menu('start');
    if (this.was(B.VIEW) && (over === '' || over === 'map')) w.map('toggle');

    inp.stickX = sx; inp.stickY = sy; inp.steerX = wheel; inp.driveY = drive;
    if (fire && !this.fire) inp.mousePressed[0] = true;
    if (aim && !this.aim) inp.mousePressed[2] = true;
    if (fire !== this.fire || fire) inp.mouseDown[0] = fire;
    if (aim !== this.aim || aim) inp.mouseDown[2] = aim;
    this.fire = fire; this.aim = aim;
    this.write(inp);
  }

  /** the pad is out of use: let go of everything it holds */
  release(inp: PadInput): void {
    this.keys = 0; this.write(inp);
    if (this.fire) inp.mouseDown[0] = false; if (this.aim) inp.mouseDown[2] = false;
    this.fire = this.aim = false; this.leaving = 0; this.stale = this.down;
    inp.stickX = inp.stickY = inp.steerX = inp.driveY = 0;
  }

  private wasd(x: number, y: number) {
    if (x < -KEY) this.key(K.KeyA); else if (x > KEY) this.key(K.KeyD);
    if (y > KEY) this.key(K.KeyW); else if (y < -KEY) this.key(K.KeyS);
  }
  private key(bit: number) { this.keys |= bit; }
  private xOn = ''; private sOn = '';
  /** held keys for everything that asks down(): only the pad's own ones are ever taken away */
  private write(inp: PadInput) {
    const k = this.keys, was = this.keysWas, v = inp.virtual;
    const x = k & X_HELD ? this.xKey : '', s = k & S_HELD ? this.sKey : '';
    if (this.xOn && this.xOn !== x) v.delete(this.xOn);
    if (this.sOn && this.sOn !== s) v.delete(this.sOn);
    if (k !== was) for (let i = 0; i < CODES.length; i++) { const b = 1 << i; if (was & b && !(k & b)) v.delete(CODES[i]); }
    for (let i = 0; i < CODES.length; i++) if (k & 1 << i) v.add(CODES[i]);
    if (x) v.add(x); if (s) v.add(s);
    this.xOn = x; this.sOn = s; this.keysWas = k;
  }
}

const CODES = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'KeyC', 'KeyH', 'KeyR', 'ArrowUp', 'ArrowDown'];
const K = { KeyW: 1, KeyA: 2, KeyS: 4, KeyD: 8, Space: 16, ShiftLeft: 32, KeyC: 64, KeyH: 128, KeyR: 256, ArrowUp: 512, ArrowDown: 1024 };
const X_HELD = 1 << 20, S_HELD = 1 << 21;

function trigger(b: { readonly pressed: boolean; readonly value: number } | undefined): number {
  if (!b) return 0;
  const v = b.value > 0 ? b.value : b.pressed ? 1 : 0; // a pad with plain switches for triggers
  return v <= TRIGGER ? 0 : Math.min(1, (v - TRIGGER) / (0.97 - TRIGGER));
}
