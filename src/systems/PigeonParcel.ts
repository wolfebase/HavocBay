import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -246, CZ = 62;   // stall line: 14 m off the x=-246 road, 20 m off the z=82 road
const STALL_X = CX + 14, STALL_Z = CZ;
const NEAR = 300;
const RUN_TIME = 180;
const FLY_Y = 11;
const MAX_CRUMBS = 8;
const DROPS: [number, number][] = [[18, 18], [18, -18], [-18, 18], [-18, -18], [0, 34]];
const GUARD_A: [number, number] = [-254, 93];   // sidewalk patrol, 11 m off the z=82 road
const GUARD_B: [number, number] = [-220, 93];

const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Crumb { x: number; z: number; offLine: number }

export class PigeonParcel implements System {
  static anchor = { x: STALL_X, z: STALL_Z, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle;
  private crumbs: InstBatch;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };
  private bird = new THREE.Group();
  private wingL = new THREE.Group();
  private wingR = new THREE.Group();
  private parcelMesh!: THREE.Mesh;
  private birdGeos: THREE.BufferGeometry[] = [];
  private birdMats: THREE.Material[] = [];
  private bx = STALL_X; private by = 3.1; private bz = STALL_Z;
  private byaw = 0;
  private perchT = 0;
  private active = false;
  private dropIdx = 0;
  private delivered = 0;
  private timeLeft = 0;
  private crumbsList: Crumb[] = [];
  private crumbEaten = 0;
  private maxOffLine = 0;
  private wpIdx = 0;
  private exposed = false;
  private routeAcc = 0;
  private guard: CharacterModel | null = null;
  private gx = GUARD_A[0]; private gz = GUARD_A[1];
  private guardDir = 1;
  private loafers: CharacterModel[] = [];
  private flapT = 0;

