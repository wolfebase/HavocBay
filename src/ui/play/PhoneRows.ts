// The lists of the in-game phone as a player sees them: every row the same height, a face, a name, one short line, and a round button that says what
// it does by its picture (call, way, start, read). No key names: OK, Enter and the pad do the same as the round button. Rows and buttons take fingers.
// The stream page keeps the old rows (Phone.ts).
import { IS_TOUCH } from '../../core/Tier';

export type RowGo = 'call' | 'way' | 'play' | 'read' | 'open';
export interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void; who?: string; go?: RowGo }

/** rows that fit without a cut-off one */
export const ROWS = IS_TOUCH ? 5 : 7;
const svg = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON: Record<RowGo, string> = {
  call: svg('M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z'),
  way: svg('M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z'),
  play: svg('M8 5v14l11-7z'), read: svg('M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-5 4V5a1 1 0 0 1 0-1z'), open: svg('M9.3 5.3 8 6.6l5.4 5.4L8 17.4l1.3 1.3L16 12z'),
};
const NAME: Record<RowGo, string> = { call: 'Call', way: 'Show the way', play: 'Start', read: 'Read', open: 'Open' };
const H = IS_TOUCH ? 64 : 48, B = IS_TOUCH ? 60 : 36; // the phone is drawn at 0.74 on a small screen: 60 is 44 there

const CSS = `
body.hb-play #phone .list{gap:6px;max-height:none}
body.hb-play #phone .it{box-sizing:border-box;display:flex;align-items:center;gap:9px;height:${H}px;padding:0 ${IS_TOUCH ? 2 : 6}px 0 8px;font-size:14px;cursor:pointer}
body.hb-play #phone .it .hb-face{float:none;margin:0}
body.hb-play #phone .it .w{flex:1;min-width:0}
body.hb-play #phone .it .t,body.hb-play #phone .it .s{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
body.hb-play #phone .it .s{opacity:.8;font-size:13px}
body.hb-play #phone .it .go{flex:none;width:${B}px;height:${B}px;display:grid;place-items:center;border-radius:50%;background:rgba(255,255,255,.12)}
body.hb-play #phone .it .go.call{background:#1fa855} body.hb-play #phone .it.sel .go{box-shadow:inset 0 0 0 2px #fff}
body.hb-play #phone .it svg{width:20px;height:20px;fill:#fff}
body.hb-play #phone .it.sep{background:none;border-left-color:transparent;opacity:.75;align-items:flex-end;padding-bottom:6px;cursor:default}
body.hb-play #phone .msg{font-size:17px;line-height:1.35;max-height:330px;overflow:hidden} body.hb-play #phone .msg .hb-face{margin-bottom:6px}
body.hb-play #phone.open .screen{pointer-events:auto;touch-action:none}
`;

/** a feature's own line may still name a key: "... — ENTER: go now" */
const plain = (s: string) => s.replace(/\s*[—–-]\s*(?:PRESS )?ENTER\b.*$/i, '').replace(/^[☎📞📱☏]\uFE0F?\s*/u, '');

export function rowHtml(r: PhoneRow, i: number, sel: boolean, face: string): string {
  const sep = !r.act && /^—.*—$/.test(r.t), go = r.act ? r.go ?? 'open' : null;
  return `<div class="it${sel ? ' sel' : ''}${r.dim ? ' dim' : ''}${sep ? ' sep' : ''}" data-i="${i}" style="--c:${r.c ?? '#888'}">${face}<div class="w"><div class="t">${sep ? r.t.replace(/^—\s*|\s*—$/g, '') : plain(r.t)}</div>`
    + `${r.s ? `<div class="s">${plain(r.s)}</div>` : ''}</div>${go ? `<div class="go ${go}" data-go="1" role="button" aria-label="${NAME[go]}">${ICON[go]}</div>` : ''}</div>`;
}

/** fingers on the phone's screen: the round button does it, the rest of a row chooses it, a drag scrolls, an app opens. A mouse works too (no pointer lock) */
export function phoneTouch(screen: HTMLElement, on: { pick(i: number): void; go(i: number): void; app(i: number): void; scroll(rows: number): void }) {
  const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
  let y0 = 0, x0 = 0, moved = false, id = -1;
  screen.addEventListener('pointerdown', (e) => { if (id >= 0) return; id = e.pointerId; y0 = e.clientY; x0 = e.clientX; moved = false; screen.setPointerCapture?.(id); });
  screen.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const step = H * 0.7, n = Math.trunc((y0 - e.clientY) / step);
    if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) moved = true;
    if (n) { y0 -= n * step; on.scroll(n); }
  });
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return; id = -1;
    if (moved || e.type === 'pointercancel') return;
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null; // the list is written anew every second: not the element of the pointerdown
    if (!el || !screen.contains(el)) return;
    const app = el.closest<HTMLElement>('.app'), row = el.closest<HTMLElement>('.it');
    if (app) on.app(Number(app.dataset.i)); else if (row) { const i = Number(row.dataset.i); if (el.closest('[data-go]')) on.go(i); else on.pick(i); }
  };
  screen.addEventListener('pointerup', up); screen.addEventListener('pointercancel', up);
}

/** a whole text message */
export function messageHtml(name: string, color: string, text: string, face: string): string { return `<h3 style="color:${color}">${name}</h3><div class="msg">${face}<div>${text}</div></div>`; }
