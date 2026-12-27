import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { signalAt } from '../world/Props';
import { globalUniforms } from '../render/Gfx';
import { HARBOUR } from '../world/IslandLayout';
import { City } from '../world/City';
import type { Clutter } from './Clutter';
import { bigSheets, whatIsSeen } from './Seen';
import type { Scene, V3 } from './Rundown';
import type { ShowPeople } from './ShowPeople';

const fixed = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
/** centre of the court of BasketballCourts.ts */
const SEA_COURT = { x: 382, z: 532 };
/** where the hidden player waits, and the first picture */
export interface LiveView { eye: V3; look: V3; stand: { x: number; y: number; z: number } }
/** the kerb: people cross the road that runs along `axis`, `s` = side of the junction, `co` = the kerb where traffic drives away from it */
interface Kerb { axis: 'x' | 'z'; x: number; z: number; s: number; co: number }

/**
 * Camera flights whose subject moves: the football match, people on a zebra crossing, the liner and the ferry. `begin` picks the place
 * (null = not there today, the running order goes on), `stage` brings the subject there behind the still, `step` writes the camera.
 */
export class ShowLive {
  static readonly ON = !/[?&]live=0/.test(location.search);
  on: Scene['live'] | null = null;
  private pitch = { x: 0, y: 0, z: 0 }; /** which camera of the match is on */ part = ''; private partT = 0; private goals = 0; private end = 1; private left = 0;
  private aim = new THREE.Vector3(); private o = new THREE.Vector3(); private d = new THREE.Vector3(); private ray = new RAPIER.Ray(this.o, this.d);
  private kerb: Kerb | null = null; private eye: V3 = [0, 0, 0]; private look: V3 = [0, 0, 0]; private staged = false; fov = 50;
  constructor(private game: Game, private clutter: Clutter, private people: ShowPeople) {}
  private get g(): any { return this.game as any; }
  private free(a: V3, b: V3, max = Infinity): boolean {
    this.o.set(...a); this.d.set(...b).sub(this.o); const l = this.d.length(); this.d.divideScalar(l || 1);
    return !this.game.world.castRay(this.ray, Math.min(l, max), true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, fixed);
  }

