/**
 * Stale-shell guard (deployed builds only; not the dev server, not the stream page). After a redeploy an old page can
 * ask for a hashed chunk that no longer exists (the server keeps the previous 2 releases' chunks, but not forever).
 * At boot, retry once before the failure card. During play, offer an explicit reload through UpdateCheck.
 * Loop guard: sessionStorage `hb.reload.stale` = timestamp; a second chunk failure within 2 min does not reload again
 * (the error then surfaces normally: main.ts shows the boot-failed card with its RELOAD button).
 * Triggers: window 'error' (capture) from a <script> / <link> under /assets/, unhandledrejection with a dynamic-import
 * failure ("Failed to fetch dynamically imported module" Chrome, "Importing a module script failed" Safari,
 * "error loading dynamically imported module" Firefox, "Unable to preload CSS"), and Vite's `vite:preloadError`.
 * Imported first by src/main.ts; keep it tiny and free of imports.
 */
const KEY = 'hb.reload.stale';
const GUARD_MS = 120_000;
const CHUNK_RE = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading chunk \S+ failed/i;

let reloading = false;
let onFail: (() => void) | null = null;

/** True once a stale-chunk reload is under way (main.ts then skips its boot-failed card). */
export function staleReloading(): boolean { return reloading; }

/** main.ts: run `cb` (the boot-failed card) if the pending stale reload is called off (server / network down). */
export function whenStaleFails(cb: () => void): void { if (reloading) onFail = cb; else cb(); }

function playing(): boolean {
  const game = (window as any).game;
  if (!game?.started) return false;
  game.updateCheck?.stale?.();
  return true;
}

/** Reload once for a stale chunk, after checking the page's origin answers (a phone that just lost signal must not
 *  reload into Safari's offline page). Returns true when a reload was started. */
export function staleReload(why: string): boolean {
  if (playing()) return false;
  if (reloading) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < GUARD_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch { return false; } // no sessionStorage = no loop guard = never auto-reload
  reloading = true;
  try { (window as any).__hbStaleWhy = why; console.warn('[stale] reloading once:', why); } catch { /* none */ }
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), 6000);
  fetch(location.origin + '/', { cache: 'no-store', signal: ctl?.signal }).then((r) => {
    if (!r.ok) throw new Error('status ' + r.status);
    if (playing()) throw Error('defer during play');
    location.reload();
  }).catch(() => {
    reloading = false;
    try { sessionStorage.removeItem(KEY); } catch { /* none */ }
    const cb = onFail; onFail = null; cb?.();
  }).finally(() => clearTimeout(t));
  return true;
}

/** True for an error that means "a hashed chunk is gone". */
export function isChunkError(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e ?? '');
  return CHUNK_RE.test(m);
}

const LIVE = !import.meta.env.DEV && !new URLSearchParams(location.search).has('auto');
if (LIVE) {
  window.addEventListener('error', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t || t === (window as unknown as HTMLElement)) return;
    const url = t instanceof HTMLScriptElement ? t.src : t instanceof HTMLLinkElement ? t.href : '';
    if (url && /\/assets\//.test(url) && url.startsWith(location.origin)) staleReload('asset ' + url.slice(location.origin.length));
  }, true);
  window.addEventListener('unhandledrejection', (e) => { if (isChunkError(e.reason) && staleReload('import')) e.preventDefault(); });
  window.addEventListener('vite:preloadError', (e) => {
    if (staleReload('preload ' + String((e as any).payload?.message ?? '').slice(0, 120))) e.preventDefault();
  });
}
