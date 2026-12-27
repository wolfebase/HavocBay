import { isScenery, laneBlocked, rebuiltIn, type InLane } from './StreamScenery';

/**
 * Which activities do NOT load by themselves for a player (phone and desktop). Pure: the deploy build runs it (tools/cleanList.ts) and
 * puts the result in the bundle; on the dev server CleanPlay.ts runs it on /docs. The stream has its own rule (StreamShowreelPolicy.ts).
 */
/** They get a phone's places before others (placeBias): first = finished rebuilds, jobs = the best paid jobs on a new player's way (made by tools/cleanList.ts) */
export interface CleanList { lane: string[]; piled: string[]; first: string[]; jobs: string[] }
type Feat = { c: string; a?: number[] | null };
/** two activities closer than this stand on top of each other; a second one stays only if it is a finished rebuild */
const PILE_R = 25, PLACE_R = 250;

/** kit = features built from PropKit; keep = missions and what other files use */
export function cleanList(features: Record<string, Feat>, log: string, lanes: InLane | null, kit: Set<string> = new Set(), keep: Set<string> = new Set()): CleanList {
  const rebuilt = rebuiltIn(log);
  // measured in a lane = out until a lane item for it is finished; a new look alone does not clear the lane
  const blocked = lanes ? laneBlocked(lanes, log) : new Set<string>();
  // every prop was measured outside the circle the place has now: it was moved since (the measurement keeps the old spot)
  const movedAway = (n: string, a: number[]) => { const s = (lanes!.features[n] as { seg?: { what: { box: number[] }[] }[] }).seg ?? []; const w = s.flatMap((q) => q.what); return w.length > 0 && w.every(({ box: b }) => Math.hypot((b[0] + b[1]) / 2 - a[0], (b[4] + b[5]) / 2 - a[1]) > a[2]); };
  const out: CleanList = { lane: [], piled: [], first: Object.keys(features).filter((n) => features[n].c === 'anchored' && rebuilt.has(n)), jobs: [] }, at: [number, number][] = [], rest: [string, number[], number][] = [];
  for (const [n, e] of Object.entries(features)) {
    if (e.c !== 'anchored' || !e.a || e.a[2] > PLACE_R || isScenery(n)) continue;
    if (keep.has(n)) { at.push([e.a[0], e.a[1]]); continue; }
    if (blocked.has(n) && !movedAway(n, e.a)) { out.lane.push(n); continue; }
    rest.push([n, e.a, rebuilt.has(n) ? 2 : kit.has(n) ? 1 : 0]);
  }
  rest.sort((p, q) => q[2] - p[2] || (p[0] < q[0] ? -1 : 1));
  for (const [n, a, r] of rest) {
    const c = at.filter((p) => (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2 < PILE_R * PILE_R).length;
    if (c < (r === 2 ? 2 : 1)) at.push([a[0], a[1]]); else out.piled.push(n);
  }
  return out;
}

/** places a player looks for: they win against an ordinary activity a block nearer */
const PLACES = new Set(['ContactRivalries', 'ContactBounties', 'Carnival', 'BasketballCourts', 'TennisClub', 'Volleyball', 'FootballPitch', 'SkatePark', 'NightMarket', 'Zoo', 'Velodrome', 'Lido']);
/** metres added to a feature's distance when a phone hands out its places (FeatureStreamer): strong ones first, then the look of the streets; rooms
 *  nobody sees into, planners (a board with a menu) and invisible helpers last. Mission givers and the first jobs are not streamed at all, they are always there. */
export function placeBias(name: string, centre: number, first: { has(n: string): boolean }, jobs: { has(n: string): boolean }): number {
  if (/(?:Diet\d*|Consolidated)$/.test(name)) return 300;
  if (centre < 25) return -80; // the player stands in it
  if (PLACES.has(name)) return -50;
  if (jobs.has(name)) return first.has(name) ? -70 : -50;
  if (name.startsWith('Room')) return 60;
  if (/(?:Planner|Interview|InterviewPro)$/.test(name)) return 40;
  return first.has(name) || isScenery(name) ? -30 : 0;
}
