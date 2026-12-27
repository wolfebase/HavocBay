import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

/**
 * S524 [K4] Skill decay and comeback quests - use it or lose it.
 *
 * Extends game.skills only, never edits it. Skills has no gain events, so
 * last-used is inferred at 1 Hz by watching for increases in the five
 * 0..100 values (falling back to the `skills` profile namespace), and
 * persisted in the `skilldecay` profile namespace. Once per in-game day at
 * 06:00 each skill not used in the last 24 in-game hours loses 1 point,
 * down to a floor of 20; a toast fires only when a decay drops a skill
 * below a rank threshold (25 / 50 / 75 / 100, as in SkillRanks).
 *
 * The lowest decayed skill gets one comeback quest on the phone Jobs-style
 * board (game.phone.registerApp, falling back to a bc tracker): repeat its
 * core action - drive 1 km, land 5 hits, sprint 400 m, stay airborne
 * 90 s, or one crime with no witness call - within 20 real minutes for
 * PAY.job, restoring the skill to its pre-decay value. Zero draws; the
 * only DOM is the phone rows (built on demand) and a 1 Hz tracker.
 */

type SkillName = 'driving' | 'shooting' | 'stamina' | 'flying' | 'stealth';
const NAMES: SkillName[] = ['driving', 'shooting', 'stamina', 'flying', 'stealth'];
const NS = 'skilldecay';
const DECAY_HOUR = 6;
const FLOOR = 20;
const QUEST_SECONDS = 20 * 60;
const STEALTH_WATCH_S = 10;
const THRESHOLDS = [25, 50, 75, 100];

interface QuestDef {
  kind: SkillName;
  title: string;
  target: number;
  unit: string;
}

const QUESTS: Record<SkillName, QuestDef> = {
  driving: { kind: 'driving', title: 'Drive 1 km', target: 1000, unit: 'm' },
  shooting: { kind: 'shooting', title: 'Land 5 hits', target: 5, unit: 'hits' },
  stamina: { kind: 'stamina', title: 'Sprint 400 m', target: 400, unit: 'm' },
  flying: { kind: 'flying', title: 'Stay airborne 90 s', target: 90, unit: 's' },
  stealth: { kind: 'stealth', title: 'One crime, unseen', target: 1, unit: 'crime' },
};

interface Quest {
  def: QuestDef;
  startedAt: number;
  progress: number;
  preDecay: number;
  stealthWatch: number;
  stealthBaseDropped: number;
  stealthBaseCalled: number;
}

