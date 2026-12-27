import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Act, Ped, Pedestrians } from './Pedestrians';
import type { ClipKey } from '../entities/CharacterModel';
import { rnd } from './PedBehaviors';

type IncKind = 'blast' | 'crash' | 'wreck' | 'body' | 'chase';
interface Incident { x: number; z: number; kind: IncKind; age: number; film: number; gather: number }

const FLEE_RANGE = 35, SCREAMS = ['AAAH!', 'RUN!', 'Oh my god!', 'Help!', 'Get down!', 'Someone call the cops!'];
const BUMP = ['Watch it!', 'Hey! Watch it!', 'Back off, pal!', 'Are you blind?!'];
const FREE_ACT: Act[] = ['none', 'stand', 'wait', 'sit', 'watch'];

/** Event-driven crowd reactions: gunfire, blasts, crashes, bodies and wrecks (flee / film / gather), aimed weapons (cower),
 *  shoulder bumps, carjacked drivers and runners from abandoned cars. Bus subscriptions live here. */
export class Crowd {
  incidents: Incident[] = [];
  private fighters: Ped[] = [];
  private aiNear = new Set<Vehicle>();
  private incCd = 0;
  private cowerCd = 0;
  private lastScream = -9;
  private _v = new THREE.Vector3();
  private chaseCd = 0;
  private airT = 0;
  private gapT = 0;
  private cheerCd = 0;

  constructor(private game: Game, private ps: Pedestrians) {
    const bus = game.bus;
    bus.on('shot', (e) => {
      ps.scare(e.from, FLEE_RANGE, e.to);
      this.lookAround(e.to, FLEE_RANGE, FLEE_RANGE + 30, 0.3);
    });
    bus.on('explosion', (e) => {
      ps.scare(e.position, 14 + e.radius);
      this.lookAround(e.position, 14 + e.radius, 70, 0.5);
      this.addIncident(e.position.x, e.position.z, 'blast');
    });
    bus.on('impact', (e) => {
      if (e.force <= 8000) return;
      ps.scare(e.point, 12);
      this.lookAround(e.point, 12, 45, 0.3);
      if (e.force > 14000) this.addIncident(e.point.x, e.point.z, 'crash');
    });
    bus.on('pedHit', (e) => { if (e.killed) this.addIncident(e.position.x, e.position.z, 'body'); });
    bus.on('vehicleDestroyed', (e) => this.addIncident(e.vehicle.position.x, e.vehicle.position.z, 'wreck'));
    bus.on('driverFled', (e) => this.runnerFrom(e.vehicle, false));
    bus.on('playerEnterVehicle', (e) => { if (this.aiNear.has(e.vehicle)) this.runnerFrom(e.vehicle, true); });
  }

  forget(p: Ped) {
    p.inc = null;
    const i = this.fighters.indexOf(p);
    if (i >= 0) this.fighters.splice(i, 1);
  }

  /** a short panic shout (rate limited, only near the player) */
  scream(p: Ped) {
    const t = this.game.time;
    if (t - this.lastScream < 0.8 || Math.random() > 0.4) return;
    if (p.position.distanceToSquared(this.game.player.position) > 50 * 50) return;
    this.lastScream = t;
    this.ps.beh.say(p, SCREAMS[(Math.random() * SCREAMS.length) | 0]);
  }

  /** stop a free ped on the spot for an activity (leaves any walking group) */
  private halt(p: Ped, act: Act, dur: number, yaw: number | null, clip: ClipKey | null): boolean {
    if (p.state !== 'walk' && p.state !== 'idle') return false;
    if (!FREE_ACT.includes(p.act)) return false;
    if (p.act === 'none' && p.mode === 'direct' && p.arrive) return false;
    if (p.group) this.ps.beh.leaveGroup(p);
    this.ps.beh.setAct(p, act, dur, yaw, clip);
    return true;
  }

