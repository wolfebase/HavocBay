/**
 * S4223 - Rust Docks Gate Airhorn. The sound IS the gate: the leaf only
 * swings on a blast, so push on the horn and never on the silence. One
 * interact offer starts a 150 s gate run for PAY.petty; a clean push on a
 * blast swings the leaf, 6 clean pushes pay PAY.job. A silent push costs
 * 10 s of run and 10 heat. Sodium gate front, GATE neon, horn post and
 * push rail on one merged mesh; one parked car at the kerb. At rest only
 * the GATE sign and one ring. Ground y 0, flat, pavement east of x = -410.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -398, CZ = -340;
const KERB_X = -402.25; // kerb lane of street x = -410 (ROAD/2 - 1.25)
const NEAR = 300;
const DUR = 150;
const BLAST_GAP = 2.6; // seconds between blasts
const BLAST_S = 1.7; // how long one blast stays pushable
const GOAL = 6;
const RUST = 0xb4502a, TEAL = 0x2fd8c8, SODIUM = 0xffb84d, STEEL = 0x4a525e;
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class RustDocksGateAirhorn implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private leafPivot = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private staticMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
  private lampMat = mats.unique({ color: 0x201404, emissive: SODIUM, emissiveIntensity: 0.4, roughness: 0.4 });
  private lampLevel = 0.4;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb84d', size: 9 };
  private running = false;
  private endAt = 0;
  private pushes = 0;
  private nextBlastAt = 0;
  private blastUntil = -1;
  private blastId = 0;
  private pushedBlast = -1;
  private leafAngle = 0;
  private leafTarget = 0;
  private hzAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksGateAirhorn = this;
    this.group.name = 'rust-docks-gate-airhorn';
    props.add(this.group, 'neon', { x: CX - 0.18, y: 3.95, z: CZ, rotY: -Math.PI / 2, text: 'GATE', color: TEAL });
    props.add(this.group, 'lamp', { x: CX + 2.6, z: CZ + 4.6 });
    props.add(this.group, 'floodlight', { x: CX + 4.6, z: CZ - 4.2, rotY: -Math.PI / 2, color: SODIUM });
    props.add(this.group, 'cones', { x: CX + 3.4, z: CZ + 3.2, rotY: 0.4, color: RUST });
    props.add(this.group, 'crates', { x: CX + 3.6, z: CZ - 4.4, rotY: 0.3, color: RUST });
    props.add(this.group, 'barrier', { x: CX + 4.2, z: CZ + 5.4, rotY: 0.35, color: SODIUM });
    this.buildStatic();
    this.buildLeaf();
    this.ring = inst.add('ring', { x: CX + 1.2, y: 0.05, z: CZ, scale: 2.5, color: SODIUM, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', _v.set(KERB_X, 0.9, CZ + 8), 0, RUST);
      this.car.input.handbrake = true;
    } catch { /* kerb car is dressing only */ }
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the horn still works */ }
  }

  // Gate front in the YZ plane at x = CX: posts, sodium beam, horn post, push rail.
  private buildStatic() {
    const p: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = geo.toNonIndexed(); t.translate(x, y, z); p.push(tint(t, hex));
    };
    part(new THREE.BoxGeometry(0.28, 3.6, 0.28), CX, 1.8, CZ - 3.1, STEEL);
    part(new THREE.BoxGeometry(0.28, 3.6, 0.28), CX, 1.8, CZ + 3.1, STEEL);
    part(new THREE.BoxGeometry(0.3, 0.5, 0.3), CX, 0.25, CZ - 3.1, 0x2e2018);
    part(new THREE.BoxGeometry(0.3, 0.5, 0.3), CX, 0.25, CZ + 3.1, 0x2e2018);
    part(new THREE.BoxGeometry(0.24, 0.34, 6.6), CX, 3.5, CZ, SODIUM);
    part(new THREE.BoxGeometry(0.16, 0.14, 6.6), CX, 2.75, CZ, RUST);
    part(new THREE.BoxGeometry(0.14, 0.12, 6.6), CX, 1.15, CZ, 0x8a4a2c);
    // Horn post, east of the front so the blast reads from the pavement.
    part(new THREE.CylinderGeometry(0.09, 0.13, 2.4, 10), CX + 1.1, 1.2, CZ - 2.2, STEEL);
    part(new THREE.CylinderGeometry(0.15, 0.3, 0.45, 12), CX + 1.1, 2.55, CZ - 2.2, 0x1c1e24);
    part(new THREE.BoxGeometry(0.34, 0.2, 0.34), CX + 1.1, 2.3, CZ - 2.2, TEAL);
    // Push rail: the bar the player shoves, in front of the leaf.
    part(new THREE.CylinderGeometry(0.06, 0.06, 5.6, 8), CX - 0.45, 1.1, CZ, SODIUM);
    part(new THREE.BoxGeometry(0.1, 0.5, 0.1), CX - 0.45, 0.55, CZ - 2.6, STEEL);
    part(new THREE.BoxGeometry(0.1, 0.5, 0.1), CX - 0.45, 0.55, CZ + 2.6, STEEL);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const lampGeo = new THREE.SphereGeometry(0.24, 12, 10);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 0.2, 2.9, CZ);
    lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
  }

  // One gate leaf, hinged on the south post; swings east as pushes land.
  private buildLeaf() {
    const p: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, y: number, z: number, hex: number) => {
      const t = geo.toNonIndexed(); t.translate(0, y, z); p.push(tint(t, hex));
    };
    part(new THREE.BoxGeometry(0.14, 2.9, 5.9), 1.6, 0, RUST);
    part(new THREE.BoxGeometry(0.18, 0.24, 5.9), 3.1, 0, SODIUM);
    part(new THREE.BoxGeometry(0.18, 0.18, 5.9), 0.35, 0, 0x6b3a22);
    part(new THREE.BoxGeometry(0.2, 0.14, 5.9), 2.1, 0, 0x8a4a2c);
    for (let i = -2; i <= 2; i++) part(new THREE.BoxGeometry(0.1, 2.6, 0.12), 1.6, i * 1.3, STEEL);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.leafPivot.position.set(CX, 0, CZ - 3.0);
    this.leafPivot.add(mesh);
    this.group.add(this.leafPivot);
  }

  start() { if (!this.running && !this.disposed) this.startRun(); }
  stop() { if (this.running) this.endRun(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.running; }

  private startRun() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'rust docks gate run')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the gate run`);
      return;
    }
    this.running = true;
    this.pushes = 0;
    this.pushedBlast = -1;
    this.blastUntil = -1;
    this.leafTarget = 0;
    this.endAt = this.game.time + DUR;
    this.nextBlastAt = this.game.time + 0.5;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-gate-airhorn', text: 'Push the gate only while the airhorn sounds' });
    this.game.hud.toast('GATE RUN', `Push on the blast, never on the silence - ${GOAL} clean pushes pay ${PAY.job}`);
  }

  private endRun(banked: boolean) {
    const was = this.running;
    this.running = false;
    this.blastUntil = -1;
    this.leafTarget = 0;
    this.setLamp(0.4);
    this.setHud('');
    if (was && !banked) this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-gate-airhorn', text: 'Gate run ended' });
  }

  private blast() {
    this.blastId++;
    this.blastUntil = this.game.time + BLAST_S;
    this.nextBlastAt = this.game.time + BLAST_GAP;
    this.setLamp(2.6);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_001.ogg', { volume: 0.85, position: _v.set(CX + 1.1, 2.5, CZ - 2.2) });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.5, position: _v.set(CX + 1.1, 2.5, CZ - 2.2), delay: 0.06 });
  }

  private push() {
    if (!this.running || this.disposed) return;
    if (this.game.time < this.blastUntil) {
      if (this.pushedBlast === this.blastId) return; // one clean push per blast
      this.pushedBlast = this.blastId;
      this.pushes++;
      this.leafTarget = (this.pushes / GOAL) * 1.85;
      this.setLamp(2.2);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
      if (this.pushes >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rust docks gate run' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-gate-airhorn', text: `Gate opened - +${PAY.job} dollars` });
        this.game.hud.toast('GATE OPEN', `+${PAY.job} dollars banked`);
        this.endRun(true);
      } else {
        this.game.hud.toast('PUSH ON THE BLAST', `${this.pushes}/${GOAL} pushes - leaf swinging`);
      }
      return;
    }
    this.endAt -= 10;
    this.setLamp(0.15);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55 });
    this.game.wanted.addHeat(10);
    this.game.hud.toast('SILENT PUSH', 'No blast - 10 s off the run, +10 heat');
    if (this.game.time >= this.endAt) this.endRun(false);
  }

  private setLamp(v: number) {
    if (Math.abs(this.lampLevel - v) < 0.01) return;
    this.lampLevel = v;
    this.lampMat.emissiveIntensity = v;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      if (this.running && this.game.time >= this.endAt) this.endRun(false);
      return;
    }
    this.group.visible = true;
    // Leaf swings toward its target; lamp pulses on a blast, fades after.
    if (Math.abs(this.leafAngle - this.leafTarget) > 0.002) {
      this.leafAngle += Math.sign(this.leafTarget - this.leafAngle) * Math.min(Math.abs(this.leafTarget - this.leafAngle), dt * 1.4);
      this.leafPivot.rotation.y = this.leafAngle;
    }
    const sounding = this.running && this.game.time < this.blastUntil;
    if (sounding) this.setLamp(2.2 + Math.sin(this.game.time * 18) * 0.6);
    else if (this.lampLevel > 0.4) this.setLamp(Math.max(0.4, this.lampLevel - dt * 2.4));
    if (this.running) {
      if (this.game.time >= this.endAt) { this.endRun(false); return; }
      if (this.game.time >= this.nextBlastAt) this.blast();
      this.game.frameBlips.push(this.blip);
    }
    this.hzAcc += dt;
    if (this.hzAcc >= 0.1) {
      this.hzAcc = 0;
      const p = this.game.player.position;
      const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 && !this.game.player.vehicle && !this.game.dead;
      if (!this.running) this.setHud(near ? `GATE RUN - ${PAY.petty} dollars, ${GOAL} clean pushes pay ${PAY.job}` : '');
      else if (near && sounding) this.setHud(`BLAST - PUSH NOW! ${this.pushes}/${GOAL} - ${Math.ceil(this.endAt - this.game.time)}s`);
      else if (near) this.setHud(`GATE - horn in ${Math.max(0, this.nextBlastAt - this.game.time).toFixed(1)}s - ${this.pushes}/${GOAL} - ${Math.ceil(this.endAt - this.game.time)}s`);
      else this.setHud('');
    }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 49) return;
    if (!this.running) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-gate-start', x: CX + 1.2, y: 1, z: CZ, r: 7, priority: 4,
        label: `Start gate run - ${PAY.petty} dollars, ${GOAL} clean pushes pay ${PAY.job}`,
        act: () => this.startRun(),
      });
    } else {
      (this.game as any).interact?.offer({
        id: 'rust-docks-gate-push', x: CX + 1.2, y: 1, z: CZ, r: 7, priority: 4,
        label: sounding ? `PUSH on the blast! ${this.pushes}/${GOAL}` : `Push - silent costs 10s + heat - ${this.pushes}/${GOAL}`,
        act: () => this.push(),
      });
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, pushes: this.pushes,
      sounding: this.running && this.game.time < this.blastUntil, blasts: this.blastId,
      left: this.running ? Math.max(0, Math.round(this.endAt - this.game.time)) : 0,
      car: !!this.car && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksGateAirhorn;
  }
}
