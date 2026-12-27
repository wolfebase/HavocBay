import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { HeldWeapon } from '../entities/HeldWeapons';
import { Ragdoll } from '../entities/Ragdoll';
import { City } from '../world/City';
import type { Target } from '../missions/Targets';
import { findCover, groundAt, inBuilding, relocateOutside } from './Cover';
import { BURSTS, COMBAT_V2, POLICE_V2, fireDirector } from './FireDirector';
import { fighterState, passes, pose, shootPlayer, stagger, suppress, type Fighter } from './FightMoves';
import { clearLine, HIDE_V2, inView, radio, sightRange } from './PoliceTactics';

type Mode = 'beat' | 'combat';
type State = 'exit' | 'advance' | 'cover' | 'retreat' | 'patrol';

interface Cop extends Target, Fighter {
  position: THREE.Vector3; height: number;
  /** tactical team: armour, automatic weapon, closes in instead of sitting behind a car */
  swat: boolean; armored: boolean;
  /** the corner of the search area this officer checks, and when to pick the next one */
  sx: number; sz: number; searchT: number;
  /** walking the patrol past the hiding place: 1 = to its start, 2 = along it, 0 = no */
  pass: number; idx: number; nap: number;
  readonly hostile: boolean;
  model: CharacterModel; held: HeldWeapon; female: boolean;
  mode: Mode; state: State; yaw: number; health: number; car: Vehicle | null;
  t: number; cd: number; sees: boolean; losT: number; arrestT: number; barkT: number;
  cover: THREE.Vector3 | null; coverT: number; noLos: number; side: number; sideT: number;
  limpT: number; disarmed: boolean;
  fireT: number; hitT: number; moveV: number; patrolS: number; patrolBlock: { cx: number; cz: number }; patrolDir: 1 | -1;
}

interface PoolEntry { model: CharacterModel; held: HeldWeapon; female: boolean; swat?: boolean }
let serial = 0;
const SWAT_LOOK = { ...LOOKS.officer, top: 0x14171c, jacket: 0x1b2027, sleeves: 'long' as const, bottom: 0x14171c, hat: 'hardhat' as const, hatColor: 0x101215, face: 'mask' as const, accColor: 0x0c0d10, hair: null, shades: false };

const P = City.PITCH, RH = City.BLOCK / 2 - City.SIDEWALK / 2;
const BARK_SOUND_DIST = 110; // bus 'bark' (audio) only within this of camera/player
const MAX_COMBAT = 8;
const BEAT_TARGET = 3;
const FIXED = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
const PASS_V = 2.4; // m/s, a walk with the torch
const NO_WITNESS = new Set(['assaultCop', 'killCop']);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _dir = new THREE.Vector3();

const LINES = {
  exit: ['Police! Don\'t move!', 'Get on the ground!', 'Hands where I can see them!'],
  arrest: ['You\'re under arrest!', 'Stay right there!'],
  shoot: ['Drop the weapon!', 'Shots fired!', 'Suspect is armed!', 'Open fire!'],
  down: ['Officer down!', 'Man down!'],
  lost: ['Where did they go?', 'Lost visual!', 'Spread out!', 'Check the corners!'],
  found: ['There! Over there!', 'I see them!', 'Contact!'],
  swat: ['Tactical team, move up!', 'Push forward!', 'Go, go, go!'],
  witness: ['Hey! Stop right there!', 'I saw that!', 'Freeze!'],
};
const pickLine = (a: string[]) => a[Math.floor(Math.random() * a.length)];

/** Loop point on a block's sidewalk centre-line, s in [0, 8*RH). */
function loopPoint(s: number, out: THREE.Vector3, cx: number, cz: number): THREE.Vector3 {
  const L = 2 * RH, k = Math.floor(s / L) & 3, u = (s % L) - RH;
  if (k === 0) return out.set(cx + u, 0, cz - RH);
  if (k === 1) return out.set(cx + RH, 0, cz + u);
  if (k === 2) return out.set(cx - u, 0, cz + RH);
  return out.set(cx - RH, 0, cz - u);
}

/**
 * On-foot police. Combat officers pile out of stopped pursuit cars (2 per car), run at the player with obstacle avoidance, take
 * cover-ish spots 8-15 m away and shoot at 2+ stars or cuff at 1 star. Ambient beat cops patrol the city-centre sidewalks, witness
 * crimes within 40 m (doubling the heat) and join the fight once the player is wanted. All are `game.targets` entries.
 */
export class FootCops implements System {
  cops: Cop[] = [];
  private pool: PoolEntry[] = [];
  private cdSpawn = 0;
  private beatCd = 2;
  /** one patrol per wait passes the hiding place: `at` = the second of the wait it comes within 15 m; a -> b = its way, m = the nearest point */
  private patrol = { state: 0, at: 0, tryT: 0, ax: 0, az: 0, bx: 0, bz: 0, mx: 0, mz: 0 };

