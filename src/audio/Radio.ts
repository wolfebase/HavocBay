import { AUDIO, AudioEngine } from './AudioEngine';

interface Station { name: string; freq: string; genre: string; tag: string; url: string; lines: string[]; el?: HTMLAudioElement; gain?: GainNode; epoch: number; }

const M = AUDIO + 'oga/music/';
const STATIONS: Station[] = [
  { name: 'LOWTIDE', freq: '88.1', genre: 'Lo-fi', tag: 'Low tide. No rush.', url: M + 'lofi_hiphop.ogg', epoch: 0,
    lines: ['"Traffic is a state of mind. Breathe."', '"Lowtide: the only station that never raises its voice."', '"Coffee\'s cold, beats are warm."', '"Slow lane, good vibes, Havoc Bay."'] },
  { name: 'NEON FM', freq: '101.7', genre: 'Synthwave', tag: 'Headlights on. Neon FM.', url: M + 'midnight_drive_synthwave.ogg', epoch: 0,
    lines: ['"Neon FM. The night is young and so is your fuel gauge."', '"Chrome, rain, and a long straight road."', '"If the strip is calling, answer."', '"Midnight drive, all night long."'] },
  { name: 'FUNKTION', freq: '94.3', genre: 'Funk', tag: 'Get on the one.', url: M + 'funked_up.mp3', epoch: 0,
    lines: ['"Funktion junction, what\'s your function?"', '"Bass up, windows down."', '"That groove was brought to you by questionable life choices."', '"Get on the one, Havoc Bay!"'] },
  { name: 'COSTA BRISA', freq: '99.5', genre: 'Bossa Nova', tag: 'Sea breeze, all day.', url: M + 'bossa_nova.mp3', epoch: 0,
    lines: ['"Sea breeze, sunset, and nobody\'s in a hurry."', '"Costa Brisa: music with salt on it."', '"Slow down, the shore will wait."', '"A little samba for the sidewalk."'] },
  { name: 'ISLAND PULSE', freq: '105.9', genre: 'Reggae', tag: 'One love, one lane.', url: M + 'reggae.mp3', epoch: 0,
    lines: ['"One love, one lane."', '"Island Pulse, the heartbeat of the bay."', '"No worries, mon. Mind the cops."', '"Roots, rhythm, and a cool breeze."'] },
  { name: 'REDLINE 97', freq: '97.1', genre: 'Rock', tag: 'Loud pedal. Louder radio.', url: M + 'rock_fight_for_better_future.mp3', epoch: 0,
    lines: ['"Redline 97: if it ain\'t shaking the mirrors, it ain\'t rock."', '"Floor it. We\'ll handle the soundtrack."', '"Guitars up! Insurance down!"', '"This one\'s for everyone currently being chased."'] },
  { name: 'AFTERGLOW', freq: '103.3', genre: 'House', tag: 'The dancefloor never closes.', url: M + 'house_funky.mp3', epoch: 0,
    lines: ['"Afterglow: four on the floor, forever."', '"Hands up if you just ran a red light."', '"The bay never sleeps, and neither do we."', '"Warehouse party, loading dock, bring a friend."'] },
  { name: 'BACKBEAT 91', freq: '91.7', genre: 'Hip-Hop Instrumental', tag: 'Beats, no hassle.', url: M + 'hiphop_jam.ogg', epoch: 0,
    lines: ['"Backbeat 91. Instrumentals for your inner monologue."', '"Nod your head if you\'re paying attention."', '"No lyrics, no problem."', '"Dusty drums on a dusty road."'] },
  { name: 'SMOKE & KEYS', freq: '107.5', genre: 'Jazz', tag: 'Late set, low lights.', url: M + 'jazz_chromatic.mp3', epoch: 0,
    lines: ['"Smoke & Keys: it\'s always one in the morning somewhere."', '"Improvised, like your driving."', '"A little jazz for the getaway."', '"Pour something strong. Drive something slow."'] },
];
const STORE = 'hb_radio_v1';

