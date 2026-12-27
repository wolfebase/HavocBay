import type { Game, System } from '../core/Game';

/**
 * S480 [K2] Skill ranks - mastery tiers that pay in the world.
 *
 * Reads the five 0..100 skills from Skills.debug() (falling back to the
 * `skills` profile namespace when that system is absent) at 1 Hz and never
 * touches their gain rates. At 25 / 50 / 75 / 100 each skill earns a rank
 * (Apprentice / Pro / Ace / Legend) and one concrete perk:
 *
 * - Driving 50: handbrake turn kick +15% (extra torque impulse on the
 *   handbrake rising edge, the same inertia math HandlingAssist uses).
 * - Shooting 75: recoil x0.9 on top of Skills' own recoilScale.
 * - Stamina 50: sprint speed capped at 8.45 m/s (+3% over the 8.2 base)
 *   instead of Skills' looser cap, applied after Skills' post-scale.
 * - Flying 75: landing cushion - vertical body velocity clamped to -8 m/s
 *   on the airborne -> grounded transition and on vehicle impacts.
 * - Stealth 50: witness call timers already running get a one-time x1.1
 *   stretch (WeakSet-guarded, so a timer is never scaled twice).
 *
 * Rank-ups toast once per 10 s (queued, not dropped) and the announced
 * tiers are persisted in the `skillranks` profile namespace. A rank strip
 * appears beside the hold-K skills panel. Counters only: no draws.
 */

const NAMES = ['driving', 'shooting', 'stamina', 'flying', 'stealth'] as const;
type SkillName = (typeof NAMES)[number];
const THRESHOLDS = [25, 50, 75, 100];
const RANK_NAMES = ['', 'Apprentice', 'Pro', 'Ace', 'Legend'];
const POLL = 1;
const TOAST_GAP = 10;
const SPRINT_CAP = 8.45; // 8.2 * 1.03

export class SkillRanks implements System {
  private game: Game;
  private values: Record<SkillName, number> = { driving: 0, shooting: 0, stamina: 0, flying: 0, stealth: 0 };
  private announced: Record<string, number> = {};
  private pollT = 0;
  private lastToastT = -99;
  private pendingToasts: string[] = [];
  private root: HTMLDivElement | null = null;
  private panelT = 0;
  private wasK = false;
  private prevHandbrake = false;
  private prevVehicle: unknown = null;
  private prevGrounded = true;
  private prevVspeed = 0;
  private stretched = new WeakSet<object>();
  /** Effective recoil multiplier after the Shooting 75 perk. */
  recoilScale = 1;

  constructor(game: Game) {
    this.game = game;
    (game as any).skillRanks = this;
    this.loadAnnounced();
    try {
      this.root = document.createElement('div');
      this.root.id = 'skill-ranks';
      this.root.style.cssText = 'position:absolute;left:14px;top:170px;pointer-events:none;z-index:40;'
        + 'font:12px/1.7 ui-monospace,monospace;color:#ffd45a;background:rgba(8,10,16,.72);'
        + 'border:1px solid rgba(255,212,90,.45);border-radius:8px;padding:8px 12px;display:none;min-width:190px';
      const host = (game as any).hud?.region?.('tl');
      (host ?? document.getElementById('ui') ?? document.body).appendChild(this.root);
    } catch { /* panel is a nicety; perks still apply without it */ }
    game.bus.on('impact', (e) => this.onImpact(e));
  }

  debug() {
    return {
      active: true,
      visible: !!this.root && this.root.style.display !== 'none',
      driving: this.values.driving,
      shooting: this.values.shooting,
      stamina: this.values.stamina,
      flying: this.values.flying,
      stealth: this.values.stealth,
      ranks: Object.fromEntries(NAMES.map((n) => [n, RANK_NAMES[this.tierOf(n)]])),
    };
  }

  // ------------------------------------------------------------------ ranks

  private tierOf(name: SkillName): number {
    const v = this.values[name];
    let tier = 0;
    for (let i = 0; i < THRESHOLDS.length; i++) if (v >= THRESHOLDS[i]) tier = i + 1;
    return tier;
  }

