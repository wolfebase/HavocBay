import type { Game, System } from '../core/Game';
import type { MusicBus, MusicChange } from './MusicBus';

/**
 * Radio Breaks - DJ lines and fake ads between songs (backlog S611).
 *
 * Listens to game.music.onChange (registered once, in the constructor, with a
 * late-hook retry in update() like StationCard): only kind 'track' counts,
 * and only one break in three track changes shows. A break is a DJ line from
 * the playing station's dj list (plus this file's EXTRA lines) or, one time
 * in four, an ad from game.music.manifest.ads. It renders as a caption card
 * for 6 s in game.hud.region('tc'), appended after the station card so it
 * sits under it: small caps station name, then the line in italic.
 *
 * Gates: hidden stations (score, lobby) never break; no break while a
 * dialogue is playing (Dialogue exposes no public `active` - verified in
 * src/missions/Dialogue.ts, it has a private `playing` and debug().playing,
 * so both are checked); on the stream at most one break every 90 s. Spoken
 * voice via speechSynthesis is OFF by default (localStorage
 * 'havocbay-radio-voice' === '1') and never used on the stream.
 * The last 6 lines are never repeated.
 */
const SHOW_SECS = 6;
const STREAM_GAP_SECS = 90;
const VOICE_KEY = 'havocbay-radio-voice';
const HIDDEN = new Set(['score', 'lobby']);

const CSS = `
#radio-break{pointer-events:none;text-align:center;opacity:0;
 transform:translateY(-8px);transition:opacity .5s ease,transform .5s ease;
 max-width:min(640px,92vw);margin:6px auto 0;color:#fff;
 text-shadow:0 2px 6px rgba(0,0,0,.9),0 0 3px rgba(0,0,0,.9)}
#radio-break.on{opacity:1;transform:translateY(0);transition:opacity .25s ease,transform .25s ease}
#radio-break .rb-head{font-family:'Bebas Neue','Rajdhani',sans-serif;font-size:19px;
 letter-spacing:4px;text-transform:uppercase;line-height:1.1}
#radio-break .rb-head b{font-weight:400;font-size:15px;letter-spacing:2px;margin-left:8px;opacity:.85}
#radio-break .rb-line{font-family:'Rajdhani',sans-serif;font-weight:600;font-style:italic;
 font-size:19px;line-height:1.25;margin-top:4px;color:#ffe2a8}
#radio-break .rb-bar{height:2px;margin:7px auto 0;width:min(300px,70%);border-radius:2px;background:#ff3cac}
@media (max-width:720px){ #radio-break .rb-line{font-size:17px} #radio-break .rb-head{font-size:16px} }
`;

/** Original DJ lines, keyed by station id: Havoc Bay satire - districts, traffic, cops, gulls, the bridge. */
const EXTRA: Record<string, string[]> = {
  lowtide: [
    'A gull just stole a fry from the Rust Docks pier. We tried to intervene. The gull has a lawyer.',
    'Bridge traffic is moving at a respectful crawl. The tide is doing its best too.',
  ],
  neon: [
    'Somewhere a cop just turned the radio up so he could hear the siren over it. Respect.',
    'If your headlights are on and your licence is not, Neon FM still loves you.',
  ],
  funktion: [
    'FUNK-TION! If your cab is bouncing, Crown Heights is not the problem. It is the groove.',
    'A traffic jam on the Fortuna Bridge? Perfect. The horns are just the rhythm section now.',
  ],
  costa: [
    'The Sunset Shore gulls are union now. They demand crumbs and a quieter radio.',
    'Costa Brisa reminds you: the ferry is late, the sun is not, and neither are we.',
  ],
  island: [
    'Isla Fortuna cops drive slower than the ferry. The ferry has a union rep. The cops do not.',
    'One love, one lane, zero tolerance for driving into the canal. Again.',
  ],
  redline: [
    'Redline 97: if a siren passes, do not panic. We duck the music for them too.',
    'Rust Docks, 2 a.m., engine hot, radio louder. That is not trouble. That is a shift.',
  ],
  afterglow: [
    'The dancefloor never closes, but the bridge toll booth does. Plan accordingly.',
    'If you just ran a red light, Afterglow heard it. We turned it into a beat.',
  ],
  backbeat: [
    'Backbeat 91: no lyrics, so your inner monologue gets the whole channel to itself.',
    'A Crown Heights corner store, bass through the wall, gull on the roof. That is home.',
  ],
  smoke: [
    'Smoke and Keys, from a basement with great acoustics and a cop car parked outside. Coincidence.',
    'Improvised jazz for drivers who improvise their route through the Rust Docks.',
  ],
};

