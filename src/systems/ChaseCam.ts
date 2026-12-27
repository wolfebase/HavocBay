import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { FEEL } from '../physics/DriveFeel';
import { LEAD } from '../physics/FrameLead';
import { globalUniforms } from '../render/Gfx';
import { CamDuck } from './CamDuck';

/**
 * The camera behind the player's car. Game.updateCamera still places it (walls, lift over the roof, field of view); this feeds it, one step earlier
 * in the frame, with what a driver wants to see:
 *  - the pivot sits ON the car. It used to trail by speed/14 + speed/16 seconds (6 m at 180 km/h, and a different amount every picture);
 *  - it looks into the bend and, in a slide, along the way the car travels instead of along its nose. It used to lag half a turn behind;
 *  - gas pulls it back a little, brakes push it closer, hills tilt it, bumps are taken out of the horizon;
 *  - under a bridge, a gate or a roof it goes down behind the car instead of up against the ceiling (CamDuck);
 *  - a crash throws it forward with the car's lost speed and springs back.
 * Motorbikes and boats get the pivot, the calm horizon, the look into the bend and the wider view too (craft()).
 * Looking round with the mouse or a thumb still wins for 1.2 s. Off: ?chase=0. `game.chaseCam.debug()`.
 */
const LOOK_HOLD = 1.2, EPS = 1e-3;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = THREE.MathUtils.clamp;

export class ChaseCam implements System {
  enabled = (() => { try { return new URLSearchParams(location.search).get('chase') !== '0'; } catch { return true; } })();
  private car: Vehicle | null = null;
  private at = new THREE.Vector3(); private now = new THREE.Vector3();
  private kick = new THREE.Vector3(); private kickV = new THREE.Vector3(); private vel = new THREE.Vector3();
  private y = 0; private surge = 0; private slope = 0; private lookT = -99; private mark = -1; private kicks = 0;

  private duck = new CamDuck();

  constructor(private game: Game) { (game as any).chaseCam = this; }

  update(dt: number) {
    const g = this.game as any, v = this.game.player.vehicle;
    FEEL.auto = !!g.autopilot?.active; FEEL.wet = globalUniforms.uWet.value;
    if (!v || !this.enabled || g.flying || dt <= 0) { if (this.car) this.leave(g); if (this.enabled && dt > 0 && !v) this.craft(g, dt); return; }
    this.endRide(g);
    const p = this.game.player.position, sp = Math.abs(v.speed), feel = v.feel;
    const lv = v.body.linvel(), fresh = this.car !== v;
    this.now.set(p.x, p.y + 1.05 + v.spec.hy, p.z);
    if (fresh || this.now.distanceToSquared(this.at) > 900) { // just got in, or the car was put somewhere else
      if (fresh) { this.car = v; this.lookT = g.lastMouseLook; this.mark = -1; this.surge = 0; }
      this.y = this.now.y; this.slope = 0; this.at.copy(this.now); this.kick.set(0, 0, 0); this.kickV.set(0, 0, 0); this.vel.set(lv.x, lv.y, lv.z);
      return;
    }
    // ---- bumps out of the horizon, hills stay in
    this.y += (this.now.y + lv.y * 0.07 - this.y) * (1 - Math.exp(-dt * 13));
    this.y = clamp(this.y, this.now.y - 0.5, this.now.y + 0.5); this.now.y = this.y;
    // ---- crash: the camera keeps going for a moment
    const dx = this.vel.x - lv.x, dz = this.vel.z - lv.z, lost = Math.hypot(dx, dz);
    this.vel.set(lv.x, lv.y, lv.z);
    if (lost > 3.5 && lost < 80) { const k = Math.min(9, lost * 0.45) / lost; this.kickV.x += dx * k; this.kickV.z += dz * k; this.kicks++; }
    const s = Math.min(dt, 0.034); // spring, stable at any frame time
    this.kickV.addScaledVector(this.kick, -120 * s).multiplyScalar(Math.exp(-13 * s));
    this.kick.addScaledVector(this.kickV, s).clampLength(0, 0.7);
    this.now.add(this.kick);
    // ---- pivot on the car; the boom moves along with it, so the smoothing in updateCamera only ever sees the turning
    (g.camPos as THREE.Vector3).add(this.now).sub(this.at);
    (g.camTarget as THREE.Vector3).copy(this.now);
    this.at.copy(this.now);
    if (!this.told && feel && feel.drift > 0.6 && v.slip > 0.5 && !FEEL.auto) this.tell(g);
    // ---- distance: back off on the gas and with speed, closer on the brakes. g.camDist stays the player's own (mouse wheel) value + this
    const acc = feel ? feel.accLong : 0, want = clamp(sp * 0.03, 0, 2) + clamp(acc * 0.06, -0.7, 0.9);
    const user = g.camDist - this.surge;
    this.surge += (want - this.surge) * (1 - Math.exp(-dt * 2.6));
    g.camDist = user + this.surge;
    // ---- direction. Somebody else moved the look (mouse, thumb, showreel): leave it alone for a while
    if (g.lastMouseLook !== this.mark) this.lookT = g.lastMouseLook;
    if (g.time - this.lookT > LOOK_HOLD && sp > 2) {
      const back = v.speed < -2, turn = feel && !back ? feel.turnRate : 0, beta = feel && !back ? feel.beta : 0;
      const aim = v.yaw + (back ? 0 : Math.PI) + clamp(beta * 0.6, -0.7, 0.7) + clamp(turn * 0.16, -0.3, 0.3);
      g.camYaw += turn * dt * 0.85 + wrap(aim - g.camYaw) * (1 - Math.exp(-dt * 4));
      const fl = Math.hypot(lv.x, lv.z);
      this.slope += ((fl > 3 && v.grounded >= 2 ? clamp(lv.y / fl, -0.35, 0.35) : 0) - this.slope) * (1 - Math.exp(-dt * 2.5));
      const level = clamp(0.2 - this.slope * 0.7, 0.04, 0.42), low = this.duck.limit(this.game.world, this.now, g.camYaw, level, g._camDbg?.wantDist ?? 9, dt);
      g.camPitch += (Math.min(level, low) - g.camPitch) * (1 - Math.exp(-dt * (low < level ? 7 : 2)));
      g.lastMouseLook = this.mark = g.time - EPS; // keeps the plain auto-centre in updateCamera off
    } else if (g.lastMouseLook === this.mark) this.mark = g.lastMouseLook = this.lookT;
  }

