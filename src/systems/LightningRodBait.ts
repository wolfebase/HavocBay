// clearing: 24
/**
 * Lightning Rod Bait - bait the strike, charge the cell.
 * The fun is: lightning you invite - raising a rod during a storm cloud draws the
 * next strike, and a strike on a charge cell pays, but a strike on a bare rod
 * costs money and adds heat. Forest clearing, open 17:00-23:00, 4 minutes a shift.
 * A/D picks a cell (or bare ground); hold at the stall to raise a rod and wait
 * for the cloud to hit. 4 charges pays PAY.job, 4 with no bare strike pays PAY.score.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CloudPuffs } from '../render/CloudPuffs';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -638, CZ = -1402, NEAR = 300;
const RUN_TIME = 240, RAISE_TIME = 1.0, RETURN_TIME = 0.8, STRIKE_TIME = 0.45;
const CELLS: readonly (readonly [number, number])[] = [[-12, 3], [-4, 3], [4, 3], [12, 3]];
const BARE: readonly [number, number] = [0, 12];
const RACK: readonly (readonly [number, number])[] = [[-10, -8.5], [-7.5, -8.5], [-5, -8.5]];
const STALL: readonly [number, number] = [10, -9.5];
const CELL_COLOR = 0x5a6a78, CELL_HOT = 0x35e0ff;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

interface Rod { group: THREE.Group; pole: THREE.Mesh; tip: THREE.Mesh; tipMat: THREE.Material; home: readonly [number, number]; busy: boolean }

export class LightningRodBait implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private puffs: CloudPuffs;
  private cells!: InstBatch;
  private glows!: InstBatch;
  private rods: Rod[] = [];
  private selRing: InstHandle | null = null;
  private strikeBeam: InstHandle | null = null;
  private previewBeam: InstHandle | null = null;
  private flashOrb: InstHandle | null = null;
  private watchers: CharacterModel[] = [];
  private myMats: THREE.Material[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 112.2;
  private active = false;
  private timeLeft = RUN_TIME;
  private selected = 0; // 0..3 cells, 4 = bare ground
  private charged = [false, false, false, false];
  private charges = 0;
  private flawed = false;
  private phase: 'idle' | 'raising' | 'waiting' | 'striking' | 'returning' = 'idle';
  private phaseT = 0;
  private rodIdx = -1;
  private fromX = 0; private fromZ = 0; private toX = 0; private toZ = 0;
  private strikeAt = 0;
  private prevAxis = 0;
  private axisCool = 0;
  private lastSel = -1;
  private wxHeld: string | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#9fd8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).lightningRodBait = this;
    this.group.name = 'lightning-rod-bait';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.puffs = new CloudPuffs(game.gfx.scene, 3, 2516);
    this.cells = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 0.35, 1.6) });
    this.glows = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(CELLS[i][0], 0.18, CELLS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.cells.setMatrixAt(i, _m);
      this.cells.setColorAt(i, _col.setHex(CELL_COLOR));
      _m.compose(_p.set(CELLS[i][0], 0.7, CELLS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.glows.setMatrixAt(i, _m);
      this.glows.setColorAt(i, _col.setHex(CELL_HOT));
      this.glows.handles[i].setVisible(false);
    }
    this.selRing = inst.add('ring', { x: CX - 12, y: this.gy + 0.08, z: CZ + 3, scale: 1.4, color: 0xffd23f, owner: this.group });
    this.strikeBeam = inst.add('beam', { x: CX, y: this.gy, z: CZ, sx: 0.35, sy: 18, sz: 0.35, color: 0xbfe8ff, owner: this.group, visible: false });
    this.previewBeam = inst.add('beam', { x: CX, y: this.gy, z: CZ, sx: 0.2, sy: 12, sz: 0.2, color: 0xffe27a, owner: this.group, visible: false });
    this.flashOrb = inst.add('orb', { x: CX, y: this.gy + 6, z: CZ, scale: 1.2, color: 0xffffff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'lightningrod', name: 'LIGHTNING ROD', glyph: 'Z', bg: '#1f4f8f',
      rows: () => [
        { t: 'Lightning Rod Bait', s: this.active ? `${this.charges}/4 charges - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open 17:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 17:00', c: '#9fd8ff' },
        { t: 'Raise a shift', s: `${PAY.petty} dollars entry - finish ${PAY.score} dollars`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }
  busy(): boolean { return this.active; }

  private build() {
    const dirt = merged([
      part(new THREE.CylinderGeometry(17, 18, 0.22, 20), 0, 0.11, 2),
      part(new THREE.BoxGeometry(7, 0.14, 2.2), 0, 0.07, -5.5),
    ], mats.std({ color: 0x8a7350, roughness: 1 }));
    if (dirt) this.group.add(dirt);
    // Cell pedestals + coil rings under the inst cells, and a bare-rod foot.
    const steel: THREE.BufferGeometry[] = [];
    for (const [cx, cz] of CELLS) {
      steel.push(part(new THREE.BoxGeometry(2.1, 0.14, 2.1), cx, 0.07, cz));
      steel.push(part(new THREE.CylinderGeometry(0.9, 1.0, 0.12, 12), cx, 0.36, cz));
    }
    steel.push(part(new THREE.CylinderGeometry(0.5, 0.6, 0.5, 10), BARE[0], 0.25, BARE[1]));
    steel.push(part(new THREE.BoxGeometry(3.2, 0.5, 0.9), -7.5, 0.25, -8.5));
    const steelMesh = merged(steel, mats.std({ color: 0x6a7280, roughness: 0.45, metalness: 0.6 }));
    if (steelMesh) this.group.add(steelMesh);
    // Three rods on a rack; each is its own group so it can travel to a target and rise.
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group();
      g.position.set(RACK[i][0], 0, RACK[i][1]);
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.3, 0.9), mats.std({ color: 0x3a4048, roughness: 0.6, metalness: 0.4 }));
      base.position.y = 0.15; base.castShadow = false;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 6, 8), mats.std({ color: 0xb8c0cc, roughness: 0.35, metalness: 0.8 }));
      pole.position.y = 1.35; pole.scale.y = 0.35; pole.castShadow = false;
      const tipMat = mats.uniqueBasic({ color: 0x9fd8ff });
      this.myMats.push(tipMat);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), tipMat);
      tip.position.y = 2.45; tip.scale.y = 0.35; tip.castShadow = false;
      g.add(base, pole, tip);
      g.userData.noBatch = true;
      this.group.add(g);
      this.rods.push({ group: g, pole, tip, tipMat, home: RACK[i], busy: false });
    }
    // Dressing: stall (offer point), lamp, floodlight, neon.
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: Math.PI, text: 'STORM CELLS', color: 0x2f8fd8 });
    props.add(this.group, 'lamp', { x: STALL[0], z: STALL[1] });
    props.add(this.group, 'floodlight', { x: -11, z: 9.5, rotY: 0.6 });
    props.add(this.group, 'neon', { x: 10, y: 4.2, z: -12.6, text: 'LIGHTNING ROD', color: 0x9fd8ff });
    props.add(this.group, 'crates', { x: 13.5, z: 8.5, rotY: 0.4, color: 0x2f8fd8 });
    props.add(this.group, 'barrels', { x: -13.5, z: -9, rotY: 0.3, color: 0x8a7a3a });
    for (let i = 0; i < 3; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.47 + i * 0.13));
        m.object.position.set(-6 + i * 5, 0, -4.2);
        m.object.rotation.y = i % 2 ? Math.PI : 0;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.watchers.push(m);
      } catch { /* place still stands */ }
    }
  }

  start() { this.tryStart(false); } // on-air test calls this with no arguments
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private setStorm(on: boolean) {
    const wx = (this.game as any).weather as { name?: string; setWeather?: (n: string, i?: boolean) => void } | undefined;
    if (!wx?.setWeather) return;
    try {
      if (on && this.wxHeld === null) { this.wxHeld = wx.name ?? 'clear'; wx.setWeather('storm', true); }
      else if (!on && this.wxHeld !== null) { wx.setWeather(this.wxHeld, false); this.wxHeld = null; }
    } catch { /* local clouds still read as a storm */ }
  }

  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('STORM CELLS CLOSED', 'Opens 17:00 - come back at dusk'); return; }
      if (!charge(this.game, PAY.petty, 'lightning rod shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME; this.selected = 0;
    this.charged = [false, false, false, false]; this.charges = 0; this.flawed = false;
    this.phase = 'idle'; this.phaseT = 0; this.rodIdx = -1;
    this.prevAxis = 0; this.axisCool = 0; this.lastSel = -1;
    this.hideStrikeFx();
    for (let i = 0; i < 4; i++) { this.cells.setColorAt(i, _col.setHex(CELL_COLOR)); this.glows.handles[i].setVisible(false); }
    this.setStorm(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'lightning-rod-bait', text: 'A/D picks a cell, hold at the stall to raise a rod and bait a strike' });
    this.game.hud.toast('STORM SHIFT', `A/D picks a cell - hold near it to raise a rod - ${RUN_TIME / 60} minutes, 4 charges to finish`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.phase = 'idle'; this.rodIdx = -1;
    for (const r of this.rods) { r.busy = false; r.group.position.set(r.home[0], 0, r.home[1]); r.pole.scale.y = 0.35; r.pole.position.y = 1.35; r.tip.scale.y = 0.35; r.tip.position.y = 2.45; }
    this.hideStrikeFx();
    this.setStorm(false);
    this.setHud('');
  }

  private hideStrikeFx() {
    this.strikeBeam?.setVisible(false);
    this.previewBeam?.setVisible(false);
    this.flashOrb?.setVisible(false);
  }

  private targetPos(): readonly [number, number] { return this.selected < 4 ? CELLS[this.selected] : BARE; }

  private raiseRod() {
    if (!this.active || this.phase !== 'idle' || this.rodIdx >= 0) return;
    const idx = this.rods.findIndex((r) => !r.busy);
    if (idx < 0) return;
    const [tx, tz] = this.targetPos();
    const rod = this.rods[idx];
    this.rodIdx = idx; rod.busy = true;
    this.fromX = rod.group.position.x; this.fromZ = rod.group.position.z;
    this.toX = tx; this.toZ = tz;
    this.phase = 'raising'; this.phaseT = 0;
    this.strikeAt = this.selected;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.35, position: _p.set(CX + tx, this.gy + 2, CZ + tz) });
  }

  private strike() {
    const [tx, tz] = this.strikeAt < 4 ? CELLS[this.strikeAt] : BARE;
    this.phase = 'striking'; this.phaseT = 0;
    this.previewBeam?.setVisible(false);
    this.strikeBeam?.setTRS(CX + tx, this.gy, CZ + tz, 0.35, 18, 0.35);
    this.strikeBeam?.setVisible(true);
    this.flashOrb?.set(CX + tx, this.gy + 6.4, CZ + tz, 1.4);
    this.flashOrb?.setVisible(true);
    this.game.bus.emit('thunder', { distance: 0, position: _p.set(CX + tx, this.gy + 6, CZ + tz) });
    if (this.strikeAt < 4 && !this.charged[this.strikeAt]) {
      this.charged[this.strikeAt] = true; this.charges++;
      this.cells.setColorAt(this.strikeAt, _col.setHex(CELL_HOT));
      this.glows.handles[this.strikeAt].setVisible(true);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lightning charged a cell' });
      this.game.hud.toast(`CELL ${this.charges}/4 CHARGED!`, `Strike hit - +${PAY.petty} dollars`);
    } else if (this.strikeAt < 4) {
      this.flawed = true;
      const lost = takeUpTo(this.game, PAY.petty, 'strike on a charged cell');
      this.game.hud.toast('ALREADY CHARGED!', lost > 0 ? `-${lost} dollars - pick an empty cell` : 'Pick an empty cell');
    } else {
      this.flawed = true;
      const lost = takeUpTo(this.game, PAY.petty, 'bare rod strike');
      this.game.wanted.addHeat(20);
      this.game.bus.emit('crime', { kind: 'lightning-bare-strike', heat: 20, position: _p.set(CX + tx, this.gy + 1, CZ + tz) });
      this.game.hud.toast('BARE STRIKE!', lost > 0 ? `-${lost} dollars - +20 heat - no cell under that rod` : 'No cell under that rod - +20 heat');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: this.strikeAt < 4 && !this.flawed ? 0.2 : 0.45, position: _p.set(CX + tx, this.gy + 2, CZ + tz) });
    if (this.charges >= 4) {
      const bonus = this.flawed ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount: bonus, reason: 'lightning rod shift complete' });
      this.game.hud.toast(this.flawed ? 'SHIFT DONE!' : 'FLAWLESS STORM!', `4 charges - +${bonus} dollars${this.flawed ? ' (a bare strike cost the bonus)' : ' - no bare strikes'}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'lightning-rod-bait' });
    }
  }

  private finishShift() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'lightning-rod-bait' });
    this.game.hud.toast('STORM OVER', `${this.charges}/4 charges - start a new shift at the stall`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private poseClouds() {
    const stormy = this.active || this.phase !== 'idle';
    for (let i = 0; i < 3; i++) this.puffs.set(i, CX - 8 + i * 8, this.gy + 15, CZ + 3 - i * 3, 9 + (i % 2) * 2, stormy ? 0.9 : 0.35);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.puffs.update(this.game.gfx);
    this.poseClouds();
    this.axisCool -= d;
    const ax = this.game.input.axis('KeyA', 'KeyD');
    if (this.active && this.phase === 'idle' && ax !== 0 && ax !== this.prevAxis && this.axisCool <= 0) {
      this.selected = (this.selected + (ax > 0 ? 1 : 5)) % 5;
      this.axisCool = 0.3;
    }
    this.prevAxis = ax;
    if (this.active) {
      this.timeLeft -= d;
      if (this.phase === 'raising' && this.rodIdx >= 0) {
        this.phaseT += d;
        const k = Math.min(1, this.phaseT / RAISE_TIME);
        const rod = this.rods[this.rodIdx];
        rod.group.position.set(this.fromX + (this.toX - this.fromX) * k, 0, this.fromZ + (this.toZ - this.fromZ) * k);
        const h = 0.35 + 0.65 * (1 - (1 - k) * (1 - k));
        rod.pole.scale.y = h; rod.pole.position.y = 0.3 + 3 * h; rod.tip.scale.y = h; rod.tip.position.y = 0.3 + 6.15 * h;
        if (k >= 1) { this.phase = 'waiting'; this.phaseT = 0; this.waitT = 1.4 + Math.random() * 1.3; }
      } else if (this.phase === 'waiting' && this.rodIdx >= 0) {
        this.phaseT += d;
        const [tx, tz] = this.targetPos();
        this.previewBeam?.setTRS(CX + tx, this.gy, CZ + tz, 0.18, 14, 0.18);
        this.previewBeam?.setVisible(true);
        if (this.phaseT >= this.waitT) this.strike();
      } else if (this.phase === 'striking') {
        this.phaseT += d;
        if (this.phaseT >= STRIKE_TIME) {
          this.strikeBeam?.setVisible(false);
          this.flashOrb?.setVisible(false);
          if (this.charges >= 4) this.stop(); else { this.phase = 'returning'; this.phaseT = 0; }
        }
      } else if (this.phase === 'returning' && this.rodIdx >= 0) {
        this.phaseT += d;
        const k = Math.min(1, this.phaseT / RETURN_TIME);
        const rod = this.rods[this.rodIdx];
        rod.group.position.set(this.toX + (rod.home[0] - this.toX) * k, 0, this.toZ + (rod.home[1] - this.toZ) * k);
        const h = 1 - 0.65 * k;
        rod.pole.scale.y = h; rod.pole.position.y = 0.3 + 3 * h; rod.tip.scale.y = h; rod.tip.position.y = 0.3 + 6.15 * h;
        if (k >= 1) { rod.busy = false; this.rodIdx = -1; this.phase = 'idle'; }
      }
      if (this.active && this.timeLeft <= 0) this.finishShift();
    }
    if (this.selected !== this.lastSel) {
      this.lastSel = this.selected;
      const [tx, tz] = this.targetPos();
      this.selRing?.set(CX + tx, this.gy + 0.08, CZ + tz, 1.4);
      this.selRing?.setColor(this.selected < 4 ? 0xffd23f : 0xff8a2a);
      this.selRing?.setVisible(this.active);
    }
    for (const w of this.watchers) if (dx * dx + dz * dz < 14400) w.update(d);
    if (!this.game.dead && !this.game.player.vehicle && !this.disposed) {
      const p = this.game.player.position;
      if ((p.x - (CX + STALL[0])) ** 2 + (p.z - (CZ + STALL[1])) ** 2 < 42) {
        const inter = (this.game as any).interact;
        if (!this.active) {
          if (this.open()) inter?.offer({
            id: 'lightning-rod-start', x: CX + STALL[0], y: this.gy + 1, z: CZ + STALL[1], r: 6.5, priority: 3,
            label: `Bait lightning - ${PAY.petty} dollars entry`,
            act: () => this.tryStart(true),
          });
        } else if (this.phase === 'idle') {
          const [tx, tz] = this.targetPos();
          inter?.offer({
            id: 'lightning-rod-raise', x: CX + tx, y: this.gy + 1, z: CZ + tz, r: 7, priority: 5, hold: 1.2,
            label: this.selected < 4 ? `Hold to raise a rod on cell ${this.selected + 1}` : 'Hold to raise a rod on bare ground (risky!)',
            act: () => this.raiseRod(),
          });
        }
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const where = this.phase === 'waiting' ? 'storm cloud gathering' : this.phase === 'idle' ? (this.selected < 4 ? `cell ${this.selected + 1} picked` : 'bare ground picked') : 'rod in the air';
      this.setHud(`LIGHTNING ${this.charges}/4 - ${where} - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, charges: this.charges, charged: [...this.charged], phase: this.phase, selected: this.selected, flawed: this.flawed, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setStorm(false);
    this.puffs.dispose();
    this.cells?.dispose();
    this.glows?.dispose();
    this.selRing?.remove();
    this.strikeBeam?.remove();
    this.previewBeam?.remove();
    this.flashOrb?.remove();
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).lightningRodBait;
  }

  private waitT = 2;
}