  begin(sc: Scene, pitch: { x: number; y: number; z: number } | null): LiveView | null {
    this.clear(); this.staged = false; if (!ShowLive.ON || !sc.live) return null;
    const v = sc.live === 'match' ? pitch && this.match(pitch) : sc.live === 'crossing' ? this.crossing() : sc.live === 'liner' ? this.shore() : sc.live === 'linerDeck' ? this.deck() : sc.live === 'lane' ? this.lane(sc) : sc.live === 'court' ? this.court() : this.harbour();
    if (!v) return null;
    this.eye = v.eye; this.look = v.look; this.on = sc.live; this.aim.set(...v.look); this.part = ''; return v;
  }
  clear() { this.on = null; if (this.opened) { delete this.g.pedestrians.confine; this.opened = false; } for (const s of this.held.splice(0)) delete s.busy; }
  /** the features of this scene stay built while it is on (StreamShowreelPolicy goes by places from an old census: the liner's is downtown) */
  private held: any[] = [];
  hold(names?: string[]) { for (const n of names ?? []) { const s = this.g.named?.get?.(n); if (s && !Object.prototype.hasOwnProperty.call(s, 'busy')) { s.busy = () => true; this.held.push(s); } } }
  /** behind the still, once */
  stage() {
    if (this.staged || !this.on) return; this.staged = true; const g = this.g;
    if (this.on.startsWith('liner') && !g.oceanLiner?.nav) return;
    if (this.on === 'match') this.kickOff();
    else if (this.on === 'crossing') this.walkers();
    else if (this.on === 'lane') this.strollers();
    else if (this.on === 'court') this.tipOff();
    else if (this.on === 'ferry') {
      const [f, o] = g.ferries.ferries; f.x = HARBOUR.x - 4; f.z = HARBOUR.z - 59; f.yaw = 0; f.seg = 5; f.dir = 1; f.state = 'sail'; f.astern = false;
      if (o && Math.hypot(o.x - f.x, o.z - f.z) < 200) { o.x = 223; o.z = 642; o.yaw = 0; o.seg = 0; o.dir = 1; o.state = 'dwell'; o.dwellT = 20; o.astern = false; }
    } else { const L = g.oceanLiner; L.nav.x = this.on === 'liner' ? this.eye[0] + 45 : 335; L.nav.z = 919; L.nav.yaw = -Math.PI / 2; L.nav.v = 8; L.dwell = 0; L.docked = false; L.target = this.on === 'liner' ? 3 : 2; }
  }
  /** scenes with things of unknown owners in the picture: who has put them there? Behind the still with the camera in place, once, for the runtime log */ seen: Record<string, string[]> = {};
  census(sc: Scene | null) {
    const a = sc?.area ?? ''; if (!['liner', 'deck', 'beach', 'pier', 'morning'].includes(a)) return;
    const cam = this.game.gfx.camera, eye = cam.getWorldPosition(new THREE.Vector3()), look = cam.getWorldDirection(new THREE.Vector3()).multiplyScalar(30).add(eye), who = (o: THREE.Object3D) => this.clutter.owner(o), n = (v: THREE.Vector3) => v.toArray().map((x) => x.toFixed(1)).join(',');
    try { this.seen[a] = [`camera ${n(eye)} towards ${n(look)} fov ${cam.fov.toFixed(0)} hour ${(this.g.gfx.timeOfDay as number).toFixed(1)}`, ...whatIsSeen(this.game, who, { eye, look, fov: cam.fov + 6, near: 4, far: a === 'morning' ? 45 : 420 }, a === 'morning' ? { x: 175, z: -164, r: 12 } : undefined)]; } catch (e) { console.warn('[show] seen', e); }
  }
  /** the same for large bright or see-through sheets around the start of a driving scene */
  sheets(at: THREE.Vector3) {
    try { const l = this.seen.sheets ??= []; for (const s of bigSheets(this.game, (o) => this.clutter.owner(o), at, 170)) if (!l.includes(s)) l.unshift(s); if (l.length > 70) l.length = 70; } catch (e) { console.warn('[show] sheets', e); }
  }
  /** `t` s on air; false = the camera is not mine */
  step(eye: THREE.Vector3, look: THREE.Vector3, t: number, dt: number): boolean {
    if (!this.on) return false; const g = this.g;
    if (this.on === 'match' ? !g.stadium?.match : this.on === 'ferry' ? !g.ferries?.ferries?.[0] : this.on === 'court' ? !g.basketball?.match?.ball : this.on !== 'crossing' && this.on !== 'lane' && !g.oceanLiner?.group) return false; // its subject is gone
    if (this.on === 'match') this.matchStep(eye, look, t, dt);
    else if (this.on === 'court') this.courtStep(eye, look, t, dt);
    else if (this.on === 'crossing') { eye.set(...this.eye); look.set(...this.look); const k = this.kerb!, m = -0.8 + 0.16 * t; if (k.axis === 'z') look.x += m; else look.z += m; this.fov = 21; this.calm(); }
    else if (this.on === 'lane') { const w = this.way!, k = Math.min(1, t / (w.dur ?? 10)); eye.set(...w.eye!).lerp(this.o.set(...w.to!), k * (1.5 - 0.5 * k * k)); look.set(...w.look!); this.fov = w.fov ?? 50; }
    else if (this.on === 'ferry') { const f = g.ferries.ferries[0]; eye.set(...this.eye); eye.y -= 0.1 * t; look.set(f.x, 2.4, f.z); this.fov = 42; }
    else {
      const L = g.oceanLiner, p = L.group.position, h = L.heading as number, c = Math.cos(h), s = Math.sin(h);
      if (this.on === 'liner') { eye.set(...this.eye); look.set(p.x, 25, p.z); this.fov = 23 - 0.2 * t; }
      else { // just ahead of the foremast (LinerModel.ts), over the foredeck and the bow to the piers and the skyline
        const at = (o: THREE.Vector3, x: number, y: number, z: number) => o.set(p.x + x * c + z * s, p.y + y, p.z - x * s + z * c);
        at(eye, 1.5, 17, 31.5); at(look, -26 - 0.6 * t, 8, 96); this.fov = 56;
      }
    }
    return true;
  }

