// HAVOC BAY ONLINE — hit validation: the server judges every bullet ([S5]).
// Client-simulates / server-judges: clients claim hits, this module decides whether they
// happened. It owns per-player PvP health, a 20-sample position history (filled on each
// accepted STATE, ~1 s at 20 Hz) for rewind checks, spawn protection, per-weapon rate
// limits and rejection counters for [S6]. It is deliberately decoupled from Room: it
// never touches sockets, only peer state + a send-back outcome, so Room stays the only
// place that writes to the wire. No DOM, no enums, no parameter properties (Node type
// stripping runs this file).
import { FLAG, NET_WEAPONS } from '../src/net/protocol.ts';
import type { NetState } from '../src/net/protocol.ts';

export const COMBAT = {
  HISTORY: 20, // samples kept per player (20 Hz STATE ~= 1 s of history)
  SPAWN_MS: 10_000, // spawn protection after a respawn, until the target fires
  FROM_TOLERANCE: 3, // m: claimed muzzle must sit this close to the shooter's last STATE
  FOOT_TOLERANCE: 2, // m: claimed `to` vs the rewound target position, on foot
  VEH_TOLERANCE: 3.5, // m: same, while the target is in a vehicle
  REWIND_MS: 100, // extra rewind on top of half the shooter's RTT
  RATE_FRACTION: 0.8, // minimum gap between accepted shots: 0.8 / weapon.rate seconds
  DEFAULT_RTT_MS: 120, // assumed RTT before the first ping pair arrives
  MIN_RTT_MS: 10,
  MAX_RTT_MS: 1_000,
} as const;

export type RejectReason =
  | 'no-target' | 'self-target' | 'unknown-weapon' | 'bad-shape' | 'no-state'
  | 'shooter-dead' | 'target-dead' | 'passive' | 'spawn-protected' | 'rate'
  | 'from-far' | 'range' | 'miss' | 'safe-zone';

export interface HitOutcome {
  accepted: boolean;
  reason: RejectReason | '';
  weapon: string;
  seq: number;
  target: number;
  amount: number; // damage dealt when accepted (0 on reject)
  health: number; // target's server-side health after the hit
  died: boolean; // target died from this hit
}

export interface CombatPeer {
  id: number;
  has: boolean;
  state: NetState;
}

export interface HitClaim {
  target: number;
  weapon: string;
  seq: number;
  from: [number, number, number];
  to: [number, number, number];
  n?: number; // pellets claimed (shotguns); clamped to the weapon's pellet count
}

interface PosSample { x: number; y: number; z: number; t: number; flags: number }

interface PeerCombat {
  health: number;
  armour: number;
  alive: boolean;
  deadFlag: boolean;
  respawnAt: number; // epoch ms of the last (re)spawn
  firedSinceRespawn: boolean;
  lastAcceptedAt: Map<string, number>; // weapon key -> epoch ms of last accepted hit
  history: PosSample[]; // newest last, capped at COMBAT.HISTORY
  accepted: number;
  rejected: number;
  byReason: Map<RejectReason, number>;
  lastRejectReason: RejectReason | '';
  lastRejectAt: number;
  rttMs: number;
  lastPing: { c: number; at: number } | null;
}

const MAX_HEALTH = 100;

export function findWeapon(key: unknown): { key: string; damage: number; rate: number; range: number; pellets: number } | null {
  if (typeof key !== 'string') return null;
  return NET_WEAPONS.find((w) => w.key === key) ?? null;
}

export function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const dx = ax - bx; const dy = ay - by; const dz = az - bz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Pellets that actually count for a claim: 1 for single-shot weapons, clamped 1..pellets for shotguns. */
export function pelletsHitFor(weapon: { pellets: number }, n: unknown): number {
  if (weapon.pellets <= 1) return 1;
  if (typeof n !== 'number' || !Number.isFinite(n)) return 1;
  return Math.min(weapon.pellets, Math.max(1, Math.round(n)));
}

/** Strict wire-shape parse for an inbound `hit` message; null when anything is off. */
export function parseHitClaim(m: Record<string, unknown>): HitClaim | null {
  if (!Number.isInteger(m.target) || typeof m.weapon !== 'string' || m.weapon.length === 0) return null;
  if (typeof m.seq !== 'number' || !Number.isFinite(m.seq)) return null;
  if (!isVec3(m.from) || !isVec3(m.to)) return null;
  const claim: HitClaim = { target: m.target as number, weapon: m.weapon, seq: Math.trunc(m.seq), from: m.from, to: m.to };
  if (typeof m.n === 'number' && Number.isFinite(m.n)) claim.n = Math.trunc(m.n);
  return claim;
}

function isVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/**
 * Linear interpolation over a newest-last sample list. Clamps outside the covered
 * window (a target who stopped sending STATE must not become unhittable forever).
 * Returns null for an empty history.
 */