export class RadioBreaks implements System {
  private root: HTMLDivElement;
  private headEl: HTMLDivElement;
  private lineEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private hideT = 0;
  private trackCount = 0;
  private breaks = 0;
  private last = '';
  private lastHead = '';
  private lastLine = '';
  private lastColour = '';
  private lastShownAt = -1e9; // game.time of last shown break
  private recent: string[] = []; // last 6 lines shown, never repeated
  private pending: { name: string; freq: string; colour: string; text: string; isAd: boolean } | null = null;
  private hooked = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).radioBreaks = this;
    const st = document.createElement('style');
    st.id = 'radio-break-css';
    st.textContent = CSS;
    document.head.appendChild(st);

    this.root = document.createElement('div');
    this.root.id = 'radio-break';
    this.root.setAttribute('aria-live', 'polite');
    this.headEl = document.createElement('div'); this.headEl.className = 'rb-head';
    this.lineEl = document.createElement('div'); this.lineEl.className = 'rb-line';
    this.barEl = document.createElement('div'); this.barEl.className = 'rb-bar';
    this.root.append(this.headEl, this.lineEl, this.barEl);
    try { game.hud.region('tc').appendChild(this.root); }
    catch { document.body.appendChild(this.root); }

    this.hook();
  }

  private hook() {
    if (this.hooked || this.disposed) return;
    const m = (this.game as any).music as MusicBus | undefined;
    if (!m) return;
    this.hooked = true;
    m.onChange((c: MusicChange) => { if (!this.disposed) this.onChange(c); });
  }

  private isStream(): boolean { return !!(this.game as any).audio?.eng?.stream; }

  private dialoguePlaying(): boolean {
    const d = (this.game as any).dialogue;
    if (!d) return false;
    if (d.active === true || d.playing === true) return true;
    try { return d.debug?.()?.playing === true; } catch { return false; }
  }

  private voiceOn(): boolean {
    if (this.isStream()) return false;
    try { return localStorage.getItem(VOICE_KEY) === '1'; } catch { return false; }
  }

  private stationCardVisible(): boolean {
    try { return (this.game as any).stationCard?.debug?.().visible === true; } catch { return false; }
  }

  private onChange(c: MusicChange) {
    if (c.kind === 'stop') { this.pending = null; this.hide(); return; }
    if (c.kind !== 'track' || !c.now) return;
    this.trackCount++;
    if (this.trackCount % 3 !== 0) return; // one break in three
    if (HIDDEN.has(c.now.station)) return;
    const m = (this.game as any).music as MusicBus | undefined;
    const station = m?.find(c.now.station);
    if (!station || station.hidden) return;
    if (this.dialoguePlaying()) return;
    if (this.isStream() && this.game.time - this.lastShownAt < STREAM_GAP_SECS) return;
    const pick = this.pick(station, m);
    if (!pick) return;
    // Never stack on a station card (or another break): wait for it to clear.
    if (this.hideT > 0 || this.stationCardVisible()) {
      this.pending = { name: c.now.name, freq: c.now.freq, colour: station.colour, text: pick.text, isAd: pick.isAd };
      return;
    }
    this.show(c.now.name, c.now.freq, station.colour, pick.text, pick.isAd);
  }

  private pick(station: { id: string; dj?: string[] }, m: MusicBus | undefined): { text: string; isAd: boolean } | null {
    const ads = m?.manifest?.ads ?? [];
    if (ads.length && Math.random() < 0.25) {
      const fresh = ads.filter((a) => !this.recent.includes(a));
      if (fresh.length) return { text: fresh[Math.floor(Math.random() * fresh.length)], isAd: true };
    }
    const pool = [...(station.dj ?? []), ...(EXTRA[station.id] ?? [])];
    if (!pool.length) return null;
    const fresh = pool.filter((l) => !this.recent.includes(l));
    const use = fresh.length ? fresh : pool;
    return { text: use[Math.floor(Math.random() * use.length)], isAd: false };
  }

  private show(name: string, freq: string, colour: string, text: string, isAd: boolean) {
    const head = freq ? `${name} ${freq}` : name;
    if (head !== this.lastHead) {
      this.lastHead = head;
      this.headEl.textContent = '';
      this.headEl.append(name);
      if (freq) this.headEl.appendChild(document.createTextNode(' '));
      if (freq) {
        const b = document.createElement('b');
        b.textContent = freq;
        this.headEl.appendChild(b);
      }
    }
    if (text !== this.lastLine) {
      this.lastLine = text;
      this.lineEl.textContent = text;
    }
    const safe = /^#[0-9a-f]{6}$/i.test(colour ?? '') ? colour : '#ff3cac';
    if (safe !== this.lastColour) { this.lastColour = safe; this.barEl.style.background = safe; }
    this.last = `${name}: ${text}`;
    this.hideT = SHOW_SECS;
    this.lastShownAt = this.game.time;
    this.breaks++;
    this.recent.push(text);
    if (this.recent.length > 6) this.recent.shift();
    this.root.classList.add('on');
    if (this.voiceOn()) this.speak(isAd ? `AD: ${text}` : `${name}. ${text}`);
  }

  private speak(text: string) {
    try {
      if (typeof speechSynthesis === 'undefined') return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.05;
      speechSynthesis.speak(u);
    } catch { /* voice is a bonus, never a blocker */ }
  }

  private hide() {
    this.hideT = 0;
    this.root.classList.remove('on');
    try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* ignore */ }
  }

  update(dt: number) {
    this.hook();
    if (this.pending && this.hideT <= 0 && !this.stationCardVisible() && !this.dialoguePlaying()) {
      const p = this.pending;
      this.pending = null;
      this.show(p.name, p.freq, p.colour, p.text, p.isAd);
    }
    if (this.hideT <= 0) return;
    this.hideT -= dt;
    if (this.hideT <= 0) this.hide();
  }

  busy(): boolean { return this.hideT > 0 || this.pending !== null; }

  debug() {
    return { active: this.hooked, visible: this.root.classList.contains('on'), breaks: this.breaks, last: this.last };
  }

  dispose() {
    this.disposed = true;
    this.pending = null;
    this.hide();
    this.root.remove();
    document.getElementById('radio-break-css')?.remove();
    delete (this.game as any).radioBreaks;
  }
}
