import * as THREE from 'three';
import { IS_TOUCH } from '../core/Tier';
import type { Game, System } from '../core/Game';
import { DMG } from '../systems/Damage';
import { spread } from './Spread';
import { IS_PLAY } from './play/mode';

/** Pooled DOM popups projected from world positions: cash, ped hits, wrecks, tricks.
 *  Floaters rise and fade over 1.2 s; max 24 alive, oldest is recycled.
 *  Other systems can call `(game as any).floaters.spawn(text, worldPos, color, scale)`. */
const SPREE_BEST_KEY = 'havocbay-wrecking-spree-best';
const MAX = 24;
const LIFE = 1.2;
const RISE = 1.6; // metres climbed over a floater's life
const MAX_DIST = 120;
/** a bump that costs less says nothing on the play page */
const MIN_CRASH_HP = 5;

interface Floater {
  el: HTMLDivElement;
  pos: THREE.Vector3;
  age: number;
  active: boolean;
  scale: number;
  rise: number; // metres climbed over LIFE (L555: BIG AIR scales this with airtime)
}

const PICKUP_TEXT: Record<string, string> = {
  health: 'HEALTH +40',
  armor: 'ARMOR +50',
  ammo: 'AMMO!',
  wrench: 'REPAIRED!',
  combo: '2X COMBO!',
};

export class Floaters implements System {
  private pool: Floater[] = [];
  /** what somebody shouts: one at a time on screen */
  private said!: Floater; private saidPri = 0; private saidW = 0; private saidH = 0;
  private next = 0; // round-robin cursor: recycles the oldest when full
  private lastShotAt = -1;
  private lastCrashAt = -1;
  private crashStreak = 0;
  private lastHardCrashAt = -1;
  private spreeHint: HTMLDivElement | null = null;
  private lastSpreeText = '';
  private readonly _proj = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _playerPos = new THREE.Vector3();

  constructor(private game: Game) {
    const root = document.createElement('div');
    root.id = 'floaters';
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(root);
    const style = document.createElement('style');
    style.textContent = `
      #floaters { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
      .floater { position:absolute; left:0; top:0; transform:translate(-50%,-50%); font-family:'Bebas Neue',sans-serif;
        letter-spacing:2px; color:#fff; text-shadow:0 2px 8px rgba(0,0,0,.95), 0 0 14px rgba(255,255,255,.25);
        white-space:nowrap; will-change:transform,opacity; display:none; }`;
    document.head.appendChild(style);
    for (let i = 0; i < MAX; i++) {
      const el = document.createElement('div');
      el.className = 'floater';
      root.appendChild(el);
      this.pool.push({ el, pos: new THREE.Vector3(), age: 0, active: false, scale: 1, rise: RISE });
    }
    this.said = this.pool.pop()!; // its own element, never recycled for a hit or cash text; drawn by the same loop
    this.pool.push(this.said); this.slots = MAX - 1;
    // L559: dim expiry countdown under the speedo while a x3+ streak window lives.
    const br = document.getElementById('rg-br');
    if (br) {
      this.spreeHint = document.createElement('div');
      this.spreeHint.id = 'spree-hint';
      this.spreeHint.style.display = 'none';
      const speedo = br.querySelector('#speedo');
      if (speedo) br.insertBefore(this.spreeHint, speedo.nextSibling);
      else br.appendChild(this.spreeHint);
      const hintStyle = document.createElement('style');
      hintStyle.textContent = `#spree-hint { align-self:flex-end; font-family:'Bebas Neue',sans-serif; font-size:clamp(13px,1.8vh,17px); letter-spacing:2px; color:#ff6a3d; background:rgba(30,8,4,.55); border:1px solid rgba(255,106,61,.45); border-radius:8px; padding:2px 12px; opacity:.65; text-align:center; font-variant-numeric:tabular-nums; }`;
      document.head.appendChild(hintStyle);
    }
    (game as any).floaters = this;
    game.bus.on('cash', (e) => this.onCash(e.amount, e.reason));
    game.bus.on('pedHit', (e) => this.spawn(e.killed ? 'PED DOWN!' : 'HIT!', e.position, e.killed ? '#ff5a4a' : '#ffb13d', 1.1));
    game.bus.on('vehicleDestroyed', (e) => this.spawn('WRECKED!', e.vehicle.position, '#ff8a3d', 1.5));
    game.bus.on('comboBoost', (e) => this.spawn(e.refreshed && (e.chain ?? 0) > 1 ? `2X REFRESHED x${e.chain} · ${Math.round(Number.isFinite(e.duration) ? e.duration : 15)}s` : e.refreshed ? '2X REFRESHED · 15s' : '2X COMBO!', this.playerPos(2.2), '#ffd700', e.refreshed ? 1.45 : 1.3));
    game.bus.on('pickup', (e) => {
      // 'combo' is floated by the comboBoost handler (which knows fresh vs refresh), so skip it here.
      const text = e.kind === 'combo' ? undefined : PICKUP_TEXT[e.kind];
      if (text) this.spawn(text, e.position, '#8dff9a');
    });
    game.bus.on('impact', (e) => {
      if (e.vehicle !== game.player.vehicle || !e.vehicle.spec.mass) return;
      const sev = e.force / e.vehicle.spec.mass; // ~30 at engine threshold, 120 = damage threshold
      if (sev < 90) return;
      if (game.time - this.lastCrashAt < 0.4) return;
      this.lastCrashAt = game.time;
      const t = Math.min(1, (sev - 90) / 200); // 0..1 across 90..290 severity
      const hp = Math.round(Math.min(DMG.maxPerHit, Math.max(0, sev - DMG.minSeverity) * DMG.perSeverity));
      if (!IS_PLAY || hp >= MIN_CRASH_HP) this.drive(hp >= 1 ? `CRASH -${hp} HP` : 'CRASH', e.point, e.vehicle.health < DMG.blackSmokeHp ? '#ff3b30' : t < 0.4 ? '#ffffff' : '#ffd23d', 0.85 + 0.65 * t);
      if (hp >= 1) {
        if (game.time - this.lastHardCrashAt > 2) this.crashStreak = 0;
        this.crashStreak++;
        this.lastHardCrashAt = game.time;
        if (this.crashStreak >= 3) {
          try {
            const prev = Number(localStorage.getItem(SPREE_BEST_KEY));
            if (this.crashStreak > (Number.isFinite(prev) ? prev : 0)) localStorage.setItem(SPREE_BEST_KEY, String(this.crashStreak));
          } catch { /* storage unavailable: spree still shows */ }
          const bonus = this.crashStreak >= 5 ? Math.min(250, 50 * (this.crashStreak - 4)) : 0;
          this.drive(bonus > 0 ? `WRECKING SPREE x${this.crashStreak} +$${bonus}` : `WRECKING SPREE x${this.crashStreak}`, this.playerPos(2.6), '#ff6a3d', 1.5);
          if (bonus > 0) game.bus.emit('cash', { amount: bonus, reason: 'wrecking spree' });
        }
      }
    });
    game.bus.on('shot', (e) => {
      if (!e.byPlayer || !e.hit) return;
      if (game.time - this.lastShotAt < 0.12) return;
      this.lastShotAt = game.time;
      this.spawn('HIT', e.to, '#ffdf6b', 0.85);
    });
  }

