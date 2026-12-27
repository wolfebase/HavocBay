import RAPIER from '@dimforge/rapier3d-compat';
import { stowed } from '../../ai/PoliceTactics';
import type { Game } from '../../core/Game';
import type { Vehicle } from '../../entities/Vehicle';
import { HALF, PITCH } from '../../world/Layout';
import { bearing, type Keys, type P } from './pilots';

const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

/**
 * How the mission bot shakes off the police by car, like a driver who knows the streets: turns off at the crossings while
 * they see it (away from their cars and road blocks), brakes hard when the helicopter's light is on it, and once out of
 * sight parks in an alley or under a roof beside the street until they give up, or drives on calmly away from where they last saw it. Uses only what a player sees on the map. Grid streets only.
 */
export class Getaway {
  /** where to drive now; reused */
  readonly goal: P & { t: number } = { x: 0, z: 0, t: 0 };
  cruise = 27;
  private nx = 0; private nz = 0; private dx = 0; private dz = 0; private on = false; private at = -9; private straight = 0;

  /** 0 driving, 1 on the way into a hiding place, 2 parked there, 3 backing out again */
  hide = 0;
  private ex = 0; private ez = 0; private hx = 0; private hz = 0; private inX = 0; private inZ = 0; private hideT = 0; private seenT = 0; private lookT = 0; private tries = 0;
  private badX = 1e9; private badZ = 1e9;
  private o = { x: 0, y: 0, z: 0 }; private d = { x: 0, y: 0, z: 0 }; private ray = new RAPIER.Ray(this.o, this.d);

  reset() { this.on = false; this.hide = 0; this.tries = 0; this.badX = 1e9; }

  /** hiding: true = it has pressed the pedals itself this time */
  park(g: Game, k: Keys, v: Vehicle, dt: number): boolean {
    const w = (g as any).wanted, p = v.position, sp = v.speed;
    if (!this.hide) {
      if (w.unseen < 2 || this.tries > 5 || sp < 3 || (this.lookT -= dt) > 0) return false;
      this.lookT = 0.15;
      for (const u of w.units ?? []) if (!u.car.destroyed && Math.hypot(u.car.position.x - p.x, u.car.position.z - p.z) < 55) return false;
      if (!this.find(g, v)) return false;
      this.hide = 1; this.hideT = this.seenT = 0; this.tries++;
    }
    this.hideT += dt;
    const inn = (this.hx - p.x) * this.inX + (this.hz - p.z) * this.inZ, side = (p.x - this.ex) * this.inZ - (p.z - this.ez) * this.inX; // still to go inwards / beside the line in
    if (this.hide === 2) {
      if (sp > 0.6) k.hold('KeyS'); else k.hold('Space');
      this.seenT = w.unseen < 0.3 ? this.seenT + dt : 0;
      if (this.seenT > 0.5 || (this.hideT > 2 && !stowed(g))) { this.hide = 3; this.hideT = 0; this.badX = this.ex; this.badZ = this.ez; }
      return true;
    }
    if (this.hide === 3) { // straight back to the street
      const out = (p.x - this.ex) * this.inX + (p.z - this.ez) * this.inZ;
      if (out < 5 || this.hideT > 8) { this.hide = 0; this.on = false; this.lookT = 4; return false; }
      if (sp > -7) k.hold('KeyS');
      return true;
    }
    if (inn < 2.5) { this.hide = 2; this.hideT = 0; k.hold('KeyS'); return true; }
    if (this.hideT > 12 || (w.unseen < 0.3 && inn > 20)) { this.hide = 0; this.on = false; this.lookT = 3; this.badX = this.ex; this.badZ = this.ez; return false; } // does not work, or they are here already
    const lined = Math.abs(side) < 2.4 || inn < 13;
    if (lined) { this.t.x = p.x + this.inX * 7 - this.inZ * side; this.t.z = p.z + this.inZ * 7 + this.inX * side; }
    else { const s = -Math.sign(side); this.t.x = p.x + this.inZ * s * 7; this.t.z = p.z - this.inX * s * 7; }
    const { ang } = bearing(p.x, p.z, v.yaw, this.t);
    let want = lined ? Math.min(9, 2 + Math.max(0, inn) * 0.5) * (Math.abs(ang) > 0.7 ? 0.65 : 1) : Math.sqrt(36 + 12 * Math.max(0, Math.abs(side) - 5));
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    for (const e of (g as any).pedestrians?.peds ?? []) { // never at people
      if (!e.alive) continue;
      const a = (e.position.x - p.x) * fx + (e.position.z - p.z) * fz - v.spec.hz;
      if (a > -0.5 && a < 3 + sp * sp / 9 && Math.abs((e.position.x - p.x) * fz - (e.position.z - p.z) * fx) < v.spec.hx + 1) want = 0;
    }
    k.axis('KeyA', 'KeyD', ang * 2.4);
    if (sp < want - 0.5) k.hold('KeyW'); else if (sp > want + 0.6 && sp > 0.6) k.hold('KeyS');
    if (want < 0.4 && Math.abs(sp) < 1.2) k.hold('Space');
    return true;
  }
  private t: P = { x: 0, z: 0 };

  private hit(g: Game, v: Vehicle, x: number, z: number, dx: number, dy: number, dz: number, far: number): number {
    this.o.x = x; this.o.y = v.position.y + 0.4; this.o.z = z; this.d.x = dx; this.d.y = dy; this.d.z = dz;
    const h = g.world.castRay(this.ray, far, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, v.body);
    return h ? h.timeOfImpact : Infinity;
  }

