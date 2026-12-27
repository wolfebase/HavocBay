import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

/**
 * S501 [K3] Skill contracts - the phone pays for what you are good at.
 *
 * A phone-app board (game.phone.registerApp, falling back to the bc tracker
 * if the phone is absent) with 3 contracts refreshed every in-game 06:00.
 * Each contract is gated on a threshold in one of the five Skills, and is
 * measured with the same public signals Skills itself uses:
 *
 * - Driving 40: 2 km clean - distance in a vehicle over 30 km/h, reset by a
 *   hard impact on the player's own car (force / mass over 0.5, the same
 *   severity scale Damage uses).
 * - Shooting 40: 10 player hits on the bus `shot` event (the event carries
 *   no hostile/target flag, so any byPlayer hit counts, as in Skills).
 * - Stamina 50: 800 m sprinting on foot (ShiftLeft, grounded, moveSpeed > 5).
 * - Flying 30: 180 s airborne (game.flying, off the ground, y > 2).
 * - Stealth 40: one crime with no witness call - a `crime` event starts a
 *   10 s watch on game.witnesses called/dropped counters; a drop, or the
 *   window expiring with no call and no witnesses left, completes it.
 *
 * Pay runs PAY.job .. PAY.score, scaled by how far the current skill sits
 * above its threshold. One contract at a time; completing within 20 real
 * minutes pays via bus `cash`, expiry returns the contract after 10 minutes.
 * DOM only: phone rows are built on demand, the tracker writes textContent
 * at 1 Hz and only when the string changes. No draws, no meshes.
 */

type SkillName = 'driving' | 'shooting' | 'stamina' | 'flying' | 'stealth';
type Kind = SkillName;

interface Def {
  kind: Kind;
  title: string;
  blurb: string;
  threshold: number;
  target: number;
  unit: string;
}

const DEFS: Def[] = [
  { kind: 'driving', title: 'Clean Run', blurb: 'Drive 2 km without a hard hit.', threshold: 40, target: 2000, unit: 'm' },
  { kind: 'shooting', title: 'Sharpshooter', blurb: 'Land 10 hits on the street.', threshold: 40, target: 10, unit: 'hits' },
  { kind: 'stamina', title: 'Long Legs', blurb: 'Sprint 800 m on foot.', threshold: 50, target: 800, unit: 'm' },
  { kind: 'flying', title: 'Air Time', blurb: 'Stay airborne for 3 minutes.', threshold: 30, target: 180, unit: 's' },
  { kind: 'stealth', title: 'Ghost Work', blurb: 'Commit a crime with no witness call.', threshold: 40, target: 1, unit: 'crime' },
];

const REFRESH_HOUR = 6;
const EXPIRY_S = 20 * 60;
const RETURN_S = 10 * 60;
const STEALTH_WATCH_S = 10;
const NS = 'skillcontracts';
const NAMES: SkillName[] = ['driving', 'shooting', 'stamina', 'flying', 'stealth'];

interface Active {
  def: Def;
  pay: number;
  progress: number;
  startedAt: number;
  stealthWatch: number; // seconds left in the witness watch, -1 when idle
  stealthBaseDropped: number;
  stealthBaseCalled: number;
}

