// HAVOC BAY ONLINE — structural flood control only (docs/MULTIPLAYER.md §11, S448).
// Owner decision: NO chat moderation in v1. This module enforces rate limits, length
// caps and character stripping, plus per-player block sets. The obscenity filter is
// built but OFF unless CHAT_FILTER=1; chat logging is OFF unless LOG_CHAT=1.
// No DOM, no enums, no parameter properties (Node type-stripping runs this file).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIMITS } from '../src/net/protocol.ts';
import type { Channel } from '../src/net/protocol.ts';
import { RegExpMatcher, TextCensor, asteriskCensorStrategy, englishDataset, englishRecommendedTransformers } from 'obscenity';

// Control characters, zero-width / bidi-override characters and the BOM never
// reach other players: they hide text, spoof direction, or break nameplates.
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const NEWLINES_RE = /\n{4,}/g;

export const SAFETY = {
  CHAT_BURST: 4, // chat token bucket capacity
  CHAT_REFILL_MS: 1200, // one chat token per 1.2 s
  GLOBAL_REFILL_MS: 10000, // global channel: one accepted message per 10 s
  DUP_WINDOW_MS: 8000, // identical chat text from one player within 8 s is dropped
  EMOTE_REFILL_MS: 1000, // one emote per second
  JSON_PER_SEC: 80, // (30 disconnected a phone holding FIRE while wanted: shots + cop positions + pings) more JSON messages than this in a second -> disconnect (4008)
  STATE_PER_SEC: 40, // more binary STATE packets than this in a second -> extras ignored
  DEFAULT_GLOBAL_SLOW_SEC: 10,
} as const;

/** A simple token bucket refilled continuously. `take` returns true when a token was spent. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(capacity: number, refillMs: number, now: number = Date.now()) {
    this.capacity = capacity;
    this.refillMs = refillMs;
    this.tokens = capacity;
    this.last = now;
  }

  readonly capacity: number;
  readonly refillMs: number;

  take(now: number = Date.now()): boolean {
    if (now > this.last) {
      this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) / this.refillMs);
      this.last = now;
    }
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Milliseconds until the next whole token is available (0 when a token is ready). */
  waitMs(now: number = Date.now()): number {
    if (now > this.last) {
      this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) / this.refillMs);
      this.last = now;
    }
    return this.tokens >= 1 ? 0 : Math.ceil((1 - this.tokens) * this.refillMs);
  }
}

/** Strips unsafe characters, collapses >3 consecutive newlines to 3, trims and caps. */
export function sanitizeChatText(raw: string, max: number = LIMITS.CHAT_MAX): string {
  return raw.replace(STRIP_RE, '').replace(NEWLINES_RE, '\n\n\n').trim().slice(0, max);
}

/** NFKC (fullwidth letters become ASCII), strips control / zero-width / bidi characters, keeps only [A-Za-z0-9_ ] and
 * collapses whitespace. Length (2..16), the guest fallback and room uniqueness stay the caller's job (room.ts). */
export function cleanName(raw: string): string {
  let s = String(raw ?? '').slice(0, 200);
  try { s = s.normalize('NFKC'); } catch { /* lone surrogates: keep as is, the filter below drops them */ }
  return s.replace(STRIP_RE, '').replace(/[^A-Za-z0-9_ ]/g, '').replace(/\s+/g, ' ').trim();
}

export type ChatVerdict = 'ok' | 'burst' | 'global' | 'dup';

/**
 * All flood-control state for one connection. One instance per Client in room.ts;
 * created on connect, dropped with the client. No timers, no allocation per check
 * beyond the small blocked Set.
 */
export class ConnSafety {
  private readonly chatBucket = new TokenBucket(SAFETY.CHAT_BURST, SAFETY.CHAT_REFILL_MS);
  private readonly emoteBucket = new TokenBucket(1, SAFETY.EMOTE_REFILL_MS);
  private lastGlobalAt = 0;
  private readonly blockedSet = new Set<number>();
  private lastChatText = '';
  private lastChatAt = 0;
  private jsonWindowStart = 0;
  private jsonCount = 0;
  private stateWindowStart = 0;
  private stateCount = 0;

