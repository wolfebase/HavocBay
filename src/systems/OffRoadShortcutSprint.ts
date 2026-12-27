import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';

const CX = 177, CZ = -212;
const NEAR = 300;
const DURATION = 180;
const GATES: { x: number; z: number; yaw: number }[] = [
  { x: 177, z: -212, yaw: 0.4 },
  { x: 216, z: -344, yaw: -0.7 },
  { x: 112, z: -368, yaw: 1.1 },
  { x: 176, z: -424, yaw: -0.3 },
];
// Patrol loop on the road edges around the park (road lines are multiples of 64).
const PATROL: { x: number; z: number }[] = [
  { x: 134, z: -244 }, { x: 186, z: -244 }, { x: 186, z: -336 }, { x: 134, z: -336 },
];
const PAINTS = [0x2a6fd8, 0xd8121f, 0x2e8b57];

function offRoad(x: number, z: number): boolean {
  const mx = Math.abs(((x % 64) + 64) % 64 - 32) - 32; // -32..0 offset from nearest line
  const mz = Math.abs(((z % 64) + 64) % 64 - 32) - 32;
  return Math.abs(mx) > 9 && Math.abs(mz) > 9;
}
function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class OffRoadShortcutSprint implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private gateHoops: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private traffic: Vehicle[] = [];
  private patrolIdx = [0, 2, 1];
  private hitCd = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 10 };
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _up = new THREE.Vector3(0, 1, 0);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).offRoadShortcutSprint = this;
    this.group.name = 'off-road-shortcut-sprint';
    this.runGroup.name = 'off-road-shortcut-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.gateHoops = inst.batch('hoop', GATES.length, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x3cdc5a, owner: this.runGroup });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2b4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshGates();
  }

  private buildDressing() {
    props.add(this.group, 'sign', { x: CX, z: CZ - 5, rotY: 0, text: 'SHORTCUT\nSPRINT', color: 0x6a7a4a });
    const parts: THREE.BufferGeometry[] = [];
    for (const g of GATES) {
      const fwd = new THREE.Vector3(Math.sin(g.yaw), 0, Math.cos(g.yaw));
      const right = new THREE.Vector3(fwd.z, 0, -fwd.x);
      for (const s of [-1, 1]) {
        const pole = new THREE.BoxGeometry(0.35, 3.4, 0.35).toNonIndexed();
        tint(pole, 0xe8e8e8);
        pole.translate(g.x + right.x * 3.4 * s, 1.7, g.z + right.z * 3.4 * s);
        parts.push(pole);
        const tip = new THREE.ConeGeometry(0.45, 1.1, 8).toNonIndexed();
        tint(tip, 0x3cdc5a);
        tip.translate(g.x + right.x * 3.4 * s, 3.95, g.z + right.z * 3.4 * s);
        parts.push(tip);
      }
      const bar = new THREE.BoxGeometry(7.2, 0.4, 0.4).toNonIndexed();
      tint(bar, 0x2ea84a);
      bar.rotateY(-g.yaw + Math.PI / 2);
      bar.translate(g.x, 3.4, g.z);
      parts.push(bar);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private refreshGates() {
    if (!this.gateHoops) return;
    for (let i = 0; i < GATES.length; i++) {
      const g = GATES[i];
      this._q.setFromAxisAngle(this._up, g.yaw);
      this._v.set(g.x, 1.8, g.z);
      this._s.set(1, 1, 1);
      this._m.compose(this._v, this._q, this._s);
      this.gateHoops.setMatrixAt(i, this._m);
      this.gateHoops.setColorAt(i, this._c.set(i < this.idx ? 0x2ea84a : i === this.idx ? 0xffd23f : 0x888888));
    }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 19;
  }

  private start() {
    if (this.active || this.disposed) return;
    let car: Vehicle | null = this.game.player.vehicle ?? null;
    if (!car) {
      const kind = 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
      car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 1, CZ), 0.4, 0x2ea84a);
      this.game.hud.toast('SHORTCUT CAR', 'Get in the green SUV to run the sprint');
      return;
    }
    this.active = true; this.idx = 0; this.timeLeft = DURATION; this.hitCd = 0;
    this.runGroup.visible = true;
    this.spawnTraffic();
    this.refreshGates();
    this.game.bus.emit('mission', { kind: 'start', id: 'off-road-shortcut-sprint', text: 'Off-road shortcut sprint' });
    this.game.bus.emit('toast', { big: 'SHORTCUT SPRINT', small: `Thread ${GATES.length} off-road gates in 3 minutes` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnTraffic() {
    for (const c of this.traffic) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.traffic.length = 0;
    for (let i = 0; i < 3; i++) {
      const kind = ['sedan', 'suv', 'taxi'][i] in VEHICLE_SPECS ? ['sedan', 'suv', 'taxi'][i] : 'sedan';
      const p = PATROL[i * 2 % PATROL.length];
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(p.x, 1, p.z), 0, PAINTS[i % PAINTS.length]);
      v.driver = 'ai';
      this.traffic.push(v);
    }
  }

  private clearGate() {
    const car = this.game.player.vehicle;
    if (!car || this.idx >= GATES.length) return;
    const g = GATES[this.idx];
    const speed = Math.abs(car.speed);
    let pay: number = PAY.petty;
    if (speed > 12) pay *= 2;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    if (wanted) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'shortcut gate' });
    this.game.hud.toast('GATE CLEARED', `+${pay} dollars${speed > 12 ? ' - flying!' : ''}${wanted ? ' - wanted bonus' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(g.x, 1, g.z) });
    this.idx++;
    this.refreshGates();
    if (this.idx >= GATES.length) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    for (const c of this.traffic) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.traffic.length = 0;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'shortcut sprint finish' });
      this.game.hud.toast('SHORTCUT DONE', `+${PAY.score} dollars - park beats road`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'off-road-shortcut-sprint' });
    } else {
      this.game.hud.toast('SPRINT LOST', 'The road wins this time');
      this.game.bus.emit('mission', { kind: 'fail', id: 'off-road-shortcut-sprint' });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) return;

    const car = this.game.player.vehicle ?? null;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const showStart = !this.active && this.inHours() && !!car && !this.game.dead
      && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900;

    if (showStart) {
      (this.game as any).interact?.offer({
        id: 'off-road-shortcut-start', x: CX, y: 1, z: CZ, r: 30, priority: 5, vehicleOk: true,
        label: `Start shortcut sprint - ${GATES.length} off-road gates, ${PAY.score} dollars to finish`,
        act: () => this.start(),
      });
    } else if (!this.active) {
      this.setHud(!this.inHours() ? `Shortcut Sprint ${Math.floor(hour) < 11 ? 'opens 11:00' : 'closed until 11:00'} - park gates at ${CX}, ${CZ}` : '');
    }

    if (!this.active) return;
    if (!car) { this.finish(false); return; }

    this.timeLeft -= dt;
    if (this.hitCd > 0) this.hitCd -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }

    const g = GATES[this.idx];
    this.blip.x = g.x; this.blip.z = g.z;
    this.blip.color = offRoad(car.position.x, car.position.z) ? '#3cdc5a' : '#ffd23f';
    this.game.frameBlips.push(this.blip);

    const d2 = (car.position.x - g.x) ** 2 + (car.position.z - g.z) ** 2;
    if (d2 < 36 && offRoad(car.position.x, car.position.z) && !this.game.dead) {
      const speed = Math.abs(car.speed);
      (this.game as any).interact?.offer({
        id: `off-road-gate-${this.idx}`, x: g.x, y: 1, z: g.z, r: 6, priority: 7, vehicleOk: true, hold: 1,
        label: `Work gate ${this.idx + 1}/${GATES.length} - hold to clear${speed > 12 ? ` - flying bonus x2` : ''} - ${PAY.petty} dollars`,
        act: () => this.clearGate(),
      });
    }
    this.setHud(`SHORTCUT ${this.idx + 1}/${GATES.length} - ${Math.ceil(this.timeLeft)}s - ${offRoad(car.position.x, car.position.z) ? 'OFF-ROAD' : 'ON ROAD - get off the grid'}`);

    // Traffic patrols the road edges; a brush costs 10 seconds.
    for (let i = 0; i < this.traffic.length; i++) {
      const v = this.traffic[i];
      if (!v || v.destroyed) continue;
      const wp = PATROL[this.patrolIdx[i] % PATROL.length];
      const dx = wp.x - v.position.x, dz = wp.z - v.position.z;
      if (dx * dx + dz * dz < 25) this.patrolIdx[i] = (this.patrolIdx[i] + 1) % PATROL.length;
      const f = v.forward(this._v);
      const want = Math.atan2(dx, dz), have = Math.atan2(f.x, f.z);
      let diff = want - have;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      v.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
      v.input.throttle = Math.abs(diff) > 1.2 ? 0.2 : 0.65;
      v.input.handbrake = false;
      const px = v.position.x - car.position.x, pz = v.position.z - car.position.z;
      if (px * px + pz * pz < 20 && this.hitCd <= 0) {
        this.hitCd = 3; this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('TRAFFIC BRUSH', '-10 seconds - stay in the park');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: v.position });
      }
    }
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, gates: this.idx, timeLeft: Math.round(this.timeLeft), traffic: this.traffic.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.traffic) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.traffic.length = 0;
    this.gateHoops?.dispose(); this.gateHoops = null;
    this.startRing?.remove(); this.startRing = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).offRoadShortcutSprint;
  }
}
