import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S627 [E1] Bank Ledger - every dollar, accounted.
 *
 * A Pulse OS phone app (key 'ledger', name 'LEDGER'): one `cash` bus listener
 * (R7) keeps the last 20 money movements in memory and in localStorage
 * (`havocbay-ledger`, R13), newest first, each stamped with the in-game hour
 * from `game.gfx.timeOfDay` (R14). rows() (built by the phone only while the
 * app is open, so DOM work is zero otherwise) shows on-hand cash
 * (`game.player.cash`), the bank balance when `game.bank` exposes one
 * (`Bank.debug().bank`, falling back to profile econ/bank), and a Totals row
 * of earned / spent since the in-game day rolled past midnight.
 *
 * No static anchor: like ScannerApp this is a worldwide phone app and must
 * keep recording while the player is anywhere. The only 3D is one ground
 * ring at the show spot, so the stream camera has something to cut to.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

interface Entry {
  amount: number;
  reason: string;
  hour: number;
  min: number;
  day: number;
}

const STORE = 'havocbay-ledger';
const MAX_ENTRIES = 20;
const SHOW_X = -41;
const SHOW_Z = -82;

function money(v: number): string {
  return Math.floor(v).toLocaleString('en-US');
}

function signed(v: number): string {
  const s = v >= 0 ? '+' : '-';
  return `${s}${money(Math.abs(v))} dollars`;
}

export class BankLedger implements System {
  private disposed = false;
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private entries: Entry[] = [];
  private day = 0;
  private prevHour = -1;
  private earnedToday = 0;
  private spentToday = 0;
  private opens = 0;
  private wasInApp = false;

