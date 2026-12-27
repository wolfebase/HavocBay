/**
 * S502 [B3] - Business staff: hire, pay, keep the front running.
 *
 * Extends the owned fronts from Businesses ([B1]) and BusinessUpgrades ([B2])
 * with no new venue and no draws: each owned front can hire 0-3 abstract
 * staff (no NPCs, no meshes) from an `interact` offer at the door. Every
 * staff member raises that front's daily income by 12% and lowers its raid
 * chance by 1 point, stacking with the [B2] tiers and never below 0.
 * Hiring costs PAY.job up front; wages of PAY.job per staff member are then
 * deducted from the front's stash once at 06:00, before the staff income
 * bonus is credited. If the stash cannot cover the wages, one staff member
 * walks out (repeated while still short) and that day's income drops.
 *
 * Staff state lives in the game.profile `business-staff` namespace. As with
 * [B2], Businesses owns the money and the raid roll, so this system reads
 * its live state defensively through (game as any).businesses and exposes
 * raidChance(id) combining the base chance, [B2] tiers and staff. The
 * `STAFF n/3` chip for the OWNED sign is returned by signData(id) only -
 * the sign meshes themselves stay untouched.
 */
import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

interface FrontDef {
  id: string;
  name: string;
  match: string[];
  cx: number;
  cz: number;
  dx: number;
  dz: number;
  income: number;
}

const NS = 'business-staff';
const MAX_STAFF = 3;
const WAGE = PAY.job;
const INCOME_BONUS = 0.12;
const RAID_CUT = 0.01;
const BASE_RAID_CHANCE = 0.12;
const STASH_DAYS = 3;
const OFFER_R = 4.5;

// Door / income fallbacks, mirroring the room docs used by Businesses.
const FALLBACK: FrontDef[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', match: ['laundromat'], cx: -142, cz: 101, dx: -142, dz: 93, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', match: ['car wash', 'carwash', 'respray'], cx: 88.4, cz: 41, dx: 88.4, dz: 41, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', match: ['arcade'], cx: 123, cz: -123, dx: 115, dz: -123, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', match: ['strike', 'bowling'], cx: -123, cz: 123, dx: -123, dz: 131, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', match: ['rialto', 'cinema'], cx: 205, cz: -41, dx: 205, dz: -33, income: 1650 },
  { id: 'club', name: 'Club Marea', match: ['club marea', 'marea'], cx: -128, cz: 1918, dx: -141, dz: 1918, income: 1700 },
];

