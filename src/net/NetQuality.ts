/**
 * S433 [P3] — Online Quality Governor: keep the frame rate when the crowd arrives.
 *
 * Only in online (ws) or loop mode: in `off` mode update() returns before
 * touching anything, so single-player and the stream cost nothing. The frame
 * rate is an EWMA of 1/dt. Sustained slow (< 30 fps for 3 s) steps DOWN one
 * level; sustained headroom (> 45 fps for 10 s) steps back UP. Each level
 * caps the five most crowd-expensive systems, all of which read their public
 * field every frame:
 *   remotePlayers.maxFull    full CharacterModel avatars   [16, 10, 6, 4]
 *   nameplates.maxDist       nameplate fade distance (m)   [60, 45, 30, 20]
 *   chatBubbles.maxBubbles   usable speech-bubble slots    [12, 9, 6, 4]
 *   remoteVehicles.maxFull   full car proxies              [12, 8, 5, 3]
 *   snoozeTable.radiusScale  showcase sleep radii          [1, 0.8, 0.6, 0.45]
 * A tiny pill sits just right of the NET chip showing `· Q2` while degraded.
 * No allocations in update(): only numbers, field writes and (4 Hz) DOM.
 */
import type { Game, System } from '../core/Game';

interface Level {
  full: number;
  nameDist: number;
  bubbles: number;
  cars: number;
  snooze: number;
}

const LEVELS: readonly Level[] = [
  { full: 16, nameDist: 60, bubbles: 12, cars: 12, snooze: 1 },
  { full: 10, nameDist: 45, bubbles: 9, cars: 8, snooze: 0.8 },
  { full: 6, nameDist: 30, bubbles: 6, cars: 5, snooze: 0.6 },
  { full: 4, nameDist: 20, bubbles: 4, cars: 3, snooze: 0.45 },
];

const LOW_FPS = 30;
const HIGH_FPS = 45;
const LOW_HOLD_S = 3;
const HIGH_HOLD_S = 10;
const EWMA_ALPHA = 0.06;
const MAX_SAMPLE_DT = 0.25; // ignore tab-switch / hitch spikes as fps samples

export class NetQuality implements System {
  private readonly game: Game;
  private level = 0;
  private fps = 60;
  private lowTimer = 0;
  private highTimer = 0;
  private wasActive = false;
  private downSteps = 0;
  private upSteps = 0;
  private pill: HTMLDivElement | null = null;
  private pillVisible = false;
  private chipTimer = 0;

  constructor(game: Game) {
    (game as any).netQuality = this;
    this.game = game;
  }

  /** True only where the governor may act: a real socket or the loopback room. */
  private netActive(): boolean {
    const net = (this.game as any).net as { mode?: string } | undefined;
    return !!net && net.mode !== 'off' && net.mode !== undefined;
  }

  /** Push the current level into every target system that exists. */
  apply(level: number): void {
    this.level = Math.max(0, Math.min(LEVELS.length - 1, Math.floor(level)));
    const L = LEVELS[this.level];
    const g = this.game as any;
    if (g.remotePlayers) g.remotePlayers.maxFull = L.full;
    if (g.nameplates) g.nameplates.maxDist = L.nameDist;
    if (g.chatBubbles) g.chatBubbles.maxBubbles = L.bubbles;
    if (g.remoteVehicles) g.remoteVehicles.maxFull = L.cars;
    if (g.snoozeTable) g.snoozeTable.radiusScale = L.snooze;
    this.syncPill();
  }

  /** Force a level (debug / harness): applies immediately, resets the timers. */
  setLevel(level: number): void {
    if (!this.netActive()) return;
    if (level !== this.level) {
      this.apply(level);
      this.lowTimer = 0;
      this.highTimer = 0;
    }
  }

