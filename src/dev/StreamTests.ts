import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Spot } from './Showreel';
import { outside } from './ShowPlaces';
import { fixSpot, reanchor } from './SpotFix';
import { TestRuns } from './EndRun';
import { FeatureProbe, blame, COST_MS, SPIKES, SPIKE_MS, DRAWS_MAX } from './FeatureProbe';

/**
 * ON-AIR TESTS. Testing is part of the stream: the Showreel runs a TEST segment on a feature's show spot, this system ticks a
 * live checklist card and ends in a big PASS / FAIL. Rule 2 (12-21): a test judges the FEATURE, never the whole city:
 *   system registered · debug() responds · no runtime errors (lines naming the feature, thrown by its update, or by nobody
 *   else) · panel placement (LayoutGuard lines) · own cost (its update ms and draw calls, FeatureProbe) · visible on camera.
 *   The city's frame rate is on the card as information only.
 * WHEN: this page only holds the code it loaded with and reloads about every 25 min, so a feature shipped after the load is not
 * in it. It waits in localStorage and is tested after the next reload (testing it at once used to test some other system).
 *   TEST SWEEP   : when nothing shipped for 6 min, 3-4 known local-model systems, 8 s each (rotating)
 *   MISSION TEST : about every 15 min the mission bot plays one mission on air (game.missions.autoplay), capped at 150 s
 *   STORY        : once an hour one story mission from STORY (limit per mission, at most 6 min) with the normal mission HUD; the
 *                  card only comes up for the result. The bot gives up after 25 s without progress
 * Results: POST to the runtime sink (127.0.0.1:5174, kind:'test'), bus 'streamTest', and game.streamTests.debug().
 * API: game.streamTests.run(nameOrSys), game.streamTests.debug(), game.streamTests.tally().
 */
export interface Check { name: string; ok: boolean | null; detail: string }
export interface TestResult { kind: 'test'; rule: 2; at: number; pass: boolean; name: string; sys: string; mode: string; checks: Check[]; fps: number; errors: string[]; hint?: string; retest?: number; tally?: Tally; notJudged?: string; system?: string }
export interface Tally { p: number; f: number }
interface Job { name: string; sys: string; text: string; spot: Spot; mode: 'feature' | 'sweep' | 'mission'; dur: number; missionId?: string; story?: boolean; at?: number; retest?: number; again?: number }
interface Pending { name: string; sys: string; text: string; spot: Spot; at: number; retest: number; again?: number }

/** item-text keyword -> candidate game.<property> names */
const KW: [RegExp, string[]][] = [
  [/holo|district gate/i, ['holoGates', 'holo']], [/ufo|saucer|abduct/i, ['ufo']], [/whale|dolphin|sea ?life|breach/i, ['seaLife', 'dolphins']],
  [/parade|float/i, ['parade']], [/meteor/i, ['meteors']], [/balloon/i, ['balloons']], [/\bbirds?\b|gull|pigeon|flock/i, ['birds']],
  [/blimp|airship/i, ['blimp']], [/firework|finale/i, ['fireworks']], [/drone/i, ['droneShow', 'drones']], [/aurora|shooting star|rainbow|sky ?event/i, ['skyEvents']],
  [/lighthouse|searchlight|beam/i, ['beams', 'lighthouse']], [/billboard|led screen/i, ['liveBillboards', 'billboards']], [/lightning|thunder/i, ['lightning']],
  [/skywrit/i, ['skywriter']],
];
const ALL_SYS = ['holoGates', 'ufo', 'seaLife', 'parade', 'meteors', 'balloons', 'birds', 'blimp', 'fireworks', 'droneShow', 'skyEvents', 'beams', 'liveBillboards', 'lightning', 'skywriter'];
const TRIGGER = /^(start|begin|launch|trigger|summon|test|spawn)(?!.*(?:Music|Sound|Audio|Timer|Cop|Fail|Loop))([A-Z]\w*)?$/;
const PEND_KEY = 'havocbay-tests-pending-v2', TALLY_KEY = 'havocbay-tests-recent-v2';
const PEND_MAX = 24, PEND_AGE = 4 * 3600_000, RETESTS = 2, KEEP = 30;
const WARMUP = 45, SPACING = 25, BLOCK = 2; // s after the load before the first feature test, s between test blocks, tests per block
// (about 15 features ship per page load: slower than this and the list never drains)
const SWEEP_AFTER = 6 * 60_000, MISSION_EVERY = 15 * 60_000, STORY_EVERY = 60 * 60_000, STORY_KEY = 'hb-story', SCALE = 1.25;
/** story missions the bot finished at least twice (add new ones at the end, the place in the list is stored): [id, limit in s on air (max 360)] */
const STORY: [string, number][] = [['test-drive', 180], ['toll-counting', 240], ['cash-scout', 330], ['cash-inside', 150], ['vault-nightshift', 180], ['laundromat-count', 200], ['laundromat-hotwater', 240], ['laundromat-porter', 210], ['cash-jack', 150], ['vault-deaddrop', 150], ['toll-inside', 210], ['hill-climb', 230], ['downhill', 260]];

