import { STREET } from '../entities/CharacterWear';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import * as LY from '../world/Layout';
import { CharacterModel, MODELS, randomLook, type ClipKey, type LookKind, type ModelDef } from '../entities/CharacterModel';
import type { Ped, PedState, Act } from './PedTypes';
import { groundY, setCity, G } from './PedTypes';
import { routeMethods, type RouteMethods } from './PedRoute';
import { reactMethods, type ReactMethods } from './PedReact';
import { PedBehaviors, ringSnap, edgePoint, P, HALF, EXT, RH, INNER, CS, SLAB, cornerIdx, clampB, rnd, angDiff, type Bench, type Goal, type Group, type Show, type SpawnReq } from './PedBehaviors';
import { Crowd } from './Crowd';
export type { Ped, PedState, Act } from './PedTypes';
import { PedRural, type Home } from './PedRural';
import { PedAvoid } from './PedAvoid';
import { PedBeach } from './PedBeach';
import { PedFirefight } from './PedFirefight';
import { roleLook, autoRole } from './PedLooks';
import { PedInterior } from './PedInterior';
import { PedNight } from './PedNight';

const SPAWN_MAX = 195, DESPAWN_FAR = 200, DESPAWN_OUT = 120, ANIM_R = 70, MIN_CAP = 40, MAX_CAP = 90;
/** Human-proportioned civilian pool (Quaternius Universal Base Characters): body type x randomised outfit / skin / hair per spawn. */
const PED_MODELS = ['man', 'woman'] as const;

/** Living crowd: sidewalk walkers with goals, idle activities, groups and reactions (see PedBehaviors / Crowd). */
export class Pedestrians implements System {
  peds: Ped[] = [];
  beh: PedBehaviors;
  crowd: Crowd;
  rural: PedRural;
  avoid: PedAvoid;
  beach: PedBeach;
  interior: PedInterior;
  night: PedNight;
  fire: PedFirefight;
  pools = new Map<string, CharacterModel[]>();
  creating = 0;
  created = 0;
  spawnCd = 0;
  trimCd = 0;
  /** live ped budget: adapts between 40 and 90 to the measured frame time (set capFixed > 0 to pin it) */
  cap = MIN_CAP;
  /** the player drives fast: people go where the car will be */
  private ahead = false;
  capFixed = 0;
  ft = 12;
  lastT = 0;
  capCd = 2;
  clipsLogged = false;
  relaxT = 0;
  lastPP = new THREE.Vector3(1e9, 0, 1e9);
  private lastCam = new THREE.Vector3(1e9, 0, 1e9);
  private cut = false;
  /** a camera flight away from the player: everybody belongs where the camera looks */
  private flight = false;
  /** the middle of the crowd: the player, or in a camera flight the street in front of the camera */
  focus = new THREE.Vector3();
  t = 0;
  moving: Vehicle[] = [];
  camFwd = new THREE.Vector3();
  camPos = new THREE.Vector3();
  center = new THREE.Vector3();
  scene: THREE.Scene;

  constructor(public game: Game) {
    this.scene = game.gfx.scene;
    setCity(game.city);
    (game as any).pedestrians = this;
    this.beh = new PedBehaviors(game, this);
    this.interior = new PedInterior(game, this); // before Crowd: its 'shot' handler must run first
    this.crowd = new Crowd(game, this);
    this.rural = new PedRural(game, this);
    this.avoid = new PedAvoid(game, this);
    this.beach = new PedBeach(game, this);
    this.night = new PedNight(game, this);
    this.fire = new PedFirefight(game, this);
    (game as any).crowd = this.crowd;
  }

  // ------------------------------------------------------------------ public API
  /** Send a ped straight to (x,z) (optionally running), then call cb. Drops whatever it was doing. */
  goTo(p: Ped, x: number, z: number, cb: ((p: Ped) => void) | null, speed = 0) {
    this.beh.interrupt(p);
    p.mode = 'direct'; p.tx = x; p.tz = z; p.arrive = cb; p.speedOv = speed; p.state = 'walk'; p.stuck = 0; p.dprev = 1e9;
  }

