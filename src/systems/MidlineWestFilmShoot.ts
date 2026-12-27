import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -94, CZ = 94;
const STREET_X = -82;
const LANE_X = STREET_X - 3.4; // -85.4, west lane of the street, lanes stay free of the set
const NEAR = 300;
const CYCLE = 14, PAN_T = 11; // 11 s pan, then 3 s between shots
const PAN_HALF = 0.7, FRAME_COS = 0.929; // cos(0.38 rad)
const BASE_YAW = -Math.PI / 2; // rig faces west, onto the pavement

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class MidlineWestFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private pivot = new THREE.Group();
  private rigMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private ped: CharacterModel;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private remaining = 0;
  private takes = 0;
  private bonusPaid = false;
  private secondPass = false;
  private idleT = 0;
  private nextDelay = 20; // first shoot soon after boot, then every 5 real minutes
  private checkAcc = 0;
  private inFrame = false;
  private car: Vehicle | null = null;
  private carAge = 0;

  constructor(private game: Game) {
    (game as any).midlineWestFilmShoot = this;
    this.group.name = 'midline-west-film-shoot';
    game.gfx.scene.add(this.group);
    this.buildSet();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0xffb03a, owner: this.group });
    this.ring.setVisible(false);
    this.ped = new CharacterModel(MODELS['man'] ?? MODELS['woman']);
    this.ped.applyLook(randomLook('worker', false, () => 0.47));
    this.ped.object.position.set(CX - 2, 0, CZ - 3);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildSet() {
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ + 3, rotY: -Math.PI / 2, text: 'FILM', color: 0xffb03a });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ + 12, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 3, z: CZ + 7, rotY: -Math.PI / 2, color: 0xffb03a });
    const parts: THREE.BufferGeometry[] = [];
    const leg = (x: number, rz: number, rx: number) => {
      const g = new THREE.CylinderGeometry(0.05, 0.05, 1.6, 6);
      g.rotateZ(rz); g.rotateX(rx);
      g.translate(x, 0.72, 0);
      parts.push(tint(g.toNonIndexed(), 0x22262c));
    };
    leg(0, 0.35, 0); leg(-0.28, -0.35, 0); leg(0.14, 0, 0.35);
    parts.push(tint(new THREE.BoxGeometry(0.55, 0.45, 0.4).translate(0, 1.55, 0).toNonIndexed(), 0x39424a));
    parts.push(tint(new THREE.BoxGeometry(0.62, 0.5, 1.05).translate(0, 1.55, 0.45).toNonIndexed(), 0x14181d));
    const lens = new THREE.CylinderGeometry(0.16, 0.19, 0.4, 12).rotateX(Math.PI / 2);
    lens.translate(0, 1.55, 1.1);
    parts.push(tint(lens.toNonIndexed(), 0xffb03a));
    parts.push(tint(new THREE.BoxGeometry(0.45, 0.04, 0.08).translate(0, 1.82, 0.4).toNonIndexed(), 0xffb03a));
    parts.push(tint(new THREE.BoxGeometry(0.5, 0.3, 0.06).translate(-0.55, 1.5, 0.2).toNonIndexed(), 0x111111));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.rigMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      this.rigMesh.castShadow = false; this.rigMesh.receiveShadow = true;
      this.pivot.add(this.rigMesh);
    }
    this.pivot.position.set(CX, 0, CZ);
    this.pivot.rotation.y = BASE_YAW;
    this.group.add(this.pivot);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.elapsed = 0;
    this.remaining = 60 + Math.floor(Math.random() * 31);
    this.takes = 0;
    this.bonusPaid = false;
    this.secondPass = false;
    this.inFrame = false;
    this.ring.setVisible(true);
    this.spawnPass();
    this.game.hud.toast('FILM CREW ON THE WEST PAVEMENT', 'Stay in frame on the pan - hold to work');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.removeCar();
    this.ring.setVisible(false);
    this.pivot.rotation.y = BASE_YAW;
    this.setHud('');
    this.nextDelay = 300;
    this.idleT = 0;
  }

  private spawnPass() {
    if (this.car) this.removeCar();
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(LANE_X, 0.9, CZ - 35), 0, 0xffb03a);
    this.car.input = { throttle: 1, steer: 0, handbrake: false };
    this.carAge = 0;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private computeInFrame(): boolean {
    if (!this.live || this.game.dead || this.game.player.vehicle) return false;
    const cycle = this.elapsed % CYCLE;
    if (cycle >= PAN_T) return false; // between shots: the camera is resetting
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ;
    const dist = Math.hypot(dx, dz);
    if (dist < 3 || dist > 26) return false;
    const yaw = this.pivot.rotation.y;
    return (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / dist > FRAME_COS;
  }

  private take() {
    if (!this.live) return;
    if (this.computeInFrame()) {
      this.takes++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'midline west film take' });
      this.game.hud.toast(`TAKE ${this.takes}/6 IN FRAME`, `+${PAY.petty} dollars`);
      if (this.takes >= 6 && !this.bonusPaid) {
        this.bonusPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'midline west film six takes' });
        this.game.hud.toast('SIX GOOD TAKES', `+${PAY.job} dollars bonus`);
      }
    } else {
      this.remaining = Math.max(0, this.remaining - 10);
      this.game.hud.toast('PAN AWAY', 'Camera was not on you -10s left');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camDx = cam.x - CX, camDz = cam.z - CZ;
    this.group.visible = camDx * camDx + camDz * camDz <= NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (camDx * camDx + camDz * camDz < 120 * 120) this.ped.update(d);
    if (!this.live) {
      this.idleT += d;
      if (this.idleT >= this.nextDelay) this.start();
      this.setHud('');
      return;
    }
    this.elapsed += d;
    this.remaining -= d;
    if (this.remaining <= 0) {
      this.game.hud.toast('WRAP', `${this.takes} good takes this shoot`);
      this.stop();
      return;
    }
    const cycle = this.elapsed % CYCLE;
    if (cycle < PAN_T) this.pivot.rotation.y = BASE_YAW + Math.sin(this.elapsed * 0.5) * PAN_HALF;
    else this.pivot.rotation.y += (BASE_YAW - this.pivot.rotation.y) * Math.min(1, d * 4);
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.inFrame = this.computeInFrame(); }
    if (this.elapsed >= 35 && !this.secondPass) { this.secondPass = true; this.spawnPass(); }
    if (this.car) {
      this.carAge += d;
      if (this.car.destroyed || this.car.position.z > CZ + 40 || this.carAge > 30) this.removeCar();
      else if (!this.car.destroyed) this.car.input.throttle = 1;
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearRig = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196;
    if (nearRig && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'midline-west-film-take', x: CX, y: 1, z: CZ, r: 14, priority: 6, hold: 1,
        label: this.inFrame ? `Work the take - IN FRAME, +${PAY.petty} dollars` : `Work the take - camera away, -10s`,
        act: () => this.take(),
      });
    }
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600;
    this.setHud(pNear ? `FILM ${this.takes}/6 takes - ${this.inFrame ? 'IN FRAME' : 'camera away'} - ${Math.ceil(this.remaining)}s left` : '');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, takes: this.takes, inFrame: this.inFrame, remaining: Math.ceil(this.remaining) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.group.traverse((o) => { if (o === this.rigMesh) (o as THREE.Mesh).geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).midlineWestFilmShoot;
  }
}