export class StreamTests implements System {
  finished = false;
  private queue: Job[] = [];
  private active: Job | null = null;
  private last: TestResult[] = [];
  private t = 0;
  private checks: Check[] = [];
  private frames = 0; private ftime = 0;
  private errBase = 0; private winErr: string[] = [];
  private probe: FeatureProbe | null = null; private lookT = 0; private seen = { state: 'none', draws: 0, n: 0, far: '', at: null as THREE.Vector3 | null };
  private pending: Pending[] = []; private recent: number[] = []; private idleT = -WARMUP + SPACING;
  private obj: any = null;
  private forced = '';
  private runs!: TestRuns; // ends the runs that tests start
  private done = false;
  private lastShipAt = Date.now(); private lastSweepAt = Date.now(); private lastMissionAt = Date.now();
  private sweepIdx = 0; private missionIdx = (() => { try { return +(localStorage.getItem('hb-mission-idx') ?? 0) || 0; } catch { return 0; } })(); // kept over reloads: one mission per page load, else always the first
  private pollT = 2;
  private card: HTMLDivElement;
  private missionRes: any = null; private missionTitle = '';
  private onErr = (e: any) => { if (this.active) { const x = e?.error ?? e?.reason; this.winErr.push(`${String(e?.message ?? x?.message ?? x ?? e).slice(0, 160)} ${String(x?.stack ?? '').split('\n').slice(1, 6).join(' ').slice(0, 500)}`); } };
  private _fr = new THREE.Frustum(); private _pm = new THREE.Matrix4(); private _bx = new THREE.Box3();

  constructor(private game: Game) {
    (game as any).streamTests = this;
    this.runs = new TestRuns(game);
    this.card = document.createElement('div');
    this.card.className = 'show-on'; this.card.id = 'hb-test-card'; // hb-*: LayoutGuard must not treat the card as a feature panel sitting on the caption
    this.card.style.cssText = 'position:fixed;left:50%;bottom:9%;min-width:520px;max-width:min(900px,86vw);z-index:55;pointer-events:none;opacity:0;transform:translate(-50%,28px);transition:opacity .45s ease,transform .45s cubic-bezier(.2,.8,.2,1);font-family:Rajdhani,"Segoe UI",Arial,sans-serif;padding:14px 30px 16px;background:linear-gradient(180deg,rgba(6,10,24,.6),rgba(6,10,24,.9));border-radius:6px;text-shadow:0 2px 8px #000;color:#fff;';
    document.body.appendChild(this.card);
    window.addEventListener('error', this.onErr); window.addEventListener('unhandledrejection', this.onErr);
    game.systems.push(this);
    try {
      if (localStorage.getItem(PEND_KEY) === null) this.seed(); // first page under this rule (or a new browser profile)
      const now = Date.now(), p = JSON.parse(localStorage.getItem(PEND_KEY) ?? '[]'), r = JSON.parse(localStorage.getItem(TALLY_KEY) ?? '[]');
      if (Array.isArray(p)) this.pending = p.filter((x) => x?.spot && x.sys !== 'showreel' && now - x.at < PEND_AGE);
      if (Array.isArray(r)) this.recent = r.slice(-KEEP).map((x) => (x ? 1 : 0));
      // 12-22: these were failed from misread Show spots (SpotFix.ts) and are out of retests: judge them once more, at the feature
      if (!localStorage.getItem('havocbay-respot-1')) {
        localStorage.setItem('havocbay-respot-1', '1');
        for (const [name, sys, x, z, tod] of [['Magnet Plates', 'magnetPlates', 421, 164, 15], ['Soap Dome Rampage', 'soapDomeRampage', 333, 164, 17], ['Card Sharp Shuffle', 'cardSharpShuffle', 253, 93, 21]] as [string, string, number, number, number][])
          this.pend({ name, sys, text: name, spot: { x, y: 2, z: z + 12, tod, look: [x, 2, z], sys, text: name, local: true, at: now }, at: performance.timeOrigin - 1, retest: 1 });
      }
    } catch { /* storage unavailable: pending tests live only in this page */ }
  }

  // ------------------------------------------------------------------ public API
  noteShip(s?: Spot) { this.lastShipAt = Date.now(); if (s) this.pend({ name: this.shortName(s.text), sys: s.sys ?? s.follow ?? '', text: s.text, spot: s, at: s.at ?? Date.now(), retest: 0 }); }
  /** Showreel: a local-model spotlight just played (its test was queued by noteShip and waits for the build that has it) */
  afterSpotlight(s: Spot) { if (!this.pending.some((p) => p.text === s.text) && !this.queue.some((j) => j.text === s.text) && !(s.at && s.at < performance.timeOrigin)) this.noteShip(s); }
  /** passed / failed of the last 30 results under the current rule */
  tally(): Tally { const p = this.recent.filter((x) => x).length; return { p, f: this.recent.length - p }; }
  private pend(p: Pending) {
    // a newer ship of the same system replaces the older one
    this.pending = this.pending.filter((x) => x.text !== p.text && !(p.sys && x.sys === p.sys));
    this.pending.push(p);
    if (this.pending.length > PEND_MAX) this.pending.shift();
    this.savePending();
  }
  /** nothing stored yet: the features the loop shipped in the last 40 min, from the feed */
  private seed() {
    fetch('/__devfeed', { cache: 'no-store' }).then((r) => r.json()).then((d) => {
      const from = Date.now() - 40 * 60_000;
      for (const it of [...(d?.items ?? [])].reverse()) {
        const w = it.show; if (it.kind !== 'ship' || it.by !== 'local' || !w?.sys || !(it.at > from)) continue;
        this.pend({ name: this.shortName(String(it.text)), sys: w.sys, text: String(it.text), spot: { ...fixSpot({ x: w.x, y: w.y ?? 0.3, z: w.z, tod: w.tod, look: w.look, lookX: w.lookX, lookY: w.lookY, lookZ: w.lookZ } as any), follow: w.follow, sys: w.sys, text: String(it.text), local: true, at: it.at }, at: it.at, retest: 0 });
      }
      this.savePending();
    }).catch(() => { /* no dev feed: nothing to test */ });
  }
  private untestable = 0;
  private savePending() { try { localStorage.setItem(PEND_KEY, JSON.stringify(this.pending)); } catch { /* ignore */ } }
  /** oldest pending feature this page's build contains (shipped before the page loaded) -> queue */
  private takePending(): boolean {
    const i = this.pending.findIndex((p) => p.at < performance.timeOrigin);
    if (i < 0) return false;
    const [p] = this.pending.splice(i, 1);
    p.spot = fixSpot(p.spot);
    this.savePending();
    const secs = outside(p.spot) ? 9 : 16; // open country: short
    const go = (sys: string) => { this.queue.push({ name: p.name, sys, text: p.text, spot: { ...p.spot, dur: secs, replays: 0, test: true, replay: undefined, title: undefined }, mode: 'feature', dur: secs, at: p.at, retest: p.retest, again: p.again }); };
    if (p.sys) go(this.propFor(p.sys));
    else { // tools/tagsys.mjs may have named the system in the feed after the showreel read the line
      const find = (d: any) => d?.items?.find((x: any) => x.text === p.text)?.show?.sys ?? '';
      fetch('/__devfeed', { cache: 'no-store' }).then((r) => r.json()).then((d) => { const k = find(d); if (k) go(this.propFor(k)); else this.untestable++; }).catch(() => { this.untestable++; }); // an edit of old code names no system: no test, and no fake failure
    }
    return true;
  }
  /** manual: run(nameOrSys) e.g. run('ufo') or run('fireworks') */
  run(q: string) {
    const sys = this.byName(q) ?? this.guess(q);
    const sp = (this.game as any).showreel?.findSpot?.(q) ?? this.spotFor(sys) ?? null;
    if (!sp) return false;
    this.queue.unshift({ name: q, sys, text: q, spot: { ...sp, dur: 16, test: true, replays: 0 }, mode: 'feature', dur: 16 });
    return true;
  }
  debug() { return { noStop: this.runs.noStop, running: this.active ? this.active.mode + ':' + this.active.name : null, t: +this.t.toFixed(1), last: this.last.slice(0, 5).map((r) => ({ name: r.name, pass: r.pass, mode: r.mode })), queue: this.queue.map((j) => j.name), waitingForReload: this.pending.map((p) => p.sys || p.name), untestable: this.untestable, tally: this.tally() }; }