  private readSkills(): void {
    const skills = (this.game as any).skills;
    try {
      if (skills && typeof skills.debug === 'function') {
        const d = skills.debug() as Record<string, unknown>;
        for (const n of NAMES) if (typeof d[n] === 'number') this.values[n] = Math.max(0, Math.min(100, Math.floor(d[n])));
        return;
      }
    } catch { /* fall through to the profile namespace */ }
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      for (const n of NAMES) {
        const v = prof.get('skills', n, this.values[n]);
        if (typeof v === 'number' && Number.isFinite(v)) this.values[n] = Math.max(0, Math.min(100, Math.floor(v)));
      }
    } catch { /* storage unavailable: keep last known values */ }
  }

  private loadAnnounced(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      const saved = prof.get('skillranks', 'announced', {});
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const n of NAMES) {
          const v = (saved as Record<string, unknown>)[n];
          if (typeof v === 'number' && v >= 0 && v <= 4) this.announced[n] = Math.floor(v);
        }
      }
    } catch { /* start with no announcements recorded */ }
  }

  private saveAnnounced(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.set !== 'function') return;
    try { prof.set('skillranks', 'announced', { ...this.announced }); } catch { /* in-memory only */ }
  }

  private poll(): void {
    this.readSkills();
    let changed = false;
    for (const n of NAMES) {
      const tier = this.tierOf(n);
      const seen = this.announced[n] ?? 0;
      if (tier > seen) {
        this.announced[n] = tier;
        changed = true;
        this.pendingToasts.push(`${n.toUpperCase()} ${RANK_NAMES[tier].toUpperCase()} - rank ${tier} of 4`);
      }
    }
    if (changed) this.saveAnnounced();
    this.applyPerks();
  }

  private applyPerks(): void {
    const skills = (this.game as any).skills;
    const base = typeof skills?.recoilScale === 'number' ? skills.recoilScale : 1 - 0.003 * this.values.shooting;
    this.recoilScale = this.tierOf('shooting') >= 3 ? base * 0.9 : base;
    const weapons = (this.game as any).weapons;
    if (weapons) { try { weapons.recoilScale = this.recoilScale; } catch { /* Weapons has no field yet */ } }
    if (this.tierOf('stealth') >= 2) {
      const witnesses = (this.game as any).witnesses;
      if (witnesses) {
        try { witnesses.delayScale = 1.1; } catch { /* read-only witness object */ }
        if (Array.isArray(witnesses.witnesses)) {
          for (const w of witnesses.witnesses) {
            if (w && typeof w.t === 'number' && !this.stretched.has(w)) {
              this.stretched.add(w);
              w.t *= 1.1;
              if (typeof w.delay === 'number') w.delay *= 1.1;
            }
          }
        }
      }
    }
  }

  // ------------------------------------------------------------------ perks

  fixedUpdate(dt: number): void {
    void dt;
    if (this.game.dead) return;
    const p = this.game.player;
    if (!p) return;
    this.handbrakeBoost(p);
    this.flyingCushion();
  }

  private handbrakeBoost(p: Game['player']): void {
    const v = p.vehicle as any;
    if (!v || v.destroyed || (this.game as any).autopilot?.active) {
      this.prevVehicle = v ?? null; this.prevHandbrake = false; return;
    }
    if (this.prevVehicle !== v) { this.prevVehicle = v; this.prevHandbrake = false; }
    const hb = !!v.input?.handbrake;
    const rising = hb && !this.prevHandbrake;
    this.prevHandbrake = hb;
    if (!rising || this.tierOf('driving') < 2 || Math.abs(v.speed ?? 0) < 8) return;
    const steer = v.input.steer ?? 0;
    if (steer === 0 || !v.spec || typeof v.spec.mass !== 'number') return;
    try {
      if (typeof v.ctrl?.wheelIsInContact === 'function') {
        let grounded = 0;
        for (let i = 0; i < 4; i++) if (v.ctrl.wheelIsInContact(i)) grounded++;
        if (grounded < 2) return;
      }
      const { mass, hx, hy, hz } = v.spec;
      const iy = (mass / 3) * (hy * hy + hz * hz) * 2.6;
      // 15% of HandlingAssist's 0.35 handbrake kick.
      v.body.applyTorqueImpulse({ x: 0, y: iy * -Math.sign(steer) * 0.35 * 0.15, z: 0 }, true);
    } catch { /* body gone: skip this kick */ }
  }

  private flyingCushion(): void {
    const craft: any = (this.game as any).planes?.flying ?? (this.game as any).flying ?? null;
    if (!craft || typeof craft.grounded !== 'boolean') { this.prevGrounded = true; return; }
    const grounded = !!craft.grounded;
    if (!this.prevGrounded && grounded && this.tierOf('flying') >= 3
      && typeof this.prevVspeed === 'number' && this.prevVspeed < -8 && craft.body?.setLinvel) {
      try {
        const lv = craft.body.linvel();
        craft.body.setLinvel({ x: lv.x, y: -8, z: lv.z }, true);
      } catch { /* body gone */ }
    }
    this.prevGrounded = grounded;
    if (typeof craft.vspeed === 'number') this.prevVspeed = craft.vspeed;
  }

  private onImpact(e: { vehicle?: unknown; force?: number }): void {
    if (this.tierOf('flying') < 3) return;
    const v = this.game.player?.vehicle as any;
    if (!v || e.vehicle !== v || !v.body?.linvel || !v.body?.setLinvel) return;
    try {
      const lv = v.body.linvel();
      if (lv.y < -8) v.body.setLinvel({ x: lv.x, y: -8, z: lv.z }, true);
    } catch { /* body gone */ }
  }

  // ------------------------------------------------------------------ frame

  update(dt: number): void {
    if (dt <= 0 || this.game.dead) return;
    // Stamina 50: cap sprint at +3% (after Skills' post-scale, which runs first).
    const p = this.game.player;
    if (p && !p.vehicle && p.grounded && this.tierOf('stamina') >= 2
      && this.game.input.down('ShiftLeft') && p.moveSpeed > 5) {
      const sp = Math.hypot(p.velocity.x, p.velocity.z);
      if (sp > SPRINT_CAP) { const k = SPRINT_CAP / sp; p.velocity.x *= k; p.velocity.z *= k; }
    }
    this.pollT += dt;
    if (this.pollT >= POLL) { this.pollT = 0; this.poll(); }
    this.flushToast();
    this.updatePanel(dt);
  }

  private flushToast(): void {
    if (this.pendingToasts.length === 0) return;
    if (this.game.time - this.lastToastT < TOAST_GAP) return;
    this.lastToastT = this.game.time;
    this.game.hud?.toast(`${this.pendingToasts.shift()}`, 'Skill rank perk unlocked');
  }

  private updatePanel(dt: number): void {
    if (!this.root) return;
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
    const perk = (n: SkillName): string => {
      const t = this.tierOf(n);
      if (n === 'driving') return t >= 2 ? 'handbrake +15%' : '';
      if (n === 'shooting') return t >= 3 ? 'recoil x0.90' : '';
      if (n === 'stamina') return t >= 2 ? 'sprint +3%' : '';
      if (n === 'flying') return t >= 3 ? 'landing cushion' : '';
      return t >= 2 ? 'witness delay +10%' : '';
    };
    const rows = NAMES.map((n) => {
      const rank = RANK_NAMES[this.tierOf(n)] || '-';
      const tag = perk(n) ? ` <span style="color:#9dff8a">${perk(n)}</span>` : '';
      return `<div>${n.toUpperCase().padEnd(9, ' ')} ${String(this.values[n]).padStart(3, ' ')} <span style="color:#fff">${rank}</span>${tag}</div>`;
    }).join('');
    this.root.innerHTML = `<div style="color:#fff;font-weight:bold;letter-spacing:1px">SKILL RANKS</div>${rows}`;
  }
}
