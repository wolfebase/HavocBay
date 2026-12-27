import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -540, CZ = 540;
const NEAR = 300;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c7, SAND = 0xe8d5a8, WHITE = 0xf2ede2, DARK = 0x3a4148;
const SKIM_CYCLE = 3.2, SKIM_LEN = 1.5, WATER_Z = CZ + 10;

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}

export class SunsetWestSandRescue implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: WATER_Z, color: '#2fd8c7', size: 8, job: true };
  private ring: InstHandle;
  private swimmer: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private lampGlow!: THREE.Mesh;
  private boardGroup = new THREE.Group();
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private live = false;
  private elapsed = 0;
  private duration = 75;
  private rescues = 0;
  private skimming = false;
  private skimAcc = 0;
  private nextStart = 0;
  private rescueCool = 0;

  constructor(private game: Game) {
    (game as any).sunsetWestSandRescue = this;
    this.group.name = 'sunset-west-sand-rescue';
    game.gfx.scene.add(this.group);
    this.nextStart = game.time + 15;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 2, scale: 6, color: CORAL, owner: this.group });
    this.swimmer = inst.add('ring', { x: CX, y: 0.25, z: WATER_Z, scale: 1.6, color: WHITE, owner: this.group, visible: false });
    this.lampMat = mats.unique({ color: 0xffe9b0, emissive: CORAL, emissiveIntensity: 0.6, roughness: 0.4 });
    this.build();
    this.boardGroup.name = 'rescue-board';
    this.boardGroup.visible = false;
    this.group.add(this.boardGroup);
    this.buildBoard();
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('beach', false, () => 0.31));
    this.ped.object.position.set(CX - 4, 0, CZ + 2);
    this.ped.object.rotation.y = 0;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-526, 0.9, 528), Math.PI / 2, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(15, 0.12, 11, CX, 0.06, CZ, SAND));
    parts.push(box(15.4, 0.08, 0.3, CX, 0.16, CZ - 5.4, CORAL));
    parts.push(box(15.4, 0.08, 0.3, CX, 0.16, CZ + 5.4, CORAL));
    parts.push(box(0.3, 0.08, 11.4, CX - 7.6, 0.16, CZ, CORAL));
    parts.push(box(0.3, 0.08, 11.4, CX + 7.6, 0.16, CZ, CORAL));
    for (const dx of [-6, -2, 2, 6]) parts.push(box(1.4, 0.1, 2, CX + dx, 0.15, CZ - 2.6, TURQ));
    parts.push(box(2.2, 0.12, 1.2, CX - 1.5, 0.15, CZ + 3.4, WHITE));
    parts.push(box(1.4, 0.12, 1, CX + 2.2, 0.15, CZ + 3.2, CORAL));
    parts.push(cyl(0.09, 3.6, CX + 5.2, 1.8, CZ - 3.4, DARK));
    parts.push(box(0.7, 0.5, 0.7, CX + 5.2, 3.8, CZ - 3.4, DARK));
    parts.push(cyl(0.07, 1, CX - 5.4, 0.5, CZ + 4.2, 0x8a6a4a));
    parts.push(box(0.9, 0.08, 0.9, CX - 5.4, 1.04, CZ + 4.2, WHITE));
    parts.push(box(1.6, 0.5, 0.6, CX + 3.2, 0.25, CZ + 3.8, 0x8a6a4a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.lampGlow = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.lampMat);
    this.myGeos.push(this.lampGlow.geometry);
    this.lampGlow.position.set(CX + 5.2, 3.65, CZ - 3.4);
    this.lampGlow.castShadow = false;
    this.group.add(this.lampGlow);
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 5.6, rotY: 0, text: 'RESCUE', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 6.4, z: CZ - 3.8 });
    props.add(this.group, 'floodlight', { x: CX + 6.4, z: CZ - 3.8, rotY: Math.PI, color: TURQ });
    props.add(this.group, 'cones', { x: CX, z: CZ - 4.4, rotY: 0, color: CORAL });
  }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(0.62, 0.14, 2.6, 0, 0, 0, TURQ));
    parts.push(box(0.7, 0.06, 0.7, 0, 0.1, -1.15, CORAL));
    parts.push(box(0.7, 0.06, 0.7, 0, 0.1, 1.15, CORAL));
    parts.push(box(0.08, 0.1, 2.4, -0.38, 0.06, 0, WHITE));
    parts.push(box(0.08, 0.1, 2.4, 0.38, 0.06, 0, WHITE));
    parts.push(box(0.08, 0.08, 0.08, -0.38, 0.16, -1.1, DARK));
    parts.push(box(0.08, 0.08, 0.08, 0.38, 0.16, -1.1, DARK));
    parts.push(box(0.08, 0.08, 0.08, -0.38, 0.16, 1.1, DARK));
    parts.push(box(0.08, 0.08, 0.08, 0.38, 0.16, 1.1, DARK));
    parts.push(box(0.5, 0.3, 0.12, 0, 0.2, 0.4, CORAL));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5 }));
      mesh.castShadow = false;
      this.boardGroup.add(mesh);
    }
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.elapsed = 0;
    this.rescues = 0;
    this.skimming = false;
    this.skimAcc = 0;
    this.rescueCool = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.boardGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-sand-rescue', text: 'Rescue on the skim - 6 clean rescues' });
    this.game.hud.toast('RESCUE CALL', 'Rescue only while the board skims');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, WATER_Z) });
    this.ped?.whenReady.then(() => this.ped?.play('run', 0.2)).catch(() => {});
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.skimming = false;
    this.boardGroup.visible = false;
    this.swimmer.setVisible(false);
    this.nextStart = this.game.time + 360;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset west sand rescue' });
      this.game.hud.toast('RESCUE BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-west-sand-rescue' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, WATER_Z) });
    } else {
      this.game.hud.toast('SHIFT OVER', '6 clean skim rescues needed');
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-west-sand-rescue' });
    }
    this.setHud('');
    this.ped?.whenReady.then(() => this.ped?.play('idle', 0.2)).catch(() => {});
  }

  private rescue() {
    if (!this.live || this.rescueCool > 0) return;
    this.rescueCool = 1;
    if (this.skimming) {
      this.rescues++;
      this.game.hud.toast('CLEAN RESCUE', `${this.rescues}/6 on the skim`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, WATER_Z) });
      if (this.rescues >= 6) this.end(true);
    } else {
      this.elapsed += 10;
      this.game.wanted.addHeat(10);
      this.game.hud.toast('BOARD LANDED', 'Lost 10 seconds - wait for the skim');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, WATER_Z) });
      if (this.elapsed >= this.duration) this.end(false);
    }
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.rescueCool = Math.max(0, this.rescueCool - dt);
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 9 && h < 19 && this.game.time >= this.nextStart) {
        this.nextStart = this.game.time + 360;
        this.start();
      }
      if (this.lampMat.emissiveIntensity !== 0.6) this.lampMat.emissiveIntensity = 0.6;
      this.setHud('');
      return;
    }
    this.elapsed += dt;
    this.skimAcc += dt;
    if (this.skimAcc >= 0.1) {
      this.skimAcc = 0;
      this.skimming = (this.elapsed % SKIM_CYCLE) < SKIM_LEN;
    }
    const phase = this.elapsed % SKIM_CYCLE;
    const skimT = this.skimming ? 1 - phase / SKIM_LEN : 0;
    const bx = CX + Math.sin(this.elapsed * 1.35) * 5.5;
    this.boardGroup.position.set(bx, this.skimming ? 0.55 + Math.sin(this.elapsed * 9) * 0.08 : 0.18, WATER_Z);
    this.boardGroup.rotation.z = this.skimming ? Math.sin(this.elapsed * 7) * 0.16 : 0;
    this.boardGroup.rotation.x = this.skimming ? 0.06 * skimT : 0;
    this.swimmer.set(bx + 1.6, 0.25, WATER_Z + 1.2, this.skimming ? 2.2 : 1.4);
    this.swimmer.setVisible(true);
    this.lampMat.emissiveIntensity = this.skimming ? 2.4 : 0.4;
    if (this.elapsed >= this.duration) { this.end(false); return; }
    this.setHud(`RESCUE ${this.rescues}/6 - ${Math.ceil(this.duration - this.elapsed)}s - ${this.skimming ? 'SKIM: RESCUE NOW' : 'landed - wait'}`);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ + 5)) ** 2 < 81) {
      (this.game as any).interact?.offer({
        id: 'sunset-west-sand-rescue', x: CX, y: 1, z: CZ + 5, r: 9, priority: 3,
        label: this.skimming ? 'Rescue on the skim!' : 'Board landed - wait for the skim',
        act: () => this.rescue(),
      });
    }
    if (dx * dx + dz * dz < 120 * 120 && this.ped) this.ped.update(dt);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, rescues: this.rescues, skimming: this.skimming, duration: this.duration, elapsed: Math.round(this.elapsed) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.swimmer.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetWestSandRescue;
  }
}
