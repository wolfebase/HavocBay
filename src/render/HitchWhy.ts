import type { HitchLog } from './HitchLog';
import { IS_MOBILE } from '../core/Tier';

/**
 * Why was a frame longer than 60 ms? Stream page only (`?hitchwhy=0` = off). HitchLog tells the parts of the frame it can time; this adds what else ran at that moment: features built / unloaded,
 * scene cuts, our own once-a-minute sample, pictures read back from a canvas, the browser's list of long scripts (timers, promises; `long-animation-frame`), and how much the JS memory
 * fell (a collection). PerfBeacon sends the frames since its last report as `hitchWhy`. No script and no known part = the page itself did nothing (graphics card, OBS, other programs).
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const LONG = 60;
interface Ev { a: number; b: number; k: string }
interface Frame { st: number; gc: number; pre: number; post: number; gap: number; a: number; b: number; ph: Record<string, number>; mb: number; bt: [number, number]; wk?: [number, number] }
const mainB = new Float64Array(128); let mi = 0, ids = 0, worker: Worker | null = null; const byId = new Map<number, Frame>();
/** beats of this thread between a and b: how many, and the longest pause (ms) */
function beats(a: number, b: number): [number, number] { let n = 0, p = a, g = 0; for (let i = Math.max(0, mi - 128); i < mi; i++) { const t = mainB[i & 127]; if (t > a && t < b) { n++; g = Math.max(g, t - p); p = t; } } return [n, Math.round(Math.max(g, b - p))]; }
const evs: Ev[] = [], frames: Frame[] = [], scripts: { a: number; b: number; d: number; s: string }[] = [];
/** own timers: NOT through HitchLog.add, its sum steers the picture quality (frame governor) */
const own: Record<string, number> = {};
let on = Q.has('auto') && !IS_MOBILE && Q.get('hitchwhy') !== '0', cur: any = null, up = false;
/** something ran from `a` (performance.now) until now */
export function hitchEvent(k: string, a: number) { if (!on) return; const b = performance.now(); if (b - a < 1 && k[0] !== '!') return; evs.push({ a, b, k }); if (evs.length > 200) evs.shift(); }

