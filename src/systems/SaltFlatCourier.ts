import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 255, CZ = -866, ROAD_Z = -866;
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 18;
const RUN_TIME = 240;
const CRACK_SPEED = 30;
const GENTLE_SPEED = 28;
const CRACK_R = 7;
const CROSS_R = 3.6;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Gate { x: number; z: number; state: 'intact' | 'cracked' | 'done'; wasInside: boolean; dropT: number }

export class SaltFlatCourier implements System {
  static anchor = { x: CX, z: ROAD_Z, r: 140 };
  private group = new THREE.Group();
  private staticGroup = new THREE.Group();
  private runGroup = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private crust: InstBatch | null = null;
  private rings: InstBatch | null = null;
  private parcel: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private heat = 0;
  private heatTier = 0;
  private heatBand = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffe9a8', size: 9 };
  private disposed = false;
  private active = false;
  private remaining = 0;
  private idx = 0;
  private doneCount = 0;
  private tickAcc = 0;
  private best = 0;
  private car: Vehicle | null = null;
  private gates: Gate[] = [
    { x: CX - 30, z: CZ, state: 'intact', wasInside: false, dropT: 0 },
    { x: CX - 10, z: CZ, state: 'intact', wasInside: false, dropT: 0 },
    { x: CX + 10, z: CZ, state: 'intact', wasInside: false, dropT: 0 },
    { x: CX + 30, z: CZ, state: 'intact', wasInside: false, dropT: 0 },
  ];

