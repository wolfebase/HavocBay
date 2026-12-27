// clearing: 24
/**
 * Goat Herd Gate - push the flock, mind the leader.
 * The fun is herding a reacting flock: 4 goats flee the player and follow
 * the leader, so cutting off the leader pushes the whole flock through the
 * pen gate - never chase the stragglers. Flat forest plot at (2060, -1430),
 * ground y 69.7, open 08:00-18:00, 4 minutes per run. PAY.petty entry;
 * 4 goats penned pays PAY.job, leader first pays PAY.score too; a goat that
 * breaks out of the pen costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 2060, CZ = -1430, NEAR = 300, RUN_TIME = 240;
// Pen (east side): x in [PEN_X0, PEN_X1], z in [PEN_Z0, PEN_Z1]; gate gap on west wall.
const PEN_X0 = CX + 5, PEN_X1 = CX + 19, PEN_Z0 = CZ - 7, PEN_Z1 = CZ + 7;
const GATE_HALF = 1.6, FLEE_R = 10, ARENA_R = 26;
const _v = new THREE.Vector3();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

interface Goat {
  m: CharacterModel; x: number; z: number; yaw: number; speed: number;
  slot: number; phase: number; wasIn: boolean; penned: boolean; lastLoco: number;
}

export class GoatHerdGate implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private goats: Goat[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private gateRing!: InstHandle;
  private leaderOrb!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 69.7;
  private active = false;
  private timeLeft = RUN_TIME;
  private pennedCount = 0;
  private leaderFirst = false;
  private firstPenned = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 8 };
  private lastOrbX = 1e9;
  private lastOrbZ = 1e9;

  constructor(private game: Game) {
    (game as any).goatHerdGate = this;
    this.group.name = 'goat-herd-gate';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.makeGoats();
    this.herd = dress(this.goats.map((g) => g.m.object), 'goat', { owner: this.group, fixed: true, scale: 1.1 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Stall (entry), lamp and floodlight on the west field; barriers guard the pen corners.
    props.add(this.group, 'stall', { x: CX - 18, z: CZ + 9, rotY: Math.PI / 4, text: 'GOAT HERD', color: 0xd8a03a });
    props.add(this.group, 'lamp', { x: CX - 16, z: CZ - 6, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ - 11, rotY: Math.PI, color: 0xfff2c0 });
    props.add(this.group, 'barrier', { x: PEN_X1 + 1.5, z: PEN_Z0 - 0.5, rotY: 0.2, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: PEN_X1 + 1.5, z: PEN_Z1 + 0.5, rotY: -0.15, color: 0xd8322a });
    // Pen fence: posts + rails merged per material, west wall split for the gate gap.
    const postGeo = new THREE.BoxGeometry(0.22, 1.15, 0.22);
    const railGeo = new THREE.BoxGeometry(1, 0.1, 0.1);
    const posts: THREE.BufferGeometry[] = [];
    const rails: THREE.BufferGeometry[] = [];
    const post = (x: number, z: number) => posts.push(part(postGeo, x, this.gy + 0.58, z));
    const rail = (x0: number, z0: number, x1: number, z1: number, y: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const g = railGeo.clone().toNonIndexed(); g.scale(len, 1, 1);
      g.rotateY(-Math.atan2(z1 - z0, x1 - x0)); g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
      rails.push(g);
    };
    for (let x = PEN_X0; x <= PEN_X1 + 0.01; x += 3.5) { post(x, PEN_Z0); post(x, PEN_Z1); }
    for (let z = PEN_Z0 + 3.5; z < PEN_Z1; z += 3.5) { post(PEN_X0, z); post(PEN_X1, z); }
    post(PEN_X0, CZ - GATE_HALF); post(PEN_X0, CZ + GATE_HALF);
    for (const y of [this.gy + 0.55, this.gy + 1.05]) {
      rail(PEN_X0, PEN_Z0, PEN_X1, PEN_Z0, y); rail(PEN_X0, PEN_Z1, PEN_X1, PEN_Z1, y);
      rail(PEN_X1, PEN_Z0, PEN_X1, PEN_Z1, y);
      rail(PEN_X0, PEN_Z0, PEN_X0, CZ - GATE_HALF, y); rail(PEN_X0, CZ + GATE_HALF, PEN_X0, PEN_Z1, y);
    }
    const fence = mergeGeometries(posts.concat(rails), false);
    posts.forEach((g) => g.dispose()); rails.forEach((g) => g.dispose()); postGeo.dispose(); railGeo.dispose();
    if (fence) {
      this.myGeos.push(fence);
      const mesh = new THREE.Mesh(fence, mats.std({ color: 0x7a5230, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Gate frame: two taller posts + lintel, so the opening reads as a gate.
    const gateParts = [
      part(new THREE.BoxGeometry(0.3, 2.2, 0.3), PEN_X0, this.gy + 1.1, CZ - GATE_HALF),
      part(new THREE.BoxGeometry(0.3, 2.2, 0.3), PEN_X0, this.gy + 1.1, CZ + GATE_HALF),
      part(new THREE.BoxGeometry(0.3, 0.28, GATE_HALF * 2 + 0.6), PEN_X0, this.gy + 2.3, CZ),
    ];
    const gateGeo = mergeGeometries(gateParts, false);
    gateParts.forEach((g) => g.dispose());
    if (gateGeo) {
      this.myGeos.push(gateGeo);
      const mesh = new THREE.Mesh(gateGeo, mats.std({ color: 0x4a2f18, roughness: 0.85 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Golden ring marks the gate; a gold orb rides above the leader.
    this.gateRing = inst.add('ring', { x: PEN_X0, y: this.gy + 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.leaderOrb = inst.add('orb', { x: CX - 12, y: this.gy + 1.6, z: CZ, scale: 0.35, color: 0xffd23f, owner: this.group });
  }

  private makeGoats() {
    const spots: readonly (readonly [number, number])[] = [[-12, -3], [-9, 2], [-14, 4], [-10, -6]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man'], null, 0.55);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(CX + spots[i][0], this.gy, CZ + spots[i][1]);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.goats.push({ m, x: CX + spots[i][0], z: CZ + spots[i][1], yaw: 0, speed: 0, slot: i * 1.7, phase: i * 1.9, wasIn: false, penned: false, lastLoco: -1 });
    }
  }

  busy(): boolean { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private startRun() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('GOAT HERD CLOSED', 'Open 08:00 to 18:00'); return; }
    if (!charge(this.game, PAY.petty, 'goat herd entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    const spots: readonly (readonly [number, number])[] = [[-12, -3], [-9, 2], [-14, 4], [-10, -6]];
    for (let i = 0; i < this.goats.length; i++) {
      const g = this.goats[i]; g.x = CX + spots[i][0]; g.z = CZ + spots[i][1];
      g.yaw = Math.PI / 2; g.speed = 0; g.wasIn = false; g.penned = false; g.lastLoco = -1;
    }
    this.active = true; this.timeLeft = RUN_TIME; this.pennedCount = 0;
    this.leaderFirst = false; this.firstPenned = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'goat-herd-gate', text: 'Herd the flock through the gate' });
    this.game.hud.toast('GOAT HERD', 'Cut off the leader - pen all 4');
  }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'goat herding' });
      if (this.leaderFirst) this.game.bus.emit('cash', { amount: PAY.score, reason: 'leader-first herding' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'goat-herd-gate' });
      this.game.hud.toast(this.leaderFirst ? 'LEADER FIRST!' : 'FLOCK PENNED', `+${PAY.job}${this.leaderFirst ? ` + ${PAY.score}` : ''} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, this.gy + 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'goat-herd-gate' });
      this.game.hud.toast('TIME UP', `${this.pennedCount} of 4 penned`);
    }
  }

  private inPen(x: number, z: number): boolean {
    return x > PEN_X0 + 0.6 && x < PEN_X1 - 0.6 && z > PEN_Z0 + 0.6 && z < PEN_Z1 - 0.6;
  }

  // Keep goats inside the pen walls, except through the gate gap.
  private fenceClamp(g: Goat, px: number, pz: number) {
    if (px < PEN_X0 && g.x >= PEN_X0 && Math.abs(g.z - CZ) > GATE_HALF) g.x = PEN_X0 - 0.4;
    if (px > PEN_X0 && g.x <= PEN_X0 && Math.abs(g.z - CZ) > GATE_HALF) g.x = PEN_X0 + 0.4;
    if (px < PEN_X1 && g.x >= PEN_X1 && g.z > PEN_Z0 && g.z < PEN_Z1) g.x = PEN_X1 - 0.4;
    if (px > PEN_X1 && g.x <= PEN_X1 && g.z > PEN_Z0 && g.z < PEN_Z1) g.x = PEN_X1 + 0.4;
    if (pz < PEN_Z0 && g.z >= PEN_Z0 && g.x > PEN_X0 && g.x < PEN_X1) g.z = PEN_Z0 - 0.4;
    if (pz > PEN_Z0 && g.z <= PEN_Z0 && g.x > PEN_X0 && g.x < PEN_X1) g.z = PEN_Z0 + 0.4;
    if (pz < PEN_Z1 && g.z >= PEN_Z1 && g.x > PEN_X0 && g.x < PEN_X1) g.z = PEN_Z1 - 0.4;
    if (pz > PEN_Z1 && g.z <= PEN_Z1 && g.x > PEN_X0 && g.x < PEN_X1) g.z = PEN_Z1 + 0.4;
  }

  private stepGoat(g: Goat, leader: Goat, d: number, t: number) {
    const p = this.game.player.position;
    const dxp = g.x - p.x, dzp = g.z - p.z;
    const distP = Math.hypot(dxp, dzp);
    let vx = 0, vz = 0;
    if (g === leader) {
      // Leader: flee the player, wander, stay in the arena.
      if (distP < FLEE_R) { vx += (dxp / (distP || 1)) * (1.6 - distP / FLEE_R) * 6; vz += (dzp / (distP || 1)) * (1.6 - distP / FLEE_R) * 6; }
      vx += Math.sin(t * 0.6 + g.phase) * 0.7; vz += Math.cos(t * 0.5 + g.phase * 1.3) * 0.7;
    } else {
      // Followers: follow the leader at a loose offset, flee the player harder.
      const ox = leader.x + Math.sin(g.slot + t * 0.2) * 2.4 - g.x;
      const oz = leader.z + Math.cos(g.slot + t * 0.2) * 2.4 - g.z;
      const od = Math.hypot(ox, oz);
      if (od > 1.2) { vx += (ox / od) * 3.2; vz += (oz / od) * 3.2; }
      if (distP < FLEE_R) { vx += (dxp / (distP || 1)) * 5; vz += (dzp / (distP || 1)) * 5; }
    }
    const dcx = CX - g.x, dcz = CZ - g.z, dArena = Math.hypot(dcx, dcz);
    if (dArena > ARENA_R) { vx += (dcx / dArena) * 4; vz += (dcz / dArena) * 4; }
    const sp = Math.hypot(vx, vz);
    g.speed = Math.min(sp, this.active ? 4.3 : 1.4);
    if (sp > 0.05) {
      const px = g.x, pz = g.z;
      g.x += (vx / sp) * g.speed * d; g.z += (vz / sp) * g.speed * d;
      g.yaw = Math.atan2(vx, vz);
      this.fenceClamp(g, px, pz);
    }
    g.m.object.position.set(g.x, this.gy, g.z);
    g.m.object.rotation.y = g.yaw;
    const loco = g.speed < 0.2 ? -1 : Math.round(g.speed);
    if (loco !== g.lastLoco) { g.lastLoco = loco; if (loco < 0) g.m.play('idle', 0.15); else g.m.locomote(g.speed); }
    else if (g.speed >= 0.2) g.m.locomote(g.speed);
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
    this.frameBlipAndOffer();
    const leader = this.goats[0];
    if (leader) {
      if (Math.abs(cam.x - leader.x) < 130 && Math.abs(cam.z - leader.z) < 130) {
        if (!this.herd?.ready) for (const g of this.goats) g.m.update(d);
        for (const g of this.goats) this.stepGoat(g, leader, d, this.game.time);
      }
    }
    // Leader marker follows, only when it moved.
    if (leader && (Math.abs(leader.x - this.lastOrbX) > 0.15 || Math.abs(leader.z - this.lastOrbZ) > 0.15)) {
      this.lastOrbX = leader.x; this.lastOrbZ = leader.z;
      this.leaderOrb.set(leader.x, this.gy + 1.6, leader.z, 0.35);
    }
    if (!this.active) return;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    // Pen / break detection.
    for (let i = 0; i < this.goats.length; i++) {
      const g = this.goats[i];
      const inside = this.inPen(g.x, g.z);
      if (inside && !g.wasIn) {
        g.penned = true;
        if (!this.firstPenned) { this.firstPenned = true; this.leaderFirst = i === 0; }
        g.wasIn = true;
        let nowIn = 0; for (const o of this.goats) if (o.wasIn) nowIn++;
        this.game.hud.toast(i === 0 ? 'LEADER PENNED!' : 'GOAT PENNED', `${nowIn} of 4 in the pen`);
      } else if (!inside && g.wasIn && g.penned) {
        const lost = takeUpTo(this.game, PAY.petty, 'goat broke the pen');
        this.game.hud.toast('GOAT BROKE OUT!', lost ? `-${lost} dollars` : 'The pen is open');
        g.wasIn = false;
      } else g.wasIn = inside;
    }
    this.pennedCount = 0; for (const o of this.goats) if (o.wasIn) this.pennedCount++;
    if (this.pennedCount >= 4) { this.endRun(true); return; }
    this.setHud(this.pennedCount === 0 ? `Push the leader first - ${Math.ceil(this.timeLeft)}s` : `Penned ${this.pennedCount}/4 - ${Math.ceil(this.timeLeft)}s left`);
  }

  private frameBlipAndOffer() {
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const sx = CX - 18, sz = CZ + 9;
    if ((p.x - sx) ** 2 + (p.z - sz) ** 2 > 36) return;
    if (this.active) {
      (this.game as any).interact?.offer({ id: 'goat-herd-gate-running', x: sx, y: this.gy + 1, z: sz, r: 4, priority: 2, label: 'Herding - push the leader', act: () => {} });
      return;
    }
    if (!this.open()) return;
    (this.game as any).interact?.offer({
      id: 'goat-herd-gate-start', x: sx, y: this.gy + 1, z: sz, r: 4, priority: 3,
      label: `Herd the goats - ${PAY.petty} dollars entry`,
      act: () => this.startRun(),
    });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, goats: this.goats.length, penned: this.pennedCount, leaderFirst: this.leaderFirst, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.gateRing?.remove();
    this.leaderOrb?.remove();
    this.hud?.remove();
    delete (this.game as any).goatHerdGate;
  }
}
