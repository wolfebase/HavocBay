import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1175, CZ = -386;
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 23;
const STEAL_TIME = 180;
const TOL = 0.24;
const KINDS = ['sedan', 'hatchback-sports', 'suv', 'sedan-sports'];
const COLORS = [0x2fd8ff, 0xffd23f, 0x3cdc5a, 0xff6ec7];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface KioskCar {
  x: number; z: number;
  vehicle: Vehicle | null;
  mesh: THREE.Group | null;
  started: boolean; progress: number; mistakes: number; alarmT: number;
  pattern: number[]; lastTap: number; buzzT: number; buzzIdx: number;
  lastColor: number; buzzFlash: number;
}

function makePattern(seed: number): number[] {
  const out: number[] = [];
  let s = seed * 9301 + 49297;
  const rnd = () => { s = (s * 49297 + 233280) % 233280; return s / 233280; };
  const n = 4 + Math.floor(rnd() * 2);
  for (let i = 0; i < n; i++) out.push(Math.round((0.45 + rnd() * 0.5) * 20) / 20);
  return out;
}

export class KeylessKiosk implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cars: KioskCar[] = [];
  private rings: InstBatch | null = null;
  private keyOrb: THREE.Mesh | null = null;
  private keyMat = mats.uniqueBasic({ color: 0x2fd8ff });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 6 };
  private disposed = false;
  private active = false;
  private remaining = 0;
  private tickAcc = 0;
  private startedCount = 0;

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  constructor(private game: Game) {
    (game as any).keylessKiosk = this;
    this.group.name = 'keyless-kiosk';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    this.spawnFleet();
    this.keyOrb = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), this.keyMat);
    this.keyOrb.position.set(CX + 11, this.gy(CX + 11, CZ) + 3.4, CZ);
    this.keyOrb.userData.noBatch = true;
    this.group.add(this.keyOrb);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const colors: number[] = [];
    const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rotY: number, color: number) => {
      geo.rotateY(rotY); geo.translate(x, y, z);
      const count = geo.attributes.position.count;
      const arr = new Float32Array(count * 3);
      const col = new THREE.Color(color);
      for (let i = 0; i < count; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(geo); colors.push(color);
    };
    for (let s = 0; s < 3; s++) { const zc = CZ - 12 + s * 12; push(new THREE.BoxGeometry(23, 0.18, 12).toNonIndexed(), CX + 11, this.gy(CX + 11, zc) + 0.09, zc, 0, 0x3a3f46); }
    for (let i = 0; i < 4; i++) { const z = CZ - 16.5 + i * 9.2; push(new THREE.BoxGeometry(5.4, 0.06, 0.35).toNonIndexed(), CX + 11, this.gy(CX + 11, z) + 0.2, z, 0, 0x2fd8ff); }
    for (let s = 0; s < 3; s++) { const zc = CZ - 12 + s * 12; push(new THREE.BoxGeometry(0.5, 1.1, 12).toNonIndexed(), CX + 22.4, this.gy(CX + 22.4, zc) + 0.55, zc, 0, 0x8a8f96); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'gantry', { x: CX, z: CZ - 11, text: 'KEYLESS', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: CX + 11.4, y: this.gy(CX + 11.4, CZ) + 4.2, z: CZ, rotY: Math.PI / 2, text: 'KEYS', color: 0x2fd8ff });
    props.add(this.group, 'desk', { x: CX + 11, z: CZ + 6, rotY: Math.PI / 2, text: 'KIOSK', color: 0x2fd8ff });
    props.add(this.group, 'stall', { x: CX + 11, z: CZ - 7, rotY: Math.PI / 2, text: 'HOTWIRE', color: 0xffd23f });
    for (let i = 0; i < 3; i++) props.add(this.group, 'tyres', { x: CX + 19, z: CZ - 13 + i * 3.2, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ + 15 });
    props.add(this.group, 'floodlight', { x: CX + 20, z: CZ - 15, rotY: -Math.PI / 4 });
    props.add(this.group, 'crates', { x: CX + 19, z: CZ + 12, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 20, z: CZ - 8, rotY: 0.2 });
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private spawnFleet() {
    if (this.cars.length >= 4) return;
    const canSpawn = typeof (this.game as any).spawnVehicle === 'function';
    for (let i = 0; i < 4; i++) {
      const x = CX + 11, z = CZ - 16.5 + i * 9.2;
      const car: KioskCar = { x, z, vehicle: null, mesh: null, started: false, progress: 0, mistakes: 0, alarmT: 0, pattern: makePattern(i + 1), lastTap: -10, buzzT: 0.2, buzzIdx: 0, lastColor: -1, buzzFlash: 0 };
      if (canSpawn) {
        try {
          const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
          const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.gy(x, z) + 0.9, z), 0, COLORS[i]);
          if (v) { v.input.handbrake = true; car.vehicle = v; }
        } catch { car.vehicle = null; }
      }
      if (!car.vehicle) {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.6, 4.3), mats.std({ color: COLORS[i], roughness: 0.35, metalness: 0.5 }));
        body.position.y = 0.55; g.add(body);
        const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 2.1), mats.std({ color: 0x101820, roughness: 0.2, metalness: 0.6 }));
        cab.position.set(0, 1.05, -0.2); g.add(cab);
        g.position.set(x, this.gy(x, z), z); this.group.add(g); car.mesh = g;
      }
      this.cars.push(car);
      _m.makeTranslation(x, this.gy(x, z) + 0.06, z);
      this.rings?.setMatrixAt(i, _m);
    }
  }

  private despawnFleet() {
    for (const car of this.cars) {
      if (car.vehicle && !car.vehicle.destroyed && this.game.player.vehicle !== car.vehicle) {
        try { this.game.removeVehicle(car.vehicle); } catch { /* gone */ }
      }
      if (car.mesh) { this.group.remove(car.mesh); car.mesh = null; }
      car.vehicle = null;
    }
    this.cars.length = 0;
  }

  private buzz(car: KioskCar) {
    const speed = Math.max(0.7, 1 - car.progress * 0.07);
    try {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, rate: 0.85 + car.progress * 0.12, position: new THREE.Vector3(car.x, this.gy(car.x, car.z) + 1, car.z) });
    } catch { /* no audio */ }
    car.buzzFlash = 0.25;
    car.buzzIdx++;
    if (car.buzzIdx >= car.pattern.length) car.buzzIdx = 0;
    car.buzzT = car.pattern[car.buzzIdx] * speed;
  }

  private startSteal(force = false) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) { this.game.hud.toast('KIOSK CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    this.active = true; this.remaining = STEAL_TIME; this.startedCount = 0;
    for (const car of this.cars) { car.started = false; car.progress = 0; car.mistakes = 0; car.alarmT = 0; car.pattern = makePattern((Math.random() * 900 | 0) + 1); car.lastTap = -10; car.buzzT = 0.2; car.buzzIdx = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'keyless-kiosk', text: 'Start all 4 kiosk cars by ear' });
    this.game.hud.toast('KEYLESS KIOSK', 'Learn each car by ear, then tap the beat');
  }

  start() { this.startSteal(true); }
  stop() { if (this.active) this.endRun(false); }
  busy() { return this.active; }

  private endRun(win: boolean) {
    this.active = false;
    for (const car of this.cars) { car.progress = 0; car.mistakes = 0; car.alarmT = 0; }
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'keyless-kiosk' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all four kiosk cars' });
      this.game.hud.toast('ALL FOUR STARTED', `+${PAY.gig} dollars bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'keyless-kiosk' });
      this.game.hud.toast('STEAL OVER', 'The kiosk resets its keys');
    }
  }

  private tap(idx: number) {
    if (!this.active || this.disposed) return;
    const car = this.cars[idx]; if (!car) return;
    if (car.started) return;
    if (car.alarmT > 0) { this.game.hud.toast('ALARM LOCKOUT', `${Math.ceil(car.alarmT)}s - wait for the key to cool`); return; }
    const now = this.game.time;
    if (car.lastTap < -5) {
      car.lastTap = now; car.progress = 0; car.buzzIdx = 0; car.buzzT = 0.15;
      this.buzz(car);
      this.game.hud.toast('LISTEN', 'Memorise the buzz gaps, then tap in time');
      return;
    }
    const interval = now - car.lastTap;
    car.lastTap = now;
    const expected = car.pattern[Math.min(car.progress, car.pattern.length - 1)];
    if (Math.abs(interval - expected) <= TOL) {
      car.progress++;
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.55, rate: 1 + car.progress * 0.1, position: new THREE.Vector3(car.x, this.gy(car.x, car.z) + 1, car.z) }); } catch { /* no audio */ }
      if (car.progress >= car.pattern.length) {
        car.started = true; this.startedCount++;
        if (car.vehicle) car.vehicle.input.handbrake = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kiosk car started' });
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(car.x, this.gy(car.x, car.z) + 1, car.z) }); } catch { /* no audio */ }
        this.game.hud.toast(`CAR ${this.startedCount}/4 STARTED`, `+${PAY.job} dollars - drive it off clean`);
        if (this.startedCount >= 4) this.endRun(true);
      } else {
        this.game.hud.toast('IN RHYTHM', `${car.progress}/${car.pattern.length} - the buzz speeds up`);
      }
    } else {
      car.mistakes++;
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(car.x, this.gy(car.x, car.z) + 1, car.z) }); } catch { /* no audio */ }
      if (car.mistakes >= 3) {
        car.mistakes = 0; car.progress = 0; car.alarmT = 10; car.lastTap = -10;
        try { (this.game as any).wanted?.addHeat(15); } catch { /* wanted missing */ }
        this.game.hud.toast('ALARM!', '10s lockout + 15 heat');
      } else {
        this.game.hud.toast('OFF BEAT', `${3 - car.mistakes} mistakes left before the alarm`);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (!this.active) { if (this.isOpen() && this.cars.length < 4) this.spawnFleet(); else if (!this.isOpen() && this.cars.length > 0) this.despawnFleet(); }
    }
    if (this.active) {
      this.remaining -= d;
      if (this.remaining <= 0) { this.endRun(false); }
    }
    const p = this.game.player.position;
    let bestIdx = -1, bestD = 1e9;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const dd = (p.x - car.x) ** 2 + (p.z - car.z) ** 2;
      if (dd < bestD) { bestD = dd; bestIdx = i; }
      if (car.alarmT > 0) car.alarmT -= d;
      car.buzzFlash = Math.max(0, car.buzzFlash - d);
      if (this.active && !car.started && car.alarmT <= 0 && dd < 144) {
        car.buzzT -= d;
        if (car.buzzT <= 0) this.buzz(car);
      }
      const col = car.started ? 0x3cdc5a : car.alarmT > 0 ? 0xff4444 : car.buzzFlash > 0 ? 0xffd23f : 0x2fd8ff;
      if (col !== car.lastColor) { car.lastColor = col; this.rings?.setColorAt(i, _c.setHex(col)); }
    }
    if (this.keyOrb) {
      const s = 1 + (this.active ? 0.35 : 0.15) * Math.sin(this.game.time * 3.2);
      this.keyOrb.scale.set(s, s, s);
      this.keyMat.color.setHex(this.active ? 0xffd23f : 0x2fd8ff);
    }
    if (this.active) {
      this.game.frameBlips.push(this.blip);
      const target = this.cars.find((c) => !c.started);
      if (target) { this.blip.x = target.x; this.blip.z = target.z; this.blip.color = '#ffd23f'; }
      this.setHud(`KEYLESS ${this.startedCount}/4 - ${Math.max(0, Math.ceil(this.remaining))}s - tap the buzz rhythm`);
      if (!this.game.dead && bestIdx >= 0 && bestD < 30 && !this.cars[bestIdx].started) {
        const car = this.cars[bestIdx];
        (this.game as any).interact?.offer({
          id: 'keyless-kiosk-tap', x: car.x, y: this.gy(car.x, car.z) + 1, z: car.z, r: 5.5, priority: 3, vehicleOk: true,
          label: car.alarmT > 0 ? 'Key cooling down...' : `Tap key - buzz ${Math.min(car.progress + 1, car.pattern.length)}/${car.pattern.length}`,
          act: () => this.tap(bestIdx),
        });
      }
    } else if (this.isOpen() && !this.game.dead && bestD < 81 && this.cars.length > 0) {
      this.setHud('');
      (this.game as any).interact?.offer({
        id: 'keyless-kiosk-start', x: CX + 11, y: this.gy(CX + 11, CZ) + 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
        label: `Start kiosk steal - 4 cars, ${STEAL_TIME}s`,
        act: () => this.startSteal(),
      });
    } else if (!this.isOpen()) {
      this.setHud('');
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
    }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'kiosk', name: 'KEYS', glyph: 'K', bg: '#2fd8ff',
      rows: () => [
        { t: 'Keyless Kiosk', s: this.active ? `${this.startedCount}/4 started - ${Math.ceil(this.remaining)}s` : this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00` : 'Closed', c: '#2fd8ff' },
        { t: 'Start the steal', s: `4 cars - ${PAY.job} dollars each`, act: () => this.startSteal() },
      ],
    });
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, started: this.startedCount,
      remaining: Math.ceil(this.remaining), open: this.isOpen(), cars: this.cars.length,
      busy: this.active,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.hud?.remove(); this.hud = null;
    this.despawnFleet();
    this.rings?.dispose(); this.rings = null;
    if (this.keyOrb) { this.keyOrb.geometry.dispose(); this.keyOrb = null; }
    this.keyMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).keylessKiosk;
  }
}
