import * as THREE from 'three';
import type { Game } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import type { Ground } from './Ground';
import { FlameBatch, FS, K_FIRE, K_NITRO, K_SMOKE, K_SOOT } from './Flames';
import { StreakBatch, SS } from './Streaks';
import { DebrisPool, HolePool } from './Solids';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(a: T[]) => a[(Math.random() * a.length) | 0];
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _f = new THREE.Vector3(), _v = new THREE.Vector3(), _n = new THREE.Vector3();
const WALL_COL = [0x77726b, 0x8a857c, 0x5f5b55], CAR_COL = [0x1b1b1d, 0x2a2a2c, 0x8c1a16, 0x3a3d44, 0x6b6e75], BOMB_COL = [0x2b2926, 0x3d3a35, 0x55504a];

export type ExplosionKind = 'bomb' | 'grenade' | 'rocket' | 'car' | string;
export type Surface = 'metal' | 'concrete' | 'asphalt' | 'dirt' | 'water' | 'flesh' | 'glass';
interface Column { on: boolean; x: number; y: number; z: number; t: number; dur: number; acc: number; s: number; car: boolean; }
interface Chimney { x: number; y: number; z: number; }

/**
 * Next-gen FX layer on top of Particles: procedural fire/smoke billboards (Flames), stretched HDR streaks (Streaks), tumbling debris
 * and bullet-hole decals (Solids). All pooled, ring-buffered, zero per-frame allocation. Draw calls: 4 (each hides itself when empty).
 */
