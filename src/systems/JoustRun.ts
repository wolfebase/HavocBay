/**
 * S2360 - Joust Run: two cars, one lane, nobody brakes.
 * Forest clearing at (2200, -600), ground y 55.3. A 60 m dirt lane runs
 * north-south between two gantries. The player drives one way down it, the
 * rival AI drives up it and dodges, feints and surges away from the player's
 * line, so a joust is won by reading it, not by outrunning it. A clean
 * head-on touch within 1.5 m of the rival's centre pays PAY.job and spins
 * it; a glancing touch pays PAY.petty; 3 touches pays PAY.score. A cone
 * costs 10 s. Entry PAY.petty, 4 minutes, open 10:00-20:00.
 * Show spot: 2180,50.3,-652,12,2200,57.1,-596 (6 m above ground, 28.3 m
 * from the lane's south end, looking up the lane so both gantries show).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 2200, CZ = -600;
const Z_START = -568, Z_FAR = -632; // 64 m apart, lane built between them
const LANE_HALF = 4; // drivable half-width
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 20;
const ACCENT = 0xff9a2a;

const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class JoustRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private cones!: InstBatch;
  private conePos: { x: number; z: number; hit: boolean }[] = [];
  private marshals: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: Z_START, color: '#ff9a2a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private playerCar: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private timeLeft = 0;
  private touches = 0;
  private scorePaid = false;
  private touchCd = 0;
  private feintT = 2;
  private feintDir = 1;
  private feintFlipT = 0; // counts down to a fake-out reversal
  private spun = 0;

  constructor(private game: Game) {
    (game as any).joustRun = this;
    this.group.name = 'joust-run';
    this.game.gfx.scene.add(this.group);
    this.buildLane();
    this.buildDressing();
    this.buildCones();
    this.buildMarshals();
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: Z_START, scale: 3, color: ACCENT, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop('WIPED OUT'); });
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* terrain fallback */ }
    return 55.3;
  }

  private buildLane() {
    const parts: THREE.BufferGeometry[] = [];
    // Dirt lane in 4 m slabs, each tilted to the slope between its ends, so
    // no slab buries or floats more than ~0.1 m on the 0.17 grade. Kerbs and
    // dashes take the same tilt.
    for (let i = 0; i < 16; i++) {
      const z = Z_START - 2 - i * 4;
      const y = this.ground(CX, z);
      const tilt = Math.atan2(this.ground(CX, z - 2.1) - this.ground(CX, z + 2.1), 4.2);
      const slab = tint(new THREE.BoxGeometry(2 * LANE_HALF + 1.6, 0.12, 4.2).toNonIndexed(), 0x8a6a48);
      slab.rotateX(tilt); slab.translate(CX, y + 0.04, z);
      parts.push(slab);
      const left = tint(new THREE.BoxGeometry(0.5, 0.16, 4.2).toNonIndexed(), 0xd8d2c0);
      left.rotateX(tilt); left.translate(CX - LANE_HALF - 0.6, y + 0.06, z);
      parts.push(left);
      const right = tint(new THREE.BoxGeometry(0.5, 0.16, 4.2).toNonIndexed(), 0xd8d2c0);
      right.rotateX(tilt); right.translate(CX + LANE_HALF + 0.6, y + 0.06, z);
      parts.push(right);
      if (i % 2 === 0) { // centre dashes
        const dash = tint(new THREE.BoxGeometry(0.35, 0.14, 2.4).toNonIndexed(), 0xf2e8d0);
        dash.rotateX(tilt); dash.translate(CX, y + 0.07, z);
        parts.push(dash);
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: CX, z: Z_START, text: 'JOUST RUN', color: ACCENT });
    props.add(this.group, 'gantry', { x: CX, z: Z_FAR, rotY: Math.PI, text: 'JOUST RUN', color: ACCENT });
    props.add(this.group, 'cones', { x: CX - LANE_HALF - 2.2, z: Z_START - 8, rotY: Math.PI / 2, color: 0xff5a1f });
    props.add(this.group, 'cones', { x: CX + LANE_HALF + 2.2, z: Z_FAR + 8, rotY: -Math.PI / 2, color: 0xff5a1f });
    props.add(this.group, 'lamp', { x: CX - LANE_HALF - 3, z: Z_START - 4, color: ACCENT });
    props.add(this.group, 'lamp', { x: CX + LANE_HALF + 3, z: Z_FAR + 4, color: ACCENT });
    props.add(this.group, 'floodlight', { x: CX - LANE_HALF - 4.5, z: CZ, rotY: Math.PI / 2, color: ACCENT });
    props.add(this.group, 'floodlight', { x: CX + LANE_HALF + 4.5, z: CZ, rotY: -Math.PI / 2, color: ACCENT });
    props.add(this.group, 'neon', { x: CX - LANE_HALF - 3, y: this.ground(CX - LANE_HALF - 3, Z_START - 2) + 4.2, z: Z_START - 2, rotY: Math.PI / 2, text: 'HEAD-ON', color: ACCENT });
    props.add(this.group, 'crates', { x: CX + LANE_HALF + 3.5, z: Z_START - 3, rotY: 0.4, color: 0xb0893a });
    props.add(this.group, 'barrels', { x: CX - LANE_HALF - 4, z: Z_FAR + 3, rotY: -0.3, color: 0x3a7d5a });
  }

  private buildCones() {
    const pts: { x: number; z: number; hit: boolean }[] = [];
    for (let i = 0; i < 8; i++) {
      const z = Z_START - 6 - i * 7.5;
      pts.push({ x: CX - LANE_HALF - 0.9, z, hit: false });
      pts.push({ x: CX + LANE_HALF + 0.9, z, hit: false });
    }
    this.conePos = pts;
    this.cones = inst.batch(prop('coneUnit'), pts.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45), color: 0xff5a1f });
    for (let i = 0; i < pts.length; i++) {
      _m.makeTranslation(pts[i].x, this.ground(pts[i].x, pts[i].z) + 0.1, pts[i].z);
      this.cones.setMatrixAt(i, _m);
    }
    this.cones.instanceMatrix.needsUpdate = true;
  }

  private buildMarshals() {
    const spots: [number, number, number][] = [
      [CX - LANE_HALF - 2.6, Z_START - 2, Math.PI / 2],
      [CX + LANE_HALF + 2.6, Z_START - 2, -Math.PI / 2],
      [CX - LANE_HALF - 2.6, Z_FAR + 2, Math.PI / 2],
      [CX + LANE_HALF + 2.6, Z_FAR + 2, -Math.PI / 2],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.ground(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.marshals.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private carKind(preferred: string): string {
    return preferred in VEHICLE_SPECS ? preferred : 'sedan';
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'joust entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.clearCars();
    this.playerCar = this.game.spawnVehicle(this.carKind('sports'), new THREE.Vector3(CX, this.ground(CX, Z_START) + 0.9, Z_START + 1.5), Math.PI, 0x2fd8ff);
    try { this.game.player.enter(this.playerCar); } catch { /* player gets in by hand */ }
    this.rival = this.game.spawnVehicle(this.carKind('muscle'), new THREE.Vector3(CX, this.ground(CX, Z_FAR) + 0.9, Z_FAR - 1.5), 0, 0xff3b30);
    this.rival.driver = 'ai';
    this.active = true;
    this.timeLeft = DURATION;
    this.touches = 0;
    this.scorePaid = false;
    this.touchCd = 0;
    this.feintT = 2;
    this.feintDir = 1;
    this.feintFlipT = 0;
    this.spun = 0;
    for (const c of this.conePos) {
      c.hit = false;
      _m.makeTranslation(c.x, this.ground(c.x, c.z) + 0.1, c.z);
      this.cones.setMatrixAt(this.conePos.indexOf(c), _m);
    }
    this.cones.instanceMatrix.needsUpdate = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'joust-run', text: 'Joust the rival down the lane' });
    this.game.hud.toast('JOUST RUN', 'Head-on in the middle pays double - 3 touches wins big');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private clearCars() {
    for (const v of [this.playerCar, this.rival]) {
      if (v && !v.destroyed) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.playerCar = null;
    this.rival = null;
  }

  private stop(reason: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.game.hud.toast('JOUST OVER', `${reason} - ${this.touches} touches`);
    this.game.bus.emit('mission', { kind: 'abandon', id: 'joust-run' });
    if (this.rival && !this.rival.destroyed) {
      try { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; } catch { /* gone */ }
    }
    // Leave the player's car where it stopped; the rival is taken away.
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    this.playerCar = this.game.player.vehicle ?? null;
  }

  private finish() {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: this.touches >= 3 ? 'pass' : 'fail', id: 'joust-run' });
    this.game.hud.toast('TIME UP', `${this.touches} touches - ${this.spun} spins`);
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    this.setHud('');
  }

  private respawnRival() {
    if (this.rival && !this.rival.destroyed) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = this.game.spawnVehicle(this.carKind('muscle'), new THREE.Vector3(CX, this.ground(CX, Z_FAR) + 0.9, Z_FAR - 1.5), 0, 0xff3b30);
    this.rival.driver = 'ai';
  }

  private steerRival(d: number) {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const p = this.game.player.vehicle ?? this.game.player.position;
    const px = (p as Vehicle).position ? (p as Vehicle).position.x : this.game.player.position.x;
    const pz = (p as Vehicle).position ? (p as Vehicle).position.z : this.game.player.position.z;
    const rx = r.position.x, rz = r.position.z;
    const dist = Math.hypot(px - rx, pz - rz);
    // Dodge: shift away from the player's line once the player is on the lane.
    let wantX = CX;
    if (dist < 22 && pz > Z_FAR && pz < Z_START + 6) {
      wantX = THREE.MathUtils.clamp(rx + Math.sign(rx - px || this.feintDir) * 3.1 * this.feintDir, CX - LANE_HALF + 0.6, CX + LANE_HALF - 0.6);
    }
    // Feints: new dodge bias, then a fake reversal just before the player commits.
    this.feintT -= d;
    if (this.feintT <= 0) {
      this.feintT = 2.6 + Math.random() * 2.4;
      this.feintDir = Math.random() < 0.5 ? -1 : 1;
      this.feintFlipT = 0.5 + Math.random() * 0.5;
    }
    if (this.feintFlipT > 0) {
      this.feintFlipT -= d;
      if (this.feintFlipT <= 0) this.feintDir = -this.feintDir;
    }
    const surge = dist < 15 ? 13 : dist < 30 ? 11.5 : 9.5;
    const targetZ = rz + 14; // rival always travels +z, up the lane
    const dx = wantX - rx, dz = targetZ - rz;
    const off = Math.atan2(dx, dz) - r.yaw;
    r.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.7));
    r.input.throttle = Math.abs(off) > 1.2 ? -0.4 : surge > 0 ? 0.9 : 0.7;
    if (r.speed > 14) r.input.throttle = -0.25;
    r.input.handbrake = false;
    if (rz > Z_START + 4) this.respawnRival();
  }

  private checkTouches(d: number) {
    const r = this.rival, pc = this.game.player.vehicle;
    if (!r || r.destroyed || !pc || pc.destroyed) return;
    this.touchCd -= d;
    const dx = pc.position.x - r.position.x;
    const dz = pc.position.z - r.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 3.6 || this.touchCd > 0) return;
    this.touchCd = 1.6;
    this.touches++;
    const clean = Math.abs(dx) < 1.5;
    if (clean) {
      this.spun++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean head-on joust' });
      this.game.hud.toast('CLEAN HIT!', `+${PAY.job} dollars - rival spun`);
      try { r.body.setAngvel({ x: 0, y: (Math.random() < 0.5 ? -1 : 1) * 7, z: 0 }, true); } catch { /* body gone */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'glancing joust' });
      this.game.hud.toast('GLANCING', `+${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_medium_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
    if (this.touches >= 3 && !this.scorePaid) {
      this.scorePaid = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'joust hat-trick' });
      this.game.hud.toast('HAT-TRICK!', `+${PAY.score} dollars`);
    }
  }

  private checkCones() {
    const pc = this.game.player.vehicle;
    if (!pc || pc.destroyed || Math.abs(pc.speed) < 3) return;
    for (let i = 0; i < this.conePos.length; i++) {
      const c = this.conePos[i];
      if (c.hit) continue;
      if (Math.abs(pc.position.x - c.x) < 1.1 && Math.abs(pc.position.z - c.z) < 1.1) {
        c.hit = true;
        _m.makeScale(0, 0, 0);
        this.cones.setMatrixAt(i, _m);
        this.cones.instanceMatrix.needsUpdate = true;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('CONE DOWN', '-10 seconds');
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.ring.set(CX, this.ground(CX, Z_START) + 0.1, Z_START, this.active ? 3.6 : 3 + Math.sin(this.game.time * 2.4) * 0.3);
    this.ring.setVisible(true);
    this.game.frameBlips.push(this.blip);
    if (this.marshals.length && dx * dx + dz * dz < 120 * 120) for (const m of this.marshals) m.update(dt);

    const p = this.game.player.position;
    if (!this.active) {
      const nearGantry = (p.x - CX) ** 2 + (p.z - Z_START) ** 2 < 42 && !this.game.dead;
      if (nearGantry && this.isOpen()) {
        this.setHud(`JOUST RUN - ${PAY.petty} dollars entry`);
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function') {
          interact.offer({
            id: 'joust-run-start', x: CX, y: this.ground(CX, Z_START) + 1, z: Z_START, r: 6, priority: 3,
            label: `Joust Run - ${PAY.petty} dollars entry`, vehicleOk: true,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud('');
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(); return; }
    if (!this.game.player.vehicle) { this.stop('Car left'); return; }
    this.steerRival(d);
    this.checkTouches(d);
    this.checkCones();
    this.setHud(`JOUST ${this.touches} touches - ${Math.ceil(this.timeLeft)}s left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, touches: this.touches, spun: this.spun, timeLeft: Math.round(this.timeLeft), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.clearCars();
    this.ring.remove();
    this.cones?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !m.geometry.userData.shared) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).joustRun;
  }
}
