import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, LOOKS, randomLook } from '../entities/CharacterModel';
import { HeldWeapon } from '../entities/HeldWeapons';
import { Ragdoll } from '../entities/Ragdoll';
import { City } from '../world/City';
import type { Target } from '../missions/Targets';
import { blockedStep, findCover, groundAt, los, relocateOutside } from './Cover';
import { COMBAT_V2, fireDirector } from './FireDirector';
import { brawl, burstOf, fighterState, passes, pose, shootPlayer, stagger, suppress, type Fighter } from './FightMoves';

export type Faction = 'gang' | 'merc' | 'police';
type State = 'idle' | 'advance' | 'cover' | 'flank' | 'flee' | 'yield';

interface Member extends Target, Fighter {
  readonly hostile: boolean;
  model: CharacterModel; held: HeldWeapon; female: boolean; squad: Squad; idx: number;
  yaw: number; health: number; state: State; home: THREE.Vector3; cover: THREE.Vector3 | null; coverT: number;
  cd: number; sees: boolean; losT: number; noLos: number; side: number; sideT: number; limpT: number; disarmed: boolean;
  fireT: number; hitT: number; moveV: number; t: number; deadT: number;
  popT: number; popped: boolean; strafeT: number; lastShot: number; style: 'stand' | 'lean' | 'smoke' | 'pace' | 'talk'; lean: number; smokeT: number; paceT: number;
  /** out of the fight: 'flee' runs for it, 'yield' gave up (then robbed or left alone) */
  out: '' | 'flee' | 'yield'; outT: number; nadeT: number;
}
export interface Squad { district: string; wiped: boolean; id: number; faction: Faction; members: Member[]; center: THREE.Vector3; hostile: boolean; backup: boolean; shotsFired: number; size0: number; ambient: boolean; alertT: number; backupT: number; nap?: number }
interface Pooled { model: CharacterModel; held: HeldWeapon; female: boolean }

const TURF = new Set(['docks', 'neon', 'midtown']);
const P = City.PITCH, RH = City.BLOCK / 2 - City.SIDEWALK / 2;
const MAX_MEMBERS = 24;
const _a = new THREE.Vector3(), _b = new THREE.Vector3();
let nextId = 1;

/**
 * Faction combat AI for gang turf and missions. `game.combat.spawnSquad(pos, n, faction, {hostile})` -> Squad. Ambient gang squads idle in
 * groups in three districts (docks / neon / midtown), turn hostile when shot at or aimed at, take cover behind cars and walls, flank,
 * and call backup (alerts neighbouring squads; a reinforcement pair arrives once a squad is half down).
 */
export class Combat implements System {
  squads: Squad[] = [];
  private pool: Pooled[] = [];
  private ambientCd = 4;
  private clock = 0; // in-game hours
  private secs = 0;
  /** per turf district: recent squad wipes (game seconds) and the in-game hour its respawn lockout ends */
  turf: Record<string, { wipes: number[]; until: number }> = {};

  constructor(private game: Game) {
    (game as any).combat = this;
    fireDirector(game);
    game.bus.on('shot', (e) => { if (e.byPlayer) this.onPlayerShot(e.from, e.to); });
    game.bus.on('explosion', (e) => {
      for (const s of this.squads) for (const m of s.members) {
        if (m.state === undefined || !m.alive) continue;
        const d = m.position.distanceTo(e.position), r = e.radius * 1.2;
        if (d < r) m.damage(220 * (1 - d / r), _a.copy(m.position).sub(e.position).setY(0).normalize());
        else if (d < 35 && !(this.game as any).damage?.innocent) this.alert(s);
      }
    });
  }

  private get targets(): any { return (this.game as any).targets; }
  private ground(x: number, z: number) { return this.game.city.heightAt(x, z); }

  // ------------------------------------------------------------------------------------------ API
  spawnSquad(pos: THREE.Vector3, n = 3, faction: Faction = 'gang', o: { hostile?: boolean; health?: number; ambient?: boolean } = {}): Squad {
    const c0 = relocateOutside(this.game, pos.x, pos.z); pos = new THREE.Vector3(c0.x, pos.y, c0.z);
    const sq: Squad = { district: this.game.city.districtAt(pos.x, pos.z).key, wiped: false, id: nextId++, faction, members: [], center: pos.clone(), hostile: false, backup: false, shotsFired: 0, size0: n, ambient: !!o.ambient, alertT: 0, backupT: -1 };
    for (let i = 0; i < n && this.count() < MAX_MEMBERS; i++) {
      const a = Math.random() * Math.PI * 2, r = n > 1 ? 1.2 + Math.random() * 2.4 : 0;
      const ro = relocateOutside(this.game, pos.x + Math.sin(a) * r, pos.z + Math.cos(a) * r), x = ro.x, z = ro.z;
      sq.members.push(this.make(sq, i, new THREE.Vector3(x, groundAt(this.game, x, z, pos.y), z), Math.random() * 6.28, o.health ?? 70));
    }
    this.squads.push(sq);
    if (o.hostile) this.alert(sq);
    return sq;
  }

