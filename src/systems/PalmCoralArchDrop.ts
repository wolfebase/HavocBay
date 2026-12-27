import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 480, CZ = -356, NEAR = 300;
const RUN_T = 150, NEED = 6, GATE_CYCLE = 5, GATE_RISE = 2, GATE_MAX = 1.9, FALL_T = 1.1;

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();

function paint(g: THREE.BufferGeometry, hex: number) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class PalmCoralArchDrop implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private crate: InstBatch;
  private gate: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x113322, emissive: 0x2fe8c8, emissiveIntensity: 1.2, roughness: 0.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#2fe8c8', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private elapsed = 0;
  private cleans = 0;
  private gateT = 0;
  private rising = false;
  private spotter: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private drop: { t: number; clean: boolean } | null = null;
  private landedT = -1;

  constructor(private game: Game) {
    (game as any).palmCoralArchDrop = this;
    this.group.name = 'palm-coral-arch-drop';
    this.liveGroup.name = 'palm-coral-arch-drop-live';
    this.liveGroup.visible = false;
    this.game.gfx.scene.add(this.group, this.liveGroup);
    // At rest: only the turquoise ARCH neon and one ring of 3 m.
    props.add(this.group, 'neon', { x: CX, y: 2, z: CZ, rotY: -Math.PI / 2, text: 'ARCH', color: 0x2fe8c8 });
    this.buildArch();
    this.buildProps();
    this.buildSpotter();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 1.5, color: 0x2fe8c8, owner: this.group });
    this.crate = inst.batch('box', 1, { owner: this.liveGroup, base: _m.makeScale(0.9, 0.9, 0.9) });
    this.crate.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildArch() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      g.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)));
      g.translate(x, y, z);
      paint(g, hex);
      parts.push(g);
    };
    const coral = 0xff7a59, sand = 0xe8c98a, turq = 0x2fe8c8, steel = 0x3a4a52, dark = 0x2a2f33;
    part(new THREE.BoxGeometry(7.6, 0.5, 2.2), sand, CX, 0.25, CZ);
    part(new THREE.BoxGeometry(0.6, 4.8, 0.7), coral, CX - 2.7, 2.9, CZ);
    part(new THREE.BoxGeometry(0.6, 4.8, 0.7), coral, CX + 2.7, 2.9, CZ);
    part(new THREE.BoxGeometry(6.6, 0.6, 0.8), coral, CX, 5.3, CZ);
    part(new THREE.BoxGeometry(7, 0.2, 0.95), turq, CX, 4.92, CZ);
    part(new THREE.BoxGeometry(7, 0.2, 0.95), turq, CX, 5.68, CZ);
    part(new THREE.BoxGeometry(0.18, 4.8, 0.7), turq, CX - 2.7, 2.9, CZ + 0.36);
    part(new THREE.BoxGeometry(0.18, 4.8, 0.7), turq, CX + 2.7, 2.9, CZ + 0.36);
    // Drop rail: a bar on two posts across the front of the opening.
    part(new THREE.BoxGeometry(5.6, 0.16, 0.16), steel, CX, 3.5, CZ + 0.85);
    part(new THREE.BoxGeometry(0.14, 3.5, 0.14), steel, CX - 2.6, 1.75, CZ + 0.85);
    part(new THREE.BoxGeometry(0.14, 3.5, 0.14), steel, CX + 2.6, 1.75, CZ + 0.85);
    part(new THREE.BoxGeometry(5.6, 0.1, 0.3), turq, CX, 3.42, CZ + 0.85);
    part(new THREE.BoxGeometry(1.2, 0.5, 0.9), dark, CX, 5.85, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Tide gate: one panel, same vertex-colour material, slides up and settles.
    const gParts: THREE.BufferGeometry[] = [];
    const gpart = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const gg = g.toNonIndexed(); gg.translate(x, y, z); paint(gg, hex); gParts.push(gg);
    };
    gpart(new THREE.BoxGeometry(4.8, 2.3, 0.18), coral, 0, 0, 0);
    for (let i = 0; i < 4; i++) gpart(new THREE.BoxGeometry(4.8, 0.16, 0.26), turq, 0, -0.9 + i * 0.6, 0.08);
    gpart(new THREE.BoxGeometry(0.2, 2.3, 0.24), dark, -2.3, 0, 0.05);
    gpart(new THREE.BoxGeometry(0.2, 2.3, 0.24), dark, 2.3, 0, 0.05);
    const gGeo = mergeGeometries(gParts, false);
    gParts.forEach((g) => g.dispose());
    if (gGeo) {
      this.geos.push(gGeo);
      this.gate = new THREE.Mesh(gGeo, mats.std({ vertexColors: true, roughness: 0.7 }));
      this.gate.castShadow = false;
      this.gate.position.set(CX, 1.35, CZ);
      this.liveGroup.add(this.gate);
    }
    // Front lamp on the unique emissive material.
    const lensGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.18, 10); this.geos.push(lensGeo);
    const lens = new THREE.Mesh(lensGeo, this.lampMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.set(CX, 5.85, CZ + 0.55);
    lens.castShadow = false;
    this.liveGroup.add(lens);
  }

  private buildProps() {
    props.add(this.liveGroup, 'lamp', { x: CX - 3, z: CZ - 4 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 2, z: CZ + 4.5, rotY: -Math.PI / 2, color: 0x2fe8c8 });
    props.add(this.liveGroup, 'cones', { x: CX + 2.5, z: CZ - 4, rotY: Math.PI / 2, color: 0xff7a59 });
    props.add(this.liveGroup, 'crates', { x: CX - 3.5, z: CZ + 4, rotY: 0.3 });
    props.add(this.liveGroup, 'barrier', { x: CX - 4, z: CZ - 1, rotY: Math.PI / 2, color: 0x2fe8c8 });
  }

  private buildSpotter() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(CX - 3.4, 0, CZ - 2);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.spotter = m;
    } catch { /* no spotter: the arch still runs */ }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 5.5, 0.9, CZ - 8), 0, 0x2fe8c8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() { this.startRun(true); }
  busy() { return this.active; }

  private startRun(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !charge(this.game, PAY.petty, 'coral arch drop')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.elapsed = 0; this.cleans = 0; this.drop = null; this.landedT = -1;
    this.gateT = 0; this.rising = true; this.crate.count = 0;
    this.liveGroup.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-coral-arch-drop', text: 'Drop only while the tide gate rises' });
    this.game.hud.toast('RISE DROP', `6 clean drops on the rise in 2:30 - ${PAY.petty} dollars to play`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.drop = null; this.crate.count = 0; this.landedT = -1;
    this.liveGroup.visible = false;
    this.removeCar();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'palm-coral-arch-drop' });
  }

  private finish(win: boolean) {
    this.active = false; this.drop = null; this.crate.count = 0; this.landedT = -1;
    this.liveGroup.visible = false;
    this.removeCar();
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'palm-coral-arch-drop' });
    this.game.hud.toast(win ? 'RISE MASTERED' : 'SHIFT OVER', win ? `+${PAY.job} dollars` : `${this.cleans}/${NEED} clean drops`);
    this.setHud('');
  }

  private callDrop() {
    if (!this.active || this.drop) return;
    this.crate.count = 1;
    if (this.rising) {
      this.drop = { t: 0, clean: true };
      this.game.hud.toast('ON THE RISE', 'Gate rising - clean drop!');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _v.set(CX, 2, CZ) });
    } else {
      this.drop = { t: 0, clean: false };
      this.elapsed += 10;
      this.game.wanted.addHeat(30);
      this.game.hud.toast('CALM DROP', 'Gate settled - 10 seconds lost, heat rising');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, 2, CZ) });
    }
  }

  private landDrop() {
    const d = this.drop; if (!d) return;
    this.drop = null; this.landedT = 0;
    if (!d.clean) return;
    this.cleans++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rise drop' });
    if (this.game.wanted.heat > 0) this.game.wanted.addHeat(-25);
    this.game.hud.toast(`CLEAN DROP ${this.cleans}/${NEED}`, `+${PAY.petty} dollars - heat -25`);
    if (this.cleans >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'rise drop mastered' });
      this.finish(true);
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
    this.liveGroup.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.gateT += d;
      const phase = this.gateT % GATE_CYCLE;
      this.rising = phase < GATE_RISE;
      let k: number;
      if (this.rising) k = phase / GATE_RISE;
      else { const s = (phase - GATE_RISE) / (GATE_CYCLE - GATE_RISE); k = 1 - s * s * (3 - 2 * s); }
      const eased = k * k * (3 - 2 * k);
      if (this.gate) this.gate.position.y = 1.35 + eased * GATE_MAX;
      this.lampMat.emissive.setHex(this.rising ? 0x3cdc5a : 0xff7a59);
      this.lampMat.emissiveIntensity = this.rising ? 2.2 + Math.sin(this.game.time * 12) * 0.8 : 0.8 + Math.sin(this.game.time * 2) * 0.2;
      this.ring.setColor(this.rising ? 0x3cdc5a : 0xff7a59);
    }
    if (this.landedT >= 0) {
      this.landedT += d;
      if (this.landedT > 1.2) { this.landedT = -1; this.crate.count = 0; }
    }
    if (this.drop) {
      const dr = this.drop;
      dr.t += d / FALL_T;
      const k = Math.min(1, dr.t);
      _m.makeTranslation(CX, 4.4 + (0.5 - 4.4) * k * k, CZ + 0.85);
      this.crate.setMatrixAt(0, _m);
      this.crate.instanceMatrix.needsUpdate = true;
      if (k >= 1) this.landDrop();
    }
    if (this.active && dx * dx + dz * dz < 14400 && this.spotter) this.spotter.update(d);
    const p = this.game.player?.position;
    const atArch = p && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active) {
      this.game.frameBlips.push(this.blip);
      if (atArch) (this.game as any).interact?.offer({
        id: 'palm-coral-arch-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start rise drop - ${PAY.petty} dollars, 6 clean pays ${PAY.job}`, act: () => this.startRun(false),
      });
      this.setHud('');
      return;
    }
    this.elapsed += d;
    const left = Math.max(0, RUN_T - this.elapsed);
    if (left <= 0) { this.finish(false); return; }
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(left / 60), ss = Math.floor(left % 60);
    this.setHud(`RISE DROP ${this.cleans}/${NEED} - ${mm}:${ss < 10 ? '0' : ''}${ss} - ${this.rising ? 'GATE RISING - DROP!' : 'CALM - WAIT FOR THE RISE'}`);
    if (atArch) (this.game as any).interact?.offer({
      id: 'palm-coral-arch-drop', x: CX, y: 1, z: CZ, r: 6, priority: 4,
      label: this.drop ? 'Crate falling...' : this.rising ? 'DROP ON THE RISE!' : 'DROP - CALM (-10 s)',
      act: () => this.callDrop(),
    });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cleans: this.cleans, need: NEED, rising: this.rising, remaining: this.active ? Math.max(0, RUN_T - this.elapsed) : 0 };
  }

  dispose() {
    this.disposed = true; this.active = false; this.drop = null;
    this.setHud('');
    this.removeCar();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    for (const h of this.crate.handles) h.remove();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).palmCoralArchDrop;
  }
}
