/**
 * S359 — Havoc Bay Caravan Park. A fenced 60 x 48 m park on the west outskirts
 * at (-720, 180): 12 pitches in two rows of six, a warden cabin, a shower
 * block, laundry line and a communal fire ring. Press E at a pitch for a
 * 30 dollar pitch pass (persisted), E at the cabin for a 5-minute grey-water
 * shift (6 pitches in order, hold E 2 s each), E at the fire ring for a
 * 5 dollar log (+15 HP). Open 07:00-23:00. One merged kit + two InstancedMeshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = -720, CZ = 180;
const OPEN_FROM = 7, OPEN_TO = 23;
const PITCH_COUNT = 12;
const CABIN = { x: CX + 22, z: CZ - 18 };
const FIRE = { x: CX, z: CZ + 14 };
const SHOWER = { x: CX - 22, z: CZ - 18 };
const SHIRT = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5, 0xd96bd9, 0x5ad68a];
const COAT = [0xe8e2d4, 0xc94f4f, 0x4f7ac9, 0x4fc98a, 0x4fc9c0, 0x9a8ad9, 0xd9b24f, 0x8ad9d0];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; } g.deleteAttribute('uv'); return g; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class CaravanPark implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  static anchor = { x: CX, z: CZ, r: 700 };
  private disposed = false;
  private group = new THREE.Group();
  private caravans!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private fireLight!: THREE.PointLight;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = '';
  private lastHud = '';
  private wasVisible = false;
  private announced = false;
  private base = 0;
  private pitchX = new Float32Array(PITCH_COUNT);
  private pitchZ = new Float32Array(PITCH_COUNT);
  private pitchY = new Float32Array(PITCH_COUNT);
  private pitchTaken = new Int8Array(PITCH_COUNT);
  private ownedPitch = -1;
  private passUntil = -1;
  private passDay = 0;
  private day = 0;
  private peopleX = new Float32Array(10);
  private peopleZ = new Float32Array(10);
  private peopleTx = new Float32Array(10);
  private peopleTz = new Float32Array(10);
  private peopleWait = new Float32Array(10);
  private shifting = false;
  private shiftT = 0;
  private shiftIdx = 0;
  private holdT = 0;
  private fireCd = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).caravanPark = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    for (let i = 0; i < PITCH_COUNT; i++) {
      const row = i < 6 ? 0 : 1;
      this.pitchX[i] = CX - 24 + (i % 6) * 9.6;
      this.pitchZ[i] = CZ - 8 + row * 15;
      try { const y = game.city.heightAt(this.pitchX[i], this.pitchZ[i]); this.pitchY[i] = Number.isFinite(y) ? y : this.base; } catch { this.pitchY[i] = this.base; }
      this.pitchTaken[i] = i % 3 === 0 ? 1 : 0;
    }
    try {
      const saved = JSON.parse(localStorage.getItem('havocbay-caravan') || 'null');
      if (saved && Number.isInteger(saved.pitch) && saved.pitch >= 0 && saved.pitch < PITCH_COUNT) this.ownedPitch = saved.pitch;
    } catch { /* no save */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid:#ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    for (let i = 0; i < 10; i++) {
      const pi = i % PITCH_COUNT;
      this.peopleX[i] = this.pitchX[pi] + 2; this.peopleZ[i] = this.pitchZ[pi] + 1.5;
      this.peopleTx[i] = this.peopleX[i]; this.peopleTz[i] = this.peopleZ[i];
      this.peopleWait[i] = i * 0.9;
    }
    this.buildKit();
    this.buildCaravans();
    this.buildPeople();
    this.fireLight = new THREE.PointLight(0xff8a3d, 0, 26, 1.7);
    this.fireLight.position.set(FIRE.x, this.base + 1.2, FIRE.z);
    this.group.add(this.fireLight);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.shifting || this.ownedPitch >= 0, visible: this.group.visible,
      pitches: PITCH_COUNT, residents: 10, owned: this.ownedPitch, shifting: this.shifting,
      shiftIdx: this.shiftIdx, open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    const out = mergeGeometries(parts, false)!;
    parts.forEach((p) => p.dispose());
    return out;
  }

  private caravanGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(3.4, 1.7, 1.9), 0, 1.25, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.25, 2.1), 0, 2.22, 0, 0, 0, 0, 0x8a4a2b));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.12), -0.9, 1.25, 0.98, 0, 0, 0, 0x9fd8f0));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.12), 0.9, 1.25, 0.98, 0, 0, 0, 0x9fd8f0));
    parts.push(part(new THREE.BoxGeometry(0.7, 1.5, 0.12), 1.55, 1.1, 0.98, 0, 0, 0, 0x6a4a2e));
    parts.push(part(new THREE.BoxGeometry(1.6, 0.3, 1.4), -0.4, 2.48, 0, 0, 0, 0, 0xd9e8ee));
    parts.push(part(new THREE.CylinderGeometry(0.35, 0.35, 0.3, 10), -1.1, 0.35, 0.85, Math.PI / 2, 0, 0, 0x333a44));
    parts.push(part(new THREE.CylinderGeometry(0.35, 0.35, 0.3, 10), 1.1, 0.35, 0.85, Math.PI / 2, 0, 0, 0x333a44));
    parts.push(part(new THREE.CylinderGeometry(0.35, 0.35, 0.3, 10), -1.1, 0.35, -0.85, Math.PI / 2, 0, 0, 0x333a44));
    parts.push(part(new THREE.CylinderGeometry(0.35, 0.35, 0.3, 10), 1.1, 0.35, -0.85, Math.PI / 2, 0, 0, 0x333a44));
    const out = mergeGeometries(parts, false)!;
    parts.forEach((p) => p.dispose());
    return out;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    const fence = (x0: number, z0: number, x1: number, z1: number) => {
      const n = Math.max(2, Math.round(Math.hypot(x1 - x0, z1 - z0) / 3));
      for (let i = 0; i <= n; i++) {
        const x = x0 + (x1 - x0) * (i / n), z = z0 + (z1 - z0) * (i / n);
        parts.push(part(new THREE.BoxGeometry(0.14, 1.25, 0.14), x, b + 0.62, z, 0, 0, 0, 0x8a7a5a));
      }
      parts.push(part(new THREE.BoxGeometry(Math.hypot(x1 - x0, z1 - z0), 0.1, 0.1), (x0 + x1) / 2, b + 1.15, (z0 + z1) / 2, 0, Math.atan2(x1 - x0, z1 - z0), 0, 0x6a5a3a));
    };
    fence(CX - 30, CZ - 24, CX + 30, CZ - 24); fence(CX - 30, CZ + 24, CX + 30, CZ + 24);
    fence(CX - 30, CZ - 24, CX - 30, CZ + 8); fence(CX - 30, CZ + 20, CX - 30, CZ + 24);
    fence(CX + 30, CZ - 24, CX + 30, CZ + 24);
    parts.push(part(new THREE.BoxGeometry(3, 0.12, 2.2), CX - 30, b + 0.06, CZ + 14, 0, 0, 0, 0xc9b88a));
    parts.push(part(new THREE.BoxGeometry(6, 2.6, 4.5), CABIN.x, b + 1.3, CABIN.z, 0, 0, 0, 0x9a6a3e));
    parts.push(part(new THREE.BoxGeometry(6.6, 0.22, 5.1), CABIN.x, b + 2.72, CABIN.z, 0, 0, 0, 0x5a3a22));
    parts.push(part(new THREE.BoxGeometry(1.1, 2, 0.15), CABIN.x - 1.4, b + 1, CABIN.z + 2.28, 0, 0, 0, 0x4a3423));
    parts.push(part(new THREE.BoxGeometry(1.4, 1, 0.12), CABIN.x + 1.3, b + 1.3, CABIN.z + 2.28, 0, 0, 0, 0xffe9b0));
    parts.push(part(new THREE.BoxGeometry(5.5, 2.4, 4), SHOWER.x, b + 1.2, SHOWER.z, 0, 0, 0, 0x7a8a96));
    parts.push(part(new THREE.BoxGeometry(5.9, 0.2, 4.4), SHOWER.x, b + 2.5, SHOWER.z, 0, 0, 0, 0x5a6a76));
    parts.push(part(new THREE.BoxGeometry(1, 1.9, 0.12), SHOWER.x - 1.4, b + 0.95, SHOWER.z + 2.02, 0, 0, 0, 0x3a4a56));
    parts.push(part(new THREE.BoxGeometry(1, 1.9, 0.12), SHOWER.x + 1.4, b + 0.95, SHOWER.z + 2.02, 0, 0, 0, 0x3a4a56));
    parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 2.2, 8), CX - 12, b + 1.1, CZ - 15));
    parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 2.2, 8), CX + 12, b + 1.1, CZ - 15));
    for (let i = 0; i < 9; i++) parts.push(part(new THREE.SphereGeometry(0.11, 8, 6), CX - 12 + i * 3, b + 2.2 - Math.sin(i / 8 * Math.PI) * 0.5, CZ - 15, 0, 0, 0, 0xffd25a));
    for (let i = 0; i < 8; i++) {
      const x = CX - 14 + i * 1.6;
      parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.06), x, b + 1.7, CZ - 12, 0, 0, 0, i % 2 ? 0x9ad9f0 : 0xf0d9a0));
      parts.push(part(new THREE.CylinderGeometry(0.02, 0.02, 1.7, 4), x, b + 1.7, CZ - 12, 0, 0, 0, 0xcccccc));
    }
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      parts.push(part(new THREE.BoxGeometry(0.8, 0.35, 0.8), FIRE.x + Math.cos(a) * 1.1, b + 0.18, FIRE.z + Math.sin(a) * 1.1, 0, -a, 0, 0x6a4a2e));
    }
    parts.push(part(new THREE.ConeGeometry(0.45, 1.1, 8), FIRE.x, b + 0.6, FIRE.z, 0, 0, 0, 0xff8a3d));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.12, 1.6), FIRE.x, b + 0.06, FIRE.z + 3.2, 0, 0, 0, 0x8a5a3a));
    for (let i = 0; i < PITCH_COUNT; i++) {
      parts.push(part(new THREE.BoxGeometry(5.4, 0.06, 3.4), this.pitchX[i], this.pitchY[i] + 0.03, this.pitchZ[i], 0, 0, 0, 0xb8a888));
      parts.push(part(new THREE.BoxGeometry(0.9, 0.5, 0.5), this.pitchX[i] + 2.1, this.pitchY[i] + 0.25, this.pitchZ[i] + 1.2, 0, 0, 0, 0x3a5a8a));
    }
    const merged = mergeGeometries(parts, false)!;
    parts.forEach((p) => p.dispose());
    const kit = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
    kit.name = 'caravan-kit';
    this.group.add(kit);
  }

  private buildCaravans() {
    this.caravans = new THREE.InstancedMesh(this.caravanGeometry(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.2 }), PITCH_COUNT);
    this.caravans.name = 'caravan-park-caravans';
    this.caravans.frustumCulled = false;
    for (let i = 0; i < PITCH_COUNT; i++) {
      this.euler.set(0, i % 2 ? 0.08 : -0.06, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.pitchX[i], this.pitchY[i], this.pitchZ[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.caravans.setMatrixAt(i, this.mat);
      this.tmp.setHex(COAT[i % COAT.length]);
      this.caravans.setColorAt(i, this.tmp);
    }
    if (this.caravans.instanceColor) this.caravans.instanceColor.needsUpdate = true;
    this.group.add(this.caravans);
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 10);
    this.people.name = 'caravan-park-people';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 10; i++) {
      this.tmp.setHex(SHIRT[i % SHIRT.length]);
      this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private passActive(): boolean {
    if (this.ownedPitch < 0 || this.passUntil < 0) return false;
    if (this.day !== this.passDay) return false;
    return this.game.gfx.timeOfDay < this.passUntil;
  }

  private buyPitch(i: number) {
    const g = this.game;
    if (this.pitchTaken[i]) { g.bus.emit('toast', { big: 'PITCH TAKEN', small: 'Another resident is pitched here' }); return; }
    if (g.player.cash < 30) { g.bus.emit('toast', { big: 'NO MONEY', small: 'A pitch pass costs 30 dollars' }); return; }
    g.bus.emit('cash', { amount: -30, reason: 'Caravan pitch pass' });
    this.ownedPitch = i;
    this.passDay = this.day;
    this.passUntil = this.game.gfx.timeOfDay + 4;
    if (this.passUntil >= 24) this.passUntil -= 24;
    try { localStorage.setItem('havocbay-caravan', JSON.stringify({ pitch: i })); } catch { /* private mode */ }
    g.bus.emit('toast', { big: 'PITCHED UP', small: `Pitch ${i + 1} yours for 4 hours` });
  }

  private startShift() {
    if (this.shifting) return;
    this.shifting = true; this.shiftT = 0; this.shiftIdx = 0; this.holdT = 0;
    this.game.bus.emit('toast', { big: 'WARDEN SHIFT', small: 'Empty the grey-water tanks: hold E for 2 s at each marked pitch, in order' });
  }

  private endShift(pay: number, reason: string) {
    this.shifting = false; this.hud.style.opacity = '0';
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Warden shift' });
    this.game.bus.emit('toast', { big: 'SHIFT DONE', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updatePeople(dt: number, t: number) {
    const tod = this.game.gfx.timeOfDay;
    for (let i = 0; i < 10; i++) {
      this.peopleWait[i] -= dt;
      const dx = this.peopleTx[i] - this.peopleX[i], dz = this.peopleTz[i] - this.peopleZ[i];
      const d = Math.hypot(dx, dz);
      if (d > 0.1 && this.peopleWait[i] <= 0) {
        const sp = Math.min(1.4, d * 0.5);
        this.peopleX[i] += (dx / d) * sp * dt;
        this.peopleZ[i] += (dz / d) * sp * dt;
        this.euler.set(0, Math.atan2(dx, dz), 0);
      } else {
        this.euler.set(0, Math.sin(t * 0.4 + i) * 0.3, 0);
        if (this.peopleWait[i] <= -2) {
          this.peopleWait[i] = 4 + (i % 4) * 1.5;
          if (tod >= 18 || tod < 7) { this.peopleTx[i] = FIRE.x + Math.cos(i * 2.4) * 2.2; this.peopleTz[i] = FIRE.z + Math.sin(i * 2.4) * 2.2; }
          else if (tod < 9) { const pi = i % PITCH_COUNT; this.peopleTx[i] = this.pitchX[pi] + 2.2; this.peopleTz[i] = this.pitchZ[pi] + 1.4; }
          else { this.peopleTx[i] = CX + ((i * 13) % 44) - 22; this.peopleTz[i] = CZ + ((i * 7) % 30) - 14; }
        }
      }
      this.quat.setFromEuler(this.euler);
      const gy = (() => { try { const y = this.game.city.heightAt(this.peopleX[i], this.peopleZ[i]); return Number.isFinite(y) ? y : this.base; } catch { return this.base; } })();
      this.pos.set(this.peopleX[i], gy, this.peopleZ[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private updateShift(dt: number) {
    const g = this.game, p = g.player.position;
    this.shiftT += dt;
    if (this.shiftT >= 300) { this.endShift(0, 'Shift over — tanks still full'); return; }
    if (this.shiftIdx < 6) {
      const i = this.shiftIdx;
      const d = Math.hypot(p.x - this.pitchX[i], p.z - this.pitchZ[i]);
      if (d < 4 && g.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 2) {
          this.shiftIdx++; this.holdT = 0;
          g.bus.emit('toast', { big: `TANK ${this.shiftIdx}/6 EMPTY`, small: this.shiftIdx < 6 ? 'Next pitch, in order' : 'All tanks emptied!' });
        }
      } else this.holdT = 0;
    }
    if (this.shiftIdx >= 6) {
      const pay = this.shiftT < 150 ? 250 : this.shiftT < 240 ? 200 : 120;
      this.endShift(pay, `All 6 tanks emptied in ${Math.floor(this.shiftT)} s`);
      return;
    }
    const left = Math.max(0, Math.ceil(300 - this.shiftT));
    const line = `WARDEN ${this.shiftIdx}/6  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left\n${this.holdT > 0 ? `DRAINING ${Math.round(this.holdT * 50)}%` : 'Hold E at the next pitch for 2 s'}`;
    if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    this.hud.style.opacity = '1';
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.folk?.dispose();
    this.shifting = false;
    this.game.gfx.scene.remove(this.group);
    if (this.caravans) this.caravans.dispose();
    if (this.people) this.people.dispose();
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.hint?.remove();
    this.hud?.remove();
    delete (this.game as any).caravanPark;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    const tod = g.gfx.timeOfDay;
    const dayNow = Math.floor(g.time / 86400);
    if (dayNow !== this.day) { this.day = dayNow; if (this.passDay !== dayNow) { /* passDay expiry handles itself */ } }
    if (!near && !this.shifting) return;
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'HAVOC BAY CARAVAN PARK', small: 'Pitch up at a free pitch, or work the warden shift at the cabin' });
    }
    this.fireLight.intensity = g.gfx.night * (14 + Math.sin(g.time * 11) * 3 + Math.sin(g.time * 23.7) * 2) + (near && g.gfx.night > 0.3 ? 4 : 0);
    if (near && this.isOpen()) this.updatePeople(dt, g.time);
    if (this.shifting) { this.updateShift(dt); if (this.shifting) return; }
    if (this.fireCd > 0) this.fireCd -= dt;
    if (!near || g.player.vehicle || g.dead) { if (!near) this.setHint(''); else this.setHint(''); return; }
    const open = this.isOpen();
    if (!open) { this.setHint('CARAVAN PARK CLOSED — 07:00 to 23:00'); return; }
    if (near) {
      g.frameBlips.push({ x: CABIN.x, z: CABIN.z, color: '#ffb400', size: 1.3 });
      g.frameBlips.push({ x: FIRE.x, z: FIRE.z, color: '#ff8a3d', size: 1.1 });
      if (this.shiftIdx >= 0 && !this.shifting) g.frameBlips.push({ x: this.pitchX[0], z: this.pitchZ[0], color: '#26c6d9', size: 1.0 });
    }
    let hint = '';
    const dCabin = Math.hypot(p.x - CABIN.x, p.z - (CABIN.z + 2.4));
    const dFire = Math.hypot(p.x - FIRE.x, p.z - (FIRE.z + 3.2));
    let nearPitch = -1, nearD = 4;
    for (let i = 0; i < PITCH_COUNT; i++) {
      const d = Math.hypot(p.x - this.pitchX[i], p.z - this.pitchZ[i]);
      if (d < nearD) { nearD = d; nearPitch = i; }
    }
    if (dCabin < 3.5) hint = 'E — Start warden shift (5 min, 6 tanks)';
    else if (dFire < 3 && this.fireCd <= 0) hint = 'E — Log for the fire ring (5 dollars, +15 HP)';
    else if (nearPitch >= 0 && !this.pitchTaken[nearPitch] && this.ownedPitch !== nearPitch) hint = `E — Pitch pass, pitch ${nearPitch + 1} (30 dollars, 4 hours)`;
    else if (nearPitch >= 0 && this.ownedPitch === nearPitch) hint = this.passActive() ? `Pitch ${nearPitch + 1} — yours` : `E — Renew pitch ${nearPitch + 1} (30 dollars)`;
    else if (nearPitch >= 0) hint = `Pitch ${nearPitch + 1} — taken`;
    this.setHint(hint);
    if (!g.input.pressed('KeyE')) return;
    if (dCabin < 3.5) this.startShift();
    else if (dFire < 3 && this.fireCd <= 0) {
      if (g.player.cash < 5) g.bus.emit('toast', { big: 'NO MONEY', small: 'A log costs 5 dollars' });
      else {
        g.bus.emit('cash', { amount: -5, reason: 'Fire ring log' });
        g.player.health = Math.min(100, g.player.health + 15);
        this.fireCd = 30;
        g.bus.emit('toast', { big: 'WARM BY THE FIRE', small: '+15 HP' });
      }
    } else if (nearPitch >= 0) this.buyPitch(nearPitch);
  }
}
