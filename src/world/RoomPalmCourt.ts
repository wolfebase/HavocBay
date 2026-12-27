/**
 * S187 — The Palm Court flats: a 24 x 14 m walk-in residential block at (-205, -287),
 * north door facing -z. Four furnished ground-floor flats (bed, sofa, kitchenette,
 * TV, plant), a shared landing with a caretaker desk, a lift shaft and a laundry
 * corner, plus a roof terrace deck with chairs, a grill and string lights.
 * Rent a flat for 75 dollars (persisted), sleep in the rented bed to skip 8 hours,
 * chat with neighbours for a job-site hint blip, run a 5-minute lift-repair shift,
 * or barbecue on the terrace. Neighbours follow hour routines.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Player } from '../entities/Player';
import { inst } from '../render/SharedInst';

const CX = -205, CZ = -287;
const W = 24, D = 14, FY = 0.18, H = 3.4, DECK = FY + H + 0.12;
const WOOD = 0x8a6a44, WOOD2 = 0x7a5c3c, WALLC = 0xd8cdb8, WALL2 = 0xc4b49a;
const TEAL = 0x1f8a8a, STEEL = 0x8a9096, DARK = 0x2a2d33, CREAM = 0xf0e8d8, RUG = 0x9a4a4a;
const RENT = 75, RENT_SECS = 480;
const PARTS = ['cable', 'motor', 'door'] as const;
const FAULTS: (typeof PARTS)[number][] = ['cable', 'motor', 'door', 'cable', 'door', 'motor'];
const JOBS: [number, number, string][] = [[-41, -41, 'downtown'], [164, -82, 'Neon Strip'], [-287, 41, 'Rust Docks'], [41, 369, 'Sunset Shore'], [205, 123, 'jewelry district']];

interface Person { model: CharacterModel; kind: 'caretaker' | 'neighbour'; flat: number; home: [number, number, number]; terrace: [number, number, number]; phase: number; }

export class RoomPalmCourt implements System {
  private room!: Room;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pBar = document.createElement('div');
  private pFill = document.createElement('div');
  private signMat!: THREE.MeshStandardMaterial;
  private frontRing!: ReturnType<typeof inst.add>;
  private people: Person[] = [];
  private neighbours: Person[] = [];
  private desk = { x: CX + 2.6, z: CZ - 5.4 };
  private lift = { x: CX + 10.4, z: CZ - 5.4 };
  private bed0 = { x: CX - 10.5, z: CZ + 4.4 };
  private stairBase = { x: CX - 11.2, z: CZ + 1.2 };
  private stairTop = { x: CX - 11.2, z: CZ + 1.2 };
  private grill = { x: CX + 8, z: CZ + 5 };
  private visible = false;
  private onTerrace = false;
  private rentUntil = 0;
  private shiftLeft = 0;
  private faultIdx = 0;
  private sel = 0;
  private hold = 0;
  private shiftStartX = 0;
  private shiftStartZ = 0;
  private chatUntil = 0;
  private grillUntil = 0;
  private hintUntil = 0;
  private hintX = 0;
  private hintZ = 0;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).palmcourt = this;
    try { this.rentUntil = JSON.parse(localStorage.getItem('havocbay-palmcourt') ?? '{}').until ?? 0; } catch { this.rentUntil = 0; }
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bff2ee;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(10,26,26,.93);border:1px solid #1f8a8a;border-radius:10px;padding:12px 16px;color:#d8fff8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(31,138,138,.35)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8ae8e0;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'height:14px;margin-top:10px;background:#142a2a;border:1px solid #1f8a8a;border-radius:7px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f8a8a,#8ae8e0)';
    this.pBar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: true, visible: this.visible || this.onTerrace, x: CX, z: CZ, rented: this.rented(), neighbours: this.neighbours.filter((n) => n.model.object.visible).length, shift: this.shiftLeft > 0, fault: this.faultIdx, onTerrace: this.onTerrace, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private rented() { return this.game.time < this.rentUntil; }

  private build() {
    const root = new THREE.Group(); root.name = 'palm-court-root'; this.game.gfx.scene.add(root);
    const r = new Room('Palm Court', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // wood-plank floor
    for (let i = 0; i < 24; i++) k.box(this.X(-HW + 0.5 + i), FY, CZ, 1, 0.02, D, i % 2 ? WOOD : WOOD2, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALLC);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL2); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall with door gap at u=0
    for (const [x0, x1] of [[-HW, -1.1], [1.1, HW]] as const) {
      k.box((this.X(x0) + this.X(x1)) / 2, FY, this.Z(-HD), x1 - x0, H, 0.15, WALL2);
      r.solid((this.X(x0) + this.X(x1)) / 2, FY, this.Z(-HD), (x1 - x0) / 2, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, WALL2);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    pane(r.ext, CX, FY + 1.05, this.Z(-HD), 2.2, 1.5, 0.03, 'palm-court-glass');
    r.impostor(glowPanel(CX, FY + 1.05, this.Z(-HD - 0.25), 2.2, 1.5, 0.02, 0xffd9a0, 'palm-court-impostor'));
    r.window(CX, FY + 1.8, this.Z(-HD), 0, -1, 1.1);
    // four flats
    const bedCols = [0x2a6a9a, 0x9a2a4a, 0x2a8a5a, 0x8a5a9a];
    for (let f = 0; f < 4; f++) {
      const u0 = -12 + f * 6, u1 = u0 + 6;
      // partition between flats (gap at the landing, z < -2)
      if (f < 3) {
        k.box(this.X(u1), FY, this.Z(2), 0.12, H, 8.6, WALL2);
        r.solid(this.X(u1), FY, this.Z(2), 0.06, H / 2, 4.3);
      }
      const bx = this.X(u0 + 1.5), bz = this.Z(4.6);
      k.box(bx, FY, bz, 1.6, 0.3, 2.2, WOOD); // bed frame
      k.box(bx, FY + 0.3, bz, 1.45, 0.22, 2.05, CREAM); // mattress
      k.box(bx, FY + 0.52, bz - 0.9, 1.45, 0.12, 0.5, bedCols[f]); // blanket
      k.box(bx, FY, bz - 1.12, 1.6, 1.0, 0.12, WOOD); // headboard
      k.box(bx, FY + 0.52, bz - 0.82, 1.4, 0.1, 0.4, 0xffffff); // pillow
      r.solid(bx, FY, bz, 0.8, 0.3, 1.1);
      // sofa
      const sx = this.X(u0 + 4.3), sz = this.Z(4.9);
      k.box(sx, FY, sz, 2.2, 0.45, 0.95, [0x8a4a2a, 0x2a5a8a, 0x5a8a2a, 0x7a3a6a][f]);
      k.box(sx, FY + 0.45, sz + 0.38, 2.2, 0.55, 0.2, [0x8a4a2a, 0x2a5a8a, 0x5a8a2a, 0x7a3a6a][f]);
      k.box(sx - 0.95, FY + 0.45, sz, 0.2, 0.5, 0.9, 0x6a3a22); k.box(sx + 0.95, FY + 0.45, sz, 0.2, 0.5, 0.9, 0x6a3a22);
      r.solid(sx, FY, sz, 1.1, 0.25, 0.5);
      r.seat(sx, FY, sz, Math.PI);
      // kitchenette along the landing wall
      const kx = this.X(u0 + 3), kz = this.Z(-1.9);
      k.box(kx, FY, kz, 4.6, 0.9, 0.7, TEAL); k.box(kx, FY + 0.9, kz, 4.8, 0.06, 0.8, WOOD);
      k.box(kx - 1.4, FY + 0.96, kz, 0.8, 0.05, 0.5, STEEL, 0, 0.6);
      k.prism(this.X(u0 + 0.9), FY, this.Z(-1.95), 0.42, 1.7, 0xb8c4cc, 6); // fridge
      r.solid(kx, FY, kz, 2.3, 0.45, 0.35);
      // TV on a stand, plant, rug
      k.box(this.X(u0 + 3), FY, this.Z(6.2), 0.4, 0.45, 1.4, DARK);
      k.box(this.X(u0 + 3), FY + 0.45, this.Z(6.2), 1.3, 0.8, 0.08, 0x111318, 0, 0.8);
      r.solid(this.X(u0 + 3), FY, this.Z(6.2), 0.2, 0.45, 0.7);
      k.prism(this.X(u0 + 0.6), FY, this.Z(0.6), 0.22, 0.45, 0x9a4a2a, 6);
      k.lump(this.X(u0 + 0.6), FY + 0.6, this.Z(0.6), 0.35, 0.45, 0.35, 0x2a8a3a);
      k.box(this.X(u0 + 3), FY + 0.03, this.Z(2.6), 3.4, 0.015, 2.6, RUG, 0, 0, 4);
      r.pendant(this.X(u0 + 3), FY + H, this.Z(2.6), 0.5, 0x1a3a3a, 3.4);
      r.look(this.X(u0 + 3), FY, this.Z(4.2), 0);
    }
    // landing desk + bell
    const dx = this.desk.x, dz = this.desk.z;
    k.box(dx, FY, dz, 2.4, 1.0, 0.8, WOOD); k.box(dx, FY + 1.0, dz, 2.6, 0.06, 0.9, 0xd8c8a8);
    k.prism(dx - 0.7, FY + 1.06, dz, 0.09, 0.12, 0xffd76a, 8, 1.4);
    k.box(dx + 0.7, FY + 1.06, dz, 0.5, 0.3, 0.35, DARK);
    r.solid(dx, FY, dz, 1.2, 0.5, 0.4);
    r.seat(dx + 1.6, FY, dz + 1.2, Math.PI);
    // laundry corner (west of the landing)
    for (let i = 0; i < 3; i++) {
      const x = this.X(-10.8 + i * 1.1), z = this.Z(-5.6);
      k.box(x, FY, z, 0.95, 1.25, 0.9, [0x9ab8d8, 0xd8d8d8, 0x9ab8d8][i]);
      k.prism(x, FY + 0.7, z + 0.48, 0.3, 0.1, STEEL, 12);
      r.solid(x, FY, z, 0.48, 0.63, 0.45);
    }
    // lift shaft (east corner) with closed doors
    const lx = this.lift.x, lz = this.lift.z;
    for (const s of [-1, 1]) { k.box(lx + s * 0.85, FY, lz, 0.15, H, 1.9, STEEL); k.box(lx + s * 0.85, FY, lz - 0.95, 0.15, H, 0.15, STEEL); }
    k.box(lx, FY, lz - 0.95, 1.85, H, 0.15, STEEL);
    k.box(lx, FY, lz + 0.95, 0.9, H, 0.12, 0x3a3f46); k.box(lx + 0.9, FY, lz + 0.95, 0.9, H, 0.12, 0x3a3f46);
    k.box(lx, FY + 1.2, lz + 1.05, 1.5, 0.08, 0.06, 0xffd76a, 0, 1.2);
    r.solid(lx, FY, lz, 0.9, H / 2, 0.95);
    // stairwell visual up the west wall (teleport steps)
    for (let i = 0; i < 8; i++) k.box(this.stairBase.x, FY + i * 0.47, this.stairBase.z + i * 0.22, 1.1, 0.12, 0.55, WOOD);
    r.panel(this.X(-6), FY + H, this.Z(-4.6), 1.4, 0.7, 4.4);
    r.panel(this.X(5), FY + H, this.Z(-4.6), 1.4, 0.7, 4.4);
    r.panel(this.X(-6), FY + H, this.Z(4.6), 1.4, 0.7, 4.4);
    r.panel(this.X(5), FY + H, this.Z(4.6), 1.4, 0.7, 4.4);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: dx, y: FY, z: dz + 1.1, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.buildTerrace(r);
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0xc4b49a, false, 4);
    ex.flush(r.ext, 'palm-court-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#0a1e1e'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#1f8a8a'; g.shadowBlur = 16; g.fillStyle = '#d8fff8'; g.fillText('PALM COURT', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'palm-court-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    // Rest front (S3945): the PALM COURT sign above is the only lettered sign;
    // one 2.6 m ring on the free ground north of the door (wall at CZ - 7).
    // Neighbours/terrace dressing only shows at home/dusk hours, shift and
    // grill prompts only while a run is live - nothing else piles up here.
    this.frontRing = inst.add('ring', { x: CX, y: 0.06, z: this.Z(-HD - 2.4), scale: 2.6, color: 0x1f8a8a, owner: root });
  }

  private buildTerrace(r: Room) {
    const ex = new DressKit(384);
    ex.box(CX, DECK - 0.12, CZ, W, 0.12, D, WOOD2);
    for (const s of [-1, 1]) {
      ex.box(CX, DECK, this.Z(s * (D / 2 - 0.15)), W, 0.5, 0.15, TEAL);
      ex.box(this.X(s * (W / 2 - 0.15)), DECK, CZ, 0.15, 0.5, D, TEAL);
    }
    // 4 table + chair sets
    for (const [u, v] of [[-8, -3], [-3, 3], [3, -3], [8, 3]] as const) {
      ex.box(this.X(u), DECK, this.Z(v), 1.1, 0.06, 0.7, 0xd8c8a8);
      for (const s of [-1, 1]) ex.box(this.X(u) + s * 0.4, DECK, this.Z(v), 0.08, 0.45, 0.08, WOOD);
      for (const s of [-1, 1]) { ex.box(this.X(u + s * 1.1), DECK, this.Z(v), 0.5, 0.5, 0.5, 0x9a4a2a); ex.box(this.X(u + s * 1.1), DECK + 0.5, this.Z(v), 0.5, 0.5, 0.1, 0x9a4a2a); }
      ex.prism(this.X(u), DECK, this.Z(v), 0.2, 0.5, 0x9a4a2a, 6);
    }
    // grill (south-east)
    ex.box(this.grill.x, DECK, this.grill.z, 1.2, 0.7, 0.8, DARK);
    ex.box(this.grill.x, DECK + 0.7, this.grill.z, 1.3, 0.08, 0.9, STEEL);
    ex.lump(this.grill.x, DECK + 0.72, this.grill.z, 0.3, 0.08, 0.3, 0xff6a1a, 0, 2.0);
    ex.box(this.grill.x + 0.4, DECK, this.grill.z, 0.15, 1.6, 0.15, STEEL);
    // string lights across the deck
    for (const v of [-4, 0, 4]) for (let i = 0; i < 9; i++) ex.lump(this.X(-10 + i * 2.5), DECK + 2.1, this.Z(v), 0.07, 0.07, 0.07, i % 2 ? 0xffd76a : 0xff9a5a, 0, 1.8);
    ex.flush(r.ext, 'palm-court-terrace', sharedDressMaterial(), 420, true);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, y: number, yaw: number, kind: Person['kind'], flat: number): Person {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.13 + this.people.length * 0.09));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    const p: Person = { model: m, kind, flat, home: [x, y, z], terrace: [x, y, z], phase: this.people.length * 1.41 };
    this.people.push(p);
    return p;
  }

  private buildPeople() {
    this.person(MODELS.woman, true, this.desk.x + 1.6, this.desk.z + 1.2, FY, Math.PI, 'caretaker', -1);
    const spots: [number, number, number, number][] = [
      [this.X(-10.5), this.Z(4.6), Math.PI, 0], [this.X(-4.5), this.Z(4.9), Math.PI, 1],
      [this.X(1.5), this.Z(4.6), Math.PI, 2], [this.X(7.5), this.Z(4.9), Math.PI, 3],
      [this.X(-7.5), this.Z(3.6), 0, 1], [this.X(4.5), this.Z(3.6), 0, 2],
    ];
    const terr: [number, number, number][] = [
      [this.X(-8), this.Z(-3), 0], [this.X(-3), this.Z(3), Math.PI], [this.X(3), this.Z(-3), 0],
      [this.X(8), this.Z(3), Math.PI], [this.X(-6), this.Z(0), 0.6], [this.X(6), this.Z(0), -0.6],
    ];
    for (let i = 0; i < 6; i++) {
      const [x, z, yaw, flat] = spots[i];
      const p = this.person(i % 2 ? MODELS.man : MODELS.woman, i % 2 === 0, x, z, FY, yaw, 'neighbour', flat);
      p.terrace = [terr[i][0], DECK, terr[i][1]];
      p.home = [x, FY, z];
      this.neighbours.push(p);
    }
  }

  private tickRoom(t: number, dt: number) {
    const h = this.game.gfx.timeOfDay;
    const home = (h >= 7 && h < 8.5) || (h >= 18 && h < 23);
    const dusk = h >= 16.5 && h < 18.5;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) < 600;
    for (const pr of this.people) {
      if (pr.kind === 'caretaker') {
        pr.model.object.visible = near;
        if (near) { pr.model.update(dt); pr.model.object.rotation.y = Math.PI + Math.sin(t * 0.4 + pr.phase) * 0.2; }
        continue;
      }
      const show = near && (home || dusk);
      pr.model.object.visible = show;
      if (!show) continue;
      const spot = dusk ? pr.terrace : pr.home;
      pr.model.object.position.set(spot[0], spot[1], spot[2]);
      pr.model.object.rotation.y = dusk ? 0 : pr.home[0] === pr.model.object.position.x ? pr.model.object.rotation.y : pr.model.object.rotation.y;
      pr.model.update(dt);
    }
  }

  private teleport(x: number, yFeet: number, z: number) {
    this.game.player.body.setTranslation({ x, y: yFeet + Player.HALF_H + Player.RADIUS, z }, true);
  }

  private endShift(pay: boolean) {
    if (pay && this.faultIdx >= FAULTS.length) {
      const gain = 150 + Math.round(150 * Math.max(0, this.shiftLeft / 300));
      this.game.bus.emit('cash', { amount: gain, reason: 'palm court lift repair' });
      this.game.bus.emit('toast', { big: 'LIFT FIXED', small: `All 6 faults cleared: +${gain} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.faultIdx} of 6 faults fixed` });
    else this.game.bus.emit('toast', { big: 'SHIFT LEFT', small: 'Walked away from the lift' });
    this.shiftLeft = 0; this.hold = 0; this.lastBody = '';
    this.panel.style.display = 'none';
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const want = FAULTS[this.faultIdx];
    if (this.game.input.down('KeyE') && PARTS[this.sel] === want) this.hold += dt;
    else this.hold = Math.max(0, this.hold - dt * 2);
    if (this.hold >= 2) {
      this.hold = 0; this.faultIdx++;
      this.game.shake += 0.004;
      this.game.bus.emit('toast', { big: `${want.toUpperCase()} FIXED`, small: `${this.faultIdx} of 6` });
      if (this.faultIdx >= FAULTS.length) { this.endShift(true); return; }
    }
    const body = `Fault ${this.faultIdx + 1}/6: ${want} — A/D pick [${PARTS[this.sel]}] · hold E (${this.hold.toFixed(1)}/2 s) · ${Math.max(0, Math.ceil(this.shiftLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.hold / 2 * 100).toFixed(1)}%`;
    if (this.shiftLeft <= 0 || Math.hypot(this.game.player.position.x - this.shiftStartX, this.game.player.position.z - this.shiftStartZ) > 7) this.endShift(this.shiftLeft <= 0);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#1f8a8a' });
    if (this.game.time < this.hintUntil) this.game.frameBlips.push({ x: this.hintX, z: this.hintZ, color: '#ffd76a', size: 1.6 });
    // keep the player standing on the deck while on the terrace
    if (this.onTerrace) {
      if (Math.abs(p.x - CX) > W / 2 - 0.4 || Math.abs(p.z - CZ) > D / 2 - 0.4) this.teleport(this.stairTop.x, DECK, this.stairTop.z + 1.2);
      else if (p.y > 3) this.game.player.body.setTranslation({ x: p.x, y: DECK + Player.HALF_H + Player.RADIUS, z: p.z }, true);
    }
    if (this.shiftLeft > 0) { this.updateShift(dt); this.hint.style.opacity = '0'; return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    // nearest interactable
    let act: string | null = null;
    if (this.onTerrace) {
      if (this.dist(this.grill.x, this.grill.z) < 2.4) act = this.game.time < this.grillUntil ? 'grillCd' : 'grill';
      else if (this.dist(this.stairTop.x, this.stairTop.z) < 2.4) act = 'stairsDown';
    } else {
      if (this.dist(this.desk.x, this.desk.z + 1.1) < 2.4) act = 'desk';
      else if (this.dist(this.lift.x, this.lift.z + 1.3) < 2.4) act = 'lift';
      else if (this.dist(this.stairBase.x, this.stairBase.z) < 2.4) act = 'stairsUp';
      else if (this.rented() && this.dist(this.bed0.x, this.bed0.z) < 2.6) act = 'sleep';
      else if (this.neighbours.some((n) => n.model.object.visible && this.dist(n.model.object.position.x, n.model.object.position.z) < 2.3)) act = 'chat';
      else if (this.dist(this.bed0.x, this.bed0.z) < 2.6) act = 'bedLocked';
    }
    const labels: Record<string, string> = {
      desk: this.rented() ? `RENTED — flat held for ${Math.max(0, Math.ceil((this.rentUntil - this.game.time) / 60))} min` : `E — Rent a flat · ${RENT} dollars · 8 in-game hours`,
      lift: 'E — Lift-repair shift (5 min): A/D pick part, hold E to fix 6 faults',
      stairsUp: 'E — Climb to the roof terrace',
      stairsDown: 'E — Climb down',
      sleep: 'E — Sleep 8 hours (heal to full)',
      bedLocked: 'E — Rent a flat at the desk first',
      chat: this.game.time < this.chatUntil ? 'Neighbour: chat again later' : 'E — Chat with a neighbour (job hint)',
      grill: 'E — Barbecue · 8 dollars · +20 health',
      grillCd: 'Grill resting...',
    };
    this.hint.textContent = act ? labels[act] : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!act || !this.game.input.pressed('KeyE')) return;
    if (act === 'desk' && !this.rented()) {
      if (this.game.player.cash < RENT) this.game.bus.emit('toast', { big: 'PALM COURT', small: `Rent is ${RENT} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -RENT, reason: 'palm court rent' });
        this.rentUntil = this.game.time + RENT_SECS;
        try { localStorage.setItem('havocbay-palmcourt', JSON.stringify({ until: this.rentUntil })); } catch {}
        this.game.bus.emit('toast', { big: 'FLAT RENTED', small: 'Sleep in flat 1 to skip 8 hours' });
      }
    } else if (act === 'lift') {
      this.shiftLeft = 300; this.faultIdx = 0; this.sel = 0; this.hold = 0;
      this.shiftStartX = p.x; this.shiftStartZ = p.z; this.lastBody = '';
      this.pTitle.textContent = 'LIFT REPAIR'; this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    } else if (act === 'stairsUp') {
      this.onTerrace = true; this.teleport(this.stairTop.x, DECK, this.stairTop.z + 1.2);
      this.game.bus.emit('toast', { big: 'ROOF TERRACE', small: 'String lights, chairs and a grill' });
    } else if (act === 'stairsDown') {
      this.onTerrace = false; this.teleport(this.stairBase.x, FY, this.stairBase.z + 1.6);
    } else if (act === 'sleep' && this.rented()) {
      this.game.gfx.timeOfDay = (this.game.gfx.timeOfDay + 8) % 24;
      this.game.player.health = 100;
      this.game.bus.emit('toast', { big: 'SLEPT 8 HOURS', small: 'Rested and ready' });
    } else if (act === 'chat' && this.game.time >= this.chatUntil) {
      this.chatUntil = this.game.time + 600;
      const j = JOBS[Math.floor(Math.random() * JOBS.length)];
      this.hintX = j[0]; this.hintZ = j[1]; this.hintUntil = this.game.time + 600;
      this.game.bus.emit('toast', { big: 'NEIGHBOUR CHAT', small: `Jobs near ${j[2]} — gold blip for 10 min` });
    } else if (act === 'grill' && this.game.time >= this.grillUntil) {
      if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'GRILL', small: 'Barbecue is 8 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -8, reason: 'terrace barbecue' });
        this.game.player.health = Math.min(100, this.game.player.health + 20);
        this.grillUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'BBQ', small: '+20 health' });
      }
    }
  }
}
