/**
 * S417 [N3] — NetStorage: online play never touches your single-player save.
 *
 * This module has one deliberate side effect, and it runs at import time:
 * when the page was opened with `?online` (the same flag `Net` uses to pick
 * `mode = 'ws'`), every game-owned localStorage key is redirected to a
 * separate `mp:` namespace, so the 300+ call sites that write
 * `havocbay-*` / `hb.*` / `hb_*` / `hb-...` keep working unchanged while
 * online progress can never pollute (or be polluted by) a solo save.
 *
 * The patch is installed on `Storage.prototype`, so it covers both
 * `localStorage` and `sessionStorage`. Keys that are already net-scoped
 * (`hb.net.*`, anything already starting with `mp:`) pass through
 * untouched, and keys belonging to other apps are never redirected.
 *
 * The `NetStorage` class below is a normal zero-cost System: it only
 * registers `game.netStorage` and answers `debug()`. The redirect itself
 * is the module side effect, not the class, because it must be in place
 * before the Game constructor runs — Game.ts imports evaluate first, so
 * an import line for this file is enough. See docs/MULTIPLAYER.md 5.2.
 */
import type { Game, System } from '../core/Game';

export const NET_PREFIX = 'mp:';
const NET_SCOPED_PREFIX = 'hb.net.';
let activePrefix = NET_PREFIX;
/** Keep account-specific local progress separate on a shared browser. Scope is a public random label. */
export function setNetScope(scope: string): void {
  activePrefix = /^[a-f0-9]{24}$/.test(scope) ? NET_PREFIX + '@' + scope + ':' : NET_PREFIX;
}

/** Match pickNetMode, including the production default at the bare site URL. */
export function isOnlineQuery(): boolean {
  try {
    if (typeof location === 'undefined') return false;
    const query = new URLSearchParams(location.search);
    if (query.has('auto') || query.has('offline')) return false;
    return query.has('online') || (!!import.meta.env?.PROD && query.get('net') !== 'loop');
  } catch {
    return false;
  }
}

/** Game-owned key families that must stay out of a single-player save. */
export function isGameKey(key: string): boolean {
  return key.startsWith('havocbay')
    || key.startsWith('hb.')
    || key.startsWith('hb_')
    || key.startsWith('hb-');
}

/** Already-namespaced keys: never redirect them again. */
export function isNetScopedKey(key: string): boolean {
  return key.startsWith(NET_PREFIX) || key.startsWith(NET_SCOPED_PREFIX);
}

/** True when a logical key should be read/written under `mp:<key>`. */
export function shouldPrefix(key: string): boolean {
  return isGameKey(key) && !isNetScopedKey(key);
}

/** Logical key as game code sees it -> physical key on disk. */
export function toPhysicalKey(key: string): string {
  return shouldPrefix(key) ? activePrefix + key : key;
}

/** Physical key from storage -> logical key game code expects. */
export function toLogicalKey(key: string): string {
  return key.startsWith(activePrefix) ? key.slice(activePrefix.length) : key;
}

interface StorageCounts { reads: number; writes: number; removes: number; keyScans: number; }

const counts: StorageCounts = { reads: 0, writes: 0, removes: 0, keyScans: 0 };

/** Total redirected key accesses since the patch was installed. */
export function prefixedCount(): number {
  return counts.reads + counts.writes + counts.removes + counts.keyScans;
}

export function storageCounts(): Readonly<StorageCounts> {
  return counts;
}

/** Whether the `mp:` redirect is installed in this page load. */
export let netStorageActive = false;

interface OriginalStorage {
  getItem: Storage['getItem'];
  setItem: Storage['setItem'];
  removeItem: Storage['removeItem'];
  key: Storage['key'];
}

let originals: OriginalStorage | null = null;

/**
 * Install the redirect once. A second import / HMR re-evaluation is a
 * no-op (guarded on `globalThis.__hbNetStorage`), and a page without
 * `Storage.prototype` (SSR / odd test runners) simply stays unpatched.
 */
