import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { clearance } from '../ai/Helicopter';

const SOLID = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC;
const MOVE = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];

/**
 * Collision sense for the showreel's aircraft. `city.buildings` does not hold the towers and landmarks features add, so the
 * height to clear is measured on the real colliders; and a craft that stands still or films a facade ends its segment.
 */
export class FlightPilot {
  private readonly o = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly ray = new RAPIER.Ray(this.o, this.d);
  private topT = 0; private top = 0; private hot = 0;
  private stillT = 0; private wallT = 0; private lookT = 0; private age = 0; private last = new THREE.Vector3();
  private craft: unknown = null; private from = new THREE.Vector3(); private legT = 0;

  constructor(private game: Game) {}

  private roof(x: number, z: number) {
    this.o.set(x, 520, z); this.d.set(0, -1, 0);
    const h = this.game.world.castRay(this.ray, 520, true, SOLID);
    return Math.max(h ? 520 - h.timeOfImpact : 0, clearance(this.game.city.buildings, x, z, 8));
  }

  /** highest solid thing around the craft and along its way for the next ~4 s (measured 4 times a second) */
  ceiling(dt: number, c: any, wx: number, wz: number): number {
    if ((this.topT -= dt) > 0) return this.top;
    this.topT = 0.25;
    const v = c.body.linvel(), sp = Math.hypot(v.x, v.z), w = Math.hypot(wx, wz) || 1;
    const fx = sp > 4 ? v.x / sp : wx / w, fz = sp > 4 ? v.z / sp : wz / w, p = c.position;
    let m = 0;
    for (let a = 0; a <= 4; a++) for (let s = -1; s <= 1; s++) { const f = a * Math.max(18, sp), q = s * (10 + a * 5); m = Math.max(m, this.roof(p.x + fx * f - fz * q, p.z + fz * f + fx * q)); }
    return this.top = m;
  }

  /** last word on the keys: something solid in the way = stop and climb, whatever the plan was */
  guard(dt: number, c: any, camYaw: number, keys: string[]) {
    const v = c.body.linvel(), sp = Math.hypot(v.x, v.z), p = c.position;
    let ix = 0, iz = 0; for (const k of keys) { if (k === 'KeyD') ix++; else if (k === 'KeyA') ix--; else if (k === 'KeyW') iz++; else if (k === 'KeyS') iz--; }
    let blocked = false;
    for (let i = 0; i < 2 && !blocked; i++) { // where it is going, and where the keys push it
      if (i === 0) { if (sp < 1.5) continue; this.d.set(v.x / sp, 0, v.z / sp); }
      else { if (!ix && !iz) continue; this.d.set(Math.cos(camYaw) * ix - Math.sin(camYaw) * iz, 0, -Math.sin(camYaw) * ix - Math.cos(camYaw) * iz).normalize(); }
      const len = 9 + sp * 2.2, dx = this.d.x, dz = this.d.z;
      for (let q = 0; q < 6 && !blocked; q++) { const s = (q % 3 - 1) * 3.5; this.o.set(p.x - dz * s, p.y + (q < 3 ? -2 : 1.5), p.z + dx * s); blocked = !!this.game.world.castRay(this.ray, len, true, SOLID); }
    }
    this.hot = blocked ? 0.8 : Math.max(0, this.hot - dt);
    if (this.hot <= 0) return;
    for (let i = keys.length - 1; i >= 0; i--) if (MOVE.includes(keys[i]) || keys[i] === 'KeyC' || keys[i] === 'ShiftLeft') keys.splice(i, 1);
    // no keys = the craft brakes by itself; rising clears whatever it is
    if (!keys.includes('Space')) keys.push('Space');
  }

  /** free water ahead of a boat (m, up to len): piers, bridge piles and moored hulls that a depth map does not know */
  open(c: any, yaw: number, len: number): number {
    const p = c.position; let best = len;
    this.d.set(Math.sin(yaw), 0, Math.cos(yaw));
    for (let s = -1; s <= 1; s++) {
      this.o.set(p.x + Math.cos(yaw) * s * 1.8, p.y + 0.7, p.z - Math.sin(yaw) * s * 1.8);
      const h = this.game.world.castRay(this.ray, best, true, SOLID); if (h) best = h.timeOfImpact;
    }
    return best;
  }

  /** seconds-scale watchdog for any craft of the reel: a reason to cut away, or null */
  watch(dt: number, c: any): string | null {
    if (!c) { this.craft = null; return null; }
    if (c !== this.craft) { this.craft = c; this.stillT = this.wallT = this.age = this.legT = 0; this.last.copy(c.position); this.from.copy(c.position); return null; }
    this.age += dt;
    this.stillT = this.last.distanceTo(c.position) < 1.2 * dt ? this.stillT + dt : Math.max(0, this.stillT - 2 * dt);
    this.last.copy(c.position);
    if ((this.lookT -= dt) <= 0) {
      this.lookT = 0.25;
      const cam = this.game.gfx.camera; cam.getWorldDirection(this.d); this.o.copy(cam.position);
      this.wallT = this.d.y > -0.35 && this.game.world.castRay(this.ray, 9, true, SOLID) ? this.wallT + 0.25 : 0;
    }
    if (this.age < 9) { this.from.copy(c.position); return null; } // rotors spool up, engines run up
    if ((this.legT += dt) > 7) { const far = this.from.distanceTo(c.position); this.legT = 0; this.from.copy(c.position); if (far < 9) return 'craft going nowhere'; } // pushing against a pier is not standing still
    return this.stillT > 4 ? 'craft stuck' : this.wallT > 2 ? 'craft facing a wall' : c.health !== undefined && c.health <= 0 ? 'craft wrecked' : null;
  }
}
