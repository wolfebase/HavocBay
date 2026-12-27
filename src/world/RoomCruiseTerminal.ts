/**
 * S258 - The Cruise Terminal: a 26 x 14 m walk-in terminal at
 * (-604, -470) on the west quay of the docks, south door at (-604, -463) facing +z. Four check-in
 * desks, a baggage carousel with 10 instanced suitcases, a duty-free counter, a
 * canvas departure board (sailings every 30 real minutes) and a gangway to a
 * 90 m cruise ship afloat alongside the quay at (-653.6, -468). One clerk, 2 porters and 10
 * passengers queue, sit and walk to the gangway.
 * DO: E at the carousel for a 5-minute porter shift (A/D pick gangway A-D, hold
 * E for 1 s to load; wrong gangway resets the case) paying 180-350 dollars;
 * hold E for 4 s at a desk for a 15-dollar boarding pass (+10 HP, 10-minute
 * flag, ship blip, walk the gangway and press E to embark); E at duty-free for
 * a 10-dollar souvenir (+10 HP). Open 06:00-23:00. Fully procedural.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -604, CZ = -470; // west quay of the docks: ground 0, the edge is at x -645
const X0 = CX - 13, X1 = CX + 13, Z0 = CZ - 7, Z1 = CZ + 7;
const W = 26, D = 14, FY = 0.18, H = 4.6;
const QUAY_X = -645, SHIP_X = QUAY_X - 8.6, SHIP_Z = -468, GANG_Z = -459; // hull 15 m wide, 1.1 m off the quay, bow to the north
const NAVY = 0x173a6e, TEAL = 0x1a9a9a, GOLD = 0xd9a83a, CREAM = 0xf0ece2, WOOD = 0x8a5f36, DARK = 0x2a3038, WHITE = 0xeef2f5;
const DESKS = [-9, -3, 3, 9].map((u) => ({ x: CX + u, z: Z0 + 1.6 }));
const CAROUSEL = { x: CX - 9.5, z: CZ + 0.5 };
const DUTY = { x: CX + 10.6, z: CZ };
const GANGWAYS = ['A', 'B', 'C', 'D'];
const DESTS = ['PELICAN KEY', 'SANDPIPER BAY', 'KRAKEN SHORES', 'ORCHID ISLE', 'TIDEWATER', 'BRINE POINT', 'FORT ESPERANZA', 'LARKIN FALLS'];
const SHIFT_LEN = 300;

interface Person { m: CharacterModel; route: { x: number; z: number }[]; idx: number; speed: number }

export class RoomCruiseTerminal implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private boardTex!: THREE.CanvasTexture;
  private boardCtx!: CanvasRenderingContext2D;
  private boardKey = -1;
  private visible = false;
  private people: Person[] = [];
  private ship = new THREE.Group();
  private hull: RAPIER.Collider | null = null;
  private shipHere = true;
  private cases!: THREE.InstancedMesh;
  private casePhase = 0;
  private caseCols: THREE.Color[] = [];
  private portering = false;
  private shiftLeft = 0;
  private caseDone = 0;
  private selGate = 0;
  private holdT = 0;
  private checkHold = 0;
  private passUntil = 0;
  private dutyCd = 0;
  private embarked = 0;
  private elapsed = 0;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).cruiseTerminal = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(8,20,38,.92);border:1px solid #1a9a9a;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(26,154,154,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1a9a9a,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#06121e;border:1px solid #1a9a9a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildShip();
    this.buildPeople();
  }

  debug() {
    return { active: this.open() || this.portering, visible: this.visible, passengers: this.people.length,
      portering: this.portering, cases: this.caseDone, embarked: this.embarked, pass: this.passUntil > this.elapsed };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private person(female: boolean, x: number, z: number, yaw: number, staff = false): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(staff ? 'worker' : 'casual', female, () => 0.11 + this.people.length * 0.17));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'cruise-terminal-root'; this.game.gfx.scene.add(root);
    const r = new Room('Cruiseterminal', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    k.box(CX, FY, CZ, W, 0.04, D, 0xd8d4c8);
    for (let x = X0 + 4; x < X1; x += 4) k.boxC(x, FY + 0.05, CZ, 0.04, 0.005, D, 0xb8b4a8);
    k.box(X0, FY, CZ - 3.4, 0.15, H, 4.8, 0xe8e6e0); r.solid(X0, FY, CZ - 3.4, 0.08, H / 2, 2.4);
    k.box(X0, FY, CZ + 3.4, 0.15, H, 4.8, 0xe8e6e0); r.solid(X0, FY, CZ + 3.4, 0.08, H / 2, 2.4);
    k.box(X1, FY, CZ - 3.4, 0.15, H, 4.8, 0xdfe4e8); r.solid(X1, FY, CZ - 3.4, 0.08, H / 2, 2.4);
    k.box(X1, FY, CZ + 3.4, 0.15, H, 4.8, 0xdfe4e8); r.solid(X1, FY, CZ + 3.4, 0.08, H / 2, 2.4);
    k.box(CX, FY, Z0, W, H, 0.15, 0xe8e6e0); r.solid(CX, FY, Z0, W / 2, H / 2, 0.08);
    // south wall with a 2.6 m door gap at CX
    for (const s of [-1, 1]) {
      k.box(CX + s * 6.3, FY, Z1, 6.4, H, 0.15, 0xd8dde2); r.solid(CX + s * 6.3, FY, Z1, 3.2, H / 2, 0.08);
    }
    k.box(CX, FY + 2.7, Z1, 2.6, H - 2.7, 0.15, 0xd8dde2); r.solid(CX, FY + 2.7, Z1, 1.3, (H - 2.7) / 2, 0.08);
    r.ceiling(X0, Z0, X1, Z1, FY + H, 0xf4f2ee);
    for (const u of [-9, -3, 3, 9]) for (const v of [-4, 4]) r.panel(CX + u, FY + H, CZ + v, 1.6, 0.8, 4.4);
    for (const d of DESKS) {
      k.box(d.x, FY, d.z, 3.2, 1.05, 0.9, NAVY);
      k.box(d.x, FY + 1.05, d.z, 3.4, 0.06, 1.0, GOLD, 0, 0.8);
      k.lump(d.x - 0.9, FY + 1.2, d.z, 0.2, 0.12, 0.14, 0x7fe8ff, 0, 1.6);
      k.lump(d.x + 0.9, FY + 1.2, d.z, 0.2, 0.12, 0.14, 0xffd23f, 0, 1.4);
      r.solid(d.x, FY, d.z, 1.6, 0.55, 0.5);
      r.look(d.x, FY, d.z + 1.6, Math.PI);
    }
    // baggage carousel along the west wall
    k.box(CAROUSEL.x, FY, CAROUSEL.z, 1.5, 0.7, 9, 0x39434e);
    k.box(CAROUSEL.x, FY + 0.7, CAROUSEL.z, 1.6, 0.08, 9.1, 0x9aa4ac, 0, 0.5);
    for (let i = 0; i < 9; i++) k.boxC(CAROUSEL.x, FY + 0.82, CAROUSEL.z - 4 + i, 1.4, 0.02, 0.12, 0x6a7076);
    r.solid(CAROUSEL.x, FY, CAROUSEL.z, 0.8, 0.4, 4.5);
    this.cases = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.46, 0.36), mats.std({ roughness: 0.55 }), 10);
    this.cases.name = 'cruise-cases';
    const cols = [0x8a5f36, 0x3a6ad8, 0xd84a3a, 0x3aa86a, 0x9a5ad8, 0xd9a83a, 0x22262e, 0xe8e0d0, 0x2a7a8a, 0xc86a2a];
    for (let i = 0; i < 10; i++) { this.caseCols.push(new THREE.Color(cols[i])); this.cases.setColorAt(i, this.caseCols[i]); }
    if (this.cases.instanceColor) this.cases.instanceColor.needsUpdate = true;
    r.group.add(this.cases);
    // seats in the middle, facing the desks
    for (let row = 0; row < 3; row++) for (let s = 0; s < 4; s++) {
      const x = CX - 5 + s * 2.2, z = CZ - 1.5 + row * 1.7;
      k.box(x, FY, z, 0.85, 0.45, 0.7, s % 2 ? NAVY : TEAL);
      k.box(x, FY + 0.45, z - 0.42, 0.85, 0.9, 0.12, s % 2 ? NAVY : TEAL);
      r.solid(x, FY, z, 0.45, 0.5, 0.4);
      if (row === 0) r.seat(x, FY, z + 0.5, Math.PI);
    }
    // duty-free counter on the east wall
    k.box(DUTY.x, FY, DUTY.z, 1.8, 1.05, 6.5, WOOD);
    k.box(DUTY.x, FY + 1.05, DUTY.z, 2.0, 0.07, 6.7, GOLD, 0, 0.8);
    for (let i = 0; i < 8; i++) k.lump(DUTY.x - 0.2, FY + 1.25, DUTY.z - 3 + i * 0.85, 0.09, 0.22, 0.09, i % 3 ? 0x3aa86a : 0xd84a3a, 0, 1.2);
    r.solid(DUTY.x, FY, DUTY.z, 0.95, 0.55, 3.3);
    r.look(DUTY.x - 1.5, FY, DUTY.z, -Math.PI / 2);
    // departure board on the north wall
    const bc = document.createElement('canvas'); bc.width = 1024; bc.height = 256;
    this.boardCtx = bc.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(bc); this.boardTex.colorSpace = THREE.SRGBColorSpace; this.boardTex.anisotropy = 8;
    this.drawBoard();
    const boardMat = mats.unique({ map: this.boardTex, emissive: 0xffffff, emissiveIntensity: 1.0 }); boardMat.emissiveMap = this.boardTex;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.25), boardMat);
    board.position.set(CX, FY + 3.4, Z0 + 0.12); board.name = 'cruise-board'; r.group.add(board);
    r.door('swing', CX, FY, Z1, 0, 1, 2.6, 2.7, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X0, FY, Z0), new THREE.Vector3(X1, FY + H, Z1),
      { x: DESKS[0].x, y: FY, z: DESKS[0].z + 1.6, yaw: Math.PI }, { x: CX, z: Z1, nx: 0, nz: 1, dist: 32 });
    r.impostor(glowPanel(CX, FY + 1.2, Z1 + 0.1, 2.6, 2.4, 0.1, 0xc8ecff, 'cruise-impostor'));
    const ex = new DressKit(256);
    ex.box(CX - 6.3, FY + 4.3, Z1, 6.4, 0.4, 0.2, NAVY); ex.box(CX + 6.3, FY + 4.3, Z1, 6.4, 0.4, 0.2, NAVY);
    ex.box(CX, FY + H, CZ, W + 0.4, 0.2, D + 0.4, NAVY);
    roomShell(r, ex, 0xe4e8ea, true, 4);
    ex.flush(r.ext, 'cruise-ext', sharedDressMaterial(), 420, false);
    const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
    const g = c.getContext('2d')!;
    g.fillStyle = '#0e2c4a'; g.fillRect(0, 0, 1024, 128);
    g.font = 'bold 58px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = '#7fe8ff'; g.shadowBlur = 18; g.fillStyle = '#eaf8ff';
    g.fillText('HAVOC BAY CRUISE TERMINAL', 512, 66);
    const signTex = new THREE.CanvasTexture(c); signTex.colorSpace = THREE.SRGBColorSpace; signTex.anisotropy = 8;
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.63), this.signMat);
    sign.position.set(CX, FY + 4.3, Z1 + 0.15); sign.name = 'cruise-sign'; r.ext.add(sign);
  }

  private buildShip() {
    const wl = this.game.city?.waterLevel?.(SHIP_X, SHIP_Z) ?? -0.6;
    const k = new DressKit(256);
    const hullY = wl + 1.2;
    // u = along the ship (z), v = across (x)
    const b = (u: number, y: number, v: number, len: number, h: number, wide: number, color: number, glow = 0) => k.box(SHIP_X + v, y, SHIP_Z + u, wide, h, len, color, 0, glow);
    b(0, hullY - 3.4, 0, 90, 6.7, 15, NAVY); // 2.2 m of it under water
    b(-46.5, hullY - 1.4, 0, 5, 4.7, 9, NAVY); b(-49.5, hullY + 0.6, 0, 3, 2.7, 4, NAVY); // bow
    b(0, hullY + 3.2, 0, 88, 2.2, 14, WHITE);
    b(0, hullY + 5.6, 0, 84, 2.2, 13, WHITE);
    b(0, hullY + 8, 0, 78, 2.2, 12, 0xd8dde2);
    b(-30, hullY + 10.2, 0, 8, 2.4, 9, NAVY);
    b(28, hullY + 10.2, 0, 8, 2.4, 9, NAVY);
    b(6, hullY + 10.2, 0, 5, 4.6, 4.5, 0xb03a2e);
    b(6, hullY + 14.8, 0, 5.4, 0.6, 5, DARK);
    for (let i = 0; i < 9; i++) for (const s of [-1, 1]) b(-36 + i * 9, hullY + 3.9, s * 7.05, 3.4, 1.1, 0.2, 0xffe9a8, 1.4);
    for (let i = 0; i < 8; i++) for (const s of [-1, 1]) b(-32 + i * 9, hullY + 6.3, s * 6.55, 3.4, 1.1, 0.2, 0xffe9a8, 1.4);
    // solid hull (the 0.2 m of bob does not matter)
    this.hull = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(7.5, 5, 45).setTranslation(SHIP_X, hullY + 1.6, SHIP_Z).setFriction(0.6));
    k.flush(this.ship, 'cruise-ship', sharedDressMaterial(), 1100, true);
    // gangway: stands on the quay (not on the ship, so it does not bob). Ramp up to a landing at the hull door.
    const q = new DressKit(256), top = hullY + 1.6, x0 = QUAY_X + 13, x1 = QUAY_X + 2.6, run = x0 - x1, a = Math.atan2(top, run), len = Math.hypot(top, run), mx = (x0 + x1) / 2;
    q.boxC(mx, top / 2 - 0.08, GANG_Z, len, 0.16, 2.4, 0x6a7076, 0, 0, -a);
    q.box(QUAY_X + 0.75, top - 0.16, GANG_Z, 3.7, 0.16, 2.4, 0x6a7076);
    for (const s of [-1, 1]) {
      const z = GANG_Z + s * 1.15;
      q.boxC(mx, top / 2 + 0.95, z, len, 0.07, 0.07, WHITE, 0, 0, -a); q.box(QUAY_X + 0.75, top + 0.95, z, 3.7, 0.07, 0.07, WHITE);
      for (let i = 0; i <= 5; i++) q.box(x0 - (run * i) / 5, (top * i) / 5, z, 0.07, 0.98, 0.07, WHITE);
      q.box(x1 - 0.4, 0, GANG_Z + s, 0.2, top - 0.1, 0.2, DARK);
    }
    q.box(QUAY_X - 1.02, top, GANG_Z, 0.12, 2.2, 2, GOLD, 0, 0.5); // hull door
    q.box((CX + x0) / 2, 0, GANG_Z, CX - x0 + 3, 0.05, 3, TEAL); q.box(CX, 0, (Z1 + 3 + GANG_Z) / 2, 3, 0.05, Math.abs(GANG_Z - Z1 - 3) + 1, TEAL); // painted way from the door
    // the way from the ring road: a teal line along the lane without containers (Docks.ts, clearOfTerminal), and a gantry with the name
    for (let x = CX + 6; x < -510; x += 6) q.box(x, 0, -446, 4, 0.05, 1.2, TEAL); q.box(CX, 0, -452, 3, 0.05, 12, TEAL);
    props.add(this.room.parent, 'gantry', { x: -514, y: 0, z: -446, rotY: Math.PI / 2, text: 'CRUISE TERMINAL', color: TEAL });
    q.flush(this.room.parent, 'cruise-gangway', sharedDressMaterial(), 500, true);
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, 0.08, 1.2).setTranslation(mx, top / 2 - 0.08, GANG_Z).setRotation({ x: 0, y: 0, z: Math.sin(-a / 2), w: Math.cos(-a / 2) }).setFriction(0.9));
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.85, 0.08, 1.2).setTranslation(QUAY_X + 0.75, top - 0.08, GANG_Z).setFriction(0.9));
    this.ship.name = 'cruise-ship';
    this.game.gfx.scene.add(this.ship);
  }

  private drawBoard() {
    const slot = Math.floor(this.elapsed / 1800);
    if (slot === this.boardKey) return;
    this.boardKey = slot;
    const g = this.boardCtx, tod = this.game.gfx.timeOfDay;
    g.fillStyle = '#06121e'; g.fillRect(0, 0, 1024, 256);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillStyle = '#7fe8ff'; g.fillText('SAILINGS', 28, 36);
    g.fillStyle = '#d9a83a'; g.fillText(`BERTH ${1 + (slot % 4)}`, 820, 36);
    g.fillStyle = '#9aa4ac'; g.fillText('DESTINATION', 28, 74); g.fillText('TIME', 620, 74); g.fillText('STATUS', 780, 74);
    for (let i = 0; i < 5; i++) {
      const hh = Math.floor(tod) + ((i * 7) % 5), mm = (i * 13) % 60;
      g.fillStyle = i % 2 ? '#eaf8ff' : '#c8ecff';
      g.fillText(DESTS[(slot * 3 + i * 5) % DESTS.length], 28, 122 + i * 28);
      g.fillText(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, 620, 122 + i * 28);
      g.fillStyle = i === 0 ? '#7fe87f' : '#9aa4ac';
      g.fillText(i === 0 ? 'BOARDING' : 'ON TIME', 780, 122 + i * 28);
    }
    this.boardTex.needsUpdate = true;
  }

  private buildPeople() {
    const clerk = this.person(true, DESKS[0].x, DESKS[0].z, 0, true);
    this.people.push({ m: clerk, route: [{ x: DESKS[0].x, z: DESKS[0].z }], idx: 0, speed: 0 });
    for (let i = 0; i < 2; i++) {
      const m = this.person(i === 1, CAROUSEL.x + 1.8, CAROUSEL.z - 2 + i * 4, Math.PI / 2, true);
      this.people.push({ m, route: [{ x: CAROUSEL.x + 1.8, z: CAROUSEL.z - 2 + i * 4 }], idx: 0, speed: 0 });
    }
    const loop = [{ x: CX - 7, z: CZ - 4.5 }, { x: CX + 7, z: CZ - 4.5 }, { x: CX + 7, z: CZ + 5 }, { x: CX - 7, z: CZ + 5 }];
    for (let i = 0; i < 6; i++) {
      const m = this.person(i % 2 === 1, loop[i % 4].x, loop[i % 4].z, 0);
      this.people.push({ m, route: loop, idx: i % 4, speed: 1.0 + i * 0.1 });
    }
    for (let i = 0; i < 4; i++) {
      const m = this.person(i % 2 === 0, CX - 5 + i * 2.2, CZ - 1.5, Math.PI);
      this.people.push({ m, route: [{ x: CX - 5 + i * 2.2, z: CZ - 1.5 }], idx: 0, speed: 0 });
    }
  }

  private syncCases() {
    for (let i = 0; i < 10; i++) {
      const cur = this.portering && i === this.caseDone;
      const z = this.portering ? CZ - 3.5 + i * 0.9 : CZ - 3.5 + ((this.casePhase + i * 0.9) % 8.8);
      this.dummy.position.set(CAROUSEL.x, FY + 0.96, z);
      this.dummy.scale.setScalar(cur ? 1.15 + Math.sin(this.elapsed * 6) * 0.06 : 1);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.cases.setMatrixAt(i, this.dummy.matrix);
      this.cases.setColorAt(i, cur ? new THREE.Color(GANGWAYS[this.selGate].charCodeAt(0) === 65 ? 0x7fe87f : 0x7fe8ff) : this.caseCols[i]);
    }
    this.cases.instanceMatrix.needsUpdate = true;
    if (this.cases.instanceColor) this.cases.instanceColor.needsUpdate = true;
  }

  private tickRoom(_t: number, dt: number) {
    const open = this.open();
    this.drawBoard();
    if (!this.portering) this.casePhase = (this.casePhase + dt * 0.7) % 8.8;
    this.syncCases();
    const near = this.dist(CX, CZ) < 600;
    for (const p of this.people) {
      p.m.object.visible = open;
      if (!open || !near) continue;
      if (p.route.length >= 2) {
        const target = p.route[p.idx];
        const dx = target.x - p.m.object.position.x, dz = target.z - p.m.object.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) p.idx = (p.idx + 1) % p.route.length;
        else {
          p.m.object.position.x += (dx / d) * p.speed * dt;
          p.m.object.position.z += (dz / d) * p.speed * dt;
          p.m.object.rotation.y = Math.atan2(dx, dz);
          p.m.play('walk', 0.1);
        }
      }
      p.m.update(dt);
    }
  }

  private startShift() {
    this.portering = true; this.shiftLeft = SHIFT_LEN; this.caseDone = 0; this.selGate = 0; this.holdT = 0;
    this.pTitle.textContent = 'PORTER SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'A/D pick a gangway - hold E for 1 s to load each case - 5 minutes' });
  }

  private finishShift(pay: boolean) {
    const was = this.portering;
    this.portering = false; this.panel.style.display = 'none';
    if (was && pay) {
      const amt = 180 + Math.round(Math.random() * 170);
      this.game.bus.emit('cash', { amount: amt, reason: 'porter shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 10 cases loaded - +${amt} dollars` });
    } else if (was) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The carousel stops - no pay' });
  }

  private targetGate(i: number) { return (i * 7 + 3) % 4; }

  update(dt: number) {
    this.elapsed += dt;
    this.visible = this.room.group.visible;
    const p = this.game.player.position;
    this.ship.position.y = Math.sin(this.elapsed * 0.5) * 0.18;
    const cd = (this.game as any).cruiseDay as { hasBerth: boolean; inPort: boolean } | undefined, away = !!cd?.hasBerth; // on Cruise Arrival Day the liner lies here
    if (this.ship.visible === away) this.ship.visible = !away;
    this.shipHere = !away || !!cd?.inPort;
    if (this.hull && this.hull.isEnabled() !== this.shipHere) this.hull.setEnabled(this.shipHere);
    if (this.signMat) this.signMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.5;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    if (this.passUntil > this.elapsed) this.game.frameBlips.push({ x: SHIP_X, z: SHIP_Z, color: '#7fe87f' });
    if (this.dutyCd > 0) this.dutyCd -= dt;
    if (this.portering) {
      this.shiftLeft -= dt;
      const near = this.dist(CAROUSEL.x + 1.8, CAROUSEL.z) < 3.2 && !this.game.player.vehicle;
      if (!near) this.holdT = 0;
      if (this.game.input.pressed('KeyA')) this.selGate = (this.selGate + 3) % 4;
      if (this.game.input.pressed('KeyD')) this.selGate = (this.selGate + 1) % 4;
      if (near && this.game.input.down('KeyE')) this.holdT += dt; else if (!this.game.input.down('KeyE')) this.holdT = 0;
      if (this.holdT >= 1) {
        this.holdT = 0;
        if (this.selGate === this.targetGate(this.caseDone)) {
          this.caseDone++;
          this.game.bus.emit('toast', { big: `CASE ${this.caseDone}/10`, small: `Loaded on gangway ${GANGWAYS[this.selGate]}` });
          if (this.caseDone >= 10) { this.finishShift(true); return; }
        } else this.game.bus.emit('toast', { big: 'WRONG GANGWAY!', small: `Case ${this.caseDone + 1} stays on the carousel` });
      }
      this.pBody.textContent = near
        ? `Case ${Math.min(this.caseDone + 1, 10)}/10 - gangway ${GANGWAYS[this.selGate]} of 4 (A/D) - hold E ${this.holdT.toFixed(1)}/1.0 s - ${Math.ceil(this.shiftLeft)} s left`
        : `BACK TO THE CAROUSEL - ${Math.ceil(this.shiftLeft)} s left`;
      this.pFill.style.width = `${Math.min(100, this.holdT * 100)}%`;
      if (this.shiftLeft <= 0) this.finishShift(false);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; this.checkHold = 0; return; }
    if (!this.open()) {
      this.hint.textContent = 'CRUISE TERMINAL - CLOSED (06:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      this.checkHold = 0;
      return;
    }
    const nearCarousel = this.dist(CAROUSEL.x + 1.8, CAROUSEL.z) < 3.2;
    const desk = DESKS.find((d) => this.dist(d.x, d.z + 1.6) < 2.8) ?? null;
    const nearDuty = this.dist(DUTY.x - 1.5, DUTY.z) < 2.6;
    const nearShip = this.shipHere && this.dist(QUAY_X + 1, GANG_Z) < 4;
    if (desk && this.game.input.down('KeyE')) {
      this.checkHold += dt;
      this.hint.textContent = `HOLD E ${this.checkHold.toFixed(1)}/4.0 s - BOARDING PASS - 15 dollars`;
      this.hint.style.opacity = '1';
      if (this.checkHold >= 4) {
        this.checkHold = 0;
        if (this.game.player.cash < 15) this.game.bus.emit('toast', { big: 'NEED 15 DOLLARS', small: 'The agent shakes their head' });
        else {
          this.game.bus.emit('cash', { amount: -15, reason: 'boarding pass' });
          this.game.player.health = Math.min(100, this.game.player.health + 10);
          this.passUntil = this.elapsed + 600;
          this.game.bus.emit('toast', { big: 'BOARDING PASS!', small: '+10 HP - walk the gangway, blip to the ship' });
        }
      }
    } else {
      this.checkHold = 0;
      this.hint.textContent = nearCarousel ? 'E - Porter shift - 5 min - 180-350 dollars'
        : desk ? 'Hold E 4 s - Boarding pass - 15 dollars - +10 HP'
        : nearDuty ? (this.dutyCd > 0 ? `Duty-free souvenir - ${Math.ceil(this.dutyCd)} s cooldown` : 'E - Duty-free souvenir - 10 dollars - +10 HP')
        : nearShip && this.passUntil > this.elapsed ? 'E - Embark the cruise ship' : '';
      this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    }
    if (!this.game.input.pressed('KeyE') || this.checkHold > 0 || desk) return;
    if (nearCarousel) this.startShift();
    else if (nearDuty && this.dutyCd <= 0) {
      if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'The till stays shut' });
      else {
        this.game.bus.emit('cash', { amount: -10, reason: 'cruise souvenir' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.dutyCd = 30;
        this.game.bus.emit('toast', { big: 'SOUVENIR!', small: 'A ship keyring - +10 HP' });
      }
    } else if (nearShip && this.passUntil > this.elapsed) {
      this.embarked++;
      this.passUntil = 0;
      this.game.player.health = Math.min(100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'EMBARKED!', small: 'Welcome aboard - enjoy the voyage' });
    }
  }
}
