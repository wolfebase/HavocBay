import type { Vehicle } from '../../entities/Vehicle';
import { Nitro } from '../../systems/Nitro';
import type { Game } from '../../core/Game';
import { present } from '../Actors';
import { dismount } from '../Craft';
import type { Objective, Run } from '../types';
import { jumpMeter, seatCar, type P3 } from './countryKit';

/**
 * Ramp-jump trials (Reservoir Leap, Cannon Shot). Skill levers on top of "hold W":
 *  - BOOST ZONE: a green strip on the run-up; nitro fired inside it lifts the run-up speed cap (cap → boostCap).
 *  - PERFECT LAUNCH: nitro still burning as the car crosses the lip → +7 % speed, +2.5 m/s lift.
 *  - LEVEL FLIGHT: keep the nose within ±8° of level in the air (W/S air pitch) → glide (gravity eased by 3.5 m/s²).
 * Each attempt ends with a centre result card + medal progress; splash / wreck freeze the car, fade, respawn.
 */

/** Anything jumpSession can run on: start polyline, lip point, travel yaw, along / side metres from the lip. */
export interface JumpRig {
  start: P3[]; lipPt: { x: number; y: number; z: number }; yaw: number;
  along(x: number, z: number): number; side(x: number, z: number): number;
  /** run-up surface height (deck); falls back to terrain under the boost strip */
  deckY?: number;
}

export interface JumpOpts {
  car: string; color: number; tries: number;
  /** run-up speed cap (m/s) without / with a boost-zone nitro burst */
  cap: number; boostCap: number;
  /** boost strip, along-distances from the lip (negative = before it), e.g. [-80, -50] */
  zone: [number, number];
  /** touchdown at horizontal distance d: score (> 0) or a miss reason */
  land: (d: number, v: Vehicle) => number | string;
  /** in the water? returns a score (> 0) or a miss reason; null = not in water */
  water: (v: Vehicle, d: number) => number | string | null;
  /** landing damage is refunded inside this zone (along / side metres from the lip) */
  soft: (along: number, side: number) => boolean;
  /** keep the current time of day (default: golden hour for the photo) */
  keepTime?: boolean;
}

const MEDAL = ['', 'BRONZE', 'SILVER', 'GOLD'], MEDAL_C = ['', '#d08a4a', '#d8e2ea', '#ffd84a'];
const GLIDE = 3.5, LEVEL = Math.sin((8 * Math.PI) / 180), KICK = 1.07, LIFT = 2.5;

let nitroSys: Nitro | null = null;
const nitroOn = (g: Game) => {
  if (!nitroSys) nitroSys = (g.systems.find((s) => s instanceof Nitro) as Nitro | undefined) ?? null;
  return !!(nitroSys as any)?.active;
};