export class SkillDecay implements System {
  private game: Game;
  private day = 0;
  private lastTod = 0;
  private prevTod: number;
  private lastUsed: Record<string, number> = {};
  private preDecay: Record<string, number> = {};
  private decayed: Record<string, boolean> = {};
  private snapshot: Record<string, number> = {};
  private quest: Quest | null = null;
  private pollT = 0;
  private lastDecayDay = -1;
  private tracker: HTMLDivElement | null = null;
  private trackerText = '';
  private trackerUntil = 0;
  private lastProgressKey = '';
  private lastTrackerRender = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).skillDecay = this;
    this.prevTod = game.gfx?.timeOfDay ?? 0;
    this.lastTod = this.prevTod;
    this.load();
    this.makeTracker();
    this.registerPhone();
    game.bus.on('shot', (e) => this.onShot(e));
    game.bus.on('crime', () => this.onCrime());
  }

  debug() {
    return {
      active: true,
      visible: !!this.tracker && this.tracker.style.display !== 'none',
      decayed: NAMES.filter((n) => this.decayed[n]).length,
      lowest: this.lowestDecayed(),
      quest: this.quest ? this.quest.def.kind : null,
    };
  }

  // ------------------------------------------------------------ persistence

  private load(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      const d = prof.get(NS, 'state', null) as Record<string, unknown> | null;
      if (!d || typeof d !== 'object') return;
      if (typeof d.day === 'number' && Number.isFinite(d.day)) this.day = Math.floor(d.day);
      for (const key of ['lastUsed', 'preDecay'] as const) {
        const src = d[key];
        if (src && typeof src === 'object' && !Array.isArray(src)) {
          for (const n of NAMES) {
            const v = (src as Record<string, unknown>)[n];
            if (typeof v === 'number' && Number.isFinite(v)) this[key][n] = Math.floor(v);
          }
        }
      }
      if (d.decayed && typeof d.decayed === 'object' && !Array.isArray(d.decayed)) {
        for (const n of NAMES) if ((d.decayed as Record<string, unknown>)[n] === true) this.decayed[n] = true;
      }
    } catch { /* in-memory only */ }
  }

  private save(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.set !== 'function') return;
    try {
      prof.set(NS, 'state', { day: this.day, lastUsed: { ...this.lastUsed }, preDecay: { ...this.preDecay }, decayed: { ...this.decayed } });
    } catch { /* in-memory only */ }
  }

  // ------------------------------------------------------------ skills

  private skillValue(name: SkillName): number {
    const skills = (this.game as any).skills;
    try {
      if (skills && typeof skills.debug === 'function') {
        const v = (skills.debug() as Record<string, unknown>)[name];
        if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.min(100, Math.floor(v)));
      }
      if (skills && typeof skills[name] === 'number') {
        const v = skills[name] as number;
        if (Number.isFinite(v)) return Math.max(0, Math.min(100, Math.floor(v)));
      }
    } catch { /* fall through to the profile namespace */ }
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return this.snapshot[name] ?? 0;
    try {
      const v = prof.get('skills', name, this.snapshot[name] ?? 0);
      return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.floor(v))) : 0;
    } catch { return this.snapshot[name] ?? 0; }
  }

  /** Set a skill on the live Skills system and mirror it to its profile ns. */
  private setSkill(name: SkillName, value: number): void {
    const next = Math.max(0, Math.min(100, Math.floor(value)));
    const skills = (this.game as any).skills;
    try { if (skills) skills[name] = next; } catch { /* Skills shape changed: profile mirror still applies */ }
    const prof = (this.game as any).profile;
    try { prof?.set?.('skills', name, next); } catch { /* storage unavailable */ }
    this.snapshot[name] = next;
  }

  private lowestDecayed(): SkillName | null {
    let best: SkillName | null = null;
    let bestVal = Infinity;
    for (const n of NAMES) {
      if (!this.decayed[n]) continue;
      const v = this.skillValue(n);
      if (v < bestVal) { bestVal = v; best = n; }
    }
    return best;
  }

  private watchUse(): void {
    for (const n of NAMES) {
      const v = this.skillValue(n);
      const prev = this.snapshot[n];
      if (typeof prev === 'number' && v > prev) {
        // A gain: used today. Keep any pre-decay snapshot for a live quest.
        this.lastUsed[n] = this.day;
        this.save();
      }
      if (typeof prev !== 'number') {
        this.snapshot[n] = v;
        if (typeof this.lastUsed[n] !== 'number') { this.lastUsed[n] = this.day; this.save(); }
      }
    }
  }

  // ------------------------------------------------------------ decay

  private dailyDecay(): void {
    if (this.lastDecayDay === this.day) return; // clock jumps can re-cross 06:00
    this.lastDecayDay = this.day;
    let changed = false;
    for (const n of NAMES) {
      const used = this.lastUsed[n] ?? this.day;
      if (used >= this.day - 1) continue; // used today or yesterday: still fresh
      const cur = this.skillValue(n);
      if (cur <= FLOOR) continue;
      if (typeof this.preDecay[n] !== 'number') this.preDecay[n] = cur;
      this.decayed[n] = true;
      const next = cur - 1;
      this.setSkill(n, next);
      changed = true;
      const crossed = THRESHOLDS.some((t) => cur >= t && next < t);
      if (crossed) this.game.hud?.toast(`${n.toUpperCase()} SKILL FADING`, `${n} ${cur} to ${next} - unused for a day. Comeback quest on your phone`);
    }
    if (changed) {
      this.save();
      if (!this.quest) this.offerQuest();
    }
  }

  private offerQuest(): void {
    const n = this.lowestDecayed();
    if (!n) return;
    const pre = this.preDecay[n];
    if (typeof pre !== 'number' || pre <= this.skillValue(n)) {
      if (typeof pre === 'number') { delete this.preDecay[n]; delete this.decayed[n]; this.save(); }
      return;
    }
    this.quest = {
      def: QUESTS[n], startedAt: this.game.time, progress: 0, preDecay: pre,
      stealthWatch: -1, stealthBaseDropped: 0, stealthBaseCalled: 0,
    };
    this.trackerUntil = this.game.time + 8;
    this.lastProgressKey = this.progressKey(this.quest);
    this.lastTrackerRender = '';
    this.game.hud?.toast('COMEBACK QUEST', `${QUESTS[n].title} - restore ${n} to ${pre} for ${PAY.job} dollars`);
  }

  // ------------------------------------------------------------ quest signals

  private onShot(e: { byPlayer: boolean; hit: boolean }): void {
    if (!this.quest || this.quest.def.kind !== 'shooting' || !e.byPlayer || !e.hit) return;
    this.quest.progress++;
    if (this.quest.progress >= this.quest.def.target) this.completeQuest();
  }

  private onCrime(): void {
    if (!this.quest || this.quest.def.kind !== 'stealth' || this.quest.stealthWatch >= 0) return;
    const w = (this.game as any).witnesses;
    this.quest.stealthWatch = STEALTH_WATCH_S;
    this.quest.stealthBaseDropped = typeof w?.dropped === 'number' ? w.dropped : 0;
    this.quest.stealthBaseCalled = typeof w?.called === 'number' ? w.called : 0;
  }

  private accumulate(dt: number): void {
    if (!this.quest) return;
    const p = this.game.player;
    if (!p) return;
    const q = this.quest;
    if (q.def.kind === 'driving') {
      const v = p.vehicle as any;
      if (v && !v.destroyed && typeof v.speed === 'number' && typeof v.speedKmh === 'number' && v.speedKmh > 30) {
        q.progress += Math.abs(v.speed) * dt;
      }
    } else if (q.def.kind === 'stamina') {
      if (!p.vehicle && p.grounded && this.game.input.down('ShiftLeft') && p.moveSpeed > 5) q.progress += p.moveSpeed * dt;
    } else if (q.def.kind === 'flying') {
      const craft = (this.game as any).flying;
      if (craft && !craft.grounded && typeof craft.position?.y === 'number' && craft.position.y > 2) q.progress += dt;
    }
    if (q.progress >= q.def.target) this.completeQuest();
  }

  private watchStealth(dt: number): void {
    if (!this.quest || this.quest.def.kind !== 'stealth' || this.quest.stealthWatch < 0) return;
    const q = this.quest;
    const w = (this.game as any).witnesses;
    const dropped = typeof w?.dropped === 'number' ? w.dropped : 0;
    const called = typeof w?.called === 'number' ? w.called : 0;
    if (dropped > q.stealthBaseDropped) { this.completeQuest(); return; }
    if (called > q.stealthBaseCalled) { q.stealthWatch = -1; return; }
    q.stealthWatch -= dt;
    if (q.stealthWatch <= 0) {
      const pending = Array.isArray(w?.witnesses) ? w.witnesses.length : 0;
      if (pending === 0) this.completeQuest();
      else q.stealthWatch = -1;
    }
  }

  private completeQuest(): void {
    if (!this.quest) return;
    const { def, preDecay } = this.quest;
    this.quest = null;
    this.setSkill(def.kind, Math.max(this.skillValue(def.kind), preDecay));
    delete this.preDecay[def.kind];
    delete this.decayed[def.kind];
    this.lastUsed[def.kind] = this.day;
    this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'skill-decay-comeback' });
    this.game.hud?.toast('SKILL RESTORED', `${def.kind.toUpperCase()} back to ${preDecay} - paid ${PAY.job} dollars`);
  }

  private expireQuest(): void {
    if (!this.quest) return;
    this.quest = null;
    this.game.hud?.toast('COMEBACK LAPSED', 'The quest cools off - use the skill again to stop the fade');
  }

  // ------------------------------------------------------------ phone / tracker

  private makeTracker(): void {
    try {
      this.tracker = document.createElement('div');
      this.tracker.id = 'skill-decay';
      this.tracker.style.cssText = 'pointer-events:none;font:12px/1.5 ui-monospace,monospace;color:#ffd45a;'
        + 'background:rgba(8,10,16,.72);border:1px solid rgba(255,212,90,.45);border-radius:8px;padding:6px 10px;display:none';
      const host = (this.game as any).hud?.region?.('bc');
      (host ?? document.getElementById('ui') ?? document.body).appendChild(this.tracker);
    } catch { /* tracker is a nicety; the phone board still works */ }
  }

  private setTracker(text: string): void {
    if (!this.tracker) return;
    if (text === '') {
      if (this.tracker.style.display !== 'none') this.tracker.style.display = 'none';
      this.trackerText = '';
      return;
    }
    if (text !== this.trackerText) {
      this.trackerText = text;
      this.tracker.textContent = text;
    }
    if (this.tracker.style.display === 'none') this.tracker.style.display = 'block';
  }

  private progressKey(q: Quest): string {
    return `${Math.floor(q.progress)}:${q.def.kind === 'stealth' ? (q.stealthWatch >= 0 ? 1 : 0) : 0}`;
  }

  private refreshTracker(): void {
    if (!this.quest) {
      if (this.lastTrackerRender !== '') {
        this.lastTrackerRender = '';
        this.setTracker('');
      }
      return;
    }
    const key = this.progressKey(this.quest);
    if (key !== this.lastProgressKey) {
      this.lastProgressKey = key;
      this.trackerUntil = this.game.time + 5;
    }
    const left = Math.max(0, QUEST_SECONDS - (this.game.time - this.quest.startedAt));
    const visible = this.game.time <= this.trackerUntil;
    const renderKey = `${visible ? 1 : 0}:${key}:${visible && left <= 60 ? Math.ceil(left) : ''}`;
    if (renderKey === this.lastTrackerRender) return;
    this.lastTrackerRender = renderKey;
    this.setTracker(this.trackerTextFor());
  }

  private trackerTextFor(forPhone = false): string {
    if (!this.quest) return '';
    if (!forPhone && this.game.time > this.trackerUntil) return '';
    const { def, progress } = this.quest;
    const left = Math.max(0, QUEST_SECONDS - (this.game.time - this.quest.startedAt));
    let body: string;
    if (def.kind === 'stealth') {
      body = def.title;
    } else {
      const base = def.title.replace(/\s+\d+\s*(?:km|hits|m|s)$/, '');
      body = `${base} ${Math.floor(progress)} / ${def.target} ${def.unit}`;
    }
    let text = `COMEBACK - ${body}`;
    if (forPhone) text += ` - ${PAY.job} dollars`;
    if (left <= 60 && left > 0) text += ` - ${Math.ceil(left)}s left`;
    return text;
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'skilldecay', name: 'SKILL DECAY', glyph: '◐',
        bg: 'linear-gradient(135deg,#ffd45a,#ff8a3a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone board is optional */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    for (const n of NAMES) {
      const v = this.skillValue(n);
      const fading = !!this.decayed[n];
      rows.push({
        t: `${n.toUpperCase()} ${v}${fading ? ' - FADING' : ''}`,
        s: fading ? `Unused for a day. Floor ${FLOOR}.` : `Last used day ${this.lastUsed[n] ?? this.day}`,
        c: fading ? '#ff8a3a' : '#ffd45a', dim: !fading,
      });
    }
    if (this.quest) {
      rows.push({ t: `LIVE: ${this.quest.def.title}`, c: '#ffd45a', s: this.trackerTextFor(true) });
    } else {
      const lowest = this.lowestDecayed();
      rows.push({
        t: lowest ? `Start comeback: ${QUESTS[lowest].title}` : 'No decayed skills',
        s: lowest ? `Restores ${lowest} to ${this.preDecay[lowest] ?? 0} for ${PAY.job} dollars` : 'Use all five skills daily to stay sharp',
        c: lowest ? '#ffd45a' : '#888', dim: !lowest,
        act: lowest ? () => this.offerQuest() : undefined,
      });
    }
    return rows;
  }

  // ------------------------------------------------------------ frame

  update(dt: number): void {
    if (dt <= 0 || this.game.dead) return;
    const tod = this.game.gfx?.timeOfDay ?? this.prevTod;
    if (this.lastTod > tod + 12) { this.day++; this.save(); } // clock wrapped past midnight
    this.lastTod = tod;
    if (this.prevTod < DECAY_HOUR && tod >= DECAY_HOUR) this.dailyDecay();
    this.prevTod = tod;
    this.accumulate(dt);
    this.watchStealth(dt);
    if (this.quest && this.game.time - this.quest.startedAt >= QUEST_SECONDS) this.expireQuest();
    this.refreshTracker();
    this.pollT += dt;
    if (this.pollT < 1) return;
    this.pollT = 0;
    this.watchUse();
  }
}
