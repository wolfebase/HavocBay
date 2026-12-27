// HAVOC BAY ONLINE — persistent guest identity + profiles (docs/MULTIPLAYER.md §9, [S3]).
// Guests only, no sign-in: a 256-bit device token (HttpOnly cookie, set in main.ts)
// is the identity. The server stores only sha256(token), never the token itself, and never the raw IP —
// bans key on sha256(ip + IP_SALT). Writes are debounced: savePlayer() only marks a row dirty, a 30 s
// timer (and disconnect / SIGTERM flush) merges the patch into the stored profile JSON in one transaction.
// Node 24 type stripping runs this directly, so no enums / namespaces / parameter properties.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

type Stmt = ReturnType<DatabaseSync['prepare']>;

/** Persisted profile fields (all optional; unknown keys are dropped on write). */
export interface PlayerProfile {
  lastPlace?: { x: number; y: number; z: number; yaw: number; camYaw: number; at: number; inCar: boolean };
  look?: unknown;
  cash?: number;
  bank?: number;
  respect?: number;
  skills?: unknown;
  garage?: unknown;
  properties?: unknown;
  outfits?: unknown;
  friends?: unknown;
  blocks?: unknown;
  crew?: unknown;
  settings?: unknown;
  playtime?: number;
}

export interface PlayerRow {
  id: number;
  name: string;
  created: number;
  lastSeen: number;
  flags: number;
  muteUntil: number;
  banUntil: number;
  profile: PlayerProfile;
}

export const PROFILE_KEYS: readonly (keyof PlayerProfile)[] = [
  'look', 'cash', 'bank', 'respect', 'skills', 'garage', 'properties', 'outfits', 'friends', 'blocks', 'crew', 'settings', 'playtime', 'lastPlace',
];

const FLUSH_MS = 30_000;
const PROFILE_MAX_BYTES = 16_384;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function isValidToken(v: unknown): v is string {
  return typeof v === 'string' && TOKEN_RE.test(v);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** IPs are only ever stored hashed: sha256(ip + IP_SALT). With no salt set the hash is still one-way. */
export function hashIp(ip: string): string {
  return createHash('sha256').update(`${ip}${process.env.IP_SALT ?? ''}`, 'utf8').digest('hex');
}

export function mintToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Parse an HTTP Cookie header into a name -> value map (first occurrence wins, values percent-decoded best-effort). */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    const raw = part.slice(eq + 1).trim();
    try { out[name] = decodeURIComponent(raw); } catch { out[name] = raw; }
  }
  return out;
}

function parseProfile(text: unknown): PlayerProfile {
  if (typeof text !== 'string' || text.length === 0) return {};
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, unknown> = {};
    for (const k of PROFILE_KEYS) {
      const v = (raw as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = v;
    }
    return out as PlayerProfile;
  } catch { return {}; }
}

/** Keep only whitelisted profile keys and enforce the size cap. Returns null when nothing is worth storing. */
function cleanPatch(patch: Record<string, unknown>): PlayerProfile | null {
  const out: Record<string, unknown> = {};
  for (const k of PROFILE_KEYS) {
    const v = patch[k];
    if (v !== undefined) out[k] = v;
  }
  if (Object.keys(out).length === 0) return null;
  try {
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') > PROFILE_MAX_BYTES) return null;
  } catch { return null; }
  return out as PlayerProfile;
}

interface RawRow {
  id: number; token_hash: string; name: string; created: number; last_seen: number;
  flags: number; mute_until: number; ban_until: number; profile: string;
}

function toRow(r: RawRow): PlayerRow {
  return {
    id: r.id, name: r.name, created: r.created, lastSeen: r.last_seen,
    flags: r.flags ?? 0, muteUntil: r.mute_until ?? 0, banUntil: r.ban_until ?? 0,
    profile: parseProfile(r.profile),
  };
}

