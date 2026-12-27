import type { Game, System } from '../core/Game';
import type { MusicBus, Mood } from './MusicBus';

/**
 * Showreel DJ (S608): the stream soundtrack follows every showreel cut.
 *
 * The stream already plays real recorded radio through game.music (MusicBus);
 * this system only DIRECTS it. It works solely while the stream is live
 * ((game as any).audio.eng.stream) and nobody else has held the music
 * ((game as any).audio.musicHeld). Every 0.5 s it reads the current showreel
 * shot and maps it to a MusicBus mood, switching only when the mood (or the
 * shot-specific station) actually changes:
 *
 *   flight / skydive / heli / plane / mountain / skyline / island / bay / blimp
 *     -> 'cinematic' (the hidden score station, so flyovers get the score)
 *   boat -> 'calm'
 *   night -> 'drive', tuned to AFTERGLOW or NEON FM (alternating)
 *   everything else (spot / showcase / test / drive / ...) -> 'drive'
 *   wanted level >= 2 -> 'chase' (REDLINE 97 or NEON FM, alternating)
 *
 * Songs get to breathe: ordinary mood switches are at least 45 s apart
 * (cinematic and chase cut in after 20 s - those are the big moments), and
 * a needed switch waits in the queue instead of being dropped. Station
 * rotation inside a mood happens only at a song boundary: on a MusicBus
 * 'track' event, one time in two, only when the mood has not changed and
 * 90 s have passed since the last switch, so most songs play to their end.
 * StreamMix is untouched: it stays the fallback when stations.json is
 * missing.
 */
const POLL_S = 0.5;
const MIN_SWITCH_S = 45;
const BIG_SWITCH_S = 20;
const ROTATE_AFTER_S = 90;
const CINEMATIC_SHOTS = new Set(['flight', 'skydive', 'heli', 'plane', 'mountain', 'skyline', 'island', 'bay', 'blimp']);
const NIGHT_STATIONS = ['afterglow', 'neon'] as const;
const CHASE_STATIONS = ['redline', 'neon'] as const;