  // ------------------------------------------------------------------ system lookup
  private byName(n: string): string | null { const g = this.game as any; for (const k of [n, n + 's', n.replace(/s$/, '')]) if (g[k] && typeof g[k] === 'object') return k; return null; }
  /** the game property for a shipped name: exact, else the same letters in another case. Never a guess. */
  private propFor(sys: string): string {
    const g = this.game as any;
    if (!sys || g[sys]) return sys;
    const l = sys.toLowerCase(), k = Object.keys(g).find((x) => x.toLowerCase() === l && g[x] && typeof g[x] === 'object');
    return k ?? sys;
  }
  /** keyword table: only for run('text') and the old feed spots of the sweep systems */
  private guess(text: string): string { for (const [re, names] of KW) if (re.test(text)) for (const n of names) if ((this.game as any)[n]) return n; return ''; }
  private shortName(t: string) { const x = t.split(/ [—–-] |: |\. /)[0].trim(); return x.length > 44 ? x.slice(0, 42) + '…' : x || 'feature'; }
  private rootOf(o: any): THREE.Object3D | null { const r = o?.group ?? o?.mesh ?? o?.root ?? o?.object ?? o?.points; return r && (r as THREE.Object3D).isObject3D ? r : null; }
  private posOf(o: any): THREE.Vector3 | null { const p = this.rootOf(o)?.position ?? o?.position; return p && Number.isFinite(p.x) ? p : null; }
  /** a standing spot ~70 m south of the system's root (ground height), looking at it; or a known feed spot that resolves to the same system */
  private spotFor(sys: string): Spot | null {
    const g = this.game as any, sr = g.showreel;
    for (const k of (sr?.knownSpots?.() ?? []) as Spot[]) if (sys && (k.sys ? k.sys === sys : this.guess(k.text) === sys)) return { ...k };
    const p = sys ? this.posOf(g[sys]) : null;
    if (!p) return null;
    const x = p.x, z = p.z + 70;
    return { x, y: g.city.heightAt(x, z) + 0.3, z, look: [p.x, p.y, p.z], text: sys, follow: sys };
  }

  // ------------------------------------------------------------------ test lifecycle (called by Showreel)
  onStart(s: Spot) {
    const job = this.queue.find((j) => j.spot.test && j.spot.text === s.text && j.spot.x === s.x && j.spot.z === s.z) ?? this.queue[0];
    if (!job) { this.finished = true; return; }
    this.queue.splice(this.queue.indexOf(job), 1);
    this.active = job; this.finished = false; this.done = false; this.t = 0; this.frames = 0; this.ftime = 0; this.forced = '';
    this.regAt = 0; this.winErr = []; this.errBase = (this.game as any).errors?.length ?? 0; this.missionRes = null;
    this.obj = null; this.probe = null; this.lookT = 0; this.seen = { state: 'none', draws: 0, n: 0, far: '', at: null }; this.late = false;
    if (job.mode === 'mission') {
      this.checks = [{ name: 'mission bot', ok: null, detail: 'starting' }];
      try {
        const m = (this.game as any).missions;
        this.missionTitle = m.list().find((d: any) => d.id === job.missionId)?.title ?? job.missionId;
        m.autoplay(job.missionId, { assist: true, timeScale: SCALE, ...(job.story ? { stuckS: 25 * SCALE } : {}) }).then((r: any) => { if (this.active === job) this.missionRes = r; }).catch((e: any) => { if (this.active === job) this.missionRes = { ok: false, result: 'error', failReason: String(e), objective: '' }; });
      } catch (e) { this.missionRes = { ok: false, result: 'error', failReason: String(e), objective: '' }; }
    } else {
      this.checks = [
        ...['system registered', 'debug() responds', 'no runtime errors', 'panel placement', 'own cost', 'visible on camera', 'city frame rate'].map((name) => ({ name, ok: null, detail: '' })),
      ];
    }
    this.render(false);
    if (!job.story) this.showCard();
  }

