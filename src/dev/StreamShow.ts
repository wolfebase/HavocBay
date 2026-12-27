import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Showreel, Spot } from './Showreel';
import type { DemoDrive } from './DemoDrive';
import { leaveRide } from './DemoDrive';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { ACTS, type Act, type Scene } from './Rundown';
import { MissionView } from './MissionView';
import { Replay } from './Replay';
import { LightArc } from './LightArc';
import { ShowCost } from './ShowCost';
import { ViewGuard } from './ViewGuard';
import { ShowStory } from './ShowStory';
import { Rotation } from './Rotation';
import { ShowExtras } from './ShowExtras';
import { ShowLive } from './ShowLive';
import { FilmCam, type Shot, type Subject } from './FilmCam';
import { ShowUi, difference, splitText } from './ShowUi';
import { bestPlaces, markShown, heldBack, holdBack, heldNames } from './ShowPlaces';
import { saveHighlight } from './Highlights';
import { whoosh } from '../audio/Synth';

/**
 * The stream as a show (?auto; off with ?show=0, then the old reel plays). Showreel keeps doing what it did: cuts over a still,
 * framing and proving spots, on-air tests, boat and skydive. This decides what comes next (Rundown.ts), stages the driving scenes,
 * times the big moment (a police car goes up, in slow motion) and writes the titles. There is no idle driving in between.
 */
const SLOW = 0.35;
const MARKS = /^shared-inst:(ring|ringThin|hoop|hoopThick|hoopEmber|disc|beam|arrow)$|^markers-(lit|glow)$/;
/** parts with a switch of their own in the address: ?stories=0 ?railshots=0 ?busystreets=0 (?live=0: ShowLive.ts) */
const off = (k: string) => new RegExp(`[?&]${k}=0`).test(location.search);
const OFF: Record<string, boolean> = { story: off('stories'), train: off('railshots'), crossing: off('busystreets') };
const walls = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };

/** an aircraft or boat as FilmCam wants it */
const craft = (c: any, hx: number, hy: number, hz: number, yaw?: number): Subject => ({ position: c.position, body: c.body, spec: { hx, hy, hz }, get yaw() { return c.yaw ?? yaw ?? 0; }, get speed() { return c.speed; } });

/** the boat rides, one after the other: off the beach, past the harbour cranes, past the island in the evening */
const ROUTES: { from: [number, number]; to?: [number, number]; over: string; head: string; tod?: number; shots: Shot[]; side: [number, number] /* the camera stands on this side, so that land is behind the boat */ }[] = [
  { from: [105, 0], over: 'Speedboat', head: 'Along the shore', shots: ['side', 'low', 'front', 'side'], side: [0, 1] },
  { from: [-685, 330], to: [-685, -400], over: 'Rust Docks', head: 'Past the harbour cranes', shots: ['side', 'front', 'side', 'low'], side: [-1, 0] },
  { from: [-470, 1585], to: [-1050, 1600], over: 'Isla Fortuna', head: 'Round the island', tod: 18.2, shots: ['side', 'front', 'side', 'low'], side: [0, -1] },
];

export class StreamShow {
  static readonly ACTS = ACTS; // for the QA rig
  readonly film: FilmCam; readonly ui: ShowUi; readonly mission: MissionView; readonly rep: Replay; private arc: LightArc;
  readonly guard: ViewGuard; readonly live: ShowLive; private story: ShowStory;
  readonly cost: ShowCost; private rota = new Rotation(ACTS); private extra: ShowExtras;
  act: Act = ACTS[0]; scene: Scene | null = null;
  /** what went on air / was refused, newest first (game.showreel.debug().show) */
  log: string[] = [];
  private actI = 0; private scI = 0; private sinceTest = 0; private lastArea = ''; private noBuilt = false;
  private shown: string[] = []; private badBuilt: string[] = []; private fails: Record<string, number> = {};
  private at = 0; private trouble = ''; private beat = 0; private beatT = 0; private victim: Vehicle | null = null; private slowed = false;
  private ramp: { x: number; y: number; z: number; dx: number; dz: number; len: number } | null = null; private air = 0; private down = 0;
  private wipe: { stage: number; t: number; a: HTMLCanvasElement | null; b: HTMLCanvasElement | null; onAir: () => void } | null = null;
  private waiting: (() => void)[] = [];
  private flightT = 0; private again = false; private idle = 0;
  private o = new THREE.Vector3(); private d = new THREE.Vector3(); private ray = new RAPIER.Ray(this.o, this.d);

  constructor(private game: Game, private reel: Showreel) {
    this.film = new FilmCam(game); this.film.clutter.onVeil = (o) => { if (o.layers.mask === 1) { o.layers.set(29); this.hidden.push(o); } }; this.mission = new MissionView(game);
    this.ui = new ShowUi(game.gfx.renderer.domElement); this.rep = new Replay(game, this.film, this.ui); this.arc = new LightArc(game); this.extra = new ShowExtras(game);
    this.live = new ShowLive(game, this.film.clutter, this.extra.people); this.story = new ShowStory(game, this); this.guard = new ViewGuard(game, this.film.clutter); this.cost = new ShowCost(game); this.cost.wrap(this.film.clutter, 'gather', 'gather'); this.cost.wrap(reel, 'camStep', 'spotCam');
  }

  save() { return { actI: this.actI, scI: this.scI, shown: this.shown, bad: this.badBuilt, area: this.lastArea, rota: this.rota.save() }; }
  load(s: any) {
    if (!s) return;
    this.actI = s.actI | 0; this.scI = s.scI | 0; this.lastArea = String(s.area ?? ''); this.rota.load(s.rota);
    if (Array.isArray(s.shown)) this.shown = s.shown; if (Array.isArray(s.bad)) this.badBuilt = s.bad;
  }
  private get g(): any { return this.game as any; }
  private get demo(): DemoDrive | undefined { return this.g.autopilot?.demo; }
  private note(s: string) { this.log.unshift(`${Math.round(this.game.time)} ${s}`); if (this.log.length > 24) this.log.length = 24; }

