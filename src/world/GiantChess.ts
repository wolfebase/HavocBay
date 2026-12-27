/**
 * S287 - Giant chess in the plaza. A 28 x 28 m board at (-205, -41):
 * 8x8 squares of 3.5 m, 32 low-poly ped-pieces in one InstancedMesh,
 * a viewing stand with 20 spectators and a referee. Press E at the
 * flagpole for a 10 dollar match against the house AI: pick a white
 * piece, then a glowing legal square. Legal moves are fully computed
 * (sliding pieces, knights, pawns with doubles, promotion to queen,
 * king-safety filtering). Win by checkmate or by taking the black
 * queen; stalemate pays 25 dollars. Press E at the stand for coffee.
 * Open 10:00-21:00, floodlit at night.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = -205, CZ = -41, SQ = 3.5, HALF = 14;
const FLAG = { x: CX, z: CZ - 17.5 };
const STAND = { x: CX + 21, z: CZ };
const KIND = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' } as const;
type Kind = keyof typeof KIND;
type Colour = 'w' | 'b';
type Piece = { k: Kind; c: Colour };
const VAL: Record<Kind, number> = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 20000 };
const SIZE: Record<Kind, number> = { P: 0.85, N: 1.0, B: 1.1, R: 1.15, Q: 1.3, K: 1.42 };

const sqX = (f: number) => CX - HALF + (f + 0.5) * SQ;
const sqZ = (r: number) => CZ - HALF + (r + 0.5) * SQ;
const inside = (f: number, r: number) => f >= 0 && f < 8 && r >= 0 && r < 8;
const idx = (f: number, r: number) => r * 8 + f;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}
function beam(p: THREE.BufferGeometry[], x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  p.push(tint(flat(g), hex));
}

function initialBoard(): (Piece | null)[] {
  const b: (Piece | null)[] = new Array(64).fill(null);
  const back: Kind[] = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
  for (let f = 0; f < 8; f++) {
    b[idx(f, 0)] = { k: back[f], c: 'w' };
    b[idx(f, 1)] = { k: 'P', c: 'w' };
    b[idx(f, 6)] = { k: 'P', c: 'b' };
    b[idx(f, 7)] = { k: back[f], c: 'b' };
  }
  return b;
}

/** One ped-piece: cloak body, head, shoulders, crown spikes, base disc. */
function figureGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.CylinderGeometry(0.34, 0.62, 1.15, 8), 0xffffff, 0, 0.58, 0);
  part(p, new THREE.SphereGeometry(0.24, 10, 8), 0xffffff, 0, 1.35, 0);
  part(p, new THREE.CylinderGeometry(0.5, 0.5, 0.22, 10), 0xffffff, 0, 1.12, 0);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    part(p, new THREE.ConeGeometry(0.07, 0.34, 5), 0xffffff, Math.cos(a) * 0.2, 1.62, Math.sin(a) * 0.2);
  }
  part(p, new THREE.CylinderGeometry(0.72, 0.8, 0.14, 12), 0xffffff, 0, 0.07, 0);
  return mergeGeometries(p, false)!;
}