  private hideCard() { this.card.style.opacity = '0'; this.card.style.transform = 'translate(-50%,28px)'; }
  private showCard() { this.hold = 0; this.card.style.opacity = '1'; this.card.style.transform = 'translate(-50%,0)'; }

  private hold = 0; // seconds the card of offAir() stays up over the next scene
  /** no street view of this place (stream show): the checks that need no picture, now, as a card over the next scene. `sees` = why there is no picture */
  offAir(s: Spot, sees: string) {
    this.onStart(s); const job = this.active, g = this.game as any; if (!job || job.mode === 'mission') return;
    this.done = true; this.hold = 7;
    const o = this.obj = job.sys ? g[job.sys] : null;
    if (!o || typeof o !== 'object') this.skip(job, `game.${job.sys} was not loaded, and ${sees}`);
    else {
      const [reg, dbg, err, panel, cost, vis, fps] = this.checks, own = [job.sys.toLowerCase(), String(o.constructor?.name ?? job.sys).toLowerCase()];
      reg.ok = true; reg.detail = `game.${job.sys}`;
      try { const d = o.debug(); dbg.ok = d !== undefined; dbg.detail = d && typeof d === 'object' ? Object.keys(d).slice(0, 3).join(', ') : String(d); } catch (e) { dbg.ok = false; dbg.detail = String((e as Error).message ?? e).slice(0, 60); }
      const mine = ((g.errors ?? []) as unknown[]).map(String).filter((e) => !e.startsWith('UI overlap') && blame(e, own) === 'own');
      err.ok = !mine.length; err.detail = mine[0]?.slice(0, 90) ?? 'clean';
      vis.detail = 'no street view'; for (const c of [panel, cost, fps]) c.detail = 'not measured';
      const bad = this.checks.filter((c) => c.ok === false);
      this.finish({ kind: 'test', rule: 2, at: Date.now(), pass: !bad.length, name: job.name, sys: job.sys, mode: job.mode, checks: this.checks.map((c) => ({ ...c })), fps: 0, errors: mine.slice(0, 6), hint: [...bad.map((c) => this.hint(c)), `No picture was taken: ${sees}.`].join(' ') });
    }
    this.render(true); this.active = null; this.idleT = 0;
  }

  /** Showreel left the segment (finished, cancelled or aborted) */
  onEnd() {
    this.probe?.stop(); this.probe = null;
    this.unforce(); // cut short: its run ends too
    if (this.active) this.idleT = 0; // onEnd comes after every showreel segment, not only after tests
    if (this.active?.mode === 'feature' && !this.done && this.active.at) this.pend({ name: this.active.name, sys: this.active.sys, text: this.active.text, spot: this.active.spot, at: this.active.at, retest: this.active.retest ?? 0 }); // cut short: again later
    if (this.hold <= 0) this.hideCard();
    if (this.active) {
      // cut short: report what we have as a failed/incomplete run only if it never produced a result
      // the bot may still be travelling to the giver (no run yet, abandon() does nothing): strayT stops it when it starts
      if (this.active.mode === 'mission') { this.strayT = 60; if (!this.done) { this.cutMission(this.active); this.stopMission(); } }
      this.active = null;
    }
    this.finished = false;
  }

  // ------------------------------------------------------------------ per frame
  /** the segment ended before the bot did (time limit, death, showreel cancelled): that is a result too, a fail with its reason */
  private cutMission(job: Job) {
    try {
      const g = this.game as any, c = g.missions?.bot?.c, r = this.missionRes, seen = String(this.checks[0]?.detail ?? ''), at = c?.text ? ` at step ${c.step} "${String(c.text).slice(0, 60)}"` : seen[0] === '#' ? ` at step ${seen.slice(1, 70)}` : '';
      const why = r ? `${r.result}${r.failReason ? ': ' + r.failReason : ''}` : g.dead ? 'player died or was busted' : this.t >= job.dur - 5 ? `timeout: not finished in ${Math.round(job.dur / SCALE)} s` : `cut short after ${Math.round(this.t)} s`;
      const detail = (why + (r ? '' : at || (c ? '' : ', mission never started'))).slice(0, 160), ok = !!r?.ok;
      this.done = true;
      this.finish({ kind: 'test', rule: 2, at: Date.now(), pass: ok, name: this.missionTitle || job.name, sys: 'missions', mode: 'mission', checks: [{ name: 'mission bot', ok, detail }], fps: 0, errors: [] });
    } catch { /* never block the end of a segment */ }
  }
  private strayT = 0;
  private stopMission() { try { const m = (this.game as any).missions; if (m?.run) m.abandon?.(); } catch { /* ignore */ } }
  update(dt: number) {
    this.runs.tick(dt);
    if (this.hold > 0 && (this.hold -= dt) <= 0) this.hideCard();
    if (this.active) { try { this.step(dt); } catch (e) { this.broken(e); } return; }
    if (this.strayT > 0) { this.strayT -= dt; this.stopMission(); } // a test's mission left running once played on for 8 min
    if ((this.pollT -= dt) > 0) return;
    try { this.poll(); } catch (e) { this.queue.shift(); console.warn('[StreamTests] could not queue a test', e); }
  }
  private poll() {
    this.pollT = 1; this.idleT++;
    const g = this.game as any, sr = g.showreel, now = Date.now();
    if (!sr || (sr.running && !sr.show)) return; // the show runs all the time: queue here, it calls launch() between two scenes
    if (sr.show && this.queue.length) return;
    if (this.queue.length) { const j = this.queue[0] as Job & { tries?: number }; reanchor(this.game, j.spot); if (sr.startTest({ ...j.spot, mission: j.mode === 'mission', dur: j.dur })) { j.tries = (j.tries ?? 0) + 1; if (j.tries > 3) this.queue.shift(); } return; } // a job whose segment keeps failing to set up is dropped after 3 tries
    if (this.idleT > SPACING && this.pending.length) { let n = 0; while (n < BLOCK && this.takePending()) n++; if (n) return; }
    if (now - this.lastShipAt > SWEEP_AFTER && now - this.lastSweepAt > SWEEP_AFTER) { this.lastSweepAt = now; this.enqueueSweep(); return; }
    if (this.pickStory(now)) return;
    if (now - this.lastMissionAt > MISSION_EVERY && g.missions?.autoplay && g.missions?.list) {
      this.lastMissionAt = now;
      try {
        const open = (g.missions.list() as any[]).filter((d) => d.unlocked !== false), fit = open.filter((d) => !(d.est > 140)), list = fit.length ? fit : open; // a 4 min mission cannot pass in 150 s: not a test
        if (list.length) { const d = list[this.missionIdx++ % list.length]; try { localStorage.setItem('hb-mission-idx', String(this.missionIdx)); } catch { /* ignore */ } this.queue.push({ name: d.title ?? d.id, sys: '', text: d.title ?? d.id, spot: { x: 0, y: 0, z: 0, text: d.title ?? d.id, test: true, mission: true }, mode: 'mission', dur: 150, missionId: d.id }); }
      } catch { /* mission bot missing */ }
    }
  }

