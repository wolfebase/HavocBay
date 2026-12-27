import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Jousting Derby - a duel at speed on a closed lane on the north bank of
// the storm-drain canal at (-44, -260), 48 m along x, clear of the road
// (z = -246) and the channel (z < -272). Show spot: -44,2,-256,15,-44,2,-262.
// The fun is pacing the rival: a lance lands only when the cars are side by side
// (within ~3.4 m laterally, overlapping length) and heading the same way within
// 40 degrees, so you match speed and time the pass instead of ramming head-on.
// 4 passes in 4 minutes; a hit pays PAY.job, 3 hits win; a head-on crash costs 10 s
// banks PAY.gig. A head-on costs 10 s. Hours 12:00-19:00.
const CX = -44, CZ = -260;
const X0 = -68, X1 = -20; // lane ends
const LANE_Z = -260; // rival lane
const PLAYER_Z = -262.5; // suggested pace lane, 2.5 m off the rival
const RUN_S = 240;
const PASS_COUNT = 3; // hits to win
const MAX_PASSES = 8;
const HIT_ANGLE = 0.7; // ~40 degrees
const MAX_HIT_ANGLE = 2.4; // ~140 degrees = head-on

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _delta = new THREE.Vector3();

export class JoustingDerby implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private coneBatch!: InstBatch;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 9 };
  private disposed = false;
  private active = false;
  private hits = 0;
  private crashes = 0;
  private passIdx = 0;
  private timeLeft = RUN_S;
  private hitGate = 0; // angle check at most once per second
  private crashGate = 0;
  private rivalStun = 0;
  private rival: Vehicle | null = null;
  private playerCar: Vehicle | null = null;
  private ownPlayerCar = false;
  private rivalDir = 1; // +1 east, -1 west
  private rivalSpeed = 9;
  private lanceGeos: THREE.BufferGeometry[] = [];
  private lances: THREE.Object3D[] = [];
  private wins = 0;

  constructor(private game: Game) {
    (game as any).joustingDerby = this;
    this.group.name = 'jousting-derby';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 19;
  }

  private build() {
    // Idle front: one muted stall and one lamp only. Everything else is run-only.
    props.add(this.group, 'stall', { x: CX - 7, z: -268, rotY: Math.PI, text: 'LANCES', color: 0x9c5a44 });
    props.add(this.group, 'lamp', { x: CX - 7, z: -267 });
    this.runGroup.visible = false;
    // Run-only dressing on the south bank (z = -268): clear of the road and the channel.
    props.add(this.runGroup, 'sign', { x: X0 + 4, z: -268, rotY: Math.PI, text: 'START', color: 0xb85a4a });
    props.add(this.runGroup, 'sign', { x: X1 - 4, z: -268, rotY: Math.PI, text: 'FINISH', color: 0x5a8a5e });
    props.add(this.runGroup, 'stall', { x: CX + 7, z: -268, rotY: Math.PI, text: 'DUEL BETS', color: 0x6a7a8a });
    props.add(this.runGroup, 'desk', { x: CX, z: -268, rotY: Math.PI, text: 'TICKETS' });
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: -267.5, rotY: Math.PI, text: 'KNOCK HIM OFF', color: 0xcc9a3a });
    props.add(this.runGroup, 'crates', { x: CX - 13, z: -268.5, rotY: 0.3 });
    props.add(this.runGroup, 'tyres', { x: CX + 13, z: -268.5, rotY: -0.2, color: 0x9c4a3a });
    props.add(this.runGroup, 'floodlight', { x: X0 + 4, z: -268, rotY: 0.6 });
    props.add(this.runGroup, 'floodlight', { x: X1 - 4, z: -268, rotY: -0.6 });
    props.add(this.runGroup, 'barrier', { x: X0 + 8, z: -268, rotY: 0.1 });
    props.add(this.runGroup, 'barrier', { x: X1 - 8, z: -268, rotY: -0.1 });
    // One cone batch down both edges of the lane.
    const pts: { x: number; z: number }[] = [];
    for (let x = X0; x <= X1; x += 6) { pts.push({ x, z: -255.5 }); pts.push({ x, z: -267.5 }); }
    this.coneBatch = inst.batch(prop('coneUnit'), pts.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    for (let i = 0; i < pts.length; i++) {
      _m.makeTranslation(pts[i].x, 0, pts[i].z);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.setHex(0xff5a2a));
    }
    this.coneBatch.visible = false; // cone course: only while a run is on
  }

  private kind(prefer: string): string {
    return prefer in VEHICLE_SPECS ? prefer : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') return null;
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      return v ?? null;
    } catch { return null; }
  }

  private attachLance(v: Vehicle, color: number) {
    const g = new THREE.Group();
    const shaftGeo = new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6);
    const tipGeo = new THREE.ConeGeometry(0.14, 0.6, 6);
    this.lanceGeos.push(shaftGeo, tipGeo);
    const shaft = mats.std({ color: 0x8a5a3a, roughness: 0.8 });
    const tip = mats.basic({ color });
    for (const side of [-1, 1]) {
      const arm = new THREE.Mesh(shaftGeo, shaft);
      arm.rotation.z = Math.PI / 2;
      arm.position.set(side * 1.9, 1.05, 1.8);
      const head = new THREE.Mesh(tipGeo, tip);
      head.rotation.z = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      head.position.set(side * 3.4, 1.05, 1.8);
      g.add(arm, head);
    }
    g.userData.noBatch = true;
    v.mesh.add(g);
    this.lances.push(g);
  }

  private detachLances() {
    for (const l of this.lances) l.removeFromParent();
    this.lances.length = 0;
    for (const g of this.lanceGeos) g.dispose();
    this.lanceGeos.length = 0;
  }

  private atLine = false; private lineT = 0;
  private resetRival() {
    this.atLine = true; this.lineT = 0;
    if (!this.rival || this.rival.destroyed) return;
    this.rivalDir = this.passIdx % 2 === 0 ? 1 : -1;
    const x = this.rivalDir > 0 ? X0 : X1;
    const yaw = this.rivalDir > 0 ? Math.PI / 2 : -Math.PI / 2;
    try {
      this.rival.body.setTranslation({ x, y: 0.9, z: LANE_Z }, true);
      this.rival.body.setRotation({ x: 0, y: Math.cos(yaw / 2), z: 0, w: Math.sin(yaw / 2) }, true);
      this.rival.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.rival.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.rival.body.wakeUp();
    } catch { /* body gone: next update treats rival as dead */ }
    this.rival.input.throttle = 0;
    this.rival.input.steer = 0;
    this.rival.input.handbrake = true;
    this.rivalStun = 0.6;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('DERBY CLOSED', 'Open 12:00-19:00'); return; }
    const sv = (this.game as any).spawnVehicle;
    if (typeof sv !== 'function') { this.game.hud.toast('NO CARS', 'The derby needs the car spawner'); return; }
    this.hits = 0; this.crashes = 0; this.passIdx = 0; this.timeLeft = RUN_S;
    this.hitGate = 0; this.crashGate = 0;
    this.rival = this.spawn(this.kind('muscle'), X0, LANE_Z, Math.PI / 2, 0xd8121f);
    if (!this.rival) { this.game.hud.toast('NO RIVAL', 'Could not spawn the rival car'); return; }
    this.rival.driver = 'ai';
    this.rival.input.handbrake = true;
    this.attachLance(this.rival, 0xff3b30);
    // Player car: keep the one they are driving, else spawn a joust car and seat them.
    this.playerCar = this.game.player.vehicle && !this.game.player.vehicle.destroyed ? this.game.player.vehicle : null;
    this.ownPlayerCar = false;
    if (!this.playerCar) {
      this.playerCar = this.spawn(this.kind('sports'), X0, PLAYER_Z, Math.PI / 2, 0x2a6fd8);
      if (!this.playerCar) { this.game.hud.toast('NO CAR', 'Could not spawn a joust car'); this.cleanupCars(); return; }
      this.ownPlayerCar = true;
      try { this.game.player.enter(this.playerCar); this.game.bus.emit('playerEnterVehicle', { vehicle: this.playerCar }); } catch { /* on foot is fine */ }
      this.attachLance(this.playerCar, 0xffd23f);
    } else {
      this.attachLance(this.playerCar, 0xffd23f);
    }
    this.active = true;
    this.runGroup.visible = true;
    this.ring.setVisible(true);
    this.coneBatch.visible = true;
    this.resetRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'jousting-derby', text: 'Jousting Derby - 3 lance hits in 8 passes' });
    this.game.hud.toast('JOUSTING DERBY', `${MAX_PASSES} passes, 3 hits win - drive beside the red car, lance within 40 degrees - finish pays ${PAY.gig} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.ring.setVisible(false);
    this.coneBatch.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'jousting-derby', text: ok ? 'Jousting Derby complete' : 'Jousting Derby over' });
    this.cleanupCars();
    this.setHud('');
  }

  private cleanupCars() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.ownPlayerCar && this.playerCar && !this.playerCar.destroyed) {
      try {
        if (this.game.player.vehicle === this.playerCar) this.game.player.exit();
        this.game.removeVehicle(this.playerCar);
      } catch { /* gone */ }
    }
    this.playerCar = null;
    this.ownPlayerCar = false;
    this.detachLances();
  }

  private finishMatch() {
    const clean = this.crashes === 0;
    if (this.hits >= PASS_COUNT) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'jousting derby gig' });
      this.game.hud.toast('GIG BANKED!', `${clean ? 'A clean run' : 'The rival is beaten'} - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('DERBY OVER', `${this.hits}/3 hits - the rival keeps the trophy`);
    }
    this.stop(this.hits >= PASS_COUNT);
  }

  private scoreHit() {
    this.hits++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'lance hit' });
    this.game.hud.toast(`LANCE HIT ${this.hits}/3`, `+${PAY.job} dollars - knock him off!`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: this.rival?.position });
    // Knock the rival sideways and give the player a breath.
    if (this.rival && !this.rival.destroyed) {
      try {
        this.rival.body.applyImpulse({ x: this.rivalDir * 900, y: 150, z: 1400 }, true);
        this.rival.body.wakeUp();
      } catch { /* body gone */ }
      this.rivalStun = 1.2;
    }
    if (this.hits >= PASS_COUNT) { this.finishMatch(); return; }
    this.passIdx++;
    this.rivalSpeed = 9 + this.passIdx * 1.5;
    this.resetRival();
  }

  private scoreCrash() {
    this.crashes++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.crashGate = 3;
    this.game.hud.toast('HEAD-ON CRASH', '-10 seconds - angle in, do not ram');
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/thud_002.ogg', { volume: 0.6, position: this.rival?.position });
    if (this.rival && !this.rival.destroyed) {
      try { this.rival.body.applyImpulse({ x: -this.rivalDir * 700, y: 100, z: 0 }, true); this.rival.body.wakeUp(); } catch { /* gone */ }
      this.rivalStun = 1.0;
    }
  }

  private driveRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const mine = this.playerCar, far = !!mine && Math.hypot(mine.position.x - this.rival!.position.x, mine.position.z - this.rival!.position.z) > 9;
    if (this.atLine) this.lineT += dt;
    const waits = !!mine && (this.game.player.vehicle !== mine || (this.atLine && far && this.lineT < 15)); // at his line he waits until your car is beside him, 15 s at most
    if (!waits) this.atLine = false;
    if (waits) this.rivalStun = Math.max(this.rivalStun, 0.5);
    if (this.rivalStun > 0) {
      this.rivalStun -= dt;
      r.input.throttle = 0;
      r.input.handbrake = true;
      r.input.steer = 0;
      return;
    }
    r.input.handbrake = false;
    const p = r.position;
    // Steer back toward the lane centre, keep the pass direction.
    const want = Math.atan2(this.rivalDir, 0) + (LANE_Z - p.z) * 0.04;
    const off = want - r.yaw;
    r.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 2.2));
    r.input.throttle = Math.abs(r.speed) < this.rivalSpeed ? 0.85 : 0.25;
    if (p.x < X0 - 6 || p.x > X1 + 6) this.nextPass();
  }

  private nextPass() {
    this.passIdx++;
    if (this.passIdx >= MAX_PASSES) { this.finishMatch(); return; }
    this.rivalSpeed = 9 + this.passIdx * 1.5;
    this.game.hud.toast(`PASS ${this.passIdx + 1}/${MAX_PASSES}`, this.passIdx === 0 ? 'Rival heading east' : 'New pass - pace him again');
    this.resetRival();
  }

  private checkLance() {
    const r = this.rival, pv = this.game.player.vehicle;
    if (!r || r.destroyed || !pv || pv.destroyed || pv === r) return;
    // Proximity first (cheap), angle only when the cars are actually alongside.
    _delta.set(pv.position.x - r.position.x, 0, pv.position.z - r.position.z);
    if (_delta.lengthSq() > 25) return; // > 5 m apart: no lance can reach
    r.forward(_fwd); _right.set(-_fwd.z, 0, _fwd.x);
    const along = _delta.dot(_fwd);
    const lateral = Math.abs(_delta.dot(_right));
    if (Math.abs(along) > 3.2 || lateral < 1.0 || lateral > 3.4) return;
    pv.forward(_right); // reuse: player forward
    const ang = Math.acos(Math.max(-1, Math.min(1, _fwd.dot(_right))));
    if (ang > HIT_ANGLE) return;
    if (Math.abs(pv.speed) < 4 || Math.abs(r.speed) < 3) return;
    this.hitGate = 1; // 1 Hz: no second hit until the next second
    this.scoreHit();
  }

  private checkCrash() {
    const r = this.rival, pv = this.game.player.vehicle;
    if (!r || r.destroyed || !pv || pv.destroyed || pv === r || this.crashGate > 0) return;
    _delta.set(pv.position.x - r.position.x, 0, pv.position.z - r.position.z);
    if (_delta.lengthSq() > 30.25) return;
    r.forward(_fwd); pv.forward(_right);
    const ang = Math.acos(Math.max(-1, Math.min(1, _fwd.dot(_right))));
    if (ang < MAX_HIT_ANGLE) return;
    const closing = Math.abs(pv.speed) + Math.abs(r.speed);
    if (closing < 8) return;
    this.scoreCrash();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.disposed) return;
    if (!this.active) {
      this.setHud(this.openHours() && (dx * dx + dz * dz < 400) ? `JOUSTING DERBY - 3 hits in 8 passes, finish pays ${PAY.gig} dollars` : '');
      const p = this.game.player.position;
      if (this.openHours() && !this.game.dead &&
          (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'jousting-derby-start', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: `Start Jousting Derby - 3 hits in 8 passes, finish pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    const sit = this.game.player.vehicle || !this.playerCar ? this.rival : this.playerCar;
    if (this.rival && !this.rival.destroyed && sit) {
      this.blip.x = sit.position.x; this.blip.z = sit.position.z;
      this.game.frameBlips.push(this.blip);
    }
    this.timeLeft -= dt;
    if (this.hitGate > 0) this.hitGate -= dt;
    if (this.crashGate > 0) this.crashGate -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.hits}/3 hits`); this.stop(false); return; }
    this.driveRival(dt);
    if (this.hitGate <= 0) this.checkLance();
    this.checkCrash();
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`JOUSTING DERBY - pass ${Math.min(this.passIdx + 1, MAX_PASSES)}/${MAX_PASSES} - hits ${this.hits}/3 - crashes ${this.crashes} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    // Rival vanished mid-match: end cleanly rather than spin forever.
    if (!this.rival || this.rival.destroyed) this.stop(false);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      hits: this.hits, crashes: this.crashes, pass: this.passIdx,
      timeLeft: Math.round(this.timeLeft), wins: this.wins,
      hasRival: !!this.rival, open: this.openHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.coneBatch?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).joustingDerby;
  }
}
