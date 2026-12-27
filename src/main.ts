import { isChunkError, staleReload, whenStaleFails } from './net/UpdateCheckGuard'; // first: stale-chunk reload guard (deployed builds)
import './ui/style.css';
import type { Game } from './core/Game';
import { TIER } from './core/TierMode';
import { dismantle } from './dev/Dismantle';
import { installPageGuards, bootFailedCard } from './ui/PageGuards';

/** Dev server or the stream page (?auto): live reload, perf beacon and the local-model error sink. Never in a deployed build. */
const LOOP = import.meta.env.DEV || new URLSearchParams(location.search).has('auto');

type Stage = (step: number, text: string) => void;
async function boot(session: Promise<unknown>, stage: Stage) {
  const loading = document.createElement('div');
  loading.id = 'loading';
  loading.textContent = 'HAVOC BAY';
  document.body.appendChild(loading);
  for (const f of ['quaternius-ubc/man.glb', 'quaternius-ual/ual_ue.glb']) void fetch('/assets/characters/' + f).then((r) => r.arrayBuffer()).catch(() => 0); // the player's body, into the browser cache while the code comes
  // Phones get their own Game chunk (only the MOBILE_KEEP systems; see vite.deploy.config.ts), desktops the full one.
  const mod = TIER === 'mobile' ? import('./core/GameMobile') : import('./core/Game');
  const bm: Record<string, number> = (window as any).__bm = { main: Math.round(performance.now()) };
  if (LOOP) try { bm.old = JSON.parse(sessionStorage.getItem('hb_dismantle') ?? 'null'); } catch { /* */ } // what the last page cleared on its way out
  // boot marks, sent with the health report
  // Start both large downloads immediately. Device detection in TierMode has no graphics dependencies.
  const physics = import('@dimforge/rapier3d-compat').then(async ({ default: physics }) => {
    await physics.init();
    bm.rapier = Math.round(performance.now());
    stage(2, 'Loading the waterfront…');
  });
  const [{ Game }] = await Promise.all([mod, physics, session]);
  if (import.meta.env.DEV && !new URLSearchParams(location.search).has('auto')) await (await import('./core/CleanPlay')).devList(); // a build has its list inside
  bm.code = Math.round(performance.now());
  stage(3, 'Building the city…');
  if (!LOOP) {
    // Give the browser a paint before synchronous world construction. A bounded pause
    // keeps the text cursor live if an input event just landed during the code download.
    const form = document.getElementById('hb-join');
    let last = performance.now();
    const stamp = () => { last = performance.now(); };
    form?.addEventListener('input', stamp);
    await new Promise<void>(resolve => setTimeout(resolve, 24));
    while (form?.contains(document.activeElement) && performance.now() - last < 260 && performance.now() - bm.code < 1500) {
      await new Promise<void>(resolve => setTimeout(resolve, 80));
    }
    form?.removeEventListener('input', stamp);
  }
  const game: Game = new Game(document.getElementById('game') as HTMLCanvasElement);
  bm.built = Math.round(performance.now());
  (window as any).game = game; // test harness / console access
  stage(4, 'Preparing your character…');
  await game.player.firstBodies(); // nobody starts as a stand-in
  bm.body = Math.round(performance.now());
  if (LOOP && window.top !== window) await firstFrameAhead(game, bm);
  game.run();
  if (LOOP) liveReload(game);
  else installPageGuards(game);
  stage(5, 'City ready');
  document.getElementById('hb-boot')?.remove();
  loading.remove();
  requestAnimationFrame(() => requestAnimationFrame(() => { bm.frame2 = Math.round(performance.now()); }));
}
/** Stream host page only: the first tick used to block this process for ~21 s (every system's first update plus every shader),
 *  which froze the LOCAL MODEL panel on the cover. Run one tick without drawing, then compile in the background. */
