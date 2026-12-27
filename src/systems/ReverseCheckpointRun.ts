// clearing: 24
/**
 * S2453 Reverse-Only Checkpoint Run - forward gets you nowhere.
 * Drive forward to reach a gate, then back up through it: only a reverse
 * entry banks. A forward entry costs PAY.petty and the gate flips to a
 * new angle (its ring snaps 90 degrees around its post). 5 reverse
 * entries pay PAY.job; a clean run with no forward entry pays PAY.score
 * on top. Forest clearing at (-1256, -1462), open 10:00-19:00.
 * Perf: 1 spawned car, 1 ring batch + 1 arrow batch, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -1256, CZ = -1462;
const NEAR = 300;
const DURATION = 300;
const OPEN_H = 10, CLOSE_H = 19;
const GATE_R = 5;
const RING_OFF = 3; // ring sits this far from its post along the gate angle
const ENTRY_SPEED = 1.0; // m/s: slower than this is a crawl, not an entry

const START: readonly [number, number] = [CX + 6, CZ + 12];

// Five posts on a loop around the clearing, 40 m out.
const POSTS: readonly (readonly [number, number])[] = [
  [CX + 40, CZ],
  [CX + 12.4, CZ - 38.0],
  [CX - 32.4, CZ - 23.6],
  [CX - 32.4, CZ + 23.6],
  [CX + 12.4, CZ + 38.0],
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function pad(w: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = flat(new THREE.BoxGeometry(w, 0.35, d));
  if (ry) g.rotateY(ry);
  g.translate(x, y + 0.17, z);
  return tint(g, hex);
}

interface Gate { angle: number; rx: number; rz: number; ry: number; }

export class ReverseCheckpointRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private rings: InstBatch;
  private arrows: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private disposed = false;
  private car: Vehicle | null = null;
  private baseY = 68.6;
  private gates: Gate[] = [];

  private running = false;
  private timeLeft = DURATION;
  private index = 0; // next gate to clear, in reverse
  private reverseCount = 0;
  private forwardFault = false;
  private inside = false; // already triggered on the current gate

  constructor(private game: Game) {
    (game as any).reverseCheckpointRun = this;
    this.group.name = 'reverse-checkpoint-run';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', POSTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.arrows = inst.batch('arrow', POSTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.resetGates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9feaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    // Dirt pads under each gate post and the start: one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of POSTS) parts.push(pad(11, 11, x, this.yAt(x, z), z, 0x8a7355, Math.random() * 0.4 - 0.2));
    parts.push(pad(13, 10, START[0], this.yAt(START[0], START[1]), START[1], 0x9a8060, 0.1));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Start gantry + dressing, kept off the pads so the loop stays drivable.
    props.add(this.group, 'gantry', { x: CX - 4, z: CZ + 8, rotY: 0.4, text: 'REVERSE ONLY', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: CX - 10, y: this.baseY + 4.2, z: CZ + 2, text: 'BACK UP!', color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: CX + 14, z: CZ - 6, rotY: 0.5, color: 0xff8a2a });
    props.add(this.group, 'cones', { x: CX - 14, z: CZ - 12, rotY: -0.3, color: 0xff8a2a });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ + 10, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 14, z: CZ + 12, rotY: 0.6, color: 0x2fd8ff });
    props.add(this.group, 'crates', { x: CX + 11, z: CZ - 12, rotY: -0.3, color: 0xd8a24a });
    props.add(this.group, 'barrels', { x: CX - 12, z: CZ - 12, rotY: 0.25, color: 0x2f8f5b });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private refreshGate(i: number, color: number) {
    const post = POSTS[i], g = this.gates[i];
    // Ring sits RING_OFF along the gate angle from its post.
    const rx = post[0] + Math.sin(g.angle) * RING_OFF;
    const rz = post[1] + Math.cos(g.angle) * RING_OFF;
    g.rx = rx; g.rz = rz; g.ry = this.yAt(rx, rz);
    _q.setFromAxisAngle(_up, g.angle);
    _m.compose(_p.set(rx, g.ry + 0.15, rz), _q, _s.set(GATE_R, GATE_R, GATE_R));
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.setHex(color));
    _m.compose(_p.set(rx, g.ry + 4.4, rz), _q, _s.set(0.8, 1.1, 0.8));
    this.arrows.setMatrixAt(i, _m);
    this.arrows.setColorAt(i, _c.setHex(color));
  }

  private resetGates() {
    this.gates = POSTS.map(([x, z]) => ({ angle: Math.atan2(CX - x, CZ - z), rx: x, rz: z, ry: this.yAt(x, z) }));
    for (let i = 0; i < POSTS.length; i++) this.refreshGate(i, 0x2a5a66);
    this.refreshGate(0, 0x2fd8ff);
  }

  private playerCar(): Vehicle | null {
    const v = this.game.player?.vehicle ?? null;
    if (v && !v.destroyed) return v;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle === this.car) return this.car;
    return null;
  }

  private spawnCar() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(START[0], this.yAt(START[0], START[1]) + 1.2, START[1]), -0.6, 0x2fd8ff);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'reverse checkpoint entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.spawnCar();
    this.running = true;
    this.timeLeft = DURATION;
    this.index = 0;
    this.reverseCount = 0;
    this.forwardFault = false;
    this.inside = false;
    this.resetGates();
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-checkpoint', text: 'Reverse-Only Checkpoint Run: back up through each gate' });
    this.game.hud.toast('REVERSE ONLY', `5 gates - drive forward, then back up through each - ${PAY.job} dollars to finish`);
    this.setHud('DRIVE FORWARD TO THE GATE - THEN BACK UP THROUGH IT');
  }

  public stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle?.(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-checkpoint' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'reverse checkpoint run' });
      if (!this.forwardFault) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean reverse checkpoint run' });
        this.game.hud.toast('CLEAN REVERSE RUN', `+${PAY.job + PAY.score} dollars - no forward entries!`);
      } else {
        this.game.hud.toast('ALL 5 GATES REVERSED', `+${PAY.job} dollars`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-checkpoint' });
    }
    this.resetGates();
  }

  private onReverseEntry() {
    const done = this.index;
    this.reverseCount++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'reverse gate entry' });
    this.game.hud.toast(`GATE ${done + 1}/5 REVERSED`, `+${PAY.petty} dollars - forward to the next gate`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
    this.refreshGate(done, 0x3cdc5a);
    this.index++;
    this.inside = true;
    if (this.index >= POSTS.length) { this.stop(true); return; }
    this.refreshGate(this.index, 0x2fd8ff);
  }

  private onForwardEntry() {
    const g = this.gates[this.index];
    const taken = takeUpTo(this.game, PAY.petty, 'forward gate entry');
    g.angle += Math.PI / 2;
    this.forwardFault = true;
    this.inside = true;
    this.refreshGate(this.index, 0xffb13d);
    this.game.hud.toast('FORWARD ENTRY', `-${taken} dollars - gate flipped! Back up through it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);

    const p = this.game.player?.position;
    if (p && !this.running && this.open() && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'reverse-checkpoint-start', x: CX, y: this.baseY + 1, z: CZ, r: 10, priority: 3, vehicleOk: true,
        label: `Start Reverse Run - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    if (!this.running) { this.setHud(''); return; }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); this.game.hud.toast('TIME UP', 'The gates reset'); return; }

    const car = this.playerCar();
    const g = this.gates[this.index];
    if (!car || !g) {
      this.setHud(`REVERSE RUN - get in the cyan car  ${this.reverseCount}/5`);
      return;
    }
    const dist2 = (car.position.x - g.rx) ** 2 + (car.position.z - g.rz) ** 2;
    if (dist2 > (GATE_R + 3) * (GATE_R + 3)) this.inside = false;
    if (!this.inside && dist2 < GATE_R * GATE_R && Math.abs(car.speed) > ENTRY_SPEED) {
      if (car.speed < 0) this.onReverseEntry(); else this.onForwardEntry();
    }
    this.blip.x = g.rx; this.blip.z = g.rz;
    this.blip.color = this.inside ? '#ffb13d' : '#2fd8ff';
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    this.setHud(`REVERSE GATE ${this.reverseCount + 1}/5 - ${mm}:${String(ss).padStart(2, '0')} - drive forward, back up through it`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      index: this.index,
      reverseCount: this.reverseCount,
      forwardFault: this.forwardFault,
      timeLeft: Math.round(this.timeLeft),
      car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.rings.dispose();
    this.arrows.dispose();
    this.hud?.remove();
    delete (this.game as any).reverseCheckpointRun;
  }
}
