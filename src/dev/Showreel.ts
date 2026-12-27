import * as THREE from 'three';
import { fixSpot, reanchor } from './SpotFix';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { RUNWAY } from '../world/Layout';
import { seaDepth, bestYaw } from '../entities/Boat';
import { clearance } from '../ai/Helicopter';
import { RuralNav } from '../ai/RuralNav';
import { StreamTests } from './StreamTests';
import { FRAME_X, FRAME_Y, SpotFramer, type View } from './SpotFraming';
import { StillCut } from './StillCut';
import { FlightPilot } from './FlightPilot';
import { leaveRide } from './DemoDrive';
import { saveHighlight } from './Highlights';
import { litRoad } from './NightRoads';
import { StreamShow } from './StreamShow';
import { bestPlaces, markShown, refreshPlaces, worth } from './ShowPlaces';

type Kind = 'flight' | 'skydive' | 'heli' | 'boat' | 'night' | 'mountain' | 'island' | 'skyline' | 'spot' | 'showcase' | 'bay' | 'blimp' | 'test' | 'action';
const ORDER: Kind[] = ['flight', 'island', 'showcase', 'heli', 'boat', 'night', 'showcase', 'blimp', 'skyline', 'showcase', 'mountain', 'skydive'];
export interface Spot { path?: { eye: [number, number, number]; to: [number, number, number] }; x: number; y: number; z: number; tod?: number; text: string; title?: string; replays?: number; tries?: number; yaw?: number; look?: [number, number, number]; local?: boolean; follow?: string; dur?: number; pass?: number; replay?: boolean; sys?: string; test?: boolean; mission?: boolean; at?: number }
/** the pier, looking out to the fireworks barge at (320, 700); also where the on-air test of game.fireworks stands */
const FIREWORKS: Spot = { x: 262, y: 2, z: 530, tod: 22.02, look: [312, 52, 700], path: { eye: [345, 10, 588], to: [296, 22, 580] }, text: 'FIREWORKS FINALE OVER THE BAY', title: 'LIVE OVER HAVOC BAY', sys: 'fireworks', replays: 0, dur: 24 };
/** openings after a page load: a moving aerial, never the player standing still. `eye` -> `to` around `look` */
const OPENINGS: Spot[] = [
  { x: 150, y: 1.3, z: 560, look: [0, 75, -60], path: { eye: [250, 48, 600], to: [120, 88, 400] }, text: '', replays: 0, dur: 11 },
  { x: 262, y: 2, z: 530, look: [262, 24, 640], path: { eye: [400, 34, 500], to: [190, 46, 470] }, text: '', replays: 0, dur: 11 },
  { x: 0, y: 1.3, z: 205, look: [0, 90, -20], path: { eye: [-230, 120, 260], to: [40, 150, 300] }, text: '', replays: 0, dur: 11 },
];
const LIMIT: Record<Kind, number> = { flight: 140, skydive: 60, heli: 90, boat: 70, night: 60, mountain: 80, island: 85, skyline: 135, spot: 40, showcase: 40, bay: 50, blimp: 40, test: 40, action: 60 };
/** island segment start: on the Fortuna Bridge deck, heading south over the water (the world's mouth blocker used to stop cars near z=503) */
export const ISLAND_START_Z = 560;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = THREE.MathUtils.clamp;

/**
 * Showreel: while the autopilot demo is driving, every ~70-100 s run one scripted segment (flight -> skydive, helicopter orbit,
 * speedboat run, plain skydive) driven through the same virtual key set / public craft APIs a player would use, then put the
 * player back on a sidewalk so the driving autopilot resumes. Any real key / mouse input cancels it on the spot (nothing is torn
 * down: if the user is airborne in a plane they simply keep flying it). On exception or timeout the player is teleported to a
 * safe sidewalk. `game.showreel.play('flight'|'skydive'|'heli'|'boat')`, `game.showreel.enabled`.
 * Night segment: saves time of day + weather, sets 21:30 (rain 1 time in 3), cruises Neon Strip with a low orbiting camera for 45 s, restores.
 */
export class Showreel implements System {
  enabled = true;
  running: Kind | null = null;
  private idx = 0;
  private driveT = 0;
  private nextAt = 40;
  private t = 0;
  private phase = '';
  private pt = 0;
  private manual = false;
  private cut: { t: number; fn: () => void } | null = null;
  private fade: HTMLDivElement;
  still!: StillCut;
  /** the stream show (StreamShow.ts): decides what comes next. null = the old reel (?show=0, or not the stream page) */
  show: StreamShow | null = null;
  /** its last state when it gave up */ lastShow: object | null = null;
  get act() { return this.show?.act; }
  /** main.ts: a page reload waits for the end of the running scene */
  atBreak(ms: number): Promise<void> { return this.show && this.running ? this.show.atBreak(ms) : Promise.resolve(); }
  readonly fireworks = FIREWORKS;
  private readonly pilot: FlightPilot;
  private wps: THREE.Vector2[] = [];
  private wi = 0;
  private cruiseT = 0;
  private bailed = false;
  private lm = new THREE.Vector3();
  private boatDir = 1;
  private agT = 0; private flT = 0; private recover = false; private arcT = 0;
  private saved: { tod: number; wx: string; camDist: number } | null = null;
  private flightTop = 235;
  // ---- spotlight / stream hygiene state
  private spotQ: Spot[] = [];
  /** ships whose code this page does not hold yet (it reloads every ~25 min): shown after the next reload, not as an empty street */
  private later: Spot[] = []; private laterT = 3;
  private replayQ: { spot: Spot; due: number }[] = [];
  private cur: Spot | null = null;
  private feedLocal: { at: number; text: string; show: Spot }[] = [];
  private seen = new Set<string>();
  private loadAt = Date.now(); private newestAt = Date.now(); private pollT = 2;
  private showIdx = 0; private shotIdx = 0;
  private yieldT = -1; private lastCutAt = -99; private lastCutReason = 'boot'; private shotSince = 0;
  private stuckT = 0; private returnTo: THREE.Vector3 | null = null;
  private todAnim: { from: number; to: number; t: number; dur: number } | null = null;
  private caption: HTMLDivElement;
  private _d = new THREE.Vector3();
  /** picks and proves the spotlight camera behind the black cut (src/dev/SpotFraming.ts) */
  readonly framer: SpotFramer;
  private shown = false; // the spot's fireworks were lit / its still was saved
  private refit = false; private refitT = 1;
  private prep: { onAir: () => void } | null = null; private framed = false; private track = ''; private trackOff = new THREE.Vector3();
  private montage: Spot[] = []; private montIdx = 0; private batch: { done: number; total: number } | null = null; private fwDone = false;
  private bootHold = 0; private bootShotDone = false; private lastBayAt = -999; private darkT = 0; private footT = 0; private saveT = 3; private spotWait = 0; private orphanT = 0;
  private static KEY = 'havoc.showreel.v1';
  private cam: { on: boolean; shot: number; t: number; eye: THREE.Vector3; pos: THREE.Vector3; yaw: number; pitch: number; fov: number; rise: number; fwd: number; look: THREE.Vector3; hasLook: boolean; follow: string; stand: boolean; dur: number; up: number; lastS: THREE.Vector3; hdg: number; fp: THREE.Vector3 } = { look: new THREE.Vector3(), hasLook: false, follow: '', stand: false, dur: 14, up: 0, lastS: new THREE.Vector3(), hdg: 0, fp: new THREE.Vector3(), on: false, shot: 0, t: 0, eye: new THREE.Vector3(), pos: new THREE.Vector3(), yaw: 0, pitch: 0, fov: 62, rise: 0, fwd: 0 };
  private sky = false; private orbR = 95; private orbY: number | null = null; private orbT = 42;

  constructor(private game: Game) {
    (game as any).showreel = this;
    this.framer = new SpotFramer(game);
    this.pilot = new FlightPilot(game);
    this.fade = document.createElement('div'); this.fade.className = 'show-on';
    this.fade.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:60;transition:opacity .25s ease;';
    document.body.appendChild(this.fade);
    this.still = new StillCut(game, this.fade, () => this.cancel());
    { const Q = new URLSearchParams(location.search); if (Q.has('auto') && Q.get('show') !== '0' && Q.get('showreel') !== '0') { try { this.show = new StreamShow(game, this); } catch (e) { console.warn('[show] off', e); } } }
    if (/[?&]auto/.test(location.search) && window.top === window) { // inside public/stream.html its cover hides the boot
      // stream-safe boot: start black, fade in 600 ms after the first rendered frames
      this.fade.style.transition = 'none'; this.fade.style.opacity = '1'; this.bootHold = 3;
      setTimeout(() => { if (this.bootHold > 0) { this.bootHold = 0; this.fade.style.transition = 'opacity .6s ease'; this.fade.style.opacity = '0'; } }, 6000);
    }
    this.restore();
    try { new StreamTests(game); } catch (e) { console.warn('stream tests failed to start', e); }
    this.caption = document.createElement('div');
    this.caption.style.cssText = 'position:fixed;left:50%;bottom:9%;max-width:min(1100px,86vw);z-index:55;pointer-events:none;opacity:0;transform:translate(-50%,28px);transition:opacity .55s ease,transform .55s cubic-bezier(.2,.8,.2,1);font-family:Rajdhani,"Segoe UI",Arial,sans-serif;text-align:center;padding:16px 36px 14px;background:linear-gradient(180deg,rgba(6,10,24,.55),rgba(6,10,24,.86));border-radius:6px;text-shadow:0 2px 8px #000;';
    const st = document.createElement('style');
    st.textContent = 'body.spotlight #minimap,body.spotlight #mapwrap,body.spotlight #map-district,body.spotlight #chips,body.spotlight #daily-header,body.spotlight #unique-jumps-counter,body.spotlight #weapon-hud,body.spotlight #stunts,body.spotlight #stunts-hidden-chip{opacity:0!important;visibility:hidden!important;transition:opacity .4s ease}';
    document.head.appendChild(st);
    document.body.appendChild(this.caption);
    // free camera for spotlights: take over just before the renderer/Gfx update uses it (Game.updateCamera has already run)
    const gfx = game.gfx as any, orig = gfx.update.bind(gfx);
    gfx.update = (dt: number, tgt: THREE.Vector3) => { if (this.cam.on) { try { this.camStep(dt); } catch (e) { console.warn('spot cam', e); this.cam.on = false; } }
      else if (this.show?.film.on) { try { this.show.figures(dt); this.show.picture(dt / Math.max(0.05, this.game.timeScale)); } catch (e) { console.warn('film cam', e); this.show.rep.stop(); this.show.film.stop(); } }
      else if (this.show && this.running === 'test' && this.cur?.mission && this.phase !== 'cut') { try { this.show.mission.step(dt); } catch (e) { console.warn('mission view', e); } }
      if (this.show && (this.cam.on || this.show.film.on)) { try { this.show.watch(dt / Math.max(0.05, this.game.timeScale)); } catch (e) { console.warn('view guard', e); } }
      const t = performance.now(); try { return orig(dt, tgt); } finally { this.show?.cost.add('gfxUpdate', t); } };
    // new local ships: UI lane emits localShip; we also poll the dev feed as a fallback
    try { (game.bus as any).on('localShip', (it: any) => this.ingest([{ kind: 'ship', by: 'local', at: Date.now(), ...it }], true)); } catch { /* ignore */ }
  }

