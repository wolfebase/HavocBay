import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../../core/Game';
import type { BotMode, Course, MissionDef } from '../types';
import { PAR } from '../content';
import { playerBoat, playerHeliCraft, playerPlane } from '../Craft';
import { RuralNav } from '../../ai/RuralNav';
import { HALF, PITCH } from '../../world/Layout';
import { CarPilot } from './CarPilot';
import { Getaway } from './Getaway';
import { FootPath, floorAt } from './FootPath';
import { Aim, Keys, chutePilot, footPilot, heliPilot, landPilot, landState, planePilot, type P } from './pilots';

/**
 * In-engine mission test bot: game.missions.autoplay(id, opts) / autoplayAll(filter) / list().
 * Plays through the real input path only (game.input.virtual keys, key taps / mouse clicks injected between frames,
 * camera yaw/pitch for aiming) — never teleports, never writes mission vars. Steering target each frame: the current
 * objective's target() → else the nearest live mission marker; car/boat legs follow the trial's course() polyline
 * (or a RuralNav road route when the target is far). Pilot by state: parachute, heli, plane, boat, car, shooter, foot;
 * MissionDef.bot hints (data) can force a pilot / speed / key tap per objective text.
 * Ends: mission pass / fail event, 'stuck' (no objective / distance / position progress for opts.stuckS = 20 s),
 * 'timeout' (opts.capMul × bronze or par). Idle cost: one null check per frame.
 */
export interface BotOpts { timeScale?: number; assist?: boolean; capMul?: number; stuckS?: number; verbose?: boolean }
export interface BotLog { t: number; step: number; text: string; pos: [number, number, number]; mode: string; /** target x, z, horizontal distance */ tgt?: [number, number, number] | null }
export interface BotResult {
  id: string; ok: boolean; result: 'pass' | 'fail' | 'stuck' | 'timeout' | 'error'; medal?: string; time: number; step: number;
  objective: string; failReason?: string; where?: [number, number, number]; log: BotLog[];
}
interface Cur {
  def: MissionDef; opts: BotOpts; resolve: (r: BotResult) => void; log: BotLog[]; course: Course | null; ci: number;
  waitStart: number; started: boolean; done: boolean; t: number; step: number; text: string; logT: number; logKey: string;
  stuckT: number; bestD: number; tgtPrev: P | null; anchor: [number, number]; frac: string; tapWhen: Set<number>;
  route: { pts: P[]; tx: number; tz: number; age: number; i: number } | null; freeT: number; fireT: number; keyT: number; cap: number;
  prevScale: number; prevLocked: boolean; mode: BotMode; roam: { x: number; z: number; t: number; fast?: boolean } | null; secs: string; borrow?: boolean;
}
const SHOOT = /shoot|take (them|out|down)|\bkill|eliminate|neutrali[sz]e|ambush|duck|swan|bandit|round|gunmen|guards|deal with/i;
const STOP = /park|stop|hold|deliver|pull up|tie up|set down|\bland\b|winch|beside|drop|step out|bring|beach/i;
const EXIT = /step (out|onto)|on foot|get out|leave the/i;
const BOARD = /get in|board|steal|\btake the (?!stairs)|helicopter|plane|boat|marlin|wavejet|kestrel|arrow|jet\b|truck|van\b|car\b|bike|granite|tractor|corvid|banshee/i;
const WAIT = /^(relax|hold still|docking|wait\b|handbrake)/i;
const LAND = /\bland(ing)?\b|touch ?down|set (her |it )?down/i; // not 'Landmark'
const CRAFT = /kestrel|arrow|plane|jet\b|helicopter|heli\b|boat|marlin|wavejet|skiff|yacht/i;
const AVOID = /avoid|sneak|stay clear|walk past|unseen|don't shoot|without being seen/i;
const SPEED = /hit (\d+)\s*km\/h/i;
const RAM = /\bram\b|smash|run (it|them) off|destroy|wreck/i;
const DESTROY = /destroy|wreck the|blow up/i;
const CHASE = /\bcatch|chase|after (him|her)/i;
const CAREFUL = /careful|line up|plank|stairs/i;
const TAIL = /\btail|follow|give (him|her|them) room|too close/i;
/** missions that punish attention: drive like a citizen */
const QUIET = /\bheat\b|\bstars?\b|no sirens|quiet|unseen|witness|clean wheels|without a scratch/i;
/** metres to keep behind somebody we follow (briefings say 15 to 60) */
const GAP = 28;
const re = (s: string) => new RegExp(s, 'i');
const fmt = (v: number) => Math.round(v * 10) / 10;

/** does the chord pos → pts[i] pass more than 1.5 m from any of pts[a..i-1]? */
function cutsCorner(pos: { x: number; z: number }, pts: { x: number; z: number }[], a: number, i: number): boolean {
  const ex = pts[i].x - pos.x, ez = pts[i].z - pos.z, L2 = ex * ex + ez * ez || 1;
  for (let j = a; j < i; j++) {
    const u = Math.max(0, Math.min(1, ((pts[j].x - pos.x) * ex + (pts[j].z - pos.z) * ez) / L2));
    if (Math.hypot(pos.x + ex * u - pts[j].x, pos.z + ez * u - pts[j].z) > 1.5) return true;
  }
  return false;
}

