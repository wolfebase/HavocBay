/**
 * S77 — The Frozen Loop: a 30 x 16 m walk-in ice rink at block centre (287, -41), north door at
 * (287, -33) facing -z. Built on the Room / INTERIORS pattern (id 'icerink'), so InteriorLife opens
 * the door and portal-culls it. A 24 x 12 m ice sheet with boards and glass, 6 slalom cones, a
 * hockey goal, a DJ booth and a snack counter, 2 attendants and 6 gliding skaters.
 * Real play: E at the door rents skates for 10 dollars (10 min) — hold E to push, A/D to steer,
 * thread all 6 cones in 60 s for 100-250 dollars; leaving the ice wipes you out and costs the
 * rental. E at the goal is a 3-puck shootout (A/D aim, hold E to charge, 2 in pays 50 dollars).
 * E at the snack counter is an 8 dollar hot chocolate (+20 HP). Open 09:00-23:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, dropInteriors, glowPanel, pane } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';
import { canvasTex } from './Materials';
const CX = 287, CZ = -41;
const W = 30, D = 16, FY = 0.18, H = 4.2, HW = W / 2, HD = D / 2;
const ICE_X0 = -12, ICE_X1 = 12, ICE_Z0 = -5, ICE_Z1 = 7;
const DECK = 0x2c3a44, DECK2 = 0x34424e, WALL = 0x24313d, TRIM = 0xe8eef4, RED = 0xd93a3a;
const CYAN = 0x35e0e8, GOLD = 0xd9a83a, CREAM = 0xf2ead8, STEEL = 0x8a9096, GREEN = 0x3ad96a, PINK = 0xff4fd8, CORAL = 0xff6b5e;
const TRAIL = 12, ZAM_SPEED = 2.4, GLOSS_Z = 1, GLOSS_HALF = 4;
const RENT = 10, SNACK = 8, SLALOM_SECS = 60, RENTAL_SECS = 600;
const CONES: [number, number][] = [[-8, -2.5], [-5, 2.5], [-2, -2.5], [1, 2.5], [4, -2.5], [7, 2.5]];
interface Figure { x: number; z: number; yaw: number; phase: number; attendant: boolean; }
export class RoomIceRink implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private disposed = false;
  private parked: Vehicle | null = null;
  private zamboni = new THREE.Group();
  private gloss!: THREE.Mesh;
  private glossMat!: THREE.MeshStandardMaterial;
  private zx = -11; private zdir = 1;
  private scuffed = CONES.map(() => false);
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private figures: Figure[] = [];
  private figMesh!: THREE.InstancedMesh;
  private coneMesh!: THREE.InstancedMesh;
  private puck!: THREE.Mesh;
  private boardCanvas = document.createElement('canvas');
  private boardCtx: CanvasRenderingContext2D;
  private boardTex: THREE.CanvasTexture;
  private skating = false;
  private rx = 0; private rz = 0; private yaw = 0; private speed = 0;
  private skateT = 0; private slalomT = 0; private nextCone = 0;
  private shoot = false;
  private shotsLeft = 0; private made = 0; private aim = 0; private charge = 0; private charging = false;
  private puckT = 99; private puckFromX = 0; private puckFromZ = 0; private puckToX = 0; private puckToZ = 0; private puckHit = false;
  private snackCd = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private doorPos = { x: CX, z: CZ - 6.8 };
  private goalPos = { x: CX + 9.2, z: CZ + 1 };
  private snackPos = { x: CX + 13.6, z: CZ + 2.5 };
  constructor(private game: Game) {
    (game as any).icerink = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfe9ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(8,16,24,.92);border:1px solid #35e0e8;border-radius:10px;padding:12px 16px;color:#bfe9ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(53,224,232,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#0a2430;border:1px solid #35e0e8;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#35e0e8,#ffd23f,#d93a3a)';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.boardCanvas.width = 512; this.boardCanvas.height = 128;
    this.boardCtx = this.boardCanvas.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTex.colorSpace = THREE.SRGBColorSpace;
    this.build();
    this.resetFigures();
    this.refreshCones();
    this.drawBoard();
  }
  debug() {
    return { active: this.open() || this.skating || this.shoot, visible: this.visible, skaters: this.figures.length,
      skating: this.skating, cones: this.nextCone, shots: this.made, slalomT: +this.slalomT.toFixed(1),
      zamboniX: +this.zx.toFixed(1), gloss: this.inGloss(this.game.player.position.x, this.game.player.position.z),
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'icerink-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('Frozen Loop', this.game.world, root, 0xcfe8ff);
    this.room = r;
    const k = r.kit;
    // deck tiles under everything, ice sheet on top
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? DECK : DECK2, 0, 0, 4);
    // walls, north split for the door gap at u -1.1..1.1
    k.box(this.X(-HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(-HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(-8.05), FY, this.Z(-HD), 13.9, H, 0.15, WALL); k.box(this.X(8.05), FY, this.Z(-HD), 13.9, H, 0.15, WALL);
    k.box(CX, FY + 2.55, this.Z(-HD), 2.4, H - 2.55, 0.15, WALL);
    r.solid(this.X(-8.05), FY, this.Z(-HD), 6.95, H / 2, 0.08); r.solid(this.X(8.05), FY, this.Z(-HD), 6.95, H / 2, 0.08);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.2, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8f2f8, true);
    for (const u of [-9, -3, 3, 9]) r.panel(this.X(u), FY + H, this.Z(1), 1.6, 0.7, 4.4);
    r.pendant(this.X(-12), FY + H, this.Z(-6.8), 0.5, 0x10222e, 3.4); r.pendant(this.X(13.6), FY + H, this.Z(2.5), 0.5, 0x10222e, 3.4);
    // ice sheet: one glossy mesh, plus scratch lines merged into the room kit
    const ice = new THREE.Mesh(new THREE.PlaneGeometry(ICE_X1 - ICE_X0, ICE_Z1 - ICE_Z0),
      mats.std({ color: 0xcfeaff, roughness: 0.08, metalness: 0.45, transparent: true, opacity: 0.96 }));
    ice.rotation.x = -Math.PI / 2; ice.position.set(CX, FY + 0.03, this.Z((ICE_Z0 + ICE_Z1) / 2));
    ice.name = 'icerink-ice'; ice.receiveShadow = false; r.group.add(ice);
    for (let i = 0; i < 14; i++) {
      const u = -11 + i * 1.6, v = -4 + ((i * 37) % 10);
      k.box(this.X(u), FY + 0.03, this.Z(v), 0.03, 0.005, 1.4 + (i % 3), 0xffffff, (i % 5 - 2) * 0.22, 0.8);
    }
    k.box(this.X(0), FY + 0.03, this.Z(1), 0.35, 0.005, 12, 0x7ac74f, 0, 0.6);
    k.box(this.X(0), FY + 0.03, this.Z(1), 24, 0.005, 0.35, 0x7ac74f, 0, 0.6);
    // boards + glass around the sheet
    k.box(this.X(ICE_X0), FY, this.Z(1), 0.18, 0.6, 12, TRIM); k.box(this.X(ICE_X1), FY, this.Z(1), 0.18, 0.6, 12, TRIM);
    k.box(this.X(0), FY, this.Z(ICE_Z0), 24, 0.6, 0.18, TRIM); k.box(this.X(0), FY, this.Z(ICE_Z1), 24, 0.6, 0.18, TRIM);
    k.box(this.X(ICE_X0), FY + 0.6, this.Z(1), 0.06, 0.05, 12, RED); k.box(this.X(ICE_X1), FY + 0.6, this.Z(1), 0.06, 0.05, 12, RED);
    k.box(this.X(0), FY + 0.6, this.Z(ICE_Z0), 24, 0.05, 0.06, RED); k.box(this.X(0), FY + 0.6, this.Z(ICE_Z1), 24, 0.05, 0.06, RED);
    r.glass(this.X(ICE_X0), FY + 0.6, this.Z(1), 0.04, 1.1, 12); r.glass(this.X(ICE_X1), FY + 0.6, this.Z(1), 0.04, 1.1, 12);
    r.glass(this.X(0), FY + 0.6, this.Z(ICE_Z0), 24, 1.1, 0.04); r.glass(this.X(0), FY + 0.6, this.Z(ICE_Z1), 24, 1.1, 0.04);
    r.solid(this.X(ICE_X0), FY, this.Z(1), 0.09, 0.3, 6); r.solid(this.X(ICE_X1), FY, this.Z(1), 0.09, 0.3, 6);
    r.solid(this.X(0), FY, this.Z(ICE_Z0), 12, 0.3, 0.09); r.solid(this.X(0), FY, this.Z(ICE_Z1), 12, 0.3, 0.09);
    // DJ booth (north-west) + snack counter (east wall)
    k.box(this.X(-12.2), FY, this.Z(-6.8), 3.4, 1.0, 1.0, 0x1c3a4a);
    k.box(this.X(-12.2), FY + 1.0, this.Z(-6.8), 3.6, 0.06, 1.1, CYAN, 0, 1.2);
    for (const du of [-1.2, 1.2]) { k.box(this.X(-12.2 + du), FY, this.Z(-7.6), 0.5, 1.4, 0.4, 0x14161c); k.lump(this.X(-12.2 + du), FY + 1.45, this.Z(-7.6), 0.22, 0.16, 0.22, PINK, 0, 1.6); }
    r.solid(this.X(-12.2), FY, this.Z(-6.8), 1.7, 0.5, 0.5);
    k.box(this.snackPos.x, FY, this.snackPos.z, 0.9, 1.0, 3.2, 0x6a3a24);
    k.box(this.snackPos.x, FY + 1.0, this.snackPos.z, 1.0, 0.06, 3.4, CREAM, 0, 0.8);
    for (let i = 0; i < 3; i++) k.lump(this.snackPos.x - 0.15, FY + 1.06, this.snackPos.z - 1 + i, 0.09, 0.13, 0.09, [0xc46a2a, PINK, GOLD][i], 0, 1.2);
    r.solid(this.snackPos.x, FY, this.snackPos.z, 0.45, 0.5, 1.6);
    r.look(this.snackPos.x - 1.4, FY, this.snackPos.z, -Math.PI / 2);
    // hockey goal at the east boards
    for (const dv of [-1.1, 1.1]) { k.box(this.X(11.3), FY, this.Z(1 + dv), 0.12, 1.25, 0.12, RED); }
    k.box(this.X(11.3), FY + 1.25, this.Z(1), 0.12, 0.12, 2.3, RED);
    k.box(this.X(11.3), FY, this.Z(1), 0.05, 0.7, 2.2, 0xffffff, 0, 0.3);
    r.solid(this.X(11.3), FY, this.Z(1), 0.06, 0.6, 1.1);
    r.look(this.goalPos.x, FY, this.goalPos.z, -Math.PI / 2);
    // slalom cones: one InstancedMesh
    const cGeo = mergeGeometries([
      new THREE.ConeGeometry(0.18, 0.46, 10).translate(0, 0.26, 0),
      new THREE.BoxGeometry(0.44, 0.05, 0.44).translate(0, 0.03, 0),
    ])!;
    this.coneMesh = new THREE.InstancedMesh(cGeo, mats.std({ roughness: 0.6 }), CONES.length);
    this.coneMesh.name = 'icerink-cones'; this.coneMesh.castShadow = false;
    CONES.forEach(([u, v], i) => {
      this.dummy.position.set(this.X(u), FY + 0.03, this.Z(v)); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.coneMesh.setMatrixAt(i, this.dummy.matrix);
    });
    r.group.add(this.coneMesh);
    // puck (single pooled mesh for the shootout)
    this.puck = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), mats.std({ color: 0x101014, roughness: 0.35 }));
    this.puck.name = 'icerink-puck'; this.puck.visible = false; r.group.add(this.puck);
    // scoreboard on the north wall
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), mats.basic({ map: this.boardTex }));
    board.position.set(CX, FY + 2.9, this.Z(-HD) + 0.1); board.name = 'icerink-scoreboard'; r.group.add(board);
    // skaters + attendants: one InstancedMesh
    const fGeo = mergeGeometries([
      new THREE.BoxGeometry(0.42, 0.75, 0.24).translate(0, 1.02, 0),
      new THREE.SphereGeometry(0.14, 10, 8).translate(0, 1.55, 0),
      new THREE.BoxGeometry(0.36, 0.65, 0.22).translate(0, 0.33, 0),
      new THREE.BoxGeometry(0.1, 0.55, 0.12).translate(-0.28, 1.05, 0),
      new THREE.BoxGeometry(0.1, 0.55, 0.12).translate(0.28, 1.05, 0),
    ])!;
    this.figMesh = new THREE.InstancedMesh(fGeo, mats.std({ roughness: 0.7 }), 8);
    this.figMesh.name = 'icerink-skaters'; this.figMesh.castShadow = false; r.group.add(this.figMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), CYAN);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-12.2), y: FY, z: this.Z(-6.8), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Frozen')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a3138);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, CYAN); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, CYAN); }
    roomShell(r, ex, 0x8a7a92, false, 3);
    ex.flush(r.ext, 'icerink-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#06121c'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#35e0e8'; g.shadowBlur = 20; g.fillStyle = '#dff6ff'; g.fillText('FROZEN LOOP', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'icerink-sign'; r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0x9fe8ff, 'icerink-impostor'));
    this.buildFront(r);
    this.buildZamboni(r);
  }

  private tintGeo(g: THREE.BufferGeometry, hex: number) {
    const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
  }
  private part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
    const gg = g.clone(); if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz); gg.translate(x, y, z); return this.tintGeo(gg, hex);
  }
  private buildFront(r: Room) {
    const ZF = this.Z(-HD) - 0.35, parts: THREE.BufferGeometry[] = [];
    for (const u of [-13.5, -9, -4.5, -2.2, 2.2, 4.5, 9, 13.5]) parts.push(this.part(new THREE.BoxGeometry(0.24, H, 0.24), this.X(u), FY + H / 2, ZF, 0, 0, 0, STEEL));
    parts.push(this.part(new THREE.BoxGeometry(W + 0.4, 0.36, 0.34), CX, FY + H + 0.18, ZF, 0, 0, 0, 0x39434d));
    parts.push(this.part(new THREE.BoxGeometry(W, 0.12, 0.3), CX, FY + 2.85, ZF, 0, 0, 0, CORAL));
    parts.push(this.part(new THREE.BoxGeometry(W, 0.22, 0.5), CX, FY + 0.11, ZF, 0, 0, 0, 0x39434d));
    for (let i = 0; i < 10; i++) parts.push(this.part(new THREE.BoxGeometry(3, 0.08, 1.7), this.X(-13.5 + i * 3), FY + H + 0.55, ZF - 0.75, -0.35, 0, 0, i % 2 ? CREAM : CORAL));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 })); m.name = 'icerink-front'; m.castShadow = false; r.ext.add(m); }
    const mullParts: THREE.BufferGeometry[] = [];
    for (const [a, b] of [[-13.5, -2.2], [2.2, 13.5]] as const) {
      const mid = (a + b) / 2;
      pane(r.ext, this.X(mid), FY, ZF, b - a - 0.3, 2.65, 0.05, 'icerink-front-glass-' + a);
      mullParts.push(this.part(new THREE.BoxGeometry(0.08, 2.65, 0.08), this.X(mid), FY + 1.32, ZF, 0, 0, 0, STEEL));
    }
    const mull = mergeGeometries(mullParts, false); mullParts.forEach((g) => g.dispose());
    if (mull) r.ext.add(new THREE.Mesh(mull, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 })));
    props.add(this.root, 'sign', { x: CX - 10.5, z: CZ - HD - 1.6, rotY: Math.PI, text: 'FROZEN LOOP', color: CORAL, scale: 1.5 });
    props.add(this.root, 'lamp', { x: CX + 12, z: CZ - HD - 1.4, rotY: Math.PI }); props.add(this.root, 'floodlight', { x: CX - 12.5, z: CZ - HD - 1.4, rotY: Math.PI, color: CYAN });
    props.add(this.root, 'stall', { x: CX - 5.5, z: CZ - HD - 2.2, rotY: Math.PI, text: 'SKATE RENTALS', color: CORAL }); props.add(this.root, 'desk', { x: CX + 7.5, z: CZ - HD - 2, rotY: Math.PI, text: 'SKATES' }); props.add(this.root, 'cones', { x: CX + 12.5, z: CZ - HD - 3, rotY: Math.PI });
    this.parked = this.game.spawnVehicle('sedan', new THREE.Vector3(253.75, 0.9, CZ), Math.PI, 0x35e0e8);
    this.parked.input.handbrake = true;
  }
  private buildZamboni(r: Room) {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(2.6, 0.7, 1.5), 0, 0.55, 0, 0, 0, 0, 0x2a6fd8));
    parts.push(this.part(new THREE.BoxGeometry(1.2, 0.9, 1.3), 0.5, 1.35, 0, 0, 0, 0, 0xd9e4ec));
    parts.push(this.part(new THREE.BoxGeometry(0.9, 0.6, 1.3), 0.5, 1.35, 0, 0, 0, 0, CYAN));
    parts.push(this.part(new THREE.BoxGeometry(0.25, 0.55, 1.6), -1.45, 0.45, 0, 0, 0, 0, 0xd9a83a));
    parts.push(this.part(new THREE.BoxGeometry(0.3, 0.12, 1.7), -1.5, 0.08, 0, 0, 0, 0, STEEL));
    for (const s of [-1, 1]) parts.push(this.part(new THREE.CylinderGeometry(0.32, 0.32, 0.24, 12), -0.9, 0.32, s * 0.85, Math.PI / 2, 0, 0, 0x15181c));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 })); m.name = 'icerink-zamboni-body'; this.zamboni.add(m); }
    this.zamboni.name = 'icerink-zamboni'; this.zamboni.position.set(this.X(this.zx), FY + 0.03, this.Z(GLOSS_Z)); this.zamboni.rotation.y = Math.PI;
    r.group.add(this.zamboni);
    this.glossMat = mats.unique({ color: 0x9fefff, emissive: 0x35e0e8, emissiveIntensity: 1.4, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.55, depthWrite: false });
    this.gloss = new THREE.Mesh(new THREE.PlaneGeometry(1, GLOSS_HALF * 2), this.glossMat);
    this.gloss.rotation.x = -Math.PI / 2; this.gloss.renderOrder = 1; this.gloss.name = 'icerink-gloss-lane'; r.group.add(this.gloss);
  }
  private inGloss(x: number, z: number) {
    const v = z - CZ; if (Math.abs(v - GLOSS_Z) > GLOSS_HALF) return false;
    const u = x - CX;
    return this.zdir > 0 ? u >= this.zx - TRAIL && u <= this.zx - 0.4 : u <= this.zx + TRAIL && u >= this.zx + 0.4;
  }
  private stepZamboni(dt: number) {
    if (!this.open()) { this.zamboni.visible = false; this.gloss.visible = false; return; }
    this.zamboni.visible = true; this.gloss.visible = true;
    this.zx += this.zdir * ZAM_SPEED * dt;
    if (this.zx > ICE_X1 - 0.5) { this.zx = ICE_X1 - 0.5; this.zdir = -1; }
    if (this.zx < ICE_X0 + 0.5) { this.zx = ICE_X0 + 0.5; this.zdir = 1; }
    this.zamboni.position.set(this.X(this.zx), FY + 0.03, this.Z(GLOSS_Z));
    this.zamboni.rotation.y = this.zdir > 0 ? Math.PI : 0;
    this.gloss.scale.x = TRAIL; this.gloss.position.set(this.X(this.zx - this.zdir * TRAIL / 2), FY + 0.05, this.Z(GLOSS_Z));
    const want = 1.2 + Math.sin(this.game.time * 3) * 0.3;
    if (Math.abs(this.glossMat.emissiveIntensity - want) > 0.05) this.glossMat.emissiveIntensity = want;
  }
  private resetFigures() {
    this.figures = [];
    for (let i = 0; i < 6; i++) this.figures.push({ x: 0, z: 0, yaw: 0, phase: i * 1.05, attendant: false });
    this.figures.push({ x: this.X(-12.2), z: this.Z(-6.8), yaw: 0, phase: 0.4, attendant: true });
    this.figures.push({ x: this.X(13.1), z: this.Z(2.5), yaw: -Math.PI / 2, phase: 1.1, attendant: true });
    const cols = [RED, CYAN, GOLD, PINK, GREEN, 0x5a9aff, 0x1c3a4a, 0x6a3a24];
    this.figures.forEach((f, i) => this.figMesh.setColorAt(i, new THREE.Color(cols[i])));
    if (this.figMesh.instanceColor) this.figMesh.instanceColor.needsUpdate = true;
  }

  private refreshCones() {
    CONES.forEach((_, i) => {
      const c = i < this.nextCone ? GREEN : i === this.nextCone && this.skating ? GOLD : 0xe86a1a;
      this.coneMesh.setColorAt(i, new THREE.Color(c));
    });
    if (this.coneMesh.instanceColor) this.coneMesh.instanceColor.needsUpdate = true;
  }

  private drawBoard() {
    const g = this.boardCtx;
    g.fillStyle = '#08141f'; g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#35e0e8'; g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText('FROZEN LOOP', 18, 30);
    g.fillStyle = '#ffffff'; g.font = 'bold 24px Rajdhani, sans-serif';
    g.fillText(this.skating ? `SLALOM ${this.nextCone}/6 - ${Math.max(0, Math.ceil(this.slalomT))}s` : 'SLALOM 6 CONES - 60s', 18, 72);
    g.fillStyle = this.shoot ? '#ffd23f' : '#9fb8c8';
    g.fillText(this.shoot ? `SHOOTOUT ${this.made} IN - ${this.shotsLeft} LEFT` : `OPEN 09:00 - 23:00 - SKATES ${RENT} dollars`, 18, 110);
    this.boardTex.needsUpdate = true;
  }

  private startSkate() {
    if (this.game.player.cash < RENT) { this.game.bus.emit('toast', { big: 'FROZEN LOOP', small: `Skates cost ${RENT} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -RENT, reason: 'icerink skate rental' });
    this.skating = true; this.skateT = RENTAL_SECS; this.slalomT = SLALOM_SECS; this.nextCone = 0;
    this.scuffed.fill(false);
    this.rx = this.X(-11); this.rz = this.Z(1); this.yaw = Math.PI / 2; this.speed = 0;
    const p = this.game.player; p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, FY, this.rz)); p.facing = this.yaw;
    this.pTitle.textContent = 'FROZEN LOOP - SLALOM'; this.panel.style.display = 'block';
    this.refreshCones(); this.drawBoard();
    this.game.bus.emit('toast', { big: 'SKATES ON', small: 'Hold E to push, A/D to steer, thread all 6 cones' });
  }

  private endSkate(pay: number, reason: string, respawnDoor: boolean) {
    this.skating = false; this.speed = 0;
    this.panel.style.display = 'none';
    const p = this.game.player; p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawnDoor) p.teleport(new THREE.Vector3(this.doorPos.x, FY, this.doorPos.z + 1));
    else p.teleport(new THREE.Vector3(this.rx, FY, this.rz));
    p.facing = this.yaw;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'icerink slalom' });
    this.game.bus.emit('toast', { big: pay > 0 ? 'SLALOM DONE!' : 'SLALOM OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
    this.refreshCones(); this.drawBoard();
  }

  private updateSkate(dt: number) {
    const p = this.game.player;
    if (p.vehicle || p.health <= 0 || this.game.dead) { this.endSkate(0, 'Session over', true); return; }
    this.skateT -= dt; this.slalomT -= dt;
    if (this.skateT <= 0) { this.endSkate(0, 'Rental time is up', true); return; }
    this.yaw += this.game.input.axis('KeyA', 'KeyD') * 2.6 * dt * (0.4 + Math.min(1, this.speed / 4));
    if (this.game.input.down('KeyE')) this.speed += (7 - this.speed) * 2.2 * dt;
    else this.speed = Math.max(0, this.speed - 3 * dt);
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    const u = this.rx - CX, v = this.rz - CZ;
    if (u < ICE_X0 + 0.3 || u > ICE_X1 - 0.3 || v < ICE_Z0 + 0.3 || v > ICE_Z1 - 0.3) { this.endSkate(0, 'Wiped out into the boards - rental lost', true); return; }
    if (this.slalomT <= 0) { this.endSkate(0, 'Time expired before the last cone', false); return; }
    if (this.nextCone < CONES.length) {
      const c = CONES[this.nextCone];
      if (Math.hypot(this.rx - this.X(c[0]), this.rz - this.Z(c[1])) < 1.8) {
        if (!this.inGloss(this.rx, this.rz)) {
          if (!this.scuffed[this.nextCone]) {
            this.scuffed[this.nextCone] = true; this.slalomT -= 10;
            this.game.bus.emit('toast', { big: 'SCUFFED ICE', small: 'Cone does not count off the gloss -10s. Chase the Zamboni shine!' });
            if (this.slalomT <= 0) { this.endSkate(0, 'Time expired on scuffed ice', false); return; }
          }
        } else {
          this.nextCone++;
          this.game.bus.emit('toast', { big: `GLOSS CONE ${this.nextCone}/6`, small: this.nextCone === 6 ? 'Last cone!' : 'Next cone is gold - stay in the shine' });
          this.refreshCones();
          if (this.nextCone >= CONES.length) { this.endSkate(PAY.job, `All 6 gloss cones with ${Math.ceil(this.slalomT)}s to spare`, false); return; }
        }
      }
    }
    p.teleport(new THREE.Vector3(this.rx, FY, this.rz)); p.facing = this.yaw;
    this.pFill.style.width = `${Math.max(0, this.slalomT / SLALOM_SECS * 100)}%`;
    this.pBody.textContent = `GLOSS CONES ${this.nextCone}/6 - ${Math.ceil(this.slalomT)}s left - ${this.inGloss(this.rx, this.rz) ? 'IN THE SHINE!' : 'chase the Zamboni lane'} - hold E to push, A/D to steer`;
    if (Math.floor(this.game.time * 10) !== Math.floor((this.game.time - dt) * 10)) this.drawBoard();
  }

  private startShoot() {
    this.shoot = true; this.shotsLeft = 3; this.made = 0; this.aim = 0; this.charge = 0; this.charging = false;
    this.puckT = 99; this.puck.visible = false;
    const p = this.game.player; p.frozen = true;
    p.teleport(new THREE.Vector3(this.goalPos.x, FY, this.goalPos.z)); p.facing = -Math.PI / 2;
    this.pTitle.textContent = 'SHOOTOUT - 3 PUCKS'; this.panel.style.display = 'block';
    this.drawBoard();
    this.game.bus.emit('toast', { big: 'SHOOTOUT', small: 'A/D aim, hold E to charge, release to shoot' });
  }

  private buySnack() {
    if (this.snackCd > 0) { this.game.bus.emit('toast', { big: 'SNACK COUNTER', small: 'Hot chocolate cooldown - come back in a moment' }); return; }
    if (this.game.player.cash < SNACK) { this.game.bus.emit('toast', { big: 'SNACK COUNTER', small: `A hot chocolate is ${SNACK} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -SNACK, reason: 'icerink hot chocolate' });
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.snackCd = 30;
    this.game.bus.emit('toast', { big: 'HOT CHOCOLATE', small: '+20 HP - stay frosty' });
  }
  private firePuck() {
    this.charging = false;
    this.puckHit = Math.abs(this.aim) < 0.65 && this.charge > 0.25 && this.charge < 0.92 && this.inGloss(this.goalPos.x, this.goalPos.z);
    if (!this.inGloss(this.goalPos.x, this.goalPos.z)) this.game.bus.emit('toast', { big: 'SCUFFED ICE', small: 'Shot does not count off the gloss - wait for the Zamboni lane' });
    if (this.puckHit) { this.made++; this.game.shake += 0.012; }
    this.puckFromX = this.goalPos.x; this.puckFromZ = this.goalPos.z;
    this.puckToX = this.X(11.2); this.puckToZ = this.Z(1 + this.aim * 1.6);
    this.puckT = 0; this.puck.visible = true;
    this.game.bus.emit('toast', { big: this.puckHit ? 'GOAL!' : 'MISS', small: `${this.made} in - ${this.shotsLeft - 1} pucks left` });
    this.shotsLeft--;
  }

  private endShoot() {
    this.shoot = false; this.puck.visible = false;
    this.panel.style.display = 'none';
    const p = this.game.player; p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.goalPos.x, FY, this.goalPos.z)); p.facing = -Math.PI / 2;
    if (this.made >= 2) { this.game.bus.emit('cash', { amount: 50, reason: 'icerink shootout' }); this.game.bus.emit('toast', { big: 'SHOOTOUT WON', small: `${this.made}/3 in - +50 dollars` }); }
    else this.game.bus.emit('toast', { big: 'SHOOTOUT OVER', small: `${this.made}/3 in - 2 needed to win` });
    this.drawBoard();
  }

  private updateShoot(dt: number) {
    const p = this.game.player;
    if (p.vehicle || p.health <= 0 || this.game.dead) { this.endShoot(); return; }
    this.aim = THREE.MathUtils.clamp(this.aim + this.game.input.axis('KeyA', 'KeyD') * 1.6 * dt, -1, 1);
    if (this.game.input.pressed('KeyE') && !this.charging) this.charging = true;
    if (this.charging) {
      if (this.game.input.down('KeyE')) this.charge = Math.min(1, this.charge + dt / 0.8);
      else this.firePuck();
    }
    if (this.puckT < 1) {
      this.puckT = Math.min(1, this.puckT + dt / 0.25);
      const e = 1 - (1 - this.puckT) * (1 - this.puckT);
      this.puck.position.set(this.puckFromX + (this.puckToX - this.puckFromX) * e, FY + 0.12 + Math.sin(e * Math.PI) * 0.25, this.puckFromZ + (this.puckToZ - this.puckFromZ) * e);
      if (this.puckT >= 1) this.puck.visible = false;
    }
    p.facing = -Math.PI / 2 + this.aim * 0.35;
    this.pFill.style.width = `${this.charging ? this.charge * 100 : this.shotsLeft / 3 * 100}%`;
    this.pBody.textContent = `AIM ${this.aim.toFixed(2)} - ${this.charging ? `CHARGE ${Math.round(this.charge * 100)}%` : 'hold E to charge'} - ${this.made} in, ${this.shotsLeft} left`;
    if (Math.floor(this.game.time * 10) !== Math.floor((this.game.time - dt) * 10)) this.drawBoard();
    if (this.shotsLeft <= 0 && this.puckT >= 1) this.endShoot();
  }

  private updateFigures(dt: number) {
    if (!this.open()) { this.figMesh.count = 0; return; }
    this.figMesh.count = this.figures.length;
    const t = this.game.time;
    this.figures.forEach((f, i) => {
      if (f.attendant) {
        this.dummy.position.set(f.x, FY + Math.sin(t * 1.6 + f.phase) * 0.03, f.z);
        this.dummy.rotation.set(0, f.yaw + Math.sin(t * 0.5 + f.phase) * 0.2, 0);
      } else {
        const ang = t * 0.34 + f.phase;
        const x = this.X(Math.cos(ang) * 9.5), z = this.Z(1 + Math.sin(ang) * 4.2);
        const yaw = Math.atan2(-Math.sin(ang) * 9.5, Math.cos(ang) * 4.2);
        this.dummy.position.set(x, FY + 0.03 + Math.abs(Math.sin(t * 7 + f.phase)) * 0.06, z);
        this.dummy.rotation.set(0, yaw, Math.sin(t * 3 + f.phase) * 0.14);
      }
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.figMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.figMesh.instanceMatrix.needsUpdate = true;
    void dt;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.snackCd -= dt;
    this.visible = this.room.group.visible;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (Math.hypot(p.x - CX, p.z - CZ) < 600) this.stepZamboni(dt);
    if (this.skating) { this.updateSkate(dt); if (this.skating) return; }
    if (this.shoot) { this.updateShoot(dt); if (this.shoot) return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (this.open() && Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#35e0e8' });
    this.updateFigures(dt);
    if (!this.open()) {
      this.hint.textContent = 'FROZEN LOOP - CLOSED (09:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDoor = this.dist(this.doorPos.x, this.doorPos.z) < 2.6;
    const nearGoal = this.dist(this.goalPos.x, this.goalPos.z) < 2.6;
    const nearSnack = this.dist(this.snackPos.x - 1, this.snackPos.z) < 2.6;
    this.hint.textContent = nearDoor ? `E - Skates · ${RENT} dollars · slalom 60s` : nearGoal ? 'E - Shootout · 3 pucks' : nearSnack ? `E - Hot chocolate · ${SNACK} dollars · +20 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    const interact = (this.game as any).interact;
    if (interact) {
      if (nearDoor) interact.offer({ id: 'icerink-skates', x: this.doorPos.x, y: 1, z: this.doorPos.z, r: 4, priority: 3, label: `Gloss Run - skates ${RENT} dollars`, act: () => this.startSkate() });
      else if (nearGoal) interact.offer({ id: 'icerink-shootout', x: this.goalPos.x, y: 1, z: this.goalPos.z, r: 4, priority: 3, label: 'Shootout - 3 pucks (gloss only)', act: () => this.startShoot() });
      else if (nearSnack) interact.offer({ id: 'icerink-snack', x: this.snackPos.x - 1, y: 1, z: this.snackPos.z, r: 4, priority: 3, label: `Hot chocolate - ${SNACK} dollars`, act: () => this.buySnack() });
    } else if (this.game.input.pressed('KeyE')) {
      if (nearDoor) this.startSkate();
      else if (nearGoal) this.startShoot();
      else if (nearSnack) this.buySnack();
    }
  }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    if (this.skating) this.endSkate(0, 'Session over', true); if (this.shoot) this.endShoot();
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) this.game.removeVehicle(this.parked);
    this.parked = null; this.panel.style.display = 'none'; this.hint.remove(); this.panel.remove();
    this.glossMat?.dispose(); this.signMat?.dispose(); this.boardTex.dispose();
    try { dropInteriors((r) => r.name === 'Frozen Loop'); } catch { /* already gone */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.game.gfx.scene.remove(this.root);
    delete (this.game as any).icerink;
  }
}