  /** resolves when the running scene ends (at most `ms`): the page reload waits for it, so it never cuts into a scene */
  atBreak(ms: number): Promise<void> { return new Promise((ok) => { this.waiting.push(ok); setTimeout(ok, ms); }); }
  private breakNow() { for (const f of this.waiting.splice(0)) f(); }

  // ------------------------------------------------------------------ what comes next
  next() {
    const g = this.g, r = this.reel as any;
    if (this.scI >= ACTS[this.actI % ACTS.length].scenes.length) { this.actI++; this.scI = 0; } this.act = ACTS[this.actI % ACTS.length]; // a test between two acts already has the light of the next one
    if (this.sinceTest >= (g.streamTests?.queue?.[0]?.mode === 'mission' ? 7 : 2) && g.streamTests?.queue?.length && g.streamTests.launch()) {
      this.sinceTest = 0; this.scene = null; this.note('test ' + (r.cur?.sys ?? '')); return;
    }
    for (let k = 0; k < 96; k++) { // from 48 on: everything is on its pause, take what there is
      const act = ACTS[this.actI % ACTS.length];
      if (this.scI >= act.scenes.length) { this.actI++; this.scI = 0; continue; }
      const sc = act.scenes[this.scI++];
      this.act = act;
      let spot: Spot | null = null;
      if (OFF[sc.live ?? sc.type]) continue;
      if (sc.area && (sc.area === this.lastArea || (this.fails[sc.area] ?? 0) > 1)) continue;
      if ((k < 48 || sc.type === 'story') && !this.rota.may(sc, (s) => !!s.area && (this.fails[s.area] ?? 0) > 1)) continue;
      if (sc.type === 'built') { if ((k < 48 && this.lastArea === 'built') || this.noBuilt || !(spot = this.pickBuilt())) { this.noBuilt = false; continue; } }
      if (sc.type === 'fireworks') { if (!r.built({ sys: 'fireworks' }) || !r.fireworksDue()) continue; spot = { ...r.fireworks }; }
      if (sc.type === 'boat' && !g.boats) continue;
      if (sc.needs) for (const n of sc.needs) try { g.streamPolicy?.want?.(n); } catch (e) { console.warn('[show] want', n, e); }
      const live = sc.live ? this.live.begin(sc, this.atStadium()) : null; if (sc.live && !live) continue; if (!live) this.live.clear(); this.live.hold(sc.needs);
      if (sc.type !== 'built') this.noBuilt = false;
      this.sinceTest++; this.scene = sc; this.rota.took(sc); this.lastArea = sc.area ?? sc.type;
      this.note(`${act.name}: ${sc.type} ${sc.area ?? sc.district ?? spot?.sys ?? ''}${live ? ` from ${live.eye[0].toFixed(0)},${live.eye[2].toFixed(0)}` : ''}`);
      if (sc.type === 'fly') spot = { ...(live?.stand ?? this.stand(sc)), look: live?.look ?? sc.look, path: { eye: live?.eye ?? sc.eye!, to: live?.eye ?? sc.to! }, text: '', replays: 0, dur: sc.dur };
      if (spot) { r.cur = spot; r.start('spot', 'scene'); } else r.start(sc.type === 'boat' || sc.type === 'skydive' ? sc.type : 'action', 'scene');
      return;
    }
  }

  /** the middle of the pitch; null while the stadium still stands among the houses of Palm Flats (451, -205) */
  private atStadium(): { x: number; y: number; z: number } | null {
    const p = this.g.stadium?.flood?.position; if (!p || Math.hypot(p.x - 451, p.z + 205) < 40) return null;
    return { x: p.x, y: this.game.city.heightAt(p.x, p.z), z: p.z };
  }
  /** the invisible player stands on open ground near what a flight looks at: traffic and people gather round him */
  private stand(sc: Scene) {
    const [lx, , lz] = sc.look!, [tx, , tz] = sc.to!, c = this.game.city;
    if (sc.area === 'pier' || sc.area === 'beach' || sc.area === 'bay') return { x: 150, y: 1.3, z: 560 };
    if (sc.area === 'courts') return { x: 406, y: c.heightAt(406, 512) + 0.3, z: 512 };
    if (sc.area === 'carnival') return { x: 288.5, y: 2.4, z: 600 };
    if (sc.area === 'bridge') return { x: -399, y: 0.4, z: 451 };
    let x = lx, z = lz;
    if (Math.abs(x) < 480 && Math.abs(z) < 480) { x = Math.round((lx * 0.4 + tx * 0.6) / 82) * 82 + 11; z = Math.round((lz * 0.4 + tz * 0.6) / 82) * 82 + 41; }
    return { x, y: c.heightAt(x, z) + 0.3, z };
  }