export class MissionBot {
  private c: Cur | null = null;
  private keys = new Keys();
  private held = new Set<string>();
  private ls = landState();
  private fs = landState();
  private aim = new Aim();
  private cp = new CarPilot();
  private fp = new FootPath();
  private quiet = false; private hereT = 0; private walkT = 0; private offT = 0; private grabT = 0; private jamT = 0; private jam = { x: 0, z: 0 }; private boxT = 0;
  /** the car we are after, how long we have been trying its door, and one that would not open */
  private pick: any = null; private doorT = 0; private shut: any = null;
  private aiming = false; private blindT = 0;
  /** on-foot line following: previous / current waypoint (a target jump > 1.5 m starts a new leg) */
  private lastTgt: P | null = null;
  /** target velocity (low-passed) for leading moving targets */
  private tv = { x: 0, z: 0 }; private tl0 = { x: 0, z: 0 }; private lead: { x: number; y?: number; z: number } = { x: 0, z: 0 };
  private fw = { px: NaN, pz: NaN, tx: NaN, tz: NaN };
  private fc = { x: 0, z: 0 };

  constructor(private g: Game, private m: any) {
    g.bus.on('mission', (e) => {
      const c = this.c;
      if (!c || c.done || e.id !== c.def.id) return;
      if (e.kind === 'start') c.started = true;
      else if (e.kind === 'pass') this.end('pass', undefined, e.text);
      else if (e.kind === 'fail') this.end('fail', e.text ?? 'failed');
      else if (e.kind === 'abandon') this.end('fail', 'abandoned');
    });
  }

  get busy() { return !!this.c; }

  list() { return (this.m.defs as MissionDef[]).map((d) => ({ id: d.id, title: d.title, kind: d.kind ?? 'story', contact: d.contact, giver: d.giver, unlocked: this.m.unlocked(d) as boolean,
    est: d.medals ? (d.medals.unit === 's' ? d.medals.bronze : 60) : d.par ?? PAR[d.id] ?? 200 /* s a normal run takes */ })); }

  /** waits (≤ 20 s) for a respawn / travel fade left by the previous run, then starts */
  async play(id: string, opts: BotOpts = {}): Promise<BotResult> {
    for (let i = 0; i < 80 && (this.g.dead || this.m.traveling); i++) await new Promise((ok) => setTimeout(ok, 250));
    if (this.g.dead) await new Promise((ok) => setTimeout(ok, 1500));
    return this.begin(id, opts);
  }
  private begin(id: string, opts: BotOpts): Promise<BotResult> {
    const def = (this.m.defs as MissionDef[]).find((d) => d.id === id);
    const fail = (why: string): BotResult => ({ id, ok: false, result: 'error', time: 0, step: -1, objective: '', failReason: why, log: [] });
    if (!def) return Promise.resolve(fail('no such mission'));
    if (this.c) return Promise.resolve(fail('bot busy'));
    const g = this.g;
    if (this.m.run) this.m.abandon();
    if (opts.assist) { g.wanted.clear(); g.player.health = Math.max(g.player.health, 100); }
    const md = def.medals, base = md && md.unit === 's' ? md.bronze : md ? 240 / (opts.capMul ?? 4) : def.par ?? PAR[def.id] ?? 200;
    let course: Course | null = null;
    try { course = def.course?.(g) ?? null; } catch { course = null; }
    return new Promise<BotResult>((resolve) => {
      this.c = {
        def, opts, resolve, log: [], course, ci: 0, waitStart: 0, started: false, done: false, t: 0, step: -1, text: '', logT: -99, logKey: '',
        stuckT: 0, bestD: 1e9, tgtPrev: null, anchor: [g.player.position.x, g.player.position.z], frac: '', tapWhen: new Set(),
        route: null, freeT: 0, fireT: 0, keyT: 0, cap: (opts.capMul ?? 4) * base + 30, prevScale: g.timeScale, prevLocked: g.input.locked, mode: 'foot', roam: null, secs: '',
      };
      if (opts.timeScale) g.timeScale = Math.max(0.25, Math.min(3, opts.timeScale));
      this.ls = landState(); this.fs = landState(); this.aim = new Aim(); this.fw.tx = NaN;
      this.cp.reset(); this.fp.reset(); this.hereT = this.walkT = this.offT = this.grabT = this.doorT = this.boxT = this.jamT = 0; this.shut = null; this.quiet = QUIET.test([def.blurb, ...(def.intro ?? [])].join(' '));
      this.m.play(def);
    });
  }

  async playAll(filter?: string | ((d: MissionDef) => boolean), opts: BotOpts = {}): Promise<BotResult[]> {
    const pick = typeof filter === 'function' ? filter : filter ? (d: MissionDef) => re(filter).test(d.id) : () => true;
    const out: BotResult[] = [];
    for (const d of (this.m.defs as MissionDef[]).filter(pick)) {
      out.push(await this.play(d.id, opts));
      await new Promise((ok) => setTimeout(ok, 2500)); // let the fail / pass banner and fades settle
    }
    console.table(out.map((r) => ({ id: r.id, result: r.result, medal: r.medal ?? '', time: r.time, step: r.step, objective: r.objective, why: r.failReason ?? '', where: r.where?.join(',') ?? '' })));
    return out;
  }

