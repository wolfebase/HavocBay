import type { Game, System } from '../core/Game';

/**
 * S635 [K1] Skill Bonuses - what you practise pays.
 *
 * At 80+ each of the five Skills (src/systems/Skills.ts, public fields
 * driving / shooting / stamina / flying / stealth) earns a real perk:
 *
 * - Driving: +10% on stunt payouts. Hooked on the `cash` bus event, only
 *   for positive amounts whose reason contains 'stunt' (Stunts pays
 *   'stunt combo'). The bonus is paid as a second `cash` event whose reason
 *   deliberately does NOT contain 'stunt', so it can never re-trigger.
 * - Shooting: witness heat gain halved. Witnesses stores the refunded heat
 *   on each live witness as `pending` and applies `pending * 0.8` when a
 *   call lands, so halving `pending` (once per witness, tracked with a
 *   flag on the witness object) halves the heat that actually arrives.
 * - Flying: +5% boat / plane rental speed. Toast + HUD only, plus a
 *   public `rentalSpeedScale()` for rental features to adopt; no vehicle
 *   edits (the item forbids them).
 * - Stamina: hold-to-work times x0.8. Interact exposes no hold-scale flag
 *   (its holds live in private arrays), so this sets the adoptable flag
 *   `(game as any).interact.holdScale = 0.8` and toasts; Interact can
 *   adopt it without a second pass. No functional hold change today.
 * - Stealth: 10% bribe discount. WitnessBribes.price() reads no discount
 *   hook, so the discount is paid back through the `cash` event: a
 *   negative 'witness bribe' payment gets a +10% refund event. The net
 *   price the player pays is exactly 90%.
 *
 * Skills are read at 1 Hz (never per frame). Unlocks toast once per
 * rising edge. HUD: one deduped line in game.hud.region('tr') listing
 * only the bonuses currently active. debug() returns active / visible.
 */
const NAMES = ['driving', 'shooting', 'stamina', 'flying', 'stealth'] as const;
type SkillName = (typeof NAMES)[number];
const THRESHOLD = 80;
const POLL = 1;

export class SkillBonuses implements System {
  /** Effective witness-heat multiplier for adopters (0.5 at shooting 80+). */
  witnessHeatScale = 1;
  /** Effective hold-to-work multiplier for adopters (0.8 at stamina 80+). */
  holdTimeScale = 1;
  /** Effective bribe price multiplier for adopters (0.9 at stealth 80+). */
  bribeMult = 1;

