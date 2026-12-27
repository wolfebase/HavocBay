import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

// clearing: 52
// The fun is: luck is the load - every crate you keep raises the next payout and
// the sway together, so you push your luck and bank before the stack tips.
const CX = -960, CZ = -1690, GY = 40.1, NEAR = 300;
const RUN_TIME = 150, MAX_KEPT = 6, TIP_AT = 1.25;
const STACK_Z = CZ - 5, BANK_X = CX + 8, BANK_Z = CZ + 3.5;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1.4, 1.4, 1.4);
const _c = new THREE.Color();

interface Crate { x: number; y: number; z: number; tx: number; ty: number; tz: number; yaw: number; tilt: number; stacked: boolean; dirty: boolean }

export class NorthForestDeliverySpill implements System {
  static anchor = { x: CX, z: CZ, r: 52 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private kept = 0;
  private pot = 0;
  private sway = 0;
  private crates: Crate[] = [];
  private batch: InstBatch | null = null;
  private van: Vehicle | null = null;
  private runProps: THREE.Group[] = [];
  private ring: ReturnType<typeof inst.add> | null = null;
  private lampMat = mats.unique({ color: 0x331a00, emissive: 0xffb020, emissiveIntensity: 0.7 });
  private mergedGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).northForestDeliverySpill = this;
    this.group.name = 'north-forest-delivery-spill';
    this.game.gfx.scene.add(this.group);
    // At rest: only the gold SPILL sign and one small ring.
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.group, 'sign', { x: CX, y: GY, z: CZ - 10, rotY: Math.PI, text: 'SPILL', color: 0xd8a41e });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.buildFront();
    this.buildLamp();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'Spill lost'); });
  }

  busy() { return this.active; }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    _e.set(rx, ry, rz); _q.setFromEuler(_e);
    g.applyMatrix4(_m.compose(_v.set(x, y, z), _q, new THREE.Vector3(1, 1, 1)));
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    _c.setHex(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const WOOD = 0x8a5a34, DARK = 0x5e3d20, STONE = 0x8f8c84, RUST = 0xa8451c, GOLD = 0xd8a41e;
    // Timber spill front: posts, beams, braces and a crate rail.
    for (const dx of [-11, -5.5, 0, 5.5, 11]) this.part(parts, 0.45, 3.6, 0.45, CX + dx, GY + 1.8, CZ - 8, 0, 0, 0, dx % 11 === 0 ? DARK : WOOD);
    this.part(parts, 23.5, 0.5, 0.5, CX, GY + 3.5, CZ - 8, 0, 0, 0, DARK);
    this.part(parts, 23.5, 0.45, 0.45, CX, GY + 1.55, CZ - 8, 0, 0, 0, WOOD);
    this.part(parts, 12, 0.35, 0.35, CX - 5.5, GY + 2.6, CZ - 8, 0, 0, 0.55, WOOD);
    this.part(parts, 12, 0.35, 0.35, CX + 5.5, GY + 2.6, CZ - 8, 0, 0, -0.55, WOOD);
    // Gold trim + stone footings.
    this.part(parts, 23.5, 0.18, 0.18, CX, GY + 3.75, CZ - 7.7, 0, 0, 0, GOLD);
    for (const dx of [-11, -5.5, 0, 5.5, 11]) this.part(parts, 1.1, 0.5, 1.1, CX + dx, GY + 0.25, CZ - 8, 0, 0, 0, STONE);
    // Crate rail running east from the front.
    for (let i = 0; i < 6; i++) this.part(parts, 0.4, 0.9, 0.4, CX - 9 + i * 3.4, GY + 0.45, CZ - 3.5, 0, 0, 0, DARK);
    this.part(parts, 19, 0.35, 0.35, CX - 1.5, GY + 0.95, CZ - 3.5, 0, 0, 0, WOOD);
    this.part(parts, 19, 0.3, 0.3, CX - 1.5, GY + 1.55, CZ - 3.5, 0, 0, 0, DARK);
    // Tipped van body (static shell; the real van only appears during a run).
    this.part(parts, 4.8, 1.9, 2.0, CX - 7, GY + 1.05, CZ - 3.5, 0, 0.15, 0.55, RUST);
    this.part(parts, 1.6, 1.5, 1.9, CX - 9.6, GY + 0.85, CZ - 3.5, 0, 0.15, -0.3, 0x7a3010);
    this.part(parts, 4.8, 0.25, 2.1, CX - 7, GY + 1.95, CZ - 3.5, 0, 0.15, 0.55, GOLD);
    this.part(parts, 0.5, 0.5, 0.5, CX - 5.4, GY + 0.25, CZ - 3.5, 0, 0, 0, STONE);
    this.part(parts, 0.5, 0.5, 0.5, CX - 8.6, GY + 0.25, CZ - 3.5, 0, 0, 0, STONE);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo; this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildLamp() {
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 3.2, 8).toNonIndexed();
    const headGeo = new THREE.BoxGeometry(0.55, 0.35, 0.55).toNonIndexed();
    this.myGeos.push(poleGeo, headGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x3a3d42, roughness: 0.6, metalness: 0.7 }));
    pole.position.set(CX - 11, GY + 1.6, CZ - 1); pole.castShadow = false;
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX - 11, GY + 3.35, CZ - 1); head.castShadow = false;
    this.runGroup.add(pole, head);
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'spill entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to risk`); return; }
    this.cleanupRun();
    this.active = true;
    this.runGroup.visible = true;
    this.timeLeft = RUN_TIME; this.kept = 0; this.pot = 0; this.sway = 0;
    this.spawnRun();
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-delivery-spill', text: 'Keep crates, bank before the tip' });
    this.game.hud.toast('SPILL LIVE', `Keep crates - next +${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: _v.set(CX, GY + 1, CZ) });
  }

  stop() { if (this.active) this.finish(false, 'Spill over'); }

  private spawnRun() {
    const v = this.game.spawnVehicle('delivery', new THREE.Vector3(CX - 14, GY + 0.9, CZ + 2), Math.PI / 2, 0xd87a22);
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    this.van = v;
    this.runProps.push(
      props.add(this.runGroup, 'stall', { x: CX - 9, y: GY, z: CZ + 6, rotY: 0.2, text: 'SPILL', color: 0xd8a41e }),
      props.add(this.runGroup, 'desk', { x: BANK_X, y: GY, z: BANK_Z, text: 'BANK', color: 0xd8a41e }),
      props.add(this.runGroup, 'cones', { x: CX + 3, y: GY, z: CZ + 8, rotY: Math.PI / 2 }),
      props.add(this.runGroup, 'floodlight', { x: CX + 12, y: GY, z: CZ - 6, rotY: -0.5, color: 0xffb020 }),
    );
    // Six stack crates (pyramid) + six loose crates on the rail / ground.
    const homes: [number, number, number][] = [
      [CX - 3, GY + 0.7, STACK_Z], [CX - 1.5, GY + 0.7, STACK_Z], [CX, GY + 0.7, STACK_Z],
      [CX - 2.2, GY + 2.1, STACK_Z], [CX - 0.8, GY + 2.1, STACK_Z], [CX - 1.5, GY + 3.5, STACK_Z],
      [CX - 9, GY + 1.8, CZ - 3.5], [CX - 5.6, GY + 1.8, CZ - 3.5], [CX - 2.2, GY + 1.8, CZ - 3.5],
      [CX + 1.2, GY + 0.7, CZ - 2], [CX + 4.5, GY + 0.7, CZ - 2], [CX + 7.5, GY + 0.7, CZ - 2],
    ];
    this.crates.length = 0;
    for (let i = 0; i < homes.length; i++) {
      const h = homes[i];
      this.crates.push({ x: h[0], y: h[1], z: h[2], tx: h[0], ty: h[1], tz: h[2], yaw: i * 0.17 - 0.5, tilt: 0, stacked: i < 6, dirty: true });
    }
    this.batch = inst.batch('box', homes.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 1.4, 1.4) });
    for (let i = 0; i < this.crates.length; i++) this.writeCrate(i);
  }

  private writeCrate(i: number) {
    const c = this.crates[i]; if (!c || !this.batch) return;
    _e.set(c.tilt, c.yaw, 0, 'YXZ'); _q.setFromEuler(_e);
    _m.compose(_v.set(c.x, c.y, c.z), _q, _s);
    this.batch.setMatrixAt(i, _m);
    c.dirty = false;
  }

  private keepCrate() {
    if (!this.active || this.kept >= MAX_KEPT) return;
    const stackOrder = [5, 4, 3, 2, 1, 0];
    const c = this.crates[stackOrder[this.kept]]; if (!c) return;
    this.kept++;
    const gain = PAY.petty * this.kept;
    this.pot += gain;
    let bonus = false;
    if (this.kept >= MAX_KEPT) { this.pot += PAY.job; bonus = true; }
    this.sway += 0.2;
    c.stacked = false;
    c.tx = BANK_X + ((this.kept - 1) % 2) * 1.6;
    c.tz = BANK_Z + Math.floor(((this.kept - 1) % 4) / 2) * 1.6;
    c.ty = GY + 0.7 + Math.floor((this.kept - 1) / 4) * 1.4;
    const p = this.game.player.position;
    const onLane = Math.abs(p.x + 984) < 9 || Math.abs(p.z + 1640) < 9 || Math.abs(p.z + 1722) < 9;
    if (onLane) { this.game.wanted.addHeat(30); this.game.hud.toast('CRATE ON THE LANE', 'Heat rising'); }
    this.game.hud.toast(`CRATE KEPT ${this.kept}/${MAX_KEPT}`, `+${gain} dollars${bonus ? ` - job bonus +${PAY.job}` : ''} - pot ${this.pot}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _v.set(c.x, GY + 1, c.z) });
  }

  private tip() {
    const lost = this.pot;
    this.timeLeft -= 10; this.kept = 0; this.pot = 0; this.sway = 0;
    // Kept crates slide back onto the stack; the stack settles.
    for (let i = 0; i < 6; i++) {
      const c = this.crates[i]; if (!c) continue;
      c.stacked = true; c.tx = c.x; c.ty = c.y; c.tz = c.z;
      const homesX = [-3, -1.5, 0, -2.2, -0.8, -1.5];
      c.tx = CX + homesX[i]; c.ty = GY + 0.7 + (i >= 3 ? 1.4 : 0) + (i === 5 ? 1.4 : 0); c.tz = STACK_Z; c.dirty = true;
    }
    this.game.wanted.addHeat(50);
    this.game.hud.toast('THE STACK TIPPED', `${lost} dollars gone - 10 seconds, a crate hit the lane`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, GY + 1, STACK_Z) });
    if (this.timeLeft <= 0) this.finish(false, 'Time up - pot lost');
  }

  private bank() {
    if (!this.active || this.kept === 0) return;
    const paid = this.pot;
    this.game.bus.emit('cash', { amount: paid, reason: 'spill banked' });
    this.game.hud.toast('BANKED BEFORE THE TIP', `+${paid} dollars for ${this.kept} crates`);
    this.finish(true, 'Banked');
  }

  private finish(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok && this.pot > 0) this.game.hud.toast(msg, `Pot lost: ${this.pot} dollars`);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'north-forest-delivery-spill' });
    this.cleanupRun();
    this.setHud('');
  }

  private cleanupRun() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
    for (const p of this.runProps) this.runGroup.remove(p);
    this.runProps.length = 0;
    this.runGroup.visible = false;
    if (this.batch) { this.batch.dispose(); this.batch = null; }
    this.crates.length = 0;
    this.kept = 0; this.pot = 0; this.sway = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = this.active
      ? 1.1 + this.sway * 2.4 + Math.sin(this.game.time * 7) * 0.35
      : 0.65 + Math.sin(this.game.time * 1.5) * 0.15;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        this.setHud('SPILL - risk crates, bank before the tip');
        (this.game as any).interact?.offer({
          id: 'north-forest-delivery-spill-start', x: CX, y: GY + 1, z: CZ, r: 6, priority: 3,
          label: `Start spill - ${PAY.petty} dollars in, 150 seconds`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Time up'); return; }
    if (this.kept > 0) {
      this.sway += d * (0.08 + this.kept * 0.04) - d * 0.04;
      if (this.sway >= TIP_AT) { this.tip(); if (!this.active) return; }
    } else this.sway = Math.max(0, this.sway - d * 0.4);
    // Crates glide to their targets; the stack sways with the load.
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i]; if (!c) continue;
      let moved = false;
      if (Math.abs(c.x - c.tx) > 0.02 || Math.abs(c.y - c.ty) > 0.02 || Math.abs(c.z - c.tz) > 0.02) {
        const k = Math.min(1, d * 7);
        c.x += (c.tx - c.x) * k; c.y += (c.ty - c.y) * k; c.z += (c.tz - c.z) * k; moved = true;
      }
      const wantTilt = c.stacked ? this.sway * 0.35 : 0;
      const wantX = c.stacked ? CX + (c.tx - CX) + this.sway * 0.7 : c.x;
      if (c.stacked) { c.x = wantX; c.tilt = wantTilt; moved = true; }
      if (moved || c.dirty) this.writeCrate(i);
    }
    this.setHud(`POT ${this.pot} dollars - ${this.kept}/${MAX_KEPT} crates - ${Math.ceil(this.timeLeft)}s - tip risk ${Math.min(99, Math.round(this.sway * 80))}%`);
    this.game.frameBlips.push(this.blip);
    if (!onFoot) return;
    const next = PAY.petty * (this.kept + 1);
    (this.game as any).interact?.offer({
      id: 'north-forest-delivery-spill-keep', x: CX - 1.5, y: GY + 1.5, z: STACK_Z, r: 4.5, priority: 8,
      label: this.kept >= MAX_KEPT ? 'Stack full - bank now' : `Keep a crate - next +${next} dollars`,
      act: () => this.keepCrate(),
    });
    if (this.kept > 0) {
      (this.game as any).interact?.offer({
        id: 'north-forest-delivery-spill-bank', x: BANK_X, y: GY + 1, z: BANK_Z, r: 4.5, priority: 9,
        label: `Bank now - ${this.pot} dollars`,
        act: () => this.bank(),
      });
    }
  }

  debug() { return { active: this.active, visible: this.group.visible, kept: this.kept, pot: this.pot, sway: Math.round(this.sway * 100) / 100, timeLeft: Math.max(0, Math.round(this.timeLeft)) }; }

  dispose() {
    this.disposed = true;
    this.cleanupRun();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).northForestDeliverySpill;
  }
}
