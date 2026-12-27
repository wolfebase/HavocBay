import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

/**
 * S996 / S1651 - Wrong-Way Gauntlet. 17:00-23:00, from the origin intersection in your own car:
 * 6 checkpoints on the 82 m road grid, each taken against the marked one-way flow
 * (green arrows show the legal flow). Each checkpoint pays PAY.petty and adds +25 heat;
 * finishing in 90 s pays PAY.score. Oncoming cars are driven by hand (not Traffic) so they
 * react: they brake, flash hazards and honk, and swerve - to the shoulder when you are in the
 * opposite lane, into the opposite lane when you sit in the flow lanes. A pass with no contact
 * and >= 2.6 m of clearance builds the streak and adds PAY.job to the pot; any contact or a
 * closer scrape breaks the streak and loses the pot. Bail (offer, in-car) banks the pot.
 * City.ts has no one-way table, so this feature marks its own six streets.
 */

const RUN_S = 90;
const CP_R = 7;
const OPEN_H = 17, CLOSE_H = 23;
const NEAR = 320;
const PITCH = 82;

interface Cp { x: number; z: number; needX: number; needZ: number; flowX: number; flowZ: number; }
// need = direction the player must travel; flow = legal one-way direction (opposite).
const COURSE: Cp[] = [
  { x: PITCH * 2, z: 0, needX: 1, needZ: 0, flowX: -1, flowZ: 0 },
  { x: PITCH * 2, z: PITCH * 2, needX: 0, needZ: 1, flowX: 0, flowZ: -1 },
  { x: 0, z: PITCH * 2, needX: -1, needZ: 0, flowX: 1, flowZ: 0 },
  { x: 0, z: PITCH, needX: 0, needZ: -1, flowX: 0, flowZ: 1 },
  { x: -PITCH, z: PITCH, needX: -1, needZ: 0, flowX: 1, flowZ: 0 },
  { x: -PITCH, z: 0, needX: 0, needZ: -1, flowX: 0, flowZ: 1 },
];
// Arrow positions per street: [along, across, flow] - one entry per arrow.
const STREETS: { line: number; horiz: boolean; flowX: number; flowZ: number }[] = [
  { line: 0, horiz: true, flowX: -1, flowZ: 0 },
  { line: PITCH * 2, horiz: false, flowX: 0, flowZ: -1 },
  { line: PITCH * 2, horiz: true, flowX: 1, flowZ: 0 },
  { line: 0, horiz: false, flowX: 0, flowZ: 1 },
  { line: PITCH, horiz: true, flowX: 1, flowZ: 0 },
  { line: -PITCH, horiz: false, flowX: 0, flowZ: 1 },
];
const ONCOMING_KINDS = ['sedan', 'hatchback-sports', 'suv', 'taxi'];
const TRAFFIC_COLORS = [0xc8ccd2, 0x2a6fd8, 0xd8b02a, 0x3a3f47, 0x7a2a3a];

interface Oncoming {
  car: Vehicle; fx: number; fz: number; line: number; horiz: boolean;
  lane: number; targetLane: number; cruise: number;
  swerved: boolean; wasAhead: boolean; passed: boolean; contacted: boolean;
  minDist: number; cd: number; hornCd: number;
}

