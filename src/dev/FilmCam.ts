import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Clutter } from './Clutter';
import type { Game } from '../core/Game';
import { smokeLens } from '../fx/Lens';

/**
 * The film crew for moving subjects (chase, race, stunt, boat) on the stream: a scene names the shots it wants, this films them
 * one after the other with hard cuts. A shot goes on air only if its camera has a free line of sight to the subject now, 0.7 s
 * and 1.4 s from now and stands above the ground; when something gets between them for longer than a blink it cuts to the next one.
 * In a chase or race (`others`) a shot starts only with one of the other cars in the picture, except now and then; a shot whose subject
 * gets smaller than a tenth of the picture, or that has lost the others for 2 s, is cut. Aircraft and boats are filmed the same way.
 * Used by Showreel (its gfx.update hook calls step()). Times are real seconds, so slow motion does not stretch a shot.
 */
export type Shot = 'low' | 'side' | 'front' | 'heli' | 'hood' | 'fly' | 'crane' | 'cop' | 'walk' | 'walkfront' | 'walkside' | 'cab' | 'pass' | 'wave' | 'wake';
export interface Subject { position: THREE.Vector3; yaw: number; kind?: string; speed: number; body?: { linvel(): { x: number; y: number; z: number } }; spec?: { hx: number; hy: number; hz: number };
  /** something on rails: the point `d` m further along the line */ at?(d: number, out: THREE.Vector3): THREE.Vector3 }

const LEN: Record<Shot, number> = { low: 4.6, side: 3.8, front: 4.2, heli: 5, hood: 3, fly: 5, crane: 4.5, cop: 4.4, walk: 5, walkfront: 5, walkside: 4, cab: 5.5, pass: 5, wave: 5, wake: 5 };
/** the camera stands still / the subject is small or beside the point in these on purpose */
const STILL = (k: Shot) => k === 'fly' || k === 'crane' || k === 'pass', WIDE = (k: Shot) => k === 'cab' || k === 'pass' || k === 'wave' || k === 'wake';
const SCREEN = !/[?&]viewguard=0/.test(location.search);
const clamp = THREE.MathUtils.clamp;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** walls only: lamp posts and signs pass in front of the lens like in any film */
const solid = (c: RAPIER.Collider) => {
  const b = c.parent(); if (b && !b.isFixed()) return false;
  const s = c.shape as unknown as { radius?: number; halfExtents?: { x: number; z: number } };
  return !((s.radius !== undefined && s.radius < 0.6) || (s.halfExtents && Math.max(s.halfExtents.x, s.halfExtents.z) < 0.6));
};

export class FilmCam {
  on = false;
  shot: Shot = 'low';
  /** cuts made because something covered the subject / shots refused before going on air */
  blocked = 0; refused = 0;
  private s: Subject | null = null;
  private list: Shot[] = []; private li = 0;
  private t = 0; private len = 4; private side = 1; private hd = 0; private y = 0; private cov = 0; private rayT = 0; private lostT = 0;
  private seed = 0; private behind = false;
  private eye = new THREE.Vector3(); private look = new THREE.Vector3(); private fixed = new THREE.Vector3(); private fov = 55;
  private whip: { to: THREE.Vector3; t: number; from: THREE.Vector3; obj: Subject } | null = null;
  private o = new THREE.Vector3(); private d = new THREE.Vector3(); private p = new THREE.Vector3(); private q = new THREE.Vector3();
  private ray = new RAPIER.Ray(this.o, this.d);

  readonly clutter: Clutter;
  constructor(private game: Game) { this.clutter = new Clutter(game); }

  /** the other cars of the scene; `bias` = direction [x, z] the camera should stand in (the sea side of a boat) */
  private others: (Subject & { destroyed?: boolean })[] = []; private bias: [number, number] | null = null;
  /** called at every hard cut, before the next picture is chosen: the one moment when cars may be moved unseen */
  onCut: (() => void) | null = null;
  private alone = 0; private smallT = 0; private chaser: Subject | null = null;
  private lamp: THREE.SpotLight | null = null;
  begin(s: Subject, shots: Shot[], others: Subject[] = [], bias: [number, number] | null = null) {
    this.others = others; this.bias = bias; this.alone = 0; this.lamp ??= (this.game.gfx.scene.getObjectByName('player-headlights') as THREE.SpotLight) ?? null;
    smokeLens.value = 9; this.s = s; this.list = shots; this.li = 0; this.whip = null; this.on = true; this.lost = false;
    this.hd = this.heading(s); this.y = s.position.y; this.seed = Math.random() * 100;
    this.next();
  }
  stop() { this.sea = false; smokeLens.value = 0; this.onCut = null; this.on = false; this.s = null; this.whip = null; }

