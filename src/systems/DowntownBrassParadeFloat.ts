import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -176, CZ = 205, NEAR = 300;
const Z0 = 194, Z1 = 216;
const CYCLE = 2.4, ON_STEP = 0.9;
const RUN_T = 150;
const _c = new THREE.Color();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _m = new THREE.Matrix4();

export class DowntownBrassParadeFloat implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private folk: Crowd | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9, job: true };
  private geos: THREE.BufferGeometry[] = [];
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private lamp: THREE.Mesh | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private paid = false;
  private phase = 0;
  private floatZ = CZ;
  private dir = 1;
  private heatAcc = 0;
  private farHidden = false;

  constructor(private game: Game) {
    (game as any).downtownBrassParadeFloat = this;
    this.group.name = 'downtown-brass-parade-float';
    this.liveGroup.name = 'downtown-brass-parade-float-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    this.buildFront();
    this.buildLiveDressing();
    this.buildFloat();
    this.folk = crowd('worker', 8, { owner: this.group, look: (i) => ({ top: i % 2 ? 0xc8322f : 0xd8a63a }) });
    for (let i = 0; i < 8; i++) this.folk.act(i, i % 2 ? 'drum' : 'horn');
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
    const g = geo.toNonIndexed();
    _e.set(rx, ry, rz); _q.setFromEuler(_e); _v.set(x, y, z); _s.set(1, 1, 1);
    _m.compose(_v, _q, _s); g.applyMatrix4(_m);
    const n = g.attributes.position.count;
    const cols = new Float32Array(n * 3); _c.setHex(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    list.push(g);
  }
  private box(l: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    this.part(l, new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz, hex);
  }
  private cyl(l: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0, seg = 12) {
    this.part(l, new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
  }
  private merged(p: THREE.BufferGeometry[], parent: THREE.Object3D, hero = false) {
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    if (hero) mesh.userData.hero = true;
    parent.add(mesh);
  }

  // Amber parade front facing +x (toward street x=-164), static at rest.
  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    this.box(p, 0.3, 3.4, 7.2, 1.45, 1.7, 0, 0xd8892a); // front wall
    this.box(p, 0.4, 0.35, 7.4, 1.5, 3.45, 0, 0xffd98a); // crown trim
    this.box(p, 0.4, 0.3, 7.4, 1.5, 0.35, 0, 0x8a5a1a); // foot trim
    for (let i = 0; i < 5; i++) this.box(p, 0.12, 2.4, 0.35, 1.65, 1.7, -2.9 + i * 1.45, 0xffd98a); // brass ribs
    this.box(p, 0.15, 0.6, 6.6, 1.65, 2.75, 0, 0x2e343c); // dark band behind BRASS neon
    this.box(p, 0.35, 2.2, 7.6, 0.9, 1.1, 0, 0x8a1f2d); // crimson backing
    for (const sz of [-3.4, 3.4]) {
      this.box(p, 0.25, 1.1, 0.25, 1.45, 0.55, sz, 0x2e343c);
      this.box(p, 0.5, 0.3, 0.5, 1.45, 1.25, sz, 0xd8892a);
    }
    this.merged(p, this.group, true);
    props.add(this.group, 'neon', { x: CX + 1.7, y: 2.75, z: CZ, rotY: Math.PI / 2, text: 'BRASS', color: 0xffd23f });
  }

  // Only shown while a run is live (at rest: just the BRASS sign + ring).
  private buildLiveDressing() {
    props.add(this.liveGroup, 'lamp', { x: CX - 3.5, z: CZ - 8, color: 0xffd23f });
    props.add(this.liveGroup, 'floodlight', { x: CX - 3.5, z: CZ + 8, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.liveGroup, 'stall', { x: CX - 3.5, z: CZ + 11, rotY: Math.PI / 2, text: 'PARADE CREW', color: 0xc8322f });
  }

  // Float bed + step rail, merged, in liveGroup so it rolls with the band.
  private buildFloat() {
    const p: THREE.BufferGeometry[] = [];
    this.box(p, 2.4, 0.35, 6.4, 0, 0.55, 0, 0x2e343c); // chassis
    this.box(p, 2.8, 0.3, 6.8, 0, 1.05, 0, 0xd8892a); // amber bed
    this.box(p, 2.9, 0.12, 6.9, 0, 0.85, 0, 0xffd98a); // brass trim
    for (const wx of [-1.15, 1.15]) for (const wz of [-2.5, 2.5]) {
      this.cyl(p, 0.45, 0.45, 0.28, wx, 0.45, wz, 0x17181c, 0, 0, Math.PI / 2);
      this.cyl(p, 0.17, 0.17, 0.3, wx, 0.45, wz, 0xd8892a, 0, 0, Math.PI / 2);
    }
    for (const px of [-1.15, 1.15]) for (const pz of [-2.8, -0.8, 1.2, 3.0]) this.cyl(p, 0.06, 0.06, 2.1, px, 2.25, pz, 0xd8a63a);
    this.box(p, 3.0, 0.14, 6.0, 0, 3.35, 0, 0xc0392b); // canopy
    this.box(p, 3.0, 0.35, 0.1, 0, 3.1, -3.05, 0xffd98a);
    // Step rail on the east (+x) side: three steps + handrail down to the pavement.
    for (let i = 0; i < 3; i++) this.box(p, 0.55, 0.22, 1.4, 1.55 + i * 0.28, 0.35 + i * 0.32, 1.6, 0xd8a63a);
    this.cyl(p, 0.05, 0.05, 2.2, 1.75, 1.5, 1.6, 0xffd98a, 0, 0, Math.PI / 2);
    this.cyl(p, 0.05, 0.05, 0.9, 1.35, 1.05, 1.6, 0xffd98a, 0, 0, Math.PI / 2);
    // Trumpets + tuba barrels on the bed.
    for (let i = 0; i < 4; i++) {
      const x = i % 2 ? 0.7 : -0.7, z = i < 2 ? -2.1 : -0.8;
      this.cyl(p, 0.05, 0.05, 0.9, x, 1.8, z, 0xd8a63a, Math.PI / 2.4, 0, 0);
      this.cyl(p, 0.14, 0.14, 0.18, x, 2.1, z + 0.42, 0xffd98a, Math.PI / 2.4, 0, 0);
    }
    this.cyl(p, 0.42, 0.42, 1.0, -0.7, 1.8, -2.1, 0xb8924e, Math.PI / 2, 0, 0);
    this.cyl(p, 0.42, 0.42, 1.0, 0.7, 1.8, 0.6, 0xb8924e, Math.PI / 2, 0, 0);
    this.box(p, 0.8, 1.5, 0.6, -1.15, 2.0, 3.0, 0x17181c);
    this.box(p, 0.8, 1.5, 0.6, 1.15, 2.0, 3.0, 0x17181c);
    this.cyl(p, 0.06, 0.06, 0.4, 0, 3.65, 0, 0xd8a63a);
    const finial = new THREE.SphereGeometry(0.22, 10, 8); finial.translate(0, 4.0, 0);
    this.part(p, finial, 0, 0, 0, 0, 0, 0, 0xffd98a);
    this.merged(p, this.liveGroup, true);
    this.lampMat = mats.unique({ color: 0x332200, emissive: 0xffb830, emissiveIntensity: 0.4, roughness: 0.4 });
    this.lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 1.2), this.lampMat);
    this.lamp.position.set(1.5, 3.15, 0); this.lamp.castShadow = false;
    this.geos.push(this.lamp.geometry);
    this.liveGroup.add(this.lamp);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'brass parade float')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.timeLeft = RUN_T; this.clean = 0; this.paid = false;
    this.phase = 0; this.floatZ = CZ; this.dir = 1; this.heatAcc = 0;
    this.liveGroup.visible = true;
    this.liveGroup.position.set(CX, 0, this.floatZ);
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, CZ + 7), 0, 0xd8892a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
    this.game.hud.toast('DOWNTOWN BRASS PARADE', 'Ride only while the band is in step');
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-brass-parade', text: 'Ride on the step - 6 clean rides pay' });
  }
  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.setHud('');
    if (!this.paid && this.clean >= 2) {
      this.paid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'brass parade banked' });
      this.game.hud.toast('PARADE BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-brass-parade' });
    } else this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-brass-parade' });
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private ride() {
    if (!this.live || this.disposed) return;
    const onStep = this.phase < ON_STEP;
    if (onStep) {
      this.clean++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55, position: _v.set(CX, 1, this.floatZ) });
      if (this.clean >= 6 && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'brass parade clean rides' });
        this.game.hud.toast('SIX CLEAN RIDES', `+${PAY.job} dollars - the float rolls on`);
      } else this.game.hud.toast('ON THE STEP', `${this.clean}/6 clean rides`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('OFF STEP', '10 seconds gone - wait for the step');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55, position: _v.set(CX, 1, this.floatZ) });
      if (this.timeLeft <= 0) this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private placeBand() {
    if (!this.folk) return;
    const beat = (this.phase / CYCLE) % 1;
    for (let i = 0; i < 8; i++) {
      const side = i % 2 ? -1 : 1;
      const row = Math.floor(i / 2);
      const x = CX - side * 2.6;
      const z = this.floatZ - 3.2 + row * 2.2;
      this.folk.setAt(i, x, 0, z, Math.PI / 2 * this.dir, this.live ? 1.2 : 0);
      this.folk.beat(i, beat);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (this.disposed || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (!this.farHidden && !this.disposed) { this.farHidden = true; this.group.visible = false; }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (!this.live) {
      this.setHud('');
      this.phase = (this.phase + d) % CYCLE;
      this.placeBand();
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-brass-start', x: CX + 1.7, y: 1, z: CZ, r: 4, priority: 6,
          label: `Start the BRASS parade - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }
    this.game.frameBlips.push(this.blip);
    this.phase = (this.phase + d) % CYCLE;
    const onStep = this.phase < ON_STEP;
    if (this.lampMat) this.lampMat.emissiveIntensity = onStep ? 2.2 : 0.35;
    if (onStep) {
      this.floatZ += this.dir * 1.3 * d;
      if (this.floatZ > Z1) { this.floatZ = Z1; this.dir = -1; }
      if (this.floatZ < Z0) { this.floatZ = Z0; this.dir = 1; }
    }
    this.liveGroup.position.set(CX, 0, this.floatZ);
    this.placeBand();
    this.heatAcc += d;
    if (this.heatAcc > 10) {
      this.heatAcc = 0;
      if (!this.game.player.vehicle && p.x > CX + 3 && Math.abs(p.z - this.floatZ) < 5) {
        this.game.wanted.addHeat(15);
        this.game.hud.toast('FLOAT IN THE LANE', '+15 heat');
      }
    }
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - this.floatZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'downtown-brass-ride', x: CX, y: 1, z: this.floatZ, r: 4, priority: 6,
        label: onStep ? `Ride the step - ${this.clean}/6` : `Ride (off step costs 10 s) - ${this.clean}/6`,
        act: () => this.ride(),
      });
    }
    this.setHud(onStep ? `IN STEP - ride! ${this.clean}/6, ${Math.ceil(this.timeLeft)}s left` : `Wait for the step - ${this.clean}/6, ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, onStep: this.phase < ON_STEP, clean: this.clean, timeLeft: Math.max(0, Math.round(this.timeLeft)), floatZ: Math.round(this.floatZ), car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.liveGroup.visible = false; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.setHud('');
    this.hud?.remove();
    this.ring.remove();
    this.folk?.dispose();
    this.group.parent?.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat?.dispose(); this.lampMat = null;
    delete (this.game as any).downtownBrassParadeFloat;
  }
}
