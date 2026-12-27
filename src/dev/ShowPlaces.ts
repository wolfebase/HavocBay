import type { Game } from '../core/Game';
import { City } from '../world/City';
import type { Spot } from './Showreel';

/**
 * What of the local model's work is worth a place on the stream. The districts being rebuilt come first (docs/TRANSFORM.md),
 * then the rest of the city and the water; activities on empty land outside the grid do not get a scene (a new one still gets its
 * short on-air test). Rebuild items ship without a show spot, so their places are read from the backlog: every finished rebuild
 * from S2662 on, with the position it names. Each counts as new even if the old version was on air before.
 */
const FIRST = 2662, AGAIN = 20 * 60_000, KEY = 'havoc.shown.v1';
const ORDER = ['neon', 'downtown', 'midtown', 'docks', 'suburbs', 'beach'];
const places: Spot[] = [];
let readAt = 0;
let shown: Record<string, number> = {};
try { shown = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* start over */ }

/** open country: outside the street grid, the shore, the docks, the airfield and the speedway */
export function outside(s: { x: number; z: number; look?: number[] }): boolean {
  const x = s.look?.[0] ?? s.x, z = s.look?.[2] ?? s.z;
  return x < -660 || x > 800 || z < -600 || z > 800;
}
/** 0 = no scene; higher = sooner */
export function worth(game: Game, s: Spot): number {
  if (outside(s)) return 0;
  const x = s.look?.[0] ?? s.x, z = s.look?.[2] ?? s.z;
  if (Math.abs(x) > 506 || Math.abs(z) > 506) return 2; // shore, docks edge, airfield
  const k = ORDER.indexOf(game.city.districtAt(x, z).key);
  return k === 0 ? 5 : k === 1 || k === 2 ? 4 : 3;
}

/** "BuskerBattle, now the hat fills while you watch" -> "Busker Battle: now the hat fills while you watch" */
const plain = (t: string) => { const m = /^([A-Z][A-Za-z0-9]+), (.*)$/.exec(t); return m ? `${m[1].replace(/([a-z])([A-Z0-9])/g, '$1 $2')}: ${m[2]}` : t; };

/** read the finished rebuilds again (at most every 10 min) */
export function refreshPlaces() {
  if (Date.now() - readAt < 600_000) return;
  readAt = Date.now();
  void fetch('/docs/BACKLOG.md', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).then((all) => {
    const from = all.indexOf(`S${FIRST}`); if (from < 0) return;
    places.length = 0;
    for (const l of all.slice(all.lastIndexOf('\n', from) + 1).split('\n')) {
      const m = /^- \[x\].*?\bS(\d+)\b([^*]*)\*\*(.+?)\*\*/.exec(l); if (!m || +m[1] < FIRST || !/\[look\]|\[wild\]/.test(m[2])) continue;
      const f = /src\/\w+\/(\w+)\.ts/.exec(l), at = /(?:anchor|front|CX)\s*(-?\d+),\s*(?:CZ\s*)?(-?\d+)/.exec(l) ?? /x:\s*(-?\d+),\s*z:\s*(-?\d+)/.exec(l);
      if (!f || !at) continue;
      const x = +at[1], z = +at[2];
      // stand in the street next to it, a few steps along
      const rx = City.snapRoad(x), rz = City.snapRoad(z), ns = Math.abs(x - rx) <= Math.abs(z - rz);
      places.push({ x: ns ? rx : x + 14, y: 1, z: ns ? z + 14 : rz, look: [x, 1.5, z], text: plain(m[3].replace(' - ', ': ')), sys: f[1], local: true, replays: 0, at: +m[1] });
    }
  }).catch(() => { /* next time */ });
}

