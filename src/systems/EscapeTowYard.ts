import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 268, CZ = -218;
const GATE_X = CX + 11;
const NEAR = 300;
const TIME_LIMIT = 240;
const HOLD_FAIL = 4;
const HOOK_SPEED = 7;
const HOOK_REACH = 2.2;
const CAR_X = CX - 6, CAR_Z = CZ;
const TRUCK_X = CX + 8, TRUCK_Z = CZ;

const _scratch = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  g.translate(x, y, z); tint(g, hex); parts.push(g);
}

export class EscapeTowYard implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private fallbackTruck = new THREE.Group();
  private fallbackCar = new THREE.Group();
  private rope!: THREE.Line;
  private ropePos!: THREE.BufferAttribute;
  private ropeMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private startRing!: InstHandle;
  private gateRing!: InstHandle;
  private hookTip!: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: GATE_X, z: CZ, color: '#ff9d2e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private fallback = false;
  private truck: Vehicle | null = null;
  private escapeCar: Vehicle | null = null;
  private hookState: 'seeking' | 'attached' | 'loose' = 'loose';
  private hookX = TRUCK_X; private hookY = 2.2; private hookZ = TRUCK_Z;
  private hookCd = 0;
  private holdSecs = 0;
  private checkAcc = 0;
  private cuts = 0;
  private gateOpen = false;
  private gateWarnCd = 0;
  private hookArmed = false;
  private gigPaid = false;
  private timeLeft = TIME_LIMIT;
  private prevH = -1;
  private lastDay = -1e9;

  constructor(private game: Game) {
    (game as any).escapeTowYard = this;
    this.group.name = 'escape-tow-yard';
    this.runGroup.name = 'escape-tow-yard-run';
    this.runGroup.userData.noBatch = true;
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.runGroup);
    this.buildStatic();
    props.add(this.group, 'bench', { x: CX - 5.2, z: CZ + 2.2, rotY: Math.PI / 2 });
    props.add(this.group, 'bench', { x: CX + 5.2, z: CZ - 2.2, rotY: -Math.PI / 2 });
    this.buildFallback();
    const ropeGeo = new THREE.BufferGeometry();
    this.ropePos = new THREE.BufferAttribute(new Float32Array(6), 3);
    ropeGeo.setAttribute('position', this.ropePos);
    this.geos.push(ropeGeo);
    this.ropeMat = mats.uniqueBasic({ color: 0xff9d2e });
    this.myMats.push(this.ropeMat);
    this.rope = new THREE.Line(ropeGeo, this.ropeMat);
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    this.group.add(this.rope);
    this.startRing = inst.add('ring', { x: CAR_X, y: 0.06, z: CAR_Z, scale: 3.2, color: 0xff9d2e, owner: this.group });
    this.gateRing = inst.add('ring', { x: GATE_X, y: 0.06, z: CZ, scale: 3.4, color: 0x3cdc5a, owner: this.group });
    this.hookTip = inst.add('cone', { x: TRUCK_X, y: 2, z: TRUCK_Z, sx: 0.5, sy: 0.8, sz: 0.5, color: 0xff9d2e, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'WRECKED - towed away'); });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 1; }

  private addMerged(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }
  private buildStatic() {
    // Permanent: old steam crane as a park monument on a round gravel bed.
    const parts: THREE.BufferGeometry[] = [];
    const GREEN = 0x3f5a47, GREEN_D = 0x2c4436, IRON = 0x4a525c, BRASS = 0xb8924e, GRAVEL = 0x8a8578, CREAM = 0xefe4cc;
    const bed = new THREE.CylinderGeometry(3.5, 3.6, 0.14, 20).toNonIndexed();
    bed.translate(CX, 0.07, CZ); parts.push(tint(bed, GRAVEL));
    // uneven gravel edge: scattered stones around the rim
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + (i % 3) * 0.1;
      const r = 3.45 + (i % 3) * 0.09;
      const st = new THREE.SphereGeometry(0.14 + (i % 3) * 0.05, 6, 5);
      st.scale(1.4, 0.6, 1); st.translate(CX + Math.cos(a) * r, 0.12, CZ + Math.sin(a) * r);
      parts.push(tint(st.toNonIndexed(), i % 2 ? 0x9a958a : 0x6f6a5f));
    }
    // base + two legs
    box(parts, CX, 0.35, CZ, 2.0, 0.7, 2.0, GREEN_D);
    box(parts, CX - 1.1, 1.2, CZ, 0.5, 1.9, 0.5, GREEN);
    box(parts, CX + 1.1, 1.2, CZ, 0.5, 1.9, 0.5, GREEN);
    // spoked wheels on the legs
    for (const dx of [-1.1, 1.1]) {
      const ring = new THREE.TorusGeometry(0.55, 0.07, 6, 14);
      ring.rotateY(Math.PI / 2); ring.translate(CX + dx, 0.6, CZ); parts.push(tint(ring.toNonIndexed(), IRON));
      for (let k = 0; k < 4; k++) { const sp = new THREE.BoxGeometry(0.07, 1.0, 0.07); sp.rotateX(k * Math.PI / 4); sp.translate(CX + dx, 0.6, CZ); parts.push(tint(sp.toNonIndexed(), BRASS)); }
    }
    // cab / boiler house
    box(parts, CX, 2.5, CZ, 2.0, 1.3, 1.8, GREEN);
    box(parts, CX, 3.2, CZ, 2.3, 0.18, 2.1, GREEN_D);
    box(parts, CX + 1.02, 2.5, CZ, 0.06, 0.7, 0.7, 0x2a3a33);
    box(parts, CX - 1.02, 2.5, CZ, 0.06, 0.7, 0.7, 0x2a3a33);
    // iron boom angled up to the east, with hoist drum and hook cable
    const boom = new THREE.BoxGeometry(4.6, 0.28, 0.28);
    boom.rotateZ(0.55); boom.translate(CX + 1.6, 3.9, CZ); parts.push(tint(boom.toNonIndexed(), IRON));
    const cable = new THREE.CylinderGeometry(0.03, 0.03, 3.2, 5);
    cable.translate(CX + 3.2, 3.0, CZ); parts.push(tint(cable.toNonIndexed(), 0x22242a));
    const hook = new THREE.ConeGeometry(0.16, 0.35, 6); hook.rotateX(Math.PI); hook.translate(CX + 3.2, 1.3, CZ); parts.push(tint(hook.toNonIndexed(), BRASS));
    // chimney + brass name plate
    const chim = new THREE.CylinderGeometry(0.16, 0.22, 1.1, 8);
    chim.translate(CX - 0.6, 3.8, CZ); parts.push(tint(chim.toNonIndexed(), 0x33393f));
    box(parts, CX, 2.1, CZ + 0.92, 1.3, 0.35, 0.06, BRASS);
    box(parts, CX, 2.1, CZ + 0.97, 1.1, 0.2, 0.03, GREEN_D);
    // ivy on the west leg
    for (let i = 0; i < 5; i++) {
      const leaf = new THREE.SphereGeometry(0.28 - i * 0.03, 7, 5);
      leaf.scale(0.5, 1.2, 1); leaf.translate(CX - 1.1 - 0.3, 0.7 + i * 0.4, CZ - 0.3 + (i % 2) * 0.5);
      parts.push(tint(leaf.toNonIndexed(), i % 2 ? 0x3f6b47 : 0x2c5536));
    }
    this.addMerged(parts, this.group);
    // Run only: fence, gate, blocks and cubes (hidden until a run starts).
    const run: THREE.BufferGeometry[] = [];
    const x0 = CX - 11, x1 = GATE_X, z0 = CZ - 11, z1 = CZ + 11;
    for (let x = x0; x <= x1; x += 4.5) { box(run, x, 0.55, z0, 0.22, 1.1, 0.22, 0x8a8f96); box(run, x, 0.55, z1, 0.22, 1.1, 0.22, 0x8a8f96); }
    for (let z = z0; z <= z1; z += 4.5) {
      box(run, x0, 0.55, z, 0.22, 1.1, 0.22, 0x8a8f96);
      if (Math.abs(z - CZ) > 5) box(run, x1, 0.55, z, 0.22, 1.1, 0.22, 0x8a8f96);
    }
    box(run, (x0 + x1) / 2, 0.55, z0, x1 - x0, 0.1, 0.1, 0x6b6f76);
    box(run, (x0 + x1) / 2, 1.0, z0, x1 - x0, 0.1, 0.1, 0x6b6f76);
    box(run, (x0 + x1) / 2, 0.55, z1, x1 - x0, 0.1, 0.1, 0x6b6f76);
    box(run, (x0 + x1) / 2, 1.0, z1, x1 - x0, 0.1, 0.1, 0x6b6f76);
    box(run, x0, 0.55, (z0 + z1) / 2, 0.1, 0.1, z1 - z0, 0x6b6f76);
    box(run, x0, 1.0, (z0 + z1) / 2, 0.1, 0.1, z1 - z0, 0x6b6f76);
    box(run, x1, 0.55, CZ - 7.5, 0.1, 0.1, 5, 0x6b6f76);
    box(run, x1, 1.0, CZ - 7.5, 0.1, 0.1, 5, 0x6b6f76);
    box(run, x1, 0.55, CZ + 7.5, 0.1, 0.1, 5, 0x6b6f76);
    box(run, x1, 1.0, CZ + 7.5, 0.1, 0.1, 5, 0x6b6f76);
    box(run, x1 + 0.4, 1.4, CZ - 4.6, 0.5, 2.8, 0.5, 0xd8622a);
    box(run, x1 + 0.4, 1.4, CZ + 4.6, 0.5, 2.8, 0.5, 0xd8622a);
    box(run, x1 + 0.4, 2.9, CZ, 0.4, 0.7, 9.6, 0x1d2733);
    box(run, x1 + 0.4, 2.9, CZ - 2.4, 0.45, 0.4, 2.2, 0xffd23f);
    box(run, x1 + 0.4, 2.9, CZ + 2.4, 0.45, 0.4, 2.2, 0xffd23f);
    box(run, CX - 14, 1.6, z0 - 0.6, 0.25, 3.2, 0.25, 0x33333a);
    for (const [cx, cz] of [[CX - 14, CZ - 7], [CX - 12, CZ + 7], [CX + 12, CZ - 8], [CX + 14, CZ + 8], [CX, CZ - 9], [CX, CZ + 9]] as const) box(run, cx, 0.35, cz, 0.55, 0.7, 0.55, 0xff6a1a);
    for (let i = 0; i < 3; i++) box(run, CX - 16, 0.25 + i * 0.5, CZ + 4, 1.1, 0.5, 1.1, 0x1c1c20);
    this.addMerged(run, this.runGroup);
    this.lampMat = mats.unique({ color: 0xfff2b0, emissive: 0xffd23f, emissiveIntensity: 1.6 });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), this.lampMat);
    lamp.position.set(CX - 14, 3.45, z0 - 0.6);
    this.geos.push(lamp.geometry);
    this.runGroup.add(lamp);
  }

  private fallbackVehicle(kind: 'truck' | 'car', x: number, z: number, color: number) {
    const parts: THREE.BufferGeometry[] = [];
    if (kind === 'truck') {
      box(parts, 0, 0.8, 0, 2.2, 1.4, 6.4, color);
      box(parts, 0, 1.5, 3.5, 2.1, 1.2, 1.6, 0x222831);
      box(parts, 0, 1.0, 2.6, 2.3, 0.5, 1.2, 0x444444);
    } else {
      box(parts, 0, 0.6, 0, 1.8, 0.7, 4.2, color);
      box(parts, 0, 1.15, -0.2, 1.6, 0.6, 2.0, 0x222831);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    m.castShadow = false; m.position.set(x, 0, z);
    return m;
  }

  private buildFallback() {
    this.fallbackTruck.visible = false;
    this.fallbackCar.visible = false;
    const t = this.fallbackVehicle('truck', TRUCK_X, TRUCK_Z, 0x3a5a8a);
    const c = this.fallbackVehicle('car', CAR_X, CAR_Z, 0xd8121f);
    if (t) { t.rotation.y = -Math.PI / 2; this.fallbackTruck.add(t); }
    if (c) { c.rotation.y = Math.PI / 2; this.fallbackCar.add(c); }
    this.runGroup.add(this.fallbackTruck, this.fallbackCar);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TOW YARD CLOSED', 'Escapes run 19:00-01:00'); return; }
    this.fallback = false;
    const truckKind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
    const carKind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      if (typeof this.game.spawnVehicle !== 'function') throw new Error('no spawnVehicle');
      this.truck = this.game.spawnVehicle(truckKind, new THREE.Vector3(TRUCK_X, 0.9, TRUCK_Z), -Math.PI / 2, 0x3a5a8a);
    } catch { this.truck = null; }
    try {
      if (this.truck) this.escapeCar = this.game.spawnVehicle(carKind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0xd8121f);
    } catch { this.escapeCar = null; }
    if (!this.truck || !this.escapeCar) {
      if (this.truck && !this.truck.destroyed) { try { this.game.removeVehicle(this.truck); } catch { /* gone */ } this.truck = null; }
      if (this.escapeCar && !this.escapeCar.destroyed) { try { this.game.removeVehicle(this.escapeCar); } catch { /* gone */ } this.escapeCar = null; }
      this.fallback = true;
      this.fallbackTruck.visible = true; this.fallbackCar.visible = true;
    } else {
      this.truck.driver = 'ai'; this.truck.input.handbrake = false;
      this.escapeCar.input.handbrake = true;
    }
    this.active = true;
    this.hookState = 'loose'; this.hookCd = 1.2; this.holdSecs = 0; this.checkAcc = 0;
    this.cuts = 0; this.gateOpen = false; this.gateWarnCd = 0; this.hookArmed = false; this.gigPaid = false; this.timeLeft = TIME_LIMIT;
    this.gateRing.setColor(0xff2a22);
    this.hookX = this.truckPosX(); this.hookY = 2.2; this.hookZ = this.truckPosZ();
    this.game.bus.emit('mission', { kind: 'start', id: 'escape-tow-yard', text: 'Escape the tow yard - dodge the hook, cut the rope, drive out the gate' });
    this.game.bus.emit('crime', { kind: 'tow-yard-escape', heat: 25, position: this.game.player.position.clone() });
    try { this.game.wanted?.addHeat?.(10); } catch { /* wanted missing */ }
    this.game.hud.toast('TOW YARD ESCAPE', `Hook holds ${HOLD_FAIL} s = towed. Three cuts open the gate, then drive out.`);
  }

  stop() { this.end(false, 'ESCAPE CANCELLED'); }

  private truckPosX() { return this.truck && !this.truck.destroyed ? this.truck.position.x : TRUCK_X; }
  private truckPosZ() { return this.truck && !this.truck.destroyed ? this.truck.position.z : TRUCK_Z; }
  private targetPos(out: THREE.Vector3): THREE.Vector3 {
    if (this.escapeCar && !this.escapeCar.destroyed) return out.copy(this.escapeCar.position);
    return out.copy(this.game.player.position);
  }

  private steerTowTruck() {
    const v = this.truck;
    if (!v || v.destroyed) return;
    const tx = this.escapeCar && !this.escapeCar.destroyed ? this.escapeCar.position.x : this.game.player.position.x;
    const tz = this.escapeCar && !this.escapeCar.destroyed ? this.escapeCar.position.z : this.game.player.position.z;
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = dist > 12 ? 0.7 : dist > 6 ? 0.35 : 0;
  }

  private cutRope() {
    if (!this.active || this.hookState === 'loose') return;
    this.hookState = 'loose';
    this.hookCd = 8.5; // it is wound in again
    this.holdSecs = 0;
    this.cuts++;
    if (!this.gateOpen && this.cuts >= 3) { this.gateOpen = true; this.gateRing.setColor(0x3cdc5a); }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'rope cut' });
    this.game.hud.toast(`ROPE CUT ${this.cuts}/3`, this.cuts === 3 ? `+${PAY.job} dollars - the gate is open, drive out` : `+${PAY.job} dollars - the hook resets, dodge again`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slash_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.hookX, 1.2, this.hookZ) });
    if (this.cuts >= 3 && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'three rope cuts' });
      this.game.hud.toast('THREE CUTS!', `+${PAY.gig} dollars - now drive out the gate`);
    }
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.gateOpen = false; this.gateWarnCd = 0; this.hookArmed = false;
    this.hookState = 'loose';
    this.rope.visible = false;
    this.hookTip.setVisible(false);
    this.clearVehicles();
    this.fallbackTruck.visible = false;
    this.fallbackCar.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'escape-tow-yard' });
    if (why) this.game.hud.toast(ok ? 'ESCAPED THE YARD' : 'TOWED AWAY', why);
    this.setHud('');
  }

  private clearVehicles() {
    for (const v of [this.truck, this.escapeCar]) {
      if (!v || v.destroyed) continue;
      if (this.game.player.vehicle === v) continue;
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; v.driver = null; this.game.removeVehicle(v); } catch { /* already gone */ }
    }
    this.truck = null; this.escapeCar = null;
  }

  private win() {
    const loose = this.hookState === 'loose';
    const pay = loose ? PAY.gig * 2 : PAY.gig;
    this.game.bus.emit('cash', { amount: pay, reason: 'tow yard escape' });
    this.end(true, loose ? `Gate clear, hook loose - double pay: +${pay} dollars` : `Gate clear, hook still on - +${pay} dollars`);
  }

  private updateHook(dt: number) {
    const tx = this.truckPosX(), tz = this.truckPosZ();
    if (this.hookCd > 0) {
      this.hookCd -= dt;
      this.hookX += (tx - this.hookX) * Math.min(1, dt * 6);
      this.hookY += (2.2 - this.hookY) * Math.min(1, dt * 6);
      this.hookZ += (tz - this.hookZ) * Math.min(1, dt * 6);
      return;
    }
    const tp = this.targetPos(_scratch);
    const dx = tp.x - this.hookX, dz = tp.z - this.hookZ;
    const dist = Math.hypot(dx, dz);
    if (this.hookState === 'attached') {
      this.hookX = tp.x; this.hookY = Math.max(1.1, tp.y + 0.7); this.hookZ = tp.z;
      const car = this.escapeCar;
      if (car && !car.destroyed && car.speedKmh > 35) { // driving fast shakes the hook loose
        this.hookState = 'loose'; this.hookCd = 1.2; this.holdSecs = 0;
        this.game.hud.toast('HOOK SHOOK LOOSE', 'Keep driving - or cut the rope');
      }
      return;
    }
    if (dist <= HOOK_REACH) {
      this.hookState = 'attached'; this.holdSecs = 0;
      this.game.hud.toast('HOOK ON!', `${HOLD_FAIL} seconds and you are towed - hold to cut the rope`);
      return;
    }
    const step = Math.min(dist, HOOK_SPEED * dt);
    this.hookX += (dx / dist) * step;
    this.hookZ += (dz / dist) * step;
    this.hookY += (1.4 - this.hookY) * Math.min(1, dt * 3);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active && near;
    if (!near) { this.setHud(''); return; }
    const h = this.game.gfx.timeOfDay;
    if (h >= 6 && this.prevH >= 0 && this.prevH < 6 && this.game.time - this.lastDay > 300) this.lastDay = this.game.time;
    this.prevH = h;
    const inter = (this.game as any).interact;
    const p = this.game.player.position;
    if (!this.active) {
      this.rope.visible = false;
      this.hookTip.setVisible(false);
      this.startRing.setVisible(this.hoursOpen());
      this.gateRing.setVisible(false);
      if (inter && this.hoursOpen() && !this.game.dead && (p.x - CAR_X) ** 2 + (p.z - CAR_Z) ** 2 < 64) {
        inter.offer({
          id: 'escape-tow-yard-start', x: CAR_X, y: 1, z: CAR_Z, r: 8, priority: 4, vehicleOk: true,
          label: `Escape the tow yard - ${PAY.job} dollars a cut, gate pays ${PAY.gig * 2} dollars loose`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'TIME UP - the hook wins'); return; }
    if (this.gateWarnCd > 0) this.gateWarnCd -= d;
    const wait = !this.fallback && !!this.escapeCar && !this.escapeCar.destroyed && this.game.player.vehicle !== this.escapeCar; // the hook waits until you sit in the red car
    if (!wait && !this.hookArmed && !this.fallback && this.escapeCar && !this.escapeCar.destroyed && this.game.player.vehicle === this.escapeCar) { this.hookArmed = true; this.hookCd = 2; }
    if (!wait) { this.steerTowTruck(); this.updateHook(d); }
    // 1 Hz hook check: five consecutive attached ticks = towed away.
    this.checkAcc += d;
    if (this.checkAcc >= 1) {
      this.checkAcc = 0;
      if (this.hookState === 'attached' && !wait) {
        this.holdSecs++;
        if (this.holdSecs >= HOLD_FAIL) { this.end(false, 'HOOK HELD TOO LONG - towed away'); return; }
      } else this.holdSecs = 0;
    }
    if (this.gateOpen) { this.blip.x = GATE_X + 3; this.blip.z = CZ; this.blip.color = '#ff9d2e'; }
    else { this.blip.x = this.hookX; this.blip.z = this.hookZ; this.blip.color = '#ff2a22'; }
    this.game.frameBlips.push(this.blip);
    this.startRing.setVisible(false);
    this.gateRing.setVisible(true);
    this.gateRing.setColor(this.gateOpen ? 0x3cdc5a : 0xff2a22);
    // Gate win: escape car (or the player on foot in fallback mode) crosses east through the gap.
    const inGate = Math.abs(p.z - CZ) < 5;
    const carOut = this.escapeCar && !this.escapeCar.destroyed && this.game.player.vehicle === this.escapeCar
      && this.escapeCar.position.x > GATE_X + 1 && inGate;
    const footOut = this.fallback && p.x > GATE_X + 1 && inGate;
    if (carOut || footOut) {
      if (!this.gateOpen) {
        if (this.gateWarnCd <= 0) { this.gateWarnCd = 5; this.game.hud.toast('GATE LOCKED', 'Cut the rope three times - then the gate opens'); }
      } else { this.win(); return; }
    }
    // Cut offer near the hook while it is taut or attached.
    if (inter && this.hookState === 'attached' && (p.x - this.hookX) ** 2 + (p.z - this.hookZ) ** 2 < 36) {
      inter.offer({
        id: 'escape-tow-yard-cut', x: this.hookX, y: 1, z: this.hookZ, r: 6, priority: 9, hold: 2, vehicleOk: true,
        label: `Cut the rope - +${PAY.job} dollars${this.cuts < 3 ? ` (cut ${this.cuts}/3)` : ''}`,
        act: () => this.cutRope(),
      });
    }
    const a = this.ropePos.array as Float32Array;
    a[0] = this.truckPosX(); a[1] = 2.6; a[2] = this.truckPosZ();
    a[3] = this.hookX; a[4] = this.hookY; a[5] = this.hookZ;
    this.ropePos.needsUpdate = true;
    this.rope.visible = true;
    this.ropeMat.color.setHex(this.hookState === 'attached' ? 0xff4444 : 0xff9d2e);
    this.hookTip.setVisible(true);
    this.hookTip.set(this.hookX, this.hookY + 0.4, this.hookZ, 0.6);
    this.hookTip.setColor(this.hookState === 'attached' ? 0xff4444 : 0xff9d2e);
    const secs = Math.ceil(this.timeLeft);
    const holdTxt = this.hookState === 'attached' ? ` HOOK HELD ${Math.max(0, HOLD_FAIL - this.holdSecs)}s!` : this.hookState === 'loose' ? ' HOOK LOOSE' : ' HOOK INCOMING';
    const hudTail = wait ? ' - GET IN THE RED CAR' : !this.gateOpen ? ` HOOK INCOMING - cut the rope ${3 - this.cuts} more time${this.cuts < 2 ? 's' : ''}, then the gate opens${this.hookState === 'attached' ? holdTxt : ''}` : `${holdTxt} - DRIVE OUT THE EAST GATE`;
    this.setHud(`TOW ESCAPE ${this.cuts}/3 CUTS - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} LEFT${hudTail}`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      hook: this.hookState,
      gateOpen: this.gateOpen,
      hookCd: Math.round(this.hookCd * 10) / 10,
      cuts: this.cuts,
      holdSecs: this.holdSecs,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      fallback: this.fallback,
      hoursOpen: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearVehicles();
    this.rope.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.startRing.remove();
    this.gateRing.remove();
    this.hookTip.remove();
    this.hud?.remove();
    delete (this.game as any).escapeTowYard;
  }
}
