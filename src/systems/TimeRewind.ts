import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { pay, takeUpTo } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

/**
 * Time Rewind - ten seconds of do-over.
 *
 * Records the player (position, heading, cash, wanted heat, health, and the car
 * being driven) every 0.25 s into a fixed 40-entry ring buffer - no allocation
 * per frame. When ready (once per 3 minutes, 40 dollars, blocked at wanted
 * level 5), the screen fades through black, a reverse whoosh plays, and the
 * player pops back to the sample from 10 seconds ago. Driving off a cliff?
 * Rewind and you are on the road again, 10 seconds younger.
 *
 * Worldwide system (no static anchor): the history is about the player, not a
 * place, so it must stay loaded everywhere.
 */
const SAMPLES = 40; // 40 x 0.25 s = 10 s of history
const SAMPLE_DT = 0.25;
const COOLDOWN_S = 180;
const MIN_HISTORY = 8; // need at least 2 s recorded before a rewind makes sense
const SHOW_X = -41, SHOW_Z = -82; // show spot, used only for the blip-free HUD hint
const STORE_KEY = 'havocbay-rewind';

interface Sample {
  x: number; y: number; z: number;
  heading: number;
  cash: number; heat: number; health: number;
  vehicle: Vehicle | null;
}

export class TimeRewind implements System {
  private game: Game;
  private ring: Sample[] = [];
  private head = 0; // next write slot
  private count = 0; // valid entries, capped at SAMPLES
  private recordAcc = 0;
  private readyAtWall = 0; // Date.now() timestamp when the next rewind is allowed
  private uses = 0;
  private disposed = false;
  // fade state
  private fading = false;
  private fadeIn = true;
  private fadeT = 0;
  private pending: Sample | null = null;
  // DOM
  private fadeEl: HTMLDivElement | null = null;
  private hudEl: HTMLDivElement | null = null;
  private lastHud = '';
  private tmpV = new THREE.Vector3();

  constructor(game: Game) {
    this.game = game;
    (game as any).timeRewind = this;
    for (let i = 0; i < SAMPLES; i++) {
      this.ring.push({ x: 0, y: 0, z: 0, heading: 0, cash: 0, heat: 0, health: 100, vehicle: null });
    }
    this.load();
    // One fade overlay. Appended to document.body (like Shops / IslandMarine
    // fades) because region('tc') is a 44vw top strip whose paint containment
    // would clip a fullscreen fixed child; the status line goes in 'tc'.
    const fade = document.createElement('div');
    fade.id = 'time-rewind-fade';
    fade.style.cssText = 'position:fixed;inset:0;background:#050a14;opacity:0;pointer-events:none;z-index:55;display:none;';
    document.body.appendChild(fade);
    this.fadeEl = fade;
    const hud = document.createElement('div');
    hud.style.cssText = 'font:700 14px Rajdhani,sans-serif;color:#9be7ff;text-shadow:0 2px 6px #000;pointer-events:none;text-align:center;letter-spacing:1px';
    game.hud.region('tc').appendChild(hud);
    this.hudEl = hud;
  }

