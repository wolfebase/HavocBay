import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -1030, CZ = -1476;
const NEAR = 300;
const DURATION = 120;
const NEED = 6;
const WINDOW = 0.5; // radians: beacon within this of the front = on the signal
const FRONT_Z = CZ - 3.5;
const MAST_Z = CZ + 2.5;

export class SummitSignalHeist implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private beacon = new THREE.Group();
  private glow: THREE.MeshStandardMaterial;
  private disposed = false;
  private running = false;
  private left = 0;
  private locks = 0;
  private sweepT = 0;
  private sweepAngle = 0;
  private sweeping = false;
  private lockCd = 0;
  private flashT = 0;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc23a', size: 8 };
  private groundY = 72.6;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).summitSignalHeist = this;
    this.group.name = 'summit-signal-heist';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* fallback */ }
    this.glow = mats.unique({ color: 0x332200, emissive: 0xffc23a, emissiveIntensity: 1, transparent: true, opacity: 0.9 });
    this.build();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.groundY;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, cast: boolean) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    this.group.add(m);
  }

  private build() {
    const fy = this.ground(CX, FRONT_Z);
    const my = this.ground(CX, MAST_Z);
    // Timber signal front (one merged mesh): posts, board, roof, counter, steps, side panels.
    const timber: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z); timber.push(g);
    };
    box(0.3, 4.2, 0.3, CX - 2.2, fy + 2.1, FRONT_Z);
    box(0.3, 4.2, 0.3, CX + 2.2, fy + 2.1, FRONT_Z);
    box(5.2, 0.4, 0.35, CX, fy + 4.0, FRONT_Z);
    box(4.6, 2.2, 0.18, CX, fy + 2.6, FRONT_Z);
    box(5.6, 0.18, 1.7, CX, fy + 4.35, FRONT_Z - 0.15);
    box(4.6, 0.9, 0.8, CX, fy + 0.45, FRONT_Z);
    box(3, 0.15, 0.9, CX, fy + 0.08, FRONT_Z - 1.0);
    box(0.15, 3.2, 1.2, CX - 2.35, fy + 1.6, FRONT_Z - 0.3);
    box(0.15, 3.2, 1.2, CX + 2.35, fy + 1.6, FRONT_Z - 0.3);
    box(0.2, 3.4, 0.2, CX - 1.4, fy + 1.7, FRONT_Z - 0.45, 0.5);
    box(0.2, 3.4, 0.2, CX + 1.4, fy + 1.7, FRONT_Z - 0.45, -0.5);
    this.merge(timber, mats.std({ color: 0x8a5a33, roughness: 0.85 }), true);
    // Stone / rust groundwork (one merged mesh): front base, mast block, track, fence posts.
    const stone: THREE.BufferGeometry[] = [];
    const sbox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); stone.push(g);
    };
    sbox(5.4, 0.5, 1.2, CX, fy + 0.25, FRONT_Z);
    sbox(2.4, 0.6, 2.4, CX, my + 0.3, MAST_Z);
    sbox(3.0, 0.15, 22, CX, this.ground(CX, CZ) + 0.08, CZ + 1);
    for (let i = 0; i < 6; i++) sbox(0.18, 1.1, 0.18, CX + 2.0, this.ground(CX + 2, CZ - 9 + i * 3.6) + 0.55, CZ - 9 + i * 3.6);
    this.merge(stone, mats.std({ color: 0x77685a, roughness: 1 }), false);
    // Mast (one merged mesh): legs, base bar, crossarms, top mast, dish, strut.
    const steel: THREE.BufferGeometry[] = [];
    for (const [dx, dz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]] as Array<[number, number]>) {
      const g = new THREE.BoxGeometry(0.22, 10, 0.22).toNonIndexed(); g.translate(CX + dx, my + 5, MAST_Z + dz); steel.push(g);
    }
    const bar = new THREE.BoxGeometry(3.4, 0.24, 3.4).toNonIndexed(); bar.translate(CX, my + 0.7, MAST_Z); steel.push(bar);
    const arm = new THREE.BoxGeometry(5.6, 0.2, 0.2).toNonIndexed(); arm.translate(CX, my + 8.5, MAST_Z); steel.push(arm);
    const arm2 = new THREE.BoxGeometry(0.2, 0.2, 5.6).toNonIndexed(); arm2.translate(CX, my + 7.6, MAST_Z); steel.push(arm2);
    const top = new THREE.CylinderGeometry(0.12, 0.18, 3.2, 8).toNonIndexed(); top.translate(CX, my + 11.2, MAST_Z); steel.push(top);
    const dish = new THREE.CylinderGeometry(1.3, 1.3, 0.18, 16).toNonIndexed();
    dish.rotateX(Math.PI / 3); dish.translate(CX + 1.8, my + 8.8, MAST_Z + 0.6); steel.push(dish);
    const strut = new THREE.BoxGeometry(0.14, 4.2, 0.14).toNonIndexed(); strut.rotateZ(0.5); strut.translate(CX - 1.4, my + 8.2, MAST_Z); steel.push(strut);
    this.merge(steel, mats.std({ color: 0x5a6470, roughness: 0.5, metalness: 0.7 }), true);
    // Beacon: rotating head + sweep beam on the one unique emissive material.
    this.beacon.position.set(CX, my + 12.2, MAST_Z);
    const headGeo = new THREE.BoxGeometry(0.7, 0.7, 0.9).toNonIndexed(); this.geos.push(headGeo);
    this.beacon.add(new THREE.Mesh(headGeo, this.glow));
    const beamGeo = new THREE.BoxGeometry(0.35, 0.12, 14).toNonIndexed(); beamGeo.translate(0, 0, -7.2); this.geos.push(beamGeo);
    const beam = new THREE.Mesh(beamGeo, this.glow); beam.renderOrder = 2;
    this.beacon.add(beam);
    this.group.add(this.beacon);
    // Lock lamp on the front board - same unique material, lights when the sweep is on the signal.
    const lampGeo = new THREE.BoxGeometry(0.55, 0.55, 0.18).toNonIndexed(); this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glow);
    lamp.position.set(CX, fy + 1.45, FRONT_Z - 0.2);
    this.group.add(lamp);
    // Six PropKit props: SIGNAL neon, lamp, floodlight, stall, desk, cones.
    props.add(this.group, 'neon', { x: CX, y: fy + 3.1, z: FRONT_Z - 0.25, rotY: Math.PI, text: 'SIGNAL', color: 0xffc23a });
    props.add(this.group, 'lamp', { x: CX - 4.2, y: this.ground(CX - 4.2, FRONT_Z - 2), z: FRONT_Z - 2 });
    props.add(this.group, 'floodlight', { x: CX + 4.6, y: this.ground(CX + 4.6, FRONT_Z - 1), z: FRONT_Z - 1, rotY: -0.6 });
    props.add(this.group, 'stall', { x: CX - 6.5, y: this.ground(CX - 6.5, CZ - 1), z: CZ - 1, rotY: 0.5, text: 'SIGNAL PARTS', color: 0xffc23a });
    props.add(this.group, 'desk', { x: CX + 5.6, y: this.ground(CX + 5.6, CZ + 1), z: CZ + 1, rotY: -0.4, text: 'LOCK DESK', color: 0xffc23a });
    props.add(this.group, 'cones', { x: CX - 2, y: this.ground(CX - 2, FRONT_Z - 2.5), z: FRONT_Z - 2.5, rotY: 0.3 });
    // At rest: only the gold SIGNAL sign (above) and one ring, 2.5 m, in front.
    this.ring = inst.add('ring', { x: CX, y: fy + 0.12, z: FRONT_Z - 1.2, scale: 2.5, color: 0xffc23a, owner: this.group });
  }

  private spawnCar() {
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const x = CX + 4.2, z = CZ + 5.5;
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.ground(x, z) + 0.9, z), Math.PI / 2, 0xb8862a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.running; }

  private start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'summit signal heist')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.left = DURATION; this.locks = 0; this.lockCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-signal-heist', text: 'Lock 6 signals on the beacon sweep' });
    this.game.hud.toast('SWEEP HEIST', `Lock ${NEED} times while the beacon sweeps - dark locks cost 10s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.groundY + 1, FRONT_Z) });
    (this.game as any).music?.setMood?.('cinematic');
  }

  private tryLock() {
    if (!this.running || this.lockCd > 0) return;
    this.lockCd = 0.8;
    if (this.sweeping) {
      this.locks++; this.flashT = 0.4;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.groundY + 1, FRONT_Z) });
      if (this.locks >= NEED) { this.finish(); return; }
      this.game.hud.toast('LOCKED ON THE SWEEP', `${this.locks} of ${NEED}`);
    } else {
      this.left -= 10;
      try { this.game.wanted?.addHeat(15); } catch { /* wanted not ready */ }
      this.game.bus.emit('crime', { kind: 'summit-dark-lock', heat: 15, position: this.game.player.position.clone() });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.groundY + 1, FRONT_Z) });
      this.game.hud.toast('DARK LOCK!', '-10 seconds and police heat');
      if (this.left <= 0) { this.game.hud.toast('TIME UP', 'The signal reset'); this.stop(false); }
    }
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'summit signal heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'summit-signal-heist' });
    this.game.hud.toast('SIGNAL BANKED', `+${PAY.heist} dollars`);
    this.stop(true);
  }

  private stop(done: boolean) {
    if (!this.running) return;
    this.running = false;
    if (!done) this.game.bus.emit('mission', { kind: 'fail', id: 'summit-signal-heist' });
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // The beacon always sweeps (the password is the sweep, not a code list).
    this.sweepT += d;
    this.sweepAngle = Math.sin(this.sweepT * 1.55) * 1.15;
    this.sweeping = Math.abs(this.sweepAngle) <= WINDOW;
    this.beacon.rotation.y = this.sweepAngle;
    if (this.flashT > 0) this.flashT -= d;
    const target = this.flashT > 0 ? 3.2 : this.sweeping ? 2.4 : 0.6;
    this.glow.emissiveIntensity += (target - this.glow.emissiveIntensity) * Math.min(1, d * 10);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atFront = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - FRONT_Z) ** 2 < 100;
    if (this.running) {
      this.left -= d;
      this.lockCd -= d;
      if (this.left <= 0) {
        this.game.hud.toast('TIME UP', 'The signal reset');
        this.stop(false);
        return;
      }
      this.setHud(`${this.sweeping ? 'BEACON ON SIGNAL' : 'WAIT FOR SWEEP'}  ${this.locks}/${NEED}  ${Math.ceil(this.left)}s`);
      if (atFront) {
        (this.game as any).interact?.offer({
          id: 'summit-signal-lock', x: CX, y: this.groundY + 1, z: FRONT_Z, r: 7, priority: 4,
          label: this.sweeping ? `LOCK ON THE SWEEP - ${this.locks}/${NEED}` : 'Lock (beacon dark -10s)',
          act: () => this.tryLock(),
        });
      }
    } else {
      this.setHud('');
      if (atFront) {
        (this.game as any).interact?.offer({
          id: 'summit-signal-start', x: CX, y: this.groundY + 1, z: FRONT_Z, r: 10, priority: 3,
          label: `Start the sweep heist - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, locks: this.locks, sweeping: this.sweeping, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glow.dispose();
    this.hud?.remove();
    delete (this.game as any).summitSignalHeist;
  }
}
