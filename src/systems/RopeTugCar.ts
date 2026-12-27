/**
 * S2363 - Rope Tug Car. Forest clearing (2000, 200): a 20 m rope runs west
 * from a crew anchor to a parked muscle car. Pay PAY.petty, get in the car
 * and time the throttle against the crew's 3 s bursts. Pull the marker past
 * the centre line 5 times to win. Throttle pulls, brake / reverse lets the
 * rope go slack - and slack above 2 m makes the next crew burst hit harder.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 2000, CZ = 200;
const CAR_X = 1990, ANCHOR_X = 2010;
const ROPE_M = 20, NEAR = 300, RUN_S = 240;
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class RopeTugCar implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 87.5;
  private car: Vehicle | null = null;
  private peds: CharacterModel[] = [];
  private ropePos = new Float32Array(17 * 3);
  private ropeGeo = new THREE.BufferGeometry();
  private ropeMat = new THREE.LineBasicMaterial({ color: 0xd8c89a });
  private centre!: InstHandle;
  private crewMark!: InstHandle;
  private carMark!: InstHandle;
  private marker!: InstHandle;
  private meter!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private s = 0; // marker: + toward the car, - toward the crew
  private count = 0;
  private armed = true;
  private paidJob = false;
  private timeLeft = 0;
  private burstLeft = 0;
  private nextBurst = 2;
  private strongBurst = false;
  private wasBurst = false;
  private lastMeter = -1;

  constructor(private game: Game) {
    (game as any).ropeTugCar = this;
    this.group.name = 'rope-tug-car';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* 87.5 fallback */ }
    this.build();
    this.spawnCar();
    this.spawnPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(38, 0.14, 11), 0x9a8a66, CX, this.gy + 0.06, CZ);
    part(parts, new THREE.BoxGeometry(0.35, 0.16, 11), 0xf5f0dc, CX, this.gy + 0.08, CZ);
    part(parts, new THREE.BoxGeometry(0.35, 0.16, 11), 0xff5544, ANCHOR_X, this.gy + 0.08, CZ);
    part(parts, new THREE.BoxGeometry(0.35, 0.16, 11), 0x35a8ff, CAR_X, this.gy + 0.08, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 })); m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const kit: THREE.BufferGeometry[] = [];
    part(kit, new THREE.BoxGeometry(0.5, 3.2, 0.5), 0x6b4a2e, ANCHOR_X + 1, this.gy + 1.6, CZ - 3);
    part(kit, new THREE.BoxGeometry(0.5, 3.2, 0.5), 0x6b4a2e, ANCHOR_X + 1, this.gy + 1.6, CZ + 3);
    part(kit, new THREE.BoxGeometry(0.5, 0.5, 7), 0x8a6a40, ANCHOR_X + 1, this.gy + 3.1, CZ);
    part(kit, new THREE.BoxGeometry(1.2, 1.2, 1.2), 0x333333, ANCHOR_X + 0.6, this.gy + 1.2, CZ);
    const kgeo = mergeGeometries(kit, false);
    kit.forEach((g) => g.dispose());
    if (kgeo) { this.myGeos.push(kgeo); const m = new THREE.Mesh(kgeo, mats.std({ vertexColors: true, roughness: 0.85 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    props.add(this.group, 'gantry', { x: CX, z: CZ - 9, rotY: Math.PI / 2, text: 'ROPE TUG', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CAR_X - 6, z: CZ + 6, rotY: 0.4 });
    props.add(this.group, 'lamp', { x: ANCHOR_X + 5, z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CAR_X - 5, z: CZ - 6, rotY: 0.6 });
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(this.ropePos, 3));
    const rope = new THREE.Line(this.ropeGeo, this.ropeMat);
    rope.frustumCulled = false; rope.renderOrder = 2;
    this.group.add(rope);
    this.centre = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: 1.4, color: 0xffd23f, owner: this.group });
    this.crewMark = inst.add('ring', { x: ANCHOR_X, y: this.gy + 0.12, z: CZ, scale: 1.4, color: 0xff5544, owner: this.group });
    this.carMark = inst.add('ring', { x: CAR_X, y: this.gy + 0.12, z: CZ, scale: 1.4, color: 0x35a8ff, owner: this.group });
    this.marker = inst.add('orb', { x: CX, y: this.gy + 1.2, z: CZ, scale: 0.55, color: 0xffd23f, owner: this.group });
    this.meter = inst.add('beam', { x: CX, y: this.gy, z: CZ + 7, sx: 0.5, sy: 0.4, sz: 0.5, color: 0x3cdc5a, owner: this.group });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = this.game.spawnVehicle('muscle', new THREE.Vector3(CAR_X, this.gy + 0.9, CZ), -Math.PI / 2, 0x2a6fd8);
    this.car.input.handbrake = true;
  }

  private spawnPeds() {
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11)); } catch { /* default look */ }
      m.object.position.set(ANCHOR_X + 2, this.gy, CZ - 5 + i * 2);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('ROPE TUG CLOSED', 'Opens 10:00, closes 20:00'); return; }
    if (!charge(this.game, PAY.petty, 'rope tug entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.spawnCar();
    this.active = true; this.s = 0; this.count = 0; this.armed = true; this.paidJob = false;
    this.timeLeft = RUN_S; this.burstLeft = 0; this.nextBurst = 2; this.strongBurst = false; this.wasBurst = false;
    if (this.car) { this.car.input.handbrake = false; (this.car as any)._noSleep = true; }
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-tug-car', text: 'Drag the marker past the centre line' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    this.game.hud.toast('ROPE TUG', 'Hold the throttle - watch the crew burst');
  }

  stop() { if (this.active) this.resetRun(); }

  private resetRun() {
    this.active = false; this.burstLeft = 0;
    if (this.car && !this.car.destroyed) { this.car.input.handbrake = true; (this.car as any)._noSleep = false; }
    this.setHud('');
  }

  private finish(win: boolean, why: string) {
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'rope-tug-car' });
    this.game.hud.toast(win ? 'ROPE TUG WON' : 'ROPE TUG LOST', why);
    if (win) (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    this.resetRun();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private slack(): number {
    if (!this.car || this.car.destroyed) return 0;
    const dx = this.car.position.x - ANCHOR_X;
    return Math.max(0, ROPE_M - Math.abs(dx));
  }

  private stepTug(dt: number) {
    const car = this.car;
    const inCar = !!car && !car.destroyed && this.game.player.vehicle === car;
    const thr = inCar ? car!.input.throttle : 0;
    if (thr > 0) this.s += thr * 2.9 * dt;
    else if (thr < 0) this.s += thr * 2.1 * dt;
    else if (inCar && car!.input.handbrake) this.s -= 1.0 * dt;
    if (car && !car.destroyed) this.s += car.speed * 0.3 * dt;
    if (this.burstLeft > 0) {
      this.burstLeft -= dt;
      this.s -= (this.strongBurst ? 4.2 : 2.9) * dt;
      if (this.burstLeft <= 0) this.strongBurst = false;
    } else {
      this.s -= 0.25 * dt;
      this.nextBurst -= dt;
      if (this.nextBurst <= 0) {
        this.burstLeft = 3; this.nextBurst = 5 + Math.random() * 3;
        this.strongBurst = this.slack() > 2;
        if (this.strongBurst) this.game.hud.toast('SLACK ROPE!', 'The crew lands a heavy burst');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
      }
    }
    this.s = Math.max(-12, Math.min(12, this.s));
    if (this.s > 3 && this.armed) {
      this.armed = false; this.count++;
      if (this.count === 3) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'rope tug - 3 past the line' }); this.game.hud.toast('3 PAST THE LINE', `+${PAY.job} dollars`); }
      else this.game.hud.toast('PAST THE CENTRE LINE', `${this.count}/5`);
      if (this.count >= 5) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'rope tug - 5 past the line' }); this.finish(true, `+${PAY.score} dollars`); return; }
    }
    if (this.s < -1) this.armed = true;
    if (this.s <= -10) { this.finish(false, 'The crew dragged the car past their line'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) this.finish(this.count >= 3, this.count >= 3 ? 'Time up - you held the line' : 'Time up - the crew held on');
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.car || this.car.destroyed) return;
    const car = this.car, lv = car.body.linvel();
    if (lv.x < -0.5) car.body.applyImpulse({ x: car.spec.mass * 5 * dt, y: 0, z: 0 }, true);
    if (this.burstLeft > 0 && car.body.linvel().x < 2) car.body.applyImpulse({ x: car.spec.mass * 1.2 * dt, y: 0, z: 0 }, true);
  }

  private updateRope() {
    const car = this.car;
    if (!car || car.destroyed) return;
    car.forward(_v);
    const hx = car.position.x + _v.x * 2.2, hy = car.position.y + 1.0, hz = car.position.z + _v.z * 2.2;
    const sag = this.burstLeft > 0 ? 0.35 : this.slack() > 0 ? 0.7 + this.slack() * 0.22 : 0.25;
    for (let i = 0; i < 17; i++) {
      const t = i / 16;
      this.ropePos[i * 3] = hx + (ANCHOR_X - hx) * t;
      this.ropePos[i * 3 + 1] = hy + (this.gy + 1.2 - hy) * t - Math.sin(Math.PI * t) * sag;
      this.ropePos[i * 3 + 2] = hz + (CZ - hz) * t;
    }
    this.ropeGeo.attributes.position!.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { if (this.active) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.active) this.stepTug(d);
    const car = this.car;
    if (car && !car.destroyed && dx * dx + dz * dz < 130 * 130) {
      this.marker.set(CX + this.s, this.gy + 1.2, CZ, 0.55 + (this.active ? 0.15 : 0));
      const burst = this.burstLeft > 0;
      if (burst !== this.wasBurst) { this.wasBurst = burst; for (const p of this.peds) { try { if (burst) p.locomote(1.6); else p.locomote(0); } catch { /* clip optional */ } } }
      for (let i = 0; i < this.peds.length; i++) {
        const p = this.peds[i];
        p.object.position.set(ANCHOR_X + 2 - this.s * 0.12, this.gy, CZ - 5 + i * 2);
        p.object.rotation.y = -Math.PI / 2;
        p.object.rotation.x = burst ? -0.3 : -0.05;
        p.update(dt);
      }
    }
    this.updateRope();
    const meterVal = this.burstLeft > 0 ? 0.4 + (this.burstLeft / 3) * 2.6 : this.nextBurst <= 2 ? 1.2 : 0.4;
    if (Math.abs(meterVal - this.lastMeter) > 0.08) {
      this.lastMeter = meterVal;
      this.meter.setTRS(CX, this.gy, CZ + 7, 0.5, meterVal, 0.5);
      this.meter.setColor(this.burstLeft > 0 ? 0xff5544 : 0x3cdc5a);
    }
    if (!this.active && car && !car.destroyed) {
      const pp = this.game.player.position;
      const nearCar = (pp.x - car.position.x) ** 2 + (pp.z - car.position.z) ** 2 < 64;
      if (nearCar) {
        if (this.open()) {
          if (this.game.player.vehicle === car) (this.game as any).interact?.offer({ id: 'rope-tug-start', x: car.position.x, y: this.gy + 1, z: car.position.z, r: 7, priority: 4, vehicleOk: true, label: `Rope tug - ${PAY.petty} dollars entry`, act: () => this.start() });
          else (this.game as any).interact?.offer({ id: 'rope-tug-getin', x: car.position.x, y: this.gy + 1, z: car.position.z, r: 7, priority: 3, label: 'Get in the tug car', act: () => {} });
        } else (this.game as any).interact?.offer({ id: 'rope-tug-closed', x: car.position.x, y: this.gy + 1, z: car.position.z, r: 7, priority: 3, vehicleOk: true, label: 'Rope tug opens 10:00', act: () => this.game.hud.toast('ROPE TUG CLOSED', 'Opens 10:00, closes 20:00') });
      }
      this.setHud(nearCar && this.open() ? 'ROPE TUG - throttle against the crew bursts' : '');
    } else if (this.active) {
      const burst = this.burstLeft > 0;
      this.setHud(`ROPE TUG ${this.count}/5 - ${Math.ceil(this.timeLeft)}s - ${burst ? 'CREW PULLING!' : car && this.game.player.vehicle === car ? 'HOLD THROTTLE' : 'GET IN THE CAR'}`);
      if (car && !car.destroyed && this.game.player.vehicle === car) (this.game as any).interact?.offer({ id: 'rope-tug-quit', x: car.position.x, y: this.gy + 1, z: car.position.z, r: 7, priority: 2, vehicleOk: true, label: 'Give up the tug', act: () => this.stop() });
    }
    if (!this.active) this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.active; }

  debug() { return { active: this.active, visible: this.group.visible, count: this.count, marker: Math.round(this.s), timeLeft: Math.round(this.timeLeft), open: this.open() }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.centre.remove(); this.crewMark.remove(); this.carMark.remove(); this.marker.remove(); this.meter.remove();
    this.ropeGeo.dispose(); this.ropeMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).ropeTugCar;
  }
}