  /** the newest ship first, else the best place of the district being rebuilt that has not been on for a while (ShowPlaces.ts) */
  private pickBuilt(): Spot | null {
    const r = this.reel as any;
    let s: Spot | null = null;
    while (r.spotQ.length && !s) { const q = r.spotQ.shift() as Spot; if (r.built(q)) s = { ...q, dur: 9 }; }
    if (!s) {
      const f = bestPlaces(this.game, r.feedLocal, 1, (x) => r.built(x), (x) => x.sys === this.shown[0] || this.badBuilt.includes(`${x.sys}|${x.at ?? 0}`) || heldBack(this.game, x))[0];
      if (!f) return null;
      s = { ...f, dur: 8 };
    }
    markShown(s);
    if (s.sys) this.shown = [s.sys];
    return s;
  }
  /** nothing presentable at that spot: something else comes next, and it is not picked again on this page */
  refused(s: Spot, why: string, blame: boolean) {
    this.strike(why);
    this.noBuilt = true; this.note(`refused ${s.sys ?? this.scene?.area}: ${why}`);
    if (blame && s.sys && !s.path) { holdBack(this.game, s); this.badBuilt = [`${s.sys}|${s.at ?? 0}`, ...this.badBuilt].slice(0, 12); }
  }

  // ------------------------------------------------------------------ setting up, behind the still
  light(tod?: number) {
    const g = this.g, a = this.act;
    if (g.weather) { g.weather.auto = false; if (g.weather.name !== a.wx) g.weather.setWeather(a.wx, true); }
    const h = this.arc.begin(a, this.scI, this.scene); if (tod !== undefined) this.arc.hold();
    g.gfx.timeOfDay = tod ?? h;
    if (tod === undefined) (this.reel as any).todAnim = null;
  }

  /** film scenes and flights are shot without the game's start rings, light columns, arrows and route line (they go to an undrawn layer) */
  private hidden: THREE.Object3D[] = [];
  private markers(show: boolean) {
    if (show) { for (const o of this.hidden) o.layers.set(0); this.hidden.length = 0; return; }
    const g = this.g, l: (THREE.Object3D | undefined)[] = g.gfx.scene.children.filter((o: THREE.Object3D) => MARKS.test(o.name));
    for (const m of [g.missions?.markers, g.activities?.markers]) if (m) l.push(m.beam, m.core, m.ring, m.chev, m.gate);
    for (const o of g.gfx.scene.children as THREE.Object3D[]) if (o.name === 'speed-gate') l.push(...o.children);
    const q = g.gps ?? g.named?.get?.('Gps'); if (q) l.push(q.mesh, q.sweepMesh, q.marker);
    for (const o of l) if (o?.isObject3D && o.layers.mask === 1) { o.layers.set(29); this.hidden.push(o); }
  }
  /** behind the still, before a scene is built */
  dress() { const t = this.scene?.type; this.markers(!t || t === 'built' || t === 'fireworks'); }

  setup() {
    const g = this.g, sc = this.scene!, demo = this.demo!, r = this.reel as any;
    this.at = 0; this.trouble = ''; this.beat = this.crashes = 0; this.air = this.down = 0; this.victim = null; this.ramp = null; this.rep.reset();
    this.clearSky();
    g.wanted?.clear?.();
    if (sc.type === 'air') { this.setupAir(sc); return; }
    if (sc.type === 'walk') { r.leaveCar(); this.film.begin(this.extra.startWalk(sc), sc.shots!); r.phase = 'action'; this.ui.title(sc.over ?? '', sc.head ?? '', '', 4.2); return; }
    if (sc.type === 'train') { // the hidden player waits on the pavement half way
      r.leaveCar(); const s = this.extra.rail.ride(); if (!s) throw new Error('no monorail'); const p = this.game.player;
      p.teleport(new THREE.Vector3(93, this.game.city.heightAt(93, 13) + 0.3, 13)); p.mesh.visible = false; g.autopilot.paused = true;
      this.film.begin(s, sc.shots!); r.phase = 'action'; this.ui.title(sc.over ?? '', sc.head ?? '', '', 4.2); return;
    }
    if (sc.type === 'story') { this.story.begin(sc, demo); r.phase = 'action'; this.ui.title(sc.over ?? '', sc.head ?? '', '', 4.2); return; }
    if (sc.type === 'stunt') this.setupStunt(sc);
    else {
      demo.stage(sc.type as 'chase' | 'heist' | 'race', sc.district);
      const v = g.player.vehicle as Vehicle | null;
      if (!v || v !== demo.car) throw new Error('no car for the scene');
      demo.onTrouble = (w) => { if (!/wall|dark/.test(w)) this.trouble = w; };
      g.autopilot.paused = false;
      this.film.onCut = () => demo.regroup();
      this.film.begin(v, sc.shots!, demo.cast); this.live.sheets(v.position);
    }
    const v = g.player.vehicle as Vehicle, where = demo.driver?.rural?.name ?? this.game.city.districtAt(v.position.x, v.position.z).name;
    r.phase = 'action';
    this.ui.title(sc.over ?? '', sc.head ?? where, sc.head && sc.type !== 'stunt' ? where : '', 4.2);
  }

  /** where the boat of this scene goes, for Showreel.boat (null = along the beach) */
  boatTo: [number, number] | null = null; private trip = Math.floor(Math.random() * 3);
  /** boat and skydive are flown by the old reel; the boat is filmed from outside */
  dressOld() {
    const g = this.g, sc = this.scene; if (!sc) return;
    if (sc.type === 'boat' && g.boats?.active) {
      // under way at once, off the beach, the skyline behind it (from its mooring it stood still for half the scene)
      const b = g.boats.active, r = this.reel as any, w = sc.rivals ? ROUTES[0] : ROUTES[this.trip++ % ROUTES.length], x = w.from[0], z = w.from[1] || r.shoreZ(x) + 95, Y = w.to ? Math.atan2(w.to[0] - x, w.to[1] - z) : -Math.PI / 2, vx = Math.sin(Y) * 14, vz = Math.cos(Y) * 14;
      this.boatTo = w.to ?? null; if (w.over && !sc.rivals) { sc.over = w.over; sc.head = w.head; } if (w.tod) this.light(w.tod);
      b.body.setTranslation({ x, y: b.position.y + 0.3, z }, true); b.body.setRotation({ x: 0, y: Math.sin(Y / 2), z: 0, w: Math.cos(Y / 2) }, true);
      b.body.setLinvel({ x: vx, y: 0, z: vz }, true); b.body.setAngvel({ x: 0, y: 0, z: 0 }, true); b.prevV?.set?.(vx, 0, vz); b.position.set(x, b.position.y, z); b.yaw = Y; r.boatDir = -1;
      const rivals = sc.rivals ? this.extra.startRace(b, w.side) : [];
      this.film.sea = true; this.film.begin(craft(b, b.hw, 0.9, b.hl), sc.rivals ? sc.shots! : w.shots, rivals.map((q) => craft(q, q.hw, 0.9, q.hl)), w.side);
      this.helm(b); b.root.visible = true;
      g.gfx.diet?.release?.(b.root); // a boat that lay still is part of a frozen batch at its mooring: only the man would be seen out here
    }
    this.ui.title(sc.over ?? '', sc.head ?? '', '', 4.2);
  }

