/**
 * S4250 - Crown North: the gold courier only drops while his car is drifting.
 * The drift is the drop: cut the corner while he is sliding and take the case
 * from the kerb rail; a straight-run take costs 10 s and adds 10 heat.
 * 6 clean drift takes pay PAY.job (plus PAY.petty each). Auto-starts every
 * 6 real minutes at 09:00-21:00, lasts 60-90 s. Car runs the street only
 * while a chase is live; props stay on the pavement at (260, -480), north
 * of street z = -492; lanes clear on cleanup.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 260, CZ = -480;
const NEAR = 300;
const NEED = 6;
const TAKE_R = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 360;
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();

// Closed road loop: streets z = -492 / -410, avenues x = 246 / 164.
const ROUTE: readonly (readonly [number, number])[] = [
  [300, -492], [246, -492], [246, -410], [164, -410], [164, -492],
];

export class CrownNorthGoldCourier implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private car: Vehicle | null = null;
  private courier: CharacterModel | null = null;
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x2a2a22, emissive: 0x22cc44, emissiveIntensity: 0.4 });
  private railGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private nextStartIn = FIRST_DELAY;
  private tickAcc = 0;
  private takeCd = 0;
  private taken = 0;
  private drifting = false;
  private wp = 0;

  constructor(private game: Game) {
    (game as any).crownNorthGoldCourier = this;
    this.group.name = 'crown-north-gold-courier';
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'COURIER', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ + 1, rotY: -Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ + 1, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 2, rotY: Math.PI / 2, color: 0xffd23f });

    this.buildRailAndCase();
    this.buildChaseLamp();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.spawnCourier();

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }
  start() { if (!this.live && !this.disposed) this.startChase(); }
  stop() { if (this.live) this.endChase(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }

  // One merged mesh: stone kerb rail + green/gold drop case on top of it.
  private buildRailAndCase() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(5.2, 0.18, 0.5), 0x9a8f7a, CX, 0.55, CZ + 1.2));
    for (let i = 0; i < 4; i++) parts.push(this.part(new THREE.BoxGeometry(0.16, 0.55, 0.16), 0x6e6252, CX - 2.2 + i * 1.47, 0.28, CZ + 1.2));
    parts.push(this.part(new THREE.BoxGeometry(0.85, 0.55, 0.6), 0x1f8a4a, CX, 0.92, CZ + 1.2));
    parts.push(this.part(new THREE.BoxGeometry(0.9, 0.12, 0.66), 0xffd23f, CX, 1.22, CZ + 1.2));
    parts.push(this.part(new THREE.BoxGeometry(0.1, 0.4, 0.1), 0xffd23f, CX - 0.28, 1.02, CZ + 0.88));
    parts.push(this.part(new THREE.BoxGeometry(0.1, 0.4, 0.1), 0xffd23f, CX + 0.28, 1.02, CZ + 1.52));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.railGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  // One unique emissive chase lamp on a short pole, pavement-side.
  private buildChaseLamp() {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8), mats.std({ color: 0x3a3a3a, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(CX + 3, 1.3, CZ - 1);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.28, 0.3), this.lampMat);
    head.position.set(CX + 3, 2.72, CZ - 1);
    this.group.add(pole, head);
  }

  private spawnCourier() {
    if (this.courier) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.43));
      m.object.position.set(CX - 3, 0, CZ - 0.5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.courier = m;
    } catch { this.courier = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private startChase() {
    this.clearCar();
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(300, 0.9, -492), -Math.PI / 2, 0xffd23f);
      this.car.input.handbrake = false;
    } catch { this.car = null; }
    this.live = true;
    this.tLeft = 60 + Math.random() * 30;
    this.taken = 0; this.takeCd = 0; this.tickAcc = 0; this.wp = 1; this.drifting = false;
    this.game.hud.toast('GOLD COURIER!', 'Take the case only while he drifts the corner');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private endChase(banked: boolean) {
    const was = this.live;
    this.live = false;
    this.drifting = false;
    this.clearCar();
    this.nextStartIn = REPEAT_DELAY;
    if (was && !this.disposed) {
      this.game.hud.toast(banked ? 'CHASE BANKED!' : 'CHASE OVER', banked ? `${NEED} clean drift takes` : `${this.taken}/${NEED} clean takes`);
    }
    this.setHud('');
  }

  // 10 Hz while live: is the courier sliding fast enough to count as drifting?
  private tickDrift() {
    const c = this.car;
    this.drifting = !!c && !c.destroyed && c.slip > 0.5 && c.speedKmh > 25;
    this.ring.setColor(this.drifting ? 0x3cdc5a : 0xffd23f);
  }

  // Pure pursuit along the road loop; handbrake + full lock at each corner = drift.
  private drive(d: number) {
    const c = this.car;
    if (!c || c.destroyed || this.game.player.vehicle === c) return;
    const target = ROUTE[this.wp];
    const px = c.position.x, pz = c.position.z;
    const dx = target[0] - px, dz = target[1] - pz;
    if (dx * dx + dz * dz < 64) { this.wp = (this.wp + 1) % ROUTE.length; return; }
    const f = c.forward(_v);
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const turning = Math.abs(ang) > 0.45;
    c.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    c.input.handbrake = turning;
    c.input.throttle = turning ? 0.55 : 0.85;
    void d;
  }

  private take() {
    if (!this.live || this.takeCd > 0) return;
    this.takeCd = 2;
    if (this.drifting) {
      this.taken++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gold courier drift drop' });
      this.game.hud.toast('DRIFT TAKE!', `+${PAY.petty} dollars - ${this.taken}/${NEED} clean`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
      if (this.taken >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'gold courier chase banked' });
        this.game.hud.toast('CHASE BANKED!', `6 clean takes - +${PAY.job} dollars`);
        this.endChase(true);
      }
      return;
    }
    this.tLeft = Math.max(0, this.tLeft - 10);
    try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
    this.game.hud.toast('STRAIGHT RUN!', 'No drift, no drop - 10 s off, +10 heat');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
    if (this.tLeft <= 0) this.endChase(false);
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
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (this.courier && camD2 < 120 * 120) this.courier.update(d);

    const hour = this.game.gfx.timeOfDay;
    this.lampMat.emissiveIntensity = this.drifting ? 1.6 + Math.sin(this.game.time * 9) * 0.5 : this.live ? 0.9 : 0.35;
    this.lampMat.emissive.setHex(this.drifting ? 0x22ff66 : 0xffd23f);

    if (!this.live) {
      this.nextStartIn -= d;
      if (this.nextStartIn <= 0 && !this.game.dead && hour >= 9 && hour < 21) this.startChase();
      else if (this.nextStartIn <= 0) this.nextStartIn = 30; // wait for opening hours
      else this.setHud('');
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.takeCd = Math.max(0, this.takeCd - d);
    if (this.tLeft <= 0) { this.endChase(false); return; }

    this.drive(d);
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tickDrift(); }

    const you = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.takeCd <= 0
      && (you.x - CX) ** 2 + (you.z - CZ) ** 2 < TAKE_R * TAKE_R) {
      (this.game as any).interact?.offer({
        id: 'crown-north-gold-courier', x: CX, y: 1, z: CZ, r: TAKE_R, priority: 8,
        label: this.drifting ? `Take the case - DRIFTING! +${PAY.petty} dollars` : 'Take the case - wait for the drift (-10 s, +10 heat)',
        act: () => this.take(),
      });
    }
    this.setHud(this.drifting
      ? `DRIFTING - take now! ${this.taken}/${NEED} - ${Math.ceil(this.tLeft)} s`
      : `COURIER ${this.taken}/${NEED} - ${Math.ceil(this.tLeft)} s - wait for a drift`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      drifting: this.drifting, taken: this.taken,
      timeLeft: Math.max(0, Math.ceil(this.tLeft)), hasCar: !!this.car,
      nextStartIn: this.live ? 0 : Math.max(0, Math.ceil(this.nextStartIn)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    if (this.courier) { this.group.remove(this.courier.object); this.courier = null; }
    this.ring.remove();
    this.railGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownNorthGoldCourier;
  }
}
