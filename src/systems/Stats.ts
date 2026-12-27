import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { SLOT_ACCENTS } from './Save';
import { IS_TOUCH } from '../core/Tier';
import { keyHint, keyHintCap } from '../ui/KeyHint';

/** Session records: distance, speed, air/drift, thefts, wrecks, peds hit, wanted and cash earned.
 *  Panel shown while holding P on desktop, via the RECORDS phone app on touch. Exposed as `(game as any).stats`.
 *  Additive totals accumulate into an all-time record in localStorage (best values keep the max);
 *  the panel shows SESSION and ALL-TIME columns. Save.ts owns play position, not these records. */

const KEY = 'havocbay-stats-alltime';
const RESET_KEY = 'havocbay-stats-reset';
const FIRST_SINCE_RESET_KEY = 'havocbay-stats-first-since-reset';
/** L488: the reset note survives at most this long after the reset. */
const RESET_HOLD_MS = 60_000;
const LAST_BEST_KEY = 'havocbay-stats-lastbest';
const LAST_BEST_HISTORY_KEY = 'havocbay-stats-lastbest-history';
const LAST_BEST_HISTORY_MAX = 5;
type LastBestEntry = { big: string; small: string; at?: number };
const LAST_DEATH_KEY = 'havocbay-stats-lastdeath';
const TRAP_KEY = 'havocbay-speedtraps';
const TRAP_COUNT = 10;
const RACE_KEY = 'havocbay-race-bests';
const RACE_STREAK_KEY = 'havocbay-race-near-streaks';
const RACE_SORT_KEY = 'havocbay-race-sort';
const RAMPAGE_KEY = 'havocbay-rampage-v1';
const DAILY_STREAK_KEY = 'havocbay-daily-streak';
const WEEKLY_KEY = 'havocbay-weekly-v1';
const RAMPAGE_TARGETS = [10, 12, 15]; // mirrors Rampage.TARGETS; beyond, +3 per completion
const RAMPAGE_MAX_BONUS = 60; // mirrors Rampage.MAX_BONUS
const STUNT_BEST_KEY = 'havocbay_stunts_best';
const ACH_KEY = 'havocbay-achievements-v1';
const PHOTO_SHOTS_KEY = 'havocbay-photo-shots';
const PROP_KEY = 'havocbay-properties-v1';
const SHOP_LOYALTY_KEY = 'havocbay-shop-loyalty';
const SPREE_BEST_KEY = 'havocbay-wrecking-spree-best';
const HINTS_KEY = 'havocbay-hints-seen';
/** Built-in tip ids, in Hints.HINTS definition order (mirrored; custom/`-again` ids do not count). */
const HINT_IDS = ['nearCar', 'driving', 'wanted', 'weapon', 'night', 'airborne', 'pickup', 'taxi', 'raceGate', 'shop', 'vigilante', 'paramedic', 'firefighter', 'deliveryJob', 'freightJob', 'garbageJob'];
const SHOP_BASE_PRICE = 300; // mirrors Shops.COST
/** L549: loyalty price tiers, mirroring Shops.price(). */
const shopPriceFor = (visits: number) => (visits >= 8 ? 100 : visits >= 5 ? 150 : visits >= 3 ? 200 : SHOP_BASE_PRICE);
const GANG_KEY = 'havocbay-gangs-v1';
const GANG_GOAL = 10; // kills to flip a district (mirrors GangTerritories.GOAL)
const GANG_INCOME = 60; // per owned district per in-game day (mirrors GangTerritories.INCOME_PER)
/** District + rival crew per turf key, in GangTerritories.TURFS order. */
const GANG_INFO: Record<string, { name: string; crew: string; color: string }> = {
  downtown: { name: 'Crown Heights', crew: 'Red Kings', color: '#ff3344' },
  midtown: { name: 'Midline', crew: 'Blue Scorpions', color: '#3377ff' },
  neon: { name: 'Neon Strip', crew: 'Violet Vipers', color: '#c44aff' },
  docks: { name: 'Rust Docks', crew: 'Rust Hammers', color: '#ff8a3d' },
  suburbs: { name: 'Palm Flats', crew: 'Palm Runners', color: '#2ee6a0' },
  beach: { name: 'Sunset Shore', crew: 'Coral Kings', color: '#ff5aa8' },
};
/** Safehouse income/name/price per id — mirrors the defs in Properties.ts (persisted data stores ids only). */
const PROP_INFO: Record<string, { name: string; income: number; price: number }> = {
  crown: { name: 'Crown Heights', income: 50, price: 2500 },
  neon: { name: 'Neon Strip', income: 40, price: 2000 },
  midtown: { name: 'Midline', income: 30, price: 1500 },
  docks: { name: 'Rust Docks', income: 24, price: 1200 },
  suburbs: { name: 'Palm Flats', income: 20, price: 1000 },
  beach: { name: 'Sunset Shore', income: 36, price: 1800 },
};
/** Route names in gate order (mirrors StreetRace.ROUTES); extra stored keys still render. */
const RACE_ROUTES = ['HARBOUR LOOP', 'DOWNTOWN DASH', 'COASTAL CIRCUIT'];

interface StatsData {
  playtime: number; driven: number; walked: number; topSpeedKmh: number; longestAir: number;
  longestDrift: number; stolen: number; destroyed: number; pedsHit: number; maxWanted: number; cashEarned: number;
  taxiEarnings: number; taxiFares: number; vipFares: number; bestFare: number; bestFareVip: boolean;
}

const zeroStats = (): StatsData => ({
  playtime: 0, driven: 0, walked: 0, topSpeedKmh: 0, longestAir: 0, longestDrift: 0,
  stolen: 0, destroyed: 0, pedsHit: 0, maxWanted: 0, cashEarned: 0,
  taxiEarnings: 0, taxiFares: 0, vipFares: 0, bestFare: 0, bestFareVip: false,
});

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
/** L493: relative age for a persisted last-best entry (future stamps clamp to 0). */
const fmtAgo = (at: number): string => {
  const secs = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
};

/** L492: record kind from the toast title, so persisted history entries colour without a schema change. */
const lastBestKind = (big: string): 'speed' | 'air' | 'drift' | null => {
  const t = big.toUpperCase();
  if (t.includes('TOP SPEED')) return 'speed';
  if (t.includes('AIR')) return 'air';
  if (t.includes('DRIFT')) return 'drift';
  return null;
};

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const fmtTime = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
};

export class Stats implements System {
  playtime = 0;
  driven = 0;
  walked = 0;
  topSpeedKmh = 0;
  longestAir = 0;
  longestDrift = 0;
  stolen = 0;
  destroyed = 0;
  pedsHit = 0;
  maxWanted = 0;
  cashEarned = 0;
  taxiEarnings = 0;
  taxiFares = 0;
  vipFares = 0;
  bestFare = 0;
  bestFareVip = false;

  private root: HTMLDivElement;
  private slotEl: HTMLDivElement;
  private comboEl: HTMLDivElement;
  private lastBestEl: HTMLDivElement;
  private trapsEl: HTMLDivElement;
  private racesEl: HTMLDivElement;
  /** L638: KeyP race rows slowest-first when true (default fastest-first); persisted. */
  private raceSortDesc = false;
  private propsEl: HTMLDivElement;
  private shopsEl: HTMLDivElement;
  private turfEl: HTMLDivElement;
  /** L698: last live-defence breach count seen per key, to flash the row when it rises. */
  private defenceBreachKey = '';
  private defenceBreachCount = -1;
  /** L698: performance.now() deadline of the 0.5 s gold-red breach flash. */
  private breachFlashUntil = 0;
  private rampageEl: HTMLDivElement;
  private dailyEl: HTMLDivElement;
  private weeklyEl: HTMLDivElement;
  private hintsEl: HTMLDivElement;
  /** Last personal-best toast that actually fired (kind + old → new), persisted so a missed toast survives a reload. */
  private lastBest: LastBestEntry | null = null;
  /** Most recent personal-best toasts, newest first (max 5), persisted alongside `lastBest`. */
  private lastBestHistory: LastBestEntry[] = [];
  private achEl: HTMLDivElement;
  private photoShotsEl: HTMLDivElement;
  private vipChainEl: HTMLDivElement;
  private deathsEl: HTMLDivElement;
  private savesEl: HTMLDivElement;
  private sinceLoadEl: HTMLDivElement;
  private lastDeathEl: HTMLDivElement;
  private spreeEl: HTMLDivElement;
  private lastDeath: { cause: string; at: number; district?: string } | null = null;
  private sessValues: HTMLElement[] = [];
  private allValues: HTMLElement[] = [];
  private formats: ((d: StatsData) => string)[] = [];
  private open = false;
  private phoneOpen = false;
  private renderTimer = 0;
  private prevPos = new THREE.Vector3();
  private hasPrev = false;
  /** Persisted all-time record, excluding the not-yet-saved part of this session. */
  private allTime: StatsData = zeroStats();
  /** Session values already folded into `allTime`; display adds the unsaved delta on top. */
  private savedSession: StatsData = zeroStats();
  /** Session bests at the last all-time reset; pre-reset peaks no longer count as all-time bests. */
  private bestBaseline: StatsData = zeroStats();
  /** Epoch ms of the last all-time reset; shown in the slot line until viewed / 60 s. */
  private resetAt = 0;
  /** KeyP panel was opened once since `resetAt` (L488); cleared on close. */
  private resetSeen = false;
  /** L495: next personal-best toast after a reset carries `FIRST SINCE RESET`, once. */
  private firstSinceReset = false;
  /** L524: session peak fare already toasted as a best-fare record; suppress repeats for it. */
  private bestFareToastedPeak = 0;
  private saveTimer = 0;
  private prevVehicle: Vehicle | null = null;
  private airTime = 0;
  private wasAir = false;
  private driftTime = 0;
  private playerDriven = new WeakSet<Vehicle>();

