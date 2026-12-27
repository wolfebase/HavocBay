import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -94, CZ = 30;
const NEAR = 300;
const RING_R = 2.8;
const CLEAN_TO_PAY = 6;
const RUN_TIME = 150;
const GLANCE = 3.4; // seconds the head stays on the perch
const AWAY = 2.6; // seconds the head scans elsewhere
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  _c.setHex(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = tint(geo, hex);
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return g;
}
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class CrownPigeonPostDrop implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private catches = 0;
  private headYaw = 1.0;
  private headTarget = 1.0;
  private phaseT = 0;
  private glancing = false;
  private collectedThisGlance = false;
  private ringBright = false;
  private letterFall = -1; // -1 hidden, >=0 falling progress
  private letter: THREE.Mesh;
  private headPivot = new THREE.Group();
  private lampMat: THREE.MeshStandardMaterial;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private carAcc = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).crownPigeonPostDrop = this;
    this.group.name = 'crown-pigeon-post-drop';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0xffe9a8, emissive: 0xffd23f, emissiveIntensity: 0.8, roughness: 0.4 });
    this.buildPost();
    this.buildPigeon();
    this.letter = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.24), mats.basic({ color: 0xffd23f }));
    this.letter.castShadow = false; this.letter.visible = false;
    this.myGeos.push(this.letter.geometry as THREE.BufferGeometry);
    this.group.add(this.letter);
    props.add(this.group, 'neon', { x: CX + 0.55, y: 2.0, z: CZ, rotY: Math.PI / 2, text: 'POST', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 3.5, z: CZ + 3.5 });
    props.add(this.group, 'floodlight', { x: CX + 3.5, z: CZ - 3.5, rotY: Math.PI });
    props.add(this.group, 'stall', { x: -96.5, z: CZ + 6, rotY: Math.PI / 2, text: 'POST', color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: -91.5, z: CZ - 4, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'barrier', { x: -96, z: CZ + 5, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX + 1.6, y: 0.05, z: CZ, scale: RING_R, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.makePed();
    this.spawnCar();
  }

  private buildPost() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.15, 0.35, 2.3), 0x7d7f78, CX, 0.18, CZ)); // plinth
    parts.push(part(new THREE.BoxGeometry(0.55, 2.6, 1.7), 0x9aa08f, CX, 1.45, CZ)); // stone front, facing +x to the street
    parts.push(part(new THREE.BoxGeometry(0.75, 0.16, 2.0), 0x5c5f55, CX, 2.82, CZ)); // cap
    parts.push(part(new THREE.BoxGeometry(0.1, 0.12, 1.85), 0xc9a227, CX + 0.3, 2.42, CZ)); // gold trim
    parts.push(part(new THREE.BoxGeometry(0.08, 0.5, 1.0), 0xc9a227, CX + 0.31, 1.7, CZ)); // gold plate
    parts.push(part(new THREE.BoxGeometry(0.08, 0.5, 0.12), 0x6b4a2e, CX + 0.3, 1.7, CZ - 0.55));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.5, 0.12), 0x6b4a2e, CX + 0.3, 1.7, CZ + 0.55));
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 1.9, 8), 0x6b4a2e, CX, 2.98, CZ, Math.PI / 2)); // perch rail along z
    parts.push(part(new THREE.BoxGeometry(0.12, 0.3, 0.12), 0x4a4e55, CX, 2.82, CZ - 0.8));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.3, 0.12), 0x4a4e55, CX, 2.82, CZ + 0.8));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.lampMat);
    lamp.position.set(CX + 0.35, 2.82, CZ);
    lamp.castShadow = false;
    this.myGeos.push(lamp.geometry as THREE.BufferGeometry);
    this.group.add(lamp);
  }

  private buildPigeon() {
    const grey = mats.std({ color: 0x7d8aa0, roughness: 0.9 });
    const gold = mats.basic({ color: 0xffd23f });
    const pigeon = new THREE.Group();
    pigeon.position.set(CX, 3.05, CZ - 0.35);
    pigeon.rotation.y = Math.PI / 2; // faces the street (+x); head yaw 0 = onto the perch
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), grey);
    body.scale.set(1, 0.8, 1.5); body.castShadow = false;
    this.myGeos.push(body.geometry as THREE.BufferGeometry);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.015, 0.18), grey);
    tail.position.set(0, 0.02, -0.22); tail.rotation.x = 0.35; tail.castShadow = false;
    this.myGeos.push(tail.geometry as THREE.BufferGeometry);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), grey);
    head.castShadow = false;
    this.myGeos.push(head.geometry as THREE.BufferGeometry);
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.025, 0.09, 6).rotateX(Math.PI / 2), gold);
    beak.position.set(0, -0.01, 0.11); beak.castShadow = false;
    this.myGeos.push(beak.geometry as THREE.BufferGeometry);
    this.headPivot.add(head, beak);
    this.headPivot.position.set(0, 0.09, 0.2);
    pigeon.add(body, tail, this.headPivot);
    this.group.add(pigeon);
  }

  private makePed() {
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.37));
    this.ped.object.position.set(CX + 2.3, 0, CZ + 2.3);
    this.ped.object.rotation.y = Math.PI * 0.75;
    this.ped.whenReady.then(() => { if (!this.disposed) this.ped?.play('idle', 0); }).catch(() => {});
    this.group.add(this.ped.object);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-88.5, 0.9, CZ + 8), Math.PI / 2, 0xb8c4cc);
    this.car.input.handbrake = true;
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.left = RUN_TIME;
    this.catches = 0;
    this.letterFall = -1;
    this.letter.visible = false;
    this.game.hud.toast('PIGEON POST', 'Collect only while the head is on the perch');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() {
    this.live = false;
    this.left = 0;
    this.letterFall = -1;
    this.letter.visible = false;
    this.setHud('');
  }

  busy() { return this.live; }

  private collect() {
    if (!this.live) return;
    if (!this.glancing || Math.abs(wrap(this.headYaw)) > 0.35) {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('TURNED AWAY', 'Head is off the perch - 10 seconds lost');
      return;
    }
    if (this.collectedThisGlance) { this.game.hud.toast('WAIT', 'That post is taken - wait for the next glance'); return; }
    this.collectedThisGlance = true;
    this.letterFall = -1;
    this.letter.visible = false;
    this.catches++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pigeon post glance' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.catches >= CLEAN_TO_PAY) {
      this.live = false;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pigeon post six clean' });
      this.game.hud.toast('POSTMASTER', `Six clean posts - +${PAY.job} dollars bonus`);
      this.setHud('');
      return;
    }
    this.game.hud.toast('POST COLLECTED', `${this.catches} of ${CLEAN_TO_PAY} - +${PAY.petty} dollars`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(d);
    this.carAcc += d;
    if (this.carAcc >= 1) { this.carAcc = 0; if (!this.car || this.car.destroyed) this.spawnCar(); }
    // The head is the post: scan away, then turn onto the perch. Always runs, so the glance comes every few seconds.
    this.phaseT += d;
    if (this.phaseT >= (this.glancing ? GLANCE : AWAY)) {
      this.phaseT = 0;
      this.glancing = !this.glancing;
      this.headTarget = this.glancing ? 0 : (Math.random() < 0.5 ? -1.05 : 1.05);
      this.collectedThisGlance = false;
      if (this.glancing && this.live) { this.letterFall = 0; this.letter.visible = true; }
      if (!this.glancing && this.letterFall >= 0) { this.letterFall = -1; this.letter.visible = false; }
    }
    const off = wrap(this.headTarget - this.headYaw);
    this.headYaw += off * Math.min(1, d * 6);
    this.headPivot.rotation.y = this.headYaw;
    const facing = this.glancing && Math.abs(wrap(this.headYaw)) < 0.35;
    if (facing !== this.ringBright) { this.ringBright = facing; this.ring.setColor(facing ? 0xffe27a : 0x8a7a3a); }
    this.lampMat.emissiveIntensity = facing ? 1.7 + Math.sin(this.game.time * 6) * 0.5 : 0.7;
    if (this.letterFall >= 0) {
      this.letterFall += d * 1.8;
      if (this.letterFall >= 1) { this.letterFall = 1; this.letter.position.set(CX + 1.6, 0.15, CZ); }
      else this.letter.position.set(CX + 1.6, 3.05 - this.letterFall * 2.9, CZ);
    }
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.live) {
      if (nearPlayer) (this.game as any).interact?.offer({
        id: 'crown-pigeon-post-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start the Pigeon Post - ${RUN_TIME} seconds`,
        act: () => this.start(),
      });
      this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) {
      this.stop();
      if (this.catches > 0) this.game.hud.toast('POST CLOSED', `${this.catches} of ${CLEAN_TO_PAY} posts collected`);
      return;
    }
    this.game.frameBlips.push(this.blip);
    if (nearPlayer) (this.game as any).interact?.offer({
      id: 'crown-pigeon-post-collect', x: CX, y: 1, z: CZ, r: 6, priority: 4,
      label: facing ? (this.collectedThisGlance ? 'Post taken - wait for the next glance' : `Collect the post - +${PAY.petty} dollars`) : 'Collect - head turned away (-10s)',
      act: () => this.collect(),
    });
    this.setHud(`Posts ${this.catches}/${CLEAN_TO_PAY} - ${Math.ceil(this.left)}s - ${facing ? 'head on perch' : 'head away'}`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, left: Math.ceil(this.left), glancing: this.glancing, headYaw: this.headYaw, anchor: { x: CX, z: CZ, r: 40 } };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).crownPigeonPostDrop;
  }
}
