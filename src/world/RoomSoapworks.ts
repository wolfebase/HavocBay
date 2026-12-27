/**
 * S308 - The Tidewater Soapworks: a 20 x 12 m walk-in soap and candle works at block centre (-123, -41) in Midline,
 * north door at (-123, -49) facing -z. Built on the Room / INTERIORS pattern (id 'soapworks'), so InteriorLife opens
 * the door and portal-culls the room. Inside: 4 copper kettles on burners, 6 mould racks, a dye and scent shelf, a
 * stamping press, a curing shelf with 24 instanced bars, a wax melter and a sales counter with 3 test bars, with 1
 * soapmaker, 1 apprentice and 5 customers on 08:00-20:00 routines.
 * DO: E at a kettle for a 5-minute batch shift - work 6 batches in order (A/D to pick lye / oil / scent, hold E for
 * 2 s, a wrong ingredient resets that batch) paying 150-300 dollars; E at the stamping press for a 3-hit timing-bar
 * stamp run paying 50 dollars; E at the counter for a 6 dollar soap that restores 10 HP (30 s cooldown).
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = -41;
const W = 20, D = 12, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6a42, WOOD_D = 0x5e452a, CREAM = 0xf2e9d2, TILE = 0xc9c2ae, TILE_D = 0x9a9280;
const COPPER = 0xb87333, COPPER_D = 0x7a4e22, BRASS = 0xc9a24a, STEEL = 0x9aa2a8, GREEN = 0x3f8a4a, RED = 0x9a3030;
const INGREDIENTS = ['LYE', 'OIL', 'SCENT'];
const SHIFT_TIME = 300, BATCHES = 6;
const SOAP_PRICE = 6, SOAP_CD = 30;

interface Person { model: CharacterModel; phase: number; kind: 'maker' | 'apprentice' | 'sniff' | 'queue' | 'press'; }

/** mould racks (u, v): beside the door, one on the south wall */
const RACKS = [[-5.7, -4.9], [-3.95, -4.9], [-2.2, -4.9], [2.2, -4.9], [3.95, -4.9], [2.85, 5.4]];
export class RoomSoapworks implements System {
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
  private kettleSpots: { x: number; z: number }[] = [];
  private pressPos = { x: CX + 0.5, z: CZ + 1.0 };
  private counterPos = { x: CX + 6.4, z: CZ + 4.6 };
  private plunger!: THREE.Mesh;
  private mode: 'none' | 'batch' | 'stamp' = 'none';
  private mLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [];
  private holdT = 0;
  private startX = 0;
  private startZ = 0;
  private batches = 0;
  private hits = 0;
  private misses = 0;
  private sweep = 0;
  private sweepDir = 1;
  private soapReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).soapworks = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(20,16,8,.92);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a6d2e,#f4d47a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#332810;border:1px solid #c9a24a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, batches: this.batches, customers: this.customers.length, mode: this.mode, batch: this.idx, hits: this.hits, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'soapworks-root'; this.game.gfx.scene.add(root);
    const r = new Room('Soapworks', this.game.world, root, 0xffdca8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i * 1.0), FY, this.Z(-HD + 0.5 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 2 ? TILE : TILE_D, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.05), FY, this.Z(-HD), 4.9, H, 0.15, CREAM);
      r.solid(this.X(s * 5.05), FY, this.Z(-HD), 2.45, H / 2, 0.08);
      k.box(this.X(s * 5.05), FY + 1.05, this.Z(-HD), 2.4, 0.05, 0.05, BRASS, 0, 1.2);
      pane(r.ext, this.X(s * 5.05), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'soapworks-glass');
      r.window(this.X(s * 5.05), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, CREAM);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'soapworks-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xffe0a0, 'soapworks-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e0, true);
    for (const u of [-7, -2, 3, 7.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [-1, -3.5], [2, 0.5], [6.5, -1.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, COPPER_D, 3.4);
    this.buildKettles(r);
    this.buildMouldRacks(r);
    this.buildShelf(r);
    this.buildPress(r);
    this.buildCuring(r);
    this.buildMelter(r);
    this.buildCounter(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xb87333);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(6.4), y: FY, z: this.Z(3.2), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Soapworks@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, COPPER_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, COPPER_D); }
    roomShell(r, ex, 0xf2e9d2, false, 4);
    ex.flush(r.ext, 'soapworks-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#20140c'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb873'; g.shadowBlur = 16; g.fillStyle = '#ffe2b8'; g.fillText('TIDEWATER SOAPWORKS', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'soapworks-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildKettles(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 4; i++) {
      const bz = this.Z(-4.4 + i * 2.9), bx = this.X(-8.6);
      this.kettleSpots.push({ x: this.X(-7.4), z: bz });
      k.box(bx, FY, bz, 2.2, 0.9, 1.8, STEEL);
      k.box(bx, FY + 0.9, bz, 2.2, 0.1, 1.8, COPPER_D);
      k.box(bx - 0.25, FY + 1.05, bz, 1.7, 0.55, 1.3, COPPER);
      k.box(bx - 0.25, FY + 1.32, bz, 1.4, 0.06, 1.0, 0xffd9a0, 0, 1.6);
      k.box(bx + 0.65, FY + 1.05, bz, 0.08, 0.3, 0.08, COPPER_D);
      k.box(bx + 0.65, FY + 1.22, bz, 0.3, 0.08, 0.3, COPPER_D);
      for (const dz of [-0.6, 0.6]) k.box(bx, FY + 0.2, bz + dz, 0.5, 0.3, 0.1, RED, 0, 1.0);
      r.solid(bx, FY, bz, 1.1, 0.5, 0.9);
      r.look(this.X(-7.3), FY, bz, Math.PI / 2);
    }
  }

  private buildMouldRacks(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 6; i++) {
      const rx = this.X(RACKS[i][0]), rz = this.Z(RACKS[i][1]);
      k.box(rx, FY, rz, 1.7, 0.08, 0.9, WOOD_D);
      for (const dx of [-0.75, 0.75]) for (const dz of [-0.35, 0.35]) k.box(rx + dx, FY, rz + dz, 0.08, 1.7, 0.08, WOOD_D);
      for (const t of [0, 1, 2]) k.box(rx, FY + 0.35 + t * 0.55, rz, 1.7, 0.06, 0.9, WOOD);
      r.solid(rx, FY, rz, 0.85, 0.9, 0.45);
    }
    const geo = new THREE.BoxGeometry(0.34, 0.12, 0.24);
    const mat = mats.std({ roughness: 0.55, emissive: 0xffdca8, emissiveIntensity: 0.12 });
    const inst = new THREE.InstancedMesh(geo, mat, 18);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    const cols = [0xf2e9d2, 0x7ab8a0, 0xe8a0b8, 0x8ab8e8, 0xe8c878, 0xb8d87a];
    let i = 0;
    for (let rack = 0; rack < 6; rack++) for (let t = 0; t < 3; t++) {
      dummy.position.set(this.X(RACKS[rack][0]), FY + 0.42 + t * 0.55, this.Z(RACKS[rack][1]));
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(cols[i % cols.length])); i++;
    }
    inst.name = 'soapworks-moulds'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
  }

  private buildShelf(r: Room) {
    const k = r.kit;
    const sx = this.X(6.6), sz = this.Z(-4.9);
    for (const t of [0, 1]) k.box(sx, FY + 0.8 + t * 0.7, sz, 3.6, 0.06, 0.8, WOOD);
    for (const dx of [-1.7, 1.7]) k.box(sx + dx, FY, sz, 0.08, 1.7, 0.08, WOOD_D);
    const cols = [GREEN, RED, 0x2f6da8, 0xb87333, 0x8a5aa8, 0xe0c040];
    for (let i = 0; i < 12; i++) {
      const jx = sx - 1.5 + (i % 6) * 0.6, jy = FY + 0.86 + Math.floor(i / 6) * 0.7;
      k.box(jx, jy, sz, 0.32, 0.34, 0.32, cols[i % cols.length], 0, 0.5);
      k.box(jx, jy + 0.2, sz, 0.12, 0.12, 0.12, BRASS);
    }
    r.solid(sx, FY, sz, 1.8, 0.9, 0.4);
    r.look(sx, FY, this.Z(-4.0), 0);
  }

  private buildPress(r: Room) {
    const k = r.kit;
    const px = this.pressPos.x, pz = this.pressPos.z;
    k.box(px, FY, pz, 1.6, 0.95, 1.2, COPPER_D);
    k.box(px, FY + 0.95, pz, 1.7, 0.08, 1.3, WOOD);
    k.box(px - 0.6, FY + 1.5, pz, 0.16, 1.1, 0.16, STEEL);
    k.box(px + 0.6, FY + 1.5, pz, 0.16, 1.1, 0.16, STEEL);
    const geo = new THREE.BoxGeometry(0.9, 0.22, 0.7);
    this.plunger = new THREE.Mesh(geo, mats.std({ color: COPPER, roughness: 0.35, metalness: 0.6, emissive: 0xffd9a0, emissiveIntensity: 0.2 }));
    this.plunger.position.set(px, FY + 1.9, pz); this.plunger.name = 'soapworks-plunger';
    r.group.add(this.plunger);
    for (let i = 0; i < 4; i++) k.box(px - 0.6 + i * 0.4, FY + 1.0, pz + 0.35, 0.3, 0.05, 0.2, [0xf2e9d2, 0x7ab8a0, 0xe8a0b8, 0xe8c878][i]);
    r.solid(px, FY, pz, 0.8, 0.5, 0.6);
    r.look(px, FY, pz + 1.3, Math.PI);
  }

  /** curing shelf on the south wall (it stood across the door) */
  private buildCuring(r: Room) {
    const k = r.kit;
    const cz = this.Z(5.4), cx = this.X(-2.75);
    for (const t of [0, 1]) { k.box(cx, FY + 0.9 + t * 0.7, cz, 9.5, 0.06, 0.9, WOOD); for (const dx of [-4.6, 4.6]) k.box(cx + dx, FY, cz, 0.08, 1.7, 0.08, WOOD_D); }
    const geo = new THREE.BoxGeometry(0.42, 0.14, 0.26);
    const mat = mats.std({ roughness: 0.5, emissive: 0xffdca8, emissiveIntensity: 0.1 });
    const inst = new THREE.InstancedMesh(geo, mat, 24);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    const cols = [0xf2e9d2, 0x7ab8a0, 0xe8a0b8, 0x8ab8e8, 0xe8c878, 0xb8d87a];
    let i = 0;
    for (const t of [0, 1]) for (let j = 0; j < 12; j++) {
      dummy.position.set(cx - 4.5 + j * 0.82, FY + 0.96 + t * 0.7, cz);
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(cols[(i + t) % cols.length])); i++;
    }
    inst.name = 'soapworks-bars'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    r.solid(cx, FY, cz, 4.75, 0.9, 0.45);
  }

  private buildMelter(r: Room) {
    const k = r.kit;
    const mx = this.X(8.6), mz = this.Z(0.5);
    k.box(mx, FY, mz, 1.8, 0.9, 1.4, COPPER_D);
    k.box(mx, FY + 1.0, mz, 1.5, 0.4, 1.1, COPPER);
    k.box(mx, FY + 1.22, mz, 1.2, 0.05, 0.8, 0xfff0c0, 0, 1.8);
    k.box(mx, FY + 0.45, mz + 0.75, 0.5, 0.15, 0.1, RED, 0, 1.0);
    for (let i = 0; i < 4; i++) k.lump(mx - 0.6 + i * 0.4, FY + 1.3, mz - 0.3, 0.1, 0.1, 0.1, [0xe8a0b8, 0x7ab8a0, 0xe8c878, 0xf2e9d2][i], 0, 1.2);
    r.solid(mx, FY, mz, 0.9, 0.5, 0.7);
    r.look(mx - 1.3, FY, mz, -Math.PI / 2);
  }

  private buildCounter(r: Room) {
    const k = r.kit;
    const cxp = this.counterPos.x, czp = this.counterPos.z;
    k.box(cxp, FY, czp, 5.4, 0.95, 1.1, WOOD_D);
    k.box(cxp, FY + 0.95, czp, 5.5, 0.06, 1.2, WOOD);
    const cols = [0xf2e9d2, 0x7ab8a0, 0xe8a0b8];
    for (let i = 0; i < 3; i++) { k.box(cxp - 1.6 + i * 1.6, FY + 1.05, czp, 0.5, 0.16, 0.32, cols[i]); r.seat(cxp - 1.6 + i * 1.6, FY, czp - 1.3, 0); }
    for (let i = 0; i < 5; i++) k.box(cxp - 2.2 + i * 1.1, FY + 1.05, czp + 0.3, 0.34, 0.3, 0.26, [0xb87333, 0x3f8a4a, 0x2f6da8, 0xe0c040, 0x8a5aa8][i]);
    r.solid(cxp, FY, czp, 2.7, 0.5, 0.55);
    r.look(cxp, FY, czp - 1.3, 0);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-7.4), this.Z(-2.9), Math.PI / 2, 'idle', 'maker');
    this.person(MODELS.woman, true, this.pressPos.x, this.pressPos.z + 1.3, Math.PI, 'idle', 'apprentice');
    this.person(MODELS.man, false, this.X(6.4), this.Z(3.2), 0, 'idle', 'queue');
    this.person(MODELS.woman, true, this.X(8.6), this.Z(2.0), -Math.PI / 2, 'idle', 'sniff');
    this.person(MODELS.man, false, this.X(-2), this.Z(-4.0), 0, 'idle', 'sniff');
    this.person(MODELS.woman, true, this.X(4.6), this.Z(-4.0), 0, 'idle', 'queue');
    this.person(MODELS.man, false, this.X(1.2), this.Z(3.4), Math.PI, 'idle', 'press');
    this.customers = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'maker') o.rotation.y = Math.PI / 2 + Math.sin(t * 2.4 + p.phase) * 0.18;
      else if (p.kind === 'apprentice') o.rotation.y = Math.PI + Math.sin(t * 1.8 + p.phase) * 0.15;
      else if (p.kind === 'sniff') o.position.y = FY + Math.abs(Math.sin(t * 0.9 + p.phase)) * 0.015;
      else if (p.kind === 'queue') o.rotation.y = Math.sin(t * 0.4 + p.phase) * 0.3;
      else o.rotation.y = Math.PI + Math.sin(t * 0.6 + p.phase) * 0.2;
    }
    if (this.plunger) this.plunger.position.y = FY + 1.9 + (this.mode === 'stamp' ? Math.sin(t * 7) * 0.12 : Math.sin(t * 1.3) * 0.03);
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endMode(pay: boolean) {
    if (this.mode === 'batch' && pay) {
      const gain = 150 + Math.round(150 * (this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'soapworks batch shift' });
      this.game.bus.emit('toast', { big: 'ALL SIX BATCHES CURED', small: `Shift done in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
    } else if (this.mode === 'batch') {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the batches stay in the kettle' });
    } else if (this.mode === 'stamp' && pay) {
      this.game.bus.emit('cash', { amount: 50, reason: 'soapworks stamp run' });
      this.game.bus.emit('toast', { big: 'CLEAN PRESS', small: 'Three stamps landed - +50 dollars' });
    } else if (this.mode === 'stamp') {
      this.game.bus.emit('toast', { big: 'PRESS MISSED', small: 'Three misses - no pay' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateBatch(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const nearKettle = this.kettleSpots.some((s) => this.dist(s.x, s.z) < 3.2);
    if (nearKettle && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.batches++;
          if (this.idx >= BATCHES) { this.endMode(true); return; }
        } else {
          this.game.shake += 0.01;
          this.game.bus.emit('toast', { big: 'WRONG INGREDIENT', small: `This batch needs ${INGREDIENTS[this.targets[this.idx]]} - reset` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `BATCH ${this.idx + 1}/${BATCHES} - needs ${INGREDIENTS[this.targets[this.idx]]} (A/D pick: ${INGREDIENTS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / BATCHES * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0 && this.mode === 'batch') this.endMode(false);
  }

  private updateStamp(dt: number) {
    this.sweep += this.sweepDir * dt * 85;
    if (this.sweep > 100) { this.sweep = 100; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pMark.style.left = `${this.sweep}%`;
    const inZone = this.sweep >= 42 && this.sweep <= 58;
    if (this.game.input.pressed('KeyE')) {
      if (inZone) {
        this.hits++;
        this.game.bus.emit('toast', { big: `STAMP ${this.hits}/3`, small: 'Clean press - keep it up' });
        if (this.hits >= 3) { this.endMode(true); return; }
      } else {
        this.misses++;
        this.game.shake += 0.01;
        this.game.bus.emit('toast', { big: 'PRESS MISSED', small: `Marker at ${Math.round(this.sweep)}% - green zone is 42-58%` });
        if (this.misses >= 3) { this.endMode(false); return; }
      }
    }
    const body = `STAMP RUN - hits ${this.hits}/3, misses ${this.misses}/3 - press E when the marker is in the green (42-58%)`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.hits / 3 * 100).toFixed(1)}%`;
  }

  private buySoap() {
    if (this.game.time < this.soapReady) return;
    if (this.game.player.cash < SOAP_PRICE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A bar of soap costs ${SOAP_PRICE} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -SOAP_PRICE, reason: 'soapworks bar' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.soapReady = this.game.time + SOAP_CD;
    this.game.bus.emit('toast', { big: 'FRESH SOAP', small: `${SOAP_PRICE} dollars - +10 HP` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb873' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 8) { this.endMode(false); return; }
      if (this.mode === 'batch') this.updateBatch(dt);
      else this.updateStamp(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE TIDEWATER SOAPWORKS - CLOSED (08:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearKettle = this.kettleSpots.find((s) => this.dist(s.x, s.z) < 3.2);
    const nearPress = this.dist(this.pressPos.x, this.pressPos.z) < 2.8;
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z - 1.3) < 2.8;
    this.hint.textContent = nearKettle ? 'E - Batch shift: 6 batches, 150-300 dollars' : nearPress ? 'E - Stamp run: 3 hits in the green for 50 dollars' : nearCounter ? (this.game.time < this.soapReady ? 'Soap cooling...' : `E - Buy a soap: ${SOAP_PRICE} dollars, +10 HP`) : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearKettle) {
      this.mode = 'batch'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = nearKettle.x; this.startZ = nearKettle.z;
      this.targets = []; for (let i = 0; i < BATCHES; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('BATCH SHIFT', true); this.pBody.textContent = 'Work 6 batches in order';
    } else if (nearPress) {
      this.mode = 'stamp'; this.hits = 0; this.misses = 0; this.sweep = 0; this.sweepDir = 1;
      this.startX = this.pressPos.x; this.startZ = this.pressPos.z;
      this.show('STAMP RUN', true); this.pBody.textContent = 'Press E when the marker is in the green';
    } else if (nearCounter) this.buySoap();
  }
}