  // ------------------------------------------------------------------ per frame (Missions.update)
  update(dt: number) {
    const c = this.c;
    if (!c) return;
    const g = this.g, inp = g.input as any, r = this.m.run;
    inp.lastActivity = performance.now(); // keep the idle autopilot off
    inp.locked = true;                    // weapons only fire with pointer lock
    if (!r) {
      c.waitStart += dt / Math.max(0.05, g.timeScale);
      if (c.waitStart > (c.started ? 3 : 12)) this.end('error', c.started ? 'run vanished' : 'mission did not start (wanted? dead?)');
      return;
    }
    const pos = g.player.position;
    const o = r.cur, text: string = this.m.lastObjText ?? '';
    c.t = r.t; c.step = r.idx; c.text = text;
    this.logMaybe(text);
    if (r.t > c.cap) { this.end('timeout', `over ${Math.round(c.cap)} s`); return; }
    if (r.introT > 0 || g.dead) { this.sync(); return; }
    if (this.talking(dt) || this.dressing(dt)) { c.stuckT = 0; this.keys.clear(); this.sync(); return; }
    let tgt: P | null = null;
    try { tgt = (o?.target?.() as P | null) ?? null; } catch { tgt = null; }
    if (!tgt) tgt = this.nearestMarker();
    // 'take the Granite or the tractor': no (or a far) target → the nearest vehicle the text names
    if (!g.player.vehicle && BOARD.test(text) && !tgt) tgt = this.namedVehicle(text);
    // 'destroy the trucks' on foot: borrow the nearest other car to ram them with
    if (!g.player.vehicle && tgt && DESTROY.test(text)) { const v = this.otherCar(tgt); if (v) { tgt = v; c.borrow = true; } }
    // a long walk (> 90 m) with no on-foot rule: take the nearest car, like a player would
    else if ((this.walkT -= dt) <= 0 && !g.player.vehicle && tgt && (!BOARD.test(text) || Math.hypot(tgt.x - pos.x, tgt.z - pos.z) > 120) && !/on foot|sneak|climb|roof|catch|parcel/i.test(text) && !SHOOT.test(text) && Math.hypot(tgt.x - pos.x, tgt.z - pos.z) > 90 && Math.abs(pos.y - g.city.heightAt(pos.x, pos.z)) < 2) {
      const v = this.otherCar({ x: 1e9, z: 1e9 }); if (v && Math.hypot(v.x - pos.x, v.z - pos.z) < Math.max(60, Math.min(100, Math.hypot(tgt.x - pos.x, tgt.z - pos.z) * 0.35))) { tgt = v; c.borrow = true; } else c.borrow = false;
    } else c.borrow = false;
    // following something faster than a runner: take a car while it is still near
    this.grabT = !g.player.vehicle && tgt && TAIL.test(text) && Math.hypot(this.tv.x, this.tv.z) > 4.5 && Math.hypot(tgt.x - pos.x, tgt.z - pos.z) > 42 ? 5 : this.grabT - dt;
    if (this.grabT > 0 && !g.player.vehicle && tgt) { const v = this.otherCar(tgt); if (v && Math.hypot(v.x - pos.x, v.z - pos.z) < 22) { tgt = v; c.borrow = true; } }
    if (!tgt) for (const h of c.def.bot?.goals ?? []) if (re(h.when).test(text)) { tgt = { x: h.x, y: h.y, z: h.z }; break; }
    if (tgt && this.lastTgt && Math.hypot(tgt.x - this.tl0.x, tgt.z - this.tl0.z) < 30 && dt > 0) {
      const a = Math.min(1, dt * 2);
      this.tv.x += ((tgt.x - this.tl0.x) / dt - this.tv.x) * a; this.tv.z += ((tgt.z - this.tl0.z) / dt - this.tv.z) * a;
    } else { this.tv.x = 0; this.tv.z = 0; }
    if (tgt) { this.tl0.x = tgt.x; this.tl0.z = tgt.z; }
    this.lastTgt = tgt;
    if (c.borrow && c.stuckT > 7) this.shut = this.pick; // that car cannot be reached: another one, or walk
    const mode = this.pickMode(text, tgt);
    if (!tgt && mode === 'car' && SPEED.test(text)) tgt = this.speedGoal(); // 'hit 160 km/h': the longest straight grid road ahead
    if (!tgt && (mode === 'car' || mode === 'boat')) tgt = this.flee(mode, text) ? this.fleeGoal() : this.roam(dt); // e.g. 'lose the cops': keep moving
    c.mode = mode;
    this.progress(dt, text, tgt, mode);
    if (!this.c) return; // ended as stuck
    this.keys.clear();
    this.hintTaps(text);
    if (r.vars.green === true) this.tap('KeyE'); // timing bar (belowDeck.ts)
    try { this.drive(mode, text, tgt, dt); } catch (e) { this.end('error', 'bot: ' + String(e)); return; }
    this.sync();
  }

  /** a conversation: read each line for a moment, then Space (or the first answer), like a player */
  private readT = 0;
  private talking(dt: number): boolean {
    const d = (this.g as any).dialogue;
    if (!d?.playing) { this.readT = 0; return false; }
    if ((this.readT += dt) > 2.2) { this.readT = 0; const n = d.lines?.[d.index]?.choice?.length; if (!n || !d.lineComplete()) this.tap('Space'); else this.tap('Digit1'); }
    return true;
  }

  /** the changing room is open: ACCESSORIES tab, up to the last thing for the face that the wallet allows, wear it, close - by keys, like a player */
  private dressT = 0;
  private dressing(dt: number): boolean {
    const w = (this.g as any).wardrobe;
    if (!w?.isOpen) return false;
    if ((this.dressT += dt) < 0.35) return true;
    this.dressT = 0;
    const r = w.rows?.[w.sel];
    if (w.disguise > 0 || !/disguise|mask/i.test(this.c!.text)) document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backspace', bubbles: true }));
    else if (w.tab !== 1) this.tap('Tab');
    else if (r?.kind === 'acc' && r.slot === 'face' && (w.isOwned(r) || r.price <= this.g.player.cash)) this.tap('Enter');
    else this.tap('KeyW');
    return true;
  }

  private pickMode(text: string, tgt: P | null): BotMode {
    const g = this.g;
    for (const h of this.c!.def.bot?.mode ?? []) if (re(h.when).test(text)) return h.mode;
    if (WAIT.test(text)) return 'wait';
    const ps = (g as any).parachute?.state;
    if (ps === 'free' || ps === 'chute') return 'chute';
    if (playerHeliCraft(g)) return 'heli';
    if (playerPlane(g)) return 'plane';
    if (playerBoat(g)) return 'boat';
    if (g.player.vehicle) return 'car';
    if (SHOOT.test(text) && !AVOID.test(text) && this.shootTarget(90)) return 'shoot';
    void tgt;
    return 'foot';
  }

