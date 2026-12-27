import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { Actors, present, type Gunman } from './Actors';
import { Markers } from './Markers';
import { TargetRegistry } from './Targets';
import { laneNear, sidewalkNear, dist2, P, type Vec } from './Geo';
import type { Missions } from './Missions';

type Outcome = false | 'win' | 'lose' | 'cancel';
interface Act {
  id: string; title: string; color: string;
  /** player has shown interest (otherwise auto-cancel after ENGAGE_S) */
  engaged: boolean;
  t: number;
  text(): string;
  update(dt: number): Outcome;
  target(): Vec | null;
  reward: { cash: number; respect: number };
  loseText?: string;
}

const ENGAGE_S = 28;
const KINDS = ['racer', 'armored', 'gang', 'runaway', 'package'] as const;

/**
 * Free-roam dynamic events near the player every ~90-150 s when no mission is running:
 * street racer challenge, armoured truck, gang shootout, runaway stolen car, package drop.
 */
export class Activities implements System {
  private actors: Actors;
  private markers: Markers;
  private cur: Act | null = null;
  private mks: number[] = [];
  private nextIn = 75 + Math.random() * 30;
  private last = '';

  constructor(private game: Game) {
    (game as any).activities = this;
    const targets = (game as any).targets ?? new TargetRegistry();
    (game as any).targets = targets;
    this.actors = new Actors(game, targets);
    this.markers = this.missions?.markers ?? new Markers(game);
    game.bus.on('mission', (e) => { if (e.kind === 'start' && this.cur) this.end('cancel', true); });
  }

  private get missions(): Missions | undefined { return (this.game as any).missions; }
  get active() { return !!this.cur; }
  /** the player's work, not a traffic accident */
  private mine(v: Vehicle): boolean { return (this.game as any).damage?.blamed?.(v) ?? true; }

  /** Start a specific event now (debug / cheats): kind in racer|armored|gang|runaway|package */
  trigger(kind?: string) {
    if (this.cur) this.end('cancel', true);
    const k = (KINDS as readonly string[]).includes(kind ?? '') ? kind! : KINDS[Math.floor(Math.random() * KINDS.length)];
    const act = this.make(k);
    if (!act) return;
    this.cur = act;
    this.last = k;
    this.game.bus.emit('toast', { big: act.title, small: act.text() });
    this.game.bus.emit('mission', { kind: 'activity', id: act.id, text: 'start' });
  }

  private mark(x: number, z: number, o: Parameters<Markers['add']>[2]) { const id = this.markers.add(x, z, o); this.mks.push(id); return id; }

