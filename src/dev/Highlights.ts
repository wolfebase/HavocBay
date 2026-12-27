import type { Game } from '../core/Game';
import type { StillCut } from './StillCut';

/**
 * Pictures for the stream host page (public/stream.html) to show while a new build loads: a still of each feature the showreel
 * films (IndexedDB: the newest 6 city views and the newest 3 features; flat colour slabs, glare and black pictures are refused) and the last picture before the reload (localStorage, so it is there at first paint).
 */
export const LAST_KEY = 'havoc.laststill';
const DB = 'havoc-stream', STORE = 'shots', KEEP_VIEWS = 6, KEEP_FEATURES = 3, W = 1600;

function open(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'name' }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}

async function put(name: string, text: string, blob: Blob) {
  const db = await open();
  try {
    await new Promise<void>((ok, no) => {
      const t = db.transaction(STORE, 'readwrite'), s = t.objectStore(STORE);
      s.put({ name, text, blob, at: Date.now() });
      const all = s.getAll();
      all.onsuccess = () => {
        const list = (all.result as { name: string; at: number }[]).sort((a, b) => b.at - a.at), view = (o: { name: string }) => o.name.startsWith('view-');
        for (const o of [...list.filter(view).slice(KEEP_VIEWS), ...list.filter((o) => !view(o)).slice(KEEP_FEATURES)]) s.delete(o.name);
      };
      t.oncomplete = () => ok(); t.onerror = () => no(t.error);
    });
  } finally { db.close(); }
}

/** Why a picture must not become a loading slide ('' = fine): big flat slabs of bright colour, glare, or nearly black. Looks at 160 x 90 pixels. */
function junk(src: HTMLCanvasElement): string {
  const w = 160, h = 90, c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); if (!x) return '';
  x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data; let slab = 0, white = 0, sum = 0;
  const far = (i: number, j: number) => Math.max(Math.abs(d[i] - d[j]), Math.abs(d[i + 1] - d[j + 1]), Math.abs(d[i + 2] - d[j + 2]));
  for (let v = 1; v < h; v++) for (let u = 1; u < w; u++) {
    const i = (v * w + u) * 4, r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = (mx - mn) / Math.max(mx, 1);
    sum += 0.3 * r + 0.59 * g + 0.11 * b;
    if (mn > 238) white++;
    const sky = b >= g && g >= r && sat < 0.85, grass = g > r && g > b && sat < 0.75;
    if (sat > 0.6 && mx > 150 && !sky && !grass && far(i, i - 4) < 9 && far(i, i - w * 4) < 9) slab++;
  }
  const n = (w - 1) * (h - 1);
  return slab / n > 0.03 ? 'slab' : white / n > 0.1 ? 'glare' : sum / n < 20 ? 'dark' : '';
}

/** the feature on air right now, for the next reload */
export function saveHighlight(still: StillCut, name: string, text: string) {
  still.snap(W, (c) => {
    const why = junk(c); if (why) { console.info('[highlights] not a slide:', name, why); return; }
    c.toBlob((b) => { if (b) put(name, text, b).catch((e) => console.warn('[highlights]', e)); }, 'image/jpeg', 0.82);
  });
}

/** Before a reload: hand the current picture to the host page, which dissolves to it and keeps it up. false = no host page (caller fades by itself). */
export async function coverForReload(game: Game): Promise<boolean> {
  const host = (() => { try { return window.top !== window ? (window.top as any).__coverUp as ((url: string) => void) | undefined : undefined; } catch { return undefined; } })();
  const still = (game as any).showreel?.still as StillCut | undefined;
  if (!host || !still) return false;
  const url = await new Promise<string>((ok) => { still.snap(W, (c) => ok(c.toDataURL('image/jpeg', 0.8))); setTimeout(() => ok(''), 1500); });
  if (!url) return false;
  try { localStorage.setItem(LAST_KEY, url); } catch { /* storage full: the highlights remain */ }
  host(url);
  await new Promise((r) => setTimeout(r, 900));
  return true;
}
