import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Ped } from '../ai/Pedestrians';
import { COMBAT_V2 } from '../ai/FireDirector';
import { stagger, type Fighter as Attacker } from '../ai/FightMoves';

const BARK_SOUND_DIST = 110; // bus 'bark' (audio) only within this of camera/player
const WINDUP = 0.25;
const REACH = 1.6;
const CONE = Math.cos((60 * Math.PI) / 180);
const _d = new THREE.Vector3(), _f = new THREE.Vector3();

interface MeleeStat { dmg: number; reach: number; wind: number; cd: number; knock: number }
const FIST_COMBO: MeleeStat[] = [
  { dmg: 20, reach: 1.6, wind: 0.2, cd: 0.32, knock: 1 }, { dmg: 25, reach: 1.6, wind: 0.2, cd: 0.32, knock: 1 }, { dmg: 40, reach: 1.8, wind: 0.3, cd: 0.7, knock: 2 },
];
const WEAPON_STAT: Record<string, MeleeStat> = {
  bat: { dmg: 45, reach: 2.1, wind: 0.35, cd: 0.75, knock: 2 },
  knife: { dmg: 30, reach: 1.5, wind: 0.14, cd: 0.34, knock: 0.5 },
};

interface Fighter { ped: Ped; t: number; cd: number; swing: number; hitDone: boolean; }

/**
 * Fists: LMB punches (25 s dmg after a 0.25 s wind-up, 1.6 m cone, hits pedestrians / scripted targets / foot cops), KeyV kicks
 * (shoves cars sideways, harder knockback on people). A hit pedestrian sometimes turns brave and swings back for a few seconds.
 */
export class Melee implements System {
  private pending: { t: number; kick: boolean; stat: MeleeStat; mul: number } | null = null;
  /** melee weapons the player owns (fists always); B cycles while holding fists. Shop: game.melee.give('bat') */
  owned = new Set<string>(['fists']);
  weapon = 'fists';
  private combo = 0;
  private comboT = 0;
  private hurtT = 9;
  private lastHp = 100;
  private cd = 0;
  private brave = new Set<Ped>();
  private fighters: Fighter[] = [];

  /** the enemy winding up a punch at the player right now (FightMoves.brawl), and since when */
  incoming: (Attacker & { alive?: boolean }) | null = null;
  incomingAt = 0;
  private lungeT = 0; private lx = 0; private lz = 0;

  constructor(private game: Game) {
    (game as any).melee = this;
  }

