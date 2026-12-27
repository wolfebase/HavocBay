import * as THREE from 'three';
import type { EffectComposer, Pass } from 'postprocessing';

/**
 * Dev frame profiler (used by gfx.drawStats). Everything is hooked only while it runs, then restored.
 *  - gpu: EXT_disjoint_timer_query_webgl2 segments per pass (shadow cascades / main scene / each composer pass / the
 *    effects' own update() passes such as the bloom mip chain, god-ray buffer, exposure meter), ms per frame.
 *  - cpu: performance.now() around game.tick, physics step, vehicles, each system, gfx.update, hud, gfx.render.
 *  - probes: toggle one thing for ~60 frames and compare the mean rAF delta to the baseline (works without timer
 *    queries; vsync-capped frames hide savings, so read probes only when the baseline is below the refresh rate).
 */

type GL = WebGL2RenderingContext;
interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

class SegTimer {
  private ext: TimerExt | null;
  private stack: string[] = [];
  private live: { q: WebGLQuery; label: string }[] = [];
  private cur: WebGLQuery | null = null;
  private pool: WebGLQuery[] = [];
  readonly sum = new Map<string, number>();
  frames = 0;
  constructor(private gl: GL) { this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null; }
  get ok() { return !!this.ext; }
  private begin(label: string) {
    if (!this.ext) return;
    const q = this.pool.pop() ?? this.gl.createQuery()!;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.cur = q; this.live.push({ q, label });
  }
  private end() { if (this.ext && this.cur) { this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.cur = null; } }
  push(label: string) { this.end(); this.stack.push(label); this.begin(label); }
  pop() { this.end(); this.stack.pop(); const p = this.stack[this.stack.length - 1]; if (p) this.begin(p); }
  /** collect finished queries; returns true when nothing is pending */
  collect(): boolean {
    if (!this.ext) return true;
    const gl = this.gl;
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) { for (const l of this.live) this.pool.push(l.q); this.live.length = 0; return true; }
    while (this.live.length) {
      const l = this.live[0];
      if (!gl.getQueryParameter(l.q, gl.QUERY_RESULT_AVAILABLE)) return false;
      this.sum.set(l.label, (this.sum.get(l.label) ?? 0) + gl.getQueryParameter(l.q, gl.QUERY_RESULT) / 1e6);
      this.pool.push(l.q); this.live.shift();
    }
    return true;
  }
}

const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
const r2 = (v: number) => Math.round(v * 100) / 100;

function passLabel(p: Pass, i: number): string {
  const n = (p as any).name as string | undefined;
  const effects = (p as any).effects as { name: string }[] | undefined;
  if (effects && effects.length) return effects.map((e) => e.name.replace(/Effect$/, '').replace(/^Hb/, '')).join('+');
  return `${i}:${n || p.constructor.name}`;
}

