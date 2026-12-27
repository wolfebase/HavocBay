/**
 * S137 — The Tidewater Dental and Vet Clinic: a 20 x 12 m walk-in clinic at block
 * centre (352, -44), north door at (352, -50) facing -z. Room / INTERIORS pattern
 * (id 'clinic'), so InteriorLife opens the door and portal-culls the room. West
 * half is dental (2 chairs, drill cabinet, sterilising tray, X-ray lightbox),
 * east half is vet (2 examination tables, cage bank of 4, medicine cabinet,
 * waiting bench). 1 dentist, 1 vet, 5 human patients and 4 animal patients
 * (3 dogs, 1 cat, 1 parrot on a perch) idle inside. DO: E at a dental chair for
 * a 5-minute filling shift (6 patients in order, A/D pick drill / filling /
 * polish, hold E 2 s, wrong tool resets the hold) paying 150-300 dollars; E at
 * an examination table for a 60 s vet check (3 treatments in order, hold E
 * 2 s) paying 50-150 dollars; E at the medicine cabinet for a 10-dollar
 * first-aid kit (+15 HP, 30 s cooldown). Open 08:00-20:00, cool lamps and a
 * neon sign at night. Procedural only. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 352, CZ = -44;
const W = 20, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WALL = 0xdfe8ec, WALL_E = 0xd4e6e2, TILE = 0xcfe0e6, TILE2 = 0xa8c4cc;
const TEAL = 0x1fa8a0, TEAL_D = 0x0f6b66, WHITE = 0xf2f6f6, STEEL = 0xb8c0c6;
const STEEL_D = 0x5c646c, WOOD = 0x9a7a52, GOLD = 0xe8b84a, SKY = 0x9ad4e8;
const TOOLS = ['drill', 'filling', 'polish'] as const;
const TREATS = ['bandage', 'medicine', 'thermometer'] as const;

type Mode = 'none' | 'dental' | 'vet';

export class RoomDentalVet implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private restRing!: InstHandle;
  private xrayMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private animals!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; staff: boolean }[] = [];
  private aSpot: { x: number; z: number; yaw: number; phase: number; y: number; s: number }[] = [];
  private dentalPos = { x: CX - 5, z: CZ - 2 };
  private vetPos = { x: CX + 5, z: CZ - 2 };
  private medPos = { x: CX + 8.6, z: CZ + 2.5 };
  private mode: Mode = 'none';
  private modeT = 0;
  private step = 0;
  private pick = 0;
  private hold = 0;
  private seq: number[] = [];
  private done = 0;
  private kitCdUntil = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).clinic = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfeef2;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(8,28,34,.95);border:1px solid #2ec8c0;border-radius:10px;padding:12px 16px;color:#d8f6f8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(46,200,192,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7de8e2;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #2ec8c0;border-radius:8px;overflow:hidden;background:rgba(16,60,66,.9)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, patients: this.pSpot.length + this.aSpot.length, treating: this.mode !== 'none', mode: this.mode, step: this.step, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min(100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'clinic-root'; this.game.gfx.scene.add(root);
    const r = new Room('Clinic', this.game.world, root, 0xd8ecff);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? TILE : TILE2, 0, 0, 4);
    // walls: north with door gap, south, east, west, central divider with opening
    k.box(this.X(-6.1), FY, this.Z(-HD), 7.8, H, 0.15, WALL); k.box(this.X(6.1), FY, this.Z(-HD), 7.8, H, 0.15, WALL_E);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.4, H - 2.7, 0.15, WALL); r.solid(CX, FY + 2.7, this.Z(-HD), 1.2, (H - 2.7) / 2, 0.08);
    r.solid(this.X(-6.1), FY, this.Z(-HD), 3.9, H / 2, 0.08); r.solid(this.X(6.1), FY, this.Z(-HD), 3.9, H / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(0), FY, this.Z(-3.75), 0.15, H, 4.5, WALL_E); k.box(this.X(0), FY, this.Z(3.75), 0.15, H, 4.5, WALL_E);
    k.box(this.X(0), FY + 2.4, CZ, 0.15, H - 2.4, 3.0, WALL_E);
    r.solid(this.X(0), FY, this.Z(-3.75), 0.08, H / 2, 2.25); r.solid(this.X(0), FY, this.Z(3.75), 0.08, H / 2, 2.25);
    r.solid(this.X(0), FY + 2.4, CZ, 0.08, (H - 2.4) / 2, 1.5);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xbfe8f2, 'clinic-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f8f8, true);
    for (const u of [-6, 6]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.6, TEAL_D, 4.5);
    this.buildDental(k, r);
    this.buildVet(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.7, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-5), y: FY, z: this.Z(-0.8), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, STEEL_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL, 0, 1.2); }
    roomShell(r, ex, 0xdfe8ec, false, 3);
    ex.flush(r.ext, 'clinic-shell', sharedDressMaterial(), 420, true);
    // At rest the exterior is one front only: this DENTAL sign above the door
    // plus the 2.5 m ring below; everything else (chairs, lamps, people) is inside.
    const signTex = canvasTex(420, 96, (g) => {
      g.fillStyle = '#0a2a30'; g.fillRect(0, 0, 420, 96);
      g.font = 'bold 56px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#4ef0e6'; g.shadowBlur = 16; g.fillStyle = '#c8fbff'; g.fillText('DENTAL', 210, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 1.03), this.signMat);
    sign.position.set(CX, FY + H + 0.65, this.Z(-HD) - 0.12); sign.name = 'clinic-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x2ec8c0, owner: r.ext });
  }

  private buildDental(k: DressKit, r: Room) {
    // two instanced dental chairs (west half, facing +z)
    const chairGeo = mergeGeo([
      new THREE.CylinderGeometry(0.3, 0.34, 0.9, 8).translate(0, 0.45, 0),
      new THREE.BoxGeometry(0.72, 0.16, 0.72).translate(0, 0.98, 0),
      new THREE.BoxGeometry(0.72, 0.95, 0.13).translate(0, 1.5, -0.32),
      new THREE.BoxGeometry(0.36, 0.26, 0.12).translate(0, 2.05, -0.32),
    ]);
    const chairs = new THREE.InstancedMesh(chairGeo, mats.std({ roughness: 0.55, metalness: 0.25 }), 2);
    [-5, -8.2].forEach((u, i) => {
      this.dummy.position.set(this.X(u), FY, this.Z(-2)); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); chairs.setMatrixAt(i, this.dummy.matrix);
      chairs.setColorAt(i, this.col.setHex(i ? WHITE : SKY));
      r.solid(this.X(u), FY, this.Z(-2), 0.4, 0.5, 0.4);
      k.box(this.X(u) + 0.8, FY, this.Z(-2), 0.5, 1.05, 0.5, STEEL_D); // dental unit + handpiece
      k.lump(this.X(u) + 0.8, FY + 1.12, this.Z(-2), 0.07, 0.07, 0.07, GOLD, 0, 0.8);
    });
    chairs.name = 'clinic-chairs'; chairs.instanceMatrix.needsUpdate = true;
    if (chairs.instanceColor) chairs.instanceColor.needsUpdate = true;
    r.group.add(chairs);
    r.seat(this.X(-5), FY, this.Z(-1.2), Math.PI); r.seat(this.X(-8.2), FY, this.Z(-1.2), Math.PI);
    // drill cabinet + sterilising tray on the west wall
    k.box(this.X(-9.4), FY, this.Z(-3.6), 0.7, 1.9, 2.2, TEAL_D);
    for (let i = 0; i < 3; i++) { k.box(this.X(-9.38), FY + 0.35 + i * 0.55, this.Z(-3.6), 0.05, 0.4, 1.9, STEEL, 0, 0.5); k.lump(this.X(-9.38), FY + 0.62 + i * 0.55, this.Z(-3.9), 0.05, 0.05, 0.05, GOLD, 0, 1.0); }
    r.solid(this.X(-9.4), FY, this.Z(-3.6), 0.35, 0.95, 1.1);
    k.box(this.X(-7.2), FY, this.Z(-4.8), 1.8, 0.85, 0.7, STEEL_D);
    k.box(this.X(-7.2), FY + 0.85, this.Z(-4.8), 1.7, 0.04, 0.6, STEEL);
    for (let i = 0; i < 4; i++) k.lump(this.X(-7.85 + i * 0.43), FY + 0.95, this.Z(-4.8), 0.05, 0.05, 0.05, TEAL, 0, 0.7);
    r.solid(this.X(-7.2), FY, this.Z(-4.8), 0.9, 0.42, 0.35);
    // X-ray lightbox on the north wall
    this.xrayMat = mats.unique({ color: 0x10242c, emissive: 0x9ad4e8, emissiveIntensity: 0.9, roughness: 0.4 });
    const xray = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.2), this.xrayMat);
    xray.position.set(this.X(-3), FY + 2.0, this.Z(-HD) + 0.1); xray.name = 'clinic-xray'; r.group.add(xray);
    k.box(this.X(-3), FY + 1.85, this.Z(-HD) + 0.06, 1.7, 0.06, 0.06, STEEL_D);
    r.look(this.X(-3), FY, this.Z(-4.4), 0);
  }

  private buildVet(k: DressKit, r: Room) {
    // two instanced examination tables (east half, facing +z)
    const tableGeo = mergeGeo([
      new THREE.BoxGeometry(1.9, 0.12, 0.75).translate(0, 1.02, 0),
      new THREE.BoxGeometry(0.4, 0.22, 0.6).translate(0.65, 1.18, 0),
      new THREE.BoxGeometry(0.09, 1.0, 0.09).translate(-0.85, 0.5, -0.3),
      new THREE.BoxGeometry(0.09, 1.0, 0.09).translate(0.85, 0.5, -0.3),
      new THREE.BoxGeometry(0.09, 1.0, 0.09).translate(-0.85, 0.5, 0.3),
      new THREE.BoxGeometry(0.09, 1.0, 0.09).translate(0.85, 0.5, 0.3),
    ]);
    const tables = new THREE.InstancedMesh(tableGeo, mats.std({ roughness: 0.5, metalness: 0.3 }), 2);
    [5, 8.2].forEach((u, i) => {
      this.dummy.position.set(this.X(u), FY, this.Z(-2)); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); tables.setMatrixAt(i, this.dummy.matrix);
      tables.setColorAt(i, this.col.setHex(i ? 0xbfe0e8 : WHITE));
      r.solid(this.X(u), FY, this.Z(-2), 0.95, 0.55, 0.4);
    });
    tables.name = 'clinic-tables'; tables.instanceMatrix.needsUpdate = true;
    if (tables.instanceColor) tables.instanceColor.needsUpdate = true;
    r.group.add(tables);
    r.seat(this.X(5), FY, this.Z(-1.2), Math.PI); r.seat(this.X(8.2), FY, this.Z(-1.2), Math.PI);
    // cage bank: 4 cages on the south wall
    for (let i = 0; i < 4; i++) {
      const x = this.X(2.2 + i * 2.2), z = this.Z(HD - 0.6);
      k.box(x, FY, z, 1.8, 1.1, 1.0, STEEL_D);
      k.box(x, FY + 1.1, z, 1.85, 0.06, 1.05, STEEL);
      for (let b = -3; b <= 3; b++) k.box(x + b * 0.24, FY + 0.15, z + 0.52, 0.035, 0.85, 0.035, STEEL, 0, 0.4);
      r.solid(x, FY, z, 0.9, 0.55, 0.5);
    }
    r.look(this.X(5.5), FY, this.Z(4.2), Math.PI);
    // medicine cabinet on the east wall + waiting bench
    k.box(this.X(HW - 0.35), FY, this.Z(2.5), 0.6, 1.6, 1.6, TEAL_D);
    k.box(this.X(HW - 0.08), FY + 0.4, this.Z(2.5), 0.04, 1.1, 1.3, SKY, 0, 0.9);
    k.lump(this.X(HW - 0.12), FY + 0.6, this.Z(2.2), 0.06, 0.06, 0.06, 0xc02838, 0, 1.0);
    k.lump(this.X(HW - 0.12), FY + 0.6, this.Z(2.8), 0.06, 0.06, 0.06, 0x3a8a3a, 0, 1.0);
    r.solid(this.X(HW - 0.35), FY, this.Z(2.5), 0.3, 0.8, 0.8);
    r.lamp(this.X(HW - 0.5), FY + 1.9, this.Z(2.5), 3.0);
    k.box(this.X(5.5), FY, this.Z(4.3), 3.4, 0.5, 0.6, WOOD);
    k.box(this.X(5.5), FY + 0.5, this.Z(4.3), 3.5, 0.06, 0.65, 0xc8a06a);
    for (const dx of [-1.5, 1.5]) k.box(this.X(5.5 + dx), FY, this.Z(4.3), 0.08, 0.5, 0.08, STEEL_D);
    r.solid(this.X(5.5), FY, this.Z(4.3), 1.7, 0.25, 0.3);
    r.seat(this.X(4.6), FY, this.Z(3.7), Math.PI); r.seat(this.X(6.4), FY, this.Z(3.7), Math.PI);
    // perch for the parrot
    k.box(this.X(8.6), FY, this.Z(-4.4), 0.08, 1.0, 0.08, WOOD);
    k.box(this.X(8.6), FY + 1.0, this.Z(-4.4), 0.5, 0.06, 0.5, WOOD);
    r.solid(this.X(8.6), FY, this.Z(-4.4), 0.05, 0.5, 0.05);
  }

  private buildPeople(r: Room) {
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const spots: [number, number, number, boolean][] = [
      [-5.75, -1.65, Math.PI / 2, true], [4.6, -2.7, 0, true], // dentist beside the first chair, vet at the table
      [-5.0, -1.71, 0, false], [-8.2, -1.71, 0, false], // dental patients in the chairs (seat 1.06 m high)
      [4.6, 4.03, Math.PI, false], [6.4, 4.03, Math.PI, false], // waiting on the bench
      [2.2, 0.5, -0.6, false], // reading patient
    ];
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]),
      mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'clinic-people';
    const cols = [WHITE, TEAL, 0x4a6a8a, 0xc02838, 0x8a5a3a, 0x3a8a5a, 0xb85a2a];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3, staff: s[3] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (i < 2 ? 'work' : i < 6 ? (i === 4 ? 'sitTalk' : 'sit') : 'stand'), look: (i) => (i < 2 ? { bag: null, top: i ? TEAL : WHITE, coat: false, jacket: null, tie: null } : { bag: null }) });
    // animal patients: 3 dogs, 1 cat, 1 parrot (one instanced mesh, scale differs)
    const dogGeo = mergeGeo([
      new THREE.BoxGeometry(0.55, 0.26, 0.26).translate(0, 0.26, 0),
      new THREE.SphereGeometry(0.15, 8, 6).translate(0.34, 0.44, 0),
      new THREE.BoxGeometry(0.22, 0.06, 0.06).translate(-0.36, 0.38, 0),
    ]);
    const aMesh = new THREE.InstancedMesh(dogGeo, mats.std({ roughness: 0.8 }), 5);
    const aDefs: [number, number, number, number, number, number][] = [
      [2.2, HD - 0.6, 0.3, 1, 1, 0x8a5a34], [4.4, HD - 0.6, -0.4, 1, 1, 0xe8e0cc],
      [6.6, HD - 0.6, 0.9, 1, 1, 0x2a2a2e], [8.8, HD - 0.6, -0.2, 0.7, 0.7, 0xd8882a],
      [8.6, -4.4, 0.5, 0.55, 1.05, 0x28a838], // parrot on its perch
    ];
    aDefs.forEach((d, i) => {
      this.aSpot.push({ x: this.X(d[0]), z: this.Z(d[1]), yaw: d[2], phase: i * 1.7, y: d[3] > 0.8 ? 0.02 : 0.02, s: d[3] });
      aMesh.setColorAt(i, this.col.setHex(d[5]));
    });
    aMesh.name = 'clinic-animals'; r.group.add(aMesh); this.animals = aMesh;
  }

  private tickRoom(t: number, dt: number) {
    if (this.xrayMat) this.xrayMat.emissiveIntensity = this.open() ? 0.7 + Math.sin(t * 1.4) * 0.25 : 0.08;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near) { if (this.people) this.people.visible = false; if (this.animals) this.animals.visible = false; return; }
    if (this.people) {
      this.people.visible = true;
      for (let i = 0; i < this.pSpot.length; i++) {
        const s = this.pSpot[i];
        const bob = i === 2 || i === 3 ? 0.54 : i === 4 || i === 5 ? 0.04 : 0;
        this.dummy.position.set(s.x, FY + bob, s.z);
        this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.5 + s.phase) * (i > 1 && i < 6 ? 0.03 : 0.12), 0);
        this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
        this.people.setMatrixAt(i, this.dummy.matrix);
      }
      this.people.instanceMatrix.needsUpdate = true;
    }
    if (this.animals) {
      this.animals.visible = true;
      for (let i = 0; i < this.aSpot.length; i++) {
        const s = this.aSpot[i];
        const perch = i === 4;
        this.dummy.position.set(s.x, FY + (perch ? 1.06 : 0) + Math.abs(Math.sin(t * 3 + s.phase)) * 0.04, s.z);
        this.dummy.rotation.set(0, s.yaw + Math.sin(t * 1.2 + s.phase) * 0.3, Math.sin(t * 4 + s.phase) * 0.06);
        this.dummy.scale.setScalar(perch ? 0.55 : s.s); this.dummy.updateMatrix();
        this.animals.setMatrixAt(i, this.dummy.matrix);
      }
      this.animals.instanceMatrix.needsUpdate = true;
    }
    void dt;
  }

  private show(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hold = 0; this.step = 0; }
  private startDental() {
    this.mode = 'dental'; this.modeT = 300; this.step = 0; this.pick = 0; this.hold = 0;
    this.seq = Array.from({ length: 6 }, () => Math.floor(Math.random() * 3));
    this.game.bus.emit('toast', { big: 'FILLING SHIFT', small: '6 patients in order - A/D pick tool, hold E 2 s. Wrong tool resets the hold.' });
    this.show('FILLING SHIFT', this.modeText());
  }
  private startVet() {
    this.mode = 'vet'; this.modeT = 60; this.step = 0; this.pick = 0; this.hold = 0;
    this.seq = Array.from({ length: 3 }, () => Math.floor(Math.random() * 3));
    this.game.bus.emit('toast', { big: 'VET CHECK', small: '3 treatments in order - A/D pick, hold E 2 s each.' });
    this.show('VET CHECK', this.modeText());
  }
  private modeText() {
    if (this.mode === 'dental') {
      const want = TOOLS[this.seq[Math.min(this.step, 5)]];
      return `Patient ${this.step + 1}/6 needs ${want.toUpperCase()}. A/D: ${TOOLS[this.pick].toUpperCase()} - hold E for 2 s (${Math.ceil(this.modeT)} s left).`;
    }
    const want = TREATS[this.seq[Math.min(this.step, 2)]];
    return `Treatment ${this.step + 1}/3: ${want.toUpperCase()}. A/D: ${TREATS[this.pick].toUpperCase()} - hold E for 2 s (${Math.ceil(this.modeT)} s left).`;
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    const n = this.mode === 'dental' ? 6 : 3;
    const names = this.mode === 'dental' ? TOOLS : TREATS;
    this.modeT -= dt;
    if (inp.pressed('KeyA')) this.pick = (this.pick + names.length - 1) % names.length;
    if (inp.pressed('KeyD')) this.pick = (this.pick + 1) % names.length;
    if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.step}/${n} done - no pay` }); this.endMode(); return; }
    const anchor = this.mode === 'dental' ? this.dentalPos : this.vetPos;
    if (this.dist(anchor.x, anchor.z) > 3.0) { this.game.bus.emit('toast', { big: 'SHIFT', small: 'Stay at the station!' }); this.endMode(); return; }
    const want = this.seq[this.step];
    if (inp.down('KeyE') && this.pick === want) {
      this.hold += dt;
      if (this.hold >= 2) {
        this.hold = 0; this.step++;
        if (this.step >= n) {
          const amt = this.mode === 'dental' ? 150 + Math.floor(Math.random() * 151) : 50 + Math.floor(Math.random() * 101);
          this.pay(amt, this.mode === 'dental' ? 'filling shift' : 'vet check');
          this.game.bus.emit('toast', { big: this.mode === 'dental' ? 'FILLING SHIFT DONE' : 'VET CHECK DONE', small: `${n}/${n} treated - ${amt} dollars` });
          this.endMode(); return;
        }
        this.pick = 0;
      }
    } else {
      if (inp.down('KeyE') && this.pick !== want && this.hold > 0) {
        this.hold = 0;
        this.game.bus.emit('toast', { big: 'WRONG ' + (this.mode === 'dental' ? 'TOOL' : 'TREATMENT'), small: `Needs ${names[want]}, not ${names[this.pick]} - hold reset` });
      }
      this.hold = Math.max(0, this.hold - dt * 2);
    }
    this.show(this.mode === 'dental' ? 'FILLING SHIFT' : 'VET CHECK', this.modeText());
    this.pFill.style.width = `${Math.min(100, this.hold / 2 * 100)}%`;
  }

  update(dt: number) {
    this.visible = this.room.group.visible;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#2ec8c0' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (this.game.player.vehicle || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER DENTAL + VET - CLOSED (08:00-20:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearD = this.dist(this.dentalPos.x, this.dentalPos.z) < 2.6;
    const nearV = this.dist(this.vetPos.x, this.vetPos.z) < 2.6;
    const nearM = this.dist(this.medPos.x, this.medPos.z) < 2.4;
    if (nearD) {
      this.hint.textContent = 'E - Filling shift (6 patients, 150-300 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startDental();
    } else if (nearV) {
      this.hint.textContent = 'E - Vet check (3 treatments, 50-150 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startVet();
    } else if (nearM) {
      this.hint.textContent = this.game.time < this.kitCdUntil ? 'FIRST-AID KIT - the cabinet is restocking' : 'E - First-aid kit, 10 dollars (+15 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.kitCdUntil) {
        if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'FIRST-AID KIT', small: 'A first-aid kit is 10 dollars' });
        else { this.pay(-10, 'first-aid kit'); this.heal(15); this.kitCdUntil = this.game.time + 30; this.game.bus.emit('toast', { big: 'FIRST-AID KIT', small: 'Clean bandages, antiseptic, done. +15 HP' }); }
      }
    } else this.hint.style.opacity = '0';
    void dt;
  }
}

function mergeGeo(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  const c = new THREE.Color(0xffffff);
  for (const g of parts) {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.r, c.g, c.b); }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}
