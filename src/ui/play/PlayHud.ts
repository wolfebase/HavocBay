// The PLAY HUD: what a real player sees (phones first, desktop scaled up). Built instead of the stream HUD when
// UI_MODE === 'play' (see ./mode.ts and the one line in Game.ts). It implements the old HUD's public API
// (toast, prompt, region, setMode, hideTitle, update, cycleFeed, feedLabel, showControls), so the ~400 systems
// that call game.hud.* need no edits. None of the stream furniture is created: no LOCAL MODEL panel (no /__devfeed
// polling), no autopilot banner, no showcase captions, no challenge chips, no fps line (unless ?debug).
// Cost: one cheap update per frame that writes the DOM only when a value changes; a 4 Hz scan adopts legacy panels.
// Layout zones and tokens are published in docs/PHONE_PUSH_STATUS.md (PLAYER UI ENGINEER).
import { promptFace } from '../Faces';
import type { Game } from '../../core/Game';
import type { HUD, HudMode, RegionName } from '../HUD';
import { IS_MOBILE, IS_TOUCH } from '../../core/Tier';
import { setClass, setText } from '../dom';
import { DEBUG_UI } from './mode';
import { PLAY_TOKENS_CSS } from './tokens';
import { PlayMap } from './PlayMap';
import { PlayBigMap } from './PlayBigMap';
import { Toasts } from './Toasts';
import { PlaySheet } from './PlaySheet';
import { PlayOverlays } from './PlayOverlays';
import { LegacyHints } from './LegacyHints';
import { FirstSteps } from './FirstSteps';
import { touchText } from './touchText';
import { offerText } from './OfferText';
import { PadControls } from './PadControls';
import { rookieClock } from '../../core/Wallet';
import { PAD, padSymbol } from '../../core/PadMap';
import { Calm } from './Calm';
import { FootShadow } from './FootShadow';
import { Unstuck } from './Unstuck';
import { HudArbiter, isInternal } from '../HudArbiter';
import playCss from './play.css?inline';
import calmCss from './calm.css?inline';

/** Compile-time proof that the play HUD answers every call the game makes on game.hud. */
export type HudApi = Pick<HUD, 'toast' | 'prompt' | 'region' | 'setMode' | 'hideTitle' | 'cycleFeed' | 'feedLabel' | 'showControls' | 'update' | 'claim'>;

/** Legacy panels other systems create by id -> play slot. Everything else they create keeps its own place;
 *  the stream-only ones are hidden by play.css. */
const ADOPT: [string, 'tc' | 'tr' | 'bc'][] = [
  ['venue-banner', 'tc'], ['mh-obj', 'tc'], ['mh-aband', 'tc'], ['street-race', 'tc'], ['bounty', 'tc'], ['taxi-job', 'tc'],
  ['heli-hud', 'tr'], ['craft-hud', 'tr'],
  ['mh-offer', 'bc'], ['mh-cap', 'bc'], ['heli-prompt', 'bc'], ['craft-prompt', 'bc'], ['shop-hint', 'bc'], ['garage-panel', 'bc'], ['hint-card', 'bc'],
];

const OWN_IDS = new Set(ADOPT.map((a) => a[0]));

const DESK_HINTS: Record<string, string> = {
  foot: '<b>WASD</b> move <b>F</b> car <b>E</b> use <b>RMB</b> aim <b>Tab</b> map <b>Esc</b> menu',
  drive: '<b>W S</b> gas brake <b>A D</b> steer <b>Space</b> drift <b>Shift</b> nitro <b>F</b> exit',
  fly: '<b>W S A D</b> fly <b>Space</b> climb <b>C</b> descend <b>F</b> exit',
};