  constructor(private game: Game) {
    (game as any).footCops = this;
    game.bus.on('explosion', (e) => {
      for (const c of this.cops) {
        if (!c.alive) continue;
        const d = c.position.distanceTo(e.position), r = e.radius * 1.2;
        if (d < r) c.damage(220 * (1 - d / r), _a.copy(c.position).sub(e.position).setY(0).normalize());
      }
    });
    if (COMBAT_V2) game.bus.on('shot', (e) => { if (e.byPlayer) for (const c of this.cops) if (c.alive && c.mode === 'combat' && !c.swat && passes(e.from, e.to, c.position) < 2.6) suppress(game, c, c.state === 'cover' ? 1.4 : 0.5); });
    game.bus.on('crime', (e) => this.witness(e.kind, e.heat, e.position));
    // L621: floater text colour follows the bark kind, mirroring Barks.syncTint
    // (panic/calm override weather): wanted/flee amber, night blue, calm green.
    game.bus.on('bark', (e) => {
      if ((e as any).bubble) return; // Barks.ts shows this line in a speech bubble: not a second time
      const color = e.kind === 'wanted' || e.kind === 'flee' ? '#ffb340'
        : e.kind === 'calm' || e.kind === 'escaped' ? '#8dff9a'
        : e.kind === 'storm' ? '#ff9a8a'
        : e.kind === 'shot' || e.kind === 'explosion' ? '#ffb13d'
        : e.kind === 'fog' ? '#b9c6d3'
        : e.kind === 'rain' ? '#d8d8d8'
        : '#9ec5ff'; // night / close / nearMiss / untyped (incl. FootCops' old fixed blue)
      if (e.kind === 'chat') { (game as any).floaters?.spawn?.(e.text, e.position, color, 0.8); return; } // real people's words are never replaced
      // one shout at a time: an arrest first, then the police, then danger, then small talk
      const pri = LINES.arrest.includes(e.text) ? 3 : e.kind === 'wanted' ? 2 : e.kind ? 1 : 0;
      (game as any).floaters?.shout?.(e.text, e.position, color, pri);
    });
  }

  private get targets(): any { return (this.game as any).targets; }

  // ----------------------------------------------------------------------------- creation
  private take(swat = false): PoolEntry {
    let e: PoolEntry | undefined;
    for (let i = this.pool.length - 1; i >= 0; i--) if (!!this.pool[i].swat === swat) { e = this.pool.splice(i, 1)[0]; break; }
    if (!e && swat) {
      const model = new CharacterModel(MODELS.man);
      model.applyLook(SWAT_LOOK);
      e = { model, held: new HeldWeapon(model, ['smg']), female: false, swat: true };
    }
    if (!e) {
      const female = Math.random() < 0.3;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(female ? LOOKS.officerF : LOOKS.officer);
      e = { model, held: new HeldWeapon(model, ['pistol']), female };
    }
    e.held.setHidden(false);
    e.model.object.visible = true;
    return e;
  }

  private make(pos: THREE.Vector3, yaw: number, mode: Mode, car: Vehicle | null, swat = false): Cop {
    const g = this.game, e = this.take(swat);
    const self = this;
    const cop: Cop = {
      position: pos.clone(), radius: 0.4, height: 1.8, alive: true, model: e.model, held: e.held, female: e.female, mode,
      state: mode === 'beat' ? 'patrol' : 'exit', yaw, health: swat ? 190 : 100, car, ...fighterState(true), swat, armored: swat, sx: 0, sz: 0, searchT: 0, pass: 0, idx: serial++, nap: 0, t: 0, cd: 1 + Math.random(), sees: false, losT: 0, arrestT: 0,
      barkT: 0, cover: null, coverT: 0, noLos: 0, side: 0, sideT: 0, limpT: 0, disarmed: false, fireT: 0, hitT: 0, moveV: 0, patrolS: 0, patrolBlock: { cx: 0, cz: 0 }, patrolDir: 1,
      get hostile() { return this.mode === 'combat' && self.game.wanted.level > 0; },
      damage(amount: number, dir: THREE.Vector3) { self.hurt(cop, amount, dir); },
    };
    const o = cop.model.object;
    o.position.copy(pos); o.rotation.set(0, yaw, 0);
    g.gfx.scene.add(o);
    cop.model.play('idle', 0);
    this.targets?.add(cop);
    this.cops.push(cop);
    return cop;
  }

  private ground(x: number, z: number) { return groundAt(this.game, x, z, this.game.player.position.y); }

  /** officers step out of both front doors of a stopped patrol car */
  /** public hook (Wanted: a holding patrol car near the player): officers step out. No-op if already deployed. */
  deploy(car: Vehicle) {
    if ((car as any).__deployed) return;
    (car as any).__deployed = true;
    (car as any).__parked = true;
    (car as any).noDriverVisual = true;
    const q = car.quaternion.clone();
    const swat = !!(car as any).__swat || (POLICE_V2 && this.game.wanted.level >= 4 && Math.random() < 0.5), // from four stars on about every other crew is a tactical team
      crew = swat ? 4 : 2;
    for (let i = 0; i < crew; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const p = _a.set(side * (car.spec.hx + 0.75), 0, i < 2 ? 0.3 - i * 0.2 : -1.6).applyQuaternion(q).add(car.position);
      const ro = relocateOutside(this.game, p.x, p.z); p.x = ro.x; p.z = ro.z;
      p.y = this.ground(p.x, p.z);
      const c = this.make(p, car.yaw + side * 1.2, 'combat', car, swat);
      c.t = -(0.35 + i * 0.35);
    }
    const first = this.cops[this.cops.length - 1];
    this.bark(first, pickLine(swat ? LINES.swat : this.game.wanted.level >= 2 && !(this.game.wanted as any).gentle ? LINES.shoot : LINES.exit));
  }

  private bark(c: Cop, text: string) {
    if (c.barkT > 0) return;
    const cam = this.game.gfx?.camera?.position;
    const pl = this.game.player?.position;
    const near = (p: { x: number; y: number; z: number } | undefined) =>
      p ? Math.hypot(c.position.x - p.x, c.position.y - p.y, c.position.z - p.z) <= BARK_SOUND_DIST : false;
    if (!near(cam) && !near(pl)) return;
    c.barkT = 5 + Math.random() * 3;
    this.game.bus.emit('bark', { text, position: c.position.clone().setY(c.position.y + 2.1), kind: 'wanted' });
  }

