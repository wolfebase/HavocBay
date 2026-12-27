// UI mode: which screen layer a page gets. Decided ONCE at module load. Only side effect: the stream's web fonts (below).
//  - 'stream': the live-stream page (URL has `?auto`). The old HUD, LOCAL MODEL panel, showcase, captions: unchanged.
//  - 'play':   everyone else (phones, the deployed site, desktop players). The fresh player HUD in src/ui/play/.
// `?debug` additionally shows the dev fps line in play mode. `?ui=stream|play` overrides (QA only).
const Q = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(); } })();

export type UiMode = 'stream' | 'play';
export const UI_MODE: UiMode = Q.get('ui') === 'stream' || Q.get('ui') === 'play' ? (Q.get('ui') as UiMode) : Q.has('auto') ? 'stream' : 'play';
export const IS_PLAY = UI_MODE === 'play';
export const IS_STREAM = UI_MODE === 'stream';
export const DEBUG_UI = Q.has('debug');

// The stream look uses Rajdhani + Bebas Neue (formerly an @import at the top of src/ui/style.css). Players (phones) make no
// external font request: they use the system stack from ./tokens.ts.
if (IS_STREAM && typeof document !== 'undefined') {
  try {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&family=Bebas+Neue&display=swap';
    document.head.appendChild(l);
  } catch { /* no fonts: fallbacks in style.css */ }
} else if (IS_PLAY && typeof document !== 'undefined') {
  // ~100 older panels say font-family:'Bebas Neue' / 'Rajdhani' with no generic fallback; without the web fonts a phone
  // drew them in Times (e.g. the "128 M" waypoint label). Alias both names to local system faces in play mode.
  try {
    const s = document.createElement('style');
    s.id = 'hb-font-alias';
    const reg = "local('Helvetica Neue'),local('HelveticaNeue'),local('Segoe UI'),local('SegoeUI'),local('Roboto'),local('Arial')";
    const bold = "local('HelveticaNeue-Bold'),local('Helvetica Neue Bold'),local('Segoe UI Bold'),local('SegoeUI-Bold'),local('Roboto Bold'),local('Arial Bold'),local('Arial-BoldMT')";
    s.textContent = `@font-face{font-family:'Rajdhani';font-weight:100 599;src:${reg}}@font-face{font-family:'Rajdhani';font-weight:600 900;src:${bold}}`
      + "@font-face{font-family:'Bebas Neue';src:local('HelveticaNeue-CondensedBold'),local('Helvetica Neue Condensed Bold'),local('Arial Narrow Bold'),local('ArialNarrow-Bold'),local('Impact'),local('Arial Black'),local('Arial-Black')}";
    document.head.appendChild(s);
  } catch { /* fonts are cosmetic */ }
}
