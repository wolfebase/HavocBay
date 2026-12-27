import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { MusicBus } from './MusicBus';

/**
 * Curbside Sound - music leaks out of cars and clubs (backlog S614).
 *
 * Registered on `game.curbsideMusic`. Two leaks, one owner at a time:
 *
 *  1. Car leak. RadioDial stops the radio the moment the player steps out,
 *     so this system remembers the station tuned during the drive and
 *     re-tunes it on exit with voicing 'outside' (muffled). `level` fades
 *     1 -> 0 over the first 14 m from the car, then the bus is stopped and
 *     `level` is restored to 1. Getting back in restores voicing 'car'.
 *  2. Venue leaks. On foot, within 22 m of a venue door and with nothing
 *     else playing, the door's own station starts: level follows distance
 *     (1 at the door, 0 at 22 m), voicing 'outside' outside and 'full'
 *     inside (AudioPlaces.indoorK). Leaving releases the bus.
 *
 * World-wide (no anchor): no scene objects, 2 Hz venue polls, per-frame
 * work is a distance check only. `level` is always handed back as 1.
 */
const CAR_FADE_M = 14;
const VENUE_R = 22;
const VENUE_R_INSIDE = 32; // indoors the door point can be a room away
const POLL_S = 0.5;

interface Venue { id: string; name: string; x: number; z: number; station: string; freq: string }

const VENUES: Venue[] = [
  // Club Marea: west entrance door at x - XW - 0.02 (RoomClub.door), pavilion
  // centre -128, 1918 (CLUB -132,1918 + 4 in IslandPOI.beachClub).
  { id: 'club', name: 'Club Marea', x: -141, z: 1918, station: 'afterglow', freq: '103.3' },
  // Fortuna Tavern bar (PubLeague bar list).
  { id: 'bar', name: 'Fortuna Tavern', x: -597.6, z: 1803, station: 'island', freq: '105.9' },
  // The Counter diner: front door gap at (CX, CZ + D/2) = (-104, -99.5),
  // jukebox on the west wall (RoomDiner).
  { id: 'diner', name: 'The Counter', x: -104, z: -99.5, station: 'funktion', freq: '94.3' },
  // Beach bars: thatch bars at bx, BEACH_Z + 9.5 (BeachLife.buildBeachLife),
  // BEACH_Z = 516 (Layout). Both bars leak the same beach-lounge station.
  { id: 'beachbar', name: 'Beach Bar', x: -205, z: 525.5, station: 'costa', freq: '99.5' },
  { id: 'beachbar', name: 'Beach Bar', x: 455, z: 525.5, station: 'costa', freq: '99.5' },
  // The Deep End jazz basement: stair hatch in the north door (-82, 197)
  // of the block at (-82, 205) (RoomDeepEnd).
  { id: 'jazz', name: 'The Deep End', x: -82, z: 197, station: 'smoke', freq: '107.5' },
  // Record shop: north door at (287, 33) facing -z, block centre (287, 41)
  // (RoomRecordShop).
  { id: 'recordshop', name: 'Record Shop', x: 287, z: 33, station: 'lowtide', freq: '88.1' },
];

const HUD_CSS =
  'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;' +
  'pointer-events:none;text-align:center;letter-spacing:2px;text-transform:uppercase';

export class CurbsideMusic implements System {
  private disposed = false;
  private prevVehicle: Vehicle | null = null;
  private lastStation: string | null = null; // station tuned during the last drive
  private leak: { station: string; car: Vehicle | null; x: number; z: number } | null = null;
  private venue: Venue | null = null; // venue this system currently owns
  private acc = 0;
  private curLevel = 1;
  private curVoicing: string | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHudKey = '';

