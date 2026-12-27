import * as THREE from 'three';

/**
 * Where the CPU time of gfx.render goes. Off by default: runs only when called (rig: tools/qa/examples/render-split.mjs), or on the stream page
 * with `?auto&rsplit=1`, where PerfBeacon sends it as `rsplit`). Three short phases, everything is wrapped only while its phase runs:
 *  parts: ms per frame of every part; draws by what they had to switch; shadow cascades one by one
 *  gl:    calls and ms per frame of the WebGL functions, by group (each timed call costs ~2 clock reads: `clockUs`)
 *  why:   which nodes get a matrix update (by top-level owner), which materials make three look their program up again, and the flag that did it
 */
const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const FLAGS = ['__version', 'lightsStateVersion', 'instancing', 'instancingColor', 'skinning', 'batching', 'batchingColor', 'vertexAlphas', 'vertexTangents',
  'morphTargets', 'morphTargetsCount', 'envMap', 'fog', 'outputColorSpace', 'toneMapping', 'numClippingPlanes'];

function glGroup(k: string): string | null {
  if (k === 'useProgram') return 'useProgram';
  if (/^uniform/.test(k)) return 'uniform';
  if (k === 'bindVertexArray') return 'bindVertexArray';
  if (/^draw(Arrays|Elements|Range)|^multiDraw/.test(k)) return 'draw';
  if (/^(bindTexture|activeTexture|bindSampler)$/.test(k)) return 'bindTexture';
  if (/^(bufferData|bufferSubData)$/.test(k)) return 'bufferUpload';
  if (/^(tex(Sub)?Image|compressedTex|texStorage|generateMipmap|copyTex)/.test(k)) return 'textureUpload';
  if (/^(bindBuffer|vertexAttrib|enableVertexAttrib|disableVertexAttrib)/.test(k)) return 'attribSetup';
  if (/^(enable|disable|blend|depth|cull|frontFace|polygonOffset|colorMask|stencil|scissor|viewport|lineWidth)/.test(k)) return 'state';
  if (/^(bindFramebuffer|clear|drawBuffers|invalidate|blitFramebuffer)/.test(k)) return 'framebuffer';
  if (/^(get|is|check|read|fenceSync|clientWait)/.test(k)) return 'get';
  return null;
}

