import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type ModelDef, type LookKind } from '../entities/CharacterModel';

// Sunset Shore: a coconut cart rolls the z = 381 pavement south of street z = 369.
// The fun is: the roll is the stall - a coconut only counts while the cart is rolling,
// so you sell on the roll, not at rest. A paused or parked sale still pays, but slowly.
const HOME_X = 205, CZ = 381;
const X0 = 188, X1 = 222, SPEED = 1.7, DWELL = 2.5;
const NEED = 6, AUTO_S = 300, NEAR = 300;
const TEAL = 0x12b5a6, GOLD = 0xffd23f;

export class SunsetShoreCoconutCart implements System {
  static anchor = { x: HOME_X, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // cart + peds: hidden at rest, shown only while a roll is live
  private cart = new THREE.Group();
  private cartMat = mats.std({ vertexColors: true, roughness: 0.7 }); // one shared material: every standing / cart part is vertex-coloured
  private cartMesh: THREE.Mesh | null = null;
  private staticMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private vendor: CharacterModel;
  private queuer: CharacterModel;
  private blip: Blip = { x: HOME_X, z: CZ, color: '#12b5a6', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private joined = false;
  private rolling = false;
  private moving = false;
  private sales = 0;
  private timeLeft = 0;
  private autoT = 8;
  private checkAcc = 0;
  private dwell = 0;
  private dir = 1;
  private cartX = HOME_X;
  private runShown = false;
  private lastCartX = NaN;
  private lastCartRot = NaN;
  private lastRing = -1;
  private lastVendorX = NaN;
  private lastVendorRot = NaN;

  constructor(private game: Game) {
    (game as any).sunsetShoreCoconutCart = this;
    this.group.name = 'sunset-shore-coconut-cart';
    game.gfx.scene.add(this.group);
    // At rest: only the COCONUT sign and one ring. Cart and peds appear only during a roll.
    props.add(this.group, 'neon', { x: HOME_X, y: 3.0, z: CZ - 2.5, rotY: Math.PI, text: 'COCONUT', color: TEAL });
    this.runGroup.name = 'sunset-shore-coconut-cart-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.ring = inst.add('ring', { x: HOME_X, y: 0.06, z: CZ, scale: 2.5, color: TEAL, owner: this.group });
    this.buildCart();
    this.buildStatic();
    this.vendor = this.makePed(MODELS.man, 'worker', false, 0.31);
    this.queuer = this.makePed(MODELS.woman, 'beach', true, 0.73);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ff5e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'coconutcart', name: 'COCONUT CART', glyph: 'C', bg: '#0e8f80',
      rows: () => [
        { t: 'Coconut cart', s: this.live ? `Rolling - ${this.sales}/${NEED} sales` : 'Parked at 205, 381 - roll next in a few minutes', c: '#8ff5e8' },
        { t: 'Sell on the roll', s: `${PAY.petty} dollars each, ${NEED} rolling sales pays ${PAY.job} dollars`, act: () => { if (!this.live) this.start(); } },
      ],
    });
  }

  private makePed(model: ModelDef, look: LookKind, female: boolean, seed: number): CharacterModel {
    const m = new CharacterModel(model);
    try { m.applyLook(randomLook(look, female, () => seed)); } catch { /* default look */ }
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.runGroup.add(m.object);
    return m;
  }