export function interpolateHistory(history: readonly PosSample[], targetT: number): { x: number; y: number; z: number; flags: number } | null {
  if (history.length === 0) return null;
  const newest = history[history.length - 1];
  if (targetT >= newest.t) return { x: newest.x, y: newest.y, z: newest.z, flags: newest.flags };
  const oldest = history[0];
  if (targetT <= oldest.t) return { x: oldest.x, y: oldest.y, z: oldest.z, flags: oldest.flags };
  for (let i = history.length - 1; i > 0; i--) {
    const a = history[i - 1];
    const b = history[i];
    if (targetT >= a.t && targetT <= b.t) {
      const span = b.t - a.t;
      const f = span > 0 ? (targetT - a.t) / span : 0;
      return {
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        z: a.z + (b.z - a.z) * f,
        flags: (a.flags & FLAG.VEH) !== 0 || (b.flags & FLAG.VEH) !== 0 ? a.flags | b.flags : a.flags,
      };
    }
  }
  return { x: newest.x, y: newest.y, z: newest.z, flags: newest.flags };
}

export class CombatTracker {
  private readonly peers = new Map<number, PeerCombat>();
  private safeZones: { x0: number; z0: number; x1: number; z1: number }[] = [];

  /** [V1] venue boxes once they exist: hits on a target inside one are rejected. */
  setSafeZones(zones: { x0: number; z0: number; x1: number; z1: number }[]): void {
    this.safeZones = zones.slice();
  }

  addPlayer(id: number, now: number = Date.now()): void {
    if (this.peers.has(id)) return;
    this.peers.set(id, {
      health: MAX_HEALTH, armour: 0, alive: true, deadFlag: false,
      respawnAt: now, firedSinceRespawn: false,
      lastAcceptedAt: new Map(), history: [],
      accepted: 0, rejected: 0, byReason: new Map(), lastRejectReason: '', lastRejectAt: 0,
      rttMs: COMBAT.DEFAULT_RTT_MS, lastPing: null,
    });
  }

  removePlayer(id: number): void { this.peers.delete(id); }

  has(id: number): boolean { return this.peers.has(id); }

  healthOf(id: number): number { return this.peers.get(id)?.health ?? MAX_HEALTH; }

  armourOf(id: number): number { return this.peers.get(id)?.armour ?? 0; }

  isAlive(id: number): boolean { return this.peers.get(id)?.alive ?? false; }

  rejections(id: number): number { return this.peers.get(id)?.rejected ?? 0; }

  acceptedOf(id: number): number { return this.peers.get(id)?.accepted ?? 0; }

  rttFor(id: number): number { return this.peers.get(id)?.rttMs ?? COMBAT.DEFAULT_RTT_MS; }

  /** Reset PvP health/armour and (re)arm spawn protection. Called on `tp` reason 'respawn'. */
  respawn(id: number, now: number = Date.now()): void {
    const p = this.peers.get(id);
    if (!p) return;
    p.health = MAX_HEALTH; p.armour = 0; p.alive = true; p.deadFlag = false;
    p.respawnAt = now; p.firedSinceRespawn = false;
    p.lastAcceptedAt.clear();
    p.history.length = 0;
  }

  /** A peer fired (any well-formed hit attempt): clears their own spawn protection. */
  noteFired(id: number): void {
    const p = this.peers.get(id);
    if (p) p.firedSinceRespawn = true;
  }

  /** Feed one accepted STATE into the position history and mirror its DEAD flag. */
  recordState(peer: CombatPeer, now: number = Date.now()): void {
    const p = this.peers.get(peer.id);
    if (!p) return;
    p.history.push({ x: peer.state.x, y: peer.state.y, z: peer.state.z, t: now, flags: peer.state.flags });
    if (p.history.length > COMBAT.HISTORY) p.history.shift();
    p.deadFlag = (peer.state.flags & FLAG.DEAD) !== 0;
    p.alive = p.health > 0 && !p.deadFlag; // client-reported death is unhittable until the flag clears / respawn
  }

  /**
   * Track the shooter's RTT from ping/pong pairs. A single ping gives no RTT (the
   * `c` stamp is the client's clock), so estimate from the change in clock skew
   * between successive pings: the skew grows by the one-way delay change, and the
   * RTT changes by twice that under symmetric delay. Until two pings arrive the
   * default stands. Clamped, never negative.
   */
  notePing(id: number, clientC: number, serverMs: number = Date.now()): void {
    const p = this.peers.get(id);
    if (!p || !Number.isFinite(clientC)) return;
    if (p.lastPing) {
      const skewNow = serverMs - clientC;
      const skewPrev = p.lastPing.at - p.lastPing.c;
      p.rttMs = Math.min(COMBAT.MAX_RTT_MS, Math.max(COMBAT.MIN_RTT_MS, p.rttMs + 2 * (skewNow - skewPrev)));
    }
    p.lastPing = { c: clientC, at: serverMs };
  }

