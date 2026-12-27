import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -130, CZ = -650; // was (-467, 581): the boat yard of ShipyardFittingsHeist stands there now
const NEAR = 300;
const START_X = CX - 62;
const LANE_Z = [-4.5, 0, 4.5];
const BLOCKS_X = [CX - 40, CX - 14, CX + 12, CX + 38];
const GOAL = 4;
const TIME_LIMIT = 360;
const SHIFT_EVERY = 8;
const BRIBE_COST = 50;
const OPEN_H = 12, CLOSE_H = 20;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();

interface Block {
  x: number; lane: number; prevLane: number; passed: boolean; lifted: boolean; hitCd: number;
}

export class RoadblockRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5340', size: 9 };
  private rings: InstBatch | null = null;
  private barriers: InstBatch | null = null;
  private blocks: Block[] = [];
  private spawnedCar: unknown = null;
  private running = false;
  private passed = 0;
  private left = TIME_LIMIT;
  private shiftAcc = 0;
  private shiftAnim = 0;
  private bribeLeft = 0;
  private prevX = 0;
  private prevLane = -1;
  private hasPrev = false;

  constructor(private game: Game) {
    (game as any).roadblockRoulette = this;
    this.group.name = 'roadblock-roulette';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return -0.4;
  }
  private open(): boolean {
    try { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; } catch { return true; }
  }
  private playSound(): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private build(): void {
    const gy = this.ground(CX, CZ);
    // Dressing: gantry over the start, BLOCK neon, side props kept off the drive line.
    props.add(this.group, 'gantry', { x: START_X + 4, y: this.ground(START_X + 4, CZ), z: CZ, rotY: Math.PI / 2, text: 'BLOCK RUN', color: 0xff5340 });
    props.add(this.group, 'neon', { x: START_X - 2, y: this.ground(START_X - 2, CZ) + 4.2, z: CZ - 8, text: 'BLOCK', color: 0xff5340 });
    props.add(this.group, 'cones', { x: CX + 52, y: this.ground(CX + 52, CZ), z: CZ + 9, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'crates', { x: START_X - 6, y: this.ground(START_X - 6, CZ), z: CZ - 9, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 54, y: this.ground(CX + 54, CZ), z: CZ - 9, color: 0xc8432a });
    props.add(this.group, 'floodlight', { x: START_X - 4, y: this.ground(START_X - 4, CZ), z: CZ + 9, color: 0xffd27a });
    props.add(this.group, 'lamp', { x: CX + 4, y: this.ground(CX + 4, CZ), z: CZ + 9.5, color: 0xffd27a });

    // Flat dirt course strip, merged once, kept level at the field height.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const x = CX - 55 + i * 27;
      const g = new THREE.BoxGeometry(27.4, 0.12, 15).toNonIndexed();
      g.translate(x, gy + 0.04, CZ);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a6f4d, roughness: 1 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Start / finish line paint, merged once.
    const paint: THREE.BufferGeometry[] = [];
    for (const lx of [START_X, CX + 52]) {
      const g = new THREE.BoxGeometry(0.5, 0.14, 14).toNonIndexed();
      g.translate(lx, gy + 0.1, CZ);
      paint.push(g);
    }
    const paintGeo = mergeGeometries(paint, false);
    paint.forEach((g) => g.dispose());
    if (paintGeo) {
      this.geos.push(paintGeo);
      const mesh = new THREE.Mesh(paintGeo, mats.basic({ color: 0xffd23f }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // One ring batch: start ring + one ring per roadblock.
    this.rings = inst.batch('ring', GOAL + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 1, 3.2) });
    _m.makeTranslation(START_X, gy + 0.12, CZ);
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _c.setHex(0xffd23f));
    for (let i = 0; i < GOAL; i++) {
      this.blocks.push({ x: BLOCKS_X[i], lane: i % 3, prevLane: i % 3, passed: false, lifted: false, hitCd: 0 });
      _m.makeTranslation(BLOCKS_X[i], gy + 0.12, CZ);
      this.rings.setMatrixAt(i + 1, _m);
      this.rings.setColorAt(i + 1, _c.setHex(0xff5340));
    }
    // One barrier batch (box instances) - the moving barriers.
    this.barriers = inst.batch('box', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(3.6, 1.05, 0.55) });
    for (let i = 0; i < GOAL; i++) this.placeBarrier(i);
  }

  private placeBarrier(i: number): void {
    if (!this.barriers) return;
    const b = this.blocks[i]; if (!b) return;
    if (b.passed || b.lifted) {
      _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(0, -10, 0);
      this.barriers.setMatrixAt(i, _m);
      return;
    }
    _e.set(0, Math.PI / 2, 0);
    _q.setFromEuler(_e);
    _p.set(b.x, this.ground(b.x, CZ + LANE_Z[b.lane]) + 0.55, CZ + LANE_Z[b.lane]);
    _s.set(1, 1, 1);
    _m.compose(_p, _q, _s);
    this.barriers.setMatrixAt(i, _m);
    this.barriers.setColorAt(i, _c.setHex(0xff5340));
  }

  busy(): boolean { return this.running; }

  start(): void {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('ROADBLOCK CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    const p = this.game.player?.position;
    if (!p) return;
    this.running = true; this.passed = 0; this.left = TIME_LIMIT;
    this.shiftAcc = 0; this.shiftAnim = 0; this.bribeLeft = 0;
    this.hasPrev = false; this.prevLane = -1;
    for (const b of this.blocks) { b.passed = false; b.lifted = false; b.hitCd = 0; b.prevLane = b.lane; }
    this.refreshRings();
    if (!this.game.player.vehicle) {
      try {
        const kind = 'sedan';
        const v = (this.game as any).spawnVehicle?.(kind, new THREE.Vector3(START_X, this.ground(START_X, CZ) + 0.9, CZ), Math.PI / 2, 0xff5340);
        if (v) { this.spawnedCar = v; try { v.input.handbrake = true; } catch { /* no input */ } }
      } catch { /* spawn fallback: drive your own car */ }
    }
    this.prevX = this.game.player.position.x;
    this.game.bus.emit('mission', { kind: 'start', id: 'roadblock-roulette', text: 'Pass 4 roadblocks in 6 minutes' });
    this.game.hud.toast('ROADBLOCK ROULETTE', 'Pick a lane, commit - barriers shift every 8 seconds');
    this.playSound();
  }

  private refreshRings(): void {
    if (!this.rings) return;
    for (let i = 0; i < GOAL; i++) this.rings.setColorAt(i + 1, _c.setHex(this.blocks[i].passed ? 0x3cdc5a : 0xff5340));
  }

  private shiftBarriers(): void {
    let any = false;
    for (let i = 0; i < GOAL; i++) {
      const b = this.blocks[i];
      if (b.passed || b.lifted) continue;
      const dir = Math.random() < 0.5 ? -1 : 1;
      let next = b.lane + dir;
      if (next < 0) next = 1; else if (next > 2) next = 1;
      if (next === b.lane) next = b.lane === 1 ? 0 : 1;
      b.prevLane = b.lane; b.lane = next; any = true;
      this.placeBarrier(i);
    }
    if (any) { this.shiftAnim = 2; this.bribeLeft = SHIFT_EVERY; this.game.hud.toast('BARRIER SHIFTED', 'The free lane is the one it just left'); }
  }

  private takeBribe(i: number): void {
    if (!this.running) return;
    const b = this.blocks[i]; if (!b || b.passed || b.lifted) return;
    if ((this.game.player.cash ?? 0) < BRIBE_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${BRIBE_COST} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -BRIBE_COST, reason: 'roadblock bribe' });
    b.lifted = true;
    this.placeBarrier(i);
    this.game.hud.toast('BRIBED', 'That block is lifted - drive through');
    this.playSound();
  }

  private hitBarrier(i: number): void {
    const b = this.blocks[i]; if (!b || b.hitCd > 0) return;
    b.hitCd = 3;
    try { (this.game as any).wanted?.addHeat?.(10); } catch { /* wanted optional */ }
    this.left = Math.max(0, this.left - 10);
    this.game.hud.toast('BARRIER HIT', '+10 heat, 10 seconds lost');
    this.playSound();
    if (this.left <= 0) this.fail();
  }

  private passBlock(i: number): void {
    const b = this.blocks[i]; if (!b || b.passed) return;
    b.passed = true; this.passed++;
    this.placeBarrier(i);
    this.refreshRings();
    this.game.hud.toast(`BLOCK ${this.passed} OF ${GOAL}`, b.lifted ? 'Bribed through' : 'Clean lane - keep going');
    this.playSound();
    if (this.passed >= GOAL) this.win();
  }

  private win(): void {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'roadblock roulette' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-roulette' });
    this.game.hud.toast('ALL FOUR BLOCKS', `+${PAY.big} dollars`);
    this.setHud('');
  }
  private fail(): void {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'roadblock-roulette' });
    this.game.hud.toast('TIME UP', 'Start again at the BLOCK gantry');
    this.setHud('');
  }
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(this.running ? `BLOCKS ${this.passed}/${GOAL} - ${Math.ceil(this.left)}s` : ''); return; }

    if (!this.running) {
      const nearStart = (p.x - START_X) ** 2 + (p.z - CZ) ** 2 < 36;
      if (nearStart && this.open()) {
        (this.game as any).interact?.offer({
          id: 'roadblock-roulette', x: START_X, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Run the blocks - ${PAY.big} dollars`, act: () => this.start(),
        });
        this.setHud('ROADBLOCK ROULETTE - pass 4 blocks, pick your lane');
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.fail(); return; }
    for (const b of this.blocks) if (b.hitCd > 0) b.hitCd -= d;
    if (this.shiftAnim > 0) this.shiftAnim -= d;
    if (this.bribeLeft > 0) this.bribeLeft -= d;

    // 1 Hz shift check, only in a run.
    this.shiftAcc += d;
    if (this.shiftAcc >= 1) {
      this.shiftAcc = 0;
      if (Math.floor(this.game.time) % SHIFT_EVERY === 0 && this.shiftAnim <= 0) this.shiftBarriers();
    }

    const lane = Math.abs(p.z - CZ) < 2.25 ? 1 : (p.z < CZ ? 0 : 2);
    if (this.hasPrev && lane !== this.prevLane && this.shiftAnim > 0) {
      let nearBlock = false;
      for (const b of this.blocks) if (!b.passed && Math.abs(p.x - b.x) < 30) nearBlock = true;
      if (nearBlock) {
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('LANE CHANGE MID-SHIFT', '10 seconds lost - commit to a lane');
        if (this.left <= 0) { this.fail(); return; }
      }
    }
    this.prevLane = lane;

    // Crossing a roadblock line.
    if (this.hasPrev) {
      for (let i = 0; i < GOAL; i++) {
        const b = this.blocks[i];
        if (b.passed) continue;
        const crossed = (this.prevX - b.x) * (p.x - b.x) < 0 || Math.abs(p.x - b.x) < 1.2 && Math.abs(this.prevX - b.x) >= 1.2;
        if (!crossed) continue;
        if (b.lifted || lane !== b.lane) this.passBlock(i);
        else this.hitBarrier(i);
        if (!this.running) return;
      }
    }
    this.prevX = p.x; this.hasPrev = true;

    // Bribe offer: only on the lane the barrier just left, only while fresh.
    if (this.bribeLeft > 0) {
      for (let i = 0; i < GOAL; i++) {
        const b = this.blocks[i];
        if (b.passed || b.lifted || b.prevLane === b.lane || lane !== b.prevLane) continue;
        if (Math.abs(p.x - b.x) > 14) continue;
        (this.game as any).interact?.offer({
          id: `roadblock-bribe-${i}`, x: b.x, y: 1, z: CZ + LANE_Z[b.prevLane], r: 6, priority: 4, vehicleOk: true,
          label: `Bribe - lift this block (${BRIBE_COST} dollars)`, act: () => this.takeBribe(i),
        });
      }
    }

    const next = this.blocks.find((b) => !b.passed);
    if (next) this.blip.x = next.x, this.blip.z = CZ + LANE_Z[next.lane], this.game.frameBlips.push(this.blip);
    this.setHud(`BLOCKS ${this.passed}/${GOAL} - ${Math.ceil(this.left)}s${this.shiftAnim > 0 ? ' - shifting!' : ''}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, passed: this.passed, left: Math.ceil(this.left),
      open: this.open(), blocks: this.blocks.map((b) => ({ x: b.x, lane: b.lane, passed: b.passed, lifted: b.lifted })),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    this.rings?.dispose(); this.rings = null;
    this.barriers?.dispose(); this.barriers = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    const v = this.spawnedCar as { destroyed?: boolean } | null;
    this.spawnedCar = null;
    if (v && !v.destroyed && this.game.player?.vehicle !== v) { try { this.game.removeVehicle(v as never); } catch { /* already gone */ } }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    delete (this.game as any).roadblockRoulette;
  }
}