  despawnSquad(sq: Squad) {
    for (const m of [...sq.members]) this.release(m);
    const i = this.squads.indexOf(sq);
    if (i >= 0) this.squads.splice(i, 1);
  }

  count() { let n = 0; for (const s of this.squads) for (const m of s.members) if (m.alive) n++; return n; }

  debug() {
    return {
      members: this.count(), pool: this.pool.length,
      squads: this.squads.map((s) => ({ id: s.id, faction: s.faction, hostile: s.hostile, alive: s.members.filter((m) => m.alive).length, of: s.size0, ambient: s.ambient, backup: s.backup, shotsFired: s.shotsFired, states: s.members.map((m) => (m.alive ? m.state : 'dead')),
        detail: s.members.map((m) => ({ state: m.alive ? m.state : 'dead', style: m.style, hasLOS: m.sees, dist: +Math.hypot(this.game.player.position.x - m.position.x, this.game.player.position.z - m.position.z).toFixed(1), lastShotAgo: +(this.game.time - m.lastShot).toFixed(1), cover: m.cover ? [+m.cover.x.toFixed(1), +m.cover.z.toFixed(1)] : null, weapon: m.disarmed ? null : m.held.shown, popped: m.popped, y: +m.position.y.toFixed(2) })) })),
    };
  }

  // ------------------------------------------------------------------------------------------ creation
  private take(f: Faction): Pooled {
    let e = this.pool.pop();
    if (!e) {
      const female = Math.random() < 0.2;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      e = { model, held: new HeldWeapon(model, ['pistol', 'smg']), female };
    }
    e.model.applyLook(f === 'police' ? (e.female ? LOOKS.officerF : LOOKS.officer) : randomLook(f === 'merc' ? 'worker' : 'gang', e.female));
    e.held.setHidden(false);
    e.model.object.visible = true;
    return e;
  }

  private make(sq: Squad, idx: number, pos: THREE.Vector3, yaw: number, hp: number): Member {
    const e = this.take(sq.faction), self = this;
    const m: Member = {
      position: pos.clone(), radius: 0.4, height: 1.8, alive: true, model: e.model, held: e.held, female: e.female, squad: sq, idx, yaw, health: hp,
      state: 'idle', home: pos.clone(), cover: null, coverT: 0, cd: 0.8 + Math.random(), sees: false, losT: 0, noLos: 0, side: Math.random() < 0.5 ? 1 : -1, sideT: 0,
      limpT: 0, disarmed: false, fireT: 0, hitT: 0, moveV: 0, t: Math.random() * 10, deadT: 0,
      ...fighterState(), out: '', outT: 0, nadeT: 4 + Math.random() * 6,
      popT: Math.random(), popped: false, strafeT: 0, lastShot: -99, style: (['stand', 'lean', 'smoke', 'pace', 'talk'] as const)[Math.floor(Math.random() * 5)], lean: 0.06 + Math.random() * 0.1, smokeT: Math.random() * 3, paceT: 1 + Math.random() * 3,
      get hostile() { return sq.hostile && !this.out; },
      damage(amount: number, dir: THREE.Vector3) { self.hurt(m, amount, dir); },
    };
    m.held.show(sq.faction === 'merc' ? 'smg' : 'pistol');
    if (!sq.hostile) m.held.setHidden(m.style === 'smoke' || m.style === 'talk'); // idle smokers / talkers keep hands free
    const o = m.model.object;
    o.position.copy(pos); o.rotation.set(0, yaw, 0);
    this.game.gfx.scene.add(o);
    m.model.play('idle', 0);
    this.targets?.add(m);
    return m;
  }

  private release(m: Member) {
    fireDirector(this.game).cancel(m.turn); m.crouched = false;
    this.targets?.remove(m);
    m.alive = false;
    m.model.object.parent?.remove(m.model.object);
    this.pool.push({ model: m.model, held: m.held, female: m.female });
    const i = m.squad.members.indexOf(m);
    if (i >= 0) m.squad.members.splice(i, 1);
  }

  // ------------------------------------------------------------------------------------------ events
  /** a player shot passing within 6 m of a squad (or hitting it) turns it hostile */
  private onPlayerShot(from: THREE.Vector3, to: THREE.Vector3) {
    const d = _a.copy(to).sub(from), len = d.length();
    if (len < 0.1) return;
    d.multiplyScalar(1 / len);
    for (const s of this.squads) {
      if (s.hostile) {
        if (COMBAT_V2) for (const m of s.members) if (m.alive && !m.out && passes(from, to, m.position) < 2.6) suppress(this.game, m, m.state === 'cover' ? 1.5 : 0.6);
        continue;
      }
      for (const m of s.members) {
        if (!m.alive) continue;
        const rel = _b.set(m.position.x - from.x, m.position.y + 1 - from.y, m.position.z - from.z);
        const t = rel.dot(d);
        if (t < 0 || t > len + 4) { if (rel.length() > 25) continue; }
        const perp = rel.addScaledVector(d, -Math.max(0, Math.min(len, t))).length();
        if (perp < 6) { this.alert(s); break; }
      }
    }
  }