export function jumpSession(r: Run, rig: JumpRig, o: JumpOpts): Objective {
  const g = r.game, dx = Math.sin(rig.yaw), dz = Math.cos(rig.yaw);
  const m = r.def.medals ?? { bronze: 1, silver: 2, gold: 3, unit: 'm', lower: false };
  let tries = o.tries, car: Vehicle | null = null, best = 0, wait = 0, air = 0, hpLip = 0, softT = 0, crossed = false;
  let boostT = 0, boosted = false, perfect = false, levelT = 0, level = false, frozen = false, faded = false;
  const log: string[] = [];
  const jm = jumpMeter({ x: rig.lipPt.x, z: rig.lipPt.z }, { x: dx, z: dz });

  const spawn = () => {
    if (present(car) && !car!.destroyed) {
      const v = car!, s = rig.start[0];
      if (g.player.vehicle !== v) { dismount(g); g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v }); }
      v.body.setTranslation({ x: s[0], y: s[1] + 0.95, z: s[2] }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setRotation({ x: 0, y: Math.sin(rig.yaw / 2), z: 0, w: Math.cos(rig.yaw / 2) }, true);
      (g as any).swimming?.dry?.(v); v.health = 400; r.hold(v);
    } else car = seatCar(r, o.car, rig.start, 0, o.color, { health: 400, exact: true });
    jm.reset(); crossed = false; air = 0; boostT = 0; boosted = false; perfect = false; levelT = 0; frozen = false;
  };
  const skills = () => [boosted ? 'BOOST ✓' : '', perfect ? 'PERFECT LAUNCH ✓' : '', levelT > 0.3 ? `LEVEL ${levelT.toFixed(1)} s` : ''].filter(Boolean).join('  ·  ');
  const end = (msg: string, score: number) => {
    tries--;
    if (score > 0) best = Math.max(best, score);
    log.push(score > 0 ? `${score.toFixed(1)}` : msg);
    const left = tries > 0 ? `${tries} attempt${tries > 1 ? 's' : ''} left` : 'last attempt';
    if (score > 0) {
      const md = score >= m.gold ? 3 : score >= m.silver ? 2 : score >= m.bronze ? 1 : 0;
      const next = md === 3 ? '' : `${((md === 2 ? m.gold : md === 1 ? m.silver : m.bronze) - score).toFixed(1)} m to ${MEDAL[md + 1]}`;
      const top = m.gold * 1.15;
      r.card(`${score.toFixed(1)} M`, [md ? MEDAL[md] : 'NO MEDAL', next, skills()].filter(Boolean).join('  ·  '), md ? MEDAL_C[md] : '#ff9a7a',
        { v: score / top, ticks: [[m.bronze / top, MEDAL_C[1]], [m.silver / top, MEDAL_C[2]], [m.gold / top, MEDAL_C[3]]] }, 2.6);
    } else r.card(msg, `${left}  ·  best ${best.toFixed(1)} m`, '#ff7a6a', undefined, 2);
    wait = 1.6; frozen = true; faded = false;
  };

  return {
    text: () => {
      const v = car, sp = v ? Math.round(Math.abs(v.speed) * 3.6) : 0;
      if (air > 0) return `AIR ${air.toFixed(1)} m${level ? '  ·  LEVEL ✓ gliding' : '  ·  W/S: level the nose'}${perfect ? '  ·  PERFECT LAUNCH' : ''}`;
      const hint = boosted ? 'BOOST ✓ — keep nitro for the lip' : 'Nitro (SHIFT) in the green zone';
      return `${hint}  ·  ${sp} km/h  ·  ${tries} left${log.length ? `  ·  ${log.join(' / ')}` : ''}`;
    },
    start(r) {
      if (!o.keepTime) { const t = g.gfx.timeOfDay; if (t < 16.5 || t > 19.5) g.gfx.timeOfDay = 18.2; }
      // boost strip (visual only)
      const zc = (o.zone[0] + o.zone[1]) / 2, zl = Math.abs(o.zone[1] - o.zone[0]) / 2;
      const zx = rig.lipPt.x + dx * zc, zz = rig.lipPt.z + dz * zc;
      const y = (rig.deckY ?? g.city.heightAt(zx, zz)) + 0.03;
      r.actors.spawnBox(zx, y, zz, 4.2, 0.03, zl, rig.yaw, 0x1a7a3a, false, 0x22ff66);
      for (let s = o.zone[0] + 3; s < o.zone[1] - 1; s += 6) r.actors.spawnBox(rig.lipPt.x + dx * s, y + 0.02, rig.lipPt.z + dz * s, 0.5, 0.02, 1.4, rig.yaw, 0xe8fff0, false, 0xaaffcc);
      spawn();
    },
    update(r, dt) {
      const v = car;
      if (wait > 0) {
        wait -= dt;
        if (frozen && present(v) && !v!.destroyed) { v!.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v!.body.setAngvel({ x: 0, y: 0, z: 0 }, true); v!.input.throttle = 0; }
        if (!faded && wait < 0.5) { faded = true; r.fade(true); }
        if (wait <= 0) {
          setTimeout(() => r.fade(false), 220);
          if (tries <= 0) return best > 0 ? (r.vars.score = Math.round(best * 10) / 10, true) : 'No clean jump';
          spawn();
        }
        return false;
      }
      if (!present(v) || v.destroyed) { end('WRECKED', 0); return false; }
      const p = v.position, along = rig.along(p.x, p.z), side = rig.side(p.x, p.z);
      const nos = nitroOn(g);
      if (along < 0) {
        if (nos && along >= o.zone[0] && along <= o.zone[1]) { boostT += dt; if (!boosted && boostT > 0.35) { boosted = true; (g as any).floaters?.spawn?.('BOOST ✓', p.clone().setY(p.y + 2.2), '#5dff8a'); } }
        const cap = boosted ? o.boostCap : o.cap;
        const lv = v.body.linvel(), hs = Math.hypot(lv.x, lv.z);
        if (hs > cap) v.body.setLinvel({ x: (lv.x * cap) / hs, y: lv.y, z: (lv.z * cap) / hs }, true);
      }
      if (!crossed && along >= 0 && Math.abs(side) < 7) {
        crossed = true; hpLip = v.health;
        if (nos) {
          perfect = true;
          const lv = v.body.linvel();
          v.body.setLinvel({ x: lv.x * KICK, y: lv.y + LIFT, z: lv.z * KICK }, true);
          (g as any).floaters?.spawn?.('PERFECT LAUNCH', p.clone().setY(p.y + 2.5), '#ffd84a');
        }
      }
      air = crossed && (jm.flying || along > 2) ? Math.max(0, along) : 0;
      // level-flight glide: nose pitch from the body quaternion (forward = q·(0,0,1), y = 2(yz − wx))
      level = false;
      if (air > 0 && v.grounded === 0) {
        const q = v.body.rotation(), fy = 2 * (q.y * q.z - q.w * q.x);
        if (Math.abs(fy) < LEVEL) {
          level = true; levelT += dt;
          const lv = v.body.linvel();
          v.body.setLinvel({ x: lv.x, y: lv.y + GLIDE * dt, z: lv.z }, true);
        }
      }
      if (crossed && o.soft(along, side)) softT = 1.5;
      if (softT > 0) { softT -= dt; if (v.health < hpLip) v.health = hpLip; }
      if (v.health < 60) { end('WRECKED', 0); return false; }
      const w = crossed ? o.water(v, Math.max(0, along)) : null;
      if (w !== null) { if (typeof w === 'number') end('SPLASH', w); else end(w, 0); return false; }
      const d = jm.tick(v, dt);
      if (d > 0 && crossed) { // hops on the deck before the lip don't count
        const res = o.land(d, v);
        if (typeof res === 'number') end('LANDED', res); else end(res, 0);
        return false;
      }
      if (crossed && along < -6) { crossed = false; air = 0; } // rolled back onto the deck
      return false;
    },
    target: () => rig.lipPt,
    meter: () => (air > 0 ? { v: Math.min(1, air / (m.gold * 1.15)), label: `AIR ${air.toFixed(1)} M · GOLD ${m.gold} · BEST ${best.toFixed(1)}` } : null),
  };
}
