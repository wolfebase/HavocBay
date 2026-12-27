import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -234, CZ = -41;
const WATER_X = -235;
const DOCK_X = -234;
const Z_LO = -73, Z_HI = -9;
const NEAR = 300;
const HOLD_S = 3.5;
const RUN_S = 240;
const DROP_COST = 10;
const LIMIT = 0.625; // 15 degrees in lean units (24 degrees = 1.0)

interface Crate { x: number; z: number; phase: number; tilt: number; }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _col = new THREE.Color();
const _p = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CrateSurfer implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private crates: Crate[] = [];
  private batch!: InstBatch;
  private ring = inst.add('ring', { x: WATER_X, y: 0.1, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
  private blip: Blip = { x: WATER_X, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private barge: THREE.Group | null = null;
  private running = false;
  private riding = -1;
  private current = 0;
  private left = RUN_S;
  private hold = 0;
  private drops = 0;
  private lean = 0;
  private leanV = 0;
  private hzAcc = 0;
  private t = 0;
  private open = false;

  constructor(private game: Game) {
    (game as any).crateSurfer = this;
    this.group.name = 'crate-surfer';
    this.game.gfx.scene.add(this.group);
    this.build();
    for (let i = 0; i < 6; i++) this.crates.push({ x: WATER_X + Math.sin(i * 2.1) * 1.5, z: Z_LO + 3 + i * 11, phase: i * 1.37, tilt: 0 });
    this.batch = inst.batch(prop('crateUnit'), 6, { owner: this.group, base: new THREE.Matrix4().makeScale(2.1, 2.1, 2.1), color: 0x9a6a35 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false, 'You went down'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'crate-surfer', name: 'CRATE SURFER', glyph: 'C', bg: '#0e7c86',
      rows: () => [
        { t: 'Canal crates', s: this.running ? `${this.current}/5 crates - ${Math.ceil(this.left)}s left` : this.open ? 'Open 10:00-18:00' : 'Opens 10:00', c: '#ffd23f' },
        { t: 'Start a run', s: `${PAY.job} dollars per crate`, act: () => this.start() },
      ],
    });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) parts.push(tint(new THREE.BoxGeometry(1.6, 0.35, 4.6), i % 2 ? 0x7a5a38 : 0x8a6a42).translate(DOCK_X + 0.5, 0.18, Z_LO + 4 + i * 5));
    for (let i = 0; i < 6; i++) parts.push(tint(new THREE.BoxGeometry(0.5, 0.9, 0.5), 0x3a3d42).translate(DOCK_X - 1.1, 0.45, Z_LO + 6 + i * 10));
    for (let i = 0; i < 6; i++) parts.push(tint(new THREE.BoxGeometry(1.2, 0.22, 1.2), 0x5a4630).translate(WATER_X + 7.5, 0.12, -70 + i * 12));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const dock = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 })); dock.castShadow = false; dock.receiveShadow = true; dock.matrixAutoUpdate = false; dock.updateMatrix(); this.group.add(dock); }
    const waterGeo = new THREE.PlaneGeometry(11, Z_HI - Z_LO).rotateX(-Math.PI / 2);
    this.myGeos.push(waterGeo);
    const water = new THREE.Mesh(waterGeo, mats.std({ color: 0x155e75, roughness: 0.2, metalness: 0.15 }));
    water.position.set(WATER_X, -0.25, (Z_LO + Z_HI) / 2); water.receiveShadow = true; this.group.add(water);
    this.buildBarge();
    props.add(this.group, 'pallets', { x: DOCK_X - 2.2, z: -32, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: DOCK_X - 2.2, z: -52, rotY: -0.2, color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: DOCK_X - 2.2, z: CZ, rotY: Math.PI });
    props.add(this.group, 'crates', { x: DOCK_X - 2.2, z: -62, rotY: 0.5 });
    props.add(this.group, 'sign', { x: DOCK_X - 2.2, z: -44, rotY: -Math.PI / 2, text: 'CRATE SURFER', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: DOCK_X - 2.2, y: 4.2, z: -38, rotY: -Math.PI / 2, text: 'SURF', color: 0x35e0ff });
  }

  private buildBarge() {
    const b = new THREE.Group(); b.name = 'crate-surfer-barge';
    const hullParts: THREE.BufferGeometry[] = [];
    hullParts.push(tint(new THREE.BoxGeometry(6.4, 1.1, 13), 0x37424e).translate(0, 0.1, 0));
    hullParts.push(tint(new THREE.BoxGeometry(6.8, 0.5, 13.4), 0x2b333d).translate(0, -0.45, 0));
    hullParts.push(tint(new THREE.BoxGeometry(5.8, 0.25, 12.4), 0x6b4a2e).translate(0, 0.75, 0));
    hullParts.push(tint(new THREE.BoxGeometry(2.4, 1.8, 2.2), 0xd8d2c4).translate(1.2, 1.7, -3.8));
    hullParts.push(tint(new THREE.BoxGeometry(2.6, 0.5, 2.4), 0x2fd8ff).translate(1.2, 2.85, -3.8));
    hullParts.push(tint(new THREE.CylinderGeometry(0.35, 0.4, 1.6, 8), 0xd8322a).translate(-1.8, 1.9, -3.8));
    hullParts.push(tint(new THREE.BoxGeometry(1.6, 1.1, 1.6), 0x9a6a35).translate(-1.4, 1.35, 2.6));
    hullParts.push(tint(new THREE.BoxGeometry(1.6, 1.1, 1.6), 0xb8874a).translate(-1.4, 1.35, 4.6));
    hullParts.push(tint(new THREE.BoxGeometry(1.4, 1.1, 1.4), 0x8a5a3a).translate(1.3, 1.35, 3.6));
    const geo = mergeGeometries(hullParts, false);
    hullParts.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const hull = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 })); hull.castShadow = false; this.group.add(hull); b.add(hull); }
    b.position.set(WATER_X + 0.4, -0.15, -41);
    this.group.add(b);
    this.barge = b;
  }

  private currentSpeed(): number { return this.running ? 1.1 + this.current * 0.45 : 0.7; }

  private start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 10 || h >= 18) { this.game.hud.toast('CRATE SURFER', 'Open 10:00 to 18:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.current = 0; this.left = RUN_S; this.hold = 0; this.drops = 0;
    this.lean = 0; this.leanV = 0; this.riding = -1;
    for (let i = 0; i < 5; i++) { this.crates[i].z = Z_LO + 9 + i * 11; this.crates[i].x = WATER_X + (i % 2 ? 1.2 : -1.2); }
    this.crates[5].z = Z_LO + 2;
    this.game.bus.emit('mission', { kind: 'start', id: 'crate-surfer', text: 'Surf five drifting crates' });
    this.game.hud.toast('CRATE SURFER', 'Hop aboard the blipped crate and hold it level');
  }

  private stop(ok: boolean, why = '') {
    if (!this.running) return;
    this.running = false; this.riding = -1; this.hold = 0; this.lean = 0; this.leanV = 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'crate-surfer', text: why || (ok ? 'All five crates surfed' : 'Run over') });
    this.setHud('');
    this.ring.setVisible(false);
  }

  private hop(i: number) {
    if (!this.running || this.riding >= 0 || i !== this.current) return;
    this.riding = i; this.hold = 0; this.lean = 0; this.leanV = 0;
    const c = this.crates[i];
    this.game.player.teleport(_v.set(c.x, 1.2, c.z));
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private drop(why: string) {
    const c = this.riding >= 0 ? this.crates[this.riding] : null;
    this.riding = -1; this.hold = 0; this.lean = 0; this.leanV = 0; this.drops++;
    this.left -= DROP_COST;
    if (c) {
      _p.set(c.x, 0.4, c.z);
      this.game.bus.emit('splash', { position: _p, speed: 4, kind: 'crate' });
      (this.game as any).pedestrians?.scare?.(c ? _p : undefined, 18);
    }
    this.game.player.teleport(_v.set(DOCK_X, 0, THREE.MathUtils.clamp(c ? c.z : CZ, Z_LO + 4, Z_HI - 2)));
    this.game.hud.toast('IN THE CANAL', `${why} - minus ${DROP_COST} seconds`);
    if (this.left <= 0) this.stop(false, 'Out of time');
  }

  private clearCrate() {
    const i = this.current;
    this.riding = -1; this.hold = 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate surfed' });
    this.game.hud.toast('CRATE HELD', `+${PAY.job} dollars - ${i + 1} of 5`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    const c = this.crates[i];
    this.game.player.teleport(_v.set(c.x + 1.4, 0, c.z));
    this.current++;
    if (this.current >= 5) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crate surfer - all five' });
      this.game.hud.toast('ALL FIVE CRATES', `+${PAY.gig} dollars gig paid`);
      this.stop(true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.t += d;
    this.open = this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 18;
    const speed = this.currentSpeed();
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      c.z += speed * d;
      if (c.z > Z_HI) c.z -= Z_HI - Z_LO;
      c.x = WATER_X + Math.sin(this.t * 0.7 + c.phase) * 1.6;
      c.tilt = Math.sin(this.t * 1.3 + c.phase * 2) * 0.05;
    }
    if (this.barge) { this.barge.rotation.z = Math.sin(this.t * 0.8) * 0.015; this.barge.position.y = -0.15 + Math.sin(this.t * 1.1) * 0.06; }
    const bob = Math.sin(this.t * 1.6) * 0.08;
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      const tilt = i === this.riding ? this.lean * 0.55 + c.tilt : c.tilt;
      _e.set(tilt * 0.6, this.t * 0.15 + c.phase, tilt);
      _q.setFromEuler(_e);
      _m.compose(_p.set(c.x, -0.15 + bob, c.z), _q, _v.set(1, 1, 1));
      this.batch.setMatrixAt(i, _m);
      if (this.running && i === this.current) this.batch.setColorAt(i, _col.setHex(0xffd23f));
      else this.batch.setColorAt(i, _col.setHex(0x9a6a35));
    }
    if (this.running) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.stop(false, 'Out of time'); }
      else if (this.riding >= 0) {
        const c = this.crates[this.riding];
        this.game.player.teleport(_v.set(c.x, 1.15 + bob, c.z));
        this.leanV += (-this.lean * 5.5 - this.leanV * 1.3 + this.game.input.axis('KeyA', 'KeyD') * 3.2 + Math.sin(this.t * 1.5 + c.phase) * (0.9 + this.current * 0.35)) * d;
        this.lean += this.leanV * d;
        this.lean = THREE.MathUtils.clamp(this.lean, -1.4, 1.4);
        if (Math.abs(this.lean) < LIMIT) this.hold += d; else this.hold = Math.max(0, this.hold - d * 1.5);
        if (this.hold >= HOLD_S && this.riding === this.current) this.clearCrate();
        this.setHud(`CRATE ${Math.min(this.current + 1, 5)}/5 - HOLD ${Math.min(HOLD_S, this.hold).toFixed(1)}/${HOLD_S} - TILT ${Math.round(Math.abs(this.lean) * 24)} DEGREES - ${Math.ceil(this.left)}s`);
      } else {
        this.setHud(`CRATE ${this.current + 1}/5 - HOP ON - ${Math.ceil(this.left)}s`);
        const c = this.crates[this.current];
        if (onFoot && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 30) {
          (this.game as any).interact?.offer({ id: 'crate-surfer-hop', x: c.x, y: 1, z: c.z, r: 5.5, priority: 4, label: `Hop aboard crate ${this.current + 1} of 5`, act: () => this.hop(this.current) });
        }
      }
      if (this.running) {
        const tc = this.crates[this.current];
        this.blip.x = tc.x; this.blip.z = tc.z;
        this.ring.set(tc.x, 0.1, tc.z, 2.6 + Math.sin(this.t * 3) * 0.25);
        this.ring.setColor(this.riding >= 0 ? 0x3cdc5a : 0xffd23f);
        this.ring.setVisible(true);
      }
    } else {
      this.ring.setVisible(false);
      if (onFoot && this.open && (p.x - DOCK_X) ** 2 + (p.z - CZ) ** 2 < 42) {
        (this.game as any).interact?.offer({ id: 'crate-surfer-start', x: DOCK_X, y: 1, z: CZ, r: 6.5, priority: 3, label: `Start crate surf - ${PAY.job} dollars a crate`, act: () => this.start() });
        this.setHud('CRATE SURFER - 5 crates, 4 minutes');
      } else if (onFoot && !this.open && (p.x - DOCK_X) ** 2 + (p.z - CZ) ** 2 < 42) {
        this.setHud('CRATE SURFER - 10:00 to 18:00');
      } else this.setHud('');
    }
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (this.running && this.riding >= 0 && Math.abs(this.lean) >= LIMIT) this.drop('Too much wobble');
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, cleared: this.current, riding: this.riding, left: Math.round(this.left), wobbleDeg: Math.round(Math.abs(this.lean) * 24), drops: this.drops };
  }

  dispose() {
    this.disposed = true;
    this.stop(false, 'Unloaded');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.batch?.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).crateSurfer;
  }
}
