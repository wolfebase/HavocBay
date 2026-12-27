/**
 * S82 — The Hull Yard marina chandlery: a 22 x 13 m walk-in chandlery at block centre
 * (369, 369) on Sunset Shore, south door at (369, 377) facing +z. Built on the Room /
 * INTERIORS pattern (id 'chandlery'), so InteriorLife opens the door and portal-culls it.
 * 6 boat racks, 4 workbenches, a rope-and-sail locker, a chart table and a parts counter,
 * plus 2 boats on outdoor slipways; 2 mechanics and 6 customers.
 * DO: an offer at a workbench for a 5-minute repair shift — fix 6 boats in order
 * (A/D pick a part, hold E for 2 s, a wrong part resets that boat); an offer at the
 * parts counter for a 10 dollar rigging kit; an offer at the chart table for arm
 * timing. Outside, the yard-arm mast swings on its own 4 s metronome: the Swing
 * Rope offer (40 dollars) starts a 90 s run — hold 1 s on a rope only while the
 * arm dwells still, 6 ropes pay 120 dollars, a swing that catches you costs 10 s.
 * Open 08:00-19:00 (Swing Rope runs day and night). debug() for the on-air test.
 * Procedural only — no external assets needed.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, tint } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 369, CZ = 369;
const W = 22, D = 13, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x5e4426, TEAK = 0xa87a44, STEEL = 0x6a7078, RUST = 0x8a4a28;
const SAIL = 0xf2e8d0, ROPE = 0xc8a86a, TEAL = 0x1e6a72, CREAM = 0xf2e6c8, INK = 0x18222e;
const PARTS = ['HULL', 'SAIL', 'RIGGING', 'ENGINE'];
const PART_HEX = ['#e84a4a', '#f2e6c8', '#4ae87a', '#4a8ae8'];
const BENCHES = [-8, -3, 2, 7].map((u) => ({ x: CX + u, z: CZ - 5.2 }));
const RACK_V = [-4.5, -2.7, -0.9, 0.9, 2.7, 4.5];
const PARTS_POS = { x: CX + 9, z: CZ + 4.5 };
const CHART_POS = { x: CX + 5, z: CZ + 1 };
const SLIPWAYS = [{ x: CX - 12, z: CZ + 19 }, { x: CX + 12, z: CZ + 19 }];
const RIG_X = CX, RIG_Z = CZ + 19; // mast + Swing Rope work station, between the slipways
const CORAL = 0xff6a4d, STUCCO = 0xe8d9b8, STUCCO_D = 0xc9b184;
const ARM_SWING = 0.5, ARM_DWELL = 1.5, ARM_AMP = 0.62; // 4 s cycle: swing, dwell, swing, dwell
const HULL_COLOURS = [0x2a6a8a, 0xb84a3a, 0x3a8a5a, 0xd8a83a, 0xf2e6c8, 0x5a4a8a, 0x2a4a6a, 0x8a6238];

interface Person { model: CharacterModel; phase: number; }

export class RoomChandlery implements System {
  private room!: Room;
  private root: THREE.Group | null = null;
  private yardPivot: THREE.Group | null = null;
  private ring: InstHandle | null = null;
  private ropeHud: HTMLDivElement | null = null;
  private disposed = false;
  private ropeRun = false;
  private ropeLeft = 0;
  private ropes = 0;
  private armStill = true;
  private wasStill = true;
  private lastRopeHud = '';
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private boats!: THREE.InstancedMesh;
  private people: Person[] = [];
  private repairing = false;
  private boatIdx = 0;
  private left = 0;
  private partTarget = 0;
  private partPick = 0;
  private holdT = 0;
  private visible = false;
  private catchBonusUntil = 0;
  private lastBody = '';
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).chandlery = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe8a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;max-height:82vh;overflow:auto;background:rgba(10,18,28,.97);border:1px solid #d8a83a;border-radius:10px;padding:16px 18px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(216,168,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:18px;line-height:1.55;text-align:center;min-height:56px;white-space:pre-line';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:12px;background:#101820;border:1px solid #d8a83a;border-radius:8px;overflow:hidden;display:none';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#e84a4a';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.ropeHud = document.createElement('div');
    this.ropeHud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb09a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    game.hud.region('bc').appendChild(this.ropeHud);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, boats: 8, repairing: this.repairing, boat: this.repairing ? this.boatIdx : -1, catchBonus: this.game.time < this.catchBonusUntil, ropeRun: this.ropeRun, ropes: this.ropes, ropeLeft: Math.ceil(this.ropeLeft), armStill: this.armStill, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  busy() { return this.repairing || this.ropeRun; }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.ropeRun = false; this.repairing = false;
    this.hint.remove(); this.panel.remove(); this.ropeHud?.remove();
    this.ring?.remove(); this.ring = null;
    if (this.room) { this.room.tick = undefined; if (this.root) this.game.gfx.scene.remove(this.root); }
    delete (this.game as any).chandlery;
  }
  private setRopeHud(s: string) {
    if (s === this.lastRopeHud || !this.ropeHud) return;
    this.lastRopeHud = s; this.ropeHud.textContent = s; this.ropeHud.style.display = s ? '' : 'none';
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private setBody(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }

  private build() {
    const root = new THREE.Group(); root.name = 'chandlery-root'; this.game.gfx.scene.add(root);
    this.root = root;
    const r = new Room('Chandlery', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    // timber floor + painted repair-bay stripes
    k.box(CX, FY, CZ, W, 0.02, D, TEAK, 0, 0, 4);
    for (const u of [-5.5, 0.5]) k.box(this.X(u), FY + 0.01, CZ, 0.18, 0.01, 8, 0xd8a83a, 0, 0.8, 4);
    // north wall (workbenches), south wall with door gap at u=0, side walls
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x6a5a44);
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.1), FY, this.Z(HD), 10.8, H, 0.15, 0x6a5a44);
      r.solid(this.X(s * 6.1), FY, this.Z(HD), 5.4, H / 2, 0.08);
      r.window(this.X(s * 6.1), FY + 1.8, this.Z(HD), 0, 1, 3.2);
      pane(r.ext, this.X(s * 6.1), FY + 1.0, this.Z(HD), 5.4, 1.6, 0.03, 'chandlery-glass');
      r.impostor(glowPanel(this.X(s * 6.1), FY + 1.0, this.Z(HD + 0.25), 5.4, 1.6, 0.02, 0xffd9a0, 'chandlery-impostor'));
    }
    k.box(CX, FY + 2.6, this.Z(HD), 2.2, H - 2.6, 0.15, 0x6a5a44);
    r.solid(CX, FY + 2.6, this.Z(HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x6a5a44); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c4, true);
    for (const u of [-8, -3, 2, 7]) r.pendant(this.X(u), FY + H, this.Z(-4.6), 0.9, 0x1a3a44, 4.2);
    for (const [u, v] of [[-8, 3], [8, -3], [0, 4.5]]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    // 4 workbenches with vises, tool trays and hanging lamps
    for (const b of BENCHES) {
      k.box(b.x, FY, b.z, 3.4, 0.95, 1.1, WOOD_D);
      k.box(b.x, FY + 0.95, b.z, 3.6, 0.06, 1.2, WOOD, 0, 0.35);
      k.box(b.x - 1.2, FY + 1.01, b.z, 0.4, 0.22, 0.4, STEEL);
      k.box(b.x + 0.9, FY + 1.01, b.z, 0.5, 0.12, 0.4, RUST);
      k.prism(b.x + 1.4, FY + 1.0, b.z, 0.09, 0.5, 0xd8a83a, 6, 0.7);
      r.solid(b.x, FY, b.z, 1.7, 0.48, 0.55);
      r.look(b.x, FY, b.z + 1.2, Math.PI);
    }
    // 6 boat racks on the west wall (hulls + masts + cradles)
    for (const v of RACK_V) {
      k.box(this.X(-10.4), FY, this.Z(v), 0.3, 1.5, 0.3, WOOD_D);
      k.box(this.X(-10.4), FY, this.Z(v - 1.1), 0.3, 1.5, 0.3, WOOD_D);
      k.box(this.X(-10.4), FY + 1.5, this.Z(v), 0.6, 0.08, 2.8, WOOD_D);
      k.box(this.X(-9.7), FY + 2.2, this.Z(v), 0.08, 2.4, 0.08, 0x4a3420);
      r.solid(this.X(-10.2), FY, this.Z(v), 0.5, 0.8, 1.4);
      r.look(this.X(-9.2), FY, this.Z(v), Math.PI / 2);
    }
    // rope & sail locker, east wall: crates, rolled sails, rope coils
    k.box(this.X(10.6), FY, this.Z(-3.5), 1.6, 1.1, 1.6, WOOD, 0, 0, 4);
    k.box(this.X(10.6), FY + 1.1, this.Z(-3.5), 1.2, 0.9, 1.2, WOOD_D);
    for (let i = 0; i < 4; i++) k.prism(this.X(10.5), FY + 0.15, this.Z(-4.6 + i * 0.6), 0.22, 2.2, SAIL, 8);
    for (let i = 0; i < 3; i++) k.prism(this.X(10.5), FY + 0.1, this.Z(-1.4 + i * 0.7), 0.3, 0.22, ROPE, 10);
    r.solid(this.X(10.6), FY, this.Z(-3.5), 0.8, 0.6, 0.8);
    r.look(this.X(9.5), FY, this.Z(-3.5), -Math.PI / 2);
    // chart table (north-east)
    k.box(CHART_POS.x, FY, CHART_POS.z, 2.6, 0.9, 1.4, WOOD);
    k.box(CHART_POS.x, FY + 0.9, CHART_POS.z, 2.8, 0.05, 1.5, CREAM, 0, 0.4);
    k.box(CHART_POS.x - 0.7, FY + 0.95, CHART_POS.z, 0.5, 0.1, 0.4, TEAL);
    k.prism(CHART_POS.x + 0.8, FY + 0.95, CHART_POS.z, 0.07, 0.5, BRASS0, 6);
    r.solid(CHART_POS.x, FY, CHART_POS.z, 1.3, 0.45, 0.7);
    // parts counter (south-east) with shelves and bins
    k.box(PARTS_POS.x, FY, PARTS_POS.z, 3.4, 1.05, 1.1, STEEL);
    k.box(PARTS_POS.x, FY + 1.05, PARTS_POS.z, 3.6, 0.06, 1.2, WOOD, 0, 0.35);
    for (const dx of [-1.2, 0, 1.2]) k.box(PARTS_POS.x + dx, FY + 1.11, PARTS_POS.z, 0.6, 0.3, 0.6, dx === 0 ? 0xd8a83a : 0x4a8ae8);
    k.box(PARTS_POS.x - 2, FY, PARTS_POS.z - 1.4, 0.12, 2.2, 0.9, WOOD_D);
    for (let i = 0; i < 3; i++) k.box(PARTS_POS.x - 2, FY + 0.6 + i * 0.6, PARTS_POS.z - 1.4, 0.5, 0.08, 1.0, WOOD);
    r.solid(PARTS_POS.x, FY, PARTS_POS.z, 1.7, 0.53, 0.55);
    r.seat(PARTS_POS.x, FY, PARTS_POS.z - 1.1, Math.PI);
    // spare propellers + barrels + a drying sail
    for (let i = 0; i < 3; i++) k.prism(this.X(-3.5 + i * 1.4), FY + 0.15, this.Z(5.2), 0.35, 0.14, BRASS0, 8, 0.3);
    k.prism(this.X(3.5), FY, this.Z(5.2), 0.35, 0.9, RUST, 10);
    k.prism(this.X(4.4), FY, this.Z(5.2), 0.35, 0.9, TEAL, 10);
    k.box(this.X(-5), FY + 1.8, this.Z(-HD) + 0.15, 4, 2.2, 0.06, SAIL, 0, 0.2);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), WOOD_D);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: BENCHES[1].x, y: FY, z: BENCHES[1].z + 0.9, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    const sk = new DressKit(256); // outside: the room itself is hidden at a distance
    sk.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    roomShell(r, sk, 0x8a7758, false, 1);
    sk.flush(r.ext, 'chandlery-shell', sharedDressMaterial(), 420, true);
    // exterior sign on the south face
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#14202e'; g.fillRect(0, 0, 1024, 128);
      g.strokeStyle = '#d8a83a'; g.lineWidth = 5; g.strokeRect(10, 10, 1004, 108);
      g.font = 'bold 48px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffd76a'; g.fillText('THE HULL YARD · CHANDLERY', 512, 66);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.6), this.signMat);
    sign.position.set(CX, FY + H + 0.75, this.Z(HD) + 0.12); sign.name = 'chandlery-sign';
    r.ext.add(sign);
    // exterior slipways: inclined ramps, posts, rope rails (own kit, always drawn)
    const ex = new DressKit(256);
    for (const s of SLIPWAYS) {
      ex.boxC(s.x, 0.5, s.z, 4.4, 0.3, 12, 0x8a8070, 0, 0.12, 0, 0, 63);
      for (const dx of [-2.1, 2.1]) {
        ex.box(s.x + dx, 0, s.z - 5, 0.25, 1.6, 0.25, WOOD_D);
        ex.box(s.x + dx, 0, s.z + 5, 0.25, 1.6, 0.25, WOOD_D);
      }
      ex.boxC(s.x, 1.7, s.z, 0.08, 0.08, 12, ROPE, 0, 0.12, 0, 0, 63);
      ex.box(s.x, 0, s.z - 6.4, 4.4, 0.5, 0.6, WOOD_D);
    }
    ex.flush(root, 'chandlery-slipways', sharedDressMaterial(), 420, true);
    // all 8 boats: one InstancedMesh (6 rack boats + 2 slipway boats)
    const hullGeo = new THREE.BoxGeometry(1.05, 0.55, 3.4);
    this.boats = new THREE.InstancedMesh(hullGeo, new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 }), 8);
    const col = new THREE.Color();
    const place = (i: number, x: number, y: number, z: number, yaw: number, pitch: number) => {
      this.dummy.position.set(x, y, z); this.dummy.rotation.set(pitch, yaw, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.boats.setMatrixAt(i, this.dummy.matrix); this.boats.setColorAt(i, col.setHex(HULL_COLOURS[i]));
    };
    RACK_V.forEach((v, i) => place(i, this.X(-9.9), FY + 1.8, this.Z(v), 0, 0));
    place(6, SLIPWAYS[0].x, 1.15, SLIPWAYS[0].z, 0, 0.12);
    place(7, SLIPWAYS[1].x, 1.15, SLIPWAYS[1].z, 0, 0.12);
    this.boats.instanceMatrix.needsUpdate = true;
    if (this.boats.instanceColor) this.boats.instanceColor.needsUpdate = true;
    this.boats.name = 'chandlery-boats';
    root.add(this.boats);
    this.buildRig(root);
  }

  // Exterior rig: stucco front, mast with a yard arm that swings on its own 4 s metronome,
  // coral rope coils, and 6 PropKit props. One vertex-colour material for all merged geometry.
  private buildRig(root: THREE.Group) {
    const rigMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide });
    const staticParts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); staticParts.push(tint(g, hex));
    };
    // stucco front: parapet band + cornice + pilasters over the south face
    push(new THREE.BoxGeometry(W + 0.6, 1.15, 0.35), STUCCO, CX, FY + H - 0.55, this.Z(HD) + 0.2);
    push(new THREE.BoxGeometry(W + 1.3, 0.28, 0.6), STUCCO_D, CX, FY + H + 0.1, this.Z(HD) + 0.22);
    push(new THREE.BoxGeometry(W + 0.4, 0.13, 0.12), CORAL, CX, FY + H - 1.18, this.Z(HD) + 0.42);
    for (const s of [-1, 1]) {
      push(new THREE.BoxGeometry(1.3, H - 0.3, 0.22), STUCCO, this.X(s * 9.4), FY + (H - 0.3) / 2, this.Z(HD) + 0.14);
      push(new THREE.BoxGeometry(1.5, 0.22, 0.3), CORAL, this.X(s * 9.4), FY + H - 1.35, this.Z(HD) + 0.16);
    }
    // mast on a plinth between the slipways, with rigging stays
    push(new THREE.BoxGeometry(2.4, 0.5, 2.4), WOOD_D, RIG_X, 0.25, RIG_Z);
    push(new THREE.CylinderGeometry(0.13, 0.19, 7.2, 8), WOOD, RIG_X, 4.1, RIG_Z);
    push(new THREE.SphereGeometry(0.24, 10, 8), CORAL, RIG_X, 7.85, RIG_Z);
    for (const s of [-1, 1]) {
      push(new THREE.BoxGeometry(0.06, 5.4, 0.06), ROPE, RIG_X + s * 1.7, 4.4, RIG_Z, 0, 0, -s * 0.62);
      push(new THREE.BoxGeometry(0.06, 5.4, 0.06), ROPE, RIG_X, 4.4, RIG_Z + s * 1.7, s * 0.62, 0, 0);
    }
    // coral rope coils on the ground
    for (const [x, z, hex] of [[RIG_X - 1.9, RIG_Z + 1.9, CORAL], [RIG_X + 2.0, RIG_Z - 1.7, CORAL], [SLIPWAYS[0].x - 3.2, SLIPWAYS[0].z + 4, ROPE], [SLIPWAYS[1].x + 3.2, SLIPWAYS[1].z + 4, CORAL], [SLIPWAYS[0].x + 3.2, SLIPWAYS[0].z - 4.5, CORAL], [SLIPWAYS[1].x - 3.2, SLIPWAYS[1].z - 4.5, ROPE]] as const)
      for (let i = 0; i < 2; i++) push(new THREE.TorusGeometry(0.55 - i * 0.09, 0.11, 8, 18), hex, x, 0.12 + i * 0.2, z, Math.PI / 2);
    // coral edge strips along both slipways
    for (const s of SLIPWAYS) for (const dx of [-2.25, 2.25]) push(new THREE.BoxGeometry(0.18, 0.14, 11), CORAL, s.x + dx, 0.2, s.z);
    const geo = mergeGeometries(staticParts, false);
    staticParts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, rigMat); m.name = 'chandlery-rig'; m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); root.add(m); }
    // the yard arm: ONE merged mesh on a pivot at the mast head
    const armParts: THREE.BufferGeometry[] = [];
    const apush = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); armParts.push(tint(g, hex));
    };
    apush(new THREE.BoxGeometry(11, 0.28, 0.28), WOOD, 0, 0, 0);
    apush(new THREE.CylinderGeometry(0.32, 0.32, 0.55, 10), STEEL, 0, 0, 0);
    for (const s of [-1, 1]) { apush(new THREE.SphereGeometry(0.26, 10, 8), CORAL, s * 5.5, 0, 0); apush(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 6), ROPE, s * 4.5, -1.1, 0); }
    apush(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 6), ROPE, 0, -1.1, 0);
    apush(new THREE.BoxGeometry(3.6, 2.0, 0.06), SAIL, 0, -1.35, 0);
    apush(new THREE.BoxGeometry(0.08, 2.0, 0.08), WOOD_D, -1.75, -1.35, 0);
    apush(new THREE.BoxGeometry(0.08, 2.0, 0.08), WOOD_D, 1.75, -1.35, 0);
    const armGeo = mergeGeometries(armParts, false);
    armParts.forEach((g) => g.dispose());
    if (armGeo) {
      const pivot = new THREE.Group(); pivot.name = 'chandlery-yard-arm';
      pivot.position.set(RIG_X, 6.4, RIG_Z);
      const arm = new THREE.Mesh(armGeo, rigMat); arm.name = 'chandlery-yard-arm-mesh'; arm.castShadow = false;
      pivot.add(arm); root.add(pivot); this.yardPivot = pivot;
    }
    this.ring = inst.add('ring', { x: RIG_X, y: 0.06, z: RIG_Z, scale: 2.2, color: CORAL, owner: root });
    // PropKit dress: neon over the slipways, lamp, desk, stall, barrel, floodlight
    props.add(root, 'neon', { x: CX, y: FY + H + 1.05, z: this.Z(HD) + 0.45, scale: 1.8, text: 'RIGGING', color: CORAL });
    props.add(root, 'lamp', { x: CX - 16, z: CZ + 17 });
    props.add(root, 'desk', { x: CX + 16.5, z: CZ + 17, rotY: -Math.PI / 2, text: 'RIGGING', color: CORAL });
    props.add(root, 'stall', { x: CX - 16, z: CZ + 25, text: 'ROPE & SAIL', color: CORAL });
    props.add(root, 'barrels', { x: CX + 16.5, z: CZ + 25 });
    props.add(root, 'floodlight', { x: CX + 7, z: CZ + 17, rotY: -Math.PI / 2 });
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk'): Person {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    const p: Person = { model: m, phase: this.people.length * 1.37 };
    this.people.push(p);
    return p;
  }

  private buildPeople() {
    this.person(false, BENCHES[0].x, BENCHES[0].z + 0.9, Math.PI, 'idle'); // mechanics at benches
    this.person(false, BENCHES[2].x, BENCHES[2].z + 0.9, Math.PI, 'idle');
    this.person(true, this.X(-9.2), this.Z(-3), Math.PI / 2, 'idle'); // customers at the racks
    this.person(false, this.X(-9.2), this.Z(2), Math.PI / 2, 'walk');
    this.person(true, this.X(9.5), this.Z(-3.5), -Math.PI / 2, 'idle'); // locker
    this.person(false, PARTS_POS.x - 0.8, PARTS_POS.z - 1.1, Math.PI, 'idle'); // parts counter
    this.person(true, CHART_POS.x, CHART_POS.z + 1.1, 0, 'idle'); // chart table
    this.person(false, this.X(4), this.Z(3), 0.5, 'walk'); // crossing the shop
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.6 + p.phase) * 0.002;
    }
  }

  /** Yard-arm metronome: 0.5 s swing, 1.5 s dwell, 0.5 s swing, 1.5 s dwell. Sets this.armStill. */
  private armPose(t: number): number {
    const phase = ((t % 4) + 4) % 4;
    const ease = (k: number) => k * k * (3 - 2 * k);
    if (phase < ARM_SWING) { this.armStill = false; return -ARM_AMP + (ARM_AMP * 2) * ease(phase / ARM_SWING); }
    if (phase < ARM_SWING + ARM_DWELL) { this.armStill = true; return ARM_AMP; }
    if (phase < 2 * ARM_SWING + ARM_DWELL) { this.armStill = false; return ARM_AMP - (ARM_AMP * 2) * ease((phase - ARM_SWING - ARM_DWELL) / ARM_SWING); }
    this.armStill = true; return -ARM_AMP;
  }

  private startRope() {
    if (this.ropeRun || this.repairing || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'swing rope')) { this.game.bus.emit('toast', { big: 'SWING ROPE', small: `${PAY.petty} dollars to start the run` }); return; }
    this.ropeRun = true; this.ropeLeft = 90; this.ropes = 0; this.wasStill = this.armStill;
    this.game.bus.emit('mission', { kind: 'start', id: 'chandlery-rope', text: 'Swing Rope: work 6 ropes while the arm is still' });
    this.game.bus.emit('toast', { big: 'SWING ROPE', small: 'Hold only while the arm is still - 6 ropes, 90 s' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(RIG_X, 1, RIG_Z) });
  }

  private ropeDone() {
    if (!this.ropeRun) return;
    this.ropes++;
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(RIG_X, 1, RIG_Z) });
    if (this.ropes >= 6) this.endRope(true);
    else this.game.bus.emit('toast', { big: `ROPE ${this.ropes}/6`, small: this.armStill ? 'Arm still - next rope' : 'Arm swinging - wait for the dwell' });
  }

  private endRope(payRun: boolean) {
    if (!this.ropeRun) return;
    this.ropeRun = false; this.setRopeHud('');
    if (payRun) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'swing rope' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'chandlery-rope' });
      this.game.bus.emit('toast', { big: 'RIGGED UP', small: `All 6 ropes: +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'chandlery-rope' });
      this.game.bus.emit('toast', { big: 'RUN OVER', small: `Only ${this.ropes}/6 ropes tied` });
    }
  }

  private updateRope(dt: number) {
    const p = this.game.player.position;
    this.ropeLeft -= dt;
    if (this.ropeLeft <= 0 || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 600) { this.endRope(false); return; }
    const nearRig = Math.hypot(p.x - RIG_X, p.z - RIG_Z) < 4.5;
    if (this.wasStill && !this.armStill && nearRig && this.game.input.down('KeyE')) {
      this.ropeLeft -= 10; this.game.shake += 0.03;
      this.game.bus.emit('toast', { big: 'CAUGHT BY THE SWING', small: 'The yard arm moved -10 seconds' });
    }
    this.wasStill = this.armStill;
    if (nearRig && this.armStill && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({ id: 'chandlery-rope-work', x: RIG_X, y: 1, z: RIG_Z, r: 4.5, priority: 4, hold: 1,
        label: `Work rope ${this.ropes + 1}/6 - hold while the arm is still`, act: () => this.ropeDone() });
    }
    this.setRopeHud(`SWING ROPE ${this.ropes}/6 - ${Math.ceil(this.ropeLeft)}s - ${this.armStill ? 'ARM STILL - hold to work' : 'ARM SWINGING - wait'}`);
  }

  private startShift() {
    if (this.repairing) return;
    this.repairing = true; this.boatIdx = 0; this.left = 300; this.holdT = 0; this.partPick = 0;
    this.partTarget = Math.floor(Math.random() * PARTS.length);
    this.pBar.style.display = 'block';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'REPAIR SHIFT', small: 'Fix 6 boats in order — A/D pick a part, hold E to fit it' });
    this.game.shake += 0.01;
  }

  private endShift(pay: boolean) {
    this.repairing = false; this.holdT = 0;
    this.pBar.style.display = 'none';
    this.panel.style.display = 'none';
    this.lastBody = '';
    if (pay) {
      const amount = 180 + Math.round(170 * Math.max(0, this.left) / 300);
      this.game.bus.emit('cash', { amount, reason: 'chandlery repair shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 boats seaworthy: +${amount} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'Time up — the boats wait for another day' });
    }
  }

  private updateShift(dt: number) {
    this.left -= dt;
    if (this.left <= 0) { this.endShift(false); return; }
    const v = RACK_V[this.boatIdx];
    const near = this.dist(this.X(-9.2), this.Z(v)) < 3.2;
    this.pTitle.textContent = `BOAT ${this.boatIdx + 1}/6 · ${Math.ceil(this.left)} s`;
    if (!near) {
      this.setBody(`Boat ${this.boatIdx + 1} of 6 is on the west-wall rack.\nGo to the rack and fit its ${PARTS[this.partTarget]}.`);
      this.pFill.style.width = '0%';
      return;
    }
    this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
    this.pFill.style.background = PART_HEX[this.partPick];
    this.setBody(`BOAT ${this.boatIdx + 1} — needs ${PARTS[this.partTarget]}.\nA/D: ${PARTS[this.partPick]} — HOLD E to fit (${(this.holdT / 2 * 100).toFixed(0)}%)`);
    if (this.game.input.pressed('KeyA')) this.partPick = (this.partPick + PARTS.length - 1) % PARTS.length;
    if (this.game.input.pressed('KeyD')) this.partPick = (this.partPick + 1) % PARTS.length;
    if (this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        if (this.partPick === this.partTarget) {
          this.holdT = 0; this.boatIdx++;
          if (this.boatIdx >= RACK_V.length) { this.endShift(true); return; }
          this.partTarget = Math.floor(Math.random() * PARTS.length); this.partPick = 0;
          this.game.bus.emit('toast', { big: 'BOAT FIXED', small: `Next: boat ${this.boatIdx + 1} needs its ${PARTS[this.partTarget]}` });
          this.game.shake += 0.008;
        } else {
          this.holdT = 0;
          this.game.shake += 0.02;
          this.game.bus.emit('toast', { big: 'WRONG PART', small: `That boat needs ${PARTS[this.partTarget]}, not ${PARTS[this.partPick]}` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 3);
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dCity = Math.hypot(p.x - CX, p.z - CZ);
    this.boats.visible = dCity < 600;
    if (dCity <= 600) { const a = this.armPose(this.game.time); if (this.yardPivot) this.yardPivot.rotation.y = a; }
    this.signMat.emissiveIntensity = 0.9 + this.game.gfx.night * 0.4;
    if (dCity < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#d8a83a' });
    if (this.repairing) {
      if (dCity > 600 || this.game.player.vehicle) { this.endShift(false); return; }
      this.updateShift(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.ropeRun) { this.updateRope(dt); return; }
    this.hint.style.opacity = '0';
    if (dCity > 600 || this.game.player.vehicle) return;
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    // Swing Rope: always on (the rigging crew pulls day and night), one offer at the mast.
    if (this.dist(RIG_X, RIG_Z) < 4.5) {
      interact.offer({ id: 'chandlery-rope-start', x: RIG_X, y: 1, z: RIG_Z, r: 4.5, priority: 4,
        label: `Swing Rope - ${PAY.petty} dollars - 6 ropes, 90 s`, act: () => this.startRope() });
    }
    if (!this.open()) {
      this.hint.textContent = 'THE HULL YARD — CLOSED (08:00-19:00)';
      this.hint.style.opacity = dCity < 60 ? '1' : '0';
      return;
    }
    for (const b of BENCHES) if (this.dist(b.x, b.z) < 2.8) {
      interact.offer({ id: 'chandlery-shift', x: b.x, y: 1, z: b.z, r: 3, priority: 3,
        label: 'Repair shift - fix 6 boats - 5 minutes', act: () => this.startShift() });
      break;
    }
    if (this.dist(PARTS_POS.x, PARTS_POS.z) < 2.6) {
      interact.offer({ id: 'chandlery-parts', x: PARTS_POS.x, y: 1, z: PARTS_POS.z, r: 3, priority: 3,
        label: 'Rigging kit - 10 dollars - +10 HP, +10% catch for 10 min', act: () => {
          if (!charge(this.game, 10, 'rigging kit')) { this.game.bus.emit('toast', { big: 'RIGGING KIT', small: 'A rigging kit is 10 dollars' }); return; }
          this.heal(10); this.catchBonusUntil = this.game.time + 600;
          this.game.bus.emit('toast', { big: 'RIGGED UP', small: '+10 HP and +10% catch bonus for 10 minutes' });
        } });
    }
    if (this.dist(CHART_POS.x, CHART_POS.z) < 2.8) {
      interact.offer({ id: 'chandlery-chart', x: CHART_POS.x, y: 1, z: CHART_POS.z, r: 3, priority: 3,
        label: 'Read the chart - arm timing', act: () => {
          this.game.bus.emit('toast', { big: 'CHART TIP', small: 'The yard arm dwells 1.5 s at each end - hold a rope only then' });
          (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(CHART_POS.x, 1, CHART_POS.z) });
        } });
    }
  }
}
const BRASS0 = 0xd8a83a;
