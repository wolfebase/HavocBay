import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -480, CZ = -380; // pavement east of street x = -492, ground y 0, flat
const NEAR = 300;
const SAIL = 120; // seconds a sailing lasts
const GOAL = 6; // clean level boards pay PAY.job
const NPASS = 6;
const AMP = 0.24; // gangway swing amplitude, radians
const PERIOD = 3.6; // seconds per full swing
const LEVEL = 0.085; // |angle| under this = the gangway is level
const TEAL = 0x1f8a86, TEAL_DK = 0x145e5c, RUST = 0xb0532e, RUST_DK = 0x7a3420, DARK = 0x16202a;
const QUEUE_X = -478.5;

interface PedSlot { model: CharacterModel; tx: number; tz: number; state: 'queue' | 'boarded' | 'idle'; }

function tintedBox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number): void {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.translate(x, y, z);
  parts.push(g);
}

function mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class RustDocksFerryQueue implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private peds: PedSlot[] = [];
  private ring: InstHandle | null = null;
  private pivot = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2a2a1a, emissive: 0xffc85a, emissiveIntensity: 0.5, roughness: 0.4 });
  private geos: THREE.BufferGeometry[] = [];
  private car: Vehicle | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2ee6d6', size: 8 };
  private live = false;
  private timeLeft = 0;
  private boards = 0;
  private swingT = 0;
  private level = false;

  constructor(private game: Game) {
    (game as any).rustDocksFerryQueue = this;
    this.group.name = 'rust-docks-ferry-queue';
    this.runGroup.name = 'rust-docks-ferry-queue-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the FERRY sign and one small ring.
    props.add(this.group, 'sign', { x: -480.5, z: CZ + 8.5, rotY: Math.PI / 2, text: 'FERRY\nRUST DOCKS', color: TEAL });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: TEAL, owner: this.group });
    this.buildRun();
    this.buildPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f0e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.live; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(url: string, volume: number) {
    (this.game as any).audio?.play(url, { volume, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private buildRun() {
    const vc = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
    // One merged static mesh: teal ferry front + queue rail.
    const parts: THREE.BufferGeometry[] = [];
    tintedBox(parts, 1.6, 3.2, 12, -481.5, 1.6, CZ, TEAL); // hull
    tintedBox(parts, 1.8, 0.35, 12.4, -481.5, 3.35, CZ, TEAL_DK); // roof lip
    tintedBox(parts, 0.14, 0.7, 12, -482.35, 1.05, CZ, RUST); // rust stripe on the west face
    for (let i = -2; i <= 2; i++) tintedBox(parts, 0.14, 1.0, 1.3, -482.35, 2.35, CZ + i * 2.2, DARK); // windows
    tintedBox(parts, 0.9, 1.2, 0.9, -481.2, 3.95, CZ - 3, RUST); // funnel
    tintedBox(parts, 1.0, 0.18, 1.0, -481.2, 4.6, CZ - 3, RUST_DK); // funnel cap
    tintedBox(parts, 0.5, 0.5, 0.5, -481.2, 3.95, CZ + 3.2, DARK); // mast head
    tintedBox(parts, 0.12, 2.6, 0.12, -481.2, 4.6, CZ + 3.2, RUST_DK); // mast
    for (let i = -2; i <= 2; i++) tintedBox(parts, 0.12, 1.0, 0.12, -477.3, 0.5, CZ - 6 + i * 3, RUST); // queue rail posts
    tintedBox(parts, 0.12, 0.12, 12.4, -477.3, 1.02, CZ, RUST); // queue rail top
    tintedBox(parts, 0.12, 0.1, 12.4, -477.3, 0.55, CZ, RUST_DK); // queue rail mid
    const ferry = mergedMesh(parts, vc);
    if (ferry) { this.geos.push(ferry.geometry); this.runGroup.add(ferry); }
    // Front lamp: one mesh on the unique emissive material, pulses when level.
    const lampGeo = new THREE.BoxGeometry(0.16, 0.4, 0.4);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(-482.45, 1.6, CZ); lamp.castShadow = false;
    this.runGroup.add(lamp);
    // Moving thing: the gangway, pivoted at the ferry side.
    this.pivot.position.set(-481.0, 1.05, CZ);
    const gp: THREE.BufferGeometry[] = [];
    tintedBox(gp, 5.4, 0.14, 2.0, -2.5, -0.08, 0, TEAL); // deck, extends west
    tintedBox(gp, 5.4, 0.08, 0.08, -2.5, 0.42, 0.95, RUST); // side rails
    tintedBox(gp, 5.4, 0.08, 0.08, -2.5, 0.42, -0.95, RUST);
    tintedBox(gp, 0.4, 0.3, 2.2, -5.2, 0.02, 0, RUST); // tip cap
    tintedBox(gp, 0.34, 0.34, 2.24, 0.2, 0, 0, RUST_DK); // hinge drum
    for (const px of [-5.0, -2.5, 0]) {
      tintedBox(gp, 0.08, 0.5, 0.08, px, 0.22, 0.95, RUST);
      tintedBox(gp, 0.08, 0.5, 0.08, px, 0.22, -0.95, RUST);
    }
    const gang = mergedMesh(gp, vc);
    if (gang) { this.geos.push(gang.geometry); this.pivot.add(gang); }
    this.runGroup.add(this.pivot);
    // Five run-only PropKit props (with the rest sign: six in total).
    props.add(this.runGroup, 'neon', { x: -482.6, y: 2.6, z: CZ, rotY: -Math.PI / 2, text: 'FERRY', color: 0x2ee6d6 });
    props.add(this.runGroup, 'lamp', { x: -477.8, z: CZ + 7.5, color: 0xffd98a });
    props.add(this.runGroup, 'floodlight', { x: -477.8, z: CZ - 7.5, rotY: Math.PI / 2, color: 0x2ee6d6 });
    props.add(this.runGroup, 'stall', { x: -478.2, z: CZ - 9.5, rotY: -Math.PI / 2, text: 'TICKETS', color: TEAL });
    props.add(this.runGroup, 'cones', { x: -476.6, z: CZ - 3, rotY: Math.PI / 2, color: 0xff7a2a });
  }

  private buildPeds() {
    for (let i = 0; i < NPASS; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.21 + i * 0.13));
      m.object.position.set(QUEUE_X, 0, CZ + 1.5 - i * 1.9);
      this.runGroup.add(m.object);
      this.peds.push({ model: m, tx: QUEUE_X, tz: CZ + 1.5 - i * 1.9, state: 'idle' });
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    }
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'ferry sailing')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to sail`);
      return;
    }
    this.live = true;
    this.timeLeft = SAIL;
    this.boards = 0;
    this.swingT = 0;
    this.level = false;
    this.runGroup.visible = true;
    this.spawnCar();
    for (let i = 0; i < this.peds.length; i++) {
      const p = this.peds[i];
      p.state = 'queue'; p.tx = QUEUE_X; p.tz = CZ + 1.5 - i * 1.9;
      p.model.object.visible = true;
      p.model.object.position.set(QUEUE_X, 0, p.tz);
      try { p.model.play('idle', 0.1); } catch { /* clip optional */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-ferry-queue', text: 'Board on the level - 6 boards pay the job' });
    this.game.hud.toast('SAILING OPEN', 'Board only while the gangway is level');
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
  }

  private spawnCar() {
    if (this.car) return;
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-485.5, 0.9, CZ - 11), Math.PI, TEAL);
    v.input.handbrake = true;
    this.car = v;
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.cleanup();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'rust-docks-ferry-queue' });
  }

  private finishPass() {
    this.live = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry sailing - six level boards' });
    this.game.hud.toast('SAILING BANKED', `Six level boards +${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-ferry-queue' });
    this.cleanup();
  }

  private cleanup() {
    this.runGroup.visible = false;
    this.level = false;
    this.lampMat.emissiveIntensity = 0.5;
    this.removeCar();
    this.setHud('');
  }

  private attemptBoard() {
    if (!this.live || this.disposed) return;
    if (this.level) {
      const front = this.peds.find((p) => p.state === 'queue');
      if (!front) return;
      front.state = 'boarded'; front.tx = -480.2; front.tz = CZ + 0.3;
      this.boards++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'level board at the ferry' });
      this.game.hud.toast('LEVEL BOARD', `+${PAY.petty} dollars - ${this.boards}/${GOAL}`);
      this.snd('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.6);
      if (this.boards >= GOAL) this.finishPass();
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('TILTED BOARD', 'Gangway is swinging - minus 10s');
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
  }

  private movePed(p: PedSlot, d: number) {
    const o = p.model.object;
    const dx = p.tx - o.position.x, dz = p.tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return;
    const step = Math.min(dist, 1.5 * d);
    o.position.x += (dx / dist) * step;
    o.position.z += (dz / dist) * step;
    o.rotation.y = Math.atan2(dx, dz);
    if (p.state === 'boarded' && dist < 0.3) { p.state = 'idle'; o.visible = false; }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.live) {
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-ferry-queue', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start a sailing - ${PAY.petty} dollars, ${SAIL}s, ${GOAL} level boards pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.live = false;
      this.game.hud.toast('SAILING OVER', `${this.boards}/${GOAL} boards - no job bonus`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-ferry-queue' });
      this.cleanup();
      return;
    }
    // The swing is the door: level windows come twice per period.
    this.swingT += d;
    const angle = AMP * Math.sin((this.swingT / PERIOD) * Math.PI * 2);
    this.pivot.rotation.z = angle;
    this.level = Math.abs(angle) < LEVEL;
    this.lampMat.emissiveIntensity = this.level ? 3.0 : 0.6 + 0.35 * Math.sin(this.swingT * 8);
    for (const ped of this.peds) {
      this.movePed(ped, d);
      if (ped.state !== 'idle') { try { ped.model.update(d); } catch { /* clip optional */ } }
    }
    if (nearPlayer) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-ferry-queue-board', x: -480.2, y: 1, z: CZ, r: 5, priority: 6,
        label: this.level ? `Board on the level - +${PAY.petty} dollars (${this.boards}/${GOAL})` : `Gangway tilted - board costs 10s (${this.boards}/${GOAL})`,
        act: () => this.attemptBoard(),
      });
    }
    this.setHud(`FERRY ${this.boards}/${GOAL} - ${this.level ? 'LEVEL - BOARD NOW' : 'gangway swinging'} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, boards: this.boards, level: this.level, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.cleanup(); }
    this.removeCar();
    for (const p of this.peds) this.runGroup.remove(p.model.object);
    this.peds.length = 0;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rustDocksFerryQueue;
  }
}
