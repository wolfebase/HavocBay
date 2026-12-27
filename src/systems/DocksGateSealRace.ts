import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { herd, type Herd } from '../render/AnimalKit';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

// Rust Docks Gate Seal Race: the cut is the pass. A seal only passes while the
// boat is still cutting through the gate, so you race the cut, never a finish
// line. Boat pings back and forth through the gate front; tap the pass offer
// while the lamp is teal and the boat is inside the gate. A pass on a stopped
// boat costs 10 s. Six clean passes bank PAY.gig; a clean race clears 25 heat.
// Seals are AnimalKit 'dog' herds scaled down (no seal kind exists yet) with
// grey coats; they sit on the haul-out while the boat is stopped.
const CX = -52, CZ = -480;
const NEAR = 300;
const RACE_S = 180;
const NEED = 6;
const GATE_HALF = 6;
const BOAT_SPEED = 4;
const BOAT_LO = -72, BOAT_HI = -32;
const STOP_S = 2.2;
const RUST = 0x8a4a2e, RUST_DARK = 0x4a2c1e, TEAL = 0x2fd8c8, SODIUM = 0xffb84d, STEEL = 0x6a7680;

const _col = new THREE.Color();

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  const g = paint(new THREE.BoxGeometry(w, h, d), hex);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(g);
}

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.userData.noBatch = true;
  return mesh;
}

