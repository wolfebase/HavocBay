import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

/** Pursuit Stunt Line (S886): while wanted >= 2 and driving, a 3-minute stunt line
 *  runs. Clean tricks (no crash within 1 s) bleed 25 heat each, build a combo,
 *  pay PAY.petty when the combo banks at 3, and 10 clean tricks in a run pay
 *  PAY.score. Detection is local: Stunts keeps its trick feed private, so this
 *  reads slip / grounded / speed / vehicle spacing on the player's car only. */

const RUN_SECONDS = 180;
const CLEAN_WINDOW = 1.0;
const HEAT_PER_TRICK = 25;
const COMBO_BANK = 3;
const SCORE_TRICKS = 10;
const SHOW_X = 82, SHOW_Z = -82;

interface PendingTrick { name: string; confirmAt: number }
interface PendingNear { v: Vehicle; confirmAt: number }

export class PursuitStuntLine implements System {
  static anchor = { x: SHOW_X, z: SHOW_Z, r: 400 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private remaining = 0;
  private tricks = 0;        // clean tricks this run
  private combo = 0;         // clean tricks since last bank / crash
  private heatBled = 0;
  private paidScore = false;
  private best = 0;
  private lastTrick = '';
  private pulse = 0;

  // detection state (reset on vehicle change / when on foot)
  private vehicle: Vehicle | null = null;
  private driftTime = 0;
  private airTime = 0;
  private wasAir = false;
  private twoTime = 0;
  private nearScanT = 0;
  private pending: PendingTrick[] = [];
  private pendingNear: PendingNear[] = [];
  private nearCooldown: { v: Vehicle; until: number }[] = [];

  constructor(private game: Game) {
    (game as any).pursuitStuntLine = this;
    this.group.name = 'pursuit-stunt-line';
    this.game.gfx.scene.add(this.group);
    this.loadBest();
    this.ring = inst.add('ring', { x: SHOW_X, y: 0.05, z: SHOW_Z, scale: 3, color: 0xff5a3c, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb35a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('impact', (e) => this.onImpact(e.vehicle, e.force));
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'wiped out'); });
  }

  busy(): boolean { return this.active; }