  /** Spawn a civilian right now (carjacked driver, fleeing driver ...). Evicts the farthest idle ped when the budget is full. */
  spawnAt(x: number, z: number, yaw: number, kind: LookKind, setup: (p: Ped) => void): Ped | null {
    let model = this.takeModel();
    if (!model) {
      const pp = this.game.player.position;
      let bi = -1, bd = -1;
      for (let i = 0; i < this.peds.length; i++) {
        const q = this.peds[i];
        if (q.state !== 'walk' || q.act !== 'none') continue;
        const d = (q.position.x - pp.x) ** 2 + (q.position.z - pp.z) ** 2;
        if (d > bd) { bd = d; bi = i; }
      }
      if (bi < 0) return null;
      this.release(bi);
      model = this.takeModel();
      if (!model) return null;
    }
    return this.activate(model, model.def, { x, z, yaw, kind, setup, expire: 0 });
  }

  debugCounts() { return this.beh.debugCounts(); }
  /** the clerk ped of an interior by room name or id ('guns', 'Brass & Barrel', ...) or null while not spawned */
  clerkOf(name: string) { return this.interior.clerkOf(name); }
  quotaDebug() { return this.beh.quotaDebug(); }

  /** is (x,z) a legal place for something new to appear (>55 m away and behind the camera, or >120 m)? */
  canSpawnAt(x: number, z: number, minD = 55): boolean {
    const pp = this.focus, dx = x - pp.x, dz = z - pp.z, d = Math.hypot(dx, dz);
    if (this.relaxT > 0) return d >= (pp.distanceToSquared(this.game.player.position) > 900 ? 0 : 12) && d <= SPAWN_MAX; // just teleported: the whole scene is new, popping is fine
    if (d < minD || d > SPAWN_MAX) return false;
    if (d < 120 && (dx * this.camFwd.x + dz * this.camFwd.z) / d > 0.1) return false;
    return true;
  }

  /** where the people are, for the perf log: total, budget, how many the camera can see near by, and what they do */
  census() {
    const acts: Record<string, number> = {}; let view = 0, near = 0, shown = 0, home = 0; const off: string[] = [];
    for (const p of this.peds) {
      const dx = p.position.x - this.camPos.x, dz = p.position.z - this.camPos.z, d = Math.hypot(dx, dz), k = p.act !== 'none' ? p.act : p.state; acts[k] = (acts[k] ?? 0) + 1;
      if (d < 60) near++; if (d < 120 && dx * this.camFwd.x + dz * this.camFwd.z > 0.7 * d) { view++; if (p.model.object.visible && p.model.ready) shown++; } if (p.home) home++;
      const e = p.model.object.position.y - groundY(p.position.x, p.position.z); if (Math.abs(e) > 0.05 && p.room < 0 && p.alive && off.length < 4) off.push(`${k} ${Math.round(e * 100)} cm at ${Math.round(d)} m`);
    }
    const v = (q: THREE.Vector3) => [q.x, q.y, q.z].map(Math.round), pool: number[] = []; for (const a of this.pools.values()) pool.push(a.length);
    return { n: this.peds.length, cap: this.cap, k: +this.beh.densityK().toFixed(2), ft: +this.ft.toFixed(1), view, shown, near, home, off, acts, cam: v(this.camPos), at: v(this.lastPP), relax: +this.relaxT.toFixed(1), pool, made: this.created, v: Math.round(this.game.player.vehicle?.speed ?? 0), tried: { ...this.tried }, queue: this.beh.queue.length };
  }

