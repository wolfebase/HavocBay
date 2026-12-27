import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { HeldWeapon } from '../entities/HeldWeapons';
import { Ragdoll, type RagdollHandle } from '../entities/Ragdoll';
import { blockedStep, findCover } from '../ai/Cover';
import { COMBAT_V2, fireDirector } from '../ai/FireDirector';
import { brawl, burstOf, fighterState, passes, pose, shootPlayer, stagger, suppress, type Fighter } from '../ai/FightMoves';
import type { Target, TargetRegistry } from './Targets';
import { groundY, laneNear, type Spot } from './Geo';
import { CraftKeeper } from './Craft';

export interface CarOpts { color?: number; parked?: boolean; health?: number; siren?: boolean; drive?: DriveOpts; }
export interface DriveOpts { goal?: THREE.Vector3 | null; cruise?: number; aggression?: number; lane?: number; launch?: number; }

export interface GunmanOpts { health?: number; accuracy?: number; range?: number; hostile?: boolean; strafe?: number; tint?: number; foe?: Gunman | null; damageMul?: number; }

export interface Gunman extends Target, Fighter {
  position: THREE.Vector3; height: number;
  /** weapon in hand, the spot they hide at (never further than LEASH from where the mission put them) */
  held: HeldWeapon | null; cover: THREE.Vector3 | null; coverT: number; moveV: number; fireT: number; rag: RagdollHandle | null;
  yaw: number; health: number; maxHealth: number; anchor: THREE.Vector3; model: CharacterModel;
  accuracy: number; range: number; hostile: boolean; strafe: number; foe: Gunman | null; damageMul: number;
  cd: number; losT: number; sees: boolean; deadT: number; phase: number; hitFlash: number; onDeath?: (g: Gunman) => void;
}

const modelPool: CharacterModel[] = [];
const heldOf = new WeakMap<CharacterModel, HeldWeapon>();
const LEASH = 9;
/** every car a running mission / activity still owns (never auto-removed by another instance); releaseCar() takes it out */
const scripted = new WeakSet<Vehicle>();
/** true while the vehicle still has a physics body (removed vehicles must never be touched) */
export const present = (v: Vehicle | null | undefined): v is Vehicle => !!v && !(v as any).disposed;
const _v = new THREE.Vector3(), _w = new THREE.Vector3();
/** the street, or the floor of the room below ground they were put in */
const floorOf = (gm: Gunman) => (gm.anchor.y < -3 ? gm.anchor.y : groundY(gm.position.x, gm.position.z));

/**
 * Spawn helpers for scripted actors with guaranteed cleanup. Missions and Activities each own one Actors
 * instance; `clear()` removes everything it spawned (except the car the player is sitting in).
 */
export class Actors {
  cars: Vehicle[] = [];
  drivers = new Map<Vehicle, Driver>();
  gunmen: Gunman[] = [];
  props: { body: RAPIER.RigidBody | null; mesh: THREE.Object3D }[] = [];
  /** mission-owned planes / boats */
  craft: CraftKeeper;
  /** cars to remove once the player is far enough away that nobody sees them vanish */
  private lingering: Vehicle[] = [];
  /** the car of the run that just ended, when the player still sat in it: theirs to keep, but a retry takes it back */
  private kept: Vehicle | null = null;

  constructor(private game: Game, private targets: TargetRegistry) {
    if (COMBAT_V2) game.bus.on('shot', (e) => { if (e.byPlayer) for (const gm of this.gunmen) if (gm.alive && gm.hostile && passes(e.from, e.to, gm.position) < 2.6) suppress(game, gm, gm.crouched ? 1.4 : 0.5); });
    this.craft = new CraftKeeper(game);
    game.bus.on('explosion', (e) => {
      for (const gm of this.gunmen) {
        if (!gm.alive) continue;
        const d = gm.position.distanceTo(e.position);
        if (d < e.radius) gm.damage(220 * (1 - d / e.radius), _w.copy(gm.position).sub(e.position).normalize());
      }
    });
  }

