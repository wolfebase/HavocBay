/**
 * S453 [N14] — Online Wallet: money the server believes.
 *
 * Offline / loop mode: this system is a no-op and the local cash handler in
 * Game.ts keeps working exactly as before. Online (ws, `game.net.online`
 * only) every `cash` bus event is forwarded as `{ t: 'cash', amount, reason }`
 * and the server is authoritative: `{ t: 'wallet' }` snapshots set
 * `game.player.cash` and the Bank balance, and a refused claim comes back
 * with `denied` so the player sees a `- $X DENIED` floater and the local
 * optimistic application is rolled back by the same snapshot.
 *
 * ATM deposits/withdrawals never go through `cash`: Bank calls
 * `requestBank()` which sends `{ t: 'bank', op, amount }` instead.
 *
 * Perf: no meshes, no lights, no per-frame work beyond one online check.
 */
import type { Game, System } from '../core/Game';

const MAX_REASON = 60;

interface NetLike {
  mode?: string;
  online?: boolean;
  on?: (type: string, fn: (msg: any) => void) => void;
  sendJson?: (o: Record<string, unknown>) => void;
}

export class NetWallet implements System {
  private serverCash: number | null = null;
  private serverBank: number | null = null;
  private denied = 0;
  private pending = 0;
  private wasOnline = false;
  private syncs = 0;
  /** Money moved while the socket was down (after a first wallet): told to the server when it is back. */
  private readonly held = new Map<string, number>();
  private joined = false;

  constructor(private readonly game: Game) {
    (this.game as any).netWallet = this;
    const net = (this.game as any).net as NetLike | undefined;
    if (!net || net.mode === 'off' || typeof net.on !== 'function') return;
    net.on('wallet', (m: any) => this.onWallet(m));
    this.game.bus.on('cash', (e) => this.forwardCash(e.amount, e.reason));
  }

  private net(): NetLike | undefined {
    return (this.game as any).net as NetLike | undefined;
  }

  /** Only a real server socket judges money; loop mode keeps local cash. */
  private isOnline(): boolean {
    return this.net()?.online === true;
  }

  private forwardCash(amount: number, reason: string): void {
    if (!Number.isFinite(amount) || amount === 0) return;
    // Bank moves use requestBank(); never double-count them as cash claims.
    if (reason === 'atm deposit' || reason === 'atm withdraw') return;
    if (!this.isOnline()) {
      if (this.joined && this.net()?.mode === 'ws' && (this.held.has(reason) || this.held.size < 24)) {
        this.held.set(reason, (this.held.get(reason) ?? 0) + Math.trunc(amount));
      }
      return;
    }
    const net = this.net();
    if (!net || typeof net.sendJson !== 'function') return;
    net.sendJson({ t: 'cash', amount: Math.trunc(amount), reason: (reason || 'unknown').slice(0, MAX_REASON) });
    this.pending++;
  }

  /** Deposit / withdraw against the server wallet. Returns false offline. */
  requestBank(op: 'deposit' | 'withdraw', amount: number): boolean {
    if (!this.isOnline() || !Number.isFinite(amount)) return false;
    const amt = Math.trunc(amount);
    if (amt <= 0) return false;
    const net = this.net();
    if (!net || typeof net.sendJson !== 'function') return false;
    net.sendJson({ t: 'bank', op, amount: amt });
    this.pending++;
    return true;
  }

  private onWallet(m: any): void {
    if (!this.isOnline()) return;
    const cash = Number(m?.cash);
    const bank = Number(m?.bank);
    if (!Number.isFinite(cash) || !Number.isFinite(bank) || cash < 0 || bank < 0) return;
    const denied = Number(m?.denied);
    this.serverCash = Math.floor(cash);
    this.serverBank = Math.floor(bank);
    this.pending = 0;
    this.syncs++;
    this.joined = true;
    if (this.held.size) {
      const late = [...this.held];
      this.held.clear();
      for (const [reason, amount] of late) this.forwardCash(amount, reason); // each answer brings the new balance
      return;
    }
    try { this.game.player.cash = this.serverCash; } catch { /* player not ready */ }
    this.setBankLocal(this.serverBank);
    if (Number.isFinite(denied) && denied > 0) {
      this.denied++;
      const why = typeof m?.deniedReason === 'string' && m.deniedReason ? m.deniedReason : 'refused by the bank';
      try { this.game.hud.toast('−$' + Math.floor(denied) + ' DENIED', why); } catch { /* hud not ready */ }
    }
  }

  private setBankLocal(v: number): void {
    const bank = (this.game as any).bank;
    if (bank && typeof bank.setBankValue === 'function') {
      try { bank.setBankValue(v); return; } catch { /* fall through to profile */ }
    }
    try {
      const p = (this.game as any).profile;
      if (p && typeof p.set === 'function') p.set('econ', 'bank', Math.max(0, Math.floor(v)));
    } catch { /* profile unavailable */ }
  }

  private bankLocal(): number {
    if (this.serverBank !== null) return this.serverBank;
    try {
      const p = (this.game as any).profile;
      if (p && typeof p.get === 'function') return Math.max(0, Math.floor(p.get('econ', 'bank', 0)));
    } catch { /* keep going without profile */ }
    return 0;
  }

  update(): void {
    const online = this.isOnline();
    if (this.wasOnline && !online) { this.pending = 0; this.serverCash = null; this.serverBank = null; }
    this.wasOnline = online;
  }

  debug(): { active: boolean; visible: boolean; cash: number; bank: number; denied: number; pending: number } {
    const online = this.isOnline();
    let cash = 0;
    try { cash = Math.floor(this.game.player.cash); } catch { /* player not ready */ }
    return {
      active: online,
      visible: online,
      cash: this.serverCash !== null ? this.serverCash : cash,
      bank: this.bankLocal(),
      denied: this.denied,
      pending: this.pending,
    };
  }

  /** Test / debug hook: number of wallet snapshots accepted from the server. */
  get walletSyncs(): number { return this.syncs; }
}