export async function renderSplit(game: any, frames = 12) {
  const gfx = game.gfx, R = gfx.renderer as any, scene = gfx.scene as THREE.Scene, props = R.properties, gl = R.getContext() as any;
  const undo: (() => void)[] = [];
  const swap = (o: any, k: string, f: (orig: any) => any) => {
    const own = Object.prototype.hasOwnProperty.call(o, k), orig = o[k]; if (typeof orig !== 'function') return;
    o[k] = f(orig); undo.push(() => { if (own) o[k] = orig; else delete o[k]; });
  };
  const back = () => { while (undo.length) undo.pop()!(); };
  const ms: Record<string, number> = {}; const add = (k: string, v: number) => { ms[k] = (ms[k] ?? 0) + v; };
  const timed = (o: any, k: string, label: string) => { if (o) swap(o, k, (f) => function (this: unknown, ...a: unknown[]) { const t = performance.now(); try { return f.apply(this, a); } finally { add(label, performance.now() - t); } }); };
  const run = async (n: number) => { const f0 = game.frame; for (let i = 0; i < n * 3 && game.frame < f0 + n; i++) await raf(); return Math.max(1, game.frame - f0); };
  const out: any = {};
  let clock = performance.now(); { const t = clock; for (let i = 0; i < 20000; i++) clock = performance.now(); out.clockUs = r3((clock - t) / 20); }
  await raf();
  try { // ---- 1) parts
    const cls: Record<string, { n: number; ms: number }> = {}, C = (k: string, v: number) => { const c = (cls[k] ??= { n: 0, ms: 0 }); c.n++; c.ms += v; };
    const progs = new Set<unknown>(), mats = new Set<unknown>(); let lastM: unknown = null, lastP: unknown = null, inMain = false, cas = -1, casT = 0;
    const cN = [0, 0, 0], cMs = [0, 0, 0], cDraws = [0, 0, 0], closeCas = () => { if (cas >= 0) cMs[cas] += performance.now() - casT; cas = -1; };
    timed(gfx, 'render', 'gfx.render'); timed(gfx.diet, 'frame', 'diet.frame'); timed(gfx.warm, 'step', 'warm.step'); timed(gfx.eventLights, 'update', 'eventLights');
    (gfx.composer.passes as any[]).forEach((p, i) => { if (p.enabled !== false) timed(p, 'render', i === 0 ? 'pass0.scene' : 'post.passes'); });
    timed(scene, 'updateMatrixWorld', 'main.updateMatrixWorld'); timed(scene, 'onBeforeRender', 'main.cullHooks'); timed(scene, 'onAfterRender', 'main.restoreHooks');
    swap(R, 'render', (f) => function (this: unknown, s: unknown, c: unknown) { if (s !== scene) return f.call(this, s, c); inMain = true; lastM = lastP = null; const t = performance.now(); try { return f.call(this, s, c); } finally { inMain = false; add('main.total', performance.now() - t); } });
    swap(R.shadowMap, 'render', (f) => function (this: unknown, ...a: any[]) { const t = performance.now(); try { return f.apply(this, a); } finally { closeCas(); add(a[0]?.length ? 'main.shadow' : 'post.shadowNoop', performance.now() - t); } });
    if (gfx.shadow?.getFrustum) swap(gfx.shadow, 'getFrustum', (f) => function (this: any, i = 0) { closeCas(); cas = i; casT = performance.now(); if (!(this.skipMask & (1 << i))) cN[i]++; return f.call(this, i); });
    swap(R.renderLists, 'get', (f) => function (this: unknown, ...a: unknown[]) { const l = f.apply(this, a); if (!Object.prototype.hasOwnProperty.call(l, '__rs')) { l.__rs = 1; const so = l.sort; l.sort = function (...b: unknown[]) { const t = performance.now(); try { return so.apply(this, b); } finally { if (inMain) add('main.sort', performance.now() - t); } }; undo.push(() => { l.sort = so; delete l.__rs; }); } return l; });
    swap(R, 'renderBufferDirect', (f) => function (this: unknown, cam: unknown, s: unknown, g: unknown, m: any, o: any, grp: unknown) {
      if (!s) { if (cas >= 0) cDraws[cas]++; const t = performance.now(); try { return f.call(this, cam, s, g, m, o, grp); } finally { add('shadow.draws', performance.now() - t); } }
      if (s !== scene) return f.call(this, cam, s, g, m, o, grp);
      const mp = props.get(m), b = FLAGS.map((k) => mp[k]), t = performance.now();
      try { return f.call(this, cam, s, g, m, o, grp); } finally {
        const d = performance.now() - t, p = mp.currentProgram; add('main.draws', d); progs.add(p); mats.add(m);
        let look = false; for (let i = 0; i < FLAGS.length; i++) if (b[i] !== mp[FLAGS[i]]) { look = true; break; }
        C((look ? 'lookup' : p !== lastP ? 'newProgram' : m !== lastM ? 'newMaterial' : 'same') + (m.transparent ? '/T' : ''), d); lastM = m; lastP = p;
      }
    });
    const n = await run(frames); back();
    out.frames = n; out.ms = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, r3(v / n)]).sort((a: any, b: any) => b[1] - a[1]));
    const g = (k: string) => (ms[k] ?? 0) / n;
    out.ms['main.walk+rest'] = r3(g('main.total') - g('main.updateMatrixWorld') - g('main.cullHooks') - g('main.restoreHooks') - g('main.shadow') - g('main.sort') - g('main.draws'));
    out.draws = Object.fromEntries(Object.entries(cls).map(([k, c]) => [k, { n: r3(c.n / n), us: r3((c.ms * 1000) / c.n), ms: r3(c.ms / n) }]));
    out.programs = progs.size; out.materials = mats.size;
    out.cascades = [0, 1, 2].map((i) => ({ rendered: r3(cN[i] / n), msPerFrame: r3(cMs[i] / n), drawsPerFrame: r3(cDraws[i] / n) }));
  } finally { back(); }
  await raf();
  try { // ---- 2) GL calls of the main scene pass (shadow included) and the rest
    const G: Record<string, { n: number; ms: number }> = {}; let where = 'post';
    swap(R, 'render', (f) => function (this: unknown, s: unknown, c: unknown) { if (s !== scene) return f.call(this, s, c); where = 'main'; try { return f.call(this, s, c); } finally { where = 'post'; } });
    swap(R.shadowMap, 'render', (f) => function (this: unknown, ...a: any[]) { const w = where; if (a[0]?.length) where = 'shadow'; try { return f.apply(this, a); } finally { where = w; } });
    for (const k in gl) { if (typeof gl[k] !== 'function') continue; const grp = glGroup(k); if (!grp) continue;
      swap(gl, k, (f) => function (...a: unknown[]) { const t = performance.now(), v = f.apply(gl, a), e = (G[where + '.' + grp] ??= { n: 0, ms: 0 }); e.ms += performance.now() - t; e.n++; return v; }); }
    const n = await run(frames); back();
    out.gl = Object.fromEntries(Object.entries(G).sort((a, b) => b[1].ms - a[1].ms).map(([k, e]) => [k, [Math.round(e.n / n), r3(e.ms / n)]]));
  } finally { back(); }
  await raf();
  try { // ---- 3) why
    const shown = (o: THREE.Object3D) => { for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false; return true; };
    const own = new Map<string, number>(), by = new Map<string, number>(), kinds = new WeakMap<object, string>(), cp = gfx.camera.position, flips = new Map<string, number>(); let up = 0, inU = false;
    const name = (o: THREE.Object3D) => { let p: THREE.Object3D = o; while (p.parent && p.parent !== scene) p = p.parent; return (p.name || p.type).replace(/[@#].*$/, ''); };
    swap(scene, 'updateMatrixWorld', (f) => function (this: unknown, ...a: unknown[]) { inU = true; try { return f.apply(this, a); } finally { inU = false; } });
    swap(THREE.Object3D.prototype, 'updateMatrix', (f) => function (this: THREE.Object3D) { if (inU) { up++; const k = name(this); own.set(k, (own.get(k) ?? 0) + 1); let p: THREE.Object3D = this; while (p.parent && p.parent !== scene) p = p.parent; let kd = kinds.get(p); if (!kd) { let b = false; p.traverse((x) => { if ((x as any).isBone) b = true; }); kd = b ? (/^vehicle/.test(p.name) ? 'vehicle+driver' : 'character') : /^vehicle/.test(p.name) ? 'vehicle' : 'other'; kinds.set(p, kd); } const e = this.matrixWorld.elements, d = Math.hypot(e[12] - cp.x, e[13] - cp.y, e[14] - cp.z), q = `${kd}${(this as any).isBone ? '/bone' : ''} ${d < 30 ? '<30' : d < 60 ? '<60' : d < 100 ? '<100' : d < 170 ? '<170' : '>170'}${shown(this) ? '' : ' hidden'}`; by.set(q, (by.get(q) ?? 0) + 1); } return f.call(this); });
    swap(R, 'renderBufferDirect', (f) => function (this: unknown, cam: unknown, s: unknown, g: unknown, m: any, o: any, grp: unknown) {
      if (s !== scene) return f.call(this, cam, s, g, m, o, grp);
      const mp = props.get(m), b = FLAGS.map((k) => mp[k]), r = f.call(this, cam, s, g, m, o, grp);
      const w = FLAGS.filter((k, i) => b[i] !== mp[k]); if (w.length) { const k = `${w.slice(0, 3).join('+')} | ${m.name || m.type} | ${name(o)}`; flips.set(k, (flips.get(k) ?? 0) + 1); }
      return r;
    });
    const n = await run(6); back();
    const top = (m: Map<string, number>, c: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, c).map(([k, v]) => `${k} ${r3(v / n)}`);
    out.matrixUpdates = Math.round(up / n); out.matrixOwners = top(own, 25); out.matrixBy = top(by, 24); out.lookups = top(flips, 25);
  } finally { back(); }
  return out;
}

/** true only on the stream page with the flag */
export const rsplitOn = typeof location !== 'undefined' && new URLSearchParams(location.search).get('rsplit') === '1';
