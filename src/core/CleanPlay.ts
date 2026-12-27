import type { Game, System } from './Game';
import { TIER } from './Tier';
import { CENSUS } from './featureCensus';
import { BUILT } from './cleanListData';
import { cleanList, placeBias, type CleanList } from './cleanPlayRule';

/**
 * CLEAN STREETS IN PLAY MODE (phone and desktop; never the stream `?auto`, never the census). `?cleanplay=0` = off.
 * An activity whose props block a driving lane, and all but the best one or two of those within 25 m of each other, do not load by themselves.
 * They load when the player chooses them: phone app ACTIVITIES, or a waypoint set on the map (also one from a save).
 * Desktop: Game.addSystem keeps the factory here (cleanDefer). Phones: FeatureStreamer asks leftOut() / wanted().
 * Rigs (tools/qa) get every feature as before, because they test features by name; `?cleanplay=1` gives them the player's view.
 */
const Q = new URLSearchParams(location.search), SW = Q.get('cleanplay');
const ON = SW !== '0' && !Q.has('auto') && !Q.has('census') && (!(globalThis as any).__qa || SW === '1');
const out = new Set<string>(), picked = new Set<string>(), first = new Set<string>(), jobs = new Set<string>(), waiting = new Map<string, () => System>();
let list: CleanList | null = null;
const use = (l: CleanList | null) => { list = l; out.clear(); first.clear(); jobs.clear(); for (const n of l?.first ?? []) first.add(n); for (const n of l?.jobs ?? []) jobs.add(n); if (ON && l) for (const n of [...l.lane, ...l.piled]) out.add(n); };
use(BUILT);

/** dev server only (main.ts, before the game is made): no build, so the rule runs on /docs. PropKit users and links between files are not known here. */
export async function devList() {
  if (!ON || list) return;
  const get = (u: string) => fetch(u).then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const [log, lanes] = await Promise.all([get('/docs/BACKLOG.md'), get('/docs/in-lane.json')]);
  try { if (log) use(cleanList(CENSUS.features as any, log, lanes ? JSON.parse(lanes) : null)); } catch (e) { console.warn('[clean-play]', e); }
}

/** does not load by itself here */
export const leftOut = (name: string) => out.has(name) && !picked.has(name);
/** metres added to its distance when a phone hands out its places */
export const bias = (name: string, centre: number) => (picked.has(name) ? -1000 : placeBias(name, centre, first, jobs));
/** the player chose it */
export const wanted = (name: string) => picked.has(name);

/** Game.addSystem seam, desktop: true = built later, if the player chooses it */
export function cleanDefer(name: string, make: () => System): boolean {
  if (TIER !== 'full' || !out.has(name)) return false;
  waiting.set(name, make); return true;
}

const title = (n: string) => n.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');

export class CleanPlay implements System {
  private queue: string[] = [];
  private wp: unknown = null;
  private t = 0;
  constructor(private game: Game) {
    (game as any).cleanPlay = this;
    if (out.size) (game as any).phone?.registerApp?.({ key: 'activities', name: 'ACTIVITIES', glyph: '★', bg: 'linear-gradient(135deg,#2ee6c5,#1478ff)', rows: () => this.rows() });
  }

  /** left out here and buildable on this device, nearest first */
  private near(x: number, z: number, max = Infinity): [number, string][] {
    const fs = (this.game as any).featureStreamer, l: [number, string][] = [];
    for (const n of out) {
      if (picked.has(n)) continue;
      if (!waiting.has(n) && !(fs?.active && fs.registry?.()[n] && fs.allowed?.(n))) continue;
      const a = CENSUS.features[n]?.a; if (!a) continue;
      const d = Math.hypot(a[0] - x, a[1] - z); if (d <= max) l.push([d, n]);
    }
    return l.sort((p, q) => p[0] - q[0]);
  }

  private rows() {
    const p = this.game.player.position, l = this.near(p.x, p.z).slice(0, 12);
    if (!l.length) return [{ t: 'Nothing more around here', dim: true }];
    return l.map(([d, n]) => ({ t: title(n), s: `${Math.round(d)} m`, act: () => {
      const a = CENSUS.features[n].a!; this.want(n);
      (this.game as any).waypoint = this.wp = { x: a[0], z: a[1] };
      this.game.bus.emit('toast', { big: title(n), small: 'GPS waypoint set' });
    } }));
  }

  /** the player chose this activity: it loads now (desktop) or as soon as the player is near (phone) */
  want(name: string): boolean {
    if (!out.has(name) || picked.has(name)) return false;
    picked.add(name); if (waiting.has(name)) this.queue.push(name);
    return true;
  }

  update(dt: number) {
    if (!out.size) return;
    const n = this.queue.shift(); if (n) this.build(n);
    if ((this.t += dt) < 0.5) return; this.t = 0;
    const g = this.game as any, w = g.waypoint;
    if (w === this.wp) return; this.wp = w;
    if (!w || g.missions?.run || this.isGiver(w)) return;
    for (const [, k] of this.near(w.x, w.z, 25).slice(0, 2)) this.want(k); // a place chosen on the map
  }

  /** first steps and jobs lead to a mission giver by waypoint: not a choice of what stands beside it */
  private isGiver(w: { x: number; z: number }) {
    const l = (this.game as any).missions?.defs; if (!Array.isArray(l)) return false;
    return l.some((m: any) => m?.giver && Math.abs(m.giver.x - w.x) < 1 && Math.abs(m.giver.z - w.z) < 1);
  }

  private build(name: string) {
    const g = this.game as any, make = waiting.get(name); if (!make) return; waiting.delete(name);
    const was = g.sysWatch.now; g.sysWatch.now = name;
    try {
      const s = make(), i = g.systems.indexOf(g.named.get('LightBudget')); // LightBudget stays last
      if (i >= 0) g.systems.splice(i, 0, s); else g.systems.push(s);
      g.named.set(name, s); g.hud?.claim(name, s);
    } catch (e) { const m = `system ${name} failed to start (chosen): ${(e as Error)?.message ?? e}`; console.error(m); g.errors.push(m); }
    finally { g.sysWatch.now = was; }
  }

  isOut(name: string) { return leftOut(name); }

  debug() { return { active: out.size > 0, on: ON, lane: list?.lane.length ?? 0, piled: list?.piled.length ?? 0, leftOut: out.size, waiting: waiting.size, picked: [...picked] }; }
}