export class DocksGateSealRace implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private gateMat = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.35 });
  private boatMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 });
  private lampMat = mats.unique({ color: 0x222222, emissive: TEAL, emissiveIntensity: 1.4, roughness: 0.4 });
  private gateMesh: THREE.Mesh | null = null;
  private boat: THREE.Group | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private seals: Herd | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  active = false;
  private clean = 0;
  private penalties = 0;
  private timeLeft = 0;
  private boatX = BOAT_LO;
  private dir = 1;
  private cuttingPhase = true;
  private stopT = 0;
  private cutting = false;
  private checkAcc = 0;
  private passCd = 0;
  private elapsed = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).docksGateSealRace = this;
    this.group.name = 'docks-gate-seal-race';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: GATE_HALF + 1, color: TEAL, owner: this.group, visible: false });
    this.seals = herd('dog', 3, { owner: this.group, scale: 0.55, colors: [0x8fa3ad, 0x6b7f88, 0x9fb4bc], sit: true });
    for (let i = 0; i < 3; i++) this.seals.setVisible(i, false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(localStorage.getItem('havocbay-docks-gate-best') || 0) || 0; } catch { /* first run */ }
    this.spawnCar();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'docks-gate-seal-race', name: 'SEAL GATE', glyph: 'S', bg: '#0f6f6a',
      rows: () => [
        { t: 'Gate Seal Race', s: this.active ? `${this.clean}/${NEED} passes - ${Math.ceil(this.timeLeft)}s` : `Entry ${PAY.petty} dollars - 6 clean passes pay ${PAY.gig} dollars`, c: '#2fd8c8' },
        { t: 'Start a race', s: this.active ? 'Race live - tap the pass offer on the cut' : 'Tap the prompt at the gate', act: () => this.start() },
      ],
    });
  }

  private build() {
    const gp: THREE.BufferGeometry[] = [];
    box(gp, 0.7, 4.4, 0.7, RUST, -5.5, 2.2, 0);
    box(gp, 0.7, 4.4, 0.7, RUST, 5.5, 2.2, 0);
    box(gp, 12.4, 0.8, 0.7, RUST_DARK, 0, 4.4, 0);
    box(gp, 12.4, 0.35, 0.5, TEAL, 0, 3.6, 0.35);
    box(gp, 11.6, 0.35, 0.5, TEAL, 0, 1.1, 0.35);
    box(gp, 1.4, 0.5, 1.4, RUST_DARK, -5.5, 0.25, 0);
    box(gp, 1.4, 0.5, 1.4, RUST_DARK, 5.5, 0.25, 0);
    box(gp, 0.9, 0.5, 0.9, STEEL, 0, 4.95, 0);
    this.gateMesh = merged(gp, this.gateMat);
    if (this.gateMesh) { this.gateMesh.position.set(CX, 0, CZ); this.gateMesh.name = 'gate-front'; this.group.add(this.gateMesh); this.myGeos.push(this.gateMesh.geometry); }
    const lampGeo = new THREE.SphereGeometry(0.34, 10, 8);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX, 5.25, CZ);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    this.myGeos.push(lampGeo);
    // Boat: one merged mesh, facing +z, length along z.
    const bp: THREE.BufferGeometry[] = [];
    box(bp, 2.2, 0.9, 7, 0x5a4632, 0, 0.55, 0);
    box(bp, 1.9, 0.6, 1.4, 0x6e563c, 0, 0.5, 3.8, 0.5);
    box(bp, 1.9, 0.6, 1.4, 0x6e563c, 0, 0.5, -3.8, -0.5);
    box(bp, 2.3, 0.18, 7.2, TEAL, 0, 1.05, 0);
    box(bp, 1.6, 0.85, 2.2, 0x37474f, 0, 1.45, -0.6);
    box(bp, 1.7, 0.3, 2.3, TEAL, 0, 1.95, -0.6);
    box(bp, 0.7, 0.5, 0.7, RUST, -0.5, 1.25, 1.8);
    box(bp, 0.7, 0.5, 0.7, RUST_DARK, 0.5, 1.25, 1.8);
    const mast = paint(new THREE.CylinderGeometry(0.07, 0.09, 3.4, 6), STEEL);
    mast.translate(0, 3.1, -0.6);
    bp.push(mast);
    this.boat = new THREE.Group();
    this.boat.name = 'gate-boat';
    const boatMesh = merged(bp, this.boatMat);
    if (boatMesh) { this.boat.add(boatMesh); this.myGeos.push(boatMesh.geometry); }
    this.boat.visible = false;
    this.group.add(this.boat);
    // Dressing on the pavement north of the gate (street z = -492 stays free).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6, text: 'GATE', color: TEAL });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 1, color: SODIUM });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 1, color: TEAL });
    props.add(this.group, 'cones', { x: CX - 9, z: CZ - 3.5, rotY: Math.PI / 2, color: 0xff6a2a });
    props.add(this.group, 'barrier', { x: CX + 8.5, z: CZ - 3.5, rotY: Math.PI / 2, color: RUST });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('hatchback-sports', new THREE.Vector3(CX - 6, 0.9, CZ - 5.5), Math.PI / 2, 0x2a6f6a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'docks gate seal race')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true;
    this.clean = 0;
    this.penalties = 0;
    this.timeLeft = RACE_S;
    this.elapsed = 0;
    this.passCd = 0;
    this.checkAcc = 0;
    this.boatX = BOAT_LO;
    this.dir = 1;
    this.cuttingPhase = true;
    this.stopT = 0;
    this.cutting = false;
    if (this.boat) { this.boat.visible = true; this.boat.position.set(this.boatX, 0.15, CZ); this.boat.rotation.y = Math.PI / 2; }
    for (let i = 0; i < 3; i++) this.seals?.setVisible(i, true);
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-gate-seal-race', text: `Pass ${NEED} seals on the cut` });
    this.game.hud.toast('SEAL RACE', `Pass on the cut - ${PAY.gig} dollars for ${NEED} clean`);
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/success_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private pass() {
    if (!this.active || this.passCd > 0) return;
    this.passCd = 1;
    if (this.cutting) {
      this.clean++;
      if (this.clean >= NEED) { this.finish(true); return; }
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'seal gate pass' });
      this.game.hud.toast('SEAL THROUGH!', `${this.clean}/${NEED} on the cut - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.penalties++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('BOAT STOPPED', 'A stopped-boat pass costs 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private finish(won: boolean) {
    const cleanRace = won && this.penalties === 0;
    this.active = false;
    if (this.boat) this.boat.visible = false;
    for (let i = 0; i < 3; i++) this.seals?.setVisible(i, false);
    this.ring.setVisible(false);
    if (won) {
      if (this.clean > this.best) { this.best = this.clean; try { localStorage.setItem('havocbay-docks-gate-best', String(this.best)); } catch { /* private mode */ } }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'docks gate seal race' });
      if (cleanRace && this.game.wanted.heat > 0) { this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25); this.game.wanted.addHeat(0); }
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-gate-seal-race', text: `Race banked - +${PAY.gig} dollars${cleanRace ? ', 25 heat cleared' : ''}` });
      this.game.hud.toast('RACE BANKED!', `+${PAY.gig} dollars${cleanRace ? ' - 25 heat cleared' : ''}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-gate-seal-race', text: `Time up - ${this.clean}/${NEED} clean passes` });
      this.game.hud.toast('TIME UP', `${this.clean}/${NEED} clean passes - no gig`);
    }
    this.setHud('');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.boat) this.boat.visible = false;
    for (let i = 0; i < 3; i++) this.seals?.setVisible(i, false);
    this.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'docks-gate-seal-race' });
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.passCd = Math.max(0, this.passCd - d);
    const player = this.game.player.position;
    const pdx = player.x - CX, pdz = player.z - CZ;
    const nearGate = pdx * pdx + pdz * pdz < 100;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.dead && !this.game.player.vehicle) {
      if (!this.active && nearGate) {
        interact.offer({ id: 'docks-gate-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: `Seal Gate Race - ${PAY.petty} dollars, ${NEED} clean passes pay ${PAY.gig} dollars`, act: () => this.start() });
      } else if (this.active && nearGate) {
        interact.offer({ id: 'docks-gate-pass', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: this.cutting ? 'Pass seal - CUTTING! Tap now' : 'Pass seal - boat stopped: -10 seconds', act: () => this.pass() });
      }
    }
    if (!this.active) {
      if (nearGate) this.setHud(this.best ? `Seal Gate Race - best ${this.best}/${NEED} - ${PAY.petty} dollars entry` : `Seal Gate Race - ${NEED} passes on the cut pay ${PAY.gig} dollars`);
      else this.setHud('');
      // Idle lamp breathes sodium so the gate reads at any hour.
      this.lampMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * 1.6) * 0.25;
      this.lampMat.emissive.setHex(SODIUM);
      this.ring.setVisible(false);
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    // Boat ping-pong: cut through the gate, stop at the ends, cut back.
    if (this.cuttingPhase) {
      this.boatX += this.dir * BOAT_SPEED * d;
      if (this.dir > 0 && this.boatX >= BOAT_HI) { this.boatX = BOAT_HI; this.cuttingPhase = false; this.stopT = STOP_S; }
      if (this.dir < 0 && this.boatX <= BOAT_LO) { this.boatX = BOAT_LO; this.cuttingPhase = false; this.stopT = STOP_S; }
    } else {
      this.stopT -= d;
      if (this.stopT <= 0) { this.dir = -this.dir; this.cuttingPhase = true; }
    }
    if (this.boat) {
      this.boat.position.set(this.boatX, 0.15 + Math.sin(this.elapsed * 2.1) * 0.06, CZ);
      this.boat.rotation.y = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    }
    // Cut check at 10 Hz only while live: cutting = moving and inside the gate.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.cutting = this.cuttingPhase && Math.abs(this.boatX - CX) <= GATE_HALF;
    }
    // Seals swim just off the boat, hauling out when it stops.
    if (this.seals) {
      const speed = this.cuttingPhase ? BOAT_SPEED : 0;
      const yaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      for (let i = 0; i < 3; i++) {
        this.seals.setAt(i, this.boatX - this.dir * (3 + i * 1.3), 0.15 + Math.sin(this.elapsed * 2.1 + i * 1.7) * 0.05, CZ + (i === 1 ? 0 : i === 0 ? -2.3 : 2.3), yaw, speed);
      }
    }
    const raining = (this.game as any).weather?.raining === true;
    this.lampMat.emissive.setHex(this.cutting ? TEAL : SODIUM);
    this.lampMat.emissiveIntensity = this.cutting ? (raining ? 2.6 : 2.1) + Math.sin(this.elapsed * 6) * 0.35 : 0.7;
    this.ring.setVisible(true);
    this.ring.setColor(this.cutting ? TEAL : SODIUM);
    this.setHud(`SEAL RACE ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.cutting ? 'CUTTING - TAP NOW' : 'boat stopped'}`);
    this.game.frameBlips.push({ x: CX, z: CZ, color: this.cutting ? '#2fd8c8' : '#ffb84d', size: 9, job: true });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, cutting: this.cutting, timeLeft: Math.ceil(this.timeLeft), penalties: this.penalties, boatX: Math.round(this.boatX), seals: 3, car: !!this.car && !this.car.destroyed };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.seals?.dispose();
    this.seals = null;
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).docksGateSealRace;
  }
}
