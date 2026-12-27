import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 660, CZ = 540;
const NEAR = 300;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c7, SAND = 0xe8d5a8;
const ROLL_CYCLE = 5, ROLL_LEN = 3, NEED = 6, ACT_R = 9;

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}

export class SunsetEastSandFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private setGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6b5e', size: 8, job: true };
  private ring!: ReturnType<typeof inst.add>;
  private lampMat: THREE.MeshStandardMaterial;
  private lampHead!: THREE.Mesh;
  private director: CharacterModel;
  private car: Vehicle | null = null;
  private live = false;
  private joined = false;
  private rolling = false;
  private elapsed = 0;
  private duration = 75;
  private takes = 0;
  private rollAcc = 0;
  private nextStart = 0;
  private lastRolling = false;

  constructor(private game: Game) {
    (game as any).sunsetEastSandFilmShoot = this;
    this.group.name = 'sunset-east-sand-film-shoot';
    this.setGroup.name = 'sunset-east-film-set';
    this.setGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.setGroup);
    this.nextStart = game.time + 10;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 9, color: SAND, owner: this.group });
    this.lampMat = mats.unique({ color: 0xffe9b0, emissive: CORAL, emissiveIntensity: 0.6, roughness: 0.4 });
    this.build();
    this.director = new CharacterModel(MODELS.man);
    this.director.applyLook(randomLook('business', false, () => 0.45));
    this.director.object.position.set(CX + 4, 0, CZ + 3);
    this.director.object.rotation.y = Math.PI;
    this.director.object.visible = false;
    this.director.whenReady.then(() => { if (!this.disposed) this.director.play('idle', 0); }).catch(() => {});
    this.group.add(this.director.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(0.74, 0.48, 0.48, CX - 4, 1.55, CZ - 1, 0x2b2f36));
    parts.push(box(0.2, 0.2, 0.2, CX - 3.55, 1.55, CZ - 1, CORAL));
    const lens = new THREE.CylinderGeometry(0.11, 0.11, 0.45, 10).toNonIndexed();
    lens.rotateZ(Math.PI / 2);
    lens.translate(CX - 3.35, 1.55, CZ - 1);
    parts.push(paint(lens, TURQ));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      const leg = new THREE.CylinderGeometry(0.05, 0.05, 1.6, 6).toNonIndexed();
      leg.rotateZ(Math.cos(a) * 0.42);
      leg.rotateX(-Math.sin(a) * 0.42);
      leg.translate(CX - 4, 0.8, CZ - 1);
      parts.push(paint(leg, 0x4a5058));
      parts.push(box(0.12, 0.06, 0.12, CX - 4 + Math.cos(a) * 0.62, 0.03, CZ - 1 + Math.sin(a) * 0.62, SAND));
    }
    parts.push(box(0.5, 0.34, 0.4, CX - 4, 1.18, CZ - 1, 0x8a6a4a));
    parts.push(box(14, 0.18, 0.3, CX, 1.05, CZ + 1, 0x9aa3ab));
    for (let i = 0; i < 5; i++) {
      const x = CX - 6 + i * 3;
      parts.push(box(0.16, 1.05, 0.16, x, 0.52, CZ + 1, 0x6b7278));
      parts.push(box(0.4, 0.12, 0.4, x, 1.18, CZ + 1, i % 2 ? CORAL : TURQ));
    }
    const board = new THREE.BoxGeometry(1.9, 0.1, 0.55).toNonIndexed();
    board.rotateZ(0.18);
    board.translate(CX + 2.4, 0.12, CZ + 1.6);
    parts.push(paint(board, TURQ));
    parts.push(box(0.9, 0.5, 0.08, CX + 2.4, 0.3, CZ + 1.6, SAND, 0.3));
    parts.push(box(0.9, 0.12, 0.08, CX + 2.4, 0.57, CZ + 1.6, CORAL, 0.3));
    parts.push(cyl(0.08, 0.9, CX - 7.5, 0.45, CZ - 1.5, 0x8a5a3a));
    parts.push(box(0.6, 0.4, 0.12, CX - 7.5, 1.05, CZ - 1.5, CORAL, 0.4));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.setGroup.add(mesh);
    }
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 4.2, 8), mats.std({ color: 0x555c63, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX + 6, 2.1, CZ - 2);
    pole.castShadow = false;
    this.setGroup.add(pole);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.45, 0.35), this.lampMat);
    this.lampHead.position.set(CX + 6, 4.35, CZ - 2);
    this.lampHead.rotation.y = Math.PI / 2;
    this.lampHead.castShadow = false;
    this.setGroup.add(this.lampHead);
    props.add(this.setGroup, 'lamp', { x: CX - 8.5, z: CZ + 2.5 });
    props.add(this.setGroup, 'floodlight', { x: CX + 8, z: CZ + 2.5, rotY: -0.5, color: TURQ });
    props.add(this.setGroup, 'stall', { x: CX - 2, z: CZ + 2.5, rotY: 0.3, text: 'SHOOT', color: TURQ });
    props.add(this.group, 'neon', { x: CX - 7, y: 3.4, z: CZ - 2, rotY: Math.PI, text: 'SHOOT', color: CORAL });
  }

  private spawnCar() {
    this.removeCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(662, 0.9, CZ + 8), Math.PI / 2, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true; this.joined = false; this.rolling = false; this.lastRolling = false;
    this.elapsed = 0; this.takes = 0; this.rollAcc = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.nextStart = this.game.time + 360;
    this.setGroup.visible = true;
    this.director.object.visible = true;
    this.spawnCar();
    this.ring.setColor(SAND);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-east-sand-film-shoot', text: 'Act only while the camera rolls - 6 clean takes' });
    this.game.hud.toast('FILM SHOOT', 'Join, then act only while the camera rolls');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false; this.rolling = false; this.joined = false;
    this.setGroup.visible = false;
    this.director.object.visible = false;
    this.removeCar();
    if (this.lampMat.emissiveIntensity !== 0.6) this.lampMat.emissiveIntensity = 0.6;
    this.ring.setColor(SAND);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset east film shoot' });
      this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-east-sand-film-shoot' });
    } else {
      this.game.hud.toast('SHOOT OVER', '6 clean takes needed');
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-east-sand-film-shoot' });
    }
    this.setHud('');
  }

  private act() {
    if (!this.live) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('JOINED THE SHOOT', 'Act on the roll, never between takes');
      return;
    }
    if (this.rolling) {
      this.takes++;
      this.game.hud.toast('CLEAN TAKE', `${this.takes}/${NEED} on the roll`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.takes >= NEED) this.end(true);
    } else {
      this.elapsed += 10;
      this.game.hud.toast('BETWEEN TAKES', 'Lost 10 seconds - wait for the roll');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.elapsed >= this.duration) this.end(false);
    }
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 12 && h < 20 && this.game.time >= this.nextStart) this.start();
      if (this.lampMat.emissiveIntensity !== 0.6) this.lampMat.emissiveIntensity = 0.6;
      this.setHud('');
      return;
    }
    this.elapsed += dt;
    this.rollAcc += dt;
    while (this.rollAcc >= 0.1) {
      this.rollAcc -= 0.1;
      this.rolling = (this.elapsed % ROLL_CYCLE) < ROLL_LEN;
    }
    if (this.rolling !== this.lastRolling) {
      this.lastRolling = this.rolling;
      this.ring.setColor(this.rolling ? CORAL : SAND);
      this.director.whenReady.then(() => { if (!this.disposed && this.live) this.director.play(this.rolling ? 'dance' : 'idle', 0); }).catch(() => {});
    }
    this.lampMat.emissiveIntensity = this.rolling ? 2.2 : 0.35;
    if (this.elapsed >= this.duration) { this.end(false); return; }
    this.setHud(`FILM SHOOT ${this.takes}/${NEED} - ${Math.ceil(this.duration - this.elapsed)}s - ${this.rolling ? 'ROLLING: ACT NOW' : 'between takes'}`);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < ACT_R * ACT_R) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-sand-film-act', x: CX, y: 1, z: CZ, r: ACT_R, priority: 3,
        label: !this.joined ? 'Join the shoot' : this.rolling ? 'Act on the roll!' : 'Between takes - wait',
        act: () => this.act(),
      });
    }
    this.director.update(dt);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, rolling: this.rolling, joined: this.joined, takes: this.takes, car: !!this.car, duration: this.duration, elapsed: Math.round(this.elapsed) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.setGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetEastSandFilmShoot;
  }
}
