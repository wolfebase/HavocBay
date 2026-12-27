import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Input } from '../core/Input';
import type { Vehicle } from './Vehicle';
import { leadFrom } from '../physics/FrameLead';
import { CharacterModel, MODELS, LOOKS, type Look } from './CharacterModel';
import { HeldWeapon, makeMeleeProp } from './HeldWeapons';
import { Ragdoll, type RagdollHandle } from './Ragdoll';
import { seatPose, seatRise } from './VisibleDrivers';
import { Outfits } from './Outfits';
import { leadBy } from './CharacterBirth';
import { IS_MOBILE } from '../core/Tier';
import { COMBAT_V2 } from '../ai/FireDirector';

/** On-foot character: kinematic capsule driven by Rapier's character controller. */
export class Player {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  ctrl: RAPIER.KinematicCharacterController;
  mesh = new THREE.Group();
  position = new THREE.Vector3();
  velocity = new THREE.Vector3();
  facing = 0;
  grounded = false;
  vehicle: Vehicle | null = null;
  health = 100;
  armor = 0;
  cash = 500;
  /** horizontal speed, for animation */
  moveSpeed = 0;
  /** stream show only: walking pace in m/s, 0 = the normal one */
  stroll = 0;
  private limbs: THREE.Object3D[] = [];
  private walkPhase = 0;
  private model: CharacterModel;
  private placeholder = new THREE.Group(); private late = 0;
  private airTime = 0;
  private game: any = null;
  held: HeldWeapon;
  /** set every frame by Weapons while the aim button is held */
  aimHold = false;
  /** crouched (toggle C, handled in Weapons): lower profile, slower, tighter spread; exposed again while aiming (peek) */
  crouch = false;
  /** height above the feet enemies aim at */
  get targetY() { return this.crouch && !this.aimHold ? 0.55 : 1.0; }
  private squash = 1;
  // ---- combat roll: jump while moving in a fight (aiming, or shot at / swung at in the last seconds) dives instead of hopping
  private rollT = 0; private rollCd = 0; private rollX = 0; private rollZ = 0; private dangerT = 0; private spaceWas = false; private rollAnim = false;
  /** true while a roll keeps bullets and fists off the player */
  get rolling() { return this.rollT > 0.12; }
  /** somebody is fighting the player: the next seconds a jump on the move is a roll */
  danger(seconds = 2.5) { this.dangerT = Math.max(this.dangerT, seconds); }
  /** seconds the aim pose stays up (1.2 after firing) */
  aimTimer = 0;
  private shootT = 0;
  private punchT = 0;
  private hitT = 0;
  private lastHealth = 100;
  private rag: RagdollHandle | null = null;
  private pendingDeath: string | null = null;
  private push = new THREE.Vector3();
  private seatQ = new THREE.Quaternion();
  private seatP = new THREE.Vector3();
  private wasSeated = false;
  static readonly HALF_H = 0.55;
  static readonly RADIUS = 0.34;