  // ------------------------------------------------------------------ vehicles
  spawnCar(kind: string, s: Spot, o: CarOpts = {}): Vehicle {
    const g = this.game;
    const pos = new THREE.Vector3(s.x, (s.y ?? 0) + 0.9, s.z);
    // shove away any civilian parked exactly here
    for (const v of g.vehicles.filter((o) => (o.driver === null || g.traffic.drivers.has(o)) && (!scripted.has(o) || this.lingering.includes(o)) && o.position.distanceTo(pos) < 5.5 && !g.wanted.units.some((u) => u.car === o))) { const li = this.lingering.indexOf(v); if (li >= 0) this.lingering.splice(li, 1); g.traffic.release(v); g.removeVehicle(v); }
    this.clearOfPlayer(pos, s.yaw ?? 0);
    const v = g.spawnVehicle(kind, pos, s.yaw ?? 0, o.color);
    scripted.add(v);
    if (o.health) v.health = o.health;
    if (o.siren) v.siren = true;
    v.input.handbrake = !!o.parked && !o.drive;
    this.cars.push(v);
    if (o.drive) this.drive(v, o.drive);
    return v;
  }

  /**
   * Never spawn on top of the player or the car they sit in: slide the spot along its own heading to the first free
   * place. Sideways never, so a car meant for the kerb or the sidewalk edge does not end up in a driving lane.
   */
  private clearOfPlayer(pos: THREE.Vector3, yaw: number) {
    const g = this.game, p = g.player, at = p.vehicle ? p.vehicle.position : p.position;
    if (at.distanceTo(pos) > (p.vehicle ? 5.5 : 2.6)) return;
    const x = pos.x, y = pos.y, z = pos.z, rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const shape = new RAPIER.Cuboid(1, 0.4, 2.4);
    for (const d of [7, -7, 10, -10, 14, -14]) {
      _v.set(x + Math.sin(yaw) * d, y, z + Math.cos(yaw) * d);
      if (at.distanceTo(_v) < 6 || g.vehicles.some((o) => o.position.distanceTo(_v) < 6)) continue;
      let hit = false;
      g.world.intersectionsWithShape({ x: _v.x, y: _v.y + 0.1, z: _v.z }, rot, shape, () => { hit = true; return false; }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
      if (!hit) { pos.copy(_v); return; }
    }
  }

  /** A lane spot dMin..dMax from (x,z) with no vehicle / player within 9 m. */
  freeSpot(x: number, z: number, dMin: number, dMax: number): Spot {
    const g = this.game, pp = g.player.position;
    let s = laneNear(x, z, dMin, dMax);
    for (let i = 0; i < 12; i++) {
      const clear = Math.hypot(s.x - pp.x, s.z - pp.z) > 9 && !g.vehicles.some((v) => Math.hypot(v.position.x - s.x, v.position.z - s.z) < 9);
      if (clear) return s;
      s = laneNear(x, z, dMin, dMax);
    }
    return s;
  }

  drive(v: Vehicle, o: DriveOpts = {}): Driver {
    let d = this.drivers.get(v);
    if (!d) { d = new Driver(v); this.drivers.set(v, d); }
    d.goal = o.goal ?? null;
    d.cruise = o.cruise ?? 13;
    d.aggression = o.aggression ?? 0;
    if (o.lane) d.lane = o.lane;
    v.driver = 'ai';
    v.input.handbrake = false;
    this.game.traffic.release(v); // traffic's release() nulls driver; restore
    v.driver = 'ai';
    if (o.launch) { const f = v.forward(); v.body.setLinvel({ x: f.x * o.launch, y: 0, z: f.z * o.launch }, true); }
    return d;
  }

  stopDriving(v: Vehicle, brake = true) {
    this.drivers.delete(v);
    if (v.driver === 'ai') v.driver = null;
    v.input = { throttle: 0, steer: 0, handbrake: brake };
  }

  /** Hand a car back to the world: AI cars join traffic (despawn naturally), parked ones vanish when unseen. */
  releaseCar(v: Vehicle) {
    const i = this.cars.indexOf(v);
    if (i >= 0) this.cars.splice(i, 1);
    const d = this.drivers.get(v);
    this.drivers.delete(v);
    const g = this.game;
    scripted.delete(v); // from here on a normal car: the next mission may clear it off its parking spot
    if (v.driver === 'player') { this.kept = v; return; }
    if (d && !v.destroyed && g.vehicles.includes(v)) { d.goal = null; d.aggression = 0; d.cruise = 12; v.siren = false; g.traffic.drivers.set(v, d); return; }
    if (g.vehicles.includes(v)) this.lingering.push(v);
  }

  fixedUpdate(dt: number) {
    const g = this.game;
    for (const [v, d] of this.drivers) {
      if (v.destroyed || v.driver === 'player' || !g.vehicles.includes(v)) { this.drivers.delete(v); continue; }
      d.update(dt, g.vehicles);
      d.snapIfLost();
    }
  }

  /** Fixed wedge ramp (stunt prop): rises along the spot's heading. W wide, L long, H tall at the lip. */
  spawnRamp(s: Spot, W = 6, L = 9, H = 3.4) {
    const g = this.game, w = W / 2;
    const pts = [-w, 0, 0, w, 0, 0, -w, 0, L, w, 0, L, -w, H, L, w, H, L];
    const yaw = s.yaw ?? 0;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const body = g.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(s.x, s.y ?? 0.02, s.z).setRotation(q));
    const cd = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
    if (cd) g.world.createCollider(cd.setFriction(0.9), body);
    // mesh: slope + sides + back, hazard-striped
    const v = (i: number) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]];
    const tris = [[0, 4, 1], [1, 4, 5], [0, 2, 4], [1, 5, 3], [2, 3, 4], [3, 5, 4]];
    const pos: number[] = [], uv: number[] = [];
    for (const t of tris) for (const i of t) { pos.push(...v(i)); uv.push(pts[i * 3] / W + 0.5, pts[i * 3 + 2] / L); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const x = c.getContext('2d')!;
    x.fillStyle = '#ffcc00'; x.fillRect(0, 0, 64, 64); x.fillStyle = '#151515';
    for (let i = -64; i < 128; i += 22) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i + 11, 0); x.lineTo(i - 53, 64); x.lineTo(i - 64, 64); x.fill(); }
    const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(2, 3); tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.2, emissive: 0x332200, side: THREE.DoubleSide }));
    mesh.position.set(s.x, s.y ?? 0.02, s.z); mesh.quaternion.copy(q);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.noLod = true;
    g.gfx.scene.add(mesh);
    this.props.push({ body, mesh });
  }

  /** Box prop (stunt rigs, decks, rails, pillars): optional fixed collider, cleared with the run. */
  spawnBox(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw = 0, color = 0x4a4f57, collide = true, emissive = 0x000000) {
    const g = this.game;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    let body: RAPIER.RigidBody | null = null;
    if (collide) {
      body = g.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz).setRotation(q));
      g.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(1.0), body);
    }
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2), new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.25, emissive }));
    mesh.position.set(cx, cy, cz); mesh.quaternion.copy(q);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.noLod = true;
    g.gfx.scene.add(mesh);
    this.props.push({ body, mesh });
    return mesh;
  }

  private clearProps() {
    const g = this.game;
    for (const pr of this.props) {
      if (pr.body) g.world.removeRigidBody(pr.body);
      g.gfx.scene.remove(pr.mesh);
      const m = pr.mesh as THREE.Mesh;
      m.geometry?.dispose(); const mat = m.material as THREE.MeshStandardMaterial; mat?.map?.dispose(); mat?.dispose();
    }
    this.props.length = 0;
  }

  // ------------------------------------------------------------------ gunmen
  spawnGunman(x: number, z: number, o: GunmanOpts = {}, y?: number): Gunman {
    const g = this.game;
    let model = modelPool.pop();
    if (!model) {
      const ph = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1, 4, 8).translate(0, 0.85, 0), new THREE.MeshStandardMaterial({ color: 0x2a2a2a }));
      model = new CharacterModel((COMBAT_V2 ? MODELS.man : MODELS.soldier) ?? Object.values(MODELS)[0], ph);
      if (COMBAT_V2) heldOf.set(model, new HeldWeapon(model, ['smg']));
    }
    const held = heldOf.get(model) ?? null;
    if (COMBAT_V2) { // same colour code as before (friend / foe), worn as a jacket
      const look = randomLook('gang', false), c = o.tint ?? 0x5a2a2a;
      look.top = c; look.jacket = c; look.sleeves = 'long';
      model.applyLook(look);
      held?.setHidden(false); held?.show((o.range ?? 60) > 0 ? 'smg' : null);
    } else model.setTint(o.tint ?? 0x5a2a2a);
    model.object.visible = true;
    model.object.rotation.set(0, 0, 0);
    model.object.rotation.order = 'YXZ';
    const py = y ?? (Math.max(Math.abs(x), Math.abs(z)) < 505 ? groundY(x, z) : g.city.heightAt(x, z)); // outskirts: terrain height
    model.object.position.set(x, py, z);
    g.gfx.scene.add(model.object);
    model.play('idle', 0);
    const hp = o.health ?? 100;
    const self = this;
    const gm: Gunman = {
      position: new THREE.Vector3(x, py, z), radius: 0.42, height: 1.8, alive: true, yaw: Math.random() * 6, health: hp, maxHealth: hp,
      anchor: new THREE.Vector3(x, py, z), model, accuracy: o.accuracy ?? 0.35, range: o.range ?? 60, hostile: o.hostile ?? true,
      strafe: o.strafe ?? 2.5, foe: o.foe ?? null, damageMul: o.damageMul ?? 1, cd: 0.8 + Math.random() * 1.5, losT: 0, sees: false, deadT: 0,
      phase: Math.random() * 10, hitFlash: 0,
      ...fighterState(), held, cover: null, coverT: Math.random() * 1.5, moveV: 0, fireT: 0, rag: null,
      damage(amount: number, dir: THREE.Vector3) {
        if (!this.alive) return;
        this.health -= amount;
        this.hostile = true;
        this.hitFlash = 0.15;
        this.position.addScaledVector(_v.copy(dir).setY(0).normalize(), 0.12);
        (self.game as any).fx?.emit?.('bloodPuff', this.position.clone().setY(this.position.y + 1.2), { dir });
        if (this.health <= 0) self.kill(this, dir, amount);
        else if (COMBAT_V2) stagger(self.game, this);
      },
    };
    this.gunmen.push(gm);
    this.targets.add(gm);
    return gm;
  }

  private kill(gm: Gunman, dir?: THREE.Vector3, amount = 0) {
    gm.alive = false;
    gm.health = 0;
    gm.deadT = 0;
    this.targets.remove(gm);
    if (COMBAT_V2) {
      fireDirector(this.game).cancel(gm.turn);
      gm.held?.setHidden(true); gm.crouched = false;
      const dx = dir?.x ?? 0, dz = dir?.z ?? 0, dl = Math.hypot(dx, dz); // `dir` may be _w itself
      const v = dl > 0.01 ? _w.set(dx / dl, 0, dz / dl) : _w.set(-Math.sin(gm.yaw), 0, -Math.cos(gm.yaw));
      v.multiplyScalar(Math.min(12, 3 + amount * 0.06)).setY(Math.min(8, 2.5 + amount * 0.03));
      gm.rag = Ragdoll.launch(gm.model, gm.position, v, { hold: Infinity, remove: false });
      if (!gm.rag) gm.model.play('die', 0.05, true);
    }
    this.game.bus.emit('pedHit', { position: gm.position.clone(), killed: true, byVehicle: false });
    gm.onDeath?.(gm);
  }

  aliveGunmen(list: Gunman[] = this.gunmen) { let n = 0; for (const gm of list) if (gm.alive) n++; return n; }

  update(dt: number) {
    const g = this.game, p = g.player, pp = p.position, pv = p.vehicle;
    // remove lingering cars once out of sight range
    for (let i = this.lingering.length - 1; i >= 0; i--) {
      const v = this.lingering[i];
      if (!g.vehicles.includes(v)) { this.lingering.splice(i, 1); continue; }
      if (v.driver === 'player') { this.lingering.splice(i, 1); continue; }
      if (v.position.distanceTo(pp) > 140) { g.removeVehicle(v); this.lingering.splice(i, 1); }
    }
    for (let i = this.gunmen.length - 1; i >= 0; i--) {
      const gm = this.gunmen[i];
      if (!gm) continue; // an onDeath callback (run over, below) may despawn several gunmen mid-loop
      const o = gm.model.object;
      if (!gm.alive) {
        gm.deadT += dt;
        if (COMBAT_V2) { if (!gm.rag) gm.model.update(dt); if (gm.deadT > 20) this.disposeGunman(i); continue; }
        o.rotation.x = Math.max(-Math.PI / 2, -gm.deadT * 6);
        o.position.y = gm.position.y + Math.min(0.25, gm.deadT) * 0.6;
        if (gm.deadT > 20) this.disposeGunman(i);
        continue;
      }
      // run over by the player's car
      if (pv && Math.abs(pv.speed) > 5 && Math.abs(pv.position.y - gm.position.y - 0.8) < 1.8 && Math.hypot(pv.position.x - gm.position.x, pv.position.z - gm.position.z) < 2.0) {
        gm.damage(60 + Math.abs(pv.speed) * 8, pv.forward(_w));
        if (!gm.alive) continue;
      }
      const tgt = gm.foe && gm.foe.alive && !gm.hostile ? gm.foe.position : pp;
      const dx = tgt.x - gm.position.x, dz = tgt.z - gm.position.z, d = Math.hypot(dx, dz);
      const engaged = gm.hostile ? d < gm.range * 1.4 : !!(gm.foe && gm.foe.alive);
      let speed = 0;
      if (COMBAT_V2 && engaged) { this.fight(gm, tgt, tgt === pp, d, dt); continue; }
      if (engaged) {
        gm.yaw = Math.atan2(dx, dz);
        if (gm.strafe > 0 && gm.position.y < 1) {
          // strafe side to side around the anchor
          const side = Math.sin(g.time * 0.9 + gm.phase);
          const wx = gm.anchor.x + Math.cos(gm.yaw) * side * gm.strafe, wz = gm.anchor.z - Math.sin(gm.yaw) * side * gm.strafe;
          const mx = wx - gm.position.x, mz = wz - gm.position.z, ml = Math.hypot(mx, mz);
          if (ml > 0.1) { const st = Math.min(ml, 2.4 * dt); gm.position.x += (mx / ml) * st; gm.position.z += (mz / ml) * st; speed = st / Math.max(dt, 1e-4); }
          gm.position.y = floorOf(gm);
        }
        // line of sight, rate-limited
        gm.losT -= dt;
        if (gm.losT <= 0) { gm.losT = 0.25 + Math.random() * 0.1; gm.sees = d < gm.range && this.canSee(gm.position, tgt); }
        gm.cd -= dt;
        if (gm.sees && gm.cd <= 0 && !g.dead) { gm.cd = 0.55 + Math.random() * 0.9; this.fire(gm, tgt, d, tgt === pp); }
      } else {
        // idle sway
        gm.yaw += Math.sin(g.time * 0.3 + gm.phase) * dt * 0.4;
      }
      o.position.set(gm.position.x, gm.position.y, gm.position.z);
      o.rotation.y = gm.yaw;
      if (COMBAT_V2) { gm.hitFlash -= dt; gm.moveV = 0; if (gm.stunT > 0) gm.stunT -= dt; else gm.model.locomote(0); gm.model.update(dt); continue; }
      if (gm.hitFlash > 0) { gm.hitFlash -= dt; o.rotation.x = -0.25; } else o.rotation.x = 0;
      gm.model.locomote(speed);
      gm.model.update(dt);
    }
  }

  /**
   * A gunman in a fight: hides near the post the mission gave him, stands up to aim (a glint) and fire a burst when it is his turn,
   * reels when hit, swings when the player gets close. Rooftop and fixed posts (strafe 0) hold their ground.
   */
  private fight(gm: Gunman, tgt: THREE.Vector3, atPlayer: boolean, d: number, dt: number) {
    const g = this.game, o = gm.model.object, fd = fireDirector(g), burst = burstOf('smg');
    gm.hitFlash -= dt; gm.stunT -= dt; gm.supT -= dt; gm.fireT -= dt; gm.coverT -= dt;
    const face = Math.atan2(tgt.x - gm.position.x, tgt.z - gm.position.z), mobile = gm.strafe > 0 && gm.position.y < 1;
    gm.losT -= dt;
    if (gm.losT <= 0) { gm.losT = 0.2 + Math.random() * 0.1; gm.sees = d < gm.range && this.canSee(gm.position, tgt); }
    let speed = 0, gx = gm.position.x, gz = gm.position.z, act: 'wait' | 'aim' | 'shoot' = 'wait';
    if (gm.stunT > 0) gm.crouched = false;
    else if (atPlayer && brawl(g, gm, d, dt, 8 * gm.damageMul, 'beaten up')) { gm.crouched = false; gm.yaw = face; }
    else {
      if (mobile && gm.coverT <= 0 && gm.turn.st === 0) {
        gm.coverT = 5 + Math.random() * 5;
        const c = d > 7 && d < 70 ? findCover(g, gm.position, tgt, Math.max(5, d - 7), d + 6, fd.camped > 6 ? 0.8 * (gm.phase > 5 ? 1 : -1) : 0) : null;
        gm.cover = c && Math.hypot(c.x - gm.anchor.x, c.z - gm.anchor.z) < LEASH ? c : null;
      }
      const dc = gm.cover ? Math.hypot(gm.cover.x - gm.position.x, gm.cover.z - gm.position.z) : 99, inCover = dc <= 0.7;
      if (atPlayer) {
        if (gm.sees && gm.supT <= 0 && (inCover || !gm.cover || gm.turn.st !== 0)) act = fd.ask(gm.turn, gm.position.x + Math.sin(gm.yaw) * 0.55, gm.position.y + 1.42, gm.position.z + Math.cos(gm.yaw) * 0.55, burst);
        else if (gm.turn.st !== 0 && !gm.sees) fd.cancel(gm.turn, 0.5);
      } else { // gangs shooting at each other keep their own rhythm
        gm.cd -= dt;
        if (gm.sees && gm.cd <= 0 && !g.dead) { gm.cd = 0.55 + Math.random() * 0.9; act = 'shoot'; }
      }
      if (act !== 'wait') {
        gm.crouched = false; gm.yaw = face;
        if (act === 'shoot') {
          gm.fireT = 0.18; gm.model.play('shoot', 0.04, true); gm.model.setTimeScale(1.8);
          if (!atPlayer) this.fire(gm, tgt, d, false);
          else if (shootPlayer(g, gm, gm.held, d, 'smg', gm.accuracy / 0.32, _v, _w)) {
            if (g.player.vehicle) g.player.vehicle.health -= 1.1 * gm.damageMul;
            else g.hurtPlayer((1.6 + Math.random() * 1) * gm.damageMul, 'gunned down');
          }
        }
      } else if (gm.cover && !inCover) { gm.crouched = false; gx = gm.cover.x; gz = gm.cover.z; speed = 4.6; }
      else if (inCover || gm.supT > 0) { gm.crouched = true; gm.yaw = face; }
      else {
        gm.crouched = false; gm.yaw = face;
        if (mobile) { // no cover about: keep moving from side to side round the post
          const side = Math.sin(g.time * 0.9 + gm.phase);
          gx = gm.anchor.x + Math.cos(face) * side * gm.strafe; gz = gm.anchor.z - Math.sin(face) * side * gm.strafe; speed = 2.4;
        }
      }
    }
    let moved = 0;
    if (speed > 0) {
      const mx = gx - gm.position.x, mz = gz - gm.position.z, L = Math.hypot(mx, mz);
      if (L > 0.1) {
        if (speed > 3) { if (blockedStep(g, gm.position.x, gm.position.y, gm.position.z, mx / L, mz / L, Math.min(L, 1))) { gm.cover = null; speed = 0; } else gm.yaw = Math.atan2(mx, mz); }
        const st = Math.min(L, speed * dt);
        gm.position.x += (mx / L) * st; gm.position.z += (mz / L) * st; moved = st / Math.max(dt, 1e-4);
      }
      gm.position.y = floorOf(gm);
    }
    gm.height = gm.crouched ? 1.4 : 1.8;
    gm.moveV += (moved - gm.moveV) * Math.min(1, 10 * dt);
    o.position.copy(gm.position); o.rotation.y = gm.yaw; o.rotation.x = 0;
    if (gm.fireT <= 0) pose(gm, gm.moveV, gm.turn.st !== 0);
    gm.model.update(dt);
  }

  private canSee(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const o = _v.set(from.x, from.y + 1.55, from.z);
    const dir = _w.set(to.x - o.x, to.y + 1.0 - o.y, to.z - o.z);
    const len = dir.length();
    if (len < 4) return true;
    dir.multiplyScalar(1 / len);
    const hit = this.game.world.castRay(new RAPIER.Ray(o, dir), len - 1.5, true, undefined, undefined, undefined, undefined, (c) => { const b = c.parent(); return !b || b.isFixed(); });
    return !hit;
  }

  private fire(gm: Gunman, tgt: THREE.Vector3, d: number, atPlayer: boolean) {
    const g = this.game, p = g.player;
    const from = new THREE.Vector3(gm.position.x + Math.sin(gm.yaw) * 0.5, gm.position.y + 1.4, gm.position.z + Math.cos(gm.yaw) * 0.5);
    let acc = THREE.MathUtils.clamp(gm.accuracy - d * 0.0045, 0.05, 0.75);
    if (atPlayer) { if (p.vehicle) acc *= Math.abs(p.vehicle.speed) > 15 ? 0.5 : 0.85; else if (p.moveSpeed > 3) acc *= 0.65; }
    const hit = Math.random() < acc;
    const spread = hit ? 0.3 : 3.5;
    const to = new THREE.Vector3(tgt.x + (Math.random() - 0.5) * spread, tgt.y + 1.0 + (Math.random() - 0.5) * spread * 0.6, tgt.z + (Math.random() - 0.5) * spread);
    g.bus.emit('shot', { from, to, weapon: 'smg', byPlayer: false, hit });
    (g as any).fx?.emit?.('muzzle', from, { dir: to.clone().sub(from).normalize() });
    if (!hit) return;
    if (atPlayer) {
      if (p.vehicle) p.vehicle.health -= 2.0 * gm.damageMul;
      else g.hurtPlayer((5 + Math.random() * 4) * gm.damageMul, 'gunned down');
    } else if (gm.foe) { gm.foe.health -= 12; if (gm.foe.health <= 0 && gm.foe.alive) this.kill(gm.foe); }
  }

  despawnGunman(gm: Gunman) { const i = this.gunmen.indexOf(gm); if (i >= 0) this.disposeGunman(i); }

  private disposeGunman(i: number) {
    const gm = this.gunmen[i];
    this.gunmen.splice(i, 1);
    this.targets.remove(gm);
    fireDirector(this.game).cancel(gm.turn);
    if (gm.rag) { gm.rag.release(); gm.rag = null; }
    this.game.gfx.scene.remove(gm.model.object);
    gm.model.object.quaternion.identity();
    gm.model.object.rotation.set(0, 0, 0);
    if (modelPool.length < 16) modelPool.push(gm.model);
  }

  /** Remove everything this instance spawned. Cars near the player linger until unseen. */
  clear() {
    this.kept = null;
    for (let i = this.gunmen.length - 1; i >= 0; i--) this.disposeGunman(i);
    for (const v of [...this.cars]) this.releaseCar(v);
    this.cars.length = 0;
    this.drivers.clear();
    this.clearProps();
    this.craft.clear();
  }

  /** Hard removal (for retries): everything goes now, also the mission car the player is still sitting in (they step out). */
  purge() {
    const old = this.kept; this.kept = null;
    if (old && this.game.vehicles.includes(old)) {
      if (this.game.player.vehicle === old) { this.game.player.exit(); this.game.bus.emit('playerExitVehicle', { vehicle: old }); }
      this.game.traffic.release(old); this.game.removeVehicle(old);
    }
    for (let i = this.gunmen.length - 1; i >= 0; i--) this.disposeGunman(i);
    const g = this.game;
    for (const v of [...this.cars, ...this.lingering]) if (v.driver !== 'player' && g.vehicles.includes(v)) { g.traffic.release(v); g.removeVehicle(v); }
    this.cars.length = 0; this.lingering.length = 0;
    this.drivers.clear();
    this.clearProps();
    this.craft.clear();
  }
}
