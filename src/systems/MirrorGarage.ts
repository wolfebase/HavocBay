import { padY } from '../world/FarPads';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, pay, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1696, CZ = 465;
const GY = padY('MirrorGarage', 58.7);
const NEAR = 300;
const RUN_LEN = 240;
const BAY_R = 3.4;
const TOL = 8 * Math.PI / 180;
const GANTRY_X = CX - 16, GANTRY_Z = CZ;
const STAGE_X = CX - 13, STAGE_Z = CZ;
const BOARD_X = CX + 10, BOARD_Z = CZ;
const TARGETS = [38, -52, 64, -41, 75, -68, 47, -58, 82, -35];
const _m = new THREE.Matrix4();

function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class MirrorGarage implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private sil = new THREE.Group();
  private silMesh: THREE.Mesh | null = null;
  private ring: InstHandle | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private running = false;
  private runT = 0;
  private matches = 0;
  private sameAngles = 0;
  private targetIdx = 0;
  private targetYaw = TARGETS[0] * Math.PI / 180;
  private judged = false;
  private ringColor = -1;
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).mirrorGarage = this;
    this.group.name = 'mirror-garage';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: BAY_R, color: 0xffd23f, owner: this.group });
    this.ensureCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat lot fallback */ }
    return GY;
  }

  private build() {
    props.add(this.group, 'gantry', { x: GANTRY_X, y: this.gy(GANTRY_X, GANTRY_Z), z: GANTRY_Z, rotY: Math.PI / 2, text: 'MIRROR GARAGE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 22, y: this.gy(CX - 22, CZ + 14), z: CZ + 14, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 18, y: this.gy(CX + 18, CZ - 14), z: CZ - 14, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 18, y: this.gy(CX + 18, CZ), z: CZ, rotY: -Math.PI / 2, color: 0xaef4ff });
    props.add(this.group, 'floodlight', { x: CX - 22, y: this.gy(CX - 22, CZ), z: CZ, rotY: Math.PI / 2, color: 0xaef4ff });
    props.add(this.group, 'cones', { x: CX - 4, y: this.gy(CX - 4, CZ - 7.5), z: CZ - 7.5, rotY: 0.1, color: 0xff8c1a });
    props.add(this.group, 'cones', { x: CX + 4, y: this.gy(CX + 4, CZ + 7.5), z: CZ + 7.5, rotY: Math.PI + 0.1, color: 0xff8c1a });
    props.add(this.group, 'crates', { x: CX + 16, y: this.gy(CX + 16, CZ + 9), z: CZ + 9, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX - 20, y: this.gy(CX - 20, CZ - 10), z: CZ - 10, rotY: -0.2, color: 0x35e0ff });
    props.add(this.group, 'sign', { x: CX + 13, y: this.gy(CX + 13, CZ + 6), z: CZ + 6, rotY: -0.5, text: 'MIRROR\nPARK', color: 0x35e0ff });
    this.buildGround();
    this.buildSilhouette();
  }

  private buildGround() {
    const parts: THREE.BufferGeometry[] = [];
    const slab = tint(new THREE.BoxGeometry(34, 0.24, 20), 0x6b6f74); slab.translate(CX, GY + 0.12, CZ); parts.push(slab);
    const bay = tint(new THREE.BoxGeometry(9, 0.18, 9), 0x3d4348); bay.translate(CX, GY + 0.27, CZ); parts.push(bay);
    const board = tint(new THREE.BoxGeometry(6.4, 0.5, 4.4), 0x2c3a42); board.translate(BOARD_X, GY + 0.25, BOARD_Z); parts.push(board);
    for (const s of [-1, 1]) {
      const curb = tint(new THREE.BoxGeometry(34, 0.3, 0.5), 0x35e0ff); curb.translate(CX, GY + 0.15, CZ + s * 9.7); parts.push(curb);
      const post = tint(new THREE.BoxGeometry(0.6, 3.4, 0.6), 0x9aa2ab); post.translate(CX + s * 4.2, GY + 1.7, CZ - 4.4); parts.push(post);
    }
    const back = tint(new THREE.BoxGeometry(9.4, 3.4, 0.4), 0x55606a); back.translate(CX, GY + 1.7, CZ - 4.6); parts.push(back);
    const trim = tint(new THREE.BoxGeometry(9.6, 0.35, 0.5), 0x35e0ff); trim.translate(CX, GY + 3.3, CZ - 4.6); parts.push(trim);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSilhouette() {
    const parts: THREE.BufferGeometry[] = [];
    const body = tint(new THREE.BoxGeometry(1.9, 0.28, 4.4), 0x35e0ff); body.translate(0, 0.14, 0); parts.push(body);
    const cabin = tint(new THREE.BoxGeometry(1.6, 0.28, 2.0), 0x9ff6ff); cabin.translate(0, 0.14, -0.3); parts.push(cabin);
    const nose = tint(new THREE.BoxGeometry(1.5, 0.28, 0.5), 0xffffff); nose.translate(0, 0.14, 2.05); parts.push(nose);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const w = tint(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12), 0x10151a);
      w.rotateZ(Math.PI / 2); w.translate(sx * 0.95, 0.14, sz * 1.45); parts.push(w);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.silMesh = new THREE.Mesh(geo, mats.basic({ vertexColors: true }));
    this.silMesh.castShadow = false;
    this.silMesh.position.set(BOARD_X, GY + 0.55, BOARD_Z);
    this.silMesh.rotation.y = this.targetYaw;
    this.sil.add(this.silMesh);
    this.group.add(this.sil);
  }

  private spawnCar(): Vehicle | null {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(STAGE_X, this.gy(STAGE_X, STAGE_Z) + 0.9, STAGE_Z), Math.PI / 2, 0x35e0ff);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = this.spawnCar();
  }

  private placeCar(v: Vehicle) {
    try {
      v.body.wakeUp();
      v.body.setTranslation({ x: STAGE_X, y: this.gy(STAGE_X, STAGE_Z) + 0.9, z: STAGE_Z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'mirror garage entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.ensureCar();
    if (!this.car || this.car.destroyed) { this.game.hud.toast('NO CAR', 'The mirror car is gone'); return; }
    this.placeCar(this.car);
    try {
      if (this.game.player.vehicle && this.game.player.vehicle !== this.car) this.game.player.exit();
      if (this.game.player.vehicle !== this.car) this.game.player.enter(this.car);
    } catch { /* player seats by hand */ }
    this.running = true; this.runT = RUN_LEN; this.matches = 0; this.sameAngles = 0; this.judged = false;
    this.nextTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-garage', text: 'Mirror Garage - park the opposite angle' });
    this.game.hud.toast('MIRROR GARAGE', 'Match the mirror angle, not the silhouette angle');
    this.setHud(`Mirror ${this.matches}/4 - ${Math.ceil(this.runT / 60)}:00`);
  }

  private nextTarget() {
    this.targetIdx++;
    this.targetYaw = TARGETS[this.targetIdx % TARGETS.length] * Math.PI / 180;
    this.judged = false;
    if (this.silMesh) this.silMesh.rotation.y = this.targetYaw;
    this.setRing(0xffd23f);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    if (this.car && !this.car.destroyed) this.car.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-garage' });
    this.setRing(0xffd23f);
    this.setHud('');
  }

  private finish() {
    if (!this.running) return;
    this.running = false;
    if (this.car && !this.car.destroyed) this.car.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-garage' });
    this.setRing(0x3cdc5a);
    this.setHud('');
  }

  private judge() {
    if (!this.running || this.judged) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const p = v.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > BAY_R * BAY_R) return;
    let sp = 99; try { const lv = v.body.linvel(); sp = Math.hypot(lv.x, lv.z); } catch { return; }
    if (sp > 0.6 || Math.abs(v.speed) > 0.6) return;
    const yaw = v.yaw;
    const mirrorYaw = -this.targetYaw;
    if (Math.abs(angDiff(yaw, mirrorYaw)) <= TOL) {
      this.judged = true; this.matches++;
      pay(this.game, PAY.petty, 'mirror park match');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: GY + 1, z: CZ } });
      this.setRing(0x3cdc5a);
      if (this.matches >= 4) {
        pay(this.game, PAY.job, 'four mirror parks');
        if (this.sameAngles === 0) { pay(this.game, PAY.score, 'perfect mirror run'); this.game.hud.toast('PERFECT MIRROR', `+${PAY.job + PAY.score} dollars - all four mirrored`); }
        else this.game.hud.toast('FOUR MATCHES', `+${PAY.job} dollars`);
        this.finish(); return;
      }
      this.game.hud.toast(`MIRROR ${this.matches}/4`, `+${PAY.petty} dollars - opposite angle!`);
      this.nextTarget();
    } else if (Math.abs(angDiff(yaw, this.targetYaw)) <= TOL) {
      this.judged = true; this.sameAngles++;
      const lost = takeUpTo(this.game, PAY.petty, 'same-angle park');
      this.setRing(0xff4444);
      this.game.hud.toast('SAME ANGLE!', lost > 0 ? `-${lost} dollars - the mirror flips` : 'The mirror flips - park the opposite way');
      this.nextTarget();
    } else {
      this.judged = true;
      this.game.hud.toast('OFF ANGLE', 'Neither mirror nor silhouette - the board flips');
      this.nextTarget();
    }
  }

  private setRing(hex: number) {
    if (this.ringColor === hex || !this.ring) return;
    this.ringColor = hex; this.ring.setColor(hex);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (this.running) this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 9 && hour < 19;
    if (this.running) {
      this.runT -= d;
      if (this.runT <= 0) { this.game.hud.toast('TIME UP', `${this.matches}/4 mirrored parks`); this.stop(); }
      else {
        const mm = Math.floor(this.runT / 60), ss = Math.floor(this.runT % 60);
        const v = this.game.player.vehicle;
        let hint = `Match ${this.matches}/4  ${mm}:${String(ss).padStart(2, '0')}  Park at the mirror angle`;
        if (v && !v.destroyed && (v.position.x - CX) ** 2 + (v.position.z - CZ) ** 2 < BAY_R * BAY_R && Math.abs(v.speed) < 0.6) hint = `Mirror ${this.matches}/4 - hold the brake to set it`;
        this.setHud(hint);
        const inBay = v && !v.destroyed && (v.position.x - CX) ** 2 + (v.position.z - CZ) ** 2 < BAY_R * BAY_R;
        this.setRing(inBay ? 0x35e0ff : 0xffd23f);
        if (inBay && Math.abs(v!.speed) < 0.6 && !this.judged) {
          (this.game as any).interact?.offer({
            id: 'mirror-garage-set', x: CX, y: GY + 1, z: CZ, r: 5, priority: 6, vehicleOk: true, hold: 1.2,
            label: 'Set brake - judge the mirror park',
            act: () => { if (this.car && !this.car.destroyed) this.car.input.handbrake = true; this.judge(); },
          });
        }
        this.game.frameBlips.push(this.blip);
      }
    }
    const atGantry = (p.x - GANTRY_X) ** 2 + (p.z - GANTRY_Z) ** 2 < 49;
    if (!this.running && !this.game.dead) {
      if (!this.car || this.car.destroyed) this.ensureCar();
      if (atGantry) {
        if (open) {
          (this.game as any).interact?.offer({
            id: 'mirror-garage-entry', x: GANTRY_X, y: this.gy(GANTRY_X, GANTRY_Z) + 1, z: GANTRY_Z, r: 7, priority: 3, vehicleOk: true,
            label: `Mirror Garage - ${PAY.petty} dollars entry, 4 minutes`,
            act: () => this.start(),
          });
          this.game.frameBlips.push(this.blip);
        } else {
          (this.game as any).interact?.offer({
            id: 'mirror-garage-closed', x: GANTRY_X, y: this.gy(GANTRY_X, GANTRY_Z) + 1, z: GANTRY_Z, r: 7, priority: 3, vehicleOk: true,
            label: 'Mirror Garage - open 09:00-19:00',
            act: () => this.game.hud.toast('MIRROR GARAGE', 'Open 09:00-19:00 - the silhouette is waiting'),
          });
        }
      } else if (open) this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      open: this.game.gfx.timeOfDay >= 9 && this.game.gfx.timeOfDay < 19,
      matches: this.matches, sameAngles: this.sameAngles,
      targetDeg: Math.round(this.targetYaw * 180 / Math.PI), runT: Math.max(0, this.runT),
      car: !!this.car && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.hud?.remove();
    delete (this.game as any).mirrorGarage;
  }
}