  private paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    const col = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g;
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = this.paint(new THREE.BoxGeometry(w, h, d), hex); g.translate(x, y, z); parts.push(g);
    };
    const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number, rx = 0) => {
      const g = this.paint(new THREE.CylinderGeometry(rt, rb, h, seg), hex);
      if (rx) g.rotateX(rx); g.translate(x, y, z); parts.push(g);
    };
    const sph = (r: number, x: number, y: number, z: number, hex: number) => {
      const g = this.paint(new THREE.SphereGeometry(r, 12, 9), hex); g.translate(x, y, z); parts.push(g);
    };
    box(3.2, 0.12, 1.4, 0, 0.55, 0, 0x6b4423);            // bed
    box(3.0, 0.55, 1.2, 0, 0.85, 0, TEAL);                // counter body
    box(3.1, 0.08, 1.3, 0, 1.16, 0, GOLD);               // counter trim
    box(1.0, 0.5, 0.9, -1.0, 1.45, 0, 0x8a5a2e);         // crate
    box(0.8, 0.4, 0.7, 0.9, 1.4, 0, 0x9c6b35);           // crate 2
    cyl(0.34, 0.34, 0.7, 12, 0, 1.62, 0, 0x7a4a22);      // umbrella pole base
    cyl(0.95, 1.05, 0.12, 12, 0, 2.35, 0, 0xff6b4a);     // canopy
    cyl(0.08, 0.08, 1.7, 8, -1.4, 1.45, 0.55, 0x4a3423); // posts
    cyl(0.08, 0.08, 1.7, 8, 1.4, 1.45, 0.55, 0x4a3423);
    cyl(0.08, 0.08, 1.7, 8, -1.4, 1.45, -0.55, 0x4a3423);
    cyl(0.08, 0.08, 1.7, 8, 1.4, 1.45, -0.55, 0x4a3423);
    box(0.9, 0.35, 0.06, 0.2, 1.85, 0.62, GOLD);         // sign board
    sph(0.16, -0.7, 1.45, 0.3, 0x5a3a1a); sph(0.16, -0.35, 1.42, -0.25, 0x6b4423);
    sph(0.16, 0.7, 1.42, 0.2, 0x5a3a1a); sph(0.16, 1.1, 1.45, -0.2, 0x6b4423);
    sph(0.16, -1.0, 1.75, 0.1, 0x5a3a1a); sph(0.16, 0.9, 1.65, 0.15, 0x6b4423);
    for (const [wx, wz] of [[-1.15, 0.62], [1.15, 0.62], [-1.15, -0.62], [1.15, -0.62]] as const) {
      cyl(0.28, 0.28, 0.12, 14, wx, 0.28, wz, 0x222222, Math.PI / 2); // wheels: same batch, same material
      cyl(0.09, 0.09, 0.16, 8, wx, 0.28, wz, GOLD, Math.PI / 2);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.cartMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.cartMesh = mesh;
      this.cart.add(mesh);
    }
    this.setCart(HOME_X, 0);
    this.runGroup.add(this.cart);
    this.placePeds(false);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = this.paint(new THREE.BoxGeometry(w, h, d), hex); g.translate(x, y, z); parts.push(g);
    };
    const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number, rx = 0) => {
      const g = this.paint(new THREE.CylinderGeometry(rt, rb, h, seg), hex);
      if (rx) g.rotateX(rx); g.translate(x, y, z); parts.push(g);
    };
    const sph = (r: number, x: number, y: number, z: number, hex: number) => {
      const g = this.paint(new THREE.SphereGeometry(r, 12, 9), hex); g.translate(x, y, z); parts.push(g);
    };
    cyl(0.05, 0.05, 1.1, 8, HOME_X + 3.2, 0.55, CZ - 1.7, TEAL); // queue rail
    cyl(0.05, 0.05, 1.1, 8, HOME_X + 5.8, 0.55, CZ - 1.7, TEAL);
    box(2.7, 0.08, 0.08, HOME_X + 4.5, 1.1, CZ - 1.7, GOLD);
    sph(0.16, HOME_X + 4.2, 0.16, CZ + 1.3, 0x5a3a1a); sph(0.16, HOME_X + 4.6, 0.16, CZ + 1.5, 0x6b4423);
    sph(0.16, HOME_X + 4.4, 0.34, CZ + 1.4, 0x5a3a1a); sph(0.16, HOME_X + 4.0, 0.16, CZ + 1.6, 0x6b4423);
    box(0.9, 0.55, 0.7, HOME_X + 4.4, 0.28, CZ + 1.4, 0x8a5a2e); // coconut crate
    box(0.5, 0.5, 0.5, HOME_X + 2.6, 0.25, CZ + 1.2, GOLD); // stool
    cyl(0.05, 0.05, 1.8, 8, HOME_X - 3.2, 0.9, CZ + 1.4, 0x4a3423); // sign post
    box(1.1, 0.55, 0.06, HOME_X - 3.2, 1.85, CZ + 1.4, TEAL);
    box(1.0, 0.45, 0.6, HOME_X - 2.2, 0.22, CZ - 2.2, 0x3d6b35); // planters
    box(1.0, 0.45, 0.6, HOME_X + 6.8, 0.22, CZ - 2.2, 0x3d6b35);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.cartMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.staticMesh = mesh;
    this.group.add(mesh);
  }

  private setCart(x: number, rot: number) {
    if (x === this.lastCartX && rot === this.lastCartRot) return;
    this.lastCartX = x; this.lastCartRot = rot;
    this.cart.position.set(x, 0, CZ); this.cart.rotation.y = rot;
  }

  private setRun(v: boolean) {
    if (v === this.runShown) return;
    this.runShown = v; this.runGroup.visible = v;
  }

  private setRingColor(hex: number) {
    if (hex === this.lastRing) return;
    this.lastRing = hex; this.ring.setColor(hex);
  }

  private placePeds(moving: boolean) {
    const vendor = this.vendor, queuer = this.queuer;
    if (!vendor || !queuer || !vendor.object || !queuer.object) return; // peds not built yet (buildCart runs before makePed): never throw
    const vx = this.cartX + this.dir * 1.3;
    vendor.object.position.set(vx, 0, CZ - 1.2);
    vendor.object.rotation.y = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    queuer.object.position.set(HOME_X + 1.6, 0, CZ - 1.0);
    queuer.object.rotation.y = Math.PI;
    if (moving) { try { vendor.locomote(SPEED, 0.15); } catch { /* clip optional */ } }
    else { try { vendor.play('idle', 0.15); } catch { /* clip optional */ } }
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true; this.joined = false; this.sales = 0;
    this.setRun(true);
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.checkAcc = 0; this.dwell = 0; this.dir = 1; this.cartX = HOME_X; this.moving = true;
    this.setCart(HOME_X, 0);
    this.setRingColor(GOLD);
    this.game.hud.toast('COCONUT ROLL!', `${NEED} rolling sales pays ${PAY.job} dollars - sell while it rolls`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-shore-coconut', text: 'Sell coconuts on the roll' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(HOME_X, 1, CZ) });
    this.placePeds(true);
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.joined = false; this.moving = false; this.rolling = false;
    this.setRun(false);
    this.autoT = AUTO_S; this.cartX = HOME_X;
    this.setCart(HOME_X, 0);
    this.setRingColor(TEAL);
    this.setHud('');
    this.placePeds(false);
  }

  busy(): boolean { return this.live; }

  private sell() {
    if (this.disposed || this.joined === false) this.joined = true;
    if (this.live && this.rolling) {
      this.sales++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'coconut roll sale' });
      this.game.hud.toast('COCONUT SOLD!', `+${PAY.petty} dollars - ${this.sales}/${NEED} on the roll`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(this.cartX, 1, CZ) });
      if (this.sales >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'coconut stall banked' });
        this.game.hud.toast('STALL BANKED!', `${NEED} rolling sales - +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-shore-coconut' });
        this.stop();
      }
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'coconut resting sale' });
    this.game.hud.toast(this.live ? 'CART PAUSED' : 'RESTING SALE', `+${PAY.petty} dollars - slow sale, it only counts on the roll`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(this.cartX, 1, CZ) });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - HOME_X) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return; // far: no work, group left as-is (never hidden within 60 m)
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (!this.live) {
      this.autoT -= d;
      if (this.autoT <= 0) this.start();
    }
    if (this.live) {
      this.game.frameBlips.push(this.blip);
      // 10 Hz roll check only while live: sampled `rolling` drives the offer hold.
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.rolling = this.moving;
        this.setRingColor(this.rolling ? GOLD : TEAL);
      }
      if (this.dwell > 0) {
        this.dwell -= d;
        if (this.dwell <= 0) { this.dir = -this.dir; this.moving = true; this.placePeds(true); }
      } else {
        this.moving = true;
        this.cartX += this.dir * SPEED * d;
        if (this.cartX >= X1) { this.cartX = X1; this.dwell = DWELL; this.moving = false; this.placePeds(false); }
        else if (this.cartX <= X0) { this.cartX = X0; this.dwell = DWELL; this.moving = false; this.placePeds(false); }
        this.setCart(this.cartX, this.dir > 0 ? 0 : Math.PI);
        const vx = this.cartX + this.dir * 1.3, vrot = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
        if (vx !== this.lastVendorX || vrot !== this.lastVendorRot) {
          this.lastVendorX = vx; this.lastVendorRot = vrot;
          if (this.vendor?.object) { this.vendor.object.position.set(vx, 0, CZ - 1.2); this.vendor.object.rotation.y = vrot; }
        }
      }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-shore-coconut' }); this.stop(); return; }
      this.setHud(`COCONUT ROLL ${this.sales}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.rolling ? 'SELL NOW' : 'cart paused'}`);
    } else {
      this.setHud('');
    }
    if (this.live && this.vendor && this.queuer && (cam.x - HOME_X) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) { this.vendor.update(d); this.queuer.update(d); }
    const p = this.game.player.position;
    const nearCart = (p.x - this.cartX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.live && !this.game.player.vehicle && !this.game.dead && nearCart) {
      const onRoll = this.live && this.rolling;
      (this.game as any).interact?.offer({
        id: 'sunset-shore-coconut', x: this.cartX, y: 1, z: CZ, r: 5, priority: 6,
        hold: onRoll ? 1 : 10,
        label: onRoll ? `Sell a coconut on the roll - hold, +${PAY.petty} dollars (${this.sales}/${NEED})` : `Sell a coconut - hold 10 s, +${PAY.petty} dollars (no roll bonus)`,
        act: () => this.sell(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live, visible: this.group.visible, rolling: this.rolling, sales: this.sales, need: NEED, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), cartX: Math.round(this.cartX), joined: this.joined };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.cartMesh?.geometry.dispose(); this.staticMesh?.geometry.dispose(); // geometries only: cartMat is shared
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sunsetShoreCoconutCart;
  }
}
