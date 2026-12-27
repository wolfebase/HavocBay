import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

/** Stunt & style scoring: airtime, drifts, near-misses, top speed, two-wheelers, flips/rolls.
 *  Tricks feed a combo that banks as cash after 2.5 s without a new trick, and grow a
 *  risk meter (0-100, decaying slowly while the combo lives). Holding the BANK offer
 *  cashes the unbanked tail at once and resets the chain, securing the points already
 *  banked as a floor: low risk pays the base (1X), mid risk 1.5X, high risk (70+) pays
 *  double. A heavy crash below high risk loses only the tail above the floor; a crash
 *  at high risk wipes the whole meter, floor included. Auto-bank after 2.5 s pays
 *  the base multiplier only, so banking early at high risk is the bold play. */
const NEAR_RANGE_SQ = 25 * 25;
const _nearScratch = new THREE.Vector3();

export interface BankedCombo { total: number; payout: number; tricks: { name: string; points: number }[] }
export class Stunts implements System {
  private root: HTMLDivElement;
  private scoreEl: HTMLDivElement;
  private bestEl: HTMLDivElement;
  private labelEl: HTMLDivElement;
  private recordSubEl: HTMLDivElement;
  private recordDateEl: HTMLDivElement;
  private queueEl: HTMLDivElement;
  private lastQueueCount = -1;
  private topKindEl: HTMLDivElement;
  private secondTopKindEl: HTMLDivElement;
  private hiddenChipEl: HTMLDivElement;
  private lastTopKind = '';
  private lastSecondTopKind = '';
  private topKindDimmedPrev = false;
  private tricksEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private riskEl: HTMLDivElement;
  private risk = 0; // 0..100: grows per trick, decays while combo lives; >=70 is high risk
  private riskShown = -1;
  private combo = 0;
  private chain = 0;
  private bankTimer = -1;
  private bankedFloor = 0; // points secured by manual banks in this combo; only the tail above it is at risk
  private bankedCash = 0; // cash already paid by manual banks in this combo
  private airTime = 0;
  private wasAir = false;
  private driftTime = 0;
  private driftIntegral = 0;
  private topArmed = true;
  private topCooldown = 0;
  private twoTime = 0;
  private pitchAcc = 0;
  private yawAcc = 0;
  private prevQuat = new THREE.Quaternion();
  private prevVehicle: Vehicle | null = null;
  private pendingNear: { v: Vehicle; t: number }[] = [];
  private nearCooldown = new Map<Vehicle, number>();
  private nearScanTick = 0;
  private sessionBest = 0;
  private sessionBestTrick: { name: string; points: number } | null = null;
  private persistedBest = 0;
  private persistedBestTrick: { name: string; points: number } | null = null;
  private persistedRecordTrick: string | null = null;
  private persistedRecordMargin = 0;
  private persistedRecordDate: string | null = null; // 'YYYY-MM-DD' local date the all-time best was set
  private byTrick = new Map<string, { points: number; count: number }>();
  private recordQueue: { big: string; small: string; secs: number; margin: number }[] = [];
  private recordToastUntil = -1;
  private pendingMilestone: { kind: string; count: number } | null = null;
  private recordUnhideUntil = -1;
  private slowmoT = 0;
  private secondBurstT = -1; // scaled seconds until the L661 second ring burst
  private secondBurstMargin = 0;
  private slowmoPrev = 1;
  private slowmoScale = 0.6;
  private comboBoostUntil = -1;
  private boostChain = 0; // pickups in the current 2X window: 1 = fresh, 2+ = refreshes
  private boostShown = false;
  private bankHintUntil = -1; // game.time until the L664 BANK SOON? hint stays up after a 2X lapse
  private bankHintShown = false;
  private bankHintEl: HTMLDivElement;
  private lastBoostSecs = -1;
  private idleTimer = 0;
  private idleDimmed = false;
  private idleFlashPending = false; // L662: record dip fired while dimmed — re-brighten idle HUD for 1 s after the combo ends
  private idleFlashT = 0;
  private fadeReturnT = -1; // seconds left easing the idle fade back to full (L454)
  private fadeReturnFrom = 0; // fade fraction captured when the reversal started
  private nightGlowBucket = -1;
  private glowForceReapply = false; // L458: force glow re-apply on first applyIdleFade after unhide
  private hideBestPref = false;
  private bestHidden = false;
  /** Last combo that banked (total points, cash payout, per-trick breakdown); null until first bank. */
  public lastBanked: BankedCombo | null = null;
  /** Last 5 banked combos, newest first. */
  public bankedHistory: BankedCombo[] = [];
  private currentTricks: { name: string; points: number }[] = [];