  // ------------------------------------------------------------------ frame update
  update(dt: number) {
    const g = this.game;
    this.t += dt;
    const cam = g.gfx.camera;
    cam.getWorldPosition(this.camPos);
    cam.getWorldDirection(this.camFwd);
    const pp = this.focus.copy(g.player.position);
    this.flight = false;
    if (STREET && !g.player.vehicle && this.camPos.y < 45 && Math.hypot(this.camPos.x - pp.x, this.camPos.z - pp.z) > 60) {
      const l = Math.hypot(this.camFwd.x, this.camFwd.z) || 1, x = this.camPos.x + (this.camFwd.x / l) * 45, z = this.camPos.z + (this.camFwd.z / l) * 45;
      if (Math.abs(x) < EXT && Math.abs(z) < EXT) { pp.set(x, pp.y, z); this.flight = true; }
    }
    if (pp.distanceToSquared(this.lastPP) > 100 * 100) { this.relaxT = 3; this.spawnCd = 0; }
    if (STREET && this.camPos.distanceToSquared(this.lastCam) > 80 * 80) { this.relaxT = Math.max(1.5, this.relaxT); this.spawnCd = 0; this.cut = true; } // a cut to another camera
    this.lastPP.copy(pp); this.lastCam.copy(this.camPos);
    this.relaxT -= dt;
    // spawn around where the player will be: ahead of a fast car
    this.center.copy(pp);
    const pv = g.player.vehicle;
    this.ahead = STREET && !!pv && Math.abs(pv.speed) > 12;
    let gx = 0, gz = 0; // direction of travel
    if (pv && Math.abs(pv.speed) > 12) {
      const f = pv.forward(), s = Math.sign(pv.speed), k = Math.min(110, Math.abs(pv.speed) * 3);
      this.center.x += f.x * s * k; this.center.z += f.z * s * k; gx = f.x * s; gz = f.z * s;
    }

    this.moving.length = 0;
    for (const v of g.vehicles) if (!v.destroyed && Math.abs(v.speed) > 3) this.moving.push(v);

    // despawn far / finished: > 120 m only when out of view, > 200 m always
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i];
      const dx = p.position.x - pp.x, dz = p.position.z - pp.z, d2 = dx * dx + dz * dz;
      if (p.sink > 2.2 || d2 > DESPAWN_FAR * DESPAWN_FAR) { this.release(i); continue; }
      const out = !this.ahead ? DESPAWN_OUT : dx * gx + dz * gz < 0 ? 55 : DESPAWN_FAR; // passed by car: that person is used again further up the road
      if (d2 > out * out && p.act !== 'perform' && (dx * this.camFwd.x + dz * this.camFwd.z) < 0.35 * Math.sqrt(d2)) { this.release(i); continue; }
      if (this.cut && !this.ahead && this.camPos.y < 45 && (this.flight ? p.act !== 'perform' && p.state !== 'down' : p.state === 'walk' && p.act === 'none')) { // walkers the new picture does not show are used again where it looks
        const cx = p.position.x - this.camPos.x, cz = p.position.z - this.camPos.z, c = Math.hypot(cx, cz);
        if (c > 220 || (c > 25 && cx * this.camFwd.x + cz * this.camFwd.z < 0.5 * c)) this.release(i);
      }
    }
    this.cut = false;
    // density by hour / weather: quietly drop surplus peds that nobody can see
    const now = performance.now();
    if (this.lastT) this.ft += (Math.min(100, now - this.lastT) - this.ft) * 0.05;
    this.lastT = now;
    this.capCd -= dt;
    if (this.capFixed > 0) this.cap = this.capFixed;
    else if (this.capCd <= 0) {
      this.capCd = 1;
      // hysteresis: grow only while frames are comfortably fast (<9 ms), hold in 9-12 ms, shrink above 12 ms
      if (this.ft < 9) this.cap = Math.min(MAX_CAP, this.cap + 3); else if (this.ft > 12) this.cap = Math.max(MIN_CAP, this.cap - 6);
    }
    const target = Math.max(6, Math.round(this.cap * this.beh.densityK()));
    this.trimCd -= dt;
    if (this.trimCd <= 0 && (this.peds.length > target + 1 || (this.beh.queue.length > 0 && this.peds.length >= Math.min(this.cap, target)))) {
      this.trimCd = 0.7;
      let bi = -1, bd = 45 * 45;
      for (let i = 0; i < this.peds.length; i++) {
        const q = this.peds[i];
        if (q.state !== 'walk' || q.act !== 'none') continue;
        const dx = q.position.x - pp.x, dz = q.position.z - pp.z, d2 = dx * dx + dz * dz;
        if (d2 > bd && (d2 > 100 * 100 || dx * this.camFwd.x + dz * this.camFwd.z < 0.2 * Math.sqrt(d2))) { bd = d2; bi = i; }
      }
      // a quota person (tag 9100) is waiting and nobody is far enough / out of view: replace the farthest plain walker beyond 30 m
      if (bi < 0 && this.beh.queue.some((r) => (r.tag ?? 0) >= 9100)) {
        bd = 30 * 30;
        for (let i = 0; i < this.peds.length; i++) {
          const q = this.peds[i];
          if (q.state !== 'walk' || q.act !== 'none' || q.goal || q.group) continue;
          const dx = q.position.x - pp.x, dz = q.position.z - pp.z, d2 = dx * dx + dz * dz;
          if (d2 > bd) { bd = d2; bi = i; }
        }
        if (bi >= 0) this.beh.qd.replaced++;
      }
      if (bi >= 0) this.release(bi);
    }
    // staggered spawn
    this.spawnCd -= dt;
    if (this.spawnCd <= 0) {
      for (let k = this.relaxT > 0 ? 6 : 1; k > 0 && this.peds.length < target; k--) { if (this.trySpawn()) this.spawnCd = 0.06; else { this.spawnCd = 0.05; break; } }
    }

    this.beh.update(dt);
    this.crowd.update(dt);
    this.rural.update(dt);
    this.beach.update(dt);
    this.interior.update(dt);
    this.night.update(dt);
    this.fire.update(dt);
    for (const p of this.peds) this.updatePed(p, dt);
    this.separate();
  }

  // ------------------------------------------------------------------ spawning / pooling
  pool(id: string) { let a = this.pools.get(id); if (!a) { a = []; this.pools.set(id, a); } return a; }

  pickDef(): ModelDef {
    return MODELS[PED_MODELS[Math.random() < 0.52 ? 0 : 1]];
  }

  takeModel(): CharacterModel | undefined {
    const def = this.pickDef();
    let model = this.pool(def.id).pop();
    if (!model) for (const [, arr] of this.pools) if (arr.length) { model = arr.pop(); break; }
    if (!model && this.creating < 2 && this.created + this.creating < this.cap + 10) {
      this.creating++;
      const scale = rnd(0.92, 1.07);
      CharacterModel.create(def, scale).then((m) => { this.creating--; this.created++; m.ownGround = true; this.pool(def.id).push(m); }).catch((e) => { this.creating--; this.game.errors.push('ped model: ' + e); });
    }
    return model;
  }

  private tried = { ok: 0, noModel: 0, noSpot: 0 };
  trySpawn(): boolean {
    const model = this.takeModel();
    if (!model) { this.tried.noModel++; return false; }
    let req: SpawnReq | null = null;
    const q = this.beh.queue;
    while (q.length) { const r = q.shift()!; if (r.expire > this.game.time && !(this.flight && r.tag === 9200)) { req = r; break; } }
    if (!req && Math.random() < (this.flight ? 0.25 : this.relaxT > 0 ? 0.7 : this.beh.deficit ? 0.55 : 0.3)) req = this.beh.pickSite();
    if (!req) req = this.ringReq();
    if (!req) { this.pool(model.def.id).push(model); this.tried.noSpot++; return false; }
    this.tried.ok++;
    this.activate(model, model.def, req);
    return true;
  }

  /** an ordinary sidewalk walker spawning out of sight */
  ringReq(): SpawnReq | null {
    const c = this.center;
    for (let k = 0; k < 8; k++) {
      const ang = Math.random() * Math.PI * 2, r = rnd(55, 135);
      let x = c.x + Math.cos(ang) * r, z = c.z + Math.sin(ang) * r;
      if (this.ahead && k < 6) { // driving: fill the pavements of the road we are on, not the blocks around it
        const pv = this.game.player.vehicle!, f = pv.forward(), s = Math.sign(pv.speed), l = Math.hypot(f.x, f.z) || 1, d = rnd(this.relaxT > 0 ? 25 : 122, 185), o = rnd(-15, 15), pp = this.game.player.position; x = pp.x + ((f.x * d - f.z * o) / l) * s; z = pp.z + ((f.z * d + f.x * o) / l) * s;
      }
      else if (STREET && this.relaxT > 0) { // a new scene: people belong on the pavements that the camera looks at
        const l = Math.hypot(this.camFwd.x, this.camFwd.z) || 1, d = this.flight ? rnd(20, 215) : rnd(12, 105), o = rnd(-22, 22); // a flight goes on for up to 130 m
        if (k < 6 && this.camPos.y < 45) { x = this.camPos.x + (this.camFwd.x * d - this.camFwd.z * o) / l; z = this.camPos.z + (this.camFwd.z * d + this.camFwd.x * o) / l; }
        else { x = c.x + Math.cos(ang) * d; z = c.z + Math.sin(ang) * d; }
      }
      if (Math.abs(x) > EXT - 5 || Math.abs(z) > EXT - 5) continue;
      const bi = clampB(Math.floor(x / P)), bj = clampB(Math.floor(z / P));
      const ring = ringSnap(bi, bj, x, z, rnd(-1.4, 1.4));
      if (!this.canSpawnAt(ring.x, ring.z) || !this.beh.spawnAccept(ring.x, ring.z)) continue;
      const h = this.beh.tod;
      const jog = ((h >= 5 && h < 10) || (h >= 17 && h < 20)) && Math.random() < 0.12 && this.peds.filter((p) => p.jog).length < 4;
      return {
        x: ring.x, z: ring.z, yaw: 0, kind: jog ? 'beach' : this.beh.lookFor(ring.x, ring.z), expire: 0,
        setup: (p) => { p.jog = jog; if (jog) p.speed = rnd(2.7, 3.2); this.beh.assign(p); this.beh.maybeGroup(p); if (!jog && !p.group && Math.random() < 0.12) { this.beh.addPhone(p); p.speed = rnd(0.75, 0.95); } else if (p.kind === 'business') p.speed = rnd(1.25, 1.45); },
      };
    }
    return null;
  }

  activate(model: CharacterModel, def: ModelDef, req: SpawnReq): Ped {
    const role = req.role ?? autoRole(req.kind, this.game.city.districtAt(req.x, req.z).key, this.beh.tod);
    if (model.dancing) model.dance(0);
    if (def.zoned) { const lk = randomLook(req.kind, def.id === 'woman'); model.applyLook(role ? roleLook(lk, role) : lk); }
    else if (def.tintable) model.setTint(0xffffff);
    model.object.rotation.set(0, 0, 0);
    model.object.rotation.order = 'YXZ';
    model.object.scale.setScalar(1);
    model.object.visible = true;
    this.scene.add(model.object);
    const bi = clampB(Math.floor(req.x / P)), bj = clampB(Math.floor(req.z / P));
    const lat = rnd(-1.4, 1.4), ring = ringSnap(bi, bj, req.x, req.z, lat);
    const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    const p: Ped = {
      position: new THREE.Vector3(req.x, Math.max(groundY(req.x, req.z), -0.2), req.z), alive: true, state: 'walk', health: 100, yaw: req.yaw, model, defId: def.id,
      speed: rnd(0.82, 1.42), cur: 0, bi, bj, ci: dir > 0 ? (ring.e + 1) % 4 : ring.e, dir, lat, tx: 0, tz: 0, timer: 0, fx: 0, fz: 0, vel: new THREE.Vector3(),
      spin: 0, spinTotal: 0, flight: 0, flightT: 0, spinDir: 1, phase: Math.random() * 6.28, lay: 0, sink: 0,
      farT: 0, act: 'none', actT: 0, clip: null, hold: false, lookYaw: null, mode: 'ring', final: false, goal: null, hops: 0,
      arrive: null, speedOv: 0, stuck: 0, dprev: 1e9, lx: 0, lz: 0, group: null, gi: 0, seat: null, umb: null, phone: null, show: null,
      kind: req.kind, jog: false, jay: Math.random() < 0.12, calm: false, cd: 0, dodgeT: 0, dodgeCd: 0, bumpCd: 0, rainSeen: -1, standKind: '', cross: null, inc: null, home: null, steer: 0, steerCur: 0, avoidCd: Math.random() * 0.2, slow: 1, ob: new Float32Array(12), obN: 0, role, dnK: 0, dnT: 0, fcd: 0, hands: false, room: -1, slot: 0, ryaw: 0,
    };
    if (!this.clipsLogged) {
      this.clipsLogged = true;
      const ks = ['idle', 'walk', 'run', 'sprint', 'jump', 'fall', 'die', 'drive', 'shoot', 'aim', 'sit', 'punch', 'hit'] as const;
      console.info('[peds] clips ' + def.id + ': ' + ks.map((k) => k + '=' + (def.clips[k] ?? '-') + (model.has(k) ? '' : '(MISSING)')).join(' '));
    }
    // pooled models keep the LOD distance of their previous life; at >90 m / LOD 2 update() skips 2 of 3 calls, so the very first pose (and
    // lieDown's frozen die frame) would never be evaluated -> bind-pose T-pose. Reset before setup runs.
    model.lodDist = 0;
    this.setTarget(p);
    req.setup(p);
    // a held pose (lying die-frame) was already posed by setup: replaying idle here left it in the bind-pose T-pose forever
    if (p.hold) p.yaw = p.lookYaw ?? p.yaw;
    else if (p.act !== 'none') { p.yaw = p.lookYaw ?? req.yaw; model.play(p.clip ?? 'idle', 0); }
    else if (p.mode === 'follow') { p.yaw = req.yaw; model.play('walk', 0); }
    else { p.yaw = Math.atan2(p.tx - p.position.x, p.tz - p.position.z); model.play('walk', 0); }
    if (!p.hold) model.update(Math.random());
    this.peds.push(p);
    return p;
  }

  release(i: number) {
    const p = this.peds[i];
    this.beh.cleanup(p);
    this.crowd.forget(p);
    this.peds.splice(i, 1);
    p.alive = false;
    this.scene.remove(p.model.object);
    p.model.object.rotation.set(0, 0, 0);
    p.model.current = null;
    if (p.model.dancing) p.model.dance(0);
    this.pool(p.defId).push(p.model);
  }

  // ------------------------------------------------------------------ per-ped logic
  updatePed(p: Ped, dt: number): void {
    const pos = p.position;
    const walking = p.state === 'walk' || p.state === 'cross' || p.state === 'idle' || p.state === 'flee';
    p.dodgeCd -= dt;

    if (walking) {
      // vehicles: dodge and collisions
      for (const v of this.moving) {
        const vp = v.position;
        const rx = pos.x - vp.x, rz = pos.z - vp.z;
        if (rx * rx + rz * rz > 400) continue;
        const f = v.forward(), sgn = v.speed >= 0 ? 1 : -1;
        const fx = f.x * sgn, fz = f.z * sgn;
        const along = rx * fx + rz * fz;
        const rxs = f.z, rzs = -f.x; // car's right-ish axis (sign irrelevant for the box test)
        const lat = rx * rxs + rz * rzs;
        const sp = Math.abs(v.speed);
        if (Math.abs(pos.y - vp.y) > 2.2) continue;
        if (Math.abs(along * sgn) < v.spec.hz + 0.35 && Math.abs(lat) < v.spec.hx + 0.35) { this.carHit(p, v); break; }
        if (p.state === 'flee' || p.dodgeCd > 0 || along <= 0) continue;
        const ttc = (along - v.spec.hz) / sp;
        const pave = groundY(vp.x, vp.z) > 0.1; // car is up on the sidewalk slab: everyone nearby scrambles
        const inPath = Math.abs(lat) < v.spec.hx + (ttc < 0.7 ? 0.6 : pave ? 3.2 : 2.2);
        if (!inPath || sp < (pave ? 4 : 6)) continue;
        const side = lat >= 0 ? 1 : -1;
        if (ttc < (pave ? 0.9 : 0.6)) {
          // last-moment leap: 60 % make it
          p.dodgeCd = 2.5;
          if (Math.random() < (pave ? 0.78 : 0.6)) {
            this.beh.interrupt(p);
            p.fx = rxs * side; p.fz = rzs * side; p.timer = rnd(4, 7); p.state = 'flee'; p.mode = 'ring'; p.dodgeT = 0.32;
            this.crowd.scream(p);
          }
          break;
        }
        // seen it coming? (facing the car) -> sidestep early
        const aware = pave || Math.abs(angDiff(p.yaw, Math.atan2(-rx, -rz))) < 1.7;
        if (sp > (pave ? 4 : 8) && aware && along < 9 + sp * 0.25) {
          this.beh.interrupt(p);
          p.fx = rxs * side * 0.95 + fx * 0.3; p.fz = rzs * side * 0.95 + fz * 0.3;
          const l = Math.hypot(p.fx, p.fz); p.fx /= l; p.fz /= l;
          p.timer = rnd(6, 9); p.state = 'flee'; p.mode = 'ring';
        }
      }
      if ((p.state as PedState) === 'tumble') return this.updatePed(p, dt);
    }

    let moveSpeed = 0;
    switch (p.state) {
      case 'idle':
        if (p.act !== 'none') {
          this.beh.tick(p, dt);
          if (p.state === 'idle' && (p.act as Act) !== 'none') {
            // standing activity: no confine / no walking, just stay glued to the ground
            if (p.act !== 'sit' && p.room < 0) pos.y += (groundY(pos.x, pos.z) - pos.y) * Math.min(1, 14 * dt);
            p.cur = 0;
            this.syncVisual(p, dt, 0);
            return;
          }
          break;
        }
        p.timer -= dt;
        if (p.timer <= 0) p.state = 'walk';
        break;
      case 'walk':
      case 'cross': {
        if (p.mode === 'follow') { moveSpeed = this.beh.follow(p, dt); break; }
        const dx = p.tx - pos.x, dz = p.tz - pos.z, d = Math.hypot(dx, dz);
        if (d < 0.7) { this.arrive(p); break; }
        if (p.mode === 'direct') {
          if (d > p.dprev - 0.15 * dt) p.stuck += dt; else p.stuck = Math.max(0, p.stuck - dt);
          p.dprev = d;
          if (p.stuck > 1.5) { p.stuck = 0; p.dprev = 1e9; this.arrive(p); break; }
          if (this.game.city.isWater(pos.x + dx / d * 1.2, pos.z + dz / d * 1.2)) { p.yaw += 1.6 * dt; moveSpeed = 0.4; p.stuck += dt; break; }
        }
        const want = Math.atan2(dx, dz) + Math.sin(this.t * 0.7 + p.phase) * 0.12;
        const e = angDiff(p.yaw, want);
        p.yaw += e * Math.min(1, 6 * dt);
        const base = p.speedOv || p.speed;
        const tgt = (p.state === 'cross' ? Math.max(base * 1.25, 1.5) : base) * Math.max(0.2, 1 - Math.abs(e) * 0.6);
        moveSpeed = tgt;
        if (p.state === 'walk' && p.mode === 'ring' && !p.jog && !p.goal && d > 8 && Math.random() < dt * 0.02) { p.state = 'idle'; p.timer = rnd(2, 6); moveSpeed = 0; }
        break;
      }
      case 'flee': {
        p.timer -= dt;
        const want = Math.atan2(p.fx, p.fz) + Math.sin(this.t * 3 + p.phase) * 0.1;
        p.yaw += angDiff(p.yaw, want) * Math.min(1, 10 * dt);
        moveSpeed = 5.4;
        if (p.dodgeT > 0) { p.dodgeT -= dt; pos.x += p.fx * 7 * dt; pos.z += p.fz * 7 * dt; }
        if (p.timer <= 0) this.reanchor(p);
        break;
      }
      case 'tumble': this.tumble(p, dt); return;
      case 'down':
        p.timer -= dt;
        p.lay = Math.min(1, p.lay + dt * 6);
        this.applyLay(p);
        if (p.timer <= 0) this.startGetUp(p);
        this.syncVisual(p, dt);
        return;
      case 'getup':
        p.timer -= dt;
        p.lay = Math.max(0, p.timer / (p.getupT ?? 0.7));
        this.applyLay(p);
        if (p.timer <= 0) {
          p.alive = true;
          if (p.calm) { p.calm = false; p.lay = 0; this.resume(p); }
          else this.panic(p, pos.x - this.game.player.position.x, pos.z - this.game.player.position.z, rnd(6, 9));
        }
        this.syncVisual(p, dt);
        return;
      case 'dead':
        p.timer -= dt;
        p.lay = Math.min(1, p.lay + dt * 6);
        this.applyLay(p);
        if (p.timer <= 0) { p.sink += dt * 0.9; pos.y -= dt * 0.9; }
        this.syncVisual(p, dt);
        return;
    }

    // integrate
    const sm = this.avoid.step(p, dt, moveSpeed > 0.3);
    const v = p.cur + (moveSpeed * sm - p.cur) * Math.min(1, 8 * dt);
    p.cur = v;
    pos.x += Math.sin(p.yaw + p.steerCur) * v * dt;
    pos.z += Math.cos(p.yaw + p.steerCur) * v * dt;
    this.confine(pos);
    pos.y += (groundY(pos.x, pos.z) - pos.y) * Math.min(1, 14 * dt);
    this.syncVisual(p, dt, v);
  }

  confine(pos: THREE.Vector3) {
    const i = Math.floor(pos.x / P), j = Math.floor(pos.z / P);
    if (i >= -HALF && i < HALF && j >= -HALF && j < HALF) {
      const dx = pos.x - (i + 0.5) * P, dz = pos.z - (j + 0.5) * P;
      if (Math.abs(dx) < INNER && Math.abs(dz) < INNER && !this.beh.isPark(i, j)) {
        if (INNER - Math.abs(dx) < INNER - Math.abs(dz)) pos.x = (i + 0.5) * P + Math.sign(dx || 1) * INNER;
        else pos.z = (j + 0.5) * P + Math.sign(dz || 1) * INNER;
      }
    }
    pos.x = Math.max(-2500, Math.min(2500, pos.x));
    pos.z = Math.max(-2500, Math.min(2500, pos.z));
  }
  /** nearest legal standing point (out of building lots) for crowd rings */
  walkable(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    out.set(x, 0, z);
    this.confine(out);
    return out;
  }

  tumble(p: Ped, dt: number) {
    p.flight += dt;
    p.vel.y -= G * dt;
    const pos = p.position;
    pos.x += p.vel.x * dt; pos.z += p.vel.z * dt; pos.y += p.vel.y * dt;
    const gy = groundY(pos.x, pos.z);
    const k = Math.min(1, p.flight / p.flightT);
    p.model.object.rotation.x = p.spinTotal * k;
    if (pos.y <= gy && p.vel.y < 0) {
      pos.y = gy;
      if (p.vel.y < -4 && p.flight < p.flightT * 1.6) { p.vel.y *= -0.22; p.vel.x *= 0.6; p.vel.z *= 0.6; }
      else {
        p.vel.set(0, 0, 0);
        p.state = p.alive ? 'down' : 'dead';
        p.lay = 1;
        if (p.model.has('die')) { p.model.play('die', 0.05, true); }
      }
    }
    this.confine(pos);
    this.syncVisual(p, dt);
  }

  /** lying pose: rotate onto the back unless the model's own die clip handles it */
  applyLay(p: Ped) {
    const o = p.model.object;
    if (p.model.has('die')) { o.rotation.x = 0; o.position.y = p.position.y; return; }
    o.rotation.x = -Math.PI / 2 * p.lay;
  }

  syncVisual(p: Ped, dt: number, speed = 0) {
    const o = p.model.object;
    o.position.copy(p.position);
    if (p.state === 'down' || p.state === 'dead' || p.state === 'getup') o.position.y += (p.model.has('die') ? p.model.def.lieLift ?? 0.05 : 0.12) * p.lay;
    else if (p.act === 'sunbathe') o.position.y += p.clip === 'sit' ? -0.4 : p.model.def.lieLift ?? 0.05;
    o.rotation.y = p.yaw + p.steerCur;
    // animation LOD: always near, otherwise only when roughly in front of the camera
    const dx = p.position.x - this.camPos.x, dz = p.position.z - this.camPos.z, d2 = dx * dx + dz * dz;
    let anim = d2 < 225;
    if (!anim && d2 < ANIM_R * ANIM_R) anim = (dx * this.camFwd.x + dz * this.camFwd.z) > -0.25 * Math.sqrt(d2);
    if (!p.hold && !p.model.current && p.model.ready) p.model.play('idle', 0); // never leave a ped without an active action (bind pose = T-pose)
    if (p.hold) return;
    if (!anim) {
      // out of the animation radius / behind the camera: still pose them, at ~4-5 Hz with the accumulated step (never leave bind pose / a stale pose)
      p.farT += dt;
      if (p.farT < 0.2 + (p.phase % 1) * 0.08 || d2 > 130 * 130) return;
      dt = p.farT; p.farT = 0;
    } else if (STREET && d2 > 28 * 28) { // small in the picture: pose about 25 times a second, from 45 m on about 14 times
      p.farT += dt;
      if (p.farT < (d2 > 45 * 45 ? 0.058 : 0.03) + (p.phase % 1) * 0.008) return;
      dt = p.farT; p.farT = 0;
    }
    if (p.dodgeT > 0) p.model.play('jump', 0.05);
    else if (p.clip) { p.model.play(p.clip, 0.2); if (p.clip === 'hit') p.model.setTimeScale(0.5); }
    else if (p.state === 'walk' || p.state === 'cross' || p.state === 'flee' || p.state === 'idle') p.model.locomote(speed);
    p.model.update(dt);
  }
}

export interface Pedestrians extends RouteMethods, ReactMethods {}
Object.assign(Pedestrians.prototype, routeMethods, reactMethods);
