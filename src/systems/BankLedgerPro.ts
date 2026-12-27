import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S813 [E1] Bank Ledger Pro - read the till, chase the payout.
 *
 * At the bank (fallback (82,-82), 08:00-18:00) a hold offer starts a 3-minute
 * audit: 4 blipped ledger stops in order (the bank, then 3 front doors read
 * from game.feature('Businesses').defs with a local fallback list), hold to
 * work 1 s to reconcile each for PAY.petty. A disputed entry (35% per stop)
 * needs a first hold to re-check it, then a second hold to reconcile; the
 * phone app can file it without the re-check and lose that stop. A bonus
 * entry (20%) pays double. Finishing all 4 pays PAY.job and lists the top
 * three earners (front income, falling back to Bank.ledger(3)) on the HUD.
 * Bank / BankLedger are read only through ?.debug()/ledger(), never invented.
 */
const BANK_X = 82;
const BANK_Z = -82;
const AUDIT_TIME = 180;
const HOLD = 1;
const OFFER_R = 5;
const STORE = 'havocbay-bank-ledger-pro';

interface Stop {
  name: string;
  x: number;
  z: number;
  disputed: boolean;
  bonus: boolean;
  rechecked: boolean;
  done: boolean;
  lost: boolean;
}

interface FrontInfo { id: string; name: string; dx: number; dz: number; income: number }

const FALLBACK_FRONTS: FrontInfo[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', dx: -142, dz: 93, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', dx: 88.4, dz: 41, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', dx: 115, dz: -123, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', dx: -123, dz: 131, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', dx: 205, dz: -33, income: 1650 },
  { id: 'club', name: 'Club Marea', dx: -141, dz: 1918, income: 1700 },
];

const FILLER_STOPS: Array<{ name: string; x: number; z: number }> = [
  { name: 'Harbour Ledger Kiosk', x: 82, z: -41 },
  { name: 'North Ledger Kiosk', x: 164, z: -82 },
  { name: 'West Ledger Kiosk', x: -41, z: -82 },
];

export class BankLedgerPro implements System {
  static anchor = { x: BANK_X, z: BANK_Z, r: 160 };
  private disposed = false;
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private blip: Blip = { x: BANK_X, z: BANK_Z, color: '#2fbfa8', size: 10 };
  private state: 'idle' | 'running' | 'done' = 'idle';
  private stops: Stop[] = [];
  private idx = 0;
  private left = 0;
  private doneT = 0;
  private acc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private best = 0;
  private audits = 0;
  private lastOpen: boolean | null = null;

