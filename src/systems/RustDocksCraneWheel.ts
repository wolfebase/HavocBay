/**
 * S4049 The Rust Docks Crane Wheel - the Steady Land.
 * Balance is the crane: a load only lands while the wheel holds its
 * balance, so you land on the steady, not on arrival. Start a 120-second
 * lift for PAY.petty, tap to land only while the wheel is steady. A
 * tilted land costs 10 s and drops the load. 6 clean lands pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -476, CZ = -424;
const NEAR = 300;
const DURATION = 120;
const LAND_GOAL = 6;
const TILT_COST = 10;
const HUB_Y = 5.4;
const STEADY_LEAN = 0.28;
const STEADY_VEL = 0.55;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class RustDocksCraneWheel implements System {
  static anchor = { x: CX, z: CZ, r: 50 };

  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private ring: InstHandle | null = null;
  private wheel: THREE.Group | null = null;
  private load: THREE.Group | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private lands = 0;
  private drops = 0;
  private lean = 0;
  private leanV = 0;
  private steady = false;
  private dropT = 0;
  private loadKick = 0;
  private t = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksCraneWheel = this;
    this.group.name = 'rust-docks-crane-wheel';
    this.buildCrane();
    this.buildWheel();
    this.buildSetDressing();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0x35e0ff, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.stop(); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      lands: this.lands,
      drops: this.drops,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      steady: this.steady,
      lean: Math.round(this.lean * 100) / 100,
    };
  }

  private buildCrane() {
    const steel = mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.55 });
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(11, 0.5, 4.4), 0, 0.25, 0, 0x6e6255));
    // Mast (west, street side) + counterweight post + jib beam + braces.
    p.push(part(new THREE.BoxGeometry(1.1, 6.4, 1.1), -4.6, 3.2, 0, 0x8a3d22));
    p.push(part(new THREE.BoxGeometry(1.1, 4.2, 1.1), 3.8, 2.1, 0, 0x5d4633));
    p.push(part(new THREE.BoxGeometry(9.6, 0.8, 1.1), -0.4, 6.4, 0, 0xa8552c));
    p.push(part(new THREE.BoxGeometry(1.8, 1.2, 1.8), 4.6, 1.1, 0, 0x2f6f8f));
    p.push(part(new THREE.BoxGeometry(1.7, 1.7, 1.9), -4.6, 4.9, 0, 0x2a6f7f));
    p.push(part(new THREE.BoxGeometry(1.5, 0.3, 0.3), -4.6, 5.6, 0.9, 0xd8b13a));
    p.push(part(new THREE.BoxGeometry(0.22, 5.2, 0.22), -3.1, 3.4, 0.8, 0x44484d, 0, 0, 0.45));
    p.push(part(new THREE.BoxGeometry(0.22, 5.2, 0.22), -3.1, 3.4, -0.8, 0x44484d, 0, 0, 0.45));
    p.push(part(new THREE.BoxGeometry(1.2, 0.5, 3.4), -4.6, 0.75, 0, 0x4a3b2e));
    p.push(part(new THREE.BoxGeometry(1.2, 0.5, 3.4), 3.8, 0.75, 0, 0x4a3b2e));
    // Axle supports for the wheel (axle along x).
    p.push(part(new THREE.BoxGeometry(0.5, 5.6, 0.9), -1.3, 2.8, 0, 0x5d4633));
    p.push(part(new THREE.BoxGeometry(0.5, 5.6, 0.9), 1.3, 2.8, 0, 0x5d4633));
    p.push(part(new THREE.CylinderGeometry(0.32, 0.32, 3.2, 10).rotateZ(Math.PI / 2), 0, HUB_Y, 0, 0xd8b13a));
    const mesh = merged(p, steel);
    if (mesh) { this.geos.push(mesh.geometry); mesh.matrixAutoUpdate = false; mesh.position.set(CX, 0, CZ); mesh.updateMatrix(); this.group.add(mesh); }
  }

  private buildWheel() {
    const steel = mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.55 });
    const wheel = new THREE.Group();
    wheel.position.set(CX, HUB_Y, CZ);
    this.group.add(wheel);
    this.wheel = wheel;
    // Rim + hub + spokes in one merged mesh, plane in YZ (face toward the street).
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.TorusGeometry(3.2, 0.24, 8, 36).rotateY(Math.PI / 2), 0, 0, 0, 0xb0512e));
    p.push(part(new THREE.CylinderGeometry(0.65, 0.65, 1.1, 12).rotateZ(Math.PI / 2), 0, 0, 0, 0xd8b13a));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const g = new THREE.CylinderGeometry(0.13, 0.13, 3.2, 6);
      g.translate(0, 1.6, 0);
      g.rotateX(a);
      p.push(part(g, 0, 0, 0, i % 2 ? 0x9c4a28 : 0xc06a35));
    }
    const rim = merged(p, steel);
    if (rim) { this.geos.push(rim.geometry); wheel.add(rim); }
    // Front lamp on one unique emissive material.
    this.lampMat = mats.unique({ color: 0x333333, emissive: 0xffc857, emissiveIntensity: 1.4, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), this.lampMat);
    lamp.position.set(-0.75, 0, 0);
    lamp.castShadow = false;
    this.geos.push(lamp.geometry);
    wheel.add(lamp);
    // Load hook: cable + crate, merged, hangs from the hub.
    const load = new THREE.Group();
    load.position.set(-0.4, -0.3, 0);
    wheel.add(load);
    this.load = load;
    const lp: THREE.BufferGeometry[] = [];
    lp.push(part(new THREE.BoxGeometry(0.14, 3.1, 0.14), 0, -1.55, 0, 0x666666));
    lp.push(part(new THREE.BoxGeometry(1.7, 1.1, 1.3), 0, -3.7, 0, 0x2f6f8f));
    lp.push(part(new THREE.BoxGeometry(1.74, 0.18, 1.34), 0, -3.15, 0, 0xd8b13a));
    lp.push(part(new THREE.BoxGeometry(0.18, 1.1, 1.34), -0.75, -3.7, 0, 0x1f4f5f));
    lp.push(part(new THREE.BoxGeometry(0.18, 1.1, 1.34), 0.75, -3.7, 0, 0x1f4f5f));
    const loadMesh = merged(lp, steel);
    if (loadMesh) { this.geos.push(loadMesh.geometry); load.add(loadMesh); }
  }

  private buildSetDressing() {
    props.add(this.group, 'neon', { x: CX - 5.4, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'WHEEL', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ - 10 });
    props.add(this.group, 'floodlight', { x: CX + 11, z: CZ - 9, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX + 9, z: CZ - 12, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 5, z: CZ - 6, rotY: 0.4 });
    props.add(this.group, 'barrier', { x: CX + 8, z: CZ - 12, rotY: 0.2 });
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 9, 0.9, CZ + 9), Math.PI / 2, 0x2a7f8f);
    if (this.car) this.car.input.handbrake = true;
  }

  start() {
    if (this.state === 'active' || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'steady land lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.state = 'active';
    this.timeLeft = DURATION;
    this.lands = 0; this.drops = 0;
    this.lean = 0; this.leanV = 0; this.dropT = 0; this.loadKick = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-crane-wheel', text: 'Steady Land - 6 clean lands' });
    this.game.hud.toast('STEADY LAND', `Land only while the wheel is steady - ${PAY.petty} dollars`);
  }

  stop() {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.steady = false;
    this.setHud('');
  }
  cancel() { this.stop(); }

  private land() {
    if (this.state !== 'active') return;
    if (this.steady) {
      this.lands++;
      this.loadKick = 0.4;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.lands >= LAND_GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'steady land lift' });
        this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - ${LAND_GOAL} clean lands`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-crane-wheel' });
        this.stop();
      } else {
        this.game.hud.toast('LAND!', `${this.lands}/${LAND_GOAL} - steady again`);
      }
    } else {
      this.drops++;
      this.timeLeft -= TILT_COST;
      this.dropT = 1.4;
      this.leanV += 1.3;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      this.game.hud.toast('TILTED LAND', `-${TILT_COST} seconds - the load dropped`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.t += d;
    if (this.dropT > 0) this.dropT -= d;
    if (this.loadKick > 0) this.loadKick -= d * 2.2;
    const kick = Math.max(0, this.loadKick);
    if (this.state === 'active') {
      this.timeLeft -= d;
      const steer = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
      this.leanV += (Math.sin(this.t * 1.05) * 0.9 - this.lean * 2.2 - this.leanV * 1.35 + steer * 3.0) * d;
      this.lean += this.leanV * d;
      this.lean = Math.max(-1.1, Math.min(1.1, this.lean));
      this.steady = Math.abs(this.lean) < STEADY_LEAN && Math.abs(this.leanV) < STEADY_VEL;
      this.setHud(`STEADY LAND ${this.lands}/${LAND_GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.steady ? 'STEADY: land now' : 'tilted - wait'}`);
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', 'The lift is over');
        this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-crane-wheel' });
        this.stop();
      }
    } else {
      this.leanV += (-this.lean * 4 - this.leanV * 2) * d;
      this.lean += this.leanV * d;
      this.steady = false;
      this.setHud('');
    }
    if (this.wheel) this.wheel.rotation.x = -this.lean * 0.45 + Math.sin(this.t * 0.8) * 0.02;
    if (this.load) {
      this.load.visible = this.dropT <= 0;
      this.load.rotation.x = this.lean * 0.55 + Math.sin(this.t * 1.05) * 0.04 + kick * 0.4;
    }
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.t * 3) * 0.5 + (this.steady ? 1.4 : 0);
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead;
    if (near) {
      const interact = (this.game as any).interact;
      if (interact?.offer) {
        if (this.state === 'idle') {
          interact.offer({ id: 'crane-wheel-start', x: CX, y: 1.2, z: CZ, r: 5, priority: 3,
            label: `Start the Steady Land lift - ${PAY.petty} dollars`, act: () => this.start() });
        } else {
          interact.offer({ id: 'crane-wheel-land', x: CX, y: 1.2, z: CZ, r: 5, priority: 4,
            label: this.steady ? 'Land the load - steady!' : 'Land the load - tilted', act: () => this.land() });
        }
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.ring?.remove();
    this.ring = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).rustDocksCraneWheel;
  }
}
