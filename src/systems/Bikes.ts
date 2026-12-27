import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Bike, BIKE_SPECS, BIKE_RIDE_H } from '../entities/Bike';
import { CharacterModel, MODELS, LOOKS } from '../entities/CharacterModel';
import { Player } from '../entities/Player';
import { craftUi } from './Boats';
import { AUDIO } from '../audio/AudioEngine';
import type { LoopHandle } from '../audio/AudioEngine';
import { IS_TOUCH } from '../core/Tier';

const ENGINE = AUDIO + 'oga/engine/engine_loop_3_0.wav';
const COLORS = [0xd8121f, 0x1f4fc2, 0xe6c619, 0x16181b, 0x0fa07a, 0xd97a12, 0x7d2fc2, 0xe8e8e8];
const _a = new THREE.Vector3(), _b = new THREE.Vector3();

/**
 * Rideable motorbikes (procedural sport bike + chopper). Mount and dismount with the CAR button / F prompt.
 * Throttle/brake-reverse and steer (stick on phones, W/S and A/D on desktop; it leans by itself), brake, stand the bike up. Slam the throttle at low speed for a wheelie,
 * brake hard at speed for a stoppie. A hard crash throws the rider (damage + fling). Mounting sets game.flying / game.bikeRide.
 */
export class Bikes implements System {
  bikes: Bike[] = [];
  active: Bike | null = null;
  private ui: ReturnType<typeof craftUi>;
  private rider: CharacterModel | null = null;
  private loop: LoopHandle | null = null;
  private loopRetry = 0;
  private prevCamDist = 6.5;
  private lastMouse = 0;
  private flipT = 0;
  private wheelieT = 0;

  constructor(private game: Game) {
    (game as any).bikes = this;
    (game as any).bikeRide = null;
    // NOTE: game.sweepers belongs to the Sweepers system (an object, not an array).
    // Bikes keep their own list under bikeSweepers so Destructibles can sweep them safely.
    const sw: any[] = ((game as any).bikeSweepers ??= []);
    this.ui = craftUi(game);
    try { this.populate(); } catch (e) { console.warn('bikes failed to spawn', e); }
    for (const b of this.bikes) sw.push(b);
    game.bus.on('playerDied', () => { if (this.active) this.dismount(true, 0); });
  }

  private add(kind: 'sport' | 'chopper', x: number, z: number, yaw: number) {
    const n = this.bikes.length;
    this.bikes.push(new Bike(this.game, BIKE_SPECS[kind], new THREE.Vector3(x, 0.18, z), yaw, COLORS[n % COLORS.length]));
  }

  private populate() {
    // by the spawn point
    this.add('sport', 11.2, 34, 0);
    this.add('chopper', 11.2, 39.5, 0);
    // sidewalk edges of Neon Strip (and a few other districts)
    const want: Record<string, number> = { neon: 3, downtown: 1, beach: 1, midtown: 1 };
    const got: Record<string, number> = {};
    let k = 0;
    for (const lot of this.game.city.plan.lots) {
      const key = lot.dist.key;
      if (!want[key] || (got[key] ?? 0) >= want[key] || lot.kind === 'canal') continue;
      if (Math.hypot(lot.cx, lot.cz) < 60) continue;
      got[key] = (got[key] ?? 0) + 1;
      const east = k++ % 2 === 0;
      const x = east ? lot.cx + 29.8 : lot.cx - 29.8, z = lot.cz + 8 + (k % 3) * 3;
      this.add(key === 'neon' && k % 2 ? 'chopper' : 'sport', x, z, east ? 0 : Math.PI);
    }
  }

  fixedUpdate(dt: number) {
    const g = this.game, inp = g.input;
    for (const b of this.bikes) {
      if (b === this.active && !g.dead) {
        b.input.throttle = inp.axis('KeyS', 'KeyW'); b.input.steer = inp.axis('KeyA', 'KeyD'); b.input.brake = inp.down('Space');
      } else if (b === this.active) { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
      b.fixedUpdate(dt);
      if (b.position.y < -8) { b.stand(); b.body.setTranslation({ x: 11.2, y: 1, z: 34 }, true); }
    }
  }

  private mountT = -9;
  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    let prompt = '';
    for (const b of this.bikes) {
      b.sync();
      if (b === this.active || this.active || (g as any).flying || p.vehicle || g.dead) continue;
      if (g.time - ((g as any).craftExitT ?? -9) < 0.35) continue;
      const d = Math.hypot(b.position.x - p.position.x, b.position.z - p.position.z);
      if (d < 2.9 && Math.abs(b.position.y - p.position.y - 0.4) < 2 && !g.nearestVehicle(4.2)) {
        prompt = `F — ride ${b.s.name}`;
        if (inp.pressed('KeyF')) { inp.consume('KeyF'); this.mount(b); this.mountT = g.time; }
      }
    }
    this.ui.setPrompt('bike', this.active ? '' : prompt);
    if (this.active) this.updateRide(dt);
    else this.sound(null);
  }

  private ensureRider() {
    if (this.rider) return this.rider;
    try {
      const r = new CharacterModel(MODELS.man);
      r.applyLook(LOOKS.player);
      r.object.visible = false;
      this.rider = r;
    } catch { this.rider = null; }
    return this.rider;
  }

