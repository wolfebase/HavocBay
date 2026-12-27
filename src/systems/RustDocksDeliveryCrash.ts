import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const CX = -480, CZ = -260; // pavement east of street x = -492, ground y 0
const NEAR = 300;
const HINGE_X = -479.5, HINGE_Z = CZ;
const PAV_W = -485.5, PAV_E = -475.5;
const Z_MIN = -277, Z_MAX = -243;
const MAXP = 14, CYCLE = 9; // fold cycle: 0-2.5 straight, 2.5-6.5 jackknifing, 6.5-8 straightening, 8-9 rest
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(0.62, 0.44, 0.48);
const _ax = new THREE.Vector3(1, 0, 0);
const _col = new THREE.Color();
const PARCEL_COLOURS = [0xc9a86a, 0x8fb6d9, 0xd98a4a, 0x9bc08a, 0xd9c06a, 0xb08ad9];
const TEAL = 0x1a8a8a, RUST = 0x9a4a28, DARK = 0x2a2e33, STEEL = 0x6a7278, SODIUM = 0xffb020;

interface Parcel { x: number; z: number; vx: number; vz: number; roll: number; landed: boolean; active: boolean; moved: boolean; tint: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = _col.r; a[i * 3 + 1] = _col.g; a[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  _q.setFromEuler(new THREE.Euler(rx, ry, rz));
  _m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1));
  g.applyMatrix4(_m);
  return tint(g, hex);
}
function wheel(hex: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).toNonIndexed();
  _q.setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0));
  _m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1));
  g.applyMatrix4(_m);
  return tint(g, hex);
}