  /** the man at the wheel: the player's own figure was missing in some boat scenes, so the show puts its own there */
  private man: CharacterModel | null = null; private manOn = false;
  private helm(b: any) {
    if (b.def.jet) return;
    try {
      if (!this.man) { this.man = new CharacterModel(MODELS.man); this.man.applyLook(LOOKS.player); }
      const m = this.man, o = m.object; o.userData.noCull = true; b.vis.add(o);
      o.position.set(0, b.def.seatY, -b.hl * 0.1); o.rotation.set(0, 0, 0); o.visible = this.manOn = true; m.play('idle', 0);
    } catch (e) { console.warn('[show] helm', e); this.manOn = false; }
  }
  /** the camera of a filmed scene, `r` real seconds: live, or the replay */
  picture(r: number) {
    const a = performance.now();
    if (this.rep.on) { this.rep.step(r); this.cost.add('replay', a); return; }
    this.film.step(r); this.cost.add('film', a);
    if (this.ramp || this.demo?.cast.length) { const b = performance.now(); this.rep.record(); this.cost.add('record', b); }
  }
  /** the last big moment once more, then `then`. false = no replay this time */
  private encore(then: () => void): boolean {
    const m = this.rep.marked; if (!m) return false;
    const may = this.rep.wait(m.kind) <= 0, ok = this.rep.play(then); if (may) this.note(`replay: ${this.rep.last}`); if (ok) this.sound(0.1); return ok;
  }
  /** right before the picture is drawn (Showreel's gfx hook) */
  figures(dt: number) {
    this.extra.race(dt);
    if (!this.manOn || !this.man) return;
    this.man.update(dt); this.g.player.mesh.visible = false;
    const b = this.g.boats?.active; if (b?.fxT > 0.16) b.fxT = 0.16; // Boats lays one patch of foam a second: from close up that is no wake
    if (!b || b.aground || this.extra.racing || Math.abs(b.speed) > 13) return; // it never idles in the picture: no speed, no wake
    const l = b.body.linvel(); b.body.setLinvel({ x: Math.sin(b.yaw) * 13.5, y: l.y, z: Math.cos(b.yaw) * 13.5 }, true);
  }

  private clearSky() {
    const g = this.g, p = g.parachute;
    if (p && p.state !== 'none') { try { p.end(false); } catch { /* its own business */ } g.player.velocity?.set?.(0, 0, 0); }
  }

  // ------------------------------------------------------------------ aircraft
  private craft: any = null; private heading = 0; private alt = 0;
  /** a helicopter or plane, already in the air on a clear line, filmed from the side `bias` */
  private setupAir(sc: Scene) {
    const g = this.g, [x, y, z] = sc.eye!, yaw = this.heading = Math.atan2(sc.look![0] - x, sc.look![2] - z), sp = sc.speed ?? 30, vx = Math.sin(yaw) * sp, vz = Math.cos(yaw) * sp;
    this.alt = y;
    (this.reel as any).leaveCar();
    if (sc.craft === 'heli') {
      const ph = g.playerHeli, c = ph?.crafts?.find((q: any) => q.state === 'parked'); if (!c) throw new Error('no helicopter');
      c.body.setTranslation({ x, y, z }, true); c.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      c.body.setLinvel({ x: vx, y: 0, z: vz }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true); c.prevV.set(vx, 0, vz); c.spool = 1; c.health = c.maxHealth; c.sync();
      ph.enter(c); this.craft = c;
    } else { const c = g.planes?.debugPlace?.(sc.craft, x, y, z, yaw, sp); if (!c) throw new Error('no plane'); c.hasPrev = false; this.craft = c; c.model?.gear?.(true, 9); }
    g.autopilot.paused = true;
    const heli = sc.craft === 'heli';
    const me = craft(this.craft, heli ? 1.6 : 5, 1.4, heli ? 5.2 : 4.6, yaw), rail = sc.follow ? this.extra.rail.start(30) : null; if (sc.follow && !rail) throw new Error('no monorail');
    this.film.begin(rail ?? me, sc.shots!, rail ? [me] : [], sc.bias ?? null);
    (this.reel as any).phase = 'action';
    this.ui.title(sc.over ?? '', sc.head ?? '', '', 4.2);
  }
  private runAir(sc: Scene, keys: string[]) {
    const g = this.g, c = this.craft;
    if (!c || g.flying !== c || c.state !== 'parked') { this.over('lost the aircraft'); return; }
    if (sc.craft === 'heli') {
      g.camYaw = this.heading + Math.PI; keys.push('KeyW'); if (sc.follow) this.extra.rail.follow(c);
      else if (c.position.y < this.alt - 2) keys.push('Space'); else if (c.position.y > this.alt + 2) keys.push('KeyC');
    } else {
      const r = this.reel as any; c.throttle = 0.75; r.altKeys(c, this.alt, keys);
      r.headKeys(c, c.position.x + Math.sin(this.heading) * 200, c.position.z + Math.cos(this.heading) * 200, keys);
    }
    if (this.at > (sc.dur ?? 11)) this.over('');
  }
  /** back to its pad, behind the still */
  private landAir() {
    const c = this.craft; if (!c) return; this.craft = null;
    try {
      leaveRide(this.g);
      if (c.state !== 'parked') return;
      if (c.livery !== undefined && c.prevV && c.homeYaw !== undefined && !c.def) {
        c.body.setTranslation({ x: c.home.x, y: c.home.y, z: c.home.z }, true); c.body.setRotation({ x: 0, y: Math.sin(c.homeYaw / 2), z: 0, w: Math.cos(c.homeYaw / 2) }, true);
        c.body.setLinvel({ x: 0, y: 0, z: 0 }, true); c.body.setAngvel({ x: 0, y: 0, z: 0 }, true); c.prevV.set(0, 0, 0); c.spool = 0; c.health = c.maxHealth; c.sync();
      } else this.g.planes?.reset?.(c);
    } catch (e) { console.warn('[show] landing', e); }
  }