function wrap(o: any, name: string, label: (a: any[]) => string) {
  const f = o?.[name]; if (typeof f !== 'function' || f.__why) return;
  const g = function (this: unknown, ...a: any[]) { const t = performance.now(); try { return f.apply(this, a); } finally { hitchEvent(label(a), t); } };
  (g as any).__why = true; o[name] = g;
}
export function installHitchWhy(game: any, log: HitchLog) {
  if (!on) return;
  try {
    const C = HTMLCanvasElement.prototype as any, X = CanvasRenderingContext2D.prototype as any;
    wrap(C, 'toDataURL', () => 'picture toDataURL'); wrap(C, 'toBlob', () => 'picture toBlob'); wrap(X, 'getImageData', () => 'getImageData');
    const gl = game.gfx.renderer.getContext(), time = (names: string[], key: string) => { for (const n of names) { const f = gl[n]; if (typeof f === 'function') gl[n] = (a: any, b: any, c: any, d: any, e: any, g: any, h: any, i: any, j: any, k: any) => { const t = performance.now(); try { return n === 'blitFramebuffer' ? f.call(gl, a, b, c, d, e, g, h, i, j, k) : f.call(gl, a, b, c, d, e); } finally { own[key] = (own[key] ?? 0) + performance.now() - t; } }; } };
    // (no rest arrays: ~700 draws a frame) calls that wait for the driver or the graphics card, and the draws themselves (a first draw can still build something)
    time(['getActiveUniform', 'getActiveAttrib', 'getProgramInfoLog', 'getShaderInfoLog', 'getUniformLocation', 'getAttribLocation'], 'programWait');
    time(['getQueryParameter', 'clientWaitSync', 'finish', 'getError', 'getBufferSubData'], 'gpuWait'); time(['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced'], 'drawCalls'); time(['clear', 'blitFramebuffer', 'bindFramebuffer'], 'targets');
    const hook = () => { const fs = game.featureStreamer; if (fs) { wrap(fs, 'construct', (a) => 'build ' + a[0]); wrap(fs, 'unload', (a) => 'unload ' + a[0]); wrap(fs, 'sweepGeometries', () => 'gpu sweep'); } };
    hook(); setTimeout(hook, 5000);
    const T = (globalThis as any).PerformanceObserver?.supportedEntryTypes ?? [], type = T.includes('long-animation-frame') ? 'long-animation-frame' : 'longtask';
    const seen = (e: any) => {
      if (type !== 'longtask') { whole('game', e, 0); return; }
      const base = (u: string) => String(u ?? '').split('?')[0].split('/').pop();
      const l = e.scripts?.length ? e.scripts : type === 'longtask' ? [e] : [];
      for (const s of l) if (s.duration > 5) scripts.push({ a: s.startTime, b: s.startTime + s.duration, d: Math.round(s.duration), s: `${s.invoker ?? s.attribution?.[0]?.containerSrc?.slice(-30) ?? s.name} ${base(s.sourceURL)}:${s.sourceFunctionName ?? ''}${s.forcedStyleAndLayoutDuration > 5 ? ' layout' + Math.round(s.forcedStyleAndLayoutDuration) : ''}` });
      while (scripts.length > 200) scripts.shift();
    };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) seen(e); }).observe({ type, buffered: false } as any);
    info.source = type; info.parallel = !!gl.getExtension('KHR_parallel_shader_compile'); // the driver can compile shaders in the background
  } catch (e) { info.source = String(e); }
  // two heartbeats, 10 ms: on this thread and in a worker. Both go on during a long frame = nobody asked the page for a frame (OBS, graphics card);
  // only the worker goes on = this thread was blocked; neither = the whole process stood still.
  try {
    const beat = () => { mainB[mi++ & 127] = performance.now(); setTimeout(beat, 10); }; beat();
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => { b.push(performance.timeOrigin + performance.now()); if (b.length > 400) b.splice(0, 200); }, 10); const b = []; onmessage = (e) => { const [i, a, z] = e.data; let n = 0, p = a, g = 0; for (const t of b) if (t > a && t < z) { n++; g = Math.max(g, t - p); p = t; } postMessage([i, n, Math.round(Math.max(g, z - p))]); };'], { type: 'text/javascript' })));
    w.onmessage = (e) => { const f = byId.get(e.data[0]); if (f) { f.wk = [e.data[1], e.data[2]]; byId.delete(e.data[0]); } }; w.onerror = () => { worker = null; }; worker = w;
  } catch { /* without the worker: only this thread's beat */ }
  try { splitOutside(game); } catch (e) { info.source += ' split: ' + String(e); }
  const mem = () => { const m = (performance as any).memory; return m ? m.usedJSHeapSize / 1048576 : 0; };
  let mb = mem();
  log.onFrame = (a, b, parts) => {
    const gc = fullGc(), t0 = stepAt, t1 = stepEnd;
    const m = mem(), d = m - mb; mb = m;
    const sr = game.showreel; if (sr) { if (sr.cur !== cur) { cur = sr.cur; evs.push({ a, b, k: '!cut' }); } const u = !!sr.still?.up; if (u !== up) { up = u; evs.push({ a, b, k: u ? '!still on' : '!still off' }); } }
    if (b - a < LONG) { for (const k in own) own[k] = 0; return; }
    const ph: Record<string, number> = {}; for (const [k, v] of Object.entries({ ...parts(), ...own }).sort((p, q) => q[1] - p[1]).slice(0, 9)) if (v >= 3 || k === 'newPrograms') ph[k] = Math.round(v);
    const f: Frame = { a, b, ph, mb: Math.round(d), bt: beats(a, b), st: up ? 1 : 0, gc, pre: 0, post: 0, gap: 0 };
    // step before drawing | rest of the step after the last drawing | between two steps
    const pr = parts(); if (t0 >= a) { f.pre = Math.round(b - (pr.render ?? 0) - t0); f.post = Math.round(Math.max(0, t1 - a)); f.gap = Math.round(t0 - Math.max(a, t1)); } frames.push(f); if (worker) { const i = ids++; byId.set(i, f); if (byId.size > 60) byId.clear(); worker.postMessage([i, performance.timeOrigin + a, performance.timeOrigin + b]); } if (frames.length > 60) frames.shift(); for (const k in own) own[k] = 0;
  };
}
const info = { source: '', parallel: false, gcs: 0 };
// A WeakRef is only emptied by a full garbage collection: tells whether one ended since the last frame.
let ref: WeakRef<object> | null = null;
const fullGc = () => { if (typeof WeakRef === 'undefined') return 0; const hit = !!ref && ref.deref() === undefined; if (hit) info.gcs++; if (hit || !ref) ref = new WeakRef({}); return hit ? 1 : 0; };
let stepAt = 0, stepEnd = 0;
/** where the time goes that no system claims: the game's own step, its named parts, timers, JSON, and the frames of the page around the game */
function splitOutside(game: any) {
  const timed = (o: any, n: string, k: string) => { const f = o?.[n]; if (typeof f !== 'function') return; o[n] = function (this: unknown, a: any, b: any) { const t = performance.now(); try { return f.call(this, a, b); } finally { own[k] = (own[k] ?? 0) + performance.now() - t; } }; };
  const tick = game.tick; game.tick = function (this: unknown, dt: number) { stepAt = performance.now(); try { return tick.call(this, dt); } finally { stepEnd = performance.now(); } };
  timed(game, 'updateCamera', 'camera'); timed(game.gfx, 'update', 'gfxUpdate'); timed(game, 'drainPhysicsEvents', 'physEvents'); timed(game, 'nearestVehicle', 'nearCar');
  // panels, guards and the still picture run on their own timers, not in the game step
  const marks = () => { const p = (window as any).__lmPanel, st = game.showreel?.still; if (game.layoutGuard) wrap(game.layoutGuard, 'check', () => 'LayoutGuard.check'); if (p) for (const n of ['tick', 'ingest', 'release', 'ingestStream', 'fitOut', 'renderList']) wrap(p, n, () => 'panel.' + n); if (st) for (const n of ['watch', 'grab', 'shoot']) wrap(st, n, () => 'still.' + n); };
  marks(); setTimeout(marks, 5000);
  // models are copied and set up behind a promise, right after the frame step: who
  const born = (o: any, n: string, label: (self: any, a: any[]) => string) => { const f = o?.[n]; if (typeof f !== 'function') return; o[n] = function (this: any, ...a: any[]) { const t = performance.now(), p = f.apply(this, a), k = label(this, a); hitchEvent(k, t); const end = () => { const e = performance.now(); evs.push({ a: e, b: e, k: k + ' ready' }); if (evs.length > 200) evs.shift(); }; p?.then?.(end, end); return p; }; };
  void import('./Assets').then((m) => born(m.Assets, 'clone', (_s, a) => 'copy ' + String(a[0]).split('/').pop())).catch(() => { /* the log only */ });
  void import('../entities/Vehicle').then((m) => born((m.Vehicle as any).prototype, 'loadModel', (v) => 'car ' + v.kind)).catch(() => { /* the log only */ });
  void import('../entities/CharacterModel').then((m) => born((m.CharacterModel as any).prototype, 'load', (c) => 'person ' + c.def?.id)).catch(() => { /* the log only */ });
  // a file that arrived and was read or parsed here
  const RP = Response.prototype as any; for (const n of ['json', 'text']) { const f = RP[n]; RP[n] = function (this: Response) { const u = this.url.split('?')[0].split('/').slice(-2).join('/'), p = f.call(this); p.then((v: any) => { const t = performance.now(); evs.push({ a: t, b: t, k: `net ${u}${typeof v === 'string' ? ' ' + (v.length >> 10) + 'KB' : ''}` }); if (evs.length > 200) evs.shift(); }, () => { /* the caller's */ }); return p; }; }
  const slow = (k: string, t: number) => { const b = performance.now(); if (b - t > 8) { scripts.push({ a: t, b, d: Math.round(b - t), s: k }); while (scripts.length > 200) scripts.shift(); } };
  const J = JSON as any; for (const n of ['parse', 'stringify']) { const f = J[n]; J[n] = function (a: any, b: any, c: any) { const t = performance.now(); try { return f.call(J, a, b, c); } finally { if (performance.now() - t > 8) slow(`JSON.${n}`, t); } }; }
  const w = window as any; for (const n of ['setTimeout', 'setInterval']) { const f = w[n]; w[n] = function (cb: any, ...a: any[]) { if (typeof cb !== 'function') return f.call(window, cb, ...a); return f.call(window, function (this: unknown, ...x: any[]) { const t = performance.now(); try { return cb.apply(this, x); } finally { if (performance.now() - t > 8) slow(`${n} ${cb.name || String(cb).replace(/\s+/g, ' ').slice(0, 70)}`, t); } }, ...a); }; }
  // the page around the game shares this thread: its long frames, on this page's clock
  const top = window.parent as any; if (top !== window && top.PerformanceObserver) { const d = top.performance.timeOrigin - performance.timeOrigin; new top.PerformanceObserver((l: any) => { for (const e of l.getEntries()) whole('host', e, d); }).observe({ type: 'long-animation-frame' }); }
}
/** one long frame as the browser saw it: script before drawing, frame callbacks, style and layout + the rest */
function whole(who: string, e: any, d: number) {
  const a = e.startTime + d, b = a + e.duration, r = Math.round, rs = e.renderStart ? e.renderStart + d : b, ss = e.styleAndLayoutStart ? e.styleAndLayoutStart + d : b;
  scripts.push({ a, b, d: r(e.duration), s: `${who} frame: before ${r(rs - a)} callbacks ${r(Math.max(0, ss - rs))} style ${r(b - ss)} ${(e.scripts ?? []).filter((s: any) => s.duration > 5).sort((p: any, q: any) => q.duration - p.duration).slice(0, 3).map((s: any) => `${s.invoker} ${r(s.duration)} ${String(s.sourceURL ?? '').split('?')[0].split('/').pop()}:${s.sourceFunctionName ?? ''}`).join(', ')}` });
  while (scripts.length > 200) scripts.shift();
}
/** the long frames since the last call, each with what overlapped it */
export function hitchWhy() {
  if (!on) return null;
  const out = frames.splice(0).map((f) => ({
    t: Math.round(f.a / 100) / 10, ms: Math.round(f.b - f.a), ph: f.ph, mb: f.mb, /* beats and longest pause: this thread, worker */ bt: f.bt, wk: f.wk, /* 1 = the cut's still picture covers the game: nobody sees it */ st: f.st, gc: f.gc, pre: f.pre, post: f.post, gap: f.gap,
    ev: evs.filter((e) => e.b > f.a - (e.k[0] === '!' ? 400 : 0) && e.a < f.b).slice(0, 16).map((e) => e.k + (e.k[0] === '!' ? '' : ' ' + Math.round(e.b - e.a))),
    js: scripts.filter((s) => s.b > f.a && s.a < f.b).sort((p, q) => q.d - p.d).slice(0, 4).map((s) => `${s.d} ${s.s}`),
  }));
  return { source: info.source, parallel: info.parallel, gcs: info.gcs, origin: Math.round(performance.timeOrigin), frames: out };
}
