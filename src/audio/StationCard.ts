import type { Game, System } from '../core/Game';
import type { MusicBus, MusicChange, NowPlaying } from './MusicBus';

/**
 * StationCard - the car-radio name card (COOKBOOK R18 / backlog S609).
 *
 * Listens to game.music.onChange (registered once, in the constructor):
 *   kind 'station' -> 4.5 s card: big station name, frequency, genre, tagline,
 *                     with a thin bar in the station colour underneath.
 *   kind 'track'   -> smaller 3 s line: "title - artist".
 *   kind 'stop'    -> hide at once.
 * The DOM is built once and appended to game.hud.region('tc'); update() only
 * counts the timer down and flips the 'on' class, so the CSS transition does
 * the glide (0.25 s in, 0.6 s out) with no per-frame DOM writes.
 * Station cards are gated to one per 20 s (the stream does not want a new
 * card on every mood cut); a track line may interrupt a station card, which
 * is the moment viewers expect the song title to land.
 */
const STATION_SECS = 4.5;
const TRACK_SECS = 3;
const STATION_GAP_SECS = 20;

const CSS = `
#station-card{pointer-events:none;text-align:center;white-space:nowrap;opacity:0;
 transform:translateY(-10px);transition:opacity .6s ease,transform .6s ease;
 color:#fff;text-shadow:0 2px 6px rgba(0,0,0,.9),0 0 3px rgba(0,0,0,.9);
 max-width:min(720px,92vw);margin-top:6px}
#station-card.on{opacity:1;transform:translateY(0);transition:opacity .25s ease,transform .25s ease}
#station-card .sc-name{font-family:'Bebas Neue','Rajdhani',sans-serif;font-size:42px;
 letter-spacing:4px;line-height:1;text-transform:uppercase}
#station-card .sc-name b{font-weight:400;margin-left:12px;font-size:26px;letter-spacing:2px}
#station-card .sc-sub{font-family:'Rajdhani',sans-serif;font-weight:700;font-size:18px;
 letter-spacing:3px;text-transform:uppercase;margin-top:4px;opacity:.95}
#station-card .sc-tag{font-family:'Rajdhani',sans-serif;font-weight:600;font-style:italic;
 font-size:17px;letter-spacing:1px;color:#ffe2a8;margin-top:5px}
#station-card .sc-bar{height:3px;margin:8px auto 0;width:min(420px,80%);border-radius:2px;background:#ff3cac}
#station-card .sc-track{font-family:'Rajdhani',sans-serif;font-weight:700;font-size:22px;
 letter-spacing:2px;text-transform:uppercase}
#station-card .sc-track span{font-weight:600;opacity:.85;letter-spacing:1px;text-transform:none}
#station-card .sc-bar-track{height:2px;margin:6px auto 0;width:min(320px,70%);border-radius:2px;background:#ff3cac}
#station-card.track .sc-name,#station-card.track .sc-sub,#station-card.track .sc-tag,
#station-card.track .sc-bar{display:none}
#station-card.thin .sc-sub,#station-card.thin .sc-tag,#station-card.thin .sc-bar,
#station-card.thin .sc-track,#station-card.thin .sc-bar-track{display:none}
#station-card.thin .sc-name{font-size:19px;letter-spacing:3px}
#station-card:not(.track) .sc-track,#station-card:not(.track) .sc-bar-track{display:none}
@media (max-width:720px){
 #station-card{white-space:normal}
 #station-card .sc-name{font-size:26px;letter-spacing:2px}
 #station-card .sc-name b{font-size:20px;margin-left:8px}
 #station-card .sc-sub,#station-card .sc-tag{display:none}
 #station-card .sc-track{font-size:24px}
 #station-card .sc-bar{margin-top:6px}
}
`;

