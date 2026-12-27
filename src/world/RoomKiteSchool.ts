/**
 * S100 — Kite Cove: an 18 x 12 m walk-in kite school at block centre (128, 430)
 * on Sunset Shore, south door at (128, 437) facing +z. Room / INTERIORS pattern
 * (id 'kiteschool'), so InteriorLife opens the door and portal-culls the room.
 * Inside: 8 instanced kites on west-wall racks, a board rack, life-vest cubbies,
 * a wind chart wall, a radio desk, a surfboard wall, 2 instructors and 5 pupils.
 * DO: E at a rack rents a kite and board (12 dollars, 10 real minutes) and sends
 * you to the break at (82, 0, 560) for a kiteboard ride — W/S throttle, A/D steer,
 * hold E to jump (a jump over 1.5 s earns a bonus), 3 wind gates in order
 * ((41,560), (82,600), (123,560)) in 5 min pays 150-350 dollars. Wind gusts shift
 * every 20 s and heel the board. E at the chart wall: a 5 dollar wind briefing
 * that restores 10 HP. Open 08:00-19:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { waterHeight } from '../entities/Boat';
import { Player } from '../entities/Player';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 128, CZ = 430;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a42, WOOD2 = 0x7d5432, DARK = 0x22262c, TEAL = 0x14a8a0, CORAL = 0xff5a3a, SKY = 0x7fd8e8, SAND = 0xe8d9b0;
const RENT_PRICE = 12, RENT_TIME = 600, COURSE_TIME = 300, BRIEF_PRICE = 5, JUMP_BONUS = 30;
const SAND_Z = 505;
const GATES: [number, number][] = [[41, 560], [82, 600], [123, 560]];
const LULL_GATES: [number, number, number][] = [[112, 9, 542], [92, 12, 562], [112, 9, 582], [134, 13, 600], [152, 10, 580]];
const LULL_TIME = 120, LULL_PENALTY = 10;
const KITE_COLS = [0xff5a3a, 0xffd23f, 0x35c1c9, 0xf15bb5, 0x7ad37a, 0xff8c2a, 0x2f4a6d, 0xf2f0e8];
const _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3(), _mid = new THREE.Vector3();
function flat(g: THREE.BufferGeometry) { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function tint(g: THREE.BufferGeometry, hex: number) { const c = new THREE.Color(hex), a = new Float32Array(g.getAttribute('position').count * 3); for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; }
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) { if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z); p.push(tint(flat(g), hex)); }

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'instructor' | 'pupil'; }

export class RoomKiteSchool implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private root!: THREE.Group;
  private exterior = new THREE.Group();
  private airGroup = new THREE.Group();
  private flagPivot!: THREE.Group;
  private flagMesh!: THREE.Mesh;
  private kiteInst!: THREE.InstancedMesh;
  private kiteDummy = new THREE.Object3D();
  private airHoops: InstHandle[] = [];
  private streaming = true; private cycleT = 3.2; private wxAcc = 0; private wxMag = 2;
  private lullRun = false; private lullPenalties = 0;
  private disposed = false;
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private patrons: CharacterModel[] = [];
  private racks: { x: number; z: number }[] = [];
  private chartPos = { x: CX - 4.5, z: CZ - 4.4 };
  private radioPos = { x: CX + 6.5, z: CZ + 4.3 };
  private rentalUntil = -1;
  private riding = false;
  private gate = 0;
  private courseLeft = 0;
  private bonuses = 0;
  private rideX = CX; private rideZ = 530; private yaw = -Math.PI / 2; private speed = 4;
  private airH = 0; private airVy = 0; private airT = 0;
  private heel = 0; private heelT = 0;
  private windDir = 0.8; private windStr = 0.8; private windTimer = 0;
  private briefCd = 0;
  private gateMesh!: THREE.InstancedMesh;
  private gateDummy = new THREE.Object3D();
  private rig = new THREE.Group();
  private boardMesh!: THREE.Mesh;
  private kiteMesh: THREE.Mesh;
  private lineMesh: THREE.Mesh;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).kiteschool = this;
    this.hint = document.createElement('div'); this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div'); this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,28,32,.92);border:1px solid #14a8a0;border-radius:10px;padding:12px 16px;color:#dffaff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(20,168,160,.3)';
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fd8e8;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#14a8a0,#ffd23f)';
    this.pMark = document.createElement('div'); this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0a2226;border:1px solid #14a8a0;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.09, 2.2), mats.std({ color: CORAL, roughness: 0.45 }));
    board.name = 'kite-board'; this.boardMesh = board; this.rig.add(board);
    for (const s of [-0.35, 0.35]) { const strap = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.3), mats.std({ color: DARK, roughness: 0.6 })); strap.position.set(s, 0.08, 0); this.rig.add(strap); }
    this.kiteMesh = new THREE.Mesh(new THREE.BoxGeometry(1.9, 2.1, 0.06), mats.std({ color: 0xff8c2a, emissive: 0xff8c2a, emissiveIntensity: 0.35, roughness: 0.5, side: THREE.DoubleSide })); this.kiteMesh.name = 'kite-canopy'; this.rig.add(this.kiteMesh);
    this.lineMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1, 5), mats.basic({ color: 0xd8fbff })); this.lineMesh.name = 'kite-line'; this.rig.add(this.lineMesh);
    this.rig.visible = false; this.game.gfx.scene.add(this.rig);
    this.exterior.name = 'kite-school-exterior'; this.game.gfx.scene.add(this.exterior);
    this.airGroup.name = 'kite-lull-gates'; this.airGroup.visible = false; this.game.gfx.scene.add(this.airGroup);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.riding) this.endRide(false, false); });
    this.build();
    this.buildExterior();
    this.buildPeople();
  }

  busy() { return this.riding || this.lullRun; }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ, kites: this.racks.length * 2,
      riding: this.riding, gate: this.gate, bonuses: this.bonuses, speed: +this.speed.toFixed(1),
      airH: +this.airH.toFixed(2), heel: +this.heel.toFixed(2), wind: +this.windDir.toFixed(2), windStr: +this.windStr.toFixed(2),
      streaming: this.streaming, lull: this.lullRun, lullPenalties: this.lullPenalties,
      courseLeft: Math.round(this.courseLeft),
      rental: this.game.time < this.rentalUntil, patrons: this.patrons.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private windText() {
    const deg = Math.round(((this.windDir * 180 / Math.PI) % 360 + 360) % 360);
    return `Wind ${deg} deg, gusts ${this.windStr.toFixed(1)} - heel into the gusts, jump past 1.5 s for a bonus`;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'kite-school-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('Kiteschool', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD : WOOD2, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x5aa8a0);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x4a90a0); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * 5.75), FY, this.Z(HD), 6.5, H, 0.15, 0x5aa8a0); r.solid(this.X(s * 5.75), FY, this.Z(HD), 3.25, H / 2, 0.08); }
    k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, 0x5aa8a0);
    r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    for (const u of [-5.5, 5.5]) {
      k.box(this.X(u), FY, this.Z(-HD), 3.2, 1.05, 0.16, 0x3d7a84);
      k.box(this.X(u), FY + 2.55, this.Z(-HD), 3.2, H - 2.55, 0.16, 0x3d7a84);
      k.box(this.X(u), FY + 1.05, this.Z(-HD - 0.05), 3.2, 0.05, 0.05, SKY, 0, 1.4);
      r.window(this.X(u), FY + 1.8, this.Z(-HD), 0, -1, 1.6);
      pane(r.ext, this.X(u), FY + 1.05, this.Z(-HD), 3.2, 1.5, 0.03, 'kite-glass');
      r.impostor(glowPanel(this.X(u), FY + 1.05, this.Z(-HD - 0.25), 3.2, 1.5, 0.02, 0x7fd8e8, 'kite-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-7, -3, 1, 5, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, DARK, 3.4);
    // 4 kite racks on the west wall, 8 instanced canopies
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      this.racks.push({ x: this.X(-8.3), z });
      k.box(this.X(-8.7), FY, z, 0.35, 1.5, 2.0, WOOD2); k.box(this.X(-8.7), FY + 1.5, z, 0.35, 0.08, 2.0, WOOD);
      k.box(this.X(-8.55), FY + 0.35, z - 0.85, 0.12, 0.7, 0.12, DARK); k.box(this.X(-8.55), FY + 0.35, z + 0.85, 0.12, 0.7, 0.12, DARK); r.solid(this.X(-8.7), FY, z, 0.2, 0.75, 1.0);
    }
    const kites = new THREE.InstancedMesh(new THREE.BoxGeometry(1.2, 1.5, 0.07), mats.std({ roughness: 0.5 }), 8);
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      const rack = this.racks[i >> 1], off = i % 2 ? 0.3 : -0.3;
      dummy.position.set(rack.x + off, FY + 1.05, rack.z + (i % 2 ? 0.18 : -0.18));
      dummy.rotation.set(0, 0, 0.16); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      kites.setMatrixAt(i, dummy.matrix); kites.setColorAt(i, col.setHex(KITE_COLS[i]));
      r.look(rack.x + 1.1, FY, rack.z, Math.PI / 2);
    }
    kites.name = 'kite-canopies'; kites.instanceMatrix.needsUpdate = true;
    if (kites.instanceColor) kites.instanceColor.needsUpdate = true;
    r.group.add(kites);
    // board rack + life-vest cubbies on the east wall
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      k.box(this.X(8.7), FY, z, 0.35, 1.4, 2.0, WOOD2); k.box(this.X(8.45), FY + 1.05, z, 0.14, 2.2, 0.5, [CORAL, TEAL, 0xffd23f, SKY][i]);
      k.box(this.X(8.45), FY + 1.05, z + 0.4, 0.14, 2.2, 0.5, [SKY, CORAL, TEAL, 0xffd23f][i]); r.solid(this.X(8.7), FY, z, 0.2, 0.7, 1.0);
    }
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-1.5 + i * 1.0);
      k.box(this.X(8.6), FY, z, 0.5, 1.9, 0.8, WOOD); k.box(this.X(8.3), FY + 0.35, z, 0.2, 0.9, 0.6, [0x1a2a3a, 0x2a4a2a, 0x3a2a4a, 0x1a3a3a, 0x4a3a1a, 0x2a2a4a][i]);
      k.box(this.X(8.3), FY + 1.3, z, 0.2, 0.45, 0.6, [0xff5a3a, 0xffd23f, 0x35c1c9, 0xf15bb5, 0x7ad37a, 0xffe9c8][i]); r.solid(this.X(8.6), FY, z, 0.28, 0.95, 0.4);
    }
    // surfboard wall + wind chart on the north wall
    for (let i = 0; i < 3; i++) {
      k.box(this.X(2.2 + i * 1.1), FY, this.Z(-5.5), 0.55, 2.3, 0.14, [CORAL, TEAL, 0xffd23f][i]); r.solid(this.X(2.2 + i * 1.1), FY, this.Z(-5.5), 0.3, 1.15, 0.08);
    }
    const chart = canvasTex(512, 384, (g) => {
      g.fillStyle = '#f4ecd8'; g.fillRect(0, 0, 512, 384);
      g.strokeStyle = '#14a8a0'; g.lineWidth = 3;
      for (let r = 0; r < 5; r++) { g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, 60 + r * 55 + Math.sin(x * 0.05 + r) * 14); g.stroke(); }
      g.fillStyle = '#1a4a5a'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText('WIND CHART', 256, 40);
      g.font = 'bold 22px Rajdhani, sans-serif'; g.fillStyle = '#ff5a3a'; g.fillText('GUSTS EVERY 20 s - HEEL INTO THEM', 256, 350);
    });
    const chartMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.95), mats.std({ map: chart, roughness: 0.8 }));
    chartMesh.position.set(this.chartPos.x, FY + 2.0, this.chartPos.z - 0.7); chartMesh.name = 'kite-wind-chart';
    r.group.add(chartMesh);
    // radio desk (south-east) + lockers / bench (south-west)
    const rx = this.radioPos.x, rz = this.radioPos.z;
    k.box(rx, FY, rz, 3.4, 0.85, 0.9, WOOD); k.box(rx, FY + 0.85, rz, 3.6, 0.07, 1.0, WOOD2);
    k.lump(rx - 1.1, FY + 0.92, rz, 0.28, 0.14, 0.2, 0x7fe8ff, 0, 1.6); k.box(rx - 1.1, FY + 1.42, rz, 0.02, 0.7, 0.02, DARK);
    k.box(rx + 0.8, FY + 0.92, rz, 0.6, 0.35, 0.45, 0x1a6a9a); k.lump(rx + 0.8, FY + 1.27, rz, 0.26, 0.08, 0.2, 0xffd23f, 0, 1.8);
    r.solid(rx, FY, rz, 1.7, 0.45, 0.45); r.look(rx, FY, rz - 1.3, Math.PI);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-6.5 + i * 1.1);
      k.box(x, FY, this.Z(5.6), 1.0, 1.9, 0.45, [TEAL, CORAL, 0x35c1c9, 0xffd23f][i]); r.solid(x, FY, this.Z(5.6), 0.5, 0.95, 0.24);
    }
    k.box(this.X(-4.6), FY, this.Z(5.3), 2.6, 0.4, 0.5, WOOD);
    k.box(this.X(-4.6), FY + 0.4, this.Z(5.3), 2.7, 0.1, 0.55, SAND);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: rx, y: FY, z: rz - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Kiteschool@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x5aa8a0, false, 1);
    ex.flush(r.ext, 'kiteschool-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#06222a'; g.fillRect(0, 0, 768, 96); g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff8c2a'; g.shadowBlur = 18; g.fillStyle = '#d8fbff'; g.fillText('KITE COVE', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat); sign.position.set(CX, FY + H + 0.7, this.Z(HD) + 0.14); sign.name = 'kiteschool-sign'; r.ext.add(sign);
    // 3 wind gates, one InstancedMesh, bobbing on the water
    this.gateMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.55, 0.7, 1.0, 10), mats.std({ roughness: 0.5 }), GATES.length);
    this.gateMesh.name = 'kite-gates'; this.gateMesh.frustumCulled = false;
    const gc = new THREE.Color(); GATES.forEach((_, i) => this.gateMesh.setColorAt(i, gc.setHex([0xff5a3a, 0xffd23f, 0x35c1c9][i])));
    if (this.gateMesh.instanceColor) this.gateMesh.instanceColor.needsUpdate = true; this.game.gfx.scene.add(this.gateMesh);
    this.updateGates();
  }

  private buildExterior() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(11, 1.5, 0.18), 0xf2e8d5, CX, 3.95, this.Z(HD) + 0.14);
    part(p, new THREE.BoxGeometry(11.6, 0.22, 0.32), CORAL, CX, 4.82, this.Z(HD) + 0.16);
    for (const s of [-1, 1]) part(p, new THREE.BoxGeometry(0.35, 2.1, 0.25), CORAL, this.X(s * 5.2), 3.9, this.Z(HD) + 0.14);
    part(p, new THREE.BoxGeometry(1.6, 1.6, 0.1), CORAL, CX, 3.95, this.Z(HD) + 0.26, 0, 0, Math.PI / 4);
    part(p, new THREE.BoxGeometry(0.85, 0.85, 0.1), TEAL, CX, 3.95, this.Z(HD) + 0.28, 0, 0, Math.PI / 4);
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (geo) { const facade = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 })); facade.name = 'kite-stucco-front'; facade.castShadow = false; this.exterior.add(facade); }
    props.add(this.exterior, 'neon', { x: CX, y: 5.35, z: this.Z(HD) + 0.35, text: 'KITE', color: 0xff5a3a, scale: 1.5 });
    props.add(this.exterior, 'lamp', { x: 119.5, z: 438.5, color: 0xffd23f });
    props.add(this.exterior, 'desk', { x: 136.5, z: 438.5, rotY: -0.4, text: 'RACKS', color: TEAL });
    props.add(this.exterior, 'stall', { x: 118, z: 444, rotY: 0.3, text: 'KITES', color: CORAL });
    props.add(this.exterior, 'barrels', { x: 138.5, z: 444, color: TEAL });
    props.add(this.exterior, 'floodlight', { x: 120, z: 424.5, rotY: 0.5, color: 0xfff2b8 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 5, 7), mats.std({ color: DARK, roughness: 0.6, metalness: 0.5 }));
    pole.position.set(124.5, 2.5, 423.8); pole.castShadow = false; this.exterior.add(pole);
    this.flagPivot = new THREE.Group(); this.flagPivot.position.set(124.5, 4.7, 423.8); this.exterior.add(this.flagPivot);
    this.flagMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.7, 6, 1), mats.std({ color: CORAL, roughness: 0.7, side: THREE.DoubleSide }));
    this.flagMesh.position.x = 1.0; this.flagMesh.castShadow = false; this.flagPivot.add(this.flagMesh);
    const bases: [number, number, number][] = [[120, 8, 428], [126, 9.5, 426], [132, 8, 428], [138, 9.5, 430], [124, 7.5, 434], [130, 10, 433]];
    this.kiteInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 1.8, 0.06), mats.std({ roughness: 0.5 }), bases.length);
    this.kiteInst.name = 'kite-sky-kites'; this.kiteInst.frustumCulled = false;
    const col = new THREE.Color(); bases.forEach((b, i) => { this.kiteDummy.position.set(b[0], b[1], b[2]); this.kiteDummy.rotation.set(0, 0, 0); this.kiteDummy.updateMatrix(); this.kiteInst.setMatrixAt(i, this.kiteDummy.matrix); this.kiteInst.setColorAt(i, col.setHex(KITE_COLS[i])); });
    this.kiteInst.instanceMatrix.needsUpdate = true; if (this.kiteInst.instanceColor) this.kiteInst.instanceColor.needsUpdate = true;
    this.exterior.add(this.kiteInst);
    const yaws = [Math.PI / 2, Math.PI / 2, 0, Math.PI / 2, 0];
    LULL_GATES.forEach(([x, y, z], i) => this.airHoops.push(inst.add('hoop', { x, y, z, scale: 3, rotY: yaws[i], color: i ? CORAL : 0xffd23f, owner: this.airGroup, visible: false })));
  }

  private updateWind(dt: number) {
    this.wxAcc += dt;
    if (this.wxAcc >= 1) { this.wxAcc = 0; const w = (this.game as any).weather?.wind; this.wxMag = w ? Math.hypot(w.x, w.z) : 2; }
    this.cycleT -= dt; if (this.cycleT <= 0) { this.streaming = !this.streaming; this.cycleT = this.streaming ? Math.min(4.2, 2.6 + this.wxMag * 0.35) : 1.8; }
    this.windStr += ((this.streaming ? 1 : 0.15) - this.windStr) * Math.min(1, dt * 3);
    const t = this.game.time, sag = 1 - this.windStr;
    this.flagPivot.rotation.set(0, this.windDir, -sag * 1.15 + Math.sin(t * 3) * 0.05 * this.windStr);
    this.flagMesh.scale.set(this.streaming ? 1 : 0.55, 1, 1);
    for (let i = 0; i < this.kiteInst.count; i++) {
      this.kiteDummy.position.set(120 + i * 3.6 + Math.sin(t * 0.8 + i * 1.7) * 0.6 * this.windStr, (7.5 + (i % 3) * 1.2) - sag * 2.2 + Math.sin(t * 1.6 + i) * 0.35 * this.windStr, 428 + (i % 2 ? 4 : -1) + Math.sin(t * 0.5 + i * 2.3) * 0.4);
      this.kiteDummy.rotation.set(Math.sin(t * 1.1 + i) * 0.12 * this.windStr, this.windDir, sag * 0.55 + Math.sin(t * 0.9 + i * 1.3) * 0.06);
      this.kiteDummy.updateMatrix(); this.kiteInst.setMatrixAt(i, this.kiteDummy.matrix);
    } this.kiteInst.instanceMatrix.needsUpdate = true;
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def); m.applyLook(randomLook('beach', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false; this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: FY, phase: this.people.length * 1.37, kind }); return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.radioPos.x + 0.2, this.radioPos.z - 1.2, Math.PI, 'idle', 'instructor');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(-1.5), Math.PI / 2, 'idle', 'instructor');
    this.person(MODELS.man, false, this.X(-6.8), this.Z(-3.8), Math.PI / 2, 'walk', 'pupil');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(1.2), Math.PI / 2, 'walk', 'pupil');
    this.person(MODELS.man, false, this.X(2), this.Z(2), 0.4, 'idle', 'pupil');
    this.person(MODELS.woman, true, this.X(3.2), this.Z(-2), -0.5, 'idle', 'pupil');
    this.patrons = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open; if (!open) continue; p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'instructor') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.35 + (p.phase > 2 ? Math.PI / 2 : Math.PI);
      else o.position.y = FY + Math.abs(Math.sin(t * 4 + p.phase)) * 0.025;
    }
  }

  private startRide(lull = false) {
    if (this.riding || !charge(this.game, lull ? PAY.petty : RENT_PRICE, lull ? 'lull run entry' : 'kite rental')) { if (!this.riding) this.game.hud.toast('NOT ENOUGH CASH', `${lull ? PAY.petty : RENT_PRICE} dollars needed`); return; }
    this.rentalUntil = this.game.time + (lull ? LULL_TIME : RENT_TIME);
    this.riding = true; this.lullRun = lull; this.lullPenalties = 0;
    this.gate = 0; this.bonuses = 0; this.courseLeft = lull ? LULL_TIME : COURSE_TIME;
    this.rideX = CX; this.rideZ = 530; this.yaw = -Math.PI / 2; this.speed = 6;
    this.airH = lull ? 9 : 0; this.airVy = 0; this.airT = 0; this.heel = 0; this.heelT = 0; this.windTimer = 0;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(CX, -0.6, 530));
    this.rig.visible = true; this.airGroup.visible = lull;
    for (const h of this.airHoops) h.setVisible(lull);
    this.pTitle.textContent = lull ? 'LULL RUN - FLY ONLY IN THE STREAM' : 'KITEBOARDING THE BREAK';
    this.pMark.style.display = '';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('mission', { kind: 'start', id: lull ? 'kite-lull-run' : 'kite-course', text: lull ? 'Thread 5 air gates while the flag streams' : 'Hit all 3 gates in order' });
    this.game.bus.emit('toast', { big: lull ? 'LULL RUN' : 'KITE UP', small: lull ? `W/S climb and dive, A/D steer - a lull through a gate costs ${LULL_PENALTY} s` : 'W/S throttle, A/D steer, hold E to jump - hit all 3 gates in order' });
  }

  private endRide(crash: boolean, completed: boolean) {
    const wasLull = this.lullRun;
    this.riding = false; this.lullRun = false; this.rig.visible = false; this.airGroup.visible = false;
    for (const h of this.airHoops) h.setVisible(false);
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, SAND_Z));
    this.panel.style.display = 'none'; this.lastBody = '';
    if (completed) {
      if (wasLull) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lull run' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'kite-lull-run', text: 'All 5 air gates banked' });
        this.game.bus.emit('toast', { big: 'LULL RUN BANKED!', small: `5 clean gates - +${PAY.job} dollars` });
      } else {
        const pay = Math.min(350, 150 + Math.round(200 * Math.max(0, this.courseLeft) / COURSE_TIME) + this.bonuses * JUMP_BONUS);
        this.game.bus.emit('cash', { amount: pay, reason: 'kite course' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'kite-course', text: 'All 3 gates' });
        this.game.bus.emit('toast', { big: 'COURSE COMPLETE!', small: `All 3 gates - +${pay} dollars (${this.bonuses} jump bonus${this.bonuses === 1 ? '' : 'es'})` });
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: wasLull ? 'kite-lull-run' : 'kite-course', text: crash ? 'Wiped out' : 'Time up' });
      if (crash) this.game.bus.emit('toast', { big: 'CRASHED!', small: 'The board went sideways - rental lost' });
      else this.game.bus.emit('toast', { big: 'TIME UP', small: 'The kite is back on the rack' });
    }
  }

  private updateGates() {
    const t = this.game.time;
    GATES.forEach(([x, z], i) => {
      const y = waterHeight(x, z, t);
      const next = this.riding && i === this.gate;
      const done = this.riding && i < this.gate;
      this.gateDummy.position.set(x, y + 0.15 + Math.sin(t * 1.3 + i * 2.1) * 0.08, z);
      this.gateDummy.rotation.set(Math.sin(t * 1.1 + i) * 0.08, i * 1.2, Math.cos(t * 0.9 + i * 1.7) * 0.08);
      this.gateDummy.scale.setScalar(done ? 0.7 : next ? 1.25 + Math.sin(t * 4) * 0.12 : 1);
      this.gateDummy.updateMatrix();
      this.gateMesh.setMatrixAt(i, this.gateDummy.matrix);
    });
    this.gateMesh.instanceMatrix.needsUpdate = true;
  }

  private updateRide(dt: number) {
    const inp = this.game.input;
    this.windTimer -= dt;
    if (this.windTimer <= 0) { this.windTimer = 20; this.windDir = Math.random() * Math.PI * 2; this.windStr = 0.5 + Math.random() * 0.9; }
    if (this.lullRun) {
      const target = this.streaming ? 13 : 4.5;
      this.speed += (target - this.speed) * Math.min(1, dt * (this.streaming ? 1.6 : 0.7));
      if (inp.down('KeyW')) this.airH = Math.min(18, this.airH + 6 * dt * (this.streaming ? 1 : 0.35));
      if (inp.down('KeyS')) this.airH = Math.max(3, this.airH - 6 * dt);
    } else {
      const target = inp.down('KeyW') ? 14 : inp.down('KeyS') ? 0 : 6;
      this.speed += (target - this.speed) * Math.min(1, dt * 1.4);
    }
    const steerRate = 1.15 * (0.35 + 0.65 * Math.min(1, this.speed / 14)) * (this.airH > 0 ? 0.55 : 1);
    if (inp.down('KeyA')) this.yaw += steerRate * dt;
    if (inp.down('KeyD')) this.yaw -= steerRate * dt;
    this.rideX += Math.sin(this.yaw) * this.speed * dt;
    this.rideZ += Math.cos(this.yaw) * this.speed * dt;
    // heel: wave chop plus the wind pushing sideways against the board
    const lat = Math.sin(this.windDir) * Math.cos(this.yaw) + Math.cos(this.windDir) * -Math.sin(this.yaw);
    const heelTarget = Math.sin(this.game.time * 0.9) * 0.22 + lat * this.windStr * 0.55 + (inp.down('KeyA') ? 0.18 : inp.down('KeyD') ? -0.18 : 0);
    this.heel += (heelTarget - this.heel) * Math.min(1, dt * 2);
    if (this.airH > 0) this.heel *= Math.exp(-dt * 0.8);
    if (Math.abs(this.heel) > 1.15) { this.heelT += dt; if (this.heelT > 1) { this.endRide(true, false); return; } }
    else this.heelT = Math.max(0, this.heelT - dt * 2);
    // jump: hold E while fast, then gravity does the rest (ride only; the lull run holds airH with W/S above)
    if (!this.lullRun && this.airH <= 0 && inp.down('KeyE') && this.speed > 5.5) { this.airVy = 9.5; this.airH = 0.01; this.airT = 0; }
    if (!this.lullRun && this.airH > 0) {
      this.airVy -= 12 * dt; this.airH += this.airVy * dt; this.airT += dt;
      if (this.airH <= 0) {
        this.airH = 0; this.airVy = 0;
        if (this.airT > 1.5) {
          this.bonuses++; this.game.shake += 0.03;
          this.game.bus.emit('toast', { big: 'BIG AIR!', small: `Jump over 1.5 s - +${JUMP_BONUS} dollars bonus` });
        }
        this.airT = 0;
      }
    }
    const wh = waterHeight(this.rideX, this.rideZ, this.game.time);
    const feet = wh - 1.05 + Math.sin(this.game.time * 2.1) * 0.03 + this.airH;
    this.game.player.body.setTranslation({ x: this.rideX, y: feet + Player.HALF_H + Player.RADIUS, z: this.rideZ }, true);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.position.set(this.rideX, feet, this.rideZ);
    this.game.player.facing = this.yaw;
    this.rig.position.set(this.rideX, wh + 0.1 + this.airH, this.rideZ);
    this.rig.rotation.set(0, this.yaw, 0);
    this.boardMesh.rotation.set(this.heel * 0.5, 0, this.heel * 0.35);
    // kite rides upwind and behind, on a line back to the board
    const wx = Math.sin(this.windDir), wz = Math.cos(this.windDir);
    const kiteY = wh + 6 + this.airH * 0.4 + Math.sin(this.game.time * 1.7) * 0.4;
    const kiteX = this.rideX - wx * 7 - Math.sin(this.yaw) * 3.5;
    const kiteZ = this.rideZ - wz * 7 - Math.cos(this.yaw) * 3.5;
    this.kiteMesh.position.set(kiteX - this.rideX, kiteY - (wh + 0.1 + this.airH), kiteZ - this.rideZ);
    this.kiteMesh.rotation.set(Math.sin(this.game.time * 1.3) * 0.15, this.yaw + Math.PI, this.heel * 0.4);
    _mid.set((kiteX + this.rideX) / 2 - this.rideX, (kiteY + wh + 0.1 + this.airH) / 2 - (wh + 0.1 + this.airH), (kiteZ + this.rideZ) / 2 - this.rideZ);
    this.lineMesh.position.copy(_mid);
    _dir.set(kiteX - this.rideX, kiteY - (wh + 0.1 + this.airH), kiteZ - this.rideZ);
    const len = Math.max(0.1, _dir.length());
    this.lineMesh.scale.set(1, len, 1);
    this.lineMesh.quaternion.setFromUnitVectors(_up, _dir.normalize());
    this.courseLeft -= dt;
    if (this.lullRun) {
      if (this.gate < LULL_GATES.length) this.airHoops[this.gate]?.setColor(this.streaming ? 0xffd23f : 0xff5544);
      if (this.gate < LULL_GATES.length) {
        const [gx, gy, gz] = LULL_GATES[this.gate];
        if (Math.hypot(this.rideX - gx, this.airH - gy, this.rideZ - gz) < 4) {
          if (!this.streaming) { this.courseLeft -= LULL_PENALTY; this.lullPenalties++; this.game.bus.emit('toast', { big: 'LULL THROUGH THE GATE', small: `-${LULL_PENALTY} s - wait for the flag to stream` }); }
          this.gate++; this.game.shake += 0.02;
          if (this.gate >= LULL_GATES.length) { this.endRide(false, true); return; }
          this.game.bus.emit('toast', { big: `GATE ${this.gate} OF 5`, small: this.streaming ? 'In the wind - next gate' : 'Flag is drooping - wait for the stream' });
        }
        this.game.frameBlips.push({ x: gx, z: gz, color: this.streaming ? '#ffd23f' : '#ff5544' });
      }
    } else if (this.gate < GATES.length && Math.hypot(this.rideX - GATES[this.gate][0], this.rideZ - GATES[this.gate][1]) < 7) {
      this.gate++; this.game.shake += 0.02;
      if (this.gate >= GATES.length) { this.endRide(false, true); return; }
      this.game.bus.emit('toast', { big: `GATE ${this.gate} OF 3`, small: 'Next gate - follow the gold blip' });
    }
    if (!this.lullRun && this.gate < GATES.length) this.game.frameBlips.push({ x: GATES[this.gate][0], z: GATES[this.gate][1], color: '#ffd23f' });
    const body = this.lullRun ? `LULL RUN ${this.gate}/5 - ${Math.max(0, Math.ceil(this.courseLeft))} s left - ${this.streaming ? 'FLAG STREAMING' : 'LULL - WAIT'}` : `GATES ${this.gate}/3 - ${Math.max(0, Math.ceil(this.courseLeft))} s left - speed ${Math.round(this.speed * 3.6)} km/h - ${this.windText()}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.max(0, Math.min(100, this.courseLeft / (this.lullRun ? LULL_TIME : COURSE_TIME) * 100))}%`;
    this.pMark.style.left = `${(THREE.MathUtils.clamp(this.heel, -1, 1) * 50 + 50).toFixed(1)}%`;
    if (this.courseLeft <= 0 || this.game.time > this.rentalUntil) this.endRide(false, false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff8c2a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.briefCd > 0) this.briefCd -= dt;
    if (this.riding) { this.updateWind(dt); this.updateRide(dt); if (this.riding && !this.lullRun) this.updateGates(); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600) return;
    this.updateWind(dt);
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) { this.hint.textContent = 'KITE COVE — CLOSED (08:00-19:00)'; this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return; }
    this.hint.style.opacity = '0';
    const interact = (this.game as any).interact;
    if (!interact) return;
    let nearRack = false;
    for (const r of this.racks) if (this.dist(r.x + 1.1, r.z) < 3) { nearRack = true; break; }
    if (nearRack) {
      interact.offer({ id: 'kite-lull-run', x: CX - 7.2, y: 1, z: CZ, r: 3.5, priority: 5, label: `Lull Run - ${PAY.petty} dollars - 5 gates in the wind pays ${PAY.job} dollars`, act: () => this.startRide(true) });
      interact.offer({ id: 'kite-ride', x: CX - 7.2, y: 1, z: CZ, r: 3.5, priority: 4, label: `Rent kite + board - ${RENT_PRICE} dollars - 3 gates`, act: () => this.startRide(false) });
    }
    if (this.dist(this.chartPos.x, this.chartPos.z) < 3 && this.briefCd <= 0) interact.offer({ id: 'kite-briefing', x: this.chartPos.x, y: 1, z: this.chartPos.z, r: 3, priority: 4, label: `Wind briefing - ${BRIEF_PRICE} dollars - +10 HP`, act: () => { if (charge(this.game, BRIEF_PRICE, 'wind briefing')) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10); this.briefCd = 30; this.game.bus.emit('toast', { big: 'WIND BRIEFING', small: `${this.streaming ? 'Flag streaming' : 'Lull now'} - ${this.windText()}` }); } else this.game.hud.toast('NOT ENOUGH CASH', `${BRIEF_PRICE} dollars needed`); } });
    if (this.dist(this.radioPos.x, this.radioPos.z - 1.2) < 3) interact.offer({ id: 'kite-radio', x: this.radioPos.x, y: 1, z: this.radioPos.z - 1.2, r: 3, priority: 3, label: 'Radio desk - call the lifeguards', act: () => this.game.bus.emit('toast', { big: 'RADIO DESK', small: this.streaming ? 'Lifeguards: flag streaming, send the run.' : 'Lifeguards: lull on the shore, hold the launch.' }) });
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    if (this.riding) { this.riding = false; this.lullRun = false; this.rig.visible = false; this.game.player.frozen = false; }
    for (const h of this.airHoops) h.remove(); this.airHoops.length = 0;
    this.game.gfx.scene.remove(this.exterior); this.game.gfx.scene.remove(this.airGroup); this.game.gfx.scene.remove(this.rig);
    if (this.root) { this.game.gfx.scene.remove(this.root); this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
    this.gateMesh?.geometry.dispose(); this.kiteInst?.geometry.dispose();
    this.hint.remove(); this.panel.remove(); this.signMat?.dispose();
    delete (this.game as any).kiteschool;
  }
}
