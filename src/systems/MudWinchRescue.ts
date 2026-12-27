import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -452, CZ = -670;
const NEAR = 300;
const DURATION = 300;
const SNAP_DIST = 12;
const SETTLE_S = 3;
const STRAIN_MAX = 1.15;
const CAR_OFFS: ReadonlyArray<readonly [number, number]> = [[-14, -10], [14, -12], [-12, 14], [16, 10]];
const CAR_KINDS = ['sedan', 'hatchback', 'suv', 'van'];
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _dir = new THREE.Vector3();
const _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);
const _m4 = new THREE.Matrix4();
const _cYellow = new THREE.Color(0xffd23f), _cOrange = new THREE.Color(0xff8a2a), _cGreen = new THREE.Color(0x3cdc5a);

interface Stranded { v: Vehicle | null; x: number; z: number; progress: number; freed: boolean; }

export class MudWinchRescue implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private rope!: THREE.Mesh;
  private trucks: Vehicle[] = [];
  private cars: Stranded[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private freed = 0;
  private strain = 0;
  private lastStroke = -100;
  private hooked: Stranded | null = null;
  private checkAcc = 0;

  constructor(private game: Game) {
    (game as any).mudWinchRescue = this;
    this.group.name = 'mud-winch-rescue';
    game.gfx.scene.add(this.group);
    this.buildField();
    props.add(this.group, 'gantry', { x: -440, z: CZ, rotY: Math.PI / 2, text: 'WINCH YARD', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 7, text: 'WINCH', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 5, z: CZ + 6, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX - 6, z: CZ + 7, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX + 7, z: CZ - 5, rotY: 0.2 });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ - 6, rotY: 1.2 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 3 });
    props.add(this.group, 'floodlight', { x: CX - 8, z: CZ - 3, rotY: 0.8 });
    this.buildWinchStand();
    this.buildRope();
    this.rings = inst.batch('ring', 5, { owner: this.group, base: _m4.clone().makeScale(1, 1, 1) });
    this.placeRing(0, CX, CZ + 4, 2.4, _cYellow);
    this.rings.visible = true;
    this.spawnTrucks();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 0; }
  }

  private buildField() {
    const dark: THREE.BufferGeometry[] = [], light: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 16; i++) {
      const x = CX - 22 + (i % 4) * 15 + (i % 2) * 4, z = CZ - 20 + Math.floor(i / 4) * 13;
      const r = 4 + (i % 3);
      const g = new THREE.CylinderGeometry(r, r * 1.1, 0.12, 12).toNonIndexed();
      g.translate(x, this.yAt(x, z) + 0.03, z);
      (i % 2 ? light : dark).push(g);
    }
    for (const [parts, color] of [[dark, 0x4a3421], [light, 0x6b4f30]] as const) {
      if (!parts.length) continue;
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildWinchStand() {
    const parts: THREE.BufferGeometry[] = [];
    const leg = (x: number, z: number) => { const g = new THREE.BoxGeometry(0.4, 1.6, 0.4).toNonIndexed(); g.translate(x, this.yAt(x, z) + 0.8, z); parts.push(g); };
    leg(CX - 1.2, CZ + 3.2); leg(CX + 1.2, CZ + 3.2); leg(CX - 1.2, CZ + 4.8); leg(CX + 1.2, CZ + 4.8);
    const top = new THREE.BoxGeometry(3.2, 0.35, 2.2).toNonIndexed(); top.translate(CX, this.yAt(CX, CZ + 4) + 1.75, CZ + 4); parts.push(top);
    const drum = new THREE.CylinderGeometry(0.55, 0.55, 1.6, 12).toNonIndexed(); drum.rotateZ(Math.PI / 2); drum.translate(CX, this.yAt(CX, CZ + 4) + 1.25, CZ + 4); parts.push(drum);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3a4a52, roughness: 0.55, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), mats.basic({ color: 0xffd23f }));
    this.myGeos.push(lamp.geometry);
    lamp.position.set(CX, this.yAt(CX, CZ + 4) + 2.1, CZ + 4);
    this.group.add(lamp);
  }

  private buildRope() {
    const geo = new THREE.CylinderGeometry(0.06, 0.06, 1, 6);
    this.myGeos.push(geo);
    this.rope = new THREE.Mesh(geo, mats.std({ color: 0x2c241a, roughness: 0.9 }));
    this.rope.visible = false;
    this.rope.frustumCulled = false;
    this.group.add(this.rope);
  }

  private spawnTrucks() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    const spots: ReadonlyArray<readonly [number, number, number]> = [[-440, -664, Math.PI / 2], [-440, -676, Math.PI / 2]];
    for (const [x, z, yaw] of spots) {
      try {
        const v = this.game.spawnVehicle('truck', new THREE.Vector3(x, this.yAt(x, z) + 0.9, z), yaw, 0xd8a02a);
        v.input.handbrake = true;
        this.trucks.push(v);
      } catch { /* fallback: dressing only */ }
    }
  }

  private placeRing(i: number, x: number, z: number, scale: number, color: THREE.Color) {
    _m4.makeTranslation(x, this.yAt(x, z) + 0.06, z).scale(new THREE.Vector3(scale, 1, scale));
    this.rings.setMatrixAt(i, _m4);
    this.rings.setColorAt(i, color);
  }

  start() {
    if (this.active) return;
    this.clearCars();
    this.active = true;
    this.timeLeft = DURATION;
    this.freed = 0;
    this.strain = 0;
    this.lastStroke = -100;
    this.hooked = null;
    this.checkAcc = 0;
    for (let i = 0; i < 4; i++) {
      const [ox, oz] = CAR_OFFS[i];
      const x = CX + ox, z = CZ + oz;
      let v: Vehicle | null = null;
      try {
        const kind = CAR_KINDS[i] in VEHICLE_SPECS ? CAR_KINDS[i] : 'sedan';
        v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.yAt(x, z) + 0.9, z), i * 0.7, [0xb03030, 0x2a6fd8, 0x3a9a4a, 0xd8c028][i]);
        v.input.handbrake = true;
      } catch { v = null; }
      this.cars.push({ v, x, z, progress: 0, freed: false });
      this.placeRing(i + 1, x, z, 3.2, _cOrange);
    }
    this.game.hud.toast('WINCH SHIFT', `Free 4 cars - ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-winch-rescue', text: 'Winch 4 cars out of the mud' });
    this.setHud('WINCH 0/4 - drive close and winch in short strokes');
  }

  stop(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.hooked = null;
    this.rope.visible = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'winch rescue' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mud-winch-rescue' });
      this.game.hud.toast('ALL CARS FREE', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mud-winch-rescue' });
      this.game.hud.toast('SHIFT OVER', this.freed > 0 ? `${this.freed} cars freed` : 'No cars freed');
    }
    this.setHud('');
    this.clearCars();
  }

  private clearCars() {
    for (const c of this.cars) {
      if (c.v && !c.v.destroyed && this.game.player?.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* already gone */ } }
    }
    this.cars.length = 0;
    for (let i = 1; i < 5; i++) this.rings.setColorAt(i, _cOrange);
  }

  private snapRope() {
    this.hooked = null;
    this.rope.visible = false;
    this.strain = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('ROPE SNAPPED', 'Slack over 12 m - 10 seconds lost');
    if (this.timeLeft <= 0) this.stop(false);
  }

  private draggedIn() {
    this.strain = 0;
    this.lastStroke = -100;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('TRUCK DRAGGED IN', 'Let the mud settle - 10 seconds lost');
    const pv = this.game.player?.vehicle;
    if (pv && this.hooked && !pv.destroyed && typeof (pv as any).body?.applyImpulse === 'function') {
      const t = this.hooked, p = pv.position;
      const dx = t.x - p.x, dz = t.z - p.z, len = Math.hypot(dx, dz) || 1;
      const mass = (pv as any).spec?.mass ?? 1500;
      try { (pv as any).body.applyImpulse({ x: (dx / len) * mass * 10, y: 0, z: (dz / len) * mass * 10 }, true); } catch { /* physics guard */ }
    }
    if (this.timeLeft <= 0) this.stop(false);
  }

  private stroke(target: Stranded) {
    if (!this.active || target.freed) return;
    const p = this.game.player.position;
    const d = Math.hypot(p.x - target.x, p.z - target.z);
    if (d > SNAP_DIST) { this.snapRope(); return; }
    const settled = this.game.time - this.lastStroke >= SETTLE_S;
    target.progress += settled ? 0.36 : 0.2;
    this.strain += settled ? 0.22 : 0.5;
    this.lastStroke = this.game.time;
    this.hooked = target;
    if (this.strain >= STRAIN_MAX) { this.draggedIn(); return; }
    if (target.progress >= 1) {
      target.freed = true;
      this.freed++;
      const i = this.cars.indexOf(target);
      if (i >= 0) this.placeRing(i + 1, target.x, target.z, 3.2, _cGreen);
      this.game.hud.toast('CAR FREED', `${this.freed} of 4 out of the mud`);
      if (this.freed >= 4) { this.stop(true); return; }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    const h = this.game.gfx.timeOfDay;
    const open = h >= 8 && h < 18;
    const p = this.game.player?.position;
    if (!p || this.game.dead) return;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1 && this.hooked && !this.hooked.freed) {
        this.checkAcc = 0;
        if (Math.hypot(p.x - this.hooked.x, p.z - this.hooked.z) > SNAP_DIST) this.snapRope();
      }
      let best: Stranded | null = null, bestD = 16;
      for (const c of this.cars) {
        if (c.freed) continue;
        const d = Math.hypot(p.x - c.x, p.z - c.z);
        if (d < bestD) { bestD = d; best = c; }
      }
      if (best) {
        const b = best;
        (this.game as any).interact?.offer({
          id: 'mud-winch-stroke', x: b.x, y: 1, z: b.z, r: 16, priority: 3, vehicleOk: true,
          label: 'Winch stroke - short pulls, let the mud settle',
          act: () => this.stroke(b),
        });
      }
      const settled = this.game.time - this.lastStroke >= SETTLE_S;
      this.setHud(`WINCH ${this.freed}/4 - ${Math.ceil(this.timeLeft)}s${settled ? ' - mud settled' : ' - let it settle'}`);
      this.updateRope();
    } else {
      this.setHud('');
      if (open && Math.hypot(p.x - CX, p.z - (CZ + 4)) < 7) {
        (this.game as any).interact?.offer({
          id: 'mud-winch-start', x: CX, y: 1, z: CZ + 4, r: 7, priority: 3, vehicleOk: true,
          label: `Start winch shift - free 4 cars for ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  private updateRope() {
    if (!this.hooked || this.hooked.freed) { this.rope.visible = false; return; }
    const src = this.game.player?.vehicle?.position ?? this.game.player?.position;
    if (!src) { this.rope.visible = false; return; }
    _a.set(src.x, src.y + 1.1, src.z);
    _b.set(this.hooked.x, this.yAt(this.hooked.x, this.hooked.z) + 0.8, this.hooked.z);
    _dir.subVectors(_b, _a);
    const len = _dir.length();
    if (len < 0.1) { this.rope.visible = false; return; }
    this.rope.visible = true;
    this.rope.position.copy(_a).addScaledVector(_dir, 0.5);
    _q.setFromUnitVectors(_up, _dir.normalize());
    this.rope.quaternion.copy(_q);
    this.rope.scale.set(1, len, 1);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, freed: this.freed, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), strain: +this.strain.toFixed(2), hooked: !!this.hooked };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    for (const v of this.trucks) if (!v.destroyed && this.game.player?.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.trucks.length = 0;
    this.rope.visible = false;
    this.rings.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).mudWinchRescue;
  }
}