export class GiantChess implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private pieces!: THREE.InstancedMesh;
  private spectators!: THREE.InstancedMesh;
  private highlights!: THREE.InstancedMesh;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement;
  private board: (Piece | null)[] = initialBoard();
  private match = false;
  private turn: Colour = 'w';
  private selected = -1;
  private legal: number[] = [];
  private aiDelay = 0;
  private moves = 0;
  private coffeeCd = 0;
  private lastHint = '';
  private groundY = 0.18;
  private wasVisible = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  /** display positions for each of the 32 home slots; captured pieces sink away */
  private disp: { x: number; z: number; scale: number; slot: number }[] = [];
  private specBase: { x: number; y: number; z: number; ph: number }[] = [];

  constructor(private game: Game) {
    (game as any).giantChess = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* keep default */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildPieces();
    this.buildSpectators();
    this.buildHighlights();
    for (let i = 0; i < 32; i++) this.disp.push({ x: 0, z: 0, scale: 1, slot: i });
    this.refreshPieces(true);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.match, visible: this.group.visible,
      pieces: this.board.filter(Boolean).length, match: this.match,
      turn: this.turn, moves: this.moves, selected: this.selected, legal: this.legal.length,
      captured: 32 - this.board.filter(Boolean).length,
    };
  }

  private open() { const t = this.game.gfx.timeOfDay; return t >= 10 && t < 21; }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const gy = this.groundY;
    // Board: 64 checker slabs on a raised plinth with worn border.
    part(p, new THREE.BoxGeometry(HALF * 2 + 2, 0.35, HALF * 2 + 2), 0x6b4a2f, CX, gy + 0.18, CZ);
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++)
      part(p, new THREE.BoxGeometry(SQ - 0.12, 0.12, SQ - 0.12), (f + r) % 2 ? 0x2f4d7a : 0xe8dcc0, sqX(f), gy + 0.42, sqZ(r));
    for (const [dx, dz] of [[0, -HALF - 1.3], [0, HALF + 1.3], [-HALF - 1.3, 0], [HALF + 1.3, 0]] as const)
      part(p, new THREE.BoxGeometry(2.6, 0.7, 2.6), 0x3a3f4a, CX + dx, gy + 0.35, CZ + dz);
    // Central flagpole just north of the board with a waving flag.
    part(p, new THREE.CylinderGeometry(0.14, 0.18, 7, 8), 0x9aa0ac, FLAG.x, gy + 3.5, FLAG.z);
    part(p, new THREE.BoxGeometry(0.08, 1.5, 2.2), 0xffc22e, FLAG.x + 1.14, gy + 6.1, FLAG.z);
    part(p, new THREE.SphereGeometry(0.28, 8, 6), 0xffd23f, FLAG.x, gy + 7.1, FLAG.z);
    // Viewing stand (east side): three stepped benches + roof.
    for (let s = 0; s < 3; s++)
      part(p, new THREE.BoxGeometry(4.2, 0.4 + s * 0.55, 11), s % 2 ? 0x8a6a42 : 0x9a7a4e, STAND.x + s * 1.5, gy + 0.25 + s * 0.55, STAND.z);
    for (const dz of [-5.2, 5.2]) {
      beam(p, STAND.x, gy, STAND.z + dz, STAND.x, gy + 4.2, STAND.z + dz, 0.14, 0x6a6f7a);
      beam(p, STAND.x + 4.2, gy, STAND.z + dz, STAND.x + 4.2, gy + 4.2, STAND.z + dz, 0.14, 0x6a6f7a);
    }
    part(p, new THREE.BoxGeometry(6.6, 0.18, 12.2), 0xc94f4f, STAND.x + 2.1, gy + 4.35, STAND.z);
    // Corner floodlight poles.
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const x = CX + sx * (HALF + 3.2), z = CZ + sz * (HALF + 3.2);
      beam(p, x, gy, z, x, gy + 7.5, z, 0.12, 0x8a8f99);
      part(p, new THREE.BoxGeometry(1.4, 0.4, 0.7), 0xfff2c8, x, gy + 7.7, z);
    }
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15, side: THREE.DoubleSide }));
    kit.name = 'giant-chess-kit';
    this.group.add(kit);
    this.flood = new THREE.PointLight(0xffd9a0, 0, 55, 1.5);
    this.flood.position.set(CX, gy + 8, CZ);
    this.group.add(this.flood);
  }

  private buildPieces() {
    this.pieces = new THREE.InstancedMesh(figureGeometry(), mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.1 }), 32);
    this.pieces.name = 'giant-chess-pieces';
    this.pieces.frustumCulled = false;
    this.pieces.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.pieces);
  }

  private buildSpectators() {
    this.spectators = new THREE.InstancedMesh(figureGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), 21);
    this.spectators.name = 'giant-chess-spectators';
    this.spectators.frustumCulled = false;
    this.spectators.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const palette = [0xff6a1a, 0x26c6d9, 0x2fa84f, 0xffd23f, 0xff3b6a, 0x8a5ae0, 0xf2e6c8, 0x2456d6];
    for (let i = 0; i < 20; i++) {
      const row = Math.floor(i / 7), col = i % 7;
      this.specBase.push({ x: STAND.x + row * 1.5, y: this.groundY + 0.55 + row * 0.55, z: STAND.z - 4.4 + col * 1.45, ph: i * 0.7 });
      this.tmp.setHex(palette[i % palette.length]); this.spectators.setColorAt(i, this.tmp);
    }
    this.specBase.push({ x: CX, y: this.groundY + 0.5, z: CZ + HALF + 2.2, ph: 0 });
    this.tmp.setHex(0x1a1a22); this.spectators.setColorAt(20, this.tmp);
    if (this.spectators.instanceColor) this.spectators.instanceColor.needsUpdate = true;
    this.group.add(this.spectators);
    this.folk = dressPeople(this.spectators, 'casual', { trial: true, owner: this.spectators, yaw: Math.PI / 2 });
  }

  private buildHighlights() {
    this.highlights = new THREE.InstancedMesh(
      new THREE.BoxGeometry(SQ - 0.5, 0.08, SQ - 0.5),
      mats.std({ color: 0xffd23f, emissive: 0xff9900, emissiveIntensity: 1.2, roughness: 0.4 }),
      64);
    this.highlights.name = 'giant-chess-highlights';
    this.highlights.frustumCulled = false;
    this.highlights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 64; i++) {
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(sqX(i % 8), this.groundY + 0.55, sqZ(Math.floor(i / 8))); this.scl.set(0.001, 1, 0.001);
      this.mat.compose(this.pos, this.quat, this.scl); this.highlights.setMatrixAt(i, this.mat);
    }
    this.highlights.instanceMatrix.needsUpdate = true;
    this.highlights.visible = false;
    this.group.add(this.highlights);
  }

  /** Sync instance colours/scales to the board; positions ease in refreshPieces. */
  private refreshPieces(snap = false) {
    let n = 0;
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const pc = this.board[idx(f, r)]; if (!pc) continue;
      const d = this.disp[n];
      if (snap) { d.x = sqX(f); d.z = sqZ(r); d.scale = SIZE[pc.k]; }
      this.tmp.setHex(pc.c === 'w' ? 0xf2ead8 : 0x232830);
      this.pieces.setColorAt(n, this.tmp);
      d.slot = n; n++;
    }
    // Captured slots sink and shrink; mark them beyond the live count.
    for (let i = n; i < 32; i++) this.disp[i].scale = 0;
    if (this.pieces.instanceColor) this.pieces.instanceColor.needsUpdate = true;
    this.placePieces(snap);
  }

  private placePieces(snap: boolean) {
    const t = this.game.time;
    for (let i = 0; i < 32; i++) {
      const d = this.disp[i];
      // Find this slot's target square by scanning board order (cheap: 32x64 max).
      this.euler.set(0, (i % 2 ? 0.35 : -0.35) + Math.sin(t * 0.8 + i) * 0.03, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(d.x, this.groundY + 0.48, d.z);
      this.scl.set(Math.max(0.001, d.scale), Math.max(0.001, d.scale), Math.max(0.001, d.scale));
      this.mat.compose(this.pos, this.quat, this.scl);
      this.pieces.setMatrixAt(i, this.mat);
    }
    this.pieces.instanceMatrix.needsUpdate = true;
    void snap;
  }

  /** Animate display positions toward their board squares each frame. */
  private easePieces(dt: number) {
    let n = 0;
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      if (!this.board[idx(f, r)]) continue;
      const d = this.disp[n++];
      d.x += (sqX(f) - d.x) * Math.min(1, dt * 6);
      d.z += (sqZ(r) - d.z) * Math.min(1, dt * 6);
    }
    for (let i = n; i < 32; i++) {
      this.disp[i].x += (-1000 - this.disp[i].x) * Math.min(1, dt * 3);
      this.disp[i].z += (-1000 - this.disp[i].z) * Math.min(1, dt * 3);
    }
    this.placePieces(false);
  }

  // ---------- chess rules ----------
  private attacked(b: (Piece | null)[], f: number, r: number, by: Colour): boolean {
    // pawns
    const pr = r + (by === 'w' ? -1 : 1);
    for (const df of [-1, 1]) {
      if (!inside(f + df, pr)) continue;
      const q = b[idx(f + df, pr)];
      if (q && q.c === by && q.k === 'P') return true;
    }
    for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]] as const) {
      if (!inside(f + df, r + dr)) continue;
      const q = b[idx(f + df, r + dr)]; if (q && q.c === by && q.k === 'N') return true;
    }
    for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
      if (!df && !dr) continue; if (!inside(f + df, r + dr)) continue;
      const q = b[idx(f + df, r + dr)]; if (q && q.c === by && q.k === 'K') return true;
    }
    const rays: [number, number, Kind[]][] = [
      [1, 0, ['R', 'Q']], [-1, 0, ['R', 'Q']], [0, 1, ['R', 'Q']], [0, -1, ['R', 'Q']],
      [1, 1, ['B', 'Q']], [1, -1, ['B', 'Q']], [-1, 1, ['B', 'Q']], [-1, -1, ['B', 'Q']],
    ];
    for (const [df, dr, kinds] of rays) {
      let nf = f + df, nr = r + dr;
      while (inside(nf, nr)) {
        const q = b[idx(nf, nr)];
        if (q) { if (q.c === by && kinds.includes(q.k)) return true; break; }
        nf += df; nr += dr;
      }
    }
    return false;
  }

  private pseudo(b: (Piece | null)[], from: number): number[] {
    const f = from % 8, r = Math.floor(from / 8), pc = b[from]; if (!pc) return [];
    const out: number[] = [];
    const add = (nf: number, nr: number, captureOk: boolean) => {
      if (!inside(nf, nr)) return false;
      const q = b[idx(nf, nr)];
      if (q) { if (captureOk && q.c !== pc.c) out.push(idx(nf, nr)); return false; }
      out.push(idx(nf, nr)); return true;
    };
    if (pc.k === 'P') {
      const dir = pc.c === 'w' ? 1 : -1, start = pc.c === 'w' ? 1 : 6;
      if (inside(f, r + dir) && !b[idx(f, r + dir)]) {
        out.push(idx(f, r + dir));
        if (r === start && !b[idx(f, r + 2 * dir)]) out.push(idx(f, r + 2 * dir));
      }
      for (const df of [-1, 1]) {
        if (inside(f + df, r + dir)) {
          const q = b[idx(f + df, r + dir)];
          if (q && q.c !== pc.c) out.push(idx(f + df, r + dir));
        }
      }
    } else if (pc.k === 'N') {
      for (const [df, dr] of [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]] as const) add(f + df, r + dr, true);
    } else if (pc.k === 'K') {
      for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) if (df || dr) add(f + df, r + dr, true);
    } else {
      const dirs: [number, number][] = pc.k === 'R' ? [[1, 0], [-1, 0], [0, 1], [0, -1]]
        : pc.k === 'B' ? [[1, 1], [1, -1], [-1, 1], [-1, -1]]
        : [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
      for (const [df, dr] of dirs) {
        let nf = f + df, nr = r + dr;
        while (add(nf, nr, true)) { nf += df; nr += dr; }
      }
    }
    return out;
  }

  private legalMoves(b: (Piece | null)[], from: number): number[] {
    const pc = b[from]; if (!pc) return [];
    return this.pseudo(b, from).filter((to) => {
      const nb = b.slice();
      const moved = nb[from]!; nb[to] = moved; nb[from] = null;
      if (moved.k === 'P' && (to % 8 === 0 || Math.floor(to / 8) === 7)) nb[to] = { k: 'Q', c: moved.c };
      const kf = this.kingSquare(nb, pc.c);
      return kf >= 0 && !this.attacked(nb, kf % 8, Math.floor(kf / 8), pc.c === 'w' ? 'b' : 'w');
    });
  }

  private kingSquare(b: (Piece | null)[], c: Colour): number {
    for (let i = 0; i < 64; i++) if (b[i]?.k === 'K' && b[i]?.c === c) return i;
    return -1;
  }

  private anyLegal(b: (Piece | null)[], c: Colour): boolean {
    for (let i = 0; i < 64; i++) if (b[i]?.c === c && this.legalMoves(b, i).length) return true;
    return false;
  }

  private doMove(from: number, to: number) {
    const pc = this.board[from]!; const cap = this.board[to];
    this.board[to] = pc; this.board[from] = null;
    if (pc.k === 'P' && (Math.floor(to / 8) === 7 || Math.floor(to / 8) === 0)) this.board[to] = { k: 'Q', c: pc.c };
    this.refreshPieces();
    if (cap) this.game.bus.emit('toast', { big: `${KIND[pc.k]} CAPTURES ${KIND[cap.k]}!`, small: cap.c === 'b' ? 'Black piece toppled' : 'White piece toppled' });
    return cap;
  }

  private aiMove() {
    let bestFrom = -1, bestTo = -1, bestScore = -Infinity;
    for (let from = 0; from < 64; from++) {
      const pc = this.board[from]; if (!pc || pc.c !== 'b') continue;
      for (const to of this.legalMoves(this.board, from)) {
        let s = Math.random() * 8;
        const cap = this.board[to]; if (cap) s += VAL[cap.k];
        if (pc.k === 'P' && Math.floor(to / 8) === 0) s += VAL.Q - VAL.P;
        s += (3.5 - Math.hypot(to % 8 - 3.5, Math.floor(to / 8) - 3.5)) * 4;
        if (s > bestScore) { bestScore = s; bestFrom = from; bestTo = to; }
      }
    }
    if (bestFrom < 0) { this.endMatch(false, 'STALEMATE', 'The house has no legal moves'); return; }
    const cap = this.doMove(bestFrom, bestTo);
    this.moves++;
    if (cap?.k === 'K') { this.endMatch(false, 'CHECKMATE!', 'The house king has fallen'); return; }
    if (!this.anyLegal(this.board, 'w')) {
      const kf = this.kingSquare(this.board, 'w');
      const inCheck = this.attacked(this.board, kf % 8, Math.floor(kf / 8), 'b');
      this.endMatch(false, inCheck ? 'CHECKMATE!' : 'STALEMATE',
        inCheck ? 'The house king has fallen' : 'No legal white moves');
      return;
    }
    this.turn = 'w';
  }

  private endMatch(win: boolean, big: string, small: string) {
    this.match = false; this.selected = -1; this.legal = []; this.aiDelay = 0;
    this.highlights.visible = false;
    let pay = 0;
    if (win) pay = Math.max(100, 250 - this.moves * 4);
    else if (big === 'STALEMATE') pay = 25;
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'Giant chess' });
      this.game.bus.emit('toast', { big, small: small + ` +${pay} dollars` });
    } else this.game.bus.emit('toast', { big, small });
    this.board = initialBoard();
    this.refreshPieces(true);
    this.moves = 0; this.turn = 'w';
  }

  private startMatch() {
    if (!this.open() || this.match) return;
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'A giant chess match costs 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'Giant chess match' });
    this.board = initialBoard(); this.match = true; this.turn = 'w'; this.selected = -1; this.legal = []; this.moves = 0;
    this.refreshPieces(true);
    this.game.bus.emit('toast', { big: 'GIANT CHESS!', small: 'E beside a white piece, then E on a glowing square. Take the black queen or checkmate!' });
  }

  private setHint(t: string) {
    if (t === this.lastHint) return; this.lastHint = t;
    this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0';
  }

  private showLegal() {
    this.highlights.visible = this.match && this.selected >= 0;
    for (let i = 0; i < 64; i++) {
      const isSel = i === this.selected, isLegal = this.legal.includes(i);
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(sqX(i % 8), this.groundY + 0.55, sqZ(Math.floor(i / 8)));
      this.scl.set(isSel || isLegal ? 1 : 0.001, 1, isSel || isLegal ? 1 : 0.001);
      this.mat.compose(this.pos, this.quat, this.scl); this.highlights.setMatrixAt(i, this.mat);
    }
    this.highlights.instanceMatrix.needsUpdate = true;
  }

  private nearestSquare(maxDist: number): number {
    const p = this.game.player.position; let best = -1, bd = maxDist;
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const d = Math.hypot(p.x - sqX(f), p.z - sqZ(r));
      if (d < bd) { bd = d; best = idx(f, r); }
    }
    return best;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= 650;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (!near) return;
    this.flood.intensity = g.gfx.night * 120;
    this.coffeeCd = Math.max(0, this.coffeeCd - dt);
    if (this.match) this.easePieces(dt); else this.placePieces(false);
    // Spectators bob gently (only when near and open).
    if (this.open()) {
      for (let i = 0; i < 21; i++) {
        const s = this.specBase[i];
        this.euler.set(0, Math.PI + Math.sin(g.time * 0.6 + s.ph) * 0.12, 0); this.quat.setFromEuler(this.euler);
        this.pos.set(s.x, s.y + Math.abs(Math.sin(g.time * 2 + s.ph)) * 0.06, s.z);
        this.scl.set(0.95, 0.95, 0.95);
        this.mat.compose(this.pos, this.quat, this.scl); this.spectators.setMatrixAt(i, this.mat);
      }
      this.spectators.instanceMatrix.needsUpdate = true;
    }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dFlag = Math.hypot(pp.x - FLAG.x, pp.z - FLAG.z);
    const dStand = Math.hypot(pp.x - STAND.x, pp.z - STAND.z);
    if (this.match) {
      if (this.turn === 'b') {
        this.aiDelay -= dt;
        this.setHint('HOUSE THINKING...');
        if (this.aiDelay <= 0) this.aiMove();
        return;
      }
      const sq = this.nearestSquare(2.8);
      if (this.selected >= 0 && sq >= 0 && this.legal.includes(sq)) {
        this.setHint(`E - Move ${KIND[this.board[this.selected]!.k]} here`);
        if (g.input.pressed('KeyE')) {
          const from = this.selected, cap = this.doMove(from, sq);
          this.moves++; this.selected = -1; this.legal = []; this.showLegal();
          if (cap?.k === 'Q' || cap?.k === 'K') { this.endMatch(true, 'QUEEN TAKEN!', 'The black queen has fallen'); return; }
          if (!this.anyLegal(this.board, 'b')) {
            const kf = this.kingSquare(this.board, 'b');
            const mate = this.attacked(this.board, kf % 8, Math.floor(kf / 8), 'w');
            this.endMatch(mate, mate ? 'CHECKMATE!' : 'STALEMATE', mate ? 'The house king has fallen' : 'The house has no legal moves');
            return;
          }
          this.turn = 'b'; this.aiDelay = 0.9;
        }
        return;
      }
      if (sq >= 0 && this.board[sq]?.c === 'w') {
        this.setHint(`E - Pick up the ${KIND[this.board[sq]!.k]}`);
        if (g.input.pressed('KeyE')) {
          this.selected = sq; this.legal = this.legalMoves(this.board, sq); this.showLegal();
          this.game.bus.emit('toast', { big: `SELECTED ${KIND[this.board[sq]!.k].toUpperCase()}`, small: this.legal.length ? 'Stand on a glowing square and press E' : 'No legal moves for this piece' });
        }
      } else if (this.selected >= 0) {
        this.setHint('E on a glowing square to move - or E on another white piece');
        if (g.input.pressed('KeyE') && sq >= 0) { this.selected = -1; this.legal = []; this.showLegal(); }
      } else this.setHint('GIANT CHESS - E beside a white piece to move it');
      return;
    }
    if (dFlag < 4) {
      this.setHint(this.open() ? 'E - Giant chess match (10 dollars)' : 'CHESS CLOSED (10:00-21:00)');
      if (g.input.pressed('KeyE') && this.open()) this.startMatch();
    } else if (dStand < 4.5) {
      this.setHint('E - Coffee (5 dollars, +10 HP)');
      if (g.input.pressed('KeyE') && this.coffeeCd <= 0) {
        this.coffeeCd = 20;
        if (g.player.cash >= 5) {
          g.bus.emit('cash', { amount: -5, reason: 'Chess stand coffee' });
          g.player.health = Math.min(100, g.player.health + 10);
          g.bus.emit('toast', { big: 'COFFEE', small: 'Stand coffee, +10 HP' });
        } else g.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'A coffee costs 5 dollars' });
      }
    } else this.setHint('');
  }
}
