import { LIMITS, REC_BYTES } from '../src/net/protocol.ts';

export const FRESH_RESEND_MS = 1000;
export const MID_RING_MIN_M = 150;
export const MID_RING_MAX_M = LIMITS.NEAR_M;
export const SNAPSHOT_BUDGET_BYTES_PER_SEC = 24 * 1024;
export const SNAPSHOT_BUDGET_WINDOW_MS = 1000;

export function frameBytes(count: number): number {
  return 6 + Math.max(0, Math.floor(count)) * REC_BYTES;
}

export function recordsEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length || a.length < REC_BYTES) return false;
  for (let i = 0; i < REC_BYTES; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function isMidRing(d2: number): boolean {
  return d2 >= MID_RING_MIN_M * MID_RING_MIN_M && d2 <= MID_RING_MAX_M * MID_RING_MAX_M;
}

export function isMidTurn(tickNo: number, recipientId: number): boolean {
  return (tickNo & 1) === (recipientId & 1);
}

interface DeltaEntry {
  bytes: Uint8Array;
  sentAt: number;
}

export class DeltaCache {
  private readonly entries = new Map<number, DeltaEntry>();

  get size(): number {
    return this.entries.size;
  }

  has(id: number): boolean {
    return this.entries.has(id);
  }

  isDuplicate(id: number, record: Uint8Array, now: number, freshMs: number = FRESH_RESEND_MS): boolean {
    const entry = this.entries.get(id);
    if (!entry || now - entry.sentAt >= freshMs) return false;
    return recordsEqual(entry.bytes, record);
  }

  remember(id: number, record: Uint8Array, now: number): void {
    if (record.length < REC_BYTES) return;
    const existing = this.entries.get(id);
    if (existing) {
      existing.bytes.set(record.subarray(0, REC_BYTES));
      existing.sentAt = now;
      return;
    }
    const bytes = new Uint8Array(REC_BYTES);
    bytes.set(record.subarray(0, REC_BYTES));
    this.entries.set(id, { bytes, sentAt: now });
  }

  forget(id: number): void {
    this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }

}

export class SnapshotBudget {
  private windowStart = -1;
  private bytesInWindow = 0;
  private readonly budgetBytes: number;
  private readonly windowMs: number;

  constructor(budgetBytes: number = SNAPSHOT_BUDGET_BYTES_PER_SEC, windowMs: number = SNAPSHOT_BUDGET_WINDOW_MS) {
    this.budgetBytes = budgetBytes;
    this.windowMs = windowMs;
  }

  get windowBytes(): number {
    return this.bytesInWindow;
  }

  get windowStartMs(): number {
    return this.windowStart;
  }

  roll(now: number): void {
    if (this.windowStart < 0 || now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.bytesInWindow = 0;
    }
  }

  headroom(now: number): number {
    this.roll(now);
    return Math.max(0, this.budgetBytes - this.bytesInWindow);
  }

  fits(count: number, now: number): boolean {
    return frameBytes(count) <= this.headroom(now);
  }

  maxRecords(now: number): number {
    const room = this.headroom(now) - 6;
    return room < REC_BYTES ? 0 : Math.floor(room / REC_BYTES);
  }

  charge(bytes: number, now: number): void {
    this.roll(now);
    if (bytes > 0) this.bytesInWindow += bytes;
  }

  reset(): void {
    this.windowStart = -1;
    this.bytesInWindow = 0;
  }
}

export function farthestIndex(d2: Float32Array, count: number, dropped: Uint8Array): number {
  let best = -1;
  let bestD2 = -1;
  for (let i = 0; i < count; i++) {
    if (!dropped[i] && d2[i] > bestD2) {
      best = i;
      bestD2 = d2[i];
    }
  }
  return best;
}

export function planKeep(
  d2: Float32Array,
  count: number,
  headroomBytes: number,
  duplicate: Uint8Array,
): { dropped: Uint8Array; kept: number } {
  const dropped = new Uint8Array(count);
  let kept = 0;
  for (let i = 0; i < count; i++) {
    if (duplicate[i]) dropped[i] = 1;
    else kept++;
  }
  while (kept > 0 && frameBytes(kept) > headroomBytes) {
    const idx = farthestIndex(d2, count, dropped);
    if (idx < 0) break;
    dropped[idx] = 1;
    kept--;
  }
  return { dropped, kept };
}
