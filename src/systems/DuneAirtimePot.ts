import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 88, CZ = -581;
const NEAR = 300;
const RUN_TIME = 300;
const MIN_SPEED = 12;
const CREST_X = [112, 134, 156, 178];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

export class DuneAirtimePot implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private hoops: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private buggy: Vehicle | null = null;
  private fallbackMesh: THREE.Group | null = null;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private pot = 0;
  private crests = 0;
  private hit: boolean[] = [false, false, false, false];
  private flatCd: number[] = [0, 0, 0, 0];
  private doubleNext = false;
  private checkAcc = 0;
  private simAirT = 0;
  private airT = 0;
  private wasAir = false;
  private landVy = 0;
  private bellyCd = 0;

  constructor(private game: Game) {
    (game as any).duneAirtimePot = this;
    this.group.name = 'dune-airtime-pot';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnBuggy();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private build() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'gantry', { x: 100, y: this.ground(100, CZ), z: CZ, rotY: Math.PI / 2, text: 'AIR POT', color: 0xffd23f });
    props.add(this.group, 'crates', { x: 92, y: this.ground(92, CZ - 11), z: CZ - 11, rotY: 0.35, color: 0xb08040 });
    props.add(this.group, 'crates', { x: 83, y: this.ground(83, CZ + 11), z: CZ + 11, rotY: -0.25, color: 0xb08040 });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ - 11.5, text: 'AIR', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 92, y: this.ground(92, CZ + 10), z: CZ + 10 });
    props.add(this.group, 'cones', { x: 96, y: this.ground(96, CZ + 12), z: CZ + 12, rotY: 0.1 });
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildDunes();
    this.buildCrests();
    this.hoops = inst.batch('hoop', CREST_X.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 4.5, 4.5), color: 0xffd23f });
    _q.setFromAxisAngle(_up, Math.PI / 2);
    for (let i = 0; i < CREST_X.length; i++) {
      _m.compose(_p.set(CREST_X[i], this.ground(CREST_X[i], CZ) + 4.2, CZ), _q, _s);
      this.hoops.setMatrixAt(i, _m);
    }
  }

  private buildDunes() {
    const sand: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const x = 104 + i * 19;
      for (const side of [-1, 1]) {
        const z = CZ + side * 14;
        const g = new THREE.SphereGeometry(6 + (i % 2) * 1.5, 10, 6).toNonIndexed();
        g.scale(1.4, 0.35, 1);
        g.translate(x, this.ground(x, z) - 0.4, z);
        sand.push(g);
        const d = new THREE.BoxGeometry(5, 0.5, 1.2).toNonIndexed();
        d.rotateY(side * 0.4);
        d.translate(x - 2, this.ground(x, z) + 1.1, z - side * 3);
        dark.push(d);
      }
    }
    const sg = mergeGeometries(sand, false);
    sand.forEach((g) => g.dispose());
    if (sg) {
      this.myGeos.push(sg);
      const mesh = new THREE.Mesh(sg, mats.std({ color: 0xd9b678, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const dg = mergeGeometries(dark, false);
    dark.forEach((g) => g.dispose());
    if (dg) {
      this.myGeos.push(dg);
      const mesh = new THREE.Mesh(dg, mats.std({ color: 0xb08a4e, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildCrests() {
    const sand: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    for (const cx of CREST_X) {
      const gy = this.ground(cx, CZ);
      for (const dir of [-1, 1]) {
        const g = new THREE.BoxGeometry(9, 1.4, 7).toNonIndexed();
        g.rotateZ(dir * 0.3);
        g.translate(cx + dir * 2.3, gy + 0.65, CZ);
        sand.push(g);
        const t = new THREE.BoxGeometry(9.2, 0.18, 0.3).toNonIndexed();
        t.rotateZ(dir * 0.3);
        t.translate(cx + dir * 6.6, gy + 1.62, CZ + 3.4);
        trim.push(t);
        const t2 = new THREE.BoxGeometry(9.2, 0.18, 0.3).toNonIndexed();
        t2.rotateZ(dir * 0.3);
        t2.translate(cx + dir * 6.6, gy + 1.62, CZ - 3.4);
        trim.push(t2);
      }
    }
    const sg = mergeGeometries(sand, false);
    sand.forEach((g) => g.dispose());
    if (sg) {
      this.myGeos.push(sg);
      const mesh = new THREE.Mesh(sg, mats.std({ color: 0xe6c483, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const tg = mergeGeometries(trim, false);
    trim.forEach((g) => g.dispose());
    if (tg) {
      this.myGeos.push(tg);
      const mesh = new THREE.Mesh(tg, mats.basic({ color: 0xffd23f }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnBuggy() {
    if (this.buggy && !this.buggy.destroyed) return;
    this.buggy = null;
    const sv = this.game.spawnVehicle?.bind(this.game);
    if (typeof sv === 'function') {
      try {
        const kind = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sports';
        const v = sv(kind, new THREE.Vector3(CX, this.ground(CX, CZ) + 0.9, CZ + 2), Math.PI / 2, 0xffd23f);
        v.input.handbrake = true;
        this.buggy = v;
        return;
      } catch { /* local fallback below */ }
    }
    if (this.fallbackMesh) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(3.4, 0.7, 1.8).toNonIndexed(); body.translate(0, 0.7, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.4, 0.7, 1.5).toNonIndexed(); cab.translate(-0.2, 1.35, 0); parts.push(cab);
    for (const [wx, wz] of [[1.15, 0.85], [1.15, -0.85], [-1.15, 0.85], [-1.15, -0.85]] as const) {
      const w = new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12).toNonIndexed();
      w.rotateX(Math.PI / 2); w.translate(wx, 0.45, wz); parts.push(w);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffd23f, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    const g = new THREE.Group();
    g.position.set(CX, this.ground(CX, CZ), CZ + 2);
    g.rotation.y = Math.PI / 2;
    g.add(mesh);
    this.fallbackMesh = g;
    this.group.add(g);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) {
      this.game.hud.toast('AIR POT CLOSED', 'Opens 09:00 to 18:00');
      return;
    }
    this.spawnBuggy();
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.pot = 0;
    this.crests = 0;
    this.hit = [false, false, false, false];
    this.flatCd = [0, 0, 0, 0];
    this.doubleNext = false;
    this.simAirT = 0;
    this.airT = 0;
    this.wasAir = false;
    this.bellyCd = 0;
    if (this.hoops) for (let i = 0; i < CREST_X.length; i++) this.hoops.setColorAt(i, _col.setHex(0xffd23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'dune-airtime-pot', text: 'Hit 4 crests clean, then bank' });
    this.game.hud.toast('AIR POT START', `Hit 4 crests over ${MIN_SPEED} m/s - bank pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  bank() {
    if (!this.running || this.disposed) return;
    if (this.pot <= 0 && this.crests === 0) {
      this.game.hud.toast('NO POT YET', 'Hit a crest first');
      return;
    }
    if (this.crests >= 4) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'dune airtime pot' });
      this.game.hud.toast('POT BANKED', `+${PAY.big} dollars - 4 clean crests`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'dune-airtime-pot' });
    } else {
      const pay = Math.round(this.pot);
      this.game.bus.emit('cash', { amount: pay, reason: 'dune airtime pot' });
      this.game.hud.toast('POT BANKED', `+${pay} dollars - only ${this.crests}/4 crests`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'dune-airtime-pot' });
    }
    this.running = false;
    this.pot = 0;
    this.crests = 0;
    this.setHud('');
  }

  stop() {
    this.running = false;
    this.pot = 0;
    this.crests = 0;
    this.doubleNext = false;
    this.simAirT = 0;
    this.wasAir = false;
    this.setHud('');
  }

  private endRun() {
    this.running = false;
    this.pot = 0;
    this.crests = 0;
    this.game.hud.toast('TIME UP', 'The pot was lost');
    this.game.bus.emit('mission', { kind: 'fail', id: 'dune-airtime-pot' });
    this.setHud('');
  }

  private wipePot(why: string) {
    this.pot = 0;
    this.crests = 0;
    this.doubleNext = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(why, 'Pot wiped - 10 seconds lost');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  private tickAir(d: number) {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.wasAir = false; return; }
    let vy = 0;
    try { vy = v.body.linvel().y; } catch { /* body gone */ }
    const pos = v.position;
    const height = pos.y - this.ground(pos.x, pos.z);
    const airborne = v.grounded === 0 || height > 0.7 || this.simAirT > 0;
    if (this.simAirT > 0) this.simAirT = Math.max(0, this.simAirT - d);
    if (this.bellyCd > 0) this.bellyCd -= d;
    if (airborne) {
      this.wasAir = true;
      this.airT += d;
      this.landVy = vy;
    } else if (this.wasAir) {
      this.wasAir = false;
      if (v.upright < 0.55 || this.landVy < -11) {
        this.wipePot('BELLY LANDING');
        this.bellyCd = 2;
      }
      this.airT = 0;
    }
    if (!this.wasAir && v.grounded >= 2 && v.upright < 0.45 && Math.abs(v.speed) > 4 && this.bellyCd <= 0) {
      this.wipePot('BELLY LANDING');
      this.bellyCd = 2;
    }
    const speed = Math.abs(v.speed);
    for (let i = 0; i < CREST_X.length; i++) {
      if (this.flatCd[i] > 0) this.flatCd[i] -= d;
      if (this.hit[i]) continue;
      if (Math.abs(pos.x - CREST_X[i]) < 3.5 && Math.abs(pos.z - CZ) < 5.5) {
        if (speed > MIN_SPEED && v.speed > 0) {
          this.hit[i] = true;
          this.crests++;
          const airtime = Math.max(this.airT, Math.min(1.6, 0.4 + speed * 0.04));
          const value = this.doubleNext ? 600 : 300;
          this.pot += value;
          this.doubleNext = airtime >= 1.2;
          this.simAirT = Math.max(this.simAirT, airtime);
          this.wasAir = true;
          this.airT = airtime;
          if (this.hoops) this.hoops.setColorAt(i, _col.setHex(0x3cdc5a));
          this.game.hud.toast(`CREST ${this.crests}/4`, `+${value} dollars${airtime >= 1.2 ? ' - next crest doubled' : ''}`);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(pos.x, 2, pos.z) });
        } else if (this.flatCd[i] <= 0) {
          this.flatCd[i] = 3;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('FLAT APPROACH', `Too slow - ${MIN_SPEED} m/s needed, 10 seconds lost`);
        }
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    if (this.open() || this.running) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.game.dead && nearStart) {
      (this.game as any).interact?.offer({
        id: 'dune-airtime-pot',
        x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
        label: this.running ? `Bank pot - ${this.crests}/4 crests, ${this.pot} dollars` : `Start Air Pot - 4 crests pay ${PAY.big} dollars`,
        act: () => { if (this.running) this.bank(); else this.start(); },
      });
    }
    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRun(); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.tickAir(0.1);
        if (!this.running) return;
      }
      this.setHud(`AIR POT ${this.crests}/4 - ${this.pot} dollars - ${Math.ceil(this.timeLeft)}s${this.doubleNext ? ' - NEXT DOUBLE' : ''}`);
    } else {
      this.setHud(nearStart && this.open() ? 'Air Pot - hit 4 crests over 12 m/s, then bank' : '');
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      pot: this.pot,
      crests: this.crests,
      timeLeft: Math.round(this.timeLeft),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* already gone */ }
    }
    this.buggy = null;
    this.hoops?.dispose();
    this.hoops = null;
    this.startRing?.remove();
    this.startRing = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).duneAirtimePot;
  }
}
