import { faceTag, initFaces, wantFace } from '../ui/Faces';
import * as THREE from 'three';
import { IS_TOUCH } from '../core/Tier';
import type { Game, System } from '../core/Game';
import { Actors } from './Actors';
import { Markers } from './Markers';
import { Mercy, isHeist, openAt, orderOffers, skipPay, storyFirst, waiting } from './Mercy';
import { TargetRegistry } from './Targets';
import { Progress } from './Progression';
import { MissionHud } from '../ui/MissionHud';
import { CONTACTS, INTROS } from './content/contacts';
import { MISSIONS, PAR } from './content';
import { checkAllCourses } from './content/courseKit';
import { Contacts } from './Contacts';
import { MissionBot, type BotOpts } from './bot/MissionBot';
import { dismount, restoreCraft, snapCraft, playerPlane, playerBoat, type CraftSnap } from './Craft';
import { dist2, type Vec } from './Geo';
import { clearSpot } from './clearSpot';
import type { ContactKey, MissionDef, Objective, Run, Status } from './types';
import { offerCompat, offerOrLegacy } from '../systems/InteractCompat';
import type { InteractOffer } from '../systems/Interact';
import { IS_PLAY, IS_STREAM } from '../ui/play/mode';

export interface PhoneMessage { who: ContactKey | null; text: string; at: number; }
interface Checkpoint { idx: number; label: string; restore?: (r: Run) => void; snap: CraftSnap; vars: Record<string, any>; t: number; dmg: number }
const TRIAL_C = '#7fe8ff';
const MEDAL = ['', 'BRONZE', 'SILVER', 'GOLD'], MEDAL_C = ['', '#d08a4a', '#d8e2ea', '#ffd84a'];
export const medalName = (m: number) => MEDAL[m] ?? '';
export const medalColor = (m: number) => MEDAL_C[m] ?? '#fff';

class MissionRun implements Run {
  t = 0;
  vars: Record<string, any> = {};
  steps: Objective[] = [];
  idx = -1;
  fails: { pred: () => boolean; reason: string }[] = [];
  ends: (() => void)[] = [];
  pinged = false;
  bonuses: [string, number][] = [];
  cp: Checkpoint | null = null;
  resuming = false;
  introT = 0;
  /** damage taken this run (player health + vehicle / craft health lost) */
  dmg = 0;
  lastHp = -1; lastCraft: any = null; lastCraftHp = 0;
  constructor(public game: Game, public actors: Actors, public markers: Markers, public def: MissionDef, private owner: Missions) {}
  say(line: string, who?: ContactKey) { this.owner.bark(who ?? this.def.contact, line); }
  toast(big: string, small?: string) { this.game.bus.emit('toast', { big, small }); }
  failIf(pred: () => boolean, reason: string) { this.fails.push({ pred, reason }); }
  onEnd(fn: () => void) { this.ends.push(fn); }
  ping() { this.pinged = true; this.game.bus.emit('mission', { kind: 'objective', id: this.def.id }); }
  holds: { v: any; t0: number }[] = [];
  hold(v: any) { if (v?.body) this.holds.push({ v, t0: this.t }); }
  card(big: string, sub: string, color?: string, bar?: { v: number; ticks: [number, string][] }, secs?: number) { this.owner.hud.card(big, sub, color, bar, secs); }
  fade(on: boolean) { this.owner.hud.fade(on); }
  bonus(label: string, cash: number) { this.bonuses.push([label, Math.round(cash)]); }
  checkpoint(label: string, restore?: (r: Run) => void) {
    if (this.resuming) return;
    this.cp = { idx: this.idx, label, restore, snap: snapCraft(this.game), vars: { ...this.vars }, t: this.t, dmg: this.dmg };
    if (this.idx > 1) this.toast('', `CHECKPOINT · ${label}`);
  }
  get cur(): Objective | undefined { return this.steps[this.idx]; }
}

/**
 * Story mission framework. Data-driven missions (src/missions/content/*) are offered at glowing world markers,
 * run as a sequence of objectives, and pass / fail with rewards, respect and a quick retry. Stored at game.missions.
 */
