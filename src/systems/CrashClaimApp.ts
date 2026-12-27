import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

const HEALTH_LIMIT = 60;      // claims only while current vehicle health is under this
const FULL_HEALTH = 100;      // Vehicle.health is an absolute 0-100 value (src/entities/Vehicle.ts)
const PER_POINT = 2;          // payout dollars per health point lost
const COOLDOWN_S = 300;       // seconds between filed claims
const WANTED_HALF = 2;        // wanted level 2+ halves the payout
const WANTED_HEAT = 25;       // heat added when filing while wanted 2+
const REDAMAGE = 5;           // health must fall this far below the claimed health for a new claim
const SAVE_KEY = 'havocbay-crash-claim';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

interface Saved {
  claims: number;
  total: number;
  best: number;
  lastPayout: number;
  cooldownUntil: number; // Date.now() wall clock so the cooldown survives a reload
}

/**
 * S1124 Crash Claim App - crash the car, open CRASH CLAIM on the phone, pocket the payout.
 * No 3D and no anchor (phone-wide): the whole loop is tap, claim, watch the cash land.
 * Payout = PAY.petty + 2 per health point lost, capped at PAY.gig, 300 s cooldown.
 * Filing at wanted 2+ pays half and adds 25 heat. At health 60+ the app says
 * 'No damage to claim'. Health is re-read at 1 Hz; rows() only use that cache,
 * and the HUD line only exists while the app is open.
 */
export class CrashClaimApp implements System {
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 0;
  private wasInApp = false;
  private opens = 0;

  // 1 Hz snapshot - rows() reads this, never the live vehicle, so opening the app stays cheap.
  private snapHealth: number | null = null;
  private snapKind = '';
  private snapPayout = 0;
  private snapLost = 0;
  private snapClaimable = false;
  private snapCooldown = 0;
  private snapWanted = 0;

  private claims = 0;
  private total = 0;
  private best = 0;
  private lastPayout = 0;
  private cooldownUntil = 0;
  private claimedVehicle: unknown = null;
  private claimedHealth = FULL_HEALTH;

