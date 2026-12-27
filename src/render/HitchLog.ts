import * as THREE from 'three';

/**
 * Always-on hitch recorder (game.gfx.hitchLog()): every frame longer than `hitch.ms` is logged with what spiked -
 * shader compile/link (GL time + new programs and their names), texture / buffer uploads, gfx.render, physics, each
 * game system (update + fixedUpdate), player / hud, and the rest of the tick. Costs ~a dozen performance.now() calls
 * per frame plus one wrapper per system method.
 */
export const hitch = { ms: 25, max: 300 };

interface Entry { t: number; dt: number; phases: Record<string, number>; programs: string[] }
type Fn = (...a: any[]) => any;

export class HitchLog {
  private acc: Record<string, number> = {};
  private list: Entry[] = [];
  private lastStart = 0;
  private lastEnd = 0;
  /** last frame's measured main-thread JS (ms): gfx.render + every wrapped system / physics / player / hud update */
  lastJs = 0;
  private frames = 0;
  private over = 0;
  private worst = 0;
  private progs = 0;
  private wrapped = new WeakSet<object>();
  private game: any = null;
  private sysN = -1;
  private t0 = performance.now();
  private renderStart = 0;
  /** every frame: start, end, and a function that lists its timed parts (HitchWhy.ts, stream page) */
  onFrame: ((a: number, b: number, parts: () => Record<string, number>) => void) | null = null;

  constructor(private renderer: THREE.WebGLRenderer) {
    const gl = renderer.getContext() as any;
    const timeGl = (name: string, key: string) => {
      const o: Fn | undefined = gl[name];
      if (typeof o !== 'function') return;
      gl[name] = (...a: unknown[]) => { const t = performance.now(); try { return o.apply(gl, a); } finally { this.add(key, performance.now() - t); } };
    };
    for (const n of ['linkProgram', 'getProgramParameter', 'compileShader', 'getShaderParameter']) timeGl(n, 'compile');
    for (const n of ['texImage2D', 'texSubImage2D', 'compressedTexImage2D', 'texImage3D', 'texSubImage3D', 'texStorage2D', 'generateMipmap']) timeGl(n, 'texUpload');
    for (const n of ['bufferData', 'bufferSubData']) timeGl(n, 'bufUpload');
    this.progs = renderer.info.programs?.length ?? 0;
  }

  add(k: string, ms: number) { this.acc[k] = (this.acc[k] ?? 0) + ms; }

  private wrap(obj: any, name: string, key: string) {
    const o: Fn | undefined = obj?.[name];
    if (typeof o !== 'function') return;
    const self = this;
    obj[name] = function (this: unknown, ...a: unknown[]) { const t = performance.now(); try { return o.apply(this, a); } finally { self.add(key, performance.now() - t); } };
  }

  /** Attach to the game (systems, physics, player, hud); re-run cheaply to pick up late systems. */
  attach(game: any) {
    this.game = game;
    const sys: any[] = game.systems ?? [];
    if (sys.length === this.sysN) return;
    this.sysN = sys.length;
    for (const s of sys) {
      if (this.wrapped.has(s)) continue;
      this.wrapped.add(s);
      const n = s.constructor?.name ?? 'system';
      this.wrap(s, 'update', n);
      this.wrap(s, 'fixedUpdate', n + '.fixed');
    }
    for (const [o, m, k] of [[game.world, 'step', 'physics'], [game.player, 'update', 'player'], [game.hud, 'update', 'hud']] as [any, string, string][]) {
      if (o && !this.wrapped.has(o)) { this.wrapped.add(o); this.wrap(o, m, k); }
    }
  }

  /** gfx.render start / end. */
  begin() { this.renderStart = performance.now(); }
  end() {
    const now = performance.now();
    const render = now - this.renderStart;
    // frame = end of the previous render -> end of this one (tick + idle + this render), so a slow render is charged
    // to its own frame
    const sim = this.lastEnd > 0 ? this.renderStart - this.lastEnd : 0;
    const dt = this.lastEnd > 0 ? now - this.lastEnd : 0;
    const progs = this.renderer.info.programs?.length ?? 0;
    this.frames++;
    if (dt > hitch.ms) {
      this.over++;
      if (dt > this.worst) this.worst = dt;
      const ph: Record<string, number> = { render, tickAndIdle: sim };
      for (const k in this.acc) ph[k] = this.acc[k];
      const r = (v: number) => Math.round(v * 10) / 10;
      const top: Record<string, number> = {};
      for (const [k, v] of Object.entries(ph).sort((a, b) => b[1] - a[1]).slice(0, 6)) if (v >= 0.5) top[k] = r(v);
      const names = progs > this.progs ? this.renderer.info.programs!.slice(this.progs).slice(0, 6).map((p: any) => p.name || 'program') : [];
      if (progs > this.progs) top.newPrograms = progs - this.progs;
      this.list.push({ t: r((this.renderStart - this.t0) / 1000), dt: r(dt), phases: top, programs: names });
      if (this.list.length > hitch.max) this.list.shift();
    }
    if (this.onFrame && dt > 0) { const made = progs - this.progs; try { this.onFrame(this.lastEnd, now, () => ({ render, tickAndIdle: sim, ...this.acc, ...(made > 0 ? { newPrograms: made } : {}) })); } catch { this.onFrame = null; } }
    this.progs = progs;
    let js = render;
    for (const k in this.acc) { js += this.acc[k]; this.acc[k] = 0; }
    this.lastJs = js;
    this.lastStart = this.renderStart; this.lastEnd = now;
    if (this.game && (this.frames & 127) === 0) this.attach(this.game);
  }

  /** Dev readout: frames over `hitch.ms`, worst first. */
  report(opts: { sinceS?: number; top?: number } = {}) {
    const since = opts.sinceS ?? 0;
    const l = this.list.filter((e) => e.t >= since);
    return {
      upS: Math.round((performance.now() - this.t0) / 100) / 10, frames: this.frames, over: this.over, worstMs: Math.round(this.worst),
      programs: this.renderer.info.programs?.length ?? 0,
      worst: l.slice().sort((a, b) => b.dt - a.dt).slice(0, opts.top ?? 12),
      recent: l.slice(-8),
    };
  }
}