export class FxDirector {
  fire = new FlameBatch(1400);
  streaks = new StreakBatch(2200);
  debris = new DebrisPool(96);
  holes = new HolePool(64);
  /** FOV punch in degrees (consumed by Game.updateCamera through fovPunch()). */
  punch = 0;
  private dt = 1 / 60;
  private cols: Column[] = [];
  private light: THREE.PointLight;
  private lightT = 9;
  private chimneys: Chimney[] | null = null;
  private scorchUntil = 0; private ringUntil = 0;
  private flash = 0; private litterAcc = 0; private flyAcc = 0; private chAcc = 0;
  private fwd = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game, private ground: Ground) {
    const sc = game.gfx.scene;
    sc.add(this.fire.mesh, this.streaks.mesh, this.debris.mesh, this.holes.mesh);
    for (let i = 0; i < 8; i++) this.cols.push({ on: false, x: 0, y: 0, z: 0, t: 0, dur: 0, acc: 0, s: 1, car: false });
    this.light = new THREE.PointLight(0xffb060, 0, 16, 2); this.light.castShadow = false;
    sc.add(this.light);
    this.debris.trail = (x, y, z, age) => {
      if (Math.random() < 0.07) this.f(K_SMOKE, x, y, z, rnd(-0.3, 0.3), rnd(0.3, 1), rnd(-0.3, 0.3), rnd(0.9, 1.6), 0.15, 0.7, 0.22, 0.21, 0.2, 0.35, 1.2, 0.2, 0.4);
      if (age < 0.5 && Math.random() < 0.18) this.f(K_FIRE, x, y, z, 0, rnd(0.5, 1.5), 0, rnd(0.2, 0.35), 0.25, 0.5, 1, 1, 1, 0.8, 1, 1, 0);
    };
    game.bus.on('shot', (e) => { if (!e.hit) return; if (e.surface) this.onKnown(e.from, e.to, e.surface, e.normal); else this.onHit(e.from, e.to); });
    game.bus.on('pedHit', (e) => { _n.set(0, 0.4, 0); this.impact(e.position, _n, 'flesh'); });
    game.bus.on('tiresPopped', (e) => { this.sparkBurst(e.vehicle.position.x, 0.2, e.vehicle.position.z, 0, 0.6, 0, 14, 0.8); });
    game.bus.on('propHit', (e) => { if (e.speed > 3) { _n.set(0, 1, 0); this.impact(e.position, _n, e.type === 'hydrant' || e.type === 'bin' || e.type === 'lamp' ? 'metal' : 'concrete'); } });
  }

  // ------------------------------------------------------------------ helpers
  /** quality scale 0.35..1 */
  q(): number { const g = (this.game.gfx as any).quality as string; return g === 'low' ? 0.35 : g === 'medium' ? 0.6 : g === 'high' ? 0.85 : 1; }
  private cnt(rate: number) { const x = rate * this.dt; let n = Math.floor(x); if (Math.random() < x - n) n++; return n; }
  private f(kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, drag: number, buoy: number, wind: number) {
    const s = FS; s.kind = kind; s.x = x; s.y = y; s.z = z; s.vx = vx; s.vy = vy; s.vz = vz; s.life = life; s.s0 = s0; s.s1 = s1;
    s.r = r; s.g = g; s.b = b; s.a = a; s.drag = drag; s.buoy = buoy; s.wind = wind; s.rot = Math.random() * 6.28; s.rv = rnd(-0.9, 0.9);
    this.fire.add();
  }
  private sk(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, w: number, stretch: number, r0: number, g0: number, b0: number, r1: number, g1: number, b1: number, a: number, drag: number, grav: number, bounce: number) {
    const s = SS; s.x = x; s.y = y; s.z = z; s.vx = vx; s.vy = vy; s.vz = vz; s.life = life; s.w = w; s.stretch = stretch;
    s.r0 = r0; s.g0 = g0; s.b0 = b0; s.r1 = r1; s.g1 = g1; s.b1 = b1; s.a = a; s.drag = drag; s.grav = grav; s.bounce = bounce;
    this.streaks.add();
  }
  private camDist2(x: number, y: number, z: number) { const c = this.game.gfx.camera.position; const dx = x - c.x, dy = y - c.y, dz = z - c.z; return dx * dx + dy * dy + dz * dz; }

  // ------------------------------------------------------------------ public API
  shake(a: number) { const g = this.game; g.shake = Math.min(0.38, g.shake + a); }
  /** FOV punch consumer for Game.updateCamera (decays itself). */
  fovPunch(dt: number): number { const v = this.punch; this.punch *= Math.exp(-dt * 4.5); if (this.punch < 0.02) this.punch = 0; return v; }

  explosion(p: THREE.Vector3, radius: number, kind: ExplosionKind = 'bomb', doShake = true) {
    const g = this.game, now = g.time, q = this.q(), s = Math.max(0.35, radius / 9), car = kind === 'car';
    const x = p.x, z = p.z, gy = Math.min(Math.max(p.y, 0.4), 1.6), dc = Math.sqrt(this.camDist2(x, p.y, z));
    if (dc > 420) return;
    // 1. white-hot core flash (HDR: bloom pops), ~80-160 ms
    this.f(K_FIRE, x, gy + 0.6 * s, z, 0, 0, 0, 0.09, 3.2 * s, 14 * s, 2.4, 2.2, 2.0, 1, 0, 0, 0);
    this.f(K_FIRE, x, gy + 0.4 * s, z, 0, 0, 0, 0.17, 2 * s, 8 * s, 1.8, 1.5, 1.1, 1, 0, 0, 0);
    // 2. turbulent fireball
    const nF = Math.max(7, Math.round((car ? 14 : 17) * q));
    for (let i = 0; i < nF; i++) {
      const th = Math.random() * 6.28, ph = Math.acos(rnd(-0.25, 1)), sp = rnd(2, 8) * s, sx = Math.sin(ph) * Math.cos(th), sz = Math.sin(ph) * Math.sin(th), sy = Math.cos(ph);
      this.f(K_FIRE, x + sx * 0.7 * s, gy + sy * 0.7 * s + 0.4 * s, z + sz * 0.7 * s, sx * sp, sy * sp + 1.5, sz * sp, rnd(0.8, 1.55), rnd(2.2, 3.2) * s, rnd(5.4, 8.2) * s,
        car ? 1.0 : 1.0, car ? 0.78 : 1.0, car ? 0.6 : 0.9, 1, 2.0, 3.4, 0.1);
    }
    // 3. soot-black smoke ball, warm for the first moments, then a rolling column
    const nS = Math.round((car ? 26 : 20) * q);
    for (let i = 0; i < nS; i++) {
      const th = Math.random() * 6.28, sp = rnd(1, 5) * s, k = car ? 0.085 : 0.12;
      this.f(K_SOOT, x + rnd(-1.5, 1.5) * s, gy + rnd(0, 2.2) * s, z + rnd(-1.5, 1.5) * s, Math.cos(th) * sp, rnd(3, 8.5) * s * 0.75, Math.sin(th) * sp, rnd(3.4, 6), rnd(2.0, 2.8) * s, rnd(6.5, 10.5) * s,
        k, k * 0.97, k * 0.94, 0.9, 1.1, 0.9, 0.55);
    }
    for (const c of this.cols) if (!c.on) { c.on = true; c.x = x; c.y = gy; c.z = z; c.t = 0; c.dur = rnd(4, 6); c.acc = 0; c.s = s; c.car = car; break; }
    // 4. ground shockwave ring + dust skirt + persistent scorch (60 s, pooled 24)
    const nD = Math.round(14 * q);
    for (let i = 0; i < nD; i++) {
      const th = (i / nD) * 6.28 + rnd(-0.2, 0.2), sp = rnd(7, 14) * s;
      this.f(K_SMOKE, x, 0.5, z, Math.cos(th) * sp, rnd(0, 0.8), Math.sin(th) * sp, rnd(1.8, 3), 1.4 * s, rnd(4.5, 7) * s, 0.64, 0.57, 0.49, 0.5, 2.2, 0, 0.4);
    }
    this.ground.addRing(x, z, radius * 1.7, now);
    this.ground.addScorch(x, z, radius * 1.1, now);
    this.ringUntil = now + 1; this.scorchUntil = now + 62;
    // 5. embers / sparks: gravity, bounce, streak stretch
    const nSp = Math.round(52 * q);
    for (let i = 0; i < nSp; i++) {
      const th = Math.random() * 6.28, up = rnd(0.15, 1.1), sp = rnd(10, 30) * Math.pow(s, 0.8);
      this.sk(x, gy, z, Math.cos(th) * sp * (1 - up * 0.4), up * sp * 0.9 + 4, Math.sin(th) * sp * (1 - up * 0.4), rnd(1, 2.3), rnd(0.07, 0.15) * (0.6 + s * 0.4), 0.04,
        9, 6, 2.2, 3, 0.5, 0.05, 1, 0.25, 18, 0.45);
    }
    // 6. chunky tumbling debris with smoking trails
    const nDb = Math.max(4, Math.min(12, Math.round((6 + 6 * Math.min(1, s)) * q)));
    const pal = car ? CAR_COL : (gy < 1 ? BOMB_COL : WALL_COL);
    for (let i = 0; i < nDb; i++) {
      const th = Math.random() * 6.28, sp = rnd(4, 14) * Math.pow(s, 0.7);
      this.debris.add(x, gy, z, Math.cos(th) * sp, rnd(6, 15) * Math.pow(s, 0.6), Math.sin(th) * sp, rnd(0.2, 0.5) * Math.pow(s, 0.6), pick(pal), 4);
    }
    // 7. camera: FOV punch (+ shake when called directly; Damage.explode already shakes on the game path)
    const fall = Math.pow(Math.max(0, 1 - dc / (60 + radius * 9)), 1.3);
    if (doShake) this.shake(0.3 * Math.sqrt(s) * fall);
    this.punch = Math.min(14, this.punch + 9 * Math.sqrt(s) * fall);
  }

  muzzle(p: THREE.Vector3, d?: THREE.Vector3) {
    const dx = d?.x ?? 0, dy = d?.y ?? 0, dz = d?.z ?? 1, q = this.q();
    // 3-blade star: forward blade + two crossed side blades, plus hot puff and a smoke wisp
    this.sk(p.x, p.y, p.z, dx * 20, dy * 20, dz * 20, 0.055, 0.13, 0.05, 16, 11, 4, 6, 2, 0.5, 1, 0, 0, 0);
    this.sk(p.x, p.y, p.z, dx * 12, dy * 12, dz * 12, 0.05, 0.2, 0.05, 10, 7, 2.5, 4, 1.4, 0.3, 0.8, 0, 0, 0);
    for (let i = 0, n = Math.round(3 * q); i < n; i++) {
      _v.set(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)).cross(_n.set(dx, dy, dz)).normalize().multiplyScalar(rnd(6, 10));
      this.sk(p.x, p.y, p.z, _v.x + dx * 3, _v.y + dy * 3, _v.z + dz * 3, 0.04, 0.08, 0.05, 12, 8, 3, 4, 1.5, 0.3, 0.9, 0, 0, 0);
    }
    this.f(K_FIRE, p.x + dx * 0.15, p.y + dy * 0.15, p.z + dz * 0.15, dx, dy, dz, 0.07, 0.25, 0.7, 2.2, 1.8, 1.2, 1, 0, 0, 0);
    if (Math.random() < 0.5) this.f(K_SMOKE, p.x, p.y, p.z, dx * 2, dy * 2 + 0.4, dz * 2, 0.8, 0.1, 0.5, 0.7, 0.7, 0.7, 0.12, 2, 0.2, 0.5);
    if (this.camDist2(p.x, p.y, p.z) < 60 * 60) { this.light.position.copy(p); this.lightT = 0; this.flash = 1500; }
  }

  impact(p: THREE.Vector3, n: THREE.Vector3, surface: Surface = 'concrete') {
    const q = this.q(), nx = n.x, ny = n.y, nz = n.z;
    switch (surface) {
      case 'metal': {
        for (let i = 0, c = Math.round(8 * q) + 2; i < c; i++) {
          const sp = rnd(5, 15);
          this.sk(p.x, p.y, p.z, (nx + rnd(-0.7, 0.7)) * sp, (ny + rnd(-0.2, 1)) * sp, (nz + rnd(-0.7, 0.7)) * sp, rnd(0.25, 0.6), 0.03, 0.04, 8, 5.5, 2.4, 3, 1, 0.1, 1, 0.4, 20, 0.35);
        }
        // ricochet whine: two long fast streaks skimming away
        for (let i = 0; i < 2; i++) { const sp = rnd(22, 34); this.sk(p.x, p.y, p.z, (nx + rnd(-0.5, 0.5)) * sp, (ny * 0.5 + rnd(0, 0.5)) * sp, (nz + rnd(-0.5, 0.5)) * sp, 0.13, 0.03, 0.045, 9, 7, 4, 3, 1.5, 0.4, 1, 0, 2, 0); }
        this.f(K_FIRE, p.x, p.y, p.z, nx, ny, nz, 0.07, 0.15, 0.35, 2, 1.6, 0.9, 1, 0, 0, 0);
        this.f(K_SMOKE, p.x, p.y, p.z, nx * 0.8, ny * 0.8 + 0.5, nz * 0.8, 0.6, 0.08, 0.4, 0.5, 0.5, 0.5, 0.18, 2, 0.4, 0.5);
        break;
      }
      case 'water': {
        for (let i = 0, c = Math.round(9 * q) + 3; i < c; i++) { const a = Math.random() * 6.28, sp = rnd(0.5, 2); this.sk(p.x, p.y, p.z, Math.cos(a) * sp, rnd(4, 9), Math.sin(a) * sp, rnd(0.5, 0.9), 0.045, 0.05, 1.3, 1.6, 1.9, 0.5, 0.8, 1.1, 0.9, 0.1, 18, 0); }
        this.f(K_SMOKE, p.x, p.y + 0.2, p.z, 0, 2.5, 0, 0.9, 0.2, 0.9, 0.85, 0.92, 1, 0.3, 1.2, -1, 0.3);
        break;
      }
      case 'flesh': case 'glass': {
        // non-gory hit puff: dusty cloth/dust burst
        for (let i = 0, c = 3; i < c; i++) this.f(K_SMOKE, p.x + rnd(-0.1, 0.1), p.y + rnd(-0.1, 0.1), p.z + rnd(-0.1, 0.1), nx * 1.2 + rnd(-0.6, 0.6), ny + rnd(0, 0.9), nz * 1.2 + rnd(-0.6, 0.6), rnd(0.5, 0.9), 0.1, rnd(0.45, 0.8), 0.62, 0.57, 0.5, 0.4, 2.5, 0.2, 0.4);
        if (surface === 'glass') for (let i = 0; i < 6; i++) this.sk(p.x, p.y, p.z, rnd(-3, 3) + nx * 4, rnd(1, 4), rnd(-3, 3) + nz * 4, rnd(0.4, 0.8), 0.03, 0.03, 1.8, 2.6, 3.2, 0.6, 1, 1.4, 0.9, 0.2, 14, 0.3);
        break;
      }
      default: { // concrete / asphalt / dirt: dust chips + puff
        const dirt = surface === 'dirt', cr = dirt ? 0.52 : 0.6, cg = dirt ? 0.42 : 0.58, cb = dirt ? 0.3 : 0.55;
        for (let i = 0, c = Math.round(5 * q) + 1; i < c; i++) { const sp = rnd(2, 7); this.sk(p.x, p.y, p.z, (nx + rnd(-0.8, 0.8)) * sp, (ny + rnd(0, 1)) * sp, (nz + rnd(-0.8, 0.8)) * sp, rnd(0.35, 0.7), 0.025, 0.02, cr * 1.4, cg * 1.4, cb * 1.4, cr * 0.8, cg * 0.8, cb * 0.8, 0.9, 0.5, 16, 0.3); }
        for (let i = 0; i < 2; i++) this.f(K_SMOKE, p.x, p.y, p.z, nx * 1.5 + rnd(-0.6, 0.6), ny * 1.5 + rnd(0.2, 1), nz * 1.5 + rnd(-0.6, 0.6), rnd(0.6, 1.1), 0.12, rnd(0.6, 1.0), cr, cg, cb, 0.42, 2.2, 0.2, 0.4);
        if (!dirt) this.sk(p.x, p.y, p.z, nx * 6 + rnd(-2, 2), ny * 6 + 1, nz * 6 + rnd(-2, 2), 0.2, 0.03, 0.04, 6, 4, 1.8, 2, 0.5, 0.1, 1, 0.4, 14, 0.3);
      }
    }
  }

  /** burst of sparks (generic, used by scrapes / tyre pops) */
  sparkBurst(x: number, y: number, z: number, dx: number, dy: number, dz: number, n: number, k = 1, color?: number) {
    n = Math.round(n * this.q());
    // Tinted bursts keep the caller's hue at HDR brightness (normalised by the
    // strongest channel, uniform decay so the tint survives the fade).
    let r0 = 8, g0 = 5.5, b0 = 2.4, r1 = 3.5, g1 = 1, b1 = 0.15, fr = 1.8, fg = 1.3, fb = 0.8;
    if (color !== undefined) {
      const base = this._c.setHex(color);
      const m = Math.max(base.r, base.g, base.b, 1e-6);
      r0 = (base.r / m) * 8; g0 = (base.g / m) * 8; b0 = (base.b / m) * 8;
      r1 = r0 * 0.44; g1 = g0 * 0.44; b1 = b0 * 0.44;
      fr = r0 * 0.22; fg = g0 * 0.22; fb = b0 * 0.22;
    }
    for (let i = 0; i < n; i++) {
      const sp = rnd(4, 14) * (0.6 + 0.5 * k);
      this.sk(x, y, z, (dx + rnd(-1, 1)) * sp * 0.6, (dy + rnd(0, 1)) * sp * 0.6, (dz + rnd(-1, 1)) * sp * 0.6, rnd(0.3, 0.8), 0.05, 0.035, r0, g0, b0, r1, g1, b1, 1, 0.6, 20, 0.35);
    }
    this.f(K_FIRE, x, y, z, 0, 0, 0, 0.1, 0.3 * k + 0.2, 0.8 * k + 0.4, fr, fg, fb, 0.9, 0, 0, 0);
  }

  // ------------------------------------------------------------------ Particles.emit routing (return true when handled)
  handle(type: string, pos: THREE.Vector3, o: { dir?: THREE.Vector3; intensity?: number; vel?: THREE.Vector3; radius?: number; damage?: number; count?: number; kind?: string; color?: number }, k: number): boolean {
    const q = this.q();
    switch (type) {
      case 'explosion': this.explosion(pos, o.radius ?? 9, o.kind ?? 'bomb', false); return true;
      case 'muzzle': this.muzzle(pos, o.dir); return true;
      case 'bulletImpact': this.impact(pos, o.dir ?? _n.set(0, 1, 0), 'concrete'); return true;
      case 'bloodPuff': this.impact(pos, o.dir ?? _n.set(0, 0.3, 0), 'flesh'); return true;
      case 'sparks': {
        const n = o.count ?? Math.round(6 + 22 * Math.min(1.5, k));
        this.sparkBurst(pos.x, pos.y, pos.z, (o.dir?.x ?? 0) * 1.2, o.dir ? o.dir.y : 0.3, (o.dir?.z ?? 0) * 1.2, n / q, k, o.color);
        return true;
      }
      case 'tireSmoke': {
        const vx = (o.vel?.x ?? 0) * 0.22, vz = (o.vel?.z ?? 0) * 0.22;
        for (let n = this.cnt(30 * k * q); n > 0; n--) this.f(K_SMOKE, pos.x + rnd(-0.25, 0.25), pos.y + 0.1, pos.z + rnd(-0.25, 0.25), vx + rnd(-0.6, 0.6), rnd(0.4, 1.3), vz + rnd(-0.6, 0.6), rnd(1.8, 3.2), rnd(0.5, 0.9), rnd(2.6, 4.2), 0.9, 0.9, 0.92, 0.28 + 0.14 * k, 1.3, 0.3, 0.5);
        return true;
      }
      case 'dust': {
        const n = o.count ?? Math.max(1, Math.round(4 * k));
        const base = o.color !== undefined ? this._c.setHex(o.color) : null;
        const cr = base ? base.r : 0.66, cg = base ? base.g : 0.58, cb = base ? base.b : 0.47;
        for (let i = 0; i < n; i++) this.f(K_SMOKE, pos.x + rnd(-0.4, 0.4), pos.y + 0.1, pos.z + rnd(-0.4, 0.4), rnd(-1.5, 1.5) + (o.vel?.x ?? 0) * 0.2, rnd(0.4, 1.6), rnd(-1.5, 1.5) + (o.vel?.z ?? 0) * 0.2, rnd(1.2, 2.2), 0.6, rnd(2.2, 3.6), cr, cg, cb, 0.42, 1.5, 0.2, 0.5);
        return true;
      }
      case 'engineSmoke': {
        const dmg = o.damage ?? 0, v = 1 - Math.min(1, Math.max(0, dmg)), sh = 0.07 + 0.8 * v;
        for (let n = this.cnt(9 * k * (0.6 + dmg) * q); n > 0; n--) this.f(K_SMOKE, pos.x + rnd(-0.2, 0.2), pos.y, pos.z + rnd(-0.2, 0.2), (o.vel?.x ?? 0) * 0.2 + rnd(-0.4, 0.4), rnd(1.8, 3.4), (o.vel?.z ?? 0) * 0.2 + rnd(-0.4, 0.4), rnd(2.2, 4), 0.35, rnd(2, 3.4) + dmg * 2, sh, sh, sh, 0.5 + 0.3 * dmg, 0.7, 0.5, 0.5);
        return true;
      }
      case 'fire': {
        for (let n = this.cnt(22 * k * q); n > 0; n--) this.f(K_FIRE, pos.x + rnd(-0.4, 0.4), pos.y + rnd(0, 0.2), pos.z + rnd(-0.4, 0.4), (o.vel?.x ?? 0) * 0.15 + rnd(-0.4, 0.4), rnd(1.6, 3.2), (o.vel?.z ?? 0) * 0.15 + rnd(-0.4, 0.4), rnd(0.55, 0.95), rnd(0.6, 0.9), rnd(1.3, 1.9), 1, 1, 1, 0.95, 1.2, 3, 0.15);
        for (let n = this.cnt(5 * k * q); n > 0; n--) this.f(K_SOOT, pos.x + rnd(-0.3, 0.3), pos.y + 0.8, pos.z + rnd(-0.3, 0.3), rnd(-0.5, 0.5), rnd(3, 5), rnd(-0.5, 0.5), rnd(5, 8), 1.2, rnd(5, 8), 0.1, 0.1, 0.1, 0.75, 0.5, 0.4, 0.6);
        for (let n = this.cnt(6 * k * q); n > 0; n--) this.sk(pos.x + rnd(-0.3, 0.3), pos.y + 0.4, pos.z + rnd(-0.3, 0.3), rnd(-1.5, 1.5), rnd(2, 5), rnd(-1.5, 1.5), rnd(0.9, 1.8), 0.05, 0.03, 6, 3, 0.8, 2.5, 0.4, 0.04, 1, 0.4, 3, 0);
        return true;
      }
      case 'waterSplash': {
        const kk = Math.min(3, k);
        for (let i = 0, n = Math.round(24 * kk * q) + 2; i < n; i++) { const a = Math.random() * 6.28, sp = rnd(0.6, 3); this.sk(pos.x, pos.y, pos.z, Math.cos(a) * sp, rnd(5, 11) * Math.min(1.6, kk), Math.sin(a) * sp, rnd(0.7, 1.3), 0.06, 0.05, 1.4, 1.7, 2.0, 0.5, 0.8, 1.2, 0.8, 0.15, 18, 0); }
        for (let i = 0, n = 4 + Math.round(2 * kk); i < n; i++) this.f(K_SMOKE, pos.x + rnd(-0.3, 0.3), pos.y, pos.z + rnd(-0.3, 0.3), rnd(-1.2, 1.2), rnd(2.5, 6) * Math.min(1.4, kk), rnd(-1.2, 1.2), rnd(0.9, 1.6), 0.4, rnd(1.6, 2.8), 0.88, 0.94, 1, 0.34, 1.2, -4, 0.4);
        return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------------ bullet hits
  /** the shooter told us what it struck: no guessing, one effect per round */
  private onKnown(from: THREE.Vector3, to: THREE.Vector3, surf: Surface, n?: { x: number; y: number; z: number }) {
    if (this.camDist2(to.x, to.y, to.z) > 140 * 140) return;
    if (n) _n.set(n.x, n.y, n.z);
    else if (surf === 'water') _n.set(0, 1, 0);
    else { _n.copy(from).sub(to); if (_n.lengthSq() < 1e-6) _n.set(0, 1, 0); _n.normalize(); }
    this.impact(to, _n, surf);
  }
  private onHit(from: THREE.Vector3, to: THREE.Vector3) {
    if (this.camDist2(to.x, to.y, to.z) > 140 * 140) return;
    const g = this.game, city = (g as any).city;
    let surf: Surface = 'flesh', decal = false;
    _n.copy(from).sub(to); if (_n.lengthSq() < 1e-6) _n.set(0, 1, 0); _n.normalize();
    if (city?.isWater?.(to.x, to.z) && to.y < 1.5) { surf = 'water'; _n.set(0, 1, 0); }
    else {
      let veh = false;
      for (const v of g.vehicles) { const dx = to.x - v.position.x, dz = to.z - v.position.z, r = v.spec.hz + 0.8; if (dx * dx + dz * dz < r * r && to.y < v.position.y + v.spec.hy + 1.6) { veh = true; break; } }
      if (veh) surf = 'metal';
      else if (to.y < 0.3) { surf = 'asphalt'; _n.set(0, 1, 0); decal = true; }
      else if (city?.buildings) {
        for (const b of city.buildings as { x: number; z: number; w: number; d: number; h: number }[]) {
          if (Math.abs(to.x - b.x) < b.w / 2 + 0.6 && Math.abs(to.z - b.z) < b.d / 2 + 0.6 && to.y < b.h) { surf = 'concrete'; decal = true; break; }
        }
      }
    }
    this.impact(to, _n, surf);
    if (decal) this.holes.add(to.x, to.y, to.z, _n.x, _n.y, _n.z, rnd(0.09, 0.15), g.time);
  }

  // ------------------------------------------------------------------ per frame
  update(dt: number, fwd: THREE.Vector3) {
    this.dt = dt; this.fwd.copy(fwd);
    const g = this.game, now = g.time, cam = g.gfx.camera.position, q = this.q();
    const w: THREE.Vector3 | undefined = (g as any).weather?.wind;
    this.fire.wx = w ? w.x : 1.2; this.fire.wz = w ? w.z : 0.6;
    // rolling smoke columns
    for (const c of this.cols) if (c.on) this.column(c, dt);
    this.ambient(dt, now, cam, q);
    this.vehicles(dt, cam, q);
    // muzzle light pop
    if (this.lightT < 0.1) { this.lightT += dt; this.light.intensity = this.flash * Math.max(0, 1 - this.lightT / 0.06); } else this.light.intensity = 0;
    this.fire.step(dt, g.gfx.camera, this.fwd); this.streaks.step(dt); this.debris.step(dt, 0); this.holes.update(now, dt);
    this.fire.mesh.visible = this.fire.n > 0; this.streaks.mesh.visible = this.streaks.n > 0; this.debris.mesh.visible = this.debris.n > 0; this.holes.mesh.visible = this.holes.live > 0;
    this.ground.scorch.mesh.visible = now < this.scorchUntil; this.ground.rings.mesh.visible = now < this.ringUntil;
  }

  private column(c: Column, dt: number) {
    c.t += dt;
    if (c.t > c.dur) { c.on = false; return; }
    const f = 1 - c.t / c.dur, s = c.s, k = c.car ? 0.085 : 0.12;
    c.acc += dt * 9 * this.q() * (0.35 + f);
    while (c.acc >= 1) {
      c.acc -= 1;
      this.f(K_SOOT, c.x + rnd(-1.2, 1.2) * s, c.y + rnd(0, 1.5), c.z + rnd(-1.2, 1.2) * s, rnd(-0.6, 0.6), rnd(4, 7), rnd(-0.6, 0.6), rnd(4.5, 7.5), 1.6 * s, rnd(6, 9.5) * s, k, k, k, 0.8, 0.45, 0.5, 0.6);
    }
    if (c.t < 2.2 && this.cnt(14) > 0) this.f(K_FIRE, c.x + rnd(-1.4, 1.4) * s, c.y + rnd(0, 1), c.z + rnd(-1.4, 1.4) * s, rnd(-1, 1), rnd(3, 6), rnd(-1, 1), rnd(0.5, 1), rnd(1.2, 2) * s, 2.4 * s, 1, 0.9, 0.8, 0.9, 1.2, 2, 0.2);
  }

  private ambient(dt: number, now: number, cam: THREE.Vector3, q: number) {
    const g = this.game, w: THREE.Vector3 | undefined = (g as any).weather?.wind, ws = w ? Math.hypot(w.x, w.z) : 1;
    // litter / leaves drifting in gusts near the player (<= ~40 live)
    this.litterAcc += dt * 4.5 * Math.min(1, ws / 1.4) * q;
    while (this.litterAcc >= 1) {
      this.litterAcc -= 1;
      const leaf = Math.random() < 0.6, a = rnd(0, 6.28), r = rnd(4, 26), wx = w?.x ?? 1, wz = w?.z ?? 0.5;
      this.f(K_SMOKE, cam.x + Math.cos(a) * r, rnd(0.15, 1.3), cam.z + Math.sin(a) * r, wx * 1.4 + rnd(-0.5, 0.5), rnd(0, 0.9), wz * 1.4 + rnd(-0.5, 0.5), rnd(5, 8), 0.1, 0.13,
        leaf ? 0.32 : 0.85, leaf ? 0.26 : 0.84, leaf ? 0.1 : 0.78, 0.95, 0.3, 0, 1.6);
    }
    // fireflies in parks at night
    const night = globalUniforms.uNight.value;
    if (night > 0.55) {
      const parks = (g as any).city?.parks as { x: number; z: number; w: number; d: number }[] | undefined;
      if (parks) for (const pk of parks) {
        if (Math.abs(pk.x - cam.x) > pk.w / 2 + 60 || Math.abs(pk.z - cam.z) > pk.d / 2 + 60) continue;
        this.flyAcc += dt * 2.5 * q;
        while (this.flyAcc >= 1) {
          this.flyAcc -= 1;
          const px = Math.min(pk.x + pk.w / 2 - 1, Math.max(pk.x - pk.w / 2 + 1, cam.x + rnd(-35, 35))), pz = Math.min(pk.z + pk.d / 2 - 1, Math.max(pk.z - pk.d / 2 + 1, cam.z + rnd(-35, 35)));
          this.sk(px, rnd(0.6, 2.4), pz, rnd(-0.4, 0.4), rnd(-0.1, 0.3), rnd(-0.4, 0.4), rnd(3, 5.5), 0.07, 0, 1.2, 1.9, 0.35, 0.6, 1.1, 0.2, 0.9, 0.4, 0, 0);
        }
      }
    }
    // industrial chimney smoke (docks district rooftops)
    if (!this.chimneys) {
      const bl = (g as any).city?.buildings as { x: number; z: number; w: number; d: number; h: number; y0?: number }[] | undefined;
      if (bl && bl.length) {
        this.chimneys = [];
        for (const b of bl) { if (this.chimneys.length >= 6) break; if ((g as any).city.districtAt(b.x, b.z).key === 'docks' && b.h >= 10 && b.w > 14 && !b.y0) this.chimneys.push({ x: b.x + b.w * 0.3, y: b.h + 1.5, z: b.z - b.d * 0.3 }); }
      }
    } else if (this.chimneys.length) {
      this.chAcc += dt * 2.2 * q;
      while (this.chAcc >= 1) {
        this.chAcc -= 1;
        for (const c of this.chimneys) {
          if (this.camDist2(c.x, c.y, c.z) > 320 * 320) continue;
          this.f(K_SMOKE, c.x + rnd(-0.3, 0.3), c.y, c.z + rnd(-0.3, 0.3), rnd(-0.2, 0.2), rnd(1.8, 2.8), rnd(-0.2, 0.2), rnd(7, 10), 1.0, rnd(6, 9), 0.42, 0.41, 0.41, 0.55, 0.3, 0.3, 0.9);
        }
      }
    }
  }

  private offRoad(x: number, z: number) {
    const P = 82; const dx = Math.abs(x - Math.round(x / P) * P), dz = Math.abs(z - Math.round(z / P) * P);
    return dx > 9.5 && dz > 9.5;
  }

  private vehicles(dt: number, cam: THREE.Vector3, q: number) {
    const g = this.game, pv = g.player.vehicle, wet = globalUniforms.uWet.value, cr = g.gfx.camera;
    for (const v of g.vehicles) {
      const d2 = v.position.distanceToSquared(cam);
      if (d2 > 110 * 110) continue;
      const sp = v.speed, asp = Math.abs(sp);
      if (v.destroyed) {
        // wreck dragging on the road: shower of sparks
        if (asp > 5 && v.grounded >= 2 && Math.random() < 0.5) { v.forward(_f); this.sparkBurst(v.position.x - _f.x * v.spec.hz * Math.sign(sp || 1), 0.15, v.position.z - _f.z * v.spec.hz * Math.sign(sp || 1), -_f.x * Math.sign(sp || 1), 0.4, -_f.z * Math.sign(sp || 1), 5, 0.7); }
        continue;
      }
      v.forward(_f);
      // tyre kick-up: dust/gravel off-road, mist spray in rain
      if (asp > 9 && v.grounded >= 2) {
        const off = this.offRoad(v.position.x, v.position.z) && Math.abs(v.position.x) < 640;
        const sprayK = !off && wet > 0.4 ? wet : 0;
        if (off || sprayK > 0) {
          _q.copy(v.quaternion);
          const k = Math.min(1, asp / 25) * q;
          for (let i = 0; i < 2; i++) {
            _p.set(i === 0 ? -v.spec.wheelX : v.spec.wheelX, -0.3, -v.spec.wheelZr).applyQuaternion(_q).add(v.position);
            if (off) {
              for (let n = this.cnt(16 * k); n > 0; n--) this.f(K_SMOKE, _p.x, 0.2, _p.z, -_f.x * asp * 0.12 + rnd(-1, 1), rnd(0.6, 2), -_f.z * asp * 0.12 + rnd(-1, 1), rnd(1.3, 2.4), 0.5, rnd(2.4, 3.6), 0.62, 0.53, 0.38, 0.36, 1.4, 0.3, 0.5);
              for (let n = this.cnt(7 * k); n > 0; n--) this.sk(_p.x, 0.2, _p.z, -_f.x * asp * 0.3 + rnd(-2, 2), rnd(2, 5), -_f.z * asp * 0.3 + rnd(-2, 2), rnd(0.4, 0.8), 0.03, 0.02, 1.4, 1.1, 0.7, 0.8, 0.6, 0.4, 0.9, 0.3, 16, 0.3);
            } else for (let n = this.cnt(11 * sprayK * k); n > 0; n--) this.f(K_SMOKE, _p.x, 0.15, _p.z, -_f.x * asp * 0.08 + rnd(-0.8, 0.8), rnd(0.8, 2), -_f.z * asp * 0.08 + rnd(-0.8, 0.8), rnd(0.8, 1.4), 0.4, rnd(1.4, 2.2), 0.86, 0.9, 0.95, 0.18, 1.3, -0.6, 0.4);
          }
        }
      }
      if (v !== pv) continue;
      // nitro flame jets from both exhausts
      if ((g as any).nitroActive) {
        _q.copy(v.quaternion);
        for (let i = 0; i < 2; i++) {
          _p.set(i === 0 ? -0.55 * v.spec.hx : 0.55 * v.spec.hx, -0.15, -v.spec.hz - 0.05).applyQuaternion(_q).add(v.position);
          for (let n = this.cnt(70 * q); n > 0; n--) this.f(K_NITRO, _p.x - _f.x * 0.1, _p.y, _p.z - _f.z * 0.1, _f.x * (sp - rnd(9, 16)) + rnd(-0.5, 0.5), rnd(-0.3, 0.4), _f.z * (sp - rnd(9, 16)) + rnd(-0.5, 0.5), rnd(0.14, 0.26), rnd(0.4, 0.55), rnd(0.9, 1.4), 1, 1, 1, 0.9, 0, 0, 0);
          this.sk(_p.x, _p.y, _p.z, _f.x * sp, 0, _f.z * sp, 0.06, 0.14, 0.05, 3, 6, 14, 0.6, 1.6, 6, 1, 0, 0, 0);
        }
        this.punch = Math.max(this.punch, 4);
      }
      // speed lines streaking past the camera at very high speed
      if (asp > 42) {
        const e = cr.matrixWorld.elements;
        for (let n = this.cnt((asp - 42) * 1.6 * q); n > 0; n--) {
          const a = rnd(0, 6.28), rr = rnd(5, 13), dz = rnd(8, 30);
          const px = cam.x + this.fwd.x * dz + (e[0] * Math.cos(a) + e[4] * Math.sin(a)) * rr, py = cam.y + this.fwd.y * dz + (e[1] * Math.cos(a) + e[5] * Math.sin(a)) * rr, pz = cam.z + this.fwd.z * dz + (e[2] * Math.cos(a) + e[6] * Math.sin(a)) * rr;
          this.sk(px, py, pz, -_f.x * sp * 0.9, 0, -_f.z * sp * 0.9, 0.2, 0.025, 0.05, 0.9, 1.0, 1.25, 0.5, 0.6, 0.8, 0.26, 0, 0, 0);
        }
      }
    }
  }

  stats() {
    const m = [this.fire.mesh, this.streaks.mesh, this.debris.mesh, this.holes.mesh];
    const added = m.filter((x) => x.visible).length;
    const gr = (this.ground as any);
    const legacy = (this.game as any).fx;
    const leg = (legacy?.add?.mesh.visible ? 1 : 0) + (legacy?.alpha?.mesh.visible ? 1 : 0) + (gr.scorch.mesh.visible ? 1 : 0) + (gr.rings.mesh.visible ? 1 : 0) + 1; // + skid ribbon
    return {
      flames: this.fire.n, streaks: this.streaks.n, debris: this.debris.n, holes: this.holes.live, legacyBillboards: legacy?.live ?? 0,
      drawCalls: added + leg, drawCallsAdded: added, drawCallsMax: 4 + 5, quality: this.q(),
    };
  }
}
