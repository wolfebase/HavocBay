/**
 * S2369 - Cone Slalom Drift: one car, one lot, style pays and crashes lose it.
 * Flat lot at (800, -600), ground y 0, open 10:00-22:00. Drive the slalom
 * east through 8 cones in order, drifting (handbrake + slide angle over
 * 25 degrees). Each clean cone adds PAY.petty to the pot; hitting a cone
 * resets the pot to PAY.petty and costs 5 seconds. Finish all 8 and the
 * pot is paid. Stopping under 5 m/s for 3 s ends the run.
 * Show spot: 768,6.0,-611,12,786,1.2,-604.2 (19 m from the first cone, looking along the cone line).
 * The gate, cones and billboard are built in the constructor and stay visible
 * within 300 m at every hour - only the entry offer is gated to 10:00-22:00.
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

const CX = 800, CZ = -600;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 22;
const ACCENT = 0xff9a2a;
const CONE_COL = 0xff5a1f;
const START_X = 782, START_Z = CZ;
const PASS_R = 2.4, HIT_R = 1.0;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class ConeSlalomDrift implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private startRing!: InstHandle;
  private nextRing!: InstHandle;
  private cones!: InstBatch;
  private conePos: { x: number; z: number; state: 'live' | 'clean' | 'hit' }[] = [];
  private marshals: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a2a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private next = 0;
  private pot = PAY.petty;
  private timeLeft = 0;
  private stillT = 0;
  private graceT = 0;
  private hitCd = 0;
  private driftBonus = 0;

  constructor(private game: Game) {
    (game as any).coneSlalomDrift = this;
    this.group.name = 'cone-slalom-drift';
    this.group.visible = true; // dressing is always shown within 300 m, day and night
    this.game.gfx.scene.add(this.group);
    this.buildLot();
    this.buildDressing();
    this.buildCones();
    this.buildMarshals();
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: ACCENT, owner: this.group });
    this.nextRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    this.nextRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop('Wiped out'); });
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    // 40 x 20 m asphalt lot, kept just inside the x=820 road line.
    const slab = tint(new THREE.BoxGeometry(38, 0.12, 20).toNonIndexed(), 0x3c4148);
    slab.translate(CX - 1, 0.02, CZ);
    parts.push(slab);
    // Painted edge lines and a centre dash strip.
    for (const dz of [-9.4, 9.4]) {
      const edge = tint(new THREE.BoxGeometry(38, 0.04, 0.35).toNonIndexed(), 0xf2e8d0);
      edge.translate(CX - 1, 0.09, CZ + dz);
      parts.push(edge);
    }
    for (let i = 0; i < 9; i++) {
      const dash = tint(new THREE.BoxGeometry(2, 0.04, 0.3).toNonIndexed(), 0xffd23f);
      dash.translate(784 + i * 4.2, 0.09, CZ);
      parts.push(dash);
    }
    // Side curbs, off the driving line.
    for (const dz of [-10.4, 10.4]) {
      const curb = tint(new THREE.BoxGeometry(38, 0.3, 0.6).toNonIndexed(), 0x9aa0a8);
      curb.translate(CX - 1, 0.13, CZ + dz);
      parts.push(curb);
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
    props.add(this.group, 'gantry', { x: START_X - 2, z: START_Z, rotY: Math.PI / 2, text: 'CONE SLALOM', color: ACCENT });
    props.add(this.group, 'cones', { x: START_X - 3, z: CZ - 8, rotY: Math.PI / 2, color: CONE_COL });
    props.add(this.group, 'cones', { x: 817, z: CZ + 8, rotY: -Math.PI / 2, color: CONE_COL });
    props.add(this.group, 'floodlight', { x: CX - 14, z: CZ - 11.5, rotY: Math.PI / 2, color: ACCENT });
    props.add(this.group, 'floodlight', { x: CX + 13, z: CZ + 11.5, rotY: -Math.PI / 2, color: ACCENT });
    props.add(this.group, 'lamp', { x: START_X - 2, z: CZ - 11, color: ACCENT });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ + 11, color: ACCENT });
    props.add(this.group, 'neon', { x: CX - 14, y: 4.2, z: CZ - 11, rotY: Math.PI / 2, text: 'DRIFT POT', color: ACCENT });
    // Hero sign south of the lot, facing the Show camera west of the first cone.
    props.add(this.group, 'billboard', { x: 776, z: CZ - 15, rotY: -1.21, text: 'CONE\nSLALOM', color: ACCENT });
    props.add(this.group, 'crates', { x: START_X - 3, z: CZ + 7.5, rotY: 0.4, color: 0xb0893a });
    props.add(this.group, 'barrels', { x: 817, z: CZ - 7.5, rotY: -0.3, color: 0x3a7d5a });
  }

  private buildCones() {
    const pts: { x: number; z: number; state: 'live' | 'clean' | 'hit' }[] = [];
    for (let i = 0; i < 8; i++) {
      pts.push({ x: 786 + i * 4.5, z: CZ + (i % 2 === 0 ? -4.2 : 4.2), state: 'live' });
    }
    this.conePos = pts;
    // 1.6 m tall: at Show distance a 0.9 m cone is a couple of pixels and the framer refused the spot.
    this.cones = inst.batch(prop('coneUnit'), pts.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 1.6, 0.6), color: CONE_COL });
    for (let i = 0; i < pts.length; i++) {
      _m.makeTranslation(pts[i].x, 0.1, pts[i].z);
      this.cones.setMatrixAt(i, _m);
    }
    this.cones.instanceMatrix.needsUpdate = true;
  }

  private buildMarshals() {
    const spots: [number, number, number][] = [
      [START_X - 2, CZ - 7.5, Math.PI / 2],
      [START_X - 2, CZ + 7.5, -Math.PI / 2],
      [CX + 10, CZ - 8, Math.PI / 2],
      [CX + 10, CZ + 8, -Math.PI / 2],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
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

  private start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CLOSED', 'Cone Slalom opens 10:00-22:00'); return; }
    if (!charge(this.game, PAY.petty, 'cone slalom entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, 0.9, START_Z), Math.PI / 2, 0x2fd8ff);
    try { this.game.player.enter(this.car); } catch { /* player gets in by hand */ }
    this.active = true;
    this.next = 0;
    this.pot = PAY.petty;
    this.driftBonus = 0;
    this.timeLeft = DURATION;
    this.stillT = 0;
    this.graceT = 2;
    this.hitCd = 0;
    for (let i = 0; i < this.conePos.length; i++) {
      this.conePos[i].state = 'live';
      _m.makeTranslation(this.conePos[i].x, 0.1, this.conePos[i].z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(CONE_COL));
    }
    this.cones.instanceMatrix.needsUpdate = true;
    this.cones.instanceColor.needsUpdate = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cone-slalom-drift', text: 'Drift through all 8 cones in order' });
    this.game.hud.toast('CONE SLALOM', 'Drift through the cones - clean ones grow the pot');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private endRun(paid: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.nextRing.setVisible(false);
    this.setHud('');
    if (paid) {
      this.game.bus.emit('cash', { amount: this.pot, reason: 'cone slalom drift pot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cone-slalom-drift' });
      this.game.hud.toast('SLALOM COMPLETE!', `+${this.pot} dollars pot`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cone-slalom-drift' });
      this.game.hud.toast('SLALOM OVER', `${reason} - pot ${this.pot} dollars lost`);
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = this.game.player.vehicle ?? null;
  }

  private stop(reason: string) { this.endRun(false, reason); }

  /** Slide angle in degrees from body velocity vs heading; handbrake + slip counts as a slide too. */
  private isDrifting(v: Vehicle): boolean {
    if (Math.abs(v.speed) < 6) return false;
    try {
      const lv = v.body.linvel();
      const yaw = v.yaw;
      const fwd = Math.sin(yaw) * lv.x + Math.cos(yaw) * lv.z;
      const lat = Math.abs(Math.cos(yaw) * lv.x - Math.sin(yaw) * lv.z);
      const angle = Math.atan2(lat, Math.max(0.1, Math.abs(fwd))) * 180 / Math.PI;
      return angle > 25 || (v.input.handbrake && v.slip > 0.5);
    } catch {
      return v.input.handbrake && v.slip > 0.5;
    }
  }

  private checkCones(d: number) {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || Math.abs(v.speed) < 2) return;
    this.hitCd -= d;
    const px = v.position.x, pz = v.position.z;
    const drifting = this.isDrifting(v);
    // Next cone first: a clean drifted pass grows the pot, a near miss at low angle is a hit.
    if (this.next < this.conePos.length) {
      const c = this.conePos[this.next];
      const dx = px - c.x, dz = pz - c.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < HIT_R * HIT_R) { this.hitCone(this.next); return; }
      if (drifting && d2 < PASS_R * PASS_R) {
        c.state = 'clean';
        _m.makeTranslation(c.x, 0.1, c.z);
        this.cones.setMatrixAt(this.next, _m);
        this.cones.setColorAt(this.next, _c.setHex(0x3cdc5a));
        this.cones.instanceMatrix.needsUpdate = true;
        this.cones.instanceColor.needsUpdate = true;
        this.next++;
        this.pot += PAY.petty;
        this.game.hud.toast('CLEAN CONE!', `Pot ${this.pot} dollars - ${this.conePos.length - this.next} to go`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/blip_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        if (this.next >= this.conePos.length) this.endRun(true, 'finished');
        return;
      }
    }
    // Any other live cone touched = crash into it.
    if (this.hitCd > 0) return;
    for (let i = 0; i < this.conePos.length; i++) {
      if (i === this.next || this.conePos[i].state !== 'live') continue;
      const dx = px - this.conePos[i].x, dz = pz - this.conePos[i].z;
      if (dx * dx + dz * dz < HIT_R * HIT_R) { this.hitCone(i); return; }
    }
  }

  private hitCone(i: number) {
    if (this.hitCd > 0) return;
    this.hitCd = 1.2;
    this.conePos[i].state = 'hit';
    _m.makeScale(0, 0, 0);
    this.cones.setMatrixAt(i, _m);
    this.cones.instanceMatrix.needsUpdate = true;
    this.pot = PAY.petty;
    this.timeLeft = Math.max(0, this.timeLeft - 5);
    this.game.hud.toast('CONE HIT!', 'Pot reset - 5 seconds gone');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_medium_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.startRing.set(START_X, 0.06, START_Z, this.active ? 3.6 : 3 + Math.sin(this.game.time * 2.4) * 0.3);
    this.startRing.setVisible(true);
    this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.marshals) m.update(dt);

    const p = this.game.player.position;
    if (!this.active) {
      if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 42 && !this.game.dead) {
        this.setHud(this.isOpen() ? `CONE SLALOM - ${PAY.petty} dollars entry` : 'CONE SLALOM - opens 10:00');
        const interact = (this.game as any).interact;
        if (this.isOpen() && interact && typeof interact.offer === 'function') {
          interact.offer({
            id: 'cone-slalom-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 3,
            label: `Cone Slalom - ${PAY.petty} dollars entry`, vehicleOk: true,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud('');
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop('Time up'); return; }
    if (!this.game.player.vehicle || this.game.player.vehicle.destroyed) { this.stop('Car left'); return; }
    if (this.graceT > 0) this.graceT -= d;
    const v = this.game.player.vehicle;
    if (this.isDrifting(v)) this.driftBonus += d;
    if (this.graceT <= 0 && Math.abs(v.speed) < 5) {
      this.stillT += d;
      if (this.stillT >= 3) { this.stop('Stopped'); return; }
    } else {
      this.stillT = 0;
    }
    if (this.next < this.conePos.length) {
      const c = this.conePos[this.next];
      this.nextRing.set(c.x, 0.06, c.z, 2.2 + Math.sin(this.game.time * 4) * 0.25);
      this.nextRing.setVisible(true);
    }
    this.checkCones(d);
    if (!this.active) return;
    this.setHud(`CONE ${Math.min(this.next + 1, 8)}/8 - Pot ${this.pot} dollars - ${Math.ceil(this.timeLeft)}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, next: this.next, pot: this.pot,
      timeLeft: Math.round(this.timeLeft), open: this.isOpen(), cones: this.conePos.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.startRing?.remove();
    this.nextRing?.remove();
    this.cones?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !m.geometry.userData.shared) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).coneSlalomDrift;
  }
}
