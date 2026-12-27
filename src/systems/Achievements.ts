import type { Game, System } from '../core/Game';

const KEY = 'havocbay-achievements-v1';

interface Counters {
  pickups: number; shotsHit: number; explosions: number; missions: number; boosts: number;
}

interface Def {
  id: string; name: string; desc: string;
  goal: number;
  value: (c: Counters, s: Record<string, number>, stunts: StuntsLike | null) => number;
  fmt?: (v: number) => string;
  unit?: string;
}

interface StuntsLike { bestCombo: () => number; lastBanked: { total: number } | null; }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const fmtInt = (v: number) => `${Math.floor(v)}`;
const fmt1 = (v: number) => v.toFixed(1);
const fmtMoney = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
const fmtKm = (v: number) => (v / 1000).toFixed(1);

const DEFS: Def[] = [
  { id: 'first-steal', name: 'FIRST STEAL', desc: 'Enter any vehicle', goal: 1, value: (_c, s) => num(s.stolen), fmt: fmtInt },
  { id: 'steal-10', name: 'GETAWAY DRIVER', desc: 'Steal 10 different cars', goal: 10, value: (_c, s) => num(s.stolen), fmt: fmtInt },
  { id: 'wreck-1', name: 'WRECKER', desc: 'Wreck a car you drove', goal: 1, value: (_c, s) => num(s.destroyed), fmt: fmtInt },
  { id: 'wreck-25', name: 'DEMOLITION', desc: 'Wreck 25 cars you drove', goal: 25, value: (_c, s) => num(s.destroyed), fmt: fmtInt },
  { id: 'speed-150', name: 'HOT WHEELS', desc: 'Reach 150 km/h', goal: 150, value: (_c, s) => num(s.topSpeedKmh), fmt: fmtInt, unit: ' km/h' },
  { id: 'speed-200', name: 'NEED FOR HAVOC', desc: 'Reach 200 km/h', goal: 200, value: (_c, s) => num(s.topSpeedKmh), fmt: fmtInt, unit: ' km/h' },
  { id: 'speed-220', name: 'MACH-ISH', desc: 'Reach 220 km/h', goal: 220, value: (_c, s) => num(s.topSpeedKmh), fmt: fmtInt, unit: ' km/h' },
  { id: 'air-1-5', name: 'BIG AIR', desc: 'Stay airborne for 1.5 s', goal: 1.5, value: (_c, s) => num(s.longestAir), fmt: fmt1, unit: ' s' },
  { id: 'air-3', name: 'MOONSHOT', desc: 'Stay airborne for 3 s', goal: 3, value: (_c, s) => num(s.longestAir), fmt: fmt1, unit: ' s' },
  { id: 'drift-3', name: 'SLIDEWAYS', desc: 'Drift for 3 s', goal: 3, value: (_c, s) => num(s.longestDrift), fmt: fmt1, unit: ' s' },
  { id: 'drift-6', name: 'DRIFT KING', desc: 'Drift for 6 s', goal: 6, value: (_c, s) => num(s.longestDrift), fmt: fmt1, unit: ' s' },
  { id: 'bank-1000', name: 'BANK SHOT', desc: 'Bank a stunt combo of 1,000+', goal: 1000, value: (_c, _s, st) => st?.lastBanked?.total ?? 0, fmt: fmtInt },
  { id: 'bank-5000', name: 'COMBO MASTER', desc: 'Bank a stunt combo of 5,000+', goal: 5000, value: (_c, _s, st) => st?.lastBanked?.total ?? 0, fmt: fmtInt },
  { id: 'best-3000', name: 'ALL-TIME LEGEND', desc: 'Reach a 3,000+ combo at any point', goal: 3000, value: (_c, _s, st) => st?.bestCombo() ?? 0, fmt: fmtInt },
  { id: 'cash-10k', name: 'RICH', desc: 'Earn $10,000 in a session', goal: 10000, value: (_c, s) => num(s.cashEarned), fmt: fmtMoney },
  { id: 'cash-100k', name: 'TYCOON', desc: 'Earn $100,000 in a session', goal: 100000, value: (_c, s) => num(s.cashEarned), fmt: fmtMoney },
  { id: 'drive-10k', name: 'ROAD WARRIOR', desc: 'Drive 10 km in a session', goal: 10000, value: (_c, s) => num(s.driven), fmt: fmtKm, unit: ' km' },
  { id: 'walk-2k', name: 'TOURIST', desc: 'Walk 2 km in a session', goal: 2000, value: (_c, s) => num(s.walked), fmt: fmtKm, unit: ' km' },
  { id: 'play-30m', name: 'MARATHON', desc: 'Play for 30 minutes in a session', goal: 1800, value: (_c, s) => num(s.playtime), fmt: (v) => `${Math.floor(v / 60)}`, unit: ' min' },
  { id: 'pickups-10', name: 'LUCKY GRAB', desc: 'Collect 10 pickups', goal: 10, value: (c) => c.pickups, fmt: fmtInt },
  { id: 'pickups-50', name: 'MAGNET', desc: 'Collect 50 pickups', goal: 50, value: (c) => c.pickups, fmt: fmtInt },
  { id: 'shot-1', name: 'FIRST BLOOD', desc: 'Land a shot', goal: 1, value: (c) => c.shotsHit, fmt: fmtInt },
  { id: 'shots-25', name: 'MARKSMAN', desc: 'Land 25 shots', goal: 25, value: (c) => c.shotsHit, fmt: fmtInt },
  { id: 'explosions-5', name: 'HOT ZONE', desc: 'Survive 5 nearby explosions', goal: 5, value: (c) => c.explosions, fmt: fmtInt },
  { id: 'wanted-3', name: 'MOST WANTED', desc: 'Reach 3 stars', goal: 3, value: (_c, s) => num(s.maxWanted), fmt: fmtInt, unit: ' ★' },
  { id: 'wanted-5', name: 'OUTLAW', desc: 'Reach 5 stars', goal: 5, value: (_c, s) => num(s.maxWanted), fmt: fmtInt, unit: ' ★' },
  { id: 'peds-10', name: 'PED PATROL', desc: 'Take down 10 pedestrians', goal: 10, value: (_c, s) => num(s.pedsHit), fmt: fmtInt },
  { id: 'mission-1', name: 'PROVEN', desc: 'Pass a mission', goal: 1, value: (c) => c.missions, fmt: fmtInt },
  { id: 'mission-5', name: 'MISSION PRO', desc: 'Pass 5 missions', goal: 5, value: (c) => c.missions, fmt: fmtInt },
  { id: 'boost-1', name: 'GOLDEN TOUCH', desc: 'Grab a 2X combo pickup', goal: 1, value: (c) => c.boosts, fmt: fmtInt },
];

