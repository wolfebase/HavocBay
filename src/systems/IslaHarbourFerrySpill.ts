import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -590, CZ = 1774, GY = 1.7; // quay pad, 13 m off Fortuna Coast Road
const FERRY_Z = 1768;
const NEAR = 300;
const DURATION = 120, NEED = 6, N = 8;
const HEEL_GOOD = 0.06, HEEL_MAX = 0.17, CYCLE = 4.6;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3(1.1, 1.1, 1.1);
const _col = new THREE.Color();

type CrateState = 'deck' | 'rolling' | 'caught' | 'lost';
interface Crate { bx: number; bz: number; x: number; z: number; y: number; vz: number; tilt: number; state: CrateState; timer: number; }

/** Isla Harbour Ferry Spill - the ferry is the lever: crates only roll while the hull heels toward the pad. */
export class IslaHarbourFerrySpill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private quay = new THREE.Group();
  private ferry = new THREE.Group();
  private propsGroup = new THREE.Group();
  private crates: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private lampMat!: THREE.MeshStandardMaterial;
  private lampMesh!: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private heelT = 0;
  private heel = 0;
  private caught = 0;
  private missed = 0;
  private items: Crate[] = [];
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: FERRY_Z, color: '#2fd8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).islaHarbourFerrySpill = this;
    this.group.name = 'isla-harbour-ferry-spill';
    this.game.gfx.scene.add(this.group);
    this.buildQuay();
    this.buildFerry();
    this.group.add(this.quay, this.ferry, this.propsGroup);
    // At rest only the FERRY sign (grounded, on the pad) and one 3 m ring (scale 1.5) on the pad.
    // Quay, ferry, props and crates stay hidden until start() and are hidden again by hideSet().
    props.add(this.group, 'sign', { x: CX + 9, y: GY, z: CZ + 6, text: 'FERRY', color: 0x2fd8ff });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 1.5, color: 0x2fd8ff, owner: this.group });
    this.buildProps();
    this.crates = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1) });
    this.crates.visible = false;
    this.ferry.visible = false;
    this.quay.visible = false;
    this.propsGroup.visible = false;
    for (let i = 0; i < N; i++) this.items.push(this.resetCrate(i));
    this.syncCrates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private resetCrate(i: number): Crate {
    const row = i >= 4 ? 1 : 0;
    const bx = -595.5 + (i % 4) * 4, bz = FERRY_Z - 1 + row * 2;
    return { bx, bz, x: bx, z: bz, y: GY + 2.15, vz: 0, tilt: 0, state: 'deck', timer: 0.3 + i * 0.35 };
  }

  private part(geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count, arr = new Float32Array(n * 3);
    _col.set(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }

  private buildQuay() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(26, 1.6, 1.2), 0xe86a4a, CX, GY + 0.8, CZ + 6)); // coral front
    parts.push(this.part(new THREE.BoxGeometry(26.6, 0.3, 1.5), 0x2fd8ff, CX, GY + 1.7, CZ + 6)); // turquoise cap
    parts.push(this.part(new THREE.BoxGeometry(26, 0.5, 0.6), 0x8a4a34, CX, GY + 1.35, CZ + 6.7)); // darker foot trim
    for (let i = 0; i < 4; i++) parts.push(this.part(new THREE.BoxGeometry(1.1, 1.1, 1.1), 0x3a4654, CX - 11 + i * 7, GY + 0.55, CZ + 7.2)); // bollards
    parts.push(this.part(new THREE.BoxGeometry(6, 0.35, 2.2), 0xc9a06a, CX - 6, GY + 0.18, CZ + 7.8)); // step
    parts.push(this.part(new THREE.BoxGeometry(6, 0.35, 2.2), 0xb8895a, CX + 6, GY + 0.18, CZ + 7.8));
    const mesh = this.merged(parts);
    if (mesh) { mesh.userData.noBatch = true; this.quay.add(mesh); }
  }

  private buildFerry() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(14, 1.8, 6), 0x2456a8, 0, 0.9, 0)); // hull
    parts.push(this.part(new THREE.BoxGeometry(14.4, 0.35, 6.4), 0xd8dde2, 0, 1.95, 0)); // deck
    parts.push(this.part(new THREE.BoxGeometry(5, 2.2, 4.2), 0xf2f4f6, -2.5, 3.2, 0)); // cabin
    parts.push(this.part(new THREE.BoxGeometry(4.4, 0.9, 3.6), 0x1a2433, -2.5, 4.0, 0)); // bridge windows
    parts.push(this.part(new THREE.BoxGeometry(1.3, 1.9, 1.3), 0xff7a2a, 2.6, 3.1, 0)); // funnel
    parts.push(this.part(new THREE.BoxGeometry(2.2, 0.5, 5.4), 0x8a94a0, 4.6, 2.2, 0)); // bow ramp
    parts.push(this.part(new THREE.BoxGeometry(0.3, 1.1, 6.2), 0x6b7684, -6.8, 2.7, 0)); // stern rail
    parts.push(this.part(new THREE.BoxGeometry(0.25, 2.6, 0.25), 0x8a94a0, 0, 3.6, 0)); // mast
    const mesh = this.merged(parts);
    if (mesh) { mesh.userData.noBatch = true; this.ferry.add(mesh); }
    this.lampMat = mats.unique({ color: 0x222222, emissive: 0xffc23f, emissiveIntensity: 0.4 });
    const lampGeo = new THREE.BoxGeometry(0.7, 0.45, 0.7);
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(0, 5.1, 0);
    this.ferry.add(this.lampMesh);
    this.ferry.position.set(CX, GY - 0.6, FERRY_Z);
    this.ferry.userData.noBatch = true;
  }

  private buildProps() {
    const g = this.propsGroup;
    props.add(g, 'lamp', { x: CX - 13, y: GY, z: CZ + 4, color: 0xffc23f });
    props.add(g, 'floodlight', { x: CX + 12, y: GY, z: CZ + 4, rotY: -Math.PI / 2, color: 0x2fd8ff });
    props.add(g, 'stall', { x: CX - 7, y: GY, z: CZ + 5, rotY: Math.PI, text: 'FERRY CRATES', color: 0x2fd8ff });
    props.add(g, 'cones', { x: CX + 3, y: GY, z: CZ + 5.5, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(g, 'barrier', { x: CX - 3, y: GY, z: CZ + 6, color: 0xff7a2a });
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'ferry spill')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true;
    this.elapsed = 0; this.heelT = 0; this.heel = 0;
    this.caught = 0; this.missed = 0;
    this.ferry.visible = true;
    this.quay.visible = true;
    this.propsGroup.visible = true;
    this.crates.visible = true;
    this.items.forEach((c, i) => Object.assign(c, this.resetCrate(i)));
    this.syncCrates();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 6, GY, CZ + 11), Math.PI, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.hud.toast('FERRY SPILL', 'Catch crates only while the hull heels toward you');
    this.game.bus.emit('mission', { kind: 'start', id: 'isla-harbour-ferry-spill', text: 'Heel roll' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.hideSet();
    this.setHud('');
  }

  busy() { return this.live; }

  private hideSet() {
    this.ferry.visible = false;
    this.quay.visible = false;
    this.propsGroup.visible = false;
    this.crates.visible = false;
    this.ferry.rotation.x = 0;
    this.heel = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.items.forEach((c, i) => Object.assign(c, this.resetCrate(i)));
    this.syncCrates();
  }

  private finish(ok: boolean) {
    this.live = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'heel roll - 6 catches' });
      this.game.hud.toast('HEEL ROLL COMPLETE', `${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'isla-harbour-ferry-spill' });
    } else {
      this.game.hud.toast('SPILL OVER', `${this.caught}/6 caught, ${this.missed} missed`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'isla-harbour-ferry-spill' });
    }
    this.hideSet();
    this.setHud('');
  }

  private tryCatch(i: number) {
    if (!this.live || this.disposed) return;
    const c = this.items[i];
    if (c.state !== 'rolling') return;
    if (this.heel > HEEL_GOOD) {
      c.state = 'caught'; c.vz = 0;
      this.caught++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crate caught on the heel' });
      this.game.hud.toast('CAUGHT ON THE HEEL', `+${PAY.petty} dollars - ${this.caught}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
      this.syncCrates();
      if (this.caught >= NEED) this.finish(true);
      else if (this.items.every((x) => x.state === 'caught' || x.state === 'lost')) this.finish(false);
    } else {
      this.elapsed += 10;
      this.game.hud.toast('FLAT HULL', 'Catch on the heel -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
      if (DURATION - this.elapsed <= 0) this.finish(false);
    }
  }

  private syncCrates() {
    for (let i = 0; i < this.items.length; i++) {
      const c = this.items[i];
      if (c.state === 'caught' || c.state === 'lost') { _m.makeScale(0, 0, 0); this.crates.setMatrixAt(i, _m); continue; }
      if (c.state === 'deck') { c.x = c.bx + this.heel * 3; c.y = GY + 2.15 - this.heel * 2; c.z = c.bz; }
      _e.set(c.tilt, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(c.x, c.y, c.z), _q, _s);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _col.setHex(c.state === 'rolling' ? 0xd8522e : 0xc89b5a));
    }
    this.crates.instanceMatrix.needsUpdate = true;
    if (this.crates.instanceColor) this.crates.instanceColor.needsUpdate = true;
  }

  private stepSim(d: number) {
    this.elapsed += d;
    this.heelT += d;
    const ph = (this.heelT % CYCLE) / CYCLE;
    this.heel = ph < 0.45 ? HEEL_MAX * Math.sin((ph / 0.45) * Math.PI) : -0.03 * Math.sin(((ph - 0.45) / 0.55) * Math.PI);
    this.ferry.rotation.x = this.heel;
    this.lampMat.emissiveIntensity = 0.4 + Math.max(0, this.heel) * 14;
    const heeling = this.heel > HEEL_GOOD;
    for (const c of this.items) {
      if (c.state === 'deck') {
        if (heeling) { c.timer -= d; if (c.timer <= 0) { c.state = 'rolling'; c.vz = 0.8; c.y = GY + 0.55; } }
      } else if (c.state === 'rolling') {
        if (heeling) c.vz += 4.5 * d; else c.vz = Math.max(0, c.vz - 6 * d);
        c.z += c.vz * d;
        c.tilt = Math.min(0.4, c.tilt + c.vz * 0.3 * d);
        if (c.z > CZ + 7) { c.state = 'lost'; this.missed++; }
      }
    }
    this.syncCrates();
    if (this.items.every((c) => c.state === 'caught' || c.state === 'lost') || DURATION - this.elapsed <= 0) this.finish(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (!this.live) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'isla-ferry-spill-start', x: CX, y: GY + 1, z: CZ, r: 4, priority: 3, hold: 1,
          label: `Start the ferry spill - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(`Catch on the heel: ${this.caught}/${NEED} - ${Math.max(0, Math.ceil(DURATION - this.elapsed))}s left`);
    this.stepSim(d);
    if (!this.live || this.game.player.vehicle || this.game.dead) return;
    let best = -1, bd = 17.6;
    for (let i = 0; i < this.items.length; i++) {
      const c = this.items[i];
      if (c.state !== 'rolling') continue;
      const dd = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
      if (dd < bd) { bd = dd; best = i; }
    }
    if (best >= 0) {
      const c = this.items[best];
      (this.game as any).interact?.offer({
        id: 'isla-ferry-spill-catch', x: c.x, y: c.y + 0.5, z: c.z, r: 3.5, priority: 5, hold: 1,
        label: `Catch the crate - ${PAY.petty} dollars`,
        act: () => this.tryCatch(best),
      });
    }
  }

  debug() { return { active: this.live, visible: this.group.visible, caught: this.caught, missed: this.missed, heel: Math.round(this.heel * 100) / 100 }; }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.crates.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).islaHarbourFerrySpill;
  }
}
