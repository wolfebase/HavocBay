import * as THREE from 'three';
import { playerCaused } from '../ai/PoliceTactics';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Particles } from '../fx/Particles';

/** Tuning (see report). severity = contactForce / vehicle mass; engine reports >= ~30. */
export const DMG = {
  /** severity below which an impact is free */ minSeverity: 120,
  /** hp per severity point above minSeverity */ perSeverity: 0.045,
  maxPerHit: 30,
  smokeHp: 55, blackSmokeHp: 30, fireHp: 12, fuse: 5, burnRate: 1.5,
  explosionRadius: 9, wreckBurn: 25, wreckRemove: 60, wreckRemoveDist: 80,
};

interface St {
  explodeAt: number; fuse: number; wreckT: number; lastH: number; ps: number;
  col: THREE.Color | null; rough: number; clear: number; blame: number;
}
const DARK = new THREE.Color(0x0a0a0a);
const _p = new THREE.Vector3(), _f = new THREE.Vector3(), _d = new THREE.Vector3();

export class Damage implements System {
  innocent = false;
  private st = new WeakMap<Vehicle, St>();
  private lights: THREE.PointLight[] = [];
  private lightT: number[] = [];
  private lightPeak: number[] = [];
  private lightNext = 0;
  private playerDead = false;

