import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -2000, CZ = -1800;
const NEAR = 300;
const ROPE = 14, MAST_H = 12, RUN_TIME = 180;
const DRUM_R = 8.5;
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return flat(g);
}

export class TetherSwing implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gy = 48.4;
  private car: Vehicle | null = null;
  private active = false;
  private runT = 0;
  private hits = 0;
  private slackT = 0;
  private disposed = false;
  private drums: { x: number; z: number; y: number; hit: boolean; h: InstHandle }[] = [];
  private spotter: CharacterModel[] = [];
  private rope!: THREE.Mesh;
  private ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6);
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ff9f2e', size: 9 };
  private drumGeoMat = mats.std({ color: 0xff8c1a, roughness: 0.55 });

  constructor(private game: Game) {
    (game as any).tetherSwing = this;
    this.group.name = 'tether-swing';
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
    steel.push(part(new THREE.CylinderGeometry(0.28, 0.42, MAST_H, 10), CX, gy + MAST_H / 2, CZ));
    steel.push(part(new THREE.CylinderGeometry(0.09, 0.09, 9, 6), CX - 1.6, gy + 4.5, CZ - 1.2, 0, 0, 0.55));
    steel.push(part(new THREE.CylinderGeometry(0.09, 0.09, 9, 6), CX + 1.6, gy + 4.5, CZ + 1.2, 0, 0, -0.55));
    steel.push(part(new THREE.BoxGeometry(3.4, 0.22, 0.22), CX, gy + MAST_H - 0.5, CZ));
    steel.push(part(new THREE.CylinderGeometry(0.45, 0.45, 0.18, 12), CX, gy + MAST_H, CZ));
    steel.push(part(new THREE.BoxGeometry(2.2, 0.5, 2.2), CX, gy + 0.25, CZ));
    const steelGeo = mergeGeometries(steel, false); steel.forEach((g) => g.dispose());
    if (steelGeo) {
      this.myGeos.push(steelGeo);
      const m = new THREE.Mesh(steelGeo, mats.std({ color: 0x4a5568, roughness: 0.45, metalness: 0.7 }));
      m.castShadow = true; m.receiveShadow = true; this.group.add(m);
    }
    const padGeo = new THREE.BoxGeometry(30, 0.3, 30); this.myGeos.push(padGeo);
    const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x8a6b45, roughness: 1 }));
    pad.position.set(CX, gy + 0.15, CZ); pad.receiveShadow = true; pad.matrixAutoUpdate = false; pad.updateMatrix();
    this.group.add(pad);
    const ring = inst.add('ring', { x: CX, y: gy + 0.35, z: CZ, scale: 15, color: 0xff9f2e, owner: this.group });
    this.ringHandle = ring;

    this.ropeGeo.translate(0, 0.5, 0);
    this.rope = new THREE.Mesh(this.ropeGeo, mats.std({ color: 0xd8c98a, roughness: 0.9 }));
    this.rope.visible = false; this.rope.frustumCulled = false;
    this.group.add(this.rope);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const x = CX + Math.sin(a) * DRUM_R, z = CZ + Math.cos(a) * DRUM_R;
      const y = this.groundY(x, z);
      const h = inst.add('pole', { x, y: y + 0.3, z, sx: 0.62, sy: 1.1, sz: 0.62, color: 0xff8c1a, owner: this.group });
      inst.add('ring', { x, y: y + 0.36, z, scale: 1.1, color: 0xffd23f, owner: this.group });
      this.drums.push({ x, z, y, hit: false, h });
    }
    props.add(this.group, 'gantry', { x: CX - 19, z: CZ - 4, rotY: Math.PI / 2, text: 'TETHER\nSWING', color: 0xff8c1a });
    props.add(this.group, 'stall', { x: CX + 19, z: CZ + 9, rotY: -0.5, text: 'ROPE\nCREW', color: 0xff8c1a });
    props.add(this.group, 'crates', { x: CX + 17, z: CZ + 13, rotY: 0.3, color: 0xa97a3e });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ + 12 });
    props.add(this.group, 'floodlight', { x: CX + 13, z: CZ - 13, rotY: -0.7, color: 0xffd23f });

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const x = CX + Math.sin(a) * 13.5, z = CZ + Math.cos(a) * 13.5;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(x, this.groundY(x, z), z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.spotter.push(m);
    }
  }

  private ringHandle!: InstHandle;

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 21;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Tether Swing opens 09:00'); return; }
    if (!charge(this.game, PAY.petty, 'tether swing entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return;
    }
    for (const d of this.drums) { d.hit = false; d.h.setColor(0xff8c1a); }
    const gy = this.groundY(CX + 6, CZ);
    const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX + 6, gy + 1.2, CZ), -Math.PI / 2, 0xff8c1a);
    v.driver = 'ai'; (v as any)._noSleep = true; v.input.handbrake = false;
    this.car = v;
    this.active = true; this.runT = RUN_TIME; this.hits = 0; this.slackT = 0;
    this.rope.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'tether-swing', text: 'Swing the car, knock the drums' });
    this.game.hud.toast('TETHER SWING', 'W/S throttle, A/D steer - hit drums at the bottom');
  }

  stop() { this.endRun(false, true); }

  private endRun(paid: boolean, silent = false) {
    if (!this.active) { if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car); this.car = null; return; }
    this.active = false;
    this.rope.visible = false;
    const c = this.car; this.car = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    let pay = 0;
    if (paid && this.hits >= 8) pay = PAY.score;
    else if (paid && this.hits >= 6) pay = PAY.job;
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'tether swing' });
      this.game.hud.toast('TETHER SWING', `${this.hits}/8 drums - +${pay} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'tether-swing' });
    } else if (!silent) {
      this.game.hud.toast('TETHER SWING OVER', `${this.hits}/8 drums - no pay`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'tether-swing' });
    }
    this.setHud('');
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.car || this.car.destroyed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    const c = this.car, t = c.body.translation();
    const ax = CX, ay = this.gy + MAST_H, az = CZ;
    const px = t.x, py = t.y + 1.1, pz = t.z;
    const rx = ax - px, ry = ay - py, rz = az - pz;
    const dist = Math.hypot(rx, ry, rz) || 1;
    const lv = c.body.linvel();
    const speed = Math.hypot(lv.x, lv.y, lv.z);
    const ropeLen = ROPE - 0.6 + Math.min(speed, 16) * 0.09;
    if (dist > ropeLen) {
      const radial = (lv.x * rx + lv.y * ry + lv.z * rz) / dist;
      const mag = (dist - ropeLen) * c.spec.mass * 26 + Math.max(0, radial) * c.spec.mass * 0.7;
      const s = mag / dist;
      c.body.applyImpulse({ x: rx * s, y: ry * s, z: rz * s }, true);
    }
    if (dist < ropeLen - 1.5) this.slackT += dt; else this.slackT = Math.max(0, this.slackT - dt * 2);
    if (this.slackT > 3) { this.game.hud.toast('ROPE WENT SLACK', 'Car dropped - run over'); this.endRun(false); }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);

    if (this.active && (!this.car || this.car.destroyed)) this.endRun(false);
    if (this.active && this.car && !this.car.destroyed) {
      const c = this.car;
      c.input.throttle = this.game.input.axis('KeyS', 'KeyW');
      c.input.steer = this.game.input.axis('KeyA', 'KeyD');
      this.runT -= d;
      const t = c.body.translation();
      const lv = c.body.linvel();
      const speed = Math.hypot(lv.x, lv.y, lv.z);
      const low = t.y - this.groundY(t.x, t.z) < 2.0;
      if (low && speed >= 8 && speed <= 16) {
        for (const dr of this.drums) {
          if (dr.hit) continue;
          const ddx = t.x - dr.x, ddz = t.z - dr.z;
          if (ddx * ddx + ddz * ddz < 4) {
            dr.hit = true; this.hits++;
            dr.h.setColor(0x3cdc5a);
            this.game.shake += 0.05;
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(dr.x, dr.y + 1, dr.z) });
            this.game.hud.toast('DRUM HIT', `${this.hits}/8 at the bottom`);
            if (this.hits >= 8) { this.endRun(true); break; }
          }
        }
      }
      if (!this.active) return;
      _v.set(t.x, t.y + 1.1, t.z);
      _v2.set(CX, this.gy + MAST_H, CZ);
      _dir.subVectors(_v2, _v);
      const len = _dir.length() || 1;
      this.rope.position.copy(_v);
      _q.setFromUnitVectors(_up, _dir.normalize());
      this.rope.quaternion.copy(_q);
      this.rope.scale.set(1, len, 1);
      this.setHud(`TETHER ${this.hits}/8 - ${Math.ceil(this.runT)}s - bottom of the swing!`);
      if (this.runT <= 0) this.endRun(true);
    } else {
      if (this.car && (this.car.destroyed || this.game.player.vehicle !== this.car)) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } this.car = null; }
      this.rope.visible = false;
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.open() &&
        (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'tether-swing', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Tether Swing - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
    const camDist2 = dx * dx + dz * dz;
    if (camDist2 < 14400) for (const s of this.spotter) s.update(d);
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, hits: this.hits, open: this.open(), timeLeft: Math.max(0, Math.ceil(this.runT)) }; }

  dispose() {
    this.disposed = true;
    this.endRun(false, true);
    for (const d of this.drums) d.h.remove();
    this.ringHandle?.remove();
    this.hud?.remove();
    for (const g of this.myGeos) g.dispose();
    this.ropeGeo.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).tetherSwing;
  }
}