  // ------------------------------------------------------------------ football
  private match(p: { x: number; y: number; z: number }): LiveView | null {
    const s = this.g.stadium; if (typeof s?.match?.ballX !== 'number') return null;
    this.pitch = p; return { eye: [p.x, p.y + 9.5, p.z - 27], look: [p.x, p.y + 1, p.z + 2], stand: { x: p.x - 18, y: p.y + 0.3, z: p.z + 28 } };
  }
  private attack(m: any): number { const o = m.owner as number; if (o < 0 || o === 0 || o === 11 || o > 21) return 99; return Math.hypot((o < 11 ? 30 : -30) - m.x[o], m.z[o]); }
  /** play is on already, in front of one of the goals */
  private kickOff() {
    const s = this.g.stadium, m = s.match; for (let i = 0; i < 400 && (i < 8 || m.pause > 0 || this.attack(m) > 34); i++) m.step(0.1, false);
    this.goals = s.home + s.away; this.home = s.home; this.side = s.home >= s.away ? -1 : 1; this.aim.set(this.pitch.x + m.ballX, this.pitch.y + 1, this.pitch.z + m.ballZ); this.part = 'wide'; this.partT = 0; this.fans = this.close = false;
  }
  private fans = false; private close = false; private home = 0; /** whose fans: -1 = home, in the west half */ private side = -1;
  private cut(part: string) { this.part = part; this.partT = 0; if (part === 'crowd') this.fans = true; }
  /** order: the whole ground, the TV camera, the man on the ball from the touchline, the goal line (and the crowd after a goal), the crowd */
  private matchStep(eye: THREE.Vector3, look: THREE.Vector3, t: number, dt: number) {
    const s = this.g.stadium, m = s.match, p = this.pitch, a = this.aim, n = s.home + s.away; this.partT += dt; if (t < 17) this.fans = false; // the scene ends with the crowd, whatever happened early
    if (n !== this.goals) { this.side = s.home > this.home ? -1 : 1; this.goals = n; this.home = s.home; this.left = 0.8; } // let the ball be seen in the net first
    if (this.left > 0 && (this.left -= dt) <= 0) this.cut('crowd');
    else if (this.part === 'wide' && this.partT > 3.2) this.cut('tv');
    else if (this.part === 'tv' && this.left <= 0 && t > 7.5 && t < 12 && !this.close && m.pause <= 0) { this.close = true; this.cut('near'); a.set(p.x + m.ballX, p.y + 1, p.z + m.ballZ); }
    else if (this.part === 'near' && this.left <= 0 && this.partT > 4.5) { this.cut('tv'); a.set(p.x + m.ballX, p.y + 1, p.z + m.ballZ); }
    else if (t > 21.5 && !this.fans && this.left <= 0) this.cut('crowd');
    else if (this.part === 'crowd' && this.partT > 4 && t < 21.5) { this.cut('tv'); a.set(p.x + m.ballX, p.y + 1, p.z + m.ballZ); }
    else if (this.part === 'tv' && this.left <= 0 && t > 12.4 && t < 17 && this.attack(m) < 26) { this.end = m.owner < 11 ? 1 : -1; this.cut('goal'); a.set(p.x + m.ballX, p.y + 0.9, p.z + m.ballZ); }
    else if (this.part === 'goal' && this.left <= 0) {
      if (this.partT > 2.2 && this.attack(m) < 22 && (m.owner < 11 ? 1 : -1) === this.end && m.pause <= 0) m.kick(this.end * 30.3, (m.z[m.owner] > 0 ? -1 : 1) * 3.6, 19, -1, 0.5, 'goal'); // for the film this one goes in
      else if (this.partT > 7 && !m.fly?.shot) { this.cut('tv'); a.set(p.x + m.ballX, p.y + 1, p.z + m.ballZ); }
    }
    if (this.part === 'crowd') { const x = p.x + this.side * 5.4 + 0.5 * this.partT; eye.set(x - 0.8, p.y + 3.4, p.z - 3); look.set(x, p.y + 5.5, p.z + 27.5); this.fov = 11.5; return; }
    if (this.part === 'wide') { const x = p.x - 2 + 0.6 * this.partT; eye.set(x, p.y + 17 - 0.4 * this.partT, p.z - 40); look.set(x + 6.5, p.y + 4.4, p.z + 6); this.fov = 48; /* the whole south stand with its word, right of the panel, up to the flags */ return; }
    if (this.left <= 0) { const k = 1 - Math.exp(-dt * (this.part === 'tv' ? 3 : 6)); a.x += (p.x + m.ballX - a.x) * k; a.z += (p.z + m.ballZ - a.z) * k; } // after a goal the ball goes back to the centre spot: the camera stays
    if (this.part === 'goal') { eye.set(p.x + this.end * 31.6, p.y + 1.5, p.z - 8.6); look.copy(a); this.fov = THREE.MathUtils.clamp((Math.atan(5.2 / Math.max(6, eye.distanceTo(a))) * 114.6), 20, 46); return; }
    if (this.part === 'near') { eye.set(a.x - 3, p.y + 1.2, p.z - 21.4); look.copy(a); this.fov = THREE.MathUtils.clamp(Math.atan(1.9 / Math.max(5, eye.distanceTo(a))) * 114.6, 7, 34); return; }
    eye.set(p.x + (a.x - p.x) * 0.3, p.y + 9.5, p.z - 27); look.copy(a); this.fov = THREE.MathUtils.clamp(Math.atan(7 / eye.distanceTo(a)) * 114.6, 20, 34);
  }

