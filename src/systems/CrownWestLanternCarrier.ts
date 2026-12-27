/**
 * S4251 - Crown West: the lantern only hands over while the carrier faces the kerb.
 * The face is the handover: step into his sight when he turns south to the kerb
 * (street z = -492) and take; a back-turned take costs 10 s. 6 clean handovers
 * pay PAY.job. Auto-starts every 6 real minutes at 17:00-23:00, lasts 60-90 s.
 * Props stay on the pavement at (-124, -480); the parked car sits in the kerb bay.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -124, CZ = -480;
const NEAR = 300;
const NEED = 6;
const TAKE_R = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 360;
const KERB_YAW = Math.PI; // carrier forward is +Z, so the kerb (street z = -492) is yaw PI
const CYCLE = 6, FACE_TIME = 3.4; // seconds facing the kerb per cycle, then he turns away
const _p = new THREE.Vector3();

export class CrownWestLanternCarrier implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private car: Vehicle | null = null;
  private carrier: CharacterModel | null = null;
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x2a2a22, emissive: 0xffd23f, emissiveIntensity: 0.4 });
  private railGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private nextStartIn = FIRST_DELAY;
  private tickAcc = 0;
  private takeCd = 0;
  private taken = 0;
  private yaw = 0; // starts back-turned (north), first turn comes quickly
  private facingKerb = false; // refreshed at 10 Hz, only while live
  private inSight = false;

  constructor(private game: Game) {
    (game as any).crownWestLanternCarrier = this;
    this.group.name = 'crown-west-lantern-carrier';
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: CX - 7, y: 4.2, z: CZ + 3, text: 'LANTERN', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX + 7, z: CZ + 3, text: 'LANTERNS', color: 0x1f8a4a });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ - 1, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX + 4, z: CZ + 3, rotY: Math.PI });

    this.buildRail();
    this.buildHandoverLamp();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ - 1.2, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.spawnCarrier();

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }
  start() { if (!this.live && !this.disposed) this.startHandover(); }
  stop() { if (this.live) this.endHandover(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }

  // One merged mesh: Crown Heights stone rail + green backing + gold lanterns on top.
  private buildRail() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(5.4, 0.16, 0.5), 0x9a8f7a, CX, 0.55, CZ - 1.2));
    parts.push(this.part(new THREE.BoxGeometry(5.4, 0.5, 0.12), 0x1f8a4a, CX, 0.85, CZ - 1.2));
    for (let i = 0; i < 5; i++) parts.push(this.part(new THREE.BoxGeometry(0.18, 0.55, 0.18), 0x6e6252, CX - 2.3 + i * 1.15, 0.28, CZ - 1.2));
    for (let i = 0; i < 3; i++) {
      const lx = CX - 1.8 + i * 1.8;
      parts.push(this.part(new THREE.BoxGeometry(0.42, 0.55, 0.42), 0xffd23f, lx, 1.35, CZ - 1.2));
      parts.push(this.part(new THREE.BoxGeometry(0.5, 0.1, 0.5), 0x1f8a4a, lx, 1.66, CZ - 1.2));
      parts.push(this.part(new THREE.BoxGeometry(0.14, 0.14, 0.14), 0xfff2b0, lx, 1.35, CZ - 1.2 + 0.22));
    }
    parts.push(this.part(new THREE.BoxGeometry(0.1, 0.4, 0.1), 0xffd23f, CX - 2.6, 1.0, CZ - 1.2 + 0.31));
    parts.push(this.part(new THREE.BoxGeometry(0.1, 0.4, 0.1), 0xffd23f, CX + 2.6, 1.0, CZ - 1.2 + 0.31));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.railGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  // One unique emissive handover lamp on a short pole, kerb side of the rail.
  private buildHandoverLamp() {
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8);
    const headGeo = new THREE.BoxGeometry(0.7, 0.28, 0.3);
    this.myGeos.push(poleGeo, headGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x3a3a3a, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(CX + 3.2, 1.3, CZ - 1.2);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX + 3.2, 2.72, CZ - 1.2);
    head.rotation.y = Math.PI / 2;
    this.group.add(pole, head);
  }

  private spawnCarrier() {
    if (this.carrier) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX, 0, CZ + 1.2);
      m.object.rotation.y = 0;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.carrier = m;
    } catch { this.carrier = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private startHandover() {
    this.clearCar();
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      // Kerb bay: 6.5 m north of the street centre line, parallel to the street.
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 5, 0.9, -485.5), Math.PI / 2, 0x1f8a4a);
      this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.live = true;
    this.tLeft = 60 + Math.random() * 30;
    this.taken = 0; this.takeCd = 0; this.tickAcc = 0;
    this.facingKerb = false; this.inSight = false;
    this.game.hud.toast('LANTERN CARRIER!', 'Take only while he faces the kerb');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private endHandover(banked: boolean) {
    const was = this.live;
    this.live = false;
    this.facingKerb = false; this.inSight = false;
    this.clearCar();
    this.ring.setColor(0xffd23f);
    this.nextStartIn = REPEAT_DELAY;
    if (was && !this.disposed) {
      this.game.hud.toast(banked ? 'HANDOVER BANKED!' : 'HANDOVER OVER', banked ? `6 clean takes - +${PAY.job} dollars` : `${this.taken}/${NEED} clean takes`);
    }
    this.setHud('');
  }

  // 10 Hz while live: is the carrier facing the kerb and is the player in his sight?
  private tickFace() {
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - (CZ + 1.2);
    const dist2 = dx * dx + dz * dz;
    this.facingKerb = Math.abs(Math.atan2(Math.sin(this.yaw - KERB_YAW), Math.cos(this.yaw - KERB_YAW))) < 0.45;
    if (!this.facingKerb || dist2 > 64) { this.inSight = false; return; }
    const inv = 1 / Math.max(0.001, Math.sqrt(dist2));
    this.inSight = Math.sin(this.yaw) * dx * inv + Math.cos(this.yaw) * dz * inv > 0.45;
    this.ring.setColor(this.inSight ? 0x3cdc5a : this.facingKerb ? 0xffd23f : 0x888888);
  }

  private take() {
    if (!this.live || this.takeCd > 0) return;
    this.takeCd = 1.2;
    if (this.facingKerb && this.inSight) {
      this.taken++;
      this.game.hud.toast('LANTERN TAKEN!', `${this.taken}/${NEED} clean - facing the kerb`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
      if (this.taken >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lantern handover banked' });
        this.game.hud.toast('HANDOVER BANKED!', `6 clean takes - +${PAY.job} dollars`);
        this.endHandover(true);
      }
      return;
    }
    this.tLeft = Math.max(0, this.tLeft - 10);
    this.game.hud.toast('BACK TURNED!', 'He is not facing the kerb - 10 s off');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
    if (this.tLeft <= 0) this.endHandover(false);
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
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (this.carrier && camD2 < 120 * 120) this.carrier.update(d);

    // He turns to the kerb and back on a steady cycle, live or idle - the face is the signal.
    const want = (this.game.time % CYCLE) < FACE_TIME ? KERB_YAW : 0;
    const off = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
    this.yaw += off * Math.min(1, d * 3.2);
    if (this.carrier) this.carrier.object.rotation.y = this.yaw;

    this.lampMat.emissiveIntensity = this.inSight ? 1.8 + Math.sin(this.game.time * 9) * 0.5 : this.live ? 0.9 : 0.35;
    this.lampMat.emissive.setHex(this.inSight ? 0x22ff66 : 0xffd23f);
    if (!this.live) {
      this.nextStartIn -= d;
      const hour = this.game.gfx.timeOfDay;
      if (this.nextStartIn <= 0 && !this.game.dead && hour >= 17 && hour < 23) this.startHandover();
      else if (this.nextStartIn <= 0) this.nextStartIn = 30; // wait for opening hours
      else this.setHud('');
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.takeCd = Math.max(0, this.takeCd - d);
    if (this.tLeft <= 0) { this.endHandover(false); return; }

    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tickFace(); }

    const you = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.takeCd <= 0
      && (you.x - CX) ** 2 + (you.z - CZ) ** 2 < TAKE_R * TAKE_R) {
      (this.game as any).interact?.offer({
        id: 'crown-west-lantern-carrier', x: CX, y: 1, z: CZ - 1.2, r: TAKE_R, priority: 8,
        label: this.inSight ? `Take the lantern - facing the kerb!` : 'Take the lantern - wait for his turn (-10 s)',
        act: () => this.take(),
      });
    }
    this.setHud(this.inSight
      ? `LANTERN ${this.taken}/${NEED} - take now! - ${Math.ceil(this.tLeft)} s`
      : `LANTERN ${this.taken}/${NEED} - ${Math.ceil(this.tLeft)} s - wait for the turn`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      facingKerb: this.facingKerb, inSight: this.inSight, taken: this.taken,
      timeLeft: Math.max(0, Math.ceil(this.tLeft)), hasCar: !!this.car,
      nextStartIn: this.live ? 0 : Math.max(0, Math.ceil(this.nextStartIn)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    if (this.carrier) { this.group.remove(this.carrier.object); this.carrier = null; }
    this.ring.remove();
    this.railGeo?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownWestLanternCarrier;
  }
}
