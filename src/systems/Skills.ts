import type { Game, System } from '../core/Game';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';

/**
 * S440 [K1] Skills - five 0..100 skills, persisted in the `skills` profile
 * namespace (Profile, S414). Zero draw calls: counters only, sampled at
 * 5 Hz, plus a skill overlay (desktop hold, SKILLS phone app on phones).
 * Effects use only hooks that really exist:
 *
 * - Driving: Vehicle.fixedUpdate reads `(v as any).powerScale` (Vehicle.ts);
 *   Skills re-applies 1 + 0.0004 * driving (+4% at 100) to the player's car
 *   only while it still holds the value Skills last wrote (or 1), so
 *   Damage's 0.6 black-smoke cut and ModShop/Garage tunings are never
 *   clobbered. Near-misses are read from Stunts.bestByTrick() (public).
 * - Shooting: exposes `recoilScale = 1 - 0.003 * shooting` and mirrors it
 *   onto `(game as any).weapons.recoilScale` for Weapons to adopt.
 * - Stamina: sprint distance is counted and Player.velocity is post-scaled
 *   gently (1 + 0.15 * 0.001 * stamina per frame, hard-capped) while
 *   sprinting on foot; the physics lerp absorbs most of it, so the gain
 *   stays modest instead of compounding.
 * - Flying: counts time aboard a craft while it is off the ground.
 * - Stealth: Witnesses has no `onDropped` hook, so Skills polls the public
 *   `witnesses.dropped` counter; each drop is a crime that ended with no
 *   call. Exposes `witnessDelayScale = 1 + 0.02 * floor(stealth / 10)`.
 *
 * Counters that do not exist yet (Stunts events, Witnesses.onDropped) are
 * polled through their public counters instead of inventing bus events.
 */

const NAMES = ['driving', 'shooting', 'stamina', 'flying', 'stealth'] as const;
type SkillName = (typeof NAMES)[number];

const DRIVE_SPEED_KMH = 60;
const DRIVE_M_PER_LEVEL = 2000;
const SHOTS_PER_LEVEL = 10;
const SPRINT_M_PER_LEVEL = 400;
const FLY_S_PER_LEVEL = 60;
const MAX_SKILL = 100;
const TICK = 0.2; // 5 Hz sampling
const STUNT_POLL = 0.5;
const SAVE_MIN_GAP = 1;

export class Skills implements System {
  driving = 0;
  shooting = 0;
  stamina = 0;
  flying = 0;
  stealth = 0;
  /** For Weapons / future adopters: recoil multiplier from shooting. */
  recoilScale = 1;
  /** For Witnesses to adopt: witness call-delay multiplier from stealth. */
  witnessDelayScale = 1;

