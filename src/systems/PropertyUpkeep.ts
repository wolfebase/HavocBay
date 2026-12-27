/**
 * S527 [E6] - Property upkeep: rent, repairs, and a cold house.
 *
 * Extends the existing 6 safehouses only (Properties.ts, no new house).
 * Ownership is read live from the Properties localStorage record
 * (`havocbay-properties-v1`) plus its in-memory `owned` set when present -
 * this system never buys, sells or rebuilds a house. At 06:00 each in-game
 * day every owned house gets a bill: rent PAY.petty plus a deterministic
 * repair between PAY.job and PAY.gig. An interact offer at the house door
 * opens a phone-friendly panel (hud.region('bc'), buttons only) that pays
 * from cash on hand. Paying both keeps the house warm; rent only leaves it
 * cold for that day (perks sealed, see perksOk / isCold); paying neither
 * for three straight closes forfeits the house. State lives in the
 * game.profile `property` ns. Zero draws, daily tick plus one door offer.
 */
import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

const NS = 'property';
const PROP_KEY = 'havocbay-properties-v1';
const OFFER_R = 4.5;
const RENT = PAY.petty;
const FORFEIT_DAYS = 3;
// Same six sidewalk spots as Properties.ts (City.PITCH 82, S = ROAD/2 + 2.2).
const HOUSES: Array<{ id: string; x: number; z: number; name: string }> = [
  { id: 'crown', x: -11.2, z: -11.2, name: 'Crown Heights Safehouse' },
  { id: 'neon', x: 175.2, z: 175.2, name: 'Neon Strip Safehouse' },
  { id: 'midtown', x: 175.2, z: -70.8, name: 'Midline Safehouse' },
  { id: 'docks', x: -398.8, z: -11.2, name: 'Rust Docks Safehouse' },
  { id: 'suburbs', x: 257.2, z: -152.8, name: 'Palm Flats Safehouse' },
  { id: 'beach', x: -70.8, z: 316.8, name: 'Sunset Shore Safehouse' },
];

interface Bill { day: number; rent: number; repair: number; paidRent: boolean; paidRepair: boolean; }
interface HouseState { bill: Bill | null; missed: number; forfeited: boolean; }

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Deterministic repair for a house on a given day: PAY.job..PAY.gig, step 10. */
function repairFor(id: string, day: number): number {
  let h = 2166136261;
  for (const c of `${id}:${day}`) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  const steps = Math.floor((Math.abs(h) % 19)); // 0..18 -> 120..300
  return PAY.job + steps * 10;
}

export class PropertyUpkeep implements System {
  private states = new Map<string, HouseState>();
  private daySeq = 0;
  private prevTod: number;
  private panel: HTMLDivElement | null = null;
  private panelBody: HTMLDivElement | null = null;
  private panelFor = '';
  private panelSig = '';
  private refreshT = 0;

  constructor(private game: Game) {
    (game as any).propertyUpkeep = this;
    this.prevTod = game.gfx.timeOfDay;
    this.load();
    for (const h of HOUSES) if (!this.states.has(h.id)) this.states.set(h.id, { bill: null, missed: 0, forfeited: false });
  }

  // ------------------------------------------------------------- persistence
  private load(): void {
    try {
      const raw = (this.game as any).profile?.get(NS, 'state', null) as
        { daySeq?: number; houses?: Record<string, Partial<HouseState> & { bill?: Partial<Bill> | null }> } | null;
      if (!raw || typeof raw !== 'object') return;
      if (isNum(raw.daySeq)) this.daySeq = Math.max(0, Math.floor(raw.daySeq));
      if (raw.houses && typeof raw.houses === 'object') {
        for (const [id, s] of Object.entries(raw.houses)) {
          if (!HOUSES.some((h) => h.id === id) || !s || typeof s !== 'object') continue;
          const st: HouseState = { bill: null, missed: isNum(s.missed) ? Math.max(0, Math.floor(s.missed)) : 0, forfeited: s.forfeited === true };
          if (s.bill && isNum(s.bill.day) && isNum(s.bill.repair)) {
            st.bill = { day: Math.floor(s.bill.day), rent: isNum(s.bill.rent) ? s.bill.rent : RENT,
              repair: s.bill.repair, paidRent: s.bill.paidRent === true, paidRepair: s.bill.paidRepair === true };
          }
          this.states.set(id, st);
        }
      }
    } catch { /* profile optional: start with clean ledgers */ }
  }

