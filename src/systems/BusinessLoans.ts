/**
 * S525 [B4] - Business loans and second fronts: borrow, expand, repay.
 *
 * Extends the owned fronts from Businesses ([B1]) only - no new venue and
 * zero draws. An interact offer at any owned front's door opens a loan
 * panel (hud.region('bc'), buttons only, no key names): borrow PAY.gig to
 * PAY.heist at 15% interest over 5 in-game days. The daily slice is taken
 * from the front's stash at the 06:00 payout run, ahead of collection, so
 * the loan is senior to the player. A missed slice freezes new loans for
 * 24 in-game hours. The panel also
 * buys a second front from existing venues in game.venues.list() (laundromat,
 * car wash, club, arcade, diner) at 3 times its daily income; Businesses
 * fronts are written through to game.businesses.owned (zero staff, so [B3]
 * still matters) while the diner is tracked locally here with its own
 * daily takings. State lives in the game.profile `business-loans` ns.
 */
import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

interface FrontDef {
  id: string;
  name: string;
  match: string[];
  cx: number;
  cz: number;
  dx: number;
  dz: number;
  income: number;
}

interface Loan {
  front: string;
  amount: number;
  totalDue: number;
  dailyDue: number;
  paidDays: number;
  missed: boolean;
  startedDay: number;
}

interface ExtraFront {
  name: string;
  dx: number;
  dz: number;
  income: number;
  stash: number;
}

const NS = 'business-loans';
const INTEREST = 0.15;
const TERM_DAYS = 5;
const LOAN_AMOUNTS = [PAY.gig, 1000, 2500, PAY.heist];
const OFFER_R = 4.5;
const SECOND_FRONT_MULT = 3;
const DINER_INCOME = 650;

// Door / income fallbacks, mirroring the room docs used by Businesses.
const FALLBACK: FrontDef[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', match: ['laundromat'], cx: -142, cz: 101, dx: -142, dz: 93, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', match: ['car wash', 'carwash', 'respray'], cx: 88.4, cz: 41, dx: 88.4, dz: 41, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', match: ['arcade'], cx: 123, cz: -123, dx: 115, dz: -123, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', match: ['strike', 'bowling'], cx: -123, cz: 123, dx: -123, dz: 131, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', match: ['rialto', 'cinema'], cx: 205, cz: -41, dx: 205, dz: -33, income: 1650 },
  { id: 'club', name: 'Club Marea', match: ['club marea', 'marea'], cx: -128, cz: 1918, dx: -141, dz: 1918, income: 1700 },
  { id: 'diner', name: 'Corner Diner', match: ['diner'], cx: -41, cz: 41, dx: -41, dz: 33, income: DINER_INCOME },
];

