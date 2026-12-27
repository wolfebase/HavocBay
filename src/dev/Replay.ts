import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { POSE, type Vehicle } from '../entities/Vehicle';
import { seatPose } from '../entities/VisibleDrivers';
import { smokeLens } from '../fx/Lens';
import type { FxOpts, FxType } from '../fx/Particles';
import type { FilmCam } from './FilmCam';

/**
 * The slow-motion replay of the stream show (off: ?replay=0). While a driving scene runs, the poses of the cars around the hero are kept for the
 * last seconds (typed arrays, nothing allocated per frame). After a big moment play() draws these cars once more where they were, filmed from
 * another side: low at the roadside, or in a slow circle. Physics, AI and the chase go on meanwhile, slowed down, only the picture is from the
 * past: Vehicle.pose answers for the body while POSE.on is set, which is only during step(). Explosions, sparks and glass are fired again.
 */
const SLOTS = 40, FRAMES = 200, W = 7 + 4 * 5, NEAR = 55, GAP = 0.024, SPACING = 180, EVENTS = 40;
const ON = (() => { try { return new URLSearchParams(location.search).get('replay') !== '0'; } catch { return true; } })();
const clamp = THREE.MathUtils.clamp;
const solid = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
interface Ev { t: number; type: FxType; p: THREE.Vector3; dir: THREE.Vector3; hasDir: boolean; vel: THREE.Vector3; hasVel: boolean; intensity: number; radius: number; kind: string; count: number }
type Kind = 'box' | 'crash' | 'jump' | 'flip';
interface Look { color: THREE.Color; roughness: number; clearcoat: number; metalness: number; env: number }
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _e = new THREE.Vector3(), _q2 = new THREE.Quaternion();

export class Replay {
  on = false;
  /** what is waiting to be shown again, and what became of the last ones (runtime log) */
  marked: { kind: Kind; car: Vehicle; t: number } | null = null; runs = 0; last = '';
  private cars: (Vehicle | null)[] = new Array(SLOTS).fill(null); private seenT = new Float64Array(SLOTS);
  private time = new Float64Array(FRAMES); private ok = new Uint8Array(FRAMES * SLOTS); private d = new Float32Array(FRAMES * SLOTS * W);
  private head = 0; private n = 0;
  private ev: Ev[] = []; private evN = 0; private evI = 0;
  private poses = this.cars.map(() => ({ p: new THREE.Vector3(), q: new THREE.Quaternion() }));
  private handled = new WeakSet<Vehicle>(); private lastAt = -1e9; private lastKind: Kind = 'box'; private hooked: any = null; private raw: ((t: FxType, p: THREE.Vector3, o?: FxOpts) => void) | null = null;
  // playing
  private t = 0; private t0 = 0; private t1 = 0; private real = 0; private i = 0; private end: (() => void) | null = null; private blast = Infinity; private slowed = false;
  private look: Look | null = null; private burnt: Look | null = null; private hp = 100; private siren = false;
  private eye = new THREE.Vector3(); private center = new THREE.Vector3(); private circle = 0; private ang = 0; private R = 10; private fov = 40;
  private o = new THREE.Vector3(); private dir = new THREE.Vector3(); private ray = new RAPIER.Ray(this.o, this.dir);

  constructor(private game: Game, private film: FilmCam, private ui: { replay(on: boolean): void }) {
    for (let i = 0; i < EVENTS; i++) this.ev.push({ t: -1, type: 'sparks', p: new THREE.Vector3(), dir: new THREE.Vector3(), hasDir: false, vel: new THREE.Vector3(), hasVel: false, intensity: 1, radius: 9, kind: '', count: 0 });
  }

  /** a new scene: other cars, other place */
  reset() { this.stop(); this.cars.fill(null); this.ok.fill(0); this.head = this.n = this.evN = this.thrown.length = 0; this.marked = null; }

