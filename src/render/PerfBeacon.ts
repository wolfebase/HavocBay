import { occlAB } from './BuildingOcclusion';
import { idleAB } from '../core/IdleThrottle';
import { renderAB } from './MatVariants';
import { hitchEvent, hitchWhy, installHitchWhy } from './HitchWhy';
import { instIdle } from './InstIdle';
import { progHold } from './ProgramHold';
import { featGate } from './FeatureGate';
import { progKeepReport } from './ProgramKeep';
import { progTraceReport } from './ProgramTrace';
import * as THREE from 'three';

/**
 * Live perf beacon (stream page only, ?auto). Nobody can open devtools on the OBS browser source, so the page measures
 * itself and POSTs {kind:'perf', ...} to tools/runtime-sink.mjs (127.0.0.1:5174 -> logs/perf.json, short history).
 *  - every MINUTE: game.prof for ~5 s (per-system ms/frame), renderer counts, scene census, governor / culler state,
 *    heap. Cost: the profiler's performance.now() pairs for 5 s plus one scene traversal (~a few ms).
 *  - every 5th report: GPU timer segments + CPU split inside the renderer (GpuProfile.profileTimings, 30 frames) and
 *    draw counts per batch (6 frames). Both only wrap functions while they run: nothing visible changes on stream.
 * Never the toggle probes of gfx.drawStats() (they switch post / resolution / HUD off on air).
 * Everything is in try/catch: a beacon failure must never touch the stream.
 */
const SINK = 'http://127.0.0.1:5174/';
const r1 = (v: number) => Math.round(v * 10) / 10;

function census(scene: THREE.Scene) {
  let nodes = 0, meshes = 0, instanced = 0, instances = 0, lights = 0, skinned = 0, visibleMeshes = 0, frozenLike = 0;
  const top: [string, number, number][] = [];
  const fat: [THREE.Object3D, number][] = [];
  for (const c of scene.children) {
    let n = 0, m = 0;
    c.traverse((o) => {
      n++;
      const a = o as any;
      if (a.isMesh) { m++; meshes++; if (a.isInstancedMesh) { instanced++; instances += a.count; } if (a.isSkinnedMesh) skinned++; }
      else if (a.isLight) lights++;
      if (!o.matrixAutoUpdate) frozenLike++;
      if (o.children.length > 150) fat.push([o, o.children.length]);
    });
    nodes += n;
    top.push([c.name || c.type, n, m]);
  }
  scene.traverseVisible((o) => { if ((o as any).isMesh) visibleMeshes++; });
  top.sort((a, b) => b[1] - a[1]);
  fat.sort((a, b) => b[1] - a[1]);
  const path = (o: THREE.Object3D) => { const p: string[] = []; for (let x: THREE.Object3D | null = o; x && x !== scene && p.length < 5; x = x.parent) p.push(x.name || x.type); return p.reverse().join('/'); };
  return { fatParents: fat.slice(0, 8).map(([o, n]) => `${path(o)}:${n}`), children: scene.children.length, nodes, meshes, visibleMeshes, instanced, instances, lights, skinned, manualMatrix: frozenLike, heaviest: top.slice(0, 15).map((t) => `${t[0]}:${t[1]}n/${t[2]}m`) };
}

const raf = () => new Promise<number>((r) => requestAnimationFrame(r));

/** main-pass draws / program switches / material switches / distinct programs, averaged per frame; renderMs = CPU ms of
 *  renderer.render(mainScene) per frame (includes the shadow pass that runs inside it) */