  private game: Game;
  private driveProgress = 0;
  private shotProgress = 0;
  private sprintProgress = 0;
  private flyProgress = 0;
  private tickT = 0;
  private stuntT = 0;
  private saveT = 0;
  private lastToastT = -99;
  private lastNearMissCount = -1;
  private lastDropped = 0;
  private powerVehicle: unknown = null;
  private powerApplied = 1;
  private root: HTMLDivElement | null = null;
  private panelT = 0;
  private wasK = false;
  private phoneOpen = false;
  private anyChanged = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).skills = this;
    this.load();
    this.recomputeEffects();
    game.bus.on('shot', (e) => {
      if (!e.byPlayer || !e.hit) return;
      this.shotProgress += 1;
      if (this.shotProgress >= SHOTS_PER_LEVEL) {
        this.shotProgress -= SHOTS_PER_LEVEL;
        this.award('shooting', 1);
      }
    });
    try {
      this.root = document.createElement('div');
      this.root.id = 'skills';
      this.root.style.cssText = 'position:absolute;left:14px;top:86px;pointer-events:none;z-index:40;'
        + 'font:12px/1.7 ui-monospace,monospace;color:#ffd45a;background:rgba(8,10,16,.72);'
        + 'border:1px solid rgba(255,212,90,.45);border-radius:8px;padding:8px 12px;display:none;min-width:170px';
      const host = (game as any).hud?.region?.('tl');
      (host ?? document.getElementById('ui') ?? document.body).appendChild(this.root);
      this.renderPanel();
    } catch { /* overlay is a nicety, skills still work without it */ }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'skills', name: 'SKILLS', glyph: 'S', bg: '#5f4a1d',
        rows: () => [
          { t: 'My five skills', s: `Driving ${this.driving} · Shooting ${this.shooting} · Stamina ${this.stamina} · Flying ${this.flying} · Stealth ${this.stealth}`, c: '#ffd45a' },
          { t: 'See all five', s: this.phoneOpen ? 'Showing now - tap to close' : 'Show the skill panel', act: () => this.togglePhonePanel() },
        ],
      });
    } catch { /* phone optional */ }
  }

  /** Phone path for the skill overlay: no keyboard key, so the SKILLS app toggles it. */
  private togglePhonePanel(): void {
    this.phoneOpen = !this.phoneOpen;
    if (!this.root) return;
    this.root.style.display = this.phoneOpen ? 'block' : 'none';
    if (this.phoneOpen) this.renderPanel();
  }

  debug() {
    return {
      active: true,
      visible: !!this.root && this.root.style.display !== 'none',
      driving: this.driving,
      shooting: this.shooting,
      stamina: this.stamina,
      flying: this.flying,
      stealth: this.stealth,
    };
  }

  // ------------------------------------------------------------ persistence

  private load(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      for (const name of NAMES) {
        const v = prof.get('skills', name, 0);
        if (typeof v === 'number' && Number.isFinite(v)) (this as any)[name] = Math.max(0, Math.min(MAX_SKILL, Math.floor(v)));
      }
    } catch { /* storage unavailable: start at zero, keep working in memory */ }
  }

  private save(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.set !== 'function') return;
    try {
      for (const name of NAMES) prof.set('skills', name, (this as any)[name]);
    } catch { /* ignore */ }
    this.saveT = 0;
  }

  // ------------------------------------------------------------ accounting

  /** Whole-level gains only, so progress is stored as exact skill points. */
  private award(name: SkillName, whole: number): void {
    if (whole <= 0) return;
    const cur = (this as any)[name] as number;
    const next = Math.min(MAX_SKILL, cur + whole);
    if (next === cur) return;
    (this as any)[name] = next;
    this.anyChanged = true;
    if (this.game.time - this.lastToastT >= 10) {
      this.lastToastT = this.game.time;
      this.game.hud?.toast(`${name.toUpperCase()} ${cur} → ${next}`, `Skill up - ${IS_TOUCH ? 'open the SKILLS phone app to see all five' : keyHint('K', true) + ' to see all five'}`);
    }
  }

  private recomputeEffects(): void {
    this.recoilScale = 1 - 0.003 * this.shooting;
    this.witnessDelayScale = 1 + 0.02 * Math.floor(this.stealth / 10);
    const weapons = (this.game as any).weapons;
    if (weapons) { try { weapons.recoilScale = this.recoilScale; } catch { /* Weapons has no field yet */ } }
  }

  // ------------------------------------------------------------ sampling

  update(dt: number): void {
    if (dt <= 0 || this.game.dead) return;
    const p = this.game.player;
    if (!p) return;

    // Stamina velocity post-scale (runs after physics each frame).
    if (!p.vehicle && p.grounded && this.game.input.down('ShiftLeft') && p.moveSpeed > 5) {
      const f = 1 + 0.15 * 0.001 * this.stamina;
      p.velocity.x *= f;
      p.velocity.z *= f;
      const sp = Math.hypot(p.velocity.x, p.velocity.z);
      if (sp > 11) { const k = 11 / sp; p.velocity.x *= k; p.velocity.z *= k; }
    }

    this.tickT += dt;
    if (this.tickT < TICK) return;
    const elapsed = this.tickT;
    this.tickT = 0;
    this.saveT += elapsed;

    // Driving: distance above 60 km/h.
    const pv = p.vehicle;
    if (pv && !pv.destroyed && pv.speedKmh > DRIVE_SPEED_KMH) {
      this.driveProgress += Math.abs(pv.speed) * elapsed;
      if (this.driveProgress >= DRIVE_M_PER_LEVEL) {
        const levels = Math.floor(this.driveProgress / DRIVE_M_PER_LEVEL);
        this.driveProgress -= levels * DRIVE_M_PER_LEVEL;
        this.award('driving', levels);
      }
    }
    this.applyDrivingPower(pv);

    // Stamina: sprint distance on foot.
    if (!pv && p.grounded && this.game.input.down('ShiftLeft') && p.moveSpeed > 5) {
      this.sprintProgress += p.moveSpeed * elapsed;
      if (this.sprintProgress >= SPRINT_M_PER_LEVEL) {
        const levels = Math.floor(this.sprintProgress / SPRINT_M_PER_LEVEL);
        this.sprintProgress -= levels * SPRINT_M_PER_LEVEL;
        this.award('stamina', levels);
      }
    }

    // Flying: airborne in a plane or heli (game.flying is set by both).
    const craft = (this.game as any).flying;
    if (craft && !craft.grounded && typeof craft.position?.y === 'number' && craft.position.y > 2) {
      this.flyProgress += elapsed;
      if (this.flyProgress >= FLY_S_PER_LEVEL) {
        this.flyProgress -= FLY_S_PER_LEVEL;
        this.award('flying', 1);
      }
    }

    // Stealth: a witness drop with no call.
    const dropped = (this.game as any).witnesses?.dropped;
    if (typeof dropped === 'number' && dropped > this.lastDropped) {
      const gained = dropped - this.lastDropped;
      this.lastDropped = dropped;
      this.award('stealth', gained);
    } else if (typeof dropped === 'number') {
      this.lastDropped = dropped;
    }

    // Near-misses, via Stunts' public bestByTrick() at a slower cadence.
    this.stuntT += elapsed;
    if (this.stuntT >= STUNT_POLL) {
      this.stuntT = 0;
      this.pollNearMisses();
    }

    if (this.anyChanged) {
      this.anyChanged = false;
      this.recomputeEffects();
      if (this.saveT >= SAVE_MIN_GAP) this.save();
    }

    this.updatePanel(elapsed);
  }

  private pollNearMisses(): void {
    const stunts = (this.game as any).stunts;
    if (!stunts || typeof stunts.bestByTrick !== 'function') return;
    try {
      const rows = stunts.bestByTrick() as { name: string; count: number }[];
      const row = rows.find((r) => r.name === 'NEAR MISS');
      const count = row?.count ?? 0;
      if (this.lastNearMissCount >= 0 && count > this.lastNearMissCount) {
        this.award('driving', (count - this.lastNearMissCount) * 2);
      }
      this.lastNearMissCount = count;
    } catch { /* Stunts shape changed: driving still earns from distance */ }
  }

  private applyDrivingPower(pv: unknown): void {
    if (!pv || (pv as any).destroyed) { this.powerVehicle = null; this.powerApplied = 1; return; }
    if (this.powerVehicle !== pv) { this.powerVehicle = pv; this.powerApplied = 1; }
    const current = (pv as any).powerScale ?? 1;
    const want = 1 + 0.0004 * this.driving;
    // Only touch a car that still holds 1 or the value we last wrote; leave
    // Damage (0.6), ModShop and Garage tunings alone.
    if (Math.abs(current - 1) < 0.005 || Math.abs(current - this.powerApplied) < 0.005) {
      if (Math.abs(want - current) > 0.0005) {
        (pv as any).powerScale = want;
        this.powerApplied = want;
      }
    }
  }

  // ------------------------------------------------------------ overlay

  private updatePanel(dt: number): void {
    if (!this.root) return;
    if (IS_TOUCH) {
      if (!this.phoneOpen) { this.root.style.display = 'none'; return; }
      this.root.style.display = 'block';
      this.panelT += dt;
      if (this.panelT >= 0.25) { this.panelT = 0; this.renderPanel(); }
      return;
    }
    const down = this.game.input.down('KeyK');
    if (down && !this.wasK) { this.root.style.display = 'block'; this.renderPanel(); }
    if (!down && this.wasK) this.root.style.display = 'none';
    this.wasK = down;
    if (!down) return;
    this.panelT += dt;
    if (this.panelT >= 0.25) { this.panelT = 0; this.renderPanel(); }
  }

  private renderPanel(): void {
    if (!this.root) return;
    const bars = NAMES.map((n) => {
      const v = (this as any)[n] as number;
      const pct = Math.round(v);
      return `<div>${n.toUpperCase().padEnd(9, ' ')} ${String(pct).padStart(3, ' ')} <span style="color:#8dff9a">${'█'.repeat(Math.round(v / 5))}${'░'.repeat(20 - Math.round(v / 5))}</span></div>`;
    }).join('');
    this.root.innerHTML = `<div style="color:#fff;font-weight:bold;letter-spacing:1px">SKILLS</div>${bars}<div style="opacity:.65">recoil x${this.recoilScale.toFixed(3)} · power +${(0.0004 * this.driving * 100).toFixed(1)}% · witness delay x${this.witnessDelayScale.toFixed(2)}</div>`;
  }
}