export class BusinessLoans implements System {
  private game: Game;
  private defs: FrontDef[] = FALLBACK.map((d) => ({ ...d, match: [...d.match] }));
  private loans = new Map<string, Loan>();
  private extra = new Map<string, ExtraFront>();
  private ownedIds = new Set<string>();
  private freezeUntilDay = -1;
  private prevTod: number;
  private daySeq = 0;
  private snapTimer = 1.5;
  private panel: HTMLDivElement | null = null;
  private panelBody: HTMLDivElement | null = null;
  private panelSig = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).businessLoans = this;
    this.prevTod = game.gfx.timeOfDay;
    this.load();
  }

  // ------------------------------------------------------------------ state
  private load(): void {
    try {
      const d = (this.game as any).profile?.get(NS, 'loans', {}) as Record<string, Loan> | undefined;
      if (d && typeof d === 'object') {
        for (const [k, v] of Object.entries(d)) {
          if (v && typeof v.amount === 'number' && typeof v.dailyDue === 'number' && v.paidDays < TERM_DAYS) {
            this.loans.set(k, { front: v.front ?? k, amount: v.amount, totalDue: v.totalDue ?? 0,
              dailyDue: v.dailyDue, paidDays: Math.max(0, Math.floor(v.paidDays ?? 0)),
              missed: !!v.missed, startedDay: Math.floor(v.startedDay ?? 0) });
          }
        }
      }
      const e = (this.game as any).profile?.get(NS, 'extra', {}) as Record<string, ExtraFront> | undefined;
      if (e && typeof e === 'object') {
        for (const [k, v] of Object.entries(e)) {
          if (v && typeof v.income === 'number' && typeof v.stash === 'number') {
            this.extra.set(k, { name: v.name ?? k, dx: v.dx ?? 0, dz: v.dz ?? 0, income: v.income, stash: Math.max(0, Math.floor(v.stash)) });
          }
        }
      }
      const f = (this.game as any).profile?.get(NS, 'freeze', -1) as number | undefined;
      if (typeof f === 'number') this.freezeUntilDay = f;
    } catch { /* profile optional: start clean */ }
  }

  private save(): void {
    try {
      const out: Record<string, Loan> = {};
      for (const [k, v] of this.loans) out[k] = { ...v };
      (this.game as any).profile?.set?.(NS, 'loans', out);
      const ex: Record<string, ExtraFront> = {};
      for (const [k, v] of this.extra) ex[k] = { ...v };
      (this.game as any).profile?.set?.(NS, 'extra', ex);
      (this.game as any).profile?.set?.(NS, 'freeze', this.freezeUntilDay);
    } catch { /* keep playing */ }
  }

  private biz(): any { return (this.game as any).businesses; }

  private def(id: string): FrontDef | undefined { return this.defs.find((d) => d.id === id); }

  private frozen(): boolean { return this.daySeq <= this.freezeUntilDay; }

  private remaining(l: Loan): number { return Math.max(0, l.totalDue - l.dailyDue * l.paidDays); }

  // ------------------------------------------------------- live snapshot
  private refreshSnapshot(): void {
    try {
      const defs = this.biz()?.defs as FrontDef[] | undefined;
      if (Array.isArray(defs)) {
        for (const d of defs) {
          const mine = this.def(d.id);
          if (mine && typeof d.dx === 'number' && typeof d.dz === 'number') {
            mine.dx = d.dx; mine.dz = d.dz;
            if (typeof d.income === 'number' && d.income > 0) mine.income = d.income;
          }
        }
      }
    } catch { /* fall back to room-document doors */ }
    this.ownedIds.clear();
    try {
      const owned = this.biz()?.owned as Map<string, unknown> | undefined;
      if (owned && typeof owned.has === 'function') {
        for (const id of owned.keys()) this.ownedIds.add(id);
      }
    } catch { /* profile fallback below */ }
    if (this.ownedIds.size === 0) {
      try {
        const raw = (this.game as any).profile?.get('business', 'owned', {}) as Record<string, unknown> | undefined;
        if (raw && typeof raw === 'object') for (const id of Object.keys(raw)) this.ownedIds.add(id);
      } catch { /* no owned fronts known */ }
    }
    for (const id of this.extra.keys()) this.ownedIds.add(id);
    // Loans on fronts the player no longer owns are written off.
    for (const id of [...this.loans.keys()]) if (!this.ownedIds.has(id)) this.loans.delete(id);
  }

  private stashOf(id: string): number {
    if (this.extra.has(id)) return this.extra.get(id)!.stash;
    try {
      const st = this.biz()?.owned?.get?.(id) as { stash: number } | undefined;
      if (st && typeof st.stash === 'number') return st.stash;
    } catch { /* no stash known */ }
    return 0;
  }

  private setStash(id: string, next: number): void {
    const value = Math.max(0, Math.floor(next));
    if (this.extra.has(id)) { this.extra.get(id)!.stash = value; return; }
    try {
      const st = this.biz()?.owned?.get?.(id) as { stash: number } | undefined;
      if (st) st.stash = value;
    } catch { /* stash is best-effort */ }
  }

  private persistStashes(): void {
    try { if (typeof this.biz()?.save === 'function') this.biz().save(); } catch { /* nothing to persist through */ }
  }

  // ------------------------------------------------------------------ loans
  private borrow(frontId: string, amount: number): void {
    const def = this.def(frontId);
    if (!def || !this.ownedIds.has(frontId)) return;
    if (this.loans.has(frontId)) { this.game.hud.toast('LOAN ALREADY OUT', `${def.name} - repay the current loan first`); return; }
    if (this.frozen()) { this.game.hud.toast('LOANS FROZEN', 'A missed payment freezes new loans for 24 in-game hours'); return; }
    if (amount < PAY.gig || amount > PAY.heist) return;
    const totalDue = Math.round(amount * (1 + INTEREST));
    this.loans.set(frontId, { front: frontId, amount, totalDue, dailyDue: Math.ceil(totalDue / TERM_DAYS),
      paidDays: 0, missed: false, startedDay: this.daySeq });
    this.game.bus.emit('cash', { amount, reason: `business-loan:${frontId}` });
    this.save();
    this.game.hud.toast('LOAN APPROVED', `${def.name} - +${amount} dollars, repay ${totalDue} over ${TERM_DAYS} days (${Math.ceil(totalDue / TERM_DAYS)}/day from the stash)`);
    this.refreshPanel();
  }

  private repayEarly(frontId: string): void {
    const l = this.loans.get(frontId);
    const def = this.def(frontId);
    if (!l || !def) return;
    const p = this.game.player;
    if (p.cash < this.remaining(l)) {
      this.game.hud.toast('NOT ENOUGH CASH', `Early repayment needs ${this.remaining(l)} dollars - you have ${Math.floor(p.cash)}`);
      return;
    }
    this.game.bus.emit('cash', { amount: -this.remaining(l), reason: `business-loan-repay:${frontId}` });
    this.loans.delete(frontId);
    this.save();
    this.game.hud.toast('LOAN REPAID', `${def.name} - loan cleared early, no freeze`);
    this.refreshPanel();
  }

  /** 06:00 run: take each loan's daily slice from the front's stash. */
  private dailyRepayments(): void {
    this.refreshSnapshot();
    let changed = false;
    for (const [id, l] of [...this.loans]) {
      const def = this.def(id);
      if (!def) { this.loans.delete(id); changed = true; continue; }
      const stash = this.stashOf(id);
      if (stash >= l.dailyDue) {
        this.setStash(id, stash - l.dailyDue);
        l.paidDays++;
        changed = true;
        if (l.paidDays >= TERM_DAYS) {
          this.loans.delete(id);
          this.game.hud.toast('LOAN PAID OFF', `${def.name} - ${l.totalDue} dollars settled over ${TERM_DAYS} days`);
        } else {
          this.game.hud.toast('LOAN REPAYMENT', `${def.name} - ${l.dailyDue} dollars from the stash (${l.paidDays}/${TERM_DAYS})`);
        }
      } else if (!l.missed) {
        l.missed = true;
        this.freezeUntilDay = Math.max(this.freezeUntilDay, this.daySeq + 1);
        this.game.hud.toast('LOAN MISSED', `${def.name} - stash short of ${l.dailyDue} dollars: new loans frozen 24 in-game hours`);
        changed = true;
      }
    }
    if (changed) { this.save(); this.persistStashes(); }
    // Locally-tracked extra fronts (diner) earn their daily takings here.
    for (const [, ex] of this.extra) ex.stash = Math.min(ex.income * 3, ex.stash + ex.income);
    if (this.extra.size > 0) this.save();
  }

  // ------------------------------------------------------------ second fronts
  private venueCandidates(): Array<{ def: FrontDef; price: number }> {
    const out: Array<{ def: FrontDef; price: number }> = [];
    let list: Array<{ name: string; cx: number; cz: number }> | undefined;
    try { list = (this.game as any).venues?.list?.() as Array<{ name: string; cx: number; cz: number }> | undefined; } catch { /* fall back below */ }
    const allowed = ['laundromat', 'car wash', 'club', 'arcade', 'diner'];
    for (const def of this.defs) {
      if (this.ownedIds.has(def.id)) continue;
      if (!allowed.some((a) => def.match.some((m) => m.includes(a)) || def.name.toLowerCase().includes(a))) continue;
      const hit = list?.find((v) => def.match.some((m) => v.name.toLowerCase().includes(m)));
      if (hit) { const ox = def.dx - def.cx, oz = def.dz - def.cz; def.cx = hit.cx; def.cz = hit.cz; def.dx = hit.cx + ox; def.dz = hit.cz + oz; }
      else if (!list || list.length === 0) { /* room-document fallback */ }
      else continue; // venue not registered yet: do not sell a phantom front
      out.push({ def, price: def.income * SECOND_FRONT_MULT });
    }
    return out;
  }

  private buySecondFront(def: FrontDef, price: number): void {
    const p = this.game.player;
    if (p.cash < price) {
      this.game.hud.toast('NOT ENOUGH CASH', `${def.name} costs ${price} dollars - you have ${Math.floor(p.cash)}`);
      return;
    }
    this.game.bus.emit('cash', { amount: -price, reason: `business-loan-front:${def.id}` });
    if (def.id === 'diner' || !this.biz()?.owned) {
      this.extra.set(def.id, { name: def.name, dx: def.dx, dz: def.dz, income: def.income, stash: 0 });
    } else {
      try {
        this.biz().owned.set(def.id, { stash: 0, lastDay: this.daySeq, raidDay: -99 });
        this.persistStashes();
      } catch {
        this.extra.set(def.id, { name: def.name, dx: def.dx, dz: def.dz, income: def.income, stash: 0 });
      }
    }
    this.ownedIds.add(def.id);
    this.save();
    this.game.hud.toast('SECOND FRONT', `${def.name} - ${price} dollars, ${def.income}/day, starts with zero staff`);
    this.refreshPanel();
  }

  // ------------------------------------------------------------------ panel
  private openPanel(): void {
    if (!this.panel) this.buildPanel();
    if (!this.panel) return;
    this.panel.style.display = 'block';
    this.refreshPanel();
  }

  private closePanel(): void { if (this.panel) this.panel.style.display = 'none'; }

  private buildPanel(): void {
    let host: HTMLElement | null = null;
    try { host = this.game.hud.region('bc'); } catch { host = null; }
    if (!host) return;
    const panel = document.createElement('div');
    panel.setAttribute('style', 'display:none;box-sizing:border-box;width:min(92vw,460px);margin:8px auto;padding:14px;border-radius:14px;background:rgba(10,14,20,0.94);border:2px solid #f5c542;color:#f2f2f2;font:14px/1.45 system-ui,sans-serif;text-align:center;z-index:40;');
    const title = document.createElement('div');
    title.textContent = 'LOAN OFFICE';
    title.setAttribute('style', 'font-weight:900;letter-spacing:2px;font-size:18px;margin-bottom:4px;');
    panel.appendChild(title);
    const hint = document.createElement('div');
    hint.textContent = 'Borrow against a front. Repayments come from the stash each morning, before you can collect. A miss freezes new loans for a day.';
    hint.setAttribute('style', 'opacity:0.85;margin-bottom:10px;');
    panel.appendChild(hint);
    const body = document.createElement('div');
    panel.appendChild(body);
    const row = document.createElement('div');
    row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;margin-top:10px;');
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = 'Close';
    close.setAttribute('style', 'min-height:44px;padding:10px 18px;border-radius:10px;border:2px solid #888;background:transparent;color:#fff;font-weight:900;');
    close.addEventListener('click', () => this.closePanel());
    row.append(close);
    panel.appendChild(row);
    host.appendChild(panel);
    this.panel = panel;
    this.panelBody = body;
  }

  private refreshPanel(): void {
    if (!this.panel || !this.panelBody || this.panel.style.display === 'none') return;
    const owned = this.defs.filter((d) => this.ownedIds.has(d.id));
    const sig = owned.map((d) => `${d.id}:${this.loans.get(d.id)?.paidDays ?? '-'}:${this.frozen() ? 1 : 0}`).join('|')
      + '#' + this.venueCandidates().map((c) => c.def.id).join(',');
    if (sig === this.panelSig) return;
    this.panelSig = sig;
    while (this.panelBody.firstChild) this.panelBody.removeChild(this.panelBody.firstChild);
    const btn = (label: string, fn: () => void, disabled: boolean, accent: boolean): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label; b.disabled = disabled;
      b.setAttribute('style', `min-height:44px;padding:10px 12px;border-radius:10px;border:2px solid ${accent ? '#f5c542' : '#888'};background:${accent ? '#f5c542' : 'transparent'};color:${accent ? '#111' : '#fff'};font-weight:800;cursor:${disabled ? 'not-allowed' : 'pointer'};`);
      b.addEventListener('click', fn);
      return b;
    };
    for (const def of owned) {
      const head = document.createElement('div');
      head.textContent = def.name.toUpperCase();
      head.setAttribute('style', 'font-weight:900;letter-spacing:1px;margin:10px 0 6px;');
      this.panelBody.appendChild(head);
      const l = this.loans.get(def.id);
      if (l) {
        const info = document.createElement('div');
        info.textContent = `Loan ${l.amount} dollars - ${this.remaining(l)} dollars left (${l.paidDays}/${TERM_DAYS} paid)${l.missed ? ' - MISSED ONCE' : ''}`;
        this.panelBody.appendChild(info);
        const row = document.createElement('div');
        row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;');
        row.append(btn(`Repay early (${this.remaining(l)})`, () => this.repayEarly(def.id), false, true));
        this.panelBody.appendChild(row);
      } else {
        const row = document.createElement('div');
        row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;');
        for (const amt of LOAN_AMOUNTS) {
          const total = Math.round(amt * (1 + INTEREST));
          row.append(btn(`Borrow ${amt} (repay ${total})`, () => this.borrow(def.id, amt), this.frozen(), false));
        }
        this.panelBody.appendChild(row);
      }
    }
    const cands = this.venueCandidates();
    if (cands.length > 0) {
      const head = document.createElement('div');
      head.textContent = 'BUY A SECOND FRONT';
      head.setAttribute('style', 'font-weight:900;letter-spacing:1px;margin:14px 0 6px;');
      this.panelBody.appendChild(head);
      const row = document.createElement('div');
      row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;');
      for (const c of cands) row.append(btn(`${c.def.name} - ${c.price} dollars (${c.def.income}/day)`, () => this.buySecondFront(c.def, c.price), false, true));
      this.panelBody.appendChild(row);
    }
  }

  // ---------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) { this.daySeq++; this.dailyRepayments(); }
    this.prevTod = tod;

    this.snapTimer -= dt;
    if (this.snapTimer <= 0) { this.snapTimer = 1.5; this.refreshSnapshot(); }

    const p = this.game.player;
    if (!p) return;
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    for (const def of this.defs) {
      if (!this.ownedIds.has(def.id)) continue;
      const dx = p.position.x - def.dx, dz = p.position.z - def.dz;
      if (dx * dx + dz * dz > OFFER_R * OFFER_R) continue;
      interact.offer({ id: `business-loan-${def.id}`, x: def.dx, y: 0, z: def.dz, r: OFFER_R, priority: 3,
        label: `LOAN OFFICE - ${def.name.toUpperCase()}`, act: () => this.openPanel() });
    }
  }

  debug() {
    let owed = 0;
    for (const l of this.loans.values()) owed += this.remaining(l);
    return { active: true, visible: this.ownedIds.size > 0, loans: this.loans.size, fronts: this.ownedIds.size, owed, frozen: this.frozen(), day: this.daySeq };
  }
}