  /**
   * Motorbikes, jet skis and boats (game.flying with game.bikeRide / game.boating; aircraft keep their own). Their systems centre the camera behind the ride;
   * this puts the pivot on it, takes swell and bumps out of the horizon, turns along with the bend and opens the view with speed.
   */
  private ride: any = null; private rideTurn = 0;
  private craft(g: any, dt: number) {
    const b = g.flying;
    if (!b || !(b === g.bikeRide || b === g.boating) || !b.body?.linvel) { this.endRide(g); return; }
    const p = this.game.player.position, lv = b.body.linvel(), sp = Math.hypot(lv.x, lv.z), water = b === g.boating;
    this.now.set(p.x, p.y + 1.6, p.z);
    if (this.ride !== b || this.now.distanceToSquared(this.at) > 900) { if (this.ride !== b) this.endRide(g); this.ride = b; this.rideTurn = 0; this.y = this.now.y; this.at.copy(this.now); return; }
    this.y += (this.now.y + lv.y * (water ? 0.12 : 0.07) - this.y) * (1 - Math.exp(-dt * (water ? 6 : 11)));
    this.y = clamp(this.y, this.now.y - 0.7, this.now.y + 0.7); this.now.y = this.y;
    (g.camPos as THREE.Vector3).add(this.now).sub(this.at);
    (g.camTarget as THREE.Vector3).copy(this.now);
    this.at.copy(this.now);
    this.rideTurn += (clamp(b.body.angvel().y, -2.5, 2.5) - this.rideTurn) * (1 - Math.exp(-dt * 8));
    if (g.time - g.lastMouseLook > LOOK_HOLD && sp > 3) g.camYaw += this.rideTurn * dt * 0.85 + clamp(this.rideTurn * 0.16, -0.3, 0.3) * Math.min(1, 3 * dt);
    // a motorbike or jet ski is a dot at the 13 m that suit a boat: come closer. g.camDist stays the player's own (mouse wheel) value + this; 3 is its lower limit
    const user = g.camDist - this.rideIn, want = Math.min(0, Math.max(water && !b.def?.jet ? 0 : -4 + sp * 0.04, 3.01 - user));
    this.rideIn += (want - this.rideIn) * (1 - Math.exp(-dt * 3)); g.camDist = user + this.rideIn;
    const fx = g.fx?.dir; if (fx) fx.punch = Math.max(fx.punch, clamp((sp - 6) * 0.55, 0, 16)); // degrees of view on top of the plain 62
  }

  private rideIn = 0;
  private endRide(g: any) { if (this.rideIn) { g.camDist -= this.rideIn; this.rideIn = 0; } this.ride = null; }

  /** once per player, in the first real slide: how to keep it */
  private told = (() => { try { return localStorage.getItem('havocbay-drift-tip') === '1'; } catch { return true; } })();
  private tell(g: any) {
    this.told = true;
    try { localStorage.setItem('havocbay-drift-tip', '1'); } catch { /* private mode */ }
    g.hud?.toast?.('DRIFT', 'Stay on the gas and keep steering to hold it - straighten up to catch it');
  }

  private leave(g: any) {
    g.camDist -= this.surge; this.surge = 0;
    if (g.lastMouseLook === this.mark) g.lastMouseLook = this.lookT;
    this.car = null;
  }

  debug() {
    const v = this.game.player.vehicle, f = v?.feel;
    return { active: true, visible: !!this.car, on: this.enabled, lead: LEAD.on, feel: FEEL.on, profile: f?.p.name ?? '', drift: +(f?.drift ?? 0).toFixed(2), slipDeg: Math.round((f?.beta ?? 0) * 57.3), surge: +this.surge.toFixed(2), kicks: this.kicks, ducks: this.duck.n };
  }
  dispose() { this.endRide(this.game as any); this.leave(this.game as any); delete (this.game as any).chaseCam; }
}