  private reject(p: PeerCombat | undefined, reason: RejectReason, now: number, weapon: string, seq: number, target: number): HitOutcome {
    if (p) {
      p.rejected += 1;
      p.byReason.set(reason, (p.byReason.get(reason) ?? 0) + 1);
      p.lastRejectReason = reason; p.lastRejectAt = now;
    }
    return { accepted: false, reason, weapon, seq, target, amount: 0, health: p?.health ?? MAX_HEALTH, died: false };
  }

  /**
   * Judge one hit claim. `now` is epoch ms. Returns the outcome Room turns into
   * wire messages (dmg / hitOk / ev kill). On acceptance the target's server
   * health is already reduced; death flips `alive` off until a respawn.
   */
  handleHit(shooter: CombatPeer, target: CombatPeer, claim: HitClaim, now: number = Date.now()): HitOutcome {
    const sp = this.peers.get(shooter.id);
    const tp = this.peers.get(target.id);
    const weaponKey = typeof claim?.weapon === 'string' ? claim.weapon : '';
    const seq = typeof claim?.seq === 'number' && Number.isFinite(claim.seq) ? Math.trunc(claim.seq) : 0;
    if (!sp) return this.reject(undefined, 'no-state', now, weaponKey, seq, claim?.target ?? target.id);
    // The shooter fired, whatever the verdict: their own spawn protection ends.
    sp.firedSinceRespawn = true;
    if (!tp) return this.reject(sp, 'no-target', now, weaponKey, seq, claim?.target ?? target.id);
    if (claim.target === shooter.id || target.id === shooter.id) return this.reject(sp, 'self-target', now, weaponKey, seq, claim.target);
    if (!isVec3(claim.from) || !isVec3(claim.to) || !Number.isInteger(claim.target) || claim.target !== target.id) {
      return this.reject(sp, 'bad-shape', now, weaponKey, seq, claim?.target ?? target.id);
    }
    const weapon = findWeapon(claim.weapon);
    if (!weapon) return this.reject(sp, 'unknown-weapon', now, weaponKey, seq, claim.target);
    if (!shooter.has || !target.has) return this.reject(sp, 'no-state', now, weaponKey, seq, claim.target);
    if (!sp.alive) return this.reject(sp, 'shooter-dead', now, weaponKey, seq, claim.target);
    if (!tp.alive || tp.health <= 0) return this.reject(sp, 'target-dead', now, weaponKey, seq, claim.target);
    if ((shooter.state.flags & FLAG.PASSIVE) !== 0 || (target.state.flags & FLAG.PASSIVE) !== 0) {
      return this.reject(sp, 'passive', now, weaponKey, seq, claim.target);
    }
    if (!tp.firedSinceRespawn && now - tp.respawnAt < COMBAT.SPAWN_MS) {
      return this.reject(sp, 'spawn-protected', now, weaponKey, seq, claim.target);
    }
    const last = sp.lastAcceptedAt.get(weapon.key);
    if (last !== undefined && now - last < (COMBAT.RATE_FRACTION / weapon.rate) * 1000) {
      return this.reject(sp, 'rate', now, weaponKey, seq, claim.target);
    }
    if (dist3(claim.from[0], claim.from[1], claim.from[2], shooter.state.x, shooter.state.y, shooter.state.z) >= COMBAT.FROM_TOLERANCE) {
      return this.reject(sp, 'from-far', now, weaponKey, seq, claim.target);
    }
    if (dist3(claim.from[0], claim.from[1], claim.from[2], claim.to[0], claim.to[1], claim.to[2]) > weapon.range) {
      return this.reject(sp, 'range', now, weaponKey, seq, claim.target);
    }
    if (this.safeZones.length > 0) {
      // Venue boxes, checked against the target's last reported position.
      for (const z of this.safeZones) {
        if (target.state.x >= z.x0 && target.state.x <= z.x1 && target.state.z >= z.z0 && target.state.z <= z.z1) {
          return this.reject(sp, 'safe-zone', now, weaponKey, seq, claim.target);
        }
      }
    }
    const rewindAt = now - sp.rttMs / 2 - COMBAT.REWIND_MS;
    const rewound = interpolateHistory(tp.history, rewindAt);
    if (!rewound) return this.reject(sp, 'no-state', now, weaponKey, seq, claim.target);
    const tol = (rewound.flags & FLAG.VEH) !== 0 ? COMBAT.VEH_TOLERANCE : COMBAT.FOOT_TOLERANCE;
    if (dist3(claim.to[0], claim.to[1], claim.to[2], rewound.x, rewound.y, rewound.z) > tol) {
      return this.reject(sp, 'miss', now, weaponKey, seq, claim.target);
    }
    const amount = weapon.damage * pelletsHitFor(weapon, claim.n);
    tp.health = Math.max(0, tp.health - amount); // armour is 0 by design; full damage lands
    sp.lastAcceptedAt.set(weapon.key, now);
    sp.accepted += 1;
    const died = tp.health <= 0;
    if (died) tp.alive = false;
    return { accepted: true, reason: '', weapon: weapon.key, seq, target: claim.target, amount, health: tp.health, died };
  }

