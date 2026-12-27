import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1031, CZ = -319, GY_FALLBACK = 2.9;
const NEAR = 300, RUN_TIME = 240, NESTS = 4, PANIC_TIME = 2, CALM_TIME = 3.5;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

type HenState = 'calm' | 'panic' | 'return' | 'calming';
interface Hen {
  model: CharacterModel;
  hx: number; hz: number;       // home (nest)
  x: number; z: number; yaw: number;
  state: HenState; stateT: number;
  tx: number; tz: number;       // wander / flee target
  speed: number; peck: number; phase: number;
}

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, color = 0x8a8f96): THREE.BufferGeometry {
  const g = geo.clone();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return tint(g.toNonIndexed(), color);
}

export class HenHouseHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gy = GY_FALLBACK;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private eggs = 0;
  private startled = 0;
  private paid = false;
  private hens: Hen[] = [];
  private eggTaken: boolean[] = [false, false, false, false];
  private rings!: InstBatch;
  private eggBatch!: InstBatch;
  private geo: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).henHouseHeist = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.name = 'hen-house-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.makeHens();
    this.rings = inst.batch('ring', NESTS, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    this.eggBatch = inst.batch('sphere', NESTS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.24, 0.3, 0.24) });
    this.layoutMarkers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    // dirt yard pad
    parts.push(part(new THREE.CylinderGeometry(16, 16, 0.12, 28), CX, gy + 0.06, CZ, 0, 0, 0, 0x9a7d52));
    // hen house: walls, gable roof, door, window, perch, nest boxes (one merged mesh)
    const HX = CX - 9, HZ = CZ - 7;
    parts.push(part(new THREE.BoxGeometry(7, 2.6, 5), HX, gy + 1.3, HZ, 0, 0, 0, 0xd8c9a3));
    parts.push(part(new THREE.BoxGeometry(7.4, 0.3, 5.4), HX, gy + 2.75, HZ, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.ConeGeometry(5.6, 2.2, 4), HX, gy + 3.9, HZ, 0, Math.PI / 4, 0, 0xb03a2a));
    parts.push(part(new THREE.BoxGeometry(0.2, 0.7, 0.2), HX, gy + 5.2, HZ, 0, 0, 0, 0x6b4a22));
    parts.push(part(new THREE.BoxGeometry(1.4, 2.0, 0.15), HX, gy + 1.0, HZ + 2.55, 0, 0, 0, 0x5a3a1e));
    parts.push(part(new THREE.BoxGeometry(1.1, 1.1, 0.15), HX + 2.2, gy + 1.6, HZ + 2.55, 0, 0, 0, 0x2e2a26));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.1), HX + 2.2, gy + 1.6, HZ + 2.6, 0, 0, 0, 0xffe9a0));
    parts.push(part(new THREE.BoxGeometry(4.6, 0.18, 0.3), HX, gy + 1.15, HZ + 2.9, 0, 0, 0, 0x8a6a3a)); // perch
    parts.push(part(new THREE.BoxGeometry(1.5, 0.8, 1.2), HX - 2.2, gy + 0.4, HZ + 3.2, 0, 0.2, 0, 0x7a5f38)); // nest box
    parts.push(part(new THREE.BoxGeometry(1.5, 0.8, 1.2), HX + 2.2, gy + 0.4, HZ + 3.2, 0, -0.15, 0, 0x7a5f38));
    // fence posts ring (open gate on +z, keep lanes free: lot is off-road)
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const fx = CX + Math.cos(a) * 15, fz = CZ + Math.sin(a) * 13;
      if (Math.abs(fx - (CX + 13)) < 3 && Math.abs(fz - (CZ + 9)) < 3) continue;
      parts.push(part(new THREE.BoxGeometry(0.22, 1.2, 0.22), fx, gy + 0.6, fz, 0, 0, 0, 0x6b4a22));
    }
    parts.push(part(new THREE.BoxGeometry(0.6, 0.6, 0.6), CX + 3, gy + 0.3, CZ + 12, 0, 0.4, 0, 0x8a5a2a)); // hay bale
    parts.push(part(new THREE.BoxGeometry(0.6, 0.6, 0.6), CX + 4.2, gy + 0.3, CZ + 11.2, 0, -0.2, 0, 0x9a6a32));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.geo.push(geo);
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: CX + 13, y: gy, z: CZ + 9, rotY: -Math.PI / 2, text: 'HEN HOUSE\nHEIST', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 13, y: gy, z: CZ - 4, rotY: 0.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 14, y: gy, z: CZ + 6, rotY: 0.6, color: 0xfff2b0 });
    props.add(this.group, 'neon', { x: HX, y: gy + 3.4, z: HZ + 2.7, rotY: 0, text: 'EGGS', color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX + 11, y: gy, z: CZ + 6, rotY: 0.3, color: 0x8a6a3a });
  }

  private makeHens() {
    const homes: [number, number][] = [[CX - 2, CZ + 4], [CX + 8, CZ + 2], [CX - 1, CZ - 13], [CX + 10, CZ - 11]];
    homes.forEach((h, i) => {
      const female = i % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man'], null, 0.55);
      model.applyLook(randomLook('casual', female, () => 0.35 + i * 0.13));
      model.whenReady.then(() => { model.play('idle', 0); model.setTint(0xf5efe0); }).catch(() => {});
      model.object.position.set(h[0], this.gy, h[1]);
      this.group.add(model.object);
      this.hens.push({ model, hx: h[0], hz: h[1], x: h[0], z: h[1], yaw: i * 1.7, state: 'calm', stateT: 0, tx: h[0], tz: h[1], speed: 0, peck: Math.random() * 6, phase: i * 1.3 });
    });
  }

  private layoutMarkers() {
    for (let i = 0; i < NESTS; i++) {
      const h = this.hens[i];
      _m.makeTranslation(h.hx, this.gy + 0.06, h.hz);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x66ff99));
      _m.makeTranslation(h.hx, this.gy + 0.35, h.hz);
      this.eggBatch.setMatrixAt(i, _m);
      this.eggBatch.setColorAt(i, _c.setHex(0xfff3c4));
    }
  }

  private refreshMarkers() {
    for (let i = 0; i < NESTS; i++) {
      const h = this.hens[i];
      const col = this.eggTaken[i] ? 0x888888 : h.state === 'calm' ? 0x66ff99 : 0xff4433;
      this.rings.setColorAt(i, _c.setHex(col));
      if (this.eggTaken[i]) {
        _m.makeScale(0.001, 0.001, 0.001);
        this.eggBatch.setMatrixAt(i, _m);
      } else {
        _m.makeTranslation(h.hx, this.gy + 0.35, h.hz);
        this.eggBatch.setMatrixAt(i, _m);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  busy() { return this.active; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'hen house heist entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true; this.timeLeft = RUN_TIME; this.eggs = 0; this.startled = 0; this.paid = false;
    this.eggTaken = [false, false, false, false];
    for (const h of this.hens) { h.state = 'calm'; h.stateT = 0; h.x = h.hx; h.z = h.hz; h.speed = 0; }
    this.refreshMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'hen-house-heist', text: 'Take 4 eggs - hens are the alarm' });
    this.game.hud.toast('HEN HOUSE HEIST', `4 eggs in 4 minutes - sneak, do not startle the hens`);
  }

  stop(pay = true) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (pay && this.eggs >= NESTS && !this.paid) {
      this.paid = true;
      const clean = this.startled === 0;
      const amount = clean ? PAY.score : PAY.heist;
      this.game.bus.emit('cash', { amount, reason: clean ? 'hen house heist, silent' : 'hen house heist' });
      this.game.hud.toast(clean ? 'SILENT HEIST!' : 'EGGS HAUL!', `All 4 eggs +${amount} dollars${clean ? ' - no hen startled' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'hen-house-heist', text: `Hen house heist - ${this.eggs} eggs, ${this.startled} hens startled` });
    } else if (pay && this.eggs > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hen-house-heist', text: `Hen house heist ended - ${this.eggs} eggs` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hen-house-heist', text: 'Hen house heist abandoned' });
    }
    for (const h of this.hens) { if (h.state !== 'calm') { h.state = 'return'; h.stateT = 0; } }
  }
  cancel() { this.stop(false); }
  abort() { this.stop(false); }

  private startleHen(h: Hen) {
    if (h.state !== 'calm' || !this.active) return;
    h.state = 'panic'; h.stateT = PANIC_TIME;
    const p = this.game.player.position;
    let dx = h.x - p.x, dz = h.z - p.z;
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    h.tx = h.x + dx * 9; h.tz = h.z + dz * 9;
    this.startled++;
    takeUpTo(this.game, PAY.petty, 'hen panic fine');
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(h.x, this.gy, h.z), 20);
    this.game.hud.toast('HEN PANICKED!', `-${PAY.petty} dollars, +20 heat - wait for it to calm`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/jump_001.ogg', { volume: 0.6, position: new THREE.Vector3(h.x, this.gy + 1, h.z) });
    this.refreshMarkers();
  }

  private takeEgg(i: number) {
    if (!this.active || this.eggTaken[i]) return;
    const h = this.hens[i];
    if (h.state !== 'calm') { this.game.hud.toast('HEN IS PANICKING', 'Wait until she calms down'); return; }
    this.eggTaken[i] = true;
    this.eggs++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'hen house egg' });
    this.game.hud.toast('EGG TAKEN', `+${PAY.petty} dollars - ${this.eggs}/4 eggs`);
    this.refreshMarkers();
    // a hen standing close to the nest sees you lift it
    const p = this.game.player.position;
    if (Math.hypot(h.x - p.x, h.z - p.z) < 4.5) this.startleHen(h);
    if (this.eggs >= NESTS) this.stop(true);
  }

  private stepHen(h: Hen, d: number, p: THREE.Vector3) {
    h.peck += d;
    const distP = Math.hypot(p.x - h.x, p.z - h.z);
    // startle check (only while the heist runs and the hen is calm)
    if (this.active && h.state === 'calm' && !this.game.player.vehicle && !this.game.dead) {
      const loud = this.game.player.crouch ? 1.9 : this.game.player.moveSpeed > 4 ? 4.5 : 3.0;
      if (distP < loud) { this.startleHen(h); }
    }
    let speed = 0;
    if (h.state === 'panic') {
      h.stateT -= d;
      const dx = h.tx - h.x, dz = h.tz - h.z, len = Math.hypot(dx, dz);
      if (len > 0.3) { h.yaw = Math.atan2(dx, dz); h.x += (dx / len) * 7 * d; h.z += (dz / len) * 7 * d; speed = 7; }
      if (h.stateT <= 0) { h.state = 'return'; h.stateT = 0; }
    } else if (h.state === 'return') {
      const dx = h.hx - h.x, dz = h.hz - h.z, len = Math.hypot(dx, dz);
      if (len > 0.4) { h.yaw = Math.atan2(dx, dz); h.x += (dx / len) * 2.6 * d; h.z += (dz / len) * 2.6 * d; speed = 2.6; }
      else { h.state = 'calming'; h.stateT = CALM_TIME; }
    } else if (h.state === 'calming') {
      h.stateT -= d;
      if (h.stateT <= 0) { h.state = 'calm'; this.refreshMarkers(); }
    } else { // calm: wander a small patch, peck
      const dx = h.tx - h.x, dz = h.tz - h.z, len = Math.hypot(dx, dz);
      if (len < 0.4 || Math.random() < d * 0.15) {
        const a = Math.random() * Math.PI * 2, r = 0.8 + Math.random() * 1.6;
        h.tx = h.hx + Math.cos(a) * r; h.tz = h.hz + Math.sin(a) * r;
      } else { h.yaw = Math.atan2(dx, dz); h.x += (dx / len) * 1.2 * d; h.z += (dz / len) * 1.2 * d; speed = 1.2; }
      if (speed === 0) h.yaw += Math.sin(h.peck * 1.7 + h.phase) * d * 1.2; // pecking head-turns
    }
    h.speed = speed;
    h.model.object.position.set(h.x, this.gy + (h.state === 'calm' && speed === 0 ? Math.abs(Math.sin(h.peck * 5)) * 0.06 : 0), h.z);
    h.model.object.rotation.y = h.yaw;
    if (speed > 0.1) h.model.locomote(speed, 0.15); else h.model.play('idle', 0.2);
    h.model.update(d);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    if (dxc * dxc + dzc * dzc > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;

    for (const h of this.hens) this.stepHen(h, d, p);

    if (this.active) {
      this.timeLeft -= d;
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const blocked = this.hens.filter((h) => h.state !== 'calm' && !this.eggTaken[this.hens.indexOf(h)]).length;
      this.setHud(`EGGS ${this.eggs}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${blocked ? ' - a hen is panicking, wait' : ''}${this.startled ? ` - hens startled: ${this.startled}` : ''}`);
      if (this.timeLeft <= 0) { this.stop(true); return; }
      if (pd2 > 35 * 35) { this.stop(false); return; }
      for (let i = 0; i < NESTS; i++) {
        const h = this.hens[i];
        if (this.eggTaken[i]) continue;
        const nd2 = (p.x - h.hx) ** 2 + (p.z - h.hz) ** 2;
        if (!onFoot || nd2 > 9) continue;
        if (h.state === 'calm') {
          (this.game as any).interact?.offer({
            id: `hen-house-egg-${i}`, x: h.hx, y: this.gy + 1, z: h.hz, r: 3, priority: 5, hold: 1.2,
            label: `Take the egg - +${PAY.petty} dollars`,
            act: () => this.takeEgg(i),
          });
        } else {
          (this.game as any).interact?.offer({
            id: `hen-house-wait-${i}`, x: h.hx, y: this.gy + 1, z: h.hz, r: 3, priority: 1,
            label: h.state === 'panic' ? 'The hen is scattering!' : 'Wait for the hen to calm down',
            act: () => this.game.hud.toast('HEN NOT CALM', 'Let her come home and settle first'),
          });
        }
      }
    } else if (onFoot && pd2 < 900) {
      const sx = CX + 13, sz = CZ + 9;
      const sd2 = (p.x - sx) ** 2 + (p.z - sz) ** 2;
      if (sd2 < 36) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'hen-house-entry', x: sx, y: this.gy + 1, z: sz, r: 6, priority: 3,
            label: `Enter the hen house heist - ${PAY.petty} dollars, 4 eggs`,
            act: () => this.start(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'hen-house-closed', x: sx, y: this.gy + 1, z: sz, r: 6, priority: 1,
            label: 'Hen house closed - opens 09:00-18:00',
            act: () => this.game.hud.toast('HEN HOUSE CLOSED', 'Opens 09:00-18:00'),
          });
        }
      } else this.setHud('');
    } else {
      this.setHud('');
    }
    if (pd2 < 900) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, eggs: this.eggs, startled: this.startled, hens: this.hens.map((h) => h.state), open: this.open(), hour: Math.round(this.game.gfx.timeOfDay * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geo) g.dispose();
    this.rings?.dispose();
    this.eggBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).henHouseHeist;
  }
}
