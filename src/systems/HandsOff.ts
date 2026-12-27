import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const START = { x: 205, z: 82 };
const OPEN_H = 11, CLOSE_H = 19;
const RUN_TIME = 240;
const CRUISE = 16;
const GATE_R = 3;
const HOLD_S = 1;
const NEAR = 300;

// Road rectangle: start on z=82, west, south, east, north, back west. Gates sit mid-side.
const PATH: { x: number; z: number }[] = [
  { x: 205, z: 82 },
  { x: 123, z: 82 },
  { x: 82, z: 82 },
  { x: 82, z: 164 },
  { x: 82, z: 246 },
  { x: 164, z: 246 },
  { x: 246, z: 246 },
  { x: 246, z: 164 },
  { x: 246, z: 82 },
  { x: 205, z: 82 },
];
const GATE_IDX = [1, 3, 5, 7]; // PATH indices that are brake gates

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Gate { x: number; z: number; s: number; state: 'wait' | 'next' | 'done' | 'missed' }

export class HandsOff implements System {
  static anchor = { x: START.x, z: START.z, r: 140 };
  private group = new THREE.Group();
  private arches: THREE.Object3D[] = [];
  private gates: Gate[] = [];
  private segLen: number[] = [];
  private cum: number[] = [];
  private totalLen = 0;
  private rings: InstHandle[] = [];
  private cones!: InstBatch;
  private blip: Blip = { x: START.x, z: START.z, color: '#ff5a3c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private active = false;
  private car: Vehicle | null = null;
  private fakeCar: THREE.Group | null = null;
  private fakeS = 0;
  private fakeSpeed = 0;
  private brakeHeld = false;
  private left = RUN_TIME;
  private nextGate = 0;
  private holdT = 0;
  private tickAcc = 0;
  private disposed = false;
  private prevH = -1;

  constructor(private game: Game) {
    (game as any).handsOff = this;
    this.group.name = 'hands-off';
    this.game.gfx.scene.add(this.group);
    this.buildPath();
    this.buildScenery();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildPath() {
    for (let i = 0; i < PATH.length - 1; i++) {
      const l = Math.hypot(PATH[i + 1].x - PATH[i].x, PATH[i + 1].z - PATH[i].z);
      this.segLen.push(l);
      this.cum.push(this.totalLen);
      this.totalLen += l;
    }
    this.cum.push(this.totalLen);
    for (const gi of GATE_IDX) this.gates.push({ x: PATH[gi].x, z: PATH[gi].z, s: this.cum[gi], state: 'wait' });
  }

  private buildScenery() {
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      const alongX = PATH[GATE_IDX[i] + 1].x !== PATH[GATE_IDX[i]].x;
      const arch = props.add(this.group, 'gantry', { x: g.x, z: g.z, rotY: alongX ? Math.PI / 2 : 0, text: `BRAKE ${i + 1}`, color: 0xff5a3c });
      arch.userData.noBatch = true; arch.visible = this.active; this.arches.push(arch);
      if (alongX) props.add(this.group, 'neon', { x: g.x, y: 4.2, z: g.z - 12, text: 'BRAKE', color: 0xff5a3c });
      else props.add(this.group, 'neon', { x: g.x + 12, y: 4.2, z: g.z, rotY: -Math.PI / 2, text: 'BRAKE', color: 0xff5a3c });
      this.rings.push(inst.add('ring', { x: g.x, y: 0.05, z: g.z, scale: GATE_R, color: 0xffd23f, owner: this.group }));
    }
    this.cones = inst.batch(prop('coneUnit'), 32, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.7, 0.4) });
    // Every cone sits on the pavement: 12 m off its gate road's centre line
    // and 11 to 13.5 m along that road from the gate (so also clear of the
    // crossing z = 164 / x = 164 lanes). The skipped centre offset leaves a
    // 22 m gap to walk through; cones never sit in a driving lane.
    const OFFS: (number | null)[] = [-13.5, -11, null, 11, 13.5];
    let ci = 0;
    for (let gi = 0; gi < this.gates.length; gi++) {
      const g = this.gates[gi]!;
      const alongX = PATH[GATE_IDX[gi]! + 1]!.x !== PATH[GATE_IDX[gi]!]!.x;
      for (let k = -2; k <= 2; k++) {
        const off = OFFS[k + 2];
        if (off === null) continue;
        for (const side of [-1, 1]) {
          const x = alongX ? g.x + off : g.x + side * 12;
          const z = alongX ? g.z + side * 12 : g.z + off;
          _m.makeTranslation(x, 0, z);
          this.cones.setMatrixAt(ci++, _m);
        }
      }
    }
    props.add(this.group, 'neon', { x: START.x, y: 4.2, z: START.z - 12, text: 'HANDS OFF', color: 0xff5a3c }); // 12 m off the z=82 road centre
    props.add(this.group, 'stall', { x: START.x, z: START.z - 26, text: 'HANDS OFF', color: 0xff5a3c }); // sidewalk, north of the z=82 road
    props.add(this.group, 'lamp', { x: START.x - 8, z: START.z - 25 });
    props.add(this.group, 'floodlight', { x: START.x + 8, z: START.z - 25 });
    props.add(this.group, 'crates', { x: START.x + 12, z: START.z - 25 });
  }

  private pointAt(s: number, out: { x: number; z: number }): { x: number; z: number } {
    let ss = ((s % this.totalLen) + this.totalLen) % this.totalLen;
    let i = 0;
    while (i < this.segLen.length - 1 && this.cum[i + 1] < ss) i++;
    const t = this.segLen[i] > 0 ? (ss - this.cum[i]) / this.segLen[i] : 0;
    out.x = PATH[i].x + (PATH[i + 1].x - PATH[i].x) * t;
    out.z = PATH[i].z + (PATH[i + 1].z - PATH[i].z) * t;
    return out;
  }

  private progressOf(x: number, z: number): number {
    let best = 1e9, bestS = 0;
    for (let i = 0; i < PATH.length - 1; i++) {
      const ax = PATH[i].x, az = PATH[i].z, dx = PATH[i + 1].x - ax, dz = PATH[i + 1].z - az;
      const len2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
      const px = ax + dx * t, pz = az + dz * t;
      const d = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d < best) { best = d; bestS = this.cum[i] + Math.sqrt(len2) * t; }
    }
    return bestS;
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  private syncArches() { for (const a of this.arches) a.visible = this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      gatesDone: this.gates.filter((g) => g.state === 'done').length,
      timeLeft: Math.max(0, Math.ceil(this.left)),
      brakeHeld: this.brakeHeld,
    };
  }

  start() {
    if (this.active) return;
    this.clearCar();
    for (const g of this.gates) g.state = 'wait';
    this.nextGate = 0;
    this.left = RUN_TIME;
    this.holdT = 0;
    this.brakeHeld = false;
    this.fakeS = 0;
    this.fakeSpeed = 0;
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
      try {
        this.car = spawn.call(this.game, kind, new THREE.Vector3(START.x, 0.9, START.z), -Math.PI / 2, 0xff5a3c);
        (this.game as any).traffic?.release?.(this.car);
        if (this.game.player.vehicle && this.game.player.vehicle !== this.car) this.game.player.exit();
        this.game.player.enter(this.car);
        this.game.bus.emit('playerEnterVehicle', { vehicle: this.car });
      } catch { this.car = null; }
    }
    if (!this.car) this.buildFakeCar();
    this.gates[0].state = 'next';
    this.rings[0]?.setColor(0xff5a3c);
    this.active = true;
    this.syncArches();
    this.game.bus.emit('mission', { kind: 'start', id: 'hands-off', text: 'Hands Off - brake at all 4 gates' });
    this.game.hud.toast('HANDS OFF', 'The wheel drives itself - tap BRAKE at each gate');
  }

  private buildFakeCar() {
    if (this.fakeCar) return;
    const g = new THREE.Group();
    g.name = 'hands-off-fake-car';
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color: 0xff5a3c, roughness: 0.4, metalness: 0.4 }));
    body.position.y = 0.55; g.add(body);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2), mats.std({ color: 0x222830, roughness: 0.2, metalness: 0.6 }));
    cabin.position.set(0, 1.05, -0.2); g.add(cabin);
    g.position.set(START.x, 0, START.z);
    g.rotation.y = -Math.PI / 2;
    this.group.add(g);
    this.fakeCar = g;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.syncArches();
    this.brakeHeld = false;
    this.holdT = 0;
    this.clearCar();
    this.setHud('');
    for (const g of this.gates) if (g.state === 'next') g.state = 'wait';
  }

  private clearCar() {
    if (this.car && !this.car.destroyed) {
      if (this.game.player.vehicle === this.car) { try { this.game.player.exit(); } catch { /* already out */ } }
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fakeCar) { this.group.remove(this.fakeCar); this.fakeCar = null; }
  }

  private endRun(ok: boolean) {
    const done = this.gates.filter((g) => g.state === 'done').length;
    this.active = false;
    this.syncArches();
    this.brakeHeld = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hands off gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hands-off' });
      this.game.hud.toast('HANDS OFF - GIG BANKED', `4 gates - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hands-off' });
      this.game.hud.toast('RUN OVER', `${done} of 4 gates banked`);
    }
    this.clearCar();
    this.setHud('');
  }

  fixedUpdate(dt: number) {
    if (!this.active) return;
    if (this.car) {
      if (this.game.player.vehicle !== this.car) { this.stop(); return; }
      const v = this.car;
      if (v.destroyed || v.health <= 0) { this.stop(); return; }
      const f = v.forward(_v);
      const look = { x: 0, z: 0 };
      this.pointAt(this.progressOf(v.position.x, v.position.z) + 8 + Math.abs(v.speed) * 0.6, look);
      const dx = look.x - v.position.x, dz = look.z - v.position.z;
      const fl = Math.hypot(f.x, f.z) || 1;
      const ang = Math.atan2((f.z / fl) * dx - (f.x / fl) * dz, (f.x / fl) * dx + (f.z / fl) * dz);
      if (this.brakeHeld) {
        v.input.throttle = Math.abs(v.speed) > 1.5 ? -1 : 0;
        v.input.steer = 0;
        v.input.handbrake = true;
      } else {
        v.input.throttle = Math.abs(ang) > 0.6 ? 0.55 : Math.abs(ang) > 0.3 ? 0.8 : 1;
        v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
        v.input.handbrake = false;
      }
    } else if (this.fakeCar) {
      if (this.brakeHeld) this.fakeSpeed = Math.max(0, this.fakeSpeed - 12 * dt);
      else {
        const target = this.fakeSpeed < 4 ? 8 : 16;
        this.fakeSpeed = Math.min(target, this.fakeSpeed + 7 * dt);
      }
      this.fakeS += this.fakeSpeed * dt;
      const cur = { x: 0, z: 0 }, look = { x: 0, z: 0 };
      const p = this.pointAt(this.fakeS, cur);
      const ahead = this.pointAt(this.fakeS + 1, look);
      this.fakeCar.position.set(p.x, 0, p.z);
      this.fakeCar.rotation.y = Math.atan2(ahead.x - p.x, ahead.z - p.z);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - START.x, dz = cam.z - START.z;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const h = this.game.gfx.timeOfDay;
    if (this.prevH < 0) this.prevH = h;
    this.prevH = h;

    if (!this.active) {
      this.setHud('');
      if (this.hoursOpen()) {
        this.blip.x = START.x; this.blip.z = START.z;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 36) {
          const inter = (this.game as any).interact;
          inter?.offer({
            id: 'hands-off-start', x: START.x, y: 1, z: START.z, r: 6, priority: 3,
            label: `Hands Off - brake only, 4 gates - ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
      }
      return;
    }

    // Running: blip the next gate, brake offer, gate logic.
    const gate = this.gates[this.nextGate];
    if (gate) {
      this.blip.x = gate.x; this.blip.z = gate.z;
      this.game.frameBlips.push(this.blip);
    }
    const px = this.car ? this.car.position.x : this.fakeCar ? this.fakeCar.position.x : 0;
    const pz = this.car ? this.car.position.z : this.fakeCar ? this.fakeCar.position.z : 0;
    const speed = this.car ? Math.abs(this.car.speed) : this.fakeSpeed;
    const inter = (this.game as any).interact;
    if (inter && gate) {
      inter.offer({
        id: 'hands-off-brake', x: px, y: 1, z: pz, r: 30, priority: 8, vehicleOk: true,
        label: this.brakeHeld ? 'BRAKE HELD - tap to release' : `BRAKE - hold in the gate, ${GATE_R} m zone`,
        act: () => { this.brakeHeld = !this.brakeHeld; },
      });
    }

    this.left -= dt;
    if (this.left <= 0) { this.endRun(false); return; }

    // Gate hold / miss (hold tracked per frame, miss + HUD time on the 1 Hz tick).
    if (gate) {
      const dist = Math.hypot(px - gate.x, pz - gate.z);
      if (dist <= GATE_R && speed < 1.2) {
        this.holdT += dt;
        if (this.holdT >= HOLD_S) {
          gate.state = 'done';
          this.rings[this.nextGate]?.setColor(0x3cdc5a);
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'hands off gate' });
          this.game.hud.toast(`GATE ${this.nextGate + 1} BANKED`, `+${PAY.job} dollars`);
          this.nextGate++;
          this.holdT = 0;
          if (this.nextGate < this.gates.length) {
            this.gates[this.nextGate].state = 'next';
            this.rings[this.nextGate]?.setColor(0xff5a3c);
          } else this.endRun(true);
          return;
        }
      } else this.holdT = 0;

      const s = this.car ? this.progressOf(px, pz) : this.fakeS;
      if (s > gate.s + GATE_R + 0.5 && gate.state === 'next') {
        gate.state = 'missed';
        this.rings[this.nextGate]?.setColor(0x888888);
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast(`GATE ${this.nextGate + 1} MISSED`, '10 seconds lost - keep going');
        this.nextGate++;
        this.holdT = 0;
        if (this.nextGate < this.gates.length) {
          this.gates[this.nextGate].state = 'next';
          this.rings[this.nextGate]?.setColor(0xff5a3c);
        } else this.endRun(false);
        return;
      }
    }

    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      const done = this.gates.filter((g) => g.state === 'done').length;
      const gd = gate ? Math.round(Math.hypot(px - gate.x, pz - gate.z)) : 0;
      this.setHud(`HANDS OFF ${done}/4 - ${Math.ceil(this.left)}s - next gate ${gd} m - ${this.brakeHeld ? 'BRAKE HELD' : 'BRAKE'}`);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const r of this.rings) r.remove();
    this.cones?.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).handsOff;
  }
}
