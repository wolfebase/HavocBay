/**
 * Big Wheel - a 28 m observation wheel on the east beach at (608, 44).
 * The fun is push your luck: every revolution the pot grows, but so does the
 * heat. Bank at the top of the wheel for the full pot (star revolutions pay a
 * bonus), or hop off at the bottom for half - ride on and the heat may force
 * a half-pot dismount. The wheel turns slowly all day with lit gondolas, so
 * it reads from the street with no run started.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 608, CZ = 44;
const GY = 0;
const R = 13;                 // wheel radius
const HUB_Y = 19;             // hub height above ground (bottom gondola floor stays 1.6 m up)
const GON = 8;                // gondolas
const NEAR = 320;
const BOOTH_X = CX, BOOTH_Z = CZ - 12;
const IDLE_SPEED = 0.1;       // rad/s
const RIDE_SPEED = 0.22;      // rad/s, one revolution in ~29 s
const TOP_EPS = 0.45;         // radians around the top where banking opens
const BOT_EPS = 0.45;         // radians around the bottom where hopping off opens
const MAX_RIDE = 300;         // seconds before the wheel stops for the day
const CORAL = 0xff6b5e, TEAL = 0x2fd8c8, GOLD = 0xffd23f, STEEL = 0x8a939c, DARK = 0x3a4149, CREAM = 0xf2e8d5;

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = _c.r; a[i * 3 + 1] = _c.g; a[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(_m.makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

function cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 12, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(_m.makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class BigWheel implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private wheel = new THREE.Group();      // rotating rim, spokes and bulbs
  private gondolas!: THREE.InstancedMesh;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private theta = 0;                      // wheel angle
  private prevAngle = 0;                  // angle of gondola 0 last frame
  private riding = false;
  private pot = 0;
  private revs = 0;
  private rideT = 0;
  private heatAdded = 0;
  private car: Vehicle | null = null;
  private attendant: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).bigWheel = this;
    this.group.name = 'big-wheel';
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildWheel();
    this.buildGondolas();
    this.buildPeople();
    this.buildCar();
    props.add(this.group, 'desk', { x: BOOTH_X, z: BOOTH_Z, rotY: 0, text: 'TICKETS', color: GOLD });
    props.add(this.group, 'neon', { x: CX, y: 5.2, z: CZ + 3.5, rotY: Math.PI, text: 'BIG WHEEL', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 15, z: CZ - 6, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: CX + 15, z: CZ - 6, color: 0x9ff3ff });
    props.add(this.group, 'cones', { x: CX - 9, z: CZ + 8, color: CORAL });
    this.ring = inst.add('ring', { x: BOOTH_X, y: GY + 0.06, z: BOOTH_Z, scale: 3, color: GOLD, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRide(false, true); });
  }

  private buildStatic() {
    // A-frame legs, cross brace, base deck and hub housing - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 1.4, 20, 1.4, CX - 9, 9.6, CZ, STEEL, 0, 0, 0.5);
    box(parts, 1.4, 20, 1.4, CX + 9, 9.6, CZ, STEEL, 0, 0, -0.5);
    box(parts, 1.2, 18.5, 1.2, CX - 8.2, 9, CZ + 1.6, DARK, 0, 0, 0.45);
    box(parts, 1.2, 18.5, 1.2, CX + 8.2, 9, CZ + 1.6, DARK, 0, 0, -0.45);
    box(parts, 18, 1, 3.4, CX, 1.1, CZ, DARK);                       // base deck
    box(parts, 17, 0.7, 2.4, CX, 6.5, CZ, TEAL, 0, 0, 0);            // lower cross brace
    box(parts, 12, 0.7, 2.4, CX, 13.5, CZ, CORAL, 0, 0, 0);           // upper cross brace
    box(parts, 3.4, 2.6, 3.4, CX, HUB_Y, CZ, GOLD);                  // hub housing
    box(parts, 4.6, 0.5, 4.6, CX, 0.25, CZ, CREAM);                   // foot pad
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildWheel() {
    // Rim, spokes, hub and rim bulbs - one merged mesh that turns with `wheel`.
    const parts: THREE.BufferGeometry[] = [];
    for (const s of [-0.9, 0.9]) {                                    // two rim rails
      const rail = new THREE.TorusGeometry(R, 0.22, 8, 40).toNonIndexed();
      rail.translate(0, 0, s);
      parts.push(tint(rail, CORAL));
    }
    for (let i = 0; i < 8; i++) {                                     // spokes
      const a = i * Math.PI / 4;
      box(parts, 0.5, R - 0.4, 0.5, Math.cos(a) * R / 2, Math.sin(a) * R / 2, 0, TEAL, 0, 0, a - Math.PI / 2);
      box(parts, 0.4, R - 0.4, 0.4, Math.cos(a) * R / 2, Math.sin(a) * R / 2, 0.9, DARK, 0, 0, a - Math.PI / 2);
    }
    cyl(parts, 1.3, 1.3, 3, 0, 0, 0, GOLD, 14);                       // hub
    for (let i = 0; i < 16; i++) {                                    // rim bulbs
      const a = i * Math.PI / 8;
      const b = new THREE.SphereGeometry(0.34, 10, 8).toNonIndexed();
      b.translate(Math.cos(a) * R, Math.sin(a) * R, 0);
      parts.push(tint(b, i % 2 ? GOLD : TEAL));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.basic({ vertexColors: true }));
    mesh.castShadow = false;
    this.wheel.position.set(CX, HUB_Y, CZ);
    this.wheel.add(mesh);
    this.group.add(this.wheel);
  }

  private buildGondolas() {
    // Cabin origin at the hang point; body hangs 2.4 m below the rim.
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 1.9, 2, 1.5, 0, -3.3, 0, CREAM);                       // body
    box(parts, 2.1, 0.25, 1.7, 0, -2.2, 0, CORAL);                    // roof
    box(parts, 1.7, 0.9, 0.1, 0, -3.0, 0.78, TEAL);                    // glass front
    box(parts, 0.22, 2.4, 0.22, -0.6, -1.2, 0, DARK);                  // hangers
    box(parts, 0.22, 2.4, 0.22, 0.6, -1.2, 0, DARK);
    box(parts, 1.9, 0.3, 1.5, 0, -4.4, 0, DARK);                       // floor
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.gondolas = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }), GON);
    this.gondolas.castShadow = false;
    const cols = [CORAL, TEAL, GOLD, 0x3e8fe0, 0xb478ff, 0x3ee06a, 0xff7a1a, 0xf2f0e8];
    for (let i = 0; i < GON; i++) this.gondolas.setColorAt(i, _c.set(cols[i % cols.length]));
    this.group.add(this.gondolas);
  }

  private buildPeople() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('beach', false, () => 0.31));
    m.object.position.set(BOOTH_X + 1.6, GY, BOOTH_Z + 0.4);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.attendant = m;
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 17, GY + 0.9, CZ - 9), -Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private gonAngle(i: number) { return this.theta + i * Math.PI * 2 / GON; }

  private gonPos(i: number, out: THREE.Vector3) {
    const a = this.gonAngle(i);
    out.set(CX + Math.cos(a) * R, HUB_Y + Math.sin(a) * R, CZ);
    return out;
  }

  private angleDiff(a: number, b: number) { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

  private board() {
    if (this.riding || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'big wheel ride')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a ride`); return; }
    this.riding = true; this.pot = 0; this.revs = 0; this.rideT = 0; this.heatAdded = 0;
    this.prevAngle = this.gonAngle(0);
    this.game.hud.toast('BIG WHEEL', 'Ride on: bank at the top, hop off at the bottom');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private bank() {
    if (!this.riding || Math.abs(this.angleDiff(this.gonAngle(0), Math.PI / 2)) > TOP_EPS) return;
    const star = this.revs > 0 && this.revs % 3 === 0;
    const pay = this.pot + (star ? 100 : 0);
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'big wheel bank' });
    this.game.hud.toast(star ? 'STAR REVOLUTION' : 'BANKED', `+${pay} dollars${star ? ' (star bonus)' : ''}`);
    if (this.heatAdded > 0) { this.game.wanted.addHeat(-Math.min(30, this.heatAdded)); this.heatAdded = 0; }
    this.endRide(true, false);
  }

  private hopOff() {
    if (!this.riding || Math.abs(this.angleDiff(this.gonAngle(0), -Math.PI / 2)) > BOT_EPS) return;
    const pay = Math.floor(this.pot / 2);
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'big wheel hop off' });
    this.game.hud.toast('HOPPED OFF', pay > 0 ? `+${pay} dollars (half pot)` : 'No pot yet - ride a full revolution');
    this.endRide(true, false);
  }

  private endRide(payable: boolean, silent: boolean) {
    if (!this.riding) return;
    this.riding = false;
    if (!this.game.player.vehicle) this.game.player.position.set(BOOTH_X, GY, BOOTH_Z + 2.5);
    if (!silent && !payable && this.pot > 0) this.game.hud.toast('WHEEL STOPPED', `${this.pot} dollars lost`);
    this.pot = 0;
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.riding; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.theta += (this.riding ? RIDE_SPEED : IDLE_SPEED) * d;
    this.wheel.rotation.z = this.theta;

    // Gondolas hang upright under the rim; only rewrite matrices when moving.
    for (let i = 0; i < GON; i++) {
      this.gonPos(i, _p);
      _m.compose(_p, _q.identity(), _s);
      this.gondolas.setMatrixAt(i, _m);
    }
    this.gondolas.instanceMatrix.needsUpdate = true;

    if (this.attendant && dx * dx + dz * dz < 120 * 120) this.attendant.update(dt);
    this.game.frameBlips.push(this.blip);

    if (!this.riding) {
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - BOOTH_X) ** 2 + (p.z - BOOTH_Z) ** 2 < 16) {
          (this.game as any).interact?.offer({ id: 'big-wheel-ride', x: BOOTH_X, y: GY + 1, z: BOOTH_Z, r: 4, priority: 3, label: `Ride the Big Wheel - ${PAY.petty} dollars`, act: () => this.board() });
        }
      }
      return;
    }

    // Riding: count revolutions of gondola 0, grow the pot, grow the heat.
    const a = this.gonAngle(0);
    if (a < this.prevAngle - Math.PI) { // gondola 0 wrapped past 2pi: one full revolution
      this.revs++;
      this.pot += 40 + this.revs * 10;
      this.game.wanted.addHeat(6);
      this.heatAdded += 6;
      if (this.revs % 3 === 0) this.game.hud.toast('STAR REVOLUTION', `Pot ${this.pot} dollars - bank at the top for +100`);
    }
    this.prevAngle = a;
    this.rideT += d;
    const gy = HUB_Y + Math.sin(a) * R;
    this.game.player.position.set(CX + Math.cos(a) * R, gy - 4.4, CZ);
    if (this.game.wanted.level >= 4) { this.endRide(false, false); return; }
    if (this.rideT > MAX_RIDE) { this.endRide(false, false); return; }

    const atTop = Math.abs(this.angleDiff(a, Math.PI / 2)) <= TOP_EPS;
    const atBottom = Math.abs(this.angleDiff(a, -Math.PI / 2)) <= BOT_EPS;
    if (atTop) (this.game as any).interact?.offer({ id: 'big-wheel-bank', x: CX + Math.cos(a) * R, y: gy - 4.4, z: CZ, r: 3, priority: 4, label: `Bank ${this.pot} dollars`, act: () => this.bank() });
    else if (atBottom && this.rideT > 5) (this.game as any).interact?.offer({ id: 'big-wheel-hop', x: CX + Math.cos(a) * R, y: gy - 4.4, z: CZ, r: 3, priority: 4, label: `Hop off - half pot ${Math.floor(this.pot / 2)} dollars`, act: () => this.hopOff() });
    this.setHud(`BIG WHEEL ${this.pot} dollars - ${atTop ? 'bank now' : atBottom ? 'hop off or ride on' : 'ride on for more'}`);
  }

  debug() {
    return { active: this.riding, visible: this.group.visible, riding: this.riding, pot: this.pot, revs: this.revs, angle: +this.theta.toFixed(2), gondolas: GON };
  }

  dispose() {
    this.disposed = true;
    this.endRide(false, true);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.ring?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.hud?.remove();
    delete (this.game as any).bigWheel;
  }
}