  // ------------------------------------------------------------------ keeping the last seconds
  /** once per picture while a driving scene is filmed */
  record() {
    if (!ON || this.on) return;
    const g = this.game, hero = g.player.vehicle, t = g.time; if (!hero) return;
    this.hook(); this.hookParts();
    const h = this.head, prev = (h + FRAMES - 1) % FRAMES;
    if (this.n && t - this.time[prev] < GAP) return;
    this.time[h] = t; for (let s = 0; s < SLOTS; s++) this.ok[h * SLOTS + s] = 0;
    const hp = hero.mesh.position;
    for (const v of g.vehicles) {
      if (v !== hero && v !== this.marked?.car && v.mesh.position.distanceToSquared(hp) > NEAR * NEAR) continue;
      const s = this.slot(v, t); if (s < 0) continue;
      const m = v.mesh; let k = (h * SLOTS + s) * W; const d = this.d;
      d[k++] = m.position.x; d[k++] = m.position.y; d[k++] = m.position.z; d[k++] = m.quaternion.x; d[k++] = m.quaternion.y; d[k++] = m.quaternion.z; d[k++] = m.quaternion.w;
      for (let i = 0; i < 4; i++) { const w = v.wheels[i], q = w.quaternion; d[k++] = w.position.y; d[k++] = q.x; d[k++] = q.y; d[k++] = q.z; d[k++] = q.w; }
      this.ok[h * SLOTS + s] = 1;
      // a car that rolls over by itself close by
      if (!this.marked && v !== hero && !v.destroyed && 1 - 2 * (m.quaternion.x ** 2 + m.quaternion.z ** 2) < -0.2 && !this.handled.has(v) && m.position.distanceToSquared(hp) < 900) this.mark('flip', v);
    }
    this.head = (h + 1) % FRAMES; this.n = Math.min(FRAMES, this.n + 1);
  }
  private slot(v: Vehicle, t: number): number {
    let free = -1, old = t; // in dense traffic the place of the car that has been away the longest
    for (let s = 0; s < SLOTS; s++) { const c = this.cars[s]; if (c === v) { this.seenT[s] = t; return s; } const at = c ? this.seenT[s] : -1; if (at < old && (!c || c !== this.marked?.car)) { old = at; free = s; } }
    if (free >= 0) { this.cars[free] = v; this.seenT[free] = t; for (let f = 0; f < FRAMES; f++) this.ok[f * SLOTS + free] = 0; }
    return free;
  }

  /** game.fx.emit: remembers bangs; during a replay smoke and fire of a car follow it into the past */
  private hook() {
    const fx = (this.game as any).fx; if (!fx || this.hooked === fx) return;
    this.hooked = fx; const raw = this.raw = fx.emit.bind(fx) as NonNullable<Replay['raw']>;
    fx.emit = (type: FxType, pos: THREE.Vector3, o: FxOpts = {}) => {
      if (!this.on) { if (this.film.on && (type === 'explosion' || type === 'sparks' || type === 'glass' || type === 'debris' || type === 'waterSplash')) this.keep(type, pos, o); raw(type, pos, o); return; }
      for (let s = 0; s < SLOTS; s++) {
        const v = this.cars[s]; if (!v?.pose || !v.body.isValid()) continue;
        const l = v.body.translation(), dx = pos.x - l.x, dy = pos.y - l.y, dz = pos.z - l.z;
        if (dx * dx + dy * dy + dz * dz > 14) continue;
        if (type !== 'fire' && type !== 'engineSmoke' && type !== 'tireSmoke') return; // what happens to it now is not in this picture
        if (v === this.marked?.car && this.t < this.blast && type !== 'tireSmoke') return;
        raw(type, _e.set(v.pose.p.x + dx, v.pose.p.y + dy, v.pose.p.z + dz), o); return;
      }
      raw(type, pos, o);
    };
  }
  private keep(type: FxType, p: THREE.Vector3, o: FxOpts) {
    const e = this.ev[this.evN++ % EVENTS]; e.t = this.game.time; e.type = type; e.p.copy(p); e.hasDir = !!o.dir; if (o.dir) e.dir.copy(o.dir); e.hasVel = !!o.vel; if (o.vel) e.vel.copy(o.vel);
    e.intensity = o.intensity ?? 1; e.radius = o.radius ?? 9; e.kind = o.kind ?? ''; e.count = o.count ?? 0;
  }

