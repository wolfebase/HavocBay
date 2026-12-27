// HAVOC BAY ONLINE — suspicion scoring: catch the obvious cheats ([S6]).
// Client-simulates / server-judges: Room feeds every accepted STATE and every hit
// rejection here; this module owns the per-player score, the movement speed check,
// unannounced-teleport detection and the optional building line-of-sight test.
// It never touches sockets or the DOM — Room turns verdicts into `correct` /
// shadow-mute / kick messages. No enums, no parameter properties (Node type stripping).
import { readFileSync } from 'node:fs';
import { FLAG, VEH_KINDS, VEH_TOP } from '../src/net/protocol.ts';
import type { NetState } from '../src/net/protocol.ts';

export const SUSPICION = {
  DECAY_PER_MINUTE: 1, // score falls 1 per in-game minute of real time
  ON_FOOT_MAX: 11, // m/s
  VEHICLE_FUDGE: 1.35, // allowed vehicle speed = spec top * this
  AIR_MAX: 140, // m/s for plane / heli kinds
  VEHICLE_UNKNOWN_MAX: 70, // VEH flag but no usable vehKind
  SLACK_M: 3, // +3 m over the distance budget on every STATE
  TELEPORT_M: 50, // unannounced jump larger than this
  TELEPORT_GRACE_MS: 3000, // a STATE this soon after a `tp` is the teleport, not a cheat
  WINDOW_MS: 10_000, // violations counted inside this window
  WINDOW_VIOLATIONS: 5, // this many in the window -> +1
  SHADOW_SCORE: 10, // shadow-mute (chat dropped silently) from here
  KICK_SCORE: 20, // kick from here (no auto-ban: a fresh hello can return)
} as const;

export type SuspicionAction = 'none' | 'shadow' | 'kick';

export interface StateVerdict {
  ok: boolean; // false: ignore the packet, send `correct` at the last good position
  correction: { x: number; y: number; z: number } | null;
  reason: '' | 'speed' | 'teleport';
}

export interface BuildingBox { x: number; z: number; w: number; d: number; h: number; y0: number }

/** Parse the `server/buildings.json` shape: [x, z, w, d, h] (centre, footprint, top). */
export function parseBuildings(raw: unknown): BuildingBox[] {
  if (!Array.isArray(raw)) return [];
  const out: BuildingBox[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [x, z, w, d, h] = row as unknown[];
    if ([x, z, w, d, h].every((n) => typeof n === 'number' && Number.isFinite(n)) && (w as number) > 0 && (d as number) > 0) {
      out.push({ x: x as number, z: z as number, w: w as number, d: d as number, h: h as number, y0: 0 });
    }
  }
  return out;
}

/** Load buildings.json next to this file when present; missing / corrupt = no LOS checks. */
export function loadBuildings(): BuildingBox[] {
  try {
    return parseBuildings(JSON.parse(readFileSync(new URL('./buildings.json', import.meta.url), 'utf8')));
  } catch {
    return [];
  }
}

function maxSpeedFor(s: NetState): number {
  if ((s.flags & FLAG.VEH) === 0) return SUSPICION.ON_FOOT_MAX;
  const kind = VEH_KINDS[s.vehKind];
  if (kind && (kind.includes('plane') || kind.includes('heli') || kind.includes('aircraft'))) return SUSPICION.AIR_MAX;
  const top = VEH_TOP[s.vehKind];
  return top !== undefined ? top * SUSPICION.VEHICLE_FUDGE : SUSPICION.VEHICLE_UNKNOWN_MAX;
}

interface Peer {
  score: number;
  lastGood: NetState | null;
  lastAt: number; // epoch ms of lastGood
  violations: number[]; // epoch ms, pruned to WINDOW_MS
  graceUntil: number; // epoch ms: accept STATEs as the announced teleport
  decayAnchor: number; // epoch ms from which decay is measured
  shadowed: boolean;
  kicked: boolean;
}

export class SuspicionTracker {
  private readonly peers = new Map<number, Peer>();
  readonly buildings: BuildingBox[];

  constructor(buildings: BuildingBox[] = loadBuildings()) {
    this.buildings = buildings;
  }

  addPlayer(id: number, now: number = Date.now()): void {
    if (this.peers.has(id)) return;
    this.peers.set(id, { score: 0, lastGood: null, lastAt: 0, violations: [], graceUntil: 0, decayAnchor: now, shadowed: false, kicked: false });
  }

  removePlayer(id: number): void { this.peers.delete(id); }

  has(id: number): boolean { return this.peers.has(id); }

  scoreOf(id: number): number { return this.peers.get(id)?.score ?? 0; }

  isShadowMuted(id: number): boolean { return this.peers.get(id)?.shadowed ?? false; }

  /** A client sent a `tp`: the next far jump is announced, so do not score it. */
  noteTeleport(id: number, now: number = Date.now()): void {
    const p = this.peers.get(id);
    if (p) p.graceUntil = now + SUSPICION.TELEPORT_GRACE_MS;
  }

  /** Decay every score by 1 per minute. Room calls this on its 20 Hz tick. */
  decayAll(now: number = Date.now()): void {
    for (const p of this.peers.values()) {
      if (now <= p.decayAnchor) continue;
      const minutes = Math.floor((now - p.decayAnchor) / 60_000);
      if (minutes > 0) {
        p.score = Math.max(0, p.score - minutes * SUSPICION.DECAY_PER_MINUTE);
        p.decayAnchor += minutes * 60_000;
      }
    }
  }

