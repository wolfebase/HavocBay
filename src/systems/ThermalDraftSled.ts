// clearing: 24
/**
 * Thermal Draft Sled - ride the rising air.
 * The sled only gathers speed inside the four rising thermal columns; cold air
 * drags it down, so you surf the warm air, brake (hold E) before leaving a
 * column, and thread the next one. A clean ride through a column banks
 * PAY.petty; all four columns pay PAY.job, a flawless cycle with no cold
 * slide pays PAY.score. Leaving a column too fast is a cold slide: it costs
 * PAY.petty and the column stays unridden. Open 09:00-17:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1391, CZ = -1479, NEAR = 300;
const RUN_TIME = 240;
const COL_R = 6;            // thermal column radius
const FAST_EXIT = 17;       // leaving a column faster than this = cold slide
const BOUND = 22;           // sled stays in the clearing

// columns along the downhill run (local coords, group sits at CX/gy/CZ)
const COLS: { x: number; z: number; done: boolean; inside: boolean }[] = [
  { x: -10, z: -12, done: false, inside: false },
  { x: 0, z: -3, done: false, inside: false },
  { x: 10, z: 6, done: false, inside: false },
  { x: 0, z: 15, done: false, inside: false },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class ThermalDraftSled implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private sled = new THREE.Group();
  private columns!: InstBatch;
  private rings: ReturnType<typeof inst.add>[] = [];
  private startRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 51.8;
  private gx = 0; private gz = -0.06; // ground gradient (metres per metre, local)
  private active = false;
  private timeLeft = RUN_TIME;
  private sx = 0; private sz = -18; private heading = 0; private speed = 0;
  private inThermal = false;
  private rides = 0; private coldSlides = 0; private skidT = 0;
  private brakeTap = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb14f', size: 8 };

  constructor(private game: Game) {
    (game as any).thermalDraftSled = this;
    this.group.name = 'thermal-draft-sled';
    try {
      const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y;
      const ex = game.city.heightAt(CX + 10, CZ) - game.city.heightAt(CX - 10, CZ);
      const ez = game.city.heightAt(CX, CZ + 10) - game.city.heightAt(CX, CZ - 10);
      if (Number.isFinite(ex)) this.gx = ex / 20;
      if (Number.isFinite(ez)) this.gz = ez / 20;
    } catch { /* fallback slope */ }
    for (const c of COLS) { c.done = false; c.inside = false; }
    game.gfx.scene.add(this.group);
    this.build();
    this.columns = inst.batch('beam', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(5.5, 26, 5.5) });
    for (const c of COLS) {
      this.rings.push(inst.add('ring', { x: CX + c.x, y: this.groundWorld(c.x, c.z) + 0.1, z: CZ + c.z, scale: COL_R, color: 0xffb14f, owner: this.group }));
    }
    this.startRing = inst.add('ring', { x: CX, y: this.groundWorld(0, -18) + 0.1, z: CZ - 18, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.poseSled();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'thermal', name: 'THERMAL SLED', glyph: 'T', bg: '#d97b2a',
      rows: () => [
        { t: 'Thermal Draft Sled', s: this.active ? `Columns ${this.rides}/4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 09:00-17:00 - fee ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffb14f' },
        { t: 'Ride the thermals', s: `${PAY.petty} dollars fee`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.active; }
  private groundLocal(x: number, z: number): number { return this.gx * x + this.gz * z; }
  private groundWorld(x: number, z: number): number { return this.gy + this.groundLocal(x, z); }

  private build() {
    this.group.position.set(CX, this.gy, CZ);
    // Packed snow track: pad, downhill lane and side banks - one merged mesh.
    const pad: THREE.BufferGeometry[] = [part(new THREE.BoxGeometry(44, 0.22, 44), 0, 0.11, 0)];
    pad.push(part(new THREE.BoxGeometry(4.4, 0.08, 40), 0, 0.26, -1));
    pad.push(part(new THREE.BoxGeometry(3.2, 0.6, 0.8), -3.4, 0.3, -16), part(new THREE.BoxGeometry(3.2, 0.6, 0.8), 3.4, 0.3, -16));
    for (let i = 0; i < 8; i++) {
      const a = 0.6 + i * 0.85, r = 19.5;
      pad.push(part(new THREE.ConeGeometry(0.9, 2.4, 6), Math.cos(a) * r, 1.2, Math.sin(a) * r, 0, i * 0.7, 0.1 * i));
    }
    const padMesh = merged(pad, mats.std({ color: 0xdde8f2, roughness: 0.95 }));
    if (padMesh) this.group.add(padMesh);
    // Sled: twin runners, deck, seat, backrest, pull bar and a warm-air sail.
    const body = merged([
      part(new THREE.BoxGeometry(0.28, 0.22, 3.4), -0.55, 0.14, 0),
      part(new THREE.BoxGeometry(0.28, 0.22, 3.4), 0.55, 0.14, 0),
      part(new THREE.BoxGeometry(0.3, 0.18, 0.5), -0.55, 0.28, 1.75, -0.5),
      part(new THREE.BoxGeometry(0.3, 0.18, 0.5), 0.55, 0.28, 1.75, -0.5),
      part(new THREE.BoxGeometry(1.35, 0.16, 2.4), 0, 0.42, -0.1),
      part(new THREE.BoxGeometry(1.35, 0.7, 0.14), 0, 0.85, -1.25),
      part(new THREE.BoxGeometry(0.09, 0.9, 0.09), -0.5, 0.95, -1.15),
      part(new THREE.BoxGeometry(0.09, 0.9, 0.09), 0.5, 0.95, -1.15),
    ], mats.std({ color: 0xb8442a, roughness: 0.55, metalness: 0.25 }));
    if (body) this.sled.add(body);
    const trim = merged([
      part(new THREE.BoxGeometry(1.38, 0.08, 0.3), 0, 0.53, 0.95),
      part(new THREE.BoxGeometry(1.38, 0.08, 0.3), 0, 0.53, -1.15),
      part(new THREE.BoxGeometry(1.15, 0.55, 0.06), 0, 1.15, -1.2, 0.25),
    ], mats.basic({ color: 0xffb14f }));
    if (trim) this.sled.add(trim);
    this.sled.name = 'thermal-sled';
    this.group.add(this.sled);
    // Dressing: stall (start), gantry over the launch, lamp and floodlight.
    props.add(this.group, 'stall', { x: -15, z: -11, rotY: 0.3, text: 'THERMAL\nSLED', color: 0xd97b2a });
    props.add(this.group, 'gantry', { x: 0, z: -19.5, rotY: 0, text: 'THERMAL SLED', color: 0xd97b2a });
    props.add(this.group, 'lamp', { x: -13, z: -11 });
    props.add(this.group, 'floodlight', { x: 13, z: 10, rotY: 2.6 });
    props.add(this.group, 'crates', { x: -14.5, z: 11, rotY: 0.35 });
    props.add(this.group, 'barrels', { x: 14.5, z: -8, rotY: 0.5, color: 0xd97b2a });
  }

  private poseSled() {
    this.sled.position.set(this.sx, this.groundLocal(this.sx, this.sz) + 0.25, this.sz);
    this.sled.rotation.y = this.heading;
    this.sled.rotation.z = this.skidT > 0 ? Math.sin(this.game.time * 26) * 0.09 : Math.sin(this.game.time * 2.1) * 0.012;
  }

  start() { this.tryStart(false); } // on-air test calls this with no arguments
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('SLED CLOSED', 'Opens 09:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'thermal sled fee')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars fee needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.sx = 0; this.sz = -18; this.heading = 0; this.speed = 0;
    this.rides = 0; this.coldSlides = 0; this.skidT = 0; this.brakeTap = 0;
    for (const c of COLS) { c.done = false; c.inside = false; }
    this.refreshColumns(true);
    this.game.player.frozen = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'thermal-draft-sled', text: 'Surf the warm columns - brake before the cold air' });
    this.game.hud.toast('THERMAL SLED', 'W rides, A/D steers, hold E to brake - warm air speeds you up');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.speed = 0; this.skidT = 0;
    this.game.player.frozen = false;
    this.setHud('');
  }

  private refreshColumns(force = false) {
    for (let i = 0; i < 4; i++) {
      const c = COLS[i];
      _col.setHex(c.done ? 0x3cdc5a : c.inside ? 0xff7a2a : 0xffb14f);
      this.columns.setColorAt(i, _col);
      this.rings[i]?.setColor(c.done ? 0x3cdc5a : 0xffb14f);
    }
    if (force) for (let i = 0; i < 4; i++) this.poseColumn(i);
  }

  private poseColumn(i: number) {
    const c = COLS[i];
    const pulse = 1 + Math.sin(this.game.time * 2.2 + i * 1.7) * 0.05;
    _q.identity();
    _m.compose(_p.set(c.x, this.groundLocal(c.x, c.z) + 0.1, c.z), _q, _s.set(pulse, 1, pulse));
    this.columns.setMatrixAt(i, _m);
  }

  private onExit(c: { done: boolean; inside: boolean }, i: number) {
    c.inside = false;
    if (c.done) return;
    if (this.speed > FAST_EXIT) {
      this.coldSlides++;
      this.skidT = 1.1;
      this.speed *= 0.55;
      const lost = takeUpTo(this.game, PAY.petty, 'cold slide');
      this.game.hud.toast('COLD SLIDE!', lost > 0 ? `-${lost} dollars - too fast out of the warm air` : 'Too fast out of the warm air - brake first');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) });
    } else {
      c.done = true;
      this.rides++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'thermal column ride' });
      this.game.hud.toast(`COLUMN ${this.rides}/4`, `+${PAY.petty} dollars - ${this.rides >= 4 ? 'all four! Bonus coming' : 'brake, then catch the next column'}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
      if (COLS.every((k) => k.done)) this.finishCycle();
    }
    this.refreshColumns();
  }

  private finishCycle() {
    const flawless = this.coldSlides === 0;
    const pay = flawless ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: flawless ? 'thermal flawless cycle' : 'thermal four columns' });
    this.game.hud.toast(flawless ? 'FLAWLESS CYCLE!' : 'ALL FOUR COLUMNS!', `+${pay} dollars - ${flawless ? 'no cold slides at all' : 'one more cycle for the flawless bonus'}`);
    for (const c of COLS) c.done = false;
    this.coldSlides = 0;
    this.refreshColumns(true);
  }

  private finishRun() {
    this.active = false; this.speed = 0; this.skidT = 0;
    this.game.player.frozen = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'thermal-draft-sled' });
    this.game.hud.toast('SHIFT OVER', 'Ride the thermals again at the stall');
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepSled(d: number) {
    const input = this.game.input;
    const stickFwd = input.stickY, stickSteer = input.stickX;
    const fwd = input.axis('KeyS', 'KeyW') + (stickFwd > 0.35 ? 1 : stickFwd < -0.35 ? -1 : 0);
    const steer = input.axis('KeyA', 'KeyD') + (Math.abs(stickSteer) > 0.35 ? Math.sign(stickSteer) : 0);
    const braking = input.down('KeyE') || this.brakeTap > 0;
    if (this.brakeTap > 0) this.brakeTap -= d;
    // Thermal check (also drives the boost and the entry/exit rules).
    for (let i = 0; i < 4; i++) {
      const c = COLS[i];
      const near = (this.sx - c.x) ** 2 + (this.sz - c.z) ** 2 < COL_R * COL_R;
      if (near && !c.inside) { c.inside = true; this.refreshColumns(); }
      else if (!near && c.inside) this.onExit(c, i);
    }
    this.inThermal = COLS.some((c) => c.inside);
    // Physics: warm air pushes, cold air drags. Braking is the only way to
    // shed speed before the cold, so a fast exit becomes a cold slide.
    const accel = this.inThermal ? 15 : 9;
    const drag = this.inThermal ? 0.35 : 0.6;
    if (fwd !== 0) this.speed += fwd * accel * d;
    this.speed -= this.speed * drag * d;
    if (fwd < 0 && this.speed < 0) this.speed = Math.max(-4, this.speed);
    if (braking) this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 20 * d);
    this.speed = Math.max(-4, Math.min(this.inThermal ? 28 : 16, this.speed));
    const grip = Math.min(1, Math.abs(this.speed) / 8);
    this.heading += steer * 1.9 * grip * d * (this.speed < 0 ? -1 : 1);
    this.sx += Math.sin(this.heading) * this.speed * d;
    this.sz += Math.cos(this.heading) * this.speed * d;
    if (this.sx > BOUND) { this.sx = BOUND; this.heading = Math.atan2(-Math.sin(this.heading), Math.cos(this.heading)); }
    if (this.sx < -BOUND) { this.sx = -BOUND; this.heading = Math.atan2(-Math.sin(this.heading), Math.cos(this.heading)); }
    if (this.sz > BOUND) { this.sz = BOUND; this.heading = Math.atan2(Math.sin(this.heading), -Math.cos(this.heading)); }
    if (this.sz < -BOUND) { this.sz = -BOUND; this.heading = Math.atan2(Math.sin(this.heading), -Math.cos(this.heading)); }
    if (this.skidT > 0) this.skidT -= d;
    this.poseSled();
    // Keep the player on the sled.
    const p = this.game.player.position;
    p.set(CX + this.sx, this.groundWorld(this.sx, this.sz) + 0.4, CZ + this.sz);
    this.game.player.facing = this.heading;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    for (let i = 0; i < 4; i++) this.poseColumn(i);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finishRun(); }
      else {
        this.stepSled(d);
        const secs = Math.max(0, Math.ceil(this.timeLeft));
        const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
        this.setHud(`${this.inThermal ? 'WARM AIR - BRAKE BEFORE THE EDGE' : 'COLD AIR'} - columns ${this.rides}/4 - ${Math.round(this.speed)} m/s - ${clock}`);
      }
    } else {
      this.poseSled();
    }
    if (!this.game.dead && !this.game.player.vehicle && !this.active) {
      const p = this.game.player.position;
      if (this.open() && (p.x - CX) ** 2 + (p.z - (CZ - 11)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'thermal-start', x: CX, y: this.gy + 1, z: CZ - 11, r: 7, priority: 3,
          label: `Ride the thermals - ${PAY.petty} dollars fee`,
          act: () => this.tryStart(true),
        });
      }
    }
    if (this.active) {
      (this.game as any).interact?.offer({
        id: 'thermal-brake', x: CX + this.sx, y: this.groundWorld(this.sx, this.sz) + 1, z: CZ + this.sz, r: 4, priority: 4,
        hold: 0.15, label: 'Hold to brake',
        act: () => { this.brakeTap = 0.35; },
      });
    }
    this.game.frameBlips.push(this.blip);
    if (!this.active) this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, rides: this.rides, coldSlides: this.coldSlides, speed: Math.round(this.speed * 10) / 10, inThermal: this.inThermal, open: this.open(), timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.player.frozen = false;
    this.columns?.dispose();
    for (const r of this.rings) r.remove();
    this.startRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).thermalDraftSled;
  }
}
