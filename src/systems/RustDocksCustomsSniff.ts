import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { herd, type Herd } from '../render/AnimalKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -517, CZ = -439;
const NEAR = 300;
const CRATE_X = -518;
const CRATE_Z = [-445, -443, -441, -439, -437, -435];
const SNIFF_TIME = 3.6;
const RUN_TIME = 120;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, ry = 0) {
  const g = tinted(new THREE.BoxGeometry(w, h, d).toNonIndexed(), color);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
}

export class RustDocksCustomsSniff implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private noseRing: InstHandle;
  private crates!: InstBatch;
  private crateColors: THREE.Color[] = [];
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc24d, emissiveIntensity: 1.4, roughness: 0.4 });
  private beam: THREE.Mesh;
  private lampHead: THREE.Mesh;
  private dog: Herd;
  private handler: Crowd;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private liveProps: THREE.Object3D[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10, job: true };
  private live = false;
  private left = RUN_TIME;
  private elapsed = 0;
  private flagged: boolean[] = new Array(6).fill(false);
  private flags = 0;
  private order: number[] = [0, 1, 2, 3, 4, 5];
  private seq = 0;
  private sniffing = false;
  private sniffTarget = -1;
  private sniffT = 0;
  private dogX = CRATE_X + 1.7;
  private dogZ = CRATE_Z[0];
  private handX = CRATE_X + 4.2;
  private handZ = CRATE_Z[0];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksCustomsSniff = this;
    this.group.name = 'rust-docks-customs-sniff';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.crates = inst.batch('box', 6, { owner: this.group });
    const tones = [0x9c6b3f, 0x8a5a3a, 0xa5713f, 0x7d5230, 0xb07a45, 0x96683a];
    for (const t of tones) this.crateColors.push(new THREE.Color(t));
    for (let i = 0; i < 6; i++) this.placeCrate(i);
    this.ring = inst.add('ring', { x: CX + 2, y: 0.05, z: CZ, scale: 2.5, color: 0xffc24d, owner: this.group });
    this.noseRing = inst.add('ring', { x: CRATE_X, y: 0.06, z: CRATE_Z[0], scale: 1.9, color: 0x35e0ff, owner: this.group, visible: false });
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(6, 0.06, 0.4).translate(-3, 0, 0), this.lampMat);
    this.beam.visible = false;
    this.group.add(this.beam);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), this.lampMat);
    this.lampHead.visible = false;
    this.group.add(this.lampHead);
    this.dog = herd('dog', 1, { owner: this.group, colors: [0x8a6a4a] });
    this.handler = crowd('police', 1, { owner: this.group });
    this.dog.setVisible(0, false);
    this.handler.setVisible(0, false);
    props.add(this.group, 'neon', { x: -528.0, y: 3.6, z: CZ, rotY: Math.PI / 2, text: 'SNIFF', color: 0xffc24d });
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-503.5, 0.9, CZ), 0, 0x2f6f6a);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0.7, 4.4, 16, -528.5, 2.2, CZ, 0x6e4a34);
    box(parts, 1.4, 0.3, 17.2, -528.2, 4.55, CZ, 0x3a3f46);
    box(parts, 1.4, 0.18, 17.2, -528.2, 4.32, CZ, 0x2fd8c8);
    box(parts, 0.15, 2.6, 1.8, -528.05, 1.3, CZ - 4, 0x2b2118);
    box(parts, 0.15, 1.1, 3.4, -528.05, 3.3, CZ - 4, 0x1d2b33);
    box(parts, 0.15, 1.1, 3.4, -528.05, 3.3, CZ + 4, 0x1d2b33);
    box(parts, 0.15, 0.7, 2.2, -528.05, 2.2, CZ + 4, 0x4a3a28);
    for (let i = 0; i < 8; i++) box(parts, 0.12, 0.45, 1.1, -528.05, 0.22, CZ - 7 + i * 2, i % 2 ? 0xc9a227 : 0x2c3036);
    box(parts, 10, 0.16, 12, CRATE_X, 0.08, CZ, 0x5a5248);
    for (let i = 0; i < 6; i++) {
      box(parts, 0.18, 2.6, 0.18, CRATE_X - 1.6, 1.3, CRATE_Z[i] - 1, 0x4a4038);
      box(parts, 0.18, 2.6, 0.18, CRATE_X + 1.6, 1.3, CRATE_Z[i] - 1, 0x4a4038);
      box(parts, 3.4, 0.18, 0.22, CRATE_X, 2.65, CRATE_Z[i] - 1, 0x7a5a34);
    }
    for (let i = 0; i < 4; i++) box(parts, 0.16, 1.15, 0.16, -513.5, 0.58, CZ - 6 + i * 4, 0x565e68);
    box(parts, 0.16, 0.14, 13, -513.5, 1.15, CZ, 0x8a94a0);
    const housing = tinted(new THREE.BoxGeometry(0.5, 0.35, 1.1).toNonIndexed(), 0x565e68);
    housing.translate(-527.9, 4.1, CZ);
    parts.push(housing);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.16, 0.8), this.lampMat);
    bulb.position.set(-527.6, 4.0, CZ);
    this.group.add(bulb);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'customs inspection')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to inspect`);
      return;
    }
    this.live = true;
    this.left = RUN_TIME;
    this.elapsed = 0;
    this.flags = 0;
    this.flagged.fill(false);
    for (let i = 0; i < 6; i++) this.crates.setColorAt(i, this.crateColors[i]);
    this.order = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5);
    this.seq = 0;
    this.sniffing = false;
    this.sniffTarget = -1;
    this.sniffT = 0;
    this.dogX = CRATE_X + 1.7; this.dogZ = CRATE_Z[this.order[0]];
    this.handX = CRATE_X + 4.2; this.handZ = CRATE_Z[this.order[0]];
    this.dog.setVisible(0, true);
    this.handler.setVisible(0, true);
    this.beam.visible = true;
    this.lampHead.visible = true;
    this.liveProps.push(props.add(this.group, 'lamp', { x: -505.5, z: CZ - 7, color: 0xffc24d }));
    this.liveProps.push(props.add(this.group, 'floodlight', { x: -505.5, z: CZ + 7, rotY: Math.PI / 2, color: 0x35e0ff }));
    this.liveProps.push(props.add(this.group, 'crates', { x: -525, z: CZ + 9, rotY: 0.2, color: 0x9c6b3f }));
    this.liveProps.push(props.add(this.group, 'barrier', { x: -510, z: CZ - 9.5, rotY: Math.PI / 2, color: 0xffc24d }));
    this.liveProps.push(props.add(this.group, 'cones', { x: -510, z: CZ + 9.5, rotY: Math.PI / 2, color: 0xff6a2a }));
    this.game.hud.toast('CUSTOMS INSPECTION', 'Flag the crate when the dog nose is down - 120 s');
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-sniff', text: 'Customs sniff' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.sniffing = false;
    this.sniffTarget = -1;
    this.noseRing.setVisible(false);
    this.dog.setVisible(0, false);
    this.handler.setVisible(0, false);
    this.beam.visible = false;
    this.lampHead.visible = false;
    for (const p of this.liveProps) p.removeFromParent();
    this.liveProps.length = 0;
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private placeCrate(i: number) {
    _e.set(0, i * 0.11 - 0.25, 0);
    _q.setFromEuler(_e);
    _v.set(CRATE_X, 0.72, CRATE_Z[i]);
    _s.set(1.6, 1.2, 1.6);
    _m.compose(_v, _q, _s);
    this.crates.setMatrixAt(i, _m);
    this.crates.setColorAt(i, this.crateColors[i]);
  }

  private flagCrate(i: number) {
    if (!this.live || this.flagged[i]) return;
    if (this.sniffing && i === this.sniffTarget) {
      this.flagged[i] = true;
      this.flags++;
      this.crates.setColorAt(i, new THREE.Color(0x35e0ff));
      this.game.hud.toast('CLEAN FLAG', `${this.flags}/6 - nose was on it`);
      (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/drop_002.ogg', { volume: 0.5, position: _v.set(CRATE_X, 1, CRATE_Z[i]) });
      if (this.flags >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'customs sniff inspection' });
        this.game.hud.toast('INSPECTION BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-sniff' });
        this.stop();
        return;
      }
      this.sniffing = false;
      this.sniffTarget = -1;
      this.noseRing.setVisible(false);
      this.seq++;
    } else {
      this.left = Math.max(1, this.left - 10);
      try { this.game.wanted.addHeat(40); } catch { /* wanted optional */ }
      this.game.hud.toast('WRONG CRATE', '10 s lost - heat rising');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CRATE_X, 1, CRATE_Z[i]) });
    }
  }

  private stepDog(d: number) {
    if (this.seq >= this.order.length) { this.seq = 0; }
    const target = this.order[this.seq];
    const gx = CRATE_X + 1.7, gz = CRATE_Z[target];
    if (this.sniffing) {
      this.sniffT -= d;
      this.dogX = gx; this.dogZ = gz;
      this.dog.setAt(0, this.dogX, 0, this.dogZ, Math.atan2(CRATE_X - this.dogX, CRATE_Z[target] - this.dogZ), 0);
      this.moveToward(this.handX, this.handZ, CRATE_X + 4.2, gz, 1.4 * d);
      this.handler.setAt(0, this.handX, 0, this.handZ, Math.atan2(this.dogX - this.handX, this.dogZ - this.handZ), 0);
      if (this.sniffT <= 0) {
        this.sniffing = false;
        this.sniffTarget = -1;
        this.noseRing.setVisible(false);
        if (!this.flagged[target]) this.seq++;
      }
      return;
    }
    const dx = gx - this.dogX, dz = gz - this.dogZ;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.35) {
      this.sniffing = true;
      this.sniffTarget = target;
      this.sniffT = SNIFF_TIME;
      this.noseRing.set(CRATE_X, 0.06, CRATE_Z[target], 1.9);
      this.noseRing.setColor(0x35e0ff);
      this.noseRing.setVisible(true);
      this.game.hud.toast('NOSE DOWN', 'Flag this crate now');
      return;
    }
    const step = Math.min(dist, 1.7 * d);
    this.dogX += (dx / dist) * step;
    this.dogZ += (dz / dist) * step;
    this.dog.setAt(0, this.dogX, 0, this.dogZ, Math.atan2(dx, dz), 1.7);
    this.moveToward(this.handX, this.handZ, CRATE_X + 4.2, gz, 1.7 * d);
    this.handler.setAt(0, this.handX, 0, this.handZ, Math.atan2(this.dogX - this.handX, this.dogZ - this.handZ), 1.7);
  }

  private moveToward(cx: number, cz: number, tx: number, tz: number, maxStep: number) {
    const dx = tx - cx, dz = tz - cz;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.01 && dist > maxStep) { this.handX = cx + (dx / dist) * maxStep; this.handZ = cz + (dz / dist) * maxStep; }
    else { this.handX = tx; this.handZ = tz; }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 4.2) * 0.6;
    if (!this.live) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - (CX + 2)) * (p.x - (CX + 2)) + (p.z - CZ) * (p.z - CZ) < 36) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-sniff-start', x: CX + 2, y: 1, z: CZ, r: 6, priority: 3,
          label: `Customs inspection - ${PAY.petty} dollars, 6 flags pay ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud(`Customs inspection - ${PAY.petty} dollars, flag on the sniff`);
      } else this.setHud('');
      return;
    }
    this.elapsed += d;
    this.left -= d;
    if (this.left <= 0) {
      this.game.hud.toast('INSPECTION OVER', `${this.flags}/6 flags`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-sniff' });
      this.stop();
      return;
    }
    this.stepDog(d);
    const sweep = this.sniffing && this.sniffTarget >= 0
      ? Math.atan2(CRATE_Z[this.sniffTarget] - this.handZ, -(CRATE_X - this.handX))
      : Math.atan2(Math.sin(this.elapsed * 0.7) * 5, -(CRATE_X - this.handX));
    this.lampHead.position.set(this.handX, 1.45, this.handZ);
    this.beam.position.set(this.handX, 1.45, this.handZ);
    this.beam.rotation.y = sweep;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bestD = 20.25;
      for (let i = 0; i < 6; i++) {
        if (this.flagged[i]) continue;
        const dd = (p.x - CRATE_X) * (p.x - CRATE_X) + (p.z - CRATE_Z[i]) * (p.z - CRATE_Z[i]);
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-sniff-flag', x: CRATE_X, y: 1, z: CRATE_Z[best], r: 4.5, priority: 4,
          label: this.sniffing && best === this.sniffTarget ? 'Flag sniffed crate' : 'Flag crate',
          act: () => this.flagCrate(best),
        });
      }
    }
    this.setHud(`SNIFF ${this.flags}/6 - ${Math.ceil(this.left)}s - ${this.sniffing ? 'NOSE DOWN - FLAG IT' : 'wait for the nose'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live, visible: this.group.visible, flags: this.flags, left: Math.ceil(this.left), sniffing: this.sniffing, sniffTarget: this.sniffTarget };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.dog.dispose();
    this.handler.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.crates.dispose();
    this.ring.remove();
    this.noseRing.remove();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).rustDocksCustomsSniff;
  }
}