  // ------------------------------------------------------------------ basketball at night (CourtMatch: x along the court, baskets at +-13, z across)
  private floor = 0; private man = 0; private rim = 1; private seenShots = 0;
  private court(): LiveView | null {
    const b = this.g.basketball, o = SEA_COURT; if (typeof b?.match?.ball?.x !== 'number' || typeof b.base !== 'number' || b.playing) return null;
    this.floor = b.base + 0.1; return { eye: [o.x + 21.4, this.floor + 7.4, o.z - 2.4], look: [o.x - 1, this.floor + 0.5, o.z + 2.4], stand: { x: 406, y: this.game.city.heightAt(406, 512) + 0.3, z: 512 } };
  }
  /** play is on, one team has just got the ball */
  private tipOff() {
    const m = this.g.basketball.match; for (let i = 0; i < 700 && (i < 20 || m.owner < 0 || m.clock > 1.5); i++) m.step(0.05);
    this.part = 'wide'; this.partT = 0; this.seenShots = 0; this.close = false; this.man = Math.max(0, m.owner); this.aim.set(m.ball.x, 1.2, m.ball.z); this.left = m.ball.x * 0.6;
  }
  /** order: the whole court over the east basket with the carnival and the bridge behind, the side line with the ball, one player close up; a shot is seen from beside its basket */
  private courtStep(eye: THREE.Vector3, look: THREE.Vector3, t: number, dt: number) {
    const m = this.g.basketball.match, b = m.ball, a = this.aim, X = SEA_COURT.x, Z = SEA_COURT.z, F = this.floor; this.partT += dt; if (m.owner >= 0) this.man = m.owner;
    const side = () => { this.cut('side'); a.set(b.x, 1.2, b.z); this.left = THREE.MathUtils.clamp(b.x * 0.6, -8, 8); };
    if (this.part === 'wide') { if (this.partT > 4.2) side(); }
    else if (this.part !== 'hoop' && m.mode === 'shot' && b.y > 2.5 && this.partT > 1.6 && this.seenShots < 2) { this.seenShots++; this.rim = m.team === 0 ? 1 : -1; this.cut('hoop'); a.set(this.rim * (this.rim > 0 ? 12.2 : 11), 2.1, 0); }
    else if (this.part === 'hoop' && this.partT > 2.6) side();
    else if (this.part === 'side' && this.partT > 4 && !this.close && m.owner >= 0) { this.close = true; this.cut('near'); a.set(m.x[this.man], 1.05, m.z[this.man]); }
    else if (this.part === 'near' && this.partT > 4.5) side();
    if (this.part === 'wide') { eye.set(X + 21.4 - 0.25 * this.partT, F + 7.4 - 0.2 * this.partT, Z - 2.4); look.set(X - 1, F + 1.5, Z + 2.4); this.fov = 50; return; }
    if (this.part === 'hoop') { const y = THREE.MathUtils.clamp(b.y, 1.5, 2.6), k = 1 - Math.exp(-dt * 4); a.y += (y - a.y) * k; eye.set(X + this.rim * 13.9, F + 1.25, Z - 5.2); look.set(X + a.x, F + a.y, Z + a.z); this.fov = 54; return; }
    const near = this.part === 'near', gx = near ? m.x[this.man] : b.x, gz = near ? m.z[this.man] : b.z, k = 1 - Math.exp(-dt * (near ? 5 : 2.6)); a.x += (gx - a.x) * k; a.z += (gz - a.z) * k;
    this.left += (THREE.MathUtils.clamp(a.x * 0.6, -8, 8) - this.left) * (1 - Math.exp(-dt * 1.2)); // the camera walks along the line more slowly than the play
    eye.set(X + this.left, F + (near ? 1.35 : 1.5), Z - 8.5); look.set(X + a.x, F + (near ? 1.05 : 1.3), Z + a.z);
    this.fov = near ? THREE.MathUtils.clamp(Math.atan(1.35 / Math.max(2, eye.distanceTo(look))) * 114.6, 12, 48) : 42;
  }