  /** the stream show, between two scenes: start the next waiting test. false = none is waiting */
  launch(): boolean {
    const j = this.queue[0] as (Job & { tries?: number }) | undefined, sr = (this.game as any).showreel;
    if (!j || !sr) return false;
    j.tries = (j.tries ?? 0) + 1; if (j.tries > 3) { this.queue.shift(); return false; }
    reanchor(this.game, j.spot);
    return !!sr.startTest({ ...j.spot, mission: j.mode === 'mission', dur: j.dur });
  }

  /** once an hour (kept over reloads) the next unlocked mission of STORY; it also takes the place of the next short mission test */
  private pickStory(now: number) {
    const g = this.game as any; if (!STORY.length || !g.missions?.list) return false;
    let k = { at: 0, i: 0, lost: 0 }; try { k = { ...k, ...JSON.parse(localStorage.getItem(STORY_KEY) ?? '{}') }; } catch { /* start over */ }
    if (now - k.at < STORY_EVERY) return false;
    if (k.lost > 1) { k.i++; k.lost = 0; } // twice without a result (page reload in the middle): the next one
    const defs = g.missions.list() as any[];
    for (let n = 0; n < STORY.length; n++) {
      const i = (k.i + n) % STORY.length, [id, dur] = STORY[i], d = defs.find((q) => q.id === id); if (!d || d.unlocked === false) continue;
      this.lastMissionAt = now;
      try { localStorage.setItem(STORY_KEY, JSON.stringify({ at: now - STORY_EVERY + 12 * 60_000, i, lost: k.lost + 1 })); } catch { return false; } // the hour counts from the result (finish); no storage: not at all, or it would play one after the other
      this.queue.push({ name: d.title, sys: '', text: d.title, spot: { x: 0, y: 0, z: 0, text: d.title, test: true, mission: true } as Spot, mode: 'mission', dur: Math.min(360, dur) * SCALE /* segments count game time */, missionId: id, story: true });
      return true;
    }
    return false;
  }

  /** a scheduled show that is not on now and cannot be started (fireworks at noon) has nothing to test */
  private sweepable(o: any): boolean {
    try { const d = o.debug?.(); return !d || d.active !== false || this.methods(TRIGGER, o).length > 0; } catch { return true; } // a throwing debug() is worth a test
  }
  private enqueueSweep() {
    const g = this.game as any, avail = ALL_SYS.filter((n) => g[n] && typeof g[n] === 'object' && this.sweepable(g[n]));
    const n = Math.min(avail.length, 3 + (this.sweepIdx % 2));
    for (let i = 0; i < n; i++) {
      const sys = avail[(this.sweepIdx++) % avail.length], sp = this.spotFor(sys);
      if (!sp || (outside(sp) && Math.random() < 0.9) || (sys === 'fireworks' && Math.random() < 0.7)) continue; // not the same finale every ten minutes
      this.queue.push({ name: sys, sys, text: sys, spot: { ...sp, dur: 8, test: true, replays: 0 }, mode: 'sweep', dur: 8 });
    }
  }

