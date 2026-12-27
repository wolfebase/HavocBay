import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { keyHint } from '../ui/KeyHint';

// S2530 Storm Bribe: pay the storm, keep the road dry. Greed against weather -
// each bid pushes the storm one step back, but waiting grows the payout and
// lets a cell flood. Flat lot south of the z=-492 road, ground y 0, 11:00-19:00.
const CX = 276, CZ = -502;
const NEAR = 300;
const RUN_S = 240;
const HOLD = 1.2;
const WX_LADDER = ['clear', 'overcast', 'rain', 'storm'] as const;

interface Cell { x: number; z: number; fuse: number; state: 'pending' | 'dry' | 'flooded' }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StormBribe implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private clouds!: InstBatch;
  private puddles!: InstBatch;
  private ring!: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ - 22, color: '#7fe8ff', size: 9 };
  private disposed = false;
  private running = false;
  private tLeft = 0;
  private elapsed = 0;
  private sel = 0;
  private prevAxis = 0;
  private floods = 0;
  private wxStep = 3;
  private savedWx = 'clear';
  private cells: Cell[] = [
    { x: CX - 9, z: CZ - 8, fuse: 42, state: 'pending' },
    { x: CX + 9, z: CZ - 8, fuse: 56, state: 'pending' },
    { x: CX - 9, z: CZ - 16, fuse: 70, state: 'pending' },
    { x: CX + 9, z: CZ - 16, fuse: 84, state: 'pending' },
  ];
  private vans: Vehicle[] = [];
  private dirty = true;

  constructor(private game: Game) {
    (game as any).stormBribe = this;
    this.group.name = 'storm-bribe';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.clouds = inst.batch('sphere', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(6, 3.2, 6) });
    this.clouds.visible = false; // clouds are run only
    this.puddles = inst.batch('disc', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(5.5, 5.5, 5.5) });
    this.ring = inst.add('ring', { x: this.cells[0].x, y: 0.06, z: this.cells[0].z, scale: 6.5, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnVan();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false); });
  }

  private build() {
    // Trodden ground 12 x 8 m: wobbly-edged patch, darker than the grass around it.
    const shape = new THREE.Shape();
    const hw = 6, hd = 4, seg = 6;
    shape.moveTo(-hw, -hd);
    for (let i = 1; i <= seg; i++) shape.lineTo(-hw + (2 * hw * i) / seg, -hd + Math.sin(i * 2.1) * 0.55);
    for (let i = 1; i <= seg; i++) shape.lineTo(hw + Math.cos(i * 1.7) * 0.5, -hd + (2 * hd * i) / seg);
    for (let i = 1; i <= seg; i++) shape.lineTo(hw - (2 * hw * i) / seg, hd + Math.sin(i * 1.9 + 1) * 0.55);
    for (let i = 1; i <= seg; i++) shape.lineTo(-hw + Math.cos(i * 2.3) * 0.5, hd - (2 * hd * i) / seg);
    const trod = new THREE.ShapeGeometry(shape);
    trod.rotateX(-Math.PI / 2);
    trod.translate(CX, 0.06, CZ - 12);
    this.geos.push(trod);
    const trodMesh = new THREE.Mesh(trod, mats.std({ color: 0x7a6a4a, roughness: 1 }));
    trodMesh.receiveShadow = true; trodMesh.castShadow = false;
    trodMesh.matrixAutoUpdate = false; trodMesh.updateMatrix();
    this.group.add(trodMesh);
    // One weather hut: timber walls, pitched roof, door and a rain gauge.
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(g.toNonIndexed());
    };
    const hx = CX + 13, hz = CZ - 20;
    tint(new THREE.BoxGeometry(3.4, 2.2, 2.6), 0x8a6a42, hx, 1.1, hz);
    tint(new THREE.BoxGeometry(3.8, 0.18, 3.0), 0x5a4630, hx, 2.3, hz);
    tint(new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6), 0x4a4a4a, hx - 1.7, 3.3, hz);
    tint(new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6), 0x4a4a4a, hx + 1.7, 3.3, hz);
    tint(new THREE.ConeGeometry(2.5, 0.9, 4), 0x4d4238, hx, 2.75, hz, Math.PI / 4);
    tint(new THREE.BoxGeometry(0.9, 1.8, 0.1), 0x3d2c1c, hx, 0.9, hz + 1.32);
    tint(new THREE.CylinderGeometry(0.09, 0.09, 1.4, 8), 0xb8c8d0, hx + 1.1, 0.7, hz + 1.45);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 22, rotY: 0, text: 'STORM BRIBE', color: 0x8a9ab0 });
  }

  private spawnVan() {
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 14, 0.9, CZ - 6), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.vans.push(v);
    } catch { /* no van this load - the lot still plays */ }
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 19;
  }

  private setWx(step: number) {
    this.wxStep = Math.max(0, Math.min(3, step));
    const wx = (this.game as any).weather;
    try { wx?.setWeather?.(WX_LADDER[this.wxStep], false); } catch { /* weather not ready */ }
  }

  private bidValue() { return PAY.petty + Math.floor(this.elapsed); }

  start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'storm bribe entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    const wx = (this.game as any).weather;
    this.savedWx = typeof wx?.name === 'string' ? wx.name : 'clear';
    this.running = true;
    this.tLeft = RUN_S; this.elapsed = 0; this.sel = 0; this.floods = 0;
    for (let i = 0; i < 4; i++) {
      this.cells[i].state = 'pending';
      this.cells[i].fuse = 42 + i * 14 + Math.random() * 10;
    }
    this.dirty = true;
    try { wx?.setWeather?.('storm', true); } catch { /* weather not ready */ }
    this.wxStep = 3;
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-bribe', text: 'Bid the storm cells back before they flood' });
    this.game.hud.toast('STORM BRIBE', `4 cells, 4 minutes - wait for a bigger pot, bid before a flood`);
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() { if (this.running) this.endRun(false); }

  private bid() {
    if (!this.running) return;
    const cell = this.cells[this.sel];
    if (!cell || cell.state !== 'pending') return;
    if (!charge(this.game, PAY.petty, 'storm bribe bid')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to bid`);
      return;
    }
    const pay = this.bidValue();
    cell.state = 'dry';
    this.setWx(this.wxStep - 1);
    this.dirty = true;
    this.game.bus.emit('cash', { amount: pay, reason: 'storm bribe dry cell' });
    this.game.hud.toast(`CELL ${this.sel + 1} KEPT DRY`, `-${PAY.petty} dollars bid, +${pay} dollars banked, storm pushed back`);
    this.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg');
    this.checkDone();
  }

  private floodCell(i: number) {
    const cell = this.cells[i];
    if (cell.state !== 'pending') return;
    cell.state = 'flooded';
    this.floods++;
    this.setWx(this.wxStep + 1);
    const lost = takeUpTo(this.game, PAY.petty, 'storm bribe flood');
    this.game.wanted?.addHeat?.(20);
    this.dirty = true;
    this.game.hud.toast(`CELL ${i + 1} FLOODED`, lost ? `-${lost} dollars, +20 heat, storm closes in` : '+20 heat, storm closes in');
    this.play('/assets/audio/kenney-interface-sounds/error_001.ogg');
    this.checkDone();
  }

  private resolved() { return this.cells.filter((c) => c.state !== 'pending').length; }

  private checkDone() {
    if (this.running && this.resolved() >= 4) this.endRun(this.floods < 3); // all four under water is no win
  }

  private endRun(allDone: boolean) {
    if (!this.running) return;
    this.running = false;
    this.dirty = true;
    const wx = (this.game as any).weather;
    try { wx?.setWeather?.(this.savedWx, false); } catch { /* weather not ready */ }
    if (allDone) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'storm bribe all cells' });
      let extra = '';
      if (this.floods === 0) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm bribe dry road' });
        extra = ` +${PAY.job} dollars dry road`;
      }
      this.game.hud.toast('ROAD STAYS DRY', `+${PAY.gig} dollars all 4 cells${extra}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'storm-bribe' });
    } else {
      this.game.hud.toast('STORM BRIBE OVER', this.floods ? `${this.floods} cell(s) flooded` : 'Time up - try again');
      this.game.bus.emit('mission', { kind: 'fail', id: 'storm-bribe' });
    }
    this.setHud('');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private refreshVisuals(t: number) {
    this.dirty = false;
    this.clouds.visible = this.running;
    for (let i = 0; i < 4; i++) {
      const cell = this.cells[i];
      _m.makeTranslation(cell.x, 16 + Math.sin(t * 0.7 + i * 1.7) * 1.2, cell.z);
      this.clouds.setMatrixAt(i, _m);
      _m.makeTranslation(cell.x, 0.06, cell.z);
      this.puddles.setMatrixAt(i, _m);
      this.puddles.handles[i]?.setVisible(cell.state === 'flooded');
      const col = cell.state === 'dry' ? 0x3cdc5a : cell.state === 'flooded' ? 0x35a8ff : this.running && i === this.sel ? 0xffd23f : 0x2a3d5c;
      this.clouds.setColorAt(i, _c.setHex(col));
      this.puddles.setColorAt(i, _c.setHex(0x2fa8c8));
    }
    this.ring.setVisible(this.running);
    if (this.running) this.ring.set(this.cells[this.sel].x, 0.06, this.cells[this.sel].z, 6.5);
  }

  private bobClouds(t: number) {
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.cells[i].x, 16 + Math.sin(t * 0.7 + i * 1.7) * 1.2, this.cells[i].z);
      this.clouds.setMatrixAt(i, _m);
    }
  }

  private play(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ - 12) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.dirty) this.refreshVisuals(this.game.time);
    else this.bobClouds(this.game.time);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (this.running) {
      this.tLeft -= d; this.elapsed += d;
      if (this.tLeft <= 0) { this.endRun(false); return; }
      for (let i = 0; i < 4; i++) {
        const cell = this.cells[i];
        if (cell.state === 'pending') {
          cell.fuse -= d;
          if (cell.fuse <= 0) this.floodCell(i);
        }
      }
      if (!this.running) return;
      // the cell one stands at, else the one that floods next
      let pick = -1, soon = Infinity;
      for (let i = 0; i < 4; i++) { const c = this.cells[i]; if (c.state !== 'pending') continue; if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 36) { pick = i; break; } if (c.fuse < soon) { soon = c.fuse; pick = i; } }
      if (pick >= 0 && pick !== this.sel) { this.sel = pick; this.dirty = true; }
      const cell = this.cells[this.sel];
      if (cell.state === 'pending') {
        interact?.offer({
          id: `storm-bribe-cell-${this.sel}`, x: cell.x, y: 1, z: cell.z, r: 6, priority: 7, hold: HOLD, vehicleOk: true,
          label: `Cell ${this.sel + 1} - ${keyHint('E', true)} bid ${PAY.petty} dollars, pays ${this.bidValue()} dollars, ${Math.ceil(cell.fuse)}s to flood`,
          act: () => this.bid(),
        });
      }
      // (no "end the run" prompt here: it stood on the start prompt, and one press too many threw the entry fee away)
      this.blip.x = cell.x; this.blip.z = cell.z;
      this.game.frameBlips.push(this.blip);
      const mins = Math.floor(this.tLeft / 60), secs = Math.ceil(this.tLeft % 60);
      this.setHud(`Cell ${this.sel + 1}/4 - ${this.resolved()} done, next bid pays ${this.bidValue()} dollars - ${mins}:${String(secs).padStart(2, '0')} left`);
    } else if (dist2 < 42 * 42 && !this.game.dead) {
      this.setHud(this.isOpen() ? `Storm Bribe - entry ${PAY.petty} dollars, 4 minutes` : 'Storm Bribe - open 11:00-19:00');
      if (this.isOpen()) {
        interact?.offer({
          id: 'storm-bribe-gantry', x: CX, y: 1, z: CZ - 22, r: 6, priority: 4, vehicleOk: true,
          label: `Start Storm Bribe - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      } else {
        interact?.offer({
          id: 'storm-bribe-closed', x: CX, y: 1, z: CZ - 22, r: 6, priority: 2, vehicleOk: true,
          label: 'Storm Bribe - open 11:00-19:00', act: () => this.game.hud.toast('STORM BRIBE', 'Opens 11:00, closes 19:00'),
        });
      }
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, sel: this.sel, resolved: this.resolved(), floods: this.floods, timeLeft: Math.max(0, Math.round(this.tLeft)), open: this.isOpen(), wxStep: this.wxStep, cells: this.cells.map((c) => c.state) };
  }

  dispose() {
    this.disposed = true;
    if (this.running) {
      this.running = false;
      try { (this.game as any).weather?.setWeather?.(this.savedWx, false); } catch { /* weather not ready */ }
    }
    this.setHud('');
    this.hud?.remove();
    for (const c of this.vans) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.vans.length = 0;
    this.clouds.dispose();
    this.puddles.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).stormBribe;
  }
}