export class ShowreelMusic implements System {
  private clock = 0;
  private acc = 0;
  private lastShot = '';
  private appliedMood: Mood | null = null;
  private rotateFlip = false;
  private rotationMood: Mood | null = null;
  private lastSwitchAt = -1e9;
  private switches = 0;
  private nightFlip = false;
  private chaseFlip = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).showreelMusic = this;
    // Song-boundary rotation, registered once: 'track' fires when a song starts.
    const m = this.music();
    if (m && typeof m.onChange === 'function') m.onChange((c) => this.onMusicChange(c));
  }

  private onMusicChange(c: { kind: string }) {
    if (this.disposed || c.kind !== 'track') return;
    if (!this.eligible()) return;
    const m = this.music();
    if (!m?.available || !m.playing) return;
    const cur = this.appliedMood ?? m.mood;
    // The first track after a mood change just records the mood; rotation
    // only happens while the mood is unchanged from the previous track.
    if (cur !== this.rotationMood) { this.rotationMood = cur; return; }
    if (this.clock - this.lastSwitchAt < ROTATE_AFTER_S) return;
    this.rotateFlip = !this.rotateFlip;
    if (!this.rotateFlip) return; // one time in two
    const before = m.station;
    m.nextInMood();
    if (m.station !== before) {
      this.switches++;
      this.lastSwitchAt = this.clock;
    }
  }

  private music(): MusicBus | undefined {
    return (this.game as any).music as MusicBus | undefined;
  }

  /** Only the stream DJ steers the bus; a held / non-stream session owns it. */
  private eligible(): boolean {
    const a = (this.game as any).audio;
    return a?.eng?.stream === true && a?.musicHeld !== true;
  }

  private wantedLevel(): number {
    return (this.game as any).wanted?.level ?? 0;
  }

  private readShot(): string {
    try {
      const d = (this.game as any).showreel?.debug?.();
      if (d && typeof d.shot === 'string' && d.shot) return d.shot;
    } catch { /* showreel not present yet: keep the previous shot */ }
    return '';
  }

  private moodFor(shot: string): Mood {
    const act = (this.game as any).showreel?.act?.mood as Mood | undefined; // the stream show: one mood per act (about 2 min)
    if (act) return act;
    if (this.wantedLevel() >= 2) return 'chase';
    if (CINEMATIC_SHOTS.has(shot)) return 'cinematic';
    if (shot === 'boat') return 'calm';
    return 'drive'; // night and everything else
  }

  /** A switch is needed when the mood changed, or when a shot-specific station is not on air. */
  private needsSwitch(m: MusicBus, desired: Mood, shot: string): boolean {
    if (!this.appliedMood) return true;
    if (desired !== this.appliedMood) return true;
    if (desired === 'cinematic' && m.station !== 'score') return true;
    if (desired === 'chase' && !CHASE_STATIONS.includes(m.station as (typeof CHASE_STATIONS)[number])) return true;
    if (desired === 'drive' && shot === 'night' && !NIGHT_STATIONS.includes(m.station as (typeof NIGHT_STATIONS)[number])) return true;
    return false;
  }

  private applyMood(desired: Mood, shot: string, m: MusicBus) {
    const beforeStation = m.station;
    const beforeMood = this.appliedMood;
    if (desired === 'cinematic') {
      // setMood would keep NEON FM (it fits cinematic), so tune the score directly.
      if (m.station !== 'score' && m.play('score')) m.mood = 'cinematic';
      else m.setMood('cinematic');
    } else if (desired === 'chase') {
      if (!CHASE_STATIONS.includes(m.station as (typeof CHASE_STATIONS)[number])) {
        this.chaseFlip = !this.chaseFlip;
        const pick = this.chaseFlip ? CHASE_STATIONS[0] : CHASE_STATIONS[1];
        if (m.play(pick)) m.mood = 'chase';
        else m.setMood('chase');
      } else {
        m.mood = 'chase'; // already on REDLINE / NEON: just record the mood
      }
    } else if (desired === 'drive' && shot === 'night') {
      if (!NIGHT_STATIONS.includes(m.station as (typeof NIGHT_STATIONS)[number])) {
        this.nightFlip = !this.nightFlip;
        const pick = this.nightFlip ? NIGHT_STATIONS[0] : NIGHT_STATIONS[1];
        if (m.play(pick)) m.mood = 'drive';
        else m.setMood('drive');
      } else {
        m.mood = 'drive'; // already on AFTERGLOW / NEON: just record the mood
      }
    } else {
      m.setMood(desired); // keeps the current station when it already fits
    }
    this.appliedMood = desired;
    if (beforeStation !== m.station || beforeMood !== desired) this.switches++;
    this.lastSwitchAt = this.clock;
  }

  private poll() {
    if (!this.eligible()) {
      // Stream off / music held: hand the bus back and forget the plan, so a
      // re-entry applies its first mood immediately (first switch is un-gated).
      this.appliedMood = null;
      this.lastShot = '';
      this.rotateFlip = false;
      this.rotationMood = null;
      this.lastSwitchAt = -1e9;
      return;
    }
    const m = this.music();
    if (!m || !m.available) return; // stations.json not loaded yet (StreamMix fallback owns the air)

    const shot = this.readShot();
    if (shot) this.lastShot = shot;

    const desired = this.moodFor(shot || 'drive');
    if (this.needsSwitch(m, desired, shot)) {
      // Big moments cut in fast; ordinary moods wait for the longer gate.
      const gate = desired === 'cinematic' || desired === 'chase' ? BIG_SWITCH_S : MIN_SWITCH_S;
      if (this.clock - this.lastSwitchAt >= gate) {
        this.applyMood(desired, shot, m);
        this.rotationMood = null; // next track event re-records the new mood
      }
      // else: wait for the gate; needsSwitch re-checks every poll, nothing is lost
    }
    // Station rotation inside a mood is handled by onMusicChange at song
    // boundaries, not by cuts - see the header comment.
  }

  update(dt: number) {
    if (this.disposed || !Number.isFinite(dt) || dt <= 0) return;
    this.clock += dt;
    this.acc += dt;
    if (this.acc < POLL_S) return;
    this.acc = 0;
    try { this.poll(); } catch { /* a bad shot read must never break the frame */ }
  }

  debug() {
    const m = this.music();
    return {
      active: this.eligible(),
      visible: !!m?.playing,
      mood: this.appliedMood ?? m?.mood ?? null,
      shot: this.lastShot,
      station: m?.station ?? null,
      switches: this.switches,
      sinceSwitch: this.lastSwitchAt < -1e8 ? 999 : Math.max(0, this.clock - this.lastSwitchAt),
    };
  }

  dispose() {
    this.disposed = true;
    delete (this.game as any).showreelMusic;
  }
}