  // ----------------------------------------------------------------------------- damage / death
  private hurt(c: Cop, amount: number, dir: THREE.Vector3) {
    if (!c.alive) return;
    const g = this.game;
    c.health -= c.swat && !(c as any).__head ? amount * 0.7 : amount;
    c.hitT = 0.3;
    // body-zone reactions: legs -> limp, torso -> stagger, low health + arm/torso hit -> drop the weapon
    const hy: number | undefined = (c as any).__hitY; (c as any).__hitY = undefined;
    if (hy !== undefined && c.health > 0) {
      if (hy < 0.85) c.limpT = 3.5;
      else if (hy < 1.5) { c.position.x += dir.x * 0.25; c.position.z += dir.z * 0.25; }
      if (hy >= 0.85 && hy < 1.5 && c.health < 40 && !c.disarmed && Math.random() < 0.4) {
        c.disarmed = true; c.held.setHidden(true);
        if (c.mode === 'combat') { c.state = 'retreat'; c.t = 0; }
      }
    }
    (g as any).fx?.emit?.('bloodPuff', c.position.clone().setY(c.position.y + 1.3), { dir });
    if (c.mode === 'beat') this.convert(c);
    if (c.health > 0) {
      if (COMBAT_V2) stagger(g, c, c.swat ? 0.5 : 1);
      else if (c.fireT <= 0) c.model.play('hit', 0.05, true);
      if (!(this.game as any).damage?.innocent) g.bus.emit('crime', { kind: 'assaultCop', heat: 25, position: c.position.clone() });
      return;
    }
    c.alive = false; c.crouched = false;
    fireDirector(g).cancel(c.turn);
    this.targets?.remove(c);
    if (!(this.game as any).damage?.innocent) g.bus.emit('crime', { kind: 'killCop', heat: 80, position: c.position.clone() });
    g.bus.emit('pedHit', { position: c.position.clone(), killed: true, byVehicle: false }); // Pickups drops cash on this
    const buddy = this.cops.find((o) => o.alive && o.position.distanceTo(c.position) < 40);
    if (buddy) this.bark(buddy, pickLine(LINES.down));
    c.held.setHidden(true);
    const vel = _b.copy(dir).setY(0);
    if (vel.lengthSq() < 1e-4) vel.set(Math.sin(c.yaw), 0, Math.cos(c.yaw)).negate();
    vel.normalize().multiplyScalar(Math.min(12, 3 + amount * 0.06)).setY(Math.min(8, 3 + amount * 0.03));
    const i = this.cops.indexOf(c);
    if (i >= 0) this.cops.splice(i, 1);
    const entry: PoolEntry = { model: c.model, held: c.held, female: c.female, swat: c.swat };
    const done = () => { c.model.object.parent?.remove(c.model.object); c.model.object.rotation.set(0, 0, 0); c.model.object.quaternion.identity(); this.pool.push(entry); };
    if (!Ragdoll.launch(c.model, c.position, vel, { hold: 14, remove: true, onDone: done })) { c.model.play('die', 0.05, true); setTimeout(done, 12000); }
    if (c.car) this.maybeUnpark(c.car);
  }

  private maybeUnpark(car: Vehicle) {
    if (!this.cops.some((o) => o.car === car && o.alive)) { (car as any).__parked = false; (car as any).__deployed = false; (car as any).noDriverVisual = false; }
  }

  private remove(c: Cop) {
    const i = this.cops.indexOf(c);
    if (i >= 0) this.cops.splice(i, 1);
    this.targets?.remove(c);
    c.alive = false; c.crouched = false;
    fireDirector(this.game).cancel(c.turn);
    c.model.object.parent?.remove(c.model.object);
    this.pool.push({ model: c.model, held: c.held, female: c.female, swat: c.swat });
    if (c.car) this.maybeUnpark(c.car);
  }

  private convert(c: Cop) {
    if (c.mode === 'combat') return;
    c.mode = 'combat'; c.state = 'advance'; c.cover = null; c.car = null;
    this.bark(c, pickLine(LINES.witness));
  }

  /** a crime within 40 m of a beat cop with line of sight doubles its heat */
  private witness(kind: string, heat: number, pos: THREE.Vector3) {
    if (NO_WITNESS.has(kind) || heat <= 0) return;
    for (const c of this.cops) {
      if (!c.alive || c.mode !== 'beat') continue;
      const dx = c.position.x - pos.x, dz = c.position.z - pos.z;
      if (dx * dx + dz * dz > 1600) continue;
      if (!this.los(_a.set(c.position.x, c.position.y + 1.6, c.position.z), pos.y > 0.3 ? pos : _b.set(pos.x, pos.y + 1.2, pos.z))) continue;
      this.game.wanted.addHeat(heat);
      this.bark(c, pickLine(LINES.witness));
      c.yaw = Math.atan2(-dx, -dz);
      return;
    }
  }

  // ----------------------------------------------------------------------------- perception / steering
  private los(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const d = _dir.copy(to).sub(from);
    const len = d.length();
    if (len < 0.5) return true;
    d.multiplyScalar(1 / len);
    return !this.game.world.castRay(new RAPIER.Ray(from, d), len - 0.3, true, undefined, undefined, undefined, undefined, FIXED);
  }

  /** is the next step (len metres along dir) blocked by static geometry or a car body? */
  private blocked(c: Cop, dx: number, dz: number, len: number): boolean {
    const o = _a.set(c.position.x, c.position.y + 0.9, c.position.z);
    const d = _dir.set(dx, 0, dz);
    if (this.game.world.castRay(new RAPIER.Ray(o, d), len, true, undefined, undefined, undefined, undefined, FIXED)) return true;
    const px = c.position.x + dx * len * 0.7, pz = c.position.z + dz * len * 0.7;
    for (const v of this.game.vehicles) {
      const vp = v.position, rx = px - vp.x, rz = pz - vp.z;
      if (rx * rx + rz * rz > 36 || v.destroyed || v === c.car) continue;
      const f = v.forward();
      if (Math.abs(rx * f.x + rz * f.z) < v.spec.hz + 0.35 && Math.abs(rx * f.z - rz * f.x) < v.spec.hx + 0.35) return true;
    }
    return false;
  }