export class Missions implements System {
  defs: MissionDef[] = MISSIONS;
  progress = new Progress();
  mercy = new Mercy(this);
  people!: Contacts;
  hud: MissionHud;
  markers: Markers;
  actors: Actors;
  targets: TargetRegistry;
  run: MissionRun | null = null;
  messages: PhoneMessage[] = [];
  unread = 0;
  private giverMk = new Map<string, number>();
  /** the job a new player is being sent to (ui/play/FirstSteps): its beacon stands out, all other start points stay quiet */
  goal = '';
  private offerT = 0;
  private offerId = '';
  /** the jobs that start where the player stands */
  private here: MissionDef[] = [];
  private also = new Map<MissionDef, InteractOffer>();
  private leaveFirst = new Set<string>();
  private retryDef: MissionDef | null = null;
  private retryCp: Checkpoint | null = null;
  private retryT = 0;
  private retryQueued = false;
  private abandonT = 0;
  private abandonArmed = false;
  private ourWaypoint: Vec | null = null;
  /** the way to another job that the player had set when this one began: back after it */
  private laterWp: Vec | null = null;
  private jobWay: Vec | null = null;
  /** the person with an open story job stands within 8 m: nobody else asks for the button (Interact.ts) */
  giverNear = false;
  /** a way that leads to a job giver (set by the first steps, the phone or the map): is there still a job to take? null = it leads somewhere else */
  private jobAt(w: Vec): boolean | null {
    let any = false;
    for (const d of this.defs) if (dist2(d.giver, w) < 1.5) { any = true; if (d.id === this.replayId || (this.unlocked(d) && (d.kind === 'trial' || !this.isDone(d.id)))) return true; }
    return any ? false : null;
  }
  private lastObjText = '';
  private refreshT = 0;
  /** in-engine test bot (bot/MissionBot.ts): autoplay(id) / autoplayAll(filter) / list() */
  bot: MissionBot;
  autoplay(id: string, opts?: BotOpts) { return this.bot.play(id, opts); }
  autoplayAll(filter?: string | ((d: MissionDef) => boolean), opts?: BotOpts) { return this.bot.playAll(filter, opts); }
  list() { return this.bot.list(); }

  constructor(private game: Game) {
    (game as any).missions = this;
    this.targets = (game as any).targets ?? new TargetRegistry();
    (game as any).targets = this.targets;
    this.markers = new Markers(game);
    this.actors = new Actors(game, this.targets);
    this.hud = new MissionHud(game);
    this.bot = new MissionBot(game, this);
    this.people = new Contacts(game, this);
    if (!IS_STREAM) { initFaces(game); this.people.onNear = (key) => { wantFace(key); wantFace('player'); }; }
    game.bus.on('playerDied', (e) => { if (this.run) this.fail(e.cause === 'busted' ? 'Busted' : 'You got wrecked'); });
    if (!this.progress.done.size) {
      // counted from the moment the player is in the city, not from boot: behind the join card nobody sees the message
      let wait = 6;
      const tick = setInterval(() => {
        const g = game as any;
        if (!g.started || g.joinScreen?.pending || --wait > 0) return;
        clearInterval(tick);
        if (!this.run) this.bark('vex', 'New in town? Got a car that needs stretching its legs. Look for my pink beacon.');
      }, 1000);
    }
  }

  // ------------------------------------------------------------------ queries (phone, activities)
  contact(k: ContactKey) { return CONTACTS[k]; }
  isOpen(d: MissionDef) { return openAt(d.hours, this.game.gfx.timeOfDay); }
  /** a job the guide may send a new player to now (ui/play/FirstSteps) */
  announce(d: MissionDef) { return d.kind !== 'trial' && this.isOpen(d) && !(isHeist(d.id) && storyFirst(this.defs, this.progress.done)); }
  isDone(id: string) { return this.progress.done.has(id); }
  unlocked(d: MissionDef) { return (d.requires ?? []).every((r) => this.progress.done.has(r)); }
  /** missions that can be started now: unlocked and not yet passed */
  available(): MissionDef[] { return this.defs.filter((d) => this.unlocked(d) && (d.kind === 'trial' || !this.isDone(d.id))); }
  replayable(): MissionDef[] { return this.defs.filter((d) => d.kind !== 'trial' && this.isDone(d.id)); }
  trials(): MissionDef[] { return this.defs.filter((d) => d.kind === 'trial'); }
  get active() { return !!this.run; }

  debug() {
    return { active: !!this.run, visible: !!this.run, running: this.run?.def.id ?? '', defs: this.defs.length, done: this.progress.done.size };
  }

  /** `later`: news a player reads in the phone; no line on screen (after a job up to twenty of them came one after the other) */
  bark(who: ContactKey | null, text: string, later = false) {
    const c = who ? CONTACTS[who] : null;
    if (!later || !IS_PLAY) this.hud.caption(c ? c.name : '', c ? c.color : '#fff', text);
    this.messages.unshift({ who, text, at: Date.now() });
    if (this.messages.length > 60) this.messages.length = 60;
    this.unread++;
    this.game.bus.emit('mission', { kind: 'phone', id: who ?? '', text });
  }