  // ------------------------------------------------------------------ public spotlight API
  /** queue a 14 s cinematic spotlight at a standing position (optionally at a given time of day) with a caption card */
  spotlight(s: { x: number; y: number; z: number; tod?: number; text: string; title?: string; yaw?: number; look?: [number, number, number]; local?: boolean; follow?: string; dur?: number }) {
    this.spotQ.push({ ...s, replays: 0 });
  }

  debug() {
    const g = this.game as any;
    const fl = g.planes?.flying ? 'plane' : g.playerHeli?.flying ? 'heli' : g.boats?.active ? 'boat' : 'drive';
    const shot = this.running === 'test' ? 'test' : this.running === 'spot' ? (this.cur?.title?.startsWith('LIVE OVER') ? 'bay' : 'spot') : (this.running ?? fl);
    return { show: this.show?.debug() ?? this.lastShow, shot, running: this.running, phase: this.phase, since: +(g.time - this.shotSince).toFixed(1), queue: this.spotQ.length, framing: this.framer.last, spotlights: { queued: this.spotQ.length, replays: this.replayQ.length, known: this.feedLocal.length, cur: this.cur?.text ?? null }, lastCutReason: this.lastCutReason };
  }

  // ------------------------------------------------------------------ persistence across Vite reloads (sessionStorage)
  private persist() {
    try {
      const g = this.game as any;
      sessionStorage.setItem(Showreel.KEY, JSON.stringify({ idx: this.idx, showIdx: this.showIdx, shotIdx: this.shotIdx, loadAt: this.loadAt, newestAt: this.newestAt,
        spotQ: this.spotQ, later: this.later, replayQ: this.replayQ.map((r) => ({ spot: r.spot, rem: Math.max(0, r.due - g.time) })), feed: this.feedLocal, seen: [...this.seen].slice(-120), lastBay: g.time - this.lastBayAt, show: this.show?.save() }));
    } catch { /* ignore */ }
  }
  private restore() {
    try {
      const d = JSON.parse(sessionStorage.getItem(Showreel.KEY) ?? 'null');
      if (!d) return;
      this.idx = d.idx | 0; this.showIdx = d.showIdx | 0; this.shotIdx = d.shotIdx | 0;
      if (typeof d.loadAt === 'number') this.loadAt = d.loadAt;
      if (typeof d.newestAt === 'number') this.newestAt = d.newestAt;
      this.spotQ = Array.isArray(d.spotQ) ? d.spotQ : [];
      this.later = Array.isArray(d.later) ? d.later : [];
      this.replayQ = Array.isArray(d.replayQ) ? d.replayQ.map((r: any) => ({ spot: r.spot, due: (r.rem ?? 180) })) : [];
      this.feedLocal = Array.isArray(d.feed) ? d.feed : [];
      this.seen = new Set(Array.isArray(d.seen) ? d.seen : []);
      this.lastBayAt = -(d.lastBay ?? 999); this.show?.load(d.show);
    } catch { /* ignore */ }
  }

  // ------------------------------------------------------------------ light rules (stream must never be a dark frame)
  private dark(): boolean { const t = (this.game as any).gfx.timeOfDay; return t >= 19.5 || t < 6.5; }
  /** a night frame here has light in it: downtown / neon within 120 m, the pier fair, or Club Marea */
  private lit(x: number, z: number): boolean {
    const c = this.game.city as any;
    for (const [dx, dz] of [[0, 0], [120, 0], [-120, 0], [0, 120], [0, -120]]) { const k = c.districtAt?.(x + dx, z + dz)?.key; if (k === 'downtown' || k === 'neon') return true; }
    if (Math.abs(x - 150) < 150 && z > 520 && z < 800) return true;
    return Math.hypot(x + 134, z - 1918) < 150 || litRoad(this.game, x, z); // or a country road with its own street lamps
  }

  private ingest(items: any[], fromBus = false) {
    for (const it of items) {
      if (!it || it.kind !== 'ship' || it.by !== 'local') continue;
      const sh = it.show ? fixSpot(it.show) : it.show;
      if (!sh || typeof sh.x !== 'number' || typeof sh.z !== 'number') continue;
      const at = typeof it.at === 'number' ? it.at : Date.now();
      const key = `${at}|${it.text}`;
      const spot: Spot = { x: sh.x, y: typeof sh.y === 'number' ? sh.y : 0.3, z: sh.z, tod: typeof sh.tod === 'number' ? sh.tod : undefined, text: String(it.text ?? ''), replays: 1, local: true, sys: typeof sh.sys === 'string' ? sh.sys : typeof it.sys === 'string' ? it.sys : undefined, follow: typeof sh.follow === 'string' ? sh.follow : undefined, pass: typeof it.pass === 'number' ? it.pass : undefined, yaw: typeof sh.yaw === 'number' ? sh.yaw : undefined, look: Array.isArray(sh.look) && sh.look.length >= 3 && sh.look.every((n: any) => typeof n === 'number') ? [sh.look[0], sh.look[1], sh.look[2]] : undefined };
      if (!this.feedLocal.some((f) => f.at === at && f.text === spot.text)) { this.feedLocal.push({ at, text: spot.text, show: spot }); this.feedLocal.sort((a, b) => b.at - a.at); if (this.feedLocal.length > 24) this.feedLocal.length = 24; }
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      if (at > this.loadAt) { spot.at = at; (this.game as any).streamTests?.noteShip?.(spot); if (!worth(this.game, spot)) continue; /* open country: its on-air test only */ if (this.built(spot)) this.spotQ.push(spot); else { this.later.unshift(spot); if (this.later.length > 4) this.later.length = 4; } this.newestAt = Math.max(this.newestAt, at); }
    }
  }

  /** the featured system exists in this page (or waits in the stream policy, which then builds it) */
  private built(s: Spot): boolean { const g = this.game as any; return !s.sys || !!g[s.sys] || !!g.named?.get?.(s.sys) || !!g.streamPolicy?.want?.(s.sys); }

  private poll(dt: number) {
    if (this.later.length && (this.game as any).started && (this.laterT -= dt) <= 0) { // after a reload: the held-back ships are in the code now
      this.laterT = 60;
      for (let i = this.later.length - 1; i >= 0; i--) if (this.built(this.later[i])) this.spotQ.push(...this.later.splice(i, 1));
    }
    if ((this.pollT -= dt) > 0) return;
    this.pollT = 5; refreshPlaces();
    try { fetch('/__devfeed', { cache: 'no-store' }).then((r) => r.json()).then((d) => { const b = d?.loop?.batch; if (b && typeof b.done === 'number' && typeof b.total === 'number') this.batch = { done: b.done, total: b.total }; this.ingest(d?.items ?? []); }).catch(() => {}); } catch { /* ignore */ }
  }

  // ------------------------------------------------------------------ time of day easing
  private todTo(to: number, dur = 2) { this.todAnim = { from: (this.game as any).gfx.timeOfDay, to, t: 0, dur }; }
  private todStep(dt: number) {
    const a = this.todAnim; if (!a) return;
    a.t += dt;
    const k = clamp(a.t / a.dur, 0, 1), e = k * k * (3 - 2 * k), d = ((a.to - a.from + 36) % 24) - 12;
    (this.game as any).gfx.timeOfDay = (a.from + d * e + 24) % 24;
    if (k >= 1) this.todAnim = null;
  }