  /** a gap between two houses, or a way in under a roof, on either side of the street ahead: what the driver sees when passing */
  private find(g: Game, v: Vehicle): boolean {
    const p = v.position, a = Math.sin(v.yaw), b = Math.cos(v.yaw), alongX = Math.abs(a) > Math.abs(b);
    if (Math.max(Math.abs(a), Math.abs(b)) < 0.97) return false;
    const fx = alongX ? Math.sign(a) : 0, fz = alongX ? 0 : Math.sign(b), line = Math.round((alongX ? p.z : p.x) / PITCH) * PITCH;
    if (Math.abs((alongX ? p.z : p.x) - line) > 9 || Math.abs(line) > HALF * PITCH) return false;
    const from = 9 + v.speed * v.speed / 14;
    for (let m = from; m < from + 26; m += 2) for (let s = -1; s <= 1; s += 2) {
      const ex = alongX ? p.x + fx * m : line, ez = alongX ? line : p.z + fz * m, ix = alongX ? 0 : s, iz = alongX ? s : 0;
      if (Math.hypot(ex - this.badX, ez - this.badZ) < 14) continue;
      let free = true;
      for (let q = -1; q <= 1 && free; q++) free = this.hit(g, v, ex + iz * q * 1.5 + ix * 5, ez + ix * q * 1.5 + iz * 5, ix, 0, iz, 25) > 25;
      if (!free) continue;
      const x = ex + ix * 25, z = ez + iz * 25;
      const roof = this.hit(g, v, x, z, 0, 1, 0, 13) < 13, walls = this.hit(g, v, x, z, iz, 0, ix, 7) < 7 && this.hit(g, v, x, z, -iz, 0, -ix, 7) < 7;
      if (!roof && !walls) continue;
      if (Math.abs(this.hit(g, v, x, z, 0, -1, 0, 4) - this.hit(g, v, ex, ez, 0, -1, 0, 4)) > 0.6) continue; // level ground
      this.ex = ex; this.ez = ez; this.inX = ix; this.inZ = iz; this.hx = x; this.hz = z;
      return true;
    }
    return false;
  }

  update(g: Game, v: Vehicle): P {
    const w = (g as any).wanted, p = v.position, seen = w.unseen < 0.6;
    const lit = seen && ((g as any).policeHeli?.helis ?? []).some((h: any) => h.sees);
    this.cruise = seen ? (lit ? 20 : 27) : w.unseen > 3 ? 15 : 22;
    const X = this.nx * PITCH, Z = this.nz * PITCH;
    if (g.time - this.at > 1.5 || g.time < this.at) this.reset(); // a new chase
    this.at = g.time;
    const E = HALF * PITCH;
    if (Math.abs(p.x) > E + 30 || Math.abs(p.z) > E + 30) { // out in the country: back to the streets
      this.on = false; this.goal.x = this.lim(Math.round(p.x / PITCH)) * PITCH; this.goal.z = this.lim(Math.round(p.z / PITCH)) * PITCH; return this.goal;
    }
    const lost = !this.on || Math.hypot(p.x - X, p.z - Z) > PITCH * 1.35;
    if (lost) { // the crossing ahead on the street we are on
      const a = Math.sin(v.yaw), b = Math.cos(v.yaw), alongX = Math.abs(a) > Math.abs(b);
      this.dx = alongX ? Math.sign(a) : 0; this.dz = alongX ? 0 : Math.sign(b);
      this.nx = this.lim(alongX ? (a > 0 ? Math.ceil(p.x / PITCH) : Math.floor(p.x / PITCH)) : Math.round(p.x / PITCH));
      this.nz = this.lim(alongX ? Math.round(p.z / PITCH) : b > 0 ? Math.ceil(p.z / PITCH) : Math.floor(p.z / PITCH));
      this.on = true; this.straight = 0; this.choose(g, w, seen);
    } else if ((p.x - X) * this.dx + (p.z - Z) * this.dz > 14) { // through the crossing: the next one
      this.nx += this.dx; this.nz += this.dz; this.choose(g, w, seen);
    }
    return this.goal;
  }

  private lim(a: number) { return Math.max(-HALF, Math.min(HALF, a)); }

  /** which way out of the crossing (nx, nz) */
  private choose(g: Game, w: any, seen: boolean) {
    const units = w.units ?? [], blocks = (g as any).roadblocks?.blocks ?? [];
    let best = -1e9, bx = this.dx, bz = this.dz;
    for (const [ox, oz] of DIRS) {
      if (ox === -this.dx && oz === -this.dz) continue;
      const ex = this.nx + ox, ez = this.nz + oz;
      if (Math.abs(ex) > HALF || Math.abs(ez) > HALF) continue;
      const x = ex * PITCH, z = ez * PITCH, mx = (x + this.nx * PITCH) / 2, mz = (z + this.nz * PITCH) / 2;
      let near = 260;
      for (const u of units) if (!u.car.destroyed) near = Math.min(near, Math.hypot(u.car.position.x - mx, u.car.position.z - mz), Math.hypot(u.car.position.x - x, u.car.position.z - z));
      for (const b of blocks) near = Math.min(near, Math.hypot(b.cx - mx, b.cz - mz) * 0.6);
      const turn = ox !== this.dx || oz !== this.dz, edge = Math.max(Math.abs(ex), Math.abs(ez)) === HALF ? 40 : 0;
      const s = near - edge + (seen ? (turn ? 60 + this.straight * 60 : 0) : 0.5 * Math.hypot(x - w.lastKnown.x, z - w.lastKnown.z)) + Math.random() * 25;
      if (s > best) { best = s; bx = ox; bz = oz; }
    }
    this.straight = bx === this.dx && bz === this.dz ? this.straight + 1 : 0;
    this.goal.x = this.nx * PITCH + bx * 60; this.goal.z = this.nz * PITCH + bz * 60; this.goal.t = 99;
    this.dx = bx; this.dz = bz;
  }
}