  private heading(s: Subject) { const v = s.body?.linvel(); return v && Math.hypot(v.x, v.z) > 3 ? Math.atan2(v.x, v.z) : s.yaw; }

  /** cut to the next shot of the list that works from here (`want`: this one first) */
  next(want?: Shot) {
    this.behind = false;
    try { this.onCut?.(); } catch (e) { console.warn('[film] regroup', e); }
    const n = this.list.length, sp = Math.abs(this.s?.speed ?? 0), l = Math.cos(this.hd) * (this.bias?.[0] ?? 0) - Math.sin(this.hd) * (this.bias?.[1] ?? 0);
    const s0 = this.bias ? (l >= 0 ? 1 : -1) : Math.random() < 0.5 ? 1 : -1;
    this.pick();
    try { this.clutter.gather(this.s!.position, 75, (this.s!.spec?.hz ?? 2.3) + 1.5); } catch (e) { console.warn('[film] clutter', e); }
    // first round: only pictures that show the others too
    const crowd = this.others.some((o) => !o.destroyed && o.position.distanceTo(this.s!.position) < 40);
    for (let round = crowd && this.alone < 0.5 ? 0 : 1; round < 2; round++) for (let k = want ? -1 : 0; k < n; k++) {
      const kind = k < 0 ? want! : this.list[(this.li + k) % n];
      if (kind === 'fly' && sp < 9) continue;
      if (kind === 'cop' && !this.chaser) continue;
      for (const side of [s0, -s0]) {
        if (!this.works(kind, side)) { this.refused++; continue; }
        this.place(kind, side, 0, 0, this.p); const co = this.company(this.p, this.look);
        if (round === 0 && !co) continue;
        this.alone = !crowd || co ? 0 : this.alone;
        if (k >= 0) this.li = (this.li + k + 1) % n;
        this.go(kind, side); return;
      }
    }
    // nothing on the list has a clear view: straight behind it, where it has just been
    this.behind = true; this.go('low', 1); this.rayT = 1.8;
  }
  private go(kind: Shot, side: number) {
    this.shot = kind; this.side = side; this.t = 0; this.len = LEN[kind]; this.cov = 0; this.smallT = 0; this.lostT = 0; this.scrT = 0; this.rayT = 0.4;
    if (STILL(kind)) { this.place(kind, side, 0, 0, this.eye); this.fixed.copy(this.eye); }
  }

