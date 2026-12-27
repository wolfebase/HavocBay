// clearing: 60
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -383, CZ = -916;
const GY = 56.6;
const NEED = 6, NBOX = 12;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _cA = new THREE.Color(0xc98a2e), _cB = new THREE.Color(0x8a5a33);
const _e = new THREE.Euler();

export class NorthForestLogChuteWreck implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private downX = 0.4;
  private downZ = 1;
  private yaw = 0;
  private boxes: InstBatch | null = null;
  private ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0xffc23f, owner: null, visible: true });
  private lampMat = mats.unique({ color: 0x3a2c14, emissive: 0xffb62e, emissiveIntensity: 0.4, roughness: 0.5 });
  private lampHead: THREE.Mesh | null = null;
  private lampPole: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private van: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private live = false;
  private phase: 'tip' | 'list' | 'level' | 'done' = 'done';
  private phaseT = 0;
  private remain = 0;
  private roll = 0;
  private grabs = 0;
  private bx: number[] = [];
  private bz: number[] = [];
  private by: number[] = [];
  private brow: number[] = [];
  private taken: boolean[] = [];
  private tickAcc = 0;
  private lastAuto = -1e9;
  private nextAuto = 0;
  private blip = { x: CX, z: CZ, color: '#ffc23f', size: 8 };

  constructor(private game: Game) {
    (game as any).northForestLogChuteWreck = this;
    this.nextAuto = game.time + 360;
    this.group.name = 'north-forest-log-chute-wreck';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    const hx = this.groundY(CX + 6, CZ) - this.groundY(CX - 6, CZ);
    const hz = this.groundY(CX, CZ + 6) - this.groundY(CX, CZ - 6);
    const len = Math.hypot(hx, hz) || 1;
    this.downX = -hx / len; this.downZ = -hz / len;
    if (Math.hypot(this.downX, this.downZ) < 0.1) { this.downX = 0.4; this.downZ = 1; }
    const dl = Math.hypot(this.downX, this.downZ); this.downX /= dl; this.downZ /= dl;
    this.yaw = Math.atan2(this.downX, this.downZ);
    this.ring.set(CX, this.gy + 0.06, CZ, 3);
    this.buildStatic();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.gy;
  }

  private buildStatic() {
    const g = this.gy;
    props.add(this.group, 'sign', { x: CX - 6, z: CZ - 4, rotY: 0.5, text: 'CHUTE', color: 0xd8a02a });
    props.add(this.runGroup, 'floodlight', { x: CX + 7, z: CZ + 5, rotY: -2.4, color: 0xffc23f });
    props.add(this.runGroup, 'cones', { x: CX + 5, z: CZ - 6, rotY: 0.4, color: 0xb04a24 });
    this.lampPole = inst.add('pole', { x: CX - 4.5, y: g, z: CZ + 5.5, sy: 3.2, sx: 0.09, sz: 0.09, color: 0x8a8578, owner: this.runGroup });
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.3, 0.9), this.lampMat);
    head.position.set(CX - 4.5, g + 3.35, CZ + 5.5); head.rotation.y = 0.6; head.castShadow = false;
    this.runGroup.add(head); this.lampHead = head;
    this.boxes = inst.batch('box', NBOX, { owner: this.group, base: new THREE.Matrix4().makeScale(0.72, 0.72, 0.72) });
    this.boxes.visible = false;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.phase = 'tip'; this.phaseT = 0; this.roll = 0;
    this.remain = 60 + Math.random() * 30; this.grabs = 0;
    this.nextAuto = this.game.time + 360;
    this.taken = new Array(NBOX).fill(false);
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(CX, this.gy + 1.1, CZ), this.yaw, 0x9a5a2a);
      v.input.handbrake = true;
      v.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      this.van = v;
    } catch { this.van = null; }
    for (let i = 0; i < NBOX; i++) {
      const side = i % 2 ? 1 : -1;
      this.bx[i] = CX + side * (1.2 + (i % 3) * 0.8) + (i * 0.37 % 1 - 0.5) * 0.5;
      this.bz[i] = CZ - 2.2 + (i >> 1) * 0.9;
      this.brow[i] = (i * 0.83) % 1.2;
      this.by[i] = this.groundY(this.bx[i], this.bz[i]) + 0.4;
    }
    this.placeBoxes();
    if (this.boxes) this.boxes.visible = true;
    this.runGroup.visible = true;
    this.ring.setVisible(true);
    this.ring.set(CX, this.gy + 0.06, CZ, 3);
    try {
      const d = new CharacterModel(MODELS.man);
      d.applyLook(randomLook('worker', false, () => 0.31));
      d.object.position.set(CX + 2.6, this.groundY(CX + 2.6, CZ + 2), CZ + 2);
      d.object.rotation.y = Math.atan2(CX - (CX + 2.6), CZ - (CZ + 2));
      d.whenReady.then(() => d.play('idle', 0)).catch(() => {});
      this.group.add(d.object);
      this.driver = d;
    } catch { this.driver = null; }
    this.game.hud.toast('LOG CHUTE WRECK', 'Grab boxes while the van lists');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    this.setHud('Wreck! 0/6 boxes - wait for the list');
  }

  stop() { this.end(false); }

  private end(won: boolean) {
    if (!this.live && !this.van) { this.live = false; this.runGroup.visible = false; return; }
    this.live = false; this.phase = 'done';
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'north forest log chute salvage' });
      this.game.hud.toast('LOAD SAVED', `+${PAY.job} dollars`);
    } else if (this.grabs > 0) {
      this.game.hud.toast('WRECK OVER', `${this.grabs} of ${NEED} boxes saved`);
    }
    this.cleanupVan();
    this.runGroup.visible = false;
    if (this.boxes) this.boxes.visible = false;
    this.ring.setVisible(true);
    this.ring.set(CX, this.gy + 0.06, CZ, 3);
    this.setHud('');
  }

  private cleanupVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    if (this.driver) { this.group.remove(this.driver.object); this.driver = null; }
  }

  private placeBoxes() {
    if (!this.boxes) return;
    for (let i = 0; i < NBOX; i++) {
      if (this.taken[i]) { _m.makeScale(0.001, 0.001, 0.001); this.boxes.setMatrixAt(i, _m); continue; }
      _m.compose(_p.set(this.bx[i], this.by[i], this.bz[i]), _q.setFromAxisAngle(_up, this.brow[i]), _s.set(1, 1, 1));
      this.boxes.setMatrixAt(i, _m);
      this.boxes.setColorAt(i, i % 3 ? _cA : _cB);
    }
    (this.boxes as any).instanceMatrix.needsUpdate = true;
  }

  private grab(i: number) {
    if (!this.live || this.taken[i]) return;
    this.taken[i] = true; this.grabs++;
    if (this.phase !== 'list') {
      this.remain = Math.max(5, this.remain - 10);
      this.game.hud.toast('LEVEL VAN', 'Grabbed for 10 s lost - wait for the list');
    } else {
      this.game.hud.toast('BOX SAVED', `${this.grabs}/${NEED} - the list is paying`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(this.bx[i], this.by[i], this.bz[i]) });
    this.placeBoxes();
    if (this.grabs >= NEED) this.end(true);
  }

  private tick(dt: number) {
    this.phaseT += dt; this.remain -= dt;
    if (this.remain <= 0) { this.end(false); return; }
    if (this.phase === 'tip') {
      this.roll += (1.32 - this.roll) * Math.min(1, dt * 1.4);
      if (this.phaseT > 2.6) { this.phase = 'list'; this.phaseT = 0; }
    } else if (this.phase === 'list') {
      this.roll += (1.32 - this.roll) * Math.min(1, dt * 2);
      for (let i = 0; i < NBOX; i++) {
        if (this.taken[i]) continue;
        const d = Math.hypot(this.bx[i] - CX, this.bz[i] - CZ);
        if (d > 10.5) continue;
        this.bx[i] += this.downX * dt * 1.4; this.bz[i] += this.downZ * dt * 1.4;
        this.by[i] = this.groundY(this.bx[i], this.bz[i]) + 0.4;
        this.brow[i] += dt * 0.8;
      }
      this.placeBoxes();
      if (this.phaseT > 6) { this.phase = 'level'; this.phaseT = 0; }
    } else if (this.phase === 'level') {
      this.roll += (0.12 - this.roll) * Math.min(1, dt * 1.2);
      if (this.phaseT > 4) { this.phase = 'list'; this.phaseT = 0; }
    }
    if (this.van && !this.van.destroyed) {
      _e.set(0, this.yaw, this.roll, 'YXZ'); _q.setFromEuler(_e);
      try {
        this.van.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
        this.van.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.van.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        const t = this.van.body.translation();
        this.van.body.setTranslation({ x: t.x, y: Math.max(t.y, this.gy + 0.6 + this.roll * 0.5), z: t.z }, true);
      } catch { /* body gone */ }
    }
    const listing = this.phase === 'list' || this.phase === 'tip';
    this.lampMat.emissiveIntensity = listing ? 2.2 : 0.35;
    this.setHud(`${listing ? 'LISTING' : 'LEVEL'} - ${this.grabs}/${NEED} boxes - ${Math.ceil(this.remain)}s`);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < 320 * 320;
    if (!this.group.visible) return;
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (this.game.time - this.lastAuto > 360 && h >= 9 && h <= 18 && this.game.time >= this.nextAuto) {
        this.lastAuto = this.game.time; this.start();
      }
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 && h >= 9 && h <= 18) {
        (this.game as any).interact?.offer({
          id: 'north-forest-log-chute-wreck', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
          label: 'Check the log chute wreck', act: () => this.start(),
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.tickAcc += dt;
    while (this.tickAcc >= 0.1) { this.tickAcc -= 0.1; this.tick(0.1); if (!this.live) break; }
    if (!this.live) return;
    if (this.driver && dx * dx + dz * dz < 120 * 120) this.driver.update(dt);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bd = 16;
      for (let i = 0; i < NBOX; i++) {
        if (this.taken[i]) continue;
        const d2 = (p.x - this.bx[i]) ** 2 + (p.z - this.bz[i]) ** 2;
        if (d2 < bd) { bd = d2; best = i; }
      }
      if (best >= 0) {
        const listing = this.phase === 'list' || this.phase === 'tip';
        (this.game as any).interact?.offer({
          id: 'north-forest-log-chute-box', x: this.bx[best], y: this.by[best], z: this.bz[best], r: 4, priority: 4,
          label: listing ? `Grab box ${this.grabs + 1}/${NEED} - it is sliding` : `Grab box ${this.grabs + 1}/${NEED} - level van, 10 s lost`,
          act: () => this.grab(best),
        });
      }
    }
  }

  busy() { return this.live; }
  debug() { return { active: this.live, visible: this.group.visible, grabs: this.grabs, phase: this.phase, listing: this.phase === 'list' || this.phase === 'tip', remain: Math.round(this.remain) }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.end(false);
    this.game.gfx.scene.remove(this.group);
    this.boxes?.dispose();
    this.ring.remove();
    this.lampPole?.remove();
    this.lampHead?.geometry.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).northForestLogChuteWreck;
  }
}
