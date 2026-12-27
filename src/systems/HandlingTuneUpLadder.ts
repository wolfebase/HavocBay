/**
 * S3574 - Handling Tune-Up Ladder, rebuilt as the High Jack tune-up.
 * Plaza edge west of street x = -82 (-64, -30, ground y 0): a stone pit
 * front with a brass hydraulic jack and a real sports car jacked on it.
 * The jack is the lift: a part only fits at full pay while the car is
 * jacked high. One offer starts a 120-second tune-up for PAY.petty;
 * hold to work 1 s to fit a part - high fits pay PAY.petty, a low-jack
 * fit costs 10 s off the clock. Six high fits bank PAY.job.
 * One merged pit mesh (vertex colours), one brass jack ram, one unique
 * emissive pit lamp that breathes, one mechanic, six PropKit props.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -64, CZ = -30;
const NEAR = 300;
const RUN_SECONDS = 120;
const LIFT_MAX = 0.85;
const HIGH_LIFT = 0.6;
const GOAL_HIGH = 6;
const PARTS = ['brake pads', 'suspension', 'exhaust', 'tires', 'radiator', 'shifter'];
const CAR_COLOR = 0x2f9e4f;

const _zero = { x: 0, y: 0, z: 0 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class HandlingTuneUpLadder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ram = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x3a2c10, emissive: 0xffc44d, emissiveIntensity: 1.2, roughness: 0.5 });
  private brass = mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.85 });
  private folk: Crowd | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private lift = 0;
  private phase: 'rise' | 'high' | 'fall' | 'rest' = 'rest';
  private phaseT = 0;
  private wasHigh = false;
  private active = false;
  private timeLeft = 0;
  private fits = 0;
  private highFits = 0;
  private earned = 0;
  private tunes = 0;
  private bestHigh = 0;

  constructor(private game: Game) {
    (game as any).handlingTuneUpLadder = this;
    this.group.name = 'handling-tune-up-ladder';
    game.gfx.scene.add(this.group);
    this.load();
    this.buildPit();
    this.buildProps();
    this.spawnCar();
    this.folk = crowd('worker', 1, { owner: this.group, act: 'work', look: () => ({ top: 0x2f9e4f }) });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down mid tune-up'); });
  }

  busy(): boolean { return this.active; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-handling-tuneup') ?? '{}');
      this.tunes = Number(s.tunes) || 0; this.bestHigh = Number(s.bestHigh) || 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-handling-tuneup', JSON.stringify({ tunes: this.tunes, bestHigh: this.bestHigh })); } catch { /* private mode */ }
  }

  private buildPit() {
    const parts: THREE.BufferGeometry[] = [];
    // Stone pit front (south side, facing the street show spot): stepped blocks.
    for (let i = 0; i < 4; i++) {
      part(parts, new THREE.BoxGeometry(2.05, 1.1, 0.6), i % 2 ? 0x8d8578 : 0x9a9282, CX - 3 + i * 2.05, 0.55, CZ + 3.4);
      part(parts, new THREE.BoxGeometry(1.9, 0.18, 0.66), 0x7d7566, CX - 3 + i * 2.05, 1.18, CZ + 3.4);
    }
    part(parts, new THREE.BoxGeometry(8.3, 0.12, 0.72), 0xc9a227, CX, 1.32, CZ + 3.4); // brass coping
    part(parts, new THREE.BoxGeometry(8.3, 0.1, 0.72), 0x2f9e4f, CX, 1.42, CZ + 3.4); // green trim
    // Side kerbs and dark oil pit under the car.
    part(parts, new THREE.BoxGeometry(0.55, 0.5, 7.4), 0x8d8578, CX - 4.3, 0.25, CZ);
    part(parts, new THREE.BoxGeometry(0.55, 0.5, 7.4), 0x8d8578, CX + 4.3, 0.25, CZ);
    part(parts, new THREE.BoxGeometry(5.6, 0.1, 2.7), 0x14161a, CX, 0.05, CZ);
    part(parts, new THREE.BoxGeometry(5.6, 0.06, 0.5), 0x2f9e4f, CX, 0.09, CZ + 1.2);
    // Static jack base + frame posts beside the car (ram moves separately).
    part(parts, new THREE.CylinderGeometry(0.42, 0.52, 0.5, 12), 0x3c4148, CX + 2.6, 0.25, CZ + 1.6);
    part(parts, new THREE.BoxGeometry(0.5, 0.9, 0.5), 0x3c4148, CX + 2.6, 0.45, CZ + 1.6);
    part(parts, new THREE.BoxGeometry(1.7, 0.55, 0.5), 0x6b5a2e, CX + 2.6, 0.28, CZ + 1.6);
    // Tool bench and spare wheel east of the pit.
    part(parts, new THREE.BoxGeometry(1.9, 0.85, 0.8), 0x6e4a2c, CX + 5.2, 0.43, CZ + 2.4);
    part(parts, new THREE.BoxGeometry(2.0, 0.08, 0.9), 0x8a5f38, CX + 5.2, 0.9, CZ + 2.4);
    part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.35, 14), 0x15181c, CX + 5.2, 0.2, CZ + 1.1);
    part(parts, new THREE.CylinderGeometry(0.32, 0.32, 0.38, 12), 0xc9a227, CX + 5.2, 0.2, CZ + 1.1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Moving ram: brass piston + saddle, lifted by the jack cycle.
    const ramGeo = new THREE.CylinderGeometry(0.16, 0.2, 0.7, 12);
    const saddleGeo = new THREE.BoxGeometry(0.9, 0.18, 0.9);
    this.myGeos.push(ramGeo, saddleGeo);
    const piston = new THREE.Mesh(ramGeo, this.brass);
    piston.position.y = 0.35;
    const saddle = new THREE.Mesh(saddleGeo, this.brass);
    saddle.position.y = 0.78;
    this.ram.add(piston, saddle);
    this.ram.position.set(CX + 2.6, 0.55, CZ + 1.6);
    this.group.add(this.ram);
    // Pit lamp: one unique emissive head that breathes.
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.6, 8);
    const headGeo = new THREE.BoxGeometry(0.55, 0.3, 0.4);
    this.myGeos.push(poleGeo, headGeo);
    const pole = new THREE.Mesh(poleGeo, this.brass);
    pole.position.set(CX - 3.6, 1.3, CZ + 3.1);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX - 3.6, 2.68, CZ + 3.1);
    this.group.add(pole, head);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 4.4, text: 'TUNE', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: CX - 6.5, z: CZ - 4.5 });
    props.add(this.group, 'floodlight', { x: CX + 6.5, z: CZ - 4.5, rotY: Math.PI });
    props.add(this.group, 'desk', { x: CX - 1.5, z: CZ + 6.2, rotY: Math.PI, text: 'TUNE-UP', color: 0x3cdc5a });
    props.add(this.group, 'sign', { x: CX - 4.6, z: CZ + 6.2, rotY: Math.PI / 2, text: 'HIGH\nJACK', color: 0xc9a227 });
    props.add(this.group, 'cones', { x: CX + 6.4, z: CZ + 6.4, rotY: -Math.PI / 2 });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, CAR_COLOR);
    v.input.handbrake = true;
    this.car = v;
  }

  private ensureCar() {
    const c = this.car;
    if (!c || c.destroyed) { this.spawnCar(); return; }
    if (this.game.player.vehicle === c) return;
    const dx = c.position.x - CX, dz = c.position.z - CZ;
    const pp = this.game.player.position;
    if (dx * dx + dz * dz > 144 && pp.x > CX - 22 && pp.x < CX + 22 && pp.z > CZ - 22 && pp.z < CZ + 22) {
      this.game.removeVehicle(c);
      this.car = null;
      this.spawnCar();
    }
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'high jack tune-up')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a tune-up`);
      return;
    }
    this.active = true; this.timeLeft = RUN_SECONDS;
    this.fits = 0; this.highFits = 0; this.earned = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'handling-tune-up-ladder', text: 'High Jack tune-up - 6 high fits in 120 seconds' });
    this.game.hud.toast('HIGH JACK', `Fit parts only while the jack is high - 6 high fits pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private fitPart() {
    if (!this.active) return;
    const name = PARTS[this.fits % PARTS.length];
    this.fits++;
    if (this.lift >= HIGH_LIFT) {
      this.highFits++;
      this.earned += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: `high jack fit: ${name}` });
      this.game.hud.toast(`HIGH FIT ${this.highFits}/6`, `${name} fitted - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.highFits >= GOAL_HIGH) this.bank();
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('LOW JACK FIT', `${name} fitted low - costs 10 seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    }
  }

  private bank() {
    this.tunes++;
    if (this.highFits > this.bestHigh) this.bestHigh = this.highFits;
    this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'high jack tune-up banked' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'handling-tune-up-ladder', text: `6 high fits banked - +${PAY.job} dollars` });
    this.game.hud.toast('TUNE-UP BANKED!', `6 high fits - +${PAY.job} dollars bonus`);
    try {
      const skills = (this.game as any).skills;
      if (skills && typeof skills.award === 'function') skills.award('driving', 6);
    } catch { /* skills not ready */ }
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active) { this.setHud(''); return; }
    this.active = false;
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'handling-tune-up-ladder', text: why });
      this.game.hud.toast('TUNE-UP OVER', why);
    }
    this.setHud('');
  }

  private stepJack(dt: number) {
    this.phaseT += dt;
    if (this.phase === 'rise' && this.phaseT >= 1.5) { this.phase = 'high'; this.phaseT = 0; }
    else if (this.phase === 'high' && this.phaseT >= 6) { this.phase = 'fall'; this.phaseT = 0; }
    else if (this.phase === 'fall' && this.phaseT >= 1.5) { this.phase = 'rest'; this.phaseT = 0; }
    else if (this.phase === 'rest' && this.phaseT >= 1.5) { this.phase = 'rise'; this.phaseT = 0; }
    const k = this.phase === 'rise' ? Math.min(1, this.phaseT / 1.5)
      : this.phase === 'high' ? 1
      : this.phase === 'fall' ? Math.max(0, 1 - this.phaseT / 1.5) : 0;
    const eased = k * k * (3 - 2 * k);
    this.lift = eased * LIFT_MAX;
    this.ram.position.y = 0.55 + this.lift;
    const high = this.lift >= HIGH_LIFT;
    if (high !== this.wasHigh) {
      this.wasHigh = high;
      this.ring.setColor(high ? 0x3cdc5a : 0xffd23f);
      if (high && this.active) this.game.hud.toast('JACK HIGH', 'Fit a part now - full pay');
    }
    // Pin the display car to the jack (never while the player drives it).
    const c = this.car;
    if (c && !c.destroyed && this.game.player.vehicle !== c) {
      c.input.handbrake = true;
      c.body.setTranslation({ x: CX, y: 0.9 + this.lift, z: CZ }, true);
      c.body.setLinvel(_zero, true);
      c.body.setAngvel(_zero, true);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear) { this.setHud(''); return; }
    this.stepJack(d);
    this.lampMat.emissiveIntensity = 1.15 + Math.sin(this.game.time * 2.4) * 0.45;
    if (this.folk && camNear) this.folk.setAt(0, CX - 1.2, 0, CZ + 2.6, Math.atan2(CX - (CX - 1.2), CZ - (CZ + 2.6)));
    this.ensureCar();

    const p = this.game.player.position;
    const nearPit = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;

    if (!this.active) {
      if (nearPit && !this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'high-jack-start', x: CX, y: 1, z: CZ + 2.6, r: 5.5, priority: 4,
          label: `Start tune-up - ${PAY.petty} dollars, 6 high fits pay ${PAY.job} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(nearPit && !this.game.player.vehicle ? `HIGH JACK - tune on the lift: high fits pay ${PAY.petty} dollars, 6 pay ${PAY.job} dollars` : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, `Out of time - ${this.highFits}/6 high fits`); return; }
    if (this.game.dead) { this.endRun(false, 'You went down mid tune-up'); return; }
    if (this.car && this.game.player.vehicle === this.car) { this.endRun(false, 'You drove the jack car away'); return; }

    if (nearPit && !this.game.player.vehicle) {
      const high = this.lift >= HIGH_LIFT;
      const name = PARTS[this.fits % PARTS.length];
      (this.game as any).interact?.offer({
        id: 'high-jack-fit', x: CX, y: 1, z: CZ + 2.6, r: 5.5, priority: 6, hold: 1,
        label: high
          ? `Fit ${name} - hold to work - jack high, +${PAY.petty} dollars`
          : `Fit ${name} low - hold to work - jack low, costs 10 seconds`,
        act: () => this.fitPart(),
      });
    }
    this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.lift >= HIGH_LIFT ? '#3cdc5a' : '#ffd23f'; this.blip.size = 8;
    this.game.frameBlips.push(this.blip);
    const secs = Math.ceil(Math.max(0, this.timeLeft));
    this.setHud(`TUNE-UP ${this.highFits}/6 HIGH FITS - jack ${this.lift >= HIGH_LIFT ? 'HIGH' : 'low'} - ${secs}s left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, lift: Math.round(this.lift * 100) / 100,
      jackHigh: this.lift >= HIGH_LIFT, phase: this.phase, fits: this.fits, highFits: this.highFits,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      tunes: this.tunes, bestHigh: this.bestHigh, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    this.folk?.dispose(); this.folk = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).handlingTuneUpLadder;
  }
}
