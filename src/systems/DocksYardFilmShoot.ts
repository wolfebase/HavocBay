// Rust Docks Yard film shoot: the slide is the shot. A hero car runs the
// street in front of the yard, sliding on the handbrake; a shot only lands
// while it is still sliding. Call it on the slide, never on the straight.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -444, CZ = 104;
const NEAR = 300;
const LANE_Z = 85.4; // driving lane north of street z = 82
const WEST = -462, EAST = -426;
const NEED = 6;

export class DocksYardFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private left = 0;
  private calls = 0;
  private sliding = false;
  private phaseT = 0;
  private inSlide = false;
  private slideSide = 1;
  private dir = 1; // 1 east, -1 west
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc93d, emissiveIntensity: 0.6 });
  private ring!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).docksYardFilmShoot = this;
    this.group.name = 'docks-yard-film-shoot';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    geo = geo.toNonIndexed();
    geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const cols = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    list.push(geo);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 99.4, rotY: 0, text: 'SLIDE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: -452, z: 100.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: -436, z: 100.5, rotY: -Math.PI / 2, color: 0xffc93d });
    props.add(this.group, 'gantry', { x: CX, z: 82, rotY: Math.PI / 2, text: 'SLIDE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: -437.5, z: 108, rotY: 0.3, color: 0x8a4a2a });
    props.add(this.group, 'cones', { x: -451, z: 108.5, rotY: 0.2, color: 0xd8322a });

    const parts: THREE.BufferGeometry[] = [];
    // Teal film front, facing north (+z) over the yard.
    this.part(parts, new THREE.BoxGeometry(16, 4.6, 0.4), 0x0f4f52, CX, 2.3, 98.5);
    for (let i = 0; i < 5; i++) this.part(parts, new THREE.BoxGeometry(0.35, 4.6, 0.2), 0x8a4a2a, -451 + i * 3.5, 2.3, 98.8);
    this.part(parts, new THREE.BoxGeometry(16.4, 0.35, 0.55), 0xffc93d, CX, 4.75, 98.8);
    this.part(parts, new THREE.BoxGeometry(16, 0.5, 0.45), 0x123f42, CX, 0.25, 98.8);
    for (let i = 0; i < 4; i++) this.part(parts, new THREE.BoxGeometry(2.6, 1.1, 0.12), 0x2fd8e0, -450 + i * 4, 3.3, 98.75);
    // Slide rail: a low rail the hero car reads against, on the yard floor.
    this.part(parts, new THREE.BoxGeometry(16, 0.18, 0.18), 0xffc93d, CX, 0.55, 93.5);
    this.part(parts, new THREE.BoxGeometry(16, 0.12, 0.12), 0x35e0ff, CX, 1.1, 93.5);
    for (let i = 0; i < 9; i++) {
      const x = -452 + i * 2;
      this.part(parts, new THREE.BoxGeometry(0.16, 0.55, 0.16), 0x5a3a28, x, 0.28, 93.5);
      this.part(parts, new THREE.BoxGeometry(0.12, 0.55, 0.12), 0x6a6a70, x, 0.82, 93.5, 0, 0, 0.25);
    }
    this.part(parts, new THREE.BoxGeometry(1.2, 0.9, 0.9), 0x8a5a30, -452.5, 0.45, 99.5, 0, 0.4, 0);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    parts.forEach((g) => g.dispose());

    const lampGeo = new THREE.BoxGeometry(0.8, 0.4, 0.35);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(-440.5, 4.6, 99.3);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private spawnCar() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(WEST, 0.9, LANE_Z), Math.PI / 2, 0x1fb6c9);
      if (this.car) { this.car.driver = 'ai'; this.car.input.handbrake = false; }
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'docks yard slide shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the shoot`);
      return;
    }
    this.active = true;
    this.left = 150;
    this.calls = 0;
    this.sliding = false;
    this.inSlide = false;
    this.phaseT = 1.2;
    this.dir = 1;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-yard-film-shoot', text: 'Call the slide' });
    this.game.hud.toast('SLIDE SHOOT', `Call only while the car slides - 6 calls pay ${PAY.job} dollars`);
    this.spawnCar();
    this.ring.setColor(0xffc93d);
  }

  stop() {
    if (!this.active) { this.lampMat.emissiveIntensity = 0.6; return; }
    this.active = false;
    this.sliding = false;
    this.inSlide = false;
    this.removeCar();
    this.lampMat.emissiveIntensity = 0.6;
    this.ring.setColor(0x35e0ff);
    this.setHud('');
  }

  private call() {
    if (!this.active) return;
    if (this.sliding) {
      this.calls++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.lampMat.emissiveIntensity = 3.2;
      if (this.calls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'docks yard slide shoot' });
        this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-yard-film-shoot' });
        this.stop();
      } else {
        this.game.hud.toast('CLEAN CALL', `${this.calls}/${NEED} - caught the slide`);
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('STRAIGHT CALL', 'No slide - 10 seconds gone');
      if (this.left <= 0) this.endShoot(false);
    }
  }

  private endShoot(banked: boolean) {
    if (!banked) {
      if (this.calls >= 2) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial docks yard slide shoot' });
        this.game.hud.toast('PARTIAL BANK', `+${PAY.petty} dollars back`);
      } else {
        this.game.hud.toast('SHOOT LOST', 'Too few clean calls');
      }
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-yard-film-shoot' });
    }
    this.stop();
  }

  private drive(d: number) {
    const car = this.car;
    if (!car || car.destroyed) { if (this.active && !car) this.spawnCar(); return; }
    if (this.game.player.vehicle === car) { this.sliding = false; return; }
    this.phaseT -= d;
    if (this.phaseT <= 0) {
      this.inSlide = !this.inSlide;
      this.phaseT = this.inSlide ? 2.4 : 1.8;
      this.slideSide = -this.slideSide;
    }
    const targetX = this.dir > 0 ? EAST : WEST;
    if ((this.dir > 0 && car.position.x > targetX + 1) || (this.dir < 0 && car.position.x < targetX - 1)) this.dir = -this.dir;
    const wantYaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    const diff = Math.atan2(Math.sin(wantYaw - car.yaw), Math.cos(wantYaw - car.yaw));
    car.input.steer = Math.max(-1, Math.min(1, -diff * 1.5 + (this.inSlide ? this.slideSide * 0.65 : 0)));
    car.input.throttle = this.inSlide ? 0.85 : 0.65;
    car.input.handbrake = this.inSlide;
    this.sliding = car.slip > 0.35 && Math.abs(car.speed) > 6;
    if (car.position.x < WEST - 14 || car.position.x > EAST + 14 || Math.abs(car.position.z - LANE_Z) > 12) {
      this.removeCar();
      this.spawnCar();
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = this.active
      ? (this.sliding ? 2.6 : 1.1 + Math.sin(this.game.time * 6) * 0.5)
      : 0.6 + Math.sin(this.game.time * 2) * 0.15;
    if (!this.active) {
      this.ring.setVisible(true);
      const p = this.game.player.position;
      const atFront = !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
      this.setHud(atFront ? 'SLIDE SHOOT - tap to start' : '');
      if (atFront) {
        (this.game as any).interact?.offer({
          id: 'docks-yard-slide-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: `Start SLIDE shoot - ${PAY.petty} dollars, 150s`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.endShoot(false); return; }
    this.drive(d);
    this.ring.set(CX, 0.1, CZ, this.sliding ? 3 : 2.2);
    this.ring.setColor(this.sliding ? 0x7dff5a : 0xffc93d);
    this.ring.setVisible(true);
    this.setHud(this.sliding
      ? `SLIDE! CALL NOW ${this.calls}/${NEED} - ${Math.ceil(this.left)}s`
      : `HERO CAR ${this.calls}/${NEED} - ${Math.ceil(this.left)}s`);
    (this.game as any).interact?.offer({
      id: 'docks-yard-slide-call', x: CX, y: 1, z: 94, r: 14, priority: 4, vehicleOk: true,
      label: this.sliding ? `CALL THE SLIDE - ${this.calls}/${NEED}` : `Call (straight: -10s) - ${this.calls}/${NEED}`,
      act: () => this.call(),
    });
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, calls: this.calls, sliding: this.sliding, left: Math.max(0, Math.round(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.ring.remove();
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).docksYardFilmShoot;
  }
}
