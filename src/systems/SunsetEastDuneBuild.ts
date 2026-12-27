import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { charge } from '../core/Wallet';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 973, CZ = 533;
const NEAR = 300;
const GY = 0.1;
const CAR_X = CX - 9, CAR_Z = CZ + 6;
const SAND = 0xe8d0a8, SAND_D = 0xcbb090, CORAL = 0xff6a5a, TURQ = 0x2fd8c8;
const DUR = 150, POUR_T = 8, DRY_T = 3, GOAL = 6;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = r; cols[i * 3 + 1] = g; cols[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}

export class SunsetEastDuneBuild implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: TURQ, owner: this.group });
  private layers: InstBatch;
  private sheet!: THREE.Mesh;
  private sheetGeo = new THREE.BoxGeometry(10.5, 0.18, 2.2);
  private sheetMat = mats.unique({ color: SAND, emissive: TURQ, emissiveIntensity: 0.15, roughness: 0.9 });
  private lampMat = mats.unique({ color: 0x201410, emissive: CORAL, emissiveIntensity: 0.2, roughness: 0.4 });
  private builder: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private builds = 0;
  private pouring = false;
  private phaseT = 0;
  private pourProg = 0;
  private cool = 0;
  private layersDirty = true;
  private blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).sunsetEastDuneBuild = this;
    this.group.name = 'sunset-east-dune-build';
    this.liveGroup.name = 'sunset-east-dune-live';
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    this.buildDune();
    this.layers = inst.batch('box', GOAL, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(3.4, 0.5, 1.7) });
    for (let i = 0; i < GOAL; i++) {
      _m.makeTranslation(CX + i * 0.55, GY + 0.32 + i * 0.5, CZ);
      this.layers.setMatrixAt(i, _m);
      this.layers.setColorAt(i, _c.setHex(i % 2 ? TURQ : CORAL));
    }
    this.layers.count = 0;
    this.sheet = new THREE.Mesh(this.sheetGeo, this.sheetMat);
    this.sheet.castShadow = false; this.sheet.receiveShadow = true;
    this.sheet.rotation.z = -0.12;
    this.liveGroup.add(this.sheet);
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ - 6, rotY: -Math.PI / 2, text: 'DUNE', color: TURQ });
    props.add(this.liveGroup, 'lamp', { x: CX + 7, z: CZ - 5, color: CORAL });
    props.add(this.liveGroup, 'floodlight', { x: CX + 8, z: CZ + 5, rotY: Math.PI, color: TURQ });
    props.add(this.liveGroup, 'cones', { x: CX - 7, z: CZ + 4, rotY: Math.PI / 2, color: CORAL });
    props.add(this.liveGroup, 'stall', { x: CX - 8, z: CZ - 6, rotY: Math.PI / 2, text: 'SAND BAR', color: CORAL });
    props.add(this.liveGroup, 'barrier', { x: CX + 6, z: CZ + 5, rotY: -Math.PI / 2, color: TURQ });
    this.builder = new CharacterModel(MODELS.man);
    this.builder.applyLook(randomLook('worker', false, () => 0.41));
    this.builder.object.position.set(CX - 4, GY, CZ + 3);
    this.builder.object.rotation.y = Math.PI / 2;
    this.builder.whenReady.then(() => this.builder.play('idle', 0)).catch(() => {});
    this.liveGroup.add(this.builder.object);
    this.liveGroup.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildDune() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // Coral dune front: terraced face rising west to east, turquoise crest, sand skirt.
    add(SAND_D, 24, 0.1, 12, CX, GY, CZ);
    add(SAND, 10, 0.5, 7, CX - 5, GY + 0.25, CZ);
    add(CORAL, 8, 1.1, 6, CX - 2.5, GY + 0.55, CZ, -0.09);
    add(SAND, 6, 1.8, 5, CX + 0.5, GY + 0.9, CZ, -0.12);
    add(CORAL, 4, 2.5, 4, CX + 3, GY + 1.25, CZ, -0.15);
    add(TURQ, 2.4, 3.1, 3.2, CX + 5, GY + 1.55, CZ, -0.18);
    // Pour rail: beam on two posts over the west face, where the sheet drops from.
    add(TURQ, 0.3, 3.4, 0.3, CX - 8, GY + 1.7, CZ - 2.4);
    add(TURQ, 0.3, 3.4, 0.3, CX - 8, GY + 1.7, CZ + 2.4);
    add(CORAL, 0.5, 0.4, 5.6, CX - 8, GY + 3.45, CZ);
    add(SAND, 12, 0.12, 1.2, CX - 2, GY + 0.1, CZ + 4.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const lampGeo = new THREE.BoxGeometry(0.45, 0.45, 0.45);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 5, GY + 3.2, CZ);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'dune pour build')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start the pour`);
      return;
    }
    this.live = true;
    this.left = DUR;
    this.builds = 0;
    this.pouring = true;
    this.phaseT = POUR_T;
    this.pourProg = 0;
    this.cool = 0;
    this.layersDirty = true;
    this.liveGroup.visible = true;
    this.layers.visible = true;
    if (!this.car) {
      try {
        this.car = this.game.spawnVehicle('hatchback-sports', _v.set(CAR_X, GY + 0.9, CAR_Z), Math.PI / 2, CORAL);
        this.car.input.handbrake = true;
        this.car.input.throttle = 0;
        this.car.input.steer = 0;
      } catch { this.car = null; }
    }
    this.game.hud.toast('POUR BUILD', 'Build only while the sand pours');
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-dune-build', text: 'Build the dune on the pour' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.layers.visible = false;
    this.setHud('');
    this.removeCar();
  }

  busy(): boolean { return this.live; }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private buildSand() {
    if (!this.live || this.cool > 0) return;
    this.cool = 0.35;
    if (!this.pouring) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('DRY SAND', 'Build cost 10 seconds - wait for the pour');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
      return;
    }
    this.builds++;
    this.layersDirty = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
    if (this.builds >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dune pour build' });
      this.game.hud.toast('DUNE BANKED', `${PAY.job} dollars - six clean builds`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-dune-build' });
      this.stop();
      return;
    }
    this.game.hud.toast('BUILT ON THE POUR', `${this.builds} of ${GOAL} clean builds`);
  }

  private refreshLayers() {
    if (!this.layersDirty) return;
    this.layersDirty = false;
    this.layers.count = this.builds;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (!this.live) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'sunset-dune-pour-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Start Pour Build - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    const d = Math.min(dt, 0.05);
    this.left -= d;
    this.cool = Math.max(0, this.cool - d);
    if (this.left <= 0) {
      if (this.builds >= 2) {
        const pay = PAY.petty * this.builds;
        this.game.bus.emit('cash', { amount: pay, reason: 'dune pour build (partial)' });
        this.game.hud.toast('DUNE BANKED', `${pay} dollars for ${this.builds} builds`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-dune-build' });
      } else {
        this.game.hud.toast('POUR WASTED', 'Only one clean build - try again');
        this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-dune-build' });
      }
      this.stop();
      return;
    }
    this.game.frameBlips.push(this.blip);
    if (this.pouring) {
      this.phaseT -= d;
      this.pourProg = Math.min(1, this.pourProg + d / POUR_T);
      if (this.phaseT <= 0) { this.pouring = false; this.phaseT = DRY_T; }
    } else {
      this.phaseT -= d;
      this.pourProg = Math.max(0, this.pourProg - d * 1.4);
      if (this.phaseT <= 0) { this.pouring = true; this.phaseT = POUR_T; }
    }
    this.sheet.position.set(CX - 8 + this.pourProg * 13, GY + 3.3 - this.pourProg * 2.2, CZ);
    this.sheetMat.emissiveIntensity = this.pouring ? 0.35 : 0.08;
    this.lampMat.emissiveIntensity = this.pouring ? 1.3 + Math.sin(this.game.time * 9) * 0.7 : 0.15 + Math.sin(this.game.time * 2) * 0.05;
    this.refreshLayers();
    this.setHud(`DUNE ${this.builds}/${GOAL} - ${this.pouring ? 'POURING' : 'DRY SAND'} - ${Math.ceil(this.left)}s`);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'sunset-dune-pour-build', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: this.pouring ? `Build on the pour - ${this.builds}/${GOAL}` : 'Dry sand - build costs 10s',
        act: () => this.buildSand(),
      });
    }
    if (dx * dx + dz * dz < 120 * 120) this.builder.update(dt);
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCar();
    this.layers.dispose();
    this.ring.remove();
    this.sheetGeo.dispose();
    this.sheetMat.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.sheetGeo) m.geometry.dispose(); });
    delete (this.game as any).sunsetEastDuneBuild;
  }
}