  private mount(b: Bike) {
    const g = this.game, p = g.player;
    if (b.upright < 0.6) b.stand();
    this.active = b; b.driver = 'player';
    (g as any).flying = b; (g as any).bikeRide = b;
    p.body.setEnabled(false);
    this.prevCamDist = g.camDist; g.camDist = 3.2;
    g.camYaw = b.yaw + Math.PI;
    const r = this.ensureRider();
    if (r) {
      b.mesh.add(r.object);
      r.object.position.set(0, b.s.seatY - 0.5 - BIKE_RIDE_H * 0 , b.s.seatZ);
      r.object.rotation.set(b.s.id === 'sport' ? 0.28 : -0.1, 0, 0);
      r.object.visible = true;
      r.play(r.has('drive') ? 'drive' : 'sit', 0.1);
    }
    g.hud.toast(b.s.name.toUpperCase(), IS_TOUCH ? 'steer with the stick · GAS throttle · BRAKE reverse · DRIFT brake · FLIP stand up · EXIT dismount' : 'W/S throttle · A/D steer · SPACE brake · R stand up · F dismount', 5);
  }

  private updateRide(dt: number) {
    const g = this.game, p = g.player, b = this.active!, inp = g.input;
    p.body.setTranslation({ x: b.position.x, y: b.position.y + 1, z: b.position.z }, false);
    p.position.copy(b.position);
    p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true;
    p.mesh.visible = false;
    this.rider?.update(dt);
    // camera
    g.camYaw += inp.axis('ArrowRight', 'ArrowLeft') * 1.9 * dt;
    if (inp.mouseDX || inp.mouseDY || inp.axis('ArrowRight', 'ArrowLeft')) this.lastMouse = g.time;
    const sp = Math.abs(b.speed);
    if (g.time - this.lastMouse > 1.2 && sp > 2) {
      let d = b.yaw + Math.PI - g.camYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      g.camYaw += d * Math.min(1, 3.2 * dt);
      g.camPitch += (0.2 - g.camPitch) * Math.min(1, 1.5 * dt);
    }
    if (sp > 25) g.shake = Math.max(g.shake, Math.min(0.012, (sp - 25) * 0.0004));
    // wheelie bonus + HUD
    if (b.wheelie > 0.25 && b.grounded === 1) this.wheelieT += dt; else { if (this.wheelieT > 2.5) g.bus.emit('cash', { amount: Math.round(this.wheelieT * 20), reason: 'wheelie' }); this.wheelieT = 0; }
    this.ui.setHud('bike', `${b.s.name.toUpperCase()}<br>SPD <span style="color:#ffd45a">${(sp * 3.6).toFixed(0)}</span> km/h${this.wheelieT > 0.6 ? `<br><span style="color:#8dff9a">WHEELIE ${this.wheelieT.toFixed(1)}s</span>` : ''}`);
    this.sound(b);
    // crash: a hard stop or being flipped throws the rider
    const imp = (b as any).lastImpact ?? 0;
    this.flipT = b.upright < 0.25 ? this.flipT + dt : 0;
    if (imp > 12 && !g.dead) { this.dismount(true, Math.min(50, (imp - 10) * 3)); return; }
    if (this.flipT > 0.35) { this.dismount(true, 12); return; }
    if (inp.pressed('KeyR')) b.stand();
    if (g.dead) { this.dismount(true, 0); return; }
    if (inp.pressed('KeyF') && g.time - this.mountT > 0.3) this.dismount(sp > 6, sp > 6 ? sp * 0.6 : 0);
  }

  /** thrown = player flies off with the bike's momentum (and the bike goes down). */
  dismount(thrown: boolean, hurt: number) {
    const g = this.game, p = g.player, b = this.active;
    if (!b) return;
    const lv = b.body.linvel();
    const left = _a.set(1, 0, 0).applyQuaternion(b.quaternion);
    left.y = 0; left.normalize();
    const ground = b.position.y - BIKE_RIDE_H;
    const px = b.position.x + left.x * 1.0, pz = b.position.z + left.z * 1.0;
    p.body.setEnabled(true);
    p.body.setTranslation({ x: px, y: Math.max(ground, 0.1) + Player.HALF_H + Player.RADIUS + (thrown ? 0.6 : 0.1), z: pz }, true);
    p.position.set(px, Math.max(ground, 0.1), pz);
    p.mesh.visible = true;
    if (thrown) { p.velocity.set(lv.x * 0.75, 4.5, lv.z * 0.75); p.grounded = false; b.crashT = 3.5; g.shake += 0.12; } else { p.velocity.set(0, 0, 0); p.facing = b.yaw; }
    if (hurt > 0.5) g.hurtPlayer(hurt, 'motorcycle crash');
    b.driver = null; b.input.throttle = 0; b.input.steer = 0; b.input.brake = true;
    if (this.rider) { b.mesh.remove(this.rider.object); this.rider.object.visible = false; }
    this.active = null;
    (g as any).flying = null; (g as any).bikeRide = null; (g as any).craftExitT = g.time;
    g.camDist = this.prevCamDist;
    this.ui.setHud('bike', '');
    this.sound(null);
    if (thrown && hurt > 15) g.bus.emit('toast', { big: 'WIPEOUT', small: 'ouch' });
    void _b;
  }

  private sound(b: Bike | null) {
    const eng = (this.game as any).audio?.eng;
    if (!eng) return;
    if (!b) { if (this.loop) { this.loop.stop(); this.loop = null; } return; }
    if (!this.loop || !this.loop.alive) {
      if (this.game.time < this.loopRetry) return;
      this.loop = eng.loop(ENGINE, { volume: 0, rate: 1, filter: 4500 }) as LoopHandle;
      if (!this.loop.alive) { this.loop = null; this.loopRetry = this.game.time + 1; return; }
    }
    const sp = Math.min(1, Math.abs(b.speed) / b.s.top), th = Math.abs(b.input.throttle);
    this.loop.setRate(0.7 + sp * 1.5 + th * 0.35);
    this.loop.setVolume(0.35 + 0.35 * Math.max(th, sp));
  }
}