  private step(dir: 1 | -1, fpsNow: number): void {
    const next = this.level + dir;
    if (next < 0 || next >= LEVELS.length) return;
    if (dir < 0) this.downSteps++; else this.upSteps++;
    this.apply(next);
    this.lowTimer = 0;
    this.highTimer = 0;
    // No toast: a phone hovering around 30-45 fps stepped every ~13 s and toasted each time. debug() has the level.
    void fpsNow;
  }

  update(dt: number): void {
    if (!this.netActive()) {
      if (this.wasActive) {
        this.wasActive = false;
        this.apply(0);
        this.fps = 60;
        this.lowTimer = 0;
        this.highTimer = 0;
      }
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      this.apply(this.level); // targets are constructed before this system
    }
    if (!(dt > 0) || dt > MAX_SAMPLE_DT) return;
    this.fps += (1 / dt - this.fps) * EWMA_ALPHA;
    if (this.fps < LOW_FPS) {
      this.lowTimer += dt;
      this.highTimer = 0;
      if (this.lowTimer >= LOW_HOLD_S) this.step(-1, this.fps);
    } else if (this.fps > HIGH_FPS) {
      this.highTimer += dt;
      this.lowTimer = 0;
      if (this.highTimer >= HIGH_HOLD_S) this.step(1, this.fps);
    } else {
      this.lowTimer = 0;
      this.highTimer = 0;
    }
    this.chipTimer -= dt;
    if (this.chipTimer <= 0) {
      this.chipTimer = 0.25;
      this.syncPill();
    }
  }

  private ensurePill(): HTMLDivElement {
    if (this.pill) return this.pill;
    const style = document.createElement('style');
    style.id = 'hb-quality-chip-style';
    style.textContent = '.hb-quality-chip{position:fixed;z-index:40;top:calc(env(safe-area-inset-top,0px) + 6px);'
      + 'left:50%;transform:translateX(-50%);padding:3px 8px;border-radius:999px;'
      + 'font:600 13px/1.3 Rajdhani,system-ui,sans-serif;letter-spacing:.06em;color:#ffc14d;'
      + 'background:rgba(4,10,18,.62);border:1px solid rgba(255,192,77,.45);pointer-events:none;'
      + 'white-space:nowrap;user-select:none;-webkit-user-select:none}';
    document.head.appendChild(style);
    const pill = document.createElement('div');
    pill.id = 'hb-quality-chip';
    pill.className = 'hb-quality-chip';
    pill.style.display = 'none';
    pill.title = 'Online quality level: lower means less remote detail to hold frame rate';
    document.body.appendChild(pill);
    this.pill = pill;
    return pill;
  }

  /** Show `· Qn` next to the NET chip (or centred, when there is no chip). */
  private syncPill(): void {
    const show = this.wasActive && this.level > 0;
    if (!show) {
      if (this.pillVisible && this.pill) this.pill.style.display = 'none';
      this.pillVisible = false;
      return;
    }
    const pill = this.ensurePill();
    const text = `· Q${this.level}`;
    if (pill.textContent !== text) pill.textContent = text;
    const chip = document.getElementById('hb-net-chip');
    if (chip) {
      const r = chip.getBoundingClientRect();
      pill.style.transform = 'none';
      pill.style.left = `${Math.min(r.right + 6, innerWidth - 90)}px`;
      pill.style.top = `${r.top}px`;
    } else {
      pill.style.transform = 'translateX(-50%)';
      pill.style.left = '50%';
      pill.style.top = 'calc(env(safe-area-inset-top, 0px) + 36px)';
    }
    if (!this.pillVisible) this.pillVisible = true;
    pill.style.display = 'block';
  }

  debug(): { active: boolean; visible: boolean; level: number; fps: number; downSteps: number; upSteps: number } {
    return {
      active: this.wasActive,
      visible: this.pillVisible,
      level: this.level,
      fps: Math.round(this.fps),
      downSteps: this.downSteps,
      upSteps: this.upSteps,
    };
  }
}
