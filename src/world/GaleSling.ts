/**
 * Gale Sling - a wind-driven cargo pendulum at (700, 200).
 * The fun is: fight the wind, ride the swing. Hook on and the platform
 * swings on its 10.5 m arm; gusts push it and A/D (or the stick) steers
 * back. Each centre pass grows the pot and the heat, and the only way to
 * bank is to release the hanging crate over a bay before the swing runs
 * past it. Too far out and the rig dumps you with nothing.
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

const CX = 700, CZ = 200, GY = 0;
const PIVOT_Y = 12, L = 10.5, NEAR = 320;
const DESK_X = CX - 9, DESK_Z = CZ - 7;
const CRATE_Z = CZ + 1.4;
const GRAV = 9.8;
const GOLD = 0xffd23f, TEAL = 0x2fd8c8, CORAL = 0xff6b5e, STEEL = 0x8a939c, DARK = 0x3a4149, CREAM = 0xf2e8d5, WOOD = 0x9a6b3f;
const BAYS: { x: number; color: number; bonus: number; name: string }[] = [
  { x: CX - 7, color: TEAL, bonus: 80, name: 'WEST BAY' },
  { x: CX, color: GOLD, bonus: 120, name: 'CENTRE BAY' },
  { x: CX + 7, color: CORAL, bonus: 80, name: 'EAST BAY' },
];

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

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

export class GaleSling implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private arm = new THREE.Group();
  private crateG = new THREE.Group();
  private flag = new THREE.Group();
  private rings: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private theta = 0; private omega = 0; private prevSign = 1;
  private hooked = false; private pot = 0; private passes = 0; private heatAdded = 0; private rideT = 0;
  private gustT = 0; private gustDir = 1; private gustNext = 6;
  private hang = 0; private hangV = 0;
  private flying = false; private fx = 0; private fy = 0; private fvx = 0; private fvy = 0; private releasePot = 0;
  private car: Vehicle | null = null;
  private attendant: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).galeSling = this;
    this.group.name = 'gale-sling';
    this.game.gfx.scene.add(this.group);
    this.buildFrame();
    this.buildArm();
    this.buildCrate();
    this.buildFlag();
    this.buildPeople();
    this.buildCar();
    props.add(this.group, 'desk', { x: DESK_X, z: DESK_Z, rotY: Math.PI / 2, text: 'GALE SLING', color: GOLD });
    props.add(this.group, 'neon', { x: CX, y: 5.4, z: CZ - 5.6, text: 'GALE SLING', color: TEAL });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ + 8, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ + 8, color: 0x9ff3ff });
    props.add(this.group, 'crates', { x: CX - 12, z: CZ - 3, color: WOOD });
    props.add(this.group, 'pallets', { x: CX + 12, z: CZ - 3, color: WOOD });
    props.add(this.group, 'barrels', { x: CX + 11, z: CZ + 5, color: CORAL });
    props.add(this.group, 'cones', { x: CX - 5, z: CZ + 9, color: CORAL });
    this.startRing = inst.add('ring', { x: DESK_X, y: GY + 0.06, z: DESK_Z, scale: 3, color: GOLD, owner: this.group });
    for (const b of BAYS) this.rings.push(inst.add('ring', { x: b.x, y: GY + 0.06, z: CRATE_Z, scale: 1.8, color: b.color, owner: this.group }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.unhook(false, true); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'galesling', name: 'GALE SLING', glyph: 'G', bg: '#0f766e',
      rows: () => [{ t: 'Ride the Gale Sling', s: this.hooked ? `Swinging - pot ${Math.round(this.pot)} dollars` : `${PAY.petty} dollars a ride`, act: () => this.hook() }],
    });
  }

  private buildFrame() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of [-4.6, 4.6]) {
      box(parts, 1.3, PIVOT_Y + 0.6, 1.3, CX, (PIVOT_Y + 0.6) / 2, CZ + s, STEEL);
    }
    box(parts, 1.1, 8, 9.6, CX, 9.5, CZ, DARK, 0.0, 0, 0);                       // back spine (tilted look via depth)
    box(parts, 10.5, 1, 11, CX, 0.5, CZ, DARK);                                    // base deck
    box(parts, 9.5, 0.6, 2.2, CX, 5, CZ - 4.6, TEAL);                              // cross brace low
    box(parts, 9.5, 0.6, 2.2, CX, 10, CZ - 4.6, CORAL);
    box(parts, 9.5, 0.6, 2.2, CX, 5, CZ + 4.6, TEAL);
    box(parts, 9.5, 0.6, 2.2, CX, 10, CZ + 4.6, CORAL);
    box(parts, 3.6, 2.8, 3.6, CX, PIVOT_Y, CZ, GOLD);                             // pivot housing
    box(parts, 4.8, 0.5, 4.8, CX, 0.25, CZ, CREAM);
    for (const b of BAYS) box(parts, 4, 0.18, 4, b.x, 0.09, CRATE_Z, b.color);     // bay pads
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    this.group.add(mesh);
  }

  private buildArm() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0.55, L, 0.55, 0, -L / 2, 0, CORAL);                                // main beam
    box(parts, 0.4, L * 0.8, 0.4, 0, -L * 0.42, 1.1, STEEL, 0.35, 0, 0);            // diagonal cable
    box(parts, 0.4, L * 0.8, 0.4, 0, -L * 0.42, -1.1, STEEL, -0.35, 0, 0);
    box(parts, 2.6, 0.35, 2.6, 0, -L, 0, WOOD);                                    // platform
    box(parts, 2.7, 0.5, 0.15, 0, -L + 0.7, 1.35, GOLD);                           // rails
    box(parts, 2.7, 0.5, 0.15, 0, -L + 0.7, -1.35, GOLD);
    box(parts, 0.15, 0.5, 2.7, 1.35, -L + 0.7, 0, TEAL);
    box(parts, 0.15, 0.5, 2.7, -1.35, -L + 0.7, 0, TEAL);
    box(parts, 0.3, 1.4, 0.3, 0, -L - 0.7, 1.4, DARK);                              // crate hanger
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false;
    this.arm.position.set(CX, PIVOT_Y, CZ);
    this.arm.add(mesh);
    this.group.add(this.arm);
  }

  private buildCrate() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 1.4, 1.4, 1.4, 0, 0, 0, WOOD);
    box(parts, 1.5, 0.25, 1.5, 0, 0.72, 0, DARK);
    box(parts, 1.5, 0.25, 1.5, 0, -0.72, 0, DARK);
    box(parts, 0.25, 1.4, 1.5, 0, 0, 0, GOLD);
    box(parts, 0.25, 1.4, 1.5, 0.62, 0, 0, GOLD);
    box(parts, 0.25, 1.4, 1.5, -0.62, 0, 0, GOLD);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false;
    this.crateG.add(mesh);
    this.group.add(this.crateG);
  }

  private buildFlag() {
    const parts: THREE.BufferGeometry[] = [];
    cyl(parts, 0.12, 0.12, 4.2, 0, 2.1, 0, STEEL, 8);
    box(parts, 2.2, 0.9, 0.08, 1.15, 3.7, 0, TEAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.castShadow = false;
    this.flag.position.set(CX + 9, GY, CZ - 8);
    this.flag.add(mesh);
    this.group.add(this.flag);
  }

  private buildPeople() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.43));
    m.object.position.set(DESK_X + 1.7, GY, DESK_Z + 0.5);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.attendant = m;
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, GY + 0.9, CZ + 11), -Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private platformPos(out: THREE.Vector3) {
    out.set(CX + Math.sin(this.theta) * L, PIVOT_Y - Math.cos(this.theta) * L, CZ);
    return out;
  }

  private hook() {
    if (this.hooked || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'gale sling ride')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a ride`); return; }
    this.hooked = true; this.pot = 0; this.passes = 0; this.heatAdded = 0; this.rideT = 0; this.flying = false;
    this.omega = 0;
    this.game.hud.toast('GALE SLING', 'Steer with A/D - release over a bay');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private unhook(payable: boolean, silent: boolean) {
    if (!this.hooked) return;
    this.hooked = false;
    if (!silent && !payable && this.pot > 0) this.game.hud.toast('RIG DUMPED YOU', `${Math.round(this.pot)} dollars lost`);
    if (!this.flying && !this.game.player.vehicle) this.game.player.position.set(DESK_X, GY, DESK_Z + 2.5);
    this.pot = 0; this.setHud('');
  }

  private release() {
    if (!this.hooked) return;
    const px = CX + Math.sin(this.theta) * L, py = PIVOT_Y - Math.cos(this.theta) * L;
    this.fx = px; this.fy = py - 1.4 - 0.7; this.fvx = L * Math.cos(this.theta) * this.omega; this.fvy = L * Math.sin(this.theta) * this.omega;
    this.releasePot = this.pot;
    this.flying = true;
    this.unhook(true, true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4 });
  }

  private landCrate() {
    this.flying = false;
    let best: { x: number; color: number; bonus: number; name: string } | null = null, bd = 1e9;
    for (const b of BAYS) { const d = Math.abs(this.fx - b.x); if (d < bd) { bd = d; best = b; } }
    if (best && bd <= 1.8) {
      const pay = Math.round(this.releasePot) + best.bonus + this.passes * 10;
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'gale sling bay' });
      this.game.hud.toast(`${best.name} HIT`, `+${pay} dollars`);
      if (this.heatAdded > 0) { this.game.wanted.addHeat(-Math.min(30, this.heatAdded)); this.heatAdded = 0; }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    } else {
      const pay = Math.floor(this.releasePot / 2);
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'gale sling miss' });
      this.game.hud.toast('CRATE MISSED', pay > 0 ? `Half pot - +${pay} dollars` : 'The crate split on the ground');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    }
    this.pot = 0; this.releasePot = 0; this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.hooked || this.flying; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { if (this.hooked) this.unhook(false, true); return; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;

    // Gusts: a timer, not the clock - the showreel jumps the hour freely.
    this.gustNext -= d;
    if (this.gustNext <= 0) { this.gustT = 2.5; this.gustDir = Math.random() < 0.5 ? -1 : 1; this.gustNext = 6 + Math.random() * 5; }
    if (this.gustT > 0) this.gustT -= d;
    const wind = Math.sin(t * 0.7) * 0.22 + Math.sin(t * 2.1 + 1.3) * 0.1 + (this.gustT > 0 ? this.gustDir * 0.85 : 0);

    if (!this.hooked) {
      this.theta = 0.35 * Math.sin(t * 0.5);             // idle sway so the rig reads with no run
      this.omega = 0.35 * 0.5 * Math.cos(t * 0.5);
    } else {
      const steer = this.game.input.axis('KeyA', 'KeyD');
      const acc = -(GRAV / L) * Math.sin(this.theta) - 0.25 * this.omega + wind * 1.1 + steer * 1.7;
      this.omega += acc * d;
      this.theta += this.omega * d;
      const sign = this.theta >= 0 ? 1 : -1;
      if (sign !== this.prevSign && Math.abs(this.omega) > 0.3) {
        this.passes++; this.pot += 15; this.game.wanted.addHeat(4); this.heatAdded += 4;
      }
      this.prevSign = sign;
      this.pot += d * (5 + 4 * Math.abs(this.omega));
      this.rideT += d;
      if (Math.abs(this.theta) > 1.15) { this.unhook(false, false); }
      else if (this.game.wanted.level >= 4) this.unhook(false, false);
      else if (this.rideT > 120) this.unhook(false, false);
    }

    this.arm.rotation.z = this.theta;
    this.platformPos(_v);
    // Player rides the platform while hooked.
    if (this.hooked && !this.game.player.vehicle) this.game.player.position.set(_v.x, _v.y + 0.2, _v.z);

    // Crate hangs with a lagging swing, then flies ballistically.
    if (this.flying) {
      this.fvy -= GRAV * d; this.fx += this.fvx * d; this.fy += this.fvy * d;
      this.crateG.position.set(this.fx, Math.max(this.fy, 0.7), CRATE_Z);
      this.crateG.rotation.z = Math.max(-0.6, Math.min(0.6, this.fvx * 0.08));
      if (this.fy <= 0.7) this.landCrate();
    } else {
      this.hangV += ((this.theta - this.hang) * 9 - this.hangV * 1.4) * d;
      this.hang += this.hangV * d;
      const hx = CX + Math.sin(this.hang) * (L - 1.4), hy = PIVOT_Y - Math.cos(this.hang) * (L - 1.4);
      this.crateG.position.set(hx, hy - 0.7, CRATE_Z);
      this.crateG.rotation.z = -this.hang * 0.6;
    }
    this.flag.rotation.y = Math.atan2(Math.sin(wind * 1.6), 1) * 2 + (wind > 0 ? 0.5 : -0.5);

    if (this.attendant && dx * dx + dz * dz < 120 * 120) this.attendant.update(dt);
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) {
      const nearBay = this.hooked && Math.abs((CX + Math.sin(this.theta) * L) - BAYS[i].x) < 2.2;
      this.rings[i].setColor(nearBay ? 0xffffff : BAYS[i].color);
    }

    if (!this.hooked) {
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 16) {
          (this.game as any).interact?.offer({ id: 'gale-sling-hook', x: DESK_X, y: GY + 1, z: DESK_Z, r: 4, priority: 3, label: `Ride the Gale Sling - ${PAY.petty} dollars`, act: () => this.hook() });
        }
      }
      return;
    }

    const px = CX + Math.sin(this.theta) * L;
    let over: { x: number; color: number; bonus: number; name: string } | null = null;
    for (const b of BAYS) if (Math.abs(px - b.x) < 2.2) over = b;
    if (over) (this.game as any).interact?.offer({ id: 'gale-sling-release', x: px, y: PIVOT_Y - Math.cos(this.theta) * L, z: CZ, r: 3, priority: 4, label: `Release - ${over.name}, pot ${Math.round(this.pot)}`, act: () => this.release() });
    else (this.game as any).interact?.offer({ id: 'gale-sling-unhook', x: px, y: PIVOT_Y - Math.cos(this.theta) * L, z: CZ, r: 3, priority: 3, label: 'Unhook (no pay)', act: () => this.unhook(false, false) });
    const windTxt = this.gustT > 0 ? (this.gustDir > 0 ? 'GUST RIGHT' : 'GUST LEFT') : (Math.abs(wind) > 0.3 ? (wind > 0 ? 'wind right' : 'wind left') : 'calm');
    this.setHud(`GALE SLING pot ${Math.round(this.pot)} dollars - ${over ? 'RELEASE NOW' : windTxt}`);
  }

  debug() {
    return { active: this.hooked, visible: this.group.visible, hooked: this.hooked, flying: this.flying, pot: Math.round(this.pot), passes: this.passes, theta: +this.theta.toFixed(2), bays: BAYS.length };
  }

  dispose() {
    this.disposed = true;
    this.unhook(false, true);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.startRing?.remove();
    for (const r of this.rings) r.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.hud?.remove();
    delete (this.game as any).galeSling;
  }
}
