import { promote } from '../ai/FarCars';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { Driver } from '../ai/Driver';
import { RuralNav, NR } from '../ai/RuralNav';
import { litAhead, lampNear } from './NightRoads';

type Mode = 'city' | 'chase' | 'open';
/** what the demo drives, in turn: chases and avenues in town, long open roads (ring highway, bridge, mountain, island) between */
const PLAN: Mode[] = ['open', 'chase', 'open', 'open', 'city', 'open'];
const KINDS = ['sports', 'muscle', 'race', 'sedan-sports', 'hatchback-sports', 'race-future', 'suv-luxury'];
const LANES = [2.2, 6.4, -2.2];
const SOLID = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC;
const fixedOnly = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
const UP = new THREE.Vector3(0, 1, 0);

/** get the player out of whatever `game.flying` is: every known craft by its own exit, an unknown one by force. */
export function leaveRide(g: any) {
  const tries: (() => void)[] = [
    () => g.planes?.flying && g.planes.exit(g.planes.flying, true),
    () => g.playerHeli?.flying && g.playerHeli.exit(true),
    () => g.boats?.active && g.boats.exit(true),
    () => g.bikes?.active && g.bikes.dismount(false, 0),
    () => g.canalBoats?.active && g.canalBoats.exit(),
    () => g.jetSki?.riding && g.jetSki.endRental('Session over', 0),
  ];
  for (const f of tries) try { f(); } catch (e) { console.warn('[demo] leaving a ride', e); }
  if (!g.flying) return;
  if (g.flying.driver === 'player') g.flying.driver = null;
  g.flying = null; g.boating = null;
  g.player.body.setEnabled(true); g.player.mesh.visible = true;
}

interface Place { x: number; y: number; z: number; yaw: number; clear: number }

/**
 * The driving half of the autopilot demo: puts the player into a good car, rolling, on a road that is really free; steers
 * round things features left on the road (Driver only knows other vehicles); and notices within seconds that the car is
 * stuck, wrecked, overturned or filming a wall. Then it cuts (StillCut, no black) to the next drive.
 */
export class DemoDrive {
  mode: Mode = 'city';
  car: Vehicle | null = null;
  driver: Driver | null = null;
  /** newest first: why the demo cut to another drive */
  cuts: { at: number; why: string; km: number; s: number }[] = [];
  /** newest first: what stood in the way each time a drive got stuck */
  stalls: { at: number; why: string; owner: string; what: string; x: number; z: number; d: number; mode: Mode }[] = [];
  km = 0;
  private extras: Vehicle[] = [];
  private runner: Vehicle | null = null;
  private runnerDriver: Driver | null = null;
  private plan = 0;
  private pending: { t: number; why: string } | null = null;
  private stillT = 0; private flipT = 0; private wallT = 0; private slowT = 0; private crawlT = 0; private darkT = 0; private lostT = 0; private lookT = 0; private avoidT = 0; private startedAt = 0;
  private ax = 0; private az = 0; private lx = 0; private lz = 0;
  private limit = Infinity;
  /** where drives got stuck on this page (features close whole streets): not started from again */
  /** where a filmed car came to a stop: no scene starts towards one of these (the first ones were seen on air, 24 December) */
  private bad: { x: number; z: number }[] = [{ x: -382, z: 1802 }, { x: 982, z: 270 }, { x: 937, z: -633 }, { x: 392, z: -727 }, { x: -405, z: 1775 }, { x: 163, z: -726 }];
  private turnCd = 0; private opens = 0; private lastRoad = '';
  private goal = new THREE.Vector3();
  private readonly o = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly ray = new RAPIER.Ray(this.o, this.d);
  private readonly skip = (c: RAPIER.Collider) => { const b = c.parent(); if (!b) return true; if (b === this.car?.body) return false; if (!b.isDynamic()) return true; const l = b.linvel(); return l.x * l.x + l.z * l.z < 9; }; // moving traffic is Driver's business

  constructor(private game: Game) {}

  /** ask for a new drive: the last picture stays up as a still while the car moves (now = a cut is already up) */
  request(why: string, now = false) {
    if (this.onTrouble) { this.onTrouble(why); return; }
    if (now) { this.pending = null; this.place(why); return; }
    if (this.pending) return;
    this.pending = { t: 0.35, why };
    (this.game as any).showreel?.still?.want?.();
  }

  get cutting() { return !!this.pending; }