export class BusinessStaff implements System {
  private game: Game;
  private defs: FrontDef[] = FALLBACK.map((d) => ({ ...d, match: [...d.match] }));
  private staff = new Map<string, number>();
  private ownedIds = new Set<string>();
  private stashes = new Map<string, number>();
  private liveOwned = false;
  private prevTod: number;
  private snapTimer = 1.5;
  private lastOffer = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).businessStaff = this;
    this.prevTod = game.gfx.timeOfDay;
    this.load();
  }

  // ------------------------------------------------------------------ state
  private load(): void {
    try {
      const d = (this.game as any).profile?.get(NS, 'staff', {}) as Record<string, number> | undefined;
      if (d && typeof d === 'object') {
        for (const [k, v] of Object.entries(d)) {
          if (Number.isFinite(v) && v >= 1) this.staff.set(k, Math.min(MAX_STAFF, Math.floor(v)));
        }
      }
    } catch { /* profile optional: start unstaffed */ }
  }

  private save(): void {
    try {
      const out: Record<string, number> = {};
      for (const [k, v] of this.staff) if (v > 0) out[k] = v;
      (this.game as any).profile?.set?.(NS, 'staff', out);
    } catch { /* keep playing */ }
  }

  private biz(): any { return (this.game as any).businesses; }

  private count(id: string): number { return this.staff.get(id) ?? 0; }

  /** Daily income multiplier for a front from its staff alone. */
  incomeMultiplier(id: string): number { return 1 + INCOME_BONUS * this.count(id); }

  /** Daily raid chance for a front, stacking staff cuts with [B2] tiers. */
  raidChance(id: string): number {
    let cut = RAID_CUT * this.count(id);
    try {
      const up = (this.game as any).businessUpgrades;
      if (typeof up?.raidChance === 'function') {
        // [B2] already includes the base chance and tier cuts; layer staff on.
        cut = (BASE_RAID_CHANCE - up.raidChance(id)) + RAID_CUT * this.count(id);
        return Math.max(0, up.raidChance(id) - RAID_CUT * this.count(id));
      }
    } catch { /* fall back to the base chance minus staff cuts */ }
    return Math.max(0, BASE_RAID_CHANCE - cut);
  }

  /** Chip text shown on the OWNED sign data for a front. */
  signData(id: string): string { return `STAFF ${this.count(id)}/${MAX_STAFF}`; }

  /** Wages owed by every staffed front, for the next 06:00 run. */
  wagesDueTotal(): number {
    let total = 0;
    for (const [id, n] of this.staff) if (this.ownedIds.has(id)) total += n * WAGE;
    return total;
  }

  // ------------------------------------------------------- live snapshot
  private refreshSnapshot(): void {
    const b = this.biz();
    try {
      const defs = b?.defs as FrontDef[] | undefined;
      if (Array.isArray(defs)) {
        for (const d of defs) {
          const mine = this.defs.find((x) => x.id === d.id);
          if (mine && typeof d.dx === 'number' && typeof d.dz === 'number') {
            mine.dx = d.dx; mine.dz = d.dz;
            if (typeof d.income === 'number' && d.income > 0) mine.income = d.income;
          }
        }
      }
    } catch { /* fall back to room-document doors */ }
    this.ownedIds.clear();
    this.stashes.clear();
    this.liveOwned = false;
    try {
      const owned = b?.owned as Map<string, { stash: number }> | undefined;
      if (owned && typeof owned.has === 'function') {
        this.liveOwned = true;
        for (const [id, st] of owned) {
          this.ownedIds.add(id);
          this.stashes.set(id, typeof st?.stash === 'number' ? st.stash : 0);
        }
        // Staff only make sense on fronts the player still owns.
        for (const id of [...this.staff.keys()]) if (!this.ownedIds.has(id)) this.staff.delete(id);
        return;
      }
    } catch { /* profile fallback below */ }
    try {
      const raw = (this.game as any).profile?.get('business', 'owned', {}) as Record<string, { stash?: number }> | undefined;
      if (raw && typeof raw === 'object') {
        for (const [id, st] of Object.entries(raw)) {
          if (st && typeof st.stash === 'number') { this.ownedIds.add(id); this.stashes.set(id, st.stash); }
        }
      }
    } catch { /* no owned fronts known */ }
  }

  private stashOf(id: string): number {
    try {
      const st = this.biz()?.owned?.get?.(id) as { stash: number } | undefined;
      if (st && typeof st.stash === 'number') return st.stash;
    } catch { /* snapshot below */ }
    return this.stashes.get(id) ?? 0;
  }

  private setStash(id: string, next: number): boolean {
    try {
      const st = this.biz()?.owned?.get?.(id) as { stash: number } | undefined;
      if (st) { st.stash = Math.max(0, Math.floor(next)); this.stashes.set(id, st.stash); return true; }
    } catch { /* snapshot only */ }
    this.stashes.set(id, Math.max(0, Math.floor(next)));
    return false;
  }

  private persistStashes(): void {
    try {
      if (typeof this.biz()?.save === 'function') { this.biz().save(); return; }
    } catch { /* nothing to persist through */ }
  }

  // ------------------------------------------------------------- venues
  private resolveVenues(): void {
    const list = (this.game as any).venues?.list?.() as Array<{ name: string; cx: number; cz: number }> | undefined;
    if (!list || !list.length) return;
    for (const def of this.defs) {
      if (def.id === 'carwash' && !def.match.some((m) => list.some((v) => v.name.toLowerCase().includes(m)))) continue;
      const hit = list.find((v) => def.match.some((m) => v.name.toLowerCase().includes(m)));
      if (hit && (hit.cx !== def.cx || hit.cz !== def.cz)) {
        const ox = def.dx - def.cx, oz = def.dz - def.cz;
        def.cx = hit.cx; def.cz = hit.cz; def.dx = hit.cx + ox; def.dz = hit.cz + oz;
      }
    }
  }

  // ------------------------------------------------------------------ daily
  /** 06:00 run: pay wages from the stash first, then credit the staff bonus. */
  private dailyPayroll(): void {
    this.refreshSnapshot();
    let changed = false;
    for (const def of this.defs) {
      if (!this.ownedIds.has(def.id)) continue;
      let n = this.count(def.id);
      if (n <= 0) continue;
      // Wages before the staff bonus: a short stash sheds staff one at a time.
      let stash = this.stashOf(def.id);
      let walked = 0;
      while (n > 0 && stash < n * WAGE) { n--; walked++; stash = this.stashOf(def.id); }
      if (walked > 0) {
        this.staff.set(def.id, n);
        this.game.hud.toast('STAFF WALKED OUT', `${def.name} - stash could not cover wages, ${walked} staff left`);
        changed = true;
      }
      if (n > 0) stash -= n * WAGE;
      // Staff income bonus (12% each) on the base daily income.
      const bonus = Math.round(def.income * INCOME_BONUS * n);
      let mult = this.incomeMultiplier(def.id);
      try {
        const up = (this.game as any).businessUpgrades;
        if (typeof up?.incomeMultiplier === 'function') mult *= up.incomeMultiplier(def.id);
      } catch { /* staff-only multiplier */ }
      const cap = Math.round(def.income * STASH_DAYS * mult);
      const next = Math.min(cap, stash + bonus);
      if (next !== stash || walked > 0) {
        if (this.setStash(def.id, next)) changed = true;
        else changed = changed || walked > 0;
      }
      if (n > 0) this.game.hud.toast('STAFF PAID', `${def.name} - ${n} staff paid ${n * WAGE} dollars, +${bonus} dollars income`);
    }
    if (changed) this.save();
    this.persistStashes();
  }

  // ------------------------------------------------------------------ hire
  hire(id: string): boolean {
    const def = this.defs.find((d) => d.id === id);
    if (!def || !this.ownedIds.has(id)) return false;
    if (this.count(id) >= MAX_STAFF) {
      this.game.hud.toast('FULL CREW', `${def.name} already has ${MAX_STAFF} staff`);
      return false;
    }
    const p = this.game.player;
    if (p.cash < WAGE) {
      this.game.hud.toast('NOT ENOUGH CASH', `Hiring at ${def.name} costs ${WAGE} dollars - you have ${Math.floor(p.cash)}`);
      return false;
    }
    this.game.bus.emit('cash', { amount: -WAGE, reason: `business-staff:${id}` });
    this.staff.set(id, this.count(id) + 1);
    this.save();
    this.game.hud.toast('STAFF HIRED', `${def.name} - ${this.signData(id)}, +12% income, raid chance ${(this.raidChance(id) * 100).toFixed(0)}%`);
    return true;
  }

  fire(id: string): boolean {
    const def = this.defs.find((d) => d.id === id);
    if (!def || this.count(id) <= 0) return false;
    this.staff.set(id, this.count(id) - 1);
    this.save();
    this.game.hud.toast('STAFF LET GO', `${def.name} - ${this.signData(id)}`);
    return true;
  }

  private onDoor(def: FrontDef): void {
    const n = this.count(def.id);
    if (n < MAX_STAFF) this.hire(def.id);
    else this.fire(def.id);
  }

  // ---------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    // Forward 06:00 crossing only, matching Businesses so clock jumps don't farm.
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) this.dailyPayroll();
    this.prevTod = tod;

    this.snapTimer -= dt;
    if (this.snapTimer <= 0) { this.snapTimer = 1.5; this.refreshSnapshot(); this.resolveVenues(); }

    const p = this.game.player;
    if (!p) return;
    this.lastOffer = '';
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    for (const def of this.defs) {
      if (!this.ownedIds.has(def.id)) continue;
      const dx = p.position.x - def.dx, dz = p.position.z - def.dz;
      if (dx * dx + dz * dz > OFFER_R * OFFER_R) continue;
      const n = this.count(def.id);
      // Priority 4: collect (5) and upgrade (6) offers win while they apply.
      this.lastOffer = def.id;
      interact.offer({ id: `business-staff-${def.id}`, x: def.dx, y: 0, z: def.dz, r: OFFER_R, priority: 4,
        label: n < MAX_STAFF
          ? `HIRE STAFF - ${def.name.toUpperCase()} - ${WAGE} dollars (${this.signData(def.id)}, +12% income each)`
          : `LAY OFF STAFF - ${def.name.toUpperCase()} - ${this.signData(def.id)}`,
        act: () => this.onDoor(def) });
    }
  }

  debug() {
    let staffed = 0;
    for (const [id, n] of this.staff) if (this.ownedIds.has(id)) staffed += n;
    return {
      active: true,
      visible: this.ownedIds.size > 0,
      owned: this.ownedIds.size,
      staffed,
      wagesDue: this.wagesDueTotal(),
      offer: this.lastOffer,
      live: this.liveOwned,
      fronts: this.defs.length,
    };
  }
}