  /** `obj` is where the big moment happens: whip round to it if it can be seen from here, else cut to a spot beside it */
  whipTo(obj: Subject) {
    const cam = this.game.gfx.camera, c = obj.position;
    cam.getWorldDirection(this.d);
    this.fixed.copy(cam.position);
    const from = new THREE.Vector3().copy(cam.position).addScaledVector(this.d, 14);
    const dist = this.fixed.distanceTo(c);
    let whip = dist > 6 && dist < 48 && this.sees(this.fixed, c) && this.clear(this.fixed, obj);
    if (!whip) {
      let best = -1;
      for (let i = 0; i < 48; i++) { // 16 sides, 13 / 10 / 16 m away; the last round takes one with a post in front rather than none
        if (i >= 32 && best !== -1) break;
        const a = ((i % 16) / 16) * Math.PI * 2, R = i < 16 ? 13 : i < 32 ? 10 : 16; if (i === 16 && best !== -1) break;
        this.p.set(c.x + Math.sin(a) * R, 0, c.z + Math.cos(a) * R);
        this.p.y = Math.max(this.ground(this.p.x, this.p.z) + 1.3, c.y + 0.4);
        if (!this.sees(this.p, c) || (i < 32 && !this.clear(this.p, obj))) continue;
        const score = -Math.abs(wrap(a - this.hd) - 0.7); if (best === -1 || score > best) { best = score; this.fixed.copy(this.p); }
      }
      if (best === -1) this.fixed.set(c.x + 9, c.y + 14, c.z + 9);
      from.copy(c);
    }
    this.whip = { to: c, t: 0, from, obj };
  }
  /** no trunk, lamp or sign within 6.5 m of the lens on the line to it, now and where it will be in half a second */
  private clear(e: THREE.Vector3, obj: Subject): boolean {
    const v = obj.body?.linvel(), c = this.q;
    for (const t of [0, 0.25, 0.55]) {
      c.copy(obj.position); if (v && t) { c.x += v.x * t; c.z += v.z * t; }
      if (this.clutter.post(e, c)) return false;
      this.o.copy(e); this.d.copy(c).sub(e); this.d.y += 0.5; const l = this.d.length(); this.d.divideScalar(l || 1);
      if (this.game.world.castRay(this.ray, Math.min(6.5, Math.max(0.5, l - 2.6)), true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC)) return false;
    }
    return true;
  }
  /** the camera shows the road behind the subject */
  get lookingBack() { return !this.whip && this.shot === 'front'; }
  get debugShot() { return this.whip ? 'whip' : this.behind ? 'behind' : this.shot; }
  get whipping() { return !!this.whip; }
  /** share of the picture's width behind things that stand nearer than the subject (monorail pillars, house corners; not cars, the ground or a bridge overhead) */
  private screen(e: THREE.Vector3, look: THREE.Vector3, to: THREE.Vector3): number {
    const N = 7, th = Math.tan((this.fov * Math.PI) / 360) * this.game.gfx.camera.aspect, dx = look.x - e.x, dz = look.z - e.z, l = Math.hypot(dx, dz) || 1, max = Math.min(9, e.distanceTo(to) * 0.8); let n = 0;
    const fx = dx / l, fz = dz / l, up = (look.y - e.y) / l;
    for (let i = 0; i < N; i++) {
      const s = ((i + 0.5) / N * 2 - 1) * th; let both = true;
      for (const y of [0.04, 0.3]) {
        this.o.copy(e); this.d.set(fx - fz * s, up + y, fz + fx * s).normalize();
        const h = this.game.world.castRay(this.ray, max, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, undefined, undefined, this.game.player.body, solid);
        if (!h || e.y + this.d.y * h.timeOfImpact < this.ground(e.x + this.d.x * h.timeOfImpact, e.z + this.d.z * h.timeOfImpact) + 0.3) { both = false; break; }
      }
      if (both) n++;
    }
    return n / N;
  }
  private scrT = 0; lost = false;
  /** views left because something took more than a third of the picture, newest first */
  screened: string[] = [];
  /** back to the subject after the big moment */
  resume(shot?: Shot) { this.whip = null; if (this.s) { this.hd = this.heading(this.s); this.y = this.s.position.y; this.next(shot); } }

  /** the pursuer to look over the shoulder of: the nearest one close behind */
  private pick() {
    const s = this.s!, fx = Math.sin(this.hd), fz = Math.cos(this.hd); let bd = 17; this.chaser = null;
    for (const o of this.others) {
      const dx = o.position.x - s.position.x, dz = o.position.z - s.position.z, al = dx * fx + dz * fz, d = Math.hypot(dx, dz);
      if (!o.destroyed && al < -5 && d < bd && Math.abs(dx * fz - dz * fx) < 6) { bd = d; this.chaser = o; }
    }
  }
  /** one of the others is inside the picture (and not behind the panel on the left) */
  private company(eye: THREE.Vector3, look: THREE.Vector3): boolean {
    const yaw = Math.atan2(look.x - eye.x, look.z - eye.z), h = Math.atan(Math.tan(this.fov * Math.PI / 360) * this.game.gfx.camera.aspect);
    for (const o of this.others) {
      if (o.destroyed) continue;
      const dx = o.position.x - eye.x, dz = o.position.z - eye.z; if (dx * dx + dz * dz > 2400) continue;
      const a = wrap(Math.atan2(dx, dz) - yaw); // + = left
      if (a < 0.45 * h && a > -1.1 * h) return true;
    }
    return false;
  }
  /** width of the subject as a share of the picture's width */
  private share(): number {
    const s = this.s!, dx = s.position.x - this.eye.x, dz = s.position.z - this.eye.z, d = Math.max(1, this.eye.distanceTo(s.position)), r = s.yaw - Math.atan2(dx, dz);
    return (Math.abs(Math.sin(r)) * (s.spec?.hz ?? 2.2) + Math.abs(Math.cos(r)) * (s.spec?.hx ?? 0.95)) / (d * Math.tan(this.fov * Math.PI / 360) * this.game.gfx.camera.aspect);
  }

