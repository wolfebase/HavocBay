import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 310, CZ = -1324;
const NEAR = 300;
const RUN_TIME = 360;
const STEP_M = 4;
const LEN = 240;
const GATE_S = [40, 90, 140, 190];
const GOOD = [-8, 8, 8, -8];
const LAT_MAX = 14;
const SPEED = 13;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Pt { x: number; z: number; y: number }

export class AvalancheInsuranceRun implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private path: Pt[] = [];
  private totalLen = 0;
  private sled = new THREE.Group();
  private sledGeos: THREE.BufferGeometry[] = [];
  private chutes!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private running = false;
  private runT = 0;
  private s = 0;
  private lat = 0;
  private gateIdx = 0;
  private good = 0;
  private bonus = 0;
  private checkAcc = 0;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe7ff', size: 9 };

  constructor(private game: Game) {
    (game as any).avalancheInsuranceRun = this;
    this.group.name = 'avalanche-insurance-run';
    this.game.gfx.scene.add(this.group);
    this.buildPath();
    this.buildSlope();
    this.buildDressing();
    this.buildSled();
    this.buildChutes();
    this.spawnWagon();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 44;
  }

  private buildPath() {
    for (let d = 0; d <= LEN; d += STEP_M) {
      this.path.push({ x: CX, z: CZ + d, y: this.ground(CX, CZ + d) });
    }
    this.totalLen = LEN;
  }

  private posAt(s: number): Pt {
    const f = Math.max(0, Math.min(LEN - STEP_M, s)) / STEP_M;
    const i = Math.floor(f), t = f - i;
    const a = this.path[i], b = this.path[i + 1];
    return { x: a.x, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t };
  }

  private buildSlope() {
    const parts: THREE.BufferGeometry[] = [];
    for (let d = 0; d < LEN; d += STEP_M) {
      const y = this.ground(CX, CZ + d + STEP_M / 2);
      const g = new THREE.BoxGeometry(34, 0.3, STEP_M + 0.4).toNonIndexed();
      g.translate(CX, y + 0.15, CZ + d + STEP_M / 2);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.sledGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xe8f2fa, roughness: 0.9 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    const gz = CZ - 12;
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, gz), z: gz, rotY: 0, text: 'SLIDE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX + 1.5, y: this.ground(CX + 1.5, gz - 2) + 4.2, z: gz - 2, text: 'SLIDE', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: CX - 6, y: this.ground(CX - 6, gz + 4), z: gz + 4, rotY: 0.15 });
    props.add(this.group, 'cones', { x: CX + 6, y: this.ground(CX + 6, gz + 4), z: gz + 4, rotY: -0.1 });
    props.add(this.group, 'crates', { x: CX - 8, y: this.ground(CX - 8, gz + 2), z: gz + 2, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 8.5, y: this.ground(CX + 8.5, gz + 2), z: gz + 2, rotY: -0.25 });
    props.add(this.group, 'lamp', { x: CX - 5.5, y: this.ground(CX - 5.5, gz - 3), z: gz - 3 });
    props.add(this.group, 'barrier', { x: CX - 11, y: this.ground(CX - 11, gz + 4), z: gz + 4, rotY: 0.2, color: 0x35e0ff });
    props.add(this.group, 'barrier', { x: CX + 11, y: this.ground(CX + 11, gz + 4), z: gz + 4, rotY: -0.2, color: 0x35e0ff });
    this.startRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.3, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
  }

  private buildSled() {
    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(2.1, 0.12, 0.7).toNonIndexed(); board.translate(0, 0.28, 0); parts.push(board);
    const nose = new THREE.ConeGeometry(0.36, 0.9, 4).toNonIndexed(); nose.rotateZ(Math.PI / 2); nose.rotateY(Math.PI / 4); nose.translate(1.45, 0.28, 0); parts.push(nose);
    for (const dz of [-0.32, 0.32]) {
      const runner = new THREE.BoxGeometry(2.6, 0.06, 0.1).toNonIndexed(); runner.translate(0, 0.06, dz); parts.push(runner);
      const riser = new THREE.BoxGeometry(0.08, 0.22, 0.1).toNonIndexed(); riser.translate(-1.15, 0.16, dz); parts.push(riser);
    }
    const bar = new THREE.BoxGeometry(0.08, 0.08, 1.1).toNonIndexed(); bar.translate(-0.7, 0.72, 0); parts.push(bar);
    const post = new THREE.BoxGeometry(0.08, 0.45, 0.08).toNonIndexed(); post.translate(-0.7, 0.48, 0); parts.push(post);
    const torso = new THREE.BoxGeometry(0.5, 0.75, 0.38).toNonIndexed(); torso.translate(-0.15, 0.85, 0); parts.push(torso);
    const head = new THREE.SphereGeometry(0.18, 8, 6).toNonIndexed(); head.translate(-0.05, 1.35, 0); parts.push(head);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.sledGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2fd8ff, roughness: 0.45, metalness: 0.2 }));
      mesh.castShadow = false;
      this.sled.add(mesh);
      const padGeo = new THREE.BoxGeometry(0.7, 0.1, 0.55); this.sledGeos.push(padGeo);
      const pad = new THREE.Mesh(padGeo, mats.basic({ color: 0xffe9a8 })); pad.position.set(-0.1, 0.38, 0); this.sled.add(pad);
    }
    this.sled.name = 'insurance-sled';
    this.sled.visible = false;
    this.group.add(this.sled);
  }

  private buildChutes() {
    // One batch: 4 good chutes (cyan) + 8 powder pockets (red) at the far edges.
    this.chutes = inst.batch('ring', 12, { owner: this.group, color: 0x7fe7ff });
    let idx = 0;
    for (let g = 0; g < 4; g++) {
      const at = this.posAt(GATE_S[g]);
      _p.set(CX + GOOD[g], at.y + 0.32, at.z); _s.set(3.6, 1, 3.6); _q.identity();
      _m.compose(_p, _q, _s); this.chutes.setMatrixAt(idx, _m); this.chutes.setColorAt(idx, _c.setHex(0x3cdc5a)); idx++;
      for (const side of [-1, 1]) {
        _p.set(CX + side * 13.2, this.posAt(GATE_S[g]).y + 0.32, at.z);
        _m.compose(_p, _q, _s); this.chutes.setMatrixAt(idx, _m); this.chutes.setColorAt(idx, _c.setHex(0xff4444)); idx++;
      }
    }
    this.chutes.instanceMatrix.needsUpdate = true;
  }

  private spawnWagon() {
    try {
      if (typeof this.game.spawnVehicle !== 'function') return;
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const y = this.ground(CX + 12, CZ - 6);
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 12, y + 0.9, CZ - 6), Math.PI / 2, 0x2a6fd8);
      if (v) this.car = v;
    } catch { this.car = null; }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 16;
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || !this.open() || this.disposed) return;
    const p = this.game.player;
    if (!p || (this.game as any).dead) return;
    if (p.vehicle) { try { (p as any).exit?.(); } catch { /* stay on foot check below */ } }
    if (p.vehicle) return;
    this.running = true;
    this.runT = RUN_TIME; this.s = 0; this.lat = 0; this.gateIdx = 0; this.good = 0; this.bonus = 0; this.checkAcc = 0;
    this.sled.visible = true;
    try { this.game.bus.emit('mission', { kind: 'start', id: 'avalanche-insurance-run', text: 'Ride 4 chutes downhill - steer between the pockets' }); } catch { /* optional */ }
    this.game.hud.toast('INSURANCE RUN', `4 chutes downhill in 6 minutes - pays ${PAY.big} dollars. Steer with A / D`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.sled.visible = false;
    this.setHud('');
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'avalanche-insurance-run' }); } catch { /* optional */ }
  }

  private finish(win: boolean) {
    const wasRunning = this.running;
    this.running = false;
    this.sled.visible = false;
    this.setHud('');
    if (!wasRunning) return;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'avalanche insurance run' });
      this.game.hud.toast('RUN INSURED', `+${PAY.big} dollars - 4 chutes, ${this.good} clean, ${this.bonus} dollars banked en route`);
      try { this.game.bus.emit('mission', { kind: 'pass', id: 'avalanche-insurance-run' }); } catch { /* optional */ }
    } else {
      this.game.hud.toast('INSURANCE RUN', 'Out of time - the snow waited for no one');
      try { this.game.bus.emit('mission', { kind: 'fail', id: 'avalanche-insurance-run' }); } catch { /* optional */ }
    }
  }

  private checkGate() {
    if (this.gateIdx >= 4 || this.s < GATE_S[this.gateIdx]) return;
    const target = GOOD[this.gateIdx];
    const d = Math.abs(this.lat - target);
    if (d <= 3.5) {
      this.good++; this.bonus += PAY.job;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean chute' });
      this.game.hud.toast(`CHUTE ${this.gateIdx + 1} CLEAN`, `+${PAY.job} dollars - banked bonus`);
    } else if (Math.abs(this.lat) > 11) {
      this.runT -= 10;
      this.game.hud.toast(`POWDER POCKET ${this.gateIdx + 1}`, 'Buried deep - costs 10 s');
    } else {
      this.runT -= 10;
      this.game.hud.toast(`WRONG CHUTE ${this.gateIdx + 1}`, 'Snow carried you off-line - costs 10 s');
    }
    this.gateIdx++;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);

    const p = this.game.player;
    if (!this.running) {
      if (this.open() && p && !p.vehicle && !(this.game as any).dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'avalanche-insurance-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Ride the slide down - 4 chutes pay ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud('INSURANCE RUN 09:00-16:00 - ride 4 chutes down, steer between pockets');
      } else this.setHud('');
      return;
    }

    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) { this.finish(false); return; }

    const steer = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
    this.lat = Math.max(-LAT_MAX, Math.min(LAT_MAX, this.lat + steer * 11 * d));
    this.s += SPEED * d;

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkGate(); }

    const at = this.posAt(this.s);
    this.sled.position.set(CX + this.lat, at.y + 0.3, at.z);
    this.sled.rotation.y = Math.PI;
    this.sled.rotation.z = steer * 0.18;
    p.position.set(CX + this.lat, at.y + 1.1, at.z);
    p.facing = Math.PI;
    if (this.s >= this.totalLen) { this.finish(true); return; }
    const left = this.gateIdx < 4 ? `chute ${this.gateIdx + 1} of 4` : 'final stretch';
    this.setHud(`SLIDE ${this.good}/4 chutes - ${Math.ceil(this.runT)}s left - ${left} - steer A / D`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, good: this.good, gate: this.gateIdx, open: this.open(), runT: Math.max(0, Math.ceil(this.runT)), lat: Math.round(this.lat) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.chutes?.dispose();
    this.startRing?.remove(); this.startRing = null;
    for (const g of this.sledGeos) g.dispose();
    this.sledGeos.length = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).avalancheInsuranceRun;
  }
}