export class StationCard implements System {
  private root: HTMLDivElement;
  private nameEl: HTMLDivElement;
  private subEl: HTMLDivElement;
  private tagEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private trackEl: HTMLDivElement;
  private trackBarEl: HTMLDivElement;
  private hideT = 0;
  private lastStationAt = -1e9; // game.time of last shown station card
  private shown = 0;
  private last = '';
  private lastName = '';
  private lastSub = '';
  private lastTag = '';
  private lastTrack = '';
  private lastColour = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).stationCard = this;
    const st = document.createElement('style');
    st.id = 'station-card-css';
    st.textContent = CSS;
    document.head.appendChild(st);

    this.root = document.createElement('div');
    this.root.id = 'station-card';
    this.root.setAttribute('aria-live', 'polite');
    this.nameEl = document.createElement('div'); this.nameEl.className = 'sc-name';
    this.subEl = document.createElement('div'); this.subEl.className = 'sc-sub';
    this.tagEl = document.createElement('div'); this.tagEl.className = 'sc-tag';
    this.barEl = document.createElement('div'); this.barEl.className = 'sc-bar';
    this.trackEl = document.createElement('div'); this.trackEl.className = 'sc-track';
    this.trackBarEl = document.createElement('div'); this.trackBarEl.className = 'sc-bar-track';
    this.root.append(this.nameEl, this.subEl, this.tagEl, this.barEl, this.trackEl, this.trackBarEl);
    try { game.hud.region('tc').appendChild(this.root); }
    catch { document.body.appendChild(this.root); }

    const m = (game as any).music as MusicBus | undefined;
    if (m) m.onChange((c: MusicChange) => { if (!this.disposed) this.onChange(c); });
    // If MusicBus is created after this system, AudioSystem sets game.music
    // before systems run in practice; poll once via update() until hooked.
    this.hooked = !!m;
  }
  private hooked = false;

  private onChange(c: MusicChange) {
    if (c.kind === 'stop') { this.hide(); return; }
    if (!c.now) return;
    if (c.kind === 'station') this.showStation(c.now);
    else if (c.kind === 'track') this.showTrack(c.now);
  }

  /** Hidden stations (score, lobby) have no frequency to show. */
  private isHidden(n: NowPlaying): boolean {
    return (this.game as any).music?.find(n.station)?.hidden === true || !n.freq;
  }

  private showHidden(n: NowPlaying) {
    // Thin one-liner only: "HAVOC BAY - Original score" / "HAVOC BAY - Lobby".
    this.lastStationAt = this.game.time;
    this.root.classList.remove('track');
    this.root.classList.add('thin');
    const text = `${n.name} - ${n.genre}`;
    if (text !== this.lastName) { this.lastName = text; this.nameEl.textContent = text; }
    this.last = text;
    this.hideT = TRACK_SECS;
    this.shown++;
    this.root.classList.add('on');
  }

  private showStation(n: NowPlaying) {
    if (this.isHidden(n)) { this.showHidden(n); return; }
    // One station card per 20 s: mood cuts / rapid retuning must not stack cards.
    if (this.game.time - this.lastStationAt < STATION_GAP_SECS) return;
    this.lastStationAt = this.game.time;
    const m = (this.game as any).music as MusicBus | undefined;
    const tagline = m?.find(n.station)?.tagline ?? '';
    this.root.classList.remove('track');
    this.root.classList.remove('thin');
    this.setText(this.nameEl, `${n.name} ${n.freq}`, n, true);
    this.setText(this.subEl, n.genre, n, false);
    this.setText(this.tagEl, tagline, n, false);
    this.paint(n);
    this.last = `${n.name} ${n.freq} - ${n.genre}`;
    this.hideT = STATION_SECS;
    this.shown++;
    this.root.classList.add('on');
  }

  private showTrack(n: NowPlaying) {
    if (this.isHidden(n)) return; // hidden stations never get per-song lines
    // Track lines may interrupt a station card: that is the expected GTA moment.
    this.root.classList.add('track');
    this.root.classList.remove('thin');
    const text = `${n.title} - ${n.artist}`;
    if (text !== this.lastTrack) {
      this.lastTrack = text;
      this.trackEl.textContent = '';
      const t = document.createElement('span');
      t.textContent = n.title;
      this.trackEl.append(t, ` - ${n.artist}`);
    }
    this.paint(n);
    this.last = text;
    this.hideT = TRACK_SECS;
    this.shown++;
    this.root.classList.add('on');
  }

  private paint(n: NowPlaying) {
    const colour = /^#[0-9a-f]{6}$/i.test(n.colour ?? '') ? n.colour : '#ff3cac';
    if (colour === this.lastColour) return;
    this.lastColour = colour;
    this.barEl.style.background = colour;
    this.trackBarEl.style.background = colour;
  }

  /** Name uses two runs (name + freq) so the frequency can be smaller, like Radio.ts. */
  private setText(el: HTMLElement, value: string, n: NowPlaying, isName: boolean) {
    if (isName) {
      if (value === this.lastName) return;
      this.lastName = value;
      el.textContent = '';
      el.append(n.name, document.createTextNode(' '));
      const b = document.createElement('b');
      b.textContent = n.freq;
      el.appendChild(b);
      return;
    }
    if (el === this.subEl) {
      if (value === this.lastSub) return;
      this.lastSub = value;
    } else {
      if (value === this.lastTag) return;
      this.lastTag = value;
    }
    el.textContent = value;
  }

  private hide() {
    this.hideT = 0;
    this.root.classList.remove('on');
  }

  update(dt: number) {
    if (!this.hooked) {
      const m = (this.game as any).music as MusicBus | undefined;
      if (m) { this.hooked = true; m.onChange((c: MusicChange) => { if (!this.disposed) this.onChange(c); }); }
    }
    if (this.hideT <= 0) return;
    this.hideT -= dt;
    if (this.hideT <= 0) this.hide();
  }

  busy(): boolean { return this.hideT > 0; }

  debug() {
    return { active: this.hooked, visible: this.root.classList.contains('on'), shown: this.shown, last: this.last };
  }

  dispose() {
    this.disposed = true;
    this.hide();
    this.root.remove();
    document.getElementById('station-card-css')?.remove();
    delete (this.game as any).stationCard;
  }
}
