/**
 * S3914 - Crown Heights north row: a stone mason only sets a block while the
 * plumb line hangs. Pavement north of street z = -492 at (-96, -480).
 * The line is the level: wait for the swing to settle, then tap to set.
 * A wild set costs 10 s and kicks the line again. 6 true sets bank PAY.job.
 * Auto-starts every 6 real minutes at 08:00-17:00, lasts 60-90 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -96, CZ = -480;
const NEAR = 300, GOAL = 6, AUTO_EVERY = 360;
const WALL_Z = -481.4, FACE_Z = -480.9, RIG_Z = -481.8;
const TRUE_RAD = 0.09;
const _pos = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownNorthPlumbLine implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private activeGroup = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private wallMat = mats.std({ vertexColors: true, roughness: 0.85 });
  private trimMat = mats.std({ color: 0x4a443a, roughness: 0.7, metalness: 0.4 });
  private lineMat = mats.basic({ color: 0xd8d8d0 });
  private ring: InstHandle | null = null;
  private blocks: THREE.Mesh[] = [];
  private pendulum = new THREE.Group();
  private mason: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private sets = 0;
  private trueNow = false;
  private ringTrue = false;
  private ax = 0; private az = 0; private vx = 0; private vz = 0;
  private swingAcc = 0;
  private gustT = 5;
  private autoAcc = 0;
  private nextAuto = 0;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownNorthPlumbLine = this;
    this.group.name = 'crown-north-plumb-line';
    this.activeGroup.name = 'crown-north-plumb-active';
    this.activeGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.nextAuto = game.time + 20;
    this.buildWall();
    this.buildRig();
    this.buildDressing();
    this.spawnMason();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: RIG_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.group.add(this.activeGroup);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-set'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'The set was called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private buildWall() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Stone wall front on the pavement, face toward street z = -492 (-z).
    put(new THREE.BoxGeometry(14, 1.1, 0.5), 0x8d8371, CX, 0.55, WALL_Z);
    put(new THREE.BoxGeometry(14.4, 0.22, 0.7), 0x6e6552, CX, 1.2, WALL_Z);
    put(new THREE.BoxGeometry(14.4, 0.22, 0.7), 0x57503f, CX, 0.11, WALL_Z);
    for (let i = 0; i < 3; i++) put(new THREE.BoxGeometry(0.55, 1.32, 0.62), 0xa2957d, CX - 5.6 + i * 5.6, 0.66, WALL_Z);
    for (let i = 0; i < GOAL; i++) put(new THREE.BoxGeometry(1.95, 0.02, 0.06), 0x3d382e, CX - 6.1 + i * 2.44, 0.9, FACE_Z - 0.02);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.wallMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.activeGroup.add(mesh);
    // The six stones to set, one shared geometry/material, hidden until set.
    const blockGeo = new THREE.BoxGeometry(1.9, 0.85, 0.45);
    this.ownGeos.push(blockGeo);
    for (let i = 0; i < GOAL; i++) {
      const b = new THREE.Mesh(blockGeo, mats.look('brick'));
      b.position.set(CX - 6.1 + i * 2.44, 0.45, FACE_Z);
      b.castShadow = false; b.receiveShadow = true; b.visible = false;
      b.userData.noBatch = true;
      this.activeGroup.add(b);
      this.blocks.push(b);
    }
  }

  private buildRig() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rz = 0, rx = 0) => {
      geo.rotateZ(rz); geo.rotateX(rx);
      parts.push(geo.toNonIndexed().translate(x, y, z));
    };
    // Tripod post + crossarm, one merged mesh.
    put(new THREE.CylinderGeometry(0.07, 0.1, 3.4, 8), CX, 1.7, RIG_Z);
    put(new THREE.BoxGeometry(1.1, 0.09, 0.09), CX, 3.35, RIG_Z);
    put(new THREE.BoxGeometry(0.5, 0.09, 0.09), CX, 3.35, RIG_Z, 0, 0);
    put(new THREE.CylinderGeometry(0.16, 0.2, 0.1, 10), CX, 0.05, RIG_Z);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.trimMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.activeGroup.add(mesh);
    }
    // Swinging plumb line: string + weight on a pivot at the crossarm.
    this.pendulum.position.set(CX, 3.3, RIG_Z);
    this.pendulum.name = 'plumb-line';
    const lineGeo = new THREE.CylinderGeometry(0.012, 0.012, 2.6, 6);
    this.ownGeos.push(lineGeo);
    const line = new THREE.Mesh(lineGeo, this.lineMat);
    line.position.y = -1.3; line.castShadow = false; line.userData.noBatch = true;
    this.pendulum.add(line);
    const wGeo = new THREE.CylinderGeometry(0.07, 0.11, 0.32, 10);
    this.ownGeos.push(wGeo);
    const weight = new THREE.Mesh(wGeo, mats.look('darkmetal'));
    weight.position.y = -2.7; weight.castShadow = false; weight.userData.noBatch = true;
    this.pendulum.add(weight);
    this.activeGroup.add(this.pendulum);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: -482.6, rotY: Math.PI, text: 'PLUMB', color: 0xffd23f });
    props.add(this.activeGroup, 'lamp', { x: CX - 6, z: -478.5 });
    props.add(this.activeGroup, 'cones', { x: CX - 2, z: -478.5 });
    props.add(this.activeGroup, 'cones', { x: CX - 10, z: -478.5 });
  }

  private spawnMason() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CX + 2.6, 0, -480.3);
      m.object.rotation.y = Math.PI;
      m.object.name = 'crown-north-mason';
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.activeGroup.add(m.object);
      this.mason = m;
    } catch { this.mason = null; }
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.sets = 0;
    this.trueNow = false;
    this.ax = 0.3; this.az = 0.12; this.vx = 1.4; this.vz = 0.6;
    this.swingAcc = 0; this.gustT = 6 + Math.random() * 3;
    this.nextAuto = this.game.time + AUTO_EVERY;
    for (const b of this.blocks) b.visible = false;
    this.activeGroup.visible = true;
    this.ring?.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-plumb-line', text: 'Set blocks only while the plumb line hangs true' });
    this.game.hud.toast('PLUMB LINE', 'Wait for the line to hang true, then tap to set a block');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private trySet() {
    if (!this.active || this.disposed) return;
    if (this.trueNow) {
      const b = this.blocks[this.sets];
      if (b) b.visible = true;
      this.sets++;
      this.game.hud.toast(`BLOCK SET ${this.sets}/${GOAL}`, 'True on the plumb line');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
      if (this.sets >= GOAL) this.end(true, 'Wall front banked - six blocks true');
    } else {
      this.left = Math.max(0, this.left - 10);
      this.vx += (Math.random() < 0.5 ? -1 : 1) * 2.2;
      this.vz += (Math.random() < 0.5 ? -1 : 1) * 1.2;
      this.game.hud.toast('WILD SET!', '-10 seconds - wait for the line to hang true');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      if (this.left <= 0) this.end(false, 'Too many wild sets');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.trueNow = false;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.activeGroup.visible = false;
    if (this.ringTrue) { this.ringTrue = false; this.ring?.setColor(0xffd23f); }
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'plumb wall banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-plumb-line', text: 'Plumb wall banked' });
      this.game.hud.toast('WALL BANKED!', `+${PAY.job} dollars - six blocks true`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-plumb-line', text: why });
      this.game.hud.toast('PLUMB OVER', why);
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
    if (this.active) {
      // Pendulum: restoring swing, light damping, gusts re-excite it.
      this.vx += -12 * Math.sin(this.ax) * d; this.vx *= Math.exp(-0.35 * d);
      this.vz += -12 * Math.sin(this.az) * d; this.vz *= Math.exp(-0.35 * d);
      this.ax += this.vx * d; this.az += this.vz * d;
      this.gustT -= d;
      if (this.gustT <= 0) {
        this.gustT = 6 + Math.random() * 4;
        this.vx += (Math.random() < 0.5 ? -1 : 1) * 1.1;
        this.vz += (Math.random() < 0.5 ? -1 : 1) * 0.7;
      }
      this.pendulum.rotation.x = this.az;
      this.pendulum.rotation.z = -this.ax;
      // True check: 10 Hz only while live.
      this.swingAcc += d;
      if (this.swingAcc >= 0.1) {
        this.swingAcc = 0;
        const was = this.trueNow;
        this.trueNow = Math.hypot(this.ax, this.az) < TRUE_RAD;
        if (this.trueNow !== was && this.ring) {
          this.ringTrue = this.trueNow;
          this.ring.setColor(this.trueNow ? 0x3cdc5a : 0xffd23f);
        }
      }
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The mason packed up'); return; }
      this.game.frameBlips.push(this.blip);
    } else {
      this.trueNow = false;
      this.autoAcc += d;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (this.game.time >= this.nextAuto && h >= 8 && h < 17) this.start();
      }
    }
    if (this.mason && this.active && camD2 < 120 * 120) this.mason.update(dt);
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!near || this.game.dead) {
      if (this.active && !this.game.player.vehicle) this.setHud(`PLUMB ${this.sets}/${GOAL} - ${Math.ceil(this.left)}s`);
      else this.setHud('');
      return;
    }
    if (this.game.player.vehicle) {
      this.setHud(this.active ? `PLUMB ${this.sets}/${GOAL} - ${Math.ceil(this.left)}s` : '');
      return;
    }
    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'crown-north-plumb-start', x: CX, y: 1.2, z: CZ, r: 5, priority: 4,
        label: `Join the mason - 6 true blocks pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud('PLUMB - tap to join the mason');
    } else {
      (this.game as any).interact?.offer({
        id: 'crown-north-plumb-set', x: CX, y: 1.2, z: CZ, r: 5, priority: this.trueNow ? 7 : 5,
        label: this.trueNow ? `Set block! Line hangs true - ${this.sets}/${GOAL}` : `Wait for the line - ${this.sets}/${GOAL}`,
        act: () => this.trySet(),
      });
      this.setHud(`PLUMB ${this.sets}/${GOAL} - ${Math.ceil(this.left)}s - ${this.trueNow ? 'LINE TRUE - set!' : 'wait for the line'}`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, sets: this.sets, trueNow: this.trueNow, left: Math.ceil(this.left), swing: Math.round(Math.hypot(this.ax, this.az) * 1000) / 1000 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.ring?.remove();
    this.ring = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    delete (this.game as any).crownNorthPlumbLine;
  }
}