const padHint = (ctx: string) => { const s = padSymbol, rt = PAD.sony ? 'R2' : 'RT', lt = PAD.sony ? 'L2' : 'LT';
  return ctx === 'foot' ? `<b>${s('KeyF')}</b> car <b>${s('KeyE')}</b> use <b>${lt}</b> aim <b>${s('Tab')}</b> map`
    : ctx === 'drive' ? `<b>${rt}</b> gas <b>${lt}</b> brake <b>${s('Space')}</b> drift <b>${s('KeyR')}</b> nitro <b>${s('KeyF')}</b> exit`
      : `<b>${rt}</b> up, gas <b>${lt}</b> down, brake <b>${s('KeyF')}</b> exit`; };

const fmtCash = (n: number) => '$' + Math.floor(n).toLocaleString('en-US');

export class PlayHud implements HudApi {
  private ui: HTMLElement;
  private mode: HudMode = 'play';
  private slots = {} as Record<'tl' | 'tc' | 'tr' | 'bc' | 'hidden', HTMLElement>;
  private e = {} as Record<string, HTMLElement>;
  private map: PlayMap; private bigMap: PlayBigMap;
  private toasts = new Toasts();
  private feet: FootShadow | null = null;
  readonly unstuck: Unstuck;
  private first: FirstSteps;
  readonly sheet: PlaySheet;
  /** one message at the top, one hint at the bottom, a free middle (Calm.ts; off: ?msgs=old) */
  readonly calm: Calm;
  private ov: PlayOverlays;
  private lh: LegacyHints;
  private flowSlots: HTMLElement[] = [];
  private adopted = new Set<string>();
  private arbiter: HudArbiter;
  private chipDone = false;
  private pvpDone = false;
  private scanT = 0;
  private lastNow = performance.now();
  private fpsAcc = 0; private fpsN = 0;
  // last written values
  private cash = -1; private cashFlash = 0; private wanted = -1; private district = ''; private clock = '';
  private hp = -1; private ar = -1; private wpnKey = ''; private spd = -1; private vehName = ''; private vhp = -1;
  // prompt
  private promptText = '';
  private parsedText = ''; private parsedKey = ''; private parsedLabel = '';
  private clockMin = -1; private wA = -2; private wR = -2; private wCur = -2; private wRel = false; private wOn = false;
  private pKey = ''; private pLabel = ''; private pHold = 0; private pShown = '';
  private holding = false;
  pad!: PadControls; private padWas = false;
  private hintCtx = ''; private hintUntil = 0;

