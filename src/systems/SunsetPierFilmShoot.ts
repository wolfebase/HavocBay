import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 480, CZ = 340;       // pavement west of street x = 492, ground y 0
const NEAR = 300;
const DURATION = 150;
const GOAL = 6;
const SWEEP = 7;                // seconds per full pier-light sweep
const LIT_HALF = 1.8;           // sweep metres from the star that count as lit
const CAR_X = 485.5;            // kerb bay, 6.5 m west of street x = 492
const CORAL = 0xff6a5a, TEAL = 0x2fd8c8;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetPierFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private shootGroup = new THREE.Group();
  private setMesh: THREE.Mesh | null = null;
  private lightHead: THREE.Mesh | null = null;
  private lightMat = mats.unique({ color: 0x201a08, emissive: 0xffd23f, emissiveIntensity: 1.8, roughness: 0.3 });
  private ring: InstHandle | null = null;
  private spot: InstHandle | null = null;
  private star: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private live = false;
  private disposed = false;
  private elapsed = 0;
  private takes = 0;
  private lit = false;
  private tipped = false;
  private lastSpotZ = 999;
  private lastPulse = 0;
  private blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8 };

  constructor(private game: Game) {
    (game as any).sunsetPierFilmShoot = this;
    this.group.name = 'sunset-pier-film-shoot';
    this.shootGroup.name = 'sunset-pier-shoot-set';
    this.shootGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.shootGroup);
    this.build();
    this.buildStar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  private build() {
    // One merged coral set front: wall, turquoise trim, valance, pier-light rail, take board and steps.
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number) => { parts.push(tint(geo.toNonIndexed(), hex)); };
    add(new THREE.BoxGeometry(0.35, 3.6, 12).translate(477.6, 1.8, CZ), CORAL);
    add(new THREE.BoxGeometry(0.5, 0.35, 12.4).translate(477.6, 3.75, CZ), TEAL);
    add(new THREE.BoxGeometry(0.5, 0.3, 12.4).translate(477.6, 0.15, CZ), 0x8a4a3a);
    for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.45, 0.6, 1.7).translate(477.6, 4.1, CZ - 5 + i * 2), i % 2 ? TEAL : CORAL);
    add(new THREE.BoxGeometry(0.3, 0.3, 12.4).translate(478.2, 4.55, CZ), 0x565e68);          // pier-light rail
    for (const dz of [-5.4, 5.4]) {
      add(new THREE.BoxGeometry(0.25, 4.6, 0.25).translate(478.2, 2.3, CZ + dz), 0x3a3f46);
      add(new THREE.BoxGeometry(0.6, 0.4, 0.6).translate(478.2, 0.2, CZ + dz), 0x2c3036);
    }
    add(new THREE.BoxGeometry(0.2, 1.5, 3.4).translate(477.95, 2.1, CZ + 3.6), 0xf2e6c8);      // take board
    for (let i = 0; i < 3; i++) add(new THREE.BoxGeometry(0.24, 0.28, 3.2).translate(477.95, 1.55 + i * 0.5, CZ + 3.6), i === 1 ? TEAL : 0x2c3036);
    add(new THREE.BoxGeometry(2.4, 0.22, 4.4).translate(479.4, 0.11, CZ), 0xe8dcc0);           // steps out to the street side
    add(new THREE.BoxGeometry(1.4, 0.22, 3.2).translate(479.4, 0.33, CZ), 0xd8c8a4);
    add(new THREE.BoxGeometry(0.7, 0.5, 0.7).translate(478.2, 4.55, CZ - 4), 0x1c1e22);        // rail end weight
    add(new THREE.BoxGeometry(0.7, 0.5, 0.7).translate(478.2, 4.55, CZ + 4), 0x1c1e22);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.setMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
      this.setMesh.castShadow = false; this.setMesh.receiveShadow = true;
      this.setMesh.matrixAutoUpdate = false; this.setMesh.updateMatrix();
      this.shootGroup.add(this.setMesh);
    }
    // The moving pier light: one small head on its own unique emissive material.
    this.lightHead = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.35, 0.55), this.lightMat);
    this.lightHead.castShadow = false;
    this.shootGroup.add(this.lightHead);
    // At rest: only the SHOOT neon and one ring of 3 m.
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: TEAL, owner: this.group });
    props.add(this.group, 'neon', { x: 476.5, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'SHOOT', color: TEAL });
    // Run-only dressing, all on the pavement west of x = 483.
    props.add(this.shootGroup, 'lamp', { x: 482.4, z: CZ + 7.5, color: 0xffd27a });
    props.add(this.shootGroup, 'floodlight', { x: 477, z: CZ + 7.5, color: 0xffe9a0 });
    props.add(this.shootGroup, 'stall', { x: 480, z: CZ + 12, rotY: Math.PI / 2, text: 'PROPS', color: CORAL });
    props.add(this.shootGroup, 'cones', { x: 481, z: CZ + 5.5, rotY: Math.PI / 2, color: 0xff8a3d });
    this.spot = inst.add('disc', { x: CX, y: 0.06, z: CZ, scale: 1.6, color: 0xffd23f, owner: this.shootGroup });
    this.spot.setVisible(false);
  }

  private buildStar() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('beach', true, () => 0.41));
      m.object.position.set(479.4, 0, CZ);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.shootGroup.add(m.object);
      this.star = m;
    } catch { this.star = null; }
  }

  private spawnCar() {
    if (this.car && !(this.car as any).destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CZ + 8), 0, 0xff6a5a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.elapsed = 0;
    this.takes = 0;
    this.tipped = false;
    this.lit = false;
    this.shootGroup.visible = true;
    this.spawnCar();
    this.game.hud.toast('PIER-LIGHT SHOOT', 'Direct only while the light is on the star');
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-pier-film-shoot', text: 'Direct 6 lit takes on the pier light' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.shootGroup.visible = false;
    this.removeCar();
    this.spot?.setVisible(false);
    if (this.star) this.star.object.visible = false;
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private tryStart() {
    if (!charge(this.game, PAY.petty, 'pier film shoot')) {
      this.game.hud.toast('SHOOT COSTS', `${PAY.petty} dollars to get on set`);
      return;
    }
    this.start();
  }

  private direct() {
    if (!this.live || this.disposed) return;
    if (this.lit) {
      this.takes++;
      this.game.hud.toast('LIT TAKE', `${this.takes} of ${GOAL}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.takes >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'pier-light shoot' });
        this.game.hud.toast('WRAP - PIER-LIGHT SHOOT', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-pier-film-shoot' });
        this.stop();
      }
    } else {
      this.elapsed += 10; // a dark direction burns 10 s of the shoot
      this.game.hud.toast('DARK DIRECTION', 'Light is off the star - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const near = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.live) {
      if (this.star) this.star.object.visible = false;
      if (near) (this.game as any).interact?.offer({
        id: 'sunset-pier-film-shoot-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start the shoot - ${PAY.petty} dollars`,
        act: () => this.tryStart(),
      });
      this.setHud(near ? 'Pier-light shoot: tap to get on set' : '');
      return;
    }
    if (this.star) this.star.object.visible = true;
    this.elapsed += dt;
    const left = DURATION - this.elapsed;
    if (left <= 0) {
      this.game.hud.toast('SHOOT OVER', `${this.takes} of ${GOAL} lit takes`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-pier-film-shoot' });
      this.stop();
      return;
    }
    // The pier light sweeps along the rail; the star acts only while it is on her.
    const sweepZ = CZ + Math.sin((this.elapsed * Math.PI * 2) / SWEEP) * 5.5;
    const nowLit = Math.abs(sweepZ - CZ) <= LIT_HALF;
    if (this.lightHead) {
      this.lightHead.position.set(478.2, 4.9, sweepZ);
      this.lightHead.rotation.y = Math.PI / 2;
    }
    if (nowLit !== this.lit) {
      this.lit = nowLit;
      if (this.star) { try { this.star.play(nowLit ? 'dance' : 'idle', 0.15); } catch { /* clip missing */ } }
    }
    // Front lamp pulse on the one unique emissive material.
    const pulse = 1.4 + Math.sin(this.elapsed * 5) * 0.7 + (this.lit ? 0.8 : 0);
    if (Math.abs(pulse - this.lastPulse) > 0.15) {
      this.lastPulse = pulse;
      this.lightMat.emissiveIntensity = pulse;
      this.lightMat.emissive.setHex(this.lit ? 0x2fd8c8 : 0xffd23f);
    }
    const qz = Math.round(sweepZ * 10) / 10;
    if (qz !== this.lastSpotZ) {
      this.lastSpotZ = qz;
      this.spot?.set(479.4, 0.06, qz, 1.6);
      this.spot?.setColor(this.lit ? 0x2fd8c8 : 0xffd23f);
    }
    this.spot?.setVisible(true);
    // A car driven into the set tips the light rig into the lane.
    const v = this.game.player.vehicle;
    if (v && !this.tipped && v.speedKmh > 20 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196) {
      this.tipped = true;
      this.game.wanted.addHeat(25);
      this.game.hud.toast('RIG TIPPED', 'Light rig in the lane - heat up');
      (this.game as any).pedestrians?.scare?.(new THREE.Vector3(CX, 0, CZ), 25);
    }
    if (near) {
      (this.game as any).interact?.offer({
        id: 'sunset-pier-film-shoot-direct', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: this.lit ? `Direct - light on the star (${this.takes}/${GOAL})` : `Direct - dark (${this.takes}/${GOAL})`,
        act: () => this.direct(),
      });
      this.setHud(`PIER LIGHT ${this.takes}/${GOAL} - ${this.lit ? 'LIGHT ON THE STAR - DIRECT' : 'light off the star - wait'} - ${Math.ceil(left)}s`);
    } else this.setHud('');
    if (this.star && dx * dx + dz * dz < 120 * 120) this.star.update(dt);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, lit: this.lit, takes: this.takes, tipped: this.tipped, left: this.live ? Math.max(0, Math.ceil(DURATION - this.elapsed)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.hud?.remove();
    this.ring?.remove();
    this.spot?.remove();
    this.setMesh?.geometry.dispose();
    this.lightHead?.geometry.dispose();
    this.lightMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sunsetPierFilmShoot;
  }
}