/** GPU segments + CPU split over `frames` frames. */
export async function profileTimings(renderer: THREE.WebGLRenderer, composer: EffectComposer, frames = 30) {
  const gl = renderer.getContext() as GL;
  const T = new SegTimer(gl);
  const restore: (() => void)[] = [];
  const wrap = (obj: any, key: string, label: string | ((...a: any[]) => string), kind: 'gpu' | 'cpu', cpu?: Map<string, number>) => {
    const orig = obj[key];
    if (typeof orig !== 'function') return;
    obj[key] = function (this: unknown, ...a: unknown[]) {
      const l = typeof label === 'function' ? label(...a) : label;
      if (kind === 'gpu') { T.push(l); try { return orig.apply(this, a); } finally { T.pop(); } }
      const t0 = performance.now();
      try { return orig.apply(this, a); } finally { cpu!.set(l, (cpu!.get(l) ?? 0) + performance.now() - t0); }
    };
    restore.push(() => { obj[key] = orig; });
  };
  // ---- GPU: composer passes, shadow map, effect update() passes
  const passes = (composer as any).passes as Pass[];
  passes.forEach((p, i) => {
    const l = i === 0 ? 'main' : passLabel(p, i);
    wrap(p, 'render', l, 'gpu');
    for (const e of ((p as any).effects ?? []) as any[]) if (typeof e.update === 'function') wrap(e, 'update', `${e.name.replace(/Effect$/, '').replace(/^Hb/, '')}.update`, 'gpu');
  });
  wrap(renderer.shadowMap, 'render', 'shadow', 'gpu');
  // ---- CPU
  const cpu = new Map<string, number>();
  const game = (window as any).game;
  if (game) {
    wrap(game, 'tick', 'tick', 'cpu', cpu);
    if (game.world) wrap(game.world, 'step', 'physics.step', 'cpu', cpu);
    wrap(game.gfx, 'update', 'gfx.update', 'cpu', cpu);
    wrap(game.gfx, 'render', 'gfx.render(submit)', 'cpu', cpu);
    if (game.hud) wrap(game.hud, 'update', 'hud.update', 'cpu', cpu);
    if (game.player) wrap(game.player, 'update', 'player.update', 'cpu', cpu);
    for (const s of (game.systems ?? []) as any[]) {
      const n = s.constructor?.name || 'system';
      if (typeof s.update === 'function') wrap(s, 'update', `sys:${n}`, 'cpu', cpu);
      if (typeof s.fixedUpdate === 'function') wrap(s, 'fixedUpdate', `sys:${n}.fixed`, 'cpu', cpu);
    }
    const vs = (game.vehicles ?? []) as any[];
    if (vs.length) {
      const proto = Object.getPrototypeOf(vs[0]);
      wrap(proto, 'fixedUpdate', 'vehicles.fixed', 'cpu', cpu);
      wrap(proto, 'syncMesh', 'vehicles.sync', 'cpu', cpu);
    }
  }
  // ---- CPU inside the renderer: matrix updates, per-draw submission (main vs shadow), shader links (compile hitches)
  const sceneObj = game?.gfx?.scene as THREE.Scene | undefined;
  if (sceneObj) wrap(sceneObj, 'updateMatrixWorld', 'r.updateMatrixWorld', 'cpu', cpu);
  const R = renderer as any, rbd = R.renderBufferDirect;
  R.renderBufferDirect = function (c: unknown, sc: unknown, ...a: unknown[]) {
    const t = performance.now();
    try { return rbd.call(this, c, sc, ...a); } finally { const k = sc ? 'r.drawSubmit.main' : 'r.drawSubmit.shadow'; cpu.set(k, (cpu.get(k) ?? 0) + performance.now() - t); }
  };
  restore.push(() => { R.renderBufferDirect = rbd; });
  // renderer.render(main scene) CPU, shadow-map CPU, render-list sort CPU
  const rr = R.render;
  R.render = function (sc: unknown, cam: unknown) {
    const t = performance.now();
    try { return rr.call(this, sc, cam); } finally { if (sc === sceneObj) cpu.set('r.render.main', (cpu.get('r.render.main') ?? 0) + performance.now() - t); }
  };
  restore.push(() => { R.render = rr; });
  wrap(renderer.shadowMap, 'render', 'r.shadowMap.cpu', 'cpu', cpu);
  const lists = R.renderLists, lg = lists.get;
  const sorted = new WeakSet<object>();
  lists.get = function (...a: unknown[]) {
    const l = lg.apply(this, a);
    if (!sorted.has(l)) { sorted.add(l); const so = l.sort; l.sort = function (...b: unknown[]) { const t = performance.now(); try { return so.apply(this, b); } finally { cpu.set('r.sort', (cpu.get('r.sort') ?? 0) + performance.now() - t); } }; restore.push(() => { l.sort = so; }); }
    return l;
  };
  restore.push(() => { lists.get = lg; });
  let visible = 0, total = 0;
  sceneObj?.traverseVisible(() => visible++);
  sceneObj?.traverse(() => total++);
  let links = 0;
  const lp = gl.linkProgram;
  gl.linkProgram = function (this: GL, p: WebGLProgram) { links++; return lp.call(this, p); };
  restore.push(() => { gl.linkProgram = lp; });
  const t0 = performance.now();
  let n = 0;
  try {
    for (; n < frames; n++) { await raf(); T.collect(); }
  } finally { for (let i = restore.length - 1; i >= 0; i--) restore[i](); }
  const wall = (performance.now() - t0) / Math.max(1, n);
  for (let i = 0; i < 20 && !T.collect(); i++) await raf();
  const gpu: Record<string, number> = {};
  let gpuTot = 0;
  for (const [k, v] of T.sum) { gpuTot += v / n; if (v / n >= 0.005) gpu[k] = r2(v / n); }
  const cpuOut: Record<string, number> = {};
  const g = (k: string) => (cpu.get(k) ?? 0) / n;
  // derived: what renderer.render spends outside draw submission / shadows / matrices / sort = projectObject (frustum
  // tests + render-list building over the visible graph) and state setup
  cpu.set('r.project+misc.main', Math.max(0, g('r.render.main') - g('r.shadowMap.cpu') - g('r.drawSubmit.main') - g('r.updateMatrixWorld') - g('r.sort')) * n);
  cpu.set('r.traverse.shadow', Math.max(0, g('r.shadowMap.cpu') - g('r.drawSubmit.shadow')) * n);
  for (const [k, v] of [...cpu.entries()].sort((a, b) => b[1] - a[1])) if (v / n > 0.02) cpuOut[k] = r2(v / n);
  // note: a GPU segment includes GPU idle time while the CPU is still submitting it, so compare gpu.main with
  // mainByDraw (sum of per-draw GPU time): a big gap = main pass is CPU / submission bound, not fragment bound.
  return { frameMs: r2(wall), gpuTimer: T.ok, gpuTotal: r2(gpuTot), gpu, cpu: cpuOut, shaderLinks: links, sceneObjects: total, visibleObjects: visible };
}

