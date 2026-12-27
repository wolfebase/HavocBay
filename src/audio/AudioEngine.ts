import * as THREE from 'three';
import { madeSound, resolveSound } from './SoundAlias';

/** Core Web Audio layer: context unlock, buses, buffer cache, positional one-shots, loop handles. Everything is a no-op before the first user gesture. */
export const AUDIO = '/assets/audio/';
export type BusName = 'sfx' | 'music' | 'ambience';
export type VolName = 'master' | BusName;

export interface PlayOpts {
  volume?: number; rate?: number; rateJitter?: number; position?: THREE.Vector3; bus?: BusName;
  /** seconds from now */ delay?: number; /** lowpass cutoff Hz */ lowpass?: number;
}
export interface LoopOpts {
  volume?: number; rate?: number; position?: THREE.Vector3; bus?: BusName; filter?: number;
  /** custom destination instead of a bus (non-positional only) */ dest?: AudioNode; randomStart?: boolean;
}
export interface LoopHandle {
  readonly alive: boolean;
  setVolume(v: number, tau?: number): void;
  setRate(r: number, tau?: number): void;
  setPosition(p: THREE.Vector3): void;
  setPositionXYZ(x: number, y: number, z: number): void;
  setFilter(hz: number, tau?: number): void;
  stop(): void;
}
export const NULL_LOOP: LoopHandle = {
  alive: false, setVolume() {}, setRate() {}, setPosition() {}, setPositionXYZ() {}, setFilter() {}, stop() {},
};

// WebAudio throws on NaN / Infinity, and five throws switch a whole sound system off: one bad number (a car or camera that lost
// its position) is skipped here, for every caller, and logged once.
if (typeof AudioParam !== 'undefined' && !(AudioParam.prototype as any).__hbSafe) {
  const P = AudioParam.prototype as any; P.__hbSafe = true; let said = false;
  for (const k of ['setValueAtTime', 'setTargetAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime']) {
    const orig = P[k];
    P[k] = function (v: number, t: number, tau?: number) {
      if (Number.isFinite(v)) return tau === undefined ? orig.call(this, v, t) : orig.call(this, v, t, tau);
      if (!said) { said = true; console.warn('[audio] skipped a non-finite value', (new Error().stack ?? '').split('\n').slice(2, 4).join(' < ')); }
      return this;
    };
  }
}

const MAX_VOICES = 28, MAX_DIST = 150;
const STORE = 'hb_audio_v1';

