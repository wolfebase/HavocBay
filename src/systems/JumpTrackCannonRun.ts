import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1150;
const CZ = -950;
const GY = 22.2;
const NEAR = 300;
const RUN_TIME = 180;
const HITS_TO_WIN = 6;
const START_X = CX - 18;
const JUMP_X = CX;
const LAND_X = CX + 7;
const AIR_TIME = 1.6;
const CYCLE = 4.2;
const CANNON_X = CX - 9;
const CANNON_Z = CZ - 8;

const _col = new THREE.Color();
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  _col.setHex(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = _col.r; a[i * 3 + 1] = _col.g; a[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n.getAttribute('uv')) n.deleteAttribute('uv');
  return n;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class JumpTrackCannonRun implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private lampMat: THREE.MeshStandardMaterial;
  private lampMesh!: THREE.Mesh;
  private rider: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private active = false;
  private timeLeft = 0;
  private hits = 0;
  private shots = 0;
  private phaseT = 0;
  private airborne = false;
  private sampleAcc = 0;
  private fireCd = 0;
  private lampT = 0;
  private lampGood = true;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).jumpTrackCannonRun = this;
    this.group.name = 'jump-track-cannon-run';
    this.runGroup.name = 'jump-track-cannon-run-live';
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffd23f, emissiveIntensity: 1.2, roughness: 0.4 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const stone = 0x8d8a82, rust = 0x9a4a28, gold = 0xd8a832, dark = 0x3a3a3e, steel = 0x6f7680;
    // cannon rail: base, two rails, bogies and a pivoting barrel aimed at the jump
    part(parts, new THREE.BoxGeometry(4.6, 0.5, 1.8), stone, CANNON_X, GY + 0.25, CANNON_Z);
    part(parts, new THREE.BoxGeometry(4.6, 0.18, 0.22), steel, CANNON_X, GY + 0.6, CANNON_Z - 0.6);
    part(parts, new THREE.BoxGeometry(4.6, 0.18, 0.22), steel, CANNON_X, GY + 0.6, CANNON_Z + 0.6);
    for (const dx of [-1.7, 1.7]) for (const dz of [-0.6, 0.6]) {
      part(parts, new THREE.CylinderGeometry(0.34, 0.34, 0.2, 12), dark, CANNON_X + dx, GY + 0.62, CANNON_Z + dz, Math.PI / 2);
    }
    part(parts, new THREE.BoxGeometry(1.4, 1.0, 1.2), rust, CANNON_X, GY + 1.1, CANNON_Z);
    part(parts, new THREE.CylinderGeometry(0.32, 0.4, 2.6, 12), rust, CANNON_X + 0.7, GY + 1.7, CANNON_Z, 0, 0, -0.45);
    part(parts, new THREE.CylinderGeometry(0.2, 0.2, 0.5, 10), gold, CANNON_X + 2.0, GY + 2.2, CANNON_Z, 0, 0, -0.45);
    // jump gantry: posts, crossbeam, ramp wedge and landing pad
    part(parts, new THREE.BoxGeometry(0.5, 5.2, 0.5), rust, JUMP_X - 3.2, GY + 2.6, CZ - 3.4);
    part(parts, new THREE.BoxGeometry(0.5, 5.2, 0.5), rust, JUMP_X - 3.2, GY + 2.6, CZ + 3.4);
    part(parts, new THREE.BoxGeometry(0.6, 0.6, 7.8), gold, JUMP_X - 3.2, GY + 5.2, CZ);
    part(parts, new THREE.BoxGeometry(1.2, 0.35, 1.1), dark, JUMP_X - 3.2, GY + 4.6, CZ - 3.4);
    part(parts, new THREE.BoxGeometry(1.2, 0.35, 1.1), dark, JUMP_X - 3.2, GY + 4.6, CZ + 3.4);
    part(parts, new THREE.BoxGeometry(3.2, 0.9, 4.4), stone, JUMP_X - 1.6, GY + 0.45, CZ, 0, 0, 0.16);
    part(parts, new THREE.BoxGeometry(2.6, 0.25, 4.4), gold, JUMP_X - 1.6, GY + 0.95, CZ, 0, 0, 0.16);
    part(parts, new THREE.BoxGeometry(3.4, 0.35, 4.4), stone, LAND_X, GY + 0.18, CZ);
    part(parts, new THREE.BoxGeometry(0.4, 1.1, 0.4), steel, JUMP_X + 4.4, GY + 0.55, CZ - 3.2);
    part(parts, new THREE.BoxGeometry(0.4, 1.1, 0.4), steel, JUMP_X + 4.4, GY + 0.55, CZ + 3.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // airtime lamp on the gantry
    this.lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), this.lampMat);
    this.lampMesh.position.set(JUMP_X - 3.2, GY + 5.75, CZ);
    this.lampMesh.matrixAutoUpdate = false; this.lampMesh.updateMatrix();
    this.group.add(this.lampMesh);
    // PropKit dressing: at most 6 props, off the track edge
    props.add(this.group, 'neon', { x: CANNON_X, y: GY + 4.2, z: CANNON_Z, text: 'JUMP', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ - 9 });
    props.add(this.group, 'floodlight', { x: CX + 13, z: CZ + 9, rotY: -0.6 });
    props.add(this.group, 'cones', { x: CANNON_X + 4, z: CANNON_Z - 2 });
    props.add(this.group, 'cones', { x: CANNON_X - 4, z: CANNON_Z + 2, rotY: 1.2 });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ - 8, rotY: 0.5 });
    this.rider = new CharacterModel(MODELS.man);
    this.rider.applyLook(randomLook('worker', true, () => 0.31));
    this.rider.object.visible = false;
    this.runGroup.add(this.rider.object);
    this.spawnCar();
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 14, GY + 0.9, CANNON_Z - 1), 0.12, 0xc8501e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.active; }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'jump track cannon run')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.timeLeft = RUN_TIME; this.hits = 0; this.shots = 0;
    this.phaseT = 0; this.airborne = false; this.sampleAcc = 0; this.fireCd = 0;
    this.runGroup.visible = true;
    if (this.rider) this.rider.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'jump-track-cannon', text: 'Cannon run: fire only while the rider flies' });
    this.game.hud.toast('CANNON RUN', `6 clean hits win ${PAY.gig} dollars - fire at the flight`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, CZ) });
  }

  private stop(won: boolean) {
    if (!this.active) return;
    this.active = false; this.airborne = false;
    this.runGroup.visible = false;
    if (this.rider) this.rider.object.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'jump-track-cannon' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cannon run clean hits' });
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.hud.toast('CLEAN RUN', `+${PAY.gig} dollars and 25 heat cleared`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, CZ) });
    } else {
      this.game.hud.toast('RUN OVER', `${this.hits} of ${HITS_TO_WIN} clean hits`);
    }
  }

  private fire() {
    if (!this.active || this.fireCd > 0) return;
    this.fireCd = 0.4;
    this.shots++;
    if (this.airborne) {
      this.hits++;
      this.lampGood = true; this.lampT = 0.35;
      this.lampMat.emissive.setHex(0x35e05a); this.lampMat.emissiveIntensity = 2.2;
      this.game.hud.toast('CLEAN HIT', `${this.hits} of ${HITS_TO_WIN}`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CANNON_X, GY + 2, CANNON_Z) });
      if (this.hits >= HITS_TO_WIN) this.stop(true);
    } else {
      this.timeLeft -= 10;
      this.lampGood = false; this.lampT = 0.6;
      this.lampMat.emissive.setHex(0xff4433); this.lampMat.emissiveIntensity = 2.2;
      this.game.hud.toast('GROUNDED SHOT', 'The rider was down - minus 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(CANNON_X, GY + 2, CANNON_Z) });
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atCannon = !this.game.player.vehicle && !this.game.dead && (p.x - CANNON_X) ** 2 + (p.z - CANNON_Z) ** 2 < 36;
    if (!this.active) {
      if (atCannon) (this.game as any).interact?.offer({
        id: 'jump-track-cannon-start', x: CANNON_X, y: GY + 1, z: CANNON_Z, r: 6, priority: 3,
        label: `Start cannon run - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      if (this.lampT > 0) { this.lampT -= d; if (this.lampT <= 0) { this.lampMat.emissive.setHex(0xffd23f); this.lampMat.emissiveIntensity = 1.2; } }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); return; }
    if (this.fireCd > 0) this.fireCd -= d;
    if (this.lampT > 0) { this.lampT -= d; if (this.lampT <= 0) { this.lampMat.emissive.setHex(0xffd23f); this.lampMat.emissiveIntensity = 1.2; } }
    // rider on the track: run up, fly the jump, land, reset
    this.phaseT += d;
    let rx = START_X, ry = GY, speed = 0;
    if (this.phaseT < 1.4) {
      const t = this.phaseT / 1.4;
      rx = START_X + (JUMP_X - START_X) * t; speed = 12;
    } else if (this.phaseT < 1.4 + AIR_TIME) {
      const t = (this.phaseT - 1.4) / AIR_TIME;
      rx = JUMP_X + (LAND_X - JUMP_X) * t;
      ry = GY + 4.2 * Math.sin(Math.PI * t);
      speed = 4.4;
    } else if (this.phaseT < CYCLE) {
      rx = LAND_X + (LAND_X + 3 - LAND_X) * ((this.phaseT - 1.4 - AIR_TIME) / (CYCLE - 1.4 - AIR_TIME));
      speed = 3.5;
    } else {
      this.phaseT = 0; rx = START_X; speed = 0;
    }
    if (this.rider) {
      this.rider.object.position.set(rx, ry, CZ);
      this.rider.object.rotation.y = Math.PI / 2;
      if (speed > 0) this.rider.locomote(speed); else this.rider.play('idle', 0.15);
      this.rider.update(d);
    }
    // airtime sampled at 10 Hz only while live
    this.sampleAcc += d;
    if (this.sampleAcc >= 0.1) {
      this.sampleAcc = 0;
      this.airborne = ry > GY + 0.4;
    }
    if (atCannon) (this.game as any).interact?.offer({
      id: 'jump-track-cannon-fire', x: CANNON_X, y: GY + 1, z: CANNON_Z, r: 6, priority: 4,
      label: this.airborne ? 'FIRE - rider is airborne' : 'FIRE cannon',
      act: () => this.fire(),
    });
    this.setHud(`CANNON ${this.hits}/${HITS_TO_WIN} - ${Math.ceil(this.timeLeft)}s - ${this.airborne ? 'AIRBORNE - FIRE' : 'rider grounded'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, shots: this.shots, airborne: this.airborne, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).jumpTrackCannonRun;
  }
}
