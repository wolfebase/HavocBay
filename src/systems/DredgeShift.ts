import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { keyHint } from '../ui/KeyHint';

const CX = -1180, CZ = -740;
const NEAR = 300;
const GOAL = 4, SHIFT_TIME = 300;
const OPEN_H = 8, CLOSE_H = 18;
const DIP_X = CX - 14;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class DredgeShift implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private bucket = new THREE.Group();
  private cable!: THREE.Mesh;
  private loads: InstBatch;
  private splash: InstBatch;
  private dipRing: InstHandle;
  private fillBar: THREE.Mesh;
  private fillMat = mats.uniqueBasic({ color: 0x3ddc84, transparent: true, opacity: 0.9 });
  private disposed = false;
  private active = false;
  private phase: 'top' | 'lowering' | 'hoisting' = 'top';
  private bucketY = 0;
  private topY = 0;
  private bottomY = 0;
  private waterY = -0.6;
  private deckY = 0;
  private fill = 0;
  private loadsDone = 0;
  private left = 0;
  private penalty = 0;
  private tickAcc = 0;
  private splashT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3ddc84', size: 9 };

  constructor(private game: Game) {
    (game as any).dredgeShift = this;
    this.group.name = 'dredge-shift';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.resolveSpot();
    this.buildStatic();
    this.buildBucket();
    this.loads = inst.batch('box', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.1, 1.6), color: 0x8a6a40 });
    this.loads.visible = false;
    this.splash = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22), color: 0xbfe8ff });
    this.splash.visible = false;
    this.dipRing = inst.add('ring', { x: DIP_X, y: this.waterY + 0.08, z: CZ, scale: 2.4, color: 0x3ddc84, owner: this.group });
    this.fillBar = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.35), this.fillMat);
    this.fillBar.rotation.x = -Math.PI / 2;
    this.fillBar.position.set(DIP_X, this.waterY + 0.06, CZ + 3.4);
    this.fillBar.visible = false;
    this.group.add(this.fillBar);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* streamed out */ } return 0; }
  private waterAt(x: number, z: number): number { try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* streamed out */ } return -0.6; }
  private isWater(x: number, z: number): boolean { try { return this.game.city.isWater(x, z) === true; } catch { return false; } }

  private resolveSpot() {
    this.waterY = this.isWater(DIP_X, CZ) ? this.waterAt(DIP_X, CZ) : -0.6;
    const g = this.groundY(CX, CZ);
    this.deckY = Math.max(g, this.waterY + 1.3);
    this.topY = this.deckY + 9.5;
    this.bottomY = this.waterY - 3.2;
    this.bucketY = this.topY;
    this.blip.x = CX; this.blip.z = CZ;
  }

  private buildStatic() {
    const y = this.deckY;
    const hull: THREE.BufferGeometry[] = [];
    const deck: THREE.BufferGeometry[] = [];
    const addBox = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, yy: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, yy, z);
      list.push(g);
    };
    addBox(hull, 26, 1.6, 14, CX, y - 0.9, CZ);
    addBox(hull, 24, 0.8, 12, CX, y - 1.9, CZ);
    addBox(hull, 4, 2.2, 12, CX - 10, y - 0.4, CZ);
    addBox(hull, 4, 2.2, 12, CX + 10, y - 0.4, CZ);
    addBox(deck, 25, 0.35, 13, CX, y - 0.18, CZ);
    addBox(deck, 5, 1.1, 3, CX + 8, y + 0.55, CZ + 4);
    addBox(deck, 3, 0.8, 3, CX - 8, y + 0.4, CZ + 4);
    const hullGeo = mergeGeometries(hull, false);
    hull.forEach((g) => g.dispose());
    if (hullGeo) {
      const m = new THREE.Mesh(hullGeo, mats.std({ color: 0x2a4a5e, roughness: 0.6, metalness: 0.5 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    const deckGeo = mergeGeometries(deck, false);
    deck.forEach((g) => g.dispose());
    if (deckGeo) {
      const m = new THREE.Mesh(deckGeo, mats.look('wood'));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    const frame: THREE.BufferGeometry[] = [];
    const legL = new THREE.BoxGeometry(0.7, 11, 0.7).toNonIndexed(); legL.rotateZ(0.32); legL.translate(CX - 4.2, y + 5.2, CZ);
    const legR = new THREE.BoxGeometry(0.7, 11, 0.7).toNonIndexed(); legR.rotateZ(-0.32); legR.translate(CX + 4.2, y + 5.2, CZ);
    const cross = new THREE.BoxGeometry(12, 0.7, 0.7).toNonIndexed(); cross.translate(CX, y + 10.4, CZ);
    const winch = new THREE.BoxGeometry(1.6, 1.2, 1.6).toNonIndexed(); winch.translate(CX, y + 0.6, CZ - 4.5);
    frame.push(legL, legR, cross, winch);
    const frameGeo = mergeGeometries(frame, false);
    frame.forEach((g) => g.dispose());
    if (frameGeo) {
      const m = new THREE.Mesh(frameGeo, mats.std({ color: 0xd8a020, roughness: 0.45, metalness: 0.6 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    props.add(this.group, 'gantry', { x: CX + 3, y, z: CZ + 4.2, rotY: Math.PI / 2, text: 'DREDGE', color: 0x3ddc84 });
    props.add(this.group, 'crates', { x: CX + 9, y, z: CZ - 4, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'crates', { x: CX - 9, y, z: CZ - 4.4, rotY: -0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 11, y, z: CZ + 2, rotY: 0.1, color: 0x2a6fd8 });
    props.add(this.group, 'neon', { x: CX, y: y + 4.2, z: CZ + 6.6, text: 'DREDGE', color: 0x3ddc84 });
    props.add(this.group, 'lamp', { x: CX - 11, y, z: CZ + 5.4, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 11.5, y, z: CZ - 4.8, rotY: -Math.PI / 2, color: 0xffffff });
  }

  private buildBucket() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 1.7, 1.9).toNonIndexed(); body.translate(0, 0, 0);
    const rim = new THREE.BoxGeometry(2.15, 0.25, 2.15).toNonIndexed(); rim.translate(0, 0.95, 0);
    const tip = new THREE.ConeGeometry(1.25, 0.9, 4).toNonIndexed(); tip.rotateY(Math.PI / 4); tip.translate(0, -1.25, 0);
    const lug = new THREE.BoxGeometry(0.3, 0.5, 0.3).toNonIndexed(); lug.translate(0, 1.3, 0);
    parts.push(body, rim, tip, lug);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ color: 0xd8522a, roughness: 0.5, metalness: 0.5 }));
      m.castShadow = false;
      this.bucket.add(m);
    }
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), mats.std({ color: 0x222222, roughness: 0.7 }));
    this.cable.castShadow = false;
    this.group.add(this.cable);
    this.bucket.position.set(DIP_X, this.bucketY, CZ);
    this.group.add(this.bucket);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('DREDGE CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    if (!this.game.player || !this.game.hud) return;
    this.active = true;
    this.phase = 'top';
    this.fill = 0;
    this.loadsDone = 0;
    this.left = SHIFT_TIME;
    this.penalty = 0;
    this.bucketY = this.topY;
    this.loads.visible = false;
    this.game.hud.toast('DREDGE SHIFT', `Haul ${GOAL} loads in ${SHIFT_TIME / 60} min - pays ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'dredge-shift', text: 'Dredge shift: haul 4 loads' });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.phase = 'top';
    this.fill = 0;
    this.bucketY = this.topY;
    this.penalty = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'dredge-shift' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound() { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(CX, this.deckY + 2, CZ) }); }

  private burst() {
    this.splash.visible = true;
    this.splashT = 0.6;
    for (let i = 0; i < 12; i++) {
      _m.makeTranslation(DIP_X + (Math.sin(i * 2.4) * 1.4), this.waterY + 0.3 + (i % 3) * 0.35, CZ + Math.cos(i * 1.7) * 1.4);
      this.splash.setMatrixAt(i, _m);
      this.splash.setColorAt(i, _c.setHex(0xbfe8ff));
    }
  }

  private splashOut(reason: string) {
    this.fill = 0;
    this.penalty = 10;
    this.burst();
    this.game.hud.toast(reason, 'Splash-out: bucket locked for 10 seconds');
    this.sound();
  }

  private hoist() {
    if (!this.active || this.phase === 'hoisting' || this.phase === 'top') return;
    if (this.bucketY > this.waterY + 0.4) { this.phase = 'hoisting'; return; }
    if (this.fill < 1) {
      this.game.hud.toast('EMPTY HOIST', 'Bucket was not full: 10 seconds lost');
      this.penalty = 10;
      this.fill = 0;
      this.phase = 'hoisting';
      this.sound();
      return;
    }
    this.phase = 'hoisting';
  }

  private lower() {
    if (!this.active || this.phase !== 'top' || this.penalty > 0) return;
    this.phase = 'lowering';
    this.fill = 0;
  }

  private updateLoads() {
    this.loads.visible = this.loadsDone > 0;
    for (let i = 0; i < GOAL; i++) {
      const on = i < this.loadsDone;
      _m.makeTranslation(CX + 7.6, this.deckY + 0.6 + Math.floor(i / 2) * 1.15, CZ + 3.4 + (i % 2) * 1.9);
      this.loads.setMatrixAt(i, _m);
      this.loads.handles[i]?.setVisible(on);
    }
  }

  private finish(ok: boolean) {
    const loads = this.loadsDone;
    this.active = false;
    this.phase = 'top';
    this.bucketY = this.topY;
    this.fill = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dredge-shift' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dredge shift' });
      this.game.hud.toast('SHIFT DONE', `+${PAY.job} dollars for ${loads} loads`);
    } else {
      this.game.hud.toast('SHIFT OVER', `Only ${loads} of ${GOAL} loads hauled`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.penalty > 0) this.penalty -= d;
    if (this.splashT > 0) { this.splashT -= d; if (this.splashT <= 0) this.splash.visible = false; }
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) this.finish(this.loadsDone >= GOAL);
      else this.stepBucket(d);
    }
    this.bucket.position.set(DIP_X, this.bucketY, CZ);
    const cableLen = Math.max(0.2, this.topY - this.bucketY);
    this.cable.scale.set(1, cableLen, 1);
    this.cable.position.set(DIP_X, this.topY - cableLen / 2, CZ);
    this.dipRing.set(DIP_X, this.waterY + 0.08, CZ, this.active && this.phase !== 'top' ? 2.8 : 2.4);
    this.fillBar.visible = this.active && this.phase !== 'top';
    if (this.fillBar.visible) {
      this.fillBar.scale.x = Math.max(0.02, this.fill);
      this.fillMat.color.setHex(this.fill >= 1 ? 0x3ddc84 : this.fill > 0.5 ? 0xffd23f : 0xff8844);
    }
    const p = this.game.player?.position;
    if (p && !this.game.dead && dx * dx + dz * dz < 340 * 340) {
      const nearDeck = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
      const vehOk = !!(this.game as any).vehicles?.length;
      if (nearDeck || (vehOk && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 120)) {
        const inter = (this.game as any).interact;
        if (!this.active) {
          if (this.open()) inter?.offer({ id: 'dredge-start', x: CX, y: this.deckY + 1, z: CZ, r: 7, priority: 3, vehicleOk: true, label: `Start dredge shift - ${PAY.job} dollars`, act: () => this.start() });
          else inter?.offer({ id: 'dredge-closed', x: CX, y: this.deckY + 1, z: CZ, r: 7, priority: 3, vehicleOk: true, label: `Dredge closed - opens ${OPEN_H}:00`, act: () => {} });
        } else if (this.phase === 'top') {
          inter?.offer({ id: 'dredge-lower', x: CX, y: this.deckY + 1, z: CZ, r: 7, priority: 3, vehicleOk: true, label: `Lower bucket - ${keyHint('S', true)} to dip slow`, act: () => this.lower() });
        } else if (this.phase === 'lowering') {
          inter?.offer({ id: 'dredge-hoist', x: CX, y: this.deckY + 1, z: CZ, r: 7, priority: 3, vehicleOk: true, label: this.fill >= 1 ? 'Hoist full bucket' : `Hoist bucket - fill ${Math.round(this.fill * 100)}%`, act: () => this.hoist() });
        }
      }
    }
    if (this.active) this.game.frameBlips.push(this.blip);
    else if (this.open()) this.game.frameBlips.push(this.blip);
  }

  private stepBucket(d: number) {
    if (this.phase === 'lowering') {
      const stick = this.game.input?.axis('KeyW', 'KeyS') ?? 0;
      const speed = Math.max(0.4, Math.min(4.2, 1.9 - stick * 1.5));
      this.bucketY = Math.max(this.bottomY, this.bucketY - speed * d);
      const submerged = this.bucketY < this.waterY - 0.3;
      if (submerged && speed < 1.2) this.fill = Math.min(1, this.fill + d * 0.4);
      else if (submerged && speed > 2.6 && this.fill > 0.05) { this.fill = Math.max(0, this.fill - d * 0.6); if (this.fill <= 0.01 && speed > 3.4) this.burst(); }
      if (this.bucketY <= this.bottomY + 0.01) {
        if (this.fill >= 1) this.game.hud.toast('BUCKET FULL', 'Hoist it now');
        else { this.splashOut('SPLASHED OUT'); this.phase = 'hoisting'; }
      }
    } else if (this.phase === 'hoisting') {
      this.bucketY += 2.6 * d;
      if (this.bucketY >= this.topY) {
        this.bucketY = this.topY;
        this.phase = 'top';
        if (this.fill >= 1) {
          this.loadsDone++;
          this.fill = 0;
          this.updateLoads();
          this.game.hud.toast('LOAD HAULED', `${this.loadsDone} of ${GOAL} loads`);
          this.sound();
          if (this.loadsDone >= GOAL) { this.finish(true); return; }
        } else this.fill = 0;
      }
    }
    this.tickAcc += d;
    if (this.tickAcc < 0.1) return;
    this.tickAcc = 0;
    const fillPct = Math.round(this.fill * 100);
    if (this.penalty > 0) this.setHud(`DREDGE ${this.loadsDone}/${GOAL} - bucket locked ${Math.ceil(this.penalty)}s`);
    else if (this.phase === 'lowering') this.setHud(`DREDGE ${this.loadsDone}/${GOAL} - fill ${fillPct}% - dip slow`);
    else if (this.phase === 'hoisting') this.setHud(`DREDGE ${this.loadsDone}/${GOAL} - hoisting`);
    else this.setHud(`DREDGE ${this.loadsDone}/${GOAL} - ${Math.ceil(this.left)}s left - lower bucket`);
  }

  debug() {
    const cam = this.game.gfx?.camera?.position;
    const visible = this.group.visible && (!cam || cam.distanceToSquared(_v.set(CX, 0, CZ)) < NEAR * NEAR);
    return { active: this.active, visible, phase: this.phase, fill: Math.round(this.fill * 100), loads: this.loadsDone, left: Math.ceil(this.left), waterY: this.waterY, deckY: this.deckY, vehicles: (this.game as any).vehicles?.length ?? 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.fillMat.dispose();
    this.loads.dispose();
    this.splash.dispose();
    this.dipRing.remove();
    this.hud?.remove();
    delete (this.game as any).dredgeShift;
  }
}
