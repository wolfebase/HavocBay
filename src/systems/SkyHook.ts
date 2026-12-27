import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -800, CZ = -1800;
const NEAR = 300;
const RUN_TIME = 240, TOTAL = 6, DROP_EVERY = 13;
const L = 9; // pendulum length from trolley pivot
const RAIL = 11; // trolley travel, metres each way from centre
const CATCH_R = 2.6;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return flat(g);
}

export class SkyHook implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 46.3;
  private disposed = false;
  private active = false;
  private runT = 0;
  private catches = 0;
  private dropped = 0;
  private left = TOTAL;
  private nextDrop = 4;
  private penaltyT = 0;
  private tipMeter = 0;
  private theta = 0.12;
  private omega = 0;
  private trolleyX = 0;
  private crateState: 'none' | 'falling' | 'done' = 'none';
  private crateX = 0;
  private crateZ = 0;
  private crateY = 0;
  private crateVy = 0;
  private crateSpin = 0;
  private banked = 0;
  private trolley = new THREE.Group();
  private cable!: THREE.Mesh;
  private load = new THREE.Group();
  private loadBox!: THREE.Mesh;
  private ring!: InstHandle;
  private targetMark!: InstHandle;
  private crates!: InstBatch;
  private riggers: CharacterModel[] = [];
  private riggerPos: { x: number; z: number }[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).skyHook = this;
    this.group.name = 'sky-hook';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const gy = this.gy;
    const steel: THREE.BufferGeometry[] = [];
    // two lattice legs, girder along X, cross braces
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      steel.push(part(new THREE.BoxGeometry(0.5, 11, 0.5), CX + sx * 1.4, gy + 5.5, CZ + sz * 1.4));
    }
    steel.push(part(new THREE.BoxGeometry(0.4, 0.4, 2.8), CX - 1.4, gy + 4, CZ));
    steel.push(part(new THREE.BoxGeometry(0.4, 0.4, 2.8), CX + 1.4, gy + 4, CZ));
    steel.push(part(new THREE.BoxGeometry(0.4, 0.4, 2.8), CX - 1.4, gy + 8, CZ));
    steel.push(part(new THREE.BoxGeometry(0.4, 0.4, 2.8), CX + 1.4, gy + 8, CZ));
    for (const sx of [-1, 1]) {
      steel.push(part(new THREE.BoxGeometry(0.18, 7.8, 0.18), CX + sx * 1.4, gy + 5.5, CZ, 0, 0, 0));
      steel.push(part(new THREE.CylinderGeometry(0.09, 0.09, 8.2, 6), CX + sx * 1.4, gy + 5.5, CZ, 0, 0, 0.36));
      steel.push(part(new THREE.CylinderGeometry(0.09, 0.09, 8.2, 6), CX + sx * 1.4, gy + 5.5, CZ, 0, 0, -0.36));
    }
    steel.push(part(new THREE.BoxGeometry(28, 0.7, 1.2), CX, gy + 11.4, CZ));
    steel.push(part(new THREE.BoxGeometry(28, 0.5, 0.3), CX, gy + 10.6, CZ - 0.55));
    steel.push(part(new THREE.BoxGeometry(28, 0.5, 0.3), CX, gy + 10.6, CZ + 0.55));
    for (let i = 0; i < 7; i++) steel.push(part(new THREE.CylinderGeometry(0.08, 0.08, 1.7, 6), CX - 12 + i * 4, gy + 11.05, CZ, 0, 0, 1.1));
    // rails along X at both sides
    for (const sz of [-1, 1]) {
      steel.push(part(new THREE.BoxGeometry(30, 0.5, 0.5), CX, gy + 0.25, CZ + sz * 5.5));
      for (let i = 0; i < 8; i++) steel.push(part(new THREE.BoxGeometry(0.4, 0.2, 1.4), CX - 14 + i * 4, gy + 0.1, CZ + sz * 5.5));
    }
    // cab at rail end
    steel.push(part(new THREE.BoxGeometry(3, 2.6, 2.6), CX - 15.5, gy + 1.3, CZ + 3.5));
    steel.push(part(new THREE.BoxGeometry(3.2, 0.2, 2.8), CX - 15.5, gy + 2.7, CZ + 3.5));
    steel.push(part(new THREE.BoxGeometry(2.6, 1.1, 2.7), CX - 15.5, gy + 1.9, CZ + 3.5));
    const geo = mergeGeometries(steel, false); steel.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0xd8572a, roughness: 0.55, metalness: 0.45 }));
      m.castShadow = true; m.receiveShadow = true; this.group.add(m);
    }
    const winMat = mats.basic({ color: 0x9fd4e8 });
    const winGeo = new THREE.BoxGeometry(2.4, 1, 0.1); this.myGeos.push(winGeo);
    const win = new THREE.Mesh(winGeo, winMat); win.position.set(CX - 15.5, gy + 1.9, CZ + 3.5 + 1.38); this.group.add(win);
    // landing pad + ring
    const padGeo = new THREE.BoxGeometry(9, 0.3, 7); this.myGeos.push(padGeo);
    const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x7d8291, roughness: 0.95 }));
    pad.position.set(CX, gy + 0.15, CZ + 8); pad.receiveShadow = true; this.group.add(pad);
    this.ring = inst.add('ring', { x: CX, y: gy + 0.35, z: CZ + 8, scale: CATCH_R, color: 0xffd23f, owner: this.group });
    this.targetMark = inst.add('shadow', { x: CX, y: gy + 0.36, z: CZ + 8, scale: 1.6, color: 0xff4444, owner: this.group });
    this.targetMark.setVisible(false);
    // trolley (moving part, own group)
    const trolleyParts: THREE.BufferGeometry[] = [];
    trolleyParts.push(part(new THREE.BoxGeometry(2.4, 1, 1.6), 0, 0, 0));
    trolleyParts.push(part(new THREE.CylinderGeometry(0.55, 0.55, 1.7, 12), 0, -0.6, 0, Math.PI / 2));
    trolleyParts.push(part(new THREE.BoxGeometry(1.8, 0.3, 1.2), 0, 0.6, 0));
    const tg = mergeGeometries(trolleyParts, false); trolleyParts.forEach((g) => g.dispose());
    if (tg) { this.myGeos.push(tg); const tm = new THREE.Mesh(tg, mats.std({ color: 0x3f4756, roughness: 0.4, metalness: 0.7 })); this.trolley.add(tm); }
    this.trolley.position.set(CX, gy + 10.6, CZ);
    this.group.add(this.trolley);
    // cable + swinging load
    const cableGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 6); this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.6 }));
    this.group.add(this.cable);
    const loadParts: THREE.BufferGeometry[] = [];
    loadParts.push(part(new THREE.BoxGeometry(1.5, 1.5, 1.5), 0, 0, 0));
    loadParts.push(part(new THREE.BoxGeometry(1.55, 0.18, 1.55), 0, 0.82, 0));
    loadParts.push(part(new THREE.BoxGeometry(0.18, 1.5, 1.55), -0.7, 0, 0));
    loadParts.push(part(new THREE.BoxGeometry(0.18, 1.5, 1.55), 0.7, 0, 0));
    const lg = mergeGeometries(loadParts, false); loadParts.forEach((g) => g.dispose());
    if (lg) { this.myGeos.push(lg); this.loadBox = new THREE.Mesh(lg, mats.std({ color: 0xc9a04a, roughness: 0.8 })); this.load.add(this.loadBox); }
    const hookGeo = new THREE.TorusGeometry(0.35, 0.07, 8, 16, Math.PI * 1.4); this.myGeos.push(hookGeo);
    const hook = new THREE.Mesh(hookGeo, mats.std({ color: 0x555f6e, roughness: 0.35, metalness: 0.8 }));
    hook.position.y = 0.95; this.load.add(hook);
    this.load.position.set(CX, gy + 10.2 - L - 0.8, CZ); this.cable.position.set(CX, gy + 10.2 - L / 2, CZ); this.cable.scale.y = L; // hangs at rest until the first update
    this.group.add(this.load);
    // instanced crates: 6, base 1.5 m
    this.crates = inst.batch('box', TOTAL, { owner: this.group, base: _m.makeScale(1.5, 1.5, 1.5) });
    this.hideAllCrates();
    // dressing
    props.add(this.group, 'gantry', { x: CX + 8, z: CZ - 7, rotY: Math.PI / 2, text: 'SKY HOOK', color: 0xffb23f });
    props.add(this.group, 'crates', { x: CX - 10, z: CZ - 6, rotY: 0.3, color: 0xc9a04a });
    props.add(this.group, 'pallets', { x: CX + 10, z: CZ + 10, rotY: -0.2, color: 0x9a7a4a });
    props.add(this.group, 'floodlight', { x: CX - 7, z: CZ + 11, rotY: 0.6, color: 0xfff2b0 });
    props.add(this.group, 'lamp', { x: CX + 7, z: CZ - 4, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + 12.5, rotY: 0, color: 0xff7a1a });
    // riggers around the pad drop zone
    const spots: [number, number][] = [[-6, 6.5], [6, 6.5], [-4.5, 10], [4.5, 10]];
    const keys = Object.keys(MODELS);
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[keys[i % keys.length]]);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11));
      const x = CX + spots[i][0], z = CZ + spots[i][1];
      m.object.position.set(x, this.groundY(x, z), z);
      m.object.rotation.y = Math.atan2(CX - x, CZ + 8 - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.riggers.push(m);
      this.riggerPos.push({ x, z });
    }
  }

  private hideAllCrates() {
    if (!this.crates) return;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < TOTAL; i++) this.crates.setMatrixAt(i, _m);
  }

  private loadPos(out: { x: number; z: number }): void {
    out.x = CX + this.trolleyX + Math.sin(this.theta) * L;
    out.z = CZ;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 19;
  }

  private start() {
    if (this.active || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'sky hook entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.runT = RUN_TIME; this.catches = 0; this.dropped = 0;
    this.left = TOTAL; this.nextDrop = 4; this.penaltyT = 0; this.tipMeter = 0;
    this.crateState = 'none'; this.banked = 0; this.theta = 0.1; this.omega = 0;
    this.hideAllCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'sky-hook', text: 'Catch the falling crates' });
    this.game.hud.toast('SKY HOOK', 'W/S rail - A/D swing - hold E to brake');
  }

  private end(reason: string, ok: boolean) {
    this.active = false;
    this.crateState = 'none';
    this.targetMark.setVisible(false);
    let pay = 0;
    if (this.catches >= 6) pay = PAY.score;
    else if (this.catches >= 4) pay = PAY.job;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'sky hook' });
    this.game.hud.toast(reason, pay > 0 ? `+${pay} dollars - ${this.catches} catches` : `${this.catches} catches`);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sky-hook' });
  }

  private dropCrate() {
    this.crateState = 'falling';
    this.crateX = CX + (Math.random() * 2 - 1) * 10;
    this.crateZ = CZ + 8 + (Math.random() * 2 - 1) * 2.2;
    this.crateY = this.gy + 15; this.crateVy = 0;
    this.crateSpin = (Math.random() * 2 - 1) * 1.2;
    this.targetMark.set(this.crateX, this.gy + 0.36, this.crateZ, 1.6);
    this.targetMark.setVisible(true);
  }

  private resolveCrate() {
    const gy = this.groundY(this.crateX, this.crateZ);
    const lp = { x: 0, z: 0 }; this.loadPos(lp);
    const dLoad = Math.hypot(lp.x - this.crateX, lp.z - this.crateZ);
    let hitRigger = false;
    for (const r of this.riggerPos) if (Math.hypot(r.x - this.crateX, r.z - this.crateZ) < 1.3) hitRigger = true;
    if (dLoad <= CATCH_R) {
      this.catches++;
      this.banked++;
      const i = this.banked - 1;
      const bx = CX - 6 + (i % 3) * 2.1, bz = CZ + 11.5 + Math.floor(i / 3) * 1.9;
      _e.set(0, i * 0.4, 0); _q.setFromEuler(_e);
      _m.compose(new THREE.Vector3(bx, gy + 0.8, bz), _q, new THREE.Vector3(1, 1, 1));
      this.crates.setMatrixAt(i, _m);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.crateX, gy + 1, this.crateZ) });
      this.game.hud.toast('CAUGHT', `${this.catches} of ${TOTAL}`);
      if (this.catches >= TOTAL) { this.left = 0; this.end('ALL CRATES CAUGHT', true); return; }
    } else if (hitRigger) {
      this.crateState = 'done';
      this.left--;
      this.end('CRATE HIT A RIGGER', false);
      return;
    } else {
      this.dropped++;
      const lost = takeUpTo(this.game, PAY.petty, 'sky hook dropped crate');
      this.game.hud.toast('DROPPED', lost > 0 ? `-${lost} dollars` : 'no cash to take');
    }
    this.crateState = 'done';
    this.left--;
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
    this.group.visible = true; // always show the place, even when closed
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    // pendulum: idle sway so the hook is alive on camera, driven when running
    if (this.active && this.penaltyT <= 0) {
      const rail = this.game.input.axis('KeyS', 'KeyW');
      const prevX = this.trolleyX;
      this.trolleyX = THREE.MathUtils.clamp(this.trolleyX + rail * 6 * d, -RAIL, RAIL);
      this.omega += -((this.trolleyX - prevX) / Math.max(d, 0.001)) * 0.06 * d * 10;
      const swing = this.game.input.axis('KeyA', 'KeyD');
      this.omega += swing * 1.9 * d;
      (this.game as any).interact?.line?.('Brake the hook', 1);
      const braking = this.game.input.down('KeyE');
      if (braking) {
        this.omega *= Math.pow(0.12, d);
        if (Math.abs(this.omega) > 1.7) {
          this.tipMeter += d;
          if (this.tipMeter > 0.45) {
            this.penaltyT = 2; this.tipMeter = 0; this.omega *= 0.2;
            this.game.hud.toast('LOAD TIPPED', '2 seconds - brake gentler');
          }
        } else this.tipMeter = Math.max(0, this.tipMeter - d * 2);
      } else this.tipMeter = Math.max(0, this.tipMeter - d * 2);
    } else if (!this.active) {
      this.theta = 0.16 * Math.sin(t * 0.7);
      this.omega = 0;
    }
    if (this.penaltyT > 0) this.penaltyT -= d;
    this.omega -= this.omega * 0.25 * d;
    this.theta += this.omega * d;
    this.theta = THREE.MathUtils.clamp(this.theta, -0.75, 0.75);
    if (Math.abs(this.theta) >= 0.75) this.omega *= -0.4;
    // pose trolley, cable and load
    this.trolley.position.x = CX + this.trolleyX;
    const pivotY = this.gy + 10.2;
    const lx = CX + this.trolleyX + Math.sin(this.theta) * L;
    const ly = pivotY - Math.cos(this.theta) * L;
    const len = Math.max(0.1, Math.hypot(lx - (CX + this.trolleyX), ly - pivotY));
    this.cable.position.set((CX + this.trolleyX + lx) / 2, (pivotY + ly) / 2, CZ);
    this.cable.scale.set(1, len, 1);
    this.load.position.set(lx, ly - 0.8, CZ);
    this.load.rotation.z = this.penaltyT > 0 ? 0.5 * Math.sin(t * 18) : this.theta * 0.5;
    // riggers idle
    if (dx * dx + dz * dz < 120 * 120) for (const r of this.riggers) r.update(d);
    // offer in the cab
    const p = this.game.player.position;
    if (!this.active && this.open() && !this.game.player.vehicle && !this.game.dead &&
        (p.x - (CX - 15.5)) ** 2 + (p.z - (CZ + 3.5)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sky-hook-cab', x: CX - 15.5, y: this.gy + 1, z: CZ + 3.5, r: 4, priority: 3,
        label: `Work the sky hook - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      this.setHud(`SKY HOOK - entry ${PAY.petty} dollars - 4 catches ${PAY.job} - 6 catches ${PAY.score}`);
    } else if (!this.active) this.setHud('');
    if (!this.active) return;
    // run timer
    this.runT -= d;
    if (this.runT <= 0) { this.end('TIME UP', this.catches >= 4); return; }
    // crate lifecycle
    if (this.crateState === 'none' && this.left > 0) {
      this.nextDrop -= d;
      if (this.nextDrop <= 0) this.dropCrate();
    } else if (this.crateState === 'falling') {
      this.crateVy += 22 * d;
      this.crateY -= this.crateVy * d;
      const gy = this.groundY(this.crateX, this.crateZ);
      _e.set(this.crateSpin * d * 2, this.crateSpin * d, 0); _q.setFromEuler(_e);
      _m.compose(new THREE.Vector3(this.crateX, Math.max(gy + 0.75, this.crateY), this.crateZ), _q, new THREE.Vector3(1, 1, 1));
      this.crates.setMatrixAt(TOTAL - this.left, _m);
      if (this.crateY <= gy + 0.75) {
        this.targetMark.setVisible(false);
        this.resolveCrate();
        if (this.active) this.nextDrop = DROP_EVERY;
      }
    } else if (this.crateState === 'done') {
      this.crateState = 'none';
    }
    const brakeHint = this.game.input.down('KeyE') ? ' - BRAKING' : '';
    this.setHud(`SKY HOOK ${this.catches}/${TOTAL} - ${Math.ceil(this.runT)}s - left ${this.left}${brakeHint}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, catches: this.catches, left: this.left, open: this.open(), theta: Math.round(this.theta * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.crates?.dispose();
    this.ring?.remove();
    this.targetMark?.remove();
    this.hud?.remove();
    delete (this.game as any).skyHook;
  }
}
