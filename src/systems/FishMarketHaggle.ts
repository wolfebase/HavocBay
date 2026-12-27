import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -305, CZ = -151;
const SC_X = -305, SC_Z = -153.5;
const NEAR = 300, RUN_S = 120, NEED = 6, START_PRICE = 180, DROP = 18;
const _c = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.setHex(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) geo.scale(sx, sy, sz);
  if (rx) geo.rotateX(rx);
  if (ry) geo.rotateY(ry);
  if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  parts.push(coloured(geo.toNonIndexed(), color));
}

function mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.name = name;
  return mesh;
}

export class FishMarketHaggle implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private price = START_PRICE;
  private drops = 0;
  private timeLeft = RUN_S;
  private acc = 0;
  private t = 0;
  private tip = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SC_X, z: SC_Z, color: '#35c8ff', size: 9 };
  private ring!: InstHandle;
  private beam: THREE.Group | null = null;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffb347, emissiveIntensity: 1.2, roughness: 0.4 });
  private vendors: CharacterModel[] = [];
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).fishMarketHaggle = this;
    this.group.name = 'fish-market-haggle';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnVendors();
    this.spawnCar();
    this.ring = inst.add('ring', { x: SC_X, y: 0.05, z: SC_Z, scale: 3, color: 0x35c8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy() { return this.active; }

  private build() {
    const teal = 0x1f8a8a, rust = 0x8a3b2e, wood = 0x7a5a38, brass = 0xc9a227;
    for (let i = 0; i < 3; i++) {
      props.add(this.group, 'stall', { x: CX - 6 + i * 6, z: CZ, rotY: Math.PI, text: i === 1 ? 'FISH MARKET' : 'FRESH FISH', color: teal });
    }
    props.add(this.group, 'neon', { x: CX, y: 4.1, z: CZ - 2.4, rotY: Math.PI, text: 'FISH', color: 0x35c8ff });
    props.add(this.group, 'sign', { x: CX - 6, z: CZ - 1.2, rotY: Math.PI, text: 'FRESH\nCATCH', color: teal });
    props.add(this.group, 'crates', { x: CX + 9, z: CZ + 1.5, rotY: -0.3 });

    // One vertex-colour mesh for counters, ice, fish, hanging board and trim.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const x = CX - 6 + i * 6;
      part(parts, new THREE.BoxGeometry(3.2, 0.12, 1.1), wood, x, 1.06, CZ - 0.5);
      part(parts, new THREE.BoxGeometry(3.2, 0.08, 1.1), 0xe8f4ff, x, 1.16, CZ - 0.5);
      for (let f = 0; f < 3; f++) {
        part(parts, new THREE.SphereGeometry(0.26, 10, 7), f % 2 ? 0xcfe8f2 : 0x9fc2d8, x - 1.1 + f * 1.1, 1.32, CZ - 0.5, 0, Math.PI / 2, 0, 1.9, 0.45, 0.6);
      }
      part(parts, new THREE.BoxGeometry(0.18, 0.5, 0.18), rust, x - 1.4, 0.35, CZ - 0.9);
      part(parts, new THREE.BoxGeometry(0.18, 0.5, 0.18), rust, x + 1.4, 0.35, CZ - 0.9);
    }
    // Hanging catch board, centred on the scales, lamp on its top rail.
    part(parts, new THREE.BoxGeometry(3.4, 1.1, 0.08), teal, CX, 2.35, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(3.6, 0.12, 0.12), rust, CX, 2.95, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(3.6, 0.12, 0.12), rust, CX, 1.75, CZ - 2.2);
    part(parts, new THREE.CylinderGeometry(0.03, 0.03, 0.9, 6), brass, CX - 1.4, 3.35, CZ - 2.2);
    part(parts, new THREE.CylinderGeometry(0.03, 0.03, 0.9, 6), brass, CX + 1.4, 3.35, CZ - 2.2);
    const body = mergedMesh(parts, mats.std({ vertexColors: true, roughness: 0.75 }), 'fish-market-body');
    if (body) this.group.add(body);

    // Brass scales: static post and table, moving beam in its own pivot group.
    const bparts: THREE.BufferGeometry[] = [];
    part(bparts, new THREE.CylinderGeometry(0.07, 0.09, 1.25, 10), brass, SC_X, 0.62, SC_Z);
    part(bparts, new THREE.BoxGeometry(0.6, 0.08, 0.6), brass, SC_X, 0.04, SC_Z);
    part(bparts, new THREE.SphereGeometry(0.14, 12, 8), brass, SC_X, 1.32, SC_Z);
    const staticBrass = mergedMesh(bparts, mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.85 }), 'scales-post');
    if (staticBrass) this.group.add(staticBrass);

    const beamParts: THREE.BufferGeometry[] = [];
    part(beamParts, new THREE.BoxGeometry(2.4, 0.08, 0.08), brass, 0, 0, 0);
    part(beamParts, new THREE.BoxGeometry(0.1, 0.1, 0.1), brass, -1.15, 0, 0);
    part(beamParts, new THREE.BoxGeometry(0.1, 0.1, 0.1), brass, 1.15, 0, 0);
    part(beamParts, new THREE.CylinderGeometry(0.02, 0.02, 0.36, 6), brass, -1.05, -0.2, 0);
    part(beamParts, new THREE.CylinderGeometry(0.02, 0.02, 0.36, 6), brass, 1.05, -0.2, 0);
    part(beamParts, new THREE.CylinderGeometry(0.3, 0.24, 0.06, 14), brass, -1.05, -0.4, 0);
    part(beamParts, new THREE.CylinderGeometry(0.3, 0.24, 0.06, 14), brass, 1.05, -0.4, 0);
    const beamMesh = mergedMesh(beamParts, mats.std({ color: 0xc9a227, roughness: 0.3, metalness: 0.9 }), 'scales-beam');
    this.beam = new THREE.Group();
    this.beam.name = 'scales-beam-pivot';
    this.beam.position.set(SC_X, 1.25, SC_Z);
    if (beamMesh) this.beam.add(beamMesh);
    this.group.add(this.beam);

    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.14), this.lampMat);
    lamp.position.set(CX, 3.02, CZ - 2.2);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private spawnVendors() {
    for (let i = 0; i < 3; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.11));
      model.object.position.set(CX - 6 + i * 6, 0, CZ + 0.6);
      model.object.rotation.y = Math.PI;
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      this.vendors.push(model);
    }
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 6.5, 0.9, -157.8), Math.PI / 2, 0x1f7a7a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.price = START_PRICE;
    this.drops = 0;
    this.timeLeft = RUN_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'fish-market-haggle', text: 'Drop the price on the scales tip - 6 drops' });
    this.game.hud.toast('TIPPING SCALES', `Hold to work while the beam tips your way - 6 drops pays ${PAY.job} dollars`);
    this.playSfx();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private workScales() {
    if (!this.active) return;
    if (this.tip > 0.15) {
      this.drops++;
      this.price = Math.max(60, this.price - DROP);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'scales tip drop' });
      this.game.hud.toast('PRICE DROPS!', `Down to ${this.price} dollars - ${this.drops}/${NEED} - +${PAY.petty} dollars`);
      this.playSfx();
      if (this.drops >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'fish market haggle banked' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'fish-market-haggle', text: `6 drops - +${PAY.job} dollars` });
        this.game.hud.toast('HAGGLE BANKED!', `6 drops - +${PAY.job} dollars`);
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRONG TIP!', 'The beam tipped against you - 10 seconds lost');
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'fish-market-haggle', text: 'Time ran out' });
        this.game.hud.toast('TIME UP', `${this.drops}/${NEED} drops - no bank`);
        this.stop();
      }
    }
  }

  private playSfx() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(SC_X, 1, SC_Z) }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.t += d;
    this.tip = -Math.sin(this.t * 0.9) * 0.38;
    if (this.beam) this.beam.rotation.z = -this.tip;
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.t * 2.2) * 0.7;

    if (dx * dx + dz * dz < 120 * 120) {
      for (const v of this.vendors) v.update(dt);
    }
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active) {
        this.timeLeft -= 1;
        if (this.timeLeft <= 0) {
          this.game.bus.emit('mission', { kind: 'fail', id: 'fish-market-haggle', text: 'Time ran out' });
          this.game.hud.toast('TIME UP', `${this.drops}/${NEED} drops - no bank`);
          this.stop();
        }
      }
    }
    const p = this.game.player.position;
    const nearScales = (p.x - SC_X) ** 2 + (p.z - SC_Z) ** 2 < 49 && !this.game.player.vehicle && !this.game.dead;
    if (nearScales && !this.active) this.game.frameBlips.push(this.blip);
    if (nearScales && !this.active) {
      (this.game as any).interact?.offer({
        id: 'fish-market-haggle', x: SC_X, y: 1, z: SC_Z, r: 6.5, priority: 3,
        label: `Haggle on the scales - 6 drops pays ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud('FISH MARKET - haggle on the scales tip');
    } else if (!this.active) {
      this.setHud('');
    }
    if (this.active) {
      const good = this.tip > 0.15;
      if (nearScales) {
        (this.game as any).interact?.offer({
          id: 'fish-work-scales', x: SC_X, y: 1, z: SC_Z, r: 6.5, priority: 5, hold: 1,
          label: good ? `Work the scales - tipping your way, price ${this.price}` : `Work the scales - against you, price ${this.price}`,
          act: () => this.workScales(),
        });
      }
      this.setHud(`SCALES ${this.drops}/${NEED} - price ${this.price} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${good ? 'TIPPING YOUR WAY' : 'against you'}`);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, price: this.price, drops: this.drops,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), tip: Math.round(this.tip * 100) / 100,
      vendors: this.vendors.length, car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring.remove();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    delete (this.game as any).fishMarketHaggle;
  }
}
