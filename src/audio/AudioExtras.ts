import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Vehicle, VehicleSpec } from '../entities/Vehicle';
import { AUDIO, AudioEngine, BusName, LoopHandle, NULL_LOOP } from './AudioEngine';
import { profileFor } from './EngineSound';
import type { Radio } from './Radio';
import { RuralNav, NR } from '../ai/RuralNav';
import { makePops, thump, yelp } from './Synth';

const K = AUDIO + 'kenney-impact-sounds/';
const S = AUDIO + 'kenney-sci-fi-sounds/';
const I = AUDIO + 'kenney-interface-sounds/';
const D = AUDIO + 'kenney-digital-audio/';
const J = AUDIO + 'kenney-music-jingles/';
const O = AUDIO + 'oga/';
const U = {
  horn: O + 'vehicle/car_pack/Car_Horn.ogg', door: O + 'vehicle/car_pack/Car_Door_Open.ogg',
  rumble: [S + 'lowFrequency_explosion_000.ogg', S + 'lowFrequency_explosion_001.ogg'],
  thruster: S + 'thrusterFire_002.ogg', launch: S + 'thrusterFire_000.ogg', rocketLoop: S + 'thrusterFire_003.ogg',
  start: J + 'steel_jingles/jingles_STEEL00.ogg', pass: [J + 'hit_jingles/jingles_HIT05.ogg', J + 'sax_jingles/jingles_SAX01.ogg'],
  tick: I + 'confirmation_002.ogg', checkpoint: I + 'pluck_001.ogg', offer: I + 'question_001.ogg', msg: I + 'bong_001.ogg', abandon: I + 'back_002.ogg',
  phoneOpen: I + 'maximize_003.ogg', phoneClose: I + 'minimize_003.ogg', dry: I + 'tick_004.ogg',
  clackA: K + 'impactMetal_light_000.ogg', clackB: K + 'impactMetal_medium_001.ogg', pump: K + 'impactMetal_heavy_002.ogg',
  hp: D + 'powerUp3.ogg', armor: D + 'powerUp7.ogg', combo: D + 'powerUp11.ogg', wrench: D + 'powerUp1.ogg', stunt: D + 'powerUp12.ogg',
  prop: [K + 'impactTin_medium_001.ogg', K + 'impactWood_medium_002.ogg', K + 'impactPlate_light_001.ogg'],
};
const PRELOAD = [...U.rumble, U.thruster, U.launch, U.rocketLoop, U.start, ...U.pass, U.tick, U.checkpoint, U.offer, U.msg, U.abandon, U.phoneOpen, U.phoneClose, U.dry,
  U.clackA, U.clackB, U.pump, U.hp, U.armor, U.combo, U.wrench, U.stunt, ...U.prop, U.horn, U.door];

interface BurstO { f0: number; f1?: number; q?: number; type?: BiquadFilterType; dur: number; vol: number; atk?: number; delay?: number; pos?: THREE.Vector3; bus?: BusName; }
interface ToneO { maxD?: number; type?: OscillatorType; f0: number; f1?: number; dur: number; vol: number; atk?: number; delay?: number; pos?: THREE.Vector3; bus?: BusName; lp?: number; }

/** AI engine loop by vehicle class (trucks lug, sports scream). */
export function aiLoopFor(spec: VehicleSpec): string {
  if (spec.mass >= 2300) return O + 'engine/engine_loop_0.wav';
  if (spec.enginePower / spec.mass >= 13) return O + 'engine/engine_loop_4_0.wav';
  if (spec.mass >= 1900) return O + 'engine/engine_loop_2_0.wav';
  return O + 'engine/engine_loop_3_0.wav';
}

interface Bed { g: GainNode; f: BiquadFilterNode; f2?: BiquadFilterNode; }

/** Bark blip pitch per L282 `kind`: panic (shot/explosion/wanted/flee) high
 *  and fast, relief/night (calm/escaped/night) low and slow, ambient moods
 *  (nearMiss/close/rain/fog/storm) mid. `f0` is the base sawtooth start
 *  frequency, `dur` each syllable length, `step` the gap between syllables. */
