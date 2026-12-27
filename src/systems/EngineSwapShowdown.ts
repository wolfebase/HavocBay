import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 94, CZ = 94;
const CAR_X = 97, CAR_Z = 94;
const NEAR = 300;
const DURATION = 120;
const HOT_HEAT = 25;
const FEE_STEP = 20;
const HOIST_S = 1.6;

type Pick = 'safe' | 'street' | 'hot';
interface EngineDef { id: Pick; name: string; pay: number; x: number; z: number; color: number; label: string }
const ENGINES: EngineDef[] = [
  { id: 'safe', name: 'SAFE 4-POT', pay: PAY.petty, x: 96.2, z: CZ - 3.5, color: 0x2fd45a, label: 'SAFE 4-POT - clean, clears heat' },
  { id: 'street', name: 'STREET V8', pay: PAY.petty * 2, x: 96.2, z: CZ, color: 0xffd23f, label: 'STREET V8 - steady pay, no heat' },
  { id: 'hot', name: 'HOT ROTARY', pay: PAY.job, x: 96.2, z: CZ + 3.5, color: 0xff4433, label: 'HOT ROTARY - big pay, +heat, next fee up' },
];

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, color: number, x: number, y: number, z: number): void {
  const geo = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  geo.translate(x, y, z);
  parts.push(geo);
}