  private steer(c: Cop, gx: number, gz: number, speed: number, dt: number): number {
    if (c.limpT > 0) speed *= 0.5;
    let dx = gx - c.position.x, dz = gz - c.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) return 0;
    dx /= d; dz /= d;
    {
      c.sideT -= dt;
      if (this.blocked(c, dx, dz, 1.5)) {
        // sidestep: persistent side so we don't dither; try 50 deg then 90 deg then 135 deg
        if (c.sideT <= 0) c.side = Math.random() < 0.5 ? 1 : -1;
        c.sideT = 0.7;
        let found = false;
        for (const a of [0.9, 1.57, 2.3]) {
          for (const s of [c.side, -c.side]) {
            const ca = Math.cos(a * s), sa = Math.sin(a * s);
            const nx = dx * ca - dz * sa, nz = dx * sa + dz * ca;
            if (!this.blocked(c, nx, nz, 1.5)) { dx = nx; dz = nz; found = true; break; }
          }
          if (found) break;
        }
        if (!found) return 0;
      } else if (c.sideT > 0) {
        c.sideT -= dt; // keep the detour a moment after it clears
      }
    }
    const want = Math.atan2(dx, dz);
    c.yaw += Math.atan2(Math.sin(want - c.yaw), Math.cos(want - c.yaw)) * Math.min(1, 10 * dt);
    const s = Math.min(speed, d / Math.max(dt, 1e-3));
    c.position.x += Math.sin(c.yaw) * s * dt;
    c.position.z += Math.cos(c.yaw) * s * dt;
    return s;
  }

  private inBuilding(x: number, z: number): boolean { return inBuilding(this.game, x, z); }

  /** while the player waits for the heat to go: once, two officers pass close by, announced on the radio. Hidden and still, they are not seen */
  private patrols(dt: number, level: number) {
    const g = this.game, p = g.player, pp = p.position, w = g.wanted, q = this.patrol;
    if (level < 2 || g.dead || p.vehicle || w.unseen < 1) {
      if (q.state) { q.state = 0; for (const c of this.cops) c.pass = 0; }
      return;
    }
    if (q.state === 0) { q.state = 1; q.at = 12 + Math.random() * 8; q.tryT = 0; }
    if (q.state === 1 && w.unseen > q.at - 6.5 && (q.tryT -= dt) <= 0) {
      q.tryT = 1;
      if (this.planPass()) this.sendPass(); else if (w.unseen > q.at + 8) q.state = 4; // no way past this place (a yard, a dead end)
    }
    if (q.state === 2) for (const c of this.cops) if (c.alive && c.pass === 2 && Math.hypot(q.mx - c.position.x, q.mz - c.position.z) < 10 + 3.5 * PASS_V) {
      q.state = 3; radio(g, 'PATROL ON FOOT', p.crouch ? 'coming past - stay down, stay still' : 'coming past - crouch behind something'); break;
    }
  }

  /** a straight, walkable line past the player at 9 to 13 m, starting out of the picture if possible */
  private planPass(): boolean {
    const g = this.game, pp = g.player.position, q = this.patrol, a0 = Math.random() * 6.283; let best = 0;
    for (const r of [11, 9.5, 13]) for (let k = 0; k < 16; k++) {
      const a = a0 + k * 0.3927, nx = Math.sin(a), nz = Math.cos(a), mx = pp.x + nx * r, mz = pp.z + nz * r;
      for (const s of [1, -1]) for (const L of [25, 18]) {
        const ax = mx - nz * s * L, az = mz + nx * s * L, bx = mx + nz * s * 20, bz = mz - nx * s * 20;
        if (!clearLine(g, ax, pp.y + 0.9, az, bx, pp.y + 0.9, bz) || this.inBuilding(ax, az) || this.inBuilding(mx, mz) || this.inBuilding(bx, bz)) continue;
        const score = 1 + (inView(g, ax, pp.y, az) ? 0 : 4) + (clearLine(g, mx, pp.y + 1.5, mz, pp.x, pp.y + 1.5, pp.z) ? 2 : 0) + (L > 20 ? 1 : 0);
        if (score > best) { best = score; q.ax = ax; q.az = az; q.bx = bx; q.bz = bz; q.mx = mx; q.mz = mz; }
        break;
      }
      if (best >= 8) return true;
    }
    return best > 0;
  }

  /** two officers for it: searching ones near its start, or a fresh pair that walks into the picture there */
  private sendPass() {
    const q = this.patrol, dx = q.bx - q.ax, dz = q.bz - q.az, l = Math.hypot(dx, dz) || 1, yaw = Math.atan2(dx, dz), free = (c: Cop) => c.alive && c.mode === 'combat' && !c.swat && !c.disarmed && c.state !== 'retreat' && c.state !== 'exit' && !c.pass;
    q.state = 2; let n = 0;
    for (const c of this.cops) if (n < 2 && free(c) && Math.hypot(c.position.x - q.ax, c.position.z - q.az) < 14) { c.pass = 1; n++; }
    const full = this.cops.filter((c) => c.mode === 'combat').length > MAX_COMBAT - (2 - n);
    while (n < 2 && full) { // enough of them about: the two nearest go
      let b: Cop | null = null, bd = 1e9;
      for (const c of this.cops) if (free(c)) { const d = Math.hypot(c.position.x - q.ax, c.position.z - q.az); if (d < bd) { bd = d; b = c; } }
      if (!b) break;
      b.pass = 1; n++;
    }
    for (; n < 2 && !full; n++) {
      const x = q.ax - (dx / l) * n * 1.7 + (dz / l) * n * 0.5, z = q.az - (dz / l) * n * 1.7 - (dx / l) * n * 0.5, c = this.make(_a.set(x, this.ground(x, z), z), yaw, 'combat', null);
      c.pass = 2; c.state = 'advance'; c.barkT = 12;
    }
  }

  private pickCover(c: Cop) {
    c.cover = findCover(this.game, c.position, this.game.player.position, 8, 15, c.noLos > 3 ? 1.4 * c.side : 0);
    c.coverT = 6 + Math.random() * 4;
  }

  // ----------------------------------------------------------------------------- per-frame
  update(dt: number) {
    const g = this.game, p = g.player, w = g.wanted, pp = p.position;
    const level = w.level;
    this.cdSpawn -= dt;
    if (level >= 1 && !g.dead && this.cdSpawn <= 0) {
      this.cdSpawn = 0.5;
      const combat = this.cops.filter((c) => c.mode === 'combat').length;
      const pStill = p.vehicle ? Math.abs(p.vehicle.speed) < 3 : true;
      if ((pStill || (POLICE_V2 && !w.tracking)) && combat <= MAX_COMBAT - 2) {
        for (const u of w.units) {
          const car = u.car;
          if (car.destroyed || (car as any).__deployed || !g.vehicles.includes(car)) continue;
          if (Math.abs(car.speed) > 2.2 || car.position.distanceTo(POLICE_V2 && !w.tracking ? w.lastKnown : pp) > (POLICE_V2 ? 32 : 25)) continue; // (also at the last known place, to search on foot)
          this.deploy(car);
          break;
        }
      }
    }
    if (HIDE_V2 && POLICE_V2) this.patrols(dt, level);
    // ambient beat cops
    this.beatCd -= dt;
    if (this.beatCd <= 0) { this.beatCd = 3; this.manageBeat(); }

    for (let i = this.cops.length - 1; i >= 0; i--) {
      const c = this.cops[i];
      if (!c.alive) continue;
      if (level === 0 && c.mode === 'beat') {
        const x = c.position.x - pp.x, z = c.position.z - pp.z, d2 = x * x + z * z;
        c.nap += dt;
        if (d2 > 2500 && c.nap < (d2 > 8100 ? 0.12 : 0.05)) continue;
        const t = c.nap; c.nap = 0; this.think(c, t, level); continue;
      }
      c.nap = 0;
      this.think(c, dt, level);
    }
    void w;
  }

  private manageBeat() {
    const g = this.game, pp = g.player.position;
    const beats = this.cops.filter((c) => c.mode === 'beat');
    for (const c of beats) if (c.position.distanceTo(pp) > 150) this.remove(c);
    const inCentre = Math.abs(pp.x) < 230 && Math.abs(pp.z) < 230;
    if (g.wanted.level > 0 || g.dead || !inCentre || beats.length >= BEAT_TARGET) return;
    for (let t = 0; t < 6; t++) {
      const i = Math.floor(Math.random() * 4) - 2, j = Math.floor(Math.random() * 4) - 2;
      const cx = (i + 0.5) * P, cz = (j + 0.5) * P;
      const s = Math.random() * 8 * RH;
      const pt = loopPoint(s, new THREE.Vector3(), cx, cz);
      const d = Math.hypot(pt.x - pp.x, pt.z - pp.z);
      if (d < 45 || d > 120) continue;
      pt.y = this.ground(pt.x, pt.z);
      const c = this.make(pt, 0, 'beat', null);
      c.patrolS = s; c.patrolBlock = { cx, cz }; c.patrolDir = Math.random() < 0.5 ? 1 : -1;
      c.held.show(null);
      return;
    }
  }

  private think(c: Cop, dt: number, level: number) {
    const g = this.game, p = g.player, pp = p.position;
    c.t += dt; c.barkT -= dt; c.fireT -= dt; c.hitT -= dt; c.limpT -= dt;
    const distP = Math.hypot(pp.x - c.position.x, pp.z - c.position.z);
    let speed = 0;

    // run over by a car
    for (const v of g.vehicles) {
      if (v === c.car || v.destroyed || Math.abs(v.speed) < 5) continue;
      const rx = c.position.x - v.position.x, rz = c.position.z - v.position.z;
      if (rx * rx + rz * rz > 25) continue;
      const f = v.forward(), sgn = v.speed >= 0 ? 1 : -1;
      if (Math.abs(rx * f.x + rz * f.z) < v.spec.hz + 0.3 && Math.abs(rx * f.z - rz * f.x) < v.spec.hx + 0.3 && Math.abs(c.position.y - v.position.y + 0.8) < 2.2) {
        const dm = (g as any).damage, was = dm?.innocent; // run over by somebody else: no stars for the player
        if (dm && v !== p.vehicle) dm.innocent = true;
        try { c.damage(60 + Math.abs(v.speed) * 7, _dir.set(f.x * sgn, 0, f.z * sgn)); } finally { if (dm) dm.innocent = was; }
        if (!c.alive) return;
      }
    }

    if (c.mode === 'beat') {
      if (level > 0 && distP < 70) { this.convert(c); }
      else {
        c.patrolS += c.patrolDir * 1.3 * dt;
        if (c.patrolS < 0) c.patrolS += 8 * RH;
        const q = loopPoint(c.patrolS, _a, c.patrolBlock.cx, c.patrolBlock.cz);
        const nyaw = Math.atan2(q.x - c.position.x, q.z - c.position.z);
        if (Math.hypot(q.x - c.position.x, q.z - c.position.z) > 1e-4) c.yaw = nyaw;
        speed = Math.hypot(q.x - c.position.x, q.z - c.position.z) / Math.max(dt, 1e-3);
        c.position.x = q.x; c.position.z = q.z;
        c.position.y = this.ground(q.x, q.z);
        this.present(c, dt, speed);
        return;
      }
    }

    // ---- combat
    if (POLICE_V2) { this.onDuty(c, dt, level, distP); return; }
    const soft = !!(g.wanted as any).gentle;
    c.held.show(c.disarmed || soft ? null : level >= 2 || c.state === 'retreat' ? 'pistol' : null);
    if (distP > 150) { this.remove(c); return; }
    if (level === 0 && c.state !== 'retreat') { c.state = 'retreat'; c.t = 0; }
    c.position.y += (this.ground(c.position.x, c.position.z) - c.position.y) * Math.min(1, 12 * dt);

    c.losT -= dt;
    if (c.losT <= 0) {
      c.losT = 0.2 + Math.random() * 0.1;
      c.sees = distP < 60 && this.los(_a.set(c.position.x, c.position.y + 1.5, c.position.z), _b.set(pp.x, pp.y + p.targetY + 0.2, pp.z));
    }
    c.noLos = c.sees ? 0 : c.noLos + dt;

    if (c.state === 'exit') {
      if (c.t > 0) { c.state = 'advance'; c.t = 0; }
    } else if (c.state === 'retreat') {
      const car = c.car && this.game.vehicles.includes(c.car) ? c.car : null;
      if (car) {
        const d = Math.hypot(car.position.x - c.position.x, car.position.z - c.position.z);
        if (d < 2.6) { this.remove(c); return; }
        speed = this.steer(c, car.position.x, car.position.z, 3.6, dt);
      } else if (distP > 35) { this.remove(c); return; }
      else speed = this.steer(c, c.position.x - (pp.x - c.position.x), c.position.z - (pp.z - c.position.z), 3, dt);
      if (c.t > 10) { this.remove(c); return; }
    } else {
      const arrest = level <= 1 || soft;
      if (arrest) {
        c.cover = null;
        if (distP > 1.25) speed = this.steer(c, pp.x, pp.z, distP > 8 ? 5.0 : 3.6, dt);
        else c.yaw += Math.atan2(Math.sin(Math.atan2(pp.x - c.position.x, pp.z - c.position.z) - c.yaw), Math.cos(Math.atan2(pp.x - c.position.x, pp.z - c.position.z) - c.yaw)) * Math.min(1, 10 * dt);
        // cuffing: within reach of a slow, unarmed player for 2 s
        const slow = p.vehicle ? Math.abs(p.vehicle.speed) < 2 : p.moveSpeed < 2;
        const wp = (g as any).weapons;
        const armed = !!wp && wp.current !== 0 && wp.aiming;
        if (distP < 1.6 && slow && !armed && !g.dead) {
          if (c.arrestT === 0) this.bark(c, pickLine(LINES.arrest));
          c.arrestT += dt;
          if (c.arrestT > 2) { c.arrestT = 0; g.bus.emit('playerDied', { cause: 'busted' }); }
        } else c.arrestT = Math.max(0, c.arrestT - dt * 1.5);
        c.state = 'advance';
      } else {
        // 2+ stars: take cover 8-15 m away, shoot when there is a line of fire
        if (!c.cover || c.coverT <= 0 || c.noLos > 3) this.pickCover(c);
        c.coverT -= dt;
        const tgt = c.cover;
        if (tgt && c.noLos < 2.5) {
          const d = Math.hypot(tgt.x - c.position.x, tgt.z - c.position.z);
          if (d > 0.9) { speed = this.steer(c, tgt.x, tgt.z, d > 6 ? 5.0 : 3.2, dt); c.state = 'advance'; }
          else c.state = 'cover';
        } else {
          speed = this.steer(c, pp.x, pp.z, 4.2, dt); // lost sight: push forward
          c.state = 'advance';
        }
        if (c.sees && distP < 50 && !c.disarmed) {
          const want = Math.atan2(pp.x - c.position.x, pp.z - c.position.z);
          if (speed < 3.6) c.yaw += Math.atan2(Math.sin(want - c.yaw), Math.cos(want - c.yaw)) * Math.min(1, 12 * dt);
          c.cd -= dt;
          if (c.cd <= 0 && Math.abs(Math.atan2(Math.sin(want - c.yaw), Math.cos(want - c.yaw))) < 0.5) this.shoot(c, distP, level);
        }
      }
    }
    this.present(c, dt, speed);
  }

  /**
   * An officer on the player's case. They act on what the police know (wanted.lastKnown), not on where the player really is: see the player and
   * arrest (1 star) or take turns shooting from cover (2+), lose them and walk the area corner by corner. The tactical team keeps coming.
   */
  private onDuty(c: Cop, dt: number, level: number, distP: number) {
    const g = this.game, p = g.player, pp = p.position, w = g.wanted, fd = fireDirector(g);
    c.stunT -= dt; c.supT -= dt;
    const soft = !!(w as any).gentle; // a beginner's first job: no guns, only the arrest
    c.held.show(c.disarmed || soft ? null : c.swat ? 'smg' : level >= 2 || c.state === 'retreat' ? 'pistol' : null);
    if (distP > 170) { this.remove(c); return; }
    if (level === 0 && c.state !== 'retreat') { c.state = 'retreat'; c.t = 0; c.crouched = false; fd.cancel(c.turn, 2); }
    c.position.y += (this.ground(c.position.x, c.position.z) - c.position.y) * Math.min(1, 12 * dt);
    // eyes: a wide cone in front, all round close by; whoever sees the player tells everybody (wanted.sight)
    c.losT -= dt;
    if (c.losT <= 0) {
      c.losT = 0.14 + Math.random() * 0.08;
      const dx = pp.x - c.position.x, dz = pp.z - c.position.z, was = c.sees;
      let ok = distP < sightRange(g, false) * (was ? 1.3 : 1);
      if (ok && !was && distP > ((w as any).slipping ? 2.5 : 9)) ok = (Math.sin(c.yaw) * dx + Math.cos(c.yaw) * dz) / distP > 0.15;
      c.sees = ok && clearLine(g, c.position.x, c.position.y + 1.6, c.position.z, pp.x, pp.y + (p.vehicle ? 0.7 : p.targetY + 0.25), pp.z);
      if (c.sees && !was && c.noLos > 5 && level > 0) this.bark(c, pickLine(LINES.found));
    }
    if (c.sees) { c.noLos = 0; if (level > 0 && !g.dead) w.sight(); } else c.noLos += dt;
    const know = w.tracking ? pp : w.lastKnown, kd = Math.hypot(know.x - c.position.x, know.z - c.position.z);
    const face = Math.atan2(know.x - c.position.x, know.z - c.position.z);
    const turnTo = (a: number, k: number) => { c.yaw += Math.atan2(Math.sin(a - c.yaw), Math.cos(a - c.yaw)) * Math.min(1, k * dt); };
    let speed = 0;
    c.crouched = false;
    // left behind: back to the car and after them (a parked car used to stay parked while its crew ran after a sports car)
    if (level > 0 && c.car && !c.disarmed && c.state !== 'exit') {
      if (c.state !== 'retreat' && kd > (p.vehicle ? 45 : 85)) { c.state = 'retreat'; c.t = 0; c.cover = null; fd.cancel(c.turn, 1); }
      else if (c.state === 'retreat' && kd < 28) { c.state = 'advance'; c.t = 0; }
    }
    if (c.state === 'exit') { if (c.t > 0) { c.state = 'advance'; c.t = 0; } }
    else if (c.state === 'retreat') {
      const car = c.car && g.vehicles.includes(c.car) ? c.car : null;
      if (car) {
        if (Math.hypot(car.position.x - c.position.x, car.position.z - c.position.z) < 2.9) { this.remove(c); return; }
        speed = this.steer(c, car.position.x, car.position.z, level === 0 ? 2.2 : c.disarmed ? 3.6 : 5.6, dt);
      } else if (distP > 35) { this.remove(c); return; }
      else speed = this.steer(c, c.position.x - (pp.x - c.position.x), c.position.z - (pp.z - c.position.z), 3, dt);
      if (c.t > 14) { this.remove(c); return; }
    } else if (c.stunT > 0) { /* reeling */ }
    else if (w.unseen > 2) {
      // nobody sees the player: first to the last known place, then corner by corner round it
      if (c.barkT <= 0 && w.unseen < 4) this.bark(c, pickLine(LINES.lost));
      if (c.pass) {
        const q = this.patrol, tx = c.pass === 1 ? q.ax : q.bx, tz = c.pass === 1 ? q.az : q.bz;
        if (Math.hypot(tx - c.position.x, tz - c.position.z) > 1.4) speed = this.steer(c, tx, tz, c.pass === 1 ? 4.2 : PASS_V, dt);
        else if (c.pass === 1) c.pass = 2;
        else { c.pass = 0; if (!c.car) { c.state = 'retreat'; c.t = 0; } } // done: officers who came for this walk off again
        if (c.pass) c.state = 'advance';
        c.cover = null; c.height = 1.8; this.present(c, dt, speed); return;
      }
      c.searchT -= dt;
      const at = Math.hypot(c.sx - c.position.x, c.sz - c.position.z);
      if (c.searchT <= 0) {
        c.searchT = 7 + Math.random() * 4;
        const a = c.idx * 2.4 + g.time * 0.3, r = w.unseen < 5 ? 3 + (c.idx % 4) * 3 : 12 + Math.random() * 26;
        c.sx = w.lastKnown.x + Math.sin(a) * r; c.sz = w.lastKnown.z + Math.cos(a) * r;
        if (this.inBuilding(c.sx, c.sz)) { c.sx = w.lastKnown.x + Math.sin(a) * 4; c.sz = w.lastKnown.z + Math.cos(a) * 4; c.searchT = 4; }
      }
      if (at > 1.2) speed = this.steer(c, c.sx, c.sz, kd > 25 ? 5 : 3.1, dt);
      else c.yaw += Math.sin(g.time * 1.3 + c.idx) * 1.6 * dt; // look round
      c.state = 'advance'; c.cover = null;
    } else if ((level <= 1 || soft) && !c.swat) this.cuff(c, dt, distP, face, (s) => { speed = s; });
    else {
      const wp = c.swat ? BURSTS.tactical : BURSTS.pistol;
      if (c.turn.st === 0 && (c.coverT <= 0 || (c.noLos > 3 && c.cover))) {
        const side = c.idx % 2 ? 1 : -1, round = fd.camped > 5 || c.noLos > 2;
        c.cover = distP < 4 ? null : findCover(g, c.position, know, c.swat ? 5 : 8, c.swat ? 11 : 16, round && c.idx % 2 ? 1.2 * side : 0);
        c.coverT = c.swat ? 3.5 + Math.random() * 2 : 6 + Math.random() * 4;
      }
      c.coverT -= dt;
      const dc = c.cover ? Math.hypot(c.cover.x - c.position.x, c.cover.z - c.position.z) : 99, inCover = dc <= 0.9;
      let act: 'wait' | 'aim' | 'shoot' = 'wait';
      const mayShoot = (g as any).policeFire !== false && !soft && !c.disarmed && level >= 2;
      if (mayShoot && c.sees && distP < 55 && c.supT <= 0 && (inCover || !c.cover || c.turn.st !== 0 || (c.swat && distP < 16)))
        act = fd.ask(c.turn, c.position.x + Math.sin(c.yaw) * 0.55, c.position.y + 1.42, c.position.z + Math.cos(c.yaw) * 0.55, wp);
      else if (c.turn.st !== 0 && !c.sees) fd.cancel(c.turn, 0.4);
      if (act !== 'wait') { turnTo(face, 16); c.state = 'cover'; if (act === 'shoot') this.shootV2(c, distP, level); }
      else if (c.cover && !inCover) { speed = this.steer(c, c.cover.x, c.cover.z, c.swat ? 5.4 : dc > 6 ? 5 : 3.6, dt); c.state = 'advance'; }
      else if (inCover || c.supT > 0) { c.crouched = !c.swat || c.supT > 0; turnTo(face, 6); c.state = 'cover'; }
      else if (kd > 7) { speed = this.steer(c, know.x, know.z, 4.2, dt); c.state = 'advance'; }
      else { turnTo(face, 8); speed = this.steer(c, c.position.x + Math.sin(face + 1.4) * 2, c.position.z + Math.cos(face + 1.4) * 2, 2, dt); }
    }
    c.height = c.crouched ? 1.4 : 1.8;
    this.present(c, dt, speed);
  }

  /** one star: walk up and put the cuffs on. Wanted.arrest runs the clock; stepping away stops it */
  private cuff(c: Cop, dt: number, distP: number, face: number, go: (speed: number) => void) {
    const g = this.game, p = g.player, reach = p.vehicle ? 2.4 : 1.9;
    c.cover = null; c.state = 'advance';
    if (distP > reach - 0.5) go(this.steer(c, p.position.x, p.position.z, distP > 8 ? 5.2 : 4.1, dt));
    else c.yaw += Math.atan2(Math.sin(face - c.yaw), Math.cos(face - c.yaw)) * Math.min(1, 10 * dt);
    const soft = !!(g.wanted as any).gentle, slow = p.vehicle ? Math.abs(p.vehicle.speed) < (soft ? 1.2 : 2) : p.moveSpeed < (soft ? 0.7 : 2), wp = (g as any).weapons;
    if (c.sees && distP < reach + 0.4 && slow && !p.rolling && !g.dead && !(wp?.aiming && wp.current !== 0)) {
      if (c.arrestT === 0) this.bark(c, pickLine(LINES.arrest));
      c.arrestT = 1; g.wanted.cuffing++;
    } else c.arrestT = 0;
  }

  private shootV2(c: Cop, d: number, level: number) {
    const g = this.game, p = g.player;
    c.fireT = 0.2;
    c.model.play('shoot', 0.04, true); c.model.setTimeScale(1.6);
    const hit = shootPlayer(g, c, c.held, d, c.swat ? 'smg' : 'pistol', c.swat ? 1.25 : 1.1, _a, _b);
    if (c.barkT <= 0 && Math.random() < 0.2) this.bark(c, pickLine(LINES.shoot));
    if (!hit) return;
    if (p.vehicle) p.vehicle.health -= 2.2;
    else g.hurtPlayer(c.swat ? 4.5 : 5 + level * 0.4, 'shot by police');
  }

  private shoot(c: Cop, d: number, level: number) {
    const g = this.game, p = g.player;
    c.cd = Math.max(0.35, 1.15 - level * 0.13) * (0.75 + Math.random() * 0.6);
    c.fireT = 0.26;
    c.model.play('shoot', 0.04, true);
    const from = new THREE.Vector3();
    if (!c.held.muzzleWorld(from)) from.set(c.position.x + Math.sin(c.yaw) * 0.5, c.position.y + 1.4, c.position.z + Math.cos(c.yaw) * 0.5);
    const mv = p.vehicle ? Math.min(0.28, Math.abs(p.vehicle.speed) * 0.012) : Math.min(0.3, p.moveSpeed * 0.04);
    const acc = THREE.MathUtils.clamp(0.52 - d * 0.0105 - mv + level * 0.03, 0.07, 0.6);
    const hit = Math.random() < acc;
    const sp = hit ? 0.35 : 3.8;
    const to = new THREE.Vector3(p.position.x + (Math.random() - 0.5) * sp, p.position.y + p.targetY + (Math.random() - 0.5) * sp * 0.6, p.position.z + (Math.random() - 0.5) * sp);
    g.bus.emit('shot', { from, to, weapon: 'pistol', byPlayer: false, hit });
    (g as any).fx?.emit?.('muzzle', from, { dir: to.clone().sub(from).normalize() });
    if (c.barkT <= 0 && Math.random() < 0.3) this.bark(c, pickLine(LINES.shoot));
    if (!hit) return;
    if (p.vehicle) p.vehicle.health -= 2.2;
    else g.hurtPlayer(6 + level, 'shot by police');
  }

  /** push transform + pick the clip */
  private present(c: Cop, dt: number, speed: number) {
    const o = c.model.object;
    o.position.copy(c.position);
    o.rotation.y = c.yaw;
    c.moveV += (speed - c.moveV) * Math.min(1, 10 * dt);
    if (POLICE_V2 && c.mode === 'combat') { if (c.fireT <= 0) pose(c, c.moveV, c.turn.st !== 0); }
    else if (c.fireT > 0 || c.hitT > 0) { /* one-shot owns the pose */ }
    else if (c.mode === 'combat' && c.sees && c.moveV < 0.6 && c.held.shown) c.model.play('aim', 0.12);
    else c.model.locomote(c.moveV, 0.15);
    c.model.update(dt);
  }
}