  // ------------------------------------------------------------------ the moment
  /** something worth a second look happens right now */
  mark(kind: Kind, car: Vehicle) {
    if (!ON || this.on) return;
    this.handled.add(car); this.marked = { kind, car, t: this.game.time };
    const m = car.bodyMat; this.look = this.read(m); this.hp = car.health; this.siren = car.siren;
  }
  private read(m: THREE.MeshPhysicalMaterial): Look { return { color: m.color.clone(), roughness: m.roughness, clearcoat: m.clearcoat ?? 0, metalness: m.metalness, env: m.envMapIntensity }; }
  private paint(m: THREE.MeshPhysicalMaterial, l: Look) { m.color.copy(l.color); m.roughness = l.roughness; m.clearcoat = l.clearcoat; m.metalness = l.metalness; m.envMapIntensity = l.env; }
  /** a car that rolled over by itself: long enough ago to show all of it */
  get due() { return !this.on && this.marked?.kind === 'flip' && this.game.time - this.marked.t > 0.9; }
  /** seconds until the next replay may run. An everyday crash waits longer, so that it does not use up the turn of a boxing-in or a jump */
  wait(kind: Kind) { return Math.max(0, (kind === 'box' || kind === 'jump' ? (this.lastKind === 'crash' || this.lastKind === 'flip' ? 60 : SPACING) : SPACING + 110) - (performance.now() - this.lastAt) / 1000); }

  /** show the marked moment again; false = nothing to show, too soon after the last one, or no good second camera. `end` runs on its last picture */
  play(end: () => void): boolean {
    const m = this.marked; if (!m || this.on) return false;
    if (!ON || this.wait(m.kind) > 0 || this.n < 40 || this.game.timeScale !== 1) { this.marked = null; return false; }
    const newest = this.time[(this.head + FRAMES - 1) % FRAMES], oldest = this.time[(this.head + FRAMES - this.n) % FRAMES];
    this.t0 = Math.max(oldest, m.t - (m.kind === 'jump' ? 0.25 : m.kind === 'flip' ? 0.9 : 0.55)); this.t1 = Math.min(newest, m.t + (m.kind === 'jump' ? 1.35 : 0.98));
    const s = this.cars.indexOf(m.car);
    if (s < 0 || !m.car.body.isValid() || this.t1 - this.t0 < 0.8 || !this.at(s, m.t, _p, _q)) { this.last = `${m.kind}: not enough kept`; this.marked = null; return false; }
    this.blast = Infinity; for (const e of this.ev) if (e.type === 'explosion' && e.t >= m.t && e.t <= this.t1 && e.p.distanceToSquared(_p) < 400) this.blast = Math.min(this.blast, e.t);
    let why = ''; try { why = this.camera(s, m); } catch (e) { why = String(e); }
    if (why) { this.last = `${m.kind}: ${why}`; this.marked = null; return false; }
    this.t = this.t0; this.real = 0; this.i = 0; this.evI = 0; this.end = end; this.on = true; this.runs++; this.lastAt = performance.now(); this.lastKind = m.kind;
    this.burnt = this.read(m.car.bodyMat);
    this.game.timeScale = 0.5; this.slowed = true; smokeLens.value = 5; this.wipeSmoke(); this.partsBack(); this.ui.replay(true);
    this.last = `${m.kind} from ${this.circle ? 'a circle' : 'the roadside'}`;
    return true;
  }
  stop() {
    if (!this.on) return;
    this.on = false; this.end = null; POSE.on = false;
    for (const c of this.cars) if (c) c.pose = null;
    const m = this.marked; if (m && this.burnt && m.car.destroyed) this.paint(m.car.bodyMat, this.burnt);
    this.marked = null; this.look = this.burnt = null;
    if (this.slowed && this.game.timeScale < 1) this.game.timeScale = 1; this.slowed = false;
    if (this.film.on) smokeLens.value = 9; this.wipeSmoke(); this.partsNow(); this.ui.replay(false);
  }
  /** a hard cut in time: the smoke of the other time does not belong in the picture */
  private wipeSmoke() { const f = (this.game as any).fx; if (!f) return; try { f.alpha.n = f.add.n = f.dir.fire.n = f.dir.streaks.n = f.dir.debris.n = 0; for (const c of f.cols) c.on = false; for (const c of f.dir.cols) c.on = false; } catch (e) { console.warn('[replay] smoke', e); } }

