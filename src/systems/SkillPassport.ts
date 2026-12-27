import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

/**
 * S572 [K1] Skill Passport - stamps for every street you master.
 *
 * Polls the five live Skills values (driving, shooting, stamina, flying,
 * stealth; 0-100, src/systems/Skills.ts) at 1 Hz and pays the first time a
 * skill crosses 25 / 50 / 75 / 100: PAY.petty, PAY.petty, PAY.job, PAY.gig.
 * Stamps persist in localStorage (havocbay-skill-passport) and only pay
 * once, ever - re-crossing after a decay, or reloading with a high skill,
 * never re-pays. A phone app (Pulse OS) shows live bars and the next stamp
 * per skill; a fallback HUD line in the bc region always shows the total
 * and the next stamp, and an interact offer at the Driving School cabin
 * (246, -58) re-checks stamps for keyboard players.
 *
 * No 3D, no lights, no assets: DOM only, 1 Hz polling, no per-frame writes.
 * No static anchor: the passport is worldwide, so it loads with Skills and
 * never streams out from under a player mid-climb.
 */

const SKILLS = ['driving', 'shooting', 'stamina', 'flying', 'stealth'] as const;
type SkillName = (typeof SKILLS)[number];

const THRESHOLDS = [25, 50, 75, 100] as const;
const STORAGE_KEY = 'havocbay-skill-passport';
const PAD = { x: 246, z: -58 }; // Driving School cabin (src/world/DrivingSchool.ts)
const FLASH_S = 5;

function payFor(threshold: number): number {
  if (threshold >= 100) return PAY.gig;
  if (threshold >= 75) return PAY.job;
  return PAY.petty;
}