const CSS = `
#radio-widget{position:fixed;left:50%;top:84px;transform:translateX(-50%);text-align:center;pointer-events:none;opacity:0;transition:opacity .45s;color:#fff;
 text-shadow:0 2px 6px rgba(0,0,0,.9),0 0 2px rgba(0,0,0,.9);z-index:5;white-space:nowrap}
#radio-widget.on{opacity:1;transition:opacity .15s}
#radio-widget .rw-t{font-family:'Bebas Neue','Rajdhani',sans-serif;font-size:36px;letter-spacing:4px;line-height:1}
#radio-widget .rw-t b{font-weight:400;color:#ffb347;margin-left:10px;font-size:26px;letter-spacing:2px}
#radio-widget .rw-s{font-family:'Rajdhani',sans-serif;font-weight:700;font-size:18px;letter-spacing:3px;opacity:.9;text-transform:uppercase}
#radio-widget .rw-d{font-family:'Rajdhani',sans-serif;font-weight:600;font-style:italic;font-size:17px;letter-spacing:1px;color:#ffe2a8;margin-top:6px;opacity:0;transition:opacity .5s;max-width:620px;white-space:normal}
#radio-widget .rw-d.on{opacity:.95}
#radio-widget .rw-h{font-family:'Rajdhani',sans-serif;font-weight:500;font-size:14px;letter-spacing:2px;opacity:.6;margin-top:2px}
`;

/** In-car radio: 9 streamed stations + off + DJ banter, per-station virtual clock, static between stations. */
export class Radio {
  want = false;
  private idx: number; // 0 = off, 1..5 = stations
  private cur = -1; // applied index; -1 = nothing playing
  private chain: GainNode | null = null; private duck: GainNode | null = null;
  private dom: HTMLDivElement; private tEl: HTMLDivElement; private sEl: HTMLDivElement; private dEl: HTMLDivElement;
  private djT = 20; private djHide = 0; private lineIdx = 0;
  private hideT = 0; private duckT = 0;
  private staticDue = false; private showDue = false;

  constructor(private eng: AudioEngine, private input: { pressed(c: string): boolean }) {
    const last = parseInt(localStorage.getItem(STORE) ?? '1', 10);
    this.idx = Number.isFinite(last) && last >= 0 && last <= STATIONS.length ? last : 1;
    for (const s of STATIONS) s.epoch = performance.now() - Math.random() * 90000;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.dom = document.createElement('div'); this.dom.id = 'radio-widget';
    this.tEl = document.createElement('div'); this.tEl.className = 'rw-t';
    this.sEl = document.createElement('div'); this.sEl.className = 'rw-s';
    const h = document.createElement('div'); h.className = 'rw-h'; h.textContent = '\u25C0 Q    E \u25B6';
    this.dEl = document.createElement('div'); this.dEl.className = 'rw-d';
    this.dom.append(this.tEl, this.sEl, this.dEl, h);
    (document.getElementById('ui') ?? document.body).appendChild(this.dom);
  }

  setActive(b: boolean) { if (b && !this.want) this.showDue = true; this.want = b; }
  get stationIndex() { return this.idx; }
  setStation(i: number) { this.idx = (i + STATIONS.length + 1) % (STATIONS.length + 1); this.staticDue = true; this.showDue = true; try { localStorage.setItem(STORE, String(this.idx)); } catch { /* ignore */ } }

  /** briefly lower the music, e.g. on explosions */
  duckFor(amount: number, secs: number) {
    if (!this.duck || !this.eng.ready) return;
    const t = this.eng.now;
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setTargetAtTime(amount, t, 0.04);
    this.duckT = secs;
  }

  update(dt: number) {
    if (this.want && this.eng.ready) {
      if (this.input.pressed('KeyE')) this.setStation(this.idx + 1);
      if (this.input.pressed('KeyQ')) this.setStation(this.idx - 1);
    }
    if (this.duckT > 0) { this.duckT -= dt; if (this.duckT <= 0 && this.duck) this.duck.gain.setTargetAtTime(1, this.eng.now, 0.5); }
    if (this.hideT > 0) { this.hideT -= dt; if (this.hideT <= 0) { this.dom.classList.remove('on'); this.dEl.classList.remove('on'); } }
    // DJ banter: a short line every 40-70 s while a station is playing
    if (this.want && this.idx > 0 && this.eng.ready) {
      this.djT -= dt;
      if (this.djT <= 0) { this.djT = 40 + Math.random() * 30; this.banter(); }
    }
    if (!this.eng.ready) return;
    if (!this.chain) this.build();
    const desired = this.want ? this.idx : -1;
    if (desired !== this.cur) this.apply(desired);
    if (this.want && this.showDue) { this.showDue = false; this.show(this.idx > 0 && Math.random() < 0.6 ? STATIONS[this.idx - 1].lines[Math.floor(Math.random() * 4)] : '', 4.5); this.djT = 40 + Math.random() * 20; }
  }

