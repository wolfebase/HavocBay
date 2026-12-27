/**
 * S481 [B2] - Business upgrades and harder raids.
 *
 * Extends the owned fronts from Businesses ([B1]) with no new venues and no
 * draws: three upgrade tiers per front (Equipment, Staff, Neon), each raising
 * daily income by 15 percent and lowering the raid chance by 2 percent.
 * Prices are PAY.score x tier (halved after a successful raid defence).
 *
 * Businesses owns the money and the raids, so this system reads its live
 * state through defensive (game as any).businesses access (defs / owned /
 * raid / actors) and falls back to the `business` profile namespace plus the
 * room-document door coordinates when those fields are unavailable. The
 * 06:00 income bonus is credited into the front's stash right after
 * Businesses pays its base day, and tier-3 raids get extra gunmen added to
 * the running raid so rival crews scale to 8-12 instead of 6-10.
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

const NS = 'business-upgrades';
const TIER_NAMES = ['Equipment', 'Staff', 'Neon'];
const INCOME_BONUS = 0.15;
const RAID_CUT = 0.02;
const BASE_RAID_CHANCE = 0.12;
const MAX_TIER = 3;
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

export class BusinessUpgrades implements System {
  private game: Game;
  private defs: FrontDef[] = FALLBACK.map((d) => ({ ...d, match: [...d.match] }));
  private tiers = new Map<string, number>();
  private discounts = new Set<string>();
  private ownedIds = new Set<string>();
  private stashes = new Map<string, number>();
  private prevTod: number;
  private snapTimer = 1.5;
  private raidTimer = 0.5;
  private raidId = '';
  private raidStashAtStart = 0;
  private lastOffer = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).businessUpgrades = this;
    this.prevTod = game.gfx.timeOfDay;
    this.load();
  }

  // ------------------------------------------------------------------ state
  private load(): void {
    try {
      const t = (this.game as any).profile?.get(NS, 'tiers', {}) as Record<string, number> | undefined;
      if (t && typeof t === 'object') {
        for (const [k, v] of Object.entries(t)) {
          if (Number.isFinite(v) && v >= 1 && v <= MAX_TIER) this.tiers.set(k, Math.floor(v));
        }
      }
      const d = (this.game as any).profile?.get(NS, 'discounts', []) as string[] | undefined;
      if (Array.isArray(d)) for (const k of d) if (typeof k === 'string') this.discounts.add(k);
    } catch { /* profile optional: start with bare fronts */ }
  }

  private save(): void {
    try {
      const out: Record<string, number> = {};
      for (const [k, v] of this.tiers) out[k] = v;
      (this.game as any).profile?.set?.(NS, 'tiers', out);
      (this.game as any).profile?.set?.(NS, 'discounts', [...this.discounts]);
    } catch { /* keep playing */ }
  }

  private biz(): any { return (this.game as any).businesses; }

  private tier(id: string): number { return this.tiers.get(id) ?? 0; }

  /** Daily income multiplier for a front at its current tier. */
  incomeMultiplier(id: string): number { return 1 + INCOME_BONUS * this.tier(id); }

  /** Daily raid chance for a front at its current tier. */
  raidChance(id: string): number { return Math.max(0, BASE_RAID_CHANCE - RAID_CUT * this.tier(id)); }

  /** Price of the next tier, halved when a defended raid earned a discount. */
  priceFor(id: string): number {
    const next = this.tier(id) + 1;
    if (next > MAX_TIER) return 0;
    const base = PAY.score * next;
    return this.discounts.has(id) ? Math.floor(base / 2) : base;
  }

  // ------------------------------------------------------- live snapshot
  private refreshSnapshot(): void {
    const b = this.biz();
    // Venue resolution lives in Businesses: copy its resolved doors/income.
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
    try {
      const owned = b?.owned as Map<string, { stash: number }> | undefined;
      if (owned && typeof owned.has === 'function') {
        for (const [id, st] of owned) {
          this.ownedIds.add(id);
          this.stashes.set(id, typeof st?.stash === 'number' ? st.stash : 0);
        }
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

  private persistStashes(): void {
    const b = this.biz();
    try {
      if (typeof b?.save === 'function') { b.save(); return; }
    } catch { /* profile fallback below */ }
    try {
      const out: Record<string, { stash: number; lastDay: number; raidDay: number }> = {};
      for (const [id, stash] of this.stashes) out[id] = { stash, lastDay: -1, raidDay: -99 };
      (this.game as any).profile?.set?.('business', 'owned', out);
    } catch { /* keep playing */ }
  }

  // ------------------------------------------------------------------ daily
  private applyDailyBonus(): void {
    this.refreshSnapshot();
    let changed = false;
    for (const def of this.defs) {
      const t = this.tier(def.id);
      if (!t || !this.ownedIds.has(def.id)) continue;
      const bonus = Math.round(def.income * INCOME_BONUS * t);
      const cap = Math.round(def.income * 3 * this.incomeMultiplier(def.id));
      const b = this.biz();
      let cur = this.stashes.get(def.id) ?? 0;
      try {
        const st = b?.owned?.get?.(def.id) as { stash: number } | undefined;
        if (st && typeof st.stash === 'number') cur = st.stash;
      } catch { /* use snapshot */ }
      const next = Math.min(cap, cur + bonus);
      if (next !== cur) {
        try {
          const st = b?.owned?.get?.(def.id) as { stash: number } | undefined;
          if (st) st.stash = next;
        } catch { /* snapshot only */ }
        this.stashes.set(def.id, next);
        changed = true;
      }
    }
    if (changed) this.persistStashes();
  }

  // ------------------------------------------------------------------ buy
  private buyUpgrade(def: FrontDef): void {
    const t = this.tier(def.id);
    if (t >= MAX_TIER) return;
    const price = this.priceFor(def.id);
    if (price <= 0) return;
    const p = this.game.player;
    if (p.cash < price) {
      this.game.hud.toast('NOT ENOUGH CASH', `${TIER_NAMES[t]} upgrade at ${def.name} costs ${price} dollars - you have ${Math.floor(p.cash)}`);
      return;
    }
    this.game.bus.emit('cash', { amount: -price, reason: 'business-upgrade' });
    this.tiers.set(def.id, t + 1);
    this.discounts.delete(def.id);
    this.save();
    this.game.hud.toast('FRONT UPGRADED', `${def.name} - ${TIER_NAMES[t]}: +15% income, raid chance now ${(this.raidChance(def.id) * 100).toFixed(0)}%`);
  }

  // ------------------------------------------------------------------ raids
  private pollRaid(): void {
    this.refreshSnapshot();
    const b = this.biz();
    let curId = '';
    try {
      const d = typeof b?.debug === 'function' ? b.debug() : null;
      if (d && typeof d.raid === 'string') curId = d.raid;
    } catch { /* no raid state */ }
    if (curId && curId !== this.raidId) {
      // Raid just started on one of our fronts.
      this.raidId = curId;
      this.raidStashAtStart = this.stashes.get(curId) ?? 0;
      this.scaleRaid(curId);
    } else if (!curId && this.raidId) {
      // Raid ended: a stash that survived intact means the door was held.
      const id = this.raidId;
      this.raidId = '';
      const stashNow = this.stashes.get(id) ?? 0;
      if (stashNow >= this.raidStashAtStart && this.tier(id) < MAX_TIER) {
        this.discounts.add(id);
        this.save();
        const def = this.defs.find((x) => x.id === id);
        if (def) this.game.hud.toast('DEFENDED - HALF PRICE', `${def.name} - next upgrade (${TIER_NAMES[this.tier(id)]}) is half price`);
      }
    }
  }

  /** Tier-3 fronts draw a bigger rival crew: top the raid up to 8-12 gunmen. */
  private scaleRaid(id: string): void {
    if (this.tier(id) < MAX_TIER) return;
    try {
      const b = this.biz();
      const raid = b?.raid as { def?: FrontDef; gunmen?: Array<{ alive: boolean }> } | undefined;
      const actors = b?.actors as { spawnGunman?: (x: number, z: number, o?: object) => unknown } | undefined;
      if (!raid || !raid.gunmen || typeof actors?.spawnGunman !== 'function') return;
      const target = 8 + Math.floor(Math.random() * 5); // 8-12
      const def = raid.def ?? this.defs.find((x) => x.id === id);
      if (!def) return;
      while (raid.gunmen.length < target) {
        const a = (raid.gunmen.length / target) * Math.PI * 2 + Math.random() * 0.4;
        const r = 12 + Math.random() * 6;
        const gm = actors.spawnGunman(def.dx + Math.cos(a) * r, def.dz + Math.sin(a) * r, { tint: 0x7a1a1a, range: 55, accuracy: 0.32 });
        if (gm) raid.gunmen.push(gm as never);
      }
    } catch { /* the base raid still runs */ }
  }

  // ---------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    // Forward 06:00 crossing only, matching Businesses so clock jumps don't farm.
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) this.applyDailyBonus();
    this.prevTod = tod;

    this.snapTimer -= dt;
    if (this.snapTimer <= 0) { this.snapTimer = 1.5; this.refreshSnapshot(); }
    this.raidTimer -= dt;
    if (this.raidTimer <= 0) { this.raidTimer = 0.5; this.pollRaid(); }

    const p = this.game.player;
    if (!p) return;
    this.lastOffer = '';
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    for (const def of this.defs) {
      if (!this.ownedIds.has(def.id)) continue;
      const t = this.tier(def.id);
      const dx = p.position.x - def.dx, dz = p.position.z - def.dz;
      if (dx * dx + dz * dz > OFFER_R * OFFER_R) continue;
      if (t >= MAX_TIER) {
        this.lastOffer = def.id;
        interact.offer({ id: `business-upgrade-${def.id}`, x: def.dx, y: 0, z: def.dz, r: OFFER_R, priority: 6,
          label: `${def.name.toUpperCase()} - FULLY UPGRADED (Neon)`, act: () => this.game.hud.toast(def.name, `Income x${this.incomeMultiplier(def.id).toFixed(2)}, raid chance ${(this.raidChance(def.id) * 100).toFixed(0)}%`) });
        continue;
      }
      // Yield to the stash collect offer while money is sitting at the door.
      if ((this.stashes.get(def.id) ?? 0) > 0) continue;
      const price = this.priceFor(def.id);
      this.lastOffer = def.id;
      interact.offer({ id: `business-upgrade-${def.id}`, x: def.dx, y: 0, z: def.dz, r: OFFER_R, priority: 6,
        label: `UPGRADE ${def.name.toUpperCase()} - ${TIER_NAMES[t].toUpperCase()} ${price} dollars${this.discounts.has(def.id) ? ' (HALF PRICE)' : ''}`,
        act: () => this.buyUpgrade(def) });
    }
  }

  debug() {
    let upgraded = 0;
    for (const t of this.tiers.values()) if (t > 0) upgraded++;
    return {
      active: true,
      visible: this.ownedIds.size > 0,
      owned: this.ownedIds.size,
      upgraded,
      raid: this.raidId,
      offer: this.lastOffer,
      tiers: [...this.tiers.entries()].map(([id, t]) => `${id}:${t}`).join(','),
    };
  }
}
