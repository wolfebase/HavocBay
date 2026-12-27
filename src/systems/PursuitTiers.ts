import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { POLICE_V2 } from '../ai/FireDirector';
import { GETAWAY_V2 } from '../ai/PoliceTactics';
import { ChaseTips } from './ChaseTips';
import { IS_PLAY } from '../ui/play/mode';

/** Search-zone radius (m) and unseen-outside escape time (s), indexed by wanted level. */
const RADIUS = [0, 80, 120, 170, 230, 300];
const ESCAPE = [0, 8, 12, 18, 25, 35];
type WantedUnit = { car: Vehicle; driver: Driver; sees: boolean; holdT?: number };

/**
 * W2 - Search Zones and Pursuit Roles. Runs after Wanted (registered later, so its
 * fixedUpdate follows Wanted's): Wanted still spawns units, senses the player and
 * drives chasers; this layer re-steers cutter / blocker / watcher units and, when
 * nobody can see the player, steers every unit to search inside a last-known
 * circle. Leaving the circle unseen for the level's escape time slips the net.
 */
export class PursuitTiers implements System {
  private lastKnown = new THREE.Vector3();
  private scratch = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private vel = new THREE.Vector3();
  private escapeT = 0;
  /** Lie Low (W4) sets this to 2 while the player hides unseen; the escape timer runs that much faster. */
  timerScale = 1;
  private armed = false;
  /** the circle they search in, one for every map (small map, big map) and for the line under the stars: `on` = it is drawn, `out` = the player has left it */
  readonly circle = { on: false, x: 0, z: 0, r: 0, out: false };
  private hudT = 0;
  private tips: ChaseTips;
  private chip: HTMLElement | null = null;
  private chipSig = '';
  private roles = { chase: 0, cut: 0, block: 0, watch: 0 };

  constructor(private game: Game) {
    (game as any).pursuit = this;
    this.tips = new ChaseTips(game);
    game.bus.on('wantedChanged', () => {
      this.lastKnown.copy(game.player.position);
      this.escapeT = 0;
      this.armed = true;
    });
    try {
      const host = document.getElementById('hud-tr');
      const d = document.createElement('div');
      d.id = 'pursuit-roles';
      d.style.cssText = 'font:700 11px/1.4 system-ui,sans-serif;letter-spacing:1px;color:#9fd0ff;display:none;text-shadow:0 1px 3px #000' + (IS_PLAY ? ';padding:2px 8px;border-radius:8px;background:rgba(10,14,19,.66)' : '');
      if (host) host.appendChild(d);
      else { d.style.cssText += ';position:fixed;top:84px;right:18px;z-index:30'; document.body.appendChild(d); }
      this.chip = d;
    } catch { this.chip = null; }
  }

  private wanted() { return (this.game as any).wanted as { level: number; units: WantedUnit[]; tracking?: boolean; lastKnown?: THREE.Vector3; unseen?: number; evading?: boolean; heat?: number } | undefined; }

  private playerVel(out: THREE.Vector3): void {
    const p = this.game.player;
    const v = p.vehicle;
    if (v) { const lv = v.body.linvel(); out.set(lv.x, 0, lv.z); }
    else out.set(p.velocity.x, 0, p.velocity.z);
  }