  /**
   * Judge one STATE against the last accepted position. Accepted packets become
   * the new last-good position; rejected ones keep it, so repeated cheating
   * keeps correcting to the same honest spot instead of walking the anchor away.
   */
  checkState(id: number, s: NetState, now: number = Date.now()): StateVerdict {
    const p = this.peers.get(id);
    if (!p) return { ok: true, correction: null, reason: '' };
    this.decayOne(p, now);
    const prev = p.lastGood;
    if (!prev) { p.lastGood = { ...s }; p.lastAt = now; return { ok: true, correction: null, reason: '' }; }
    if (now < p.graceUntil) { p.lastGood = { ...s }; p.lastAt = now; return { ok: true, correction: null, reason: '' }; }
    const dx = s.x - prev.x; const dy = s.y - prev.y; const dz = s.z - prev.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist > SUSPICION.TELEPORT_M) {
      // Too far to be speed at all: an unannounced teleport, not a fast runner.
      this.addScore(p, 2, id);
      p.lastGood = { ...s }; p.lastAt = now;
      return { ok: true, correction: null, reason: 'teleport' };
    }
    const dtSec = Math.max(0.001, (now - p.lastAt) / 1000);
    const allowed = maxSpeedFor(s) * dtSec + SUSPICION.SLACK_M;
    if (dist > allowed) {
      p.violations = p.violations.filter((t) => now - t < SUSPICION.WINDOW_MS);
      p.violations.push(now);
      if (p.violations.length >= SUSPICION.WINDOW_VIOLATIONS) {
        p.violations.length = 0;
        this.addScore(p, 1, id);
      }
      return { ok: false, correction: { x: prev.x, y: prev.y, z: prev.z }, reason: 'speed' };
    }
    p.lastGood = { ...s }; p.lastAt = now;
    return { ok: true, correction: null, reason: '' };
  }

  /** One rejected hit claim from [S5]: +0.5. */
  noteHitRejection(id: number, now: number = Date.now()): SuspicionAction {
    const p = this.peers.get(id);
    return p ? this.addScore(p, 0.5, id, now) : 'none';
  }

  /** The chat filter actually censored something: +0.5. */
  noteChatHit(id: number, now: number = Date.now()): SuspicionAction {
    const p = this.peers.get(id);
    return p ? this.addScore(p, 0.5, id, now) : 'none';
  }

  /** Current score after decay, for logs / admin views. */
  snapshot(): { id: number; score: number; shadowed: boolean }[] {
    const out: { id: number; score: number; shadowed: boolean }[] = [];
    for (const [id, p] of this.peers) out.push({ id, score: p.score, shadowed: p.shadowed });
    return out;
  }

  private decayOne(p: Peer, now: number): void {
    if (now <= p.decayAnchor) return;
    const minutes = Math.floor((now - p.decayAnchor) / 60_000);
    if (minutes > 0) {
      p.score = Math.max(0, p.score - minutes * SUSPICION.DECAY_PER_MINUTE);
      p.decayAnchor += minutes * 60_000;
    }
  }

  private addScore(p: Peer, amount: number, id: number, now: number = Date.now()): SuspicionAction {
    this.decayOne(p, now);
    p.score += amount;
    if (!p.kicked && p.score >= SUSPICION.KICK_SCORE) {
      p.kicked = true;
      console.warn(`[validate] KICK id=${id} suspicion ${p.score.toFixed(1)}`);
      return 'kick';
    }
    if (!p.shadowed && p.score >= SUSPICION.SHADOW_SCORE) {
      p.shadowed = true;
      console.warn(`[validate] SHADOW-MUTE id=${id} suspicion ${p.score.toFixed(1)}`);
      return 'shadow';
    }
    if (p.score >= SUSPICION.SHADOW_SCORE || p.score >= SUSPICION.KICK_SCORE) {
      console.warn(`[validate] suspicion id=${id} score=${p.score.toFixed(1)}`);
    }
    return 'none';
  }

  /**
   * Optional LOS: does the 3D segment from->to pass through any loaded building
   * box below its top? 2D slab test on XZ, then the lowest y inside the box
   * interval must be below the building height (base y0, default ground).
   */
  segmentBlocked(from: [number, number, number], to: [number, number, number]): boolean {
    if (this.buildings.length === 0) return false;
    const dx = to[0] - from[0]; const dz = to[2] - from[2]; const dy = to[1] - from[1];
    for (const b of this.buildings) {
      let t0 = 0; let t1 = 1;
      // Slab test: solve t for the two faces per axis, keep the overlap interval.
      const face = (origin: number, dir: number, lo: number, hi: number): boolean => {
        if (Math.abs(dir) < 1e-12) return origin >= lo && origin <= hi;
        let a = (lo - origin) / dir; let c = (hi - origin) / dir;
        if (a > c) { const tmp = a; a = c; c = tmp; }
        if (a > t0) t0 = a;
        if (c < t1) t1 = c;
        return t0 <= t1;
      };
      if (!face(from[0], dx, b.x - b.w / 2, b.x + b.w / 2)) continue;
      if (!face(from[2], dz, b.z - b.d / 2, b.z + b.d / 2)) continue;
      if (t0 > t1 || t1 < 0 || t0 > 1) continue;
      const lo = Math.max(0, t0); const hi = Math.min(1, t1);
      const yLo = Math.min(from[1] + dy * lo, from[1] + dy * hi);
      if (yLo < b.h && yLo >= b.y0) return true;
    }
    return false;
  }
}
