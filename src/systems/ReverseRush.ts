import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -164, CZ = -246, NEAR = 300;
// Start kit on the pavement block north-east of the -164/-246 crossing
// (11 m clear of both centre lines); gates/hoops show only while a run is on.
const START_X = -153, START_Z = -235;
const OPEN_H = 11, CLOSE_H = 19, RUSH_T = 180, TOUCH_PENALTY = 10;
const CLEAN_R = 3.2, PASS_R = 5.5;

interface Gate { x: number; z: number; dx: number; dz: number; rotY: number; done: boolean; clean: boolean; prevD: number; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class ReverseRush implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private scratch = new THREE.Vector3();
  private spawned = false;
  private fallback: THREE.Group | null = null;
  private gates: Gate[] = [];
  private order: number[] = [];
  private seq = 0;
  private left = RUSH_T;
  private cleanCount = 0;
  private touched = false;
  private acc = 0;
  private fwdSamples = 0;
  private lastFlipFrame = -1;
  private blip: Blip = { x: START_X, z: START_Z, color: '#39d5ff', size: 10 };
  private hoops!: InstBatch;
  private rings!: InstBatch;
  private cones!: InstBatch;
  private startRing!: InstHandle;
  private bannerMat = mats.unique({ color: 0x0a2233, emissive: 0x39d5ff, emissiveIntensity: 1.1, roughness: 0.5 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).reverseRush = this;
    this.group.name = 'reverse-rush';
    this.game.gfx.scene.add(this.group);
    this.buildGates();
    this.buildStart();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop('WRECKED', 'The rush is over'); });
    this.refreshGateVisuals();
  }

  private buildGates() {
    const defs: [number, number, number, number][] = [
      [CX, -328, 1, 0], [-205, -328, 1, 0], [-246, -328, 0, -1],
      [-246, -270, 0, -1], [-246, -246, -1, 0],
    ];
    for (const [x, z, dx, dz] of defs) this.gates.push({ x, z, dx, dz, rotY: Math.atan2(dx, dz), done: false, clean: false, prevD: 0 });
    this.order = [4, 3, 2, 1, 0];
    this.hoops = inst.batch('hoop', this.gates.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4.6, 4.6, 4.6) });
    this.rings = inst.batch('ring', this.gates.length, { owner: this.group, base: new THREE.Matrix4().makeScale(5.5, 5.5, 5.5) });
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      _m.makeRotationY(g.rotY); _m.setPosition(g.x, 4.6, g.z);
      this.hoops.setMatrixAt(i, _m);
      _m.makeTranslation(g.x, 0.06, g.z);
      this.rings.setMatrixAt(i, _m);
    }
    this.hoops.visible = false; this.rings.visible = false;
  }

  private buildStart() {
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0x39d5ff, owner: this.group });
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(0.25, 4.6, 0.25, START_X + 6, 2.3, START_Z);
    add(0.25, 4.6, 0.25, START_X + 6, 2.3, START_Z + 10);
    add(0.3, 1.1, 10.4, START_X + 6, 4.6, START_Z + 5);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.bannerMat);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    this.cones = inst.batch(prop('coneUnit'), 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.9, 0.6) });
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(START_X + 2 + i * 2, 0, START_Z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(0xff7722));
    }
  }

  busy() { return this.active; }

  private openNow() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private start() {
    if (this.active || this.game.dead) return;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    let car: Vehicle | null = null;
    if (this.game.player.vehicle && !this.game.player.vehicle.destroyed) car = this.game.player.vehicle;
    else if (typeof this.game.spawnVehicle === 'function') {
      try { car = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, 0.9, START_Z), Math.PI / 2, 0x39d5ff); this.spawned = true; } catch { car = null; }
      if (car) { this.game.player.enter(car); this.game.bus.emit('playerEnterVehicle', { vehicle: car }); }
    }
    if (!car) {
      this.fallback = new THREE.Group();
      this.fallback.position.set(START_X, 0.6, START_Z);
      const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.7, 4.4), mats.std({ color: 0x39d5ff, roughness: 0.35, metalness: 0.5 }));
      body.position.y = 0.4; this.fallback.add(body);
      this.group.add(this.fallback);
    }
    this.car = car; this.active = true; this.seq = 0; this.left = RUSH_T;
    this.cleanCount = 0; this.touched = false; this.acc = 0; this.fwdSamples = 0; this.lastFlipFrame = -1;
    for (const g of this.gates) { g.done = false; g.clean = false; g.prevD = 0; }
    this.hoops.visible = true; this.rings.visible = true;
    this.refreshGateVisuals();
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-rush', text: 'Reverse Rush: five gates backwards' });
    this.game.hud.toast('REVERSE RUSH', 'W drives backwards - gates 5 to 1, clean pays');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private stop(big: string, small: string, pass = false) {
    if (!this.active) return;
    this.active = false;
    this.hoops.visible = false; this.rings.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'reverse-rush' });
    this.game.hud.toast(big, small);
    if (this.fallback) { this.group.remove(this.fallback); this.fallback.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.fallback = null; }
    this.car = null;
  }

  private finish() {
    const allClean = this.cleanCount === this.gates.length;
    if (allClean) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'reverse rush all clean' });
    this.stop(allClean ? 'GIG BANKED' : 'RUSH DONE', allClean ? `All 5 clean - +${PAY.gig} dollars` : `${this.cleanCount}/5 clean`, true);
  }

  private refreshGateVisuals() {
    const cur = this.active ? this.order[this.seq] : -1;
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      const col = g.done ? (g.clean ? 0xffd23f : 0xff5544) : i === cur ? 0x39d5ff : 0x2a5f78;
      this.hoops.setColorAt(i, _c.setHex(col));
      this.rings.setColorAt(i, _c.setHex(col));
    }
  }

  fixedUpdate(_dt: number) {
    if (!this.active || !this.car || this.game.player.vehicle !== this.car) return;
    if (this.game.frame === this.lastFlipFrame) return;
    this.lastFlipFrame = this.game.frame;
    this.car.input.throttle = -this.car.input.throttle;
  }

  private pos(out: THREE.Vector3) {
    if (this.car && !this.car.destroyed) return out.copy(this.car.position);
    return out.copy(this.game.player.position);
  }

  private updateRush(dt: number) {
    const v = this.car;
    if (v && this.game.player.vehicle !== v) { this.stop('CAR LEFT', 'Get back in the rush car'); return; }
    this.left -= dt;
    if (this.left <= 0) { this.stop('TIME UP', 'The gates went cold'); return; }
    const p = this.pos(this.scratch);
    (this.game as any).lastMouseLook = this.game.time;
    const gate = this.gates[this.order[this.seq]];
    if (!gate || gate.done) { this.finish(); return; }
    if (!this.touched) {
      const nx = Math.round(p.x / 82) * 82, nz = Math.round(p.z / 82) * 82;
      if (Math.abs(p.x - nx) > 9.2 && Math.abs(p.z - nz) > 9.2) this.touched = true;
    }
    const d = (p.x - gate.x) * gate.dx + (p.z - gate.z) * gate.dz;
    const lat = Math.abs((p.x - gate.x) * -gate.dz + (p.z - gate.z) * gate.dx);
    if (gate.prevD < 0 && d >= 0 && lat < PASS_R) {
      const clean = lat < CLEAN_R && !this.touched;
      gate.done = true; gate.clean = clean;
      if (clean) { this.cleanCount++; this.game.bus.emit('cash', { amount: PAY.job, reason: 'reverse rush clean gate' }); this.game.hud.toast(`GATE ${this.order[this.seq] + 1} CLEAN`, `+${PAY.job} dollars`); }
      else { this.left = Math.max(1, this.left - TOUCH_PENALTY); this.game.hud.toast(`GATE ${this.order[this.seq] + 1} TOUCHED`, `-${TOUCH_PENALTY} seconds`); }
      this.touched = false; this.seq++;
      this.refreshGateVisuals();
      if (this.seq >= this.order.length) { this.finish(); return; }
    }
    gate.prevD = d;
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (v && v.speed > 3) { this.fwdSamples++; if (this.fwdSamples >= 2) this.stop('WENT FORWARDS', 'Reverse Rush is backwards only'); return; }
      else this.fwdSamples = 0;
    }
    this.blip.x = gate.x; this.blip.z = gate.z; this.blip.color = '#39d5ff';
    this.game.frameBlips.push(this.blip);
    const pulse = 1 + Math.sin(this.game.time * 4) * 0.05;
    _m.makeRotationY(gate.rotY); _m.setPosition(gate.x, 4.6 * pulse, gate.z);
    this.hoops.setMatrixAt(this.order[this.seq], _m);
    this.setHud(`REVERSE GATE ${this.order[this.seq] + 1}/5 (reverse) - ${Math.ceil(this.left)}s - ${this.cleanCount} clean - ${this.touched ? 'KERB!' : 'clean so far'}`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.bannerMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * 3) * 0.35;
    const p = this.game.player.position;
    const nearStart = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 49;
    if (this.active) { this.updateRush(dt); return; }
    this.setHud('');
    if (nearStart && !this.game.dead) {
      if (this.openNow()) {
        (this.game as any).interact?.offer({
          id: 'reverse-rush', x: START_X, y: 1, z: START_Z, r: 7, priority: 4, vehicleOk: true,
          label: `Reverse Rush - 5 gates backwards, all clean pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      } else this.setHud(`Reverse Rush opens ${OPEN_H}:00 - ${CLOSE_H}:00`);
    }
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.active && this.seq < this.order.length ? this.order[this.seq] + 1 : 0, left: Math.ceil(this.left), clean: this.cleanCount };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && this.spawned && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.hoops?.dispose(); this.rings?.dispose(); this.cones?.dispose();
    this.startRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.bannerMat.dispose();
    this.hud?.remove();
    delete (this.game as any).reverseRush;
  }
}