  private save(): void {
    try {
      const houses: Record<string, HouseState> = {};
      for (const [id, st] of this.states) houses[id] = { ...st, bill: st.bill ? { ...st.bill } : null };
      (this.game as any).profile?.set?.(NS, 'state', { daySeq: this.daySeq, houses });
    } catch { /* keep playing */ }
  }

  // --------------------------------------------------------------- ownership
  private ownedIds(): Set<string> {
    const owned = new Set<string>();
    try {
      const d = JSON.parse(localStorage.getItem(PROP_KEY) ?? 'null') as { owned?: unknown } | null;
      if (d && Array.isArray(d.owned)) for (const id of d.owned) if (typeof id === 'string') owned.add(id);
    } catch { /* storage unavailable */ }
    try {
      const live = (this.game as any).properties?.owned as Set<string> | undefined;
      if (live && typeof live.forEach === 'function') live.forEach((id) => owned.add(id));
    } catch { /* Properties not ready */ }
    return owned;
  }

  private state(id: string): HouseState {
    let st = this.states.get(id);
    if (!st) { st = { bill: null, missed: 0, forfeited: false }; this.states.set(id, st); }
    return st;
  }

  /** Perks (heal, stash, bed) only while warm: current bill fully paid. */
  perksOk(id: string): boolean {
    const st = this.state(id);
    return !st.forfeited && !!st.bill && st.bill.day === this.daySeq && st.bill.paidRent && st.bill.paidRepair;
  }

  isCold(id: string): boolean {
    const st = this.state(id);
    return !st.forfeited && !!st.bill && st.bill.day === this.daySeq && st.bill.paidRent && !st.bill.paidRepair;
  }

  isForfeited(id: string): boolean { return this.state(id).forfeited; }

  upkeepStatus(id: string): 'forfeited' | 'warm' | 'cold' | 'unpaid' | 'none' {
    const st = this.state(id);
    if (st.forfeited) return 'forfeited';
    if (!st.bill || st.bill.day !== this.daySeq) return 'none';
    if (st.bill.paidRent && st.bill.paidRepair) return 'warm';
    if (st.bill.paidRent) return 'cold';
    return 'unpaid';
  }

  // ------------------------------------------------------------------- daily
  private closePreviousDay(owned: Set<string>): void {
    for (const h of HOUSES) {
      if (!owned.has(h.id)) continue;
      const st = this.state(h.id);
      if (st.forfeited || !st.bill || st.bill.day !== this.daySeq) continue;
      if (st.bill.paidRent || st.bill.paidRepair) { st.missed = 0; continue; }
      st.missed++;
      if (st.missed >= FORFEIT_DAYS) {
        st.forfeited = true;
        this.game.hud.toast('SAFEHOUSE FORFEITED', `${h.name} - ${FORFEIT_DAYS} days unpaid. Re-buy it to start over.`);
      }
    }
  }

  private issueBills(owned: Set<string>): void {
    let issued = 0;
    for (const h of HOUSES) {
      if (!owned.has(h.id)) continue;
      const st = this.state(h.id);
      if (st.forfeited || st.bill?.day === this.daySeq) continue;
      st.bill = { day: this.daySeq, rent: RENT, repair: repairFor(h.id, this.daySeq), paidRent: false, paidRepair: false };
      issued++;
    }
    if (issued) {
      this.save();
      const first = HOUSES.find((h) => owned.has(h.id) && !this.state(h.id).forfeited);
      if (first) this.game.hud.toast('UPKEEP DUE', `${first.name} - rent ${RENT} dollars plus repairs. Visit a safehouse door.`);
    }
  }

