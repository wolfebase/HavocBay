import type { Game } from './Game';
import { IS_MOBILE } from './Tier';

/**
 * Even 30 fps in dense scenes, a TRIAL on the stream page only (`?auto`; never for players). The page draws at 60 Hz, so a frame takes 16.7, 33.3 or 50 ms; dense views
 * jump between these steps. In every second dense scene of the show each frame is held for at least two refreshes, the others run as before: same evening, same city.
 * It switches only at a camera cut of the showreel, and never inside a scene. Whether a scene will be dense is known from earlier visits: main-thread ms per 80 m cell.
 * Light scenes and unknown cells keep the full rate. PerfBeacon sends report() as `paceTrial` (spread per kind, the last scenes with their time).
 * RESULT 2026-12-24, 34 scenes of each kind: difference between neighbouring frames 4.9 ms free, 5.2 ms held; 95th percentile 43 and 46 ms; 35.5 and 28.2 fps.
 * Not smoother, so it is OFF. `?pace30=ab` = the comparison again, `?pace30=1` = every dense scene.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const MODE = Q.get('pace30'), ON = Q.has('auto') && !IS_MOBILE && (MODE === '1' || MODE === 'ab') && Q.get('showreel') !== '0';
const DENSE_MS = 17, CELL = 80, KEEP_MS = 29, MIN_S = 5, SETTLE = 3, SKIP_S = 1, KEY = 'hb-pace-cells';
interface Scene { at: number; s: number; cap: boolean; pos: number[]; fps: number; p50: number; p95: number; p99: number; swing: number }
const r1 = (v: number) => Math.round(v * 10) / 10;

export class PaceTrial {
  private on = ON; private cap = false; private dense = false; private flip = 0; private wait = 0;
  private cut = NaN; private last = 0; private t0 = 0; private pos: number[] = [0, 0, 0];
  private buf = new Float32Array(6000); private n = 0;
  private cells = new Map<string, number>(); private scenes: Scene[] = []; private done = 0;

  constructor(private game: Game) {
    if (!ON) return;
    try { for (const [k, v] of JSON.parse(localStorage.getItem(KEY) ?? '[]')) if (typeof v === 'number') this.cells.set(k, v); } catch { /* starts empty */ }
  }

  /** first thing in the frame loop: true = show the last picture for one more refresh */
  hold(now: number): boolean {
    if (!this.on) return false;
    try {
      const d = now - this.last;
      if (this.cap && d < KEEP_MS) return true;
      this.last = now;
      const g = this.game as any, c = g.showreel?.lastCutAt as number | undefined;
      if (c === undefined || !g.started) return false;
      if (c !== this.cut) { this.end(now); this.cut = c; this.wait = SETTLE; this.dense = false; } // the camera stands at the new place some frames after the cut
      if (this.wait > 0) { if (--this.wait === 0) this.begin(now); return false; }
      if (now - this.t0 > SKIP_S * 1000 && this.n < this.buf.length) this.buf[this.n++] = d;
      if ((this.n & 31) === 0) this.learn();
      return false;
    } catch (e) { this.on = this.cap = false; console.warn('[PaceTrial] off after error', e); return false; }
  }

  private key() { const p = this.game.gfx.camera.position; return `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`; }
  private learn() {
    const js = (this.game.gfx as any).hitch?.lastJs; if (!(js > 0) || js > 80) return;
    const k = this.key(), v = this.cells.get(k); this.cells.set(k, v === undefined ? js : v + (js - v) * 0.1);
  }
  private begin(now: number) {
    this.t0 = now; this.n = 0; const p = this.game.gfx.camera.position; this.pos = [Math.round(p.x), Math.round(p.y), Math.round(p.z)];
    this.dense = (this.cells.get(this.key()) ?? 0) > DENSE_MS && p.y < 60;
    this.cap = this.dense && (MODE === '1' || (this.flip++ & 1) === 1);
  }
  private end(now: number) {
    if (!this.dense || this.n < 60 || now - this.t0 < MIN_S * 1000) return;
    const a = this.buf.slice(0, this.n); let sw = 0, sum = a[0]; for (let i = 1; i < a.length; i++) { sw += Math.abs(a[i] - a[i - 1]); sum += a[i]; }
    a.sort(); const q = (f: number) => r1(a[Math.min(a.length - 1, Math.floor(a.length * f))]);
    this.scenes.push({ at: Date.now() - Math.round(now - this.t0), s: Math.round((now - this.t0) / 1000), cap: this.cap, pos: this.pos, fps: r1(a.length * 1000 / sum), p50: q(0.5), p95: q(0.95), p99: q(0.99), swing: r1(sw / (a.length - 1)) });
    if (this.scenes.length > 60) this.scenes.shift();
    if (++this.done % 4 === 0) try { localStorage.setItem(KEY, JSON.stringify([...this.cells].slice(-400).map(([k, v]) => [k, r1(v)]))); } catch { /* not kept */ }
  }

  report() {
    if (!ON) return null;
    const kind = (cap: boolean) => { const l = this.scenes.filter((s) => s.cap === cap), m = (k: 'fps' | 'p50' | 'p95' | 'p99' | 'swing') => (l.length ? r1(l.reduce((x, s) => x + s[k], 0) / l.length) : 0); return { scenes: l.length, fps: m('fps'), p50: m('p50'), p95: m('p95'), p99: m('p99'), swing: m('swing') }; };
    return { on: this.on, now: this.cap, cells: this.cells.size, free: kind(false), even30: kind(true), last: this.scenes.slice(-12) };
  }
}
