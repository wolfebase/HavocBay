/**
 * S4061 Rust Docks Delivery Gone Wrong - a parcel only flies while the scooter is still skidding.
 * Pavement west of street x = -328 at (-340, -228), ground y 0. At rest only a SPILL
 * neon and one small ring. While a spill is live a courier's scooter skids along the
 * pavement, throwing parcels into the air; the player taps the one offer to catch a
 * parcel, but only while the scooter is still skidding. A catch on a stopped scooter
 * costs 10 s. 6 clean catches pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -340, CZ = -228;
const NEAR = 300;
const NEED = 6, PENALTY_S = 10, JOIN_R = 8;
const AUTO_FIRST = 45, AUTO_EVERY = 360;
const SKID_DUR = 4.2, STOP_DUR = 2.0, LAUNCH_EVERY = 0.7;
const Z_MIN = CZ - 12, Z_MAX = CZ + 12;

interface Parcel { x: number; y: number; z: number; vx: number; vy: number; vz: number; state: 0 | 1 | 2; }

export class DocksDeliveryGoneWrong implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private parcels!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a2a', size: 9 };
  private active = false;
  private disposed = false;
  private farHidden = false;
  private ringScale = 2.5;
  private ringShown = true;
  private scooter!: THREE.Mesh;
  private lampMat!: THREE.MeshStandardMaterial;
  private courier: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private scootX = CX;
  private scootZ = Z_MIN;
  private scootDir = 1;
  private skidding = false;
  private phaseT = 0;
  private tickAcc = 0;
  private launchAcc = 0;
  private left = 0;
  private catches = 0;
  private joined = false;
  private penaltyT = 0;
  private nextAuto = 0;
  private list: Parcel[] = [];
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _s = new THREE.Vector3();
  private _p = new THREE.Vector3();
  private onDeath = () => { if (!this.disposed) this.stop(); };

  constructor(private game: Game) {
    (game as any).docksDeliveryGoneWrong = this;
    this.nextAuto = game.time + AUTO_FIRST;
    this.group.name = 'docks-delivery-gone-wrong';
    this.runGroup.name = 'docks-delivery-gone-wrong-live';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildScooter();
    this.buildLamp();
    this.buildCourier();
    props.add(this.group, 'neon', { x: CX + 2, y: 4.2, z: CZ - 5.6, rotY: Math.PI / 2, text: 'SPILL', color: 0xff9a2a });
    props.add(this.runGroup, 'lamp', { x: CX - 3.5, z: CZ - 9, color: 0xff9a2a });
    props.add(this.runGroup, 'floodlight', { x: CX - 3.5, z: CZ + 9, rotY: Math.PI, color: 0xff9a2a });
    props.add(this.runGroup, 'cones', { x: CX + 2.5, z: CZ + 11, rotY: Math.PI / 2, color: 0xff8a2a });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff9a2a, owner: this.group });
    this.parcels = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.4, 0.55), color: 0xd8b25a });
    this.parcels.visible = false;
    for (let i = 0; i < 6; i++) { this.list.push({ x: CX, y: -5, z: CZ, vx: 0, vy: 0, vz: 0, state: 0 }); this.placeParcel(i); }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    let flying = 0; for (const p of this.list) if (p.state === 1) flying++;
    return { active: this.active, visible: this.group.visible, skidding: this.skidding, catches: this.catches, need: NEED, flying, left: Math.ceil(this.left), hoursOpen: this.hoursOpen() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 20; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setRingScale(s: number) {
    if (Math.abs(s - this.ringScale) < 0.01) return;
    this.ringScale = s; this.ring.set(CX, 0.05, CZ, s);
  }

  private buildScooter() {
    const parts: THREE.BufferGeometry[] = [];
    const P = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const t = g.toNonIndexed();
      if (rx) t.rotateX(rx); if (ry) t.rotateY(ry); if (rz) t.rotateZ(rz);
      t.translate(x, y, z);
      const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(t);
    };
    P(new THREE.BoxGeometry(0.5, 0.22, 1.9), 0xc22a1a, 0, 0.45, 0); // body
    P(new THREE.BoxGeometry(0.42, 0.1, 0.9), 0x8a1a12, 0, 0.68, -0.35); // deck
    P(new THREE.BoxGeometry(0.08, 0.85, 0.08), 0x3a3f46, 0, 0.9, 0.85); // fork post
    P(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 8), 0x3a3f46, 0, 1.35, 0.85, 0, 0, Math.PI / 2); // handlebar
    P(new THREE.BoxGeometry(0.34, 0.12, 0.3), 0x1c1c20, 0, 1.42, 0.85); // headlamp block
    P(new THREE.CylinderGeometry(0.3, 0.3, 0.12, 18), 0x1c1c20, 0, 0.3, 0.95, Math.PI / 2, 0, 0); // front wheel
    P(new THREE.CylinderGeometry(0.28, 0.28, 0.12, 18), 0x1c1c20, 0, 0.28, -0.85, Math.PI / 2, 0, 0); // rear wheel
    P(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0x3a3f46, 0, 0.85, -0.8); // rear post
    P(new THREE.BoxGeometry(0.34, 0.12, 0.3), 0x22262c, 0, 1.12, -0.8); // seat
    P(new THREE.BoxGeometry(0.06, 0.05, 1.5), 0xd8b25a, 0.3, 0.95, 0); // parcel rail, right
    P(new THREE.BoxGeometry(0.06, 0.05, 1.5), 0xd8b25a, -0.3, 0.95, 0); // parcel rail, left
    P(new THREE.BoxGeometry(0.66, 0.05, 0.06), 0xd8b25a, 0, 0.95, 0.72); // rail crossbar
    P(new THREE.BoxGeometry(0.66, 0.05, 0.06), 0xd8b25a, 0, 0.95, -0.72); // rail crossbar
    P(new THREE.BoxGeometry(0.66, 0.06, 1.5), 0x8a6a30, 0, 1.02, 0); // parcel rack bed
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.scooter = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    this.scooter.castShadow = false; this.scooter.receiveShadow = true;
    this.scooter.position.set(this.scootX, 0, this.scootZ);
    this.runGroup.add(this.scooter);
  }

  private buildLamp() {
    const poleGeo = new THREE.CylinderGeometry(0.05, 0.06, 2.4, 8);
    this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x2a2d33, roughness: 0.6, metalness: 0.5 }));
    pole.position.set(CX + 1.5, 1.2, CZ);
    this.lampMat = mats.unique({ color: 0x442200, emissive: 0xff9a2a, emissiveIntensity: 0.7, roughness: 0.4 });
    const headGeo = new THREE.BoxGeometry(0.42, 0.3, 0.42);
    this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX + 1.5, 2.5, CZ);
    this.runGroup.add(pole, head);
  }

  private buildCourier() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.61));
      m.object.position.set(CX - 3.5, 0, CZ);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
      this.courier = m;
      this.runGroup.add(m.object);
    } catch { this.courier = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = 60 + Math.random() * 30;
    this.catches = 0; this.joined = false; this.penaltyT = 0;
    this.scootX = CX; this.scootZ = Z_MIN; this.scootDir = 1;
    this.skidding = true; this.phaseT = 0; this.tickAcc = 0; this.launchAcc = 0;
    for (let i = 0; i < this.list.length; i++) { this.list[i].state = 0; this.list[i].y = -5; this.placeParcel(i); }
    this.runGroup.visible = true;
    this.parcels.visible = true;
    if (this.scooter) this.scooter.position.set(this.scootX, 0, this.scootZ);
    this.setRingScale(2.9);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-delivery-gone-wrong', text: 'Catch parcels on the skid' });
    this.game.hud.toast('SPILL!', `Catch ${NEED} parcels on the skid - ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.end(false); }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 3.5, 0.9, CZ - 10), Math.PI / 2, 0x2a6fd8);
      if (this.car) (this.car as any).input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
  }

  private end(paid: boolean) {
    if (!this.active) return;
    this.active = false; this.skidding = false; this.penaltyT = 0; this.joined = false; this.catches = 0;
    this.runGroup.visible = false;
    this.parcels.visible = false;
    for (let i = 0; i < this.list.length; i++) { this.list[i].state = 0; this.list[i].y = -5; this.placeParcel(i); }
    this.setRingScale(2.5);
    this.removeCar();
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'docks-delivery-gone-wrong', text: paid ? 'Six clean catches' : 'Spill over' });
  }

  /** One 10 Hz skid check: phase flips and parcel launches happen only here. */
  private skidTick() {
    this.phaseT += 0.1;
    if (this.skidding && this.phaseT >= SKID_DUR) {
      this.skidding = false; this.phaseT = 0; this.setRingScale(2.5);
      this.game.hud.toast('SCOOTER STOPPED', 'Parcels only fly on the skid');
    } else if (!this.skidding && this.phaseT >= STOP_DUR) {
      this.skidding = true; this.phaseT = 0; this.launchAcc = 0; this.setRingScale(2.9);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.scootX, 1, this.scootZ) }); } catch { /* optional */ }
    }
    if (!this.skidding) return;
    this.launchAcc += 0.1;
    if (this.launchAcc >= LAUNCH_EVERY) {
      this.launchAcc = 0;
      for (const p of this.list) if (p.state === 0) { this.launch(p); break; }
    }
  }

  private launch(p: Parcel) {
    p.state = 1;
    p.x = this.scootX; p.y = 1.15; p.z = this.scootZ;
    p.vx = (Math.random() < 0.5 ? -1 : 1) * (1.6 + Math.random() * 1.4);
    p.vy = 3.1 + Math.random() * 0.8;
    p.vz = this.scootDir * 4.2 + (Math.random() - 0.5) * 1.6;
  }

  private placeParcel(i: number) {
    const p = this.list[i];
    this._q.setFromEuler(this._e.set(0, p.state === 2 ? i * 0.7 : 0.4 + i * 0.3, 0.2));
    this._m.compose(this._p.set(p.x, p.y, p.z), this._q, this._s.set(1, 1, 1));
    this.parcels.setMatrixAt(i, this._m);
  }

  private catchParcel() {
    if (!this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (this.penaltyT > 0) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('ON THE PAVEMENT', `Catch ${NEED} parcels while the scooter skids`);
      return;
    }
    if (!this.skidding) {
      this.penaltyT = PENALTY_S;
      this.game.hud.toast('SCOOTER STOPPED', `${PENALTY_S} s off the pavement - wait for the skid`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* optional */ }
      return;
    }
    let best = -1, bestD = 1e9;
    for (let i = 0; i < this.list.length; i++) {
      if (this.list[i].state !== 1) continue;
      const d = (this.list[i].x - CX) ** 2 + (this.list[i].z - CZ) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { this.game.hud.toast('NO PARCEL AIRBORNE', 'Wait for the next throw on the skid'); return; }
    const p = this.list[best];
    p.state = 0; p.y = -5; this.placeParcel(best);
    this.catches++;
    this.game.hud.toast('CLEAN CATCH', `${this.catches}/${NEED} on the skid`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(p.x, 1, p.z) }); } catch { /* optional */ }
    if (this.catches >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'docks delivery six clean catches' });
      this.game.hud.toast('SPILL SAVED', `+${PAY.job} dollars - ${NEED} clean catches`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      this.end(true);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.active && this.hoursOpen() && this.game.time >= this.nextAuto) this.start();
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (camD2 > NEAR * NEAR) {
      if (!this.farHidden) { this.farHidden = true; this.group.visible = false; }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    if (!this.active) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    this.left -= d;
    if (this.left <= 0) { this.end(false); return; }
    if (this.penaltyT > 0) this.penaltyT -= d;
    this.game.frameBlips.push(this.blip);

    this.tickAcc += d;
    while (this.tickAcc >= 0.1) { this.tickAcc -= 0.1; this.skidTick(); }

    if (this.skidding) {
      this.scootZ += this.scootDir * 4.2 * d;
      if (this.scootZ > Z_MAX) { this.scootZ = Z_MAX; this.scootDir = -1; }
      else if (this.scootZ < Z_MIN) { this.scootZ = Z_MIN; this.scootDir = 1; }
      this.scootX = CX + Math.sin(this.game.time * 3.1) * 0.6;
      if (this.scooter) {
        this.scooter.position.set(this.scootX, Math.abs(Math.sin(this.game.time * 11)) * 0.03, this.scootZ);
        this.scooter.rotation.set(Math.sin(this.game.time * 7) * 0.04, this.scootDir > 0 ? Math.sin(this.game.time * 5) * 0.18 : Math.PI + Math.sin(this.game.time * 5) * 0.18, 0);
      }
      this.lampMat.emissiveIntensity = 1.6 + Math.sin(this.game.time * 12) * 0.6;
    } else {
      this.lampMat.emissiveIntensity = 0.7;
      if (this.scooter) { this.scooter.position.set(this.scootX, 0, this.scootZ); this.scooter.rotation.set(0, this.scootDir > 0 ? 0 : Math.PI, 0); }
    }
    for (let i = 0; i < this.list.length; i++) {
      const q = this.list[i];
      if (q.state !== 1) continue;
      q.vy -= 9.8 * d;
      q.x += q.vx * d; q.y += q.vy * d; q.z += q.vz * d;
      if (q.x < CX - 6) q.x = CX - 6; else if (q.x > CX + 6) q.x = CX + 6;
      if (q.z < CZ - 14) q.z = CZ - 14; else if (q.z > CZ + 14) q.z = CZ + 14;
      if (q.y <= 0.35) { q.y = 0.3; q.state = 2; }
      this.placeParcel(i);
    }
    if (camD2 < 120 * 120 && this.courier) { try { this.courier.update(d); } catch { /* loading */ } }

    const near = Math.hypot(p.x - CX, p.z - CZ) < JOIN_R;
    if (this.penaltyT > 0) this.setHud(`STOPPED SCOOTER - ${Math.ceil(this.penaltyT)} s off the pavement`);
    else if (near) this.setHud(this.skidding ? `SKID! Catch a parcel - ${this.catches}/${NEED}` : `Scooter stopped - ${this.catches}/${NEED}, wait for the skid`);
    else this.setHud('');
    if (near && !this.game.player.vehicle && this.penaltyT <= 0) {
      (this.game as any).interact?.offer({
        id: 'docks-delivery-catch', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 8,
        label: !this.joined ? `Join the spill - ${NEED} clean catches pay ${PAY.job} dollars` : this.skidding ? `CATCH PARCEL - ${this.catches}/${NEED}` : `Catch only on the skid - ${this.catches}/${NEED}`,
        act: () => this.catchParcel(),
      });
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.removeCar();
    if (this.courier) { this.runGroup.remove(this.courier.object); this.courier = null; }
    this.game.gfx.scene.remove(this.group);
    this.parcels.dispose();
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.lampMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).docksDeliveryGoneWrong;
  }
}