  // ------------------------------------------------------------------ paying
  private pay(h: { id: string; name: string }, part: 'rent' | 'repair' | 'both'): void {
    const st = this.state(h.id);
    if (!st.bill || st.bill.day !== this.daySeq) { this.game.hud.toast('NO BILL', `${h.name} has no bill due today`); return; }
    const wantRent = part === 'rent' || part === 'both';
    const wantRepair = part === 'repair' || part === 'both';
    const cost = (wantRent && !st.bill.paidRent ? st.bill.rent : 0) + (wantRepair && !st.bill.paidRepair ? st.bill.repair : 0);
    if (cost <= 0) { this.game.hud.toast('ALL PAID', `${h.name} is warm and ready`); return; }
    if (this.game.player.cash < cost) {
      this.game.hud.toast('NOT ENOUGH CASH', `Upkeep costs ${cost} dollars - you have ${Math.floor(this.game.player.cash)}`);
      return;
    }
    this.game.bus.emit('cash', { amount: -cost, reason: `property-upkeep:${h.id}` });
    if (wantRent) st.bill.paidRent = true;
    if (wantRepair) st.bill.paidRepair = true;
    if (st.bill.paidRent && st.bill.paidRepair) st.missed = 0;
    this.save();
    this.game.hud.toast(st.bill.paidRent && st.bill.paidRepair ? 'HOUSE WARM' : 'RENT PAID - HOUSE COLD',
      `${h.name} - paid ${cost} dollars${st.bill.paidRent && !st.bill.paidRepair ? '; repairs still open' : ''}`);
    this.refreshPanel(true);
  }

  // ------------------------------------------------------------------- panel
  private openPanel(h: { id: string; name: string }): void {
    if (!this.panel) this.buildPanel();
    if (!this.panel) return;
    this.panelFor = h.id;
    this.panel.style.display = 'block';
    this.refreshPanel(true);
  }

  private closePanel(): void { if (this.panel) this.panel.style.display = 'none'; }

  private buildPanel(): void {
    let host: HTMLElement | null = null;
    try { host = this.game.hud.region('bc'); } catch { host = null; }
    if (!host) return;
    const panel = document.createElement('div');
    panel.setAttribute('style', 'display:none;box-sizing:border-box;width:min(92vw,460px);margin:8px auto;padding:14px;border-radius:14px;background:rgba(10,14,20,0.94);border:2px solid #f5c542;color:#f2f2f2;font:14px/1.45 system-ui,sans-serif;text-align:center;z-index:40;');
    const title = document.createElement('div');
    title.textContent = 'SAFEHOUSE UPKEEP';
    title.setAttribute('style', 'font-weight:900;letter-spacing:2px;font-size:18px;margin-bottom:4px;');
    panel.appendChild(title);
    const hint = document.createElement('div');
    hint.textContent = 'Pay rent and repairs every day. Rent only leaves the house cold - no heal, no stash. Three days unpaid and the house is forfeited.';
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
    row.appendChild(close);
    panel.appendChild(row);
    host.appendChild(panel);
    this.panel = panel;
    this.panelBody = body;
  }

