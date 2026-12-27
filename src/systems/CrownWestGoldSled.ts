/**
 * S4253 - Crown West Gold Sled: the shake is the flight.
 * A gold sled only flies while the chute shakes its load loose, so
 * you launch on the shake and never on the slide. Pavement south of
 * street z = -246 at (-340, -256), ground y 0, lanes stay free.
 * 6 clean flights pay PAY.job. Auto-starts every 6 real minutes
 * at 10:00-20:00, lasts 60-90 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -340, CZ = -256;
const NEAR = 300, GOAL = 6, CYCLE = 12, SHAKE_LEN = 5, AUTO_EVERY = 360;
const LAUNCH = new THREE.Vector3(CX - 2.5, 1.35, CZ - 1);
const LAND = new THREE.Vector3(CX + 7, 0.35, CZ - 1);
const CAR_X = CX - 3, CAR_Z = -252.5;
const _pos = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownWestGoldSled implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private chuteWrap = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 });
  private sledMat = mats.unique({ color: 0xc99612, roughness: 0.28, metalness: 0.9, emissive: 0xffb02e, emissiveIntensity: 0.4 });
  private lampMat = mats.unique({ color: 0x332200, roughness: 0.4, metalness: 0.2, emissive: 0xffc42e, emissiveIntensity: 0.3 });
  private ring: InstHandle | null = null;
  private sled: THREE.Mesh | null = null;
  private lamp: THREE.Mesh | null = null;
  private launcher: CharacterModel | null = null;
  private launcherWrap = new THREE.Group();
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private flights = 0;
  private shaking = false;
  private shakeAcc = 0;
  private autoAcc = 0;
  private nextAuto = 0;
  private flightT = -1;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownWestGoldSled = this;
    this.group.name = 'crown-west-gold-sled';
    game.gfx.scene.add(this.group);
    this.nextAuto = game.time + AUTO_EVERY;
    this.buildChute();
    this.buildDressing();
    this.spawnLauncher();
    this.spawnCar();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-run'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Sled run called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private buildChute() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Crown Heights stone base + green chute sloping up to the west end,
    // gold trim and launch rail. All on the pavement at z = CZ - 1.
    put(new THREE.BoxGeometry(12, 0.35, 3.4), 0x7d7568, CX, 0.18, CZ - 1);
    put(new THREE.BoxGeometry(12.6, 0.25, 4.0), 0x5d564a, CX, 0.12, CZ - 1);
    put(new THREE.BoxGeometry(7.5, 0.28, 1.7), 0x2f8f5b, CX - 0.5, 1.05, CZ - 1, 0, 0, 0.16); // chute bed
    put(new THREE.BoxGeometry(7.5, 0.45, 0.14), 0x1e6b42, CX - 0.5, 1.25, CZ - 1.85, 0, 0, 0.16); // side wall
    put(new THREE.BoxGeometry(7.5, 0.45, 0.14), 0x1e6b42, CX - 0.5, 1.25, CZ - 0.15, 0, 0, 0.16);
    put(new THREE.BoxGeometry(0.6, 1.5, 2.2), 0x4a443a, CX - 4.3, 0.75, CZ - 1); // back block
    put(new THREE.BoxGeometry(3.2, 0.18, 1.9), 0xb8860b, CX + 3.4, 0.55, CZ - 1, 0, 0, -0.08); // launch rail
    put(new THREE.BoxGeometry(0.3, 0.9, 0.3), 0x8a7d5a, CX - 4.1, 1.4, CZ - 1.7);
    put(new THREE.BoxGeometry(0.3, 0.9, 0.3), 0x8a7d5a, CX - 4.1, 1.4, CZ - 0.3);
    put(new THREE.BoxGeometry(0.3, 0.9, 0.3), 0x8a7d5a, CX + 2.2, 1.0, CZ - 1.7);
    put(new THREE.BoxGeometry(0.3, 0.9, 0.3), 0x8a7d5a, CX + 2.2, 1.0, CZ - 0.3);
    put(new THREE.BoxGeometry(7.0, 0.12, 0.12), 0xffd23f, CX - 0.5, 1.62, CZ - 1.7, 0, 0, 0.16); // gold edge
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.hullMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.chuteWrap.add(mesh);
    }
    this.group.add(this.chuteWrap);
    // Gold sled: separate mesh so a clean launch can arc it through the air.
    const sledParts: THREE.BufferGeometry[] = [];
    const sbox = (w: number, h: number, d: number, x: number, y: number, z: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rz) g.rotateZ(rz);
      sledParts.push(g.translate(x, y, z));
    };
    sbox(1.7, 0.12, 0.7, 0, 0.12, 0, -0.08);
    sbox(0.5, 0.35, 0.6, -0.45, 0.32, 0, -0.08);
    sbox(0.15, 0.18, 0.7, 0.75, 0.28, 0, -0.08);
    const sledGeo = mergeGeometries(sledParts.map((g) => g.toNonIndexed()), false);
    sledParts.forEach((g) => g.dispose());
    if (sledGeo) {
      this.ownGeos.push(sledGeo);
      this.sled = new THREE.Mesh(sledGeo, this.sledMat);
      this.sled.position.copy(LAUNCH);
      this.sled.castShadow = false;
      this.sled.userData.noBatch = true;
      this.group.add(this.sled);
    }
    // Launch lamp on a post at the chute head: the only unique emissive prop.
    const postGeo = new THREE.CylinderGeometry(0.09, 0.11, 2.2, 8);
    this.ownGeos.push(postGeo);
    const post = new THREE.Mesh(postGeo, mats.std({ color: 0x4a443a, roughness: 0.7 }));
    post.position.set(CX - 4.9, 1.1, CZ - 1);
    post.castShadow = false;
    this.chuteWrap.add(post);
    const lampGeo = new THREE.SphereGeometry(0.28, 12, 10);
    this.ownGeos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.lamp.position.set(CX - 4.9, 2.35, CZ - 1);
    this.lamp.castShadow = false;
    this.lamp.userData.noBatch = true;
    this.chuteWrap.add(this.lamp);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX - 5.2, y: 3.1, z: CZ - 2.6, text: 'SLED', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ - 1.5 });
    props.add(this.group, 'floodlight', { x: CX - 8, z: CZ - 4, rotY: -0.5, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 8.6, z: CZ - 2.5, rotY: 0.4 });
  }

  private spawnLauncher() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.43));
      this.launcherWrap.position.set(CX - 5.6, 0, CZ + 1.2);
      this.launcherWrap.rotation.y = Math.PI / 2;
      this.launcherWrap.name = 'gold-sled-launcher';
      m.object.position.set(0, 0, 0);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.launcherWrap.add(m.object);
      this.group.add(this.launcherWrap);
      this.launcher = m;
    } catch { this.launcher = null; }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0xb8860b);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.flights = 0;
    this.shaking = false;
    this.shakeAcc = 0;
    this.flightT = -1;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.ring?.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-west-gold-sled', text: 'Launch only while the chute shakes' });
    this.game.hud.toast('GOLD SLED', 'Tap to launch only while the chute shakes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private tryLaunch() {
    if (!this.active || this.disposed) return;
    if (this.flightT >= 0) return;
    if (this.shaking) {
      this.flights++;
      this.flightT = 0;
      this.sledMat.emissiveIntensity = 0.4 + this.flights * 0.08;
      this.game.hud.toast(`CLEAN FLIGHT ${this.flights}/${GOAL}`, 'The shake carried the sled');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.6, position: _pos.set(LAUNCH.x, 1.5, LAUNCH.z) });
      if (this.flights >= GOAL) this.end(true, 'Six clean flights - the chute shook them all loose');
    } else {
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
      this.game.bus.emit('crime', { kind: 'crown-west-sled-still-chute', heat: 10, position: _pos.set(CX, 1, CZ) });
      this.game.hud.toast('CHUTE STILL!', '-10 seconds - wait for the shake');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      if (this.left <= 0) this.end(false, 'Too many launches on a still chute');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.shaking = false;
    this.flightT = -1;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.ring?.setVisible(true);
    this.sledMat.emissiveIntensity = 0.4;
    this.lampMat.emissiveIntensity = 0.3;
    if (this.sled) this.sled.position.copy(LAUNCH);
    this.chuteWrap.position.set(0, 0, 0);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gold sled flights banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-west-gold-sled', text: 'Gold-sled run banked' });
      this.game.hud.toast('RUN BANKED!', `+${PAY.job} dollars - six clean flights on the shake`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-west-gold-sled', text: why });
      this.game.hud.toast('SLED RUN OVER', why);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const camD2 = dx * dx + dz * dz;
    if (camD2 > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    // Shake check: 10 Hz, only while live.
    if (this.active) {
      this.shakeAcc += d;
      if (this.shakeAcc >= 0.1) {
        this.shakeAcc = 0;
        this.shaking = (this.game.time % CYCLE) < SHAKE_LEN;
      }
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The chute settled down'); return; }
      this.game.frameBlips.push(this.blip);
    } else {
      this.shaking = false;
      this.autoAcc += d;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (this.game.time >= this.nextAuto && h >= 10 && h < 20) this.start();
      }
    }
    // Chute shake + lamp pulse, only when someone can see it.
    if (this.active && this.shaking) {
      const t = this.game.time * 28;
      this.chuteWrap.position.set(Math.sin(t) * 0.05, Math.abs(Math.cos(t * 1.3)) * 0.03, Math.cos(t * 0.9) * 0.04);
      this.lampMat.emissiveIntensity = 1.4 + Math.sin(t) * 0.5;
    } else {
      if (this.chuteWrap.position.x !== 0 || this.chuteWrap.position.y !== 0 || this.chuteWrap.position.z !== 0) {
        this.chuteWrap.position.set(0, 0, 0);
      }
      const target = this.active ? 0.7 : 0.3;
      if (Math.abs(this.lampMat.emissiveIntensity - target) > 0.05) this.lampMat.emissiveIntensity = target;
    }
    // Clean-flight arc for the gold sled.
    if (this.flightT >= 0 && this.sled) {
      this.flightT += d;
      const k = Math.min(1, this.flightT / 1.2);
      this.sled.position.set(
        LAUNCH.x + (LAND.x - LAUNCH.x) * k,
        LAUNCH.y + (LAND.y - LAUNCH.y) * k + Math.sin(k * Math.PI) * 2.2,
        LAUNCH.z,
      );
      this.sled.rotation.z = -k * 0.35;
      if (k >= 1) { this.flightT = -1; this.sled.rotation.z = 0; this.sled.position.copy(LAUNCH); }
    }
    if (this.launcher && camD2 < 120 * 120) this.launcher.update(dt);
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) {
      this.setHud(this.active ? `GOLD SLED ${this.flights}/${GOAL} - ${Math.ceil(this.left)}s - ${this.shaking ? 'SHAKING - launch!' : 'wait for the shake'}` : '');
      return;
    }
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25;
    if (!near) { this.setHud(''); return; }
    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'crown-west-gold-sled-start', x: CX, y: 1.2, z: CZ, r: 5, priority: 4,
        label: `Join the sled run - 6 shake launches pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud('GOLD SLED - tap to join the run');
    } else {
      (this.game as any).interact?.offer({
        id: 'crown-west-gold-sled-launch', x: CX, y: 1.2, z: CZ, r: 5, priority: this.shaking ? 7 : 5,
        label: this.shaking ? `Launch now! Chute shaking - ${this.flights}/${GOAL}` : `Wait for the shake - ${this.flights}/${GOAL}`,
        act: () => this.tryLaunch(),
      });
      this.setHud(`GOLD SLED ${this.flights}/${GOAL} - ${Math.ceil(this.left)}s - ${this.shaking ? 'SHAKING - launch!' : 'wait for the shake'}`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, shaking: this.shaking, flights: this.flights, left: Math.ceil(this.left), hasCar: this.car !== null };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring?.remove();
    this.ring = null;
    this.removeCar();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.sledMat.dispose();
    this.lampMat.dispose();
    delete (this.game as any).crownWestGoldSled;
  }
}