  private ground(x: number, z: number) { return Math.max(this.sea ? -0.6 : 0, this.game.city.heightAt(x, z)); }
  /** the subject is a boat: the lens may go down to the water */
  sea = false;

  private sees(e: THREE.Vector3, c: THREE.Vector3): boolean {
    this.o.set(c.x, c.y + 0.9, c.z); this.d.copy(e).sub(this.o); const len = this.d.length(); if (len < 0.1) return true; this.d.divideScalar(len);
    // a bus or van between the lens and the subject hides it like a wall
    if (c !== this.q) for (const v of this.game.vehicles) { // (this.q = a point further on: the cars will have moved by then)
      const dx = v.position.x - c.x, dz = v.position.z - c.z, al = dx * this.d.x + dz * this.d.z, r = v.spec.hx + (v.spec.hy > 0.95 ? 0.7 : 0);
      if (al < 3 || al > len + v.spec.hz || v.position === c || v.position === this.s?.position || v === this.chaser || Math.abs(dx * this.d.z - dz * this.d.x) > r) continue;
      if (v.position.y + v.spec.hy > this.o.y + this.d.y * Math.min(al, len) - 0.2) return false;
    }
    return !this.game.world.castRay(this.ray, len + 0.4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, solid);
  }

  /** free view now and a moment ahead on the subject's present course, and the lens well above the ground */
  /** 'pass': how far ahead of the train the camera stands */
  private ahead = 36;
  private works(kind: Shot, side: number): boolean {
    if (kind === 'pass') { for (const d of [36, 30, 43, 24, 50]) { this.ahead = d; if (this.free(kind, side)) return true; } return false; }
    return this.free(kind, side);
  }
  private free(kind: Shot, side: number): boolean {
    if (kind === 'hood' || kind === 'cab') return true;
    const s = this.s!, v = Math.max(4, Math.abs(s.speed)), still = STILL(kind), c = this.q;
    if (still) this.place(kind, side, 0, 0, this.p);
    for (let i = 0; i < 3; i++) {
      const ah = i * 0.7 * v;
      c.set(s.position.x + Math.sin(this.hd) * ah, 0, s.position.z + Math.cos(this.hd) * ah);
      c.y = i ? Math.max(this.ground(c.x, c.z) + 0.8, s.position.y - 3) : s.position.y;
      if (!still) this.place(kind, side, i * 0.7, ah, this.p);
      if (this.p.y < this.ground(this.p.x, this.p.z) + 0.35) return false;
      if (!this.sees(this.p, i ? c : s.position)) return false;
    }
    for (const t of still ? [0] : [0, 0.6, 1.2]) { // no pillar or corner over more than a third of it
      if (!still) this.place(kind, side, t, t * v, this.p); else this.look.copy(s.position);
      c.set(s.position.x + Math.sin(this.hd) * t * v, s.position.y, s.position.z + Math.cos(this.hd) * t * v);
      if (this.screen(this.p, this.look, c) > 0.34) return false;
    }
    if (kind === 'pass') { // no tree over it while the view swings round with the train
      for (let i = 0; i < 8; i++) { const ah = i * 0.6 * v; this.look.set(s.position.x + Math.sin(this.hd) * ah, s.position.y - 0.4, s.position.z + Math.cos(this.hd) * ah); if (this.clutter.fills(this.p, this.look, 60, this.game.gfx.camera.aspect, 0.3, 9)) return false; }
      return true;
    }
    if (WIDE(kind)) return true; // the other boats belong close to the lens; a train passes over what stands on the pavement
    // nothing big close to the lens on the way
    for (let i = 0; i < 7; i++) {
      const ah = i * 0.35 * v;
      if (still) this.look.set(s.position.x + Math.sin(this.hd) * ah, s.position.y, s.position.z + Math.cos(this.hd) * ah); else this.place(kind, side, i * 0.35, ah, this.p);
      if (this.clutter.fills(this.p, this.look, this.fov, this.game.gfx.camera.aspect)) return false;
    }
    return true;
  }