  private refreshPanel(force = false): void {
    if (!this.panel || !this.panelBody || this.panel.style.display === 'none') return;
    const h = HOUSES.find((x) => x.id === this.panelFor);
    if (!h) return;
    const st = this.state(h.id);
    const b = st.bill;
    const sig = `${h.id}|${b ? `${b.day}:${b.paidRent}:${b.paidRepair}:${b.repair}` : 'none'}|${this.game.player.cash >= (b?.rent ?? 0) ? 1 : 0}|${this.game.player.cash >= (b?.repair ?? 0) ? 1 : 0}|${st.forfeited ? 1 : 0}|${st.missed}`;
    if (!force && sig === this.panelSig) return;
    this.panelSig = sig;
    while (this.panelBody.firstChild) this.panelBody.removeChild(this.panelBody.firstChild);
    const btn = (label: string, fn: () => void, disabled: boolean, accent: boolean): HTMLButtonElement => {
      const el = document.createElement('button');
      el.type = 'button'; el.textContent = label; el.disabled = disabled;
      el.setAttribute('style', `min-height:44px;padding:10px 12px;border-radius:10px;border:2px solid ${accent ? '#f5c542' : '#888'};background:${accent ? '#f5c542' : 'transparent'};color:${accent ? '#111' : '#fff'};font-weight:800;cursor:${disabled ? 'not-allowed' : 'pointer'};`);
      el.addEventListener('click', fn);
      return el;
    };
    const head = document.createElement('div');
    head.textContent = st.forfeited ? `${h.name.toUpperCase()} - FORFEITED` : b ? `${h.name.toUpperCase()} - ${this.upkeepStatus(h.id).toUpperCase()}` : `${h.name.toUpperCase()} - NO BILL TODAY`;
    head.setAttribute('style', 'font-weight:900;letter-spacing:1px;margin:8px 0 6px;');
    this.panelBody.appendChild(head);
    if (st.forfeited) {
      const note = document.createElement('div');
      note.textContent = 'Three unpaid days ended this safehouse. Buy it again from its marker to restart upkeep.';
      this.panelBody.appendChild(note);
      return;
    }
    if (!b || b.day !== this.daySeq) {
      const note = document.createElement('div');
      note.textContent = 'No bill yet - bills land at 06:00. Owned houses stay warm until the next one.';
      this.panelBody.appendChild(note);
      return;
    }
    const due = (b.paidRent ? 0 : b.rent) + (b.paidRepair ? 0 : b.repair);
    const line = document.createElement('div');
    line.textContent = `Rent ${b.paidRent ? 'paid' : `${b.rent} dollars due`} - Repairs ${b.paidRepair ? 'paid' : `${b.repair} dollars due`} - Total due ${due} dollars - Cash ${Math.floor(this.game.player.cash)} dollars`;
    this.panelBody.appendChild(line);
    const row = document.createElement('div');
    row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:10px;');
    if (!b.paidRent) row.appendChild(btn(`Pay rent ${b.rent} dollars`, () => this.pay(h, 'rent'), this.game.player.cash < b.rent, false));
    if (!b.paidRepair) row.appendChild(btn(`Pay repairs ${b.repair} dollars`, () => this.pay(h, 'repair'), this.game.player.cash < b.repair, false));
    if (!b.paidRent || !b.paidRepair) row.appendChild(btn(`Pay all ${due} dollars`, () => this.pay(h, 'both'), this.game.player.cash < due, true));
    this.panelBody.appendChild(row);
  }

  // ------------------------------------------------------------------ update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) {
      const owned = this.ownedIds();
      this.closePreviousDay(owned); // still on the old daySeq: settles yesterday's bill
      this.daySeq++;
      this.issueBills(owned);
      this.save();
    }
    this.prevTod = tod;

    if (this.panel && this.panel.style.display !== 'none') {
      this.refreshT -= dt;
      if (this.refreshT <= 0) { this.refreshT = 1; this.refreshPanel(); }
    }

    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    const owned = this.ownedIds();
    if (!owned.size) return;
    for (const h of HOUSES) {
      if (!owned.has(h.id) || this.state(h.id).forfeited) continue;
      const dx = p.position.x - h.x, dz = p.position.z - h.z;
      if (dx * dx + dz * dz > OFFER_R * OFFER_R) continue;
      const interact = (this.game as any).interact;
      if (!interact || typeof interact.offer !== 'function') return;
      const st = this.state(h.id);
      const unpaid = st.bill && st.bill.day === this.daySeq && !(st.bill.paidRent && st.bill.paidRepair);
      interact.offer({ id: `property-upkeep-${h.id}`, x: h.x, y: 1, z: h.z, r: OFFER_R, priority: 4,
        label: unpaid ? `Pay upkeep - ${h.name}` : `${h.name} - upkeep`, act: () => this.openPanel(h) });
      return;
    }
  }

  debug() {
    const owned = this.ownedIds();
    let cold = 0; let bills = 0; let visible = false;
    const p = this.game.player;
    for (const h of HOUSES) {
      if (p && Math.hypot(p.position.x - h.x, p.position.z - h.z) < 600) visible = true;
      if (!owned.has(h.id)) continue;
      const st = this.state(h.id);
      if (st.forfeited) continue;
      if (this.isCold(h.id)) cold++;
      if (st.bill && st.bill.day === this.daySeq) bills++;
    }
    if (this.panel?.style.display === 'block') visible = true;
    return { active: true, visible, owned: owned.size, cold, bills, day: this.daySeq };
  }
}