async function bindSample(R: THREE.WebGLRenderer, scene: THREE.Scene, frames: number) {
  const Ra = R as any, props = Ra.properties;
  const origRender = Ra.render, origRBD = Ra.renderBufferDirect;
  let inMain = false, draws = 0, progSw = 0, matSw = 0, ms = 0, lastProg: unknown = null, lastMat: unknown = null;
  const progs = new Set<unknown>();
  Ra.render = function (s: THREE.Object3D, c: THREE.Camera) {
    if (s !== scene) return origRender.call(this, s, c);
    inMain = true; lastProg = null; lastMat = null;
    const t = performance.now();
    try { return origRender.call(this, s, c); } finally { ms += performance.now() - t; inMain = false; }
  };
  Ra.renderBufferDirect = function (cam: unknown, s: unknown, geo: unknown, mat: THREE.Material, obj: unknown, grp: unknown) {
    const r = origRBD.call(this, cam, s, geo, mat, obj, grp);
    if (inMain && s === scene) { // shadow-map draws pass scene = null
      draws++;
      if (mat !== lastMat) { matSw++; lastMat = mat; }
      const p = props.get(mat)?.currentProgram;
      if (p !== lastProg) { progSw++; lastProg = p; }
      progs.add(p);
    }
    return r;
  };
  try { for (let i = 0; i < frames; i++) await raf(); await raf(); }
  finally { Ra.render = origRender; Ra.renderBufferDirect = origRBD; }
  const f = frames;
  return { draws: Math.round(draws / f), programSwitches: Math.round(progSw / f), materialSwitches: Math.round(matSw / f), programs: Math.round(progs.size), renderMs: r1(ms / f) };
}

/** over the game's own frames (a refresh that PaceTrial holds back is not one) */
async function fpsOver(ms: number, game: any) {
  const t0 = performance.now(); let n = 0; let worst = 0; let last = t0; const all: number[] = [];
  let f = game.frame;
  while (performance.now() - t0 < ms) { const t = await raf(); if (game.frame === f) continue; f = game.frame; worst = Math.max(worst, t - last); all.push(t - last); last = t; n++; }
  all.shift(); // the first one began before the window
  let swing = 0; for (let i = 1; i < all.length; i++) swing += Math.abs(all[i] - all[i - 1]);
  const mid = all.length ? swing / Math.max(1, all.length - 1) : 0; all.sort((a, b) => a - b); const at = (q: number) => r1(all[Math.min(all.length - 1, Math.floor(all.length * q))] ?? 0);
  /** frame times (ms): median, 95th, 99th percentile; swing = mean difference between neighbouring frames (an even pace is near 0) */
  const pace = { p50: at(0.5), p95: at(0.95), p99: at(0.99), swing: r1(mid) };
  return { pace, fps: r1((n * 1000) / (performance.now() - t0)), worstMs: Math.round(worst) };
}

