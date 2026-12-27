import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -200;
const CZ = -2070;
const GY = 74.5;
const NEAR = 300;
const NEED = 6;
const DURATION = 150;
const PERIOD = 3.0; // seconds per load-shift cycle; downhill half is catchable

function tint(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class CountrysideSouthCartTip implements System {
  static anchor = { x: CX, z: CZ, r: 50 };

  private group = new THREE.Group();
  private run = new THREE.Group();
  private cart = new THREE.Group();
  private load = new THREE.Group();
  private ring: InstHandle;
  private crates!: InstBatch;
  private lampMat: THREE.MeshStandardMaterial;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private car: Vehicle | null = null;
  private disposed = false;

  private live = false;
  private timeLeft = 0;
  private caught = 0;
  private liveT = 0;
  private downhill = false;
  private lastDown = false;
  private lastRing = 0;

  constructor(private game: Game) {
    (game as any).countrysideSouthCartTip = this;
    this.group.name = 'countryside-south-cart-tip';
    game.gfx.scene.add(this.group);
    this.group.add(this.run);
    this.run.visible = false;
    this.lampMat = mats.unique({ color: 0x442a08, emissive: 0xffc23f, emissiveIntensity: 0.6, roughness: 0.4 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: true });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // At rest: only the CART neon and the ring. Everything else lives in `run`.
    props.add(this.group, 'neon', { x: CX, y: GY + 3.6, z: CZ - 6, text: 'CART', color: 0xffc23f });
    props.add(this.run, 'lamp', { x: CX - 8, z: CZ - 5 });
    props.add(this.run, 'floodlight', { x: CX + 9, z: CZ - 6 });
    props.add(this.run, 'cones', { x: CX - 6, z: CZ + 6, rotY: 0.4 });
    props.add(this.run, 'stall', { x: CX + 8, z: CZ + 4, rotY: -0.4, text: 'CART STONES', color: 0xc2a13a });

    const mat = mats.std({ vertexColors: true, roughness: 0.95 });

    // Static dressing on the plot: stone slab, scattered rocks, timber beams.
    const staticParts: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(14, 0.2, 10).toNonIndexed();
    slab.translate(CX, GY - 0.1, CZ);
    staticParts.push(tint(slab, 0x9a938a));
    const rockSpots: [number, number, number, number][] = [
      [-5.5, -4, 0.55, 0.7], [5.8, -3.6, 0.45, 2.1], [-6.2, 3.8, 0.4, 1.2],
      [6.4, 3.2, 0.5, 2.8], [-3.4, 4.6, 0.35, 0.4], [3.6, -4.4, 0.38, 1.9],
    ];
    for (const [ox, oz, r, ry] of rockSpots) {
      const g = new THREE.DodecahedronGeometry(r, 0).toNonIndexed();
      g.rotateY(ry); g.scale(1, 0.75, 1); g.translate(CX + ox, GY + r * 0.4, CZ + oz);
      staticParts.push(tint(g, 0x857f76));
    }
    for (let i = 0; i < 3; i++) {
      const g = new THREE.BoxGeometry(2.6, 0.22, 0.3).toNonIndexed();
      g.translate(CX - 5.5, GY + 0.15 + i * 0.24, CZ + 0.6);
      staticParts.push(tint(g, 0x7a5230));
    }
    const staticGeo = mergeGeometries(staticParts, false);
    staticParts.forEach((g) => g.dispose());
    if (staticGeo) {
      this.myGeos.push(staticGeo);
      const mesh = new THREE.Mesh(staticGeo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.run.add(mesh);
    }

    // Tipped timber cart body + load rail: one merged mesh, tipped toward downhill (+x).
    const cartParts: THREE.BufferGeometry[] = [];
    const bed = new THREE.BoxGeometry(3.6, 0.25, 2.2).toNonIndexed();
    bed.translate(0, 0.95, 0);
    cartParts.push(tint(bed, 0x8a5a30));
    for (const sz of [-1.04, 1.04]) {
      const wall = new THREE.BoxGeometry(3.6, 0.9, 0.12).toNonIndexed();
      wall.translate(0, 1.5, sz);
      cartParts.push(tint(wall, 0x9c6a38));
    }
    for (const sx of [-1.74, 1.74]) {
      const wall = new THREE.BoxGeometry(0.12, 0.9, 2.2).toNonIndexed();
      wall.translate(sx, 1.5, 0);
      cartParts.push(tint(wall, 0x9c6a38));
    }
    // Load rail: posts + top bar on the downhill side of the bed.
    for (const rx of [-1.5, -0.5, 0.5, 1.5]) {
      const post = new THREE.BoxGeometry(0.14, 0.7, 0.14).toNonIndexed();
      post.translate(rx, 2.2, 0.95);
      cartParts.push(tint(post, 0x5e3f22));
    }
    const rail = new THREE.BoxGeometry(3.4, 0.14, 0.14).toNonIndexed();
    rail.translate(0, 2.55, 0.95);
    cartParts.push(tint(rail, 0xb4552a));
    // Front timber frame (downhill end) with a crossbar.
    for (const sz of [-0.9, 0.9]) {
      const post = new THREE.BoxGeometry(0.18, 1.5, 0.18).toNonIndexed();
      post.translate(1.95, 1.6, sz);
      cartParts.push(tint(post, 0x6e4a26));
    }
    const cross = new THREE.BoxGeometry(0.18, 0.18, 2.1).toNonIndexed();
    cross.translate(1.95, 2.35, 0);
    cartParts.push(tint(cross, 0x7a5230));
    for (const wx of [-1.3, 1.3]) for (const wz of [-0.85, 0.85]) {
      const wheel = new THREE.CylinderGeometry(0.45, 0.45, 0.26, 12).toNonIndexed();
      wheel.rotateX(Math.PI / 2);
      wheel.translate(wx, 0.45, wz);
      cartParts.push(tint(wheel, 0x3a332c));
    }
    const handle = new THREE.BoxGeometry(1.3, 0.12, 0.12).toNonIndexed();
    handle.translate(-2.2, 1.15, 0);
    cartParts.push(tint(handle, 0x6e4a26));
    const cartGeo = mergeGeometries(cartParts, false);
    cartParts.forEach((g) => g.dispose());
    if (cartGeo) {
      this.myGeos.push(cartGeo);
      const mesh = new THREE.Mesh(cartGeo, mat);
      mesh.castShadow = true; mesh.receiveShadow = true;
      this.cart.add(mesh);
    }
    // Front lamp on the unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8).toNonIndexed();
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(1.95, 2.35, 0);
    this.cart.add(lamp);
    this.cart.position.set(CX, GY + 0.12, CZ);
    this.cart.rotation.z = 0.14; // tipped downhill
    this.run.add(this.cart);

    // The load: stones on one merged mesh, sliding downhill (+x) with the shift.
    const loadParts: THREE.BufferGeometry[] = [];
    const stoneSpots: [number, number, number, number][] = [
      [-0.9, -0.5, 0.6, 0.2], [0.9, -0.5, 1.1, 1.4], [-0.9, 0.5, 2.0, 0.8], [0.9, 0.5, 0.8, 2.6], [0, 0, 1.8, 1.0],
    ];
    for (const [sx, sz, ry, rz] of stoneSpots) {
      const g = new THREE.DodecahedronGeometry(0.46, 0).toNonIndexed();
      g.rotateY(ry); g.rotateZ(rz); g.scale(1, 0.82, 1);
      g.translate(sx, 1.45, sz);
      loadParts.push(tint(g, 0x97928a));
    }
    const loadGeo = mergeGeometries(loadParts, false);
    loadParts.forEach((g) => g.dispose());
    if (loadGeo) {
      this.myGeos.push(loadGeo);
      const mesh = new THREE.Mesh(loadGeo, mat);
      mesh.castShadow = true;
      this.load.add(mesh);
    }
    // Gold marker bar on the load: same unique emissive material as the front lamp.
    const barGeo = new THREE.BoxGeometry(1.6, 0.1, 0.14).toNonIndexed();
    this.myGeos.push(barGeo);
    const bar = new THREE.Mesh(barGeo, this.lampMat);
    bar.position.set(0, 2.05, 0);
    this.load.add(bar);
    this.cart.add(this.load);

    // Crates: one SharedInst batch, kept out of the driving lanes.
    this.crates = inst.batch('box', 6, { owner: this.run, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1) });
    this.crates.visible = false;
    const m = new THREE.Matrix4();
    const crateSpots: [number, number][] = [[-4.6, 4.6], [-3.4, 4.9], [-4.6, 6.1], [5.4, -4.6], [6.6, -4.4], [5.4, -3.4]];
    crateSpots.forEach(([ox, oz], i) => {
      m.makeTranslation(CX + ox, GY + 0.5, CZ + oz);
      this.crates.setMatrixAt(i, m);
      this.crates.setColorAt(i, new THREE.Color(i % 2 ? 0xa8763a : 0x8a5a30));
    });
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = DURATION;
    this.caught = 0;
    this.liveT = 0;
    this.downhill = false;
    this.lastDown = false;
    this.lastRing = 0;
    this.run.visible = true;
    this.crates.visible = true;
    this.lampMat.emissiveIntensity = 0.6;
    if (!this.car) {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 15, GY + 0.9, CZ + 8), -Math.PI / 2, 0xb4552a);
      this.car.input.handbrake = true;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'countryside-south-cart-tip', text: 'Catch the cart load on the downhill shift' });
    this.game.hud.toast('SHIFT CATCH', `Catch ${NEED} downhill shifts - 150 seconds`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.run.visible = false;
    this.crates.visible = false;
    this.load.position.set(0, 0, 0);
    this.load.rotation.z = 0;
    this.lampMat.emissiveIntensity = 0.6;
    this.ring.set(CX, GY + 0.08, CZ, 3);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.lastRing = 0xffd23f;
    this.setHud('');
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) {
      this.game.removeVehicle(this.car);
    }
    this.car = this.car && this.game.player.vehicle === this.car ? this.car : null;
  }

  busy(): boolean { return this.live; }

  private catchShift() {
    if (!this.live || this.disposed) return;
    if (!this.downhill) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('UPHILL CATCH', '-10 seconds - wait for the downhill shift');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
      if (this.timeLeft <= 0) this.failTip();
      return;
    }
    this.caught++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cart shift catch' });
    this.game.hud.toast(`SHIFT CAUGHT ${this.caught}/${NEED}`, `+${PAY.petty} dollars on the downhill`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    if (this.caught >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cart shift banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'countryside-south-cart-tip' });
      this.game.hud.toast('LOAD BANKED', `+${PAY.job} dollars - ${NEED} clean shift catches`);
      this.stop();
    }
  }

  private failTip() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'countryside-south-cart-tip' });
    this.game.hud.toast('SHIFT ENDED', 'The load settled - start a new tip at the CART sign');
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;

    if (!this.live) {
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'countryside-south-cart-tip-start', x: CX, y: GY + 1, z: CZ, r: 5, priority: 4,
          label: `Start a shift catch - 150 s, ${NEED} catches pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.failTip(); return; }
    this.liveT += d;
    const phase = (this.liveT / PERIOD) * Math.PI * 2;
    const shift = Math.sin(phase); // -1..1, downhill = moving toward +x
    this.downhill = Math.cos(phase) > 0.25;
    this.load.position.x = shift * 1.1;
    this.load.rotation.z = -shift * 0.08;
    if (this.downhill !== this.lastDown) {
      this.lastDown = this.downhill;
      this.lampMat.emissiveIntensity = this.downhill ? 2.4 : 0.6;
      const col = this.downhill ? 0x3cdc5a : 0xff4444;
      if (col !== this.lastRing) { this.lastRing = col; this.ring.setColor(col); }
    }
    this.ring.setVisible(true);
    this.game.frameBlips.push(this.blip);
    this.setHud(`SHIFT CATCH ${this.caught}/${NEED} - ${this.downhill ? 'DOWNHILL - catch now' : 'uphill - wait'} - ${Math.ceil(this.timeLeft)}s`);

    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'countryside-south-cart-tip-catch', x: CX, y: GY + 1, z: CZ, r: 4, priority: 6,
        label: this.downhill ? `Catch the shift - +${PAY.petty} dollars` : `Catch the shift - uphill, -10 s`,
        act: () => this.catchShift(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, caught: this.caught, downhill: this.downhill, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.ring.remove();
    this.crates.dispose();
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    delete (this.game as any).countrysideSouthCartTip;
  }
}
