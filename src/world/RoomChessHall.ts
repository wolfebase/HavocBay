/**
 * S3691 - The Chess Hall: a 20 x 12 m walk-in hall at block centre (123, -287), north door facing -z.
 * A stone-and-glass front with a board arch porch, a CHESS HALL sign and a parked car at the kerb bay.
 * The grandmaster is a sight cone: his gaze lamp sweeps the four chess boards, and a move only counts
 * while his gaze faces another board - play in his blind spot. 6 clean moves pay PAY.job; a move made
 * under his gaze costs 10 s. Card hands and tea (15:00-23:00) keep their place.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = 123, CZ = -287;
const W = 20, D = 12, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x543e24, PALE = 0xd8cbb0, GREEN = 0x2f6a44;
const TEAL = 0x2a6a6a, RED = 0x9a3030, GOLD = 0xd8a23a, IVORY = 0xf2ead8, EBONY = 0x2a2018;
const OPEN_H = 15, CLOSE_H = 23, RUN_TIME = 90, STAKE = 10, TEA_COST = 5, GOAL = 6;
const GM = { x: CX + 6.5, z: CZ - 2 };
const MOVES: string[][] = [
  ['King to safety', 'Queen attacks', 'Pawn push'],
  ['Fork the knight', 'Sacrifice the rook', 'Castle queenside'],
  ['Bishop takes f7', 'Double pawn push', 'Knight fork'],
  ['Defend the king', 'Queen checks', 'Trade rooks'],
  ['Back-rank mate', 'Push the passed pawn', 'Exchange queens'],
];
interface Person { model: CharacterModel; phase: number; kind: 'steward' | 'chess' | 'card'; shown: boolean; }

export class RoomChessHall implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private root = new THREE.Group();
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private lampMat = mats.unique({ color: 0x3a2c10, emissive: 0xffd27a, emissiveIntensity: 1.2, roughness: 0.4 });
  private vcMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.1 });
  private cone!: THREE.Mesh;
  private people: Person[] = [];
  private chessSpots: { x: number; z: number; board: number }[] = [];
  private cardSpots: { x: number; z: number }[] = [];
  private teaPos = { x: CX - 7.6, z: CZ + 4.4 };
  private mode: 'none' | 'chess' | 'cards' = 'none';
  private clean = 0;
  private move = 0;
  private runT = 0;
  private answers: number[] = [];
  private calls = 0;
  private round = 0;
  private markPhase = 0;
  private startX = 0;
  private startZ = 0;
  private spotBoard = 0;
  private teaReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private lastHint = '';
  private lastGaze = -1;
  private lastConeYaw = NaN;
  private lastLampHex = -1;
  private lastLampEi = -1;
  private lastHintOp = '';
  private gazeYaw = 0;
  private gazeTarget = 0;
  private gazeTimer = 0;
  private spottedFlash = 0;
  private parked: any = null;
  private blip = { x: CX, z: CZ, color: '#f4d47a', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).chessHall = this;
    this.root.name = 'chesshall-root';
    this.game.gfx.scene.add(this.root);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(20,16,10,.94);border:1px solid #d8a23a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,162,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a6d2e,#f4d47a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#332810;border:1px solid #d8a23a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.pBtns = document.createElement('div');
    this.pBtns.style.cssText = 'display:flex;gap:8px;margin-top:12px;justify-content:center';
    this.panel.append(this.pTitle, this.pBody, bar, this.pBtns);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    this.buildFront();
    try {
      this.parked = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9, 0.9, CZ - 15), Math.PI / 2, 0x2a6fd8);
      if (this.parked) this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  busy() { return this.mode !== 'none'; }
  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ, players: this.people.length,
      mode: this.mode, clean: this.clean, goal: GOAL, runT: Math.ceil(this.runT),
      gazeTarget: this.gazeTarget, watchedBoard: this.watchedBoard(), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private boardAngle(i: number) { const s = this.chessSpots[i]; return s ? Math.atan2(s.x - GM.x, s.z - GM.z) : 0; }
  private watchedBoard(): number {
    for (let i = 0; i < this.chessSpots.length; i++) {
      let off = this.boardAngle(i) - this.gazeYaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      if (Math.abs(off) < 0.5) return i;
    }
    return -1;
  }

  private build() {
    const r = new Room('ChessHall', this.game.world, this.root, 0xffe8c0);
    this.room = r;
    const k = r.kit;
    k.box(CX, FY, CZ, W, 0.04, D, 0x7a5a38);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PALE);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.25), FY, this.Z(-HD), 9.5, H, 0.15, PALE);
      r.solid(this.X(s * 5.25), FY, this.Z(-HD), 4.75, H / 2, 0.08);
      if (s < 0) {
        k.box(this.X(s * 5.25), FY + 1.1, this.Z(-HD), 3.4, 1.4, 0.03, 0x6aa0c8);
        r.window(this.X(s * 5.25), FY + 1.8, this.Z(-HD), 0, -1, 1.7);
      }
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, PALE);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    k.box(this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0x6aa0c8);
    const impGeo = new THREE.BoxGeometry(0.05, 1.4, 2.6); impGeo.translate(this.X(HW + 0.2), FY + 1.6, this.Z(0)); this.myGeos.push(impGeo);
    const imp = new THREE.Mesh(impGeo, this.lampMat); imp.name = 'chesshall-impostor';
    r.impostor(imp);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e0, true);
    for (const u of [-7, -2.5, 2.5, 7]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-7.6, -4], [-7.6, 0], [-7.6, 4], [6, 3.4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, WOOD_D, 3.4);
    this.buildChessTables(r);
    this.buildCardTables(r);
    this.buildPodium(r);
    this.buildTrophyShelf(r);
    this.buildTeaCounter(r);
    this.buildNoticeBoard(r);
    // Grandmaster gaze lamp: pole + head on the desk, cone sweeping the boards. One merged glow mesh.
    const lampGeo = new THREE.CylinderGeometry(0.04, 0.05, 0.9, 8).toNonIndexed(); lampGeo.translate(GM.x, FY + 0.45, GM.z);
    const headGeo = new THREE.SphereGeometry(0.16, 10, 8).toNonIndexed(); headGeo.translate(GM.x, FY + 0.98, GM.z);
    const lampMerged = mergeGeometries([lampGeo, headGeo], false);
    lampGeo.dispose(); headGeo.dispose();
    if (lampMerged) { this.myGeos.push(lampMerged); const lm = new THREE.Mesh(lampMerged, this.lampMat); lm.castShadow = false; lm.matrixAutoUpdate = false; lm.updateMatrix(); r.group.add(lm); }
    const coneGeo = new THREE.CircleGeometry(11, 16, -Math.PI / 2 - 0.55, 1.1).rotateX(-Math.PI / 2);
    this.myGeos.push(coneGeo);
    this.cone = new THREE.Mesh(coneGeo, this.lampMat);
    this.cone.position.set(GM.x, FY + 0.12, GM.z);
    this.cone.renderOrder = 2;
    r.group.add(this.cone);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, this.vcMat, 0xd8a23a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(7.6), y: FY, z: this.Z(-3.6), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0xd8cbb0, false, 1);
    ex.flush(r.ext, 'chesshall-shell', sharedDressMaterial(), 420, true);
  }

  private merged(parts: { x: number; y: number; z: number; w: number; h: number; d: number; c: number }[], mat: THREE.Material, parent: THREE.Object3D) {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const g = new THREE.BoxGeometry(p.w, p.h, p.d).toNonIndexed(); g.translate(p.x, p.y, p.z);
      const col = new THREE.Color(p.c), n = g.getAttribute('position').count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); geos.push(g);
    }
    const geo = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
    parent.add(m);
  }
  private tinted(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const geo = g.toNonIndexed(), col = new THREE.Color(hex), n = geo.getAttribute('position').count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return geo;
  }

  private buildFront() {
    const pz = CZ - 9, STONE = 0x9a938a, GLASS = 0x6aa0c8;
    // All standing front parts: one vertex-colour mesh (pillars, beams, step, side panels, glass, arch).
    this.merged([
      { x: CX - 5.6, y: 2.1, z: pz, w: 0.8, h: 4.2, d: 0.8, c: STONE },
      { x: CX + 5.6, y: 2.1, z: pz, w: 0.8, h: 4.2, d: 0.8, c: STONE },
      { x: CX, y: 4.35, z: pz, w: 12.4, h: 0.5, d: 0.9, c: STONE },
      { x: CX, y: 4.6, z: pz, w: 13.4, h: 0.3, d: 1.1, c: 0x7d766c },
      { x: CX, y: 0.12, z: pz + 0.4, w: 13, h: 0.24, d: 2.2, c: 0x8a8178 },
      { x: CX - 4.2, y: 1.55, z: CZ - 6.2, w: 3.6, h: 2.5, d: 0.08, c: STONE },
      { x: CX + 4.2, y: 1.55, z: CZ - 6.2, w: 3.6, h: 2.5, d: 0.08, c: STONE },
      { x: CX - 4.2, y: 1.55, z: CZ - 6.15, w: 3.4, h: 2.3, d: 0.04, c: GLASS },
      { x: CX + 4.2, y: 1.55, z: CZ - 6.15, w: 3.4, h: 2.3, d: 0.04, c: GLASS },
    ], this.vcMat, this.room.ext);
    const archGeo = this.tinted(new THREE.TorusGeometry(3.4, 0.35, 8, 20, Math.PI), STONE); archGeo.translate(CX, 3.5, pz);
    const parts = [archGeo];
    const boardGeo = this.tinted(new THREE.BoxGeometry(1.5, 1.1, 0.08), 0xffe0a0); boardGeo.translate(CX, 3.1, pz - 0.1); parts.push(boardGeo);
    const frontGlow = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (frontGlow) { this.myGeos.push(frontGlow); const fg = new THREE.Mesh(frontGlow, this.lampMat); fg.castShadow = false; fg.matrixAutoUpdate = false; fg.updateMatrix(); this.room.ext.add(fg); }
    props.add(this.room.ext, 'sign', { x: CX, z: CZ - 11.5, rotY: Math.PI, text: 'CHESS HALL', color: 0xd8a23a });
    props.add(this.room.ext, 'lamp', { x: CX - 6.6, z: CZ - 10.5, rotY: Math.PI, color: 0xffd27a });
    props.add(this.room.ext, 'floodlight', { x: CX + 6.6, z: CZ - 10.5, rotY: Math.PI, color: 0xffe0a0 });
    props.add(this.room.ext, 'stall', { x: CX - 8.6, z: CZ - 10.5, rotY: Math.PI, text: 'TEA', color: 0x2f8f5b });
    props.add(this.room.group, 'desk', { x: GM.x, z: GM.z, rotY: -Math.PI / 2, text: 'GRANDMASTER' });
    props.add(this.room.ext, 'cones', { x: CX + 11, z: CZ - 15, rotY: Math.PI / 2, color: 0xd8322a });
  }

  private table(k: Room['kit'], x: number, z: number, top: number, leg: number) {
    k.box(x, FY, z, 1.5, 0.08, 1.0, top);
    for (const dx of [-0.65, 0.65]) for (const dz of [-0.4, 0.4]) k.box(x + dx, FY, z + dz, 0.08, 0.8, 0.08, leg);
  }

  private buildChessTables(r: Room) {
    const k = r.kit;
    const positions: [number, number][] = [[-7.6, -3.2], [-7.6, 0.2], [-4.4, -3.2], [-4.4, 0.2]];
    const geo = new THREE.CylinderGeometry(0.035, 0.05, 0.14, 8);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 3).fill(1), 3));
    const inst = new THREE.InstancedMesh(geo, this.vcMat, 32);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    let i = 0;
    for (const [u, v] of positions) {
      const bx = this.X(u), bz = this.Z(v);
      this.table(k, bx, bz, WOOD, WOOD_D);
      k.box(bx, FY + 0.09, bz, 1.3, 0.02, 0.85, 0x33402e);
      for (let row = 0; row < 2; row++) for (let c = 0; c < 4; c++) {
        dummy.position.set(bx - 0.45 + c * 0.3, FY + 0.17, bz + (row ? 0.22 : -0.22));
        dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(row ? 1.15 : 0.85); dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(row ? EBONY : IVORY)); i++;
      }
      this.chessSpots.push({ x: bx, z: bz + 1.0, board: this.chessSpots.length });
      const lampGeo = new THREE.SphereGeometry(0.09, 8, 6); lampGeo.translate(bx, FY + 1.15, bz); this.myGeos.push(lampGeo);
      r.group.add(new THREE.Mesh(lampGeo, this.lampMat));
      r.solid(bx, FY, bz, 0.75, 0.45, 0.5);
      r.look(bx, FY, bz + 1.1, Math.PI);
      r.seat(bx, FY, bz + 1.15, Math.PI);
    }
    inst.name = 'chesshall-pieces'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
  }

  private buildCardTables(r: Room) {
    const k = r.kit;
    for (const [u, v] of [[6.2, -3.2], [6.2, 0.2]] as [number, number][]) {
      const bx = this.X(u), bz = this.Z(v);
      k.box(bx, FY, bz, 2.0, 0.08, 1.1, WOOD);
      for (const dx of [-0.9, 0.9]) for (const dz of [-0.45, 0.45]) k.box(bx + dx, FY, bz + dz, 0.08, 0.8, 0.08, WOOD_D);
      k.box(bx, FY + 0.09, bz, 1.8, 0.02, 0.95, GREEN);
      for (let c = 0; c < 3; c++) k.box(bx - 0.5 + c * 0.5, FY + 0.11, bz, 0.18, 0.02, 0.26, PALE, 0, 0.6);
      k.box(bx, FY + 1.1, bz - 0.5, 0.7, 0.25, 0.12, GOLD, 0, 0.8);
      this.cardSpots.push({ x: bx, z: bz + 1.0 });
      r.solid(bx, FY, bz, 1.0, 0.45, 0.55);
      r.look(bx, FY, bz + 1.1, Math.PI);
    }
  }

  private buildPodium(r: Room) {
    const k = r.kit;
    const px = this.X(0), pz = this.Z(5.6);
    k.box(px, FY, pz, 1.4, 0.12, 0.7, WOOD);
    for (const dx of [-0.55, 0.55]) k.box(px + dx, FY, pz, 0.1, 1.0, 0.1, WOOD_D);
    k.box(px, FY + 1.05, pz - 0.3, 1.2, 0.08, 0.4, WOOD_D);
    k.box(px, FY + 2.0, this.Z(5.85), 3.2, 0.9, 0.06, WOOD_D);
    k.box(px, FY + 2.05, this.Z(5.8), 2.8, 0.6, 0.04, PALE, 0, 0.6);
    r.solid(px, FY, pz, 0.7, 0.55, 0.35);
    r.look(px, FY, pz - 1.2, 0);
  }

  private buildTrophyShelf(r: Room) {
    const k = r.kit;
    const sx = this.X(9.7), sz = this.Z(-1.5);
    for (let s = 0; s < 3; s++) {
      k.box(sx, FY + 0.6 + s * 0.55, sz, 0.3, 0.05, 3.4, WOOD);
      for (let j = 0; j < 4; j++) {
        const tz = sz - 1.3 + j * 0.85;
        k.lump(sx - 0.1, FY + 0.72 + s * 0.55, tz, 0.12, 0.22, 0.12, GOLD, 0, 1.0);
        k.box(sx - 0.1, FY + 0.62 + s * 0.55, tz, 0.2, 0.04, 0.2, WOOD_D);
      }
    }
    r.solid(sx, FY, sz, 0.15, 1.6, 1.7);
    r.look(sx - 1.1, FY, sz, -Math.PI / 2);
  }

  private buildTeaCounter(r: Room) {
    const k = r.kit;
    const dx = this.X(-7.6), dz = this.Z(4.4);
    k.box(dx, FY, dz, 2.8, 0.08, 1.1, WOOD);
    for (const dxx of [-1.25, 1.25]) for (const dzz of [-0.45, 0.45]) k.box(dx + dxx, FY, dz + dzz, 0.09, 0.8, 0.09, WOOD_D);
    k.lump(dx - 0.7, FY + 0.12, dz, 0.16, 0.12, 0.16, TEAL, 0, 1.2);
    for (let j = 0; j < 4; j++) k.box(dx + 0.55, FY + 0.1, dz - 0.4 + j * 0.26, 0.22, 0.14, 0.18, [RED, GREEN, TEAL, GOLD][j]);
    r.solid(dx, FY, dz, 1.4, 0.45, 0.55);
    r.look(dx, FY, dz - 1.1, 0);
  }

  private buildNoticeBoard(r: Room) {
    const k = r.kit;
    const bx = this.X(2.2), bz = this.Z(5.85);
    k.box(bx, FY + 1.6, bz, 3.4, 1.2, 0.06, WOOD_D);
    for (let j = 0; j < 5; j++) k.box(bx - 1.3 + j * 0.65, FY + 1.6, bz - 0.04, 0.5, 0.7, 0.02, j % 2 ? PALE : 0xd8cbb0, 0, 0.4);
    r.look(bx, FY, bz - 1.1, 0);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.41, kind, shown: false });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, GM.x, GM.z + 0.6, -Math.PI / 2, 'steward');
    for (const [u, v] of [[-7.6, -2.1], [-7.6, 1.3], [-4.4, -2.1], [-4.4, 1.3]] as [number, number][])
      this.person(u % 2 ? MODELS.woman : MODELS.man, u % 2 === 1, this.X(u), this.Z(v), Math.PI, 'chess');
    for (const [u, v] of [[6.2, -2.1], [6.2, -4.3], [6.2, 1.3], [6.2, -0.7], [5.0, -3.2], [7.4, -3.2]] as [number, number][])
      this.person(u % 2 ? MODELS.woman : MODELS.man, u % 2 === 1, this.X(u), this.Z(v), Math.PI, 'card');
  }

  private tickRoom(t: number, dt: number) {
    const cam = this.game.gfx.camera.position, dcx = cam.x - CX, dcz = cam.z - CZ;
    if (dcx * dcx + dcz * dcz > 300 * 300) return;
    const open = this.open();
    for (const p of this.people) {
      if (p.shown !== open) { p.shown = open; p.model.object.visible = open; }
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      const ry = p.kind === 'steward' ? -Math.PI / 2 + Math.sin(t * 0.45 + p.phase) * 0.3 : Math.PI + Math.sin(t * (p.kind === 'chess' ? 0.8 : 1.1) + p.phase) * (p.kind === 'chess' ? 0.12 : 0.2);
      if (Math.abs(ry - o.rotation.y) > 0.0005) o.rotation.y = ry;
      const py = FY + (p.kind === 'steward' ? 0 : Math.abs(Math.sin(t * (p.kind === 'chess' ? 0.7 : 1.0) + p.phase)) * (p.kind === 'chess' ? 0.012 : 0.015));
      if (Math.abs(py - o.position.y) > 0.0005) o.position.y = py;
    }
  }

  private stepGaze(dt: number) {
    this.gazeTimer -= dt;
    if (this.gazeTimer <= 0) {
      this.gazeTimer = 2.4;
      this.gazeTarget = (this.gazeTarget + 1) % Math.max(1, this.chessSpots.length);
    }
    const want = this.boardAngle(this.gazeTarget);
    let off = want - this.gazeYaw;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    this.gazeYaw += off * Math.min(1, dt * 3.2);
    if (Math.abs(this.gazeYaw - this.lastConeYaw) > 0.001) { this.lastConeYaw = this.gazeYaw; this.cone.rotation.y = this.gazeYaw; }
    this.spottedFlash = Math.max(0, this.spottedFlash - dt * 2);
    const spotted = this.mode === 'chess' && this.watchedBoard() === this.spotBoard;
    const hex = this.spottedFlash > 0.3 || spotted ? 0xff4433 : 0xffd27a;
    if (hex !== this.lastLampHex) { this.lastLampHex = hex; this.lampMat.emissive.setHex(hex); }
    const ei = Math.round(((this.spottedFlash > 0.3 || spotted ? 2.2 : 1.1) + Math.sin(this.game.time * 3) * 0.15) * 20) / 20;
    if (ei !== this.lastLampEi) { this.lastLampEi = ei; this.lampMat.emissiveIntensity = ei; }
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endMode() {
    this.mode = 'none'; this.lastBody = ''; this.lastGaze = -1; this.pBtns.innerHTML = '';
    this.panel.style.display = 'none';
  }

  private startRun(spot: { x: number; z: number; board: number }) {
    this.mode = 'chess'; this.runT = RUN_TIME; this.move = 0; this.clean = 0;
    this.startX = spot.x; this.startZ = spot.z; this.spotBoard = spot.board;
    this.answers = []; for (let i = 0; i < 12; i++) this.answers.push(Math.floor(Math.random() * 3));
    this.show('BLIND-SPOT MATCH - GRANDMASTER WATCHES', false);
    this.renderChessOptions();
  }

  private renderChessOptions() {
    const watched = this.watchedBoard() === this.spotBoard;
    const body = `Move ${this.move + 1} - clean ${this.clean}/${GOAL} - ${Math.ceil(this.runT)} s left - ${watched ? 'HIS GAZE IS ON YOUR BOARD: wait!' : 'Blind spot - move now!'}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.clean / GOAL * 100).toFixed(1)}%`;
    this.pBtns.innerHTML = '';
    MOVES[this.move % MOVES.length].forEach((label, i) => {
      const b = document.createElement('button');
      b.textContent = `${i + 1}. ${label}`;
      b.style.cssText = 'flex:1;padding:8px 4px;background:#3a2f14;border:1px solid #d8a23a;border-radius:6px;color:#ffe9b8;font-family:Rajdhani,sans-serif;font-size:14px;font-weight:700;cursor:pointer';
      b.onclick = () => this.pickChess(i);
      this.pBtns.appendChild(b);
    });
  }

  private pickChess(i: number) {
    if (this.mode !== 'chess') return;
    if (this.watchedBoard() === this.spotBoard) {
      this.runT -= 10; this.spottedFlash = 1;
      this.game.bus.emit('toast', { big: 'CAUGHT IN HIS GAZE', small: '-10 s - wait for the blind spot' });
      this.renderChessOptions();
      return;
    }
    if (i === this.answers[this.move % this.answers.length]) {
      this.clean++;
      this.game.bus.emit('toast', { big: `BLIND-SPOT MOVE ${this.clean}/${GOAL}`, small: 'Clean - the grandmaster never saw it' });
    } else {
      this.game.shake += 0.008;
      this.game.bus.emit('toast', { big: 'BLUNDER', small: `The hall needed: ${MOVES[this.move % MOVES.length][this.answers[this.move % this.answers.length]]}` });
    }
    this.move++;
    if (this.clean >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'chess hall blind-spot match' });
      this.game.bus.emit('toast', { big: `HALL BANKED ${GOAL} CLEAN MOVES`, small: `+${PAY.job} dollars` });
      this.endMode();
      return;
    }
    this.renderChessOptions();
  }

  private startCards(x: number, z: number) {
    if (this.game.player.cash < STAKE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A card hand costs ${STAKE} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -STAKE, reason: 'card hall stake' });
    this.mode = 'cards'; this.calls = 0; this.round = 0; this.markPhase = 0;
    this.startX = x; this.startZ = z;
    this.show('CARD HAND - 10 DOLLAR STAKE', true);
    this.pBody.textContent = 'Call (E) in the green, raise (D) to bluff, fold (F). Two good calls win.';
    this.pBtns.innerHTML = '';
  }

  private updateCards(dt: number) {
    this.markPhase += dt * 2.2;
    const pos = 50 + 50 * Math.sin(this.markPhase);
    const green = pos >= 42 && pos <= 58;
    if (this.game.input.pressed('KeyE')) {
      if (green) {
        this.calls++;
        this.game.shake += 0.005;
        this.game.bus.emit('toast', { big: `CALL ${this.calls}/2 - GOOD`, small: 'The house folds respectfully' });
        if (this.calls >= 2) {
          const gain = 80 + Math.round(70 * Math.random());
          this.game.bus.emit('cash', { amount: gain, reason: 'card hall hand' });
          this.game.bus.emit('toast', { big: 'POT WON', small: `+${gain} dollars - the steward nods` });
          this.endMode(); return;
        }
      } else this.game.bus.emit('toast', { big: 'CALL MISSED', small: 'Marker was outside the green - round lost' });
      this.round++;
    } else if (this.game.input.pressed('KeyD')) {
      if (Math.random() < 0.4) {
        this.game.shake += 0.02;
        this.game.bus.emit('toast', { big: 'BLUFF CAUGHT', small: `The steward spots it - stake lost` });
        this.endMode(); return;
      }
      this.game.bus.emit('toast', { big: 'BLUFF HELD', small: 'The house backs down - one good call banked' });
      this.calls++;
      if (this.calls >= 2) {
        const gain = 80 + Math.round(70 * Math.random());
        this.game.bus.emit('cash', { amount: gain, reason: 'card hall bluff' });
        this.endMode(); return;
      }
    } else if (this.game.input.pressed('KeyF')) {
      this.game.bus.emit('toast', { big: 'FOLDED', small: 'Stake stays with the house' });
      this.endMode(); return;
    }
    if (this.round >= 3) {
      this.game.bus.emit('toast', { big: 'HAND OVER', small: this.calls >= 2 ? 'Pot won' : 'The house keeps the pot' });
      this.endMode(); return;
    }
    const body = `CARD HAND - round ${Math.min(3, this.round + 1)}/3 - good calls ${this.calls}/2 - marker ${Math.round(pos)}% (green 42-58%) - E call / D bluff / F fold`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.calls / 2 * 100).toFixed(1)}%`;
    this.pMark.style.left = `${pos.toFixed(1)}%`;
  }

  private buyTea() {
    if (this.game.time < this.teaReady) {
      this.game.bus.emit('toast', { big: 'TEA STILL BREWING', small: 'One tea every 30 seconds' });
      return;
    }
    if (this.game.player.cash < TEA_COST) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A tea costs ${TEA_COST} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -TEA_COST, reason: 'chess hall tea' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.teaReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'TEA SERVED', small: '+10 HP - bergamot and good company' });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position, dcx = cam.x - CX, dcz = cam.z - CZ;
    if (dcx * dcx + dcz * dcz > 300 * 300) return;
    const p = this.game.player.position;
    const roomVis = this.room.group.visible;
    if (roomVis !== this.visible) this.visible = roomVis;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.stepGaze(Math.min(dt, 0.05));
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 7) { this.endMode(); return; }
      if (this.mode === 'chess') {
        this.runT -= dt;
        if (this.runT <= 0) {
          this.game.bus.emit('toast', { big: 'TIME - NO BANK', small: `${this.clean}/${GOAL} clean moves - the grandmaster wins the hour` });
          this.endMode();
        } else {
          const w = this.watchedBoard();
          if (w !== this.lastGaze) { this.lastGaze = w; this.renderChessOptions(); }
          const body = `Clean ${this.clean}/${GOAL} - ${Math.ceil(this.runT)} s left - ${w === this.spotBoard ? 'HIS GAZE IS ON YOUR BOARD' : 'Blind spot open'}`;
          if (body !== this.lastHint) { this.lastHint = body; this.hint.textContent = body; }
          this.pFill.style.width = `${(this.clean / GOAL * 100).toFixed(1)}%`;
        }
      } else if (this.mode === 'cards') this.updateCards(dt);
      return;
    }
    if (this.game.player.vehicle || this.game.dead) { if (this.lastHintOp !== '0') { this.lastHintOp = '0'; this.hint.style.opacity = '0'; } return; }
    if (!this.open()) {
      if (this.lastHint !== 'CHESS HALL - CLOSED (15:00-23:00)') { this.lastHint = 'CHESS HALL - CLOSED (15:00-23:00)'; this.hint.textContent = this.lastHint; }
      const op = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      if (op !== this.lastHintOp) { this.lastHintOp = op; this.hint.style.opacity = op; }
      return;
    }
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function') {
      for (const s of this.chessSpots) {
        if (this.dist(s.x, s.z) < 2.6) {
          const watched = this.watchedBoard() === s.board;
          interact.offer({ id: `chess-${s.board}`, x: s.x, y: 1, z: s.z, r: 2.6, priority: 3,
            label: watched ? 'Make a move - under his gaze!' : 'Make a blind-spot move', act: () => this.startRun(s) });
        }
      }
      for (let i = 0; i < this.cardSpots.length; i++) {
        const s = this.cardSpots[i];
        if (this.dist(s.x, s.z) < 2.4) interact.offer({ id: `cards-${i}`, x: s.x, y: 1, z: s.z, r: 2.4, priority: 3, label: `Card hand: ${STAKE} dollars`, act: () => this.startCards(s.x, s.z) });
      }
      if (this.dist(this.teaPos.x, this.teaPos.z) < 2.4) interact.offer({ id: 'tea', x: this.teaPos.x, y: 1, z: this.teaPos.z, r: 2.4, priority: 3, label: `Tea: ${TEA_COST} dollars, +10 HP`, act: () => this.buyTea() });
    }
    if (this.lastHint !== '') { this.lastHint = ''; this.hint.textContent = ''; }
    if (this.lastHintOp !== '0') { this.lastHintOp = '0'; this.hint.style.opacity = '0'; }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.endMode();
    if (this.parked && this.game.player.vehicle !== this.parked) { try { this.game.removeVehicle(this.parked); } catch { /* already gone */ } }
    this.parked = null;
    this.game.gfx.scene.remove(this.root);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hint.remove();
    this.panel.remove();
    try { dropInteriors((r) => r.name === 'ChessHall'); } catch { /* registry gone */ }
    delete (this.game as any).chessHall;
  }
}
