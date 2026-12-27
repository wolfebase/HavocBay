/**
 * S124 - Sunset Board Shaper: an 18 x 12 m walk-in surfboard workshop at block centre (222, 460) on
 * Sunset Shore, south door at (222, 466) facing +z. Built on the Room / INTERIORS pattern (id
 * 'boardshaper'), so InteriorLife opens the door and portal-culls the room. Inside: a shaping bench
 * with a planer, a resin lab, a glassing bench, a fin drawer, a wax bench and a hanging board wall
 * with 6 racks of blanks, with 2 shapers and 5 surfers. DO: E at the shaping bench for a 5-minute
 * shift (A/D pick length / curve / fin count, hold E 2 s, shape 6 blanks in order), E at a rack to
 * rent a shaped board for 12 dollars and ride the break at (222, 0, 560) through 3 wind gates, and
 * E at the wax bench for a 5 dollar wax (+10 HP). Open 08:00-19:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { waterHeight } from '../entities/Boat';
import { Player } from '../entities/Player';

const CX = 222, CZ = 460;
const W = 18, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a42, WOOD2 = 0x7d5432, WOOD_D = 0x5d3f22, DARK = 0x22262c, TEAL = 0x14a8a0;
const CORAL = 0xff5a3a, SAND = 0xe8d9b0, SAND2 = 0xdfcda3, SKY = 0x7fd8e8, WHITE = 0xf2f0e8;
const AMBER = 0xd99a2b, RESIN = 0x2a8a6a, BLUE = 0x3a6db0, PINK = 0xd86a9a, GREEN = 0x4a9a52, GOLD = 0xffd23f;
const SPECS = ["5'8 single", "6'2 twin", "6'10 thruster", "5'8 twin", "6'2 thruster", "6'10 single"];
const SHIFT_TIME = 300, SHIFT_N = 6, RENT_PRICE = 12, RIDE_TIME = 60, WAX_PRICE = 5;
const BREAK_Z = 560, SAND_Z = 500;
const GATE_X = [-12, 10, -8], GATE_Z = [548, 536, 524];

interface Person { model: CharacterModel; phase: number; kind: 'shaper' | 'glassing' | 'browse' | 'wax'; }

export class RoomBoardShaper implements System {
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
  private customers: CharacterModel[] = [];
  private benchPos = { x: CX - 6.5, z: CZ - 4.6 };
  private waxPos = { x: CX + 5.8, z: CZ + 4.2 };
  private racks: { x: number; z: number }[] = [];
  private boardMesh = new THREE.Group();
  private mode: 'none' | 'shape' = 'none';
  private mLeft = 0; private idx = 0; private sel = 0; private targets: number[] = [];
  private holdT = 0; private startX = 0; private startZ = 0; private shaped = 0;
  private waxReady = 0;
  private riding = false; private rideT = 0; private lean = 0; private wavePhase = 0;
  private rideX = CX; private rideZ = BREAK_Z; private gateIdx = 0; private gatesHit = 0;
  private visible = false; private dimmed = false; private lastBody = '';

  constructor(private game: Game) {
    (game as any).boardshaper = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(10,30,32,.93);border:1px solid #14a8a0;border-radius:10px;padding:12px 16px;color:#d8fbff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(20,168,160,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#a8f0ea;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#14a8a0,#a8f0ea)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#082028;border:1px solid #14a8a0;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, shaped: this.shaped, surfers: this.customers.length,
      shaping: this.mode === 'shape', riding: this.riding, gates: this.gatesHit, gateIdx: this.gateIdx,
      idx: this.idx, sel: this.sel, target: this.targets[this.idx] ?? -1, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'boardshaper-root'; this.game.gfx.scene.add(root);
    const r = new Room('Boardshaper', this.game.world, root, 0xd8fbff);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD : WOOD2, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x3d7a84);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x2f6a74); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * 5.75), FY, this.Z(HD), 6.5, H, 0.15, 0x3d7a84); r.solid(this.X(s * 5.75), FY, this.Z(HD), 3.25, H / 2, 0.08); }
    k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, 0x3d7a84);
    r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    for (const u of [-5.5, 5.5]) {
      k.box(this.X(u), FY, this.Z(-HD), 3.2, 1.05, 0.16, 0x2a5a64);
      k.box(this.X(u), FY + 2.55, this.Z(-HD), 3.2, H - 2.55, 0.16, 0x2a5a64);
      k.box(this.X(u), FY + 1.05, this.Z(-HD - 0.05), 3.2, 0.05, 0.05, SKY, 0, 1.4);
      r.window(this.X(u), FY + 1.8, this.Z(-HD), 0, -1, 1.6);
      pane(r.ext, this.X(u), FY + 1.05, this.Z(-HD), 3.2, 1.5, 0.03, 'shaper-glass');
      r.impostor(glowPanel(this.X(u), FY + 1.05, this.Z(-HD - 0.25), 3.2, 1.5, 0.02, 0x7fd8e8, 'shaper-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-6, -1.5, 3, 6.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, DARK, 3.4);
    this.buildBench(r);
    this.buildResinLab(r);
    this.buildGlassing(r);
    this.buildRacks(r);
    this.buildFinDrawer(r);
    this.buildWaxBench(r);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.benchPos.x, y: FY, z: this.benchPos.z + 1, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Boardshaper@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x3d7a84, false, 1);
    ex.flush(r.ext, 'boardshaper-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#06222a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 48px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#14a8a0'; g.shadowBlur = 18; g.fillStyle = '#d8fbff'; g.fillText('SUNSET BOARD SHAPER', 384, 50);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(HD) + 0.14); sign.name = 'boardshaper-sign';
    r.ext.add(sign);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.09, 2.3), mats.std({ color: CORAL, roughness: 0.45 }));
    this.boardMesh.add(board);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.3, 0.4), mats.std({ color: DARK, roughness: 0.5 }));
    fin.position.set(0, -0.1, -1.0); this.boardMesh.add(fin);
    this.boardMesh.visible = false; this.game.gfx.scene.add(this.boardMesh);
  }

  private buildBench(r: Room) {
    const k = r.kit, x = this.benchPos.x, z = this.benchPos.z;
    k.box(x, FY, z, 4.6, 0.85, 1.4, WOOD);
    k.box(x, FY + 0.88, z, 4.7, 0.06, 1.5, WOOD_D);
    k.box(x - 1.2, FY + 0.95, z, 2.3, 0.16, 0.55, SAND, 0, 0.7);
    k.prism(x - 1.2, FY + 1.05, z - 0.2, 0.12, 0.7, GOLD, 8);
    k.box(x + 1.4, FY + 0.95, z, 0.7, 0.5, 0.7, DARK);
    k.lump(x + 1.4, FY + 1.25, z, 0.3, 0.12, 0.2, 0x7fe8ff, 0, 1.6);
    for (let i = 0; i < 3; i++) k.box(x - 1.9 + i * 0.4, FY + 0.95, z + 0.35, 0.25, 0.05, 0.3, [TEAL, CORAL, AMBER][i], 0, 0.7);
    r.solid(x, FY, z, 2.3, 0.45, 0.7);
    r.look(x, FY, z + 1.3, Math.PI);
  }

  private buildResinLab(r: Room) {
    const k = r.kit, x = this.X(-2.6), z = this.Z(-5);
    k.box(x, FY, z, 3.2, 0.85, 1.1, WOOD);
    k.box(x, FY + 0.88, z, 3.3, 0.06, 1.2, WOOD_D);
    for (let i = 0; i < 4; i++) { k.lump(x - 1.2 + i * 0.8, FY + 0.95, z, 0.22, 0.3, 0.22, [RESIN, BLUE, CORAL, AMBER][i], 0, 1.2); k.box(x - 1.2 + i * 0.8, FY + 1.15, z, 0.1, 0.25, 0.1, WHITE, 0, 0.4); }
    k.box(x + 1.2, FY + 0.95, z - 0.2, 0.6, 0.25, 0.4, RESIN, 0, 0.8);
    r.solid(x, FY, z, 1.6, 0.45, 0.55);
    r.look(x, FY, z + 1.3, Math.PI);
  }

  private buildGlassing(r: Room) {
    const k = r.kit, x = this.X(4.6), z = this.Z(-5);
    k.box(x, FY, z, 2.2, 0.85, 1.0, WOOD);
    k.box(x, FY + 0.88, z, 2.3, 0.06, 1.1, WOOD_D);
    k.box(x - 0.3, FY + 0.95, z, 1.7, 0.14, 0.45, WHITE, 0, 0.6);
    k.box(x + 0.8, FY + 0.95, z + 0.2, 0.35, 0.2, 0.35, AMBER, 0, 1.0);
    k.prism(x - 0.5, FY + 0.95, z - 0.2, 0.1, 0.5, GOLD, 8);
    r.solid(x, FY, z, 1.1, 0.45, 0.5);
    r.look(x, FY, z + 1.3, Math.PI);
  }

  private buildRacks(r: Room) {
    const k = r.kit, cols = [0xffe9c8, 0xff5a3a, 0x35c1c9, 0xffd23f, 0xf15bb5, 0x7ad37a, 0xf2f0e8, 0x2f4a6d, CORAL, TEAL, GOLD, BLUE];
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.6 + i * 1.75);
      this.racks.push({ x: this.X(-8.4), z });
      k.box(this.X(-8.7), FY, z, 0.35, 1.5, 1.4, WOOD);
      k.box(this.X(-8.7), FY + 1.5, z, 0.35, 0.08, 1.4, WOOD2);
      k.box(this.X(-8.55), FY + 0.35, z - 0.6, 0.12, 0.7, 0.12, DARK);
      k.box(this.X(-8.55), FY + 0.35, z + 0.6, 0.12, 0.7, 0.12, DARK);
      r.solid(this.X(-8.7), FY, z, 0.2, 0.75, 0.7);
    }
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    const blanks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 2.3, 0.55), mats.std({ roughness: 0.5 }), 12);
    for (let i = 0; i < 12; i++) {
      const rack = this.racks[i % 6];
      dummy.position.set(this.X(-8.45), FY + 1.25, rack.z + (i < 6 ? -0.25 : 0.25));
      dummy.rotation.set(0, 0, 0.06); dummy.scale.setScalar(1); dummy.updateMatrix();
      blanks.setMatrixAt(i, dummy.matrix); blanks.setColorAt(i, col.setHex(i % 6 ? SAND : cols[i]));
    }
    blanks.name = 'boardshaper-blanks'; blanks.instanceMatrix.needsUpdate = true;
    if (blanks.instanceColor) blanks.instanceColor.needsUpdate = true;
    r.group.add(blanks);
    const hanging = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 2.3, 0.14), mats.std({ roughness: 0.45 }), 8);
    for (let i = 0; i < 8; i++) {
      dummy.position.set(this.X(8.5), FY + 1.7, this.Z(-4.5 + i * 1.3));
      dummy.rotation.set(0, Math.PI / 2, 0.1); dummy.scale.setScalar(1); dummy.updateMatrix();
      hanging.setMatrixAt(i, dummy.matrix); hanging.setColorAt(i, col.setHex(cols[i]));
    }
    hanging.name = 'boardshaper-wall'; hanging.instanceMatrix.needsUpdate = true;
    if (hanging.instanceColor) hanging.instanceColor.needsUpdate = true;
    r.group.add(hanging);
    for (const rack of this.racks) r.look(rack.x + 1.1, FY, rack.z, Math.PI / 2);
  }

  private buildFinDrawer(r: Room) {
    const k = r.kit, x = this.X(6.5), z = this.Z(3.8);
    k.box(x, FY, z, 2.4, 1.1, 1.0, WOOD);
    for (let i = 0; i < 5; i++) { k.box(x - 0.9 + i * 0.45, FY + 1.15, z, 0.32, 0.3, 0.5, [WHITE, CORAL, TEAL, GOLD, PINK][i], 0, 0.5); }
    r.solid(x, FY, z, 1.2, 0.55, 0.5);
    r.look(x, FY, z - 1.3, 0);
  }

  private buildWaxBench(r: Room) {
    const k = r.kit, x = this.waxPos.x, z = this.waxPos.z;
    k.box(x, FY, z, 2.8, 0.85, 1.1, WOOD);
    k.box(x, FY + 0.88, z, 2.9, 0.06, 1.2, WOOD_D);
    k.box(x - 0.6, FY + 0.95, z, 1.6, 0.14, 0.5, GOLD, 0, 0.8);
    for (let i = 0; i < 4; i++) k.lump(x + 0.7 + i * 0.15, FY + 0.95, z - 0.2, 0.12, 0.12, 0.12, [WHITE, TEAL, CORAL, AMBER][i], 0, 1.0);
    r.solid(x, FY, z, 1.4, 0.45, 0.55);
    r.look(x, FY, z - 1.3, 0);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.benchPos.x - 1.2, this.benchPos.z + 1.1, Math.PI, 'shaper');
    this.person(MODELS.woman, true, this.X(4.6), this.Z(-3.8), Math.PI, 'glassing');
    this.person(MODELS.man, false, this.X(-6.8), this.Z(-1), Math.PI / 2, 'browse');
    this.person(MODELS.woman, true, this.X(6.9), this.Z(0.5), -Math.PI / 2, 'browse');
    this.person(MODELS.man, false, this.X(-3), this.Z(2.5), Math.PI, 'wax');
    this.person(MODELS.woman, true, this.X(1.4), this.Z(1), Math.PI, 'wax');
    this.customers = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open; if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'shaper') o.rotation.y = Math.PI + Math.sin(t * 0.9 + p.phase) * 0.35;
      else if (p.kind === 'glassing') o.rotation.y = Math.PI + Math.sin(t * 0.6 + p.phase) * 0.2;
      else if (p.kind === 'wax') o.rotation.y = Math.sin(t * 0.5 + p.phase) * 0.25;
      else o.rotation.y = (p.phase > 3 ? -Math.PI / 2 : Math.PI / 2) + Math.sin(t * 0.5 + p.phase) * 0.15;
    }
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private endShift(pay: boolean) {
    if (this.mode === 'shape' && pay) {
      const gain = 150 + Math.round(150 * Math.max(0, this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'board shaper shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `6 blanks shaped - +${gain} dollars` });
    } else if (this.mode === 'shape') this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'The planer waits for a steadier hand' });
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateShape(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + SPECS.length - 1) % SPECS.length;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % SPECS.length;
    if (this.dist(this.benchPos.x, this.benchPos.z) < 3.2 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.shaped++;
          if (this.idx >= SHIFT_N) { this.endShift(true); return; }
        } else { this.game.shake += 0.01; this.game.bus.emit('toast', { big: 'WRONG SPEC', small: `This blank needs ${SPECS[this.targets[this.idx]]} - the planer stops` }); }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 3);
    const body = `BLANK ${this.idx + 1}/${SHIFT_N} - needs ${SPECS[this.targets[this.idx]]} (A/D pick: ${SPECS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / SHIFT_N * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endShift(false);
  }

  private startRide() {
    if (this.game.player.cash < RENT_PRICE) { this.game.bus.emit('toast', { big: 'BOARD SHAPER', small: `A shaped board rental is ${RENT_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -RENT_PRICE, reason: 'shaped board rental' });
    this.riding = true; this.rideT = 0; this.lean = 0; this.wavePhase = 0; this.gateIdx = 0; this.gatesHit = 0;
    this.rideX = CX; this.rideZ = BREAK_Z;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(CX, -0.6, BREAK_Z));
    this.boardMesh.visible = true;
    this.pTitle.textContent = 'RIDING THE BREAK'; this.show('RIDING THE BREAK', false);
    this.pBody.textContent = 'A/D to fight the wave - thread the 3 gold gates';
    this.game.bus.emit('toast', { big: 'SHAPED AND READY', small: 'Ride 3 wind gates at the break for 150-350 dollars' });
  }

  private endRide(wipe: boolean) {
    this.riding = false; this.boardMesh.visible = false;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, SAND_Z));
    this.panel.style.display = 'none'; this.lastBody = '';
    if (wipe) this.game.bus.emit('toast', { big: 'WIPEOUT!', small: 'The rental is gone - back on the sand' });
    else if (this.gateIdx >= 3) {
      const gain = 150 + Math.round(200 * Math.max(0, 1 - this.rideT / RIDE_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'break ride' });
      this.game.bus.emit('toast', { big: 'ALL GATES CLEARED!', small: `Clean ride - +${gain} dollars` });
    } else this.game.bus.emit('toast', { big: 'RIDE OVER', small: `Cleared ${this.gatesHit}/3 gates - no prize` });
  }

  private updateRide(dt: number) {
    this.rideT += dt; this.wavePhase += dt;
    if (this.game.input.pressed('KeyA')) this.lean -= 0.45;
    if (this.game.input.pressed('KeyD')) this.lean += 0.45;
    this.lean += Math.sin((this.wavePhase * Math.PI * 2) / 3) * 1.35 * dt;
    this.lean *= Math.exp(-dt * 0.35);
    const prevZ = this.rideZ; this.rideZ -= 4.5 * dt;
    this.rideX = CX + this.lean * 1.2;
    if (this.gateIdx < 3 && prevZ > GATE_Z[this.gateIdx] && this.rideZ <= GATE_Z[this.gateIdx]) {
      if (Math.abs(this.rideX - (CX + GATE_X[this.gateIdx])) < 3.2) {
        this.gatesHit++; this.game.bus.emit('toast', { big: 'GATE CLEARED!', small: `${this.gatesHit}/3 wind gates - keep carving` });
      } else this.game.bus.emit('toast', { big: 'GATE MISSED', small: `Aim for ${GATE_X[this.gateIdx] > 0 ? 'the right' : 'the left'} at the gold gate` });
      this.gateIdx++;
    }
    const wh = waterHeight(this.rideX, this.rideZ, this.game.time);
    const feet = wh - 1.05 + Math.sin(this.game.time * 2.1) * 0.03;
    this.game.player.body.setTranslation({ x: this.rideX, y: feet + Player.HALF_H + Player.RADIUS, z: this.rideZ }, true);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.position.set(this.rideX, feet, this.rideZ);
    this.game.player.facing = Math.PI;
    this.boardMesh.position.set(this.rideX, wh + 0.12, this.rideZ);
    this.boardMesh.rotation.set(0, Math.PI, this.lean * 0.5);
    const body = `A/D to fight the wave - gates ${this.gatesHit}/3 (next ${this.gateIdx < 3 ? (GATE_X[this.gateIdx] > 0 ? 'RIGHT' : 'LEFT') : 'done'}) - ${this.rideT.toFixed(1)} s - ${Math.max(0, Math.round(BREAK_Z - this.rideZ))} m ridden`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(1 - Math.min(1, Math.abs(this.lean))) * 100}%`;
    this.pMark.style.left = `${(this.lean * 50 + 50).toFixed(1)}%`;
    if (Math.abs(this.lean) > 1) this.endRide(true);
    else if (this.gateIdx >= 3) this.endRide(false);
    else if (this.rideT >= RIDE_TIME) this.endRide(false);
    else if (this.game.input.pressed('KeyE')) this.endRide(false);
  }

  private buyWax() {
    if (this.game.time < this.waxReady) return;
    if (this.game.player.cash < WAX_PRICE) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A wax costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -WAX_PRICE, reason: 'board shaper wax' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.waxReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'FRESH WAX', small: '+10 HP - boards glide, life feels faster' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#14a8a0' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.riding) { this.updateRide(dt); return; }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 14) { this.endShift(false); return; }
      this.updateShape(dt); return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'SUNSET BOARD SHAPER - CLOSED (08:00-19:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z) < 3;
    const nearWax = this.dist(this.waxPos.x, this.waxPos.z) < 2.8;
    let nearRack = false;
    for (const rack of this.racks) if (this.dist(rack.x + 1.1, rack.z) < 2.3) { nearRack = true; break; }
    this.hint.textContent = nearBench ? 'E - Shaping shift: shape 6 blanks, 150-300 dollars'
      : nearRack ? (this.game.player.cash < RENT_PRICE ? 'Board rental needs 12 dollars' : `E - Rent a shaped board: 12 dollars, 3 wind gates`)
      : nearWax ? (this.game.time < this.waxReady ? 'Wax restocking...' : 'E - Wax: 5 dollars, +10 HP') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBench) {
      this.mode = 'shape'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = this.benchPos.x; this.startZ = this.benchPos.z;
      this.targets = []; for (let i = 0; i < SHIFT_N; i++) this.targets.push(Math.floor(Math.random() * SPECS.length));
      this.show('SHAPING SHIFT', true); this.pBody.textContent = 'Shape 6 blanks in order';
    } else if (nearRack) this.startRide();
    else if (nearWax) this.buyWax();
  }
}