async function firstFrameAhead(game: Game, bm: Record<string, number>) {
  const gfx = game.gfx as any, own = Object.prototype.hasOwnProperty.call(gfx, 'render'), render = gfx.render;
  try {
    gfx.render = () => { /* not yet */ };
    try { (game as any).tick(1 / 60); } finally { if (own) gfx.render = render; else delete gfx.render; }
    bm.tick1 = Math.round(performance.now());
    await new Promise((r) => setTimeout(r, 0));
    const p = gfx.warmAhead(15000);
    bm.compileJs = Math.round(performance.now());
    await p;
    bm.compiled = Math.round(performance.now());
  } catch (e) { console.warn('[boot] warm-up', e); }
}

/** Dev only: reload when source edits have been quiet for a while, carrying player state across the reload. */
function liveReload(game: Game) {
  const KEY = 'hb_resume';
  try {
    const r = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (r && Date.now() - r.at < 60000) {
      game.gfx.timeOfDay = r.tod;
      game.camYaw = r.yaw;
      game.player.cash = r.cash;
      game.player.teleport({ x: r.x, y: 0.4, z: r.z } as any);
      game.start();
      if (r.auto) game.autopilot.forced = true;
    }
  } catch { /* ignore */ }
  const loadedAt = Date.now();
  let redTill = 0, redFrom = 0;
  try { const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming, m = (window as any).__bm; m.loaded = Math.round(performance.now()); m.origin = Math.round(performance.timeOrigin); m.html = Math.round(n.responseEnd); } catch { /* marks only */ }
  void import('./render/PerfBeacon').then(({ startPerfBeacon }) => startPerfBeacon(game, loadedAt)).catch(() => { /* optional */ });
  const save = () => {
    const p = game.player.position;
    sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), tod: game.gfx.timeOfDay, yaw: game.camYaw, cash: game.player.cash, x: p.x, z: p.z, auto: game.autopilot.forced }));
  };
  setInterval(async () => {
    try {
      const s = await (await fetch('/__stamp')).json();
      const quiet = s.now - s.last;
      // This page is live-streamed: reload as rarely as possible. A reload happens only when source changed AND
      // (the local model has finished a clean pass since this page loaded, or 20 minutes have gone by), never
      // sooner than 4 minutes after the last load, never during a showreel spotlight, and always through a fade.
      if (((window as any).__hold ?? 0) > Date.now()) return; // QA harness is mid-test
      const age = Date.now() - loadedAt;
      let busy = false;
      try { const d = (game as any).showreel?.debug?.(); busy = !!d && (d.shot === 'spot' || d.shot === 'bay' || d.running === 'showcase' || d.running === 'blimp' || d.running === 'test' || d.shot === 'test'); } catch { /* ignore */ }
      // health report for the local-model loop (it has no browser): runtime errors + fps go to the dev server
      try {
        const errs = [...((game as any).showreel?.framer?.report?.() ?? []), ...new Set<string>((game as any).errors ?? [])].slice(0, 8).map((e) => String(e).slice(0, 300)); // unshowable Show spots first: only the model can move them
        const fps = parseInt(document.getElementById('fps')?.textContent ?? '0', 10) || 0;
        void fetch('http://127.0.0.1:5174/', { method: 'POST', mode: 'no-cors', body: JSON.stringify({ at: Date.now(), loadedAt, errors: errs, fps, show: (game as any).showreel?.debug?.().show, lifted: (game as any).trafficSys?.level?.debug?.(), boot: (() => { try { return (window.top as any).__boot; } catch { return undefined; } })(), bootGame: (window as any).__bm, cuts: { caps: (game as any).showreel?.still?.caps, longestMs: Math.round((game as any).showreel?.still?.longest ?? 0) } }) }).catch(() => { /* sink not running */ });
        // a physics-engine panic poisons the whole world for good: only a fresh page recovers. Reload 5 s after reporting it.
        if (errs.some((e: string) => /unreachable|unsafe aliasing|memory access out of bounds/.test(e)) && Date.now() - loadedAt > 60000) { setTimeout(() => requestReload('physics panic'), 5000); return; }
      } catch { /* ignore */ }
      if (busy && age < 1500000) return;
      const changed = s.last > 0 && s.last > loadedAt - 500;
      if (Date.now() < redTill) return;
      if (changed && age >= 1500000) try { // the last pass left code that cannot load (tools/boot-check.mjs): look again in 2 minutes, for at most an hour
        const b = await (await fetch('/logs/boot-check.json', { cache: 'no-store' })).json();
        if (b.ok === false && b.at > loadedAt && Date.now() - (redFrom ||= Date.now()) < 3600000) { redTill = Date.now() + 120000; return; }
        if (b.ok) redFrom = 0;
      } catch { /* no check yet */ }
      if (!changed || age < 1500000) return; // at most one reload every 25 minutes: each reload is a fade to black plus a slow warm-up on stream
      let passDone = false;
      try { const f = await (await fetch('/__devfeed')).json(); const l = f?.loop?.last; passDone = !!l && l.tscClean && l.endedAt > loadedAt && quiet > 8000; } catch { /* ignore */ }
      if (passDone || (age > 2400000 && quiet > 30000)) {
        await (game as any).showreel?.atBreak?.(45000); // the show finishes its scene first
        const { firstBrokenFile } = await import('./dev/CodeLoads'); // a file is half written right now: stay on this page, look again in 30 s (for at most an hour)
        const broken = await firstBrokenFile();
        if (broken && Date.now() - (redFrom ||= Date.now()) < 3600000) { console.warn('[reload] waits, cannot load ' + broken); redTill = Date.now() + 30000; return; }
        redFrom = 0;
        save();
        const { coverForReload } = await import('./dev/Highlights');
        if (await coverForReload(game)) { void requestReload('new build'); return; } // the host page shows pictures until the new game renders
        const f = document.createElement('div'); f.className = 'show-on';
        f.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;transition:opacity .35s;z-index:9999;pointer-events:none';
        document.body.appendChild(f);
        requestAnimationFrame(() => { f.style.opacity = '1'; });
        setTimeout(() => requestReload('new build'), 420);
      }
    } catch { /* server restarting */ }
  }, 5000);
}