  /** camera position of a shot, `t` s into it, with the subject `ah` m further on; also sets this.look and this.fov */
  private place(kind: Shot, side: number, t: number, ah: number, out: THREE.Vector3) {
    const s = this.s!, hy = s.spec?.hy ?? 0.7, hz = s.spec?.hz ?? 2.2, big = Math.max(1, hz / 2.3), h = this.hd;
    const fx = Math.sin(h), fz = Math.cos(h), lx = fz, lz = -fx; // f = forward, l = left
    const x = s.position.x + fx * ah, z = s.position.z + fz * ah;
    const y = ah > 0 ? Math.max(this.ground(x, z) + hy, this.y - 3) : this.y;
    let a = 0, D = 6, up = 1, lead = 0, ly = 0.3; // a: angle round the subject, 0 = ahead of it, PI = behind
    switch (kind) {
      case 'low': a = this.behind ? Math.PI : Math.PI - 0.3 - 0.13 * t; D = (this.behind ? 6.6 : 6.8) * big; up = this.behind ? 1.7 : 0.4; lead = 3; this.fov = 60; break;
      case 'side': if (this.others.length) { a = 1.15 - 0.06 * t; D = 8.2 * big; up = 0.7; lead = -2.6; this.fov = 50; break; } // the pursuers behind it in the picture
        a = Math.PI / 2 + 0.3 - 0.14 * t; D = 7 * big; up = 0.55; lead = 1.2; this.fov = 47; break;
      case 'front': a = 0.42 - 0.05 * t; D = 9.5 * big - 0.3 * t; up = 0.45; lead = -5; this.fov = 40; break;
      case 'heli': a = this.others.length ? 0.75 - 0.07 * t : Math.PI - 0.75 + 0.1 * t; // with pursuers: from ahead, so that they are in the picture
        D = 17 * Math.min(1.4, big); up = 12 - 0.4 * t; lead = this.others.length ? -3.5 : 2; this.fov = 36; break;
      case 'cop': { // low behind a pursuer, the hunted car ahead of it
        const o = this.chaser ?? s, p = o.position, dx = x - p.x, dz = z - p.z, l = Math.hypot(dx, dz) || 1, ox = p.x + (ah ? fx * ah : 0), oz = p.z + (ah ? fz * ah : 0);
        out.set(ox - (dx / l) * 6.6 + (dz / l) * side * 1.3, p.y + 1.35, oz - (dz / l) * 6.6 - (dx / l) * side * 1.3);
        this.look.set(x, y, z); this.fov = 38; return;
      }
      case 'walk': a = Math.PI - 0.32 - 0.03 * t; D = 3.9; up = 1.75; lead = 5; ly = 1.15; this.fov = 52; break;
      case 'walkfront': a = 0.4 - 0.03 * t; D = 5 - 0.12 * t; up = 1.5; lead = -3; ly = 1.05; this.fov = 46; break;
      case 'walkside': a = 1.35 - 0.05 * t; D = 4.6; up = 1.4; lead = 0.6; ly = 1.05; this.fov = 48; break;
      case 'cab': { // on the roof of the first car, its nose at the lower edge, the line ahead
        if (s.at) { s.at(12.4, out); out.y += 2.5; s.at(38, this.look); this.look.y -= 1.2; } this.fov = 64 - 0.6 * t; return;
      }
      case 'pass': { // on the pavement ahead of it: it comes, and goes by overhead
        if (s.at) s.at(this.ahead, out); else out.set(x + fx * this.ahead, 0, z + fz * this.ahead);
        out.x += lx * side * 10.7; out.z += lz * side * 10.7; out.y = this.ground(out.x, out.z) + 1.7; this.look.set(x, y - 0.4, z); this.fov = 60; return;
      }
      case 'wave': // low on the water ahead of the first boat, looking back over it at the others (ShowExtras.slot puts them there)
        out.set(x + fx * 6.9 + lx * side * (4.9 + 0.12 * t), 0.75, z + fz * 6.9 + lz * side * (4.9 + 0.12 * t)); this.look.set(x - fx * 7, 0.9, z - fz * 7); this.fov = 50; return;
      case 'wake': // in the wake of the second and third, the first one ahead
        out.set(x - fx * 21 + lx * side, 1.5, z - fz * 21 + lz * side); this.look.set(x - fx * 5 + lx * side * 5, 1.1, z - fz * 5 + lz * side * 5); this.fov = 50; return;
      case 'hood': {
        out.set(x + fx * hz * 0.28, y + hy + 0.42, z + fz * hz * 0.28);
        this.look.set(x + fx * 30, y - 0.6, z + fz * 30); this.fov = 74; return;
      }
      case 'fly': {
        const v = Math.abs(s.speed), d = clamp(v * 1.3, 16, 32), px = x + fx * d + lx * side * 6.4, pz = z + fz * d + lz * side * 6.4;
        out.set(px, this.ground(px, pz) + 1.05, pz); this.look.set(x, y + 0.2, z); this.fov = clamp(2 * Math.atan(3.7 / d) * 57.3, 12, 60); return;
      }
      case 'crane': {
        const d = clamp(Math.abs(s.speed) * 1.4, 14, 34), px = x + fx * d + lx * side * 8, pz = z + fz * d + lz * side * 8;
        out.set(px, this.ground(px, pz) + 9, pz); this.look.set(x, y, z); this.fov = 46; return;
      }
    }
    const c = Math.cos(a), sn = Math.sin(a) * side;
    out.set(x + (fx * c + lx * sn) * D, y + up, z + (fz * c + lz * sn) * D);
    if (this.sea && out.y < 0.6) out.y = 0.6; // a hull's own height is below the waterline: the lens stays 1.2 m above the water
    this.look.set(x + fx * lead, y + ly, z + fz * lead);
  }