  constructor(private world: RAPIER.World, scene: THREE.Scene, spawn: THREE.Vector3) {
    const cy = Player.HALF_H + Player.RADIUS;
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.x, spawn.y + cy, spawn.z));
    // membership 0x0001 so ragdolls (filter 0xfffe) never collide with the player capsule
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(Player.HALF_H, Player.RADIUS).setFriction(0).setCollisionGroups(0x0001ffff), this.body);
    this.ctrl = world.createCharacterController(0.04);
    this.ctrl.enableAutostep(0.45, 0.2, true);
    this.ctrl.enableSnapToGround(0.4);
    this.ctrl.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.ctrl.setApplyImpulsesToDynamicBodies(true);
    this.ctrl.setCharacterMass(80);
    this.position.copy(spawn);
    this.buildPlaceholder();
    // Civilian: Quaternius Universal Base Characters male (faces +Z natively, 1.81 m) in a jacket / tee / jeans look, with the shared
    // Universal Animation Library clips. Placeholder shows until loaded.
    this.model = new CharacterModel(MODELS.man); this.model.first = true; leadBy(this.model.whenReady); this.placeholder.visible = false;
    this.model.applyLook(Outfits.look(Outfits.load())); this.model.lodFixed = 0;
    this.model.object.visible = false;
    this.mesh.add(this.model.object);
    this.held = new HeldWeapon(this.model);
    this.held.addProp('bat', makeMeleeProp('bat'));
    this.held.addProp('knife', makeMeleeProp('knife'));
    this.model.whenReady.then(() => { this.model.object.visible = true; this.placeholder.visible = false; this.model.play('idle', 0); }).catch((e) => console.error('player model failed', e));
    scene.add(this.mesh);
  }

  /** Simple articulated figure; replaced by a skinned GLB when characters load. */
  private buildPlaceholder() {
    const skin = new THREE.MeshStandardMaterial({ color: 0xc98f6b, roughness: 0.7 });
    const jacket = new THREE.MeshStandardMaterial({ color: 0x1c1f26, roughness: 0.55 });
    const jeans = new THREE.MeshStandardMaterial({ color: 0x2b3a55, roughness: 0.8 });
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.23, 0.42, 4, 10), jacket);
    torso.position.y = 1.18;
    torso.scale.set(1.15, 1, 0.75);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 12), skin);
    head.position.y = 1.68;
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.158, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), new THREE.MeshStandardMaterial({ color: 0x1a1410, roughness: 0.9 }));
    hair.position.y = 1.7;
    this.placeholder.add(torso, head, hair);
    this.mesh.add(this.placeholder);
    const limb = (x: number, y: number, len: number, r: number, mat: THREE.Material) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, 0);
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 8), mat);
      m.position.y = -len / 2 - r * 0.5;
      pivot.add(m);
      this.placeholder.add(pivot);
      this.limbs.push(pivot);
    };
    limb(-0.12, 0.9, 0.62, 0.085, jeans);
    limb(0.12, 0.9, 0.62, 0.085, jeans);
    limb(-0.33, 1.45, 0.5, 0.065, jacket);
    limb(0.33, 1.45, 0.5, 0.065, jacket);
    this.mesh.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  }

  /** camYaw: camera heading so movement is camera-relative. */
  fixedUpdate(dt: number, input: Input, camYaw: number) {
    if (this.vehicle) { this.rollT = 0; return; }
    if (this.frozen) { this.velocity.set(0, 0, 0); this.moveSpeed = 0; return; }
    const stick = input.stickX !== 0 || input.stickY !== 0; // a thumb walks any direction, keys only eight
    const ix = stick ? input.stickX : input.axis('KeyA', 'KeyD'), iz = stick ? input.stickY : input.axis('KeyS', 'KeyW');
    const aimPose = this.aimTimer > 0 && this.held.shown !== null && this.held.shown !== 'fists';
    if (this.crouch && (input.down('ShiftLeft') || this.vehicle)) this.crouch = false;
    const sprint = input.down('ShiftLeft') && !this.aimHold;
    const space = input.down('Space'), tapped = space && !this.spaceWas;
    this.spaceWas = space;
    this.rollCd -= dt; this.dangerT -= dt;
    if (this.rollT > 0) {
      this.rollT -= dt;
      const k = this.rollT > 0.15 ? 8.4 : 4.5;
      this.velocity.x = this.rollX * k; this.velocity.z = this.rollZ * k;
      this.velocity.y = this.grounded ? -2 : this.velocity.y - 24 * dt;
      this.step(dt);
      return;
    }
    const maxSp = this.stroll > 0 ? this.stroll : this.crouch ? 1.8 : sprint ? 8.2 : this.aimHold ? 3.0 : 3.6;
    const wish = new THREE.Vector3(ix, 0, -iz);
    if (wish.lengthSq() > 0) {
      wish.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), camYaw);
      const targetYaw = Math.atan2(wish.x, wish.z);
      let d = targetYaw - this.facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      if (!aimPose) this.facing += d * Math.min(1, 12 * dt);
    }
    if (aimPose) {
      // upper body / whole body faces the camera heading (camera looks along yaw+PI) while aiming or just after firing
      const d = Math.atan2(Math.sin(camYaw + Math.PI - this.facing), Math.cos(camYaw + Math.PI - this.facing));
      this.facing += d * Math.min(1, 18 * dt);
    }
    if (COMBAT_V2 && tapped && this.grounded && this.rollCd <= 0 && wish.lengthSq() > 0 && !sprint && (this.aimHold || this.dangerT > 0)) {
      this.rollT = 0.55; this.rollCd = 0.95; this.rollX = wish.x; this.rollZ = wish.z; this.crouch = false;
      this.facing = Math.atan2(wish.x, wish.z);
      if (this.model.ready && this.model.has('roll')) { this.rollAnim = true; this.model.play('roll', 0.06, true); this.model.setTimeScale(2.5); }
      return;
    }
    const accel = this.grounded ? 14 : 4;
    this.velocity.x += (wish.x * maxSp - this.velocity.x) * Math.min(1, accel * dt);
    this.velocity.z += (wish.z * maxSp - this.velocity.z) * Math.min(1, accel * dt);
    this.velocity.y -= 24 * dt;
    if (this.grounded) {
      this.velocity.y = Math.max(this.velocity.y, -2);
      if (input.down('Space') && !this.crouch) { this.velocity.y = 7.2; this.grounded = false; }
    }
    this.step(dt);
  }

  /** move the capsule by the current velocity */
  private step(dt: number) {
    const move = { x: this.velocity.x * dt, y: this.velocity.y * dt, z: this.velocity.z * dt };
    this.ctrl.computeColliderMovement(this.collider, move, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const c = this.ctrl.computedMovement();
    this.grounded = this.ctrl.computedGrounded();
    const t = this.body.translation();
    this.body.setNextKinematicTranslation({ x: t.x + c.x, y: t.y + c.y, z: t.z + c.z });
    if (Math.abs(c.y) < 1e-4 && this.velocity.y > 0) this.velocity.y = 0;
    this.moveSpeed = Math.hypot(c.x, c.z) / dt;
  }

  /** Called by Weapons: hooks the bus (death / damage direction) once the game exists. */
  link(game: any) {
    this.game = game;
    game.bus.on('playerDied', (e: { cause: string }) => { this.pendingDeath = e.cause; });
    game.bus.on('shot', (e: any) => { if (!e.byPlayer && e.hit && e.to.distanceToSquared(this.position) < 9) this.danger(), this.push.copy(this.position).sub(e.from).setY(0).normalize().multiplyScalar(3); });
    game.bus.on('explosion', (e: any) => {
      const d = this.position.distanceTo(e.position);
      if (d < e.radius * 1.5) this.push.copy(this.position).sub(e.position).setY(0).normalize().multiplyScalar(5 + 12 * (1 - d / (e.radius * 1.5))).setY(5 + 4 * (1 - d / (e.radius * 1.5)));
    });
  }

  /** true while a UI (wardrobe) owns the character: no movement input, model stays idle */
  frozen = false;

  /** Dress the on-foot model (safe before the GLB loads: queued as pending look). */
  applyLook(look: Look) { this.model.applyLook(look); }

  /** Wear one of the Outfits (free, test hook; the Wardrobe handles buying) and persist it. Accessories reset to the outfit's defaults. */
  setOutfit(id: string): boolean {
    const o = Outfits.outfit(id);
    if (!o) return false;
    const st = Outfits.load();
    st.outfit = id; st.head = st.eyes = st.face = undefined;
    if (!st.owned.includes(id)) st.owned.push(id);
    Outfits.save(st);
    this.applyLook(Outfits.look(st));
    return true;
  }
  /** boot, behind the loading screen: the player's own body, then (desktop) the shared body of the women. Never longer than ms. */
  async firstBodies(ms = 8000) {
    const t = performance.now(), end = (p: Promise<unknown>, most: number) => Promise.race([p.catch(() => 0), new Promise((r) => setTimeout(r, Math.max(0, most)))]);
    await end(this.model.whenReady, ms);
    if (!IS_MOBILE && this.model.ready) await end(new CharacterModel(MODELS.woman).whenReady, Math.min(1500, ms - (performance.now() - t)));
  }
  /** the player's model (read access for UI: dance, look, lod) */
  get character(): CharacterModel { return this.model; }

  setHeld(key: string | null) { this.held.show(key); }
  /** world position of the held weapon's muzzle (false when nothing is in hand) */
  muzzleWorld(out: THREE.Vector3): boolean { return !this.vehicle && this.held.muzzleWorld(out); }
  get ragdolling() { return !!this.rag; }

  notifyFired() {
    const fresh = this.shootT <= 0;
    this.aimTimer = 1.2; this.shootT = 0.22;
    this.reloadT = 0;
    if (fresh && this.model.ready && this.hitT <= 0 && this.punchT <= 0 && this.rollT <= 0) this.model.play('shoot', 0.04, true);
  }
  notifyPunch(heavy = false) {
    this.punchT = heavy ? 0.55 : 0.45;
    if (!this.model.ready) return;
    this.model.play(heavy ? 'cross' : 'punch', 0.06, true);
    if (heavy) this.model.setTimeScale(1.5);
  }
  private reloadT = 0;
  notifyReload(seconds: number) {
    if (!COMBAT_V2 || !this.model.ready || !this.model.has('reload') || this.vehicle) return;
    this.reloadT = seconds;
    this.model.play('reload', 0.12, true);
    this.model.setTimeScale(this.model.clipDuration('reload') / Math.max(0.4, seconds));
  }
  notifyHit() { this.danger(); if (this.hitT > 0 || this.rollT > 0 || this.punchT > 0 || this.shootT > 0) return; this.hitT = 0.32; if (this.model.ready) this.model.play('hit', 0.05, true); }

  private startRagdoll(cause: string) {
    if (this.rag || this.vehicle || !this.model.ready) return;
    if (cause === 'busted') { this.model.play('idle', 0.2); return; }
    const vel = this.velocity.clone().multiplyScalar(0.8).add(this.push);
    if (vel.y < 1.5) vel.y = 1.5;
    this.rag = Ragdoll.launch(this.model, this.position, vel, { hold: Infinity, restoreTo: this.mesh, remove: false, yaw: Math.hypot(vel.x, vel.z) > 0.8 ? undefined : this.facing });
    this.held.setHidden(true);
  }

  update(dt: number) {
    const g = this.game;
    leadFrom((g as any)?.acc ?? 0); // the physics steps of this frame are done: from here on cars show where they are now
    // ---- death / ragdoll bookkeeping
    if (this.pendingDeath !== null) { const c = this.pendingDeath; this.pendingDeath = null; this.startRagdoll(c); }
    if (this.rag && (!g || !g.dead)) { this.rag.release(); this.rag = null; this.held.setHidden(false); this.push.set(0, 0, 0); this.lastHealth = this.health; }
    if (this.vehicle) { this.updateSeated(dt); return; }
    if (this.wasSeated) { this.wasSeated = false; this.mesh.rotation.set(0, this.facing, 0); this.model.play('idle', 0); this.held.setHidden(false); }
    this.mesh.visible = true;
    const t = this.body.translation();
    this.position.set(t.x, t.y - Player.HALF_H - Player.RADIUS, t.z);
    this.mesh.position.copy(this.position);
    if (this.rag) { this.model.object.visible = true; return; } // Ragdoll system animates the detached model
    this.mesh.rotation.y = this.facing;
    // ---- timers + damage flinch
    this.aimTimer = Math.max(this.aimHold ? 0.25 : 0, this.aimTimer - dt);
    this.shootT -= dt; this.punchT -= dt; this.hitT -= dt;
    if (this.health < this.lastHealth - 0.5 && this.health > 0) this.notifyHit();
    this.lastHealth = this.health;
    const crouchClip = COMBAT_V2 && this.model.has('crouch');
    this.reloadT -= dt;
    if (this.rollT <= 0) this.rollAnim = false;
    this.squash += ((this.crouch && !crouchClip ? 0.8 : 1) - this.squash) * Math.min(1, 12 * dt);
    this.model.object.scale.y = this.squash;
    if (this.model.ready) {
      this.airTime = this.grounded ? 0 : this.airTime + dt;
      const armed = this.held.shown !== null && this.held.shown !== 'fists';
      if (this.rollAnim) { /* the roll owns the pose */ }
      else if (this.reloadT > 0 && this.moveSpeed < 0.6 && !this.crouch && this.hitT <= 0 && this.punchT <= 0) { /* reloading */ }
      else if (this.punchT > 0 || this.hitT > 0 || this.shootT > 0) { /* one-shot overlay owns the pose */ }
      else if (this.airTime > 0.15 && (this.model.has('fall') || this.model.has('jump'))) this.model.play(this.velocity.y > 0 ? 'jump' : 'fall', 0.12);
      else if (this.aimTimer > 0 && armed && this.moveSpeed < 0.5 && !(crouchClip && this.crouch && !this.aimHold)) this.model.play('aim', 0.12);
      else if (crouchClip && this.crouch && !this.aimHold) this.model.sneak(this.moveSpeed);
      else this.model.locomote(this.moveSpeed, 0.18);
      this.model.update(dt);
      return;
    }
    // No body yet: draw none for 2 s, only then the stand-in with its procedural walk cycle.
    if ((this.late += dt) > 2) this.placeholder.visible = true;
    this.walkPhase += dt * (4 + this.moveSpeed * 1.5);
    const amp = Math.min(1, this.moveSpeed / 4) * (this.grounded ? 0.75 : 0.25);
    const s = Math.sin(this.walkPhase) * amp;
    this.limbs[0].rotation.x = s;
    this.limbs[1].rotation.x = -s;
    this.limbs[2].rotation.x = -s * 0.9;
    this.limbs[3].rotation.x = s * 0.9;
  }

  /** The player's own model, seated at the wheel while driving. */
  private updateSeated(dt: number) {
    const v = this.vehicle!;
    this.position.copy(v.position);
    if (!this.model.ready || !seatPose(v, this.seatP, this.seatQ)) { this.mesh.visible = false; return; }
    const got = !this.wasSeated; this.wasSeated = true;
    this.mesh.visible = true;
    this.mesh.position.copy(this.seatP);
    this.mesh.quaternion.copy(this.seatQ);
    this.held.setHidden(true);
    this.model.seat(seatRise(v)); this.model.play('drive', got ? 0 : 0.15); // at once: a slow blend stood in the seat, through floor and roof
    this.model.update(dt);
  }

  enter(v: Vehicle) {
    this.vehicle = v;
    v.driver = 'player';
    this.body.setEnabled(false);
  }

  exit() {
    const v = this.vehicle;
    if (!v) return;
    const left = new THREE.Vector3(1, 0, 0).applyQuaternion(v.quaternion).multiplyScalar(v.spec.hx + 0.9);
    const p = v.position.clone().add(left);
    this.body.setEnabled(true);
    this.body.setTranslation({ x: p.x, y: Math.max(p.y, 0.3) + Player.HALF_H + Player.RADIUS + 0.1, z: p.z }, true);
    this.velocity.set(0, 0, 0);
    this.facing = v.yaw;
    this.mesh.rotation.set(0, this.facing, 0);
    v.driver = null;
    v.input = { throttle: 0, steer: 0, handbrake: true };
    this.vehicle = null;
  }

  teleport(p: THREE.Vector3) {
    this.body.setTranslation({ x: p.x, y: p.y + Player.HALF_H + Player.RADIUS + 0.05, z: p.z }, true);
    this.velocity.set(0, 0, 0);
  }
}
