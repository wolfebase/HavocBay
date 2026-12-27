/**
 * S120 - The Roller Rink: a 26 x 14 m walk-in roller rink at block centre (369, 205) in Palm Flats,
 * north door at (369, 197) facing -z, on the Room / INTERIORS pattern (id 'rollerrink').
 * Sand-stucco front, coral rails, turquoise lanes and a neon ROLLER sign; a disco beam sweeps the
 * three lanes every 4 s. Beam Dash (hold at the gate, PAY.petty): 90 s, cross a lit lane for PAY.petty,
 * a dark-lane crossing costs 10 s, 5 clean crossings pay PAY.job. Hold at the rental counter for skates
 * (10 dollars, 6 gates, 150-300 dollars), at the DJ booth for a DJ shift, at the snack bar for soda.
 * Open 12:00-02:00, disco ball and neon glow at night. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 369, CZ = 205;
const W = 26, D = 14, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0xb0824a, WOOD2 = 0x9a6f3d, FLOOR = 0xd8b078, FLOOR2 = 0xc99e5e, WALL = 0x2b2350, WALL2 = 0x3a2f6e;
const PINK = 0xff4fd8, CYAN = 0x35e0e8, GOLD = 0xffd23f, GREEN = 0x3ad96a, RED = 0xd93a3a, ORANGE = 0xe86a1a;
const CREAM = 0xf6ecd2, STEEL = 0x8a9096, BLACK = 0x1a1a20, WHITE = 0xf4f4f0;
const SAND = 0xe8d9b0, CORAL = 0xff6b57, TURQ = 0x2ec8c0;
const LANES = [-3.3, 0, 3.3]; const BEAM_PERIOD = 4, DASH_SECS = 90, DASH_NEED = 5;
const RENT = 10, SNACK = 8, GATE_SECS = 90, RENTAL_SECS = 600, DJ_SECS = 120;
const GATES: [number, number][] = [[-9, -3], [-6, 3], [-3, -3], [0, 3], [3, -3], [6, 3]];
const SKATER_COLS = [PINK, CYAN, GOLD, GREEN, 0x5a9aff, RED, 0xff8a3d, 0x9aff5a, 0xff5a7a, 0x3dd6ff];

interface Person { model: CharacterModel; phase: number; kind: 'dj' | 'clerk'; }
interface Skater { x: number; z: number; yaw: number; phase: number; glider: boolean; }

export class RoomRollerRink implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private root!: THREE.Group;
  private beamMat!: THREE.MeshStandardMaterial;
  private beam!: THREE.Mesh;
  private beamZ = 0;
  private dash = false; private clean = 0; private prevBand = -1;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private disco!: THREE.Mesh;
  private people: Person[] = [];
  private skaters: Skater[] = [];
  private figMesh!: THREE.InstancedMesh;
  private gateMesh!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private rentalPos = { x: this.X(10.2), z: this.Z(-5.9) };
  private djPos = { x: this.X(-8.2), z: this.Z(-5.9) };
  private snackPos = { x: this.X(-10.2), z: this.Z(6.0) };
  private skating = false;
  private rx = 0; private rz = 0; private yaw = Math.PI / 2; private speed = 0;
  private skateT = 0; private gateT = 0; private nextGate = 0;
  private dj = false; private djHits = 0; private djMisses = 0; private djT = DJ_SECS; private sweep = 0; private sweepDir = 1;
  private snackCd = 0;
  private visible = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).rollerrink = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd7f5;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(24,10,34,.92);border:1px solid #ff4fd8;border-radius:10px;padding:12px 16px;color:#ffd7f5;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,79,216,.35)';
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#ff4fd8,#ffd23f,#35e0e8)';
    this.pMark = document.createElement('div'); this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#241233;border:1px solid #ff4fd8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    this.refreshGates();
  }

  debug() {
    return { active: this.open() || this.skating || this.dj, visible: this.visible, skaters: this.skaters.length,
      skating: this.skating, dash: this.dash, clean: this.clean, beamZ: +this.beamZ.toFixed(2), gates: this.nextGate, dj: this.dj, djHits: this.djHits, djMisses: this.djMisses,
      mode: this.dash ? 'dash' : this.skating ? 'skate' : this.dj ? 'dj' : 'none', tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 12 || h < 2; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'rollerrink-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('RollerRink', this.game.world, root, 0xffd9f2);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? FLOOR : FLOOR2, 0, 0, 3);
    // rink floor sheen + disco glow corners
    for (const [u, v] of [[-10.5, -4.5], [10.5, -4.5], [-10.5, 4.5], [10.5, 4.5]] as [number, number][])
      k.lump(this.X(u), FY + 0.03, this.Z(v), 0.3, 0.04, 0.3, [PINK, CYAN, GOLD, GREEN][(u > 0 ? 1 : 0) + (v > 0 ? 2 : 0)], 0, 2.2);
    // three turquoise lanes the disco beam sweeps
    for (const v of LANES) k.box(CX, FY + 0.02, this.Z(v), 22, 0.03, 2.4, TURQ, 0, 0.9);
    // low wall ringing the rink
    k.box(CX, FY, this.Z(-5), W - 0.2, 0.42, 0.18, BLACK);
    k.box(CX, FY, this.Z(5), W - 0.2, 0.42, 0.18, BLACK);
    k.box(this.X(-11), FY, CZ, 0.18, 0.42, 10, BLACK);
    k.box(this.X(11), FY, CZ, 0.18, 0.42, 10, BLACK);
    k.box(CX, FY + 0.44, this.Z(-5), W - 0.2, 0.05, 0.22, PINK, 0, 1.6);
    k.box(CX, FY + 0.44, this.Z(5), W - 0.2, 0.05, 0.22, CYAN, 0, 1.6);
    // walls: north split for the door gap at u -1.1..1.1
    k.box(this.X(-HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(-HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(-7.2), FY, this.Z(-HD), 11.6, H, 0.15, WALL); k.box(this.X(7.2), FY, this.Z(-HD), 11.6, H, 0.15, WALL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, WALL);
    r.solid(this.X(-7.2), FY, this.Z(-HD), 5.8, H / 2, 0.08); r.solid(this.X(7.2), FY, this.Z(-HD), 5.8, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL2); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.5), FY + 1.4, this.Z(s * HD), 6.5, 1.3, 0.05, s > 0 ? CYAN : PINK, 0, 0.8);
      pane(r.ext, this.X(s * 5.5), FY + 1.0, this.Z(s * HD), 6.0, 1.3, 0.03, 'rollerrink-glass');
      r.window(this.X(s * 5.5), FY + 1.7, this.Z(s * HD), 0, s, 3);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x241d42, true);
    for (const u of [-9, -3, 3, 9]) r.panel(this.X(u), FY + H, this.Z(0), 1.6, 0.7, 4.6);
    this.buildDjBooth(r);
    this.buildRental(r);
    this.buildSnack(r);
    this.buildBenches(r);
    this.buildDisco(r);
    this.buildGates();
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xff4fd8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.rentalPos.x, y: FY, z: this.rentalPos.z, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-RollerRink@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x191423);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WALL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WALL); }
    roomShell(r, ex, 0xa8a49a, false, 4);
    ex.flush(r.ext, 'rollerrink-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 80, (g) => {
      g.fillStyle = '#140a24'; g.fillRect(0, 0, 720, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4fd8'; g.shadowBlur = 18; g.fillStyle = '#ffd7f5'; g.fillText('ROLLER RINK', 360, 42);
      g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(52, 40, 16, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#ff4fd8'; g.beginPath(); g.arc(668, 40, 16, 0, Math.PI * 2); g.fill();
    });
    this.buildFront();
    this.buildBeam();
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.22), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'rollerrink-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildFront() {
    const front = new THREE.Group(); front.name = 'rollerrink-front'; this.root.add(front);
    const ex = new DressKit(256);
    for (const s of [-1, 1]) {
      ex.box(CX + s * 7.15, 0, this.Z(-HD) - 0.55, 11.3, 1.15, 0.35, SAND);
      ex.box(CX + s * 7.15, 1.15, this.Z(-HD) - 0.55, 11.3, 0.09, 0.42, CORAL, 0, 0.6);
    }
    ex.box(CX, 0, this.Z(-HD) - 1.3, W, 0.09, 1.0, TURQ, 0, 0.4);
    ex.flush(front, 'rollerrink-front', sharedDressMaterial(), 420, true);
    const fz = this.Z(-HD) - 2.5;
    props.add(front, 'neon', { x: CX, y: 2.7, z: this.Z(-HD) - 0.35, rotY: Math.PI, text: 'ROLLER', color: 0x35e0ff });
    props.add(front, 'lamp', { x: CX - 9, z: fz });
    props.add(front, 'desk', { x: CX + 6, z: fz, rotY: Math.PI, text: 'SKATES', color: 0xff6b57 });
    props.add(front, 'stall', { x: CX - 6.5, z: fz, rotY: Math.PI, text: 'SNACKS', color: 0xffd23f });
    props.add(front, 'bench', { x: CX + 11, z: fz, rotY: Math.PI });
    props.add(front, 'floodlight', { x: CX - 11.5, z: fz + 0.8 });
  }

  private buildBeam() {
    this.beamMat = mats.unique({ color: 0x442200, emissive: 0xffd23f, emissiveIntensity: 1.6, transparent: true, opacity: 0.32, depthWrite: false });
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(22, 3.3, 0.3), this.beamMat);
    this.beam.name = 'rollerrink-beam'; this.beam.castShadow = false;
    this.beam.position.set(CX, FY + 1.65, CZ);
    this.root.add(this.beam);
  }

  private beamZAt(t: number) { const ph = ((t % BEAM_PERIOD) / BEAM_PERIOD) * 2; return ph < 1 ? LANES[0] + ph * (LANES[2] - LANES[0]) : LANES[2] - (ph - 1) * (LANES[2] - LANES[0]); }
  private bandOf(v: number) { return v <= -2.1 && v > -4.65 ? 0 : v >= -1.2 && v <= 1.2 ? 1 : v >= 2.1 && v < 4.65 ? 2 : -1; }

  private buildDjBooth(r: Room) {
    const k = r.kit, x = this.X(-8.2), z = this.Z(-5.9);
    k.box(x, FY, z, 4.4, 0.9, 1.2, BLACK);
    k.box(x, FY + 0.92, z, 4.6, 0.07, 1.3, PINK, 0, 1.4);
    for (const dx of [-1.7, 1.7]) {
      k.box(x + dx, FY, z - 0.8, 0.9, 2.4, 0.7, STEEL);
      k.box(x + dx, FY + 2.45, z - 0.8, 1.0, 0.08, 0.8, BLACK);
      k.lump(x + dx, FY + 1.5, z - 0.8, 0.28, 0.28, 0.28, 0x222222, 0, 0.5);
    }
    for (const dx of [-0.7, 0.7]) { k.prism(x + dx, FY + 0.97, z + 0.1, 0.22, 0.05, BLACK, 12); k.lump(x + dx, FY + 1.02, z + 0.1, 0.1, 0.03, 0.1, GOLD, 0, 1.2); }
    k.box(x, FY, z + 1.1, 1.6, 1.2, 0.5, WALL2);
    k.box(x, FY + 1.22, z + 1.1, 1.7, 0.06, 0.6, CYAN, 0, 1.2);
    r.solid(x, FY, z, 2.2, 0.6, 0.7);
    r.look(x, FY, z + 1.8, Math.PI);
  }

  private buildRental(r: Room) {
    const k = r.kit, x = this.X(10.2), z = this.Z(-5.9);
    k.box(x, FY, z, 1.2, 1.05, 3.6, WOOD);
    k.box(x, FY + 1.07, z, 1.3, 0.07, 3.7, CREAM);
    for (let i = 0; i < 6; i++) {
      k.box(x - 0.45, FY + 1.18, z - 1.35 + i * 0.54, 0.18, 0.42, 0.12, i % 2 ? CYAN : PINK, 0, 0.7);
      k.box(x + 0.45, FY + 1.18, z - 1.35 + i * 0.54, 0.18, 0.42, 0.12, i % 2 ? GOLD : GREEN, 0, 0.7);
    }
    k.box(x - 0.7, FY, z + 1.2, 1.1, 0.9, 0.6, STEEL);
    r.solid(x, FY, z, 0.65, 0.6, 1.8);
    r.look(x - 1.4, FY, z, -Math.PI / 2);
  }

  private buildSnack(r: Room) {
    const k = r.kit, x = this.X(-10.2), z = this.Z(6.0);
    k.box(x, FY, z, 1.2, 1.05, 3.6, RED);
    k.box(x, FY + 1.07, z, 1.3, 0.07, 3.7, WHITE);
    for (let i = 0; i < 5; i++) {
      k.lump(x - 0.3 + (i % 2) * 0.6, FY + 1.16, z - 1.3 + i * 0.65, 0.11, 0.18, 0.11, [PINK, GOLD, CYAN, GREEN, ORANGE][i], 0, 1.0);
      k.box(x + 0.35, FY + 1.14, z - 1.3 + i * 0.65, 0.22, 0.18, 0.22, i % 2 ? 0xffe8f5 : 0xd8f4ff, 0, 1.0);
    }
    k.box(x, FY + 1.9, z, 1.2, 0.5, 3.6, 0x8a2020);
    r.solid(x, FY, z, 0.65, 0.6, 1.8);
    r.look(x + 1.4, FY, z, Math.PI / 2);
  }

  private buildBenches(r: Room) {
    const k = r.kit;
    for (let row = 0; row < 4; row++) {
      const x = this.X(-4.5 + row * 3.1), z = this.Z(6.1);
      k.box(x, FY, z, 2.3, 0.45, 0.7, row % 2 ? WALL2 : 0x4a3a7a);
      k.box(x, FY + 0.47, z, 2.4, 0.06, 0.8, CREAM);
      k.box(x, FY, z + 0.45, 2.3, 0.85, 0.08, STEEL);
      r.solid(x, FY, z, 1.15, 0.4, 0.35);
      if (row < 3) this.skaters.push({ x, z: z - 1.1, yaw: Math.PI, phase: row * 1.9, glider: false });
    }
  }

  private buildDisco(r: Room) {
    const k = r.kit;
    k.box(CX, FY + H, CZ, 0.04, 0.7, 0.04, STEEL);
    const mat = mats.std({ color: 0xc8d8e8, metalness: 0.9, roughness: 0.18, emissive: 0xffd23f, emissiveIntensity: 0.35 });
    this.disco = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 1), mat);
    this.disco.position.set(CX, FY + H - 1.0, CZ); this.disco.name = 'rollerrink-disco';
    r.group.add(this.disco);
    r.lamp(CX, FY + H - 1.0, CZ, 9);
  }

  private buildGates() {
    const geo = new THREE.ConeGeometry(0.38, 0.8, 10);
    const figMat = mats.std({ roughness: 0.55, metalness: 0.08 });
    this.gateMesh = new THREE.InstancedMesh(geo, figMat, GATES.length);
    GATES.forEach((g, i) => {
      this.dummy.position.set(this.X(g[0]), FY + 0.4, this.Z(g[1]));
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.gateMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.gateMesh.name = 'rollerrink-gates'; this.gateMesh.instanceMatrix.needsUpdate = true;
    this.room.group.add(this.gateMesh);
    this.figMesh = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.27, 1.0, 3, 10), figMat, 10);
    this.figMesh.name = 'rollerrink-skaters';
    this.room.group.add(this.figMesh);
    for (let i = 0; i < 7; i++) this.skaters.push({ x: 0, z: 0, yaw: 0, phase: i * 0.9, glider: true });
    this.skaters.forEach((s, i) => this.figMesh.setColorAt(i, new THREE.Color(SKATER_COLS[i % SKATER_COLS.length])));
    if (this.figMesh.instanceColor) this.figMesh.instanceColor.needsUpdate = true;
  }

  private refreshGates() {
    if (!this.gateMesh) return;
    GATES.forEach((_, i) => this.gateMesh.setColorAt(i, new THREE.Color(i < this.nextGate ? GREEN : i === this.nextGate && this.skating ? GOLD : ORANGE)));
    if (this.gateMesh.instanceColor) this.gateMesh.instanceColor.needsUpdate = true;
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'dance', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-8.2), this.Z(-4.6), Math.PI, 'dance', 'dj');
    this.person(MODELS.woman, true, this.X(9.0), this.Z(-5.9), -Math.PI / 2, 'idle', 'clerk');
  }

  private tickRoom(t: number, dt: number) {
    if (this.disco) this.disco.rotation.y += dt * 1.6;
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y = p.kind === 'dj' ? Math.sin(t * 2.2 + p.phase) * 0.5 : -Math.PI / 2 + Math.sin(t * 0.6 + p.phase) * 0.25;
    }
  }

  private updateSkaters(dt: number) {
    if (!this.open()) { this.figMesh.count = 0; return; }
    this.figMesh.count = this.skaters.length;
    const t = this.game.time;
    this.skaters.forEach((s, i) => {
      if (!s.glider) {
        this.dummy.position.set(s.x, FY + 0.86 + Math.abs(Math.sin(t * 2 + s.phase)) * 0.04, s.z);
        this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.8 + s.phase) * 0.2, 0);
      } else {
        const ang = t * 0.38 + s.phase;
        const x = this.X(Math.cos(ang) * 9.3), z = this.Z(Math.sin(ang) * 3.6);
        const yaw = Math.atan2(-Math.sin(ang) * 9.3, Math.cos(ang) * 3.6);
        this.dummy.position.set(x, FY + 0.86 + Math.abs(Math.sin(t * 6 + s.phase)) * 0.09, z);
        this.dummy.rotation.set(0, yaw, Math.sin(t * 4 + s.phase) * 0.16);
      }
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.figMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.figMesh.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private startDash() {
    if (this.skating || this.dj) return;
    if (!charge(this.game, PAY.petty, 'rollerrink beam dash')) { this.game.hud.toast('BEAM DASH', `${PAY.petty} dollars to enter`); return; }
    this.skating = true; this.dash = true; this.clean = 0; this.prevBand = -1;
    this.skateT = RENTAL_SECS; this.gateT = DASH_SECS; this.nextGate = 0; this.speed = 0;
    this.rx = this.X(-10); this.rz = this.Z(1.65); this.yaw = Math.PI / 2;
    const p = this.game.player; p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, FY, this.rz)); p.facing = this.yaw;
    this.show('BEAM DASH - SKATE THE LIGHT', false);
    this.game.bus.emit('toast', { big: 'BEAM DASH', small: `Cross a lit lane for ${PAY.petty} dollars - dark lanes cost 10 s` });
  }

  private startSkate() {
    if (!charge(this.game, RENT, 'rollerrink skate rental')) { this.game.bus.emit('toast', { big: 'ROLLER RINK', small: `Skates cost ${RENT} dollars` }); return; }
    this.skating = true; this.dash = false; this.clean = 0; this.prevBand = -1;
    this.skateT = RENTAL_SECS; this.gateT = GATE_SECS; this.nextGate = 0; this.speed = 0;
    this.rx = this.X(-10); this.rz = this.Z(4); this.yaw = Math.PI / 2;
    const p = this.game.player; p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, FY, this.rz)); p.facing = this.yaw;
    this.show('ROLLER RINK - DISCO LAPS', false);
    this.refreshGates();
    this.game.bus.emit('toast', { big: 'SKATES ON', small: 'Hold W to roll, A/D to steer, thread all 6 gates' });
  }

  private endSkate(pay: number, reason: string, respawnCounter: boolean) {
    this.skating = false; this.dash = false; this.clean = 0; this.prevBand = -1; this.speed = 0; this.panel.style.display = 'none'; this.lastBody = '';
    const p = this.game.player; p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawnCounter) p.teleport(new THREE.Vector3(this.rentalPos.x - 1.6, FY, this.rentalPos.z));
    else p.teleport(new THREE.Vector3(this.rx, FY, this.rz));
    p.facing = this.yaw;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'rollerrink disco laps' });
    this.game.bus.emit('toast', { big: pay > 0 ? 'DISCO LAPS DONE!' : 'SKATE OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
    this.refreshGates();
  }

  private updateSkate(dt: number) {
    const p = this.game.player;
    if (p.vehicle || p.health <= 0 || this.game.dead) { this.endSkate(0, 'Session over', true); return; }
    this.skateT -= dt; this.gateT -= dt;
    if (this.skateT <= 0) { this.endSkate(0, 'Rental time is up', true); return; }
    this.yaw += this.game.input.axis('KeyA', 'KeyD') * 2.6 * dt * (0.4 + Math.min(1, this.speed / 4));
    if (this.game.input.down('KeyW')) this.speed += (7.5 - this.speed) * 2.0 * dt;
    else if (this.game.input.down('KeyS')) this.speed = Math.max(0, this.speed - 5 * dt);
    else this.speed = Math.max(0, this.speed - 2.4 * dt);
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    const u = this.rx - CX, v = this.rz - CZ;
    if (u < -11 + 0.35 || u > 11 - 0.35 || v < -5 + 0.35 || v > 5 - 0.35) { this.endSkate(0, 'Wiped out into the low wall - rental lost', true); return; }
    if (this.dash) {
      const band = this.bandOf(v);
      if (band >= 0 && band !== this.prevBand) {
        if (Math.abs(this.beamZ - LANES[band]) < 1.5) {
          this.clean++;
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rollerrink beam dash crossing' });
          this.game.bus.emit('toast', { big: `CLEAN CROSSING ${this.clean}/${DASH_NEED}`, small: `+${PAY.petty} dollars - skate the light` });
          if (this.clean >= DASH_NEED) { this.endSkate(PAY.job, `Five clean crossings with ${Math.ceil(this.gateT)}s to spare`, false); return; }
        } else {
          this.gateT -= 10;
          this.game.bus.emit('toast', { big: 'DARK LANE', small: 'The beam was elsewhere - 10 seconds lost' });
        }
      }
      this.prevBand = band;
    }
    if (this.gateT <= 0) { this.endSkate(0, this.dash ? `Dash over - ${this.clean}/${DASH_NEED} clean crossings` : 'Time expired before the last gate', false); return; }
    if (!this.dash && this.nextGate < GATES.length) {
      const g = GATES[this.nextGate];
      if (Math.hypot(this.rx - this.X(g[0]), this.rz - this.Z(g[1])) < 1.8) {
        this.nextGate++; this.refreshGates();
        this.game.bus.emit('toast', { big: `GATE ${this.nextGate}/6`, small: this.nextGate === 6 ? 'Last gate!' : 'Next gate is gold' });
        if (this.nextGate >= GATES.length) {
          const pay = THREE.MathUtils.clamp(150 + Math.floor(150 * (this.gateT / GATE_SECS)), 150, 300);
          this.endSkate(pay, `All 6 gates with ${Math.ceil(this.gateT)}s to spare`, false);
          return;
        }
      }
    }
    p.teleport(new THREE.Vector3(this.rx, FY, this.rz)); p.facing = this.yaw;
    this.pFill.style.width = `${Math.max(0, this.gateT / GATE_SECS * 100)}%`;
    const body = this.dash ? `BEAM DASH ${this.clean}/${DASH_NEED} - ${Math.max(0, Math.ceil(this.gateT))}s left - cross a lane while the beam lights it`
      : `GATES ${this.nextGate}/6 - ${Math.max(0, Math.ceil(this.gateT))}s left - hold W to roll, A/D to steer`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  private startDj() {
    this.dj = true; this.djHits = 0; this.djMisses = 0; this.djT = DJ_SECS; this.sweep = 0; this.sweepDir = 1;
    this.show('DJ SHIFT - KEEP THE FLOOR MOVING', true);
    this.game.bus.emit('toast', { big: 'DJ SHIFT', small: 'Hit E when the marker is in the green zone' });
  }

  private endDj(pay: number, reason: string) {
    this.dj = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'rollerrink DJ shift' });
    this.game.bus.emit('toast', { big: pay > 0 ? 'DJ SHIFT DONE!' : 'DJ SHIFT OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateDj(dt: number) {
    this.djT -= dt;
    this.sweep += this.sweepDir * 1.05 * dt;
    if (this.sweep >= 1) { this.sweep = 1; this.sweepDir = -1; }
    if (this.sweep <= 0) { this.sweep = 0; this.sweepDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (this.sweep >= 0.42 && this.sweep <= 0.58) {
        this.djHits++; this.game.shake += 0.006;
        if (this.djHits >= 8) {
          const pay = THREE.MathUtils.clamp(150 + Math.floor(150 * (this.djT / DJ_SECS)), 150, 300);
          this.endDj(pay, `Floor kept moving - ${Math.ceil(this.djT)}s to spare`); return;
        }
      } else {
        this.djMisses++; this.game.shake += 0.012;
        if (this.djMisses >= 3) { this.endDj(0, 'Too many misses - the floor cleared'); return; }
      }
    }
    this.pFill.style.width = `${(this.djHits / 8 * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.sweep * 100).toFixed(1)}%`;
    const body = `HITS ${this.djHits}/8 - MISSES ${this.djMisses}/3 - ${Math.max(0, Math.ceil(this.djT))}s left - E in the green zone`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    if (this.djT <= 0) this.endDj(0, 'Time expired');
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.snackCd -= dt;
    if (Math.hypot(p.x - CX, p.z - CZ) <= 600) {
      this.beamZ = this.beamZAt(this.game.time);
      this.beam.position.z = CZ + this.beamZ;
      this.beamMat.emissiveIntensity = 1.3 + 0.5 * Math.sin(this.game.time * 6) + this.game.gfx.night * 0.5;
    }
    this.visible = this.room.group.visible;
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.skating) { this.updateSkate(dt); if (this.skating) return; }
    if (this.dj) { this.updateDj(dt); if (this.dj) return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (this.open() && Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff4fd8' });
    this.updateSkaters(dt);
    if (!this.open()) {
      this.hint.textContent = 'ROLLER RINK - CLOSED (12:00-02:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    this.hint.style.opacity = '0';
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
      if (this.dist(this.rentalPos.x, this.rentalPos.z) < 3)
        interact.offer({ id: 'rollerrink-hire', x: this.rentalPos.x, y: FY + 1, z: this.rentalPos.z, r: 3, priority: 4, hold: 1.2, label: `Skates - ${RENT} dollars - 6 disco-lap gates`, act: () => this.startSkate() });
      if (this.dist(CX, this.Z(-HD) - 2) < 4.5)
        interact.offer({ id: 'rollerrink-dash', x: CX, y: FY + 1, z: this.Z(-HD) - 2, r: 4.5, priority: 5, hold: 1.2, label: `Beam Dash - ${PAY.petty} dollars - chase the light, 5 clean crossings`, act: () => this.startDash() });
      if (this.dist(this.djPos.x, this.djPos.z) < 3)
        interact.offer({ id: 'rollerrink-dj', x: this.djPos.x, y: FY + 1, z: this.djPos.z, r: 3, priority: 3, hold: 1, label: 'DJ shift: 8 green-zone hits, 150-300 dollars', act: () => this.startDj() });
      if (this.dist(this.snackPos.x, this.snackPos.z) < 3 && this.snackCd <= 0)
        interact.offer({ id: 'rollerrink-snack', x: this.snackPos.x, y: FY + 1, z: this.snackPos.z, r: 3, priority: 3, hold: 1, label: `Soda - ${SNACK} dollars - +20 HP`, act: () => {
          if (!charge(this.game, SNACK, 'rollerrink soda')) { this.game.hud.toast('SNACK BAR', `A soda is ${SNACK} dollars`); return; }
          this.game.player.health = Math.min(100, this.game.player.health + 20); this.snackCd = 30;
          this.game.bus.emit('toast', { big: 'SODA', small: '+20 HP - stay frosty, stay fast' });
        } });
    }
  }
}