  private setupStunt(sc: Scene) {
    const g = this.g, demo = this.demo!, q = this.game.city.ramps.find((r) => sc.ramp!.test(r.name));
    if (!q) throw new Error('no such ramp');
    const dx = Math.sin(q.yaw), dz = Math.cos(q.yaw), R = (this.ramp = { x: q.position.x, y: q.position.y, z: q.position.z, dx, dz, len: q.length });
    // the longest clear run-up, at most 48 m
    let back = 14;
    for (let b = 18; b <= 48; b += 6) {
      this.o.set(R.x, R.y + 0.8, R.z); this.d.set(-dx, 0, -dz);
      const h = g.world.castRay(this.ray, b + 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, walls);
      if (h) break; back = b;
    }
    for (const v of [...g.vehicles] as Vehicle[]) { const ax = v.position.x - R.x, az = v.position.z - R.z, al = ax * dx + az * dz; if (v !== g.player.vehicle && Math.abs(ax * dz - az * dx) < 5 && al > -back - 6 && al < 60 && Math.abs(v.position.y - R.y) < 6) { g.traffic?.release?.(v); g.removeVehicle(v); } }
    const v = demo.seat(Math.random() < 0.5 ? 'sports' : 'muscle', R.x - dx * back, R.y + 1, R.z - dz * back, q.yaw, 27);
    demo.driver = null; g.autopilot.paused = true;
    this.film.begin(v, ['low', 'side']);
  }

  // ------------------------------------------------------------------ running
  /** one frame of a driving scene; `dt` is game time */
  run(dt: number, keys: string[]) {
    const g = this.g, sc = this.scene, demo = this.demo, r = dt / Math.max(0.05, this.game.timeScale), v = g.player.vehicle as Vehicle | null;
    if (this.rep.on) { if (v) { if (v.health < 75) v.health = 75; if (sc && sc.type !== 'stunt' && demo) { g.player.health = Math.max(g.player.health, 80); this.heat(sc); demo.update(dt); demo.keepUp(); } } return; }
    this.at += r;
    if (!sc || !demo) { this.over('no scene'); return; }
    if (sc.type === 'stunt') { this.runStunt(r, v); return; }
    if (sc.type === 'air') { this.runAir(sc, keys); return; }
    if (sc.type === 'train') { if (this.at > (sc.dur ?? 14)) this.over(''); return; }
    if (sc.type === 'story' && this.story.step(dt, r, keys, demo)) return;
    if (sc.type === 'walk') { if (this.at > 3 && this.at - r <= 3) { const n = this.extra.people.inView(); this.note(`in view: ${n.people} people, ${n.cars} cars`); }
      const why = this.extra.walk(r, keys); if (why || this.at > (sc.dur ?? 12)) this.over(why === 'there' ? '' : why); return; }
    if (!v || v.destroyed) { this.over('lost the car'); return; }
    if (this.trouble && this.beat !== 1) { this.over(this.trouble); return; }
    this.idle = Math.abs(v.speed) < 2.5 && this.at > 2 && this.beat !== 1 ? this.idle + r : 0;
    if (this.idle > 1.2) { const d = demo as any; d.stalled?.('stopped', v); const e = d.stalls?.[0]; this.over(`stopped at ${Math.round(v.position.x)},${Math.round(v.position.z)}: ${e ? e.owner + ' ' + String(e.what).slice(0, 70) : ''}`); return; }
    const L = g.weather?.lightning; if (L?.active && L.gain > 0.4) L.gain = 0.4; // a close strike burned the street out to white
    if (v.health < 75) v.health = 75;
    g.player.health = Math.max(g.player.health, 80);
    this.heat(sc);
    demo.update(dt); demo.keepUp();
    if (this.beat === 0 && this.rep.due && !g.boxIn?.active && this.up <= 0) { if (this.encore(() => this.film.resume('front'))) return; }
    if (sc.type !== 'race') this.block(v, demo);
    if (sc.heli && this.lookUp(r)) return;
    if (sc.type === 'race' || this.beat === 1 || !this.box(v, demo)) this.takedown(r, sc, v, demo);
    if (this.at > (sc.dur ?? 24) && this.beat !== 1 && !(g.boxIn?.active && this.at < (sc.dur ?? 24) + 8)) { if (this.story.part === 2) this.story.escape(demo); else this.over(''); }
  }