export interface BarkPitch { f0: number; dur: number; step: number; }
export const BARK_PITCH: Record<string, BarkPitch> = {
  shot: { f0: 470, dur: 0.1, step: 0.14 },
  explosion: { f0: 490, dur: 0.11, step: 0.14 },
  wanted: { f0: 460, dur: 0.11, step: 0.15 },
  flee: { f0: 480, dur: 0.1, step: 0.14 },
  calm: { f0: 230, dur: 0.2, step: 0.28 },
  escaped: { f0: 260, dur: 0.18, step: 0.26 },
  night: { f0: 250, dur: 0.19, step: 0.27 },
  nearMiss: { f0: 330, dur: 0.13, step: 0.2 },
  close: { f0: 330, dur: 0.13, step: 0.2 },
  rain: { f0: 320, dur: 0.15, step: 0.22 },
  fog: { f0: 310, dur: 0.16, step: 0.23 },
  storm: { f0: 340, dur: 0.14, step: 0.2 },
};
const BARK_PITCH_DEFAULT: BarkPitch = BARK_PITCH.nearMiss;

/**
 * Audio wave 2: thunder, rain + roof patter, storm wind howl, mission stings, nitro jet, AI horns, rocket/grenade whoosh,
 * reload / dry-fire clicks, pickup + stunt chimes, phone blips, crowd panic walla, police radio chatter, low-health
 * heartbeat, spike-strip hiss, turbo blow-off + backfire for sports cars. Mostly synthesised (filtered noise / oscillators).
 */
export class AudioExtras {
  private rainA: Bed | null = null; private roof: Bed | null = null; private howl: Bed | null = null; private howlLfo: OscillatorNode | null = null;
  private nitro: LoopHandle = NULL_LOOP; private nitroK = 0;
  private rocket: LoopHandle = NULL_LOOP;
  private lastHorn = 0; private wallaCd = 0; private chatterT = 6; private heartT = 0; private pedT = 0; private shotBurst: number[] = [];
  private prevReload = 0; private prevAmmoKey = ''; private prevThr = new Map<Vehicle, number>(); private popCd = new Map<Vehicle, number>();
  private pops: (AudioBuffer | null)[] = [];
  private burbleCache = new Map<string, boolean>();
  private tmp = new THREE.Vector3();
  // island ambience (bridge / harbour / ferry / beach club)
  private bridgeWind: Bed | null = null; private lap: Bed | null = null; private hum: GainNode | null = null;
  private bridgeK = 0; private bChk = 0; private jointD = 0;
  private gullT = 4; private clinkT = 1; private ferrySt = ''; private club: LoopHandle = NULL_LOOP; private clubLow = 0;
  private poi = new Map<string, { x: number; z: number } | null>();

  constructor(private game: Game, private e: AudioEngine, private radio: Radio) {
    e.onUnlock(() => { e.preload(PRELOAD); this.buildBeds(); for (let i = 0; i < 3; i++) this.pops.push(makePops(e, 3 + i)); });
    this.hook();
  }

  /** live gains of the weather / island beds for game.audio.debug() */
  debugLayers() {
    const gv = (b: Bed | null) => +(b ? b.g.gain.value : 0).toFixed(3);
    return [
      { name: 'rain', gain: gv(this.rainA) }, { name: 'rain on roof', gain: gv(this.roof) }, { name: 'storm wind howl', gain: gv(this.howl) },
      { name: 'bridge wind', gain: gv(this.bridgeWind) }, { name: 'harbour lap', gain: gv(this.lap) }, { name: 'cable hum', gain: +(this.hum ? this.hum.gain.value : 0).toFixed(3) },
      { name: 'nitro jet', gain: +(this.nitro.alive ? this.nitroK : 0).toFixed(2) }, { name: 'Club Marea music', gain: this.club.alive ? 1 : 0 },
    ];
  }

  // ---------------- synth helpers ----------------
  private burst(o: BurstO) {
    const e = this.e, ctx = e.ctx, nb = e.noise();
    if (!ctx || !nb || !e.ready) return;
    if (o.pos && e.dist(o.pos.x, o.pos.y, o.pos.z) > 150) return;
    try {
      const t = ctx.currentTime + (o.delay ?? 0);
      const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = o.type ?? 'bandpass'; f.Q.value = o.q ?? 1; f.frequency.setValueAtTime(o.f0, t);
      if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(o.vol, t + (o.atk ?? 0.01)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
      let out: AudioNode = g;
      if (o.pos) { const p = e.makePanner(o.pos.x, o.pos.y, o.pos.z, false); g.connect(p); out = p; }
      s.connect(f); f.connect(g); out.connect(e.bus(o.bus ?? 'sfx'));
      s.start(t, Math.random()); s.stop(t + o.dur + 0.05);
      s.onended = () => { try { g.disconnect(); out.disconnect(); } catch { /* ignore */ } };
    } catch { /* ignore */ }
  }

  private tone(o: ToneO) {
    const e = this.e, ctx = e.ctx;
    if (!ctx || !e.ready) return;
    if (o.pos && e.dist(o.pos.x, o.pos.y, o.pos.z) > (o.maxD ?? 150)) return;
    try {
      const t = ctx.currentTime + (o.delay ?? 0);
      const os = ctx.createOscillator(); os.type = o.type ?? 'sine'; os.frequency.setValueAtTime(o.f0, t);
      if (o.f1) os.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(o.vol, t + (o.atk ?? 0.01)); g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
      let n: AudioNode = os; if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lp; n.connect(f); n = f; }
      n.connect(g);
      let out: AudioNode = g;
      if (o.pos) { const p = e.makePanner(o.pos.x, o.pos.y, o.pos.z, false); g.connect(p); out = p; }
      out.connect(e.bus(o.bus ?? 'sfx'));
      os.start(t); os.stop(t + o.dur + 0.05);
      os.onended = () => { try { g.disconnect(); out.disconnect(); } catch { /* ignore */ } };
    } catch { /* ignore */ }
  }

