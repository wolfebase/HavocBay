import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from './Driver';
import { laneNear } from '../missions/Geo';

/**
 * No traffic on top of things: a town car or bus that stands more than 0.7 m too high (on a wreck, a ramp, a stall) or tilted more than
 * 20 degrees for 5 s goes back to a free lane, once nobody looks. Ambient cars are simply removed by the caller. Called for each driver
 * by Traffic every 0.4 s, no allocations unless a car is moved. `game.trafficSys.level.debug()` says what each one stood on.
 */
const REST = 0.8, LIFT = 0.7, TILT = Math.cos((20 * Math.PI) / 180), SECS = 5;
const _up = new THREE.Vector3();

export class LevelGuard {
  private since = new WeakMap<Vehicle, number>(); private moved = 0; private apart = 0; private log: string[] = [];
  constructor(private game: Game) {}
  debug() { return { moved: this.moved, apart: this.apart, log: this.log }; }

  /** true: this one hangs or lies for long enough */
  check(v: Vehicle, dr: Driver, now: number): boolean {
    const p = v.position, g = this.game;
    if (v === g.player.vehicle || v.destroyed) return false;
    _up.set(0, 1, 0).applyQuaternion(v.mesh.quaternion);
    const town = !dr.rural && !dr.offroad && Math.abs(p.x) < 500 && Math.abs(p.z) < 500; // country roads: only the tilt (bridges, decks)
    const lift = town ? p.y - g.city.heightAt(p.x, p.z) - REST : 0;
    if (lift <= LIFT && _up.y >= TILT) { this.since.delete(v); return false; }
    const t = this.since.get(v);
    if (t === undefined) { this.since.set(v, now); return false; }
    if (now - t < SECS) return false;
    if (now - t < SECS + 0.5) { this.log.push(`${v.kind} ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} up ${_up.y.toFixed(2)} on ${this.under(v)}`); if (this.log.length > 12) this.log.shift(); }
    return true;
  }

  /** what touches it from below (only called when something is wrong) */
  private under(v: Vehicle): string {
    const g = this.game as any, out: string[] = [];
    for (let i = 0; i < v.body.numColliders(); i++) g.world.contactPairsWith(v.body.collider(i), (c: any) => {
      const q = g.vehicleByCollider?.get?.(c.handle), t = c.translation();
      const s = q ? `${q.kind}/${g.sysWatch?.carOwner?.(q) ?? ''}` : `${g.sysWatch?.colliderOwner?.(c.handle) ?? 'solid'} ${t.x.toFixed(1)},${t.y.toFixed(1)},${t.z.toFixed(1)}`;
      if (out.length < 5 && !out.includes(s)) out.push(s);
    });
    return out.join(' + ') || 'nothing it touches';
  }

  /** 2D box test of v (moved `back` m against its heading) with q, 0.3 m of air */
  private hits(v: Vehicle, q: Vehicle, back: number): boolean {
    const a = v.yaw, b = q.yaw, fx = Math.sin(a), fz = Math.cos(a), gx = Math.sin(b), gz = Math.cos(b);
    const dx = q.position.x - (v.position.x - fx * back), dz = q.position.z - (v.position.z - fz * back);
    const c = Math.abs(fx * gx + fz * gz), s = Math.abs(fx * gz - fz * gx), A = v.spec, B = q.spec, m = 0.3;
    return Math.abs(dx * fx + dz * fz) < A.hz + B.hz * c + B.hx * s + m && Math.abs(dx * fz - dz * fx) < A.hx + B.hx * c + B.hz * s + m
      && Math.abs(dx * gx + dz * gz) < B.hz + A.hz * c + A.hx * s + m && Math.abs(dx * gz - dz * gx) < B.hx + A.hx * c + A.hz * s + m;
  }
  private blocker(v: Vehicle, back: number): Vehicle | null {
    for (const q of this.game.vehicles) {
      if (q === v || q.destroyed || Math.abs(q.position.y - v.position.y) > 3) continue;
      const d = (q.position.x - v.position.x) ** 2 + (q.position.z - v.position.z) ** 2, r = v.spec.hz + q.spec.hz + 3 + back;
      if (d < r * r && this.hits(v, q, back)) return q;
    }
    return null;
  }

  /**
   * Far cars drive without collisions (FarCars.ts), so two can stand inside each other. Before one gets its physics back the driven one
   * goes back along its lane until it is free; otherwise the solver throws one on top of the other (the bus on the tow truck).
   * false: no room, leave it a far car for now.
   */
  makeRoom(v: Vehicle): boolean {
    const q = this.blocker(v, 0); if (!q) return true;
    const pv = this.game.player.vehicle, m = v.driver === 'ai' ? v : q.driver === 'ai' && q !== pv ? q : null; if (!m) return true; // two parked ones: as built
    for (let back = 3; back <= 36; back += 3) {
      if (this.blocker(m, back)) continue;
      const t = m.body.translation(), a = m.yaw;
      m.body.setTranslation({ x: t.x - Math.sin(a) * back, y: t.y, z: t.z - Math.cos(a) * back }, true);
      m.position.x -= Math.sin(a) * back; m.position.z -= Math.cos(a) * back; this.apart++; return true;
    }
    return false;
  }

  /** a feature's vehicle (bus, truck): to a free lane out of sight, wheels down */
  putBack(v: Vehicle, dr: Driver, inView: (p: THREE.Vector3) => boolean): boolean {
    const g = this.game, p = v.position;
    for (let k = 0; k < 8; k++) {
      const s = laneNear(p.x, p.z, 25, 140), at = new THREE.Vector3(s.x, g.city.heightAt(s.x, s.z) + 0.9, s.z);
      if (at.distanceTo(g.player.position) < 45 || inView(at) || Math.abs(s.x - Math.round(s.x / 82) * 82) < 20 && Math.abs(s.z - Math.round(s.z / 82) * 82) < 20) continue;
      if (g.vehicles.some((q) => q !== v && q.position.distanceTo(at) < 7 + v.spec.hz + q.spec.hz)) continue;
      const yaw = s.yaw ?? 0;
      v.body.setTranslation(at, true); v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.position.copy(at); v.mesh.quaternion.set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
      const goal = dr.goal; dr.snapToNearestLane(); dr.goal = goal; dr.replan(); // (at the new place)
      this.since.delete(v); this.moved++; return true;
    }
    return false;
  }
}
