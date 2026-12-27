import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { los, inBuilding } from '../ai/Cover';
import type { Ped } from '../ai/PedTypes';

/**
 * S508 [W6] Faces the city remembers.
 *
 * District-level memory keyed by a ped's clothing-colour hash (the same
 * look fields WitnessMemory uses), persisted in the `ped-memory` profile
 * namespace: at most 20 entries, expiring after 24 in-game hours.
 *
 * Kindness is detected from the bus, never invented: a cash event whose
 * reason is a known act of help (feeding a cat / seal / parrot / crow,
 * adopting a dog, a courier drop, a rescue) or a busker tip, seen by a
 * ped within 45 m with line of sight. Those peds earn a favour: for
 * 10 real minutes they wave and step aside as the player passes.
 *
 * Crimes use the same 45 m + line-of-sight rule. A witnessing ped glares
 * (the `angry` act, facing the player) and earns a grudge. While a
 * witness is pending, a matching grudge speeds its call in by 1 s per
 * stored count, stacking with WitnessMemory [W5] but never pushing the
 * total reduction on one witness past 4 s (the already-reduced amount is
 * read off `delay - t`, so both systems share one budget).
 *
 * Repeated kindness in one district (kind counts summing to 3+) unlocks
 * a 5% discount flag for that district, readable via discountFor() and
 * debug(). No new meshes and no new NPCs: reactions reuse
 * PedBehaviors.setAct / Pedestrians.goTo, and feedback reuses Floaters.
 * Work happens on crime/help events, plus throttled 0.25 s witness and
 * 1 s favour polls -- never a per-frame ped scan.
 */

const NS = 'ped-memory';
const MAX_ENTRIES = 20;
const TTL_HOURS = 24;
const SEE_RANGE = 45;
const MAX_PER_EVENT = 3;
const FAVOUR_SECS = 600; // 10 real minutes
const REACT_COOLDOWN = 20; // seconds between favour reactions for one ped
const FAVOUR_REACH = 22; // m: wave / step aside when this close
const MIN_WITNESS_DELAY = 1.2;
const MAX_SPEEDUP = 4; // seconds, total across W5 + W6
const DISCOUNT_KIND_COUNT = 3;
const DISCOUNT_RATE = 0.05;

const LOOK_KEYS = ['top', 'bottom', 'jacket', 'shoes', 'hairColor'] as const;

const HELP_REASONS = [
  'cat food', 'seal fish', 'parrot seed', 'crow bread', 'fed the', 'fed a',
  'adopt', 'fetch', 'courier drop', 'rescued', 'squirrel nut', 'crow cache',
  'dog park', 'pup home', 'seal dive', 'feed',
];

interface Memory {
  district: string;
  hash: string;
  kind: 'kind' | 'grudge';
  count: number;
  /** Absolute in-game clock (hours) when this entry expires. */
  expires: number;
}

interface Favour {
  until: number; // game.time (real seconds)
  reactedUntil: number;
}

export class PedMemory implements System {
  private game: Game;
  private memories: Memory[] = [];
  private favours = new Map<Ped, Favour>();
  private clock = 0; // in-game hours, advanced by dt * gfx.timeScale
  private witnessTimer = 0;
  private favourTimer = 0;
  private lastReactionAt = -1e9;
  private discountAnnounced = new Set<string>();
  private lastSpeedup = 0;
  private speedups = 0;
  private kindSeen = 0;
  private grudgeSeen = 0;
  private processedWitnesses = new Set<object>();
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();

  constructor(game: Game) {
    this.game = game;
    (game as any).pedMemory = this;
    this.load();
    game.bus.on('crime', (e) => this.onCrime(e));
    game.bus.on('cash', (e) => this.onCash(e));
    game.bus.on('bark', (e) => {
      // A busker tip is a help act, but StreetLife pays it directly in
      // cash instead of emitting a cash event.
      if (e.kind === 'streetlife' && e.position) this.recordHelp(e.position);
    });
  }

