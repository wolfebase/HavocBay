/**
 * S142 - The Bayline Bus Depot: a 24 x 14 m walk-in depot hall at block centre
 * (-369, -41), north door at (-369, -48) facing -z. Room / INTERIORS pattern
 * (id 'busdepot'), so InteriorLife opens the door and portal-culls it.
 * Inside: an open yard bay with 2 parked 'bus' vehicles (VEHICLE_SPECS kind
 * 'bus', spawned by game.spawnVehicle), a lift pit, 3 workbenches, a parts
 * rack of 12 instanced crates, a dispatch-board wall, a drivers lounge with
 * 4 tables and a fuel pump outside the door. 2 mechanics, 1 dispatcher and
 * 8 drivers. DO: E at a workbench for a 5-minute repair shift (6 jobs, A/D
 * pick brake / clutch / cooling, hold E 2 s, wrong part resets that job),
 * E at the dispatch board for a 4-minute shift (6 buses, A/D pick
 * Crown Heights / Neon Strip / Docks / Sunset Shore, hold E 1 s), E at the
 * lounge for an 8 dollar coffee (+20 HP, 30 s cooldown). Open 05:00-23:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = -41;
const W = 24, D = 14, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const CONC = 0x9a9aa0, CONC_D = 0x83838c, STEEL = 0x9aa2a8, STEEL_D = 0x5c646c;
const WOOD = 0x8a6238, WOOD_D = 0x6b4a28, CREAM = 0xf0ead8, YELLOW = 0xe8b93a;
const TEAL = 0x2a7f8f, ORANGE = 0xd97a12, RED = 0xc23a32, GREEN = 0x5aa85a, BLUE = 0x4a7fb8, WHITE = 0xf6f8f6;
const PARTS = ['BRAKE', 'CLUTCH', 'COOLING'];
const PART_COL = [RED, YELLOW, BLUE];
const ROUTES = ['CROWN HEIGHTS', 'NEON STRIP', 'DOCKS', 'SUNSET SHORE'];
const ROUTE_COL = [YELLOW, ORANGE, TEAL, GREEN];
const REPAIR_TIME = 300, DISPATCH_TIME = 240, SHIFT_N = 6;

interface Person { model: CharacterModel; phase: number; kind: 'mechanic' | 'dispatcher' | 'driver'; }
interface Bench { x: number; z: number; }

export class RoomBusDepot implements System {
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pFill: HTMLDivElement; private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private benches: Bench[] = [];
  private board = { x: this.X(8.4), z: this.Z(HD - 0.9) };
  private lounge = { x: this.X(-4.5), z: this.Z(3.6) };
  private buses = 0;
  private mode: 'repair' | 'dispatch' | null = null;
  private mLeft = 0; private idx = 0; private sel = 0; private targets: number[] = [];
  private holdT = 0; private holdNeed = 2; private startX = 0; private startZ = 0; private done = 0;
  private coffeeCd = 0;
  private visible = false; private dimmed = false; private lastBody = '';
  private readonly dummy = new THREE.Object3D(); private readonly col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).busDepot = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:520px;background:rgba(16,22,24,.93);border:1px solid #e8b93a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(232,185,58,.35)';
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffe9a8;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#b8861d,#ffe9a8)';
    this.pMark = document.createElement('div'); this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a220e;border:1px solid #e8b93a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build(); this.buildPeople(); this.spawnBuses();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, drivers: this.people.filter((p) => p.kind === 'driver').length,
      repairing: this.mode, dispatching: this.mode === 'dispatch', buses: this.buses, benches: this.benches.length,
      idx: this.idx, sel: this.sel, done: this.done, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; } private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 5 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'busdepot-root'; this.game.gfx.scene.add(root);
    const r = new Room('Busdepot', this.game.world, root, 0xffe2b8);
    this.room = r; const k = r.kit;
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1.0, 0.02, 1.0, (i + j) % 2 ? CONC : CONC_D, 0, 0, 4);
    // north wall with a real 2.2 m doorway gap at CX, side walls, south wall
    k.box(this.X(-HW / 2 - 0.55), FY, this.Z(-HD), HW - 1.1, H, 0.15, STEEL_D); r.solid(this.X(-HW / 2 - 0.55), FY, this.Z(-HD), (HW - 1.1) / 2, H / 2, 0.08);
    k.box(this.X(HW / 2 + 0.55), FY, this.Z(-HD), HW - 1.1, H, 0.15, STEEL_D); r.solid(this.X(HW / 2 + 0.55), FY, this.Z(-HD), (HW - 1.1) / 2, H / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(CX, FY + 2.4, this.Z(-HD), 1.6, H - 2.4, 0.15, STEEL_D); r.solid(CX, FY + 2.4, this.Z(-HD), 0.8, (H - 2.4) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e4da, true);
    for (const u of [-8, -3, 2, 7]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);
    for (const [u, v] of [[-6, 0], [0, -2], [6, 0]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, STEEL_D, 3.6);
    this.buildBenches(r); this.buildLift(r); this.buildParts(r); this.buildBoard(r); this.buildLounge(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xe8b93a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(-4.2), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Busdepot@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    // exterior: roof shell, fuel pump outside the door, neon-ish sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.14, D + 0.3, 0x3a4a52);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.14, CZ, 0.2, 0.5, D + 0.3, STEEL_D); ex.box(CX, FY + H + 0.14, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, STEEL_D); }
    const fx = CX + 4.5, fz = this.Z(-HD - 2.2);
    ex.box(fx, FY, fz, 0.8, 1.35, 0.55, RED); ex.box(fx, FY + 1.42, fz, 0.84, 0.06, 0.6, STEEL);
    ex.lump(fx, FY + 1.1, fz - 0.3, 0.08, 0.12, 0.05, 0xff5544, 0, 1.6);
    ex.box(fx + 0.45, FY + 0.6, fz, 0.06, 0.7, 0.06, STEEL_D);
    roomShell(r, ex, 0x5c646c);
    ex.flush(r.ext, 'busdepot-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 84, (g) => {
      g.fillStyle = '#1a1c22'; g.fillRect(0, 0, 760, 84);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffe9a8'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8'; g.fillText('BAYLINE BUS DEPOT', 380, 44);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.32), this.signMat);
    sign.position.set(CX, FY + H + 0.66, this.Z(-HD) - 0.14); sign.name = 'busdepot-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
    // south window: glass + impostor
    pane(r.ext, this.X(-6), FY + 1.1, this.Z(HD), 4.4, 1.5, 0.03, 'busdepot-glass');
    r.window(this.X(-6), FY + 1.6, this.Z(HD), 0, 1, 2.2);
    r.impostor(glowPanel(this.X(-6), FY + 1.1, this.Z(HD + 0.2), 4.4, 1.5, 0.03, 0xffd9a0, 'busdepot-impostor'));
  }

  private spawnBuses() {
    // Parked 'bus' vehicles in the yard bay along the east and west walls.
    // Wrapped: a spawn failure must never kill the room; the hall still works.
    for (const [x, z] of [[this.X(-10.2), CZ], [this.X(10.2), CZ]] as [number, number][]) {
      try {
        const v = this.game.spawnVehicle('bus', new THREE.Vector3(x, 0.9, z), 0, 0x2a7f8f);
        v.input.handbrake = true; v.driver = null; this.buses++;
      } catch (e) { console.warn('busdepot: bus spawn failed', e); }
    }
  }

  private buildBenches(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(3.0, 0.12, 1.2);
    const inst = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.6, metalness: 0.3, emissive: 0xffe2b8, emissiveIntensity: 0.04 }), 3);
    for (let i = 0; i < 3; i++) {
      const b = { x: this.X(-6 + i * 6), z: this.Z(-4.6) }; this.benches.push(b);
      this.dummy.position.set(b.x, FY + 0.95, b.z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      inst.setMatrixAt(i, this.dummy.matrix); inst.setColorAt(i, this.col.setHex(STEEL));
      for (const dx of [-1.3, 1.3]) { k.box(b.x + dx, FY, b.z, 0.12, 0.9, 1.0, STEEL_D); k.box(b.x + dx, FY + 0.45, b.z - 0.45, 0.1, 0.9, 0.08, STEEL_D); }
      for (let t = 0; t < 3; t++) k.lump(b.x - 1 + t * 1.0, FY + 1.08, b.z + 0.1, 0.16, 0.09, 0.12, PART_COL[t], 0, 0.8);
      k.box(b.x + 1.2, FY + 1.15, b.z - 0.35, 0.5, 0.3, 0.3, WOOD_D, 0, 0.2);
      r.solid(b.x, FY, b.z, 1.5, 0.5, 0.6); r.look(b.x, FY, b.z + 1.5, Math.PI);
    }
    inst.name = 'busdepot-benches'; inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
  }

  private buildLift(r: Room) {
    const k = r.kit; const cx = this.X(0), cz = this.Z(-1.2);
    k.box(cx, FY - 0.45, cz, 4.2, 0.1, 2.2, 0x22262c);
    k.box(cx - 2.2, FY, cz, 0.15, 1.5, 2.3, YELLOW); k.box(cx + 2.2, FY, cz, 0.15, 1.5, 2.3, YELLOW);
    for (const dx of [-2.2, 2.2]) for (const dz of [-1, 1]) k.lump(cx + dx, FY + 1.6, cz + dz, 0.09, 0.09, 0.09, 0xffaa33, 0, 1.4);
    k.prism(cx, FY + 1.85, cz, 0.3, 0.18, YELLOW, 6);
    r.solid(cx - 2.2, FY, cz, 0.1, 0.8, 1.15); r.solid(cx + 2.2, FY, cz, 0.1, 0.8, 1.15);
    r.look(cx, FY, cz + 2.0, Math.PI);
  }

  private buildParts(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(0.7, 0.45, 0.5);
    const inst = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.7, metalness: 0.2, emissive: 0xffe2b8, emissiveIntensity: 0.03 }), 12);
    for (let i = 0; i < 12; i++) {
      const x = this.X(-10.6), z = this.Z(-4.6 + Math.floor(i / 4) * 2.2), y = FY + 0.5 + (i % 4) * 0.55;
      this.dummy.position.set(x, y, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      inst.setMatrixAt(i, this.dummy.matrix); inst.setColorAt(i, this.col.setHex([0xb5651d, 0x4a7fb8, 0x8a8a8a, 0xd97a12][i % 4]));
      if (i % 4 === 0) k.box(x, FY + 0.28, z - 0.6, 0.1, 2.6, 0.1, STEEL_D);
    }
    inst.name = 'busdepot-crates'; inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    k.box(this.X(-10.6), FY, this.Z(0.4), 0.1, 2.2, 6.0, STEEL_D);
    r.solid(this.X(-10.6), FY, this.Z(0.4), 0.1, 1.1, 3.0); r.look(this.X(-9.4), FY, this.Z(0.4), Math.PI / 2);
  }

  private buildBoard(r: Room) {
    const k = r.kit; const x = this.board.x, z = this.board.z;
    k.box(x, FY + 1.7, z, 7.4, 2.2, 0.12, WOOD_D);
    k.box(x, FY + 1.7, z - 0.08, 6.8, 1.9, 0.06, 0x1c2a30);
    for (let i = 0; i < 4; i++) {
      k.box(x - 2.4 + i * 1.6, FY + 2.05, z - 0.12, 1.35, 0.34, 0.04, ROUTE_COL[i], 0, 1.0);
      k.box(x - 2.4 + i * 1.6, FY + 1.35, z - 0.12, 1.35, 0.5, 0.04, [0x8a8a8a, 0x5aa85a, 0x4a7fb8, 0xe8b93a][i], 0, 0.5);
    }
    k.box(x - 3.0, FY, z + 0.2, 0.12, 1.1, 0.12, STEEL_D); k.box(x + 3.0, FY, z + 0.2, 0.12, 1.1, 0.12, STEEL_D);
    r.solid(x, FY, z + 0.2, 3.7, 0.55, 0.1); r.look(x, FY, z - 1.3, 0);
  }

  private buildLounge(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 4; i++) {
      const x = this.X(-7.5 + (i % 2) * 6), z = this.Z(3.6 + Math.floor(i / 2) * 2.4);
      k.box(x, FY + 0.74, z, 1.7, 0.08, 1.1, WOOD); k.box(x, FY + 0.35, z, 0.1, 0.7, 0.1, STEEL_D);
      for (const dx of [-1.1, 1.1]) k.lump(x + dx, FY + 0.55, z + 0.7, 0.28, 0.45, 0.28, [ORANGE, TEAL, BLUE, RED][i], 0, 0.2);
      r.solid(x, FY, z, 0.85, 0.4, 0.55); r.look(x, FY, z - 1.4, Math.PI);
    }
    k.box(this.lounge.x, FY, this.Z(5.6), 3.4, 0.9, 1.0, WOOD_D); k.box(this.lounge.x, FY + 0.95, this.Z(5.6), 3.4, 0.08, 1.05, YELLOW, 0, 0.3);
    k.lump(this.lounge.x - 0.8, FY + 1.15, this.Z(5.6), 0.12, 0.16, 0.12, WHITE, 0, 1.2);
    r.look(this.lounge.x, FY, this.Z(4.4), Math.PI);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.17 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.41, kind });
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.benches[0].x, this.benches[0].z + 1.6, Math.PI, 'mechanic');
    this.person(MODELS.man, false, this.benches[1].x, this.benches[1].z + 1.6, Math.PI, 'mechanic');
    this.person(MODELS.woman, true, this.board.x, this.board.z - 1.8, 0, 'dispatcher');
    const spots: [number, number, number][] = [[-4.5, 3.6, Math.PI], [-1.5, 4.0, Math.PI], [-7.5, 5.0, Math.PI], [-1.5, 6.0, Math.PI], [2.5, 4.8, -0.7], [6.5, -2.5, -Math.PI / 2], [-2, -1.0, 0.8], [5.5, 2.2, -2.4]];
    spots.forEach(([u, v, yaw], i) => this.person(i % 2 ? MODELS.man : MODELS.woman, i % 2 === 0, this.X(u), this.Z(v), yaw, 'driver'));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open; if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      o.rotation.y += (Math.sin(t * 0.5 + p.phase) * 0.35 - (o.rotation.y - Math.round(o.rotation.y / Math.PI) * Math.PI)) * dt * 0.4;
      if (p.kind === 'mechanic') o.position.y = FY + Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.05;
    }
  }

  private show(title: string) {
    this.pTitle.textContent = title; this.pMark.style.display = 'block';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private endShift(pay: boolean) {
    if (pay) {
      const frac = Math.max(0, this.mLeft / (this.mode === 'dispatch' ? DISPATCH_TIME : REPAIR_TIME));
      const base = this.mode === 'dispatch' ? 150 : 180, span = this.mode === 'dispatch' ? 150 : 170;
      const gain = base + Math.round(span * frac);
      this.game.bus.emit('cash', { amount: gain, reason: this.mode === 'dispatch' ? 'bus dispatch shift' : 'bus depot repair shift' });
      this.game.bus.emit('toast', { big: this.mode === 'dispatch' ? 'DISPATCH DONE' : 'REPAIRS DONE', small: `6 ${this.mode === 'dispatch' ? 'buses sent' : 'jobs fixed'} - +${gain} dollars` });
    } else if (this.mode) this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the yard is still waiting' });
    this.mode = null; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private startShift(mode: 'repair' | 'dispatch') {
    this.mode = mode; this.mLeft = mode === 'dispatch' ? DISPATCH_TIME : REPAIR_TIME;
    this.idx = 0; this.sel = 0; this.done = 0; this.holdT = 0; this.holdNeed = mode === 'dispatch' ? 1 : 2;
    this.startX = mode === 'dispatch' ? this.board.x : this.benches[0].x;
    this.startZ = mode === 'dispatch' ? this.board.z : this.benches[0].z;
    this.targets = []; for (let i = 0; i < SHIFT_N; i++) this.targets.push(Math.floor(Math.random() * (mode === 'dispatch' ? 4 : 3)));
    this.show(mode === 'dispatch' ? 'DISPATCH SHIFT' : 'REPAIR SHIFT');
    this.pBody.textContent = mode === 'dispatch' ? 'Send 6 buses to the right routes' : 'Fix 6 bus jobs in order';
  }

  private updateShift(dt: number) {
    const isDispatch = this.mode === 'dispatch';
    const maxSel = isDispatch ? 4 : 3;
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + maxSel - 1) % maxSel;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % maxSel;
    const tx = isDispatch ? this.board.x : this.benches[this.idx % this.benches.length].x;
    const tz = isDispatch ? this.board.z : this.benches[this.idx % this.benches.length].z;
    if (this.dist(tx, tz) < 3 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= this.holdNeed) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) { this.idx++; this.done++; if (this.idx >= SHIFT_N) { this.endShift(true); return; } }
        else { this.game.shake += 0.01; this.game.bus.emit('toast', { big: 'WRONG CHOICE', small: isDispatch ? `That bus needs ${ROUTES[this.targets[this.idx]]} - reset` : `That job needs ${PARTS[this.targets[this.idx]]} - reset` }); }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const labels = isDispatch ? ROUTES : PARTS;
    const body = `${isDispatch ? 'BUS' : 'JOB'} ${this.idx + 1}/${SHIFT_N} - needs ${labels[this.targets[this.idx]]} (A/D pick: ${labels[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT / this.holdNeed * 100)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / SHIFT_N * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / this.holdNeed * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endShift(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#e8b93a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    this.coffeeCd = Math.max(0, this.coffeeCd - dt);
    if (this.mode) {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 13 || this.game.player.vehicle) { this.endShift(false); return; }
      this.updateShift(dt); return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE BUS DEPOT - CLOSED (05:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return;
    }
    const nearBench = this.benches.some((b) => this.dist(b.x, b.z) < 3);
    const nearBoard = this.dist(this.board.x, this.board.z) < 3.2;
    const nearLounge = this.dist(this.lounge.x, this.Z(4.4)) < 3;
    this.hint.textContent = nearBench ? 'E - Repair shift: 6 jobs, 180-350 dollars'
      : nearBoard ? 'E - Dispatch shift: 6 buses, 150-300 dollars'
      : nearLounge ? (this.coffeeCd > 0 ? `Coffee ready in ${Math.ceil(this.coffeeCd)} s` : 'E - Coffee: 8 dollars, +20 HP') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBench) this.startShift('repair');
    else if (nearBoard) this.startShift('dispatch');
    else if (nearLounge && this.coffeeCd <= 0) {
      if (this.game.player.cash < 8) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Coffee costs 8 dollars' }); return; }
      this.game.bus.emit('cash', { amount: -8, reason: 'depot coffee' });
      this.heal(20); this.coffeeCd = 30;
      this.game.bus.emit('toast', { big: 'FRESH COFFEE', small: 'Drivers lounge brew - +20 HP' });
    }
  }
}
