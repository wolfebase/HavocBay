// Courier Paper Chase - the courier only runs when watched.
// He strolls the four corners of an open field at walking pace. Get close to
// him and he bolts (costs money, raises heat). Cut him off instead: drive to
// the corner ring ahead of him and wait there - when he walks into the ring
// you bank it. Four corners pays a gig; four corners with no bolt pays a score.
// Place: east country field, (636, -822), open 09:00-17:00.
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 636, CZ = -822;
const NEAR = 300;
const RUN_TIME = 240;
const OBSERVE_R = 12;      // closer than this to the courier and he bolts
const INTERCEPT_R = 6.5;   // player must be this close to the corner ring
const ARRIVE_R = 6;        // courier must be this close to the corner ring
const CALM_SPEED = 1.7, BOLT_SPEED = 5.6;

interface Corner { x: number; z: number; y: number; done: boolean; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pp = { x: 0, z: 0 };

export class CourierPaperChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 9.1;
  private corners: Corner[] = [];
  private rings: InstBatch;
  private courier: CharacterModel;
  private courierX = CX - 32;
  private courierZ = CZ - 28;
  private courierY = 9.1;
  private dir = 0;
  private target = 0;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private active = false;
  private left = 0;
  private got = 0;
  private boltedRun = false;
  private bolted = false;
  private banked = 0;
  private ringState = '';
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).courierPaperChase = this;
    this.group.name = 'courier-paper-chase';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 9.1 */ }
    const hw = 32, hd = 28;
    this.corners = [
      { x: CX - hw, z: CZ - hd, y: this.sampleY(CX - hw, CZ - hd), done: false },
      { x: CX + hw, z: CZ - hd, y: this.sampleY(CX + hw, CZ - hd), done: false },
      { x: CX + hw, z: CZ + hd, y: this.sampleY(CX + hw, CZ + hd), done: false },
      { x: CX - hw, z: CZ + hd, y: this.sampleY(CX - hw, CZ + hd), done: false },
    ];
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 1, 4.5) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.corners[i].x, this.corners[i].y + 0.15, this.corners[i].z);
      this.rings.setMatrixAt(i, _m);
    }
    this.courier = new CharacterModel(MODELS.man);
    this.courier.applyLook(randomLook('worker', false, () => 0.31));
    this.courier.whenReady.then(() => this.courier.play('idle', 0)).catch(() => {});
    this.group.add(this.courier.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnCar();
  }

  private sampleY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const y = this.gy;
    props.add(this.group, 'stall', { x: CX - 8, z: CZ + 34, rotY: 0.15, text: 'PAPER CHASE', color: 0xffb020 });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ + 32 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ + 33, rotY: -0.3 });
    props.add(this.group, 'gantry', { x: CX, z: CZ - 40, rotY: Math.PI / 2, text: 'CUT HIM OFF', color: 0xffb020 });
    props.add(this.group, 'cones', { x: CX - 14, z: CZ + 29, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX + 6, z: CZ + 34, rotY: -0.2 });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 4, this.gy + 0.9, CZ + 30), Math.PI, 0xffb020);
    } catch { this.car = null; }
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.left = RUN_TIME; this.got = 0; this.boltedRun = false; this.bolted = false; this.banked = 0;
    for (const c of this.corners) c.done = false;
    this.target = 0;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'courier-paper-chase', text: 'Cut the courier off at the corners' });
    this.game.hud.toast('PAPER CHASE', 'Drive to the next corner ring and wait for him');
    this.refreshRings();
  }

  stop() { this.end(false); }

  private end(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (win && this.got >= 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'courier chase: four corners' });
      this.game.hud.toast('ALL FOUR CORNERS', `+${PAY.gig} dollars`);
      if (!this.boltedRun) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'courier chase: never bolted' });
        this.game.hud.toast('NEVER BOLTED', `+${PAY.score} dollars bonus`);
      }
    }
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'courier-paper-chase' });
  }

  private refreshRings() {
    const key = this.corners.map((c) => (c.done ? 'd' : 'p')).join('') + '|' + this.target;
    if (key === this.ringState) return;
    this.ringState = key;
    for (let i = 0; i < 4; i++) {
      const col = this.corners[i].done ? 0x3cdc5a : i === this.target ? 0xffd23f : 0x35b6ff;
      this.rings.setColorAt(i, _c.setHex(col));
    }
  }

  private playerXZ() {
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) { const p = v.position; _pp.x = p.x; _pp.z = p.z; return _pp; }
    const p = this.game.player.position; _pp.x = p.x; _pp.z = p.z; return _pp;
  }

  private stepCourier(d: number) {
    const c = this.corners[this.target];
    const dx = c.x - this.courierX, dz = c.z - this.courierZ;
    const dist = Math.hypot(dx, dz);
    const pp = this.playerXZ();
    const pd = Math.hypot(this.courierX - pp.x, this.courierZ - pp.z);
    // Intercept first: parked at the ring beats a bolt every time.
    if (this.active && !c.done && dist < ARRIVE_R && Math.hypot(pp.x - c.x, pp.z - c.z) < INTERCEPT_R) {
      c.done = true; this.got++; this.banked += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'corner cut' });
      this.game.hud.toast('CORNER CUT!', `+${PAY.petty} dollars - ${this.got} of 4`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.courier.object.position });
      this.target = (this.target + 1) % 4;
      if (this.got >= 4) { this.end(true); return; }
      this.refreshRings();
    }
    // Bolt only when the player closes on the courier himself, not on the ring ahead.
    if (this.active && pd < OBSERVE_R && !this.bolted) {
      this.bolted = true; this.boltedRun = true;
      const lost = takeUpTo(this.game, PAY.petty, 'courier bolted');
      this.game.wanted.addHeat(20);
      this.game.hud.toast('HE BOLTED!', lost > 0 ? `-${lost} dollars, heat up` : 'Heat up - chase him and he runs');
    } else if (pd > OBSERVE_R + 6) {
      this.bolted = false;
    }
    const speed = this.bolted ? BOLT_SPEED : CALM_SPEED;
    if (dist > 0.05) {
      const step = Math.min(dist, speed * d);
      const nx = this.courierX + (dx / dist) * step, nz = this.courierZ + (dz / dist) * step;
      this.courierX = nx; this.courierZ = nz;
      this.dir = Math.atan2(dx, dz);
      this.courierY = this.sampleY(nx, nz);
    }
    if (dist <= 0.4) { this.target = (this.target + 1) % 4; if (this.active) this.refreshRings(); }
    this.courier.object.position.set(this.courierX, this.courierY, this.courierZ);
    this.courier.object.rotation.y = this.dir;
    this.courier.locomote(speed, 0.15);
    this.courier.update(d);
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
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 9 && hour < 17;
    // Offer every frame while near the stall (vehicleOk: the intercept car is the point).
    const p = this.game.player.position;
    if (!this.active && open && !this.game.dead && (p.x - CX + 8) ** 2 + (p.z - CZ - 34) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'courier-paper-chase', x: CX - 8, y: this.gy + 1, z: CZ + 34, r: 6, priority: 3, vehicleOk: true,
        label: `Paper Chase - ${PAY.petty} dollars entry`,
        act: () => {
          if (this.active) return;
          if (!charge(this.game, PAY.petty, 'paper chase entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
          this.start();
        },
      });
    }
    this.stepCourier(d);
    if (this.active) {
      this.left -= d;
      this.setHud(`PAPER CHASE ${this.got}/4 corners - ${Math.ceil(Math.max(0, this.left))}s left${this.bolted ? ' - HE IS RUNNING' : ' - wait at the gold ring'}`);
      this.game.frameBlips.push(this.blip);
      if (this.left <= 0) { this.game.hud.toast('TIME UP', `${this.got} of 4 corners`); this.end(false); }
    } else {
      this.setHud('');
      this.game.frameBlips.push(this.blip);
    }
    this.refreshRings();
  }

  debug() { return { active: this.active, visible: this.group.visible, got: this.got, bolted: this.bolted, left: Math.ceil(Math.max(0, this.left)) }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).courierPaperChase;
  }
}