export class EngineSwapShowdown implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: 'idle' | 'fitting' | 'hoist' = 'idle';
  private timeLeft = 0;
  private car: Vehicle | null = null;
  private carT = 0;
  private carriage!: THREE.Group;
  private engineMesh!: THREE.Mesh;
  private hoistT = 0;
  private lampMat: THREE.MeshStandardMaterial;
  private engineMat: THREE.MeshStandardMaterial;
  private feeLevel = 0;
  private lastPick: Pick | '' = '';
  private swaps = 0;
  private ringColor = -1;

  constructor(private game: Game) {
    (game as any).engineSwapShowdown = this;
    this.group.name = 'engine-swap-showdown';
    this.game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x3a3f47, roughness: 0.45, metalness: 0.7, emissive: 0xffd23f, emissiveIntensity: 1 });
    this.engineMat = mats.unique({ color: 0x9aa6b2, roughness: 0.4, metalness: 0.7, emissive: 0x111111, emissiveIntensity: 0.6 });
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: CAR_X, y: 0.05, z: CAR_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.end(false, 'WIPED OUT'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'swapshowdown', name: 'SWAP SHOWDOWN', glyph: 'E', bg: '#c2570a',
        rows: () => [
          { t: 'Engine Swap Showdown', s: this.state === 'fitting' ? `Pick an engine - ${Math.ceil(this.timeLeft)}s` : `Entry ${this.entryFee()} dollars${this.lastPick ? ` - last: ${this.lastPick}` : ''}`, c: '#ffd23f' },
          { t: 'Start a swap', s: `${this.entryFee()} dollars entry - hot raises next fee`, act: () => this.start() },
        ],
      });
    } catch { /* phone absent */ }
    this.spawnCar();
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() { return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, timeLeft: Math.round(this.timeLeft), entryFee: this.entryFee(), feeLevel: this.feeLevel, lastPick: this.lastPick, swaps: this.swaps }; }

  private entryFee(): number { return PAY.petty + this.feeLevel * FEE_STEP; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-engine-swap') ?? '{}');
      this.feeLevel = Math.max(0, Math.min(5, Number(s.feeLevel) || 0));
      this.swaps = Number(s.swaps) || 0;
      this.lastPick = s.lastPick === 'safe' || s.lastPick === 'street' || s.lastPick === 'hot' ? s.lastPick : '';
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-engine-swap', JSON.stringify({ feeLevel: this.feeLevel, lastPick: this.lastPick, swaps: this.swaps })); } catch { /* private mode */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Stone swap front facing the street (x = 82), on the pavement east of it.
    box(parts, 0.5, 5.6, 11, 0x8a8578, 92.4, 2.8, CZ); // stone slab
    box(parts, 0.3, 4.6, 9.4, 0x232a2e, 92.15, 3.0, CZ); // dark glass
    box(parts, 0.35, 0.5, 11.4, 0x2fd45a, 92.25, 5.35, CZ); // green trim
    box(parts, 0.35, 0.4, 11.4, 0x1c1f24, 92.25, 0.5, CZ); // base
    box(parts, 0.4, 2.2, 2.2, 0x5a6b58, 92.3, 1.1, CZ - 3.6); // shutter bays
    box(parts, 0.4, 2.2, 2.2, 0x5a6b58, 92.3, 1.1, CZ + 3.6);
    box(parts, 0.35, 0.25, 1.4, 0xffd23f, 92.05, 4.4, CZ); // front lamp housing (pulses via lampMat mesh below)
    // Engine cradle under the car: low rails and two fork arms.
    box(parts, 5.6, 0.28, 0.5, 0x565e68, CAR_X, 0.14, CAR_Z - 2.2);
    box(parts, 5.6, 0.28, 0.5, 0x565e68, CAR_X, 0.14, CAR_Z + 2.2);
    box(parts, 5.6, 0.12, 0.5, 0xffd23f, CAR_X, 0.34, CAR_Z - 2.2);
    box(parts, 5.6, 0.12, 0.5, 0xffd23f, CAR_X, 0.34, CAR_Z + 2.2);
    box(parts, 0.45, 0.7, 0.45, 0x3a3f47, CAR_X - 2.2, 0.35, CAR_Z - 2.2);
    box(parts, 0.45, 0.7, 0.45, 0x3a3f47, CAR_X - 2.2, 0.35, CAR_Z + 2.2);
    // Swap rail: posts and cross beam above the car, plus three engine pedestals.
    box(parts, 0.45, 5.2, 0.45, 0x565e68, CAR_X, 2.6, CAR_Z - 3.6);
    box(parts, 0.45, 5.2, 0.45, 0x565e68, CAR_X, 2.6, CAR_Z + 3.6);
    box(parts, 0.5, 0.45, 8.2, 0x565e68, CAR_X, 5.25, CAR_Z);
    box(parts, 0.55, 0.18, 8.2, 0xffd23f, CAR_X, 5.02, CAR_Z);
    for (const e of ENGINES) {
      box(parts, 1.1, 0.55, 1.1, 0x3a3f47, e.x, 0.28, e.z);
      box(parts, 1.2, 0.12, 1.2, e.color, e.x, 0.62, e.z);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Front lamp on the unique emissive material: pulses at rest and while fitting.
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.35, 1.1), this.lampMat);
    lamp.position.set(92.05, 4.4, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
    // Hoist carriage: frame on the lamp material, chosen engine on its own material.
    this.carriage = new THREE.Group();
    this.carriage.name = 'swap-hoist';
    this.carriage.visible = false;
    const cparts: THREE.BufferGeometry[] = [];
    box(cparts, 0.35, 0.35, 7.2, 0x3a3f47, 0, 0, 0);
    box(cparts, 0.12, 1.6, 0.12, 0x22262b, 0, -0.9, -3.4);
    box(cparts, 0.12, 1.6, 0.12, 0x22262b, 0, -0.9, 3.4);
    const cgeo = mergeGeometries(cparts, false);
    cparts.forEach((g) => g.dispose());
    if (cgeo) {
      const frame = new THREE.Mesh(cgeo, this.lampMat);
      frame.castShadow = false;
      this.carriage.add(frame);
    }
    this.engineMesh = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.75, 1.1), this.engineMat);
    this.engineMesh.position.set(0, -1.15, 0);
    this.engineMesh.castShadow = false;
    this.carriage.add(this.engineMesh);
    this.carriage.position.set(CAR_X, 1.0, CAR_Z);
    this.group.add(this.carriage);
    // PropKit dressing: exactly 6, all off the lanes.
    props.add(this.group, 'neon', { x: 91.9, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SWAP', color: 0x2fd45a });
    props.add(this.group, 'sign', { x: 103, z: 95.5, rotY: -Math.PI / 2, text: 'SWAP\nSHOWDOWN', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 92.6, z: 95.5, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 103, z: 100.8, color: 0xffd23f });
    props.add(this.group, 'crates', { x: 101.5, z: 95.5, color: 0xc2570a });
    props.add(this.group, 'cones', { x: 93.5, z: 102, color: 0xff6a2a });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0xc2570a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.state !== 'idle' || this.game.dead) return;
    const fee = this.entryFee();
    if (!charge(this.game, fee, 'engine swap showdown')) { this.game.hud.toast('NOT ENOUGH CASH', `${fee} dollars entry`); return; }
    this.state = 'fitting';
    this.timeLeft = DURATION;
    this.carriage.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'engine-swap-showdown', text: `Pick one of three engines - hot pays most, next entry ${fee} dollars` });
    this.game.hud.toast('SWAP OPEN', `Pick an engine - ${DURATION}s - next entry ${fee} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CAR_X, 1, CAR_Z) });
  }

  private fit(e: EngineDef) {
    if (this.state !== 'fitting') return;
    this.state = 'hoist';
    this.hoistT = 0;
    this.carriage.visible = true;
    this.carriage.position.set(CAR_X, 1.0, CAR_Z);
    this.engineMat.color.setHex(e.color);
    this.engineMat.emissive.setHex(e.color);
    this.lastPick = e.id;
    this.swaps++;
    // Lasting choice: consequences land now and persist to the next showdown.
    if (e.id === 'hot') {
      this.feeLevel = Math.min(5, this.feeLevel + 1);
      this.game.wanted.addHeat(HOT_HEAT);
      this.game.hud.toast('HOT SWAP BANKED', `+${e.pay} dollars - +${HOT_HEAT} heat, next entry ${this.entryFee()} dollars`);
    } else if (e.id === 'safe') {
      this.feeLevel = Math.max(0, this.feeLevel - 1);
      this.game.wanted.clear();
      this.game.hud.toast('SAFE SWAP BANKED', `+${e.pay} dollars - heat cleared, next entry ${this.entryFee()} dollars`);
    } else {
      this.game.hud.toast('STREET SWAP BANKED', `+${e.pay} dollars - next entry ${this.entryFee()} dollars`);
    }
    this.save();
    this.game.bus.emit('cash', { amount: e.pay, reason: 'engine swap showdown' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'engine-swap-showdown', text: `${e.name} fitted` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CAR_X, 1, CAR_Z) });
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.carriage.visible = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'engine-swap-showdown', text: why || 'Out of time' });
      this.game.hud.toast('SWAP LOST', why || 'Out of time');
    }
    this.setHud('');
  }

  private stepHoist(d: number) {
    this.hoistT += d;
    const t = Math.min(1, this.hoistT / HOIST_S);
    const y = t < 0.55 ? 1.0 + (3.6 - 1.0) * (t / 0.55) : 3.6 - (3.6 - 1.9) * ((t - 0.55) / 0.45);
    this.carriage.position.y = y;
    if (t >= 1) { this.carriage.visible = false; this.state = 'idle'; this.setHud(''); }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // Front lamp pulses on the one unique emissive material (no allocation).
    this.lampMat.emissiveIntensity = this.state === 'idle' ? 0.8 + Math.sin(this.game.time * 3) * 0.35 : 1.2 + Math.sin(this.game.time * 7) * 0.6;
    const rc = this.state === 'fitting' ? 0x2fd45a : 0xffd23f;
    if (rc !== this.ringColor) { this.ringColor = rc; this.ring.setColor(rc); }
    if (this.state === 'hoist') { this.stepHoist(d); }
    // Keep a rack car on show unless the player has taken it.
    this.carT -= d;
    if ((!this.car || this.car.destroyed) && this.game.player.vehicle !== this.car && this.carT <= 0) { this.carT = 5; this.spawnCar(); }
    const p = this.game.player;
    if (p.vehicle || this.game.dead) { this.setHud(''); return; }
    const near = (p.position.x - CAR_X) ** 2 + (p.position.z - CAR_Z) ** 2 < 36;
    if (this.state === 'fitting') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Out of time - pick an engine'); return; }
      for (const e of ENGINES) {
        if ((p.position.x - e.x) ** 2 + (p.position.z - e.z) ** 2 < 6.76) {
          (this.game as any).interact?.offer({
            id: `engine-swap-fit-${e.id}`, x: e.x, y: 1, z: e.z, r: 2.6, priority: 7,
            label: `Fit ${e.label} - +${e.pay} dollars`,
            act: () => this.fit(e),
          });
        }
      }
      this.setHud(`SWAP - pick an engine - ${Math.ceil(this.timeLeft)}s - next entry ${this.entryFee()} dollars`);
      return;
    }
    if (this.state === 'hoist') { this.setHud('FITTING THE ENGINE...'); return; }
    if (near) {
      (this.game as any).interact?.offer({
        id: 'engine-swap-showdown-start', x: CAR_X, y: 1, z: CAR_Z, r: 6, priority: 4,
        label: `Engine Swap Showdown - ${this.entryFee()} entry, hot pays ${PAY.job} but raises heat and next fee`,
        act: () => this.start(),
      });
      this.setHud(`SWAP - entry ${this.entryFee()} dollars${this.feeLevel > 0 ? ` - hot last time raised it` : ''}`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.lampMat.dispose();
    this.engineMat.dispose();
    delete (this.game as any).engineSwapShowdown;
  }
}
