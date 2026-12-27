/**
 * S3648 - Hay Bale Haul: the bale stack tips the wagon.
 * Yard at (1150, -720) on a gentle slope, 23 m from the Quarry Track edge:
 * every prop stays on the yard, off the track lanes. A timber shed with a
 * rust roof, a bale-rack front and a lettered HAY BALE sign, a parked real
 * car at the apron, and the bale stack itself in front - the stack IS the
 * wagon. The stack tips on a cycle; a bale only loads while it tips.
 * Lifting a settled stack costs 10 s. Six tip loads in 60 s bank PAY.job.
 * Own materials: 3 (shed vertex colours, bale, one pulsing lamp emissive).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { sampleH } from '../world/Heightfield';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1150, CZ = -720;
const SX = 1146, SZ = -718; // bale stack (pivot base)
const SHED_X = 1148, SHED_Z = -727;
const NEAR = 300;
const RUN = 60;
const GOAL = 6;
const TIP_MAX = 0.42; // rad, about 24 degrees toward the camera / south
const TIP_CYCLE = 6; // s: 2 settled, 1.2 up, 1.4 hold, 1.2 down, 0.2 rest

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}

export class HayBaleHaul implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private tipRing!: InstHandle;
  private stackPivot = new THREE.Group();
  private bales: THREE.Mesh[] = [];
  private baleGeo: THREE.CylinderGeometry | null = null;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc266, emissiveIntensity: 1.2 });
  private myGeos: THREE.BufferGeometry[] = [];
  private live = false;
  private loaded = 0;
  private left = 0;
  private tipT = 0;
  private tipAngle = -1;
  private car: Vehicle | null = null;
  private carSpawned = false;
  private farmhand: CharacterModel | null = null;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private stackGy = 17.6;

  constructor(private game: Game) {
    (game as any).hayBaleHaul = this;
    this.group.name = 'hay-bale-haul';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.stackGy = this.ground(SX, SZ);
    this.buildYard();
    this.buildStack();
    this.homeRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.tipRing = inst.add('ring', { x: SX, y: this.stackGy + 0.06, z: SZ, scale: 3, color: 0x7dff5a, owner: this.group, visible: false });
    this.spawnFarmhand();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endHaul(false, 'You went down'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* heightfield fallback */ }
    return sampleH(x, z);
  }

  private buildYard() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(SHED_X, SHED_Z);
    const apronY = this.ground(CX, CZ);
    // Apron slab, then the timber shed: walls, gable ends, rust roof, door.
    parts.push(part(new THREE.BoxGeometry(17, 0.12, 10), CX, apronY + 0.06, CZ + 2, 0, 0, 0, 0x9a8a68));
    parts.push(part(new THREE.BoxGeometry(12, 3.8, 6), SHED_X, gy + 1.9, SHED_Z, 0, 0, 0, 0x8a5f36));
    parts.push(part(new THREE.BoxGeometry(12.4, 0.25, 6.4), SHED_X, gy + 3.9, SHED_Z, 0, 0, 0, 0x7a5230));
    parts.push(part(new THREE.BoxGeometry(7, 0.18, 6.8), SHED_X, gy + 4.65, SHED_Z - 1.7, 0.42, 0, 0, 0xa14a32));
    parts.push(part(new THREE.BoxGeometry(7, 0.18, 6.8), SHED_X, gy + 4.65, SHED_Z + 1.7, -0.42, 0, 0, 0x96432c));
    parts.push(part(new THREE.BoxGeometry(2.2, 2.6, 0.16), SHED_X - 2.6, gy + 1.3, SHED_Z + 3.05, 0, 0, 0, 0x4a3826));
    parts.push(part(new THREE.BoxGeometry(1.6, 1.4, 0.16), SHED_X + 3.2, gy + 2.2, SHED_Z + 3.05, 0, 0, 0, 0x3d4a4a));
    // Bale-rack front: posts and two rails across the shed face, south side.
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.BoxGeometry(0.18, 2.4, 0.18), SHED_X - 5.4 + i * 2.16, gy + 1.2, SHED_Z + 3.7, 0, 0, 0, 0x6a4a2c));
    parts.push(part(new THREE.BoxGeometry(11.4, 0.16, 0.16), SHED_X, gy + 2.25, SHED_Z + 3.7, 0, 0, 0, 0x7a5a36));
    parts.push(part(new THREE.BoxGeometry(11.4, 0.16, 0.16), SHED_X, gy + 1.05, SHED_Z + 3.7, 0, 0, 0, 0x7a5a36));
    // Hay strips and fence posts on the yard south edge.
    parts.push(part(new THREE.BoxGeometry(12, 0.18, 2.6), SX, this.stackGy + 0.09, SZ + 4.2, 0, 0, 0, 0xc8a85a));
    for (let i = 0; i < 5; i++) parts.push(part(new THREE.BoxGeometry(0.16, 1.15, 0.16), CX - 8 + i * 4, this.ground(CX - 8 + i * 4, CZ + 9) + 0.58, CZ + 9, 0, 0, 0, 0x6a5440));
    parts.push(part(new THREE.BoxGeometry(17, 0.1, 0.12), CX, this.ground(CX, CZ + 9) + 1.05, CZ + 9, 0, 0, 0, 0x8a7a5e));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    // PropKit dressing - 6 props only: sign, two lamps, stall, desk, cones.
    const y = (x: number, z: number) => this.ground(x, z);
    props.add(this.group, 'sign', { x: SHED_X + 4.4, y: y(SHED_X + 4.4, SHED_Z + 3.9), z: SHED_Z + 3.9, text: 'HAY BALE', color: 0xd8a03a });
    props.add(this.group, 'lamp', { x: CX - 7.5, y: y(CX - 7.5, CZ + 5.5), z: CZ + 5.5, color: 0xffc266 });
    props.add(this.group, 'lamp', { x: CX + 7.5, y: y(CX + 7.5, CZ + 5.5), z: CZ + 5.5, color: 0xffc266 });
    props.add(this.group, 'stall', { x: CX - 8.2, y: y(CX - 8.2, CZ - 2), z: CZ - 2, rotY: 0.25, text: 'HAY', color: 0xd8a03a });
    props.add(this.group, 'desk', { x: CX + 6.8, y: y(CX + 6.8, CZ - 1), z: CZ - 1, rotY: -0.3, text: 'TIP LOADS' });
    props.add(this.group, 'cones', { x: CX + 3.2, y: y(CX + 3.2, CZ + 6.5), z: CZ + 6.5, rotY: 0.4, color: 0xd8322a });
    // Pulsing yard lamp bulbs on the one unique emissive material.
    const bulb = new THREE.SphereGeometry(0.16, 10, 8);
    this.myGeos.push(bulb);
    for (const [bx, bz] of [[CX - 7.5, CZ + 5.5], [CX + 7.5, CZ + 5.5]] as const) {
      const b = new THREE.Mesh(bulb, this.lampMat);
      b.position.set(bx, y(bx, bz) + 3.6, bz);
      b.castShadow = false;
      this.group.add(b);
    }
  }

  private buildStack() {
    this.baleGeo = new THREE.CylinderGeometry(0.8, 0.8, 1.6, 12).rotateZ(Math.PI / 2);
    this.myGeos.push(this.baleGeo);
    const mat = mats.std({ color: 0xd8b45e, roughness: 0.95 });
    this.stackPivot.position.set(SX, this.stackGy, SZ);
    this.group.add(this.stackPivot);
    const spots: Array<[number, number, number]> = [
      [-1.55, 0.8, 0], [0, 0.8, 0], [1.55, 0.8, 0],
      [-0.78, 2.15, 0], [0.78, 2.15, 0],
      [0, 3.5, 0],
    ];
    for (const [x, y, z] of spots) {
      const m = new THREE.Mesh(this.baleGeo, mat);
      m.position.set(x, y, z);
      m.castShadow = false; m.receiveShadow = true;
      this.stackPivot.add(m);
      this.bales.push(m);
    }
  }

  private spawnFarmhand() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(CX - 8.2, this.ground(CX - 8.2, CZ - 2), CZ - 0.6);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.farmhand = m;
  }

  private ensureCar() {
    if (this.carSpawned || this.disposed) return;
    this.carSpawned = true;
    const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : ('truck' in VEHICLE_SPECS ? 'truck' : 'sedan');
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 7, this.ground(CX + 7, CZ + 4) + 0.9, CZ + 4), -0.9, 0xd8a03a);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private tipping(): boolean { return this.tipAngle > 0.12; }

  private tipAngleAt(t: number): number {
    if (t < 2) return 0;
    if (t < 3.2) return TIP_MAX * Math.sin(((t - 2) / 1.2) * Math.PI * 0.5);
    if (t < 4.6) return TIP_MAX;
    if (t < 5.8) return TIP_MAX * Math.cos(((t - 4.6) / 1.2) * Math.PI * 0.5);
    return 0;
  }

  private startHaul() {
    if (this.live || this.game.dead) return;
    this.live = true; this.loaded = 0; this.left = RUN;
    for (const b of this.bales) b.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'hay-bale-haul', text: 'Hay Bale Haul: six tip loads before the stack settles' });
    this.game.hud.toast('HAY BALE HAUL', `Load a bale only while the stack tips - ${GOAL} tip loads, ${RUN} seconds`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(SX, this.stackGy + 1, SZ) });
  }

  private tipLoad() {
    if (!this.live || !this.tipping()) return;
    const next = this.bales.length - 1 - this.loaded;
    if (next >= 0) this.bales[next].visible = false;
    this.loaded++;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'hay-bale-haul', text: `Tip load ${this.loaded} of ${GOAL}` });
    this.game.hud.toast(this.loaded >= GOAL ? 'STACK CLEARED' : 'TIP LOAD', `Bale ${this.loaded} of ${GOAL} - caught on the tip`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(SX, this.stackGy + 1, SZ) });
    if (this.loaded >= GOAL) this.endHaul(true, 'Six tip loads banked');
  }

  private settledLift() {
    if (!this.live) return;
    this.left = Math.max(0, this.left - 10);
    this.game.hud.toast('SETTLED STACK', 'No load on a settled stack - lifting cost 10 seconds. Wait for the tip.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(SX, this.stackGy + 1, SZ) });
    if (this.left <= 0) this.endHaul(false, 'The clock ran out');
  }

  private endHaul(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    this.tipRing.setVisible(false);
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Hay Bale Haul: six tip loads' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hay-bale-haul' });
      this.game.hud.toast('HAUL BANKED', `Six tip loads - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hay-bale-haul' });
      this.game.hud.toast('HAUL OVER', `${why} - ${this.loaded} of ${GOAL} tip loads`);
    }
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
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    this.ensureCar();
    const d = Math.min(dt, 0.05);
    this.tipT += d;
    if (this.tipT >= TIP_CYCLE) this.tipT -= TIP_CYCLE;
    const ang = this.tipAngleAt(this.tipT);
    if (Math.abs(ang - this.tipAngle) > 0.001) { this.tipAngle = ang; this.stackPivot.rotation.x = ang; }
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.8;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400 && this.farmhand) this.farmhand.update(dt);
    const p = this.game.player.position;
    const atStack = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;
    const atShed = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.live) {
      if (atShed && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'hay-bale-start', x: CX, y: this.stackGy + 1, z: CZ, r: 7, priority: 4, vehicleOk: true,
          label: `Start a tip-load haul - ${GOAL} tip loads pay ${PAY.job} dollars`, act: () => this.startHaul() });
      }
      this.setHud(atStack ? 'Stand by the stack - start the haul at the shed' : '');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.endHaul(false, 'The clock ran out'); return; }
    const tip = this.tipping();
    this.tipRing.set(SX, this.stackGy + 0.06, SZ, tip ? 3 + Math.sin(this.game.time * 6) * 0.3 : 2.6);
    this.tipRing.setColor(tip ? 0x7dff5a : 0xffd23f);
    this.tipRing.setVisible(true);
    this.blip.x = SX; this.blip.z = SZ;
    this.game.frameBlips.push(this.blip);
    if (atStack && !this.game.dead) {
      if (tip) {
        (this.game as any).interact?.offer({ id: 'hay-bale-tip-load', x: SX, y: this.stackGy + 1, z: SZ, r: 6, priority: 7, vehicleOk: true,
          label: `Load tip bale ${this.loaded + 1} of ${GOAL} - it is tipping!`, act: () => this.tipLoad() });
      } else {
        (this.game as any).interact?.offer({ id: 'hay-bale-settled', x: SX, y: this.stackGy + 1, z: SZ, r: 6, priority: 7, vehicleOk: true,
          label: 'Lift settled stack - costs 10 seconds', act: () => this.settledLift() });
      }
    }
    const ss = String(Math.ceil(Math.max(0, this.left))).padStart(2, '0');
    this.setHud(`TIP LOADS ${this.loaded}/${GOAL} · ${ss}s left · ${tip ? 'STACK TIPPING - load now!' : 'settled - wait for the tip'}`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, loaded: this.loaded, left: +Math.max(0, this.left).toFixed(1),
      tipping: this.tipping(), tipAngle: +this.tipAngle.toFixed(3), ground: +this.stackGy.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.farmhand) { this.group.remove(this.farmhand.object); this.farmhand = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.homeRing.remove();
    this.tipRing.remove();
    this.hud?.remove();
    delete (this.game as any).hayBaleHaul;
  }
}
