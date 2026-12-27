import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { Player } from '../entities/Player';
import { waterHeight, waterLevelAt, SEA_Y } from '../entities/Boat';
import { landSpot } from './Boats';
import { terrainHeight } from '../world/Layout';
import { isBelow } from '../world/casinoBelow';
import { AUDIO } from '../audio/AudioEngine';

const SOFT = Array.from({ length: 5 }, (_, i) => `${AUDIO}kenney-impact-sounds/impactSoft_heavy_00${i}.ogg`);
const SWIM_DEPTH = 1.7, WADE_DEPTH = 1.3;
const DROWN_AFTER = 3, WRECK_REMOVE = 30;
const _p = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _imp = { x: 0, y: 0, z: 0 };
const _trans = { x: 0, y: 0, z: 0 };

interface Wet { in: boolean; t: number; dead: boolean; deadT: number; bub: number; }

/**
 * Water interaction: on-foot swimming (hover at the surface, slow, ripples, SPACE to climb onto a dock / beach edge) and vehicles that
 * drive into the bay (splash event + burst, water drag, engine dies after 3 s submerged, driver ejected to swim, wreck removed after 30 s).
 */
export class Swimming implements System {
  swimming = false;
  private feet = 0;
  private rippleT = 0;
  private hinted = false;
  private wet = new Map<Vehicle, Wet>();

  constructor(private game: Game) {
    (game as any).swimming = this;
    game.bus.on('splash', (e) => this.splashFx(e.position, e.speed));
  }

  private get fx(): any { return (this.game as any).fx; }

  private depthAt(x: number, z: number) { return (this.game.city.waterLevel?.(x, z) ?? SEA_Y) - terrainHeight(x, z); }
  /** water surface: animated sea, or the flat level of inland water (reservoir) from city.waterLevel */
  private surfAt(x: number, z: number, t: number) { const lv = this.game.city.waterLevel?.(x, z); return lv != null && lv > SEA_Y + 0.5 ? lv : waterHeight(x, z, t); }

  private splashFx(pos: THREE.Vector3, speed: number) {
    const k = Math.min(3.2, 0.5 + speed / 7);
    const fx = this.fx;
    if (fx) {
      _p.set(pos.x, waterLevelAt(pos.x, pos.z) + 0.05, pos.z);
      fx.emit('waterSplash', _p, { intensity: k });
      if (speed > 8) { fx.emit('waterSplash', _p, { intensity: k * 0.8 }); fx.emit('waterSplash', _p.set(pos.x + 0.8, waterLevelAt(pos.x, pos.z), pos.z), { intensity: k * 0.6 }); }
    }
    (this.game as any).audio?.play?.(SOFT[(Math.random() * SOFT.length) | 0], { position: pos, volume: Math.min(1, 0.35 + speed * 0.04), rate: 0.8, lowpass: 2200, rateJitter: 0.1 });
    (this.game as any).boats?.wake?.spawn(pos.x, waterLevelAt(pos.x, pos.z) + 0.05, pos.z, 1.5 + k, 2.4, 0.9);
  }

  fixedUpdate(dt: number) {
    const g = this.game, p = g.player;
    // on-foot: cap horizontal speed before Player.fixedUpdate accelerates (net swim speed ~2.2 walk / 3.3 sprint)
    if (this.swimming) {
      p.velocity.y = 0;
      const h = Math.hypot(p.velocity.x, p.velocity.z);
      if (h > 1.8) { p.velocity.x *= 1.8 / h; p.velocity.z *= 1.8 / h; }
    }
    // vehicles
    const t = g.time;
    for (const v of g.vehicles) {
      if (v.destroyed && !this.wet.has(v)) continue;
      const pos = v.body.translation();
      if (!g.city.isWater(pos.x, pos.z)) { const w = this.wet.get(v); if (w && w.in) w.in = false; if (w && !w.dead) w.t = 0; if (!w || !w.dead) continue; } // back on land: the next dip starts from zero
      let w = this.wet.get(v);
      if (!w) this.wet.set(v, (w = { in: false, t: 0, dead: false, deadT: 0, bub: 0 }));
      const surf = this.surfAt(pos.x, pos.z, t);
      const under = pos.y < surf - 0.1;
      if (under && !w.in) {
        w.in = true;
        const lv = v.body.linvel();
        const sp = Math.hypot(lv.x, lv.y, lv.z);
        if (sp > 2.5) g.bus.emit('splash', { position: _p2.set(pos.x, surf, pos.z), speed: sp });
        // water takes the speed: big drag impulse on entry
        _imp.x = -lv.x * v.spec.mass * 0.25; _imp.y = 0; _imp.z = -lv.z * v.spec.mass * 0.25; v.body.applyImpulse(_imp, true);
      } else if (!under && w.in && pos.y > surf + 0.4) w.in = false;
      if (w.in) {
        // buoyancy ~60% of weight + heavy drag (impulses: Vehicle.fixedUpdate wipes forces each step)
        const m = v.spec.mass, lv = v.body.linvel();
        const k = Math.min(1, 1.6 * dt);
        _imp.x = -lv.x * m * k; _imp.y = m * 22 * 0.62 * dt - lv.y * m * Math.min(1, 2.2 * dt); _imp.z = -lv.z * m * k; v.body.applyImpulse(_imp, true);
        w.t += dt;
        if (!w.dead && w.t > DROWN_AFTER) this.drown(v, w);
      }
      if (w.dead) {
        (v as any).powerScale = 0; v.input.throttle = 0;
        w.deadT += dt;
        if (w.deadT > WRECK_REMOVE && g.player.vehicle !== v && !v.driver) { g.removeVehicle(v); this.wet.delete(v); }
      }
    }
  }