  private make(kind: string): Act | null {
    const g = this.game, pp = g.player.position, A = this.actors;
    const fwd = new THREE.Vector3(-Math.sin(g.camYaw), 0, -Math.cos(g.camYaw));
    switch (kind) {
      case 'racer': {
        // finish: a junction 420-620 m away
        let fin: Vec = { x: 0, z: 0 };
        for (let i = 0; i < 30; i++) {
          const x = (Math.floor(Math.random() * 13) - 6) * P, z = (Math.floor(Math.random() * 13) - 6) * P;
          const d = Math.hypot(x - pp.x, z - pp.z);
          fin = { x, z };
          if (d > 420 && d < 620) break;
        }
        const s = A.freeSpot(pp.x + fwd.x * 30, pp.z + fwd.z * 30, 12, 40);
        const kind = ['race', 'sports', 'muscle'][Math.floor(Math.random() * 3)];
        const car = A.spawnCar(kind, s, { color: 0xff3df0, drive: { goal: new THREE.Vector3(fin.x, 0, fin.z), cruise: 25, aggression: 0.7, launch: 4 } });
        this.mark(fin.x, fin.z, { color: '#ff3df0', height: 120, radius: 4 });
        this.mark(0, 0, { kind: 'chevron', color: '#ff3df0', follow: () => (present(car) ? { x: car.position.x, y: car.position.y + 2.6, z: car.position.z } : null) });
        return {
          id: 'racer', title: 'STREET RACER', color: '#ff3df0', engaged: false, t: 0, reward: { cash: 1200, respect: 40 }, loseText: `the ${car.spec.name} got there first`,
          text: () => `Beat the ${car.spec.name} to the pink beacon — $1,200`,
          update: (dt) => {
            const v = g.player.vehicle;
            if (v && car.position.distanceTo(pp) < 70) this.cur!.engaged = true;
            if (car.destroyed) return this.mine(car) ? 'win' : 'cancel';
            if (dist2(pp, fin) < 15 && v) return 'win';
            if (dist2(car.position, fin) < 18) return 'lose';
            if (car.position.distanceTo(pp) > 420 || this.cur!.t > 170) return 'cancel';
            void dt;
            return false;
          },
          target: () => fin,
        };
      }
      case 'armored': {
        const s = A.freeSpot(pp.x, pp.z, 120, 200);
        const truck = A.spawnCar('truck', s, { color: 0x24402c, health: 320, drive: { cruise: 10, launch: 6 } });
        let hitOnce = false;
        this.mark(0, 0, { kind: 'chevron', color: '#ffd84a', radius: 3, follow: () => (present(truck) ? { x: truck.position.x, y: truck.position.y + 4.2, z: truck.position.z } : null) });
        return {
          id: 'armored', title: 'ARMOURED TRUCK', color: '#ffd84a', engaged: false, t: 0, reward: { cash: 3200, respect: 60 },
          text: () => (truck.health < 320 ? `Crack the armoured truck  ·  ${Math.max(0, Math.round((truck.health / 320) * 100))}% armour` : 'Armoured truck nearby — crack it open for the cash'),
          update: () => {
            if (truck.position.distanceTo(pp) < 90) this.cur!.engaged = true;
            if (!hitOnce && truck.health < 315 && this.mine(truck)) {
              hitOnce = true;
              g.wanted.addHeat(60);
              const d = A.drivers.get(truck);
              if (d) { d.aggression = 0.6; d.cruise = 16; }
            }
            if (truck.destroyed) { if (!hitOnce) return 'cancel'; g.wanted.addHeat(120); return 'win'; }
            if (truck.position.distanceTo(pp) > 400 || this.cur!.t > 170) return 'cancel';
            return false;
          },
          target: () => truck.position,
        };
      }
      case 'gang': {
        const c = laneNear(pp.x, pp.z, 90, 160);
        const jx = City.snapRoad(c.x), jz = City.snapRoad(c.z);
        const a: Gunman[] = [], b: Gunman[] = [];
        const off = 11.5;
        for (let i = 0; i < 3; i++) {
          a.push(A.spawnGunman(jx + off, jz + off + i * 4, { hostile: false, tint: 0x7a1a1a, accuracy: 0.3, range: 65, health: 70 }));
          b.push(A.spawnGunman(jx - off, jz - off - i * 4, { hostile: false, tint: 0x1a2a7a, accuracy: 0.3, range: 65, health: 70 }));
        }
        const all = [...a, ...b];
        const refoe = () => {
          for (const gm of a) if (!gm.foe || !gm.foe.alive) gm.foe = b.find((x) => x.alive) ?? null;
          for (const gm of b) if (!gm.foe || !gm.foe.alive) gm.foe = a.find((x) => x.alive) ?? null;
        };
        refoe();
        const chev = new Map<Gunman, number>();
        for (const gm of all) chev.set(gm, this.mark(0, 0, { kind: 'chevron', color: '#ff4040', radius: 1.3, follow: () => ({ x: gm.position.x, y: gm.alive ? gm.position.y + 2.5 : -50, z: gm.position.z }) }));
        let joined = false;
        return {
          id: 'gang', title: 'GANG SHOOTOUT', color: '#ff4040', engaged: false, t: 0, reward: { cash: 1600, respect: 55 },
          text: () => `Clear the corner — ${all.filter((x) => x.alive).length} gangsters left`,
          update: () => {
            refoe();
            const near = Math.hypot(jx - pp.x, jz - pp.z);
            if (near < 80) this.cur!.engaged = true;
            if (!joined && (near < 28 || all.some((x) => x.hostile))) { joined = true; for (const gm of all) gm.hostile = true; g.bus.emit('toast', { big: 'THEY SPOTTED YOU', small: 'both crews are shooting at you now' }); }
            for (const gm of all) g.frameBlips.push({ x: gm.position.x, z: gm.position.z, color: gm.alive ? '#ff4040' : '#552222' });
            if (all.every((x) => !x.alive)) return this.cur!.engaged ? 'win' : 'cancel';
            if (near > 320 || this.cur!.t > 170) return 'cancel';
            return false;
          },
          target: () => ({ x: jx, z: jz }),
        };
      }
      case 'runaway': {
        const s = A.freeSpot(pp.x, pp.z, 90, 140);
        const away = new THREE.Vector3(THREE.MathUtils.clamp(s.x * 2 - pp.x, -City.EXTENT + 30, City.EXTENT - 30), 0, THREE.MathUtils.clamp(s.z * 2 - pp.z, -City.EXTENT + 30, City.EXTENT - 30));
        const car = A.spawnCar('sports', s, { color: 0xe6c619, drive: { goal: away, cruise: 22, aggression: 0.9, launch: 14 } });
        const yaw = s.yaw ?? 0, bx = -Math.sin(yaw), bz = -Math.cos(yaw);
        const cops: Vehicle[] = [];
        for (let i = 1; i <= 2; i++) cops.push(A.spawnCar('police', { x: s.x + bx * 16 * i, z: s.z + bz * 16 * i, yaw }, { siren: true, drive: { goal: car.position.clone(), cruise: 24, aggression: 0.6, launch: 12 } }));
        this.mark(0, 0, { kind: 'chevron', color: '#ff4040', follow: () => (present(car) ? { x: car.position.x, y: car.position.y + 2.6, z: car.position.z } : null) });
        let retarget = 0;
        return {
          id: 'runaway', title: 'STOLEN CAR', color: '#ff4040', engaged: false, t: 0, reward: { cash: 1000, respect: 45 },
          text: () => `Wreck the stolen yellow ${car.spec.name} — $1,000 bounty`,
          update: (dt) => {
            if (car.position.distanceTo(pp) < 90) this.cur!.engaged = true;
            retarget -= dt;
            if (retarget <= 0) {
              retarget = 0.6;
              for (const c of cops) { const d = A.drivers.get(c); if (d) d.goal = car.position.clone(); }
              const d = A.drivers.get(car);
              if (d && dist2(car.position, away) < 40) d.goal = new THREE.Vector3(-away.x * 0.5, 0, -away.z * 0.5);
            }
            if (car.destroyed) return this.mine(car) ? 'win' : 'cancel';
            if (car.position.distanceTo(pp) > 420 || this.cur!.t > 140) return 'cancel';
            return false;
          },
          target: () => car.position,
        };
      }
      case 'package': {
        const s = sidewalkNear(pp.x, pp.z, 120, 240);
        this.mark(s.x, s.z, { color: '#7dff8a', height: 70, radius: 1.6 });
        return {
          id: 'package', title: 'PACKAGE DROP', color: '#7dff8a', engaged: true, t: 0, reward: { cash: 700, respect: 25 }, loseText: 'someone else grabbed it',
          text: () => `Grab the package before it's gone  ·  ${Math.max(0, Math.ceil(60 - this.cur!.t))} s`,
          update: () => {
            const rad = g.player.vehicle ? 4.5 : 2.5;
            if (dist2(pp, s) < rad) {
              const w = (g as any).weapons;
              const pick = [['smg', 80], ['shotgun', 16], ['rifle', 60], ['rpg', 3]][Math.floor(Math.random() * 4)] as [string, number];
              w?.give(pick[0], pick[1]);
              g.bus.emit('toast', { big: 'PACKAGE', small: `+${pick[1]} ${pick[0].toUpperCase()} ammo` });
              return 'win';
            }
            return this.cur!.t > 60 ? 'lose' : false;
          },
          target: () => s,
        };
      }
    }
    return null;
  }

