import * as THREE from 'three';
import type { Game } from '../core/Game';
import { AudioEngine, BusName } from './AudioEngine';
import { INTERIORS } from '../world/Interiors';
import { beachSpots } from '../world/BeachLife';

/** Pier fair centre (Sunset Pier / Bay Wheel) and the hours it is lit and noisy. */
const FAIR = { x: 150, y: 6, z: 720 };
const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

interface Layer { name: string; g: GainNode; target: number; stop: () => void; tick?: (t: number) => void; pan?: PannerNode; lowT: number; }

/**
 * Places audio, all procedural WebAudio (no samples): interior muffling (-12 dB + low-pass on outdoor ambience / traffic) with per-room tone
 * (store fridge hum + faint radio, diner jukebox + dishes, hotel lobby pad), interior door sounds, daytime beach (crowd murmur, laughter,
 * volleyball thumps, bar clinks) and the night pier fair (calliope loop, crowd, booth bells). Original tunes written for this game.
 */
export class AudioPlaces {
  /** 0 outdoors .. 1 fully inside a room */
  indoorK = 0;
  room: string | null = null;
  /** multiplier for outdoor world sounds routed outside the ambience bus (traffic, sirens): 12 dB down when fully indoors */
  outK = 1;
  private layers = new Map<string, Layer>();
  private roomChk = 0; private doorPrev = new Map<string, number>();
  private beachT = { laugh: 3, thump: 2, clink: 2, rally: 0, bell: 4, dish: 2 };
  bd = 999; private beachK = 0; private beachKind: 'court' | 'bar' | '' = ''; private bx = 0; private bz = 0; private fairK = 0; private fairD = 999;
  private dayK = 0; private probeT = 0;
  private tmpV = new THREE.Vector3();

  constructor(private game: Game, private e: AudioEngine) {}

