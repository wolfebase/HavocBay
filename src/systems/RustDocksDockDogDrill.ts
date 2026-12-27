/**
 * S4053 - Rust Docks dock dog drill, the mark rebuild. Pavement east of
 * street x = -410 at -398, 120, ground y 0. The mark is the key: a crate
 * only opens while the dog holds its mark, so you open on the hold, not on
 * a crate list. One offer starts a 120-second drill for PAY.petty; tap the
 * crate the dog holds for a clean open, a wrong crate costs 10 seconds.
 * Six clean opens pay PAY.job. At rest: only the DRILL neon and one ring
 * (scale 3) on the pavement; front, crates, dog, handler and car appear
 * only while a drill is live and are removed when it ends.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -398, CZ = 120;
const NEAR = 300;
const DUR = 120;
const HOLD_S = 6;
const DOG_X = -395.2;
const CRATE_X = -397;
const RUST = 0xb4502a, TEAL = 0x2fd8c8, SODIUM = 0xffb84d, DOG = 0xd8b07a, DARK = 0x3a2c1c, STEEL = 0x6a7278;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _ax = new THREE.Vector3(1, 0, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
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

const crateZ = (i: number) => CZ - 7.5 + i * 3;

export class RustDocksDockDogDrill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private markRing: InstHandle;
  private lids: InstBatch;
  private dog = new THREE.Group();
  private lampMat = mats.unique({ color: 0x221100, emissive: SODIUM, emissiveIntensity: 0.9, roughness: 0.4 });
  private lamp: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private handler: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb84d', size: 9 };
  private live = false;
  private timeLeft = 0;
  private opens = 0;
  private opened: boolean[] = [];
  private mark = -1;
  private holding = false;
  private holdT = 0;
  private lockout = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksDockDogDrill = this;
    this.group.name = 'rust-docks-dock-dog-drill';
    this.liveGroup.name = 'rust-docks-dock-dog-drill-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);

    // At rest: only the DRILL neon and one ring (scale 3). Everything else is live-only.
    props.add(this.group, 'neon', { x: -398.9, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DRILL', color: SODIUM });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: SODIUM, owner: this.group });
    this.markRing = inst.add('ring', { x: CRATE_X, y: 0.05, z: CZ, scale: 2.2, color: TEAL, owner: this.liveGroup, visible: false });
    this.buildFront();
    this.buildDog();
    this.liveGroup.add(this.dog);
    this.dog.position.set(DOG_X, 0, CZ);

    this.lids = inst.batch('box', 6, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1.15, 0.35, 1.15) });
    this.lids.visible = false;

    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.geos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.lamp.position.set(-394, 1.4, CZ + 1);
    this.lamp.castShadow = false;
    this.liveGroup.add(this.lamp);
    const frontLampGeo = new THREE.BoxGeometry(0.25, 0.25, 0.5);
    this.geos.push(frontLampGeo);
    const frontLamp = new THREE.Mesh(frontLampGeo, this.lampMat);
    frontLamp.position.set(-398.2, 3.15, CZ);
    frontLamp.castShadow = false;
    this.liveGroup.add(frontLamp);

    props.add(this.liveGroup, 'lamp', { x: -394, z: 108.5, color: SODIUM });
    props.add(this.liveGroup, 'floodlight', { x: -396.5, z: 108.5, rotY: Math.PI / 2, color: TEAL });
    props.add(this.liveGroup, 'barrier', { x: -394.5, z: 130, rotY: 0.2, color: SODIUM });
    props.add(this.liveGroup, 'cones', { x: -394.5, z: 110, rotY: 0.3, color: 0xff5522 });

    this.handler = new CharacterModel(MODELS.man);
    try { this.handler.applyLook(randomLook('worker', true, () => 0.42)); } catch { /* queued */ }
    this.handler.object.position.set(-394, 0, CZ + 1);
    this.handler.object.rotation.y = -Math.PI / 2;
    this.handler.whenReady.then(() => this.handler?.play('idle', 0)).catch(() => {});
    this.liveGroup.add(this.handler.object);

    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(RUST, 0.3, 3.6, 20, -399.4, 1.8, CZ));
    parts.push(part(DARK, 0.15, 3.6, 0.2, -399.55, 1.8, CZ - 10));
    parts.push(part(DARK, 0.15, 3.6, 0.2, -399.55, 1.8, CZ + 10));
    parts.push(part(STEEL, 1.6, 0.25, 21, -399.0, 3.75, CZ));
    parts.push(part(TEAL, 1.2, 0.2, 21, -398.2, 3.35, CZ));
    for (const z of [111, CZ, 129]) parts.push(part(STEEL, 0.25, 3.3, 0.25, -398.3, 1.65, z));
    parts.push(part(RUST, 1.2, 0.9, 18, -398.6, 0.45, CZ));
    parts.push(part(TEAL, 1.3, 0.15, 18, -398.6, 0.95, CZ));
    parts.push(part(DARK, 0.15, 1.2, 4.6, -399.55, 4.2, CZ));
    for (let i = 0; i < 6; i++) {
      const z = crateZ(i);
      parts.push(part(i % 2 ? 0x9a4a28 : RUST, 1.1, 1.0, 1.1, CRATE_X, 0.55, z));
      parts.push(part(0x8a5a3a, 1.15, 0.12, 1.15, CRATE_X, 1.1, z));
      parts.push(part(TEAL, 1.15, 0.1, 0.12, CRATE_X, 0.55, z - 0.5));
      parts.push(part(TEAL, 1.15, 0.1, 0.12, CRATE_X, 0.55, z + 0.5));
    }
    for (const z of [111, CZ, 129]) parts.push(part(STEEL, 0.12, 1.0, 0.12, -395.6, 0.5, z));
    parts.push(part(TEAL, 0.12, 0.12, 19, -395.6, 1.0, CZ));
    parts.push(part(STEEL, 0.12, 0.12, 19, -395.6, 0.15, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
  }

  private buildDog() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) => {
      const t = geo.toNonIndexed();
      t.scale(sx, sy, sz); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    put(new THREE.SphereGeometry(0.42, 14, 10), 0, 0.62, 0.05, DOG, 0.85, 0.8, 1.35);
    put(new THREE.SphereGeometry(0.3, 12, 10), 0, 0.82, 0.62, DOG, 0.9, 0.9, 0.95);
    put(new THREE.BoxGeometry(0.22, 0.18, 0.3), 0, 0.76, 0.92, DARK);
    put(new THREE.SphereGeometry(0.07, 8, 6), 0, 0.78, 1.08, 0x14100c);
    put(new THREE.ConeGeometry(0.09, 0.28, 8), -0.16, 1.12, 0.55, DARK);
    put(new THREE.ConeGeometry(0.09, 0.28, 8), 0.16, 1.12, 0.55, DARK);
    put(new THREE.CylinderGeometry(0.09, 0.11, 0.55, 8), -0.26, 0.28, 0.42, DOG);
    put(new THREE.CylinderGeometry(0.09, 0.11, 0.55, 8), 0.26, 0.28, 0.42, DOG);
    put(new THREE.CylinderGeometry(0.09, 0.11, 0.55, 8), -0.26, 0.28, -0.38, DOG);
    put(new THREE.CylinderGeometry(0.09, 0.11, 0.55, 8), 0.26, 0.28, -0.38, DOG);
    const tail = new THREE.ConeGeometry(0.08, 0.55, 8).toNonIndexed();
    tail.rotateX(-0.9); tail.translate(0, 0.72, -0.58);
    parts.push(tint(tail, DARK));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.dog.add(mesh);
  }

  private placeLids() {
    for (let i = 0; i < 6; i++) {
      const open = this.opened[i];
      _q.setFromAxisAngle(_ax, open ? -1.1 : 0);
      _m.compose(_p.set(CRATE_X, open ? 1.45 : 1.15, crateZ(i)), _q, _s.set(1, 1, 1));
      this.lids.setMatrixAt(i, _m);
      this.lids.setColorAt(i, _col.setHex(open ? TEAL : RUST));
    }
    this.lids.instanceMatrix.needsUpdate = true;
    if (this.lids.instanceColor) this.lids.instanceColor.needsUpdate = true;
  }

  private nextMark() {
    const todo: number[] = [];
    for (let i = 0; i < 6; i++) if (!this.opened[i]) todo.push(i);
    this.mark = todo.length ? todo[Math.floor(Math.random() * todo.length)] : -1;
    this.holding = false;
    this.holdT = 0;
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'dock dog drill')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to run the drill`);
      return;
    }
    this.live = true;
    this.timeLeft = DUR;
    this.opens = 0;
    this.opened = [false, false, false, false, false, false];
    this.lockout = 0;
    this.dog.position.set(DOG_X, 0, CZ);
    this.dog.rotation.y = 0;
    this.liveGroup.visible = true;
    this.lids.visible = true;
    this.placeLids();
    this.spawnCar();
    this.nextMark();
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-dog-drill', text: 'Open only the crate the dog holds' });
    this.game.hud.toast('MARK DRILL', `The dog holds the key - ${PAY.petty} dollars in, ${DUR} seconds`);
  }

  private spawnCar() {
    if (this.car) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-400.4, 0.9, 106), Math.PI / 2, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
  }

  private cleanupLive() {
    this.liveGroup.visible = false;
    this.lids.visible = false;
    this.markRing.setVisible(false);
    this.removeCar();
    this.mark = -1; this.holding = false;
    this.setHud('');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.cleanupLive();
    this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-dog-drill' });
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private openCrate(i: number) {
    if (!this.live || this.disposed || this.opened[i] || this.lockout > 0) return;
    if (i !== this.mark || !this.holding) {
      this.timeLeft -= 10;
      this.lockout = 1.5;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55 });
      this.game.hud.toast('WRONG CRATE', 'Only the held mark opens - minus 10 seconds');
      if (this.timeLeft <= 0) this.stop();
      return;
    }
    this.opened[i] = true;
    this.opens++;
    this.placeLids();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
    if (this.opens >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dock dog mark drill' });
      this.game.hud.toast('DRILL BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-dog-drill' });
      this.live = false;
      this.cleanupLive();
      return;
    }
    this.game.hud.toast('MARK OPEN', `${this.opens}/6 clean opens`);
    this.nextMark();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far) {
      this.group.visible = false;
      if (this.live) { this.timeLeft -= Math.min(dt, 0.05); if (this.timeLeft <= 0) this.stop(); }
      return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.live && this.handler && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.handler.update(d);
    if (this.live) this.lampMat.emissiveIntensity = 1.6 + Math.sin(this.game.time * 6) * 1.1;

    if (!this.live) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-mark-drill', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start the mark drill - ${PAY.petty} dollars`, act: () => this.start(),
        });
      }
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    this.lockout = Math.max(0, this.lockout - d);
    if (this.timeLeft <= 0) { this.stop(); return; }

    if (this.mark >= 0) {
      const want = crateZ(this.mark);
      const dz = want - this.dog.position.z;
      if (this.holding) {
        this.holdT -= d;
        this.dog.rotation.y = -Math.PI / 2;
        if (this.holdT <= 0) this.nextMark();
      } else if (Math.abs(dz) > 0.15) {
        this.dog.position.z += Math.sign(dz) * Math.min(Math.abs(dz), 3 * d);
        this.dog.rotation.y = dz > 0 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        this.holding = true;
        this.holdT = HOLD_S;
        this.markRing.set(CRATE_X, 0.05, want, 2.2);
        this.markRing.setVisible(true);
      }
    } else {
      this.markRing.setVisible(false);
      this.dog.rotation.y = Math.sin(this.game.time * 0.25) * 0.3;
    }
    if (this.holding && this.mark >= 0) this.markRing.set(CRATE_X, 0.05, crateZ(this.mark), 2.2 + Math.sin(this.game.time * 5) * 0.15);
    else if (!this.holding) this.markRing.setVisible(false);

    this.lamp.position.set(DOG_X - 0.4, 1.4, CZ + Math.sin(this.game.time * 0.5) * 7.5);

    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625 && !this.game.player.vehicle && !this.game.dead;
    this.setHud(this.lockout > 0 ? `WRONG CRATE - ${this.opens}/6 - ${Math.ceil(this.timeLeft)}s`
      : this.holding ? `DOG HOLDS A MARK - ${this.opens}/6 - ${Math.ceil(this.timeLeft)}s`
      : `DOG MOVING - ${this.opens}/6 - ${Math.ceil(this.timeLeft)}s`);
    if (!near) return;
    for (let i = 0; i < 6; i++) {
      if (this.opened[i]) continue;
      const z = crateZ(i);
      if ((p.x - CRATE_X) ** 2 + (p.z - z) ** 2 >= 20.25) continue;
      (this.game as any).interact?.offer({
        id: `rust-docks-mark-crate-${i}`, x: CRATE_X, y: 1, z, r: 4.5, priority: 5,
        label: i === this.mark && this.holding ? `Open the marked crate (${this.opens}/6)` : `Open crate ${i + 1} (${this.opens}/6)`,
        act: () => this.openCrate(i),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, opens: this.opens, mark: this.mark, holding: this.holding, left: this.live ? Math.max(0, Math.ceil(this.timeLeft)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.markRing.remove();
    this.lids.dispose();
    this.hud?.remove();
    delete (this.game as any).rustDocksDockDogDrill;
  }
}