  // ------------------------------------------------------------------ the pictures
  private frame(k: number) { return (this.head + FRAMES - this.n + k) % FRAMES; }
  /** pose of a slot at a time (search from the start: only for planning) */
  private at(s: number, t: number, p: THREE.Vector3, q: THREE.Quaternion): boolean {
    let k = 0; while (k < this.n - 2 && this.time[this.frame(k + 1)] < t) k++;
    return this.blend(s, k, t, p, q) >= 0;
  }
  private blend(s: number, k: number, t: number, p: THREE.Vector3, q: THREE.Quaternion): number {
    const a = this.frame(k), b = this.frame(Math.min(k + 1, this.n - 1)); if (!this.ok[a * SLOTS + s]) return -1;
    const d = this.d, i = (a * SLOTS + s) * W; p.fromArray(d, i); q.fromArray(d, i + 3);
    if (!this.ok[b * SLOTS + s]) return 0;
    const j = (b * SLOTS + s) * W; let f = clamp((t - this.time[a]) / Math.max(1e-4, this.time[b] - this.time[a]), 0, 1);
    _a.fromArray(d, j); if (_a.distanceToSquared(p) > 16) f = f < 0.5 ? 0 : 1; // it was put somewhere else in between
    p.lerp(_a, f); q.slerp(_q2.fromArray(d, j + 3), f); return f;
  }

