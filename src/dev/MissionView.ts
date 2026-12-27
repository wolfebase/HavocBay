import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';

const fixed = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
const ANGLES = [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4, 2, -2, 2.6, -2.6, Math.PI], PITCH = [0.18, 0.5, 0.95];

/**
 * Mission scenes on the stream, on foot: under an awning or in a doorway the player camera is pulled in until head and shoulders fill the
 * picture. Then the picture (only the picture: camYaw, which steers the mission bot, stays as it is) is taken from the free side, a little
 * higher, 4 to 5 m away. Called after Game.updateCamera, so the player camera is simply back when there is room again.
 */
export class MissionView {
  private o = new THREE.Vector3(); private d = new THREE.Vector3(); private eye = new THREE.Vector3(); private at = new THREE.Vector3();
  private ray = new RAPIER.Ray(this.o, this.d);
  private yaw = 0; private pitch = 0; private dist = 4.5; private on = false; private narrow = 0; private wide = 0; private t = 0;
  /** how often it took over, for the runtime log */
  taken = 0;
  constructor(private game: Game) {}

  private room(yaw: number, pitch: number): number {
    const c = Math.cos(pitch); this.d.set(Math.sin(yaw) * c, Math.sin(pitch), Math.cos(yaw) * c);
    const h = this.game.world.castRay(this.ray, 5.4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, fixed);
    return h ? h.timeOfImpact : 5.4;
  }

  step(dt: number) {
    const g = this.game as any, p = this.game.player, got = g._camDbg?.gotDist ?? 9;
    if (p.vehicle || g.flying || g.weapons?.aiming || g.dead) { this.on = false; this.narrow = 0; return; }
    this.narrow = got < 2.7 ? this.narrow + dt : 0; this.wide = got > 3.6 ? this.wide + dt : 0;
    if (!this.on && this.narrow < 0.25) return;
    if (this.on && this.wide > 0.6) { this.on = false; return; }
    this.at.set(p.position.x, p.position.y + 1.25, p.position.z); this.o.copy(this.at);
    if (!this.on || ((this.t -= dt) <= 0 && this.room(this.yaw, this.pitch) < 3.6)) {
      // the free side nearest to where the player camera stands; low before high
      let best = 0, by = 0, bp = 0;
      for (const pt of PITCH) for (const a of ANGLES) {
        const y = g.camYaw + a, r = this.room(y, pt), score = Math.min(r, 4.8) - Math.abs(a) * 0.45 - pt * 0.9;
        if (r > 3 && score > best) { best = score; by = y; bp = pt; }
      }
      this.t = 0.8;
      if (best <= 0) { this.on = false; return; } // no better place: leave it
      this.yaw = by; this.pitch = bp; this.dist = Math.min(4.8, this.room(by, bp) - 0.35);
      if (!this.on) this.taken++;
      this.on = true;
    }
    this.dist += (Math.max(1.5, Math.min(4.8, this.room(this.yaw, this.pitch) - 0.35)) - this.dist) * Math.min(1, 6 * dt);
    this.eye.copy(this.at).addScaledVector(this.d, this.dist);
    const cam = this.game.gfx.camera; cam.position.copy(this.eye); cam.lookAt(this.at);
  }
}