  /** Whether the target is still inside its post-respawn protection window. */
  isSpawnProtected(id: number, now: number = Date.now()): boolean {
    const p = this.peers.get(id);
    return !!p && !p.firedSinceRespawn && now - p.respawnAt < COMBAT.SPAWN_MS;
  }

  /** Rejection breakdown for one shooter, for the [S6] anti-cheat view. */
  rejectionSummary(id: number): { total: number; accepted: number; lastReason: RejectReason | ''; lastAt: number; byReason: Record<string, number> } {
    const p = this.peers.get(id);
    const byReason: Record<string, number> = {};
    if (p) for (const [reason, count] of p.byReason) byReason[reason] = count;
    return { total: p?.rejected ?? 0, accepted: p?.accepted ?? 0, lastReason: p?.lastRejectReason ?? '', lastAt: p?.lastRejectAt ?? 0, byReason };
  }

  /** Per-peer tallies for [S6] / ops. Returns fresh objects; callers may log them. */
  stats(): { id: number; health: number; alive: boolean; accepted: number; rejected: number; rttMs: number; history: number }[] {
    const out: { id: number; health: number; alive: boolean; accepted: number; rejected: number; rttMs: number; history: number }[] = [];
    for (const [id, p] of this.peers) {
      out.push({ id, health: p.health, alive: p.alive, accepted: p.accepted, rejected: p.rejected, rttMs: Math.round(p.rttMs), history: p.history.length });
    }
    return out;
  }
}

// [N18] Most Wanted — server-side bounty book. Pure state, no sockets:
// Room wires `wanted` ev forwards and validated deaths into it and
// broadcasts `bounties` on change. Bounties live 10 minutes or until
// the target's stars drop to 0 (clear()); a validated kill claims
// through the wallet with reason `bounty:<id>` (allowed above cap).
export const BOUNTY = { TTL_MS: 600_000, BIG: 2500, HEIST: 5000, MIN_LEVEL: 4, GRIEF_KILLS: 3 } as const;

export interface BountyEntry { id: number; name: string; amount: number; level: number; grief: boolean; expiresAt: number; }

export class BountyTable {
  private readonly table = new Map<number, BountyEntry>();
  private readonly killLog: { killer: number; victim: number; at: number }[] = [];

  /** Open (or refresh) a bounty on a player whose wanted level is 4+. */
  raise(id: number, name: string, level: number, now: number, grief = false): BountyEntry | null {
    if (level < BOUNTY.MIN_LEVEL && !grief) return null;
    const amount = grief ? BOUNTY.HEIST : BOUNTY.BIG * (level - 3);
    const entry: BountyEntry = { id, name, amount, level: Math.max(level, 4), grief, expiresAt: now + BOUNTY.TTL_MS };
    this.table.set(id, entry);
    return entry;
  }

  /** Stars dropped to 0: bounty dies with them. */
  clear(id: number): boolean { return this.table.delete(id); }

  /** Validated kill: claims the victim's bounty if any. Returns the entry or null. */
  claim(killer: number, victim: number, now: number): BountyEntry | null {
    const bounty = this.table.get(victim);
    this.killLog.push({ killer, victim, at: now });
    while (this.killLog.length && now - this.killLog[0].at > BOUNTY.TTL_MS) this.killLog.shift();
    if (bounty) this.table.delete(victim);
    return bounty ?? null;
  }

  /** 3 kills of one victim by one killer in 10 min -> grief bounty on the killer. */
  griefCheck(killer: number, victim: number, now: number, killerName: string): BountyEntry | null {
    const recent = this.killLog.filter((k) => k.killer === killer && k.victim === victim);
    if (recent.length < BOUNTY.GRIEF_KILLS) return null;
    return this.raise(killer, killerName, 5, now, true);
  }

  /** Expire stale entries; returns the ids that dropped. */
  prune(now: number): number[] {
    const gone: number[] = [];
    for (const [id, b] of this.table) if (now >= b.expiresAt) { this.table.delete(id); gone.push(id); }
    return gone;
  }

  list(): BountyEntry[] { return [...this.table.values()]; }
  get size(): number { return this.table.size; }
}
