import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { crowd, type Crowd } from '../render/PeopleKit';

const CX = -424, CZ = -176;
const NEAR = 300;
const OPEN = 17, CLOSE = 23;
const NEED = 6;
const CYCLE = 4;          // chant 2.4 s, then silence 1.6 s
const CHANT_LEN = 2.4;
const CAR_X = -416, CAR_Z = -176;
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

function addCyl(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, rTop: number, rBot: number, h: number) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, 10).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class DocksGateHornRally implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc060, emissiveIntensity: 0.6 });
  private lampHead: THREE.Mesh | null = null;
  private folk: Crowd;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private joined = false;
  private chanting = false;
  private blasts = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private checkAcc = 0;
  private autoAcc = 0;
  private nextAuto = 360;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastChant = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).docksGateHornRally = this;
    this.group.name = 'docks-gate-horn-rally';
    this.live.name = 'docks-gate-horn-rally-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.live);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 2, text: 'HORN', color: 0xffc060 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildPost();
    this.buildLamp();
    props.add(this.live, 'lamp', { x: -419, z: -174 });
    props.add(this.live, 'floodlight', { x: -429, z: -179, rotY: Math.PI });
    this.folk = crowd('worker', 6, { owner: this.live });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildPost() {
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x4a3b2a, CX, 1.3, CZ, 0.35, 2.6, 0.35);
    addBox(parts, 0x8a6a3a, CX, 2.72, CZ, 0.6, 0.14, 0.6);
    addCyl(parts, 0x9aa2ab, CX, 3.0, CZ, 0.28, 0.14, 0.5);
    addBox(parts, 0xb03a26, CX, 0.15, CZ, 0.9, 0.3, 0.9);
    addBox(parts, 0x6e7b85, CX, 0.45, CZ + 2.5, 13.5, 0.12, 0.12);
    for (let i = 0; i < 6; i++) addBox(parts, 0x4a5058, CX - 6.25 + i * 2.5, 0.55, CZ + 2.5, 0.12, 1.1, 0.12);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.live.add(mesh);
  }

  private buildLamp() {
    const geo = new THREE.SphereGeometry(0.22, 12, 10);
    this.myGeos.push(geo);
    this.lampHead = new THREE.Mesh(geo, this.lampMat);
    this.lampHead.position.set(CX, 3.45, CZ);
    this.lampHead.castShadow = false;
    this.live.add(this.lampHead);
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.joined = false;
    this.blasts = 0;
    this.elapsed = 0;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.checkAcc = 0;
    this.live.visible = true;
    this.spawnCar();
    for (let i = 0; i < 6; i++) this.placeFolk(i);
    this.folk.act(-1, 'cheer');
    this.setChant(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-gate-horn-rally', text: 'Horn on the chant, never on the silence' });
    this.game.hud.toast('HORN RALLY', `Sound ${NEED} clean blasts before the crowd cools`);
    this.setHud('HORN RALLY - wait for the chant');
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'pickup' in VEHICLE_SPECS ? 'pickup' : 'sedan';
    this.car = this.game.spawnVehicle(kind, _pos.set(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0x8a5a3a);
    this.car.input.handbrake = true;
  }

  private placeFolk(i: number) {
    const row = i < 3 ? -173.5 : -178.5;
    const x = CX - 6 + (i % 3) * 6;
    const yaw = Math.atan2(CX - x, CZ - row);
    this.folk.setAt(i, x, 0, row, yaw);
  }

  private setChant(on: boolean) {
    if (on === this.chanting && this.active) return;
    this.chanting = on;
    if (this.active) this.folk.act(-1, on ? 'cheer' : 'stand');
    this.lampMat.emissive.setHex(on ? 0xffc060 : 0xff4433);
    this.lampMat.emissiveIntensity = on ? 2.4 : 0.5;
    if (on !== (this.lastChant === '1')) {
      this.lastChant = on ? '1' : '0';
    }
  }

  private sound() {
    if (!this.active) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('YOU ARE IN', 'Sound only while the crowd chants');
      return;
    }
    _pos.set(CX, 1.2, CZ);
    this.game.bus.emit('horn', { position: _pos });
    if (this.chanting) {
      this.blasts++;
      this.game.hud.toast('CLEAN BLAST', `${this.blasts} of ${NEED}`);
      if (this.blasts >= NEED) this.win();
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SILENCE!', 'Horn in the quiet costs 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos });
      if (this.timeLeft <= 0) this.stop(false);
    }
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'gate horn rally' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'docks-gate-horn-rally' });
    this.game.hud.toast('RALLY BANKED', `+${PAY.job} dollars`);
    this.stop(true);
  }

  stop(_won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.joined = false;
    this.live.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.lampMat.emissiveIntensity = 0.6;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    this.group.visible = true;
    const h = this.game.gfx.timeOfDay;
    this.autoAcc += dt;
    if (!this.active && this.autoAcc >= 1) {
      this.autoAcc = 0;
      if (h >= OPEN && h < CLOSE && this.game.time >= this.nextAuto) {
        this.nextAuto = this.game.time + 360;
        this.start();
      }
    }
    if (!this.active) return;
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'docks-gate-horn-rally' }); this.stop(false); return; }
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const phase = this.elapsed % CYCLE;
      this.setChant(phase < CHANT_LEN);
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'docks-gate-horn-rally', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: this.joined ? (this.chanting ? 'SOUND THE HORN' : 'Wait for the chant') : 'Join the horn rally',
        act: () => this.sound(),
      });
    }
    const left = Math.ceil(this.timeLeft);
    this.setHud(this.joined
      ? `${this.chanting ? 'CHANT! Sound now' : 'Silence - wait'}  ${this.blasts}/${NEED}  ${left}s`
      : `HORN RALLY  ${this.chanting ? 'CHANTING' : 'quiet'}  ${left}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, chanting: this.chanting, joined: this.joined, blasts: this.blasts, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.folk.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).docksGateHornRally;
  }
}