  debug() {
    this.prune();
    return {
      active: this.memories.length > 0 || this.favours.size > 0,
      visible: this.game.time - this.lastReactionAt < 8 || this.favours.size > 0,
      memories: this.memories.length,
      kind: this.kindCount(),
      grudges: this.grudgeCount(),
      favours: this.favours.size,
      discounts: this.discounts(),
      lastSpeedup: this.lastSpeedup,
      speedups: this.speedups,
      kindSeen: this.kindSeen,
      grudgeSeen: this.grudgeSeen,
    };
  }

  /** 5% discount flag for a district (by key or name), unlocked by repeated kindness there. */
  discountFor(district: string): boolean {
    return this.discounts().includes(district);
  }

  discountRate(): number {
    return DISCOUNT_RATE;
  }

  private kindCount(): number {
    let n = 0;
    for (const m of this.memories) if (m.kind === 'kind') n++;
    return n;
  }

  private grudgeCount(): number {
    let n = 0;
    for (const m of this.memories) if (m.kind === 'grudge') n++;
    return n;
  }

  private discounts(): string[] {
    const totals = new Map<string, number>();
    for (const m of this.memories) {
      if (m.kind !== 'kind') continue;
      totals.set(m.district, (totals.get(m.district) ?? 0) + m.count);
    }
    const out: string[] = [];
    for (const [district, total] of totals) if (total >= DISCOUNT_KIND_COUNT) out.push(district);
    return out.sort();
  }

  private districtOf(x: number, z: number): string {
    try {
      const d: any = this.game.city.districtAt(x, z);
      return typeof d?.key === 'string' && d.key ? d.key : typeof d?.name === 'string' ? d.name : 'the bay';
    } catch {
      return 'the bay';
    }
  }

  private clothingHash(ped: Ped): string {
    const look: any = ped?.model?.look;
    if (!look) return '';
    let h = '';
    for (const k of LOOK_KEYS) {
      const v = look[k];
      h += v == null ? '_' : String(v);
      h += '|';
    }
    return h;
  }

  private load() {
    const profile = (this.game as any).profile;
    if (!profile || typeof profile.get !== 'function') return;
    try {
      const saved = profile.get(NS, 'memories', []) as Memory[] | undefined;
      if (Array.isArray(saved)) {
        // The in-game clock is session-local, so rebase every loaded entry
        // onto a fresh 24 h window instead of expiring it at boot.
        this.memories = saved.filter(
          (m) => m && typeof m.district === 'string' && typeof m.hash === 'string'
            && (m.kind === 'kind' || m.kind === 'grudge') && typeof m.count === 'number',
        ).slice(0, MAX_ENTRIES).map((m) => ({ ...m, expires: this.clock + TTL_HOURS }));
      }
    } catch {
      this.memories = [];
    }
  }

  private save() {
    const profile = (this.game as any).profile;
    if (!profile || typeof profile.set !== 'function') return;
    try {
      profile.set(NS, 'memories', this.memories);
    } catch {
      // Persistence is best-effort; in-memory entries still work.
    }
  }

