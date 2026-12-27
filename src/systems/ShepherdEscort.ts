import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 700, CZ = -304;
const PENX = 716, PENZ = -318, PEN_W = 17, PEN_D = 12;
const NEAR = 300;
const TOTAL_TIME = 360;
const FIELD_R = 42;

interface Sheep { x: number; z: number; yaw: number; speed: number; home: boolean; lost: boolean; seed: number; flock: number; }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  const g = geo.toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return { g, hex };
}

export class ShepherdEscort implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private disposed = false;
  private active = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#e8e0c8', size: 9 };
  private sheep: Sheep[] = [];
  private bodies!: InstBatch;
  private heads!: InstBatch;
  private rings!: InstBatch;
  private car: Vehicle | null = null;
  private timeLeft = TOTAL_TIME;
  private penned = 0;
  private flockIdx = 0;
  private splitFlag = false;
  private checkAcc = 0;
  private calmT = 0;
  private idleSheep = 0;
  private ground = 0;
  private geos: THREE.BufferGeometry[] = [];
  private propGroups: THREE.Object3D[] = [];

  constructor(private game: Game) {
    (game as any).shepherdEscort = this;
    this.group.name = 'shepherd-escort';
    this.ground = game.city?.heightAt(CX, CZ) ?? 0;
    game.gfx.scene.add(this.group);
    this.build();
    this.bodies = inst.batch('sphere', 12, { owner: this.group, color: 0xf2ede0 });
    this.heads = inst.batch('sphere', 12, { owner: this.group, color: 0x3a332c });
    this.rings = inst.batch('ring', 12, { owner: this.group, color: 0xffffff });
    this.herd = dress(this.bodies, 'sheep', { owner: this.group, y: -0.5, also: [this.heads] });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#fff2c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.resetIdleSheep();
  }

  private p(kind: Parameters<typeof props.add>[1], o: Parameters<typeof props.add>[2]) {
    this.propGroups.push(props.add(this.group, kind, o));
  }
  private freePropGeos() {
    const seen = new Set<THREE.BufferGeometry>();
    for (const g of this.propGroups) g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.propGroups.length = 0;
  }
  private build() {
    const g = this.ground;
    this.p('gantry', { x: CX, z: CZ - 7, rotY: Math.PI, text: 'FLOCK', color: 0xe8c84a });
    this.p('neon', { x: CX, y: g + 4.2, z: CZ - 12.5, text: 'FLOCK', color: 0xffd23f });
    this.p('cones', { x: CX - 5, z: CZ + 4, color: 0xff7722 });
    this.p('cones', { x: CX + 5, z: CZ + 4, rotY: 0.4, color: 0xff7722 });
    this.p('stall', { x: CX - 9, z: CZ - 4, rotY: 0.25, text: 'SHEEP FARM', color: 0x8a6a3a });
    this.p('barrels', { x: CX + 8.5, z: CZ - 5, color: 0x7a4a28 });
    this.p('crates', { x: CX - 8, z: CZ + 7, rotY: -0.3, color: 0xa87e46 });
    this.p('lamp', { x: CX + 6, z: CZ - 8, color: 0xffd98a });

    // Pen: merged posts + rails, gate on the west side.
    const parts: { g: THREE.BufferGeometry; hex: number }[] = [];
    const rail = new THREE.BoxGeometry(1, 0.14, 0.14);
    const post = new THREE.BoxGeometry(0.22, 1.3, 0.22);
    const wood = 0x8a6a3a, dark = 0x5c4426;
    const x0 = PENX - PEN_W / 2, x1 = PENX + PEN_W / 2, z0 = PENZ - PEN_D / 2, z1 = PENZ + PEN_D / 2;
    for (let i = 0; i <= 8; i++) {
      const x = x0 + (PEN_W * i) / 8;
      if (i === 4) continue; // gate gap on south wall
      parts.push(part(post, dark, x, g + 0.65, z0));
      parts.push(part(post, dark, x, g + 0.65, z1));
    }
    for (let j = 0; j <= 4; j++) {
      const z = z0 + (PEN_D * j) / 4;
      parts.push(part(post, dark, x0, g + 0.65, z));
      parts.push(part(post, dark, x1, g + 0.65, z));
    }
    for (const y of [0.55, 1.1]) {
      for (let i = 0; i < 8; i++) {
        const x = x0 + (PEN_W * (i + 0.5)) / 8;
        parts.push(part(rail, wood, x, g + y, z0));
        parts.push(part(rail, wood, x, g + y, z1));
      }
      for (let j = 0; j < 4; j++) {
        const z = z0 + (PEN_D * (j + 0.5)) / 4;
        parts.push(part(rail, wood, x0, g + y, z, Math.PI / 2));
        parts.push(part(rail, wood, x1, g + y, z, Math.PI / 2));
      }
    }
    // Hay bales inside the pen.
    const bale = new THREE.BoxGeometry(1.6, 1, 1.2);
    parts.push(part(bale, 0xc9a94e, PENX - 5, g + 0.5, PENZ - 3));
    parts.push(part(bale, 0xb8933e, PENX + 5, g + 0.5, PENZ + 3, 0.3));
    this.mergeInto(parts);

    // Shepherd figure by the gate: merged, one mesh.
    const human: { g: THREE.BufferGeometry; hex: number }[] = [];
    const body = new THREE.BoxGeometry(0.7, 1.1, 0.4);
    const head = new THREE.BoxGeometry(0.42, 0.48, 0.42);
    const leg = new THREE.BoxGeometry(0.26, 0.85, 0.3);
    const hat = new THREE.CylinderGeometry(0.42, 0.42, 0.1, 10);
    human.push(part(body, 0x4a6a3a, x0 - 2.2, g + 1.35, z1 + 1.2, 0.4));
    human.push(part(head, 0xd9a87e, x0 - 2.2, g + 2.15, z1 + 1.2, 0.4));
    human.push(part(hat, 0x8a6a3a, x0 - 2.2, g + 2.45, z1 + 1.2, 0.4));
    human.push(part(leg, 0x3a3a3a, x0 - 2.45, g + 0.42, z1 + 1.15, 0.4));
    human.push(part(leg, 0x3a3a3a, x0 - 1.95, g + 0.42, z1 + 1.25, 0.4));
    this.mergeInto(human);
    // part() copied each template via toNonIndexed(); the merged copies are tracked in this.geos, so the templates are free now
    rail.dispose(); post.dispose(); bale.dispose();
    body.dispose(); head.dispose(); leg.dispose(); hat.dispose();
  }

  private mergeInto(parts: { g: THREE.BufferGeometry; hex: number }[]) {
    const byColor = new Map<number, THREE.BufferGeometry[]>();
    for (const p of parts) {
      const arr = byColor.get(p.hex) ?? [];
      arr.push(p.g);
      byColor.set(p.hex, arr);
    }
    for (const [hex, geos] of byColor) {
      const merged = mergeGeometries(geos, false);
      geos.forEach((x) => x.dispose());
      if (!merged) continue;
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: hex, roughness: 0.9 }));
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private resetIdleSheep() {
    this.sheep.length = 0;
    for (let i = 0; i < 3; i++) {
      this.sheep.push({ x: PENX - 10 + i * 3.5, z: PENZ + 6 + (i % 2) * 2, yaw: i * 1.1, speed: 0, home: false, lost: false, seed: i * 2.3, flock: -1 });
    }
    this.idleSheep = this.sheep.length;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = TOTAL_TIME;
    this.penned = 0;
    this.flockIdx = 0;
    this.splitFlag = false;
    this.spawnFlock();
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'shepherd-escort', text: 'Pen 4 flocks' });
    this.game.hud.toast('FLOCK ESCORT', 'Drive to cut them off - pen 4 flocks');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.removeCar();
    this.resetIdleSheep();
    this.setHud('');
  }

  busy() { return this.active; }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    try {
      this.car = this.game.spawnVehicle(kind, _v.set(CX + 4, this.ground + 0.9, CZ + 8), Math.PI, 0xd8b84a);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar(force = false) {
    if (force && this.car && this.game.player?.vehicle === this.car) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private spawnFlock() {
    this.sheep.length = 0;
    const baseX = CX + 6 + Math.random() * 8 - 4;
    const baseZ = CZ - 6 + Math.random() * 8 - 4;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + Math.random() * 0.5;
      this.sheep.push({
        x: baseX + Math.cos(a) * (2 + Math.random() * 2.5),
        z: baseZ + Math.sin(a) * (2 + Math.random() * 2.5),
        yaw: a, speed: 0, home: false, lost: false, seed: Math.random() * 10, flock: this.flockIdx,
      });
    }
    this.splitFlag = false;
  }

  private inPen(x: number, z: number) {
    return Math.abs(x - PENX) < PEN_W / 2 - 0.6 && Math.abs(z - PENZ) < PEN_D / 2 - 0.6;
  }

  private threatPos(out: { x: number; z: number; speed: number }) {
    const p = this.game.player.position;
    out.x = p.x; out.z = p.z; out.speed = 0;
    const v = this.game.player.vehicle ?? this.car;
    if (v && !v.destroyed) { const tp = (v as any).position ?? p; out.x = tp.x; out.z = tp.z; out.speed = Math.abs(v.speed ?? 0); }
    return out;
  }

  private stepSheep(d: number) {
    const threat = { x: 0, z: 0, speed: 0 };
    this.threatPos(threat);
    const threatR = 11 + threat.speed * 1.1;
    for (const s of this.sheep) {
      if (s.lost) continue;
      const dx = s.x - threat.x, dz = s.z - threat.z;
      const dist = Math.hypot(dx, dz) || 0.001;
      let wx = 0, wz = 0, want = 0;
      if (dist < threatR) {
        // Flee the threat; a fast approach pushes harder and sideways.
        const push = (1 - dist / threatR) * 2.2 + threat.speed * 0.35;
        wx = (dx / dist) * push; wz = (dz / dist) * push;
        const side = Math.sin(this.game.time * 1.7 + s.seed) * 0.55;
        wx += (-dz / dist) * side; wz += (dx / dist) * side;
        want = 4.3;
      } else {
        // Graze / drift: slow wander, gentle cohesion to flock mates.
        const w = this.game.time * 0.35 + s.seed;
        wx = Math.sin(w) * 0.5; wz = Math.cos(w * 0.8) * 0.5;
        let mx = 0, mz = 0, n = 0;
        for (const o of this.sheep) if (o !== s && o.flock === s.flock) { mx += o.x; mz += o.z; n++; }
        if (n) { wx += (mx / n - s.x) * 0.03; wz += (mz / n - s.z) * 0.03; }
        want = 0.55;
      }
      // Separation from neighbours so a charging player splits the herd apart.
      for (const o of this.sheep) {
        if (o === s) continue;
        const ox = s.x - o.x, oz = s.z - o.z, od = Math.hypot(ox, oz);
        if (od > 0.01 && od < 1.6) { wx += (ox / od) * 0.9; wz += (oz / od) * 0.9; }
      }
      // Field wall: never run away forever.
      const fx = s.x - CX, fz = s.z - CZ, fd = Math.hypot(fx, fz);
      if (fd > FIELD_R) { wx -= (fx / fd) * 2.5; wz -= (fz / fd) * 2.5; }
      const len = Math.hypot(wx, wz) || 0.001;
      s.speed += (want - s.speed) * Math.min(1, d * 3.5);
      s.x += (wx / len) * s.speed * d;
      s.z += (wz / len) * s.speed * d;
      const targetYaw = Math.atan2(wx, wz);
      s.yaw += Math.atan2(Math.sin(targetYaw - s.yaw), Math.cos(targetYaw - s.yaw)) * Math.min(1, d * 5);
      if (this.inPen(s.x, s.z) && s.speed < 1.1) s.home = true;
      else if (!this.inPen(s.x, s.z)) s.home = false;
    }
  }

  private flockCheck() {
    if (!this.sheep.length) return;
    let maxD = 0;
    for (const a of this.sheep) for (const b of this.sheep) if (a !== b) maxD = Math.max(maxD, Math.hypot(a.x - b.x, a.z - b.z));
    if (maxD > 13 && !this.splitFlag) {
      this.splitFlag = true;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FLOCK SPLIT', 'Charge splits the herd - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
    }
    for (const s of this.sheep) {
      if (!s.lost && Math.hypot(s.x - CX, s.z - CZ) > FIELD_R + 18) {
        s.lost = true;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('SHEEP LOST', 'One wandered off - 10 seconds lost');
      }
    }
    const allHome = this.sheep.every((s) => s.home || s.lost);
    const aliveHome = this.sheep.filter((s) => s.home).length;
    if (aliveHome === this.sheep.length) {
      this.calmT += 0.1;
      if (this.calmT >= 1.2) {
        this.penned++;
        this.calmT = 0;
        this.game.hud.toast('FLOCK PENNED', `${this.penned} of 4 flocks home`);
        if (this.penned >= 4) this.finish(true);
        else { this.flockIdx++; this.spawnFlock(); }
      }
    } else this.calmT = 0;
  }

  private finish(ok: boolean) {
    this.active = false;
    this.removeCar();
    this.resetIdleSheep();
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'shepherd escort' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shepherd-escort' });
      this.game.hud.toast('ALL FLOCKS PENNED', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shepherd-escort' });
      this.game.hud.toast('TIME UP', 'The flock scattered');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private syncSheepMeshes() {
    for (let i = 0; i < this.bodies.handles.length; i++) {
      const s = this.sheep[i];
      if (!s || s.lost) { this.bodies.handles[i].setVisible(false); this.heads.handles[i].setVisible(false); this.rings.handles[i].setVisible(false); continue; }
      _q.setFromAxisAngle(_up, s.yaw);
      _m.compose(_v.set(s.x, this.ground + 0.5, s.z), _q, _s.set(0.85, 0.7, 1.15));
      this.bodies.setMatrixAt(i, _m);
      const hx = s.x + Math.sin(s.yaw) * 0.65, hz = s.z + Math.cos(s.yaw) * 0.65;
      _m.compose(_v.set(hx, this.ground + 0.72, hz), _q, _s.set(0.42, 0.42, 0.5));
      this.heads.setMatrixAt(i, _m);
      _m.makeTranslation(s.x, this.ground + 0.06, s.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.handles[i].setVisible(this.active);
      this.rings.handles[i].setColor(s.home ? 0x3cdc5a : 0xffd23f);
      this.bodies.handles[i].setVisible(true);
      this.heads.handles[i].setVisible(true);
    }
    this.bodies.instanceMatrix.needsUpdate = true;
    this.heads.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 8 && hour < 17;
    if (!this.active) {
      if (open && !this.game.dead && this.game.player.vehicle) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'shepherd-escort-start', x: CX, y: this.ground + 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
            label: `Herd the flock - ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      }
      // Idle grazing so the field looks alive from the show spot.
      for (const s of this.sheep) {
        const w = this.game.time * 0.25 + s.seed;
        s.x += Math.sin(w) * d * 0.3; s.z += Math.cos(w * 0.7) * d * 0.3;
        s.yaw = Math.atan2(Math.sin(w), Math.cos(w * 0.7));
      }
      this.syncSheepMeshes();
      return;
    }
    this.frameBlipsPush();
    this.stepSheep(d);
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.flockCheck(); }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`FLOCK ${this.penned + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`);
    this.syncSheepMeshes();
  }

  private frameBlipsPush() {
    if (this.sheep.length) {
      const s = this.sheep.find((x) => !x.home && !x.lost) ?? this.sheep[0];
      if (s) { this.blip.x = s.x; this.blip.z = s.z; this.game.frameBlips.push(this.blip); }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      penned: this.penned, sheep: this.sheep.length,
      timeLeft: Math.round(this.timeLeft), car: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.active = false;
    this.removeCar(true);
    this.game.gfx.scene.remove(this.group);
    this.freePropGeos();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    try { this.bodies?.dispose(); } catch { /* already disposed */ }
    try { this.heads?.dispose(); } catch { /* already disposed */ }
    try { this.rings?.dispose(); } catch { /* already disposed */ }
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).shepherdEscort;
  }
}