  /** peds between r0 and r1 turn to look at a loud event instead of fleeing */
  private lookAround(at: THREE.Vector3, r0: number, r1: number, prob: number) {
    for (const p of this.ps.peds) {
      const dx = at.x - p.position.x, dz = at.z - p.position.z, d2 = dx * dx + dz * dz;
      if (d2 < r0 * r0 || d2 > r1 * r1 || Math.random() > prob) continue;
      const yaw = Math.atan2(dx, dz);
      if (p.act === 'stand' || p.act === 'wait' || p.act === 'sit' || p.act === 'watch') { p.lookYaw = yaw; continue; }
      if (p.act === 'none' && p.state === 'walk' && p.mode === 'ring') this.halt(p, 'look', rnd(1.2, 2.8), yaw, null);
    }
  }

  private addIncident(x: number, z: number, kind: IncKind) {
    if (this.incidents.length > 5) this.incidents.shift();
    this.incidents.push({ x, z, kind, age: 0, film: 0, gather: 0 });
  }

  update(dt: number) {
    const g = this.game, pp = g.player.position, pv = g.player.vehicle;
    // remember which AI cars are close enough to be stolen (the driver is gone from the car by the time the enter event fires)
    this.aiNear.clear();
    for (const v of g.vehicles) {
      if (v.driver !== 'ai' || v.siren || v.destroyed) continue;
      const dx = v.position.x - pp.x, dz = v.position.z - pp.z;
      if (dx * dx + dz * dz < 64) this.aiNear.add(v);
    }
    this.updateFighters(dt);
    if (!pv && !g.dead) this.bumps();

    this.chase(dt);
    this.stunt(dt, pv);
    this.cowerCd -= dt;
    if (this.cowerCd <= 0) { this.cowerCd = 0.25; this.cower(pv); }

    for (const inc of this.incidents) inc.age += dt;
    while (this.incidents.length && this.incidents[0].age > 28) this.incidents.shift();
    this.incCd -= dt;
    if (this.incCd <= 0 && this.incidents.length) { this.incCd = 0.4; for (const inc of this.incidents) this.joiners(inc); }
  }

  // ------------------------------------------------------------------ onlookers
  private joiners(inc: Incident) {
    const wantFilm = inc.kind === 'blast' || inc.kind === 'crash' || inc.kind === 'chase';
    const cap = inc.kind === 'chase' ? 6 : 4;
    if (inc.kind === 'chase') {
      const pp = this.game.player.position;
      for (const p of this.ps.peds) if (p.act === 'film' && p.inc === inc) p.lookYaw = Math.atan2(pp.x - p.position.x, pp.z - p.position.z);
    }
    for (const p of this.ps.peds) {
      if (p.state !== 'walk' || p.act !== 'none' || p.mode !== 'ring' || p.inc || p.jog || p.group?.leader !== p && p.group) continue;
      const dx = p.position.x - inc.x, dz = p.position.z - inc.z, d2 = dx * dx + dz * dz;
      if (d2 > 55 * 55 || d2 < 3 * 3 || Math.random() > 0.1) continue;
      if (inc.kind === 'chase' && Math.random() < 0.15) continue;
      const film = wantFilm ? Math.random() < (inc.kind === 'chase' ? 1 : 0.7) : inc.kind === 'wreck' ? Math.random() < 0.35 : Math.random() < 0.15;
      if (film && inc.film < cap && inc.age > 0.8) { inc.film++; this.joinFilm(p, inc, dx, dz, Math.sqrt(d2)); }
      else if (!film && inc.gather < 7 && inc.age > 2.5) { inc.gather++; this.joinGather(p, inc, dx, dz); }
      else continue;
      return; // one new onlooker per sweep keeps the crowd forming gradually
    }
  }

  private joinFilm(p: Ped, inc: Incident, dx: number, dz: number, d: number) {
    const D = rnd(30, 45), k = d < 1 ? 0 : D / d;
    const t = this.ps.walkable(inc.x + dx * k, inc.z + dz * k, this._v);
    const tx = t.x, tz = t.z;
    this.ps.goTo(p, tx, tz, (q) => {
      q.inc = inc;
      this.ps.beh.setAct(q, 'film', rnd(12, 20), Math.atan2(inc.x - q.position.x, inc.z - q.position.z), 'aim');
      this.ps.beh.addPhone(q);
    }, 2.1);
    p.inc = inc;
  }