export function start(session: Promise<unknown>, stage: Stage): void {
  void boot(session, stage).catch((e) => {
  // A boot crash must never leave the stream dead: report it to the local-model loop and keep retrying.
  const msg = 'BOOT FAILED: ' + ((e as Error)?.message ?? e) + ' ' + String((e as Error)?.stack ?? '').split('\n').slice(1, 3).join(' ');
  console.error(msg);
  if (!LOOP) { // deployed build (phones): a card with a reload button, no reload loop (a stale chunk reloads once first)
    if (isChunkError(e)) staleReload('boot');
    whenStaleFails(() => bootFailedCard(msg));
    return;
  }
  void fetch('http://127.0.0.1:5174/', { method: 'POST', mode: 'no-cors', body: JSON.stringify({ at: Date.now(), loadedAt: 0, errors: [msg.slice(0, 400)], fps: 0 }) }).catch(() => { /* sink down */ });
  setTimeout(() => requestReload('boot failed'), 20000);
  });
}

/** Reload the whole stream host page, not just this frame: reloading only the frame leaves the old game's memory behind
 *  in the same browser process (measured: 3.4 GB fresh, 9.8 GB after a few frame reloads, which ran the PC out of RAM). */
/** Stream page (inside stream.html under OBS): ask the stream keeper (tools/stream-keeper.mjs, via the sink) to recreate
 *  this browser instead of reloading inside CEF, which keeps the old document's memory (~+2 GB per reload). No keeper
 *  heartbeat, no acknowledgement within 10 s, a refusal (rate limit) or no recreate within 2 min -> hardReload. */
const SINK = 'http://127.0.0.1:5174/';
let reloadAsked = false;
async function requestReload(reason: string) {
  if (reloadAsked) return;
  reloadAsked = true;
  const inHost = (() => { try { return window.top !== window; } catch { return false; } })();
  if (!inHost) { hardReload(); return; }
  try {
    const hb = await (await fetch(SINK + 'keeper', { cache: 'no-store' })).json();
    if (!hb?.at || Date.now() - hb.at > 15000) { hardReload(); return; }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    await fetch(SINK, { method: 'POST', mode: 'no-cors', body: JSON.stringify({ kind: 'reload-request', id, reason, at: Date.now() }) });
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const h = await (await fetch(SINK + 'keeper', { cache: 'no-store' })).json().catch(() => null);
      if (h?.ack?.id === id) {
        if (!h.ack.ok) { hardReload(); return; }
        setTimeout(() => hardReload(), 120000); // the keeper said yes but this page is still here 2 min later
        return;
      }
    }
  } catch { /* sink down */ }
  hardReload();
}