  constructor(private game: Game) {
    (game as any).bankLedger = this;
    this.group.name = 'bank-ledger';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: SHOW_X, y: 0.05, z: SHOW_Z, scale: 2, color: 0x2fbfa8, owner: this.group });
    this.load();
    this.game.bus.on('cash', (e) => this.onCash(e));
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'ledger', name: 'LEDGER', glyph: 'L', bg: '#123f3a', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  // ------------------------------------------------------------ recording

  private hourNow(): { h: number; m: number } {
    const t = this.game.gfx.timeOfDay;
    const h = ((Math.floor(t) % 24) + 24) % 24;
    const m = Math.floor((t - Math.floor(t)) * 60) % 60;
    return { h, m };
  }

  /** Advance the day counter only on a forward roll out of late night.
   *  A backward jump (showreel) is not a new day; a jump from e.g. 18:00 to
   *  02:00 does not roll either, only 20:00+ -> earlier hour does. */
  private noteHour(): void {
    const { h } = this.hourNow();
    if (this.prevHour >= 20 && h < this.prevHour) {
      this.day++;
      this.earnedToday = 0;
      this.spentToday = 0;
    }
    this.prevHour = h;
  }

  private onCash(e: { amount?: unknown; reason?: unknown }): void {
    if (this.disposed) return;
    const amount = Number(e?.amount);
    if (!Number.isFinite(amount) || amount === 0) return;
    const { h, m } = this.hourNow();
    // Reuse prevHour bookkeeping so day roll happens exactly once per roll.
    if (this.prevHour >= 20 && h < this.prevHour) {
      this.day++;
      this.earnedToday = 0;
      this.spentToday = 0;
    }
    this.prevHour = h;
    const reason = typeof e?.reason === 'string' && e.reason.trim() ? e.reason : 'unknown';
    this.entries.unshift({ amount: Math.floor(amount), reason, hour: h, min: m, day: this.day });
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES;
    if (amount > 0) this.earnedToday += Math.floor(amount);
    else this.spentToday += Math.floor(-amount);
    this.save();
  }

  // ------------------------------------------------------------ storage (R13)

  private load(): void {
    try {
      const raw = localStorage.getItem(STORE);
      if (!raw) return;
      const s = JSON.parse(raw) as { entries?: unknown; day?: unknown; earned?: unknown; spent?: unknown };
      if (Array.isArray(s.entries)) {
        for (const x of s.entries.slice(0, MAX_ENTRIES)) {
          const e = x as Partial<Entry> | null;
          if (!e || typeof e !== 'object') continue;
          if (!Number.isFinite(e.amount) || typeof e.reason !== 'string') continue;
          const hour = Math.floor(Number(e.hour));
          const min = Math.floor(Number(e.min));
          if (!Number.isFinite(hour) || hour < 0 || hour > 23 || !Number.isFinite(min) || min < 0 || min > 59) continue;
          this.entries.push({ amount: Math.floor(e.amount as number), reason: e.reason, hour, min, day: Math.floor(Number(e.day)) || 0 });
        }
      }
      this.day = Math.floor(Number(s.day)) || 0;
      this.earnedToday = Math.max(0, Math.floor(Number(s.earned)) || 0);
      this.spentToday = Math.max(0, Math.floor(Number(s.spent)) || 0);
    } catch { /* first run / private mode */ }
  }

  private save(): void {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        v: 1, day: this.day, earned: this.earnedToday, spent: this.spentToday, entries: this.entries,
      }));
    } catch { /* private mode: memory copy still works */ }
  }

  // ------------------------------------------------------------ bank balance

  /** game.bank (Bank.ts) exposes the balance through debug().bank; fall back
   *  to the profile econ/bank slot Bank itself reads. null when neither works. */
  private bankBalance(): number | null {
    try {
      const b = (this.game as any).bank;
      const d = typeof b?.debug === 'function' ? b.debug() : null;
      if (d && Number.isFinite(d.bank)) return Math.max(0, Math.floor(d.bank));
    } catch { /* bank not loaded yet */ }
    try {
      const p = (this.game as any).profile;
      if (p && typeof p.get === 'function') {
        const v = p.get('econ', 'bank', 0);
        if (Number.isFinite(v)) return Math.max(0, Math.floor(v));
      }
    } catch { /* profile unavailable */ }
    return null;
  }

  private clearHistory(): void {
    this.entries.length = 0;
    this.earnedToday = 0;
    this.spentToday = 0;
    this.save();
    this.game.hud.toast('LEDGER CLEARED', 'History wiped - totals reset');
  }

  // ------------------------------------------------------------ phone rows

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Ledger closed', dim: true }];
    this.noteHour();
    const rows: PhoneRow[] = [
      { t: `CASH ON HAND: ${money(this.game.player.cash)} dollars`, s: 'What you are carrying right now', c: '#7dff8a' },
    ];
    const bank = this.bankBalance();
    if (bank !== null) {
      rows.push({ t: `IN BANK: ${money(bank)} dollars`, s: 'Bank of the Bay - deposit and withdraw at any ATM', c: '#39e6ff' });
    }
    const net = this.earnedToday - this.spentToday;
    rows.push({
      t: `TOTALS TODAY: +${money(this.earnedToday)} / -${money(this.spentToday)}`,
      s: `Net ${net >= 0 ? '+' : '-'}${money(Math.abs(net))} dollars · last ${this.entries.length} movement${this.entries.length === 1 ? '' : 's'} below`,
      c: net >= 0 ? '#7dff8a' : '#ff6b5a',
    });
    rows.push({ t: '— RECENT, NEWEST FIRST —', dim: true });
    if (!this.entries.length) {
      rows.push({ t: 'No movements yet', s: 'Earn or spend cash and it lands here with its reason and hour', dim: true });
    }
    for (const e of this.entries) {
      const hh = String(e.hour).padStart(2, '0');
      const mm = String(e.min).padStart(2, '0');
      rows.push({
        t: signed(e.amount),
        s: `${e.reason} · ${hh}:${mm}${e.day < this.day ? ' · earlier day' : ''}`,
        c: e.amount >= 0 ? '#7dff8a' : '#ff6b5a',
      });
    }
    rows.push({ t: 'Clear history', s: 'Wipes the saved ledger and today\'s totals', c: '#ff8a5a', act: () => this.clearHistory() });
    return rows;
  }

  update(): void {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const inApp = !!phone?.open && phone?.app === 'ledger';
    if (inApp && !this.wasInApp) this.opens++;
    this.wasInApp = inApp;
  }

  debug() {
    return {
      active: this.entries.length > 0 || this.wasInApp,
      visible: this.ring !== null || this.wasInApp,
      entries: this.entries.length,
      opens: this.opens,
      day: this.day,
      cash: Math.floor(this.game.player.cash),
      bank: this.bankBalance(),
      earnedToday: this.earnedToday,
      spentToday: this.spentToday,
      latest: this.entries[0] ? { amount: this.entries[0].amount, reason: this.entries[0].reason, hour: this.entries[0].hour, min: this.entries[0].min } : null,
    };
  }

  dispose() {
    this.disposed = true;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).bankLedger;
  }
}
