/**
 * S3913 - Crown Heights west kerb gold leaf: the lean is the window.
 * A gold-leaf front on the pavement west of street x = -164 at (-176, -396).
 * The painter leans over the window in a cycle; a tap gilds only while
 * he leans - gild when he is upright and you lose 10 s and heat.
 * 6 gilds on the lean pay PAY.job. Auto-starts every 6 real minutes
 * at 09:00-18:00, lasts 60-90 s. Car at the kerb only while a gild is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -176, CZ = -396;
const NEAR = 300, GOAL = 6, CYCLE = 14, LEAN_LEN = 5.5, AUTO_EVERY = 360;
const FRONT_X = -177.5, FACE_X = -177.05, PAINTER_X = -175.9, TRAY_X = -176.4;
const CAR_X = -170.5;
const _pos = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3(0.1, 1.1, 0.9);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownWestGoldLeaf implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 });
  private goldMat = mats.unique({ color: 0xc99612, roughness: 0.3, metalness: 0.9, emissive: 0xffb02e, emissiveIntensity: 0.35 });
  private ring: InstHandle | null = null;
  private panes: InstBatch | null = null;
  private painter: CharacterModel | null = null;
  private painterWrap = new THREE.Group();
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private gilds = 0;
  private leaning = false;
  private leanVis = 0;
  private leanAcc = 0;
  private autoAcc = 0;
  private nextAuto = 0;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownWestGoldLeaf = this;
    this.group.name = 'crown-west-gold-leaf';
    game.gfx.scene.add(this.group);
    this.nextAuto = game.time + AUTO_EVERY;
    this.buildFront();
    this.buildDressing();
    this.spawnPainter();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-gild'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Gild called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Stone front, face east (+x, toward street -164), on the pavement.
    put(new THREE.BoxGeometry(0.7, 3.8, 6.6), 0x7d7568, FRONT_X, 1.9, CZ);
    put(new THREE.BoxGeometry(0.9, 0.35, 7.0), 0x5d564a, FRONT_X, 3.95, CZ);
    put(new THREE.BoxGeometry(0.9, 0.3, 7.0), 0x4a443a, FRONT_X, 0.15, CZ);
    put(new THREE.BoxGeometry(0.16, 3.0, 0.5), 0x8a7d5a, FACE_X, 1.9, CZ - 2.9);
    put(new THREE.BoxGeometry(0.16, 3.0, 0.5), 0x8a7d5a, FACE_X, 1.9, CZ + 2.9);
    put(new THREE.BoxGeometry(0.16, 0.45, 6.3), 0x8a7d5a, FACE_X, 0.55, CZ);
    put(new THREE.BoxGeometry(0.16, 0.45, 6.3), 0x8a7d5a, FACE_X, 3.25, CZ);
    // Window recess (dark glass) behind the six gold-leaf panes.
    put(new THREE.BoxGeometry(0.08, 2.4, 5.4), 0x14201c, FACE_X + 0.04, 1.9, CZ);
    // Green door and brass tray on the pavement.
    put(new THREE.BoxGeometry(0.14, 2.3, 1.0), 0x2f8f5b, FACE_X + 0.05, 1.15, CZ + 3.5);
    put(new THREE.BoxGeometry(1.1, 0.22, 1.3), 0xb8860b, TRAY_X, 0.55, CZ);
    put(new THREE.BoxGeometry(0.9, 0.5, 1.1), 0x565046, TRAY_X, 0.25, CZ);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    const trayGeo = new THREE.SphereGeometry(0.15, 10, 8);
    this.ownGeos.push(trayGeo);
    const glow = new THREE.Mesh(trayGeo, this.goldMat);
    glow.position.set(TRAY_X, 0.75, CZ);
    glow.castShadow = false;
    glow.userData.noBatch = true;
    this.group.add(glow);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: -176.9, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'GOLD', color: 0xffd23f });
    props.add(this.group, 'sign', { x: -176.9, z: CZ + 4.6, rotY: Math.PI / 2, text: 'GOLD\nLEAF' });
    props.add(this.group, 'lamp', { x: -176.2, z: CZ - 4.4 });
  }

  private spawnPainter() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      this.painterWrap.position.set(PAINTER_X, 0, CZ);
      this.painterWrap.rotation.y = Math.PI / 2;
      this.painterWrap.name = 'gold-leaf-painter';
      m.object.position.set(0, 0, 0);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.painterWrap.add(m.object);
      this.group.add(this.painterWrap);
      this.painter = m;
    } catch { this.painter = null; }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CZ), 0, 0xb8860b);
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
    this.gilds = 0;
    this.leaning = false;
    this.leanAcc = 0;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.setPanes();
    this.ring?.setVisible(false);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-west-gold-leaf', text: 'Gild only while the painter leans' });
    this.game.hud.toast('GOLD LEAF', 'Tap to gild only while the painter leans over the window');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private setPanes() {
    if (!this.panes) this.panes = inst.batch('box', GOAL, { owner: this.group, base: _m.makeScale(0.1, 1.1, 0.9), color: 0xffd23f });
    this.panes.count = this.gilds;
    this.panes.visible = this.gilds > 0;
    for (let i = 0; i < this.gilds; i++) {
      _m.compose(_pos.set(FACE_X + 0.12, 1.9, CZ - 2.0 + i * 0.8), _q.identity(), _s);
      this.panes.setMatrixAt(i, _m);
    }
  }

  private tryGild() {
    if (!this.active || this.disposed) return;
    if (this.leaning) {
      this.gilds++;
      this.setPanes();
      this.goldMat.emissiveIntensity = 0.35 + this.gilds * 0.12;
      this.game.hud.toast(`GILDED ${this.gilds}/${GOAL}`, 'Gold leaf laid on the lean');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(FACE_X, 1.5, CZ) });
      if (this.gilds >= GOAL) this.end(true, 'Front gilded - six panes on the lean');
    } else {
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
      this.game.bus.emit('crime', { kind: 'crown-west-gild-off-lean', heat: 10, position: _pos.set(FACE_X, 1.5, CZ) });
      this.game.hud.toast('NOT LEANING!', '-10 seconds - wait for the painter to lean');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(FACE_X, 1.5, CZ) });
      if (this.left <= 0) this.end(false, 'Too many gilds off the lean');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.leaning = false;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.removeCar();
    if (this.panes) { this.panes.count = 0; this.panes.visible = false; }
    this.ring?.setVisible(true);
    this.goldMat.emissiveIntensity = 0.35;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gold-leaf front banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-west-gold-leaf', text: 'Gold-leaf front banked' });
      this.game.hud.toast('FRONT BANKED!', `+${PAY.job} dollars - six panes gilded on the lean`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-west-gold-leaf', text: why });
      this.game.hud.toast('GILD OVER', why);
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
    // Lean check: 10 Hz, only while live. Lean phase from game.time cycle.
    if (this.active) {
      this.leanAcc += d;
      if (this.leanAcc >= 0.1) {
        this.leanAcc = 0;
        this.leaning = (this.game.time % CYCLE) < LEAN_LEN;
      }
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The gild window closed'); return; }
      this.game.frameBlips.push(this.blip);
    } else {
      this.leaning = false;
      // Auto-start every 6 real minutes, 09:00-18:00 (1 Hz check).
      this.autoAcc += d;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (this.game.time >= this.nextAuto && h >= 9 && h < 18) this.start();
      }
    }
    // Painter lean pose, only when someone can see him.
    const target = this.active && this.leaning ? 0.55 : 0.05;
    if (Math.abs(target - this.leanVis) > 0.01) {
      this.leanVis += (target - this.leanVis) * Math.min(1, d * 6);
      if (this.painter) this.painter.object.rotation.x = this.leanVis;
    }
    if (this.painter && camD2 < 120 * 120) this.painter.update(dt);
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) {
      this.setHud(this.active ? `GOLD LEAF ${this.gilds}/${GOAL} - ${Math.ceil(this.left)}s - ${this.leaning ? 'LEANING - gild!' : 'wait for the lean'}` : '');
      return;
    }
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25;
    if (!near) { this.setHud(''); return; }
    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'crown-west-gold-leaf-start', x: CX, y: 1.2, z: CZ, r: 5, priority: 4,
        label: `Join the gild - 6 panes on the lean pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud('GOLD LEAF - tap to join the gild');
    } else {
      (this.game as any).interact?.offer({
        id: 'crown-west-gold-leaf-gild', x: CX, y: 1.2, z: CZ, r: 5, priority: this.leaning ? 7 : 5,
        label: this.leaning ? `Gild the window! Painter leaning - ${this.gilds}/${GOAL}` : `Wait for the lean - ${this.gilds}/${GOAL}`,
        act: () => this.tryGild(),
      });
      this.setHud(`GOLD LEAF ${this.gilds}/${GOAL} - ${Math.ceil(this.left)}s - ${this.leaning ? 'LEANING - gild!' : 'wait for the lean'}`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, leaning: this.leaning, gilds: this.gilds, left: Math.ceil(this.left), hasCar: this.car !== null };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring?.remove();
    this.ring = null;
    if (this.panes) { this.panes.dispose(); this.panes = null; }
    this.removeCar();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.painterWrap);
    for (const g of this.ownGeos) g.dispose();
    this.goldMat.dispose();
    delete (this.game as any).crownWestGoldLeaf;
  }
}