  private end(o: Outcome, quiet = false) {
    const a = this.cur;
    if (!a) return;
    this.cur = null;
    for (const m of this.mks) this.markers.remove(m);
    this.mks.length = 0;
    this.actors.clear();
    const m = this.missions;
    if (!m?.active) { m?.hud.setObjective(null, '', ''); m?.hud.pointAt(null); }
    if (quiet) return;
    const g = this.game;
    if (o === 'win') {
      g.bus.emit('cash', { amount: a.reward.cash, reason: a.title.toLowerCase() });
      const up = m?.progress.addRespect(a.reward.respect);
      if (m) { m.progress.activities++; m.progress.save(); }
      g.bus.emit('toast', { big: `${a.title} — DONE`, small: `+$${a.reward.cash.toLocaleString()}  ·  +${a.reward.respect} respect${up ? `  ·  RANK UP: ${up.toUpperCase()}` : ''}` });
    } else if (o === 'lose') g.bus.emit('toast', { big: `${a.title} — MISSED`, small: a.loseText ?? 'better luck next time' });
    else g.bus.emit('toast', { big: '', small: `${a.title.toLowerCase()} — the moment passed` });
    g.bus.emit('mission', { kind: 'activity', id: a.id, text: String(o) });
  }

  fixedUpdate(dt: number) { this.actors.fixedUpdate(dt); }

  update(dt: number) {
    const g = this.game, m = this.missions;
    this.actors.update(dt);
    if (this.cur) {
      const a = this.cur;
      if (m?.active) { this.end('cancel', true); return; }
      a.t += dt;
      if (g.dead) { this.end('lose'); return; }
      let o: Outcome = false;
      try { o = a.update(dt); } catch (e) { g.errors.push('activity: ' + String((e as Error)?.stack ?? e)); o = 'cancel'; }
      if (!o && !a.engaged && a.t > ENGAGE_S) o = 'cancel';
      if (o) { this.end(o); return; }
      const t = a.target();
      if (t) g.frameBlips.push({ x: t.x, z: t.z, color: a.color });
      m?.hud.setObjective('STREET EVENT', a.color, a.text());
      m?.hud.pointAt(t, a.color);
      return;
    }
    if (!g.started || g.dead || m?.active || g.autopilot.active || g.wanted.level > 0 || (g as any).flying) return;
    this.nextIn -= dt;
    if (this.nextIn > 0) return;
    this.nextIn = 90 + Math.random() * 60;
    const pool = KINDS.filter((k) => k !== this.last);
    this.trigger(pool[Math.floor(Math.random() * pool.length)]);
  }
}
