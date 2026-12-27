import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1060, CZ = -1028;          // mine slope centre
const FACE_X = 1072;                  // rich seam / loading face (east)
const BANK_X = 1032;                  // haul-out bank (west)
const NEAR = 300;
const SHIFT_S = 360;                  // 6 minutes
const GOAL = 4;                       // rich carts to finish
const RICH = 6;                       // ore needed for a rich cart
const MAX_ORE = 12;
const OPEN_H = 7, CLOSE_H = 17;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class OreCartGreed implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private oreBatch: InstBatch | null = null;
  private cart: THREE.Group | null = null;
  private truck: Vehicle | null = null;
  private blip: Blip = { x: FACE_X, z: CZ, color: '#ffb830', size: 8 };
  private lastRiskShown = -1;

  private shift = false;
  private ore = 0;
  private banked = 0;          // rich carts banked this shift
  private carts = 0;           // any carts banked
  private totalOre = 0;
  private stay = 0;            // seconds this cart has been sitting loaded
  private timeLeft = SHIFT_S;
  private acc = 0;
  private oreShown = -1;

  constructor(private game: Game) {
    (game as any).oreCartGreed = this;
    this.group.name = 'ore-cart-greed';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud region unavailable */ }
    this.spawnTruck();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 26;
  }

  private build() {
    const gy = this.ground(CX, CZ);
    // Mine face: tilted rock wall + timber supports, merged, two materials.
    const rockParts: THREE.BufferGeometry[] = [];
    const timberParts: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(14, 9, 2).toNonIndexed();
    wall.translate(FACE_X + 3, gy + 4.2, CZ); rockParts.push(wall);
    const cap = new THREE.BoxGeometry(16, 1.2, 3.4).toNonIndexed();
    cap.translate(FACE_X + 3, gy + 8.8, CZ); rockParts.push(cap);
    for (let i = 0; i < 4; i++) {
      const post = new THREE.BoxGeometry(0.5, 7.4, 0.5).toNonIndexed();
      post.translate(FACE_X - 1.5 + i * 3.4, gy + 3.7, CZ - 2.2); timberParts.push(post);
      const beam = new THREE.BoxGeometry(13, 0.45, 0.45).toNonIndexed();
      beam.translate(FACE_X + 2.5, gy + 6.6 - i * 1.4, CZ - 2.2); timberParts.push(beam);
    }
    this.addMerged(rockParts, mats.std({ color: 0x6b5a44, roughness: 1 }));
    this.addMerged(timberParts, mats.std({ color: 0x7a5228, roughness: 0.9 }));
    // Rails + sleepers running west from the face to the bank.
    const railParts: THREE.BufferGeometry[] = [];
    for (const dz of [-0.8, 0.8]) {
      const rail = new THREE.BoxGeometry(38, 0.18, 0.18).toNonIndexed();
      rail.translate(BANK_X + 20, gy + 0.25, CZ + dz); railParts.push(rail);
    }
    const sleeperParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const s = new THREE.BoxGeometry(0.5, 0.14, 2.6).toNonIndexed();
      s.translate(BANK_X + 3 + i * 2.8, gy + 0.1, CZ); sleeperParts.push(s);
    }
    this.addMerged(railParts, mats.std({ color: 0x8a8f96, roughness: 0.35, metalness: 0.8 }));
    this.addMerged(sleeperParts, mats.std({ color: 0x5a4230, roughness: 1 }));
    // Dressing: gantry + neon over the bank, crates, barrels, lamps.
    props.add(this.group, 'gantry', { x: BANK_X, z: CZ - 5, text: 'ORE BANK', color: 0xffb830 });
    props.add(this.group, 'neon', { x: FACE_X - 4, y: this.ground(FACE_X - 4, CZ - 4) + 4.2, z: CZ - 4, text: 'ORE', color: 0xffb830 });
    props.add(this.group, 'crates', { x: BANK_X + 3, z: CZ + 5, rotY: 0.3, color: 0xffb830 });
    props.add(this.group, 'crates', { x: FACE_X - 6, z: CZ + 4.5, rotY: -0.4, color: 0xffb830 });
    props.add(this.group, 'barrels', { x: BANK_X - 4, z: CZ + 4, color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: BANK_X + 1, z: CZ - 3 });
    props.add(this.group, 'floodlight', { x: FACE_X - 5, z: CZ - 4.5 });
    props.add(this.group, 'cones', { x: BANK_X - 8, z: CZ + 3.5, rotY: Math.PI / 2 });
    // The ore cart: bed + wheels, kept as its own group so it can bob when loaded.
    const cartParts: THREE.BufferGeometry[] = [];
    const bed = new THREE.BoxGeometry(2.6, 0.5, 1.6).toNonIndexed();
    bed.translate(0, 0.75, 0); cartParts.push(bed);
    const rim = new THREE.BoxGeometry(2.7, 0.5, 0.12).toNonIndexed();
    rim.translate(0, 1.15, 0.78); cartParts.push(rim);
    const rim2 = rim.clone(); rim2.translate(0, 0, -1.56); cartParts.push(rim2);
    const geo = mergeGeometries(cartParts, false);
    cartParts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a3a1e, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.cart = new THREE.Group();
      this.cart.position.set(FACE_X - 2, this.ground(FACE_X - 2, CZ) + 0.15, CZ);
      this.cart.add(mesh);
      for (const [dx, dz] of [[-0.9, 0.85], [0.9, 0.85], [-0.9, -0.85], [0.9, -0.85]] as const) {
        const wg = new THREE.CylinderGeometry(0.42, 0.42, 0.22, 12).rotateX(Math.PI / 2);
        this.myGeos.push(wg);
        const wheel = new THREE.Mesh(wg, mats.std({ color: 0x222222, roughness: 0.8 }));
        wheel.position.set(dx, 0.42, dz);
        this.cart.add(wheel);
      }
      this.group.add(this.cart);
    }
    // Ore lumps: one batch of 12, shown count = current load.
    this.oreBatch = inst.batch('box', MAX_ORE, { owner: this.group, base: _m.clone().makeScale(0.5, 0.42, 0.5) });
    this.oreBatch.count = 0;
    this.ring = inst.add('ringThin', { x: FACE_X - 2, y: gy + 0.12, z: CZ, scale: 3.2, color: 0xffb830, owner: this.group });
  }

  private addMerged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnTruck() {
    try {
      const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(BANK_X - 2, this.ground(BANK_X - 2, CZ - 7) + 0.9, CZ - 7), Math.PI / 2, 0xb05a1e);
      v.input.handbrake = true;
      this.truck = v;
    } catch { /* local cart + props still carry the scene */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  busy(): boolean { return this.shift; }

  start() {
    if (this.disposed || this.shift) return;
    this.shift = true;
    this.ore = 0; this.banked = 0; this.carts = 0; this.totalOre = 0;
    this.stay = 0; this.timeLeft = SHIFT_S; this.acc = 0;
    this.refreshOre();
    this.game.hud.toast('ORE SHIFT', `Bank ${GOAL} rich carts in ${SHIFT_S / 60} min`);
    this.game.bus.emit('mission', { kind: 'start', id: 'ore-cart-greed', text: 'Fill the cart, haul it out' });
  }

  stop() {
    if (!this.shift) return;
    this.shift = false;
    this.ore = 0; this.stay = 0;
    this.refreshOre();
    this.setHud('');
  }

  private loadOre() {
    if (!this.shift) return;
    if (this.ore >= MAX_ORE) { this.game.hud.toast('CART FULL', 'Haul it out before the roof falls'); return; }
    this.ore++;
    this.refreshOre();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private bankCart() {
    if (!this.shift) return;
    if (this.ore === 0) { // empty cart costs 10 s
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('EMPTY CART', 'Cost 10 seconds - load some ore first');
      return;
    }
    const rich = this.ore >= RICH;
    const pay = this.ore * 12 + (rich ? 30 : 0);
    this.game.bus.emit('cash', { amount: pay, reason: 'ore cart haul' });
    this.carts++; this.totalOre += this.ore;
    if (rich) this.banked++;
    this.game.hud.toast(rich ? 'RICH CART BANKED' : 'CART BANKED', `+${pay} dollars  ${this.banked}/${GOAL} rich`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 });
    this.ore = 0; this.stay = 0;
    this.refreshOre();
    if (this.banked >= GOAL) {
      const bonus = PAY.job + this.totalOre * 4;
      this.game.bus.emit('cash', { amount: bonus, reason: 'ore shift complete' });
      this.game.hud.toast('SHIFT DONE', `${GOAL} rich carts - bonus +${bonus} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'ore-cart-greed' });
      this.saveBest();
      this.stop();
    }
  }

  private collapse() {
    const lost = this.ore;
    this.ore = 0; this.stay = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.refreshOre();
    this.game.hud.toast('ROOF CAVE-IN', `${lost} ore lost - cost 10 seconds`);
    try { this.game.wanted.addHeat(20); } catch { /* wanted unavailable */ }
  }

  private risk(): number {
    // 0..1 collapse pressure: deep loads and long stays both push it up.
    return Math.min(1, (this.ore / MAX_ORE) * 0.7 + Math.min(this.stay, 40) / 40 * 0.3);
  }

  private refreshOre() {
    if (this.oreShown === this.ore || !this.oreBatch) return;
    this.oreShown = this.ore;
    this.oreBatch.count = this.ore;
    const cy = this.cart ? this.cart.position.y + 1.25 : this.ground(FACE_X - 2, CZ) + 1.4;
    for (let i = 0; i < this.ore; i++) {
      const layer = Math.floor(i / 6), slot = i % 6;
      _m.makeTranslation(FACE_X - 3.1 + (slot % 3) * 1.1, cy + layer * 0.5, CZ - 0.55 + Math.floor(slot / 3) * 1.1);
      this.oreBatch.setMatrixAt(i, _m);
      this.oreBatch.setColorAt(i, _c.setHex(i % 3 === 0 ? 0xffc53d : 0x8a7a5e));
    }
  }

  private saveBest() {
    try { localStorage.setItem('havocbay-ore-cart-greed', JSON.stringify({ best: this.banked })); } catch { /* private mode */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const open = this.open();
    if (this.shift && !open) { this.game.hud.toast('SHIFT OVER', 'Mine opens 07:00-17:00'); this.stop(); }

    // Blip: face while filling, bank once loaded.
    if (this.shift) {
      this.blip.x = this.ore > 0 ? BANK_X : FACE_X;
      this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    }

    // One offer, dressed by context.
    if (!this.game.dead && this.game.player) {
      const atFace = Math.hypot(p.x - FACE_X, p.z - CZ) < 9;
      const atBank = Math.hypot(p.x - BANK_X, p.z - CZ) < 9;
      if (!this.shift && open && atFace) {
        (this.game as any).interact?.offer({
          id: 'ore-cart-greed', x: FACE_X, y: this.ground(FACE_X, CZ) + 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
          label: `Start ore shift - bank ${GOAL} rich carts`,
          act: () => this.start(),
        });
      } else if (this.shift && atFace && this.ore < MAX_ORE) {
        (this.game as any).interact?.offer({
          id: 'ore-cart-greed', x: FACE_X, y: this.ground(FACE_X, CZ) + 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
          label: `Load ore ${this.ore}/${MAX_ORE} - risk ${Math.round(this.risk() * 100)}%`,
          act: () => this.loadOre(),
        });
      } else if (this.shift && atBank) {
        (this.game as any).interact?.offer({
          id: 'ore-cart-greed', x: BANK_X, y: this.ground(BANK_X, CZ) + 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
          label: this.ore > 0 ? `Haul out - bank ${this.ore} ore${this.ore >= RICH ? ' (rich)' : ''}` : 'Bank empty cart - costs 10 seconds',
          act: () => this.bankCart(),
        });
      }
    }

    // 1 Hz shift logic: clock, stay, collapse roll (only while a shift is live).
    if (this.shift) {
      this.acc += d;
      if (this.acc >= 1) {
        this.acc -= 1;
        this.timeLeft--;
        if (this.ore > 0) this.stay++;
        if (this.timeLeft <= 0) {
          this.game.hud.toast('SHIFT FAILED', `${this.banked}/${GOAL} rich carts banked`);
          this.game.bus.emit('mission', { kind: 'fail', id: 'ore-cart-greed' });
          this.stop();
        } else if (this.ore > 0) {
          const chance = (this.ore / MAX_ORE) ** 2 * 0.12 + this.ore * 0.004;
          if (Math.random() < chance) this.collapse();
        }
        const r = Math.round(this.risk() * 100);
        if (r !== this.lastRiskShown && this.ring) {
          this.lastRiskShown = r;
          this.ring.setColor(this.ore === 0 ? 0xffb830 : r > 66 ? 0xff4433 : r > 33 ? 0xffc833 : 0x66ff99);
        }
      }
      const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
      this.setHud(this.ore > 0
        ? `ORE ${this.ore}/${MAX_ORE} - ${this.banked}/${GOAL} rich - ${mm}:${ss < 10 ? '0' : ''}${ss} - risk ${Math.round(this.risk() * 100)}%`
        : `Load the cart - ${this.banked}/${GOAL} rich - ${mm}:${ss < 10 ? '0' : ''}${ss} left`);
    } else {
      this.setHud(open ? '' : '');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.shift, visible: this.group.visible, ore: this.ore, banked: this.banked, carts: this.carts, timeLeft: this.timeLeft, risk: Math.round(this.risk() * 100) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.oreBatch?.dispose();
    this.oreBatch = null;
    this.ring?.remove();
    this.ring = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).oreCartGreed;
  }
}
