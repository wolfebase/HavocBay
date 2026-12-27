/**
 * S37 — Sunset Shore surf school: an 18 x 12 m walk-in lifeguard station at block
 * centre (41, 369), south door on the wall at z=375 (approach 41, 377) facing +z.
 * Built on the Room / INTERIORS pattern (id 'surfschool'), so InteriorLife opens the
 * door and portal-culls the room. Inside: 8 instanced surfboards on 4 west-wall
 * racks, wetsuit cubbies, a rescue board and ring-buoy wall, a radio desk, 2
 * instructors and 5 pupils, a tide chart and lockers. Real play: E at a rack rents
 * a board (10 dollars, 10 real minutes) and teleports you to the break at
 * (41, 0, 560) for a balance ride — A/D fight the 3 s wave cycle, wiping out
 * respawns you on the sand, staying up 20 s pays 50 dollars. E at the radio desk
 * during a swimmer-in-trouble call (every 3-6 min, 08:00-19:00) sends you out to
 * swim the marker down for 100-250 dollars and +1 respect. debug() for the show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Game, System } from '../core/Game';
import { Room } from './Interiors';
import { DressKit } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, tint } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { waterHeight } from '../entities/Boat';
import { Player } from '../entities/Player';

const CX = 41, CZ = 369;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const SAND = 0xe8d9b0, SAND2 = 0xdfcda3, WOOD = 0x9a6a42, WOOD2 = 0x7d5432, DARK = 0x22262c;
const TEAL = 0x14a8a0, CORAL = 0xff5a3a, SKY = 0x7fd8e8, WHITE = 0xf2f0e8;
const RENT_PRICE = 10, RENT_TIME = 600, RIDE_TIME = 60, PAY_AT = 20, PAY_CASH = 50;
const BREAK_Z = 560, SAND_Z = 500;
const TIDE_TIME = 120, TIDE_GATE_X = [-5, 5, -6, 6, -4], TIDE_GATE_Z = [540, 515, 490, 465, 440];

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'instructor' | 'pupil'; shown: boolean; }

export class RoomSurfSchool implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private room!: Room;
  private root: THREE.Group | null = null;
  private disposed = false;
  private tideGroup = new THREE.Group();
  private gateHandles: InstHandle[] = [];
  private tideGeo: THREE.BufferGeometry | null = null;
  private tideMat: THREE.PointsMaterial | null = null;
  private tidePos = new Float32Array(48 * 3);
  private lastPush = 99;
  private tide = false; private tideLeft = 0; private tideGate = 0; private tideClean = 0; private prevRideZ = BREAK_Z;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private standMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.05 });
  private glowMat = mats.std({ color: 0xffd23f, emissive: 0xffd23f, emissiveIntensity: 1.2, roughness: 0.4 });
  private markerBeam: InstHandle | null = null;
  private lastSignI = -1; private lastTideOp = -1; private lastMarkerScale = 1;
  private markerShown = false; private boardShown = false;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private patrons: CharacterModel[] = [];
  private racks: { x: number; z: number }[] = [];
  private radioPos = { x: CX + 6.5, z: CZ + 4.3 };
  private rentalUntil = -1;
  private surfing = false;
  private rideT = 0;
  private lean = 0;
  private wavePhase = 0;
  private rideX = CX;
  private rideZ = BREAK_Z;
  private paid20 = false;
  private boardMesh = new THREE.Group();
  private marker = new THREE.Group();
  private callState: 'none' | 'awaiting' | 'rescue' = 'none';
  private nextCallIn = 150;
  private callLeft = 0;
  private callTarget = { x: CX, z: BREAK_Z };
  private rescued = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private lastHint = ''; private lastHintOp = ''; private lastFill = ''; private lastMark = '';
  private setHint(s: string, op: string) { if (s !== this.lastHint) { this.lastHint = s; this.hint.textContent = s; } if (op !== this.lastHintOp) { this.lastHintOp = op; this.hint.style.opacity = op; } }
  private setMarkerVisible(v: boolean) { if (v === this.markerShown) return; this.markerShown = v; this.marker.visible = v; }
  private setBoardVisible(v: boolean) { if (v === this.boardShown) return; this.boardShown = v; this.boardMesh.visible = v; }

  constructor(private game: Game) {
    (game as any).surfschool = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(8,28,32,.92);border:1px solid #14a8a0;border-radius:10px;padding:12px 16px;color:#dffaff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(20,168,160,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fd8e8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#14a8a0,#ffd23f)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0a2226;border:1px solid #14a8a0;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  busy() { return this.surfing || this.tide; }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ, boards: this.racks.length * 2,
      rescue: this.callState, surfing: this.surfing, tide: this.tide, tideGate: this.tideGate, tideClean: this.tideClean, tideLeft: +this.tideLeft.toFixed(1),
      rental: this.game.time < this.rentalUntil,
      rescued: this.rescued, lean: +this.lean.toFixed(2), rideT: +this.rideT.toFixed(1),
      patrons: this.patrons.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'surf-school-root'; this.root = root; this.game.gfx.scene.add(root);
    this.tideGroup.name = 'surf-tide-gates'; this.game.gfx.scene.add(this.tideGroup);
    const r = new Room('Surfschool', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // Standing parts (hut front, racks, radio desk, chart, boards, buoys, ride board) merge into one
    // vertex-colour mesh per parent on this.standMat; sb takes a centre, unlike DressKit.box.
    const stand: THREE.BufferGeometry[] = [], standExt: THREE.BufferGeometry[] = [];
    const sb = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, roll = 0) => {
      const g = tint(new THREE.BoxGeometry(w, h, d), hex);
      if (roll) g.rotateZ(roll);
      g.translate(x, y, z); arr.push(g);
    };
    const flushStand = (arr: THREE.BufferGeometry[], parent: THREE.Object3D, name: string) => {
      if (!arr.length) return; const geo = mergeGeometries(arr, false); arr.length = 0;
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, this.standMat); mesh.name = name; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); parent.add(mesh);
    };
    // weathered-wood deck planks + sand patch by the door
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD : WOOD2, 0, 0, 4);
    k.box(CX, FY + 0.02, this.Z(4.6), 5, 0.03, 2.2, SAND, 0, 0, 4);
    // north + side walls, south wall with a door gap at u=0
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x5aa8a0);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x4a90a0);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.75), FY, this.Z(6), 6.5, H, 0.15, 0x5aa8a0);
      r.solid(this.X(s * 5.75), FY, this.Z(6), 3.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(6), 2.2, H - 2.55, 0.15, 0x5aa8a0);
    r.solid(CX, FY + 2.55, this.Z(6), 1.1, (H - 2.55) / 2, 0.08);
    // two north windows looking out over the shore
    for (const u of [-5.5, 5.5]) {
      k.box(this.X(u), FY, this.Z(-HD), 3.2, 1.05, 0.16, 0x3d7a84);
      k.box(this.X(u), FY + 2.55, this.Z(-HD), 3.2, H - 2.55, 0.16, 0x3d7a84);
      k.box(this.X(u), FY + 1.05, this.Z(-HD - 0.05), 3.2, 0.05, 0.05, SKY, 0, 1.4);
      r.window(this.X(u), FY + 1.8, this.Z(-HD), 0, -1, 1.6);
      sb(standExt, 3.2, 1.5, 0.03, this.X(u), FY + 1.8, this.Z(-HD), SKY);
      const imp = new THREE.Mesh(tint(new THREE.BoxGeometry(3.2, 1.5, 0.02), SKY), this.standMat);
      imp.geometry.translate(this.X(u), FY + 1.8, this.Z(-HD - 0.25)); imp.name = 'surf-impostor'; r.impostor(imp);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-7, -3, 1, 5, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, DARK, 3.4);
    // ---- 4 surfboard racks on the west wall (8 boards, one standing batch) ----
    const boardCols = [0xffe9c8, 0xff5a3a, 0x35c1c9, 0xffd23f, 0xf15bb5, 0x7ad37a, 0xf2f0e8, 0x2f4a6d];
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      this.racks.push({ x: this.X(-8.3), z });
      sb(stand, 0.35, 1.5, 2.0, this.X(-8.7), FY + 0.75, z, WOOD2);
      sb(stand, 0.35, 0.08, 2.0, this.X(-8.7), FY + 1.54, z, WOOD);
      sb(stand, 0.12, 0.7, 0.12, this.X(-8.55), FY + 0.35, z - 0.85, DARK);
      sb(stand, 0.12, 0.7, 0.12, this.X(-8.55), FY + 0.35, z + 0.85, DARK);
      r.solid(this.X(-8.7), FY, z, 0.2, 0.75, 1.0);
    }
    for (let i = 0; i < 8; i++) {
      const rack = this.racks[i >> 1], off = i % 2 ? 0.32 : -0.32;
      sb(stand, 0.5, 2.3, 0.14, rack.x + off, FY + 1.25, rack.z + (i % 2 ? 0.18 : -0.18), boardCols[i], 0.18);
      r.look(rack.x + 1.1, FY, rack.z, Math.PI / 2);
    }
    // ---- wetsuit cubbies on the east wall ----
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.5 + i * 1.8);
      k.box(this.X(8.6), FY, z, 0.5, 1.9, 1.5, WOOD);
      k.box(this.X(8.6), FY + 1.9, z, 0.55, 0.06, 1.55, WOOD2);
      k.box(this.X(8.3), FY + 0.35, z, 0.2, 0.9, 0.7, [0x1a2a3a, 0x2a4a2a, 0x3a2a4a, 0x1a3a3a, 0x4a3a1a, 0x2a2a4a][i]);
      k.box(this.X(8.3), FY + 1.3, z, 0.2, 0.45, 0.7, [0x35c1c9, 0xff5a3a, 0xffd23f, 0xf15bb5, 0x7ad37a, 0xffe9c8][i]);
      r.solid(this.X(8.6), FY, z, 0.28, 0.95, 0.75);
      r.look(this.X(8.3), FY, z, -Math.PI / 2);
    }
    // ---- rescue board + ring-buoy wall on the north wall ----
    sb(stand, 0.55, 2.4, 0.14, this.X(-1.5), FY + 1.2, this.Z(-5.5), CORAL);
    sb(stand, 0.6, 0.08, 0.2, this.X(-1.5), FY + 2.44, this.Z(-5.5), DARK);
    sb(stand, 0.7, 1.9, 0.12, this.X(-2.6), FY + 0.95, this.Z(-5.5), 0x35c1c9);
    sb(stand, 0.75, 0.08, 0.18, this.X(-2.6), FY + 1.94, this.Z(-5.5), DARK);
    r.solid(this.X(-1.5), FY, this.Z(-5.5), 0.3, 1.2, 0.08);
    r.look(this.X(-1.5), FY, this.Z(-4.4), 0);
    for (let i = 0; i < 3; i++) stand.push(tint(new THREE.TorusGeometry(0.34, 0.09, 8, 14), i % 2 ? 0xffffff : CORAL).translate(this.X(1.2 + i * 0.95), FY + 1.7, this.Z(-5.7)));
    // ---- radio desk (south-east) ----
    const rx = this.radioPos.x, rz = this.radioPos.z;
    sb(stand, 3.4, 0.85, 0.9, rx, FY + 0.425, rz, WOOD);
    sb(stand, 3.6, 0.07, 1.0, rx, FY + 0.885, rz, WOOD2);
    sb(stand, 0.8, 0.5, 0.5, rx - 1.1, FY + 1.17, rz, DARK);
    sb(stand, 0.28, 0.14, 0.2, rx - 1.1, FY + 0.99, rz, 0x7fe8ff);
    sb(stand, 0.02, 0.7, 0.02, rx - 1.1, FY + 1.27, rz, DARK);
    sb(stand, 0.6, 0.35, 0.45, rx + 0.8, FY + 1.095, rz, 0x1a6a9a);
    sb(stand, 0.26, 0.08, 0.2, rx + 0.8, FY + 1.31, rz, 0xffd23f);
    sb(stand, 0.12, 0.22, 0.12, rx + 1.4, FY + 1.03, rz, 0xff5a3a);
    r.solid(rx, FY, rz, 1.7, 0.45, 0.45);
    r.look(rx, FY, rz - 1.3, Math.PI);
    // ---- lockers + bench along the south wall (west) ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(-6.5 + i * 1.1);
      k.box(x, FY, this.Z(5.6), 1.0, 1.9, 0.45, [TEAL, CORAL, 0x35c1c9, 0xffd23f][i]);
      k.box(x + 0.42, FY + 0.95, this.Z(5.6), 0.06, 0.06, 0.06, DARK);
      r.solid(x, FY, this.Z(5.6), 0.5, 0.95, 0.24);
    }
    k.box(this.X(-4.6), FY, this.Z(5.3), 2.6, 0.4, 0.5, WOOD);
    k.box(this.X(-4.6), FY + 0.4, this.Z(5.3), 2.7, 0.1, 0.55, SAND);
    // ---- tide chart on the north wall (panel + wave strips, one standing batch) ----
    sb(stand, 2.6, 1.95, 0.05, this.X(4.5), FY + 2.0, this.Z(-5.85), 0xf4ecd8);
    for (let i = 0; i < 4; i++) sb(stand, 2.4, 0.09, 0.06, this.X(4.5), FY + 1.5 + i * 0.32, this.Z(-5.82), TEAL);
    sb(stand, 2.4, 0.12, 0.06, this.X(4.5), FY + 1.12, this.Z(-5.82), CORAL);
    // floor mats + beach cones
    for (let i = 0; i < 3; i++) {
      k.prism(this.X(-5 + i * 5), FY, this.Z(0), 0.22, 0.55, CORAL, 10);
      k.box(this.X(-5 + i * 5), FY + 0.55, this.Z(0), 0.34, 0.05, 0.34, CORAL, 0, 1.2);
    }
    r.door('swing', CX, FY, this.Z(6), 0, 1, 2.2, 2.5, this.standMat, TEAL);
    flushStand(stand, r.group, 'surf-standing');
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: rx, y: FY, z: rz - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(6), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Surfschool@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + neon sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x5aa8a0, false, 2);
    ex.flush(r.ext, 'surfschool-shell', this.standMat, 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#06222a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#14a8a0'; g.shadowBlur = 18; g.fillStyle = '#d8fbff'; g.fillText('TIDE & TAIL SURF SCHOOL', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(6) + 0.14); sign.name = 'surfschool-sign';
    r.ext.add(sign);
    // Sunset Shore front: sand-stucco panel + turquoise trim and racks, one standing batch.
    sb(standExt, W + 0.3, H, 0.3, CX, FY + H / 2, this.Z(6) + 0.18, SAND);
    sb(standExt, W + 0.5, 0.35, 0.42, CX, FY + H - 0.1, this.Z(6) + 0.18, TEAL);
    sb(standExt, W + 0.5, 0.22, 0.42, CX, FY + 0.12, this.Z(6) + 0.18, TEAL);
    for (const u of [-6, -4.5, -3]) {
      sb(standExt, 0.16, 1.6, 0.16, this.X(u), FY + 0.8, this.Z(6) + 1.1, TEAL);
      sb(standExt, 0.16, 1.6, 0.16, this.X(u), FY + 0.8, this.Z(6) + 1.9, TEAL);
      sb(standExt, 0.16, 0.14, 0.96, this.X(u), FY + 1.62, this.Z(6) + 1.5, TEAL);
      sb(standExt, 0.16, 0.14, 0.96, this.X(u), FY + 0.35, this.Z(6) + 1.5, TEAL);
    }
    flushStand(standExt, r.ext, 'surf-front');
    props.add(r.ext, 'neon', { x: CX, y: FY + H + 0.75, z: this.Z(6) + 0.35, text: 'SURF', color: TEAL });
    props.add(r.ext, 'lamp', { x: CX - 7.5, z: this.Z(6) + 1.8, color: TEAL });
    props.add(r.ext, 'desk', { x: CX + 6.5, z: this.Z(6) + 1.6, rotY: Math.PI, text: 'TIDE PUSH', color: TEAL });
    props.add(r.ext, 'stall', { x: CX - 7.5, z: this.Z(6) + 3.2, text: 'BOARDS', color: CORAL });
    props.add(r.ext, 'barrels', { x: CX + 5, z: this.Z(6) + 2.8, color: TEAL });
    props.add(r.ext, 'floodlight', { x: CX + 8.2, z: this.Z(6) + 1.2, rotY: Math.PI, color: 0xffe9a8 });
    // One Points pool: foam line + tide arrow, swung by the 5 s tide push on one unique material.
    this.tideGeo = new THREE.BufferGeometry();
    this.tideGeo.setAttribute('position', new THREE.BufferAttribute(this.tidePos, 3));
    this.tideMat = new THREE.PointsMaterial({ color: 0x7fe8ff, size: 0.32, transparent: true, opacity: 0.95, depthWrite: false });
    const pts = new THREE.Points(this.tideGeo, this.tideMat); pts.name = 'surf-tide-points'; pts.frustumCulled = false; r.ext.add(pts);
    for (let i = 0; i < TIDE_GATE_Z.length; i++)
      this.gateHandles.push(inst.add('hoop', { x: CX + TIDE_GATE_X[i], y: 0.8, z: TIDE_GATE_Z[i], scale: 2.4, color: 0x35c1c9, owner: this.tideGroup, visible: false }));
    // ride board (one standing batch, moved as a group) + rescue marker (glow ring + SharedInst beam)
    const rideParts = [tint(new THREE.BoxGeometry(0.55, 0.09, 2.3), CORAL), tint(new THREE.BoxGeometry(0.04, 0.3, 0.4), DARK).translate(0, -0.1, -1.0)];
    const rideGeo = mergeGeometries(rideParts, false); rideParts.forEach((g) => g.dispose());
    if (rideGeo) { const board = new THREE.Mesh(rideGeo, this.standMat); board.position.y = 0.1; this.boardMesh.add(board); }
    this.boardMesh.visible = false; this.game.gfx.scene.add(this.boardMesh);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.12, 8, 28), this.glowMat);
    ring.rotation.x = Math.PI / 2; ring.name = 'surf-rescue-marker'; this.marker.add(ring);
    this.markerBeam = inst.add('beam', { x: CX, y: 0, z: BREAK_Z, color: 0xffd23f, owner: this.marker, visible: false });
    this.marker.visible = false; this.game.gfx.scene.add(this.marker);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: FY, phase: this.people.length * 1.37, kind, shown: false });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(6.5), this.Z(3.2), Math.PI, 'idle', 'instructor');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(-1.5), Math.PI / 2, 'idle', 'instructor');
    this.person(MODELS.man, false, this.X(-6.8), this.Z(-3.8), Math.PI / 2, 'walk', 'pupil');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(1.2), Math.PI / 2, 'walk', 'pupil');
    this.person(MODELS.man, false, this.X(2), this.Z(2), 0.4, 'idle', 'pupil');
    this.person(MODELS.woman, true, this.X(3.2), this.Z(-2), -0.5, 'idle', 'pupil');
    this.person(MODELS.man, false, this.X(-3.5), this.Z(4.5), Math.PI, 'walk', 'pupil');
    this.patrons = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 200 * 200) return;
    const open = this.open();
    for (const p of this.people) {
      const show = open || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 <= 60 * 60; // never hide near the camera
      if (show !== p.shown) { p.shown = show; p.model.object.visible = show; }
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'instructor') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.35 + (p.phase > 2 ? Math.PI / 2 : Math.PI);
      else o.position.y = FY + Math.abs(Math.sin(t * 4 + p.phase)) * 0.025;
    }
  }

  private tidePush() { return Math.sin(this.game.time * (Math.PI * 2) / 5); }

  private updateTideVisual() {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 200 * 200) return;
    const push = this.tidePush();
    if (Math.abs(push - this.lastPush) < 0.01 || !this.tideGeo) return;
    this.lastPush = push;
    for (let i = 0; i < 24; i++) { this.tidePos[i * 3] = CX - 9 + i * 0.8 + push * 1.2; this.tidePos[i * 3 + 1] = 0.18; this.tidePos[i * 3 + 2] = this.Z(6) + 2.2 + Math.sin(i * 1.7) * 0.08; }
    for (let i = 0; i < 24; i++) { const t = i / 23; this.tidePos[24 + i * 3] = CX + push * 4.5 - t * 3; this.tidePos[24 + i * 3 + 1] = 1.35 - t * 0.4; this.tidePos[24 + i * 3 + 2] = this.Z(6) + 1.2 + (t < 0.5 ? (0.5 - t) * 1.7 : (t - 0.5) * 1.7); }
    this.tideGeo.attributes.position.needsUpdate = true;
    if (this.tideMat) { const op = Math.round((0.85 + this.game.gfx.night * 0.15 + push * 0.05) * 100) / 100; if (op !== this.lastTideOp) { this.lastTideOp = op; this.tideMat.opacity = op; } }
  }

  private startTide() {
    if (this.tide || this.surfing) return;
    if (!charge(this.game, PAY.petty, 'tide push')) { this.game.bus.emit('toast', { big: 'TIDE PUSH', small: `${PAY.petty} dollars needed` }); return; }
    this.surfing = true; this.tide = true; this.tideLeft = TIDE_TIME; this.tideGate = 0; this.tideClean = 0;
    this.rideT = 0; this.lean = 0; this.wavePhase = 0; this.paid20 = false; this.rideX = CX; this.rideZ = BREAK_Z; this.prevRideZ = BREAK_Z;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(CX, -0.6, BREAK_Z));
    this.setBoardVisible(true);
    this.gateHandles.forEach((h, i) => { h.set(CX + TIDE_GATE_X[i], 0.8, TIDE_GATE_Z[i], 2.4); h.setColor(0x35c1c9); h.setVisible(true); });
    this.pTitle.textContent = 'TIDE PUSH';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'TIDE PUSH', small: 'Steer into the arrow - 5 foam gates, 120 s' });
    this.game.bus.emit('mission', { kind: 'start', id: 'surf-tide-push', text: 'Ride the tide through 5 foam gates' });
  }

  private endTide(win: boolean, wipe: boolean) {
    this.surfing = false; this.tide = false; this.setBoardVisible(false);
    this.gateHandles.forEach((h) => h.setVisible(false));
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, SAND_Z));
    this.panel.style.display = 'none'; this.lastBody = ''; this.lastFill = ''; this.lastMark = '';
    if (win) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide push' }); this.game.bus.emit('mission', { kind: 'pass', id: 'surf-tide-push' }); this.game.bus.emit('toast', { big: 'TIDE PUSH CLEAR!', small: `5 clean gates - +${PAY.job} dollars` }); }
    else if (wipe) { this.game.bus.emit('mission', { kind: 'fail', id: 'surf-tide-push' }); this.game.bus.emit('toast', { big: 'WIPEOUT!', small: 'The tide shoved you off the board' }); }
    else { this.game.bus.emit('mission', { kind: 'fail', id: 'surf-tide-push' }); this.game.bus.emit('toast', { big: 'TIDE PUSH OVER', small: `${this.tideClean} clean gates - need 5` }); }
  }

  private stepTide(dt: number) {
    this.tideLeft -= dt; this.rideT += dt;
    const push = this.tidePush();
    const shove = ((this.game as any).weather?.raining ? 2.2 : 1.7);
    this.lean += (push * shove + this.game.input.axis('KeyA', 'KeyD') * 3.2) * dt;
    this.lean *= Math.exp(-dt * 0.45);
    const prevZ = this.rideZ;
    this.rideZ -= 4.5 * dt; this.rideX = CX + this.lean * 6;
    const wh = waterHeight(this.rideX, this.rideZ, this.game.time);
    const feet = wh - 1.05 + Math.sin(this.game.time * 2.1) * 0.03;
    this.game.player.body.setTranslation({ x: this.rideX, y: feet + Player.HALF_H + Player.RADIUS, z: this.rideZ }, true);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.position.set(this.rideX, feet, this.rideZ);
    this.game.player.facing = Math.PI;
    this.boardMesh.position.set(this.rideX, wh + 0.12, this.rideZ);
    this.boardMesh.rotation.set(0, Math.PI, this.lean * 0.5);
    if (this.tideGate < TIDE_GATE_Z.length && prevZ > TIDE_GATE_Z[this.tideGate] && this.rideZ <= TIDE_GATE_Z[this.tideGate]) {
      const dx = Math.abs(this.rideX - (CX + TIDE_GATE_X[this.tideGate]));
      const h = this.gateHandles[this.tideGate];
      if (dx <= 2.5) { this.tideClean++; if (h) h.setColor(0x3cdc5a); this.game.bus.emit('toast', { big: `GATE ${this.tideGate + 1} CLEAN`, small: `${this.tideClean}/5 clean` }); }
      else { this.tideLeft -= 10; if (h) h.setColor(0xff4433); this.game.bus.emit('toast', { big: `GATE ${this.tideGate + 1} AGAINST THE SHOVE`, small: '-10 s - steer into the arrow' }); }
      this.tideGate++;
    }
    const body = `TIDE PUSH gate ${this.tideGate}/5 clean ${this.tideClean} - ${Math.max(0, Math.ceil(this.tideLeft))}s - steer into the arrow`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    const fill = `${Math.round(Math.max(0, this.tideLeft) / TIDE_TIME * 100)}%`;
    if (fill !== this.lastFill) { this.lastFill = fill; this.pFill.style.width = fill; }
    const mark = `${(this.lean * 50 + 50).toFixed(1)}%`;
    if (mark !== this.lastMark) { this.lastMark = mark; this.pMark.style.left = mark; }
    if (this.tideClean >= 5) this.endTide(true, false);
    else if (Math.abs(this.lean) > 1.2) this.endTide(false, true);
    else if (this.tideLeft <= 0) this.endTide(false, false);
    else if (this.game.input.pressed('KeyE')) this.endTide(false, false);
    this.prevRideZ = this.rideZ;
  }

  private startSurf() {
    if (this.game.player.cash < RENT_PRICE) { this.game.bus.emit('toast', { big: 'SURF SCHOOL', small: `Board rental is ${RENT_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -RENT_PRICE, reason: 'surf board rental' });
    this.rentalUntil = this.game.time + RENT_TIME;
    this.surfing = true; this.tide = false; this.rideT = 0; this.lean = 0; this.wavePhase = 0; this.paid20 = false;
    this.rideX = CX; this.rideZ = BREAK_Z;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(CX, -0.6, BREAK_Z));
    this.setBoardVisible(true);
    this.pTitle.textContent = 'SURFING THE BREAK';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'BOARD UP', small: 'A/D to fight the wave - stay up 20 s for 50 dollars' });
  }

  private endSurf(wipe: boolean) {
    this.surfing = false; this.setBoardVisible(false);
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, SAND_Z));
    this.panel.style.display = 'none'; this.lastBody = '';
    if (wipe) this.game.bus.emit('toast', { big: 'WIPEOUT!', small: 'The rental is gone - back on the sand' });
    else if (this.rideT >= PAY_AT) this.game.bus.emit('toast', { big: 'RIDE OVER', small: 'Clean ride - see you at the next tide' });
  }

  private updateSurf(dt: number) {
    if (this.tide) { this.stepTide(dt); return; }
    this.rideT += dt; this.wavePhase += dt;
    if (this.game.input.pressed('KeyA')) this.lean -= 0.45;
    if (this.game.input.pressed('KeyD')) this.lean += 0.45;
    this.lean += Math.sin((this.wavePhase * Math.PI * 2) / 3) * 1.35 * dt;
    this.lean *= Math.exp(-dt * 0.35);
    this.rideZ -= 4.5 * dt;
    this.rideX = CX + this.lean * 1.2;
    const wh = waterHeight(this.rideX, this.rideZ, this.game.time);
    const feet = wh - 1.05 + Math.sin(this.game.time * 2.1) * 0.03;
    this.game.player.body.setTranslation({ x: this.rideX, y: feet + Player.HALF_H + Player.RADIUS, z: this.rideZ }, true);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.position.set(this.rideX, feet, this.rideZ);
    this.game.player.facing = Math.PI;
    this.boardMesh.position.set(this.rideX, wh + 0.12, this.rideZ);
    this.boardMesh.rotation.set(0, Math.PI, this.lean * 0.5);
    const body = `A/D to fight the wave - ${this.rideT.toFixed(1)} s up - ${Math.max(0, Math.round(BREAK_Z - this.rideZ))} m ridden`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    const fill = `${Math.round((1 - Math.min(1, Math.abs(this.lean))) * 100)}%`;
    if (fill !== this.lastFill) { this.lastFill = fill; this.pFill.style.width = fill; }
    const mark = `${(this.lean * 50 + 50).toFixed(1)}%`;
    if (mark !== this.lastMark) { this.lastMark = mark; this.pMark.style.left = mark; }
    if (this.rideT >= PAY_AT && !this.paid20) {
      this.paid20 = true;
      this.game.bus.emit('cash', { amount: PAY_CASH, reason: 'surf ride' });
      this.game.bus.emit('toast', { big: '20 SECONDS UP!', small: `Clean riding - +${PAY_CASH} dollars` });
    }
    if (Math.abs(this.lean) > 1) this.endSurf(true);
    else if (this.rideT >= RIDE_TIME) this.endSurf(false);
    else if (this.game.input.pressed('KeyE')) this.endSurf(false);
  }

  private triggerCall() {
    this.callState = 'awaiting'; this.callLeft = 90;
    this.callTarget.x = CX + (Math.random() - 0.5) * 36;
    this.callTarget.z = 545 + Math.random() * 30;
    this.marker.position.set(this.callTarget.x, -0.3, this.callTarget.z);
    this.setMarkerVisible(true);
    this.markerBeam?.setTRS(this.callTarget.x, -0.3, this.callTarget.z, 2.2, 14, 2.2); this.markerBeam?.setVisible(true);
    this.game.bus.emit('toast', { big: 'SWIMMER IN TROUBLE!', small: 'E at the radio desk - swim out and save them' });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 200 * 200 && !this.surfing && this.callState !== 'rescue') return; // far: no work, nothing hidden
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#14a8a0' });
    const si = Math.round((1.1 + this.game.gfx.night * 0.4) * 20) / 20;
    if (si !== this.lastSignI) { this.lastSignI = si; this.signMat.emissiveIntensity = si; }
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    this.updateTideVisual();
    if (this.surfing) { this.updateSurf(dt); return; }
    if (this.callState === 'rescue') {
      this.callLeft -= dt;
      this.game.frameBlips.push({ x: this.callTarget.x, z: this.callTarget.z, color: '#ffd23f' });
      if ((cam.x - this.callTarget.x) ** 2 + (cam.z - this.callTarget.z) ** 2 <= 200 * 200) this.marker.rotation.y += dt * 1.2;
      if (Math.hypot(p.x - this.callTarget.x, p.z - this.callTarget.z) < 4.5) {
        const pay = 100 + Math.round(Math.random() * 150);
        this.rescued++; this.callState = 'none'; this.nextCallIn = 180 + Math.random() * 180;
        this.setMarkerVisible(false);
        this.game.bus.emit('cash', { amount: pay, reason: 'swimmer rescue' });
        (this.game as any).missions?.progress?.addRespect?.(1);
        this.game.bus.emit('toast', { big: 'SWIMMER SAVED!', small: `Rescued for ${pay} dollars and +1 respect` });
        return;
      }
      if (this.callLeft <= 0 || Math.hypot(p.x - this.callTarget.x, p.z - this.callTarget.z) > 600) {
        this.callState = 'none'; this.nextCallIn = 180 + Math.random() * 180; this.setMarkerVisible(false);
        this.game.bus.emit('toast', { big: 'CALL LOST', small: 'The swimmer was picked up by a patrol boat' });
        return;
      }
    }
    if (this.callState === 'awaiting') {
      this.callLeft -= dt;
      const s = Math.round((1 + Math.sin(this.game.time * 4) * 0.08) * 100) / 100;
      if (s !== this.lastMarkerScale) { this.lastMarkerScale = s; this.marker.scale.set(s, 1, s); }
      if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: this.callTarget.x, z: this.callTarget.z, color: '#ffd23f' });
      if (this.callLeft <= 0) {
        this.callState = 'none'; this.nextCallIn = 180 + Math.random() * 180; this.setMarkerVisible(false);
        this.game.bus.emit('toast', { big: 'CALL LOST', small: 'No lifeguard answered in time' });
      }
    } else if (this.open()) {
      this.nextCallIn -= dt;
      if (this.nextCallIn <= 0) { this.nextCallIn = 180 + Math.random() * 180; this.triggerCall(); }
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.setHint(this.lastHint, '0'); return; }
    if (!this.open()) {
      this.setHint('TIDE & TAIL — CLOSED (07:00-20:00)', Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0');
      return;
    }
    let nearRack = false;
    for (const r of this.racks) if (this.dist(r.x + 1.1, r.z) < 2.3) { nearRack = true; break; }
    const nearRadio = this.dist(this.radioPos.x, this.radioPos.z - 1.2) < 2.5;
    const nearTideRack = this.dist(CX - 5, this.Z(6) + 1.5) < 3;
    const inRescueWindow = this.callState === 'awaiting';
    const offer = (this.game as any).interact?.offer?.bind((this.game as any).interact);
    if (offer) {
      if (nearRadio && inRescueWindow) offer({ id: 'surf-radio', x: this.radioPos.x, y: 1, z: this.radioPos.z, r: 2.5, priority: 5, label: 'Swimmer in trouble - take the call!', act: () => { this.callState = 'rescue'; this.callLeft = 120; this.game.player.frozen = false; this.game.player.teleport(new THREE.Vector3(this.callTarget.x, -0.6, this.callTarget.z - 28)); this.game.bus.emit('toast', { big: 'SWIM OUT!', small: 'Reach the gold marker before time runs out' }); } });
      if (nearTideRack) offer({ id: 'surf-tide-push', x: CX - 5, y: 1, z: this.Z(6) + 1.5, r: 3, priority: 4, label: `Tide Push - ${PAY.petty} dollars - 5 foam gates`, act: () => this.startTide() });
      if (nearRack) offer({ id: 'surf-rent', x: this.racks[0].x + 1.1, y: 1, z: this.racks[0].z, r: 2.3, priority: 3, label: `Rent a board - ${RENT_PRICE} dollars - ride the break`, act: () => this.startSurf() });
    }
    this.setHint(nearRadio && !inRescueWindow ? 'Radio desk - no calls right now' : '', nearRadio && !inRescueWindow ? '1' : '0');
  }

  dispose() {
    this.disposed = true;
    if (this.surfing) { this.surfing = false; this.tide = false; this.game.player.frozen = false; this.setBoardVisible(false); }
    this.gateHandles.forEach((h) => h.remove()); this.gateHandles.length = 0;
    this.markerBeam?.remove(); this.markerBeam = null;
    this.tideGeo?.dispose(); this.tideMat?.dispose();
    this.signMat?.dispose();
    this.hint?.remove(); this.panel?.remove();
    if (this.root) { this.game.gfx.scene.remove(this.root); this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
    this.game.gfx.scene.remove(this.boardMesh); this.game.gfx.scene.remove(this.marker); this.game.gfx.scene.remove(this.tideGroup);
    delete (this.game as any).surfschool;
  }
}
