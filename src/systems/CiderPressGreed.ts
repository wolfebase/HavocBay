// clearing: 24
/**
 * S2645 - Cider Press Greed: one more apple, one more drop.
 * Push your luck at a cider press: hold E to turn the screw, every turn pays
 * more, but the pulp ferments hotter. Release to take a barrel at the sweet
 * spot. 4 barrels pays PAY.job, 4 barrels with heat always under 50% pays
 * PAY.score; ferment past 80% and the barrel spoils for PAY.petty. Flat plot
 * at (440, -1850), ground y 116.8, open 08:00-18:00, 4 minutes a shift.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 440, CZ = -1850, NEAR = 300, RUN_TIME = 240;
const STALL: readonly [number, number] = [-7, -6];
const SLOTS: readonly (readonly [number, number])[] = [[4.6, -3.2], [6.2, -0.4], [4.6, 2.6], [2.4, 5.2]];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0): void {
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  gg.scale(sx, sy, sz); gg.translate(x, y, z);
  list.push(tint(gg, hex));
}
function mergedMesh(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
export class CiderPressGreed implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private screw = new THREE.Group();
  private screwMesh: THREE.Mesh | null = null;
  private barrels!: InstBatch;
  private juice!: InstBatch;
  private heatRing: InstHandle | null = null;
  private puddle: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#e8a82e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 116.8;
  private running = false;
  private timeLeft = RUN_TIME;
  private barrelsTaken = 0;
  private banked = 0;
  private pot = 0;
  private turns = 0;
  private turnFrac = 0;
  private heat = 0;
  private worstHeat = 0;
  private spoils = 0;
  private best = 0;
  private holding = false;
  private wasE = false;
  private tickAcc = 0;
  private lastSec = -1;

  constructor(private game: Game) {
    (game as any).ciderPressGreed = this;
    this.group.name = 'cider-press-greed';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    try { this.best = Math.max(0, Number(localStorage.getItem('havocbay-cider-press')) || 0); } catch { /* first run */ }
    this.build();
    this.barrels = inst.batch(prop('barrel'), 4, { owner: this.group });
    this.juice = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.3, 0.08, 0.3) });
    this.heatRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3.6, color: 0x3cdc5a, owner: this.group });
    this.puddle = inst.add('disc', { x: CX + 0.9, y: this.gy + 0.06, z: CZ + 1.2, scale: 0.7, color: 0xe8a82e, owner: this.group, visible: false });
    this.refreshBarrels();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cider-press', name: 'CIDER PRESS', glyph: 'C', bg: '#7a4a12',
        rows: () => [
          { t: 'Cider Press Greed', s: this.running ? `${this.barrelsTaken}/4 barrels - heat ${Math.round(this.heat)} - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 08:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 08:00', c: '#e8a82e' },
          { t: 'Start pressing', s: this.running ? 'Shift live - hold at the press' : `4 barrels pays ${PAY.job} dollars, cool heat pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  busy(): boolean { return this.running; }

  private build() {
    const pad: THREE.BufferGeometry[] = [];
    part(pad, new THREE.CylinderGeometry(19, 20, 0.2, 24), 0x6a5a3a, 0, 0.1, 0);
    part(pad, new THREE.CylinderGeometry(6.5, 6.5, 0.12, 20), 0x8a7a5a, 0, 0.22, 0);
    const padMesh = mergedMesh(pad);
    if (padMesh) this.group.add(padMesh);

    // Hero press: frame, posts, crossbeam, trough and an apple basket.
    const press: THREE.BufferGeometry[] = [];
    part(press, new THREE.BoxGeometry(2.4, 0.3, 1.6), 0x6b4526, 0, 0.35, 0);
    part(press, new THREE.BoxGeometry(0.28, 2.6, 0.28), 0x7d5226, -1.05, 1.6, -0.6);
    part(press, new THREE.BoxGeometry(0.28, 2.6, 0.28), 0x7d5226, 1.05, 1.6, -0.6);
    part(press, new THREE.BoxGeometry(2.6, 0.3, 0.34), 0x8a5a2e, 0, 2.95, -0.6);
    part(press, new THREE.BoxGeometry(1.7, 0.7, 1.0), 0x9a6b38, 0, 0.95, 0.15);
    part(press, new THREE.BoxGeometry(1.5, 0.12, 0.85), 0xc9a86a, 0, 1.32, 0.15);
    part(press, new THREE.CylinderGeometry(0.09, 0.09, 0.55, 8), 0x3a3a3a, 0.9, 0.7, 0.7, 0, 0, 0.4);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      part(press, new THREE.SphereGeometry(0.17, 8, 6), i % 3 === 0 ? 0x7ec850 : 0xe83a2a, Math.cos(a) * 0.45, 1.5, 0.15 + Math.sin(a) * 0.3);
    }
    part(press, new THREE.BoxGeometry(0.5, 0.3, 0.4), 0x8a6b40, -1.6, 0.4, 1.2, 0, 0.3, 0);
    part(press, new THREE.BoxGeometry(0.5, 0.3, 0.4), 0x9a7a4a, -1.5, 0.7, 1.2, 0, -0.2, 0);
    const pressMesh = mergedMesh(press);
    if (pressMesh) { pressMesh.userData.hero = true; this.group.add(pressMesh); }

    // Movable screw: shaft + platen + bar handle, turned by holding E.
    const screwParts: THREE.BufferGeometry[] = [];
    part(screwParts, new THREE.CylinderGeometry(0.09, 0.09, 1.5, 10), 0x888888, 0, 0.75, 0);
    part(screwParts, new THREE.CylinderGeometry(0.34, 0.4, 0.18, 12), 0x555555, 0, 0.12, 0);
    part(screwParts, new THREE.BoxGeometry(1.3, 0.09, 0.09), 0x777777, 0, 1.55, 0);
    part(screwParts, new THREE.SphereGeometry(0.12, 8, 6), 0xe8a82e, 0.65, 1.55, 0);
    part(screwParts, new THREE.SphereGeometry(0.12, 8, 6), 0xe8a82e, -0.65, 1.55, 0);
    this.screwMesh = mergedMesh(screwParts);
    if (this.screwMesh) this.screw.add(this.screwMesh);
    this.screw.position.set(0, 1.35, -0.6);
    this.group.add(this.screw);

    // Orchard ring beyond the pad edge.
    const trees: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.35, r = 16.5, x = Math.cos(a) * r, z = Math.sin(a) * r;
      part(trees, new THREE.CylinderGeometry(0.22, 0.3, 2.4, 8), 0x5a3d1e, x, 1.2, z);
      part(trees, new THREE.SphereGeometry(1.9, 10, 8), 0x3f7a34, x, 3.4, z);
      part(trees, new THREE.SphereGeometry(1.2, 9, 7), 0x4f9a42, x + 0.8, 4.1, z + 0.4);
      for (let k = 0; k < 4; k++) part(trees, new THREE.SphereGeometry(0.13, 7, 5), 0xe83a2a, x + Math.cos(k * 1.7) * 1.4, 3.1 + (k % 2) * 0.5, z + Math.sin(k * 1.7) * 1.4);
    }
    const treeMesh = mergedMesh(trees);
    if (treeMesh) this.group.add(treeMesh);

    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: 0.6, text: 'CIDER PRESS', color: 0xe8a82e });
    props.add(this.group, 'lamp', { x: 11, z: -8 });
    props.add(this.group, 'floodlight', { x: 20, z: -16, rotY: 0.6 });
    props.add(this.group, 'crates', { x: 19, z: 16, rotY: 0.4, color: 0xe8a82e });
    props.add(this.group, 'crates', { x: -18, z: -16, rotY: -0.3, color: 0xe8a82e });
    props.add(this.group, 'bench', { x: -19, z: 17, rotY: -0.5 });
  }

  private nextValue(): number { return 5 + this.turns * 3; }

  private refreshBarrels() {
    for (let i = 0; i < SLOTS.length; i++) {
      const filled = i < this.barrelsTaken;
      _m.compose(_p.set(SLOTS[i][0], 0, SLOTS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.barrels.setMatrixAt(i, _m);
      this.barrels.setColorAt(i, _col.setHex(filled ? 0xffc93c : 0xffffff));
      _m.compose(_p.set(SLOTS[i][0], 0.92, SLOTS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.juice.setMatrixAt(i, _m);
      this.juice.setColorAt(i, _col.setHex(0xffb020));
      this.juice.handles[i].setVisible(filled);
    }
    if (this.heatRing) {
      this.heatRing.setColor(this.heat > 80 ? 0xff3a2a : this.heat >= 50 ? 0xffc833 : 0x3cdc5a);
      this.heatRing.setVisible(this.running);
    }
    if (this.puddle) this.puddle.setVisible(this.running && this.pot > 0);
  }

  start() {
    if (this.disposed || this.running || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('PRESS CLOSED', 'Open 08:00-18:00'); return; }
    if (!charge(this.game, PAY.petty, 'cider press entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true; this.timeLeft = RUN_TIME; this.barrelsTaken = 0; this.banked = 0;
    this.pot = 0; this.turns = 0; this.turnFrac = 0; this.heat = 0; this.worstHeat = 0; this.spoils = 0;
    this.holding = false; this.wasE = false; this.tickAcc = 0; this.lastSec = -1;
    this.refreshBarrels();
    this.game.bus.emit('mission', { kind: 'start', id: 'cider-press-greed', text: 'Hold at the press, release for a barrel' });
    this.game.hud.toast('PRESS TIME!', `Hold at the press - next turn ${this.nextValue()} dollars. Release to take a barrel.`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.timeLeft = 0; this.holding = false; this.wasE = false;
    this.pot = 0; this.turns = 0; this.turnFrac = 0; this.heat = 0;
    this.refreshBarrels(); this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'cider-press-greed', text: 'Shift ended' });
  }

  private spoil() {
    this.spoils++;
    const lost = takeUpTo(this.game, PAY.petty, 'ferment spoiled');
    this.game.hud.toast('FERMENTED HOT!', lost > 0 ? `-${lost} dollars - barrel spoiled, heat reset` : 'Barrel spoiled - heat reset');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.pot = 0; this.turns = 0; this.turnFrac = 0; this.heat = 0;
    this.refreshBarrels(); this.pushHud();
  }

  private takeBarrel() {
    if (!this.running || this.turns === 0) return;
    this.barrelsTaken++;
    this.banked += this.pot;
    this.worstHeat = Math.max(this.worstHeat, this.heat);
    this.game.hud.toast('BARREL TAKEN!', `${this.barrelsTaken}/4 - ${this.pot} dollars in this barrel, heat ${Math.round(this.heat)}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    this.pot = 0; this.turns = 0; this.turnFrac = 0; this.heat = 0;
    this.refreshBarrels(); this.pushHud();
    if (this.barrelsTaken >= 4) this.finish();
  }

  private finish() {
    const cool = this.worstHeat < 50;
    const payout = Math.max(this.banked, cool ? PAY.score : PAY.job);
    this.game.bus.emit('cash', { amount: payout, reason: 'cider press barrels' });
    this.game.hud.toast(cool ? 'COOL PRESS!' : 'FOUR BARRELS!', `+${payout} dollars${cool ? ' - cool heat bonus' : ''}`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'cider-press-greed', text: `Four barrels for ${payout} dollars` });
    if (payout > this.best) { this.best = payout; try { localStorage.setItem('havocbay-cider-press', String(this.best)); } catch { /* private mode */ } }
    this.running = false; this.timeLeft = 0; this.holding = false; this.wasE = false;
    this.refreshBarrels(); this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private pushHud() {
    if (!this.running) { this.setHud(''); return; }
    this.setHud(`BARRELS ${this.barrelsTaken}/4 - pot ${this.pot} - heat ${Math.round(this.heat)} - ${Math.ceil(this.timeLeft)}s`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (pd2 < 900) this.game.frameBlips.push(this.blip);
    const nearPress = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25 && !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.running) {
      if (interact && this.open() && pd2 < 1296 && !this.game.player.vehicle && !this.game.dead) {
        interact.offer({ id: 'cider-press-start', x: CX + STALL[0], y: this.gy + 1, z: CZ + STALL[1], r: 4.5, priority: 5, hold: 1,
          label: `Press cider - ${PAY.petty} dollars entry, 4 minutes`, act: () => this.start() });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.barrelsTaken}/4 barrels - shift over`); this.stop(); return; }
    // 1 Hz heat check: ferment past 80% spoils the current barrel.
    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (this.heat > 80) this.spoil();
      const sec = Math.ceil(this.timeLeft);
      if (sec !== this.lastSec) { this.lastSec = sec; this.pushHud(); }
    }
    if (!this.holding && this.heat > 0) this.heat = Math.max(0, this.heat - 5 * d);
    // Hold E at the press to turn the screw; release takes the barrel.
    const eDown = nearPress && this.game.input.down('KeyE');
    if (eDown && !this.holding) this.holding = true;
    if (this.holding) {
      if (!eDown) { this.holding = false; this.wasE = false; this.takeBarrel(); }
      else {
        this.turnFrac += d / 0.5;
        while (this.turnFrac >= 1) {
          this.turnFrac -= 1; this.turns++;
          this.pot += this.nextValue();
          this.heat = Math.min(100, this.heat + 7 + this.turns * 1.1);
        }
        if (this.screwMesh) this.screwMesh.rotation.y -= d * 6;
        this.refreshBarrels();
      }
    }
    this.wasE = eDown;
    this.screw.position.y = 1.35 - Math.min(0.14, this.turns * 0.014);
    if (interact && nearPress) {
      interact.offer({ id: 'cider-press-screw', x: CX, y: this.gy + 1.5, z: CZ, r: 4.5, priority: 6, hold: 0.1,
        label: this.turns > 0 ? `Hold - turn screw: pot ${this.pot}, heat ${Math.round(this.heat)}` : 'Hold - turn the screw', act: () => { /* polled from input.down('KeyE') */ } });
    } else if (interact && pd2 < 1296 && !this.game.player.vehicle) {
      interact.offer({ id: 'cider-press-leave', x: CX + STALL[0], y: this.gy + 1, z: CZ + STALL[1], r: 4.5, priority: 4, hold: 1,
        label: 'End shift', act: () => this.stop() });
    }
    this.pushHud();
  }

  debug() {
    return { active: this.running, visible: this.group.visible, barrels: this.barrelsTaken, banked: this.banked, pot: this.pot, turns: this.turns, heat: Math.round(this.heat), worstHeat: Math.round(this.worstHeat), spoils: this.spoils, timeLeft: Math.ceil(this.timeLeft), best: this.best, open: this.open() };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.barrels?.dispose(); this.juice?.dispose();
    this.heatRing?.remove(); this.heatRing = null;
    this.puddle?.remove(); this.puddle = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).ciderPressGreed;
  }
}
