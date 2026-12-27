/**
 * S1574 - Car Chess: move, capture, checkmate the block.
 * A 4x4 board of squares on a flat open field at (540, -560), off the street grid. The fun is a board you
 * drive on: drive (or walk) to a highlighted adjacent square and take it, capture
 * rival cars for PAY.job, clear all four pawns, then take the king square to
 * checkmate for PAY.gig. You think two moves ahead - rivals step toward you after
 * every move and can check you back to your home square. 4 minutes, hours 12-19.
 * S1785 heat tags: the car you capture in is the piece. A police car captures
 * two squares away but adds 15 heat; a civilian car (or on foot) captures one
 * square with no heat. A fixed cop car watches row 3 / column 3 - a capture
 * landing there is in check and costs 10 s. Start spawns one police and one
 * civilian fleet car by home square, so you pick the piece for each capture.
 * S1824 en passant: a rival next to you slips past to two squares away - take
 * it two squares away for double pay, no heat, no check cost, until your move.
 * S1943 knight move: an L-shape (two squares one way, one square at a right
 * angle) that jumps over every square in between - rivals, the guarded king
 * and the cop square alike - so a car blocked on a straight line can plan
 * two knight moves ahead and land where no straight move can reach.
 * S1992 rival clock: 20 s per player move. If it runs out the rival makes a
 * free move toward your home square and the clock resets; a capture made with
 * over 15 s still on the clock pays PAY.job twice, so you move fast when safe
 * and slow when the knight route is worth it. Your own move resets the clock.
 * At most 8 cars, one square batch, one blip, checks only on offers.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 540, CZ = -560, SP = 12, NEAR = 300, RUN_SECONDS = 240;
const HOME_R = 3, HOME_C = 0;
const COP_R = 3, COP_C = 3; // fixed cop square: watches its whole row and column
const POLICE_HEAT = 15, CHECK_COST = 10;
const HEAT_HOT = 55, HEAT_CLEAR = 35, HEAT_COOL = 12; // %: overheated at >=55, moves blocked until <=35 (1 Hz cooling)
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

interface Rival { r: number; c: number; prevR: number; prevC: number; king: boolean; alive: boolean; vehicle: Vehicle | null; mark: InstHandle | null }

export class CarChess implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private pr = HOME_R; private pc = HOME_C;
  private captures = 0;
  private rivals: Rival[] = [];
  private squares: InstBatch | null = null;
  private targetRings: InstHandle[] = [];
  private kingRing: InstHandle | null = null;
  private shieldRing: InstHandle | null = null;
  private copRing: InstHandle | null = null;
  private clockRing: InstHandle | null = null;
  private rivalClock = 20; private fastCaptures = 0; private clockMoves = 0;
  private lastClockBucket = -1; private lastClockPos = '';
  private copCar: Vehicle | null = null;
  private copMark: InstHandle | null = null;
  private fleet: Vehicle[] = [];
  private policeCaptures = 0; private civilianCaptures = 0; private heatAdded = 0; private checkHits = 0;
  private enPassantCaptures = 0; private epR = -1; private epC = -1; private epRival: Rival | null = null;
  private knightUsed = false;
  private knightMoves = 0; private knightCaptures = 0;
  private shieldCharges = 0;
  private jumps = 0;
  private jumpedOverKing = false;
  private engineHeat = 0; private overheated = false; private heatAcc = 0; private heatMoves = 0;
  private geo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private games = 0; private wins = 0;

  constructor(private game: Game) {
    (game as any).carChess = this;
    this.group.name = 'car-chess';
    this.runGroup.name = 'car-chess-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.squares = inst.batch('disc', 16, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(5.2, 1, 5.2), color: 0x8a6a48 });
    for (let i = 0; i < 16; i++) {
      _m.makeTranslation(this.sqX(i % 4), 0.14, this.sqZ((i / 4) | 0));
      this.squares.setMatrixAt(i, _m);
      this.squares.setColorAt(i, _c.set(((i % 4) + ((i / 4) | 0)) % 2 ? 0x8a6a48 : 0x6e5236));
    }
    for (let i = 0; i < 16; i++) {
      this.targetRings.push(inst.add('ring', { x: CX, y: 0.15, z: CZ, scale: 5.6, color: 0xffd23f, owner: this.runGroup, visible: false }));
    }
    this.kingRing = inst.add('ring', { x: this.sqX(1), y: 0.15, z: this.sqZ(1), scale: 5.6, color: 0xff4444, owner: this.runGroup, visible: false });
    this.shieldRing = inst.add('ring', { x: this.sqX(HOME_C), y: 0.16, z: this.sqZ(HOME_R), scale: 6.4, color: 0x35d6ff, owner: this.runGroup, visible: false });
    this.copRing = inst.add('ring', { x: this.sqX(COP_C), y: 0.15, z: this.sqZ(COP_R), scale: 6.4, color: 0x2244ff, owner: this.runGroup, visible: false });
    this.clockRing = inst.add('ring', { x: CX, y: 0.15, z: CZ, scale: 7.4, color: 0x33ff66, owner: this.runGroup, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'carchess', name: 'CAR CHESS', glyph: 'C', bg: '#7a3fd8',
        rows: () => [
          { t: 'Car Chess', s: this.active ? `${this.captures}/4 captures - ${Math.ceil(this.timeLeft)}s left - rival clock ${Math.ceil(this.rivalClock)}s${this.rivalClock > 15 ? ' FAST x2' : ''} - heat +${this.heatAdded} - engine ${Math.round(this.engineHeat)}%${this.overheated ? ' HOT: WAIT TO COOL' : ''}` : '12:00-19:00, 4x4 board at 540, -560', c: '#ffd23f' },
           { t: this.active ? 'Drive to a glowing square' : 'Start a game', s: this.active ? (this.epActive() ? 'EN PASSANT open - two squares, double, clean' : `${this.pieceKind()} piece - police +${POLICE_HEAT} heat / 2 squares, civilian clean / 1 square - KNIGHT: L-shape 2+1, jumps over blockers - rival slips past: double, clean - cop row+col -${CHECK_COST}s`) : `${PAY.job} per capture, ${PAY.gig} for checkmate, knight L-shape jumps blockers`, act: () => { if (!this.active) this.start(); } },
          { t: 'Games', s: `${this.games} played - ${this.wins} checkmates`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private sqX(c: number) { return CX + (c - 1.5) * SP; }
  private sqZ(r: number) { return CZ + (r - 1.5) * SP; }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 19; }
  busy(): boolean { return this.active; }
  /** The piece is the car you are in: police kinds reach two squares, everything else (incl. on foot) is civilian. */
  private pieceKind(): 'police' | 'civilian' {
    const v = this.game.player.vehicle;
    return v && !v.destroyed && (v.kind === 'police' || v.kind === 'tractor-police') ? 'police' : 'civilian';
  }
  /** Cop square (COP_R, COP_C) watches its row and column; its own square is not a capture target. */
  private isWatched(r: number, c: number): boolean { return (r === COP_R || c === COP_C) && !(r === COP_R && c === COP_C); }
  private isPoliceCapture(r: number, c: number): boolean {
    if (this.pieceKind() !== 'police' || r < 0 || r > 3 || c < 0 || c > 3) return false;
    if (Math.max(Math.abs(r - this.pr), Math.abs(c - this.pc)) !== 2) return false;
    const rv = this.rivalAt(r, c);
    return !!rv && !(rv.king && this.captures < 4);
  }
  private epActive(): boolean { return this.active && this.epRival?.alive === true && this.epRival.r === this.epR && this.epRival.c === this.epC; }
  private isEnPassant(r: number, c: number): boolean {
    return this.epActive() && r === this.epR && c === this.epC
      && Math.max(Math.abs(r - this.pr), Math.abs(c - this.pc)) === 2
      && !(this.epRival!.king && this.captures < 4);
  }
  private clearEp() { this.epR = this.epC = -1; this.epRival = null; }
  /** Engine heat cost of a move: quiet moves are cheap, big moves (captures, knights, police) are not. */
  private moveHeatCost(jump: boolean, policeCap: boolean, ep: boolean, knight: boolean, rv: Rival | null): number {
    if (ep) return 20;
    if (policeCap) return 34;
    if (knight || jump) return 28;
    return rv ? 22 : 10;
  }
  private heatWait(): number { return Math.max(1, Math.ceil((this.engineHeat - HEAT_CLEAR) / HEAT_COOL)); }

  private build() {
    // Run-only stamped-earth board: 48 x 48 m, two browns, faint grooves between
    // squares. Invisible until a game starts; the meadow stays bare otherwise.
    const parts: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(48, 0.12, 48).toNonIndexed(); slab.translate(CX, 0.06, CZ); parts.push(slab);
    for (const off of [-12, 0, 12]) {
      const v = new THREE.BoxGeometry(0.3, 0.05, 48).toNonIndexed(); v.translate(CX + off, 0.13, CZ); parts.push(v);
      const h = new THREE.BoxGeometry(48, 0.05, 0.3).toNonIndexed(); h.translate(CX, 0.13, CZ + off); parts.push(h);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7a6248, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      this.runGroup.add(mesh);
    }
    // One wooden chess piece, 2 m high, by the sign: the only marker when idle.
    const pieceParts: THREE.BufferGeometry[] = [];
    const base = new THREE.CylinderGeometry(0.38, 0.42, 0.16, 12).toNonIndexed(); base.translate(CX - 9, 0.08, CZ + 30); pieceParts.push(base);
    const stem = new THREE.CylinderGeometry(0.17, 0.26, 1.1, 12).toNonIndexed(); stem.translate(CX - 9, 0.71, CZ + 30); pieceParts.push(stem);
    const collar = new THREE.CylinderGeometry(0.32, 0.32, 0.14, 12).toNonIndexed(); collar.translate(CX - 9, 1.32, CZ + 30); pieceParts.push(collar);
    const head = new THREE.SphereGeometry(0.3, 14, 10).toNonIndexed(); head.translate(CX - 9, 1.72, CZ + 30); pieceParts.push(head);
    const knob = new THREE.CylinderGeometry(0.09, 0.13, 0.22, 10).toNonIndexed(); knob.translate(CX - 9, 1.98, CZ + 30); pieceParts.push(knob);
    const pieceGeo = mergeGeometries(pieceParts, false);
    pieceParts.forEach((g) => g.dispose());
    if (pieceGeo) {
      const piece = new THREE.Mesh(pieceGeo, mats.std({ color: 0x8a6a42, roughness: 0.75 }));
      piece.name = 'chess-piece'; piece.castShadow = false; this.group.add(piece);
    }
    // Dressing in the field off the street grid (x > 501): one sign, no neon.
    props.add(this.group, 'sign', { x: CX + 9, z: CZ + 30, rotY: Math.PI, text: 'CHESS', color: 0x8a6a42 });
    props.add(this.group, 'cones', { x: CX + 10, z: CZ + 25, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 10, z: CZ + 25, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ - 18 });
    props.add(this.group, 'crates', { x: CX - 9, z: CZ - 18, rotY: 0.4 });
    props.add(this.group, 'bench', { x: CX + 9, z: CZ - 11, rotY: -Math.PI / 2 });
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    if (typeof (this.game as any).spawnVehicle !== 'function') return null;
    const v = (this.game as any).spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sedan', new THREE.Vector3(x, 0.9, z), yaw, color) as Vehicle;
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    return v;
  }

  private place(v: Vehicle | null, x: number, z: number, yaw: number) {
    if (!v || v.destroyed) return;
    try {
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
  }

  private clearRivals() {
    for (const rv of this.rivals) {
      if (rv.vehicle && !rv.vehicle.destroyed && this.game.player.vehicle !== rv.vehicle) {
        try { this.game.removeVehicle(rv.vehicle); } catch { /* already gone */ }
      }
      if (rv.mark) { rv.mark.remove(); rv.mark = null; }
    }
    this.rivals.length = 0;
  }

  private clearFleet() {
    for (const v of this.fleet) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.fleet.length = 0;
    if (this.copCar && !this.copCar.destroyed && this.game.player.vehicle !== this.copCar) { try { this.game.removeVehicle(this.copCar); } catch { /* already gone */ } }
    this.copCar = null;
    if (this.copMark) { this.copMark.remove(); this.copMark = null; }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('CAR CHESS CLOSED', 'Opens 12:00-19:00'); return; }
    this.clearRivals(); this.clearFleet();
    // Cop watcher: fixed police car on (COP_R, COP_C), not a capture target - it only watches.
    this.copCar = this.spawn('police', this.sqX(COP_C), this.sqZ(COP_R), 0, 0x3355cc);
    if (!this.copCar) this.copMark = inst.add('box', { x: this.sqX(COP_C), y: 0.8, z: this.sqZ(COP_R), sx: 3.6, sy: 1.2, sz: 1.9, color: 0x3355cc, owner: this.group });
    // Mixed fleet by home square: police reaches two squares (+15 heat), civilian is clean.
    const copFleet = this.spawn('police', this.sqX(HOME_C) - 10, this.sqZ(HOME_R), 0, 0x3355cc);
    if (copFleet) this.fleet.push(copFleet);
    const civFleet = this.spawn('sedan', this.sqX(HOME_C), this.sqZ(HOME_R) + 10, 0, 0x2a6fd8);
    if (civFleet) this.fleet.push(civFleet);
    const setup: [number, number, boolean, number][] = [
      [0, 0, false, 0xff4444], [0, 2, false, 0xff6644], [0, 3, false, 0xff4444],
      [1, 0, false, 0xff6644], [1, 1, true, 0xcc33ff],
    ];
    for (const [r, c, king, col] of setup) {
      const v = this.spawn(king ? 'sports' : 'sedan', this.sqX(c), this.sqZ(r), 0, col);
      let mark: InstHandle | null = null;
      if (!v) mark = inst.add('box', { x: this.sqX(c), y: 0.8, z: this.sqZ(r), sx: 3.6, sy: 1.2, sz: 1.9, color: col, owner: this.group });
      this.rivals.push({ r, c, prevR: r, prevC: c, king, alive: true, vehicle: v, mark });
    }
    this.pr = HOME_R; this.pc = HOME_C; this.captures = 0; this.timeLeft = RUN_SECONDS;
    this.knightUsed = false; this.knightMoves = 0; this.knightCaptures = 0; this.shieldCharges = 1; this.jumps = 0; this.jumpedOverKing = false;
    this.policeCaptures = 0; this.civilianCaptures = 0; this.heatAdded = 0; this.checkHits = 0;
    this.enPassantCaptures = 0; this.clearEp();
    this.rivalClock = 20; this.fastCaptures = 0; this.clockMoves = 0; this.lastClockBucket = -1; this.lastClockPos = '';
    this.engineHeat = 0; this.overheated = false; this.heatAcc = 0; this.heatMoves = 0;
    this.active = true; this.games++;
    this.refresh();
    this.game.bus.emit('mission', { kind: 'start', id: 'car-chess', text: 'Capture 4 rival cars, then take the king square' });
    this.game.hud.toast('CAR CHESS', 'ENGINE HEAT: every move heats the car - quiet 10, capture 22, knight 28, police 34 - at 55% the engine locks out until it cools to 35%. RIVAL CLOCK 20s: capture with over 15s left for double pay. KNIGHT: L-shape 2+1 jumps over blockers. Police: two squares +15 heat. Civilian: one square clean. Blue row/column in check: -10s');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
  }

  stop() { if (this.active) this.end(false, 'Game called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.clearEp(); this.engineHeat = 0; this.overheated = false; this.heatAcc = 0;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'car chess checkmate' });
      this.game.hud.toast('CHECKMATE!', `${PAY.gig} dollars - the block is yours`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'car-chess' });
      try { (this.game as any).wanted?.addHeat?.(-25); } catch { /* no wanted */ }
    } else {
      this.game.hud.toast('CAR CHESS OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'car-chess' });
    }
    this.clearRivals(); this.clearFleet();
    this.refresh();
  }

  private rivalAt(r: number, c: number): Rival | null {
    for (const rv of this.rivals) if (rv.alive && rv.r === r && rv.c === c) return rv;
    return null;
  }

  private isLegal(r: number, c: number): boolean {
    if (r < 0 || r > 3 || c < 0 || c > 3) return false;
    if (r === this.pr && c === this.pc) return false;
    if (Math.max(Math.abs(r - this.pr), Math.abs(c - this.pc)) !== 1) return false;
    const rv = this.rivalAt(r, c);
    if (rv?.king && this.captures < 4) return false; // king is guarded until the pawns fall
    return true;
  }

  private isJumpLegal(r: number, c: number): boolean {
    if (this.knightUsed || r < 0 || r > 3 || c < 0 || c > 3) return false;
    const dr = r - this.pr, dc = c - this.pc;
    if (dr % 2 !== 0 || dc % 2 !== 0 || Math.max(Math.abs(dr), Math.abs(dc)) !== 2) return false;
    const rv = this.rivalAt(r, c);
    if (rv?.king && this.captures < 4) return false;
    return true;
  }

  private jumpMid(r: number, c: number): Rival | null {
    return this.rivalAt((r + this.pr) >> 1, (c + this.pc) >> 1);
  }

  /** Knight: L-shape - two squares in one axis, one in the other. It jumps
   * over the two squares in between, so blockers (rivals, the guarded king,
   * the cop square) never stop it; only the landing square matters. */
  private isKnightLegal(r: number, c: number): boolean {
    if (!this.active || r < 0 || r > 3 || c < 0 || c > 3) return false;
    if (r === this.pr && c === this.pc) return false;
    const a = Math.abs(r - this.pr), b = Math.abs(c - this.pc);
    if (!((a === 2 && b === 1) || (a === 1 && b === 2))) return false;
    const rv = this.rivalAt(r, c);
    if (rv?.king && this.captures < 4) return false; // king is guarded until the pawns fall
    return true;
  }

  /** Rival(s) a knight move leaps over: the first square in the long axis,
   * then the corner before the turn. Used for the "over the blocker" toast. */
  private knightOver(r: number, c: number): Rival | null {
    // Any rival in the 3x2 rectangle between origin and landing - a knight
    // leaps over all of them, so only the landing square matters.
    const r0 = Math.min(this.pr, r), r1 = Math.max(this.pr, r);
    const c0 = Math.min(this.pc, c), c1 = Math.max(this.pc, c);
    for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) {
      if ((rr === this.pr && cc === this.pc) || (rr === r && cc === c)) continue;
      const rv = this.rivalAt(rr, cc);
      if (rv) return rv;
    }
    return null;
  }

  private shieldBlocks(): boolean {
    return this.pr === HOME_R && this.pc === HOME_C && this.shieldCharges > 0;
  }

  private refresh() {
    if (!this.squares) return;
    for (let i = 0; i < 16; i++) {
      const r = (i / 4) | 0, c = i % 4;
      let col = ((c + r) % 2 ? 0x8a6a48 : 0x6e5236);
      if (this.active && this.isWatched(r, c)) col = 0x2f4a8a; // cop square watches this row/column
      if (r === this.pr && c === this.pc) col = this.overheated ? 0xff2222 : this.engineHeat >= HEAT_HOT ? 0xff8800 : this.engineHeat >= 35 ? 0xffd23f : 0x35d6ff;
      else if (this.active && this.isEnPassant(r, c)) col = 0x33ff66; // en passant: double, clean
      else if (this.active && this.isKnightLegal(r, c)) col = this.rivalAt(r, c) ? 0xff3399 : 0x7dffcb; // knight L-shape: jumps over blockers
      else if (this.active && this.isPoliceCapture(r, c)) col = this.isWatched(r, c) ? 0xff8800 : 0x33aaff; // police two-square capture
      else if (this.active && this.isLegal(r, c)) col = this.rivalAt(r, c) ? 0xff4444 : 0xffd23f;
      else if (this.active && this.isJumpLegal(r, c)) col = this.rivalAt(r, c) ? 0xff2299 : (this.jumpMid(r, c)?.king ? 0xff00ff : 0xff4dff);
      else if (this.rivalAt(r, c)?.king) col = 0x8a3fd8;
      this.squares.setColorAt(i, _c.set(col));
    }
    let k = 0;
    if (this.active && !this.overheated) for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      if (k >= this.targetRings.length) break;
      const h = this.targetRings[k++];
      if (this.isEnPassant(r, c)) { h.set(this.sqX(c), 0.15, this.sqZ(r), 5.6); h.setColor(0x33ff66); h.setVisible(true); }
      else if (this.isKnightLegal(r, c)) { h.set(this.sqX(c), 0.15, this.sqZ(r), 5.6); h.setColor(this.rivalAt(r, c) ? 0xff3399 : 0x7dffcb); h.setVisible(true); }
      else if (this.isPoliceCapture(r, c)) { h.set(this.sqX(c), 0.15, this.sqZ(r), 5.6); h.setColor(this.isWatched(r, c) ? 0xff8800 : 0x33aaff); h.setVisible(true); }
      else if (this.isLegal(r, c)) { h.set(this.sqX(c), 0.15, this.sqZ(r), 5.6); h.setColor(this.rivalAt(r, c) ? 0xff4444 : 0xffd23f); h.setVisible(true); }
      else if (this.isJumpLegal(r, c)) { h.set(this.sqX(c), 0.15, this.sqZ(r), 5.6); h.setColor(this.rivalAt(r, c) ? 0xff2299 : (this.jumpMid(r, c)?.king ? 0xff00ff : 0xff4dff)); h.setVisible(true); }
    }
    for (; k < this.targetRings.length; k++) this.targetRings[k].setVisible(false);
    if (this.shieldRing) {
      if (this.active && this.shieldCharges > 0 && this.pr === HOME_R && this.pc === HOME_C) { this.shieldRing.set(this.sqX(HOME_C), 0.16, this.sqZ(HOME_R), 6.4); this.shieldRing.setVisible(true); }
      else this.shieldRing.setVisible(false);
    }
    if (this.copRing) {
      if (this.active) { this.copRing.set(this.sqX(COP_C), 0.15, this.sqZ(COP_R), 6.4); this.copRing.setVisible(true); }
      else this.copRing.setVisible(false);
    }
    if (this.clockRing) this.clockRing.setVisible(this.active);
    const king = this.rivals.find((rv) => rv.king && rv.alive);
    if (this.kingRing) {
      if (king) { this.kingRing.set(this.sqX(king.c), 0.15, this.sqZ(king.r), 5.6); this.kingRing.setVisible(true); }
      else this.kingRing.setVisible(false);
    }
  }

  private moveTo(r: number, c: number, jump = false, policeCap = false, ep = false, knight = false) {
    if (!this.active) return;
    if (this.overheated) { this.game.hud.toast('ENGINE HOT!', `Wait ${this.heatWait()}s to cool - heat ${Math.round(this.engineHeat)}% (quiet moves heat less, big moves heat more)`); return; }
    if (!(ep && this.isEnPassant(r, c))) this.clearEp(); // en-passant window lasts one move only
    if (ep ? !this.isEnPassant(r, c) : policeCap ? !this.isPoliceCapture(r, c) : knight ? !this.isKnightLegal(r, c) : jump ? !this.isJumpLegal(r, c) : !this.isLegal(r, c)) { this.illegal(); return; }
    const mid = jump ? this.jumpMid(r, c) : null;
    const over = knight ? this.knightOver(r, c) : null;
    const rv = this.rivalAt(r, c);
    const wasCool = !this.overheated;
    this.engineHeat = Math.min(100, this.engineHeat + this.moveHeatCost(jump, policeCap, ep, knight, rv));
    this.heatMoves++;
    if (this.engineHeat >= HEAT_HOT) this.overheated = true;
    this.pr = r; this.pc = c;
    if (wasCool && this.overheated) this.game.hud.toast('ENGINE OVERHEATED!', `Heat ${Math.round(this.engineHeat)}% - wait ${this.heatWait()}s to cool before the next move - quiet moves heat less than captures and knights`);
    if (ep) this.enPassantCaptures++;
    if (knight) {
      this.knightUsed = true; this.knightMoves++;
      if (rv) this.knightCaptures++;
      if (over?.king) this.jumpedOverKing = true;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(this.sqX(c), 1, this.sqZ(r)) });
      if (!rv) this.game.hud.toast('KNIGHT MOVE!', over?.king ? `L-shape over the guarded king to ${c + 1},${r + 1} - blocked cars no longer block you` : over ? `L-shape over a blocker to ${c + 1},${r + 1} - the straight line was blocked` : `L-shape to ${c + 1},${r + 1} - plan two knights ahead`);
    }
    if (jump) {
      this.knightUsed = true; this.jumps++;
      if (mid?.king) this.jumpedOverKing = true;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: _v.set(this.sqX(c), 1, this.sqZ(r)) });
      if (mid?.king && !rv) this.game.hud.toast('KNIGHT JUMP!', 'Over the king - the guarded square is behind you');
      else if (!rv) this.game.hud.toast('KNIGHT JUMP!', `Two squares to ${c + 1},${r + 1}`);
    }
    if (rv) {
      rv.alive = false;
      if (rv.vehicle && !rv.vehicle.destroyed && this.game.player.vehicle !== rv.vehicle) {
        try { this.game.removeVehicle(rv.vehicle); } catch { /* already gone */ }
      }
      rv.vehicle = null;
      if (rv.mark) { rv.mark.remove(); rv.mark = null; }
      this.captures++;
      const police = !ep && this.pieceKind() === 'police';
      if (ep) { /* en passant: double pay, no heat, no check cost */ }
      else if (police) { this.policeCaptures++; this.heatAdded += POLICE_HEAT; try { this.game.wanted.addHeat(POLICE_HEAT); } catch { /* wanted not ready */ } }
      else this.civilianCaptures++;
      const inCheck = !ep && !rv.king && this.isWatched(r, c);
      if (inCheck) { this.checkHits++; this.timeLeft = Math.max(0, this.timeLeft - CHECK_COST); }
      const fast = !ep && this.rivalClock > 15;
      if (fast) this.fastCaptures++;
      this.game.bus.emit('cash', { amount: ep || fast ? PAY.job * 2 : PAY.job, reason: ep ? 'car chess en passant capture' : fast ? 'car chess fast capture' : police ? 'car chess police capture' : 'car chess capture' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: _v.set(this.sqX(c), 1, this.sqZ(r)) });
      if (rv.king) { this.refresh(); this.end(true, ''); return; }
      this.game.hud.toast(ep ? `EN PASSANT! ${this.captures}/4` : fast ? `FAST CAPTURE! ${this.captures}/4` : `CAPTURED ${this.captures}/4`, ep ? `Double ${PAY.job * 2} dollars, no heat, clean - king ${this.captures >= 4 ? 'exposed!' : 'still guarded'}` : fast ? `Double ${PAY.job * 2} dollars - over 15s on the clock${police ? `, police +${POLICE_HEAT} heat` : ', civilian, clean'}${inCheck ? ` - IN CHECK -${CHECK_COST}s` : ''} - king ${this.captures >= 4 ? 'exposed!' : 'still guarded'}` : `${police ? `police +${POLICE_HEAT} heat` : 'civilian, clean'}${inCheck ? ` - IN CHECK -${CHECK_COST}s` : ''} - king ${this.captures >= 4 ? 'exposed!' : 'still guarded'}`);
    }
    this.rivalTurn();
    this.rivalClock = 20; this.lastClockBucket = -1; this.lastClockPos = '';
    this.knightUsed = false;
    this.refresh();
  }

  /** Rival clock ran out: the closest rival steps once toward your home square, free. */
  private rivalFreeMove() {
    let best: Rival | null = null; let bestD = 99;
    for (const rv of this.rivals) {
      if (!rv.alive) continue;
      const d = Math.max(Math.abs(rv.r - HOME_R), Math.abs(rv.c - HOME_C));
      if (d < bestD) { bestD = d; best = rv; }
    }
    if (!best || bestD === 0) return;
    this.game.hud.toast('RIVAL CLOCK OUT!', 'Free rival move toward your home square - clock reset to 20s');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: _v.set(CX, 1, CZ) });
    const dr = Math.sign(HOME_R - best.r), dc = Math.sign(HOME_C - best.c);
    const tries: [number, number][] = [[dr, dc], [dr, 0], [0, dc], [dc, dr]];
    for (const [tr, tc] of tries) {
      const nr = best.r + tr, nc = best.c + tc;
      if (nr < 0 || nr > 3 || nc < 0 || nc > 3 || (tr === 0 && tc === 0)) continue;
      const occ = this.rivalAt(nr, nc);
      if (occ && occ !== best) continue;
      if (nr === this.pr && nc === this.pc && this.shieldBlocks()) {
        this.shieldCharges--;
        this.game.hud.toast('HOME SHIELD!', 'The free rival step is blocked - shield spent, stay home to use it');
        return;
      }
      best.prevR = best.r; best.prevC = best.c; best.r = nr; best.c = nc;
      if (best.vehicle) this.place(best.vehicle, this.sqX(nc), this.sqZ(nr), 0);
      if (best.mark) best.mark.set(this.sqX(nc), 0.8, this.sqZ(nr));
      if (nr === this.pr && nc === this.pc) {
        this.pr = HOME_R; this.pc = HOME_C;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('CHECKED!', 'A rival car took your square on the clock - back home, -10 seconds');
      }
      return;
    }
  }

  private illegal() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('ILLEGAL MOVE', '-10 seconds - one square, a straight two-square jump, or an L-shape knight (2+1) that jumps over blockers, king last');
    this.refresh();
  }

  private rivalTurn() {
    if (!this.active) return;
    let best: Rival | null = null; let bestD = 99;
    for (const rv of this.rivals) {
      if (!rv.alive) continue;
      const d = Math.max(Math.abs(rv.r - this.pr), Math.abs(rv.c - this.pc));
      if (d < bestD) { bestD = d; best = rv; }
    }
    if (!best) return;
    const dr = Math.sign(this.pr - best.r), dc = Math.sign(this.pc - best.c);
    // En passant pass: a rival next to you slips past to two squares away
    // instead of taking your square. Only a guarded king keeps pressing on.
    if (bestD === 1 && !(best.king && this.captures < 4)) {
      const away: [number, number][] = [[-dr, -dc], [-dr, 0], [0, -dc]];
      for (const [tr, tc] of away) {
        const nr = best.r + tr, nc = best.c + tc;
        if (nr < 0 || nr > 3 || nc < 0 || nc > 3 || tr === 0 && tc === 0 || this.rivalAt(nr, nc)) continue;
        best.prevR = best.r; best.prevC = best.c; best.r = nr; best.c = nc;
        if (best.vehicle) this.place(best.vehicle, this.sqX(nc), this.sqZ(nr), 0);
        if (best.mark) best.mark.set(this.sqX(nc), 0.8, this.sqZ(nr));
        this.openEnPassant(best);
        return;
      }
    }
    const tries: [number, number][] = [[dr, dc], [dr, 0], [0, dc], [dc, dr]];
    for (const [tr, tc] of tries) {
      const nr = best.r + tr, nc = best.c + tc;
      if (nr < 0 || nr > 3 || nc < 0 || nc > 3 || tr === 0 && tc === 0) continue;
      if (this.rivalAt(nr, nc)) continue;
      if (nr === this.pr && nc === this.pc && this.shieldBlocks()) {
        this.shieldCharges--;
        this.game.hud.toast('HOME SHIELD!', 'The rival step is blocked - shield spent, stay home to use it');
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: _v.set(this.sqX(nc), 1, this.sqZ(nr)) });
        return;
      }
      best.prevR = best.r; best.prevC = best.c; best.r = nr; best.c = nc;
      if (best.vehicle) this.place(best.vehicle, this.sqX(nc), this.sqZ(nr), 0);
      if (best.mark) best.mark.set(this.sqX(nc), 0.8, this.sqZ(nr));
      if (nr === this.pr && nc === this.pc) {
        this.pr = HOME_R; this.pc = HOME_C;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('CHECKED!', 'A rival car took your square - back home, -10 seconds');
      }
      return;
    }
  }
  /** A rival that was next to you and now sits two squares away can be taken en passant, this move only. */
  private openEnPassant(rv: Rival) {
    const wasNext = Math.max(Math.abs(rv.prevR - this.pr), Math.abs(rv.prevC - this.pc)) === 1;
    const nowTwo = Math.max(Math.abs(rv.r - this.pr), Math.abs(rv.c - this.pc)) === 2;
    if (!wasNext || !nowTwo || (rv.king && this.captures < 4)) { this.clearEp(); return; }
    this.epR = rv.r; this.epC = rv.c; this.epRival = rv;
    this.game.hud.toast('EN PASSANT!', 'A rival slipped past - capture it two squares away: double pay, no heat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: _v.set(this.sqX(rv.c), 1, this.sqZ(rv.r)) });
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
    this.runGroup.visible = this.active;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false, 'Time ran out - the block held'); return; }
      this.rivalClock -= dt;
      if (this.rivalClock <= 0) {
        this.rivalClock = 20; this.clockMoves++; this.lastClockBucket = -1; this.lastClockPos = '';
        this.rivalFreeMove();
        this.refresh();
      }
      // Engine heat: checked once per second only - cool, and clear the lockout once cold enough.
      this.heatAcc += dt;
      if (this.heatAcc >= 1) {
        this.heatAcc -= 1;
        if (this.engineHeat > 0 || this.overheated) {
          this.engineHeat = Math.max(0, this.engineHeat - HEAT_COOL);
          if (this.overheated && this.engineHeat <= HEAT_CLEAR) { this.overheated = false; this.game.hud.toast('ENGINE COOLED', 'Heat back down - move again'); }
          this.refresh();
        }
      }
      const clockTxt = `clock ${Math.ceil(this.rivalClock)}s${this.rivalClock > 15 ? ' FAST x2' : ''}`;
      this.setHud(this.overheated ? `ENGINE HOT ${Math.round(this.engineHeat)}% - WAIT ${this.heatWait()}s TO COOL - ${this.captures}/4 - ${Math.ceil(this.timeLeft)}s` : this.epActive() ? `EN PASSANT! Two squares away - double ${PAY.job * 2} dollars, no heat - ${this.captures}/4 - ${clockTxt} - ${Math.ceil(this.timeLeft)}s - engine ${Math.round(this.engineHeat)}%` : `CAR CHESS ${this.captures}/4 - ${clockTxt} - ${Math.ceil(this.timeLeft)}s - ${this.pieceKind()} ${this.pieceKind() === 'police' ? `+${POLICE_HEAT} heat, 2-sq` : 'clean, 1-sq'} - engine ${Math.round(this.engineHeat)}% - knights ${this.knightMoves} - heat +${this.heatAdded} - king ${this.captures >= 4 ? 'EXPOSED' : 'guarded'}`);
      if (this.clockRing) {
        const bucket = this.rivalClock > 15 ? 2 : this.rivalClock > 5 ? 1 : 0;
        const posKey = `${this.pr},${this.pc}`;
        if (bucket !== this.lastClockBucket || posKey !== this.lastClockPos) {
          this.lastClockBucket = bucket; this.lastClockPos = posKey;
          this.clockRing.set(this.sqX(this.pc), 0.15, this.sqZ(this.pr), 7.4);
          this.clockRing.setColor(bucket === 2 ? 0x33ff66 : bucket === 1 ? 0xffd23f : 0xff4444);
          this.clockRing.setVisible(true);
        }
      }
      const p = this.game.player.position;
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
        if (r === this.pr && c === this.pc) continue;
        const sx = this.sqX(c), sz = this.sqZ(r);
        if ((p.x - sx) ** 2 + (p.z - sz) ** 2 > 16) continue;
        if (this.overheated) { (this.game as any).interact?.offer({ id: `car-chess-hot-${r}-${c}`, x: sx, y: 1, z: sz, r: 4, priority: 3, vehicleOk: true, label: `ENGINE HOT ${Math.round(this.engineHeat)}% - wait ${this.heatWait()}s to cool`, act: () => this.moveTo(r, c) }); continue; }
        const ep = this.isEnPassant(r, c), knight = !ep && this.isKnightLegal(r, c), policeCap = !ep && !knight && this.isPoliceCapture(r, c), legal = !ep && !policeCap && !knight && this.isLegal(r, c), jump = !ep && !policeCap && !legal && !knight && this.isJumpLegal(r, c), rv = this.rivalAt(r, c);
        const tag = this.pieceKind() === 'police' ? `police +${POLICE_HEAT} heat` : 'civilian, clean';
        const chk = rv && !ep && this.isWatched(r, c) ? ` - IN CHECK -${CHECK_COST}s` : '';
        (this.game as any).interact?.offer({
          id: `car-chess-${r}-${c}`, x: sx, y: 1, z: sz, r: 4, priority: 3, vehicleOk: true,
          label: ep ? `EN PASSANT - capture two squares away ${this.captures + 1}/4 - ${PAY.job * 2} dollars, no heat` : knight ? (rv ? `KNIGHT (L-shape) capture ${this.captures + 1}/4 - ${PAY.job} dollars (${tag})${chk} - jumps over blockers` : `KNIGHT (L-shape 2+1) to ${c + 1},${r + 1} - jumps over blockers`) : policeCap ? `POLICE CAPTURE two squares ${this.captures + 1}/4 - ${PAY.job} dollars (${tag})${chk}` : jump ? (this.jumpMid(r, c)?.king ? `KNIGHT JUMP over the king to ${c + 1},${r + 1}` : rv ? `KNIGHT JUMP capture ${this.captures + 1}/4 - ${PAY.job} dollars (${tag})${chk}` : `KNIGHT JUMP to ${c + 1},${r + 1} - two squares`) : legal ? (rv ? `Capture rival car ${this.captures + 1}/4 - ${PAY.job} dollars (${tag})${chk}` : `Move to square ${c + 1},${r + 1}`) : 'Illegal move -10 seconds',
          act: () => this.moveTo(r, c, jump, policeCap, ep, knight),
        });
      }
    } else if (!this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'car-chess-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
          label: `Start Car Chess - ${PAY.job} per capture, ${PAY.gig} for checkmate`,
          act: () => this.start(),
        });
      }
      this.setHud(this.openHours() ? 'CAR CHESS - every move heats the engine: quiet 10, capture 22, knight 28, police 34 - hot engine locks out until it cools. Knight L-shape 2+1 jumps blockers, police 2 squares +15 heat, civilian 1 square clean, blue row/col in check -10s' : 'CAR CHESS opens 12:00-19:00');
    } else this.setHud('');
  }

  debug() { return { active: this.active, visible: this.group.visible, captures: this.captures, timeLeft: Math.ceil(this.timeLeft), rivalClock: Math.ceil(this.rivalClock), fastCaptures: this.fastCaptures, clockMoves: this.clockMoves, rivals: this.rivals.filter((rv) => rv.alive).length, hours: this.openHours() ? '12-19' : 'closed', knightUsed: this.knightUsed, knightMoves: this.knightMoves, knightCaptures: this.knightCaptures, shieldCharges: this.shieldCharges, jumps: this.jumps, jumpedOverKing: this.jumpedOverKing, player: [this.pr, this.pc], piece: this.pieceKind(), policeCaptures: this.policeCaptures, civilianCaptures: this.civilianCaptures, heatAdded: this.heatAdded, checkHits: this.checkHits, copSquare: [COP_R, COP_C], fleet: this.fleet.length, enPassantCaptures: this.enPassantCaptures, enPassant: this.epActive() ? [this.epR, this.epC] : null, engineHeat: Math.round(this.engineHeat), overheated: this.overheated, heatMoves: this.heatMoves }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRivals(); this.clearFleet();
    if (this.squares) { this.squares.dispose(); this.squares = null; }
    for (const h of this.targetRings) h.remove();
    this.kingRing?.remove();
    this.shieldRing?.remove();
    this.copRing?.remove();
    this.clockRing?.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.geo) { this.geo.dispose(); this.geo = null; }
    this.group.getObjectByName('chess-piece')?.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).carChess;
  }
}
