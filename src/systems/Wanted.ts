import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { heatLimit, rookie } from '../core/Wallet';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { BURSTS, POLICE_V2, fireDirector, newTurn, type Turn } from '../ai/FireDirector';
import { clearLine, GETAWAY_V2, HIDE_V2, stowed, inView, newcomer, playerCaused, sightRange, STAR_TEXT } from '../ai/PoliceTactics';

interface Unit { car: Vehicle; driver: Driver; sees: boolean; fireCd: number; stuck: number; holdT?: number; ax?: number; az?: number; at?: number; losT?: number; turn?: Turn; }

/** top speed the patrol cars go for (m/s); seconds on one street at full speed until a car stands out and is phoned in; how fast heat drops in a hidden car */
const K_FAST = 40, K_RACE = 5, K_CALL = 5, K_COOL = 0.7, K_ASK = 16;
/** Units on the street per wanted level. */
const UNITS = [0, 1, 2, 4, 6, 8];
/** seconds between two stars from the third one on (killing officers does not wait) */
const STAR_S = 28;
/** one touch counts once in so many seconds: the physics reports a contact 60 times a second */
const TOUCH_COP_S = 4, TOUCH_CAR_S = 3;
/** search area round the last sighting, per star (same circle as PursuitTiers / SearchZone draw) */
const SEARCH_R = [0, 80, 120, 170, 230, 300];
const COP_KINDS = ['police', 'police', 'police', 'police', 'police', 'police'];

/**
 * Heat / wanted stars + police response. Crimes add heat; police units spawn, route to the player through the
 * road grid, then pursue directly and ram / shoot. Break line of sight long enough and the heat cools off.
 */