  private prune() {
    let changed = false;
    for (let i = this.memories.length - 1; i >= 0; i--) {
      if (this.memories[i].expires <= this.clock) {
        this.memories.splice(i, 1);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private upsert(district: string, hash: string, kind: 'kind' | 'grudge'): Memory {
    for (const m of this.memories) {
      if (m.district === district && m.hash === hash && m.kind === kind) {
        m.count++;
        m.expires = this.clock + TTL_HOURS;
        this.save();
        return m;
      }
    }
    const entry: Memory = { district, hash, kind, count: 1, expires: this.clock + TTL_HOURS };
    this.memories.push(entry);
    if (this.memories.length > MAX_ENTRIES) {
      // Drop the entry closest to expiry; never the one just recorded.
      let drop = -1, best = Infinity;
      for (let i = 0; i < this.memories.length - 1; i++) {
        if (this.memories[i].expires < best) { best = this.memories[i].expires; drop = i; }
      }
      if (drop >= 0) this.memories.splice(drop, 1);
      else this.memories.shift();
    }
    this.save();
    return entry;
  }

  private grudgeCountFor(district: string, hash: string): number {
    let n = 0;
    for (const m of this.memories) {
      if (m.kind === 'grudge' && m.district === district && m.hash === hash) n += m.count;
    }
    return n;
  }

  /** Peds within SEE_RANGE of pos, alive, outdoors, with line of sight. Nearest first, capped. */
  private seers(pos: THREE.Vector3): Ped[] {
    const peds: Ped[] = (this.game as any).pedestrians?.peds ?? [];
    const found: { ped: Ped; d2: number }[] = [];
    for (let i = 0; i < peds.length; i++) {
      const ped = peds[i];
      if (!ped || !ped.alive) continue;
      if (ped.state === 'dead' || ped.state === 'down' || ped.state === 'tumble' || ped.state === 'getup') continue;
      if ((ped as any).room >= 0) continue;
      const dx = ped.position.x - pos.x;
      const dz = ped.position.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > SEE_RANGE * SEE_RANGE) continue;
      this.from.set(ped.position.x, ped.position.y + 1.6, ped.position.z);
      this.to.set(pos.x, pos.y + 1.2, pos.z);
      if (!los(this.game, this.from, this.to)) continue;
      found.push({ ped, d2 });
    }
    found.sort((a, b) => a.d2 - b.d2);
    const out: Ped[] = [];
    for (let i = 0; i < found.length && i < MAX_PER_EVENT; i++) out.push(found[i].ped);
    return out;
  }

  private setAct(ped: Ped, act: 'angry' | 'stand', dur: number, yaw: number) {
    const beh = (this.game as any).pedestrians?.beh;
    if (beh && typeof beh.setAct === 'function') {
      beh.setAct(ped, act, dur, yaw);
      return;
    }
    ped.state = 'idle';
    ped.act = act;
    ped.actT = dur;
    ped.lookYaw = yaw;
    ped.yaw = yaw;
    ped.clip = null;
    ped.mode = 'ring';
    ped.arrive = null;
    ped.speedOv = 0;
    ped.cross = null;
    ped.goal = null;
  }

  private floater(text: string, ped: Ped, color: string) {
    const floaters = (this.game as any).floaters;
    if (floaters && typeof floaters.spawn === 'function') {
      this.to.set(ped.position.x, ped.position.y + 2.2, ped.position.z);
      floaters.spawn(text, this.to, color, 1.0);
    }
  }

  private onCrime(e: { heat: number; position: THREE.Vector3 }) {
    if (!e || e.heat <= 0 || !e.position) return;
    const district = this.districtOf(e.position.x, e.position.z);
    const seen = this.seers(e.position);
    if (seen.length === 0) return;
    const player = this.game.player;
    for (const ped of seen) {
      const hash = this.clothingHash(ped);
      if (!hash) continue;
      this.upsert(district, hash, 'grudge');
      this.grudgeSeen++;
      const yaw = Math.atan2(player.position.x - ped.position.x, player.position.z - ped.position.z);
      this.setAct(ped, 'angry', 3.5, yaw);
      this.floater('GLARE!', ped, '#ff8a5a');
      this.lastReactionAt = this.game.time;
    }
  }

  private onCash(e: { amount: number; reason: string }) {
    if (!e || typeof e.reason !== 'string') return;
    const r = e.reason.toLowerCase();
    for (const needle of HELP_REASONS) {
      if (r.includes(needle)) {
        this.recordHelp(this.game.player.position);
        return;
      }
    }
  }

  private recordHelp(pos: THREE.Vector3) {
    if (!pos) return;
    const district = this.districtOf(pos.x, pos.z);
    const seen = this.seers(pos);
    if (seen.length === 0) return;
    for (const ped of seen) {
      const hash = this.clothingHash(ped);
      if (!hash) continue;
      this.upsert(district, hash, 'kind');
      this.kindSeen++;
      this.favours.set(ped, { until: this.game.time + FAVOUR_SECS, reactedUntil: -1e9 });
      this.lastReactionAt = this.game.time;
    }
    for (const d of this.discounts()) {
      if (this.discountAnnounced.has(d)) continue;
      this.discountAnnounced.add(d);
      this.game.bus.emit('toast', { big: 'THE CITY REMEMBERS', small: `${d} peds wave - 5% discount unlocked there` });
    }
  }

  private pollWitnesses() {
    const witnesses = (this.game as any).witnesses;
    const list: any[] = witnesses?.witnesses;
    if (!Array.isArray(list) || list.length === 0) {
      this.processedWitnesses.clear();
      return;
    }
    for (const w of list) {
      if (!w || this.processedWitnesses.has(w) || !w.ped || typeof w.t !== 'number' || typeof w.delay !== 'number') continue;
      this.processedWitnesses.add(w);
      const hash = this.clothingHash(w.ped as Ped);
      if (!hash) continue;
      // Witnesses stores a district *name*; memories are keyed by district *key*.
      const district = this.districtOf(w.ped.position.x, w.ped.position.z);
      const stored = this.grudgeCountFor(district, hash);
      if (stored <= 0) continue;
      // One shared 4 s budget: WitnessMemory [W5] may already have taken some.
      const already = Math.max(0, w.delay - w.t);
      const reduction = Math.min(MAX_SPEEDUP - already, stored * 1);
      if (reduction <= 0) continue;
      w.t = Math.max(MIN_WITNESS_DELAY, w.t - reduction);
      this.lastSpeedup = reduction;
      this.speedups++;
    }
  }

  private pollFavours() {
    if (this.favours.size === 0) return;
    const now = this.game.time;
    const player = this.game.player;
    const peds: Ped[] = (this.game as any).pedestrians?.peds ?? [];
    for (const [ped, favour] of [...this.favours]) {
      if (now > favour.until || !ped.alive || !peds.includes(ped)) {
        this.favours.delete(ped);
        continue;
      }
      if (now < favour.reactedUntil) continue;
      const dx = ped.position.x - player.position.x;
      const dz = ped.position.z - player.position.z;
      if (dx * dx + dz * dz > FAVOUR_REACH * FAVOUR_REACH) continue;
      if (ped.state !== 'walk' && ped.state !== 'cross' && ped.state !== 'idle') continue;
      const yaw = Math.atan2(player.position.x - ped.position.x, player.position.z - ped.position.z);
      const sys = (this.game as any).pedestrians;
      if ((ped.state === 'walk' || ped.state === 'cross') && sys && typeof sys.goTo === 'function') {
        const len = Math.hypot(dx, dz) || 1;
        const px = ped.position.x - (dz / len) * 2.2;
        const pz = ped.position.z + (dx / len) * 2.2;
        if (!inBuilding(this.game, px, pz)) {
          sys.goTo(ped, px, pz, (q: Ped) => this.setAct(q, 'stand', 2.5, yaw), 1.4);
          this.floater('WAVE!', ped, '#8dff9a');
          this.lastReactionAt = now;
          favour.reactedUntil = now + REACT_COOLDOWN;
          continue;
        }
      }
      this.setAct(ped, 'stand', 2.5, yaw);
      this.floater('WAVE!', ped, '#8dff9a');
      this.lastReactionAt = now;
      favour.reactedUntil = now + REACT_COOLDOWN;
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const scale = typeof this.game.gfx.timeScale === 'number' ? this.game.gfx.timeScale : 1 / 60;
    this.clock += dt * scale;
    this.prune();
    this.witnessTimer += dt;
    if (this.witnessTimer >= 0.25) {
      this.witnessTimer = 0;
      this.pollWitnesses();
    }
    this.favourTimer += dt;
    if (this.favourTimer >= 1) {
      this.favourTimer = 0;
      this.pollFavours();
    }
  }
}
