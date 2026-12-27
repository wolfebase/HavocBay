import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = 600; // water / dive landing
const PIER_Z = 580; // dry pier front (ground y -0.2)
const RAIL_Z = 588; // dive rail
const NEAR = 300;
const NEED = 6;
const RUN_TIME = 150;
const FOAM_ROLL = 3.5; // seconds the foam ring rolls outward
const FOAM_PERIOD = 6.5; // roll, then settle on flat water
const SAND = 0xe8c99a, CORAL = 0xff6b5e, TURQ = 0x2fd8c8, GOLD = 0xffc24d, WOOD = 0x8a5a36, DARK = 0x4a3826;
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _from = new THREE.Vector3(82, 4.4, RAIL_Z);

function part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}
function post(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}

export class SunsetPierCannonball implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null; // the one foam ring
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lampMat = mats.unique({ color: 0x2a1f0a, emissive: TURQ, emissiveIntensity: 0.8, roughness: 0.4 });
  private bulb: THREE.Mesh | null = null;
  private spotter: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: PIER_Z, color: '#ffc24d', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private live = false;
  private left = 0;
  private clean = 0;
  private foamT = 0; // seconds into the roll / settle cycle
  private rolling = false; // foam is rolling outward right now
  private lastRolling = false;
  private lastScale = -1;
  private diveT = -1; // -1 idle, else 0..0.7 seconds into a dive
  private diveWasRolling = false;
  private lampPulse = 0;

  constructor(private game: Game) {
    (game as any).sunsetPierCannonball = this;
    this.group.name = 'sunset-pier-cannonball';
    game.gfx.scene.add(this.group);
    this.buildPier();
    this.buildLamp();
    this.buildSpotter();
    this.buildCar();
    this.ring = inst.add('ring', { x: CX, y: -0.35, z: CZ, scale: 1.8, color: 0x7fe8ff, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: 568, rotY: Math.PI, text: 'CANNON', color: CORAL });
    props.add(this.group, 'lamp', { x: 88, z: 564, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: 76, z: 562, color: 0xffd98a });
    props.add(this.group, 'cones', { x: 78, z: 557, color: CORAL });
    props.add(this.group, 'barrier', { x: 86, z: 558, rotY: -0.3, color: CORAL });
    props.add(this.group, 'stall', { x: 72, z: 556, rotY: 0.4, text: 'CANNONBALL', color: TURQ });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, true); });
  }

  private buildPier() {
    const parts: THREE.BufferGeometry[] = [];
    // Deck from sand (z 564) to water (z 594), y 1.1, with coral trim and turquoise edge boards.
    for (let i = 0; i < 15; i++) part(parts, 3.2, 0.18, 2.0, CX, 1.1, 565.6 + i * 2.05, i % 2 ? WOOD : 0x9a6a3f);
    part(parts, 3.5, 0.16, 0.5, CX, 1.22, 564.4, CORAL);
    part(parts, 3.5, 0.16, 0.5, CX, 1.22, 594.2, CORAL);
    part(parts, 0.18, 0.14, 30.4, CX - 1.65, 1.22, 579.4, TURQ);
    part(parts, 0.18, 0.14, 30.4, CX + 1.65, 1.22, 579.4, TURQ);
    // Support posts into sand and sea.
    for (const z of [567, 576, 585, 592]) { post(parts, 0.16, 2.6, CX - 1.4, 0.2, z, DARK); post(parts, 0.16, 2.6, CX + 1.4, 0.2, z, DARK); }
    // Side rails along the deck.
    for (const sx of [-1.55, 1.55]) {
      part(parts, 0.1, 0.1, 28, CX + sx, 1.9, 579.6, DARK);
      for (let i = 0; i < 8; i++) part(parts, 0.1, 0.85, 0.1, CX + sx, 1.55, 567.5 + i * 3.6, DARK);
    }
    // Dive rail: platform + two uprights + slanted grip bar, over the water at z 588.
    part(parts, 2.6, 0.18, 1.8, CX, 1.35, RAIL_Z, CORAL);
    part(parts, 0.16, 3.0, 0.16, CX - 1.05, 2.85, RAIL_Z, TURQ);
    part(parts, 0.16, 3.0, 0.16, CX + 1.05, 2.85, RAIL_Z, TURQ);
    part(parts, 2.3, 0.14, 0.14, CX, 4.35, RAIL_Z, GOLD);
    part(parts, 0.12, 0.12, 2.2, CX - 1.05, 3.6, RAIL_Z + 0.9, TURQ);
    part(parts, 0.12, 0.12, 2.2, CX + 1.05, 3.6, RAIL_Z + 0.9, TURQ);
    // Ladder back to the deck.
    for (let i = 0; i < 4; i++) part(parts, 1.4, 0.08, 0.08, CX, 0.55 + i * 0.42, RAIL_Z + 1.25, TURQ);
    part(parts, 0.08, 1.6, 0.08, CX - 0.7, 1.1, RAIL_Z + 1.25, DARK);
    part(parts, 0.08, 1.6, 0.08, CX + 0.7, 1.1, RAIL_Z + 1.25, DARK);
    // Coral CANNON board on the pier front + the front lamp pole (merged, one mesh).
    post(parts, 0.09, 2.6, CX - 1.7, 2.4, 564.2, DARK);
    post(parts, 0.09, 2.6, CX + 1.7, 2.4, 564.2, DARK);
    part(parts, 3.7, 1.1, 0.14, CX, 3.5, 564.2, CORAL);
    part(parts, 3.9, 0.16, 0.18, CX, 4.1, 564.2, GOLD);
    part(parts, 3.9, 0.16, 0.18, CX, 2.9, 564.2, DARK);
    post(parts, 0.09, 4.2, CX - 1.9, 3.2, 572, DARK);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLamp() {
    // One unique emissive bulb on the merged pier-front pole.
    const bulbGeo = new THREE.SphereGeometry(0.34, 14, 10);
    this.myGeos.push(bulbGeo);
    this.bulb = new THREE.Mesh(bulbGeo, this.lampMat);
    this.bulb.position.set(CX - 1.9, 5.35, 572);
    this.group.add(this.bulb);
  }

  private buildSpotter() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('beach', false, () => 0.31));
    m.object.position.set(86, 0, 566);
    m.object.rotation.y = Math.PI * 0.75;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.spotter = m;
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(90, 0.9, 572), Math.PI / 2, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.live || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'sunset pier cannonball')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.live = true; this.left = RUN_TIME; this.clean = 0; this.diveT = -1; this.foamT = 0.3;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-pier-cannonball', text: `Foam dive: ${NEED} clean dives on the roll - ${RUN_TIME}s` });
    this.game.hud.toast('FOAM DIVE!', `Dive only while the foam rolls - ${NEED} clean pays ${PAY.job} dollars`);
  }

  busy(): boolean { return this.live; }

  private stop(ok: boolean, silent = false) {
    if (!this.live) return;
    this.live = false; this.diveT = -1;
    this.setHud('');
    if (silent) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sunset-pier-cannonball' });
  }

  private bank(pay: number, title: string) {
    this.game.bus.emit('cash', { amount: pay, reason: 'sunset pier cannonball' });
    this.game.hud.toast(title, `+${pay} dollars - ${this.clean}/${NEED} clean`);
    this.stop(true);
  }

  private expire() {
    if (this.clean > 0) this.bank(this.clean * 10, 'PARTIAL DIVE');
    else { this.game.hud.toast('TIME UP!', 'No clean cannonballs - dive on the roll'); this.stop(false); }
  }

  private dive() {
    if (!this.live || this.diveT >= 0 || this.disposed || this.game.dead || this.game.player.vehicle) return;
    this.diveWasRolling = this.rolling;
    this.diveT = 0;
    this.game.player.position.set(_from.x, _from.y, _from.z);
  }

  private resolveDive() {
    this.lampPulse = this.diveWasRolling ? 1 : 0;
    this.foamT = 0; // fresh foam rolls out from the landing
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.7, position: _v.set(CX, 0, CZ) });
    if (this.diveWasRolling) {
      this.clean++;
      this.game.hud.toast('CLEAN CANNONBALL!', `${this.clean}/${NEED} - on the roll`);
      this.game.bus.emit('mission', { kind: 'objective', id: 'sunset-pier-cannonball', text: `${this.clean}/${NEED} clean cannonballs` });
      if (this.clean >= NEED) { this.bank(PAY.job, 'SIX CLEAN - BANKED!'); return; }
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('FLAT WATER!', `Costs 10 seconds (${Math.ceil(this.left)}s left) - wait for the roll`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_003.ogg', { volume: 0.45, position: _v.set(CX, 0, CZ) });
    }
  }

  private climb() {
    if (!this.live || this.diveT >= 0 || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 100) return;
    p.set(CX, 1.4, RAIL_Z);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // The foam is the score: rolls outward for FOAM_ROLL s, then settles on flat water.
  private stepFoam(d: number) {
    this.foamT += d;
    if (this.foamT >= FOAM_PERIOD) this.foamT -= FOAM_PERIOD;
    this.rolling = this.foamT < FOAM_ROLL;
    if (this.rolling !== this.lastRolling) {
      this.lastRolling = this.rolling;
      this.ring?.setColor(this.rolling ? 0x7fe8ff : 0x9fc4cc);
    }
    let scale: number;
    if (this.rolling) {
      const k = this.foamT / FOAM_ROLL; // 0..1: roll outward, ease-out
      scale = 1.6 + (5.5 - 1.6) * (1 - (1 - k) * (1 - k));
    } else {
      const k = (this.foamT - FOAM_ROLL) / (FOAM_PERIOD - FOAM_ROLL); // settle back to a small ring
      scale = 5.5 + (1.8 - 5.5) * k;
    }
    if (Math.abs(scale - this.lastScale) > 0.05) { this.lastScale = scale; this.ring?.set(CX, -0.35, CZ, scale); }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);

    this.stepFoam(d);
    // Front lamp pulses on its one unique emissive material: faster and brighter while the foam rolls.
    this.lampPulse = Math.max(0, this.lampPulse - d * 2);
    this.lampMat.emissiveIntensity = (this.rolling ? 1.6 : 0.8) + this.lampPulse * 2.5 + Math.sin(this.game.time * (this.rolling ? 6 : 2)) * 0.3;

    if (this.live) {
      this.left -= d;
      if (this.left <= 0) this.expire();
      else this.setHud(`FOAM DIVE ${this.clean}/${NEED} - ${Math.ceil(this.left)}s - ${this.rolling ? 'FOAM ROLLING - DIVE!' : 'flat water, wait for the roll'}`);
    } else {
      this.setHud('');
    }

    // Dive arc: rail top -> water landing.
    if (this.diveT >= 0) {
      this.diveT += d;
      const k = Math.min(1, this.diveT / 0.7);
      this.game.player.position.set(CX, _from.y + (-0.4 - _from.y) * k + Math.sin(k * Math.PI) * 0.4, RAIL_Z + (CZ - RAIL_Z) * k);
      if (k >= 1) { this.diveT = -1; this.game.player.position.set(CX, -0.4, CZ); this.resolveDive(); }
    }
    if (this.spotter && (cam.x - 86) ** 2 + (cam.z - 566) ** 2 < 14400) this.spotter.update(d);
    this.game.frameBlips.push(this.blip);

    if (this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function' || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (!this.live) {
      if ((p.x - CX) ** 2 + (p.z - PIER_Z) ** 2 < 81) {
        interact.offer({ id: 'sunset-pier-join', x: CX, y: 1, z: PIER_Z, r: 9, priority: 3, label: `Start foam dive - ${PAY.petty} dollars`, act: () => this.start() });
      }
      return;
    }
    if (this.diveT >= 0) return;
    if ((p.x - CX) ** 2 + (p.z - RAIL_Z) ** 2 < 16) {
      interact.offer({ id: 'sunset-pier-dive', x: CX, y: 4, z: RAIL_Z, r: 4, priority: 4,
        label: this.rolling ? `DIVE - foam rolling (${this.clean}/${NEED})` : 'Dive - flat water, costs 10s', act: () => this.dive() });
    } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      interact.offer({ id: 'sunset-pier-climb', x: CX, y: 0, z: CZ, r: 10, priority: 3, label: 'Climb the dive rail', act: () => this.climb() });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, rolling: this.rolling, left: Math.max(0, Math.round(this.left)), diving: this.diveT >= 0 };
  }

  dispose() {
    this.disposed = true;
    this.stop(false, true);
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).sunsetPierCannonball;
  }
}
