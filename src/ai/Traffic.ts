import { KerbGuard } from './KerbGuard';
import { LevelGuard } from './LevelGuard';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { Driver } from './Driver';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { RuralNav, NR } from './RuralNav';
import { FAR, wrapVehicle, demote, promote, farEligible } from './FarCars';

/** District-flavoured vehicle mixes (keys of District: downtown=Crown Heights, midtown, neon=Neon Strip, docks=Rust Docks, suburbs=Palm Flats, beach). */
const MIX: Record<string, string[]> = {
  downtown: ['taxi', 'taxi', 'taxi', 'sedan', 'suv-luxury', 'suv-luxury', 'sports', 'sedan-sports', 'sedan', 'suv', 'bus'],
  midtown: ['sedan', 'sedan', 'suv', 'taxi', 'hatchback-sports', 'van', 'delivery', 'sedan', 'muscle', 'bus'],
  neon: ['sports', 'sports', 'muscle', 'sedan-sports', 'taxi', 'suv-luxury', 'hatchback-sports', 'taxi', 'muscle'],
  docks: ['truck', 'truck-flat', 'delivery', 'delivery-flat', 'van', 'garbage-truck', 'suv', 'sedan', 'truck'],
  suburbs: ['sedan', 'sedan', 'suv', 'hatchback-sports', 'sedan', 'suv', 'van', 'sedan', 'suv'],
  beach: ['sedan', 'suv', 'hatchback-sports', 'sports', 'muscle', 'taxi', 'sedan-sports'],
};
/** Speed personality by class. */
const SPEED: Record<string, number> = {
  bus: 0.7, truck: 0.68, 'truck-flat': 0.7, 'garbage-truck': 0.55, delivery: 0.75, 'delivery-flat': 0.75, van: 0.86, ambulance: 1.3, firetruck: 1.1,
  sports: 1.28, 'sedan-sports': 1.2, muscle: 1.15, 'hatchback-sports': 1.1, race: 1.35, taxi: 1.05, 'suv-luxury': 1.05,
};
const MAX_AI = 24;
/** Outskirts vehicle mixes by road kind (trucks / SUVs common; pickups are represented by flatbeds + SUVs). */
const RMIX: Record<string, string[]> = {
  highway: ['sedan', 'sedan', 'suv', 'truck', 'truck-flat', 'delivery', 'van', 'suv', 'sedan', 'suv-luxury', 'truck', 'delivery-flat'],
  road: ['sedan', 'suv', 'truck-flat', 'delivery-flat', 'van', 'sedan', 'suv', 'truck', 'suv'],
  mountain: ['sedan', 'suv', 'hatchback-sports', 'sports', 'suv', 'sedan', 'muscle'],
  street: ['sedan', 'suv', 'van', 'tractor', 'hatchback-sports', 'suv'],
};

export interface Spot { pos: THREE.Vector3; yaw: number; lane: number; dir: 1 | -1; horiz: boolean; line: number; along: number; }

/** Keeps a population of AI-driven cars alive around the player; despawns far ones. Time-of-day density, district mixes, reactions. */
export class Traffic implements System {
  drivers = new Map<Vehicle, Driver>();
  /** base population cap (scaled by time of day) */
  target = MAX_AI;
  /** abandoned (driver fled) cars; despawned when far / old */
  abandoned: { v: Vehicle; t: number }[] = [];
  private timer = 0;
  private emergT = 60 + Math.random() * 60;
  private emerg: { v: Vehicle; d: Driver; t: number; gx: number; gz: number }[] = [];
  private camDir = new THREE.Vector3();
  private time = 0;
  private farT = 0; private farTick = 0;
  /** far-car diet stats (see FarCars.ts) */
  farStats = { far: 0, total: 0, switches: 0 };
  farEnabled = true;
  /** idle feature cars standing in a lane go to the kerb (KerbGuard.ts) */
  kerb: KerbGuard;
  /** cars and buses that hang on something go back to a lane (LevelGuard.ts) */
  level: LevelGuard;

