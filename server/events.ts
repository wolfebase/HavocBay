// HAVOC BAY ONLINE — shared world events ([N24]). docs/MULTIPLAYER.md §5.
// One scheduler per shard (owned by Room, driven from Room.tick at 20 Hz —
// no timers of its own, like WorldClock). Every 20-40 real minutes it picks
// a weighted event, never the same one twice in a row, and hands Room two
// moments: announce 15 s before `at` (a `sys` line) and fire at `at`
// (`{ t: 'event', id, seed, at }` with at in the Room's wire clock, ms since
// the Room started, so client serverNow() compares cleanly). All clients
// then call the same public trigger, so the whole shard sees one event.
//
// Event ids must match SHARED_EVENTS in src/net/NetEvents.ts — only systems
// with a verified public trigger are listed there; keep the two in sync.
export interface SharedEventDef {
  id: string;
  weight: number;
  /** Player-facing announcement shown 15 s before the event. */
  announce: string;
}

export const SHARED_EVENT_DEFS: SharedEventDef[] = [
  { id: 'meteors', weight: 30, announce: 'A meteor shower is inbound over the bay' },
  { id: 'blackout', weight: 20, announce: 'The grid is failing - a city-wide blackout is coming' },
  { id: 'flashflood', weight: 20, announce: 'The storm canal is about to flood' },
  { id: 'hurricane', weight: 15, announce: 'A named storm is making landfall' },
  { id: 'eclipse', weight: 10, announce: 'Something is crossing the sun over Havoc Bay' },
  { id: 'rainbow', weight: 5, announce: 'The rain has cleared - look north' },
];

export const EVENT_MIN_GAP_MS = 20 * 60_000;
export const EVENT_MAX_GAP_MS = 40 * 60_000;
export const EVENT_ANNOUNCE_LEAD_MS = 15_000;

export type WorldEventsAction = 'announce' | 'fire' | null;

export class WorldEvents {
  private nextAt: number; // wire-clock ms of the next firing
  private announceAt = 0; // wire-clock ms to send the sys announcement
  private pendingId: string | null = null;
  private pendingSeed = 0;
  private lastId = '';
  private eventsFired = 0;
  private lastFired: { id: string; seed: number; at: number } | null = null;

  constructor(startMs: number) {
    this.nextAt = startMs + this.nextGap();
  }

  /** Next firing time in the Room wire clock. */
  get nextFireAt(): number { return this.nextAt; }
  get lastEventId(): string { return this.lastId; }
  get firedCount(): number { return this.eventsFired; }

  /** Advance to `nowMs` (Room.now()). Returns 'announce' once, 15 s before the
   *  firing, and 'fire' once at the firing; null otherwise. */
  tick(nowMs: number): WorldEventsAction {
    if (this.pendingId === null) {
      if (nowMs >= this.nextAt - EVENT_ANNOUNCE_LEAD_MS) {
        // Roll the next event now so announce and fire agree on the id.
        const pick = this.pick();
        this.pendingId = pick.id;
        this.pendingSeed = pick.seed;
        this.announceAt = this.nextAt - EVENT_ANNOUNCE_LEAD_MS;
      } else {
        return null;
      }
    }
    if (nowMs >= this.announceAt && !this.announced) {
      this.announced = true;
      return 'announce';
    }
    if (nowMs >= this.nextAt) {
      const id = this.pendingId!;
      const seed = this.pendingSeed;
      const at = this.nextAt;
      this.lastId = id;
      this.eventsFired++;
      this.lastFired = { id, seed, at };
      this.pendingId = null;
      this.announced = false;
      this.nextAt = nowMs + this.nextGap();
      this.announceAt = this.nextAt - EVENT_ANNOUNCE_LEAD_MS;
      return 'fire';
    }
    return null;
  }

  private announced = false;

  /** The event that fired on the most recent 'fire' return (id, seed, at). */
  lastFiredEvent(): { id: string; seed: number; at: number } | null { return this.lastFired; }

  /** The id/announcement of the event currently counting down, if any. */
  pending(): { id: string; seed: number; at: number } | null {
    return this.pendingId === null ? null : { id: this.pendingId, seed: this.pendingSeed, at: this.nextAt };
  }

  private nextGap(): number {
    return EVENT_MIN_GAP_MS + Math.random() * (EVENT_MAX_GAP_MS - EVENT_MIN_GAP_MS);
  }

  private pick(): { id: string; seed: number } {
    let total = 0;
    for (const d of SHARED_EVENT_DEFS) total += d.weight;
    let roll = Math.random() * total;
    for (const d of SHARED_EVENT_DEFS) {
      roll -= d.weight;
      if (roll < 0 && d.id !== this.lastId) return { id: d.id, seed: (Math.random() * 1e9) | 0 };
    }
    // Fell through only when the last roll landed on the previous event
    // (or the pool has one entry): take the first different def.
    const alt = SHARED_EVENT_DEFS.find((d) => d.id !== this.lastId) ?? SHARED_EVENT_DEFS[0];
    return { id: alt.id, seed: (Math.random() * 1e9) | 0 };
  }
}

export function announceText(id: string): string {
  return SHARED_EVENT_DEFS.find((d) => d.id === id)?.announce ?? 'Something is happening over the bay';
}
