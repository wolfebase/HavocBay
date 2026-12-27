import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

/**
 * Streets stay drivable: many features put the car of their start point in the middle of a street, where it stops all traffic (and the
 * player) for good. An idle one - no driver, never moved since it was built, its owner not busy() - is put at the nearest free kerb,
 * parked along the street like the city's own cars. Never during a run or a mission, never police cars, never close to the player or in
 * plain sight. Called by Traffic every 0.4 s; looks at STEP cars a call. `game.trafficSys.kerb.debug()`.
 */
const P = 82, EXT = 495, LANE = 6.6, KERB = 7.7, STEP = 12, WAIT = 4;
const SKIP = /police|swat|sheriff|cop|army|tank/i, OWN = /^game|Mission|Traffic$|Roadblock|Wanted|EmergencyServices/;
const line = (q: number) => Math.round(q / P) * P;
interface Seen { t: number; x: number; z: number }

export class KerbGuard {
  private seen = new WeakMap<Vehicle, Seen>(); private done = new WeakSet<Vehicle>();
  private tries = new Map<string, number>(); // place + owner: a feature that puts its car back again and again is left alone after 3 times
  private i = 0; private moved = 0; private last = '';
  private half = { x: 1, y: 0.6, z: 2 }; private at = { x: 0, y: 0, z: 0 }; private rot = { x: 0, y: 0, z: 0, w: 1 }; private zero = { x: 0, y: 0, z: 0 };
  private box: RAPIER.Cuboid | null = null;
  constructor(private game: Game) {}
  debug() { return { moved: this.moved, last: this.last }; }

  update(now: number, inView: (p: THREE.Vector3) => boolean) {
    const g = this.game as any, vs = this.game.vehicles, pp = this.game.player.position;
    if (g.missions?.run) return;
    for (let k = 0; k < STEP && vs.length; k++) {
      const v = vs[this.i = (this.i + 1) % vs.length], p = v.position;
      if (this.done.has(v) || v.driver || v.destroyed || v === this.game.player.vehicle || Math.abs(p.x) > EXT || Math.abs(p.z) > EXT || Math.abs(p.y) > 3) continue;
      const s = this.seen.get(v);
      if (!s) { this.seen.set(v, { t: now, x: p.x, z: p.z }); continue; }
      if (now - s.t < WAIT) continue;
      if (Math.abs(p.x - s.x) + Math.abs(p.z - s.z) > 1.5) { this.done.add(v); continue; } // somebody drove or pushed it: it stays where it is
      const ox = Math.abs(p.x - line(p.x)), oz = Math.abs(p.z - line(p.z));
      if (Math.min(ox, oz) >= LANE || SKIP.test(v.kind)) { this.done.add(v); continue; }
      const owner = g.sysWatch?.carOwner?.(v) ?? '';
      if (OWN.test(owner)) { this.done.add(v); continue; }
      const sys = g.named?.get?.(owner);
      let busy = false; try { busy = !!(sys?.busy?.() ?? (sys?.active || sys?.running)); } catch { busy = true; }
      const d = Math.hypot(p.x - pp.x, p.z - pp.z);
      if (busy || d < 25 || (d < 160 && now - s.t > 9 && inView(p))) continue; // (just built: it only now comes into the picture)
      const key = owner + Math.round(p.x) + ',' + Math.round(p.z), n = this.tries.get(key) ?? 0;
      this.tries.set(key, n + 1); this.done.add(v);
      if (n < 3) this.park(v, ox < oz ? 'z' : 'x', owner);
      return; // one a call
    }
  }

  private park(v: Vehicle, axis: 'x' | 'z', owner: string) {
    const p = v.position, z = axis === 'z', c = line(z ? p.x : p.z), along = z ? p.z : p.x, side0 = (z ? p.x : p.z) - c >= 0 ? 1 : -1;
    for (let r = 0; r <= 36; r += 6) for (const sd of [side0, -side0]) for (const dir of r ? [1, -1] : [1]) {
      const a = along + r * dir, off = c + sd * KERB, x = z ? off : a, w = z ? a : off;
      if (Math.abs(a - line(a)) < 17 + v.spec.hz || Math.abs(a) > EXT - 8) continue; // clear of the crossing
      if (this.game.vehicles.some((q) => q !== v && Math.abs((z ? q.position.x : q.position.z) - off) < 2.4 && Math.abs((z ? q.position.z : q.position.x) - a) < q.spec.hz + v.spec.hz + 0.8)) continue;
      // parked the way its side of the street drives (right-hand traffic: heading +z is -x, heading +x is +z)
      const yaw = z ? (sd < 0 ? 0 : Math.PI) : sd > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.half.x = v.spec.hx; this.half.z = v.spec.hz + 0.3; this.at.x = x; this.at.z = w; this.at.y = this.game.city.heightAt(x, w) + 1.1;
      this.rot.y = Math.sin(yaw / 2); this.rot.w = Math.cos(yaw / 2);
      this.box ??= new RAPIER.Cuboid(1, 0.6, 2); this.box.halfExtents.x = this.half.x; this.box.halfExtents.y = this.half.y; this.box.halfExtents.z = this.half.z;
      if (this.game.world.intersectionWithShape(this.at, this.rot, this.box, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, v.body)) continue;
      const dy = p.y - this.game.city.heightAt(p.x, p.z);
      this.at.y = this.game.city.heightAt(x, w) + Math.max(0.3, dy);
      v.body.setTranslation(this.at, true); v.body.setRotation(this.rot, true); v.body.setLinvel(this.zero, true); v.body.setAngvel(this.zero, true); v.input.handbrake = true;
      this.moved++; this.last = `${v.kind}/${owner} ${Math.round(p.x)},${Math.round(p.z)} -> ${Math.round(x)},${Math.round(w)}`;
      return;
    }
  }
}
