import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 689, CZ = -131;
const NEAR = 300;
const RUN_TIME = 300;
const LOT = { x0: 664, x1: 714, z0: -155, z1: -107 };
const KINDS = ['sedan', 'taxi', 'van', 'suv', 'hatchback-sports'].filter((k) => k in VEHICLE_SPECS);

interface Cust { x: number; z: number; model: CharacterModel; phase: number; wait: number; servedT: number; lastLight: number; }
interface Route { x0: number; z0: number; x1: number; z1: number; yaw: number; }

const _m = new THREE.Matrix4();

export class StreetVendorDash implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private cart = new THREE.Group();
  private customers: Cust[] = [];
  private cars: (Vehicle | null)[] = [];
  private spawnT = 0;
  private rings: InstBatch | null = null;
  private cartRing: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a4e', size: 9 };
  private running = false;
  private timeLeft = 0;
  private sales = 0;
  private cx = CX; private cz = CZ; private yaw = 0;
  private hitCd = 0;
  private paid8 = false; private paid10 = false;
  private lastCartX = 0; private lastCartZ = 0;
  private homeYaw = 0;

  constructor(private game: Game) {
    (game as any).streetVendorDash = this;
    this.group.name = 'street-vendor-dash';
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildCart();
    this.cartRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xff5a4e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  busy() { return this.running; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 21; }

  private buildStatic() {
    const spots: [number, number, number, string][] = [
      [668, -122, Math.PI / 2, 'NOODLES'], [668, -140, Math.PI / 2, 'SOUP'],
      [710, -122, -Math.PI / 2, 'TASTIES'], [710, -140, -Math.PI / 2, 'DRINKS'],
      [689, -110, Math.PI, 'GRILL'], [689, -152, 0, 'JUICE'],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, z, ry, t] = spots[i];
      props.add(this.group, 'stall', { x, z, rotY: ry, text: t, color: i % 2 ? 0xff8a3d : 0x2f8f5b });
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      const fx = x + Math.sin(ry) * 2.2, fz = z + Math.cos(ry) * 2.2;
      m.object.position.set(fx, 0, fz);
      m.object.rotation.y = ry + Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.customers.push({ x: fx, z: fz, model: m, phase: i * 3.1, wait: 0, servedT: 0, lastLight: -1 });
    }
    for (let i = 0; i < 8; i++) {
      const x = LOT.x0 + 2 + i * 6.5;
      props.add(this.group, 'cones', { x, z: LOT.z1 - 1, rotY: 0.2 * i });
      props.add(this.group, 'cones', { x: LOT.x0 + 2 + (7 - i) * 6.5, z: LOT.z0 + 1, rotY: -0.15 * i });
    }
    props.add(this.group, 'lamp', { x: LOT.x0 + 1, z: LOT.z0 + 1 });
    props.add(this.group, 'lamp', { x: LOT.x1 - 1, z: LOT.z1 - 1 });
    props.add(this.group, 'floodlight', { x: LOT.x0 + 1, z: LOT.z1 - 1, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: LOT.x1 - 1, z: LOT.z0 + 1, rotY: -Math.PI / 2 });
    props.add(this.group, 'crates', { x: LOT.x0 + 3, z: CZ - 4, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: LOT.x1 - 3, z: CZ + 4, rotY: -0.2, color: 0x2a6fd8 });
    props.add(this.group, 'cart', { x: LOT.x1 - 4, z: CZ - 8, rotY: 0.4, color: 0xffd23f });
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, parent: THREE.Object3D) {
    const g = new THREE.BoxGeometry(w, h, d); this.myGeos.push(g);
    const mesh = new THREE.Mesh(g, mats.std({ color, roughness: 0.75 }));
    mesh.position.set(x, y, z); mesh.castShadow = false; mesh.receiveShadow = true;
    parent.add(mesh); return mesh;
  }

  private buildCart() {
    const c = this.cart;
    this.box(1.9, 0.35, 1.15, 0, 0.55, 0, 0xb03a2a, c);
    this.box(1.9, 0.45, 0.08, 0, 0.85, 0.55, 0x8a2a1e, c);
    this.box(1.9, 0.45, 0.08, 0, 0.85, -0.55, 0x8a2a1e, c);
    this.box(0.08, 0.45, 1.15, 0.95, 0.85, 0, 0x8a2a1e, c);
    this.box(0.08, 0.45, 1.15, -0.95, 0.85, 0, 0x8a2a1e, c);
    this.box(1.7, 0.22, 1.0, 0, 1.0, 0, 0xffd23f, c);
    this.box(1.2, 0.3, 0.9, -0.2, 1.2, 0, 0x2f8f5b, c);
    this.box(0.5, 0.28, 0.5, 0.55, 1.18, 0.15, 0xe86a2a, c);
    for (const [wx, wz] of [[-0.7, 0.62], [0.7, 0.62], [-0.7, -0.62], [0.7, -0.62]] as const) {
      const g = new THREE.CylinderGeometry(0.28, 0.28, 0.14, 12); this.myGeos.push(g);
      const wheel = new THREE.Mesh(g, mats.std({ color: 0x1a1a1e, roughness: 0.9 }));
      wheel.rotation.z = Math.PI / 2; wheel.position.set(wx, 0.28, wz); c.add(wheel);
    }
    for (const px of [-0.8, 0.8]) for (const pz of [-0.48, 0.48]) this.box(0.07, 1.05, 0.07, px, 1.6, pz, 0x6b4a2a, c);
    for (let i = 0; i < 5; i++) this.box(0.42, 0.06, 1.14, -0.82 + i * 0.41, 2.14, 0, i % 2 ? 0xf5efe0 : 0xd8322a, c);
    this.box(0.9, 0.07, 0.07, 0, 1.0, 0.75, 0x6b4a2a, c);
    c.position.set(CX, 0, CZ);
    this.group.add(c);
  }

  private start() {
    if (this.running || !this.open() || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'street vendor entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`); return;
    }
    this.running = true; this.timeLeft = RUN_TIME; this.sales = 0;
    this.paid8 = false; this.paid10 = false; this.hitCd = 0;
    this.cx = CX; this.cz = CZ; this.yaw = this.homeYaw = 0;
    this.clearCars();
    for (const cu of this.customers) { cu.phase = Math.random() * 18; cu.servedT = 0; }
    this.spawnT = 0.5;
    this.game.bus.emit('mission', { kind: 'start', id: 'street-vendor-dash', text: 'Push the cart, serve customers before their lights turn' });
    this.game.hud.toast('VENDOR DASH', 'Push with W/S and A/D - serve before the light turns red');
  }

  private stop(done: boolean) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.clearCars();
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'street-vendor-dash' });
    this.game.hud.toast(done ? 'DASH DONE' : 'DASH OVER', done ? `${this.sales} sales` : 'Cart parked');
  }

  private clearCars() {
    for (let i = 0; i < this.cars.length; i++) {
      const v = this.cars[i];
      if (v && !v.destroyed && this.game.player.vehicle !== v) { v.input.throttle = 0; v.input.handbrake = true; this.game.removeVehicle(v); }
      this.cars[i] = null;
    }
    this.cars.length = 0;
  }

  private route(): Route {
    const r = Math.floor(Math.random() * 4);
    if (r === 0) return { x0: 630, z0: -113, x1: 752, z1: -113, yaw: Math.PI / 2 };
    if (r === 1) return { x0: 752, z0: -149, x1: 630, z1: -149, yaw: -Math.PI / 2 };
    if (r === 2) return { x0: 671, z0: -172, x1: 671, z1: -92, yaw: 0 };
    return { x0: 707, z0: -92, x1: 707, z1: -172, yaw: Math.PI };
  }

  private spawnCar() {
    if (this.cars.length >= 6) return;
    const rt = this.route();
    const kind = KINDS[Math.floor(Math.random() * KINDS.length)] ?? 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(rt.x0, 0.9, rt.z0), rt.yaw, 0x3a5a8a);
    v.driver = 'ai'; v.input.handbrake = false;
    (v as any)._dashRoute = rt;
    this.cars.push(v);
  }

  private driveCars(dt: number) {
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const v = this.cars[i];
      if (!v || v.destroyed) { this.cars.splice(i, 1); continue; }
      const rt = (v as any)._dashRoute as Route | undefined;
      if (!rt) { this.cars.splice(i, 1); continue; }
      const dx = rt.x1 - v.position.x, dz = rt.z1 - v.position.z;
      const dist = Math.hypot(dx, dz);
      const off = Math.atan2(dx, dz) - v.yaw;
      v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
      v.input.handbrake = false;
      v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < 11 ? 0.85 : 0.3;
      if (dist < 8) {
        v.input.throttle = 0; v.input.handbrake = true;
        this.game.removeVehicle(v);
        this.cars.splice(i, 1);
      }
    }
  }

  private lightOf(cu: Cust): number {
    const t = (this.game.time + cu.phase) % 18;
    return t < 8 ? 0 : t < 12 ? 1 : 2; // green, amber, red
  }

  private nearestCust(): Cust | null {
    let best: Cust | null = null, bd = 4.6;
    for (const cu of this.customers) {
      if (cu.servedT > 0) continue;
      const d = Math.hypot(cu.x - this.cx, cu.z - this.cz);
      if (d < bd) { bd = d; best = cu; }
    }
    return best;
  }

  private copNear(): boolean {
    if (this.game.wanted.level < 1) return false;
    for (const v of this.game.vehicles) {
      if (v.kind === 'police' && !v.destroyed && Math.hypot(v.position.x - this.cx, v.position.z - this.cz) < 30) return true;
    }
    return false;
  }

  private serve(cu: Cust) {
    if (!this.running || cu.servedT > 0) return;
    if (this.lightOf(cu) === 2) {
      this.game.hud.toast('LIGHT TURNED RED', 'Customer walked away');
      cu.servedT = 10; cu.lastLight = -2; return;
    }
    const risky = this.copNear();
    const pay = risky ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.sales++;
    cu.servedT = 10; cu.lastLight = -2;
    this.game.bus.emit('cash', { amount: pay, reason: risky ? 'risky street sale' : 'street vendor sale' });
    this.game.hud.toast('SALE', `+${pay} dollars${risky ? ' - cop nearby bonus' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(cu.x, 1, cu.z) });
    if (this.sales >= 8 && !this.paid8) { this.paid8 = true; this.game.bus.emit('cash', { amount: PAY.job, reason: '8 vendor sales' }); this.game.hud.toast('8 SALES', `+${PAY.job} dollars`); }
    if (this.sales >= 10 && !this.paid10) { this.paid10 = true; this.game.bus.emit('cash', { amount: PAY.score, reason: '10 vendor sales' }); this.game.hud.toast('10 SALES', `+${PAY.score} dollars`); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = Math.hypot(p.x - CX, p.z - CZ) < 40;

    if (!this.running) {
      if (this.open() && nearPlayer && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'street-vendor-dash', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Street Vendor Dash - ${PAY.petty} dollars entry, 5 minutes`,
          act: () => this.start(),
        });
        this.setHud(`VENDOR DASH 11:00-21:00 - entry ${PAY.petty} dollars`);
      } else this.setHud('');
    } else {
      if (!this.open() || this.game.player.vehicle || this.game.dead) { this.stop(false); }
      else {
        this.timeLeft -= d;
        if (this.timeLeft <= 0) { this.stop(true); }
        else {
          const fwd = this.game.input.axis('KeyS', 'KeyW');
          const turn = this.game.input.axis('KeyA', 'KeyD');
          this.yaw -= turn * 2.2 * d;
          const sp = 4.6;
          this.cx += Math.sin(this.yaw) * fwd * sp * d;
          this.cz += Math.cos(this.yaw) * fwd * sp * d;
          this.cx = Math.max(LOT.x0, Math.min(LOT.x1, this.cx));
          this.cz = Math.max(LOT.z0, Math.min(LOT.z1, this.cz));
          p.x = this.cx; p.z = this.cz; p.y = 0; this.game.player.facing = this.yaw;
          this.hitCd = Math.max(0, this.hitCd - d);
          this.spawnT -= d;
          if (this.spawnT <= 0) { this.spawnT = 2 + Math.random() * 3; if (this.cars.length < 6) this.spawnCar(); }
          this.driveCars(d);
          for (const v of this.cars) {
            if (!v || v.destroyed || this.hitCd > 0) continue;
            if (Math.hypot(v.position.x - this.cx, v.position.z - this.cz) < 3.4) {
              let kx = this.cx - v.position.x, kz = this.cz - v.position.z;
              const len = Math.hypot(kx, kz) || 1; kx /= len; kz /= len;
              this.cx = Math.max(LOT.x0, Math.min(LOT.x1, this.cx + kx * 5));
              this.cz = Math.max(LOT.z0, Math.min(LOT.z1, this.cz + kz * 5));
              p.x = this.cx; p.z = this.cz;
              this.hitCd = 2;
              takeUpTo(this.game, PAY.petty, 'cart hit by traffic');
              this.game.hud.toast('CART HIT', `Knocked back - ${PAY.petty} dollars damage`);
            }
          }
          const cu = this.nearestCust();
          if (cu) {
            const red = this.lightOf(cu) === 2;
            (this.game as any).interact?.offer({
              id: 'street-vendor-serve', x: cu.x, y: 1, z: cu.z, r: 4.6, priority: 8, hold: 2,
              label: red ? 'Light is red - wait for green' : `Serve customer - hold, +${PAY.petty} dollars`,
              act: () => this.serve(cu),
            });
          }
          this.setHud(`VENDOR DASH ${this.sales} sales - ${Math.ceil(this.timeLeft)}s left`);
        }
      }
    }

    this.cart.position.set(this.cx, 0, this.cz);
    this.cart.rotation.y = this.yaw;
    if (Math.abs(this.cx - this.lastCartX) > 0.05 || Math.abs(this.cz - this.lastCartZ) > 0.05) {
      this.lastCartX = this.cx; this.lastCartZ = this.cz;
      this.cartRing.set(this.cx, 0.06, this.cz, 2.2);
    }
    if (this.rings) {
      for (let i = 0; i < this.customers.length; i++) {
        const cu = this.customers[i];
        cu.servedT = Math.max(0, cu.servedT - d);
        const li = this.lightOf(cu);
        if (li !== cu.lastLight || cu.servedT !== 0 && cu.lastLight === -2) {
          cu.lastLight = li;
          const h = this.rings.handles[i];
          h.set(cu.x, 0.06, cu.z, 1.6);
          h.setColor(li === 0 ? 0x3cdc5a : li === 1 ? 0xffc833 : 0xff4433);
          h.setVisible(cu.servedT <= 0);
        }
        if (cu.servedT === 0 && cu.lastLight === -2) cu.lastLight = -1;
        cu.model.update(d);
        if (nearPlayer || this.running) cu.model.locomote(0);
      }
    }
    if (nearPlayer || this.running) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, sales: this.sales, timeLeft: Math.ceil(this.timeLeft), cars: this.cars.length, customers: this.customers.length };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.clearCars();
    this.cartRing.remove();
    this.rings?.dispose();
    this.rings = null;
    for (const cu of this.customers) this.group.remove(cu.model.object);
    this.customers.length = 0;
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).streetVendorDash;
  }
}