/** Mean rAF delta (ms) over n frames after a few settle frames. */
export async function frameTime(n = 60, settle = 8): Promise<number> {
  for (let i = 0; i < settle; i++) await raf();
  let last = await raf(), acc = 0;
  for (let i = 0; i < n; i++) { const t = await raf(); acc += t - last; last = t; }
  return r2(acc / n);
}

/** Toggle probes: { name: [apply, undo] } -> ms saved vs baseline (positive = that thing costs this much). */
export async function runProbes(probes: Record<string, [() => void, () => void]>, n = 60) {
  const base = await frameTime(n);
  const out: Record<string, number> = { baselineMs: base };
  for (const [k, [on, off]] of Object.entries(probes)) {
    on();
    try { out[k] = r2(base - await frameTime(n)); } finally { off(); }
  }
  out.baselineAfterMs = await frameTime(n);
  return out;
}

/**
 * Per-draw GPU cost in the MAIN scene pass (one timer query per draw call, ~10 frames): which materials / batches
 * actually cost fragment time. Label = batch name (chunk suffix stripped) + material type.
 */
export async function profileDraws(renderer: THREE.WebGLRenderer, scene: THREE.Scene, frames = 10) {
  const gl = renderer.getContext() as GL;
  const T = new SegTimer(gl);
  if (!T.ok) return null;
  const R = renderer as any, orig = R.renderBufferDirect;
  const label = (o: THREE.Object3D, m: THREE.Material) => {
    let n = o.name, p: THREE.Object3D | null = o;
    while (!n && p && p.parent && p.parent !== scene) { p = p.parent; n = p.name; }
    return `${(n || o.type).replace(/@.*$/, '')}|${m.type.replace(/^Mesh|Material$/g, '')}${m.transparent ? '/T' : ''}`;
  };
  R.renderBufferDirect = function (cam: THREE.Camera, sc: THREE.Scene | null, g: THREE.BufferGeometry, m: THREE.Material, o: THREE.Object3D, grp: unknown) {
    if (sc !== scene) return orig.call(this, cam, sc, g, m, o, grp);
    T.push(label(o, m));
    try { return orig.call(this, cam, sc, g, m, o, grp); } finally { T.pop(); }
  };
  let n = 0;
  try { for (; n < frames; n++) { await raf(); T.collect(); } } finally { R.renderBufferDirect = orig; }
  for (let i = 0; i < 20 && !T.collect(); i++) await raf();
  const rows = [...T.sum.entries()].map(([k, v]) => [k, v / n] as [string, number]).sort((a, b) => b[1] - a[1]);
  const tot = rows.reduce((a, r) => a + r[1], 0);
  return { totalMs: r2(tot), top: rows.slice(0, 18).map(([k, v]) => `${k} ${r2(v)}`) };
}
