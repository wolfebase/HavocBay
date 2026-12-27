/**
 * S270 — The Second-Hand Furniture Hall: a 26 x 14 m walk-in hall at block centre
 * (-287, -41), north door at (-287, -33) facing -z. Room / INTERIORS pattern (id
 * 'furniture'), so InteriorLife opens the door and portal-culls the room. Inside:
 * 30 instanced second-hand pieces (sofas, tables, wardrobes, lamps), a repair
 * workbench, a price-tag desk, a delivery clipboard and a sofa row; 1 dealer and
 * 6 browsers. DO: E at a marked piece to haggle (3 rounds, offer 5-20 dollars
 * under asking), E at the workbench for a 5-minute repair shift (6 pieces in
 * order, A/D pick glue / screw / stain, hold E 2 s), E at the clipboard for a
 * 90 s delivery run. Open 09:00-21:00, hall lamps at night. Procedural only.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = -287, CZ = -41;
const W = 26, D = 14, FY = 0.18, H = 4.0;
const HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a3c, WOOD_D = 0x6a4522, WOOD_L = 0xc89a5e;
const CREAM = 0xf2e6c8, CREAM_D = 0xd8c8a4, STEEL = 0xb8bcc0, STEEL_D = 0x5c646c;
const RED = 0xa8352c, TEAL = 0x2a6a72, GOLD = 0xd8a838, GREEN = 0x4a7a3a, BLUE = 0x3a5a8a;
const PICKS = ['glue', 'screw', 'stain'] as const;
const DROPS = [5, 10, 15, 20];
const DESTS: [number, number][] = [[-205, -41], [-369, -41], [-287, -123], [-287, 41], [-205, 123], [-369, 123]];
type Mode = 'none' | 'haggle' | 'repair' | 'deliver';

export class RoomFurnitureHall implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private furn!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; staff: boolean }[] = [];
  private workPos = { x: CX - 10.5, z: CZ - 5.5 };
  private clipPos = { x: CX + 10, z: CZ + 5 };
  private haggleSpots = [
    { x: CX - 6, z: CZ - 4, ask: 46 }, { x: CX + 6, z: CZ - 4, ask: 72 }, { x: CX, z: CZ + 4, ask: 28 },
  ];
  private mode: Mode = 'none';
  private modeT = 0;
  private hold = 0;
  private piece = 0;
  private pick = 0;
  private seq: number[] = [];
  private fixed = 0;
  private haggleIdx = 0;
  private hagglePrice = 0;
  private haggleRound = 0;
  private haggleDropIdx = 1;
  private dest: [number, number] = DESTS[0];
  private sold = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).furnitureHall = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(40,24,10,.95);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #d8a838;border-radius:8px;overflow:hidden;background:rgba(255,255,255,.08)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#ffd76a';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return { active: this.open(), visible: this.visible, browsers: this.pSpot.filter((s) => !s.staff).length, repairing: this.mode === 'repair', mode: this.mode, sold: this.sold, pieces: this.furn ? this.furn.count : 30, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'furniture-hall-root'; this.game.gfx.scene.add(root);
    const r = new Room('Furniture', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 30; i++) for (let j = 0; j < 16; j++)
      k.box(this.X(-HW + 0.45 + i * 0.86), FY, this.Z(-HD + 0.45 + j * 0.86), 0.86, 0.02, 0.86, (i + j) % 2 ? 0xd8c8a8 : 0xc4b090, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 1.4, 0.02, D - 1, CREAM_D, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-HW + 3.5), FY, this.Z(-HD), 7, H, 0.15, CREAM);
    k.box(this.X(HW - 3.5), FY, this.Z(-HD), 7, H, 0.15, CREAM);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.8, H - 2.6, 0.15, CREAM);
    r.solid(this.X(-HW + 3.5), FY, this.Z(-HD), 3.5, H / 2, 0.08);
    r.solid(this.X(HW - 3.5), FY, this.Z(-HD), 3.5, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.4, (H - 2.6) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.8, 1.4, 0.02, 0xffd9a0, 'furniture-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6ecd8, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, WOOD_D, 4.5);
    this.buildFurniture(k, r);
    this.buildWorkbench(k, r);
    this.buildDesk(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.7, doorMaterial(), GOLD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.clipPos.x, y: FY, z: this.clipPos.z - 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a4228);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD, 0, 1.2); }
    // delivery bay + van south of the hall
    const vx = this.X(9), vz = this.Z(HD + 5);
    ex.box(vx, FY, vz, 3.2, 2.2, 6.4, 0xd8d8d8);
    ex.box(vx - 1.1, FY + 2.2, vz - 2.6, 1.4, 0.9, 1.2, 0xa0a8b0);
    ex.box(vx, FY, vz - 3.1, 3.0, 0.9, 0.2, 0x3a4a5a);
    ex.box(vx + 1.3, FY + 0.55, vz - 3.1, 0.25, 1.1, 1.0, 0x2a3a4a);
    for (const dz of [-2.4, 2.4]) for (const dx of [-1.35, 1.35]) ex.lump(vx + dx, FY + 0.35, vz + dz, 0.42, 0.42, 0.42, 0x1a1a1a, 0, 0);
    ex.box(this.X(9), FY, this.Z(HD + 4.6), 6, 0.06, 6.4, 0xb8a888, 0, 0, 3);
    ex.box(this.X(9), FY + 2.8, this.Z(HD + 1.6), 6, 0.12, 0.12, GOLD, 0, 1.0);
    for (const dx of [-2.8, 2.8]) ex.box(this.X(9) + dx, FY, this.Z(HD + 1.6), 0.14, 2.8, 0.14, STEEL_D);
    roomShell(r, ex, 0xf2e6c8);
    ex.flush(r.ext, 'furniture-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(900, 88, (g) => {
      g.fillStyle = '#241608'; g.fillRect(0, 0, 900, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8'; g.fillText('SECOND-HAND FURNITURE HALL', 450, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.27), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'furniture-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildFurniture(k: DressKit, r: Room) {
    const types: [number, number, number][] = [[1.9, 0.55, 0.8], [0.9, 0.45, 0.9], [1.0, 2.0, 0.5], [0.35, 1.4, 0.35]];
    const cols = [WOOD, WOOD_D, RED, TEAL, GREEN, BLUE, GOLD, WOOD_L, CREAM_D, 0x7a4a3a];
    const spots: [number, number][] = [];
    for (const z of [-1.5, 1.5]) for (let i = 0; i < 8; i++) spots.push([-11 + i * 3.1, z]);
    for (const z of [-4.2, 4.2]) for (let i = 0; i < 7; i++) spots.push([-10.2 + i * 3.3, z]);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.75 }), spots.length);
    mesh.name = 'furniture-pieces';
    spots.forEach((s, i) => {
      const t = types[i % 4];
      this.dummy.position.set(this.X(s[0]), FY + t[1] / 2, this.Z(s[1]));
      this.dummy.rotation.set(0, (i % 3) * 0.12 - 0.12, 0); this.dummy.scale.set(t[0], t[1], t[2]); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
      if (i % 4 === 3) r.lamp(this.X(s[0]), FY + 1.5, this.Z(s[1]), 2.4);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh); this.furn = mesh;
    r.look(this.X(-6), FY, this.Z(-4), Math.PI / 2);
    r.look(this.X(6), FY, this.Z(-4), -Math.PI / 2);
    r.look(this.X(0), FY, this.Z(4), Math.PI);
  }

  private buildWorkbench(k: DressKit, r: Room) {
    const b = this.workPos;
    k.box(b.x, FY, b.z, 3.6, 1.0, 1.2, WOOD_D);
    k.box(b.x, FY + 1.0, b.z, 3.7, 0.06, 1.3, WOOD);
    for (let i = 0; i < 5; i++) k.lump(b.x - 1.4 + i * 0.7, FY + 1.12, b.z, 0.16, 0.1, 0.16, [GOLD, STEEL, RED, TEAL, WOOD_L][i], 0, 0.3);
    k.box(b.x + 2.1, FY, b.z, 0.5, 2.0, 0.5, STEEL_D);
    k.box(b.x + 2.1, FY + 2.0, b.z, 1.1, 0.08, 0.7, STEEL);
    r.solid(b.x, FY, b.z, 1.8, 0.5, 0.6);
    r.solid(b.x + 2.1, FY, b.z, 0.25, 1.0, 0.25);
    r.lamp(b.x, FY + 2.0, b.z, 3.2);
    r.seat(b.x, FY, b.z + 1.2, Math.PI);
  }

  private buildDesk(k: DressKit, r: Room) {
    const d = this.clipPos;
    k.box(d.x, FY, d.z, 2.4, 1.05, 1.0, WOOD_D);
    k.box(d.x, FY + 1.05, d.z, 2.5, 0.06, 1.1, WOOD);
    k.box(d.x - 0.5, FY + 1.18, d.z, 0.6, 0.04, 0.45, CREAM);
    k.lump(d.x + 0.5, FY + 1.14, d.z, 0.1, 0.1, 0.12, GOLD, 0, 1.0);
    k.box(d.x + 1.8, FY, d.z, 0.9, 1.6, 0.6, RED); // price-tag desk
    k.lump(d.x + 1.8, FY + 1.75, d.z, 0.2, 0.2, 0.1, 0xffffff, 0, 0.5);
    r.solid(d.x, FY, d.z, 1.2, 0.52, 0.5);
    r.solid(d.x + 1.8, FY, d.z, 0.45, 0.8, 0.3);
    r.lamp(d.x, FY + 2.1, d.z, 3.2);
    r.seat(d.x, FY, d.z + 1.2, Math.PI);
    r.look(d.x, FY, d.z + 1.2, Math.PI);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number, boolean][] = [
      [10, 6.1, Math.PI, true], // clerk behind the desk
      [-6, -3.1, Math.PI, false], [6, -2.8, 0, false], [0, 3.1, 0, false],
      [-3, 0.6, 0.4, false], [3, -0.6, Math.PI - 0.4, false], [-9, 3, 0.2, false],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]),
      mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'furniture-people';
    const cols = [0x9a5a28, 0xe8e0cc, 0x2a6a72, 0xc02838, 0x3a6ab8, 0x6b4a2a, 0x2f8a6b];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3, staff: s[3] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (i === 0 ? 'work' : 'stand'), look: (i) => (i === 0 ? { bag: null } : {}) });
  }

  private tickRoom(t: number, dt: number) {
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near || !this.people) { if (this.people) this.people.visible = false; return; }
    this.people.visible = true;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const bob = s.staff ? Math.abs(Math.sin(t * 2.4 + s.phase)) * 0.05 : Math.sin(t * 0.9 + s.phase) * 0.02;
      this.dummy.position.set(s.x, FY + bob, s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * (s.staff ? 1.6 : 0.5) + s.phase) * 0.22, Math.sin(t * 2.2 + s.phase) * 0.04);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private show(title: string, body: string, bar: boolean) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBar.style.display = bar ? '' : 'none';
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hold = 0; }

  private startHaggle(idx: number) {
    this.mode = 'haggle'; this.haggleIdx = idx; this.hagglePrice = this.haggleSpots[idx].ask;
    this.haggleRound = 0; this.haggleDropIdx = 1; this.hold = 0;
    this.game.bus.emit('toast', { big: 'HAGGLING', small: `Asking ${this.hagglePrice} dollars. A/D: offer 5-20 under, hold E to propose.` });
    this.show('HAGGLE', this.haggleText(), true);
  }
  private haggleText() {
    return `Round ${this.haggleRound + 1}/3 - asking ${this.hagglePrice} dollars. Offer ${this.hagglePrice - DROPS[this.haggleDropIdx]} dollars (A/D 5-20 under) - hold E for 1 s.`;
  }
  private startRepair() {
    this.mode = 'repair'; this.modeT = 300; this.piece = 0; this.pick = 0; this.hold = 0; this.fixed = 0;
    this.seq = Array.from({ length: 6 }, () => Math.floor(Math.random() * 3));
    this.game.bus.emit('toast', { big: 'REPAIR SHIFT', small: '6 pieces in order - A/D pick glue / screw / stain, hold E 2 s. Wrong pick resets the hold.' });
    this.show('REPAIR SHIFT', this.repairText(), true);
  }
  private repairText() {
    return `Piece ${this.piece + 1}/6 needs ${PICKS[this.seq[Math.min(this.piece, 5)]].toUpperCase()}. A/D: ${PICKS[this.pick].toUpperCase()} - hold E for 2 s (${Math.ceil(this.modeT)} s left).`;
  }
  private startDeliver() {
    this.mode = 'deliver'; this.modeT = 90; this.hold = 0;
    this.dest = DESTS[Math.floor(Math.random() * DESTS.length)];
    this.game.bus.emit('toast', { big: 'DELIVERY RUN', small: `Reach the blip at ${this.dest[0]}, ${this.dest[1]} in 90 s for 40-100 dollars.` });
    this.show('DELIVERY RUN', this.deliverText(), false);
  }
  private deliverText() {
    return `Deliver to ${this.dest[0]}, ${this.dest[1]} - ${Math.ceil(this.modeT)} s left, ${Math.round(this.dist(this.dest[0], this.dest[1]))} m away.`;
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    if (this.mode === 'haggle') {
      if (inp.pressed('KeyA')) this.haggleDropIdx = (this.haggleDropIdx + DROPS.length - 1) % DROPS.length;
      if (inp.pressed('KeyD')) this.haggleDropIdx = (this.haggleDropIdx + 1) % DROPS.length;
      if (this.dist(this.haggleSpots[this.haggleIdx].x, this.haggleSpots[this.haggleIdx].z) > 3.2) {
        this.game.bus.emit('toast', { big: 'HAGGLING', small: 'Walked away from the piece - deal over' }); this.endMode(); return;
      }
      const offer = this.hagglePrice - DROPS[this.haggleDropIdx];
      if (inp.down('KeyE')) {
        this.hold += dt;
        if (this.hold >= 1) {
          this.hold = 0;
          if (offer >= this.hagglePrice * 0.75) {
            if (this.game.player.cash < offer) this.game.bus.emit('toast', { big: 'HAGGLING', small: 'Not enough cash for that offer' });
            else { this.pay(-offer, 'furniture'); this.sold++; this.game.bus.emit('toast', { big: 'SOLD!', small: `Piece yours for ${offer} dollars` }); }
            this.endMode(); return;
          }
          this.haggleRound++;
          if (this.haggleRound >= 3) { this.game.bus.emit('toast', { big: 'DEALER WALKS AWAY', small: 'Three rejections - no sale' }); this.endMode(); return; }
          this.hagglePrice = Math.max(10, Math.round(this.hagglePrice * 0.8));
          this.game.bus.emit('toast', { big: 'COUNTER-OFFER', small: `Dealer drops to ${this.hagglePrice} dollars` });
        }
      } else this.hold = Math.max(0, this.hold - dt * 2);
      this.show('HAGGLE', this.haggleText(), true);
      this.pFill.style.width = `${Math.min(100, this.hold * 100)}%`;
      return;
    }
    if (this.mode === 'repair') {
      this.modeT -= dt;
      if (inp.pressed('KeyA')) this.pick = (this.pick + 2) % 3;
      if (inp.pressed('KeyD')) this.pick = (this.pick + 1) % 3;
      if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.fixed}/6 pieces - no pay` }); this.endMode(); return; }
      if (this.dist(this.workPos.x, this.workPos.z) > 3.2) { this.game.bus.emit('toast', { big: 'REPAIR SHIFT', small: 'Stay at the workbench!' }); this.endMode(); return; }
      const want = this.seq[this.piece];
      if (inp.down('KeyE') && this.pick === want) {
        this.hold += dt;
        if (this.hold >= 2) {
          this.hold = 0; this.fixed++; this.piece++;
          if (this.piece >= 6) {
            const payAmt = 150 + Math.floor(Math.random() * 151);
            this.pay(payAmt, 'repair shift');
            this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `6 pieces repaired - ${payAmt} dollars` });
            this.endMode(); return;
          }
          this.pick = 0;
        }
      } else {
        if (inp.down('KeyE') && this.pick !== want && this.hold > 0) { this.hold = 0; this.game.bus.emit('toast', { big: 'WRONG SUPPLY', small: `Piece ${this.piece + 1} needs ${PICKS[want]}, not ${PICKS[this.pick]} - resetting hold` }); }
        this.hold = Math.max(0, this.hold - dt * 2);
      }
      this.show('REPAIR SHIFT', this.repairText(), true);
      this.pFill.style.width = `${Math.min(100, this.hold / 2 * 100)}%`;
      return;
    }
    // deliver
    this.modeT -= dt;
    if (this.game.player.position) this.game.frameBlips.push({ x: this.dest[0], z: this.dest[1], color: '#ffd76a' });
    if (this.dist(this.dest[0], this.dest[1]) < 6) {
      const payAmt = 40 + Math.floor((this.modeT / 90) * 60) + Math.floor(Math.random() * 10);
      this.pay(payAmt, 'delivery');
      this.game.bus.emit('toast', { big: 'DELIVERED', small: `Sofa dropped off - ${payAmt} dollars` });
      this.endMode(); return;
    }
    if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'TOO LATE', small: 'The delivery window closed - no pay' }); this.endMode(); return; }
    this.show('DELIVERY RUN', this.deliverText(), false);
  }

  update(dt: number) {
    this.visible = this.room.group.visible;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (this.game.player.vehicle || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'SECOND-HAND FURNITURE HALL - CLOSED (09:00-21:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    for (let i = 0; i < this.haggleSpots.length; i++) {
      const s = this.haggleSpots[i];
      if (this.dist(s.x, s.z) < 2.6) {
        this.hint.textContent = `E - Haggle over this piece (asking ${s.ask} dollars)`;
        this.hint.style.opacity = '1';
        if (this.game.input.pressed('KeyE')) this.startHaggle(i);
        return;
      }
    }
    if (this.dist(this.workPos.x, this.workPos.z) < 2.6) {
      this.hint.textContent = 'E - Repair shift (6 pieces, 150-300 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startRepair();
    } else if (this.dist(this.clipPos.x, this.clipPos.z) < 2.6) {
      this.hint.textContent = 'E - Delivery run (90 s, 40-100 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startDeliver();
    } else this.hint.style.opacity = '0';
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
