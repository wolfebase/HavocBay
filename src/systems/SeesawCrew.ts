import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 710, CZ = 274;
const NEAR = 300;
const PIVOT_Y = 0.95;
const OPEN_H = 9, CLOSE_H = 19;
const RUN_LEN = 240;
const LEVEL_RAD = 0.09;
const SPILL_RAD = 0.436;
const HALF = 2.6;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

interface Crate { state: 'ground' | 'plank' | 'held' | 'spill'; s: number; x: number; z: number; w: number; rotY: number; spillT: number }
interface Crew { m: CharacterModel; hx: number; hz: number; yaw: number }

export class SeesawCrew implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private plank = new THREE.Group();
  private cratesBatch!: InstBatch;
  private ring!: InstHandle;
  private crew: Crew[] = [];
  private crates: Crate[] = [];
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private angle = 0;
  private angleV = 0;
  private playerS = 0;
  private levelT = 0;
  private paid60 = false;
  private paid90 = false;
  private pedTimer = 10;
  private pedIdx = -1;
  private pedS = 0;
  private pedHold = 0;
  private spillCd = 0;
  private cratesDirty = true;
  private wasLevel = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).seesawCrew = this;
    this.group.name = 'seesaw-crew';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeCrew();
    this.makeCrates();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(15, 0.14, 9), mats.look('concrete'));
    slab.position.set(CX, 0.07, CZ); slab.receiveShadow = true; slab.matrixAutoUpdate = false; slab.updateMatrix();
    this.group.add(slab);
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) {
      const leg = new THREE.BoxGeometry(0.28, PIVOT_Y, 1.5).toNonIndexed();
      leg.translate(CX + sx * 1.1, PIVOT_Y / 2, CZ);
      parts.push(leg);
    }
    const brace = new THREE.BoxGeometry(2.5, 0.22, 0.24).toNonIndexed();
    brace.translate(CX, PIVOT_Y + 0.12, CZ);
    parts.push(brace);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3d4a55, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.plank.position.set(CX, PIVOT_Y, CZ);
    const board = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.18, 1.15), mats.look('wood'));
    board.castShadow = false; board.receiveShadow = true;
    this.plank.add(board);
    for (const sx of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 1.3), mats.unique({ color: 0xffd23f, roughness: 0.5, emissive: 0xffaa00, emissiveIntensity: 0.35 }));
      cap.position.set(sx * 2.9, 0.05, 0);
      this.plank.add(cap);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 1.4, 12).rotateX(Math.PI / 2), mats.std({ color: 0x222222, roughness: 0.4, metalness: 0.7 }));
    this.plank.add(hub);
    this.group.add(this.plank);
    props.add(this.group, 'stall', { x: CX - 9, z: CZ, rotY: 0.12, text: 'SEESAW\nCREW', color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX - 11, z: CZ + 5, rotY: -0.2, color: 0xc98a3a });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ + 5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ - 5, rotY: -0.6, color: 0xfff2cc });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ + 3.4, rotY: 0.4, color: 0xff6a2a });
  }

  private makeCrew() {
    const homes: [number, number, number][] = [
      [CX - 8, CZ - 4, 0.6], [CX - 8, CZ + 4, -0.5], [CX + 8, CZ - 4, 2.7], [CX + 8, CZ + 4, -2.8], [CX - 5, CZ + 7, 0.1], [CX + 5, CZ - 7, 3.1],
    ];
    for (let i = 0; i < homes.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11)); } catch { /* default look */ }
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.position.set(homes[i][0], 0, homes[i][1]);
      m.object.rotation.y = homes[i][2];
      this.group.add(m.object);
      this.crew.push({ m, hx: homes[i][0], hz: homes[i][1], yaw: homes[i][2] });
    }
  }

  private makeCrates() {
    const homes: [number, number, number][] = [
      [CX - 3.8, CZ + 1.7, 0.3], [CX - 3.8, CZ - 1.7, -0.4], [CX + 3.8, CZ + 1.7, 0.2], [CX + 3.8, CZ - 1.7, -0.3],
    ];
    for (let i = 0; i < 4; i++) this.crates.push({ state: 'ground', s: 0, x: homes[i][0], z: homes[i][1], w: 0.55 + i * 0.07, rotY: homes[i][2], spillT: 0 });
    this.cratesBatch = inst.batch('box', 4, { owner: this.group, color: 0xc98a3a });
    this.syncCrates(true);
  }

  private plankY(s: number): number { return PIVOT_Y - s * Math.sin(this.angle); }

  private syncCrates(force = false) {
    if (!force && !this.cratesDirty) return;
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      if (c.state === 'plank') _v.set(CX + c.s * Math.cos(this.angle), this.plankY(c.s) + 0.45, CZ);
      else if (c.state === 'held') _v.set(CX + this.playerS * Math.cos(this.angle), this.plankY(this.playerS) + 1.0, CZ + 0.55);
      else _v.set(c.x, 0.45, c.z);
      _e.set(0, c.rotY, c.state === 'plank' ? -this.angle : 0);
      _q.setFromEuler(_e);
      _s.setScalar(0.85);
      _m.compose(_v, _q, _s);
      this.cratesBatch.setMatrixAt(i, _m);
    }
    this.cratesDirty = false;
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: _v.set(CX, 1.5, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.running) return;
    if (!this.isOpen()) { this.game.hud.toast('SEESAW CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'seesaw entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.timeLeft = RUN_LEN; this.angle = 0; this.angleV = 0; this.playerS = 0;
    this.levelT = 0; this.paid60 = false; this.paid90 = false; this.pedTimer = 10; this.pedHold = 0; this.pedIdx = -1; this.spillCd = 0;
    this.resetCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'seesaw-crew', text: 'Keep the plank level' });
    this.game.hud.toast('SEESAW CREW', 'Walk A/D - crate with E');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private resetCrates() {
    const homes: [number, number, number][] = [
      [CX - 3.8, CZ + 1.7, 0.3], [CX - 3.8, CZ - 1.7, -0.4], [CX + 3.8, CZ + 1.7, 0.2], [CX + 3.8, CZ - 1.7, -0.3],
    ];
    for (let i = 0; i < 4; i++) Object.assign(this.crates[i], { state: 'ground', s: 0, x: homes[i][0], z: homes[i][1], rotY: homes[i][2], spillT: 0 });
    this.cratesDirty = true;
  }

  stop() { this.endRun(false); }

  private endRun(paid: boolean) {
    if (!this.running) return;
    this.running = false; this.pedHold = 0; this.pedIdx = -1;
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'seesaw-crew' });
    this.setHud('');
    this.restoreCrew();
  }

  private restoreCrew() {
    for (const c of this.crew) { c.m.object.position.set(c.hx, 0, c.hz); c.m.object.rotation.y = c.yaw; }
  }

  private toggleCrate() {
    if (!this.running) return;
    const held = this.crates.find((c) => c.state === 'held');
    if (held) {
      held.state = 'plank'; held.s = this.playerS; held.rotY = (Math.random() - 0.5) * 0.3;
      this.cratesDirty = true;
      this.game.hud.toast('CRATE DOWN', `Weight on the ${held.s >= 0 ? 'right' : 'left'} side`);
      this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
      return;
    }
    let best: Crate | null = null; let bd = 1.6;
    for (const c of this.crates) {
      if (c.state === 'plank' && Math.abs(c.s - this.playerS) < bd) { bd = Math.abs(c.s - this.playerS); best = c; }
      else if (c.state === 'ground' && Math.hypot(c.x - (CX + this.playerS), c.z - CZ) < 3.2 && !best) best = c;
    }
    if (best) { best.state = 'held'; this.cratesDirty = true; this.game.hud.toast('CRATE LIFTED', 'Hold E again to drop it'); this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg'); }
  }

  private spill(side: number) {
    let any = false;
    for (const c of this.crates) {
      if (c.state === 'plank' && Math.sign(c.s) === side) {
        c.state = 'spill'; c.spillT = 5; c.x = CX + side * 4.6; c.z = CZ + (Math.random() - 0.5) * 2; c.rotY = Math.random() * 0.8;
        any = true;
      }
    }
    if (!any) return;
    const lost = takeUpTo(this.game, PAY.petty, 'seesaw spill');
    this.game.hud.toast('SPILLED!', lost > 0 ? `${lost} dollars lost` : 'Crates rolled off the plank');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    this.cratesDirty = true;
  }

  private stepCrew(d: number) {
    this.pedTimer -= d;
    if (this.pedTimer <= 0) {
      this.pedTimer = 10;
      let idx = (Math.random() * this.crew.length) | 0;
      if (idx === this.pedIdx) idx = (idx + 1) % this.crew.length;
      this.pedIdx = idx;
      this.pedS = (Math.random() < 0.5 ? -1 : 1) * 2.2;
      this.pedHold = 6;
    }
    if (this.pedHold > 0 && this.pedIdx >= 0) {
      this.pedHold -= d;
      const c = this.crew[this.pedIdx];
      c.m.object.position.set(CX + this.pedS * Math.cos(this.angle), this.plankY(this.pedS), CZ);
      c.m.object.rotation.y = this.pedS > 0 ? -Math.PI / 2 : Math.PI / 2;
      if (this.pedHold <= 0) { c.m.object.position.set(c.hx, 0, c.hz); c.m.object.rotation.y = c.yaw; this.pedIdx = -1; }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.endRun(false); return; }
    if (this.isOpen()) this.game.frameBlips.push(this.blip);
    for (const c of this.crew) c.m.update(d);
    if (!this.running) {
      this.angleV += (-this.angle * 2.2 - this.angleV * 2) * d;
      this.angle += this.angleV * d;
      this.plank.rotation.z = -this.angle;
      this.syncCrates();
      const p = this.game.player.position;
      const close = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
      if (close && !this.game.player.vehicle && !this.game.dead && this.isOpen()) {
        (this.game as any).interact?.offer({
          id: 'seesaw-crew', x: CX, y: 1, z: CZ, r: 10, priority: 3,
          label: `Run the Seesaw - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      } else if (close && !this.isOpen()) this.setHud(`Seesaw opens ${OPEN_H}:00 to ${CLOSE_H}:00`);
      else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Level for ${Math.floor(this.levelT)}s`); this.endRun(true); return; }
    if (this.game.player.vehicle || this.game.dead) { this.endRun(false); return; }
    const move = this.game.input.axis('KeyA', 'KeyD');
    this.playerS = THREE.MathUtils.clamp(this.playerS + move * 3.4 * d, -HALF, HALF);
    const p = this.game.player.position;
    p.set(CX + this.playerS * Math.cos(this.angle), this.plankY(this.playerS) + 0.1, CZ);
    this.game.player.facing = this.playerS >= 0 ? Math.PI / 2 : -Math.PI / 2;
    let moment = this.playerS * 1.0;
    for (const c of this.crates) if (c.state === 'plank') moment += c.w * c.s;
    if (this.pedHold > 0 && this.pedIdx >= 0) moment += 0.7 * this.pedS;
    this.angleV += (moment * 0.9 - this.angle * 2.2 - this.angleV * 1.6) * d;
    this.angle = THREE.MathUtils.clamp(this.angle + this.angleV * d, -0.6, 0.6);
    this.plank.rotation.z = -this.angle;
    this.cratesDirty = true;
    this.stepCrew(d);
    this.spillCd -= d;
    if (Math.abs(this.angle) > SPILL_RAD && this.spillCd <= 0) { this.spillCd = 3; this.spill(Math.sign(this.angle)); }
    for (const c of this.crates) if (c.state === 'spill') { c.spillT -= d; if (c.spillT <= 0) { c.state = 'ground'; this.cratesDirty = true; } }
    const level = Math.abs(this.angle) < LEVEL_RAD;
    if (level !== this.wasLevel) { this.wasLevel = level; this.ring.setColor(level ? 0x3cdc5a : 0xffd23f); }
    if (level) {
      this.levelT += d;
      if (!this.paid60 && this.levelT >= 60) { this.paid60 = true; this.game.bus.emit('cash', { amount: PAY.job, reason: 'seesaw level 60s' }); this.game.hud.toast('LEVEL 60s', `+${PAY.job} dollars`); }
      if (!this.paid90 && this.levelT >= 90) { this.paid90 = true; this.game.bus.emit('cash', { amount: PAY.score, reason: 'seesaw level 90s' }); this.game.hud.toast('LEVEL 90s', `+${PAY.score} dollars`); }
    }
    (this.game as any).interact?.offer({
      id: 'seesaw-crew-crate', x: CX, y: 1, z: CZ, r: 12, priority: 4, hold: 0.5,
      label: this.crates.some((c) => c.state === 'held') ? 'Drop crate' : 'Pick up crate',
      act: () => this.toggleCrate(),
    });
    this.setHud(`SEESAW Level ${Math.floor(this.levelT)}s - ${Math.ceil(this.timeLeft)}s - ${Math.round(Math.abs(this.angle) * 57.3)}deg`);
    this.syncCrates();
  }

  busy() { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, angle: +this.angle.toFixed(3),
      levelT: Math.floor(this.levelT), timeLeft: Math.ceil(this.timeLeft), playerS: +this.playerS.toFixed(2),
      crates: this.crates.map((c) => c.state).join(','), crew: this.crew.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.hud?.remove();
    this.ring.remove();
    this.cratesBatch.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).seesawCrew;
  }
}
