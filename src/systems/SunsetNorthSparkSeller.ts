import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 123, CZ = 480;
const STAND_X = 122, STAND_Z = 480; // coral front, facing +x (east, to the show camera on the 164 road)
const FLAME_X = 123.2, FLAME_Z = 480;
const BUYER_X = 126.6, BUYER_Z = 480;
const SELLER_X = 120.6, SELLER_Z = 480;
const NEAR = 300;
const DURATION = 150;
const GOAL = 6;
const _v = new THREE.Vector3();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class SunsetNorthSparkSeller implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private frontMesh: THREE.Mesh | null = null;
  private flame: THREE.Mesh;
  private lampOrb: THREE.Mesh;
  private flameMat = mats.unique({ color: 0xff7a1a, emissive: 0xff8c1a, emissiveIntensity: 1.6, roughness: 0.4 });
  private ring: InstHandle;
  private beam: InstHandle;
  private seller: CharacterModel;
  private buyer: CharacterModel;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c1a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private sales = 0;
  private watching = false;
  private gazeT = 0;
  private buyerYaw = -Math.PI / 2;
  private t = 0;

  constructor(private game: Game) {
    (game as any).sunsetNorthSparkSeller = this;
    this.group.name = 'sunset-north-spark-seller';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.buildFront();
    this.buildProps();
    this.flame = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.85, 10), this.flameMat);
    this.flame.position.set(FLAME_X, 1.65, FLAME_Z);
    this.lampOrb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.flameMat);
    this.lampOrb.position.set(122.9, 2.55, 479.2);
    this.runGroup.add(this.flame, this.lampOrb);
    this.seller = new CharacterModel(MODELS.man);
    this.seller.applyLook(randomLook('beach', false, () => 0.35));
    this.seller.object.position.set(SELLER_X, 0, SELLER_Z);
    this.seller.object.rotation.y = Math.PI / 2;
    this.seller.object.visible = false;
    this.buyer = new CharacterModel(MODELS.woman);
    this.buyer.applyLook(randomLook('beach', true, () => 0.62));
    this.buyer.object.position.set(BUYER_X, 0, BUYER_Z);
    this.buyer.object.rotation.y = -Math.PI / 2;
    this.buyer.object.visible = false;
    this.group.add(this.seller.object, this.buyer.object);
    this.seller.whenReady.then(() => { if (!this.disposed) this.seller.play('idle', 0); }).catch(() => {});
    this.buyer.whenReady.then(() => { if (!this.disposed) this.buyer.play('idle', 0); }).catch(() => {});
    this.ring = inst.add('ring', { x: STAND_X, y: 0.06, z: STAND_Z, scale: 3, color: 0xffc93d, owner: this.group });
    this.beam = inst.add('beam', { x: FLAME_X, y: 1.5, z: FLAME_Z, sx: 0.3, sy: 2.4, sz: 0.3, color: 0xff8c1a, owner: this.runGroup, visible: false });
    this.runGroup.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', _v.set(138, 0.9, 479), Math.PI, 0xff6b4a);
      if (!v) { this.car = null; return; }
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    const CORAL = 0xff6b4a, TURQ = 0x35e0ff, SAND = 0xe8c98a, DARK = 0x2a2f36, WOOD = 0x8a5a3a;
    // back wall + roof (coral front, turquoise trim)
    part(p, new THREE.BoxGeometry(0.3, 3.1, 5.4), CORAL, STAND_X - 1.1, 1.55, STAND_Z);
    part(p, new THREE.BoxGeometry(3.6, 0.22, 5.8), TURQ, STAND_X - 0.2, 3.2, STAND_Z);
    part(p, new THREE.BoxGeometry(3.6, 0.14, 5.8), DARK, STAND_X - 0.2, 3.38, STAND_Z);
    part(p, new THREE.BoxGeometry(0.24, 0.5, 5.4), TURQ, STAND_X - 0.86, 2.85, STAND_Z);
    // counter + posts
    part(p, new THREE.BoxGeometry(2.6, 0.14, 4.6), WOOD, STAND_X + 0.35, 0.92, STAND_Z);
    part(p, new THREE.BoxGeometry(2.75, 0.1, 4.75), SAND, STAND_X + 0.35, 1.02, STAND_Z);
    for (const dz of [-2.1, 2.1]) for (const dx of [-1.0, 1.7]) part(p, new THREE.BoxGeometry(0.14, 0.92, 0.14), WOOD, STAND_X + dx, 0.46, STAND_Z + dz);
    // goods board (turquoise panel with spark jars on a shelf)
    part(p, new THREE.BoxGeometry(0.12, 0.85, 3.4), TURQ, STAND_X - 0.82, 1.9, STAND_Z);
    part(p, new THREE.BoxGeometry(0.5, 0.08, 3.6), WOOD, STAND_X - 0.55, 1.55, STAND_Z);
    const jarCols = [0xffc93d, 0xff4ad8, 0x7dff6b, 0xc792ff, 0x35e0ff];
    for (let i = 0; i < 5; i++) {
      part(p, new THREE.CylinderGeometry(0.09, 0.11, 0.32, 8), jarCols[i], STAND_X - 0.55, 1.76, STAND_Z - 1.4 + i * 0.7);
      part(p, new THREE.CylinderGeometry(0.1, 0.1, 0.06, 8), DARK, STAND_X - 0.55, 1.95, STAND_Z - 1.4 + i * 0.7);
    }
    // flame rail: bar + 5 cups along the front edge, flame sits on the middle cup
    part(p, new THREE.BoxGeometry(0.18, 0.12, 4.2), DARK, STAND_X + 1.35, 1.28, STAND_Z);
    for (let i = 0; i < 5; i++) {
      part(p, new THREE.CylinderGeometry(0.11, 0.14, 0.22, 8), i === 2 ? TURQ : CORAL, STAND_X + 1.35, 1.42, STAND_Z - 1.7 + i * 0.85);
    }
    // foot trim + crates
    part(p, new THREE.BoxGeometry(3.2, 0.12, 5.6), SAND, STAND_X - 0.2, 0.06, STAND_Z);
    part(p, new THREE.BoxGeometry(0.7, 0.7, 0.7), WOOD, STAND_X - 1.6, 0.35, STAND_Z - 2.4);
    part(p, new THREE.BoxGeometry(0.6, 0.6, 0.6), TURQ, STAND_X - 1.55, 0.3, STAND_Z + 2.45);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.frontMesh = mesh;
    this.runGroup.add(mesh);
  }

  private buildProps() {
    // 5 props: neon (always, rest) + lamp / floodlight / desk / cones (run only)
    props.add(this.group, 'neon', { x: 122.4, y: 3.1, z: STAND_Z, rotY: Math.PI / 2, text: 'SPARK', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: 119.6, z: 477.8, color: 0x35e0ff });
    props.add(this.runGroup, 'floodlight', { x: 124.6, z: 477.6, rotY: Math.PI, color: 0xff8c1a });
    props.add(this.runGroup, 'desk', { x: 127.4, z: STAND_Z, rotY: -Math.PI / 2, text: 'SPARKS', color: 0xff6b4a });
    props.add(this.runGroup, 'cones', { x: 125.4, z: 482.2, rotY: Math.PI / 2, color: 0xff7722 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'spark stall')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to work the stall`);
      return;
    }
    this.active = true;
    this.left = DURATION;
    this.sales = 0;
    this.watching = true;
    this.gazeT = 2.2;
    this.t = 0;
    this.runGroup.visible = true;
    this.spawnCar();
    this.seller.object.visible = true;
    this.buyer.object.visible = true;
    this.seller.play('idle', 0.2);
    this.buyer.play('idle', 0.2);
    this.game.hud.toast('WATCHING FLAME', `Sell only while the buyer watches - ${GOAL} sales bank the stall`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(STAND_X, 1.5, STAND_Z) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.left = 0;
    this.runGroup.visible = false;
    this.removeCar();
    this.seller.object.visible = false;
    this.buyer.object.visible = false;
    this.beam.setVisible(false);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private copNear(): boolean {
    const peds: { position: THREE.Vector3; alive?: boolean; kind?: string }[] = (this.game as any).pedestrians?.peds ?? [];
    for (const p of peds) {
      if (p.alive === false || p.kind !== 'police') continue;
      if ((p.position.x - STAND_X) ** 2 + (p.position.z - STAND_Z) ** 2 < 81) return true;
    }
    return false;
  }

  private sell() {
    if (!this.active) return;
    if (!this.watching) {
      this.left = Math.max(1, this.left - 10);
      this.game.hud.toast('TURNED AWAY', 'The buyer is not watching the flame: -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(STAND_X, 1.5, STAND_Z) });
      return;
    }
    this.sales++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'spark sold to a watching buyer' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _v.set(STAND_X, 1.5, STAND_Z) });
    if (this.copNear()) {
      this.game.wanted.addHeat(25);
      this.game.hud.toast('COP WATCHING', `Spark sold near a cop: +${PAY.petty} dollars, +25 heat`);
    } else if (this.sales >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'spark stall banked' });
      this.game.hud.toast('STALL BANKED', `${GOAL} watching sales: +${PAY.job} dollars`);
      this.stop();
      return;
    } else {
      this.game.hud.toast('SOLD ON THE WATCH', `+${PAY.petty} dollars - ${this.sales}/${GOAL}`);
    }
  }

  private stepGaze(dt: number) {
    this.gazeT -= dt;
    if (this.gazeT <= 0) {
      this.watching = !this.watching;
      this.gazeT = this.watching ? 2.0 + Math.random() * 1.2 : 1.2 + Math.random() * 0.9;
    }
    const want = this.watching ? -Math.PI / 2 + Math.sin(this.t * 1.4) * 0.18 : Math.PI / 2 + Math.sin(this.t * 0.9) * 0.22;
    this.buyerYaw += (want - this.buyerYaw) * Math.min(1, dt * 5);
    this.buyer.object.rotation.y = this.buyerYaw;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.t += d;
      this.left -= d;
      if (this.left <= 0) { this.stop(); return; }
      this.stepGaze(d);
      // flame flicker + lamp pulse on the one unique emissive material
      const flick = 0.85 + Math.sin(this.t * 11) * 0.18 + Math.sin(this.t * 23.7) * 0.1;
      this.flame.scale.set(flick, 1 + Math.sin(this.t * 13.3) * 0.22, flick);
      this.flame.position.y = 1.65 + Math.sin(this.t * 11) * 0.04;
      this.flameMat.emissiveIntensity = 1.1 + Math.sin(this.t * 9) * 0.5 + Math.sin(this.t * 27) * 0.2;
      this.beam.setVisible(this.watching);
      if (dx * dx + dz * dz < 14400) { this.seller.update(d); this.buyer.update(d); }
      this.ring.setColor(this.watching ? 0x7dff6b : 0xffc93d);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - STAND_X) ** 2 + (p.z - STAND_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'sunset-north-spark-seller', x: STAND_X, y: 1.2, z: STAND_Z, r: 6, priority: 6,
          label: this.watching ? `Sell a spark - buyer is watching the flame, +${PAY.petty} dollars` : 'Buyer turned away - wait for the flame',
          act: () => this.sell(),
        });
      }
      this.setHud(`SPARKS ${this.sales}/${GOAL} - ${Math.ceil(this.left)}s left - ${this.watching ? 'WATCHING THE FLAME: SELL NOW' : 'turned away...'}`);
    } else {
      this.ring.setColor(0xffc93d);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'sunset-north-spark-seller', x: STAND_X, y: 1.2, z: STAND_Z, r: 6, priority: 4,
          label: `Work the spark stall - ${PAY.petty} dollars, ${DURATION}s`,
          act: () => this.start(),
        });
        this.setHud('Watch the flame. Sell only when the buyer watches.');
      } else this.setHud('');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, watching: this.watching, sales: this.sales, left: Math.max(0, Math.ceil(this.left)), busy: this.active };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.frontMesh?.geometry.dispose();
    this.flame.geometry.dispose();
    this.lampOrb.geometry.dispose();
    this.flameMat.dispose();
    this.ring.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetNorthSparkSeller;
  }
}
