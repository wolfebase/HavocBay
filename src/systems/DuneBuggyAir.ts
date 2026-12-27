// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';

const CX = -1136, CZ = -982;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 19;
const RUN_TIME = 300;
const RING_R = 3.4;
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface RampDef { x: number; z: number; yaw: number; }
interface RingDef { x: number; z: number; y: number; hit: boolean; }

export class DuneBuggyAir implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cols: RAPIER.Collider[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private rings: ReturnType<typeof inst.batch> | null = null;
  private ringDefs: RingDef[] = [];
  private buggy: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private running = false;
  private timeLeft = 0;
  private hits = 0;
  private hard = false;
  private airborne = false;
  private airT = 0;
  private lean = 0;
  private prevGrounded = true;
  private lastVy = 0;
  private stageY = 113.4;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).duneBuggyAir = this;
    this.group.name = 'dune-buggy-air';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.stageY = y; } catch { /* keep 113.4 */ }
    this.buildRamps();
    this.buildDressing();
    this.buildRings();
    this.spawnBuggy();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slope fallback */ }
    return this.stageY;
  }

  private addColor(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex);
    const n = g.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildRamps() {
    const defs: RampDef[] = [
      { x: CX - 16, z: CZ - 2, yaw: 0 },
      { x: CX + 2, z: CZ - 14, yaw: Math.PI / 2 },
      { x: CX + 16, z: CZ + 4, yaw: Math.PI },
    ];
    const pitch = Math.atan2(1.7, 6.2);
    const parts: THREE.BufferGeometry[] = [];
    const push = (x: number, y: number, z: number, w: number, h: number, d: number, yaw: number, p: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(-p, yaw, 0, 'YXZ')));
      g.translate(x, y, z);
      parts.push(this.addColor(g, hex));
    };
    for (const d of defs) {
      const gy = this.gy(d.x, d.z);
      const dx = Math.sin(d.yaw), dz = Math.cos(d.yaw);
      const rx = -dz, rz = dx;
      const cx = d.x + dx * 3.1, cz = d.z + dz * 3.1;
      push(cx, gy + 0.85, cz, 4.2, 0.32, 7.2, d.yaw, pitch, 0xd8541e);
      push(cx + rx * 2.15, gy + 0.85, cz + rz * 2.15, 0.35, 0.9, 7.2, d.yaw, pitch, 0x22262b);
      push(cx - rx * 2.15, gy + 0.85, cz - rz * 2.15, 0.35, 0.9, 7.2, d.yaw, pitch, 0x22262b);
      push(d.x + dx * 0.4 + rx * 1.7, gy + 0.45, d.z + dz * 0.4 + rz * 1.7, 0.5, 0.9, 0.5, 0, 0, 0x8a8f96);
      push(d.x + dx * 0.4 - rx * 1.7, gy + 0.45, d.z + dz * 0.4 - rz * 1.7, 0.5, 0.9, 0.5, 0, 0, 0x8a8f96);
      push(d.x + dx * 6.6 + rx * 1.7, gy + 0.45, d.z + dz * 6.6 + rz * 1.7, 0.5, 0.9, 0.5, 0, 0, 0x8a8f96);
      push(d.x + dx * 6.6 - rx * 1.7, gy + 0.45, d.z + dz * 6.6 - rz * 1.7, 0.5, 0.9, 0.5, 0, 0, 0x8a8f96);
      push(d.x - dx * 3, gy + 0.07, d.z - dz * 3, 4.6, 0.14, 4.6, d.yaw, 0, 0xc9b17a);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, d.yaw, 0, 'YXZ'));
      try {
        const col = this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(2.1, 0.16, 3.6).setTranslation(cx, gy + 0.85, cz).setRotation(q).setFriction(0.9),
        );
        this.cols.push(col);
      } catch { /* physics unavailable: landing detection still works */ }
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildRings() {
    const defs: [number, number][] = [
      [CX - 16, CZ + 11], [CX + 15, CZ - 14], [CX + 16, CZ - 5], [CX + 10, CZ + 14],
    ];
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R) });
    for (let i = 0; i < defs.length; i++) {
      const y = this.gy(defs[i][0], defs[i][1]);
      this.ringDefs.push({ x: defs[i][0], z: defs[i][1], y, hit: false });
      this.rings.setMatrixAt(i, _m.makeTranslation(defs[i][0], y + 0.08, defs[i][1]));
      this.rings.setColorAt(i, _col.setHex(0xffd23f));
    }
    const parts: THREE.BufferGeometry[] = [];
    for (const r of this.ringDefs) {
      const g = new THREE.BoxGeometry(5.6, 0.12, 5.6).toNonIndexed();
      g.translate(r.x, r.y + 0.06, r.z);
      parts.push(this.addColor(g, 0x7a9a4a));
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildDressing() {
    const gy = this.stageY;
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ + 2, rotY: 0, text: 'DUNE BUGGY AIR', color: 0xff8c1a });
    props.add(this.group, 'cones', { x: CX - 5, y: gy, z: CZ + 6, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'cones', { x: CX + 5, y: gy, z: CZ + 6, rotY: -Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX - 6, y: gy, z: CZ - 5, color: 0xffd27a });
    props.add(this.group, 'lamp', { x: CX + 6, y: gy, z: CZ - 5, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX - 8, y: gy, z: CZ + 2, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 8, y: gy, z: CZ + 2, rotY: -0.6, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 7, y: gy, z: CZ + 9, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 7, y: gy, z: CZ + 9, rotY: -0.2, color: 0xc8432a });
  }

  private spawnBuggy() {
    const kind = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 2, this.stageY + 1.1, CZ + 7), Math.PI, 0xff7a1a);
      v.input.handbrake = true;
      this.buggy = v;
    } catch { /* no buggy this load: dressing still shows */ }
  }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('BUGGY AIR CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'dune buggy air entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.hits = 0;
    this.hard = false;
    this.airborne = false;
    this.lean = 0;
    this.prevGrounded = true;
    for (const r of this.ringDefs) {
      r.hit = false;
      if (this.rings) this.rings.setColorAt(this.ringDefs.indexOf(r), _col.setHex(0xffd23f));
    }
    if (this.buggy && this.buggy.destroyed) { this.buggy = null; this.spawnBuggy(); }
    if (this.buggy && this.game.player.vehicle !== this.buggy) this.resetBuggy();
    this.game.hud.toast('DUNE BUGGY AIR', 'Launch a ramp, lean in the air, land in a ring');
    this.game.bus.emit('mission', { kind: 'start', id: 'dune-buggy-air', text: 'Land in all 4 rings' });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.airborne = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'dune-buggy-air' });
  }

  busy(): boolean { return this.running; }

  private resetBuggy() {
    const v = this.buggy;
    if (!v || v.destroyed) return;
    try {
      v.body.wakeUp();
      v.body.setTranslation({ x: CX - 2, y: this.stageY + 1.1, z: CZ + 7 }, true);
      v.body.setRotation(_q.setFromAxisAngle(_fwd.set(0, 1, 0), Math.PI), true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.input.handbrake = true;
    } catch { /* body gone */ }
  }

  private finish(ok: boolean) {
    const perfect = ok && this.hits >= 4 && !this.hard;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dune buggy air 4 rings' });
      if (perfect) this.game.bus.emit('cash', { amount: PAY.score, reason: 'dune buggy air clean run' });
      this.game.hud.toast(perfect ? 'PERFECT RUN' : 'ALL 4 RINGS', perfect ? `+${PAY.job + PAY.score} dollars` : `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'dune-buggy-air' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dune-buggy-air' });
    }
    this.running = false;
    this.airborne = false;
    this.setHud('');
  }

  private judgeLanding() {
    const v = this.buggy;
    if (!v || v.destroyed) return;
    const p = v.position;
    const hardLand = this.lastVy < -13;
    let best = -1, bestD = RING_R;
    for (let i = 0; i < this.ringDefs.length; i++) {
      const r = this.ringDefs[i];
      if (r.hit) continue;
      const d = Math.hypot(p.x - r.x, p.z - r.z);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) {
      const r = this.ringDefs[best];
      r.hit = true;
      this.hits++;
      if (this.rings) this.rings.setColorAt(best, _col.setHex(0x3cdc5a));
      if (hardLand) {
        this.hard = true;
        this.game.hud.toast('HARD LANDING', 'Ring counts - clean run lost');
      } else {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dune buggy ring landing' });
        this.game.hud.toast(`RING ${this.hits}/4`, `+${PAY.petty} dollars`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(r.x, r.y + 1, r.z) });
      }
      if (this.hits >= 4) this.finish(true);
      return;
    }
    const took = takeUpTo(this.game, PAY.petty, 'dune buggy missed ring');
    this.game.hud.toast('OFF THE LINE', took > 0 ? `-${took} dollars, buggy reset` : 'No ring - buggy reset');
    this.resetBuggy();
  }

  fixedUpdate(dt: number) {
    const v = this.buggy;
    if (!this.running || !v || v.destroyed || this.game.player.vehicle !== v) return;
    const grounded = v.grounded >= 2;
    const lv = v.body.linvel();
    this.lastVy = lv.y;
    if (!grounded && !this.airborne && Math.abs(v.speed) > 7 && lv.y > 1.2) {
      this.airborne = true;
      this.airT = 0;
    }
    if (this.airborne) {
      this.airT += dt;
      const steer = v.input.steer;
      this.lean += steer * dt * 2.4;
      if (steer === 0) this.lean *= Math.max(0, 1 - dt * 2.2);
      this.lean = Math.max(-1, Math.min(1, this.lean));
      if (Math.abs(this.lean) > 0.08) {
        _fwd.set(0, 0, 1).applyQuaternion(v.quaternion);
        _right.set(1, 0, 0).applyQuaternion(v.quaternion);
        const f = this.lean * v.spec.mass * 20 * dt;
        v.body.applyImpulse({ x: _right.x * f, y: 0, z: _right.z * f }, true);
        v.body.applyTorqueImpulse({ x: _fwd.x * this.lean * 22, y: 0, z: _fwd.z * this.lean * 22 }, true);
      }
      if (grounded && this.airT > 0.35) {
        this.airborne = false;
        this.lean = 0;
        this.judgeLanding();
      } else if (grounded && this.airT <= 0.35) {
        this.airborne = false;
        this.lean = 0;
      }
    }
    this.prevGrounded = grounded;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    void d;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;
    if (!this.running) {
      if (open && !this.game.dead) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - CZ) < 12) {
          (this.game as any).interact?.offer({
            id: 'dune-buggy-air', x: CX, y: this.stageY + 1, z: CZ + 2, r: 12, priority: 3, vehicleOk: true,
            label: `Dune Buggy Air - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
        }
      }
      this.setHud(open ? '' : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); this.game.hud.toast('TIME UP', `${this.hits}/4 rings`); return; }
    this.game.frameBlips.push(this.blip);
    const v = this.buggy;
    if (v && v.destroyed) { this.finish(false); return; }
    if (this.airborne) {
      const dir = this.lean < -0.15 ? 'lean LEFT' : this.lean > 0.15 ? 'lean RIGHT' : 'lean with A / D';
      this.setHud(`AIR! ${dir} - ${this.hits}/4 rings - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.setHud(`BUGGY AIR ${this.hits}/4 rings - ${Math.ceil(this.timeLeft)}s - launch a ramp`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      hits: this.hits,
      airborne: this.airborne,
      lean: Math.round(this.lean * 100) / 100,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      hasBuggy: !!this.buggy && !this.buggy.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* gone */ }
    }
    this.buggy = null;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.cols.length = 0;
    this.rings?.dispose();
    this.rings = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    delete (this.game as any).duneBuggyAir;
  }
}