  private joinGather(p: Ped, inc: Incident, dx: number, dz: number) {
    const a = Math.atan2(dx, dz) + rnd(-0.9, 0.9), r = rnd(4, 8);
    const t = this.ps.walkable(inc.x + Math.sin(a) * r, inc.z + Math.cos(a) * r, this._v);
    const tx = t.x, tz = t.z;
    this.ps.goTo(p, tx, tz, (q) => {
      q.inc = inc;
      this.ps.beh.setAct(q, 'gather', rnd(14, 22), Math.atan2(inc.x - q.position.x, inc.z - q.position.z));
      if (Math.random() < 0.3) this.ps.beh.say(q, inc.kind === 'body' ? 'Is he okay?!' : 'Anyone hurt?');
    }, 1.7);
    p.inc = inc;
  }

  // ------------------------------------------------------------------ 3+ star chases get filmed from a distance
  private chase(dt: number) {
    const g = this.game, lvl = ((g as any).wanted?.level ?? 0) as number;
    let c = this.incidents.find((i) => i.kind === 'chase');
    if (lvl < 3 || g.dead) { if (c) this.incidents.splice(this.incidents.indexOf(c), 1); return; }
    const pp = g.player.position;
    if (!c) { this.addIncident(pp.x, pp.z, 'chase'); this.chaseCd = 3; return; }
    this.chaseCd -= dt;
    if (this.chaseCd <= 0) {
      this.chaseCd = 3;
      c.x = pp.x; c.z = pp.z; c.age = 0.9;
      let n = 0;
      for (const p of this.ps.peds) if (p.act === 'film' && p.inc === c) n++;
      c.film = n; // finished filmers free their slots again
    }
  }

  // ------------------------------------------------------------------ big jumps near people get a reaction
  private stunt(dt: number, pv: Vehicle | null) {
    this.cheerCd -= dt;
    if (!pv) { this.airT = 0; this.gapT = 0; return; }
    const p = pv.position, h = p.y - this.game.city.heightAt(p.x, p.z), vy = pv.body.linvel().y;
    if (h > 1.6 && (Math.abs(vy) > 0.8 || this.airT === 0) && Math.abs(pv.speed) > 5) { this.airT += dt; this.gapT = 0; return; }
    if (this.airT <= 0) return;
    this.gapT += dt;
    if (this.gapT < 0.25) { this.airT += dt; return; }
    const t = this.airT;
    this.airT = 0; this.gapT = 0;
    if (t < 1.0 || this.cheerCd > 0) return;
    this.cheerCd = 6;
    const at = pv.position, lines = ['Did you see that?!', 'Woo! Send it!', 'Insane!', 'Whoa!'];
    let said = 0;
    for (const q of this.ps.peds) {
      const dx = at.x - q.position.x, dz = at.z - q.position.z;
      if (dx * dx + dz * dz > 45 * 45 || Math.random() > 0.6) continue;
      const yaw = Math.atan2(dx, dz);
      if (q.act === 'stand' || q.act === 'wait' || q.act === 'sit' || q.act === 'watch') q.lookYaw = yaw;
      else if (q.act === 'none' && q.state === 'walk' && q.mode === 'ring') this.halt(q, 'look', rnd(1.5, 3), yaw, null);
      else continue;
      if (said < 2 && q.position.distanceToSquared(this.game.player.position) < 40 * 40) { this.ps.beh.say(q, lines[(Math.random() * lines.length) | 0]); said++; }
    }
  }

