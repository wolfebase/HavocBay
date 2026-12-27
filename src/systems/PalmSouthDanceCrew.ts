import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 504.5, CZ = 422;
const NEAR = 300;
const NEEDED = 6;
const CAR_X = 508.5, CAR_Z = 433; // south of the stage, on the pavement

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();
const _c = new THREE.Color();

export class PalmSouthDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private dancers!: InstBatch;
  private stageGeo: THREE.BufferGeometry | null = null;
  private disposed = false;
  private live = false;
  private remain = 0;
  private nextAuto = 0;
  private waves = 0;
  private clean = true;
  private paid = false;
  private leaning = false;
  private leanT = 0;
  private checkAcc = 0;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).palmSouthDanceCrew = this;
    this.group.name = 'palm-south-dance-crew';
    this.liveGroup.name = 'palm-south-dance-live';
    this.liveGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DANCE', color: 0xff4fd8 });
    props.add(this.liveGroup, 'lamp', { x: 509, z: 415.5 });
    props.add(this.liveGroup, 'floodlight', { x: 509.5, z: 429, rotY: -Math.PI / 2 });
    props.add(this.liveGroup, 'stage', { x: 509.5, z: CZ, rotY: -Math.PI / 2, text: 'PALM SOUTH', color: 0xff4fd8 });
    this.buildStageFront();
    this.dancers = inst.batch('sphere', 8, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.38, 0.9, 0.38) });
    this.dancers.visible = false;
    const cols = [0xff4fd8, 0x35e0ff, 0xffd23f, 0x3cdc5a, 0xff6a3d, 0xb07aff, 0xff4f6d, 0x4fb8ff];
    for (let i = 0; i < 8; i++) this.dancers.setColorAt(i, _c.setHex(cols[i]));
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff4fd8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + 60;
    this.placeDancers(0);
  }

  private buildStageFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(1.3, 0.35, 8.4, 505.6, 0.175, CZ);
    add(0.15, 0.5, 8.4, 506.3, 0.6, CZ);
    add(0.5, 1.1, 0.7, 505.4, 0.55, CZ - 3.6);
    add(0.5, 1.1, 0.7, 505.4, 0.55, CZ + 3.6);
    add(1.35, 0.08, 8.45, 505.6, 0.39, CZ);
    add(0.12, 0.9, 0.12, 505.2, 0.45, CZ - 4.1);
    add(0.12, 0.9, 0.12, 505.2, 0.45, CZ + 4.1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.stageGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2a2f3d, roughness: 0.6, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnCar() {
    this.removeCar();
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0xff4fd8);
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    this.car = v;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.remain = 60 + Math.floor(Math.random() * 31);
    this.waves = 0; this.clean = true; this.paid = false;
    this.leaning = true; this.leanT = 0; this.checkAcc = 0;
    this.liveGroup.visible = true;
    this.dancers.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-south-dance-crew', text: 'Wave only while the front row leans' });
    this.game.hud.toast('DANCE CREW', 'Watch the front row lean - wave only then');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.dancers.visible = false;
    this.removeCar();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'palm-south-dance-crew' });
  }

  busy() { return this.live; }

  private wave() {
    if (!this.live || this.disposed) return;
    if (this.leaning) {
      this.waves++;
      (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.waves >= NEEDED && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm south dance set' });
        if (this.clean) this.game.wanted.addHeat(-25);
        this.game.hud.toast(this.clean ? 'CLEAN SET' : 'SET BANKED', `+${PAY.job} dollars${this.clean ? ' - 25 heat cleared' : ''}`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'palm-south-dance-crew' });
        this.stop();
        return;
      }
      this.game.hud.toast('WAVE!', `${this.waves}/${NEEDED} - ride the lean`);
    } else {
      this.clean = false;
      this.remain = Math.max(5, this.remain - 10);
      this.game.wanted.addHeat(25);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('FLAT ROW', '-10 seconds, heat up - wait for the lean');
    }
  }

  private tickLean() {
    this.leanT += 0.1;
    const limit = this.leaning ? 1.3 : 0.9;
    if (this.leanT >= limit) { this.leaning = !this.leaning; this.leanT = 0; }
  }

  private placeDancers(t: number) {
    for (let i = 0; i < 8; i++) {
      const front = i < 4;
      const x = front ? 503.4 : 505.6;
      const z = CZ - 3 + (i % 4) * 2;
      const y = front ? 0 : 0.35;
      const bob = this.live ? Math.abs(Math.sin(t * 5 + i * 1.1)) * 0.12 : 0;
      const lean = front && this.leaning ? 0.35 : 0.06 * Math.sin(t * 2 + i);
      _e.set(lean, -Math.PI / 2, 0, 'YXZ');
      _q.setFromEuler(_e);
      _p.set(x, y + 0.95 + bob, z);
      _m.compose(_p, _q, _s);
      this.dancers.setMatrixAt(i, _m);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false; this.liveGroup.visible = false;
      this.setHud('');
      return; // far: no auto-start, no car, no dancers
    }
    this.group.visible = true;
    const h = this.game.gfx.timeOfDay;
    if (!this.live && h >= 18 && h < 23 && this.game.time >= this.nextAuto) {
      this.nextAuto = this.game.time + 300;
      this.start();
    }
    if (!this.live) { this.setHud(''); return; }
    this.liveGroup.visible = true; this.dancers.visible = true; // re-show after a far pause
    this.remain -= dt;
    if (this.remain <= 0) { this.stop(); return; }
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.tickLean(); }
    this.placeDancers(this.game.time);
    this.setHud(this.leaning
      ? `LEANING! Wave now - ${this.waves}/${NEEDED} - ${Math.ceil(this.remain)}s`
      : `Front row flat - wait for the lean (${this.waves}/${NEEDED}, ${Math.ceil(this.remain)}s)`);
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'palm-south-dance-crew', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: this.leaning ? 'WAVE - front row is leaning!' : 'Wait - front row is flat',
        act: () => this.wave(),
      });
    }
  }

  debug() { return { active: this.live, visible: this.group.visible, waves: this.waves, remain: Math.ceil(this.remain), leaning: this.leaning, clean: this.clean, hasCar: !!this.car }; }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    // Only the stage front owns its geometry: the neon sign and live props use shared PropKit geometry.
    this.stageGeo?.dispose();
    this.stageGeo = null;
    this.dancers.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).palmSouthDanceCrew;
  }
}
