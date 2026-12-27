/** What the player's big map shows and where the names go. Pure numbers (test: node tools/map-layout.test.mjs).
 *  In order of importance; whatever would lie on something more important is left out, so nothing ever overlaps. */
export type Filter = 'All' | 'Jobs' | 'Shops' | 'Games';
export const FILTERS: Filter[] = ['All', 'Jobs', 'Shops', 'Games'];
export type Kind = 'you' | 'goal' | 'next' | 'police' | 'district' | 'job' | 'shop' | 'game' | 'place' | 'star' | 'spot';
export const RANK: Record<Kind, number> = { you: 0, spot: 1, goal: 1, next: 2, police: 3, district: 4, job: 5, star: 5, shop: 6, game: 7, place: 8 };
/** from which zoom on: the symbol, its name (1 = the whole city fits the screen) */
const FROM: Record<Kind, [number, number]> = { you: [0, 99], spot: [0, 0], goal: [0, 0], next: [0, 0], police: [0, 99], district: [0, 0.55], job: [0, 1], star: [0, 1.4], shop: [0.7, 1.4], game: [0.7, 1.4], place: [0.9, 1.4] };

export interface Item { name: string; kind: Kind; x: number; z: number; color: string; big?: boolean }
export interface Placed { it: Item; sx: number; sy: number; /** centre of the name; NaN = no name */ lx: number; ly: number }
export interface Rect { x: number; y: number; w: number; h: number }
export const DOT = 9, TEXT_H = 17;

export function wanted(it: Item, f: Filter): boolean {
  const k = it.kind; if (RANK[k] <= RANK.district) return true;
  return f === 'All' || (f === 'Jobs' && k === 'job') || (f === 'Shops' && k === 'shop') || (f === 'Games' && k === 'game');
}
const hits = (a: Rect, l: Rect[]) => { for (const b of l) if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) return true; return false; };

export function layout(items: Item[], o: { cx: number; cy: number; scale: number; zoom: number; W: number; H: number; filter: Filter; /** buttons and bars */ taken: Rect[]; width: (t: string) => number; pick?: Item | null }): Placed[] {
  const rank = (i: Item) => (i === o.pick ? 0.5 : RANK[i.kind]), list = items.filter((i) => i === o.pick || wanted(i, o.filter)).sort((a, b) => rank(a) - rank(b));
  const used = o.taken.slice(), out: Placed[] = []; let names = Math.max(6, Math.round((o.W * o.H) / 26000)); // a calm page: about 15 names on a phone
  // with a filter on, that kind is what the player looks for: shown and named earlier
  const near = o.filter === 'All' ? 0 : 0.8;
  // symbols that are always there come first: no name may lie on one of them
  for (const it of list) if (it.kind !== 'district' && rank(it) <= RANK.police) used.push({ x: o.cx + it.x * o.scale - DOT, y: o.cy + it.z * o.scale - DOT, w: DOT * 2, h: DOT * 2 });
  for (const it of list) {
    const sx = o.cx + it.x * o.scale, sy = o.cy + it.z * o.scale, r = rank(it), dot = it.kind !== 'district', must = r <= RANK.police;
    if (sx < -10 || sy < -10 || sx > o.W + 10 || sy > o.H + 10) continue;
    const from = FROM[it.kind], zoom = o.zoom + (r > RANK.district ? near : 0) + (it.big ? 0.6 : 0);
    if (it !== o.pick && zoom < from[0]) continue;
    const s: Rect = { x: sx - DOT, y: sy - DOT, w: DOT * 2, h: DOT * 2 };
    if (dot && !must) { if (hits(s, used)) continue; used.push(s); }
    const p: Placed = { it, sx, sy, lx: NaN, ly: NaN }; let named = false;
    if (it === o.pick || (zoom >= from[1] && (names > 0 || r <= RANK.next))) {
      const w = o.width(it.name) + 8, h = TEXT_H + 2;
      for (let k = 0; k < (dot ? 4 : 3) && !named; k++) {
        const lx = !dot || k < 2 ? sx : k === 2 ? sx + DOT + 3 + w / 2 : sx - DOT - 3 - w / 2, ly = !dot ? sy + [0, -22, 22][k] : k === 0 ? sy + DOT + 2 + h / 2 : k === 1 ? sy - DOT - 2 - h / 2 : sy;
        const b: Rect = { x: lx - w / 2, y: ly - h / 2, w, h };
        if (b.x < 2 || b.y < 2 || b.x + w > o.W - 2 || b.y + h > o.H - 2 || hits(b, used)) continue;
        used.push(b); p.lx = lx; p.ly = ly; named = true; names--;
      }
    }
    if (dot || named) out.push(p);
  }
  return out;
}
/** the symbol under a finger: the nearest one within 24 px */
export function under(l: Placed[], x: number, y: number): Item | null {
  let best: Item | null = null, bd = 24;
  for (const p of l) if (p.it.kind !== 'police' && p.it.kind !== 'you') {
    let d = p.it.kind === 'district' ? 99 : Math.hypot(p.sx - x, p.sy - y);
    if (!Number.isNaN(p.lx) && Math.abs(p.ly - y) < 16 && Math.abs(p.lx - x) < p.it.name.length * 4 + 8) d = Math.min(d, 12);
    if (d < bd) { bd = d; best = p.it; }
  }
  return best;
}
export const far = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
/** "HAVOC GUNS" -> "Havoc Guns"; names that are written properly stay */
export const plain = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s·-])\S/g, (c) => c.toUpperCase()) : s);