  private step(dt: number) {
    const job = this.active!, g = this.game as any;
    this.t += dt;
    if (job.mode === 'mission') { this.stepMission(job); return; }
    if (this.done) { if (this.t > job.dur) this.finished = true; this.render(true); return; } // judged: only the card is left (a 'not judged' card has one line, not seven checks)
    if (this.t > 1) { this.frames++; this.ftime += dt; }
    const tFin = job.dur - (job.mode === 'sweep' ? 2.6 : 3.4), k = job.dur / 16;
    const [reg, dbg, err, panel, cost, vis, fps] = this.checks;
    if (reg.ok === null && this.t > 0.8 * k) {
      const o = job.sys ? g[job.sys] : null;
      if (o && typeof o === 'object') {
        this.obj = o; reg.ok = true; reg.detail = `game.${job.sys}`;
        this.probe = new FeatureProbe(this.game, o); this.probe.start();
      } else if (!job.sys) { reg.ok = false; reg.detail = 'feed line had no --sys'; }
      else if (g.streamPolicy?.want?.(job.sys)) { if (this.t > tFin - 1) { this.late = true; reg.ok = false; reg.detail = 'still loading'; } }
      else { reg.ok = false; reg.detail = this.whyMissing(job.sys); } // want(): stored for later by the stream policy, build it now
    }
    if (!this.obj) { if (reg.ok === false) for (const c of [dbg, cost, vis]) c.detail = 'n/a'; }
    else {
      const p = this.probe!, since = this.t - this.probeAt(reg);
      p.frames++;
      if (dbg.ok === null && since > 1 * k) {
        if (typeof this.obj.debug !== 'function') { dbg.ok = false; dbg.detail = 'no debug()'; }
        else { try { const d = this.obj.debug(); dbg.ok = d !== undefined; dbg.detail = typeof d === 'object' && d ? Object.keys(d).slice(0, 3).join(', ') : String(d); } catch (e) { dbg.ok = false; dbg.detail = String((e as Error).message ?? e).slice(0, 60); } }
      }
      // force the event if it can be forced (debug says inactive and a start-like method exists)
      if (!this.forced && since > 1.6 * k) this.forced = this.force() || '-';
      if ((this.lookT -= dt) <= 0) {
        this.lookT = 0.5;
        try {
          const v = p.look(), s = this.seen, cam = this.game.gfx.camera.position;
          if (v.state === 'frame') { s.n++; s.draws = Math.max(s.draws, v.draws); s.state = 'frame'; }
          else if (s.state !== 'frame') { s.state = v.state; s.at = v.at; s.far = v.at ? `${Math.round(Math.hypot(v.at.x - cam.x, v.at.z - cam.z))} m away at ${Math.round(v.at.x)},${Math.round(v.at.z)}` : ''; }
        } catch (e) { this.seen.state = 'none'; this.seen.far = String(e).slice(0, 60); }
      }
    }
    if (this.t > tFin && !this.done) {
      this.done = true;
      const why = this.unfair(job);
      if (why) { this.probe?.stop(); this.unforce(); this.skip(job, why); this.render(true); return; }
      const p = this.probe, own = p ? p.names(job.sys) : [job.sys.toLowerCase()].filter(Boolean);
      const all = ((g.errors ?? []) as unknown[]).map(String), fresh = [...all.slice(this.errBase), ...this.winErr];
      const ui = fresh.filter((e) => e.startsWith('UI overlap')), rest = fresh.filter((e) => !e.startsWith('UI overlap'));
      // ---- runtime errors: the feature's own (also from before the test: thrown at boot, switched off), or nobody's
      const mine = [...new Set([...(p?.throws ?? []), ...all.slice(0, this.errBase).filter((e) => !e.startsWith('UI overlap') && blame(e, own) === 'own'), ...rest.filter((e) => ['own', ''].includes(blame(e, own)))])];
      const others = rest.map((e) => blame(e, own)).filter((b) => b && b !== 'own');
      const dead = !!p && p.hasLoop() && p.calls === 0 && !g.systems.includes(this.obj);
      if (dead) mine.push('its update() never ran: the game switched it off, or it is not registered with addSystem');
      err.ok = mine.length === 0;
      err.detail = err.ok ? (others.length ? `clean (${others.length} from ${others[0]})` : 'clean') : mine[0].slice(0, 90);
      panel.ok = ui.length === 0; panel.detail = panel.ok ? 'clear' : ui[0].replace('UI overlap: ', '').slice(0, 70);
      // ---- own cost
      if (p) {
        const ms = p.msPerFrame, over = [ms > COST_MS && 'update', p.spikes >= SPIKES && 'spikes', this.seen.draws > DRAWS_MAX && 'draws'].filter(Boolean);
        cost.ok = over.length === 0;
        cost.detail = `${ms.toFixed(2)} ms${this.seen.draws ? ` · ${this.seen.draws} draws` : ''}${p.spikes >= SPIKES ? ` · ${p.spikes} spikes up to ${p.worst.toFixed(0)} ms` : ''}`;
        const v = this.visibleCheck(); vis.ok = v.ok; vis.detail = v.detail;
        p.stop();
      }
      const f = this.ftime > 0 ? this.frames / this.ftime : 0;
      fps.detail = `${f.toFixed(0)} fps, whole city`;
      if (this.forced && this.forced !== '-') { reg.detail += ` · ${this.forced}()`; this.unforce(); }
      const bad = this.checks.filter((c) => c.ok === false);
      const res: TestResult = { kind: 'test', rule: 2, at: Date.now(), pass: bad.length === 0, name: job.name, sys: job.sys, mode: job.mode, checks: this.checks.map((c) => ({ ...c })), fps: +f.toFixed(1), errors: [...mine, ...ui, ...rest.filter((e) => !mine.includes(e))].slice(0, 6).map((e) => e.slice(0, 260)) };
      if (bad.length) res.hint = bad.map((c) => this.hint(c)).join(' ');
      if (job.retest) res.retest = job.retest;
      // failed: look again in the next build, so a fix clears it without anybody shipping it a second time
      if (bad.length && job.mode === 'feature' && job.sys && (job.retest ?? 0) < RETESTS) this.pend({ name: job.name, sys: job.sys, text: job.text, spot: job.spot, at: Date.now(), retest: (job.retest ?? 0) + 1 });
      this.finish(res);
    }
    if (this.t > job.dur) this.finished = true;
    this.render(this.done);
  }

