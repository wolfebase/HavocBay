import type { Game, System } from '../core/Game';
import type { MusicBus, Voicing } from './MusicBus';

/**
 * Lobby & Pause music - the game has a front door (backlog S616).
 *
 * Registered on `game.lobbyMusic`. A world-wide audio director with no scene
 * objects and no anchor: it owns game.music (MusicBus) only while the player
 * is looking at a front door - the title / character creator
 * (`game.started === false`, or `game.creator.isOpen`) or the pause menu
 * (`(game as any).pauseMenu?.isOpen`). While owning, it plays the lobby mood
 * (`setMood('lobby')` -> the hidden LOBBY station, then LOWTIDE) with voicing
 * 'full' and holds the bus (`(game as any).audio.musicHeld = true`) so
 * ShowreelMusic, ChaseMusic and the other directors leave it alone.
 *
 * On start / resume it gives the bus back: the station that was playing is
 * cross-faded back over 1.5 s (or the lobby track fades out over 1.5 s when
 * the radio was off), the voicing recorded at takeover returns, and
 * `musicHeld` clears. The lobby station keeps its virtual clock while away,
 * so coming back resumes mid-song like real radio.
 *
 * Polling uses a wall clock (performance.now), never dt: pausing sets
 * `game.timeScale` to 0.0001, so a dt-based poll would never fire while the
 * pause menu is open. It re-asks every second because the AudioContext only
 * unlocks after the first tap / key and the station manifest loads async -
 * `setMood` before unlock still queues the station, MusicBus starts it in
 * `build()` once the engine is ready.
 *
 * Never on the stream (`(game as any).audio?.eng?.stream` - the stream's own
 * directors steer the music) and never on phones unless
 * `game.music.available` (false until a tap calls `allowPhone()`).
 */
const POLL_MS = 1000;
const FADE_S = 1.5;

export class LobbyMusic implements System {
  private disposed = false;
  private owning = false;
  private prev: string | null = null; // station playing before the takeover
  private prevVoicing: Voicing = 'full';
  private lastPoll = 0;
  private takes = 0; // how often this system has taken over

  constructor(private game: Game) {
    (game as any).lobbyMusic = this;
    this.lastPoll = performance.now();
  }

  private music(): MusicBus | undefined {
    return (this.game as any).music as MusicBus | undefined;
  }

  private audio(): { musicHeld?: boolean; eng?: { stream?: boolean } } | undefined {
    return (this.game as any).audio as { musicHeld?: boolean; eng?: { stream?: boolean } } | undefined;
  }

  private isStream(): boolean { return !!this.audio()?.eng?.stream; }

  /** Another feature is holding the bus: wait for it instead of stealing it. */
  private heldByOther(): boolean { return this.audio()?.musicHeld === true && !this.owning; }

  private setHeld(v: boolean) {
    const a = this.audio();
    if (a) a.musicHeld = v;
  }

  /** A front door is up: title, character creator, or the pause menu. */
  private wanted(): boolean {
    if (!this.game.started) return true;
    if ((this.game as any).pauseMenu?.isOpen) return true;
    return (this.game as any).creator?.isOpen === true;
  }

  /** Take the bus for the lobby mood, remembering what was on air. */
  private enter(m: MusicBus) {
    if (!m.available || this.heldByOther()) return;
    // Record before setMood: it keeps a station that already fits the lobby
    // mood (LOWTIDE), so the pre-takeover station is only known right now.
    this.prev = m.playing && m.station && m.station !== 'lobby' ? m.station : null;
    this.prevVoicing = m.getVoicing();
    this.setHeld(true);
    m.setVoicing('full');
    m.setMood('lobby');
    if (m.mood !== 'lobby') { // setMood bailed (manifest lost): hand the hold back
      this.setHeld(false);
      this.prev = null;
      return;
    }
    this.owning = true;
    this.takes++;
  }

  /** Give the bus back: restore the previous station over 1.5 s, else fade out. */
  private leave() {
    if (!this.owning) return;
    this.owning = false;
    const m = this.music();
    const prev = this.prev;
    const voicing = this.prevVoicing;
    this.prev = null;
    this.prevVoicing = 'full';
    this.setHeld(false);
    if (!m) return;
    if (voicing) m.setVoicing(voicing); // cabin / outside voicing goes back with the station
    if (prev && m.available && m.find(prev)) {
      if (m.station !== prev) {
        if (m.play(prev, FADE_S)) m.mood = null;
        else if (!m.playing) m.stop(FADE_S);
      } else {
        m.mood = null; // setMood kept the station; only the mood tag needs clearing
      }
      return;
    }
    if (m.playing && (m.mood === 'lobby' || m.station === 'lobby')) m.stop(FADE_S);
  }

  private poll() {
    if (this.isStream()) {
      if (this.owning) this.leave();
      return;
    }
    const m = this.music();
    if (!m) return;
    if (this.wanted()) {
      if (this.owning) {
        // Still ours, but something else drifted the bus: re-assert the lobby.
        if (m.available && (m.mood !== 'lobby' || !m.playing)) {
          m.setVoicing('full');
          m.setMood('lobby');
        }
      } else {
        this.enter(m);
      }
    } else if (this.owning) {
      this.leave();
    }
  }

  update() {
    if (this.disposed) return;
    const now = performance.now();
    if (now - this.lastPoll < POLL_MS) return; // keep asking once a second, wall clock (pause freezes dt)
    this.lastPoll = now;
    try { this.poll(); } catch { /* audio steering must never break the frame */ }
  }

  busy(): boolean { return this.owning; }

  debug() {
    const m = this.music();
    return {
      active: this.owning,
      visible: this.owning && !!m?.playing,
      owning: this.owning,
      prev: this.prev,
      wanted: this.wanted(),
      station: m?.station ?? null,
      mood: m?.mood ?? null,
      held: this.audio()?.musicHeld === true,
      takes: this.takes,
    };
  }

  dispose() {
    this.disposed = true;
    this.leave(); // hand the bus back, restoring the previous station if there was one
    delete (this.game as any).lobbyMusic;
  }
}