  constructor(private game: Game) {
    (game as any).trafficSys = this; this.kerb = new KerbGuard(game); this.level = new LevelGuard(game);
    (game as any).ruralNav = RuralNav.init(game.city);
    Driver.onHorn = (p) => game.bus.emit('horn', { position: p });
    const bus = game.bus;
    bus.on('shot', (e) => this.scare(e.from.x, e.from.z, 40, 0.28));
    bus.on('explosion', (e) => this.scare(e.position.x, e.position.z, Math.max(40, e.radius * 1.4), 0.4));
    bus.on('impact', (e) => {
      const pv = game.player.vehicle;
      if (!pv || !e.other) return;
      let ai: Vehicle | null = null;
      if (e.vehicle === pv) ai = e.other; else if (e.other === pv) ai = e.vehicle;
      if (!ai) return;
      const d = this.drivers.get(ai);
      if (!d || !d.civilian || d.hitCd > 0 || e.force < e.vehicle.spec.mass * 28) return;
      d.hitCd = 20;
      if (Math.random() < 0.5) d.rage(game.player.position, 12); else d.pullT = 9;
    });
  }

  /** Stop AI control of a car (e.g. player stole it). */
  release(v: Vehicle) {
    this.drivers.delete(v);
    if (v.driver === 'ai') v.driver = null;
  }

  /**
   * Vehicles other systems hand to adopt() (bus routes, sweepers, tow trucks, couriers...) are owned by that system, which
   * re-creates them whenever they vanish: they are never despawned for being far from the player (that made every fleet
   * rebuild its vehicles every few seconds - perf: ~150 car model builds a minute on the stream, median car life 0.24 s).
   * Everything else in `drivers` (own ambient traffic, cops / actors handed back with drivers.set) despawns as before.
   */
  private own = new WeakSet<Vehicle>();
  private foreign = new WeakSet<Vehicle>();
  private ownCount(): number { let n = 0; for (const v of this.drivers.keys()) if (!this.foreign.has(v)) n++; return n; }

  adopt(v: Vehicle, aggression = 0): Driver {
    if (!this.own.has(v)) this.foreign.add(v);
    const d = new Driver(v);
    d.aggression = aggression;
    d.obeySignals = true;
    d.civilian = true;
    v.driver = 'ai';
    v.input.handbrake = false;
    this.drivers.set(v, d);
    return d;
  }

