import type { Game } from '../core/Game';

export interface TapBarOptions {
  hits: number;
  misses: number;
  label: string;
  x: number;
  y: number;
  z: number;
  speed?: number;
  done: (ok: boolean) => void;
}

const ZONE_W = 0.34;
const ONE_WAY_S = 2.4;
const MISS_PAUSE_S = 0.5;

/** Timing bar: a white mark runs to and fro over a green zone; press while it is inside. */
export class TapBar {
  private game: Game;
  private root: HTMLDivElement;
  private textEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private zoneEl: HTMLDivElement;
  private markEl: HTMLDivElement;
  private running = false;
  private disposed = false;
  private opts: TapBarOptions | null = null;
  private hits = 0;
  private misses = 0;
  private pos = 0;
  private dir = 1;
  private zoneStart = 0.1;
  private inZone = false;
  private cooldown = 0;
  private lastText = '';
  private lastMark = -1;
  private lastZone = -1;

  constructor(game: Game) {
    this.game = game;
    this.root = document.createElement('div');
    this.root.style.cssText = 'display:none;pointer-events:none;text-align:center;font-family:Rajdhani,sans-serif;';
    this.textEl = document.createElement('div');
    this.textEl.style.cssText = 'font-weight:700;font-size:18px;color:#ffe9c4;text-shadow:0 2px 4px #000;margin-bottom:4px;';
    this.barEl = document.createElement('div');
    this.barEl.style.cssText = 'position:relative;width:320px;max-width:80vw;height:18px;margin:0 auto;background:#15181d;border:1px solid rgba(255,255,255,.55);border-radius:3px;overflow:hidden;';
    this.zoneEl = document.createElement('div');
    this.zoneEl.style.cssText = 'position:absolute;top:0;bottom:0;background:#3cdc5a;';
    this.markEl = document.createElement('div');
    this.markEl.style.cssText = 'position:absolute;top:0;bottom:0;width:4px;background:#fff;box-shadow:0 0 6px #fff;';
    this.barEl.appendChild(this.zoneEl);
    this.barEl.appendChild(this.markEl);
    this.root.appendChild(this.textEl);
    this.root.appendChild(this.barEl);
    try { game.hud.region('bc').appendChild(this.root); } catch { document.body.appendChild(this.root); }
  }

  start(o: TapBarOptions): void {
    if (this.disposed) return;
    this.opts = o;
    this.hits = 0;
    this.misses = 0;
    this.pos = 0;
    this.dir = 1;
    this.cooldown = 0;
    this.zoneStart = Math.random() * (1 - ZONE_W);
    this.running = true;
    this.root.style.display = '';
    this.lastText = ''; this.lastMark = -1; this.lastZone = -1;
    this.sync();
  }

  tick(dt: number): boolean {
    if (!this.running || !this.opts) return false;
    if (this.cooldown > 0) {
      this.cooldown -= dt;
      this.inZone = false;
      this.sync();
      return this.cooldown > 0 || this.running;
    }
    const speed = this.opts.speed ?? 1;
    this.pos += this.dir * dt * speed / ONE_WAY_S;
    if (this.pos > 1) { this.pos = 2 - this.pos; this.dir = -1; }
    else if (this.pos < 0) { this.pos = -this.pos; this.dir = 1; }
    this.inZone = this.pos >= this.zoneStart && this.pos <= this.zoneStart + ZONE_W;
    this.sync();
    (this.game as any).interact?.offer({
      id: 'tap-bar', x: this.opts.x, y: this.opts.y, z: this.opts.z, r: 4, priority: 9,
      label: this.inZone ? 'NOW - tap' : 'wait',
      act: () => this.press(),
    });
    return this.running;
  }

  stop(): void {
    this.running = false;
    this.opts = null;
    this.root.style.display = 'none';
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.root.remove();
  }

  private press(): void {
    if (!this.running || !this.opts || this.cooldown > 0) return;
    if (this.pos >= this.zoneStart && this.pos <= this.zoneStart + ZONE_W) {
      this.hits++;
      if (this.hits >= this.opts.hits) { this.finish(true); return; }
      this.zoneStart = this.newZone(this.zoneStart);
    } else {
      this.misses++;
      if (this.misses >= this.opts.misses) { this.finish(false); return; }
      this.cooldown = MISS_PAUSE_S;
      this.inZone = false;
    }
    this.sync();
  }

  private finish(ok: boolean): void {
    const done = this.opts?.done;
    this.running = false;
    this.opts = null;
    this.root.style.display = 'none';
    done?.(ok);
  }

  private newZone(oldStart: number): number {
    const overlaps = (s: number) => s < oldStart + ZONE_W && s + ZONE_W > oldStart;
    for (let i = 0; i < 24; i++) {
      const s = Math.random() * (1 - ZONE_W);
      if (!overlaps(s)) return s;
    }
    for (let k = 0; k <= 6; k++) {
      const s = (k / 6) * (1 - ZONE_W);
      if (!overlaps(s)) return s;
    }
    return oldStart < 0.33 ? 1 - ZONE_W : 0;
  }

  private sync(): void {
    if (!this.opts) return;
    const pct = Math.round(this.pos * 1000) / 10;
    if (pct !== this.lastMark) { this.lastMark = pct; this.markEl.style.left = `calc(${pct}% - 2px)`; }
    const zpct = Math.round(this.zoneStart * 1000) / 10;
    if (zpct !== this.lastZone) {
      this.lastZone = zpct;
      this.zoneEl.style.left = `${zpct}%`;
      this.zoneEl.style.width = `${ZONE_W * 100}%`;
    }
    const text = `${this.opts.label} - ${this.hits}/${this.opts.hits} - ${this.cooldown > 0 || !this.inZone ? 'wait' : 'NOW'}`;
    if (text !== this.lastText) { this.lastText = text; this.textEl.textContent = text; }
  }
}
