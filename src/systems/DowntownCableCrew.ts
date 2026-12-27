import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 70, CZ = 235, TRACK_Z = 235.5;
const X0 = 64, X1 = 71, WINCH_X = 62.5;
const NEAR = 300;
const SHOOT_LEN = 120, PULLS_NEEDED = 6;

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = tinted(new THREE.BoxGeometry(w, h, d), hex);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], roughness: number, metalness: number): THREE.Mesh {
  const geo = mergeGeometries(parts, false)!;
  parts.forEach((g) => g.dispose());
  const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness, metalness }));
  m.castShadow = false; m.receiveShadow = true;
  m.matrixAutoUpdate = false; m.updateMatrix();
  return m;
}

export class DowntownCableCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private shoot = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private parked: Vehicle[] = [];
  private peds: CharacterModel[] = [];
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private pulls = 0;
  private carX = X0 + 2;
  private dir = 1;
  private phase = 0;
  private taut = false;
  private checkAcc = 0;
  private car: THREE.Mesh | null = null;
  private cable: THREE.Mesh | null = null;
  private cableMat: THREE.MeshStandardMaterial | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private hudTaut = true;
  private hudShown = false;
  private shownPulls = -1;
  private shownSecs = -1;

  constructor(private game: Game) {
    (game as any).downtownCableCrew = this;
    this.group.name = 'downtown-cable-crew';
    this.shoot.name = 'downtown-cable-shoot';
    this.group.add(this.shoot);
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: 233.6, text: 'CABLE', color: 0xffb020 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.group });
    this.buildFront();
    this.buildCar();
    this.buildCable();
    this.shoot.visible = false;
    this.buildShootProps();
    this.buildPeds();
    this.spawnParkedCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    for (const dz of [-0.55, 0.55]) p.push(part(0x9aa4ae, X1 - X0 + 4, 0.18, 0.14, (X0 + X1) / 2, 0.42, TRACK_Z + dz));
    for (let x = X0 - 1.5; x <= X1 + 1.5; x += 2) p.push(part(0x6b4a2f, 0.3, 0.3, 1.5, x, 0.22, TRACK_Z));
    for (const px of [X0 - 1.5, X1 + 1.5]) {
      p.push(part(0x4a5058, 0.28, 2.6, 0.28, px, 1.3, TRACK_Z - 1.15));
      p.push(part(0x4a5058, 0.28, 2.6, 0.28, px, 1.3, TRACK_Z + 1.15));
      p.push(part(0x3d434b, 0.3, 0.22, 2.8, px, 2.62, TRACK_Z));
      p.push(part(0xffb020, 0.34, 0.12, 2.8, px, 2.48, TRACK_Z));
    }
    p.push(part(0x5a616a, 1.5, 0.9, 1.5, WINCH_X, 0.45, TRACK_Z));
    p.push(part(0x9aa4ae, 1.1, 0.3, 1.1, WINCH_X, 1.05, TRACK_Z));
    p.push(part(0xffb020, 1.2, 0.14, 1.2, WINCH_X, 1.25, TRACK_Z));
    p.push(part(0x2f6f8f, 0.7, 1.0, 0.7, WINCH_X, 2.1, TRACK_Z));
    p.push(part(0x9fd8ff, 0.55, 0.5, 0.55, WINCH_X, 2.15, TRACK_Z));
    p.push(part(0x4a5058, 0.22, 1.6, 0.22, WINCH_X - 0.5, 1.3, TRACK_Z - 1.0));
    p.push(part(0x4a5058, 0.22, 1.6, 0.22, WINCH_X + 0.5, 1.3, TRACK_Z + 1.0));
    p.push(part(0x4a5058, 1.3, 0.2, 0.2, WINCH_X, 2.6, TRACK_Z));
    this.group.add(merged(p, 0.55, 0.55));
    this.lampMat = mats.unique({ color: 0x2a1c00, emissive: 0xffb020, emissiveIntensity: 0.4, roughness: 0.4, metalness: 0.3 });
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.28), this.lampMat);
    this.lampMesh.position.set(WINCH_X, 2.78, TRACK_Z);
    this.geos.push(this.lampMesh.geometry);
    this.group.add(this.lampMesh);
  }

  private buildCar() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(0xe33f2e, 3.4, 0.5, 1.7, 0, 0.55, 0));
    p.push(part(0xfff2d0, 3.0, 0.9, 1.5, 0, 1.2, 0));
    p.push(part(0x9fd8ff, 2.6, 0.55, 1.55, 0, 1.65, 0));
    p.push(part(0xe33f2e, 3.2, 0.35, 1.6, 0, 2.05, 0));
    p.push(part(0xffb020, 2.8, 0.12, 1.62, 0, 1.92, 0));
    p.push(part(0x4a5058, 0.3, 0.55, 1.4, 0, 2.35, 0));
    for (const wx of [-1.25, 1.25]) for (const wz of [-0.85, 0.85]) p.push(part(0x222222, 0.45, 0.45, 0.45, wx, 0.35, wz));
    this.car = merged(p, 0.5, 0.35);
    this.car.matrixAutoUpdate = true;
    this.car.position.set(this.carX, 0.15, TRACK_Z);
    this.car.visible = false;
    this.shoot.add(this.car);
  }

  private buildCable() {
    this.cableMat = mats.unique({ color: 0x222222, roughness: 0.45, metalness: 0.8 });
    this.cable = new THREE.Mesh(new THREE.BoxGeometry(1, 0.06, 0.06), this.cableMat);
    this.geos.push(this.cable.geometry);
    this.cable.visible = false;
    this.shoot.add(this.cable);
  }

  private buildShootProps() {
    props.add(this.shoot, 'lamp', { x: WINCH_X - 1, z: 233.8, color: 0xffd27a });
    props.add(this.shoot, 'floodlight', { x: X1 - 2, z: 233.8, color: 0x35e0ff });
    props.add(this.shoot, 'cones', { x: 68, z: 233.9, color: 0xff6a1a });
    props.add(this.shoot, 'crates', { x: 71.2, z: 233.6, color: 0x9a6a3a });
    props.add(this.shoot, 'barrier', { x: 63.2, z: 233.9, rotY: 0.15, color: 0xffb020 });
  }

  private buildPeds() {
    const cam = new CharacterModel(MODELS.man);
    cam.applyLook(randomLook('worker', false, () => 0.31));
    cam.object.position.set(69, 0, 233.2);
    cam.object.rotation.y = Math.PI;
    cam.whenReady.then(() => cam.play('idle', 0)).catch(() => {});
    const rig = new CharacterModel(MODELS.woman);
    rig.applyLook(randomLook('worker', true, () => 0.57));
    rig.object.position.set(WINCH_X + 0.8, 0, 233.4);
    rig.object.rotation.y = Math.PI * 0.85;
    rig.whenReady.then(() => rig.play('idle', 0)).catch(() => {});
    this.peds = [cam, rig];
    this.shoot.add(cam.object, rig.object);
  }

  private spawnParkedCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : null;
    if (!kind) return;
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(70, 0.9, 232.2), Math.PI / 2, 0x2a6fd8);
    v.input.handbrake = true;
    this.parked.push(v);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.pulls = 0;
    this.timeLeft = SHOOT_LEN;
    this.phase = 0;
    this.taut = true;
    this.checkAcc = 0;
    this.carX = X0 + 2;
    this.dir = 1;
    this.shoot.visible = true;
    if (this.car) { this.car.visible = true; this.car.position.set(this.carX, 0.15, TRACK_Z); }
    if (this.cable) this.cable.visible = true;
    this.updateCable();
    this.hudShown = false; this.shownPulls = -1; this.shownSecs = -1;
    this.game.hud.toast('CABLE CREW ON SET', 'Pull only while the cable is taut');
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-cable-crew', text: 'Work the cable car' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  stop() { if (this.live) this.endShoot(false); }

  private updateCable() {
    if (!this.cable) return;
    const len = Math.max(0.5, this.carX - WINCH_X);
    this.cable.position.set(WINCH_X + len / 2, this.taut ? 1.62 : 1.38, TRACK_Z);
    this.cable.scale.set(len, 1, 1);
  }

  private endShoot(done: boolean) {
    this.live = false;
    this.shoot.visible = false;
    this.setHud('');
    if (done && this.pulls >= PULLS_NEEDED) this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars - 6 taut pulls`);
    else if (this.pulls > 0) this.game.hud.toast('SHOOT WRAPPED', `${this.pulls} taut pulls worked`);
    else this.game.hud.toast('SHOOT OVER', 'Need 6 taut pulls to bank the job');
    this.game.bus.emit('mission', { kind: this.pulls >= PULLS_NEEDED ? 'pass' : 'fail', id: 'downtown-cable-crew' });
  }

  private pull() {
    if (!this.live) return;
    if (this.taut) {
      this.pulls++;
      this.carX = THREE.MathUtils.clamp(this.carX + this.dir * 0.9, X0, X1);
      if (this.carX >= X1 || this.carX <= X0) this.dir *= -1;
      if (this.car) this.car.position.x = this.carX;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cable crew pull' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
      if (this.pulls >= PULLS_NEEDED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'cable crew shoot banked' });
        this.endShoot(true);
      } else {
        this.game.hud.toast('TAUT PULL', `${this.pulls}/6 - +${PAY.petty} dollars`);
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SLACK CABLE', 'No tension - shoot lost 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.timeLeft <= 0) { this.endShoot(false); return; }
    }
    this.updateCable();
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endShoot(false); return; }
      this.phase += d;
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.taut = (this.phase % 7) < 4;
        this.updateCable();
      }
      if (this.lampMat) this.lampMat.emissiveIntensity = this.taut ? 1.6 + Math.sin(this.phase * 10) * 0.6 : 0.3;
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - WINCH_X) ** 2 + (p.z - TRACK_Z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'downtown-cable-pull', x: WINCH_X, y: 1, z: TRACK_Z, r: 4, priority: 4,
          label: this.taut ? `Pull taut cable - ${this.pulls}/6, +${PAY.petty} dollars` : 'Pull cable - slack, costs 10 s',
          act: () => this.pull(),
        });
      }
      if (dx * dx + dz * dz < 120 * 120) for (const ped of this.peds) ped.update(d);
      this.ring.setColor(this.taut ? 0x3cdc5a : 0xffc833);
      const secs = Math.ceil(this.timeLeft);
      if (!this.hudShown || this.taut !== this.hudTaut || this.pulls !== this.shownPulls || secs !== this.shownSecs) {
        this.hudShown = true; this.hudTaut = this.taut; this.shownPulls = this.pulls; this.shownSecs = secs;
        this.setHud(this.taut ? `CABLE TAUT - pull now, ${this.pulls}/6, ${secs}s` : `CABLE SLACK - wait, ${secs}s`);
      }
      this.game.frameBlips.push(this.blip);
    } else {
      if (this.lampMat) this.lampMat.emissiveIntensity = 0.4;
      this.ring.setColor(0x35e0ff);
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-cable-call', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Start the cable crew - 6 pulls pay ${PAY.job} dollars`, act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, taut: this.taut, pulls: this.pulls, carX: Math.round(this.carX * 10) / 10, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const c of this.parked) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.parked.length = 0;
    for (const p of this.peds) this.shoot.remove(p.object);
    this.peds.length = 0;
    this.cableMat?.dispose(); this.cableMat = null;
    this.lampMat?.dispose(); this.lampMat = null;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !this.geos.includes(m.geometry)) m.geometry.dispose(); });
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownCableCrew;
  }
}
