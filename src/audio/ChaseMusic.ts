import type { Game, System } from '../core/Game';
import type { MusicBus } from './MusicBus';

/**
 * Heat Mix - the music turns up when the cops do (backlog S612).
 *
 * World-wide audio director, registered on `game.chaseMusic`:
 *
 *  - Wanted level >= 2 while the player drives (or while the stream is live)
 *    switches the MusicBus to the 'chase' mood (REDLINE 97 / NEON FM /
 *    FUNKTION), remembering the station that was playing first. Level 1
 *    keeps the chase going; only a full 12 s back at level 0 brings the
 *    saved station back, with a 3 s crossfade (`play(saved, 3)`).
 *  - Every 0.5 s the nearest siren vehicle (`v.siren`, skipping destroyed
 *    cars and the player's own) is measured from the player; inside 35 m
 *    the music is dipped with `duck(4, 0.7)` so sirens cut through.
 *    Explosions are NOT handled here: AudioSystem already ducks the music
 *    on the `explosion` bus event, so ducking again would double it.
 *  - RadioDial stays in charge of what the player picks: when
 *    `radioDial.debug().manual` is true this system only ducks and never
 *    changes the station. On the stream, ShowreelMusic owns the air, so
 *    the 12 s restore is skipped and it takes over again.
 *  - A fresh 5-star moment calls `music.next()` once for a new song.
 *
 * No scene objects, no anchor: this is a world-wide system, not a place.
 * Ducking runs even when the chase mood cannot (music off / phone).
 */
const POLL_S = 0.5; // chase + siren scan cadence
const CHASE_LEVEL = 2;
const CALM_S = 12; // level must stay 0 this long before restoring
const SIREN_R = 35;
const HUD_CSS =
  'font:700 16px Rajdhani,sans-serif;color:#ff5a4d;text-shadow:0 2px 4px #000;' +
  'pointer-events:none;text-align:center;letter-spacing:2px;text-transform:uppercase';

export class ChaseMusic implements System {
  private disposed = false;
  private chasing = false;
  private saved: string | null = null; // station playing before the chase
  private calm = 0; // seconds spent at level 0 while chasing
  private prevLevel = 0;
  private ducks = 0;
  private nearestSiren = -1; // metres to nearest siren vehicle, -1 = none
  private hud: HTMLDivElement | null = null;
  private lastHudKey = '';

  constructor(private game: Game) {
    (game as any).chaseMusic = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = HUD_CSS;
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private isStream(): boolean { return !!(this.game as any).audio?.eng?.stream; }
  private wantedLevel(): number { return this.game.wanted?.level ?? 0; }

  /** The player picked a station this drive: duck only, never steer. */
  private manualRadio(): boolean {
    try { return (this.game as any).radioDial?.debug?.().manual === true; } catch { return false; }
  }

  private setHud(key: string, text: string) {
    if (!this.hud || key === this.lastHudKey) return;
    this.lastHudKey = key;
    this.hud.textContent = text;
    this.hud.style.display = text ? '' : 'none';
  }

  /** Engage the chase mood, remembering the station that was on air. */
  private enterChase(m: MusicBus) {
    if (this.chasing) return;
    if (!m.playing || !m.station) return; // radio off: never start music unasked
    this.saved = m.station;
    m.setMood('chase');
    this.chasing = true;
    this.calm = 0;
  }

  /** Bring the pre-chase station back, unless the player took over. */
  private restore(m: MusicBus) {
    const saved = this.saved;
    this.chasing = false;
    this.saved = null;
    this.calm = 0;
    if (!saved || this.isStream() || this.manualRadio()) return;
    if (!m.available || !m.playing || m.station === saved) return;
    m.play(saved, 3); // 3 s fade back to where the player was
  }

  /** Chase logic, run on the 0.5 s poll. */
  private pollMood() {
    const m = this.music();
    const level = this.wantedLevel();
    const driving = !!this.game.player.vehicle;
    const eligible = (driving || this.isStream()) && !this.game.dead;

    if (!eligible && this.chasing) {
      // Got out of the car (RadioDial stops the radio) or died: hand over
      // cleanly without restoring into a stopped bus.
      this.chasing = false;
      this.saved = null;
      this.calm = 0;
    }

    if (eligible && !this.manualRadio()) {
      if (level >= CHASE_LEVEL) {
        this.calm = 0;
        if (m?.available) this.enterChase(m);
        // Fresh 5-star moment: one skip for a brand-new song.
        if (level >= 5 && this.prevLevel < 5 && m?.available && m.playing) m.next();
      } else if (this.chasing) {
        if (level === 0) {
          this.calm += POLL_S;
          if (this.calm >= CALM_S && m) this.restore(m);
        } else {
          this.calm = 0; // level 1: still hot, keep the chase mix
        }
      }
    } else if (this.chasing) {
      // Player took the dial over mid-chase: duck only from here on.
      this.chasing = false;
      this.saved = null;
      this.calm = 0;
    }

    this.prevLevel = level;

    // HUD: chase banner while hot, restore countdown while calming down.
    if (this.chasing && level === 0 && this.calm > 0) {
      const n = Math.max(0, Math.ceil(CALM_S - this.calm));
      this.setHud(`calm:${n}`, `HEAT MIX  -  ${this.saved ? 'BACK TO ' + this.saved.toUpperCase() + ' IN ' + n : 'COOLING DOWN'}`);
    } else if (this.chasing) {
      this.setHud(`chase:${level}`, `HEAT MIX  -  CHASE  -  ${level} STAR${level > 1 ? 'S' : ''}`);
    } else {
      this.setHud('idle', '');
    }
  }

  /** Nearest siren vehicle, 0.5 s scan; duck while inside 35 m. */
  private scanSirens() {
    const m = this.music();
    if (!m?.available) { this.nearestSiren = -1; return; }
    const p = this.game.player.position;
    const pv = this.game.player.vehicle;
    let best = Infinity;
    for (const v of this.game.vehicles) {
      if (!v.siren || v.destroyed || v === pv || !v.position) continue;
      const dx = v.position.x - p.x, dz = v.position.z - p.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < best) best = d;
    }
    this.nearestSiren = best === Infinity ? -1 : best;
    if (this.nearestSiren >= 0 && this.nearestSiren < SIREN_R) {
      m.duck(4, 0.7);
      this.ducks++;
    }
  }

  update(dt: number) {
    if (this.disposed || !Number.isFinite(dt) || dt <= 0) return;
    this.acc += dt;
    if (this.acc < POLL_S) return;
    this.acc = 0;
    try {
      this.pollMood();
      this.scanSirens();
    } catch { /* audio steering must never break the frame */ }
  }

  private acc = 0;

  busy(): boolean { return this.chasing; }

  debug() {
    const m = this.music();
    return {
      active: this.chasing,
      visible: !!m?.playing || (this.hud !== null && this.hud.style.display !== 'none'),
      chasing: this.chasing,
      ducks: this.ducks,
      saved: this.saved,
      level: this.wantedLevel(),
      station: m?.station ?? null,
      nearestSiren: this.nearestSiren,
    };
  }

  dispose() {
    this.disposed = true;
    const m = this.music();
    if (this.chasing && this.saved && m?.available && m.playing && !this.manualRadio()) {
      m.play(this.saved, 3);
    }
    this.chasing = false;
    this.saved = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).chaseMusic;
  }
}