  constructor(private game: Game) {
    const st = document.createElement('style');
    st.id = 'hb-play-style';
    st.textContent = PLAY_TOKENS_CSS + '\n' + playCss + '\n' + calmCss;
    document.head.appendChild(st);
    const b = document.body.classList;
    b.add('hb-play', IS_TOUCH ? 'hb-play-touch' : 'hb-play-desk');
    if (DEBUG_UI) b.add('hb-debug');
    this.ui = document.getElementById('ui')!;
    this.ui.dataset.mode = 'menu';
    this.ui.innerHTML = `
      <div id="hb-hud">
        <div class="hb-slot" id="hb-tl">
          <div id="hb-status">
            <div id="hb-where"><span id="hb-district"></span><span id="hb-clock"></span></div>
            <div class="hb-bar" id="hb-hp"><i></i></div>
            <div class="hb-bar" id="hb-ar"><i></i></div>
          </div>
        </div>
        <div class="hb-slot" id="hb-tc"></div>
        <div class="hb-slot" id="hb-tr">
          <div id="hb-cash">$0</div>
          <div id="hb-stars" aria-label="Wanted level"><i></i><i></i><i></i><i></i><i></i></div>
          <div id="hb-weapon"><span id="hb-wname"></span><span id="hb-ammo"></span></div>
        </div>
        <div class="hb-slot" id="hb-bc">
          <button id="hb-prompt" type="button"><kbd></kbd><i class="hb-face" style="display:none"></i><span></span><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg><i id="hb-more" role="button" aria-label="Next thing to do here"><kbd>.</kbd><b></b><small>more</small></i></button>
          <div id="hb-speed"><div id="hb-vname"></div><div id="hb-kmh"><b>0</b><small>km/h</small></div><div class="hb-bar" id="hb-vhp"><i></i></div></div>
        </div>
        <div id="hb-keys"></div>
      </div>
      <div class="hb-slot" id="hb-hidden"></div>
      <div id="devfeed" hidden></div><div id="chips" hidden></div>
      <div id="fps"${DEBUG_UI ? '' : ' hidden'}></div>`;
    const q = (id: string) => document.getElementById(id)!;
    for (const id of ['hb-tl', 'hb-tc', 'hb-tr', 'hb-bc', 'hb-hidden']) this.slots[id.slice(3) as 'tl'] = q(id);
    for (const id of ['hb-district', 'hb-clock', 'hb-hp', 'hb-ar', 'hb-cash', 'hb-stars', 'hb-weapon', 'hb-wname', 'hb-ammo', 'hb-prompt', 'hb-speed', 'hb-vname', 'hb-kmh', 'hb-vhp', 'hb-keys', 'fps']) this.e[id] = q(id);
    this.e.hpFill = this.e['hb-hp'].firstElementChild as HTMLElement;
    this.e.arFill = this.e['hb-ar'].firstElementChild as HTMLElement;
    this.e.vhpFill = this.e['hb-vhp'].firstElementChild as HTMLElement;
    this.e.kmhNum = this.e['hb-kmh'].firstElementChild as HTMLElement;
    this.e.pKey = this.e['hb-prompt'].querySelector('kbd') as HTMLElement;
    this.e.pLabel = this.e['hb-prompt'].querySelector('span') as HTMLElement;
    this.e.pRing = this.e['hb-prompt'].querySelector('circle') as unknown as HTMLElement;
    this.bigMap = new PlayBigMap(game);
    this.map = new PlayMap(game, IS_MOBILE || IS_TOUCH);
    this.slots.tl.insertBefore(this.map.el, this.slots.tl.firstChild);
    this.first = new FirstSteps(game);
    this.unstuck = new Unstuck(game);
    this.slots.tc.append(this.toasts.el, this.first.el);
    this.calm = new Calm(game, this.slots.tc, this.slots.bc, this.toasts, () => this.first.newcomer);
    this.toasts.ctx = this.calm;
    this.sheet = new PlaySheet(game);
    this.ov = new PlayOverlays(game);
    // full-screen layers live on <body> (not inside #ui's stacking context) so they can sit above the touch buttons (z 40)
    document.body.append(this.sheet.el, ...this.ov.els);
    this.lh = new LegacyHints(this.ui, this.slots.bc);
    this.flowSlots = [this.slots.tc, this.slots.tr, this.slots.bc];
    this.arbiter = new HudArbiter(game, [{ host: this.slots.bc, cap: IS_TOUCH ? 1 : 2 }, { host: this.slots.tc, cap: 1 }, { host: this.slots.tr, cap: 1 }], this.slots.bc, this.slots.tc,
      (e) => e.id.startsWith('hb-') || OWN_IDS.has(e.id));
    this.wirePrompt();
    // A real player is never driven by the idle demo autopilot, and the showreel never cuts their camera.
    (game.autopilot as any).noIdle = true;
    this.pad = new PadControls(game, () => (this.pShown ? this.pKey : ''));
    // Escape: close the sheet, or open it (the touch PAUSE button sends Escape too; PauseMenu delegates here as well).
    window.addEventListener('keydown', (ev) => {
      if (ev.code !== 'Escape' || ev.repeat) return;
      if (this.sheet.isOpen) { ev.preventDefault(); ev.stopImmediatePropagation(); this.sheet.close(); return; }
      if (!this.canOpenSheet()) return;
      if (this.game.input.locked && !IS_TOUCH) return; // the lock exit opens it (PauseMenu's pointerlockchange delegates)
      ev.preventDefault(); ev.stopImmediatePropagation();
      this.sheet.open();
    }, true);
    game.bus.on('playerDied', (ev) => this.ov.died(ev?.cause ?? ''));
  }

