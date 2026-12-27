// HAVOC BAY ONLINE — lobby + shards ([S8], docs/MULTIPLAYER.md §§4, 10).
// One Lobby owns every Room in the process: shard picking for GET /api/join, the
// /ws?shard= router, empty-shard reaping, the join queue when the process is full
// (or the event loop is too hot), and the 60 s metrics line. Rooms share the one
// db singleton (room.ts imports ./db.ts directly); no per-frame work lives here.
// Node 24 type stripping: no enums, no parameter properties, import type for types.
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { FULL_TEXT, Room } from './room.ts';

export const SHARD_CAP = 48; // players per shard (client avatar cap, MULTIPLAYER.md §10)
export const FILL_TO = 40; // fill-first: prefer shards below this before opening a new one
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1 (lookalikes)
export const EMPTY_MS = 5 * 60 * 1000; // empty shard closes after 5 minutes
export const QUEUE_EXPIRE_MS = 30 * 1000; // un-polled queue entry dies after 30 s
export const HOT_P99_MS = 40; // refuse new joins while event-loop p99 is above this
/** Tell a socket the city is full (a kick with a human sentence, never a bare close), then close it. */
export function closeFull(ws: WebSocket): void {
  try { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'kick', reason: 'full', text: FULL_TEXT })); } catch { /* gone */ }
  try { ws.close(1001, 'full'); } catch { /* gone */ }
}

export interface JoinOk { shard: string; url: string; }
export interface JoinFull { full: true; position: number; queue: string; }
export interface JoinError { error: string; }
export type JoinResult = JoinOk | JoinFull | JoinError;

export interface ShardStatus { id: string; players: number; private: boolean; }
export interface LobbyStatus { shards: ShardStatus[]; total: number; }

interface ShardRec { room: Room; isPrivate: boolean; createdAt: number; }
interface QueueEntry { id: string; lastPoll: number; }

export interface LobbyOpts {
  maxShards?: number;
  maxPlayers?: number; // total process cap (MAX_PLAYERS); default 400 per [S8]
  shardCap?: number; // per-shard cap; default SHARD_CAP
  emptyMs?: number;
  metricsMs?: number;
}

export class Lobby {
  readonly maxShards: number;
  readonly maxPlayers: number;
  readonly shardCap: number;
  private readonly emptyMs: number;
  private readonly metricsMs: number;
  private readonly shards = new Map<string, ShardRec>();
  private readonly queue: QueueEntry[] = [];
  private readonly partyShards = new Map<string, string>(); // party key -> shard id ([N20] fills this)
  private nextPublic = 2; // 'main' is the first public shard, then shard-2, shard-3, ...
  private queueSeq = 0;
  private readonly delay = monitorEventLoopDelay({ resolution: 10 });
  private metricsTimer: ReturnType<typeof setInterval> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private lastMsgs = 0;
  private lastBytes = 0;
  private readonly lastBytesByShard = new Map<string, number>();
  private lastMetricsAt = Date.now();

  constructor(opts: LobbyOpts = {}) {
    this.maxShards = Number.isFinite(opts.maxShards) && (opts.maxShards as number) > 0 ? Math.floor(opts.maxShards as number) : 8;
    this.maxPlayers = Number.isFinite(opts.maxPlayers) && (opts.maxPlayers as number) > 0 ? Math.floor(opts.maxPlayers as number) : 400;
    this.shardCap = Number.isFinite(opts.shardCap) && (opts.shardCap as number) > 0 ? Math.floor(opts.shardCap as number) : SHARD_CAP;
    this.emptyMs = opts.emptyMs && opts.emptyMs > 0 ? opts.emptyMs : EMPTY_MS;
    this.metricsMs = opts.metricsMs && opts.metricsMs > 0 ? opts.metricsMs : 60_000;
    this.delay.enable();
    this.lastMetricsAt = Date.now();
  }

  /** Start the metrics + empty-shard sweep timers (unref'd: they never hold the process open alone). */
  start(): void {
    if (this.metricsTimer) return;
    this.metricsTimer = setInterval(() => this.logMetrics(), this.metricsMs);
    this.metricsTimer.unref?.();
    this.sweepTimer = setInterval(() => this.reapEmpty(), 30_000);
    this.sweepTimer.unref?.();
  }

  shutdown(): void {
    if (this.metricsTimer) { clearInterval(this.metricsTimer); this.metricsTimer = null; }
    if (this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = null; }
    this.delay.disable();
    for (const rec of this.shards.values()) { try { rec.room.shutdown(); } catch { /* already down */ } }
    this.shards.clear();
    this.queue.length = 0;
    this.partyShards.clear();
  }

  /** Party registry for [N20] Social: a party that is already in a shard, so a
   *  friend joining by party key lands in the same city. Keys are opaque strings. */
  registerParty(key: string, shardId: string): void {
    if (key && this.shards.has(shardId)) this.partyShards.set(key, shardId);
  }
  unregisterParty(key: string): void { this.partyShards.delete(key); }

