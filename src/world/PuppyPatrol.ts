/**
 * S1109 - Puppy Patrol. Sic the dog, catch the burglars.
 * At the dog post (61, 93), 09:00-21:00, on foot: start a 4-minute patrol.
 * 4 burglar peds appear in order, one blip at a time. Hold 1 s at each to
 * sic the dog: +PAY.petty, the dog chases for up to 15 s, then the burglar
 * drops a crate. Recover every crate to bank PAY.gig. A burglar who spots
 * you within 3 m flees and costs 10 s of patrol time. A crate recovered
 * while wanted pays +25%. Falls back to a merged procedural dog when no
 * DogCompanion system is loaded. One dog mesh, at most 4 peds, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 61, CZ = 93;
const OPEN = 9, CLOSE = 21;
const PATROL_SECS = 240;
const CHASE_SECS = 15;
const SPOT_DIST = 3;
const FLEE_COST = 10;
const CRATE_BASE = 20;
const NEAR = 350;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function dogGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
  const body = new THREE.SphereGeometry(0.28, 10, 8); body.scale(0.95, 0.85, 1.55); body.translate(0, 0.42, 0);
  add(body, 0xf2b04a);
  const head = new THREE.SphereGeometry(0.19, 10, 8); head.translate(0, 0.62, 0.42);
  add(head, 0xf2b04a);
  const snout = new THREE.BoxGeometry(0.14, 0.1, 0.18); snout.translate(0, 0.58, 0.62);
  add(snout, 0xd98a3a);
  const collar = new THREE.TorusGeometry(0.13, 0.035, 6, 12); collar.rotateX(Math.PI / 2); collar.translate(0, 0.58, 0.32);
  add(collar, 0xd83a3a);
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.07, 0.22, 6); ear.translate(s * 0.12, 0.82, 0.34);
    add(ear, 0x8a5a2a);
    const eye = new THREE.SphereGeometry(0.028, 6, 5); eye.translate(s * 0.08, 0.66, 0.56);
    add(eye, 0x111111);
    for (const zz of [0.22, -0.22]) {
      const leg = new THREE.CylinderGeometry(0.05, 0.045, 0.34, 6); leg.translate(s * 0.14, 0.17, zz);
      add(leg, 0xf2b04a);
    }
  }
  const tail = new THREE.CylinderGeometry(0.035, 0.05, 0.42, 6); tail.rotateX(-0.9); tail.translate(0, 0.58, -0.48);
  add(tail, 0xf2b04a);
  return mergeGeometries(parts, false)!;
}

function postGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
  const house = new THREE.BoxGeometry(1.6, 1.1, 1.4); house.translate(CX, 0.55, CZ);
  add(house, 0xb05a2a);
  const roof = new THREE.ConeGeometry(1.35, 0.7, 4); roof.rotateY(Math.PI / 4); roof.translate(CX, 1.45, CZ);
  add(roof, 0x7a3a1a);
  const sign = new THREE.BoxGeometry(2.4, 0.7, 0.12); sign.translate(CX, 2.4, CZ + 1.1);
  add(sign, 0xffd23f);
  const pole = new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6); pole.translate(CX, 1.1, CZ + 1.1);
  add(pole, 0x5a4632);
  const bone = new THREE.BoxGeometry(0.5, 0.12, 0.12); bone.translate(CX, 2.4, CZ + 1.2);
  add(bone, 0xffffff);
  return mergeGeometries(parts, false)!;
}

interface Burglar {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  homeX: number; homeZ: number;
  spotted: boolean;
  fleeT: number; fleeDx: number; fleeDz: number;
  state: 'wait' | 'chased' | 'caught' | 'gone';
}

export class PuppyPatrol implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private dog!: THREE.Mesh;
  private dogGeo: THREE.BufferGeometry | null = null;
  private postGeo: THREE.BufferGeometry | null = null;
  private postRing: InstHandle | null = null;
  private targetRing: InstHandle | null = null;
  private crateHandles: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a4a', size: 9 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private hasCompanion = false;

  private active = false;
  private timeLeft = 0;
  private index = 0;
  private burglars: Burglar[] = [];
  private chasing = false;
  private chaseT = 0;
  private dogX = CX + 1.5; private dogZ = CZ + 1;
  private dogYaw = 0; private dogPhase = 0;
  private crates = 0;
  private cratePending = false;
  private crateX = 0; private crateZ = 0;
  private idleWanderT = 0;

  constructor(private game: Game) {
    (game as any).puppyPatrol = this;
    this.group.name = 'puppy-patrol';
    this.game.gfx.scene.add(this.group);
    this.hasCompanion = !!this.game.feature('DogCompanion');
    this.postGeo = postGeometry();
    if (this.postGeo) {
      const post = new THREE.Mesh(this.postGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      post.castShadow = false; post.receiveShadow = true;
      post.matrixAutoUpdate = false; post.updateMatrix();
      this.group.add(post);
    }
    this.dogGeo = dogGeometry();
    if (this.dogGeo) {
      this.dog = new THREE.Mesh(this.dogGeo, mats.std({ vertexColors: true, roughness: 0.8 }));
      this.dog.castShadow = false;
      this.dog.userData.noBatch = true;
      this.group.add(this.dog);
      this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.group, scale: 0.7 });
    }
    this.postRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff5a4a, owner: this.group });
    this.targetRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN && h < CLOSE;
  }

  private startPatrol() {
    if (this.active || this.disposed) return;
    this.hasCompanion = !!this.game.feature('DogCompanion');
    this.active = true;
    this.timeLeft = PATROL_SECS;
    this.index = 0;
    this.crates = 0;
    this.chasing = false;
    this.cratePending = false;
    this.spawnBurglars();
    this.game.bus.emit('mission', { kind: 'start', id: 'puppy-patrol', text: 'Puppy Patrol - sic the dog on 4 burglars' });
    this.game.hud.toast('PUPPY PATROL', 'Sic the dog on 4 burglars in 4 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnBurglars() {
    for (const b of this.burglars) this.group.remove(b.model.object);
    this.burglars = [];
    const spots: [number, number][] = [[CX + 22, CZ + 14], [CX - 26, CZ + 8], [CX + 10, CZ - 28], [CX - 18, CZ - 24]];
    for (let i = 0; i < 4; i++) {
      const [x, z] = spots[i];
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.13 + i * 0.17));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.burglars.push({ model: m, x, z, yaw: Math.PI / 2, homeX: x, homeZ: z, spotted: false, fleeT: 0, fleeDx: 0, fleeDz: 0, state: 'wait' });
    }
  }

  private current(): Burglar | null {
    return this.active && this.index < this.burglars.length ? this.burglars[this.index] : null;
  }

  private sicDog() {
    const b = this.current();
    if (!b || this.chasing || this.cratePending) return;
    this.chasing = true;
    this.chaseT = CHASE_SECS;
    b.state = 'chased';
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sic the dog' });
    this.game.hud.toast('DOG SICCED!', `+${PAY.petty} dollars - watch the chase`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_medium_000.ogg', { volume: 0.6, position: new THREE.Vector3(b.x, 1, b.z) });
  }

  private dropCrate(b: Burglar) {
    this.chasing = false;
    b.state = 'caught';
    this.cratePending = true;
    this.crateX = b.x; this.crateZ = b.z;
    b.model.whenReady.then(() => b.model.play('idle', 0)).catch(() => {});
    const h = inst.add('box', { x: b.x, y: 0.35, z: b.z, scale: 0.8, color: 0xc98a3a, owner: this.group });
    this.crateHandles.push(h);
    if (this.targetRing) this.targetRing.set(b.x, 0.06, b.z, 2);
    this.game.hud.toast('CRATE DROPPED', 'Recover it before moving on');
  }

  private recoverCrate() {
    if (!this.cratePending) return;
    this.cratePending = false;
    this.crates++;
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(CRATE_BASE * 1.25) : CRATE_BASE;
    this.game.bus.emit('cash', { amount: pay, reason: 'crate recovered' });
    this.game.hud.toast('CRATE RECOVERED', wanted > 0 ? `+${pay} dollars - wanted bonus +25%` : `+${pay} dollars`);
    for (const h of this.crateHandles) h.remove();
    this.crateHandles = [];
    this.index++;
    if (this.index >= this.burglars.length) this.finish(true);
    else if (this.targetRing) this.targetRing.setVisible(false);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.chasing = false;
    this.cratePending = false;
    for (const h of this.crateHandles) h.remove();
    this.crateHandles = [];
    for (const b of this.burglars) this.group.remove(b.model.object);
    this.burglars = [];
    if (this.targetRing) this.targetRing.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'puppy patrol gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'puppy-patrol' });
      this.game.hud.toast('PATROL COMPLETE', `All crates recovered - +${PAY.gig} dollars gig payout`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'puppy-patrol' });
      this.game.hud.toast('PATROL FAILED', 'Out of time - the burglars got away');
    }
  }

  private moveBurglar(b: Burglar, dt: number, speed: number, dx: number, dz: number) {
    const len = Math.hypot(dx, dz) || 1;
    b.x += (dx / len) * speed * dt;
    b.z += (dz / len) * speed * dt;
    b.yaw = Math.atan2(dx, dz);
    b.model.object.position.set(b.x, 0, b.z);
    b.model.object.rotation.y = b.yaw;
    b.model.play('run', 0.1);
    b.model.update(dt);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near && (this.active || this.inHours());
    if (!near) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.inHours();

    if (!this.active) {
      if (open && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'puppy-patrol-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: 'Start Puppy Patrol - sic the dog on 4 burglars',
          act: () => this.startPatrol(),
        });
        this.setHud('PUPPY PATROL - 09:00 to 21:00 - start at the dog post');
      } else {
        this.setHud(open ? '' : 'Puppy Patrol - 09:00 to 21:00');
      }
      // Dog idles / follows the player loosely at the post.
      this.idleWanderT -= dt;
      if (this.idleWanderT <= 0) {
        this.idleWanderT = 2 + Math.random() * 2;
        const tx = CX + (Math.random() - 0.5) * 6, tz = CZ + (Math.random() - 0.5) * 6;
        this.dogYaw = Math.atan2(tx - this.dogX, tz - this.dogZ);
      }
      const step = 1.6 * dt;
      const ox = Math.sin(this.dogYaw) * step, oz = Math.cos(this.dogYaw) * step;
      if (Math.hypot(CX - (this.dogX + ox), CZ - (this.dogZ + oz)) < 5) { this.dogX += ox; this.dogZ += oz; this.dogPhase += dt * 8; }
      this.placeDog(dt);
      return;
    }

    // Patrol live.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }

    const b = this.current();
    // Spot check: un-sicced current burglar sees the player within 3 m.
    if (b && !this.chasing && !this.cratePending && !b.spotted && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < SPOT_DIST * SPOT_DIST) {
      b.spotted = true;
      b.fleeT = 6;
      b.fleeDx = b.x - p.x; b.fleeDz = b.z - p.z;
      this.timeLeft = Math.max(5, this.timeLeft - FLEE_COST);
      this.game.hud.toast('SPOTTED!', 'The burglar flees - 10 seconds lost');
    }
    // Blip only the current target.
    if (b && !this.cratePending) { this.blip.x = b.x; this.blip.z = b.z; this.game.frameBlips.push(this.blip); }
    else if (this.cratePending) { this.blip.x = this.crateX; this.blip.z = this.crateZ; this.game.frameBlips.push(this.blip); }

    for (const bg of this.burglars) {
      if (bg.state === 'gone') continue;
      if (bg === b && bg.fleeT > 0) {
        bg.fleeT -= dt;
        this.moveBurglar(bg, dt, 4.2, bg.fleeDx, bg.fleeDz);
      } else if (bg.state === 'chased' && this.chasing) {
        this.moveBurglar(bg, dt, 6.5, bg.x - this.dogX, bg.z - this.dogZ);
      } else if (bg.state === 'wait' && bg === b) {
        // Small wander around home.
        bg.model.object.position.set(bg.x, 0, bg.z);
        bg.model.object.rotation.y = bg.yaw;
        bg.model.update(dt);
      } else if (bg.state === 'caught') {
        bg.model.object.position.set(bg.x, 0, bg.z);
        bg.model.update(dt);
      }
    }

    if (this.chasing && b) {
      this.chaseT -= dt;
      const d = Math.hypot(b.x - this.dogX, b.z - this.dogZ);
      if (d < 1.3) {
        this.dogX = b.x; this.dogZ = b.z;
        this.dropCrate(b);
      } else {
        this.moveDogToward(b.x, b.z, dt, 9.5);
        if (this.chaseT <= 0) this.dropCrate(b);
      }
    } else if (b && !this.cratePending) {
      if (onFoot && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'puppy-patrol-sic', x: b.x, y: 1, z: b.z, r: 4, priority: 5, hold: 1,
          label: `Sic the dog on burglar ${this.index + 1} of 4 - +${PAY.petty} dollars`,
          act: () => this.sicDog(),
        });
      }
      if (this.targetRing) this.targetRing.set(b.x, 0.06, b.z, 2);
    } else if (this.cratePending && onFoot && (p.x - this.crateX) ** 2 + (p.z - this.crateZ) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'puppy-patrol-crate', x: this.crateX, y: 1, z: this.crateZ, r: 4, priority: 5,
        label: `Recover crate ${this.crates + 1} of 4${(this.game.wanted?.level ?? 0) > 0 ? ' - wanted bonus +25%' : ''}`,
        act: () => this.recoverCrate(),
      });
    }
    this.setHud(`PUPPY PATROL ${this.index + 1}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left${this.chasing ? ' - DOG CHASING!' : this.cratePending ? ' - recover the crate' : ' - sic the dog'}`);
    if (!this.chasing && !this.cratePending) this.placeDog(dt);
  }

  private moveDogToward(x: number, z: number, dt: number, speed: number) {
    const dx = x - this.dogX, dz = z - this.dogZ;
    const len = Math.hypot(dx, dz) || 1;
    this.dogYaw = Math.atan2(dx, dz);
    this.dogX += (dx / len) * speed * dt;
    this.dogZ += (dz / len) * speed * dt;
    this.dogPhase += dt * 14;
    this.placeDog(dt);
  }

  private placeDog(dt: number) {
    if (!this.dog) return;
    this.dog.position.set(this.dogX, Math.abs(Math.sin(this.dogPhase)) * 0.06, this.dogZ);
    this.dog.rotation.y = this.dogYaw;
    this.dog.scale.setScalar(this.hasCompanion ? 1 : 1);
    void dt;
  }

  debug() {
    return { active: this.active, visible: this.group.visible, index: this.index, crates: this.crates, hasCompanion: this.hasCompanion };
  }

  dispose() {
    this.disposed = true;
    this.realHerd?.dispose();
    this.active = false;
    for (const h of this.crateHandles) h.remove();
    this.crateHandles = [];
    this.postRing?.remove();
    this.targetRing?.remove();
    for (const b of this.burglars) this.group.remove(b.model.object);
    this.burglars = [];
    this.game.gfx.scene.remove(this.group);
    this.dogGeo?.dispose();
    this.postGeo?.dispose();
    this.hud?.remove();
    delete (this.game as any).puppyPatrol;
  }
}
