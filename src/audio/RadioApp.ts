import type { Game, System } from '../core/Game';
import type { MusicBus, MusicStation } from './MusicBus';
import { IS_MOBILE } from '../core/Tier';

/**
 * Pulse Radio app - your stations in your pocket (backlog S613).
 *
 * A Pulse OS phone app (game.phone.registerApp, key 'radio'): now playing,
 * one row per visible station, Next song, music volume +/- and Radio off.
 * All playback goes through game.music (MusicBus) - never a raw <audio> here.
 *
 * Phones: MusicBus.available stays false until a tap calls allowPhone(),
 * which fetches stations.json and then streams one song at a time. Until
 * then the station rows come from FALLBACK_STATIONS (mirroring
 * public/assets/music/stations.json) so the first tap can still tune.
 * Tuning on foot uses voicing 'full' (earbuds), in a vehicle 'car'.
 * Hiding the page on a phone fades out a station this app tuned.
 *
 * No static anchor: the app is worldwide, so it loads with the phone and
 * never streams out from under a player. registerApp() dedupes by key,
 * so a re-created instance never adds a second tile.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

// Fallback only - live stations() from MusicBus wins as soon as it loads.
// Keep in sync with public/assets/music/stations.json (visible stations).
const FALLBACK_STATIONS: MusicStation[] = [
  { id: 'lowtide', name: 'LOWTIDE', freq: '88.1', genre: 'Lo-fi beats', colour: '#7fb7ff', tagline: '', tracks: [] },
  { id: 'neon', name: 'NEON FM', freq: '101.7', genre: 'Synthwave', colour: '#ff3cac', tagline: '', tracks: [] },
  { id: 'funktion', name: 'FUNKTION', freq: '94.3', genre: 'Funk & fusion', colour: '#ffb347', tagline: '', tracks: [] },
  { id: 'costa', name: 'COSTA BRISA', freq: '99.5', genre: 'Bossa & beach lounge', colour: '#2ee6c5', tagline: '', tracks: [] },
  { id: 'island', name: 'ISLAND PULSE', freq: '105.9', genre: 'Reggae & island grooves', colour: '#7cff6b', tagline: '', tracks: [] },
  { id: 'redline', name: 'REDLINE 97', freq: '97.1', genre: 'Rock & drive', colour: '#ff4b3a', tagline: '', tracks: [] },
  { id: 'afterglow', name: 'AFTERGLOW', freq: '103.3', genre: 'House & dance-pop', colour: '#b26bff', tagline: '', tracks: [] },
  { id: 'backbeat', name: 'BACKBEAT 91', freq: '91.7', genre: 'Instrumental hip-hop', colour: '#ffe14d', tagline: '', tracks: [] },
  { id: 'smoke', name: 'SMOKE & KEYS', freq: '107.5', genre: 'Jazz', colour: '#d9a066', tagline: '', tracks: [] },
];

function safeColour(c: string | undefined, fallback = '#ff3cac'): string {
  return c && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback;
}
function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function clamp01(v: number): number { return Math.min(1, Math.max(0, v)); }

export class RadioApp implements System {
  private disposed = false;
  private opens = 0;
  private wasInRadio = false;
  private appTuned = false; // last tune came from this app (page-hide fade-out)

  private onVisibility = () => {
    if (this.disposed || !IS_MOBILE || !document.hidden) return;
    const m = this.music();
    if (this.appTuned && m?.station) { this.appTuned = false; m.stop(1.5); }
  };

  constructor(private game: Game) {
    (game as any).radioApp = this;
    document.addEventListener('visibilitychange', this.onVisibility);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'radio', name: 'RADIO', glyph: '♪', bg: '#ff3cac',
          rows: () => this.rows(),
        });
      } catch { /* phone app is optional */ }
    }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }

  private audio() {
    const a = (this.game as any).audio;
    return a && typeof a.setVolume === 'function' && typeof a.getVolume === 'function' ? a : undefined;
  }

  private stations(): MusicStation[] {
    const m = this.music();
    if (m?.available) {
      const live = m.stations();
      if (live.length) return live;
    }
    return FALLBACK_STATIONS;
  }

  private volume(): number {
    const a = this.audio();
    if (!a) return 0.7; // AudioEngine default for the music bus
    const v = Number(a.getVolume('music'));
    return Number.isFinite(v) ? clamp01(v) : 0.7;
  }

  private tune(id: string) {
    const m = this.music();
    if (!m || this.disposed) return;
    const start = () => {
      if (this.disposed) return;
      if (!this.game.player?.vehicle) m.setVoicing('full'); // earbuds on foot
      else m.setVoicing('car'); // cabin speakers while driving
      if (m.play(id)) {
        this.appTuned = true;
        const s = m.find(id);
        if (s) this.game.hud.toast('RADIO', `${s.name} ${s.freq} - ${s.genre}`);
      }
    };
    if (m.available) { start(); return; }
    // Phone (or manifest still loading): unlock from this tap, then play.
    // allowPhone() resolves with the manifest; play() re-checks availability.
    Promise.resolve(m.allowPhone()).then(start).catch(() => { /* radio stays off; rows still show */ });
  }

  private setVolume(delta: number) {
    const a = this.audio();
    if (!a) { this.game.hud.toast('NO AUDIO', 'Music volume is not ready'); return; }
    const next = clamp01(Math.round((this.volume() + delta) * 10) / 10);
    a.setVolume('music', next);
    this.game.hud.toast('MUSIC VOLUME', `${Math.round(next * 100)}%`, 1.5);
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Radio closed', dim: true }];
    const m = this.music();
    const np = m?.nowPlaying() ?? null;
    const rows: PhoneRow[] = [];

    // 1 - now playing (or Radio off)
    if (np) {
      rows.push({
        t: np.name,
        s: `${np.title} - ${np.artist}${np.dur > 0 ? ` · ${fmtTime(np.pos)} / ${fmtTime(np.dur)}` : ''}`,
        c: safeColour(np.colour),
      });
    } else if (m?.station) {
      const s = m.find(m.station);
      rows.push({ t: s ? s.name : 'RADIO TUNED', s: 'Song loading...', c: s ? safeColour(s.colour) : '#ff3cac' });
    } else {
      rows.push({
        t: 'Radio off',
        s: m && !m.available ? 'Tap a station to load radio' : 'Pick a station below',
        c: '#ff3cac', dim: true,
      });
    }

    // 2 - one row per visible station
    for (const s of this.stations()) {
      const current = !!m && m.station === s.id;
      rows.push({
        t: current ? `▶ ${s.name}` : s.name,
        s: `${s.freq} · ${s.genre}${current ? ' · NOW PLAYING' : ''}`,
        c: safeColour(s.colour),
        act: () => this.tune(s.id),
      });
    }

    // 3 - transport + volume
    rows.push({
      t: 'Next song',
      s: m?.station ? 'Skip to the next track' : 'Radio is off - pick a station first',
      dim: !m?.station,
      act: () => {
        if (!m?.station) { this.game.hud.toast('RADIO OFF', 'Pick a station first'); return; }
        m.next();
      },
    });
    const v = this.volume();
    rows.push({
      t: 'Music volume +',
      s: `${Math.round(v * 100)}% -> ${Math.round(clamp01(Math.round((v + 0.1) * 10) / 10) * 100)}%`,
      act: () => this.setVolume(0.1),
    });
    rows.push({
      t: 'Music volume -',
      s: `${Math.round(v * 100)}% -> ${Math.round(clamp01(Math.round((v - 0.1) * 10) / 10) * 100)}%`,
      act: () => this.setVolume(-0.1),
    });
    rows.push({
      t: 'Radio off',
      s: m?.station ? 'Fade out over 1.5 s' : 'Already off',
      dim: !m?.station,
      act: () => { this.appTuned = false; m?.stop(1.5); this.game.hud.toast('RADIO OFF', ''); },
    });
    return rows;
  }

  update() {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const inRadio = !!phone?.open && phone?.app === 'radio';
    if (inRadio && !this.wasInRadio) this.opens++;
    this.wasInRadio = inRadio;
  }

  busy(): boolean { return this.appTuned && !!this.music()?.station; }

  debug() {
    return {
      active: !!this.music()?.playing,
      visible: this.wasInRadio,
      opens: this.opens,
      station: this.music()?.station ?? null,
    };
  }

  dispose() {
    this.disposed = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    delete (this.game as any).radioApp;
  }
}
