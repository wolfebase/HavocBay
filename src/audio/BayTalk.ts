import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { MusicBus, MusicStation } from './MusicBus';
import { props } from '../render/PropKit';

/**
 * BAYTALK 1290 - news made from your own crimes (S702).
 *
 * A tenth MusicBus station, distinct from TalkRadio / TalkStation /
 * BayTalkApp: stations.json has no talk station with tracks, so this
 * registers a synthetic 'baytalk1290' entry once the manifest loads,
 * reusing the hidden 'lobby' bed tracks (real CC0 files). Tuning it
 * plays that bed while bulletins air on a card in hud.region('tc').
 *
 * Bulletins are built from live state only: bus events (cash / crime /
 * wantedChanged / mission / vehicleDestroyed), game.stats top speed,
 * the Stunts best combo, and game.gfx.timeOfDay / weather. Every 3rd
 * bulletin is an ad read for a fictional billboard brand. History is
 * kept (max 5) for the phone app (key 'baytalk1290'); a sign + desk
 * on the pavement at (-41, -71.5) face the z=-82 avenue for the show.
 */

const SX = -41, SZ = -71.5; // pavement north of the z=-82 avenue
const MIN_WAIT = 90, MAX_WAIT = 150, CARD_S = 8, MAX_BULLETINS = 5;
const STATION_ID = 'baytalk1290';

interface Bulletin { text: string; at: number; clock: string; kind: string }
interface CashEntry { amount: number; reason: string; at: number }
interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

const ADS: string[] = [
  'FIZZ BAY: taste the tide. Two for one, because one tide is never enough.',
  'VOLT RUSH: zero sleep, all go. Now in a flavour that hums.',
  'KRAKEN KOLA: unleash the deep. Ice cold, tentacle approved.',
  'BAY MUTUAL: we cover the chaos. If it dents, we pay. If it haunts, we pay more.',
  'TIDEWATER COFFEE: roasted on the pier. Free refill, free seagull supervision.',
  'GULL PHARMACY: open late, walk-ins welcome. The gulls have a discount card.',
  'BAYLINE BAIL BONDS: stuck? We post bail faster than you can say officer.',
  'TIDEWATER TOWING: we pull you out. Slowly, professionally, and only slightly smugly.',
  'SUNSET GELATO: twenty-four flavours of summer. Pick one. Regret nothing.',
  'NEON RECORDS: vinyl, tapes, beats. Buy, sell, trade. No refunds on regret.',
  'GOLDEN TACOS: three dollars, one napkin, zero apologies.',
  'MIDLINE MARKET: fresh produce, older gossip. Both are free with purchase.',
];

export class BayTalk implements System {
  static anchor = { x: SX, z: SZ, r: 35 };
  private disposed = false;
  private group = new THREE.Group();
  private card: HTMLDivElement | null = null;
  private headEl: HTMLDivElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private cardOn = false;
  private hideT = 0;
  private cardKey = '';

  private tuned = false; // we asked for the station (may still be loading)
  private stationRegistered = false;
  private acc = 0;
  private nextIn = 20; // first bulletin lands soon after boot
  private bulletins: Bulletin[] = [];
  private cashLog: CashEntry[] = [];
  private crimesSince = 0;
  private lastCrime = '';
  private lastWanted = 0;
  private lastMission = '';
  private destroyedSince = 0;
  private lastSpeed = 0;
  private lastCombo = 0;
  private airCount = 0;