  private blocked = false;
  /** the show's own pursuers do the chase, so the real police stay away; `heli`: with the police helicopter and its searchlight (ai/PoliceHeli.ts) */
  private heat(sc: Scene) { this.g.wanted?.clear?.(); if (sc.heli) this.g.policeHeli?.stage?.(true); }
  /** the second crash of a chase: the police box the car in and one of them is shoved off (ai/BoxIn.ts). false = not now */
  private box(v: Vehicle, demo: DemoDrive): boolean {
    const b = this.g.boxIn; if (!b?.start) return false;
    if (b.active) return true;
    if (this.boxed && this.boxNote) { this.boxNote = false; this.note(`box: ${String(b.debug?.().why ?? b.why)}`); }
    if (this.boxed || this.crashes !== 1 || this.beat !== 0 || this.at < (this.scene?.dur ?? 30) * 0.34 || demo.cast.filter((c) => !c.destroyed).length < 2) return false;
    if (!b.start(v, demo.cast.filter((c) => !c.destroyed), (c: Vehicle) => this.crash(c, 'box'))) return false;
    this.boxed = this.boxNote = true; this.note('boxed in'); return true;
  }
  private boxed = false; private boxNote = false;
  /** once per helicopter chase, before the first crash: two seconds for the police helicopter overhead. true = the camera is up there */
  private lookUp(r: number): boolean {
    if (this.up === 0 && this.beat === 0 && this.at > 5.5 && this.at < 8 && this.film.on) {
      const h = this.g.policeHeli?.helis?.find((o: any) => o.alive), p = this.g.player.position;
      if (h?.pos && h.pos.distanceTo(p) < 75) { this.up = 0.01; this.film.whipTo({ position: h.pos, yaw: h.yaw, speed: 20 }); this.note('helicopter'); }
    }
    if (this.up <= 0) return false;
    if ((this.up += r) > 2.3) { this.up = -1; this.film.resume(); return false; }
    return true;
  }
  private up = 0;
  /** once per chase: a police roadblock on the road ahead (ai/Roadblocks.ts), set up while the camera looks back at the car */
  private block(v: Vehicle, demo: DemoDrive) {
    const rb = this.g.roadblocks, dr = demo.driver as any;
    if (this.blocked || !rb?.stage || !dr || dr.rural || this.at < 3 || this.at > 11 || Math.abs(v.speed) < 10 || !this.film.lookingBack) return;
    if (!rb.stage(v, 95)) return;
    this.blocked = true; dr.lane = dr.homeLane = 2.2; this.note('roadblock');
  }

  /** a flight whose way leads close past something big (a glowing beam over the street) climbs over it: metres to add to the camera height */
  flightLift(pos: THREE.Vector3, to: [number, number, number], look: THREE.Vector3, t: number, dt: number): number {
    const c = this.film.clutter, k = this.game.gfx.camera, f = this.liftF;
    if (t < this.liftAt) { this.lift = this.liftTo = 0; this.liftT = 0; } // a new flight (not: the next look is still to come; that searched the whole scene in every other picture)
    this.liftAt = t;
    if (t >= this.liftT) {
      this.liftT = t + 1.2; const first = t < 0.1;
      try {
        c.gather(pos, 70); const d = f.set(...to).sub(pos), l = d.length() || 1; d.multiplyScalar(Math.min(l, 32) / l / 8);
        for (let up = this.liftTo; up <= 9; up += 3) {
          let bad = false;
          for (let i = 0; i <= 8 && !bad; i++) bad = c.fills(this.liftP.copy(pos).addScaledVector(d, i).setY(pos.y + d.y * i + up), look, k.fov, k.aspect);
          if (!bad) { this.liftTo = up; break; }
        }
      } catch (e) { console.warn('[show] lift', e); }
      if (first) this.lift = this.liftTo;
    }
    return (this.lift += Math.max(-4 * dt, Math.min(4 * dt, this.liftTo - this.lift)));
  }
  private lift = 0; private liftTo = 0; private liftT = 0; private liftAt = 0; private liftF = new THREE.Vector3(); private liftP = new THREE.Vector3();

  private crashes = 0;
  /** all eyes on the car that goes over */
  private crash(c: Vehicle, kind: 'crash' | 'box' = 'crash') {
    if (this.beat === 1 || !this.film.on) return;
    this.victim = c; this.film.whipTo(c); this.slow(true); this.crashes++; this.beat = 1; this.beatT = 0; this.rep.mark(kind, c);
    this.sound(0.16); this.g.music?.duck?.(5, 1.6);
  }
  /** twice per chase, once per race: a pursuer loses it, flips and blows up; the camera whips round, time slows down */
  private takedown(r: number, sc: Scene, v: Vehicle, demo: DemoDrive) {
    const g = this.g, dur = sc.dur ?? 24;
    if (this.beat === 0 && this.crashes < (sc.type === 'race' ? 1 : 2) && this.at > dur * (sc.type === 'race' ? 0.5 : this.crashes ? 0.66 : 0.3) && this.at < dur - 5 && Math.abs(v.speed) > 9) {
      let best: Vehicle | null = null, bd = 34;
      for (const c of demo.cast) { const d = c.position.distanceTo(v.position); if (!c.destroyed && c.speed > 6 && d > 6.5 && d < bd) { bd = d; best = c; } }
      if (!best) return;
      const c = best, l = c.body.linvel(), side = Math.random() < 0.5 ? 1 : -1, y = c.yaw;
      c.body.setLinvel({ x: l.x, y: 6.2, z: l.z }, true);
      c.body.setAngvel({ x: Math.sin(y) * 5.5 * side, y: 1.6 * side, z: Math.cos(y) * 5.5 * side }, true);
      this.crash(c); if (sc.type !== 'race' && this.crashes === 1 && g.boxIn) this.rep.marked = null; // the boxing-in is still to come: the replay is for that
    } else if (this.beat === 1) {
      const t0 = this.beatT; this.beatT += r;
      if (t0 < 0.75 && this.beatT >= 0.75 && this.victim) { try { const h = v.health; v.health = 1e4; g.damage?.explodeVehicle?.(this.victim); v.health = h; /* the blast beside it wrecked the hero car, and the box replay was lost */ } catch (e) { console.warn('[show] blast', e); } }
      if (this.beatT > 3) { this.beat = 0; this.slow(false); const on = () => this.film.resume('front'); if (!this.encore(on)) on(); }
    }
  }