const key = (s: Spot) => `${s.sys ?? s.text}|${s.at ?? 0}`;
export function markShown(s: Spot) {
  shown[key(s)] = Date.now(); if (s.sys) shown['sys:' + s.sys.toLowerCase()] = Date.now();
  const e = Object.entries(shown); if (e.length > 80) shown = Object.fromEntries(e.sort((a, b) => b[1] - a[1]).slice(0, 60));
  try { localStorage.setItem(KEY, JSON.stringify(shown)); } catch { /* full */ }
}
/** up to `n` places for the next showcase, best first; `ok` builds the feature if it is not loaded, so it is asked as little as possible */
export function bestPlaces(game: Game, feed: { show: Spot }[], n: number, ok: (s: Spot) => boolean, skip?: (s: Spot) => boolean): Spot[] {
  refreshPlaces();
  const now = Date.now(), last = (s: Spot) => shown[key(s)] ?? 0, fresh = (s: Spot) => (now - last(s) > AGAIN && now - (shown['sys:' + (s.sys ?? '').toLowerCase()] ?? 0) > AGAIN / 2 ? 1 : 0); // the old and the rebuilt version not right after each other
  const all = [...places, ...feed.map((f) => f.show)].map((s) => ({ s, w: worth(game, s) })).filter((q) => q.w > 0 && !skip?.(q.s))
    .sort((a, b) => fresh(b.s) - fresh(a.s) || (fresh(a.s) ? b.w - a.w : 0) || last(a.s) - last(b.s) || (b.s.at ?? 0) - (a.s.at ?? 0));
  const out: Spot[] = [], used = new Set<string>();
  for (const { s } of all.slice(0, n * 4)) {
    const id = (s.sys ?? s.text).toLowerCase(); if (used.has(id)) continue;
    used.add(id); if (!ok(s)) continue;
    // the neon streets look like nothing at noon
    const l = s.look ?? [s.x, 0, s.z], neon = Math.abs(l[0]) < 506 && Math.abs(l[2]) < 506 && game.city.districtAt(l[0], l[2]).key === 'neon';
    out.push({ ...s, replays: 0, replay: true, tod: neon ? 20.4 : s.tod === 12 ? 16.5 : s.tod });
    if (out.length >= n) break;
  }
  return out;
}
export const placesDebug = () => places.map((p) => `${p.sys} ${p.look![0]},${p.look![2]}`);

/**
 * Spots that gave no good picture: not tried again, over page loads, until the feature ships again (newer `at`), moves (its anchor or the
 * spot itself), or 12 h have passed. All ships of one feature count as one, however its name is written.
 */
const NO = 'havoc.refused.v1', HOLD = 12 * 3600_000;
let no: Record<string, [sig: string, at: number, when: number]> = {};
try { no = JSON.parse(localStorage.getItem(NO) ?? '{}') ?? {}; } catch { /* start over */ }
const sig = (game: Game, s: Spot) => {
  const g = game as any, n = s.sys ?? '', o = g[n] ?? g.named?.get?.(n) ?? g[n[0]?.toLowerCase() + n.slice(1)], a = o?.constructor?.anchor;
  return a ? `a${Math.round(a.x)},${Math.round(a.z)}` : `s${Math.round(s.look?.[0] ?? s.x)},${Math.round(s.look?.[2] ?? s.z)}`;
};
/** two numberings: ship times from the feed, item numbers from the backlog; an item number says nothing about being newer than a ship time */
export function heldBack(game: Game, s: Spot): boolean {
  const e = s.sys ? no[s.sys.toLowerCase()] : null; if (!e || Date.now() - e[2] > HOLD) return false;
  return !((s.at ?? 0) > 1e9 && (s.at ?? 0) > e[2]) && e[0] === sig(game, s);
}
export function holdBack(game: Game, s: Spot) {
  if (!s.sys) return;
  no[s.sys.toLowerCase()] = [sig(game, s), s.at ?? 0, Date.now()];
  const e = Object.entries(no); if (e.length > 150) no = Object.fromEntries(e.sort((a, b) => b[1][2] - a[1][2]).slice(0, 120));
  try { localStorage.setItem(NO, JSON.stringify(no)); } catch { /* full */ }
}
export const heldNames = () => Object.keys(no);
