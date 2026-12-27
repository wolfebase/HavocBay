import { AudioEngine } from './AudioEngine';
import { IS_MOBILE } from '../core/Tier';

/**
 * MusicBus - the in-world radio / soundtrack player (engine piece; build features ON it, do not rewrite it).
 *
 *   game.music.play('neon')          tune to a station (2.5 s equal-power crossfade; resumes mid-song like real radio)
 *   game.music.next()                skip to the next song on the current station
 *   game.music.stop(1.5)             fade out over 1.5 s
 *   game.music.setMood('chase')      pick a station that fits: 'drive' | 'chase' | 'cinematic' | 'calm' | 'lobby'
 *   game.music.duck(9, 1.2)          dip the music 9 dB for 1.2 s (dialogue, sirens, explosions); overlapping ducks keep the deepest
 *   game.music.setVoicing('car')     'full' (stream / menus) | 'car' (cabin speakers) | 'outside' (muffled leak from a car / venue)
 *   game.music.nowPlaying()          { station, name, freq, genre, colour, title, artist, pos, dur } or null
 *   game.music.stations()            the visible stations from public/assets/music/stations.json
 *   game.music.onChange(cb)          cb({ kind: 'station' | 'track' | 'stop', now }) - for name cards, DJ cards, the phone app
 *
 * Signal path (built lazily after the AudioContext unlocks):
 *   deck A <audio> -> MediaElementSource -> gainA \
 *                                                 +-> voicing (HP + LP) -> duck gain -> trim -> engine 'music' bus -> master limiter
 *   deck B <audio> -> MediaElementSource -> gainB /
 * Songs STREAM through two reused <audio> elements (never decoded whole into memory). The idle deck pre-loads the next song
 * 12 s before the end and the decks cross over 1.5 s before it, so there are no gaps. Each station keeps a virtual clock:
 * leave it for 40 s, come back and you hear 40 s further on (and the next song if that one ended).
 * Phones: off until allowPhone() (the phone download budget is small) - call it from a tap, then play() one station.
 */
export type Mood = 'drive' | 'chase' | 'cinematic' | 'calm' | 'lobby';
export type Voicing = 'full' | 'car' | 'outside';
export interface MusicTrack { file: string; title: string; artist: string; licence: string; seconds: number; source?: string }
export interface MusicStation {
  id: string; name: string; freq: string; tagline: string; genre: string; colour: string; hidden?: boolean;
  moods?: Mood[]; vehicles?: string[]; districts?: string[]; tracks: MusicTrack[]; dj?: string[];
}
export interface MusicManifest { version: number; base: string; stations: MusicStation[]; moods: Record<Mood, string[]>; ads?: string[]; news?: string[] }
export interface NowPlaying { station: string; name: string; freq: string; genre: string; colour: string; title: string; artist: string; pos: number; dur: number }
export interface MusicChange { kind: 'station' | 'track' | 'stop'; now: NowPlaying | null }

const MANIFEST = '/assets/music/stations.json';
const XFADE_STATION = 2.5, XFADE_TRACK = 1.5, PRELOAD_S = 12;

interface Deck { el: HTMLAudioElement; gain: GainNode; station: string; track: number; startedAt: number }
interface StationClock { order: number[]; idx: number; pos: number; leftAt: number }