  private runStunt(r: number, v: Vehicle | null) {
    const R = this.ramp;
    if (!v || !R) { this.over('lost the car'); return; }
    const p = v.position, al = (p.x - R.x) * R.dx + (p.z - R.z) * R.dz, off = (p.x - R.x) * R.dz - (p.z - R.z) * R.dx, sea = p.y < 0.4 && this.game.city.heightAt(p.x, p.z) < -0.5;
    if (v.health < 60) v.health = 60;
    v.input.throttle = 1; v.input.handbrake = false; v.input.steer = THREE.MathUtils.clamp(off * 0.12, -0.3, 0.3);
    if (this.beat === 0) {
      if (al < R.len * 0.6 && v.grounded > 1) { const l = v.body.linvel(), f = Math.hypot(l.x, l.z); if (f < 27) v.body.setLinvel({ x: R.dx * 27, y: l.y, z: R.dz * 27 }, true); }
      if (al > R.len - 3) { this.beat = 1; this.beatT = 0; this.slow(true); this.film.next('side'); this.sound(0.12); this.rep.mark('jump', v); }
      else if (this.at > 4) this.over('never reached the ramp');
      return;
    }
    this.beatT += r;
    if (this.beat === 1 && this.beatT > 2) { this.beat = 2; this.film.next('front'); }
    this.air = v.grounded ? 0 : this.air + r;
    if ((v.grounded > 1 && this.beatT > 1.2) || sea || this.beatT > 6) this.down += r;
    if (this.down > 0.15) this.slow(false);
    if (this.down > (sea ? 0.35 : 1.5) || this.at > 12) { this.slow(false); if (!this.encore(() => this.over(''))) this.over(''); }
  }

  private slow(on: boolean) {
    const g = this.game;
    if (on && g.timeScale === 1) { g.timeScale = SLOW; this.slowed = true; }
    else if (!on && this.slowed) { this.slowed = false; if (g.timeScale === SLOW) g.timeScale = 1; }
  }
  private sound(vol: number) { try { const e = this.g.audio?.eng; if (e) whoosh(e, vol); } catch { /* silent */ } }

  /** the scene ends here: cut to the next one */
  private over(why: string) {
    const r = this.reel as any;
    if (why) { this.note(`cut short: ${why}`); if (this.scene?.type === 'stunt' && this.scene.area) this.fails[this.scene.area] = (this.fails[this.scene.area] ?? 0) + 1; }
    // blocked right after the start: the same scene once more, on another road
    if (why && this.at < 10 && this.scene && this.scene.type !== 'stunt' && this.story.part < 2 && !this.again) { this.again = true; this.scI = Math.max(0, this.scI - 1); this.rota.undo(this.scene); } else this.again = false;
    this.breakNow();
    r.phase = 'end';
    r.doCut(() => r.finish());
  }

  /** after every picture, whichever camera made it: nothing may stand right at the lens (dev/ViewGuard.ts) */
  private seen: unknown = null; private swapAt = 0;
  watch(r: number) {
    const R = this.reel as any, spot = R.cam.on; if (R.running === 'test' || R.prep || R.cut || this.wiping || R.phase === 'end' || R.phase === 'cut') { this.guard.clear(); return; }
    if (spot && this.seen !== R.cur) { this.seen = R.cur; if (!R.cur?.path) this.film.clutter.gather(this.game.gfx.camera.position, 60); }
    const a = performance.now(); this.film.clutter.census.step(r);
    const cut = this.guard.step(r, spot ? String(R.cur?.sys ?? this.scene?.area ?? 'spot') : `${this.scene?.type} ${this.rep.on ? 'replay' : this.film.debugShot}`, !spot); this.cost.add('guard', a);
    if (!spot && this.film.lost) { this.film.lost = false; this.over(`a pillar or corner in every view, ${this.film.screened[0]}`); return; }
    if (!cut) return;
    if (spot) { this.note(`cut short: ${this.guard.hits[0]}`); R.lastCutReason = 'view-blocked'; R.endWithCut(R.cur?.x ?? 0, R.cur?.z ?? 0); }
    else if (!this.rep.on && this.film.on && performance.now() - this.swapAt > 8000) { this.swapAt = performance.now(); this.note(`other shot: ${this.guard.hits[0]}`); this.film.resume(); } // the scene is good, only this view is not
    else this.over(this.guard.hits[0]);
  }

