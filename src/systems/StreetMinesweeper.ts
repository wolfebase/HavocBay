/**
 * S1572 / S2212 - Street Minesweeper: count the cars, by ear.
 * Four 4x4 boards on the east sidewalk north of the -246 road, 11:00-19:00.
 * Ping a square: the desk tone rises as a live mine gets close (high on a mine,
 * mid next to one, low when clear). Ping the same square twice in 3 s for a
 * safe sweep - a mine is defused, a safe square opens, no -10 s. Stepping on
 * a square blind is the old way: a spike car costs 10 seconds and 10 heat.
 * Clearing a grid pays PAY.job; all four pays PAY.gig, unchanged.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 35, CZ = -640; // anchor / desk corner (11 m off both road lines)
const GX = 40; // board column centre (east sidewalk, 22 m off the road)
const CELL = 2.4, BOARDS = 4, RUN_SECONDS = 240, NEAR = 300;
const MINE_COUNTS = [1, 2, 1, 2]; // 6 spike cars in total, never more
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

interface Cell { mine: boolean; revealed: boolean; flagged: boolean; count: number; lastPing: number }
interface Board { cells: Cell[]; cleared: boolean; first: boolean }

export class StreetMinesweeper implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private boards: Board[] = [];
  private squares: InstBatch | null = null;
  private flagBatch: InstBatch | null = null;
  private frameGeo: THREE.BufferGeometry | null = null;
  private cars: Vehicle[] = [];
  private fallbackMeshes: THREE.Mesh[] = [];
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private played = 0;
  private cleared = 0;
  private pingFlash = -1;
  private pingFlashT = 0;
  private lastAutoPingIdx = -1;

  constructor(private game: Game) {
    (game as any).streetMinesweeper = this;
    this.group.name = 'street-minesweeper';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.squares = inst.batch('box', BOARDS * 16, { owner: this.group, base: new THREE.Matrix4().makeScale(CELL - 0.18, 0.14, CELL - 0.18), color: 0x3a4a66 });
    this.flagBatch = inst.batch('pole', BOARDS * 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.09, 1.1, 0.09), color: 0xffdd33 });
    for (let i = 0; i < BOARDS * 16; i++) { this.flagBatch.handles[i].setVisible(false); this.refreshSquare(i); }
    this.squares.visible = false;
    if (this.flagBatch) this.flagBatch.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'minesweeper', name: 'COUNT', glyph: 'C', bg: '#c0392b',
        rows: () => [
          { t: 'Street Minesweeper', s: this.active ? `Grids ${this.cleared}/4 - ${Math.ceil(this.timeLeft)}s left` : '11:00-19:00, count the spike cars', c: '#ffd23f' },
          { t: this.active ? 'Ping squares by ear' : 'Start a board', s: this.active ? 'Ping twice in 3s = safe sweep, blind step -10s' : `4 grids, ${PAY.job} per grid, ${PAY.gig} for all 4`, act: () => { if (!this.active) this.start(); } },
          { t: 'Boards', s: `${this.played} played`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private boardX(b: number): number { return GX + (b % 2) * 12.6; } // two by two
  private boardZ(b: number): number { return CZ + 7.8 + (b >> 1) * 12.6; } // first board north of the desk
  private cellXZ(idx: number): { x: number; z: number } {
    const b = Math.floor(idx / 16), r = Math.floor((idx % 16) / 4), c = idx % 4;
    return { x: this.boardX(b) - 4.8 + c * CELL + CELL / 2, z: this.boardZ(b) - 4.8 + r * CELL + CELL / 2 };
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (let b = 0; b < BOARDS; b++) {
      const z0 = this.boardZ(b) - 5.1, z1 = this.boardZ(b) + 5.1, gx = this.boardX(b), x0 = gx - 5.1, x1 = gx + 5.1;
      const t = 0.18, h = 0.1;
      const mk = (w: number, d: number, x: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, h / 2 + 0.01, z); parts.push(g); };
      mk(x1 - x0, t, gx, z0); mk(x1 - x0, t, gx, z1); mk(t, z1 - z0, x0, this.boardZ(b)); mk(t, z1 - z0, x1, this.boardZ(b));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.frameGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffd23f, roughness: 0.5, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX + 11, z: CZ - 3, rotY: Math.PI, text: 'COUNT', color: 0xffd23f });
    props.add(this.group, 'desk', { x: CX + 11, z: CZ - 1, rotY: Math.PI, text: 'COUNT' });
    props.add(this.group, 'cones', { x: CX + 8, z: CZ - 5, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'neon', { x: CX + 11, y: 4.2, z: CZ - 6.5, text: 'COUNT', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 14, z: CZ - 4, rotY: 0.35 });
    props.add(this.group, 'lamp', { x: CX + 13.5, z: CZ + 2 });
    props.add(this.group, 'stall', { x: CX + 11, z: CZ - 8, rotY: Math.PI, text: 'SPIKE CARS', color: 0xd8322a });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }
  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, boards: this.boards.length, cleared: this.cleared, timeLeft: Math.ceil(this.timeLeft), spikes: this.cars.length + this.fallbackMeshes.length, pinged: this.pingFlash }; }

  private refreshSquare(i: number) {
    if (!this.squares) return;
    const { x, z } = this.cellXZ(i);
    _m.makeTranslation(x, 0.07, z);
    this.squares.setMatrixAt(i, _m);
    const b = Math.floor(i / 16), cell = this.boards[b]?.cells[i % 16];
    let color = ((i % 4) + Math.floor((i % 16) / 4)) % 2 ? 0x3a4a66 : 0x46587a;
    if (cell?.revealed) color = cell.mine ? 0x8f1d1d : cell.count === 0 ? 0x9fb6c8 : cell.count === 1 ? 0x35a0ff : cell.count === 2 ? 0x35d65a : cell.count === 3 ? 0xff4444 : 0xffaa00;
    else if (cell?.flagged) color = 0xff7722;
    else if (i === this.pingFlash && this.game.time - this.pingFlashT < 3) color = 0x22d3ee;
    this.squares.setColorAt(i, _c.set(color));
    if (this.flagBatch) {
      this.flagBatch.handles[i].setVisible(!!cell?.flagged);
      if (cell?.flagged) { _m.makeTranslation(x + 0.7, 0.07, z - 0.7); this.flagBatch.setMatrixAt(i, _m); }
    }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    this.clearSpikes();
    this.boards = [];
    for (let b = 0; b < BOARDS; b++) {
      const cells: Cell[] = [];
      for (let i = 0; i < 16; i++) cells.push({ mine: false, revealed: false, flagged: false, count: 0, lastPing: -99 });
      const picks = new Set<number>();
      while (picks.size < MINE_COUNTS[b]) picks.add(Math.floor(Math.random() * 16));
      for (const p of picks) cells[p].mine = true;
      for (let i = 0; i < 16; i++) cells[i].count = this.countAround(cells, i);
      this.boards.push({ cells, cleared: false, first: true });
    }
    this.cleared = 0; this.timeLeft = RUN_SECONDS; this.played++;
    this.pingFlash = -1; this.lastAutoPingIdx = -1;
    if (this.squares) this.squares.visible = true;
    if (this.flagBatch) this.flagBatch.visible = true;
    for (let i = 0; i < 64; i++) this.refreshSquare(i);
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'street-minesweeper', text: 'Count the spike cars by ear - clear 4 grids' });
    this.game.hud.toast('COUNT BY EAR', 'Ping a square twice in 3s for a safe sweep - stepping blind on a mine costs 10s');
    this.playSound();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.pingFlash = -1; this.lastAutoPingIdx = -1;
    this.setHud('');
    this.clearSpikes();
    if (this.squares) this.squares.visible = false;
    if (this.flagBatch) this.flagBatch.visible = false;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'street-minesweeper' });
  }

  private countAround(cells: Cell[], idx: number): number {
    const r = Math.floor(idx / 4), c = idx % 4; let n = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < 4 && cc >= 0 && cc < 4 && cells[rr * 4 + cc].mine) n++;
    }
    return n;
  }

  private nearestSquare(): { idx: number; dist: number } | null {
    const p = this.game.player.position;
    let best = -1, bd = 1e9;
    for (let i = 0; i < 64; i++) {
      const { x, z } = this.cellXZ(i);
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best >= 0 ? { idx: best, dist: Math.sqrt(bd) } : null;
  }

  private nearestMineCells(board: Board, local: number): number {
    const r = Math.floor(local / 4), c = local % 4; let best = 99;
    for (let i = 0; i < 16; i++) if (board.cells[i].mine && !board.cells[i].revealed) best = Math.min(best, Math.max(Math.abs(Math.floor(i / 4) - r), Math.abs((i % 4) - c)));
    return best === 99 ? 99 : best;
  }

  // Ping: first ping plays a rising tone (high on a live mine, mid next to
  // one, low when clear). Second ping on the same square within 3 s sweeps
  // it safe: a mine is defused, a safe square opens - never the -10 s hit.
  private ping(idx: number) {
    const board = this.boards[Math.floor(idx / 16)], cell = board?.cells[idx % 16];
    if (!board || !cell || cell.revealed || cell.flagged) return;
    const now = this.game.time;
    if (cell.lastPing >= 0 && now - cell.lastPing < 3) { cell.lastPing = -99; this.safeSweep(idx); return; }
    cell.lastPing = now; this.pingFlash = idx; this.pingFlashT = now; this.refreshSquare(idx);
    this.pingTone(idx, cell);
  }

  private pingTone(idx: number, cell: Cell) {
    const { x, z } = this.cellXZ(idx);
    const f0 = cell.mine ? 540 : cell.count > 0 ? 360 : 170;
    const f1 = cell.mine ? 1240 : cell.count > 0 ? 640 : 150;
    const vol = cell.mine ? 0.32 : cell.count > 0 ? 0.26 : 0.2;
    try {
      const eng = (this.game as any).audio?.eng as { ctx?: AudioContext | null; bus?: (n: string) => AudioNode; makePanner?: (x: number, y: number, z: number, h: boolean) => PannerNode } | undefined;
      const ctx = eng?.ctx;
      if (ctx && ctx.state === 'running' && eng.bus && eng.makePanner) {
        const t = ctx.currentTime;
        const os = ctx.createOscillator(); os.type = 'sine';
        os.frequency.setValueAtTime(f0, t); os.frequency.exponentialRampToValueAtTime(f1, t + 0.22);
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
        const p = eng.makePanner(x, 1, z, false); os.connect(g); g.connect(p); p.connect(eng.bus('sfx'));
        os.start(t); os.stop(t + 0.3);
        os.onended = () => { try { g.disconnect(); p.disconnect(); } catch { /* already gone */ } };
        return;
      }
    } catch { /* fall through to the sampled ping */ }
    this.playSound(vol + 0.15, cell.mine ? 1.7 : cell.count > 0 ? 1.15 : 0.7);
  }

  // Automatic approach cue: entering a new square plays a soft tone that
  // rises as the nearest live mine on the board gets closer (0 = this square).
  private autoPing(idx: number) {
    if (idx === this.lastAutoPingIdx) return;
    this.lastAutoPingIdx = idx;
    const board = this.boards[Math.floor(idx / 16)], cell = board?.cells[idx % 16];
    if (!board || !cell || cell.revealed || cell.flagged) return;
    const d = this.nearestMineCells(board, idx % 16);
    const f0 = d === 0 ? 820 : d === 1 ? 620 : d === 2 ? 420 : 260;
    const f1 = d === 0 ? 1180 : d === 1 ? 840 : d === 2 ? 520 : 250;
    try {
      const eng = (this.game as any).audio?.eng as { ctx?: AudioContext | null; bus?: (n: string) => AudioNode; makePanner?: (x: number, y: number, z: number, h: boolean) => PannerNode } | undefined;
      const ctx = eng?.ctx; if (!ctx || ctx.state !== 'running' || !eng.bus || !eng.makePanner) return;
      const { x, z } = this.cellXZ(idx);
      const t = ctx.currentTime;
      const os = ctx.createOscillator(); os.type = 'sine';
      os.frequency.setValueAtTime(f0, t); os.frequency.exponentialRampToValueAtTime(f1, t + 0.16);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.1, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      const p = eng.makePanner(x, 1, z, false); os.connect(g); g.connect(p); p.connect(eng.bus('sfx'));
      os.start(t); os.stop(t + 0.24);
      os.onended = () => { try { g.disconnect(); p.disconnect(); } catch { /* already gone */ } };
    } catch { /* approach cue is optional */ }
  }

  private safeSweep(idx: number) {
    const b = Math.floor(idx / 16), local = idx % 16, board = this.boards[b];
    const cell = board?.cells[local];
    if (!board || !cell || cell.revealed) return;
    board.first = false; this.pingFlash = -1;
    if (cell.mine) {
      cell.revealed = true; this.refreshSquare(idx);
      this.game.hud.toast('DEFUSED BY PING', 'Ping twice in 3s - no 10s loss, no heat');
      this.playSound(0.5, 1.4);
    } else {
      this.reveal(idx);
      this.game.hud.toast('SAFE SWEEP', cell.count ? `${cell.count} spike car${cell.count > 1 ? 's' : ''} next to it` : 'Clear - no spike cars next to it');
      this.playSound(0.45, 1.1);
    }
    this.checkBoard(b);
  }

  private step(idx: number) {
    const b = Math.floor(idx / 16), local = idx % 16, board = this.boards[b];
    const cell = board.cells[local];
    if (!board || cell.revealed || cell.flagged) return;
    if (board.first && cell.mine) this.relocateMine(board, local);
    board.first = false;
    if (cell.mine) { this.hitMine(idx); return; }
    this.reveal(idx);
    this.game.hud.toast('SQUARE OPEN', cell.count ? `${cell.count} spike car${cell.count > 1 ? 's' : ''} next to it` : 'Clear - no spike cars next to it');
    this.checkBoard(b);
  }

  private relocateMine(board: Board, from: number) {
    const safe: number[] = [];
    for (let i = 0; i < 16; i++) if (!board.cells[i].mine && i !== from && this.countAround(board.cells, i) === 0) safe.push(i);
    const to = safe.length ? safe[Math.floor(Math.random() * safe.length)] : board.cells.findIndex((c, i) => !c.mine && i !== from);
    if (to < 0) return;
    board.cells[from].mine = false; board.cells[to].mine = true;
    for (let i = 0; i < 16; i++) board.cells[i].count = this.countAround(board.cells, i);
  }

  private reveal(idx: number) {
    const b = Math.floor(idx / 16), local = idx % 16, board = this.boards[b];
    const stack = [idx];
    while (stack.length) {
      const cur = stack.pop()!, cb = Math.floor(cur / 16), cl = cur % 16, cell = board.cells[cl];
      if (cell.revealed || cell.flagged || cell.mine) continue;
      cell.revealed = true; this.refreshSquare(cur);
      if (cell.count === 0) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const rr = Math.floor(cl / 4) + dr, cc = (cl % 4) + dc;
        if (rr >= 0 && rr < 4 && cc >= 0 && cc < 4) { const n = cb * 16 + rr * 4 + cc; if (!board.cells[rr * 4 + cc].revealed) stack.push(n); }
      }
    }
  }

  private toggleFlag(idx: number) {
    const cell = this.boards[Math.floor(idx / 16)]?.cells[idx % 16];
    if (!cell || cell.revealed) return;
    cell.flagged = !cell.flagged;
    this.refreshSquare(idx);
    this.game.hud.toast(cell.flagged ? 'SUSPECT FLAGGED' : 'FLAG REMOVED', cell.flagged ? 'Count around it - is it really a spike car?' : 'Square is open to step on again');
    this.playSound(0.35);
  }

  private hitMine(idx: number) {
    const b = Math.floor(idx / 16), cell = this.boards[b].cells[idx % 16];
    cell.revealed = true; cell.flagged = false;
    this.refreshSquare(idx);
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
    const { x, z } = this.cellXZ(idx);
    this.spawnSpike(x, z, Math.random() * Math.PI * 2);
    this.game.hud.toast('SPIKE CAR!', '-10 seconds and +10 heat - count first next time');
    this.game.bus.emit('mission', { kind: 'objective', id: 'street-minesweeper', text: `Spike car hit - ${Math.ceil(this.timeLeft)}s left` });
  }

  private checkBoard(b: number) {
    const board = this.boards[b];
    if (board.cleared || board.cells.some((c) => !c.mine && !c.revealed)) return;
    board.cleared = true; this.cleared++;
    for (let i = 0; i < 16; i++) if (board.cells[i].mine) { const { x, z } = this.cellXZ(b * 16 + i); this.spawnSpike(x, z, Math.PI / 4 * i); }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'minesweeper grid cleared' });
    this.game.hud.toast(`GRID ${this.cleared}/4 CLEARED`, `+${PAY.job} dollars`);
    this.playSound();
    if (this.cleared >= BOARDS) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'minesweeper gig' });
      this.game.hud.toast('ALL FOUR COUNTED', `+${PAY.gig} dollars - gig banked`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'street-minesweeper' });
      this.active = false; this.setHud('');
    }
  }

  private spawnSpike(x: number, z: number, yaw: number) {
    if (this.cars.length + this.fallbackMeshes.length >= 6) return;
    try {
      const sv = (this.game as any).spawnVehicle;
      if (typeof sv === 'function') {
        const kind = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';
        const v = sv.call(this.game, kind, _v.set(x, 0.9, z), yaw, 0xd8322a) as Vehicle;
        if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; this.cars.push(v); return; }
      }
    } catch { /* fall through to procedural */ }
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.7, 0.5, 3.4).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.5, 0.5, 1.6).toNonIndexed(); cab.translate(0, 1.05, -0.2); parts.push(cab);
    for (const s of [-1, 1]) for (const f of [-1, 1]) {
      const spike = new THREE.ConeGeometry(0.12, 0.7, 6).toNonIndexed(); spike.rotateX(Math.PI); spike.translate(s * 0.55, 0.35, f * 1.4); parts.push(spike);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.fallbackGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8322a, roughness: 0.4, metalness: 0.5 }));
    mesh.position.set(x, 0, z); mesh.rotation.y = yaw; mesh.castShadow = false;
    this.fallbackMeshes.push(mesh); this.group.add(mesh);
  }

  private clearSpikes() {
    for (const v of this.cars) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.cars.length = 0;
    for (const m of this.fallbackMeshes) this.group.remove(m);
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackMeshes.length = 0; this.fallbackGeos.length = 0;
  }

  private playSound(vol = 0.5, rate = 1) {
    try { const a = (this.game as any).audio; if (a && typeof a.play === 'function') a.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, rate, position: _v.set(CX, 1, CZ) }); } catch { /* no audio */ }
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
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.game.hud.toast('OUT OF TIME', `${this.cleared}/4 grids cleared`);
        this.game.bus.emit('mission', { kind: 'fail', id: 'street-minesweeper' });
        this.stop(); return;
      }
      const b = this.boards.findIndex((bd) => !bd.cleared);
      if (b >= 0) { this.blip.x = this.boardX(b); this.blip.z = this.boardZ(b); this.game.frameBlips.push(this.blip); }
      if (this.pingFlash >= 0 && this.game.time - this.pingFlashT >= 3) { this.refreshSquare(this.pingFlash); this.pingFlash = -1; }
      this.setHud(`COUNT ${this.cleared}/4 - ${Math.ceil(this.timeLeft)}s - ping x2 safe, blind step -10s`);
      if (onFoot) {
        const n = this.nearestSquare();
        if (n && n.dist < 2.4) {
          this.autoPing(n.idx);
          const cell = this.boards[Math.floor(n.idx / 16)]?.cells[n.idx % 16];
          if (cell && !cell.revealed) {
            if (cell.flagged) (this.game as any).interact?.offer({ id: `ms-unflag-${n.idx}`, x: p.x, y: 1, z: p.z, r: 2.4, priority: 4, label: 'Unflag square', act: () => this.toggleFlag(n.idx) });
            else if (n.dist < 0.5) (this.game as any).interact?.offer({ id: `ms-step-${n.idx}`, x: p.x, y: 1, z: p.z, r: 1.4, priority: 4, label: 'Step blind on square', act: () => this.step(n.idx) });
            else if (n.dist < 2.0) (this.game as any).interact?.offer({ id: `ms-ping-${n.idx}`, x: p.x, y: 1, z: p.z, r: 2.0, priority: 4, label: cell.lastPing >= 0 && this.game.time - cell.lastPing < 3 ? 'Ping again - safe sweep' : 'Ping square', act: () => this.ping(n.idx) });
            else (this.game as any).interact?.offer({ id: `ms-flag-${n.idx}`, x: p.x, y: 1, z: p.z, r: 2.4, priority: 4, label: 'Flag suspect square', act: () => this.toggleFlag(n.idx) });
          }
        }
      }
    } else {
      if (this.openHours()) {
        this.blip.x = CX + 11; this.blip.z = CZ - 1; this.game.frameBlips.push(this.blip);
        if (onFoot && (p.x - (CX + 11)) ** 2 + (p.z - (CZ - 1)) ** 2 < 36) {
          (this.game as any).interact?.offer({ id: 'minesweeper-start', x: CX + 11, y: 1, z: CZ - 1, r: 4, priority: 4, label: `Start COUNT - 4 grids, ${PAY.job} each`, act: () => this.start() });
          this.setHud('COUNT: ping a square twice in 3s to sweep it safe');
        } else this.setHud('');
      } else this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearSpikes();
    this.game.gfx.scene.remove(this.group);
    if (this.frameGeo) this.frameGeo.dispose();
    this.squares?.dispose(); this.flagBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).streetMinesweeper;
  }
}