  constructor(private game: Game) {
    (game as any).curbsideMusic = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = HUD_CSS;
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private isStream(): boolean { return !!(this.game as any).audio?.eng?.stream; }
  private held(): boolean { return (this.game as any).audio?.musicHeld === true; }

  /** AudioPlaces reports indoorK 0..1 (the spec's `indoor` alias is checked too). */
  private indoorK(): number {
    const a = (this.game as any).audio?.places;
    const v = typeof a?.indoorK === 'number' ? a.indoorK : typeof a?.indoor === 'number' ? a.indoor : 0;
    return Math.max(0, Math.min(1, v));
  }

  private applyLevel(m: MusicBus, v: number) {
    v = Math.max(0, Math.min(1, v));
    if (Math.abs(v - this.curLevel) < 0.005) return;
    this.curLevel = v; m.level = v;
  }

  private applyVoicing(m: MusicBus, v: 'full' | 'car' | 'outside') {
    if (this.curVoicing === v) return;
    this.curVoicing = v; m.setVoicing(v);
  }

  /** Give the bus back: stop our station (if it is still ours), level 1. */
  private release(stopIt: boolean) {
    const m = this.music();
    this.leak = null; this.venue = null;
    if (m) {
      if (stopIt && m.playing) m.stop(1);
      this.applyLevel(m, 1);
      this.applyVoicing(m, 'full');
    }
    this.curLevel = 1;
  }

  /** Step out of a car: keep the station leaking, muffled, fading with distance. */
  private startLeak(car: Vehicle) {
    const m = this.music();
    if (!m || this.isStream() || this.held()) return;
    const station = m.station ?? this.lastStation;
    if (!station || !m.available) return; // radio was off, or music not ready yet
    this.applyVoicing(m, 'outside');
    if (!m.playing || m.station !== station) m.play(station, 0.8);
    this.leak = { station, car: car.destroyed ? null : car, x: car.position.x, z: car.position.z };
  }

  /** Step back in: hand the cabin back to RadioDial, no stop needed. */
  private endLeak() {
    const m = this.music();
    this.leak = null; this.venue = null;
    if (m) { this.applyLevel(m, 1); this.applyVoicing(m, 'car'); }
  }

  private nearestVenue(): { venue: Venue; d: number } | null {
    const p = this.game.player.position;
    const range = this.indoorK() > 0.5 ? VENUE_R_INSIDE : VENUE_R;
    let best: Venue | null = null; let bd = range;
    for (const v of VENUES) {
      const d = Math.hypot(p.x - v.x, p.z - v.z);
      if (d < bd) { bd = d; best = v; }
    }
    return best ? { venue: best, d: bd } : null;
  }

  /** 2 Hz venue poll: take a door only when nothing else owns the bus. */
  private pollVenues() {
    const m = this.music();
    if (!m || this.isStream() || this.held() || this.game.dead) { if (this.venue) this.release(true); return; }
    const near = this.nearestVenue();
    if (!near) { if (this.venue) this.release(true); return; }
    if (this.venue && this.venue.x === near.venue.x && this.venue.z === near.venue.z && m.playing && m.station === this.venue.station) {
      this.venueLevel(m, near.d); // same door: just follow distance / indoors
      return;
    }
    const owned = this.venue;
    this.venue = null; // our station died, or a different door is nearer: re-own below
    if (owned && m.playing && m.station === owned.station) m.stop(1); // walked from one door to another
    this.applyLevel(m, 1);
    if (m.playing) return; // someone else (RadioDial, chase, showreel) owns it
    try { if ((this.game as any).radioDial?.debug?.().station) return; } catch { /* no dial yet */ }
    if (!m.available) return;
    this.applyVoicing(m, this.indoorK() > 0.5 ? 'full' : 'outside');
    if (!m.play(near.venue.station, 1.2)) return;
    this.venue = near.venue;
    this.venueLevel(m, near.d);
  }

  private venueLevel(m: MusicBus, d: number) {
    const inside = this.indoorK() > 0.5;
    // Inside, the door point can be a room away: keep it audible and open up.
    const eff = inside ? Math.min(d, 6) : d;
    this.applyLevel(m, 1 - eff / VENUE_R);
    this.applyVoicing(m, inside ? 'full' : 'outside');
  }

  private setHud(key: string, text: string) {
    if (!this.hud || key === this.lastHudKey) return;
    this.lastHudKey = key;
    this.hud.textContent = text;
    this.hud.style.display = text ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || !Number.isFinite(dt) || dt <= 0) return;
    const m = this.music();
    if (!m) return;
    if (this.isStream() || this.game.dead) { if (this.leak || this.venue) this.release(true); this.prevVehicle = null; this.lastStation = null; this.setHud('idle', ''); return; }

    const pv = this.game.player.vehicle;
    if (pv !== this.prevVehicle) {
      const left = this.prevVehicle;
      if (pv) {
        this.endLeak(); // back in a car: cabin voicing, level 1
        this.lastStation = null;
      } else if (left) {
        this.startLeak(left); // stepped out: the radio leaks behind you
      }
      this.prevVehicle = pv;
    }

    if (pv) {
      if (m.station) this.lastStation = m.station;
      this.setHud('idle', '');
      return;
    }

    if (this.leak) {
      // The car may have been driven off by someone else: follow it live.
      const cx = this.leak.car && !this.leak.car.destroyed ? this.leak.car.position.x : this.leak.x;
      const cz = this.leak.car && !this.leak.car.destroyed ? this.leak.car.position.z : this.leak.z;
      const p = this.game.player.position;
      const d = Math.hypot(p.x - cx, p.z - cz);
      if (!m.playing || m.station !== this.leak.station) this.leak = null; // someone took over
      else if (d >= CAR_FADE_M) { this.release(true); this.setHud('idle', ''); }
      else {
        this.applyLevel(m, 1 - d / CAR_FADE_M);
        this.setHud(`leak:${this.leak.station}`, `CAR RADIO LEAKING  ${this.leak.station.toUpperCase()}`);
      }
      return;
    }

    this.acc += dt;
    if (this.acc < POLL_S) return;
    this.acc = 0;
    this.pollVenues();
    if (this.venue) {
      const s = m.nowPlaying();
      this.setHud(`venue:${this.venue.id}:${s?.station ?? ''}`, `CURBSIDE  ${this.venue.name.toUpperCase()}  ${this.venue.station.toUpperCase()} ${this.venue.freq}`);
    } else this.setHud('idle', '');
  }

  busy(): boolean { return this.leak !== null || this.venue !== null; }

  debug() {
    const m = this.music();
    return {
      active: this.leak !== null || this.venue !== null,
      visible: !!this.hud && this.hud.style.display !== 'none',
      mode: this.leak ? 'leak' : this.venue ? 'venue' : this.game.player.vehicle ? 'car' : 'idle',
      venue: this.venue ? this.venue.id : this.leak ? 'car' : null,
      station: this.leak?.station ?? this.venue?.station ?? null,
      level: +this.curLevel.toFixed(3),
      indoor: +this.indoorK().toFixed(2),
      playing: !!m?.playing,
    };
  }

  dispose() {
    this.disposed = true;
    this.release(true);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).curbsideMusic;
  }
}
