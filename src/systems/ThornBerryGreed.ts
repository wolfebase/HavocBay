// clearing: 24
/**
 * S2593 - Thorn Berry Greed: pick deep, leave before the thorns bite.
 * Greed with a shrinking bush: every berry raises the thorn heat and shrinks
 * the bushes, so the last berries are worth most and cost most. Pay
 * PAY.petty at the stall for 5 minutes, hold E at a bush to pick (value
 * climbs each pick), bank at the basket before the heat hits 100: 12
 * berries pays PAY.job, 20 pays PAY.score. At 100 heat the thorns bite,
 * cost PAY.petty and reset the bush. Forest plot at (540, -1990), ground
 * y 101.1, open 09:00-18:00. 4 inst bushes, 20 inst berry orbs, 1 basket.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 540, CZ = -1990, NEAR = 300, RUN_TIME = 300;
const BUSHES: readonly (readonly [number, number])[] = [[-9, -5], [0, -10], [9, -5], [0, 7]];
const STALL: readonly [number, number] = [-8, -11];
const BASKET: readonly [number, number] = [6, 3];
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
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

function bushGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.SphereGeometry(1.05, 10, 8), 0x2f6b2e, 0, 0.95, 0, 1, 0.85, 1);
  part(parts, new THREE.SphereGeometry(0.75, 9, 7), 0x3f8438, -0.55, 1.25, 0.35);
  part(parts, new THREE.SphereGeometry(0.7, 9, 7), 0x265a28, 0.55, 1.2, -0.3);
  part(parts, new THREE.SphereGeometry(0.5, 8, 6), 0x4f9a42, 0.1, 1.55, 0.25);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2, r = 0.95;
    part(parts, new THREE.ConeGeometry(0.07, 0.55, 5), 0x3a2a18, Math.cos(a) * r, 0.75, Math.sin(a) * r, 1, 1, 1, Math.sin(a) * 0.7, 0, -Math.cos(a) * 0.7);
  }
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

function basketGeometry(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.CylinderGeometry(0.55, 0.38, 0.55, 12, 1, true), 0x9a6b38, 0, 0.28, 0);
  part(parts, new THREE.CylinderGeometry(0.58, 0.58, 0.07, 12), 0xb8864a, 0, 0.56, 0);
  part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.06, 12), 0x7d5226, 0, 0.02, 0);
  part(parts, new THREE.TorusGeometry(0.52, 0.045, 6, 14), 0x6e4520, 0, 0.62, 0, 1, 1, 1, Math.PI / 2);
  part(parts, new THREE.TorusGeometry(0.34, 0.04, 6, 12), 0x8a5a2e, 0, 0.5, 0, 1, 1, 1, Math.PI / 2);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    part(parts, new THREE.CylinderGeometry(0.02, 0.02, 0.5, 5), 0x7d5226, Math.cos(a) * 0.45, 0.28, Math.sin(a) * 0.45);
  }
  part(parts, new THREE.SphereGeometry(0.16, 8, 6), 0xff3a55, -0.2, 0.62, 0.1);
  part(parts, new THREE.SphereGeometry(0.16, 8, 6), 0xff7a9a, 0.18, 0.64, -0.12);
  part(parts, new THREE.SphereGeometry(0.16, 8, 6), 0xff3a55, 0.02, 0.68, 0.2);
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

export class ThornBerryGreed implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private bushes!: InstBatch;
  private berries!: InstBatch;
  private pile!: InstBatch;
  private heatRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#e84a6a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 101.1;
  private running = false;
  private timeLeft = RUN_TIME;
  private picks = 0;
  private pot = 0;
  private heat = 0;
  private bites = 0;
  private best = 0;
  private tickAcc = 0;
  private lastSec = -1;
  private berryPos: { x: number; y: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).thornBerryGreed = this;
    this.group.name = 'thorn-berry-greed';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    try { this.best = Math.max(0, Number(localStorage.getItem('havocbay-thorn-berries')) || 0); } catch { /* first run */ }
    for (const [bx, bz] of BUSHES) for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 + bx * 0.7;
      this.berryPos.push({ x: bx + Math.cos(a) * 0.8, y: 0.85 + (k % 3) * 0.3, z: bz + Math.sin(a) * 0.8 });
    }
    this.build();
    if (!inst.hasKind('thorn-berry-bush')) {
      const geo = bushGeometry();
      if (geo) inst.defineKind('thorn-berry-bush', geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      else inst.defineKind('thorn-berry-bush', new THREE.SphereGeometry(1, 8, 6), mats.std({ color: 0x2f6b2e, roughness: 0.85 }));
    }
    this.bushes = inst.batch('thorn-berry-bush', 4, { owner: this.group });
    this.berries = inst.batch('orb', 20, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    this.pile = inst.batch('orb', 1, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.3, 0.4) });
    this.heatRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 12, color: 0x3cdc5a, owner: this.group });
    this.refreshBushes();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'thorn-berries', name: 'THORN BERRIES', glyph: 'B', bg: '#7a1f3a',
        rows: () => [
          { t: 'Thorn Berry Greed', s: this.running ? `${this.picks} picked - heat ${Math.round(this.heat)} - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 09:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#e84a6a' },
          { t: 'Start picking', s: this.running ? 'Shift live' : `12 berries pays ${PAY.job} dollars, 20 pays ${PAY.score} dollars`, act: () => this.start() },
          { t: 'Bank at the basket', s: this.running ? `Bank ${this.picks} berries` : 'Bank in person', act: () => this.bank() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  private build() {
    const padParts: THREE.BufferGeometry[] = [];
    part(padParts, new THREE.CylinderGeometry(20, 21, 0.2, 24), 0x6a5a3a, 0, 0.1, 0);
    const padMesh = merged(padParts);
    if (padMesh) this.group.add(padMesh);
    const bg = basketGeometry();
    if (bg) {
      const mesh = new THREE.Mesh(bg, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.position.set(BASKET[0], 0.02, BASKET[1]); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: 0.7, text: 'THORN BERRIES', color: 0xd8325a });
    props.add(this.group, 'lamp', { x: 12, z: -12 });
    props.add(this.group, 'floodlight', { x: -14, z: 8, rotY: 0.6 });
    props.add(this.group, 'neon', { x: -8, y: 4.2, z: -13, rotY: 0.7, text: 'BERRIES', color: 0xff5a7a });
    props.add(this.group, 'crates', { x: -13, z: -9, rotY: 0.4, color: 0xd8325a });
    props.add(this.group, 'barrels', { x: 13, z: 9, rotY: 0.3, color: 0xd8325a });
    props.add(this.group, 'cones', { x: -18, z: -18, rotY: 0.2 });
    props.add(this.group, 'bench', { x: 18, z: -18, rotY: -0.5 });
  }

  private nextValue(): number { return 4 + this.picks * 3; }
  private bankPreview(): number {
    let v = this.pot;
    if (this.picks >= 20) v = Math.max(v, PAY.score);
    else if (this.picks >= 12) v = Math.max(v, PAY.job);
    return v;
  }

  private refreshBushes() {
    const scale = Math.max(0.45, 1.05 - this.picks * 0.03);
    for (let i = 0; i < BUSHES.length; i++) {
      _m.compose(_p.set(BUSHES[i][0], 0, BUSHES[i][1]), _q.identity(), _s.set(scale, scale, scale));
      this.bushes.setMatrixAt(i, _m);
      this.bushes.setColorAt(i, _col.setHex(0xffffff));
    }
    for (let i = 0; i < this.berryPos.length; i++) {
      const b = this.berryPos[i];
      _m.compose(_p.set(b.x, b.y * scale, b.z), _q.identity(), _s.set(1, 1, 1));
      this.berries.setMatrixAt(i, _m);
      this.berries.setColorAt(i, _col.setHex(i < this.picks ? 0x3a2a18 : i < 10 ? 0xff3a55 : 0xff7a9a));
      this.berries.handles[i].setVisible(i >= this.picks);
    }
    const ps = 0.25 + Math.min(10, this.picks) * 0.09;
    _m.compose(_p.set(BASKET[0], 0.62, BASKET[1]), _q.identity(), _s.set(ps, ps, ps));
    this.pile.setMatrixAt(0, _m);
    this.pile.setColorAt(0, _col.setHex(0xff3a55));
    this.pile.handles[0].setVisible(this.picks > 0);
    if (this.heatRing) {
      this.heatRing.setColor(this.heat >= 80 ? 0xff3a2a : this.heat >= 40 ? 0xffc833 : 0x3cdc5a);
      this.heatRing.setVisible(this.running);
    }
  }

  private resetBush() { this.picks = 0; this.pot = 0; this.heat = 0; this.refreshBushes(); }

  start() {
    if (this.disposed || this.running || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('BERRY STALL CLOSED', 'Open 09:00-18:00'); return; }
    if (!charge(this.game, PAY.petty, 'thorn berry entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true; this.timeLeft = RUN_TIME; this.bites = 0; this.lastSec = -1; this.tickAcc = 0;
    this.resetBush();
    this.game.bus.emit('mission', { kind: 'start', id: 'thorn-berry-greed', text: 'Pick deep - bank before heat hits 100' });
    this.game.hud.toast('PICK DEEP!', `Hold at a bush: next berry ${this.nextValue()} dollars. Bank at the basket.`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.timeLeft = 0;
    this.resetBush(); this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'thorn-berry-greed', text: 'Shift ended' });
  }

  private pick() {
    if (!this.running || this.game.dead) return;
    const value = this.nextValue();
    this.pot += value; this.picks++;
    this.heat += 3.5 + this.picks * 0.15;
    if (this.picks === 12) this.game.hud.toast('12 BERRIES!', `${PAY.job} dollars waiting at the basket - keep going?`);
    if (this.picks === 20) this.game.hud.toast('20 BERRIES!', `${PAY.score} dollars at the basket - bank now!`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35 }); } catch { /* optional */ }
    this.refreshBushes(); this.pushHud();
  }

  bank() {
    if (!this.running) return;
    if (this.picks === 0) { this.game.hud.toast('NO BERRIES', 'Pick some first'); return; }
    const payout = this.bankPreview();
    this.game.bus.emit('cash', { amount: payout, reason: 'thorn berries' });
    this.game.hud.toast('BANKED!', `+${payout} dollars for ${this.picks} berries`);
    if (this.picks >= 20) this.game.bus.emit('mission', { kind: 'pass', id: 'thorn-berry-greed', text: `Banked 20 berries for ${PAY.score} dollars` });
    else if (this.picks >= 12) this.game.bus.emit('mission', { kind: 'pass', id: 'thorn-berry-greed', text: `Banked 12 berries for ${PAY.job} dollars` });
    if (this.picks > this.best) { this.best = this.picks; try { localStorage.setItem('havocbay-thorn-berries', String(this.best)); } catch { /* private mode */ } }
    this.resetBush(); this.pushHud();
  }

  private bite() {
    this.bites++;
    const lost = takeUpTo(this.game, PAY.petty, 'thorns bit');
    this.game.hud.toast('THORNS BIT!', lost > 0 ? `-${lost} dollars - bush reset, pick again` : 'Bush reset - pick again');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.resetBush(); this.pushHud();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private pushHud() {
    if (!this.running) { this.setHud(''); return; }
    this.setHud(`BERRIES ${this.picks} - next ${this.nextValue()} dollars - heat ${Math.round(this.heat)} - ${Math.ceil(this.timeLeft)}s`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (pd2 < 900) this.game.frameBlips.push(this.blip);
    if (pd2 > 1296 || this.game.dead || this.game.player.vehicle) { if (!this.running) this.setHud(''); return; }
    const interact = (this.game as any).interact;
    if (!this.running) {
      if (interact && this.open()) interact.offer({
        id: 'thorn-berry-start', x: CX + STALL[0], y: this.gy + 1, z: CZ + STALL[1], r: 4.5, priority: 5, hold: 1,
        label: `Pick thorn berries - ${PAY.petty} dollars entry, 5 minutes`,
        act: () => this.start(),
      });
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      if (this.pot > 0) this.game.hud.toast('TIME UP', 'Unbanked berries lost');
      this.stop(); return;
    }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (this.heat >= 100) this.bite();
      const sec = Math.ceil(this.timeLeft);
      if (sec !== this.lastSec) { this.lastSec = sec; this.pushHud(); }
    }
    if (!interact) return;
    for (let i = 0; i < BUSHES.length; i++) {
      interact.offer({
        id: `thorn-berry-pick-${i}`, x: CX + BUSHES[i][0], y: this.gy + 1, z: CZ + BUSHES[i][1], r: 3.2, priority: 6, hold: 0.8,
        label: `Pick berry - next ${this.nextValue()} dollars, heat ${Math.round(this.heat)}`,
        act: () => this.pick(),
      });
    }
    interact.offer({
      id: 'thorn-berry-bank', x: CX + BASKET[0], y: this.gy + 1, z: CZ + BASKET[1], r: 3.5, priority: 7, hold: 1,
      label: this.picks > 0 ? `Bank ${this.picks} berries - ${this.bankPreview()} dollars` : 'Basket - pick berries first',
      act: () => this.bank(),
    });
  }

  debug() {
    return { active: this.running, visible: this.group.visible, picks: this.picks, pot: this.pot, heat: Math.round(this.heat), timeLeft: Math.ceil(this.timeLeft), bites: this.bites, best: this.best, open: this.open() };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.bushes?.dispose(); this.berries?.dispose(); this.pile?.dispose();
    this.heatRing?.remove(); this.heatRing = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).thornBerryGreed;
  }
}