  private slots = MAX;

  /** A person shouts. A newer or more important line (higher `pri`) replaces the one on screen; a less important one is not drawn. */
  shout(text: string, worldPos: THREE.Vector3, color: string, pri: number) {
    const f = this.said;
    if (f.active && pri < this.saidPri) return;
    this.saidPri = pri;
    f.pos.copy(worldPos); f.pos.y += 0.6; f.age = 0; f.active = true; f.scale = 0.8; f.rise = RISE;
    if (f.el.textContent !== text) f.el.textContent = text;
    f.el.style.color = color; f.el.style.fontSize = `${Math.round(28 * f.scale)}px`; f.el.style.display = 'block';
    this.saidW = f.el.offsetWidth; this.saidH = f.el.offsetHeight;
  }

  private line: HTMLDivElement | null = null; private lineT = 0;
  /**
   * What the player's own driving did (crash, drift, tricks). For a player: one quiet line above the speedometer, the newest replaces the last one, so the road
   * stays free. On the stream it still floats at the car, at half the size (a floater is scaled twice, by its font and by its transform: hence the root).
   */
  drive(text: string, worldPos: THREE.Vector3, color = '#fff', scale = 1, rise = RISE) {
    if (!IS_PLAY) { this.spawn(text, worldPos, color, scale * 0.707, rise); return; }
    if (!this.line) {
      const el = this.line = document.createElement('div'); el.id = 'drive-line';
      el.style.cssText = 'position:absolute;left:50%;transform:translate(-50%,-100%);font:800 min(34px,max(16px,4.6vmin))/1.1 system-ui,sans-serif;white-space:nowrap;text-shadow:0 2px 5px rgba(0,0,0,.9);display:none';
      document.getElementById('floaters')?.appendChild(el);
    }
    const el = this.line, speed = document.getElementById('hb-bc')?.getBoundingClientRect(); // (above whatever stands over the speedometer; read once per text)
    el.style.top = `${Math.round((speed && speed.height > 0 ? speed.top : window.innerHeight * 0.8) - 6)}px`;
    el.textContent = text; el.style.color = color; el.style.opacity = '1'; el.style.display = 'block'; this.lineT = 1.3;
  }