export class PlayerDb {
  enabled: boolean;
  private readonly path: string;
  private db: DatabaseSync | null = null;
  private stmtByHash: Stmt | null = null;
  private stmtInsert: Stmt | null = null;
  private stmtById: Stmt | null = null;
  private stmtTouch: Stmt | null = null;
  private stmtRename: Stmt | null = null;
  private stmtMeta: Stmt | null = null;
  private stmtProfile: Stmt | null = null;
  private stmtReport: Stmt | null = null;
  private stmtBan: Stmt | null = null;
  private stmtBanGet: Stmt | null = null;
  private readonly dirty = new Map<number, PlayerProfile>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(dbPath?: string) {
    this.path = dbPath ?? process.env.DB_PATH ?? join(
      process.env.DATA_DIR ?? (process.env.DB_PATH ? dirname(process.env.DB_PATH) : './data'),
      'havoc.db',
    );
    try {
      try { mkdirSync(dirname(this.path), { recursive: true }); } catch { /* may be '.' already existing */ }
      this.db = new DatabaseSync(this.path);
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
      this.db.exec(`CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
        created INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        flags INTEGER DEFAULT 0, mute_until INTEGER DEFAULT 0, ban_until INTEGER DEFAULT 0,
        profile TEXT DEFAULT '{}')`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, reporter INTEGER NOT NULL,
        target INTEGER NOT NULL, reason TEXT NOT NULL, ctx TEXT DEFAULT '')`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS bans (
        ip_hash TEXT PRIMARY KEY, until INTEGER NOT NULL, reason TEXT DEFAULT '')`);
      this.prepare();
      this.enabled = true;
      this.timer = setInterval(() => { try { this.flush(); } catch (e) { console.error('[db] flush failed', e); } }, FLUSH_MS);
      this.timer.unref?.();
      console.log(`[db] opened ${this.path} (WAL)`);
    } catch (e) {
      // The room must keep working (ephemeral identities) if SQLite is unavailable on this box.
      console.warn(`[db] SQLite unavailable at ${this.path}; running without persistence: ${String(e)}`);
      this.db = null;
      this.enabled = false;
    }
  }

  /** Same connection for atomic guest upgrades and consistent online backups. */
  get storage(): DatabaseSync | null { return this.db; }

  private prepare(): void {
    const db = this.db!;
    this.stmtByHash = db.prepare('SELECT * FROM players WHERE token_hash = ?');
    this.stmtInsert = db.prepare('INSERT INTO players (token_hash, name, created, last_seen, profile) VALUES (?, ?, ?, ?, ?)');
    this.stmtById = db.prepare('SELECT * FROM players WHERE id = ?');
    this.stmtTouch = db.prepare('UPDATE players SET last_seen = ? WHERE id = ?');
    this.stmtRename = db.prepare('UPDATE players SET name = ? WHERE id = ?');
    this.stmtMeta = db.prepare('UPDATE players SET flags = ?, mute_until = ?, ban_until = ? WHERE id = ?');
    this.stmtProfile = db.prepare('UPDATE players SET profile = ?, last_seen = ? WHERE id = ?');
    this.stmtReport = db.prepare('INSERT INTO reports (at, reporter, target, reason, ctx) VALUES (?, ?, ?, ?, ?)');
    this.stmtBan = db.prepare('INSERT INTO bans (ip_hash, until, reason) VALUES (?, ?, ?) ON CONFLICT(ip_hash) DO UPDATE SET until = excluded.until, reason = excluded.reason');
    this.stmtBanGet = db.prepare('SELECT until, reason FROM bans WHERE ip_hash = ?');
  }

  /** Stored player for a device token, or null when the token is unknown / invalid / persistence is off. */
  loadPlayer(token: string): PlayerRow | null {
    if (!this.enabled || !this.stmtByHash || !isValidToken(token)) return null;
    try {
      const r = this.stmtByHash.get(hashToken(token)) as RawRow | undefined;
      return r ? toRow(r) : null;
    } catch (e) { console.error('[db] loadPlayer failed', e); return null; }
  }

  /** Create a new player row for a fresh token. On a unique-token race, returns the existing row. */
  createPlayer(token: string, name: string): PlayerRow | null {
    if (!this.enabled || !this.stmtInsert || !isValidToken(token)) return null;
    const now = Date.now();
    try {
      const info = this.stmtInsert.run(hashToken(token), name, now, now, '{}');
      const id = Number(info.lastInsertRowid);
      return { id, name, created: now, lastSeen: now, flags: 0, muteUntil: 0, banUntil: 0, profile: {} };
    } catch {
      return this.loadPlayer(token); // lost a race with a concurrent hello for the same token
    }
  }

  getPlayer(id: number): PlayerRow | null {
    if (!this.enabled || !this.stmtById) return null;
    try {
      const r = this.stmtById.get(id) as RawRow | undefined;
      return r ? toRow(r) : null;
    } catch { return null; }
  }

  markSeen(id: number): void {
    if (!this.enabled || !this.stmtTouch) return;
    try { this.stmtTouch.run(Date.now(), id); } catch { /* row may be gone; never fatal */ }
  }

  /** Immediate name update (hello with a new, valid display name for a returning token). */
  setPlayerName(id: number, name: string): void {
    if (!this.enabled || !this.stmtRename) return;
    try { this.stmtRename.run(name, id); } catch (e) { console.error('[db] setPlayerName failed', e); }
  }

  /** Immediate moderation meta (flags / mute / ban expiry). */
  setMeta(id: number, meta: { flags?: number; muteUntil?: number; banUntil?: number }): void {
    if (!this.enabled || !this.stmtMeta) return;
    const cur = this.getPlayer(id);
    if (!cur) return;
    try {
      this.stmtMeta.run(meta.flags ?? cur.flags, meta.muteUntil ?? cur.muteUntil, meta.banUntil ?? cur.banUntil, id);
    } catch (e) { console.error('[db] setMeta failed', e); }
  }

  /**
   * Debounced profile write: merges `patch` into the pending dirty entry for `id`; the merge with the
   * stored profile happens at flush time, inside one transaction. Safe to call at any rate.
   * TODO (later device code): attach a second device token to an existing player row so a profile can
   * be carried between devices without a sign-in; v1 keeps one token per player.
   */
  savePlayer(id: number, patch: Record<string, unknown>): void {
    if (!this.enabled || !Number.isInteger(id) || id <= 0) return;
    const clean = cleanPatch(patch);
    if (!clean) return;
    const prev = this.dirty.get(id);
    this.dirty.set(id, prev ? { ...prev, ...clean } : clean);
  }

  /** Flush one dirty player (disconnect). Other dirty rows stay pending for the 30 s timer. */
  flushPlayer(id: number): void {
    if (!this.enabled || !this.db) return;
    const patch = this.dirty.get(id);
    if (!patch) return;
    this.dirty.delete(id);
    try { this.writeProfile(id, patch); } catch (e) { console.error('[db] flushPlayer failed', e); } // a throw here froze the room's drop()
  }

  /** Flush every dirty row inside one transaction. Called by the 30 s timer and on SIGTERM. */
  flush(): void {
    if (!this.enabled || !this.db || this.dirty.size === 0) return;
    const entries = [...this.dirty.entries()];
    this.dirty.clear();
    try {
      this.db.exec('BEGIN');
      for (const [id, patch] of entries) this.writeProfile(id, patch);
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      // A failed flush must not lose the patches: re-queue them for the next timer pass.
      for (const [id, patch] of entries) {
        const cur = this.dirty.get(id);
        this.dirty.set(id, cur ? { ...cur, ...patch } : patch);
      }
      console.error('[db] flush transaction failed', e);
    }
  }

  private writeProfile(id: number, patch: PlayerProfile): void {
    if (!this.stmtProfile) return;
    const cur = this.getPlayer(id);
    if (!cur) return;
    const merged: PlayerProfile = { ...cur.profile, ...patch };
    this.stmtProfile.run(JSON.stringify(merged), Date.now(), id);
  }

  addReport(reporter: number, target: number, reason: string, ctx?: unknown): boolean {
    if (!this.enabled || !this.stmtReport) return false;
    let ctxText = '';
    if (ctx !== undefined) {
      try { ctxText = JSON.stringify(ctx).slice(0, 2000); } catch { ctxText = ''; }
    }
    try {
      this.stmtReport.run(Date.now(), reporter, target, String(reason ?? 'other').slice(0, 120), ctxText);
      return true;
    } catch (e) { console.error('[db] addReport failed', e); return false; }
  }

  /** Ban an IP hash until `until` (epoch ms). Pass an already-hashed value (see hashIp). */
  banIp(ipHash: string, until: number, reason: string): void {
    if (!this.enabled || !this.stmtBan) return;
    try { this.stmtBan.run(ipHash, until, reason.slice(0, 120)); } catch (e) { console.error('[db] banIp failed', e); }
  }

  /** Expiry (epoch ms) of the active ban for an IP hash, or 0 when unbanned / expired. */
  ipBanUntil(ipHash: string): number {
    if (!this.enabled || !this.stmtBanGet) return 0;
    try {
      const r = this.stmtBanGet.get(ipHash) as { until: number } | undefined;
      return r && r.until > Date.now() ? r.until : 0;
    } catch { return 0; }
  }

  /** Stop the flush timer, flush pending writes and close the database (SIGTERM path via main.ts). */
  shutdown(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    try { this.flush(); } catch (e) { console.error('[db] shutdown flush failed', e); }
    if (this.db) { try { this.db.close(); } catch { /* already closed */ } this.db = null; }
    this.enabled = false;
  }
}

/** The one process-wide database instance (server/db.ts is imported by room.ts only). */
export const db = new PlayerDb();
