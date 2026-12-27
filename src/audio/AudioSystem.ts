import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { AUDIO, AudioEngine, LoopHandle, NULL_LOOP, PlayOpts, VolName } from './AudioEngine';
import { PlayerEngine, profileFor } from './EngineSound';
import { Radio } from './Radio';
import { City } from '../world/City';
import { RuralNav, NR } from '../ai/RuralNav';
import { AudioPlaces } from './AudioPlaces';
import { AudioShow } from './AudioShow';
import { StreamMix } from './StreamMix';
import { MusicBus } from './MusicBus';
import { AudioExtras, aiLoopFor } from './AudioExtras';
import { thump, whoosh, yelp } from './Synth';

const K = AUDIO + 'kenney-impact-sounds/';
const S = AUDIO + 'kenney-sci-fi-sounds/';
const O = AUDIO + 'oga/';
const seq = (base: string, n: number, ext = '.ogg', w = 3) => Array.from({ length: n }, (_, i) => base + String(i).padStart(w, '0') + ext);
const SND = {
  metalLight: seq(K + 'impactMetal_light_', 5), metalMed: seq(K + 'impactMetal_medium_', 5), metalHeavy: seq(K + 'impactMetal_heavy_', 5),
  tin: seq(K + 'impactTin_medium_', 5), glassMed: seq(K + 'impactGlass_medium_', 5), glassHeavy: seq(K + 'impactGlass_heavy_', 5),
  oga: [1, 2, 3, 4, 5, 6].map((i) => O + `impacts/bfh1_metal_hit_0${i}.ogg`), ogaGlass: [1, 2, 3, 4, 5, 6].map((i) => O + `impacts/bfh1_glass_breaking_0${i}.ogg`),
  crush: O + 'sfx/crush.wav', dull: O + 'sfx/dull_explosion.wav',
  boom: O + 'weapons/explosion.wav', crunch: seq(S + 'explosionCrunch_', 5),
  punch: seq(K + 'impactPunch_medium_', 5), punchH: seq(K + 'impactPunch_heavy_', 5), soft: seq(K + 'impactSoft_heavy_', 5),
  steps: seq(K + 'footstep_concrete_', 5),
  doorOpen: O + 'vehicle/car_pack/Car_Door_Open.ogg', doorClose: O + 'vehicle/car_pack/Car_Door_Close.ogg',
  start: O + 'vehicle/car_pack/Car_Engine_Start_Up.ogg', off: O + 'vehicle/car_pack/Car_Engine_Turning_Off.ogg',
  horn: O + 'vehicle/car_pack/Car_Horn.ogg', handbrake: O + 'vehicle/handbrake.wav', siren: O + 'vehicle/siren.mp3',
  screech: AUDIO + 'generated/tire_screech.wav', road: O + 'ambience/traffic_road.ogg', coin: O + 'sfx/coin_pickup.ogg',
  starUp: AUDIO + 'kenney-digital-audio/zapThreeToneUp.ogg', starDown: AUDIO + 'kenney-digital-audio/highDown.ogg',
  aiEngine: O + 'engine/engine_loop_3_0.wav',
};
const GUNS: Record<string, [string, number, number]> = {
  pistol: [O + 'weapons/pistol.wav', 1, 0.8], magnum: [O + 'weapons/magnum.wav', 1, 1], revolver: [O + 'weapons/magnum.wav', 1, 1],
  smg: [O + 'weapons/gunshot_small.wav', 1.1, 0.75], shotgun: [O + 'weapons/shotty.wav', 1, 1], rifle: [O + 'weapons/cz.wav', 1, 1],
  sniper: [O + 'weapons/black_powder.wav', 0.8, 1],
};
const PRELOAD = [
  ...SND.metalLight, ...SND.metalMed, ...SND.metalHeavy, ...SND.glassMed, ...SND.oga, ...SND.steps, ...SND.punch, ...SND.soft, ...SND.crunch,
  SND.crush, SND.dull, SND.boom, SND.doorOpen, SND.doorClose, SND.start, SND.off, SND.horn, SND.handbrake, SND.siren, SND.screech, SND.road, SND.coin, SND.starUp, SND.starDown,
  SND.aiEngine, ...Object.values(GUNS).map((g) => g[0]),
  O + 'engine/engine_loop_0.wav', ...[1, 2, 3, 4, 5].map((i) => O + `engine/engine_loop_${i}_0.wav`),
];