  private bed(type: BiquadFilterType, freq: number, q: number, type2?: BiquadFilterType, freq2?: number): Bed | null {
    const e = this.e, ctx = e.ctx, nb = e.noise();
    if (!ctx || !nb) return null;
    const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    s.connect(f); let n: AudioNode = f; let f2: BiquadFilterNode | undefined;
    if (type2) { f2 = ctx.createBiquadFilter(); f2.type = type2; f2.frequency.value = freq2 ?? 8000; n.connect(f2); n = f2; }
    n.connect(g); g.connect(e.bus('ambience')); s.start(0, Math.random() * 1.5);
    return { g, f, f2 };
  }

  private buildBeds() {
    const ctx = this.e.ctx!;
    this.rainA = this.bed('bandpass', 4200, 0.35, 'lowpass', 9000);
    this.roof = this.bed('bandpass', 1300, 1.1);
    this.howl = this.bed('bandpass', 520, 7);
    if (this.roof) { // drumming: random-ish amplitude modulation
      const lfo = ctx.createOscillator(); lfo.type = 'sawtooth'; lfo.frequency.value = 27;
      const d = ctx.createGain(); d.gain.value = 0.5; lfo.connect(d); d.connect(this.roof.g.gain); lfo.start();
    }
    this.bridgeWind = this.bed('bandpass', 700, 1.4);
    this.lap = this.bed('lowpass', 420, 0.6);
    if (this.lap) { const l = ctx.createOscillator(); l.type = 'sine'; l.frequency.value = 0.21; const d = ctx.createGain(); d.gain.value = 0.05; l.connect(d); d.connect(this.lap.g.gain); l.start(); }
    { // suspension-cable hum: a few steady partials with slow beating
      const hg = ctx.createGain(); hg.gain.value = 0; hg.connect(this.e.bus('ambience')); this.hum = hg;
      for (const [f, v] of [[74, 1], [148.7, 0.55], [223.4, 0.3], [301, 0.18]] as [number, number][]) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
        const og = ctx.createGain(); og.gain.value = v * 0.5; o.connect(og); og.connect(hg); o.start();
        const t = ctx.createOscillator(); t.frequency.value = 0.3 + Math.random() * 0.5; const tg = ctx.createGain(); tg.gain.value = v * 0.2; t.connect(tg); tg.connect(og.gain); t.start();
      }
    }
    if (this.howl) {
      const l = ctx.createOscillator(); l.type = 'sine'; l.frequency.value = 0.17;
      const d = ctx.createGain(); d.gain.value = 260; l.connect(d); d.connect(this.howl.f.frequency); l.start(); this.howlLfo = l;
    }
  }

  // ---------------- events ----------------
  private hook() {
    const g = this.game, bus = g.bus, e = this.e, loose = bus as any;
    const at = (p: THREE.Vector3) => this.tmp.copy(p);
    bus.on('thunder', (ev) => this.thunder(ev.distance, ev.position));
    bus.on('horn', (ev) => {
      const now = performance.now();
      if (now - this.lastHorn < 220) return;
      this.lastHorn = now;
      e.play(U.horn, { volume: 0.5, position: at(ev.position), rate: 0.85 + Math.random() * 0.4, rateJitter: 0.03 });
    });
    bus.on('mission', (ev) => this.mission(ev.kind, ev.id, ev.text));
    bus.on('pickup', (ev) => {
      const p = at(ev.position);
      switch (ev.kind) {
        case 'health': e.play(U.hp, { volume: 0.45, position: p }); break;
        case 'armor': e.play(U.armor, { volume: 0.45, position: p }); break;
        case 'ammo': e.play(U.clackB, { volume: 0.5, position: p, rate: 1.7 }); e.play(U.clackA, { volume: 0.4, position: p, rate: 1.3, delay: 0.09 }); break;
        case 'wrench': e.play(U.wrench, { volume: 0.4, position: p }); e.playAny([K + 'impactMetal_heavy_001.ogg'], { volume: 0.4, position: p, delay: 0.05 }); break;
        case 'combo': e.play(U.combo, { volume: 0.5 }); break;
        default: break; // cash: the coin sound comes from the cash event
      }
    });
    bus.on('cash', (ev) => { if (ev.reason === 'stunt combo' && ev.amount > 0) { e.play(U.stunt, { volume: 0.45 }); e.play(D + 'threeTone2.ogg', { volume: 0.3, delay: 0.12 }); } });
    bus.on('shot', (ev) => {
      const w = ev.weapon;
      if (w === 'rpg' || w === 'rocket' || w === 'grenade') {
        const p = at(ev.from);
        e.play(U.launch, { volume: 0.7, position: p, rate: 0.9 + Math.random() * 0.15 });
        this.burst({ f0: 400, f1: 3200, q: 1.2, dur: 0.5, vol: 0.35, pos: p });
        thump(e, 0.25, 0, 300);
      }
      // several shots in a short time near us -> crowd panic walla
      if (!ev.byPlayer) return;
      const t = g.time; this.shotBurst.push(t); while (this.shotBurst.length && t - this.shotBurst[0] > 2) this.shotBurst.shift();
      if (this.shotBurst.length >= 3) this.walla(ev.from, 3);
    });
    bus.on('explosion', (ev) => { if (e.dist(ev.position.x, ev.position.y, ev.position.z) < 110) this.walla(ev.position, 4); });
    bus.on('pedHit', (ev) => { if (ev.killed) this.walla(ev.position, 2); });
    bus.on('driverFled', (ev) => {
      const p = at(ev.position);
      e.play(U.door, { volume: 0.55, position: p, rate: 1.05 });
      yelp(e, p, false, 0.3);
      this.walla(p, 2);
    });
    bus.on('tiresPopped', (ev) => {
      const p = at(ev.vehicle.position);
      this.burst({ f0: 5500, f1: 1800, q: 0.7, type: 'bandpass', dur: 1.3, vol: 0.5, atk: 0.02, pos: p });
      this.burst({ f0: 900, f1: 200, q: 0.8, dur: 0.18, vol: 0.7, pos: p });
    });
    // optional / future events (not in the typed list yet) -------------------------------------------
    loose.on('propHit', (ev: any) => { const p = ev?.position ?? ev?.point; if (p) e.playAny(U.prop, { volume: 0.5, position: at(p), rateJitter: 0.15 }); });
    loose.on('splash', (ev: any) => {
      const p = ev?.position; if (!p) return; const q = at(p);
      this.burst({ f0: 1400, f1: 500, q: 0.6, dur: 0.6, vol: 0.5, atk: 0.015, pos: q });
      this.tone({ f0: 220, f1: 70, dur: 0.25, vol: 0.4, pos: q });
    });
    loose.on('bark', (ev: any) => { const p = ev?.position; if (p) this.bark(at(p), ev?.kind); });
    loose.on('lowHealth', () => { this.heartT = 0; });
    loose.on('reload', (ev: any) => this.reloadSound(ev?.weapon ?? '', true));
  }

  private thunder(dist: number, pos: THREE.Vector3) {
    const e = this.e;
    if (!e.ready) return;
    const k = Math.min(1, 0.35 + 900 / (dist + 400)); // loud when close
    const lp = Math.max(300, 3000 - dist * 1.2);
    if (dist < 1500) this.burst({ f0: 3500, f1: 700, q: 0.6, dur: 0.35, vol: 0.7 * k, atk: 0.004, bus: 'ambience' }); // crack
    // long rumble: lowpassed noise that sweeps down with a few swells
    const ctx = e.ctx!, nb = e.noise();
    if (nb) {
      try {
        const t = ctx.currentTime, dur = 3 + Math.min(3, dist / 500);
        const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
        const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.9; f.frequency.setValueAtTime(Math.min(900, lp), t); f.frequency.exponentialRampToValueAtTime(70, t + dur);
        const gn = ctx.createGain(); gn.gain.setValueAtTime(0.0001, t); gn.gain.exponentialRampToValueAtTime(1.1 * k, t + 0.12);
        for (let i = 1; i < 5; i++) gn.gain.exponentialRampToValueAtTime((0.35 + Math.random() * 0.65) * k, t + (i / 5) * dur * 0.85);
        gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        s.connect(f); f.connect(gn); gn.connect(e.bus('ambience')); s.start(t, Math.random()); s.stop(t + dur + 0.1);
        s.onended = () => { try { gn.disconnect(); } catch { /* ignore */ } };
      } catch { /* ignore */ }
    }
    e.play(U.rumble[(Math.random() * 2) | 0], { volume: 0.8 * k, rate: 0.5 + Math.random() * 0.15, lowpass: lp, bus: 'ambience' });
    thump(e, 0.5 * k, 0.05, 160);
    if (dist < 700) this.radio.duckFor(0.5, 2.5);
    void pos;
  }

  private mission(kind: string, id: string, text?: string) {
    const e = this.e;
    switch (kind) {
      case 'start':
        e.play(U.start, { volume: 0.5, bus: 'music' }); this.radio.duckFor(0.3, 3);
        this.tone({ type: 'triangle', f0: 330, dur: 0.18, vol: 0.18, delay: 0, bus: 'music' }); this.tone({ type: 'triangle', f0: 494, dur: 0.22, vol: 0.18, delay: 0.14, bus: 'music' });
        break;
      case 'objective': e.play(U.tick, { volume: 0.5 }); break;
      case 'checkpoint': e.play(U.checkpoint, { volume: 0.55, rate: 1.1 }); break;
      case 'offer': e.play(U.offer, { volume: 0.3 }); break;
      case 'pass':
        e.play(U.pass[(Math.random() * U.pass.length) | 0], { volume: 0.55, bus: 'music' }); this.radio.duckFor(0.25, 4);
        for (const [i, f] of [392, 494, 587, 784].entries()) this.tone({ type: 'triangle', f0: f, dur: 0.45, vol: 0.14, delay: 0.1 + i * 0.11, bus: 'music', lp: 3500 });
        break;
      case 'fail':
        this.radio.duckFor(0.3, 3);
        for (const [i, f] of [392, 349, 311, 233].entries()) this.tone({ type: 'sawtooth', f0: f, f1: f * 0.97, dur: 0.5, vol: 0.1, delay: i * 0.2, bus: 'music', lp: 1400 });
        e.play(D + 'lowDown.ogg', { volume: 0.4, delay: 0.1 });
        break;
      case 'abandon': e.play(U.abandon, { volume: 0.4 }); break;
      case 'phone':
        if (id === 'open') e.play(U.phoneOpen, { volume: 0.4 });
        else if (id === 'close') e.play(U.phoneClose, { volume: 0.4 });
        else { e.play(U.msg, { volume: 0.5 }); e.play(U.msg, { volume: 0.4, delay: 0.22, rate: 1.25 }); }
        break;
      default: break;
    }
    void text;
  }

  /** a few yelps scattered around the crowd position plus a murmur swell */
  private walla(at: THREE.Vector3, n: number) {
    const t = this.game.time;
    if (t < this.wallaCd || !this.e.ready) return;
    if (this.e.dist(at.x, at.y, at.z) > 110) return;
    this.wallaCd = t + 4;
    for (let i = 0; i < n; i++) {
      const p = new THREE.Vector3(at.x + (Math.random() - 0.5) * 26, at.y, at.z + (Math.random() - 0.5) * 26);
      setTimeout(() => yelp(this.e, p, Math.random() < 0.3, 0.22 + Math.random() * 0.12), 80 + Math.random() * 1100);
    }
    this.burst({ f0: 700, f1: 1100, q: 2.2, dur: 2.2, vol: 0.12, atk: 0.5, bus: 'ambience' });
  }

  private bark(p: THREE.Vector3, kind?: string) {
    const pitch = (kind && BARK_PITCH[kind]) || BARK_PITCH_DEFAULT;
    for (let i = 0; i < 2; i++) {
      const d = i * pitch.step, f = pitch.f0 + Math.random() * 60;
      this.tone({ type: 'sawtooth', f0: f, f1: f * 0.55, dur: pitch.dur, vol: 0.3, delay: d, pos: p, lp: 1400 });
      this.burst({ f0: Math.round(1100 * (pitch.f0 / BARK_PITCH_DEFAULT.f0)), q: 3, dur: pitch.dur * 0.77, vol: 0.18, delay: d, pos: p });
    }
  }

  private reloadSound(weapon: string, forceEnd = false) {
    const e = this.e;
    if (forceEnd) { e.play(U.clackB, { volume: 0.5, rate: 1.8 }); return; }
    void weapon;
  }

  private chatter() {
    const e = this.e;
    if (!e.ready) return;
    const gap = () => 0.07 + Math.random() * 0.11;
    let d = 0;
    this.burst({ f0: 2200, q: 0.8, dur: 0.07, vol: 0.12, type: 'highpass', delay: 0, bus: 'sfx' }); // squelch open
    const syll = 5 + ((Math.random() * 5) | 0);
    for (let i = 0; i < syll; i++) {
      const len = gap(), f = 120 + Math.random() * 90;
      this.tone({ type: 'sawtooth', f0: f, f1: f * (0.8 + Math.random() * 0.5), dur: len, vol: 0.07, delay: 0.1 + d, bus: 'sfx', lp: 2600 });
      this.burst({ f0: 900 + Math.random() * 900, q: 2, dur: len, vol: 0.06, delay: 0.1 + d });
      d += len + 0.03 + Math.random() * 0.05;
    }
    this.tone({ type: 'square', f0: 1250, dur: 0.07, vol: 0.05, delay: 0.14 + d, lp: 3000 });
    this.tone({ type: 'square', f0: 1250, dur: 0.07, vol: 0.05, delay: 0.26 + d, lp: 3000 });
    this.burst({ f0: 2400, q: 0.8, dur: 0.12, vol: 0.1, type: 'highpass', delay: 0.4 + d }); // squelch close
  }

  private hasBurble(spec: VehicleSpec): boolean {
    let b = this.burbleCache.get(spec.name);
    if (b === undefined) { b = profileFor(spec).burble && spec.enginePower / spec.mass >= 11; this.burbleCache.set(spec.name, b); }
    return b;
  }

  private poiPos(name: string): { x: number; z: number } | null {
    let p = this.poi.get(name);
    if (p === undefined) { const q = (this.game.city as any).rural?.pois?.find((o: any) => o.name === name); p = q ? { x: q.x, z: q.z } : null; this.poi.set(name, p); }
    return p;
  }

  /** Isla Fortuna: bridge wind + cable hum + expansion joints, harbour gulls / halyards / lap, ferry horn, beach-club music at night. */
  private island(dt: number, pv: Vehicle | null) {
    const g = this.game, e = this.e, now = e.now, pp = g.player.position, nav = RuralNav.get();
    const wind = ((g as any).weather?.cur?.wind ?? 0.2) as number, night = g.gfx.night as number;
    // --- bridge
    this.bChk -= dt;
    if (this.bChk <= 0 && nav) {
      this.bChk = 0.25;
      const br = nav.byName.get('Fortuna Bridge');
      if (br && nav.nearest(pp.x, pp.z, 18) && NR.road === br.id) this.bridgeK = Math.min(1, Math.max(0, (br.y[NR.idx] - 3) / 8)); else this.bridgeK = 0;
    }
    const bk = this.bridgeK, inCar = !!pv, sp = pv ? Math.abs(pv.speed) : 0;
    this.bridgeWind?.g.gain.setTargetAtTime(bk * (0.06 + 0.3 * wind + Math.min(0.2, sp / 150)) * (inCar ? 0.55 : 1), now, 0.5);
    this.bridgeWind?.f.frequency.setTargetAtTime(520 + wind * 500 + sp * 6, now, 0.5);
    this.hum?.gain.setTargetAtTime(bk * (inCar ? 0.012 : 0.03), now, 0.8);
    if (pv && bk > 0.3 && sp > 5) {
      this.jointD += sp * dt;
      if (this.jointD > 18) { // tyres over an expansion joint: da-dum
        this.jointD -= 18;
        const v = Math.min(1, sp / 25) * 0.3;
        this.tone({ f0: 100, f1: 46, dur: 0.1, vol: v, lp: 280 });
        this.tone({ f0: 90, f1: 44, dur: 0.12, vol: v * 0.8, lp: 260, delay: 0.1 + 14 / Math.max(sp, 8) * 0.12 });
        this.burst({ f0: 400, f1: 120, q: 0.8, dur: 0.08, vol: v * 0.5, type: 'lowpass' });
      }
    }
    // --- harbour
    const hb = this.poiPos('Puerto Fortuna');
    let hk = 0;
    if (hb) hk = Math.max(0, Math.min(1, 1 - (Math.hypot(pp.x - hb.x, pp.z - hb.z) - 40) / 150));
    this.lap?.g.gain.setTargetAtTime(hk * (inCar ? 0.08 : 0.2), now, 0.6);
    if (hb && hk > 0.12) {
      this.gullT -= dt; this.clinkT -= dt;
      if (this.gullT <= 0 && night < 0.6) {
        this.gullT = 3.5 + Math.random() * 6;
        const base = new THREE.Vector3(hb.x + (Math.random() - 0.5) * 80, 14 + Math.random() * 10, hb.z + (Math.random() - 0.5) * 60);
        for (let i = 0, n = 2 + ((Math.random() * 3) | 0); i < n; i++) this.tone({ f0: 2100 - i * 90, f1: 1250, dur: 0.25 + Math.random() * 0.1, vol: 0.16 * hk, delay: i * 0.33, pos: base, atk: 0.04, lp: 4200 });
      }
      if (this.clinkT <= 0) {
        this.clinkT = 0.25 + Math.random() * 0.9;
        const p = new THREE.Vector3(hb.x + (Math.random() - 0.5) * 70, 6 + Math.random() * 4, hb.z + (Math.random() - 0.5) * 50);
        this.tone({ f0: 2800 + Math.random() * 1500, dur: 0.09, vol: (0.05 + 0.08 * wind) * hk, atk: 0.002, pos: p });
      }
    }
    // --- ferry horn on departure (IslandMarine pilots it; poll its state machine)
    const marine = (g as any).marine as { ferry?: { position: THREE.Vector3 }; fs?: { st: string } } | undefined;
    const st = marine?.fs?.st ?? '';
    if (marine?.ferry && this.ferrySt === 'dock' && st === 'back') {
      const fp = this.tmp.copy(marine.ferry.position);
      for (const [d, dur] of [[0, 1.9], [2.6, 1.0]] as [number, number][]) {
        this.tone({ type: 'sawtooth', f0: 98, f1: 96, dur, vol: 0.5, delay: d, pos: fp, atk: 0.08, lp: 650, maxD: 900 });
        this.tone({ type: 'sawtooth', f0: 123, f1: 121, dur, vol: 0.35, delay: d, pos: fp, atk: 0.08, lp: 650, maxD: 900 });
      }
    }
    this.ferrySt = st;
    // --- Club Marea: house music bleeding out of the beach club at night
    const cl = this.poiPos('Club Marea');
    if (cl) {
      const d = Math.hypot(pp.x - cl.x, pp.z - cl.z), prox = Math.max(0, 1 - d / 190), nk = Math.max(0, Math.min(1, (night - 0.3) / 0.4));
      const vol = 1.1 * nk * prox * prox;
      if (vol > 0.01) {
        this.clubLow = 0;
        if (!this.club.alive) this.club = e.loop(O + 'music/house_funky.mp3', { volume: 0, position: this.tmp.set(cl.x + 4, 6, cl.z), bus: 'music', filter: 1200, randomStart: true });
        this.club.setVolume(vol, 0.4); this.club.setFilter((700 + 7000 * prox * prox) * (inCar ? 0.45 : 1), 0.3);
      } else if (this.club.alive && (this.clubLow += dt) > 2.5) this.club.stop();
    }
  }

  // ---------------- per frame ----------------
  update(dt: number, pv: Vehicle | null) {
    const g = this.game, e = this.e, now = e.now, pp = g.player.position;
    if (!e.ready) return;
    const wx = (g as any).weather?.cur as { rain: number; storm: number; wind: number } | undefined;
    const rain = wx?.rain ?? 0, storm = wx?.storm ?? 0, wind = wx?.wind ?? 0;

    // rain + roof patter + howl
    if (this.rainA) {
      const inCar = !!pv;
      this.rainA.g.gain.setTargetAtTime(rain * (inCar ? 0.17 : 0.42), now, 0.6);
      this.rainA.f2?.frequency.setTargetAtTime(inCar ? 1900 : 9000, now, 0.3);
      this.roof?.g.gain.setTargetAtTime(inCar ? rain * 0.12 : 0, now, 0.4);
      this.roof?.f.frequency.setTargetAtTime(1100 + (pv ? Math.abs(pv.speed) * 6 : 0), now, 0.3);
      const k = Math.max(0, (wind - 0.35) / 0.65) * (0.35 + 0.65 * storm);
      this.howl?.g.gain.setTargetAtTime(k * (inCar ? 0.09 : 0.2), now, 0.8);
      this.howl?.f.frequency.setTargetAtTime(480 + wind * 380, now, 1);
    }

    this.island(dt, pv);

    // nitro jet
    const nitro = !!(g as any).nitroActive && !!pv;
    this.nitroK += ((nitro ? 1 : 0) - this.nitroK) * Math.min(1, dt * (nitro ? 3.5 : 2));
    if (this.nitroK > 0.03) {
      if (!this.nitro.alive) { this.nitro = e.loop(U.thruster, { volume: 0, bus: 'sfx', filter: 1500 }); if (nitro) e.play(U.launch, { volume: 0.5, rate: 1.1 }); }
      this.nitro.setVolume(0.6 * this.nitroK, 0.05); this.nitro.setRate(0.7 + 0.7 * this.nitroK, 0.1); this.nitro.setFilter(900 + 5000 * this.nitroK, 0.1);
    } else if (this.nitro.alive) this.nitro.stop();

    // rocket in flight
    const rockets = (g as any).weapons?.rockets as { mesh: { position: THREE.Vector3 } }[] | undefined;
    if (rockets && rockets.length) {
      const r = rockets[0];
      if (!this.rocket.alive) this.rocket = e.loop(U.rocketLoop, { volume: 0, position: r.mesh.position, rate: 1.25 });
      this.rocket.setPosition(r.mesh.position); this.rocket.setVolume(0.55, 0.05);
    } else if (this.rocket.alive) this.rocket.stop();

    // weapon reload / dry-fire clicks
    const w = (g as any).weapons as { current: number; reloading: number; ammo: number[]; reserve: number[] } | undefined;
    if (w && !pv) {
      if (w.reloading > 0 && this.prevReload <= 0) { e.play(U.clackA, { volume: 0.5, rate: 1.5 }); }
      else if (w.reloading <= 0 && this.prevReload > 0) { e.play(w.current === 3 ? U.pump : U.clackB, { volume: 0.55, rate: w.current === 3 ? 1.1 : 1.9 }); if (w.current !== 3) e.play(U.clackA, { volume: 0.4, rate: 1.2, delay: 0.1 }); }
      this.prevReload = w.reloading;
      if (w.current > 0 && w.ammo[w.current] <= 0 && !(w.reserve[w.current] > 0) && g.input.mousePressed[0] && g.input.locked) e.play(U.dry, { volume: 0.5, rate: 0.7 });
    } else this.prevReload = 0;

    // turbo blow-off / backfire for sporty cars (player + nearby AI)
    for (const v of g.vehicles) {
      if (v.destroyed || (v.driver === null) || !this.hasBurble(v.spec)) continue;
      const vp = v.position;
      if (Math.abs(vp.x - pp.x) > 70 || Math.abs(vp.z - pp.z) > 70) continue;
      const thr = Math.abs(v.input.throttle), prev = this.prevThr.get(v) ?? 0;
      this.prevThr.set(v, thr);
      const cd = (this.popCd.get(v) ?? 0) - dt;
      this.popCd.set(v, cd);
      if (prev > 0.6 && thr < 0.15 && Math.abs(v.speed) > 12 && cd <= 0) {
        this.popCd.set(v, 0.9);
        const p = this.tmp.copy(vp);
        this.burst({ f0: 6500, f1: 2500, q: 0.9, dur: 0.38, vol: 0.18, atk: 0.02, pos: p }); // turbo "pssh"
        if (Math.random() < 0.7) { const b = this.pops[(Math.random() * this.pops.length) | 0]; if (b) e.play(b, { volume: 0.4, position: p, rateJitter: 0.15, delay: 0.12 }); }
      }
    }
    if (g.frame % 900 === 0) for (const v of this.prevThr.keys()) if (!g.vehicles.includes(v)) { this.prevThr.delete(v); this.popCd.delete(v); }

    // police radio chatter while wanted
    const lvl = ((g as any).wanted?.level ?? 0) as number;
    if (lvl > 0) {
      this.chatterT -= dt;
      if (this.chatterT <= 0) { this.chatter(); this.chatterT = Math.max(3, 14 - lvl * 2.2) + Math.random() * 5; }
    } else this.chatterT = Math.min(this.chatterT, 5);

    // fleeing-crowd walla (several peds in flee state nearby)
    this.pedT -= dt;
    if (this.pedT <= 0) {
      this.pedT = 0.7;
      const peds = (g as any).pedestrians?.peds as { state: string; alive?: boolean; position: THREE.Vector3 }[] | undefined;
      if (peds) {
        let n = 0, cx = 0, cz = 0;
        for (const p of peds) if (p.state === 'flee' && Math.abs(p.position.x - pp.x) < 60 && Math.abs(p.position.z - pp.z) < 60) { n++; cx += p.position.x; cz += p.position.z; }
        if (n >= 3) this.walla(this.tmp.set(cx / n, 1.2, cz / n), Math.min(5, n));
      }
    }

    // low-health heartbeat
    const hp = g.player.health;
    if (hp > 0 && hp < 30 && !g.dead) {
      this.heartT -= dt;
      if (this.heartT <= 0) {
        const k = 1 - hp / 30; this.heartT = 1.05 - 0.35 * k;
        this.tone({ f0: 70, f1: 45, dur: 0.14, vol: 0.28 + 0.3 * k, lp: 200, bus: 'sfx' });
        this.tone({ f0: 62, f1: 40, dur: 0.16, vol: 0.2 + 0.25 * k, lp: 200, delay: 0.19, bus: 'sfx' });
      }
    } else this.heartT = 0;
  }
}
