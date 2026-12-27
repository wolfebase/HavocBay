// HAVOC BAY play-UI design tokens: the ONE shared visual language for everything a player sees
// (player HUD, touch controls, chat, join card, nameplates, bubbles). Import what you need:
//   import { HB, PLAY_TOKENS_CSS } from '../ui/play/tokens';
//   CSS:    color: var(--hb-text); background: var(--hb-panel); font: 600 var(--hb-fs-s)/1.25 var(--hb-font);
//   Canvas: ctx.font = `700 34px ${HB.font}`; ctx.fillStyle = HB.text;
// The variables are defined on :root ONLY in play mode (PlayHud injects them), so the stream page never changes.
// Always give a fallback when you read them from a file that also runs on the stream: var(--hb-accent, #ffc53d).
// No web fonts: the system stack (SF Pro on iPhone, Segoe UI on Windows, Roboto on Android).

export const HB = {
  font: `-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`,
  fontDisplay: `-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI Variable Display', 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`,
  fontMono: `ui-monospace, 'SF Mono', 'Cascadia Mono', Consolas, monospace`,
  ink: '#0a0e13',          // panel base
  panel: 'rgba(10,14,19,.66)',
  panelStrong: 'rgba(10,14,19,.86)',
  line: 'rgba(255,255,255,.12)',
  text: '#f4f6f8',
  textDim: 'rgba(244,246,248,.64)',
  accent: '#ffc53d',       // amber: interactive things, objective, focus
  accentInk: '#1d1400',    // text on accent
  good: '#3ee08f',         // health, online, money in
  info: '#5aa9ff',         // armor, links, party
  danger: '#ff4d5e',       // wanted, low health, offline, errors
  warn: '#ffae3d',         // reconnecting
  friend: '#4fd6ff',
  radiusS: 8, radiusM: 12, radiusL: 18,
} as const;

/** CSS custom properties. Sizes scale with the short side of the screen: 667x375 phone .. 4K desktop. */
export const PLAY_TOKENS_CSS = `:root{
--hb-font:${HB.font};--hb-font-display:${HB.fontDisplay};--hb-font-mono:${HB.fontMono};
--hb-ink:${HB.ink};--hb-panel:${HB.panel};--hb-panel-strong:${HB.panelStrong};--hb-line:${HB.line};
--hb-text:${HB.text};--hb-text-dim:${HB.textDim};--hb-accent:${HB.accent};--hb-accent-ink:${HB.accentInk};
--hb-good:${HB.good};--hb-info:${HB.info};--hb-danger:${HB.danger};--hb-warn:${HB.warn};--hb-friend:${HB.friend};
--hb-r-s:${HB.radiusS}px;--hb-r-m:${HB.radiusM}px;--hb-r-l:${HB.radiusL}px;--hb-r-pill:999px;
--hb-fs-xs:clamp(10px,calc(9.5px + .23vmin),15px);
--hb-fs-s:clamp(12px,calc(11.5px + .23vmin),17px);
--hb-fs-m:clamp(14px,calc(13px + .46vmin),22px);
--hb-fs-l:clamp(20px,calc(16.7px + 1.23vmin),40px);
--hb-fs-xl:clamp(28px,calc(20.7px + 2.15vmin),64px);
--hb-gap:clamp(6px,1.4vmin,14px);
--hb-edge:clamp(8px,1.9vmin,24px);
--hb-tap:44px;
--hb-shadow-text:0 1px 2px rgba(0,0,0,.55),0 0 8px rgba(0,0,0,.25);
--hb-safe-t:env(safe-area-inset-top,0px);--hb-safe-r:env(safe-area-inset-right,0px);
--hb-safe-b:env(safe-area-inset-bottom,0px);--hb-safe-l:env(safe-area-inset-left,0px);
}`;