  constructor(private game: Game) {
    (game as any).crashClaimApp = this;
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        // Rows delegate to whatever instance is currently registered, so a streamed-out
        // instance never leaves a dead app behind (registerApp dedupes by key).
        phone.registerApp({
          key: 'crashclaim', name: 'CRASH CLAIM', glyph: '$', bg: '#e8a100',
          rows: () => (game as any).crashClaimApp?.rows?.() ?? [{ t: 'Claim office unreachable', dim: true }],
        });
      } catch { /* phone app is optional; toasts still work */ }
    }
  }

  // ------------------------------------------------------------------ helpers
  private wantedLevel(): number {
    try {
      const w = (this.game as any).wanted;
      return w && typeof w.level === 'number' ? w.level : 0;
    } catch { return 0; }
  }

  private addHeat(h: number): boolean {
    try {
      const w = (this.game as any).wanted;
      if (w && typeof w.addHeat === 'function') { w.addHeat(h); return true; }
    } catch { /* heat is optional */ }
    return false;
  }

  private vehicle(): { health: number; kind: string } | null {
    try {
      const v: any = this.game.player?.vehicle;
      if (!v || typeof v.health !== 'number' || !Number.isFinite(v.health)) return null;
      return { health: Math.max(0, Math.min(FULL_HEALTH, v.health)), kind: typeof v.kind === 'string' ? v.kind : 'car' };
    } catch { return null; }
  }

  private cooldownLeft(): number {
    return Math.max(0, Math.ceil((this.cooldownUntil - Date.now()) / 1000));
  }

  private payoutFor(health: number): number {
    const lost = Math.round(FULL_HEALTH - health);
    return Math.min(PAY.gig, PAY.petty + PER_POINT * lost);
  }

  private isInApp(): boolean {
    try {
      const phone = (this.game as any).phone;
      return !!phone && phone.open === true && phone.app === 'crashclaim';
    } catch { return false; }
  }

  private refresh() {
    const v = this.vehicle();
    this.snapHealth = v ? v.health : null;
    this.snapKind = v ? v.kind : '';
    this.snapLost = v ? Math.round(FULL_HEALTH - v.health) : 0;
    this.snapWanted = this.wantedLevel();
    this.snapCooldown = this.cooldownLeft();
    this.snapPayout = v ? this.payoutFor(v.health) : 0;
    this.snapClaimable = !!v && v.health < HEALTH_LIMIT && this.snapCooldown <= 0 && !this.alreadyClaimed(v as any);
    // A repaired car (health back up) clears the double-claim guard on its own.
    if (v && this.claimedVehicle === (this.game.player?.vehicle as any) && v.health > this.claimedHealth) {
      this.claimedVehicle = null;
    }
  }

  private alreadyClaimed(v: unknown): boolean {
    if (!this.claimedVehicle || this.claimedVehicle !== v) return false;
    const cur = this.vehicle();
    return !!cur && cur.health >= this.claimedHealth - REDAMAGE;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') as Partial<Saved>;
      this.claims = Math.max(0, Number(s.claims) || 0);
      this.total = Math.max(0, Number(s.total) || 0);
      this.best = Math.max(0, Number(s.best) || 0);
      this.lastPayout = Math.max(0, Number(s.lastPayout) || 0);
      this.cooldownUntil = Number(s.cooldownUntil) || 0;
    } catch { /* first run / private mode */ }
  }

  private save() {
    try {
      const data: Saved = {
        claims: this.claims, total: this.total, best: this.best,
        lastPayout: this.lastPayout, cooldownUntil: this.cooldownUntil,
      };
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch { /* private mode */ }
  }

  // ------------------------------------------------------------------ actions
  fileClaim() {
    if (this.disposed) return;
    const v = this.vehicle();
    if (!v) {
      this.game.hud.toast('NO VEHICLE', 'Get in a car first - there is nothing to claim');
      return;
    }
    if (v.health >= HEALTH_LIMIT) {
      this.game.hud.toast('No damage to claim', `${v.kind} at ${Math.round(v.health)}% - drive it into something first`);
      return;
    }
    const cd = this.cooldownLeft();
    if (cd > 0) {
      this.game.hud.toast('CLAIM ON COOLDOWN', `Next claim in ${cd} s - the adjuster is busy`);
      return;
    }
    if (this.alreadyClaimed(this.game.player?.vehicle as any)) {
      this.game.hud.toast('ALREADY CLAIMED', 'This wreck is already paid for - take more damage first');
      return;
    }
    const wanted = this.wantedLevel();
    let payout = this.payoutFor(v.health);
    const halved = wanted >= WANTED_HALF;
    if (halved) payout = Math.floor(payout / 2);
    this.game.bus.emit('cash', { amount: payout, reason: 'crash claim' });
    if (halved) this.addHeat(WANTED_HEAT);
    this.claimedVehicle = this.game.player?.vehicle as any;
    this.claimedHealth = v.health;
    this.cooldownUntil = Date.now() + COOLDOWN_S * 1000;
    this.claims++;
    this.total += payout;
    this.best = Math.max(this.best, payout);
    this.lastPayout = payout;
    this.save();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player?.position?.clone() });
    this.game.hud.toast(
      halved ? 'CLAIM PAID (HALF)' : 'CLAIM PAID',
      `+${payout} dollars for ${Math.round(FULL_HEALTH - v.health)} points of damage${halved ? ' - wanted 2+ halves it, +25 heat' : ''}`,
    );
    this.refresh();
  }

  rows(): PhoneRow[] {
    this.refresh();
    const out: PhoneRow[] = [];
    const cd = this.cooldownLeft();
    if (this.snapHealth === null) {
      out.push({ t: 'No vehicle', s: 'Get in a car, wreck it, then come back', c: '#9aa3ad', dim: true });
    } else {
      const hp = Math.round(this.snapHealth);
      const bar = '█'.repeat(Math.round(hp / 10)) + '░'.repeat(Math.max(0, 10 - Math.round(hp / 10)));
      out.push({
        t: `${this.snapKind} - ${hp}% health`,
        s: `${bar} · ${this.snapLost} points lost`,
        c: hp < 30 ? '#ff5a4a' : hp < HEALTH_LIMIT ? '#ffb02e' : '#9dff8a',
      });
      if (hp >= HEALTH_LIMIT) {
        out.push({ t: 'No damage to claim', s: `Health must drop under ${HEALTH_LIMIT}% to file`, c: '#9aa3ad', dim: true });
      } else if (cd > 0) {
        out.push({ t: 'Claim on cooldown', s: `Next claim in ${cd} s`, c: '#ffb02e', dim: true });
      } else if (this.snapClaimable) {
        out.push({
          t: this.snapWanted >= WANTED_HALF ? `File claim - half pay (${Math.floor(this.snapPayout / 2)} dollars)` : `File claim - ${this.snapPayout} dollars`,
          s: this.snapWanted >= WANTED_HALF ? 'Wanted 2+ halves the payout and adds +25 heat' : 'Payout lands straight in your cash',
          c: '#ffd23f',
          act: () => this.fileClaim(),
        });
      } else {
        out.push({ t: 'Already claimed', s: `Take ${REDAMAGE}+ more damage before filing again`, c: '#ffb02e', dim: true });
      }
    }
    out.push({
      t: this.snapWanted >= WANTED_HALF ? `Wanted ${'★'.repeat(Math.min(5, this.snapWanted))} - claims pay half` : 'Wanted status: clean enough for full pay',
      s: this.snapWanted >= WANTED_HALF ? 'Drop below 2 stars for full payout' : 'Filing at 2+ stars halves the payout and adds 25 heat',
      c: this.snapWanted >= WANTED_HALF ? '#ff5a4a' : '#9aa3ad', dim: true,
    });
    out.push({ t: 'Claim history', s: `${this.claims} claim(s) · ${this.total} dollars total · best ${this.best} dollars`, dim: true });
    out.push({ t: 'How it works', s: `Health under ${HEALTH_LIMIT}% pays ${PAY.petty} dollars + ${PER_POINT} per point lost, max ${PAY.gig} dollars, ${COOLDOWN_S} s cooldown`, dim: true });
    return out;
  }

  // ------------------------------------------------------------------ loop
  update(dt: number) {
    if (this.disposed) return;
    const inApp = this.isInApp();
    if (inApp && !this.wasInApp) this.opens++;
    this.wasInApp = inApp;
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.refresh();
    // HUD exists only while the app is open; text writes only when it changes.
    this.setHud(inApp
      ? (this.snapHealth === null
        ? 'CRASH CLAIM - no vehicle'
        : `CRASH CLAIM - ${Math.round(this.snapHealth)}% health · ${this.snapClaimable ? `${this.snapPayout} dollars ready` : this.snapCooldown > 0 ? `cooldown ${this.snapCooldown} s` : 'no damage to claim'}`)
      : '');
  }

  busy(): boolean { return false; }

  debug() {
    return {
      active: this.snapClaimable,
      visible: this.wasInApp,
      health: this.snapHealth,
      kind: this.snapKind,
      payout: this.snapPayout,
      cooldownLeft: this.snapCooldown,
      wanted: this.snapWanted,
      claims: this.claims,
      total: this.total,
      best: this.best,
      opens: this.opens,
    };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).crashClaimApp;
  }
}