  // ---------------------------------------------------------------- storage
  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as { readyAtWall?: unknown; uses?: unknown };
      this.readyAtWall = typeof s.readyAtWall === 'number' ? s.readyAtWall : 0;
      this.uses = typeof s.uses === 'number' ? s.uses : 0;
    } catch { /* first run / private mode */ }
  }

  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ readyAtWall: this.readyAtWall, uses: this.uses })); } catch { /* private mode */ }
  }

  private ready(): boolean { return Date.now() >= this.readyAtWall; }

  private cooldownLeft(): number { return Math.max(0, Math.ceil((this.readyAtWall - Date.now()) / 1000)); }

  // ---------------------------------------------------------------- recording
  private record() {
    const p = this.game.player;
    const v = p.vehicle;
    const w = (this.game as any).wanted as { heat?: number } | undefined;
    const s = this.ring[this.head];
    if (v) {
      // While driving, anchor the sample to the car so a cliff dive rewinds the car too.
      s.x = v.position.x; s.y = v.position.y; s.z = v.position.z;
      s.heading = v.yaw;
      s.vehicle = v;
    } else {
      s.x = p.position.x; s.y = p.position.y; s.z = p.position.z;
      s.heading = p.facing;
      s.vehicle = null;
    }
    s.cash = p.cash;
    s.heat = typeof w?.heat === 'number' ? w.heat : 0;
    s.health = p.health;
    this.head = (this.head + 1) % SAMPLES;
    if (this.count < SAMPLES) this.count++;
  }

  /** The oldest recorded sample - the 10-seconds-ago state when the buffer is full. */
  private oldest(): Sample | null {
    if (this.count < MIN_HISTORY) return null;
    return this.ring[(this.head - this.count + SAMPLES) % SAMPLES];
  }

  // ---------------------------------------------------------------- gameplay
  private rewind() {
    if (this.disposed || this.fading || this.game.dead) return;
    if (!this.ready()) { this.game.hud.toast('REWIND CHARGING', `${this.cooldownLeft()} seconds to go`); return; }
    const w = (this.game as any).wanted as { level?: number } | undefined;
    if ((w?.level ?? 0) >= 5) {
      this.game.hud.toast('REWIND BLOCKED', 'wanted level 5 - lose the heat first');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      return;
    }
    const target = this.oldest();
    if (!target) { this.game.hud.toast('REWIND NOT READY', 'history is still building'); return; }
    if (this.game.player.cash < PAY.petty) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      return;
    }
    // Commit: consume the charge now, restore happens at the black of the fade.
    this.readyAtWall = Date.now() + COOLDOWN_S * 1000;
    this.uses++;
    this.save();
    this.pending = target;
    this.fading = true;
    this.fadeIn = true;
    this.fadeT = 0;
    if (this.fadeEl) { this.fadeEl.style.display = 'block'; this.fadeEl.style.opacity = '0'; }
    // Reverse whoosh: descending pitch sweeps read as time running backwards.
    const audio = (this.game as any).audio;
    audio?.play('/assets/audio/kenney-digital-audio/phaserDown1.ogg', { volume: 0.7, rate: 0.6, lowpass: 3200 });
    audio?.play('/assets/audio/kenney-digital-audio/highDown.ogg', { volume: 0.5, rate: 0.75, delay: 0.12, lowpass: 2400 });
    audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4, rate: 0.8, delay: 0.22 });
    this.setHud('REWINDING 10 SECONDS...');
  }

  private restore(s: Sample) {
    const p = this.game.player;
    const sameCar = !!s.vehicle && !s.vehicle.destroyed && p.vehicle === s.vehicle;
    if (p.vehicle && !sameCar) {
      // The 10-seconds-ago player was on foot (or in a different car): step out.
      try { p.exit(); } catch { /* already on foot */ }
    }
    if (sameCar && s.vehicle) {
      const v = s.vehicle;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.heading);
      v.body.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
      v.body.setRotation(q, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      v.syncMesh();
    } else {
      this.tmpV.set(s.x, s.y, s.z);
      p.teleport(this.tmpV);
      p.facing = s.heading;
      p.velocity.set(0, 0, 0);
    }
    // Restore the moment, minus the rewind fee.
    // Online the goods bought since then stay with the player, so their price is not given back: only the fee is due.
    const back = Math.max(0, s.cash - PAY.petty) - p.cash;
    if (back > 0 && (this.game as any).net?.mode !== 'ws') pay(this.game, back, 'time rewind');
    else takeUpTo(this.game, Math.max(-back, PAY.petty), 'time rewind');
    if (s.health > 0) p.health = Math.min(100, s.health);
    const w = (this.game as any).wanted as { heat?: number; addHeat?: (h: number) => void } | undefined;
    if (w && typeof w.heat === 'number') {
      w.heat = s.heat;
      w.addHeat?.(0); // refreshLevel() is private; addHeat(0) re-derives the star level
    }
    // History from before the jump is now the future: rebuild it from here.
    this.count = 0;
    this.head = 0;
    this.recordAcc = 0;
    (this.game as any).shake = ((this.game as any).shake as number ?? 0) + 0.15;
    this.game.hud.toast('REWOUND 10 SECONDS', `back to where you were - ${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/phaseJump1.ogg', { volume: 0.4, rate: 1.2 });
  }

  // ---------------------------------------------------------------- HUD
  private setHud(s: string) {
    if (s === this.lastHud || !this.hudEl) return;
    this.lastHud = s;
    this.hudEl.textContent = s;
    this.hudEl.style.display = s ? '' : 'none';
  }

  private hudText(): string {
    if (this.fading) return 'REWINDING 10 SECONDS...';
    if (this.game.dead) return '';
    if (!this.worth()) return ''; // no standing status line
    if (!this.ready()) {
      const left = this.cooldownLeft();
      return `REWIND ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} - ${this.uses} used`;
    }
    const w = (this.game as any).wanted as { level?: number } | undefined;
    if ((w?.level ?? 0) >= 5) return 'REWIND BLOCKED - WANTED LEVEL 5';
    if (this.count < MIN_HISTORY) return 'REWIND BUILDING HISTORY...';
    return `REWIND READY - ${PAY.petty} dollars`;
  }

  // ---------------------------------------------------------------- per frame
  update(dt: number) {
    if (this.disposed) return;
    // Fade timeline: 0.3 s in, teleport at black, 0.3 s out.
    if (this.fading && this.fadeEl) {
      this.fadeT += dt;
      const el = this.fadeEl;
      if (this.fadeIn) {
        el.style.opacity = String(Math.min(1, this.fadeT / 0.3));
        if (this.fadeT >= 0.3 && this.pending) {
          this.restore(this.pending);
          this.pending = null;
          this.fadeIn = false;
          this.fadeT = 0;
        }
      } else {
        el.style.opacity = String(Math.max(0, 1 - this.fadeT / 0.3));
        if (this.fadeT >= 0.3) {
          this.fading = false;
          el.style.display = 'none';
          el.style.opacity = '0';
        }
      }
      this.setHud(this.hudText());
      return; // no recording / offers while rewinding
    }
    // Record the present, 4 Hz.
    if (!this.game.dead) {
      this.recordAcc += dt;
      if (this.recordAcc >= SAMPLE_DT) {
        this.recordAcc -= SAMPLE_DT;
        this.record();
      }
    }
    this.setHud(this.hudText());
    // Offered only when there is something to undo (a crash, a beating, new heat in the last 10 s), never in a mission, and
    // below every other prompt: standing on every E press it took 40 dollars and threw the player back at doors and counters.
    if (this.worth()) {
      const p = this.game.player;
      const w = (this.game as any).wanted as { level?: number } | undefined;
      const blocked = (w?.level ?? 0) >= 5;
      (this.game as any).interact?.offer({
        id: 'time-rewind',
        x: p.position.x, y: p.position.y + 1, z: p.position.z,
        r: 6, priority: -5, vehicleOk: true,
        label: blocked ? 'Rewind blocked - wanted level 5' : `Rewind 10 seconds - ${PAY.petty} dollars`,
        act: () => this.rewind(),
      });
    }
  }

  /** worse off than ten seconds ago? */
  private worth(): boolean {
    const g = this.game as any, s = this.oldest();
    if (!s || g.dead || g.missions?.run || !this.ready()) return false;
    return g.player.health <= s.health - 20 || (g.wanted?.heat ?? 0) >= s.heat + 20;
  }

  busy(): boolean { return this.fading; }

  debug() {
    return {
      active: !this.disposed && this.count > 0,
      visible: this.lastHud !== '' || this.fading,
      samples: this.count,
      ready: this.ready(),
      cooldownLeft: this.cooldownLeft(),
      uses: this.uses,
      show: { x: SHOW_X, z: SHOW_Z },
    };
  }

  dispose() {
    this.disposed = true;
    this.fading = false;
    this.pending = null;
    this.fadeEl?.remove();
    this.fadeEl = null;
    this.hudEl?.remove();
    this.hudEl = null;
    this.ring.length = 0;
    delete (this.game as any).timeRewind;
  }
}
