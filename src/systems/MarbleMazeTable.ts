import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 2020, CZ = -400;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 19;
const RUN_TIME = 240;
const MAX_TILT = 0.19; // ~11 degrees
const LEVEL_DEG = 4 * Math.PI / 180;
const ACCEL = 7.5; // marble accel at full tilt (m/s^2, board-local)
const HALF_W = 2, HALF_D = 1.5;
const START_X = -1.55, START_Z = -1.12;
const CUP_X = 1.35, CUP_Z = 1.15;

interface Gate { z: number; gapMin: number; gapMax: number; bar: THREE.Mesh; valve: THREE.Mesh; openT: number }
interface Hole { x: number; z: number; r: number }

const _e = new THREE.Euler();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.clone().toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(_e.set(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}

export class MarbleMazeTable implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private board = new THREE.Group();
  private disposed = false;
  private gy = 50.3;
  private running = false;
  private elapsed = 0;
  private marbles = 5;
  private tiltX = 0; private tiltZ = 0;
  private mx = START_X; private mz = START_Z;
  private vx = 0; private vz = 0;
  private gates: Gate[] = [];
  private holes: Hole[] = [
    { x: -0.7, z: -0.9, r: 0.12 }, { x: 0.55, z: -0.75, r: 0.12 }, { x: -0.35, z: -0.05, r: 0.13 },
    { x: 0.85, z: 0.35, r: 0.12 }, { x: -1.15, z: 0.85, r: 0.12 },
  ];
  private marble!: THREE.Mesh;
  private cupMat = mats.unique({ color: 0xd8a41c, roughness: 0.25, metalness: 0.9, emissive: 0x664d00, emissiveIntensity: 0.6 });
  private watchers: CharacterModel[] = [];
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).marbleMazeTable = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 50.3 */ }
    this.group.name = 'marble-maze-table';
    game.gfx.scene.add(this.group);
    this.buildStand();
    this.buildBoard();
    this.buildDressing();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private mergeMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  private buildStand() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy;
    for (const sx of [-1.7, 1.7]) for (const sz of [-1.2, 1.2])
      parts.push(part(new THREE.BoxGeometry(0.14, 1.05, 0.14), CX + sx, gy + 0.52, CZ + sz, 0, 0, sx > 0 ? -0.06 : 0.06));
    for (const sz of [-1.2, 1.2]) parts.push(part(new THREE.BoxGeometry(3.6, 0.12, 0.12), CX, gy + 0.35, CZ + sz));
    for (const sx of [-1.7, 1.7]) parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 2.6), CX + sx, gy + 0.35, CZ));
    parts.push(part(new THREE.BoxGeometry(3.9, 0.1, 2.9), CX, gy + 0.95, CZ));
    this.mergeMesh(parts, mats.std({ color: 0x5a4632, roughness: 0.85 }), this.group);
    // pivot axle under the board
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.6, 10).rotateZ(Math.PI / 2), mats.std({ color: 0xb8bec4, roughness: 0.35, metalness: 0.8 }));
    this.geos.push(axle.geometry);
    axle.position.set(CX, gy + 1.08, CZ); axle.castShadow = false;
    this.group.add(axle);
  }

  private buildBoard() {
    this.board.position.set(CX, this.gy + 1.12, CZ);
    this.group.add(this.board);
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(HALF_W * 2, 0.09, HALF_D * 2), 0, -0.045, 0));
    parts.push(part(new THREE.BoxGeometry(HALF_W * 2 + 0.16, 0.16, 0.12), 0, 0.02, -HALF_D - 0.04));
    parts.push(part(new THREE.BoxGeometry(HALF_W * 2 + 0.16, 0.16, 0.12), 0, 0.02, HALF_D + 0.04));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.16, HALF_D * 2 + 0.16), -HALF_W - 0.04, 0.02, 0));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.16, HALF_D * 2 + 0.16), HALF_W + 0.04, 0.02, 0));
    this.mergeMesh(parts, mats.std({ color: 0x14605c, roughness: 0.5 }), this.board);
    // hole rims + dark wells, one merged mesh
    const hp: THREE.BufferGeometry[] = [];
    for (const h of this.holes) {
      hp.push(part(new THREE.CylinderGeometry(h.r + 0.035, h.r + 0.035, 0.03, 14), h.x, 0.005, h.z));
      hp.push(part(new THREE.CylinderGeometry(h.r, h.r, 0.04, 14), h.x, -0.015, h.z));
    }
    const holesMesh = this.mergeMesh(hp, mats.std({ color: 0x111111, roughness: 0.9 }), this.board);
    if (holesMesh) holesMesh.material = mats.std({ color: 0x0a0a0a, roughness: 1 });
    // start pad
    const pad = new THREE.Mesh(new THREE.CircleGeometry(0.22, 18).rotateX(-Math.PI / 2), mats.basic({ color: 0xffd23f }));
    this.geos.push(pad.geometry);
    pad.position.set(START_X, 0.002, START_Z);
    this.board.add(pad);
    // gold cup
    const cupParts: THREE.BufferGeometry[] = [];
    cupParts.push(part(new THREE.CylinderGeometry(0.26, 0.17, 0.24, 18), CUP_X, 0.12, CUP_Z));
    cupParts.push(part(new THREE.TorusGeometry(0.26, 0.03, 8, 20).rotateX(Math.PI / 2), CUP_X, 0.24, CUP_Z));
    const cup = this.mergeMesh(cupParts, this.cupMat, this.board);
    if (cup) cup.castShadow = false;
    // gates: side rails + a sliding centre bar + a valve wheel
    const gateDefs: { z: number; gapMin: number; gapMax: number }[] = [
      { z: -0.45, gapMin: -1.1, gapMax: -0.55 },
      { z: 0.15, gapMin: 0.35, gapMax: 0.95 },
      { z: 0.8, gapMin: -0.9, gapMax: -0.3 },
    ];
    const railMat = mats.std({ color: 0x8f979e, roughness: 0.35, metalness: 0.8 });
    const barMat = mats.std({ color: 0xd8322a, roughness: 0.5 });
    for (const gd of gateDefs) {
      const railParts: THREE.BufferGeometry[] = [];
      railParts.push(part(new THREE.BoxGeometry(gd.gapMin + HALF_W, 0.06, 0.08), (-HALF_W + gd.gapMin) / 2, 0.03, gd.z));
      railParts.push(part(new THREE.BoxGeometry(HALF_W - gd.gapMax, 0.06, 0.08), (gd.gapMax + HALF_W) / 2, 0.03, gd.z));
      this.mergeMesh(railParts, railMat, this.board);
      const barGeo = new THREE.BoxGeometry(gd.gapMax - gd.gapMin + 0.06, 0.09, 0.08);
      this.geos.push(barGeo);
      const bar = new THREE.Mesh(barGeo, barMat);
      bar.position.set((gd.gapMin + gd.gapMax) / 2, 0.045, gd.z);
      this.board.add(bar);
      const valveGeo = new THREE.TorusGeometry(0.09, 0.02, 8, 14).rotateX(Math.PI / 2);
      this.geos.push(valveGeo);
      const valve = new THREE.Mesh(valveGeo, barMat);
      valve.position.set(gd.gapMin - 0.22, 0.12, gd.z);
      this.board.add(valve);
      this.gates.push({ z: gd.z, gapMin: gd.gapMin, gapMax: gd.gapMax, bar, valve, openT: 0 });
    }
    // marble: one mesh, rolls on the board
    const mGeo = new THREE.SphereGeometry(0.07, 16, 12);
    this.geos.push(mGeo);
    this.marble = new THREE.Mesh(mGeo, mats.unique({ color: 0xe23b3b, roughness: 0.15, metalness: 0.3, emissive: 0x330000 }));
    this.marble.position.set(START_X, 0.07, START_Z);
    this.marble.castShadow = false;
    this.board.add(this.marble);
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
  }

  private buildDressing() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: CX - 5.5, y: gy, z: CZ + 3.5, rotY: 0.5, text: 'MARBLE MAZE', color: 0xffd23f });
    props.add(this.group, 'desk', { x: CX + 4.6, y: gy, z: CZ + 3.2, rotY: -0.4, text: 'TICKETS' });
    props.add(this.group, 'lamp', { x: CX - 4.2, y: gy, z: CZ - 4.2 });
    props.add(this.group, 'floodlight', { x: CX + 4.8, y: gy, z: CZ - 4.4, rotY: -0.6, color: 0xffe6a0 });
    const spots: [number, number, number][] = [[-3.6, -2.6, 0.7], [3.6, -2.8, -0.7], [-3.8, 2.7, -0.4], [3.8, 2.8, 0.4]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      m.object.position.set(CX + spots[i][0], gy, CZ + spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.watchers.push(m);
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start(free = false) {
    if (this.disposed || this.running) return;
    if (!this.isOpen()) { this.game.hud.toast('MARBLE MAZE CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    if (!free && !charge(this.game, PAY.petty, 'marble maze entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.elapsed = 0; this.marbles = 5;
    this.tiltX = 0; this.tiltZ = 0; this.vx = 0; this.vz = 0;
    this.resetMarble();
    this.game.bus.emit('mission', { kind: 'start', id: 'marble-maze', text: 'Tilt the board - cup in 90s for big pay' });
    this.game.hud.toast('MARBLE MAZE', 'A/D and W/S tilt - keep level to open gates');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'marble-maze' });
  }

  private resetMarble() { this.mx = START_X; this.mz = START_Z; this.vx = 0; this.vz = 0; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  private stepRun(d: number) {
    this.elapsed += d;
    const left = RUN_TIME - this.elapsed;
    if (left <= 0) { this.stop(); this.game.hud.toast('TIME UP', 'The table folds - try again'); return; }
    const ax = this.game.input.axis('KeyA', 'KeyD');
    const az = this.game.input.axis('KeyS', 'KeyW');
    const rate = 3.2;
    this.tiltX += (ax * MAX_TILT - this.tiltX) * Math.min(1, rate * d);
    this.tiltZ += (az * MAX_TILT - this.tiltZ) * Math.min(1, rate * d);
    this.board.rotation.z = -this.tiltX;
    this.board.rotation.x = this.tiltZ;
    // marble rolls toward the tilt, with inertia and friction
    this.vx += Math.sin(this.tiltX) * ACCEL * d;
    this.vz += Math.sin(this.tiltZ) * ACCEL * d;
    const damp = Math.exp(-0.55 * d);
    this.vx *= damp; this.vz *= damp;
    const prevZ = this.mz;
    this.mx += this.vx * d; this.mz += this.vz * d;
    // walls
    if (this.mx < -HALF_W + 0.12) { this.mx = -HALF_W + 0.12; this.vx = Math.abs(this.vx) * 0.55; }
    if (this.mx > HALF_W - 0.12) { this.mx = HALF_W - 0.12; this.vx = -Math.abs(this.vx) * 0.55; }
    if (this.mz < -HALF_D + 0.12) { this.mz = -HALF_D + 0.12; this.vz = Math.abs(this.vz) * 0.55; }
    if (this.mz > HALF_D - 0.12) { this.mz = HALF_D - 0.12; this.vz = -Math.abs(this.vz) * 0.55; }
    // gates: closed unless board is level within 4 degrees
    const level = Math.abs(this.tiltX) <= LEVEL_DEG && Math.abs(this.tiltZ) <= LEVEL_DEG;
    for (const g of this.gates) {
      g.openT += ((level ? 1 : 0) - g.openT) * Math.min(1, 6 * d);
      g.bar.position.y = 0.045 - g.openT * 0.09;
      g.valve.rotation.y += d * (level ? 3 : 0.4);
      if (g.openT < 0.5 && this.mx > g.gapMin - 0.06 && this.mx < g.gapMax + 0.06) continue;
      if (g.openT < 0.5 && ((prevZ < g.z && this.mz >= g.z) || (prevZ > g.z && this.mz <= g.z))) {
        this.mz = g.z; this.vz = -this.vz * 0.4;
      }
    }
    // holes
    for (const h of this.holes) {
      const dx = this.mx - h.x, dz = this.mz - h.z;
      if (dx * dx + dz * dz < h.r * h.r) {
        this.marbles--;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/footstep_carpet_000.ogg', { volume: 0.5, position: this.game.player.position });
        if (this.marbles <= 0) { this.stop(); this.game.hud.toast('OUT OF MARBLES', 'Five lost to the holes'); return; }
        this.game.hud.toast('IN THE HOLE', `${this.marbles} marbles left`);
        this.resetMarble();
        break;
      }
    }
    // cup
    const cdx = this.mx - CUP_X, cdz = this.mz - CUP_Z;
    if (cdx * cdx + cdz * cdz < 0.055) {
      const pay = this.elapsed < 60 ? PAY.score : this.elapsed < 90 ? PAY.job : PAY.petty;
      this.stop();
      this.game.bus.emit('cash', { amount: pay, reason: 'marble maze cup' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'marble-maze' });
      this.game.hud.toast('IN THE CUP', `+${pay} dollars in ${Math.round(this.elapsed)}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
      return;
    }
    // roll the marble mesh and pulse the cup
    this.marble.position.set(this.mx, 0.07, this.mz);
    this.marble.rotation.x += this.vz * d / 0.07;
    this.marble.rotation.z -= this.vx * d / 0.07;
    this.cupMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 4) * 0.35;
    this.setHud(`MARBLE ${this.marbles} left - ${Math.ceil(left)}s - cup ${Math.round(this.elapsed)}s`);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (this.isOpen() && pNear && !this.running && !this.game.player.vehicle && !this.game.dead) {
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'marble-maze', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
        label: `Play Marble Maze - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    if (this.running) {
      if (!pNear && (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 400) { this.stop(); this.game.hud.toast('WALKED AWAY', 'Run cancelled'); }
      else this.stepRun(d);
    } else {
      this.board.rotation.x *= Math.exp(-3 * d);
      this.board.rotation.z *= Math.exp(-3 * d);
      this.marble.position.set(this.mx, 0.07, this.mz);
      this.cupMat.emissiveIntensity = 0.4 + Math.sin(this.game.time * 2) * 0.25;
      if (!pNear) this.setHud('');
    }
    if (dx * dx + dz * dz < 120 * 120) for (const w of this.watchers) w.update(dt);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.isOpen(),
      marbles: this.marbles, elapsed: Math.round(this.elapsed),
      tiltDeg: Math.round(Math.hypot(this.tiltX, this.tiltZ) * 57.3), gatesOpen: this.gates.filter((g) => g.openT > 0.5).length,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.cupMat.dispose();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).marbleMazeTable;
  }
}