/** 30 achievements driven by bus events + Stats/Stunts polling. Unlocks toast,
 *  persist in localStorage (unlocks + event counters), and are listed in the
 *  pause menu (injected into #pause-panel; PauseMenu itself is untouched). */
export class Achievements implements System {
  private unlocked = new Set<string>();
  private counters: Counters = { pickups: 0, shotsHit: 0, explosions: 0, missions: 0, boosts: 0 };
  private pauseOpen = false;
  private hintEl: HTMLDivElement | null = null;
  private hintLast = '';
  private hintDefId = '';
  private hintRatio = -1;
  private hintShown = 0;
  private hintPulseT: number | null = null;
  private hintAllDonePulsed = false;
  private listEl: HTMLDivElement | null = null;
  private countEl: HTMLElement | null = null;
  private firstEval = true;
  private saveT = 0;
  private countersDirty = false;
  private allDone = false;
  private bannerEl: HTMLDivElement | null = null;
  private bannerUntil = -1;
  private bannerTimer: number | null = null;

  constructor(private game: Game) {
    (game as any).achievements = this;
    this.load();
    this.injectBanner();
    this.injectHint();
    this.injectPauseList();
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.save(); });
    const bus = game.bus;
    bus.on('pickup', () => { this.counters.pickups++; this.countersDirty = true; this.evaluate(); });
    bus.on('shot', (e) => { if (e.byPlayer && e.hit) { this.counters.shotsHit++; this.countersDirty = true; this.evaluate(); } });
    bus.on('explosion', (e) => {
      if (e.byPlayer !== false && e.position.distanceTo(game.player.position) <= 80) { this.counters.explosions++; this.countersDirty = true; this.evaluate(); }
    });
    bus.on('mission', (e) => { if (e.kind === 'pass') { this.counters.missions++; this.countersDirty = true; this.evaluate(); } });
    bus.on('comboBoost', () => { this.counters.boosts++; this.countersDirty = true; this.evaluate(); });
    bus.on('playerEnterVehicle', () => this.evaluate());
    bus.on('wantedChanged', () => this.evaluate());
    // L404: capture-phase so Input never sees KeyA while the pause menu is open.
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyA' || e.repeat || !this.allDone) return;
      if (!document.getElementById('pause-menu')?.classList.contains('on')) return;
      e.preventDefault(); e.stopPropagation();
      this.replayAllBanner();
    }, true);
  }

  /** Re-show the all-achievements banner for 2 s (pause-menu `KeyA`). No cash payout. */
  replayAllBanner(): boolean {
    if (!this.allDone || !this.bannerEl) return false;
    this.clearBannerTimer();
    this.bannerUntil = -1;
    this.bannerEl.innerHTML = `<div class="ach-all-title">★ ALL ACHIEVEMENTS ★</div><div class="ach-all-sub">30/30 UNLOCKED · REPLAY — NO BONUS</div>`;
    this.bannerEl.classList.add('on', 'replay');
    this.bannerTimer = window.setTimeout(() => {
      this.bannerTimer = null;
      if (this.bannerEl) {
        this.bannerEl.classList.remove('on', 'replay');
        this.bannerEl.innerHTML = `<div class="ach-all-title">★ ALL ACHIEVEMENTS ★</div><div class="ach-all-sub">30/30 UNLOCKED · +$5,000 BONUS</div>`;
      }
    }, 2000);
    return true;
  }

  private clearBannerTimer() {
    if (this.bannerTimer !== null) { window.clearTimeout(this.bannerTimer); this.bannerTimer = null; }
  }

  unlockedCount(): number { return this.unlocked.size; }
  isUnlocked(id: string): boolean { return this.unlocked.has(id); }

  /** Clear all unlocks, event counters and the allDone meta-flag (cheat `reset achievements`). Returns unlocks cleared. */
  reset(): number {
    const cleared = this.unlocked.size;
    this.unlocked.clear();
    this.counters = { pickups: 0, shotsHit: 0, explosions: 0, missions: 0, boosts: 0 };
    this.allDone = false;
    this.countersDirty = false;
    this.saveT = 0;
    this.firstEval = true;
    this.bannerUntil = -1;
    this.clearBannerTimer();
    this.bannerEl?.classList.remove('on', 'replay');
    this.hintLast = ''; this.hintDefId = ''; this.hintRatio = -1; this.hintShown = 0; this.hintAllDonePulsed = false;
    if (this.hintPulseT !== null) { window.clearTimeout(this.hintPulseT); this.hintPulseT = null; }
    this.hintEl?.classList.remove('pulse', 'pulse-static');
    if (this.hintEl) { this.hintEl.style.display = 'none'; this.hintEl.textContent = ''; }
    try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
    this.renderPauseList();
    return cleared;
  }
  list(): { id: string; name: string; desc: string; unlocked: boolean }[] {
    return DEFS.map((d) => ({ id: d.id, name: d.name, desc: d.desc, unlocked: this.unlocked.has(d.id) }));
  }

  private load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { unlocked?: unknown; counters?: Partial<Counters>; allDone?: unknown } | null;
      if (raw && typeof raw === 'object') {
        const ids = Array.isArray(raw.unlocked) ? raw.unlocked : Object.keys(raw.unlocked as object ?? {});
        for (const id of ids) if (typeof id === 'string' && DEFS.some((d) => d.id === id)) this.unlocked.add(id);
        // Pre-feature saves may already hold all 30: mark done without paying the bonus again.
        this.allDone = raw.allDone === true || this.unlocked.size >= DEFS.length;
        // Boot-loaded completion is not a fresh transition: show the gold line steady.
        this.hintAllDonePulsed = this.allDone;
        if (raw.counters) for (const k of Object.keys(this.counters) as (keyof Counters)[]) {
          const v = num(raw.counters[k]); if (v > 0) this.counters[k] = Math.floor(v);
        }
      }
    } catch { /* fresh start */ }
  }

  private save() {
    this.countersDirty = false;
    try { localStorage.setItem(KEY, JSON.stringify({ unlocked: [...this.unlocked], counters: this.counters, allDone: this.allDone })); } catch { /* storage unavailable */ }
  }

  private evaluate() {
    const stats = (this.game as any).stats as Record<string, unknown> | undefined;
    const stunts = (this.game as any).stunts as StuntsLike | undefined;
    const s: Record<string, number> = {};
    if (stats) for (const k of ['stolen', 'destroyed', 'topSpeedKmh', 'longestAir', 'longestDrift', 'cashEarned', 'driven', 'walked', 'playtime', 'maxWanted', 'pedsHit']) s[k] = num(stats[k]);
    // Silent on the first pass (pre-start autopilot / persisted bests): record, don't toast.
    const silent = this.firstEval || !this.game.started;
    this.firstEval = false;
    let newly = 0;
    for (const def of DEFS) {
      if (this.unlocked.has(def.id)) continue;
      let ok = false;
      try { ok = def.value(this.counters, s, stunts ?? null) >= def.goal; } catch { ok = false; }
      if (!ok) continue;
      this.unlocked.add(def.id);
      newly++;
      if (!silent) this.game.hud?.toast('ACHIEVEMENT UNLOCKED', `${def.name} — ${def.desc}`, 3.5);
    }
    if (newly > 0) { this.save(); if (this.pauseOpen) this.renderPauseList(); }
    if (!silent && !this.allDone && this.unlocked.size >= DEFS.length) {
      this.allDone = true;
      this.save();
      this.showAllBanner();
      this.game.bus.emit('cash', { amount: 5000, reason: 'All achievements' });
      this.game.shake += 0.02;
    }
    this.updateHint(s, stunts ?? null);
  }

  private injectBanner() {
    const ui = document.getElementById('ui');
    if (!ui) return;
    const el = document.createElement('div');
    el.id = 'ach-all-banner';
    el.innerHTML = `<div class="ach-all-title">★ ALL ACHIEVEMENTS ★</div><div class="ach-all-sub">30/30 UNLOCKED · +$5,000 BONUS</div>`;
    ui.appendChild(el);
    this.bannerEl = el;
    const style = document.createElement('style');
    style.textContent = `
      #ach-all-banner { position:absolute; left:50%; top:120px; transform:translateX(-50%); text-align:center; padding:12px 28px 14px;
        background:rgba(24,18,2,.88); border:1px solid rgba(255,205,60,.95); border-radius:10px; pointer-events:none; opacity:0; transition:opacity .25s;
        box-shadow:0 0 36px rgba(255,190,40,.5), 0 4px 24px rgba(0,0,0,.55); }
      #ach-all-banner.on { opacity:1; }
      #ach-all-banner.replay { z-index:60; }
      #ach-all-banner.on .ach-all-title { animation:achallpop .6s cubic-bezier(.2,1.6,.4,1); }
      @keyframes achallpop { from { transform:scale(.6); } to { transform:scale(1); } }
      .ach-all-title { font-family:'Bebas Neue'; font-size:38px; letter-spacing:6px; color:#ffe27a; text-shadow:0 0 18px rgba(255,200,50,.9), 0 2px 8px rgba(0,0,0,.9); }
      .ach-all-sub { font-family:'Bebas Neue'; font-size:20px; letter-spacing:3px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); }`;
    document.head.appendChild(style);
  }

  private showAllBanner() {
    if (!this.bannerEl) return;
    this.clearBannerTimer();
    this.bannerEl.classList.remove('replay');
    this.bannerEl.classList.add('on');
    this.bannerUntil = this.game.time + 4;
  }

  private injectHint() {
    const host = document.getElementById('chips');
    if (!host) return;
    const el = document.createElement('div');
    el.id = 'ach-progress';
    el.style.display = 'none';
    host.appendChild(el);
    this.hintEl = el;
    const style = document.createElement('style');
    style.textContent = `#ach-progress { color:#ffd45a !important; letter-spacing:1px !important; opacity:.9 !important; pointer-events:none !important; white-space:nowrap !important; }
      #ach-progress.pulse { animation:achhintpulse .6s cubic-bezier(.2,1.6,.4,1); }
      #ach-progress.pulse-static { color:#ffe27a !important; text-shadow:0 0 14px rgba(255,210,80,.95), 0 0 4px rgba(255,240,180,.9); }
      @keyframes achhintpulse { 0% { transform:scale(1); text-shadow:none; } 35% { transform:scale(1.12); text-shadow:0 0 14px rgba(255,210,80,.95), 0 0 4px rgba(255,240,180,.9); } 100% { transform:scale(1); text-shadow:none; } }`;
    document.head.appendChild(style);
  }

  private updateHint(s: Record<string, number>, stunts: StuntsLike | null) {
    if (!this.hintEl) return;
    if (this.allDone || this.unlocked.size >= DEFS.length) {
      const text = `★ ALL ${DEFS.length} ACHIEVEMENTS`;
      if (text !== this.hintLast) {
        this.hintLast = text; this.hintDefId = ''; this.hintRatio = -1; this.hintShown = 0;
        this.hintEl.style.display = '';
        this.hintEl.textContent = text;
        if (!this.hintAllDonePulsed) { this.hintAllDonePulsed = true; this.pulseHint(); }
      }
      return;
    }
    let best: Def | null = null; let bestV = 0; let bestRatio = -1;
    for (const def of DEFS) {
      if (this.unlocked.has(def.id)) continue;
      let v = 0; try { v = def.value(this.counters, s, stunts); } catch { v = 0; }
      if (!Number.isFinite(v)) v = 0;
      const ratio = def.goal > 0 ? Math.min(v, def.goal) / def.goal : 0;
      if (ratio > bestRatio) { bestRatio = ratio; best = def; bestV = v; }
    }
    const shown = best ? Math.min(bestV, best.goal) : 0;
    const text = best ? `★ ${best.name} · ${(best.fmt ?? fmtInt)(shown)}/${(best.fmt ?? fmtInt)(best.goal)}${best.unit ?? ''}` : '';
    if (text === this.hintLast) return;
    const prevDefId = this.hintDefId;
    const prevRatio = this.hintRatio;
    const increased = !!best && prevDefId === best.id && shown > this.hintShown;
    const switched = !!best && prevDefId !== '' && prevDefId !== best.id && bestRatio > prevRatio;
    this.hintLast = text;
    this.hintDefId = best?.id ?? '';
    this.hintRatio = bestRatio;
    this.hintShown = shown;
    if (!text) { this.hintEl.style.display = 'none'; return; }
    this.hintEl.style.display = '';
    this.hintEl.textContent = text;
    if (increased || switched) this.pulseHint();
  }

  /** Single 0.6 s gold pulse (static glow under reduced motion), then hold steady. */
  private pulseHint() {
    if (!this.hintEl) return;
    if (this.hintPulseT !== null) window.clearTimeout(this.hintPulseT);
    this.hintEl.classList.remove('pulse', 'pulse-static');
    let reduced = false;
    try { const rm = localStorage.getItem('havocbay-reduce-motion'); reduced = !!rm && rm !== '0' && rm !== 'false'; } catch { /* storage unavailable */ }
    if (reduced) {
      this.hintEl.classList.add('pulse-static');
    } else {
      void this.hintEl.offsetWidth;
      this.hintEl.classList.add('pulse');
    }
    this.hintPulseT = window.setTimeout(() => { this.hintEl?.classList.remove('pulse', 'pulse-static'); this.hintPulseT = null; }, 600);
  }

  private injectPauseList() {
    const panel = document.getElementById('pause-panel');
    if (!panel) return;
    const wrap = document.createElement('div');
    wrap.id = 'achievements-section';
    const head = document.createElement('div');
    head.className = 'pause-sec';
    this.countEl = head;
    const list = document.createElement('div');
    list.id = 'achievements-list';
    wrap.append(head, list);
    panel.appendChild(wrap);
    this.listEl = list;
    const style = document.createElement('style');
    style.textContent = `
      #achievements-list { display:grid; grid-template-columns:1fr 1fr; gap:4px 16px; font-size:13.5px; line-height:1.5; }
      .ach-row { opacity:.45; }
      .ach-row.done { opacity:1; color:#ffe27a; }
      .ach-row span { opacity:.75; }
      .ach-row.done span { opacity:.85; color:#dff6ff; }`;
    document.head.appendChild(style);
    this.renderPauseList();
  }

  private renderPauseList() {
    if (!this.listEl || !this.countEl) return;
    this.countEl.textContent = `ACHIEVEMENTS  ${this.unlocked.size}/${DEFS.length}` +
      (this.allDone ? ' · PRESS A TO REPLAY BANNER' : '');
    this.listEl.replaceChildren();
    for (const def of DEFS) {
      const row = document.createElement('div');
      row.className = 'ach-row' + (this.unlocked.has(def.id) ? ' done' : '');
      const mark = document.createElement('b');
      mark.textContent = this.unlocked.has(def.id) ? '✓ ' : '○ ';
      const name = document.createElement('span');
      name.textContent = `${def.name} `;
      const desc = document.createElement('span');
      desc.textContent = `— ${def.desc}`;
      row.append(mark, name, desc);
      this.listEl.appendChild(row);
    }
  }

  update(dt: number) {
    if (this.bannerUntil > 0 && this.game.time >= this.bannerUntil) { this.bannerEl?.classList.remove('on'); this.bannerUntil = -1; }
    const open = !!document.getElementById('pause-menu')?.classList.contains('on');
    if (open !== this.pauseOpen) { this.pauseOpen = open; if (open) this.renderPauseList(); }
    if (this.countersDirty) {
      this.saveT += dt;
      if (this.saveT >= 5) { this.saveT = 0; this.save(); }
    }
    this.evaluate();
  }
}
