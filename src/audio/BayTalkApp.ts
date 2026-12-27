import type { Game, System } from '../core/Game';
import type { MusicBus } from './MusicBus';

/**
 * BAYTALK Listener - headlines from your pocket (backlog S652).
 *
 * Pulse OS phone app (key 'baytalk') mirroring game.talkRadio. TalkRadio
 * exposes no bulletin history and no station id: its bulletins live only in
 * the #baytalk DOM (head + body children) and it only fires force() breaks
 * while the old in-car radio is on, so this app captures the body text at
 * 1 Hz, keeps the last 5, and seeds itself with local city-desk lines when
 * nothing has aired yet. A 'Refresh' row calls talkRadio.force() and
 * captures the returned text directly.
 *
 * Listen tunes game.music: 'lobby' (the BAYTALK bed) while TalkStation owns
 * the bus, else the old radio's stationIndex mapped to a MusicBus id, else
 * 'backbeat'. Duck re-dips the bus with duck(6, 1.2) every poll while on.
 * A HUD line in region('bc') shows the live headline while wanted is 0 and
 * the latest bulletin is fresh. DOM only while the app is open; 1 Hz poll.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface Bulletin { text: string; at: number; clock: string; source: 'live' | 'desk'; }

const MAX_BULLETINS = 5;
const FRESH_S = 25;
const STORE = 'havocbay-baytalk-listening';
// Old Radio.ts STATIONS order (index 1..9) -> MusicBus station ids.
const RADIO_IDS = ['lowtide', 'neon', 'funktion', 'costa', 'island', 'redline', 'afterglow', 'backbeat', 'smoke'];

const DESK: string[] = [
  'City desk: the gulls of Havoc Bay have filed a weather report. It says "moody, but employable".',
  'Harbour report: the ferry is running, the tide is showing off, and nobody has complained yet.',
  'BAYTALK traffic tip: if the avenue is clear, the drivers are not. Keep your hands on the wheel.',
  'The museum gift shop sold out of replica coins. The museum calls it "a golden age".',
  'Sunset Shore weather-watching: the tide is doing its best impression of a metronome.',
  'A local parrot has learned one sentence. It repeats it at every red light.',
  'Rust Docks announces a new export: "sand, but make it fancy". Trade talks continue.',
  'The beach lifeguard has rescued the same inflatable ring three times this week. The ring is fine.',
];

export class BayTalkApp implements System {
  private disposed = false;
  private acc = 0;
  private opens = 0;
  private wasOpen = false;
  private bulletins: Bulletin[] = [];
  private lastSeenText = '';
  private seeded = false;
  private listenOn = false;
  private duckOn = false;
  private tunedStation: string | null = null;
  private lineEl: HTMLDivElement | null = null;
  private lineKey = '';

  constructor(private game: Game) {
    (game as any).bayTalkApp = this;
    try { this.listenOn = localStorage.getItem(STORE) === 'on'; } catch { /* first run */ }
    this.lineEl = document.createElement('div');
    this.lineEl.id = 'baytalk-app-line';
    this.lineEl.style.cssText = 'pointer-events:none;text-align:center;font-family:Rajdhani,sans-serif;font-weight:600;font-style:italic;font-size:16px;color:#ffe2a8;text-shadow:0 2px 6px rgba(0,0,0,.9);max-width:680px;margin:0 auto;display:none';
    try { game.hud.region('bc').appendChild(this.lineEl); } catch { document.body.appendChild(this.lineEl); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'baytalk', name: 'BAYTALK', glyph: '📻', bg: '#7df0ff', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
    this.seed();
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  private push(text: string, source: Bulletin['source']) {
    const t = text.trim();
    if (!t || this.bulletins.some((b) => b.text === t)) return;
    this.bulletins.unshift({ text: t, at: this.game.time, clock: this.clock(), source });
    if (this.bulletins.length > MAX_BULLETINS) this.bulletins.length = MAX_BULLETINS;
  }

  private seed() {
    if (this.seeded) return;
    this.seeded = true;
    // Desk filler so the app is never empty; live breaks replace it over time.
    const picked = new Set<string>();
    while (picked.size < 3) {
      const line = DESK[Math.floor(Math.random() * DESK.length)];
      if (picked.has(line)) continue;
      picked.add(line);
      this.push(line, 'desk');
    }
  }

  /** Station id from talkRadio's world, else 'backbeat'. */
  private stationId(): string {
    try {
      const ts = (this.game as any).talkStation;
      if (ts && typeof ts.debug === 'function' && ts.debug()?.on === true) return 'lobby';
    } catch { /* no TalkStation */ }
    const idx = Number((this.game as any).audio?.radio?.stationIndex);
    if (Number.isFinite(idx) && idx > 0 && RADIO_IDS[idx - 1]) return RADIO_IDS[idx - 1];
    return 'backbeat';
  }

  private isListening(): boolean {
    const m = this.music();
    return this.listenOn && !!m && m.station !== null && m.station === this.tunedStation;
  }

  private tune(id: string) {
    const m = this.music();
    if (!m || this.disposed) return;
    const start = () => {
      if (this.disposed) return;
      if (!this.game.player?.vehicle) m.setVoicing('full'); // earbuds on foot
      else m.setVoicing('car'); // cabin speakers while driving
      if (m.play(id)) {
        this.listenOn = true; this.tunedStation = id;
        try { localStorage.setItem(STORE, 'on'); } catch { /* private mode */ }
        const s = m.find(id);
        this.game.hud.toast('BAYTALK 1290', s ? `${s.name} ${s.freq} - ${s.genre}` : 'Talk station on');
      } else if (id !== 'backbeat' && m.play('backbeat')) {
        this.listenOn = true; this.tunedStation = 'backbeat';
        try { localStorage.setItem(STORE, 'on'); } catch { /* private mode */ }
        this.game.hud.toast('BAYTALK 1290', 'Talk station on (BACKBEAT 91)');
      } else {
        this.listenOn = false; this.tunedStation = null;
        this.game.hud.toast('BAYTALK 1290', 'Station not ready yet - try again');
      }
    };
    if (m.available) { start(); return; }
    Promise.resolve(m.allowPhone()).then(start).catch(() => { /* stays off; rows still show */ });
  }

  private toggleListen() {
    const m = this.music();
    if (this.isListening() || (this.listenOn && m?.station === this.tunedStation)) {
      if (m && this.tunedStation && m.station === this.tunedStation) m.stop(1.5);
      this.listenOn = false; this.tunedStation = null;
      try { localStorage.setItem(STORE, 'off'); } catch { /* private mode */ }
      this.game.hud.toast('BAYTALK 1290', 'Talk station off');
      return;
    }
    this.tune(this.stationId());
  }

  private refresh() {
    const tr = (this.game as any).talkRadio;
    if (tr && typeof tr.force === 'function') {
      try {
        const text = tr.force();
        if (typeof text === 'string' && text) { this.push(text, 'live'); this.lastSeenText = text.trim(); return; }
      } catch { /* fall through to a desk line */ }
    }
    this.push(DESK[Math.floor(Math.random() * DESK.length)], 'desk');
    this.game.hud.toast('BAYTALK 1290', 'Fresh desk line');
  }

  /** 1 Hz: capture TalkRadio's on-screen bulletin, re-duck, update the HUD line. */
  private poll() {
    try {
      const el = document.getElementById('baytalk');
      const body = el?.children[1] as HTMLElement | undefined;
      const text = body?.textContent ?? '';
      if (text && text !== this.lastSeenText) { this.lastSeenText = text.trim(); this.push(text, 'live'); }
    } catch { /* TalkRadio DOM gone */ }
    if (this.duckOn) { try { this.music()?.duck(6, 1.2); } catch { /* music gone */ } }
    this.updateLine();
  }

  private updateLine() {
    const el = this.lineEl;
    if (!el) return;
    const latest = this.bulletins[0];
    const wanted = Number((this.game as any).wanted?.level) || 0;
    const fresh = !!latest && this.game.time - latest.at < FRESH_S;
    const show = fresh && wanted === 0;
    const key = show ? latest.text : '';
    if (key === this.lineKey) return;
    this.lineKey = key;
    if (show) {
      el.textContent = `BAYTALK 1290 · ${latest.text}`;
      el.style.display = '';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'BayTalk closed', dim: true }];
    const m = this.music();
    const np = m?.nowPlaying() ?? null;
    const listening = this.isListening();
    const rows: PhoneRow[] = [
      {
        t: listening ? '▶ BAYTALK 1290 - ON AIR' : 'BAYTALK 1290',
        s: np ? `${np.name} - ${np.title} · ${np.artist}` : listening ? 'Station starting...' : 'Talk, traffic and things that exploded',
        c: '#7df0ff',
      },
      {
        t: listening ? 'Listen: ON' : 'Listen: OFF',
        s: listening ? `Playing ${this.tunedStation ?? 'talk station'} - tap to stop` : `Tap to tune ${this.stationId()}`,
        c: listening ? '#5dff8a' : '#8a94a8',
        act: () => this.toggleListen(),
      },
      {
        t: this.duckOn ? 'Duck music: ON' : 'Duck music: OFF',
        s: this.duckOn ? 'Music dips 6 dB under headlines' : 'Tap to dip the music while headlines air',
        c: this.duckOn ? '#ffd23f' : '#8a94a8',
        act: () => {
          this.duckOn = !this.duckOn;
          if (this.duckOn) { try { this.music()?.duck(6, 1.2); } catch { /* music gone */ } }
          this.game.hud.toast('BAYTALK 1290', this.duckOn ? 'Ducking music under headlines' : 'Music at full volume');
        },
      },
      { t: 'Refresh headlines', s: 'Pull a fresh break from the desk', c: '#ffe2a8', act: () => this.refresh() },
    ];
    if (!this.bulletins.length) rows.push({ t: 'No bulletins yet', s: 'Tap Refresh headlines', dim: true });
    for (const b of this.bulletins.slice(0, MAX_BULLETINS)) {
      rows.push({
        t: b.text,
        s: `${b.clock} · ${b.source === 'live' ? 'LIVE BREAK' : 'CITY DESK'}${this.game.time - b.at < FRESH_S ? ' · FRESH' : ''}`,
        c: b.source === 'live' ? '#ffe2a8' : undefined,
      });
    }
    return rows;
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const inApp = !!phone?.open && phone?.app === 'baytalk';
    if (inApp && !this.wasOpen) this.opens++;
    this.wasOpen = inApp;
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.poll();
  }

  busy(): boolean { return this.isListening(); }

  debug() {
    return {
      active: this.isListening() || this.bulletins.length > 0,
      visible: this.wasOpen || this.lineKey !== '',
      listening: this.isListening(),
      duckOn: this.duckOn,
      station: this.tunedStation,
      bulletins: this.bulletins.length,
      latest: this.bulletins[0]?.text ?? null,
      opens: this.opens,
    };
  }

  dispose() {
    this.disposed = true;
    const m = this.music();
    if (this.listenOn && this.tunedStation && m?.station === this.tunedStation) { try { m.stop(1.5); } catch { /* gone */ } }
    this.lineEl?.remove();
    this.lineEl = null;
    delete (this.game as any).bayTalkApp;
  }
}