  /** Panic civilians near a bang; some abandon their car. */
  private scare(x: number, z: number, r: number, fleeChance: number) {
    const r2 = r * r;
    for (const [v, d] of this.drivers) {
      if (!d.civilian || d.hold || v.destroyed) continue;
      const p = v.position, dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz > r2) continue;
      const fresh = d.panicT <= 0;
      d.panic(10);
      if (fresh && Math.random() < fleeChance) this.flee(v, d);
    }
  }

  private flee(v: Vehicle, d: Driver) {
    d.hold = true; d.civilian = false; d.obeySignals = false;
    this.drivers.delete(v);
    v.driver = null;
    this.abandoned.push({ v, t: this.time });
    this.game.bus.emit('driverFled', { vehicle: v, position: v.position.clone() });
  }

  fixedUpdate(dt: number) {
    Driver.stepId++;
    const vs = this.game.vehicles;
    this.farTick++;
    for (const [v, d] of this.drivers) {
      const fs = (v as any)._far;
      if (fs) { if ((this.farTick + fs.slot) & 3) continue; d.update(dt * 4, vs); } else d.update(dt, vs);
    }
    // abandoned cars sit with the handbrake on
    for (const a of this.abandoned) { a.v.input.throttle = 0; a.v.input.steer = 0; a.v.input.handbrake = true; }
  }

  /** Per-cop pursuit state for debugging (Wanted units + any non-civilian driver with a goal). */
  debugCops() {
    const g = this.game, out: any[] = [], seen = new Set<Vehicle>();
    const row = (kind: string, v: Vehicle, d: Driver) => {
      seen.add(v); const p = v.position, goal = d.goal;
      out.push({ kind, car: v.spec.name, pos: [Math.round(p.x), Math.round(p.z)], state: (v as any).__parked ? 'officers out / parked' : d.pursuit, reason: d.pReason,
        target: goal ? [Math.round(goal.x), Math.round(goal.z)] : null, laneTarget: [Math.round(d.pLpX), Math.round(d.pLpZ)], targetToLane_m: Math.round(d.pLd), distToTarget_m: Math.round(d.pGoalD),
        kmh: Math.round(v.speedKmh), noProgress_s: +d.pNoProg.toFixed(1), siren: v.siren, far: !!(v as any)._far });
    };
    for (const u of ((g as any).wanted?.units ?? []) as { car: Vehicle; driver: Driver }[]) row('wanted', u.car, u.driver);
    for (const [v, d] of this.drivers) if (!seen.has(v) && !d.civilian && d.goal) row('traffic', v, d);
    return out;
  }

  /** Far-car diet classification pass (4 Hz): demote far cars to the cheap follower, promote near ones with hysteresis. */
  private updateFar() {
    const g = this.game, cam = g.gfx.camera, cp = cam.position, pv = g.player.vehicle;
    cam.getWorldDirection(this.camDir);
    let budget = FAR.MAX_SWITCH, far = 0;
    for (const v of g.vehicles) {
      const vv = v as any;
      if (!vv._farWrapped) wrapVehicle(v, (q) => this.drivers.get(q));
      const d = this.drivers.get(v);
      const p = v.position, dist = Math.hypot(p.x - cp.x, p.y - cp.y, p.z - cp.z);
      const isFar = !!vv._far;
      if (!this.farEnabled || v === pv || !farEligible(v, d, this.abandoned.some((a) => a.v === v))) {
        if (isFar) { promote(v, d); this.farStats.switches++; }
        continue;
      }
      const seen = dist < 200 && this.inView(p, cam, 200);
      if (isFar) {
        if (dist < FAR.PROMOTE || (seen && dist < FAR.PROMOTE_VIEW)) { if (budget > 0 && (dist < 45 || this.level.makeRoom(v))) { budget--; promote(v, d); this.farStats.switches++; } else far++; } else far++;
      } else if (dist > FAR.DEMOTE && !seen && budget > 0 && !(vv._popped)) { budget--; demote(v, d); this.farStats.switches++; far++; }
    }
    this.farStats.far = far; this.farStats.total = g.vehicles.length;
  }

  /** Population target for the hour (busy 7-10 / 16-19, sparse 1-5). */
  private densityK(): number {
    const h = this.game.gfx.timeOfDay;
    if ((h >= 7 && h < 10) || (h >= 16 && h < 19)) return 1;
    if (h >= 1 && h < 5) return 0.28;
    if (h >= 22 || h < 1) return 0.5;
    if (h >= 5 && h < 7) return 0.55;
    return 0.75;
  }

  private seenBy = (p: THREE.Vector3) => this.inView(p, this.game.gfx.camera, 160);
  private inView(p: THREE.Vector3, cam: THREE.Camera, maxD: number): boolean {
    const dx = p.x - cam.position.x, dy = p.y - cam.position.y, dz = p.z - cam.position.z, d = Math.hypot(dx, dy, dz);
    if (d > maxD) return false;
    return (dx * this.camDir.x + dy * this.camDir.y + dz * this.camDir.z) / (d || 1) > 0.5;
  }

  /** Find a free lane spot `minD..maxD` m from the player, away from junctions and (if `hidden`) out of the camera's view. */
  pickSpot(minD: number, maxD: number, hidden = true): Spot | null {
    const g = this.game, pp = g.player.position, P = City.PITCH, E = City.EXTENT, cam = g.gfx.camera;
    if (hidden) cam.getWorldDirection(this.camDir);
    for (let tries = 0; tries < 8; tries++) {
      const horiz = Math.random() < 0.5;
      const line = City.snapRoad((horiz ? pp.z : pp.x) + (Math.random() - 0.5) * 420);
      const along = THREE.MathUtils.clamp((horiz ? pp.x : pp.z) + (Math.random() < 0.5 ? -1 : 1) * (minD + Math.random() * (maxD - minD)), -E + 20, E - 20);
      const frac = ((along / P) % 1 + 1) % 1;
      if (frac < 0.22 || frac > 0.78) continue;
      const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
      const lane = Math.random() < 0.5 ? 2.2 : 6.4;
      const pos = horiz ? new THREE.Vector3(along, 0.9, line + dir * lane) : new THREE.Vector3(line - dir * lane, 0.9, along);
      if (g.city.isWater(pos.x, pos.z)) continue;
      if (hidden && this.inView(pos, cam, 260)) continue;
      if (g.vehicles.some((v) => v.position.distanceTo(pos) < 14)) continue;
      const yaw = horiz ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : dir > 0 ? 0 : Math.PI;
      return { pos, yaw, lane, dir, horiz, line, along };
    }
    return null;
  }

  /** Spawn a driven vehicle of `kind` on a road (used by emergency services / ambient emergency). Returns null if no spot. */
  spawnOnRoad(kind: string, minD = 150, maxD = 260, aggression = 0): { v: Vehicle; d: Driver } | null {
    const s = this.pickSpot(minD, maxD, true);
    if (!s) return null;
    const v = this.game.spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sedan', s.pos, s.yaw);
    this.own.add(v);
    const d = this.adopt(v, aggression);
    d.setLane(s.lane);
    d.cruise = 11 + Math.random() * 4;
    const f = v.forward();
    v.body.setLinvel({ x: f.x * 9, y: 0, z: f.z * 9 }, true);
    return { v, d };
  }

  update(dt: number) {
    this.time += dt;
    this.farT -= dt;
    if (this.farT <= 0) { this.farT = 0.25; this.updateFar(); }
    this.timer -= dt;
    this.updateEmergency(dt);
    if (this.timer > 0) return;
    this.timer = 0.4;
    const g = this.game, pp = g.player.position;
    // Despawn far-away traffic.
    g.gfx.camera.getWorldDirection(this.camDir);
    this.kerb.update(this.time, this.seenBy);
    for (const [v, dr] of this.drivers) {
      if (this.level.check(v, dr, this.time) && v.position.distanceTo(pp) > 25 && !this.inView(v.position, g.gfx.camera, 500)) { if (this.foreign.has(v)) this.level.putBack(v, dr, this.seenBy); else { this.drivers.delete(v); g.removeVehicle(v); continue; } }
      // rural deadlock: blocked > 20 s and out of the player's view -> despawn
      if (dr.deadT > 20 && !this.inView(v.position, g.gfx.camera, 400)) { this.drivers.delete(v); g.removeVehicle(v); continue; }
      if (dr.idleT > (dr.rural ? 60 : 30) && (dr.rural || dr.fleet || !this.foreign.has(v)) && v.position.distanceTo(pp) > 40 && !this.inView(v.position, g.gfx.camera, 500)) { this.drivers.delete(v); g.removeVehicle(v); continue; } // long-idle, unseen: break gridlock
      if ((!this.foreign.has(v) && v.position.distanceTo(pp) > 330) || v.position.y < -5) { this.drivers.delete(v); g.removeVehicle(v); }
    }
    for (let i = this.abandoned.length - 1; i >= 0; i--) {
      const a = this.abandoned[i];
      if (!g.vehicles.includes(a.v)) { this.abandoned.splice(i, 1); continue; }
      if (this.time - a.t > 150 || a.v.position.distanceTo(pp) > 260) { if (a.v.driver === null) g.removeVehicle(a.v); this.abandoned.splice(i, 1); }
    }
    const cap = Math.min(MAX_AI, Math.round(this.target * this.densityK()));
    const nOwn = this.ownCount();
    if (nOwn >= cap) return;
    // budget shifts toward wherever the player is: 0 in the city, up to 90% on the outskirts
    const edge = Math.max(Math.abs(pp.x), Math.abs(pp.z)) - City.EXTENT, wk = Math.min(1, Math.max(0, (edge + 120) / 300));
    const ruralCap = Math.round(cap * wk * wk * (3 - 2 * wk) * 0.9);
    let nRural = 0;
    for (const [rv, d] of this.drivers) if (d.rural && !this.foreign.has(rv)) nRural++;
    if (ruralCap > 0 && nRural < ruralCap && this.spawnRural()) return;
    if (nOwn - nRural >= cap - ruralCap) return;
    const s = this.pickSpot(110, 260, true);
    if (!s || s.pos.distanceTo(pp) > 300) return;
    const mix = MIX[g.city.districtAt(s.pos.x, s.pos.z).key] ?? MIX.midtown;
    let kind = mix[Math.floor(Math.random() * mix.length)];
    if (!(kind in VEHICLE_SPECS)) kind = 'sedan';
    if (kind === 'bus') { let nb = 0; for (const [bv] of this.drivers) if (bv.kind === 'bus') nb++; if (nb >= 3) kind = 'sedan'; } // cap 3 buses alive
    const v = g.spawnVehicle(kind, s.pos, s.yaw);
    this.own.add(v);
    const sk = Math.random() < 0.06 ? 'angry' : '';
    const d = this.adopt(v, sk ? 0.5 : 0);
    d.setLane(s.lane);
    d.cruise = (10 + Math.random() * 5) * (SPEED[kind] ?? 1);
    if (kind === 'bus') d.setBusRoute(); // looped avenue route with kerb stops (see Driver.busTurn)
    const f = v.forward();
    v.body.setLinvel({ x: f.x * 9, y: 0, z: f.z * 9 }, true);
  }

  private stopCache: { x: number; z: number; road: number; idx: number }[] | null = null;
  /** Bus stops for the island route: Hotel Fortuna + Puerto Fortuna (harbour), snapped to the nearest rural road. */
  private islandStops() {
    if (this.stopCache) return this.stopCache;
    const nav = RuralNav.get(), out: { x: number; z: number; road: number; idx: number }[] = [];
    if (nav) for (const nm of ['Hotel Fortuna', 'Puerto Fortuna']) {
      const p = this.game.city.rural.pois.find((q) => q.name === nm);
      if (p && nav.nearest(p.x, p.z, 90)) out.push({ x: p.x, z: p.z, road: NR.road, idx: NR.idx });
    }
    return (this.stopCache = out);
  }

  /** Ambient traffic on an outskirts road around the player (highway busy, mountain sparse, dirt none). */
  private spawnRural(): boolean {
    const nav = RuralNav.get(), g = this.game, pp = g.player.position, cam = g.gfx.camera;
    if (!nav || !nav.randomNear(pp.x, pp.z, 120, 280)) return false;
    const r = nav.roads[NR.road], idx = NR.idx;
    if (idx < 8 || idx > r.n - 9) return false;
    const mix = RMIX[r.kind];
    if (!mix) return false;
    cam.getWorldDirection(this.camDir);
    const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    const off = r.kind === 'highway' && Math.random() < 0.5 ? r.laneOff2 : r.laneOff;
    const tx = r.tx[idx] * dir, tz = r.tz[idx] * dir;
    const pos = new THREE.Vector3(r.x[idx] - tz * off, r.y[idx] + 0.9, r.z[idx] + tx * off);
    if (this.inView(pos, cam, 260) || g.vehicles.some((v) => v.position.distanceTo(pos) < 16)) return false;
    let kind = mix[Math.floor(Math.random() * mix.length)], fac = 0.88 + Math.random() * 0.22, siren = false;
    const roll = Math.random();
    if (r.kind === 'highway' || r.kind === 'road') { if (roll < 0.07) { kind = 'sports'; fac = 1.18 + Math.random() * 0.15; } else if (roll < 0.1) { kind = 'police'; fac = 1.1; } }
    let stops: { x: number; z: number; road: number; idx: number }[] | null = null;
    if (r.name.startsWith('Fortuna') && roll > 0.8 && !!VEHICLE_SPECS.bus) { // island bus: Hotel Fortuna + the harbour
      let nb = 0; for (const [bv] of this.drivers) if (bv.kind === 'bus') nb++;
      stops = nb < 2 ? this.islandStops() : null;
      if (stops && stops.length) { kind = 'bus'; fac = 0.8; } else stops = null;
    }
    if (!(kind in VEHICLE_SPECS)) kind = 'sedan';
    const v = g.spawnVehicle(kind, pos, Math.atan2(tx, tz));
    this.own.add(v);
    const d = this.adopt(v, Math.random() < 0.05 ? 0.5 : 0);
    d.setRural(r, idx, dir, off);
    d.rFactor = fac;
    if (stops) d.stops = stops;
    d.cruise = 12;
    v.siren = siren;
    const sp0 = Math.min(r.speed * fac, v.spec.topSpeed * 0.8) * 0.8;
    v.body.setLinvel({ x: tx * sp0, y: 0, z: tz * sp0 }, true);
    return true;
  }

  /** Ambient ambulance / firetruck racing through on a call. */
  private updateEmergency(dt: number) {
    const g = this.game;
    this.emergT -= dt;
    if (this.emergT <= 0 && this.emerg.length < 1 && this.ownCount() < MAX_AI + 1) {
      this.emergT = 90 + Math.random() * 100;
      const r = this.spawnOnRoad(Math.random() < 0.65 ? 'ambulance' : 'firetruck', 170, 270, 0.5);
      if (r) {
        const { v, d } = r, pp = g.player.position;
        v.siren = true;
        d.obeySignals = false; d.civilian = false; d.cruise = 22;
        // call site: a point on the far side of the player
        const a = Math.random() * Math.PI * 2, E = City.EXTENT - 30;
        const gx = THREE.MathUtils.clamp(pp.x + Math.cos(a) * 280, -E, E), gz = THREE.MathUtils.clamp(pp.z + Math.sin(a) * 280, -E, E);
        d.goal = new THREE.Vector3(gx, 0, gz);
        this.emerg.push({ v, d, t: 0, gx, gz });
      }
    }
    for (let i = this.emerg.length - 1; i >= 0; i--) {
      const e = this.emerg[i];
      e.t += dt;
      const gone = !g.vehicles.includes(e.v) || e.v.destroyed;
      const p = gone ? null : e.v.position;
      const arrived = p && Math.hypot(p.x - e.gx, p.z - e.gz) < 34;
      if (gone || arrived || e.t > 90) {
        if (!gone) { e.v.siren = false; e.d.civilian = true; e.d.obeySignals = true; e.d.aggression = 0; e.d.goal = null; e.d.cruise = 13; }
        this.emerg.splice(i, 1);
      }
    }
  }
}