export class WrongWayGauntlet implements System {
  static anchor = { x: 41, z: 82, r: 170 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // road arrows only: visible while a run is on
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private streak = 0;
  private pot = 0;
  private passedCount = 0;
  private spawnCd = 0;
  private wins = 0;
  private best = 0;
  private wrongToastCd = 0;
  private prevX = 0; private prevZ = 0; private velX = 0; private velZ = 0; private havePrev = false;
  private oncoming: Oncoming[] = [];
  private trafficSpawned = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ff5a3a', size: 10 };
  private cpRings: InstHandle[] = [];
  private cpBeams: InstHandle[] = [];
  private startRing!: InstHandle;
  private arrowGeo: THREE.BufferGeometry | null = null;
  private arrowMesh: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).wrongWayGauntlet = this;
    this.group.name = 'wrong-way-gauntlet';
    this.runGroup.name = 'wrong-way-gauntlet-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildArrows();
    props.add(this.group, 'gantrywide', { x: 0, z: -20, rotY: 0, text: 'WRONG WAY', color: 0xff5a3a });
    props.add(this.group, 'cones', { x: -11, z: 11, rotY: Math.PI / 2, color: 0xff5a3a });
    props.add(this.group, 'tyres', { x: 11, z: -11, rotY: -0.3, color: 0xff5a3a });
    this.startRing = inst.add('ring', { x: 11, y: 0.06, z: 11, scale: 3.2, color: 0xff5a3a, owner: this.group });
    for (const cp of COURSE) {
      this.cpRings.push(inst.add('ring', { x: cp.x, y: 0.06, z: cp.z, scale: CP_R, color: 0xff5a3a, owner: this.group, visible: false }));
      this.cpBeams.push(inst.add('beam', { x: cp.x, y: 0, z: cp.z, sx: 3, sy: 26, sz: 3, color: 0xff5a3a, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildArrows() {
    const parts: THREE.BufferGeometry[] = [];
    const shaft = new THREE.BoxGeometry(1.3, 0.09, 2.4).toNonIndexed();
    const head = new THREE.BoxGeometry(3.2, 0.09, 1.5).toNonIndexed();
    head.translate(0, 0, 1.6);
    const arrow = mergeGeometries([shaft, head], false);
    if (!arrow) return;
    shaft.dispose(); head.dispose();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (const s of STREETS) {
      const rightX = s.flowZ, rightZ = -s.flowX; // right-hand side of the legal flow
      for (let a = -2; a <= 2; a++) {
        const along = a * PITCH * 0.5;
        const x = s.horiz ? along : s.line + rightX * 3.5;
        const z = s.horiz ? s.line + rightZ * 3.5 : along;
        q.setFromAxisAngle(up, Math.atan2(s.flowX, s.flowZ));
        m.compose(new THREE.Vector3(x, 0.07, z), q, new THREE.Vector3(1, 1, 1));
        const g = arrow.clone().applyMatrix4(m).toNonIndexed();
        parts.push(g);
      }
    }
    arrow.dispose();
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.arrowGeo = geo;
    this.arrowMesh = new THREE.Mesh(geo, mats.std({ color: 0x2fd66a, emissive: 0x0d7a34, emissiveIntensity: 0.9, roughness: 0.6 }));
    this.arrowMesh.castShadow = false;
    this.arrowMesh.matrixAutoUpdate = false;
    this.arrowMesh.updateMatrix();
    this.arrowMesh.visible = false;
    this.runGroup.add(this.arrowMesh);
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-wrong-way-gauntlet') ?? '{}');
      this.wins = Number(s.wins) || 0;
      this.best = Number(s.best) || 0;
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-wrong-way-gauntlet', JSON.stringify({ wins: this.wins, best: this.best })); } catch { /* private mode */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }

  private startRun() {
    if (this.active || !this.game.player.vehicle || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('GAUNTLET CLOSED', `One-way runs run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S;
    this.streak = 0; this.pot = 0; this.passedCount = 0; this.spawnCd = 0;
    this.trafficSpawned = 0; this.wrongToastCd = 0; this.havePrev = false;
    this.runGroup.visible = true;
    this.clearOncoming();
    this.game.bus.emit('mission', { kind: 'start', id: 'wrong-way-gauntlet', text: `6 wrong-way checkpoints in ${RUN_S}s` });
    this.game.hud.toast('WRONG-WAY GAUNTLET', `6 checkpoints, ${RUN_S} seconds - thread the traffic, bail to bank the streak`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0, 0);
    this.spawnOncoming();
    this.spawnOncoming();
  }

  private spawnOncoming() {
    if (this.oncoming.length >= 3) return;
    const cp = COURSE[this.idx];
    if (!cp) return;
    // Ahead of the player along the player's (wrong-way) travel, in a flow lane,
    // so the car drives WITH the flow and comes at the player head-on.
    const p = this.game.player.position;
    const ahead = 55 + this.oncoming.length * 22;
    const lane = this.trafficSpawned % 2 === 0 ? 2.2 : 6.4;
    const rx = -cp.flowZ, rz = cp.flowX; // right of the legal flow
    let x = 0, z = 0;
    if (cp.needX !== 0) { x = p.x + cp.needX * ahead; z = cp.z + rz * lane; }
    else { x = cp.x + rx * lane; z = p.z + cp.needZ * ahead; }
    if (Math.abs(x) > 490 || Math.abs(z) > 490) return;
    const kind = ONCOMING_KINDS[this.trafficSpawned % ONCOMING_KINDS.length];
    let car: Vehicle | null = null;
    try { car = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), Math.atan2(cp.flowX, cp.flowZ), TRAFFIC_COLORS[this.trafficSpawned % TRAFFIC_COLORS.length]); }
    catch { try { car = this.game.spawnVehicle('sedan', new THREE.Vector3(x, 0.9, z), Math.atan2(cp.flowX, cp.flowZ)); } catch { car = null; } }
    if (!car) return;
    this.trafficSpawned++;
    car.driver = 'ai'; car.input.handbrake = false; car.hazards = false;
    try { car.body.setLinvel({ x: cp.flowX * 12, y: 0, z: cp.flowZ * 12 }, true); } catch { /* body gone */ }
    this.oncoming.push({
      car, fx: cp.flowX, fz: cp.flowZ, line: cp.needX !== 0 ? cp.z : cp.x, horiz: cp.needX !== 0,
      lane, targetLane: lane, cruise: 13 + (this.trafficSpawned % 3) * 1.5,
      swerved: false, wasAhead: true, passed: false, contacted: false,
      minDist: 999, cd: 0, hornCd: 0.8,
    });
  }

  private clearOncoming() {
    for (const o of this.oncoming) {
      if (o.car.destroyed) continue;
      if (this.game.player.vehicle !== o.car) { try { this.game.removeVehicle(o.car); } catch { /* already gone */ } }
    }
    this.oncoming.length = 0;
  }

  private bail() {
    if (!this.active) return;
    const banked = this.pot;
    this.active = false; this.pot = 0; this.streak = 0;
    this.runGroup.visible = false;
    this.clearOncoming();
    for (const r of this.cpRings) r.setVisible(false);
    for (const b of this.cpBeams) b.setVisible(false);
    if (banked > 0) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'wrong-way-gauntlet', text: `Bailed - banked ${banked} dollars` });
      this.game.bus.emit('cash', { amount: banked, reason: 'wrong-way streak banked' });
      this.game.hud.toast('BAILED - STREAK BANKED', `+${banked} dollars - ${this.passedCount} clean pass${this.passedCount === 1 ? '' : 'es'}`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position.x, this.game.player.position.z);
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'wrong-way-gauntlet', text: 'Bailed with no streak to bank' });
      this.game.hud.toast('BAILED', 'No streak to bank - thread a car clean first');
    }
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.clearOncoming();
    for (const r of this.cpRings) r.setVisible(false);
    for (const b of this.cpBeams) b.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wrong-way-gauntlet', text: why });
    if (ok) {
      this.wins++;
      this.best = Math.max(this.best, this.streak);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'wrong-way gauntlet finish' });
      if (this.pot > 0) this.game.bus.emit('cash', { amount: this.pot, reason: 'wrong-way streak banked' });
      this.game.hud.toast('GAUNTLET DONE!', `+${PAY.score + this.pot} dollars - ${this.passedCount} clean passes, streak ${this.streak} - wins ${this.wins}`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position.x, this.game.player.position.z);
    } else {
      this.game.hud.toast('GAUNTLET FAILED', this.pot > 0 ? `${why} - streak pot ${this.pot} dollars lost` : why);
    }
    this.pot = 0; this.streak = 0;
  }

  private hitCheckpoint(cp: Cp) {
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wrong-way checkpoint' });
    try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', cp.x, cp.z);
    this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/6`, `+${PAY.petty} dollars - heat +25`);
    this.idx++;
    if (this.idx >= COURSE.length) { this.endRun(true, 'All 6 checkpoints against the flow'); return; }
    this.spawnOncoming();
  }

  private updateCheckpoints(dt: number) {
    const cp = COURSE[this.idx];
    if (!cp) return;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - cp.x, p.z - cp.z);
    if (dist < CP_R && Math.hypot(this.velX, this.velZ) > 4) {
      const dot = (this.velX * cp.needX + this.velZ * cp.needZ) / (Math.hypot(this.velX, this.velZ) || 1);
      if (dot > 0.4) this.hitCheckpoint(cp);
      else if (dot < -0.3 && this.wrongToastCd <= 0) {
        this.wrongToastCd = 4;
        this.game.hud.toast('WRONG WAY, WRONG FLOW', 'That was the legal direction - go AGAINST the green arrows');
      }
    }
    if (this.wrongToastCd > 0) this.wrongToastCd -= dt;
    const pulse = 1 + Math.sin(this.game.time * 4) * 0.12;
    for (let i = 0; i < COURSE.length; i++) {
      const vis = i === this.idx;
      this.cpRings[i].setVisible(vis);
      this.cpBeams[i].setVisible(vis);
      if (vis) {
        this.cpRings[i].set(cp.x, 0.06, cp.z, CP_R * pulse);
        this.cpBeams[i].setTRS(cp.x, 0, cp.z, 3, 26, 3);
      }
    }
    this.blip.x = cp.x; this.blip.z = cp.z;
    this.game.frameBlips.push(this.blip);
  }

  private updateOncoming(dt: number) {
    const p = this.game.player.position;
    const playerSpeed = Math.hypot(this.velX, this.velZ);
    for (let i = this.oncoming.length - 1; i >= 0; i--) {
      const o = this.oncoming[i];
      if (o.car.destroyed || this.game.player.vehicle === o.car) { this.oncoming.splice(i, 1); continue; }
      const c = o.car.position;
      const dx = p.x - c.x, dz = p.z - c.z;
      const dist = Math.hypot(dx, dz);
      const rx = -o.fz, rz = o.fx; // right of the flow
      const along = dx * o.fx + dz * o.fz; // >0: player still ahead of this car
      const lat = dx * rx + dz * rz;       // player's lateral offset, flow-right units
      if (along > 0) o.wasAhead = true;
      // Contact breaks the streak at once - threading is about clearance, not courage.
      if (!o.contacted && dist < 3.0 && Math.abs(along) < 6 && playerSpeed > 3) {
        o.contacted = true;
        if (this.streak > 0 || this.pot > 0) {
          this.game.hud.toast('STREAK BROKEN', `Contact! ${this.pot} dollars lost - swerve clear next time`);
          try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
        }
        this.streak = 0; this.pot = 0;
      }
      if (Math.abs(along) < 6 && dist < o.minDist) o.minDist = dist;
      const alert = along > -4 && along < 50 && Math.abs(lat) < 7.5 && playerSpeed > 3;
      o.car.hazards = alert && !o.passed;
      if (alert && !o.swerved && along < 38) {
        o.swerved = true;
        // Player in a flow lane (playerLane >= 0): dive into the opposite lane.
        // Player in the opposite lanes: take the shoulder instead. Either way, read the car.
        const playerLane = o.lane + lat;
        o.targetLane = playerLane >= 0 ? -2.2 : 6.4;
      }
      if (o.hornCd > 0) o.hornCd -= dt;
      if (alert && o.hornCd <= 0 && dist < 45) {
        o.hornCd = 1.4 + (this.trafficSpawned % 3) * 0.4;
        try { this.game.bus.emit('horn', { position: new THREE.Vector3(c.x, 1, c.z) }); } catch { /* no audio */ }
      }
      // Ease toward the chosen lane, brake hard when the player is close ahead.
      const wantLane = alert && along < 30 ? o.targetLane : o.lane;
      const dl = wantLane - o.lane;
      o.lane += Math.abs(dl) < 3.4 * dt ? dl : Math.sign(dl) * 3.4 * dt;
      const wantSpeed = alert ? (along < 28 ? 6.5 : 9) : o.cruise;
      // Pure pursuit on the car's own straight street.
      const look = 8 + Math.abs(o.car.speed) * 0.5;
      const tx = (o.horiz ? c.x + o.fx * look : o.line + rx * o.lane);
      const tz = (o.horiz ? o.line + rz * o.lane : c.z + o.fz * look);
      const f = o.car.forward();
      const ang = Math.atan2(f.z * (tx - c.x) - f.x * (tz - c.z), f.x * (tx - c.x) + f.z * (tz - c.z));
      o.car.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
      o.car.input.handbrake = false;
      o.car.input.throttle = o.car.speed < wantSpeed - 0.5 ? 1 : o.car.speed > wantSpeed + 1 ? -0.6 : 0.3;
      // Passed: player went from ahead to behind. Clean needs clearance, not contact.
      if (!o.passed && o.wasAhead && along < -3) {
        o.passed = true;
        if (!o.contacted && o.minDist >= 2.6) {
          this.streak++; this.passedCount++; this.pot += PAY.job;
          this.game.hud.toast(`CLEAN PASS x${this.streak}`, `+${PAY.job} dollars to the pot - pot ${this.pot} - bail to bank it`);
          this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', c.x, c.z);
        } else if (!o.contacted) {
          this.game.hud.toast('TOO CLOSE', `Under 2.6 m - streak broken, pot ${this.pot} dollars lost`);
          this.streak = 0; this.pot = 0;
        }
      }
      if (o.passed && along < -32) {
        this.oncoming.splice(i, 1);
        try { if (this.game.player.vehicle !== o.car) this.game.removeVehicle(o.car); } catch { /* gone */ }
      }
    }
    if (this.spawnCd > 0) this.spawnCd -= dt;
    else if (this.oncoming.length < 3) { this.spawnCd = 1.2; this.spawnOncoming(); }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - 41) * (cam.x - 41) + (cam.z - 82) * (cam.z - 82) < NEAR * NEAR;
    this.group.visible = near;
    this.startRing.setVisible(near && !this.active);
    if (!near) { if (!this.active) this.setHud(''); return; }

    const p = this.game.player.position;
    // Player velocity from position delta (no allocations).
    if (this.havePrev && dt > 0) {
      this.velX = (p.x - this.prevX) / dt;
      this.velZ = (p.z - this.prevZ) / dt;
    }
    this.prevX = p.x; this.prevZ = p.z; this.havePrev = true;

    if (this.active) {
      if (!this.game.player.vehicle || this.game.dead) { this.endRun(false, 'Run abandoned'); return; }
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRun(false, 'Time up - the flow wins'); return; }
      this.updateCheckpoints(dt);
      this.updateOncoming(dt);
      const cp = COURSE[this.idx];
      const d = cp ? Math.round(Math.hypot(p.x - cp.x, p.z - cp.z)) : 0;
      const w = (this.game as any).wanted?.level ?? 0;
      this.setHud(`WRONG-WAY GAUNTLET - ${Math.min(this.idx + 1, 6)}/6 - ${Math.ceil(this.timeLeft)}s - ${d}m - STREAK x${this.streak} - POT ${this.pot} - CLEAN ${this.passedCount} - WANTED ${w > 0 ? '★'.repeat(w) : 'none'}`);
      (this.game as any).interact?.offer({
        id: 'wrong-way-bail', x: p.x, y: 1, z: p.z, r: 6, priority: 5, vehicleOk: true,
        label: this.pot > 0 ? `Bail - bank streak x${this.streak} (${this.pot} dollars)` : 'Bail - end run',
        act: () => this.bail(),
      });
      return;
    }

    // Idle: offer from a car near the origin intersection, in hours only.
    if (this.open() && !this.game.dead && this.game.player.vehicle && p.x * p.x + p.z * p.z < 900) {
      (this.game as any).interact?.offer({
        id: 'wrong-way-gauntlet', x: 0, y: 1, z: 0, r: 30, priority: 4, vehicleOk: true,
        label: `Wrong-Way Gauntlet - 6 checkpoints, finish pays ${PAY.score} dollars`,
        act: () => this.startRun(),
      });
    }
    if (p.x * p.x + p.z * p.z < 3600 && !this.game.dead) {
      this.setHud(this.open()
        ? `WRONG-WAY GAUNTLET - 17:00-23:00 - drive in and take the offer - finish pays ${PAY.score} dollars${this.wins ? ` - wins ${this.wins}` : ''}`
        : `WRONG-WAY GAUNTLET - 17:00-23:00 - come back after dark`);
    } else this.setHud('');
  }

  busy(): boolean { return this.active; }

  debug() { return { active: this.active, visible: this.group.visible, checkpoint: this.idx, timeLeft: Math.ceil(this.timeLeft), streak: this.streak, pot: this.pot, passed: this.passedCount, oncoming: this.oncoming.length }; }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.clearOncoming(); }
    this.game.gfx.scene.remove(this.group);
    this.arrowMesh?.geometry.dispose();
    this.arrowGeo?.dispose();
    this.arrowMesh = null; this.arrowGeo = null;
    for (const r of this.cpRings) r.remove();
    for (const b of this.cpBeams) b.remove();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).wrongWayGauntlet;
  }
}