  // ------------------------------------------------------------------ spotlight camera
  private ray(o: THREE.Vector3, d: THREE.Vector3, len: number): number {
    const w = this.game.world;
    const hit = w.castRay(new RAPIER.Ray({ x: o.x, y: o.y, z: o.z }, { x: d.x, y: d.y, z: d.z }), len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); });
    return hit ? hit.timeOfImpact : len;
  }

  /** moving subject lookup: game.<name> -> .group.position / .mesh.position / .position (tries a few spellings) */
  private resolveFollow(name?: string): THREE.Vector3 | null {
    if (!name) return null;
    const g = this.game as any, cands = [name, name + 's', name.replace(/s$/, ''), name.charAt(0).toUpperCase() + name.slice(1)];
    for (const k of cands) {
      const o = g[k]; if (!o) continue;
      const p = o.group?.position ?? o.mesh?.position ?? o.position;
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) return p;
    }
    return null;
  }
  private followFor(s: Spot): string {
    const KW: [RegExp, string[]][] = [[/blimp|airship/i, ['blimp']], [/ufo|saucer/i, ['ufo']], [/balloon/i, ['balloons']], [/\bbirds?\b|gull|pigeon|flock/i, ['birds']], [/parade|float/i, ['parade']], [/skywrit/i, ['skywriter']], [/whale|dolphin/i, ['seaLife', 'dolphins', 'whale']]];
    if (s.follow) return s.follow;
    if (s.look) return '';
    for (const [re, names] of KW) if (re.test(s.text)) for (const n of names) if (this.resolveFollow(n)) return n;
    return '';
  }

  private camBegin(s: Spot) {
    const c = this.cam, d = new THREE.Vector3();
    // subject closer than 60 m to the standing spot (UFO beam, ...): back the camera off to ~90 m on the spot's side of the subject
    c.stand = false;
    const fn0 = this.followFor(s), fp0 = fn0 ? this.resolveFollow(fn0) : null;
    if (fp0 && Math.hypot(s.x - fp0.x, s.z - fp0.z) < 60) {
      let dx = s.x - fp0.x, dz = s.z - fp0.z; const l = Math.hypot(dx, dz);
      if (l < 1) { dx = 0; dz = 1; } else { dx /= l; dz /= l; }
      const px = fp0.x + dx * 90, pz = fp0.z + dz * 90;
      c.stand = true; c.eye.set(px, this.game.city.heightAt(px, pz) + 1.7, pz);
    } else c.eye.set(s.x, s.y + 1.7, s.z);
    // eye buried in geometry? lift until six short axis rays are all clear
    for (let k = 0; k < 14; k++) {
      let bad = false;
      for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (this.ray(c.eye, d.set(x, y, z), 0.45) < 0.4) { bad = true; break; }
      if (!bad) break;
      c.eye.y += 1;
    }
    // face the most open direction
    let best = 0, bl = -1;
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2, l = this.ray(c.eye, d.set(Math.sin(a), 0, Math.cos(a)), 120); if (l > bl) { bl = l; best = a; } }
    c.hasLook = false; c.up = 0; c.dur = s.dur ?? 14; c.follow = this.followFor(s);
    if (c.follow) { const fp = this.resolveFollow(c.follow); if (fp) { c.lastS.copy(fp); c.hdg = Math.atan2(-fp.z, fp.x); } else { c.up = 0.3; c.follow = ''; } }
    if (s.look) { c.look.set(s.look[0], s.look[1], s.look[2]); c.hasLook = true; best = Math.atan2(c.look.x - c.eye.x, c.look.z - c.eye.z); }
    else if (typeof s.yaw === 'number') best = s.yaw;
    c.yaw = best; c.pitch = 0.05; c.fov = 62; c.t = 0; c.shot = this.shotIdx++ % 3; c.pos.copy(c.eye);
    c.rise = Math.max(0, Math.min(9, this.ray(c.eye, d.set(0, 1, 0), 10) - 0.8));
    c.fwd = Math.max(0, Math.min(8, this.ray(c.eye, d.set(Math.sin(best), 0, Math.cos(best)), 9) - 1.2));
    if (s.path) { c.eye.set(...s.path.eye); c.pos.copy(c.eye); }
    c.on = true;
  }

  /** hold the black cut until the framer has a proven view of this spot, then go on air */
  private frameSpot(s: Spot, onAir: () => void) {
    this.framed = false; this.shown = false; this.framer.end();
    this.camBegin(s);
    const fp = this.cam.follow ? this.resolveFollow(this.cam.follow) : null;
    if (this.show) {
      this.framer.picky = !!s.local && this.running !== 'test'; this.framer.street = !!s.local || this.running === 'test';
      if (s.path) { const p = s.path; this.cam.eye.set(...p.eye); this.cam.look.set(...(s.look ?? p.to)); this.cam.hasLook = true; this.prep = { onAir }; this.flightNew = true; this.hideCaption(); return; }
    }
    // establishing shots without a local feature, and subjects in the air (their chase camera keeps clear of geometry itself)
    if (!s.local || (fp && fp.y > this.game.city.heightAt(fp.x, fp.z) + 14)) { onAir(); return; }
    this.framer.begin(s, this.dark(), this.cam.eye.clone(), this.running !== 'test');
    this.prep = { onAir };
    this.hideCaption();
  }

  private flightNew = false;
  private prepStep(dt: number) {
    const s = this.cur!, p = this.prep!;
    if (this.show && s.path) {
      (this.game.player as any).mesh.visible = false; this.game.player.velocity?.set?.(0, 0, 0);
      const why = this.show.flightReady(s, dt, this.flightNew); this.flightNew = false;
      if (why === null) return;
      this.prep = null;
      if (why) { this.show.refused(s, why, false); this.lastCutReason = 'flight-refused'; this.endWithCut(s.x, s.z); return; }
      this.still.release(100); p.onAir(); return;
    }
    (this.game.player as any).mesh.visible = false; this.game.player.velocity?.set?.(0, 0, 0);
    const late = this.still.age > (this.show ? 3900 : 4500), v = this.framer.step(s, dt, late); // the still may not stay up for long: take the best view so far
    if (v === null) return;
    if (v === false && this.running !== 'test') { // nothing presentable here: on to the next one
      this.prep = null; this.show?.refused(s, String(this.framer.last.why ?? ''), !this.framer.hurried);
      const again = !this.show && this.framer.hurried && !s.replay && !this.montage.length && (s.tries ?? 0) < 2; // the clock ran out, not the spot's fault
      if (again) this.replayQ.push({ spot: { ...s, tries: (s.tries ?? 0) + 1 }, due: this.game.time + 45 });
      if (!late && this.montage.length && this.montIdx < this.montage.length - 1) { this.pt = 8 * (this.montIdx + 1) + 0.01; return; }
      if (!again && s.at && !s.replay && !s.test) (this.game as any).streamTests?.afterSpotlight?.(s);
      this.lastCutReason = 'spot-skipped';
      const rt = this.returnTo ?? this.game.player.position; this.endWithCut(rt.x, rt.z);
      return;
    }
    this.prep = null;
    if (!v && this.show && !s.mission) { // no proper view of this place: its checks run as a small card over the next scene
      try { (this.game as any).streamTests?.offAir?.(s, String(this.framer.last.why || 'no camera position shows it')); } catch (e) { console.warn('[show] test card', e); }
      this.lastCutReason = 'test-without-picture'; const rt = this.returnTo ?? this.game.player.position; this.endWithCut(rt.x, rt.z); return;
    }
    this.frameTo(v || this.aerial(s));
    if (this.show && v && this.running === 'spot' && s.local && this.show.startWipe(p.onAir)) return;
    this.still.release(150);
    p.onAir();
  }

  /** an on-air test must run even where nothing can be framed: show the place from above instead of a wall */
  private aerial(s: Spot): View {
    const h = this.game.city.heightAt(s.x, s.z), look = new THREE.Vector3(s.x, h + 4, s.z), d = new THREE.Vector3();
    let eye = new THREE.Vector3(s.x, h + 150, s.z + 90);
    for (let y = 45; y <= 150; y += 15) for (let i = 0; i < 8; i++) { d.set(s.x + Math.sin(i * 0.785) * y * 0.8, h + y, s.z + Math.cos(i * 0.785) * y * 0.8); if (this.framer.clear(d)) { eye = d.clone(); return { eye, look, score: 0, asShipped: false }; } }
    return { eye, look, score: 0, asShipped: false };
  }

  private frameTo(v: View) {
    const c = this.cam, d = new THREE.Vector3(), dist = v.eye.distanceTo(v.look);
    const m = c.follow ? this.resolveFollow(c.follow) : null; // a subject moving on the ground: the framed camera pans with it
    this.track = m && m.distanceTo(v.look) < 40 ? c.follow : ''; if (m) this.trackOff.copy(v.look).sub(m);
    c.eye.copy(v.eye); c.pos.copy(v.eye); c.look.copy(v.look); c.hasLook = true; c.stand = false; c.follow = ''; c.up = 0; c.t = 0;
    c.yaw = Math.atan2(v.look.x - v.eye.x, v.look.z - v.eye.z);
    // the moves stay small next to the distance, and only where the subject remains in sight at their end
    c.rise = Math.max(0, Math.min(dist * 0.22, 6, this.ray(c.eye, d.set(0, 1, 0), 8) - 1.2));
    if (c.rise && this.framer.sight(d.copy(c.eye).setY(c.eye.y + c.rise), this.framer.subject ?? { c: v.look, half: new THREE.Vector3(1, 1, 1) }) < 0.5) c.rise = 0;
    c.fwd = Math.max(0, Math.min(dist * 0.2, 6, this.ray(c.eye, d.set(Math.sin(c.yaw), 0, Math.cos(c.yaw)), 8) - 1.5));
    this.framed = true; c.on = true;
  }

  private camStep(dt: number) {
    if (this.prep) { // black: stand where the framer wants its proof taken
      const v = this.framer.park(), k = this.game.gfx.camera;
      if (v && !(this.show && this.cur?.path)) { this.aim(k, v.eye, v.look, 58); }
      // no candidate yet: stand at the spot. Features hide themselves when the CAMERA is > ~300 m away; left where the last shot ended, it made healthy ones look hidden
      else { const c = this.cam; this.aim(k, c.eye, c.hasLook ? c.look : this._d.set(c.eye.x + Math.sin(c.yaw) * 10, c.eye.y, c.eye.z + Math.cos(c.yaw) * 10), 58); }
      return;
    }
    const c = this.cam, cam = this.game.gfx.camera, u = clamp(c.t / c.dur, 0, 1), e = u * u * (3 - 2 * u);
    if (!this.show?.wiping) c.t += dt;
    const path = this.cur?.path;
    if (path) {
      if (this.show?.live.step(c.pos, c.look, c.t, dt)) { this.aim(cam, c.pos, c.look, this.show.live.fov); return; }
      c.pos.set(...path.eye).lerp(this._d.set(...path.to), u * (1.5 - 0.5 * u * u)); // moving from the first frame, easing out
      if (this.show) { c.pos.y += this.show.flightLift(c.pos, path.to, c.look, c.t, dt); this.aim(cam, c.pos, c.look, this.show.scene?.fov ?? 50); return; }
      if (Math.abs(cam.fov - 52) > 0.01) { cam.fov = 52; cam.updateProjectionMatrix(); }
      cam.position.copy(c.pos); cam.lookAt(c.look); return;
    }
    if (c.follow) { if (this.followStep(dt, u, e)) return; }
    let yaw = c.yaw, pitch = 0.05 + c.up, fov = 62;
    c.pos.copy(c.eye);
    if (c.shot === 0) { yaw = c.yaw + 0.2 * c.t; pitch = 0.05 + 0.03 * Math.sin(c.t * 0.4); fov = 62 - 8 * u; }                     // slow orbit-pan
    else if (c.shot === 1) { c.pos.y += c.rise * e; yaw = c.yaw + 0.1 * c.t; pitch = 0.05 - 0.25 * e; fov = 60; }                  // crane up
    else { c.pos.x += Math.sin(c.yaw) * c.fwd * e; c.pos.z += Math.cos(c.yaw) * c.fwd * e; yaw = c.yaw + 0.03 * c.t; pitch = 0.06; fov = 70 - 20 * u; } // push-in
    if (c.hasLook) {
      // aimed shot: keep the look point framed; the three moves become a sway / rise / push-in around it
      const lx = c.look.x - c.pos.x, ly = c.look.y - c.pos.y, lz = c.look.z - c.pos.z, h = Math.hypot(lx, lz) || 1;
      yaw = Math.atan2(lx, lz) + (c.shot === 0 ? 0.22 * Math.sin(c.t * 0.35) : 0);
      pitch = clamp(Math.atan2(ly, h), -0.8, 0.9) + (c.shot === 0 ? 0.02 * Math.sin(c.t * 0.5) : 0);
      if (c.shot === 2) fov = 66 - 16 * u; else if (c.shot === 1) fov = 58; else fov = 60 - 6 * u;
    }
    if (this.framed && !this.track && this.framer.moved(this._d)) c.look.lerp(this._d, Math.min(1, 2.5 * dt));
    if (this.framed && this.track) { const m = this.resolveFollow(this.track); if (m && c.eye.distanceTo(m) < 90) c.look.lerp(this._d.copy(m).add(this.trackOff), Math.min(1, 3 * dt)); }
    if (this.framed) { this.aim(cam, c.pos, c.look, c.shot === 2 ? 60 - 8 * u : 58, c.shot === 0 ? 0.1 * Math.sin(c.t * 0.35) : 0); return; }
    const cp = Math.cos(pitch), dir = this._d.set(Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp);
    const l = this.ray(c.pos, dir, 1.0);
    if (l < 1.0) c.pos.addScaledVector(dir, -(1.0 - l)); // never let a wall fill the lens
    cam.position.copy(c.pos);
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    cam.lookAt(c.pos.x + dir.x * 10, c.pos.y + dir.y * 10, c.pos.z + dir.z * 10);
  }

  /** look so that the subject sits at (FRAME_X, FRAME_Y): clear of the panels on the left and the caption below */
  private aim(cam: THREE.PerspectiveCamera, eye: THREE.Vector3, look: THREE.Vector3, fov: number, sway = 0) {
    const tv = Math.tan(fov * Math.PI / 360), yaw = Math.atan2(look.x - eye.x, look.z - eye.z) + Math.atan(FRAME_X * tv * cam.aspect) + sway;
    const pitch = clamp(Math.atan2(look.y - eye.y, Math.hypot(look.x - eye.x, look.z - eye.z)) - Math.atan(FRAME_Y * tv), -1.4, 1.2), cp = Math.cos(pitch);
    cam.position.copy(eye);
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    cam.lookAt(eye.x + Math.sin(yaw) * cp * 10, eye.y + Math.sin(pitch) * 10, eye.z + Math.cos(yaw) * cp * 10);
  }

  /** air-to-air chase: 35-60 m off the subject's flank at its altitude, arcing from front-quarter to rear-quarter, fov 40, subject on the left third. false = subject lost (ground shot takes over) */
  private followStep(dt: number, u: number, e: number): boolean {
    const c = this.cam, cam = this.game.gfx.camera, sp = this.resolveFollow(c.follow);
    if (!sp) { c.follow = ''; c.up = 0.3; return false; }
    if (c.stand) {
      // ground stand-off: subject in the upper third, ground in the lower third, slow dolly-in, fov 48
      const hx = sp.x - c.eye.x, hz = sp.z - c.eye.z, D0 = Math.hypot(hx, hz) || 1, k = 0.25 * e;
      cam.position.set(c.eye.x + hx * k, c.eye.y, c.eye.z + hz * k);
      if (Math.abs(cam.fov - 48) > 0.01) { cam.fov += (48 - cam.fov) * Math.min(1, 6 * dt); cam.updateProjectionMatrix(); }
      cam.lookAt(sp.x, sp.y - 0.148 * D0 * (1 - k), sp.z);
      return true;
    }
    const vx = (sp.x - c.lastS.x) / Math.max(dt, 1e-3), vz = (sp.z - c.lastS.z) / Math.max(dt, 1e-3);
    c.lastS.copy(sp);
    if (Math.hypot(vx, vz) > 0.6) { const h = Math.atan2(vx, vz); c.hdg = c.t < 0.6 ? h : c.hdg + wrap(h - c.hdg) * Math.min(1, 2 * dt); }
    const D = 52 - 10 * Math.sin(u * Math.PI), ang = c.hdg + (0.7 + (Math.PI - 1.4) * e);
    const pos = c.pos.set(sp.x + Math.sin(ang) * D, sp.y + 3 + 3 * Math.sin(c.t * 0.3), sp.z + Math.cos(ang) * D);
    // never inside geometry: pull in along the subject->camera line if something is in the way, stay above the ground
    const to = this._d.set(pos.x - sp.x, pos.y - sp.y, pos.z - sp.z), len = to.length() || 1; to.multiplyScalar(1 / len);
    const hit = this.ray(sp, to, len + 1);
    if (hit < len + 1) pos.set(sp.x + to.x * Math.max(10, hit - 1.5), sp.y + to.y * Math.max(10, hit - 1.5), sp.z + to.z * Math.max(10, hit - 1.5));
    pos.y = Math.max(pos.y, this.game.city.heightAt(pos.x, pos.z) + 2.5);
    // rule of thirds: look past the subject so it sits on the left third
    const vlx = sp.x - pos.x, vlz = sp.z - pos.z, vl = Math.hypot(vlx, vlz) || 1, off = 0.216 * Math.hypot(vl, sp.y - pos.y);
    cam.position.copy(pos);
    if (Math.abs(cam.fov - 40) > 0.01) { cam.fov += (40 - cam.fov) * Math.min(1, 6 * dt); cam.updateProjectionMatrix(); }
    cam.lookAt(sp.x + (vlz / vl) * off, sp.y, sp.z - (vlx / vl) * off);
    return true;
  }

  private showCaption(title: string, text: string, local: boolean, dur = 14, extra = '') {
    const col = local ? '#b6ff3b' : '#5fe6ff', box = this.caption;
    // text goes in via textContent (never innerHTML / String.replace replacement strings: "$5" must stay "$5")
    const row = (txt: string, css: string) => { const d = document.createElement('div'); d.style.cssText = css; d.textContent = txt; return d; };
    box.replaceChildren(row(title, `font-size:24px;font-weight:700;letter-spacing:7px;color:${col}`), row(text, 'font-size:42px;font-weight:600;color:#fff;margin-top:4px;line-height:1.15'));
    if (extra) box.appendChild(row(extra, `font-size:22px;font-weight:700;letter-spacing:4px;color:${col};margin-top:8px`));
    const track = row('', 'height:4px;margin-top:14px;background:rgba(255,255,255,.18);border-radius:2px;overflow:hidden'), bar = row('', `height:100%;width:0;background:${col};transition:width ${dur}s linear`);
    track.appendChild(bar); box.appendChild(track);
    box.style.opacity = '1'; box.style.transform = 'translate(-50%,0)';
    requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = '100%'; }));
    document.body.classList.add('spotlight');
  }

  /** a mission test plays to its result (at most 150 s, a story mission its own limit: StreamTests STORY): a new spotlight waits, and the bot has its own 'stuck' rule */
  private get onMission() { return this.running === 'test' && !!this.cur?.mission; }
  private isSpotLike() { return this.running === 'spot' || (this.running === 'test' && !this.cur?.mission); }
  /** feed-known show spot whose text contains the query (used by StreamTests) */
  findSpot(q: string): Spot | null { const k = q.toLowerCase(); const f = this.feedLocal.find((x) => x.text.toLowerCase().includes(k)); return f ? { ...f.show } : null; }
  /** the finale at most once per 45 real minutes: the reel moves the game clock past 22:00 many times an hour, and a page refresh forgets fwDone */
  private fireworksDue() {
    try {
      const ago = Date.now() - Number(localStorage.getItem('hb-reel-fireworks') ?? 0);
      if (ago >= 0 && ago < 45 * 60_000) return false;
      localStorage.setItem('hb-reel-fireworks', String(Date.now()));
    } catch { /* storage off: show it */ }
    return true;
  }
  knownSpots(): Spot[] { return [{ ...FIREWORKS }, ...this.feedLocal.map((f) => ({ ...f.show }))]; }
  /** StreamTests entry point: start an on-air test segment if the reel is free (no spotlight waiting, 8 s since the last cut) */
  startTest(spot: Spot): boolean {
    const g = this.game as any, ap = this.ap;
    if (this.show ? !this.enabled || !ap?.active || this.running || this.cut || g.dead || !g.started : !this.enabled || !ap?.active || this.running || this.cut || this.spotQ.length || g.dead || !g.started || g.time - this.lastCutAt < 8) return false;
    if (!this.show && g.player.vehicle && this.driveT < 45) return false; // let a drive be a drive: the test asks again every second
    this.cur = { ...spot, test: true, replays: 0 };
    this.start('spot', 'test');
    return true;
  }

  private captionFor(s: Spot) {
    if (this.show) { document.body.classList.add('spotlight'); this.show.caption(s); return; }
    if (!s.text) { document.body.classList.add('spotlight'); return; }
    const mont = this.montage.length > 0, dur = mont ? 8 : (s.dur ?? 14);
    const title = mont ? 'LOCAL MODEL SHOWCASE' : s.title ?? (s.local ? (s.replay ? (s.pass ? `BUILT BY THE LOCAL MODEL · PASS ${s.pass}` : 'BUILT BY THE LOCAL MODEL') : 'NEW FROM THE LOCAL MODEL') : 'SPOTLIGHT');
    const b = this.batch, extra = mont ? (b ? `${b.done} / ${b.total} built by the local model` : `${this.montIdx + 1} / ${this.montage.length} built by the local model`) : '';
    this.showCaption(title, s.text, !!s.local || mont, dur, extra);
  }
  private hideCaption() { this.show?.ui.hide(); this.caption.style.opacity = '0'; this.caption.style.transform = 'translate(-50%,28px)'; }

  private bayWindow(): boolean { const t = (this.game as any).gfx.timeOfDay; return t >= 21 && t <= 23.5; }
  private okKind(k: Kind, car: boolean): boolean {
    if (k === 'showcase') return this.feedLocal.length > 0;
    if (k === 'blimp') return !!(this.game as any).blimp;
    if (k === 'bay') return this.bayWindow() && (this.game as any).time - this.lastBayAt > 120;
    if ((k === 'night' || k === 'mountain' || k === 'island') && !car) return false;
    return true;
  }
  private nextKind(): Kind | null {
    const g = this.game as any, car = !!g.player.vehicle;
    for (let k = 0; k < ORDER.length; k++) { const kind = ORDER[this.idx++ % ORDER.length]; if (this.okKind(kind, car)) return kind; }
    return null;
  }

  private get ap(): any { return (this.game as any).autopilot; }

  play(kind: Kind) {
    if (this.running) this.cancel();
    this.manual = true;
    this.start(kind);
  }

  // ------------------------------------------------------------------ lifecycle
  private start(kind: Kind, reason?: string) {
    const g = this.game as any;
    if (kind === 'bay') { this.lastBayAt = g.time; this.cur = { x: 262, y: 2, z: 530, look: [260, 90, 760], text: 'THE BAY AT NIGHT', title: 'LIVE OVER HAVOC BAY', replays: 0, dur: 18 }; kind = 'spot'; }
    if (kind === 'blimp') { this.cur = { x: 8, y: 0.6, z: -30, follow: 'blimp', text: this.feedLocal[0]?.text ?? 'Live feed blimp over downtown', title: 'LIVE · FEED BLIMP', local: true, dur: 16, replays: 0 }; kind = 'spot'; }
    if (kind === 'showcase') {
      const l = bestPlaces(this.game, this.feedLocal, 3, (s) => this.built(s)); if (!l.length) { this.nextAt = 5; return; }
      const n = Math.min(3, l.length); this.montage = []; this.montIdx = 0;
      for (let i = 0; i < n; i++) { this.montage.push({ ...l[i], dur: 8 }); markShown(l[i]); }
      this.showIdx += n;
      this.cur = { ...this.montage[0], title: 'LOCAL MODEL SHOWCASE' }; kind = 'spot';
    }
    if (kind === 'spot' && this.cur) reanchor(this.game, this.cur);
    if (kind === 'spot' && this.cur?.test) kind = 'test';
    this.lastCutAt = g.time; this.lastCutReason = reason ?? kind; this.shotSince = g.time; this.stuckT = 0; this.yieldT = -1;
    this.running = kind; this.t = 0; this.phase = 'cut'; this.pt = 0; this.cruiseT = 0; this.bailed = false;
    if (this.ap) this.ap.paused = true;
    g.input.virtual.clear();
    if (kind !== 'spot' && kind !== 'test' && !this.show) g.bus.emit('toast', { big: `SHOWREEL — ${kind.toUpperCase()}`, small: 'autopilot demo' }); // spotlights use the caption card instead
    const kk = kind;
    this.doCut(() => { try { this.setup(kk); } catch (e) { console.warn('showreel setup failed', e); this.show?.broken(e); this.abort(); } });
  }

  /** no black on stream: the last picture stays up as a still while `fn` moves everything (StillCut.ts) */
  private doCut(fn: () => void) { this.still.want(); this.cut = { t: 0.3, fn }; }

  private restoreNight() {
    const g = this.game as any, s = this.saved;
    if (!s) return;
    this.saved = null;
    this.todTo(s.tod, 2); g.camDist = s.camDist; // ease the clock back instead of snapping
    try { g.weather?.setWeather(s.wx, false); } catch { /* ignore */ }
  }

  private endSpot() {
    try { (this.game as any).streamTests?.onEnd?.(); } catch { /* ignore */ }
    this.prep = null; this.framed = false; this.refit = false; this.framer.end();
    this.cam.on = false; this.hideCaption(); document.body.classList.remove('spotlight'); this.cur = null; this.montage = []; this.montIdx = 0; this.returnTo = null; this.yieldT = -1;
    try { (this.game.player as any).mesh.visible = true; } catch { /* ignore */ }
  }

  private finish() {
    this.endSpot();
    if (this.show) {
      this.saved = null; this.show.clean();
      this.sky = false; this.orbR = 95; this.orbY = null; this.orbT = 42;
      this.running = null; this.manual = false; this.driveT = 0;
      this.game.input.virtual.clear(); this.fade.style.opacity = '0';
      if (this.enabled && this.ap?.active && !(this.game as any).dead) this.show.next();
      return;
    }
    this.restoreNight();
    this.sky = false; this.orbR = 95; this.orbY = null; this.orbT = 42;
    this.running = null; this.manual = false; this.driveT = 0; this.nextAt = 55 + Math.random() * 35; // driving is the main act; segments go between drives
    this.game.input.virtual.clear();
    if (this.ap) { this.ap.paused = false; if (!this.game.player.vehicle) this.ap.redrive?.('after a segment', true); } // straight back into a rolling car
    this.fade.style.opacity = '0';
  }

  /** user took over: stop scripting, touch nothing else */
  private cancel() {
    this.endSpot(); if (this.show) { this.saved = null; this.show.clean(); }
    this.restoreNight();
    this.cut = null; this.fade.style.opacity = '0'; this.still.release();
    this.running = null; this.manual = false; this.driveT = 0; this.nextAt = 90;
    this.game.input.virtual.clear();
  }

  private safeSpot(x: number, z: number) {
    return new THREE.Vector3(clamp(City.snapRoad(x) + 11, -470, 470), 0.3, clamp(City.snapRoad(z) + 41, -440, 440));
  }

  /** leave whatever craft we are in, put the player on a sidewalk (behind a fade) and hand back to the driving autopilot */
  private abort() {
    const g = this.game as any;
    leaveRide(g); // also bikes, canal boats, jet skis and whatever a tested feature put the player on
    const from = this.returnTo ?? g.player.position;
    const spot = this.safeSpot(from.x, from.z);
    this.cut = null;
    this.doCut(() => { try { g.player.teleport(spot); } catch { /* ignore */ } this.finish(); });
    this.phase = 'abort';
  }

  private endWithCut(x: number, z: number) {
    if (this.returnTo) { x = this.returnTo.x; z = this.returnTo.z; }
    const spot = this.safeSpot(x, z);
    this.phase = 'end';
    this.doCut(() => { (this.game as any).playerHeli?.exit?.(false); this.game.player.teleport(spot); this.finish(); }); // a heli stays up until the picture is covered (DemoDrive returns it to its pad)
  }

  private leaveCar() {
    const g = this.game, p = g.player, v = p.vehicle;
    if (v) { p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
  }

  // ------------------------------------------------------------------ setup per segment
  private setup(kind: Kind) {
    const g = this.game as any, p = g.player as import('../entities/Player').Player;
    this.phase = kind;
    if (this.show) {
      if (kind === 'action') { leaveRide(g); this.show.light(); this.show.dress(); this.show.setup(); return; }
      this.show.light(kind === 'spot' || kind === 'test' ? this.cur?.tod : undefined);
      this.show.dress();
      if (kind === 'test' && this.cur?.mission) this.show.ui.mission(); // the mission needs its own HUD
    }
    if (kind === 'spot' || kind === 'test') {
      const s = this.cur!, mis = !!s.mission;
      this.returnTo = mis ? null : p.position.clone();
      this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist };
      if (mis) this.saved = null; // the mission bot plays on the normal camera / clock
      else {
        // in an aircraft / boat? just take the camera: climb out (forced), the player is teleported below and restored to a sidewalk afterwards
        leaveRide(g); // also bikes, canal boats, jet skis and whatever a tested feature put the player on
        this.leaveCar();
        g.wanted?.clear?.();
        p.teleport(new THREE.Vector3(s.x, s.y, s.z));
        (p as any).mesh.visible = false;
        if (typeof s.tod === 'number') { this.todAnim = null; g.gfx.timeOfDay = s.tod; } else this.saved = null; // black frame: no need to ease
        this.phase = 'spot'; this.pt = 0;
        this.frameSpot(s, () => { if (kind === 'test') { g.streamTests?.onStart?.(s); document.body.classList.add('spotlight'); } else this.captionFor(s); });
        return;
      }
      if (kind === 'test') { g.streamTests?.onStart?.(s); document.body.classList.add('spotlight'); } else this.captionFor(s);
      this.phase = 'spot'; this.pt = 0;
      return;
    }
    if (!this.show && !this.saved && (kind === 'flight' || kind === 'heli' || kind === 'boat' || kind === 'skydive') && g.gfx.timeOfDay > 9 && g.gfx.timeOfDay < 15.5) {
      this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist }; this.todTo(17.2, 2.5); // prefer golden hour
    }
    if (!this.show && !this.saved && kind === 'boat' && this.dark()) { this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist }; this.todTo(18.0, 2); }
    if (kind === 'mountain') {
      // golden-hour drive up Mount Havoc Road: the autopilot's Driver snaps onto the rural polyline by itself
      const v = p.vehicle ? p.vehicle : null;
      const pts = RuralNav.loop('Mount Havoc Road');
      if (!v || !pts || pts.length < 40) { this.phase = 'night'; throw new Error('no car / no mountain road'); }
      this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist };
      g.gfx.timeOfDay = 17.0;
      g.weather?.setWeather('clear', true);
      g.wanted?.clear?.();
      v.health = Math.max(v.health, 100);
      const a = pts[8], b = pts[11], dx = b[0] - a[0], dz = b[2] - a[2], l = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx, dz), nx = a[0] - (dz / l) * 2.5, nz = a[2] + (dx / l) * 2.5; // right-hand lane
      for (const o of [...g.vehicles]) if (o !== v && Math.hypot(o.position.x - nx, o.position.z - nz) < 14) { g.traffic?.release?.(o); g.removeVehicle(o); }
      v.body.setTranslation({ x: nx, y: a[1] + 1.2, z: nz }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (this.ap) { this.ap.paused = false; (this.ap as any).driver = null; }
      g.camDist = 7.5; this.phase = 'night'; this.pt = 0;
      return;
    }
    if (kind === 'island') {
      const v = p.vehicle ? p.vehicle : null;
      const pts = RuralNav.loop('Fortuna Bridge') ?? RuralNav.loop('Fortuna Loop');
      if (!v) { this.phase = 'night'; throw new Error('no car'); }
      this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist };
      g.gfx.timeOfDay = 17.6;
      g.weather?.setWeather('clear', true);
      g.wanted?.clear?.();
      v.health = Math.max(v.health, 100);
      let y = 17;
      if (pts) { let bd = 1e9; for (const q of pts) { const d = Math.abs(q[2] - ISLAND_START_Z) + Math.abs(q[0] + 410) * 0.5; if (d < bd) { bd = d; y = q[1] + 1.2; } } }
      const nx = -410 - 2.5, nz = ISLAND_START_Z;
      for (const o of [...g.vehicles]) if (o !== v && Math.hypot(o.position.x - nx, o.position.z - nz) < 18) { g.traffic?.release?.(o); g.removeVehicle(o); }
      v.body.setTranslation({ x: nx, y, z: nz }, true);
      v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true); // heading +z (south, over the bridge)
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (this.ap) { this.ap.paused = false; (this.ap as any).driver = null; }
      g.camDist = 7; this.phase = 'night'; this.pt = 0;
      return;
    }
    if (kind === 'night') {
      const v = p.vehicle ? p.vehicle : null;
      if (!v) { this.phase = 'night'; throw new Error('no car'); }
      this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist };
      g.gfx.timeOfDay = 21.5;
      g.weather?.setWeather(Math.random() < 0.34 ? 'rain' : 'clear', true);
      // a lit downtown / Neon Strip street that is really open (features close some of them)
      const at = this.ap.demo.cityPlace(), nx = at.x, nz = at.z;
      g.wanted?.clear?.();
      // clear anything parked/driving on the landing spot so the teleport can't cause a pile-up
      for (const o of [...g.vehicles]) if (o !== v && Math.hypot(o.position.x - nx, o.position.z - nz) < 14) { g.traffic?.release?.(o); g.removeVehicle(o); }
      v.health = Math.max(v.health, 100);
      v.body.setTranslation({ x: nx, y: 1.2, z: nz }, true);
      v.body.setRotation({ x: 0, y: Math.sin(at.yaw / 2), z: 0, w: Math.cos(at.yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (this.ap) { this.ap.paused = false; (this.ap as any).driver = null; } // fresh Driver: the old one still holds a route from where the car used to be
      g.camDist = 4.8; this.phase = 'night'; this.pt = 0;
      return;
    }
    this.leaveCar();
    if (kind === 'skyline') {
      const ph = g.playerHeli;
      const halo = ph?.crafts?.find((q: any) => q.state === 'parked' && Math.hypot(q.position.x - 41, q.position.z + 41) < 12 && q.position.y > 150);
      const c = halo ?? ph?.crafts?.find((q: any) => q.state === 'parked' && q !== ph.flying);
      if (!c) throw new Error('no heli');
      this.saved = { tod: g.gfx.timeOfDay, wx: g.weather?.name ?? 'clear', camDist: g.camDist };
      g.gfx.timeOfDay = 19.0; g.weather?.setWeather('clear', true);
      p.teleport(new THREE.Vector3(c.position.x + 3.3, c.position.y - 1.6, c.position.z));
      ph.enter(c);
      let top = 200; for (const r of g.city.baseJumpRoofs ?? []) top = Math.max(top, r.roofY);
      this.sky = true; this.orbR = 260; this.orbY = null; this.orbT = 36; this.lm.set(0, 150, -60); g.camDist = 13;
      this.phase = 'orbit'; this.pt = 0;
      return;
    }
    if (kind === 'skydive') {
      const x = (Math.random() - 0.5) * 400, z = (Math.random() - 0.5) * 400;
      p.teleport(new THREE.Vector3(x, this.show ? 330 : 230, z));
      this.phase = 'free'; this.pt = 0; this.show?.dressOld();
    } else if (kind === 'flight') {
      const pl = g.planes;
      const c = pl?.planes?.[2]?.state === 'parked' ? pl.planes[2] : pl?.planes?.find((q: any) => q.state === 'parked' && !q.def.seaplane);
      if (!c) throw new Error('no plane');
      const r = new THREE.Vector3(-1, 0, 0).applyQuaternion(c.model.group.quaternion); r.y = 0; r.normalize();
      const x = c.position.x + r.x * (c.def.exitX - 1.2), z = c.position.z + r.z * (c.def.exitX - 1.2);
      p.teleport(new THREE.Vector3(x, g.city.heightAt(x, z) + 0.1, z));
      pl.enter(c);
      c.throttle = 1;
      this.phase = 'takeoff'; this.pt = 0;
      const R = 420;
      this.wps = [[RUNWAY.x, -260], [520, -R], [150, -R - 40], [-300, -300], [-R, 100], [-150, R - 40], [250, R - 80], [R, 40]].map(([a, b]) => new THREE.Vector2(a, b));
      this.wi = 0;
      let top = 0; for (const q of g.city.buildings) if (q.h > top) top = q.h;
      this.flightTop = Math.max(235, top + 65);
    } else if (kind === 'heli') {
      const ph = g.playerHeli;
      const c = ph?.crafts?.find((q: any) => q.state === 'parked' && q !== ph.flying);
      if (!c) throw new Error('no heli');
      p.teleport(new THREE.Vector3(c.position.x + 3.3, g.city.heightAt(c.position.x + 3.3, c.position.z) + 0.1, c.position.z));
      ph.enter(c);
      const lms = g.city.landmarks.filter((l: any) => Math.hypot(l.position.x, l.position.z) < 700);
      const l = lms.length ? lms[Math.floor(Math.random() * lms.length)].position : new THREE.Vector3(0, 0, 0);
      this.lm.copy(l);
      this.phase = 'orbit'; this.pt = 0;
    } else {
      const bs = g.boats;
      const b = bs?.boats?.find((q: any) => !q.driver && !q.wreck && !q.ai);
      if (!b) throw new Error('no boat');
      p.teleport(new THREE.Vector3(b.position.x, b.position.y + 2, b.position.z));
      bs.enter(b);
      this.boatDir = b.position.x < -20 ? 1 : -1;
      this.agT = this.flT = 0; this.recover = false; this.arcT = 0;
      this.phase = 'run'; this.pt = 0; this.show?.dressOld();
    }
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number) {
    const g = this.game as any, ap = this.ap;
    if (!ap) return;
    const para = g.parachute?.state;
    const user = !!g.flying || para === 'free' || para === 'chute';
    this.todStep(dt); this.poll(dt); this.show?.tick(dt);
    if (this.bootHold > 0) { if (--this.bootHold === 0) { this.fade.style.transition = 'opacity .6s ease'; this.fade.style.opacity = '0'; setTimeout(() => { this.fade.style.transition = 'opacity .25s ease'; }, 700); } }
    else if (!this.cut && !this.prep && this.fade.style.opacity === '1') this.fade.style.opacity = '0'; // never sit on a black frame
    if ((this.saveT -= dt) <= 0) { this.saveT = 3; this.persist(); }
    // first moments of ?auto: fix a dead-of-night clock, then open on a wide establishing shot of the lit skyline (not the player standing still)
    if (!this.bootShotDone && this.enabled && ap.active && g.started && !this.running && !this.cut && this.bootHold === 0) {
      this.bootShotDone = true;
      if (this.show) { this.show.next(); return; }
      const t = g.gfx.timeOfDay;
      if (t > 0.5 && t < 5) g.gfx.timeOfDay = 20.5;
      this.cur = { ...OPENINGS[this.shotIdx % OPENINGS.length] };
      this.start('spot', 'boot'); return;
    }
    for (let i = this.replayQ.length - 1; i >= 0; i--) if (g.time >= this.replayQ[i].due) { this.spotQ.push(this.replayQ[i].spot); this.replayQ.splice(i, 1); }
    // stuck car for > 5 s: cut away
    const pv = g.player.vehicle;
    if (pv && ap.active && !g.dead && g.started && !this.cut) {
      if (!this.isSpotLike() && Math.abs(pv.speed) < 1.2 && (this.running ? this.pt > 3 : true)) this.stuckT += dt; else this.stuckT = 0;
      if (this.stuckT > 5) {
        this.stuckT = 0;
        if (this.running && !this.onMission && !(this.show && this.game.timeScale < 1) && this.phase !== 'abort' && this.phase !== 'end') { this.lastCutReason = 'stuck'; this.abort(); return; }
      }
    }
    // a spotlight must start within 12 s in ANY state; at 20 s force it
    if (!this.show && this.spotQ.length && !this.isSpotLike() && !this.onMission && this.enabled && ap.active && !g.dead && g.started) this.spotWait += dt; else this.spotWait = 0;
    if (this.spotWait > 20) {
      this.spotWait = 0;
      if (this.running) this.cancel();
      this.cut = null; this.cur = this.spotQ.shift()!; this.start('spot', 'spotlight-forced'); return;
    }
    // fireworks window (21:55-22:03): cut into the bay shot so the finale is caught live
    { const t = g.gfx.timeOfDay;
      if (!this.show && t >= 21.9 && t <= 22.06) { if (!this.fwDone && ap.active && this.enabled) { this.fwDone = true; if (this.fireworksDue()) this.spotQ.unshift({ ...FIREWORKS }); } }
      else if (t < 21.5 || t > 23) this.fwDone = false; }
    // dead of night during the reel: ease to dawn golden light instead of sitting in the dark
    { const t = g.gfx.timeOfDay; if (!this.show && t > 0.5 && t < 5 && !this.todAnim && !this.isSpotLike() && !this.saved) this.todTo(6.5, 8); }
    // a job out in the country or on the mountain at night is two minutes of black picture (no street lamps there): bring the morning
    if (this.onMission && !this.todAnim && this.dark() && Math.max(Math.abs(g.player.position.x), Math.abs(g.player.position.z)) > 580) this.todTo(7.2, 6);
    // orphaned craft (a segment was cancelled mid-flight and nobody is flying): after 8 s without real input, put the player back on a sidewalk
    if (!this.running && ap.active && !this.cut && (g.flying || g.boats?.active) && g.input.idleSeconds() > 8) {
      if ((this.orphanT += dt) > 3) { this.orphanT = 0; this.lastCutReason = 'orphan'; this.running = 'spot'; this.phase = 'abort'; this.abort(); return; }
    } else this.orphanT = 0;
    if (!this.running) {
      ap.paused = user;
      if (this.show) { if (this.enabled && ap.active && !g.dead && g.started && !this.cut) this.show.next(); return; }
      if (this.enabled && ap.active && !g.dead && g.started && !this.cut && this.spotQ.length && (g.time - this.lastCutAt >= 8 || this.spotWait > 12)) {
        this.cur = this.spotQ.shift()!; this.start('spot', 'spotlight'); return;
      }
      // on foot with nothing happening, or a dark unlit frame: cut to something strong right away
      const idle = this.enabled && ap.active && !g.dead && g.started && !g.flying && !this.cut && g.time - this.lastCutAt >= 8;
      if (idle && !g.player.vehicle && (this.footT += dt) > 12) { this.footT = 0; const k = this.nextKind(); if (k) { this.start(k, 'on-foot'); return; } }
      if (g.player.vehicle) this.footT = 0;
      if (idle && this.dark() && !this.lit(g.player.position.x, g.player.position.z)) {
        if ((this.darkT += dt) > (g.player.vehicle ? 14 : 2.5)) { this.darkT = 0; const k: Kind = g.player.vehicle ? 'night' : 'skyline'; this.start(k, 'dark-frame'); return; }
      } else this.darkT = 0;
      if (this.enabled && ap.active && g.player.vehicle && !g.dead && g.started && !g.flying) this.driveT += dt; else if (!ap.active) this.driveT = 0;
      if (this.driveT > this.nextAt && g.time - this.lastCutAt >= 8) { const k = this.nextKind(); if (k) this.start(k); else this.driveT = 0; }
      return;
    }
    // a spotlight is waiting: wrap the current shot up within ~4 s
    if (!this.show && this.spotQ.length && !this.isSpotLike() && !this.onMission && this.phase !== 'abort' && this.phase !== 'end' && !this.cut) {
      if (this.yieldT < 0) this.yieldT = 4;
      else if ((this.yieldT -= dt) <= 0) { this.yieldT = -1; this.lastCutReason = 'spotlight-yield'; this.abort(); return; }
    }
    try {
      if (this.cut) {
        this.cut.t -= dt;
        if (this.still.up || this.cut.t <= 0) { const fn = this.cut.fn; this.cut = null; fn(); if (!this.prep && !this.cut) this.still.release(350); }
        return;
      }
      if (this.prep) {
        if (g.input.idleSeconds() < 0.25 && !this.manual || !this.manual && !ap.active || g.dead) { this.cancel(); return; }
        this.prepStep(dt); return;
      }
      if (this.show?.wiping) { this.show.wipeStep(dt); return; }
      this.t += dt; this.pt += dt;
      // the mission bot plays through the real input path (it marks the input active every frame): that is not a visitor
      const bot = this.onMission;
      if (!bot && g.input.idleSeconds() < 0.25 && (!this.manual || this.t > 1.5)) { this.cancel(); return; }
      if (!bot && !this.manual && !ap.active) { this.cancel(); return; }
      if (g.dead) { this.cancel(); return; }
      if (this.t > (this.running === 'test' && this.cur?.mission ? this.cur.dur ?? 150 : Math.min(90, LIMIT[this.running])) && this.phase !== 'abort' && this.phase !== 'end') { this.abort(); return; }
      if (this.phase === 'abort' || this.phase === 'end') return;
      if (this.show && (this.running === 'boat' || this.running === 'skydive') && this.pt > (this.show.scene?.dur ?? 14) - (this.phase === 'chute' ? 6 : 0) && this.t > 9) { this.endWithCut(g.player.position.x, g.player.position.z); return; }
      const keys: string[] = [];
      const lost = this.isSpotLike() || this.onMission ? null : this.pilot.watch(dt, g.flying ?? g.boats?.active ?? null);
      if (lost) { this.lastCutReason = lost; this.abort(); return; }
      switch (this.running) {
        case 'flight': this.flight(dt, keys); break;
        case 'skydive': this.dive(dt, keys); break;
        case 'heli': this.heli(dt, keys); break;
        case 'boat': this.boat(dt, keys); break;
        case 'night': this.night(dt); break;
        case 'spot': case 'test': this.spotRun(dt); break;
        case 'island': this.island(dt); break;
        case 'action': this.show?.run(dt, keys); break;
        case 'skyline': this.heli(dt, keys); break;
        case 'mountain': this.night(dt, 80, 0.16, 0.7); break;
      }
      if (g.playerHeli?.flying) this.pilot.guard(dt, g.playerHeli.flying, g.camYaw, keys);
      if (!(this.running === 'test' && this.cur?.mission)) { g.input.virtual.clear(); for (const k of keys) g.input.virtual.add(k); } // the mission bot owns the virtual keys during a mission test
    } catch (e) {
      console.warn('showreel error', e);
      try { this.abort(); } catch { this.running = null; if (ap) ap.paused = false; }
    }
  }

  // ---- flight: runway takeoff, altitude/heading hold circuit, bail over downtown
  private altKeys(c: any, target: number, keys: string[]) {
    const want = clamp((target - c.position.y) * 0.15, -6, 8.5);
    if (c.vspeed < want - 1.5) keys.push('ArrowDown'); else if (c.vspeed > want + 1.5) keys.push('ArrowUp');
  }
  private headKeys(c: any, x: number, z: number, keys: string[]) {
    const err = wrap(Math.atan2(x - c.position.x, z - c.position.z) - c.yaw);
    if (err > 0.12) keys.push('KeyA'); else if (err < -0.12) keys.push('KeyD');
  }

  private flight(dt: number, keys: string[]) {
    const g = this.game as any, pl = g.planes, c = pl.flying;
    if (!this.bailed) {
      if (!c) { this.abort(); return; }
      const gy = g.city.heightAt(c.position.x, c.position.z), alt = c.position.y - gy;
      if (c.health < 100 && this.t - this.flT > 1) { this.flT = this.t; console.info('[showreel] hull', c.health.toFixed(0), 'lastImpact', (c.lastImpact ?? 0).toFixed(1), 'alt', alt.toFixed(0), 'at', c.position.x.toFixed(0), c.position.z.toFixed(0), 'phase', this.phase); }
      if (this.phase === 'takeoff') {
        c.throttle = 1; keys.push('KeyW');
        const err = wrap(Math.PI + clamp((c.position.x - RUNWAY.x) * 0.02, -0.15, 0.15) - c.yaw);
        if (c.grounded) { if (err > 0.03) keys.push('KeyQ'); else if (err < -0.03) keys.push('KeyE'); }
        if (c.airspeed > c.def.vs * 1.3) keys.push('ArrowDown');
        if (!c.grounded && alt > 8) this.phase = 'climb';
      } else {
        const target = this.flightTop;
        c.throttle = c.position.y < target - 25 ? 1 : 0.65;
        this.altKeys(c, target, keys);
        const wp = this.phase === 'bail' ? new THREE.Vector2(0, 0) : this.wps[this.wi % this.wps.length];
        this.headKeys(c, wp.x, wp.y, keys);
        const d = Math.hypot(wp.x - c.position.x, wp.y - c.position.z);
        if (this.phase === 'climb' && c.position.y > target - 40) this.phase = 'cruise';
        if (this.phase === 'cruise') {
          this.cruiseT += dt;
          if (d < 140) this.wi++;
          if (this.cruiseT > 12 || this.t > 55) { this.phase = 'bail'; }
        }
        if (this.phase === 'bail' && ((d < 160 && c.position.y > this.flightTop - 30) || this.cruiseT > 70 || this.t > 68)) {
          if (c.position.y > 150) { pl.exit(c, false); this.bailed = true; this.phase = 'free'; this.pt = 0; return; }
        }
        if (this.phase === 'bail') this.cruiseT += dt;
      }
      return;
    }
    this.dive(dt, keys);
  }

  // ---- skydive: freefall 4.5 s, open, steer for the nearest road intersection
  private dive(dt: number, keys: string[]) {
    const g = this.game as any, para = g.parachute, p = g.player;
    if (this.phase === 'free' || this.phase === 'climb' || this.phase === 'takeoff') {
      if (para.state === 'free') {
        this.phase = 'free';
        if (this.pt > 4.5) { para.wantDeploy = true; }
      } else if (para.state === 'chute') { this.phase = 'chute'; this.pt = 0; }
      else if (this.pt > 6 && this.running === 'skydive') this.abort();
      else if (this.pt < 0.1 && para.state === 'none') this.pt = 0;
      if (this.phase === 'free') keys.push('KeyW');
      return;
    }
    if (this.phase === 'chute') {
      if (para.state !== 'chute') { if (this.pt > 1) this.endWithCut(p.position.x, p.position.z); return; }
      const tx = City.snapRoad(p.position.x), tz = City.snapRoad(p.position.z);
      const dx = tx - p.position.x, dz = tz - p.position.z, d = Math.hypot(dx, dz);
      const err = wrap(Math.atan2(-dx, -dz) - para.hd);
      if (d > 12) { if (err > 0.08) keys.push('KeyA'); else if (err < -0.08) keys.push('KeyD'); }
      if (d < 25 && para.agl < 10) keys.push('KeyS');
    }
  }

  // ---- helicopter: orbit a landmark 60-90 m up with a slowly turning camera, then land
  private heli(dt: number, keys: string[]) {
    const g = this.game as any, ph = g.playerHeli, c = ph.flying;
    if (this.sky) g.gfx.timeOfDay = Math.min(20.5, 19.0 + this.t * 0.0145); // 19:00 -> 20:30: lit windows + sky glow
    if (this.sky && this.phase === 'push') {
      if (!c) { this.abort(); return; }
      const sr = (g.city.baseJumpRoofs ?? []).find((r: any) => /meridian/i.test(r.name)), sx = sr?.x ?? -41, sz = sr?.z ?? -123, needle = (sr?.roofY ?? 243) + 24;
      const rx = c.position.x - sx, rz = c.position.z - sz, dist = Math.hypot(rx, rz) || 1;
      g.camYaw += wrap(Math.atan2(rx, rz) - g.camYaw) * Math.min(1, 1.5 * dt);
      const wantY = needle - 40;
      if (c.position.y < wantY - 4) keys.push('Space'); else if (c.position.y > wantY + 8) keys.push('KeyC');
      if (dist > 150) keys.push('KeyW'); else if (dist < 125) keys.push('KeyS');
      g.camPitch += (clamp(0.05 - Math.atan2(needle - c.position.y, dist) * 0.9, -0.5, 0.2) - g.camPitch) * Math.min(1, 1.5 * dt);
      if (this.pt > 12) this.endWithCut(c.position.x, c.position.z); // no landing among the towers: cut away on the best picture
      return;
    }
    if (this.phase === 'coast' || this.phase === 'orbit') {
      if (!c) { this.abort(); return; }
      const top = clearance(g.city.buildings, c.position.x, c.position.z, 8);
      if (this.phase === 'orbit') {
        // look-at orbit: the camera (and so the nose) stays on the target, the heli strafes sideways around it (A/D) and holds radius with W/S
        const rx = c.position.x - this.lm.x, rz = c.position.z - this.lm.z, dist = Math.hypot(rx, rz) || 1, R = this.orbR;
        const tx = rz / dist, tz = -rx / dist; // view-right = tangent
        const roofs = g.city.baseJumpRoofs ?? [];
        const hero = (x: number, z: number) => { let m = 0; for (const r of roofs) if (Math.hypot(r.x - x, r.z - z) < 70) m = Math.max(m, r.roofY + (/meridian/i.test(r.name) ? 30 : 8)); return m; };
        let hi = Math.max(top, this.pilot.ceiling(dt, c, tx, tz));
        for (const o of [0, 70, -70]) { const x = c.position.x + tx * o, z = c.position.z + tz * o; hi = Math.max(hi, clearance(g.city.buildings, x, z, 30), hero(x, z)); }
        const targetY = this.sky ? Math.max(170, hi + 28) : Math.max(70, hi + 28);
        if (c.position.y < targetY - 4) keys.push('Space'); else if (c.position.y > targetY + 8) keys.push('KeyC');
        const diff = wrap(Math.atan2(rx, rz) - g.camYaw);
        g.camYaw += diff * Math.min(1, 1.5 * dt);
        g.camPitch += ((this.sky ? 0.04 : 0.15) - g.camPitch) * Math.min(1, dt);
        if (Math.abs(diff) < 0.5) {
          if (dist > R + 12) keys.push('KeyW'); else if (dist < R - 12) keys.push('KeyS');
          if (this.pt > 2 && dist < R * 1.6) keys.push('KeyD');
        }
        if (this.pt > this.orbT) { this.phase = this.sky ? 'push' : 'coast'; this.pt = 0; }
      } else {
        // out to the shore and along it, nose first: open water on one side, the town on the other
        const x = c.position.x, z = c.position.z, out = z > 455, dx = out ? (x > 0 ? 1 : -1) * -60 : 0, dz = out ? clamp(560 - z, -30, 30) : 60;
        const targetY = Math.max(42, this.pilot.ceiling(dt, c, dx, dz) + 24);
        if (c.position.y < targetY - 4) keys.push('Space'); else if (c.position.y > targetY + 8) keys.push('KeyC');
        g.camYaw += wrap(Math.atan2(-dx, -dz) - g.camYaw) * Math.min(1, 1.2 * dt);
        g.camPitch += (0.16 - g.camPitch) * Math.min(1, dt);
        keys.push('KeyW'); if (out) keys.push('ShiftLeft');
        if (this.pt > 30) this.endWithCut(x, z);
      }
    }
  }

  // ---- boat: depth look-ahead steering, run parallel to the beach 60-120 m offshore, wide arcs at the ends
  private shoreZ(x: number) { for (let z = 480; z < 1000; z += 4) if (seaDepth(x, z) >= 2.5) return z; return 700; }

  private boat(dt: number, keys: string[]) {
    const g = this.game as any, bs = g.boats, b = bs.active;
    if (this.phase !== 'run') return;
    if (!b) { this.abort(); return; }
    const x = b.position.x, z = b.position.z, y = b.yaw;
    const wall = [y, y + 0.61, y - 0.61].map((a) => this.pilot.open(b, a, 80)); // straight on, port, starboard
    const ahead = (a: number, d: number) => (wall[a === y ? 0 : a > y ? 1 : 2] < d + 6 ? 0 : seaDepth(x + Math.sin(a) * d, z + Math.cos(a) * d));
    // aground: reverse out toward the deepest open water
    if (b.aground) { this.agT += dt; this.flT = 0; } else { this.agT = 0; this.flT += dt; }
    if (this.agT > 1) this.recover = true;
    if (this.recover && !b.aground && this.flT > 1.2) this.recover = false;
    if (this.recover) {
      const err = wrap(bestYaw(x, z) - y);
      keys.push('KeyS'); if (!b.aground && Math.abs(err) < 0.3) keys.pop();
      if (b.aground || Math.abs(err) >= 0.3) keys.push(err > 0 ? 'KeyD' : 'KeyA'); // astern steering is mirrored
      if (!b.aground) keys.push('KeyW');
      if (this.pt > 42) { bs.exit(false); this.endWithCut(x, Math.min(z, 500)); }
      return;
    }
    // route: ping-pong along x in [-450, 400], ~90 m off the beach; wide arc seaward at each end
    if ((this.boatDir > 0 && x > 385) || (this.boatDir < 0 && x < -435)) { this.boatDir *= -1; this.arcT = 9; }
    this.arcT = Math.max(0, this.arcT - dt);
    const go = this.show?.boatTo; // a route of the show: straight there
    const tx = go ? go[0] : clamp(x + this.boatDir * 140, -450, 400);
    const tz = go ? go[1] : this.shoreZ(tx) + (this.arcT > 0 ? 260 : 90);
    let err = wrap(Math.atan2(tx - x, tz - z) - y);
    const d25 = ahead(y, 25), d50 = ahead(y, 50), d80 = ahead(y, 80);
    const fl = Math.min(ahead(y + 0.61, 30), ahead(y + 0.61, 60)), fr = Math.min(ahead(y - 0.61, 30), ahead(y - 0.61, 60));
    let steer = err > 0.08 ? 'KeyA' : err < -0.08 ? 'KeyD' : '';
    if (Math.min(d25, d50, d80) < 2.5) steer = fl > fr ? 'KeyA' : 'KeyD'; // toward the deeper side
    if (steer) keys.push(steer);
    if (d25 >= 1.5) { keys.push('KeyW'); if (Math.min(d50, d80) >= 2.5 && Math.abs(err) < 0.4) keys.push('ShiftLeft'); }
    else if (d25 < 0.8) keys.push('KeyS');
    if (this.pt > 42) { bs.exit(false); this.endWithCut(x, Math.min(z, 500)); }
  }

  // ---- spotlight: standing at the show spot, cinematic camera (see camBegin/camStep), caption card, 14 s
  private spotRun(dt: number) {
    const g = this.game as any;
    // framed before the feature had anything to show, and now its event runs: cut to it once
    if (this.cur?.local && !this.cur.mission && !this.refit && !this.cut && this.pt > 2.5 && (this.refitT -= dt) <= 0) {
      this.refitT = 1;
      if (this.framer.appeared(this.cur)) {
        this.refit = true; const s = this.cur, test = this.running === 'test';
        this.doCut(() => this.frameSpot(s, () => { if (!test) this.captionFor(s); })); return;
      }
    }
    const cur = this.cur;
    if (cur?.sys === 'fireworks' && !this.shown) { if (g.fireworks?.finale) { this.shown = true; g.fireworks.finale((cur.dur ?? 14) + 2); } else g.streamPolicy?.want?.('fireworks'); }
    // a still of the feature for the next page load (public/stream.html)
    else if (cur?.local && cur.sys && this.framed && !this.shown && !this.still.up && this.pt % 8 > 3) { this.shown = true; saveHighlight(this.still, cur.sys, cur.text.length > 90 ? cur.text.slice(0, 88) + '…' : cur.text); }
    const st = g.streamTests;
    if (this.running === 'test') {
      if (this.cur?.mission) { if (st?.finished) { this.phase = 'ending'; this.abort(); } return; } // bot is playing; clean up through abort() (exits crafts, sidewalk)
      (g.player as any).mesh.visible = false;
      g.player.velocity?.set?.(0, 0, 0);
      if (st?.finished || this.pt > (this.cur?.dur ?? 16) + 2) { this.phase = 'ending'; const rt = this.returnTo ?? g.player.position; this.endWithCut(rt.x, rt.z); }
      return;
    }
    (g.player as any).mesh.visible = false;
    g.player.velocity?.set?.(0, 0, 0);
    const per = this.montage.length ? 8 : (this.cur?.dur ?? 14), total = per * Math.max(1, this.montage.length);
    if (this.montage.length && this.montIdx < this.montage.length - 1 && this.pt > per * (this.montIdx + 1) && !this.cut) {
      // next spot of the montage: quick cut, new standing position, new caption + counter
      const nx = this.montage[++this.montIdx];
      this.doCut(() => { try { g.player.teleport(new THREE.Vector3(nx.x, nx.y, nx.z)); } catch { /* ignore */ } this.cur = { ...nx, title: 'LOCAL MODEL SHOWCASE' }; this.refit = false; if (typeof nx.tod === 'number') g.gfx.timeOfDay = nx.tod; this.frameSpot(this.cur, () => this.captionFor(this.cur!)); });
      return;
    }
    if (this.pt > total - 1 && !this.show) this.hideCaption();
    if (!this.show && this.pt > total && this.phase === 'spot' && cur?.path && this.feedLocal.length) { this.start('showcase', 'boot'); return; } // from the opening straight to recent builds
    if (this.pt > total && this.phase === 'spot') {
      const s = this.cur;
      if (s && !this.montage.length && (s.replays ?? 0) > 0) this.replayQ.push({ spot: { ...s, replays: (s.replays ?? 1) - 1, replay: true, title: undefined }, due: g.time + 180 });
      if (s && s.local && !s.replay && !s.test && !this.montage.length) st?.afterSpotlight?.(s);
      if (this.show && s) s.replays = 0; // run an ON-AIR TEST for it next
      this.phase = 'ending';
      const rt = this.returnTo ?? g.player.position;
      this.endWithCut(rt.x, rt.z);
    }
  }

  // ---- island: low chase cam behind the car, with a rising crane shot at mid-span
  private island(dt: number) {
    const g = this.game as any, v = g.player.vehicle;
    if (!v) { this.abort(); return; }
    if (v.health < 70) v.health = 70;
    g.wanted?.clear?.(); g.lastMouseLook = g.time;
    const q = v.body.rotation(), vy = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    const z = v.position.z, mid = clamp(1 - Math.abs(z - 1190) / 170, 0, 1), k = mid * mid * (3 - 2 * mid); // smoothstep pulse around mid-span
    g.camYaw += wrap(vy + Math.PI + k * 0.5 - g.camYaw) * Math.min(1, 2.5 * dt);
    g.camPitch += (0.1 + k * 0.5 - g.camPitch) * Math.min(1, 1.5 * dt);
    g.camDist += (6 + k * 11 - g.camDist) * Math.min(1, 1.5 * dt);
    if (z > 1700 || this.pt > 70) this.finish();
  }

  // ---- night strip: autopilot keeps driving the car, we orbit the camera low and slow
  private night(dt: number, dur = 45, pitch = 0.09, sweep = 1.15) {
    { const pv = (this.game as any).player.vehicle; if (pv && pv.health < 70) pv.health = 70; (this.game as any).wanted?.clear?.(); } // showcase: keep the cruise car alive and unbothered
    const g = this.game as any, v = g.player.vehicle;
    if (!v) { this.abort(); return; }
    g.lastMouseLook = g.time; // stop Game's auto-centre behind the car
    const q = v.body.rotation(), vy = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    g.camYaw = vy + Math.PI + Math.sin(this.pt * 0.28) * sweep;
    g.camPitch += (pitch - g.camPitch) * Math.min(1, 2 * dt);
    if (this.pt > dur) this.finish();
  }
}
