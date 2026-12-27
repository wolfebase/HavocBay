/**
 * S451 [N10] — World Sync: one sky, one clock for everyone.
 *
 * The server (server/world.ts, broadcast by Room.tick) owns the world clock
 * and the weather schedule. When a real server socket is open
 * (`game.net.online`, ws mode only — never loop mode, so the stream and the
 * loopback keep their own clock), this system takes the `welcome` / `world`
 * snapshots and nudges `game.gfx.timeOfDay` / `timeScale` and
 * `game.weather` toward them. Local weather never fires again while online:
 * `weather.auto` is off and its private `nextChange` is pushed to Infinity.
 *
 * Cost: two property writes per frame, no allocation, no DOM, no meshes.
 * Offline / loop mode: handlers and update() return immediately.
 */
import type { Game, System } from '../core/Game';
import type { WeatherName } from '../render/Weather';

const WEATHERS = new Set<string>(['clear', 'overcast', 'rain', 'storm', 'fog']);
const MAX_STEP_H = 0.02; // hours per frame at most, per the spec
const SNAP_H = 1; // snap outright when more than an hour away

function mod24(h: number): number {
  const r = h % 24;
  return r < 0 ? r + 24 : r;
}

/** Shortest signed difference target - current, wrapped into (-12, 12]. */
export function wrappedClockDiff(target: number, current: number): number {
  let d = mod24(target - current);
  if (d > 12) d -= 24;
  return d;
}

function wrappedDiff(target: number, current: number): number { return wrappedClockDiff(target, current); }

/** Server clock (hours) at `serverNowMs`, extrapolated from a snapshot taken at `baseServerMs`. */
export function computeTargetClock(baseClock: number, baseServerMs: number, serverNowMs: number, rate: number): number {
  return mod24(baseClock + ((serverNowMs - baseServerMs) / 1000) * rate);
}

export class WorldSync implements System {
  /** Last accepted snapshot; null until the first real-server welcome/world. */
  private baseClock: number | null = null;
  private baseServerMs = 0;
  private rate = 1 / 60;
  private weatherName: WeatherName | null = null;
  private toastDone = false;
  private wasOnline = false;
  private clock = 0;
  private drift = 0;
  private syncCount = 0;
  private weatherChanges = 0;
  private snapNext = false;

  constructor(private readonly game: Game) {
    (this.game as any).worldSync = this;
    const net = (this.game as any).net as { mode?: string; on?: (t: string, fn: (m: any) => void) => void } | undefined;
    if (!net || net.mode === 'off' || typeof net.on !== 'function') return;
    net.on('welcome', (m: any) => this.onSnapshot(m));
    net.on('world', (m: any) => this.onSnapshot(m));
  }

  private onSnapshot(m: any): void {
    const net = (this.game as any).net as { online?: boolean; serverNow?: () => number } | undefined;
    if (!net?.online || typeof net.serverNow !== 'function') return; // loop/off: never sync
    const clock = Number(m?.clock);
    const rate = Number(m?.rate);
    if (!Number.isFinite(clock) || !Number.isFinite(rate) || rate <= 0) return;
    this.baseClock = mod24(clock);
    this.rate = rate;
    // world broadcasts carry serverMs (Room.now()); welcome does too. Fall back
    // to the synced server clock at receipt if a sender ever omits it.
    this.baseServerMs = Number.isFinite(Number(m?.serverMs)) ? Number(m.serverMs) : net.serverNow();
    const w = (this.game as any).weather;
    this.syncCount++;
    if (w && typeof m?.weather === 'string' && WEATHERS.has(m.weather)
      && (m.weather !== this.weatherName || w.name !== m.weather || w.auto)) { // re-apply after a reconnect (auto came back on) or a local KeyO change
      this.weatherName = m.weather as WeatherName;
      this.weatherChanges++;
      w.auto = false;
      try { (w as any).nextChange = Infinity; } catch { /* scheduler field gone: auto=false still gates it */ }
      try { w.setWeather(this.weatherName, false); } catch { /* weather not ready yet */ }
    }
    if (!this.toastDone) {
      this.toastDone = true;
      try { this.game.bus.emit('toast', { big: 'SYNCED WITH THE CITY', small: 'One sky, one clock for everyone' }); } catch { /* hud not ready */ }
    }
  }

  update(_dt: number): void {
    const net = (this.game as any).net as { online?: boolean; serverNow?: () => number } | undefined;
    const online = !!net?.online && typeof net.serverNow === 'function';
    if (!online) {
      // Socket lost / loop mode: hand the clock and weather back to local control once.
      if (this.wasOnline) {
        this.wasOnline = false;
        this.baseClock = null;
        try { this.game.gfx.timeScale = 1 / 60; } catch { /* gfx gone */ }
        const w = (this.game as any).weather;
        if (w) { try { w.auto = true; } catch { /* ignore */ } }
      }
      return;
    }
    this.wasOnline = true;
    if (this.baseClock === null) return;
    const gfx = this.game.gfx;
    if (!gfx) return;
    gfx.timeScale = this.rate;
    const target = computeTargetClock(this.baseClock, this.baseServerMs, net!.serverNow!(), this.rate);
    this.clock = target;
    const d = wrappedDiff(target, gfx.timeOfDay);
    this.drift = d;
    if (this.snapNext || Math.abs(d) > SNAP_H) { gfx.timeOfDay = target; this.snapNext = false; }
    else if (d !== 0) gfx.timeOfDay = mod24(gfx.timeOfDay + Math.max(-MAX_STEP_H, Math.min(MAX_STEP_H, d)));
  }

  /** Force a snap to the server clock on the next update (debug / resync). */
  resync(): void { this.snapNext = true; }

  debug(): { active: boolean; visible: boolean; clock: number; drift: number; weather: string; syncs: number; weatherChanges: number } {
    const net = (this.game as any).net as { online?: boolean } | undefined;
    return {
      active: !!net?.online && this.baseClock !== null,
      visible: false,
      clock: Math.round(this.clock * 100) / 100,
      drift: Math.round(this.drift * 1000) / 1000,
      weather: this.weatherName ?? String((this.game as any).weather?.name ?? 'clear'),
      syncs: this.syncCount,
      weatherChanges: this.weatherChanges,
    };
  }
}
