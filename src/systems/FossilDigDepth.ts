// clearing: 24
/**
 * S2599 - Fossil Dig Depth: deeper is richer, and the trench collapses.
 * Flat forest plot at (-1300, -2190), ground y 56.2, open 09:00-17:00.
 * Entry PAY.petty, 5 minutes: hold E digs a layer (deeper holds take
 * longer), the collapse timer drains faster with every layer, hold E
 * climbs out. 4 layers pays PAY.heist plus PAY.score clean; a collapse
 * costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -1300, CZ = -2190, GY = 56.2, NEAR = 300, RUN_TIME = 300;
const COLLAPSE_START = 40;
const LAYER_HOLD = [1.5, 2.2, 2.9, 3.6];
const LAYER_COLOR = [0x7a5230, 0xb08a5a, 0x8a8f96, 0xd9a13c];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

export class FossilDigDepth implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private layers!: InstBatch;
  private trenchRing!: InstHandle;
  private fossil!: THREE.Group;
  private warnMat = mats.uniqueBasic({ color: 0x3cdc5a });
  private fossilMat: THREE.Material | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private layer = 0; // layers dug, 0..4
  private collapseLeft = COLLAPSE_START;
  private runLeft = RUN_TIME;
  private tickAcc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#d9a13c', size: 9 };

  constructor(private game: Game) {
    (game as any).fossilDigDepth = this;
    this.group.name = 'fossil-dig-depth';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildFossil();
    this.layers = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(5, 0.85, 4) });
    this.paintLayers();
    this.trenchRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 4.2, color: 0xd9a13c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'fossil-dig', name: 'FOSSIL DIG', glyph: 'F', bg: '#8a5a2a',
        rows: () => [
          { t: 'Fossil Dig Depth', s: this.running ? `Layer ${this.layer}/4 - collapse ${Math.ceil(this.collapseLeft)}s` : this.open() ? `Open 09:00-17:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#d9a13c' },
          { t: 'Start a dig', s: `4 layers pays ${PAY.heist + PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  private build() {
    const earth: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    // clearing pad + walkway planks
    box(earth, 0, -0.05, 0, 30, 0.1, 30);
    for (let i = 0; i < 6; i++) box(wood, 6 + i * 1.1, 0.06, 6, 1.0, 0.12, 2.2);
    // trench: floor + 4 walls, shoring posts and ladder rungs
    box(earth, 0, -3.95, 0, 6.2, 0.3, 5.2);
    box(earth, 0, -1.95, -2.6, 6.2, 3.9, 0.5);
    box(earth, 0, -1.95, 2.6, 6.2, 3.9, 0.5);
    box(earth, -3.1, -1.95, 0, 0.5, 3.9, 5.2);
    box(earth, 3.1, -1.95, 0, 0.5, 3.9, 5.2);
    for (const sx of [-2.2, 0, 2.2]) for (const sz of [-2.2, 2.2]) box(wood, sx, -1.9, sz, 0.25, 3.8, 0.25);
    for (let i = 0; i < 5; i++) box(wood, 2.6, -3.4 + i * 0.8, 0, 0.3, 0.12, 1.6);
    // warning beacon pole + head (unique material, pulses as collapse nears)
    box(wood, -4.4, 1.1, 0, 0.18, 2.2, 0.18);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.warnMat);
    beacon.position.set(-4.4, 2.4, 0); beacon.castShadow = false;
    this.group.add(beacon);
    const mk = (arr: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(arr, false);
      arr.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(earth, mats.std({ color: 0x7a5c3a, roughness: 0.95 }));
    mk(wood, mats.look('wood'));
    props.add(this.group, 'stall', { x: 12, z: 12, rotY: -0.4, text: 'FOSSIL\nDIG', color: 0xd9a13c });
    props.add(this.group, 'lamp', { x: -10, z: -10 });
    props.add(this.group, 'floodlight', { x: -12, z: 12, rotY: 0.6 });
    props.add(this.group, 'gantry', { x: -2, z: 11, text: 'FOSSIL DIG DEPTH' });
    props.add(this.group, 'crates', { x: -12, z: -12, rotY: 0.4, color: 0xd9a13c });
    props.add(this.group, 'barrels', { x: 12, z: -12, color: 0xd9a13c });
  }

  private buildFossil() {
    this.fossil = new THREE.Group();
    this.fossil.name = 'fossil';
    this.fossil.position.set(0, -3.6, 0);
    const bone = mats.unique({ color: 0xe8d9b0, roughness: 0.5, emissive: 0xd9a13c, emissiveIntensity: 0.55 });
    this.fossilMat = bone;
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z); parts.push(g);
    };
    box(0, 0.3, 0, 2.6, 0.35, 0.4); // spine
    for (let i = 0; i < 4; i++) box(-0.9 + i * 0.6, 0.55, 0, 0.18, 0.5, 0.18);
    box(-1.5, 0.25, 0, 0.7, 0.3, 0.3, 0.5); // skull hint
    box(1.5, 0.2, 0, 0.6, 0.25, 0.25, -0.4); // tail tip
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, bone);
      mesh.castShadow = false;
      this.fossil.add(mesh);
    }
    this.fossil.visible = false;
    this.group.add(this.fossil);
  }

  private paintLayers() {
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(0, -0.45 - i * 0.85, 0);
      this.layers.setMatrixAt(i, _m);
      this.layers.setColorAt(i, _c.setHex(LAYER_COLOR[i]));
      this.layers.handles[i].setVisible(i >= this.layer);
    }
    this.fossil.visible = this.layer >= 4;
  }

  private placePlayer() {
    this.game.player.position.set(CX, GY - this.layer * 0.85, CZ);
    this.game.player.facing = Math.PI;
    try { this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
  }

  start() {
    if (this.running || this.disposed || !this.open()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'fossil dig entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true;
    this.layer = 0; this.collapseLeft = COLLAPSE_START; this.runLeft = RUN_TIME; this.tickAcc = 0;
    this.paintLayers();
    this.game.player.frozen = true;
    this.placePlayer();
    this.game.bus.emit('mission', { kind: 'start', id: 'fossil-dig-depth', text: 'Dig deep - climb out before it falls' });
    this.game.hud.toast('FOSSIL DIG', 'Hold the prompt to dig a layer');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.setHud('');
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.game.player.position.set(CX + 12, GY, CZ + 12);
  }

  private dig() {
    if (!this.running || this.layer >= 4) return;
    this.layer++;
    this.paintLayers();
    this.placePlayer();
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fossil-dig-depth', text: `Layer ${this.layer}/4 dug` });
    this.game.hud.toast(`LAYER ${this.layer}/4`, this.layer >= 4 ? 'Fossil found - climb out!' : `Collapse ${Math.ceil(this.collapseLeft)}s left - deeper drains faster`);
    if (this.layer >= 3) this.game.wanted.addHeat(20);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY, CZ) });
  }

  private climbOut() {
    if (!this.running) return;
    const clean4 = this.layer >= 4;
    const amount = clean4 ? PAY.heist + PAY.score : this.layer >= 3 ? PAY.gig : this.layer === 2 ? PAY.job : PAY.petty;
    this.game.bus.emit('cash', { amount, reason: clean4 ? 'fossil dig, four layers clean' : 'fossil dig' });
    this.game.hud.toast(clean4 ? 'FOSSIL SECURED' : 'OUT OF THE TRENCH', `+${amount} dollars${clean4 ? ' - heist plus clean bonus' : ` - ${this.layer} layer${this.layer === 1 ? '' : 's'}`}`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'fossil-dig-depth' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.stop();
  }

  private collapse() {
    if (!this.running) return;
    const lost = takeUpTo(this.game, PAY.petty, 'trench collapse');
    this.game.hud.toast('TRENCH COLLAPSED!', `-${lost} dollars - fossil buried again`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'fossil-dig-depth', text: 'The trench collapsed' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/failure_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.stop();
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
    if (!near) { if (this.running) this.stop(); this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.running) {
      // 1 Hz timers: collapse drains faster with depth, run clock counts down.
      this.tickAcc += d;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        this.runLeft -= 1;
        this.collapseLeft -= 1 + this.layer * 0.6;
        this.warnMat.color.setHex(this.collapseLeft <= 10 ? 0xff4433 : this.collapseLeft <= 22 ? 0xffc833 : 0x3cdc5a);
        if (this.runLeft <= 0) {
          this.game.bus.emit('mission', { kind: 'fail', id: 'fossil-dig-depth', text: 'Time ran out' });
          this.game.hud.toast('TIME UP', 'The dig team pulled out');
          this.stop(); return;
        }
        if (this.collapseLeft <= 0) { this.collapse(); return; }
        this.setHud(`LAYER ${this.layer}/4 - collapse ${Math.ceil(this.collapseLeft)}s - ${Math.ceil(this.runLeft)}s left`);
      }
      const wantClimb = this.layer >= 4 || (this.layer >= 1 && this.collapseLeft <= 10);
      if (wantClimb) {
        const amount = this.layer >= 4 ? PAY.heist + PAY.score : this.layer >= 3 ? PAY.gig : this.layer === 2 ? PAY.job : PAY.petty;
        (this.game as any).interact?.offer({
          id: 'fossil-dig-climb', x: CX, y: GY - this.layer * 0.85 + 1, z: CZ, r: 5, priority: 6, hold: 2,
          label: this.layer >= 4 ? `Climb out with the fossil - ${amount} dollars` : `Climb out now - ${amount} dollars`,
          act: () => this.climbOut(),
        });
      } else if (this.layer < 4) {
        (this.game as any).interact?.offer({
          id: 'fossil-dig-layer', x: CX, y: GY - this.layer * 0.85 + 1, z: CZ, r: 5, priority: 6, hold: LAYER_HOLD[this.layer],
          label: `Dig layer ${this.layer + 1} - hold`,
          act: () => this.dig(),
        });
      }
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - (CX + 12)) ** 2 + (p.z - (CZ + 12)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'fossil-dig-start', x: CX + 12, y: GY + 1, z: CZ + 12, r: 6, priority: 3,
          label: `Start Fossil Dig - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, layer: this.layer, collapse: Math.ceil(Math.max(0, this.collapseLeft)), runLeft: Math.ceil(Math.max(0, this.runLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; try { this.game.player.frozen = false; } catch { /* player gone */ } }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.warnMat.dispose(); if (this.fossilMat) this.fossilMat.dispose();
    try { this.layers.dispose(); this.trenchRing.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).fossilDigDepth;
  }
}
