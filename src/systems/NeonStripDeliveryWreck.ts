import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 176, CZ = -287; // pavement east of street x = 164, flat ground y 0
const NEAR = 300;
const RUN_S = 150;
const CRATES = 8;
const NEED = 6;
const KERB_X = 173.6; // west of this is the street: a crate there raises heat
const POT = [0, 14, 31, 51, 74, 96, 120]; // pot after 1..6 kept crates; 6 banked = PAY.job
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class NeonStripDeliveryWreck implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private dressing = new THREE.Group();
  private crates = inst.batch('box', CRATES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9), color: 0xb07a3a });
  private wreckGeo: THREE.BufferGeometry;
  private lampMat: THREE.MeshStandardMaterial;
  private lampGeo: THREE.BoxGeometry;
  private lampHead: THREE.Mesh;
  private van: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 9 };
  private ring: ReturnType<typeof inst.add> | null = null;
  private disposed = false;
  private live = false;
  private left = 0;
  private kept = 0;
  private tipAcc = 0;
  private tipT = 0; // seconds a dropped crate stays on the lane
  private swayT = 0;
  private lastKeptShown = -1;

  constructor(private game: Game) {
    (game as any).neonStripDeliveryWreck = this;
    this.group.name = 'neon-strip-delivery-wreck';
    this.dressing.name = 'neon-strip-wreck-dressing';
    game.gfx.scene.add(this.group);
    this.group.add(this.dressing);
    // One merged wreck shape: dark front, pink/cyan trim, warm door, tipped van body, crate rail.
    const parts = [
      part(0x1c1f26, 1.0, 3.2, 10, 174.3, 1.6, CZ),
      part(0x111318, 1.2, 0.25, 10.5, 174.5, 0.12, CZ),
      part(0xff2d78, 0.12, 0.35, 10, 173.78, 2.9, CZ),
      part(0x35e0ff, 0.12, 0.5, 10, 173.78, 1.0, CZ),
      part(0xfff2cc, 0.16, 2.0, 1.6, 173.78, 1.0, CZ - 1.5),
      part(0xff7722, 0.12, 0.6, 3.0, 173.78, 2.2, CZ - 2.0),
      part(0x2a2e38, 6.0, 2.2, 3.2, 178.2, 1.4, CZ, 0, 0, 0.5),
      part(0xff2d78, 6.1, 0.22, 3.4, 177.65, 2.41, CZ, 0, 0, 0.5),
      part(0x8a8f96, 0.25, 0.25, 9, 176.8, 1.05, CZ),
      part(0x8a8f96, 0.25, 1.05, 0.25, 176.8, 0.52, CZ - 4.5),
      part(0x8a8f96, 0.25, 1.05, 0.25, 176.8, 0.52, CZ - 1.5),
      part(0x8a8f96, 0.25, 1.05, 0.25, 176.8, 0.52, CZ + 1.5),
      part(0x8a8f96, 0.25, 1.05, 0.25, 176.8, 0.52, CZ + 4.5),
    ];
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.wreckGeo = merged ?? new THREE.BoxGeometry(1, 1, 1);
    const wreck = new THREE.Mesh(this.wreckGeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    wreck.castShadow = false;
    wreck.receiveShadow = true;
    wreck.matrixAutoUpdate = false;
    wreck.updateMatrix();
    this.dressing.add(wreck);
    this.lampMat = mats.unique({ color: 0x222222, emissive: 0xff2d78, emissiveIntensity: 0.35 });
    this.lampGeo = new THREE.BoxGeometry(0.7, 0.28, 0.4);
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(177.2, 2.6, CZ + 4.8);
    this.lampHead.rotation.y = -0.6;
    this.dressing.add(this.lampHead);
    props.add(this.dressing, 'floodlight', { x: CX + 3, z: CZ + 6, rotY: -0.7, color: 0xfff2cc });
    props.add(this.dressing, 'cones', { x: CX + 2, z: CZ - 6.5, rotY: 1.1, color: 0xff5522 });
    props.add(this.dressing, 'lamp', { x: CX + 3, z: CZ + 5, rotY: 0.4, color: 0xfff2cc });
    // At rest only the WRECK sign and one ring: the sign stays, the dressing waits for a run.
    props.add(this.group, 'neon', { x: 173.8, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'WRECK', color: 0xff2d78 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff2d78, owner: this.group });
    this.dressing.visible = false;
    this.hideCrates();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.endRun(false, 'WRECK LOST', 'The van rolled on without you'); });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon strip wreck')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to risk the wreck`);
      return;
    }
    this.live = true;
    this.left = RUN_S;
    this.kept = 0;
    this.tipAcc = 0;
    this.tipT = 0;
    this.dressing.visible = true;
    this.van = this.game.spawnVehicle('delivery', new THREE.Vector3(179, 1.0, CZ), Math.PI / 2, 0x2a6fd8);
    this.van.input.handbrake = true;
    this.lastKeptShown = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-delivery-wreck', text: 'Keep crates, bank before the van tips' });
    this.game.bus.emit('toast', { big: 'WRECK RUNNING', small: 'Keep a crate to raise the pot - bank before it tips' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, '', ''); }

  private pot() { return POT[Math.min(this.kept, NEED)]; }

  private clearVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
  }

  private endRun(paid: boolean, big: string, small: string) {
    if (!this.live && !paid) return;
    this.live = false;
    this.clearVan();
    this.dressing.visible = false;
    this.hideCrates();
    this.setHud('');
    if (big) this.game.hud.toast(big, small);
  }

  private bank() {
    if (!this.live || this.kept <= 0) return;
    const amount = this.pot();
    this.game.bus.emit('cash', { amount, reason: 'neon strip risk load' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-delivery-wreck' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.live = false;
    this.clearVan();
    this.dressing.visible = false;
    this.hideCrates();
    this.setHud('');
    this.game.hud.toast(this.kept >= NEED ? 'FULL LOAD BANKED' : 'POT BANKED', `+${amount} dollars - ${this.kept} crate${this.kept === 1 ? '' : 's'}`);
  }

  private keepCrate() {
    if (!this.live || this.kept >= NEED) return;
    this.kept++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    const p = this.game.player.position;
    if (p.x < KERB_X) {
      this.game.wanted.addHeat(15);
      this.game.hud.toast('CRATE ON THE LANE', 'Heat rises - keep the load on the pavement');
    }
    if (this.kept >= NEED) this.game.bus.emit('toast', { big: 'FULL LOAD', small: `Bank now for ${PAY.job} dollars before it tips` });
  }

  private tip() {
    this.tipT = 4;
    if (this.kept > 0) {
      this.kept = 0;
      this.game.wanted.addHeat(30);
      this.game.hud.toast('VAN TIPPED', 'Pot lost - a crate rolled into the lane');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('toast', { big: 'VAN ROCKED', small: 'Keep a crate and bank before the next tip' });
    }
  }

  private hideCrates() {
    for (let i = 0; i < CRATES; i++) {
      _m.makeTranslation(0, -50, 0);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.setHex(i % 3 === 0 ? 0x2f8f5b : i % 3 === 1 ? 0xb07a3a : 0x3a7bd8));
    }
    this.crates.instanceMatrix.needsUpdate = true;
    this.crates.instanceColor!.needsUpdate = true;
    this.lastKeptShown = -1;
  }

  private refreshCrates() {
    if (this.lastKeptShown !== this.kept) {
      for (let i = 0; i < CRATES; i++) {
        this.crates.setColorAt(i, _c.setHex(i % 3 === 0 ? 0x2f8f5b : i % 3 === 1 ? 0xb07a3a : 0x3a7bd8));
      }
      this.crates.instanceColor!.needsUpdate = true;
      this.lastKeptShown = this.kept;
    }
    for (let i = 0; i < CRATES; i++) {
      if (this.tipT > 0 && i === 0) { // the dropped crate on the lane
        _e.set(0.3, i, 0.15);
        _q.setFromEuler(_e);
        _m.compose(_v.set(170.5, 0.45, CZ - 1), _q, _s);
      } else if (i < this.kept) { // kept crates climb the rail stack
        const row = Math.floor(i / 3);
        _e.set(0.12 * i, i * 0.5, 0.08);
        _q.setFromEuler(_e);
        _m.compose(_v.set(177.0, 1.55 + row * 0.95, CZ + (i % 3 - 1) * 1.05), _q, _s);
      } else { // loose crates sway on the ground, leaning harder as the load grows
        const lean = 0.06 + this.kept * 0.05;
        const sway = Math.sin(this.swayT * 1.4 + i * 1.3) * 0.18 * (1 + this.kept * 0.2);
        _e.set(lean + Math.sin(this.swayT + i) * 0.04, i * 0.6, 0.08);
        _q.setFromEuler(_e);
        _m.compose(_v.set(175.6 + sway, 0.45, CZ - 3 + (i % 4) * 1.5 + Math.floor(i / 4) * 1.4), _q, _s);
      }
      this.crates.setMatrixAt(i, _m);
    }
    this.crates.instanceMatrix.needsUpdate = true;
  }

  private tick(d: number) {
    this.left -= d;
    if (this.left <= 0) {
      if (this.kept >= NEED) this.bank();
      else this.endRun(false, 'TIME UP', this.kept > 0 ? 'The pot went with the van' : 'No crates kept');
      return;
    }
    this.swayT += d;
    this.tipAcc += d;
    if (this.tipAcc >= 1) {
      this.tipAcc = 0;
      if (Math.random() < 0.02 + this.kept * 0.04) this.tip();
    }
    if (this.tipT > 0) this.tipT -= d;
    // Pin the real van and lean it with the load; never touch a car the player drives.
    const v = this.van;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try {
        const lean = 0.1 + this.kept * 0.09;
        _e.set(0, Math.PI / 2, lean);
        _q.setFromEuler(_e);
        v.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* physics may already be settling */ }
    }
    this.refreshCrates();
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.lampMat.emissiveIntensity = this.live ? 1.3 + Math.sin(this.swayT * 6) * 0.8 + this.kept * 0.15 : 0.35;
    if (!this.live) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-wreck-start', x: CX, y: 1, z: CZ, r: 7, priority: 5,
          label: `Risk a wreck - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.frameBlips();
    this.tick(d);
    if (!this.live) return; // tick may have ended the run
    this.setHud(`CRATES ${this.kept}/${NEED}  POT ${this.pot()} dollars  TIP ${Math.round(10 + this.kept * 13)}%  ${Math.ceil(this.left)}s`);
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - 175.5) ** 2 + (p.z - (CZ - 1.5)) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'neon-strip-wreck-keep', x: 175.5, y: 1, z: CZ - 1.5, r: 5, priority: 5,
        label: this.kept >= NEED ? `Full load - bank at the lamp` : `Keep a crate - pot ${this.pot()} dollars, next +${POT[this.kept + 1] - this.pot()} dollars`,
        act: () => this.keepCrate(),
      });
    }
    if (this.kept > 0 && (p.x - 177.2) ** 2 + (p.z - (CZ + 4.8)) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'neon-strip-wreck-bank', x: 177.2, y: 1, z: CZ + 4.8, r: 4, priority: 6,
        label: `Bank ${this.pot()} dollars`,
        act: () => this.bank(),
      });
    }
  }

  private frameBlips() { this.game.frameBlips.push(this.blip); }

  debug() { return { active: this.live, visible: this.group.visible, kept: this.kept, pot: this.pot(), left: Math.max(0, Math.ceil(this.left)) }; }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearVan();
    this.crates.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.wreckGeo.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).neonStripDeliveryWreck;
  }
}
