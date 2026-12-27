/** Respect / ranks / mission completion / phone garage — persisted in localStorage. */
export const RANKS: [number, string][] = [
  [0, 'Nobody'], [200, 'Curb Rat'], [600, 'Hustler'], [1300, 'Wheelman'], [2500, 'Fixer'],
  [4200, 'Shot Caller'], [6500, 'Kingpin'], [10000, 'Bay Legend'],
];

const KEY = 'hb_progress_v1';

export class Progress {
  done = new Set<string>();
  respect = 0;
  garage: string[] = ['sedan'];
  best: Record<string, number> = {};
  /** best medal per mission / trial: 1 bronze, 2 silver, 3 gold */
  medals: Record<string, number> = {};
  passes = 0;
  fails = 0;
  /** failures so far of a job that helps beginners (Mercy.ts) */
  tries: Record<string, number> = {};
  activities = 0;
  /** contacts whose intro messages were sent */
  met: string[] = [];

  constructor() { this.load(); }

  load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!d) return;
      this.done = new Set(d.done ?? []);
      this.respect = d.respect ?? 0;
      this.garage = d.garage?.length ? d.garage : ['sedan'];
      this.best = d.best ?? {};
      this.medals = d.medals ?? {};
      this.passes = d.passes ?? 0;
      this.fails = d.fails ?? 0;
      this.tries = d.tries ?? {};
      this.activities = d.activities ?? 0;
      this.met = d.met ?? [];
    } catch { /* corrupt save: start fresh */ }
  }

  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ done: [...this.done], respect: this.respect, garage: this.garage, best: this.best, medals: this.medals, passes: this.passes, fails: this.fails, tries: this.tries, activities: this.activities, met: this.met }));
    } catch { /* storage full / blocked */ }
  }

  rank(r = this.respect) {
    let i = 0;
    while (i + 1 < RANKS.length && r >= RANKS[i + 1][0]) i++;
    const cur = RANKS[i][0], next = RANKS[i + 1]?.[0] ?? cur;
    return { idx: i, name: RANKS[i][1], next: RANKS[i + 1]?.[1] ?? null, frac: next > cur ? (r - cur) / (next - cur) : 1 };
  }

  /** Add respect; returns the new rank name if it went up. */
  addRespect(n: number): string | null {
    const before = this.rank().idx;
    this.respect += n;
    const after = this.rank();
    this.save();
    return after.idx > before ? after.name : null;
  }

  unlockCar(kind: string) { if (!this.garage.includes(kind)) { this.garage.push(kind); this.save(); return true; } return false; }

  reset() { localStorage.removeItem(KEY); this.done.clear(); this.respect = 0; this.garage = ['sedan']; this.best = {}; this.medals = {}; this.passes = this.fails = this.activities = 0; this.met = []; }

  /** record a medal (keeps the best); returns true if it improved */
  medal(id: string, m: number) { if (m > (this.medals[id] ?? 0)) { this.medals[id] = m; this.save(); return true; } return false; }
}