  get(id: string): Room | undefined { return this.shards.get(id)?.room; }
  totalPlayers(): number { let n = 0; for (const r of this.shards.values()) n += r.room.clients.size; return n; }
  shardCount(): number { return this.shards.size; }
  p99Ms(): number { return this.delay.percentile(99) / 1e6; } // the histogram is in nanoseconds
  overloaded(): boolean { return this.totalPlayers() >= 32 && this.p99Ms() > HOT_P99_MS; } // never refuse a small room over a GC pause

  status(): LobbyStatus {
    const shards: ShardStatus[] = [];
    for (const [id, rec] of this.shards) if (!rec.isPrivate) shards.push({ id, players: rec.room.clients.size, private: false });
    return { shards, total: this.totalPlayers() };
  }

  /** Health fields merged into /healthz by main.ts. */
  health(): { shards: number; players: number; p99Ms: number; overloaded: boolean } {
    return { shards: this.shards.size, players: this.totalPlayers(), p99Ms: Math.round(this.p99Ms() * 10) / 10, overloaded: this.overloaded() };
  }

  who(): { name: string; x: number; z: number }[] {
    const out: { name: string; x: number; z: number }[] = [];
    for (const rec of this.shards.values()) if (!rec.isPrivate) out.push(...rec.room.who());
    return out;
  }

  /** GET /api/join?party=<id>&code=<code> (&queue=<id> to re-poll). Pure picking: creates
   *  a shard on demand, or queues when full / hot. Never throws on bad input. */
  join(q: URLSearchParams): JoinResult {
    this.pruneQueue();
    const queueId = q.get('queue');
    if (queueId) {
      const idx = this.queue.findIndex((e) => e.id === queueId);
      if (idx >= 0) {
        const entry = this.queue[idx];
        entry.lastPoll = Date.now();
        // Only the head of the queue may take a freed slot (FIFO), and only if
        // capacity really exists right now.
        if (idx === 0 && !this.overloaded() && this.hasCapacity()) {
          this.queue.splice(0, 1);
          return this.pick(q);
        }
        return { full: true, position: idx + 1, queue: entry.id };
      }
      // Unknown / expired entry: fall through and treat as a fresh request.
    }
    if (this.overloaded() || !this.hasCapacity()) return this.enqueue();
    return this.pick(q);
  }

  /** Route a /ws upgrade to one shard. No ?shard= (or an unknown id) goes through
   *  the same picker as /api/join, so direct connects land in a lively city too. */
  route(ws: WebSocket, req: IncomingMessage): void {
    let id = '';
    try { id = new URL(req.url ?? '/', 'http://x').searchParams.get('shard') ?? ''; } catch { /* bad url */ }
    const room = id ? this.shards.get(id)?.room : undefined;
    if (room && room.clients.size < room.maxPlayers && this.totalPlayers() < this.maxPlayers) {
      room.add(ws, req);
      return;
    }
    if (id && room) { // named shard exists but is full / process full: reject as full, do not strand them elsewhere
      closeFull(ws);
      return;
    }
    if (!id || !room) {
      // Picker fallback. If we are full/hot, close as full rather than accept a
      // connection no shard can hold; /api/join is the path that offers a queue.
      if (this.overloaded() || !this.hasCapacity()) { closeFull(ws); return; }
      const picked = this.pick(new URLSearchParams());
      if ('shard' in picked && picked.shard) {
        const target = this.shards.get(picked.shard)?.room;
        if (target) { target.add(ws, req); return; }
      }
      closeFull(ws);
    }
  }

  // --- internals -----------------------------------------------------------

  private hasCapacity(): boolean {
    if (this.totalPlayers() >= this.maxPlayers) return false;
    if (this.shards.size < this.maxShards) return true;
    for (const rec of this.shards.values()) if (rec.room.clients.size < this.shardCap) return true;
    return false;
  }