  /** behind the still, whatever the scene was */
  clean() {
    this.breakNow(); this.markers(true); this.rep.stop(); this.extra.clear(); this.story.part = 0;
    this.slow(false); this.film.stop(); this.demo?.strike(); this.landAir();
    if (this.manOn && this.man) { this.manOn = false; this.man.object.removeFromParent(); this.g.player.mesh.visible = true; }
    const open = this.boxNote; this.blocked = this.boxed = this.boxNote = false; this.up = 0; try { this.g.boxIn?.stop?.(); if (open) this.note(`box: ${String(this.g.boxIn?.why ?? '?')} (scene over)`); this.g.policeHeli?.stage?.(false); this.g.roadblocks?.clearStaged?.(); } catch (e) { console.warn('[show] roadblock', e); }
    this.reel.framer.unhide(); this.wipe = null; this.ui.clear(); this.ui.hide(); this.ui.on(true);
    this.scene = null; this.live.clear();
  }
  /** scenes in a row that never got on air. Too many: the old reel takes over until the next page load */
  private kept = false; private strikes = 0; private onAirT = 0; off = '';
  private strike(why: string) {
    if (++this.strikes < 9) return;
    this.off = why; console.warn('[show] gives up, old reel: ' + why);
    this.markers(true); this.film.stop(); this.demo?.strike(); this.ui.clear(); this.ui.hide(); this.ui.on(false); document.body.classList.remove('show-lm');
    this.reel.lastShow = this.debug(); this.reel.show = null;
  }
  broken(e: unknown) { this.strike(String(e)); this.note('error ' + String((e as Error)?.message ?? e).slice(0, 80)); const a = this.scene?.area; if (a) this.fails[a] = (this.fails[a] ?? 0) + 1; }

  tick(dt: number) {
    this.ui.tick();
    const r = this.reel as any; // on air = a scene runs and nothing covers it
    this.onAirT = r.running && !r.cut && !r.prep && !this.wipe ? this.onAirT + dt : 0;
    if (this.onAirT && !this.rep.on) { const a = performance.now(); this.arc.step(dt); this.cost.add('arc', a); }
    if (this.onAirT > 4) this.strikes = 0;
    // a still of the flight for the loading picture (public/stream.html)
    if (this.scene?.type === 'fly' && this.onAirT > 5.5 && !this.kept) { this.kept = true; saveHighlight(this.reel.still, 'view-' + this.scene.area, this.scene.head ?? ''); } else if (!this.onAirT) this.kept = false;
  }

  // ------------------------------------------------------------------ camera flights
  /** behind the still, the camera already at the start of the flight: let the place load, then look at the picture. null = wait */
  flightReady(s: Spot, dt: number, fresh: boolean): string | null {
    if (fresh) this.flightT = 0;
    if (this.flightT > 0.3) this.live.stage();
    if ((this.flightT += dt) < 1.1) return null;
    const a = this.o.set(...s.path!.eye), b = new THREE.Vector3(...s.path!.to), len = a.distanceTo(b);
    this.d.copy(b).sub(a).divideScalar(len || 1);
    if (len > 0.1 && this.game.world.castRay(this.ray, len + 3, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, walls)) return this.badFlight('something stands in the way');
    const why = this.reel.framer.judge();
    if (why) return this.badFlight(why);
    this.live.census(this.scene); return '';
  }
  private badFlight(why: string) { const a = this.scene?.area; if (a) this.fails[a] = (this.fails[a] ?? 0) + 1; return why; }

  // ------------------------------------------------------------------ titles
  caption(s: Spot) {
    const sc = this.scene, dur = s.dur ?? 12;
    if (sc?.type === 'fly') { this.ui.title(sc.over ?? '', sc.head ?? '', '', 4.4); return; }
    const [h, rest] = splitText(s.title && !s.local ? s.text : s.text);
    this.ui.title(!s.local ? s.title ?? 'Havoc Bay' : s.replay ? 'Built by the local AI' : 'New · just built by the local AI', h, rest, dur - 1);
  }

  // ------------------------------------------------------------------ before / after
  get wiping() { return !!this.wipe; }
  /** the camera stands at the proven view: take one picture without the new work, one with it, and wipe. false = nothing to compare */
  startWipe(onAir: () => void): boolean {
    const r = this.reel;
    if (!r.framer.hide()) return false;
    const w = this.wipe = { stage: 0, t: 0, a: null as HTMLCanvasElement | null, b: null as HTMLCanvasElement | null, onAir };
    r.still.snap(1600, (a) => { r.framer.unhide(); w.a = a; r.still.snap(1600, (b) => { w.b = b; }); });
    return true;
  }
  wipeStep(dt: number) {
    const w = this.wipe!, r = this.reel; w.t += dt;
    if (w.stage === 0) {
      if (w.a && w.b) {
        const d = difference(w.a, w.b); w.b.width = 1;
        this.note(`before/after differ ${(d * 100).toFixed(1)}%`);
        if (d < 0.06 || d > 0.5) { this.endWipe(); return; }
        this.ui.before(w.a); r.still.release(0); w.stage = 1; w.t = 0;
      } else if (w.t > 1) { r.framer.unhide(); this.endWipe(); }
    } else if (w.stage === 1 && w.t > 0.8) { this.ui.go(); this.sound(0.07); w.stage = 2; w.t = 0; }
    else if (w.stage === 2 && w.t > 0.7) this.endWipe();
  }
  private endWipe() { const w = this.wipe; this.wipe = null; this.reel.still.release(100); w?.onAir(); }

  debug() { return { now: +this.game.time.toFixed(1), part: this.live.part, inWay: this.live.inWay, seen: this.live.seen, flat: this.film.clutter.flat, floating: this.film.clutter.floating.slice(0, 20), stalls: this.demo?.stalls.slice(0, 8).map((s) => `${s.at} ${s.why}: ${s.owner} ${s.what} at ${s.x},${s.z}`), guard: this.guard.hits, box: this.film.clutter.census.debug(), cost: this.cost.debug(), replay: this.rep.debug(), tod: +this.g.gfx.timeOfDay.toFixed(2), wx: this.g.weather?.name, held: heldNames(), feet: this.mission.taken, act: this.act.name, scene: this.scene?.type ?? null, area: this.scene?.area ?? null, at: +this.at.toFixed(1), beat: this.beat, film: this.film.debug(), log: this.log }; }
}