  private drive(mode: BotMode, text: string, tgt: P | null, dt: number) {
    const g = this.g, c = this.c!, k = this.keys, h = c.def.bot;
    const tail = TAIL.test(text), stopAt = tgt && (tail || STOP.test(text)) && !RAM.test(text) ? tgt : null;
    const timed = c.def.kind === 'trial' && c.def.medals?.unit === 's';
    let cruise = h?.cruise ?? (mode === 'boat' ? 18 : timed ? 30 : 18); // m/s; city story drives at ~65 km/h
    const kmh = SPEED.exec(text);
    if (kmh) cruise = +kmh[1] / 3.6 + 5;
    for (const s of h?.slow ?? []) if (re(s.when).test(text)) cruise = s.cruise;
    if (mode !== 'shoot') this.release();
    if (mode !== 'chute') c.freeT = 0;
    c.keyT -= dt; c.fireT -= dt;
    switch (mode) {
      case 'wait': if (g.player.vehicle || playerBoat(g)) k.hold('Space'); return;
      case 'car': case 'boat': {
        const v: any = mode === 'car' ? g.player.vehicle : playerBoat(g);
        if (!v || !tgt) { k.hold('Space'); return; }
        const yaw = mode === 'car' ? v.yaw : v.yaw, sp = v.speed as number, dT = Math.hypot(tgt.x - v.position.x, tgt.z - v.position.z);
        // leave the vehicle: the objective wants feet, or the thing to board is right here
        if (mode === 'car' && EXIT.test(text) && Math.abs(sp) >= 2) { k.hold('Space'); return; } // stop first, then get out
        if ((EXIT.test(text) || (mode === 'car' && BOARD.test(text) && !/drive|ram|chase|follow|tail|destroy|wreck/i.test(text) && dT < 18)) && Math.abs(sp) < 2) { this.tap('KeyF'); return; }
        if (mode === 'car' && (v.quaternion ? upsideDown(v) : false) && Math.abs(sp) < 1) { this.tap('KeyR'); return; }
        if (mode === 'boat' && this.ls.stuck > 2 && /stuck|R —/i.test(text)) this.tap('KeyR');
        // the last 35 m to a stop point: straight at it (shoulder / berth spots sit off the course centreline)
        // jump trials: flat out at the lip, nitro in the last 70 m
        if (mode === 'car' && /nitro/i.test(text)) { cruise = 45; if (dT < 70) k.hold('ShiftLeft'); }
        if (RAM.test(text) || CHASE.test(text)) cruise = Math.max(cruise, 32);
        if (cruise > 32 && c.course?.kind === mode && mode === 'car') cruise = Math.min(cruise, this.bend(c.course.pts, c.ci, Math.abs(sp)));
        // a stop point hidden behind a building → road route (not on jump runs: the ramp itself would 'block')
        this.carBlocked = mode === 'car' && !!stopAt && dT < 45 && this.blocked(v.position, tgt, dt, 'cb');
        this.straight = /nitro|boost/i.test(text);
        // ordinary road driving: lanes, traffic, people, bends (trials, ramming and top-speed runs keep the racing pilot)
        if (mode === 'car' && !c.course && !timed && !this.straight && !RAM.test(text) && c.def.kind !== 'trial' && (kmh || tgt !== c.roam)) {
          const flee = tgt === this.away.goal && !kmh;
          if (flee && this.away.park(g, k, v, dt)) { c.stuckT = 0; return; }
          const vt = Math.hypot(this.tv.x, this.tv.z), chase = CHASE.test(text);
          const other = /get in|steal|\btake the (?!stairs)/i.test(text) && !/drive|deliver|bring/i.test(text), feet = other || !/drive|deliver|park|vehicle|\bcar\b|garage|pull|bring/i.test(text); // goes on on foot: stop on the road before it
          // arrived, standing, and nothing happens: this one wants feet
          this.hereT = dT < 50 && Math.abs(sp) < 1.5 && !tail && !flee ? this.hereT + dt : 0; // (a door the road does not reach: walk the rest)
          this.boxT = Math.abs(sp) < 1.5 ? this.boxT + dt : 0; // (standing, not just driving a detour)
          this.jamT += dt; if (Math.hypot(v.position.x - this.jam.x, v.position.z - this.jam.z) > 6) { this.jamT = 0; this.jam.x = v.position.x; this.jam.z = v.position.z; } // (backing up and trying again on the same spot is boxed in too)
          if ((this.boxT > 9 || this.jamT > 16) && !kmh && !flee && !tail && !/drive|deliver|park|vehicle/i.test(text)) { this.walkT = 45; this.tap('KeyF'); return; } // hopelessly boxed in: go on foot
          if (this.hereT > 1 && feet && !kmh) { this.hereT = 0; this.tap('KeyF'); return; }
          if (this.cp.drive(g, k, v, tgt, { rush: flee, cruise: kmh ? 60 : flee ? this.away.cruise : chase ? 28 : this.quiet ? Math.min(cruise, 17) : h?.cruise ?? 21, stop: tail || chase || kmh || flee ? null : tgt, stopR: /keep your distance/i.test(text) ? 52 : other ? 70 : feet ? 34 : 5, gap: tail ? GAP : undefined, vt, hit: chase, dt, s: this.ls })) return;
        }
        const carrot = stopAt && dT < 35 && !this.carBlocked ? tgt : this.carrot(mode, v.position, sp, tgt);
        landPilot(k, v.position.x, v.position.z, yaw, sp, carrot, { cruise, stop: stopAt, stopR: tail ? 70 : 5, dt, s: this.ls, boat: mode === 'boat' });
        return;
      }
      case 'heli': { const hc = playerHeliCraft(g); if (hc && tgt) heliPilot(g, k, hc, tgt, { land: LAND.test(text), alt: h?.alt ?? 45 }); return; }
      case 'plane': {
        const pl: any = playerPlane(g);
        if (!pl) return;
        // no objective point (take-off, 'climb'): a point far down the runway heading, at cruise height
        const t = tgt ?? { x: pl.position.x + Math.sin(pl.yaw) * 1500, y: Math.max(80, pl.position.y), z: pl.position.z + Math.cos(pl.yaw) * 1500 };
        planePilot(g, k, pl, t, { land: LAND.test(text), alt: h?.alt ?? 70 });
        return;
      }
      case 'chute': {
        c.freeT += dt;
        if (!tgt) return;
        // moving targets (boats, trucks): aim where it will be when we touch down
        const p = g.player.position, vy = (g.player as any).velocity?.y ?? -5, ps = (g as any).parachute?.state;
        const agl = p.y - Math.max(-0.6, g.city.heightAt(p.x, p.z));
        const tl = Math.min(25, ps === 'chute' ? agl / Math.max(2.5, -vy) : agl / 40 + 18);
        this.lead.x = tgt.x + this.tv.x * tl; this.lead.z = tgt.z + this.tv.z * tl; this.lead.y = tgt.y;
        chutePilot(g, k, this.lead, { freeT: c.freeT, deploy: () => this.tap('Space') });
        return;
      }
      case 'shoot': this.shoot(tgt, dt); return;
      default: {
        if (!tgt) return;
        const p = g.player.position, d = Math.hypot(tgt.x - p.x, tgt.z - p.z);
        // planes / helis / boats board from beside the hull (wings keep you > 4 m from a plane's centre)
        if ((BOARD.test(text) && !DESTROY.test(text) || c.borrow) && d < (CRAFT.test(text) ? 7 : 3.4)) { this.tap('KeyF'); if (c.borrow && (this.doorT += dt) > 4) { this.shut = this.pick; this.doorT = 0; } }
        const key = /\b(?:press|tap)\s+([A-Z])\b/.exec(text)?.[1] ?? /\(([A-Z])\)/.exec(text)?.[1];
        // (the wardrobe opens in the changing room; E at the shop door boards the tour bus that stops there)
        if (key && d < (/wardrobe/i.test(text) ? 1.2 : /below deck|up to the pier/i.test(text) ? 1.8 : 5)) { this.tap('Key' + key); return; }
        if (!c.borrow && TAIL.test(text) && (Math.hypot(this.tv.x, this.tv.z) > 0.5 || d < GAP)) { // follow: hang back, run only to close a gap
          const far = d > GAP + 10, near = d < GAP - 9;
          if (!far && !near && d < GAP) { this.fs.stuck = 0; return; }
          if (near) { this.fc.x = p.x + (p.x - tgt.x); this.fc.z = p.z + (p.z - tgt.z); }
          footPilot(g, k, near ? this.fc : tgt, { stopR: 0.3, dt, s: this.fs, jump: () => this.tap('Space'), sprint: far, walk: !far, aim: near ? undefined : this.walkAim(tgt, d, dt) ?? tgt });
          return;
        }
        // rooftop lines: small waypoint radii (stop close), no sprinting onto planks / stairs, sprint when chasing
        footPilot(g, k, tgt, { stopR: 0.35, dt, s: this.fs, jump: () => this.tap('Space'), sprint: CHASE.test(text), walk: CAREFUL.test(text), aim: this.walkAim(tgt, d, dt) ?? this.footCarrot(tgt) });
      }
    }
  }