  // ------------------------------------------------------------------ old HUD API
  get localPanel() { return null; }
  region(name: RegionName): HTMLElement {
    return name === 'tc' ? this.slots.tc : name === 'tr' || name === 'br' ? this.slots.tr : name === 'bc' ? this.slots.bc : this.slots.hidden;
  }
  /** Game.addSystem / FeatureStreamer seam: see HudArbiter.claim */
  claim(name: string, sys: unknown) { this.arbiter.claim(name, sys); }
  setMode(m: HudMode) { if (m !== this.mode || this.ui.dataset.mode !== m) { this.mode = m; this.ui.dataset.mode = m; } }
  hideTitle() { this.ov.hideTitle(); this.hintCtx = ''; }
  cycleFeed() { /* no dev feed for players */ }
  get feedLabel() { return 'OFF'; }
  showControls(secs = 10) { this.hintCtx = ''; this.hintUntil = performance.now() + secs * 1000; }
  toast(big: string, small = '', secs = 3) { if (!isInternal(big) && !isInternal(small)) this.toasts.push(big, small, secs); }
  /** Game.ts calls this every frame with 'F — steal <car>' or ''. */
  prompt(text: string) { this.promptText = text; }
  /** PauseMenu.open() delegates here in play mode. */
  openSheet(): boolean { return this.sheet.open(); }