  /** Spawn a floater at a world position. Safe to call from any bus handler. */
  spawn(text: string, worldPos: THREE.Vector3, color = '#fff', scale = 1, rise = RISE) {
    // collapse duplicates: same text, still young and nearby -> refresh instead of stacking
    for (const o of this.pool) if (o !== this.said && o.active && o.age < 1.5 && o.el.textContent === text && o.pos.distanceToSquared(worldPos) < 36) { o.age = 0; return; }
    const f = this.pool[this.next];
    this.next = (this.next + 1) % this.slots;
    f.pos.copy(worldPos);
    f.pos.y += 0.6;
    f.age = 0;
    f.active = true;
    if (IS_TOUCH || IS_PLAY) scale = Math.min(scale, 1.1); // phone screen: "WRECKING SPREE" filled the whole width (size and transform both scale)
    f.scale = scale;
    f.rise = rise;
    f.el.textContent = text;
    f.el.style.color = color;
    f.el.style.fontSize = `${Math.round(28 * scale)}px`;
    f.el.style.display = 'block';
  }

  private playerPos(up: number): THREE.Vector3 {
    this._playerPos.copy(this.game.player.position);
    this._playerPos.y += up;
    return this._playerPos;
  }

  private onCash(amount: number, reason: string) {
    if (amount === 0 || reason === 'wrecking spree') return; // spree floater already shows the payout
    const pos = this.playerPos(2.2);
    if (reason === 'stunt combo' && amount > 0) {
      this.spawn(`STUNT BANKED +$${amount}`, pos, '#ffd45a', 1.35);
    } else {
      this.spawn(amount > 0 ? `+$${amount}` : `-$${-amount}`, pos, amount > 0 ? '#8dff9a' : '#ff5a4a', amount > 0 ? 1.1 : 1);
    }
  }

  update(dt: number) {
    if (this.crashStreak > 0 && this.game.time - this.lastHardCrashAt > 2) this.crashStreak = 0;
    this.updateSpreeHint();
    if (this.lineT > 0 && this.line) { this.lineT -= dt; if (this.lineT <= 0) this.line.style.display = 'none'; else if (this.lineT < 0.3) this.line.style.opacity = (this.lineT / 0.3).toFixed(2); }
    const cam = this.game.gfx.camera;
    const w = window.innerWidth;
    const h = window.innerHeight;
    spread.drop(0);
    for (const f of this.pool) {
      if (!f.active) continue;
      f.age += dt;
      if (f.age >= LIFE) {
        f.active = false;
        f.el.style.display = 'none';
        continue;
      }
      const t = f.age / LIFE;
      this._proj.copy(f.pos);
      this._proj.y += t * f.rise;
      if (this._proj.distanceTo(cam.position) > MAX_DIST) {
        f.el.style.display = 'none';
        continue;
      }
      cam.getWorldDirection(this._fwd);
      const dx = this._proj.x - cam.position.x, dy = this._proj.y - cam.position.y, dz = this._proj.z - cam.position.z;
      if (dx * this._fwd.x + dy * this._fwd.y + dz * this._fwd.z <= 0) {
        f.el.style.display = 'none';
        continue;
      }
      this._proj.project(cam);
      if (this._proj.z > 1 || this._proj.z < -1) {
        f.el.style.display = 'none';
        continue;
      }
      f.el.style.display = 'block';
      const sx = (this._proj.x * 0.5 + 0.5) * w, sy = (-this._proj.y * 0.5 + 0.5) * h;
      if (f === this.said) spread.put(0, sx, sy + this.saidH / 2, this.saidW, this.saidH); // the bubbles keep clear of it
      f.el.style.left = `${sx.toFixed(1)}px`;
      f.el.style.top = `${sy.toFixed(1)}px`;
      // Pop in over the first 15%, then fade out in the last third.
      const pop = f.age < 0.18 ? 0.6 + 0.4 * (f.age / 0.18) : 1;
      const fade = t > 0.66 ? 1 - (t - 0.66) / 0.34 : 1;
      const s = f.scale * pop * (1 + 0.12 * (1 - t));
      f.el.style.transform = `translate(-50%,-50%) scale(${s.toFixed(3)})`;
      f.el.style.opacity = fade.toFixed(3);
    }
  }

  private updateSpreeHint() {
    const el = this.spreeHint;
    if (!el) return;
    const remaining = 2 - (this.game.time - this.lastHardCrashAt);
    if (this.crashStreak < 3 || remaining <= 0) {
      if (el.style.display !== 'none') el.style.display = 'none';
      this.lastSpreeText = '';
      return;
    }
    const text = `SPREE x${this.crashStreak} · ${Math.ceil(remaining)}s`;
    if (el.style.display !== 'block') el.style.display = 'block';
    if (text !== this.lastSpreeText) {
      el.textContent = text;
      this.lastSpreeText = text;
    }
  }
}