  /** passed mission chosen for a replay in the phone: its marker comes back until started */
  replayId = '';
  setGps(d: MissionDef) {
    if (this.isDone(d.id)) this.replayId = d.id;
    (this.game as any).waypoint = { x: d.giver.x, z: d.giver.z };
    this.game.bus.emit('toast', { big: 'GPS SET', small: `${CONTACTS[d.contact].name} — ${d.title}` });
  }

  /** Instant travel (fade out 0.4 s, drop beside the start / vehicle, fade in) then start. Phone + console entry point. */
  private traveling = false;
  play(d: MissionDef) {
    const g = this.game;
    if (this.run || this.traveling || g.dead) return;
    if (g.wanted.level > 0) { g.bus.emit('toast', { big: 'LOSE THE COPS FIRST', small: d.title }); return; }
    this.traveling = true;
    this.hud.fade(true);
    setTimeout(() => {
      try {
        dismount(g);
        const t = d.travel?.(g) ?? { x: d.giver.x + 2.5, z: d.giver.z + 2.5 };
        g.player.teleport(clearSpot(g, t.x, t.z)); // never inside a prop
        g.camYaw = Math.atan2(t.x - d.giver.x, t.z - d.giver.z);
        this.leaveFirst.delete(d.id);
        const wp = (g as any).waypoint;
        if (wp && (dist2(wp, d.giver) < 80 || dist2(wp, t) < 80)) (g as any).waypoint = undefined;
        this.start(d);
      } finally {
        this.traveling = false;
        setTimeout(() => this.hud.fade(false), 150);
      }
    }, 420);
  }

