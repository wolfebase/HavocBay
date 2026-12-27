import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 398, CZ = 340;
const NEAR = 300;
const LIFT_GOAL = 6;
const RUN_LEN = 180;
const SAND = 0xe8c98a, CORAL = 0xff6a4d, TURQ = 0x2fd8c8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _ax = new THREE.Vector3(1, 0, 0);

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rx || ry || rz) g.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  parts.push(g);
  return g;
}
function cyl(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
  if (rx || ry || rz) g.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  parts.push(g);
  return g;
}

export class PalmStuccoCyclone {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private wheel: THREE.Group | null = null;
  private wall: InstBatch | null = null;
  private ring!: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x332211, emissive: CORAL, emissiveIntensity: 1.2, roughness: 0.4 });
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff6a4d', size: 9 };
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private lifts = 0;
  private wheelAngle = 0;
  private wheelSpeed = 0.3;
  private turning = false;
  private phaseT = 0;
  private spinning = true;
  private checkAcc = 0;
  private wallH = 0.6;
  private wallTarget = 0.6;
  private wallShown = -1;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).palmStuccoCyclone = this;
    this.group.name = 'palm-stucco-cyclone';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 6, color: TURQ, owner: this.group });
    this.build();
    this.buildWall();
    this.buildPed();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const stucco: THREE.BufferGeometry[] = [];
    box(stucco, 1.2, 5.4, 14, CX + 2.6, 2.7, CZ);
    box(stucco, 2.4, 0.5, 15.2, CX + 2.2, 5.55, CZ);
    box(stucco, 1.6, 1.1, 14.6, CX + 2.2, 0.55, CZ);
    box(stucco, 0.8, 4.6, 1.1, CX + 1.9, 2.3, CZ - 6.2);
    box(stucco, 0.8, 4.6, 1.1, CX + 1.9, 2.3, CZ + 6.2);
    const trim: THREE.BufferGeometry[] = [];
    box(trim, 0.25, 0.35, 14.4, CX + 3.25, 4.6, CZ);
    box(trim, 0.25, 0.35, 14.4, CX + 3.25, 1.2, CZ);
    box(trim, 0.25, 4.6, 0.3, CX + 3.25, 2.3, CZ - 7.1);
    box(trim, 0.25, 4.6, 0.3, CX + 3.25, 2.3, CZ + 7.1);
    cyl(trim, 0.55, 0.5, CX + 1.2, 2.9, CZ, 0, 0, Math.PI / 2);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(stucco, mats.std({ color: SAND, roughness: 0.9 }));
    mk(trim, mats.std({ color: CORAL, roughness: 0.6 }));
    const lampGeo = new THREE.SphereGeometry(0.32, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 3.3, 4.6, CZ + 3.4);
    this.group.add(lamp);
    this.wheel = new THREE.Group();
    this.wheel.position.set(CX + 3.9, 2.9, CZ);
    const spokes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      box(spokes, 0.22, 4.6, 0.22, 0, Math.sin(a) * 2.1, Math.cos(a) * 2.1, a, 0, 0);
    }
    const rim = new THREE.TorusGeometry(2.3, 0.14, 8, 24).toNonIndexed();
    rim.rotateY(Math.PI / 2);
    spokes.push(rim);
    const hub = new THREE.CylinderGeometry(0.42, 0.42, 0.7, 12).toNonIndexed();
    hub.rotateZ(Math.PI / 2);
    spokes.push(hub);
    const wgeo = mergeGeometries(spokes, false);
    spokes.forEach((g) => g.dispose());
    if (wgeo) {
      this.myGeos.push(wgeo);
      const wm = new THREE.Mesh(wgeo, mats.std({ color: TURQ, roughness: 0.45, metalness: 0.3 }));
      wm.castShadow = false;
      this.wheel.add(wm);
    }
    this.group.add(this.wheel);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 8.6, rotY: 0, text: 'CYCLONE', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 9, color: TURQ });
    props.add(this.group, 'floodlight', { x: CX - 6, z: CZ + 9, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX + 1, z: CZ + 10.5, rotY: Math.PI, text: 'WIND\nWHEEL', color: TURQ });
  }

  private buildWall() {
    this.wall = inst.batch('box', 14, { owner: this.group, color: SAND });
    this.placeWall(0.6);
  }

  private placeWall(h: number) {
    if (!this.wall) return;
    for (let i = 0; i < 14; i++) {
      const t = i / 13;
      const z = CZ - 9 + t * 18;
      const x = CX - 4.5 - Math.sin(t * Math.PI) * 1.2;
      _q.setFromAxisAngle(_up, (t - 0.5) * 0.35);
      _p.set(x, h / 2, z);
      _s.set(1.6, Math.max(0.2, h), 1.3);
      _m.compose(_p, _q, _s);
      this.wall.setMatrixAt(i, _m);
    }
    this.wallShown = h;
  }

  private buildPed() {
    try {
      const m = new CharacterModel(MODELS['man'] ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(CX - 2, 0, CZ + 5);
      m.object.rotation.y = Math.PI * 0.85;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* operator is optional */ }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(403.5, 0.9, CZ + 8), 0, TURQ);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* car is optional */ }
  }

  private start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'cyclone entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true; this.timeLeft = RUN_LEN; this.lifts = 0;
    this.spinning = true; this.phaseT = 0; this.wallTarget = 1.4;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-stucco-cyclone', text: 'Lift the sand wall' });
    this.game.hud.toast('CYCLONE LIVE', `Lift ${LIFT_GOAL} times while the wheel turns`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private lift() {
    if (!this.live) return;
    if (this.turning) {
      this.lifts++;
      this.wallTarget = 3.2;
      this.game.hud.toast('WALL LIFTED', `${this.lifts} of ${LIFT_GOAL}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5 });
      if (this.lifts >= LIFT_GOAL) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cyclone lifts' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'palm-stucco-cyclone' });
        this.game.hud.toast('CYCLONE COMPLETE', `+${PAY.gig} dollars`);
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.wallTarget = 0.6;
      try { this.game.wanted.addHeat(25); } catch { /* wanted unavailable */ }
      this.game.hud.toast('STALLED LIFT', 'Lost 10 seconds, heat rises');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.wallTarget = 0.6;
    this.setHud('');
  }

  busy() { return this.live; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private nearPlayer(x: number, z: number, r: number) {
    const p = this.game.player.position;
    return !this.game.player.vehicle && !this.game.dead && (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.wheel) {
      const target = this.live ? (this.spinning ? 2.4 : 0) : 0.35;
      this.wheelSpeed += (target - this.wheelSpeed) * Math.min(1, d * 1.6);
      this.wheelAngle += this.wheelSpeed * d;
      this.wheel.rotation.x = this.wheelAngle;
    }
    if (this.live) {
      this.phaseT += d;
      if (this.spinning && this.phaseT > 10) { this.spinning = false; this.phaseT = 0; }
      else if (!this.spinning && this.phaseT > 4) { this.spinning = true; this.phaseT = 0; }
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.turning = this.wheelSpeed > 0.8;
        const raining = (this.game as any).weather?.raining === true;
        if (raining && this.turning) this.turning = this.wheelSpeed > 1.2;
      }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'palm-stucco-cyclone' });
        this.game.hud.toast('CYCLONE FADES', `${this.lifts} of ${LIFT_GOAL} lifts`);
        this.stop();
      } else {
        this.setHud(`CYCLONE ${this.lifts}/${LIFT_GOAL} - ${Math.ceil(this.timeLeft)}s - wheel ${this.turning ? 'TURNING' : 'STALLED'}`);
      }
      if (this.nearPlayer(CX - 4, CZ, 6)) {
        (this.game as any).interact?.offer({
          id: 'palm-stucco-cyclone-lift', x: CX - 4, y: 1, z: CZ, r: 6, priority: 4,
          label: this.turning ? 'Lift the sand wall' : 'Lift the wall (wheel stalled)',
          act: () => this.lift(),
        });
      }
    } else {
      this.setHud('');
      if (this.nearPlayer(CX + 2, CZ, 5)) {
        (this.game as any).interact?.offer({
          id: 'palm-stucco-cyclone-start', x: CX + 2, y: 1, z: CZ, r: 5, priority: 3,
          label: `Start the cyclone - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (Math.abs(this.wallH - this.wallTarget) > 0.01) {
      this.wallH += (this.wallTarget - this.wallH) * Math.min(1, d * 3);
      if (Math.abs(this.wallH - (this.wallShown ?? -1)) > 0.04) this.placeWall(this.wallH);
    }
    if (this.ped) this.ped.update(d);
    this.game.frameBlips.push(this.blip);
    this.lampMat.emissiveIntensity = this.live ? 1.4 + Math.sin(this.game.time * 5) * 0.5 : 1.0;
  }

  debug() {
    return { active: this.live, visible: this.group.visible, lifts: this.lifts, turning: this.turning, wallH: this.wallH, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.wall?.dispose(); this.wall = null;
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !this.myGeos.includes(m.geometry)) m.geometry.dispose(); });
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).palmStuccoCyclone;
  }
}
