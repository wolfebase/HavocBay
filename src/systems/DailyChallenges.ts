import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const KEY = 'havocbay-daily-v1';
const STREAK_KEY = 'havocbay-daily-streak';
const WEEKLY_KEY = 'havocbay-weekly-v1';
const PIN_KEY = 'havocbay-daily-pins-v1';

type Kind = 'wreck' | 'combo' | 'starsLost' | 'cashEarned' | 'drive' | 'pickups' | 'shotsHit' |
  'wanted3' | 'wanted5' | 'steal' | 'speed' | 'explosions' | 'missions' | 'peds';

interface GoalDef {
  id: Kind; label: string; target: number; cash: number; respect: number;
  fmt?: (p: number) => string;
}

const POOL: GoalDef[] = [
  { id: 'wreck', label: 'WRECK 5 CARS', target: 5, cash: 400, respect: 30 },
  { id: 'combo', label: 'BANK A 2,000 COMBO', target: 2000, cash: 500, respect: 40 },
  { id: 'starsLost', label: 'LOSE 3 STARS', target: 3, cash: 350, respect: 30 },
  { id: 'cashEarned', label: 'EARN $5,000', target: 5000, cash: 400, respect: 30 },
  { id: 'drive', label: 'DRIVE 5 KM', target: 5000, cash: 350, respect: 25, fmt: (p) => `${(p / 1000).toFixed(1)} KM` },
  { id: 'pickups', label: 'COLLECT 8 PICKUPS', target: 8, cash: 300, respect: 20 },
  { id: 'shotsHit', label: 'LAND 15 SHOTS', target: 15, cash: 350, respect: 30 },
  { id: 'wanted3', label: 'REACH 3 STARS', target: 1, cash: 300, respect: 25 },
  { id: 'steal', label: 'STEAL 4 CARS', target: 4, cash: 350, respect: 25 },
  { id: 'speed', label: 'TOP SPEED 200 KM/H', target: 200, cash: 400, respect: 30, fmt: (p) => `${Math.round(p)} KM/H` },
  { id: 'explosions', label: 'SURVIVE 3 NEARBY BLASTS', target: 3, cash: 400, respect: 30 },
  { id: 'missions', label: 'PASS A MISSION', target: 1, cash: 500, respect: 40 },
  { id: 'peds', label: 'TAKE DOWN 5 PEDESTRIANS', target: 5, cash: 300, respect: 20 },
];

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dateOffsetKey(date: string, offset: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(y, m - 1, d + offset);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

function prevDateKey(date: string): string {
  return dateOffsetKey(date, -1);
}

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Harder one-goal-per-week variants; cash/respect are ~3x the daily equivalents. */
const WEEKLY_POOL: GoalDef[] = [
  { id: 'wreck', label: 'WRECK 30 CARS', target: 30, cash: 1500, respect: 90 },
  { id: 'combo', label: 'BANK 10,000 COMBO TOTAL', target: 10000, cash: 1500, respect: 120, fmt: (p) => `${Math.floor(p).toLocaleString('en-US')}` },
  { id: 'starsLost', label: 'LOSE 15 STARS', target: 15, cash: 1200, respect: 90 },
  { id: 'cashEarned', label: 'EARN $50,000', target: 50000, cash: 1500, respect: 90, fmt: (p) => `$${Math.floor(p).toLocaleString('en-US')}` },
  { id: 'drive', label: 'DRIVE 100 KM', target: 100000, cash: 1200, respect: 75, fmt: (p) => `${(p / 1000).toFixed(1)} KM` },
  { id: 'pickups', label: 'COLLECT 60 PICKUPS', target: 60, cash: 1200, respect: 60 },
  { id: 'shotsHit', label: 'LAND 100 SHOTS', target: 100, cash: 1200, respect: 90 },
  { id: 'wanted5', label: 'REACH 5 STARS', target: 1, cash: 1500, respect: 90 },
  { id: 'steal', label: 'STEAL 20 CARS', target: 20, cash: 1200, respect: 75 },
  { id: 'speed', label: 'TOP SPEED 240 KM/H', target: 240, cash: 1500, respect: 90, fmt: (p) => `${Math.round(p)} KM/H` },
  { id: 'explosions', label: 'SURVIVE 15 NEARBY BLASTS', target: 15, cash: 1200, respect: 90 },
  { id: 'missions', label: 'PASS 5 MISSIONS', target: 5, cash: 1500, respect: 120 },
  { id: 'peds', label: 'TAKE DOWN 30 PEDESTRIANS', target: 30, cash: 1200, respect: 60 },
];

function weekKeyFor(d: Date): string {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function weekKey(): string { return weekKeyFor(new Date()); }

/** ISO week immediately before the current one (completion is always in the current week). */
function prevWeekKey(): string { return weekKeyFor(new Date(Date.now() - 7 * 86400000)); }

/** The week's goal: first daily-pool pick for the ISO week, mapped to its weekly variant. */
function pickWeeklyGoal(key: string): GoalDef {
  return WEEKLY_POOL.find((g) => g.id === pickGoals(key)[0]?.id) ?? WEEKLY_POOL[0];
}

/** Deterministic 3-goal selection for a date: seeded shuffle of the pool, take 3. */
function pickGoals(date: string): GoalDef[] {
  let seed = hashSeed(date);
  const rand = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pool = [...POOL];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, 3);
}

/** 3 rotating daily goals tracked from bus events; chips under the minimap.
 *  Completing a goal pays cash (bus) + respect (Missions progress) and persists
 *  per real date in localStorage; a new date rolls fresh goals and zeroes progress. */
export class DailyChallenges implements System {
  private date = todayKey();
  private goals: GoalDef[] = [];
  private progress = new Map<Kind, number>();
  private done = new Set<Kind>();
  private allDoneToasted = false;
  private headerEl: HTMLDivElement | null = null;
  private headerLast = '';
  private streak = 0;
  private bestStreak = 0;
  private streakLast = '';
  /** Set by bankStreak() when this bank first pushes the best-ever streak to 7. */
  private weekMilestone = false;
  /** Set by bankStreak() when a one-day gap kept a live streak alive instead of resetting it. */
  private graceSaved = false;
  private pinned = new Set<Kind>();
  private rows: { def: GoalDef; el: HTMLDivElement; labelEl: HTMLDivElement; detailEl: HTMLDivElement; fillEl: HTMLElement; last: string; lastPct: number }[] = [];
  private prevWanted = 0;
  private prevPos = new THREE.Vector3();
  private hasPrev = false;
  private lastBanked: object | null = null;
  private playerDriven = new WeakSet<object>();
  private pendingRespect = 0;
  private checkT = 0;
  private dirty = false;
  private saveT = 0;
  private week = weekKey();
  private weeklyDef: GoalDef = WEEKLY_POOL[0];
  private weeklyProgress = 0;
  private weeklyDone = false;
  private weeklyEl: HTMLDivElement | null = null;
  private weeklyLabelEl: HTMLDivElement | null = null;
  private weeklyFillEl: HTMLElement | null = null;
  private weeklyLast = '';
  private weeklyLastPct = -1;
  private weeklyDirty = false;
  /** Completed weeks, oldest first (most recent last); kept in WEEKLY_KEY so Stats can show the last one. */
  private weeklyHistory: { week: string; label: string; cash: number; respect: number }[] = [];
  /** Consecutive completed ISO weeks (L394); `weeklyStreakLast` is the week that banked the run. */
  private weeklyStreak = 0;
  private weeklyStreakLast = '';
  private lastReducedMotion: boolean | null = null;
  /** Goals already pinged (L818) for the current date; seeded silently on a same-day load. */
  private nearPinged = new Set<Kind>();
  /** Whether the weekly goal already pinged (L820) for the current week; seeded silently on a same-week load. */
  private weeklyNearPinged = false;

  constructor(private game: Game) {
    (game as any).daily = this;
    this.prevWanted = game.wanted?.level ?? 0;
    this.load();
    this.loadWeekly();
    this.loadPinned();
    const host = document.getElementById('chips') ?? document.getElementById('ui') ?? document.body;
    const header = document.createElement('div');
    header.id = 'daily-header';
    this.headerEl = header;
    host.appendChild(header);
    this.makeWeeklyRow(host);
    for (const def of this.goals) this.makeRow(def, host);
    this.prunePinned();
    const style = document.createElement('style');
    style.textContent = `
      #daily-header { color:#ffd45a !important; letter-spacing:3px !important; }
      #daily-header.week-streak { color:#ffd700 !important; text-shadow:0 0 10px rgba(255,215,0,.75) !important; }
      .daily-row { color:#fff !important; opacity:.85 !important; pointer-events:auto !important; cursor:pointer; white-space:normal !important; width:236px !important; box-sizing:border-box !important; }
      .daily-row.done { color:#8dff9a !important; }
      .daily-row.done .daily-label { text-decoration:line-through; }
      .daily-row.pinned .daily-label::before { content:'📌 '; color:#ffd45a !important; }
      .daily-row:hover { opacity:1 !important; }
      .daily-row.near { color:#ffd700 !important; animation:daily-near .8s ease-in-out infinite alternate; }
      .daily-row.near.rm { animation:none; text-shadow:0 0 12px rgba(255,215,0,.95); box-shadow:inset 0 0 0 1px rgba(255,215,0,1), 0 0 12px rgba(255,215,0,.55); }
      @keyframes daily-near { from { text-shadow:0 0 2px rgba(255,215,0,.35); box-shadow:inset 0 0 0 1px rgba(255,215,0,.35); } to { text-shadow:0 0 12px rgba(255,215,0,.95); box-shadow:inset 0 0 0 1px rgba(255,215,0,1), 0 0 12px rgba(255,215,0,.55); } }
      .daily-detail { display:none; margin-top:4px; font-size:13px !important; letter-spacing:1px !important; line-height:1.35; }
      .daily-row:hover .daily-detail, .daily-row.pinned .daily-detail { display:block; }
      .daily-bar { height:6px; margin-top:5px; background:rgba(0,0,0,.55); border-radius:3px; overflow:hidden; }
      .daily-bar > i { display:block; height:100%; width:0; background:linear-gradient(90deg,#ffd45a,#8dff9a); transition:width .2s; }
      .weekly-row { color:#ffd45a !important; opacity:1 !important; pointer-events:auto !important; cursor:default; white-space:normal !important; width:236px !important; box-sizing:border-box !important; border:1px solid rgba(255,212,90,.55); border-radius:6px; padding:4px 6px !important; background:rgba(60,45,0,.35); }
      .weekly-row.near { color:#ffe98a !important; border-color:#ffd700 !important; animation:weekly-near .8s ease-in-out infinite alternate; }
      .weekly-row.near.rm { animation:none; text-shadow:0 0 14px rgba(255,215,0,1); box-shadow:0 0 0 1px rgba(255,215,0,1), 0 0 16px rgba(255,215,0,.65); background:rgba(110,85,0,.5); }
      @keyframes weekly-near { from { text-shadow:0 0 2px rgba(255,215,0,.35); box-shadow:0 0 2px rgba(255,215,0,.35); background:rgba(60,45,0,.35); } to { text-shadow:0 0 14px rgba(255,215,0,1); box-shadow:0 0 0 1px rgba(255,215,0,1), 0 0 16px rgba(255,215,0,.65); background:rgba(110,85,0,.5); } }
      .weekly-row.done { color:#8dff9a !important; border-color:rgba(141,255,154,.55); }
      .weekly-row.streak { color:#ffd700 !important; border-color:rgba(255,215,0,.9) !important; box-shadow:0 0 10px rgba(255,215,0,.45) !important; }
      .weekly-row.done .weekly-label { text-decoration:line-through; }
      .weekly-detail { display:block; margin-top:4px; font-size:13px !important; letter-spacing:1px !important; line-height:1.35; }`;
    document.head.appendChild(style);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.save(); this.saveWeekly(); } });
    const bus = game.bus;
    const selfReward = (r: string) => r.startsWith('daily') || r.startsWith('weekly');
    bus.on('vehicleDestroyed', (e) => {
      if (e.byPlayer !== false && (e.vehicle === game.player.vehicle || e.vehicle.position.distanceTo(game.player.position) <= 60)) { this.bump('wreck'); this.bump('wreck', 1, true); }
    });
    bus.on('cash', (e) => { if (e.amount > 0 && !selfReward(e.reason)) { this.bump('cashEarned', e.amount); this.bump('cashEarned', e.amount, true); } });
    bus.on('wantedChanged', (e) => {
      if (e.level < this.prevWanted) { this.bump('starsLost', this.prevWanted - e.level); this.bump('starsLost', this.prevWanted - e.level, true); }
      if (e.level >= 3) this.setMax('wanted3', 1);
      if (e.level >= 5) this.setMax('wanted5', 1, true);
      this.prevWanted = e.level;
    });
    bus.on('pickup', () => { this.bump('pickups'); this.bump('pickups', 1, true); });
    bus.on('shot', (e) => { if (e.byPlayer && e.hit) { this.bump('shotsHit'); this.bump('shotsHit', 1, true); } });
    bus.on('playerEnterVehicle', (e) => { if (!this.playerDriven.has(e.vehicle)) { this.playerDriven.add(e.vehicle); this.bump('steal'); this.bump('steal', 1, true); } });
    bus.on('explosion', (e) => { if (e.byPlayer !== false && e.position.distanceTo(game.player.position) <= 80) { this.bump('explosions'); this.bump('explosions', 1, true); } });
    bus.on('mission', (e) => { if (e.kind === 'pass') { this.bump('missions'); this.bump('missions', 1, true); } });
    bus.on('pedHit', (e) => {
      if (!e.killed) return;
      const pv = game.player.vehicle;
      if (e.byVehicle ? pv && e.position.distanceTo(pv.position) < 8 : true) { this.bump('peds'); this.bump('peds', 1, true); }
    });
    this.render();
    this.renderWeekly();
  }

  /** Snapshot of today's goals for other systems / inspection. */
  state(): { date: string; streak: number; bestStreak: number; goals: { id: Kind; label: string; target: number; progress: number; done: boolean }[]; weekly: { week: string; id: Kind; label: string; target: number; progress: number; done: boolean } } {
    return { date: this.date, streak: this.streak, bestStreak: this.bestStreak, goals: this.goals.map((g) => ({ id: g.id, label: g.label, target: g.target, progress: this.progress.get(g.id) ?? 0, done: this.done.has(g.id) })), weekly: { week: this.week, id: this.weeklyDef.id, label: this.weeklyDef.label, target: this.weeklyDef.target, progress: this.weeklyProgress, done: this.weeklyDone } };
  }

  private makeRow(def: GoalDef, host: HTMLElement) {
    const el = document.createElement('div');
    el.className = 'daily-row';
    el.title = 'Click to pin details';
    const labelEl = document.createElement('div');
    labelEl.className = 'daily-label';
    const detailEl = document.createElement('div');
    detailEl.className = 'daily-detail';
    detailEl.textContent = `REWARD +$${def.cash} · +${def.respect} RESPECT`;
    const bar = document.createElement('div');
    bar.className = 'daily-bar';
    const fillEl = document.createElement('i');
    bar.appendChild(fillEl);
    detailEl.appendChild(bar);
    el.append(labelEl, detailEl);
    if (this.pinned.has(def.id)) el.classList.add('pinned');
    el.addEventListener('click', () => {
      if (el.classList.toggle('pinned')) this.pinned.add(def.id); else this.pinned.delete(def.id);
      this.savePinned();
    });
    host.appendChild(el);
    this.rows.push({ def, el, labelEl, detailEl, fillEl, last: '', lastPct: -1 });
  }

  private makeWeeklyRow(host: HTMLElement) {
    const el = document.createElement('div');
    el.className = 'weekly-row';
    const labelEl = document.createElement('div');
    labelEl.className = 'weekly-label';
    const detailEl = document.createElement('div');
    detailEl.className = 'weekly-detail';
    detailEl.textContent = `★ WEEKLY · REWARD +$${this.weeklyDef.cash} · +${this.weeklyDef.respect} RESPECT`;
    const bar = document.createElement('div');
    bar.className = 'daily-bar';
    const fillEl = document.createElement('i');
    bar.appendChild(fillEl);
    detailEl.appendChild(bar);
    el.append(labelEl, detailEl);
    const firstDaily = host.querySelector('.daily-row');
    if (firstDaily) host.insertBefore(el, firstDaily); else host.appendChild(el);
    this.weeklyEl = el; this.weeklyLabelEl = labelEl; this.weeklyFillEl = fillEl;
    this.weeklyLast = ''; this.weeklyLastPct = -1;
    this.renderWeekly();
  }

  private loadWeekly() {
    let saved: { week?: string; progress?: number; done?: boolean; history?: unknown; weeklyStreak?: number; weeklyStreakLast?: string } | null = null;
    try { saved = JSON.parse(localStorage.getItem(WEEKLY_KEY) ?? 'null'); } catch { /* fresh week */ }
    this.weeklyHistory = [];
    if (Array.isArray(saved?.history)) {
      for (const e of saved.history) {
        const h = e as { week?: unknown; label?: unknown; cash?: unknown; respect?: unknown } | null;
        if (h && typeof h.week === 'string' && h.week && typeof h.label === 'string' && h.label
          && typeof h.cash === 'number' && Number.isFinite(h.cash) && h.cash >= 0
          && typeof h.respect === 'number' && Number.isFinite(h.respect) && h.respect >= 0) {
          this.weeklyHistory.push({ week: h.week, label: h.label, cash: h.cash, respect: h.respect });
        }
      }
    }
    this.weeklyStreak = typeof saved?.weeklyStreak === 'number' && Number.isFinite(saved.weeklyStreak) ? Math.max(0, Math.floor(saved.weeklyStreak)) : 0;
    this.weeklyStreakLast = typeof saved?.weeklyStreakLast === 'string' ? saved.weeklyStreakLast : '';
    const key = weekKey();
    this.weeklyDef = pickWeeklyGoal(key);
    if (saved?.week === key) {
      this.week = key;
      this.weeklyProgress = typeof saved.progress === 'number' && Number.isFinite(saved.progress) ? Math.max(0, saved.progress) : 0;
      this.weeklyDone = saved.done === true;
      this.weeklyNearPinged = !this.weeklyDone && this.weeklyProgress / this.weeklyDef.target >= 0.9;
    } else {
      // Rollover: bank the just-finished week into history before resetting.
      if (saved?.done && typeof saved.week === 'string' && saved.week && !this.weeklyHistory.some((h) => h.week === saved.week)) {
        const def = pickWeeklyGoal(saved.week);
        this.weeklyHistory.push({ week: saved.week, label: def.label, cash: def.cash, respect: def.respect });
        this.weeklyHistory = this.weeklyHistory.slice(-5);
      }
      this.week = key; this.weeklyProgress = 0; this.weeklyDone = false; this.weeklyNearPinged = false; this.saveWeekly();
    }
  }

  private saveWeekly() {
    try { localStorage.setItem(WEEKLY_KEY, JSON.stringify({ week: this.week, progress: this.weeklyProgress, done: this.weeklyDone, history: this.weeklyHistory, weeklyStreak: this.weeklyStreak, weeklyStreakLast: this.weeklyStreakLast })); } catch { /* storage unavailable */ }
  }

  private renderWeekly() {
    if (!this.weeklyEl || !this.weeklyLabelEl || !this.weeklyFillEl) return;
    const def = this.weeklyDef, p = this.weeklyProgress;
    const text = this.weeklyDone
      ? `✓ WEEKLY — ${def.label} +$${def.cash}`
      : `★ WEEKLY — ${def.label}  ${def.fmt ? def.fmt(p) : Math.floor(p)} / ${def.fmt ? def.fmt(def.target) : def.target}`;
    if (text !== this.weeklyLast) { this.weeklyLabelEl.textContent = text; this.weeklyLast = text; }
    const pct = this.weeklyDone ? 100 : Math.max(0, Math.min(100, (p / def.target) * 100));
    if (pct !== this.weeklyLastPct) { this.weeklyFillEl.style.width = `${pct}%`; this.weeklyLastPct = pct; }
    this.weeklyEl.classList.toggle('done', this.weeklyDone);
    this.weeklyEl.classList.toggle('streak', this.weeklyDone && this.weeklyStreak >= 2);
    const nearWeekly = !this.weeklyDone && pct >= 90 && pct < 100;
    this.weeklyEl.classList.toggle('near', nearWeekly);
    this.weeklyEl.classList.toggle('rm', nearWeekly && DailyChallenges.reducedMotion());
    // L820: first entry into the 90% near zone pings once per week.
    if (!this.weeklyDone && pct >= 90 && pct < 100 && !this.weeklyNearPinged) {
      this.weeklyNearPinged = true;
      const pp = this.game.player.position;
      this.game.bus.emit('ping', { kind: 'weekly-near', threshold: 90, distance: 0, position: new THREE.Vector3(pp.x, pp.y + 1, pp.z) });
    }
    const detail = this.weeklyEl.querySelector('.weekly-detail');
    if (detail) {
      const remaining = Math.max(0, def.target - p);
      detail.childNodes[0].textContent = this.weeklyDone
        ? `DONE · +$${def.cash} · +${def.respect} RESPECT${this.weeklyStreak >= 2 ? ` · WEEK STREAK x${this.weeklyStreak}` : ''}`
        : `★ WEEKLY · REWARD +$${def.cash} · +${def.respect} RESPECT${nearWeekly ? ` · ${def.fmt ? def.fmt(remaining) : Math.floor(remaining)} TO GO` : ''}`;
    }
  }

  private loadStreak() {
    try {
      const s = JSON.parse(localStorage.getItem(STREAK_KEY) ?? 'null') as { streak?: number; best?: number; lastBanked?: string } | null;
      this.streak = typeof s?.streak === 'number' && Number.isFinite(s.streak) ? Math.max(0, Math.floor(s.streak)) : 0;
      // Migrate pre-best saves: the current streak is the only known record.
      this.bestStreak = typeof s?.best === 'number' && Number.isFinite(s.best) ? Math.max(Math.floor(s.best), this.streak) : this.streak;
      this.streakLast = typeof s?.lastBanked === 'string' ? s.lastBanked : '';
    } catch { this.streak = 0; this.bestStreak = 0; this.streakLast = ''; }
  }

  private saveStreak() {
    try { localStorage.setItem(STREAK_KEY, JSON.stringify({ streak: this.streak, best: this.bestStreak, lastBanked: this.streakLast })); } catch { /* storage unavailable */ }
  }

  private loadPinned() {
    try {
      const raw = JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]') as unknown;
      if (!Array.isArray(raw)) return;
      for (const id of raw) if (typeof id === 'string' && POOL.some((g) => g.id === id)) this.pinned.add(id as Kind);
    } catch { /* storage unavailable */ }
  }

  private savePinned() {
    try {
      if (this.pinned.size) localStorage.setItem(PIN_KEY, JSON.stringify([...this.pinned]));
      else localStorage.removeItem(PIN_KEY);
    } catch { /* storage unavailable */ }
  }

  private prunePinned() {
    const before = this.pinned.size;
    for (const id of [...this.pinned]) if (!this.goals.some((g) => g.id === id) || this.done.has(id)) this.pinned.delete(id);
    if (this.pinned.size !== before) this.savePinned();
  }

  /** Clear all pinned daily goals (cheat `reset pins`). Returns pins cleared. */
  resetPins(): number {
    const cleared = this.pinned.size;
    this.pinned.clear();
    try { localStorage.removeItem(PIN_KEY); } catch { /* storage unavailable */ }
    for (const r of this.rows) r.el.classList.remove('pinned');
    return cleared;
  }

  /** Bank one streak day for `date`. Returns bonus cash for 3+/7+ streaks, else 0.
   *  Sets `weekMilestone` when this bank first pushes the best-ever streak to 7.
   *  Grace day: a last-bank two days ago (exactly one missed day) still continues
   *  the streak and sets `graceSaved`; two or more missed days reset it to 1. */
  private bankStreak(): number {
    if (this.streakLast === this.date) { this.graceSaved = false; return 0; }
    this.weekMilestone = false;
    const consecutive = this.streakLast === prevDateKey(this.date);
    const grace = !consecutive && this.streak > 0 && this.streakLast === dateOffsetKey(this.date, -2);
    this.graceSaved = grace;
    this.streak = consecutive || grace ? this.streak + 1 : 1;
    this.streakLast = this.date;
    if (this.streak > this.bestStreak) {
      this.weekMilestone = this.streak === 7;
      this.bestStreak = this.streak;
    }
    this.saveStreak();
    return this.streak >= 7 ? 1500 : this.streak >= 3 ? 500 : 0;
  }

  private updateHeader() {
    if (!this.headerEl) return;
    const text = this.streak > 0 ? `★ DAILY CHALLENGES · STREAK ${this.streak}` : '★ DAILY CHALLENGES';
    if (text !== this.headerLast) { this.headerEl.textContent = text; this.headerLast = text; }
    this.headerEl.classList.toggle('week-streak', this.streak >= 7);
  }

  private load() {
    this.loadStreak();
    let saved: { date?: string; progress?: Record<string, number>; done?: string[] } | null = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { /* fresh day */ }
    const key = todayKey();
    if (saved?.date === key) {
      this.date = key;
      this.goals = pickGoals(key);
      for (const [id, v] of Object.entries(saved.progress ?? {})) if (typeof v === 'number' && Number.isFinite(v)) this.progress.set(id as Kind, v);
      for (const id of saved.done ?? []) if (this.goals.some((g) => g.id === id)) this.done.add(id as Kind);
      // Already in the near zone at boot: count as pinged so no stale ping fires.
      this.nearPinged.clear();
      for (const g of this.goals) {
        if (!this.done.has(g.id) && (this.progress.get(g.id) ?? 0) / g.target >= 0.9) this.nearPinged.add(g.id);
      }
    } else {
      this.date = key;
      this.goals = pickGoals(key);
      this.progress.clear(); this.done.clear();
      this.nearPinged.clear();
      this.allDoneToasted = false;
      this.save();
    }
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ date: this.date, progress: Object.fromEntries(this.progress), done: [...this.done] }));
    } catch { /* storage unavailable */ }
  }

  private bump(kind: Kind, amount = 1, weekly = false) {
    if (weekly) {
      if (this.weeklyDef.id !== kind || this.weeklyDone) return;
      this.weeklyProgress += amount;
      this.afterWeeklyProgress();
      return;
    }
    if (!this.goals.some((g) => g.id === kind) || this.done.has(kind)) return;
    this.progress.set(kind, (this.progress.get(kind) ?? 0) + amount);
    this.afterProgress(kind);
  }

  private setMax(kind: Kind, value: number, weekly = false) {
    if (weekly) {
      if (this.weeklyDef.id !== kind || this.weeklyDone) return;
      if (value > this.weeklyProgress) this.weeklyProgress = value;
      this.afterWeeklyProgress();
      return;
    }
    if (!this.goals.some((g) => g.id === kind) || this.done.has(kind)) return;
    if (value > (this.progress.get(kind) ?? 0)) this.progress.set(kind, value);
    this.afterProgress(kind);
  }

  private afterWeeklyProgress() {
    const completed = this.weeklyProgress >= this.weeklyDef.target && !this.weeklyDone;
    if (completed) this.completeWeekly(this.weeklyDef);
    this.renderWeekly();
    if (completed) this.saveWeekly(); else this.weeklyDirty = true;
  }

  private afterProgress(kind: Kind) {
    const def = this.goals.find((g) => g.id === kind);
    if (!def) return;
    const p = this.progress.get(kind) ?? 0;
    const completed = p >= def.target && !this.done.has(kind);
    if (completed) this.complete(def);
    this.render();
    // Per-frame poll goals (drive/speed) must not write storage every frame.
    if (completed) this.save(); else this.dirty = true;
  }

  private completeWeekly(def: GoalDef) {
    if (this.weeklyDone) return;
    this.weeklyDone = true;
    // L394: a completion in the week right after the last banked one extends the run; a gap restarts it.
    const prevStreak = this.weeklyStreak;
    const missedWeek = prevStreak > 0 && !!this.weeklyStreakLast && this.weeklyStreakLast !== prevWeekKey();
    this.weeklyStreak = this.weeklyStreakLast === prevWeekKey() && this.weeklyStreak > 0 ? this.weeklyStreak + 1 : 1;
    this.weeklyStreakLast = this.week;
    this.game.bus.emit('cash', { amount: def.cash, reason: 'weekly challenge' });
    this.pendingRespect += def.respect;
    this.game.hud?.toast(`WEEKLY DONE — ${def.label}`, `+$${def.cash} · +${def.respect} RESPECT`, 4);
    if (this.weeklyStreak >= 2) {
      this.game.bus.emit('cash', { amount: 1000, reason: 'weekly streak' });
      this.game.hud?.toast('WEEK STREAK!', `${this.weeklyStreak} weeks running · streak bonus +$1,000`, 5);
    } else if (missedWeek) {
      this.game.hud?.toast('WEEK STREAK RESET!', `missed a week · streak back to 1 (was x${prevStreak})`, 5);
    }
    this.applyRespect();
    this.saveWeekly();
  }

  private complete(def: GoalDef) {
    if (this.done.has(def.id)) return;
    this.done.add(def.id);
    if (this.pinned.delete(def.id)) this.savePinned();
    this.game.bus.emit('cash', { amount: def.cash, reason: 'daily challenge' });
    this.pendingRespect += def.respect;
    this.game.hud?.toast(`DAILY DONE — ${def.label}`, `+$${def.cash} · +${def.respect} RESPECT`, 3);
    this.applyRespect();
    if (this.goals.every((g) => this.done.has(g.id)) && !this.allDoneToasted) {
      this.allDoneToasted = true;
      const bonus = this.bankStreak();
      if (bonus > 0) this.game.bus.emit('cash', { amount: bonus, reason: 'daily streak' });
      if (this.graceSaved) {
        this.game.hud?.toast('STREAK SAVED!', `one day missed · streak ${this.streak} kept${this.weekMilestone ? ' · WEEK STREAK!' : ''}${bonus > 0 ? ` · streak bonus +$${bonus}` : ' · come back tomorrow'}`, 5);
      } else if (this.weekMilestone) {
        this.game.hud?.toast('WEEK STREAK!', `7 days running · best streak ${this.bestStreak} · streak bonus +$${bonus}`, 5);
      } else {
        this.game.hud?.toast(
          `ALL DAILY CHALLENGES DONE! · STREAK ${this.streak}`,
          bonus > 0 ? `streak bonus +$${bonus} · come back tomorrow` : 'come back tomorrow for new ones',
          4);
      }
      this.updateHeader();
    }
  }

  private applyRespect() {
    if (this.pendingRespect <= 0) return;
    const pr = (this.game as any).missions?.progress as { addRespect?: (n: number) => string | null } | undefined;
    if (pr?.addRespect) { const up = pr.addRespect(this.pendingRespect); this.pendingRespect = 0; if (up) this.game.hud?.toast('RANK UP!', up.toUpperCase(), 3); }
  }

  private static reducedMotion(): boolean {
    try { const rm = localStorage.getItem('havocbay-reduce-motion'); return !!rm && rm !== '0' && rm !== 'false'; } catch { return false; }
  }

  private render() {
    this.updateHeader();
    const rm = DailyChallenges.reducedMotion();
    let near: (typeof this.rows)[number] | null = null;
    let nearPct = 90;
    for (const r of this.rows) {
      if (this.done.has(r.def.id)) continue;
      const frac = ((this.progress.get(r.def.id) ?? 0) / r.def.target) * 100;
      if (frac >= nearPct && frac < 100 && (!near || frac > nearPct)) { near = r; nearPct = frac; }
    }
    for (const r of this.rows) {
      const p = this.progress.get(r.def.id) ?? 0;
      const done = this.done.has(r.def.id);
      const text = done
        ? `✓ ${r.def.label} +$${r.def.cash}`
        : `${r.def.label}  ${r.def.fmt ? r.def.fmt(p) : Math.floor(p)} / ${r.def.fmt ? r.def.fmt(r.def.target) : r.def.target}`;
      if (text !== r.last) { r.labelEl.textContent = text; r.last = text; }
      const pct = done ? 100 : Math.max(0, Math.min(100, (p / r.def.target) * 100));
      if (pct !== r.lastPct) { r.fillEl.style.width = `${pct}%`; r.lastPct = pct; }
      // L818: first entry into the 90% near zone pings once per goal per day.
      if (!done && pct >= 90 && pct < 100 && !this.nearPinged.has(r.def.id)) {
        this.nearPinged.add(r.def.id);
        const pp = this.game.player.position;
        this.game.bus.emit('ping', { kind: 'daily-near', threshold: 90, distance: 0, position: new THREE.Vector3(pp.x, pp.y + 1, pp.z) });
      }
      r.el.classList.toggle('done', done);
      r.el.classList.toggle('pinned', !done && this.pinned.has(r.def.id));
      r.el.classList.toggle('near', r === near);
      r.el.classList.toggle('rm', r === near && rm);
    }
  }

  update(dt: number) {
    this.applyRespect();
    if (this.dirty || this.weeklyDirty) {
      this.saveT += dt;
      if (this.saveT >= 5) { this.saveT = 0; if (this.dirty) { this.dirty = false; this.save(); } if (this.weeklyDirty) { this.weeklyDirty = false; this.saveWeekly(); } }
    }
    // Midnight / ISO-week rollover, checked once a second.
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 1;
      const rmNow = DailyChallenges.reducedMotion();
      if (rmNow !== this.lastReducedMotion) { this.lastReducedMotion = rmNow; this.render(); this.renderWeekly(); }
      if (weekKey() !== this.week) {
        this.loadWeekly();
        this.weeklyEl?.remove();
        const host = document.getElementById('chips') ?? document.getElementById('ui') ?? document.body;
        this.makeWeeklyRow(host);
        this.game.hud?.toast('NEW WEEKLY CHALLENGE', `${this.weeklyDef.label} · +$${this.weeklyDef.cash} · +${this.weeklyDef.respect} RESPECT`, 4);
      }
      if (todayKey() !== this.date) {
        this.load();
        this.rows.length = 0;
        const host = document.getElementById('chips') ?? document.getElementById('ui') ?? document.body;
        host.querySelectorAll('.daily-row').forEach((n) => n.remove());
        for (const def of this.goals) this.makeRow(def, host);
        this.prunePinned();
        this.render();
        this.game.hud?.toast('NEW DAILY CHALLENGES', this.goals.map((g) => g.label).join(' · '), 4);
      }
    }
    const g = this.game, p = g.player, pv = p.vehicle;
    if (g.started && !g.dead && pv && !pv.destroyed) {
      // Drive distance (same <25 m jump guard as Stats).
      if (this.hasPrev) {
        const d = Math.hypot(p.position.x - this.prevPos.x, p.position.z - this.prevPos.z);
        if (d < 25) { this.bump('drive', d); this.bump('drive', d, true); }
      }
      if (this.goals.some((x) => x.id === 'speed') && !this.done.has('speed')) this.setMax('speed', pv.speedKmh);
      if (this.weeklyDef.id === 'speed' && !this.weeklyDone) this.setMax('speed', pv.speedKmh, true);
    }
    this.prevPos.copy(p.position);
    this.hasPrev = true;
    // Combo goal: detect a newly banked combo in Stunts (no bus event for banks).
    const banked = (g as any).stunts?.lastBanked as { total: number } | null | undefined;
    if (banked && banked !== this.lastBanked) {
      this.lastBanked = banked;
      if (this.goals.some((x) => x.id === 'combo') && !this.done.has('combo')) this.setMax('combo', banked.total);
      if (this.weeklyDef.id === 'combo' && !this.weeklyDone) this.bump('combo', banked.total, true);
    }
  }
}