  constructor(private game: Game) {
    (game as any).saltFlatCourier = this;
    this.group.name = 'salt-flat-courier';
    this.staticGroup.name = 'salt-flat-courier-road';
    this.runGroup.name = 'salt-flat-courier-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.staticGroup);
    this.game.gfx.scene.add(this.group);
    this.buildRoadDressing();
    this.buildStatic();
    this.buildShed();
    this.buildRunDressing();
    this.buildDressing();
    this.crust = inst.batch('disc', 4, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(4, 1, 4), color: 0xf2ead8 });
    this.rings = inst.batch('ring', 4, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(4.6, 1, 4.6), color: 0xffe9a8 });
    this.refreshGates();
    this.parcel = inst.add('box', { x: CX, y: this.gy(CX, CZ) + 1.3, z: CZ, sx: 0.7, sy: 0.5, sz: 0.7, color: 0xd8a24a, owner: this.group, visible: false });
    this.startRing = inst.add('ring', { x: CX, y: this.gy(CX, ROAD_Z) + 0.06, z: ROAD_Z, scale: 3.5, color: 0xffe9a8, owner: this.staticGroup });
    this.spawnCourierCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try { const s = JSON.parse(localStorage.getItem('havocbay-saltflat-best') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'saltflat', name: 'SALT FLAT', glyph: 'S', bg: '#c98a3a',
      rows: () => [
        { t: 'Salt Flat Courier', s: this.active ? `Gate ${this.doneCount}/4 - ${Math.ceil(this.remaining)}s - cargo ${Math.round(this.heat)}% hot` : this.isOpen() ? 'Open 11:00-18:00 - crack 4 crusts, cross gently, go slow to keep cargo cool' : 'Closed - opens 11:00', c: '#ffe9a8' },
        { t: 'Best run', s: `${this.best} gates`, c: '#ffe9a8' },
      ],
    });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private pushPart(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number) {
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3); const col = new THREE.Color(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(geo);
  }

  private buildStatic() {
    // Tapered salt strip: narrower at both ends, uneven z offsets, sand-into-grass colour.
    const parts: THREE.BufferGeometry[] = [];
    const segs: Array<[number, number, number, number]> = [
      [CX - 31, 14, CZ - 0.6, 6],
      [CX - 22, 16, CZ + 0.5, 8.5],
      [CX - 10, 20, CZ - 0.4, 11],
      [CX + 4, 20, CZ + 0.5, 12],
      [CX + 20, 20, CZ - 0.5, 11],
      [CX + 30, 16, CZ + 0.4, 8.5],
      [CX + 35, 10, CZ - 0.6, 6],
    ];
    for (const [x, len, z, w] of segs) this.pushPart(parts, new THREE.BoxGeometry(len, 0.14, w).toNonIndexed(), x, this.gy(x, z) + 0.07, z, 0xaea27c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.staticGroup.add(mesh);
  }

  private buildShed() {
    const x = CX + 24, z = ROAD_Z + 13, y = this.gy(x, z);
    const parts: THREE.BufferGeometry[] = [];
    this.pushPart(parts, new THREE.BoxGeometry(3.4, 2.4, 2.6).toNonIndexed(), x, y + 1.2, z, 0x8a6a48);
    this.pushPart(parts, new THREE.BoxGeometry(4.1, 0.25, 3.3).toNonIndexed(), x, y + 2.55, z, 0x4a3d2e);
    this.pushPart(parts, new THREE.BoxGeometry(0.9, 1.9, 0.15).toNonIndexed(), x - 0.8, y + 0.95, z + 1.32, 0x3a2c1c);
    this.pushPart(parts, new THREE.BoxGeometry(0.8, 0.8, 0.15).toNonIndexed(), x + 0.9, y + 1.55, z + 1.32, 0xc9c2a8);
    this.pushPart(parts, new THREE.BoxGeometry(1.2, 1.2, 1.2).toNonIndexed(), x + 2.6, y + 0.6, z, 0xd8a24a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.staticGroup.add(mesh);
  }

  private buildRunDressing() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = this.gates[i];
      this.pushPart(parts, new THREE.CylinderGeometry(4.3, 4.3, 0.08, 18).toNonIndexed(), g.x, this.gy(g.x, g.z) + 0.16, g.z, 0xf6f0e0);
      this.pushPart(parts, new THREE.BoxGeometry(0.18, 0.5, 8.6).toNonIndexed(), g.x - 4.6, this.gy(g.x - 4.6, g.z) + 0.25, g.z, 0x9a9284);
      this.pushPart(parts, new THREE.BoxGeometry(0.18, 0.5, 8.6).toNonIndexed(), g.x + 4.6, this.gy(g.x + 4.6, g.z) + 0.25, g.z, 0x9a9284);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildRoadDressing() {
    // Only a plain sign marks the depot; the shed and parked courier car stand with it.
    props.add(this.staticGroup, 'sign', { x: CX - 9, z: ROAD_Z + 11, rotY: Math.PI, text: 'COURIER', color: 0x9a8a6a });
    props.add(this.staticGroup, 'crates', { x: CX - 14, z: ROAD_Z + 11, rotY: 0.3, color: 0xd8a24a });
    props.add(this.staticGroup, 'barrels', { x: CX + 14, z: ROAD_Z + 11, rotY: -0.2, color: 0x2f8f5b });
  }

  private buildDressing() {
    for (const g of this.gates) {
      props.add(this.runGroup, 'cones', { x: g.x - 6.5, z: g.z, rotY: Math.PI / 2, color: 0xff7a2a });
      props.add(this.runGroup, 'barrier', { x: g.x - 6.5, z: g.z + 5.5, rotY: Math.PI / 2, color: 0xd8322a });
      props.add(this.runGroup, 'barrier', { x: g.x + 6.5, z: g.z - 5.5, rotY: Math.PI / 2, color: 0xd8322a });
      props.add(this.runGroup, 'cones', { x: g.x + 6.5, z: g.z, rotY: -Math.PI / 2, color: 0xff7a2a });
    }
  }

  private spawnCourierCar() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : ('van' in VEHICLE_SPECS ? 'van' : 'sedan');
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, this.gy(CX, ROAD_Z + 11) + 0.9, ROAD_Z + 11), Math.PI / 2, 0xd8a24a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private refreshGates() {
    for (let i = 0; i < 4; i++) {
      const g = this.gates[i];
      _m.makeTranslation(g.x, this.gy(g.x, g.z) + 0.22, g.z);
      this.crust?.setMatrixAt(i, _m);
      this.rings?.setMatrixAt(i, _m);
      this.crust?.setColorAt(i, _c.set(g.state === 'done' ? 0x3cdc5a : g.state === 'cracked' ? 0xd8a03a : 0xf2ead8));
      this.rings?.setColorAt(i, _c.set(g.state === 'done' ? 0x3cdc5a : g.state === 'cracked' ? 0xffc83a : 0xffe9a8));
    }
    if (this.crust) this.crust.instanceMatrix.needsUpdate = true;
    if (this.rings) this.rings.instanceMatrix.needsUpdate = true;
  }

  private resetGates() {
    for (const g of this.gates) { g.state = 'intact'; g.wasInside = false; g.dropT = 0; }
    this.idx = 0; this.doneCount = 0;
    this.refreshGates();
  }

  private sound(ok: boolean) {
    const audio = (this.game as any).audio;
    if (audio?.play) {
      try { audio.play(ok ? '/assets/audio/kenney-interface-sounds/bong_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 2, CZ) }); } catch { /* optional */ }
    }
  }

  private start() {
    if (this.active || !this.isOpen() || this.disposed) return;
    const v = this.game.player.vehicle;
    if (!v) {
      if (!this.car || this.car.destroyed) this.spawnCourierCar();
      if (!this.car || this.car.destroyed) {
        this.game.hud.toast('NO COURIER CAR', 'Get in any vehicle and try again');
        return;
      }
    }
    this.active = true; this.runGroup.visible = true; this.remaining = RUN_TIME; this.tickAcc = 0;
    this.heat = 0; this.heatTier = 0; this.heatBand = -1;
    this.resetGates();
    this.parcel?.setVisible(true);
    this.parcel?.setColor(0xd8a24a);
    this.game.bus.emit('mission', { kind: 'start', id: 'salt-flat-courier', text: 'Crack 4 salt crusts, cross gently, keep the cargo cool' });
    this.game.hud.toast('COURIER RUN', 'Fast heats the cargo - slow pays more');
    this.sound(true);
  }

  private finish(ok: boolean) {
    const done = this.doneCount;
    this.active = false;
    this.runGroup.visible = false;
    this.parcel?.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'salt-flat-courier' });
    if (ok) {
      const bonus = Math.max(50, Math.round(PAY.gig * (1 - this.heat / 150)));
      this.game.bus.emit('cash', { amount: bonus, reason: 'salt flat courier bonus' });
      this.game.hud.toast('PARCEL DELIVERED', `All 4 gates - bonus ${bonus} dollars (${Math.round(this.heat)}% hot)`);
      if (done > this.best) { this.best = done; try { localStorage.setItem('havocbay-saltflat-best', JSON.stringify({ best: this.best })); } catch { /* first run */ } }
    } else {
      this.game.hud.toast('RUN FAILED', `${done} of 4 gates done`);
    }
    this.setHud('');
  }

  private stop(_ok = false) { if (this.active) this.finish(false); else this.setHud(''); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private currentVehicle(): Vehicle | null {
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) return v;
    if (this.car && !this.car.destroyed) return this.car;
    return null;
  }

  private stepHeat(d: number) {
    if (!this.active) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return; // cargo only heats while it rides
    this.heat += (0.45 + v.speedKmh * 0.006) * d;
    const tier = Math.floor(this.heat / 25);
    if (tier > this.heatTier) {
      this.heatTier = tier;
      try { this.game.wanted.addHeat(15 * tier); } catch { /* wanted not ready */ }
      if (this.heatTier >= 2) this.game.hud.toast('CARGO HEATING', `${Math.round(this.heat)}% hot - slow down or lose pay`);
    }
    const band = Math.floor(this.heat / 25);
    if (band !== this.heatBand) {
      this.heatBand = band;
      this.parcel?.setColor(band >= 3 ? 0xff2211 : band === 2 ? 0xff4a22 : band === 1 ? 0xe06a2a : 0xd8a24a);
    }
    if (this.heat >= 100) {
      this.game.hud.toast('CARGO BOILED', 'Too hot - run failed');
      this.finish(false);
    }
  }

  private crackCheck() {
    if (!this.active || this.idx >= 4) return;
    const v = this.currentVehicle();
    if (!v) return;
    const g = this.gates[this.idx];
    if (g.state !== 'intact') return;
    const dx = v.position.x - g.x, dz = v.position.z - g.z;
    if (dx * dx + dz * dz < CRACK_R * CRACK_R && (v.speedKmh >= CRACK_SPEED || v.slip > 0.3)) {
      g.state = 'cracked';
      this.refreshGates();
      this.game.hud.toast('CRUST CRACKED', 'Now cross it gently - under 28 km/h');
      this.sound(true);
    }
  }

  private crossCheck(dt: number) {
    if (!this.active || this.idx >= 4) return;
    const v = this.currentVehicle();
    if (!v) return;
    const g = this.gates[this.idx];
    if (g.dropT > 0) g.dropT -= dt;
    const dx = v.position.x - g.x, dz = v.position.z - g.z;
    const inside = dx * dx + dz * dz < CROSS_R * CROSS_R;
    if (g.state === 'cracked' && inside && !g.wasInside && g.dropT <= 0) {
      if (v.speedKmh <= GENTLE_SPEED) {
        g.state = 'done'; this.doneCount++;
        const pay = Math.max(20, Math.round(PAY.job * (1 - this.heat / 200)));
        this.game.bus.emit('cash', { amount: pay, reason: 'salt crust crossed' });
        this.game.hud.toast('GENTLE CROSSING', `+${pay} dollars - ${this.doneCount}/4 - ${Math.round(this.heat)}% hot`);
        this.sound(true);
        this.refreshGates();
        this.idx++;
        if (this.idx >= 4) { this.finish(true); return; }
      } else {
        g.dropT = 2;
        this.remaining = Math.max(0, this.remaining - 10);
        this.game.hud.toast('PARCEL THROWN', 'Too fast on cracked crust - 10s lost');
        this.sound(false);
        if (this.remaining <= 0) { this.finish(false); return; }
      }
    }
    g.wasInside = inside;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const roadDx = cam.x - CX, roadDz = cam.z - ROAD_Z;
    this.staticGroup.visible = roadDx * roadDx + roadDz * roadDz < NEAR * NEAR;
    const runDx = cam.x - CX, runDz = cam.z - CZ;
    this.group.visible = runDx * runDx + runDz * runDz < NEAR * NEAR || this.active;
    if (!this.staticGroup.visible && !this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.crackCheck(); }
    const p = this.game.player.position;
    const nearDepot = (p.x - CX) ** 2 + (p.z - ROAD_Z) ** 2 < 81;
    if (this.active) {
      this.remaining -= d;
      if (this.remaining <= 0) { this.finish(false); return; }
      this.stepHeat(d);
      if (!this.active) return;
      this.crossCheck(d);
      if (!this.active) return;
      const v = this.currentVehicle();
      if (v) this.parcel?.set(v.position.x, v.position.y + 1.3, v.position.z, 1);
      const g = this.gates[this.idx];
      const open = this.isOpen();
      this.setHud(`SALT ${this.doneCount}/4 - ${Math.ceil(this.remaining)}s - HEAT ${Math.round(this.heat)}% - ${g ? (g.state === 'intact' ? 'CRACK IT FAST' : g.state === 'cracked' ? 'CROSS GENTLY <28' : '') : ''}${open ? '' : ' (off hours)'}`);
      this.blip.x = g ? g.x : CX; this.blip.z = g ? g.z : CZ;
      this.blip.color = g && g.state === 'cracked' ? '#3cdc5a' : '#ffe9a8';
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      if (!this.game.dead && nearDepot) {
        if (this.isOpen()) {
          (this.game as any).interact?.offer({
            id: 'salt-flat-start', x: CX, y: this.gy(CX, ROAD_Z) + 1, z: ROAD_Z, r: 9, priority: 3, vehicleOk: true,
            label: `Start salt flat courier - cool cargo pays more`,
            act: () => this.start(),
          });
          this.blip.x = CX; this.blip.z = ROAD_Z; this.blip.color = '#ffe9a8';
          this.game.frameBlips.push(this.blip);
        } else {
          this.setHud('SALT FLAT COURIER - OPENS 11:00');
        }
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.staticGroup.visible, heat: Math.round(this.heat), done: this.doneCount, gate: this.idx, state: this.gates[this.idx]?.state ?? 'done', remaining: Math.ceil(this.remaining), open: this.isOpen(), busy: this.active };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.staticGroup);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.crust?.dispose(); this.rings?.dispose();
    this.parcel?.remove(); this.startRing?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).saltFlatCourier;
  }
}