  /**
   * Chat gate. Spends a chat token first; the global channel additionally needs a
   * global token (refill slowed to `globalSlowSec` when the room sets one) and the
   * same text twice inside the duplicate window is dropped without spending.
   */
  checkChat(ch: Channel, text: string, globalSlowSec: number = SAFETY.DEFAULT_GLOBAL_SLOW_SEC, now: number = Date.now()): ChatVerdict {
    if (text.length > 6 && text === this.lastChatText && now - this.lastChatAt < SAFETY.DUP_WINDOW_MS) return 'dup';
    if (ch === 'global' && globalSlowSec > 0 && now - this.lastGlobalAt < globalSlowSec * 1000) return 'global';
    if (!this.chatBucket.take(now)) return 'burst';
    if (ch === 'global') this.lastGlobalAt = now;
    this.lastChatText = text;
    this.lastChatAt = now;
    return 'ok';
  }

  /** Emotes: one per second. */
  allowEmote(now: number = Date.now()): boolean {
    return this.emoteBucket.take(now);
  }

  /** All JSON text frames: at most JSON_PER_SEC per rolling second; excess is fatal. */
  allowJson(now: number = Date.now()): boolean {
    if (now - this.jsonWindowStart >= 1000) {
      this.jsonWindowStart = now;
      this.jsonCount = 0;
    }
    this.jsonCount += 1;
    return this.jsonCount <= SAFETY.JSON_PER_SEC;
  }

  /** Binary STATE: at most STATE_PER_SEC per rolling second; extras are ignored. */
  allowState(now: number = Date.now()): boolean {
    if (now - this.stateWindowStart >= 1000) {
      this.stateWindowStart = now;
      this.stateCount = 0;
    }
    this.stateCount += 1;
    return this.stateCount <= SAFETY.STATE_PER_SEC;
  }

  /** Personal block: deliveries between a blocked pair are dropped both ways. */
  setBlock(id: number, on: boolean): void {
    if (on) this.blockedSet.add(id);
    else this.blockedSet.delete(id);
  }

  isBlocked(id: number): boolean {
    return this.blockedSet.has(id);
  }

  get blocked(): ReadonlySet<number> {
    return this.blockedSet;
  }

}

/** pairOk needs both sides' ids, so room.ts checks `isBlocked` on both directions. */
export function pairAllowed(a: ConnSafety, aId: number, b: ConnSafety, bId: number): boolean {
  return !a.isBlocked(bId) && !b.isBlocked(aId);
}

// --- The later switch: obscenity filter, built but OFF unless CHAT_FILTER=1 ---
let filterMatcher: RegExpMatcher | null = null;
let filterCensor: TextCensor | null = null;

export function filterEnabled(): boolean {
  return process.env.CHAT_FILTER === '1';
}

/** Relays text untouched by default. With CHAT_FILTER=1, profane matches become ****. */
export function filterText(text: string): string {
  if (!filterEnabled()) return text;
  try {
    if (!filterMatcher) {
      filterMatcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
      filterCensor = new TextCensor();
      filterCensor.setStrategy(asteriskCensorStrategy());
    }
    if (!filterMatcher || !filterCensor) return text;
    const matches = filterMatcher.getAllMatches(text);
    return matches.length ? filterCensor.applyTo(text, matches) : text;
  } catch {
    return text; // a broken filter must never take the room down
  }
}

// --- Chat logging: OFF unless LOG_CHAT=1, daily JSONL under the data dir ---
export function chatLogEnabled(): boolean {
  return process.env.LOG_CHAT === '1';
}

export function dataDir(): string {
  return process.env.DATA_DIR ?? (process.env.DB_PATH ? dirname(process.env.DB_PATH) : './data');
}

export class ChatLog {
  private file = '';

  log(entry: { ts: number; id: number; name: string; ch: string; text: string }): void {
    if (!chatLogEnabled()) return;
    try {
      const d = new Date(entry.ts);
      const name = `chat-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.jsonl`;
      const dir = dataDir();
      if (name !== this.file) {
        mkdirSync(dir, { recursive: true });
        this.file = name;
      }
      appendFileSync(join(dir, name), JSON.stringify(entry) + '\n', 'utf8');
    } catch {
      // Logging is best-effort; a read-only data dir must never break chat.
    }
  }
}
