import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { crowd, type Crowd } from '../render/PeopleKit';

const CX = -424, CZ = -176;        // gate front, pavement west of street x = -410
const NEAR = 300;
const NEED = 6;
const RALLY = 150;                 // seconds
const CYCLE = 4.8;                 // gate swing + settle
const SWING = 3.0;                 // first 3.0 s the leaf is moving; rest it is latched shut
const HINGE_Z = CZ - 6;             // leaf hinge, south post
const TRUCK_X = -419.5, TRUCK_Z = CZ; // kerb bay, one lane off the road centre
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function paint(parts: THREE.BufferGeometry[], hex: number, g: THREE.BufferGeometry) {
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}
function box(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  paint(parts, hex, new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z));
}
function cyl(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, r: number, h: number, seg = 10) {
  paint(parts, hex, new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed().translate(x, y, z));
}
function merged(parts: THREE.BufferGeometry[], group: THREE.Object3D, geos: THREE.BufferGeometry[], cast = false) {
  parts.forEach((g) => g.dispose());
  const geo = mergeGeometries(parts, false);
  if (!geo) return null;
  geos.push(geo);
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.45 }));
  mesh.castShadow = cast; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  group.add(mesh);
  return mesh;
}

export class DocksGateHornRally implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring: InstHandle;
  private pivot = new THREE.Group();
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc060, emissiveIntensity: 0.5 });
  private folk: Crowd;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private swinging = false;
  private blasts = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastSwing = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };

  constructor(private game: Game) {
    (game as any).docksGateHornRally = this;
    this.group.name = 'docks-gate-horn-rally';
    this.live.name = 'docks-gate-horn-rally-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.live);
    this.buildFront();
    this.buildSwing();
    props.add(this.group, 'neon', { x: CX + 0.4, y: 4.6, z: CZ, text: 'HORN', color: 0x2fd8ff, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX + 3, y: 0.05, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.group });
    props.add(this.live, 'lamp', { x: -419, z: -174.5, color: 0xffc060 });
    props.add(this.live, 'floodlight', { x: -428, z: -180, rotY: Math.PI / 2, color: 0x2fd8ff });
    props.add(this.live, 'cones', { x: -420, z: -176, rotY: Math.PI / 2, color: 0xff6a2a });
    props.add(this.live, 'crates', { x: -427.5, z: -176, color: 0xb07a3a });
    props.add(this.live, 'barrier', { x: -421, z: -181.5, rotY: Math.PI / 2, color: 0xff8a3d });
    this.folk = crowd('worker', 6, { owner: this.live });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    // rust posts + header + side wings, facing east toward the street
    box(p, 0x6b3a22, CX, 2.1, HINGE_Z, 0.7, 4.2, 0.7);
    box(p, 0x6b3a22, CX, 2.1, CZ + 6, 0.7, 4.2, 0.7);
    box(p, 0x8a4a28, CX, 4.45, CZ, 0.9, 0.7, 13.4);
    box(p, 0x2fd8ff, CX + 0.5, 4.45, CZ, 0.1, 0.14, 12.4); // teal trim strip
    box(p, 0x4a3320, CX - 1.4, 2.0, HINGE_Z - 2.2, 0.4, 4.0, 3.6);
    box(p, 0x4a3320, CX - 1.4, 2.0, CZ + 8.2, 0.4, 4.0, 3.6);
    box(p, 0xb03a26, CX, 0.18, HINGE_Z, 1.1, 0.36, 1.1);
    box(p, 0xb03a26, CX, 0.18, CZ + 6, 1.1, 0.36, 1.1);
    box(p, 0x3d4450, CX + 2.6, 0.5, HINGE_Z + 1.2, 0.3, 1.0, 0.3); // bollards
    box(p, 0x3d4450, CX + 2.6, 0.5, CZ + 4.8, 0.3, 1.0, 0.3);
    cyl(p, 0x9aa2ab, CX, 4.95, CZ, 0.32, 0.5);
    merged(p, this.group, this.myGeos);
    const lampGeo = new THREE.SphereGeometry(0.24, 12, 10);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 0.4, 5.15, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildSwing() {
    // pivot at the hinge: leaf + swing rail in ONE merged mesh, rotated by update()
    this.pivot.position.set(CX, 0, HINGE_Z);
    this.group.add(this.pivot);
    const p: THREE.BufferGeometry[] = [];
    box(p, 0x7a4526, 0, 2.2, 5.4, 0.28, 4.4, 0.28);          // leading post (leaf runs +z from hinge)
    box(p, 0x7a4526, 0, 3.9, 3.0, 0.22, 0.55, 10.6);         // top rail
    box(p, 0x7a4526, 0, 1.0, 3.0, 0.22, 0.55, 10.6);         // bottom rail
    box(p, 0x9c5a30, 0, 2.45, 5.4, 0.14, 2.9, 0.14);         // lead face bar
    for (let i = 0; i < 6; i++) box(p, 0x5e3620, 0, 2.45, 0.8 + i * 1.8, 0.14, 3.2, 0.14); // verticals
    for (let i = 0; i < 4; i++) box(p, 0x2f6f78, 0, 1.6 + i * 0.85, 5.4, 0.06, 0.18, 10.4); // teal slats
    box(p, 0xb0b8c0, 0, 0.28, 5.4, 0.3, 0.56, 0.3);          // rail shoe
    box(p, 0xb0b8c0, 0, 0.28, 0.4, 0.3, 0.56, 0.3);
    box(p, 0xffc060, 0, 3.2, 5.4, 0.34, 0.34, 0.34);         // amber tip marker
    merged(p, this.pivot, this.myGeos);
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'gate horn rally')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the rally`);
      return;
    }
    this.active = true;
    this.blasts = 0;
    this.elapsed = 0;
    this.timeLeft = RALLY;
    this.swinging = true;
    this.live.visible = true;
    this.spawnTruck();
    for (let i = 0; i < 6; i++) this.placeFolk(i);
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-gate-horn-rally', text: 'Blast only while the gate swings' });
    this.game.hud.toast('HORN RALLY', `Blast on the swing, ${NEED} clean blasts pay ${PAY.job} dollars`);
    this.setHud(`SWING! Blast now  0/${NEED}  150s`);
  }

  private spawnTruck() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'delivery';
    this.car = this.game.spawnVehicle(kind, _pos.set(TRUCK_X, 0.9, TRUCK_Z), 0, 0x2f6f78);
    this.car.input.handbrake = true;
  }

  private placeFolk(i: number) {
    const row = i < 3 ? CZ - 3.5 : CZ + 3.5;
    const x = CX + 3 + (i % 3) * 3.5;
    this.folk.setAt(i, x, 0, row, Math.atan2(CX - x, CZ - row));
  }

  private blast() {
    if (!this.active) return;
    _pos.set(CX + 3, 1.2, CZ);
    this.game.bus.emit('horn', { position: _pos });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.65, position: _pos }); } catch { /* optional */ }
    if (this.swinging) {
      this.blasts++;
      this.game.hud.toast('SWING BLAST', `${this.blasts} of ${NEED} clean`);
      if (this.blasts >= NEED) this.win();
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(10);
      this.game.hud.toast('SETTLED!', 'Blast while latched: -10 s and heat');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.stop(false);
    }
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'gate horn rally' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'docks-gate-horn-rally' });
    this.game.hud.toast('RALLY BANKED', `+${PAY.job} dollars`);
    this.stop(true);
  }

  stop(_won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.swinging = false;
    this.live.visible = false;
    this.pivot.rotation.y = 0;
    this.lampMat.emissive.setHex(0xffc060);
    this.lampMat.emissiveIntensity = 0.5;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    this.group.visible = true;
    if (!this.active) {
      this.setHud('');
      const p0 = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 49) {
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'docks-gate-horn-rally-start', x: CX + 3, y: 1, z: CZ, r: 7, priority: 3,
          label: `Start horn rally - ${PAY.petty} dollars, ${NEED} swing blasts pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
      return;
    }
    const d = Math.min(dt, 0.05);
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'docks-gate-horn-rally' }); this.stop(false); return; }
    const phase = this.elapsed % CYCLE;
    this.swinging = phase < SWING;
    if (this.swinging !== (this.lastSwing === '1')) {
      this.lastSwing = this.swinging ? '1' : '0';
      this.lampMat.emissive.setHex(this.swinging ? 0xffc060 : 0xff4433);
      this.folk.act(-1, this.swinging ? 'cheer' : 'stand');
    }
    // leaf: open to ~1.1 rad then close inside the swing window, latched at 0 in the settle
    const t = this.swinging ? phase / SWING : 0;
    this.pivot.rotation.y = Math.sin(Math.PI * t) * 1.1;
    this.lampMat.emissiveIntensity = this.swinging ? 1.6 + Math.sin(this.elapsed * 14) * 1.1 : 0.5;
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'docks-gate-horn-rally-blast', x: CX + 3, y: 1, z: CZ, r: 7, priority: 4,
        label: this.swinging ? 'SWING! BLAST THE HORN' : 'Gate settled - wait for the swing',
        act: () => this.blast(),
      });
    }
    this.setHud(`${this.swinging ? 'SWING! Blast now' : 'Settled - wait'}  ${this.blasts}/${NEED}  ${Math.ceil(this.timeLeft)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, swinging: this.swinging, blasts: this.blasts, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false; // stop() would reset the pivot only when active; do the cleanup directly
    this.live.visible = false;
    this.pivot.rotation.y = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.folk.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).docksGateHornRally;
  }
}
