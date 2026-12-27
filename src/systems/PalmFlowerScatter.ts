import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 392, CZ = 316;
const NEAR = 300;
const N = 8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();
const _c = new THREE.Color();
const HEAD = [0xff5e8a, 0xffd23f, 0xff8a3c, 0xc86bff, 0xff4d6d, 0xfff3a0, 0xff7ac2, 0x8ef0a0];

type StemState = 'stand' | 'falling' | 'fallen';
interface Stem { x: number; state: StemState; delay: number; age: number; moved: boolean }

/** Palm Flats kerb: a parade float tips and its 8 flower stems scatter in chain.
 *  One fallen stem tips the next, so lifting the first fallen stem stands the whole row. */
export class PalmFlowerScatter implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private float = new THREE.Group();
  private floatGeo: THREE.BufferGeometry | null = null;
  private stems: InstBatch;
  private heads: InstBatch;
  private ring;
  private ped: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private duration = 75;
  private tipT = 0;
  private waveT = 10;
  private nextAuto = 12;
  private chainAcc = 0;
  private lifts = 0;
  private waveDone = false;
  private blip = { x: CX, z: CZ, color: '#ff8ac2', size: 8 };
  private row: Stem[] = [];

  constructor(private game: Game) {
    (game as any).palmFlowerScatter = this;
    this.group.name = 'palm-flower-scatter';
    this.runGroup.name = 'palm-flower-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildFloat();
    this.runGroup.add(this.float);
    props.add(this.group, 'sign', { x: 395, z: 313, rotY: Math.PI, text: 'FLOWER', color: 0xff8ac2 });
    this.stems = inst.batch('pole', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.055, 0.7, 0.055) });
    this.heads = inst.batch('sphere', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.17, 0.15, 0.17) });
    this.stems.visible = false;
    this.heads.visible = false;
    for (let i = 0; i < N; i++) {
      this.row.push({ x: CX - 3.9 + i * 1.11, state: 'stand', delay: 0, age: 0, moved: true });
      this.stems.setColorAt(i, _c.setHex(0x3f9e4d));
      this.heads.setColorAt(i, _c.setHex(HEAD[i % HEAD.length]));
    }
    this.ped = new CharacterModel(MODELS.woman);
    this.ped.applyLook(randomLook('casual', true, () => 0.31));
    this.ped.object.position.set(390, 0, 312.8);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.runGroup.add(this.ped.object);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff8ac2, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFloat() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (hex: number, g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      const n = g.attributes.position.count;
      const cols = new Float32Array(n * 3);
      _c.setHex(hex);
      for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      parts.push(g.toNonIndexed());
    };
    part(0x2a6fd8, new THREE.BoxGeometry(8.6, 0.18, 2.3), 0, 0.95, 0);
    part(0x1e4d9e, new THREE.BoxGeometry(8.6, 0.5, 0.1), 0, 1.25, 1.12);
    part(0x1e4d9e, new THREE.BoxGeometry(8.6, 0.5, 0.1), 0, 1.25, -1.12);
    part(0x1e4d9e, new THREE.BoxGeometry(0.1, 0.5, 2.3), -4.3, 1.25, 0);
    part(0x1e4d9e, new THREE.BoxGeometry(0.1, 0.5, 2.3), 4.3, 1.25, 0);
    for (const wx of [-3.4, -1.1, 1.1, 3.4]) for (const wz of [-1.05, 1.05])
      part(0x22242a, new THREE.CylinderGeometry(0.42, 0.42, 0.24, 14), wx, 0.42, wz, Math.PI / 2);
    for (const px of [-4.1, 4.1]) for (const pz of [-0.95, 0.95])
      part(0xffd23f, new THREE.BoxGeometry(0.12, 2.2, 0.12), px, 2.05, pz);
    part(0xffd23f, new THREE.BoxGeometry(8.4, 0.14, 2.1), 0, 3.2, 0);
    part(0xff5e8a, new THREE.BoxGeometry(3.4, 0.7, 0.08), 0, 2.75, 1.02);
    part(0xfff3a0, new THREE.BoxGeometry(2.6, 0.4, 0.06), 0, 2.75, 1.08);
    for (const tx of [-2.6, 2.6]) {
      part(0x8a5a3a, new THREE.CylinderGeometry(0.09, 0.12, 1.1, 8), tx, 1.55, 0);
      part(0x2ec4b6, new THREE.ConeGeometry(0.55, 0.35, 8), tx, 2.2, 0);
      part(0x2ec4b6, new THREE.ConeGeometry(0.45, 0.3, 8), tx - 0.35, 2.05, 0.2, 0, 0, 0.5);
      part(0x2ec4b6, new THREE.ConeGeometry(0.45, 0.3, 8), tx + 0.35, 2.05, -0.2, 0, 0, -0.5);
    }
    for (let i = 0; i < 6; i++) part(HEAD[i], new THREE.SphereGeometry(0.14, 10, 8), -3.2 + i * 1.25, 1.22, i % 2 ? 0.6 : -0.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.floatGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.float.add(mesh);
    this.float.position.set(CX, 0, CZ);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.runGroup.visible = true;
    this.duration = 60 + Math.random() * 30;
    this.liveT = this.duration;
    this.waveT = 0;
    this.launchWave();
    this.game.hud.toast('FLOAT TIPPED', 'Lift the first fallen stem and the row stands');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    this.tipT = 0;
    this.float.rotation.set(0, 0, 0);
    for (const s of this.row) { s.state = 'stand'; s.delay = 0; s.age = 0; s.moved = true; }
    this.stems.visible = false;
    this.heads.visible = false;
    this.ring.setVisible(true);
    this.setHud('');
  }

  busy() { return this.live; }

  private launchWave() {
    this.tipT = 0.001;
    this.waveDone = false;
    for (let i = 0; i < this.row.length; i++) {
      const s = this.row[i];
      s.state = i === 0 ? 'falling' : 'stand';
      s.delay = i === 0 ? 0.15 : 0;
      s.age = 0; s.moved = true;
    }
    this.stems.visible = true;
    this.heads.visible = true;
  }

  private chainCheck() {
    for (let i = 0; i < this.row.length; i++) {
      const s = this.row[i];
      if (s.state !== 'falling') continue;
      s.delay -= 0.1;
      if (s.delay > 0) continue;
      s.state = 'fallen'; s.age = 0; s.moved = true;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_light_001.ogg', { volume: 0.25, position: new THREE.Vector3(s.x, 0.4, CZ) });
      if (i + 1 < this.row.length && this.row[i + 1].state === 'stand') {
        this.row[i + 1].state = 'falling';
        this.row[i + 1].delay = 0.45;
        this.row[i + 1].moved = true;
      }
    }
  }

  private firstFallen(): Stem | null {
    for (const s of this.row) if (s.state === 'fallen') return s;
    return null;
  }

  private lift(s: Stem) {
    s.state = 'stand'; s.moved = true;
    for (const o of this.row) { if (o.state === 'fallen' || o.state === 'falling') { o.state = 'stand'; o.delay = 0; o.moved = true; } }
    this.lifts++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'flower chain lifted' });
    this.game.hud.toast('CHAIN LIFTED', `+${PAY.petty} dollars - the row stands`);
    if (this.lifts % 6 === 0) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six flower chain lifts' });
      this.game.hud.toast('FLOWER CHAMP', `+${PAY.job} dollars for six chain lifts`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, 0.5, CZ) });
    this.waveDone = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private writeStem(i: number, s: Stem, d: number) {
    if (s.state === 'fallen' || s.state === 'falling') s.age += d;
    _e.set(0, 0, 0);
    if (s.state === 'fallen') _e.set(0, 0, -Math.PI / 2 * 0.92);
    else if (s.state === 'falling') _e.set(0, 0, -Math.PI / 2 * 0.45);
    _q.setFromEuler(_e);
    const onFloat = s.state === 'stand';
    const y = onFloat ? 1.06 : 0.12;
    const x = onFloat ? s.x : s.x + 0.45;
    _m.compose(_p.set(x, y, CZ), _q, _s);
    this.stems.setMatrixAt(i, _m);
    _q.setFromEuler(_e);
    _m.compose(_p.set(onFloat ? s.x : s.x + 0.95, onFloat ? 1.8 : 0.18, CZ), _q, _s);
    this.heads.setMatrixAt(i, _m);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.runGroup.visible = this.live;
    this.ring.setVisible(true);
    const d = Math.min(dt, 0.05);
    if (this.live && cam.distanceToSquared(_p.set(390, 0, 312.8)) < 14400) this.ped.update(d);
    if (!this.live) {
      this.nextAuto -= d;
      if (this.nextAuto <= 0) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 11 && h < 19) this.start();
        else this.nextAuto = 30;
      }
      this.setHud('');
      (this.game as any).frameBlips?.push(this.blip);
      return;
    }
    this.liveT -= d;
    if (this.liveT <= 0) { this.stop(); this.nextAuto = 360; return; }
    if (this.tipT > 0 && this.tipT < 1.4) {
      this.tipT += d / 0.45;
      this.float.rotation.x = this.tipT < 1 ? 0.3 * this.tipT : 0.3 * Math.max(0, 1 - (this.tipT - 1) / 0.55);
      if (this.tipT >= 1.5) { this.tipT = 0; this.float.rotation.x = 0; }
    }
    this.waveT += d;
    if (this.waveT > 11 && !this.row.some((s) => s.state === 'fallen' || s.state === 'falling')) {
      this.waveT = 0;
      this.launchWave();
    }
    this.chainAcc += d;
    if (this.chainAcc >= 0.1) { this.chainAcc = 0; this.chainCheck(); }
    for (let i = 0; i < this.row.length; i++) {
      const s = this.row[i];
      if (s.moved || s.state !== 'stand') { s.moved = false; this.writeStem(i, s, d); }
    }
    const player = this.game.player;
    const target = this.firstFallen();
    if (target && !player.vehicle && !this.game.dead && player.position.distanceToSquared(_p.set(target.x, 0, CZ)) < 49) {
      const settled = target.age > 3;
      (this.game as any).interact?.offer({
        id: 'palm-flower-scatter', x: target.x, y: 1, z: CZ, r: 7, priority: 6,
        label: settled ? `Lift the settled stem - +${PAY.petty} dollars` : `Lift the first fallen stem - +${PAY.petty} dollars`,
        hold: settled ? 10 : 1,
        act: () => this.lift(target),
      });
    }
    const pd = Math.hypot(player.position.x - CX, player.position.z - CZ);
    this.setHud(pd < 18 ? `FLOWERS - lift the first fallen stem, ${this.lifts} lifts, ${Math.ceil(this.liveT)}s left` : '');
    (this.game as any).frameBlips?.push(this.blip);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      lifts: this.lifts, liveT: Math.round(this.liveT),
      fallen: this.row.filter((s) => s.state === 'fallen').length,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.float.rotation.set(0, 0, 0);
    this.game.gfx.scene.remove(this.group);
    this.floatGeo?.dispose();
    this.stems.dispose();
    this.heads.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).palmFlowerScatter;
  }
}