function shuffle(n: number, seed: number): number[] {
  const a = Array.from({ length: n }, (_, i) => i); let s = seed >>> 0 || 1;
  for (let i = n - 1; i > 0; i--) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const VOICING: Record<Voicing, { hp: number; lp: number; gain: number }> = {
  full: { hp: 20, lp: 20000, gain: 1 },
  car: { hp: 90, lp: 11000, gain: 0.95 },
  outside: { hp: 140, lp: 900, gain: 0.45 },
};

export class MusicBus {
  manifest: MusicManifest | null = null;
  /** true once the station list loaded and this device may play music */
  get available() { return !!this.manifest && this.manifest.stations.length > 0 && (!IS_MOBILE || this.phoneOk); }
  mood: Mood | null = null;
  station: string | null = null; // the station the listener chose / the mood picked (null = stopped)
  level = 1; // linear trim on everything this bus plays (stream calibration)
  errors = 0; tracksPlayed = 0;
  private phoneOk = false; private loading: Promise<void> | null = null;
  private decks: Deck[] = []; private live = 0; // index of the audible deck
  private voice: { hp: BiquadFilterNode; lp: BiquadFilterNode; vg: GainNode } | null = null;
  private duckG: GainNode | null = null; private trim: GainNode | null = null;
  private duckUntil = 0; private duckDb = 0; private voicing: Voicing = 'full';
  private clocks = new Map<string, StationClock>();
  private moodTurn: Partial<Record<Mood, number>> = {};
  private xfading = 0; private preloaded = false; private stallT = 0; private lastPos = -1; private progressAt = 0;
  private cbs: ((c: MusicChange) => void)[] = [];

  constructor(private eng: AudioEngine) { if (!IS_MOBILE) this.load(); }

  /** fetch stations.json once (phones: on the first play / allowPhone) */
  load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = fetch(MANIFEST).then((r) => (r.ok ? r.json() : null)).then((m: MusicManifest | null) => {
      if (!m || !Array.isArray(m.stations)) return;
      m.stations = m.stations.filter((s) => Array.isArray(s.tracks) && s.tracks.length > 0);
      this.manifest = m;
    }).catch(() => { this.errors++; });
    return this.loading;
  }
  /** phones: call from a tap before play() (streams one station; nothing is downloaded at boot) */
  allowPhone() { this.phoneOk = true; return this.load(); }

  stations(): MusicStation[] { return this.manifest ? this.manifest.stations.filter((s) => !s.hidden) : []; }
  find(id: string): MusicStation | undefined { return this.manifest?.stations.find((s) => s.id === id); }
  onChange(cb: (c: MusicChange) => void) { this.cbs.push(cb); }
  get playing() { return this.station !== null; }
  /** false when a station is tuned but no song has advanced for 10 s (e.g. the browser refused to play): the stream then falls back to StreamMix */
  get healthy() { return !this.station || !this.eng.ready || this.eng.now - this.progressAt < 10; }

  // ---------------- public controls ----------------
  play(id: string, fade = XFADE_STATION) {
    if (!this.available || !this.find(id)) return false;
    if (id === this.station && this.decks[this.live]?.station === id) return true;
    this.leave(); this.station = id;
    this.start(id, fade, 'station');
    return true;
  }
  next() { if (this.station) { this.advance(this.station); this.start(this.station, XFADE_TRACK, 'track', true); } }
  stop(fade = 1.5) {
    if (!this.station) return;
    this.leave(); this.station = null; this.mood = null;
    const d = this.decks[this.live]; if (d && this.eng.ctx) this.ramp(d.gain, 0, fade);
    setTimeout(() => { if (!this.station) for (const k of this.decks) k.el.pause(); }, fade * 1000 + 100);
    this.emit('stop');
  }
  /** choose a station for the mood (keeps the current one when it already fits; otherwise rotates through the mood's list) */
  setMood(m: Mood) {
    if (!this.available || !this.manifest) return;
    const list = (this.manifest.moods[m] ?? []).filter((id) => this.find(id));
    this.mood = m;
    if (!list.length || (this.station && list.includes(this.station))) return;
    const t = this.moodTurn[m] ?? Math.floor(Math.random() * list.length);
    this.moodTurn[m] = t + 1;
    this.play(list[t % list.length]);
  }
  /** rotate to the next station in the current mood (the showreel can call this on a cut) */
  nextInMood() {
    if (!this.mood || !this.manifest) return;
    const list = (this.manifest.moods[this.mood] ?? []).filter((id) => this.find(id));
    if (list.length < 2) return;
    const t = (this.moodTurn[this.mood] ?? 0); this.moodTurn[this.mood] = t + 1;
    let id = list[t % list.length]; if (id === this.station) id = list[(t + 1) % list.length];
    this.play(id);
  }
  duck(db: number, seconds: number) {
    const now = this.eng.now;
    if (now < this.duckUntil) { this.duckDb = Math.max(this.duckDb, db); this.duckUntil = Math.max(this.duckUntil, now + seconds); }
    else { this.duckDb = db; this.duckUntil = now + seconds; }
    if (this.duckG) this.duckG.gain.setTargetAtTime(Math.pow(10, -this.duckDb / 20), now, 0.05);
  }
  setVoicing(v: Voicing) {
    this.voicing = v; if (!this.voice || !this.eng.ctx) return;
    const t = this.eng.now, p = VOICING[v];
    this.voice.hp.frequency.setTargetAtTime(p.hp, t, 0.15); this.voice.lp.frequency.setTargetAtTime(p.lp, t, 0.15); this.voice.vg.gain.setTargetAtTime(p.gain, t, 0.15);
  }
  getVoicing() { return this.voicing; }
  nowPlaying(): NowPlaying | null {
    const d = this.decks[this.live]; if (!this.station || !d) return null;
    const s = this.find(d.station), tr = s?.tracks[d.track]; if (!s || !tr) return null;
    const dur = Number.isFinite(d.el.duration) ? d.el.duration : tr.seconds;
    return { station: s.id, name: s.name, freq: s.freq, genre: s.genre, colour: s.colour, title: tr.title, artist: tr.artist, pos: d.el.currentTime || 0, dur };
  }

  // ---------------- per frame (AudioSystem calls this) ----------------
  update(dt: number) {
    if (!this.eng.ready) return;
    if (!this.trim) this.build();
    const now = this.eng.now;
    if (this.duckDb > 0 && now >= this.duckUntil) { this.duckDb = 0; this.duckG!.gain.setTargetAtTime(1, now, 0.6); }
    if (this.trim) this.trim.gain.setTargetAtTime(this.level, now, 0.3);
    if (this.xfading > 0) this.xfading -= dt;
    const d = this.decks[this.live]; if (!this.station || !d || d.station !== this.station) return;
    const dur = d.el.duration, pos = d.el.currentTime;
    // pre-load the next song into the idle deck, then cross over just before the end (gapless)
    if (Number.isFinite(dur) && dur > 0) {
      const left = dur - pos;
      if (left < PRELOAD_S && !this.preloaded) { this.preloaded = true; const c = this.clock(this.station); const nx = c.order[(c.idx + 1) % c.order.length]; const o = this.decks[1 - this.live]; o.el.preload = 'auto'; o.el.src = this.url(this.station, nx); }
      if (left < XFADE_TRACK + 0.1 && this.xfading <= 0) { this.advance(this.station); this.start(this.station, XFADE_TRACK, 'track', true); return; }
    }
    // stall / error guard: if the audible deck has not moved for 4 s while it should be playing, skip the song (never a silent stream)
    // (a paused deck - autoplay refused - is retried instead of skipped)
    if (pos === this.lastPos && this.xfading <= 0) {
      this.stallT += dt;
      if (this.stallT > 4) { this.stallT = 0; if (d.el.paused && !d.el.error) d.el.play().catch(() => {}); else { this.errors++; this.advance(this.station); this.start(this.station, 0.5, 'track', true); } }
    }
    else { this.stallT = 0; if (pos > 0) this.progressAt = this.eng.now; }
    this.lastPos = pos;
  }

  debug() {
    const n = this.nowPlaying();
    return { available: this.available, mood: this.mood, station: this.station, voicing: this.voicing, duckDb: +this.duckDb.toFixed(1), level: this.level,
      now: n ? `${n.name}: ${n.title} - ${n.artist} (${n.pos.toFixed(0)}/${n.dur.toFixed(0)} s)` : null, tracksPlayed: this.tracksPlayed, errors: this.errors,
      stations: this.manifest?.stations.length ?? 0, decks: this.decks.map((k) => ({ station: k.station, track: k.track, gain: +k.gain.gain.value.toFixed(2), paused: k.el.paused })) };
  }

  // ---------------- internals ----------------
  private build() {
    const ctx = this.eng.ctx!, bus = this.eng.bus('music'); if (!bus) return;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.Q.value = 0.6;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5;
    const vg = ctx.createGain(); this.duckG = ctx.createGain(); this.trim = ctx.createGain(); this.trim.gain.value = this.level;
    hp.connect(lp); lp.connect(vg); vg.connect(this.duckG); this.duckG.connect(this.trim); this.trim.connect(bus);
    this.voice = { hp, lp, vg };
    const p = VOICING[this.voicing]; hp.frequency.value = p.hp; lp.frequency.value = p.lp; vg.gain.value = p.gain;
    for (let i = 0; i < 2; i++) {
      const el = new Audio(); el.preload = 'none'; el.crossOrigin = 'anonymous'; (el as any).playsInline = true;
      const g = ctx.createGain(); g.gain.value = 0;
      ctx.createMediaElementSource(el).connect(g); g.connect(hp);
      el.addEventListener('error', () => { if (el.getAttribute('src')) this.errors++; });
      this.decks.push({ el, gain: g, station: '', track: -1, startedAt: 0 });
    }
    if (this.station) this.start(this.station, XFADE_STATION, 'station');
  }
  private url(id: string, track: number) { const s = this.find(id)!; return (this.manifest!.base || '/assets/music/') + s.tracks[track].file; }
  private clock(id: string): StationClock {
    let c = this.clocks.get(id);
    if (!c) { const s = this.find(id)!; const order = shuffle(s.tracks.length, (Date.now() / 3.6e6) ^ id.length * 7919); c = { order, idx: 0, pos: Math.random() * (s.tracks[order[0]].seconds * 0.6), leftAt: -1 }; this.clocks.set(id, c); }
    return c;
  }
  /** remember where the station was when we tuned away (its virtual clock keeps running) */
  private leave() {
    const d = this.decks[this.live]; if (!this.station || !d || d.station !== this.station) return;
    const c = this.clock(this.station); c.pos = d.el.currentTime || 0; c.leftAt = performance.now();
  }
  private advance(id: string) { const c = this.clock(id); c.idx = (c.idx + 1) % c.order.length; c.pos = 0; c.leftAt = -1; }
  /** start the clock's current song on the idle deck and cross-fade to it */
  private start(id: string, fade: number, kind: 'station' | 'track', fromTop = false) {
    if (!this.eng.ready || !this.decks.length) return; // build() starts it after unlock
    const s = this.find(id)!, c = this.clock(id);
    if (!fromTop && c.leftAt > 0) { // fast-forward the virtual clock by the time we were away
      c.pos += (performance.now() - c.leftAt) / 1000; c.leftAt = -1;
      for (let k = 0; k < 50 && c.pos > s.tracks[c.order[c.idx]].seconds - 3; k++) { c.pos -= s.tracks[c.order[c.idx]].seconds; c.idx = (c.idx + 1) % c.order.length; }
      c.pos = Math.max(0, c.pos);
    }
    const track = c.order[c.idx], seek = fromTop ? 0 : c.pos;
    const from = this.decks[this.live], to = this.decks[1 - this.live];
    const url = this.url(id, track);
    const fresh = !to.el.src.endsWith(encodeURI(url).replace(/^\//, ''));
    if (fresh) { to.el.preload = 'auto'; to.el.src = url; }
    const go = () => { if (seek > 0) { try { to.el.currentTime = seek; } catch { /* ignore */ } } to.el.play().catch(() => { this.errors++; }); };
    if (seek > 0 && to.el.readyState < 1) to.el.addEventListener('loadedmetadata', go, { once: true }); else go();
    to.station = id; to.track = track; to.startedAt = this.eng.now;
    this.xfade(from, to, Math.max(0.05, fade), fresh);
    this.live = 1 - this.live; this.preloaded = false; this.stallT = 0; this.lastPos = -1; this.xfading = fade + 0.5; this.tracksPlayed++; this.progressAt = Math.max(this.progressAt, this.eng.now);
    const old = from.el; setTimeout(() => { if (this.decks[this.live].el !== old) old.pause(); }, fade * 1000 + 200);
    this.emit(kind);
  }
  /** equal-power crossfade (out = cos, in = sin) as 12 short linear ramps: unlike setValueCurveAtTime it can be interrupted by a new fade at any moment */
  private xfade(from: Deck, to: Deck, secs: number, fresh: boolean) {
    const t = this.eng.ctx!.currentTime, N = 12, a0 = from.gain.gain.value, b0 = fresh ? 0 : to.gain.gain.value;
    for (const [g, v0, up] of [[to.gain, b0, true], [from.gain, a0, false]] as [GainNode, number, boolean][]) {
      g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(v0, t);
      for (let i = 1; i <= N; i++) { const x = (i / N) * Math.PI / 2; g.gain.linearRampToValueAtTime(up ? Math.max(v0, Math.sin(x)) : v0 * Math.cos(x), t + (secs * i) / N); }
    }
  }
  private ramp(g: GainNode, v: number, secs: number) { const t = this.eng.now; g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(v, t + secs); }
  private emit(kind: MusicChange['kind']) { const now = kind === 'stop' ? null : this.nowPlaying(); for (const cb of this.cbs) { try { cb({ kind, now }); } catch { /* listener bug must not stop music */ } } }
}
