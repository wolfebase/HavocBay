import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 480, CZ = -288;
const NEAR = 300;
const GOAL = 6;
const RUN_TIME = 150;
const CYCLE = 4.0, PULL_LEN = 2.4;
const OPEN_ANGLE = 1.6;
const GOLD = 0xffc84a, GREEN = 0x1e6b3a;
const KEEPER_X = CX + 2.6, KEEPER_Z = CZ + 1.2;

export class CrownEastGate implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private swings = 0;
  private cycleT = 0;
  private pulling = false;
  private towedThisPull = false;
  private open = 0;
  private keeperPulling = false;
  private lastLamp = -1;
  private leaf: THREE.Group | null = null;
  private lampMat = mats.unique({ color: 0x201408, emissive: GOLD, emissiveIntensity: 0.5 });
  private keeper: Crowd | null = null;
  private car: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffc84a', size: 8 };

  constructor(private game: Game) {
    (game as any).crownEastGate = this;
    this.group.name = 'crown-east-gate';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildLeaf();
    this.buildLamp();
    props.add(this.group, 'neon', { x: CX + 0.8, y: 3.55, z: CZ, rotY: Math.PI / 2, text: 'GATE', color: GOLD });
    props.add(this.group, 'lamp', { x: CX - 3, z: CZ - 3.6 });
    props.add(this.group, 'floodlight', { x: CX - 2.2, z: CZ + 3.6, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX - 3.4, z: CZ - 1.8, rotY: Math.PI / 2, color: GOLD });
    props.add(this.group, 'crates', { x: CX - 4.2, z: CZ + 4.6 });
    props.add(this.group, 'barrier', { x: CX - 4, z: CZ - 5.2, rotY: Math.PI / 2, color: GOLD });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: GREEN, owner: this.group });
    this.keeper = crowd('worker', 1, { owner: this.group, act: 'stand', look: () => ({ top: GREEN }) });
    this.keeper.setAt(0, KEEPER_X, 0, KEEPER_Z, -Math.PI / 2);
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }

  private beam(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx) g.rotateX(rx);
    g.translate(x, y, z);
    list.push(g);
  }

  private merged(list: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  }

  private buildFront() {
    const stone: THREE.BufferGeometry[] = [];
    this.box(stone, 1.3, 3.8, 1.3, CX, 1.9, CZ - 4.4);
    this.box(stone, 1.3, 3.8, 1.3, CX, 1.9, CZ + 4.4);
    this.box(stone, 1.7, 0.35, 1.7, CX, 0.18, CZ - 4.4);
    this.box(stone, 1.7, 0.35, 1.7, CX, 0.18, CZ + 4.4);
    this.box(stone, 1.2, 0.7, 10.2, CX, 3.55, CZ);
    this.box(stone, 1.6, 0.3, 10.6, CX, 3.98, CZ);
    this.box(stone, 0.5, 0.5, 0.5, CX, 4.25, CZ - 4.4);
    this.box(stone, 0.5, 0.5, 0.5, CX, 4.25, CZ + 4.4);
    const front = this.merged(stone, mats.look('stone'));
    if (front) this.group.add(front);
    const crest: THREE.BufferGeometry[] = [];
    const gem = new THREE.SphereGeometry(0.55, 14, 10).toNonIndexed();
    gem.translate(CX, 4.55, CZ);
    crest.push(gem);
    this.box(crest, 1.6, 0.22, 1.6, CX, 4.15, CZ);
    this.box(crest, 0.3, 0.5, 0.3, CX, 4.9, CZ);
    const crestMesh = this.merged(crest, mats.std({ color: GOLD, roughness: 0.35, metalness: 0.85 }));
    if (crestMesh) this.group.add(crestMesh);
  }

  private buildLeaf() {
    const parts: THREE.BufferGeometry[] = [];
    for (const y of [0.5, 1.5, 2.5]) this.box(parts, 0.14, 0.28, 3.7, 0, y, 1.85);
    for (let i = 0; i < 5; i++) this.box(parts, 0.12, 2.6, 0.12, 0, 1.5, 0.4 + i * 0.8);
    this.box(parts, 0.22, 2.9, 0.22, 0, 1.5, 0.1);
    this.box(parts, 0.18, 2.9, 0.18, 0, 1.5, 3.75);
    this.box(parts, 0.3, 0.4, 0.4, 0, 2.6, 3.85);
    this.beam(parts, 0.08, 0.08, 2.1, 0, 2.05, 2.85, 0.72);
    this.beam(parts, 0.08, 0.08, 2.1, 0, 1.55, 2.85, -0.72);
    this.box(parts, 0.09, 1.5, 0.09, 0, 1.85, 3.85);
    this.box(parts, 0.09, 0.9, 0.09, 0, 0.45, 3.85);
    const mesh = this.merged(parts, mats.std({ color: GREEN, roughness: 0.55, metalness: 0.45 }));
    const pivot = new THREE.Group();
    if (mesh) pivot.add(mesh);
    pivot.position.set(CX, 0, CZ - 3.9);
    this.leaf = pivot;
    this.group.add(pivot);
  }

  private buildLamp() {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 0.14, 0.14, 1.4, CX + 0.4, 3.2, CZ, Math.PI / 2);
    const head = new THREE.SphereGeometry(0.28, 12, 9).toNonIndexed();
    head.translate(CX + 0.9, 3.2, CZ);
    parts.push(head);
    const mesh = this.merged(parts, this.lampMat);
    if (mesh) this.group.add(mesh);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 5.5, 0.9, CZ - 8), 0, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crown east gate')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.timeLeft = RUN_TIME;
    this.swings = 0;
    this.cycleT = 0;
    this.pulling = false;
    this.towedThisPull = false;
    this.open = 0;
    this.game.hud.toast('CROWN EAST GATE', `Ride the keeper pull - ${GOAL} tows pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-east-gate', text: 'Tow the gate on the keeper pull' });
  }

  stop() {
    if (!this.live) return;
    this.finish(false);
  }

  private tow() {
    if (!this.live) return;
    if (this.pulling && !this.towedThisPull) {
      this.towedThisPull = true;
      this.swings++;
      this.game.hud.toast('TOWED ON THE PULL', `${this.swings}/${GOAL} clean swings`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.swings >= GOAL) this.finish(true);
      return;
    }
    if (this.pulling) {
      this.game.hud.toast('ALREADY TOWED', 'Wait for the next pull');
      return;
    }
    this.timeLeft -= 10;
    this.game.hud.toast('SLACK ROPE', 'The gate did not move - 10 seconds lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private finish(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.pulling = false;
    this.open = 0;
    this.setLeaf(0);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown east gate banked' });
      this.game.hud.toast('GATE BANKED', `+${PAY.job} dollars - ${GOAL} clean swings`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-east-gate' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('GATE OVER', `${this.swings}/${GOAL} clean swings`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-east-gate' });
    }
    this.setHud('');
  }

  private setLeaf(open: number) {
    if (this.leaf) this.leaf.rotation.y = OPEN_ANGLE * open;
  }

  private setLamp(v: number) {
    if (Math.abs(v - this.lastLamp) < 0.05) return;
    this.lastLamp = v;
    this.lampMat.emissiveIntensity = v;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.live; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const keeperNear = dx * dx + dz * dz < 14400;
    if (!this.live) {
      if (!this.car || this.car.destroyed) this.spawnCar();
      this.setLeaf(0);
      this.setLamp(0.6 + Math.sin(this.game.time * 2) * 0.25);
      if (keeperNear && this.keeper) {
        if (this.keeperPulling) { this.keeperPulling = false; this.keeper.act(0, 'stand'); }
        this.keeper.setAt(0, KEEPER_X, 0, KEEPER_Z, -Math.PI / 2);
      }
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'crown-east-gate-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start the rope swing - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud(`The keeper pulls the rope - ${GOAL} tows pay ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    this.cycleT += d;
    const phase = this.cycleT % CYCLE;
    const wasPulling = this.pulling;
    this.pulling = phase < PULL_LEN;
    if (this.pulling && !wasPulling) this.towedThisPull = false;
    if (this.pulling) {
      const prog = phase / PULL_LEN;
      this.open = prog * prog * (3 - 2 * prog);
    } else {
      this.open = Math.max(0, 1 - (phase - PULL_LEN) / (CYCLE - PULL_LEN));
    }
    this.setLeaf(this.open);
    this.setLamp(this.pulling ? 2.2 + Math.sin(this.game.time * 10) * 0.6 : 0.5 + Math.sin(this.game.time * 2) * 0.2);
    this.ring.setColor(this.pulling ? GOLD : GREEN);
    if (keeperNear && this.keeper) {
      if (this.pulling !== this.keeperPulling) {
        this.keeperPulling = this.pulling;
        this.keeper.act(0, this.pulling ? 'work' : 'stand');
      }
      if (this.pulling) {
        this.keeper.beat(0, this.game.time * 1.8);
        this.keeper.setAt(0, KEEPER_X + 0.45 * this.open, 0, KEEPER_Z, -Math.PI / 2);
      } else {
        this.keeper.setAt(0, KEEPER_X, 0, KEEPER_Z, -Math.PI / 2);
      }
    }
    this.setHud(`GATE ${this.swings}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.pulling ? 'KEEPER PULLING - TOW NOW' : 'rope slack - wait'}`);
    if (nearPlayer) {
      (this.game as any).interact?.offer({
        id: 'crown-east-gate-tow', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.pulling ? 'Tow the gate - on the pull' : 'Tow the gate - rope slack',
        act: () => this.tow(),
      });
    }
    if (this.timeLeft <= 0) this.finish(false);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, swings: this.swings, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), pulling: this.pulling, open: Math.round(this.open * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setLeaf(0);
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    this.keeper?.dispose();
    this.keeper = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.lampMat.dispose();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownEastGate;
  }
}
