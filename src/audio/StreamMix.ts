import type { Game } from '../core/Game';
import { AudioEngine } from './AudioEngine';

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const Q: Record<string, number[]> = { min7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], dom7: [0, 4, 7, 10], min9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14] };
type Prog = [number, string][];
/** progressions as [semitones above the key root, chord quality] */
const PROGS: Record<string, Prog[]> = {
  dawn: [[[0, 'min9'], [8, 'maj9'], [3, 'maj9'], [10, 'dom7']], [[0, 'min9'], [5, 'min7'], [10, 'dom7'], [3, 'maj9']], [[0, 'min7'], [3, 'maj9'], [8, 'maj9'], [7, 'min7']]],
  day: [[[0, 'maj9'], [7, 'dom7'], [9, 'min7'], [5, 'maj7']], [[0, 'maj7'], [9, 'min7'], [2, 'min7'], [7, 'dom7']], [[0, 'maj9'], [5, 'maj7'], [9, 'min7'], [7, 'dom7']]],
  night: [[[0, 'min7'], [8, 'maj7'], [3, 'maj7'], [10, 'dom7']], [[0, 'min7'], [5, 'min7'], [8, 'maj7'], [10, 'dom7']], [[0, 'min9'], [3, 'maj7'], [10, 'dom7'], [8, 'maj7']]],
};
interface MoodDef { bpm: number; keys: number[]; swing: number; kick: number[]; snare: number[]; hat: number; arp: number; bass: number[]; pad: number }
const MOOD: Record<'dawn' | 'day' | 'night', MoodDef> = {
  dawn: { bpm: 74, keys: [57, 55, 53, 60], swing: 0.12, kick: [0, 10], snare: [8], hat: 2, arp: 0, bass: [0, 7, 11], pad: 0.22 },
  day: { bpm: 98, keys: [60, 62, 57, 65], swing: 0.04, kick: [0, 4, 8, 12], snare: [4, 12], hat: 2, arp: 1, bass: [0, 6, 10], pad: 0.18 },
  night: { bpm: 106, keys: [57, 52, 55, 50], swing: 0, kick: [0, 4, 8, 12], snare: [4, 12], hat: 2, arp: 2, bass: [0, 3, 6, 10, 14], pad: 0.2 },
};
type MoodName = keyof typeof MOOD;

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/**
 * Stream mix: a continuous generative lo-fi / synthwave score (warm pads with chorus, sidechained bass + soft drums, gentle plucks,
 * reverb + dotted delay sends) that is the dominant, comfortable element on the ?auto stream. Mellow at dawn, upbeat by day, neon at night,
 * seeded variation (key + progression) per mood. All sources are soft (sine / triangle, low-passed); nothing bare or bright.
 */
export class StreamMix {
  on = false; userSet = false;
  private nodes: { bed: GainNode; duck: GainNode; sc: GainNode; pad: GainNode; rev: ConvolverNode; dly: DelayNode; revIn: GainNode; dlyIn: GainNode; chor: DelayNode[]; lfo: OscillatorNode } | null = null;
  private mood: MoodName = 'night'; private pending: MoodName = 'night'; private r = rng(1); private key = 57; private prog: Prog = PROGS.night[0]; private bars = 0;
  private n = 0; private next = 0; private seedN = 1; private chkT = 0; private duckT = 0; private lastLoud = 0;
  bedGain = 1; voices = 0;
  /** overall bed level (linear, before the music bus); calibrated with tools/qa against a -20 dBFS RMS bed target */
  static LEVEL = 2.3;

  constructor(private game: Game, private e: AudioEngine) {
    game.bus.on('explosion', (ev: any) => { if (this.on && e.dist(ev.position.x, ev.position.y, ev.position.z) < 160) this.duckBy(4, 1.6); });
    game.bus.on('mission', () => { if (this.on) this.duckBy(3, 1.2); });
  }

  setOn(on: boolean) { this.on = on; if (!on && this.nodes) this.nodes.bed.gain.setTargetAtTime(0, this.e.now, 0.4); }
  duckBy(db: number, secs: number) {
    if (!this.nodes || !this.e.ctx) return;
    const t = this.e.now, g = this.nodes.duck.gain;
    g.cancelScheduledValues(t); g.setTargetAtTime(Math.pow(10, -db / 20), t, 0.05); g.setTargetAtTime(1, t + secs, 0.5);
  }