  /** fast courses: the speed that still lets us brake (7 m/s²) for every bend within reach */
  private bend(pts: { x: number; z: number }[], ci: number, sp: number): number {
    let cap = 99, d = 0;
    const far = 20 + (sp * sp) / 12;
    for (let i = Math.max(2, ci); i < pts.length - 2 && d < far; i++) {
      const a = pts[i - 2], b = pts[i], e = pts[i + 2], ax = b.x - a.x, az = b.z - a.z, bx = e.x - b.x, bz = e.z - b.z, L = (Math.hypot(ax, az) + Math.hypot(bx, bz)) / 2;
      const h = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
      if (h > 0.04) { const v2 = (9 * L) / h; cap = Math.min(cap, Math.sqrt(v2 + 14 * d)); }
      d += Math.hypot(pts[i + 1].x - b.x, pts[i + 1].z - b.z);
    }
    return Math.max(7, cap);
  }

  /** is the straight line from `from` toward t blocked by static geometry within 25 m? (hip-height ray, cached 0.4 s per key) */
  private bc: Record<string, { t: number; v: boolean }> = {};
  private carBlocked = false;
  private straight = false;
  private blocked(from: P, t: P, dt: number, key: string): boolean {
    const b = (this.bc[key] ??= { t: 0, v: false });
    b.t -= dt;
    if (b.t > 0) return b.v;
    b.t = 0.4;
    const dx = t.x - from.x, dz = t.z - from.z, d = Math.hypot(dx, dz) || 1;
    const hit = this.g.world.castRay(new RAPIER.Ray({ x: from.x, y: (from.y ?? 0) + 1.0, z: from.z }, { x: dx / d, y: 0, z: dz / d }), Math.min(25, d), true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, undefined, (this.g.player as any).collider);
    b.v = !!hit;
    return b.v;
  }