export class SkillPassport implements System {
  private game: Game;
  private stamps: Record<SkillName, boolean[]> = {
    driving: [false, false, false, false],
    shooting: [false, false, false, false],
    stamina: [false, false, false, false],
    flying: [false, false, false, false],
    stealth: [false, false, false, false],
  };
  private masterPaid = false;
  private lastSeen: Record<SkillName, number> | null = null;
  private pollAcc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private flashText = '';
  private flashUntil = -1;
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).skillPassport = this;
    this.load();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD line is a nicety; stamps still pay and toast */ }
    this.registerPhone();
  }

  // ------------------------------------------------------------ persistence

  private load(): void {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as {
        stamps?: Partial<Record<SkillName, unknown>>;
        master?: unknown;
      };
      for (const name of SKILLS) {
        const row = raw.stamps?.[name];
        if (Array.isArray(row)) {
          for (let i = 0; i < THRESHOLDS.length; i++) this.stamps[name][i] = row[i] === true;
        }
      }
      this.masterPaid = raw.master === true;
    } catch { /* first run or private mode: start blank, keep working in memory */ }
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, stamps: this.stamps, master: this.masterPaid }));
    } catch { /* storage unavailable: stamps still pay this session */ }
  }

  // ------------------------------------------------------------ queries

  private skillValue(name: SkillName): number {
    const v = (this.game as any).skills?.[name];
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
  }

  private nextThreshold(name: SkillName): number | null {
    for (let i = 0; i < THRESHOLDS.length; i++) if (!this.stamps[name][i]) return THRESHOLDS[i];
    return null;
  }

  private totalStamps(): number {
    let n = 0;
    for (const name of SKILLS) for (const got of this.stamps[name]) if (got) n++;
    return n;
  }

  private nextStamp(): { skill: SkillName; threshold: number } | null {
    let best: { skill: SkillName; threshold: number; gap: number } | null = null;
    for (const name of SKILLS) {
      const t = this.nextThreshold(name);
      if (t === null) continue;
      const gap = t - this.skillValue(name);
      if (!best || gap < best.gap) best = { skill: name, threshold: t, gap };
    }
    return best;
  }

  // ------------------------------------------------------------ stamping

  /** Crossings since the last poll pay; the first poll only seeds lastSeen. */
  private pollSkills(): void {
    if (this.disposed) return;
    const skills = (this.game as any).skills;
    if (!skills) return;
    if (!this.lastSeen) {
      this.lastSeen = {} as Record<SkillName, number>;
      for (const name of SKILLS) this.lastSeen[name] = this.skillValue(name);
      return;
    }
    const earned: { skill: SkillName; threshold: number; pay: number }[] = [];
    for (const name of SKILLS) {
      const v = this.skillValue(name);
      const prev = this.lastSeen[name];
      for (let i = 0; i < THRESHOLDS.length; i++) {
        const t = THRESHOLDS[i];
        if (!this.stamps[name][i] && v >= t && prev < t) {
          this.stamps[name][i] = true;
          earned.push({ skill: name, threshold: t, pay: payFor(t) });
        }
      }
      this.lastSeen[name] = v;
    }
    if (earned.length === 0) return;
    let totalPay = 0;
    for (const e of earned) {
      totalPay += e.pay;
      this.game.bus.emit('cash', { amount: e.pay, reason: `Skill stamp ${e.skill} ${e.threshold}` });
    }
    if (!this.masterPaid && this.totalStamps() >= SKILLS.length * THRESHOLDS.length) {
      this.masterPaid = true;
      totalPay += PAY.score;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'Skill passport complete' });
    }
    this.save();
    const names = earned.map((e) => `${e.skill.toUpperCase()} ${e.threshold}`).join(' · ');
    const all = this.masterPaid && this.totalStamps() >= SKILLS.length * THRESHOLDS.length;
    this.game.hud.toast(all ? 'MASTER OF ALL STREETS' : 'SKILL STAMP', `${names} - +${totalPay} dollars`);
    this.flashText = `STAMP ${names} - +${totalPay} dollars  ·  ${this.totalStamps()}/${SKILLS.length * THRESHOLDS.length} stamps`;
    this.flashUntil = this.game.time + FLASH_S;
    try {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
        volume: 0.5, position: this.game.player.position.clone(),
      });
    } catch { /* sound is optional */ }
  }

  /** Pad re-check: resync crossings, then report total + next stamp. */
  private checkStamps(): void {
    if (this.disposed) return;
    this.pollSkills();
    const next = this.nextStamp();
    const line = next
      ? `PASSPORT ${this.totalStamps()}/${SKILLS.length * THRESHOLDS.length} · NEXT ${next.skill.toUpperCase()} ${next.threshold} (+${payFor(next.threshold)})`
      : `PASSPORT ${SKILLS.length * THRESHOLDS.length}/${SKILLS.length * THRESHOLDS.length} · MASTER OF ALL STREETS`;
    this.flashText = line;
    this.flashUntil = this.game.time + FLASH_S;
    this.game.hud.toast('SKILL PASSPORT', line);
  }

  // ------------------------------------------------------------ phone app

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'passport', name: 'PASSPORT', glyph: '★', bg: 'linear-gradient(135deg,#ffd45a,#ff8a3a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone app is optional; HUD line + pad offer still work */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.disposed) return [{ t: 'Passport closed', dim: true }];
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    rows.push({
      t: `SKILL PASSPORT ${this.totalStamps()}/${SKILLS.length * THRESHOLDS.length}`,
      s: 'Earn a stamp at 25, 50, 75 and 100 in every skill', c: '#ffd45a',
    });
    for (const name of SKILLS) {
      const v = Math.round(this.skillValue(name));
      const dots = this.stamps[name].map((g) => (g ? '●' : '○')).join(' ');
      const next = this.nextThreshold(name);
      const filled = Math.round(v / 5);
      const bar = '■'.repeat(filled) + '□'.repeat(20 - filled);
      rows.push({
        t: `${name.toUpperCase()} ${v}/100 ${dots}`,
        s: next === null ? `${bar}  MASTERED` : `${bar}  next ${next} (+${payFor(next)} dollars)`,
        c: next === null ? '#8dff9a' : '#ffd45a',
        act: () => {
          this.flashText = `${name.toUpperCase()} ${v}/100 · stamps ${dots}${next !== null ? ` · next ${next} (+${payFor(next)} dollars)` : ' · MASTERED'}`;
          this.flashUntil = this.game.time + FLASH_S;
          this.game.hud.toast(name.toUpperCase(), this.flashText);
          (this.game as any).waypoint = { x: PAD.x, z: PAD.z };
        },
      });
    }
    rows.push({
      t: 'Driving School pad', s: `${PAD.x}, ${PAD.z} - re-check stamps in person`,
      act: () => { (this.game as any).waypoint = { x: PAD.x, z: PAD.z }; this.game.hud.toast('GPS SET', 'Driving School cabin'); },
    });
    return rows;
  }

  // ------------------------------------------------------------ frame

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const p = this.game.player;
    if (p && !this.game.dead && !p.vehicle) {
      const dx = p.position.x - PAD.x, dz = p.position.z - PAD.z;
      if (dx * dx + dz * dz < 25) {
        (this.game as any).interact?.offer({
          id: 'skill-passport', x: PAD.x, y: 1, z: PAD.z, r: 5, priority: 3,
          label: `Check Skill Passport - ${this.totalStamps()}/${SKILLS.length * THRESHOLDS.length} stamps`,
          act: () => this.checkStamps(),
        });
      }
    }
    this.pollAcc += dt;
    if (this.pollAcc < 1) return;
    this.pollAcc = 0;
    this.pollSkills();
    this.refreshHud();
  }

  private refreshHud(): void {
    if (!this.hud) return;
    const line = this.game.time < this.flashUntil ? this.flashText : this.summaryLine();
    if (line === this.lastHud) return;
    this.lastHud = line;
    this.hud.textContent = line;
    this.hud.style.display = line ? '' : 'none';
  }

  private summaryLine(): string {
    if (this.totalStamps() >= SKILLS.length * THRESHOLDS.length) {
      return `PASSPORT ${SKILLS.length * THRESHOLDS.length}/${SKILLS.length * THRESHOLDS.length} · MASTER OF ALL STREETS`;
    }
    const next = this.nextStamp();
    return next
      ? `PASSPORT ${this.totalStamps()}/${SKILLS.length * THRESHOLDS.length} · NEXT ${next.skill.toUpperCase()} ${next.threshold} (+${payFor(next.threshold)} dollars)`
      : `PASSPORT ${this.totalStamps()}/${SKILLS.length * THRESHOLDS.length}`;
  }

  debug() {
    return {
      active: !this.disposed,
      visible: !!this.hud && this.hud.style.display !== 'none' && this.lastHud.length > 0,
      stamps: this.totalStamps(),
      total: SKILLS.length * THRESHOLDS.length,
      driving: this.skillValue('driving'),
      shooting: this.skillValue('shooting'),
      stamina: this.skillValue('stamina'),
      flying: this.skillValue('flying'),
      stealth: this.skillValue('stealth'),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).skillPassport;
  }
}
