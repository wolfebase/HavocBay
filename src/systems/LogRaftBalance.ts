import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 1480, CZ = -1400;          // launch clearing
const DOCK_Z = -1462;                 // dock, downstream (-z)
const GY = 41.4;                       // stated ground; refined with heightAt
const NEAR = 300;
const OPEN = 9, CLOSE = 19;
const RUN_TIME = 240;
const GATE_Z = [-1414, -1430, -1446];
const GATE_X = [0, -2.2, 2.2];        // offset from CX
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class LogRaftBalance implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private raft = new THREE.Group();
  private rowers: CharacterModel[] = [];
  private gateHoops: InstHandle[] = [];
  private launchRing: InstHandle | null = null;
  private dockRing: InstHandle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private timeLeft = RUN_TIME;
  private rx = CX; private rz = CZ; private speed = 0;
  private lean = 0; private leanV = 0;
  private prevZ = CZ;
  private gatesHit = [false, false, false];
  private levelT = 0; private levelPaid = false;
  private rightHeld = 0; private rightDebt = 0;
  private capT = 0;
  private y0 = GY; private y1 = GY - 1.2; // water level at launch / dock
  private paddlePhase = 0;

  constructor(private game: Game) {
    (game as any).logRaftBalance = this;
    this.group.name = 'log-raft-balance';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    try { this.y0 = this.gy(CX, CZ) - 0.35; this.y1 = this.gy(CX, DOCK_Z) - 0.35; } catch { /* keep defaults */ }
    if (!Number.isFinite(this.y0)) this.y0 = GY - 0.35;
    if (!Number.isFinite(this.y1)) this.y1 = this.y0 - 1.2;
    this.buildChannel();
    this.buildRaft();
    this.buildGates();
    this.buildRowers();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.resetRaftPose();
  }

  private gy(x: number, z: number): number {
    const y = this.game.city.heightAt(x, z);
    if (Number.isFinite(y)) return y;
    return GY;
  }

  private waterY(z: number): number {
    const t = Math.max(0, Math.min(1, (CZ - z) / (CZ - DOCK_Z)));
    return this.y0 + (this.y1 - this.y0) * t;
  }

  private buildChannel() {
    const parts: THREE.BufferGeometry[] = [];
    const len = CZ - DOCK_Z + 12; // 84 m, covers launch apron to past the dock
    const midZ = (CZ + DOCK_Z) / 2 - 4;
    // banks: two long grassy ledges with a sandy lip, stepped so the slope reads
    for (let i = 0; i < 7; i++) {
      const z = CZ + 4 - i * (len / 6);
      const y = this.waterY(z);
      addBox(parts, 0x4d7a3a, CX - 7.2, y + 0.35, z, 4.6, 0.7, len / 6 + 0.4);
      addBox(parts, 0x4d7a3a, CX + 7.2, y + 0.35, z, 4.6, 0.7, len / 6 + 0.4);
      addBox(parts, 0xc9b48a, CX - 4.9, y + 0.12, z, 1.1, 0.24, len / 6 + 0.4);
      addBox(parts, 0xc9b48a, CX + 4.9, y + 0.12, z, 1.1, 0.24, len / 6 + 0.4);
      // driftwood piles on the banks
      if (i % 2 === 0) addBox(parts, 0x6e5138, CX - 6.4, y + 0.75, z + 1.5, 2.2, 0.35, 0.5, 0.5);
      if (i % 3 === 1) addBox(parts, 0x6e5138, CX + 6.6, y + 0.75, z - 1, 2.4, 0.35, 0.5, -0.4);
    }
    // launch apron + dock deck
    addBox(parts, 0x8a7a52, CX, this.y0 + 0.12, CZ + 5.5, 12, 0.24, 8);
    addBox(parts, 0x8a6a40, CX, this.y1 + 0.55, DOCK_Z - 3, 9, 1.1, 3.4);
    addBox(parts, 0xc9a06a, CX, this.y1 + 1.15, DOCK_Z - 3, 9.4, 0.2, 3.8);
    addBox(parts, 0x6e5138, CX - 4.2, this.y1 + 0.3, DOCK_Z - 1.2, 0.4, 0.6, 0.4);
    addBox(parts, 0x6e5138, CX + 4.2, this.y1 + 0.3, DOCK_Z - 1.2, 0.4, 0.6, 0.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // water ribbon: one plane per third so the slope follows the channel
    for (let i = 0; i < 3; i++) {
      const za = CZ + 4 - i * 28, zb = za - 28;
      const ym = (this.waterY(za) + this.waterY(zb)) / 2;
      const g = new THREE.PlaneGeometry(9.4, 28.4).rotateX(-Math.PI / 2);
      this.myGeos.push(g);
      const water = new THREE.Mesh(g, mats.uniqueBasic({ color: 0x2a8fb8, transparent: true, opacity: 0.86 }));
      this.myMats.push(water.material as THREE.Material);
      water.position.set(CX, ym, (za + zb) / 2);
      water.castShadow = false; water.receiveShadow = true;
      water.matrixAutoUpdate = false; water.updateMatrix();
      this.group.add(water);
    }
    // dressing (kit props, ground = waterY + bank height at their spot)
    props.add(this.group, 'bench', { x: CX - 6.8, y: this.waterY(CZ + 3) + 0.7, z: CZ + 3, rotY: Math.PI / 2, color: 0x8a6a40 });
    props.add(this.group, 'crates', { x: CX + 6.8, y: this.waterY(CZ + 2) + 0.7, z: CZ + 2, rotY: -0.3, color: 0x8a6a40 });
    props.add(this.group, 'lamp', { x: CX - 6.8, y: this.waterY(CZ + 6) + 0.7, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 6.8, y: this.waterY(DOCK_Z - 4) + 1.1, z: DOCK_Z - 4, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX + 6.8, y: this.waterY(DOCK_Z - 4) + 1.1, z: DOCK_Z - 4.5, rotY: -Math.PI / 2, color: 0x8a6a40 });
    props.add(this.group, 'crates', { x: CX - 6.8, y: this.waterY(DOCK_Z - 4) + 1.1, z: DOCK_Z - 4, rotY: 0.25, color: 0x2a6fd8 });
    this.launchRing = inst.add('ring', { x: CX, y: this.y0 + 0.15, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.dockRing = inst.add('ring', { x: CX, y: this.y1 + 1.35, z: DOCK_Z - 3, scale: 4, color: 0x35e0ff, owner: this.group });
  }

  private buildRaft() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = -2; i <= 2; i++) { // five logs across (x), length along z
      const g = new THREE.CylinderGeometry(0.28, 0.28, 5.2, 9).rotateX(Math.PI / 2).toNonIndexed();
      g.translate(i * 0.62, 0, 0);
      _c.set(i % 2 ? 0x7a5a38 : 0x8a6a42);
      const n = g.attributes.position.count;
      const cols = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) { cols[k * 3] = _c.r; cols[k * 3 + 1] = _c.g; cols[k * 3 + 2] = _c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      parts.push(g);
    }
    addBox(parts, 0xc9a06a, 0, 0.32, -1.4, 3.1, 0.14, 0.7);
    addBox(parts, 0xc9a06a, 0, 0.32, 1.4, 3.1, 0.14, 0.7);
    addBox(parts, 0x35e0ff, 0, 0.48, 0, 0.3, 0.22, 3.4); // centre runner stripe
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.raft.add(mesh);
    }
    // two paddles that dip while paddling
    for (const sx of [-1, 1]) {
      const pg = new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6);
      this.myGeos.push(pg);
      const paddle = new THREE.Mesh(pg, mats.std({ color: 0xc9a06a, roughness: 0.8 }));
      paddle.position.set(sx * 1.6, 0.8, 0.6);
      paddle.rotation.z = sx * 0.5;
      paddle.name = 'paddle';
      paddle.castShadow = false;
      this.raft.add(paddle);
    }
    this.group.add(this.raft);
  }

  private buildGates() {
    for (let i = 0; i < 3; i++) {
      const gx = CX + GATE_X[i], gz = GATE_Z[i], y = this.waterY(gz);
      const parts: THREE.BufferGeometry[] = [];
      addBox(parts, 0x6e5138, gx - 2.2, y + 1.7, gz, 0.35, 3.4, 0.35);
      addBox(parts, 0x6e5138, gx + 2.2, y + 1.7, gz, 0.35, 3.4, 0.35);
      addBox(parts, 0xffd23f, gx, y + 3.4, gz, 4.75, 0.3, 0.3);
      addBox(parts, 0xffd23f, gx - 2.2, y + 3.15, gz, 0.5, 0.5, 0.5);
      addBox(parts, 0xffd23f, gx + 2.2, y + 3.15, gz, 0.5, 0.5, 0.5);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) {
        this.myGeos.push(geo);
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
        mesh.castShadow = false; mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.group.add(mesh);
      }
      this.gateHoops.push(inst.add('hoop', { x: gx, y: y + 1.9, z: gz, scale: 2.4, color: 0xffd23f, owner: this.group }));
    }
  }

  private buildRowers() {
    const spots: [number, number][] = [[-0.8, -1.3], [0.8, -1.3], [-0.8, 1.3], [0.8, 1.3]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0.35, spots[i][1]);
      m.object.rotation.y = Math.PI; // face downstream (-z is backward for the model facing +z)
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.raft.add(m.object);
      this.rowers.push(m);
    }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN || h >= CLOSE) { this.game.hud.toast('RAFT CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    if (!charge(this.game, PAY.petty, 'raft launch')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to launch`); return; }
    this.active = true; this.timeLeft = RUN_TIME;
    this.rx = CX; this.rz = CZ; this.speed = 0; this.lean = 0; this.leanV = 0; this.prevZ = CZ;
    this.gatesHit = [false, false, false];
    this.levelT = 0; this.levelPaid = false; this.rightHeld = 0; this.rightDebt = 0; this.capT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'log-raft-balance', text: 'Thread 3 gates, reach the dock' });
    this.game.hud.toast('LOG RAFT', 'A/D shifts weight - W paddles - hold E to right');
    this.resetRaftPose();
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.speed = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'log-raft-balance' });
    this.resetRaftPose();
  }

  private capsize() {
    this.active = false; this.speed = 0;
    this.raft.rotation.z = 1.2; this.raft.rotation.x = 0.3;
    this.setHud('');
    this.game.hud.toast('CAPSIZED', 'The stream wins this time');
    this.game.bus.emit('mission', { kind: 'fail', id: 'log-raft-balance' });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.rx, this.waterY(this.rz) + 1, this.rz) });
    setTimeout(() => { if (!this.disposed) this.resetRaftPose(); }, 1500);
  }

  private finish(missed: number) {
    this.active = false; this.speed = 0;
    this.setHud('');
    if (missed === 0) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'log raft run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'log-raft-balance' });
      this.game.hud.toast('DOCKED CLEAN', `+${PAY.job} dollars - all 3 gates`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'log raft run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'log-raft-balance' });
      this.game.hud.toast('DOCKED', `+${PAY.petty} dollars - missed ${missed} gate${missed === 1 ? '' : 's'}`);
    }
    this.resetRaftPose();
  }

  private resetRaftPose() {
    this.rx = CX; this.rz = CZ; this.lean = 0; this.leanV = 0; this.speed = 0; this.prevZ = CZ;
    this.raft.position.set(this.rx, this.waterY(this.rz) + 0.32, this.rz);
    this.raft.rotation.set(0, 0, 0);
    for (const h of this.gateHoops) h.setColor(0xffd23f);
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
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const open = this.game.gfx.timeOfDay >= OPEN && this.game.gfx.timeOfDay < CLOSE;
    const p = this.game.player?.position;
    if (!this.active && open && p && !this.game.player?.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'log-raft-launch', x: CX, y: 1, z: CZ, r: 12, priority: 4,
        label: `Launch the raft - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active) this.game.frameBlips.push(this.blip);
    if (!this.active) {
      // idle bob at the launch, rowers breathe
      this.raft.position.y = this.waterY(CZ) + 0.32 + Math.sin(this.game.time * 1.1) * 0.04;
      this.raft.rotation.z = Math.sin(this.game.time * 0.7) * 0.03;
      this.updateRowers(d, false);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.active = false; this.setHud('');
      this.game.hud.toast('OUT OF TIME', 'The raft drifts back to the launch');
      this.game.bus.emit('mission', { kind: 'fail', id: 'log-raft-balance' });
      this.resetRaftPose();
      return;
    }
    // --- G2 balance: A/D leans the raft toward the lean; the current keeps pushing it over
    const leanIn = this.game.input.axis('KeyA', 'KeyD');
    (this.game as any).interact?.line?.('Push the raft upright', 1);
    const righting = this.game.input.down('KeyE');
    if (righting) {
      this.rightHeld += d;
      this.leanV += (-this.lean * 9 - this.leanV * 1.4) * d;
    } else {
      if (this.rightHeld > 0.3) this.rightDebt = 1; // righting costs 1 s of paddle time
      this.rightHeld = 0;
      const gust = Math.sin(this.game.time * 0.9) * 0.45 + Math.sin(this.game.time * 2.3 + 1.2) * 0.2;
      this.leanV += (leanIn * 4.0 - this.lean * 2.6 - this.leanV * 0.85 + gust * (1 + Math.abs(this.lean))) * d;
    }
    this.lean += this.leanV * d;
    const rollDeg = Math.abs(this.lean) * 48;
    // lateral drift follows the lean; banks shove the raft back
    this.rx += this.lean * 3.4 * d;
    if (this.rx < CX - 4.3) { this.rx = CX - 4.3; this.leanV += 2.5 * d; }
    if (this.rx > CX + 4.3) { this.rx = CX + 4.3; this.leanV -= 2.5 * d; }
    // paddle (W) plus a current that only helps a level raft
    const paddling = this.game.input.down('KeyW') && this.rightDebt <= 0 && !righting;
    if (this.rightDebt > 0) this.rightDebt -= d;
    const level = rollDeg < 10;
    const target = paddling ? 4.6 : (level ? 1.5 : 0.55);
    this.speed += (target - this.speed) * Math.min(1, d * (paddling ? 1.6 : 1.0));
    if (paddling) this.paddlePhase += d * 6;
    this.prevZ = this.rz;
    this.rz -= this.speed * d;
    // gates
    for (let i = 0; i < 3; i++) {
      if (!this.gatesHit[i] && this.prevZ > GATE_Z[i] && this.rz <= GATE_Z[i]) {
        if (Math.abs(this.rx - (CX + GATE_X[i])) < 2.6 && rollDeg < 38) {
          this.gatesHit[i] = true;
          this.gateHoops[i].setColor(0x35e0ff);
          this.game.hud.toast(`GATE ${i + 1} THREADED`, `${3 - this.gatesHit.filter(Boolean).length} to go`);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.rx, this.waterY(this.rz) + 1, this.rz) });
        } else {
          this.gateHoops[i].setColor(0xff5544);
          this.game.hud.toast(`GATE ${i + 1} MISSED`, 'Steer to the posts and stay under 38 degrees');
        }
      }
    }
    // staying level pays once
    if (level) {
      this.levelT += d;
      if (this.levelT >= 20 && !this.levelPaid) {
        this.levelPaid = true;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'steady raft bonus' });
        this.game.hud.toast('STEADY HANDS', `+${PAY.petty} dollars for 20 level seconds`);
      }
    } else this.levelT = Math.max(0, this.levelT - d * 2);
    // capsize: past 55 degrees and staying there
    if (rollDeg > 55) {
      this.capT += d;
      if (this.capT > 0.55) { this.capsize(); return; }
    } else this.capT = 0;
    if (this.rz <= DOCK_Z - 2) { this.finish(this.gatesHit.filter((g) => !g).length); return; }
    // pose
    this.raft.position.set(this.rx, this.waterY(this.rz) + 0.32 + Math.sin(this.paddlePhase) * 0.03, this.rz);
    this.raft.rotation.z = -this.lean * 0.62;
    this.raft.rotation.x = Math.sin(this.paddlePhase * 0.5) * 0.03;
    this.raft.rotation.y = -this.lean * 0.08;
    this.updateRowers(d, paddling);
    const gates = this.gatesHit.filter(Boolean).length;
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(righting ? `RIGHTING - ${gates}/3 GATES - ${mins}:${secs}` : `RAFT ${gates}/3 GATES - ${Math.round(rollDeg)} DEG${level ? ' - LEVEL' : ''} - ${mins}:${secs}`);
  }

  private updateRowers(d: number, paddling: boolean) {
    for (let i = 0; i < this.rowers.length; i++) {
      const r = this.rowers[i];
      r.update(d);
      if (this.active) r.object.position.y = 0.35 + (paddling ? Math.abs(Math.sin(this.paddlePhase + i * 1.5)) * 0.12 : 0);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      gates: this.gatesHit.filter(Boolean).length, rollDeg: Math.round(Math.abs(this.lean) * 48),
      speed: Math.round(this.speed * 10) / 10, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      levelT: Math.round(this.levelT), x: Math.round(this.rx), z: Math.round(this.rz),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.launchRing?.remove(); this.launchRing = null;
    this.dockRing?.remove(); this.dockRing = null;
    for (const h of this.gateHoops) h.remove();
    this.gateHoops.length = 0;
    this.rowers.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).logRaftBalance;
  }
}
