import type { Game } from '../core/Game';
import type { System } from '../core/Game';

/**
 * S414 [F2] - Profile: one home for every saved value.
 *
 * A persistence facade for new features, replacing raw localStorage at
 * call sites. Each namespace is one JSON object under `hb.profile.<ns>`,
 * loaded lazily on first access and written at most once per second
 * (dirty flag flushed from update(), plus immediately on tab-hide).
 *
 * Values must be JSON-safe (null, finite number, string, boolean, array,
 * plain object). Functions, undefined, bigint, symbols, non-finite
 * numbers, class instances and circular structures are refused, so a
 * bad set() can never corrupt a namespace. `online.*` namespaces are
 * reserved for the net layer but are readable/writable here too.
 *
 * No meshes, no lights, no per-frame allocation when nothing is dirty:
 * update() is a single timer check. Registered first among the
 * addSystem block so later systems can read game.profile at boot.
 */
export type ProfileListener = (key: string, value: unknown) => void;

const PREFIX = 'hb.profile.';
const FLUSH_SECONDS = 1;
const MAX_DEPTH = 32;
const MAX_KEYS = 500;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Returns true only for values JSON round-trips losslessly. */
function isJsonSafe(v: unknown, seen: Set<object>, depth: number): boolean {
  if (v === null) return true;
  switch (typeof v) {
    case 'string':
    case 'boolean': return true;
    case 'number': return Number.isFinite(v);
    case 'object': {
      if (depth > MAX_DEPTH || seen.has(v)) return false;
      seen.add(v);
      const ok = Array.isArray(v)
        ? v.every((item) => isJsonSafe(item, seen, depth + 1))
        : isPlainObject(v) && Object.values(v as Record<string, unknown>).every((item) => isJsonSafe(item, seen, depth + 1));
      seen.delete(v);
      return ok;
    }
    default: return false; // undefined, function, bigint, symbol
  }
}

/** Deep clone through JSON (only called on values already proven JSON-safe). */
function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

export class Profile implements System {
  private game: Game;
  private cache = new Map<string, Record<string, unknown>>();
  private dirty = new Set<string>();
  private listeners = new Map<string, Set<ProfileListener>>();
  private flushTimer = 0;
  private warnedCorrupt = new Set<string>();
  private warnedStorage = false;
  private loads = 0;
  private writes = 0;
  private rejected = 0;
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).profile = this;
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('beforeunload', this.onUnload);
  }

  private onVisibility = () => {
    if (document.visibilityState === 'hidden') this.flush();
  };

  private onUnload = () => this.flush();

  private static validName(name: string): boolean {
    return typeof name === 'string' && name.length > 0 && name.length <= 64 && !/[\s/\\<>]/.test(name);
  }

  private load(ns: string): Record<string, unknown> {
    const hit = this.cache.get(ns);
    if (hit) return hit;
    this.loads++;
    let data: Record<string, unknown> = {};
    try {
      const raw = localStorage.getItem(PREFIX + ns);
      if (raw !== null && raw !== '') {
        const parsed: unknown = JSON.parse(raw);
        if (isPlainObject(parsed) && Object.keys(parsed).length <= MAX_KEYS) data = parsed;
        else if (!this.warnedCorrupt.has(ns)) {
          this.warnedCorrupt.add(ns);
          console.warn(`[profile] namespace "${ns}" held a non-object; reset to empty`);
        }
      }
    } catch {
      if (!this.warnedCorrupt.has(ns)) {
        this.warnedCorrupt.add(ns);
        console.warn(`[profile] namespace "${ns}" was corrupt or storage unavailable; starting empty`);
      }
      data = {};
    }
    this.cache.set(ns, data);
    return data;
  }

  /** Read a value, or `def` when the namespace/key is absent. */
  get<T>(ns: string, key: string, def: T): T {
    if (!Profile.validName(ns) || typeof key !== 'string' || key === '') return def;
    const data = this.load(ns);
    if (!Object.prototype.hasOwnProperty.call(data, key)) return def;
    const value = data[key];
    return isJsonSafe(value, new Set(), 0) ? clone(value as T) : def;
  }

  has(ns: string, key: string): boolean {
    return Profile.validName(ns) && typeof key === 'string' && key !== ''
      && Object.prototype.hasOwnProperty.call(this.load(ns), key);
  }

  /** Store a JSON-safe value. Returns false (and counts a rejection) otherwise. */
  set(ns: string, key: string, value: unknown): boolean {
    if (!Profile.validName(ns) || typeof key !== 'string' || key === '' || !isJsonSafe(value, new Set(), 0)) {
      this.rejected++;
      return false;
    }
    const data = this.load(ns);
    const next = clone(value);
    if (Object.prototype.hasOwnProperty.call(data, key)
      && JSON.stringify(data[key]) === JSON.stringify(next)) return true;
    data[key] = next;
    this.dirty.add(ns);
    this.notify(ns, key, next);
    return true;
  }

  /** Delete one key; the namespace is written on the next flush. */
  remove(ns: string, key: string): boolean {
    if (!Profile.validName(ns) || typeof key !== 'string' || !this.has(ns, key)) return false;
    delete this.load(ns)[key];
    this.dirty.add(ns);
    this.notify(ns, key, undefined);
    return true;
  }

  /** Subscribe to every change in a namespace. Returns an unsubscribe function. */
  subscribe(ns: string, fn: ProfileListener): () => void {
    if (!Profile.validName(ns) || typeof fn !== 'function') return () => undefined;
    let set = this.listeners.get(ns);
    if (!set) { set = new Set(); this.listeners.set(ns, set); }
    set.add(fn);
    return () => { set!.delete(fn); if (set!.size === 0) this.listeners.delete(ns); };
  }

  /** Namespaces loaded into memory this session, sorted. */
  namespaces(): string[] {
    return [...this.cache.keys()].sort();
  }

  /** Every persisted namespace (scans storage keys), deep-cloned, for future sync. */
  dump(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX)) this.load(k.slice(PREFIX.length));
      }
    } catch { /* storage unavailable: dump what is cached */ }
    for (const [ns, data] of this.cache) out[ns] = clone(data);
    return out;
  }

  /** Write every dirty namespace now. Returns how many were written. */
  flush(): number {
    if (this.dirty.size === 0) return 0;
    let written = 0;
    for (const ns of this.dirty) {
      const data = this.cache.get(ns);
      if (!data) continue;
      try {
        localStorage.setItem(PREFIX + ns, JSON.stringify(data));
        written++;
      } catch {
        if (!this.warnedStorage) {
          this.warnedStorage = true;
          console.warn('[profile] localStorage write failed (quota/full/blocked); values kept in memory');
        }
      }
    }
    this.writes += written;
    this.dirty.clear();
    return written;
  }

  update(dt: number): void {
    if (this.dirty.size === 0) return;
    this.flushTimer += dt;
    if (this.flushTimer >= FLUSH_SECONDS) {
      this.flushTimer = 0;
      this.flush();
    }
  }

  private notify(ns: string, key: string, value: unknown): void {
    const set = this.listeners.get(ns);
    if (!set) return;
    for (const fn of set) {
      try { fn(key, clone(value)); } catch (e) { console.warn('[profile] listener threw', e); }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.flush();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('beforeunload', this.onUnload);
    this.listeners.clear();
  }

  debug() {
    return {
      active: true,
      visible: false,
      namespaces: this.namespaces().length,
      dirty: this.dirty.size,
      loads: this.loads,
      writes: this.writes,
      rejected: this.rejected,
    };
  }
}