export function startPerfBeacon(game: any, loadedAt: number) {
  if (!/[?&]auto\b/.test(location.search)) return;
  if ((window as any).__perfBeacon) return;
  (window as any).__perfBeacon = true;
  try { installHitchWhy(game, game.gfx.hitch); } catch { /* the log only */ }
  let n = 0, busy = false;
  // vehicle churn: traffic despawning / respawning builds a whole new car model each time
  const churn = { spawns: 0, removes: 0, spawnMs: 0, removeMs: 0, maxSpawnMs: 0, t: performance.now() };
  const fleetLog = new Map<string, string[]>(); let fleetN = 0;
  try {
    const sv = game.spawnVehicle, rv = game.removeVehicle;
    // first frame outside the wrappers (FeatureStreamer wraps spawnVehicle too)
    const caller = () => { try { for (const l of String(new Error().stack).split('\n').slice(3)) { const m = /([A-Za-z0-9_]+)\.ts.*?:(\d+):\d+/.exec(l); if (m && !/^(FeatureStreamer|PerfBeacon|Game)$/.test(m[1])) return m[1]; } return '?'; } catch { return '?'; } };
    // last spawns / removals of the biggest AI fleet: who creates a car, who lets it go (a fleet that only shows '+' leaks)
    const fleet = (op: string, v: any, p: any) => {
      try {
        const by = v?.__by; if (!by || by === 'early' || by === 'Traffic') return;
        const fr = String(new Error().stack).split('\n').slice(3).map((l) => /([A-Za-z0-9_]+)\.ts.*?:(\d+):\d+/.exec(l)).filter((m) => m && !/^(FeatureStreamer|PerfBeacon|HitchLog)$/.test(m[1])).slice(0, 2).map((m) => `${m![1]}:${m![2]}`).join('<');
        const L = fleetLog.get(by) ?? []; if (!L.length) fleetLog.set(by, L);
        L.push(`${game.time.toFixed(0)}s ${op}${(v.__n ??= ++fleetN)} ${game.gfx.timeOfDay.toFixed(1)}h ${p ? `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}` : ''} ${fr}`); if (L.length > 24) L.shift();
      } catch { /* */ }
    };
    game.spawnVehicle = function (...a: unknown[]) { churn.spawns++; const t0 = performance.now(); const v = sv.apply(this, a); const dt = performance.now() - t0; churn.spawnMs += dt; if (dt > churn.maxSpawnMs) churn.maxSpawnMs = dt; try { if (v && typeof v === 'object') { (v as any).__by = caller(); fleet('+', v, a[1]); } } catch { /* */ } return v; };
    game.removeVehicle = function (...a: unknown[]) { churn.removes++; fleet('-', a[0], (a[0] as any)?.position); const t0 = performance.now(); try { return rv.apply(this, a); } finally { churn.removeMs += performance.now() - t0; } };
  } catch { /* */ }
  const run = async () => {
    if (busy || document.hidden) return;
    if (((window as any).__hold ?? 0) > Date.now()) return;
    busy = true;
    const out: Record<string, unknown> = { kind: 'perf', at: Date.now(), loadedAt, upS: Math.round((Date.now() - loadedAt) / 1000), n };
    try { const d = game.streamPolicy?.debug?.(); if (d) { const { names, ...rest } = d; void names; out.streamPolicy = rest; } } catch { /* */ }
    try {
      const gfx = game.gfx;
      // 1) per-system profile over ~5 s (only if nobody else is profiling)
      try {
        if (!game.profData) {
          game.prof(true);
          const f = await fpsOver(5000, game);
          out.fps = f.fps; out.worstFrameMs = f.worstMs; out.pace = f.pace; out.paceTrial = game.pace?.report?.() ?? null;
          out.prof = game.prof(false);
        } else out.fps = (await fpsOver(2000, game)).fps;
      } catch (e) { out.profErr = String(e); try { game.prof(false); } catch { /* */ } }
      // 2) counters
      try {
        const R: THREE.WebGLRenderer = gfx.renderer;
        const size = R.getSize(new THREE.Vector2()), pr = R.getPixelRatio();
        out.renderer = { calls: R.info.render.calls, triangles: R.info.render.triangles, points: R.info.render.points, lines: R.info.render.lines,
          geometries: R.info.memory.geometries, textures: R.info.memory.textures, programs: R.info.programs?.length ?? 0,
          canvas: [Math.round(size.x * pr), Math.round(size.y * pr)], pr: Math.round(pr * 100) / 100 };
        out.dynRes = gfx.dynRes?.state?.();
        out.frameMs = r1(gfx.frameMs ?? 0);
        out.postDegrade = gfx.post?.degrade;
        out.occlAB = occlAB(); out.idleAB = idleAB(); out.renderAB = renderAB.report(); out.progTrace = progTraceReport(); try { const { sceneDiet } = await import('./SceneDiet'); out.dietScan = JSON.parse(JSON.stringify(sceneDiet.scan)); } catch { /* */ }
        try { out.sky = { tod: r1(gfx.timeOfDay), sunY: Math.round((gfx.sunDir?.y ?? 0) * 100) / 100, wx: String((game as any).weather?.name ?? ''), acts: game.showreel?.debug?.().show?.scene }; } catch { /* the sample only */ } // low sun = long shadows, lamps on
        out.shadow = { maxDistance: gfx.shadow?.maxDistance, midEvery: gfx.shadow?.midEvery, farEvery: gfx.shadow?.farEvery };
      } catch (e) { out.rendererErr = String(e); }
      try { const t = performance.now(); out.scene = census(gfx.scene); out.censusMs = r1(performance.now() - t); hitchEvent('own sample: scene count', t); } catch (e) { out.sceneErr = String(e); }
      // CPU calibration: a fixed matrix workload (same code on the rig) tells how fast this process really runs
      try {
        const A = new THREE.Matrix4(), B = new THREE.Matrix4().makeRotationY(0.3), C = new THREE.Matrix4();
        const t = performance.now(); for (let i = 0; i < 200000; i++) { C.multiplyMatrices(A, B); A.copy(C); }
        out.cpuCalMs = r1(performance.now() - t);
      } catch { /* */ }
      try {
        out.systems = game.systems?.length;
        out.colliders = game.world?.colliders?.len?.(); out.bodies = game.world?.bodies?.len?.();
        try { let awake = 0, dyn = 0, kin = 0, disabled = 0; game.world.bodies.forEach((b: any) => { if (b.isDynamic()) { if (b.isEnabled && !b.isEnabled()) { disabled++; return; } dyn++; if (!b.isSleeping()) awake++; } else if (b.isKinematic()) kin++; }); out.bodyStates = { dynamic: dyn, awake, kinematic: kin, disabled }; } catch { /* */ }
        try {
          // awake dynamic bodies by signature: owner kind if known, else first collider shape + mass
          const owner = new Map<number, string>();
          for (const v of game.vehicles as any[]) try { owner.set(v.body.handle, 'vehicle:' + (v.driver ?? 'parked')); } catch { /* */ }
          const sig: Record<string, number> = {};
          game.world.bodies.forEach((b: any) => {
            if (!b.isDynamic() || b.isSleeping() || (b.isEnabled && !b.isEnabled())) return;
            let k = owner.get(b.handle);
            if (!k) { const c = b.numColliders() ? b.collider(0) : null; k = `${c ? c.shapeType() : 'none'}/${Math.round(b.mass())}kg${b.isCcdEnabled() ? '/ccd' : ''}`; }
            sig[k] = (sig[k] ?? 0) + 1;
          });
          out.awakeBy = Object.entries(sig).sort((x, y) => y[1] - x[1]).slice(0, 12);
        } catch { /* */ }
        try { out.gpuSweep = game.featureStreamer?.debug?.().gpu; out.unloadSweep = { ...(globalThis as any).__unloadSweep }; } catch { /* */ }
        out.vehicles = game.vehicles?.length;
        try { const D = game.traffic?.drivers as Map<unknown, unknown> | undefined; if (D) { const V = new Set(game.vehicles); let dead = 0; for (const v of D.keys()) if (!V.has(v)) dead++; out.trafficDrivers = { n: D.size, dead }; } } catch { /* */ }
        out.blips = { persistent: game.blips?.length, frame: game.frameBlips?.length };
        try { const rg = (globalThis as any).__rapierGlue; if (rg) out.rapierGlue = { ...rg }; } catch { /* */ }
        try { const sl = (globalThis as any).__shadowList; if (sl) out.shadowList = { ...sl }; const fg = game.frameGovernor?.debug?.(); if (fg) out.frameGovernor = { level: fg.level, shadowOff: fg.shadowOff }; } catch { /* */ }
        try { const dd = (globalThis as any).__domDedupe; if (dd) { out.domDedupe = { ...dd, perFrame: +(dd.writes / Math.max(1, game.frame ?? 1)).toFixed(1) }; } } catch { /* */ }
        const mins = Math.max(0.1, (performance.now() - churn.t) / 60000);
        out.vehicleChurnPerMin = { spawns: Math.round(churn.spawns / mins), removes: Math.round(churn.removes / mins), spawnMsAvg: +(churn.spawnMs / Math.max(1, churn.spawns)).toFixed(2), spawnMsMax: +churn.maxSpawnMs.toFixed(1), removeMsAvg: +(churn.removeMs / Math.max(1, churn.removes)).toFixed(2), msPerSec: +((churn.spawnMs + churn.removeMs) / (mins * 60)).toFixed(2) };
        churn.spawns = 0; churn.removes = 0; churn.spawnMs = 0; churn.removeMs = 0; churn.maxSpawnMs = 0; churn.t = performance.now();
        try { const by: Record<string, number> = {}; for (const v of game.vehicles as any[]) { const k = `${v.__by ?? 'early'}/${v.driver ?? 'parked'}${v._far ? '/far' : ''}`; by[k] = (by[k] ?? 0) + 1; } out.vehiclesBy = Object.entries(by).sort((x, y) => y[1] - x[1]).slice(0, 14); } catch { /* */ }
        try { const c: Record<string, number> = {}; for (const v of game.vehicles as any[]) if (v.__by && v.__by !== 'Traffic') c[v.__by] = (c[v.__by] ?? 0) + 1; const top = Object.entries(c).sort((x, y) => y[1] - x[1])[0]; if (top) out.fleetLog = { by: top[0], n: top[1], log: fleetLog.get(top[0]) }; } catch { /* */ }
        out.diet = gfx.diet?.stats?.();
        const [{ staticBatch }, { chunkCull }, { sizeCull }, { interiorCull }] = await Promise.all([import('./StaticBatch'), import('./ChunkCull'), import('./Culling'), import('./InteriorCull')]);
        out.staticBatch = { ...staticBatch }; out.chunkCull = { ...chunkCull }; out.sizeCull = { ...sizeCull }; out.interiorCull = { ...interiorCull };
        out.featureCull = game.featureCull?.debug?.();
        out.lightBudget = game.lightBudget?.debug?.();
        out.charCull = game.charCull?.debug?.();
        out.peds = (game as any).pedestrians?.census?.();
        out.farSleep = game.farSleep?.debug?.();
        out.staticMerge = game.staticMerge?.debug?.();
        const h = gfx.hitchLog?.({ top: 3 }); if (h) out.hitches = { frames: h.frames, over25: h.over, worstMs: h.worstMs, worst: h.worst };
        out.hitchWhy = hitchWhy(); out.instIdle = { on: instIdle.on, tested: instIdle.tested, dropped: instIdle.dropped, spheres: instIdle.spheres, movers: instIdle.movers }; out.progHold = { ...progHold }; out.featGate = { ...featGate }; out.progKeep = progKeepReport();
        const pm = (performance as any).memory;
        if (pm) out.heapMB = { used: Math.round(pm.usedJSHeapSize / 1048576), total: Math.round(pm.totalJSHeapSize / 1048576), limit: Math.round(pm.jsHeapSizeLimit / 1048576) };
        try {
          const I = (globalThis as any).__inst, M = (globalThis as any).__mats;
          if (I) out.sharedInst = { ...I.stats, batches: I.batches?.size ?? 0, kinds: I.summary?.() };
          if (M) out.mats = { size: M.size, ...M.stats };
        } catch { /* */ }
        // main-pass bind sample over 3 frames: draws, program switches (= useProgram), material switches, distinct programs,
        // and the wall time of each frame's render() (draw submit). Wrapper only, restored right after.
        try { out.binds = await bindSample(gfx.renderer, gfx.scene, 3); } catch (e) { out.bindsErr = String(e); }
        // same-scene A/B of the draw levers (only when they are on): 3 frames with size cull v2 / instanced frustum /
        // mesh merge switched off, then back on. Off draws more (the originals), never less, for those 3 frames.
        try {
          const sc = gfx.sizeCull, mm = (globalThis as any).__meshMerge;
          const st = { v2: !!sc?.v2, inst: !!sc?.instFrustum, mm: !!mm?.enabled };
          if (st.v2 || st.inst || st.mm) {
            if (sc) { sc.v2 = false; sc.instFrustum = false; } if (mm) mm.enabled = false;
            await raf();
            try { out.bindsLeversOff = await bindSample(gfx.renderer, gfx.scene, 3); }
            finally { if (sc) { sc.v2 = st.v2; sc.instFrustum = st.inst; } if (mm) mm.enabled = st.mm; }
            out.levers = { ...st, culled: sc?.culled, culledInst: sc?.culledInst, adopted: sc?.adopted, givenBack: sc?.givenBack, merge: mm ? { ...mm.stats } : null };
          }
        } catch (e) { out.leversErr = String(e); }
        out.errors = (game.errors ?? []).length;
        const p = game.camera ?? gfx.camera; out.cam = [Math.round(p.position.x), Math.round(p.position.y), Math.round(p.position.z)];
      } catch (e) { out.miscErr = String(e); }
      // CPU split of the renderer (RenderSplit.ts): three short wrapped phases, only with its switch on
      if (n % 5 !== 1) try { const { renderSplit, rsplitOn } = await import('./RenderSplit'); if (rsplitOn) { out.rsplit = await renderSplit(game); } } catch (e) { out.rsplitErr = String(e); }
      // 3) every 5th report: renderer CPU split + GPU timer segments + draws per batch (invisible: wrappers only)
      if (n % 5 === 1) {
        try {
          // collider census: rapier 0.21's world.step costs ~60 ns per collider per step even for static / disabled ones
          const by: Record<string, number> = {}, cells = new Map<string, number>();
          game.world.colliders.forEach((c: any) => {
            const p = c.parent(), pt = p ? (p.isFixed() ? 'fixedBody' : p.isKinematic() ? 'kin' : 'dyn') : 'noBody';
            const k = `${c.shapeType()}/${pt}${c.isSensor() ? '/sensor' : ''}${c.isEnabled() ? '' : '/off'}`;
            by[k] = (by[k] ?? 0) + 1;
            const t = c.translation(), ck = `${Math.round(t.x / 250) * 250},${Math.round(t.z / 250) * 250}`;
            cells.set(ck, (cells.get(ck) ?? 0) + 1);
          });
          out.colliderCensus = { byShape: Object.entries(by).sort((x, y) => y[1] - x[1]).slice(0, 12), densestCells: [...cells.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8) };
        } catch { /* */ }
        try {
          const { profileTimings } = await import('./GpuProfile');
          const { drawStats } = await import('./DrawStats');
          out.timing = await profileTimings(gfx.renderer, gfx.composer, 30);
          const d = await drawStats(gfx.renderer, gfx.scene, 6);
          out.draws = { main: d.main, shadow: d.shadow, topMain: d.topMain.slice(0, 15), topShadow: d.topShadow.slice(0, 10) };
        } catch (e) { out.timingErr = String(e); }
      }
    } catch (e) { out.err = String(e); }
    n++;
    busy = false;
    try { const t = performance.now(); void fetch(SINK, { method: 'POST', mode: 'no-cors', body: JSON.stringify(out) }).catch(() => { /* sink down */ }); hitchEvent('own sample: send', t); } catch { /* */ }
  };
  setTimeout(() => { void run(); setInterval(() => { void run(); }, 60000); }, 45000);
  (window as any).__perfNow = run; // console / harness: run one report now
  startMemWatch(loadedAt, game);
}