  /** instead of FilmCam.step, right before the picture is drawn. `dt` = real seconds */
  step(dt: number) {
    const m = this.marked; if (!m) { this.stop(); return; }
    const g = this.game, near = this.t > m.t - 0.12; this.real += dt;
    if (this.slowed) g.timeScale = near ? 0.27 : 0.5;
    this.t += Math.min(dt, 0.1) * (near ? 0.27 : 0.5);
    if (m.kind === 'jump' && this.t >= this.t1 && this.real < 7) { this.t = this.t1; const f = this.end; this.end = null; f?.(); } // the cut that follows takes its still from this picture
    else if (this.t >= this.t1 || this.real > 6 || !m.car.body.isValid()) { const f = this.end; this.stop(); f?.(); if (this.film.on) this.film.step(0); return; }
    while (this.i < this.n - 2 && this.time[this.frame(this.i + 1)] < this.t) this.i++;
    const before = this.t < this.blast, v = m.car, dead = v.destroyed, hp = v.health, siren = v.siren;
    // 1. everybody where they were; who was not there then is out of the picture until the next sync
    for (let s = 0; s < SLOTS; s++) {
      const c = this.cars[s]; if (!c || !c.body.isValid()) continue;
      const P = this.poses[s], f = this.blend(s, this.i, this.t, P.p, P.q); c.pose = f < 0 ? null : P;
    }
    POSE.on = true;
    try {
      if (this.look && this.burnt && dead) { this.paint(v.bodyMat, before ? this.look : this.burnt); if (before) { v.destroyed = false; v.health = this.hp; v.siren = this.siren; } v.syncMesh(); }
      for (const c of g.vehicles) {
        if (!c.pose) { if (Math.abs(c.speed) > 2 && m.car.pose && c.mesh.position.distanceToSquared(m.car.pose.p) < 4900) c.mesh.position.y -= 60; continue; }
        c.mesh.position.copy(c.pose.p); c.mesh.quaternion.copy(c.pose.q); this.wheels(c);
      }
      this.people(); (g as any).chaseLights?.update?.();
    } finally { POSE.on = false; v.destroyed = dead; v.health = hp; v.siren = siren; }
    // 2. the bangs
    for (const e of this.ev) if (e.t > this.t0 && e.t <= this.t && e.t > this.evT) this.raw?.(e.type, e.p, { dir: e.hasDir ? e.dir : undefined, vel: e.hasVel ? e.vel : undefined, intensity: e.type === 'explosion' ? e.intensity * 0.55 : e.intensity, radius: e.type === 'explosion' ? e.radius * 0.8 : e.radius, kind: e.kind || undefined, count: e.count || undefined });
    this.again = true; for (const q of this.thrown) if (q.t > this.t0 && q.t <= this.t && q.t > this.evT) this.parts?.add(...q.a); this.again = false;
    this.evT = this.t;
    // 3. the camera
    const s = this.cars.indexOf(m.car); if (s >= 0) this.shoot(this.poses[s].p, dt);
  }
  private evT = 0;
  private wheels(c: Vehicle) {
    const s = this.cars.indexOf(c), a = this.frame(this.i), b = this.frame(Math.min(this.i + 1, this.n - 1)), d = this.d, k = (a * SLOTS + s) * W + 7, both = this.ok[b * SLOTS + s] === 1, l = (b * SLOTS + s) * W + 7;
    const f = both ? clamp((this.t - this.time[a]) / Math.max(1e-4, this.time[b] - this.time[a]), 0, 1) : 0;
    for (let i = 0; i < 4; i++) {
      const w = c.wheels[i], j = k + i * 5, q = l + i * 5; w.position.y = d[j] + (both ? (d[q] - d[j]) * f : 0); w.quaternion.set(d[j + 1], d[j + 2], d[j + 3], d[j + 4]);
      if (both) w.quaternion.slerp(_q2.set(d[q + 1], d[q + 2], d[q + 3], d[q + 4]), f);
    }
  }
  /** drivers sit where their cars are drawn */
  private people() {
    const g = this.game as any, pv = g.player.vehicle as Vehicle | null;
    if (pv?.pose && seatPose(pv, _p, _q)) { g.player.mesh.position.copy(_p); g.player.mesh.quaternion.copy(_q); }
    for (const s of g.visibleDrivers?.slots ?? []) { if (!s.veh || !s.model.object.visible) continue; if (s.veh.pose && seatPose(s.veh, _p, _q)) { s.model.object.position.copy(_p); s.model.object.quaternion.copy(_q); } else s.model.object.visible = false; }
  }

