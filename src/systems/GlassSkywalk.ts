import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Moved 205,41 (inside a block) -> pavement of street z = 0 at 382,-12, deck
// running along the street facing the road. Show spot: 394,2,-12,12,382,6,-12.
const CX = 382, CZ = -12;
const X0 = 366, X1 = 398, DECK_Y = 6;
const COLS = 8, ROWS = 3, PW = 4, PD = 1.07;
const NEAR = 300;

interface Panel { weak: boolean; cracked: boolean; touched: boolean }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tintBox(parts: THREE.BufferGeometry[], hex: number, w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { cols[i * 3] = col.r; cols[i * 3 + 1] = col.g; cols[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  g.translate(x, y, z);
  parts.push(g);
}

export class GlassSkywalk implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'open' | 'crossing' = 'idle';
  private windowEnd = 0;
  private windowLen = 75;
  private nextAutoHour = 11;
  private cracks = 0;
  private crossT = 0;
  private slowT = 0;
  private slowLockX = X0;
  private panelAcc = 0;
  private warnAcc = 3;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private rowMats: THREE.MeshStandardMaterial[] = [];
  private panels: Panel[] = [];
  private panelDirty = true;
  private markers: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private endRing: InstHandle | null = null;
  private peds: CharacterModel[] = [];
  private pedPos: { x: number; dir: number; speed: number }[] = [];

  constructor(private game: Game) {
    (game as any).glassSkywalk = this;
    this.group.name = 'glass-skywalk';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < COLS * ROWS; i++) this.panels.push({ weak: false, cracked: false, touched: false });
    this.buildTowers();
    this.buildDeck();
    this.buildProps();
    this.buildPeds();
    this.resetPanels();
    this.startRing = inst.add('ring', { x: X0, y: DECK_Y + 0.1, z: CZ, scale: 1.6, color: 0x35e0ff, owner: this.group });
    this.endRing = inst.add('ring', { x: X1, y: DECK_Y + 0.1, z: CZ, scale: 1.6, color: 0x3cdc5a, owner: this.group });
    this.markers = inst.batch('disc', COLS * ROWS, { owner: this.group, color: 0xffffff });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildTowers() {
    const parts: THREE.BufferGeometry[] = [];
    for (const tx of [361, X1]) {
      tintBox(parts, 0x39445a, 8, 30, 4.6, tx, 15, CZ);
      tintBox(parts, 0x2a3347, 8.4, 1.2, 5, tx, 30.4, CZ);
      tintBox(parts, 0x4d5f7d, 8.2, 0.8, 4.9, tx, 24.5, CZ);
      for (let i = 0; i < 7; i++) {
        tintBox(parts, 0x9fd8ff, 6.4, 1.1, 0.2, tx, 4 + i * 4, CZ + 2.31);
        tintBox(parts, 0x9fd8ff, 6.4, 1.1, 0.2, tx, 4 + i * 4, CZ - 2.31);
      }
    }
    tintBox(parts, 0x5a6472, X1 - X0, 0.3, 4.6, CX, 0.15, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true;
    this.group.add(mesh);
  }

  private buildDeck() {
    const steel: THREE.BufferGeometry[] = [];
    for (const dz of [-1.8, 1.8]) tintBox(steel, 0x6b7686, X1 - X0, 0.5, 0.3, CX, DECK_Y - 0.35, CZ + dz);
    for (let i = 0; i <= COLS; i++) {
      const x = X0 + i * PW;
      tintBox(steel, 0x596475, 0.3, 0.5, 3.9, x, DECK_Y - 0.35, CZ);
      tintBox(steel, 0x596475, 0.18, 1.1, 0.18, x, DECK_Y + 0.55, CZ - 1.7);
      tintBox(steel, 0x596475, 0.18, 1.1, 0.18, x, DECK_Y + 0.55, CZ + 1.7);
    }
    for (const dz of [-1.7, 1.7]) tintBox(steel, 0x7e8b9d, X1 - X0, 0.14, 0.14, CX, DECK_Y + 1.1, CZ + dz);
    for (const sx of [X0, X1]) {
      tintBox(steel, 0x4a5566, 0.5, DECK_Y, 0.5, sx, DECK_Y / 2, CZ - 1.6);
      tintBox(steel, 0x4a5566, 0.5, DECK_Y, 0.5, sx, DECK_Y / 2, CZ + 1.6);
    }
    const geo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (let r = 0; r < ROWS; r++) {
      const parts: THREE.BufferGeometry[] = [];
      const z = CZ - PD + r * PD;
      for (let c = 0; c < COLS; c++) {
        const g = new THREE.BoxGeometry(PW - 0.16, 0.12, PD - 0.12).toNonIndexed();
        g.translate(X0 + c * PW + PW / 2, DECK_Y, z);
        parts.push(g);
      }
      const rowGeo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!rowGeo) continue;
      const mat = mats.unique({ color: 0x7fd8e8, transparent: true, opacity: 0.55, roughness: 0.12, metalness: 0.2, emissive: 0x1a5a70, emissiveIntensity: 0.35 });
      this.rowMats.push(mat);
      const mesh = new THREE.Mesh(rowGeo, mat);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildProps() {
    props.add(this.group, 'sign', { x: 372, z: CZ, rotY: 0.3, text: 'SKYWALK', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: 394, y: 4.2, z: CZ, rotY: Math.PI, text: 'SKYWALK', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 378, z: CZ - 1 });
    props.add(this.group, 'floodlight', { x: 392, z: CZ - 1, rotY: -0.5 });
    props.add(this.group, 'sign', { x: 390, z: CZ, rotY: -0.3, text: 'GLASS\nRUN', color: 0xffd23f });
  }

  private buildPeds() {
    const defs = [MODELS.man, MODELS.woman];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(defs[i]);
      m.applyLook(randomLook('casual', i === 1, () => 0.3 + i * 0.17));
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      m.object.position.set(X0 + 6 + i * 20, DECK_Y, CZ + (i ? 0.9 : -0.9));
      this.group.add(m.object);
      this.peds.push(m);
      this.pedPos.push({ x: X0 + 6 + i * 20, dir: i ? -1 : 1, speed: 3.6 + i * 0.5 });
    }
  }

  private resetPanels() {
    for (const p of this.panels) { p.weak = false; p.cracked = false; p.touched = false; }
    for (let i = 0; i < COLS * ROWS; i++) {
      if (Math.random() < 0.28) this.panels[i].weak = true;
    }
    this.cracks = 0; this.slowT = 0; this.crossT = 0; this.warnAcc = 3;
    this.panelDirty = true;
  }

  private refreshMarkers() {
    if (!this.markers || !this.panelDirty) return;
    this.panelDirty = false;
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
      const i = c * ROWS + r, p = this.panels[i];
      if (p.cracked) { _m.makeScale(0.9, 1, 0.44); _m.setPosition(X0 + c * PW + PW / 2, DECK_Y + 0.09, CZ - PD + r * PD); this.markers.setMatrixAt(i, _m); this.markers.setColorAt(i, _c.setHex(0xff3333)); }
      else if (p.weak) { _m.makeScale(0.9, 1, 0.44); _m.setPosition(X0 + c * PW + PW / 2, DECK_Y + 0.09, CZ - PD + r * PD); this.markers.setMatrixAt(i, _m); this.markers.setColorAt(i, _c.setHex(0xffaa22)); }
      else { _m.makeScale(0.001, 1, 0.001); _m.setPosition(0, -10, 0); this.markers.setMatrixAt(i, _m); }
    }
  }

  start() { if (this.state === 'idle') this.startOpen(); }
  stop() {
    if (this.state === 'crossing') this.game.bus.emit('mission', { kind: 'abandon', id: 'glass-skywalk' });
    this.state = 'idle'; this.slowT = 0; this.resetPanels(); this.setHud('');
  }

  private startOpen() {
    this.state = 'open';
    this.windowLen = 60 + Math.random() * 30;
    this.windowEnd = this.game.time + this.windowLen;
    this.resetPanels();
    this.game.bus.emit('mission', { kind: 'start', id: 'glass-skywalk', text: 'Skywalk open: cross the glass' });
    this.game.bus.emit('toast', { big: 'SKYWALK OPEN', small: 'Cross the glass before the window closes' });
  }

  private join() {
    if (this.state !== 'open' || this.game.player.vehicle || this.game.dead) return;
    this.state = 'crossing'; this.crossT = 0; this.slowT = 0;
    this.game.player.position.set(X0 + 1, DECK_Y + 0.2, CZ);
    this.game.hud.toast('GLASS RUN', 'Amber glass cracks - pick safe panels');
  }

  private finish() {
    const under = this.crossT < 45;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'skywalk crossing' });
    if (under) this.game.bus.emit('cash', { amount: PAY.score, reason: 'skywalk under 45 seconds' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'glass-skywalk' });
    this.game.hud.toast(under ? 'LIGHT FEET' : 'CROSSED', under ? `+${PAY.big + PAY.score} dollars` : `+${PAY.big} dollars`);
    this.state = 'idle'; this.resetPanels(); this.setHud('');
    this.game.player.position.set(X1 + 1, 0.2, CZ);
  }

  private fail(reason: string) {
    this.game.bus.emit('mission', { kind: 'fail', id: 'glass-skywalk' });
    this.game.hud.toast('SKYWALK FAILED', reason);
    this.state = 'idle'; this.slowT = 0; this.resetPanels(); this.setHud('');
  }

  private checkPanels() {
    const p = this.game.player.position;
    const c = Math.floor((p.x - X0) / PW), r = Math.round((p.z - CZ + PD) / PD);
    if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return;
    const panel = this.panels[c * ROWS + r];
    if (panel.cracked) return;
    if (panel.weak) {
      panel.weak = false; panel.cracked = true; this.cracks++;
      this.slowT = 3; this.slowLockX = p.x;
      this.panelDirty = true;
      this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'cracked skywalk panel' });
      this.game.hud.toast('PANEL CRACKED', `-${PAY.petty} dollars, slowed 3 seconds`);
      if (this.cracks >= 3) this.fail('Three panels cracked');
    } else if (!panel.touched) panel.touched = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.state === 'open' || this.state === 'crossing'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.refreshMarkers();
    for (let i = 0; i < this.peds.length; i++) {
      const st = this.pedPos[i];
      st.x += st.dir * st.speed * d;
      if (st.x > X1 - 1) { st.x = X1 - 1; st.dir = -1; }
      if (st.x < X0 + 1) { st.x = X0 + 1; st.dir = 1; }
      const m = this.peds[i];
      m.object.position.set(st.x, DECK_Y, CZ + (i ? 0.9 : -0.9));
      m.object.rotation.y = st.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      m.locomote(st.speed); m.update(d);
    }
    const hour = this.game.gfx.timeOfDay;
    if (this.state === 'idle' && hour >= 10 && hour < 22 && hour >= this.nextAutoHour) this.startOpen();
    if (this.state === 'open') {
      if (this.game.time > this.windowEnd) {
        this.state = 'idle'; this.nextAutoHour = hour + 2 + Math.random(); this.resetPanels();
      } else {
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && Math.abs(p.x - X0) < 6 && Math.abs(p.z - CZ) < 6) {
          (this.game as any).interact?.offer({
            id: 'glass-skywalk-join', x: X0, y: DECK_Y, z: CZ, r: 6, priority: 3,
            label: `Cross the glass - ${PAY.big} dollars`,
            act: () => this.join(),
          });
        }
        this.setHud(`SKYWALK OPEN - ${Math.max(0, Math.ceil(this.windowEnd - this.game.time))}s to join`);
      }
      return;
    }
    if (this.state !== 'crossing') { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.stop(); return; }
    if (this.game.time > this.windowEnd) { this.fail('Window closed'); return; }
    this.crossT += d;
    if (this.slowT > 0) { this.slowT -= d; p.x = this.slowLockX; }
    p.y = DECK_Y + 0.2;
    p.z = Math.max(CZ - 1.6, Math.min(CZ + 1.6, p.z));
    p.x = Math.max(X0, Math.min(X1 + 1, p.x));
    if (p.x >= X1 - 0.5) { this.finish(); return; }
    this.warnAcc -= d;
    if (this.warnAcc <= 0) {
      this.warnAcc = 4;
      const pc = Math.floor((p.x - X0) / PW);
      let placed = false;
      for (let tries = 0; tries < 6 && !placed; tries++) {
        const c = pc + 1 + Math.floor(Math.random() * Math.max(1, COLS - pc - 1));
        const r = Math.floor(Math.random() * ROWS);
        const panel = this.panels[c * ROWS + r];
        if (!panel.weak && !panel.cracked && !panel.touched) { panel.weak = true; this.panelDirty = true; placed = true; }
      }
    }
    this.panelAcc += d;
    if (this.panelAcc >= 0.1) { this.panelAcc = 0; this.checkPanels(); if (this.state !== 'crossing') return; }
    this.setHud(`GLASS ${this.cracks}/3 cracks - ${Math.ceil(this.crossT)}s - far tower ${Math.max(0, Math.round(X1 - p.x))}m`);
  }

  debug() {
    return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, cracks: this.cracks, crossingSeconds: Math.round(this.crossT) };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.rowMats) m.dispose();
    this.rowMats.length = 0;
    this.startRing?.remove(); this.endRing?.remove();
    this.markers?.dispose(); this.markers = null;
    this.hud?.remove();
    delete (this.game as any).glassSkywalk;
  }
}