/** Memory watch for the stream page (logs/memory.json via the sink; alarms also go to logs/memory-alarm.log).
 *  JS heap of this renderer every 30 s from 60 s after load, plus the heap at 60 s of the last loads of this tab
 *  (sessionStorage), so a step per reload (old documents kept alive) is visible at a glance. Never reloads anything. */
const MEM_ALARM_MB = 3500;
function startMemWatch(loadedAt: number, game: any) {
  if ((window as any).__qa) return; // headless QA rig pages (tools/qa) are not the stream: no memory reports from them
  const pm = () => (performance as any).memory as { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } | undefined;
  let hist: { loadedAt: number; mb: number }[] = [];
  try { hist = JSON.parse(sessionStorage.getItem('hb-mem-hist') || '[]'); } catch { /* */ }
  let first = true;
  const tick = () => {
    try {
      const m = pm(); if (!m) return;
      const used = Math.round(m.usedJSHeapSize / 1048576);
      if (first) {
        first = false;
        hist = [{ loadedAt, mb: used }, ...hist.filter((h) => h.loadedAt !== loadedAt)].slice(0, 8);
        try { sessionStorage.setItem('hb-mem-hist', JSON.stringify(hist)); } catch { /* */ }
      }
      const upS = Math.round((Date.now() - loadedAt) / 1000);
      const alarm = used > MEM_ALARM_MB;
      // busy = mid showreel spotlight (the stream keeper waits for busy=false before a memory-guard recreate)
      let busy = false;
      try { const d = game?.showreel?.debug?.(); busy = !!d && (d.shot === 'spot' || d.shot === 'bay' || d.running === 'showcase' || d.running === 'blimp' || d.running === 'test' || d.shot === 'test'); } catch { /* */ }
      const cv = game?.gfx?.renderer?.domElement as HTMLCanvasElement | undefined;
      const view = { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, canvas: cv ? [cv.width, cv.height] : null };
      const out = { kind: 'mem', busy, view, at: Date.now(), loadedAt, upS, usedMB: used, totalMB: Math.round(m.totalJSHeapSize / 1048576), limitMB: Math.round(m.jsHeapSizeLimit / 1048576), alarm, alarmMB: MEM_ALARM_MB, at60sByLoad: hist };
      if (alarm) console.warn(`[memory] JS heap ${used} MB > ${MEM_ALARM_MB} MB at ${upS} s after load`);
      void fetch(SINK, { method: 'POST', mode: 'no-cors', body: JSON.stringify(out) }).catch(() => { /* sink down */ });
    } catch { /* */ }
  };
  setTimeout(() => { tick(); setInterval(tick, 30000); }, 60000);
}