  alert(s: Squad) {
    if (s.hostile) return;
    s.hostile = true; s.alertT = 0;
    const first = s.members.find((m) => m.alive);
    if (first) this.game.bus.emit('bark', { text: s.faction === 'police' ? 'Contact! Open fire!' : ['Get him!', 'He\'s got a gun!', 'You\'re dead!'][Math.floor(Math.random() * 3)], position: first.position.clone().setY(first.position.y + 2.1) });
    for (const m of s.members) { m.state = 'advance'; m.coverT = 0; if (!m.disarmed) m.held.setHidden(false); m.model.object.rotation.x = 0; }
    // call backup: neighbouring squads within 60 m join in
    for (const o of this.squads) if (o !== s && !o.hostile && o.faction === s.faction && o.center.distanceTo(s.center) < 60) this.alert(o);
  }

  /** back to hanging around where they stand (missions' own squads never calm down) */
  private calm(s: Squad) {
    s.hostile = false; s.backup = false; s.backupT = -1;
    for (const m of s.members) if (m.alive) { m.state = 'idle'; m.cover = null; m.noLos = 0; m.sees = false; m.home.copy(m.position); m.held.setHidden(m.style === 'smoke' || m.style === 'talk'); }
  }

  private hurt(m: Member, amount: number, dir: THREE.Vector3) {
    if (!m.alive) return;
    const g = this.game;
    if (COMBAT_V2 && m.out === 'yield' && !(g as any).damage?.innocent) g.bus.emit('crime', { kind: 'assault', heat: 15, position: m.position.clone() });
    m.health -= amount; m.hitT = 0.3;
    (g as any).fx?.emit?.('bloodPuff', m.position.clone().setY(m.position.y + 1.3), { dir });
    if (!(g as any).damage?.innocent) this.alert(m.squad); // (hit by traffic: nobody blames the player)
    const hy: number | undefined = (m as any).__hitY; (m as any).__hitY = undefined;
    if (hy !== undefined && m.health > 0) {
      if (hy < 0.85) m.limpT = 4;
      else if (hy < 1.5) { m.position.x += dir.x * 0.25; m.position.z += dir.z * 0.25; if (m.health < 30 && !m.disarmed && Math.random() < 0.45) { m.disarmed = true; m.held.setHidden(true); } }
    }
    if (m.health > 0) { if (COMBAT_V2) { stagger(g, m); if (m.out === 'yield') { m.out = 'flee'; m.outT = 0; } } else if (m.fireT <= 0) m.model.play('hit', 0.05, true); return; }
    m.alive = false;
    fireDirector(g).cancel(m.turn);
    this.targets?.remove(m);
    g.bus.emit('pedHit', { position: m.position.clone(), killed: true, byVehicle: false }); // Pickups: cash drop
    if (!(this.game as any).damage?.innocent) g.bus.emit('crime', { kind: 'gangKill', heat: 5, position: m.position.clone() });
    m.held.setHidden(true);
    const vel = _b.copy(dir).setY(0);
    if (vel.lengthSq() < 1e-4) vel.set(Math.sin(m.yaw), 0, Math.cos(m.yaw)).negate();
    vel.normalize().multiplyScalar(Math.min(12, 3 + amount * 0.06)).setY(Math.min(8, 3 + amount * 0.03));
    const entry: Pooled = { model: m.model, held: m.held, female: m.female };
    const sq = m.squad, i = sq.members.indexOf(m);
    const done = () => { m.model.object.parent?.remove(m.model.object); m.model.object.quaternion.identity(); this.pool.push(entry); const k = sq.members.indexOf(m); if (k >= 0) sq.members.splice(k, 1); };
    if (!Ragdoll.launch(m.model, m.position, vel, { hold: 12, remove: true, onDone: done })) { m.model.play('die', 0.05, true); setTimeout(done, 10000); }
    void i;
    if (COMBAT_V2) this.morale(sq, m);
    // half the squad down: radio for a reinforcement pair
    const alive = sq.members.filter((x) => x.alive).length;
    if (!sq.backup && sq.hostile && alive > 0 && alive <= sq.size0 / 2) { sq.backup = true; sq.backupT = 8; g.bus.emit('bark', { text: 'Send backup!', position: m.position.clone().setY(m.position.y + 2.1) }); }
  }