  // ------------------------------------------------------------------ rush hour
  private crossing(): LiveView | null {
    const P = City.PITCH, city = this.game.city, now = globalUniforms.uTime.value, all: { k: Kerb; q: number }[] = [], peds: any[] = this.g.pedestrians?.peds ?? [];
    if (!this.g.pedestrians?.spawnAt) return null;
    for (let i = -3; i <= 2; i++) for (let k = -2; k <= 3; k++) for (const axis of ['x', 'z'] as const) for (const s of [-1, 1]) {
      if (k === 0) continue; const x = i * P, z = k * P; // not under the monorail (z 0, z -246, x 246, x -328)
      if (!['downtown', 'midtown'].includes(city.districtAt(x + (axis === 'x' ? s * 11 : 0), z + (axis === 'z' ? s * 11 : 0)).key)) continue;
      if ([3, 8, 12].some((d) => signalAt(axis, i, k, now + d) !== 'red')) continue; // the cars stand until the scene is over
      let q = Math.random() * 3; for (const v of this.game.vehicles) if (Math.hypot(v.position.x - x, v.position.z - z) < 45) q++; for (const p of peds) if (Math.hypot(p.position.x - x, p.position.z - z) < 40) q += 0.5;
      all.push({ k: { axis, x, z, s, co: axis === 'z' ? -s : s }, q });
    }
    all.sort((a, b) => b.q - a.q); let looked = 0;
    for (const { k } of all) {
      const at = (c: number, a: number, y: number): V3 => { const x = k.x + (k.axis === 'z' ? c : a), z = k.z + (k.axis === 'z' ? a : c); return [x, city.heightAt(x, z) + y, z]; };
      const eye = at(k.co * 8.4, k.s * 24.5, 1.05), look = at(-k.co * 0.8, k.s * 10.9, 1.7);
      if (![-6, -2.5, 1, 4.5].every((c) => this.free(eye, at(c, k.s * 10.9, 1.1)))) continue;
      if (++looked > 9) break; const E = new THREE.Vector3(...eye); this.clutter.gather(E, 40);
      if (this.clutter.fills(E, new THREE.Vector3(...look), 22, this.game.gfx.camera.aspect, 0.025, 18)) continue; // nothing may hang between the lens and the people, small things neither
      const A = at(-8.2, k.s * 8.9, 0.9), B = at(8.2, k.s * 22, 4.3), own = this.clutter.inside(new THREE.Box3().setFromPoints([new THREE.Vector3(...A), new THREE.Vector3(...B)])); // a stand or an arch on the crossing itself
      if (own) { if (!this.inWay.includes(own)) { this.inWay.unshift(own); this.inWay.length = Math.min(12, this.inWay.length); } continue; }
      const st = at(k.co * 10.8, k.s * 29, 0.3); this.kerb = k; return { eye, look, stand: { x: st[0], y: st[1], z: st[2] } };
    }
    return null;
  }
  /** what stood on a crossing that was not taken, for the runtime log: owner, colour, place */ inWay: string[] = [];
  private mine: { p: any; tx: number; tz: number }[] = [];
  /** a car that turns in frightens people: they leap aside, but when it is not close they walk on (in a hurry) and do not run away through the whole picture */
  private calm() {
    const P = this.g.pedestrians;
    for (const w of this.mine) {
      const p = w.p; if (p.state !== 'flee' || p.dodgeT > 0 || !P.peds.includes(p)) continue; let near = false;
      for (const v of this.game.vehicles) if (Math.abs(v.speed) > 3 && (v.position.x - p.position.x) ** 2 + (v.position.z - p.position.z) ** 2 < 64) { near = true; break; }
      if (!near) { P.goTo(p, w.tx, w.tz, null, 1.9); p.dodgeCd = 0.35; }
    }
  }
  /** people of the ordinary budget, both ways over the crossing, for as long as the scene is on */
  private walkers() {
    const P = this.g.pedestrians, k = this.kerb!; // spawnAt takes the person farthest from the player, who waits here
    this.mine.length = 0;
    for (let i = 0; i < 16; i++) {
      const dir = i % 2 ? 1 : -1, c = -dir * (-5 + (i >> 1) * 2.7 + Math.random()), a = k.s * 10.9 + (Math.random() - 0.5) * 2.6, end = dir * 19, sp = 1.25 + Math.random() * 0.4;
      const x = k.x + (k.axis === 'z' ? c : a), z = k.z + (k.axis === 'z' ? a : c), tx = k.x + (k.axis === 'z' ? end : a), tz = k.z + (k.axis === 'z' ? a : end);
      try { P.spawnAt(x, z, Math.atan2(tx - x, tz - z), P.beh.lookFor(x, z), (p: any) => { this.mine.push({ p, tx, tz }); P.goTo(p, tx, tz, null, sp); if (Math.random() < 0.25) P.beh.addPhone?.(p); }); } catch (e) { console.warn('[show] crossing', e); break; }
    }
  }