  /** story missions at street level: a walking route round what is in the way (far targets: along the roads); null = straight on */
  private walkAim(t: P, d: number, dt: number): P | null {
    const g = this.g, p = g.player.position;
    if (this.c!.def.kind === 'trial' || d < 1.6 || (p.y - floorAt(g, p.x, p.z) > 2 && !(t.y !== undefined && Math.abs(t.y - p.y) < 0.8)) || (t.y !== undefined && Math.abs(t.y - p.y) > 3)) return null;
    if (this.fp.short && d > 50 && !(this.offT > 0)) { this.offT = 25; this.fp.reset(); } else if (this.c!.stuckT > 6) this.offT = 25; else this.offT -= dt; // the road is shut: find a way round, not along it
    return this.fp.next(g, d > 50 && !(this.offT > 0) ? this.carrot('foot', p, 0, t) : t, dt);
  }

  /** pure pursuit along the leg previous waypoint → target (keeps the runner in a fire-escape lane / on a plank) */
  private footCarrot(t: P): P {
    const f = this.fw, p = this.g.player.position;
    if (!(Math.hypot(t.x - f.tx, t.z - f.tz) < 1.5)) { f.px = Number.isNaN(f.tx) ? p.x : f.tx; f.pz = Number.isNaN(f.tx) ? p.z : f.tz; }
    f.tx = t.x; f.tz = t.z;
    const ex = f.tx - f.px, ez = f.tz - f.pz, L = Math.hypot(ex, ez);
    if (L < 0.5 || L > 40) return t;
    const u = Math.max(0, Math.min(1, ((p.x - f.px) * ex + (p.z - f.pz) * ez) / (L * L) + 0.9 / L));
    this.fc.x = f.px + ex * u; this.fc.z = f.pz + ez * u;
    return this.fc;
  }