interface Voice { src: AudioBufferSourceNode; vol: number; x: number; y: number; z: number; positional: boolean; }

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode; private comp!: DynamicsCompressorNode;
  private buses: Record<BusName, GainNode> = {} as Record<BusName, GainNode>;
  // ---- stream mix profile (see StreamMix.ts)
  stream = false; loopK = 1; engK = 1; maxVoices = MAX_VOICES;
  private cutGain: GainNode | null = null; private analyser: AnalyserNode | null = null; private anBuf: Float32Array<ArrayBuffer> | null = null;
  private sfxPk: BiquadFilterNode | null = null; private sfxLP: BiquadFilterNode | null = null; private ambBase = 20000;
  rmsDb = -90; peakDb = -90; private msq = 0; private pk = 0;
  /** stream profile: sfx -10 dB under the music bed with the 2-5 kHz bite removed, ambience -7 dB, fewer voices, continuous loops softened */
  setStream(on: boolean) { this.stream = on; this.loopK = on ? 0.6 : 1; this.engK = on ? 0.55 : 1; this.maxVoices = on ? 14 : MAX_VOICES; this.ambBase = on ? 6500 : 20000; this.applyStream(false); this.applyVolumes(false); this.setIndoor(this.indoor); }
  private applyStream(instant: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, tau = instant ? 0.001 : 0.3, on = this.stream;
    this.sfxPk?.gain.setTargetAtTime(on ? -6 : 0, t, tau); this.sfxLP?.frequency.setTargetAtTime(on ? 7500 : 20000, t, tau);
  }
  /** ~250 ms dip of the whole mix so showreel camera cuts don't jump in level */
  cutDip() {
    if (!this.ctx || !this.cutGain) return;
    const t = this.ctx.currentTime, g = this.cutGain.gain;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0.5, t + 0.06); g.linearRampToValueAtTime(1, t + 0.3);
  }
  /** call ~10 Hz: running RMS (3 s) and peak (hold 3 s) of the final output, in dBFS */
  meter(dt: number) {
    if (!this.analyser || !this.anBuf) return;
    this.analyser.getFloatTimeDomainData(this.anBuf);
    let s = 0, p = 0; const b = this.anBuf;
    for (let i = 0; i < b.length; i++) { const v = b[i]; s += v * v; const a = v < 0 ? -v : v; if (a > p) p = a; }
    const ms = s / b.length, k = Math.min(1, dt / 3);
    this.msq += (ms - this.msq) * k; this.pk = Math.max(p, this.pk * Math.max(0, 1 - dt / 3));
    this.rmsDb = 10 * Math.log10(this.msq + 1e-10); this.peakDb = 20 * Math.log10(this.pk + 1e-6);
  }
  private ambLP: BiquadFilterNode | null = null; private ambDuck: GainNode | null = null;
  /** 0..1 how "indoors" the listener is (see setIndoor) */
  indoor = 0;
  private buffers = new Map<string, AudioBuffer | null>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private voices: Voice[] = [];
  private unlockCbs: (() => void)[] = [];
  private noiseBuf: AudioBuffer | null = null;
  vols: Record<VolName, number> = { master: 0.8, sfx: 1, music: 0.7, ambience: 0.8 };
  muted = false;
  lx = 0; ly = 0; lz = 0;

  constructor() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (s) { for (const k of ['master', 'sfx', 'music', 'ambience'] as VolName[]) if (typeof s[k] === 'number') this.vols[k] = Math.min(1, Math.max(0, s[k])); this.muted = !!s.muted; }
    } catch { /* ignore */ }
    // Stream hygiene: the context is locked after every automatic reload until a real gesture. Try on ANY input, on visibility / focus, and every 2 s.
    const h = () => { const n = performance.now(); if (this.ctx && this.ctx.state === 'running') return; if (n - this.lastTry < 250) return; this.lastTry = n; this.unlock(); };
    for (const t of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'mousemove', 'click', 'wheel', 'touchstart', 'touchend', 'focus', 'gamepadconnected']) window.addEventListener(t, h, true);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', h);
    const iv: any = setInterval(() => { if (!this.ctx || this.ctx.state !== 'running') this.unlock(); }, 2000); iv?.unref?.();
    this.unlockHandler = h;
  }
  private unlockHandler: () => void; private lastTry = 0;
  private duckK = 1;
  /** duck the music bus by `db` dB (positive number), smoothly */
  setMusicDuck(db: number) { this.duckK = Math.pow(10, -db / 20); this.applyVolumes(false); }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }
  get now() { return this.ctx ? this.ctx.currentTime : 0; }
  onUnlock(cb: () => void) { if (this.ready) cb(); else this.unlockCbs.push(cb); }

  private unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || (window as any).webkitAudioContext;
        if (!AC) return;
        const ctx = new AC({ latencyHint: 'interactive' });
        this.ctx = ctx;
        this.master = ctx.createGain();
        this.comp = ctx.createDynamicsCompressor();
        this.comp.threshold.value = -8; this.comp.knee.value = 2; this.comp.ratio.value = 20; this.comp.attack.value = 0.001; this.comp.release.value = 0.14; // master limiter: fireworks / explosions must not clip
        // master chain: (sfx, ambience -> cut-dip) + music -> master -> HP 30 Hz -> high-shelf -4 dB @ 9 kHz -> gentle bus compressor -> limiter (-1 dB) -> trim -> analyser -> out
        this.cutGain = ctx.createGain();
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 30; hp.Q.value = 0.5;
        const sh = ctx.createBiquadFilter(); sh.type = 'highshelf'; sh.frequency.value = 9000; sh.gain.value = -4;
        const bc = ctx.createDynamicsCompressor(); bc.threshold.value = -20; bc.knee.value = 14; bc.ratio.value = 2.2; bc.attack.value = 0.025; bc.release.value = 0.3;
        this.comp.threshold.value = -1.5; this.comp.knee.value = 0; this.comp.ratio.value = 20; this.comp.attack.value = 0.001; this.comp.release.value = 0.1;
        const trim = ctx.createGain(); trim.gain.value = 0.89; // -1 dBFS ceiling
        this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048; this.anBuf = new Float32Array(this.analyser.fftSize);
        // cut-dip sits on sfx + ambience only: music must not hiccup on showreel cuts
        this.cutGain.connect(this.master); this.master.connect(hp); hp.connect(sh); sh.connect(bc); bc.connect(this.comp); this.comp.connect(trim); trim.connect(this.analyser); this.analyser.connect(ctx.destination);
        for (const b of ['sfx', 'music', 'ambience'] as BusName[]) {
          const g = ctx.createGain(); this.buses[b] = g;
          if (b === 'ambience') { // outdoor ambience passes a low-pass + duck stage that interiors close down (setIndoor)
            const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.5;
            const dk = ctx.createGain(); g.connect(lp); lp.connect(dk); dk.connect(this.cutGain); this.ambLP = lp; this.ambDuck = dk;
          } else if (b === 'sfx') { // sfx passes a tone stage: -6 dB bite at 3.5 kHz + low-pass (opened up outside stream mix)
            const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 3500; pk.Q.value = 0.7; pk.gain.value = 0;
            const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.5;
            g.connect(pk); pk.connect(lp); lp.connect(this.cutGain); this.sfxPk = pk; this.sfxLP = lp;
          } else g.connect(this.master);
        }
        this.applyStream(true);
        this.applyVolumes(true);
      }
      const ctx = this.ctx!;
      // iOS Safari also has 'interrupted' (after a call / Siri / backgrounding): resume that too, not only 'suspended'.
      if ((ctx.state as string) !== 'running') ctx.resume().then(() => this.afterResume()).catch(() => {});
      else this.afterResume();
    } catch { /* never throw */ }
  }
  private afterResume() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const cbs = this.unlockCbs; this.unlockCbs = [];
    for (const cb of cbs) { try { cb(); } catch { /* ignore */ } }
  }

  bus(n: BusName): GainNode { return this.buses[n]; }
  /** Indoors muffling: ambience bus low-passed (20 kHz -> ~650 Hz) and ducked 12 dB at k = 1. */
  setIndoor(k: number) {
    this.indoor = k;
    if (!this.ctx || !this.ambLP || !this.ambDuck) return;
    const t = this.ctx.currentTime;
    this.ambLP.frequency.setTargetAtTime(this.ambBase * Math.pow(650 / this.ambBase, k), t, 0.08);
    this.ambDuck.gain.setTargetAtTime(Math.pow(10, (-12 * k) / 20), t, 0.08);
  }
  /** debug: live gain / filter state of the indoor stage */
  indoorState() { return { indoor: +this.indoor.toFixed(2), ambLowpassHz: this.ambLP ? Math.round(this.ambLP.frequency.value) : null, ambDuckDb: this.ambDuck ? +(20 * Math.log10(Math.max(1e-4, this.ambDuck.gain.value))).toFixed(1) : null }; }

  // ---------------- volumes ----------------
  setVolume(n: VolName, v: number) { this.vols[n] = Math.min(1, Math.max(0, v)); this.applyVolumes(false); this.save(); }
  getVolume(n: VolName) { return this.vols[n]; }
  setMuted(m: boolean) { this.muted = m; this.applyVolumes(false); this.save(); }
  toggleMute() { this.setMuted(!this.muted); return this.muted; }
  private save() { try { localStorage.setItem(STORE, JSON.stringify({ ...this.vols, muted: this.muted })); } catch { /* ignore */ } }
  private applyVolumes(instant: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, tau = instant ? 0.001 : 0.05;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.vols.master, t, tau);
    for (const b of ['sfx', 'music', 'ambience'] as BusName[]) this.buses[b].gain.setTargetAtTime(this.vols[b] * (b === 'music' ? this.duckK : b === 'sfx' && this.stream ? 0.3 : b === 'ambience' && this.stream ? 0.45 : 1), t, tau);
  }

  // ---------------- buffers ----------------
  cached(url: string): AudioBuffer | null { return this.buffers.get(url) ?? null; }
  failed(url: string) { return this.buffers.get(url) === null; }
  load(url: string): Promise<AudioBuffer | null> {
    if (!this.ctx) return Promise.resolve(null);
    if (this.buffers.has(url)) return Promise.resolve(this.buffers.get(url)!);
    let p = this.loading.get(url);
    if (p) return p;
    const ctx = this.ctx, real = resolveSound(url); // names that are no file play a real one (SoundAlias.ts)
    if (real[0] === '#') { let b: AudioBuffer | null = null; try { b = madeSound(ctx, real); } catch { /* silent */ } this.buffers.set(url, b); return Promise.resolve(b); }
    if (real !== url) {
      p = this.load(real).then((b) => { this.buffers.set(url, b); this.loading.delete(url); return b; });
      this.loading.set(url, p);
      return p;
    }
    p = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((ab) => ctx.decodeAudioData(ab))
      .then((buf) => { this.buffers.set(url, buf); this.loading.delete(url); return buf; })
      .catch(() => { this.buffers.set(url, null); this.loading.delete(url); return null; });
    this.loading.set(url, p);
    return p;
  }
  preload(urls: string[]) { for (const u of urls) this.load(u); }

  /** 2 s of pink-ish noise, shared. */
  noise(): AudioBuffer | null {
    if (!this.ctx) return null;
    if (this.noiseBuf) return this.noiseBuf;
    const n = this.ctx.sampleRate * 2, b = this.ctx.createBuffer(1, n, this.ctx.sampleRate), d = b.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
    // crossfade the tail into the head, then drop the tail, for a seamless loop
    const f = 4000, m = n - f, out = this.ctx.createBuffer(1, m, this.ctx.sampleRate), od = out.getChannelData(0);
    for (let i = 0; i < m; i++) od[i] = d[i];
    for (let i = 0; i < f; i++) { const k = i / f; od[i] = d[i] * k + d[m + i] * (1 - k); }
    this.noiseBuf = out;
    return out;
  }

  // ---------------- listener ----------------
  updateListener(cam: THREE.Camera) {
    const ctx = this.ctx;
    if (!ctx) return;
    const e = cam.matrixWorld.elements, l = ctx.listener;
    this.lx = e[12]; this.ly = e[13]; this.lz = e[14];
    if (l.positionX) {
      l.positionX.value = e[12]; l.positionY.value = e[13]; l.positionZ.value = e[14];
      l.forwardX.value = -e[8]; l.forwardY.value = -e[9]; l.forwardZ.value = -e[10];
      l.upX.value = e[4]; l.upY.value = e[5]; l.upZ.value = e[6];
    } else {
      (l as any).setPosition(e[12], e[13], e[14]); (l as any).setOrientation(-e[8], -e[9], -e[10], e[4], e[5], e[6]);
    }
  }
  dist(x: number, y: number, z: number) { return Math.hypot(x - this.lx, y - this.ly, z - this.lz); }

  makePanner(x: number, y: number, z: number, hrtf: boolean): PannerNode {
    const p = this.ctx!.createPanner();
    p.panningModel = hrtf ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse'; p.refDistance = 6; p.rolloffFactor = 1.2; p.maxDistance = MAX_DIST;
    setPannerPos(p, x, y, z);
    return p;
  }

  // ---------------- one-shots ----------------
  private late = new Set<string>();
  /** the very first use of a sound: play it as soon as it is loaded, unless that takes longer than a quarter second */
  private firstPlay(url: string, o: PlayOpts) {
    const t0 = performance.now(), first = !this.late.has(url);
    this.late.add(url);
    this.load(url).then((b) => { if (!first) return; this.late.delete(url); if (b && performance.now() - t0 < 250) this.play(b, o); });
  }
  play(src: string | AudioBuffer, o: PlayOpts = {}): boolean {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return false;
    try {
      let buf: AudioBuffer | null;
      if (typeof src === 'string') { buf = this.buffers.get(src) ?? null; if (!buf) { if (!this.buffers.has(src)) this.firstPlay(src, o); return false; } } else buf = src;
      const vol = o.volume ?? 1;
      if (vol <= 0.001) return false;
      const pos = o.position;
      let score = vol;
      if (pos) { const d = this.dist(pos.x, pos.y, pos.z); if (d > MAX_DIST) return false; score = vol / (1 + d * 0.15); }
      if (this.voices.length >= this.maxVoices) {
        let wi = -1, ws = score;
        for (let i = 0; i < this.voices.length; i++) {
          const v = this.voices[i];
          const s = v.positional ? v.vol / (1 + this.dist(v.x, v.y, v.z) * 0.15) : v.vol;
          if (s < ws) { ws = s; wi = i; }
        }
        if (wi < 0) return false;
        try { this.voices[wi].src.stop(); } catch { /* ignore */ }
        this.voices.splice(wi, 1);
      }
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.playbackRate.value = Math.max(0.1, (o.rate ?? 1) * (1 + (Math.random() * 2 - 1) * (o.rateJitter ?? 0)));
      const g = ctx.createGain(); g.gain.value = vol;
      let node: AudioNode = s;
      node.connect(g); node = g;
      if (o.lowpass) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.lowpass; node.connect(f); node = f; }
      if (pos) { const p = this.makePanner(pos.x, pos.y, pos.z, true); node.connect(p); node = p; }
      node.connect(this.buses[o.bus ?? 'sfx']);
      const voice: Voice = { src: s, vol: score, x: pos ? pos.x : 0, y: pos ? pos.y : 0, z: pos ? pos.z : 0, positional: !!pos };
      this.voices.push(voice);
      s.onended = () => { const i = this.voices.indexOf(voice); if (i >= 0) this.voices.splice(i, 1); try { node.disconnect(); g.disconnect(); } catch { /* ignore */ } };
      s.start(ctx.currentTime + (o.delay ?? 0));
      return true;
    } catch { return false; }
  }

  /** Pick a random url from a list and play it. */
  playAny(urls: string[], o: PlayOpts = {}) { return this.play(urls[(Math.random() * urls.length) | 0], o); }

  // ---------------- loops ----------------
  loop(src: string | AudioBuffer, o: LoopOpts = {}): LoopHandle {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return NULL_LOOP;
    if (typeof src === 'string' && this.failed(src)) return NULL_LOOP;
    try { return new LoopVoice(this, ctx, src, o); } catch { return NULL_LOOP; }
  }
  destinationFor(o: LoopOpts): AudioNode { return o.dest ?? this.buses[o.bus ?? 'sfx']; }
}

