import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { PAY } from './Bank';

const DURATION = 90;
const TICK_EVERY = 10;
const LOS_DIST = 25;
const LOS_TIME = 3;
const BOX_SPEED = 5;
const BOX_TIME = 4;
const REOFFER_CD = 20;
const SHOW_X = 82, SHOW_Z = 82;
const OFFER_S = 12;
const COOLDOWN_S = 180;

/**
 * S874 Pursuit Payday: at 2+ stars, driving, take the payday offer and outrun
 * the radio for 90 seconds. Every 10 s adds PAY.petty to the pending bank,
 * breaking line of sight (no cop within 25 m for 3 s) adds another PAY.petty
 * and sheds heat, surviving all 90 s adds PAY.gig. Getting boxed in pays half
 * the bank. PursuitTiers has no public spawn API (it only steers
 * game.wanted.units), so this spawns its own police cars and steers them with
 * Driver, topping up to the wanted level's count.
 */
export class PursuitPayday implements System {
  private disposed = false;
  private active = false;
  private elapsed = 0;
  private banked = 0;
  private nextTick = TICK_EVERY;
  private unseenT = 0;
  private losArmed = true;
  private boxedT = 0;
  private cooldown = 0;
  private respawnCd = 0;
  private prevLevel: number | null = null;
  private offerUntil = 0;
  private nextOfferAt = 0;
  private wantCars = 2;
  private best = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SHOW_X, z: SHOW_Z, color: '#ffd23f', size: 10 };
  private cars: { car: Vehicle; driver: Driver }[] = [];
  private fwd = new THREE.Vector3();
  private scratch = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).pursuitPayday = this;
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(0, 'BUSTED', 'the haul goes with you'); });
  }

  busy(): boolean { return this.active; }

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-pursuit-payday') ?? '{}').best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-pursuit-payday', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private eligible(): boolean {
    return !this.active && !this.game.dead && this.cooldown <= 0
      && !!this.game.player.vehicle && (this.game.wanted?.level ?? 0) >= 2;
  }

  private start() {
    if (!this.eligible()) return;
    const level = Math.max(2, this.game.wanted.level);
    this.wantCars = Math.min(4, Math.max(2, level)); // 2 stars: 2, 3: 3, 4+: 4
    this.active = true;
    this.elapsed = 0; this.banked = 0; this.nextTick = TICK_EVERY;
    this.unseenT = 0; this.losArmed = true; this.boxedT = 0; this.respawnCd = 0;
    this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S;
    // PursuitTiers (if streamed in) already steers game.wanted.units; count those
    // toward the pursuit and top up with our own cars only as needed.
    const existing = (this.game.wanted as any)?.units?.filter((u: any) => u?.car && !u.car.destroyed).length ?? 0;
    const toSpawn = Math.max(0, this.wantCars - existing);
    for (let i = 0; i < toSpawn; i++) this.spawnCop();
    this.game.bus.emit('mission', { kind: 'start', id: 'pursuit-payday', text: 'Pursuit Payday - survive 90 seconds' });
    this.game.hud.toast('PURSUIT PAYDAY', '90 seconds. Keep moving, break their sight.');
    (this.game as any).music?.setMood?.('chase');
  }

  private spawnCop() {
    const g = this.game, pp = g.player.position, P = City.PITCH, E = City.EXTENT;
    for (let tries = 0; tries < 8; tries++) {
      const horiz = Math.random() < 0.5;
      const line = City.snapRoad((horiz ? pp.z : pp.x) + (Math.random() - 0.5) * 200);
      const along = THREE.MathUtils.clamp((horiz ? pp.x : pp.z) + (Math.random() < 0.5 ? -1 : 1) * (110 + Math.random() * 80), -E + 20, E - 20);
      const frac = ((along / P) % 1 + 1) % 1;
      if (frac < 0.2 || frac > 0.8) continue;
      const dir = (horiz ? pp.x : pp.z) > along ? 1 : -1;
      const pos = horiz ? new THREE.Vector3(along, 0.9, line + dir * 2.2) : new THREE.Vector3(line - dir * 2.2, 0.9, along);
      if (g.vehicles.some((v) => v.position.distanceTo(pos) < 12)) continue;
      const yaw = horiz ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : dir > 0 ? 0 : Math.PI;
      const car = g.spawnVehicle('police', pos, yaw);
      car.driver = 'ai';
      car.siren = true;
      try { const f = car.forward(); car.body.setLinvel({ x: f.x * 14, y: 0, z: f.z * 14 }, true); } catch { /* body not ready */ }
      const driver = new Driver(car);
      driver.lane = 2.2;
      driver.cruise = 24 + Math.max(0, this.game.wanted?.level - 2) * 2;
      driver.aggression = 0.3;
      this.cars.push({ car, driver });
      return;
    }
  }

  private steerDirect(car: Vehicle, tx: number, tz: number, throttle: number) {
    const f = car.forward(this.fwd); f.y = 0;
    const dx = tx - car.position.x, dz = tz - car.position.z;
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const sp = Math.abs(car.speed);
    let th = throttle;
    if (Math.abs(ang) > 1.9 && Math.hypot(dx, dz) < 25 && th > 0) th = -0.7;
    car.input.throttle = th;
    car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1) * (th < 0 ? -1 : 1);
    car.input.handbrake = Math.abs(ang) > 1.1 && sp > 12 && th > 0;
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const pp = this.game.player.position;
    for (const { car, driver } of this.cars) {
      if (car.destroyed || (car as any).__parked) continue;
      const dist = Math.hypot(car.position.x - pp.x, car.position.z - pp.z);
      if (dist < 70) this.steerDirect(car, pp.x, pp.z, 1);
      else { driver.goal = this.scratch.set(pp.x, 0, pp.z); driver.cruise = 24; driver.update(dt, this.game.vehicles); driver.snapIfLost?.(); }
    }
  }

  private nearestCopDist(pp: THREE.Vector3): number {
    let best = Infinity;
    for (const { car } of this.cars) if (!car.destroyed) best = Math.min(best, Math.hypot(car.position.x - pp.x, car.position.z - pp.z));
    const units = (this.game.wanted as any)?.units as { car: Vehicle }[] | undefined;
    if (units) for (const u of units) if (u?.car && !u.car.destroyed) best = Math.min(best, Math.hypot(u.car.position.x - pp.x, u.car.position.z - pp.z));
    return best;
  }

  private nearestCopPos(pp: THREE.Vector3): { x: number; z: number } | null {
    let best = Infinity, bx = pp.x, bz = pp.z;
    const consider = (car: Vehicle) => { const d = Math.hypot(car.position.x - pp.x, car.position.z - pp.z); if (d < best) { best = d; bx = car.position.x; bz = car.position.z; } };
    for (const { car } of this.cars) if (!car.destroyed) consider(car);
    const units = (this.game.wanted as any)?.units as { car: Vehicle }[] | undefined;
    if (units) for (const u of units) if (u?.car && !u.car.destroyed) consider(u.car);
    return best === Infinity ? null : { x: bx, z: bz };
  }

  private endRun(payout: number, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    if (payout > 0) {
      this.game.bus.emit('cash', { amount: payout, reason: 'pursuit payday' });
      if (payout > this.best) { this.best = payout; this.save(); }
    }
    this.game.bus.emit('mission', { kind: payout > 0 ? 'pass' : 'fail', id: 'pursuit-payday' });
    this.game.hud.toast(big, small);
    (this.game as any).music?.setMood?.('drive');
    this.setHud('');
    this.cooldown = REOFFER_CD;
  }

  private clearCars() {
    for (const { car, driver } of this.cars) {
      if (car.destroyed || this.game.player.vehicle === car) { driver.goal = null; continue; }
      if (this.game.vehicles.includes(car)) this.game.removeVehicle(car);
    }
    this.cars.length = 0;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const g = this.game;
    if (!this.active) {
      const lv = g.wanted?.level ?? 0;
      if ((this.prevLevel === null || lv > this.prevLevel) && lv >= 2 && g.time >= this.nextOfferAt) this.offerUntil = g.time + OFFER_S;
      this.prevLevel = lv;
      if (this.offerUntil > 0 && g.time > this.offerUntil) { this.offerUntil = 0; this.nextOfferAt = g.time + COOLDOWN_S; }
      if (this.eligible() && this.offerUntil > 0) {
        const p = g.player.position;
        (g as any).interact?.offer({
          id: 'pursuit-payday', x: p.x, y: 1, z: p.z, r: 6, priority: 1, vehicleOk: true,
          label: 'Pursuit Payday - outrun the radio for 90s',
          act: () => this.start(),
        });
      }
      return;
    }
    const pv = g.player.vehicle;
    if (g.dead) { this.endRun(0, 'BUSTED', 'the haul goes with you'); return; }
    if (!pv) { this.endRun(this.banked, 'PAYDAY BANKED', `banked ${this.banked} dollars on foot`); return; }

    this.elapsed += dt;
    const pp = g.player.position;

    // Survival ticks.
    if (this.elapsed >= this.nextTick && this.elapsed < DURATION) {
      this.banked += PAY.petty;
      this.nextTick += TICK_EVERY;
      g.hud.toast('SURVIVED', `+${PAY.petty} dollars banked (${Math.floor(this.elapsed)}s)`);
    }

    // Line-of-sight break: no cop within 25 m for 3 s.
    if (this.nearestCopDist(pp) > LOS_DIST) {
      this.unseenT += dt;
      if (this.unseenT >= LOS_TIME && this.losArmed) {
        this.losArmed = false;
        this.unseenT = 0;
        this.banked += PAY.petty;
        g.wanted?.addHeat(-50);
        g.hud.toast('BROKE LINE OF SIGHT', `+${PAY.petty} dollars banked, heat dropping`);
        (g as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(pp.x, 1, pp.z) });
      }
    } else { this.unseenT = 0; this.losArmed = true; }

    // Boxed in: too slow for too long.
    if (Math.abs(pv.speed) < BOX_SPEED) {
      this.boxedT += dt;
      if (this.boxedT >= BOX_TIME) {
        const half = Math.floor(this.banked / 2);
        this.endRun(half, 'BOXED IN', `payout cut in half: ${half} dollars`);
        return;
      }
    } else this.boxedT = 0;

    // Replace wrecked cars so the pursuit stays pressured (max wantCars live).
    this.cars = this.cars.filter(({ car }) => !car.destroyed && g.vehicles.includes(car));
    this.respawnCd -= dt;
    if (this.cars.length < this.wantCars && this.respawnCd <= 0) { this.spawnCop(); this.respawnCd = 3; }

    // One blip: nearest cop car.
    const np = this.nearestCopPos(pp);
    if (np) { this.blip.x = np.x; this.blip.z = np.z; this.blip.color = Math.floor(g.time * 4) % 2 ? '#ff3344' : '#3377ff'; g.frameBlips.push(this.blip); }

    const left = Math.max(0, DURATION - this.elapsed);
    const los = this.unseenT > 0 ? ` · LOSING THEM ${this.unseenT.toFixed(1)}s` : '';
    this.setHud(`PURSUIT PAYDAY  ${Math.floor(this.elapsed)}s / ${DURATION}s · BANKED ${this.banked} dollars · NEXT TICK IN ${Math.max(0, Math.ceil(this.nextTick - this.elapsed))}s · ${left}s LEFT${los}`);

    if (this.elapsed >= DURATION) {
      this.banked += PAY.gig;
      this.endRun(this.banked, 'FULL PAYDAY', `90 seconds clean: ${this.banked} dollars banked`);
    }
  }

  debug() {
    return { active: this.active, visible: !!this.hud && this.hud.style.display !== 'none', elapsed: this.elapsed, banked: this.banked, cars: this.cars.length, wantCars: this.wantCars, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.clearCars();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pursuitPayday;
  }
}