  constructor(private game: Game) {
    (game as any).stats = this;
    this.loadAllTime();
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.persist(); });
    this.root = document.createElement('div');
    this.root.id = 'stats';
    const rows: [string, (d: StatsData) => string][] = [
      ['PLAYTIME', (d) => fmtTime(d.playtime)],
      ['DRIVEN', (d) => fmtDist(d.driven)],
      ['WALKED', (d) => fmtDist(d.walked)],
      ['TOP SPEED', (d) => `${Math.round(d.topSpeedKmh)} KM/H`],
      ['LONGEST AIR', (d) => `${d.longestAir.toFixed(1)} S`],
      ['LONGEST DRIFT', (d) => `${d.longestDrift.toFixed(1)} S`],
      ['CARS STOLEN', (d) => String(Math.round(d.stolen))],
      ['CARS WRECKED', (d) => String(Math.round(d.destroyed))],
      ['PEDESTRIANS HIT', (d) => String(Math.round(d.pedsHit))],
      ['MAX WANTED', (d) => `${Math.round(d.maxWanted)} ${'★'.repeat(Math.min(5, Math.round(d.maxWanted)))}`],
      ['CASH EARNED', (d) => `$${Math.round(d.cashEarned).toLocaleString()}`],
      ['TAXI EARNINGS', (d) => `$${Math.round(d.taxiEarnings).toLocaleString()}`],
      ['TAXI FARES', (d) => String(Math.round(d.taxiFares))],
      ['VIP FARES', (d) => String(Math.round(d.vipFares))],
      ['BEST FARE', (d) => `$${Math.round(d.bestFare).toLocaleString()}`],
    ];
    this.formats = rows.map((r) => r[1]);
    this.root.innerHTML = `<div id="stats-title">HAVOC BAY — RECORDS</div>` +
      `<div id="stats-slot"></div>` +
      `<div class="stat-head"><span></span><span>SESSION</span><span>ALL-TIME</span></div>` +
      `<div id="stats-record-legend">★ = SESSION IS ALL-TIME BEST</div>` +
      rows.map(([label]) => `<div class="stat-row"><span>${label}</span><b class="sess"></b><b class="all"></b></div>`).join('') +
      `<div class="stat-row"><span>VIP CHAIN</span><b id="stats-vipchain"></b><b class="extra-all">—</b></div>` +
      `<div class="stat-row"><span>ACHIEVEMENTS</span><b id="stats-achievements"></b><b class="extra-all">—</b></div>` +
      `<div class="stat-row"><span>PHOTO SHOTS</span><b id="stats-photo-shots"></b><b class="extra-all">—</b></div>` +
      `<div class="stat-row"><span>DEATHS</span><b id="stats-deaths"></b><b class="extra-all">—</b></div>` +
      `<div class="stat-row"><span>SAVES</span><b id="stats-saves"></b><b class="extra-all">—</b></div>` +
      `<div id="stats-sinceload"></div>` +
      `<div id="stats-lastdeath"></div>` +
      `<div id="stats-spree"></div>` +
      `<div id="stats-combo"></div>` +
      `<div id="stats-lastbest"></div>` +
      `<div id="stats-traps"></div>` +
      `<div id="stats-races"></div>` +
      `<div id="stats-props"></div>` +
      `<div id="stats-shops"></div>` +
      `<div id="stats-turf"></div>` +
      `<div id="stats-rampage"></div>` +
      `<div id="stats-daily"></div>` +
      `<div id="stats-weekly"></div>` +
      `<div id="stats-hints"></div>` +
      `<div id="stats-hint">${IS_TOUCH ? 'OPEN THE RECORDS PHONE APP TO VIEW' : keyHintCap('P', true).toUpperCase() + ' TO VIEW'}</div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    this.slotEl = this.root.querySelector('#stats-slot') as HTMLDivElement;
    this.comboEl = this.root.querySelector('#stats-combo') as HTMLDivElement;
    this.lastBestEl = this.root.querySelector('#stats-lastbest') as HTMLDivElement;
    this.trapsEl = this.root.querySelector('#stats-traps') as HTMLDivElement;
    this.racesEl = this.root.querySelector('#stats-races') as HTMLDivElement;
    try { this.raceSortDesc = localStorage.getItem(RACE_SORT_KEY) === 'desc'; } catch { /* storage unavailable: fastest-first */ }
    this.racesEl.addEventListener('click', () => {
      this.raceSortDesc = !this.raceSortDesc;
      try { localStorage.setItem(RACE_SORT_KEY, this.raceSortDesc ? 'desc' : 'asc'); } catch { /* storage unavailable */ }
      this.renderRaces();
    });
    this.propsEl = this.root.querySelector('#stats-props') as HTMLDivElement;
    this.shopsEl = this.root.querySelector('#stats-shops') as HTMLDivElement;
    this.turfEl = this.root.querySelector('#stats-turf') as HTMLDivElement;
    this.rampageEl = this.root.querySelector('#stats-rampage') as HTMLDivElement;
    this.dailyEl = this.root.querySelector('#stats-daily') as HTMLDivElement;
    this.weeklyEl = this.root.querySelector('#stats-weekly') as HTMLDivElement;
    this.hintsEl = this.root.querySelector('#stats-hints') as HTMLDivElement;
    this.loadLastBest();
    this.achEl = this.root.querySelector('#stats-achievements') as HTMLDivElement;
    this.photoShotsEl = this.root.querySelector('#stats-photo-shots') as HTMLDivElement;
    this.vipChainEl = this.root.querySelector('#stats-vipchain') as HTMLDivElement;
    this.deathsEl = this.root.querySelector('#stats-deaths') as HTMLDivElement;
    this.savesEl = this.root.querySelector('#stats-saves') as HTMLDivElement;
    this.sinceLoadEl = this.root.querySelector('#stats-sinceload') as HTMLDivElement;
    this.lastDeathEl = this.root.querySelector('#stats-lastdeath') as HTMLDivElement;
    this.spreeEl = this.root.querySelector('#stats-spree') as HTMLDivElement;
    this.loadLastDeath();
    this.root.querySelectorAll('.stat-row b.sess').forEach((el) => this.sessValues.push(el as HTMLElement));
    this.root.querySelectorAll('.stat-row b.all').forEach((el) => this.allValues.push(el as HTMLElement));
    const style = document.createElement('style');
    style.textContent = `
      #stats { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); width:420px; display:none;
        background:rgba(6,10,16,.86); border:1px solid rgba(120,200,255,.35); border-radius:12px; padding:16px 18px; text-shadow:none; pointer-events:none; }
      #stats.on { display:block; }
      #stats-title { font-family:'Bebas Neue'; font-size:26px; letter-spacing:4px; color:#ffe27a; margin-bottom:2px; }
      #stats-slot { font-size:12px; letter-spacing:3px; color:#ffd25a; opacity:.85; margin-bottom:8px; }
      #stats-slot .autosave-count { opacity:.55; font-variant-numeric:tabular-nums; }
      .stat-head, .stat-row { display:flex; justify-content:space-between; gap:16px; font-size:16px; font-weight:700; letter-spacing:1px; line-height:1.9; }
      .stat-head { font-size:12px; letter-spacing:2px; opacity:.55; }
      .stat-head span:last-child, .stat-head span:nth-child(2) { width:96px; text-align:right; }
      #stats-record-legend { font-size:11px; letter-spacing:2px; color:#ffd700; opacity:.7; text-align:right; padding-right:96px; margin:-4px 0 2px; }
      .stat-row span { opacity:.75; }
      .stat-row b { color:#fff; font-variant-numeric:tabular-nums; text-align:right; width:96px; }
      .stat-row b.all { color:#ffe27a; }
      .stat-row b.sess-record { color:#ffd700; text-shadow:0 0 8px rgba(255,215,0,.65); }
      .stat-row b.sess-record::after { content:' ★'; }
      .stat-row b.bestfare-vip { color:#ffd700; text-shadow:0 0 8px rgba(255,215,0,.65); }
      .stat-row b.extra-all { opacity:.35; }
      #stats-vipchain { font-size:13px; letter-spacing:1px; }
      #stats-sinceload { font-size:12px; letter-spacing:2px; opacity:.6; text-align:right; margin-top:-4px; }
      #stats-lastdeath { font-size:12px; letter-spacing:2px; opacity:.85; text-align:right; margin-top:2px; color:#ff9a9a; }
      #stats-lastdeath:empty { display:none; }
      #stats-spree { font-size:12px; letter-spacing:2px; opacity:.85; text-align:right; margin-top:2px; }
      #stats-spree:empty { display:none; }
      #stats-spree b { color:#ff6a3d; }
      #stats-hint { margin-top:8px; font-size:12px; letter-spacing:3px; opacity:.55; text-align:center; }
      #stats-combo { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; line-height:1.6; letter-spacing:1px; white-space:pre-line; }
      #stats-combo b { color:#ffe27a; }
      #stats-combo span { opacity:.75; }
      #stats-combo .combo-best { color:#ffd700; opacity:1; font-weight:700; text-shadow:0 0 8px rgba(255,215,0,.55); }
      #stats-combo .combo-best-margin { color:#ffd700; opacity:.7; font-size:12px; letter-spacing:2px; }
      #stats-combo .combo-record { opacity:.85; }
      #stats-combo .combo-record.margin-huge { color:#ffd45a; text-shadow:0 0 8px rgba(255,212,90,.75); }
      #stats-combo .combo-record.margin-monster { color:#fff; text-shadow:0 0 10px rgba(255,255,255,.95), 0 0 5px rgba(255,230,150,.8); }
      #stats-lastbest { margin-top:6px; font-size:14px; letter-spacing:1px; line-height:1.5; }
      #stats-lastbest b { color:#ffe27a; }
      #stats-lastbest .lastbest-hist { font-size:12px; opacity:.65; letter-spacing:1px; line-height:1.5; }
      #stats-lastbest .lastbest-hist b { color:#ffe27a; opacity:1; }
      #stats-lastbest .lastbest-chase { font-size:12px; letter-spacing:1px; color:#ffd45a; opacity:.8; margin-top:2px; }
      #stats-lastbest .lastbest-hist.kind-speed { color:#ff9a3d; }
      #stats-lastbest .lastbest-hist.kind-air { color:#2ee6ff; }
      #stats-lastbest .lastbest-hist.kind-drift { color:#2ee6a0; }
      #stats-traps { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-traps b { color:#ff9a1f; }
      #stats-traps .trap-grid { display:grid; grid-template-columns:repeat(2, 1fr); gap:0 16px; font-variant-numeric:tabular-nums; }
      #stats-traps .trap-grid span { opacity:.8; }
      #stats-traps .trap-grid b { text-align:right; }
      #stats-traps .trap-fast { color:#ffe27a; }
      #stats-traps .trap-count { color:#ff9a1f; font-variant-numeric:tabular-nums; }
      #stats-races { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; pointer-events:auto; cursor:pointer; }
      #stats-races b { color:#2ee6ff; }
      #stats-races .race-row { display:flex; justify-content:space-between; gap:16px; }
      #stats-races .race-row span { opacity:.8; }
      #stats-races .race-row b { text-align:right; font-variant-numeric:tabular-nums; }
      #stats-races .race-gap { display:block; padding-left:10px; font-size:12px; opacity:.55; font-variant-numeric:tabular-nums; }
      #stats-races .race-gap-close { color:#ffe27a; opacity:1; font-weight:700; }
      #stats-races .race-summary { color:#ffe27a; font-variant-numeric:tabular-nums; }
      #stats-races .race-summary-dim { color:#7f96a8; opacity:.75; }
      #stats-races .race-summary-all { color:#ffd700; font-weight:700; text-shadow:0 0 8px rgba(255,215,0,.55); }
      #stats-races .race-streak { color:#ffd700; font-weight:700; font-variant-numeric:tabular-nums; text-shadow:0 0 8px rgba(255,215,0,.55); }
      #stats-races .race-near-summary { color:#7f96a8; opacity:.75; font-variant-numeric:tabular-nums; }
      #stats-races .race-near-summary.has { color:#ffe27a; opacity:1; font-weight:700; }
      #stats-props { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-props b { color:#2ee6a0; }
      #stats-shops { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-shops b { color:#2ee6d9; }
      #stats-props .prop-home { color:#ffe27a; font-weight:700; }
      #stats-turf { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-turf b { color:#ffd45a; }
      #stats-turf .gang-row { display:flex; justify-content:space-between; gap:16px; }
      #stats-turf .gang-row span { opacity:.8; }
      #stats-turf .gang-row b { text-align:right; font-variant-numeric:tabular-nums; }
      #stats-turf .gang-next { display:block; color:#ffe27a; font-variant-numeric:tabular-nums; }
      #stats-turf .gang-streak { display:block; color:#ffd45a; font-variant-numeric:tabular-nums; }
      #stats-turf .gang-sweep { display:block; color:#ffd45a; font-weight:700; font-variant-numeric:tabular-nums; }
      #stats-turf .gang-row-under-attack { background:rgba(255,34,34,.18); border:1px solid rgba(255,60,80,.7); border-radius:6px; padding:2px 6px; }
      #stats-turf .gang-row-under-attack span { opacity:1; color:#ffb3ab; }
      #stats-turf .gang-row-under-attack b { color:#ff6b5e; }
  #stats-turf .gang-row-breach-flash { background:rgba(255,140,30,.45); border:1px solid #ffd45a; box-shadow:0 0 18px rgba(255,140,30,.9); }
  #stats-turf .gang-row-breach-flash span { color:#fff3c4; }
  #stats-turf .gang-row-breach-flash b { color:#ffd45a; text-shadow:0 0 8px rgba(255,60,0,.8); }
      #stats-turf .gang-row-next { background:rgba(255,226,122,.16); border:1px solid rgba(255,226,122,.75); border-radius:6px; padding:2px 6px; }
      #stats-turf .gang-row-next span { opacity:1; }
      #stats-turf .gang-row-next b { color:#ffe27a; }
      #stats-rampage { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-rampage b { color:#ff5a4a; }
      #stats-daily { margin-top:10px; padding-top:8px; border-top:1px solid rgba(120,200,255,.25); font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-daily b { color:#ffd45a; }
      #stats-daily .daily-week { color:#ffd700; text-shadow:0 0 8px rgba(255,215,0,.55); }
      #stats-weekly { margin-top:6px; font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-weekly b { color:#ffd700; }
      #stats-hints { margin-top:6px; font-size:14px; letter-spacing:1px; line-height:1.6; }
      #stats-hints b { color:#ffd25a; }
      #stats-hints .hints-done { color:#ffd700; text-shadow:0 0 8px rgba(255,215,0,.65); }`;
    document.head.appendChild(style);

    game.bus.on('cash', (e) => { if (e.amount > 0) this.cashEarned += e.amount; });
    game.bus.on('playerDied', (e) => {
      if (!e || typeof e.cause !== 'string' || !e.cause) return;
      let district: string | undefined;
      try {
        const p = game.player;
        if (p && Number.isFinite(p.position.x) && Number.isFinite(p.position.z)) {
          const name = game.city.districtAt(p.position.x, p.position.z)?.name;
          if (typeof name === 'string' && name) district = name;
        }
      } catch { /* district unknown */ }
      this.lastDeath = district ? { cause: e.cause, at: Date.now(), district } : { cause: e.cause, at: Date.now() };
      try { localStorage.setItem(LAST_DEATH_KEY, JSON.stringify(this.lastDeath)); } catch { /* storage unavailable */ }
      if (this.open) this.renderLastDeath();
    });
    game.bus.on('wantedChanged', (e) => { if (e.level > this.maxWanted) this.maxWanted = e.level; });
    game.bus.on('playerEnterVehicle', (e) => {
      // First entry into a car counts as stolen; re-entering the same car does not.
      if (!this.playerDriven.has(e.vehicle)) { this.playerDriven.add(e.vehicle); this.stolen++; }
    });
    game.bus.on('vehicleDestroyed', (e) => {
      // Only wrecks of cars the player has driven — not distant traffic accidents.
      if (this.playerDriven.has(e.vehicle)) this.destroyed++;
    });
    game.bus.on('pedHit', (e) => {
      if (!e.byVehicle) { this.pedsHit++; return; } // shot by the player
      const pv = game.player.vehicle;
      if (pv && e.position.distanceTo(pv.position) < 8) this.pedsHit++; // the player's own car
    });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'records', name: 'RECORDS', glyph: 'R', bg: '#1d4e6e',
        rows: () => [
          { t: 'HAVOC BAY RECORDS', s: this.phoneOpen ? 'Showing now - tap to close' : 'Session and all-time records', c: '#ffe27a', act: () => { this.phoneOpen = !this.phoneOpen; } },
        ],
      });
    } catch { /* phone optional */ }
  }

  /** Called by TaxiJob.complete() with the paid fare; counted separately from generic cash.
   *  L524: reports whether the fare beats the previous effective all-time best
   *  (persisted record, pre-reset baseline or prior session best, whichever is
   *  highest) by 25%+, throttled to once per session peak, so TaxiJob can toast
   *  `BEST FARE +$N` at the dropoff instead of only showing it in KeyP. */
  recordTaxiFare(amount: number, vip: boolean): { isRecord: boolean; prev: number } {
    if (!Number.isFinite(amount) || amount <= 0) return { isRecord: false, prev: 0 };
    const prevAllTime = Math.max(this.allTime.bestFare, this.bestBaseline.bestFare, this.bestFare);
    this.taxiEarnings += amount;
    this.taxiFares++;
    if (vip) this.vipFares++;
    if (amount > this.bestFare) { this.bestFare = amount; this.bestFareVip = vip; }
    const isRecord = prevAllTime > 0 && amount >= prevAllTime * 1.25 && amount > this.bestFareToastedPeak;
    if (isRecord) this.bestFareToastedPeak = amount;
    return { isRecord, prev: prevAllTime };
  }

  private sessionData(): StatsData {
    return {
      playtime: this.playtime, driven: this.driven, walked: this.walked, topSpeedKmh: this.topSpeedKmh,
      longestAir: this.longestAir, longestDrift: this.longestDrift, stolen: this.stolen, destroyed: this.destroyed,
      pedsHit: this.pedsHit, maxWanted: this.maxWanted, cashEarned: this.cashEarned,
      taxiEarnings: this.taxiEarnings, taxiFares: this.taxiFares, vipFares: this.vipFares, bestFare: this.bestFare, bestFareVip: this.bestFareVip,
    };
  }

  /** Persisted record plus the unsaved delta of this session (additive sums, bests take max). */
  allTimeSnapshot(): StatsData {
    const s = this.sessionData();
    return {
      playtime: this.allTime.playtime + Math.max(0, s.playtime - this.savedSession.playtime),
      driven: this.allTime.driven + Math.max(0, s.driven - this.savedSession.driven),
      walked: this.allTime.walked + Math.max(0, s.walked - this.savedSession.walked),
      topSpeedKmh: Math.max(this.allTime.topSpeedKmh, s.topSpeedKmh > this.bestBaseline.topSpeedKmh ? s.topSpeedKmh : 0),
      longestAir: Math.max(this.allTime.longestAir, s.longestAir > this.bestBaseline.longestAir ? s.longestAir : 0),
      longestDrift: Math.max(this.allTime.longestDrift, s.longestDrift > this.bestBaseline.longestDrift ? s.longestDrift : 0),
      stolen: this.allTime.stolen + Math.max(0, s.stolen - this.savedSession.stolen),
      destroyed: this.allTime.destroyed + Math.max(0, s.destroyed - this.savedSession.destroyed),
      pedsHit: this.allTime.pedsHit + Math.max(0, s.pedsHit - this.savedSession.pedsHit),
      maxWanted: Math.max(this.allTime.maxWanted, s.maxWanted > this.bestBaseline.maxWanted ? s.maxWanted : 0),
      cashEarned: this.allTime.cashEarned + Math.max(0, s.cashEarned - this.savedSession.cashEarned),
      taxiEarnings: this.allTime.taxiEarnings + Math.max(0, s.taxiEarnings - this.savedSession.taxiEarnings),
      taxiFares: this.allTime.taxiFares + Math.max(0, s.taxiFares - this.savedSession.taxiFares),
      vipFares: this.allTime.vipFares + Math.max(0, s.vipFares - this.savedSession.vipFares),
      bestFare: Math.max(this.allTime.bestFare, s.bestFare > this.bestBaseline.bestFare ? s.bestFare : 0),
      bestFareVip: s.bestFare > this.bestBaseline.bestFare && s.bestFare >= this.allTime.bestFare ? s.bestFareVip : this.allTime.bestFareVip,
    };
  }

  private loadLastBest() {
    try {
      const d = JSON.parse(localStorage.getItem(LAST_BEST_KEY) ?? 'null') as { big?: unknown; small?: unknown; at?: unknown } | null;
      if (d && typeof d.big === 'string' && typeof d.small === 'string') {
        this.lastBest = typeof d.at === 'number' && Number.isFinite(d.at) && d.at > 0
          ? { big: d.big, small: d.small, at: d.at } : { big: d.big, small: d.small };
      }
    } catch { /* corrupted / unavailable storage: no last-best line */ }
    try {
      const raw = localStorage.getItem(LAST_BEST_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) as unknown : null;
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const e = entry as { big?: unknown; small?: unknown; at?: unknown } | null;
          if (e && typeof e.big === 'string' && e.big && typeof e.small === 'string' && e.small) {
            this.lastBestHistory.push(typeof e.at === 'number' && Number.isFinite(e.at) && e.at > 0
              ? { big: e.big, small: e.small, at: e.at } : { big: e.big, small: e.small });
          }
          if (this.lastBestHistory.length >= LAST_BEST_HISTORY_MAX) break;
        }
      }
      // Seed from the pre-history single-entry record so an existing best shows in the list.
      if (!this.lastBestHistory.length && this.lastBest) this.lastBestHistory = [{ ...this.lastBest }];
      if (this.lastBestHistory[0] && !this.lastBest) this.lastBest = { ...this.lastBestHistory[0] };
    } catch { /* corrupted / unavailable storage: history falls back to the single last-best */ }
  }

  private saveLastBestHistory() {
    try { localStorage.setItem(LAST_BEST_HISTORY_KEY, JSON.stringify(this.lastBestHistory)); } catch { /* storage unavailable */ }
  }

  private loadLastDeath() {
    try {
      const d = JSON.parse(localStorage.getItem(LAST_DEATH_KEY) ?? 'null') as { cause?: unknown; at?: unknown; district?: unknown } | null;
      if (d && typeof d.cause === 'string' && d.cause && typeof d.at === 'number' && Number.isFinite(d.at) && d.at > 0) {
        this.lastDeath = typeof d.district === 'string' && d.district
          ? { cause: d.cause, at: d.at, district: d.district }
          : { cause: d.cause, at: d.at };
      }
    } catch { /* corrupted / unavailable storage: no last-death line */ }
  }

  private renderLastDeath() {
    if (!this.lastDeath) {
      this.lastDeathEl.textContent = 'LAST DEATH — still alive.';
      this.lastDeathEl.style.color = '';
      return;
    }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const d = new Date(this.lastDeath.at);
    const pad = (n: number) => String(n).padStart(2, '0');
    const ago = Math.max(0, Math.round((Date.now() - this.lastDeath.at) / 1000));
    const agoText = ago < 60 ? `${ago}s ago` : ago < 3600 ? `${Math.floor(ago / 60)}m ago` : `${Math.floor(ago / 3600)}h ago`;
    const where = this.lastDeath.district ? ` · ${esc(this.lastDeath.district).toUpperCase()}` : '';
    this.lastDeathEl.innerHTML = `LAST DEATH — ${esc(this.lastDeath.cause).toUpperCase()}${where} · ${pad(d.getHours())}:${pad(d.getMinutes())} · ${agoText}`;
    this.lastDeathEl.style.color = '#ff9a9a';
  }

  private renderLastBest() {
    if (!this.lastBest) {
      this.lastBestEl.innerHTML = `<span style="opacity:.55">LAST RECORD — beat a record by its margin to see it here.</span>`;
      return;
    }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const head = `<b>LAST RECORD</b> · ${esc(this.lastBest.big)} — ${esc(this.lastBest.small)}`;
    // L496: head without ALL-TIME BEST still chases the all-time best — show
    // the live gap (current session best vs. allTimePrevBefore) under it.
    let chase = '';
    if (!this.lastBest.small.includes('ALL-TIME BEST')) {
      const kind = lastBestKind(this.lastBest.big);
      const field = kind === 'speed' ? 'topSpeedKmh' : kind === 'air' ? 'longestAir' : kind === 'drift' ? 'longestDrift' : null;
      if (field) {
        const current = field === 'topSpeedKmh' ? this.topSpeedKmh : field === 'longestAir' ? this.longestAir : this.longestDrift;
        // After a reload session bests are 0, so fall back to the head's own
        // achieved value (parsed from its `prev → value` small line).
        const parsed = Number(/→\s*([0-9]+(?:\.[0-9]+)?)/.exec(this.lastBest.small)?.[1]);
        const base = Math.max(current, Number.isFinite(parsed) ? parsed : 0);
        const gap = this.allTimePrevBefore(field, base) - base;
        if (gap > 0.001) {
          const gapText = kind === 'speed'
            ? (Math.round(gap) > 0 ? `+${Math.round(gap)} KM/H` : '')
            : (parseFloat(gap.toFixed(1)) > 0 ? `+${gap.toFixed(1)}s` : '');
          if (gapText) chase = `<div class="lastbest-chase">CHASE · ${gapText} SHORT OF ALL-TIME BEST</div>`;
        }
      }
    }
    const rest = this.lastBestHistory.slice(1, LAST_BEST_HISTORY_MAX);
    if (!rest.length) { this.lastBestEl.innerHTML = head + chase; return; }
    this.lastBestEl.innerHTML = head + chase + rest.map((e, i) => {
      const kind = lastBestKind(e.big);
      const age = typeof e.at === 'number' && Number.isFinite(e.at) && e.at > 0 ? ` · ${fmtAgo(e.at)}` : '';
      return `<div class="lastbest-hist${kind ? ` kind-${kind}` : ''}"><b>${i + 2}.</b> ${esc(e.big)} — ${esc(e.small)}${age}</div>`;
    }).join('');
  }

  private loadAllTime() {
    try {
      const reset = Number(localStorage.getItem(RESET_KEY));
      if (Number.isFinite(reset) && reset > 0 && Date.now() - reset < RESET_HOLD_MS) this.resetAt = reset;
    } catch { /* reset note unavailable */ }
    try { this.firstSinceReset = localStorage.getItem(FIRST_SINCE_RESET_KEY) === '1'; } catch { /* first-since-reset flag unavailable */ }
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const d = JSON.parse(raw) as Partial<StatsData>;
      const clean = (v: unknown) => (isNum(v) ? v : 0);
      this.allTime = {
        playtime: clean(d.playtime), driven: clean(d.driven), walked: clean(d.walked),
        topSpeedKmh: clean(d.topSpeedKmh), longestAir: clean(d.longestAir), longestDrift: clean(d.longestDrift),
        stolen: clean(d.stolen), destroyed: clean(d.destroyed), pedsHit: clean(d.pedsHit),
        maxWanted: clean(d.maxWanted), cashEarned: clean(d.cashEarned),
        taxiEarnings: clean(d.taxiEarnings), taxiFares: clean(d.taxiFares), vipFares: clean(d.vipFares),
        bestFare: clean(d.bestFare), bestFareVip: d.bestFareVip === true && clean(d.bestFare) > 0,
      };
    } catch { /* corrupted / unavailable storage: start all-time from zero */ }
  }

  private persist() {
    this.allTime = this.allTimeSnapshot();
    this.savedSession = this.sessionData();
    try { localStorage.setItem(KEY, JSON.stringify(this.allTime)); } catch { /* storage unavailable */ }
    // L488: hold the note until the panel has been opened once (and closed),
    // or the 60 s cap lapses — a routine 5 s persist must not erase it unseen.
    if (this.resetAt && ((this.resetSeen && !this.open) || Date.now() - this.resetAt >= RESET_HOLD_MS)) this.clearResetNote();
  }

  private clearResetNote() {
    this.resetAt = 0;
    this.resetSeen = false;
    try { localStorage.removeItem(RESET_KEY); } catch { /* storage unavailable */ }
  }

  /** L491: last-death record for the pause summary, or null if never died. */
  lastDeathInfo(): { cause: string; at: number; district?: string } | null {
    return this.lastDeath ? { ...this.lastDeath } : null;
  }

  /** L488/L489: formatted reset note while live, else null. */
  resetNote(): string | null {
    const text = this.resetSuffix();
    return text ? text.replace(/^ · /, '') : null;
  }

  /** Clear the persisted all-time record (cheat `resetstats`); session counters keep running
   *  from their current values and only post-reset progress folds into the next save. */
  resetAllTime() {
    this.allTime = zeroStats();
    this.savedSession = this.sessionData();
    this.bestBaseline = this.sessionData();
    this.resetAt = Date.now();
    // Panel already open counts as the L488 view; it clears on close.
    this.resetSeen = this.open;
    // A reset record must not leave a stale last-best line behind (L219):
    // clear the in-memory single + history entries and both persisted keys.
    this.lastBest = null;
    this.lastBestHistory = [];
    // L494: likewise clear the last-death record (in-memory + storage) so a
    // pre-reset death does not linger in the KeyP panel or pause summary.
    this.lastDeath = null;
    this.bestFareVip = false;
    this.bestFareToastedPeak = 0;
    this.firstSinceReset = true;
    try {
      localStorage.removeItem(KEY);
      localStorage.removeItem(LAST_BEST_KEY);
      localStorage.removeItem(LAST_BEST_HISTORY_KEY);
      localStorage.removeItem(LAST_DEATH_KEY);
      localStorage.setItem(RESET_KEY, String(this.resetAt));
      localStorage.setItem(FIRST_SINCE_RESET_KEY, '1');
    } catch { /* storage unavailable */ }
    if (this.open) this.render();
  }

  private resetSuffix(): string {
    // Pick up a marker written by the Cheats fallback path (no Stats instance).
    try {
      const v = Number(localStorage.getItem(RESET_KEY));
      if (Number.isFinite(v) && v > 0) this.resetAt = v;
    } catch { /* storage unavailable */ }
    if (!this.resetAt) return '';
    if (Date.now() - this.resetAt >= RESET_HOLD_MS) { this.clearResetNote(); return ''; }
    const d = new Date(this.resetAt);
    const pad = (n: number) => String(n).padStart(2, '0');
    return ` · ALL-TIME RESET ${d.getDate()}/${d.getMonth() + 1} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  private render() {
    const s = this.sessionData(), a = this.allTimeSnapshot();
    for (let i = 0; i < this.formats.length; i++) {
      if (i < this.sessValues.length) this.sessValues[i].textContent = this.formats[i](s);
      if (i < this.allValues.length) this.allValues[i].textContent = this.formats[i](a);
    }
    // L221: gold SESSION row when it currently is the all-time best (post-reset
    // peaks below bestBaseline do not count, mirroring allTimeSnapshot()).
    const recordRows: [number, 'topSpeedKmh' | 'longestAir' | 'longestDrift' | 'maxWanted' | 'bestFare'][] = [
      [3, 'topSpeedKmh'], [4, 'longestAir'], [5, 'longestDrift'], [9, 'maxWanted'], [14, 'bestFare'],
    ];
    for (const [i, field] of recordRows) {
      const el = this.sessValues[i];
      if (el) el.classList.toggle('sess-record', s[field] > 0 && s[field] > this.bestBaseline[field] && s[field] >= a[field]);
    }
    // L525: gold VIP tag on the BEST FARE row when that best was a VIP fare.
    const tagFare = (el: HTMLElement | undefined, d: StatsData) => {
      if (!el || d.bestFare <= 0) return;
      if (d.bestFareVip) {
        el.textContent = this.formats[14](d) + ' VIP';
        el.classList.add('bestfare-vip');
      } else el.classList.remove('bestfare-vip');
    };
    tagFare(this.sessValues[14], s);
    tagFare(this.allValues[14], a);
    const counts = (this.game as any).save?.sessionCounts?.() as { deaths?: unknown; saves?: unknown } | undefined;
    const deaths = counts && Number.isFinite(counts.deaths) ? Math.round(counts.deaths as number) : 0;
    const saves = counts && Number.isFinite(counts.saves) ? Math.round(counts.saves as number) : 0;
    this.deathsEl.textContent = String(deaths);
    this.savesEl.textContent = String(saves);
    const since = (this.game as any).save?.sinceLoadCounts?.() as { deaths?: unknown; saves?: unknown } | undefined;
    const sinceDeaths = since && Number.isFinite(since.deaths) ? Math.max(0, Math.round(since.deaths as number)) : 0;
    const sinceSaves = since && Number.isFinite(since.saves) ? Math.max(0, Math.round(since.saves as number)) : 0;
    this.sinceLoadEl.textContent = `SINCE LOAD · +${sinceDeaths} DEATHS · +${sinceSaves} SAVES`;
    this.renderLastDeath();
    this.renderSpree();
    const label = (this.game as any).save?.activeSlotLabel?.();
    const slotNum = typeof label === 'string' && label ? Number(label.replace(/\D/g, '')) : NaN;
    const resetSuffix = this.resetSuffix();
    // L476: dim countdown to the next autosave, refreshed on each 0.25 s render while KeyP is held.
    const remain = typeof (this.game as any).save?.autosaveSecondsRemaining === 'function'
      ? (this.game as any).save.autosaveSecondsRemaining() : null;
    const autosaveLine = remain != null && Number.isFinite(remain)
      ? ` · <span class="autosave-count">AUTOSAVE IN ${Math.max(0, Math.round(remain))}s</span>` : '';
    if (typeof label === 'string' && label && Number.isInteger(slotNum)) {
      this.slotEl.innerHTML = `${label} ACTIVE · AUTOSAVE${resetSuffix}${autosaveLine}`;
      const accent = SLOT_ACCENTS[Math.min(2, Math.max(0, slotNum - 1))];
      this.slotEl.style.color = accent;
      this.slotEl.style.setProperty('--save-accent', accent);
    } else {
      try {
        const n = Number(localStorage.getItem('havocbay-save-active-slot'));
        const slot = Number.isInteger(n) ? Math.min(3, Math.max(1, n)) : 1;
        this.slotEl.innerHTML = `SLOT ${slot} ACTIVE · AUTOSAVE${resetSuffix}${autosaveLine}`;
        const accent = SLOT_ACCENTS[slot - 1];
        this.slotEl.style.color = accent;
        this.slotEl.style.setProperty('--save-accent', accent);
      } catch {
        this.slotEl.innerHTML = `SLOT 1 ACTIVE · AUTOSAVE${resetSuffix}${autosaveLine}`;
        this.slotEl.style.color = SLOT_ACCENTS[0];
        this.slotEl.style.setProperty('--save-accent', SLOT_ACCENTS[0]);
      }
    }
    this.renderCombo();
    this.renderLastBest();
    this.renderTraps();
    this.renderRaces();
    this.renderProps();
    this.renderShops();
    this.renderTurf();
    this.renderRampage();
    this.renderDaily();
    this.renderWeekly();
    this.renderHints();
    this.renderAchievements();
    this.renderPhotoShots();
    this.renderVipChain();
  }

  /** L557: longest WRECKING SPREE streak (Floaters, `SPREE_BEST_KEY`), next to the death/crash stats. */
  private renderSpree() {
    let best = 0;
    try {
      const v = Number(localStorage.getItem(SPREE_BEST_KEY));
      if (Number.isInteger(v) && v >= 3) best = v;
    } catch { /* storage unavailable: empty state */ }
    this.spreeEl.innerHTML = best > 0
      ? `<b>WRECKING SPREE</b> BEST <b>x${best}</b>`
      : `<span style="opacity:.55">WRECKING SPREE — chain 3+ hard crashes within 2 s to set a best.</span>`;
  }

  /** L520: session-only L233 +10% VIP-chain bonus, read live from TaxiJob. */
  private renderVipChain() {
    let active = false;
    try { active = (this.game as any).taxiJobSys?.vipChainActive?.() === true; } catch { /* taxi system not ready */ }
    this.vipChainEl.textContent = active ? '★ ACTIVE +10%' : '2 VIP IN A ROW';
    this.vipChainEl.style.color = active ? '#ffd700' : '';
    this.vipChainEl.style.textShadow = active ? '0 0 8px rgba(255,215,0,.65)' : '';
  }

  /** Achievements written by Achievements (`ACH_KEY`: { unlocked, allDone }). Gold when allDone / 30. */
  private renderAchievements() {
    let raw: { unlocked?: unknown; allDone?: unknown } | null = null;
    try { raw = JSON.parse(localStorage.getItem(ACH_KEY) ?? 'null') as { unlocked?: unknown; allDone?: unknown } | null; } catch { /* corrupted storage: 0/30 */ }
    let count = 0;
    if (Array.isArray(raw?.unlocked)) count = new Set(raw.unlocked.filter((id): id is string => typeof id === 'string')).size;
    else if (raw?.unlocked && typeof raw.unlocked === 'object') count = Object.keys(raw.unlocked).length;
    count = Math.min(30, Math.max(0, count));
    const done = raw?.allDone === true || count >= 30;
    this.achEl.textContent = `${count}/30`;
    this.achEl.style.color = done ? '#ffd700' : '';
    this.achEl.style.textShadow = done ? '0 0 8px rgba(255,215,0,.65)' : '';
  }

  /** Total photo shots written by PhotoMode (`PHOTO_SHOTS_KEY`: integer count). Gold at 50+. */
  private renderPhotoShots() {
    let n = 0;
    try {
      const v = Number(localStorage.getItem(PHOTO_SHOTS_KEY));
      if (Number.isFinite(v) && v > 0) n = Math.floor(v);
    } catch { /* storage unavailable: 0 shots */ }
    this.photoShotsEl.textContent = String(n);
    const gold = n >= 50;
    this.photoShotsEl.style.color = gold ? '#ffd700' : '';
    this.photoShotsEl.style.textShadow = gold ? '0 0 8px rgba(255,215,0,.65)' : '';
  }

  /** Tutorial tips seen, written by Hints (`HINTS_KEY`: string[] of tip ids). Only built-in ids count. */
  private renderHints() {
    const seen = new Set<string>();
    try {
      const raw = JSON.parse(localStorage.getItem(HINTS_KEY) ?? '[]') as unknown;
      if (Array.isArray(raw)) for (const id of raw) if (typeof id === 'string') seen.add(id);
    } catch { /* corrupted / unavailable storage: 0 seen */ }
    const n = HINT_IDS.filter((id) => seen.has(id)).length;
    this.hintsEl.innerHTML = n >= HINT_IDS.length
      ? `<b>TIPS</b> ${n}/${HINT_IDS.length} SEEN <span class="hints-done">★ TUTORIAL COMPLETE</span>`
      : `<b>TIPS</b> ${n}/${HINT_IDS.length} SEEN <span style="opacity:.55">— ${HINT_IDS.length - n} LEFT</span>`;
  }

  /** Last completed weekly goal written by DailyChallenges into `WEEKLY_KEY` history on ISO-week rollover. */
  private renderWeekly() {
    let history: { week?: unknown; label?: unknown; cash?: unknown; respect?: unknown }[] = [];
    let weeklyStreak = 0;
    let weeklyStreakLast = '';
    try {
      const d = JSON.parse(localStorage.getItem(WEEKLY_KEY) ?? 'null') as { history?: unknown; weeklyStreak?: unknown; weeklyStreakLast?: unknown } | null;
      if (Array.isArray(d?.history)) history = d.history as typeof history;
      if (typeof d?.weeklyStreak === 'number' && Number.isFinite(d.weeklyStreak)) weeklyStreak = Math.max(0, Math.floor(d.weeklyStreak));
      if (typeof d?.weeklyStreakLast === 'string' && d.weeklyStreakLast) weeklyStreakLast = d.weeklyStreakLast;
    } catch { /* corrupted storage: no weekly history */ }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // L824: current streak (xN + last banked week), gold once the run reaches x2.
    const streakHtml = weeklyStreak >= 1
      ? `<div${weeklyStreak >= 2 ? ' style="color:#ffd700"' : ' style="opacity:.8"'}>WEEK STREAK x${weeklyStreak}${weeklyStreakLast ? ` · LAST BANKED ${esc(weeklyStreakLast)}` : ''}</div>`
      : '';
    const entries: { week: string; label: string; cash: number; respect: number }[] = [];
    const seenWeeks = new Set<string>();
    for (let i = history.length - 1; i >= 0 && entries.length < 5; i--) {
      const h = history[i];
      if (h && typeof h.week === 'string' && h.week && !seenWeeks.has(h.week) && typeof h.label === 'string' && h.label
        && typeof h.cash === 'number' && Number.isFinite(h.cash) && h.cash >= 0
        && typeof h.respect === 'number' && Number.isFinite(h.respect) && h.respect >= 0) {
        seenWeeks.add(h.week);
        entries.push({ week: h.week, label: h.label, cash: h.cash, respect: h.respect });
      }
    }
    if (!entries.length) {
      this.weeklyEl.innerHTML = `<b>LAST WEEKLY</b>` + streakHtml + ` <span style="opacity:.55">— finish a weekly goal to bank its payout here.</span>`;
      return;
    }
    this.weeklyEl.innerHTML = `<b>LAST WEEKLY</b> <span style="opacity:.55">${entries.length}/5 BANKED</span>` + streakHtml + entries.map((e, i) =>
      `<div${i > 0 ? ' style="opacity:.65"' : ''}>${esc(e.week)} · ${esc(e.label)} — <b>+$${e.cash.toLocaleString()}</b> · +${e.respect} RESPECT</div>`).join('');
  }

  /** Daily streak written by DailyChallenges (`DAILY_STREAK_KEY`: { streak, best, lastBanked }). */
  private renderDaily() {
    let d: { streak?: unknown; best?: unknown } | null = null;
    try { d = JSON.parse(localStorage.getItem(DAILY_STREAK_KEY) ?? 'null') as { streak?: unknown; best?: unknown } | null; } catch { /* corrupted storage: fresh streak */ }
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
    const streak = n(d?.streak);
    const best = Math.max(n(d?.best), streak);
    // L819: closest unfinished daily (highest progress/target) from the live system.
    let nearest = '';
    try {
      const st = (this.game as any).daily?.state?.() as { goals?: { label?: unknown; target?: unknown; progress?: unknown; done?: unknown }[] } | undefined;
      let pick: { label: string; target: number; progress: number; frac: number } | null = null;
      for (const g of st?.goals ?? []) {
        if (g.done || typeof g.label !== 'string' || !g.label || typeof g.target !== 'number' || !Number.isFinite(g.target) || g.target <= 0
          || typeof g.progress !== 'number' || !Number.isFinite(g.progress)) continue;
        const frac = Math.max(0, Math.min(1, g.progress / g.target));
        if (!pick || frac > pick.frac) pick = { label: g.label, target: g.target, progress: g.progress, frac };
      }
      if (pick) {
        const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        nearest = `<br><span style="opacity:.8">NEAREST: ${esc(pick.label)} · ${Math.floor(Math.min(pick.progress, pick.target))}/${pick.target} · ${Math.round((1 - pick.frac) * 100)}% LEFT</span>`;
      } else if (st?.goals?.length) {
        nearest = `<br><span style="opacity:.8">ALL DAILIES DONE TODAY</span>`;
      }
    } catch { /* daily system not ready */ }
    if (!streak && !best) {
      this.dailyEl.innerHTML = `<b>DAILY STREAK</b> <span style="opacity:.55">— complete all 3 daily challenges to bank day 1.</span>${nearest}`;
      return;
    }
    this.dailyEl.innerHTML =
      `<b>DAILY STREAK</b> ${streak} day${streak === 1 ? '' : 's'} · BEST <b>${best}</b>` +
      (best >= 7 ? ` <span class="daily-week">★ WEEK STREAK BEST</span>` : ` <span style="opacity:.55">— ${7 - best} more to a WEEK STREAK.</span>`) + nearest;
  }

  /** Rampage record written by Rampage (`RAMPAGE_KEY`: { completed, attempts, best, bonus }).
   *  Tier is completed+1 and the next target follows Rampage.targetFor, so the
   *  L154 climb reads without grabbing a skull. */
  private renderRampage() {
    let d: { completed?: unknown; attempts?: unknown; best?: unknown; bonus?: unknown } | null = null;
    try { d = JSON.parse(localStorage.getItem(RAMPAGE_KEY) ?? '{}') as { completed?: unknown; attempts?: unknown; best?: unknown; bonus?: unknown } | null; } catch { /* corrupted storage: fresh record */ }
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
    const completed = n(d?.completed), attempts = n(d?.attempts), best = n(d?.best);
    const bonus = Math.min(RAMPAGE_MAX_BONUS, n(d?.bonus));
    const tier = completed + 1;
    const nextTarget = completed < RAMPAGE_TARGETS.length
      ? RAMPAGE_TARGETS[completed]
      : RAMPAGE_TARGETS[RAMPAGE_TARGETS.length - 1] + (completed - (RAMPAGE_TARGETS.length - 1)) * 3;
    if (!completed && !attempts) {
      this.rampageEl.innerHTML = `<b>RAMPAGE</b> TIER ${tier} · NEXT TARGET <b>${nextTarget}</b> <span style="opacity:.55">— grab a red skull for 90 s of infinite-ammo mayhem.</span>`;
      return;
    }
    this.rampageEl.innerHTML =
      `<b>RAMPAGE</b> TIER ${tier} · NEXT TARGET <b>${nextTarget}</b> · ${completed} done / ${attempts} tries · best <b>${best}</b> · max-health <b>+${bonus}</b>`;
  }

  /** L698: poll the live defence so a breach rise sets a 0.5 s flash even if KeyP opens just after the hit. */
  private trackDefenceBreach() {
    let info: unknown = null;
    try { info = (this.game as any).gangTerritories?.defenceInfo?.(); } catch { /* gang system not ready */ }
    if (!info || typeof info !== 'object') { this.defenceBreachKey = ''; this.defenceBreachCount = -1; return; }
    const c = info as Record<string, unknown>;
    if (typeof c.key !== 'string' || typeof c.breaches !== 'number' || !Number.isFinite(c.breaches)) {
      this.defenceBreachKey = ''; this.defenceBreachCount = -1; return;
    }
    const breaches = Math.max(0, Math.floor(c.breaches));
    if (c.key !== this.defenceBreachKey) { this.defenceBreachKey = c.key; this.defenceBreachCount = breaches; return; }
    if (breaches > this.defenceBreachCount) {
      this.defenceBreachCount = breaches;
      this.breachFlashUntil = performance.now() + 500;
    }
  }

  /** Turf written by GangTerritories (`GANG_KEY`: { owners: key -> 'player'|crew id, kills: key -> banked 0..9 }). */
  private renderTurf() {
    let d: { owners?: unknown; kills?: unknown; daySeq?: unknown; streakDay?: unknown; streakCount?: unknown; sweepDay?: unknown; sweepFlips?: unknown; sweepPaidDay?: unknown } | null = null;
    try { d = JSON.parse(localStorage.getItem(GANG_KEY) ?? 'null') as { owners?: unknown; kills?: unknown; daySeq?: unknown; streakDay?: unknown; streakCount?: unknown; sweepDay?: unknown; sweepFlips?: unknown; sweepPaidDay?: unknown } | null; } catch { /* corrupted storage: fresh turf */ }
    const owners = d && typeof d.owners === 'object' && d.owners !== null ? d.owners as Record<string, unknown> : {};
    const kills = d && typeof d.kills === 'object' && d.kills !== null ? d.kills as Record<string, unknown> : {};
    // Live defence state (L370): GangTerritories.defenceInfo() is the source of
    // truth; fall back to no warning if the system or accessor is unavailable.
    let defence: { key: string; breaches: number; maxBreaches: number; timeLeft: number } | null = null;
    try {
      const info = (this.game as any).gangTerritories?.defenceInfo?.() as unknown;
      if (info && typeof info === 'object') {
        const c = info as Record<string, unknown>;
        if (typeof c.key === 'string' && c.key in GANG_INFO && typeof c.breaches === 'number' && Number.isFinite(c.breaches)
          && typeof c.maxBreaches === 'number' && Number.isFinite(c.maxBreaches) && c.maxBreaches > 0
          && typeof c.timeLeft === 'number' && Number.isFinite(c.timeLeft) && c.timeLeft >= 0) {
          defence = { key: c.key, breaches: Math.max(0, Math.floor(c.breaches)), maxBreaches: Math.floor(c.maxBreaches), timeLeft: c.timeLeft };
        }
      }
    } catch { /* gang system not ready: no warning */ }
    const rows: string[] = [];
    let owned = 0;
    let next: { key: string; name: string; crew: string; color: string; banked: number } | null = null;
    for (const [key, info] of Object.entries(GANG_INFO)) {
      if (owners[key] === 'player') { owned++; continue; }
      const banked = typeof kills[key] === 'number' && Number.isFinite(kills[key]) ? Math.max(0, Math.min(GANG_GOAL - 1, Math.floor(kills[key]))) : 0;
      if (!next || banked > next.banked) next = { key, name: info.name, crew: info.crew, color: info.color, banked };
    }
    for (const [key, info] of Object.entries(GANG_INFO)) {
      const mine = owners[key] === 'player';
      const banked = typeof kills[key] === 'number' && Number.isFinite(kills[key]) ? Math.max(0, Math.min(GANG_GOAL - 1, Math.floor(kills[key]))) : 0;
      if (defence && defence.key === key) {
        // L698: a breach just landed (trackDefenceBreach) — brighten the row
        // gold-red for 0.5 s so the marker hit registers without the wave HUD.
        const breachFlash = performance.now() < this.breachFlashUntil && this.defenceBreachKey === key;
        // L697: under 10 s left, pulse the row's border/opacity so the final
        // stretch reads as urgent. Render refreshes every 0.25 s, so drive
        // the pulse from the wall clock here rather than a CSS animation
        // (which would restart on each innerHTML rebuild). Reduced motion
        // holds a static bright border instead.
        let lowStyle = '';
        if (!breachFlash && defence.timeLeft <= 10) {
          let reduced = false;
          try { const rm = localStorage.getItem('havocbay-reduce-motion'); reduced = !!rm && rm !== '0' && rm !== 'false'; } catch { /* storage unavailable */ }
          const pulse = reduced ? 1 : 0.5 + 0.5 * Math.sin(performance.now() / 150);
          lowStyle = ` style="opacity:${(0.72 + 0.28 * pulse).toFixed(3)};border-color:rgba(255,${Math.round(60 - 30 * pulse)},${Math.round(80 - 50 * pulse)},${(0.7 + 0.3 * pulse).toFixed(3)});box-shadow:0 0 ${(12 * pulse).toFixed(1)}px rgba(255,34,34,${(0.65 * pulse).toFixed(3)})"`;
        }
        rows.push(`<div class="gang-row gang-row-under-attack${breachFlash ? ' gang-row-breach-flash' : ''}"${lowStyle}><span>${info.name} — <i style="color:${info.color};font-style:normal">${info.crew}</i></span><b>DEFEND! ${Math.ceil(defence.timeLeft)}s · BREACH ${defence.breaches}/${defence.maxBreaches}</b></div>`);
      } else if (mine) {
        rows.push(`<div class="gang-row"><span>${info.name} — <i style="color:${info.color};font-style:normal">${info.crew}</i></span><b>YOURS +$${GANG_INCOME}/DAY</b></div>`);
      } else {
        rows.push(`<div class="gang-row${next?.key === key ? ' gang-row-next' : ''}"><span>${info.name} — <i style="color:${info.color};font-style:normal">${info.crew}</i></span><b>${banked}/${GANG_GOAL} KILLS</b></div>`);
      }
    }
    const income = owned * GANG_INCOME;
    // L778: same-day takeover streak (mirrors GangTerritories.streakHint) — only
    // while the stored streak day is the stored current day; next flip escalates
    // 1.5x after the first flip, 2x (capped) from the second onward.
    const streakCount = typeof d?.streakCount === 'number' && Number.isFinite(d.streakCount) ? Math.max(0, Math.floor(d.streakCount)) : 0;
    const streakLive = streakCount >= 1 && typeof d?.streakDay === 'number' && Number.isFinite(d.streakDay)
      && typeof d?.daySeq === 'number' && Number.isFinite(d.daySeq) && Math.floor(d.streakDay) === Math.floor(d.daySeq);
    const streakLine = streakLive ? `<span class="gang-streak">STREAK x${streakCount} TODAY · NEXT FLIP ${streakCount >= 2 ? 2 : 1.5}x</span>` : '';
    // L779: all-6 sweep (mirrors GangTerritories.sweepGold) — gold CITY TAKEN
    // while sweepPaidDay is the stored current day, else distinct valid flips
    // collected on that same day (stale sweepDay / foreign keys count 0).
    const daySeq = typeof d?.daySeq === 'number' && Number.isFinite(d.daySeq) ? Math.floor(d.daySeq) : null;
    const sweepPaid = daySeq !== null && typeof d?.sweepPaidDay === 'number' && Number.isFinite(d.sweepPaidDay)
      && Math.floor(d.sweepPaidDay) >= 0 && Math.floor(d.sweepPaidDay) === daySeq;
    const sweepFlipped = !sweepPaid && daySeq !== null && typeof d?.sweepDay === 'number' && Number.isFinite(d.sweepDay)
      && Math.floor(d.sweepDay) === daySeq && Array.isArray(d.sweepFlips)
      ? new Set(d.sweepFlips.filter((k): k is string => typeof k === 'string' && k in GANG_INFO)).size : 0;
    const sweepLine = sweepPaid ? `<span class="gang-sweep">CITY TAKEN ✓</span>`
      : `<span class="gang-sweep">${Math.min(sweepFlipped, Object.keys(GANG_INFO).length)}/${Object.keys(GANG_INFO).length} FLIPPED TODAY</span>`;
    this.turfEl.innerHTML =
      `<b>TURF</b> ${owned}/${Object.keys(GANG_INFO).length} owned · <b>$${income.toLocaleString()}/DAY</b>` +
      (owned ? '' : ` <span style="opacity:.55">— ${keyHint('U')} at a crew marker to take a district.</span>`) +
      streakLine +
      sweepLine +
      (next ? `<span class="gang-next">NEXT: ${next.name} · <i style="color:${next.color};font-style:normal">${next.crew}</i> · ${GANG_GOAL - next.banked} LEFT</span>` : '') +
      rows.join('');
  }

  /** L549: spray-shop loyalty — live `Shops.loyaltyInfo()` (session + total + price) when available, else the `SHOP_LOYALTY_KEY` total. */
  private renderShops() {
    let visits: number | null = null;
    let session: number | null = null;
    try {
      const info = (this.game as any).shops?.loyaltyInfo?.() as { visits?: unknown; sessionVisits?: unknown; price?: unknown } | undefined;
      if (info && typeof info.visits === 'number' && Number.isFinite(info.visits) && info.visits >= 0
        && typeof info.sessionVisits === 'number' && Number.isFinite(info.sessionVisits) && info.sessionVisits >= 0
        && typeof info.price === 'number' && Number.isFinite(info.price) && info.price > 0) {
        visits = Math.floor(info.visits);
        session = Math.floor(info.sessionVisits);
      }
    } catch { /* shops not ready: fall through to the persisted mirror */ }
    if (visits === null) {
      try {
        const v = Number(localStorage.getItem(SHOP_LOYALTY_KEY));
        if (Number.isInteger(v) && v >= 0) visits = v;
      } catch { /* storage unavailable: show the $300 base state */ }
    }
    const total = visits ?? 0;
    const price = visits !== null ? shopPriceFor(total) : SHOP_BASE_PRICE;
    const next = total >= 8 ? 'LOYALTY MAX' : total >= 5 ? `${total}/8 VISITS · NEXT $100` : total >= 3 ? `${total}/5 VISITS · NEXT $150` : `${total}/3 VISITS · NEXT $200`;
    const sessionPart = session !== null ? ` · SESSION <b>${session}</b>` : '';
    this.shopsEl.innerHTML = `<b>SPRAY &amp; REPAIR</b> <b>$${price}</b>${sessionPart} · TOTAL <b>${total}</b> VISITS <span style="opacity:.55">(${next})</span>`;
  }

  /** Safehouses written by Properties (`PROP_KEY`: { owned: id[], respawn: id, upgrades: id[], allUpgraded: bool }). */
  private renderProps() {
    let d: { owned?: unknown; respawn?: unknown; upgrades?: unknown; allUpgraded?: unknown } | null = null;
    try { d = JSON.parse(localStorage.getItem(PROP_KEY) ?? 'null') as { owned?: unknown; respawn?: unknown; upgrades?: unknown; allUpgraded?: unknown } | null; } catch { /* corrupted storage: show empty state */ }
    const owned: string[] = [];
    if (d && Array.isArray(d.owned)) for (const id of d.owned) if (typeof id === 'string' && id in PROP_INFO && !owned.includes(id)) owned.push(id);
    const upgraded = new Set<string>();
    if (d && Array.isArray(d.upgrades)) for (const id of d.upgrades) if (typeof id === 'string' && owned.includes(id)) upgraded.add(id);
    const homeId = typeof d?.respawn === 'string' && owned.includes(d.respawn) ? d.respawn : owned[0] ?? null;
    // L334: upgraded houses (L149) pay double — mirror Properties.incomeFor.
    const incomeFor = (id: string) => (upgraded.has(id) ? PROP_INFO[id].income * 2 : PROP_INFO[id].income);
    const income = owned.reduce((sum, id) => sum + incomeFor(id), 0);
    // L333: total paid in — base price per house plus the 2x-price upgrade cost (Properties.upgradeCost).
    const invested = owned.reduce((sum, id) => sum + PROP_INFO[id].price + (upgraded.has(id) ? PROP_INFO[id].price * 2 : 0), 0);
    if (!owned.length) {
      this.propsEl.innerHTML = `<b>SAFEHOUSES</b> <span style="opacity:.55">— none owned. ${keyHintCap('B')} at a gold marker (on foot) to buy one.</span>`;
      return;
    }
    const home = homeId ? `${PROP_INFO[homeId].name} Safehouse` : '—';
    const list = owned.map((id) => {
      const upg = upgraded.has(id);
      // L735: per-house paid-in beside its tier — base price, plus 2x-price upgrade cost if Tier 2 (sums to INVESTED above).
      const paid = PROP_INFO[id].price + (upg ? PROP_INFO[id].price * 2 : 0);
      const label = `${PROP_INFO[id].name} · ${upg ? 'TIER 2 ★' : 'TIER 1'} (+$${incomeFor(id)}/DAY) · $${paid.toLocaleString()} PAID`;
      const base = upg ? `<span style="color:#d9a8ff">${label}</span>` : label;
      // L734: tag the respawn house in the per-house list, not just the HOME header line.
      return id === homeId ? `${base} <span class="prop-home">★ HOME</span>` : base;
    }).join(' · ');
    // L731: payback horizon — invested ÷ daily income, rounded up; omitted if income is 0.
    const payback = income > 0 ? `<span style="opacity:.55">PAYS BACK IN ~${Math.ceil(invested / income)} DAYS</span><br>` : '';
    // L736: Properties persists allUpgraded once every owned house is Tier 2 (and clears it on buy/sell that breaks the set).
    const empireUpgraded = d?.allUpgraded === true && owned.length > 0 && owned.every((id) => upgraded.has(id))
      ? ` <span style="color:#ffd25a">EMPIRE UPGRADED ✓</span>` : '';
    this.propsEl.innerHTML =
      `<b>SAFEHOUSES</b> ${owned.length}/${Object.keys(PROP_INFO).length} owned · <b>$${income.toLocaleString()}/DAY</b> · INVESTED <b>$${invested.toLocaleString()}</b>${empireUpgraded} ` +
      `<span class="prop-home">HOME: ${home.toUpperCase()}</span><br>` +
      payback +
      `<span style="opacity:.8">${list}</span>`;
  }

  /** Speed-trap gate bests written by Challenges (`TRAP_KEY`: gate index -> km/h). */
  private renderTraps() {
    let bests: Record<string, unknown> = {};
    try { bests = JSON.parse(localStorage.getItem(TRAP_KEY) ?? '{}') as Record<string, unknown>; } catch { /* corrupted storage: show empty state */ }
    const rows: { gate: number; kmh: number }[] = [];
    for (let i = 0; i < TRAP_COUNT; i++) {
      const v = bests[String(i)];
      if (isNum(v)) rows.push({ gate: i + 1, kmh: Math.round(v) });
    }
    if (!rows.length) {
      this.trapsEl.innerHTML = `<b>SPEED TRAPS</b> <span class="trap-count">TRAPS 0/${TRAP_COUNT}</span> <b>NO GATES YET</b> <span style="opacity:.55">— blast through an orange arch.</span>`;
      return;
    }
    let fastest = rows[0];
    for (const r of rows) if (r.kmh > fastest.kmh) fastest = r;
    const cells = rows.map((r) => `<span>GATE ${r.gate}</span><b>${r.kmh} KM/H</b>`).join('');
    const remaining = TRAP_COUNT - rows.length;
    this.trapsEl.innerHTML =
      `<b>SPEED TRAPS</b> <span class="trap-fast">FASTEST · GATE ${fastest.gate} — ${fastest.kmh} KM/H</span> ` +
      `<span class="trap-count">TRAPS ${rows.length}/${TRAP_COUNT}</span>` +
      (remaining > 0 ? ` <span style="opacity:.55">${remaining} LEFT</span>` : '') +
      `<div class="trap-grid">${cells}</div>`;
  }

  /** Street-race bests written by StreetRace (`RACE_KEY`: route name -> seconds). */
  private renderRaces() {
    let bests: Record<string, unknown> = {};
    try { bests = JSON.parse(localStorage.getItem(RACE_KEY) ?? '{}') as Record<string, unknown>; } catch { /* corrupted storage: show empty state */ }
    let streaks: Record<string, number> = {};
    try {
      const raw = JSON.parse(localStorage.getItem(RACE_STREAK_KEY) ?? '{}') as Record<string, unknown>;
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'number' && Number.isFinite(v) && v > 0) streaks[k] = Math.floor(v);
    } catch { /* streak storage unavailable */ }
    const rows: { name: string; secs: number }[] = [];
    for (const name of RACE_ROUTES) {
      const v = bests[name];
      if (isNum(v)) rows.push({ name, secs: v });
    }
    const extras = Object.keys(bests).filter((k) => !RACE_ROUTES.includes(k)).sort();
    for (const name of extras) {
      const v = bests[name];
      if (isNum(v)) rows.push({ name, secs: v });
    }
    const fmtRace = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}` : `${s.toFixed(1)}s`);
    // L645: live rematch-streak chain, read live from StreetRace (only a 1st rematch win is pending).
    let streakLine = '';
    try {
      const info = (this.game as any).streetRace?.rematchStreakInfo?.() as { name?: unknown; count?: unknown; secsLeft?: unknown } | null;
      if (info && typeof info.name === 'string' && typeof info.count === 'number' && Number.isFinite(info.count) && info.count >= 1) {
        const esc = info.name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        streakLine = `<div class="race-streak">REMATCH STREAK — ${esc} · ${Math.floor(info.count)}/2 · WIN AGAIN +25%${typeof info.secsLeft === 'number' && Number.isFinite(info.secsLeft) ? ` · ${Math.max(0, Math.ceil(info.secsLeft))}s LEFT` : ' · RACE IN PROGRESS'}</div>`;
      }
    } catch { /* race system not ready: no streak line */ }
    // L654: near-miss streaks over the canonical routes only (extras have no gate prompt).
    let nearCount = 0; let nearBest = 0;
    for (const name of RACE_ROUTES) { const v = streaks[name]; if (v) { nearCount++; if (v > nearBest) nearBest = v; } }
    const nearSummary = `<div class="race-near-summary${nearCount ? ' has' : ''}">NEAR STREAKS ${nearCount}/${RACE_ROUTES.length} · BEST ${nearBest ? `x${nearBest}` : '—'}</div>`;
    if (!rows.length) {
      this.racesEl.innerHTML = `<b>RACE BESTS</b><div class="race-summary race-summary-dim">ROUTES 0/${RACE_ROUTES.length} · FASTEST —</div>${streakLine}${nearSummary} <span style="opacity:.55">— no route finished yet. Win a street race (X at a gate).</span>`;
      return;
    }
    // Fastest-first is the canonical order (incl. extra routes); the FASTEST
    // header is always derived from it, so it stays in sync when extras exist.
    const asc = [...rows].sort((a, b) => a.secs - b.secs);
    const fastest = asc[0];
    const canonical = rows.filter((r) => RACE_ROUTES.includes(r.name)).length;
    const display = this.raceSortDesc ? [...asc].reverse() : asc;
    const cells = display.map((r) => {
      const idx = asc.indexOf(r);
      const next = asc[idx + 1];
      const gapDiff = next ? next.secs - r.secs : Infinity;
      const isSlowest = !next && asc.length > 1;
      const gap = isSlowest ? `slowest +${fmtRace(r.secs - asc[0].secs)} vs fastest` : next ? `+${fmtRace(gapDiff)} to next slower` : '—';
      const close = gapDiff < 2;
      const streak = streaks[r.name] ? `<span class="race-gap">near streak: x${streaks[r.name]}</span>` : '';
      return `<div class="race-row"><span>${r.name}</span><b>${fmtRace(r.secs)}</b></div><span class="race-gap${close ? ' race-gap-close' : ''}">gap: ${gap}${close ? ' · CLOSE!' : ''}</span>${streak}`;
    }).join('');
    const fastestName = fastest.name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const allRoutes = canonical === RACE_ROUTES.length && RACE_ROUTES.length > 0;
    this.racesEl.innerHTML =
      `<b>RACE BESTS</b><div class="race-summary ${allRoutes ? 'race-summary-all' : 'race-summary-dim'}">ROUTES ${canonical}/${RACE_ROUTES.length} · FASTEST ${fmtRace(fastest.secs)} ${fastestName} · SORT ${this.raceSortDesc ? 'SLOWEST FIRST' : 'FASTEST FIRST'} — CLICK TO TOGGLE</div>${streakLine}${nearSummary}${cells}`;
  }

  private renderCombo() {
    const stunts = (this.game as any).stunts as { bestCombo?: () => number; bestTrick?: () => { name: string; points: number } | null; bestByTrick?: () => { name: string; points: number; count?: number }[]; lastBanked?: { total: number; payout: number; tricks: { name: string; points: number }[] } | null; bankedHistory?: { total: number; payout: number; tricks: { name: string; points: number }[] }[] } | undefined;
    const best = stunts?.bestCombo?.() ?? 0;
    const trick = stunts?.bestTrick?.();
    const head = best > 0 ? `BEST COMBO ${best}${trick ? ` · ${trick.name} +${trick.points}` : ''}` : 'BEST COMBO — none yet';
    // L450: L202 record provenance (set-by trick + margin over the previous all-time best), persisted by Stunts.
    let recordLine = '';
    if (best > 0) {
      try {
        const d = JSON.parse(localStorage.getItem(STUNT_BEST_KEY) ?? 'null') as { recordTrick?: unknown; recordMargin?: unknown } | null;
        if (d && typeof d.recordTrick === 'string' && d.recordTrick) {
          const margin = typeof d.recordMargin === 'number' && Number.isFinite(d.recordMargin) && d.recordMargin > 0 ? Math.floor(d.recordMargin) : 0;
          const esc = d.recordTrick.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          recordLine = `\n<span class="combo-record${margin >= 500 ? ' margin-monster' : margin >= 250 ? ' margin-huge' : ''}">SET BY ${esc}${margin > 0 ? ` · +${margin} OVER PREV` : ' · FIRST BEST'}</span>`;
        }
      } catch { /* corrupted / unavailable storage: no record line */ }
    }
    const allByTrick = stunts?.bestByTrick?.() ?? [];
    const top = allByTrick.slice(0, 3);
    // L462: total across ALL kinds, not just the displayed top 3.
    const totalTricks = allByTrick.reduce((sum, t) => sum + (typeof t.count === 'number' && Number.isFinite(t.count) && t.count > 0 ? Math.floor(t.count) : 0), 0);
    const byTrickLine = top.length ? `\n<b>BEST BY TRICK</b>\n` + top.map((t, i) => `<span>${i + 1}. ${t.name} +${t.points}${typeof t.count === 'number' && t.count > 0 ? ` ×${t.count}` : ''}</span>`).join('\n') + (totalTricks > 0 ? `\n<span>TOTAL TRICKS ×${totalTricks}</span>` : '') : '';
    const ramp = (this.game as any).rampage?.recordInfo?.() as { completed: number; attempts: number; best: number; bonus: number } | undefined;
    const rampLine = ramp ? `\n<span>RAMPAGE — ${ramp.completed} done / ${ramp.attempts} tries · best ${ramp.best} · max-health +${ramp.bonus}</span>` : '';
    const topTrick = (c: { tricks: { name: string; points: number }[] }) => c.tricks.reduce((a, t) => t.points > a.points ? t : a, c.tricks[0]);
    const history: { total: number; payout: number; tricks: { name: string; points: number }[] }[] = [];
    for (const entry of (stunts?.bankedHistory ?? []).slice(0, 5)) {
      if (entry && entry.tricks?.length && Number.isFinite(entry.total) && entry.total > 0 && Number.isFinite(entry.payout) && entry.payout >= 0) history.push(entry);
    }
    const last = stunts?.lastBanked;
    // History is newest-first, so drop its first entry when it is the LAST COMBO above.
    const droppedFirst = !!(history.length && last && history[0].total === last.total && history[0].payout === last.payout && history[0].tricks.length === last.tricks.length);
    const rest = droppedFirst ? history.slice(1) : history;
    // L307: gold-highlight the highest-total entry among the last 5. When that
    // entry is the dropped LAST COMBO (shown above), no history row is the best.
    let bestIdx = -1;
    for (let i = 0; i < history.length; i++) if (bestIdx < 0 || history[i].total > history[bestIdx].total) bestIdx = i;
    // L663: margin over the next-best other history entry (0 when tied / sole entry / no best).
    let bestMargin = 0;
    if (bestIdx >= 0 && history.length > 1) {
      let nextBest = -1;
      for (let i = 0; i < history.length; i++) if (i !== bestIdx && history[i].total > nextBest) nextBest = history[i].total;
      if (nextBest >= 0) bestMargin = Math.max(0, history[bestIdx].total - nextBest);
    }
    const historyLine = rest.length ? `\n<b>COMBO HISTORY</b> <span>(${history.length}/5)</span>\n` + rest.map((c, i) => {
      const t = topTrick(c);
      const histIdx = i + (droppedFirst ? 1 : 0);
      const isBest = histIdx === bestIdx;
      if (isBest) return `<span class="combo-best">★ ${histIdx + 1}. ${c.total} → +$${c.payout.toLocaleString()} · ${t.name} +${t.points}</span>${bestMargin > 0 ? `\n<span class="combo-best-margin">+${bestMargin} over next</span>` : ''}`;
      return `<span>${histIdx + 1}. ${c.total} → +$${c.payout.toLocaleString()} · ${t.name} +${t.points}</span>`;
    }).join('\n') : '';
    if (!last || last.tricks.length === 0) {
      this.comboEl.innerHTML = `<b>${head}</b>${recordLine}\n<span>LAST COMBO — bank a stunt combo to see its breakdown.</span>${historyLine}${byTrickLine}${rampLine}`;
      return;
    }
    const lines = last.tricks.map((t) => `<span>· ${t.name} +${t.points}</span>`).join('\n');
    this.comboEl.innerHTML = `<b>${head}</b>${recordLine}\n<b>LAST COMBO ${last.total} → +$${last.payout.toLocaleString()}</b>\n${lines}${historyLine}${byTrickLine}${rampLine}`;
  }

  /** All-time best before the current value: the persisted record, the pre-reset
   *  baseline and the previous session best, whichever is highest. */
  private allTimePrevBefore(field: 'topSpeedKmh' | 'longestAir' | 'longestDrift', prev: number): number {
    return Math.max(this.allTime[field], this.bestBaseline[field], prev);
  }

  /** Toast a session best only when it beats the previous best by `threshold`;
   *  the first record (previous best 0) sets the baseline silently. When the
   *  value also beats the all-time best (above) by the same threshold, the
   *  toast's small line gains `ALL-TIME BEST`; if still short of the all-time
   *  best it gains the gap (e.g. `+3 KM/H SHORT`) instead. */
  private bestToast(prev: number, value: number, threshold: number, big: string, small: string, allTimePrev = 0, unit: 'KM/H' | 's' = 'KM/H') {
    if (prev > 0 && value - prev > threshold && this.game.started && !this.game.dead) {
      let line: string;
      if (value - allTimePrev > threshold) line = `${small} · ALL-TIME BEST`;
      else if (allTimePrev > value) {
        const gap = allTimePrev - value;
        line = `${small} · ${unit === 'KM/H' ? `+${Math.round(gap)} KM/H SHORT` : `+${gap.toFixed(1)}s SHORT`}`;
      } else line = small;
      if (this.firstSinceReset) {
        this.firstSinceReset = false;
        try { localStorage.removeItem(FIRST_SINCE_RESET_KEY); } catch { /* storage unavailable */ }
        line = `${line} · FIRST SINCE RESET`;
      }
      this.lastBest = { big, small: line, at: Date.now() };
      const first = this.lastBestHistory[0];
      if (!first || first.big !== this.lastBest.big || first.small !== this.lastBest.small) this.lastBestHistory.unshift(this.lastBest);
      this.lastBestHistory = this.lastBestHistory.slice(0, LAST_BEST_HISTORY_MAX);
      try {
        localStorage.setItem(LAST_BEST_KEY, JSON.stringify(this.lastBest));
        this.saveLastBestHistory();
      } catch { /* storage unavailable */ }
      if (this.open) this.renderLastBest();
      this.game.hud?.toast(big, line, 2.2);
    }
  }

  private endAir() {
    if (this.airTime > this.longestAir) {
      const prev = this.longestAir;
      const allTimePrev = this.allTimePrevBefore('longestAir', prev);
      this.longestAir = this.airTime;
      this.bestToast(prev, this.longestAir, 0.5, 'NEW AIR RECORD!',
        `${prev.toFixed(1)}s → ${this.longestAir.toFixed(1)}s AIRTIME`, allTimePrev, 's');
    }
    this.airTime = 0; this.wasAir = false;
  }

  private endDrift() {
    if (this.driftTime > this.longestDrift) {
      const prev = this.longestDrift;
      const allTimePrev = this.allTimePrevBefore('longestDrift', prev);
      this.longestDrift = this.driftTime;
      this.bestToast(prev, this.longestDrift, 1, 'NEW DRIFT RECORD!',
        `${prev.toFixed(1)}s → ${this.longestDrift.toFixed(1)}s DRIFT`, allTimePrev, 's');
    }
    this.driftTime = 0;
  }

  update(dt: number) {
    const g = this.game, p = g.player, pv = p.vehicle;
    this.trackDefenceBreach();

    // Panel visibility (hold P on desktop, RECORDS phone app on touch).
    const wantOpen = g.input.down('KeyP') || this.phoneOpen;
    if (wantOpen !== this.open) {
      this.open = wantOpen;
      this.root.classList.toggle('on', wantOpen);
      if (wantOpen) { this.resetSeen = true; this.renderTimer = 0; this.render(); }
      else if (this.resetSeen) this.clearResetNote();
    }
    if (this.open) {
      this.renderTimer -= dt;
      if (this.renderTimer <= 0) { this.renderTimer = 0.25; this.render(); }
    }

    if (g.started && !g.dead) {
      this.playtime += dt;
      this.saveTimer += dt;
      if (this.saveTimer >= 5) { this.saveTimer = 0; this.persist(); }
    }
    const wantedLevel = g.wanted?.level ?? 0;
    if (wantedLevel > this.maxWanted) this.maxWanted = wantedLevel;

    // Distance: horizontal player movement, split by driving vs on foot.
    // Ignore jumps (teleport / save restore) so they do not inflate the total.
    if (this.hasPrev) {
      const dx = p.position.x - this.prevPos.x, dz = p.position.z - this.prevPos.z;
      const d = Math.hypot(dx, dz);
      if (d < 25) { if (pv) this.driven += d; else this.walked += d; }
    }
    this.prevPos.copy(p.position);
    this.hasPrev = true;

    if (!pv || pv.destroyed) {
      if (this.prevVehicle) { this.endAir(); this.endDrift(); this.prevVehicle = null; }
      return;
    }
    if (pv !== this.prevVehicle) { this.endAir(); this.endDrift(); this.prevVehicle = pv; }

    const sp = Math.abs(pv.speed);
    if (pv.speedKmh > this.topSpeedKmh) {
      const prev = this.topSpeedKmh;
      const allTimePrev = this.allTimePrevBefore('topSpeedKmh', prev);
      this.topSpeedKmh = pv.speedKmh;
      this.bestToast(prev, this.topSpeedKmh, 50, 'NEW TOP SPEED!',
        `${Math.round(prev)} → ${Math.round(this.topSpeedKmh)} KM/H · +${Math.round(this.topSpeedKmh - prev)} KM/H`, allTimePrev, 'KM/H');
    }

    // Airtime (same >4 m/s gate as Stunts).
    if (pv.grounded === 0) {
      if (sp > 4) this.airTime += dt;
      this.wasAir = true;
    } else if (this.wasAir) this.endAir();

    // Drift (same slip/speed gate as Stunts).
    if (pv.slip > 0.5 && sp > 8) this.driftTime += dt;
    else if (this.driftTime > 0) this.endDrift();
  }
}