export class Wanted implements System {
  heat = 0;
  level = 0;
  units: Unit[] = [];
  /** seconds since any unit last saw the player */
  unseen = 0;
  /** true while stars are flashing (cops lost you; cooling down) */
  evading = false;
  bustTimer = 0;
  private pace = 0; private victimT = 0; // speed of the player's car before this step; until when hits are the other driver's fault
  private spawnCd = 0;
  /** where the police last saw the player: what every unit drives and walks to once they lost sight */
  lastKnown = new THREE.Vector3();
  /** seconds in reach of an officer (or boxed in) that make an arrest; FootCops adds to `cuffing` */
  bustNeed = 3.2;
  cuffing = 0;
  /** seconds an officer still talks before reaching for the cuffs (one star); refilled when the heat is gone */
  grace = -1; private grace0 = 0;
  /** somebody is arresting the player right now, and how far they are, 0..1 (the warning before the cuffs included): CombatFeel shows it, always */
  arresting = false; arrestK = 0;
  private toldAt = -99; private told = 0;
  /** the player attacked the police on purpose (shot, or hit them on foot; a bump with the car is none): lifts the beginner's limit until the heat is gone */
  private attacked = false; private firedAt = -99;
  private lost = false; private lostAt = -99; private glimpse = -99; private glimpse0 = -99; // just out of sight; somebody looking at them again since
  private known: Vehicle | null = null; private ride: Vehicle | null = null; /** the player changed cars out of sight: they still look for the old one */ disguised = false;
  /** holding one street at full speed for some seconds: seen from far off, by the helicopter too. A corner ends it */ racing = false; private raceT = 0; private callT = 0; private raceX = 0; private raceZ = 1;
  private upAt = -99; private copAt = -99; private carAt = -99; // last star gained, last touch counted (police, other cars)
  private from = new THREE.Vector3(); private to = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).wanted = this;
    game.bus.on('shot', (e) => { if (e.byPlayer) this.firedAt = game.time; });
    game.bus.on('crime', (e) => { if (e.kind === 'assaultCop' || e.kind === 'killCop') this.onPurpose(); if ((game as any).witnesses?.hold?.(e)) return; /* nobody from the police saw it: a witness has to call first */ this.crime(e.heat, e.kind === 'killCop'); if (POLICE_V2 && e.heat >= 5 && this.unseen > 0) this.lastKnown.copy(game.player.position); }); // a loud crime gives the place away
    game.bus.on('vehicleDestroyed', (e) => {
      const u = this.units.find((x) => x.car === e.vehicle);
      if (u && e.byPlayer !== false) { this.onPurpose(); this.crime(90, game.time - this.firedAt < 20); game.bus.emit('cash', { amount: 250, reason: 'cop car destroyed' }); }
    });
    game.bus.on('impact', (e) => {
      // somebody drove into a player who was standing (or creeping): not the player's fault, nor is the pushing that follows
      if (e.vehicle.driver === 'player' && e.other) { if (this.pace < 4 || game.time < this.victimT) { this.victimT = Math.max(this.victimT, game.time + (this.pace < 4 ? 1 : 0)); return; } }
      // Ramming a cop car is a crime.
      if (e.vehicle.driver === 'player' && e.other && e.other.kind === 'police' && e.force > e.vehicle.spec.mass * 60) {
        if (game.time - this.copAt < TOUCH_COP_S || !playerCaused(e.vehicle, e.other)) return; // ramming or boxing in the player is no crime of theirs
        this.copAt = game.time; this.crime(22);
      }
      // Reckless driving into civilian traffic.
      else if (e.vehicle.driver === 'player' && e.other && e.force > e.vehicle.spec.mass * 90 && e.other.kind !== 'police' && game.time - this.carAt >= TOUCH_CAR_S) { this.carAt = game.time; this.crime(this.level > 0 ? 6 : 12); }
    });
  }

  /**
   * A beginner, for exactly as long as heatLimit holds the stars at two (rookie: three jobs or 12 minutes): the police follow with sirens, stop short of the car and arrest whoever stands still.
   * No shots, no ramming. Over as soon as the player attacks them on purpose. Never on the stream page.
   */
  get gentle(): boolean { return !this.attacked && rookie(this.game); }

  private onPurpose() { if (!this.game.player.vehicle || this.game.time - this.firedAt < 3) this.attacked = true; }

  /** something the player did. From three stars on the next one comes STAR_S after the last at the earliest */
  private crime(h: number, now = false) {
    if (!now && h > 0 && this.level >= 3 && this.level < 5 && this.game.time - this.upAt < STAR_S) h = Math.max(0, Math.min(h, this.level * 100 + 19 - this.heat)); // star n begins at n * 100 - 80
    this.raise(h);
  }

  /** a witness phoned it in: police go to the place of the crime, not to where the player is now, and they look for a while before it cools down */
  phoned(h: number, x: number, z: number) {
    const fresh = this.level === 0;
    this.raise(Math.max(h, fresh ? 20 : 0));
    if (fresh || !this.tracking) { this.lastKnown.set(x, 0, z); this.unseen = 2; this.lost = true; this.lostAt = -99; }
    this.askedUntil = this.game.time + K_ASK;
  }
  private askedUntil = -99;

  /** for features and missions. Big steps (100 and more) and everything during a mission are meant as they are; small ones wait like a crime */
  addHeat(h: number) { if (h >= 100 || (this.game as any).missions?.run) this.raise(h); else this.crime(h); }

  private raise(h: number) {
    this.heat = Math.min(heatLimit(this.game, this.attacked), this.heat + h);
    if (h > 0) this.disguised = false; // somebody phones in the new car
    if (h > 0 || !POLICE_V2) this.unseen = Math.min(this.unseen, 4); // (dropping a star must not count as being seen)
    this.refreshLevel();
  }

  /** an officer, a car or the helicopter has eyes on the player */
  sight(): boolean {
    if (this.slipping) { // a glance in passing does not count yet: they must keep looking
      const t = this.game.time;
      if (t - this.glimpse > 0.35) this.glimpse0 = t;
      this.glimpse = t;
      if (t - this.glimpse0 < 0.8) return false;
    }
    this.unseen = 0; this.lost = false; this.evading = false; this.lastKnown.copy(this.game.player.position); if (this.game.player.vehicle) this.known = this.game.player.vehicle; this.disguised = false; return true;
  }
  /** the player broke the line of sight less than 5 s ago: only somebody in front of whom they really are finds them again */
  get slipping(): boolean { return HIDE_V2 && this.lost && this.game.time - this.lostAt < 5; }
  /** are they still looking at the player, or running on the last sighting? For 2 s they see which way you went */
  get tracking() { return this.unseen < 2; }

  clear() {
    this.heat = 0;
    this.refreshLevel();
    for (const u of this.units) this.standDown(u);
    this.units.length = 0;
  }

  private refreshLevel() {
    const lv = Math.min(5, Math.floor(this.heat / 100 + 0.8)); // first crime of ~20 heat gives 1 star
    const nl = this.heat <= 0 ? 0 : Math.max(1, lv);
    if (nl === 0) this.attacked = this.disguised = false;
    if (nl !== this.level) {
      const up = nl > this.level;
      if (this.level === 0) { this.unseen = 0; this.lost = this.evading = false; this.lastKnown.copy(this.game.player.position); } // the first star: it begins here, not where the last chase ended
      this.level = nl;
      if (up) this.upAt = this.game.time;
      this.game.bus.emit('wantedChanged', { level: nl });
      if (nl === 0) this.game.bus.emit('toast', { big: 'HEAT LOST', small: 'you got away' });
      else if (POLICE_V2) {
        if (up && (nl > this.told || this.game.time - this.toldAt > 45)) { this.told = nl; this.toldAt = this.game.time; this.game.bus.emit('toast', { big: '★'.repeat(nl), small: nl === 2 && this.gentle ? 'wanted: stop and they arrest you - or lose them' : STAR_TEXT[nl] }); }
      } else if (up && nl >= 3) this.game.bus.emit('toast', { big: `${'★'.repeat(nl)}`, small: nl >= 5 ? 'they want you dead' : 'the whole precinct is on you' });
    }
  }

  private standDown(u: Unit) {
    u.car.siren = false;
    u.driver.goal = null;
    u.driver.aggression = 0;
    u.driver.cruise = 12; u.driver.express = false;
    this.game.traffic.drivers.set(u.car, u.driver); // rejoins traffic, despawns naturally
  }

  private spawnUnit() {
    const g = this.game, me = g.player.position, P = City.PITCH, E = City.EXTENT;
    const pp = POLICE_V2 && !this.tracking ? this.lastKnown : me; // reinforcements go where the player was seen, not where they hide
    for (let tries = 0; tries < (POLICE_V2 ? 14 : 8); tries++) {
      const horiz = Math.random() < 0.5;
      const line = City.snapRoad((horiz ? pp.z : pp.x) + (Math.random() - 0.5) * 300);
      const along = THREE.MathUtils.clamp((horiz ? pp.x : pp.z) + (Math.random() < 0.5 ? -1 : 1) * (POLICE_V2 ? 95 + Math.random() * 130 : 130 + Math.random() * 90), -E + 20, E - 20);
      const frac = ((along / P) % 1 + 1) % 1;
      if (frac < 0.2 || frac > 0.8) continue;
      // face toward the player along this road
      const dir = (horiz ? pp.x : pp.z) > along ? 1 : -1;
      const pos = horiz ? new THREE.Vector3(along, 0.9, line + dir * 2.2) : new THREE.Vector3(line - dir * 2.2, 0.9, along);
      if (g.vehicles.some((v) => v.position.distanceTo(pos) < 12)) continue;
      if (GETAWAY_V2 && pos.distanceTo(me) < 120 && this.ahead(pos)) continue; // never close in front of a player on the run
      if (POLICE_V2 && (pos.distanceTo(me) < 80 || inView(g, pos.x, pos.y, pos.z))) continue; // round a corner or behind the camera, never out of thin air
      const yaw = horiz ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : dir > 0 ? 0 : Math.PI;
      const car = g.spawnVehicle(COP_KINDS[this.level] ?? 'police', pos, yaw);
      car.driver = 'ai';
      car.siren = true;
      const f = car.forward();
      car.body.setLinvel({ x: f.x * 14, y: 0, z: f.z * 14 }, true);
      const driver = new Driver(car);
      driver.lane = 2.2;
      driver.cruise = 24;
      driver.aggression = 0.3;
      this.units.push({ car, driver, sees: false, fireCd: 1 + Math.random(), stuck: 0 });
      return;
    }
  }

  private race(dt: number) {
    const v = this.game.player.vehicle; if (!v || Math.abs(v.speed) < 21) { this.raceT = Math.max(0, this.raceT - dt * 2); this.racing = this.racing && this.raceT > 0; return; }
    const f = v.forward(this.from), l = Math.hypot(f.x, f.z) || 1;
    if ((f.x * this.raceX + f.z * this.raceZ) / l < 0.85) { this.raceX = f.x / l; this.raceZ = f.z / l; this.raceT = Math.max(0, Math.min(K_CALL + 2, this.raceT) - 5); }
    this.raceT += dt; this.racing = this.raceT > K_RACE;
    const p = this.game.player.position, C = City.EXTENT + 13;
    if (this.raceT > K_CALL && this.level > 0 && this.unseen > 2 && (this.callT -= dt) <= 0 && Math.abs(p.x) < C && Math.abs(p.z) < C) { this.callT = 4; this.unseen = 2; this.lastKnown.copy(p); this.disguised = false; } // in the city people phone it in: where, not who sees them now
  }

  /** is this place in front of the moving player? */
  private ahead(pos: THREE.Vector3): boolean {
    const v = this.game.player.vehicle, p = this.game.player.position; if (!v || Math.abs(v.speed) < 3) return false;
    const f = v.forward(this.from); return f.x * (pos.x - p.x) + f.z * (pos.z - p.z) > 0;
  }

  /** Line of sight from a unit to the player (only static world blocks it). */
  private canSee(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const d = this.tmp.copy(to).sub(from);
    const len = d.length();
    if (len > 140) return false;
    if (len < 12) return true;
    d.multiplyScalar(1 / len);
    const ray = new RAPIER.Ray({ x: from.x, y: from.y + 1.0, z: from.z }, { x: d.x, y: d.y, z: d.z });
    const hit = this.game.world.castRay(ray, len, true, undefined, undefined, undefined, undefined, (c) => { const b = c.parent(); return !b || b.isFixed(); });
    return !hit;
  }

  /** does this car's crew see the player? In front of them or close by, in range for the light and the weather, nothing in between */
  private spots(u: Unit): boolean {
    const g = this.game, p = g.player, pp = p.position, c = u.car.position;
    const dx = pp.x - c.x, dz = pp.z - c.z, d = Math.hypot(dx, dz);
    if (d > sightRange(g, true) * (u.sees ? 1.25 : 1)) return false;
    if (!u.sees && (d > 18 || (this.slipping && d > 4))) { const f = u.car.forward(this.from); if ((f.x * dx + f.z * dz) / d < -0.1) return false; }
    const y = pp.y + (p.vehicle ? 0.6 : p.targetY + 0.25);
    return clearLine(g, c.x, c.y + 0.9, c.z, pp.x, y, pp.z);
  }

  /** a car's passenger takes a turn like everybody else (FireDirector): aim, short burst, pause */
  private carFire(u: Unit, d: number) {
    const g = this.game, p = g.player, c = u.car.position, fd = fireDirector(g);
    if (Math.abs(u.car.speed) > 32) return;
    u.turn ??= newTurn(true);
    if (fd.ask(u.turn, c.x, c.y + 1.0, c.z, BURSTS.car) !== 'shoot') return;
    const from = this.from.set(c.x, c.y + 0.9, c.z).clone(), hit = fd.roll(u.turn, d, 0.95), to = fd.aimAt(from, hit, this.to).clone();
    g.bus.emit('shot', { from, to, weapon: 'pistol', byPlayer: false, hit });
    if (!hit) return;
    if (p.vehicle) p.vehicle.health -= 2.2; else g.hurtPlayer(4 + this.level * 0.4, 'shot by police');
  }

  /**
   * An arrest needs an officer standing at the player (FootCops reports `cuffing`), or a car stopped nose to nose with theirs. It used to be
   * enough that a police car was within 9 m, also behind a wall. Moving breaks it; above two stars they shoot instead.
   */
  private arrest(dt: number, near: number) {
    const g = this.game, p = g.player, boxed = !!p.vehicle && near > 0 && Math.abs(p.vehicle.speed) < 1.5 && this.units.some((u) => u.sees && u.car.position.distanceToSquared(p.position) < 81);
    const soft = this.gentle, on = this.level > 0 && this.level <= 2 && !g.dead && (this.cuffing > 0 || boxed);
    if (this.level === 0) { this.grace = -1; this.grace0 = 0; }
    if (on && (soft || (!boxed && this.level === 1))) { // a beginner is always warned first, in the car too
      if (this.grace < 0) {
        this.grace = this.grace0 = newcomer(g) ? 6 : 1.8;
      }
      if (this.grace > 0) { this.grace = Math.max(0, this.grace - dt); this.cuffing = 0; this.arresting = true; this.arrestK = (this.grace0 - this.grace) / (this.grace0 + this.bustNeed); return; }
    }
    if (on) {
      this.bustTimer += dt * (this.cuffing > 1 ? 1.3 : 1);
      if (this.bustTimer > this.bustNeed) { this.bustTimer = 0; try { localStorage.setItem('hb.busted', '1'); } catch { /* private mode */ } g.bus.emit('playerDied', { cause: 'busted' }); }
    } else this.bustTimer = Math.max(0, this.bustTimer - dt * 2.5);
    this.arresting = on || this.bustTimer > 0.15; this.arrestK = ((soft || this.level === 1 ? this.grace0 : 0) + this.bustTimer) / ((soft || this.level === 1 ? this.grace0 : 0) + this.bustNeed);
    this.cuffing = 0;
  }

  fixedUpdate(dt: number) {
    const g = this.game, p = g.player, pp = p.position;
    const pv = p.vehicle;
    this.pace = pv ? Math.abs(pv.speed) : 0;
    const target = this.tmp2.copy((POLICE_V2 ? !this.tracking : this.evading) ? this.lastKnown : pp);
    for (const u of this.units) {
      const car = u.car;
      if (car.destroyed) continue;
      // officers got out (FootCops): the car stays put with its siren on
      if ((car as any).__parked) { car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true; continue; }
      const to = target.clone().sub(car.position); to.y = 0;
      const dist = to.length();
      // holding (ram stalled or Driver 'hold'): stop, lights on; officers get out and aim when the player is within 60 m
      if ((u.holdT ?? 0) > 0 || u.driver.pursuit === 'hold') {
        if ((u.holdT ?? 0) > 0) {
          u.holdT! -= dt;
          if (u.holdT! <= 0) { u.driver.pursuit = 'chase'; u.at = 0; u.ax = undefined; }
          car.input.throttle = car.speed > 1.5 ? -1 : 0; car.input.steer = 0; car.input.handbrake = Math.abs(car.speed) < 6;
        } else { u.driver.goal = target; u.driver.update(dt, g.vehicles); } // Driver-held: it re-evaluates and keeps the car stopped
        if (Math.abs(car.speed) < 2.2 && car.position.distanceTo(pp) < 60) (g as any).footCops?.deploy?.(car);
        continue;
      }
      if (u.sees && dist < 70 && !this.evading) {
        // Direct pursuit: lead the target and ram.
        const soft = this.gentle, lead = pv && !soft ? this.tmp3.set(pv.body.linvel().x, 0, pv.body.linvel().z).multiplyScalar(Math.min(1.2, dist / 30)) : this.tmp3.set(0, 0, 0);
        to.add(lead);
        const f = car.forward(); f.y = 0;
        const ang = Math.atan2(f.z * to.x - f.x * to.z, f.x * to.x + f.z * to.z);
        const sp = Math.abs(car.speed);
        let steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
        let throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1; // target behind: back up & swing round
        if (throttle < 0) steer = -steer;
        // on-foot target: don't flatten them at low stars, box them in instead
        if (!pv && this.level <= 2 && dist < 9) throttle = sp > 2 ? -1 : 0;
        if (soft) throttle = this.followGas(u, dist, ang);
        if (Math.abs(ang) > 0.6 && sp > 16 && throttle > 0) throttle = 0.1;
        car.input.throttle = throttle;
        car.input.steer = steer;
        car.input.handbrake = soft ? throttle === 0 && sp < 3 : Math.abs(ang) > 1.1 && sp > 12 && throttle > 0;
        u.driver.stuckTime = 0;
        // un-wedge
        if (sp < 0.8 && throttle > 0) u.stuck += dt; else u.stuck = Math.max(0, u.stuck - dt);
        if (u.stuck > 1.5) { car.input.throttle = -1; car.input.steer = -steer; if (u.stuck > 2.8) u.stuck = 0; }
        // ping-pong guard: barely moved over 8 s while not boxing the target in -> hold for 12 s
        if (u.ax === undefined) { u.ax = car.position.x; u.az = car.position.z; u.at = 0; }
        u.at! += dt;
        if (u.at! >= 8) {
          const moved = Math.hypot(car.position.x - u.ax, car.position.z - (u.az ?? 0)); u.ax = car.position.x; u.az = car.position.z; u.at = 0;
          if (moved < 15 && dist > 14) { u.holdT = 12; u.driver.pursuit = 'hold'; u.driver.pReason = 'ram stalled (no displacement)'; }
        }
      } else {
        u.driver.goal = target;
        u.driver.cruise = this.keepUp(17 + this.level * 1.5); u.driver.express = GETAWAY_V2 && this.tracking && !this.gentle; // nobody queues at a crossing in a chase
        u.driver.update(dt, g.vehicles);
        u.driver.snapIfLost?.();
      }
    }
  }
  /** while they see which way the player goes nobody dawdles: a car on a straight road does not simply drive off */
  keepUp(cruise: number): number { return GETAWAY_V2 && this.tracking && !this.gentle ? Math.max(cruise, Math.min(K_FAST, this.pace + 5)) : cruise; }

  /** gentle: gas for a car that follows and stops short, never into the player; the second car queues behind the first. A car they drive at just stops. */
  private followGas(u: Unit, dist: number, ang: number): number {
    const p = this.game.player, pp = p.position, c = u.car.position, sp = u.car.speed, v = p.vehicle?.body.linvel();
    let gap = p.vehicle ? (this.pace < 2.5 ? 6.5 : 10) : 8;
    for (const o of this.units) if (o !== u && o.sees && !o.car.destroyed && o.car.position.distanceToSquared(pp) < dist * dist) gap += 8;
    const room = dist - gap;
    if (Math.abs(ang) > 1.9 && dist < 25) return room > 4 && sp > -4 ? -0.5 : sp < -0.5 ? 1 : sp > 1 ? -1 : 0; // the player is behind: swing round, slowly
    const along = v ? (v.x * (pp.x - c.x) + v.z * (pp.z - c.z)) / Math.max(1, dist) : 0; // how fast they drive away from this car
    const want = Math.min(32, Math.max(0, along + (room > 0 ? Math.sqrt(8 * room) : room)));
    return sp < want - 0.5 ? Math.min(1, (want - sp) * 0.4) : sp > want + 0.5 && sp > 0.8 ? -1 : 0;
  }
  private tmp2 = new THREE.Vector3();
  private tmp3 = new THREE.Vector3();

  update(dt: number) {
    const g = this.game, p = g.player, pp = p.position;
    if (this.level === 0 && this.units.length === 0) { this.bustTimer = this.arrestK = 0; this.arresting = false; this.grace = -1; this.grace0 = 0; this.ride = this.known = p.vehicle; this.disguised = this.racing = false; this.raceT = 0; return; }

    if (GETAWAY_V2 && !this.gentle) this.race(dt); else this.racing = false;
    if (p.vehicle !== this.ride) { this.ride = p.vehicle; this.disguised = GETAWAY_V2 && !!p.vehicle && p.vehicle !== this.known && this.level > 0 && this.unseen > 1; }
    // --- visibility & cooldown
    let anySee = false, near = 0;
    for (const u of this.units) {
      if (u.car.destroyed) { u.sees = false; continue; }
      if (POLICE_V2) { u.losT = (u.losT ?? 0) - dt; if (u.losT <= 0) { u.losT = 0.1 + Math.random() * 0.06; u.sees = this.spots(u); } }
      else u.sees = this.canSee(u.car.position, pp);
      if (u.sees) anySee = true;
      if (u.car.position.distanceTo(pp) < 9) near++;
    }
    if (POLICE_V2) { if (!anySee || !this.sight()) { this.unseen += dt; if (!this.lost && this.unseen > 0.4) { this.lost = true; this.lostAt = g.time; } if (this.tracking) this.lastKnown.copy(pp); } }
    else if (anySee) { this.unseen = 0; this.lastKnown.copy(pp); if (this.evading) this.evading = false; }
    else this.unseen += dt;
    this.evading = this.level > 0 && this.unseen > 6;
    if (this.level > 0) {
      // Heat decays slowly when unseen; fast once they've fully lost you.
      // out of the area they search it cools fast; hiding inside it works too, but slowly and with officers walking about
      const inside = POLICE_V2 && !this.disguised && Math.hypot(pp.x - this.lastKnown.x, pp.z - this.lastKnown.z) < SEARCH_R[this.level];
      if (this.unseen > 6 && g.time > this.askedUntil) this.heat -= dt * (9 + this.level * 2.5) * (inside ? (p.crouch && p.moveSpeed < 0.5 ? 0.54 : stowed(g) ? K_COOL : 0.4) : 1); // sitting tight in a dark corner is a plan too
      if (this.units.length === 0 && this.unseen > 3 && g.time > this.askedUntil) this.heat -= dt * 4;
      if (this.heat <= 0) { this.heat = 0; }
      this.refreshLevel();
    }

    // --- population
    this.units = this.units.filter((u) => {
      const far = u.car.position.distanceTo(pp) > 380;
      if (u.car.destroyed || far || !g.vehicles.includes(u.car)) { if (far && !u.car.destroyed) g.removeVehicle(u.car); return false; }
      return true;
    });
    const want = UNITS[this.level];
    this.spawnCd -= dt;
    if (this.units.length < want && this.spawnCd <= 0) { const n0 = this.units.length; this.spawnUnit(); this.spawnCd = POLICE_V2 && this.units.length === n0 ? 0.4 : 2.2 - this.level * 0.25; }
    if (this.level === 0) { for (const u of this.units) this.standDown(u); this.units.length = 0; }

    // --- cops open fire at 2+ stars
    if (this.level >= 2 && (g as any).policeFire !== false && !this.gentle) {
      for (const u of this.units) {
        if (!u.sees || u.car.destroyed) continue;
        const d = u.car.position.distanceTo(pp);
        if (POLICE_V2) { if (!(u.car as any).__parked && d < 50) this.carFire(u, d); continue; } // an empty car does not shoot
        u.fireCd -= dt;
        if (u.fireCd > 0 || d > 55) continue;
        u.fireCd = Math.max(0.25, 1.1 - this.level * 0.15) * (0.7 + Math.random() * 0.6);
        const from = u.car.position.clone().add(new THREE.Vector3(0, 1.1, 0));
        const acc = THREE.MathUtils.clamp(0.42 - d * 0.005 + this.level * 0.03, 0.08, 0.5) * (p.vehicle ? 1 : 0.7);
        const hit = Math.random() < acc;
        const to = pp.clone().add(new THREE.Vector3((Math.random() - 0.5) * (hit ? 0.4 : 5), 0.9 + (Math.random() - 0.5) * (hit ? 0.4 : 3), (Math.random() - 0.5) * (hit ? 0.4 : 5)));
        g.bus.emit('shot', { from, to, weapon: 'pistol', byPlayer: false, hit });
        if (hit) {
          if (p.vehicle) p.vehicle.health -= 2.2;
          else g.hurtPlayer(7 + this.level, 'shot by police');
        }
      }
    }

    // --- busted: boxed in on foot or stopped car at low stars
    if (POLICE_V2) { this.arrest(dt, near); }
    else {
    const slow = p.vehicle ? Math.abs(p.vehicle.speed) < 1.5 : p.moveSpeed < 0.5;
    if (this.level > 0 && this.level <= 2 && near > 0 && slow && !g.dead) {
      this.bustTimer += dt;
      if (this.bustTimer > 3.2) { this.bustTimer = 0; g.bus.emit('playerDied', { cause: 'busted' }); }
    } else this.bustTimer = Math.max(0, this.bustTimer - dt * 2);
    this.arresting = this.bustTimer > 0.15; this.arrestK = this.bustTimer / 3.2;
    }

    // minimap blips
    for (const u of this.units) g.frameBlips.push({ x: u.car.position.x, z: u.car.position.z, color: Math.floor(g.time * 4) % 2 ? '#ff3344' : '#3377ff' });
  }
}