  // ------------------------------------------------------------------------------------------ frame
  update(dt: number) {
    const g = this.game, p = g.player, pp = p.position;
    this.ambientCd -= dt;
    this.secs += dt; this.clock += dt * (g.gfx.timeScale ?? 0);
    if (this.ambientCd <= 0) { this.ambientCd = 4; this.manageAmbient(); }
    const wp = (g as any).weapons;
    for (let si = this.squads.length - 1; si >= 0; si--) {
      const s = this.squads[si];
      if (s.backupT > 0) { s.backupT -= dt; if (s.backupT <= 0) this.reinforce(s); }
      let aliveN = 0, cx = 0, cz = 0, unseen = 1e9;
      for (const m of s.members) if (m.alive && !m.out) { aliveN++; if (m.noLos < unseen) unseen = m.noLos; cx += m.position.x; cz += m.position.z; }
      if (aliveN) { s.center.x = cx / aliveN; s.center.z = cz / aliveN; }
      const dC = Math.hypot(s.center.x - pp.x, s.center.z - pp.z);
      if (s.hostile && s.ambient && aliveN && unseen > 25) this.calm(s); // lost the player: the fight is over
      // hostile by aim: a drawn gun inside 12 m
      if (!s.hostile && aliveN && wp?.aiming && dC < 14) this.alert(s);
      if (s.ambient && !s.wiped && s.hostile !== undefined && s.members.length && aliveN === 0) this.onWipe(s);
      if (!s.members.length || (s.ambient && dC > 190 && !s.hostile) || (s.ambient && dC > 260)) { this.despawnSquad(s); continue; }
      let step = dt;
      if (!s.hostile && dC > 45) { // nobody is fighting: far groups think now and then
        s.nap = (s.nap ?? 0) + dt;
        if (s.nap < (dC > 90 ? 0.12 : 0.05)) continue;
        step = s.nap; s.nap = 0;
      } else s.nap = 0;
      for (let i = s.members.length - 1; i >= 0; i--) { const m = s.members[i]; if (m?.alive) this.think(m, s, step); }
    }
  }

  /** a whole ambient squad is down: two wipes inside 3 minutes with nobody left in the district clears the turf */
  private onWipe(s: Squad) {
    s.wiped = true;
    const g = this.game, t = (this.turf[s.district] ??= { wipes: [], until: 0 });
    t.wipes = t.wipes.filter((w) => this.secs - w < 180); t.wipes.push(this.secs);
    const left = this.squads.some((o) => o !== s && o.ambient && !o.wiped && o.district === s.district && o.members.some((m) => m.alive));
    if (t.wipes.length < 2 || left) return;
    t.wipes = []; t.until = this.clock + 24;
    const name = g.city.districtAt(s.center.x, s.center.z).name.toUpperCase();
    g.bus.emit('toast', { big: `${name} CLEARED`, small: 'gang squads wiped out · 10% off at Brass & Barrel for a day' });
    g.bus.emit('cash', { amount: 500, reason: 'turf cleared' });
    const shop = (g as any).gunShop; if (shop) shop.discountHours = 24;
    // hand the district to the player in the territory system (it pays its own flip reward)
    const gt = (g as any).gangTerritories;
    try { const terr = gt?.territories?.find((x: any) => x.key === s.district); if (terr && gt.owners?.get?.(s.district) !== 'player') gt.flip(terr); } catch { /* optional integration */ }
  }

  private reinforce(s: Squad) {
    const pp = this.game.player.position;
    const a = Math.random() * Math.PI * 2;
    const x = pp.x + Math.sin(a) * 48, z = pp.z + Math.cos(a) * 48;
    if (Math.abs(x) > 470 || Math.abs(z) > 470) return;
    const sq = this.spawnSquad(new THREE.Vector3(x, 0, z), 2, s.faction, { hostile: true, ambient: s.ambient });
    sq.backup = true;
  }

  private manageAmbient() {
    const g = this.game, pp = g.player.position;
    if (g.dead || g.wanted.level >= 3) return;
    const amb = this.squads.filter((s) => s.ambient);
    if (amb.length >= 3 || this.count() > MAX_MEMBERS - 4) return;
    for (let t = 0; t < 8; t++) {
      const a = Math.random() * Math.PI * 2, r = 55 + Math.random() * 55;
      const x = pp.x + Math.sin(a) * r, z = pp.z + Math.cos(a) * r;
      const dk = g.city.districtAt(x, z).key;
      if ((this.turf[dk]?.until ?? 0) > this.clock) continue;
      if (!TURF.has(dk) || Math.abs(x) > 460 || Math.abs(z) > 460) continue;
      // sidewalk loop of the block under the point
      const cx = (Math.floor(x / P) + 0.5) * P, cz = (Math.floor(z / P) + 0.5) * P;
      const edge = Math.floor(Math.random() * 4), u = (Math.random() - 0.5) * 2 * (RH - 4);
      const sx = edge === 0 ? cx + u : edge === 1 ? cx + RH : edge === 2 ? cx + u : cx - RH, sz = edge === 0 ? cz - RH : edge === 1 ? cz + u : edge === 2 ? cz + RH : cz + u;
      if (amb.some((s) => s.center.distanceTo(_a.set(sx, 0, sz)) < 60)) continue;
      this.spawnSquad(new THREE.Vector3(sx, this.ground(sx, sz), sz), 3 + Math.floor(Math.random() * 2), 'gang', { ambient: true });
      return;
    }
  }

