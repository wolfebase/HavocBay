/**
 * S465 [N24] — Shared World Events: when the meteor falls, everyone sees it.
 *
 * The server (server/events.ts) schedules one shared world event every
 * 20-40 real minutes and broadcasts `{ t: 'event', id, seed, at }` with
 * `at = serverNow + 15000`, preceded 15 s earlier by a `sys` announcement.
 * Every client in the shard then calls the same public trigger on the same
 * system at the same server time, so the whole shard sees one meteor shower,
 * one blackout, one flash flood... instead of N independent local timers.
 *
 * Only systems with a real public trigger are listed (verified by opening
 * each file): Meteors.start(), Blackout.start(), FlashFlood.start(),
 * Eclipse.start(), HurricaneHavoc.start() and SkyEvents.triggerRainbow().
 * Ufo has no public start (it enters on its 01:00-03:30 window), so it is
 * deliberately absent. In `off` mode this system is a no-op. In loop mode
 * (the fake server has no scheduler) one demo event fires 60 s after start.
 * Timers that the trigger itself does not reset (Meteors.nextAuto,
 * FlashFlood.nextAuto) are pushed back after a shared firing; the others
 * self-suppress (Blackout re-rolls nextHour on restore, Hurricane sets
 * nextDay = day + 7, Eclipse sets lastDay = day in start()).
 */
import type { Game, System } from '../core/Game';

interface EventDef {
  id: string;
  /** Property the target system registered on the game object. */
  prop: string;
  /** Public method that starts the event. */
  method: string;
  /** Seconds-countdown field to push back after firing, if the trigger does not reset it. */
  pushField?: string;
  pushValue?: number;
  /** Game-hour window [from, to) the event only makes sense in, or null for any hour. */
  hours: [number, number] | null;
  announce: string;
}

export const SHARED_EVENTS: EventDef[] = [
  { id: 'meteors', prop: 'meteors', method: 'start', pushField: 'nextAuto', pushValue: 1200, hours: null, announce: 'A meteor shower is inbound over the bay' },
  { id: 'blackout', prop: 'blackout', method: 'start', hours: null, announce: 'The grid is failing - a city-wide blackout is coming' },
  { id: 'flashflood', prop: 'flashFlood', method: 'start', pushField: 'nextAuto', pushValue: 2400, hours: null, announce: 'The storm canal is about to flood' },
  { id: 'eclipse', prop: 'eclipse', method: 'start', hours: [6, 18], announce: 'Something is crossing the sun over Havoc Bay' },
  { id: 'hurricane', prop: 'hurricane', method: 'start', hours: [16, 22], announce: 'A named storm is making landfall' },
  { id: 'rainbow', prop: 'skyEvents', method: 'triggerRainbow', hours: [6, 19], announce: 'The rain has cleared - look north' },
];

const DEDUPE_MS = 60_000;
const LOOP_DEMO_MS = 60_000;

export class NetEvents implements System {
  private readonly game: Game;
  private fired = 0;
  private lastId = '';
  private lastAt = 0; // server-ms of the most recent shared event
  private nextAt = 0; // next scheduled firing known to this client (loop demo / last event + interval)
  private readonly seen = new Map<string, number>(); // id -> last local fire (performance.now)
  private loopStart = 0;
  private loopDemoDone = false;

  constructor(game: Game) {
    (game as any).netEvents = this;
    this.game = game;
    const net = (game as any).net as { mode?: string; on?: (t: string, fn: (m: any) => void) => void } | undefined;
    if (!net || net.mode === 'off' || typeof net.on !== 'function') return;
    this.loopStart = performance.now();
    net.on('event', (m: any) => this.onServerEvent(m));
  }

  private static def(id: unknown): EventDef | undefined {
    if (typeof id !== 'string') return undefined;
    return SHARED_EVENTS.find((d) => d.id === id);
  }

  private onServerEvent(m: any): void {
    const def = NetEvents.def(m?.id);
    if (!def) return; // unknown id: ignore, never guess a system by name
    const net = (this.game as any).net as { mode?: string; serverNow?: () => number } | undefined;
    if (!net || net.mode === 'off') return;
    const at = Number(m?.at);
    if (Number.isFinite(at)) this.nextAt = at;
    // Fire at the scheduled server time, not on receipt: a late joiner or a
    // stalled socket must not start the event a minute after everyone else.
    // serverNow() is the synced clock (Net offset), so `at` compares cleanly.
    if (Number.isFinite(at) && typeof net.serverNow === 'function' && at > net.serverNow()) {
      this.pending.push({ def, at, seed: Number(m?.seed) || 0 });
      return;
    }
    this.fire(def, Number(m?.seed) || 0);
  }

  private pending: { def: EventDef; at: number; seed: number }[] = [];

  /** Start the event locally, guarded, then push its own random timer back. */
  private fire(def: EventDef, seed: number): boolean {
    const now = performance.now();
    const prev = this.seen.get(def.id) ?? 0;
    if (now - prev < DEDUPE_MS) return false; // duplicate broadcast / re-delivery
    const hours = def.hours;
    if (hours) {
      const tod = this.game.gfx?.timeOfDay ?? 12;
      if (tod < hours[0] || tod >= hours[1]) return false; // wrong sky for this one
    }
    const sys = (this.game as any)[def.prop];
    if (!sys || typeof sys[def.method] !== 'function') return false;
    let ok = false;
    try {
      ok = sys[def.method]() !== false;
    } catch { /* a crashed feature must not kill the net event handler */ }
    if (!ok) return false;
    this.seen.set(def.id, now);
    this.fired++;
    this.lastId = def.id;
    if (def.pushField) {
      try { sys[def.pushField] = def.pushValue ?? 1200; } catch { /* field gone: its own reset still applies */ }
    }
    void seed; // seeds are for deterministic server-side variety; triggers are local
    return true;
  }

  update(_dt: number): void {
    const net = (this.game as any).net as { mode?: string; serverNow?: () => number } | undefined;
    if (!net || net.mode === 'off') return;
    // Fire anything whose server time has arrived (see onServerEvent).
    if (this.pending.length > 0 && typeof net.serverNow === 'function') {
      const now = net.serverNow()!;
      for (let i = this.pending.length - 1; i >= 0; i--) {
        if (this.pending[i].at <= now) {
          const p = this.pending.splice(i, 1)[0];
          this.lastAt = p.at;
          this.fire(p.def, p.seed);
        }
      }
    }
    // Loop mode has no server scheduler: one demo event 60 s in, so the
    // loopback page (and the stream's ?net=loop runs) shows the wiring.
    if (net.mode === 'loop' && !this.loopDemoDone && performance.now() - this.loopStart >= LOOP_DEMO_MS) {
      this.loopDemoDone = true;
      this.nextAt = this.lastAt = performance.now();
      const def = SHARED_EVENTS[0]; // meteors: visible from anywhere, no hour gate
      this.fire(def, 1);
    }
  }

  /** Fire a shared event immediately (QA / cheat). Returns false when gated. */
  trigger(id: string, seed = 1): boolean {
    const def = NetEvents.def(id);
    return def ? this.fire(def, seed) : false;
  }

  debug(): { active: boolean; visible: boolean; events: number; nextAt: number; last: string } {
    const net = (this.game as any).net as { mode?: string } | undefined;
    const active = !!net && net.mode !== 'off';
    return { active, visible: false, events: this.fired, nextAt: this.nextAt, last: this.lastId };
  }
}