  constructor(private game: Game) {
    (game as any).damage = this;
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight(0xff9a45, 0, 80, 2);
      l.castShadow = false;
      game.gfx.scene.add(l);
      this.lights.push(l); this.lightT.push(99); this.lightPeak.push(0);
    }
    game.bus.on('impact', (e) => this.onImpact(e.vehicle, e.force, e.other));
    game.bus.on('explosion', (e) => { if (e.source !== this) this.explode(e.position, e.radius, 1, null, false); });
  }

  private get fx(): Particles | undefined { return (this.game as any).fx; }
  private state(v: Vehicle): St {
    let s = this.st.get(v);
    if (!s) { s = { explodeAt: -1, fuse: -1, wreckT: 0, lastH: v.health, ps: 1, col: null, rough: 0.3, clear: 1, blame: -99 }; this.st.set(v, s); }
    return s;
  }

  blamePlayer(v: Vehicle) { this.state(v).blame = this.game.time; }
  /** did the player hit, shoot or blast this car in the last 20 s? */
  blamed(v: Vehicle) { return this.game.time - this.state(v).blame <= 20; }

  private hitAt = new WeakMap<Vehicle, number>();
  private onImpact(v: Vehicle, force: number, other: Vehicle | null = null) {
    if (v.destroyed) return;
    const pv = this.game.player.vehicle, cop = v === pv ? other : v; // (a police car that rams the player answers for it itself)
    if ((v === pv || other === pv) && !(pv && cop && cop !== pv && cop.kind === 'police' && !playerCaused(pv, cop))) this.blamePlayer(v);
    // one hit per 0.35 s: a car being pushed fires a contact event every step
    if (v === this.game.player.vehicle && other?.kind === 'police' && (this.game as any).wanted?.gentle) return; // first job: a bump with the police never wrecks the car
    const t = this.game.time;
    if (t - (this.hitAt.get(v) ?? -9) < 0.35) return;
    const sev = force / v.spec.mass;
    // scale by closing speed: nothing below 15 km/h, full damage from 40 km/h
    const a = v.body.linvel(), b = other ? other.body.linvel() : { x: 0, y: 0, z: 0 };
    const closeKmh = Math.max(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), v.impact, other ? other.impact : 0) * 3.6;
    const k = Math.min(1, Math.max(0, (closeKmh - 15) / 25));
    const dmg = Math.min(DMG.maxPerHit, Math.max(0, sev - DMG.minSeverity) * DMG.perSeverity * k);
    if (dmg > 0) this.hitAt.set(v, t);
    if (dmg <= 0) return;
    v.health = Math.max(0, v.health - dmg);
    if (v.health <= 0) this.state(v).explodeAt = this.game.time + 0.15;
  }

  hurtPlayer(amount: number, cause: string) {
    const p = this.game.player;
    if (p.health <= 0) return;
    const absorbed = Math.min(p.armor, amount * 0.5);
    p.armor -= absorbed;
    p.health = Math.max(0, p.health - (amount - absorbed));
    if (p.health <= 0 && !this.playerDead) { this.playerDead = true; this.game.bus.emit('playerDied', { cause }); }
  }

  update(dt: number) {
    const g = this.game, now = g.time, fx = this.fx;
    if (this.playerDead && g.player.health > 0) this.playerDead = false;
    // explosion light flashes
    for (let i = 0; i < 4; i++) {
      if (this.lightT[i] > 1) continue;
      this.lightT[i] += dt;
      this.lights[i].intensity = this.lightPeak[i] * Math.exp(-this.lightT[i] * 9) * (this.lightT[i] < 1 ? 1 : 0);
      if (this.lightT[i] > 1) this.lights[i].intensity = 0;
    }
    for (let i = g.vehicles.length - 1; i >= 0; i--) {
      const v = g.vehicles[i], s = this.state(v);
      if (v.destroyed) { this.wreck(v, s, dt, fx); continue; }
      if (s.explodeAt > 0 && now >= s.explodeAt) { this.explodeVehicle(v); continue; }
      const h = v.health;
      if (h <= 0 && s.explodeAt < 0) s.explodeAt = now + 0.2;
      const ps = h < DMG.blackSmokeHp ? 0.6 : 1;
      if (ps !== s.ps) { s.ps = ps; (v as any).powerScale = ps; }
      if (Math.abs(h - s.lastH) >= 1.5) { s.lastH = h; this.darken(v, s, (100 - h) / 100 * 0.8); }
      if (h < DMG.smokeHp && fx) {
        v.forward(_f);
        _p.copy(v.position).addScaledVector(_f, v.spec.hz * 0.8); _p.y += 0.5;
        fx.emit('engineSmoke', _p, { damage: Math.min(1, (DMG.smokeHp - h) / (DMG.smokeHp - DMG.blackSmokeHp)), intensity: 1 });
        if (h < DMG.fireHp) fx.emit('fire', _p, { intensity: 1 });
      }
      if (h < DMG.fireHp) {
        if (s.fuse < 0) s.fuse = DMG.fuse;
        s.fuse -= dt;
        v.health = Math.max(0.5, v.health - dt * DMG.burnRate);
        if (s.fuse <= 0) this.explodeVehicle(v);
      } else if (s.fuse >= 0) s.fuse = -1;
    }
  }

  private wreck(v: Vehicle, s: St, dt: number, fx?: Particles) {
    const g = this.game;
    s.wreckT += dt;
    if (fx) {
      v.forward(_f);
      _p.copy(v.position).addScaledVector(_f, v.spec.hz * 0.3); _p.y += 0.5;
      if (s.wreckT < DMG.wreckBurn) fx.emit('fire', _p, { intensity: 1 - 0.6 * s.wreckT / DMG.wreckBurn });
      if (s.wreckT < DMG.wreckRemove * 0.7) fx.emit('engineSmoke', _p, { damage: 1, intensity: s.wreckT < DMG.wreckBurn ? 0.8 : 0.5 });
    }
    if (s.wreckT > DMG.wreckRemove && g.player.vehicle !== v && !v.driver && v.position.distanceTo(g.player.position) > DMG.wreckRemoveDist) g.removeVehicle(v);
  }

  private darken(v: Vehicle, s: St, frac: number, wreck = false) {
    const m = (v as any).bodyMat as THREE.MeshPhysicalMaterial | undefined;
    if (!m || !m.color) return;
    if (!s.col) { s.col = m.color.clone(); s.rough = m.roughness ?? 0.3; s.clear = (m as any).clearcoat ?? 0; }
    m.color.copy(s.col).lerp(DARK, wreck ? 0.97 : Math.min(0.6, frac));
    m.roughness = wreck ? 1 : s.rough + (1 - s.rough) * Math.min(0.7, frac);
    if ('clearcoat' in m) m.clearcoat = wreck ? 0 : s.clear * (1 - Math.min(1, frac * 1.2));
    if (wreck) { if ('metalness' in m) m.metalness = 0.1; (m as any).envMapIntensity = 0.1; }
  }

  /** Blow up a vehicle: mark wrecked, fireball, impulse, chain damage. */
  explodeVehicle(v: Vehicle) {
    if (v.destroyed) return;
    const g = this.game, s = this.state(v);
    v.destroyed = true; v.health = 0;
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
    if (v.driver === 'ai') g.traffic.release(v);
    s.wreckT = 0; s.explodeAt = -1; s.fuse = -1;
    const byPlayer = g.player.vehicle === v || this.blamed(v);
    if (g.player.vehicle === v) {
      g.player.exit();
      g.bus.emit('playerExitVehicle', { vehicle: v });
      this.hurtPlayer(35, 'explosion');
    }
    _d.copy(v.position); _d.y += 0.4;
    const prevInnocent = this.innocent;
    this.innocent = this.game.time - s.blame > 20;
    try { this.explode(_d, DMG.explosionRadius, 1, v); } finally { this.innocent = prevInnocent; }
    this.darken(v, s, 1, true);
    (v as any).powerScale = 0;
    g.bus.emit('vehicleDestroyed', { vehicle: v, byPlayer });
  }

  /** Radial explosion: fx, light, shake, impulses, damage. `source` is excluded from damage (but is thrown). */
  explode(position: THREE.Vector3, radius = DMG.explosionRadius, power = 1, source: Vehicle | null = null, emitEvent = true) {
    const g = this.game, now = g.time;
    const pos = _d.copy(position); // may alias _d: copy before reuse
    const px = pos.x, py = pos.y, pz = pos.z;
    const c = new THREE.Vector3(px, py, pz);
    this.fx?.emit('explosion', c, { radius, kind: source ? 'car' : 'bomb' });
    if (emitEvent) g.bus.emit('explosion', { position: c, radius, source: this, byPlayer: !this.innocent });

    // light flash (pooled)
    const li = this.lightNext++ & 3;
    this.lights[li].position.set(px, py + 1.5, pz);
    this.lightT[li] = 0; this.lightPeak[li] = 9000 * power * (radius / 9);
    this.lights[li].intensity = this.lightPeak[li];

    // camera shake
    const dc = c.distanceTo(g.gfx.camera.position);
    g.shake = Math.min(0.38, g.shake + 0.32 * power * Math.pow(Math.max(0, 1 - dc / 90), 1.2));

    // impulses on every dynamic body
    const R = radius * 1.5;
    g.world.bodies.forEach((b) => {
      if (!b.isDynamic()) return;
      const t = b.translation();
      let dx = t.x - px, dy = t.y - py, dz = t.z - pz;
      const d = Math.hypot(dx, dy, dz);
      if (d > R) return;
      const fall = Math.pow(1 - d / R, 1.2);
      const hl = Math.hypot(dx, dz) || 1;
      dx = dx / hl; dz = dz / hl;
      const up = d < 1 ? 1.5 : 0.6;
      const k = b.mass() * 13 * power * fall * (b === source?.body ? 0.8 : 1);
      const n = Math.hypot(dx, up, dz);
      b.applyImpulse({ x: dx / n * k, y: up / n * k, z: dz / n * k }, true);
      const tq = b.mass() * 3.2 * fall * power;
      b.applyTorqueImpulse({ x: (Math.random() - 0.5) * 2 * tq, y: (Math.random() - 0.5) * 2 * tq * 0.6, z: (Math.random() - 0.5) * 2 * tq }, true);
    });

    // vehicle damage + chain reactions
    const dr = radius * 1.2;
    for (const v of g.vehicles) {
      if (v === source || v.destroyed) continue;
      const d = v.position.distanceTo(c);
      if (d > dr) continue;
      const fall = 1 - d / dr;
      if (!this.innocent) this.blamePlayer(v);
      v.health = Math.max(0, v.health - 130 * fall * power);
      if (v.health <= 0) { const s = this.state(v); if (s.explodeAt < 0) s.explodeAt = now + 0.3 + d * 0.05; }
    }

    // player on foot
    const p = g.player;
    if (!p.vehicle) {
      const d = p.position.distanceTo(c);
      if (d < dr) this.hurtPlayer(140 * Math.pow(1 - d / dr, 2) * power, 'explosion');
    }
  }
}