  /** per shot, seconds: filmed, subject wide enough, another car in the picture, another car within 30 m */
  private stats: Record<string, number[]> = {};
  /** real seconds `dt`; writes the camera. Called right before the renderer uses it. */
  step(dt: number) {
    const s = this.s, cam = this.game.gfx.camera;
    if (!s) return;
    if (this.whip) { this.whipStep(dt, cam); return; }
    this.t += dt;
    this.hd += wrap(this.heading(s) - this.hd) * Math.min(1, 5 * dt);
    this.y += (s.position.y - this.y) * Math.min(1, 12 * dt); if (Math.abs(this.y - s.position.y) > 1.5) this.y = s.position.y;
    const still = STILL(this.shot);
    this.place(this.shot, this.side, this.t, 0, this.eye);
    if (still) {
      this.eye.copy(this.fixed); this.look.copy(s.position);
      const d = this.eye.distanceTo(s.position);
      if (this.shot === 'fly') this.fov = clamp(2 * Math.atan(3.7 / Math.max(4, d)) * 57.3, 12, 60);
      const past = (this.eye.x - s.position.x) * Math.sin(this.hd) + (this.eye.z - s.position.z) * Math.cos(this.hd);
      if (past < -20 || d > 60) { this.next(); this.place(this.shot, this.side, 0, 0, this.eye); if (STILL(this.shot)) this.eye.copy(this.fixed); }
    }
    if (this.shot !== 'hood' && this.shot !== 'cab') {
      const g = this.ground(this.eye.x, this.eye.z) + (this.game.city.heightAt(this.eye.x, this.eye.z) < -1 ? 1.2 : 0.4); if (this.eye.y < g) this.eye.y = g;
      if ((this.rayT -= dt) <= 0) { this.rayT = 0.1; if (this.sees(this.eye, s.position)) this.cov = 0; else this.cov += 0.1; this.scrT = SCREEN && this.screen(this.eye, this.look, s.position) > 0.34 ? this.scrT + 0.1 : 0; }
      const near = this.others.some((o) => !o.destroyed && o.position.distanceTo(s.position) < 30), st = (this.stats[this.shot] ??= [0, 0, 0, 0]);
      if (this.others.length) { st[0] += dt; if (this.share() >= 0.11) st[1] += dt; if (this.company(this.eye, this.look)) st[2] += dt; if (near) st[3] += dt; }
      this.smallT = this.share() < 0.11 ? this.smallT + dt : 0;
      this.lostT = this.others.length && !this.company(this.eye, this.look) ? this.lostT + dt : 0;
      const dull = !WIDE(this.shot) && (s.spec?.hz ?? 2) > 0.6 && this.smallT > 0.7 || (this.lostT > 1.5 && this.others.some((o) => !o.destroyed));
      if (this.lostT > 2) this.alone = 0;
      const scr = this.scrT > 0.45 && !this.lost; if (scr) { this.screened.unshift(`${this.behind ? 'behind' : this.shot} at ${this.eye.x.toFixed(0)},${this.eye.z.toFixed(0)}`); if (this.screened.length > 12) this.screened.length = 12; }
      if (scr && this.behind) this.lost = true; // no better view here: StreamShow.watch() ends the scene
      else if (this.cov > 0.35 || scr || (dull && this.t > 1.2)) { this.blocked++; this.next(); this.place(this.shot, this.side, 0, 0, this.eye); }
      else if (this.t > this.len) { this.next(); this.place(this.shot, this.side, 0, 0, this.eye); }
    } else if (this.t > this.len) { this.next(); this.place(this.shot, this.side, 0, 0, this.eye); }
    this.write(cam, this.shot === 'hood' ? 0.03 : 0.12);
  }