  bestCombo(): number { return Math.max(this.sessionBest, this.persistedBest); }
  bestTrick(): { name: string; points: number } | null {
    return (this.sessionBestTrick?.points ?? 0) >= (this.persistedBestTrick?.points ?? 0) ? this.sessionBestTrick : this.persistedBestTrick;
  }
  bestByTrick(): { name: string; points: number; count: number }[] {
    return [...this.byTrick.entries()]
      .map(([name, v]) => ({ name, points: v.points, count: v.count }))
      .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  }
  private trickKind(name: string): string {
    if (name.startsWith('BIG AIR')) return 'AIR';
    if (name.startsWith('DRIFT')) return 'DRIFT';
    if (name.startsWith('TOP SPEED')) return 'TOP SPEED';
    if (name.startsWith('TWO WHEELS')) return 'TWO WHEELS';
    if (name.startsWith('BARREL ROLL')) return 'BARREL ROLL';
    if (name.startsWith('FLIP')) return 'FLIP';
    if (name.startsWith('NEAR MISS')) return 'NEAR MISS';
    const cut = name.search(/\d/);
    return (cut > 0 ? name.slice(0, cut) : name).trim().toUpperCase() || 'TRICK';
  }
  private static readonly TRICK_COLORS: Record<string, string> = {
    AIR: '#4fd8ff', DRIFT: '#8dff9a', FLIP: '#ff6ec7', 'BARREL ROLL': '#ff6ec7',
    'NEAR MISS': '#ffffff', 'TOP SPEED': '#ff9a3d', 'TWO WHEELS': '#c07dff',
  };
  private floaterColor(kind: string): string { return Stunts.TRICK_COLORS[kind] ?? '#ffd45a'; }
  private readonly _q = new THREE.Quaternion();
  private readonly _axis = new THREE.Vector3();
  private readonly _floaterPos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).stunts = this;
    this.root = document.createElement('div');
    this.root.id = 'stunts';
    this.root.innerHTML = `<div id="stunts-label">STUNT COMBO</div><div id="stunts-queue"></div><div id="stunts-score">0</div><div id="stunts-bank-hint" style="display:none">BANK SOON?</div><div id="stunts-topkind"></div><div id="stunts-topkind2"></div><div id="stunts-best"></div><div id="stunts-record-sub"></div><div id="stunts-record-date"></div><div id="stunts-bar-wrap"><div id="stunts-bar"></div></div><div id="stunts-risk-wrap"><div id="stunts-risk"></div></div><div id="stunts-tricks"></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    this.hiddenChipEl = document.createElement('div');
    this.hiddenChipEl.id = 'stunts-hidden-chip';
    this.hiddenChipEl.textContent = 'BEST HIDDEN · B';
    this.hiddenChipEl.style.display = 'none';
    if (ui) ui.appendChild(this.hiddenChipEl);
    const style = document.createElement('style');
    style.textContent = `
      #stunts { position:absolute; right:32px; top:50%; transform:translateY(-50%); text-align:right; pointer-events:none; opacity:0; transition:opacity .25s; }
      #stunts.on { opacity:1; }
      #stunts-label { font-family:'Bebas Neue'; font-size:20px; letter-spacing:4px; color:#ffd45a; text-shadow:0 2px 8px rgba(0,0,0,.9); transition:color .12s; }
      #stunts-label.boost-low { color:#ffd45a; text-shadow:0 0 14px rgba(255,212,90,.9), 0 2px 8px rgba(0,0,0,.9); }
      #stunts-label.boost-low.boost-low-alt { color:#ff5252; text-shadow:0 0 14px rgba(255,60,60,.95), 0 2px 8px rgba(0,0,0,.9); }
      #stunts-score { font-family:'Bebas Neue'; font-size:56px; line-height:.9; color:#fff; text-shadow:0 0 18px rgba(255,170,0,.55), 0 2px 8px rgba(0,0,0,.9); transition:color .12s; }
      #stunts-score.boost-low { color:#ff5252; text-shadow:0 0 18px rgba(255,60,60,.95), 0 2px 8px rgba(0,0,0,.9); }
      #stunts-score.boost-low.boost-low-alt { color:#ffd45a; text-shadow:0 0 18px rgba(255,212,90,.9), 0 2px 8px rgba(0,0,0,.9); }
      #stunts-bank-hint { font-family:'Bebas Neue'; font-size:14px; letter-spacing:2px; color:#c9b98a; text-shadow:0 2px 6px rgba(0,0,0,.9); opacity:.55; min-height:15px; }
      #stunts-bar-wrap { width:180px; height:6px; background:rgba(0,0,0,.5); border-radius:3px; margin:6px 0 8px auto; overflow:hidden; }
      #stunts-best { font-family:'Bebas Neue'; font-size:16px; letter-spacing:2px; color:#8fd8ff; text-shadow:0 2px 6px rgba(0,0,0,.9); min-height:18px; }
      #stunts-record-sub { font-family:'Bebas Neue'; font-size:13px; letter-spacing:1.5px; color:#c9b98a; text-shadow:0 2px 6px rgba(0,0,0,.9); min-height:15px; opacity:.65; }
      #stunts-record-sub.margin-huge { color:#ffd45a; text-shadow:0 0 10px rgba(255,212,90,.75), 0 2px 6px rgba(0,0,0,.9); }
      #stunts-record-sub.margin-monster { color:#fff; text-shadow:0 0 14px rgba(255,255,255,.95), 0 0 6px rgba(255,230,150,.8), 0 2px 6px rgba(0,0,0,.9); }
      #stunts-record-date { font-family:'Bebas Neue'; font-size:12px; letter-spacing:1.5px; color:#9a8f6d; text-shadow:0 2px 6px rgba(0,0,0,.9); min-height:14px; opacity:.5; }
      #stunts-queue { font-family:'Bebas Neue'; font-size:13px; letter-spacing:2px; color:#c9b98a; text-shadow:0 2px 6px rgba(0,0,0,.9); min-height:15px; opacity:.55; }
      #stunts-topkind { font-family:'Bebas Neue'; font-size:14px; letter-spacing:1.5px; color:#8dff9a; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.2; }
      #stunts-topkind2 { font-family:'Bebas Neue'; font-size:12px; letter-spacing:1.5px; color:#6fae7a; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.2; opacity:.6; min-height:14px; }
      #stunts-risk-wrap { width:180px; height:6px; background:rgba(0,0,0,.5); border-radius:3px; margin:0 0 8px auto; overflow:hidden; }
      #stunts-risk { height:100%; width:0%; background:linear-gradient(90deg,#ffd45a,#ff7a2e); transition:background .12s, box-shadow .12s; }
      #stunts-risk.mid { background:linear-gradient(90deg,#ff9a3d,#ff5252); }
      #stunts-risk.high { background:linear-gradient(90deg,#ff5252,#ff2e2e); box-shadow:0 0 12px rgba(255,60,60,.95); }
      #stunts-bar { height:100%; width:100%; background:linear-gradient(90deg,#ffd45a,#ff7a2e); transition:background .12s, box-shadow .12s; }
      #stunts-bar.boost-low { background:linear-gradient(90deg,#ff5252,#ff2e2e); box-shadow:0 0 10px rgba(255,60,60,.95); }
      #stunts-bar.boost-low.boost-low-alt { background:linear-gradient(90deg,#ff8a5a,#ffd45a); box-shadow:0 0 3px rgba(255,212,90,.55); }
      #stunts-tricks { font-family:'Bebas Neue'; font-size:22px; letter-spacing:2px; color:#8dff9a; text-shadow:0 2px 6px rgba(0,0,0,.9); }
      #stunts-tricks div { animation: stunt-in .25s ease-out; }
      #stunts.idle { opacity:.8; }
      #stunts.idle #stunts-score { font-size:40px; opacity:.85; }
      #stunts.idle #stunts-best { font-size:18px; color:#ffd45a; }
      #stunts.idle #stunts-bar-wrap, #stunts.idle #stunts-risk-wrap, #stunts.idle #stunts-tricks { display:none; }
      #stunts.idle-dim { opacity:.35; }
      #stunts.idle-dim #stunts-score, #stunts.idle-dim #stunts-best { opacity:.6; }
      #stunts.idle-hidden { opacity:0; visibility:hidden; }
      #stunts-hidden-chip { position:absolute; right:32px; top:50%; transform:translateY(-50%); font-family:'Bebas Neue'; font-size:13px; letter-spacing:2px; color:#8a7d55; text-shadow:0 2px 6px rgba(0,0,0,.9); pointer-events:none; }
      @keyframes stunt-in { from { transform:translateX(24px); opacity:0; } to { transform:none; opacity:1; } }`;
    document.head.appendChild(style);
    this.scoreEl = this.root.querySelector('#stunts-score')!;
    this.bestEl = this.root.querySelector('#stunts-best')!;
    this.recordSubEl = this.root.querySelector('#stunts-record-sub')!;
    this.recordDateEl = this.root.querySelector('#stunts-record-date')!;
    this.queueEl = this.root.querySelector('#stunts-queue')!;
    this.topKindEl = this.root.querySelector('#stunts-topkind')!;
    this.secondTopKindEl = this.root.querySelector('#stunts-topkind2')!;
    this.labelEl = this.root.querySelector('#stunts-label')!;
    this.bankHintEl = this.root.querySelector('#stunts-bank-hint')!;
    this.riskEl = this.root.querySelector('#stunts-risk')!;
    this.loadBest();
    this.loadHidePref();
    this.loadByTrick();
    this.loadLastBanked();
    this.loadBankedHistory();
    this.renderCombo();
    this.tricksEl = this.root.querySelector('#stunts-tricks')!;
    this.barEl = this.root.querySelector('#stunts-bar')!;
    this.game.bus.on('impact', (e) => this.onImpact(e.vehicle, e.force));
    this.game.bus.on('comboBoost', (e) => {
      // Refresh, never stack: a pickup restarts the full window from now,
      // even if the previous window had only just started.
      const duration = Number.isFinite(e.duration) && e.duration > 0 ? e.duration : 15;
      this.boostChain = e.refreshed && this.boosted() ? this.boostChain + 1 : 1;
      e.chain = this.boostChain;
      this.comboBoostUntil = this.game.time + duration;
      this.boostShown = true;
      this.clearBankHint();
      this.renderCombo();
    });
  }

  private boosted(): boolean { return this.game.time < this.comboBoostUntil; }
  /** Public check so Pickups can flag a refresh instead of a fresh 2X. */
  isBoosted(): boolean { return this.boosted(); }
  /** Pickups in the current 2X window (1 = fresh, 2+ = refreshes); 0 when lapsed. */
  boostChainCount(): number { return this.boostChain; }
  private boostSecs(): number { return Math.max(0, Math.ceil(this.comboBoostUntil - this.game.time)); }
  private chainSuffix(): string { return this.boosted() && this.boostChain > 1 ? ` · CHAIN x${this.boostChain}` : ''; }

  private setBankHint(on: boolean) {
    if (this.bankHintShown === on) return;
    this.bankHintShown = on;
    this.bankHintEl.style.display = on ? 'block' : 'none';
  }
  private updateBankHint() {
    if (this.bankHintUntil <= 0 || this.combo <= 0 || this.game.time >= this.bankHintUntil) {
      this.bankHintUntil = -1;
      this.setBankHint(false);
      return;
    }
    this.setBankHint(true);
  }
  private clearBankHint() { this.bankHintUntil = -1; this.setBankHint(false); }

  private multiplier(): number {
    const base = 1 + Math.min(1, this.chain * 0.1);
    return this.boosted() ? base * 2 : base;
  }
  /** Risk 0..100 for the unbanked tail; 70+ is high risk (double bank, crash wipes all). */
  riskPercent(): number { return Math.round(this.risk); }
  riskTier(): 'LOW' | 'MID' | 'HIGH' { return this.risk >= 70 ? 'HIGH' : this.risk >= 35 ? 'MID' : 'LOW'; }
  isHighRisk(): boolean { return this.risk >= 70; }
  /** Manual-bank payout factor: base at low risk, 1.5X mid, double at high risk. */
  private riskFactor(): number { return this.risk >= 70 ? 2 : this.risk >= 35 ? 1.5 : 1; }
  private riskGain(points: number, name: string, airSecs: number): number {
    const kind = this.trickKind(name);
    let g = 12 + points / 30;
    if (kind === 'FLIP' || kind === 'BARREL ROLL') g += 8;
    else if (kind === 'AIR') g += Math.min(8, Math.max(0, airSecs - 0.8) * 4);
    else if (kind === 'NEAR MISS') g += 2;
    else if (kind === 'TOP SPEED') g += 4;
    return Math.min(26, Math.max(10, g));
  }
  private renderRisk() {
    const pct = Math.round(this.risk);
    if (pct === this.riskShown || !this.riskEl) return;
    this.riskShown = pct;
    this.riskEl.style.width = `${pct}%`;
    this.riskEl.classList.toggle('high', pct >= 70);
    this.riskEl.classList.toggle('mid', pct >= 35 && pct < 70);
  }
  /** Points above the last manual bank: the part a crash can still take. */
  private tail(): number { return Math.max(0, this.combo - this.bankedFloor); }
  /** Points already cashed out by manual banks in the current combo. */
  securedPoints(): number { return this.bankedFloor; }
  /** Unbanked points in the current combo. */
  unbankedPoints(): number { return this.tail(); }
  /** Tricks making up the unbanked tail (suffix of currentTricks, whose points sum to combo). */
  private tailTricks(): { name: string; points: number }[] {
    const out: { name: string; points: number }[] = [];
    let remaining = this.tail();
    for (let i = this.currentTricks.length - 1; i >= 0 && remaining > 0; i--) {
      out.unshift({ ...this.currentTricks[i] });
      remaining -= this.currentTricks[i].points;
    }
    return out;
  }
  /** Drop tricks from the end until only `points` worth remain (a crash reverts to the banked floor). */
  private trimTricksTo(points: number) {
    let sum = 0;
    for (const t of this.currentTricks) sum += t.points;
    while (this.currentTricks.length > 0 && sum > points) sum -= this.currentTricks.pop()!.points;
  }
  private recordBanked(total: number, payout: number, tricks: { name: string; points: number }[]) {
    if (total <= 0) return;
    this.lastBanked = { total, payout, tricks: [...tricks] };
    this.bankedHistory.unshift({ total, payout, tricks: [...tricks] });
    this.bankedHistory.length = Math.min(this.bankedHistory.length, 5);
    this.saveLastBanked();
    this.saveBankedHistory();
  }
  /** Manual bank: hold the offer to cash the tail at once and reset the chain.
   *  The points stay in the combo as a secured floor, so a later crash loses
   *  only tricks scored after this bank, and the risk meter restarts from 0 for
   *  the new tail. Payout follows risk: base (1X) early, 1.5X mid, double at
   *  high risk. The 2.5 s window restarts, so keeping going can still earn a
   *  full-multiplier auto-bank on the new tail. */
  private manualBank() {
    const tail = this.tail();
    if (tail <= 0) return;
    const factor = this.riskFactor();
    const payout = Math.round(tail * this.multiplier() * factor);
    this.recordBanked(tail, payout, this.tailTricks());
    this.bankedCash += payout;
    this.game.bus.emit('cash', { amount: payout, reason: 'stunt combo (manual bank)' });
    this.game.hud?.toast(factor >= 2 ? 'BANKED HIGH RISK' : 'BANKED EARLY',
      `+${payout} dollars · ${factor >= 2 ? '2X DOUBLE' : factor > 1 ? '1.5X RISK' : 'BASE'} · chain reset · ${this.combo} secured`, 2.2);
    this.bankedFloor = this.combo;
    this.chain = 0;
    this.risk = 0;
    this.bankTimer = 2.5;
    this.renderCombo();
  }

  private loadBest() {
    try {
      const raw = localStorage.getItem('havocbay_stunts_best');
      if (!raw) return;
      const d = JSON.parse(raw) as { combo?: number; trickName?: string; trickPoints?: number; recordTrick?: string; recordMargin?: number; recordDate?: string };
      this.persistedBest = Math.max(0, Math.floor(d.combo ?? 0));
      if (d.trickName && (d.trickPoints ?? 0) > 0) this.persistedBestTrick = { name: d.trickName, points: d.trickPoints! };
      if (typeof d.recordTrick === 'string' && d.recordTrick) this.persistedRecordTrick = d.recordTrick;
      if (typeof d.recordMargin === 'number' && Number.isFinite(d.recordMargin) && d.recordMargin >= 0) this.persistedRecordMargin = Math.floor(d.recordMargin);
      if (typeof d.recordDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.recordDate)) this.persistedRecordDate = d.recordDate;
    } catch { /* corrupted / unavailable storage: session-only bests */ }
  }

  private saveBest() {
    try {
      localStorage.setItem('havocbay_stunts_best', JSON.stringify({
        combo: this.persistedBest,
        trickName: this.persistedBestTrick?.name,
        trickPoints: this.persistedBestTrick?.points,
        recordTrick: this.persistedRecordTrick ?? undefined,
        recordMargin: this.persistedRecordMargin > 0 ? this.persistedRecordMargin : undefined,
        recordDate: this.persistedRecordDate ?? undefined,
      }));
    } catch { /* storage unavailable */ }
  }

  private static todayKey(): string {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  }
  private static formatRecordDate(iso: string): string {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return iso;
    return `${d} ${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][m - 1] ?? ''} ${y}`;
  }

  private static readonly HIDE_KEY = 'havocbay-stunts-best-hide';

  private loadHidePref() {
    try { this.hideBestPref = localStorage.getItem(Stunts.HIDE_KEY) === '1'; } catch { /* storage unavailable */ }
  }

  private saveHidePref() {
    try { localStorage.setItem(Stunts.HIDE_KEY, this.hideBestPref ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  private syncHiddenChip() {
    if (this.hiddenChipEl) this.hiddenChipEl.style.display = this.bestHidden ? 'block' : 'none';
  }

  /** Toggle fully hiding the idle best; persists the preference and applies it while idle.
   *  A new trick (renderCombo's active branch) lifts the hide, so it lasts until the next trick. */
  /** Persisted hide preference, so the pause menu can reflect it without toggling. */
  isBestHidePref(): boolean { return this.hideBestPref; }

  toggleBestHide(): boolean {
    this.hideBestPref = !this.hideBestPref;
    this.recordUnhideUntil = -1; // explicit user choice overrides a record unhide window
    if (!this.hideBestPref) this.glowForceReapply = true; // L458: night glow may be stale while hidden
    this.saveHidePref();
    if (this.combo <= 0 && Math.max(this.sessionBest, this.persistedBest) > 0) {
      this.bestHidden = this.hideBestPref;
      this.root.classList.toggle('idle-hidden', this.bestHidden);
    }
    this.syncHiddenChip();
    return this.hideBestPref;
  }

  private loadByTrick() {
    try {
      const raw = localStorage.getItem('havocbay_stunts_by_trick');
      if (!raw) return;
      const d = JSON.parse(raw) as Record<string, unknown>;
      for (const [k, v] of Object.entries(d)) {
        if (!k) continue;
        // Legacy format stored a bare best number; a best implies at least one hit.
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) { this.byTrick.set(k, { points: Math.floor(v), count: 1 }); continue; }
        if (v && typeof v === 'object') {
          const o = v as { points?: unknown; count?: unknown };
          if (typeof o.points === 'number' && Number.isFinite(o.points) && o.points > 0) {
            this.byTrick.set(k, { points: Math.floor(o.points), count: typeof o.count === 'number' && Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 1 });
          }
        }
      }
    } catch { /* corrupted / unavailable storage: start empty */ }
  }

  private loadLastBanked() {
    try {
      const raw = localStorage.getItem('havocbay_stunts_last_banked');
      if (!raw) return;
      const d = JSON.parse(raw) as { total?: unknown; payout?: unknown; tricks?: unknown };
      if (typeof d.total !== 'number' || !Number.isFinite(d.total) || d.total <= 0) return;
      if (typeof d.payout !== 'number' || !Number.isFinite(d.payout) || d.payout < 0) return;
      if (!Array.isArray(d.tricks)) return;
      const tricks: BankedCombo['tricks'] = [];
      for (const t of d.tricks.slice(0, 64)) {
        if (t && typeof t === 'object' && typeof (t as any).name === 'string' && (t as any).name && typeof (t as any).points === 'number' && Number.isFinite((t as any).points) && (t as any).points > 0) {
          tricks.push({ name: (t as any).name, points: Math.floor((t as any).points) });
        }
      }
      if (tricks.length > 0) this.lastBanked = { total: Math.floor(d.total), payout: Math.floor(d.payout), tricks };
    } catch { /* corrupted / unavailable storage: no restored breakdown */ }
  }

  private saveLastBanked() {
    try {
      if (!this.lastBanked) return;
      localStorage.setItem('havocbay_stunts_last_banked', JSON.stringify(this.lastBanked));
    } catch { /* storage unavailable */ }
  }

  private static parseBankedCombo(d: unknown): BankedCombo | null {
    if (!d || typeof d !== 'object') return null;
    const o = d as { total?: unknown; payout?: unknown; tricks?: unknown };
    if (typeof o.total !== 'number' || !Number.isFinite(o.total) || o.total <= 0) return null;
    if (typeof o.payout !== 'number' || !Number.isFinite(o.payout) || o.payout < 0) return null;
    if (!Array.isArray(o.tricks)) return null;
    const tricks: BankedCombo['tricks'] = [];
    for (const t of o.tricks.slice(0, 64)) {
      if (t && typeof t === 'object' && typeof (t as any).name === 'string' && (t as any).name && typeof (t as any).points === 'number' && Number.isFinite((t as any).points) && (t as any).points > 0) {
        tricks.push({ name: (t as any).name, points: Math.floor((t as any).points) });
      }
    }
    return tricks.length > 0 ? { total: Math.floor(o.total), payout: Math.floor(o.payout), tricks } : null;
  }

  private loadBankedHistory() {
    try {
      const raw = localStorage.getItem('havocbay_stunts_banked_history');
      if (raw) {
        const d = JSON.parse(raw);
        if (Array.isArray(d)) {
          for (const entry of d.slice(0, 5)) {
            const parsed = Stunts.parseBankedCombo(entry);
            if (parsed) this.bankedHistory.push(parsed);
          }
        }
      }
    } catch { /* corrupted / unavailable storage: fall back to lastBanked below */ }
    if (this.bankedHistory.length === 0 && this.lastBanked) {
      const parsed = Stunts.parseBankedCombo(this.lastBanked);
      if (parsed) this.bankedHistory.push(parsed);
    }
  }

  private saveBankedHistory() {
    try {
      localStorage.setItem('havocbay_stunts_banked_history', JSON.stringify(this.bankedHistory.slice(0, 5)));
    } catch { /* storage unavailable */ }
  }

  private saveByTrick() {
    try {
      const o: Record<string, { points: number; count: number }> = {};
      for (const [k, v] of this.byTrick) o[k] = { points: v.points, count: v.count };
      localStorage.setItem('havocbay_stunts_by_trick', JSON.stringify(o));
    } catch { /* storage unavailable */ }
  }

  private onImpact(v: Vehicle, force: number) {
    const pv = this.game.player.vehicle;
    if (!pv || v !== pv) return;
    // Any hit cancels in-flight near-miss confirmations.
    this.pendingNear.length = 0;
    // Heavy crash at high risk wipes the whole meter, secured floor included.
    // Below high risk only the unbanked tail above the last manual bank is lost;
    // points already banked stay secured (cash is gone for good) and the window
    // restarts so a new chain can rebuild on that floor, risk meter reset.
    if (force / Math.max(1, v.spec.mass) > 220 && this.combo > 0) {
      if (this.isHighRisk()) {
        const lost = this.combo;
        this.combo = 0; this.bankedFloor = 0; this.bankedCash = 0; this.chain = 0;
        this.bankTimer = -1; this.risk = 0; this.currentTricks = [];
        this.clearRecordToasts();
        this.clearBankHint();
        this.renderCombo();
        this.tricksEl.innerHTML = '';
        this.game.hud?.toast('RISK WIPED', `${lost} pts lost · high-risk crash`, 1.8);
        return;
      }
      const tail = this.tail();
      if (tail > 0) {
        this.trimTricksTo(this.bankedFloor);
        this.combo = this.bankedFloor;
        this.chain = 0;
        this.risk = 0;
        this.bankTimer = this.bankedFloor > 0 ? 2.5 : -1;
        this.clearRecordToasts();
        this.clearBankHint();
        this.renderCombo();
        this.game.hud?.toast(this.bankedFloor > 0 ? 'TAIL LOST' : 'COMBO LOST',
          this.bankedFloor > 0 ? `${tail} pts lost · ${this.bankedFloor} banked safe` : 'heavy crash', 1.6);
      }
    }
  }

  private add(points: number, name: string, airSecs = 0) {
    if (points <= 0) return;
    const prevBest = Math.max(this.sessionBest, this.persistedBest);
    const prevPersisted = this.persistedBest;
    const prevTrickPts = Math.max(this.sessionBestTrick?.points ?? 0, this.persistedBestTrick?.points ?? 0);
    this.combo += points;
    this.chain++;
    this.risk = Math.min(100, this.risk + this.riskGain(points, name, airSecs));
    if (this.combo > this.sessionBest) this.sessionBest = this.combo;
    if (points > (this.sessionBestTrick?.points ?? 0)) this.sessionBestTrick = { name, points };
    let isRecord = false;
    let recordMargin = 0;
    let dirty = false;
    if (this.combo > prevBest) { this.persistedBest = this.combo; dirty = true; if (prevBest > 0) { isRecord = true; recordMargin = this.combo - prevBest; } }
    if (this.combo > prevPersisted) {
      this.persistedRecordTrick = name;
      this.persistedRecordMargin = prevPersisted > 0 ? this.combo - prevPersisted : 0;
      this.persistedRecordDate = Stunts.todayKey();
      dirty = true;
    }
    if (points > prevTrickPts) {
      if (points > (this.persistedBestTrick?.points ?? 0)) { this.persistedBestTrick = { name, points }; dirty = true; }
      if (prevTrickPts > 0) { isRecord = true; if (recordMargin <= 0) recordMargin = points - prevTrickPts; }
    }
    if (dirty) this.saveBest();
    const kind = this.trickKind(name);
    const prev = this.byTrick.get(kind);
    const newCount = (prev?.count ?? 0) + 1;
    this.byTrick.set(kind, { points: Math.max(prev?.points ?? 0, points), count: newCount });
    this.saveByTrick();
    if (newCount === 10 || newCount === 25 || newCount === 50) {
      // Defer behind any record toast already on screen so the milestone
      // does not overwrite it; update() shows it once the toast slot frees.
      if (this.game.time < this.recordToastUntil || isRecord) this.pendingMilestone = { kind, count: newCount };
      else this.game.hud?.toast(`${kind} ×${newCount}!`, 'best-by-trick milestone', 2.2);
    }
    if (isRecord) {
      // HUD toast is a single element: queue while one is still up so a
      // faster second record never overwrites (and loses) the first.
      const effMargin = this.combo > prevPersisted && prevPersisted > 0 ? this.combo - prevPersisted : recordMargin;
      const tier = effMargin >= 500 ? ' · MONSTER MARGIN' : effMargin >= 250 ? ' · HUGE MARGIN' : '';
      const entry = this.combo > prevPersisted
        // All-time best: name the trick that set it and the margin over the old record.
        ? { big: 'NEW ALL-TIME BEST!', small: prevPersisted > 0
          ? `${name} +${points} · beat old best by ${this.combo - prevPersisted} (${prevPersisted} → ${this.combo})${tier}`
          : `${name} +${points} · first all-time best`, secs: 2.6, margin: recordMargin, allTime: true, trick: name, combo: this.combo, points }
        : { big: 'NEW BEST COMBO!', small: `${this.combo} · ${name} +${points}${tier}`, secs: 2.2, margin: recordMargin, allTime: false, trick: name, combo: this.combo, points };
      if (this.game.time < this.recordToastUntil) this.queueRecordToast(entry);
      else this.showRecordToast(entry);
    }
    this.bankTimer = 2.5;
    const pv = this.game.player.vehicle;
    if (pv) {
      if (kind === 'AIR' && airSecs > 0.8) {
        // Landing payoff: spawn above the car, higher the longer the air.
        this._floaterPos.copy(pv.position);
        this._floaterPos.y += Math.min(6, 1.5 + (airSecs - 0.8) * 1.5);
        (this.game as any).floaters?.drive(`${name}  +${points}`, this._floaterPos, this.floaterColor(kind), 1.15 + Math.min(0.35, (airSecs - 0.8) * 0.2), Math.min(4.5, 1.6 + (airSecs - 0.8) * 1.3));
      } else if (kind === 'FLIP' || kind === 'BARREL ROLL') {
        this._floaterPos.copy(pv.position);
        this._floaterPos.y += 3;
        (this.game as any).floaters?.drive(`${name}  +${points}`, this._floaterPos, this.floaterColor(kind), 1.15);
      } else {
        (this.game as any).floaters?.drive(`${name}  +${points}`, pv.position, this.floaterColor(kind), 1.15);
      }
    }
    this.currentTricks.push({ name, points });
    const line = document.createElement('div');
    line.textContent = `${name}  +${points}`;
    line.style.color = this.floaterColor(kind);
    this.tricksEl.prepend(line);
    while (this.tricksEl.children.length > 4) this.tricksEl.lastElementChild?.remove();
    this.renderCombo();
    this.scoreEl.animate([{ transform: 'scale(1.45)', color: '#ffe27a' }, { transform: 'scale(1)', color: '#fff' }], { duration: 220, easing: 'ease-out' });
  }

  /** L452: a new all-time best briefly unhides a L199-hidden HUD for the
   *  record toast. The hide preference itself is untouched, so the idle
   *  dim/hide cycle re-hides it once the fresh idle window runs out. */
  private unhideForRecord(secs: number) {
    if (!this.hideBestPref) return;
    this.recordUnhideUntil = this.game.time + secs;
    if (!this.bestHidden) return;
    this.bestHidden = false;
    this.glowForceReapply = true; // L458: re-apply night glow on first fade after record unhide
    this.idleTimer = 0;
    this.clearIdleFade();
    this.root.classList.remove('idle-hidden');
    this.syncHiddenChip();
  }
  private showRecordToast(entry: { big: string; small: string; secs: number; margin: number; allTime?: boolean; trick?: string; combo?: number; points?: number }) {
    if (entry.big === 'NEW ALL-TIME BEST!') this.unhideForRecord(entry.secs);
    this.game.hud?.toast(entry.big, entry.small, entry.secs);
    this.recordToastUntil = this.game.time + entry.secs;
    this.recordSlowMo(entry.margin);
    this.recordSparkBurst(entry.margin);
    // L460: single show-time hook — queued entries emit here on drain, never in
    // queueRecordToast, so audio chimes exactly once per visible toast.
    this.game.bus.emit('record', { big: entry.big, small: entry.small, margin: entry.margin, allTime: entry.allTime ?? entry.big === 'NEW ALL-TIME BEST!', trick: entry.trick, combo: entry.combo, points: entry.points });
  }
  /** Gold sparks at the player's vehicle, scaled by the record margin (same
   *  0..500 ramp as the slow-mo dip): squeakers puff, 500+ monsters erupt. */
  private recordSparkBurst(margin: number) {
    const pv = this.game.player.vehicle;
    const fx = (this.game as any).fx;
    if (!pv || pv.destroyed || !fx?.emit) return;
    const t = Math.min(1, Math.max(0, margin) / 500);
    this._floaterPos.copy(pv.position);
    this._floaterPos.y += 0.8;
    fx.emit('sparks', this._floaterPos, { count: Math.round(8 + 32 * t), intensity: 0.5 + 0.9 * t, color: 0xffd45a });
    // L661: HUGE/MONSTER dips get a second, delayed ring burst at low height.
    // A smaller later record must not cancel a pending big one.
    if (margin >= 250) { this.secondBurstT = 0.35; this.secondBurstMargin = margin; }
  }
  /** Second L661 burst: wider, lower, and scaled by margin past the 250 HUGE tier. */
  private updateSecondBurst(dt: number) {
    if (this.secondBurstT < 0) return;
    this.secondBurstT -= dt;
    if (this.secondBurstT > 0) return;
    const margin = this.secondBurstMargin;
    this.secondBurstT = -1;
    const pv = this.game.player.vehicle;
    const fx = (this.game as any).fx;
    if (!pv || pv.destroyed || !fx?.emit) return;
    const t = Math.min(1, Math.max(0, margin - 250) / 250);
    this._floaterPos.copy(pv.position);
    this._floaterPos.y += 0.35;
    fx.emit('sparks', this._floaterPos, { count: Math.round(20 + 28 * t), intensity: 0.8 + 0.7 * t, color: 0xffd45a });
  }
  private syncRecordQueue() {
    if (!this.queueEl) return;
    const n = this.recordQueue.length;
    if (n === this.lastQueueCount) return;
    this.lastQueueCount = n;
    this.queueEl.textContent = n > 0 ? `+${n} RECORDS QUEUED` : '';
  }
  private queueRecordToast(entry: { big: string; small: string; secs: number; margin: number }) {
    if (this.recordQueue.some((q) => q.big === entry.big && q.small === entry.small)) return;
    if (this.recordQueue.length >= 2) this.recordQueue.shift(); // keep the newest two
    this.recordQueue.push(entry);
    this.syncRecordQueue();
  }
  private clearRecordToasts() {
    this.recordQueue.length = 0;
    this.recordToastUntil = -1;
    this.pendingMilestone = null;
    this.syncRecordQueue();
  }
  private drainRecordQueue() {
    if (this.game.time < this.recordToastUntil || this.recordQueue.length === 0) return;
    const next = this.recordQueue.shift();
    if (next) { this.showRecordToast(next); this.syncRecordQueue(); }
  }

  private recordSlowMo(margin: number) {
    // L662: arm a 1 s re-brighten of the dimmed idle best. recordSlowMo runs
    // before renderCombo clears the idle fade, so idleDimmed still reflects
    // the pre-trick state here; the flash itself plays out in the idle branch
    // of update() once the combo banks (the active HUD is already bright).
    if (this.idleDimmed && !this.bestHidden) { this.idleFlashPending = true; this.idleFlashT = 1; }
    // Dip for record drama; only steal timeScale from normal play
    // (pause / photo / cheat slow-mo / death own it and must not be clobbered).
    // Depth/duration scale with the margin over the old best: a +5 squeaker
    // barely dips (0.6x, 0.4 s), a 500+ monster dips deepest (0.35x, 0.9 s).
    if (this.slowmoT > 0 || Math.abs(this.game.timeScale - 1) > 0.001) return;
    const t = Math.min(1, Math.max(0, margin) / 500);
    // L660: physical payoff, only when the dip actually fires (guard above).
    this.game.shake += 0.004 + 0.016 * t;
    this.slowmoScale = 0.6 - 0.25 * t;
    this.slowmoPrev = this.game.timeScale;
    this.game.timeScale = this.slowmoScale;
    this.slowmoT = 0.4 + 0.5 * t;
  }

  private updateSlowMo(dt: number) {
    if (this.slowmoT <= 0) return;
    // Another system took over timeScale (pause/photo/cheats/wheel): back off.
    if (this.game.timeScale !== this.slowmoScale) { this.slowmoT = 0; return; }
    this.slowmoT -= dt / this.slowmoScale; // dt is scaled; convert back to real seconds.
    if (this.slowmoT <= 0) { this.slowmoT = 0; this.game.timeScale = this.slowmoPrev; }
  }

  private static reducedMotion(): boolean {
    try {
      const rm = localStorage.getItem('havocbay-reduce-motion');
      return !!rm && rm !== '0' && rm !== 'false';
    } catch { return false; }
  }

  private applyBoostPulse(boostSecs: number) {
    const low = boostSecs > 0 && boostSecs <= 3;
    const alt = low && boostSecs % 2 === 0;
    this.labelEl.classList.toggle('boost-low', low);
    this.labelEl.classList.toggle('boost-low-alt', alt);
    // Bank bar warns with the label: red glow in the low window, shrinking
    // to a dimmer gold glow on the alternating (even-second) beat. Guarded:
    // renderCombo() runs once in the constructor before barEl is assigned.
    // L665: reduced motion holds the bar solid red (no gold/red alternation).
    this.barEl?.classList.toggle('boost-low', low);
    this.barEl?.classList.toggle('boost-low-alt', alt && !Stunts.reducedMotion());
    // L666: score warns on the same beat as label/bar — red on odd seconds,
    // gold on the even-second alt; reduced motion holds it solid red (L665).
    this.scoreEl?.classList.toggle('boost-low', low);
    this.scoreEl?.classList.toggle('boost-low-alt', alt && !Stunts.reducedMotion());
  }

  /** Ease idle-best opacity .8 -> .35 (and score/best children .85/1 -> .6)
   *  linearly over the 10 s idle window, using the idle timer fraction. At
   *  night (gfx.night / uNight 0..1) the dimmed floor lifts and a faint gold
   *  glow is added, scaled by night, so the best stays findable in the dark.
   *  L456: the glow eases in from zero between night 0.05 and 0.5 (smoothstep
   *  on the dusk window, still multiplied by night), so day/noon dimming
   *  holds its floors until dusk and the `glow * f` lift never steps or
   *  dips through sunset. */
  private applyIdleFade() {
    this.applyFadeFraction(Math.min(1, Math.max(0, this.idleTimer / 10)));
  }
  /** L200 fraction helper, shared by the 10 s fade-in and the L454 fade-back. */
  private applyFadeFraction(f: number) {
    const night = Math.min(1, Math.max(0, this.game.gfx?.night ?? 0));
    const dusk = Math.min(1, Math.max(0, (night - 0.05) / 0.45));
    const glow = night * dusk * dusk * (3 - 2 * dusk);
    // L457: rain > 0.3 tints the dimmed best toward wet neon (blue-gold) so
    // night rain does not wash the gold out; scaled by f so noon stays put.
    const rain = Math.min(1, Math.max(0, ((this.game.gfx?.wx?.rain ?? 0) - 0.3) / 0.7));
    this.root.style.transition = 'none';
    this.root.style.opacity = String(0.8 - 0.45 * f + 0.22 * glow * f + 0.06 * rain * f);
    this.scoreEl.style.opacity = String(0.85 - 0.25 * f + 0.18 * glow * f + 0.05 * rain * f);
    this.bestEl.style.opacity = String(1 - 0.4 * f + 0.2 * glow * f + 0.05 * rain * f);
    this.recordSubEl.style.opacity = String(0.65 - 0.35 * f + 0.15 * glow * f + 0.04 * rain * f);
    this.recordDateEl.style.opacity = String(0.5 - 0.3 * f + 0.12 * glow * f + 0.04 * rain * f);
    const bucket = Math.round(glow * 10) * 100 + Math.round(rain * 10);
    const forceGlow = this.glowForceReapply; // L458: first fade after unhide re-applies glow even if bucket unchanged
    this.glowForceReapply = false;
    if (forceGlow || bucket !== this.nightGlowBucket) {
      this.nightGlowBucket = bucket;
      if (glow > 0 || rain > 0) {
        // Gold (255,212,90) -> blue-gold (110,200,255) as rain rises.
        const r = Math.round(255 - 145 * rain), g = Math.round(212 - 12 * rain), b = Math.round(90 + 165 * rain);
        const a = Math.max(0.3 + 0.45 * night, 0.35 * rain);
        const ab = Math.max(0.25 + 0.4 * night, 0.3 * rain);
        const al = Math.max(0.2 + 0.3 * night, 0.28 * rain);
        this.scoreEl.style.textShadow = `0 0 ${8 + 12 * night + 4 * rain}px rgba(${r},${g},${b},${a}), 0 2px 8px rgba(0,0,0,.9)`;
        this.bestEl.style.textShadow = `0 0 ${6 + 10 * night + 4 * rain}px rgba(${r},${g},${b},${ab}), 0 2px 6px rgba(0,0,0,.9)`;
        this.labelEl.style.textShadow = `0 0 ${6 + 8 * night + 4 * rain}px rgba(${r},${g},${b},${al}), 0 2px 8px rgba(0,0,0,.9)`;
      } else {
        this.scoreEl.style.textShadow = '';
        this.bestEl.style.textShadow = '';
        this.labelEl.style.textShadow = '';
      }
    }
    this.idleDimmed = f >= 1;
    this.root.classList.toggle('idle-dim', f >= 1);
  }
  /** L205: while idle-dimmed, show the #1 best-by-trick kind under the score.
   *  L464: a dimmer #2 kind follows it, only while dimmed, so a close
   *  second place still chases. byTrick is static while idle (add() needs
   *  an active combo), so only sort on the transition into the dimmed state. */
  private refreshTopKind() {
    const eligible = this.combo <= 0 && this.idleDimmed && !this.bestHidden;
    if (!eligible) {
      this.topKindDimmedPrev = false;
      if (this.lastTopKind !== '') { this.lastTopKind = ''; this.topKindEl.textContent = ''; }
      if (this.lastSecondTopKind !== '') { this.lastSecondTopKind = ''; this.secondTopKindEl.textContent = ''; }
      return;
    }
    if (this.topKindDimmedPrev) return;
    this.topKindDimmedPrev = true;
    const ranked = this.bestByTrick();
    const top = ranked[0];
    const text = top ? `TOP ${top.name} +${top.points}${top.count > 1 ? ` ×${top.count}` : ''}` : '';
    const second = ranked[1];
    const secondText = second ? `2ND ${second.name} +${second.points}${second.count > 1 ? ` ×${second.count}` : ''}` : '';
    if (secondText !== this.lastSecondTopKind) {
      this.lastSecondTopKind = secondText;
      this.secondTopKindEl.textContent = secondText;
    }
    if (text !== this.lastTopKind) {
      this.lastTopKind = text;
      this.topKindEl.textContent = text;
      // L463: one gold flash on the transition into dimmed, so the newly
      // visible leaderboard line is noticed without a toast. Guarded by
      // topKindDimmedPrev above, so this runs once per dim entry.
      if (text) {
        this.topKindEl.animate(
          [
            { color: '#ffd45a', textShadow: '0 0 14px rgba(255,212,90,.95), 0 2px 6px rgba(0,0,0,.9)' },
            { color: '#8dff9a', textShadow: '0 2px 6px rgba(0,0,0,.9)' },
          ],
          { duration: 1000, easing: 'ease-out' },
        );
      }
    }
  }
  private rawClearIdleFade() {
    this.fadeReturnT = -1;
    this.root.style.transition = '';
    this.root.style.opacity = '';
    this.scoreEl.style.opacity = '';
    this.bestEl.style.opacity = '';
    this.recordSubEl.style.opacity = '';
    this.recordDateEl.style.opacity = '';
    this.refreshTopKind();
    this.scoreEl.style.textShadow = '';
    this.bestEl.style.textShadow = '';
    this.labelEl.style.textShadow = '';
    this.nightGlowBucket = -1;
    this.root.classList.remove('idle-dim');
    this.idleDimmed = false;
  }
  /** L454: a trick scored mid-fade eases opacity back up over ~0.3 s by
   *  running the L200 fraction in reverse, instead of snapping to full. */
  private clearIdleFade() {
    const f0 = this.fadeReturnT > 0
      ? this.fadeReturnFrom * Math.max(0, this.fadeReturnT / 0.3)
      : Math.min(1, Math.max(0, this.idleTimer / 10));
    if (f0 > 0.001 && (this.fadeReturnT > 0 || this.idleTimer > 0 || this.idleDimmed)) {
      this.fadeReturnFrom = f0;
      this.fadeReturnT = 0.3;
      this.refreshTopKind(); // combo is live: drop the dimmed top-kind line now, not after the ease
      return;
    }
    this.rawClearIdleFade();
  }
  private updateFadeReturn(dt: number) {
    if (this.fadeReturnT <= 0) return;
    this.fadeReturnT -= dt;
    if (this.fadeReturnT <= 0) { this.rawClearIdleFade(); return; }
    this.applyFadeFraction(this.fadeReturnFrom * Math.max(0, this.fadeReturnT / 0.3));
  }

  private renderCombo() {
    this.syncRecordQueue();
    const best = Math.max(this.sessionBest, this.persistedBest);
    const trick = (this.sessionBestTrick?.points ?? 0) >= (this.persistedBestTrick?.points ?? 0) ? this.sessionBestTrick : this.persistedBestTrick;
    const boostSecs = this.boosted() ? this.boostSecs() : 0;
    this.lastBoostSecs = this.boosted() ? boostSecs : -1;
    if (this.combo <= 0 && best > 0) {
      // Banking / crash ends the active spell: drop any fade-back in progress
      // so the fresh idle fade (from idleTimer 0) takes over cleanly.
      if (this.fadeReturnT > 0) this.rawClearIdleFade();
      // Idle: keep the all-time best visible (persisted) instead of hiding the HUD.
      this.root.classList.add('on');
      this.root.classList.add('idle');
      this.labelEl.textContent = boostSecs > 0 ? `ALL-TIME BEST · 2X ${boostSecs}s${this.chainSuffix()}` : 'ALL-TIME BEST';
      this.applyBoostPulse(boostSecs);
      this.scoreEl.textContent = String(best);
      this.bestEl.textContent = trick ? `${trick.name} +${trick.points}` : '';
      this.recordSubEl.textContent = this.persistedRecordTrick
        ? this.persistedRecordMargin > 0
          ? `SET BY ${this.persistedRecordTrick} · +${this.persistedRecordMargin} OVER PREV`
          : `SET BY ${this.persistedRecordTrick} · FIRST BEST`
        : '';
      this.recordSubEl.classList.toggle('margin-huge', !!this.persistedRecordTrick && this.persistedRecordMargin >= 250 && this.persistedRecordMargin < 500);
      this.recordSubEl.classList.toggle('margin-monster', !!this.persistedRecordTrick && this.persistedRecordMargin >= 500);
      this.recordDateEl.textContent = this.persistedRecordDate ? `SET ${Stunts.formatRecordDate(this.persistedRecordDate)}` : '';
      this.renderRisk();
      this.refreshTopKind();
      return;
    }
    this.root.classList.toggle('on', this.combo > 0);
    this.root.classList.toggle('idle', false);
    this.clearIdleFade();
    this.root.classList.remove('idle-hidden');
    this.bestHidden = false;
    this.syncHiddenChip();
    this.idleTimer = 0;
    this.renderRisk();
    this.scoreEl.textContent = String(this.combo);
    this.recordSubEl.textContent = '';
    this.recordSubEl.classList.remove('margin-huge', 'margin-monster');
    this.recordDateEl.textContent = '';
    this.bestEl.textContent = best > 0 ? `BEST ${best}${trick ? ` · ${trick.name} +${trick.points}` : ''}` : '';
    const mult = this.multiplier();
    const secured = this.bankedFloor > 0 ? ` · SECURED ${this.bankedFloor}` : '';
    const risk = ` · RISK ${Math.round(this.risk)}%${this.isHighRisk() ? ' HIGH · 2X' : ''}`;
    this.labelEl.textContent = boostSecs > 0 ? `COMBO x${mult.toFixed(1)} · 2X ${boostSecs}s${this.chainSuffix()}${risk}${secured}` : this.chain > 1 ? `COMBO x${mult.toFixed(1)}${risk}${secured}` : `STUNT COMBO${risk}${secured}`;
    this.applyBoostPulse(boostSecs);
  }

  private bank() {
    if (this.combo <= 0) return;
    const tail = this.tail();
    if (tail <= 0) {
      // Only the secured floor remains: it was already paid at the manual
      // bank, so dissolve it without a second payout and start clean.
      this.combo = 0; this.bankedFloor = 0; this.bankedCash = 0; this.chain = 0; this.bankTimer = -1; this.risk = 0;
      this.currentTricks = [];
      this.renderCombo();
      this.tricksEl.innerHTML = '';
      return;
    }
    if (this.sessionBest > this.persistedBest || (this.sessionBestTrick && (this.sessionBestTrick.points > (this.persistedBestTrick?.points ?? 0)))) {
      const oldPersisted = this.persistedBest;
      this.persistedBest = Math.max(this.persistedBest, this.sessionBest);
      if (this.persistedBest > oldPersisted) {
        this.persistedRecordTrick = this.sessionBestTrick?.name ?? this.persistedBestTrick?.name ?? null;
        this.persistedRecordMargin = oldPersisted > 0 ? this.persistedBest - oldPersisted : 0;
        this.persistedRecordDate = Stunts.todayKey();
      }
      if (this.sessionBestTrick && this.sessionBestTrick.points > (this.persistedBestTrick?.points ?? 0)) this.persistedBestTrick = this.sessionBestTrick;
      this.saveBest();
    }
    // Base multiplier on the tail only (no risk bonus): the floor was already paid at the manual bank.
    const payout = Math.round(tail * this.multiplier());
    this.recordBanked(tail, payout, this.tailTricks());
    this.game.bus.emit('cash', { amount: payout, reason: 'stunt combo' });
    this.game.hud?.toast(`STUNT COMBO BANKED`, `+${payout} dollars${this.bankedCash > 0 ? ` · +${this.bankedCash} banked early` : ''}`, 2.2);
    this.combo = 0; this.bankedFloor = 0; this.bankedCash = 0; this.chain = 0; this.bankTimer = -1; this.risk = 0; this.clearRecordToasts(); this.currentTricks = [];
    this.clearBankHint();
    this.renderCombo();
    this.tricksEl.innerHTML = '';
  }

  update(dt: number) {
    this.updateSlowMo(dt);
    this.updateSecondBurst(dt);
    this.updateFadeReturn(dt);
    this.drainRecordQueue();
    if (this.pendingMilestone && this.game.time >= this.recordToastUntil && this.recordQueue.length === 0) {
      const m = this.pendingMilestone;
      this.pendingMilestone = null;
      this.recordToastUntil = this.game.time + 2.2;
      this.game.hud?.toast(`${m.kind} ×${m.count}!`, 'best-by-trick milestone', 2.2);
    }
    const best = Math.max(this.sessionBest, this.persistedBest);
    if (this.combo <= 0 && best > 0) {
      if ((this.idleDimmed || this.bestHidden) && this.game.input.pressed('KeyB')) {
        const hidden = this.toggleBestHide();
        this.game.hud?.toast(hidden ? 'BEST HIDDEN' : 'BEST SHOWN', hidden ? 'B to show · until next trick' : '', 1.6);
      }
      // L662: a record set from the dimmed idle best re-brightens it at full
      // (fraction 0) for 1 s, then re-dims by restoring the idle timer to
      // the dimmed end-state instead of resuming from wherever it was.
      let flashing = false;
      if (this.idleFlashPending && !this.bestHidden) {
        this.idleFlashT -= dt;
        if (this.idleFlashT > 0) flashing = true;
        else { this.idleFlashPending = false; this.idleTimer = Math.max(this.idleTimer, 10); }
      }
      if (flashing) {
        this.applyFadeFraction(0);
      } else {
        // L455: while a 2X boost is live, hold the fade at its current
        // fraction instead of dimming, so the ALL-TIME BEST · 2X line stays
        // readable; the fade resumes when the boost lapses.
        if (!this.boosted()) this.idleTimer += dt;
        if (!this.bestHidden) this.applyIdleFade();
      }
      this.refreshTopKind();
      if (this.idleDimmed && this.hideBestPref && !this.bestHidden && this.game.time >= this.recordUnhideUntil) {
        this.bestHidden = true;
        this.root.classList.add('idle-hidden');
        this.syncHiddenChip();
      }
    } else if (this.idleDimmed || this.bestHidden || this.idleTimer > 0) {
      if (this.bestHidden) this.glowForceReapply = true; // L458
      this.bestHidden = false;
      this.syncHiddenChip();
      this.idleTimer = 0;
      this.clearIdleFade();
      this.root.classList.remove('idle-hidden');
    }
    const g = this.game, pv = g.player.vehicle;
    if (this.boosted()) {
      if (this.boostSecs() !== this.lastBoostSecs) this.renderCombo();
    } else if (this.boostShown) {
      this.boostShown = false;
      const endedChain = this.boostChain;
      this.boostChain = 0;
      if (this.combo > 0) this.bankHintUntil = this.game.time + 2;
      if (this.combo > 0 && pv && !pv.destroyed) (this.game as any).floaters?.spawn(endedChain >= 3 ? `CHAIN x${endedChain} ENDED` : '2X EXPIRED', pv.position, endedChain >= 3 ? '#ffd700' : '#9a9a9a', endedChain >= 3 ? 1.15 : 0.85);
      this.renderCombo();
    }
    this.updateBankHint();
    // Near-miss cooldowns are pruned in trackNearMisses, to vehicles still in range.
    if (this.topCooldown > 0) this.topCooldown -= dt;
    // Risk cools while the combo lives: chaining fast builds it, pausing lets it fall.
    if (this.combo > 0 && this.risk > 0) { this.risk = Math.max(0, this.risk - dt * 3); this.renderRisk(); }
    if (this.bankTimer > 0) {
      this.bankTimer -= dt;
      this.barEl.style.width = `${Math.max(0, this.bankTimer / 2.5) * 100}%`;
      if (this.bankTimer <= 0) this.bank();
    }
    // Manual bank: hold to cash the unbanked tail at the current risk factor
    // (base / 1.5X / 2X double) and reset the chain, instead of waiting for
    // the timer. Offered at the player so it works in or out of a car;
    // auto-banking pays the base multiplier only.
    if (this.tail() > 0) {
      const p = g.player.position;
      const factor = this.riskFactor();
      const manualPayout = Math.round(this.tail() * this.multiplier() * factor);
      (g as any).interact?.offer({
        id: 'stunt-bank', x: p.x, y: 1, z: p.z, r: 12, priority: 4, hold: 0.8, vehicleOk: true,
        label: factor >= 2 ? `BANK ${this.tail()} PTS HIGH RISK · 2X DOUBLE = ${manualPayout} dollars`
          : factor > 1 ? `BANK ${this.tail()} PTS · RISK ${Math.round(this.risk)}% 1.5X = ${manualPayout} dollars`
          : `BANK ${this.tail()} PTS EARLY · BASE = ${manualPayout} dollars`,
        act: () => this.manualBank(),
      });
    }
    if (!pv || pv.destroyed) {
      // Reset in-flight tracking when not driving.
      this.airTime = 0; this.wasAir = false; this.driftTime = 0; this.driftIntegral = 0; this.twoTime = 0;
      this.pitchAcc = 0; this.yawAcc = 0;
      this.pendingNear.length = 0;
      if (this.combo <= 0) this.clearRecordToasts();
      return;
    }
    if (pv !== this.prevVehicle) { this.prevVehicle = pv; this.prevQuat.copy(pv.quaternion); this.pitchAcc = 0; this.yawAcc = 0; }
    const sp = Math.abs(pv.speed), kmh = pv.speedKmh, air = pv.grounded === 0;

    // --- Rotation accumulation (flips / barrel rolls) ---
    this._q.copy(this.prevQuat).invert().multiply(pv.quaternion);
    if (this._q.w > 1) this._q.w = 1;
    const ang = 2 * Math.acos(Math.max(-1, Math.min(1, this._q.w)));
    if (ang > 0 && ang < Math.PI * 1.5) {
      const s = Math.sin(ang / 2);
      if (Math.abs(s) > 1e-6) {
        this._axis.set(this._q.x / s, this._q.y / s, this._q.z / s);
        this.pitchAcc += ang * Math.sign(this._axis.x);
        this.yawAcc += ang * Math.sign(this._axis.y);
      }
    }
    this.prevQuat.copy(pv.quaternion);

    // --- Airtime: score on landing ---
    if (air) {
      if (sp > 4) this.airTime += dt;
    } else if (this.wasAir) {
      if (this.airTime > 0.8) this.add(Math.round(75 + 60 * this.airTime), `BIG AIR ${this.airTime.toFixed(1)}s`, this.airTime);
      this.airTime = 0;
    }
    this.wasAir = air;

    // --- Drifts: score when the slide ends ---
    if (pv.slip > 0.5 && sp > 8) {
      this.driftTime += dt; this.driftIntegral += dt * sp;
    } else if (this.driftTime > 0) {
      if (this.driftTime >= 0.6) this.add(Math.round(this.driftIntegral * 3), `DRIFT ${this.driftTime.toFixed(1)}s`);
      this.driftTime = 0; this.driftIntegral = 0;
    }

    // --- Top-speed bursts: one payout per burst ---
    if (kmh > 180) {
      if (this.topArmed && this.topCooldown <= 0) {
        this.add(Math.round(100 + (kmh - 180) * 2), `TOP SPEED ${Math.round(kmh)} KM/H`);
        this.topArmed = false;
      }
    } else if (kmh < 160) { this.topArmed = true; this.topCooldown = 2; }

    // --- Two-wheel driving ---
    if (pv.grounded === 2 && pv.upright > 0.45 && sp > 8) {
      this.twoTime += dt;
      if (this.twoTime >= 0.5) { this.add(Math.round(40 + this.twoTime * 40), 'TWO WHEELS'); this.twoTime = -999; }
    } else if (this.twoTime > 0) this.twoTime = 0;
    // twoTime === -999 means already scored; release once back on all wheels / slow.
    if (this.twoTime < -1 && (pv.grounded !== 2 || sp <= 8)) this.twoTime = 0;

    // --- Landing: evaluate flips/rolls, then reset accumulators ---
    if (!air && (Math.abs(this.pitchAcc) >= Math.PI * 1.5 || Math.abs(this.yawAcc) >= Math.PI * 1.5)) {
      if (pv.upright > 0.5 && sp > 4) {
        if (Math.abs(this.pitchAcc) >= Math.PI * 1.5) this.add(250, 'FLIP');
        else this.add(200, 'BARREL ROLL');
      }
      this.pitchAcc = 0; this.yawAcc = 0;
    } else if (!air) { this.pitchAcc = 0; this.yawAcc = 0; }

    this.trackNearMisses(pv, sp);
  }

  private trackNearMisses(pv: Vehicle, sp: number) {
    // S1262: near-miss scan only - airtime/drift above are never gated.
    if ((this.game as any).stuntScoreSleep?.nearMissPaused) return;
    const g = this.game;
    // Confirm pending passes: the other car is now clear and no impact cancelled it.
    // Few entries, so this runs every frame; only the vehicle scan below is throttled.
    for (let i = this.pendingNear.length - 1; i >= 0; i--) {
      const p = this.pendingNear[i];
      if (g.time > p.t) { this.pendingNear.splice(i, 1); continue; }
      const d = _nearScratch.subVectors(p.v.position, pv.position).length();
      if (d > 6.5 || p.v.destroyed) { this.pendingNear.splice(i, 1); if (d > 6.5) this.add(120, 'NEAR MISS'); }
    }
    if (sp < 15) return;
    if ((++this.nearScanTick % 3) !== 0) return;
    for (const v of g.vehicles) {
      if (v === pv || v.destroyed) continue;
      // Early-out on squared distance: far and parked cars cost only two subtractions.
      const d2 = _nearScratch.subVectors(v.position, pv.position).lengthSq();
      if (d2 > NEAR_RANGE_SQ || !v.driver || Math.abs(v.speed) < 4) continue;
      if (this.nearCooldown.has(v)) continue;
      let pending = false;
      for (let i = 0; i < this.pendingNear.length; i++) if (this.pendingNear[i].v === v) { pending = true; break; }
      if (pending) continue;
      // Gap of ~2.2 m between the two bodies' centres minus their forward extents.
      const hzSum = pv.spec.hz + v.spec.hz + 2.2;
      if (d2 < hzSum * hzSum && d2 > 1) {
        this.pendingNear.push({ v, t: g.time + 1.2 });
        this.nearCooldown.set(v, g.time + 2.5);
      }
    }
    // Prune cooldowns to vehicles still seen (in range, alive, unexpired) this scan.
    for (const [v, t] of this.nearCooldown) {
      if (g.time > t || v.destroyed) { this.nearCooldown.delete(v); continue; }
      if (_nearScratch.subVectors(v.position, pv.position).lengthSq() > NEAR_RANGE_SQ) this.nearCooldown.delete(v);
    }
  }
}