  private build() {
    const e = this.e, ctx = e.ctx!;
    const bed = ctx.createGain(); bed.gain.value = 0;
    const duck = ctx.createGain(); duck.gain.value = 1;
    const sc = ctx.createGain(); sc.gain.value = 1; // sidechain target (pads + bass)
    const pad = ctx.createGain(); pad.gain.value = 1;
    // pad -> low-pass -> chorus -> sc
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1100; lp.Q.value = 0.3; pad.connect(lp);
    const chorusMix = ctx.createGain(); chorusMix.gain.value = 0.7; lp.connect(sc); lp.connect(chorusMix);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.35; lfo.start();
    const chor: DelayNode[] = [];
    for (const [d0, depth, ph] of [[0.014, 0.0035, 1], [0.021, 0.0045, -1]] as [number, number, number][]) {
      const dn = ctx.createDelay(0.05); dn.delayTime.value = d0; const lg = ctx.createGain(); lg.gain.value = depth * ph; lfo.connect(lg); lg.connect(dn.delayTime); chorusMix.connect(dn); dn.connect(sc); chor.push(dn);
    }
    sc.connect(duck); duck.connect(bed);
    // reverb (generated impulse) + dotted-eighth delay
    const rev = ctx.createConvolver(), len = Math.floor(ctx.sampleRate * 2.6), ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); let lpv = 0; for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; lpv += (w - lpv) * 0.35; d[i] = lpv * Math.pow(1 - i / len, 2.6) * 0.9; } }
    rev.buffer = ir;
    const revIn = ctx.createGain(); revIn.gain.value = 1; const revOut = ctx.createGain(); revOut.gain.value = 0.55; revIn.connect(rev); rev.connect(revOut); revOut.connect(duck);
    const dly = ctx.createDelay(1.5); dly.delayTime.value = 0.4; const fb = ctx.createGain(); fb.gain.value = 0.32; const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2200;
    const dlyIn = ctx.createGain(); dlyIn.gain.value = 1; dlyIn.connect(dly); dly.connect(dlp); dlp.connect(fb); fb.connect(dly); dlp.connect(duck); dlp.connect(revIn);
    bed.connect(e.bus('music'));
    this.nodes = { bed, duck, sc, pad, rev, dly, revIn, dlyIn, chor, lfo };
  }

  // ---------------- voices ----------------
  private tone(dst: AudioNode, type: OscillatorType, f: number, t: number, dur: number, vol: number, atk: number, lpHz: number, f1?: number) {
    const ctx = this.e.ctx!, o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
    o.type = type; o.frequency.setValueAtTime(f, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    lp.type = 'lowpass'; lp.frequency.value = lpHz; lp.Q.value = 0.3;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + atk); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(lp); lp.connect(g); g.connect(dst); o.start(t); o.stop(t + dur + 0.05);
  }
  private noise(dst: AudioNode, t: number, dur: number, vol: number, hp: number, lpHz: number) {
    const ctx = this.e.ctx!, b = this.e.noise(); if (!b) return;
    const s = ctx.createBufferSource(); s.buffer = b; s.loop = true;
    const h = ctx.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp; const l = ctx.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = lpHz;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(h); h.connect(l); l.connect(g); g.connect(dst); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
  }

  private pickMood(): MoodName {
    const h = this.game.gfx.timeOfDay as number;
    return h >= 5 && h < 9 ? 'dawn' : h >= 9 && h < 18 ? 'day' : 'night';
  }
  private reseed(m: MoodName) {
    this.mood = m; this.r = rng((this.seedN++ * 2654435761 + Math.floor(this.game.gfx.timeOfDay) * 40503) >>> 0);
    const M = MOOD[m]; this.key = M.keys[Math.floor(this.r() * M.keys.length)];
    this.prog = PROGS[m][Math.floor(this.r() * PROGS[m].length)];
  }

  private step(n: number, t: number) {
    const N = this.nodes!, M = MOOD[this.mood], s = n % 16;
    const bpm = M.bpm, beat = 60 / bpm, sw = (s % 2 === 1 ? M.swing * beat / 2 : 0);
    const tt = t + sw;
    if (s === 0) {
      const bar = Math.floor(n / 16);
      this.bars = bar;
      if (this.pending !== this.mood || bar % 96 === 95) { if (bar % 4 === 0 || this.pending !== this.mood) this.reseed(this.pending !== this.mood ? this.pending : this.mood); }
    }
    const bar = Math.floor(n / 16), [off, q] = this.prog[bar % 4], iv = Q[q], root = this.key + off;
    const barDur = beat * 4;
    if (s === 0) { // pad chord: two soft voices per note, long attack
      for (let i = 0; i < iv.length; i++) {
        const m = root + 12 + iv[i] + (i > 2 ? 0 : 0);
        this.tone(N.pad, 'triangle', mtof(m) * 0.997, t, barDur * 1.12, M.pad * 0.12 / (1 + i * 0.1), barDur * 0.35, 1400);
        this.tone(N.pad, 'sine', mtof(m) * 1.003, t, barDur * 1.12, M.pad * 0.14 / (1 + i * 0.1), barDur * 0.35, 1800);
      }
    }
    if (M.bass.includes(s)) this.tone(N.sc, 'sine', mtof(root - 12 + (s === M.bass[M.bass.length - 1] && this.r() < 0.4 ? 7 : 0)), tt, beat * 0.9, 0.17, 0.012, 420);
    if (M.kick.includes(s)) {
      this.tone(N.duck, 'sine', 118, t, 0.26, 0.32, 0.003, 600, 42);
      const g = N.sc.gain; g.setTargetAtTime(0.5, t, 0.008); g.setTargetAtTime(1, t + 0.05, 0.13); // sidechain pump on pads + bass
    }
    if (M.snare.includes(s)) { this.noise(N.duck, t, 0.16, this.mood === 'dawn' ? 0.06 : 0.1, 1100, 3800); this.tone(N.duck, 'sine', 190, t, 0.1, 0.09, 0.003, 700, 120); this.noise(N.revIn, t, 0.1, 0.05, 1200, 3600); }
    if (s % M.hat === 0) this.noise(N.duck, tt, 0.045, s % 4 === 2 ? 0.035 : 0.02, 6000, 8500);
    if (M.arp && s % 2 === 0) { // soft pluck arpeggio (sine + triangle through a low-pass), into the delay
      const seq = [0, 2, 1, 3, 2, 1, 3, 0], k = seq[(s / 2 + bar) % 8], m = root + 24 + iv[k % iv.length] + (this.mood === 'night' && s % 8 === 6 ? 12 : 0);
      if (M.arp === 2 || s % 4 === 0) { this.tone(N.dlyIn, 'triangle', mtof(m), tt, 0.32, M.arp === 2 ? 0.05 : 0.04, 0.006, 1700); this.tone(N.duck, 'sine', mtof(m), tt, 0.3, 0.022, 0.006, 1500); }
    }
    if (s === 0 && bar % 2 === 1 && this.r() < 0.6) { // sparse reverb-drenched melody note
      const pent = [0, 2, 4, 7, 9], m = root + 36 + pent[Math.floor(this.r() * 5)];
      this.tone(N.revIn, 'sine', mtof(m), t + beat * (1 + Math.floor(this.r() * 3)), beat * 2, 0.07, 0.04, 2200);
    }
  }

  update(dt: number) {
    const e = this.e;
    if (!this.on || !e.ready || !e.ctx) return;
    if (!this.nodes) { this.build(); this.reseed(this.pickMood()); this.pending = this.mood; this.next = 0; this.n = 0; }
    const N = this.nodes!, t = e.now;
    N.bed.gain.setTargetAtTime(StreamMix.LEVEL, t, 0.8); this.bedGain = StreamMix.LEVEL;
    this.chkT -= dt; if (this.chkT <= 0) { this.chkT = 2; this.pending = this.pickMood(); }
    const stepDur = 60 / MOOD[this.mood].bpm / 4;
    if (this.next < t - 0.5) { this.next = t + 0.05; this.n = Math.ceil(this.n / 16) * 16; }
    while (this.next < t + 0.4) { this.step(this.n++, this.next); this.next += 60 / MOOD[this.mood].bpm / 4; }
    void stepDur;
  }

  debug() { return { on: this.on, mood: this.mood, key: this.key, bar: this.bars, bpm: MOOD[this.mood].bpm, bedGain: +this.bedGain.toFixed(2) }; }
}
