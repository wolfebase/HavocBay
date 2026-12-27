/**
 * S4267 - Palm Windmill Vault, sail rebuild. The sail is the gate: the vault
 * door only opens while a windmill sail sweeps across it, so time the sail,
 * never a key. One offer starts a 150-second vault for PAY.petty; tapping to
 * open while the sail sweeps the door counts, a closed-door tap costs 10 s
 * and 10 heat. Six clean opens pay PAY.job.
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

const CX = 396, CZ = -316;
const NEED = 6, RUN = 150, NEAR = 300;
const SAIL_SPEED = 1.1; // rad/s: a full sweep every ~5.7 s, window ~0.9 s
const SWEEP_HALF = 0.5; // radians either side of blade-down: sail covers door
const SAND = 0xe8cf9a, CORAL = 0xff6a5c, TURQ = 0x2fd8c8, DARK = 0x2b3a42, STEEL = 0x8a9aa3;
const DOOR_Y = 1.35, HUB_Y = 4.7, HUB_Z = CZ + 4.15;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class PalmWindmillVault implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private opens = 0;
  private timeLeft = 0;
  private sailAngle = 0;
  private sweeping = false;
  private lastSweep: boolean | null = null;
  private door: THREE.Mesh | null = null;
  private doorOpen = 0; // 0 shut, 1 slid up
  private doorHold = 0; // seconds the door stays up after a clean open
  private sail: THREE.Group | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private car: Vehicle | null = null;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private lastSailAngle = 1e9;
  private lastDoorOpen = 1e9;

  constructor(private game: Game) {
    (game as any).palmWindmillVault = this;
    this.group.name = 'palm-windmill-vault';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.spawnCar();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ + 3.9, scale: 3, color: CORAL, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'windmillvault', name: 'WINDMILL VAULT', glyph: 'V', bg: '#c0392b',
        rows: () => [
          { t: 'Palm Stucco Windmill Vault', s: this.live ? `${this.opens}/${NEED} opens - ${this.sweeping ? 'SAIL ON THE DOOR' : 'sail clear'}` : `${PAY.petty} dollars, 6 clean opens pay ${PAY.job} dollars`, c: '#ff6a5c' },
          { t: this.live ? 'Vault is live' : 'Start a vault', s: this.live ? 'Tap only while the sail sweeps the door' : 'The sail is the gate - no key', act: () => { if (!this.live) this.start(); } },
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
    // stucco windmill front, facing south (+z) toward the show spot
    part(new THREE.CylinderGeometry(1.8, 2.3, 9, 8), SAND, CX, 4.5, CZ);
    part(new THREE.CylinderGeometry(2.4, 2.4, 0.4, 8), CORAL, CX, 0.2, CZ);
    part(new THREE.ConeGeometry(2.15, 1.3, 8), TURQ, CX, 9.65, CZ);
    part(new THREE.BoxGeometry(0.9, 2.1, 0.2), TURQ, CX - 1.15, 6.6, CZ + 1.85);
    part(new THREE.BoxGeometry(1.1, 1.1, 0.2), DARK, CX + 1.2, 5.9, CZ + 1.9);
    part(new THREE.BoxGeometry(0.35, 3.4, 0.2), CORAL, CX, 3.2, CZ + 2.05);
    // vault housing in front of the tower, door recess on its south face
    part(new THREE.BoxGeometry(4.6, 3.6, 3.0), SAND, CX, 1.8, CZ + 2.2);
    part(new THREE.BoxGeometry(5.0, 0.3, 3.4), CORAL, CX, 3.75, CZ + 2.2);
    part(new THREE.BoxGeometry(5.0, 0.4, 3.4), DARK, CX, 0.2, CZ + 2.2);
    part(new THREE.BoxGeometry(2.6, 2.6, 0.22), CORAL, CX, DOOR_Y, CZ + 3.72);
    part(new THREE.BoxGeometry(2.2, 2.2, 0.28), DARK, CX, DOOR_Y, CZ + 3.8);
    part(new THREE.BoxGeometry(2.9, 0.25, 0.3), STEEL, CX, 2.85, CZ + 3.78);
    // sail hub strut from the front face
    part(new THREE.BoxGeometry(0.28, 0.28, 0.9), STEEL, CX, HUB_Y, CZ + 3.85);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // one sweeping sail: two lattice blades in one merged mesh, tip reaches the door
    const sparts: THREE.BufferGeometry[] = [];
    const spart = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const gg = g.toNonIndexed();
      if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
      gg.translate(x, y, z);
      sparts.push(tint(gg, hex));
    };
    for (let b = 0; b < 2; b++) {
      const flip = b === 0 ? 0 : Math.PI;
      const dir = b === 0 ? 1 : -1;
      spart(new THREE.BoxGeometry(0.16, 3.3, 0.08), STEEL, 0, dir * 1.75, 0, 0, 0, flip);
      for (let s = 0; s < 4; s++) spart(new THREE.BoxGeometry(0.95 - s * 0.08, 0.2, 0.06), s % 2 ? TURQ : CORAL, 0.35, dir * (0.7 + s * 0.75), 0, 0, 0, flip);
      spart(new THREE.BoxGeometry(0.12, 3.3, 0.06), DARK, 0.72, dir * 1.75, 0, 0, 0, flip);
    }
    spart(new THREE.CylinderGeometry(0.4, 0.4, 0.4, 12), CORAL, 0, 0, 0, Math.PI / 2);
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
    // vault door: spoked steel wheel on the recess, slides up on a clean open
    const dparts: THREE.BufferGeometry[] = [];
    const dpart = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const gg = g.toNonIndexed();
      if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
      gg.translate(x, y, z);
      dparts.push(tint(gg, hex));
    };
    dpart(new THREE.CylinderGeometry(1.0, 1.0, 0.18, 20), STEEL, 0, 0, 0, Math.PI / 2);
    dpart(new THREE.CylinderGeometry(0.3, 0.3, 0.42, 12), CORAL, 0, 0, 0, Math.PI / 2);
    for (let i = 0; i < 4; i++) dpart(new THREE.BoxGeometry(0.24, 1.85, 0.3), DARK, 0, 0, 0, 0, 0, (Math.PI / 2) * i);
    const dgeo = mergeGeometries(dparts, false);
    dparts.forEach((g) => g.dispose());
    if (dgeo) {
      this.myGeos.push(dgeo);
      this.door = new THREE.Mesh(dgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
      this.door.castShadow = false;
      this.door.position.set(CX, DOOR_Y, CZ + 3.98);
      this.group.add(this.door);
    }
    // front lamp: one unique emissive material, pulses and changes with the sweep
    const lampGeo = new THREE.SphereGeometry(0.3, 12, 10);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x2a140c, emissive: CORAL, emissiveIntensity: 1.5, roughness: 0.4 });
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 2.3, 2.9, CZ + 3.95);
    lamp.castShadow = false;
    this.group.add(lamp);
    props.add(this.group, 'neon', { x: CX, y: 6.9, z: CZ + 2.15, text: 'VAULT', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 6, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX + 4.5, z: CZ + 4.5, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 4.5, z: CZ + 4, rotY: 0.2 });
    props.add(this.group, 'barrier', { x: CX + 3, z: CZ + 7.5, rotY: 0.15, color: CORAL });
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'coupe' in VEHICLE_SPECS ? 'coupe' : 'van';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 7, 0.9, CZ + 7), -Math.PI / 2, TURQ);
    this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'palm windmill vault')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to crack the vault`);
      return;
    }
    this.live = true; this.opens = 0; this.timeLeft = RUN; this.doorHold = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-windmill-vault', text: `Sail vault: ${NEED} clean opens pay ${PAY.job} dollars` });
    this.game.hud.toast('SAIL VAULT', 'Tap to open only while a sail sweeps the door');
  }

  stop(success = false) {
    if (!this.live) { this.setHud(''); return; }
    this.live = false;
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'palm-windmill-vault', text: success ? `${NEED} clean opens - +${PAY.job} dollars` : `Vault ended - ${this.opens}/${NEED} opens` });
    this.setHud('');
  }

  private tryOpen() {
    if (!this.live) return;
    if (this.sweeping) {
      this.opens++;
      this.doorHold = 1.1;
      this.game.hud.toast(`DOOR OPEN ${this.opens}/${NEED}`, 'Sail on the door - clean');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* audio optional */ }
      if (this.opens >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm windmill vault - 6 clean opens' });
        this.game.hud.toast('VAULT BANKED', `+${PAY.job} dollars`);
        this.stop(true);
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      this.game.hud.toast('DOOR SHUT', '-10 s and +10 heat - wait for the sail');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* audio optional */ }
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
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    // sail turns always, even at rest; sweeping = blade points down over the door
    this.sailAngle += SAIL_SPEED * d;
    const off = Math.atan2(Math.sin(this.sailAngle - Math.PI), Math.cos(this.sailAngle - Math.PI));
    this.sweeping = Math.abs(off) < SWEEP_HALF;
    if (this.sweeping !== this.lastSweep) {
      this.lastSweep = this.sweeping;
      if (this.lampMat) this.lampMat.emissive.setHex(this.sweeping ? TURQ : CORAL);
    }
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
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 4) * 0.35;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 6400) this.game.frameBlips.push(this.blip);
    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.opens}/${NEED} clean opens`); this.stop(); }
      else this.offerLive();
    } else {
      this.offerStart();
    }
  }

  private offerStart() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.setHud(''); return; }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'palm-windmill-vault-start', x: CX, y: 1, z: CZ + 3.9, r: 7, priority: 5,
        label: `Open the sail vault - ${PAY.petty} dollars, ${NEED} clean opens pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(`Sail vault - ${PAY.petty} dollars, ${NEED} clean opens pay ${PAY.job} dollars`);
    } else this.setHud('');
  }

  private offerLive() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'palm-windmill-vault-open', x: CX, y: 1, z: CZ + 3.9, r: 8, priority: 6,
        label: this.sweeping ? 'Open the vault door - sail on the door' : 'Open the vault door - sail clear: -10s and +10 heat',
        act: () => this.tryOpen(),
      });
      this.setHud(`VAULT ${this.opens}/${NEED} - ${this.sweeping ? 'SAIL ON THE DOOR - tap to open' : 'SAIL CLEAR - wait'} - ${Math.ceil(this.timeLeft)}s`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, opens: this.opens, sweeping: this.sweeping, timeLeft: Math.ceil(this.timeLeft), hasCar: !!this.car };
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
    delete (this.game as any).palmWindmillVault;
  }
}