  // ---------------- tiny synth kit ----------------
  private dest(bus: BusName, pos?: { x: number; y: number; z: number }): { node: AudioNode; done: (s: number) => void } {
    const e = this.e;
    if (!pos) return { node: e.bus(bus), done: () => {} };
    const p = e.makePanner(pos.x, pos.y, pos.z, false); p.connect(e.bus(bus));
    return { node: p, done: (s) => setTimeout(() => { try { p.disconnect(); } catch { /* ignore */ } }, (s + 0.4) * 1000) };
  }
  private note(dst: AudioNode, f: number, t: number, dur: number, vol: number, type: OscillatorType = 'triangle', lp = 0, atk = 0.01, f1?: number) {
    const ctx = this.e.ctx!;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + atk); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let n: AudioNode = o; o.connect(g); n = g;
    if (lp) { const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; n.connect(fl); n = fl; }
    n.connect(dst); o.start(t); o.stop(t + dur + 0.05);
  }
  private nb(dst: AudioNode, t: number, dur: number, vol: number, f0: number, f1: number, q = 1, type: BiquadFilterType = 'bandpass') {
    const e = this.e, ctx = e.ctx!, buf = e.noise(); if (!buf) return;
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.01, dur / 3)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(dst); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
  }
  private clink(dst: AudioNode, t: number, vol: number) {
    const f = 2400 + Math.random() * 2600;
    this.note(dst, f, t, 0.14, vol, 'sine', 0, 0.001); this.note(dst, f * 1.58, t, 0.1, vol * 0.6, 'sine', 0, 0.001); this.note(dst, f * 2.9, t, 0.06, vol * 0.3, 'sine', 0, 0.001);
  }
  /** continuous noise bed through bandpass; returns nodes for later disposal */
  private bed(dst: AudioNode, f: number, q: number, type: BiquadFilterType = 'bandpass') {
    const e = this.e, ctx = e.ctx!, buf = e.noise()!;
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(0, Math.random() * 1.5);
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 1; s.connect(fl); fl.connect(g); g.connect(dst);
    return { s, fl, g };
  }

  // ---------------- layer management ----------------
  private ensure(name: string, bus: BusName, build: (dst: AudioNode) => { stop: () => void; tick?: (t: number) => void }, pos?: { x: number; y: number; z: number }): Layer {
    let l = this.layers.get(name);
    if (l) return l;
    const ctx = this.e.ctx!, g = ctx.createGain(); g.gain.value = 0;
    let pan: PannerNode | undefined;
    if (pos) { pan = this.e.makePanner(pos.x, pos.y, pos.z, false); g.connect(pan); pan.connect(this.e.bus(bus)); } else g.connect(this.e.bus(bus));
    const b = build(g);
    l = { name, g, target: 0, stop: () => { b.stop(); try { g.disconnect(); pan?.disconnect(); } catch { /* ignore */ } }, tick: b.tick, pan, lowT: 0 };
    this.layers.set(name, l);
    return l;
  }
  private setT(name: string, target: number) {
    const l = this.layers.get(name); if (!l) return;
    if (Math.abs(l.target - target) < 0.004 && (target > 0 || l.target === 0)) return;
    l.target = target; l.g.gain.setTargetAtTime(target, this.e.now, 0.6);
  }
  private reap(dt: number) {
    for (const [k, l] of this.layers) {
      if (l.target > 0.0005) { l.lowT = 0; continue; }
      l.lowT += dt;
      if (l.lowT > 3) { l.stop(); this.layers.delete(k); }
    }
  }
  /** lowercase layer names with target / live gain (for game.audio.debug()) */
  debugLayers() { return [...this.layers.values()].map((l) => ({ name: l.name, target: +l.target.toFixed(3), gain: +l.g.gain.value.toFixed(3) })); }
  lastError = '';
  tod = 0;
  private guard(zone: string, f: () => void) { try { f(); } catch (err: any) { const m = zone + ': ' + (err?.stack ?? err); if (m !== this.lastError) { this.lastError = m; console.warn('AudioPlaces', m); } } }
  debugState() { return { lastError: this.lastError, tod: +this.tod.toFixed(2), listener: [Math.round(this.e.lx), Math.round(this.e.ly), Math.round(this.e.lz)], room: this.room, indoorK: +this.indoorK.toFixed(2), outdoorTrafficGain: +this.outK.toFixed(2), dayK: +this.dayK.toFixed(2), beach: { kind: this.beachKind, k: +this.beachK.toFixed(2), dist: Math.round(this.bd) }, fair: { k: +this.fairK.toFixed(2), dist: Math.round(this.fairD) } }; }

  // ---------------- tunes (original) ----------------
  /** scheduler: calls `play(step, time)` for every step due within the next 0.35 s */
  private seq(stepDur: number, play: (n: number, t: number) => void) {
    let next = 0, n = 0;
    return (ctxT: number) => {
      if (next < ctxT - 0.5) next = ctxT + 0.05;
      while (next < ctxT + 0.35) { play(n++, next); next += stepDur; }
    };
  }

  private jukebox(dst: AudioNode) {
    const bpm = 118, step = 60 / bpm / 3;
    const roots = [0, 0, 0, 0, 5, 5, 0, 0, 7, 5, 0, 7], blues = [0, 3, 5, 6, 7, 10, 12, 15];
    const lpg = this.e.ctx!.createBiquadFilter(); lpg.type = 'lowpass'; lpg.frequency.value = 3200; lpg.connect(dst);
    const hash = (a: number) => { const s = Math.sin(a * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
    const run = this.seq(step, (n, t) => {
      const bar = Math.floor(n / 12) % 12, st = n % 12, beat = Math.floor(st / 3), sub = st % 3, root = roots[bar], F = 41;
      if (sub === 0) { // walking bass
        const iv = [0, 4, 7, 9][beat]; this.note(lpg, mtof(F + root + iv), t, 0.3, 0.22, 'triangle', 700, 0.01);
        this.nb(lpg, t, 0.07, 0.05, 7000, 6000, 1, 'highpass'); // ride
      } else if (sub === 2) this.nb(lpg, t, 0.06, 0.035, 7500, 6500, 1, 'highpass');
      if (sub === 0 && (beat === 1 || beat === 3)) for (const iv of [0, 4, 10]) this.note(lpg, mtof(F + 24 + root + iv), t + 0.01, 0.22, 0.045, 'square', 1500, 0.01); // organ stab
      if ((sub === 0 || sub === 2) && hash(n * 0.37 + Math.floor(n / 48)) < 0.55) {
        const k = Math.floor(hash(n + 7.3 + Math.floor(n / 24) * 3) * blues.length);
        this.note(lpg, mtof(F + 36 + blues[k]), t, sub === 2 ? 0.16 : 0.26, 0.07, 'square', 2400, 0.012);
      }
      if (hash(n * 1.7) < 0.03) this.nb(lpg, t, 0.012, 0.05, 3000, 2500, 0.7, 'highpass'); // vinyl tick
    });
    return { stop: () => { try { lpg.disconnect(); } catch { /* ignore */ } }, tick: () => run(this.e.now) };
  }

  /** store: compressor hum + a faint radio playing a little pentatonic jingle through a small speaker */
  private storeTone(dst: AudioNode) {
    const ctx = this.e.ctx!, oscs: OscillatorNode[] = [];
    const hum = ctx.createGain(); hum.gain.value = 0.5; hum.connect(dst);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 220; lp.connect(hum);
    for (const [f, tp, v] of [[50, 'sawtooth', 0.05], [100, 'sine', 0.06], [150, 'sine', 0.02]] as [number, OscillatorType, number][]) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = tp; o.frequency.value = f; g.gain.value = v; o.connect(g); g.connect(lp); o.start(); oscs.push(o);
    }
    const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 0.07; lg.gain.value = 0.25; lfo.connect(lg); lg.connect(hum.gain); lfo.start(); oscs.push(lfo); // compressor cycling
    const rad = ctx.createBiquadFilter(); rad.type = 'bandpass'; rad.frequency.value = 1400; rad.Q.value = 0.6; rad.connect(dst);
    const pent = [0, 2, 4, 7, 9, 12, 9, 7], run = this.seq(0.3, (n, t) => { const m = pent[(n * 3 + (n >> 3)) % pent.length]; if (n % 4 !== 3) this.note(rad, mtof(60 + m), t, 0.26, 0.022, 'square', 0, 0.02); });
    const st = this.bed(rad, 2200, 0.5); st.g.gain.value = 0.004; // static
    return { stop: () => { for (const o of oscs) { try { o.stop(); } catch { /* ignore */ } } try { st.s.stop(); } catch { /* ignore */ } }, tick: () => run(this.e.now) };
  }

  /** lobby: soft pad over a slow I - vi - IV - V6 loop, with the odd glassy chime */
  private lobbyTone(dst: AudioNode) {
    const ctx = this.e.ctx!, oscs: OscillatorNode[] = [];
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 800; lp.Q.value = 0.4; lp.connect(dst);
    const voices: OscillatorNode[] = [];
    for (let i = 0; i < 8; i++) { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = i % 2 ? 'triangle' : 'sawtooth'; o.detune.value = (i % 2 ? 1 : -1) * (4 + i); g.gain.value = 0.018; o.frequency.value = 220; o.connect(g); g.connect(lp); o.start(); voices.push(o); oscs.push(o); }
    const trem = ctx.createOscillator(), tg = ctx.createGain(); trem.frequency.value = 0.12; tg.gain.value = 250; trem.connect(tg); tg.connect(lp.frequency); trem.start(); oscs.push(trem);
    const chords = [[48, 55, 59, 64], [45, 52, 60, 64], [41, 53, 57, 64], [43, 55, 59, 62]];
    let ci = -1, nextC = 0, chime = 4;
    const bed = this.bed(dst, 500, 0.4); bed.g.gain.value = 0.02; // faint murmur
    return {
      stop: () => { for (const o of oscs) { try { o.stop(); } catch { /* ignore */ } } try { bed.s.stop(); } catch { /* ignore */ } },
      tick: () => {
        const t = this.e.now;
        if (t >= nextC) { ci = (ci + 1) % 4; nextC = t + 7; const c = chords[ci]; voices.forEach((o, i) => o.frequency.setTargetAtTime(mtof(c[(i >> 1) % 4]), t, 1.2)); }
        if (t > chime) { chime = t + 8 + Math.random() * 8; const m = 84 + [0, 2, 4, 7, 9][(Math.random() * 5) | 0]; this.note(dst, mtof(m), t, 1.8, 0.03, 'sine', 0, 0.005); this.note(dst, mtof(m) * 2.01, t, 0.9, 0.01, 'sine', 0, 0.005); }
      },
    };
  }

  /** fairground calliope: steam-organ waltz (bright pipes, oom-pah bass), looping 8 bars */
  private calliope(dst: AudioNode) {
    const mel = [[76, 79, 84, 79, 76, 79], [74, 79, 83, 79, 74, 79], [76, 79, 84, 88, 84, 79], [74, 77, 79, 83, 79, 74], [77, 81, 84, 81, 77, 81], [76, 79, 84, 83, 81, 79], [74, 79, 83, 86, 83, 79], [84, 79, 76, 79, 72, -1]];
    const chords = [[60, 64, 67], [59, 62, 67], [60, 64, 67], [59, 62, 67], [60, 65, 69], [60, 64, 67], [59, 62, 67], [60, 64, 67]], bass = [36, 31, 36, 31, 29, 36, 31, 36];
    const ctx = this.e.ctx!, pipes = ctx.createBiquadFilter(); pipes.type = 'lowpass'; pipes.frequency.value = 4200; pipes.connect(dst);
    const run = this.seq(0.2, (n, t) => {
      const bar = Math.floor(n / 6) % 8, i = n % 6, m = mel[bar][i];
      if (m > 0) { this.note(pipes, mtof(m), t, 0.22, 0.05, 'square', 0, 0.012); this.note(pipes, mtof(m) * 1.004, t, 0.2, 0.025, 'sawtooth', 0, 0.012); this.nb(pipes, t, 0.05, 0.012, 3000, 2200, 0.8); } // breathy pipe
      if (i === 0) this.note(pipes, mtof(bass[bar]), t, 0.34, 0.1, 'triangle', 600, 0.01);
      if (i === 2 || i === 4) for (const c of chords[bar]) this.note(pipes, mtof(c), t, 0.16, 0.026, 'square', 2500, 0.008);
    });
    return { stop: () => { try { pipes.disconnect(); } catch { /* ignore */ } }, tick: () => run(this.e.now) };
  }

  private crowd(dst: AudioNode, vol = 1) {
    const a = this.bed(dst, 650, 0.7), b = this.bed(dst, 1500, 0.5), ctx = this.e.ctx!;
    a.g.gain.value = 0.28 * vol; b.g.gain.value = 0.1 * vol;
    const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = 0.31; lg.gain.value = 0.1 * vol; lfo.connect(lg); lg.connect(a.g.gain); lfo.start();
    const lfo2 = ctx.createOscillator(), lg2 = ctx.createGain(); lfo2.frequency.value = 0.83; lg2.gain.value = 0.05 * vol; lfo2.connect(lg2); lg2.connect(b.g.gain); lfo2.start();
    return { stop: () => { for (const x of [a.s, b.s, lfo, lfo2]) { try { x.stop(); } catch { /* ignore */ } } } };
  }

  // ---------------- one-shots ----------------
  private laugh(bus: BusName, pos: { x: number; y: number; z: number }, vol: number) {
    const t = this.e.now + 0.02, d = this.dest(bus, pos), base = 190 + Math.random() * 120 + (Math.random() < 0.4 ? 90 : 0), n = 3 + ((Math.random() * 4) | 0);
    const ctx = this.e.ctx!;
    for (let i = 0; i < n; i++) { // "ha ha ha": voiced pulses through a vowel-ish bandpass pair
      const tt = t + i * 0.17, f = base * (1.12 - i * 0.04);
      const o = ctx.createOscillator(), g = ctx.createGain(), f1 = ctx.createBiquadFilter(), f2 = ctx.createBiquadFilter();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(f * 1.1, tt); o.frequency.exponentialRampToValueAtTime(f * 0.9, tt + 0.12);
      f1.type = 'bandpass'; f1.frequency.value = 800; f1.Q.value = 4; f2.type = 'bandpass'; f2.frequency.value = 1300; f2.Q.value = 5;
      g.gain.setValueAtTime(0.0001, tt); g.gain.exponentialRampToValueAtTime(vol * (1 - i * 0.12), tt + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, tt + 0.13);
      o.connect(f1); o.connect(f2); f1.connect(g); f2.connect(g); g.connect(d.node); o.start(tt); o.stop(tt + 0.16);
    }
    d.done(n * 0.17 + 0.3);
  }
  private thump(pos: { x: number; y: number; z: number }, vol: number, delay = 0) {
    const t = this.e.now + delay, d = this.dest('ambience', pos);
    this.note(d.node, 150, t, 0.11, vol, 'sine', 0, 0.002, 60); this.nb(d.node, t, 0.05, vol * 0.5, 1800, 900, 0.8); d.done(0.2 + delay);
  }
  private doorSound(kind: 'swing' | 'slide', open: boolean, shop: boolean, pos: { x: number; y: number; z: number }) {
    const t = this.e.now + 0.01, d = this.dest('sfx', pos);
    if (open) {
      if (kind === 'slide') { this.nb(d.node, t, 0.7, 0.1, 500, 1400, 1.5); this.note(d.node, 120, t, 0.7, 0.03, 'sawtooth', 400, 0.1, 160); }
      else { this.note(d.node, 170, t, 0.35, 0.05, 'sawtooth', 700, 0.04, 230); this.nb(d.node, t + 0.02, 0.05, 0.1, 2500, 1800, 1.2); }
      if (shop) { this.note(d.node, 1760, t + 0.03, 0.9, 0.07, 'sine', 0, 0.002); this.note(d.node, 2349, t + 0.18, 1.1, 0.06, 'sine', 0, 0.002); this.note(d.node, 3520, t + 0.03, 0.4, 0.015, 'sine', 0, 0.002); }
    } else {
      if (kind === 'slide') this.nb(d.node, t, 0.45, 0.08, 1300, 450, 1.5);
      this.note(d.node, 95, t + (kind === 'slide' ? 0.35 : 0), 0.16, 0.16, 'sine', 0, 0.003, 48); this.nb(d.node, t + (kind === 'slide' ? 0.35 : 0), 0.07, 0.12, 1200, 400, 0.8, 'lowpass');
    }
    d.done(1.5);
  }

  // ---------------- per-frame ----------------
  update(dt: number) {
    const e = this.e, g = this.game, live = e.ready && !!e.ctx;
    const t = live ? e.now : 0, h = g.gfx.timeOfDay as number;
    this.tod = h;
    // zone distances / gates are computed every frame, even before the audio context is unlocked, so debug() is always truthful
    const pp = g.player.position;
    this.fairD = Math.hypot(pp.x - FAIR.x, pp.z - FAIR.z);
    this.dayK = Math.min(1, Math.max(0, (h - 7.5) / 1.5)) * Math.min(1, Math.max(0, (20 - h) / 1.5));
    this.probeT -= dt; if (this.probeT <= 0) { this.probeT = 0.25; this.guard('beach', () => this.beachProbe()); }
    // ---- which room is the camera in?
    this.roomChk -= dt;
    if (this.roomChk <= 0) {
      this.guard('room', () => {
      this.roomChk = 0.15;
      let r: string | null = null;
      for (const it of INTERIORS) {
        const a = it.min, b = it.max, x = e.lx, y = e.ly, z = e.lz;
        if (x > a.x - 0.2 && x < b.x + 0.2 && y > a.y - 0.5 && y < b.y + 0.5 && z > a.z - 0.2 && z < b.z + 0.2) { r = it.name; break; }
      }
      this.room = r;
      });
    }
    if (!live) return;
    this.reap(dt);

    this.indoorK += ((this.room ? 1 : 0) - this.indoorK) * Math.min(1, dt * 4);
    if (this.indoorK < 0.003) this.indoorK = 0;
    this.outK = 1 - 0.75 * this.indoorK; // -12 dB
    e.setIndoor(this.indoorK);

    // ---- room tone
    const nm = (this.room ?? '').toLowerCase();
    const kind = nm.includes('diner') ? 'diner' : nm.includes('lobby') || nm.includes('hotel') ? 'lobby' : /pantry|store|mart|market|shop|gun|cloth|garage/.test(nm) ? 'store' : '';
    for (const k of ['store', 'diner', 'lobby']) {
      const on = kind === k;
      if (on) {
        const l = this.ensure('room:' + k, 'sfx', (dst) => k === 'diner' ? this.dinerTone(dst) : k === 'lobby' ? this.lobbyTone(dst) : this.storeTone(dst));
        void l;
      }
      this.setT('room:' + k, on ? (k === 'diner' ? 0.9 : k === 'lobby' ? 1 : 1) : 0);
    }
    for (const l of this.layers.values()) if (l.target > 0 && l.tick) l.tick(t);

    // ---- interior doors
    this.guard('doors', () => { for (const it of INTERIORS) {
      for (let i = 0; i < it.doors.length; i++) {
        const dr = it.doors[i], key = it.name + '#' + i, prev = this.doorPrev.get(key) ?? 0;
        if (e.dist(dr.x, dr.y, dr.z) < 45) {
          if (prev < 0.03 && dr.open >= 0.03 && dr.target > 0) this.doorSound(dr.kind, true, it.name.toLowerCase().includes('pantry'), dr);
          else if (prev > 0.04 && dr.open <= 0.01) this.doorSound(dr.kind, false, false, dr);
        }
        this.doorPrev.set(key, dr.open);
      }
    } });

    // ---- beach by day: murmur, laughter, volleyball thumps, bar clinks
    const bk = this.beachK * this.dayK;
    if (bk > 0.02) {
      const l = this.ensure('beach:crowd', 'ambience', (dst) => this.crowd(dst, 1), { x: this.bx, y: 1.5, z: this.bz });
      this.setT('beach:crowd', 0.22 * bk);
      if (l.pan) { l.pan.positionX.value = this.bx; l.pan.positionY.value = 1.5; l.pan.positionZ.value = this.bz; }
      const T = this.beachT, p = { x: this.bx, y: 1.6, z: this.bz };
      T.laugh -= dt; if (T.laugh <= 0) { T.laugh = 4 + Math.random() * 8; this.laugh('ambience', { x: p.x + (Math.random() - 0.5) * 14, y: 1.6, z: p.z + (Math.random() - 0.5) * 14 }, 0.05 * bk); }
      if (this.beachKind === 'court') {
        T.thump -= dt; if (T.rally > 0) { if (T.thump <= 0) { T.rally--; T.thump = 0.7 + Math.random() * 0.5; this.thump({ x: p.x + (Math.random() - 0.5) * 8, y: 1.5, z: p.z + (Math.random() - 0.5) * 10 }, 0.22 * bk); } }
        else if (T.thump <= 0) { T.rally = 3 + ((Math.random() * 5) | 0); T.thump = 0.5; }
      } else { T.clink -= dt; if (T.clink <= 0) { T.clink = 1.5 + Math.random() * 4; const d = this.dest('ambience', p); this.clink(d.node, e.now, 0.05 * bk); d.done(0.5); } }
    } else this.setT('beach:crowd', 0);

    // ---- pier fair at night 19:00 - 01:00
    const lit = h >= 19 || h < 1;
    this.fairK = lit ? Math.max(0, 1 - this.fairD / 260) : 0;
    this.fairK *= this.fairK;
    if (this.fairK > 0.01) {
      this.ensure('fair:calliope', 'ambience', (dst) => this.calliope(dst), FAIR);
      this.ensure('fair:crowd', 'ambience', (dst) => this.crowd(dst, 1), FAIR);
      this.setT('fair:calliope', 0.9 * this.fairK); this.setT('fair:crowd', 0.55 * this.fairK);
      const T = this.beachT;
      T.bell -= dt; if (T.bell <= 0) { T.bell = 2.5 + Math.random() * 5; const d = this.dest('ambience', { x: FAIR.x + (Math.random() - 0.5) * 40, y: FAIR.y, z: FAIR.z + (Math.random() - 0.5) * 30 }), f = 1700 + Math.random() * 1200; this.note(d.node, f, e.now, 1.1, 0.12 * this.fairK, 'sine', 0, 0.002); this.note(d.node, f * 1.5, e.now + 0.05, 0.8, 0.08 * this.fairK, 'sine', 0, 0.002); d.done(1.3); }
      T.laugh -= dt * 0.5;
    } else { this.setT('fair:calliope', 0); this.setT('fair:crowd', 0); }
  }

  /** diner: jukebox + dishes clatter + the odd table laugh */
  private dinerTone(dst: AudioNode) {
    const jb = this.jukebox(dst);
    let dish = 2, chat = 5; const t0 = this;
    return {
      stop: jb.stop,
      tick: () => {
        jb.tick();
        const t = t0.e.now;
        if (t > dish) { dish = t + 2 + Math.random() * 5; const n = 1 + ((Math.random() * 4) | 0); for (let i = 0; i < n; i++) t0.clink(dst, t + i * (0.05 + Math.random() * 0.09), 0.06); t0.nb(dst, t, 0.12, 0.03, 1800, 900, 1.2); }
        if (t > chat) { chat = t + 9 + Math.random() * 10; t0.laugh('sfx', { x: t0.e.lx + (Math.random() - 0.5) * 8, y: 1.4, z: t0.e.lz + (Math.random() - 0.5) * 8 }, 0.035); }
      },
    };
  }

  private beachProbe() {
    const pp = this.game.player.position;
    let best = 999, bx = 0, bz = 0, kind: 'court' | 'bar' | '' = '';
    const sp = beachSpots();
    for (let i = 0; i < sp.courts.length; i += 3) { const d = Math.hypot(sp.courts[i] - pp.x, sp.courts[i + 1] - pp.z); if (d < best) { best = d; bx = sp.courts[i]; bz = sp.courts[i + 1]; kind = 'court'; } }
    for (let i = 0; i < sp.bars.length; i += 3) { const d = Math.hypot(sp.bars[i] - pp.x, sp.bars[i + 1] - pp.z) - 8; if (d < best) { best = d; bx = sp.bars[i]; bz = sp.bars[i + 1]; kind = 'bar'; } }
    this.bd = best; this.bx = bx; this.bz = bz; this.beachKind = best < 90 ? kind : ''; this.beachK = Math.max(0, 1 - best / 90);
  }
}
