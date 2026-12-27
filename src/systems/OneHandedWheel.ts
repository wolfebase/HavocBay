import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 164, CZ = 123;
const START = { x: CX, z: CZ - 4 }; // drive-through start, stays on the road
const GATE = { x: 153, z: 110 }; // posts / beam / board on the west pavement, facing the street
const RUN_S = 180, OPEN_H = 11, CLOSE_H = 19, NEAR = 300;
const TAP_YAW = 0.32, TAP_HOLD = 0.6, OVER_YAW = 1.15, REACH_R = 8.5, CORNER_R = 16, CONE_R = 1.7;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

const CORNERS = [
  { x: 164, z: 164, sx: 1, sz: 1 },
  { x: 328, z: 164, sx: 1, sz: -1 },
  { x: 328, z: 82, sx: -1, sz: -1 },
  { x: 164, z: 82, sx: -1, sz: 1 },
  { x: 82, z: 82, sx: -1, sz: 1 },
];
const CONES: { x: number; z: number }[] = [];
for (const cn of CORNERS) {
  CONES.push({ x: cn.x + cn.sx * 8, z: cn.z + cn.sz * 8 });
  CONES.push({ x: cn.x + cn.sx * 13, z: cn.z + cn.sz * 5 });
  CONES.push({ x: cn.x + cn.sx * 5, z: cn.z + cn.sz * 13 });
}
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export class OneHandedWheel implements System {
  static anchor = { x: GATE.x, z: GATE.z, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private ringBatch!: InstBatch;
  private coneBatch!: InstBatch;
  private stageRing!: InstHandle;
  private stageBeam!: InstHandle;
  private wheelMat = mats.unique({ color: 0x222222, roughness: 0.4, metalness: 0.5, emissive: 0xffd23f, emissiveIntensity: 0.4 });
  private wheel: THREE.Mesh;
  private hubGlow: THREE.Mesh | null = null;
  private hubGlowMat = mats.uniqueBasic({ color: 0xffc27a, transparent: true, opacity: 0.85 });
  private sculpture: THREE.Group | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: GATE.x, z: GATE.z, color: '#ffd23f', size: 10 };
  private active = false;
  private timeLeft = 0;
  private cornerIdx = 0;
  private clean = 0;
  private kerb = false;
  private overRot = false;
  private inCorner = false;
  private entryYaw = 0;
  private cornerYaw = 0;
  private coneCool: number[] = CONES.map(() => 0);
  private locked = false;
  private tapYaw: number | null = null;
  private tapDir = 0;
  private tapHold = 0;
  private releaseT = 0;
  private lockedHoldT = 0;
  private overPenaltyDone = false;
  private lockAcc = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).oneHandedWheel = this;
    this.group.name = 'one-handed-wheel';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.wheel = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.07, 8, 24), this.wheelMat);
    this.wheel.visible = false;
    this.wheel.castShadow = false;
    this.group.add(this.wheel);
    this.ringBatch = inst.batch('ring', CORNERS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3) });
    this.coneBatch = inst.batch(prop('coneUnit'), CONES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.75, 0.35) });
    this.stageRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3.2, color: 0xffd23f, owner: this.group, visible: false });
    this.stageBeam = inst.add('beam', { x: START.x, y: 0, z: START.z, sy: 20, color: 0xffd23f, owner: this.group, visible: false }); // no light column over the street
    this.refreshStatic();
    this.stageRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'onewheel', name: 'ONE WHEEL', glyph: 'W', bg: '#2c5f8a',
        rows: () => [{ t: 'One-Handed Wheel', s: this.active ? `Corner ${this.cornerIdx + 1}/5 - ${Math.ceil(this.timeLeft)}s - clean ${this.clean} - wheel ${this.locked ? 'LOCKED' : 'free'}` : `11:00-19:00, tap steer, 5 corners, finish ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : `Clean corner ${PAY.job} dollars, all 5 ${PAY.gig} dollars`, act: () => this.start() }],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ni(g: THREE.BufferGeometry) { return g.index ? g.toNonIndexed() : g; }
  private mergeInto(parent: THREE.Object3D, parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    parent.add(m);
  }
  // Giant steering wheel on a slate column at (153,110), facing the x=164 road.
  private build() {
    const s = new THREE.Group(); s.name = 'giant-wheel'; s.position.set(GATE.x, 0, GATE.z);
    const slate: THREE.BufferGeometry[] = [], brass: THREE.BufferGeometry[] = [], walnut: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, rz = 0) => {
      const g = this.ni(new THREE.BoxGeometry(w, h, d)); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); list.push(g);
    };
    box(slate, 0.55, 1.05, 0.55, 0, 0.52, 0); box(slate, 0.8, 0.12, 0.8, 0, 0.06, 0);
    box(slate, 0.18, 0.55, 0.18, 0.28, 1.3, 0, -0.35); // strut up to the hub
    this.mergeInto(s, slate, mats.std({ color: 0x4a525c, roughness: 0.85 }));
    box(brass, 0.06, 0.42, 0.6, 0.32, 1.2, 0); // name plate at 1.2 m, facing the road
    box(brass, 0.12, 0.1, 0.34, 0.32, 1.42, 0);
    this.mergeInto(s, brass, mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.9 }));
    const wheel = new THREE.Group(); wheel.position.set(0.12, 1.75, 0); s.add(wheel); this.sculpture = wheel;
    const rim = this.ni(new THREE.TorusGeometry(1.2, 0.09, 10, 32)); rim.rotateY(Math.PI / 2); walnut.push(rim);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const r = this.ni(new THREE.SphereGeometry(0.045, 8, 6)); r.translate(0, Math.cos(a) * 1.2, Math.sin(a) * 1.2); brass.push(r);
    }
    this.mergeInto(wheel, walnut, mats.std({ color: 0x6b4a33, roughness: 0.55 }));
    this.mergeInto(wheel, brass, mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.95 }));
    // three chrome spokes in the Y-Z plane + cream horn button
    const chrome: THREE.BufferGeometry[] = [], cream: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const sp = this.ni(new THREE.CylinderGeometry(0.05, 0.05, 1.2, 8));
      sp.rotateX(a); sp.translate(0, Math.cos(a) * 0.6, Math.sin(a) * 0.6); chrome.push(sp);
    }
    const hub = this.ni(new THREE.CylinderGeometry(0.22, 0.22, 0.16, 16)); hub.rotateZ(Math.PI / 2); chrome.push(hub);
    const btn = this.ni(new THREE.CylinderGeometry(0.15, 0.15, 0.08, 16)); btn.rotateZ(Math.PI / 2); btn.translate(0.12, 0, 0); cream.push(btn);
    this.mergeInto(wheel, chrome, mats.look('chrome'));
    this.mergeInto(wheel, cream, mats.std({ color: 0xefe4cc, roughness: 0.6 }));
    this.hubGlow = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 20).rotateZ(Math.PI / 2), this.hubGlowMat);
    this.hubGlow.position.set(0.11, 0, 0); this.hubGlow.visible = false; this.hubGlow.castShadow = false;
    wheel.add(this.hubGlow);
    this.group.add(s);
  }

  private openHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private refreshStatic() {
    for (let i = 0; i < CORNERS.length; i++) {
      _m.makeTranslation(CORNERS[i].x, 0.07, CORNERS[i].z);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _c.setHex(i < this.cornerIdx ? 0x3cdc5a : i === this.cornerIdx && this.active ? 0xffd23f : 0x8a8f96));
    }
    this.ringBatch.visible = this.active;
    for (let i = 0; i < CONES.length; i++) {
      _m.makeTranslation(CONES[i].x, 0, CONES[i].z);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.setHex(0xff5a2a));
    }
    this.coneBatch.visible = this.active;
    this.stageRing.setVisible(this.active);
    this.stageBeam.setVisible(false);
  }

  private ensureCar(): Vehicle | null {
    if (this.car && !this.car.destroyed) return this.car;
    this.car = null;
    try {
      if (typeof (this.game as any).spawnVehicle === 'function') {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(START.x, 0.9, START.z), 0, 0x2a6fd8);
      }
    } catch { this.car = null; }
    if (this.car) { this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0; }
    if (!this.car && !this.fallbackCar) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 4.2), mats.std({ color: 0x2a6fd8, roughness: 0.4, metalness: 0.5 }));
      body.position.y = 0.7; body.castShadow = false;
      g.add(body);
      g.position.set(START.x, 0, START.z);
      this.group.add(g);
      this.fallbackCar = g;
    }
    return this.car;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('ONE WHEEL CLOSED', 'Open 11:00-19:00'); return; }
    const car = this.ensureCar();
    if (!car && !this.fallbackCar) { this.game.hud.toast('NO CAR', 'The run car is unavailable'); return; }
    this.active = true; this.timeLeft = RUN_S; this.cornerIdx = 0;
    this.clean = 0; this.kerb = false; this.overRot = false; this.inCorner = false;
    this.locked = false; this.tapYaw = null; this.releaseT = 0; this.lockedHoldT = 0; this.overPenaltyDone = false;
    this.coneCool = CONES.map(() => 0);
    this.refreshStatic();
    this.game.bus.emit('mission', { kind: 'start', id: 'one-handed-wheel', text: 'One-Handed Wheel - 5 corners, tap the steer' });
    this.game.hud.toast('ONE-HANDED WHEEL', `Get in the blue car - tap steer, let the wheel unlock, bank clean corners`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(START.x, 1, START.z) });
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.locked = false; this.tapYaw = null;
    this.wheel.visible = false;
    if (ok) this.wins++;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'one-handed-wheel', text: ok ? 'One-handed wheel complete' : 'One-handed wheel over' });
    this.refreshStatic();
    this.setHud('');
  }

  private fail(reason: string) {
    this.game.hud.toast('RUN OVER', reason);
    this.stop(false);
  }

  private endRun() {
    if (this.clean >= CORNERS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'one-handed wheel all clean' });
      this.game.hud.toast('GIG BANKED!', `All 5 clean - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('RUN DONE', `${this.clean}/5 clean - gig needs all 5`);
    }
    this.stop(true);
  }

  private penalty10(reason: string) {
    this.timeLeft -= 10;
    this.game.hud.toast('OVER-ROTATION', `${reason} -10 seconds`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    if (this.timeLeft <= 0) this.fail('Over-rotation ate the clock');
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const car = this.game.player.vehicle;
    if (!car || car !== this.car) return;
    const raw = this.game.input.axis('KeyA', 'KeyD');
    if (this.locked) {
      car.input.steer = 0;
      if (raw === 0) { this.releaseT += dt; this.lockedHoldT = 0; } else { this.releaseT = 0; this.lockedHoldT += dt; }
      if (this.releaseT > 0.15 && Math.abs(car.steerSmoothed) < 0.09) {
        this.locked = false; this.tapYaw = null; this.releaseT = 0;
        this.wheelMat.emissive.setHex(0xffd23f);
      }
      return;
    }
    if (raw === 0) { this.tapYaw = null; return; }
    if (this.tapYaw === null || Math.sign(raw) !== this.tapDir) {
      this.tapYaw = car.yaw; this.tapDir = Math.sign(raw); this.tapHold = 0;
    }
    this.tapHold += dt;
    if (Math.abs(angDiff(car.yaw, this.tapYaw)) > TAP_YAW || this.tapHold > TAP_HOLD) {
      this.locked = true; this.releaseT = 0; this.lockedHoldT = 0;
      car.input.steer = 0;
      this.wheelMat.emissive.setHex(0xff4444);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.sculpture) {
      this.sculpture.rotation.x = Math.sin(this.game.time * 0.5) * 0.42;
      const night = this.game.gfx.timeOfDay < 6.5 || this.game.gfx.timeOfDay >= 18.5;
      if (this.hubGlow) this.hubGlow.visible = night;
    }
    if (!this.active) {
      this.stageRing.setColor(this.openHours() ? 0xffd23f : 0x666666);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.openHours() && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'one-handed-wheel-start', x: START.x, y: 1, z: START.z, r: 5, priority: 3, vehicleOk: true,
          label: `Start one-handed wheel - tap steer, 5 corners, finish ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud((p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 900 ? `ONE-HANDED WHEEL - 11:00-19:00 - tap steer, clean corner ${PAY.job} dollars` : '');
      return;
    }
    const car = this.car;
    const px = car && !car.destroyed ? car.position.x : this.game.player.position.x;
    const pz = car && !car.destroyed ? car.position.z : this.game.player.position.z;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail(`Time up - ${this.cornerIdx}/5 corners`); return; }
    this.blip.x = CORNERS[this.cornerIdx].x; this.blip.z = CORNERS[this.cornerIdx].z;
    this.game.frameBlips.push(this.blip);
    this.lockAcc += d;
    if (this.lockAcc >= 1) {
      this.lockAcc = 0;
      if (this.locked && this.lockedHoldT > 1.1 && !this.overPenaltyDone) {
        this.overPenaltyDone = true; this.overRot = true;
        this.penalty10('Held the locked wheel'); if (!this.active) return;
      }
    }
    const target = CORNERS[this.cornerIdx];
    const dx = px - target.x, dz = pz - target.z, dist2 = dx * dx + dz * dz;
    if (!this.inCorner && dist2 < CORNER_R * CORNER_R) {
      this.inCorner = true;
      if (car && !car.destroyed) { this.entryYaw = car.yaw; this.cornerYaw = 0; }
    }
    if (this.inCorner && car && !car.destroyed) {
      const dy = angDiff(car.yaw, this.entryYaw);
      if (Math.abs(dy) > OVER_YAW && !this.overRot) {
        this.overRot = true;
        this.penalty10('Turned too far into the corner'); if (!this.active) return;
      }
    }
    if (dist2 < REACH_R * REACH_R) {
      const cleanCorner = !this.kerb && !this.overRot && !this.locked;
      if (cleanCorner) {
        this.clean++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'one-handed wheel clean corner' });
        this.game.hud.toast(`CORNER ${this.cornerIdx + 1}/5 CLEAN`, `+${PAY.job} dollars - wheel unlocked, kerb untouched`);
        (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.4, position: _v.set(px, 1, pz) });
      } else {
        this.game.hud.toast(`CORNER ${this.cornerIdx + 1}/5`, this.locked ? 'Wheel still locked on exit' : this.overRot ? 'Over-rotated' : 'Kerb touched');
      }
      this.cornerIdx++; this.kerb = false; this.overRot = false; this.inCorner = false; this.overPenaltyDone = false;
      this.refreshStatic();
      if (this.cornerIdx >= CORNERS.length) { this.endRun(); return; }
    }
    for (let i = 0; i < CONES.length; i++) {
      if (this.coneCool[i] > 0) this.coneCool[i] -= d;
      if (this.coneCool[i] <= 0 && (px - CONES[i].x) ** 2 + (pz - CONES[i].z) ** 2 < CONE_R * CONE_R) {
        this.coneCool[i] = 2.5; this.kerb = true;
        this.game.hud.toast('KERB!', 'Cone down - this corner is not clean');
        (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35, position: _v.set(px, 1, pz) });
      }
    }
    if (car && !car.destroyed && this.game.player.vehicle === car) {
      this.wheel.visible = true;
      this.wheel.position.set(px, car.position.y + 1.9, pz);
      this.wheel.rotation.set(Math.PI / 2.4, 0, -car.steerSmoothed * 2.2 + (this.locked ? 0.35 : 0));
    } else this.wheel.visible = false;
    this.setHud(`WHEEL ${this.locked ? 'LOCKED - let go and straighten' : 'FREE - tap, do not hold'} - corner ${this.cornerIdx + 1}/5 - ${Math.ceil(this.timeLeft)}s - clean ${this.clean}/5`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, corner: this.cornerIdx, clean: this.clean, locked: this.locked, timeLeft: Math.ceil(this.timeLeft), wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car); } catch { /* gone */ }
    this.car = null;
    if (this.fallbackCar) { this.group.remove(this.fallbackCar); this.fallbackCar.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.fallbackCar = null; }
    this.ringBatch?.dispose(); this.coneBatch?.dispose();
    this.stageRing?.remove(); this.stageBeam?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.hubGlow) this.hubGlow.geometry.dispose();
    this.wheel.geometry.dispose();
    this.wheelMat.dispose(); this.hubGlowMat.dispose();
    delete (this.game as any).oneHandedWheel;
  }
}