  // ------------------------------------------------------------------ prompt (one contextual action)
  private downKey = ''; private pMore = 0; private moreNum!: HTMLElement;
  private wirePrompt() {
    const btn = this.e['hb-prompt'] as HTMLButtonElement;
    const inp = this.game.input;
    const down = (ev: Event) => {
      ev.preventDefault(); ev.stopPropagation();
      if (!this.pKey) return;
      inp.lastActivity = performance.now();
      // the key stays down as long as the finger does, like a real key: ~90 features charge, reel or steer with down('KeyE') behind a prompt that is only a tap
      if (this.downKey) inp.virtual.delete(this.downKey);
      this.downKey = this.pKey; inp.virtual.add(this.pKey);
      if (this.pHold > 0) this.holding = true;
      inp.tap(this.pKey); // a hold too: some features begin on pressed() and go on with down()
      btn.classList.add('down');
    };
    const up = (ev: Event) => {
      ev.preventDefault(); ev.stopPropagation();
      this.holding = false;
      if (this.downKey) { inp.virtual.delete(this.downKey); this.downKey = ''; }
      btn.classList.remove('down');
    };
    // the small button beside the prompt: the next offer in reach. It lies in the prompt's element, so its touches must not press the prompt
    const nextBtn = btn.querySelector('#hb-more') as HTMLElement; this.moreNum = nextBtn.querySelector('b') as HTMLElement;
    const stop = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); };
    const step = (ev: Event) => { stop(ev); inp.lastActivity = performance.now(); (this.game as any).interact?.next?.(); };
    nextBtn.addEventListener('touchstart', step, { passive: false }); nextBtn.addEventListener('mousedown', step);
    for (const t of ['touchend', 'touchcancel', 'mouseup', 'click']) nextBtn.addEventListener(t, stop, { passive: false });
    btn.addEventListener('touchstart', down, { passive: false });
    btn.addEventListener('touchend', up, { passive: false });
    btn.addEventListener('touchcancel', up, { passive: false });
    btn.addEventListener('mousedown', down);
    btn.addEventListener('mouseup', up);
    btn.addEventListener('mouseleave', (ev) => { if (this.downKey) up(ev); });
  }

  private updatePrompt() {
    const g = this.game as any;
    let more = 0;
    let key = '', label = '', hold = 0, prog = 0;
    { const o = this.lh.cur, on = o.key === 'KeyE' && !!o.label && this.mode === 'play' && !this.calm.fast && !this.calm.fresh; g.interact?.old?.(on ? o.label : '', on ? o.hold : 0); }
    const cur = g.interact?.current?.();
    if (cur && this.mode === 'play') { key = 'KeyE'; label = cur.label; hold = cur.hold; prog = cur.progress; more = cur.more; }
    else if (this.promptText && this.mode === 'play') {
      if (this.promptText !== this.parsedText) {
        this.parsedText = this.promptText;
        const m = /^([A-Z0-9])\s*[—-]\s*(.+)$/.exec(this.promptText);
        if (m) { this.parsedKey = 'Key' + m[1]; this.parsedLabel = m[2]; } else { this.parsedKey = ''; this.parsedLabel = this.promptText; }
      }
      key = this.parsedKey; label = this.parsedLabel;
    } else if (this.lh.cur.label && !g.interact?.story && this.mode === 'play' && !this.calm.fast && !this.calm.fresh) { key = this.lh.cur.key; label = this.lh.cur.label; hold = this.lh.cur.hold; }
    if (more !== this.pMore) { this.pMore = more; this.moreNum.textContent = more > 0 ? String(more) : ''; setClass(this.e['hb-prompt'], 'more', more > 0); }
    if (PAD.on !== this.padWas) { this.padWas = PAD.on; this.pShown = ''; this.hintCtx = ''; const k = this.moreNum.previousElementSibling; if (k) k.textContent = PAD.on ? '▶' : '.'; }
    if (key !== this.pKey || label !== this.pLabel || hold !== this.pHold || !this.pShown) {
      this.pShown = 'y'; this.pKey = key; this.pLabel = label; this.pHold = hold;
      const b = this.e['hb-prompt'];
      { const l = touchText(offerText(label).text); setText(this.e.pLabel, l ? l.charAt(0).toUpperCase() + l.slice(1) : ''); }
      promptFace(this.e['hb-prompt'].querySelector('.hb-face') as HTMLElement, label);
      setText(this.e.pKey, !key ? '' : PAD.on ? (hold > 0 ? 'Hold ' : '') + padSymbol(key) : IS_TOUCH ? (hold > 0 ? 'Hold' : '') : (hold > 0 ? 'Hold ' : '') + key.replace('Key', ''));
      setClass(b, 'hold', hold > 0);
      setClass(b, 'nokey', !key);
      setClass(b, 'on', !!label);
      if (!label && this.holding) { this.holding = false; if (this.downKey) { g.input.virtual.delete(this.downKey); this.downKey = ''; } }
    }
    if (hold > 0) this.e.pRing.setAttribute('stroke-dashoffset', (63 * (1 - prog)).toFixed(1));
  }

  // ------------------------------------------------------------------ per frame
  private canOpenSheet(): boolean {
    const g = this.game as any;
    return g.started && !g.dead && !g.photoMode?.active && !g.save?.mode && !g.wardrobe?.isOpen && !g.gunShop?.isOpen
      && !g.chat?.isOpen && !g.phone?.open && !g.joinScreen?.pending;
  }

  private computeMode(): HudMode {
    const g = this.game as any;
    if (!g.started || g.pauseMenu?.isOpen || this.sheet.isOpen || g.joinScreen?.pending) return 'menu';
    if (g.dead) return 'dead';
    if (g.phone?.open) return 'phone';
    if (g.input.down('Tab')) return 'map';
    if (g.autopilot?.active || g.photoMode?.active) return 'cinematic';
    return 'play';
  }

  private adoptScan() {
    this.arbiter.quiet = this.first.newcomer || this.first.early || this.calm.talking || !!(this.game as any).missions?.run; // no invitations during the first steps, a talk or a mission
    this.arbiter.scan(performance.now());
    for (const [id, slot] of ADOPT) {
      if (this.adopted.has(id)) continue;
      const el = document.getElementById(id);
      if (!el) continue;
      if (id === 'hint-card' && IS_TOUCH) { this.slots.hidden.appendChild(el); this.adopted.add(id); continue; } // keyboard tutorial
      this.slots[slot].appendChild(el);
      el.classList.add('hb-adopted');
      this.adopted.add(id);
    }
    // Adopted panels hide themselves in many ways (opacity, a class, display, empty text). A hidden one must not keep its
    // place in the slot's column, so take it out of the flow (.hb-gone) and put it back when it shows. 4 Hz, ~20 elements.
    for (const slot of this.flowSlots) {
      const kids = slot.children;
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i] as HTMLElement;
        if (!el.classList.contains('hb-adopted')) continue;
        const cs = getComputedStyle(el);
        const gone = cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05 || !el.textContent?.trim();
        if (gone !== el.classList.contains('hb-gone')) el.classList.toggle('hb-gone', gone);
      }
    }
    const sr = (this.game as any).showreel; if (sr && sr.enabled) sr.enabled = false;
    if (!this.chipDone) { const chip = document.getElementById('hb-net-chip'); if (chip) { document.getElementById('hb-status')?.appendChild(chip); this.chipDone = true; } }
    if (!this.pvpDone) { const pvp = document.getElementById('hb-pvp-chip'); if (pvp) { document.getElementById('hb-status')?.appendChild(pvp); this.pvpDone = true; } }
  }

  update(gameDt: number) {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastNow) / 1000); this.lastNow = now; // real time (the game dt is scaled)
    const g = this.game, p = g.player, v = p.vehicle;
    this.setMode(this.computeMode());
    const st = g.started ? '1' : '0';
    if (this.ui.dataset.started !== st) this.ui.dataset.started = st;
    this.scanT -= dt;
    if (this.scanT <= 0) { this.scanT = 0.25; this.adoptScan(); this.ov.slowTick(); }
    this.lh.update(dt);
    const hints = (g as any).hints; if (hints && !hints.hold) hints.hold = () => this.calm.on && this.calm.quiet;
    // cash
    const c = Math.floor(p.cash);
    if (c !== this.cash) {
      if (this.cash >= 0 && c !== this.cash) { setClass(this.e['hb-cash'], 'up', c > this.cash); setClass(this.e['hb-cash'], 'down', c < this.cash); this.cashFlash = 1.2; }
      this.cash = c; this.e['hb-cash'].textContent = fmtCash(c);
    }
    if (this.cashFlash > 0) { this.cashFlash -= dt; if (this.cashFlash <= 0) { setClass(this.e['hb-cash'], 'up', false); setClass(this.e['hb-cash'], 'down', false); } }
    // wanted
    const w = Math.max(0, Math.min(5, Math.round(g.wanted?.level ?? 0)));
    if (w !== this.wanted) {
      this.wanted = w;
      const stars = this.e['hb-stars'].children;
      for (let i = 0; i < 5; i++) stars[i].classList.toggle('on', i < w);
      setClass(this.e['hb-stars'], 'show', w > 0);
    }
    setClass(this.e['hb-stars'], 'evading', !!g.wanted?.evading);
    // vitals
    const hp = Math.max(0, Math.min(100, Math.round(p.health))), ar = Math.max(0, Math.min(100, Math.round(p.armor)));
    if (hp !== this.hp) { this.hp = hp; this.e.hpFill.style.transform = `scaleX(${hp / 100})`; setClass(this.e['hb-hp'], 'low', hp < 30); }
    if (ar !== this.ar) { this.ar = ar; this.e.arFill.style.transform = `scaleX(${ar / 100})`; setClass(this.e['hb-ar'], 'show', ar > 0); }
    // where + clock
    const mins = Math.floor(g.gfx.timeOfDay * 60) % 1440; // compare a number first: no string per frame
    if (mins !== this.clockMin) {
      this.clockMin = mins;
      this.e['hb-clock'].textContent = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    }
    const dn = g.city.districtAt(p.position.x, p.position.z)?.name ?? '';
    if (dn !== this.district) { this.district = dn; this.e['hb-district'].textContent = dn; }
    // weapon (on foot, not fists): numbers compared, strings built only on change
    const wp = (g as any).weapons;
    const spec = wp && !v && !(g as any).flying && g.started ? wp.spec : null;
    const on = !!spec && spec.key !== 'fists';
    const wa = on ? wp.ammo[wp.current] : -1, wr = on ? wp.reserve[wp.current] : -1, rel = on && wp.reloading > 0;
    if (on !== this.wOn || (on && (wp.current !== this.wCur || wa !== this.wA || wr !== this.wR || rel !== this.wRel))) {
      this.wOn = on; this.wCur = on ? wp.current : -2; this.wA = wa; this.wR = wr; this.wRel = rel;
      setClass(this.e['hb-weapon'], 'show', on);
      this.e['hb-wname'].textContent = on ? spec.name : '';
      this.e['hb-ammo'].innerHTML = !on || spec.mag === Infinity ? '' : rel ? '<em>Reloading</em>' : `<b>${wa}</b><small>/ ${wr === Infinity ? '∞' : wr}</small>`;
    }
    // speed (driving)
    setClass(this.e['hb-speed'], 'show', !!v && this.mode === 'play');
    if (v) {
      const s = Math.round(v.speedKmh);
      if (s !== this.spd) { this.spd = s; this.e.kmhNum.textContent = String(s); }
      if (v.spec.name !== this.vehName) { this.vehName = v.spec.name; this.e['hb-vname'].textContent = v.spec.name; }
      const vh = Math.max(0, Math.min(100, Math.round(v.health)));
      if (vh !== this.vhp) { this.vhp = vh; this.e.vhpFill.style.transform = `scaleX(${vh / 100})`; setClass(this.e['hb-vhp'], 'low', vh < 35); }
    }
    this.updatePrompt();
    this.toasts.update(dt);
    this.first.update(dt, this.mode === 'play');
    this.calm.update(dt);
    this.bigMap.update(dt, now);
    this.map.update(dt, now);
    if (this.mode === 'play') { this.unstuck.update(dt); rookieClock(this.game, dt); }
    if (IS_MOBILE && g.started) (this.feet ??= new FootShadow(this.game)).update();
    this.ov.update(dt);
    if (!IS_TOUCH || PAD.on) this.updateKeys(now);
    if (DEBUG_UI) {
      this.fpsAcc += dt; this.fpsN++;
      if (this.fpsAcc > 0.5) { const i = g.gfx.renderer.info.render; this.e.fps.textContent = `${Math.round(this.fpsN / this.fpsAcc)} fps · ${i.calls} dr · ${(i.triangles / 1000).toFixed(0)}k tri`; this.fpsAcc = 0; this.fpsN = 0; }
    }
    void gameDt;
  }

  /** Desktop only: a one-line key hint for the current context, shown for 10 s after it changes. */
  private updateKeys(now: number) {
    const g = this.game as any;
    const ctx = !g.started ? '' : g.flying ? 'fly' : g.player.vehicle ? 'drive' : 'foot';
    if (ctx !== this.hintCtx) { this.hintCtx = ctx; if (ctx) { this.e['hb-keys'].innerHTML = PAD.on ? padHint(ctx) : DESK_HINTS[ctx]; this.hintUntil = Math.max(this.hintUntil, now + 10000); } }
    setClass(this.e['hb-keys'], 'on', !!ctx && now < this.hintUntil && this.mode === 'play');
  }

  debug() {
    return { active: true, visible: true, mode: this.mode, toastsShown: this.toasts.shown, toastsDropped: this.toasts.dropped, queued: this.toasts.queued, adopted: [...this.adopted], sheet: this.sheet.isOpen, prompt: this.pLabel, calm: this.calm.debug() };
  }
}