  private pick(q: URLSearchParams): JoinResult {
    // 1) A party's shard (registered, or the party param naming a shard directly).
    const party = (q.get('party') ?? '').trim();
    if (party) {
      const target = this.partyShards.get(party) ?? (this.shards.has(party) ? party : '');
      if (target) {
        const rec = this.shards.get(target);
        if (rec && rec.room.clients.size < rec.room.maxPlayers) return this.ok(target);
        // Party shard is full: fall through to a fresh shard rather than queueing.
      }
    }
    // 2) Private shard by 5-letter code, created on demand.
    const code = (q.get('code') ?? '').trim().toUpperCase();
    if (code) {
      if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) return { error: 'bad code' };
      const existing = this.shards.get(code);
      if (existing?.isPrivate && existing.room.clients.size < existing.room.maxPlayers) return this.ok(code);
      if (!existing) {
        const made = this.createShard(code, true);
        if (made) return this.ok(code);
      }
      // Private shard exists but full, or no shard slot left: queue, never silently
      // drop a private-code joiner into a public city.
      return this.enqueue();
    }
    // 3) Fill-first: the fullest public shard below FILL_TO (lively city first).
    let best: { id: string; players: number } | null = null;
    for (const [id, rec] of this.shards) {
      if (rec.isPrivate) continue;
      const n = rec.room.clients.size;
      if (n < Math.min(FILL_TO, this.shardCap) && (!best || n > best.players)) best = { id, players: n };
    }
    if (best) return this.ok(best.id);
    // 4) New public shard, if the process has one to spare.
    const made = this.createShard('', false);
    if (made) return this.ok(made);
    // 5) No shard slot left: a public shard with room below the hard cap beats queueing.
    for (const [id, rec] of this.shards) {
      if (!rec.isPrivate && rec.room.clients.size < rec.room.maxPlayers) return this.ok(id);
    }
    return this.enqueue();
  }

  private ok(shard: string): JoinOk {
    return { shard, url: `/ws?shard=${encodeURIComponent(shard)}` };
  }

  private createShard(id: string, isPrivate: boolean): string | null {
    if (this.shards.size >= this.maxShards) return null;
    let shardId = id;
    if (!isPrivate) {
      if (this.shards.size === 0) shardId = 'main';
      else shardId = `shard-${this.nextPublic++}`;
      while (this.shards.has(shardId)) shardId = `shard-${this.nextPublic++}`;
    } else if (this.shards.has(shardId)) {
      return null;
    }
    const room = new Room(this.shardCap, shardId);
    room.start();
    this.shards.set(shardId, { room, isPrivate, createdAt: Date.now() });
    console.log(`[lobby] shard ${shardId} opened (${isPrivate ? 'private' : 'public'}, ${this.shards.size}/${this.maxShards})`);
    return shardId;
  }

  private enqueue(): JoinFull {
    this.queueSeq++;
    const id = `q-${this.queueSeq.toString(36)}${Date.now().toString(36).slice(-4)}`;
    this.queue.push({ id, lastPoll: Date.now() });
    console.log(`[lobby] queue: #${this.queue.length} waiting (total ${this.totalPlayers()}/${this.maxPlayers})`);
    return { full: true, position: this.queue.length, queue: id };
  }

  private pruneQueue(): void {
    const now = Date.now();
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (now - this.queue[i].lastPoll > QUEUE_EXPIRE_MS) this.queue.splice(i, 1);
    }
  }

  /** Close empty shards older than emptyMs, always keeping one public shard warm. */
  private reapEmpty(): void {
    const now = Date.now();
    let publicLeft = 0;
    for (const rec of this.shards.values()) if (!rec.isPrivate) publicLeft++;
    for (const [id, rec] of [...this.shards]) {
      if (rec.room.clients.size > 0 || now - rec.createdAt <= this.emptyMs) continue;
      if (!rec.isPrivate && publicLeft <= 1) continue; // keep the last public shard warm
      try { rec.room.shutdown(); } catch { /* already down */ }
      this.shards.delete(id);
      if (!rec.isPrivate) publicLeft--;
      console.log(`[lobby] empty shard ${id} closed`);
    }
  }

  private logMetrics(): void {
    let msgs = 0;
    let bytes = 0;
    const secs = Math.max(1, Math.round((Date.now() - this.lastMetricsAt) / 1000));
    const perShard: string[] = [];
    for (const [id, rec] of this.shards) {
      msgs += rec.room.msgsIn;
      bytes += rec.room.bytesOut;
      const prev = this.lastBytesByShard.get(id) ?? rec.room.bytesOut;
      perShard.push(`${id}=${Math.round((rec.room.bytesOut - prev) / secs)}B/s`);
      this.lastBytesByShard.set(id, rec.room.bytesOut);
    }
    for (const id of [...this.lastBytesByShard.keys()]) if (!this.shards.has(id)) this.lastBytesByShard.delete(id);
    const msgsPerSec = Math.round((msgs - this.lastMsgs) / secs);
    const bytesPerSec = Math.round((bytes - this.lastBytes) / secs);
    this.lastMsgs = msgs;
    this.lastBytes = bytes;
    this.lastMetricsAt = Date.now();
    console.log(`[lobby] metrics players=${this.totalPlayers()} shards=${this.shards.size} queued=${this.queue.length} msgs/s=${msgsPerSec} bytes/s=${bytesPerSec} ${perShard.join(' ')} p99=${this.p99Ms().toFixed(1)}ms`);
    this.delay.reset(); // p99 over the last interval, not since boot (one slow start-up must not mark us overloaded forever)
  }
}

export function isShardCode(v: unknown): boolean {
  return typeof v === 'string' && /^[A-HJ-NP-Z2-9]{5}$/.test(v.toUpperCase());
}
