import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -152, CZ = 232, NEAR = 300;
const RUN_T = 150, N = 6, LANE_X = -155.4;
const SLIDE_ON = 2.1, CYCLE = 3.4, TIP_EVERY = 0.55;
const _c = new THREE.Color();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _m = new THREE.Matrix4();
const _imp = { x: 0, y: 0, z: 0 };

type CState = 'stack' | 'tipping' | 'landed' | 'caught';
interface Crate { state: CState; tipT: number; x: number; z: number; yaw: number; heatDone: boolean }

export class DowntownDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private crates: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9, job: true };
  private geos: THREE.BufferGeometry[] = [];
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private van: Vehicle | null = null;
  private items: Crate[] = [];
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private paid = false;
  private slidePhase = 0;
  private tipAcc = 0;
  private stoppedT = 0;
  private slideDir = 1;
  private sliding = false;
  private catchCd = 0;

  constructor(private game: Game) {
    (game as any).downtownDeliveryCrash = this;
    this.group.name = 'downtown-delivery-crash';
    this.liveGroup.name = 'downtown-delivery-crash-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    this.buildFront();
    this.buildLive();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff9a3d, owner: this.group });
    this.crates = inst.batch('box', N, { owner: this.group, base: _m.makeScale(0.7, 0.55, 0.7) });
    this.crates.visible = false;
    for (let i = 0; i < N; i++) this.items.push({ state: 'stack', tipT: 0, x: CX, z: CZ, yaw: 0, heatDone: false });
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
  private cyl(l: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0, seg = 10) {
    this.part(l, new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
  }
  private merged(p: THREE.BufferGeometry[], parent: THREE.Object3D, hero = false) {
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    if (hero) mesh.userData.hero = true;
    parent.add(mesh);
  }

  private buildFront() {
    // At rest: only the CRASH sign on its pavement. Van, rail and crates live in liveGroup.
    props.add(this.group, 'neon', { x: CX, y: 2.85, z: CZ, rotY: -Math.PI / 2, text: 'CRASH', color: 0xff9a3d });
  }

  private buildLive() {
    const p: THREE.BufferGeometry[] = [];
    // Slide rail along z on the pavement east of the front, plus a crate stack.
    for (let i = 0; i < 5; i++) {
      this.cyl(p, 0.07, 0.07, 1.6, 0.6, 0.8, -5.5 + i * 2.75, 0xff9a3d, 0, 0, Math.PI / 2);
      this.box(p, 0.5, 0.18, 0.5, 0.6, 0.09, -5.5 + i * 2.75, 0x3a4148);
    }
    this.box(p, 0.18, 0.18, 12.6, 0.6, 1.6, 0, 0xffd98a);
    this.box(p, 0.18, 0.18, 12.6, -0.6, 1.6, 0, 0xffd98a);
    this.box(p, 1.3, 0.22, 12.6, 0, 0.11, 0, 0x565f68); // rail deck
    for (let i = 0; i < 3; i++) this.box(p, 0.8, 0.6, 0.8, -3.4, 0.3 + i * 0.62, -3.6, i % 2 ? 0xd8a24a : 0xb07a32);
    for (let i = 0; i < 2; i++) this.box(p, 0.8, 0.6, 0.8, -3.4, 0.3 + i * 0.62, -2.6, 0x8a6a3a);
    this.merged(p, this.liveGroup, true);
    this.lampMat = mats.unique({ color: 0x332200, emissive: 0xff9a3d, emissiveIntensity: 0.4, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 1.6), this.lampMat);
    lamp.position.set(0, 1.78, 0); lamp.castShadow = false;
    this.geos.push(lamp.geometry);
    this.liveGroup.add(lamp);
    props.add(this.liveGroup, 'lamp', { x: CX - 3.2, z: CZ - 7.5, color: 0xff9a3d });
    props.add(this.liveGroup, 'floodlight', { x: CX + 3.4, z: CZ - 7.5, rotY: -Math.PI / 2, color: 0xff9a3d });
    props.add(this.liveGroup, 'cones', { x: CX - 1, z: CZ - 7.2, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'crates', { x: CX - 2.2, z: CZ + 1.2, rotY: Math.PI / 2 });
    this.liveGroup.position.set(CX + 1, 0, CZ);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'downtown delivery crash')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.timeLeft = RUN_T; this.clean = 0; this.paid = false;
    this.slidePhase = 0; this.tipAcc = 0; this.stoppedT = 0; this.catchCd = 0; this.sliding = false;
    this.liveGroup.visible = true;
    this.crates.visible = true;
    for (let i = 0; i < N; i++) {
      const c = this.items[i];
      c.state = 'stack'; c.tipT = 0; c.x = CX; c.z = CZ; c.yaw = 0; c.heatDone = false;
      this.crates.handles[i].setVisible(false);
    }
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(CX + 1, 0.9, CZ - 6), Math.PI / 2, 0xff8a2e);
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = false;
      this.van = v;
      this.kick();
    } catch { this.van = null; }
    this.game.hud.toast('DELIVERY VAN SLIDING!', 'Catch a crate only while the van slides');
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-delivery-crash', text: 'Slide Catch - 6 clean catches pay' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.crates.visible = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.van.input.throttle = 0; this.van.input.handbrake = true; this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null;
    this.setHud('');
    this.game.bus.emit('mission', { kind: this.paid ? 'pass' : 'fail', id: 'downtown-delivery-crash' });
    if (!this.paid) this.game.hud.toast('CRASH OVER', `${this.clean}/6 clean catches`);
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private kick() {
    const v = this.van;
    if (!v || v.destroyed) return;
    try {
      v.body.wakeUp();
      _imp.x = 0; _imp.y = 0; _imp.z = this.slideDir * 12000;
      v.body.applyImpulse(_imp, true);
      v.body.setAngvel({ x: 0, y: 0.25 * this.slideDir, z: 0 }, true);
    } catch { /* van slides on its own momentum */ }
  }

  private vanPos(): { x: number; z: number; speed: number } {
    const v = this.van;
    if (!v || v.destroyed) return { x: CX + 1, z: CZ, speed: 0 };
    try {
      const t = v.body.translation();
      const lv = v.body.linvel();
      return { x: t.x, z: t.z, speed: Math.hypot(lv.x, lv.z) };
    } catch { return { x: CX + 1, z: CZ, speed: 0 }; }
  }

  private tipNext(vp: { x: number; z: number }) {
    for (let i = 0; i < N; i++) {
      const c = this.items[i];
      if (c.state !== 'stack') continue;
      c.state = 'tipping'; c.tipT = 0;
      c.x = vp.x - 1.8; c.z = vp.z; c.yaw = (Math.random() - 0.5) * 0.6; c.heatDone = false;
      this.crates.handles[i].setColor(0xd8a24a);
      this.crates.handles[i].setVisible(true);
      return;
    }
  }

  private catchCrate() {
    if (!this.live || this.catchCd > 0) return;
    this.catchCd = 0.6;
    let idx = -1;
    for (let i = 0; i < N; i++) if (this.items[i].state === 'tipping' && this.items[i].tipT > 0.12 && this.items[i].tipT < 0.9) { idx = i; break; }
    if (idx >= 0 && this.sliding) {
      const c = this.items[idx];
      c.state = 'caught'; this.crates.handles[idx].setVisible(false);
      this.clean++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.55, position: _v.set(c.x, 1, c.z) });
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'slide catch' });
      this.game.hud.toast('CAUGHT ON THE SLIDE', `+${PAY.petty} dollars - ${this.clean}/6`);
      if (this.clean >= 6 && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean slide catches' });
        this.game.hud.toast('SIX CLEAN CATCHES', `+${PAY.job} dollars`);
        this.stop();
      }
      return;
    }
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('VAN NOT SLIDING', 'No crate tipping - wait for the slide, -10 s');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55, position: _v.set(CX, 1, CZ) });
    if (this.timeLeft <= 0) this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (!this.live) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-delivery-start', x: CX, y: 1, z: CZ, r: 4, priority: 6,
          label: `Start the SLIDE CATCH - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    this.catchCd = Math.max(0, this.catchCd - d);
    if (this.timeLeft <= 0) { this.stop(); return; }
    this.game.frameBlips.push(this.blip);
    this.slidePhase = (this.slidePhase + d) % CYCLE;
    const vp = this.vanPos();
    this.sliding = vp.speed > 1.2;
    if (this.lampMat) this.lampMat.emissiveIntensity = this.sliding ? 2.4 : 0.35;
    if (!this.sliding) {
      this.stoppedT += d;
      if (this.stoppedT > 1.2) {
        this.stoppedT = 0;
        if (vp.z > CZ + 6) this.slideDir = -1; else if (vp.z < CZ - 6) this.slideDir = 1;
        this.kick();
      }
    } else {
      this.stoppedT = 0;
      this.tipAcc += d;
      if (this.tipAcc >= TIP_EVERY) { this.tipAcc = 0; this.tipNext(vp); }
    }
    // Animate tipping crates, land them on the pavement (some into the lane).
    for (let i = 0; i < N; i++) {
      const c = this.items[i];
      if (c.state === 'tipping') {
        c.tipT += d / 0.7;
        if (c.tipT >= 1) {
          c.state = 'landed';
          c.x = Math.min(c.x, -154.6 + Math.random() * 1.2); // -154.6..-153.4, some past the lane edge
          c.z = vp.z + (Math.random() - 0.5) * 1.2;
          if (c.x < LANE_X && !c.heatDone) {
            c.heatDone = true;
            this.game.wanted.addHeat(15);
            this.game.hud.toast('CRATE IN THE LANE', '+15 heat');
          }
          _e.set(0, c.yaw, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
          _m.compose(_v.set(c.x, 0.3, c.z), _q, _s);
          this.crates.setMatrixAt(i, _m);
          this.crates.instanceMatrix.needsUpdate = true;
          continue;
        }
        _e.set(c.tipT * 1.2, c.yaw, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
        _m.compose(_v.set(c.x - c.tipT * 1.1, 1.2 - c.tipT * 0.9, c.z + c.tipT * 0.4), _q, _s);
        this.crates.setMatrixAt(i, _m);
        this.crates.instanceMatrix.needsUpdate = true;
      }
    }
    // Landed crates return to the stack after a pause, ready for the next slide.
    if (!this.sliding) {
      for (let i = 0; i < N; i++) if (this.items[i].state === 'landed') {
        this.items[i].state = 'stack';
        this.crates.handles[i].setVisible(false);
      }
    }
    let tipping = false;
    for (let i = 0; i < N; i++) if (this.items[i].state === 'tipping') { tipping = true; break; }
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'downtown-delivery-catch', x: CX, y: 1, z: CZ, r: 7, priority: 8,
        label: tipping && this.sliding ? `Catch the tipping crate - ${this.clean}/6` : `Wait for the slide - ${this.clean}/6`,
        act: () => this.catchCrate(),
      });
    }
    this.setHud(this.sliding ? (tipping ? `SLIDE! CATCH NOW - ${this.clean}/6, ${Math.ceil(this.timeLeft)}s` : `SLIDE - crate tips next - ${this.clean}/6, ${Math.ceil(this.timeLeft)}s`) : `VAN STOPPED - wait for the slide - ${this.clean}/6, ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, sliding: this.sliding, clean: this.clean, timeLeft: Math.max(0, Math.round(this.timeLeft)), hasVan: !!this.van };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.liveGroup.visible = false; }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null;
    this.crates.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.group.parent?.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat?.dispose(); this.lampMat = null;
    delete (this.game as any).downtownDeliveryCrash;
  }
}