  private late = false;
  /** the test itself broke: this one ends 'not judged' and the next goes on. A throw out of update() would, after five, switch off all testing */
  private broken(e: unknown) {
    const job = this.active; this.finished = true;
    console.warn('[StreamTests] test broke:', job?.name, e);
    if (!job || this.done) return;
    this.done = true;
    try { this.probe?.stop(); this.unforce(); } catch { /* ignore */ }
    try { this.skip(job, `the test itself broke: ${String((e as Error)?.message ?? e).slice(0, 100)}`); } catch { /* the segment still ends */ }
  }
  /** why "visible on camera" says nothing about the feature: nobody was at its spot, the spot is elsewhere, or it is not built yet. '' = fair */
  private unfair(job: Job): string {
    if (this.late) return `game.${job.sys} was still loading`;
    if (this.seen.state === 'frame' || this.seen.state === 'none') return '';
    const g = this.game as any, s = job.spot, c = g.gfx.camera.position, p = g.player.position, at = this.seen.at;
    if (at && Math.hypot(at.x - s.x, at.z - s.z) > 60) return `the Show spot ${Math.round(s.x)},${Math.round(s.z)} is ${Math.round(Math.hypot(at.x - s.x, at.z - s.z))} m from the feature at ${Math.round(at.x)},${Math.round(at.z)}`;
    if (Math.hypot(p.x - s.x, p.z - s.z) > 40) return `the player was ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))} m from the Show spot`;
    if (Math.hypot(c.x - s.x, c.z - s.z) > 130) return `the camera was ${Math.round(Math.hypot(c.x - s.x, c.z - s.z))} m from the Show spot`;
    return '';
  }
  /** a test that could not judge: no pass, no fail, not in the tally; logged, and tried again (twice) from a spot at the feature itself */
  private skip(job: Job, why: string) {
    const at = this.seen.at, again = (job.again ?? 0) + 1;
    let spot = job.spot;
    if (at && Math.hypot(at.x - spot.x, at.z - spot.z) > 60) { const y = this.game.city.heightAt(at.x, at.z); spot = { ...spot, x: at.x, y: y + 0.3, z: at.z + 14, look: [at.x, y + 1.6, at.z] }; }
    if (job.mode === 'feature' && again <= 2) this.pend({ name: job.name, sys: job.sys, text: job.text, spot, at: Math.min(job.at ?? 0, performance.timeOrigin - 1), retest: job.retest ?? 0, again });
    // no `sys`: tools/loop.ps1 must not read this as a failure of the feature
    const res: TestResult = { kind: 'test', rule: 2, at: Date.now(), pass: false, notJudged: why, name: job.name, sys: '', system: job.sys, mode: 'notjudged', checks: [{ name: 'not judged', ok: null, detail: why }], fps: 0, errors: [] };
    this.checks = res.checks; this.doneAt = this.t; this.last.unshift(res); if (this.last.length > 5) this.last.length = 5;
    this.post(res);
  }
  private post(res: TestResult) { if (!(window as any).__qa) try { fetch('http://127.0.0.1:5174/', { method: 'POST', mode: 'no-cors', body: JSON.stringify(res) }).catch(() => { /* sink not running */ }); } catch { /* ignore */ } }

  private regAt = 0;
  /** when the system was found (the later checks count from there) */
  private probeAt(reg: Check) { if (this.regAt === 0 && reg.ok) this.regAt = this.t; return this.regAt; }
  private whyMissing(sys: string): string {
    const l = sys.toLowerCase(), e = ((this.game.errors ?? []) as string[]).find((x) => /failed to start/.test(x) && x.toLowerCase().includes(l));
    return e ? e.replace(/^system /, '').slice(0, 90) : `game.${sys} does not exist`;
  }
  /** debug() says inactive and there is a start-like method without arguments: call it */
  private methods(re: RegExp, obj: any = this.obj): string[] {
    const out: string[] = [];
    for (let o = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) if (re.test(k) && !out.includes(k) && typeof Object.getOwnPropertyDescriptor(o, k)?.value === 'function' && obj[k].length === 0) out.push(k);
    return out;
  }
  private force(): string {
    try {
      const d = typeof this.obj.debug === 'function' ? this.obj.debug() : null;
      if (d && d.active === false && !this.runs.isOn(this.obj)) { const m = this.methods(TRIGGER).sort((a, b) => Number(/^(test|spawn)/.test(a)) - Number(/^(test|spawn)/.test(b)) || a.length - b.length)[0]; if (m) { this.runs.begin(this.obj, this.active?.sys ?? ''); this.obj[m](); return m; } }
    } catch (e) { this.probe?.throws.push(`start: ${String((e as Error)?.message ?? e).slice(0, 120)}`); return 'start'; }
    return '';
  }
  /** end what the test started, so no run keeps going (and no panel stays up) after the camera left */
  private unforce() { try { if (this.obj) this.runs.end(this.obj); } catch { /* the test is over */ } }

  private hint(c: Check): string {
    const sys = `game.${this.active?.sys || '?'}`;
    switch (c.name) {
      case 'system registered': return `${c.detail}: set (game as any).yourName = this in the constructor, register it with addSystem in Game.ts, and pass that same name as --sys.`;
      case 'debug() responds': return `Give ${sys} a debug() that returns an object and never throws.`;
      case 'no runtime errors': return `Find and fix this error of ${sys}: ${c.detail}`;
      case 'panel placement': return 'Build the panel inside game.hud.region(...) instead of a fixed position.';
      case 'own cost': return `${sys} costs ${c.detail} per frame (limits: ${COST_MS} ms of update, ${DRAWS_MAX} draws, no ${SPIKE_MS} ms calls): return early when far or idle, no per-frame allocation or DOM writes, merge static meshes.`;
      case 'visible on camera': return `Nothing of ${sys} was on camera (${c.detail}): show at least its start marker or props while a player is near and make the Show spot look at it, at an hour when it is open.`;
      default: return '';
    }
  }

