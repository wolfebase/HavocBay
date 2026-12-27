import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 1200, CZ = -1000;
const NEAR = 300, HALF = 20, RUN_SECS = 240, FAST_SECS = 120;
const GATE_X = CX - 18, GATE_Z = CZ + 18;
const PEN_X = CX + 14, PEN_Z = CZ - 14, PEN_R = 4.5;
const SHADOW_R = 4, SHADOW_SPEED = 7, FLEE_SPEED = 3.4;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _s = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();

interface Sheep { x: number; z: number; yaw: number; speed: number; wanderT: number; hold: number; penned: boolean; moved: boolean; escapeCd: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

function sheepGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.55, 10, 8); body.scale(1, 0.8, 1.5); body.translate(0, 0.72, 0); parts.push(tint(body, 0xe8e2d2));
  const head = new THREE.BoxGeometry(0.34, 0.36, 0.5); head.translate(0, 0.78, 0.88); parts.push(tint(head, 0x4a4038));
  const earL = new THREE.BoxGeometry(0.3, 0.08, 0.14); earL.translate(-0.26, 0.98, 0.8); parts.push(tint(earL, 0x4a4038));
  const earR = new THREE.BoxGeometry(0.3, 0.08, 0.14); earR.translate(0.26, 0.98, 0.8); parts.push(tint(earR, 0x4a4038));
  for (const [lx, lz] of [[-0.28, 0.45], [0.28, 0.45], [-0.28, -0.45], [0.28, -0.45]] as const) {
    const leg = new THREE.BoxGeometry(0.14, 0.5, 0.14); leg.translate(lx, 0.25, lz); parts.push(tint(leg, 0xd8d0c0));
  }
  const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
  return geo ?? new THREE.BoxGeometry(1, 1, 1);
}