export class RustDocksDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private pivot = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private parcels: InstBatch | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private ownGeos: THREE.BufferGeometry[] = [];
  private van: import('../entities/Vehicle').Vehicle | null = null;
  private blip = { x: CX, z: CZ, color: '#ffb020', size: 8 };
  private list: Parcel[] = [];
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private cycleT = 0;
  private spawnT = 0;
  private spawned = 0;
  private checkT = 0;
  private target = -1;
  private jack = false;
  private fold = 0;

  constructor(private game: Game) {
    (game as any).rustDocksDeliveryCrash = this;
    this.group.name = 'rust-docks-delivery-crash';
    this.liveGroup.name = 'rust-docks-delivery-crash-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.live; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    // At rest: the DELIVER neon and one small ring only. The crashed van frame and cab
    // are permanent set dressing; live props, parcels and the real van appear on a run.
    props.add(this.group, 'neon', { x: CX + 2.5, y: 4.2, z: CZ - 3.4, rotY: -Math.PI / 2, text: 'DELIVER', color: SODIUM });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: SODIUM, owner: this.group });

    // One merged mesh: tipped cargo frame, parcel rails, wheels, rusted panels.
    const frame: THREE.BufferGeometry[] = [];
    frame.push(part(RUST, 5.2, 2.1, 2.1, -477, 1.05, CZ, 0, 0, 0.55));
    frame.push(part(TEAL, 5.4, 0.35, 2.3, -477, 0.55, CZ, 0, 0, 0.55));
    frame.push(part(STEEL, 5.6, 0.18, 0.18, -477, 0.4, CZ - 1.25));
    frame.push(part(STEEL, 5.6, 0.18, 0.18, -477, 0.4, CZ + 1.25));
    frame.push(part(STEEL, 5.6, 0.14, 0.14, -477, 1.7, CZ - 1.25, 0, 0, 0.1));
    frame.push(part(STEEL, 5.6, 0.14, 0.14, -477, 1.7, CZ + 1.25, 0, 0, 0.1));
    frame.push(part(DARK, 0.5, 1.4, 2.2, -474.6, 0.7, CZ, 0, 0, 0.3));
    frame.push(wheel(DARK, -474.8, 0.42, CZ - 1.15)); frame.push(wheel(DARK, -474.8, 0.42, CZ + 1.15));
    frame.push(wheel(DARK, -478.6, 0.42, CZ - 1.15)); frame.push(wheel(DARK, -478.6, 0.42, CZ + 1.15));
    const fgeo = mergeGeometries(frame, false);
    frame.forEach((g) => g.dispose());
    if (fgeo) { this.ownGeos.push(fgeo);
      const mesh = new THREE.Mesh(fgeo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Cab: its own merged mesh on a hinge at the cargo front, so it jackknifes in plan view.
    const cab: THREE.BufferGeometry[] = [];
    cab.push(part(TEAL, 3.3, 2.1, 2.05, -1.7, 1.35, 0));
    cab.push(part(0x9fd8dd, 2.6, 0.7, 2.1, -1.8, 1.75, 0));
    cab.push(part(DARK, 0.25, 1.1, 2.05, -3.35, 1.15, 0));
    cab.push(part(TEAL, 3.3, 0.3, 2.15, -1.7, 0.45, 0));
    cab.push(part(RUST, 1.2, 0.3, 2.1, -2.4, 2.45, 0));
    cab.push(wheel(DARK, -2.75, 0.42, -1.05)); cab.push(wheel(DARK, -2.75, 0.42, 1.05));
    const cgeo = mergeGeometries(cab, false);
    cab.forEach((g) => g.dispose());
    this.pivot.position.set(HINGE_X, 0, HINGE_Z);
    if (cgeo) { this.ownGeos.push(cgeo);
      const cabMesh = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      cabMesh.castShadow = false; cabMesh.receiveShadow = true;
      this.pivot.add(cabMesh);
    }
    this.lampMat = mats.unique({ color: 0x221100, emissive: SODIUM, emissiveIntensity: 0.9, roughness: 0.4 });
    const lampGeo = mergeGeometries([part(0, 0.16, 0.22, 0.3, -3.48, 1.05, -0.62), part(0, 0.16, 0.22, 0.3, -3.48, 1.05, 0.62)], false);
    if (lampGeo) { this.ownGeos.push(lampGeo);
      const lamp = new THREE.Mesh(lampGeo, this.lampMat);
      lamp.castShadow = false;
      this.pivot.add(lamp);
    }
    this.group.add(this.pivot);

    // Live-only dressing (at most 6 props total, neon included), all on the pavement.
    props.add(this.liveGroup, 'lamp', { x: -478, z: -268, color: SODIUM });
    props.add(this.liveGroup, 'floodlight', { x: -476.5, z: -260, rotY: Math.PI / 2, color: TEAL });
    props.add(this.liveGroup, 'cones', { x: -477.5, z: -266, rotY: Math.PI / 2, color: 0xff5522 });
    props.add(this.liveGroup, 'crates', { x: -476, z: -260, color: RUST });
    props.add(this.liveGroup, 'barrier', { x: -476.5, z: -267.5, rotY: 0.3, color: SODIUM });

    this.parcels = inst.batch('box', MAXP, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.parcels.visible = false;
  }

  private start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'delivery crash')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to stage a crash`);
      return;
    }
    this.live = true;
    this.timeLeft = 120;
    this.clean = 0; this.cycleT = 0; this.spawnT = 0; this.spawned = 0; this.target = -1; this.checkT = 0;
    this.list.length = 0;
    this.liveGroup.visible = true;
    if (this.parcels) { this.parcels.visible = true; for (let i = 0; i < MAXP; i++) this.hideSlot(i); }
    this.van = this.game.spawnVehicle('delivery', new THREE.Vector3(-483.2, 0.9, -253.5), Math.PI / 2, TEAL);
    this.van.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-delivery-crash', text: 'Grab parcels on the fold' });
    this.game.hud.toast('VAN JACKKNIFING', 'Grab parcels only while it folds');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-delivery-crash' });
    this.cleanup();
  }

  private hideSlot(i: number) {
    _m.compose(_p.set(CX, -2, CZ), _q.identity(), _s.set(0.001, 0.001, 0.001));
    this.parcels!.setMatrixAt(i, _m);
  }

  private cleanup() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
    this.liveGroup.visible = false;
    if (this.parcels) this.parcels.visible = false;
    this.list.length = 0;
    this.pivot.rotation.y = 0; this.fold = 0; this.jack = false;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.9;
    this.setHud('');
  }

  private grab(i: number) {
    if (!this.live || i < 0 || i >= this.list.length) return;
    const p = this.list[i];
    if (!p.active || p.landed !== true || this.list.indexOf(p) !== i) return;
    const pp = this.game.player.position;
    if (Math.abs(pp.x - p.x) > 3.5 || Math.abs(pp.z - p.z) > 3.5) return;
    if (!this.jack) { // straight van: the fold is what stops a parcel, so this costs time
      this.timeLeft -= 10;
      this.game.hud.toast('STRAIGHT VAN', 'Wait for the fold - minus 10s');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) });
      return;
    }
    p.active = false; p.moved = true; this.hideSlot(this.list.indexOf(p));
    this.clean++;
    this.game.hud.toast('GRABBED ON THE FOLD', `${this.clean}/6`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(p.x, 1, p.z) });
    if (this.clean >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean fold grabs' });
      this.game.hud.toast('CLEAN SWEEP', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-delivery-crash' });
      this.live = false; this.cleanup();
    }
  }

  private spill() {
    if (this.spawned >= MAXP || this.list.length >= MAXP) return;
    const dir = this.spawned % 2 === 0 ? 1 : -1;
    this.list.push({
      x: -476.6, z: CZ + (Math.random() * 1.6 - 0.8),
      vx: 1.2 + Math.random() * 1.4, vz: dir * (2.4 + Math.random() * 2.2),
      roll: 0, landed: false, active: true, moved: true, tint: this.spawned,
    });
    this.spawned++;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const pp = this.game.player.position;
    if (!this.live) {
      if (!this.game.dead && !this.game.player.vehicle && (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Stage a crash - ${PAY.petty} dollars`, act: () => this.start(),
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }

    // Jackknife cycle drives the cab and decides whether parcels can stop.
    this.cycleT += d;
    const ct = this.cycleT % CYCLE;
    const prevJack = this.jack;
    this.jack = ct >= 2.5 && ct < 6.5;
    if (this.jack) {
      const k = (ct - 2.5) / 4;
      this.fold = 1.15 * (k * k * (3 - 2 * k));
      this.spawnT -= d;
      if (this.spawnT <= 0) { this.spawnT = 0.45; this.spill(); }
    } else if (ct >= 6.5 && ct < 8) {
      const k = (ct - 6.5) / 1.5;
      this.fold = 1.15 * (1 - k * k * (3 - 2 * k));
    } else this.fold = 0;
    if (this.pivot.rotation.y !== this.fold) this.pivot.rotation.y = this.fold;
    if (this.lampMat) {
      const want = this.jack ? 2.4 + Math.sin(this.game.time * 9) * 1.1 : 0.9;
      if (Math.abs(this.lampMat.emissiveIntensity - want) > 0.01) this.lampMat.emissiveIntensity = want;
    }
    void prevJack;

    const drag = this.jack ? 2.4 : 0.3;
    for (let i = 0; i < this.list.length; i++) {
      const p = this.list[i];
      if (!p.active || p.landed) continue;
      const f = Math.exp(-drag * d);
      p.vx *= f; p.vz *= f;
      p.x += p.vx * d; p.z += p.vz * d; p.roll += Math.hypot(p.vx, p.vz) * d;
      p.moved = true;
      if (p.x < PAV_W) { p.x = PAV_W; p.vx = Math.abs(p.vx) * 0.6; }
      if (p.x > PAV_E) { p.x = PAV_E; p.vx = -Math.abs(p.vx) * 0.6; }
      if (p.z < Z_MIN) { p.z = Z_MIN; p.vz = Math.abs(p.vz) * 0.5; }
      if (p.z > Z_MAX) { p.z = Z_MAX; p.vz = -Math.abs(p.vz) * 0.5; }
      if (this.jack && Math.abs(p.vx) < 0.35 && Math.abs(p.vz) < 0.35) { p.vx = 0; p.vz = 0; p.landed = true; }
    }
    if (this.parcels) {
      for (let i = 0; i < this.list.length; i++) {
        const p = this.list[i];
        if (!p.active || !p.moved) continue;
        p.moved = false;
        _q.setFromAxisAngle(_ax, p.roll);
        _m.compose(_p.set(p.x, 0.26, p.z), _q, _s);
        this.parcels.setMatrixAt(i, _m);
        this.parcels.setColorAt(i, _col.setHex(PARCEL_COLOURS[p.tint % PARCEL_COLOURS.length]));
      }
      if (this.parcels.instanceMatrix) this.parcels.instanceMatrix.needsUpdate = true;
    }

    this.checkT += d;
    if (this.checkT >= 0.1) {
      this.checkT = 0; this.target = -1;
      let best = 9;
      for (let i = 0; i < this.list.length; i++) {
        const p = this.list[i];
        if (!p.active || !p.landed) continue;
        const dd = (pp.x - p.x) * (pp.x - p.x) + (pp.z - p.z) * (pp.z - p.z);
        if (dd < 9 && dd < best) { best = dd; this.target = i; }
      }
    }
    if (this.target >= 0 && !this.game.dead && !this.game.player.vehicle) {
      const idx = this.target;
      const p = this.list[idx];
      if (p) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-fold-grab', x: p.x, y: 1, z: p.z, r: 3.5, priority: 5,
          label: this.jack ? `Grab parcel on the fold - ${this.clean}/6` : `Grab parcel - straight van (-10s)`,
          act: () => this.grab(idx),
        });
      }
    }
    const left = Math.ceil(this.timeLeft);
    this.setHud(this.jack ? `FOLDING - grab ${this.clean}/6 - ${left}s` : `Wait for the fold - ${this.clean}/6 - ${left}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, jackknifing: this.jack, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.cleanup(); }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
    this.parcels?.dispose();
    this.parcels = null;
    this.ring?.remove();
    this.ring = null;
    this.lampMat?.dispose();
    this.lampMat = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).rustDocksDeliveryCrash;
  }
}
