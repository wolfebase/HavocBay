import type { Game, System } from '../core/Game';
import type { MusicBus } from './MusicBus';

/**
 * District Mixer - the city picks the soundtrack (backlog S615).
 *
 * Registered on `game.districtMixer`. A world-wide, audio-only director:
 * no scene objects, no anchor, one 2 s poll. When nobody has chosen a
 * station, it tunes game.music to the station that fits the place and
 * the hour, and the normal StationCard announces the change (it listens
 * to MusicBus.onChange already).
 *
 * Ownership rules:
 *  - Play mode: only while driving, and only while RadioDial has not
 *    marked the current drive manual (`radioDial.debug().manual`).
 *  - Stream: only while the showreel shot is 'drive' (ShowreelMusic
 *    owns every other shot).
 *  - Never when the music is held (`audio.musicHeld`), when the player
 *    is dead, or when nothing is playing - this system steers the
 *    radio, it never resurrects a radio the player turned off.
 *
 * Hysteresis: the pick is computed from the district + hour, but a
 * switch happens only after the player has stayed 20 s in the new
 * district/pick, and never twice inside 60 s. Leaving eligibility
 * (getting out, taking the dial over, a non-drive shot) resets the
 * hold, so re-entry always earns a fresh 20 s stay. On the stream the
 * switch then waits for the next song boundary ('track') instead of
 * cutting a song short, and is skipped while ShowreelMusic switched
 * less than 90 s ago; in play mode it switches right after the hold.
 *
 * Station table (hour = game.gfx.timeOfDay, R14):
 *  01:00-05:00 anywhere -> lowtide (2 am: everything goes lo-fi)
 *  Isla Fortuna (x 150-400, z > 560) -> island
 *  Neon Strip -> neon, afterglow after 22:00
 *  Crown Heights -> funktion, smoke 23:00-04:00
 *  Sunset Shore -> costa, island at sunset 17:00-20:00
 *  Rust Docks -> backbeat
 *  Central Park / Sandpiper Village -> lowtide
 *  Anything else -> a station whose `districts` list names the place,
 *  else leave the current station alone.
 */
const POLL_S = 2;
const HOLD_S = 20;
const MIN_SWITCH_S = 60;

interface Place { key: string; name: string }

export class DistrictMixer implements System {
  private disposed = false;
  private acc = 0;
  private clock = 0;
  private candidate = ''; // "districtKey|pick" currently being held
  private hold = 0; // seconds stayed in the candidate
  private lastSwitchAt = -1e9; // this.clock of the last switch
  private district: Place | null = null;
  private pick: string | null = null;
  private switches = 0;
  private awaitingTrack = false; // stream only: hold done, waiting for the next song
  private trackReady = false; // set by the onChange 'track' handler while awaiting
  private awaitKey = '';

  constructor(private game: Game) {
    (game as any).districtMixer = this;
    // Song-boundary switches on the stream, registered once.
    const m = this.music();
    if (m && typeof m.onChange === 'function') m.onChange((c) => this.onMusicChange(c));
  }

  private onMusicChange(c: { kind: string }) {
    if (this.disposed || c.kind !== 'track' || !this.awaitingTrack) return;
    this.trackReady = true;
  }

  /** Seconds since ShowreelMusic last switched, or Infinity when it never did / is absent. */
  private showreelSinceSwitch(): number {
    try {
      const s = (this.game as any).showreelMusic?.debug?.().sinceSwitch;
      if (typeof s === 'number' && Number.isFinite(s)) return s;
    } catch { /* showreel music not present: do not block on its say-so */ }
    return Infinity;
  }

  private music(): MusicBus | undefined {
    return (this.game as any).music as MusicBus | undefined;
  }

  private isStream(): boolean {
    return !!(this.game as any).audio?.eng?.stream;
  }

  private held(): boolean {
    return (this.game as any).audio?.musicHeld === true;
  }

  private manualRadio(): boolean {
    try { return (this.game as any).radioDial?.debug?.().manual === true; } catch { return false; }
  }

  private shot(): string {
    try {
      const d = (this.game as any).showreel?.debug?.();
      if (d && typeof d.shot === 'string' && d.shot) return d.shot;
    } catch { /* showreel not present: treat as no shot */ }
    return '';
  }

  /** Eligible to steer right now? Play mode: driving, not manual. Stream: drive shot only. */
  private eligible(): boolean {
    if (this.disposed || this.game.dead || this.held()) return false;
    const m = this.music();
    if (!m?.available || !m.playing) return false;
    if (this.isStream()) return this.shot() === 'drive';
    return !!this.game.player.vehicle && !this.manualRadio();
  }

