/**
 * S140 - The Bayline Pet Hotel and grooming parlour: a 22 x 13 m walk-in at block centre
 * (205, 287), north door at (205, 279) facing -z. Room / INTERIORS pattern (id 'pethotel'),
 * so InteriorLife opens the door and portal-culls it. Inside: 8 boarding kennels + 4 cat
 * condos (one InstancedMesh), 2 grooming tubs, a playpen, a feeding kitchen, a reception
 * desk with a lost-pet board and a window bench; 1 receptionist, 2 groomers, 8 owners and
 * 10 resident pets (dogs, cats, a rabbit) as one InstancedMesh. DO: E at a tub for a
 * 5-minute grooming shift (6 pets, A/D pick shampoo / brush / dryer, hold E 2 s, wrong step
 * resets), E at reception to board a pet for 10 dollars for 4 in-game hours (persisted in
 * localStorage 'havocbay-pet') and collect it again, E at the lost-pet board to reunite a
 * blipped lost pet within 10 real minutes for 100-200 dollars. Open 07:00-22:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 205, CZ = 287;
const W = 22, D = 13, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const FLOOR = 0xf2e8d5, FLOOR2 = 0xe0cfae, TEAL = 0x2a9d8f, TEAL_D = 0x1d6f66, CREAM = 0xf7f0dd;
const WOOD = 0x8a6238, WOOD_D = 0x6b4a28, PINK = 0xe88aa0, YELLOW = 0xe8b93a, BLUE = 0x4a7fb8;
const GREEN = 0x5aa85a, WHITE = 0xf6f8f6, STEEL = 0x9aa2a8, RED = 0xc23a32;
const STEPS = ['SHAMPOO', 'BRUSH', 'DRYER'];
const STEP_COL = [BLUE, YELLOW, RED];
const SHIFT_TIME = 300, SHIFT_N = 6;
const PET_NAMES = ['Biscuit', 'Pepper', 'Mochi', 'Waffles', 'Pip', 'Noodle', 'Clover', 'Sunny', 'Pickle', 'Maple'];
const PET_COL = [0xb5651d, 0x333333, 0xe8e0d0, 0xd98a3a, 0x8a6ad0, 0x4a7fb8, 0x5aa85a, 0xe8b93a, 0xc23a32, 0xf0e0f0];
const LS_KEY = 'havocbay-pet';

interface Person { model: CharacterModel; phase: number; kind: 'receptionist' | 'groomer' | 'owner'; }
interface Pet { x: number; z: number; yaw: number; speed: number; phase: number; home: number; }
interface Boarding { pet: string; kind: number; untilDay: number; untilHour: number; }

export class RoomPetHotel implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pFill: HTMLDivElement; private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private petMesh!: THREE.InstancedMesh;
  private pets: Pet[] = [];
  private tubs: { x: number; z: number }[] = [];
  private reception = { x: CX, z: CZ - HD + 1.6 };
  private boardPos = { x: CX + 8.2, z: CZ - HD + 0.8 };
  private grooming = false; private mLeft = 0; private idx = 0; private sel = 0; private targets: number[] = [];
  private holdT = 0; private startX = 0; private startZ = 0; private groomed = 0;
  private visible = false; private dimmed = false; private lastBody = '';
  private boarded: Boarding | null = null;
  private lost: { x: number; z: number; left: number } | null = null;
  private lostNext = 90;
  private day = -1;
  private readonly dummy = new THREE.Object3D(); private readonly col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).petHotel = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(26,20,8,.92);border:1px solid #e8b93a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(232,185,58,.35)';
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffe9a8;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a6a1d,#ffe9a8)';
    this.pMark = document.createElement('div'); this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a220e;border:1px solid #e8b93a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try { const raw = localStorage.getItem(LS_KEY); if (raw) this.boarded = JSON.parse(raw) as Boarding; } catch { this.boarded = null; }
    this.build(); this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, pets: this.pets.length,
      grooming: this.grooming, groomed: this.groomed, idx: this.idx, sel: this.sel,
      target: this.targets[this.idx] ?? -1, boarded: this.boarded ? this.boarded.pet : null,
      lost: !!this.lost, lostLeft: this.lost ? Math.ceil(this.lost.left) : 0, tubs: this.tubs.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; } private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'pethotel-root'; this.game.gfx.scene.add(root);
    const r = new Room('Pet Hotel', this.game.world, root, 0xffe2b8);
    this.room = r; const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1.0, 0.02, 1.0, (i + j) % 2 ? FLOOR : FLOOR2, 0, 0, 4);
    // north wall with a real 2.2 m doorway gap at CX + side walls + south wall
    k.box(this.X(-HW / 2 - 0.55), FY, this.Z(-HD), HW - 1.1, H, 0.15, CREAM); r.solid(this.X(-HW / 2 - 0.55), FY, this.Z(-HD), (HW - 1.1) / 2, H / 2, 0.08);
    k.box(this.X(HW / 2 + 0.55), FY, this.Z(-HD), HW - 1.1, H, 0.15, CREAM); r.solid(this.X(HW / 2 + 0.55), FY, this.Z(-HD), (HW - 1.1) / 2, H / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, CREAM); r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf7f0dd, true);
    for (const u of [-7, -2, 2.5, 7.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-4, 0], [0, 3], [5, -1]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, WOOD_D, 3.4);
    this.buildKennels(r); this.buildTubs(r); this.buildPlaypen(r); this.buildKitchen(r); this.buildReception(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xe8b93a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(-4.4), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Pet Hotel@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a3b2a);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0xf7f0dd, false, 2);
    ex.flush(r.ext, 'pethotel-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 80, (g) => {
      g.fillStyle = '#241a08'; g.fillRect(0, 0, 720, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffe9a8'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8'; g.fillText('BAYLINE PET HOTEL', 360, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.22), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'pethotel-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildKennels(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(2.0, 1.5, 1.2);
    const inst = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.6, metalness: 0.25, emissive: 0xffe2b8, emissiveIntensity: 0.05 }), 8);
    for (let i = 0; i < 8; i++) {
      const z = this.Z(-5.1 + i * 1.55);
      this.dummy.position.set(this.X(-HW + 0.8), FY + 0.75, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      inst.setMatrixAt(i, this.dummy.matrix); inst.setColorAt(i, this.col.setHex(i % 2 ? TEAL : WOOD));
      k.box(this.X(-HW + 0.35), FY + 0.8, z, 0.08, 1.5, 1.1, STEEL, 0, 0.4);
      k.box(this.X(-HW + 0.8), FY + 1.55, z, 1.9, 0.08, 1.15, WOOD_D);
      r.solid(this.X(-HW + 0.8), FY, z, 1.0, 0.75, 0.6); r.look(this.X(-HW + 1.6), FY, z, Math.PI / 2);
    }
    inst.name = 'pethotel-kennels'; inst.instanceMatrix.needsUpdate = true; if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    // cat condos: stacked shelf boxes on the east wall
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4 + i * 2.2);
      k.box(this.X(HW - 0.55), FY + 0.5 + (i % 2) * 0.9, z, 1.0, 0.9, 1.7, PINK, 0, 0.15);
      k.box(this.X(HW - 0.3), FY + 1.0 + (i % 2) * 0.9, z, 0.05, 0.7, 1.5, WHITE, 0, 0.4);
      r.solid(this.X(HW - 0.55), FY, z, 0.5, 0.9, 0.85); r.look(this.X(HW - 1.5), FY, z, -Math.PI / 2);
    }
    // resident pets: one instanced body (low-poly blob, per-instance coat colour)
    this.petMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.42, 0.85), mats.std({ roughness: 0.8 }), 10);
    this.petMesh.name = 'pethotel-pets';
    const homes = [[-6, -2], [-2, 1], [2, -2], [6, 1], [-5, 3.5], [0, 3.8], [4.5, 3.2], [-7.5, -4], [7.5, -3.5], [1, -4.5]];
    for (let i = 0; i < 10; i++) {
      this.pets.push({ x: this.X(homes[i][0]), z: this.Z(homes[i][1]), yaw: i * 1.1, speed: 0.5 + (i % 3) * 0.18, phase: i * 1.37, home: i });
      this.dummy.position.set(this.pets[i].x, FY + 0.28, this.pets[i].z); this.dummy.rotation.set(0, this.pets[i].yaw, 0);
      this.dummy.scale.set(i % 3 === 2 ? 0.7 : 1, 1, 1); this.dummy.updateMatrix();
      this.petMesh.setMatrixAt(i, this.dummy.matrix); this.petMesh.setColorAt(i, this.col.setHex(PET_COL[i]));
    }
    this.petMesh.instanceMatrix.needsUpdate = true; if (this.petMesh.instanceColor) this.petMesh.instanceColor.needsUpdate = true;
    r.group.add(this.petMesh);
    this.realHerd = dress(this.petMesh, 'dog', { trial: true, owner: r.group, y: -0.28, fixed: true, scale: 0.8, sit: true });
  }

  private buildTubs(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 2; i++) {
      const x = this.X(-3.2 + i * 6.4), z = this.Z(-3.6); this.tubs.push({ x, z });
      k.box(x, FY, z, 2.0, 0.75, 1.3, TEAL);
      k.box(x, FY + 0.78, z, 1.85, 0.12, 1.15, 0xbfe8e0, 0, 0.5);
      k.box(x - 0.8, FY, z - 0.5, 0.1, 1.1, 0.1, STEEL); k.box(x + 0.8, FY, z - 0.5, 0.1, 1.1, 0.1, STEEL);
      k.lump(x, FY + 0.9, z - 0.2, 0.1, 0.14, 0.1, [BLUE, YELLOW, RED][i], 0, 1.2);
      r.solid(x, FY, z, 1.0, 0.4, 0.65); r.look(x, FY, z + 1.3, Math.PI);
    }
  }

  private buildPlaypen(r: Room) {
    const k = r.kit; const cx = this.X(0), cz = this.Z(1.2);
    for (const [dx, dz, w, d] of [[0, -2.6, 6.4, 0.08], [0, 2.6, 6.4, 0.08], [-3.2, 0, 0.08, 5.2], [3.2, 0, 0.08, 5.2]] as [number, number, number, number][])
      k.box(cx + dx, FY + 0.5, cz + dz, w, 1.0, d, WOOD, 0, 0.2);
    for (let i = 0; i < 5; i++) k.lump(cx - 2.4 + i * 1.2, FY + 0.18, cz + ((i % 2) ? 0.8 : -0.8), 0.16, 0.1, 0.16, [PINK, YELLOW, BLUE, GREEN, RED][i], 0, 0.4);
    k.box(cx, FY, cz, 4.6, 0.06, 3.6, 0xe8d8b0);
    r.look(cx, FY, cz + 3.2, Math.PI);
  }

  private buildKitchen(r: Room) {
    const k = r.kit; const x = this.X(-6.5), z = this.Z(HD - 1.2);
    k.box(x, FY, z, 6.0, 0.9, 1.2, WOOD); k.box(x, FY + 0.95, z, 6.0, 0.08, 1.25, WHITE);
    for (let i = 0; i < 6; i++) k.box(x - 2.5 + i, FY + 1.1, z, 0.55, 0.35, 0.55, [RED, YELLOW, GREEN, BLUE, PINK, 0xe8e0d0][i], 0, 0.3);
    r.solid(x, FY, z, 3.0, 0.45, 0.6); r.look(x, FY, z - 1.3, 0);
  }

  private buildReception(r: Room) {
    const k = r.kit; const x = this.reception.x, z = this.reception.z;
    k.box(x, FY, z, 8.0, 0.9, 1.2, WOOD); k.box(x, FY + 0.95, z, 8.0, 0.08, 1.25, TEAL, 0, 0.3);
    k.box(x - 3.4, FY, z, 0.5, 1.3, 0.5, WOOD_D); k.box(x + 3.4, FY, z, 0.5, 1.3, 0.5, WOOD_D);
    r.solid(x, FY, z, 4.0, 0.45, 0.6); r.look(x, FY, z + 1.4, Math.PI);
    // lost-pet board on the east wall + window bench on the south wall
    k.box(this.boardPos.x, FY + 1.6, this.Z(HD - 0.1), 3.4, 1.6, 0.06, WHITE, 0, 0.5);
    for (let i = 0; i < 4; i++) k.box(this.boardPos.x - 1.2 + (i % 2) * 2.4, FY + 1.25 + (i < 2 ? 0.45 : -0.45), this.Z(HD - 0.14), 1.1, 0.7, 0.04, [PINK, YELLOW, BLUE, GREEN][i], 0, 0.6);
    r.look(this.boardPos.x, FY, this.Z(HD - 1.4), 0);
    k.box(this.X(-4), FY, this.Z(HD - 0.4), 3.4, 0.5, 0.7, WOOD); k.box(this.X(-4), FY + 1.2, this.Z(HD - 0.05), 3.4, 0.06, 0.06, WHITE, 0, 0.4);
    pane(r.ext, this.X(-4), FY + 1.0, this.Z(HD), 3.0, 1.2, 0.03, 'pethotel-glass');
    r.window(this.X(-4), FY + 1.6, this.Z(HD), 0, 1, 1.5);
    r.impostor(glowPanel(this.X(-4), FY + 1.6, this.Z(HD + 0.2), 3.0, 1.2, 0.03, 0xffe9a8, 'pethotel-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(MODELS.woman, true, CX, this.Z(-4.8), Math.PI, 'idle', 'receptionist');
    this.person(MODELS.man, false, this.X(-3.2), this.Z(-2.4), Math.PI, 'idle', 'groomer');
    this.person(MODELS.woman, true, this.X(3.2), this.Z(-2.4), Math.PI, 'idle', 'groomer');
    const spots: [number, number, number][] = [[-7.6, -1, Math.PI / 2], [-6, 2.5, -0.6], [-2.5, 4.8, Math.PI], [2.5, 4.8, Math.PI], [6, 3, -1.2], [7.8, -1.5, -Math.PI / 2], [-8.5, 4, -0.8], [8.5, 4.5, -2.4]];
    spots.forEach(([u, v, yaw], i) => this.person(i % 2 ? MODELS.man : MODELS.woman, i % 2 === 0, this.X(u), this.Z(v), yaw, 'idle', 'owner'));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open; if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'groomer') o.rotation.y = Math.PI + Math.sin(t * 0.8 + p.phase) * 0.3;
      else o.rotation.y = (p.kind === 'receptionist' ? Math.PI : p.phase) + Math.sin(t * 0.45 + p.phase) * 0.2;
    }
    if (!open || this.petMesh.count === 0) return;
    for (let i = 0; i < this.pets.length; i++) {
      const pet = this.pets[i];
      pet.yaw += Math.sin(t * 0.4 + pet.phase) * dt * 0.7;
      pet.x += Math.sin(pet.yaw) * pet.speed * dt; pet.z += Math.cos(pet.yaw) * pet.speed * dt;
      // stay inside the room, bounce off the walls / playpen area
      if (pet.x < this.X(-HW + 1.6) || pet.x > this.X(HW - 1.6)) { pet.x = Math.min(this.X(HW - 1.6), Math.max(this.X(-HW + 1.6), pet.x)); pet.yaw = Math.PI - pet.yaw; }
      if (pet.z < this.Z(-HD + 1.6) || pet.z > this.Z(HD - 1.6)) { pet.z = Math.min(this.Z(HD - 1.6), Math.max(this.Z(-HD + 1.6), pet.z)); pet.yaw = Math.PI - pet.yaw; }
      this.dummy.position.set(pet.x, FY + 0.28 + Math.abs(Math.sin(t * 3 + pet.phase)) * 0.04, pet.z);
      this.dummy.rotation.set(0, pet.yaw, 0);
      this.dummy.scale.set(i % 3 === 2 ? 0.7 : 1, 1, 1); this.dummy.updateMatrix();
      this.petMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.petMesh.instanceMatrix.needsUpdate = true;
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private endGroom(pay: boolean) {
    if (pay) {
      const gain = 150 + Math.round(150 * (this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'pet hotel grooming shift' });
      this.game.bus.emit('toast', { big: 'GROOMING DONE', small: `6 pets pampered - +${gain} dollars` });
    } else if (this.grooming) this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the tubs are still waiting' });
    this.grooming = false; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateGroom(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const tub = this.tubs[this.idx % this.tubs.length];
    if (this.dist(tub.x, tub.z) < 2.8 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) { this.idx++; this.groomed++; if (this.idx >= SHIFT_N) { this.endGroom(true); return; } }
        else { this.game.shake += 0.01; this.game.bus.emit('toast', { big: 'WRONG STEP', small: `${PET_NAMES[this.idx % PET_NAMES.length]} needs ${STEPS[this.targets[this.idx]]} - reset` }); }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `PET ${this.idx + 1}/${SHIFT_N} - ${PET_NAMES[this.idx % PET_NAMES.length]} needs ${STEPS[this.targets[this.idx]]} (A/D pick: ${STEPS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT / 2 * 100)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / SHIFT_N * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endGroom(false);
  }

  private boardPet() {
    if (this.boarded) {
      const h = this.game.gfx.timeOfDay, day = Math.floor(this.game.time / 86400);
      if (h < this.boarded.untilHour || day < this.boarded.untilDay) {
        this.game.bus.emit('toast', { big: 'STILL BOARDING', small: `${this.boarded.pet} is settled in until ${this.boarded.untilHour.toFixed(0)}:00 - collect later` });
        return;
      }
      this.game.bus.emit('toast', { big: 'WELCOME BACK', small: `${this.boarded.pet} jumps into your arms` });
      this.boarded = null; try { localStorage.removeItem(LS_KEY); } catch {}
      return;
    }
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Boarding costs 10 dollars' }); return; }
    const idx = Math.floor(Math.random() * PET_NAMES.length);
    const h = this.game.gfx.timeOfDay; const untilHour = h + 4; const day = Math.floor(this.game.time / 86400);
    this.boarded = { pet: PET_NAMES[idx], kind: idx % 3, untilDay: day + (untilHour >= 24 ? 1 : 0), untilHour: untilHour % 24 };
    try { localStorage.setItem(LS_KEY, JSON.stringify(this.boarded)); } catch {}
    this.game.bus.emit('cash', { amount: -10, reason: 'pet hotel boarding' });
    this.game.bus.emit('toast', { big: 'PET BOARDING', small: `${this.boarded.pet} checked in for 4 hours - 10 dollars` });
  }

  private spawnLost() {
    const spots: [number, number][] = [[-6, -2], [0, 1], [6, -2], [-3, 4], [4, 4]];
    const s = spots[Math.floor(Math.random() * spots.length)];
    this.lost = { x: this.X(s[0]), z: this.Z(s[1]), left: 600 };
    this.lostNext = 240;
    this.game.bus.emit('toast', { big: 'LOST PET', small: 'A lost pet is wandering the hotel - reunite it for a reward' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffe9a8' });
    if (this.lost && Math.hypot(p.x - this.lost.x, p.z - this.lost.z) < 300) this.game.frameBlips.push({ x: this.lost.x, z: this.lost.z, color: '#e88aa0' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.lost) { this.lost.left -= dt; if (this.lost.left <= 0) this.lost = null; }
    else if (this.open()) { this.lostNext -= dt; if (this.lostNext <= 0) this.spawnLost(); }
    if (this.grooming) {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 12) { this.endGroom(false); return; }
      this.updateGroom(dt); return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE PET HOTEL - CLOSED (07:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return;
    }
    const nearTub = this.tubs.some((t) => this.dist(t.x, t.z) < 2.8);
    const nearRec = this.dist(this.reception.x, this.reception.z) < 2.8;
    const nearBoard = this.dist(this.boardPos.x, this.boardPos.z) < 2.6;
    const nearLost = this.lost && this.dist(this.lost.x, this.lost.z) < 3;
    this.hint.textContent = nearTub ? 'E - Grooming shift: 6 pets, 150-300 dollars'
      : nearRec ? (this.boarded ? 'E - Collect your boarding pet' : 'E - Board a pet: 10 dollars, 4 hours')
      : nearBoard ? 'E - Lost-pet board: check for strays'
      : nearLost ? 'E - Reunite the lost pet!' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearLost && this.lost) {
      const gain = 100 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: gain, reason: 'reunited lost pet' });
      this.game.bus.emit('toast', { big: 'PET REUNITED', small: `The owner thanks you - +${gain} dollars` });
      this.lost = null; this.lostNext = 240;
    } else if (nearTub) {
      this.grooming = true; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0; this.groomed = 0;
      this.startX = this.tubs[0].x; this.startZ = this.tubs[0].z;
      this.targets = []; for (let i = 0; i < SHIFT_N; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('GROOMING SHIFT', true); this.pBody.textContent = 'Pamper 6 pets in order';
    } else if (nearRec) this.boardPet();
    else if (nearBoard) {
      if (this.lost) this.game.bus.emit('toast', { big: 'LOST-PET BOARD', small: 'A stray is loose in the hotel - find it before it runs off' });
      else this.game.bus.emit('toast', { big: 'LOST-PET BOARD', small: 'All accounted for right now' });
    }
  }
}
