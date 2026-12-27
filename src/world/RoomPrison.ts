/**
 * S110 — The Bayline Detention Block: a 24 x 14 m walk-in detention block at
 * block centre (-123, -205), north door at (-123, -213) facing -z. Room /
 * INTERIORS pattern (id 'prison'). Four barred cells with bunks along the west
 * wall, a day room, a laundry room, a kitchen pass, a guard desk by the door
 * and a locked maintenance hatch in the east wall. 2 guards + 6 inmates on
 * hour routines (cells at dawn, day room at midday, laundry in the afternoon).
 * DO: E at the guard desk for a 5 min orderly head-count shift (6 inmates in
 * order, hold E 2 s each, 150-300 dollars); E at a cell door for a 3-step
 * contraband search (A/D picks the hiding place, hold E 1 s in the green);
 * E at the maintenance hatch for a 90 s escape attempt (3 timing bars, pay
 * 250-500 dollars, wanted +1 star, 10 min lockout on failure). Open 08:00-18:00.
 * Procedural only — no downloaded assets. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = -205;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const CONC = 0xb8b4aa, CONC2 = 0xa8a49a, WALL = 0x9aa0a6, WALL_D = 0x767c84;
const STEEL = 0x8a929a, STEEL_D = 0x525a62, RUST = 0x8a4a30, WOOD = 0x7a5a38, WOOD_D = 0x543e24;
const GOLD = 0xd8a838, RED = 0xb03030, GREEN = 0x2f9a5a, CREAM = 0xe8e2d0, NAVY = 0x2a3a6b, ORANGE = 0xd07020;
const HIDES = ['MATTRESS', 'TOILET', 'VENT'];
const CELL_Z = [-4.6, -1.5, 1.6, 4.7]; // cell centres along the west wall

interface Person { model: CharacterModel; phase: number; role: 'guard' | 'inmate'; anchors: [number, number, number][]; }
interface Shift { order: number[]; idx: number; left: number; hold: number; }
interface Search { cell: number; step: number; pick: number; target: number; hold: number; phase: number; }
interface Escape { step: number; phase: number; left: number; }

export class RoomPrison implements System {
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
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private hatch!: THREE.Mesh;
  private hatchLightMat!: THREE.MeshStandardMaterial;
  private deskPos = { x: CX + 7.5, z: CZ - 5.2 };
  private hatchPos = { x: CX + HW - 0.4, z: CZ + 3.5 };
  private shift: Shift | null = null;
  private search: Search | null = null;
  private escape: Escape | null = null;
  private searchedToday = new Set<number>();
  private foundToday = new Set<number>();
  private escapeLockUntil = 0;
  private dayCount = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).prison = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(16,20,26,.93);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#fff2c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#d8a838,#2f9a5a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#241a0e;border:1px solid #d8a838;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      inmates: this.people.filter((p) => p.role === 'inmate').length,
      guards: this.people.filter((p) => p.role === 'guard').length,
      escape: this.escape ? `step ${this.escape.step + 1}/3` : (this.shift ? `headcount ${this.shift.idx + 1}/6` : ''),
      searched: [...this.searchedToday],
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'prison-root'; this.game.gfx.scene.add(root);
    const r = new Room('Prison', this.game.world, root, 0xffe0b0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? CONC : CONC2, 0, 0, 3);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap + two barred window gaps
    k.box(this.X(-6.15), FY, this.Z(-HD), 5.85, H, 0.15, WALL);
    k.box(this.X(6.15), FY, this.Z(-HD), 5.85, H, 0.15, WALL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.6, H - 2.6, 0.15, WALL);
    r.solid(this.X(-6.15), FY, this.Z(-HD), 2.93, H / 2, 0.08);
    r.solid(this.X(6.15), FY, this.Z(-HD), 2.93, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.3, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(-HD), 2.0, 1.1, 0.15, WALL);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(-HD), 2.0, H - 2.5, 0.15, WALL);
      for (let b = -1; b <= 1; b++) k.box(this.X(s * 4.4 + b * 0.6), FY + 1.1, this.Z(-HD), 0.07, 1.4, 0.06, STEEL_D);
      pane(r.ext, this.X(s * 4.4), FY + 1.1, this.Z(-HD), 2.0, 1.4, 0.03, 'prison-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(-HD), 0, -1, 1.0);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.1, this.Z(-HD - 0.25), 2.0, 1.4, 0.02, 0xffe0b0, 'prison-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e4da, true);
    for (const u of [-8, -4, 0, 4, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.6);
    // ---- 4 cells along the west wall ----
    CELL_Z.forEach((v, ci) => {
      const x0 = this.X(-HW), x1 = this.X(-7.4);
      k.box(this.X(-7.4), FY, this.Z(v), 0.12, H - 0.2, 3.0, WALL_D); // east partition, barred-door face
      for (let b = -1; b <= 1; b++) k.box(this.X(-7.4), FY + 0.9 + b * 0.55, this.Z(v), 0.16, 0.08, 2.4, STEEL_D);
      if (ci < 3) { k.box(this.X(-9.4), FY, this.Z(v + 1.5), 4.0, H - 0.2, 0.12, WALL_D); r.solid(this.X(-9.4), FY, this.Z(v + 1.5), 2.0, (H - 0.2) / 2, 0.06); }
      r.solid(this.X(-7.4), FY, this.Z(v), 0.06, H / 2, 1.5);
      k.box(this.X(-11.1), FY, this.Z(v - 0.9), 0.9, 0.45, 1.9, WOOD); // bunk
      k.box(this.X(-11.1), FY + 0.45, this.Z(v - 0.9), 0.85, 0.12, 1.85, CREAM);
      k.box(this.X(-11.1), FY, this.Z(v - 0.9), 0.85, 0.55, 0.1, WOOD_D);
      k.box(this.X(-10.9), FY, this.Z(v + 1.1), 0.5, 0.45, 0.45, 0xd8d8d8); // toilet
      k.box(this.X(-10.9), FY + 0.45, this.Z(v + 1.1), 0.55, 0.35, 0.5, 0x8aa0a8);
      k.box(this.X(-8.4), FY, this.Z(v + 1.1), 0.7, 0.8, 0.5, STEEL); // sink
      k.box(this.X(-8.4), FY + 0.8, this.Z(v + 1.1), 0.65, 0.04, 0.45, 0xb8d8e0, 0, 0.5);
      k.box(this.X(-10.8), FY + 2.6, this.Z(v), 0.5, 0.25, 0.1, STEEL, 0, 0.4); // vent
      r.look(this.X(-7.4) + 0.5, FY, this.Z(v), Math.PI / 2);
    });
    // ---- day room: tables + TV ----
    for (const [u, v] of [[-1, -2], [1.5, -2], [-1, 2], [1.5, 2]] as [number, number][]) {
      k.box(this.X(u), FY, this.Z(v), 2.2, 0.06, 1.0, WOOD, 0, 0, 4);
      for (const [dx, dz] of [[-0.95, -0.4], [0.95, -0.4], [-0.95, 0.4], [0.95, 0.4]] as [number, number][]) k.box(this.X(u + dx), FY, this.Z(v + dz), 0.08, 0.7, 0.08, WOOD_D);
      for (const s of [-1, 1]) { k.box(this.X(u + s * 1.35), FY, this.Z(v), 0.9, 0.45, 0.4, WOOD); k.box(this.X(u + s * 1.35), FY + 0.45, this.Z(v), 1.0, 0.05, 0.5, WOOD_D); }
      r.solid(this.X(u), FY, this.Z(v), 1.1, 0.4, 0.5);
    }
    k.box(this.X(0.3), FY + 1.8, this.Z(-6.4), 3.4, 1.2, 0.08, 0x14181c); // TV wall
    k.box(this.X(0.3), FY + 1.8, this.Z(-6.36), 3.0, 0.9, 0.04, 0x7fb8d8, 0, 0.8);
    r.lamp(this.X(0.3), FY + 2.4, this.Z(-3.5), 3.4);
    // ---- laundry room east ----
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 1.9);
      k.box(this.X(10.6), FY, z, 1.4, 1.15, 1.5, i % 2 ? CREAM : 0xd8d0c0);
      k.prism(this.X(10.3), FY + 0.35, z, 0.5, 0.7, STEEL, 12, 0.4);
      k.box(this.X(10.6), FY + 1.15, z, 1.45, 0.05, 1.55, STEEL_D);
      r.solid(this.X(10.6), FY, z, 0.7, 0.58, 0.75);
    }
    k.box(this.X(9.2), FY, this.Z(4.6), 2.6, 0.95, 1.1, WOOD); // folding table
    k.box(this.X(9.2), FY + 0.95, this.Z(4.6), 2.8, 0.05, 1.3, CREAM);
    r.solid(this.X(9.2), FY, this.Z(4.6), 1.3, 0.48, 0.55);
    r.look(this.X(9.4), FY, this.Z(-2), -Math.PI / 2);
    // ---- kitchen pass along the south wall ----
    k.box(this.X(-4), FY, this.Z(6.3), 8.0, 1.0, 1.1, STEEL);
    k.box(this.X(-4), FY + 1.0, this.Z(6.3), 8.2, 0.05, 1.3, 0x3a3f46);
    k.box(this.X(-6.5), FY + 1.05, this.Z(6.3), 1.4, 0.08, 0.9, 0x14181c);
    k.box(this.X(-3), FY + 1.05, this.Z(6.3), 1.2, 0.08, 0.9, 0xd8b060, 0, 0.6);
    r.solid(this.X(-4), FY, this.Z(6.3), 4.0, 0.5, 0.55);
    // ---- guard desk by the north door ----
    k.box(this.deskPos.x, FY, this.deskPos.z, 3.6, 1.05, 1.1, NAVY);
    k.box(this.deskPos.x, FY + 1.05, this.deskPos.z, 3.8, 0.05, 1.3, WOOD);
    k.box(this.deskPos.x - 1.1, FY + 1.1, this.deskPos.z, 0.7, 0.45, 0.06, 0x1a2028, 0, 1.2); // monitor
    k.box(this.deskPos.x + 1.1, FY + 1.1, this.deskPos.z, 0.45, 0.3, 0.35, GOLD, 0, 0.8); // log book
    k.box(this.deskPos.x + 1.4, FY + 1.1, this.deskPos.z + 0.3, 0.25, 0.2, 0.25, 0x6a4a2a); // keys
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.8, 0.52, 0.55);
    r.lamp(this.deskPos.x, FY + 2.3, this.deskPos.z, 3.6);
    for (let i = 0; i < 3; i++) r.seat(this.deskPos.x - 1.2 + i * 1.2, FY, this.Z(-3.4), Math.PI);
    // ---- maintenance hatch, east wall ----
    this.hatchLightMat = mats.unique({ color: 0x331111, emissive: 0xff3020, emissiveIntensity: 1.6 });
    this.hatch = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.7, 1.1), mats.std({ color: 0x5a5f66, roughness: 0.4, metalness: 0.7 }));
    this.hatch.position.set(this.hatchPos.x, FY + 0.85, this.hatchPos.z);
    this.hatch.name = 'prison-hatch';
    r.group.add(this.hatch);
    const hLight = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.18), this.hatchLightMat);
    hLight.position.set(this.hatchPos.x - 0.1, FY + 1.95, this.hatchPos.z);
    hLight.name = 'prison-hatch-light';
    r.group.add(hLight);
    k.box(this.hatchPos.x - 0.2, FY, this.hatchPos.z, 0.1, 2.2, 1.4, STEEL_D);
    // ---- marker ----
    this.markerMat = mats.unique({ color: 0xffd76a, emissive: 0xffb000, emissiveIntensity: 1.5, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'prison-marker'; this.marker.visible = false;
    this.game.gfx.scene.add(this.marker);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), STEEL_D);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 0.9, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Prison@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a5e64);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, STEEL_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, STEEL_D); }
    roomShell(r, ex, 0x9aa0a6, false, 2);
    ex.flush(r.ext, 'prison-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(820, 88, (g) => {
      g.fillStyle = '#20242a'; g.fillRect(0, 0, 820, 88);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('BAYLINE DETENTION', 410, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'prison-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, role: Person['role'], anchors: [number, number, number][]): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(role === 'guard' ? 'police' : 'gang', female, () => 0.25 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, role, anchors });
    return m;
  }

  private buildPeople() {
    // guards: desk / hatch patrol
    this.person(false, this.deskPos.x, this.deskPos.z - 1.0, 0, 'guard', [[this.deskPos.x, this.deskPos.z - 1.0, 0], [this.hatchPos.x - 1.4, this.hatchPos.z, -Math.PI / 2], [this.X(0.3), this.Z(-4), Math.PI]]);
    this.person(false, this.X(0.3), this.Z(4.5), Math.PI, 'guard', [[this.X(0.3), this.Z(4.5), Math.PI], [this.X(-4), this.Z(5.2), 0], [this.X(8), this.Z(0), -Math.PI / 2]]);
    // inmates: cell (dawn) / day room (midday) / laundry (afternoon)
    const cells: [number, number, number][] = CELL_Z.map((v) => [this.X(-9.6), this.Z(v), Math.PI / 2]);
    const day: [number, number, number][] = [[this.X(-1.6), this.Z(-1.4), 0.4], [this.X(0.9), this.Z(-1.6), -0.3], [this.X(-1.6), this.Z(2.4), 0.5], [this.X(0.9), this.Z(2.6), -0.4], [this.X(0.3), this.Z(-3.8), 0], [this.X(-0.4), this.Z(4.6), Math.PI]];
    const laundry: [number, number, number][] = [[this.X(9.4), this.Z(-4.4), -Math.PI / 2], [this.X(9.4), this.Z(-2.4), -Math.PI / 2], [this.X(9.4), this.Z(-0.4), -Math.PI / 2], [this.X(9.4), this.Z(1.6), -Math.PI / 2], [this.X(9.4), this.Z(3.6), -Math.PI / 2], [this.X(8.6), this.Z(4.6), Math.PI]];
    for (let i = 0; i < 6; i++) this.person(i % 2 === 1, cells[i % 4][0], cells[i % 4][1], cells[i % 4][2], 'inmate', [cells[i % 4], day[i], laundry[i]]);
  }

  private anchorFor(p: Person): [number, number, number] {
    if (p.role === 'guard') return p.anchors[Math.floor((this.game.time * 0.06 + p.phase) % p.anchors.length) | 0] ?? p.anchors[0];
    const h = this.game.gfx.timeOfDay;
    return h < 10 ? p.anchors[0] : h < 14 ? p.anchors[1] : p.anchors[2];
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) <= 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      const a = this.anchorFor(p);
      const pos = p.model.object.position;
      const dx = a[0] - pos.x, dz = a[1] - pos.z, d = Math.hypot(dx, dz);
      if (d > 0.15) {
        const s = Math.min(1, 1.4 * dt / d);
        pos.x += dx * s; pos.z += dz * s;
        p.model.object.rotation.y += Math.sin(t * 0.6 + p.phase) * 0.004;
      } else p.model.object.rotation.y = a[2] + Math.sin(t * 0.5 + p.phase) * 0.08;
      p.model.update(dt);
    }
    const esc = !!this.escape;
    this.hatchLightMat.emissive.setHex(esc ? 0x20ff60 : this.game.time < this.escapeLockUntil ? 0xffd23f : 0xff3020);
    this.hatch.position.z = this.hatchPos.z - (esc ? Math.sin(t * 2) * 0.04 : 0);
  }

  private inmates() { return this.people.filter((p) => p.role === 'inmate'); }

  private startShift() {
    const order = this.inmates().map((_, i) => i).sort(() => Math.random() - 0.5);
    this.shift = { order, idx: 0, left: 300, hold: 0 };
    this.game.bus.emit('toast', { big: 'ORDERLY SHIFT', small: 'Head-count 6 inmates in order, hold E 2 s each - 5 minutes' });
  }

  private startSearch(cell: number) {
    this.search = { cell, step: 0, pick: 0, target: Math.floor(Math.random() * 3), hold: 0, phase: Math.random() * 6 };
    this.game.bus.emit('toast', { big: `CELL ${cell + 1} SEARCH`, small: 'A/D picks the hiding place - hold E 1 s in the green' });
  }

  private finishShift() {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    const pay = 150 + Math.floor(Math.random() * 151);
    this.shift = null;
    this.game.bus.emit('cash', { amount: pay, reason: 'prison head count' });
    this.game.bus.emit('toast', { big: 'HEAD COUNT DONE', small: `All 6 inmates accounted for - ${pay} dollars` });
  }

  private failShift() {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0'; this.shift = null;
    this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the count never happened' });
  }

  private show(title: string, body: string, mark: boolean, pct: number) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block';
    this.pFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  private updateShift(dt: number) {
    const s = this.shift!;
    s.left -= dt;
    if (s.left <= 0) { this.failShift(); return; }
    const inmate = this.inmates()[s.order[s.idx]];
    if (!inmate) { this.finishShift(); return; }
    const pos = inmate.model.object.position;
    this.marker.visible = true;
    this.marker.position.set(pos.x, FY + 2.3 + Math.sin(this.game.time * 3) * 0.08, pos.z);
    this.marker.rotation.y = this.game.time * 1.5;
    this.markerMat.emissiveIntensity = 1 + Math.sin(this.game.time * 6) * 0.5;
    const near = this.dist(pos.x, pos.z) < 3.0;
    if (near && this.game.input.down('KeyE')) {
      s.hold += dt;
      this.show('ORDERLY SHIFT', `Inmate ${s.idx + 1}/6 - HOLD E - ${Math.ceil(s.left)} s left`, false, s.hold / 2 * 100);
      if (s.hold >= 2) {
        s.idx++; s.hold = 0;
        this.game.bus.emit('toast', { big: `INMATE ${s.idx} COUNTED`, small: s.idx >= 6 ? 'Last one - tally at the desk' : 'Next inmate marked in gold' });
        if (s.idx >= 6) this.finishShift();
      }
    } else {
      s.hold = Math.max(0, s.hold - dt * 2);
      this.panel.style.display = 'none';
      this.hint.textContent = `HEAD COUNT ${s.idx + 1}/6 - ${Math.ceil(s.left)} s - follow the gold marker`;
      this.hint.style.opacity = '1';
    }
  }

  private updateSearch(dt: number) {
    const s = this.search!;
    const x = this.X(-7.0), z = this.Z(CELL_Z[s.cell]);
    s.phase += dt * 0.9;
    const m = 0.5 - 0.5 * Math.cos(s.phase * Math.PI * 2);
    const inGreen = m > 0.62 && m < 0.78;
    if (this.game.input.pressed('KeyA')) s.pick = (s.pick + 2) % 3;
    if (this.game.input.pressed('KeyD')) s.pick = (s.pick + 1) % 3;
    const near = this.dist(x, z) < 2.8;
    this.pMark.style.left = `${m * 100}%`;
    this.pMark.style.background = inGreen ? '#7dff8a' : '#ffffff';
    if (!near) {
      s.hold = Math.max(0, s.hold - dt * 2);
      this.hint.textContent = `SEARCH CELL ${s.cell + 1} - ${s.step + 1}/3 - go to the barred door`;
      this.hint.style.opacity = '1'; this.panel.style.display = 'none';
      return;
    }
    this.hint.style.opacity = '0';
    this.show(`CELL ${s.cell + 1} - SEARCH ${s.step + 1}/3`, `A/D: ${HIDES[s.pick]} - hold E in the green to check`, true, s.hold * 100);
    if (inGreen && this.game.input.down('KeyE')) {
      s.hold += dt;
      if (s.hold >= 1) {
        s.hold = 0;
        if (s.pick === s.target) {
          s.step++;
          this.game.bus.emit('toast', { big: `${HIDES[s.pick]} CLEAR`, small: s.step >= 3 ? 'Search complete' : `Next hiding place - step ${s.step + 1}/3` });
          if (s.step >= 3) {
            const first = !this.searchedToday.has(s.cell);
            this.searchedToday.add(s.cell);
            if (first && !this.foundToday.has(s.cell) && Math.random() < 0.55) {
              this.foundToday.add(s.cell);
              this.game.bus.emit('cash', { amount: 50, reason: 'contraband found' });
              this.game.bus.emit('toast', { big: 'CONTRABAND FOUND', small: '50 dollars - one per cell per day' });
            } else {
              this.game.bus.emit('toast', { big: 'CELL CLEAN', small: first ? 'Nothing hidden this time' : 'Already searched today' });
            }
            this.search = null; this.panel.style.display = 'none';
          } else s.target = Math.floor(Math.random() * 3);
        } else {
          this.game.bus.emit('toast', { big: 'WRONG PLACE', small: `Not the ${HIDES[s.pick].toLowerCase()} - try another hiding place` });
        }
      }
    } else s.hold = Math.max(0, s.hold - dt * 2);
  }

  private updateEscape(dt: number) {
    const e = this.escape!;
    e.left -= dt;
    if (e.left <= 0) {
      this.escape = null; this.escapeLockUntil = this.game.time + 600;
      this.panel.style.display = 'none'; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'ESCAPE FAILED', small: 'Locked down - 10 minute lockout' });
      return;
    }
    e.phase += dt * 0.9;
    const m = 0.5 - 0.5 * Math.cos(e.phase * Math.PI * 2);
    const inGreen = m > 0.62 && m < 0.78;
    this.pMark.style.left = `${m * 100}%`;
    this.pMark.style.background = inGreen ? '#7dff8a' : '#ffffff';
    this.show(`ESCAPE - ${e.step + 1}/3`, `Hit E in the green - ${Math.ceil(e.left)} s left`, true, e.left / 90 * 100);
    if (this.game.input.pressed('KeyE')) {
      if (inGreen) {
        e.step++;
        if (e.step >= 3) {
          this.escape = null; this.panel.style.display = 'none'; this.hint.style.opacity = '0';
          const pay = 250 + Math.floor(Math.random() * 251);
          this.game.bus.emit('cash', { amount: pay, reason: 'prison escape' });
          this.game.bus.emit('crime', { kind: 'prison escape', heat: 100, position: this.game.player.position.clone() });
          this.game.bus.emit('toast', { big: 'ESCAPED', small: `${pay} dollars - and one wanted star` });
        }
      } else {
        e.step = 0;
        this.game.bus.emit('toast', { big: 'ALARM NEAR MISS', small: 'Back to the first bar' });
      }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { this.dayCount++; this.searchedToday.clear(); this.foundToday.clear(); }
    this.lastTod = tod;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) { this.updateShift(dt); return; }
    if (this.search) { this.updateSearch(dt); return; }
    if (this.escape) { this.updateEscape(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) {
      this.hint.style.opacity = '0'; this.marker.visible = false; return;
    }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE DETENTION — CLOSED (08:00-18:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      this.marker.visible = false;
      return;
    }
    this.marker.visible = false;
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z + 1.3) < 2.8;
    const nearHatch = this.dist(this.hatchPos.x - 1.2, this.hatchPos.z) < 2.8;
    const cellIdx = CELL_Z.findIndex((v) => this.dist(this.X(-7.0), this.Z(v)) < 2.8);
    if (nearDesk) {
      if (this.game.input.pressed('KeyE')) this.startShift();
      this.hint.textContent = 'E - Orderly head-count shift (5 min, 6 inmates)';
      this.hint.style.opacity = '1';
    } else if (nearHatch) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.escapeLockUntil) this.game.bus.emit('toast', { big: 'HATCH LOCKED', small: 'Lockdown - 10 minute lockout still running' });
        else {
          this.escape = { step: 0, phase: 0, left: 90 };
          this.game.bus.emit('toast', { big: 'ESCAPE ATTEMPT', small: '3 timing bars - hit E in the green' });
        }
      }
      this.hint.textContent = this.game.time < this.escapeLockUntil ? 'HATCH LOCKED - LOCKOUT' : 'E - Escape attempt (90 s, 3 timing bars)';
      this.hint.style.opacity = '1';
    } else if (cellIdx >= 0) {
      if (this.game.input.pressed('KeyE')) this.startSearch(cellIdx);
      this.hint.textContent = `E - Search cell ${cellIdx + 1} for contraband (3 steps)`;
      this.hint.style.opacity = '1';
    } else this.hint.style.opacity = '0';
  }
}