function setPannerPos(p: PannerNode, x: number, y: number, z: number) {
  if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else (p as any).setPosition(x, y, z);
}

class LoopVoice implements LoopHandle {
  alive = true;
  private src: AudioBufferSourceNode | null = null;
  private gain: GainNode; private filter: BiquadFilterNode | null = null; private panner: PannerNode | null = null;
  private vol: number; private rate: number; private first: AudioNode; private last: AudioNode;
  constructor(private eng: AudioEngine, private ctx: AudioContext, src: string | AudioBuffer, private o: LoopOpts) {
    this.vol = o.volume ?? 1; this.rate = o.rate ?? 1;
    this.gain = ctx.createGain(); this.gain.gain.value = 0;
    this.first = this.gain; let n: AudioNode = this.gain;
    if (o.filter) { this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = o.filter; n.connect(this.filter); n = this.filter; }
    if (o.position) { this.panner = eng.makePanner(o.position.x, o.position.y, o.position.z, false); n.connect(this.panner); n = this.panner; }
    n.connect(eng.destinationFor(o)); this.last = n;
    if (typeof src === 'string') {
      const b = eng.cached(src);
      if (b) this.start(b);
      else eng.load(src).then((buf) => { if (!this.alive) return; if (buf) this.start(buf); else this.alive = false; });
    } else this.start(src);
  }
  private start(buf: AudioBuffer) {
    const s = this.ctx.createBufferSource();
    s.buffer = buf; s.loop = true; s.playbackRate.value = this.rate;
    s.connect(this.first);
    s.start(0, this.o.randomStart === false ? 0 : Math.random() * buf.duration);
    this.src = s;
    this.gain.gain.setTargetAtTime(this.vol * this.eng.loopK, this.ctx.currentTime, 0.05);
  }
  // a non-finite value (a car or camera that lost its position) is ignored: WebAudio throws on it, and 5 throws switch AudioSystem off
  setVolume(v: number, tau = 0.06) { if (!Number.isFinite(v)) return; this.vol = v; if (this.alive && this.src) this.gain.gain.setTargetAtTime(v * this.eng.loopK, this.ctx.currentTime, Math.max(tau, this.eng.stream ? 0.15 : 0)); }
  setRate(r: number, tau = 0.05) { if (!Number.isFinite(r)) return; this.rate = r; if (this.alive && this.src) this.src.playbackRate.setTargetAtTime(Math.max(0.05, r), this.ctx.currentTime, tau); }
  setPosition(p: THREE.Vector3) { this.setPositionXYZ(p.x, p.y, p.z); }
  setPositionXYZ(x: number, y: number, z: number) { if (this.alive && this.panner && Number.isFinite(x + y + z)) setPannerPos(this.panner, x, y, z); }
  setFilter(hz: number, tau = 0.08) { if (this.alive && this.filter && Number.isFinite(hz)) this.filter.frequency.setTargetAtTime(hz, this.ctx.currentTime, tau); }
  stop() {
    if (!this.alive) return;
    this.alive = false;
    const t = this.ctx.currentTime;
    this.gain.gain.cancelScheduledValues(t);
    this.gain.gain.setTargetAtTime(0, t, 0.03);
    const s = this.src, l = this.last, g = this.gain;
    if (s) { try { s.stop(t + 0.2); } catch { /* ignore */ } s.onended = () => { try { g.disconnect(); l.disconnect(); } catch { /* ignore */ } }; }
  }
}