  // ------------------------------------------------------------------ weapon aimed at civilians
  private cower(pv: Vehicle | null) {
    const g = this.game, w = (g as any).weapons;
    if (pv || g.dead || !w?.aiming) return;
    const pp = g.player.position, fx = Math.sin(g.player.facing), fz = Math.cos(g.player.facing);
    for (const p of this.ps.peds) {
      const dx = p.position.x - pp.x, dz = p.position.z - pp.z, d2 = dx * dx + dz * dz;
      if (d2 > 64 || d2 < 0.25) continue;
      if (p.room >= 0 && p.standKind === 'clerk') continue; // clerks raise their hands instead (PedInterior)
      if (p.act === 'cower') { p.timer += 0.25; p.actT = p.timer > 12 ? 0 : Math.max(p.actT, 2); continue; }
      if (p.state !== 'walk' && p.state !== 'idle') continue;
      const d = Math.sqrt(d2);
      if ((dx * fx + dz * fz) / d < 0.94) continue;
      if (this.halt(p, 'cower', 3, Math.atan2(-dx, -dz), 'hit')) {
        p.timer = 0;
        if (Math.random() < 0.5) this.ps.beh.say(p, ["Don't shoot!", 'Please, no!', 'Take it, take anything!'][(Math.random() * 3) | 0]);
      }
    }
  }

  // ------------------------------------------------------------------ bumped by the player on foot
  private bumps() {
    const g = this.game, pp = g.player.position;
    if (g.player.moveSpeed < 1.2) return;
    for (const p of this.ps.peds) {
      if (p.bumpCd > 0) { p.bumpCd -= 1 / 60; continue; }
      const dx = pp.x - p.position.x, dz = pp.z - p.position.z;
      if (dx * dx + dz * dz > 0.64 || Math.abs(pp.y - p.position.y) > 1.5) continue;
      if (!this.halt(p, 'angry', 1.8, Math.atan2(dx, dz), 'punch')) continue;
      p.bumpCd = 10;
      this.ps.beh.say(p, BUMP[(Math.random() * BUMP.length) | 0]);
      break;
    }
  }

  // ------------------------------------------------------------------ drivers
  /** Driver climbing out of an abandoned (fled) or stolen car. */
  private runnerFrom(v: Vehicle, carjack: boolean) {
    const left = new THREE.Vector3(1, 0, 0).applyQuaternion(v.quaternion);
    const x = v.position.x + left.x * (v.spec.hx + 0.9), z = v.position.z + left.z * (v.spec.hx + 0.9);
    const pp = this.game.player.position;
    const fight = carjack && Math.random() < 0.15;
    const p = this.ps.spawnAt(x, z, Math.atan2(left.x, left.z), Math.random() < 0.25 ? 'business' : 'casual', (q) => {
      q.speed = 1.2;
      if (fight) {
        this.ps.beh.setAct(q, 'fight', 6, null, 'run');
        q.lookYaw = null;
        this.fighters.push(q);
      }
    });
    if (!p) return;
    if (fight) { this.ps.beh.say(p, 'Hey! That is my car!'); return; }
    this.ps.panic(p, x - pp.x, z - pp.z, rnd(7, 10));
    if (carjack) this.ps.beh.say(p, 'Carjacker! Help!');
  }

  private updateFighters(dt: number) {
    const g = this.game, pl = g.player;
    for (let i = this.fighters.length - 1; i >= 0; i--) {
      const f = this.fighters[i];
      if (!this.ps.peds.includes(f) || !f.alive || f.act !== 'fight') { this.fighters.splice(i, 1); continue; }
      if (f.actT <= 0 || g.dead) {
        this.fighters.splice(i, 1);
        this.ps.panic(f, f.position.x - pl.position.x, f.position.z - pl.position.z, 6);
        continue;
      }
      const dx = pl.position.x - f.position.x, dz = pl.position.z - f.position.z, d = Math.hypot(dx, dz);
      f.yaw += Math.atan2(Math.sin(Math.atan2(dx, dz) - f.yaw), Math.cos(Math.atan2(dx, dz) - f.yaw)) * Math.min(1, 10 * dt);
      f.cd -= dt;
      if (d > 1.4) {
        const sp = 3.6 * dt, t = this.ps.walkable(f.position.x + (dx / d) * sp, f.position.z + (dz / d) * sp, this._v);
        f.position.x = t.x; f.position.z = t.z;
        f.clip = 'run';
        f.cur = 3.6;
      } else {
        f.clip = 'punch'; f.cur = 0;
        if (f.cd <= 0) { f.cd = 1.8; if (!pl.vehicle) g.hurtPlayer(3, 'beaten up'); }
      }
    }
  }
}
