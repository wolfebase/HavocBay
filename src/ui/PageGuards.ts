// Deployed-build page guards (not the dev server, not the stream): what a phone needs when things go wrong.
//  - WebGL context lost (iOS Safari drops the context when the tab is backgrounded under memory pressure, Android when
//    the GPU process restarts): show a card with a RELOAD button instead of a frozen black page.
//  - Boot failure: a readable card with a RELOAD button (the dev build retries on its own; a phone must not loop).
import type { Game } from '../core/Game';

function card(title: string, body: string, btn = 'RELOAD'): HTMLDivElement {
  const old = document.getElementById('hb-guard'); if (old) old.remove();
  const d = document.createElement('div');
  d.id = 'hb-guard';
  d.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(5,8,14,.92);color:#fff;font:16px/1.4 system-ui,sans-serif;text-align:center;padding:24px;touch-action:manipulation';
  const t = document.createElement('div');
  t.style.cssText = 'max-width:420px';
  const h = document.createElement('div'); h.textContent = title; h.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:.06em;margin-bottom:10px';
  const p = document.createElement('div'); p.textContent = body; p.style.cssText = 'opacity:.85;margin-bottom:18px;word-break:break-word';
  const b = document.createElement('button'); b.textContent = btn;
  b.style.cssText = 'font:700 16px system-ui,sans-serif;padding:14px 32px;min-height:48px;border-radius:12px;border:0;background:#ff3b5c;color:#fff';
  b.addEventListener('click', () => location.reload());
  t.append(h, p, b); d.append(t);
  document.body.appendChild(d);
  return d;
}

export function bootFailedCard(msg: string) {
  try { document.getElementById('loading')?.remove(); } catch { /* none */ }
  card('HAVOC BAY could not start', /webgl|context/i.test(msg) ? 'This browser could not start 3D graphics. Close other tabs and try again.' : msg.slice(0, 240));
}

export function installPageGuards(game: Game) {
  const canvas = game.gfx.renderer.domElement;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault(); // allow a restore, but the scene's GPU state is gone: a reload is the reliable way back
    card('Graphics were reset', 'Your phone paused the 3D view to save memory. Tap reload to jump back in.');
  }, false);
}