  /** Steer a car directly at (tx, tz) with Wanted's pursuit steering feel. */
  private steerDirect(car: Vehicle, tx: number, tz: number, throttle: number): void {
    const f = car.forward(); f.y = 0;
    const dx = tx - car.position.x, dz = tz - car.position.z;
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const sp = Math.abs(car.speed);
    let th = throttle;
    if (Math.abs(ang) > 1.9 && Math.hypot(dx, dz) < 25 && th > 0) th = -0.7;
    car.input.throttle = th;
    car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1) * (th < 0 ? -1 : 1);
    car.input.handbrake = Math.abs(ang) > 1.1 && sp > 12 && th > 0;
  }

  /** Road-follow a unit to (tx, tz) through its Driver (replaces Wanted's goal for this tick). */
  private useDriver(driver: Driver, dt: number, tx: number, tz: number, cruise: number): void {
    driver.goal = this.scratch.set(tx, 0, tz);
    driver.cruise = (this.game as any).wanted?.keepUp?.(cruise) ?? cruise;
    driver.update(dt, this.game.vehicles);
    driver.snapIfLost?.();
  }

  /** Deterministic pseudo-random point inside the search circle, re-picked every 3 s. */
  private searchPoint(i: number, radius: number): void {
    const slot = Math.floor(this.game.time / (POLICE_V2 ? 9 : 3) + i * 0.37);
    const ang = i * 2.399963 + slot * 1.618034;
    const fr = Math.abs(Math.sin(i * 12.9898 + slot * 78.233) * 43758.5453) % 1;
    const r = radius * (0.35 + 0.45 * fr);
    this.scratch.set(this.lastKnown.x + Math.cos(ang) * r, 0, this.lastKnown.z + Math.sin(ang) * r);
  }

  fixedUpdate(dt: number): void {
    const w = this.wanted();
    if (!w || w.level <= 0 || w.units.length === 0) return;
    const g = this.game, blind = POLICE_V2 && w.tracking === false;
    // out of sight they work from the last sighting, not from where the player really is
    if (POLICE_V2 && w.lastKnown) this.lastKnown.copy(w.lastKnown);
    const pp = blind ? this.lastKnown : g.player.position;
    this.playerVel(this.vel);
    if (blind) this.vel.set(0, 0, 0);
    const hasVel = Math.hypot(this.vel.x, this.vel.z) > 1;
    if (g.player.vehicle) g.player.vehicle.forward(this.fwd);
    else if (hasVel) this.fwd.copy(this.vel).normalize();
    else this.fwd.set(0, 0, 1);
    const pf = this.fwd;
    const radius = RADIUS[Math.min(5, w.level)] || 80;

    for (let i = 0; i < w.units.length; i++) {
      const u = w.units[i];
      if (!u || u.car.destroyed || (u.car as any).__parked || (u.holdT ?? 0) > 0 || u.driver.pursuit === 'hold') continue;
      const car = u.car, role = i % 4;
      if (blind) { // everybody searches: spread over the circle, closest first
        this.searchPoint(i, radius * 0.7);
        if ((this.scratch.x - car.position.x) ** 2 + (this.scratch.z - car.position.z) ** 2 < 100) { car.input.throttle = car.speed > 3 ? -0.5 : 0; car.input.steer = 0; }
        else this.useDriver(u.driver, dt, this.scratch.x, this.scratch.z, 13 + w.level);
        continue;
      }
      if ((w as any).gentle) continue; // a beginner's first job: nobody cuts them off, Wanted's following is all
      const dist = Math.hypot(car.position.x - pp.x, car.position.z - pp.z);
      if (role === 0) { // chaser: Wanted's behaviour, but search the zone when unseen
        if (!u.sees) { this.searchPoint(i, radius); this.useDriver(u.driver, dt, this.scratch.x, this.scratch.z, 17 + w.level * 1.5); }
        continue;
      }
      if (role === 1) { // cutter: aim at where the player will be in 4 s
        const ix = pp.x + this.vel.x * 4, iz = pp.z + this.vel.z * 4;
        if (u.sees && dist < 70) this.steerDirect(car, ix, iz, 1);
        else this.useDriver(u.driver, dt, ix, iz, 20 + w.level * 2);
        continue;
      }
      if (role === 2) { // blocker: park on the next grid crossing ahead of the player
        const cx = Math.round((pp.x + pf.x * 70) / City.PITCH) * City.PITCH;
        const cz = Math.round((pp.z + pf.z * 70) / City.PITCH) * City.PITCH;
        const dCross = Math.hypot(car.position.x - cx, car.position.z - cz);
        if (dCross < 6 && Math.abs(car.speed) < 2) {
          car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true;
        } else if (u.sees && dist < 70) this.steerDirect(car, cx, cz, 1);
        else this.useDriver(u.driver, dt, cx, cz, 17 + w.level * 1.5);
        continue;
      }
      // watcher: keep 60-90 m away, facing the player, never ram
      if (u.sees) {
        if (dist < 55) this.steerDirect(car, pp.x, pp.z, -1);
        else if (dist > 85) this.steerDirect(car, pp.x, pp.z, 1);
        else { car.input.throttle = 0; car.input.handbrake = false; const f = car.forward(); f.y = 0; const ang = Math.atan2(f.z * (pp.x - car.position.x) - f.x * (pp.z - car.position.z), f.x * (pp.x - car.position.x) + f.z * (pp.z - car.position.z)); car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1); }
      } else {
        const ang = i * 2.399963 + Math.PI / 4;
        this.useDriver(u.driver, dt, this.lastKnown.x + Math.cos(ang) * 70, this.lastKnown.z + Math.sin(ang) * 70, 15 + w.level);
      }
    }
  }

  update(dt: number): void {
    const w = this.wanted();
    const level = w?.level ?? 0;
    if (GETAWAY_V2) this.tips.update(dt);
    if (level <= 0 || !w || w.units.length === 0) {
      this.escapeT = 0; this.armed = this.circle.on = false;
      if (this.chip && this.chip.style.display !== 'none') this.chip.style.display = 'none';
      this.roles = { chase: 0, cut: 0, block: 0, watch: 0 };
      return;
    }
    const pp = this.game.player.position;
    let anySees = false;
    this.roles = { chase: 0, cut: 0, block: 0, watch: 0 };
    for (let i = 0; i < w.units.length; i++) {
      const u = w.units[i];
      if (!u || u.car.destroyed) continue;
      if (u.sees) anySees = true;
      const r = i % 4;
      if (r === 0) this.roles.chase++; else if (r === 1) this.roles.cut++; else if (r === 2) this.roles.block++; else this.roles.watch++;
    }
    if (POLICE_V2 && w.unseen !== undefined) anySees = w.unseen < 2; // officers on foot and the helicopter count too
    if (anySees) { this.lastKnown.copy(pp); this.escapeT = 0; this.circle.on = false; }
    else {
      const radius = RADIUS[Math.min(5, level)] || 80;
      if (!this.armed) { this.lastKnown.copy(pp); this.armed = true; }
      // Search zone: big translucent circle + flashing rim dot on the minimap.
      if (POLICE_V2 && w.lastKnown) this.lastKnown.copy(w.lastKnown);
      // (SearchZone draws the same circle when it is loaded: not twice)
      if (!POLICE_V2 || !(this.game as any).searchZone?.debug?.().active) this.game.frameBlips.push({ x: this.lastKnown.x, z: this.lastKnown.z, color: 'rgba(80,150,255,0.22)', size: radius });
      const C = this.circle; C.on = true; C.x = this.lastKnown.x; C.z = this.lastKnown.z; C.r = radius; C.out = Math.hypot(pp.x - C.x, pp.z - C.z) > radius;
      const a = this.game.time * 1.4;
      if (!IS_PLAY) this.game.frameBlips.push({ x: this.lastKnown.x + Math.cos(a) * radius, z: this.lastKnown.z + Math.sin(a) * radius, color: Math.floor(this.game.time * 4) % 2 ? '#ff3344' : '#3377ff', size: 10 });
      const d = Math.hypot(pp.x - this.lastKnown.x, pp.z - this.lastKnown.z);
      if (d > radius) {
        this.escapeT += dt;
        if (this.escapeT >= (ESCAPE[Math.min(5, level)] || 8) / (this.timerScale || 1) * ((w as any).disguised ? 0.5 : 1)) {
          this.escapeT = 0;
          this.circle.on = false;
          this.game.bus.emit('toast', { big: 'YOU SLIPPED THE NET', small: 'the search went cold' });
          (this.game as any).wanted?.clear?.();
          return;
        }
      } else this.escapeT = 0;
    }
    // Role-mix chip under the stars, at 4 Hz.
    this.hudT -= dt;
    if (this.hudT <= 0 && this.chip) {
      this.hudT = 0.25;
      if (POLICE_V2) {
        // the player's question is "can they see me?", not how many cars have which job
        const un = w.unseen ?? 0, inside = this.circle.on && !this.circle.out, heli = un < 0.6 && this.heliSees(); // (a glance in passing does not count yet: Wanted.sight)
        const s = heli ? 'HELICOPTER SEES YOU' : un < 0.6 ? 'IN SIGHT' : (w as any).disguised ? 'NEW CAR · drive calmly' : un < 6 ? 'LOSING YOU' : inside ? 'SEARCHING · leave the circle' : 'GETTING AWAY';
        if (s !== this.chipSig) { this.chipSig = s; this.chip.textContent = s; this.chip.style.color = un < 0.6 ? '#ff8a8a' : (w as any).disguised ? '#8dff9a' : un < 6 ? '#ffd27a' : inside ? '#9fd0ff' : '#8dff9a'; this.chip.style.display = 'block'; }
        else if (this.chip.style.display === 'none') this.chip.style.display = 'block';
        return;
      }
      const parts: string[] = [];
      if (this.roles.chase) parts.push(`CHASE ${this.roles.chase}`);
      if (this.roles.cut) parts.push(`CUT ${this.roles.cut}`);
      if (this.roles.block) parts.push(`BLOCK ${this.roles.block}`);
      if (this.roles.watch) parts.push(`WATCH ${this.roles.watch}`);
      const sig = parts.join(' · ');
      if (sig !== this.chipSig) {
        this.chipSig = sig;
        this.chip.textContent = sig;
        this.chip.style.display = sig ? 'block' : 'none';
      }
    }
  }

  private heliSees(): boolean { const h = (this.game as any).policeHeli?.helis; if (h) for (const o of h) if (o.sees && o.state === 'fly') return true; return false; }

  debug(): { active: boolean; visible: boolean; level: number; radius: number; inZone: boolean; timer: number; roles: { chase: number; cut: number; block: number; watch: number } } {
    const w = this.wanted();
    const level = w?.level ?? 0;
    const pp = this.game.player.position;
    const radius = RADIUS[Math.min(5, level)] || 0;
    return {
      active: level > 0,
      visible: level > 0 && !!w && w.units.length > 0,
      level,
      radius,
      inZone: radius > 0 && Math.hypot(pp.x - this.lastKnown.x, pp.z - this.lastKnown.z) <= radius,
      timer: this.escapeT,
      roles: { ...this.roles },
    };
  }
}