  /** show a station DJ line in the widget (text only: speechSynthesis can't be captured into WebAudio) */
  banter() {
    if (this.idx === 0) return;
    const s = STATIONS[this.idx - 1];
    this.lineIdx = (this.lineIdx + 1 + Math.floor(Math.random() * 2)) % s.lines.length;
    this.show(s.lines[this.lineIdx], 6);
  }
  /** the line currently on screen / last shown (for HUD / tests) */
  get nowPlaying() { return this.idx === 0 ? 'OFF' : STATIONS[this.idx - 1].name + ' - ' + STATIONS[this.idx - 1].genre; }

  private show(line = '', secs = 3.5) {
    if (this.idx === 0) { this.tEl.textContent = 'RADIO OFF'; this.sEl.textContent = ''; }
    else { const s = STATIONS[this.idx - 1]; this.tEl.innerHTML = `${s.name}<b>${s.freq}</b>`; this.sEl.textContent = `${s.genre} \u2014 ${s.tag}`; }
    this.dEl.textContent = line;
    this.dEl.classList.toggle('on', !!line);
    this.dom.classList.add('on'); this.hideT = secs;
  }

  private build() {
    const ctx = this.eng.ctx!;
    this.duck = ctx.createGain();
    // small-car-speaker voicing: trim lows, nasal mid bump, roll off highs
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 110;
    const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 2400; pk.gain.value = 3; pk.Q.value = 0.8;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 9500;
    const out = ctx.createGain(); out.gain.value = 0.85;
    this.duck.connect(hp); hp.connect(pk); pk.connect(lp); lp.connect(out); out.connect(this.eng.bus('music'));
    this.chain = this.duck;
  }

  private apply(desired: number) {
    const ctx = this.eng.ctx!, t = ctx.currentTime;
    const prev = this.cur;
    this.cur = desired;
    if (prev > 0) {
      const s = STATIONS[prev - 1];
      if (s.gain) s.gain.gain.setTargetAtTime(0, t, 0.08);
      const el = s.el; if (el) setTimeout(() => { if (this.cur !== prev) el.pause(); }, 500);
    }
    if (desired <= 0) { this.staticDue = false; return; }
    const withStatic = this.staticDue && prev !== -1; this.staticDue = false;
    if (withStatic) this.burst();
    const s = STATIONS[desired - 1];
    try {
      if (!s.el) {
        const el = new Audio(s.url); el.loop = true; el.preload = 'auto'; el.crossOrigin = 'anonymous';
        s.el = el;
        const node = ctx.createMediaElementSource(el);
        s.gain = ctx.createGain(); s.gain.gain.value = 0;
        node.connect(s.gain); s.gain.connect(this.chain!);
        el.addEventListener('error', () => { /* missing file: stay silent */ });
      }
      const el = s.el;
      const seek = () => { const d = el.duration; if (Number.isFinite(d) && d > 0) { try { el.currentTime = (((performance.now() - s.epoch) / 1000) % d + d) % d; } catch { /* ignore */ } } };
      if (el.readyState >= 1) seek(); else el.addEventListener('loadedmetadata', seek, { once: true });
      el.play().catch(() => {});
      const delay = withStatic ? 0.38 : 0;
      s.gain!.gain.cancelScheduledValues(t);
      s.gain!.gain.setValueAtTime(0, t);
      s.gain!.gain.setTargetAtTime(0.9, t + delay, 0.12);
    } catch { /* ignore */ }
  }

  /** tuning static: filtered noise sweep with crackle */
  private burst() {
    const ctx = this.eng.ctx!, nb = this.eng.noise();
    if (!nb) return;
    const t = ctx.currentTime, len = 0.4;
    const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(800 + Math.random() * 600, t); bp.frequency.exponentialRampToValueAtTime(2500 + Math.random() * 2500, t + len);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.04);
    for (let i = 1; i < 8; i++) g.gain.setValueAtTime(0.18 + Math.random() * 0.4, t + (i / 8) * len);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    const tone = ctx.createOscillator(); tone.type = 'sine'; tone.frequency.setValueAtTime(300 + Math.random() * 300, t); tone.frequency.exponentialRampToValueAtTime(1500, t + len);
    const tg = ctx.createGain(); tg.gain.setValueAtTime(0.025, t); tg.gain.linearRampToValueAtTime(0, t + len);
    s.connect(bp); bp.connect(g); g.connect(this.chain!); tone.connect(tg); tg.connect(this.chain!);
    s.start(t, Math.random()); s.stop(t + len + 0.05); tone.start(t); tone.stop(t + len);
    s.onended = () => { try { g.disconnect(); tg.disconnect(); } catch { /* ignore */ } };
  }
}