  private game: Game;
  private values: Record<SkillName, number> = { driving: 0, shooting: 0, stamina: 0, flying: 0, stealth: 0 };
  private active: Record<SkillName, boolean> = { driving: false, shooting: false, stamina: false, flying: false, stealth: false };
  private pollT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private payingBonus = false;
  private stuntBonuses = 0;
  private lastBonus = 0;
  private bribeDiscounts = 0;
  private interactFlagSet = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).skillBonuses = this;
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 14px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:right;line-height:1.5';
      this.game.hud.region('tr').appendChild(this.hud);
    } catch { this.hud = null; }
    game.bus.on('cash', (e) => this.onCash(e));
    this.readSkills();
    this.applyBonuses(true);
  }

  debug() {
    return {
      active: NAMES.some((n) => this.active[n]),
      visible: this.lastHud !== '',
      driving: this.values.driving,
      shooting: this.values.shooting,
      stamina: this.values.stamina,
      flying: this.values.flying,
      stealth: this.values.stealth,
      bonuses: { ...this.active },
      stuntBonuses: this.stuntBonuses,
      lastBonus: this.lastBonus,
      bribeDiscounts: this.bribeDiscounts,
      witnessHeatScale: this.witnessHeatScale,
      holdTimeScale: this.holdTimeScale,
      bribeMult: this.bribeMult,
    };
  }

  /** Boat / plane rental speed multiplier for adopters. */
  rentalSpeedScale(): number { return this.active.flying ? 1.05 : 1; }

  /** Bribe price for `base` after the stealth discount (0.9 at stealth 80+). */
  bribePrice(base: number): number { return Math.round(base * this.bribeMult); }

  // ------------------------------------------------------------ skills read

  private readSkills(): void {
    const skills = (this.game as any).skills;
    let read = false;
    if (skills) {
      for (const n of NAMES) {
        const v = skills[n];
        if (typeof v === 'number' && Number.isFinite(v)) { this.values[n] = Math.max(0, Math.min(100, Math.floor(v))); read = true; }
      }
      if (!read && typeof skills.debug === 'function') {
        try {
          const d = skills.debug() as Record<string, unknown>;
          for (const n of NAMES) if (typeof d[n] === 'number') this.values[n] = Math.max(0, Math.min(100, Math.floor(d[n] as number)));
          read = true;
        } catch { /* fall through to the profile namespace */ }
      }
    }
    if (read) return;
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      for (const n of NAMES) {
        const v = prof.get('skills', n, this.values[n]);
        if (typeof v === 'number' && Number.isFinite(v)) this.values[n] = Math.max(0, Math.min(100, Math.floor(v)));
      }
    } catch { /* storage unavailable: keep last known values */ }
  }

  // ------------------------------------------------------------ bonuses

  private applyBonuses(first: boolean): void {
    const next: Record<SkillName, boolean> = { driving: false, shooting: false, stamina: false, flying: false, stealth: false };
    for (const n of NAMES) next[n] = this.values[n] >= THRESHOLD;
    // Shooting: halve / restore pending heat on live witnesses.
    if (next.shooting !== this.active.shooting || !first) this.syncWitnessHeat(next.shooting);
    this.active = next;
    this.witnessHeatScale = next.shooting ? 0.5 : 1;
    this.holdTimeScale = next.stamina ? 0.8 : 1;
    this.bribeMult = next.stealth ? 0.9 : 1;
    // Stamina: publish the adoptable flag on interact (it ignores it today).
    const interact = (this.game as any).interact;
    if (interact) {
      try {
        interact.holdScale = this.holdTimeScale;
        this.interactFlagSet = true;
      } catch { /* read-only interact object */ }
    }
    for (const n of NAMES) {
      if (!first && next[n] && !this.wasActive[n]) this.unlockToast(n);
    }
    this.wasActive = { ...next };
    this.renderHud();
  }

  private wasActive: Record<SkillName, boolean> = { driving: false, shooting: false, stamina: false, flying: false, stealth: false };

  private unlockToast(n: SkillName): void {
    const line =
      n === 'driving' ? ['STUNT MASTER', 'Stunt payouts +10%']
      : n === 'shooting' ? ['SHARPSHOOTER', 'Witness heat gain halved']
      : n === 'stamina' ? ['ENDURANCE', 'Hold-to-work times -20%']
      : n === 'flying' ? ['ACE PILOT', 'Boat / plane rental speed +5%']
      : ['GHOST', 'Bribes 10% cheaper'];
    try { this.game.hud?.toast(line[0], line[1]); } catch { /* HUD nicety */ }
  }

  // Shooting: halve pending heat once per witness; restore if it lapses.
  private syncWitnessHeat(on: boolean): void {
    const list = (this.game as any).witnesses?.witnesses;
    if (!Array.isArray(list)) return;
    for (const w of list as any[]) {
      if (!w || typeof w.pending !== 'number') continue;
      const halved = w.__sbHalved === true;
      if (on && !halved) {
        w.__sbOrigPending = w.pending;
        w.pending = w.pending * 0.5;
        w.__sbHalved = true;
      } else if (!on && halved) {
        // Only restore a pending we halved untouched; an intimidate
        // doubling in between changed the value, so leave it alone.
        if (Math.abs(w.pending - (w.__sbOrigPending ?? -1) * 0.5) < 0.001) w.pending = w.__sbOrigPending;
        w.__sbHalved = false;
        w.__sbOrigPending = undefined;
      }
    }
  }

  // ------------------------------------------------------------ cash hooks

  private onCash(e: { amount: number; reason: string }): void {
    if (this.disposed || this.payingBonus || typeof e.amount !== 'number') return;
    if (this.active.driving && e.amount > 0 && typeof e.reason === 'string' && e.reason.toLowerCase().includes('stunt')) {
      const bonus = Math.round(e.amount * 0.1);
      if (bonus <= 0) return;
      this.payingBonus = true;
      try {
        // Reason deliberately avoids 'stunt' so this never re-triggers.
        this.game.bus.emit('cash', { amount: bonus, reason: 'driving master bonus' });
      } catch { /* bonus is a nicety */ }
      this.payingBonus = false;
      this.stuntBonuses++;
      this.lastBonus = bonus;
      try { this.game.hud?.toast('DRIVING MASTER', `+${bonus} dollars stunt bonus (+10%)`); } catch { /* HUD nicety */ }
      return;
    }
    if (this.active.stealth && e.amount < 0 && e.reason === 'witness bribe') {
      const refund = Math.round(-e.amount * 0.1);
      if (refund <= 0) return;
      this.payingBonus = true;
      try { this.game.bus.emit('cash', { amount: refund, reason: 'stealth bribe discount' }); } catch { /* discount is a nicety */ }
      this.payingBonus = false;
      this.bribeDiscounts++;
      try { this.game.hud?.toast('GHOST', `Bribe discount - ${refund} dollars back`); } catch { /* HUD nicety */ }
    }
  }

  // ------------------------------------------------------------ HUD / frame

  private renderHud(): void {
    const parts: string[] = [];
    if (this.active.driving) parts.push('DRIVING 80+ - stunts +10%');
    if (this.active.shooting) parts.push('SHOOTING 80+ - witness heat halved');
    if (this.active.flying) parts.push('FLYING 80+ - rentals +5% speed');
    if (this.active.stamina) parts.push('STAMINA 80+ - hold-to-work -20%');
    if (this.active.stealth) parts.push('STEALTH 80+ - bribes -10%');
    const s = parts.length ? `SKILL BONUSES\n${parts.join('\n')}` : '';
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (dt <= 0 || this.disposed) return;
    this.pollT += dt;
    if (this.pollT < POLL) return;
    this.pollT = 0;
    this.readSkills();
    this.applyBonuses(false);
  }

  dispose() {
    this.disposed = true;
    if (this.interactFlagSet) {
      try { (this.game as any).interact.holdScale = 1; } catch { /* interact gone */ }
    }
    this.syncWitnessHeat(false);
    this.lastHud = '';
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).skillBonuses;
  }
}
