/**
 * Nobody stays stuck at a job of the first act: every failure makes the next try a little easier, without a word, and from the third failure on the
 * contact calls and offers to hand the job to somebody else. A skipped job counts as done and pays a third, without respect or a medal.
 * For jobs with `mercy: true` (content/*.ts), players only. The failures are kept per job in Progress.tries and end with a pass or a skip.
 */
import { IS_PLAY } from '../ui/play/mode';
import { offerCompat } from '../systems/InteractCompat';
import type { Missions } from './Missions';
import type { MissionDef } from './types';

export const SKIP_AFTER = 3;
/** the offer stays up this long after a failure; at the job's start point it is always there */
const OFFER_S = 45;

/** failures so far as a level of help: 0, 1 or 2 */
export const help = (fails: number) => Math.max(0, Math.min(2, fails));
/** how far a follower may fall behind: 80, 100, 120 m */
export const leash = (h: number) => 80 + 20 * h;
/** a driver at 11 m/s slows down for a corner from 24 m on; with help 1 s (11 m) earlier per level */
export const brakesEarly = (h: number, toCorner: number) => h > 0 && toCorner < 24 + 11 * h;
/** metres to the next crossing of the street grid (pitch P) in the direction of travel */
export function toCrossing(x: number, z: number, vx: number, vz: number, P: number): number {
  const onZ = Math.abs(vz) > Math.abs(vx), a = (onZ ? z : x) / P, up = (onZ ? vz : vx) > 0;
  return Math.abs((up ? Math.floor(a) + 1 : Math.ceil(a) - 1) - a) * P;
}
export const skipPay = (cash: number) => Math.round(cash / 30) * 10;

/** seconds since something last got 8 m further: rocking to and fro in front of an obstacle counts as standing */
export function standing() {
  let x = 1e9, z = 1e9, s = 0;
  return (px: number, pz: number, dt: number) => { if (Math.hypot(px - x, pz - z) > 8) { x = px; z = pz; s = 0; } else s += dt; return s; };
}
/** a followed driver who stands this long has arrived (in the traffic he can get stuck for minutes); from 4 s on it is not the player's fault to be close */
export const ARRIVED_S = 15;

/** opening hours [from, to) of a job, also over midnight */
export const openAt = (hours: [number, number] | undefined, h: number) => !hours || (hours[0] < hours[1] ? h >= hours[0] && h < hours[1] : h >= hours[0] || h < hours[1]);

/** the four planned heists and their preparations: open from the first minute, but nothing to send a beginner to */
export const isHeist = (id: string) => /^(toll|cash|vault|laundromat)-/.test(id);
export const STORY_FIRST = 6;
/** fewer than six story jobs done (challenges and heists do not count): the guide names no heist, and at a shared spot heists come after the story */
export function storyFirst(defs: readonly { id: string; kind?: string }[], done: ReadonlySet<string>): boolean {
  if (done.size < STORY_FIRST) return true;
  let n = 0;
  for (const d of defs) if (d.kind !== 'trial' && !isHeist(d.id) && done.has(d.id) && ++n >= STORY_FIRST) return false;
  return true;
}

/**
 * Several jobs start at one spot (Mama Corva has more than ten). First the one the player was sent to, then the one picked for a replay, then the
 * story in its order, challenges, and the heists last; what is closed at hour h comes after everything open (`waiting` names it). Sorts `at` in place.
 */
export function orderOffers<T extends { id: string; kind?: string; hours?: [number, number] }>(at: T[], goal: string, replay: string, h = 12): T[] {
  const rank = (d: T) => (openAt(d.hours, h) ? 0 : 10) + (d.id === goal && goal ? 0 : d.id === replay && replay ? 1 : d.kind === 'trial' ? 3 : isHeist(d.id) ? 4 : 2);
  return at.sort((a, b) => rank(a) - rank(b));
}

const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:00`;
/** a heist or a challenge is offered while a story job at the same spot is closed: "LOW WATER, after 20:00", so the story is not lost silently; '' = none */
export function waiting(at: readonly { id: string; title?: string; kind?: string; hours?: [number, number] }[], h: number): string {
  const story = (d: { id: string; kind?: string }) => d.kind !== 'trial' && !isHeist(d.id);
  if (!at.length || story(at[0])) return '';
  const d = at.find((q) => story(q) && !openAt(q.hours, h));
  return d ? `${(d.title ?? d.id).toUpperCase()}, after ${hhmm(d.hours![0])}` : '';
}

export class Mercy {
  private last: MissionDef | null = null;
  private showT = 0;
  private callT = 0;
  private looked = false;
  constructor(private ms: Missions) {}

  fails(id: string) { return IS_PLAY ? this.ms.progress.tries[id] ?? 0 : 0; }

  failed(d: MissionDef) {
    if (!IS_PLAY || !d.mercy || this.ms.isDone(d.id)) return;
    const t = this.ms.progress.tries, n = (t[d.id] = (t[d.id] ?? 0) + 1);
    this.last = d; this.showT = OFFER_S;
    if (n === SKIP_AFTER) this.callT = 4; // after the red card is gone
  }

  /** passed or skipped */
  done(id: string) {
    delete this.ms.progress.tries[id];
    if (this.last?.id === id) { this.last = null; this.callT = 0; }
  }

  /** every frame while no job is running */
  idle(dt: number, g: any) {
    const d = (this.last ??= this.stuck());
    if (!d || g.dead || this.fails(d.id) < SKIP_AFTER) return;
    this.showT -= dt;
    if (this.callT > 0 && (this.callT -= dt) <= 0) this.ms.bark(d.contact, "Not your kind of job? Skip this one. I'll send somebody else and you still get a third.");
    const p = g.player.position;
    const there = Math.hypot(p.x - d.giver.x, p.z - d.giver.z) < 8, at = there ? d.giver : p; // (a prompt that follows the player gives way to all others)
    if (this.callT > 0 || (this.showT <= 0 && !there)) return;
    offerCompat(g, { id: 'mission-skip', x: at.x, y: p.y, z: at.z, r: 8, priority: 7, hold: 0.9, vehicleOk: true, label: `Skip "${d.title}", get $${skipPay(d.reward.cash).toLocaleString('en-US')}`, act: () => this.ms.skip(d) });
  }

  /** after a reload: the job they were stuck at */
  private stuck(): MissionDef | null {
    if (this.looked || !IS_PLAY) return null;
    this.looked = true;
    return this.ms.defs.find((d) => d.mercy && !this.ms.isDone(d.id) && this.fails(d.id) >= SKIP_AFTER) ?? null;
  }
}
