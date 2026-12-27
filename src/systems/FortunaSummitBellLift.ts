/**
 * S4319 - Fortuna Summit Bell Lift (load rebuild). A stone bell front, cable
 * drum hut and bell frame in a forest clearing at (-540, -1494), ground
 * y 67.5, Isla Fortuna stone, rust and gold. The load IS the bell: the cable
 * only rings cleanly while the drum is loaded with the car on the lift deck.
 * One offer starts a 150 s lift for PAY.petty; tap to ring only while the
 * cable is loaded - an empty-cable ring costs 10 s. Six clean rings pay
 * PAY.job. One moving thing: the loaded cable, bell and lamp on one unique
 * emissive material. // clearing: 60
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

const CX = -540, CZ = -1494;
const GY_FALLBACK = 67.5;
const NEAR = 300;
const DURATION = 150;
const NEED = 6;
const LOAD_CYCLE = 7; // seconds: 4 loaded, 3 empty
const LOAD_LEN = 4;
const PIVOT = { x: CX - 3, y: 8.6, z: CZ - 1 }; // bell-frame head, above ground
const CABLE = 5.4; // pivot to bell centre

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class FortunaSummitBellLift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private swing = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private cableMat: THREE.MeshStandardMaterial | null = null;
  private ring: InstHandle | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private gy = GY_FALLBACK;
  private live = false;
  private timeLeft = 0;
  private rings = 0;
  private loadT = 0;
  private loaded = false;
  private flashT = 0;
  private checkAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).fortunaSummitBellLift = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.name = 'fortuna-summit-bell-lift';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildCable();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ + 3.5, scale: 2.8, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 5.2, z: CZ - 6.2, rotY: Math.PI, text: 'BELL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ + 3 });
    props.add(this.group, 'floodlight', { x: CX + 7, z: CZ - 4, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX + 7, z: CZ + 4 });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + 3.5, color: 0xff7722 });
    props.add(this.group, 'stall', { x: CX - 7.5, z: CZ - 3, rotY: Math.PI / 2, text: 'TICKETS', color: 0xffd23f });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'belllift', name: 'BELL LIFT', glyph: 'B', bg: '#b8860b',
        rows: () => [
          { t: 'Fortuna Summit Bell Lift', s: this.live ? `${this.loaded ? 'Cable loaded - ring now' : 'Cable empty'} - ${this.rings}/${NEED}, ${Math.ceil(this.timeLeft)}s left` : 'Ring 6 bells while the cable is loaded', c: '#ffd23f' },
          { t: this.live ? 'Ring the bell' : 'Start a lift', s: this.live ? 'Empty-cable ring costs 10 s' : `${PAY.petty} dollars entry, ${PAY.job} for 6 clean rings`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, rings: this.rings, loaded: this.loaded, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0 };
  }

  private buildStatic() {
    const mat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 });
    const p: THREE.BufferGeometry[] = [];
    const gy = this.gy, STONE = 0x8a8f96, STONE_D = 0x5f646b, RUST = 0xb0532a, GOLD = 0xd8a020, GOLD_D = 0x8a6410, DARK = 0x22252a;
    // ground pad
    p.push(part(new THREE.BoxGeometry(14, 0.3, 11), CX, gy + 0.15, CZ, STONE_D));
    p.push(part(new THREE.BoxGeometry(13.4, 0.12, 10.4), CX, gy + 0.33, CZ, STONE));
    // stone bell front (north face toward the show spot)
    p.push(part(new THREE.BoxGeometry(10, 8, 0.8), CX, gy + 4, CZ - 5.5, STONE));
    p.push(part(new THREE.BoxGeometry(10.6, 0.4, 1.2), CX, gy + 8.2, CZ - 5.5, GOLD_D));
    p.push(part(new THREE.BoxGeometry(11.4, 0.4, 2.0), CX, gy + 8.6, CZ - 5.5, STONE_D));
    p.push(part(new THREE.ConeGeometry(6.2, 1.6, 4), CX, gy + 9.4, CZ - 5.5, RUST, 0, Math.PI / 4, 0));
    for (const dx of [-4.6, 4.6]) p.push(part(new THREE.BoxGeometry(0.9, 8, 0.9), CX + dx, gy + 4, CZ - 5.5, STONE_D));
    // bell opening: dark recess, gold bell silhouette, gold trim
    p.push(part(new THREE.BoxGeometry(4.6, 4.4, 0.2), CX, gy + 5.2, CZ - 6.0, DARK));
    p.push(part(new THREE.BoxGeometry(5.0, 0.35, 0.25), CX, gy + 7.55, CZ - 6.0, GOLD));
    p.push(part(new THREE.BoxGeometry(5.0, 0.35, 0.25), CX, gy + 2.9, CZ - 6.0, GOLD));
    p.push(part(new THREE.CylinderGeometry(0.5, 1.5, 2.6, 12), CX, gy + 5.2, CZ - 6.15, GOLD));
    p.push(part(new THREE.CylinderGeometry(1.6, 1.6, 0.22, 12), CX, gy + 3.9, CZ - 6.15, GOLD_D));
    p.push(part(new THREE.SphereGeometry(0.3, 10, 8), CX, gy + 3.7, CZ - 6.15, STONE_D));
    // door and steps at the front
    p.push(part(new THREE.BoxGeometry(1.6, 2.6, 0.2), CX - 3.2, gy + 1.3, CZ - 6.0, 0x4a3520));
    p.push(part(new THREE.BoxGeometry(2.6, 0.25, 1.4), CX, gy + 0.42, CZ - 4.9, STONE_D));
    // cable drum hut (east)
    p.push(part(new THREE.BoxGeometry(4.2, 3, 3.6), CX + 6.2, gy + 1.5, CZ - 3, STONE));
    p.push(part(new THREE.BoxGeometry(4.8, 0.3, 4.2), CX + 6.2, gy + 3.15, CZ - 3, RUST));
    p.push(part(new THREE.ConeGeometry(3.6, 1.2, 4), CX + 6.2, gy + 3.9, CZ - 3, 0x39434c, 0, Math.PI / 4, 0));
    p.push(part(new THREE.BoxGeometry(1.4, 2.2, 0.2), CX + 6.2, gy + 1.1, CZ - 1.2, 0x4a3520));
    p.push(part(new THREE.CylinderGeometry(0.55, 0.55, 1.6, 12), CX + 4.0, gy + 2.2, CZ - 3, GOLD_D, 0, 0, Math.PI / 2));
    p.push(part(new THREE.BoxGeometry(0.5, 1.6, 0.5), CX + 8.2, gy + 4.2, CZ - 3.6, STONE_D));
    // bell frame (pivot head) west of the hut
    for (const dx of [-2.6, 2.6]) {
      p.push(part(new THREE.BoxGeometry(0.45, PIVOT.y, 0.45), CX - 3 + dx, gy + PIVOT.y / 2, CZ - 1, GOLD_D));
      p.push(part(new THREE.BoxGeometry(0.7, 0.7, 0.7), CX - 3 + dx, gy + 0.35, CZ - 1, GOLD));
    }
    p.push(part(new THREE.BoxGeometry(6.2, 0.5, 0.5), CX - 3, gy + PIVOT.y + 0.1, CZ - 1, GOLD));
    p.push(part(new THREE.BoxGeometry(0.9, 0.8, 0.9), CX - 3, gy + PIVOT.y + 0.45, CZ - 1, DARK));
    p.push(part(new THREE.CylinderGeometry(0.35, 0.35, 1.6, 12), CX - 3, gy + PIVOT.y + 0.45, CZ - 1, GOLD, Math.PI / 2, 0, 0));
    // lift deck the car rides
    p.push(part(new THREE.BoxGeometry(7, 0.35, 4.5), CX + 1.5, gy + 0.35, CZ + 2.5, 0x39434c));
    p.push(part(new THREE.BoxGeometry(7.4, 0.2, 0.25), CX + 1.5, gy + 0.55, CZ + 0.35, GOLD_D));
    p.push(part(new THREE.BoxGeometry(7.4, 0.2, 0.25), CX + 1.5, gy + 0.55, CZ + 4.65, GOLD_D));
    // bell crank post the player works at
    p.push(part(new THREE.BoxGeometry(0.35, 2.2, 0.35), CX, gy + 1.1, CZ + 3.5, GOLD_D));
    p.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.7), CX, gy + 2.35, CZ + 3.5, RUST));
    const mesh = merged(p, mat);
    if (mesh) { this.group.add(mesh); this.geos.push(mesh.geometry); }
  }

  private buildCable() {
    // Loaded cable, bell and lamp: one mesh, one unique emissive material.
    this.cableMat = mats.unique({ vertexColors: true, roughness: 0.45, metalness: 0.55, emissive: 0xffb400, emissiveIntensity: 0.6 });
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(0.12, CABLE, 0.12), 0, -CABLE / 2, 0, 0x22252a));
    p.push(part(new THREE.BoxGeometry(0.9, 0.14, 0.14), 0, -CABLE + 0.9, 0, 0xb98a12));
    p.push(part(new THREE.CylinderGeometry(0.45, 1.15, 2.2, 14), 0, -CABLE - 1.1, 0, 0xc9a227));
    p.push(part(new THREE.CylinderGeometry(1.2, 1.2, 0.2, 14), 0, -CABLE - 2.2, 0, 0x8a6410));
    p.push(part(new THREE.SphereGeometry(0.28, 10, 8), 0, -CABLE - 2.5, 0, 0x555b63));
    p.push(part(new THREE.BoxGeometry(0.55, 0.55, 0.55), 0, -CABLE - 1.1, 0.85, 0x22252a)); // lamp
    const mesh = merged(p, this.cableMat);
    if (mesh) { this.swing.add(mesh); this.geos.push(mesh.geometry); }
    this.swing.position.set(PIVOT.x, this.gy + PIVOT.y + 0.45, PIVOT.z);
    this.group.add(this.swing);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 1.5, this.gy + 1, CZ + 2.5), -Math.PI / 2, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'fortuna summit bell lift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.spawnCar();
    this.live = true; this.timeLeft = DURATION; this.rings = 0; this.loadT = 0; this.loaded = true; this.flashT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'fortuna-summit-bell-lift', text: `Ring ${NEED} bells while the cable is loaded` });
    this.game.hud.toast('BELL LIFT', `Ring ${NEED} while loaded - ${PAY.job} dollars`);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.loaded = false;
    this.removeCar();
    this.game.bus.emit('mission', { kind: 'fail', id: 'fortuna-summit-bell-lift' });
    this.setHud('');
  }

  private ringBell() {
    if (!this.live || this.disposed) return;
    this.flashT = 0.5;
    if (this.loaded) {
      this.rings++;
      this.game.hud.toast('BELL UNDER LOAD', `${this.rings} of ${NEED} clean rings`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.gy + 4, CZ) }); } catch { /* optional */ }
      if (this.rings >= NEED) this.finish();
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('CABLE EMPTY', 'No load - 10 s lost, ring again when loaded');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 4, CZ) }); } catch { /* optional */ }
    }
  }

  private finish() {
    this.live = false;
    this.loaded = false;
    this.removeCar();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'fortuna summit bell lift' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'fortuna-summit-bell-lift' });
    this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - 6 bells under load`);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearPlayer(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return; // far: skip, but never hide the group (car may be near the camera)
    const d = Math.min(dt, 0.05);
    const interact = (this.game as any).interact;
    if (!this.live) {
      this.swing.rotation.z = Math.sin(this.game.time * 0.9) * 0.05;
      if (this.cableMat && this.flashT <= 0) { this.cableMat.emissive.setHex(0xffb400); this.cableMat.emissiveIntensity = 0.6; }
      this.setHud(this.nearPlayer(CX, CZ + 3.5, 7) ? `Bell lift - ${PAY.petty} dollars entry, ${PAY.job} for ${NEED} loaded rings` : '');
      if (interact && !this.game.player.vehicle && !this.game.dead && this.nearPlayer(CX, CZ + 3.5, 5)) {
        interact.offer({ id: 'fortuna-bell-lift-start', x: CX, y: this.gy + 1, z: CZ + 3.5, r: 5, priority: 4, label: `Start the bell lift - ${PAY.petty} dollars, ${PAY.job} for ${NEED} rings`, act: () => this.start() });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    this.loadT += d;
    if (this.loadT >= LOAD_CYCLE) this.loadT -= LOAD_CYCLE;
    this.loaded = this.loadT < LOAD_LEN;
    // cable: taut and steady under load, slack sway when empty
    this.swing.rotation.z = this.loaded ? Math.sin(this.game.time * 1.2) * 0.04 : Math.sin(this.game.time * 2.1) * 0.16;
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.cableMat && this.flashT <= 0) {
        this.cableMat.emissive.setHex(this.loaded ? 0x3cdc5a : 0xffb400);
        this.cableMat.emissiveIntensity = this.loaded ? 2.2 : 0.7;
      }
      if (this.ring) this.ring.setColor(this.loaded ? 0x3cdc5a : 0xff7722);
      this.setHud(`${this.loaded ? 'LOADED - ring now!' : 'Cable empty'} - ${this.rings}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
    }
    if (this.flashT > 0) {
      this.flashT -= d;
      if (this.cableMat) this.cableMat.emissiveIntensity = 2.6 + this.flashT * 2;
    }
    if (this.timeLeft <= 0) { this.stop(); return; }
    if (interact && !this.game.player.vehicle && !this.game.dead && this.nearPlayer(CX, CZ + 3.5, 4.5)) {
      interact.offer({ id: 'fortuna-bell-lift-ring', x: CX, y: this.gy + 1, z: CZ + 3.5, r: 4.5, priority: 8, label: this.loaded ? `RING - cable loaded! ${this.rings}/${NEED}` : `Ring - cable empty (-10 s) ${this.rings}/${NEED}`, act: () => this.ringBell() });
    }
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.cableMat?.dispose(); this.cableMat = null;
    this.hud?.remove();
    delete (this.game as any).fortunaSummitBellLift;
  }
}