  /** a car put back on the road (next try of a jump trial): engine dry again */
  dry(v: Vehicle) { if (this.wet.delete(v)) (v as any).powerScale = 1; }

  private drown(v: Vehicle, w: Wet) {
    const g = this.game, p = g.player;
    w.dead = true;
    (v as any).powerScale = 0; v.input.throttle = 0;
    g.bus.emit('toast', { big: 'ENGINE FLOODED', small: v === p.vehicle ? 'swim for it' : '' });
    if (p.vehicle === v) {
      p.exit();
      g.bus.emit('playerExitVehicle', { vehicle: v });
      const t = v.body.translation(), surf = this.surfAt(t.x, t.z, g.time);
      const bt0 = p.body.translation(); _trans.x = bt0.x; _trans.y = surf - 1.0 + Player.HALF_H + Player.RADIUS; _trans.z = bt0.z; p.body.setTranslation(_trans, true);
      p.velocity.set(0, 0, 0);
      this.feet = surf - 1.0;
    }
    this.splashFx(_p.set(v.position.x, waterLevelAt(v.position.x, v.position.z), v.position.z), 5);
  }

  update(dt: number) {
    const g = this.game, p = g.player, t = g.time, fx = this.fx;
    // vehicle bubbles
    for (const [v, w] of this.wet) {
      if (!g.vehicles.includes(v)) { this.wet.delete(v); continue; }
      if (!w.in) continue;
      w.bub -= dt;
      if (w.bub <= 0 && fx) { w.bub = w.dead ? 0.35 : 0.2; fx.emit('waterSplash', _p.set(v.position.x + (Math.random() - 0.5) * 1.5, waterHeight(v.position.x, v.position.z, t) + 0.05, v.position.z + (Math.random() - 0.5) * 2), { intensity: w.dead ? 0.2 : 0.35 }); }
    }
    // ---- on foot ----
    const free = !p.vehicle && !(g as any).flying && !g.dead && !isBelow(p.position); // below deck on the Casino Boat the floor is dry
    if (!free) { this.swimming = false; return; }
    const x = p.position.x, z = p.position.z;
    const water = this.surfAt(x, z, t);
    const inWater = g.city.isWater(x, z);
    const depth = inWater ? this.depthAt(x, z) : 0;
    if (!this.swimming) {
      if (inWater && depth > SWIM_DEPTH && p.position.y < water + 0.6) {
        this.swimming = true; this.feet = p.position.y;
        const fall = Math.max(0, -p.velocity.y);
        g.bus.emit('splash', { position: _p2.set(x, water, z), speed: 3 + fall });
        if (!this.hinted) { this.hinted = true; g.bus.emit('toast', { big: 'SWIMMING', small: 'SPACE at an edge to climb out' }); }
      }
    } else if (!inWater || depth < WADE_DEPTH) this.swimming = false;
    if (!this.swimming) return;

    // hover at the surface, shoulders out
    const target = water - 1.05 + Math.sin(t * 2.1) * 0.03;
    this.feet += (target - this.feet) * (1 - Math.exp(-dt * 9));
      const bt = p.body.translation(); _trans.x = bt.x; _trans.y = this.feet + Player.HALF_H + Player.RADIUS; _trans.z = bt.z; p.body.setTranslation(_trans, true);
    p.velocity.y = 0; p.grounded = false;
    p.position.y = this.feet;
    const sp = p.moveSpeed;
    this.rippleT -= dt;
    if (this.rippleT <= 0) {
      this.rippleT = sp > 0.5 ? 0.16 : 0.55;
      (g as any).boats?.wake?.spawn(x, water + 0.04, z, 0.9 + sp * 0.12, 2.2, 0.55);
      if (sp > 1.2 && fx) fx.emit('waterSplash', _p.set(x, water, z), { intensity: 0.14 });
    }
    // climb out: SPACE with solid ground ahead above the waterline
    if (g.input.pressed('Space')) {
      const fx0 = Math.sin(p.facing), fz0 = Math.cos(p.facing);
      for (const d of [1.0, 1.6, 2.2]) {
        const s = landSpot(g, x + fx0 * d, z + fz0 * d);
        if (s && s.y - water < 2.8) {
          p.body.setTranslation({ x: s.x, y: s.y + Player.HALF_H + Player.RADIUS + 0.1, z: s.z }, true);
          p.velocity.set(0, 2, 0); this.swimming = false;
          break;
        }
      }
    }
  }
}