  /** somebody went down: the rest may lose their nerve. The last one hurt puts the gun down, others leg it */
  private morale(s: Squad, down: Member) {
    if (!s.hostile || !s.ambient) return;
    const up = s.members.filter((x) => x.alive && !x.out);
    if (!up.length || up.length > s.size0 / 2) return;
    for (const m of up) {
      if (m.position.distanceTo(down.position) > 30) continue;
      const near = m.position.distanceTo(this.game.player.position) < 14, weak = m.health < 40 || m.disarmed;
      const r = Math.random();
      if (up.length === 1 && weak && near && r < 0.7) this.quit(m, 'yield');
      else if (r < (weak ? 0.6 : 0.3)) this.quit(m, 'flee');
    }
  }

  private quit(m: Member, how: 'flee' | 'yield') {
    m.out = how; m.outT = 0; m.state = how; m.cover = null; m.crouched = how === 'yield';
    fireDirector(this.game).cancel(m.turn, 99);
    m.held.setHidden(true); m.disarmed = true;
    const lines = how === 'flee' ? ['Forget this!', 'I\'m out of here!', 'Not worth it!'] : ['Okay, okay! You win!', 'Don\'t shoot! Take it!', 'I give up!'];
    this.game.bus.emit('bark', { text: lines[(Math.random() * 3) | 0], position: m.position.clone().setY(m.position.y + 2.1), kind: 'flee' });
  }

  private outOfIt(m: Member, dt: number, distP: number) {
    const g = this.game, pp = g.player.position;
    m.outT += dt;
    let speed = 0;
    if (m.out === 'yield') {
      m.yaw += Math.atan2(Math.sin(Math.atan2(pp.x - m.position.x, pp.z - m.position.z) - m.yaw), Math.cos(Math.atan2(pp.x - m.position.x, pp.z - m.position.z) - m.yaw)) * Math.min(1, 4 * dt);
      if (distP < 2.6 && !g.player.vehicle && !g.dead) (g as any).interact?.offer?.({ id: 'yield-' + m.squad.id + '-' + m.idx, x: m.position.x, y: m.position.y + 1, z: m.position.z, r: 2.6, label: 'Take the wallet', act: () => {
        if (m.out !== 'yield') return;
        g.bus.emit('cash', { amount: 40 + Math.floor(Math.random() * 90), reason: 'spoils' });
        this.quit(m, 'flee');
      } });
      if (m.outT > 25 || distP > 30) { m.out = 'flee'; m.state = 'flee'; m.outT = 0; m.crouched = false; }
    } else {
      m.crouched = false;
      const dx = m.position.x - pp.x, dz = m.position.z - pp.z, L = Math.hypot(dx, dz) || 1;
      if (m.stunT <= 0) speed = this.steer(m, m.position.x + (dx / L) * 12, m.position.z + (dz / L) * 12, 6.3, dt);
      if (distP > 75 || (m.outT > 14 && distP > 35)) { this.release(m); return; }
    }
    this.present(m, dt, speed);
  }