  // ------------------------------------------------------------------ scenes of the stream show (Showreel)
  /** a staged scene is running: trouble (stuck, wrecked, wall) is told to the show, which cuts to the next scene */
  onTrouble: ((why: string) => void) | null = null;
  /** police cars behind the hero / rivals beside it */
  cast: Vehicle[] = [];
  private want = ''; private notNear: { x: number; z: number } | null = null; private scene = '';
  /** behind a cut: put the hero car and its company on a free road. The camera is the caller's business */
  stage(kind: 'chase' | 'heist' | 'race', district = '') {
    const last = this.car?.position;
    this.notNear = last ? { x: last.x, z: last.z } : null; this.want = district; this.scene = kind;
    this.plan = kind === 'race' ? PLAN.indexOf('open') : PLAN.indexOf('city');
    this.onTrouble = null;
    try { this.place('scene'); } finally { this.want = ''; this.notNear = null; this.scene = ''; }
  }
  /** the scene is over: its cars go */
  strike() {
    this.onTrouble = null; this.pending = null; this.cast = []; this.trail.length = 0;
    for (const e of this.extras) this.drop(e);
    this.extras.length = 0; this.runner = this.runnerDriver = null;
  }
  private company(at: Place, dr: Driver, kind: string) {
    const g = this.game, fx = Math.sin(at.yaw), fz = Math.cos(at.yaw), road = dr.rural, i0 = dr.rIdx, dir = dr.rDir;
    const spawn = (car: string, d: number, side: number, sp: number) => {
      let x = at.x + fx * d - fz * side, z = at.z + fz * d + fx * side, y = 1, yaw = at.yaw;
      if (road) {
        const j = Math.max(0, Math.min(road.n - 1, i0 + dir * Math.round(d / 4))), tx = road.tx[j] * dir, tz = road.tz[j] * dir, off = side ? road.laneOff2 : road.laneOff;
        x = road.x[j] - tz * off; z = road.z[j] + tx * off; y = road.y[j] + 1; yaw = Math.atan2(tx, tz);
      }
      for (const o of [...g.vehicles]) if (o !== this.car && !this.extras.includes(o) && Math.hypot(o.position.x - x, o.position.z - z) < 7) this.drop(o);
      const v = g.spawnVehicle(car, new THREE.Vector3(x, y, z), yaw);
      this.put(v, x, y, z, yaw, sp);
      const q = g.traffic.adopt(v, 0.6); q.express = true; q.civilian = false; q.obeySignals = false; if (!q.rural) q.setLane(2.2 + side);
      this.extras.push(v); this.cast.push(v);
      return q;
    };
    if (kind === 'race') {
      const cars = ['race', 'sports', 'muscle', 'race-future', 'hatchback-sports'].sort(() => Math.random() - 0.5);
      for (const [d, side] of [[10, 4], [-9, 4], [20, 0]]) { const q = spawn(cars.pop()!, d, side, 22); q.cruise = 27 + Math.random() * 3; q.rFactor = 1.5; q.goal = null; }
      dr.cruise = 30; dr.aggression = 0.5; dr.rFactor = 1.5;
    } else {
      for (const [d, side] of [[-8.5, 0], [-13, 4.2], [-19, 0]]) { const q = spawn('police', d, side, 18); q.car.siren = true; q.cruise = 23; q.goal = this.car!.position; }
      dr.cruise = 24; dr.aggression = 0.5;
    }
  }
  /** a fresh hero car at this place with the player at the wheel, rolling */
  seat(kind: string, x: number, y: number, z: number, yaw: number, sp: number): Vehicle {
    const g = this.game, G = g as any, pl = g.player, old = pl.vehicle;
    if (old) { pl.exit(); g.bus.emit('playerExitVehicle', { vehicle: old }); }
    if (this.car) this.drop(this.car);
    const v = this.car = g.spawnVehicle(kind, new THREE.Vector3(x, y, z), yaw);
    this.put(v, x, y, z, yaw, sp); G.traffic.release(v);
    pl.teleport(new THREE.Vector3(x + 3, y, z)); pl.mesh.visible = true; pl.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
    v.input = { throttle: 1, steer: 0, handbrake: false };
    g.camYaw = yaw + Math.PI; g.camPitch = 0.2; G.lastMouseLook = -99;
    return v;
  }
  /** where the hero car has just been, a point every 1.5 m */
  private trail: { x: number; y: number; z: number; yaw: number }[] = [];
  /** on a hard cut: cars of the cast that were left behind are back on the hero's tail, on the road it has just driven */
  regroup() {
    const v = this.car, T = this.trail, sp = v ? Math.abs(v.speed) : 0; if (!v || sp < 7) return;
    // ordinary traffic close ahead in the hero's lanes goes too: a braking car in front ended many chases
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), own = (this.game.traffic as any).own, W = (this.game as any).sysWatch; // (CarTalksBack parks a car 30 m ahead of whoever drives)
    for (const o of [...this.game.vehicles]) {
      const dx = o.position.x - v.position.x, dz = o.position.z - v.position.z, al = dx * fx + dz * fz;
      if (o !== v && (own?.has(o) || W?.carOwner?.(o) === 'CarTalksBack') && !this.cast.includes(o) && al > 6 && al < 75 && Math.abs(dx * fz - dz * fx) < 6 && Math.cos(o.yaw - v.yaw) > 0.5) this.drop(o);
    }
    if (T.length < 8 || (this.game as any).boxIn?.active) return;
    let at = 6;
    for (const c of this.cast) {
      const dr = this.game.traffic.drivers.get(c); if (!dr || c.destroyed || c.position.distanceTo(v.position) < 24) continue;
      for (; at < T.length; at += 2) {
        const q = T[T.length - 1 - at]; if (!q) return;
        if (this.busy(q.x, q.z, 5.2) || Math.hypot(q.x - v.position.x, q.z - v.position.z) < 7.5) continue;
        if ((c as any)._far) promote(c as any, dr);
        this.put(c, q.x, q.y + 0.1, q.z, q.yaw, sp); c.position.set(q.x, q.y + 0.1, q.z); c.health = Math.max(c.health, 70); (c as any).lastVel?.set?.(Math.sin(q.yaw) * sp, 0, Math.cos(q.yaw) * sp);
        const goal = dr.goal; dr.snapToNearestLane(); if (!dr.rural && !dr.offroad) dr.setLane(2.2); dr.goal = goal;
        at += 4; break;
      }
    }
  }
  /** pursuers close up when they fall back and never ram the picture to a stop */
  keepUp() {
    const v = this.car; if (!v) return;
    const p = v.position, T = this.trail, l = T[T.length - 1];
    if (!l || Math.hypot(p.x - l.x, p.z - l.z) > 1.5) { if (T.length > 28) { const q = T.shift()!; q.x = p.x; q.y = p.y; q.z = p.z; q.yaw = v.yaw; T.push(q); } else T.push({ x: p.x, y: p.y, z: p.z, yaw: v.yaw }); }
    for (const c of this.cast) {
      const dr = this.game.traffic.drivers.get(c); if (!dr || c.destroyed) continue;
      const gap = c.position.distanceTo(v.position), sp = Math.abs(v.speed);
      if (c.siren) { dr.cruise = gap > 30 ? 36 : gap > 15 ? sp + 9 : gap > 9 ? sp + 3 : Math.max(8, sp - 2); continue; }
      const al = (c.position.x - v.position.x) * Math.sin(v.yaw) + (c.position.z - v.position.z) * Math.cos(v.yaw); // a race: the field stays together
      dr.cruise = al > 16 ? 22 : al > 7 ? 27 : al < -12 ? 36 : 31;
    }
  }

  update(dt: number) {
    const g = this.game, still = (g as any).showreel?.still;
    if (this.pending) {
      this.pending.t -= dt;
      if (this.pending.t > 0 && !still?.up) return;
      const why = this.pending.why; this.pending = null;
      this.place(why); still?.release?.(350);
      return;
    }
    const v = g.player.vehicle, dr = this.driver;
    if (!v || !dr) return;
    const p = v.position, sp = Math.abs(v.speed), step = Math.hypot(p.x - this.lx, p.z - this.lz);
    if (step < 20) this.km += step / 1000;
    this.lx = p.x; this.lz = p.z;
    if (!v.destroyed && v.health < 60) v.health = 60; // a wreck every other minute is no demo; crashes still dent and smoke
    if (g.player.health < 50) g.player.health = 50;
    if (!this.runner && dr.rural && dr.goal) dr.goal = null; // out of town: follow the road
    else if (!this.runner && !dr.rural && !dr.goal) { this.newGoal(p.x, p.z); dr.goal = this.goal; } // back in town: long straight runs
    if (this.runner) this.chase(dt, v, dr); else if (dr.goal && Math.hypot(this.goal.x - p.x, this.goal.z - p.z) < 90) this.newGoal(p.x, p.z);
    this.watch(dt, v, sp);
  }

  private watch(dt: number, v: Vehicle, sp: number) {
    const g = this.game, p = v.position;
    this.stillT = sp < 1.5 ? this.stillT + dt : 0;
    this.crawlT = sp < 6.5 ? this.crawlT + dt : Math.max(0, this.crawlT - dt * 2); // queueing behind slow traffic: moves, but nobody wants to watch it
    this.flipT = this.d.set(0, 1, 0).applyQuaternion(v.quaternion).y < 0.35 ? this.flipT + dt : 0;
    if ((this.slowT += dt) > 9) { // rocking back and forth is not driving either
      const moved = Math.hypot(p.x - this.ax, p.z - this.az);
      this.slowT = 0; this.ax = p.x; this.az = p.z;
      if (moved < 12) { this.stalled('going nowhere', v); this.request('going nowhere'); return; }
    }
    if ((this.lookT -= dt) <= 0) {
      this.lookT = 0.25;
      const cam = g.gfx.camera;
      cam.getWorldDirection(this.d); this.o.copy(cam.position);
      const wall = this.d.y > -0.35 && g.world.castRay(this.ray, 6, true, SOLID, undefined, undefined, undefined, fixedOnly);
      this.wallT = wall ? this.wallT + 0.25 : 0;
      this.darkT = this.dark() && RuralNav.offGrid(p.x, p.z) && !lampNear(g, p.x, p.z) ? this.darkT + 0.25 : 0; // left the lit road
    }
    if (!Number.isFinite(p.x + p.y + p.z)) { v.health = 0; this.request('lost its position'); }
    else if (v.destroyed || v.health <= 0) this.request('wrecked');
    else if (p.y < g.city.heightAt(p.x, p.z) - 4 || p.y < -3) this.request('fell off the world');
    else if (this.flipT > 1.6) this.request('overturned');
    else if (this.stillT > 2.6) { if (this.bad.length < 66) this.bad.push({ x: p.x, z: p.z }); this.stalled('stuck', v); this.request('stuck'); }
    else if (this.wallT > 2) this.request('camera on a wall');
    else if (this.crawlT > 11) { this.stalled('crawling', v); this.request('crawling'); }
    else if (this.darkT > 5) this.request('dark road');
  }

  /** log what blocks the car: the nearest solid thing in front (rays over the car's width, two heights) and the system that built it */
  private stalled(why: string, v: Vehicle) {
    const g = this.game, p = v.position, fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), hx = v.spec.hx, hz = v.spec.hz;
    let best = why === 'crawling' ? 16 : 7, hit: RAPIER.Collider | null = null;
    const own = (c: RAPIER.Collider) => c.parent() !== v.body;
    for (let a = -3; a <= 3; a++) for (let h = 0; h < 2; h++) {
      const s = Math.max(-1, Math.min(1, a / 2)) * hx, t = Math.abs(a) === 3 ? Math.sign(a) * 0.6 : 0; // the outer two look sideways a little
      this.o.set(p.x - fz * s, p.y - 0.25 + h * 0.55, p.z + fx * s);
      this.d.set(fx - fz * t, 0, fz + fx * t).normalize();
      const r = g.world.castRayAndGetNormal(this.ray, best + hz, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, own);
      if (r && Math.abs(r.normal.y) < 0.6 && r.timeOfImpact - hz < best) { best = r.timeOfImpact - hz; hit = r.collider; }
    }
    if (why === 'crawling' || !hit) for (const o of g.vehicles) { // a car close in front matters more than a rail further on
      if (o === v) continue;
      const dx = o.position.x - p.x, dz = o.position.z - p.z, al = dx * fx + dz * fz - hz - o.spec.hz, la = Math.abs(dx * fz - dz * fx);
      if (al > -1 && al < (hit ? Math.min(best, 24) : 24) && la < 2.4 && Math.abs(o.position.y - p.y) < 3) { best = al; hit = o.collider; }
    }
    const car = hit ? g.vehicleByCollider.get(hit.handle) : undefined, W = g.sysWatch;
    const he = hit && !car ? (hit.shape as any).halfExtents : null, b = hit?.parent(), dr = this.driver;
    const what = !hit ? `nothing ahead (gas ${v.input.throttle.toFixed(1)} lane ${dr?.rural ? dr.rural.name : dr ? dr.axis + dr.line + ' ' + (dr as any).nextTurn : '-'} ${dr?.pursuit}${v.input.handbrake ? ' handbrake' : ''}${this.limit < 9 ? ' limit ' + this.limit.toFixed(0) : ''})` : car ? `${this.extras.includes(car) ? 'chase ' : g.traffic.drivers.has(car) ? 'traffic ' : 'parked '}${car.kind}` : `${b?.isDynamic() ? 'loose ' : ''}${he ? `box ${(he.x * 2).toFixed(1)}x${(he.y * 2).toFixed(1)}x${(he.z * 2).toFixed(1)}` : 'shape ' + hit.shapeType()}`;
    const e = { at: Math.round(g.time), why, owner: !hit ? '-' : car ? W.carOwner(car) : W.colliderOwner(hit.handle), what, x: Math.round(p.x + fx * (hz + best)), z: Math.round(p.z + fz * (hz + best)), d: +best.toFixed(1), mode: this.mode };
    this.stalls.unshift(e); if (this.stalls.length > 60) this.stalls.length = 60;
    console.warn(`[stall] ${why}: ${e.owner} | ${e.what} at ${e.x},${e.z} (${e.d} m ahead, ${e.mode})`);
  }

  // ------------------------------------------------------------------ driving
  fixedUpdate(dt: number) {
    const v = this.game.player.vehicle, dr = this.driver;
    if (!v || !dr || this.pending || dr.car !== v) return;
    if ((this.avoidT -= dt) <= 0) { this.avoidT = 0.15; this.avoid(v, dr); }
    dr.update(dt, this.game.vehicles);
    this.kerb(v, dr);
    if (v.speed > this.limit) v.input.throttle = Math.min(v.input.throttle, v.speed > this.limit + 4 ? -1 : -0.3);
  }

  /** Driver dodges oncoming cars with a hard swerve; in town that ends at a wall. Near the kerb and still heading out: steer back. */
  private kerb(v: Vehicle, dr: Driver) {
    if (dr.rural || dr.offroad || (dr as any).arcOn || v.speed < 4) return;
    const alongX = dr.axis === 'x', tx = alongX ? dr.dir : 0, tz = alongX ? 0 : dr.dir;
    const lat = alongX ? (v.position.z - dr.line) * tx : (v.position.x - dr.line) * -tz; // metres right of the road centre
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), out = -fx * tz + fz * tx, along = fx * tx + fz * tz; // heading: to the right / down the road
    if (along < 0.6 || Math.abs(lat) > 12) return; // turning round, or somewhere else altogether
    const soon = lat + out * v.speed * 0.7;
    if (Math.abs(soon) > 7.2 && Math.sign(soon) === Math.sign(lat || soon)) { v.input.steer = Math.max(-1, Math.min(1, -Math.sign(soon) * (Math.abs(soon) - 6.2) * 0.35)); if (v.speed > 12) v.input.throttle = Math.min(v.input.throttle, -0.3); }
  }

  /** free metres ahead in the lane `off` metres right of the road centre: three rays, one car width. Gentle slopes are road. */
  private clearAhead(x: number, y: number, z: number, fx: number, fy: number, fz: number, side: number, len: number): number {
    let best = len;
    this.d.set(fx, fy, fz).normalize();
    for (let i = -1; i <= 1; i++) {
      const s = side + i * 0.95;
      this.o.set(x - fz * s, y, z + fx * s);
      const h = this.game.world.castRayAndGetNormal(this.ray, best, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, this.skip);
      if (h && h.normal.y < 0.6 && h.timeOfImpact < best) best = h.timeOfImpact;
    }
    return best;
  }

  /** Driver sees vehicles only. Look down the lanes for anything solid (barriers, stalls, props) and take the free one in time. */
  private avoid(v: Vehicle, dr: Driver) {
    const p = v.position, sp = Math.abs(v.speed), len = 14 + sp * 1.9;
    this.limit = Infinity; this.turnCd -= 0.15;
    if (!dr.rural && this.turnCd > 5) { this.limit = 7; return; } // turning round
    if ((dr as any).arcOn) { this.limit = 8.5; return; } // a corner taken faster runs wide into the shop fronts
    if (dr.offroad || sp < 0.3) return;
    let tx: number, tz: number, lat: number, ty = 0;
    const r = dr.rural;
    if (r) {
      const i = dr.rIdx, k = Math.max(0, Math.min(r.n - 1, i + dr.rDir * 4));
      tx = r.tx[i] * dr.rDir; tz = r.tz[i] * dr.rDir;
      lat = (p.x - r.x[i]) * -tz + (p.z - r.z[i]) * tx;
      const run = Math.abs(r.cum[k] - r.cum[i]); ty = run > 1 ? (r.y[k] - r.y[i]) / run : 0;
      if (r.vcap[k] < 20) return; // bends: the straight look-ahead would see the scenery beside the road
    } else {
      tx = dr.axis === 'x' ? dr.dir : 0; tz = dr.axis === 'z' ? dr.dir : 0;
      lat = dr.axis === 'z' ? (p.x - dr.line) * -tz : (p.z - dr.line) * tx;
      if ((dr as any).nextTurn !== 'straight') { // brake in time for the corner: Driver starts 24 m before it, too late at chase speed (ended in a shop front)
        const P = City.PITCH, al = dr.axis === 'z' ? p.z : p.x, next = (dr.dir > 0 ? Math.floor(al / P + 1e-3) + 1 : Math.ceil(al / P - 1e-3) - 1) * P;
        this.limit = Math.sqrt(81 + 12 * Math.max(0, Math.abs(next - al) - 14));
      }
    }
    const y = p.y - 0.1, reach = r ? Math.min(len, 45) : len;
    const cur = r ? dr.rOff : dr.lane, now = this.clearAhead(p.x, y, p.z, tx, ty, tz, cur - lat, reach);
    if (now < reach - 1) {
      let best = now + 8, lane = cur;
      const lanes = r ? [r.laneOff, r.laneOff2, -r.laneOff] : LANES;
      for (let q = 0; q < lanes.length; q++) {
        if (lanes[q] === cur) continue;
        const c = this.clearAhead(p.x, y, p.z, tx, ty, tz, lanes[q] - lat, reach);
        if (c > best) { best = c; lane = lanes[q]; }
      }
      if (lane !== cur) { if (r) dr.rOff = lane; else { dr.lane = lane; (dr as any).homeLane = lane > 0 ? lane : 2.2; } }
      if (!r && best < 34 && sp < 15 && sp > 1 && this.turnCd <= 0) { // the whole street is closed: turn round before it
        this.turnCd = 9; if (this.bad.length < 66) this.bad.push({ x: p.x + tx * best, z: p.z + tz * best });
        if (this.runner) { this.runner = this.runnerDriver = null; this.newGoal(p.x, p.z); dr.goal = this.goal; }
        dr.dir = -dr.dir as 1 | -1; (dr as any).decidedAt = Number.NaN; (dr as any).nextTurn = 'straight'; dr.setLane(2.2);
        this.limit = 7; return;
      }
      const room = Math.max(0, Math.min(best, now + 14) - 7); // still beside it while changing over
      this.limit = Math.min(this.limit, Math.max(3, Math.sqrt(2 * 7 * room)));
    } else if (cur < 0 && this.clearAhead(p.x, y, p.z, tx, ty, tz, 2.2 - lat, reach) > reach - 1) { if (r) dr.rOff = r.laneOff; else dr.lane = 2.2; }
  }

  private chase(dt: number, v: Vehicle, dr: Driver) {
    const r = this.runner!, rd = this.runnerDriver!, p = v.position, q = r.position;
    const gap = Math.hypot(q.x - p.x, q.z - p.z);
    dr.cruise = gap > 60 ? 25 : gap > 25 ? 21 : 15;
    rd.cruise = gap > 90 ? 10 : gap > 45 ? 15 : 20;
    rd.panicT = 5;
    if (rd.goal && Math.hypot(this.goal.x - q.x, this.goal.z - q.z) < 90) this.newGoal(q.x, q.z);
    this.lostT = gap > 170 || r.destroyed || Math.abs(r.speed) < 1.5 || !this.game.vehicles.includes(r) ? this.lostT + dt : 0;
    if (this.lostT > 5) { this.runner = this.runnerDriver = null; this.mode = 'city'; this.newGoal(p.x, p.z); dr.goal = this.goal; dr.cruise = 20; }
  }

  // ------------------------------------------------------------------ choosing where to go
  private dark() { const t = this.game.gfx.timeOfDay; return t >= 19.5 || t < 6.5; }
  private lit(x: number, z: number) { const k = (this.game.city as any).districtAt?.(x, z)?.key; return k === 'downtown' || k === 'neon'; }

  /** a far crossing in town (after dark: one in the lit districts) */
  private newGoal(x: number, z: number) {
    const H = City.HALF, P = City.PITCH, dark = this.dark();
    for (let k = 0; k < 24; k++) {
      const gx = Math.round((Math.random() * 2 - 1) * H) * P, gz = Math.round((Math.random() * 2 - 1) * H) * P, d = Math.abs(gx - x) + Math.abs(gz - z);
      if (d < (dark ? 330 : 560) && k < 22) continue;
      if (k < 20 && (this.railway(gz, false) || this.railway(gx, true))) continue;
      if (dark && k < 18 && !this.lit(gx, gz)) continue;
      this.goal.set(gx, 0, gz); return;
    }
  }

  /** streets with the piers of the monorail in the middle (systems/MonorailTrack.ts): an overtaking car ends at one of them */
  private railway(line: number, zAx: boolean) { return zAx ? line === 246 || line === -328 : line === 0 || line === -246; }

  private busy(x: number, z: number, r: number) { for (const o of this.game.vehicles) if (o !== this.car && Math.hypot(o.position.x - x, o.position.z - z) < r) return true; return false; }

  /** a free lane in town with a long clear run ahead (after dark: in the lit districts) */
  cityPlace(): Place {
    const H = City.HALF, P = City.PITCH, dark = this.dark();
    let best: Place = { x: -2.2, y: 1, z: 41, yaw: 0, clear: -1 };
    let most = -1; // scenes of the show: of the free streets the one with the most people and cars on it right now
    for (let k = 0; k < 40 && (best.clear < 110 || this.scene); k++) {
      const line = Math.round((Math.random() * 2 - 1) * (H - 1)) * P, seg = Math.floor(Math.random() * 2 * H) - H, along = (seg + 0.3) * P;
      const dir = along > 0 ? -1 : 1, zAx = Math.random() < 0.5; // toward the middle of town: the longest run
      const s0 = dir > 0 ? along : (seg + 0.7) * P, x = zAx ? line - dir * 2.2 : s0, z = zAx ? s0 : line + dir * 2.2;
      if (this.want ? k < 34 && !(this.game.city.districtAt(x, z).key === this.want || (this.want === 'downtown' && this.game.city.districtAt(x, z).key === 'midtown')) : dark && k < 30 && !this.lit(x, z)) continue;
      if (this.notNear && k < 36 && Math.hypot(this.notNear.x - x, this.notNear.z - z) < 140) continue;
      if (k < 34 && this.railway(line, zAx)) continue;
      if (this.busy(x, z, 13)) continue;
      const clear = this.clearAhead(x, 0.6, z, zAx ? 0 : dir, 0, zAx ? dir : 0, 0, 120) - (this.boxed(x, 1, z) ? 100 : 0) - (this.badAhead(x, z, zAx ? 0 : dir, zAx ? dir : 0) ? 60 : 0);
      const life = this.scene ? Math.min(clear, 100) + Math.min(20, this.life(x, z, zAx ? 0 : dir, zAx ? dir : 0)) : clear; if (life <= most) continue; most = life;
      if (clear > best.clear || this.scene) best = { x, y: 1, z, yaw: zAx ? (dir > 0 ? 0 : Math.PI) : dir > 0 ? Math.PI / 2 : -Math.PI / 2, clear };
    }
    return best;
  }

  /** people on the pavements and cars on the road over the next 150 m */
  private life(x: number, z: number, fx: number, fz: number): number {
    let n = 0; const on = (p: { x: number; z: number }, w: number) => { const dx = p.x - x, dz = p.z - z, al = dx * fx + dz * fz; return al > 5 && al < 150 && Math.abs(dx * fz - dz * fx) < w; };
    for (const p of (this.game as any).pedestrians?.peds ?? []) if (p.alive && on(p.position, 17)) n++;
    for (const v of this.game.vehicles) if (v !== this.car && !v.destroyed && on(v.position, 9)) n += 0.5;
    return n;
  }
  /** the same along a road out of town, for the 700 m that a scene drives (a point every 4 m) */
  private badOnRoad(r: { n: number; x: ArrayLike<number>; z: ArrayLike<number> }, i: number, dir: 1 | -1) {
    for (let s = 0, j = i; s < 175 && j >= 0 && j < r.n; s += 3, j += 3 * dir) for (const b of this.bad) if ((r.x[j] - b.x) ** 2 + (r.z[j] - b.z) ** 2 < 400) return true;
    return false;
  }
  private badAhead(x: number, z: number, fx: number, fz: number) {
    for (const b of this.bad) { const dx = b.x - x, dz = b.z - z, al = dx * fx + dz * fz; if (al > -10 && al < 260 && Math.abs(dx * fz - dz * fx) < 12) return true; }
    return false;
  }

  /** something solid within a car length on any side, or no headroom */
  private boxed(x: number, y: number, z: number) {
    for (let i = 0; i < 5; i++) {
      if (i < 4) this.d.set(i === 0 ? 1 : i === 1 ? -1 : 0, 0, i === 2 ? 1 : i === 3 ? -1 : 0); else this.d.copy(UP);
      this.o.set(x, y, z);
      if (this.game.world.castRay(this.ray, i < 4 ? 2.6 : 4, true, SOLID)) return true;
    }
    return false;
  }

  /** the start of a long stretch of open road: ring highway, bridge, mountain, island */
  private openPlace(): Place | null {
    const nav = RuralNav.get();
    if (!nav) return null;
    const dark = this.dark();
    const rs = nav.roads.filter((r) => r.kind !== 'dirt' && r.kind !== 'street' && r.density > 0 && r.cum[r.n - 1] > 700);
    let best: Place | null = null, road = '';
    for (let k = 0; k < (dark ? 60 : 28) && rs.length; k++) {
      const r = rs[Math.floor(Math.random() * rs.length)], dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
      const f = 0.08 + Math.random() * 0.4, i = Math.floor(r.n * (dir > 0 ? f : 1 - f));
      if (r.vcap[i] < 14 || (r.name === this.lastRoad && k < (dark ? 45 : 12))) continue; // not the same road twice in a row
      if (dark && litAhead(this.game, r, i, dir) < 0.85) continue; // after dark: roads with street lighting only
      if (k < (dark ? 52 : 24) && this.badOnRoad(r, i, dir)) continue;
      const tx = r.tx[i] * dir, tz = r.tz[i] * dir, x = r.x[i] - tz * r.laneOff, z = r.z[i] + tx * r.laneOff, y = r.y[i] + 1;
      if (this.busy(x, z, 16) || this.boxed(x, y + 0.2, z)) continue;
      const clear = this.clearAhead(x, y, z, tx, (r.y[Math.max(0, Math.min(r.n - 1, i + dir * 4))] - r.y[i]) / 16, tz, 0, 45);
      if (clear > (best?.clear ?? 12)) { road = r.name; best = { x, y, z, yaw: Math.atan2(tx, tz), clear }; }
      if (clear >= 44) break;
    }
    this.lastRoad = road; return best;
  }

  private put(v: Vehicle, x: number, y: number, z: number, yaw: number, sp: number) {
    v.body.setTranslation({ x, y, z }, true);
    v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    v.body.setLinvel({ x: Math.sin(yaw) * sp, y: 0, z: Math.cos(yaw) * sp }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  private drop(v: Vehicle) { const g = this.game; if (g.vehicles.includes(v)) { g.traffic.release(v); g.removeVehicle(v); } }

  private place(why: string) {
    const g = this.game, G = g as any, pl = g.player;
    if (g.dead) return;
    leaveRide(G);
    if (G.parachute?.state && G.parachute.state !== 'none') return;
    if (this.startedAt) { this.cuts.unshift({ at: Math.round(g.time), why, km: +this.km.toFixed(2), s: Math.round(g.time - this.startedAt) }); if (this.cuts.length > 12) this.cuts.length = 12; }
    for (const e of this.extras) this.drop(e);
    this.extras.length = 0; this.cast = []; this.runner = this.runnerDriver = null;
    this.parkHelis();
    G.wanted?.clear?.();
    this.mode = PLAN[this.plan++ % PLAN.length];
    const at = (this.mode === 'open' ? this.openPlace() : null) ?? this.cityPlace();
    if (this.mode === 'open' && !RuralNav.offGrid(at.x, at.z)) this.mode = this.dark() ? 'chase' : 'city';
    // our own car is reused while it is sound; a car that belongs to somebody else is left where it stands
    let v = this.car && g.vehicles.includes(this.car) && !this.car.destroyed && this.car.health > 40 && this.plan % 3 && !this.scene ? this.car : null;
    const old = pl.vehicle;
    if (old && old !== v) { pl.exit(); g.bus.emit('playerExitVehicle', { vehicle: old }); }
    if (this.car && this.car !== v) this.drop(this.car);
    v ??= g.spawnVehicle(this.scene === 'heist' ? 'van' : KINDS[Math.floor(Math.random() * (this.scene ? 4 : KINDS.length))], new THREE.Vector3(at.x, at.y, at.z), at.yaw);
    this.car = v;
    v.health = 100;
    this.put(v, at.x, at.y, at.z, at.yaw, 13);
    if (pl.vehicle !== v) { G.traffic.release(v); pl.teleport(this.o.set(at.x + 3, at.y, at.z).clone()); pl.mesh.visible = true; pl.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v }); }
    v.input = { throttle: 1, steer: 0, handbrake: false };
    g.camYaw = at.yaw + Math.PI; g.camPitch = 0.2; G.lastMouseLook = -99;
    const dr = this.driver = new Driver(v);
    dr.cruise = 20; dr.aggression = 0.25;
    if (!dr.rural && !dr.offroad) { dr.setLane(2.2); this.newGoal(at.x, at.z); dr.goal = this.goal; }
    if (this.scene) { dr.express = true; this.company(at, dr, this.scene); }
    else if (this.mode === 'chase' || (dr.rural && this.opens++ % 2 === 0)) this.startChase(at, dr);
    this.km = 0; this.startedAt = g.time;
    this.stillT = this.flipT = this.wallT = this.slowT = this.crawlT = this.darkT = this.lostT = 0; this.limit = Infinity;
    this.ax = this.lx = at.x; this.az = this.lz = at.z;
  }

  /** a runner 26 m ahead and a police car on his tail behind us */
  private startChase(at: Place, dr: Driver) {
    const g = this.game, fx = Math.sin(at.yaw), fz = Math.cos(at.yaw);
    const road = dr.rural, i0 = dr.rIdx, dir = dr.rDir;
    const spawn = (kind: string, d: number, side: number) => {
      let x = at.x + fx * d - fz * side, z = at.z + fz * d + fx * side, y = 1, yaw = at.yaw;
      if (road) { // on the road's own line, not on ours: it bends and climbs
        const j = Math.max(0, Math.min(road.n - 1, i0 + dir * Math.round(d / 4))), tx = road.tx[j] * dir, tz = road.tz[j] * dir;
        x = road.x[j] - tz * road.laneOff; z = road.z[j] + tx * road.laneOff; y = road.y[j] + 1; yaw = Math.atan2(tx, tz);
      }
      const v = g.spawnVehicle(kind, new THREE.Vector3(x, y, z), yaw);
      this.put(v, x, y, z, yaw, 13);
      const q = g.traffic.adopt(v, 0.5); q.civilian = false; q.obeySignals = false; if (!q.rural) q.setLane(2.2 + side);
      this.extras.push(v);
      return q;
    };
    const rd = spawn(Math.random() < 0.5 ? 'muscle' : 'suv', 26, 0);
    rd.goal = road ? null : this.goal; this.runnerDriver = rd; this.runner = rd.car;
    const cop = spawn('police', road ? -12 : 9, 4.2);
    cop.car.siren = true; cop.cruise = 19; cop.goal = this.runner.position; // position is one live vector per car
    dr.goal = this.runner.position; dr.aggression = 0.45;
  }

  /** a helicopter the reel left in the air or on some roof goes back to its pad behind the cut */
  private parkHelis() {
    for (const c of (this.game as any).playerHeli?.crafts ?? []) {
      if (c.state !== 'parked' || Math.hypot(c.position.x - c.home.x, c.position.y - c.home.y, c.position.z - c.home.z) < 4) continue;
      this.put(c, c.home.x, c.home.y, c.home.z, c.homeYaw, 0);
      c.spool = 0; c.health = c.maxHealth; c.prevV.set(0, 0, 0);
    }
  }

  /** drive a car somebody else put the player into (a reel segment, a player who went idle at the wheel) */
  adopt(v: Vehicle) {
    this.runner = this.runnerDriver = null; this.mode = 'city';
    const dr = this.driver = new Driver(v);
    dr.cruise = 20; dr.aggression = 0.25;
    this.stillT = this.flipT = this.wallT = this.slowT = this.crawlT = 0; this.limit = Infinity;
    this.ax = this.lx = v.position.x; this.az = this.lz = v.position.z;
  }

  cancel() { if (this.pending) { this.pending = null; (this.game as any).showreel?.still?.release?.(); } }
  stop() { this.cancel(); this.driver = null; }

  debug() {
    void NR;
    return { mode: this.mode, km: +this.km.toFixed(2), car: this.car?.kind, chasing: !!this.runner, bad: this.bad.length, still: +this.stillT.toFixed(1), wall: this.wallT, limit: Number.isFinite(this.limit) ? Math.round(this.limit) : null, cuts: this.cuts, stalls: this.stalls };
  }
}
