import type { Game, System } from '../core/Game';
import { Driver } from '../ai/Driver';
import { DemoDrive } from './DemoDrive';

/**
 * Demo / soak-test mode: when the human is idle the game plays itself so every system
 * stays visibly exercised on screen. Any key or mouse input hands control back.
 * Driving, recovery and choice of road: DemoDrive.ts. The showreel pauses this while it runs a segment.
 */
export class Autopilot implements System {
  active = false;
  forced = false;
  /** set by Showreel (or anything else scripting the player): autopilot keeps its state but stops driving */
  paused = false;
  idleAfter = 25;
  /** play UI (real players): never take over an idle player; F2 still toggles it by hand */
  noIdle = false;
  readonly demo: DemoDrive;
  private footT = 0;

  constructor(private game: Game) {
    this.demo = new DemoDrive(game);
    if (new URLSearchParams(location.search).has('auto')) this.forced = true;
  }

  get driver(): Driver | null { return this.demo.driver; }
  set driver(d: Driver | null) { this.demo.driver = d; }

  /** cut to a fresh drive (now = the picture is already covered by the caller's cut) */
  redrive(why: string, now = false) { if (this.active) this.demo.request(why, now); }

  update(dt: number) {
    const g = this.game;
    if (g.input.pressed('F2')) this.forced = !this.forced;
    const shouldRun = this.forced || (!this.noIdle && !(g as any).net?.online && g.input.idleSeconds() > (g.started ? this.idleAfter : 8)); // never auto-drive an idle ONLINE player
    if (shouldRun && !this.active) { this.active = true; this.footT = 1; g.start(); }
    if (!shouldRun && this.active) {
      this.active = false;
      this.demo.stop();
      g.input.virtual.clear();
      if (g.player.vehicle) g.player.vehicle.input = { throttle: 0, steer: 0, handbrake: false };
    }
    if (!this.active || this.paused || g.dead) { if (this.demo.cutting) this.demo.cancel(); return; }
    const v = g.player.vehicle, reel = !!(g as any).showreel?.running;
    if (!v) {
      if (reel || (g as any).flying) return;
      this.footT += dt;
      if (this.footT > 1.5) { this.demo.request('on foot'); this.demo.update(dt); }
      return;
    }
    this.footT = 0;
    g.input.virtual.clear();
    if (!this.demo.driver || this.demo.driver.car !== v) this.demo.adopt(v);
    if (reel) { if (this.demo.cutting) this.demo.cancel(); } // a segment drives this car and has its own way out
    else this.demo.update(dt);
  }

  fixedUpdate(dt: number) {
    if (this.active && this.demo.driver && this.game.player.vehicle === this.demo.driver.car) this.demo.fixedUpdate(dt);
  }

  debug() { return { active: this.active, paused: this.paused, ...this.demo.debug() }; }
}
