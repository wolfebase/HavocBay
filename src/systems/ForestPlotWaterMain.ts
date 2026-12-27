// clearing: 30
/**
 * S4148 - Forest Plot Water Main, the greed rebuild. The fun is: greed is the
 * pressure - every burst you skip banks more and floods more, so you fix or
 * you flood, but never both. One 150 s shift, six bursts. Fix a burst and bank
 * its value; skip it and the next burst is worth double (and double again).
 * Let a burst run out and it floods the plot: -10 s. Fix all six and the shift
 * pays PAY.job on top. A jet swinging into the lane raises heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -40, CZ = -2210, GY = 70.4;
const NEAR = 300;
const SHIFT_S = 150;
const BURST_S = 12;
const JET_LEN = 9;
const SPOTS: ReadonlyArray<readonly [number, number]> = [
  [-4.5, 2.5], [0, 5.5], [4.5, 2.5], [-3.5, -2.5], [3.5, -2.5], [0, 8.5],
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

export class ForestPlotWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private bursts!: InstBatch;
  private restRing!: ReturnType<typeof inst.add>;
  private floodDisc!: ReturnType<typeof inst.add>;
  private jet!: THREE.Mesh;
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.75, depthWrite: false });
  private lampMesh!: THREE.Mesh;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc22a, emissiveIntensity: 1 });
  private frontGeo: THREE.BufferGeometry | null = null;
  private pipeGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private runProps: THREE.Object3D[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0;
  private burstIdx = -1;
  private burstT = 0;
  private fixed = 0;
  private skipped = 0;
  private mult = 1;
  private jetAngle = 0;
  private jetBase = 0;
  private hitCd = 0;
  private checkAcc = 0;
  private laneHeatDone = false;
  private floodT = 0;

  constructor(private game: Game) {
    (game as any).forestPlotWaterMain = this;
    this.group.name = 'forest-plot-water-main';
    this.game.gfx.scene.add(this.group);

    const sign = props.add(this.group, 'sign', { x: CX - 2, y: GY, z: CZ - 9.6, rotY: Math.PI, text: 'WATERMAIN', color: 0xd8a02a, scale: 1.6 });
    sign.userData.hero = true;
    props.add(this.group, 'lamp', { x: CX - 7.5, y: GY, z: CZ - 6 });
    const stall = props.add(this.group, 'stall', { x: CX + 5.5, y: GY, z: CZ - 4, rotY: Math.PI, text: 'WATER PLANS', color: 0xd8a02a });
    const desk = props.add(this.group, 'desk', { x: CX - 5, y: GY, z: CZ - 3, rotY: Math.PI, text: 'FIX LOG', color: 0xd8a02a });
    const flood = props.add(this.group, 'floodlight', { x: CX + 6.5, y: GY, z: CZ - 8 });
    const cones = props.add(this.group, 'cones', { x: CX + 3, y: GY, z: CZ + 6.5, rotY: Math.PI / 2, color: 0xff7a1a });
    this.runProps = [stall, desk, flood, cones];
    for (const p of this.runProps) p.visible = false;

    this.buildFront();
    this.buildPipe();

    this.lampGeo = new THREE.BoxGeometry(0.42, 0.42, 0.42);
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.position.set(CX + 4.5, GY + 1.9, CZ + 4);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);

    this.bursts = inst.batch('ring', SPOTS.length, { owner: this.group, base: _m.clone().makeScale(1.3, 1.3, 1.3) });
    for (let i = 0; i < SPOTS.length; i++) {
      _m.makeTranslation(CX + SPOTS[i][0], GY + 0.06, CZ + SPOTS[i][1]);
      this.bursts.setMatrixAt(i, _m);
      this.bursts.setColorAt(i, _c.setHex(0xff4040));
    }
    this.bursts.visible = false;
    this.restRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ - 5, scale: 2.4, color: 0xd8a02a, owner: this.group });
    this.floodDisc = inst.add('disc', { x: CX, y: GY + 0.04, z: CZ, scale: 2.2, color: 0x2a7fff, owner: this.group });
    this.floodDisc.setVisible(false);

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.5, 1, 10, 1, true), this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);

    if (typeof this.game.spawnVehicle === 'function') {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 14, GY + 0.9, CZ + 12), -Math.PI / 2, 0xb5651d);
      if (this.car.input) this.car.input.handbrake = true;
    }

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    return mesh;
  }

  private buildFront() {
    const shared = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(g.toNonIndexed(), hex));
    const bx = CX - 2, bz = CZ - 7.5; // timber works front, facing -z toward the show spot
    for (const ox of [-4.5, 0, 4.5]) for (const oz of [-1.4, 1.4])
      push(new THREE.BoxGeometry(0.32, 4.2, 0.32).translate(bx + ox, GY + 2.1, bz + oz), 0x7a5230); // posts
    push(new THREE.BoxGeometry(10.4, 0.3, 0.3).translate(bx, GY + 4.15, bz - 1.4), 0x8a5a33); // top beam
    push(new THREE.BoxGeometry(10.4, 0.28, 0.28).translate(bx, GY + 4.15, bz + 1.4), 0x8a5a33);
    push(new THREE.BoxGeometry(10.6, 0.22, 3.4).rotateX(0.14).translate(bx, GY + 4.6, bz), 0x9a6a3a); // roof
    for (let i = 0; i < 4; i++)
      push(new THREE.BoxGeometry(2.3, 3.9, 0.12).translate(bx - 3.75 + i * 2.5, GY + 1.95, bz + 1.4), i % 2 ? 0x6e4a2a : 0x84603a); // back wall planks
    push(new THREE.BoxGeometry(4.6, 0.16, 0.9).translate(bx - 1.5, GY + 0.95, bz + 0.9), 0x5e4026); // workbench top
    push(new THREE.BoxGeometry(0.14, 0.95, 0.8).translate(bx - 3.4, GY + 0.48, bz + 0.9), 0x4a321e);
    push(new THREE.BoxGeometry(0.14, 0.95, 0.8).translate(bx + 0.4, GY + 0.48, bz + 0.9), 0x4a321e);
    push(new THREE.CylinderGeometry(0.24, 0.24, 1.6, 10).rotateX(Math.PI / 2).translate(bx - 1.6, GY + 1.35, bz + 0.9), 0xb5651d); // spare pipe on bench
    push(new THREE.BoxGeometry(0.8, 0.8, 0.8).translate(bx + 3.6, GY + 0.4, bz + 0.8), 0x8a6a3a); // crate
    push(new THREE.BoxGeometry(0.7, 0.7, 0.7).translate(bx + 3.6, GY + 1.15, bz + 0.8), 0x6e4a2a);
    push(new THREE.BoxGeometry(10.4, 0.24, 3.0).translate(bx, GY + 0.12, bz), 0x777777); // stone foot
    const mesh = this.merged(parts, shared);
    if (mesh) this.frontGeo = mesh.geometry;
  }

  private buildPipe() {
    const shared = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 });
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(g.toNonIndexed(), hex));
    push(new THREE.BoxGeometry(2.6, 0.35, 2.6).translate(CX, GY + 0.18, CZ + 1), 0x6d7278); // foot
    push(new THREE.CylinderGeometry(0.32, 0.32, 10, 10).rotateZ(Math.PI / 2).translate(CX, GY + 0.55, CZ + 1), 0x7a8a94); // main along x
    push(new THREE.CylinderGeometry(0.28, 0.28, 1.1, 10).translate(CX, GY + 1.1, CZ + 1), 0x8fa4ae); // burst riser
    push(new THREE.CylinderGeometry(0.45, 0.45, 0.22, 10).rotateZ(Math.PI / 2).translate(CX - 2.4, GY + 0.55, CZ + 1), 0x54626c);
    push(new THREE.CylinderGeometry(0.45, 0.45, 0.22, 10).rotateZ(Math.PI / 2).translate(CX + 2.4, GY + 0.55, CZ + 1), 0x54626c);
    push(new THREE.CylinderGeometry(0.26, 0.3, 1.3, 10).rotateX(0.9).translate(CX + 0.7, GY + 1.2, CZ + 1.3), 0xa83a2e); // snapped stub, rust
    push(new THREE.CylinderGeometry(0.2, 0.2, 9, 10).rotateZ(Math.PI / 2).translate(CX, GY + 1.3, CZ + 4), 0x5a6a74); // valve rail
    for (const ox of [-3.5, -1.2, 1.2, 3.5]) {
      push(new THREE.CylinderGeometry(0.08, 0.08, 0.55, 8).translate(CX + ox, GY + 1.6, CZ + 4), 0x54626c); // stem
      push(new THREE.TorusGeometry(0.3, 0.055, 8, 14).rotateY(Math.PI / 2).translate(CX + ox, GY + 1.95, CZ + 4), 0xd8a02a); // gold valve wheel
    }
    push(new THREE.BoxGeometry(0.5, 0.5, 0.5).translate(CX - 0.55, GY + 1.0, CZ + 1), 0x54626c);
    const mesh = this.merged(parts, shared);
    if (mesh) this.pipeGeo = mesh.geometry;
  }

  busy() { return this.active; }
  private value() { return PAY.petty * this.mult; }

  start() { this.startShift(); }
  private startShift() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = SHIFT_S;
    this.elapsed = 0;
    this.fixed = 0; this.skipped = 0; this.mult = 1;
    this.hitCd = 0; this.checkAcc = 0; this.floodT = 0;
    for (const p of this.runProps) p.visible = true;
    this.restRing.setVisible(false);
    this.jet.visible = true;
    this.bursts.visible = true;
    this.nextBurst();
    this.game.hud.toast('WATERMAIN SHIFT!', `6 bursts - fix to bank, skip to double the next`);
    this.game.bus.emit('mission', { kind: 'start', id: 'forest-plot-water-main', text: 'Fix or skip 6 bursts' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() { this.end('Shift called off'); }

  private startOffer() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'watermain shift entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.startShift();
  }

  private nextBurst() {
    this.burstIdx++;
    if (this.burstIdx >= SPOTS.length) { this.end('Shift done'); return; }
    this.burstT = BURST_S;
    this.laneHeatDone = false;
    this.jetBase = Math.atan2(SPOTS[this.burstIdx][1] - 1, SPOTS[this.burstIdx][0]);
    this.bursts.setColorAt(this.burstIdx, _c.setHex(0xff4040));
    this.bursts.setColorAt(this.burstIdx, _c.setHex(0xff4040));
  }

  private fixBurst() {
    if (!this.active || this.burstIdx < 0) return;
    const v = this.value();
    this.game.bus.emit('cash', { amount: v, reason: 'forest watermain burst fixed' });
    this.game.hud.toast(`BURST FIXED ${this.fixed + 1}/6`, `+${v} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.fixed++;
    this.mult = 1;
    this.bursts.setColorAt(this.burstIdx, _c.setHex(0x3cdc5a));
    if (this.fixed >= SPOTS.length) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all six watermain bursts fixed' });
      this.game.hud.toast('MAIN SEALED!', `All 6 fixed - +${PAY.job} dollars bonus`);
    }
    this.nextBurst();
  }

  private skipBurst() {
    if (!this.active || this.burstIdx < 0) return;
    this.skipped++;
    this.mult *= 2;
    this.bursts.setColorAt(this.burstIdx, _c.setHex(0xffc22a));
    this.game.hud.toast(`BURST SKIPPED ${this.skipped}`, `Next burst worth ${this.value()} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.nextBurst();
  }

  private flood() {
    const i = this.burstIdx;
    if (i < 0) return;
    this.remain = Math.max(0, this.remain - 10);
    this.game.wanted.addHeat(15);
    this.bursts.setColorAt(i, _c.setHex(0x2a7fff));
    this.floodDisc.set(CX + SPOTS[i][0], GY + 0.04, CZ + SPOTS[i][1], 2.4);
    this.floodDisc.setVisible(true);
    this.floodT = 1.6;
    this.game.hud.toast('FLOOD!', 'Burst ran out - 10 seconds gone, heat up');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.nextBurst();
  }

  private hitPlayer() {
    if (this.hitCd > 0) return;
    this.hitCd = 1.2;
    this.remain = Math.max(0, this.remain - 10);
    this.game.wanted.addHeat(10);
    this.game.hud.toast('SOAKED!', 'Jet hit - 10 seconds gone');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    if (this.remain <= 0) this.end('Shift flooded out');
  }

  private end(msg: string) {
    if (!this.active && this.burstIdx < 0) { this.setHud(''); return; }
    const wasActive = this.active;
    this.active = false;
    this.burstIdx = -1;
    this.jet.visible = false;
    this.bursts.visible = false;
    this.floodDisc.setVisible(false);
    for (const p of this.runProps) p.visible = false;
    this.restRing.setVisible(true);
    this.setHud('');
    if (!wasActive) return;
    this.game.hud.toast('WATERMAIN SHIFT', `${msg} - ${this.fixed} fixed, ${this.skipped} skipped`);
    this.game.bus.emit('mission', { kind: this.fixed >= SPOTS.length ? 'pass' : 'fail', id: 'forest-plot-water-main' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // valve lamp pulses on its one unique material, at rest and on the run
    this.lampMat.emissiveIntensity = this.active ? 1.2 + Math.sin(this.game.time * 9) * 0.9 : 0.8 + Math.sin(this.game.time * 3) * 0.4;
    this.lampMat.emissive.setHex(this.active ? 0xff4040 : 0xffc22a);

    if (!this.active) {
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'forest-plot-water-main-start', x: CX, y: GY + 1, z: CZ - 5, r: 5, priority: 4,
          label: `Start WATERMAIN shift - ${PAY.petty} dollars entry, 6 bursts, ${SHIFT_S}s`,
          act: () => this.startOffer(),
        });
      }
      this.setHud('');
      return;
    }

    this.elapsed += d;
    this.remain -= d;
    this.burstT -= d;
    this.hitCd = Math.max(0, this.hitCd - d);
    if (this.floodT > 0) { this.floodT -= d; if (this.floodT <= 0) this.floodDisc.setVisible(false); }
    if (this.remain <= 0) { this.end('Time up'); return; }
    if (this.burstT <= 0) { this.flood(); if (!this.active) return; }

    const burst = SPOTS[this.burstIdx];
    this.jetAngle = this.jetBase + Math.sin(this.elapsed * 0.9) * 0.55;
    const elev = 0.3;
    _dir.set(Math.cos(this.jetAngle) * Math.cos(elev), Math.sin(elev), Math.sin(this.jetAngle) * Math.cos(elev)).normalize();
    const len = JET_LEN + Math.sin(this.elapsed * 7) * 0.5;
    _q.setFromUnitVectors(_up, _dir);
    this.jet.position.set(CX + _dir.x * len * 0.5, GY + 1.1 + _dir.y * len * 0.5, CZ + 1 + _dir.z * len * 0.5);
    this.jet.quaternion.copy(_q);
    this.jet.scale.set(1, len, 1);
    this.jetMat.opacity = 0.65 + Math.sin(this.elapsed * 11) * 0.15;

    if (!this.laneHeatDone && Math.abs(angDiff(this.jetAngle, 0)) < 0.12) {
      this.laneHeatDone = true;
      this.game.wanted.addHeat(15);
      this.game.hud.toast('JET IN THE LANE!', 'Heat up - keep the jet off the road');
    }

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle) {
        const px = p.x - CX, pz = p.z - (CZ + 1);
        const dist = Math.hypot(px, pz);
        if (dist > 1.2 && dist < JET_LEN + 1 && Math.abs(angDiff(Math.atan2(pz, px), this.jetAngle)) < 0.22) this.hitPlayer();
      }
    }
    if (!this.active) return;

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600) {
      this.setHud(`BURSTS ${this.fixed + this.skipped}/6 - ${Math.ceil(this.remain)}s - next +${this.value()}`);
    } else this.setHud('');

    if (!this.game.dead && !this.game.player.vehicle && burst) {
      const bx = CX + burst[0], bz = CZ + burst[1];
      if ((p.x - bx) ** 2 + (p.z - bz) ** 2 < 11.6) {
        (this.game as any).interact?.offer({
          id: 'forest-plot-water-main-fix', x: bx, y: GY + 1, z: bz, r: 3.4, priority: 7,
          label: `Fix burst - +${this.value()} dollars`, act: () => this.fixBurst(),
        });
        (this.game as any).interact?.offer({
          id: 'forest-plot-water-main-skip', x: bx, y: GY + 1, z: bz, r: 3.4, priority: 6,
          label: `Skip burst - next worth ${this.value() * 2} dollars`, act: () => this.skipBurst(),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, fixed: this.fixed, skipped: this.skipped, mult: this.mult, remain: Math.max(0, Math.ceil(this.remain)), burst: this.burstIdx };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.pipeGeo?.dispose();
    this.lampGeo?.dispose();
    if (this.jet) this.jet.geometry.dispose();
    this.jetMat.dispose();
    this.lampMat.dispose();
    this.bursts?.dispose();
    this.restRing?.remove();
    this.floodDisc?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    delete (this.game as any).forestPlotWaterMain;
  }
}