  private visibleCheck(): { ok: boolean | null; detail: string } {
    const s = this.seen, h = Math.floor((this.game as any).gfx.timeOfDay ?? 0);
    if (s.state === 'frame') return { ok: true, detail: 'in frame' };
    if (s.state === 'none') return { ok: null, detail: 'no 3D part' }; // phone apps, engine diets: nothing to look at
    let d: any = null; try { d = this.obj?.debug?.(); } catch { /* judged by its own check */ }
    const closed = d && Object.keys(d).some((k) => /open|hours/i.test(k) && d[k] === false);
    if (s.state === 'hidden') return { ok: false, detail: closed ? `hidden: closed at ${h}:00` : `hidden${s.far ? ', ' + s.far : ''}` };
    if (s.state === 'empty') return { ok: false, detail: 'nothing drawn in its group' };
    return { ok: false, detail: `off camera, ${s.far || 'behind it'}` };
  }

  private stepMission(job: Job) {
    const g = this.game as any, bot = g.missions?.bot, c = bot?.c, r = this.missionRes;
    const ck = this.checks[0];
    // the demo autopilot took over every car the bot got into and wiped its keys: no mission with a drive could pass. Showreel unpauses it at the end
    if (g.autopilot && !this.done) { g.autopilot.paused = true; g.autopilot.driver = null; }
    if (job.story && !this.done && document.body.classList.contains('spotlight')) document.body.classList.remove('spotlight'); // minimap and chips stay: it is played like a player would
    if (!r) { ck.detail = c ? `#${c.step} ${String(c.text ?? '').slice(0, 70)}` : 'starting'; ck.ok = null; }
    else if (!this.done) {
      this.done = true; if (job.story) this.showCard();
      ck.ok = !!r.ok; ck.detail = r.ok ? `${r.result}${r.medal ? ' · ' + r.medal : ''}` : `${r.result}: ${r.failReason ?? r.objective ?? ''}`.slice(0, 90);
      this.finish({ kind: 'test', rule: 2, at: Date.now(), pass: !!r.ok, name: this.missionTitle || job.name, sys: 'missions', mode: 'mission', checks: [{ name: 'mission bot', ok: !!r.ok, detail: ck.detail }], fps: 0, errors: [] }, 4);
    }
    if (this.done && this.t > this.doneAt + 4) this.finished = true;
    this.render(this.done);
  }
  private doneAt = 0;

  private finish(res: TestResult, hold = 0) {
    if (this.active?.story) try { const k = JSON.parse(localStorage.getItem(STORY_KEY) ?? '{}'); localStorage.setItem(STORY_KEY, JSON.stringify({ at: Date.now(), i: (k.i ?? 0) + 1, lost: 0 })); } catch { /* no storage */ }
    this.doneAt = this.t;
    this.recent.push(res.pass ? 1 : 0); if (this.recent.length > KEEP) this.recent.shift();
    try { localStorage.setItem(TALLY_KEY, JSON.stringify(this.recent)); } catch { /* ignore */ }
    res.tally = this.tally();
    this.last.unshift(res); if (this.last.length > 5) this.last.length = 5;
    this.post(res);
    try { (this.game.bus as any).emit('streamTest', res); } catch { /* ignore */ }
    void hold;
  }

  // ------------------------------------------------------------------ card
  private render(final: boolean) {
    const job = this.active; if (!job) return;
    const lime = '#b6ff3b', amber = '#ffb02e', grey = 'rgba(255,255,255,.45)';
    const row = (txt: string, css: string) => { const d = document.createElement('div'); d.style.cssText = css; d.textContent = txt; return d; };
    const res = this.last[0], pass = final && res && res.pass;
    const col = final ? (pass ? lime : amber) : '#5fe6ff';
    if (final && res?.notJudged) { this.card.textContent = ''; for (const n of [row(`NOT JUDGED · ${job.name}`, `font-size:22px;font-weight:700;letter-spacing:5px;color:${grey};text-align:center`), row(`${res.notJudged}, testing again later`, 'font-size:20px;text-align:center;margin-top:6px')]) this.card.append(n); return; }
    const title = job.mode === 'mission' ? `${job.story ? 'STORY MISSION' : 'MISSION TEST'} · ${this.missionTitle || job.name}` : job.mode === 'sweep' ? `TEST SWEEP · ${job.name}` : `TESTING · ${job.name}`;
    const nodes: HTMLElement[] = [row(title, `font-size:22px;font-weight:700;letter-spacing:5px;color:${col};text-align:center`)];
    for (const c of this.checks) {
      const sym = c.ok === null ? (final ? '–' : '○') : c.ok ? '✓' : '✗', cc = c.ok === null ? grey : c.ok ? lime : amber;
      const r = document.createElement('div'); r.style.cssText = 'display:flex;gap:12px;align-items:baseline;font-size:24px;font-weight:600;margin-top:2px';
      const a = row(sym, `color:${cc};width:28px;text-align:center;font-weight:800`), b = row(c.name, `color:${c.ok === null ? grey : '#fff'}`), d = row(c.detail, `color:${cc};font-size:20px;margin-left:auto;opacity:.9`);
      r.append(a, b, d); nodes.push(r);
    }
    if (final && res) {
      const bad = res.checks.filter((c) => c.ok === false).map((c) => c.name);
      nodes.push(row(pass ? 'PASS ✓' : 'FAIL ✗', `font-size:64px;font-weight:800;letter-spacing:8px;text-align:center;color:${col};margin-top:8px;line-height:1`));
      if (!pass) nodes.push(row(bad.join(' · '), `font-size:22px;text-align:center;color:${amber};margin-top:4px`));
    }
    this.card.replaceChildren(...nodes);
    this.card.style.borderBottom = `4px solid ${col}`;
  }
}