  private steer(m: Member, gx: number, gz: number, speed: number, dt: number): number {
    if (m.limpT > 0) speed *= 0.5;
    let dx = gx - m.position.x, dz = gz - m.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) return 0;
    dx /= d; dz /= d;
    m.sideT -= dt;
    if (blockedStep(this.game, m.position.x, m.position.y, m.position.z, dx, dz, 1.5)) {
      if (m.sideT <= 0) m.side = Math.random() < 0.5 ? 1 : -1;
      m.sideT = 0.7;
      let found = false;
      for (const a of [0.9, 1.57, 2.3]) {
        for (const sd of [m.side, -m.side]) {
          const ca = Math.cos(a * sd), sa = Math.sin(a * sd), nx = dx * ca - dz * sa, nz = dx * sa + dz * ca;
          if (!blockedStep(this.game, m.position.x, m.position.y, m.position.z, nx, nz, 1.5)) { dx = nx; dz = nz; found = true; break; }
        }
        if (found) break;
      }
      if (!found) return 0;
    }
    const want = Math.atan2(dx, dz);
    m.yaw += Math.atan2(Math.sin(want - m.yaw), Math.cos(want - m.yaw)) * Math.min(1, 10 * dt);
    const s = Math.min(speed, d / Math.max(dt, 1e-3));
    m.position.x += Math.sin(m.yaw) * s * dt; m.position.z += Math.cos(m.yaw) * s * dt;
    return s;
  }

  private think(m: Member, s: Squad, dt: number) {
    const g = this.game, p = g.player, pp = p.position;
    m.t += dt; m.fireT -= dt; m.hitT -= dt; m.limpT -= dt;
    const distP = Math.hypot(pp.x - m.position.x, pp.z - m.position.z);
    let speed = 0;
    m.position.y += (groundAt(g, m.position.x, m.position.z, m.position.y) - m.position.y) * Math.min(1, 12 * dt);
    // run over
    for (const v of g.vehicles) {
      if (Math.abs(v.speed) < 5 || v.destroyed) continue;
      const rx = m.position.x - v.position.x, rz = m.position.z - v.position.z;
      if (rx * rx + rz * rz > 25) continue;
      const f = v.forward(), sg = v.speed >= 0 ? 1 : -1;
      if (Math.abs(rx * f.x + rz * f.z) < v.spec.hz + 0.3 && Math.abs(rx * f.z - rz * f.x) < v.spec.hx + 0.3) {
        const dm = (g as any).damage, was = dm?.innocent; // run over by somebody else: neither the player's crime nor their war
        if (dm && v !== p.vehicle) dm.innocent = true;
        try { m.damage(55 + Math.abs(v.speed) * 7, _b.set(f.x * sg, 0, f.z * sg)); } finally { if (dm) dm.innocent = was; }
        if (!m.alive) return;
      }
    }
    m.stunT -= dt; m.supT -= dt;
    if (m.out) { this.outOfIt(m, dt, distP); return; }
    if (m.state === 'idle') { this.idle(m, s, dt, distP); return; }
    // ---- hostile
    if (distP > 170) { this.release(m); return; }
    m.losT -= dt;
    if (m.losT <= 0) {
      m.losT = 0.2 + Math.random() * 0.1;
      m.sees = distP < 70 && los(g, _a.set(m.position.x, m.position.y + 1.5, m.position.z), _b.set(pp.x, pp.y + p.targetY + 0.2, pp.z));
    }
    m.noLos = m.sees ? 0 : m.noLos + dt;
    m.coverT -= dt; m.popT -= dt; m.strafeT -= dt;
    if (COMBAT_V2) { this.fight(m, s, dt, distP); return; }
    const flanker = m.idx % 2 === 1;
    // pick (or drop) cover; with none within 14 m fight from the open
    if (m.coverT <= 0 || (m.noLos > 4 && m.state === 'cover')) {
      const c = findCover(g, m.position, pp, 8, 20, flanker && m.noLos > 1.5 ? 1.5 * m.side : 0);
      m.cover = c && Math.hypot(c.x - m.position.x, c.z - m.position.z) < 14 ? c : null;
      m.coverT = 5 + Math.random() * 4;
      m.state = m.cover ? (flanker && m.noLos > 1.5 ? 'flank' : 'cover') : 'advance';
    }
    let inCover = false;
    if (m.cover) {
      const dc = Math.hypot(m.cover.x - m.position.x, m.cover.z - m.position.z);
      if (dc > 0.9) speed = this.steer(m, m.cover.x, m.cover.z, 4.6, dt); else inCover = true;
    } else if (distP > 24 || m.noLos > 2.5) {
      speed = this.steer(m, pp.x, pp.z, 4.2, dt); // close the gap / regain sight
    } else if (m.strafeT <= 0 || speed === 0) {
      // fight from the open: shuffle sideways round the target
      if (m.strafeT <= 0) { m.strafeT = 1 + Math.random() * 1.5; m.side = -m.side; }
      const a = Math.atan2(pp.x - m.position.x, pp.z - m.position.z) + (Math.PI / 2) * m.side;
      speed = this.steer(m, m.position.x + Math.sin(a) * 3, m.position.z + Math.cos(a) * 3, 2.2, dt);
    } else {
      const a = Math.atan2(pp.x - m.position.x, pp.z - m.position.z) + (Math.PI / 2) * m.side;
      speed = this.steer(m, m.position.x + Math.sin(a) * 3, m.position.z + Math.cos(a) * 3, 2.2, dt);
    }
    // cadence: behind cover pop out for a 0.6-1.2 s burst, then hide 1-2 s; in the open keep firing in bursts
    if (m.popT <= 0) {
      m.popped = !m.popped;
      m.popT = m.popped ? 0.6 + Math.random() * 0.6 : inCover ? 1 + Math.random() : 0.3 + Math.random() * 0.4;
      if (!inCover) m.popped = true;
    }
    const mayFire = !m.disarmed && (!inCover || m.popped);
    if (distP < 70 && (m.sees || (m.noLos < 1.2 && distP < 30)) && !m.disarmed) {
      const want = Math.atan2(pp.x - m.position.x, pp.z - m.position.z);
      const err = Math.atan2(Math.sin(want - m.yaw), Math.cos(want - m.yaw));
      if (speed < 3.4 || inCover) m.yaw += err * Math.min(1, 12 * dt);
      m.cd -= dt;
      if (mayFire && m.cd <= 0 && Math.abs(err) < 0.6) this.shoot(m, s, distP);
    }
    this.present(m, dt, speed);
  }

  /**
   * The fight itself. Everybody has a job: whoever holds a turn stands up, aims (the glint) and fires a burst; the others stay down behind
   * cover, close in, or walk round the side of a player who has not moved for a while. Hits interrupt, near misses pin them down.
   */
  private fight(m: Member, s: Squad, dt: number, distP: number) {
    const g = this.game, p = g.player, pp = p.position, fd = fireDirector(g), burst = burstOf(s.faction === 'gang' ? 'pistol' : 'smg');
    let speed = 0;
    if (m.stunT > 0) { m.crouched = false; m.height = 1.8; this.present(m, dt, 0); return; }
    const face = Math.atan2(pp.x - m.position.x, pp.z - m.position.z);
    const turnTo = (k: number) => { m.yaw += Math.atan2(Math.sin(face - m.yaw), Math.cos(face - m.yaw)) * Math.min(1, k * dt); };
    if (brawl(g, m, distP, dt, 9, 'beaten up')) { m.crouched = false; m.height = 1.8; turnTo(14); this.present(m, dt, 0); return; }
    // cover: a new spot now and then, round the side when the player sits still or is out of sight; close range = no time for cover
    const flanker = m.idx % 2 === 1, round = flanker && (fd.camped > 5 || m.noLos > 1.5);
    if (m.turn.st === 0 && (m.coverT <= 0 || (m.noLos > 4 && m.state === 'cover'))) {
      const c = distP < 5 ? null : findCover(g, m.position, pp, round ? 6 : 8, 20, round ? 1.35 * m.side : 0);
      m.cover = c && Math.hypot(c.x - m.position.x, c.z - m.position.z) < (round ? 24 : 15) ? c : null;
      m.coverT = 5 + Math.random() * 4;
      m.state = m.cover ? (round ? 'flank' : 'cover') : 'advance';
    }
    const armed = !m.disarmed, dc = m.cover ? Math.hypot(m.cover.x - m.position.x, m.cover.z - m.position.z) : 99, inCover = dc <= 0.9;
    let act: 'wait' | 'aim' | 'shoot' = 'wait';
    // running to cover comes first; from there, or standing in the open, ask for a turn
    if (armed && m.sees && distP < 65 && m.supT <= 0 && (inCover || !m.cover || m.turn.st !== 0)) {
      act = fd.ask(m.turn, m.position.x + Math.sin(m.yaw) * 0.55, m.position.y + 1.42, m.position.z + Math.cos(m.yaw) * 0.55, burst);
    } else if (m.turn.st !== 0 && !m.sees) fd.cancel(m.turn, 0.5);
    if (act !== 'wait') {
      turnTo(16);
      m.crouched = false;
      if (act === 'shoot') this.shootV2(m, s, distP);
    } else if (!armed && distP < 14) {
      speed = this.steer(m, pp.x, pp.z, 5, dt); // gun gone: come in swinging
    } else if (m.cover && !inCover) {
      m.crouched = false;
      speed = this.steer(m, m.cover.x, m.cover.z, 5.2, dt);
    } else if (inCover) {
      m.crouched = true; turnTo(6);
    } else if (m.supT > 0) m.crouched = true;
    else {
      m.crouched = false;
      if (distP > 22 || m.noLos > 2.5) speed = this.steer(m, pp.x, pp.z, 4.4, dt);
      else {
        if (m.strafeT <= 0) { m.strafeT = 1 + Math.random() * 1.6; m.side = -m.side; }
        const a = face + (Math.PI / 2) * m.side + (distP < 7 ? 0.9 * m.side : 0);
        speed = this.steer(m, m.position.x + Math.sin(a) * 3, m.position.z + Math.cos(a) * 3, 2.6, dt);
        turnTo(10);
      }
    }
    m.height = m.crouched ? 1.4 : 1.8;
    // a player who will not come out gets something thrown at them
    m.nadeT -= dt;
    if (m.nadeT <= 0 && (s.faction !== 'gang' || m.idx === 0) && inCover && fd.camped > 8 && distP > 11 && distP < 32 && !p.vehicle) {
      m.nadeT = 16 + Math.random() * 10; fd.camped = 2;
      (g as any).weapons?.grenades?.lob?.(m.position, pp);
      g.bus.emit('bark', { text: 'Flush them out!', position: m.position.clone().setY(m.position.y + 2.1), kind: 'shot' });
    }
    this.present(m, dt, speed);
  }

  private shootV2(m: Member, s: Squad, d: number) {
    const g = this.game, p = g.player, merc = s.faction !== 'gang';
    m.lastShot = g.time; s.shotsFired++; m.fireT = 0.2;
    m.model.play('shoot', 0.04, true); m.model.setTimeScale(1.6);
    if (!shootPlayer(g, m, m.held, d, merc ? 'smg' : 'pistol', merc ? 1.2 : 1, _a, _b)) return;
    if (p.vehicle) p.vehicle.health -= 1.8;
    else g.hurtPlayer(merc ? 2.6 : 5, 'gunned down');
  }

  /** idle group behaviour: scattered, each with their own style (stand / lean / smoke / pace / talk) */
  private idle(m: Member, s: Squad, dt: number, distP: number) {
    let speed = 0;
    const o = m.model.object;
    o.rotation.order = 'YXZ';
    if (m.style === 'pace') {
      m.paceT -= dt;
      if (m.paceT <= 0) { m.paceT = 2.5 + Math.random() * 3; m.home.set(s.center.x + (Math.random() - 0.5) * 6, 0, s.center.z + (Math.random() - 0.5) * 6); }
    }
    const dh = Math.hypot(m.home.x - m.position.x, m.home.z - m.position.z);
    if (dh > 0.4) speed = this.steer(m, m.home.x, m.home.z, 1.3, dt);
    else if (m.style === 'talk') {
      const buddy = s.members.find((x) => x !== m && x.alive && x.style === 'talk') ?? s.members.find((x) => x !== m && x.alive);
      if (buddy) { const w = Math.atan2(buddy.position.x - m.position.x, buddy.position.z - m.position.z); m.yaw += Math.atan2(Math.sin(w - m.yaw), Math.cos(w - m.yaw)) * Math.min(1, 3 * dt); }
      m.yaw += Math.sin(m.t * 1.7 + m.idx) * dt * 0.25; // nodding / head turns
    } else m.yaw += Math.sin(m.t * 0.3 + m.idx) * dt * 0.3;
    // lean back against nothing: gentle tilt about the feet
    const tilt = m.style === 'lean' && dh <= 0.4 ? -m.lean : 0;
    o.rotation.x += (tilt - o.rotation.x) * Math.min(1, 3 * dt);
    if (m.style === 'smoke' && dh <= 0.4) {
      m.smokeT -= dt;
      if (m.smokeT <= 0) { m.smokeT = 2 + Math.random() * 3; (this.game as any).fx?.emit?.('exhaust', _a.set(m.position.x + Math.sin(m.yaw) * 0.2, m.position.y + 1.62, m.position.z + Math.cos(m.yaw) * 0.2), { intensity: 0.3 }); }
    }
    this.present(m, dt, speed);
    if (speed < 0.2) m.model.setTimeScale(m.style === 'lean' ? 0.55 : 0.8 + (m.idx % 3) * 0.12);
    void distP;
  }

  private shoot(m: Member, s: Squad, d: number) {
    const g = this.game, p = g.player, merc = s.faction !== 'gang';
    m.cd = (merc ? 0.28 : 0.5) * (0.7 + Math.random() * 0.9);
    m.lastShot = g.time; s.shotsFired++;
    m.fireT = 0.22;
    m.model.play('shoot', 0.04, true);
    const from = new THREE.Vector3();
    if (!m.held.muzzleWorld(from) || from.distanceToSquared(m.position) > 9) from.set(m.position.x + Math.sin(m.yaw) * 0.5, m.position.y + 1.4, m.position.z + Math.cos(m.yaw) * 0.5);
    const mv = p.vehicle ? Math.min(0.25, Math.abs(p.vehicle.speed) * 0.01) : Math.min(0.25, p.moveSpeed * 0.035);
    // range curve: ~35% at 8 m, 18% at 15 m, 8% at 30 m; halved against a crouched (hidden) or fast-moving target
    let acc = d <= 8 ? 0.35 : d <= 15 ? 0.35 - ((d - 8) / 7) * 0.17 : d <= 30 ? 0.18 - ((d - 15) / 15) * 0.1 : 0.08 * (30 / d);
    if (merc) acc *= 1.2;
    if ((p.crouch && !p.aimHold) || mv > 0.12 || p.moveSpeed > 5) acc *= 0.5;
    const hit = Math.random() < acc, sp = hit ? 0.35 : 3.6;
    const to = new THREE.Vector3(p.position.x + (Math.random() - 0.5) * sp, p.position.y + p.targetY + (Math.random() - 0.5) * sp * 0.6, p.position.z + (Math.random() - 0.5) * sp);
    g.bus.emit('shot', { from, to, weapon: merc ? 'smg' : 'pistol', byPlayer: false, hit });
    (g as any).fx?.emit?.('muzzle', from, { dir: to.clone().sub(from).normalize() });
    if (!hit) return;
    if (p.vehicle) p.vehicle.health -= 1.8;
    else g.hurtPlayer(merc ? 4.5 : 6, 'gunned down');
  }

  private present(m: Member, dt: number, speed: number) {
    const o = m.model.object;
    o.position.copy(m.position); o.rotation.y = m.yaw;
    m.moveV += (speed - m.moveV) * Math.min(1, 10 * dt);
    if (COMBAT_V2 && m.state !== 'idle') { if (m.fireT <= 0) pose(m, m.moveV, m.turn.st !== 0); }
    else if (m.fireT > 0 || m.hitT > 0) { /* one-shot owns the pose */ }
    else if (m.state !== 'idle' && m.sees && m.moveV < 0.6 && m.held.shown) m.model.play('aim', 0.12);
    else m.model.locomote(m.moveV, 0.15);
    m.model.update(dt);
  }
}
