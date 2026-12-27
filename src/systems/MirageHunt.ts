import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1442, CZ = -922, GY = 31.3;
const NEAR = 300;
const RUN_S = 240;
const DIG_HOLD = 3;
const STABLE_S = 3;
const DIG_R = 5.5;
const MIRAGE_D = 4.5;
const OPEN_H = 10, CLOSE_H = 17;

interface Oasis { x: number; z: number; dug: boolean; }
interface DigTarget { kind: 'oasis' | 'mirage'; index: number; x: number; z: number; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const OASIS_OFF: ReadonlyArray<readonly [number, number]> = [[-24, -19], [21, -23], [-25, 21], [24, 19]];
const NAMES = ['Salt Flats', 'Palm Hollow', 'Dune Eye', 'Cracked Pan'];

export class MirageHunt implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private left = 0;
  private dugCount = 0;
  private mirageDig = 0;
  private oases: Oasis[] = [];
  private rings!: InstBatch;
  private water: InstHandle[] = [];
  private mirageRing!: InstHandle;
  private mirageMesh!: THREE.Mesh;
  private mirageMat = mats.uniqueBasic({ color: 0x7fd8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
  private mirageX = CX; private mirageZ = CZ;
  private mirageStable = 0; private mirageLastX = CX; private mirageLastZ = CZ;
  private miragePulse = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 9 };
  private vendor: CharacterModel | null = null;
  private vendorObj: THREE.Object3D | null = null;
  private vendorT = 0;

  constructor(private game: Game) {
    (game as any).mirageHunt = this;
    this.group.name = 'mirage-hunt';
    game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4), color: 0x5ee0ff });
    this.build();
    this.mirageRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3.4, color: 0xaef1ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.vendor = new CharacterModel(MODELS.man);
      this.vendor.applyLook(randomLook('worker', true, () => 0.31));
      this.vendor.object.position.set(CX - 9.2, GY, CZ + 6.4);
      this.vendor.object.rotation.y = Math.PI * 0.85;
      this.vendor.whenReady.then(() => this.vendor?.play('idle', 0)).catch(() => {});
      this.vendorObj = this.vendor.object;
      this.group.add(this.vendor.object);
    } catch { this.vendor = null; this.vendorObj = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    if (!this.rings) this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4), color: 0x5ee0ff });
    const sand = new THREE.Mesh(new THREE.CircleGeometry(52, 40).rotateX(-Math.PI / 2), mats.std({ color: 0xc2a06b, roughness: 1 }));
    sand.position.set(CX, GY - 0.04, CZ); sand.receiveShadow = true; sand.matrixAutoUpdate = false; sand.updateMatrix();
    this.group.add(sand);
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const a = i * 2.399, r = 34 + (i % 5) * 4.2;
      const g = new THREE.BoxGeometry(1.4 + (i % 3) * 0.7, 0.7 + (i % 2) * 0.35, 1.1).toNonIndexed();
      g.rotateY(a); g.translate(CX + Math.cos(a) * r, GY + 0.25, CZ + Math.sin(a) * r * 0.82);
      parts.push(g);
    }
    for (let i = 0; i < 8; i++) {
      const a = 1.1 + i * 0.9, r = 12 + (i % 4) * 6;
      const g = new THREE.CylinderGeometry(0.25, 0.4, 0.8, 6).toNonIndexed();
      g.translate(CX + Math.cos(a) * r, GY + 0.4, CZ + Math.sin(a) * r);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const rocks = new THREE.Mesh(geo, mats.std({ color: 0x9a7f55, roughness: 1 }));
      rocks.castShadow = false; rocks.receiveShadow = true; rocks.matrixAutoUpdate = false; rocks.updateMatrix();
      this.group.add(rocks);
    }
    props.add(this.group, 'stall', { x: CX - 10, y: GY, z: CZ + 8, rotY: Math.PI * 0.82, text: 'MIRAGE HUNT', color: 0x2fb3d8 });
    props.add(this.group, 'lamp', { x: CX + 13, y: GY, z: CZ - 6, rotY: -0.4, color: 0xf0b01c });
    props.add(this.group, 'floodlight', { x: CX + 8, y: GY, z: CZ + 15, rotY: -2.2, color: 0xf0b01c });
    props.add(this.group, 'crates', { x: CX - 13.5, y: GY, z: CZ + 5.5, rotY: 0.35, color: 0x9a7f55 });
    props.add(this.group, 'barrels', { x: CX + 12, y: GY, z: CZ + 12, rotY: 0.2, color: 0x2fb3d8 });
    this.mirageMesh = new THREE.Mesh(new THREE.CircleGeometry(2.6, 28).rotateX(-Math.PI / 2), this.mirageMat);
    this.mirageMesh.position.set(CX, GY + 0.12, CZ); this.mirageMesh.renderOrder = 2;
    this.group.add(this.mirageMesh);
    for (let i = 0; i < 4; i++) {
      const o = { x: CX + OASIS_OFF[i][0], z: CZ + OASIS_OFF[i][1], dug: false };
      this.oases.push(o);
      this.water.push(inst.add('disc', { x: o.x, y: GY + 0.08, z: o.z, scale: 2.6, color: 0x2fa8d8, owner: this.group }));
    }
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.oases[i].x, GY + 0.06, this.oases[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x5ee0ff));
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.left = RUN_S; this.dugCount = 0; this.mirageDig = 0;
    for (const o of this.oases) o.dug = false;
    this.mirageX = CX; this.mirageZ = CZ; this.mirageStable = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'mirage-hunt', text: 'Dig the pools that stay put' });
    this.game.hud.toast('MIRAGE HUNT', `Dig 4 real oases in ${RUN_S / 60} minutes`);
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.left = 0; this.setHud('');
  }

  busy() { return this.running; }

  private tryStart() {
    if (!this.open()) { this.game.hud.toast('MIRAGE HUNT CLOSED', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'mirage hunt entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.start();
  }

  private endRun(won: boolean) {
    const noMirage = this.mirageDig === 0;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all 4 oases' });
      this.game.hud.toast('ALL 4 OASES', `+${PAY.job} dollars`);
      if (noMirage) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'mirage untouched' });
        this.game.hud.toast('NO MIRAGE DIGS', `+${PAY.score} dollars - the water lied, you did not`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'mirage-hunt' });
    } else {
      this.game.hud.toast('TIME UP', `${this.dugCount}/4 oases dug`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirage-hunt' });
    }
    this.stop();
  }

  private dig(t: DigTarget) {
    if (!this.running) return;
    if (t.kind === 'mirage') {
      this.mirageDig++;
      takeUpTo(this.game, PAY.petty, 'mirage dig');
      this.game.hud.toast('IT WAS A MIRAGE', `The water moved. -${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position });
      return;
    }
    const o = this.oases[t.index];
    if (!o || o.dug) return;
    o.dug = true; this.dugCount++;
    this.water[t.index].setColor(0x8dffc0);
    this.rings.setColorAt(t.index, _c.setHex(0x8dffc0));
    this.rings.instanceColor.needsUpdate = true;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `oasis ${NAMES[t.index]}` });
    this.game.hud.toast(`REAL OASIS - ${NAMES[t.index]}`, `+${PAY.petty} dollars  ${this.dugCount}/4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
    if (this.dugCount >= 4) this.endRun(true);
  }

  private stepMirage(dt: number) {
    const p = this.game.player.position;
    const tx = p.x + Math.sin(this.game.player.facing) * MIRAGE_D;
    const tz = p.z + Math.cos(this.game.player.facing) * MIRAGE_D;
    const dx = tx - CX, dz = tz - CZ, len = Math.hypot(dx, dz);
    let gx = tx, gz = tz;
    if (len > 48) { gx = CX + dx / len * 48; gz = CZ + dz / len * 48; }
    const k = 1 - Math.exp(-dt * 3.2);
    this.mirageX += (gx - this.mirageX) * k;
    this.mirageZ += (gz - this.mirageZ) * k;
    const moved = Math.hypot(this.mirageX - this.mirageLastX, this.mirageZ - this.mirageLastZ);
    this.mirageStable = moved > 0.06 ? 0 : this.mirageStable + dt;
    this.mirageLastX = this.mirageX; this.mirageLastZ = this.mirageZ;
    this.miragePulse += dt;
    this.mirageMat.opacity = 0.42 + Math.sin(this.miragePulse * 2.4) * 0.14;
    this.mirageMesh.position.set(this.mirageX, GY + 0.12, this.mirageZ);
    this.mirageRing.set(this.mirageX, GY + 0.06, this.mirageZ, 3.4 * (1 + Math.sin(this.miragePulse * 2.4) * 0.04));
    this.mirageRing.setVisible(this.running || this.open());
    this.mirageMesh.visible = this.running || this.open();
  }

  private offers() {
    const interact = (this.game as any).interact;
    if (!interact) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!this.running) {
      const d2 = (p.x - (CX - 10)) ** 2 + (p.z - (CZ + 8)) ** 2;
      if (d2 < 36) interact.offer({ id: 'mirage-hunt-entry', x: CX - 10, y: GY + 1, z: CZ + 8, r: 5, priority: 4, hold: 1,
        label: this.open() ? `Hunt mirages - ${PAY.petty} dollars entry` : 'Mirage Hunt closed', act: () => this.tryStart() });
      return;
    }
    let best: DigTarget | null = null; let bestD = DIG_R;
    for (let i = 0; i < 4; i++) {
      const o = this.oases[i]; if (o.dug) continue;
      const d = Math.hypot(p.x - o.x, p.z - o.z);
      if (d < bestD) { bestD = d; best = { kind: 'oasis', index: i, x: o.x, z: o.z }; }
    }
    if (this.mirageStable >= STABLE_S) {
      const d = Math.hypot(p.x - this.mirageX, p.z - this.mirageZ);
      if (d < bestD) best = { kind: 'mirage', index: -1, x: this.mirageX, z: this.mirageZ };
    }
    if (best) {
      const target = best;
      interact.offer({ id: `mirage-hunt-dig-${target.kind}-${target.index}`, x: target.x, y: GY + 1, z: target.z, r: DIG_R, priority: 7, hold: DIG_HOLD,
        label: `Hold to dig pool ${this.dugCount}/4`, act: () => this.dig(target) });
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.running) this.game.frameBlips.push(this.blip);
    this.stepMirage(Math.min(dt, 0.05));
    if (this.vendor && this.vendorObj) {
      this.vendorT += dt;
      if (this.vendorT > 0.5) { this.vendorT = 0; if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) this.vendor.update(0.5); }
    }
    if (this.running) {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      const s = `${this.dugCount}/4 oases - ${Math.ceil(this.left)}s left - dig what stays put`;
      if (s !== this.lastHud) this.setHud(s);
      this.offers();
    } else {
      this.setHud('');
      if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 40) this.offers();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), dug: this.dugCount, mirageDig: this.mirageDig, left: Math.round(Math.max(0, this.left)), mirageStable: Math.round(this.mirageStable * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    if (this.vendorObj) this.group.remove(this.vendorObj);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m as any).isInstancedMesh) m.geometry.dispose(); });
    this.mirageMat.dispose();
    this.rings.dispose();
    for (const h of this.water) h.remove();
    this.mirageRing.remove();
    this.hud?.remove();
    delete (this.game as any).mirageHunt;
  }
}