  /**
   * Resolve the place the player is in. Isla Fortuna, Central Park and
   * Sandpiper Village are not `districtAt` keys, so they are detected
   * by rect first (Central Park lots bi/bj -3..-2: centres -205/-123;
   * Sandpiper green around (1110, 260), RuralLayout VILLAGE_Z = 260).
   */
  private placeAt(x: number, z: number): Place | null {
    if (x >= 150 && x <= 400 && z > 560) return { key: 'isla', name: 'Isla Fortuna' };
    if (x >= -246 && x <= -82 && z >= -246 && z <= -82) return { key: 'park', name: 'Central Park' };
    if (x >= 960 && x <= 1240 && Math.abs(z - 260) < 70) return { key: 'sandpiper', name: 'Sandpiper Village' };
    try {
      const d = this.game.city.districtAt(x, z);
      if (d && typeof d.key === 'string') return { key: d.key, name: d.name ?? d.key };
    } catch { /* city not ready: no pick this poll */ }
    return null;
  }

  /** Station id for a place at an hour, or null to leave the radio alone. */
  private pickFor(place: Place, hour: number, m: MusicBus): string | null {
    if (hour >= 1 && hour < 5) return 'lowtide'; // night rule wins everywhere
    switch (place.key) {
      case 'isla': return 'island';
      case 'neon': return hour >= 22 ? 'afterglow' : 'neon';
      case 'downtown': return hour >= 23 || hour < 4 ? 'smoke' : 'funktion'; // Crown Heights
      case 'beach': return hour >= 17 && hour < 20 ? 'island' : 'costa'; // Sunset Shore
      case 'docks': return 'backbeat';
      case 'park':
      case 'sandpiper': return 'lowtide';
      default: {
        // Unlisted district: trust the manifest's own district tags.
        const hit = m.stations().find((s) => (s.districts ?? []).includes(place.name));
        return hit ? hit.id : null;
      }
    }
  }

  private switchTo(id: string) {
    const m = this.music();
    if (!m?.available || !m.playing || m.station === id) return;
    if (!m.stations().some((s) => s.id === id)) return; // only visible stations
    m.setVoicing(this.isStream() ? 'full' : 'car');
    if (m.play(id)) {
      this.switches++;
      this.lastSwitchAt = this.clock;
    }
  }

  private poll() {
    if (!this.eligible()) {
      // Eligibility lost: forget the hold so re-entry earns a fresh stay.
      this.candidate = '';
      this.hold = 0;
      this.awaitingTrack = false;
      this.trackReady = false;
      this.awaitKey = '';
      return;
    }
    const m = this.music();
    if (!m) return;
    const p = this.game.player.position;
    const place = this.placeAt(p.x, p.z);
    if (!place) return;
    const hour = this.game.gfx.timeOfDay;
    const pick = this.pickFor(place, hour, m);
    this.district = place;
    this.pick = pick;
    if (!pick) { this.candidate = ''; this.hold = 0; this.awaitingTrack = false; this.trackReady = false; this.awaitKey = ''; return; }

    const key = `${place.key}|${pick}`;
    this.hold = key === this.candidate ? this.hold + POLL_S : 0;
    this.candidate = key;
    if (this.hold < HOLD_S) return;
    if (this.clock - this.lastSwitchAt < MIN_SWITCH_S) return;
    if (!this.isStream()) {
      this.switchTo(pick); // play mode: switch right after the hold
      return;
    }
    // Stream: let the current song finish. Arm once the hold is done and
    // only switch on the next 'track' event; a changed pick re-arms for
    // the new key but still waits for the song boundary.
    if (this.awaitKey !== key) { this.awaitKey = key; this.awaitingTrack = true; this.trackReady = false; return; }
    if (!this.awaitingTrack) { this.awaitingTrack = true; this.trackReady = false; return; }
    if (!this.trackReady) return;
    // Skip (do not consume the switch) while ShowreelMusic switched < 90 s ago.
    if (this.showreelSinceSwitch() < 90) { this.awaitingTrack = false; this.trackReady = false; this.awaitKey = ''; return; }
    this.awaitingTrack = false;
    this.trackReady = false;
    this.awaitKey = '';
    this.switchTo(pick);
  }

  update(dt: number) {
    if (this.disposed || !Number.isFinite(dt) || dt <= 0) return;
    this.clock += dt;
    this.acc += dt;
    if (this.acc < POLL_S) return;
    this.acc = 0;
    try { this.poll(); } catch { /* audio steering must never break the frame */ }
  }

  busy(): boolean { return (this.hold > 0 && this.hold < HOLD_S) || this.awaitingTrack; }

  debug() {
    const m = this.music();
    return {
      active: this.eligible(),
      visible: !!m?.playing,
      district: this.district ? this.district.name : null,
      pick: this.pick,
      holds: Math.round(this.hold),
      station: m?.station ?? null,
      switches: this.switches,
    };
  }

  dispose() {
    this.disposed = true;
    this.candidate = '';
    this.hold = 0;
    this.awaitingTrack = false;
    this.trackReady = false;
    this.awaitKey = '';
    delete (this.game as any).districtMixer;
  }
}