export function installNetStorage(): boolean {
  if (netStorageActive) return true;
  const g = globalThis as { __hbNetStorage?: boolean };
  if (g.__hbNetStorage) { netStorageActive = true; return true; }
  if (typeof Storage === 'undefined' || typeof Storage.prototype.getItem !== 'function') return false;
  if (!isOnlineQuery()) return false;

  const proto = Storage.prototype;
  // Capture the unbound methods: they must be called with the real
  // storage instance as `this` (binding to `proto` would break every call).
  const origGet: Storage['getItem'] = proto.getItem;
  const origSet: Storage['setItem'] = proto.setItem;
  const origRemove: Storage['removeItem'] = proto.removeItem;
  const origKey: Storage['key'] = proto.key;
  originals = { getItem: origGet, setItem: origSet, removeItem: origRemove, key: origKey };

  proto.getItem = function (this: Storage, key: string): string | null {
    const physical = toPhysicalKey(String(key));
    if (physical !== key) counts.reads++;
    return origGet.call(this, physical);
  };
  proto.setItem = function (this: Storage, key: string, value: string): void {
    const physical = toPhysicalKey(String(key));
    if (physical !== key) counts.writes++;
    origSet.call(this, physical, value);
  };
  proto.removeItem = function (this: Storage, key: string): void {
    const physical = toPhysicalKey(String(key));
    if (physical !== key) counts.removes++;
    origRemove.call(this, physical);
  };
  // `key(i)` returns physical names, which would hide `mp:` entries from
  // callers that scan storage (e.g. Profile.dump() looking for
  // `hb.profile.*`). Hand back the logical name instead.
  proto.key = function (this: Storage, index: number): string | null {
    const physical = origKey.call(this, index);
    if (physical === null) return null;
    const logical = toLogicalKey(physical);
    if (logical !== physical) counts.keyScans++;
    return logical;
  };

  g.__hbNetStorage = true;
  netStorageActive = true;
  return true;
}

// The whole point: patch at module evaluation, before Game constructs.
installNetStorage();

/**
 * Zero-cost System wrapper so `game.netStorage.debug()` exists for the
 * on-air test and for other net systems to ask "are we namespaced?".
 */
export class NetStorage implements System {
  private readonly game: Game;

  constructor(game: Game) {
    this.game = game;
    (game as any).netStorage = this;
  }

  // The redirect is a module-level patch, not per-frame work: nothing to do.
  update(): void {}

  /** The active redirect, for code that needs to bypass it deliberately. */
  get isActive(): boolean {
    return netStorageActive;
  }

  /** Physical storage key for a logical game key (identity offline). */
  physicalKey(key: string): string {
    return netStorageActive ? toPhysicalKey(key) : key;
  }

  /**
   * Remove every `mp:` key and nothing else. Offline this is a no-op
   * (there is no online namespace to clear). Uses the captured originals
   * so the sweep cannot be re-prefixed into a double namespace.
   */
  wipeOnline(): number {
    if (!netStorageActive || !originals || typeof localStorage === 'undefined') return 0;
    const victims: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = originals.key.call(localStorage, i);
        if (k !== null && k.startsWith(NET_PREFIX)) victims.push(k);
      }
    } catch {
      return 0;
    }
    let removed = 0;
    for (const k of victims) {
      try { originals.removeItem.call(localStorage, k); removed++; } catch { /* one bad key must not stop the sweep */ }
    }
    return removed;
  }

  /** Last resort: unpatch Storage.prototype and restore the originals. */
  uninstall(): boolean {
    if (!netStorageActive || !originals || typeof Storage === 'undefined') return false;
    const proto = Storage.prototype;
    proto.getItem = originals.getItem;
    proto.setItem = originals.setItem;
    proto.removeItem = originals.removeItem;
    proto.key = originals.key;
    originals = null;
    netStorageActive = false;
    const g = globalThis as { __hbNetStorage?: boolean };
    delete g.__hbNetStorage;
    return true;
  }

  debug(): { active: boolean; visible: boolean; prefixed: number; reads: number; writes: number; removes: number; keyScans: number; onlineQuery: boolean } {
    return {
      active: netStorageActive,
      visible: false,
      prefixed: prefixedCount(),
      reads: counts.reads,
      writes: counts.writes,
      removes: counts.removes,
      keyScans: counts.keyScans,
      onlineQuery: isOnlineQuery(),
    };
  }
}