/** Small fixed-size "closest N" selector (no per-frame allocation). */
class Nearest {
  items: (Vehicle | null)[]; d: number[]; n = 0;
  constructor(public cap: number) { this.items = new Array(cap).fill(null); this.d = new Array(cap).fill(0); }
  reset() { this.n = 0; }
  offer(v: Vehicle, d: number) {
    let i: number;
    if (this.n < this.cap) i = this.n++; else if (d < this.d[this.cap - 1]) i = this.cap - 1; else return;
    while (i > 0 && this.d[i - 1] > d) { this.items[i] = this.items[i - 1]; this.d[i] = this.d[i - 1]; i--; }
    this.items[i] = v; this.d[i] = d;
  }
}

/** map vehicle -> loop; stale entries are stopped each frame */
class VoiceSet {
  private m = new Map<Vehicle, { l: LoopHandle; st: number }>(); private stamp = 0;
  begin() { this.stamp++; }
  touch(v: Vehicle, make: () => LoopHandle): LoopHandle {
    let e = this.m.get(v);
    if (!e) { e = { l: NULL_LOOP, st: 0 }; this.m.set(v, e); }
    if (!e.l.alive) e.l = make();
    e.st = this.stamp;
    return e.l;
  }
  end() { for (const [v, e] of this.m) if (e.st !== this.stamp) { e.l.stop(); this.m.delete(v); } }
  clear() { for (const e of this.m.values()) e.l.stop(); this.m.clear(); }
}

