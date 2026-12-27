import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 750, CZ = 540;
const NEAR = 300;
const RAIL_W = 32; // cart travels CX-16 .. CX+16
const GOAL = 6;

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  const c = new THREE.Color(color);
  for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0) {
  const g = tinted(new THREE.BoxGeometry(w, h, d), color);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
}

export class SunsetFarEastDuneMarket implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private cartGroup = new THREE.Group();
  private wheels: THREE.Mesh[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a59', size: 9, job: true };
  private vendor: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private live = false;
  private joined = false;
  private sales = 0;
  private timeLeft = 0;
  private duration = 75;
  private cartX = CX - 16;
  private cartDir = 1;
  private dwell = 0; // stopped at an end, seconds left
  private rolling = false;
  private rollAcc = 0;
  private nextAuto = 8; // real seconds until next auto-start
  private elapsed = 0;
  private wheelSpin = 0;

  constructor(private game: Game) {
    (game as any).sunsetFarEastDuneMarket = this;
    this.group.name = 'sunset-far-east-dune-market';
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x442200, emissive: 0xffb347, emissiveIntensity: 1.2, roughness: 0.4 });
    this.buildRail();
    this.buildCart();
    this.buildLamp();
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ - 9, text: 'DUNE\nMARKET', color: 0x2fe8d8 });
    props.add(this.group, 'stall', { x: CX - 10, z: CZ - 8, rotY: 0.15, text: 'SUNSET SHORE', color: 0xff7a59 });
    props.add(this.group, 'floodlight', { x: CX + 11, z: CZ - 8, rotY: -0.3, color: 0xffe2a8 });
    props.add(this.group, 'lamp', { x: CX - 13, z: CZ + 8, color: 0xffd9a0 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 14, color: 0xff7a59, owner: this.group });
    this.vendor = new CharacterModel(MODELS.woman);
    this.vendor.applyLook(randomLook('beach', true, () => 0.31));
    this.vendor.object.position.set(CX + 2, 0, CZ - 6);
    this.vendor.object.rotation.y = Math.PI;
    this.vendor.whenReady.then(() => this.vendor.play('idle', 0)).catch(() => {});
    this.group.add(this.vendor.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildRail() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) box(parts, 1.1, 0.14, 2.6, CX - 16 + i * 4, 0.07, CZ, 0x9c6b3f);
    for (const sx of [-16, -8, 0, 8, 16]) {
      box(parts, 0.22, 0.5, 0.22, CX + sx, 0.25, CZ - 1.15, 0x6b4a2c);
      box(parts, 0.22, 0.5, 0.22, CX + sx, 0.25, CZ + 1.15, 0x6b4a2c);
    }
    box(parts, 34, 0.08, 3.2, CX, 0.04, CZ, 0xe8d29a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 3.4, 0.35, 1.7, 0, 0.55, 0, 0xff7a59); // bed coral
    box(parts, 3.4, 0.18, 1.7, 0, 0.8, 0, 0x2fe8d8); // turquoise trim
    box(parts, 0.9, 0.55, 1.3, -1.1, 1.15, 0, 0xf4e3b2); // crates
    box(parts, 0.8, 0.5, 1.2, 0.2, 1.12, 0.1, 0x3f9e8f);
    box(parts, 0.7, 0.45, 1.1, 1.2, 1.1, -0.1, 0xffb347);
    for (const sx of [-1.5, 1.5]) { box(parts, 0.12, 1.5, 0.12, sx, 1.6, -0.75, 0x8a5a3a); box(parts, 0.12, 1.5, 0.12, sx, 1.6, 0.75, 0x8a5a3a); }
    box(parts, 3.3, 0.1, 1.8, 0, 2.38, 0, 0xff7a59); // canopy
    box(parts, 3.3, 0.08, 1.8, 0, 2.22, 0, 0xffffff);
    box(parts, 0.5, 0.12, 0.12, 1.7, 0.85, 0, 0xffd23f, 0); // front lamp bar
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.cartGroup.add(mesh);
    const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.2, 12);
    for (const sx of [-1.25, 1.25]) for (const sz of [-0.9, 0.9]) {
      const w = new THREE.Mesh(wheelGeo, mats.std({ color: 0x222222, roughness: 0.9 }));
      w.rotation.x = Math.PI / 2; w.position.set(sx, 0.34, sz);
      this.cartGroup.add(w); this.wheels.push(w);
    }
    this.cartGroup.position.set(this.cartX, 0, CZ);
    this.group.add(this.cartGroup);
  }

  private buildLamp() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0.18, 3.4, 0.18, 0, 1.7, 0, 0x3a3f45);
    box(parts, 0.6, 0.2, 0.6, 0, 3.45, 0, 0x3a3f45);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const pole = new THREE.Mesh(geo, mats.std({ color: 0x3a3f45, roughness: 0.6, metalness: 0.5 }));
      pole.position.set(CX + 6, 0, CZ + 7); pole.matrixAutoUpdate = false; pole.updateMatrix();
      this.group.add(pole);
    }
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), this.lampMat);
    bulb.position.set(CX + 6, 3.6, CZ + 7);
    this.group.add(bulb);
  }

  busy(): boolean { return this.live; }
  get active(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.joined = false; this.sales = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.timeLeft = this.duration;
    this.cartX = CX - 16; this.cartDir = 1; this.dwell = 0;
    this.spawnCar();
    this.game.hud.toast('DUNE MARKET', 'Sell 6 times on the roll');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false; this.joined = false;
    this.removeCar();
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dune market' });
      this.game.hud.toast('MARKET BANKED', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 });
    } else {
      this.game.hud.toast('MARKET OVER', `${this.sales}/${GOAL} clean sales`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    }
    this.nextAuto = 360;
  }

  stop() { this.end(false); }
  cancel() { this.end(false); }

  private spawnCar() {
    this.removeCar();
    this.car = this.game.spawnVehicle('suv', new THREE.Vector3(CX - 8, 0.9, CZ + 14), 0, 0xff7a59);
    this.car.input.handbrake = true;
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private sell() {
    if (!this.live || !this.joined) return;
    if (this.rolling) {
      this.sales++;
      this.game.hud.toast('SOLD ON THE ROLL', `${this.sales}/${GOAL} clean`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
      if (this.sales >= GOAL) this.end(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CART STOPPED', 'Sale costs 10 seconds - wait for the roll');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // auto-start: every 6 real minutes, 10:00-19:00 only
    this.elapsed += d;
    if (!this.live && this.elapsed >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 10 && h < 19) this.start();
      else this.nextAuto = this.elapsed + 60; // re-check hourly-ish
    }

    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); }
      else {
        // roll the cart; dwell (stopped) at each end
        if (this.dwell > 0) this.dwell -= d;
        else {
          const speed = 4.2;
          this.cartX += this.cartDir * speed * d;
          this.wheelSpin += d * speed / 0.34;
          if (this.cartX >= CX + 16) { this.cartX = CX + 16; this.cartDir = -1; this.dwell = 3.5; }
          else if (this.cartX <= CX - 16) { this.cartX = CX - 16; this.cartDir = 1; this.dwell = 3.5; }
        }
        this.cartGroup.position.x = this.cartX;
        for (const w of this.wheels) w.rotation.set(Math.PI / 2, this.wheelSpin, 0);
        // 10 Hz roll check only while live
        this.rollAcc += d;
        if (this.rollAcc >= 0.1) { this.rollAcc = 0; this.rolling = this.dwell <= 0; }
        this.lampMat.emissiveIntensity = 1.4 + Math.sin(this.elapsed * 6) * 0.5;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          if (!this.joined) {
            (this.game as any).interact?.offer({
              id: 'dune-market-join', x: CX, y: 1, z: CZ, r: 10, priority: 3,
              label: `Join the dune market - sell ${GOAL} on the roll`,
              act: () => { this.joined = true; this.game.hud.toast('JOINED', 'Tap SELL only while the cart rolls'); },
            });
          } else {
            (this.game as any).interact?.offer({
              id: 'dune-market-sell', x: CX, y: 1, z: CZ, r: 10, priority: 3,
              label: this.rolling ? `SELL NOW - cart rolling (${this.sales}/${GOAL})` : `SELL - cart stopped! (${this.sales}/${GOAL})`,
              act: () => this.sell(),
            });
          }
        }
        this.setHud(`DUNE MARKET ${this.sales}/${GOAL} - ${Math.ceil(this.timeLeft)}s - cart ${this.rolling ? 'ROLLING' : 'STOPPED'}`);
      }
    } else {
      this.lampMat.emissiveIntensity = 0.7;
      this.setHud('');
    }
    if (dx * dx + dz * dz < 14400) this.vendor.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, sales: this.sales, rolling: this.rolling, cartX: Math.round(this.cartX), timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.group.remove(this.vendor.object);
    this.ring.remove();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); }
    });
    this.lampMat.dispose();
    delete (this.game as any).sunsetFarEastDuneMarket;
  }
}
