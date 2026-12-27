/**
 * S4252 - Crown West Stone Courier: the roll is the slide.
 * A crate only slides off the handcart while the cart is still rolling;
 * slide on a stopped cart and you lose 10 s. 6 clean slides pay PAY.job.
 * Auto-starts every 6 real minutes, 08:00-18:00, lasts 60-90 s.
 * Pavement west of street x = -328 at (-340, -368), ground y 0. Car at the kerb.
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

const CX = -340, CZ = -368;
const NEAR = 300;
const NEED = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 360;
const Z_A = -375.5, Z_B = -360.5; // rail ends on the pavement
const ROLL = 3.4, STOP = 1.6, CYCLE = 2 * (ROLL + STOP); // roll, stop, roll back, stop
const _p = new THREE.Vector3();
const _c = new THREE.Color();

export class CrownWestStoneCourier implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private car: Vehicle | null = null;
  private carter: CharacterModel | null = null;
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x2a2a22, emissive: 0xffd23f, emissiveIntensity: 0.4 });
  private cart: THREE.Mesh | null = null;
  private cratesMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private nextStartIn = FIRST_DELAY;
  private tickAcc = 0;
  private slideCd = 0;
  private slid = 0;
  private rolling = false; // refreshed at 10 Hz, only while live
  private slideAnim = 0;
  private cartZ = CZ;

  constructor(private game: Game) {
    (game as any).crownWestStoneCourier = this;
    this.group.name = 'crown-west-stone-courier';
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6, text: 'STONE', color: 0x2fdc6a });
    props.add(this.group, 'lamp', { x: CX + 2.2, z: CZ - 4, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX - 2.2, z: CZ + 4, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 2.8, z: CZ - 4.5, rotY: 0.3, color: 0xd8a437 });

    this.buildRail();
    this.buildCart();
    this.buildSlideLamp();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.spawnCarter();
    this.spawnCar();

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }
  start() { if (!this.live && !this.disposed) this.startRun(); }
  stop() { if (this.live) this.endRun(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    _c.setHex(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return mesh;
  }

  // Static stone slide rail along the pavement (z only; street x = -328 stays free).
  private buildRail() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(0.9, 0.18, 16.4), 0x9a8f7a, CX, 0.09, CZ));
    parts.push(this.part(new THREE.BoxGeometry(0.9, 0.14, 16.4), 0x1f8a4a, CX, 0.24, CZ));
    for (let i = 0; i < 9; i++) parts.push(this.part(new THREE.BoxGeometry(0.7, 0.2, 0.18), 0x6e6252, CX, 0.03, Z_A + 1 + i * 1.9));
    parts.push(this.part(new THREE.BoxGeometry(1.1, 0.55, 0.22), 0xd8a437, CX, 0.36, Z_A - 0.2));
    parts.push(this.part(new THREE.BoxGeometry(1.1, 0.55, 0.22), 0xd8a437, CX, 0.36, Z_B + 0.2));
    const mesh = this.merged(parts, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    if (mesh) this.group.add(mesh);
  }

  // One merged handcart (bed, wheels, handle, green trim) + one merged 3-crate load.
  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(1.5, 0.14, 2.4), 0x6b4a2f, 0, 0.55, 0));
    parts.push(this.part(new THREE.BoxGeometry(1.54, 0.1, 2.44), 0x1f8a4a, 0, 0.64, 0));
    parts.push(this.part(new THREE.BoxGeometry(0.12, 0.5, 2.4), 0x8a6a44, -0.72, 0.85, 0));
    parts.push(this.part(new THREE.BoxGeometry(0.12, 0.5, 2.4), 0x8a6a44, 0.72, 0.85, 0));
    parts.push(this.part(new THREE.BoxGeometry(1.5, 0.12, 0.12), 0x8a6a44, 0, 0.85, -1.14));
    parts.push(this.part(new THREE.BoxGeometry(1.5, 0.12, 0.12), 0x8a6a44, 0, 0.85, 1.14));
    for (const sx of [-0.65, 0.65]) for (const sz of [-0.9, 0.9]) {
      parts.push(this.part(new THREE.CylinderGeometry(0.34, 0.34, 0.16, 12), 0x2a2a2a, sx, 0.34, sz, 0, 0, Math.PI / 2));
      parts.push(this.part(new THREE.CylinderGeometry(0.12, 0.12, 0.2, 8), 0xd8a437, sx, 0.34, sz, 0, 0, Math.PI / 2));
    }
    parts.push(this.part(new THREE.BoxGeometry(0.12, 0.12, 1.6), 0x8a6a44, -0.7, 0.95, 1.9));
    parts.push(this.part(new THREE.BoxGeometry(0.12, 0.12, 1.6), 0x8a6a44, 0.7, 0.95, 1.9));
    parts.push(this.part(new THREE.BoxGeometry(1.5, 0.1, 0.1), 0xd8a437, 0, 1.05, 2.65));
    const cart = this.merged(parts, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    if (!cart) return;
    cart.position.set(CX, 0, this.cartZ);
    this.group.add(cart);
    this.cart = cart;

    const cparts: THREE.BufferGeometry[] = [];
    cparts.push(this.part(new THREE.BoxGeometry(1.1, 0.62, 0.85), 0xb08a4f, -0.1, 1.0, -0.65));
    cparts.push(this.part(new THREE.BoxGeometry(1.1, 0.62, 0.85), 0x9a7a44, 0.15, 1.0, 0.35));
    cparts.push(this.part(new THREE.BoxGeometry(1.0, 0.55, 0.8), 0xd8a437, 0.02, 1.62, -0.12));
    for (const [cx, cz] of [[-0.1, -0.65], [0.15, 0.35], [0.02, -0.12]]) {
      cparts.push(this.part(new THREE.BoxGeometry(1.14, 0.07, 0.89), 0x1f8a4a, cx, cx === 0.02 ? 1.92 : 1.32, cz));
    }
    const crates = this.merged(cparts, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.1 }));
    if (crates) { cart.add(crates); this.cratesMesh = crates; }
  }

  private buildSlideLamp() {
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8);
    const headGeo = new THREE.BoxGeometry(0.7, 0.28, 0.3);
    this.myGeos.push(poleGeo, headGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x3a3a3a, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(CX + 1.6, 1.3, CZ + 2);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX + 1.6, 2.72, CZ + 2);
    head.rotation.y = Math.PI / 2;
    this.group.add(pole, head);
  }

  private spawnCarter() {
    if (this.carter) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.47));
      m.object.position.set(CX + 1.9, 0, CZ + 0.5);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.carter = m;
    } catch { this.carter = null; }
  }

  private spawnCar() {
    if (this.car) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      // Kerb bay: 6.5 m west of street centre x = -328, parallel to the street.
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-334.5, 0.9, CZ + 8), 0, 0x1f8a4a);
      this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private cartPosAt(time: number): { z: number; rolling: boolean } {
    const c = ((time % CYCLE) + CYCLE) % CYCLE;
    if (c < ROLL) return { z: Z_A + (Z_B - Z_A) * (c / ROLL), rolling: true };
    if (c < ROLL + STOP) return { z: Z_B, rolling: false };
    if (c < 2 * ROLL + STOP) return { z: Z_B + (Z_A - Z_B) * ((c - ROLL - STOP) / ROLL), rolling: true };
    return { z: Z_A, rolling: false };
  }

  private startRun() {
    if (this.live || this.disposed) return;
    if (!this.car) this.spawnCar();
    this.live = true;
    this.tLeft = 60 + Math.random() * 30;
    this.slid = 0; this.slideCd = 0; this.tickAcc = 0; this.slideAnim = 0;
    this.game.hud.toast('STONE COURIER!', 'Slide only while the cart is rolling');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private endRun(banked: boolean) {
    const was = this.live;
    this.live = false;
    this.rolling = false;
    this.ring.setColor(0xffd23f);
    this.nextStartIn = REPEAT_DELAY;
    if (was && !this.disposed) {
      this.game.hud.toast(banked ? 'COURIER BANKED!' : 'COURIER OVER', banked ? `6 clean slides - +${PAY.job} dollars` : `${this.slid}/${NEED} clean slides`);
    }
    this.setHud('');
  }

  // 10 Hz while live: sample the roll from the cart cycle.
  private tickRoll() {
    this.rolling = this.cartPosAt(this.game.time).rolling;
    this.ring.setColor(this.rolling ? 0x3cdc5a : 0x888888);
  }

  private slide() {
    if (!this.live || this.slideCd > 0) return;
    this.slideCd = 1.0;
    if (this.rolling) {
      this.slid++;
      this.slideAnim = 0.45;
      this.game.hud.toast('CLEAN SLIDE!', `${this.slid}/${NEED} - on the roll`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
      if (this.slid >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'stone courier banked' });
        this.game.hud.toast('COURIER BANKED!', `6 clean slides - +${PAY.job} dollars`);
        this.endRun(true);
      }
      return;
    }
    this.tLeft = Math.max(0, this.tLeft - 10);
    this.game.hud.toast('CART STOPPED!', 'A stopped slide costs 10 s - ride the roll');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
    if (this.tLeft <= 0) this.endRun(false);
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
    if (this.carter && camD2 < 120 * 120) this.carter.update(d);

    // The cart rolls (and stops) on its own cycle, live or idle - the roll is the signal.
    const pos = this.cartPosAt(this.game.time);
    this.cartZ = pos.z;
    if (this.cart) this.cart.position.z = pos.z;
    if (this.slideAnim > 0) {
      this.slideAnim = Math.max(0, this.slideAnim - d);
      if (this.cratesMesh) this.cratesMesh.position.x = (1 - this.slideAnim / 0.45) * 2.0;
    }
    this.lampMat.emissiveIntensity = this.live ? (this.rolling ? 1.8 + Math.sin(this.game.time * 9) * 0.5 : 0.5) : 0.35;
    this.lampMat.emissive.setHex(this.live && this.rolling ? 0x22ff66 : 0xffd23f);

    if (!this.live) {
      this.nextStartIn -= d;
      const hour = this.game.gfx.timeOfDay;
      if (this.nextStartIn <= 0 && !this.game.dead && hour >= 8 && hour < 18) this.startRun();
      else if (this.nextStartIn <= 0) this.nextStartIn = 30;
      else this.setHud('');
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.slideCd = Math.max(0, this.slideCd - d);
    if (this.tLeft <= 0) { this.endRun(false); return; }

    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tickRoll(); }

    const you = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.slideCd <= 0
      && (you.x - CX) ** 2 + (you.z - this.cartZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'crown-west-stone-courier', x: CX, y: 1, z: this.cartZ, r: 6, priority: 8,
        label: this.rolling ? 'Slide the crate - on the roll!' : 'Slide the crate - cart stopped (-10 s)',
        act: () => this.slide(),
      });
    }
    this.setHud(this.rolling
      ? `STONE ${this.slid}/${NEED} - slide now! - ${Math.ceil(this.tLeft)} s`
      : `STONE ${this.slid}/${NEED} - ${Math.ceil(this.tLeft)} s - wait for the roll`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      rolling: this.rolling, slid: this.slid,
      timeLeft: Math.max(0, Math.ceil(this.tLeft)), hasCar: !!this.car,
      cartZ: this.cartZ,
      nextStartIn: this.live ? 0 : Math.max(0, Math.ceil(this.nextStartIn)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    if (this.carter) { this.group.remove(this.carter.object); this.carter = null; }
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownWestStoneCourier;
  }
}