  // ------------------------------------------------------------------ a lane at night: a flight from `eye` to `to` with people walking both ways
  private way: Scene | null = null; private opened = false;
  private lane(sc: Scene): LiveView | null {
    if (!this.g.pedestrians?.spawnAt) return null; this.way = sc; const [x, , z] = sc.to!;
    return { eye: sc.eye!, look: sc.look!, stand: { x: x + 15, y: this.game.city.heightAt(x + 15, z) + 0.3, z } };
  }
  private strollers() {
    const P = this.g.pedestrians, w = this.way!, [x0, , z0] = w.eye!, [x1, , z1] = w.look!, l = Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) / l, dz = (z1 - z0) / l;
    // Pedestrians takes the inside of a block for a building and puts everybody back on the pavement: not in this lane while it is on
    const shut = Object.getPrototypeOf(P).confine; this.opened = true;
    P.confine = (p: THREE.Vector3) => { const x = p.x - x0, z = p.z - z0, al = x * dx + z * dz; if (al < -12 || al > l + 10 || Math.abs(x * dz - z * dx) > 4.5) shut.call(P, p); };
    for (let i = 0; i < 13; i++) {
      const dir = i % 3 ? 1 : -1, al = 7 + i * 2.7 + Math.random(), side = (dir > 0 ? 1 : -1) * (0.7 + Math.random() * 1.7), end = dir > 0 ? l + 6 : -8, x = x0 + dx * al - dz * side, z = z0 + dz * al + dx * side, tx = x0 + dx * end - dz * side, tz = z0 + dz * end + dx * side;
      try { P.spawnAt(x, z, Math.atan2(tx - x, tz - z), P.beh.lookFor(x, z), (p: any) => { P.goTo(p, tx, tz, null, 0.95 + Math.random() * 0.4); }); } catch (e) { console.warn('[show] lane', e); break; }
    }
  }

  // ------------------------------------------------------------------ on the water
  private shore(): LiveView | null {
    const L = this.g.oceanLiner, c = this.game.city; if (!L?.nav || L.aboard) return null;
    for (const x of [-50, -20, -85, 10, 35]) {
      let z = 560; while (z < 660 && c.heightAt(x, z) > 0.8) z += 2;
      const eye: V3 = [x, c.heightAt(x, z) + 1.9, z], look: V3 = [x + 45, 8, 919]; if (z >= 660 || !this.free(eye, look, 120) || !this.free(eye, [x - 55, 8, 919], 120)) continue;
      return { eye, look, stand: { x: x - 6, y: c.heightAt(x - 6, z - 14) + 0.3, z: z - 14 } };
    }
    return null;
  }
  private deck(): LiveView | null {
    const L = this.g.oceanLiner; if (!L?.nav || L.aboard) return null;
    return { eye: [324, 18.6, 916], look: [273, 13, 875], stand: { x: 288.5, y: 2.4, z: 600 } };
  }
  private harbour(): LiveView | null {
    const F = this.g.ferries; if (!F?.ferries?.length || F.riding || F.charter) return null;
    return { eye: [HARBOUR.x + 7, 6.4, HARBOUR.z + 12], look: [HARBOUR.x - 4, 2.4, HARBOUR.z - 59], stand: { x: HARBOUR.x, y: 1.9, z: HARBOUR.z + 9 } };
  }
}
