import * as THREE from 'three';

/**
 * Dev profiler: `await game.gfx.drawStats()` hooks the next N frames and returns draw calls / triangles per pass (main,
 * shadow cascades) and per batch name (chunk suffix "@x,z" stripped), averaged per frame. Zero cost when not running.
 * Use it to measure street-level budgets (target: <= 450 calls and <= 2.5 M tris per frame incl. shadows).
 */
export interface DrawStatsResult {
  frames: number;
  main: { calls: number; tris: number };
  shadow: { calls: number; tris: number };
  total: { calls: number; tris: number };
  /** top batches by main-pass calls: "name: calls c / ktris k" */
  topMain: string[];
  /** top batches by shadow triangles */
  topShadow: string[];
}

const label = (o: THREE.Object3D, scene: THREE.Scene) => {
  let n = o.name, p: THREE.Object3D | null = o;
  while (!n && p && p.parent && p.parent !== scene) { p = p.parent; n = p.name; }
  return (n || `${o.type}:${(o as THREE.Mesh).material && ((o as THREE.Mesh).material as THREE.Material).type}`).replace(/@.*$/, '');
};

export async function drawStats(renderer: THREE.WebGLRenderer, scene: THREE.Scene, frames = 6): Promise<DrawStatsResult> {
  const R = renderer as any;
  const orig = R.renderBufferDirect;
  const main = [0, 0], shadow = [0, 0];
  const by = new Map<string, number[]>();
  let n = 0;
  R.renderBufferDirect = function (camera: THREE.Camera, sc: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: unknown) {
    const isMain = sc === scene, isShadow = !sc && (camera as THREE.OrthographicCamera).isOrthographicCamera;
    if (isMain || isShadow) {
      const idx = geometry.index, cnt = idx ? idx.count : (geometry.attributes.position?.count ?? 0);
      const im = object as THREE.InstancedMesh;
      const tris = (cnt / 3) * (im.isInstancedMesh ? im.count : 1);
      const t = isMain ? main : shadow; t[0]++; t[1] += tris;
      const k = label(object, scene); let b = by.get(k); if (!b) by.set(k, (b = [0, 0, 0, 0]));
      if (isMain) { b[0]++; b[1] += tris; } else { b[2]++; b[3] += tris; }
    }
    return orig.call(this, camera, sc, geometry, material, object, group);
  };
  try {
    for (; n < frames; n++) await new Promise((r) => requestAnimationFrame(r));
  } finally { R.renderBufferDirect = orig; }
  const f = Math.max(1, n), r0 = (v: number) => Math.round(v / f);
  const e = [...by.entries()];
  return {
    frames: f,
    main: { calls: r0(main[0]), tris: r0(main[1]) },
    shadow: { calls: r0(shadow[0]), tris: r0(shadow[1]) },
    total: { calls: r0(main[0] + shadow[0]), tris: r0(main[1] + shadow[1]) },
    topMain: e.sort((a, b) => b[1][0] - a[1][0]).slice(0, 25).map(([k, v]) => `${k}: ${(v[0] / f).toFixed(1)}c ${(v[1] / f / 1e3).toFixed(0)}k`),
    topShadow: e.sort((a, b) => b[1][3] - a[1][3]).slice(0, 15).map(([k, v]) => `${k}: ${(v[2] / f).toFixed(1)}c ${(v[3] / f / 1e3).toFixed(0)}k`),
  };
}

/**
 * Full dev profile (game.gfx.drawStats()): draw counts, GPU timer segments, CPU split and toggle probes as compact JSON.
 * Takes ~12 s (probes run 60 frames each). Dynamic resolution is paused while it runs.
 */
export async function fullProfile(gfx: any, opts: { frames?: number; probes?: boolean } = {}) {
  const { profileTimings, runProbes, profileDraws } = await import('./GpuProfile');
  const R: THREE.WebGLRenderer = gfx.renderer, post = gfx.post;
  const dyn = gfx.dynamicRes; gfx.dynamicRes = false;
  try {
    const d = await drawStats(R, gfx.scene, opts.frames ?? 6);
    const draws = { main: [d.main.calls, Math.round(d.main.tris / 1e3)], shadow: [d.shadow.calls, Math.round(d.shadow.tris / 1e3)], topMain: d.topMain.slice(0, 10), topShadow: d.topShadow.slice(0, 6) };
    const timing = await profileTimings(R, gfx.composer, 30);
    const px = R.getPixelRatio(), size = R.getSize(new THREE.Vector2());
    const out: Record<string, unknown> = { canvas: [Math.round(size.x * px), Math.round(size.y * px)], pr: Math.round(px * 100) / 100, draws, timing };
    out.mainByDraw = await profileDraws(R, gfx.scene, 10);
    out.diet = gfx.diet?.bench();
    const [{ staticBatch }, { interiorCull }, { warmupStats }] = await Promise.all([import('./StaticBatch'), import('./InteriorCull'), import('./Warmup')]);
    out.staticBatch = { ...staticBatch };
    out.interiorCull = { ...interiorCull };
    out.warmup = { ...warmupStats, jsMs: Math.round(warmupStats.jsMs) };
    const h = gfx.hitchLog?.({ top: 3 });
    if (h) out.hitches = { over25: h.over, worstMs: h.worstMs, worst: h.worst };
    if (opts.probes !== false) {
      const sm = R.shadowMap as any, smRender = sm.render;
      const ui = document.getElementById('ui');
      const comp = gfx.composer, compRender = comp.render;
      out.probes = await runProbes({
        res50: [() => { R.setPixelRatio(px * 0.5); gfx.resize(); }, () => { R.setPixelRatio(px); gfx.resize(); }],
        noPost: [() => { comp.render = () => R.render(gfx.scene, gfx.camera); }, () => { comp.render = compRender; }],
        noShadowUpdate: [() => { sm.render = () => {}; }, () => { sm.render = smRender; }],
        noAO: [() => { post.ao.enabled = false; }, () => { post.ao.enabled = true; }],
        noSSRpass: [() => { post.wetPass.enabled = false; }, () => { post.wetPass.enabled = true; }],
        hudHidden: [() => { if (ui) ui.style.visibility = 'hidden'; }, () => { if (ui) ui.style.visibility = ''; }],
      });
    }
    return out;
  } finally { gfx.dynamicRes = dyn; }
}