  constructor(private game: Game) {
    (game as any).bayTalk = this;
    this.group.name = 'baytalk-1290';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: Math.PI, text: 'BAYTALK\n1290', color: 0x35c8ff });
    props.add(this.group, 'desk', { x: SX - 4.5, z: SZ, rotY: Math.PI, text: 'NEWS DESK', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: SX + 4.5, z: SZ });
    props.add(this.group, 'bench', { x: SX, z: SZ - 2.2, rotY: Math.PI });

    const st = document.createElement('style');
    st.id = 'baytalk1290-css';
    st.textContent = '#baytalk1290-card{margin:0 auto;text-align:center;pointer-events:none;opacity:0;transition:opacity .3s;text-shadow:0 2px 6px rgba(0,0,0,.9);z-index:5;max-width:680px}'
      + '#baytalk1290-card.on{opacity:1}'
      + '#baytalk1290-card .bt1290-h{font-family:"Bebas Neue","Rajdhani",sans-serif;font-size:26px;letter-spacing:4px;color:#7df0ff;line-height:1}'
      + '#baytalk1290-card .bt1290-b{font-family:Rajdhani,sans-serif;font-weight:600;font-style:italic;font-size:17px;letter-spacing:.5px;color:#ffe2a8;margin-top:4px;line-height:1.35}';
    document.head.appendChild(st);
    this.card = document.createElement('div');
    this.card.id = 'baytalk1290-card';
    this.headEl = document.createElement('div'); this.headEl.className = 'bt1290-h';
    this.bodyEl = document.createElement('div'); this.bodyEl.className = 'bt1290-b';
    this.card.append(this.headEl, this.bodyEl);
    try { game.hud.region('tc').appendChild(this.card); } catch { document.body.appendChild(this.card); }

    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'baytalk1290', name: 'BAYTALK 1290', glyph: '📻', bg: '#7df0ff', rows: () => this.rows() }); } catch { /* phone app optional */ }
    }

    game.bus.on('cash', (e) => {
      this.cashLog.push({ amount: e.amount, reason: e.reason || 'a payday', at: this.game.time });
      if (this.cashLog.length > 8) this.cashLog.shift();
    });
    game.bus.on('crime', (e) => { this.crimesSince++; this.lastCrime = e.kind || 'trouble'; });
    game.bus.on('wantedChanged', (e) => { this.lastWanted = e.level; if (e.level > 0) this.crimesSince++; });
    game.bus.on('mission', (e) => { if (e.kind === 'pass' || e.kind === 'fail') this.lastMission = e.id || 'a job'; });
    game.bus.on('vehicleDestroyed', () => { this.destroyedSince++; });
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }

  /** Register the synthetic station once the manifest (with 'lobby') is in. */
  private registerStation() {
    if (this.stationRegistered) return;
    const m = this.music();
    const manifest = m?.manifest;
    if (!manifest || m.find(STATION_ID)) { this.stationRegistered = true; return; }
    const bed = manifest.stations.find((s) => s.id === 'lobby');
    if (!bed || !bed.tracks.length) return;
    const station: MusicStation = {
      id: STATION_ID, name: 'BAYTALK 1290', freq: '1290', genre: 'Talk news',
      tagline: 'News, traffic and things that exploded', colour: '#7df0ff',
      moods: ['lobby'], districts: ['Crown Heights'], tracks: bed.tracks,
      dj: ['BAYTALK 1290. News, traffic and things that exploded.', 'The desk is live, the city is awake.'],
    };
    manifest.stations.push(station);
    if (manifest.moods?.lobby && !manifest.moods.lobby.includes(STATION_ID)) manifest.moods.lobby.push(STATION_ID);
    this.stationRegistered = true;
  }

  start() { this.tune(); }
  stop() { this.release(); }

  private tune() {
    if (this.disposed) return;
    const m = this.music();
    if (!m) { this.tuned = true; return; }
    this.registerStation();
    if (!m.available || !m.find(STATION_ID)) { this.tuned = true; return; } // retried every second
    if (m.station === STATION_ID) { this.tuned = true; return; }
    if (m.play(STATION_ID)) {
      this.tuned = true;
      m.setVoicing(this.game.player?.vehicle ? 'car' : 'full');
      this.game.hud.toast('BAYTALK 1290', 'On air - bulletins from your own city');
    } else if (!this.game.player?.vehicle) {
      // Phones: unlock music on this tap, then tune.
      try { Promise.resolve(m.allowPhone()).then(() => { if (!this.disposed) this.tune(); }).catch(() => {}); } catch { /* stays off */ }
    }
  }

  private release() {
    const m = this.music();
    if (m?.station === STATION_ID) { try { m.stop(1.2); } catch { /* gone */ } }
    this.tuned = false;
    this.hideCard();
  }

  /** Public for the phone app / tests: air a bulletin immediately. */
  force(): string { const t = this.compose(); this.air(t, true); return t; }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  private hourBand(): string {
    const h = this.game.gfx.timeOfDay % 24;
    if (h < 5) return 'the small hours'; if (h < 9) return 'early morning';
    if (h < 12) return 'the morning'; if (h < 17) return 'the afternoon';
    if (h < 21) return 'dusk'; return 'the night';
  }

  private district(): string {
    try { return this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).name; } catch { return 'Crown Heights'; }
  }

  private speedKmh(): number {
    const s = (this.game as any).stats as { topSpeedKmh?: number } | undefined;
    return Number(s?.topSpeedKmh) || 0;
  }

  private combo(): number {
    try { return (this.game as any).stunts?.bestCombo?.() ?? 0; } catch { return 0; }
  }

  private compose(): string {
    const speed = this.speedKmh();
    const combo = this.combo();
    const hot = this.lastWanted > 0 || this.crimesSince > 0;
    const bigCash = [...this.cashLog].reverse().find((c) => Math.abs(c.amount) >= 120);
    // A real record since the last bulletin beats filler.
    if (speed > this.lastSpeed + 10) { this.lastSpeed = speed; return `Speed desk: a listener clocked ${Math.round(speed)} km/h through ${this.district()} at ${this.clock()}. The speedometer was seen sweating.`; }
    if (combo > this.lastCombo + 50) { this.lastCombo = combo; return `Stunt desk: a ${combo.toLocaleString('en-US')}-point combo just landed in ${this.district()}. The desk is still checking the math.`; }
    if (hot) {
      this.crimesSince = 0;
      const stars = '★'.repeat(Math.max(1, Math.min(5, this.lastWanted || 1)));
      const what = this.lastCrime ? ` after a ${this.lastCrime.replace(/-/g, ' ')}` : '';
      return `Breaking: ${stars} heat over ${this.district()} at ${this.clock()}${what}. Police say the suspect is "unbothered". Traffic is advised to keep it that way.`;
    }
    if (bigCash) {
      this.cashLog = this.cashLog.filter((c) => c !== bigCash);
      return `Money moves: ${Math.round(Math.abs(bigCash.amount)).toLocaleString('en-US')} dollars changed hands on ${bigCash.reason} at ${this.clock()}. The bank says "no comment". The till says otherwise.`;
    }
    if (this.destroyedSince > 0) { const n = this.destroyedSince; this.destroyedSince = 0; return `Wreck desk: ${n} vehicle${n > 1 ? 's' : ''} written off in the bay so far. The scrapyard sends its regards.`; }
    if (this.lastMission) { const id = this.lastMission; this.lastMission = ''; return `Mission control confirms ${id} went through clean. The city exhales. Briefly.`; }
    if (this.airCount % 3 === 2) return 'AD - ' + ADS[Math.floor(Math.random() * ADS.length)];
    const weather = (this.game as any).weather?.name ?? 'clear';
    return `Weather desk: ${weather} over Havoc Bay in ${this.hourBand()}. Forecasters call it "the usual, with commitment".`;
  }

  private air(text: string, forced: boolean) {
    this.airCount++;
    this.bulletins.unshift({ text, at: this.game.time, clock: this.clock(), kind: text.startsWith('AD - ') ? 'ad' : 'news' });
    if (this.bulletins.length > MAX_BULLETINS) this.bulletins.length = MAX_BULLETINS;
    if (!this.tuned || this.disposed) return; // stored for the phone app, not on air
    const head = text.startsWith('AD - ') ? 'BAYTALK 1290 · AD READ' : 'BAYTALK 1290 · NEWS BREAK';
    if (this.cardKey === head + '|' + text) return;
    this.cardKey = head + '|' + text;
    if (this.headEl && this.bodyEl) { this.headEl.textContent = head; this.bodyEl.textContent = text; }
    if (this.card && !this.cardOn) { this.cardOn = true; this.card.classList.add('on'); }
    this.hideT = CARD_S;
    if (!forced) { try { this.music()?.duck(6, 1.2); } catch { /* music gone */ } }
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35 }); } catch { /* optional */ }
  }

  private hideCard() {
    if (!this.cardOn) return;
    this.cardOn = false;
    this.cardKey = '';
    this.card?.classList.remove('on');
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'BayTalk closed', dim: true }];
    const m = this.music();
    const np = m?.nowPlaying() ?? null;
    const rows: PhoneRow[] = [
      { t: this.tuned ? '▶ BAYTALK 1290 - ON AIR' : 'BAYTALK 1290', s: np && np.station === STATION_ID ? `${np.name} · ${np.title} - ${np.artist}` : 'News made from your own crimes', c: '#7df0ff' },
      { t: this.tuned ? 'Listen: ON' : 'Listen: OFF', s: this.tuned ? 'Tap to turn the desk off' : 'Tap to tune in - bulletins every 90-150 s', c: this.tuned ? '#5dff8a' : '#8a94a8', act: () => (this.tuned ? this.release() : this.tune()) },
      { t: 'Fresh bulletin', s: `Next scheduled in about ${Math.max(0, Math.ceil(this.nextIn))} s`, c: '#ffe2a8', act: () => this.force() },
      { t: 'Your records', s: `${Math.round(this.speedKmh())} km/h top speed · ${this.combo().toLocaleString('en-US')}-point best combo`, c: '#8a94a8' },
    ];
    if (!this.bulletins.length) rows.push({ t: 'No bulletins yet', s: 'Tap Fresh bulletin', dim: true });
    for (const b of this.bulletins) rows.push({ t: b.text, s: `${b.clock} · ${b.kind === 'ad' ? 'AD READ' : 'NEWS'}`, c: b.kind === 'ad' ? '#ffe2a8' : undefined });
    return rows;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.hideT > 0) { this.hideT -= dt; if (this.hideT <= 0) this.hideCard(); }
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - SX) ** 2 + (cam.z - SZ) ** 2 < 260 * 260;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'baytalk-1290', x: SX, y: 1.5, z: SZ, r: 6, priority: 3, vehicleOk: true,
        label: this.tuned ? 'BAYTALK 1290 off' : 'Tune BAYTALK 1290', act: () => (this.tuned ? this.release() : this.tune()),
      });
    }
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.registerStation();
    if (this.tuned) { const m = this.music(); if (m && m.available && m.find(STATION_ID) && m.station !== STATION_ID) this.tune(); }
    this.nextIn -= 1;
    if (this.nextIn <= 0) { this.nextIn = MIN_WAIT + Math.random() * (MAX_WAIT - MIN_WAIT); this.air(this.compose(), false); }
  }

  busy(): boolean { return this.tuned; }

  debug() {
    return {
      active: this.tuned || this.bulletins.length > 0,
      visible: this.cardOn || this.group.visible,
      tuned: this.tuned,
      stationRegistered: this.stationRegistered,
      bulletins: this.bulletins.length,
      nextIn: Math.max(0, Math.ceil(this.nextIn)),
      latest: this.bulletins[0]?.text ?? null,
    };
  }

  dispose() {
    this.disposed = true;
    this.release();
    this.game.gfx.scene.remove(this.group);
    this.card?.remove();
    document.getElementById('baytalk1290-css')?.remove();
    delete (this.game as any).bayTalk;
  }
}
