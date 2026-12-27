/**
 * S4100 - Palm Flats north: the First Box. One offer starts a 150-second
 * tip on the pavement at (315, 480), north of the z = 492 street. A row of
 * eight boxes tips down a cart bed toward the kerb: one falling box knocks
 * the next out, so catching only the first falling box saves the whole row.
 * A catch on a standing box costs 10 s; six chain catches bank PAY.job and a
 * box reaching the lane adds 25 heat. At rest only the DELIVERY sign and
 * one ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 315, CZ = 480;
const FRONT_Z = 474, BED_Z = 479, LANE_Z = 484.5;
const NEAR = 300;
const N = 8, NEED = 6, DURATION = 150, PENALTY = 10;
const CATCH_R = 3.6;
const CORAL = 0xff6a4d, TURQ = 0x2fe8d8, SAND = 0xd8c9a8, DARK = 0x33363d;
const PARCEL = [0xc9a06a, 0x9a6b3f, 0xd8b98a, 0x8a5a3a, 0xe0c48f, 0x7a4f2c, 0xb98a52, 0xd9c9a8];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const _x = new THREE.Vector3(1, 0, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(list: THREE.BufferGeometry[], hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  list.push(tint(g, hex));
}

interface Box { z: number; dist: number; speed: number; state: number }

export class PalmNorthDeliveryTip implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private boxes: InstBatch;
  private staticGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x111111, emissive: TURQ, emissiveIntensity: 0.8 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a4d', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private car: Vehicle | null = null;
  private items: Box[] = [];

  private live = false;
  private left = 0;
  private catches = 0;
  private lost = 0;
  private banked = false;
  private tipT = 0;
  private startT = 0;
  private resetT = 0;
  private penaltyCd = 0;

  constructor(private game: Game) {
    (game as any).palmNorthDeliveryTip = this;
    this.group.name = 'palm-north-delivery-tip';
    this.liveGroup.name = 'palm-north-delivery-tip-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff6a4d, owner: this.group });
    this.boxes = inst.batch('box', N, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.8, 0.8, 0.8) });
    this.boxes.visible = false;
    for (let i = 0; i < N; i++) this.boxes.setColorAt(i, _c.setHex(PARCEL[i]));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: FRONT_Z, text: 'DELIVERY', color: TURQ });
    // Live dressing: one merged coral front + cart bed + box rail, one lamp.
    const parts: THREE.BufferGeometry[] = [];
    part(parts, CORAL, new THREE.BoxGeometry(3.2, 2.2, 0.35), CX, 1.1, FRONT_Z);
    part(parts, TURQ, new THREE.BoxGeometry(3.4, 0.2, 0.45), CX, 2.3, FRONT_Z);
    part(parts, TURQ, new THREE.BoxGeometry(3.2, 0.4, 0.1), CX, 1.6, FRONT_Z + 0.22);
    part(parts, DARK, new THREE.BoxGeometry(2.2, 0.5, 0.1), CX, 0.7, FRONT_Z + 0.22);
    part(parts, SAND, new THREE.BoxGeometry(2.4, 0.25, 9), CX, 0.45, BED_Z);
    part(parts, CORAL, new THREE.BoxGeometry(0.14, 0.55, 9), CX - 1.15, 0.85, BED_Z);
    part(parts, CORAL, new THREE.BoxGeometry(0.14, 0.55, 9), CX + 1.15, 0.85, BED_Z);
    for (const z of [FRONT_Z + 0.4, 479, 482.4]) {
      part(parts, TURQ, new THREE.BoxGeometry(0.12, 1.1, 0.12), CX - 1.15, 1.2, z);
      part(parts, TURQ, new THREE.BoxGeometry(0.12, 1.1, 0.12), CX + 1.15, 1.2, z);
    }
    part(parts, TURQ, new THREE.BoxGeometry(0.12, 0.12, 9), CX - 1.15, 1.78, BED_Z);
    part(parts, TURQ, new THREE.BoxGeometry(0.12, 0.12, 9), CX + 1.15, 1.78, BED_Z);
    for (const wx of [CX - 0.9, CX + 0.9]) for (const wz of [FRONT_Z - 0.6, 482.6])
      part(parts, DARK, new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), wx, 0.34, wz, Math.PI / 2, 0, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.staticGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.2, 0.2), this.lampMat);
    lamp.position.set(CX + 1.2, 2.45, FRONT_Z + 0.1);
    this.liveGroup.add(lamp);
    props.add(this.liveGroup, 'lamp', { x: 316, z: 472, color: CORAL });
    props.add(this.liveGroup, 'floodlight', { x: 313, z: 472, color: 0xffd98a });
    props.add(this.liveGroup, 'crates', { x: 312.4, z: 476, rotY: 0.3, color: CORAL });
    props.add(this.liveGroup, 'stall', { x: 317.6, z: 475, rotY: -Math.PI / 2, text: 'DELIVERY', color: CORAL });
    props.add(this.liveGroup, 'cones', { x: CX, z: 482.2, rotY: Math.PI / 2, color: 0xff7a2a });
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(); }
  busy(): boolean { return this.live; }

  private resetBoxes() {
    this.items.length = 0;
    for (let i = 0; i < N; i++)
      this.items.push({ z: FRONT_Z + 0.6 + i * 1.0, dist: 0, speed: 2.1 + i * 0.15, state: 0 });
    this.tipT = 0; this.startT = 0;
  }

  private begin() {
    this.resetBoxes();
    this.live = true;
    this.left = DURATION;
    this.catches = 0; this.lost = 0; this.banked = false; this.resetT = 0; this.penaltyCd = 0;
    this.liveGroup.visible = true;
    this.boxes.visible = true;
    this.syncBoxes();
    this.car = this.game.spawnVehicle('delivery' in VEHICLE_SPECS ? 'delivery' : 'van', new THREE.Vector3(318, 0.9, CZ), Math.PI / 2, 0xf2b83d);
    this.car.input.handbrake = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'delivery tip started' });
    this.game.hud.toast('DELIVERY TIP!', `150 s - catch the first box, ${PAY.petty} dollars each`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, FRONT_Z) });
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private end() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.boxes.visible = false;
    this.removeCar();
    this.setHud('');
  }

  private syncBoxes() {
    for (let i = 0; i < N; i++) {
      const c = this.items[i];
      if (!c || c.state === 3) { this.boxes.handles[i].setVisible(false); continue; }
      this.boxes.handles[i].setVisible(true);
      const falling = c.state === 1;
      const prog = Math.min(1, c.dist / 3);
      _q.setFromAxisAngle(_x, falling ? prog * 1.15 : 0);
      _m.compose(_p.set(CX, falling ? Math.max(0.42, 0.98 - prog * 0.56) : 0.98, c.z), _q, _s);
      this.boxes.setMatrixAt(i, _m);
    }
  }

  private firstFalling(): number {
    for (let i = 0; i < N; i++) if (this.items[i]?.state === 1) return i;
    return -1;
  }

  private step(h: number) {
    if (this.resetT > 0) { this.resetT -= h; if (this.resetT <= 0) this.resetBoxes(); return; }
    this.tipT += h;
    const first = this.firstFalling();
    if (first < 0 && this.tipT > 0.8) {
      this.startT += h;
      if (this.startT > 0.4) {
        this.startT = 0;
        for (const c of this.items) if (c.state === 0) { c.state = 1; break; }
      }
    }
    for (let i = 0; i < N; i++) {
      const c = this.items[i];
      if (!c || c.state !== 1) continue;
      c.z += c.speed * h;
      c.dist += c.speed * h;
      if (i + 1 < N && this.items[i + 1].state === 0 && c.dist > 1.7) {
        this.items[i + 1].state = 1;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.3, position: new THREE.Vector3(CX, 1, c.z) });
      }
      if (c.z >= LANE_Z) {
        c.state = 3;
        this.lost++;
        this.game.wanted?.addHeat(25);
        this.game.hud.toast('BOX IN THE LANE!', '+25 heat - a parcel rolled into traffic');
      }
    }
  }

  private catchFirst() {
    const i = this.firstFalling();
    if (!this.live || i < 0 || this.resetT > 0) return;
    this.catches++;
    for (const c of this.items) if (c.state === 1 || c.state === 0) c.state = 2;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'first box caught' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, this.items[i].z) });
    if (this.catches >= NEED && !this.banked) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'delivery tip banked' });
      this.game.hud.toast('TIP BANKED!', `+${PAY.job} dollars - six first boxes saved`);
      this.end();
    } else {
      this.game.hud.toast('FIRST BOX CAUGHT!', `+${PAY.petty} dollars - row saved, ${this.catches}/${NEED}`);
      this.resetT = 1.4;
    }
  }

  private catchStanding() {
    if (!this.live || this.penaltyCd > 0 || this.resetT > 0) return;
    this.penaltyCd = 2;
    this.left = Math.max(0, this.left - PENALTY);
    this.game.hud.toast('STANDING BOX!', `-10 s - catch the first falling box`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, FRONT_Z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const near = camD2 <= NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = this.live && near;
    if (!near) return;
    this.lampMat.emissiveIntensity = this.live ? 0.6 + Math.sin(this.game.time * 5) * 0.6 : 0.8;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'palm-north-delivery-tip', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start the delivery tip - ${PAY.petty} dollars a first box`, act: () => this.start(),
        });
        this.setHud(`DELIVERY TIP - ${PAY.petty} dollars a first box`);
      } else this.setHud('');
      return;
    }
    this.penaltyCd -= d;
    this.left -= d;
    if (this.left <= 0) { this.end(); return; }
    this.step(d);
    this.syncBoxes();
    let anyLeft = false;
    for (const c of this.items) if (c.state === 0 || c.state === 1) { anyLeft = true; break; }
    if (!anyLeft && this.resetT <= 0) { this.end(); return; }
    this.game.frameBlips.push(this.blip);
    const first = this.firstFalling();
    if (first >= 0 && onFoot && this.resetT <= 0) {
      const c = this.items[first];
      if ((p.x - CX) ** 2 + (p.z - c.z) ** 2 < CATCH_R * CATCH_R) {
        (this.game as any).interact?.offer({
          id: 'palm-north-delivery-first', x: CX, y: 1, z: c.z, r: CATCH_R, priority: 6,
          label: `Catch the first box! +${PAY.petty} dollars (${this.catches}/${NEED})`, act: () => this.catchFirst(),
        });
      }
    } else if (first < 0 && onFoot && (p.x - CX) ** 2 + (p.z - (FRONT_Z + 1)) ** 2 < CATCH_R * CATCH_R) {
      (this.game as any).interact?.offer({
        id: 'palm-north-delivery-standing', x: CX, y: 1, z: FRONT_Z + 1, r: CATCH_R, priority: 5,
        label: 'Catch a standing box - costs 10 s', act: () => this.catchStanding(),
      });
    }
    this.setHud(`FIRST BOX ${this.catches}/${NEED} - ${Math.ceil(this.left)} s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, lost: this.lost, banked: this.banked, left: Math.max(0, Math.round(this.left)), boxes: this.items.map((c) => c.state) };
  }

  dispose() {
    this.disposed = true;
    this.end();
    this.live = false;
    this.liveGroup.visible = false;
    this.removeCar();
    this.hud?.remove();
    this.ring.remove();
    this.boxes.dispose();
    this.staticGeo?.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    delete (this.game as any).palmNorthDeliveryTip;
  }
}
