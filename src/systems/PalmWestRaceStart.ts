import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 398, CZ = -234;
const CAR_X = 412.2, CAR_Z = -238;
const NEAR = 300;
const NEEDED = 6;

type Phase = 'red' | 'amber' | 'green';

export class PalmWestRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private disposed = false;
  private live = false;
  private phase: Phase = 'red';
  private phaseT = 0;
  private remain = 0;
  private duration = 75;
  private nextAuto = 0;
  private checkAcc = 0;
  private launches = 0;
  private paid = false;
  private car: Vehicle | null = null;
  private carAge = 0;
  private respawnT = 0;
  private lights: THREE.Mesh[] = [];
  private lightMats: THREE.MeshBasicMaterial[] = [];
  private marshalPivot = new THREE.Group();
  private leanGroup = new THREE.Group();
  private marshal: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastPhase: Phase | '' = '';

  constructor(private game: Game) {
    (game as any).palmWestRaceStart = this;
    this.group.name = 'palm-west-race-start';
    this.game.gfx.scene.add(this.group);
    this.buildBoard();
    this.buildProps();
    this.buildMarshal();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + 60;
  }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    const panel = new THREE.BoxGeometry(1.7, 1.15, 0.12).toNonIndexed(); panel.translate(0, 2.1, 0);
    const roof = new THREE.BoxGeometry(1.9, 0.1, 0.3).toNonIndexed(); roof.translate(0, 2.75, 0);
    const legL = new THREE.BoxGeometry(0.12, 1.6, 0.12).toNonIndexed(); legL.translate(-0.7, 0.8, 0);
    const legR = new THREE.BoxGeometry(0.12, 1.6, 0.12).toNonIndexed(); legR.translate(0.7, 0.8, 0);
    const trim = new THREE.BoxGeometry(1.7, 0.09, 0.14).toNonIndexed(); trim.translate(0, 2.68, 0);
    parts.push(panel, roof, legL, legR, trim);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1c2430, roughness: 0.6, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.position.set(399.6, 0, -234); mesh.rotation.y = -Math.PI / 2;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const cols = [0xff3b30, 0xffcc00, 0x2fe05a];
    for (let i = 0; i < 3; i++) {
      const m = mats.uniqueBasic({ color: cols[i] });
      const d = new THREE.Mesh(new THREE.CircleGeometry(0.17, 20), m);
      d.position.set(399.53, 2.1, -235.3 + i * 1.3);
      d.rotation.y = -Math.PI / 2;
      d.visible = false;
      this.group.add(d);
      this.lights.push(d); this.lightMats.push(m);
    }
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: 399.5, y: 3.4, z: -237.6, rotY: -Math.PI / 2, text: 'RACE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 396, z: -229.5 });
    props.add(this.group, 'floodlight', { x: 399.5, z: -229.5, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: 399.8, z: -228.5, rotY: Math.PI / 2 });
  }

  private buildMarshal() {
    this.marshalPivot.position.set(398.4, 0, -234);
    this.marshalPivot.rotation.y = Math.PI / 2;
    this.leanGroup.position.y = 0.1;
    this.marshalPivot.add(this.leanGroup);
    this.group.add(this.marshalPivot);
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.leanGroup.add(m.object);
    this.marshal = m;
  }

  private setLights() {
    if (this.phase === this.lastPhase) return;
    this.lastPhase = this.phase;
    for (let i = 0; i < 3; i++) this.lights[i].visible = this.live && this.phase === (i === 0 ? 'red' : i === 1 ? 'amber' : 'green');
    if (!this.live) for (const l of this.lights) l.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnCar() {
    this.removeCar();
    const v = this.game.spawnVehicle('race', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI, 0xffd23f);
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    this.car = v; this.carAge = 0;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.remain = this.duration;
    this.launches = 0; this.paid = false;
    this.phase = 'red'; this.phaseT = 0; this.lastPhase = '';
    this.spawnCar();
    this.setHud('PALM WEST RACE START - watch the marshal lean');
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-west-race-start', text: 'Launch on the marshal lean' });
    this.game.hud.toast('RACE START', 'Green means the marshal leans - launch then');
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.phase = 'red'; this.lastPhase = '';
    this.removeCar(); this.setLights(); this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'palm-west-race-start' });
  }

  busy() { return this.live; }

  private launch() {
    if (!this.live || this.disposed) return;
    if (this.phase === 'green') {
      this.launches++;
      if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
        this.car.input.handbrake = false; this.car.input.throttle = 1;
        this.respawnT = 3.2;
      }
      (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.launches >= NEEDED && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm west green launches' });
        this.game.hud.toast('6 GREEN LAUNCHES', `+${PAY.job} dollars`);
        this.launches = 0;
      } else {
        this.game.hud.toast('GREEN LAUNCH', `${this.launches}/${NEEDED} - keep watching the lean`);
      }
    } else if (this.phase === 'red') {
      this.remain = Math.max(5, this.remain - 10);
      this.game.wanted.addHeat(30);
      if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
        this.car.input.handbrake = false; this.car.input.throttle = 0.6;
        this.respawnT = 2.2;
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('RED LAUNCH', '-10 seconds, heat up - wait for the lean');
    } else {
      this.game.hud.toast('AMBER', 'Hold - launch only on the lean');
    }
  }

  private tickPhase() {
    const dur = this.phase === 'red' ? 2.6 : this.phase === 'amber' ? 1.2 : 3.1;
    if (this.phaseT < dur) return;
    this.phase = this.phase === 'red' ? 'amber' : this.phase === 'amber' ? 'green' : 'red';
    this.phaseT = 0;
    this.setLights();
  }

  update(dt: number) {
    if (this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (!this.live && h >= 17 && h < 22 && this.game.time >= this.nextAuto) {
      this.nextAuto = this.game.time + 300;
      this.start();
    }
    if (this.live) {
      this.remain -= dt;
      if (this.remain <= 0) { this.stop(); return; }
      this.phaseT += dt;
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.tickPhase(); }
      this.setLights();
      if (this.car) {
        this.carAge += dt;
        if (this.respawnT > 0) {
          this.respawnT -= dt;
          if (this.respawnT <= 0 && this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
            this.car.input.throttle = 0;
            this.spawnCar();
          }
        } else if (this.carAge > 20 && !this.car.destroyed) this.spawnCar();
      }
      this.setHud(this.phase === 'green'
        ? `GREEN! Marshal leaning - launch now (${this.launches}/${NEEDED}, ${Math.ceil(this.remain)}s)`
        : `PALM WEST ${this.launches}/${NEEDED} - ${this.phase === 'red' ? 'red, wait for the lean' : 'amber, almost...'} ${Math.ceil(this.remain)}s`);
    } else {
      this.setHud('');
      this.setLights();
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const targetLean = this.live && this.phase === 'green' ? 0.55 : 0;
    this.leanGroup.rotation.x += (targetLean - this.leanGroup.rotation.x) * Math.min(1, dt * 10);
    if (this.marshal && dx * dx + dz * dz < 14400) this.marshal.update(dt);
    const p = this.game.player.position;
    if (this.live && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'palm-west-race-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: this.phase === 'green' ? 'LAUNCH - marshal is leaning!' : this.phase === 'red' ? 'Launch on red? (-10s, heat)' : 'Wait for green - watch the lean',
        act: () => this.launch(),
      });
    }
  }

  debug() { return { active: this.live, visible: this.group.visible, phase: this.phase, launches: this.launches, remain: Math.ceil(this.remain), hasCar: !!this.car, leaning: this.live && this.phase === 'green' }; }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); if (this.lightMats.includes(m.material as THREE.MeshBasicMaterial)) (m.material as THREE.Material).dispose(); } });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).palmWestRaceStart;
  }
}