  private loadBest() {
    try { this.best = Math.max(0, Math.floor(JSON.parse(localStorage.getItem('havocbay-pursuit-stunt-line') ?? '{}').best ?? 0)); } catch { /* first run */ }
  }
  private saveBest() {
    try { localStorage.setItem('havocbay-pursuit-stunt-line', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    this.active = true;
    this.remaining = RUN_SECONDS;
    this.tricks = 0; this.combo = 0; this.heatBled = 0; this.paidScore = false;
    this.pending.length = 0; this.pendingNear.length = 0; this.nearCooldown.length = 0;
    this.resetDetection();
    this.ring.setVisible(false);
    this.game.hud.toast('STUNT LINE LIVE', '3 minutes - clean tricks bleed heat. Crash within 1s breaks the trick.');
    this.game.bus.emit('mission', { kind: 'start', id: 'pursuit-stunt-line', text: 'Pursuit Stunt Line' });
    this.stuntsNote();
  }

  private stuntsNote() {
    // Stunts exposes no public trick feed (its scoring is internal), so this
    // system detects its own tricks. Record presence only for debug().
  }

  private endRun(ok: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.pending.length = 0; this.pendingNear.length = 0;
    this.resetDetection();
    this.ring.setVisible(false);
    if (this.tricks > this.best) { this.best = this.tricks; this.saveBest(); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'pursuit-stunt-line' });
    if (this.tricks > 0) {
      this.game.hud.toast(ok ? 'STUNT LINE DONE' : 'STUNT LINE OVER', `${this.tricks} clean tricks - ${this.heatBled} heat bled (${reason})`);
    }
  }

  private resetDetection() {
    this.vehicle = null;
    this.driftTime = 0; this.airTime = 0; this.wasAir = false; this.twoTime = 0; this.nearScanT = 0;
  }

  private onImpact(v: Vehicle, force: number) {
    if (this.disposed || !this.active || v !== this.game.player.vehicle) return;
    if (force <= v.spec.mass * 50) return; // glancing tap, not a crash
    if (this.pending.length > 0 || this.pendingNear.length > 0 || this.combo > 0) {
      this.pending.length = 0; this.pendingNear.length = 0;
      if (this.combo > 0) {
        this.combo = 0;
        this.game.hud.toast('COMBO BROKEN', 'crash inside 1s - trick lost');
      }
    }
  }

  private queueTrick(name: string) {
    if (!this.active) return;
    this.pending.push({ name, confirmAt: this.game.time + CLEAN_WINDOW });
  }

  private countTrick(name: string) {
    this.tricks++;
    this.combo++;
    this.lastTrick = name;
    const w = this.game.wanted as { heat?: number; addHeat?: (h: number) => void } | undefined;
    if (w && typeof w.addHeat === 'function') {
      const drop = Math.min(HEAT_PER_TRICK, Math.max(0, Math.floor(w.heat ?? 0)));
      if (drop > 0) { w.addHeat(-drop); this.heatBled += drop; }
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35 });
    if (this.combo >= COMBO_BANK) {
      this.combo = 0;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pursuit stunt combo' });
      this.game.hud.toast('COMBO BANKED', `${COMBO_BANK} clean tricks - +${PAY.petty} dollars`);
    } else {
      this.game.hud.toast(name.toUpperCase(), `clean - heat -${HEAT_PER_TRICK} - combo x${this.combo}`);
    }
    if (this.tricks >= SCORE_TRICKS && !this.paidScore) {
      this.paidScore = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'pursuit stunt line' });
      this.game.hud.toast('STUNT LINE SCORE', `${SCORE_TRICKS} tricks - +${PAY.score} dollars`);
    }
  }

  private detectNear(pv: Vehicle, sp: number) {
    this.nearScanT -= 1;
    if (this.nearScanT > 0) return;
    this.nearScanT = 6; // ~0.1 s at 60 fps
    const px = pv.position.x, pz = pv.position.z;
    for (let i = this.nearCooldown.length - 1; i >= 0; i--) {
      if (this.game.time > this.nearCooldown[i].until) this.nearCooldown.splice(i, 1);
    }
    if (sp < 15) return;
    const reach = pv.spec.hz + 2.2;
    for (const v of this.game.vehicles) {
      if (v === pv || v.destroyed || !v.driver || Math.abs(v.speed) < 4) continue;
      if (this.nearCooldown.some((c) => c.v === v)) continue;
      if (this.pendingNear.some((p) => p.v === v)) continue;
      const dx = px - v.position.x, dz = pz - v.position.z;
      const r = reach + v.spec.hz;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r && d2 > 1.44) {
        this.pendingNear.push({ v, confirmAt: this.game.time + 1.2 });
        this.nearCooldown.push({ v, until: this.game.time + 2.5 });
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const pv = this.game.player.vehicle;
    if (!this.active) {
      // Idle beacon at the show spot so the line is visible when wanted is low.
      this.pulse += dt * 2;
      this.ring.set(SHOW_X, 0.06, SHOW_Z, 3 + Math.sin(this.pulse) * 0.4);
      this.ring.setColor(0xff5a3c);
      this.ring.setVisible(true);
      if (!pv || pv.destroyed || this.game.dead || this.game.wanted.level < 2) {
        this.setHud('');
        return;
      }
      this.startRun();
    }
    if (!pv || pv.destroyed || this.game.dead) {
      // On foot: pause the clock, keep the run alive.
      this.setHud(this.tricks > 0 && !this.game.dead ? `STUNTS ${this.tricks}/${SCORE_TRICKS} · get back in a car` : '');
      return;
    }
    if (pv !== this.vehicle) this.resetDetection();
    this.vehicle = pv;
    this.remaining -= dt;
    if (this.remaining <= 0) { this.endRun(true, 'time up'); this.setHud(''); return; }

    const sp = Math.abs(pv.speed);
    const air = pv.grounded === 0;

    // Drift: score when the slide ends.
    if (pv.slip > 0.5 && sp > 8) this.driftTime += dt;
    else if (this.driftTime > 0) {
      if (this.driftTime >= 0.7) this.queueTrick(`DRIFT ${this.driftTime.toFixed(1)}s`);
      this.driftTime = 0;
    }
    // Air: score on landing.
    if (air) { if (sp > 4) this.airTime += dt; }
    else if (this.wasAir) {
      if (this.airTime >= 0.6) this.queueTrick(`BIG AIR ${this.airTime.toFixed(1)}s`);
      this.airTime = 0;
    }
    this.wasAir = air;
    // Two wheels.
    if (pv.grounded === 2 && pv.upright > 0.45 && sp > 8) {
      this.twoTime += dt;
      if (this.twoTime >= 0.5) { this.queueTrick('TWO WHEELS'); this.twoTime = -999; }
    } else if (this.twoTime > 0) this.twoTime = 0;
    if (this.twoTime < -1 && (pv.grounded !== 2 || sp <= 8)) this.twoTime = 0;

    this.detectNear(pv, sp);

    // Confirm pending near-misses that have cleared.
    for (let i = this.pendingNear.length - 1; i >= 0; i--) {
      const p = this.pendingNear[i];
      if (this.game.time < p.confirmAt) continue;
      const dx = pv.position.x - p.v.position.x, dz = pv.position.z - p.v.position.z;
      this.pendingNear.splice(i, 1);
      if (!p.v.destroyed && dx * dx + dz * dz > 30.25) this.countTrick('NEAR MISS');
    }
    // Confirm pending tricks that survived a full 1 s without a crash.
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.game.time < this.pending[i].confirmAt) continue;
      const name = this.pending[i].name;
      this.pending.splice(i, 1);
      this.countTrick(name);
    }

    // no ring under the car: a chase needs the road. One short line, once there is something to count
    this.setHud(this.tricks > 0 ? `STUNTS ${this.tricks}/${SCORE_TRICKS} · combo ${this.combo}/${COMBO_BANK} · heat -${this.heatBled}` : '');
  }

  debug() {
    return {
      active: this.active,
      visible: !this.disposed && this.ring.visible,
      tricks: this.tricks,
      combo: this.combo,
      heatBled: this.heatBled,
      remaining: Math.max(0, Math.ceil(this.remaining)),
      best: this.best,
      lastTrick: this.lastTrick,
      stuntsPresent: !!this.game.feature('Stunts'),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).pursuitStuntLine;
  }
}
