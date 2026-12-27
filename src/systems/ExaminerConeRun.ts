import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 79, CZ = -627;
const NEAR = 300, OPEN_H = 9, CLOSE_H = 17;
const RUN_S = 240, PARK_R = 2.4, PARK_T = 0.7, MOVE_R = 7, HIT_R = 1.1;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface ConeSpot { x: number; z: number; hitCd: number }

export class ExaminerConeRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ - 24, color: '#ffd23f', size: 9 };
  private cones!: InstBatch;
  private targetRing!: InstHandle;
  private spots: ConeSpot[] = [];
  private learner: Vehicle | null = null;
  private examinerCar: Vehicle | null = null;
  private examiner: CharacterModel | null = null;
  private ex = CX + 20;
  private ez = CZ - 14;
  private eyaw = Math.PI;
  private exState: 'post' | 'toCone' | 'carry' | 'return' = 'post';
  private carryDest = { x: CX, z: CZ };
  private active = false;
  private timeLeft = 0;
  private done = 0;
  private moves = 0;
  private target = 0;
  private parkT = 0;
  private conesDirty = true;
  private ringDirty = true;

  constructor(private game: Game) {
    (game as any).examinerConeRun = this;
    this.group.name = 'examiner-cone-run';
    this.runGroup.name = 'examiner-cone-run-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.cones = inst.batch(prop('coneUnit'), 4, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.runGroup });
    this.targetRing.setVisible(false);
    this.resetSpots();
    this.refreshCones();
    this.makeExaminer();
    this.ensureCars();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'conerun', name: 'CONE TEST', glyph: 'C', bg: '#b3541e',
        rows: () => [
          { t: 'Examiner Cone Run', s: this.active ? `Cone ${this.done}/4 - ${Math.ceil(this.timeLeft)}s left` : `09:00-17:00, entry ${PAY.petty} dollars, finish ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Take the test', s: this.active ? 'Test running' : 'Park all 4 cones', act: () => this.start() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    // Run-only old-asphalt slab with faded lines; idle visitors see only a
    // driving-school sign, a small hut and the parked cars on bare ground.
    const slab = new THREE.BoxGeometry(56, 0.12, 44).toNonIndexed(); slab.translate(CX, 0.06, CZ);
    const slabMesh = new THREE.Mesh(slab, mats.std({ color: 0x4a4a48, roughness: 0.97 }));
    slabMesh.name = 'cone-slab'; slabMesh.receiveShadow = true; slabMesh.matrixAutoUpdate = false; slabMesh.updateMatrix();
    this.runGroup.add(slabMesh);
    const lineParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const line = new THREE.BoxGeometry(0.18, 0.03, 40).toNonIndexed(); line.translate(CX - 24 + i * 12, 0.14, CZ); lineParts.push(line);
    }
    for (let i = 0; i < 4; i++) {
      const line = new THREE.BoxGeometry(52, 0.03, 0.18).toNonIndexed(); line.translate(CX, 0.14, CZ - 18 + i * 12); lineParts.push(line);
    }
    const lineGeo = mergeGeometries(lineParts, false);
    lineParts.forEach((g) => g.dispose());
    if (lineGeo) {
      const lines = new THREE.Mesh(lineGeo, mats.std({ color: 0x9a9a8e, roughness: 1 }));
      lines.name = 'cone-lines'; lines.receiveShadow = true; lines.matrixAutoUpdate = false; lines.updateMatrix();
      this.runGroup.add(lines);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 24, rotY: 0, text: 'DRIVING SCHOOL', color: 0x8a6a42 });
    props.add(this.group, 'lamp', { x: CX - 24, z: CZ - 18 });
    props.add(this.group, 'lamp', { x: CX + 24, z: CZ + 18 });
    // Small driving-school hut on the west edge: plaster walls, dark roof.
    const hut: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    };
    const hp = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return tint(n, hex);
    };
    const hx = CX - 26, hz = CZ + 8;
    hut.push(hp(new THREE.BoxGeometry(5, 2.6, 3.6), hx, 1.3, hz, 0, 0, 0, 0xd8cfc0));
    hut.push(hp(new THREE.BoxGeometry(5.8, 0.14, 4.4), hx, 2.72, hz, 0, 0, 0, 0x5a4a3a));
    hut.push(hp(new THREE.BoxGeometry(1.1, 2.1, 0.1), hx + 1.2, 1.05, hz + 1.85, 0, 0, 0, 0x3a2c18));
    hut.push(hp(new THREE.BoxGeometry(1.1, 0.9, 0.1), hx - 1.2, 1.6, hz + 1.85, 0, 0, 0, 0x6a7a8a));
    const hutGeo = mergeGeometries(hut, false);
    hut.forEach((g) => g.dispose());
    if (hutGeo) {
      const hutMesh = new THREE.Mesh(hutGeo, mats.std({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
      hutMesh.name = 'cone-hut';
      hutMesh.receiveShadow = true; hutMesh.castShadow = false;
      this.group.add(hutMesh);
    }
  }

  private makeExaminer() {
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS.woman ?? Object.values(MODELS)[0]);
      m.applyLook(randomLook('police', false, () => 0.51));
      m.object.position.set(this.ex, 0, this.ez);
      m.object.rotation.y = this.eyaw;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip missing */ } }).catch(() => {});
      this.group.add(m.object);
      this.examiner = m;
    } catch { this.examiner = null; }
  }

  private ensureCars() {
    if (!this.learner || this.learner.destroyed) {
      try { this.learner = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 14, 0.9, CZ + 16), Math.PI, 0x2f7fd8); } catch { this.learner = null; }
      if (this.learner) { this.learner.input.handbrake = true; this.learner.input.throttle = 0; this.learner.input.steer = 0; }
    }
    if (!this.examinerCar || this.examinerCar.destroyed) {
      try { this.examinerCar = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 16, 0.9, CZ + 16), -Math.PI / 2, 0x1c2430); } catch { this.examinerCar = null; }
      if (this.examinerCar) { this.examinerCar.input.handbrake = true; this.examinerCar.input.throttle = 0; this.examinerCar.input.steer = 0; }
    }
  }

  private openHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private resetSpots() {
    this.spots = [
      { x: CX - 18, z: CZ - 12, hitCd: 0 },
      { x: CX - 6, z: CZ - 12, hitCd: 0 },
      { x: CX + 6, z: CZ - 12, hitCd: 0 },
      { x: CX + 18, z: CZ - 12, hitCd: 0 },
    ];
    this.target = 0; this.done = 0; this.moves = 0; this.parkT = 0;
    this.exState = 'post'; this.ex = CX + 20; this.ez = CZ - 14; this.eyaw = Math.PI;
    this.conesDirty = true; this.ringDirty = true;
  }

  private refreshCones() {
    for (let i = 0; i < this.spots.length; i++) {
      _m.makeTranslation(this.spots[i].x, 0, this.spots[i].z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(i === this.target && this.active ? 0xffd23f : 0xff5a2a));
    }
    this.cones.visible = true;
    if (this.ringDirty && this.active) this.targetRing.set(this.spots[this.target].x, 0.06, this.spots[this.target].z, 3);
    this.conesDirty = false; this.ringDirty = false;
  }

  start() {
    if (this.active || this.disposed) return;
    this.ensureCars();
    if (!this.learner) { this.game.hud.toast('NO LEARNER CAR', 'Try again in a moment'); return; }
    if (!charge(this.game, PAY.petty, 'cone test entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    const nearCar = Math.hypot(this.game.player.position.x - this.learner.position.x, this.game.player.position.z - this.learner.position.z) <= 12;
    if (nearCar && this.game.player.vehicle && this.game.player.vehicle !== this.learner) { try { this.game.player.exit(); } catch { /* out */ } }
    if (nearCar && this.game.player.vehicle !== this.learner) { try { this.game.player.enter(this.learner); } catch { /* stay on foot */ } }
    this.resetSpots();
    this.active = true; this.timeLeft = RUN_S;
    this.targetRing.setVisible(true);
    this.conesDirty = true; this.ringDirty = true; this.refreshCones();
    this.game.bus.emit('mission', { kind: 'start', id: 'examiner-cone-run', text: 'Park in the gold cone' });
    this.game.hud.toast('CONE TEST', 'Park in the gold cone - he will move it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop(pass: boolean) {
    if (!this.active) return;
    this.active = false;
    this.targetRing.setVisible(false);
    if (this.learner && !this.learner.destroyed) this.learner.input.handbrake = true;
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'examiner-cone-run' });
  }

  busy() { return this.active; }

  debug() { return { active: this.active, visible: this.group.visible, cones: this.done, moves: this.moves, timeLeft: Math.ceil(this.timeLeft), open: this.openHours(), target: this.target }; }

  private newSpot(from: ConeSpot): { x: number; z: number } {
    let best = { x: from.x - 12, z: from.z + 10 };
    for (let i = 0; i < 14; i++) {
      const x = CX - 24 + Math.random() * 48, z = CZ - 18 + Math.random() * 36;
      if ((x - from.x) ** 2 + (z - from.z) ** 2 < 100) continue;
      if (this.spots.some((s, j) => j !== this.target && (s.x - x) ** 2 + (s.z - z) ** 2 < 20)) continue;
      if ((x - (CX - 14)) ** 2 + (z - (CZ + 16)) ** 2 < 36) continue;
      best = { x, z }; break;
    }
    return best;
  }

  private walkExaminer(d: number, tx: number, tz: number, speed: number): boolean {
    const dx = tx - this.ex, dz = tz - this.ez, dist = Math.hypot(dx, dz);
    if (dist < 0.6) return true;
    this.eyaw = Math.atan2(dx, dz);
    const step = Math.min(dist, speed * d);
    this.ex += (dx / dist) * step; this.ez += (dz / dist) * step;
    if (this.examiner) {
      this.examiner.object.position.set(this.ex, 0, this.ez);
      this.examiner.object.rotation.y = this.eyaw;
      try { this.examiner.locomote(speed); this.examiner.update(d); } catch { /* anim optional */ }
    }
    return false;
  }

  private stepTest(d: number) {
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Examiner called time - ${this.done}/4 parked`); this.stop(false); return; }
    const car = this.learner;
    if (!car || car.destroyed) { this.stop(false); return; }
    const p = car.position;
    for (const s of this.spots) if (s.hitCd > 0) s.hitCd -= d;
    const tgt = this.spots[this.target];
    const dist = Math.hypot(p.x - tgt.x, p.z - tgt.z);
    const speed = Math.abs(car.speed);

    if (this.exState === 'post' && dist < MOVE_R && speed > 0.4) {
      this.exState = 'toCone';
      this.game.hud.toast('EXAMINER MOVES IT', 'He is walking the cone away');
    }
    if (this.exState === 'toCone') {
      if (this.walkExaminer(d, tgt.x, tgt.z, 3.4)) { this.exState = 'carry'; this.carryDest = this.newSpot(tgt); }
    } else if (this.exState === 'carry') {
      tgt.x = this.ex; tgt.z = this.ez; this.conesDirty = true; this.ringDirty = true;
      if (this.walkExaminer(d, this.carryDest.x, this.carryDest.z, 2.6)) {
        tgt.x = this.carryDest.x; tgt.z = this.carryDest.z;
        this.moves++; this.exState = 'return';
        this.game.hud.toast('CONE MOVED', 'Park in the new gold cone');
        this.conesDirty = true; this.ringDirty = true;
      }
    } else if (this.exState === 'return') {
      if (this.walkExaminer(d, CX + 20, CZ - 14, 3.4)) this.exState = 'post';
    } else if (this.examiner) {
      try { this.examiner.update(d); } catch { /* anim optional */ }
    }

    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      if (s.hitCd > 0 || speed < 2.5) continue;
      if (Math.hypot(p.x - s.x, p.z - s.z) < HIT_R) {
        s.hitCd = 2.5;
        const lost = takeUpTo(this.game, PAY.petty, 'cone hit');
        this.game.wanted.addHeat(20);
        this.game.hud.toast('CONE HIT', lost > 0 ? `-${lost} dollars, examiner fuming` : 'Examiner fuming');
      }
    }

    if (this.exState === 'post' && dist < PARK_R && speed < 0.6) {
      this.parkT += d;
      if (this.parkT >= PARK_T) {
        this.parkT = 0; this.done++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cone parked' });
        this.game.hud.toast('PARKED', `+${PAY.petty} dollars - ${this.done}/4`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(tgt.x, 1, tgt.z) });
        if (this.done >= 4) {
          const bonus = this.moves === 0 ? PAY.score : PAY.gig;
          this.game.bus.emit('cash', { amount: bonus, reason: this.moves === 0 ? 'flawless cone test' : 'cone test pass' });
          this.game.hud.toast(this.moves === 0 ? 'FLAWLESS PASS' : 'TEST PASSED', `+${bonus} dollars`);
          this.stop(true);
          return;
        }
        let next = this.target;
        do { next = (next + 1) % this.spots.length; } while (next === this.target);
        this.target = next;
        this.conesDirty = true; this.ringDirty = true;
      }
    } else this.parkT = Math.max(0, this.parkT - d * 2);

    if (this.conesDirty || this.ringDirty) this.refreshCones();
    this.setHud(`CONES ${this.done}/4 - ${Math.ceil(this.timeLeft)}s left - examiner moves ${this.moves}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) { if (this.active) this.stepTest(d); return; }
    this.ensureCars();
    if (!this.active && this.openHours() && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - (CZ - 22)) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'examiner-cone-run', x: CX, y: 1, z: CZ - 22, r: 10, priority: 3, vehicleOk: true,
          label: `Take the cone test - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.active) this.stepTest(d);
    else if (this.examiner) { try { this.examiner.update(d); } catch { /* anim optional */ } }
    if (this.conesDirty || this.ringDirty) this.refreshCones();
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of [this.learner, this.examinerCar]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.learner = null; this.examinerCar = null;
    try { this.cones.dispose(); } catch { /* gone */ }
    try { this.targetRing.remove(); } catch { /* gone */ }
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const n of ['cone-slab', 'cone-lines', 'cone-hut']) this.group.getObjectByName(n)?.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    delete (this.game as any).examinerConeRun;
  }
}