export class ShadowHerd implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private sheepBatch!: InstBatch;
  private sheep: Sheep[] = [];
  private drone = new THREE.Group();
  private rotors: THREE.Mesh[] = [];
  private shadow: InstHandle;
  private penRing: InstHandle;
  private gateRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private runT = 0; private elapsed = 0;
  private gy = 25.1;
  private sx = CX - 14; private sz = CZ + 14;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).shadowHerd = this;
    this.group.name = 'shadow-herd';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.resetSheep();
    this.shadow = inst.add('shadow', { x: this.sx, y: this.gy + 0.07, z: this.sz, scale: 2.4, color: 0x000000, owner: this.group });
    this.penRing = inst.add('ring', { x: PEN_X, y: this.groundY(PEN_X, PEN_Z) + 0.06, z: PEN_Z, scale: PEN_R, color: 0xffd23f, owner: this.group });
    this.gateRing = inst.add('ring', { x: GATE_X, y: this.groundY(GATE_X, GATE_Z) + 0.06, z: GATE_Z, scale: 3, color: 0x7ddb4a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shadowherd', name: 'SHADOW HERD', glyph: 'S', bg: '#3f7a34',
        rows: () => [
          { t: 'Shadow Herd', s: this.active ? `Penning sheep - ${this.pennedCount()}/10, ${Math.ceil(this.runT)}s left` : this.open() ? `08:00-18:00 - entry ${PAY.petty} dollars` : 'Opens 08:00', c: '#ffd23f' },
          { t: this.active ? 'Push the shadow from behind' : 'Steer the drone shadow', s: this.active ? 'Sheep flee the dark - never touch them' : `4 minutes, all 10 penned pays ${PAY.job} dollars, fast pays ${PAY.score}`, act: () => { if (!this.active) this.start(); } },
          { t: 'Herds won', s: `${this.wins}`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return this.gy; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private pennedCount(): number { let n = 0; for (const s of this.sheep) if (s.penned) n++; return n; }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  private build() {
    // displaced pasture slab so it hugs the hillside
    const geo = new THREE.PlaneGeometry(HALF * 2, HALF * 2, 10, 10);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) pos.setY(i, this.groundY(CX + pos.getX(i), CZ + pos.getZ(i)) + 0.04);
    geo.computeVertexNormals();
    const pasture = new THREE.Mesh(geo, mats.look('grass'));
    pasture.position.set(CX, 0, CZ); pasture.receiveShadow = true; pasture.castShadow = false; pasture.userData.noBatch = true;
    this.group.add(pasture);
    // fence: posts + two rails, one merged mesh
    const parts: THREE.BufferGeometry[] = [];
    const pushBox = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); if (ry) g.rotateY(ry);
      g.translate(x, this.groundY(x, z) + y, z); parts.push(tint(g, hex));
    };
    for (let i = -HALF; i <= HALF; i += 5) {
      pushBox(0.22, 1.15, 0.22, CX + i, 0.57, CZ - HALF - 0.5, 0x6b4f30);
      pushBox(0.22, 1.15, 0.22, CX + i, 0.57, CZ + HALF + 0.5, 0x6b4f30);
      pushBox(0.22, 1.15, 0.22, CX - HALF - 0.5, 0.57, CZ + i, 0x6b4f30);
      pushBox(0.22, 1.15, 0.22, CX + HALF + 0.5, 0.57, CZ + i, 0x6b4f30);
    }
    for (let i = -HALF; i < HALF; i += 5) {
      pushBox(5, 0.12, 0.12, CX + i + 2.5, 0.75, CZ - HALF - 0.5, 0x8a6a40);
      pushBox(5, 0.12, 0.12, CX + i + 2.5, 1.05, CZ - HALF - 0.5, 0x8a6a40);
      pushBox(5, 0.12, 0.12, CX + i + 2.5, 0.75, CZ + HALF + 0.5, 0x8a6a40);
      pushBox(5, 0.12, 0.12, CX + i + 2.5, 1.05, CZ + HALF + 0.5, 0x8a6a40);
      pushBox(0.12, 0.12, 5, CX - HALF - 0.5, 0.75, CZ + i + 2.5, 0x8a6a40);
      pushBox(0.12, 0.12, 5, CX - HALF - 0.5, 1.05, CZ + i + 2.5, 0x8a6a40);
      pushBox(0.12, 0.12, 5, CX + HALF + 0.5, 0.75, CZ + i + 2.5, 0x8a6a40);
      pushBox(0.12, 0.12, 5, CX + HALF + 0.5, 1.05, CZ + i + 2.5, 0x8a6a40);
    }
    const fenceGeo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (fenceGeo) {
      const fence = new THREE.Mesh(fenceGeo, mats.std({ vertexColors: true, roughness: 0.9 }));
      fence.castShadow = false; fence.receiveShadow = true; fence.matrixAutoUpdate = false; fence.updateMatrix();
      this.group.add(fence);
    }
    // quadcopter: merged body + arms, separate spinning rotors
    const dparts: THREE.BufferGeometry[] = [];
    const db = new THREE.BoxGeometry(0.9, 0.22, 0.9).toNonIndexed(); db.translate(0, 0, 0); dparts.push(tint(db, 0x22262b));
    const cam = new THREE.BoxGeometry(0.3, 0.2, 0.3).toNonIndexed(); cam.translate(0, -0.18, 0.35); dparts.push(tint(cam, 0x35e0ff));
    for (const [ax, az] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const arm = new THREE.BoxGeometry(1.1, 0.08, 0.12).toNonIndexed(); arm.rotateY(Math.atan2(az, ax)); arm.translate(ax * 0.75, 0.08, az * 0.75); dparts.push(tint(arm, 0x3a4048));
    }
    const dGeo = mergeGeometries(dparts, false); dparts.forEach((g) => g.dispose());
    if (dGeo) {
      const body = new THREE.Mesh(dGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
      body.castShadow = false; this.drone.add(body);
    }
    const rotorGeo = new THREE.CircleGeometry(0.55, 12).rotateX(-Math.PI / 2);
    const rotorMat = mats.basic({ color: 0x9fb4c8, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
    for (const [ax, az] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const r = new THREE.Mesh(rotorGeo, rotorMat);
      r.position.set(ax * 1.15, 0.18, az * 1.15); r.castShadow = false; this.drone.add(r); this.rotors.push(r);
    }
    this.drone.position.set(this.sx, this.gy + 9, this.sz);
    this.group.add(this.drone);
    // dressing
    props.add(this.group, 'stall', { x: GATE_X, z: GATE_Z, rotY: 0.6, text: 'SHADOW\nHERD', color: 0x3f7a34 });
    props.add(this.group, 'barrier', { x: CX - HALF - 3, z: CZ - HALF - 3, rotY: 0.4, color: 0xff8a2a });
    props.add(this.group, 'barrier', { x: CX + HALF + 3, z: CZ + HALF + 3, rotY: -0.5, color: 0xff8a2a });
    props.add(this.group, 'lamp', { x: CX - HALF - 2, z: CZ + 2, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + HALF + 2, z: CZ - 2, color: 0xffd23f });
    props.add(this.group, 'crates', { x: GATE_X + 3, z: GATE_Z - 1, rotY: 0.3 });
    props.add(this.group, 'sign', { x: PEN_X, z: PEN_Z - PEN_R - 1.5, rotY: Math.PI, text: 'THE PEN', color: 0xffd23f });
    // sheep: one instanced batch of 10
    if (!inst.hasKind('sheep')) inst.defineKind('sheep', sheepGeometry(), mats.std({ vertexColors: true, roughness: 0.95 }));
    this.sheepBatch = inst.batch('sheep', 10, { owner: this.group });
    this.herd = dress(this.sheepBatch, 'sheep', { owner: this.group });
  }

  private resetSheep() {
    this.sheep.length = 0;
    for (let i = 0; i < 10; i++) {
      const a = i * 2.399963 + 0.7, r = 4 + ((i * 37) % 11);
      this.sheep.push({ x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r, yaw: a, speed: 0, wanderT: 0, hold: 0, penned: false, moved: true, escapeCd: 0 });
    }
    for (const s of this.sheep) this.writeSheep(s);
  }

  private writeSheep(s: Sheep) {
    const i = this.sheep.indexOf(s);
    _q.setFromAxisAngle(_up, s.yaw);
    _m.compose(_p.set(s.x, this.groundY(s.x, s.z) + 0.02, s.z), _q, _s);
    this.sheepBatch.setMatrixAt(i, _m);
    s.moved = false;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('SHADOW HERD CLOSED', 'Opens 08:00 - 18:00'); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 > 36) { this.game.hud.toast('THE GATE', 'Stand at the stall by the pasture gate'); return; }
    if (!charge(this.game, PAY.petty, 'shadow herd entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.runT = RUN_SECS; this.elapsed = 0;
    this.sx = CX - 14; this.sz = CZ + 14;
    this.resetSheep();
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-herd', text: 'Push all 10 sheep into the pen with your shadow' });
    this.game.hud.toast('SHADOW HERD', 'A/D and W/S move the shadow - push from behind');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 1, CZ) }); } catch { /* audio optional */ }
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.penRing.setColor(0xffd23f);
    for (const s of this.sheep) { s.penned = false; s.hold = 0; s.moved = true; }
  }

  private finish(win: boolean) {
    const fast = win && this.elapsed < FAST_SECS;
    this.active = false; this.wins += win ? 1 : 0;
    if (win) {
      const pay = fast ? PAY.score : PAY.job;
      this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-herd' });
      this.game.bus.emit('cash', { amount: pay, reason: 'shadow herd pen' });
      this.game.hud.toast(fast ? 'BLAZING HERD' : 'ALL SHEEP PENNED', `+${pay} dollars${fast ? ' - under 2 minutes' : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-herd' });
      this.game.hud.toast('HERD TIME UP', `${this.pennedCount()}/10 penned - try again`);
    }
    this.setHud('');
    for (const s of this.sheep) { s.penned = false; s.hold = 0; s.moved = true; }
    this.penRing.setColor(0xffd23f);
  }

  private escapePenalty(s: Sheep) {
    s.escapeCd = 6;
    s.x = CX + (Math.random() - 0.5) * 20; s.z = CZ + (Math.random() - 0.5) * 20; s.penned = false; s.hold = 0; s.moved = true;
    let released = 0;
    for (let i = this.sheep.length - 1; i >= 0 && released < 2; i--) {
      if (this.sheep[i].penned && this.sheep[i] !== s) { this.sheep[i].penned = false; this.sheep[i].hold = 0; this.sheep[i].moved = true; released++; }
    }
    this.game.hud.toast('SHEEP OVER THE FENCE', released > 0 ? `Pen count -${released} - that one reached the road edge` : 'That one reached the road edge');
  }

  private stepSheep(s: Sheep, d: number) {
    if (s.escapeCd > 0) s.escapeCd -= d;
    if (s.penned) { s.speed = 0; return; }
    let flee = false;
    if (this.active) {
      const dx = s.x - this.sx, dz = s.z - this.sz, dist2 = dx * dx + dz * dz;
      if (dist2 < SHADOW_R * SHADOW_R && dist2 > 0.001) {
        const dist = Math.sqrt(dist2);
        const want = Math.atan2(dx / dist, dz / dist);
        let off = want - s.yaw; off = Math.atan2(Math.sin(off), Math.cos(off));
        s.yaw += off * Math.min(1, d * 6);
        s.speed = FLEE_SPEED; flee = true;
      }
    }
    if (!flee) {
      s.wanderT -= d;
      if (s.wanderT <= 0) { s.wanderT = 1.5 + Math.random() * 2.5; s.yaw += (Math.random() - 0.5) * 2.2; s.speed = Math.random() < 0.45 ? 0.7 : 0; }
      // separation: shy away from neighbours
      for (const o of this.sheep) {
        if (o === s) continue;
        const ox = s.x - o.x, oz = s.z - o.z, od = ox * ox + oz * oz;
        if (od < 1.2 && od > 0.001) { const l = Math.sqrt(od); s.x += (ox / l) * 0.6 * d; s.z += (oz / l) * 0.6 * d; }
      }
    }
    if (s.speed > 0) {
      s.x += Math.sin(s.yaw) * s.speed * d;
      s.z += Math.cos(s.yaw) * s.speed * d;
    }
    const ex = s.x - CX, ez = s.z - CZ;
    if (Math.abs(ex) > 22 || Math.abs(ez) > 22) {
      if (this.active && s.escapeCd <= 0) this.escapePenalty(s);
      else { s.x = CX + Math.max(-21, Math.min(21, ex)); s.z = CZ + Math.max(-21, Math.min(21, ez)); }
    }
    s.moved = true;
    // pen capture: hold inside 1 s
    if (this.active) {
      const px = s.x - PEN_X, pz = s.z - PEN_Z;
      if (px * px + pz * pz < PEN_R * PEN_R) {
        s.hold += d;
        if (s.hold >= 1 && !s.penned) {
          s.penned = true; s.speed = 0;
          this.game.hud.toast(`PENNED ${this.pennedCount()}/10`, this.pennedCount() === 10 ? 'All ten - herd complete' : 'Hold the shadow back - let it settle');
          if (this.pennedCount() === 10) this.finish(true);
        }
      } else s.hold = 0;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atGate = !this.game.player.vehicle && !this.game.dead && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 36;
    if (!this.active && atGate && this.open()) {
      (this.game as any).interact?.offer({
        id: 'shadow-herd-start', x: GATE_X, y: this.gy + 1, z: GATE_Z, r: 6, priority: 3,
        label: `Shadow Herd - ${PAY.petty} dollars entry, all 10 pays ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active) {
      this.runT -= d; this.elapsed += d;
      const ix = this.game.input.axis('KeyA', 'KeyD');
      const iz = this.game.input.axis('KeyS', 'KeyW');
      this.sx = Math.max(CX - 19.5, Math.min(CX + 19.5, this.sx + ix * SHADOW_SPEED * d));
      this.sz = Math.max(CZ - 19.5, Math.min(CZ + 19.5, this.sz + iz * SHADOW_SPEED * d));
      const mm = Math.floor(Math.max(0, this.runT) / 60), ss = Math.floor(Math.max(0, this.runT) % 60);
      this.setHud(`PENNED ${this.pennedCount()}/10 - ${mm}:${String(ss).padStart(2, '0')} left - push the shadow from behind`);
      if (this.runT <= 0) { this.finish(false); return; }
    } else {
      this.setHud(atGate && this.open() ? `SHADOW HERD - entry ${PAY.petty} dollars, all 10 pays ${PAY.job} dollars` : '');
    }
    for (const s of this.sheep) { this.stepSheep(s, d); if (s.moved) this.writeSheep(s); }
    // drone + its shadow
    const targetX = this.active ? this.sx : CX - 14;
    const targetZ = this.active ? this.sz : CZ + 14;
    this.drone.position.x += (targetX - this.drone.position.x) * Math.min(1, d * 3.5);
    this.drone.position.z += (targetZ - this.drone.position.z) * Math.min(1, d * 3.5);
    this.drone.position.y = this.groundY(this.drone.position.x, this.drone.position.z) + 9 + Math.sin(this.game.time * 1.7) * 0.25;
    this.drone.rotation.y += d * 0.4;
    for (const r of this.rotors) r.rotation.y += d * 30;
    this.shadow.set(this.drone.position.x, this.groundY(this.drone.position.x, this.drone.position.z) + 0.07, this.drone.position.z, 2.4);
    this.penRing.setColor(this.active && this.pennedCount() > 0 ? 0x3cdc5a : 0xffd23f);
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, penned: this.pennedCount(), timeLeft: Math.max(0, Math.ceil(this.runT)), open: this.open(), shadow: { x: Math.round(this.sx), z: Math.round(this.sz) } }; }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.sheepBatch?.dispose();
    this.shadow.remove(); this.penRing.remove(); this.gateRing.remove();
    this.hud?.remove();
    delete (this.game as any).shadowHerd;
  }
}
