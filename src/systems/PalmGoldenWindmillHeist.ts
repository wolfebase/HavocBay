/**
 * S4287 - Palm Golden Windmill Heist. The wrong wind is the key: the vault
 * only cracks while the mill turns AGAINST the wind (blades reversed and
 * fast). On a calm, or while the mill turns with the wind, a crack costs
 * 10 s and +25 heat. Six clean cracks pay PAY.gig and clear 25 heat.
 * Wind is sampled 10 Hz, only while a heist is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 451, CZ = -340.5;
const NEED = 6, RUN = 180, NEAR = 300;
const SAND = 0xe8cf9a, CORAL = 0xff6a5c, TURQ = 0x2fd8c8, DARK = 0x2b3a42, STEEL = 0x8a9aa3, GOLD = 0xffc93f;
const DOOR_Y = 1.35, HUB_Y = 4.7;
const HUB_Z = CZ - 1.9; // hub on the north face, toward the show spot

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class PalmGoldenWindmillHeist implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private cracks = 0;
  private dirty = false;
  private timeLeft = 0;
  private sailAngle = 0;
  private spin = 0.6; // current rad/s, eases toward target
  private against = false;
  private calm = false;
  private windSpeed = 1.5;
  private frontT = 4; // wrong-wind front remaining (s)
  private coolT = 0; // calm/with-wind gap before the next front
  private windAcc = 0;
  private door: THREE.Mesh | null = null;
  private doorOpen = 0;
  private doorHold = 0;
  private sail: THREE.Group | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private car: Vehicle | null = null;
  private guard: CharacterModel | null = null;
  private gx = CX - 4;
  private gz = CZ + 2.5;
  private gYaw = 0;
  private gLeg = 0;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private lastSailAngle = 1e9;
  private lastDoorOpen = 1e9;
  private lastLampHex = 0;

  constructor(private game: Game) {
    (game as any).palmGoldenWindmillHeist = this;
    this.group.name = 'palm-golden-windmill-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnCar();
    this.spawnGuard();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ - 1.8, scale: 3, color: GOLD, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'goldwindmill', name: 'GOLD WINDMILL', glyph: 'W', bg: '#b8860b',
        rows: () => [
          { t: 'Palm Golden Windmill Heist', s: this.live ? `${this.cracks}/${NEED} cracks - ${this.against ? 'WRONG WIND: crack now' : this.calm ? 'CALM: do not crack' : 'with the wind: wait'}` : `${PAY.petty} dollars, 6 clean cracks pay ${PAY.gig} dollars`, c: '#ffc93f' },
          { t: this.live ? 'Heist is live' : 'Start the heist', s: this.live ? 'Crack only while the mill turns against the wind' : 'Rob on the wrong wind, never on the calm', act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // golden windmill tower, north face toward the street / show spot
    part(new THREE.CylinderGeometry(1.8, 2.3, 9, 8), SAND, CX, 4.5, CZ - 3);
    part(new THREE.CylinderGeometry(2.4, 2.4, 0.4, 8), GOLD, CX, 0.2, CZ - 3);
    part(new THREE.ConeGeometry(2.15, 1.3, 8), TURQ, CX, 9.65, CZ - 3);
    part(new THREE.BoxGeometry(0.9, 2.1, 0.2), GOLD, CX - 1.15, 6.6, CZ - 4.85);
    part(new THREE.BoxGeometry(1.1, 1.1, 0.2), DARK, CX + 1.2, 5.9, CZ - 4.9);
    part(new THREE.BoxGeometry(0.35, 3.4, 0.2), CORAL, CX, 3.2, CZ - 4.95);
    // vault housing in front of the tower, door recess on its north face
    part(new THREE.BoxGeometry(4.6, 3.6, 3.0), SAND, CX, 1.8, CZ - 1.5);
    part(new THREE.BoxGeometry(5.0, 0.3, 3.4), CORAL, CX, 3.75, CZ - 1.5);
    part(new THREE.BoxGeometry(5.0, 0.4, 3.4), DARK, CX, 0.2, CZ - 1.5);
    part(new THREE.BoxGeometry(2.6, 2.6, 0.22), GOLD, CX, DOOR_Y, CZ - 3.02);
    part(new THREE.BoxGeometry(2.2, 2.2, 0.28), DARK, CX, DOOR_Y, CZ - 3.1);
    part(new THREE.BoxGeometry(2.9, 0.25, 0.3), STEEL, CX, 2.85, CZ - 3.06);
    part(new THREE.BoxGeometry(0.28, 0.28, 0.9), STEEL, CX, HUB_Y, CZ - 2.45);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // sails: 4 lattice blades in one merged mesh, hub on the north face
    const sparts: THREE.BufferGeometry[] = [];
    const spart = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const gg = g.toNonIndexed();
      if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
      gg.translate(x, y, z);
      sparts.push(tint(gg, hex));
    };
    for (let b = 0; b < 4; b++) {
      const a = (b * Math.PI) / 2;
      for (let s = 0; s < 4; s++) {
        const r = 0.8 + s * 0.72;
        const lx = Math.cos(a) * r, ly = Math.sin(a) * r;
        spart(new THREE.BoxGeometry(0.95 - s * 0.06, 0.18, 0.06), s % 2 ? TURQ : CORAL, lx, ly, 0, 0, a + Math.PI / 2);
      }
      spart(new THREE.BoxGeometry(0.14, 3.4, 0.07), STEEL, Math.cos(a) * 1.7, Math.sin(a) * 1.7, 0, 0, a);
    }
    spart(new THREE.CylinderGeometry(0.4, 0.4, 0.4, 12), GOLD, 0, 0, 0, Math.PI / 2);
    const sgeo = mergeGeometries(sparts, false);
    sparts.forEach((g) => g.dispose());
    if (sgeo) {
      this.myGeos.push(sgeo);
      const sailMesh = new THREE.Mesh(sgeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      sailMesh.castShadow = false;
      this.sail = new THREE.Group();
      this.sail.position.set(CX, HUB_Y, HUB_Z);
      this.sail.add(sailMesh);
      this.group.add(this.sail);
    }
    // vault door: gold-spoked steel wheel, slides up on a clean crack
    const dparts: THREE.BufferGeometry[] = [];
    const dpart = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const gg = g.toNonIndexed();
      if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
      gg.translate(x, y, z);
      dparts.push(tint(gg, hex));
    };
    dpart(new THREE.CylinderGeometry(1.0, 1.0, 0.18, 20), STEEL, 0, 0, 0, Math.PI / 2);
    dpart(new THREE.CylinderGeometry(0.3, 0.3, 0.42, 12), GOLD, 0, 0, 0, Math.PI / 2);
    for (let i = 0; i < 4; i++) dpart(new THREE.BoxGeometry(0.24, 1.85, 0.3), CORAL, 0, 0, 0, 0, 0, (Math.PI / 2) * i);
    const dgeo = mergeGeometries(dparts, false);
    dparts.forEach((g) => g.dispose());
    if (dgeo) {
      this.myGeos.push(dgeo);
      this.door = new THREE.Mesh(dgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
      this.door.castShadow = false;
      this.door.position.set(CX, DOOR_Y, CZ - 3.28);
      this.group.add(this.door);
    }
    // heist lamp: one unique emissive material, gold while against the wind
    const lampGeo = new THREE.SphereGeometry(0.3, 12, 10);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x2a140c, emissive: CORAL, emissiveIntensity: 1.5, roughness: 0.4 });
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 2.3, 2.9, CZ - 3.25);
    lamp.castShadow = false;
    this.group.add(lamp);
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 3.05, text: 'VAULT', color: GOLD });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 2 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 2, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 4.5, z: CZ - 0.5, rotY: 0.2 });
    props.add(this.group, 'barrier', { x: CX + 3.5, z: CZ + 1.5, rotY: 0.15, color: CORAL });
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'coupe' in VEHICLE_SPECS ? 'coupe' : 'van';
    // kerb bay on the street, 6.5 m north of the pavement kit
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 8, 0.9, CZ + 6.5), -Math.PI / 2, TURQ);
    this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private spawnGuard() {
    try {
      this.guard = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      this.guard.applyLook(randomLook('gang', false, () => 0.31));
      this.guard.object.position.set(this.gx, 0, this.gz);
      this.guard.whenReady.then(() => this.guard?.play('idle', 0)).catch(() => {});
      this.group.add(this.guard.object);
    } catch { this.guard = null; }
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'palm golden windmill heist')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to crack the golden vault`);
      return;
    }
    this.live = true; this.cracks = 0; this.dirty = false; this.timeLeft = RUN;
    this.frontT = 4; this.coolT = 0; this.windAcc = 0; // wrong-wind front arrives at once
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-golden-windmill-heist', text: `Wrong-wind vault: ${NEED} clean cracks pay ${PAY.gig} dollars` });
    this.game.hud.toast('GOLDEN WINDMILL', 'Crack only while the mill turns against the wind');
  }

  stop(success = false) {
    if (!this.live) { this.setHud(''); return; }
    this.live = false;
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'palm-golden-windmill-heist', text: success ? `${NEED} clean cracks - +${PAY.gig} dollars` : `Heist ended - ${this.cracks}/${NEED} cracks` });
    this.setHud('');
  }

  private tryCrack() {
    if (!this.live) return;
    if (this.against) {
      this.cracks++;
      this.doorHold = 1.1;
      this.game.hud.toast(`CRACKED ${this.cracks}/${NEED}`, 'Against the wind - clean');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* audio optional */ }
      if (this.cracks >= NEED) {
        const clean = !this.dirty;
        const pay = clean ? PAY.gig : PAY.job;
        this.game.bus.emit('cash', { amount: pay, reason: 'palm golden windmill heist' });
        if (clean && this.game.wanted) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
        this.game.hud.toast('VAULT BANKED', `+${pay} dollars${clean ? ' - clean getaway, -25 heat' : ' - getaway was dirty'}`);
        this.stop(true);
      }
    } else {
      this.dirty = true;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
      this.game.hud.toast(this.calm ? 'CALM CRACK' : 'WITH THE WIND', '-10 s and +25 heat - wait for the wrong wind');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* audio optional */ }
    }
  }

  // 10 Hz, live only: real weather wind + the wrong-wind front cycle.
  private windTick() {
    const w = (this.game as any).weather?.wind;
    const wx = typeof w?.x === 'number' ? w.x : 1.5;
    const wz = typeof w?.z === 'number' ? w.z : 0.8;
    this.windSpeed = Math.hypot(wx, wz);
    this.calm = this.windSpeed < 1.2;
    if (this.frontT > 0) this.frontT -= 0.1;
    else {
      this.coolT -= 0.1;
      if (this.coolT <= 0) { this.frontT = 5 + Math.random() * 2; this.coolT = 5 + Math.random() * 4; }
    }
    this.against = !this.calm && this.frontT > 0;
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
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    // mill always turns; against the wind it reverses and spins fast
    const target = this.live && this.against ? -2.2 : this.live ? 0.7 : 0.45;
    this.spin += (target - this.spin) * Math.min(1, d * 2.5);
    this.sailAngle += this.spin * d;
    if (this.sail && Math.abs(this.sailAngle - this.lastSailAngle) > 0.001) {
      this.lastSailAngle = this.sailAngle;
      this.sail.rotation.z = this.sailAngle;
    }
    if (this.doorHold > 0) this.doorHold -= d;
    const wantOpen = this.doorHold > 0 ? 1 : 0;
    if (this.doorOpen !== wantOpen) {
      this.doorOpen += Math.sign(wantOpen - this.doorOpen) * Math.min(Math.abs(wantOpen - this.doorOpen), 3 * d);
      if (Math.abs(this.doorOpen - this.lastDoorOpen) > 0.001) {
        this.lastDoorOpen = this.doorOpen;
        if (this.door) { this.door.position.y = DOOR_Y + this.doorOpen * 1.5; this.door.rotation.z = this.doorOpen * 0.5; }
      }
    }
    if (this.lampMat) {
      const hex = this.live && this.against ? GOLD : this.live && this.calm ? 0x335577 : CORAL;
      if (hex !== this.lastLampHex) { this.lastLampHex = hex; this.lampMat.emissive.setHex(hex); }
      this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 4) * 0.35;
    }
    if (this.guard && dxc * dxc + dzc * dzc < 14400) this.stepGuard(d);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 6400) this.game.frameBlips.push(this.blip);
    if (!this.live) { this.offerStart(); return; }
    this.windAcc += d;
    if (this.windAcc >= 0.1) { this.windAcc = 0; this.windTick(); }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.cracks}/${NEED} clean cracks`); this.stop(); return; }
    this.offerLive();
  }

  private stepGuard(d: number) {
    const g = this.guard!;
    this.gLeg += d * 2.2;
    const tx = CX - 4 + Math.sin(this.gLeg * 0.45) * 4.5;
    const tz = CZ + 2.5 + Math.cos(this.gLeg * 0.38) * 1.6;
    const dx = tx - this.gx, dz = tz - this.gz;
    const len = Math.hypot(dx, dz);
    if (len > 0.05) {
      const want = Math.atan2(dx, dz);
      const off = Math.atan2(Math.sin(want - this.gYaw), Math.cos(want - this.gYaw));
      this.gYaw += off * Math.min(1, d * 5);
      this.gx += Math.sin(this.gYaw) * Math.min(len, 1.4 * d);
      this.gz += Math.cos(this.gYaw) * Math.min(len, 1.4 * d);
      g.object.position.set(this.gx, 0, this.gz);
      g.object.rotation.y = this.gYaw;
      if (this.game.time % 3 < 0.05) { try { g.play('walk', 0); } catch { /* clip optional */ } }
    }
    try { g.update(d); } catch { /* model still loading */ }
  }

  private offerStart() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.setHud(''); return; }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'palm-golden-windmill-start', x: CX, y: 1, z: CZ - 3, r: 7, priority: 5,
        label: `Crack the golden vault - ${PAY.petty} dollars, ${NEED} clean cracks pay ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`Golden windmill - ${PAY.petty} dollars, ${NEED} clean cracks pay ${PAY.gig} dollars`);
    } else this.setHud('');
  }

  private offerLive() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'palm-golden-windmill-crack', x: CX, y: 1, z: CZ - 3, r: 8, priority: 6,
        label: this.against ? 'Crack the vault - against the wind' : this.calm ? 'Crack the vault - CALM: -10s and +25 heat' : 'Crack the vault - with the wind: -10s and +25 heat',
        act: () => this.tryCrack(),
      });
      this.setHud(`GOLDEN VAULT ${this.cracks}/${NEED} - ${this.against ? 'WRONG WIND - crack now' : this.calm ? 'CALM - wait' : 'WITH THE WIND - wait'} - ${Math.ceil(this.timeLeft)}s`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, cracks: this.cracks, against: this.against, calm: this.calm, windSpeed: Math.round(this.windSpeed * 10) / 10, spin: Math.round(this.spin * 100) / 100, timeLeft: Math.ceil(this.timeLeft), hasCar: !!this.car, hasGuard: !!this.guard };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat?.dispose(); this.lampMat = null;
    this.guard = null;
    delete (this.game as any).palmGoldenWindmillHeist;
  }
}
