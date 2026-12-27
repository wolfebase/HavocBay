/**
 * S4254 - Crown East Park Bell: the cheer is the bell.
 * A bell only rings while the crowd is still cheering under it, so
 * you ring on the cheer and never on the quiet. Pavement south of
 * street z = -246 at (94, -256), ground y 0, lanes stay free.
 * 6 clean rings pay PAY.job. Auto-starts every 6 real minutes
 * at 12:00-20:00, lasts 60-90 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';

const CX = 94, CZ = -256;
const NEAR = 300, GOAL = 6, CYCLE = 12, CHEER_LEN = 5, AUTO_EVERY = 360;
const CAR_X = 89, CAR_Z = -253;
const _pos = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownEastParkBell implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 });
  private lampMat = mats.unique({ color: 0x332200, roughness: 0.4, metalness: 0.2, emissive: 0xffc42e, emissiveIntensity: 0.35 });
  private ring: InstHandle | null = null;
  private bellWrap = new THREE.Group();
  private bell: THREE.Mesh | null = null;
  private lamp: THREE.Mesh | null = null;
  private folk: Crowd | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private rings = 0;
  private cheering = false;
  private cheerShown = false;
  private cheerAcc = 0;
  private autoAcc = 0;
  private nextAuto = 0;
  private bellT = -1;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownEastParkBell = this;
    this.group.name = 'crown-east-park-bell';
    game.gfx.scene.add(this.group);
    this.nextAuto = game.time + AUTO_EVERY;
    this.buildBell();
    this.buildCrowd();
    this.spawnCar();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-ring'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Bell ring called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private buildBell() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Crown Heights stone foot, green post and crowd rail - one merged mesh, all on the pavement.
    put(new THREE.BoxGeometry(3.2, 0.35, 3.2), 0x7d7568, CX, 0.18, CZ);
    put(new THREE.BoxGeometry(3.6, 0.22, 3.6), 0x5d564a, CX, 0.11, CZ);
    put(new THREE.CylinderGeometry(0.12, 0.16, 3.4, 8), 0x2f8f5b, CX, 1.9, CZ);
    put(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0xb8860b, CX, 3.7, CZ);
    put(new THREE.BoxGeometry(0.35, 0.35, 0.35), 0x1e6b42, CX - 0.4, 3.45, CZ);
    put(new THREE.BoxGeometry(0.35, 0.35, 0.35), 0x1e6b42, CX + 0.4, 3.45, CZ);
    // Crowd rail: green posts with gold top rail, arcing around the south side of the bell.
    const railX = [-3.4, -1.7, 0, 1.7, 3.4];
    for (let i = 0; i < railX.length; i++) {
      const rx = CX + railX[i], rz = CZ + 2.6 - Math.abs(railX[i]) * 0.25;
      put(new THREE.BoxGeometry(0.12, 1.1, 0.12), 0x2f8f5b, rx, 0.55, rz);
      put(new THREE.BoxGeometry(0.22, 0.08, 0.22), 0xb8860b, rx, 1.12, rz);
    }
    put(new THREE.BoxGeometry(7.4, 0.1, 0.12), 0xb8860b, CX, 1.12, CZ + 2.6, 0, 0, 0);
    put(new THREE.BoxGeometry(7.4, 0.07, 0.1), 0x2f8f5b, CX, 0.6, CZ + 2.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.hullMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // Gold bell on a pivot under the crossbar: swings when a ring lands.
    const bellParts: THREE.BufferGeometry[] = [];
    const bcone = new THREE.CylinderGeometry(0.18, 0.55, 0.7, 12).toNonIndexed();
    bellParts.push(bcone.translate(0, -0.35, 0));
    const btop = new THREE.SphereGeometry(0.18, 10, 8).toNonIndexed();
    bellParts.push(btop.translate(0, 0, 0));
    const bgeo = mergeGeometries(bellParts, false);
    bellParts.forEach((g) => g.dispose());
    if (bgeo) {
      this.ownGeos.push(bgeo);
      this.bell = new THREE.Mesh(bgeo, mats.std({ color: 0xd4af37, roughness: 0.28, metalness: 0.9 }));
      this.bell.castShadow = false;
      this.bell.userData.noBatch = true;
      this.bellWrap.position.set(CX, 3.9, CZ);
      this.bellWrap.add(this.bell);
      this.group.add(this.bellWrap);
    }
    // Bell lamp on a post beside the bell: the only unique emissive prop.
    const postGeo = new THREE.CylinderGeometry(0.08, 0.1, 2.4, 8);
    this.ownGeos.push(postGeo);
    const post = new THREE.Mesh(postGeo, mats.std({ color: 0x4a443a, roughness: 0.7 }));
    post.position.set(CX + 2.4, 1.2, CZ - 0.8);
    post.castShadow = false;
    this.group.add(post);
    const lampGeo = new THREE.SphereGeometry(0.26, 12, 10);
    this.ownGeos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.lamp.position.set(CX + 2.4, 2.55, CZ - 0.8);
    this.lamp.castShadow = false;
    this.lamp.userData.noBatch = true;
    this.group.add(this.lamp);
    // Dressing: neon, lamp and floodlight, all on the pavement.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ - 2.2, text: 'BELL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 2.6, z: CZ - 1.6 });
    props.add(this.group, 'floodlight', { x: CX + 3.4, z: CZ - 2, rotY: -0.5, color: 0xffd23f });
  }

  private buildCrowd() {
    try {
      this.folk = crowd('casual', 6, { owner: this.group, act: 'stand' });
      this.placeCrowd();
    } catch { this.folk = null; }
  }

  private placeCrowd() {
    if (!this.folk) return;
    for (let i = 0; i < 6; i++) {
      const x = CX - 3 + i * 1.2, z = CZ + 3.4 - (i % 2) * 0.6;
      this.folk.setAt(i, x, 0, z, Math.atan2(CX - x, CZ - z));
    }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0xb8860b);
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
    this.rings = 0;
    this.cheering = false;
    this.cheerShown = false;
    this.cheerAcc = 0;
    this.bellT = -1;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.ring?.setVisible(false);
    if (this.folk) this.folk.act(-1, 'stand');
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-east-park-bell', text: 'Ring only while the crowd cheers' });
    this.game.hud.toast('PARK BELL', 'Tap to ring only while the crowd cheers');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private tryRing() {
    if (!this.active || this.disposed || this.bellT >= 0) return;
    if (this.cheering) {
      this.rings++;
      this.bellT = 0;
      this.lampMat.emissiveIntensity = 1.6;
      this.game.hud.toast(`CLEAN RING ${this.rings}/${GOAL}`, 'The cheer carried the bell');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.7, position: _pos.set(CX, 2, CZ) });
      if (this.rings >= GOAL) this.end(true, 'Six clean rings - the crowd cheered every one');
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('QUIET!', '-10 seconds - wait for the cheer');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      if (this.left <= 0) this.end(false, 'Too many rings on the quiet');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.cheering = false;
    this.bellT = -1;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.ring?.setVisible(true);
    this.lampMat.emissiveIntensity = 0.35;
    if (this.bell) this.bellWrap.rotation.x = 0;
    if (this.folk) this.folk.act(-1, 'stand');
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'park bell rings banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-east-park-bell', text: 'Park-bell run banked' });
      this.game.hud.toast('BELL BANKED!', `+${PAY.job} dollars - six clean rings on the cheer`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-east-park-bell', text: why });
      this.game.hud.toast('BELL RUN OVER', why);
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
    // Cheer check: 10 Hz, only while live.
    if (this.active) {
      this.cheerAcc += d;
      if (this.cheerAcc >= 0.1) {
        this.cheerAcc = 0;
        this.cheering = (this.game.time % CYCLE) < CHEER_LEN;
        if (this.cheering !== this.cheerShown) {
          this.cheerShown = this.cheering;
          if (this.folk) this.folk.act(-1, this.cheering ? 'cheer' : 'stand');
        }
      }
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The crowd drifted away'); return; }
      this.game.frameBlips.push(this.blip);
    } else {
      this.cheering = false;
      this.autoAcc += d;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (this.game.time >= this.nextAuto && h >= 12 && h < 20) this.start();
      }
    }
    // Bell swing + lamp pulse.
    if (this.bellT >= 0) {
      this.bellT += d;
      const k = Math.min(1, this.bellT / 1.1);
      this.bellWrap.rotation.x = Math.sin(k * Math.PI * 3) * 0.35 * (1 - k);
      if (k >= 1) { this.bellT = -1; this.bellWrap.rotation.x = 0; }
    }
    if (Math.abs(this.lampMat.emissiveIntensity - (this.active && this.cheering ? 1.4 : this.active ? 0.7 : 0.35)) > 0.05 && this.bellT < 0) {
      this.lampMat.emissiveIntensity = this.active && this.cheering ? 1.4 : this.active ? 0.7 : 0.35;
    }
    if (this.folk && camD2 < 120 * 120) this.placeCrowd();
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) {
      this.setHud(this.active ? `PARK BELL ${this.rings}/${GOAL} - ${Math.ceil(this.left)}s - ${this.cheering ? 'CHEERING - ring!' : 'quiet - wait'}` : '');
      return;
    }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 25) { this.setHud(''); return; }
    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'crown-east-park-bell-start', x: CX, y: 1.2, z: CZ, r: 5, priority: 4,
        label: `Join the bell - 6 rings on the cheer pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud('PARK BELL - tap to join the ring');
    } else {
      (this.game as any).interact?.offer({
        id: 'crown-east-park-bell-ring', x: CX, y: 1.2, z: CZ, r: 5, priority: this.cheering ? 7 : 5,
        label: this.cheering ? `Ring now! Crowd cheering - ${this.rings}/${GOAL}` : `Wait for the cheer - ${this.rings}/${GOAL}`,
        act: () => this.tryRing(),
      });
      this.setHud(`PARK BELL ${this.rings}/${GOAL} - ${Math.ceil(this.left)}s - ${this.cheering ? 'CHEERING - ring!' : 'quiet - wait'}`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cheering: this.cheering, rings: this.rings, left: Math.ceil(this.left), hasCar: this.car !== null, crowd: this.folk ? this.folk.count : 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring?.remove();
    this.ring = null;
    this.folk?.dispose();
    this.folk = null;
    this.removeCar();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).crownEastParkBell;
  }
}