  private whipStep(dt: number, cam: THREE.PerspectiveCamera) {
    const w = this.whip!; w.t += dt;
    const k = clamp(w.t / 0.24, 0, 1), e = k * k * (3 - 2 * k);
    this.eye.copy(this.fixed); this.look.copy(w.from).lerp(w.to, e); this.look.y += 0.6 * e;
    const d = this.eye.distanceTo(w.to);
    this.fov = 58 + (clamp(2 * Math.atan(7.5 / Math.max(6, d)) * 57.3, 26, 60) - 58) * e - Math.min(4, w.t);
    this.write(cam, 0.1);
  }

  /** level horizon, the subject a little right of the middle (the LOCAL MODEL panel is on the left), a breath of handheld and the game's own shake */
  private write(cam: THREE.PerspectiveCamera, off: number) {
    const e = this.eye, l = this.look, n = (this.seed += 0.016), g = this.game, sh = Math.min(0.25, g.shake);
    const dx = l.x - e.x, dy = l.y - e.y, dz = l.z - e.z, tv = Math.tan(this.fov * Math.PI / 360);
    const yaw = Math.atan2(dx, dz) + Math.atan(off * tv * cam.aspect) + 0.003 * Math.sin(n * 1.7), pitch = clamp(Math.atan2(dy, Math.hypot(dx, dz)) + 0.0025 * Math.sin(n * 2.3 + 1), -1.4, 1.2), cp = Math.cos(pitch);
    // the headlight beam mirrored in a wet road, seen from the front, burns out to white
    if (this.lamp && this.lamp.intensity > 0 && this.s && !this.whip && (e.x - this.s.position.x) * Math.sin(this.hd) + (e.z - this.s.position.z) * Math.cos(this.hd) > -1) this.lamp.intensity *= 1 - 0.88 * Math.min(1, 0.35 + this.wet());
    cam.position.copy(e);
    if (sh > 0.002) { cam.position.x += (Math.random() - 0.5) * sh * 2; cam.position.y += (Math.random() - 0.5) * sh * 2; }
    if (Math.abs(cam.fov - this.fov) > 0.05) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
    cam.lookAt(cam.position.x + Math.sin(yaw) * cp * 10, cam.position.y + Math.sin(pitch) * 10, cam.position.z + Math.cos(yaw) * cp * 10);
  }

  private wet(): number { return (this.game as any).weather?.wet ?? 0; }

  debug() { return { veils: this.clutter.veils, onRoad: this.clutter.standing, persons: this.clutter.persons, near: this.clutter.hits, screened: this.screened, floating: this.clutter.floating, nearMs: this.clutter.ms, on: this.on, shot: this.whip ? 'whip' : this.shot, share: this.s ? +this.share().toFixed(2) : 0, company: !!this.s && this.company(this.eye, this.look), t: +this.t.toFixed(1), gaps: this.s ? this.others.map((o) => (o.destroyed ? -1 : Math.round(o.position.distanceTo(this.s!.position)))) : [], stats: Object.fromEntries(Object.entries(this.stats).map(([k, v]) => [k, v.map(Math.round)])), blocked: this.blocked, refused: this.refused }; }
}