function hardReload() {
  teardownForReload();
  try {
    if (window.top && window.top !== window) {
      // run the reload in the HOST page's own realm: blank this frame first (its document goes away before the host
      // reloads), then reload the host. Nothing of this frame's realm is left scheduled in the host.
      const T = window.top as any;
      new T.Function("var f=document.getElementById('game');try{if(f)f.src='about:blank'}catch(e){}setTimeout(function(){location.reload()},150);")();
      return;
    }
  } catch { /* cross-origin parent */ }
  location.reload();
}

/** Stream page only: release what can keep an old document alive in the browser process before reloading
 *  (WebGL context, audio contexts, media elements). Measured: the stream renderer stepped ~+2 GB of JS heap per reload. */
function teardownForReload() {
  const g = (window as any).game;
  // stop the frame loop (Game.run re-arms through the global requestAnimationFrame every frame)
  try { (window as any).requestAnimationFrame = () => 0; if (g) g.tick = () => { /* reloading */ }; } catch { /* */ }
  try { const r = g?.gfx?.renderer; if (r) { r.setAnimationLoop?.(null); r.dispose(); r.forceContextLoss(); } } catch { /* */ }
  // dismantle the big graphs, so whatever might still pin this document (seen on the OBS renderer: ~+2 GB per reload
  // until Windows memory pressure) pins an almost empty realm: scene graph, physics world (WASM), system list, game
  try { const sc = g?.gfx?.scene; if (sc) { sc.traverse((o: any) => { try { o.geometry?.dispose?.(); } catch { /* */ } }); sc.clear(); } } catch { /* */ }
  try { g?.world?.free?.(); } catch { /* */ }
  try { if (g?.systems) g.systems.length = 0; } catch { /* */ }
  for (const el of trackedMedia) { try { el.pause(); el.removeAttribute('src'); el.load(); } catch { /* */ } }
  try { for (const el of document.querySelectorAll('audio,video')) { const m = el as HTMLMediaElement; m.pause(); m.removeAttribute('src'); m.load(); } } catch { /* */ }
  for (const c of trackedCtx) { try { void c.close(); } catch { /* */ } }
  trackedMedia.length = 0; trackedCtx.length = 0;
  // stop every timer, then empty everything the window can reach (src/dev/Dismantle.ts)
  try {
    for (let i = Number(window.setTimeout(() => { /* highest id */ }, 0)); i > 0; i--) window.clearTimeout(i);
    const own = Object.getOwnPropertyNames(window).map((k) => { try { const d = Object.getOwnPropertyDescriptor(window, k); return d && 'value' in d && d.configurable ? d.value : null; } catch { return null; } });
    const res = dismantle([g, ...own]);
    try { sessionStorage.setItem('hb_dismantle', JSON.stringify(res)); } catch { /* */ }
  } catch { /* */ }
  try { delete (window as any).game; } catch { /* */ }
}
/** LOOP pages only: remember audio contexts and media elements so teardownForReload can close them. */
const trackedCtx: AudioContext[] = [];
const trackedMedia: HTMLMediaElement[] = [];
if (LOOP) {
  (window as any).__hardReload = hardReload; // QA: tools/qa/examples/reload-leak-host.mjs 'hard'
  try {
    const AC = window.AudioContext;
    if (AC) {
      const Wrapped = class extends AC { constructor(...a: ConstructorParameters<typeof AudioContext>) { super(...a); trackedCtx.push(this); } };
      (window as any).AudioContext = Wrapped;
      if ((window as any).webkitAudioContext) (window as any).webkitAudioContext = Wrapped;
    }
    const AU = window.Audio;
    if (AU) {
      const WA = function (this: unknown, src?: string) { const el = new AU(src); trackedMedia.push(el); return el; } as unknown as typeof Audio;
      WA.prototype = AU.prototype;
      (window as any).Audio = WA;
    }
  } catch { /* keep the originals */ }
}