  private get weapons(): any { return (this.game as any).weapons; }
  get heldKey(): string | null { return this.weapon === 'fists' ? null : this.weapon; }
  give(k: string) { this.owned.add(k); this.weapon = k; this.game.bus.emit('toast', { big: k.toUpperCase(), small: 'melee weapon equipped (B to cycle)' }); }
  debug() { return { weapon: this.weapon, owned: [...this.owned], combo: this.combo, hurtT: +this.hurtT.toFixed(2), brave: this.brave.size, fighters: this.fighters.length }; }

  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input, w = this.weapons;
    this.cd -= dt; this.comboT -= dt; this.hurtT += dt;
    if (this.comboT <= 0) this.combo = 0;
    if (p.health < this.lastHp - 0.5) this.hurtT = 0;
    this.lastHp = p.health;
    if (this.incoming && (this.incoming.swingT <= 0 || this.incoming.alive === false || g.time - this.incomingAt > 1)) this.incoming = null;
    // step into the punch
    if (this.lungeT > 0) { this.lungeT -= dt; if (!p.vehicle && !p.rolling) { p.velocity.x = this.lx * 6.5; p.velocity.z = this.lz * 6.5; } }
    if (inp.pressed('KeyB') && !p.vehicle && w?.current === 0) {
      const list = [...this.owned]; this.weapon = list[(list.indexOf(this.weapon) + 1) % list.length];
      g.bus.emit('toast', { big: this.weapon.toUpperCase(), small: 'melee weapon' });
    }
    const canPunch = !p.vehicle && !g.dead && !(g as any).flying && !(w?.wheel?.open) && p.health > 0;
    if (canPunch && this.cd <= 0 && !this.pending) {
      const lmb = w && w.current === 0 && inp.locked && inp.mousePressed[0];
      const kick = inp.pressed('KeyV');
      if (lmb || kick) {
        const isKick = !!kick && !lmb;
        const stat: MeleeStat = isKick ? { dmg: 18, reach: 2.1, wind: WINDUP, cd: 0.8, knock: 1.5 } : this.weapon !== 'fists' ? WEAPON_STAT[this.weapon] : FIST_COMBO[this.combo % 3];
        // counter: answer a melee hit within 0.45 s with a no-windup double-damage strike
        // counter: answer the wind-up of a punch (or a blow just taken) with an instant double-damage strike
        const foe = COMBAT_V2 && lmb ? this.incoming : null;
        const counter = !!foe || (lmb && !isKick && this.hurtT < 0.45 && this.nearest(2.4, 90) !== null);
        if (foe) { foe.swingT = 0; foe.swingCd = 2; stagger(g, foe, 1.4); this.incoming = null; }
        this.pending = { t: counter ? 0.02 : stat.wind, kick: isKick, stat, mul: counter ? 2 : 1 };
        if (counter) g.bus.emit('toast', { big: 'COUNTER', small: '' });
        this.cd = counter ? 0.3 : stat.cd;
        if (lmb && this.weapon === 'fists') { this.combo = (this.combo + 1) % 3; this.comboT = 0.8; }
        // turn toward the nearest target in front (or the camera heading)
        const cam = g.gfx.camera.getWorldDirection(_f);
        p.facing = Math.atan2(cam.x, cam.z);
        const near = foe ? foe.position : this.nearest(COMBAT_V2 ? 3.8 : 3.2, 70);
        if (near) {
          const dx = near.x - p.position.x, dz = near.z - p.position.z, d = Math.hypot(dx, dz);
          p.facing = Math.atan2(dx, dz);
          if (COMBAT_V2 && d > 1.3 && d < 3.8) { this.lungeT = Math.min(0.32, (d - 1.15) / 6.5); this.lx = dx / d; this.lz = dz / d; }
        }
        p.notifyPunch(COMBAT_V2 && (isKick || counter || stat.dmg >= 40));
        if (COMBAT_V2 && near) p.danger(1.5);
      }
    }
    if (this.pending) {
      this.pending.t -= dt;
      if (this.pending.t <= 0) { const pd = this.pending; this.pending = null; this.strike(pd.kick, pd.stat, pd.mul); }
    }
    this.updateFighters(dt);
  }

  /** V would kick something: a person or a car within reach in front (PlayerCover asks before it takes the key) */
  kickable(): boolean {
    if (this.game.player.vehicle) return false;
    return COMBAT_V2 && this.nearest(2.3, 60) !== null;
  }

  /** closest living thing within `range` in a cone (degrees) around the camera heading */
  private nearest(range: number, deg: number): THREE.Vector3 | null {
    const g = this.game, p = g.player;
    const cam = g.gfx.camera.getWorldDirection(_f); cam.y = 0; cam.normalize();
    const lim = Math.cos((deg * Math.PI) / 180);
    let best: THREE.Vector3 | null = null, bd = range;
    const consider = (pos: THREE.Vector3) => {
      _d.set(pos.x - p.position.x, 0, pos.z - p.position.z);
      const d = _d.length();
      if (d > bd || d < 1e-3) return;
      if (_d.multiplyScalar(1 / d).dot(cam) < lim) return;
      bd = d; best = pos;
    };
    for (const ped of (g as any).pedestrians?.peds ?? []) if (ped.alive && (ped.state === 'walk' || ped.state === 'idle' || ped.state === 'cross' || ped.state === 'flee')) consider(ped.position);
    for (const t of (g as any).targets?.list ?? []) if (t.alive) consider(t.position);
    return best;
  }

  private strike(kick: boolean, stat: MeleeStat, mul: number) {
    const g = this.game, p = g.player;
    if (g.dead || p.vehicle) return;
    const fwd = _f.set(Math.sin(p.facing), 0, Math.cos(p.facing));
    const reach = stat.reach;
    const dmg = stat.dmg * mul;
    let hit = false;
    const ok = (pos: THREE.Vector3, r: number): boolean => {
      _d.set(pos.x - p.position.x, 0, pos.z - p.position.z);
      const d = _d.length();
      if (Math.abs(pos.y - p.position.y) > 1.6) return false;
      if (d > reach + r) return false;
      if (d < 0.5) return true;
      return _d.multiplyScalar(1 / d).dot(fwd) > CONE;
    };
    const fx = (g as any).fx;
    const peds = (g as any).pedestrians;
    for (const ped of peds?.peds ?? []) {
      if (!ped.alive || ped.state === 'tumble' || ped.state === 'down' || ped.state === 'getup' || ped.state === 'dead') continue;
      if (!ok(ped.position, 0.35)) continue;
      const dir = _d.set(Math.sin(p.facing), 0, Math.cos(p.facing)).clone();
      peds.damage(ped, dmg, dir);
      fx?.emit?.('bloodPuff', ped.position.clone().setY(ped.position.y + 1.3), { dir });
      if (ped.alive && Math.random() < 0.3) this.brave.add(ped);
      hit = true;
    }
    for (const t of [...((g as any).targets?.list ?? [])]) {
      if (!t.alive || !ok(t.position, t.radius ?? 0.4)) continue;
      const dir = new THREE.Vector3(Math.sin(p.facing), 0, Math.cos(p.facing));
      (t as any).__stop = stat.knock >= 1.5 || mul > 1 ? 1 : 0.6;
      t.damage(dmg, dir);
      (t as any).__stop = 0;
      fx?.emit?.('bloodPuff', t.position.clone().setY(t.position.y + 1.3), { dir });
      hit = true;
    }
    if (kick) {
      // door-style shove: push the nearest car in front sideways
      for (const v of g.vehicles) {
        if (v.destroyed) continue;
        _d.copy(v.position).sub(p.position); _d.y = 0;
        if (_d.length() > v.spec.hz + 2.2) continue;
        const f = new THREE.Vector3(Math.sin(p.facing), 0, Math.cos(p.facing));
        const local = f.clone().applyQuaternion(v.quaternion.clone().invert());
        const lat = Math.abs(local.x) > Math.abs(local.z) ? 1 : 0.5; // shoves against the flank work best
        const along = _d.clone().normalize();
        if (along.dot(f) < 0.3) continue;
        const k = v.body.mass() * 1.6 * lat;
        v.body.applyImpulseAtPoint({ x: f.x * k, y: 0, z: f.z * k }, { x: v.position.x - f.x * 0.6, y: v.position.y, z: v.position.z - f.z * 0.6 }, true);
        v.health -= 1.5; (g as any).damage?.blamePlayer(v);
        g.shake += 0.012;
        fx?.emit?.('sparks', v.position.clone().setY(v.position.y + 0.2), { dir: f.clone().negate() });
        hit = true;
        break;
      }
    }
    if (hit) {
      const heavy = dmg >= 40;
      g.shake += COMBAT_V2 ? (heavy ? 0.035 : 0.014) : 0.01;
      if (COMBAT_V2) {
        (g as any).combatFeel?.hit(heavy ? 'heavy' : 'punch');
        const dir = fx?.dir; if (dir) dir.punch = Math.min(6, dir.punch - (heavy ? 5 : 2)); // the view snaps in with the blow
        g.camPitch -= heavy ? 0.018 : 0.006;
      }
      (g as any).hitmarker?.flash(false, false);
    }
  }

  // ----------------------------------------------------------------------------- brave pedestrians
  private updateFighters(dt: number) {
    const g = this.game, p = g.player;
    const peds: Ped[] = (g as any).pedestrians?.peds ?? [];
    for (const ped of this.brave) {
      if (!peds.includes(ped) || !ped.alive) { this.brave.delete(ped); continue; }
      if (ped.state === 'flee' && !p.vehicle && !g.dead && this.fighters.length < 3 && ped.position.distanceTo(p.position) < 14) {
        this.brave.delete(ped);
        // suppress the walk/flee locomotion switch while we drive the clips ourselves
        (ped.model as any).locomote = () => {};
        this.fighters.push({ ped, t: 6, cd: 0.4, swing: 0, hitDone: true });
        const cam = g.gfx?.camera?.position;
        const near = (q: { x: number; y: number; z: number } | undefined) =>
          q ? Math.hypot(ped.position.x - q.x, ped.position.y - q.y, ped.position.z - q.z) <= BARK_SOUND_DIST : false;
        if (near(cam) || near(p.position)) g.bus.emit('bark', { text: 'You want some?!', position: ped.position.clone().setY(ped.position.y + 2) });
      }
    }
    for (let i = this.fighters.length - 1; i >= 0; i--) {
      const f = this.fighters[i], ped = f.ped;
      const bad = !peds.includes(ped) || !ped.alive || ped.state === 'tumble' || ped.state === 'down' || ped.state === 'getup' || ped.state === 'dead';
      f.t -= dt;
      if (bad || f.t <= 0 || p.vehicle || g.dead) {
        delete (ped.model as any).locomote;
        this.fighters.splice(i, 1);
        if (!bad && peds.includes(ped)) {
          ped.fx = ped.position.x - p.position.x; ped.fz = ped.position.z - p.position.z;
          const l = Math.hypot(ped.fx, ped.fz) || 1; ped.fx /= l; ped.fz /= l;
          ped.timer = 6; ped.state = 'flee';
        }
        continue;
      }
      ped.state = 'idle'; ped.timer = 5; // Pedestrians keeps it parked; we move it
      const dx = p.position.x - ped.position.x, dz = p.position.z - ped.position.z, d = Math.hypot(dx, dz);
      const want = Math.atan2(dx, dz);
      ped.yaw += Math.atan2(Math.sin(want - ped.yaw), Math.cos(want - ped.yaw)) * Math.min(1, 10 * dt);
      f.cd -= dt;
      if (f.swing > 0) {
        f.swing -= dt;
        if (!f.hitDone && f.swing < 0.2) {
          f.hitDone = true;
          if (d < 1.9 && !g.dead) g.hurtPlayer(6, 'beaten up');
        }
      } else if (d > 1.35) {
        const sp = 3.4 * dt;
        ped.position.x += (dx / d) * sp; ped.position.z += (dz / d) * sp;
        ped.model.play('run', 0.15);
      } else if (f.cd <= 0) {
        f.cd = 0.9; f.swing = 0.45; f.hitDone = false;
        ped.model.play('punch', 0.05, true);
      } else if (f.swing <= 0 && ped.model.current !== 'punch') ped.model.play('idle', 0.15);
      if (f.swing <= 0 && ped.model.current === 'punch' && f.cd < 0.45) ped.model.play('idle', 0.15);
    }
  }
}