export class SkillContracts implements System {
  private game: Game;
  private offers: Def[] = [];
  private active: Active | null = null;
  private pendingReturn: { def: Def; at: number } | null = null;
  private done = 0;
  private prevTod: number;
  private pollT = 0;
  private tracker: HTMLDivElement | null = null;
  private trackerText = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).skillContracts = this;
    this.prevTod = game.gfx?.timeOfDay ?? 0;
    this.load();
    this.makeTracker();
    this.registerPhone();
    game.bus.on('shot', (e) => this.onShot(e));
    game.bus.on('crime', () => this.onCrime());
    game.bus.on('impact', (e) => this.onImpact(e));
    this.refresh(true);
  }

  debug() {
    return {
      active: true,
      visible: !!this.tracker && this.tracker.style.display !== 'none',
      offered: this.offers.map((d) => d.kind),
      done: this.done,
      activeContract: this.active ? this.active.def.kind : null,
      progress: this.active ? Math.round(this.active.progress) : 0,
      pay: this.active ? this.active.pay : 0,
    };
  }

  // ------------------------------------------------------------------ persistence

  private load(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      const d = prof.get(NS, 'done', 0);
      if (typeof d === 'number' && Number.isFinite(d) && d >= 0) this.done = Math.floor(d);
    } catch { /* in-memory only */ }
  }

  private save(): void {
    const prof = (this.game as any).profile;
    try { prof?.set?.(NS, 'done', this.done); } catch { /* in-memory only */ }
  }

  // ------------------------------------------------------------------ skills

  private skillValue(name: SkillName): number {
    const skills = (this.game as any).skills;
    try {
      if (skills && typeof skills.debug === 'function') {
        const v = (skills.debug() as Record<string, unknown>)[name];
        if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.min(100, Math.floor(v)));
      }
    } catch { /* fall through to the profile namespace */ }
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return 0;
    try {
      const v = prof.get('skills', name, 0);
      return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.floor(v))) : 0;
    } catch { return 0; }
  }

  private payFor(def: Def): number {
    const skill = this.skillValue(def.kind);
    const frac = Math.max(0, Math.min(1, (skill - def.threshold) / Math.max(1, 100 - def.threshold)));
    return Math.round((PAY.job + (PAY.score - PAY.job) * frac) / 10) * 10;
  }

  // ------------------------------------------------------------------ board

  private refresh(initial = false): void {
    const eligible = DEFS.filter((d) => this.skillValue(d.kind) >= d.threshold);
    const rest = DEFS.filter((d) => !eligible.includes(d));
    const shuffled = <T,>(arr: T[]): T[] => {
      const out = [...arr];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    };
    const picked = [...shuffled(eligible), ...shuffled(rest)].slice(0, 3);
    if (this.active) {
      const idx = picked.findIndex((d) => d.kind === this.active!.def.kind);
      if (idx >= 0) picked.splice(idx, 1);
    }
    this.offers = picked;
    if (!initial) this.game.hud?.toast('SKILL CONTRACTS', 'Fresh board on your phone - work a skill, get paid');
  }

  private accept(def: Def): void {
    if (this.active) {
      this.game.hud?.toast('CONTRACT RUNNING', `${this.active.def.title} is live - finish or wait it out`);
      return;
    }
    const skill = this.skillValue(def.kind);
    if (skill < def.threshold) {
      this.game.hud?.toast('SKILL TOO LOW', `${def.kind.toUpperCase()} ${skill} - reach ${def.threshold} first`);
      return;
    }
    this.offers = this.offers.filter((d) => d.kind !== def.kind);
    this.active = {
      def, pay: this.payFor(def), progress: 0,
      startedAt: this.game.time, stealthWatch: -1, stealthBaseDropped: 0, stealthBaseCalled: 0,
    };
    this.game.hud?.toast('CONTRACT ACCEPTED', `${def.title} - ${def.blurb} Pays ${this.active.pay} dollars`);
  }

  private complete(): void {
    if (!this.active) return;
    const { def, pay } = this.active;
    this.active = null;
    this.done++;
    this.save();
    this.game.bus.emit('cash', { amount: pay, reason: 'skill-contract' });
    this.game.hud?.toast('CONTRACT COMPLETE', `${def.title} paid ${pay} dollars`);
  }

  private expire(): void {
    if (!this.active) return;
    this.pendingReturn = { def: this.active.def, at: this.game.time + RETURN_S };
    this.game.hud?.toast('CONTRACT LAPSED', `${this.active.def.title} returns to the board in 10 minutes`);
    this.active = null;
  }

  // ------------------------------------------------------------------ measurement

  private onShot(e: { byPlayer: boolean; hit: boolean }): void {
    if (!this.active || this.active.def.kind !== 'shooting' || !e.byPlayer || !e.hit) return;
    this.active.progress++;
    if (this.active.progress >= this.active.def.target) this.complete();
  }

  private onCrime(): void {
    if (!this.active || this.active.def.kind !== 'stealth' || this.active.stealthWatch >= 0) return;
    const w = (this.game as any).witnesses;
    this.active.stealthWatch = STEALTH_WATCH_S;
    this.active.stealthBaseDropped = typeof w?.dropped === 'number' ? w.dropped : 0;
    this.active.stealthBaseCalled = typeof w?.called === 'number' ? w.called : 0;
  }

  private onImpact(e: { vehicle: unknown; force: number }): void {
    if (!this.active || this.active.def.kind !== 'driving') return;
    const v = this.game.player?.vehicle as any;
    if (!v || e.vehicle !== v || !v.spec || typeof v.spec.mass !== 'number') return;
    if (e.force / v.spec.mass > 0.5) {
      this.active.progress = 0;
      this.game.hud?.toast('CLEAN RUN BROKEN', 'Hard hit - the 2 km starts again');
    }
  }

  private accumulate(dt: number): void {
    if (!this.active) return;
    const p = this.game.player;
    if (!p) return;
    const def = this.active.def;
    if (def.kind === 'driving') {
      const v = p.vehicle as any;
      if (v && !v.destroyed && typeof v.speed === 'number' && typeof v.speedKmh === 'number' && v.speedKmh > 30) {
        this.active.progress += Math.abs(v.speed) * dt;
        if (this.active.progress >= def.target) this.complete();
      }
    } else if (def.kind === 'stamina') {
      if (!p.vehicle && p.grounded && this.game.input.down('ShiftLeft') && p.moveSpeed > 5) {
        this.active.progress += p.moveSpeed * dt;
        if (this.active.progress >= def.target) this.complete();
      }
    } else if (def.kind === 'flying') {
      const craft = (this.game as any).flying;
      if (craft && !craft.grounded && typeof craft.position?.y === 'number' && craft.position.y > 2) {
        this.active.progress += dt;
        if (this.active.progress >= def.target) this.complete();
      }
    }
  }

  private watchStealth(dt: number): void {
    if (!this.active || this.active.def.kind !== 'stealth' || this.active.stealthWatch < 0) return;
    const w = (this.game as any).witnesses;
    const dropped = typeof w?.dropped === 'number' ? w.dropped : 0;
    const called = typeof w?.called === 'number' ? w.called : 0;
    if (dropped > this.active.stealthBaseDropped) { this.complete(); return; }
    if (called > this.active.stealthBaseCalled) { this.active.stealthWatch = -1; return; }
    this.active.stealthWatch -= dt;
    if (this.active.stealthWatch <= 0) {
      const pending = Array.isArray(w?.witnesses) ? w.witnesses.length : 0;
      if (pending === 0) this.complete();
      else this.active.stealthWatch = -1;
    }
  }

  // ------------------------------------------------------------------ tracker / phone

  private makeTracker(): void {
    try {
      this.tracker = document.createElement('div');
      this.tracker.id = 'skill-contracts';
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

  private trackerTextFor(): string {
    if (!this.active) return '';
    const { def, pay, progress } = this.active;
    const left = Math.max(0, EXPIRY_S - (this.game.time - this.active.startedAt));
    const mins = Math.floor(left / 60);
    const secs = Math.floor(left % 60);
    let now: string;
    if (def.kind === 'driving') now = `${Math.floor(progress)} / ${def.target} m clean`;
    else if (def.kind === 'shooting') now = `${Math.floor(progress)} / ${def.target} hits`;
    else if (def.kind === 'stamina') now = `${Math.floor(progress)} / ${def.target} m sprint`;
    else if (def.kind === 'flying') now = `${Math.floor(progress / 60)}:${String(Math.floor(progress % 60)).padStart(2, '0')} / 3:00 air`;
    else if (this.active.stealthWatch >= 0) now = 'Crime unseen - watch for a call...';
    else now = 'Next crime, unseen, pays';
    return `CONTRACT: ${def.title} - ${now} - ${pay} dollars - ${mins}:${String(secs).padStart(2, '0')} left`;
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'contracts', name: 'CONTRACTS', glyph: '◆',
        bg: 'linear-gradient(135deg,#ffd45a,#ff8a3a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone board is optional; the tracker still shows live progress */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (this.active) {
      rows.push({
        t: `LIVE: ${this.active.def.title}`, c: '#ffd45a',
        s: `${this.trackerTextFor()}`,
      });
    }
    for (const def of this.offers) {
      const skill = this.skillValue(def.kind);
      const ok = skill >= def.threshold;
      rows.push({
        t: `${ok ? '◆' : '◇'} ${def.title} - ${def.kind.toUpperCase()} ${skill}/${def.threshold}`,
        s: ok ? `${def.blurb} Pays ${this.payFor(def)} dollars` : `Reach ${def.kind.toUpperCase()} ${def.threshold} to accept`,
        c: ok ? '#ffd45a' : '#888', dim: !ok,
        act: () => this.accept(def),
      });
    }
    if (this.pendingReturn) rows.push({ t: 'One contract returns soon', s: 'Lapsed contracts come back after 10 minutes', dim: true });
    if (rows.length === 0) rows.push({ t: 'Board empty', s: 'Fresh contracts at 06:00', dim: true });
    return rows;
  }

  // ------------------------------------------------------------------ frame

  update(dt: number): void {
    if (dt <= 0 || this.game.dead) return;
    this.accumulate(dt);
    this.watchStealth(dt);
    if (this.active && this.game.time - this.active.startedAt >= EXPIRY_S) this.expire();
    this.pollT += dt;
    if (this.pollT < 1) return;
    this.pollT = 0;
    const tod = this.game.gfx?.timeOfDay ?? this.prevTod;
    if (this.prevTod < REFRESH_HOUR && tod >= REFRESH_HOUR) this.refresh();
    this.prevTod = tod;
    if (this.pendingReturn && this.game.time >= this.pendingReturn.at) {
      const def = this.pendingReturn.def;
      this.pendingReturn = null;
      if (!this.offers.some((d) => d.kind === def.kind) && (!this.active || this.active.def.kind !== def.kind)) {
        this.offers.push(def);
      }
    }
    this.setTracker(this.trackerTextFor());
  }
}
