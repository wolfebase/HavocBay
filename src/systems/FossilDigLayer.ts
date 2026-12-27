// clearing: 24
/**
 * S2651 - Fossil Dig Layer: deeper is richer, deeper is riskier.
 * Flat forest plot at (-1380, -1990), ground y 58.5, open 09:00-17:00.
 * Entry PAY.petty, 4 minutes: hold E digs the current layer, A/D moves
 * between the 4 layers. Each layer holds one fossil and digging deeper
 * costs more stability; the walls shake harder the deeper you go. 4
 * fossils pays PAY.job, 4 with no cave-in pays PAY.score. A cave-in
 * costs PAY.petty and resets you to layer 1. Climbing out banks what
 * you found; partial digs pay per fossil.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHintCap } from '../ui/KeyHint';

const CX = -1380, CZ = -1990, GY_FALLBACK = 58.5, NEAR = 300, RUN_TIME = 240;
const DIG_HOLD = [1.5, 2.2, 3.0, 3.8];
const LAYER_VALUE = [25, 40, 60, 90];
const LAYER_COLOR = [0x7a5230, 0xb08a5a, 0x8a8f96, 0xd9a13c];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

export class FossilDigLayer implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private pit = new THREE.Group();
  private layers!: InstBatch;
  private ring!: InstHandle;
  private fossil!: THREE.Group;
  private warnMat = mats.uniqueBasic({ color: 0x3cdc5a });
  private fossilMat: THREE.Material | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private gy = GY_FALLBACK;
  private disposed = false;
  private running = false;
  private layer = 0; // 0..3, layer 1 is the surface
  private dug = [false, false, false, false];
  private fossils = 0;
  private caveIn = false;
  private stability = 100;
  private shakeAmp = 0;
  private runLeft = RUN_TIME;
  private tickAcc = 0;
  private moveCd = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#d9a13c', size: 9 };

  constructor(private game: Game) {
    (game as any).fossilDigLayer = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.group.name = 'fossil-dig-layer';
    this.group.position.set(CX, this.gy, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildFossil();
    this.layers = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(5, 0.7, 4) });
    this.paintLayers();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 4.2, color: 0xd9a13c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'fossil-dig-layer', name: 'FOSSIL LAYERS', glyph: 'F', bg: '#8a5a2a',
        rows: () => [
          { t: 'Fossil Dig Layer', s: this.running ? `Layer ${this.layer + 1}/4 - ${this.fossils}/4 fossils - walls ${Math.ceil(this.stability)}` : this.open() ? `Open 09:00-17:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#d9a13c' },
          { t: 'Start a dig', s: `4 fossils pays ${PAY.job} dollars, clean pays ${PAY.score} dollars`, act: () => this.start() },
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
    box(earth, 0, -0.05, 0, 30, 0.1, 30); // level pad over the forest floor
    for (let i = 0; i < 6; i++) box(wood, 6 + i * 1.1, 0.06, 6, 1.0, 0.12, 2.2); // walkway to the tent
    // dig pit: floor, four walls, stepped ledges and a rim
    box(earth, 0, -3.95, 0, 6.2, 0.3, 5.2);
    box(earth, 0, -1.95, -2.6, 6.2, 3.9, 0.5);
    box(earth, 0, -1.95, 2.6, 6.2, 3.9, 0.5);
    box(earth, -3.1, -1.95, 0, 0.5, 3.9, 5.2);
    box(earth, 3.1, -1.95, 0, 0.5, 3.9, 5.2);
    for (let i = 0; i < 4; i++) box(earth, -2.4, -3.2 + i * 0.85, 0, 1.1, 0.18, 5.0); // ledges, one per layer
    box(wood, -3.6, 0.12, 0, 0.4, 0.24, 6.4); box(wood, 3.6, 0.12, 0, 0.4, 0.24, 6.4);
    box(wood, 0, 0.12, -3.1, 7.6, 0.24, 0.4); box(wood, 0, 0.12, 3.1, 7.6, 0.24, 0.4);
    for (const sx of [-2.2, 0, 2.2]) for (const sz of [-2.2, 2.2]) box(wood, sx, -1.9, sz, 0.25, 3.8, 0.25); // shoring
    for (let i = 0; i < 5; i++) box(wood, 2.6, -3.4 + i * 0.8, 0, 0.3, 0.12, 1.6); // ladder rungs
    box(wood, -4.4, 1.1, 0, 0.18, 2.2, 0.18); // warning beacon pole
    const mk = (arr: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D) => {
      const geo = mergeGeometries(arr, false);
      arr.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      parent.add(mesh);
    };
    mk(earth, mats.std({ color: 0x7a5c3a, roughness: 0.95 }), this.pit);
    mk(wood, mats.look('wood'), this.pit);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.warnMat);
    beacon.position.set(-4.4, 2.4, 0); beacon.castShadow = false;
    this.geos.push(beacon.geometry);
    this.pit.add(beacon);
    this.group.add(this.pit);
    props.add(this.group, 'tent', { x: 10, z: 10, rotY: -0.4 });
    props.add(this.group, 'stall', { x: -12, z: 10, rotY: 0.35, text: 'FOSSIL\nDIG', color: 0xd9a13c });
    props.add(this.group, 'lamp', { x: -10, z: -11 });
    props.add(this.group, 'floodlight', { x: -12, z: 12, rotY: 0.6 });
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
    box(0, 0.3, 0, 2.6, 0.35, 0.4);
    for (let i = 0; i < 4; i++) box(-0.9 + i * 0.6, 0.55, 0, 0.18, 0.5, 0.18);
    box(-1.5, 0.25, 0, 0.7, 0.3, 0.3, 0.5);
    box(1.5, 0.2, 0, 0.6, 0.25, 0.25, -0.4);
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
      this.layers.setColorAt(i, _c.setHex(this.dug[i] ? 0x3cdc5a : i === this.layer ? 0xffd23f : LAYER_COLOR[i]));
    }
    this.fossil.visible = this.fossils >= 4;
  }

  private placePlayer() {
    this.game.player.position.set(CX, this.gy - this.layer * 0.85, CZ);
    this.game.player.facing = Math.PI;
    try { this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: _pos.set(CX, this.gy + 1, CZ) });
  }

  start() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'fossil dig entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true;
    this.layer = 0; this.dug = [false, false, false, false]; this.fossils = 0; this.caveIn = false;
    this.stability = 100; this.shakeAmp = 0; this.runLeft = RUN_TIME; this.tickAcc = 0; this.moveCd = 0;
    this.paintLayers();
    this.game.player.frozen = true;
    this.placePlayer();
    this.game.bus.emit('mission', { kind: 'start', id: 'fossil-dig-layer', text: 'Dig deep - climb out before it falls' });
    this.game.hud.toast('FOSSIL DIG', `${keyHintCap('E', true)} to dig - A/D moves between layers`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.shakeAmp = 0; this.pit.position.set(0, 0, 0); this.pit.rotation.set(0, 0, 0);
    this.setHud('');
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.game.player.position.set(CX + 10, this.gy, CZ + 10);
  }

  private dig() {
    if (!this.running || this.dug[this.layer]) return;
    this.dug[this.layer] = true;
    this.fossils++;
    this.stability = Math.max(0, this.stability - 8 - this.layer * 4);
    this.paintLayers();
    this.setHud(`LAYER ${this.layer + 1}/4 - ${this.fossils}/4 fossils - walls ${Math.ceil(this.stability)} - ${this.runLeft}s`);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fossil-dig-layer', text: `Fossil from layer ${this.layer + 1}` });
    this.game.hud.toast(`FOSSIL ${this.fossils}/4`, this.fossils >= 4 ? 'Full set - climb out for the clean bonus!' : `Layer ${this.layer + 1} value ${LAYER_VALUE[this.layer]} dollars - deeper pays more`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
    if (this.stability <= 0) this.caveInNow();
  }

  private moveLayer(dir: number) {
    const next = this.layer + dir;
    if (next < 0 || next > 3) return;
    this.layer = next;
    if (dir > 0) this.stability = Math.max(0, this.stability - 3);
    this.placePlayer();
    this.paintLayers();
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
    if (this.stability <= 0) this.caveInNow();
  }

  private payoutFor(): number {
    if (this.fossils >= 4) return this.caveIn ? PAY.job : PAY.score;
    let sum = 0;
    for (let i = 0; i < 4; i++) if (this.dug[i]) sum += LAYER_VALUE[i];
    return sum;
  }

  private climbOut() {
    if (!this.running) return;
    const amount = this.payoutFor();
    if (amount > 0) {
      this.game.bus.emit('cash', { amount, reason: this.fossils >= 4 ? 'fossil dig, full set' : 'fossil dig, partial' });
      this.game.hud.toast(this.fossils >= 4 ? 'FOSSIL SET SOLD' : 'OUT OF THE PIT', `+${amount} dollars - ${this.fossils}/4 fossils${this.caveIn ? ' (cave-in spoiled the clean bonus)' : ''}`);
    } else this.game.hud.toast('OUT OF THE PIT', 'No fossils - entry lost');
    this.game.bus.emit('mission', { kind: amount > 0 ? 'pass' : 'fail', id: 'fossil-dig-layer' });
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.55);
    this.stop();
  }

  private caveInNow() {
    if (!this.running) return;
    const lost = takeUpTo(this.game, PAY.petty, 'pit cave-in');
    this.game.hud.toast('CAVE-IN!', `-${lost} dollars - back to layer 1, fossils buried`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'fossil-dig-layer', text: 'The pit caved in' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
    this.layer = 0; this.dug = [false, false, false, false]; this.fossils = 0; this.caveIn = true;
    this.stability = 100; this.tickAcc = 0; this.moveCd = 0;
    this.placePlayer();
    this.paintLayers();
    this.setHud(`LAYER 1/4 - 0/4 fossils - walls 100 - ${this.runLeft}s`);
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
      this.moveCd -= d;
      const mv = this.game.input.axis('KeyA', 'KeyD') + this.game.input.axis('ArrowLeft', 'ArrowRight');
      if (mv !== 0 && this.moveCd <= 0) { this.moveCd = 0.3; this.moveLayer(mv > 0 ? 1 : -1); if (!this.running) return; }
      // 1 Hz: run clock, stability drain (deeper = faster), shake level, cave-in.
      this.tickAcc += d;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        this.runLeft -= 1;
        this.stability -= 1.2 + this.layer * 2.0 + (this.fossils > 0 ? 0.5 : 0);
        this.shakeAmp = Math.min(1, 0.2 + this.layer * 0.22 + Math.max(0, (45 - this.stability)) / 45);
        this.warnMat.color.setHex(this.stability <= 15 ? 0xff4433 : this.stability <= 35 ? 0xffc833 : 0x3cdc5a);
        if (this.stability <= 0) { this.caveInNow(); return; }
        if (this.runLeft <= 0) {
          const amount = this.payoutFor();
          if (amount > 0) { this.game.bus.emit('cash', { amount, reason: 'fossil dig, time up' }); this.game.hud.toast('TIME UP', `+${amount} dollars - ${this.fossils}/4 fossils`); }
          else this.game.hud.toast('TIME UP', 'The dig team pulled out');
          this.stop(); return;
        }
        this.setHud(`LAYER ${this.layer + 1}/4 - ${this.fossils}/4 fossils - walls ${Math.ceil(this.stability)} - ${this.runLeft}s`);
      }
      // walls shake with the 1 Hz level (deeper and weaker = harder).
      const t = this.game.time;
      this.pit.position.x = Math.sin(t * 31) * 0.06 * this.shakeAmp;
      this.pit.position.z = Math.cos(t * 27) * 0.06 * this.shakeAmp;
      this.pit.rotation.z = Math.sin(t * 29) * 0.008 * this.shakeAmp;
      if (!this.dug[this.layer]) {
        (this.game as any).interact?.offer({
          id: 'fossil-dig-layer-dig', x: CX, y: this.gy - this.layer * 0.85 + 1, z: CZ, r: 5, priority: 6, hold: DIG_HOLD[this.layer],
          label: `Dig layer ${this.layer + 1} - hold - value ${LAYER_VALUE[this.layer]} dollars`,
          act: () => this.dig(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'fossil-dig-layer-climb', x: CX, y: this.gy - this.layer * 0.85 + 1, z: CZ, r: 5, priority: 6, hold: 1.5,
          label: this.fossils >= 4 ? `Climb out - ${this.payoutFor()} dollars` : `Climb out - ${this.payoutFor()} dollars`,
          act: () => this.climbOut(),
        });
      }
    } else {
      this.pit.position.set(0, 0, 0); this.pit.rotation.set(0, 0, 0);
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - (CX + 10)) ** 2 + (p.z - (CZ + 10)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'fossil-dig-layer-start', x: CX + 10, y: this.gy + 1, z: CZ + 10, r: 6, priority: 3,
          label: `Start Fossil Dig - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, layer: this.layer + 1, fossils: this.fossils, stability: Math.ceil(Math.max(0, this.stability)), runLeft: Math.max(0, this.runLeft), caveIn: this.caveIn, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; try { this.game.player.frozen = false; } catch { /* player gone */ } }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.warnMat.dispose(); if (this.fossilMat) this.fossilMat.dispose();
    try { this.layers.dispose(); this.ring.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).fossilDigLayer;
  }
}