export class AudioSystem implements System {
  eng = new AudioEngine();
  radio: Radio;
  extras: AudioExtras;
  places: AudioPlaces;
  show: AudioShow;
  mix: StreamMix;
  /** recorded-music radio / soundtrack player (also game.music); see MusicBus.ts and COOKBOOK R18 */
  music: MusicBus;
  private autoT = 0; private lastCam = new THREE.Vector3(); private meterT = 0; private camInit = false; private lowVoices = 0;
  private pe: PlayerEngine | null = null;
  private aiVoices = new VoiceSet(); private screech = new VoiceSet(); private sirens = new VoiceSet();
  private nearAi = new Nearest(6); private nearSlip = new Nearest(4); private nearSiren = new Nearest(3);
  private road: LoopHandle = NULL_LOOP; private roadMix = { vol: 0.4, f: 3000 };
  private wind: { g: GainNode; f: BiquadFilterNode } | null = null;
  private night: { g: GainNode } | null = null; private nightT = 0;
  private horn: LoopHandle = NULL_LOOP; private prevHb = false;
  private impactAt = new Map<Vehicle, number>();
  private stepDist = 0; private lastWanted = 0;
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).audio = this;
    const e = this.eng;
    this.radio = new Radio(e, game.input);
    this.extras = new AudioExtras(game, e, this.radio);
    this.places = new AudioPlaces(game, e);
    this.show = new AudioShow(game, e, this.places as any);
    this.mix = new StreamMix(game, e);
    this.music = new MusicBus(e); (game as any).music = this.music;
    e.onUnlock(() => { e.preload(PRELOAD); this.buildSynthBeds(); });
    this.hook();
  }

  // -------- public API --------
  /** Stream mix profile: generative score bed + softened sfx / loops + tone stage. On automatically with ?auto. */
  setStreamMix(on: boolean) { this.mix.userSet = true; this.applyStream(on); }
  private applyStream(on: boolean) { if (this.eng.stream === on && (this.mix.on || this.music.playing) === on) return; this.eng.setStream(on); this.mix.setOn(on && !this.music.available); if (!on && this.music.playing && this.music.mood) this.music.stop(1.5); }
  /** true = something else (a feature, the pause menu) stopped the stream soundtrack on purpose; the stream default will not restart it */
  musicHeld = false; private musicWait = 0;
  play(name: string, o?: PlayOpts) { return this.eng.play(name, o); }
  setVolume(n: VolName, v: number) { this.eng.setVolume(n, v); }
  getVolume(n: VolName) { return this.eng.getVolume(n); }
  toggleMute() { return this.eng.toggleMute(); }
  get muted() { return this.eng.muted; }

  private roadKv = 1; private roadChk = 0; roadDist = 0;
  /** 1 near streets, fading to 0 about 130 m from the nearest road / lane (so a pier out at sea has no traffic hum) */
  private roadK(dt: number): number {
    this.roadChk -= dt;
    if (this.roadChk <= 0) {
      this.roadChk = 0.5;
      const p = this.game.player.position, E = City.EXTENT;
      let d = 400;
      if (Math.abs(p.x) <= E + 4 && Math.abs(p.z) <= E + 4) d = Math.min(Math.abs(p.x - City.snapRoad(p.x)), Math.abs(p.z - City.snapRoad(p.z)));
      const nav = RuralNav.get();
      if (nav && nav.nearest(p.x, p.z, 300)) d = Math.min(d, Math.sqrt(NR.d2));
      else if (Math.abs(p.x) > E + 4 || Math.abs(p.z) > E + 4) d = Math.min(d, 300);
      if (Math.abs(p.x) > E + 4 || Math.abs(p.z) > E + 4) { /* outside the grid: only rural roads count */ } else d = Math.min(d, 60);
      this.roadDist = d;
    }
    const k = Math.max(0, Math.min(1, 1 - (this.roadDist - 20) / 110));
    this.roadKv += (k - this.roadKv) * Math.min(1, dt * 1.5);
    return this.roadKv;
  }

  /** Live audio state for verification without ears: which layers are active, with gains. */
  debug() {
    const e = this.eng, x = this.extras.debugLayers();
    const layers = [
      { name: 'road ambience', gain: +this.roadMix.vol.toFixed(3), lowpassHz: Math.round(this.roadMix.f), roadDist: Math.round(this.roadDist), roadK: +this.roadKv.toFixed(2) },
      { name: 'wind (speed)', gain: +(this.wind?.g.gain.value ?? 0).toFixed(3) },
      { name: 'night crickets', gain: +(this.night?.g.gain.value ?? 0).toFixed(3) },
      ...x, ...this.places.debugLayers().map((l) => ({ name: l.name, gain: l.gain, target: l.target })),
    ];
    return { stream: { on: this.mix.on, bedGain: this.mix.bedGain, lufsEst: +e.rmsDb.toFixed(1), peakDb: +e.peakDb.toFixed(1), voices: this.show.voiceCount() + this.nearAi.n + 2, mood: this.mix.debug() }, running: e.ready, ctxState: e.ctx ? e.ctx.state : 'none (not unlocked: no key/click yet)', muted: e.muted, ...this.places.debugState(), show: this.show.debug(), stage: e.indoorState(), layers, aiEngines: this.nearAi.n, outdoorTrafficGain: this.places.outK };
  }

  // -------- events --------
  private hook() {
    const g = this.game, bus = g.bus, e = this.eng, rand = Math.random;
    bus.on('impact', (ev) => {
      const v = ev.vehicle, t = g.time;
      if ((this.impactAt.get(v) ?? -1) > t - 0.12) return;
      this.impactAt.set(v, t);
      const s = Math.min(1, Math.max(0.12, (ev.force / v.spec.mass - 20) / 130));
      const vol = 0.3 + 0.7 * s, pos = ev.point;
      const list = s < 0.3 ? SND.metalLight : s < 0.6 ? SND.metalMed : SND.metalHeavy;
      e.playAny(list, { volume: vol, position: pos, rateJitter: 0.12, rate: 1.1 - s * 0.3 });
      if (s > 0.35) e.playAny(SND.oga, { volume: vol * 0.7, position: pos, rateJitter: 0.1, delay: 0.015 });
      if (s > 0.6) { e.play(SND.crush, { volume: vol * 0.6, position: pos, rateJitter: 0.1 }); e.playAny(SND.glassMed, { volume: vol * 0.7, position: pos, delay: 0.03 }); }
      if (s > 0.85) e.playAny(rand() < 0.5 ? SND.glassHeavy : SND.ogaGlass, { volume: 0.8, position: pos, delay: 0.05 });
      if (s < 0.3 && rand() < 0.3) e.playAny(SND.tin, { volume: vol * 0.5, position: pos });
    });
    bus.on('explosion', (ev) => {
      const p = ev.position, d = e.dist(p.x, p.y, p.z);
      const delay = Math.min(1.6, d / 343), far = d > 60, k = Math.min(1.5, 0.6 + ev.radius / 12);
      const lp = far ? Math.max(500, 4000 - d * 20) : 0;
      e.play(SND.boom, { volume: 1 * k, position: p, delay, lowpass: lp, rateJitter: 0.05 });
      e.playAny(SND.crunch, { volume: 0.7 * k, position: p, delay: delay + 0.02, lowpass: lp });
      thump(e, 0.9 * k * Math.max(0, 1 - d / 260), delay, far ? 120 : 0);
      if (d < 120) { this.radio.duckFor(0.35, 1.6 + k); this.music.duck(6, 1.2 + k); }
    });
    bus.on('shot', (ev) => {
      if (ev.weapon === 'rpg' || ev.weapon === 'rocket' || ev.weapon === 'grenade') return; // launcher sounds: AudioExtras
      const gun = GUNS[ev.weapon] ?? GUNS[ev.weapon?.toLowerCase?.()] ?? GUNS.pistol;
      e.play(gun[0], { volume: (ev.byPlayer ? 0.85 : 0.65) * gun[2], rate: gun[1], rateJitter: 0.07, position: ev.from });
    });
    bus.on('pedHit', (ev) => {
      const p = ev.position;
      e.playAny(ev.killed || ev.byVehicle ? SND.punchH.concat(SND.soft) : SND.punch, { volume: ev.byVehicle ? 0.8 : 0.6, position: p, rateJitter: 0.15 });
      yelp(e, p, ev.killed, 0.28);
    });
    bus.on('cash', (ev) => { if (ev.amount > 0) e.play(SND.coin, { volume: 0.45, rateJitter: 0.05 }); });
    bus.on('wantedChanged', (ev) => {
      if (ev.level > this.lastWanted) e.play(SND.starUp, { volume: 0.5, bus: 'sfx' });
      else if (ev.level < this.lastWanted) e.play(SND.starDown, { volume: 0.4 });
      this.lastWanted = ev.level;
    });
    bus.on('toast', () => { if (!document.body.classList.contains('show')) whoosh(e, 0.1); }); // the stream show hides toasts
    bus.on('playerEnterVehicle', (ev) => {
      const p = this.tmp.copy(ev.vehicle.position);
      e.play(SND.doorOpen, { volume: 0.6, position: p, rateJitter: 0.05 });
      e.play(SND.doorClose, { volume: 0.6, position: p, delay: 0.45 });
      e.play(SND.start, { volume: 0.55, position: p, delay: 0.5 });
    });
    bus.on('playerExitVehicle', (ev) => {
      const p = this.tmp.copy(ev.vehicle.position);
      e.play(SND.off, { volume: 0.5, position: p });
      e.play(SND.doorOpen, { volume: 0.6, position: p, delay: 0.15 });
      e.play(SND.doorClose, { volume: 0.6, position: p, delay: 0.75 });
    });
    bus.on('vehicleDestroyed', (ev) => {
      const p = ev.vehicle.position;
      e.play(SND.dull, { volume: 0.7, position: p, rateJitter: 0.1 });
      e.play(SND.crush, { volume: 0.6, position: p, delay: 0.1 });
    });
  }

  // -------- synthesised beds (crickets/night hum, wind) --------
  private buildSynthBeds() {
    const ctx = this.eng.ctx!, e = this.eng, nb = e.noise();
    if (nb) {
      const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 500; f.Q.value = 0.6;
      const gn = ctx.createGain(); gn.gain.value = 0;
      s.connect(f); f.connect(gn); gn.connect(e.bus('sfx')); s.start(0, Math.random());
      this.wind = { g: gn, f };
    }
    const ng = ctx.createGain(); ng.gain.value = 0; ng.connect(e.bus('ambience'));
    for (const [freq, lfo, depth] of [[4300, 5.3, 1], [4700, 6.1, 0.8], [3900, 4.4, 0.6]]) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = freq;
      const am = ctx.createGain(); am.gain.value = 0;
      const l = ctx.createOscillator(); l.type = 'square'; l.frequency.value = lfo;
      const lg = ctx.createGain(); lg.gain.value = 0.012 * depth;
      const gate = ctx.createOscillator(); gate.type = 'sine'; gate.frequency.value = 0.21 + Math.random() * 0.2; // slow on/off chirping groups
      const gg = ctx.createGain(); gg.gain.value = 0.012 * depth;
      l.connect(lg); lg.connect(am.gain); gate.connect(gg); gg.connect(am.gain);
      o.connect(am); am.connect(ng); o.start(); l.start(); gate.start();
    }
    const hum = ctx.createOscillator(); hum.type = 'sine'; hum.frequency.value = 52;
    const hg = ctx.createGain(); hg.gain.value = 0.02; hum.connect(hg); hg.connect(ng); hum.start();
    this.night = { g: ng };
  }

  // -------- per-frame --------
  update(dt: number) {
    const g = this.game, e = this.eng, input = g.input;
    if (input.pressed('KeyM')) { const muted = e.toggleMute(); g.bus.emit('toast', { big: muted ? 'MUTED' : 'UNMUTED', small: muted ? 'sound off' : 'sound on' }); }
    e.updateListener(g.gfx.camera);
    const pv = g.player.vehicle;
    this.radio.setActive(false); // RadioDial owns in-car music via MusicBus (S610); Radio.ts kept for Hangouts
    this.autoT -= dt;
    if (this.autoT <= 0) { this.autoT = 1; if (!this.mix.userSet) { const gx = this.game as any; const auto = !!gx.autopilot?.forced || (typeof location !== 'undefined' && /[?&]auto\b/.test(location.search)); if (auto !== this.mix.on) this.applyStream(auto); } }
    this.radio.update(dt);
    try { this.places.update(dt); } catch (err: any) { this.places.lastError = 'update: ' + (err?.stack ?? err); console.warn('AudioPlaces', err); } // before the unlock gate so zone state is always live
    // stream soundtrack: recorded music via MusicBus when stations.json loaded; the generative StreamMix is only the fallback
    const musicOk = this.music.available && this.music.healthy;
    if (this.eng.stream && this.music.available && !musicOk && !this.mix.on) this.mix.setOn(true); // songs not advancing: generative bed until they do
    if (this.eng.stream && musicOk) {
      if (this.mix.on) this.mix.setOn(false);
      if (!this.music.playing && !this.musicHeld) this.music.setMood(this.music.mood ?? 'drive');
    } else if (this.eng.stream && !this.mix.on && this.music.manifest === null && this.musicWait > 8) this.mix.setOn(true);
    if (this.eng.stream && !this.music.available) this.musicWait += dt; else this.musicWait = 0;
    this.mix.update(dt);
    try { this.music.update(dt); } catch (err: any) { this.music.errors++; if (this.music.errors < 4) console.warn('MusicBus', err); }
    this.meterT -= dt; if (this.meterT <= 0) { this.eng.meter(0.1 - this.meterT); this.meterT = 0.1; }
    { const c = g.gfx.camera.position; if (this.camInit && Math.abs(c.x - this.lastCam.x) + Math.abs(c.z - this.lastCam.z) > 35) e.cutDip(); this.lastCam.copy(c); this.camInit = true; } // showreel cut: dip + recover over ~300 ms
    this.show.update(dt); // chip + polls (before the unlock gate so the 'click to enable sound' chip works)
    if (!e.ready) return;
    const pp = g.player.position, now = e.now;

    // player engine
    if (pv && (!this.pe || this.pe.v !== pv)) { this.pe?.stop(); this.pe = new PlayerEngine(e, pv); }
    else if (!pv && this.pe) { this.pe.stop(); this.pe = null; }
    this.pe?.update(dt);

    // handbrake + horn
    if (pv) {
      const hb = pv.input.handbrake;
      if (hb && !this.prevHb && Math.abs(pv.speed) > 2) e.play(SND.handbrake, { volume: 0.5, position: this.tmp.copy(pv.position), rateJitter: 0.05 });
      this.prevHb = hb;
      if (input.down('KeyH')) { if (!this.horn.alive) this.horn = e.loop(SND.horn, { volume: 0.55, rate: 0.95 + profileFor(pv.spec).pitch * 0.05, randomStart: false, position: pv.position }); else this.horn.setPosition(pv.position); }
      else if (this.horn.alive) { this.horn.stop(); }
    } else { this.prevHb = false; if (this.horn.alive) this.horn.stop(); }

    // gather nearest AI cars / skidders / sirens
    this.nearAi.reset(); this.nearSlip.reset(); this.nearSiren.reset();
    const px = pp.x, pz = pp.z;
    for (const v of g.vehicles) {
      if (v.destroyed) continue;
      const dx = v.position.x - px, dz = v.position.z - pz, d2 = dx * dx + dz * dz;
      if (d2 > 150 * 150) continue;
      const d = Math.sqrt(d2);
      if (v.siren) this.nearSiren.offer(v, d);
      if (d > 60) continue;
      if (screechOf(v) > 0.25 && Math.abs(v.speed) > 3) this.nearSlip.offer(v, d);
      if (v !== pv && (Math.abs(v.speed) > 0.8 || Math.abs(v.input.throttle) > 0.05) && v.driver !== null) this.nearAi.offer(v, d);
    }
    // AI engines
    this.aiVoices.begin();
    for (let i = 0; i < this.nearAi.n; i++) {
      const v = this.nearAi.items[i]!, d = this.nearAi.d[i];
      const l = this.aiVoices.touch(v, () => this.eng.loop(aiLoopFor(v.spec), { volume: 0, position: v.position }));
      const prof = profileFor(v.spec), sp = Math.min(1, Math.abs(v.speed) / v.spec.topSpeed);
      l.setPosition(v.position);
      l.setVolume((0.18 + 0.2 * Math.abs(v.input.throttle) + 0.15 * sp) * Math.max(0, 1 - d / 62) * this.places.outK, 0.1);
      l.setRate(Math.max(0.4, prof.pitch * (0.7 + 1.5 * sp) * this.doppler(v, pv, d)), 0.08);
    }
    this.aiVoices.end();
    this.extras.update(dt, pv);
    // tyre screech
    this.screech.begin();
    for (let i = 0; i < this.nearSlip.n; i++) {
      const v = this.nearSlip.items[i]!, d = this.nearSlip.d[i];
      const l = this.screech.touch(v, () => this.eng.loop(SND.screech, { volume: 0, position: v.position }));
      l.setPosition(v.position);
      l.setVolume(Math.min(1, (screechOf(v) - 0.2) * 1.5) * 0.55 * Math.max(0.15, 1 - d / 70) * this.places.outK, 0.05);
      l.setRate(0.8 + screechOf(v) * 0.5 + Math.min(0.3, Math.abs(v.speed) / 120), 0.08);
    }
    this.screech.end();
    // sirens
    this.sirens.begin();
    for (let i = 0; i < this.nearSiren.n; i++) {
      const v = this.nearSiren.items[i]!, d = this.nearSiren.d[i];
      const l = this.sirens.touch(v, () => this.eng.loop(SND.siren, { volume: 0, position: v.position }));
      l.setPosition(v.position);
      l.setVolume(0.55 * this.places.outK, 0.15);
      l.setRate(this.doppler(v, pv, d), 0.1);
    }
    this.sirens.end();

    // wind
    if (this.wind) {
      const sp = pv ? Math.abs(pv.speed) : 0, k = Math.max(0, (sp - 10) / 55);
      this.wind.g.gain.setTargetAtTime(k * k * 0.8, now, 0.1);
      this.wind.f.frequency.setTargetAtTime(350 + sp * 22, now, 0.1);
    }

    // ambience bed
    const nightK = g.gfx.night;
    if (!this.road.alive) this.road = e.loop(SND.road, { volume: 0, bus: 'ambience', filter: 3000 });
    const targetVol = (pv ? 0.16 : 0.5) * (1 - 0.55 * nightK) * this.roadK(dt), targetF = pv ? 700 : 6500;
    this.roadMix.vol += (targetVol - this.roadMix.vol) * Math.min(1, dt * 2); this.roadMix.f += (targetF - this.roadMix.f) * Math.min(1, dt * 2);
    this.road.setVolume(this.roadMix.vol, 0.15); this.road.setFilter(this.roadMix.f, 0.15);
    if (this.night) this.night.g.gain.setTargetAtTime(pv ? 0.04 * nightK : 0.9 * nightK, now, 0.5);

    // footsteps
    const pl = g.player;
    if (!pv && pl.grounded && pl.moveSpeed > 0.8) {
      this.stepDist += pl.moveSpeed * dt;
      const sprint = pl.moveSpeed > 5.5, stride = sprint ? 2.5 : 1.55;
      if (this.stepDist >= stride) {
        this.stepDist -= stride;
        e.playAny(SND.steps, { volume: sprint ? 0.5 : 0.34, rate: sprint ? 1.1 : 1, rateJitter: 0.1 });
      }
    } else this.stepDist = Math.min(this.stepDist, 0.8);
    if (g.frame % 600 === 0) this.impactAt.clear();
  }

  /** pitch factor from relative radial velocity between source vehicle and listener (the player) */
  private doppler(v: Vehicle, pv: Vehicle | null, d: number): number {
    if (d < 1) return 1;
    const g = this.game, pp = g.player.position;
    const nx = (pp.x - v.position.x) / d, nz = (pp.z - v.position.z) / d;
    let vr = (Math.sin(v.yaw) * nx + Math.cos(v.yaw) * nz) * v.speed;
    if (pv) vr -= (Math.sin(pv.yaw) * nx + Math.cos(pv.yaw) * nz) * pv.speed;
    return Math.min(1.2, Math.max(0.85, 343 / (343 - vr)));
  }
}
/** how much the tyres cry: sideways slip, and the player's car on the brakes hard from speed (it leaves front marks then, too) */
function screechOf(v: Vehicle): number { return v.feel && v.braking && !v.input.handbrake && v.speed > 13 && v.grounded >= 2 ? Math.max(v.slip, 0.36) : v.slip; }