  // ------------------------------------------------------------------ shooting
  private shootTarget(range: number): any {
    const p = this.g.player.position;
    let best: any = null, bd = range;
    for (const t of this.m.targets?.list ?? []) {
      if (!t.alive || t.avoid) continue;
      const d = Math.hypot(t.position.x - p.x, t.position.z - p.z);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }
  private shoot(tgt: P | null, dt: number) {
    const g = this.g, c = this.c!, inp = g.input, W = (g as any).weapons;
    const t = this.shootTarget(90);
    if (!t) { if (tgt) footPilot(g, this.keys, tgt, { stopR: 1.2, dt, s: this.fs, jump: () => this.tap('Space') }); return; }
    if (W && W.current === 0 && c.keyT <= 0) {
      for (let i = 1; i < 5; i++) if ((W.ammo[i] ?? 0) + (W.reserve[i] ?? 0) > 0) { this.tap('Digit' + (i + 1)); break; }
      c.keyT = 1;
    }
    const p = g.player.position, d = Math.hypot(t.position.x - p.x, t.position.z - p.z);
    if (d > 60) { footPilot(g, this.keys, t.position, { stopR: 40, dt, s: this.fs, jump: () => this.tap('Space') }); return; }
    // a wall between us and the target: walk round it, do not shoot at the wall
    this.blindT = d > 2 && this.blocked(p, t.position, dt, 'shot') ? this.blindT + dt : 0;
    if (this.blindT > 1.5) { this.release(); footPilot(g, this.keys, t.position, { stopR: 1.2, dt, s: this.fs, jump: () => this.tap('Space'), aim: this.walkAim(t.position, d, dt) ?? t.position }); return; }
    inp.mouseDown[2] = true; this.aiming = true;
    // the camera can only look ~20° up: back away from rooftop shooters until they are in view
    if (Math.atan2(t.position.y + t.height * 0.55 - (p.y + 1.6), d) > 0.28) this.keys.hold('KeyS');
    const err = this.aim.step(g, t.position.x, t.position.y + t.height * 0.55, t.position.z);
    const ok = err < Math.max(0.012, Math.atan2(t.radius * 0.6, Math.max(1, d)));
    const auto = W?.spec?.auto;
    if (ok && auto) inp.mouseDown[0] = true;
    else { inp.mouseDown[0] = false; if (ok && c.fireT <= 0) { c.fireT = 0.2; queueMicrotask(() => { inp.mousePressed[0] = true; }); } }
  }
  private release() { if (this.aiming) { const inp = this.g.input; inp.mouseDown[2] = false; inp.mouseDown[0] = false; this.aiming = false; } }

  // ------------------------------------------------------------------ steering targets
  private otherCar(avoid: P): P | null {
    const p = this.g.player.position;
    let best: P | null = null, bd = 110;
    for (const v of this.g.vehicles as any[]) {
      // a car in traffic only when it has stopped right beside us (nobody runs after a moving one), and nothing with a siren
      if (v.destroyed || v === this.shut || (v.driver === 'ai' && (Math.abs(v.speed) > 2.5 || Math.hypot(v.position.x - p.x, v.position.z - p.z) > 16 || /police|ambulance|fire|bus|garbage/.test(v.kind))) || Math.hypot(v.position.x - avoid.x, v.position.z - avoid.z) < 6) continue;
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z) + (offRoad(v.position) ? 45 : 0); // a car on a lawn between posts gets nobody anywhere
      if (d < bd) { bd = d; best = v.position; this.pick = v; }
    }
    return best;
  }
  private namedVehicle(text: string): P | null {
    const p = this.g.player.position, low = text.toLowerCase();
    let best: P | null = null, bd = 80;
    for (const v of this.g.vehicles as any[]) {
      if (v.destroyed || v.driver === 'ai') continue;
      const name = String(v.spec?.name ?? '').toLowerCase().split(' ')[0], kind = String(v.kind ?? '').toLowerCase();
      if (!(name && low.includes(name)) && !(kind && low.includes(kind))) continue;
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z);
      if (d < bd) { bd = d; best = v.position; }
    }
    return best;
  }
  private nearestMarker(): P | null {
    const p = this.g.player.position, slots = (this.m.markers as any)?.slots as any[] | undefined;
    let best: P | null = null, bd = 1e12;
    for (const e of slots ?? []) {
      if (!e) continue;
      const f = e.follow ? e.follow() : null, x = f ? f.x : e.x, z = f ? f.z : e.z, y = f ? f.y : e.kind === 'ring' ? e.y : undefined;
      if ((e.follow && !f) || (f && f.y < -40)) continue; // a follow marker whose thing is gone parks at (0,0)
      const d = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (d < bd) { bd = d; best = { x, y, z }; }
    }
    return best;
  }
  /** car / boat: follow the course polyline toward the target, or a road route when the target is far */
  private carrot(mode: BotMode, pos: { x: number; z: number }, speed: number, tgt: P): P {
    const c = this.c!, L = mode === 'foot' ? 34 : 12 + Math.abs(speed) * 1.1;
    const co = c.course;
    if (co && co.kind === mode && co.pts.length > 1) {
      const pts = co.pts, n = pts.length;
      let bi = c.ci, bd = 1e12;
      for (let i = Math.max(0, c.ci - 3); i < Math.min(n, c.ci + 60); i++) { const d = (pts[i].x - pos.x) ** 2 + (pts[i].z - pos.z) ** 2; if (d < bd) { bd = d; bi = i; } }
      if (bd < 60 * 60) {
        c.ci = bi;
        let it = -1, td = 50 * 50;
        for (let i = bi; i < Math.min(n, bi + 500); i++) { const d = (pts[i].x - tgt.x) ** 2 + (pts[i].z - tgt.z) ** 2; if (d < td) { td = d; it = i; } }
        if (it > bi) {
          let acc = 0;
          for (let i = bi + 1; i <= it; i++) {
            acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
            // never cut a corner: the chord to the carrot must pass within 1.5 m of the polyline points it skips
            // (always at least 10 m ahead, so a car beside the line does not orbit the nearest point)
            if (acc > 10 && i > bi + 1 && cutsCorner(pos, pts, bi + 1, i)) return co.skip?.includes(i - 1) ? tgt : pts[i - 1];
            if (acc >= L || i === it) return co.skip?.includes(i) ? tgt : pts[i];
          }
        }
      }
    }
    if ((mode === 'car' && !this.straight && (Math.hypot(tgt.x - pos.x, tgt.z - pos.z) > 40 || this.carBlocked)) || (mode === 'foot' && Math.hypot(tgt.x - pos.x, tgt.z - pos.z) > 25)) {
      let rt = c.route;
      if (rt) rt.age += 1 / 60;
      if (!rt || Math.hypot(rt.tx - tgt.x, rt.tz - tgt.z) > 30 || rt.age > 8) {
        const pts = RuralNav.get()?.route(pos.x, pos.z, tgt.x, tgt.z) ?? null;
        rt = c.route = pts && pts.length > 1 ? { pts, tx: tgt.x, tz: tgt.z, age: 0, i: 0 } : null;
      }
      if (rt) {
        const pts = rt.pts;
        let bi = rt.i, bd = 1e12;
        for (let i = rt.i; i < Math.min(pts.length, rt.i + 40); i++) { const d = (pts[i].x - pos.x) ** 2 + (pts[i].z - pos.z) ** 2; if (d < bd) { bd = d; bi = i; } }
        rt.i = bi;
        let acc = 0;
        for (let i = bi + 1; i < pts.length; i++) { acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z); if (acc >= L) return pts[i]; }
      }
    }
    return tgt;
  }

  /** a far point straight along the grid road the car is on (the side with more room), kept until reached */
  private speedGoal(): P {
    const c = this.c!, v: any = this.g.player.vehicle, p = v.position, E = HALF * PITCH - 30;
    if (c.roam?.fast && Math.hypot(c.roam.x - p.x, c.roam.z - p.z) > 60) return c.roam;
    const alongX = Math.abs(Math.sin(v.yaw)) > Math.abs(Math.cos(v.yaw));
    const snap = (a: number) => Math.max(-E, Math.min(E, Math.round(a / PITCH) * PITCH));
    const far = (a: number, dir: number) => (Math.abs(dir * E - a) > 250 ? dir * E : -dir * E);
    c.roam = alongX ? { x: far(p.x, Math.sign(Math.sin(v.yaw)) || 1), z: snap(p.z), t: 60, fast: true } : { x: snap(p.x), z: far(p.z, Math.sign(Math.cos(v.yaw)) || 1), t: 60, fast: true };
    return c.roam;
  }

  /** getting away from the police by car: on roads, never over the hills */
  private flee(mode: BotMode, text: string): boolean { return mode === 'car' && /\b(?:cops|police)\b/i.test(text) && ((this.g as any).wanted?.level ?? 0) > 0; }
  /** where to drive to shake them off (Getaway) */
  private away = new Getaway();
  private fleeGoal(): P { return this.away.update(this.g, this.g.player.vehicle!); }

  /** no target (free roam): a point 500 m ahead of the craft, re-picked every 25 s or on arrival */
  private roam(dt: number): P {
    const c = this.c!, g = this.g, v: any = g.player.vehicle ?? playerBoat(g), p = v?.position ?? g.player.position;
    if (c.roam) c.roam.t -= dt;
    if (!c.roam || c.roam.t <= 0 || Math.hypot(c.roam.x - p.x, c.roam.z - p.z) < 40) {
      const yaw = (v?.yaw ?? 0) + (Math.random() - 0.5) * 1.2, cl = (a: number) => Math.max(-1300, Math.min(1300, a));
      c.roam = { x: cl(p.x + Math.sin(yaw) * 500), z: cl(p.z + Math.cos(yaw) * 500), t: 25 };
    }
    return c.roam;
  }

  // ------------------------------------------------------------------ progress, logging, ending
  private progress(dt: number, text: string, tgt: P | null, mode: BotMode) {
    const c = this.c!, p = this.g.player.position;
    const frac = (text.match(/\d+\s*\/\s*\d+/g) ?? []).join('|');
    let moved = false;
    if (c.step !== (c as any).lastStep || frac !== c.frac) { (c as any).lastStep = c.step; c.frac = frac; c.bestD = 1e9; moved = true; }
    if (!tgt) { const s = /(\d+)\s?s\b/.exec(text)?.[1] ?? ''; if (s !== c.secs) { c.secs = s; moved = true; } } // 'stay there 40 s': the clock is the progress
    if (tgt) {
      // a static waypoint chain advancing (fire-escape flights, rings) is progress; moving targets move < 1.5 m a frame
      if (c.tgtPrev && Math.hypot(tgt.x - c.tgtPrev.x, tgt.z - c.tgtPrev.z) > 1.5) { c.bestD = 1e9; moved = true; }
      c.tgtPrev = { x: tgt.x, z: tgt.z };
      const d = Math.hypot(tgt.x - p.x, tgt.z - p.z) + (tgt.y !== undefined ? Math.abs(tgt.y - p.y) * 0.5 : 0);
      if (d < c.bestD - 3) { c.bestD = d; moved = true; }
    }
    if (Math.hypot(p.x - c.anchor[0], p.z - c.anchor[1]) > (tgt ? 40 : 6)) { c.anchor = [p.x, p.z]; moved = true; } // tailing at a constant gap still travels
    if (moved || mode === 'wait' || (tgt && TAIL.test(text) && Math.hypot(tgt.x - p.x, tgt.z - p.z) < 55)) c.stuckT = 0; // (behind somebody who stands still: waiting is right)
    else c.stuckT += dt;
    const lim = (c.opts.stuckS ?? 20) * (mode === 'plane' ? 2.5 : 1); // a 180° turn in a plane takes longer than 20 s
    if (c.stuckT > lim) this.end('stuck', `no progress for ${Math.round(lim)} s (${mode})`);
  }
  private logMaybe(text: string) {
    const c = this.c!, p = this.g.player.position, key = `${c.step}|${text.split('·')[0].replace(/[\d.:]+/g, '#')}`;
    if (key === c.logKey && c.t - c.logT < 5) return;
    c.logKey = key; c.logT = c.t;
    const tg = this.lastTgt;
    c.log.push({ t: fmt(c.t), step: c.step, text, pos: [fmt(p.x), fmt(p.y), fmt(p.z)], mode: c.mode, tgt: tg ? [fmt(tg.x), fmt(tg.z), fmt(Math.hypot(tg.x - p.x, tg.z - p.z))] : null });
    if (c.log.length > 400) c.log.splice(0, 100);
    if (c.opts.verbose) console.log(`[bot ${c.def.id}] ${fmt(c.t)}s #${c.step} ${c.mode} ${text}`);
  }
  private hintTaps(text: string) {
    const c = this.c!;
    (c.def.bot?.taps ?? []).forEach((h, i) => {
      const on = re(h.when).test(text);
      if (on && !c.tapWhen.has(i)) { c.tapWhen.add(i); this.tap(h.key); } else if (!on) c.tapWhen.delete(i);
    });
  }
  /** a key press lands after this frame's Input.endFrame, so every system sees it next frame */
  private tap(code: string) {
    const c = this.c!;
    if (c.keyT > 0 && code === 'KeyF') return;
    if (code === 'KeyF') c.keyT = 1.5;
    const inp = this.g.input;
    queueMicrotask(() => inp.tap(code));
  }
  private sync() {
    const v = this.g.input.virtual;
    for (const k of this.held) if (!this.keys.set.has(k)) v.delete(k);
    for (const k of this.keys.set) v.add(k);
    this.held = new Set(this.keys.set);
  }
  private end(result: BotResult['result'], why?: string, passText?: string) {
    const c = this.c;
    if (!c || c.done) return;
    c.done = true;
    const g = this.g, p = g.player.position;
    this.keys.clear(); this.sync(); this.release();
    if ((g as any).wardrobe?.isOpen) document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backspace', bubbles: true })); // do not leave the player standing in the changing room
    (g.input as any).locked = c.prevLocked;
    g.timeScale = c.prevScale;
    this.c = null;
    if ((result === 'stuck' || result === 'timeout') && this.m.run) this.m.abandon();
    const medal = result === 'pass' ? (/^(GOLD|SILVER|BRONZE)/.exec(passText ?? '')?.[1] ?? ['', 'BRONZE', 'SILVER', 'GOLD'][this.m.progress?.medals?.[c.def.id] ?? 0] ?? '') : undefined;
    c.resolve({
      id: c.def.id, ok: result === 'pass', result, medal: medal || undefined, time: fmt(c.t), step: c.step, objective: c.text,
      failReason: result === 'pass' ? undefined : why, where: result === 'pass' ? undefined : [fmt(p.x), fmt(p.y), fmt(p.z)], log: c.log,
    });
  }
}

function offRoad(p: P): boolean {
  const a = Math.abs(p.x - Math.round(p.x / PITCH) * PITCH), b = Math.abs(p.z - Math.round(p.z / PITCH) * PITCH);
  return Math.min(a, b) > 8.6 && !RuralNav.get()?.nearest(p.x, p.z, 9);
}
function upsideDown(v: any): boolean { const q = v.quaternion; return 1 - 2 * (q.x * q.x + q.z * q.z) < 0.2; }
