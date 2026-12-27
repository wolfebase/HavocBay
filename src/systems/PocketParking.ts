import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -287, CZ = -369;
const NEAR = 300;
const BAY_COUNT = 6;
const BAY_Z = -362;
const BAY_SPACING = 9.2;
const PARK_TIME = 90;
const PARK_RADIUS = 3.4;
const OPEN_H = 9, CLOSE_H = 21;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Bay { x: number; z: number; }

function bayX(i: number): number { return CX - (BAY_COUNT - 1) * BAY_SPACING / 2 + i * BAY_SPACING; }

export class PocketParking implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private bays: Bay[] = [];
  private rings: InstBatch | null = null;
  private ringColors: number[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: BAY_Z, color: '#ffd23f', size: 3 };
  private disposed = false;
  private active = false;
  private bayIdx = -1;
  private remaining = 0;
  private nextBay = 0;
  private dwell = 0;
  private tickAcc = 0;
  private completed = 0;
  private shownSec = -1;

  constructor(private game: Game) {
    (game as any).pocketParking = this;
    this.group.name = 'pocket-parking';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < BAY_COUNT; i++) this.bays.push({ x: bayX(i), z: BAY_Z });
    this.build();
    this.rings = inst.batch('ring', BAY_COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    for (let i = 0; i < BAY_COUNT; i++) {
      _m.makeTranslation(this.bays[i].x, 0.06, this.bays[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x35d8ff));
      this.ringColors.push(0x35d8ff);
    }
    this.spawnDisplayCar();
    this.registerPhone();
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private load() {
    try { this.completed = Number(JSON.parse(localStorage.getItem('havocbay-pocket-parking') ?? '{}').done) || 0; } catch { this.completed = 0; }
  }
  private save() { try { localStorage.setItem('havocbay-pocket-parking', JSON.stringify({ done: this.completed })); } catch { /* private mode */ } }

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
    // Asphalt pad for the six-bay strip in the docks yard (kept inside 55 x 55 m).
    push(new THREE.BoxGeometry(55, 0.12, 8.5).toNonIndexed(), CX, 0.06, BAY_Z, 0, 0x33363c);
    // White bay dividers at the edges of the six bays.
    for (let i = 0; i <= BAY_COUNT; i++) {
      push(new THREE.BoxGeometry(0.18, 0.14, 8.2).toNonIndexed(), CX - 23 - BAY_SPACING / 2 + i * BAY_SPACING, 0.07, BAY_Z, 0, 0xd8dce2);
    }
    // Kerb line on the south edge.
    push(new THREE.BoxGeometry(55, 0.22, 0.5).toNonIndexed(), CX, 0.11, BAY_Z - 4.6, 0, 0x8d929a);
    // Painter's strip behind the desk.
    push(new THREE.BoxGeometry(10, 0.1, 1.2).toNonIndexed(), CX, 0.05, CZ + 0.6, 0, 0x2f8f5b);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'desk', { x: CX, z: CZ, text: 'PARK', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 1.6, text: 'POCKET\nPARK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ + 1, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ + 1, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX - 26, z: BAY_Z + 3.6, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'cones', { x: CX + 26, z: BAY_Z + 3.6, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: CX - 16, z: CZ - 1, rotY: 0.2, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX + 16, z: CZ - 1, rotY: -0.15, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 22, z: CZ + 1, rotY: 0.3 });
    props.add(this.group, 'tyres', { x: CX + 23, z: CZ + 1, color: 0xd8322a });
  }

  private spawnDisplayCar() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(this.bays[0].x, 0.9, BAY_Z), Math.PI / 2, 0x2a6fd8);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { this.car = null; }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'pocketpark', name: 'PARK', glyph: 'P', bg: '#b8860b',
      rows: () => this.phoneRows(),
    });
  }

  private phoneRows(): { t: string; s: string; c?: string; act?: () => void }[] {
    if (this.active) {
      return [
        { t: `Bay ${this.bayIdx + 1} booked`, s: `Park inside before ${Math.ceil(this.remaining)}s runs out`, c: '#ffd23f' },
        { t: 'Reward', s: `${PAY.job} dollars + 10 heat wiped`, c: '#3cdc5a' },
        { t: 'Cancel booking', s: 'No refund', act: () => this.cancelBooking() },
      ];
    }
    const open = this.isOpen();
    const next = this.bays[this.nextBay];
    return [
      { t: `Next bay ${this.nextBay + 1}`, s: `x ${Math.round(next.x)}, z ${Math.round(next.z)}`, c: '#35d8ff' },
      { t: open ? 'Open 09:00-21:00' : 'Closed - opens 09:00', s: `Fee ${PAY.petty} dollars, ${PARK_TIME}s to park`, c: open ? '#3cdc5a' : '#ff8877' },
      { t: 'Book bay', s: open ? `${PAY.petty} dollars` : 'Closed now', c: '#ffd23f', act: () => this.book(this.nextBay) },
      { t: 'Booked so far', s: `${this.completed} bays banked` },
    ];
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  book(idx: number) {
    if (this.disposed || this.active) return;
    if (idx < 0 || idx >= BAY_COUNT) idx = this.nextBay;
    if (!this.isOpen()) { this.game.hud.toast('POCKET PARK CLOSED', 'Opens 09:00'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'pocket parking booking' });
    this.active = true; this.bayIdx = idx; this.remaining = PARK_TIME; this.dwell = 0; this.shownSec = -1;
    this.refreshRings(0xffd23f);
    const b = this.bays[idx];
    this.blip.x = b.x; this.blip.z = b.z; this.blip.color = '#ffd23f';
    this.game.hud.toast(`BAY ${idx + 1} BOOKED`, `${PARK_TIME}s - park inside the gold ring`);
    this.nextBay = (idx + 1) % BAY_COUNT;
    this.playCue();
  }

  private cancelBooking() {
    if (!this.active) return;
    this.active = false; this.bayIdx = -1; this.remaining = 0; this.dwell = 0;
    this.refreshRings(0x35d8ff);
    this.game.hud.toast('BOOKING CANCELLED', 'No refund');
    this.setHud('');
  }

  private finish(success: boolean) {
    const wasActive = this.active;
    this.active = false; this.bayIdx = -1; this.remaining = 0; this.dwell = 0; this.shownSec = -1;
    this.refreshRings(0x35d8ff);
    this.setHud('');
    if (!wasActive) return;
    if (success) {
      this.completed++; this.save();
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pocket parking' });
      try { this.game.wanted?.addHeat(-10); } catch { /* wanted not ready */ }
      this.game.hud.toast('PARKED IN TIME', `+${PAY.job} dollars, 10 heat wiped`);
      this.busMission(true);
      this.playCue();
    } else {
      this.game.hud.toast('BOOKING EXPIRED', 'The bay went to someone else');
      this.busMission(false);
    }
  }

  private busMission(ok: boolean) {
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'pocket-parking' });
  }

  private refreshRings(color: number) {
    if (!this.rings) return;
    for (let i = 0; i < BAY_COUNT; i++) {
      const c = this.active && i === this.bayIdx ? color : this.ringColors[i];
      if (this.ringColors[i] !== c) { this.ringColors[i] = c; this.rings.setColorAt(i, _c.setHex(c)); }
    }
  }

  private playCue() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, BAY_Z) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (!near && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);

    if (this.active) {
      this.remaining -= d;
      if (this.remaining <= 0) { this.remaining = 0; this.finish(false); }
      else this.checkParked(d);
      // 1 Hz HUD + booked-ring pulse.
      this.tickAcc += dt;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        const sec = Math.ceil(this.remaining);
        if (sec !== this.shownSec) { this.shownSec = sec; this.setHud(`BAY ${this.bayIdx + 1} - ${sec}s - park inside the gold ring`); }
        if (this.rings && this.bayIdx >= 0) this.rings.setColorAt(this.bayIdx, _c.setHex(sec <= 10 ? 0xff5533 : 0xffd23f));
      }
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud(near && this.isOpen() ? 'POCKET PARK - book a bay, park in 90s, bank the fee' : '');
      if (near) this.offerBooking();
    }
  }

  private checkParked(d: number) {
    const v = this.game.player.vehicle;
    const b = this.bays[this.bayIdx];
    if (!v || v.destroyed) { this.dwell = 0; return; }
    const dist = Math.hypot(v.position.x - b.x, v.position.z - b.z);
    if (dist < PARK_RADIUS && v.speedKmh < 4) {
      this.dwell += d;
      if (this.dwell >= 1) this.finish(true);
    } else this.dwell = 0;
  }

  private offerBooking() {
    const p = this.game.player.position;
    let best = -1, bestD = 36; // 6 m
    for (let i = 0; i < BAY_COUNT; i++) {
      const d = (p.x - this.bays[i].x) ** 2 + (p.z - this.bays[i].z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0 || this.game.dead) return;
    (this.game as any).interact?.offer({
      id: 'pocket-parking-book', x: this.bays[best].x, y: 1, z: this.bays[best].z, r: 6, priority: 3,
      label: `Book bay ${best + 1} - ${PAY.petty} dollars`,
      vehicleOk: true,
      act: () => this.book(best),
    });
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, bay: this.bayIdx,
      remaining: Math.ceil(this.remaining), open: this.isOpen(),
      completed: this.completed, bays: BAY_COUNT, nextBay: this.nextBay,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.rings?.dispose(); this.rings = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).pocketParking;
  }
}
