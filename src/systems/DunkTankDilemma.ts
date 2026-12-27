import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 24, CZ = 95;
const NEAR = 300;
const ROUND_S = 120, ENTRY = 5, HIGH_AT = 0.68, NEED = 6, HIGH_PAY = 25;
const _c = new THREE.Color();

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}
function cyl(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number, seg = 12) {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class DunkTankDilemma implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private waterMat: THREE.MeshStandardMaterial;
  private lampMat: THREE.MeshStandardMaterial;
  private water: THREE.Mesh | null = null;
  private gaugeMark: THREE.Mesh | null = null;
  private wheel: THREE.Mesh | null = null;
  private figure: THREE.Mesh | null = null;
  private ball: THREE.Mesh | null = null;
  private barker: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ - 3, color: '#ffd23f', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private phase: 'idle' | 'round' = 'idle';
  private left = 0;
  private dunks = 0;
  private waterLevel = 1;
  private lastShownWater = -1;
  private throwT = -1;
  private throwFrom = new THREE.Vector3();
  private throwTo = new THREE.Vector3(CX, 1.4, CZ);
  private throwHigh = false;
  private spinVel = 0;
  private dropT = -1;

  constructor(private game: Game) {
    (game as any).dunkTankDilemma = this;
    this.group.name = 'dunk-tank-dilemma';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'dunk-tank-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ - 3, scale: 1.4, color: 0xffd23f, owner: this.group });
    this.waterMat = mats.unique({ color: 0x1f9fd8, roughness: 0.15, emissive: 0x0a5a8a, emissiveIntensity: 0.6, transparent: true, opacity: 0.88 });
    this.lampMat = mats.unique({ color: 0x332200, emissive: 0xffd23f, emissiveIntensity: 1.4, roughness: 0.5 });
    this.myMats.push(this.waterMat, this.lampMat);
    this.buildSite();
    this.buildBarker();
    this.buildCar();
    this.buildBall();
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ - 1.2, rotY: Math.PI, text: 'DUNK', color: 0x2fd8ff });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'dunktank', name: 'DUNK TANK', glyph: 'D', bg: '#1f7a4d',
        rows: () => [{ t: 'High-Water Dunk', s: this.phase === 'round' ? `${this.dunks}/${NEED} high dunks - gauge ${this.high() ? 'HIGH' : 'LOW'} - ${Math.ceil(this.left)}s` : `${ENTRY} dollars - dunk while the gauge reads HIGH`, act: () => this.startRound() }],
      });
    } catch { /* phone optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private high(): boolean { return this.waterLevel >= HIGH_AT; }
  private waterY(level: number): number { return 0.35 + level * 1.15; }

  private buildSite() {
    const stone = mats.std({ vertexColors: true, roughness: 0.8 });
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 4.2, 0.22, 3.2, CX, 0.11, CZ, 0x6b665c);
    box(parts, 3.6, 1.5, 2.5, CX, 0.97, CZ, 0x8d867a);
    box(parts, 3.6, 0.18, 2.5, CX, 1.82, CZ, 0x4a463e);
    box(parts, 4.0, 0.16, 2.9, CX, 1.95, CZ, 0xc9a227);
    box(parts, 3.2, 0.1, 2.1, CX, 1.76, CZ, 0x23272e);
    box(parts, 0.9, 0.55, 0.7, CX, 2.15, CZ - 0.55, 0x6b4a2a);
    box(parts, 0.12, 0.12, 1.6, CX, 2.55, CZ - 0.55, 0xc9a227);
    box(parts, 0.12, 0.5, 0.12, CX - 0.65, 2.3, CZ - 0.55, 0xc9a227);
    for (let i = 0; i < 5; i++) box(parts, 0.12, 0.12, 0.12, CX - 0.75 + i * 0.37, 2.56, CZ - 0.55, 0xffd23f);
    box(parts, 0.22, 2.3, 0.22, CX - 2.35, 1.15, CZ - 1.1, 0x4a463e);
    box(parts, 0.22, 2.3, 0.22, CX - 1.85, 1.15, CZ - 1.1, 0x4a463e);
    cyl(parts, 0.16, 2.0, CX - 2.1, 1.15, CZ - 1.1, 0xc9a227);
    for (let i = 0; i < 5; i++) box(parts, 0.34, 0.06, 0.06, CX - 2.1, 0.35 + i * 0.42, CZ - 1.28, 0x2f7a4d);
    box(parts, 0.5, 0.34, 0.08, CX - 2.1, 1.72, CZ - 1.28, 0x2f7a4d);
    box(parts, 0.5, 0.34, 0.08, CX - 2.1, 1.3, CZ - 1.28, 0xc9a227);
    box(parts, 0.22, 2.6, 0.22, CX - 2.6, 1.3, CZ - 1.4, 0x3a3d42);
    box(parts, 0.34, 0.34, 0.34, CX - 2.6, 2.68, CZ - 1.4, 0x2f7a4d);
    const geo = merge(parts);
    if (geo) { this.myGeos.push(geo); const mesh = new THREE.Mesh(geo, stone); mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh); }
    const wgeo = new THREE.BoxGeometry(3.0, 1.15, 1.9);
    this.myGeos.push(wgeo);
    this.water = new THREE.Mesh(wgeo, this.waterMat);
    this.water.position.set(CX, this.waterY(1) - 0.575, CZ);
    this.water.castShadow = false;
    this.group.add(this.water);
    const mgeo = new THREE.BoxGeometry(0.3, 0.22, 0.1);
    this.myGeos.push(mgeo);
    this.gaugeMark = new THREE.Mesh(mgeo, stone);
    this.gaugeMark.position.set(CX - 2.1, this.waterY(1), CZ - 1.28);
    this.group.add(this.gaugeMark);
    const lampGeo = new THREE.SphereGeometry(0.2, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 2.6, 2.9, CZ - 1.4);
    this.group.add(lamp);
    const fparts: THREE.BufferGeometry[] = [];
    box(fparts, 0.62, 0.85, 0.34, 0, 1.05, 0, 0x2f7de1);
    box(fparts, 0.2, 0.7, 0.2, -0.42, 1.15, 0, 0x2f7de1);
    box(fparts, 0.2, 0.7, 0.2, 0.42, 1.15, 0, 0x2f7de1);
    box(fparts, 0.24, 0.8, 0.24, -0.15, 0.4, 0, 0x23272e);
    box(fparts, 0.24, 0.8, 0.24, 0.15, 0.4, 0, 0x23272e);
    const fgeo = merge(fparts);
    if (fgeo) { this.myGeos.push(fgeo); this.figure = new THREE.Mesh(fgeo, stone); this.figure.position.set(CX, 2.42, CZ - 0.55); this.group.add(this.figure); }
    const wparts: THREE.BufferGeometry[] = [];
    const wheelParts: THREE.BufferGeometry[] = [];
    const rimGeo = new THREE.TorusGeometry(0.85, 0.12, 8, 20).toNonIndexed();
    { const n = rimGeo.attributes.position.count, arr = new Float32Array(n * 3); _c.set(0xc9a227); for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; } rimGeo.setAttribute('color', new THREE.BufferAttribute(arr, 3)); }
    wheelParts.push(rimGeo);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      box(wheelParts, 0.9, 0.34, 0.16, Math.cos(a) * 0.48, Math.sin(a) * 0.48, 0.01, i % 2 ? 0x2f7a4d : 0xd8322a);
      cyl(wheelParts, 0.14, 0.2, Math.cos(a) * 0.48, Math.sin(a) * 0.48, 0.01, 0xffd23f, 8);
    }
    cyl(wheelParts, 0.2, 0.24, 0, 0, 0.01, 0x8a6d1a, 10);
    const wgeo2 = merge(wheelParts);
    if (wgeo2) {
      this.myGeos.push(wgeo2);
      this.wheel = new THREE.Mesh(wgeo2, stone);
      this.wheel.position.set(CX + 3.4, 2.0, CZ - 0.6);
      this.group.add(this.wheel);
    }
    box(wparts, 0.18, 2.0, 0.18, CX + 3.4, 1.0, CZ - 0.6, 0x4a463e);
    const pgeo = merge(wparts);
    if (pgeo) { this.myGeos.push(pgeo); const post = new THREE.Mesh(pgeo, stone); post.castShadow = false; this.group.add(post); }
    props.add(this.liveGroup, 'stall', { x: CX - 6.5, z: CZ, rotY: Math.PI / 2, text: 'DUNK TANK', color: 0x2f7a4d });
    props.add(this.liveGroup, 'sign', { x: CX + 5.5, z: CZ + 1, rotY: Math.PI, text: 'HIGH WATER\nWIN', color: 0xc9a227 });
    props.add(this.liveGroup, 'lamp', { x: CX - 5, z: CZ - 2.5, color: 0xffd23f });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5, z: CZ - 2.5, color: 0xfff2cc });
    props.add(this.liveGroup, 'cones', { x: CX - 4, z: CZ - 3.5, rotY: Math.PI / 2, color: 0xff7a1a });
  }

  private buildBarker() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(CX + 2.8, 0, CZ - 3);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.barker = m;
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 6, 0.9, 88.5), Math.PI / 2, 0x2f7a4d);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private buildBall() {
    const geo = new THREE.SphereGeometry(0.16, 10, 8);
    this.myGeos.push(geo);
    this.ball = new THREE.Mesh(geo, mats.uniqueBasic({ color: 0xff2233 }));
    this.myMats.push(this.ball.material as THREE.Material);
    this.ball.visible = false;
    this.group.add(this.ball);
  }

  startRound() {
    if (this.phase === 'round' || this.disposed || this.game.dead) return;
    if (!charge(this.game, ENTRY, 'dunk tank round')) { this.game.hud.toast('NOT ENOUGH CASH', `${ENTRY} dollars needed`); return; }
    this.phase = 'round'; this.liveGroup.visible = true; this.left = ROUND_S; this.dunks = 0;
    this.waterLevel = 1; this.throwT = -1; this.dropT = -1; this.spinVel = 0;
    if (this.figure) this.figure.position.y = 2.42;
    if (this.wheel) this.wheel.rotation.z = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dunk-tank-dilemma', text: `High-Water Dunk - ${NEED} high dunks - throw while the gauge reads HIGH` });
    this.game.hud.toast('HIGH-WATER DUNK!', `${ROUND_S} seconds - ${HIGH_PAY} dollars a high dunk`);
  }
  start() { this.startRound(); }
  busy(): boolean { return this.phase === 'round'; }

  private stop(ok: boolean, silent = false) {
    if (this.phase !== 'round') return;
    this.phase = 'idle'; this.liveGroup.visible = false; this.throwT = -1; this.dropT = -1;
    if (this.ball) this.ball.visible = false;
    if (this.figure) this.figure.position.y = 2.42;
    this.waterLevel = 1;
    this.setHud('');
    if (silent) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dunk-tank-dilemma' });
  }

  private throwBall(high: boolean) {
    if (this.throwT >= 0 || this.phase !== 'round') return;
    this.throwFrom.copy(this.game.player.position).setY(1.6);
    this.throwHigh = high;
    this.throwT = 0;
    if (this.ball) { this.ball.visible = true; this.ball.position.copy(this.throwFrom); }
  }

  private resolveThrow() {
    if (this.throwHigh) {
      this.dunks++;
      this.waterLevel = Math.max(0, this.waterLevel - 0.22);
      this.spinVel = 7; this.dropT = 0;
      this.game.bus.emit('cash', { amount: HIGH_PAY, reason: 'high-water dunk' });
      this.game.bus.emit('mission', { kind: 'objective', id: 'dunk-tank-dilemma', text: `${this.dunks}/${NEED} high dunks` });
      this.game.hud.toast('DUNK!', `+${HIGH_PAY} dollars - gauge ${this.high() ? 'still HIGH' : 'falling'}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.throwTo });
      if (this.dunks >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'high-water dunk round' });
        this.game.hud.toast('ROUND BANKED!', `+${PAY.job} dollars`);
        this.stop(true);
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('LOW WATER!', 'Throw below HIGH costs 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_003.ogg', { volume: 0.45, position: this.throwTo });
    }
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
    if (this.phase === 'round') {
      this.left -= d;
      this.waterLevel = Math.min(1, this.waterLevel + 0.035 * d);
      if (this.left <= 0) { this.game.hud.toast('TIME UP!', `${this.dunks}/${NEED} high dunks`); this.stop(false); }
      this.setHud(`DUNK ${this.dunks}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s - GAUGE ${this.high() ? 'HIGH' : 'LOW'} - hold to throw`);
    } else {
      this.waterLevel = 1;
      this.setHud('');
    }
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.55;
    if (Math.abs(this.waterLevel - this.lastShownWater) > 0.001) {
      this.lastShownWater = this.waterLevel;
      if (this.water) { this.water.position.y = this.waterY(this.waterLevel) - 0.575; this.water.scale.y = Math.max(0.05, this.waterLevel); }
      if (this.gaugeMark) this.gaugeMark.position.y = this.waterY(this.waterLevel);
    }
    if (this.wheel) {
      if (this.spinVel > 0.05) { this.wheel.rotation.z += this.spinVel * d; this.spinVel = Math.max(0, this.spinVel - d * 4); }
    }
    if (this.dropT >= 0) {
      this.dropT += d;
      if (this.figure) this.figure.position.y = 2.42 - Math.sin(Math.min(1, this.dropT / 1.2) * Math.PI) * 1.1;
      if (this.dropT >= 1.2) { this.dropT = -1; if (this.figure) this.figure.position.y = 2.42; }
    }
    if (this.throwT >= 0) {
      this.throwT += d;
      const k = Math.min(1, this.throwT / 0.7);
      if (this.ball) { this.ball.position.lerpVectors(this.throwFrom, this.throwTo, k); this.ball.position.y += Math.sin(k * Math.PI) * 1.6; }
      if (k >= 1) { this.throwT = -1; if (this.ball) this.ball.visible = false; this.resolveThrow(); }
    }
    if (this.barker) {
      if ((cam.x - (CX + 2.8)) ** 2 + (cam.z - (CZ - 3)) ** 2 < 14400) this.barker.update(d);
    }
    this.game.frameBlips.push(this.blip);
    if (this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const p = this.game.player.position;
    if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - (CZ - 3)) < 6) {
      if (this.phase !== 'round') {
        interact.offer({ id: 'dunk-tank-start', x: CX, y: 1, z: CZ - 3, r: 6, priority: 3,
          label: `High-Water Dunk - ${ENTRY} dollars - ${NEED} high dunks`, act: () => this.startRound() });
      } else if (this.throwT < 0) {
        interact.offer({ id: 'dunk-tank-throw', x: CX, y: 1, z: CZ - 3, r: 5, priority: 4, hold: 1,
          label: this.high() ? `Hold to DUNK - gauge HIGH - ${HIGH_PAY} dollars` : 'Hold to throw - gauge LOW - costs 10s',
          act: () => this.throwBall(this.high()) });
      }
    }
  }

  debug() { return { active: this.phase === 'round', visible: this.group.visible, phase: this.phase, dunks: this.dunks, water: Math.round(this.waterLevel * 100) / 100, high: this.high(), left: Math.ceil(Math.max(0, this.left)) }; }

  dispose() {
    this.disposed = true;
    this.stop(false, true);
    this.hud?.remove(); this.hud = null;
    this.restRing?.remove(); this.restRing = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    delete (this.game as any).dunkTankDilemma;
  }
}