  constructor(private game: Game) {
    (game as any).pigeonParcel = this;
    this.group.name = 'pigeon-parcel';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'PIGEON POST', color: 0xffb03a });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.3, z: STALL_Z, rotY: -Math.PI / 2, text: 'PIGEON', color: 0xffd23f });
    props.add(this.group, 'crates', { x: STALL_X - 3.2, z: STALL_Z + 3.4, rotY: 0.4, color: 0xb07a3a });
    props.add(this.group, 'lamp', { x: STALL_X + 2.5, z: STALL_Z + 3, color: 0xffd98a });
    props.add(this.group, 'bench', { x: STALL_X - 1, z: STALL_Z - 3.2, rotY: Math.PI / 2, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: STALL_X - 4.5, z: STALL_Z - 2.6, rotY: 0.2, color: 0x2f8f5b });
    this.buildBird();
    this.group.add(this.bird);
    this.ring = inst.add('ring', { x: STALL_X, y: 0.06, z: STALL_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.crumbs = inst.batch('orb', MAX_CRUMBS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28), color: 0xffd23f });
    this.crumbs.count = 0;
    this.makePeople();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildBird() {
    const bodyMat = mats.std({ color: 0x9aa3ad, roughness: 0.7 });
    const darkMat = mats.std({ color: 0x4a525c, roughness: 0.8 });
    const beakMat = mats.basic({ color: 0xff8c2e });
    const parcelMat = mats.unique({ color: 0xc98a3d, roughness: 0.85 });
    this.birdMats.push(parcelMat);
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => {
      this.birdGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z); mesh.scale.set(sx, sy, sz);
      mesh.castShadow = false;
      this.bird.add(mesh);
      return mesh;
    };
    add(new THREE.SphereGeometry(0.32, 10, 8), bodyMat, 0, 0, 0, 1.25, 0.9, 1.1);
    add(new THREE.SphereGeometry(0.19, 10, 8), bodyMat, 0, 0.22, 0.38);
    const beakGeo = new THREE.ConeGeometry(0.07, 0.28, 8);
    beakGeo.rotateX(Math.PI / 2);
    add(beakGeo, beakMat, 0, 0.2, 0.62);
    const tailGeo = new THREE.BoxGeometry(0.22, 0.04, 0.42);
    add(tailGeo, darkMat, 0, 0.08, -0.5);
    const wingGeo = new THREE.BoxGeometry(0.72, 0.04, 0.34);
    this.birdGeos.push(wingGeo);
    const wl = new THREE.Mesh(wingGeo, darkMat); wl.position.set(-0.38, 0.1, 0); wl.castShadow = false;
    const wr = new THREE.Mesh(wingGeo, darkMat); wr.position.set(0.38, 0.1, 0); wr.castShadow = false;
    this.wingL.add(wl); this.wingR.add(wr);
    this.wingL.position.set(-0.28, 0.14, 0); this.wingR.position.set(0.28, 0.14, 0);
    this.bird.add(this.wingL, this.wingR);
    this.parcelMesh = add(new THREE.BoxGeometry(0.3, 0.22, 0.24), parcelMat, 0, -0.32, 0.05);
    this.parcelMesh.visible = false;
    this.bird.userData.hero = true;
  }

  private makePeople() {
    const hasPeds = !!(gamePedestrians(this.game));
    const guard = new CharacterModel(MODELS.man);
    guard.applyLook(randomLook('worker', false, () => 0.31));
    guard.object.position.set(this.gx, 0, this.gz);
    guard.whenReady.then(() => guard.play('idle', 0)).catch(() => {});
    this.group.add(guard.object);
    this.guard = guard;
    if (hasPeds) return;
    const spots: [number, number, boolean][] = [[STALL_X - 2, STALL_Z + 4.5, true], [STALL_X + 2, STALL_Z - 4.5, false], [STALL_X - 5, STALL_Z - 4, true]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(spots[i][2] ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', spots[i][2], () => 0.17 + i * 0.19));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = i * 1.3;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.loafers.push(m);
    }
  }

  busy() { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  private dropPos(i: number): [number, number] { return [CX + DROPS[i][0], CZ + DROPS[i][1]]; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('PIGEON POST CLOSED', 'Open 09:00 to 17:00'); return; }
    this.active = true; this.dropIdx = 0; this.delivered = 0; this.timeLeft = RUN_TIME;
    this.crumbsList.length = 0; this.crumbEaten = 0; this.maxOffLine = 0; this.wpIdx = 0; this.routeAcc = 0;
    this.parcelMesh.visible = true;
    this.crumbs.count = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'pigeon-parcel', text: 'Deliver 5 parcels - drop crumbs to reroute the pigeon around the guard' });
    this.game.hud.toast('PIGEON PARCEL', '5 drops in 3 minutes - crumbs steer the bird');
    this.refreshCrumbs();
  }

  private stop(finished: boolean) {
    if (!this.active && !finished) return;
    this.active = false;
    this.crumbsList.length = 0;
    this.crumbs.count = 0;
    this.parcelMesh.visible = false;
    if (finished) this.game.bus.emit('mission', { kind: 'pass', id: 'pigeon-parcel' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'pigeon-parcel' });
    this.setHud('');
  }

  private placeCrumb() {
    if (!this.active || this.disposed) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Drop crumbs on foot'); return; }
    if (this.crumbsList.length >= MAX_CRUMBS) { this.game.hud.toast('CRUMB BAG FULL', 'The pigeon eats crumbs as it flies'); return; }
    const [dx, dz] = this.dropPos(this.dropIdx);
    const off = Math.abs((dx - STALL_X) * (p.z - STALL_Z) - (dz - STALL_Z) * (p.x - STALL_X)) / Math.max(1, Math.hypot(dx - STALL_X, dz - STALL_Z));
    this.crumbsList.push({ x: p.x, z: p.z, offLine: off });
    if (off > this.maxOffLine) this.maxOffLine = off;
    this.game.hud.toast('CRUMBS DOWN', off > 7 ? 'Off the direct line - the bird will reroute' : 'Near the direct line');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    this.refreshCrumbs();
  }

  private refreshCrumbs() {
    this.crumbs.count = this.crumbsList.length;
    for (let i = 0; i < this.crumbsList.length; i++) {
      _m.makeTranslation(this.crumbsList[i].x, 0.35, this.crumbsList[i].z);
      this.crumbs.setMatrixAt(i, _m);
      this.crumbs.setColorAt(i, _col.setHex(0xffd23f));
    }
  }

  private segDist(ax: number, az: number, bx: number, bz: number, px: number, pz: number): number {
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    let t = ((px - ax) * dx + (pz - az) * dz) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
  }

  private routeCheck() {
    if (!this.active) return;
    const [dx, dz] = this.dropPos(this.dropIdx);
    this.exposed = this.segDist(this.bx, this.bz, dx, dz, this.gx, this.gz) < 8;
  }

  private deliver() {
    const [dx, dz] = this.dropPos(this.dropIdx);
    const rerouted = this.crumbEaten > 0 && this.maxOffLine > 7;
    const pay = rerouted ? PAY.job : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: rerouted ? 'pigeon reroute delivery' : 'pigeon delivery' });
    this.game.hud.toast(rerouted ? 'REROUTED DELIVERY' : 'DELIVERED', `+${pay} dollars`);
    this.delivered++;
    this.dropIdx++;
    this.crumbEaten = 0; this.maxOffLine = 0;
    if (this.dropIdx >= DROPS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pigeon parcel gig' });
      this.game.hud.toast('GIG COMPLETE', `All 5 delivered - bonus +${PAY.gig} dollars`);
      this.stop(true);
      return;
    }
    this.game.hud.toast('NEXT DROP', `${this.delivered}/5 delivered`);
    this.refreshCrumbs();
  }

  private catchBird() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.crumbsList.length = 0; this.crumbs.count = 0;
    this.crumbEaten = 0; this.maxOffLine = 0;
    this.game.hud.toast('GUARD GOT THE PIGEON', '10 seconds lost - place crumbs wide of the guard');
    this.bx = STALL_X; this.by = FLY_Y; this.bz = STALL_Z;
  }

  private updateGuard(dt: number) {
    const dx = GUARD_B[0] - GUARD_A[0], dz = GUARD_B[1] - GUARD_A[1];
    const len = Math.hypot(dx, dz);
    let nx = this.gx + (dx / len) * this.guardDir * 2.4 * dt;
    let nz = this.gz + (dz / len) * this.guardDir * 2.4 * dt;
    if (nx > GUARD_B[0] + 0.5) { this.guardDir = -1; nx = GUARD_B[0]; }
    if (nx < GUARD_A[0] - 0.5) { this.guardDir = 1; nx = GUARD_A[0]; }
    this.gx = nx; this.gz = nz;
    const g = this.guard;
    if (!g) return;
    g.object.position.set(this.gx, 0, this.gz);
    g.object.rotation.y = this.guardDir > 0 ? Math.atan2(dx, dz) : Math.atan2(-dx, -dz);
    g.locomote(2.4);
    g.update(dt);
  }

  private stepBird(dt: number) {
    let tx: number, ty: number, tz: number, speed: number;
    if (this.active) {
      if (this.wpIdx < this.crumbsList.length) {
        const c = this.crumbsList[this.wpIdx];
        tx = c.x; ty = 1.2; tz = c.z; speed = 13;
        if (Math.hypot(tx - this.bx, tz - this.bz) < 1.6) {
          this.crumbsList.splice(this.wpIdx, 1);
          this.crumbEaten++;
          this.refreshCrumbs();
          this.game.hud.toast('CRUMB SNATCHED', 'The pigeon is off the direct line');
          return;
        }
      } else {
        const [dx, dz] = this.dropPos(this.dropIdx);
        tx = dx; ty = 1.1; tz = dz; speed = 15;
        if (Math.hypot(dx - this.bx, dz - this.bz) < 2.2 && this.by < 3) { this.deliver(); return; }
      }
    } else {
      tx = STALL_X; ty = 3.1; tz = STALL_Z; speed = 12;
      if (Math.hypot(tx - this.bx, tz - this.bz) < 1.2 && Math.abs(this.by - ty) < 0.4) {
        this.by = ty + Math.sin(this.perchT * 2) * 0.05;
        this.bird.rotation.set(0, this.byaw, 0);
        this.wingL.rotation.z = 0.15; this.wingR.rotation.z = -0.15;
        this.bird.position.set(this.bx, this.by, this.bz);
        return;
      }
    }
    const dx = tx - this.bx, dy = ty - this.by, dz = tz - this.bz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > 0.01) {
      const step = Math.min(dist, speed * dt);
      this.bx += (dx / dist) * step; this.by += (dy / dist) * step; this.bz += (dz / dist) * step;
      this.byaw = Math.atan2(dx, dz);
    }
    this.flapT += dt * 11;
    const flap = Math.sin(this.flapT) * 0.75;
    this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap;
    this.bird.position.set(this.bx, this.by, this.bz);
    this.bird.rotation.set(Math.max(-0.35, Math.min(0.35, -dy * 0.06)), this.byaw, 0);
    if (this.active && this.by < 4 && Math.hypot(this.bx - this.gx, this.bz - this.gz) < 3.5) this.catchBird();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.perchT += dt;
    const p = this.game.player.position;
    const pNear = Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 5;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `${this.delivered}/5 delivered`);
        this.stop(false);
      }
      this.routeAcc += dt;
      if (this.routeAcc >= 1) { this.routeAcc = 0; this.routeCheck(); }
      const [ddx, ddz] = this.dropPos(this.dropIdx);
      this.ring.set(ddx, 0.06, ddz, 2.6 + Math.sin(this.perchT * 4) * 0.3);
      this.ring.setColor(this.exposed ? 0xff5040 : 0xffd23f);
      this.ring.setVisible(true);
      this.blip.x = ddx; this.blip.z = ddz; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.setHud(`PIGEON PARCEL ${this.delivered}/5 - ${Math.ceil(this.timeLeft)}s - ${this.exposed && this.crumbEaten === 0 ? 'GUARD ON THE DIRECT LINE - drop crumbs wide!' : 'drop crumbs to reroute the bird'}`);
      if (!this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'pigeon-parcel-crumb', x: p.x, y: 1, z: p.z, r: 3, priority: 4,
          label: `Drop crumbs (${this.crumbsList.length}/${MAX_CRUMBS})`, act: () => this.placeCrumb(),
        });
      }
      if (pNear && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'pigeon-parcel-stop', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3,
          label: 'End the run', act: () => this.stop(false),
        });
      }
    } else {
      this.ring.set(STALL_X, 0.06, STALL_Z, 2.4);
      this.ring.setVisible(this.open());
      if (this.open()) {
        this.blip.x = STALL_X; this.blip.z = STALL_Z; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
      }
      if (pNear && !this.game.player.vehicle && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'pigeon-parcel-start', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3,
            label: `Start a pigeon run - 5 drops, ${PAY.job} dollars per reroute`, act: () => this.start(),
          });
          this.setHud('PIGEON POST - crumbs steer the bird around the guard');
        } else {
          this.setHud('');
        }
      } else if (!pNear) this.setHud('');
    }
    this.stepBird(Math.min(dt, 0.05));
    this.updateGuard(dt);
    if (dx * dx + dz * dz < 120 * 120) for (const l of this.loafers) l.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, delivered: this.delivered, drops: DROPS.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), crumbs: this.crumbsList.length, guard: [Math.round(this.gx), Math.round(this.gz)], bird: [Math.round(this.bx), Math.round(this.by), Math.round(this.bz)], exposed: this.exposed };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.crumbs.dispose();
    for (const g of this.birdGeos) g.dispose();
    for (const m of this.birdMats) m.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).pigeonParcel;
  }
}

function gamePedestrians(game: Game): unknown {
  const p = (game as any).pedestrians;
  return p && Array.isArray(p.peds) ? p : undefined;
}
