/**
 * S1981 - Seesaw Load Run: balance the crate, keep the pot.
 * Hours 09:00-17:00 on the sidewalk at (93, 307), 11 m off the x=82 road.
 * The fun is a seesaw that tips with every crate: adding a crate on the
 * high side levels it, on the low side it dumps the load, so you place by
 * weight, not by speed. Stand on the west or east side of the fulcrum and
 * tap the prompt - the crate goes on your side, far slot first. Level 4
 * loads without a dump in 4 minutes pays PAY.gig; a dump costs 10 s and a
 * crate dropped on a ped costs 10 s. The seesaw tips hands-free.
 * Perf: 1 beam mesh, 1 merged base, 1 crate batch (R3), at most 6 peds,
 * 1 blip, balance check 1 Hz only near the seesaw, camera > 300 m early.
 * Show spot: 82,2,307,12,93,2,307.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const PX = 93, CZ = 307; // prop on the sidewalk, 11 m off the x=82 road centre
const NEAR = 300, OPEN_H = 9, CLOSE_H = 17, DURATION = 240, PENALTY = 10;
const TARGET = 4, DUMP_TORQUE = 80, ANGLE_K = 0.0022, PIVOT_Y = 1.05;
const SLOTS = [-2.6, -1.3, 1.3, 2.6];
const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _s = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

interface Placed { dx: number; w: number; slot: number }
interface PedW { model: CharacterModel; x: number; z: number; tx: number; tz: number; speed: number; pause: number }

export class SeesawLoadRun implements System {
  static anchor = { x: 93, z: 307, r: 140 };
  private group = new THREE.Group();
  private beam!: THREE.Mesh;
  private crates!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: PX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private placed: Placed[] = [];
  private weights: number[] = [];
  private nextIdx = 0;
  private torque = 0;
  private angle = 0;
  private timeLeft = 0;
  private dumps = 0;
  private dumpT = 0;
  private balAcc = 0;
  private peds: PedW[] = [];
  private runs = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).seesawLoadRun = this;
    this.group.name = 'seesaw-load-run';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: PX, y: 0.06, z: CZ, scale: 3.6, color: 0xffd23f, owner: this.group });
    this.crates = inst.batch('box', TARGET, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    this.crates.count = 0;
    this.spawnPeds();
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'balance', name: 'BALANCE', glyph: 'B', bg: '#d97706',
        rows: () => [
          { t: 'Seesaw Load Run', s: this.active ? `${this.placed.length}/${TARGET} crates - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - level ${TARGET} loads, +${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Load live' : `4 loads, no dump - +${PAY.gig} dollars`, act: () => { if (!this.active && this.open()) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'stall', { x: 99, z: 303, rotY: -Math.PI / 2, text: 'BALANCE', color: 0xd97706 });
    props.add(this.group, 'neon', { x: 93, y: 4.2, z: 312, rotY: -Math.PI / 2, text: 'BALANCE', color: 0xffd23f });
    props.add(this.group, 'crates', { x: 95, z: 311, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: 95, z: 303 });
    props.add(this.group, 'bench', { x: 97, z: 311, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrels', { x: 98, z: 312, rotY: 0.2, color: 0xd97706 });
    // Fulcrum frame: centre post, side cheeks, feet and a ground frame - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0.7, PIVOT_Y, 0.7, PX, PIVOT_Y / 2, CZ, 0x8a8f96);
    box(parts, 0.9, 0.22, 1.3, PX, PIVOT_Y - 0.05, CZ, 0x4a4f55);
    box(parts, 2.4, 0.16, 1.6, PX, 0.08, CZ, 0x6b7076);
    box(parts, 1.4, 0.1, 0.5, PX - 1.1, 0.05, CZ, 0x4a4f55);
    box(parts, 1.4, 0.1, 0.5, PX + 1.1, 0.05, CZ, 0x4a4f55);
    const base = merged(parts);
    if (base) { base.matrixAutoUpdate = false; base.updateMatrix(); this.group.add(base); }
    // Beam: one merged mesh pivoting at the fulcrum - plank, trim, end decks, pivot cap.
    const bp: THREE.BufferGeometry[] = [];
    box(bp, 7.2, 0.24, 0.9, 0, 0, 0, 0x8a5a3a);
    box(bp, 7.2, 0.12, 1.0, 0, -0.16, 0, 0x6b4a2e);
    box(bp, 7.0, 0.07, 0.16, 0, 0.16, 0.42, 0xffd23f);
    box(bp, 7.0, 0.07, 0.16, 0, 0.16, -0.42, 0xffd23f);
    box(bp, 1.7, 0.18, 1.4, -2.6, 0.2, 0, 0x2f6fd8);
    box(bp, 1.7, 0.18, 1.4, 2.6, 0.2, 0, 0x2f6fd8);
    box(bp, 0.5, 0.3, 0.5, 0, 0.26, 0, 0xffd23f);
    this.beam = merged(bp) ?? new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.24, 0.9), mats.std({ color: 0x8a5a3a, roughness: 0.7 }));
    this.beam.position.set(PX, PIVOT_Y, CZ);
    this.beam.userData.hero = true;
    this.group.add(this.beam);
  }

  private spawnPeds() {
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    for (let i = 0; i < 6; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', female, () => 0.07 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const x = 93 + (i % 3) * 4.5, z = 304 + Math.floor(i / 3) * 7;
      m.object.position.set(x, 0, z);
      this.group.add(m.object);
      this.peds.push({ model: m, x, z, tx: x, tz: z, speed: 0.9 + (i % 3) * 0.35, pause: i * 1.7 });
    }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud?.toast('BALANCE CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.weights = [28, 22, 26, 18];
    for (let i = this.weights.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = this.weights[i]; this.weights[i] = this.weights[j]; this.weights[j] = t; }
    this.placed = []; this.nextIdx = 0; this.torque = 0; this.angle = 0;
    this.timeLeft = DURATION; this.dumps = 0; this.dumpT = 0; this.balAcc = 0;
    this.crates.count = 0;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'seesaw-load-run', text: 'Level 4 loads - place by weight' });
    this.game.hud?.toast('BALANCE', 'Stand west or east of the fulcrum to pick a side');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.placed = []; this.crates.count = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'seesaw-load-run', text: 'Seesaw load run failed' });
    this.game.hud?.toast('LOAD RUN FAILED', 'The seesaw never carried 4 loads');
  }

  private finish() {
    this.runs++; this.best = Math.max(this.best, TARGET);
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'seesaw load run' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'seesaw-load-run', text: `4 loads level - +${PAY.gig} dollars` });
    this.game.hud?.toast('LOAD BANKED', `+${PAY.gig} dollars - four loads level`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, CZ) });
    this.active = false;
    this.setHud('');
  }

  private penalty(big: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud?.toast(big, `-${PENALTY} seconds`);
  }

  private place() {
    if (!this.active || this.nextIdx >= this.weights.length) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    const west = p.position.x < PX;
    let slot = -1;
    for (const dx of west ? [-2.6, -1.3] : [2.6, 1.3]) if (!this.placed.some((q) => q.dx === dx)) { slot = dx; break; }
    if (slot < 0) { this.game.hud?.toast('SIDE FULL', `Stand on the ${west ? 'east' : 'west'} side`); return; }
    const w = this.weights[this.nextIdx++];
    this.placed.push({ dx: slot, w, slot });
    this.torque = this.placed.reduce((s, q) => s + q.w * q.dx, 0);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(PX, 1, CZ) });
    const cx = PX + slot * Math.cos(this.angle), cz = CZ;
    for (const ped of this.peds) {
      if (Math.hypot(ped.x - cx, ped.z - cz) < 1.4) {
        this.penalty('CRATE ON A PED');
        ped.tx = 93 + Math.random() * 10; ped.tz = 303 + Math.random() * 9; ped.pause = 0;
        break;
      }
    }
    if (this.placed.length >= TARGET && Math.abs(this.torque) <= DUMP_TORQUE) this.finish();
  }

  private dump() {
    if (!this.active) return;
    this.dumps++;
    this.dumpT = 0.9;
    this.placed = []; this.nextIdx = 0; this.torque = 0;
    this.crates.count = 0;
    this.penalty('THE LOAD DUMPED');
  }

  private layoutCrates() {
    this.crates.count = this.placed.length;
    for (let i = 0; i < this.placed.length; i++) {
      const q = this.placed[i];
      _p.set(PX + q.dx * Math.cos(this.angle), PIVOT_Y + q.dx * Math.sin(this.angle) + 0.55, CZ);
      _q.setFromAxisAngle(_up, 0.15 * i);
      _m.compose(_p, _q, _s);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.set(q.w >= 26 ? 0xd8382a : q.w >= 22 ? 0xffd23f : 0x3cdc5a));
    }
  }

  private stepPeds(d: number) {
    for (const ped of this.peds) {
      if (ped.pause > 0) { ped.pause -= d; if (ped.pause <= 0) { ped.tx = 93 + Math.random() * 10; ped.tz = 303 + Math.random() * 9; } ped.model.object.position.set(ped.x, 0, ped.z); ped.model.update(d); continue; }
      const dx = ped.tx - ped.x, dz = ped.tz - ped.z, dist = Math.hypot(dx, dz);
      if (dist < 0.4) { ped.pause = 2 + (ped.x % 3); ped.model.update(d); continue; }
      ped.x += dx / dist * ped.speed * d; ped.z += dz / dist * ped.speed * d;
      ped.model.object.position.set(ped.x, 0, ped.z);
      ped.model.object.rotation.y = Math.atan2(dx, dz);
      ped.model.locomote(ped.speed, 0.2);
      ped.model.update(d);
      if (Math.random() < d * 0.25 && dist < 2) { ped.tx = 93 + Math.random() * 10; ped.tz = 303 + Math.random() * 9; }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    if (!p) return;
    this.game.frameBlips.push(this.blip);
    if (!this.active) {
      const nearProp = Math.hypot(p.position.x - PX, p.position.z - CZ) < 8;
      if (this.open() && !p.vehicle && !this.game.dead && nearProp) {
        (this.game as any).interact?.offer({
          id: 'seesaw-load-run-start', x: PX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Seesaw Load Run - level ${TARGET} loads, finish +${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`BALANCE - stand west or east to pick a side - +${PAY.gig} dollars`);
      } else this.setHud('');
      this.beam.rotation.z += (Math.sin(this.game.time * 0.8) * 0.015 - this.beam.rotation.z) * Math.min(1, d * 2);
      if (Math.hypot(cam.x - PX, cam.z - CZ) < 120) this.stepPeds(d);
      return;
    }
    const dist = Math.hypot(p.position.x - PX, p.position.z - CZ);
    if (dist < 6 && !p.vehicle && !this.game.dead) {
      const w = this.weights[this.nextIdx] ?? 0;
      (this.game as any).interact?.offer({
        id: 'seesaw-load-run-place', x: PX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Place ${w} kg crate on the ${p.position.x < PX ? 'west' : 'east'} side`,
        act: () => this.place(),
      });
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }
    if (dist < 40) {
      this.balAcc += d;
      if (this.balAcc >= 1) {
        this.balAcc = 0;
        if (Math.abs(this.torque) > DUMP_TORQUE) this.dump();
      }
    } else this.balAcc = 0;
    if (this.dumpT > 0) this.dumpT -= d;
    const want = this.dumpT > 0 ? -Math.sign(this.torque || 1) * 0.34 : Math.max(-0.22, Math.min(0.22, -this.torque * ANGLE_K));
    this.angle += (want - this.angle) * Math.min(1, d * 5);
    this.beam.rotation.z = this.angle;
    if (this.placed.length) this.layoutCrates();
    if (Math.hypot(cam.x - PX, cam.z - CZ) < 120) this.stepPeds(d);
    const nextW = this.weights[this.nextIdx] ?? 0;
    this.setHud(`SEESAW ${this.placed.length}/${TARGET} - next ${nextW} kg - torque ${Math.round(this.torque)} - ${Math.ceil(Math.max(0, this.timeLeft))}s`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, placed: this.placed.length, torque: Math.round(this.torque), angle: +this.angle.toFixed(3), timeLeft: Math.round(Math.max(0, this.timeLeft)), dumps: this.dumps, open: this.open(), peds: this.peds.length, best: this.best, runs: this.runs };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.crates.dispose();
    this.ring.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).seesawLoadRun;
  }
}
