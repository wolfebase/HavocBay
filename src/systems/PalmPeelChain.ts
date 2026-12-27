import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 480, CZ = 68;
const KERB_X = 482.4; // peels roll toward the street but never cross the pavement edge
const NEAR = 300;
const N_PEELS = 8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

type PeelState = 'hidden' | 'waiting' | 'rolling' | 'stopped' | 'cleared';
interface Peel { x: number; z: number; speed: number; state: PeelState; moved: boolean; spin: number }

/** Palm Flats kerb: a fruit cart tips and 8 peels chain east toward the lane.
 *  One peel rolling knocks the next, so stopping the first rolling peel kills the whole chain. */
export class PalmPeelChain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private cart = new THREE.Group();
  private cartGeos: THREE.BufferGeometry[] = [];
  private batch: InstBatch;
  private ring;
  private vendor: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private duration = 75;
  private waveT = 0;
  private tipT = 0; // 0 upright .. 1 tipped
  private nextAuto = 12;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private chainAcc = 0;
  private stops = 0;
  private peels: Peel[] = [];

  constructor(private game: Game) {
    (game as any).palmPeelChain = this;
    this.group.name = 'palm-peel-chain';
    this.runGroup.name = 'palm-peel-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildCart();
    this.runGroup.add(this.cart);
    props.add(this.group, 'sign', { x: 477, z: 68, rotY: Math.PI / 2, text: 'FRUIT', color: 0xff6a5e });
    this.batch = inst.batch('sphere', N_PEELS, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    this.batch.visible = false;
    for (let i = 0; i < N_PEELS; i++) {
      this.peels.push({ x: 476.8 + i * 0.8, z: CZ + ((i % 3) - 1) * 0.25, speed: 0, state: 'hidden', moved: true, spin: i * 1.3 });
      this.batch.setColorAt(i, new THREE.Color(i % 2 ? 0xffd23f : 0xffb03a));
    }
    this.vendor = new CharacterModel(MODELS.man);
    this.vendor.applyLook(randomLook('worker', true, () => 0.42));
    this.vendor.object.position.set(479, 0, 68.9);
    this.vendor.object.rotation.y = Math.PI / 2;
    this.vendor.whenReady.then(() => { if (!this.disposed) this.vendor.play('idle', 0); }).catch(() => {});
    this.runGroup.add(this.vendor.object);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildCart() {
    const wood: THREE.BufferGeometry[] = [], coral: THREE.BufferGeometry[] = [], turq: THREE.BufferGeometry[] = [], fruit: THREE.BufferGeometry[] = [];
    const add = (arr: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); arr.push(g.toNonIndexed());
    };
    add(wood, new THREE.BoxGeometry(1.9, 0.12, 1.2), 0, 0.85, 0);
    add(wood, new THREE.BoxGeometry(1.9, 0.5, 0.08), 0, 1.15, 0.56);
    add(wood, new THREE.BoxGeometry(1.9, 0.5, 0.08), 0, 1.15, -0.56);
    add(wood, new THREE.BoxGeometry(0.08, 0.5, 1.2), -0.91, 1.15, 0);
    add(wood, new THREE.BoxGeometry(0.08, 0.5, 1.2), 0.91, 1.15, 0);
    add(wood, new THREE.BoxGeometry(0.12, 0.85, 0.12), -0.85, 0.42, 0.5);
    add(wood, new THREE.BoxGeometry(0.12, 0.85, 0.12), -0.85, 0.42, -0.5);
    add(wood, new THREE.BoxGeometry(0.12, 0.85, 0.12), 0.85, 0.42, 0.5);
    add(wood, new THREE.BoxGeometry(0.12, 0.85, 0.12), 0.85, 0.42, -0.5);
    add(wood, new THREE.BoxGeometry(1.7, 0.1, 0.9), -0.1, 1.45, 0); // crate floor
    add(turq, new THREE.CylinderGeometry(0.34, 0.34, 0.12, 14), -0.6, 0.36, 0);
    add(turq, new THREE.CylinderGeometry(0.34, 0.34, 0.12, 14), 0.6, 0.36, 0);
    add(turq, new THREE.BoxGeometry(1.6, 0.22, 1.0), 0, 0.98, 0);
    add(coral, new THREE.BoxGeometry(2.3, 0.08, 1.5), 0, 2.45, 0, 0, 0, 0.06);
    add(coral, new THREE.BoxGeometry(0.08, 0.55, 0.08), -1.0, 2.15, 0.6);
    add(coral, new THREE.BoxGeometry(0.08, 0.55, 0.08), -1.0, 2.15, -0.6);
    add(coral, new THREE.BoxGeometry(0.08, 0.55, 0.08), 1.0, 2.15, 0.6);
    add(coral, new THREE.BoxGeometry(0.08, 0.55, 0.08), 1.0, 2.15, -0.6);
    add(coral, new THREE.BoxGeometry(0.9, 0.16, 0.7), -0.45, 1.55, 0); // crate
    add(coral, new THREE.BoxGeometry(0.9, 0.16, 0.7), 0.5, 1.55, 0.1);
    for (let i = 0; i < 6; i++) add(fruit, new THREE.SphereGeometry(0.13, 10, 8), -0.6 + (i % 3) * 0.45, 1.68, -0.2 + Math.floor(i / 3) * 0.4);
    for (let i = 0; i < 4; i++) add(fruit, new THREE.SphereGeometry(0.11, 10, 8), 0.15 + (i % 2) * 0.4, 1.7, -0.15 + Math.floor(i / 2) * 0.35);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.cartGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.cart.add(mesh);
    };
    mk(wood, mats.std({ color: 0xc98a4a, roughness: 0.85 }));
    mk(turq, mats.std({ color: 0x2ec4b6, roughness: 0.5, metalness: 0.25 }));
    mk(coral, mats.std({ color: 0xff6a5e, roughness: 0.7 }));
    mk(fruit, mats.std({ color: 0xffc93c, roughness: 0.45 }));
    this.cart.position.set(CX - 0.5, 0, CZ);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.runGroup.visible = true;
    this.duration = 60 + Math.random() * 30;
    this.liveT = this.duration;
    this.waveT = 0;
    this.launchWave();
    this.game.hud.toast('FRUIT CART TIPPED', 'Stop the first peel to kill the chain');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    this.tipT = 0;
    this.cart.rotation.set(0, 0, 0);
    for (const p of this.peels) { p.state = 'hidden'; p.speed = 0; p.moved = true; }
    this.batch.visible = false;
    this.ring.setVisible(true);
    this.setHud('');
  }

  busy() { return this.live; }

  private launchWave() {
    this.tipT = 0.001; // start tip animation
    for (let i = 0; i < this.peels.length; i++) {
      const p = this.peels[i];
      p.x = 476.8 + i * 0.8; p.z = CZ + ((i % 3) - 1) * 0.25; p.speed = 0;
      p.state = i === 0 ? 'rolling' : 'waiting'; p.moved = true;
    }
    this.peels[0].speed = 1.9;
    this.batch.visible = true;
  }

  private chainCheck() {
    for (let i = 0; i < this.peels.length; i++) {
      const p = this.peels[i];
      if (p.state !== 'rolling') continue;
      for (let j = i + 1; j < this.peels.length; j++) {
        const n = this.peels[j];
        if (n.state === 'waiting' && Math.abs(n.x - p.x) < 0.65 && Math.abs(n.z - p.z) < 0.6) {
          n.state = 'rolling'; n.speed = Math.max(1.4, p.speed); n.moved = true;
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_light_001.ogg', { volume: 0.3, position: new THREE.Vector3(n.x, 0.3, n.z) });
          break;
        }
      }
    }
  }

  private targetPeel(): Peel | null {
    for (const p of this.peels) if (p.state === 'rolling') return p;
    for (const p of this.peels) if (p.state === 'stopped') return p;
    return null;
  }

  private stopPeel(target: Peel) {
    if (target.state === 'rolling') {
      target.state = 'stopped'; target.speed = 0; target.moved = true;
      this.stops++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'peel chain stopped' });
      this.game.hud.toast('PEEL STOPPED', `+${PAY.petty} dollars - chain broken`);
      if (this.stops % 6 === 0) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six chain stops' });
        this.game.hud.toast('CHAIN CHAMP', `+${PAY.job} dollars for six stops`);
      }
    } else {
      target.state = 'cleared'; target.moved = true;
      this.stops++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'late peel cleared' });
      this.game.hud.toast('LATE PEEL CLEARED', `+${PAY.petty} dollars`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(target.x, 0.5, target.z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.runGroup.visible = this.live;
    this.ring.setVisible(true);
    const d = Math.min(dt, 0.05);
    if (this.live && cam.distanceToSquared(_p.set(this.vendor.object.position.x, 0, this.vendor.object.position.z)) < 120 * 120) this.vendor.update(d);
    if (!this.live) {
      this.nextAuto -= d;
      if (this.nextAuto <= 0) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 10 && h < 20) this.start();
        else this.nextAuto = 30;
      }
      this.setHud('');
      this.blipFrame();
      return;
    }
    this.liveT -= d;
    if (this.liveT <= 0) { this.stop(); this.nextAuto = 360; return; }
    // cart tip animation: tip out over 0.4 s, hold, then back up
    if (this.tipT > 0 && this.tipT < 1.2) {
      this.tipT += d / 0.4;
      const a = this.tipT < 1 ? -0.38 * this.tipT : -0.38 * Math.max(0, 1 - (this.tipT - 1) / 0.6);
      this.cart.rotation.z = a;
      if (this.tipT >= 1.6) { this.tipT = 0; this.cart.rotation.z = 0; }
    }
    this.waveT += d;
    if (this.waveT > 11) { this.waveT = 0; this.launchWave(); }
    this.chainAcc += d;
    if (this.chainAcc >= 0.1) { this.chainAcc = 0; this.chainCheck(); }
    for (let i = 0; i < this.peels.length; i++) {
      const p = this.peels[i];
      if (p.state === 'rolling') {
        p.x += p.speed * d;
        p.speed -= 0.28 * d;
        p.spin += d * p.speed * 3;
        if (p.x >= KERB_X) { p.x = KERB_X; p.state = 'stopped'; p.speed = 0; }
        else if (p.speed < 0.18) { p.state = 'stopped'; p.speed = 0; }
        p.moved = true;
      }
      if (p.moved) {
        p.moved = false;
        if (p.state === 'cleared' || p.state === 'hidden') {
          _m.makeTranslation(-999, -999, -999);
        } else {
          _q.setFromAxisAngle(_p.set(0, 0, 1), p.spin);
          _m.compose(_p.set(p.x, 0.14, p.z), _q, _s);
        }
        this.batch.setMatrixAt(i, _m);
      }
    }
    const player = this.game.player;
    const target = this.targetPeel();
    if (target && !player.vehicle && !this.game.dead && player.position.distanceToSquared(_p.set(target.x, 0, target.z)) < 49) {
      const rolling = target.state === 'rolling';
      (this.game as any).interact?.offer({
        id: 'palm-peel-chain', x: target.x, y: 1, z: target.z, r: 7, priority: 6,
        label: rolling ? `Stop the first peel - +${PAY.petty} dollars` : `Clear the stopped peel - +${PAY.petty} dollars`,
        hold: rolling ? 1 : 10,
        act: () => this.stopPeel(target),
      });
    }
    const pd = Math.hypot(player.position.x - CX, player.position.z - CZ);
    this.setHud(pd < 16 ? `PEEL CHAIN - stop the first peel, ${Math.ceil(this.liveT)}s left` : '');
    this.blipFrame();
  }

  private blipFrame() {
    (this.game as any).frameBlips?.push(this.blip);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      stops: this.stops, liveT: Math.round(this.liveT),
      rolling: this.peels.filter((p) => p.state === 'rolling').length,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.cartGeos) g.dispose();
    this.batch.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).palmPeelChain;
  }
}
