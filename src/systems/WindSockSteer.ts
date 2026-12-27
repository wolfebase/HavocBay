// clearing: 60
/**
 * S2597 - Wind Sock Steer: read the wind, then drive it.
 * The wind steers - sock cones point downwind and the buggy is pushed sideways
 * by gusts, so you read the socks and counter-steer instead of aiming straight.
 * Flat level plot at (2220, -250), ground y 66.8, open 10:00-18:00.
 * Entry PAY.petty, 4 minutes: thread 4 sock gates in order. All 4 pays PAY.job,
 * all 4 with no gust spin pays PAY.score; a gust spin costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 2220, CZ = -250, GY = 66.8, NEAR = 300, RUN_TIME = 240;
const START = { x: -20, z: 28 };
const GATES = [
  { x: -16, z: 6 },
  { x: 16, z: -6 },
  { x: -16, z: -20 },
  { x: 16, z: -32 },
];
const SOCKS = [
  { x: -30, z: 14 }, { x: -6, z: 14 }, { x: 30, z: 14 },
  { x: -30, z: -14 }, { x: 30, z: -14 }, { x: 6, z: -40 },
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _force = { x: 0, y: 0, z: 0 };
const _pt = { x: 0, y: 0, z: 0 };

export class WindSockSteer implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private poles!: InstBatch;
  private socks!: InstBatch;
  private gateHoops: InstHandle[] = [];
  private gateRings: InstHandle[] = [];
  private startRing!: InstHandle;
  private padMesh: THREE.Mesh | null = null;
  private buggy: Vehicle | null = null;
  private disposed = false;
  private running = false;
  private gateIdx = 0;
  private spins = 0;
  private timeLeft = 0;
  private windX = 2; private windZ = 1; private windSpeed = 2.2;
  private prevWindX = 2; private prevWindZ = 1; private prevSpeed = 2.2;
  private gustT = 0; private gustSpinCharged = false;
  private windAcc = 0; private sockAcc = 0;
  private dispAng = 0; private lastSockAng = 999;
  private spinCool = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9d3f', size: 9 };

  constructor(private game: Game) {
    (game as any).windSockSteer = this;
    this.group.name = 'wind-sock-steer';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.poles = inst.batch('pole', SOCKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.07, 3.4, 0.07), color: 0xb8bcc4 });
    this.socks = inst.batch('cone', SOCKS.length, { owner: this.group, color: 0xff7a2a });
    for (let i = 0; i < SOCKS.length; i++) this.paintPole(i);
    for (let i = 0; i < GATES.length; i++) {
      const g = GATES[i];
      this.gateHoops.push(inst.add('hoop', { x: CX + g.x, y: GY + 2.2, z: CZ + g.z, scale: 3.2, color: 0x8a8f96, owner: this.group }));
      this.gateRings.push(inst.add('ring', { x: CX + g.x, y: GY + 0.06, z: CZ + g.z, scale: 3.2, color: 0x8a8f96, owner: this.group }));
    }
    this.startRing = inst.add('ring', { x: CX + START.x, y: GY + 0.06, z: CZ + START.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.spawnBuggy();
    this.dispAng = Math.atan2(this.windX, this.windZ);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'windsock', name: 'WIND SOCK STEER', glyph: 'W', bg: '#c2621b',
        rows: () => [
          { t: 'Wind Sock Steer', s: this.running ? `${this.gateIdx}/4 gates - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 10:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
          { t: 'Start a run', s: `4 gates pays ${PAY.job} dollars, no spin pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.running; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const pad = (x: number, z: number, w: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, 0.12, d).toNonIndexed(); g.translate(x, 0.06, z); parts.push(g);
      void hex;
    };
    pad(START.x, START.z, 9, 9, 0x8a8f96);
    pad(-16, -6, 74, 14, 0xa8a29a); // course ribbon down the middle (flat, no collider)
    pad(16, -6, 14, 74, 0xa8a29a);
    for (const g of GATES) pad(g.x, g.z, 8, 8, 0x8a8f96);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.padMesh = new THREE.Mesh(geo, mats.std({ color: 0xa89a7c, roughness: 0.95 }));
      this.padMesh.castShadow = false; this.padMesh.receiveShadow = true;
      this.padMesh.matrixAutoUpdate = false; this.padMesh.updateMatrix();
      this.group.add(this.padMesh);
    }
    props.add(this.group, 'gantry', { x: START.x, z: START.z + 6, rotY: 0, text: 'READ THE WIND' });
    props.add(this.group, 'stall', { x: 30, z: 30, rotY: -0.5, text: 'WIND\nSOCKS', color: 0xff7a2a });
    props.add(this.group, 'lamp', { x: 26, z: 16 });
    props.add(this.group, 'floodlight', { x: 30, z: -38, rotY: -0.6 });
    props.add(this.group, 'crates', { x: 30, z: 14, rotY: 0.4, color: 0xff7a2a });
    props.add(this.group, 'cones', { x: 26, z: -14, rotY: 0.2 });
  }

  private paintPole(i: number) {
    _m.makeTranslation(SOCKS[i].x, 0, SOCKS[i].z);
    this.poles.setMatrixAt(i, _m);
  }

  private spawnBuggy() {
    this.buggy = this.game.spawnVehicle('hatchback-sports', new THREE.Vector3(CX + START.x, GY + 0.9, CZ + START.z), Math.PI, 0xff7a2a);
    this.buggy.input.handbrake = true;
  }

  private resetBuggy() {
    const v = this.buggy; if (!v || v.destroyed) { this.spawnBuggy(); return; }
    if (this.game.player.vehicle === v) { try { this.game.player.exit(); } catch { /* already out */ } }
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    try {
      v.body.setTranslation({ x: CX + START.x, y: GY + 0.9, z: CZ + START.z }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setRotation({ x: 0, y: Math.sin(Math.PI / 2), z: 0, w: Math.cos(Math.PI / 2) }, true);
    } catch { /* body gone: respawn on next start */ }
  }

  private start() {
    if (this.running || this.disposed || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'wind sock steer entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.resetBuggy();
    this.running = true; this.gateIdx = 0; this.spins = 0; this.timeLeft = RUN_TIME;
    this.gustT = 0; this.gustSpinCharged = false; this.spinCool = 0;
    this.prevWindX = this.windX; this.prevWindZ = this.windZ; this.prevSpeed = this.windSpeed;
    this.game.bus.emit('mission', { kind: 'start', id: 'wind-sock-steer', text: 'Thread 4 sock gates - counter-steer the gusts' });
    this.game.hud.toast('WIND SOCK STEER', 'Read the socks - counter-steer the gusts');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  private stop(pay: boolean) {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.setHud('');
    if (this.buggy && !this.buggy.destroyed) this.buggy.input.handbrake = true;
    if (pay) this.game.bus.emit('mission', { kind: 'pass', id: 'wind-sock-steer' });
    this.paintGates();
  }

  private finish() {
    const clean = this.spins === 0;
    const amount = clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount, reason: clean ? 'wind sock steer, no gust spin' : 'wind sock steer' });
    this.game.hud.toast(clean ? 'PERFECT AIR' : 'COURSE CLEAR', `+${amount} dollars - ${this.spins} gust spin${this.spins === 1 ? '' : 's'}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.stop(true);
  }

  private fail(why: string) {
    this.game.bus.emit('mission', { kind: 'fail', id: 'wind-sock-steer', text: why });
    this.game.hud.toast('RUN OVER', why);
    this.stop(false);
  }

  private paintGates() {
    for (let i = 0; i < GATES.length; i++) {
      const done = i < this.gateIdx, next = i === this.gateIdx && this.running;
      const col = done ? 0x3cdc5a : next ? 0xffd23f : 0x8a8f96;
      this.gateHoops[i].setColor(col); this.gateRings[i].setColor(col);
      this.gateHoops[i].setVisible(true); this.gateRings[i].setVisible(true);
    }
  }

  private sampleWind() {
    const w: any = (this.game as any).weather;
    if (w?.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') {
      this.windX = w.wind.x; this.windZ = w.wind.z;
    } else {
      const t = this.game.time;
      const a = t * 0.05, s = 2.2 + 1.4 * Math.sin(t * 0.37) * Math.sin(t * 1.13 + 1.7);
      this.windX = Math.cos(a) * s; this.windZ = Math.sin(a) * s;
    }
    this.windSpeed = Math.hypot(this.windX, this.windZ);
    // Gust: big speed jump or a direction reversal between 1 Hz samples.
    if (this.running && this.windSpeed > 2) {
      const dot = this.prevSpeed > 1.5 ? (this.prevWindX * this.windX + this.prevWindZ * this.windZ) / (this.prevSpeed * this.windSpeed) : 1;
      if (this.windSpeed - this.prevSpeed > 2.2 || dot < -0.3) {
        this.gustT = 3; this.gustSpinCharged = false;
        this.game.hud.toast('GUST!', 'Counter-steer - do not let it spin you');
      }
    }
    this.prevWindX = this.windX; this.prevWindZ = this.windZ; this.prevSpeed = this.windSpeed;
  }

  private paintSocks() {
    const droop = this.windSpeed > 6 ? 0.25 : this.windSpeed > 3 ? 0.55 : 1; // strong wind = sock streams straight
    for (let i = 0; i < SOCKS.length; i++) {
      const s = SOCKS[i];
      _e.set(Math.PI / 2 * (1 - droop * 0.35), this.dispAng, 0, 'YXZ');
      _q.setFromEuler(_e);
      _p.set(s.x + Math.sin(this.dispAng) * 0.9, 3.35, s.z + Math.cos(this.dispAng) * 0.9);
      _s.set(0.45, 1.7, 0.45);
      _m.compose(_p, _q, _s);
      this.socks.setMatrixAt(i, _m);
      this.socks.setColorAt(i, _col.setHex(this.gustT > 0 ? 0xff4040 : 0xff7a2a));
    }
  }

  private pushBuggy(d: number) {
    const v = this.buggy; if (!v || v.destroyed || this.game.player.vehicle !== v) return;
    const strength = this.gustT > 0 ? 1 : this.windSpeed > 4 ? 0.45 : 0.15;
    const f = strength * this.windSpeed * 260 * d;
    if (Math.abs(f) < 0.01) return;
    _force.x = this.windX * f / Math.max(1, this.windSpeed); _force.y = 0; _force.z = this.windZ * f / Math.max(1, this.windSpeed);
    try { v.body.addForce(_force, true); } catch { /* body gone */ }
  }

  private checkSpin() {
    const v = this.buggy; if (!v || v.destroyed || this.game.player.vehicle !== v) return;
    let spin = 0;
    try { spin = Math.abs(v.body.angvel().y); } catch { return; }
    if (spin > 1.4 && Math.abs(v.speed) > 2 && this.spinCool <= 0) {
      this.spinCool = 1.5;
      if (this.gustT > 0 && !this.gustSpinCharged) {
        this.gustSpinCharged = true; this.spins++;
        takeUpTo(this.game, PAY.petty, 'gust spin penalty');
        this.game.hud.toast('GUST SPIN!', `-${PAY.petty} dollars - hold your line next time`);
      } else {
        this.spins++;
        this.game.hud.toast('SPINNED!', 'Counter-steer earlier');
      }
    }
  }

  private checkGates() {
    if (this.gateIdx >= GATES.length) return;
    const v = this.buggy; if (!v || v.destroyed) return;
    const p = v.position;
    const g = GATES[this.gateIdx];
    if ((p.x - (CX + g.x)) ** 2 + (p.z - (CZ + g.z)) ** 2 < 25) {
      this.gateIdx++; this.paintGates();
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'wind-sock-steer', text: `Gate ${this.gateIdx}/4` });
      this.game.hud.toast(`GATE ${this.gateIdx}/4`, this.gateIdx >= GATES.length ? 'Course clear!' : 'Next gate - watch the socks');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX + g.x, GY + 1, CZ + g.z) });
      if (this.gateIdx >= GATES.length) this.finish();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; this.sampleWind(); }
    // Smoothly veer the displayed sock angle toward the real wind (only repaint on change).
    const target = Math.atan2(this.windX, this.windZ);
    let diff = Math.atan2(Math.sin(target - this.dispAng), Math.cos(target - this.dispAng));
    if (Math.abs(diff) > 0.002) {
      this.dispAng += diff * Math.min(1, d * 3);
      this.sockAcc += d;
      if (this.sockAcc >= 0.15) { this.sockAcc = 0; this.paintSocks(); }
    } else if (this.lastSockAng !== this.dispAng) { this.paintSocks(); }
    this.lastSockAng = this.dispAng;
    if (this.gustT > 0) { this.gustT -= d; if (this.gustT <= 0) this.paintSocks(); }
    if (this.spinCool > 0) this.spinCool -= d;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.fail('Time ran out'); return; }
      this.checkGates();
      this.checkSpin();
      const g = GATES[Math.min(this.gateIdx, GATES.length - 1)];
      this.setHud(`GATES ${this.gateIdx}/4 - ${Math.ceil(this.timeLeft)}s - wind ${Math.round(this.windSpeed)} m/s${this.gustT > 0 ? ' - GUST' : ''}`);
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.game.dead && (p.x - (CX + START.x)) ** 2 + (p.z - (CZ + START.z)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'wind-sock-steer', x: CX + START.x, y: GY + 1, z: CZ + START.z, r: 5, priority: 3, vehicleOk: true,
          label: `Start Wind Sock Steer - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
    // Gate hoops: next gate pulses (only while running).
    if (this.running && this.gateIdx < GATES.length) {
      const pulse = 3.2 + Math.sin(this.game.time * 4) * 0.25;
      this.gateHoops[this.gateIdx].setTRS(CX + GATES[this.gateIdx].x, GY + 2.2, CZ + GATES[this.gateIdx].z, pulse, pulse, pulse);
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  fixedUpdate(dt: number) {
    if (this.running) this.pushBuggy(dt);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, gate: this.gateIdx, spins: this.spins, wind: Math.round(this.windSpeed * 10) / 10, gust: this.gustT > 0, open: this.open(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)) };
  }

  dispose() {
    this.disposed = true; this.running = false; this.setHud('');
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) this.game.removeVehicle(this.buggy);
    this.buggy = null;
    this.game.gfx.scene.remove(this.group);
    if (this.padMesh) this.padMesh.geometry.dispose();
    try { this.poles.dispose(); this.socks.dispose(); for (const h of this.gateHoops) h.remove(); for (const h of this.gateRings) h.remove(); this.startRing.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).windSockSteer;
  }
}