  // ------------------------------------------------------------------ the second camera
  private ground(x: number, z: number) { return this.game.city.heightAt(x, z); }
  /** where the camera of candidate `c` stands when the car is at `p`, `u` = 0..1 through the replay */
  private stand(p: THREE.Vector3, u: number, out: THREE.Vector3) {
    if (!this.circle) return out.copy(this.eye);
    const a = this.ang + this.circle * u * 0.85; out.set(p.x + Math.sin(a) * this.R, 0, p.z + Math.cos(a) * this.R);
    const g = this.ground(out.x, out.z); out.y = Math.max(g < -0.5 ? 1.3 : g + 0.9, this.marked?.kind === 'jump' ? 0 : p.y + 0.5); return out;
  }
  /** the whole width of the car is in sight, not only its middle: a trunk close to the lens hides all of it */
  private free(p: THREE.Vector3, e: THREE.Vector3): boolean {
    const dx = p.x - e.x, dz = p.z - e.z, l = Math.hypot(dx, dz) || 1;
    for (const k of [0, -1.5, 1.5]) if (!this.line(p.x - dz / l * k, p.y + 0.7, p.z + dx / l * k, e)) return false;
    return true;
  }
  private parts: any = null; private thrown: { t: number; a: any[] }[] = []; private kept: any[] = [];
  /** parts torn off a car (fx/CrashParts.ts): the replay shows only what lay there then, and throws the others again */
  private hookParts() {
    const P = (this.game as any).vehicleFx?.parts; if (!P?.add || this.parts === P) return; this.parts = P; const raw = P.add.bind(P);
    P.add = (...a: any[]) => { if (this.on && !this.again) return; if (!this.on && this.film.on) { const c = [...a]; c[10] = c[10]?.clone?.() ?? c[10]; this.thrown.push({ t: this.game.time, a: c }); if (this.thrown.length > 24) this.thrown.shift(); } raw(...a); };
  }
  private again = false;
  private partsBack() {
    const P = this.parts; this.kept.length = 0; if (!P?.b) return; const past = this.game.time - this.t0;
    for (const L of P.b) for (const o of L) if (o.on) { this.kept.push({ o, age: o.age, rest: o.rest, s: o.s, road: o.road, p: o.p.clone(), v: o.v.clone(), q: o.q.clone(), w: o.w.clone(), at: this.game.time }); if (o.age < past) o.on = false; }
  }
  private partsNow() {
    const P = this.parts; if (!P?.b) return; for (const L of P.b) for (const o of L) o.on = false;
    for (const k of this.kept) { const o = k.o; o.on = true; o.age = k.age + this.game.time - k.at; o.rest = k.rest; o.s = k.s; o.road = k.road; o.p.copy(k.p); o.v.copy(k.v); o.q.copy(k.q); o.w.copy(k.w); }
    if (this.kept.length) P.made = Math.max(1, P.made); this.kept.length = 0;
  }
  private line(x: number, y: number, z: number, e: THREE.Vector3): boolean {
    this.o.set(x, y, z); this.dir.copy(e).sub(this.o); const l = this.dir.length(); this.dir.divideScalar(l || 1);
    return !this.game.world.castRay(this.ray, l + 0.5, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, solid);
  }
  private lens(d: number) { return clamp(2 * Math.atan(3.5 / Math.max(5, d)) * 57.3, 20, 56); }
  /** picks a place that sees the car all the way through and shows it from another side than the live picture did; '' = found */
  private camera(s: number, m: { t: number; kind: Kind; car: Vehicle }): string {
    const cam = this.game.gfx.camera, path: THREE.Vector3[] = [], N = 9;
    for (let i = 0; i < N; i++) { const p = new THREE.Vector3(); if (!this.at(s, this.t0 + (this.t1 - this.t0) * i / (N - 1), p, _q)) return 'the car was not kept all the way'; path.push(p); }
    const E = new THREE.Vector3(); this.at(s, m.t, E, _q);
    const rest: THREE.Vector3[][] = path.map((_, i) => { const o: THREE.Vector3[] = []; for (let k = 0; k < SLOTS; k++) if (k !== s && this.cars[k] && this.at(k, this.t0 + (this.t1 - this.t0) * i / (N - 1), _p, _q)) o.push(_p.clone()); return o; });
    const fx0 = path[N - 1].x - path[0].x, fz0 = path[N - 1].z - path[0].z, l = Math.hypot(fx0, fz0), y = m.car.yaw, fx = l > 2 ? fx0 / l : Math.sin(y), fz = l > 2 ? fz0 / l : Math.cos(y);
    this.film.clutter.gather(E, 45, m.car.spec.hz + 1.5);
    const seen = Math.atan2(cam.position.x - E.x, cam.position.z - E.z), tries: { eye?: THREE.Vector3; c: number; a: number; q: number }[] = [];
    const other = (a: number) => Math.min(1.6, Math.abs(Math.atan2(Math.sin(a - seen), Math.cos(a - seen))));
    for (const al of [15, 21, 10]) for (const side of [-1, 1]) for (const la of [7, 5]) {
      const x = E.x + fx * al - fz * side * la, z = E.z + fz * al + fx * side * la, g = this.ground(x, z);
      tries.push({ eye: new THREE.Vector3(x, g < -0.5 ? 1.3 : g + 0.6, z), c: 0, a: 0, q: other(Math.atan2(x - E.x, z - E.z)) + 0.7 - (al > 20 ? 0.2 : 0) });
    }
    this.R = m.kind === 'jump' ? 9 : 11.5;
    for (let i = 0; i < 10; i++) for (const c of [-1, 1]) tries.push({ c, a: i * 0.628, q: other(i * 0.628) });
    tries.sort((a, b) => b.q - a.q);
    const min = this.blast < Infinity ? 9.5 : 5; // a fireball close to the lens burns out to white
    for (const slack of [0, 1]) for (const c of tries) { // second round: a pole may pass in front once, not at the moment itself
      this.circle = c.c; this.ang = c.a; if (c.eye) this.eye.copy(c.eye);
      let good = true, miss = 0;
      for (let i = 0; i < N && good; i++) {
        const e = this.stand(path[i], i / (N - 1), _b), d = e.distanceTo(path[i]);
        const tm = this.t0 + (this.t1 - this.t0) * i / (N - 1), see = (this.free(path[i], e) && !this.film.clutter.post(e, path[i])) || (Math.abs(tm - m.t) > 0.25 && ++miss <= slack);
        good = see && d > min && d < 42 && e.y > this.ground(e.x, e.z) + 0.3 && !this.film.clutter.fills(e, path[i], this.lens(d), cam.aspect);
        if (good) for (const c2 of rest[i]) { // another car in front of the lens
          const dx = path[i].x - e.x, dz = path[i].z - e.z, q = Math.hypot(dx, dz), al = ((c2.x - e.x) * dx + (c2.z - e.z) * dz) / q, off = Math.abs((c2.x - e.x) * dz - (c2.z - e.z) * dx) / q;
          if (al > -3 && al < q * 0.7 && off < 2.6 && c2.y + 1 > e.y - 0.5) { good = false; break; }
        }
      }
      if (good) { this.center.copy(path[0]); this.fov = this.lens(this.stand(path[0], 0, _b).distanceTo(path[0])); this.evT = this.t0; return ''; }
    }
    return 'no second camera sees it';
  }
  private shoot(p: THREE.Vector3, dt: number) {
    const cam = this.game.gfx.camera, u = clamp((this.t - this.t0) / (this.t1 - this.t0), 0, 1), e = this.stand(p, u, _b);
    this.center.lerp(p, Math.min(1, 14 * dt)); const f = this.lens(e.distanceTo(p)); this.fov += (f - this.fov) * Math.min(1, 6 * dt);
    if (Math.abs(cam.fov - this.fov) > 0.02) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
    const L = (this.film as any).lamp as THREE.SpotLight | null; if (L && L.intensity > 0) L.intensity *= 0.2; // mirrored in a wet road it burns out to white
    const c = this.center, yaw = Math.atan2(c.x - e.x, c.z - e.z) + Math.atan(0.12 * Math.tan(this.fov * Math.PI / 360) * cam.aspect), h = Math.hypot(c.x - e.x, c.z - e.z);
    cam.position.copy(e); cam.lookAt(e.x + Math.sin(yaw) * h, c.y + 0.4, e.z + Math.cos(yaw) * h);
  }

  debug() { return { on: this.on, t: +(this.t - this.t0).toFixed(2), marked: this.marked?.kind ?? null, since: this.marked ? +(this.game.time - this.marked.t).toFixed(1) : null, wait: Math.round(this.wait('box')), runs: this.runs, last: this.last }; }
}
