// HAVOC BAY ONLINE — the one sky, one clock. docs/MULTIPLAYER.md §5.2 / S451 [N10].
// The server owns the world clock and the weather schedule; every shard client nudges
// game.gfx.timeOfDay / timeScale and game.weather toward the values broadcast here.
// No timers of its own: Room.tick() (20 Hz) calls tick(Date.now()) and broadcasts on
// weather change plus every 10 s, so nothing leaks and shutdown needs no cleanup.
export interface WorldSnapshot { clock: number; rate: number; weather: string }

export const WORLD_RATE = 1 / 60; // game hours per real second (24 h in 24 min, the single-player default)
export const WORLD_START_CLOCK = 16.4; // golden hour, matching Gfx.timeOfDay's default
export const WORLD_WEATHERS: readonly string[] = ['clear', 'clear', 'overcast', 'rain', 'storm', 'fog', 'clear'];
export const WORLD_MIN_CHANGE_MS = 360_000; // 6 real minutes
export const WORLD_MAX_CHANGE_MS = 600_000; // 10 real minutes

export class WorldClock {
  private clock = WORLD_START_CLOCK;
  private weather: string = WORLD_WEATHERS[0];
  private idx = 0; // schedule position of `weather`
  private lastMs: number | null = null;
  private nextWeatherAt = 0;

  constructor(startMs: number) {
    this.lastMs = startMs;
    this.nextWeatherAt = startMs + this.changeDelay();
  }

  /** Advance by the wall time elapsed since the last call. Returns true only when the weather changed. */
  tick(nowMs: number): boolean {
    if (this.lastMs === null) { this.lastMs = nowMs; return false; }
    const dt = Math.max(0, nowMs - this.lastMs);
    this.lastMs = nowMs;
    if (dt > 0) this.clock = (this.clock + dt / 1000 * WORLD_RATE) % 24;
    if (nowMs < this.nextWeatherAt) return false;
    // Step the schedule until the weather actually changes (the list has a repeated 'clear').
    for (let step = 0; step < WORLD_WEATHERS.length; step++) {
      this.idx = (this.idx + 1) % WORLD_WEATHERS.length;
      if (WORLD_WEATHERS[this.idx] !== this.weather) {
        this.weather = WORLD_WEATHERS[this.idx];
        this.nextWeatherAt = nowMs + this.changeDelay();
        return true;
      }
    }
    this.nextWeatherAt = nowMs + this.changeDelay();
    return false;
  }

  snapshot(): WorldSnapshot { return { clock: this.clock, rate: WORLD_RATE, weather: this.weather }; }

  get currentClock(): number { return this.clock; }
  get currentWeather(): string { return this.weather; }

  private changeDelay(): number { return WORLD_MIN_CHANGE_MS + Math.random() * (WORLD_MAX_CHANGE_MS - WORLD_MIN_CHANGE_MS); }
}
