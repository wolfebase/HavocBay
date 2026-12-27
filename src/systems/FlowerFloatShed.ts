/**
 * S3216 - Crown Heights: the parade float sheds its flowers. The thrower locks an
 * aim ring on your spot, then a flower arcs there: step out of the ring and hold
 * to catch it, stand in it and you get bonked. Pavement of street x = 246 at
 * (258.5, -123); the float rolls the kerb every 4 minutes for 90 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 258.5, CZ = -123, NEAR = 300;
const THROW_X = 258.5, THROW_Z = -123;
const PARADE_LEN = 90, AIM_LEN = 2, FLY_LEN = 0.6, CATCH_NEED = 6, BONK_CD = 10;
const FLOWER_COLORS = [0xff4d6d, 0xffd23f, 0xff8a3d, 0x5ad66a, 0xff6da5, 0xc98ad8];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  const t = tint(g.toNonIndexed(), hex); t.translate(x, y, z); parts.push(t);
}

interface Flower { state: 'idle' | 'fly' | 'landed' | 'home'; x: number; y: number; z: number; sx: number; sy: number; sz: number; tx: number; tz: number; t: number; }

export class FlowerFloatShed implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private floatMesh: THREE.Mesh | null = null;
  private bulbMesh: THREE.Mesh | null = null;
  private bulbMat: THREE.MeshBasicMaterial | null = null;
  private flowers!: InstBatch;
  private flowerData: Flower[] = [];
  private ring: InstHandle;
  private car: Vehicle | null = null;
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6da5', size: 9, job: true };
  private disposed = false;
  private live = false;
  private liveT = 0;
  private nextStartAt = 8;
  private joined = false;
  private catches = 0;
  private bonusPaid = false;
  private phase: 'wait' | 'aim' | 'fly' | 'landed' | 'home' = 'wait';
  private phaseT = 0;
  private activeFlower = 0;
  private aimX = 0; private aimZ = 0; private inRing = false;
  private aimAcc = 0;
  private bonkT = 0;
  private geoList: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).flowerFloatShed = this;
    this.group.name = 'flower-float-shed';
    game.gfx.scene.add(this.group);
    // At rest: only this FLOWERS sign (3 m from the ring, leaving the pavement free).
    props.add(this.group, 'sign', { x: CX, z: CZ - 3, rotY: Math.PI / 2, text: 'FLOWERS', color: 0xff6da5 });
    this.buildFloat();
    this.flowers = inst.batch('sphere', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    this.flowers.visible = false;
    for (let i = 0; i < 6; i++) {
      this.flowerData.push({ state: 'idle', x: THROW_X, y: 1.2, z: THROW_Z, sx: 0, sy: 0, sz: 0, tx: 0, tz: 0, t: 0 });
      this.flowers.setColorAt(i, new THREE.Color(FLOWER_COLORS[i]));
      _m.makeTranslation(THROW_X, -5, THROW_Z); this.flowers.setMatrixAt(i, _m);
    }
    // The one rest ring (<= 3 m); it doubles as the aim ring while a float runs.
    this.ring = inst.add('ring', { x: THROW_X, y: 0.05, z: THROW_Z, scale: 2, color: 0xffd23f, owner: this.group, visible: true });
    this.folk = crowd('casual', 1, { owner: this.group, women: 1, look: () => ({ top: 0xff6da5 }) });
    this.folk.setVisible(0, false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFloat() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(2.2, 0.3, 5.6), 0x2e343c, 0, 0.62, 0);
    part(p, new THREE.BoxGeometry(2.6, 0.5, 6.4), 0xfff3d6, 0, 1.15, 0);
    part(p, new THREE.BoxGeometry(2.8, 0.18, 6.8), 0xff6da5, 0, 0.88, 0);
    // giant flower: petal ring around a golden heart on a green basket
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const petal = new THREE.SphereGeometry(0.72, 10, 8);
      petal.scale(1, 0.35, 1.35);
      part(p, petal, i % 2 ? 0xff8ab0 : 0xffd23f, Math.cos(a) * 1.35, 2.55, Math.sin(a) * 1.35, -a, 0.35);
    }
    part(p, new THREE.SphereGeometry(0.72, 12, 10), 0xffc93d, 0, 2.62, 0);
    part(p, new THREE.CylinderGeometry(1.35, 1.55, 0.8, 14), 0x3f9e4d, 0, 1.85, 0);
    for (let i = 0; i < 6; i++) { // small posy bunches along the deck
      const z = -2.6 + i * 1.05;
      part(p, new THREE.SphereGeometry(0.3, 8, 6), FLOWER_COLORS[i % FLOWER_COLORS.length], 0.85, 1.6, z);
      part(p, new THREE.SphereGeometry(0.3, 8, 6), FLOWER_COLORS[(i + 2) % FLOWER_COLORS.length], -0.85, 1.6, z);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geoList.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65 }));
    mesh.castShadow = false; mesh.userData.hero = true; mesh.visible = false;
    this.floatMesh = mesh;
    this.group.add(mesh);
    const bulbParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const s = new THREE.SphereGeometry(0.09, 8, 6).toNonIndexed();
      s.translate(Math.cos(a) * 1.9, 2.3, Math.sin(a) * 1.9); bulbParts.push(s);
    }
    const bulbGeo = mergeGeometries(bulbParts, false); bulbParts.forEach((g) => g.dispose());
    if (bulbGeo) {
      this.geoList.push(bulbGeo);
      this.bulbMat = mats.uniqueBasic({ color: 0xffd98a });
      this.bulbMesh = new THREE.Mesh(bulbGeo, this.bulbMat);
      this.bulbMesh.visible = false; this.bulbMesh.castShadow = false;
      mesh.add(this.bulbMesh);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.liveT = 0; this.joined = false; this.catches = 0; this.bonusPaid = false;
    this.phase = 'wait'; this.phaseT = 1; this.bonkT = 0;
    for (const f of this.flowerData) { f.state = 'idle'; f.y = 1.2; }
    const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    if (!this.car || this.car.destroyed) this.car = this.game.spawnVehicle(kind, new THREE.Vector3(257.5, 0.9, -152), 0, 0xff6da5);
    this.car.input.handbrake = false; this.car.input.steer = 0; this.car.input.throttle = 0.28;
    if (this.floatMesh) this.floatMesh.visible = true;
    this.flowers.visible = true;
    this.folk.setVisible(0, true);
    this.game.hud.toast('FLOWER FLOAT', 'A float is rolling the kerb - join by the thrower');
    this.game.bus.emit('mission', { kind: 'start', id: 'flower-float', text: 'Dodge the aim ring, catch 6 flowers' });
  }

  stop() {
    if (!this.live && !this.car) return;
    this.live = false;
    this.phase = 'wait'; this.phaseT = 0; this.joined = false;
    this.ring.set(THROW_X, 0.05, THROW_Z, 2); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.flowers.visible = false;
    this.folk.setVisible(0, false);
    if (this.floatMesh) this.floatMesh.visible = false;
    this.setHud('');
    this.removeCar();
    this.nextStartAt = this.game.time + 240;
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, joined: this.joined, catches: this.catches, phase: this.phase, bonkT: Math.ceil(this.bonkT), floatZ: this.car && !this.car.destroyed ? Math.round(this.car.position.z) : -999 };
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    else if (this.car && this.game.player.vehicle === this.car) this.car.input.throttle = 0;
    this.car = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private join() {
    this.joined = true; this.phase = 'wait'; this.phaseT = 0.6;
    this.game.hud.toast('JOINED THE FLOAT', 'Dodge the red ring, then hold to catch');
  }

  private catchFlower() {
    const f = this.flowerData[this.activeFlower];
    if (!f || f.state !== 'landed' || this.bonkT > 0) return;
    f.state = 'home'; f.t = 0; f.sx = f.x; f.sy = f.y; f.sz = f.z;
    this.catches++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'flower float catch' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(f.x, 1, f.z) });
    if (this.catches >= CATCH_NEED && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six flower catches' });
      this.game.hud.toast('SIX FLOWERS', `+${PAY.job} dollars bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'flower-float' });
    } else this.game.hud.toast('CAUGHT', `+${PAY.petty} dollars - ${this.catches}/${CATCH_NEED}`);
    this.phase = 'wait'; this.phaseT = 1.2;
  }

  private bonk() {
    this.bonkT = BONK_CD;
    const f = this.flowerData[this.activeFlower];
    if (f) { f.state = 'home'; f.t = 0; f.sx = f.x; f.sy = f.y; f.sz = f.z; }
    this.phase = 'wait'; this.phaseT = 1.2;
    this.game.hud.toast('BONKED', '10 s lost - dodge the ring next time');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(THROW_X, 1.5, THROW_Z) });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.live && this.game.time >= this.nextStartAt && !this.game.dead) this.start();
    if (this.bonkT > 0) this.bonkT = Math.max(0, this.bonkT - dt);
    if (!this.live) { this.setHud(''); return; }
    this.liveT += dt;
    if (this.liveT >= PARADE_LEN) { this.stop(); return; }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.car && !this.car.destroyed) {
      if (this.floatMesh) {
        _v.copy(this.car.position); _v.y += 0.2;
        this.floatMesh.position.copy(_v);
        this.floatMesh.quaternion.copy(this.car.quaternion);
      }
      if (this.car.position.z > -92 || this.car.position.z < -160 || this.car.position.x < 255.5) { this.car.input.throttle = 0; this.removeCar(); }
    } else if (this.floatMesh) this.floatMesh.visible = false;
    if (this.bulbMesh) this.bulbMesh.visible = (this.game.gfx.night ?? 0) > 0.35;
    // thrower faces the player (or the aim spot while aiming)
    const tx = this.phase === 'aim' ? this.aimX : p.x, tz = this.phase === 'aim' ? this.aimZ : p.z;
    this.folk.setAt(0, THROW_X, 0, THROW_Z, Math.atan2(tx - THROW_X, tz - THROW_Z));
    this.folk.act(0, this.phase === 'aim' ? 'cheer' : 'stand');
    if (onFoot && !this.joined && (p.x - THROW_X) ** 2 + (p.z - THROW_Z) ** 2 < 144) {
      (this.game as any).interact?.offer({ id: 'flower-float-join', x: THROW_X, y: 1, z: THROW_Z, r: 6, priority: 4, label: `Join the float - catch ${CATCH_NEED} flowers`, act: () => this.join() });
    }
    if (!this.joined) { this.phaseT = 0.3; this.setHud(''); return; }
    this.phaseT += dt;
    if (this.phase === 'wait' && this.phaseT >= 1.2) {
      this.phase = 'aim'; this.phaseT = 0; this.aimAcc = 0;
      const ddx = p.x - THROW_X, ddz = p.z - THROW_Z, d = Math.hypot(ddx, ddz);
      const cl = Math.min(d, 22) || 1;
      this.aimX = THROW_X + (d ? ddx / d : 1) * cl; this.aimZ = THROW_Z + (d ? ddz / d : 0) * cl;
      this.ring.set(this.aimX, 0.05, this.aimZ, 2);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.activeFlower = this.flowerData.findIndex((f) => f.state === 'idle');
      if (this.activeFlower < 0) { this.phase = 'wait'; this.phaseT = 0.8; this.ring.setVisible(false); }
    } else if (this.phase === 'aim') {
      this.aimAcc += dt;
      if (this.aimAcc >= 0.1) { // 10 Hz aim check only while live
        this.aimAcc = 0;
        this.inRing = (p.x - this.aimX) ** 2 + (p.z - this.aimZ) ** 2 < 4;
        this.ring.setColor(this.inRing ? 0xff3344 : 0xffd23f);
        this.ring.set(this.aimX, 0.05, this.aimZ, 2 + Math.sin(this.game.time * 6) * 0.15);
      }
      if (this.phaseT >= AIM_LEN) {
        this.ring.setVisible(false);
        const f = this.flowerData[this.activeFlower];
        if (f) { f.state = 'fly'; f.t = 0; f.sx = THROW_X; f.sy = 1.6; f.sz = THROW_Z; f.tx = this.aimX; f.tz = this.aimZ; }
        this.phase = 'fly'; this.phaseT = 0;
      }
    } else if (this.phase === 'fly') {
      const f = this.flowerData[this.activeFlower];
      if (f) {
        f.t = Math.min(1, this.phaseT / FLY_LEN);
        f.x = f.sx + (f.tx - f.sx) * f.t; f.z = f.sz + (f.tz - f.sz) * f.t;
        f.y = f.sy + (0.32 - f.sy) * f.t + Math.sin(f.t * Math.PI) * 2.6;
      }
      if (this.phaseT >= FLY_LEN) {
        if (onFoot && (p.x - this.aimX) ** 2 + (p.z - this.aimZ) ** 2 < 4) this.bonk();
        else { if (f) { f.state = 'landed'; f.t = 0; f.x = f.tx; f.z = f.tz; f.y = 0.32; } this.phase = 'landed'; this.phaseT = 0; }
      }
    } else if (this.phase === 'landed') {
      if (this.phaseT > 6) { const f = this.flowerData[this.activeFlower]; if (f) { f.sx = f.x; f.sy = f.y; f.sz = f.z; f.state = 'home'; f.t = 0; } this.phase = 'wait'; this.phaseT = 0.8; }
      else if (onFoot && this.bonkT <= 0 && (p.x - this.aimX) ** 2 + (p.z - this.aimZ) ** 2 < 16) {
        (this.game as any).interact?.offer({ id: 'flower-float-catch', x: this.aimX, y: 1, z: this.aimZ, r: 4, priority: 6, hold: 1, label: `Catch flower - +${PAY.petty} dollars`, act: () => this.catchFlower() });
      }
    }
    for (let i = 0; i < 6; i++) {
      const f = this.flowerData[i];
      if (f.state === 'idle') { f.x = THROW_X + (i - 2.5) * 0.35; f.y = 1.25; f.z = THROW_Z + (i % 2) * 0.35; }
      else if (f.state === 'home') {
        f.t = Math.min(1, f.t + dt * 2.5);
        f.x = f.sx + (THROW_X - f.sx) * f.t; f.z = f.sz + (THROW_Z - f.sz) * f.t;
        f.y = f.sy + (1.25 - f.sy) * f.t + Math.sin(f.t * Math.PI) * 1.2;
        if (f.t >= 1) f.state = 'idle';
      }
      _q.setFromAxisAngle(_up, this.game.time * 2 + i);
      _m.compose(_v.set(f.x, f.y, f.z), _q, _s);
      this.flowers.setMatrixAt(i, _m);
    }
    this.setHud(this.bonkT > 0 ? `BONKED - ${Math.ceil(this.bonkT)} s` : this.phase === 'aim' ? `DODGE THE RING - ${Math.max(0, AIM_LEN - this.phaseT).toFixed(1)}s` : `${this.catches}/${CATCH_NEED} catches - ${Math.ceil(PARADE_LEN - this.liveT)} s left`);
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.ring.remove();
    this.flowers.dispose();
    this.folk.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoList) g.dispose();
    this.bulbMat?.dispose(); this.bulbMat = null;
    delete (this.game as any).flowerFloatShed;
  }
}
