import type { Game, System } from '../core/Game';

/**
 * S1092 Judge Bribe App - pay the robe, drop a star.
 *
 * Phone-wide (no anchor): Pulse OS app JUDGE BRIBE (key 'judgebribe').
 * A sealed-envelope bribe costs 200 dollars plus 150 per star of the
 * current wanted level; tapping it opens a 2-choice dialogue - pay the
 * judge or walk - and paying drops 1 star via wanted.addHeat(-100) with
 * a 180 s cooldown. At level 0 the app says 'No charges to bury'.
 * Without game.dialogue the tap falls back to a toast-only bribe; without
 * game.wanted there is nothing to bury. No meshes, 1 Hz refresh, and the
 * phone rows only build while the app is open.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

const BASE_PRICE = 200;
const PER_STAR = 150;
const COOLDOWN_S = 180;
const SAVE_KEY = 'havocbay-judgebribe';

export class JudgeBribeApp implements System {
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 1; // first 1 Hz refresh at once
  private talking = false;
  private cooldownUntil = 0;
  private wasOpen = false;
  private phoneRegistered = false;
  private bribes = 0;
  private starsBuried = 0;
  private spent = 0;

  constructor(private game: Game) {
    (game as any).judgeBribeApp = this;
    this.load();
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.registerPhoneApp();
  }

  // ------------------------------------------------------------ helpers
  private wanted(): { level: number; addHeat?: (h: number) => void } | undefined {
    const w = (this.game as any).wanted;
    return w && typeof w.level === 'number' ? w : undefined;
  }

  private level(): number { return this.wanted()?.level ?? 0; }

  private price(level = this.level()): number { return BASE_PRICE + PER_STAR * level; }

  private cooling(): boolean { return this.game.time < this.cooldownUntil; }

  private cooldownLeft(): number { return Math.max(0, Math.ceil(this.cooldownUntil - this.game.time)); }

  private snd(path: string, vol = 0.5): void {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* audio optional */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private registerPhoneApp(): void {
    if (this.phoneRegistered || this.disposed) return;
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({ key: 'judgebribe', name: 'JUDGE BRIBE', glyph: '§', bg: '#2b2113', rows: () => this.rows() });
        this.phoneRegistered = true;
      }
    } catch { /* phone app is optional */ }
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.bribes = Math.max(0, Math.floor(Number(s.bribes) || 0));
      this.starsBuried = Math.max(0, Math.floor(Number(s.starsBuried) || 0));
      this.spent = Math.max(0, Math.floor(Number(s.spent) || 0));
    } catch { /* first run */ }
  }

  private save(): void {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ bribes: this.bribes, starsBuried: this.starsBuried, spent: this.spent })); } catch { /* private mode */ }
  }

  // ------------------------------------------------------------ flow
  private async startBribe(): Promise<void> {
    if (this.disposed || this.talking || this.game.dead) return;
    const w = this.wanted();
    if (!w) { this.game.hud.toast('JUDGE UNREACHABLE', 'no wanted system to bury a charge in'); return; }
    const level = this.level();
    if (level <= 0) { this.game.hud.toast('No charges to bury', 'you are clean - nothing to pay for'); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    if (this.cooling()) { this.game.hud.toast('THE ROBE IS BUSY', `wait ${this.cooldownLeft()} s before another envelope`); return; }
    const price = this.price(level);
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `${price} dollars needed - ${this.game.player.cash} in pocket`); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    const dialogue = (this.game as any).dialogue;
    if (!dialogue || typeof dialogue.play !== 'function') { this.toastOnlyBribe(price); return; }
    this.talking = true;
    try {
      const pick = await dialogue.play([
        { who: 'judge', text: `A sealed envelope, counsel? ${price} dollars, and one star leaves the record. The rest stays between us.` },
        { who: 'player', text: 'One envelope. One star. No paper trail.', choice: [
          { label: `Pay the judge - ${price} dollars`, value: 'pay' },
          { label: 'Walk away', value: 'walk' },
        ] },
      ], { letterbox: false });
      if (this.disposed) return;
      if (pick === 'pay') this.applyBribe(price);
      else this.game.hud.toast('YOU WALK', 'the stars stay - the robe keeps the door open');
    } catch { /* dialogue may be torn down mid-talk */ }
    finally { this.talking = false; }
  }

  /** No dialogue system: charge and drop the star, toast-only. */
  private toastOnlyBribe(price: number): void {
    const w = this.wanted();
    if (!w || this.level() <= 0) { this.game.hud.toast('No charges to bury', 'you are clean - nothing to pay for'); return; }
    if (this.cooling()) { this.game.hud.toast('THE ROBE IS BUSY', `wait ${this.cooldownLeft()} s`); return; }
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `${price} dollars needed`); return; }
    this.applyBribe(price);
  }

  private applyBribe(price: number): void {
    const w = this.wanted();
    if (!w || this.level() <= 0) { this.game.hud.toast('No charges to bury', 'the charge slipped away on its own'); return; }
    if (this.cooling()) { this.game.hud.toast('THE ROBE IS BUSY', `wait ${this.cooldownLeft()} s`); return; }
    if (this.game.player.cash < price) { this.game.hud.toast('SHORT ON CASH', `${price} dollars needed`); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    this.game.bus.emit('cash', { amount: -price, reason: 'judge bribe' });
    if (typeof w.addHeat === 'function') w.addHeat(-100); // exactly one star: level = floor(heat / 100 + 0.8)
    this.cooldownUntil = this.game.time + COOLDOWN_S;
    this.bribes++; this.starsBuried++; this.spent += price;
    this.save();
    this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    this.game.hud.toast('ENVELOPE SEALED', `${price} dollars - one star buried, ${COOLDOWN_S} s cooldown`);
  }

  // ------------------------------------------------------------ phone
  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Judge Bribe closed', dim: true }];
    const level = this.level();
    const price = this.price(level);
    const rows: PhoneRow[] = [];
    rows.push(level > 0
      ? { t: `${'★'.repeat(level)} Wanted`, s: `${this.game.player.cash} dollars in pocket · bribe costs ${price} dollars`, c: '#ff6b6b' }
      : { t: 'Clean - no heat', s: 'No charges to bury', c: '#ffd98a', dim: true });
    if (this.cooling()) {
      rows.push({ t: 'The robe is cooling off', s: `${this.cooldownLeft()} s left on the ${COOLDOWN_S} s cooldown`, c: '#ff9f43', dim: true });
    } else if (level <= 0) {
      rows.push({ t: 'Sealed envelope', s: 'No charges to bury - make some heat first', c: '#ffd98a', dim: true });
    } else if (this.game.player.cash < price) {
      rows.push({ t: 'Sealed envelope - 1 star', s: `SHORT: ${price} dollars needed, ${this.game.player.cash} in pocket`, c: '#ff6b6b', dim: true, act: () => void this.startBribe() });
    } else {
      rows.push({ t: 'Sealed envelope - 1 star', s: `${price} dollars (200 + ${PER_STAR} per star) · ${COOLDOWN_S} s cooldown`, c: '#ffd23f', act: () => void this.startBribe() });
    }
    rows.push({ t: 'Walk away', s: 'Keep your cash, keep the stars - the robe waits', dim: true });
    rows.push({ t: 'The clerk', s: `envelopes paid: ${this.bribes} · stars buried: ${this.starsBuried} · spent: ${this.spent} dollars`, c: '#9fb3c8', dim: true });
    return rows;
  }

  // ------------------------------------------------------------ loop
  update(dt: number): void {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const open = !!phone?.open && phone?.app === 'judgebribe';
    if (open && !this.wasOpen && !this.phoneRegistered) this.registerPhoneApp();
    this.wasOpen = open;
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    if (this.game.dead) { this.setHud(''); return; }
    if (this.cooling()) this.setHud(`JUDGE BRIBE - robe cooling off, ${this.cooldownLeft()} s`);
    else if (open) this.setHud(this.level() > 0 ? `JUDGE BRIBE - ${this.price()} dollars · ${'★'.repeat(this.level())}` : 'JUDGE BRIBE - No charges to bury');
    else this.setHud('');
  }

  busy(): boolean { return this.talking; }

  debug() {
    return {
      active: this.talking || this.cooling() || this.level() > 0,
      visible: this.wasOpen || this.talking || this.cooling(),
      wanted: this.level(),
      price: this.price(),
      cooling: this.cooling(),
      cooldownLeft: this.cooldownLeft(),
      talking: this.talking,
      phoneRegistered: this.phoneRegistered,
      bribes: this.bribes,
      starsBuried: this.starsBuried,
      spent: this.spent,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.talking = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).judgeBribeApp;
  }
}
