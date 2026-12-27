import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -164;            // road centre (multiple of 82, road runs along z)
const CZ = -328;            // start / show spot
const START_X = -153;       // sidewalk, 11 m off the road centre
const ARCH_ZS = [-310, -290, -270, -250];
const LO = -171, HI = -157; // arch drift range across the road (m/s = 2)
const DRIFT = 2;
const RUN_S = 240;
const HALF_W = 3.2;         // thread tolerance in x
const NEAR = 300;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _c = new THREE.Color();

interface Arch { x: number; dir: number; z: number; mesh: THREE.Mesh; state: 0 | 1 | 2; } // 0 pending 1 threaded 2 missed

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = (g.attributes.position.count) * 3;
  const arr = new Float32Array(n);
  _c.setHex(hex);
  for (let i = 0; i < n; i += 3) { arr[i] = _c.r; arr[i + 1] = _c.g; arr[i + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class MovingFinishRun implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arches: Arch[] = [];
  private archGeo: THREE.BufferGeometry | null = null;
  private cones: InstBatch;
  private ring: InstHandle;
  private predRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private idx = 0;
  private left = 0;
  private threaded = 0;
  private checkAcc = 0;
  private cutCd = 0;
  private rival: Vehicle | null = null;
  private rivalMesh: THREE.Group | null = null;
  private rivalIdx = 0;
  private rivalX = CX; private rivalZ = -336;
  private prevPlayerZ = 0;
  private hasPrev = false;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).movingFinishRun = this;
    this.group.name = 'moving-finish-run';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.group, color: 0xff7722 });
    for (let i = 0; i < 8; i++) {
      const z = -344 + i * 14;
      this.placeCone(i * 2, -172, z); this.placeCone(i * 2 + 1, -156, z);
    }
    // Cone guide lines and drifting arches live in the road: only during a run.
    this.cones.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: ARCH_ZS[0], scale: 4, color: 0xffd23f, owner: this.group });
    this.predRing = inst.add('ringThin', { x: CX, y: 0.08, z: ARCH_ZS[0], scale: 3.6, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.busOn();
  }

  private busOn() {
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  private placeCone(i: number, x: number, z: number) {
    _m.compose(_p.set(x, 0, z), _q.identity(), _s.set(0.35, 0.9, 0.35));
    this.cones.setMatrixAt(i, _m);
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: CX, z: -342, rotY: 0, text: 'FINISH RUN', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: START_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'FINISH', color: 0xffd23f });
    props.add(this.group, 'cones', { x: START_X - 1, z: CZ - 8, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'barrier', { x: START_X, z: CZ + 12, rotY: Math.PI / 2, color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: START_X, z: CZ + 18, color: 0xffd23f });
    props.add(this.group, 'crates', { x: START_X + 1, z: CZ - 16, color: 0xd8a03a });
    const parts: THREE.BufferGeometry[] = [];
    const postL = tint(new THREE.BoxGeometry(0.55, 4.6, 0.55).toNonIndexed(), 0x39424d); postL.translate(-4.2, 2.3, 0);
    const postR = tint(new THREE.BoxGeometry(0.55, 4.6, 0.55).toNonIndexed(), 0x39424d); postR.translate(4.2, 2.3, 0);
    const bar = tint(new THREE.BoxGeometry(9.4, 0.7, 0.7).toNonIndexed(), 0x2fd8ff); bar.translate(0, 4.7, 0);
    const trim = tint(new THREE.BoxGeometry(9.4, 0.18, 0.78).toNonIndexed(), 0xffd23f); trim.translate(0, 4.28, 0);
    parts.push(postL, postR, bar, trim);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.archGeo = geo;
    const mat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55, emissive: 0x223333 });
    for (let i = 0; i < ARCH_ZS.length; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.visible = false;
      mesh.position.set(CX, 0, ARCH_ZS[i]);
      this.group.add(mesh);
      this.arches.push({ x: CX, dir: i % 2 ? -1 : 1, z: ARCH_ZS[i], mesh, state: 0 });
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  private start() {
    if (this.running || !this.open()) return;
    this.running = true; this.idx = 0; this.threaded = 0; this.left = RUN_S; this.elapsed = 0;
    this.cutCd = 0; this.hasPrev = false; this.checkAcc = 0;
    for (const a of this.arches) { a.state = 0; a.x = CX; a.dir = Math.random() < 0.5 ? 1 : -1; }
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'moving-finish', text: 'Thread 4 drifting arches' });
    this.game.hud.toast('FINISH RUN LIVE', `Thread 4 drifting arches in ${RUN_S / 60} minutes - aim at where it WILL be - pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private spawnRival() {
    this.rivalIdx = 0; this.rivalX = CX; this.rivalZ = -336;
    const spawn = (typeof (this.game as any).spawnVehicle === 'function') ? (this.game as any).spawnVehicle : null;
    if (spawn) {
      try {
        const v = spawn.call(this.game, 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan', new THREE.Vector3(CX, 0.9, -336), 0, 0xd8322a) as Vehicle;
        if (v) { this.rival = v; v.driver = 'ai'; v.input.handbrake = false; return; }
      } catch { /* fall through to prop rival */ }
    }
    const g = new THREE.Group(); g.name = 'moving-finish-rival';
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color: 0xd8322a, roughness: 0.35, metalness: 0.6 }));
    body.position.y = 0.55; g.add(body);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.0), mats.std({ color: 0x16202c, roughness: 0.2, metalness: 0.4 }));
    cab.position.set(0, 1.05, -0.2); g.add(cab);
    g.position.set(CX, 0, -336); this.group.add(g); this.rivalMesh = g;
  }

  private stop(win: boolean) {
    if (!this.running && !this.rival && !this.rivalMesh) return;
    const was = this.running; this.running = false;
    this.clearRival(); this.setHud('');
    if (!was) return;
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'moving-finish' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'moving finish run' });
      this.game.hud.toast('ALL FOUR THREADED', `+${PAY.big} dollars - you aimed at tomorrow`);
    } else if (this.threaded >= 2) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'moving-finish' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'moving finish partial' });
      this.game.hud.toast('RUN OVER', `${this.threaded} of 4 threaded - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moving-finish' });
      this.game.hud.toast('RUN OVER', `${this.threaded} of 4 threaded - lead the arch`);
    }
  }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    if (this.rivalMesh) {
      this.group.remove(this.rivalMesh);
      this.rivalMesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
      this.rivalMesh = null;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private predict(a: Arch, dist: number, speed: number): number {
    const eta = THREE.MathUtils.clamp(dist / Math.max(speed, 6), 0, 10);
    let px = a.x + a.dir * DRIFT * eta;
    if (px > HI) px = HI - (px - HI); if (px < LO) px = LO + (LO - px);
    return THREE.MathUtils.clamp(px, LO, HI);
  }

  private steerRival(dt: number) {
    const target = this.arches[Math.min(this.rivalIdx, this.arches.length - 1)];
    if (!target) return;
    const rx = this.rival ? this.rival.position.x : this.rivalX;
    const rz = this.rival ? this.rival.position.z : this.rivalZ;
    const tx = target.x + (this.rivalIdx === this.idx ? 0 : 1.2);
    if (this.rival && !this.rival.destroyed) {
      const v = this.rival;
      const dx = tx - v.position.x, dz = target.z - v.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 3) { this.rivalIdx = Math.min(this.rivalIdx + 1, this.arches.length - 1); v.input.throttle = 0.4; v.input.steer = 0; return; }
      const fwd = v.forward(_fwd);
      const ang = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz);
      let throttle = Math.abs(ang) > 2.2 ? -0.6 : 1;
      v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * 2.2, -1, 1);
      if (v.speed > (dist > 40 ? 22 : 16) && throttle > 0) throttle = -0.3;
      if (dist < 8 && v.speed > 3) throttle = -0.4;
      v.input.throttle = throttle; v.input.handbrake = false;
    } else if (this.rivalMesh) {
      const dx = tx - this.rivalX, dz = target.z - this.rivalZ;
      const dist = Math.hypot(dx, dz);
      if (dist < 3) this.rivalIdx = Math.min(this.rivalIdx + 1, this.arches.length - 1);
      const step = Math.min(dist, 15 * dt);
      if (dist > 0.1) { this.rivalX += (dx / dist) * step; this.rivalZ += (dz / dist) * step; }
      this.rivalMesh.position.set(this.rivalX, 0, this.rivalZ);
      this.rivalMesh.rotation.y = Math.atan2(dx, dz);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.cones.visible = near && this.running;
    for (const a of this.arches) a.mesh.visible = this.running;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.elapsed += d;
    for (const a of this.arches) {
      a.x += a.dir * DRIFT * d;
      if (a.x > HI) { a.x = HI; a.dir = -1; } else if (a.x < LO) { a.x = LO; a.dir = 1; }
      a.mesh.position.x = a.x;
    }
    if (!this.running) {
      this.predRing.setVisible(false);
      this.ring.set(CX, 0.06, ARCH_ZS[0], 4); this.ring.setVisible(true);
      const p = this.game.player.position;
      if (!this.game.dead && this.open() && (p.x - START_X) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'moving-finish-start', x: START_X, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Moving finish run - thread 4 arches - ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      this.blip.x = START_X; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      return;
    }
    const active = this.arches[this.idx];
    if (!active) { this.stop(false); return; }
    this.left -= d;
    if (this.left <= 0) { this.stop(false); return; }
    this.cutCd = Math.max(0, this.cutCd - d);
    this.ring.set(active.x, 0.06, active.z, 4); this.ring.setVisible(true);
    const pv = this.game.player.vehicle;
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    const speed = pv ? Math.abs(pv.speed) : 0;
    const dist = Math.abs(pz - active.z);
    const predX = this.predict(active, Math.hypot(px - active.x, pz - active.z), speed);
    this.predRing.set(predX, 0.08, active.z, 3.6);
    this.predRing.setColor(pv && Math.abs(px - predX) <= HALF_W ? 0x3cdc5a : 0xffc833);
    this.predRing.setVisible(!!pv);
    this.blip.x = predX; this.blip.z = active.z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`ARCH ${this.idx + 1}/4  ${Math.ceil(this.left)}s  aim x ${predX.toFixed(0)}`);
    this.steerRival(d);
    // rival cut: close behind / beside the player near the active arch
    const rx = this.rival ? this.rival.position.x : this.rivalX;
    const rz = this.rival ? this.rival.position.z : this.rivalZ;
    if ((this.rival || this.rivalMesh) && this.cutCd <= 0 && dist < 20 && (px - rx) ** 2 + (pz - rz) ** 2 < 25) {
      this.cutCd = 12; this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('RIVAL CUTS YOU OFF', '-10 s - the arch keeps drifting');
      this.game.wanted?.addHeat?.(5);
    }
    // drift / thread check: 10 Hz, only in a car
    this.checkAcc += d;
    if (this.checkAcc < 0.1 || !pv || pv.destroyed) return;
    this.checkAcc = 0;
    const vx = pv.position.x, vz = pv.position.z;
    if (Math.abs(vz - active.z) <= 2.2 && Math.abs(vx - active.x) <= HALF_W) {
      active.state = 1; this.threaded++;
      this.game.hud.toast(`ARCH ${this.idx + 1} THREADED`, `${this.threaded} of 4 - next arch, aim ahead`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 });
      this.idx++;
      if (this.idx >= this.arches.length) this.stop(true);
    } else if (this.hasPrev && ((this.prevPlayerZ < active.z && vz > active.z + 4) || (this.prevPlayerZ > active.z && vz < active.z - 4))) {
      active.state = 2; this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('ARCH MISSED', '-10 s - the arch had moved on');
      this.idx++;
      if (this.idx >= this.arches.length) this.stop(false);
    }
    this.prevPlayerZ = vz; this.hasPrev = true;
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, idx: this.idx, threaded: this.threaded, left: Math.ceil(this.left), rival: !!(this.rival || this.rivalMesh), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.stop(false);
    this.ring.remove(); this.predRing.remove();
    this.cones.dispose();
    this.game.gfx.scene.remove(this.group);
    this.archGeo?.dispose(); this.archGeo = null;
    this.hud?.remove();
    delete (this.game as any).movingFinishRun;
  }
}