  // ------------------------------------------------------------------ lifecycle
  start(d: MissionDef, cp?: Checkpoint | null) {
    if (this.run) return;
    const g = this.game;
    this.retryDef = null;
    if (this.replayId === d.id) this.replayId = '';
    this.clearGivers();
    this.hud.offer(null);
    const r = new MissionRun(g, this.actors, this.markers, d, this);
    this.run = r;
    if ((g as any).waypoint && dist2((g as any).waypoint, d.giver) < 15) (g as any).waypoint = undefined;
    // the way to another job makes room for the way of this one; one that the player chose comes back afterwards
    const way = (g as any).waypoint as (Vec & { auto?: boolean }) | undefined;
    if (IS_PLAY && way && this.jobAt(way) !== null) { this.laterWp = way.auto ? null : way; (g as any).waypoint = undefined; }
    this.giverNear = false;
    try { r.steps = d.build(r); } catch (e) { this.scriptError(e); return; }
    const c = CONTACTS[d.contact];
    this.hud.clearCaptions();
    g.bus.emit('mission', { kind: 'start', id: d.id });
    if (cp) {
      // resume from a checkpoint: rebuild the vehicle / craft, then let the mission restore its own state
      r.resuming = true;
      Object.assign(r.vars, cp.vars);
      r.t = cp.t; r.dmg = cp.dmg; r.cp = cp;
      try {
        const craft = restoreCraft(g, this.actors.craft, cp.snap, (kind, x, z, yaw, y) => {
          const v = this.actors.spawnCar(kind, { x, z, yaw, y: Math.max(y - 0.6, Math.max(0, g.city.heightAt(x, z))) + 0.2 });
          if (v) { g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v }); r.hold(v); }
          return v;
        });
        if (craft) r.vars.craft = craft;
        cp.restore?.(r);
      } catch (e) { r.resuming = false; this.scriptError(e); return; }
      r.resuming = false;
      r.idx = cp.idx;
      this.hud.showBanner('pass', 'CHECKPOINT', `<span style="color:${c.color}">${d.title.toUpperCase()}</span>`, `<div class="sub" style="font-size:20px;opacity:.8">${cp.label.toUpperCase()}</div>`, 2);
      this.next();
      return;
    }
    for (const line of d.intro ?? []) this.bark(d.contact, line);
    this.hud.showBanner('pass', d.title.toUpperCase(), `<span style="color:${c.color}">${c.name}</span>`, '', 2.6, IS_STREAM ? '' : faceTag(d.contact, c.avatar, c.color));
    // short letterboxed intro beat: slow camera orbit, objectives held
    r.introT = 2.6;
    this.hud.letterbox(true);
    this.next();
  }

  private next() {
    const r = this.run!;
    r.cur?.end?.(r);
    r.idx++;
    if (r.idx >= r.steps.length) { this.pass(); return; }
    r.cur!.start?.(r);
    r.pinged = true;
    // instant steps (call/say) resolve on the next update
  }

  private scriptError(e: unknown) {
    this.game.errors.push('mission script: ' + String((e as Error)?.stack ?? e));
    this.fail('Mission error — sorry!');
  }

  private finish() {
    const r = this.run;
    if (!r) return;
    try { r.cur?.end?.(r); } catch { /* ignore */ }
    for (const fn of r.ends) { try { fn(); } catch { /* ignore */ } }
    this.actors.clear();
    const g = this.game as any;
    if (this.ourWaypoint && g.waypoint === this.ourWaypoint) g.waypoint = undefined; // passed, failed or given up
    this.ourWaypoint = null;
    if (this.laterWp && !g.waypoint) g.waypoint = this.laterWp;
    this.laterWp = null;
    this.leaveFirst.add(r.def.id);
    this.run = null;
    this.hud.setObjective(null, '', '');
    this.hud.pointAt(null);
    this.hud.abandon(0);
    this.hud.letterbox(false);
    this.lastObjText = '';
  }

  /** medal for a run: trials by score thresholds, story missions by par time + damage taken */
  private medalFor(r: MissionRun): number {
    const d = r.def, m = d.medals;
    if (m) {
      const v = Number(r.vars.score ?? (m.unit === 's' ? r.t : 0));
      const ok = (th: number) => (m.lower ? v <= th : v >= th);
      return ok(m.gold) ? 3 : ok(m.silver) ? 2 : ok(m.bronze) ? 1 : 0;
    }
    const par = d.par ?? PAR[d.id];
    const fast = par ? r.t <= par : true, ok = par ? r.t <= par * 1.4 : true;
    return fast && r.dmg < 25 ? 3 : ok && r.dmg < 70 ? 2 : 1;
  }

  pass() {
    const r = this.run!, d = r.def, g = this.game, pr = this.progress;
    const first = !pr.done.has(d.id), trial = d.kind === 'trial';
    const medal = this.medalFor(r);
    if (trial && medal === 0) {
      const m = d.medals!, v = Number(r.vars.score ?? r.t);
      this.fail(`${fmtScore(v, m.unit)} · bronze needs ${fmtScore(m.bronze, m.unit)}`);
      return;
    }
    const improved = pr.medal(d.id, medal);
    const base = trial ? Math.round(d.reward.cash * [0, 0.4, 0.7, 1][medal] * (improved || first ? 1 : 0.5))
      : first ? d.reward.cash : Math.round(d.reward.cash * 0.35);
    const respect = trial ? (improved ? Math.round(d.reward.respect * medal / 3) : 0) : first ? d.reward.respect : Math.round(d.reward.respect * 0.25);
    const time = r.t, par = d.par ?? PAR[d.id];
    const rows: [string, number][] = [['Payout', base]];
    if (!trial && par && time <= par) rows.push([`Under par (${fmtScore(par, 's')})`, Math.round(base * 0.15)]);
    if (!trial && r.dmg < 10) rows.push(['Untouched', Math.round(base * 0.1)]);
    for (const b of r.bonuses) rows.push(b);
    const cash = rows.reduce((s, x) => s + x[1], 0);
    this.finish();
    pr.done.add(d.id);
    this.mercy.done(d.id);
    pr.passes++;
    const best = pr.best[d.id];
    const score = trial && d.medals ? Number(r.vars.score ?? time) : time;
    const lower = trial && d.medals ? d.medals.lower : true;
    if (best === undefined || (lower ? score < best : score > best)) pr.best[d.id] = Math.round(score * 10) / 10;
    pr.save();
    g.bus.emit('cash', { amount: cash, reason: `mission: ${d.title}` });
    const rankUp = pr.addRespect(respect);
    let carLine = '';
    if (d.unlockCar && pr.unlockCar(d.unlockCar)) carLine = `<div class="sub" style="font-size:20px;color:#ffd45a">NEW IN YOUR GARAGE: ${d.unlockCar.toUpperCase()}</div>`;
    const rk = pr.rank();
    const table = `<table class="bd"><tr><td>TIME</td><td style="color:#fff">${fmtScore(time, 's')}</td></tr>${trial && d.medals && d.medals.unit !== 's' ? `<tr><td>SCORE</td><td style="color:#fff">${fmtScore(score, d.medals.unit)}</td></tr>` : ''}<tr><td>DAMAGE TAKEN</td><td style="color:${r.dmg < 25 ? '#7dff8a' : '#ff9a5a'}">${Math.round(r.dmg)}</td></tr>${rows.map(([l, v]) => `<tr><td>${l.toUpperCase()}</td><td>+$${v.toLocaleString()}</td></tr>`).join('')}</table>`;
    const medalHtml = `<div class="medal" style="background:${MEDAL_C[medal]}">${MEDAL[medal]}${improved && !first ? ' · NEW BEST' : ''}</div>`;
    const extra = `${table}${medalHtml}<div class="rank">${rankUp ? `RANK UP — ${rk.name.toUpperCase()}` : `${rk.name.toUpperCase()}${rk.next ? ` → ${rk.next.toUpperCase()}` : ''}`}</div><div class="rk"><i style="width:${rk.frac * 100}%"></i></div>${carLine}`;
    if (IS_PLAY) {
      // one short card: the money, and the best other news. The way to the next job follows (FirstSteps.ts)
      const news = carLine ? 'NEW CAR IN YOUR GARAGE' : rankUp ? `RANK UP: ${rk.name.toUpperCase()}` : `${MEDAL[medal]} MEDAL${improved && !first ? ' · NEW BEST' : ''}`;
      this.hud.showBanner('pass', trial ? 'CHALLENGE COMPLETE' : 'JOB DONE', `<span class="pay">+$${cash.toLocaleString()}</span>`, `<div class="news">${news}</div>`, 4.5);
    } else this.hud.showBanner('pass', trial ? 'CHALLENGE COMPLETE' : 'MISSION PASSED', `<span style="color:#7dff8a">+$${cash.toLocaleString()}</span><span style="color:#7dd8ff">+${respect} RESPECT</span>`, extra, 7);
    if (d.outro) this.bark(d.contact, d.outro);
    const newly = first ? this.available().filter((m) => m.requires?.includes(d.id)) : [];
    for (const m of newly.filter((x) => x.kind !== 'trial')) setTimeout(() => this.bark(m.contact, `New job: "${m.title}". ${m.blurb}`, true), 4500);
    const ch = newly.filter((x) => x.kind === 'trial');
    for (const k of new Set(ch.map((x) => x.contact))) {
      const mine = ch.filter((x) => x.contact === k);
      setTimeout(() => this.bark(k, `${mine.length} new challenge${mine.length > 1 ? 's' : ''} on your map: ${mine.map((x) => x.title).join(', ')}. Medals pay.`, true), 6500);
    }
    g.bus.emit('mission', { kind: 'pass', id: d.id, text: trial && d.medals ? `${MEDAL[medal] || 'DONE'} · ${fmtScore(score, d.medals.unit)}` : `+$${cash.toLocaleString()}` });
  }

  /** a beginner's way past a job that does not work out (Mercy.ts) */
  skip(d: MissionDef) {
    if (this.run || this.isDone(d.id)) return;
    const pr = this.progress, cash = skipPay(d.reward.cash);
    pr.done.add(d.id); this.mercy.done(d.id); pr.save();
    this.retryDef = null; this.retryCp = null;
    this.game.bus.emit('cash', { amount: cash, reason: `mission: ${d.title}` });
    this.hud.showBanner('pass', 'JOB SKIPPED', `<span class="pay">+$${cash.toLocaleString()}</span>`, '', 3);
    this.game.bus.emit('mission', { kind: 'pass', id: d.id, text: `+$${cash.toLocaleString()}` });
  }

  fail(reason: string) {
    const r = this.run;
    if (!r) return;
    this.finish();
    this.progress.fails++;
    this.mercy.failed(r.def);
    this.progress.save();
    this.retryDef = r.def;
    this.retryCp = r.cp && r.cp.idx > 1 ? r.cp : null;
    this.retryT = 15;
    this.retryQueued = false;
    const where = this.retryCp ? ` FROM <span style="color:#9fe3ff">${this.retryCp.label.toUpperCase()}</span>` : '';
    this.hud.showBanner('fail', r.def.kind === 'trial' ? 'FAILED' : 'MISSION FAILED', reason.toUpperCase(), `<div class="sub" style="font-size:22px;opacity:.85">${IS_TOUCH ? 'TAP' : 'PRESS <b style="color:#ffd45a">Y</b> TO'} ${r.def.kind === 'trial' && !IS_TOUCH ? 'QUICK-RETRY' : 'RETRY'}${where}</div>`, 5);
    this.game.bus.emit('mission', { kind: 'fail', id: r.def.id, text: reason });
  }

  /** Static-collider sweep over every trial course (content/courseKit.ts). Console: game.missions.checkCourses() */
  checkCourses() {
    const rows = checkAllCourses(this.game, this.defs);
    console.table(rows);
    return rows;
  }

  abandon() {
    if (!this.run) return;
    const d = this.run.def;
    this.finish();
    this.retryDef = d; this.retryCp = null; this.retryT = 15;
    this.hud.showBanner('fail', 'ABANDONED', d.title.toUpperCase(), `<div class="sub" style="font-size:22px;opacity:.85">${IS_TOUCH ? 'TAP' : 'PRESS <b style="color:#ffd45a">Y</b> TO'} RETRY</div>`, 3);
    this.game.bus.emit('mission', { kind: 'abandon', id: d.id });
  }

  private retry(d: MissionDef) {
    const g = this.game, p = g.player, cp = this.retryCp;
    this.retryCp = null;
    // leave any mission craft first so purge() can remove it (it keeps craft the player is aboard)
    if ((g as any).flying) dismount(g);
    this.actors.purge();
    g.wanted.clear();
    if (cp) { this.start(d, cp); return; }
    if (d.kind === 'trial') { this.play(d); return; } // quick retry: instant travel back to the trial start
    if (dist2(p.position, d.giver) > 40 || (g as any).swimming?.swimming) { // never start over in the water beside a pier
      if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
      p.teleport(clearSpot(g, d.giver.x, d.giver.z)); // on the pier or deck there, not under it
    }
    this.start(d);
  }

  // ------------------------------------------------------------------ per frame
  fixedUpdate(dt: number) { this.actors.fixedUpdate(dt); }

  update(dt: number) {
    const g = this.game;
    this.bot.update(dt);
    this.actors.update(dt);
    this.markers.update();
    this.people.update(dt);
    this.hud.update(dt);
    if (this.run) this.updateRun(dt);
    else { this.mercy.idle(dt, g); this.updateIdle(dt); }
    // retry window
    if (this.retryDef) {
      if (!g.dead) this.retryT -= dt / Math.max(0.05, g.timeScale); // the arrest or hospital screen does not eat the time
      if (g.input.pressed('KeyY') && !this.run) this.retryQueued = true;
      if (this.retryQueued && !g.dead) { const d = this.retryDef; this.retryDef = null; this.retry(d); }
      else if (this.retryT <= 0) this.retryDef = null;
    }
  }

  private updateRun(dt: number) {
    const r = this.run!, g = this.game;
    r.t += dt;
    // hold Backspace 1 s to abandon (ignored while the phone is open: Backspace = back there)
    const phoneOpen = (g as any).phone?.open;
    if (g.input.pressed('Backspace') && !phoneOpen) this.abandonArmed = true;
    if (this.abandonArmed && g.input.down('Backspace') && !phoneOpen) {
      this.abandonT += dt / Math.max(0.05, g.timeScale);
      this.hud.abandon(Math.min(1, this.abandonT));
      if (this.abandonT >= 1) { this.abandonT = 0; this.abandonArmed = false; this.abandon(); return; }
    } else { this.abandonT = 0; this.abandonArmed = false; this.hud.abandon(0); }
    if (g.dead) return;
    this.trackDamage(r);
    this.updateHolds(r);
    if (r.introT > 0) {
      r.introT -= dt / Math.max(0.05, g.timeScale);
      if (!(g as any).flying && !g.input.locked) { g.camYaw += dt * 0.55; g.camPitch += (0.32 - g.camPitch) * Math.min(1, dt * 2); }
      else if (!(g as any).flying && !IS_PLAY) g.camYaw += dt * 0.55; // a player keeps their own view: the turn left them facing a wall
      if (r.introT <= 0) this.hud.letterbox(false);
      this.drawRunHud(r);
      return;
    }
    let status: Status = false;
    try {
      for (const f of r.fails) if (f.pred()) { this.fail(f.reason); return; }
      status = r.cur ? r.cur.update(r, dt) : true;
    } catch (e) { this.scriptError(e); return; }
    if (typeof status === 'string') { this.fail(status); return; }
    if (status === true) {
      const wasText = r.cur && typeof r.cur.text === 'string' ? r.cur.text : '';
      this.next();
      if (!this.run) return;
      if (wasText) g.bus.emit('mission', { kind: 'objective', id: r.def.id, text: wasText });
    }
    if (!this.run) return;
    this.drawRunHud(r);
  }

  /** mission vehicles stay put (zero horizontal / angular velocity) until intro over + first throttle input, max 30 s */
  private updateHolds(r: MissionRun) {
    if (!r.holds.length) return;
    const inp = this.game.input;
    const go = r.introT <= 0 && (inp.down('KeyW') || inp.down('KeyS') || inp.down('ArrowUp') || inp.down('ArrowDown'));
    for (let i = r.holds.length - 1; i >= 0; i--) {
      const h = r.holds[i], v = h.v;
      if (!v || v.disposed || v.destroyed || go || (r.introT <= 0 && Math.abs(v.input?.throttle ?? 0) > 0.05) || r.t - h.t0 > 30) { r.holds.splice(i, 1); continue; }
      const lv = v.body.linvel();
      v.body.setLinvel({ x: 0, y: Math.min(lv.y, 0), z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  private trackDamage(r: MissionRun) {
    const g = this.game, hp = g.player.health;
    if (r.lastHp >= 0 && hp < r.lastHp) r.dmg += r.lastHp - hp;
    r.lastHp = hp;
    const c: any = playerPlane(g) ?? playerBoat(g) ?? g.player.vehicle;
    if (c && c === r.lastCraft && c.health < r.lastCraftHp) r.dmg += (r.lastCraftHp - c.health) * 0.5;
    r.lastCraft = c; r.lastCraftHp = c?.health ?? 0;
  }

  private drawRunHud(r: MissionRun) {
    const g = this.game, o = r.cur;
    const c = CONTACTS[r.def.contact];
    const text = o ? (typeof o.text === 'function' ? o.text() : o.text) : '';
    if (text) this.lastObjText = text;
    this.hud.setObjective((r.def.tag ?? r.def.title).toUpperCase(), c.color, r.introT > 0 ? (this.lastObjText || r.def.blurb) : this.lastObjText);
    this.hud.setTimer(o?.timeLeft?.() ?? null);
    this.hud.setMeter(o?.meter?.() ?? null);
    const t = o?.target?.() ?? null;
    this.hud.pointAt(t, '#ffd84a');
    if (t) {
      g.frameBlips.push({ x: t.x, z: t.z, color: '#ffd84a', job: true });
      // GPS: when the objective changes, route to a far static target
      if (IS_PLAY && this.ourWaypoint && (g as any).waypoint === this.ourWaypoint) { this.ourWaypoint.x = t.x; this.ourWaypoint.z = t.z; } // a moving target
      if (r.pinged && (!IS_PLAY || r.introT <= 0)) {
        r.pinged = false;
        const d = dist2(g.player.position, t);
        const wp = (g as any).waypoint;
        // road GPS is useless in the air / at sea: the edge arrow + climb hint guide instead
        const offRoad = !!(g as any).flying || (t.y !== undefined && t.y > 8);
        const far = IS_PLAY ? 60 : 400; // players get the line on the road for every way that is longer than a glance
        if (d > far && (IS_PLAY || r.t > 8) && !offRoad && (!wp || wp === this.ourWaypoint)) { this.ourWaypoint = { x: t.x, z: t.z, run: true } as Vec; (g as any).waypoint = this.ourWaypoint; }
        else if ((d <= far || offRoad) && wp && wp === this.ourWaypoint) { (g as any).waypoint = undefined; this.ourWaypoint = null; }
      }
    }
    for (const gm of this.actors.gunmen) if (gm.alive) g.frameBlips.push({ x: gm.position.x, z: gm.position.z, color: '#ff4040', job: true });
  }

  /** one-time phone introductions when a new contact's first job / challenge unlocks */
  private introduce() {
    const pr = this.progress;
    for (const k of Object.keys(INTROS) as ContactKey[]) {
      if (pr.met.includes(k) || !this.defs.some((d) => d.contact === k && this.unlocked(d))) continue;
      pr.met.push(k); pr.save();
      (INTROS[k] ?? []).forEach((line, i) => setTimeout(() => this.bark(k, line, pr.done.size > 0), 1500 + i * 4200));
    }
  }

  private clearGivers() { for (const id of this.giverMk.values()) this.markers.remove(id); this.giverMk.clear(); }

  private updateIdle(dt: number) {
    const g = this.game, p = g.player;
    // (re)build giver markers a couple of times a second
    this.refreshT -= dt;
    const avail = this.available();
    const rp = this.replayId ? this.defs.find((x) => x.id === this.replayId) : undefined;
    if (rp) avail.push(rp);
    if (this.refreshT <= 0) {
      this.refreshT = 0.5;
      this.introduce();
      if (IS_PLAY) { // the way to a job that is done or skipped by now; a place the player chose for itself stays
        const w = (g as any).waypoint as Vec | undefined, open = w ? this.jobAt(w) : null;
        if (w && open === false && w === this.jobWay) (g as any).waypoint = undefined;
        this.jobWay = open ? w! : null;
      }
      const ids = new Set(avail.map((d) => d.id));
      for (const [id, mk] of this.giverMk) if (!ids.has(id)) { this.markers.remove(mk); this.giverMk.delete(id); }
      for (const d of avail) if (!this.giverMk.has(d.id)) this.giverMk.set(d.id, d.kind === 'trial'
        ? this.markers.add(d.giver.x, d.giver.z, { color: TRIAL_C, height: 45, radius: 2.4, idle: true })
        : this.markers.add(d.giver.x, d.giver.z, { color: CONTACTS[d.contact].color, height: 110, radius: 3.2, idle: true }));
      for (const [id, mk] of this.giverMk) this.markers.idle(mk, id !== this.goal);
    }
    const here = this.here; here.length = 0; this.giverNear = false;
    for (const d of avail) {
      g.frameBlips.push({ x: d.giver.x, z: d.giver.z, color: d.kind === 'trial' ? TRIAL_C : CONTACTS[d.contact].color, job: d.kind !== 'trial' });
      const dd = dist2(p.position, d.giver), rad = p.vehicle ? 6.5 : 3.4;
      if (dd > rad + 6) this.leaveFirst.delete(d.id);
      if (dd < 8 && d.kind !== 'trial' && this.isOpen(d)) this.giverNear = true;
      if (dd < rad && !this.leaveFirst.has(d.id)) here.push(d);
    }
    const near: MissionDef | undefined = here.length > 1 ? orderOffers(here, this.goal, this.replayId, g.gfx.timeOfDay)[0] : here[0];
    if (!near || g.autopilot.active || g.dead || (g as any).flying) { this.offerT = 0; this.hud.offer(null); return; }
    const c = CONTACTS[near.contact], face = IS_STREAM || near.kind === 'trial' ? '' : faceTag(near.contact, c.avatar, c.color);
    if (near.id !== this.offerId) { this.offerId = near.id; this.offerT = 0; g.bus.emit('mission', { kind: 'offer', id: near.id }); }
    if (g.wanted.level > 0) { this.hud.offer(`${face}<span style="color:${c.color}">${c.name}</span> · ${near.title.toUpperCase()} — lose the cops first`, c.color, 0); return; }
    const hr = near.hours, h = g.gfx.timeOfDay;
    if (hr && !openAt(hr, h)) { this.hud.offer(`${face}<span style="color:${c.color}">${c.name}</span> · ${near.title.toUpperCase()} — open ${hr[0]}:00–${String(hr[1]).padStart(2, '0')}:00`, c.color, 0); return; }
    const still = p.vehicle ? Math.abs(p.vehicle.speed) < 4 : true;
    if (!still) { this.offerT = 0; this.hud.offer(`${face}<span style="color:${c.color}">${c.name}</span> · ${near.title.toUpperCase()} — hold still to accept`, c.color, 0); return; }
    this.offerT = 0;
    const who = near.kind === 'trial' ? (near.tag ?? 'CHALLENGE') : c.name, wait = waiting(here, h);
    if (offerOrLegacy(g, { id: 'mission-' + near.id, x: near.giver.x, y: 1, z: near.giver.z, r: p.vehicle ? 6.5 : 3.4, priority: 8, hold: 0.9, label: wait ? `${wait} · or now: ${near.title.toUpperCase()} — $${near.reward.cash.toLocaleString()}` : `${who} · ${near.title.toUpperCase()} — $${near.reward.cash.toLocaleString()} · ${near.blurb}`, act: () => this.start(near) })) this.start(near);
    // the next ones at the same spot: behind the "more" button
    if (IS_PLAY) for (let i = 1; i < here.length; i++) {
      const d = here[i]; if (!this.isOpen(d)) continue;
      let o = this.also.get(d);
      if (!o) this.also.set(d, (o = { id: 'mission-' + d.id, x: d.giver.x, y: 1, z: d.giver.z, r: 0, priority: 0, hold: 0.9, label: `${d.kind === 'trial' ? d.tag ?? 'CHALLENGE' : CONTACTS[d.contact].name} · ${d.title.toUpperCase()} — $${d.reward.cash.toLocaleString()} · ${d.blurb}`, act: () => this.start(d) }));
      o.r = p.vehicle ? 6.5 : 3.4; o.priority = 8 - i * 0.05;
      offerCompat(g, o);
    }
  }
}

export function fmtScore(v: number, unit: 's' | 'm' | 'pts'): string {
  if (unit === 's') return `${Math.floor(v / 60)}:${(v % 60).toFixed(1).padStart(4, '0')}`;
  return unit === 'm' ? `${v >= 100 ? Math.round(v) : v.toFixed(1)} m` : `${Math.round(v)} pts`;
}
