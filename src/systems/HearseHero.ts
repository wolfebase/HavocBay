import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

// Hearse Hero: escort the funeral at a funeral pace. The fun is a speed band, not a race:
// stay in the hearse's slipstream at 18-30 km/h and the mourners stay calm, speed up and
// they scatter, stop and the cortege stalls. Hold the band for four minutes.
const CX = -40, CZ = -723;          // sidewalk / show-spot centre (Bayline Ring at z = -734)
const ROAD_Z = -734;
const LANE_X0 = -100, LANE_X1 = 20; // 120 m lane along the road
const OPEN_H = 12, CLOSE_H = 18;
const DURATION = 240;                // 4 minutes
const BAND_LO = 18, BAND_HI = 30;    // km/h
const SCATTER_KMH = 34;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Mourner { model: CharacterModel; x: number; z: number; yaw: number; calm: boolean; scatter: number; phase: number }

export class HearseHero implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: ROAD_Z, color: '#c9a86a', size: 9 };
  private batch: InstBatch;
  private disposed = false;

  private active = false;
  private hearse: Vehicle | null = null;
  private flower: Vehicle | null = null;
  private fallback: THREE.Group | null = null;   // local hearse mesh when spawnVehicle is unavailable
  private fbX = CX; private fbZ = ROAD_Z; private fbYaw = Math.PI / 2; private fbDir = 1; private fbSpeed = 0;
  private dir = 1;                              // +1: drive +x, -1: drive -x
  private stallT = 0;
  private escortT = 0;
  private inBand = 0;                           // cumulative seconds in band
  private bandPaid = false;
  private scatters = 0;
  private panicT = 0;
  private acc = 0;
  private bandState: 'idle' | 'in' | 'fast' | 'slow' | 'stall' = 'idle';
  private bandColor = 0x8a8a8a;
  private mourners: Mourner[] = [];
  private pedsScared = false;

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  constructor(private game: Game) {
    (game as any).hearseHero = this;
    this.group.name = 'hearse-hero';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.batch = inst.batch('ring', 12, { owner: this.group, color: 0xc9a86a });
    this.batch.visible = true;
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(LANE_X0 + 15 + i * 25, this.ground(LANE_X0 + 15 + i * 25, ROAD_Z) + 0.06, ROAD_Z);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _c.setHex(0x8a8a8a));
    }
    for (let i = 5; i < 12; i++) _m.makeTranslation(CX - 8 + (i - 5) * 3, this.ground(CX - 8 + (i - 5) * 3, CZ + 2) + 0.06, CZ + 2), this.batch.setMatrixAt(i, _m);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#e8d9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, ROAD_Z), z: ROAD_Z, rotY: Math.PI / 2, text: 'REST IN PEACE', color: 0x8a6f3a });
    props.add(this.group, 'stall', { x: CX - 6, y: this.ground(CX - 6, CZ), z: CZ, rotY: 0.12, text: 'FLOWERS', color: 0x8a6f3a });
    props.add(this.group, 'neon', { x: CX + 6, y: this.ground(CX + 6, CZ) + 4.2, z: CZ, text: 'REST', color: 0xc9a86a });
    props.add(this.group, 'lamp', { x: CX - 10, y: this.ground(CX - 10, CZ - 3), z: CZ - 3 });
    props.add(this.group, 'crates', { x: CX - 12, y: this.ground(CX - 12, CZ + 1), z: CZ + 1, rotY: -0.2 });
    props.add(this.group, 'cones', { x: LANE_X0, y: this.ground(LANE_X0, CZ + 2), z: CZ + 2, rotY: Math.PI / 2 });
    // A dark foot + trim strip under the lane start so the place reads built, not boxed.
    const foot = new THREE.Mesh(new THREE.BoxGeometry(14, 0.12, 3.2), mats.std({ color: 0x3a3f45, roughness: 0.9 }));
    foot.position.set(CX, this.ground(CX, CZ - 1) + 0.06, CZ - 1); foot.castShadow = false; foot.receiveShadow = true; foot.matrixAutoUpdate = false; foot.updateMatrix();
    this.group.add(foot);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(14, 0.1, 0.25), mats.basic({ color: 0xc9a86a }));
    trim.position.set(CX, this.ground(CX, CZ - 2.5) + 0.13, CZ - 2.5); trim.castShadow = false; trim.matrixAutoUpdate = false; trim.updateMatrix();
    this.group.add(trim);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private start() {
    if (this.active || this.disposed) return;
    const hearseKind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    const flowerKind = 'sedan' in VEHICLE_SPECS ? 'sedan' : hearseKind;
    let ok = true;
    try {
      if (typeof this.game.spawnVehicle !== 'function') ok = false;
      else {
        this.hearse = this.game.spawnVehicle(hearseKind, new THREE.Vector3(CX, this.ground(CX, ROAD_Z - 2.2) + 0.9, ROAD_Z - 2.2), Math.PI / 2, 0x14161a);
        this.flower = this.game.spawnVehicle(flowerKind, new THREE.Vector3(CX - 11, this.ground(CX - 11, ROAD_Z - 2.2) + 0.9, ROAD_Z - 2.2), Math.PI / 2, 0x2a2e35);
        this.hearse.driver = 'ai'; this.flower.driver = 'ai';
      }
    } catch { ok = false; this.hearse = null; this.flower = null; }
    if (!ok) this.makeFallback();
    this.dir = 1; this.active = true; this.escortT = DURATION; this.inBand = 0; this.bandPaid = false;
    this.scatters = 0; this.panicT = 0; this.stallT = 0; this.acc = 0; this.bandState = 'idle'; this.pedsScared = false;
    this.spawnMourners();
    this.game.bus.emit('mission', { kind: 'start', id: 'hearse-hero', text: 'Escort the cortege - hold 18 to 30 km/h' });
    this.game.hud.toast('THE CORTEGE', 'Hold 18 to 30 km/h behind the hearse');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.ground(CX, ROAD_Z) + 1, ROAD_Z) });
  }

  private makeFallback() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(4.6, 1.3, 1.9).toNonIndexed(); body.translate(0, 1.0, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.6, 0.9, 1.7).toNonIndexed(); cab.translate(2.2, 1.9, 0); parts.push(cab);
    const trim = new THREE.BoxGeometry(4.7, 0.18, 1.95).toNonIndexed(); trim.translate(0, 0.45, 0); parts.push(trim);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x14161a, roughness: 0.35, metalness: 0.5 }));
    mesh.castShadow = false; mesh.userData.noBatch = true;
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.6, 1.55), mats.basic({ color: 0x9fc8e8 }));
    glass.position.set(2.85, 1.95, 0); glass.castShadow = false; g.add(mesh, glass);
    g.name = 'hearse-fallback'; this.group.add(g); this.fallback = g;
    this.fbX = CX; this.fbZ = ROAD_Z - 2.2; this.fbYaw = Math.PI / 2; this.fbSpeed = 0;
  }

  private spawnMourners() {
    for (let i = 0; i < 6; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('business', female, () => 0.15 + i * 0.07));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.mourners.push({ model: m, x: this.hearsePos().x - 4 - i * 3.2, z: CZ - 1 + (i % 3) * 1.4, yaw: Math.PI / 2, calm: true, scatter: 0, phase: i * 1.1 });
    }
  }

  private hearsePos(): { x: number; z: number } {
    if (this.hearse && !this.hearse.destroyed) return this.hearse.position;
    return { x: this.fbX, z: this.fbZ };
  }

  private steerToward(v: Vehicle, tx: number, tz: number, want: number) {
    const p = v.position;
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const dx = tx - p.x, dz = tz - p.z;
    const ang = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
    v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    v.input.throttle = THREE.MathUtils.clamp((want - v.speed) * 0.45, -1, 1);
    if (v.input.throttle < 0 && v.speed < 0.8) v.input.throttle = 0;
    v.input.handbrake = false;
  }

  private stop(paid: boolean) {
    if (!this.active) return;
    this.active = false;
    for (const c of [this.hearse, this.flower]) if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.hearse = null; this.flower = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.geometry.dispose(); }); this.fallback = null; }
    for (const mo of this.mourners) this.group.remove(mo.model.object);
    this.mourners.length = 0;
    if (paid) this.game.bus.emit('mission', { kind: 'pass', id: 'hearse-hero' }); else this.game.bus.emit('mission', { kind: 'abandon', id: 'hearse-hero' });
    this.setHud('');
    this.bandState = 'idle';
  }

  private finish() {
    const calm = this.scatters === 0 && this.inBand >= 180;
    if (calm) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'calm cortege escort' });
    else if (this.bandPaid) this.game.hud.toast('ESCORT DONE', 'The mourners were rattled - no full fee');
    this.game.hud.toast(calm ? 'A QUIET FAREWELL' : 'ESCORT DONE', calm ? `+${PAY.gig} dollars` : 'No full fee this time');
    this.stop(true);
  }

  private scatter() {
    this.scatters++; this.escortT += 10; this.panicT = 4;
    for (const mo of this.mourners) { mo.calm = false; mo.scatter = 1; }
    const hp = this.hearsePos();
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(hp.x, 0, hp.z), 25);
    this.game.hud.toast('SCATTERED!', 'Too fast - the mourners fled, +10 s');
    this.game.wanted.addHeat(10);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private bandTick() {
    const pv = this.game.player.vehicle;
    const kmh = pv && !pv.destroyed ? pv.speedKmh : 0;
    const hp = this.hearsePos();
    const dx = this.game.player.position.x - hp.x, dz = this.game.player.position.z - hp.z;
    const dist = Math.hypot(dx, dz);
    let state: typeof this.bandState = 'slow';
    if (!pv) state = 'stall';
    else if (kmh >= BAND_LO && kmh <= BAND_HI && dist <= 45) state = 'in';
    else if (kmh > BAND_HI) state = 'fast';
    else if (kmh < 5) state = 'stall';
    if (state !== this.bandState) {
      this.bandState = state;
      this.bandColor = state === 'in' ? 0x3cdc5a : state === 'fast' ? 0xff4444 : state === 'stall' ? 0xffc833 : 0x9ad0ff;
      for (let i = 0; i < 5; i++) this.batch.setColorAt(i, _c.setHex(this.bandColor));
    }
    if (state === 'in') {
      this.inBand += 1;
      if (!this.bandPaid && this.inBand >= 20) {
        this.bandPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'cortege in band' });
        this.game.hud.toast('IN THE BAND', `+${PAY.job} dollars - keep it gentle`);
      }
    }
    if (kmh > SCATTER_KMH && dist <= 60 && this.panicT <= 0) this.scatter();
    if (state === 'stall') this.stallT += 1; else this.stallT = 0;
    // The cortege stalls if the player stops: the hearse waits for them.
    const hearseWant = (state === 'stall' && this.stallT >= 2) || !pv ? 0 : 6.67; // 24 km/h
    this.hearseWant = hearseWant;
  }
  private hearseWant = 6.67;

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const open = this.isOpen();
    if (this.active) {
      this.escortT -= d;
      this.panicT = Math.max(0, this.panicT - d);
      this.acc += d;
      if (this.acc >= 1) { this.acc -= 1; this.bandTick(); }
      this.stepHearse(d);
      this.stepMourners(d);
      const hp = this.hearsePos();
      this.blip.x = hp.x; this.blip.z = hp.z;
      this.game.frameBlips.push(this.blip);
      const stateText = this.bandState === 'in' ? 'IN THE BAND - gentle' : this.bandState === 'fast' ? 'TOO FAST - the mourners fear speed' : this.bandState === 'stall' ? 'CORTEGE STALLED - move gently' : 'HOLD 18-30 KM/H';
      this.setHud(`CORTEGE ${Math.max(0, Math.ceil(this.escortT))}s  ${stateText}  in band ${Math.floor(this.inBand)}s  scatters ${this.scatters}`);
      if (this.escortT <= 0) this.finish();
      return;
    }
    this.setHud('');
    if (open) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pd = (p.x - CX) ** 2 + (p.z - ROAD_Z) ** 2;
    if (open && !this.game.dead && pd < 14 * 14) {
      (this.game as any).interact?.offer({
        id: 'hearse-hero-start', x: CX, y: this.ground(CX, ROAD_Z) + 1, z: ROAD_Z, r: 14, priority: 3, vehicleOk: true,
        label: `Escort the cortege - ${PAY.gig} dollars if calm`,
        act: () => this.start(),
      });
    }
  }

  private stepHearse(d: number) {
    if (this.fallback) {
      this.fbSpeed += THREE.MathUtils.clamp(this.hearseWant - this.fbSpeed, -2 * d, 2 * d);
      this.fbX += Math.sin(this.fbYaw) * this.fbSpeed * d;
      if (this.fbX > LANE_X1) { this.fbX = LANE_X1; this.fbYaw = -Math.PI / 2; this.dir = -1; }
      if (this.fbX < LANE_X0) { this.fbX = LANE_X0; this.fbYaw = Math.PI / 2; this.dir = 1; }
      this.fallback.position.set(this.fbX, this.ground(this.fbX, this.fbZ), this.fbZ);
      this.fallback.rotation.y = this.fbYaw;
      return;
    }
    if (this.hearse && !this.hearse.destroyed) {
      const targetX = this.dir > 0 ? LANE_X1 : LANE_X0;
      const tx = targetX - this.dir * 12;
      this.steerToward(this.hearse, tx, ROAD_Z - 2.2, this.hearseWant);
      if ((this.dir > 0 && this.hearse.position.x >= LANE_X1 - 2) || (this.dir < 0 && this.hearse.position.x <= LANE_X0 + 2)) this.dir = -this.dir;
    }
    if (this.flower && !this.flower.destroyed && this.hearse && !this.hearse.destroyed) {
      const hp = this.hearse.position;
      const want = Math.min(this.hearseWant, this.hearse.speed > 1 ? this.hearse.speed : 0);
      this.steerToward(this.flower, hp.x - this.dir * 11, ROAD_Z - 4.5, want);
    }
  }

  private stepMourners(d: number) {
    const hp = this.hearsePos();
    const moving = this.hearseWant > 0.5 || this.fbSpeed > 0.5;
    for (let i = 0; i < this.mourners.length; i++) {
      const mo = this.mourners[i];
      if (mo.scatter > 0) {
        mo.scatter = Math.max(0, mo.scatter - d * 0.5);
        const away = (i % 2 === 0 ? 1 : -1) * 3.2 * d;
        mo.z += away; mo.x += this.dir * 0.8 * d;
        mo.yaw = Math.atan2(this.dir, away > 0 ? 1 : -1);
        mo.model.locomote(4.2);
      } else if (moving) {
        const targetX = hp.x - this.dir * (4 + i * 2.2);
        mo.x += (targetX - mo.x) * Math.min(1, d * 1.2);
        mo.z += (CZ - 1 + (i % 3) * 1.4 - mo.z) * Math.min(1, d * 1.2);
        mo.yaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
        mo.model.locomote(2.2);
      } else {
        mo.model.locomote(0);
      }
      mo.model.object.position.set(mo.x, this.ground(mo.x, mo.z), mo.z);
      mo.model.object.rotation.y = mo.yaw;
      mo.model.update(d);
      _m.makeTranslation(mo.x, this.ground(mo.x, mo.z) + 0.06, mo.z);
      this.batch.setMatrixAt(5 + i, _m);
      this.batch.setColorAt(5 + i, _c.setHex(mo.scatter > 0 ? 0xff4444 : this.panicT > 0 ? 0xffc833 : 0x3cdc5a));
    }
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, open: this.isOpen(), hearse: !!this.hearse, fallback: !!this.fallback, mourners: this.mourners.length, inBand: Math.floor(this.inBand), scatters: this.scatters, band: this.bandState, escortLeft: Math.max(0, Math.ceil(this.escortT)) };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.batch.dispose();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && mm.geometry && !mm.userData.noBatch) { /* PropKit geometry is shared: only remove the group */ } });
    delete (this.game as any).hearseHero;
  }
}