  constructor(private game: Game) {
    (game as any).bankLedgerPro = this;
    this.group.name = 'bank-ledger-pro';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: BANK_X, y: 0.05, z: BANK_Z, scale: 3, color: 0x2fbfa8, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#8affef;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    this.load();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'running') this.end(false, 'You went down'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'bankledger', name: 'LEDGER PRO', glyph: 'L', bg: '#123f3a',
          rows: () => this.rows(),
        });
      } catch { /* phone app is optional */ }
    }
  }

  // ------------------------------------------------------------ helpers
  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 18;
  }

  private fronts(): FrontInfo[] {
    try {
      const defs = this.game.feature<any>('Businesses')?.defs as unknown[] | undefined;
      if (Array.isArray(defs) && defs.length) {
        const out: FrontInfo[] = [];
        for (const d of defs) {
          const dd = d as Partial<FrontInfo>;
          if (typeof dd.dx === 'number' && typeof dd.dz === 'number' && typeof dd.income === 'number' && dd.income > 0) {
            out.push({ id: String(dd.id ?? ''), name: String(dd.name ?? dd.id ?? 'Front'), dx: dd.dx, dz: dd.dz, income: dd.income });
          }
        }
        if (out.length) return out;
      }
    } catch { /* fallback list below */ }
    return FALLBACK_FRONTS;
  }

  /** Top three earners: front income first, Bank.ledger(3) when no fronts. */
  private topEarners(): string[] {
    const fs = this.fronts().slice().sort((a, b) => b.income - a.income).slice(0, 3);
    if (fs.length) return fs.map((f, i) => `#${i + 1} ${f.name} - ${f.income} dollars a day`);
    try {
      const led = this.game.feature<any>('Bank')?.ledger?.(3) as Array<{ reason: string; total: number }> | undefined;
      if (Array.isArray(led) && led.length) return led.map((e, i) => `#${i + 1} ${e.reason} - ${Math.floor(Math.abs(e.total))} dollars`);
    } catch { /* no ledger */ }
    return ['No earners recorded yet'];
  }

  private ledgerSummary(): string {
    try {
      const d = this.game.feature<any>('BankLedger')?.debug?.() as { earnedToday?: unknown; spentToday?: unknown; bank?: unknown } | undefined;
      if (d && Number.isFinite(d.earnedToday)) {
        const bank = Number.isFinite(d.bank) ? `, bank ${Math.floor(d.bank as number)} dollars` : '';
        return `Ledger today: +${Math.floor(d.earnedToday as number)} / -${Math.floor(d.spentToday as number)} dollars${bank}`;
      }
    } catch { /* ledger not loaded */ }
    return '';
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) ?? '{}') as { best?: unknown; audits?: unknown };
      this.best = Math.max(0, Math.floor(Number(s.best)) || 0);
      this.audits = Math.max(0, Math.floor(Number(s.audits)) || 0);
    } catch { /* first run */ }
  }

  private save(): void {
    try { localStorage.setItem(STORE, JSON.stringify({ best: this.best, audits: this.audits })); } catch { /* private mode */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  // ------------------------------------------------------------ audit
  private start(): void {
    if (this.disposed || this.state === 'running' || this.game.dead) return;
    if (!this.isOpen()) { this.game.hud.toast('BANK CLOSED', 'Ledger audits run 08:00-18:00'); return; }
    const pool = this.fronts().slice().sort((a, b) => Math.hypot(a.dx - BANK_X, a.dz - BANK_Z) - Math.hypot(b.dx - BANK_X, b.dz - BANK_Z)).slice(0, 5); // the doors round the bank: across town took ten minutes
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const stops: Stop[] = [{ name: 'Bank of the Bay', x: BANK_X, z: BANK_Z, disputed: false, bonus: false, rechecked: false, done: false, lost: false }];
    for (let i = 0; i < 3 && pool.length; i++) {
      const f = pool[i];
      stops.push({ name: f.name, x: f.dx, z: f.dz, disputed: Math.random() < 0.35, bonus: Math.random() < 0.2, rechecked: false, done: false, lost: false });
    }
    let filler = 0;
    while (stops.length < 4) {
      const k = FILLER_STOPS[filler++];
      stops.push({ name: k.name, x: k.x, z: k.z, disputed: Math.random() < 0.35, bonus: Math.random() < 0.2, rechecked: false, done: false, lost: false });
    }
    this.stops = stops;
    this.idx = 0;
    let way = 0; for (let i = 1; i < stops.length; i++) way += Math.hypot(stops[i].x - stops[i - 1].x, stops[i].z - stops[i - 1].z);
    this.left = Math.max(AUDIT_TIME, Math.round(60 + way / 3.5)); // the draw may lie right across town: time by the way, on foot
    this.state = 'running';
    this.moveRing();
    this.game.bus.emit('mission', { kind: 'start', id: 'bank-ledger-pro', text: 'Ledger audit: 4 stops' });
    this.game.hud.toast('AUDIT STARTED', `4 stops - ${this.left} seconds - each ${PAY.petty} dollars, finish ${PAY.job} dollars`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position }); } catch { /* silent */ }
  }

  private moveRing(): void {
    const s = this.stops[this.idx];
    if (!s || !this.ring) return;
    this.ring.set(s.x, 0.05, s.z, 3);
    this.ring.setColor(s.disputed && !s.rechecked ? 0xffb020 : s.bonus ? 0xffd23f : 0x2fbfa8);
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = s.disputed && !s.rechecked ? '#ffb020' : s.bonus ? '#ffd23f' : '#2fbfa8';
  }

  private workStop(): void {
    const s = this.stops[this.idx];
    if (!s || this.state !== 'running') return;
    if (s.disputed && !s.rechecked) {
      s.rechecked = true;
      this.moveRing();
      this.game.hud.toast('DISPUTE RE-CHECKED', `${s.name} - entry verified, reconcile it now`);
      try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: this.game.player.position }); } catch { /* silent */ }
      return;
    }
    const pay = s.bonus ? PAY.petty * 2 : PAY.petty;
    s.done = true;
    this.game.bus.emit('cash', { amount: pay, reason: s.bonus ? 'bank-ledger-bonus' : 'bank-ledger-audit' });
    this.game.hud.toast(s.bonus ? 'BONUS ENTRY' : 'RECONCILED', `${s.name} - +${pay} dollars${s.bonus ? ' (double)' : ''}`);
    this.idx++;
    if (this.idx >= this.stops.length) this.finish();
    else this.moveRing();
  }

  private skipStop(): void {
    const s = this.stops[this.idx];
    if (!s || this.state !== 'running') return;
    s.lost = true;
    this.game.hud.toast('STOP LOST', `${s.name} - disputed entry filed unchecked`);
    this.idx++;
    if (this.idx >= this.stops.length) this.finish();
    else this.moveRing();
  }

  private finish(): void {
    const done = this.stops.filter((s) => s.done).length;
    if (done === this.stops.length) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'bank-ledger-audit-finish' });
      this.audits++;
      this.best = Math.max(this.best, this.audits);
      this.save();
      this.game.bus.emit('mission', { kind: 'pass', id: 'bank-ledger-pro' });
      this.game.hud.toast('AUDIT COMPLETE', `All 4 stops - +${PAY.job} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bank-ledger-pro' });
      this.game.hud.toast('AUDIT SHORT', `${done} of 4 stops reconciled - no finish bonus`);
    }
    this.state = 'done';
    this.doneT = 10;
    this.setHud(`TOP EARNERS\n${this.topEarners().join('\n')}`);
  }

  private end(ok: boolean, why: string): void {
    if (this.state !== 'running') return;
    this.state = 'idle';
    this.stops = [];
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'bank-ledger-pro' });
    this.game.hud.toast('AUDIT STOPPED', why);
    this.setHud('');
    this.ring?.set(BANK_X, 0.05, BANK_Z, 3);
    this.ring?.setColor(0x2fbfa8);
    this.blip.x = BANK_X; this.blip.z = BANK_Z; this.blip.color = '#2fbfa8';
  }

  // ------------------------------------------------------------ phone
  private rows(): Array<{ t: string; s?: string; c?: string; dim?: boolean; act?: () => void }> {
    const open = this.isOpen();
    const rows: Array<{ t: string; s?: string; c?: string; dim?: boolean; act?: () => void }> = [
      { t: open ? 'AUDIT DESK OPEN' : 'AUDIT DESK CLOSED', s: open ? `08:00-18:00 - 4 stops, each ${PAY.petty} dollars, finish ${PAY.job} dollars` : 'Audits run 08:00-18:00 - come back when the bank opens', c: open ? '#7dff8a' : '#ff8a5a' },
    ];
    const sum = this.ledgerSummary();
    if (sum) rows.push({ t: sum, dim: true });
    try {
      const d = this.game.feature<any>('BusinessFronts')?.debug?.() as { owned?: unknown; fronts?: unknown } | undefined;
      if (d && Number.isFinite(d.owned)) rows.push({ t: `FRONTS ${d.owned} / ${d.fronts ?? '?'} OWNED`, s: 'Audit stops land at front doors', c: '#ffd23f' });
    } catch { /* fronts not loaded */ }
    if (this.state === 'running') {
      const s = this.stops[this.idx];
      rows.push({ t: `STOP ${this.idx + 1} / 4 - ${Math.ceil(this.left)}s LEFT`, s: s ? `${s.name} - ${s.disputed && !s.rechecked ? 'DISPUTED: re-check it first' : s.bonus ? 'BONUS ENTRY: pays double' : 'hold to reconcile'}` : '', c: '#39e6ff' });
      if (s?.disputed && !s.rechecked) rows.push({ t: 'File without re-check', s: 'Lose this stop - no pay', c: '#ff8a5a', act: () => this.skipStop() });
      rows.push({ t: 'Abandon audit', s: 'Stops already reconciled keep their pay', c: '#ff8a5a', act: () => this.end(false, 'Audit abandoned') });
    } else if (open) {
      rows.push({ t: `Start an audit - finish ${PAY.job} dollars`, s: `At the bank, ${Math.round(Math.hypot(this.game.player.position.x - BANK_X, this.game.player.position.z - BANK_Z))} m`, act: () => this.start() });
    }
    rows.push({ t: 'TOP EARNERS', s: this.topEarners().join('  |  '), c: '#ffd23f' });
    rows.push({ t: `COMPLETED AUDITS: ${this.audits}`, s: this.best ? `Best tally: ${this.best} audits` : 'Finish all 4 stops for the payout', dim: true });
    return rows;
  }

  // ------------------------------------------------------------ loop
  update(dt: number): void {
    if (this.disposed) return;
    // Idle: just a bank ring. Offers are cheap distance checks.
    if (this.state === 'idle') {
      const open = this.isOpen();
      if (open !== this.lastOpen) { this.lastOpen = open; this.setHud(''); }
      if (!this.game.player.vehicle && !this.game.dead && this.near(BANK_X, BANK_Z, OFFER_R)) {
        const interact = (this.game as any).interact;
        if (interact?.offer) {
          if (open) interact.offer({ id: 'bank-ledger-pro-start', x: BANK_X, y: 1, z: BANK_Z, r: OFFER_R, priority: 5, hold: HOLD,
            label: `Start ledger audit - 4 stops, finish ${PAY.job} dollars`, act: () => this.start() });
          else interact.offer({ id: 'bank-ledger-pro-closed', x: BANK_X, y: 1, z: BANK_Z, r: OFFER_R, priority: 3,
            label: 'Ledger audit - opens 08:00', act: () => this.game.hud.toast('BANK CLOSED', 'Ledger audits run 08:00-18:00') });
        }
      }
      return;
    }
    if (this.state === 'done') {
      this.doneT -= dt;
      if (this.doneT <= 0) { this.state = 'idle'; this.setHud(''); }
      return;
    }
    // running: countdown, one blip, one hold offer at the current stop
    this.left -= dt;
    if (this.left <= 0) { this.end(false, 'Time up - remaining stops lost'); return; }
    const s = this.stops[this.idx];
    if (!s) { this.state = 'idle'; return; }
    this.game.frameBlips.push(this.blip);
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const pay = s.bonus ? PAY.petty * 2 : PAY.petty;
      this.setHud(`AUDIT ${this.idx + 1} / 4 - ${Math.ceil(this.left)}s - ${s.name}${s.disputed && !s.rechecked ? ' (DISPUTED)' : ''}${s.bonus ? ' (BONUS)' : ''} - hold to ${s.disputed && !s.rechecked ? 're-check' : 'reconcile'} (+${pay})`);
    }
    if (!this.game.player.vehicle && !this.game.dead && this.near(s.x, s.z, OFFER_R)) {
      const interact = (this.game as any).interact;
      if (interact?.offer) {
        const pay = s.bonus ? PAY.petty * 2 : PAY.petty;
        interact.offer({
          id: `bank-ledger-pro-${this.idx}`, x: s.x, y: 1, z: s.z, r: OFFER_R, priority: 6, hold: HOLD,
          label: s.disputed && !s.rechecked
            ? `Re-check disputed entry - ${s.name}`
            : `Reconcile ${s.name} - +${pay} dollars${s.bonus ? ' (bonus double)' : ''}`,
          act: () => this.workStop(),
        });
      }
    }
  }

  busy(): boolean { return this.state === 'running'; }

  debug() {
    return {
      active: this.state === 'running' || this.state === 'done',
      visible: this.ring !== null && (this.state !== 'idle' || this.near(BANK_X, BANK_Z, 30)),
      state: this.state,
      stop: this.idx,
      stops: this.stops.length,
      left: Math.max(0, Math.ceil(this.left)),
      audits: this.audits,
      best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.stops = [];
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).bankLedgerPro;
  }
}
